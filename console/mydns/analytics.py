"""Query history: reading the engine's log, and the numbers behind Analytics.

The engine keeps a raw query log but only global statistics. Analytics in
mydns are per profile and per device, so a small background reader follows
the engine's log and folds every query into a SQLite file:

* series  - query counts in 5 minute slots (the chart and the totals)
* domains - hourly counts per domain (top domains, blocked domains, roots)
* facets  - hourly counts of small things: query type, protocol, DNSSEC,
            client IP, upstream, Big Tech company

The "last 30 minutes" view is worked out straight from the raw log instead,
so it isn't rounded to the hour.
"""

from __future__ import annotations

import ipaddress
import json
import logging
import re
import sqlite3
import threading
import time
import zoneinfo
from bisect import bisect_right
from collections import Counter, deque
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Iterable

log = logging.getLogger("mydns.analytics")

KEEP_SECONDS = 92 * 86400
PAGE = 1000
TAILNET_V4 = ipaddress.ip_network("100.64.0.0/10")
TAILNET_V6 = ipaddress.ip_network("fd7a:115c:a1e0::/48")
SECOND_LEVEL = {"co", "com", "net", "org", "gov", "edu", "ac", "or", "ne", "go", "gob", "gouv",
                "nic", "mil", "ltd", "plc", "sch", "nhs", "gen", "biz", "info", "nom", "web"}
BLOCKED_REASONS = {"FilteredBlackList", "FilteredSafeBrowsing", "FilteredParental",
                   "FilteredBlockedService", "FilteredInvalid"}
CHECK_DOMAIN = "check.mydns.home.arpa"

