"""Keeps the engine in line with what the dashboard says.

Every time something changes (and once a minute anyway, to pick up new
tailnet devices) the syncer works out:

* which device belongs to which profile,
* which lists each profile wants, downloads them and compiles them with
  per-profile $client scoping,
* the hand-written rules (denylist, allowlist, rewrites, parental services,
  built-in security rules),
* the engine's own settings and one engine "client" per device, which carries
  per-device switches like SafeSearch, Safe Browsing, recreation time and the
  profile's upstream provider.

Then it pushes only what changed.
"""

from __future__ import annotations

import concurrent.futures
import hashlib
import json
import logging
import os
import threading
import time
import urllib.error
import urllib.request
import zoneinfo
from collections import defaultdict
from pathlib import Path
from typing import Any

from . import rules as R
from .catalog import Catalog
from .config import Config
from .engine import Engine, EngineError
from .store import Store
from .tailnet import Tailnet

log = logging.getLogger("mydns.sync")

MAX_LIST_BYTES = 128 * 1024 * 1024
DAY_KEYS = {"monday": "mon", "tuesday": "tue", "wednesday": "wed", "thursday": "thu",
            "friday": "fri", "saturday": "sat", "sunday": "sun"}
SAFE_SEARCH_ENGINES = ("bing", "duckduckgo", "ecosia", "google", "pixabay", "yandex")
USER_AGENT = "mydns/0.1 (self-hosted DNS filter)"
CHECK_DOMAIN = "check.mydns.home.arpa"


def _digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()


