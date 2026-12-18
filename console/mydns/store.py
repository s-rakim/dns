"""Profiles and server settings, kept in one JSON file.

The shape of a profile deliberately follows the way NextDNS describes its own
profiles (security / privacy / parentalControl / denylist / allowlist /
settings), so anyone who knows one can read the other.
"""

from __future__ import annotations

import copy
import json
import os
import re
import secrets
import string
import threading
import time
from pathlib import Path
from typing import Any, Callable

from .catalog import Catalog
from .rules import normalize_domain

WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
LOG_RETENTION = [3600, 21600, 86400, 604800, 2592000, 7776000, 15552000, 31536000]
STATS_RETENTION = [86400, 604800, 2592000, 7776000]
UPSTREAM_MODES = ["load_balance", "parallel", "fastest_addr"]
BLOCK_MODES = ["default", "nxdomain", "refused", "null_ip"]
TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)(:00)?$")


def new_id(existing: set[str]) -> str:
    alphabet = string.ascii_lowercase + string.digits
    while True:
        candidate = "".join(secrets.choice(alphabet) for _ in range(6))
        if candidate not in existing and not candidate.isdigit():
            return candidate


def _bool(value: Any, default: bool = False) -> bool:
    return value if isinstance(value, bool) else default


def _domains(entries: Any, limit: int = 5000) -> list[dict]:
    out, seen = [], set()
    for item in entries if isinstance(entries, list) else []:
        raw = item.get("id") if isinstance(item, dict) else item
        domain = normalize_domain(str(raw or ""))
        if not domain or domain in seen:
            continue
        seen.add(domain)
        active = _bool(item.get("active"), True) if isinstance(item, dict) else True
        out.append({"id": domain, "active": active})
        if len(out) >= limit:
            break
    return out


def _time(value: Any) -> str | None:
    match = TIME_RE.match(str(value or ""))
    return f"{match.group(1)}:{match.group(2)}" if match else None


def _ips(values: Any) -> list[str]:
    import ipaddress

    out = []
    for v in values if isinstance(values, list) else []:
        try:
            out.append(str(ipaddress.ip_address(str(v).strip())))
        except ValueError:
            continue
    return sorted(set(out))


def default_profile(catalog: Catalog, name: str, timezone: str, starter: bool = True) -> dict:
    security = {f["id"]: bool(f.get("default")) and starter for f in catalog.security_features}
    security["tlds"] = []
    return {
        "name": name,
        "upstream": {"provider": "quad9", "variant": "secure", "params": {}, "custom": []},
        "security": security,
        "privacy": {
            "blocklists": list(catalog.default_blocklists) if starter else [],
            "natives": [],
            "disguisedTrackers": starter,
            "allowAffiliate": starter,
        },
        "parentalControl": {
            "services": [],
            "categories": [],
            "safeSearch": False,
            "youtubeRestrictedMode": False,
            "blockBypass": False,
            "recreation": {"timezone": timezone, "times": {}},
        },
        "denylist": [],
        "allowlist": [],
        "rewrites": [],
        "settings": {"logs": True},
        "assign": {"devices": [], "tags": [], "users": []},
    }