RANGES = {
    "30m": (1800, 60),
    "6h": (21600, 600),
    "24h": (86400, 3600),
    "7d": (604800, 21600),
    "30d": (2592000, 86400),
    "90d": (7776000, 86400),
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS series (
    slot INTEGER, profile TEXT, device TEXT, status TEXT, n INTEGER,
    PRIMARY KEY (slot, profile, device, status)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS domains (
    hour INTEGER, profile TEXT, device TEXT, domain TEXT, root TEXT, status TEXT, reason TEXT, n INTEGER,
    PRIMARY KEY (hour, profile, device, domain, status, reason)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS facets (
    hour INTEGER, profile TEXT, device TEXT, facet TEXT, value TEXT, n INTEGER,
    PRIMARY KEY (hour, profile, device, facet, value)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
"""

_TIME_RE = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})?$")


def parse_ns(value: str) -> int:
    """RFC 3339 time with up to nanoseconds -> integer nanoseconds since the epoch."""
    match = _TIME_RE.match(value or "")
    if not match:
        return 0
    zone = match.group(3) or "Z"
    base = datetime.fromisoformat(match.group(1) + ("+00:00" if zone == "Z" else zone))
    frac = (match.group(2) or "").ljust(9, "0")[:9]
    return int(base.timestamp()) * 1_000_000_000 + int(frac)


def root_domain(name: str) -> str:
    labels = [p for p in name.lower().rstrip(".").split(".") if p]
    if len(labels) <= 2:
        return ".".join(labels)
    if labels[-1] == "arpa":
        return ".".join(labels[-2:])
    if len(labels[-1]) == 2 and labels[-2] in SECOND_LEVEL:
        return ".".join(labels[-3:])
    return ".".join(labels[-2:])


def is_tailnet(ip: str) -> bool:
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return addr in (TAILNET_V4 if addr.version == 4 else TAILNET_V6)


def entry_status(entry: dict) -> str:
    reason = entry.get("reason", "")
    if reason in BLOCKED_REASONS:
        return "blocked"
    if reason == "NotFilteredWhiteList":
        return "allowed"
    return "ok"


def transport(entry: dict) -> str:
    proto = entry.get("client_proto") or ""
    if proto:
        return proto
    return "tailnet" if is_tailnet(entry.get("client", "")) else "plain"


class Companies:
    def __init__(self, path: Path):
        self.names: dict[str, str] = {"other": "Everything else"}
        self._owner: dict[str, str] = {}
        try:
            doc = json.loads(path.read_text())
        except (OSError, ValueError):
            doc = {}
        for company in doc.get("companies", []):
            self.names[company["id"]] = company["name"]
            for domain in company.get("domains", []):
                self._owner[domain.lower()] = company["id"]

    def owner(self, name: str) -> str:
        labels = name.lower().rstrip(".").split(".")
        for i in range(len(labels) - 1, -1, -1):
            hit = self._owner.get(".".join(labels[i:]))
            if hit:
                return hit
        return "other"


class Analytics:
    def __init__(self, path: Path, engine, syncer, store, companies: Companies, timezone: str):
        self.path = path
        self.engine = engine
        self.syncer = syncer
        self.store = store
        self.companies = companies
        self.timezone = timezone
        self._lock = threading.Lock()
        self._db = self._open(str(path))
        self._recent: deque[tuple[int, tuple]] = deque()
        self._recent_keys: set[tuple] = set()
        self._last_cleanup = 0.0
        self.last_error = ""
        self.last_ingest = 0.0

    @staticmethod
    def _open(target: str) -> sqlite3.Connection:
        db = sqlite3.connect(target, check_same_thread=False, isolation_level=None)
        if target != ":memory:":
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("PRAGMA synchronous=NORMAL")
        db.executescript(SCHEMA)
        return db

    # reading the engine log ----------------------------------------------

    def start(self) -> None:
        threading.Thread(target=self._loop, name="mydns-analytics", daemon=True).start()

    def _loop(self) -> None:
        while True:
            if self.syncer.status.get("applied_revision", -1) < 0:
                time.sleep(2)  # wait until devices and rule labels are known
                continue
            try:
                self.ingest()
                self.last_error = ""
            except Exception as exc:  # the engine may be restarting; try again later
                self.last_error = str(exc)
                log.debug("ingest failed: %s", exc)
            time.sleep(15)

    def _meta(self, key: str, default: str = "") -> str:
        row = self._db.execute("SELECT v FROM meta WHERE k = ?", (key,)).fetchone()
        return row[0] if row else default

    def _set_meta(self, key: str, value: Any) -> None:
        self._db.execute("INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
                         (key, str(value)))

    def fetch_since(self, since_ns: int, max_pages: int = 30) -> list[tuple[int, dict]]:
        """Engine log entries that started after since_ns, oldest first."""
        found: list[tuple[int, dict]] = []
        cursor = ""
        for _ in range(max_pages):
            page = self.engine.querylog(limit=PAGE, older_than=cursor)
            data = page.get("data") or []
            done = False
            for entry in data:
                t = parse_ns(entry.get("time", ""))
                if t <= since_ns:
                    done = True
                    break
                found.append((t, entry))
            cursor = page.get("oldest") or ""
            if done or len(data) < PAGE or not cursor:
                break
        found.sort(key=lambda item: item[0])
        return found

    def ingest(self) -> int:
        with self._lock:
            last = int(self._meta("last_ns", "0") or 0)
        overlap = 30 * 1_000_000_000
        if last:
            entries = self.fetch_since(last - overlap)
        else:
            entries = self.fetch_since(0, max_pages=50)
        fresh = []
        for t, entry in entries:
            key = (t, entry.get("client", ""), (entry.get("question") or {}).get("name", ""),
                   (entry.get("question") or {}).get("type", ""))
            if key in self._recent_keys or (last and t <= last - overlap):
                continue
            fresh.append((t, entry))
            self._recent.append((t, key))
            self._recent_keys.add(key)
        newest = max([t for t, _ in entries], default=last)
        while self._recent and self._recent[0][0] < newest - 2 * overlap:
            _, old = self._recent.popleft()
            self._recent_keys.discard(old)
        with self._lock:
            if fresh:
                self._write(self._db, fresh, slot_size=300, hour_size=3600)
            if newest > last:
                self._set_meta("last_ns", newest)
            if time.time() - self._last_cleanup > 3600:
                self._cleanup()
        self.last_ingest = time.time()
        return len(fresh)

    def _rows(self, entries: Iterable[tuple[int, dict]], slot_size: int, hour_size: int):
        state = self.store.get()
        default_id = state["settings"]["default_profile"]
        index = self.syncer.ip_index
        series: Counter = Counter()
        domains: Counter = Counter()
        facets: Counter = Counter()
        for t, entry in entries:
            question = entry.get("question") or {}
            name = (question.get("name") or "").rstrip(".").lower()
            if not name or name.endswith(CHECK_DOMAIN):
                continue
            ts = t // 1_000_000_000
            ip = entry.get("client", "")
            who = index.get(ip)
            profile = who["profile"] if who else default_id
            device = who["key"] if who else "ip:" + ip
            status = entry_status(entry)
            reason = self.syncer.describe_block(entry) if status != "ok" else ""
            slot = ts - ts % slot_size
            hour = ts - ts % hour_size
            series[(slot, profile, device, status)] += 1
            domains[(hour, profile, device, name, root_domain(name), status, reason)] += 1
            facets[(hour, profile, device, "type", question.get("type") or "?")] += 1
            facets[(hour, profile, device, "transport", transport(entry))] += 1
            facets[(hour, profile, device, "ip", ip)] += 1
            facets[(hour, profile, device, "company", self.companies.owner(name))] += 1
            if status != "blocked":
                facets[(hour, profile, device, "dnssec", "yes" if entry.get("answer_dnssec") else "no")] += 1
                upstream = "cache" if entry.get("cached") else (entry.get("upstream") or "local")
                facets[(hour, profile, device, "upstream", upstream)] += 1
        return series, domains, facets

    def _write(self, db: sqlite3.Connection, entries, slot_size: int, hour_size: int) -> None:
        series, domains, facets = self._rows(entries, slot_size, hour_size)
        db.execute("BEGIN")
        db.executemany(
            "INSERT INTO series VALUES (?,?,?,?,?) ON CONFLICT(slot, profile, device, status) "
            "DO UPDATE SET n = n + excluded.n", [k + (n,) for k, n in series.items()])
        db.executemany(
            "INSERT INTO domains VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(hour, profile, device, domain, status, reason) "
            "DO UPDATE SET n = n + excluded.n", [k + (n,) for k, n in domains.items()])
        db.executemany(
            "INSERT INTO facets VALUES (?,?,?,?,?,?) ON CONFLICT(hour, profile, device, facet, value) "
            "DO UPDATE SET n = n + excluded.n", [k + (n,) for k, n in facets.items()])
        db.execute("COMMIT")

    def _cleanup(self) -> None:
        cutoff = int(time.time()) - KEEP_SECONDS
        self._db.execute("DELETE FROM series WHERE slot < ?", (cutoff,))
        self._db.execute("DELETE FROM domains WHERE hour < ?", (cutoff,))
        self._db.execute("DELETE FROM facets WHERE hour < ?", (cutoff,))
        self._last_cleanup = time.time()

    def clear(self) -> None:
        with self._lock:
            for table in ("series", "domains", "facets"):
                self._db.execute(f"DELETE FROM {table}")
            self._set_meta("last_ns", int(time.time() * 1_000_000_000))

    # reading the numbers back ---------------------------------------------

    def _tz(self):
        try:
            return zoneinfo.ZoneInfo(self.timezone)
        except (zoneinfo.ZoneInfoNotFoundError, ValueError):
            return zoneinfo.ZoneInfo("UTC")

    def _edges(self, span: int, bucket: int, now: float) -> list[int]:
        tz = self._tz()
        start = now - span
        if bucket >= 86400:
            day = datetime.fromtimestamp(start, tz).replace(hour=0, minute=0, second=0, microsecond=0)
            edges = []
            while day.timestamp() < now:
                edges.append(int(day.timestamp()))
                day = (day + timedelta(days=1, hours=2)).replace(hour=0)
            return edges
        offset = int(datetime.fromtimestamp(now, tz).utcoffset().total_seconds())
        first = int((start + offset) // bucket * bucket - offset)
        return list(range(first, int(now) + 1, bucket)) or [first]

    def summary(self, range_key: str, profile: str = "", device: str = "") -> dict:
        span, bucket = RANGES.get(range_key, RANGES["24h"])
        now = time.time()
        edges = self._edges(span, bucket, now)
        since = edges[0]
        if range_key == "30m":
            db = self._open(":memory:")
            raw = self.fetch_since(int(since * 1_000_000_000), max_pages=10)
            self._write(db, raw, slot_size=60, hour_size=60)
            result = self._query(db, edges, since, profile, device)
            db.close()
        else:
            with self._lock:
                result = self._query(self._db, edges, since, profile, device)
        result.update(range=range_key, since=since, until=int(now), bucket=bucket)
        return result

    def _query(self, db: sqlite3.Connection, edges: list[int], since: int, profile: str, device: str) -> dict:
        cond, args = ["{t} >= ?"], [since]
        if profile:
            cond.append("profile = ?")
            args.append(profile)
        if device:
            cond.append("device = ?")
            args.append(device)
        where_slot = " AND ".join(cond).format(t="slot")
        hour_since = since - since % 3600
        where_hour = " AND ".join(cond).format(t="hour")
        hour_args = [hour_since] + args[1:]

        buckets = [{"t": e, "queries": 0, "blocked": 0} for e in edges]
        totals = Counter()
        per_device: dict[str, Counter] = {}
        fold = self._folder()
        for slot, dev, status, n in db.execute(
                f"SELECT slot, device, status, SUM(n) FROM series WHERE {where_slot} GROUP BY slot, device, status", args):
            i = bisect_right(edges, slot) - 1
            if i < 0:
                continue
            buckets[i]["queries"] += n
            totals["queries"] += n
            totals[status] += n
            dev = fold(dev)
            per_device.setdefault(dev, Counter())["queries"] += n
            if status == "blocked":
                buckets[i]["blocked"] += n
                per_device[dev]["blocked"] += n

        def top(sql: str, extra: list | None = None, limit: int = 50) -> list[tuple]:
            return db.execute(sql + f" LIMIT {limit}", hour_args + (extra or [])).fetchall()

        resolved = top(f"SELECT domain, SUM(n) c FROM domains WHERE {where_hour} AND status != 'blocked' "
                       "GROUP BY domain ORDER BY c DESC")
        blocked = top(f"SELECT domain, SUM(n) c, MAX(reason) FROM domains WHERE {where_hour} AND status = 'blocked' "
                      "GROUP BY domain ORDER BY c DESC")
        roots = top(f"SELECT root, SUM(n) c FROM domains WHERE {where_hour} AND status != 'blocked' "
                    "GROUP BY root ORDER BY c DESC")
        allowed = top(f"SELECT domain, SUM(n) c, MAX(reason) FROM domains WHERE {where_hour} AND status = 'allowed' "
                      "GROUP BY domain ORDER BY c DESC", limit=20)
        reasons = Counter()
        for reason, n in db.execute(f"SELECT reason, SUM(n) FROM domains WHERE {where_hour} AND status = 'blocked' "
                                    "GROUP BY reason", hour_args):
            for label in (reason or "Other").split(", "):
                reasons[label] += n
        facets: dict[str, Counter] = {}
        for facet, value, n in db.execute(f"SELECT facet, value, SUM(n) FROM facets WHERE {where_hour} "
                                          "GROUP BY facet, value", hour_args):
            facets.setdefault(facet, Counter())[value] = n

        devices_meta = {d["key"]: d for d in self.syncer.devices}
        ip_names = {ip: info["name"] for ip, info in self.syncer.ip_index.items()}

        def device_name(key: str) -> str:
            if key in devices_meta:
                return devices_meta[key]["label"]
            return key.removeprefix("ip:")

        def ranked(counter: Counter, limit: int = 50) -> list[dict]:
            return [{"name": k, "count": v} for k, v in counter.most_common(limit)]

        companies = facets.get("company", Counter())
        return {
            "totals": {"queries": totals["queries"], "blocked": totals["blocked"], "allowed": totals["allowed"]},
            "series": buckets,
            "resolved": [{"name": d, "count": c} for d, c in resolved],
            "blocked": [{"name": d, "count": c, "reason": r} for d, c, r in blocked],
            "allowed": [{"name": d, "count": c, "reason": r} for d, c, r in allowed],
            "roots": [{"name": d, "count": c} for d, c in roots],
            "reasons": ranked(reasons, 20),
            "devices": sorted(({"key": k, "name": device_name(k), "count": v["queries"], "blocked": v["blocked"]}
                               for k, v in per_device.items()), key=lambda d: -d["count"])[:50],
            "ips": [{"name": ip, "device": ip_names.get(ip, ""), "count": n}
                    for ip, n in facets.get("ip", Counter()).most_common(50)],
            "companies": [{"id": k, "name": self.companies.names.get(k, k), "count": v}
                          for k, v in companies.most_common()],
            "transport": ranked(facets.get("transport", Counter())),
            "dnssec": {"yes": facets.get("dnssec", Counter())["yes"], "no": facets.get("dnssec", Counter())["no"]},
            "types": ranked(facets.get("type", Counter()), 20),
            "upstreams": ranked(facets.get("upstream", Counter()), 20),
        }

    def _folder(self):
        """Rows saved before a device was known carry its address; count them under the device."""
        index = self.syncer.ip_index

        def fold(key: str) -> str:
            if key.startswith("ip:"):
                who = index.get(key[3:])
                if who:
                    return who["key"]
            return key
        return fold

    def device_activity(self, hours: int = 24) -> dict[str, dict]:
        """Queries per device over the last few hours, for the Devices page."""
        since = int(time.time()) - hours * 3600
        out: dict[str, dict] = {}
        with self._lock:
            rows = self._db.execute("SELECT device, status, SUM(n), MAX(slot) FROM series WHERE slot >= ? "
                                    "GROUP BY device, status", (since,)).fetchall()
        fold = self._folder()
        for dev, status, n, last in rows:
            item = out.setdefault(fold(dev), {"queries": 0, "blocked": 0, "last": 0})
            item["queries"] += n
            if status == "blocked":
                item["blocked"] += n
            item["last"] = max(item["last"], last)
        return out