def _ms(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return (int(h) * 60 + int(m)) * 60_000


def label_key(rule: str) -> str:
    """A rule without its $client part, so labels survive devices moving between profiles."""
    pattern, mods = R.split_modifiers(rule)
    mods = [m for m in mods if not m.startswith("client=")]
    return pattern + ("$" + ",".join(mods) if mods else "")


def _valid_tz(name: str) -> str:
    try:
        zoneinfo.ZoneInfo(name)
        return name
    except (zoneinfo.ZoneInfoNotFoundError, ValueError):
        return "Local"


class Syncer:
    def __init__(self, cfg: Config, store: Store, catalog: Catalog, engine: Engine, tailnet: Tailnet):
        self.cfg = cfg
        self.store = store
        self.catalog = catalog
        self.engine = engine
        self.tailnet = tailnet
        self.cache_dir = cfg.data_dir / "cache"
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        cfg.lists_dir.mkdir(parents=True, exist_ok=True)
        self.meta_path = self.cache_dir / "lists.json"
        self.meta: dict[str, dict] = self._load_meta()

        self._wake = threading.Event()
        self._apply_lock = threading.Lock()
        self._force_download: set[str] | None = None
        self._pushed: dict[str, str] = {}
        self._engine_epoch: Any = None

        self.services: dict[str, dict] = {}
        self.service_groups: list[str] = []
        self._services_loaded = 0.0
        self.devices: list[dict] = []
        self.ip_index: dict[str, dict] = {}
        self.rule_labels: dict[str, str] = {}
        self.filter_index: dict[int, dict] = {}
        self.status: dict[str, Any] = {
            "engine": {"ok": False, "version": "", "error": ""},
            "last_apply": None, "last_error": "", "applying": False, "lists": {},
            "last_list_update": self.meta.get("_last_full", {}).get("at"),
            "applied_revision": -1,
        }

    # scheduling ----------------------------------------------------------

    def start(self) -> None:
        threading.Thread(target=self._loop, name="mydns-sync", daemon=True).start()

    def request(self, download: set[str] | None = None, all_lists: bool = False) -> None:
        if all_lists:
            self._force_download = {"*"}
        elif download:
            self._force_download = (self._force_download or set()) | download
        self._wake.set()

    def _loop(self) -> None:
        while True:
            self._wake.wait(timeout=60)
            self._wake.clear()
            time.sleep(0.4)  # let a burst of edits settle
            try:
                self.apply()
            except Exception as exc:  # keep the loop alive no matter what
                log.exception("sync failed")
                self.status["last_error"] = str(exc)

    # list cache ----------------------------------------------------------

    def _load_meta(self) -> dict:
        try:
            return json.loads(self.meta_path.read_text())
        except (OSError, ValueError):
            return {}

    def _save_meta(self) -> None:
        tmp = self.meta_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.meta, indent=1, sort_keys=True))
        os.replace(tmp, self.meta_path)

    def _raw_path(self, list_id: str) -> Path:
        return self.cache_dir / f"{list_id}.txt"

    def _download(self, item: dict) -> None:
        lid = item["id"]
        meta = self.meta.setdefault(lid, {})
        errors = []
        for url in item.get("urls") or []:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept-Encoding": "identity"})
            same = meta.get("url") == url and self._raw_path(lid).exists()
            if same and meta.get("etag"):
                req.add_header("If-None-Match", meta["etag"])
            if same and meta.get("last_modified"):
                req.add_header("If-Modified-Since", meta["last_modified"])
            try:
                with urllib.request.urlopen(req, timeout=90) as resp:
                    body = resp.read(MAX_LIST_BYTES + 1)
                    if len(body) > MAX_LIST_BYTES:
                        raise ValueError("list is larger than 128 MB")
                    etag = resp.headers.get("ETag", "")
                    last_modified = resp.headers.get("Last-Modified", "")
            except urllib.error.HTTPError as exc:
                if exc.code == 304:
                    meta.update(fetched_at=time.time(), error="")
                    return
                errors.append(f"{url}: HTTP {exc.code}")
                continue
            except (urllib.error.URLError, OSError, ValueError) as exc:
                errors.append(f"{url}: {getattr(exc, 'reason', exc)}")
                continue
            text = body.decode("utf-8", errors="replace")
            if "<html" in text[:2000].lower():
                errors.append(f"{url}: got a web page instead of a list")
                continue
            sha = hashlib.sha256(body).hexdigest()
            raw = self._raw_path(lid)
            tmp = raw.with_suffix(".part")
            tmp.write_bytes(body)
            os.replace(tmp, raw)
            changed = sha != meta.get("sha")
            meta.update(url=url, etag=etag, last_modified=last_modified, fetched_at=time.time(),
                        sha=sha, size=len(body), error="")
            if changed:
                meta["updated_at"] = time.time()
            return
        meta["error"] = "; ".join(errors) or "no download address"
        meta["fetched_at"] = time.time()

    def _refresh_downloads(self, list_ids: set[str]) -> None:
        hours = self.store.get()["settings"]["list_refresh_hours"]
        force = self._force_download or set()
        self._force_download = None
        due = []
        for lid in sorted(list_ids):
            item = self.catalog.list(lid)
            if not item:
                continue
            meta = self.meta.get(lid, {})
            stale = time.time() - meta.get("fetched_at", 0) > hours * 3600
            failed_recently = meta.get("error") and time.time() - meta.get("fetched_at", 0) < 600
            missing = not self._raw_path(lid).exists()
            if "*" in force or lid in force or (missing and not failed_recently) or (stale and not failed_recently):
                due.append(item)
        if not due:
            return
        log.info("downloading %d list(s)", len(due))
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(self._download, due))
        if "*" in force or len(due) == len(list_ids):
            self.meta["_last_full"] = {"at": time.time()}
            self.status["last_list_update"] = time.time()
        self._save_meta()

    def _compile(self, lid: str, client: str) -> tuple[str, int] | None:
        """Write the engine-ready file for one list; returns (engine path, rule count)."""
        item = self.catalog.list(lid)
        raw = self._raw_path(lid)
        if not item or not raw.exists():
            return None
        meta = self.meta.setdefault(lid, {})
        out = self.cfg.lists_dir / f"{lid}.txt"
        engine_path = f"{self.cfg.engine_lists_dir}/{lid}.txt"
        key = {"sha": meta.get("sha"), "client": client, "v": 3}
        if meta.get("compiled") == key and out.exists():
            return engine_path, meta.get("rules", 0)
        header = f"! mydns: {item['name']}\n! source: {meta.get('url', '')}\n"
        tmp = out.with_suffix(".part")
        count = 0
        passthrough = item["format"] == "dns" and item["kind"] == "block" and client == ""
        with raw.open("r", encoding="utf-8", errors="replace") as src, tmp.open("w", encoding="utf-8") as dst:
            dst.write(header)
            if passthrough:
                for line in src:
                    dst.write(line if line.endswith("\n") else line + "\n")
                    stripped = line.strip()
                    if stripped and stripped[0] not in "!#[":
                        count += 1
            else:
                for rule in R.compile_list(src, item["format"], item["kind"], client):
                    dst.write(rule + "\n")
                    count += 1
        os.replace(tmp, out)
        meta["compiled"] = key
        meta["rules"] = count
        return engine_path, count

    # devices -------------------------------------------------------------

    def _collect_devices(self, state: dict) -> list[dict]:
        tail = self.tailnet.devices()
        devices: list[dict] = [d.public() for d in tail] if tail else []
        known_ips = {ip for d in devices for ip in d["ips"]}
        for key, dev in state["devices"].items():
            if dev.get("manual") and not set(dev["ips"]) & known_ips:
                devices.append({"key": key, "name": dev.get("name") or dev["ips"][0], "ips": dev["ips"],
                                "dns_name": "", "os": "", "user": "", "tags": [], "online": False,
                                "last_seen": "", "self": False, "source": "manual"})
        profiles = state["profiles"]
        default_id = state["settings"]["default_profile"]
        for dev in devices:
            extra = state["devices"].get(dev["key"], {})
            dev["nickname"] = extra.get("nickname", "")
            dev["label"] = dev["nickname"] or dev["name"]
            dev["profile"], dev["assigned_by"] = self._profile_for(dev, profiles, default_id)
        return devices

    @staticmethod
    def _profile_for(dev: dict, profiles: dict, default_id: str) -> tuple[str, str]:
        ordered = sorted(profiles.values(), key=lambda p: (p["id"] != default_id, p["name"].lower()))
        for p in ordered:
            if dev["key"] in p["assign"]["devices"] or set(dev["ips"]) & set(p["assign"]["devices"]):
                return p["id"], "device"
        for p in ordered:
            if set(dev.get("tags") or []) & set(p["assign"]["tags"]):
                return p["id"], "tag"
        for p in ordered:
            if dev.get("user") and dev["user"] in p["assign"]["users"]:
                return p["id"], "user"
        return default_id, "default"

    # services ------------------------------------------------------------

    def _load_services(self) -> None:
        if self.services and time.time() - self._services_loaded < 86400:
            return
        data = self.engine.blocked_services_catalog()
        services = {}
        for svc in data.get("blocked_services") or []:
            services[svc["id"]] = {
                "id": svc["id"], "name": svc.get("name", svc["id"]), "group": svc.get("group_id", ""),
                "rules": svc.get("rules") or [], "icon": svc.get("icon_svg", ""),
            }
        if services:
            self.services = services
            self.service_groups = [g.get("id") for g in data.get("groups") or [] if g.get("id")]
            self._services_loaded = time.time()

    def list_info(self) -> dict[str, dict]:
        """What we know about every list ever downloaded, for the pickers."""
        out = {}
        for lid, meta in self.meta.items():
            if lid.startswith("_"):
                continue
            out[lid] = {"rules": meta.get("rules", 0), "updated": meta.get("updated_at"),
                        "fetched": meta.get("fetched_at"), "error": meta.get("error", ""), "size": meta.get("size", 0)}
        return out

    def services_public(self) -> list[dict]:
        return [{"id": s["id"], "name": s["name"], "group": s["group"], "icon": s["icon"]}
                for s in sorted(self.services.values(), key=lambda s: s["name"].lower())]

    def _expand_services(self, profile: dict) -> tuple[dict[str, bool], list[str], list[str], bool]:
        """Return (service id -> recreation allowed, extra list ids, builtin domain keys, adult lookup)."""
        pc = profile["parentalControl"]
        services: dict[str, bool] = {}
        lists: list[str] = []
        domain_sets: list[str] = []
        adult = False
        for entry in pc["services"]:
            if entry["active"]:
                services[entry["id"]] = services.get(entry["id"], True) and entry["recreation"]
        for entry in pc["categories"]:
            if not entry["active"]:
                continue
            cat = self.catalog.category(entry["id"]) or {}
            lists += cat.get("lists", [])
            if cat.get("domains"):
                domain_sets.append(cat["domains"])
            if cat.get("engine") == "parental":
                adult = True
            ids = list(cat.get("services", []))
            for group in cat.get("service_groups", []):
                ids += [s["id"] for s in self.services.values() if s["group"] == group]
            for sid in ids:
                services[sid] = services.get(sid, True) and entry["recreation"]
        if pc["blockBypass"]:
            lists += self.catalog.bypass.get("lists", [])
            for sid in self.catalog.bypass.get("services", []):
                services[sid] = False
        if self.services:
            services = {sid: rec for sid, rec in services.items() if sid in self.services}
        return services, lists, domain_sets, adult

    def lists_for(self, profile: dict) -> list[str]:
        out: list[str] = list(profile["privacy"]["blocklists"])
        for nid in profile["privacy"]["natives"]:
            native = self.catalog.native(nid)
            if native:
                out.append(native["list"])
        if profile["privacy"]["disguisedTrackers"]:
            out += self.catalog.disguised_trackers.get("lists", [])
        if profile["privacy"]["allowAffiliate"]:
            out += self.catalog.affiliate.get("lists", [])
        for feature in self.catalog.security_features:
            if profile["security"].get(feature["id"]):
                out += feature.get("lists", [])
        out += profile["security"].get("lists", [])
        _, extra, _, _ = self._expand_services(profile)
        out += extra
        return [lid for lid in dict.fromkeys(out) if self.catalog.list(lid)]

    # rules ---------------------------------------------------------------

    def _build_rules(self, profiles: dict, ips: dict[str, list[str]], default_id: str) -> tuple[list[str], dict[str, str]]:
        lines = ["! Generated by mydns. Anything edited here is overwritten on the next sync.",
                 # answered locally so the Setup page can tell whether a device uses mydns
                 f"||{CHECK_DOMAIN}^$dnsrewrite=NXDOMAIN;;"]
        labels: dict[str, str] = {}

        def add(rules: list[str], label: str) -> None:
            for rule in rules:
                lines.append(rule)
                labels[label_key(rule)] = label

        builtin = self.catalog.builtin_domains
        for pid, p in sorted(profiles.items(), key=lambda kv: kv[1]["name"].lower()):
            client = R.scope({pid}, ips, default_id)
            if client is None:
                continue
            lines.append(f"! profile: {p['name']} ({pid})")
            add(R.domain_rules([e["id"] for e in p["allowlist"] if e["active"]], client, allow=True), "Allowlist")
            add(R.domain_rules([e["id"] for e in p["denylist"] if e["active"]], client), "Denylist")
            add(R.domain_rules(p["security"].get("tlds", []), client), "Blocked TLDs")
            for feature in self.catalog.security_features:
                if not p["security"].get(feature["id"]):
                    continue
                if feature.get("domains"):
                    add(R.domain_rules(builtin.get(feature["domains"], []), client), feature["name"])
                if feature.get("rules") == "rebinding":
                    add(R.rebinding_rules(client), feature["name"])
                if feature.get("rules") == "punycode":
                    add(R.punycode_rules(client), feature["name"])
            services, _, domain_sets, _ = self._expand_services(p)
            for key in domain_sets:
                add(R.domain_rules(builtin.get(key, []), client), "Parental control")
            has_recreation = bool(p["parentalControl"]["recreation"]["times"])
            for sid, recreation in sorted(services.items()):
                if recreation and has_recreation:
                    continue  # handled by the engine's schedule
                svc = self.services.get(sid)
                if svc:
                    add(R.service_rules(svc["rules"], client), f"Parental control: {svc['name']}")
            add(R.rewrite_rules(p["rewrites"], client), "Rewrite")
        return lines, labels

    # engine-side settings ------------------------------------------------

    def _schedule(self, profile: dict) -> dict:
        rec = profile["parentalControl"]["recreation"]
        sched: dict[str, Any] = {"time_zone": _valid_tz(rec.get("timezone") or self.cfg.timezone)}
        for day, window in rec["times"].items():
            start = _ms(window["start"])
            end = 86_400_000 if window["end"] == "00:00" else _ms(window["end"])
            if end > start:
                sched[DAY_KEYS[day]] = {"start": start, "end": end}
        return sched

    def _engine_profile(self, profile: dict, default_upstreams: list[str]) -> dict:
        services, _, _, adult = self._expand_services(profile)
        has_recreation = bool(profile["parentalControl"]["recreation"]["times"])
        recreation_ids = sorted(sid for sid, rec in services.items() if rec and has_recreation)
        pc = profile["parentalControl"]
        safe = {"enabled": pc["safeSearch"] or pc["youtubeRestrictedMode"]}
        for eng in SAFE_SEARCH_ENGINES:
            safe[eng] = pc["safeSearch"]
        safe["youtube"] = pc["youtubeRestrictedMode"]
        upstreams = self.catalog.upstreams_for(profile["upstream"]) or default_upstreams
        return {
            "safebrowsing": bool(profile["security"].get("safeBrowsing")),
            "parental": adult,
            "safe_search": safe,
            "blocked_services": recreation_ids,
            "schedule": self._schedule(profile),
            "upstreams": upstreams,
            "logs": profile["settings"]["logs"],
        }

    def _push(self, key: str, payload: Any, fn) -> bool:
        digest = _digest(payload)
        if self._pushed.get(key) == digest:
            return False
        fn()
        self._pushed[key] = digest
        return True

    def _push_global(self, settings: dict, default: dict, any_logs: bool) -> None:
        upstreams = default["upstreams"] or ["https://dns.quad9.net/dns-query"]
        cache = settings["cache"]
        dns = {
            "upstream_dns": upstreams,
            "bootstrap_dns": settings["bootstrap"],
            "upstream_mode": settings["upstream_mode"],
            "cache_enabled": cache["enabled"],
            "cache_size": cache["size_mb"] * 1024 * 1024,
            "cache_optimistic": cache["optimistic"],
            "cache_ttl_min": 300 if cache["boost"] else 0,
            "dnssec_enabled": settings["dnssec"],
            "blocking_mode": settings["block_mode"],
            "ratelimit": 0,
            "protection_enabled": True,
        }
        self._push("dns", dns, lambda: self.engine.dns_config(dns))
        self._push("filtering", 1, lambda: self.engine.filtering_config(True, 0))
        qlog = {"enabled": any_logs, "interval": settings["logs"]["retention"] * 1000,
                "anonymize_client_ip": settings["logs"]["drop_ip"], "ignored": [], "ignored_enabled": False}
        self._push("querylog", qlog, lambda: self.engine.querylog_config(qlog))
        stats = {"enabled": True, "interval": settings["stats_retention"] * 1000, "ignored": [], "ignored_enabled": False}
        self._push("stats", stats, lambda: self.engine.stats_config(stats))
        self._push("safebrowsing", default["safebrowsing"], lambda: self.engine.safebrowsing(default["safebrowsing"]))
        self._push("parental", default["parental"], lambda: self.engine.parental(default["parental"]))
        self._push("safesearch", default["safe_search"], lambda: self.engine.safesearch(default["safe_search"]))
        svc = {"ids": default["blocked_services"], "schedule": default["schedule"]}
        self._push("services", svc, lambda: self.engine.blocked_services(svc["ids"], svc["schedule"]))

    def _sync_clients(self, devices: list[dict], engine_profiles: dict[str, dict], default_id: str) -> None:
        current = {c["name"]: c for c in (self.engine.clients().get("clients") or [])}
        default_up = engine_profiles[default_id]["upstreams"]
        desired: dict[str, dict] = {}
        used_ids: set[str] = set()
        for dev in devices:
            ids = [ip for ip in dev["ips"] if ip not in used_ids]
            if not ids:
                continue
            used_ids.update(ids)
            ep = engine_profiles[dev["profile"]]
            name = f"{dev['label']} ({ids[0]})"[:60]
            desired[name] = {
                "name": name,
                "ids": ids,
                "use_global_settings": False,
                "filtering_enabled": True,
                "parental_enabled": ep["parental"],
                "safebrowsing_enabled": ep["safebrowsing"],
                "safe_search": ep["safe_search"],
                "use_global_blocked_services": False,
                "blocked_services": ep["blocked_services"],
                "blocked_services_schedule": ep["schedule"],
                "upstreams": [] if ep["upstreams"] == default_up else ep["upstreams"],
                "tags": [],
                "ignore_querylog": not ep["logs"],
                "ignore_statistics": not ep["logs"],
            }
        for name in current:
            if name not in desired:
                self.engine.delete_client(name)
        for name, client in desired.items():
            have = current.get(name)
            if have is None:
                self.engine.add_client(client)
                continue
            comparable = {k: have.get(k) for k in client}
            if _digest(comparable) != _digest(client):
                self.engine.update_client(name, client)

    def _sync_filters(self, desired: dict[str, tuple[str, str]], changed_files: set[str]) -> dict[str, str]:
        """desired maps engine path -> (list id, display name). Returns list id -> error."""
        errors: dict[str, str] = {}
        status = self.engine.filtering_status()
        existing = {f["url"]: f for f in status.get("filters") or []}
        for url in existing:
            if url not in desired:
                self.engine.remove_filter(url)
                self._engine_touched = True
        needs_refresh = False
        for url, (lid, name) in desired.items():
            label = f"mydns: {name}"
            try:
                if url not in existing:
                    self.engine.add_filter(label, url)
                    self._engine_touched = True
                else:
                    if existing[url].get("name") != label:
                        self.engine.rename_filter(url, label)
                    if lid in changed_files:
                        needs_refresh = True
            except EngineError as exc:
                log.warning("list %s: %s", lid, exc)
                errors[lid] = "The engine wouldn't load this list: " + str(exc).split(": ", 1)[-1]
        if needs_refresh:
            self.engine.refresh_filters()
            self._engine_touched = True
        index = {}
        for f in self.engine.filtering_status().get("filters") or []:
            lid = Path(f["url"]).stem
            item = self.catalog.list(lid)
            index[f["id"]] = {"list": lid, "name": item["name"] if item else f.get("name", ""),
                              "rules": f.get("rules_count", 0), "updated": f.get("last_updated", "")}
        self.filter_index = index
        return errors

    # the whole thing -----------------------------------------------------

    def apply(self) -> None:
        with self._apply_lock:
            self.status["applying"] = True
            try:
                self._apply()
                self.status["last_error"] = ""
            except EngineError as exc:
                self.status["engine"].update(ok=False, error=str(exc))
                self.status["last_error"] = str(exc)
                log.warning("%s", exc)
            finally:
                self.status["applying"] = False
                self.status["last_apply"] = time.time()

    def _apply(self) -> None:
        state = self.store.get()
        revision = state["revision"]
        self._engine_touched = False
        profiles = state["profiles"]
        settings = state["settings"]
        default_id = settings["default_profile"]

        engine_status = self.engine.ensure_ready(wait=60)
        self.status["engine"] = {"ok": True, "version": engine_status.get("version", ""), "error": ""}
        epoch = engine_status.get("start_time")
        if epoch != self._engine_epoch:
            self._pushed.clear()  # engine restarted: push everything again
            self._engine_epoch = epoch
        self._load_services()

        devices = self._collect_devices(state)
        self.devices = devices
        self.ip_index = {ip: {"key": d["key"], "name": d["label"], "profile": d["profile"]}
                         for d in devices for ip in d["ips"]}
        ips: dict[str, list[str]] = {pid: [] for pid in profiles}
        for dev in devices:
            ips.setdefault(dev["profile"], []).extend(dev["ips"])

        wanted: dict[str, set[str]] = defaultdict(set)
        for pid, profile in profiles.items():
            for lid in self.lists_for(profile):
                wanted[lid].add(pid)

        self._refresh_downloads(set(wanted))

        desired: dict[str, tuple[str, str]] = {}
        changed: set[str] = set()
        list_status = {}
        for lid, pids in sorted(wanted.items()):
            client = R.scope(pids, ips, default_id)
            meta = self.meta.get(lid, {})
            item = self.catalog.list(lid) or {"name": lid}
            entry = {"profiles": sorted(pids), "error": meta.get("error", ""), "updated": meta.get("updated_at"),
                     "fetched": meta.get("fetched_at"), "size": meta.get("size", 0), "rules": meta.get("rules", 0),
                     "active": client is not None}
            if client is not None:
                before = meta.get("compiled")
                result = self._compile(lid, client)
                if result:
                    path, count = result
                    entry["rules"] = count
                    if count:
                        desired[path] = (lid, item["name"])
                    elif not entry["error"]:
                        entry["error"] = "The list downloaded fine but has no rules that work at the DNS level."
                    if self.meta.get(lid, {}).get("compiled") != before:
                        changed.add(lid)
            list_status[lid] = entry
        self._save_meta()
        for lid, error in self._sync_filters(desired, changed).items():
            if lid in list_status:
                list_status[lid]["error"] = error
        for info in self.filter_index.values():
            if info["list"] in list_status and info["rules"]:
                list_status[info["list"]]["rules"] = info["rules"]
        self.status["lists"] = list_status

        user_rules, labels = self._build_rules(profiles, ips, default_id)
        self.rule_labels.update(labels)  # old labels stay useful for older log entries
        if self._push("rules", user_rules, lambda: self.engine.set_rules(user_rules)):
            self._engine_touched = True

        default_up = self.catalog.upstreams_for(profiles[default_id]["upstream"]) or ["https://dns.quad9.net/dns-query"]
        engine_profiles = {pid: self._engine_profile(p, default_up) for pid, p in profiles.items()}
        any_logs = any(p["settings"]["logs"] for p in profiles.values())
        self._push_global(settings, engine_profiles[default_id], any_logs)
        self._push("clients", [devices, engine_profiles], lambda: self._sync_clients(devices, engine_profiles, default_id))

        # tidy compiled files nobody uses any more
        keep = {Path(p).name for p in desired}
        for f in self.cfg.lists_dir.glob("*.txt"):
            if f.name not in keep:
                try:
                    f.unlink()
                except OSError:
                    pass
        if self._engine_touched:
            time.sleep(1.5)  # the engine rebuilds its filters in the background
        self.status["applied_revision"] = revision

    # helpers for the API -------------------------------------------------

    def describe_block(self, entry: dict) -> str:
        """Human label for why the engine filtered a query."""
        reason = entry.get("reason", "")
        if reason == "FilteredSafeBrowsing":
            return "Safe Browsing"
        if reason == "FilteredParental":
            return "Adult content lookup"
        if reason == "FilteredSafeSearch":
            return "SafeSearch"
        if reason == "FilteredBlockedService":
            name = entry.get("service_name") or ""
            svc = self.services.get(name)
            return "Parental control: " + (svc["name"] if svc else name or "service")
        labels = []
        for rule in entry.get("rules") or []:
            fid = rule.get("filter_list_id")
            info = self.filter_index.get(fid)
            if info:
                labels.append(info["name"])
            else:
                labels.append(self.rule_labels.get(label_key(rule.get("text", "")), "Custom rule"))
        return ", ".join(dict.fromkeys(labels)) or reason