def normalize_profile(raw: dict, catalog: Catalog, timezone: str) -> dict:
    """Return a clean copy of a profile, dropping anything malformed."""
    base = default_profile(catalog, "Profile", timezone, starter=False)
    p: dict[str, Any] = {"id": str(raw.get("id", "")), "name": str(raw.get("name") or "Profile").strip()[:60]}

    up = raw.get("upstream") if isinstance(raw.get("upstream"), dict) else {}
    provider = str(up.get("provider") or "quad9")
    if provider != "custom" and not catalog.provider(provider):
        provider = "quad9"
    variant = str(up.get("variant") or "")
    if provider != "custom":
        prov = catalog.provider(provider)
        if not any(v["id"] == variant for v in prov["variants"]):
            variant = prov["variants"][0]["id"]
    params = {k: str(v).strip() for k, v in (up.get("params") or {}).items() if isinstance(k, str)}
    custom = [str(u).strip() for u in (up.get("custom") or []) if str(u).strip()][:8]
    p["upstream"] = {"provider": provider, "variant": variant, "params": params, "custom": custom}

    sec_in = raw.get("security") if isinstance(raw.get("security"), dict) else {}
    security = {f["id"]: _bool(sec_in.get(f["id"]), base["security"][f["id"]]) for f in catalog.security_features}
    tlds = []
    for t in sec_in.get("tlds") or []:
        tld = normalize_domain(str(t.get("id") if isinstance(t, dict) else t))
        if tld and "." not in tld and tld not in tlds:
            tlds.append(tld)
    security["tlds"] = tlds
    security["lists"] = [i for i in dict.fromkeys(sec_in.get("lists") or []) if catalog.list(i)]
    p["security"] = security

    priv_in = raw.get("privacy") if isinstance(raw.get("privacy"), dict) else {}
    p["privacy"] = {
        "blocklists": [i for i in dict.fromkeys(priv_in.get("blocklists") or []) if catalog.list(i)],
        "natives": [i for i in dict.fromkeys(priv_in.get("natives") or []) if catalog.native(i)],
        "disguisedTrackers": _bool(priv_in.get("disguisedTrackers")),
        "allowAffiliate": _bool(priv_in.get("allowAffiliate")),
    }

    pc_in = raw.get("parentalControl") if isinstance(raw.get("parentalControl"), dict) else {}

    def entries(items: Any, valid: Callable[[str], bool]) -> list[dict]:
        out, seen = [], set()
        for item in items if isinstance(items, list) else []:
            if not isinstance(item, dict):
                item = {"id": item}
            iid = str(item.get("id") or "")
            if not iid or iid in seen or not valid(iid):
                continue
            seen.add(iid)
            out.append({
                "id": iid,
                "active": _bool(item.get("active"), True),
                "recreation": _bool(item.get("recreation"), False),
            })
        return out

    rec_in = pc_in.get("recreation") if isinstance(pc_in.get("recreation"), dict) else {}
    times = {}
    for day in WEEKDAYS:
        window = (rec_in.get("times") or {}).get(day)
        if isinstance(window, dict):
            start, end = _time(window.get("start")), _time(window.get("end"))
            if start and end and (start < end or end == "00:00") and start != end:
                times[day] = {"start": start, "end": end}
    p["parentalControl"] = {
        "services": entries(pc_in.get("services"), lambda i: bool(re.fullmatch(r"[a-z0-9_]{1,40}", i))),
        "categories": entries(pc_in.get("categories"), lambda i: catalog.category(i) is not None),
        "safeSearch": _bool(pc_in.get("safeSearch")),
        "youtubeRestrictedMode": _bool(pc_in.get("youtubeRestrictedMode")),
        "blockBypass": _bool(pc_in.get("blockBypass")),
        "recreation": {"timezone": str(rec_in.get("timezone") or timezone)[:64], "times": times},
    }
    for cat in p["parentalControl"]["categories"]:
        if not catalog.category_allows_recreation(cat["id"]):
            cat["recreation"] = False

    p["denylist"] = _domains(raw.get("denylist"))
    p["allowlist"] = _domains(raw.get("allowlist"))

    rewrites, seen_rw = [], set()
    for rw in raw.get("rewrites") or []:
        if not isinstance(rw, dict):
            continue
        name = str(rw.get("name") or "").strip().lower()
        wildcard = name.startswith("*.")
        host = normalize_domain(name[2:] if wildcard else name)
        content = str(rw.get("content") or "").strip().lower().rstrip(".")
        if not host or not content:
            continue
        kind = _answer_kind(content)
        if not kind:
            continue
        key = (host, wildcard, content)
        if key in seen_rw:
            continue
        seen_rw.add(key)
        rewrites.append({"name": ("*." if wildcard else "") + host, "content": content, "type": kind})
    p["rewrites"] = rewrites[:500]

    st_in = raw.get("settings") if isinstance(raw.get("settings"), dict) else {}
    p["settings"] = {"logs": _bool(st_in.get("logs"), True)}

    as_in = raw.get("assign") if isinstance(raw.get("assign"), dict) else {}
    p["assign"] = {
        "devices": [str(d) for d in dict.fromkeys(as_in.get("devices") or []) if str(d).strip()][:500],
        "tags": [t for t in dict.fromkeys(str(t).strip() for t in as_in.get("tags") or []) if re.fullmatch(r"tag:[A-Za-z0-9_-]{1,60}", t)],
        "users": [u for u in dict.fromkeys(str(u).strip() for u in as_in.get("users") or []) if 0 < len(u) <= 120],
    }
    return p


def _answer_kind(content: str) -> str | None:
    import ipaddress

    try:
        ip = ipaddress.ip_address(content)
        return "A" if ip.version == 4 else "AAAA"
    except ValueError:
        return "CNAME" if normalize_domain(content) else None


def default_settings(profile_id: str) -> dict:
    return {
        "default_profile": profile_id,
        "upstream_mode": "load_balance",
        "bootstrap": ["9.9.9.9", "149.112.112.112", "1.1.1.1", "1.0.0.1"],
        "cache": {"enabled": True, "size_mb": 8, "optimistic": True, "boost": False},
        "dnssec": True,
        "block_mode": "default",
        "logs": {"retention": 7776000, "drop_ip": False},
        "stats_retention": 2592000,
        "list_refresh_hours": 24,
    }


def normalize_settings(raw: dict, profile_ids: set[str]) -> dict:
    base = default_settings(next(iter(sorted(profile_ids)), ""))
    s = dict(base)
    if raw.get("default_profile") in profile_ids:
        s["default_profile"] = raw["default_profile"]
    if raw.get("upstream_mode") in UPSTREAM_MODES:
        s["upstream_mode"] = raw["upstream_mode"]
    boot = [str(b).strip() for b in raw.get("bootstrap") or [] if str(b).strip()]
    if boot:
        s["bootstrap"] = boot[:6]
    cache = raw.get("cache") if isinstance(raw.get("cache"), dict) else {}
    size = cache.get("size_mb", base["cache"]["size_mb"])
    s["cache"] = {
        "enabled": _bool(cache.get("enabled"), True),
        "size_mb": int(size) if isinstance(size, (int, float)) and 1 <= size <= 512 else base["cache"]["size_mb"],
        "optimistic": _bool(cache.get("optimistic"), True),
        "boost": _bool(cache.get("boost"), False),
    }
    s["dnssec"] = _bool(raw.get("dnssec"), True)
    if raw.get("block_mode") in BLOCK_MODES:
        s["block_mode"] = raw["block_mode"]
    logs = raw.get("logs") if isinstance(raw.get("logs"), dict) else {}
    s["logs"] = {
        "retention": logs.get("retention") if logs.get("retention") in LOG_RETENTION else base["logs"]["retention"],
        "drop_ip": _bool(logs.get("drop_ip"), False),
    }
    if raw.get("stats_retention") in STATS_RETENTION:
        s["stats_retention"] = raw["stats_retention"]
    hours = raw.get("list_refresh_hours")
    if isinstance(hours, int) and 1 <= hours <= 168:
        s["list_refresh_hours"] = hours
    return s


def normalize_custom_list(raw: dict, existing: set[str]) -> dict | None:
    from urllib.parse import urlparse

    urls = raw.get("urls") if isinstance(raw.get("urls"), list) else []
    # a saved list keeps its address under "urls"; a new one from the API sends "url"
    url = str(raw.get("url") or (urls[0] if urls else "") or "").strip()
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None
    name = str(raw.get("name") or parsed.netloc).strip()[:80]
    kind = "allow" if raw.get("kind") == "allow" else "block"
    fmt = "browser" if raw.get("format") == "browser" else "dns"
    lid = str(raw.get("id") or "")
    if not re.fullmatch(r"custom-[a-z0-9]{6}", lid):
        lid = "custom-" + new_id({e.removeprefix("custom-") for e in existing})
    return {
        "id": lid, "name": name, "source": "Custom", "group": "custom", "kind": kind,
        "format": fmt, "urls": [url], "homepage": "", "description": "Added by you.",
    }


class Store:
    """Thread-safe JSON state with atomic writes."""

    def __init__(self, path: Path, catalog: Catalog, timezone: str):
        self.path = path
        self.catalog = catalog
        self.timezone = timezone
        self._lock = threading.RLock()
        self._state = self._load()

    def _load(self) -> dict:
        state: dict[str, Any] = {}
        if self.path.exists():
            try:
                state = json.loads(self.path.read_text())
            except (OSError, ValueError):
                backup = self.path.with_suffix(f".broken-{int(time.time())}.json")
                self.path.replace(backup)
                state = {}
        self.catalog.set_custom(state.get("custom_lists") or [])
        state = self._normalize(state)
        self._write(state)
        return state

    def _normalize(self, state: dict) -> dict:
        profiles: dict[str, dict] = {}
        for pid, raw in (state.get("profiles") or {}).items():
            if not re.fullmatch(r"[a-z0-9]{6}", str(pid)) or not isinstance(raw, dict):
                continue
            raw = dict(raw, id=pid)
            profiles[pid] = normalize_profile(raw, self.catalog, self.timezone)
        if not profiles:
            pid = new_id(set())
            starter = default_profile(self.catalog, "Default", self.timezone, starter=True)
            profiles[pid] = normalize_profile(dict(starter, id=pid), self.catalog, self.timezone)
        settings = normalize_settings(state.get("settings") or {}, set(profiles))
        custom_lists = []
        for item in state.get("custom_lists") or []:
            clean = normalize_custom_list(item, {c["id"] for c in custom_lists}) if isinstance(item, dict) else None
            if clean:
                custom_lists.append(clean)
        devices = {}
        for key, dev in (state.get("devices") or {}).items():
            if not isinstance(dev, dict):
                continue
            entry = {"nickname": str(dev.get("nickname") or "").strip()[:60]}
            if dev.get("manual"):
                ips = _ips(dev.get("ips"))
                if not ips:
                    continue
                entry.update({"manual": True, "ips": ips, "name": str(dev.get("name") or ips[0])[:60]})
            devices[str(key)[:80]] = entry
        return {
            "version": 1,
            "revision": int(state.get("revision") or 0),
            "settings": settings,
            "profiles": profiles,
            "custom_lists": custom_lists,
            "devices": devices,
        }

    def _write(self, state: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, indent=2, sort_keys=True))
        os.replace(tmp, self.path)

    def get(self) -> dict:
        with self._lock:
            return copy.deepcopy(self._state)

    def update(self, mutate: Callable[[dict], Any]) -> Any:
        """Run mutate() on a copy of the state, clean it up and save it."""
        with self._lock:
            draft = copy.deepcopy(self._state)
            result = mutate(draft)
            self.catalog.set_custom(draft.get("custom_lists") or [])
            draft["revision"] = int(self._state.get("revision", 0)) + 1
            clean = self._normalize(draft)
            self._write(clean)
            self._state = clean
            return result

    def replace(self, new_state: dict) -> None:
        self.update(lambda draft: (draft.clear(), draft.update(new_state)))
