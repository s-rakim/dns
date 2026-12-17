"""The console: a small JSON API plus the dashboard's static files.

Only the standard library is used, so the container needs nothing but Python.

There is no login by default. The dashboard trusts whoever can reach it over
the tailnet, so who gets in is decided by Tailscale (and its ACLs), the same
way it decides who can reach any other machine of yours. Three things keep
that safe:

* only addresses in MYDNS_TRUSTED_NETWORKS get an answer (tailnet + loopback);
* the Host header must be an IP address or one of mydns's own names, which
  stops DNS rebinding tricks from a web page;
* anything that changes settings needs an X-Mydns header, which a page on
  another site can't add.

Setting MYDNS_ADMIN_PASSWORD brings back a password screen for everyone.
"""

from __future__ import annotations

import base64
import copy
import csv
import gzip
import hashlib
import hmac
import io
import ipaddress
import json
import logging
import mimetypes
import re
import signal
import threading
import time
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable

from . import __version__
from . import config as config_mod
from .analytics import RANGES, Analytics, Companies, entry_status, is_tailnet, parse_ns, root_domain, transport
from .catalog import Catalog
from .engine import Engine, EngineError
from .rules import normalize_domain
from .store import Store, default_profile, new_id
from .sync import CHECK_DOMAIN, Syncer
from .tailnet import Tailnet

log = logging.getLogger("mydns")

COOKIE = "mydns_session"
SESSION_DAYS = 30
MAX_BODY = 16 * 1024 * 1024
LOGIN_WINDOW = 900
LOGIN_ATTEMPTS = 10
CSP = ("default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; "
       f"img-src 'self' data: http://*.{CHECK_DOMAIN} https://*.{CHECK_DOMAIN}; "
       "font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'")
REWRITE_REASONS = {"Rewrite", "RewriteEtcHosts", "RewriteRule", "FilteredSafeSearch"}

# Array-like parts of a profile that can be edited one item at a time.
# name in the URL -> (section, key inside the section or None, kind of item)
ITEM_SECTIONS = {
    "denylist": ("denylist", None, "domain"),
    "allowlist": ("allowlist", None, "domain"),
    "security.tlds": ("security", "tlds", "tld"),
    "security.lists": ("security", "lists", "list"),
    "privacy.blocklists": ("privacy", "blocklists", "list"),
    "privacy.natives": ("privacy", "natives", "native"),
    "parentalControl.services": ("parentalControl", "services", "service"),
    "parentalControl.categories": ("parentalControl", "categories", "category"),
}
DICT_ITEMS = {"denylist", "allowlist", "parentalControl.services", "parentalControl.categories"}
MERGE_SECTIONS = {"upstream", "security", "privacy", "parentalControl", "settings", "assign"}
REPLACE_SECTIONS = {"denylist", "allowlist", "rewrites"}


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


class Reply:
    """A non-JSON answer (file download)."""

    def __init__(self, body: bytes, content_type: str, filename: str = ""):
        self.body = body
        self.content_type = content_type
        self.filename = filename


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class App:
    def __init__(self, cfg, catalog: Catalog, store: Store, engine: Engine, tailnet: Tailnet,
                 syncer: Syncer, analytics: Analytics):
        self.cfg = cfg
        self.catalog = catalog
        self.store = store
        self.engine = engine
        self.tailnet = tailnet
        self.syncer = syncer
        self.analytics = analytics
        self._secret = hashlib.sha256(("mydns-session:" + cfg.secret).encode()).digest()
        self._pw_tag = hashlib.sha256(("pw:" + cfg.admin_password).encode()).hexdigest()[:16]
        self._failures: dict[str, list[float]] = {}
        self._fail_lock = threading.Lock()
        self.routes: list[tuple[str, re.Pattern, Callable, bool]] = []
        self._route("GET", r"/api/ping", self.ping, public=True)
        self._route("GET", r"/api/me", self.me, public=True)
        self._route("POST", r"/api/login", self.login, public=True)
        self._route("POST", r"/api/logout", self.logout, public=True)
        self._route("GET", r"/api/bootstrap", self.bootstrap)
        self._route("GET", r"/api/state", self.get_state)
        self._route("GET", r"/api/status", self.get_status)
        self._route("POST", r"/api/sync", self.sync_now)
        self._route("POST", r"/api/profiles", self.create_profile)
        self._route("PATCH", r"/api/profiles/(?P<pid>[a-z0-9]{6})", self.patch_profile)
        self._route("DELETE", r"/api/profiles/(?P<pid>[a-z0-9]{6})", self.delete_profile)
        self._route("POST", r"/api/profiles/(?P<pid>[a-z0-9]{6})/(?P<section>[A-Za-z.]+)", self.add_items)
        self._route("PATCH", r"/api/profiles/(?P<pid>[a-z0-9]{6})/(?P<section>[A-Za-z.]+)/(?P<item>[^/]+)", self.patch_item)
        self._route("DELETE", r"/api/profiles/(?P<pid>[a-z0-9]{6})/(?P<section>[A-Za-z.]+)/(?P<item>[^/]+)", self.delete_item)
        self._route("PATCH", r"/api/settings", self.patch_settings)
        self._route("POST", r"/api/lists", self.add_list)
        self._route("POST", r"/api/lists/refresh", self.refresh_lists)
        self._route("DELETE", r"/api/lists/(?P<lid>custom-[a-z0-9]{6})", self.delete_list)
        self._route("GET", r"/api/devices", self.get_devices)
        self._route("POST", r"/api/devices", self.add_device)
        self._route("PATCH", r"/api/devices/(?P<key>[^/]+)", self.patch_device)
        self._route("DELETE", r"/api/devices/(?P<key>[^/]+)", self.delete_device)
        self._route("GET", r"/api/logs", self.get_logs)
        self._route("GET", r"/api/logs/download", self.download_logs)
        self._route("POST", r"/api/logs/clear", self.clear_logs)
        self._route("GET", r"/api/analytics", self.get_analytics)
        self._route("POST", r"/api/analytics/clear", self.clear_analytics)
        self._route("GET", r"/api/check", self.check_domain)
        self._route("POST", r"/api/upstream/test", self.test_upstream)
        self._route("GET", r"/api/setup/check", self.setup_check)
        self._route("GET", r"/api/export", self.export_state)
        self._route("POST", r"/api/import", self.import_state)

    def _route(self, method: str, pattern: str, fn: Callable, public: bool = False) -> None:
        self.routes.append((method, re.compile("^" + pattern + "$"), fn, public))

    # access -----------------------------------------------------------------

    @property
    def login_required(self) -> bool:
        return bool(self.cfg.admin_password)

    def client_allowed(self, ip: str) -> bool:
        if self.login_required:
            return True
        try:
            addr = ipaddress.ip_address(ip)
        except ValueError:
            return False
        return any(addr.version == net.version and addr in net for net in self.cfg.trusted_networks)

    def host_allowed(self, header: str) -> bool:
        host = (header or "").strip().lower()
        if host.startswith("["):
            host = host[1:host.find("]")]
        elif host.count(":") == 1:
            host = host.split(":", 1)[0]
        host = host.rstrip(".")
        if not host:
            return False
        try:
            ipaddress.ip_address(host)
            return True
        except ValueError:
            pass
        if host == "localhost" or host in self.cfg.hostnames:
            return True
        me = self.tailnet.self_info()
        name = (me.get("name") or "mydns").lower()
        dns_name = (me.get("dns_name") or "").lower()
        return host in (name, dns_name) or (host.startswith(name + ".") and host.endswith(".ts.net"))

    # sessions ---------------------------------------------------------------

    def make_token(self) -> str:
        payload = _b64(json.dumps({"exp": int(time.time()) + SESSION_DAYS * 86400, "pw": self._pw_tag}).encode())
        sig = _b64(hmac.new(self._secret, payload.encode(), hashlib.sha256).digest())
        return f"{payload}.{sig}"

    def token_ok(self, token: str) -> bool:
        payload, _, sig = (token or "").partition(".")
        if not payload or not sig:
            return False
        expected = _b64(hmac.new(self._secret, payload.encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(sig, expected):
            return False
        try:
            data = json.loads(_unb64(payload))
        except ValueError:
            return False
        return data.get("pw") == self._pw_tag and data.get("exp", 0) > time.time()

    def _too_many_failures(self, ip: str) -> bool:
        with self._fail_lock:
            now = time.time()
            recent = [t for t in self._failures.get(ip, []) if now - t < LOGIN_WINDOW]
            self._failures[ip] = recent
            return len(recent) >= LOGIN_ATTEMPTS

    def _note_failure(self, ip: str) -> None:
        with self._fail_lock:
            self._failures.setdefault(ip, []).append(time.time())

    # helpers ---------------------------------------------------------------

    def _state(self) -> dict:
        return self.store.get()

    def _profile(self, state: dict, pid: str) -> dict:
        profile = state["profiles"].get(pid)
        if not profile:
            raise ApiError(404, "There's no profile with that id.")
        return profile

    def _changed(self) -> None:
        self.syncer.request()

    def _requester(self, ip: str) -> dict:
        state = self._state()
        who = self.syncer.ip_index.get(ip)
        if who:
            return {"ip": ip, "device": who["key"], "name": who["name"], "profile": who["profile"]}
        profile = state["settings"]["default_profile"] if is_tailnet(ip) else ""
        return {"ip": ip, "device": "", "name": "", "profile": profile}

    def _status(self) -> dict:
        st = self.syncer.status
        state = self._state()
        return {
            "engine": dict(st["engine"]),
            "applying": st["applying"],
            "last_apply": st["last_apply"],
            "last_error": st["last_error"],
            "last_list_update": st["last_list_update"],
            "lists": st["lists"],
            "revision": state["revision"],
            "applied_revision": st["applied_revision"],
            "tailnet": self.tailnet.self_info(),
            "analytics": {"last_ingest": self.analytics.last_ingest, "error": self.analytics.last_error},
        }

    def _devices(self) -> list[dict]:
        activity = self.analytics.device_activity(24)
        out = []
        for dev in self.syncer.devices:
            item = dict(dev)
            item["activity"] = activity.get(dev["key"], {"queries": 0, "blocked": 0, "last": 0})
            out.append(item)
        return out

    # public endpoints --------------------------------------------------------

    def ping(self, req) -> dict:
        return {"ok": True, "version": __version__}

    def me(self, req) -> dict:
        return {"authenticated": req.authenticated, "login": self.login_required, "version": __version__}

    def login(self, req) -> Any:
        if not self.login_required:
            return {"ok": True}
        ip = req.client_ip
        if self._too_many_failures(ip):
            raise ApiError(429, "Too many wrong passwords. Wait a few minutes and try again.")
        password = str((req.json() or {}).get("password") or "")
        if not hmac.compare_digest(password.encode(), self.cfg.admin_password.encode()):
            self._note_failure(ip)
            time.sleep(0.5)
            raise ApiError(401, "That password isn't right.")
        req.set_cookie(self.make_token(), SESSION_DAYS * 86400)
        return {"ok": True}

    def logout(self, req) -> dict:
        req.set_cookie("", 0)
        return {"ok": True}

    # state ----------------------------------------------------------------

    def bootstrap(self, req) -> dict:
        return {
            "version": __version__,
            "catalog": self.catalog.public(),
            "services": self.syncer.services_public(),
            "service_groups": self.syncer.service_groups,
            "state": self._state(),
            "devices": self._devices(),
            "lists": self.syncer.list_info(),
            "status": self._status(),
            "you": self._requester(req.client_ip),
            "server": {"timezone": self.cfg.timezone, "dns_port": self.cfg.dns_port, "check_domain": CHECK_DOMAIN,
                       "ranges": list(RANGES)},
        }

    def get_state(self, req) -> dict:
        return {"state": self._state(), "lists": self.syncer.list_info()}

    def get_status(self, req) -> dict:
        return self._status()

    def sync_now(self, req) -> dict:
        self._changed()
        return {"ok": True}

    # profiles ---------------------------------------------------------------

    def create_profile(self, req) -> dict:
        body = req.json() or {}
        name = str(body.get("name") or "").strip()[:60]
        source = str(body.get("from") or "")

        def mutate(state: dict) -> str:
            pid = new_id(set(state["profiles"]))
            if source:
                base = copy.deepcopy(self._profile(state, source))
                base["name"] = name or f"{base['name']} (copy)"
                base["assign"] = {"devices": [], "tags": [], "users": []}
            else:
                base = default_profile(self.catalog, name or "New profile", self.cfg.timezone,
                                       starter=bool(body.get("starter", True)))
            base["id"] = pid
            state["profiles"][pid] = base
            return pid

        pid = self.store.update(mutate)
        self._changed()
        return {"id": pid, "profile": self._state()["profiles"][pid]}

    def patch_profile(self, req, pid: str) -> dict:
        body = req.json()
        if not isinstance(body, dict):
            raise ApiError(400, "Send a JSON object.")

        def mutate(state: dict) -> None:
            profile = self._profile(state, pid)
            for key, value in body.items():
                if key == "name":
                    name = str(value or "").strip()
                    if not name:
                        raise ApiError(400, "A profile needs a name.")
                    profile["name"] = name
                elif key in MERGE_SECTIONS and isinstance(value, dict):
                    profile.setdefault(key, {}).update(value)
                elif key in REPLACE_SECTIONS and isinstance(value, list):
                    profile[key] = value

        self.store.update(mutate)
        self._changed()
        return {"profile": self._state()["profiles"][pid]}

    def delete_profile(self, req, pid: str) -> dict:
        def mutate(state: dict) -> None:
            self._profile(state, pid)
            if len(state["profiles"]) == 1:
                raise ApiError(400, "You can't delete your only profile.")
            del state["profiles"][pid]
            if state["settings"]["default_profile"] == pid:
                first = min(state["profiles"].values(), key=lambda p: p["name"].lower())
                state["settings"]["default_profile"] = first["id"]

        self.store.update(mutate)
        self._changed()
        return {"ok": True, "default_profile": self._state()["settings"]["default_profile"]}

    def _clean_item(self, kind: str, raw: str) -> str:
        value = str(raw or "").strip()
        if kind == "domain":
            clean = normalize_domain(value)
            if not clean:
                raise ApiError(400, f"\u201c{value}\u201d doesn't look like a domain.")
            return clean
        if kind == "tld":
            clean = normalize_domain(value.lstrip("."))
            if not clean or "." in clean:
                raise ApiError(400, f"\u201c{value}\u201d isn't a top-level domain like .zip or .xyz.")
            return clean
        if kind == "list" and not self.catalog.list(value):
            raise ApiError(400, "Unknown list.")
        if kind == "native" and not self.catalog.native(value):
            raise ApiError(400, "Unknown native tracker group.")
        if kind == "category" and not self.catalog.category(value):
            raise ApiError(400, "Unknown category.")
        if kind == "service":
            known = self.syncer.services
            if known and value not in known:
                raise ApiError(400, "Unknown service.")
            if not re.fullmatch(r"[a-z0-9_]{1,40}", value):
                raise ApiError(400, "Unknown service.")
        return value

    def _section(self, section: str) -> tuple[str, str | None, str]:
        spec = ITEM_SECTIONS.get(section)
        if not spec:
            raise ApiError(404, "Unknown part of the profile.")
        return spec

    @staticmethod
    def _items(profile: dict, top: str, key: str | None) -> list:
        return profile[top] if key is None else profile[top].setdefault(key, [])

    def add_items(self, req, pid: str, section: str) -> dict:
        top, key, kind = self._section(section)
        body = req.json() or {}
        raw_ids = body.get("ids") if isinstance(body.get("ids"), list) else [body.get("id")]
        ids = []
        for raw in raw_ids[:5000]:
            if raw is None or not str(raw).strip():
                continue
            clean = self._clean_item(kind, raw)
            if clean not in ids:
                ids.append(clean)
        if not ids:
            raise ApiError(400, "Nothing to add.")

        def mutate(state: dict) -> None:
            profile = self._profile(state, pid)
            items = self._items(profile, top, key)
            if section in DICT_ITEMS:
                by_id = {item["id"]: item for item in items}
                fresh = []
                for iid in ids:
                    fields = {"active": bool(body.get("active", True))}
                    if "recreation" in body:
                        fields["recreation"] = bool(body["recreation"])
                    if iid in by_id:
                        by_id[iid].update(fields)
                    else:
                        fresh.append(dict({"id": iid, "recreation": False}, **fields))
                if section in ("denylist", "allowlist"):
                    items[:0] = list(reversed(fresh))
                else:
                    items.extend(fresh)
            else:
                for iid in ids:
                    if iid not in items:
                        items.append(iid)

        self.store.update(mutate)
        self._changed()
        return {"profile": self._state()["profiles"][pid], "added": ids}

    def patch_item(self, req, pid: str, section: str, item: str) -> dict:
        top, key, _ = self._section(section)
        if section not in DICT_ITEMS:
            raise ApiError(400, "Nothing to change on that item.")
        item = urllib.parse.unquote(item)
        body = req.json() or {}

        def mutate(state: dict) -> None:
            profile = self._profile(state, pid)
            for entry in self._items(profile, top, key):
                if entry["id"] == item:
                    for field in ("active", "recreation"):
                        if field in body:
                            entry[field] = bool(body[field])
                    return
            raise ApiError(404, "That item isn't in the profile.")

        self.store.update(mutate)
        self._changed()
        return {"profile": self._state()["profiles"][pid]}

    def delete_item(self, req, pid: str, section: str, item: str) -> dict:
        top, key, _ = self._section(section)
        item = urllib.parse.unquote(item)

        def mutate(state: dict) -> None:
            profile = self._profile(state, pid)
            items = self._items(profile, top, key)
            keep = [e for e in items if (e["id"] if isinstance(e, dict) else e) != item]
            items[:] = keep

        self.store.update(mutate)
        self._changed()
        return {"profile": self._state()["profiles"][pid]}

    # server settings ----------------------------------------------------------

    def patch_settings(self, req) -> dict:
        body = req.json()
        if not isinstance(body, dict):
            raise ApiError(400, "Send a JSON object.")

        def mutate(state: dict) -> None:
            settings = state["settings"]
            for key, value in body.items():
                if isinstance(value, dict) and isinstance(settings.get(key), dict):
                    settings[key].update(value)
                else:
                    settings[key] = value

        self.store.update(mutate)
        self._changed()
        return {"settings": self._state()["settings"]}

    # lists -------------------------------------------------------------------

    def add_list(self, req) -> dict:
        from .store import normalize_custom_list

        body = req.json() or {}
        url = str(body.get("url") or "").strip()
        if any(url in (item.get("urls") or []) for item in self.catalog.all_lists()):
            raise ApiError(400, "That list is already in the catalog.")
        result: dict[str, Any] = {}

        def mutate(state: dict) -> None:
            clean = normalize_custom_list(body, {c["id"] for c in state["custom_lists"]})
            if not clean:
                raise ApiError(400, "Give the list's full http:// or https:// address.")
            state["custom_lists"].append(clean)
            result["list"] = clean
            pid = str(body.get("profile") or "")
            if pid in state["profiles"]:
                state["profiles"][pid]["privacy"]["blocklists"].append(clean["id"])

        self.store.update(mutate)
        self.syncer.request(download={result["list"]["id"]})
        return {"list": result["list"], "state": self._state()}

    def delete_list(self, req, lid: str) -> dict:
        def mutate(state: dict) -> None:
            before = len(state["custom_lists"])
            state["custom_lists"] = [c for c in state["custom_lists"] if c["id"] != lid]
            if len(state["custom_lists"]) == before:
                raise ApiError(404, "There's no custom list with that id.")
            for profile in state["profiles"].values():
                profile["privacy"]["blocklists"] = [i for i in profile["privacy"]["blocklists"] if i != lid]
                profile["security"]["lists"] = [i for i in profile["security"].get("lists", []) if i != lid]

        self.store.update(mutate)
        self._changed()
        return {"state": self._state()}

    def refresh_lists(self, req) -> dict:
        body = req.json() or {}
        ids = {str(i) for i in body.get("ids") or [] if self.catalog.list(str(i))}
        if ids:
            self.syncer.request(download=ids)
        else:
            self.syncer.request(all_lists=True)
        return {"ok": True}

    # devices -----------------------------------------------------------------

    def get_devices(self, req) -> dict:
        return {"devices": self._devices(), "self": self.tailnet.self_info(), "you": self._requester(req.client_ip)}

    def add_device(self, req) -> dict:
        body = req.json() or {}
        ips = []
        for raw in body.get("ips") or []:
            try:
                ips.append(str(ipaddress.ip_address(str(raw).strip())))
            except ValueError:
                raise ApiError(400, f"\u201c{raw}\u201d isn't an IP address.") from None
        if not ips:
            raise ApiError(400, "Give at least one IP address.")
        name = str(body.get("name") or ips[0]).strip()[:60]

        def mutate(state: dict) -> str:
            key = "manual-" + new_id({k.removeprefix("manual-") for k in state["devices"]})
            state["devices"][key] = {"nickname": "", "manual": True, "ips": ips, "name": name}
            pid = str(body.get("profile") or "")
            if pid in state["profiles"]:
                state["profiles"][pid]["assign"]["devices"].append(key)
            return key

        key = self.store.update(mutate)
        self.syncer.request()
        return {"key": key}

    def patch_device(self, req, key: str) -> dict:
        key = urllib.parse.unquote(key)
        body = req.json() or {}

        def mutate(state: dict) -> None:
            if "nickname" in body:
                entry = state["devices"].setdefault(key, {})
                entry["nickname"] = str(body.get("nickname") or "").strip()[:60]
            if "profile" in body:
                target = str(body.get("profile") or "")
                if target and target not in state["profiles"]:
                    raise ApiError(400, "There's no profile with that id.")
                for profile in state["profiles"].values():
                    profile["assign"]["devices"] = [d for d in profile["assign"]["devices"] if d != key]
                if target:
                    state["profiles"][target]["assign"]["devices"].append(key)

        self.store.update(mutate)
        self.syncer.request()
        return {"ok": True}

    def delete_device(self, req, key: str) -> dict:
        key = urllib.parse.unquote(key)

        def mutate(state: dict) -> None:
            state["devices"].pop(key, None)
            for profile in state["profiles"].values():
                profile["assign"]["devices"] = [d for d in profile["assign"]["devices"] if d != key]

        self.store.update(mutate)
        self.syncer.request()
        return {"ok": True}

    # logs ----------------------------------------------------------------------

    def _log_item(self, entry: dict, default_id: str) -> dict:
        question = entry.get("question") or {}
        name = (question.get("unicode_name") or question.get("name") or "").rstrip(".")
        ip = entry.get("client", "")
        who = self.syncer.ip_index.get(ip)
        status = entry_status(entry)
        reason = ""
        if status != "ok" or entry.get("reason") in REWRITE_REASONS:
            reason = self.syncer.describe_block(entry)
        try:
            elapsed = round(float(entry.get("elapsedMs") or 0), 2)
        except ValueError:
            elapsed = 0.0
        return {
            "time": entry.get("time", ""),
            "ts": parse_ns(entry.get("time", "")) / 1e9,
            "domain": name,
            "root": root_domain(name),
            "type": question.get("type", ""),
            "client": ip,
            "device": who["key"] if who else "",
            "device_name": who["name"] if who else ((entry.get("client_info") or {}).get("name") or ip),
            "profile": who["profile"] if who else default_id,
            "status": status,
            "reason": reason,
            "transport": transport(entry),
            "dnssec": bool(entry.get("answer_dnssec")),
            "cached": bool(entry.get("cached")),
            "elapsed": elapsed,
            "upstream": entry.get("upstream", ""),
            "rcode": entry.get("status", ""),
            "answer": [{"type": a.get("type"), "value": a.get("value"), "ttl": a.get("ttl")}
                       for a in (entry.get("answer") or [])][:12],
            "rules": [r.get("text", "") for r in (entry.get("rules") or [])][:5],
        }

    def read_logs(self, profile: str = "", device: str = "", search: str = "", status: str = "",
                  raw: bool = False, cursor: str = "", limit: int = 100, max_scan: int = 6000) -> dict:
        state = self._state()
        default_id = state["settings"]["default_profile"]
        device_ips = None
        if device:
            device_ips = {ip for ip, info in self.syncer.ip_index.items() if info["key"] == device}
            if not device_ips and device.startswith("ip:"):
                device_ips = {device[3:]}
        engine_status = {"blocked": "filtered", "allowed": "whitelisted"}.get(status, "")
        items: list[dict] = []
        scanned = 0
        next_cursor = cursor
        while len(items) < limit and scanned < max_scan:
            page = self.engine.querylog(limit=500, older_than=next_cursor, search=search,
                                        response_status=engine_status)
            data = page.get("data") or []
            if not data:
                oldest = page.get("oldest") or ""
                if oldest and oldest != next_cursor:
                    next_cursor = oldest
                    scanned += 500
                    continue
                next_cursor = ""
                break
            for entry in data:
                scanned += 1
                next_cursor = entry.get("time", "")
                item = self._log_item(entry, default_id)
                if profile and item["profile"] != profile:
                    continue
                if device_ips is not None and item["client"] not in device_ips:
                    continue
                if status and item["status"] != status:
                    continue
                if not raw and (item["domain"].endswith(".arpa") or not item["domain"]):
                    continue
                items.append(item)
                if len(items) >= limit:
                    break
            if len(data) < 500 and len(items) < limit:
                next_cursor = ""
                break
        if not raw:
            items = self._collapse(items)
        return {"items": items, "cursor": next_cursor or None}

    @staticmethod
    def _collapse(items: list[dict]) -> list[dict]:
        """Fold the A/AAAA/HTTPS lookups a device makes for one name into one row."""
        out: list[dict] = []
        for item in items:
            prev = out[-1] if out else None
            if (prev and prev["domain"] == item["domain"] and prev["client"] == item["client"]
                    and prev["status"] == item["status"] and abs(prev["ts"] - item["ts"]) < 2):
                types = prev.setdefault("types", [prev["type"]])
                if item["type"] not in types:
                    types.append(item["type"])
                continue
            out.append(item)
        return out

    def _log_args(self, req) -> dict:
        q = req.query
        status = q.get("status", "")
        return {
            "profile": q.get("profile", ""),
            "device": q.get("device", ""),
            "search": q.get("search", "").strip()[:120],
            "status": status if status in ("blocked", "allowed", "ok") else "",
            "raw": q.get("raw") in ("1", "true"),
        }

    def get_logs(self, req) -> dict:
        args = self._log_args(req)
        try:
            limit = max(1, min(int(req.query.get("limit", "100")), 500))
        except ValueError:
            limit = 100
        result = self.read_logs(cursor=req.query.get("cursor", ""), limit=limit, **args)
        pid = args["profile"]
        if pid:
            profile = self._state()["profiles"].get(pid)
            result["logging"] = bool(profile and profile["settings"]["logs"])
        return result

    def download_logs(self, req) -> Reply:
        args = self._log_args(req)
        args["raw"] = True
        state = self._state()
        names = {pid: p["name"] for pid, p in state["profiles"].items()}
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["time", "domain", "type", "status", "reason", "device", "client_ip", "profile",
                         "transport", "dnssec", "cached", "elapsed_ms", "upstream", "answer"])
        cursor, rows = "", 0
        while rows < 100_000:
            page = self.read_logs(cursor=cursor, limit=500, max_scan=20_000, **args)
            for item in page["items"]:
                writer.writerow([item["time"], item["domain"], item["type"], item["status"], item["reason"],
                                 item["device_name"], item["client"], names.get(item["profile"], ""),
                                 item["transport"], item["dnssec"], item["cached"], item["elapsed"],
                                 item["upstream"], " ".join(str(a["value"]) for a in item["answer"])])
                rows += 1
            cursor = page["cursor"]
            if not cursor:
                break
        stamp = time.strftime("%Y%m%d-%H%M")
        return Reply(buf.getvalue().encode(), "text/csv; charset=utf-8", f"mydns-logs-{stamp}.csv")

    def clear_logs(self, req) -> dict:
        self.engine.clear_querylog()
        return {"ok": True}

    # analytics -------------------------------------------------------------------

    def get_analytics(self, req) -> dict:
        q = req.query
        rng = q.get("range", "24h")
        if rng not in RANGES:
            rng = "24h"
        result = self.analytics.summary(rng, profile=q.get("profile", ""), device=q.get("device", ""))
        pid = q.get("profile", "")
        if pid:
            profile = self._state()["profiles"].get(pid)
            result["logging"] = bool(profile and profile["settings"]["logs"])
        return result

    def clear_analytics(self, req) -> dict:
        self.analytics.clear()
        try:
            self.engine.reset_stats()
        except EngineError:
            pass
        return {"ok": True}

    # tools -------------------------------------------------------------------------

    def _probe_ip(self, state: dict, pid: str) -> str:
        """An address that the engine will treat as a device of this profile."""
        for ip, info in sorted(self.syncer.ip_index.items()):
            if info["profile"] == pid and ":" not in ip:
                return ip
        for ip, info in sorted(self.syncer.ip_index.items()):
            if info["profile"] == pid:
                return ip
        if pid == state["settings"]["default_profile"]:
            return "100.127.255.254"  # nobody has it, so the default profile applies
        return ""

    def check_domain(self, req) -> dict:
        state = self._state()
        pid = req.query.get("profile") or state["settings"]["default_profile"]
        self._profile(state, pid)
        domain = normalize_domain(req.query.get("domain", ""))
        if not domain:
            raise ApiError(400, "Type a domain to test, like example.com.")
        ip = self._probe_ip(state, pid)
        if not ip:
            return {"domain": domain, "known": False,
                    "message": "No device uses this profile yet, so there's nothing to test against."}
        result = self.engine.check_host(domain, client=ip)
        status = entry_status(result)
        fake = {"reason": result.get("reason", ""), "rules": result.get("rules") or [],
                "service_name": result.get("service_name", "")}
        label = self.syncer.describe_block(fake) if status != "ok" or fake["reason"] in REWRITE_REASONS else ""
        return {"domain": domain, "known": True, "status": status, "reason": label,
                "engine_reason": result.get("reason", ""), "rules": [r.get("text") for r in fake["rules"]][:5],
                "answer": result.get("ip_addrs") or [], "cname": result.get("cname", "")}

    def test_upstream(self, req) -> dict:
        body = req.json() or {}
        upstream = body.get("upstream") if isinstance(body.get("upstream"), dict) else {}
        addresses = self.catalog.upstreams_for(upstream)
        if not addresses:
            raise ApiError(400, "Pick a provider and fill in any required fields first.")
        bootstrap = self._state()["settings"]["bootstrap"]
        result = self.engine.test_upstreams(addresses, bootstrap)
        return {"results": [{"address": a, "result": result.get(a, "no answer")} for a in addresses]}

    def setup_check(self, req) -> dict:
        nonce = req.query.get("nonce", "")
        if not re.fullmatch(r"[a-z0-9]{8,32}", nonce):
            raise ApiError(400, "Bad check id.")
        page = self.engine.querylog(limit=20, search=f"{nonce}.{CHECK_DOMAIN}")
        state = self._state()
        for entry in page.get("data") or []:
            name = ((entry.get("question") or {}).get("name") or "").rstrip(".")
            if name.startswith(nonce + "."):
                item = self._log_item(entry, state["settings"]["default_profile"])
                return {"seen": True, "client": item["client"], "device": item["device"],
                        "device_name": item["device_name"], "profile": item["profile"],
                        "transport": item["transport"]}
        return {"seen": False, "logging": any(p["settings"]["logs"] for p in state["profiles"].values())}

    def export_state(self, req) -> Reply:
        state = self._state()
        state["exported_at"] = int(time.time())
        state["mydns_version"] = __version__
        body = json.dumps(state, indent=2, sort_keys=True).encode()
        return Reply(body, "application/json", f"mydns-config-{time.strftime('%Y%m%d')}.json")

    def import_state(self, req) -> dict:
        body = req.json()
        if not isinstance(body, dict) or not isinstance(body.get("profiles"), dict) or not body["profiles"]:
            raise ApiError(400, "That file doesn't look like a mydns export.")
        body.pop("exported_at", None)
        body.pop("mydns_version", None)
        self.store.replace(body)
        self._changed()
        return {"state": self._state()}


class Handler(BaseHTTPRequestHandler):
    server_version = "mydns"
    sys_version = ""
    protocol_version = "HTTP/1.1"
    app: App

    # request plumbing ---------------------------------------------------------

    def log_message(self, fmt: str, *args: Any) -> None:  # quiet by default
        log.debug("%s %s", self.client_address[0], fmt % args)

    @property
    def client_ip(self) -> str:
        ip = self.client_address[0]
        if ip.startswith("::ffff:"):
            ip = ip[7:]
        if ip in ("127.0.0.1", "::1"):
            forwarded = (self.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
            if forwarded:
                return forwarded
        return ip

    @property
    def authenticated(self) -> bool:
        if not self.app.login_required:
            return True
        cookies = {}
        for part in (self.headers.get("Cookie") or "").split(";"):
            name, _, value = part.strip().partition("=")
            cookies[name] = value
        return self.app.token_ok(cookies.get(COOKIE, ""))

    def json(self) -> Any:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            raise ApiError(413, "That's too big.")
        raw = self.rfile.read(length) if length else b""
        self._body_read = True
        if not raw:
            return None
        try:
            return json.loads(raw)
        except ValueError:
            raise ApiError(400, "That isn't valid JSON.") from None

    def set_cookie(self, value: str, max_age: int) -> None:
        secure = "; Secure" if (self.headers.get("X-Forwarded-Proto") or "") == "https" else ""
        self._cookies.append(f"{COOKIE}={value}; Path=/; Max-Age={max_age}; HttpOnly; SameSite=Strict{secure}")

    def _common_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        for cookie in self._cookies:
            self.send_header("Set-Cookie", cookie)

    def _send(self, status: int, body: bytes, content_type: str, extra: dict | None = None,
              cache: str = "no-store") -> None:
        if (len(body) > 1024 and "gzip" in (self.headers.get("Accept-Encoding") or "")
                and re.match(r"(text/|application/(json|javascript)|image/svg)", content_type)):
            body = gzip.compress(body, 6)
            extra = dict(extra or {}, **{"Content-Encoding": "gzip"})
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("Vary", "Accept-Encoding, Cookie")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self._common_headers()
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_json(self, status: int, payload: Any) -> None:
        self._send(status, json.dumps(payload, separators=(",", ":")).encode(), "application/json")

    # dispatch ------------------------------------------------------------------

    def _dispatch(self) -> None:
        self._cookies: list[str] = []
        self._body_read = False
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        self.query = {k: v[-1] for k, v in urllib.parse.parse_qs(parsed.query).items()}
        try:
            if not self.app.host_allowed(self.headers.get("Host", "")):
                raise ApiError(403, "mydns doesn't answer to that host name. Open it by its tailnet IP or name, "
                                    "or add the name to MYDNS_HOSTNAMES.")
            if not self.app.client_allowed(self.client_ip):
                raise ApiError(403, "mydns only answers devices on your tailnet. Add your network to "
                                    "MYDNS_TRUSTED_NETWORKS or set MYDNS_ADMIN_PASSWORD to use a password.")
            if path.startswith("/api/"):
                self._api(path)
            elif self.command in ("GET", "HEAD"):
                self._static(path)
            else:
                raise ApiError(405, "Method not allowed.")
        except ApiError as exc:
            self._send_json(exc.status, {"error": exc.message})
        except EngineError as exc:
            log.warning("engine: %s", exc)
            self._send_json(502, {"error": "The filtering engine didn't answer. It may still be starting.",
                                  "detail": str(exc)})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            log.exception("request failed: %s %s", self.command, path)
            self._send_json(500, {"error": "Something went wrong on the server. Check the console logs."})
        finally:
            self._drain()

    def _drain(self) -> None:
        """Read any body the endpoint didn't, so the next request on this connection starts clean."""
        if self._body_read:
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if 0 < length <= MAX_BODY:
            try:
                self.rfile.read(length)
            except OSError:
                self.close_connection = True
        elif length:
            self.close_connection = True

    def _api(self, path: str) -> None:
        allowed_methods = set()
        for method, pattern, fn, public in self.app.routes:
            match = pattern.match(path)
            if not match:
                continue
            allowed_methods.add(method)
            if method != self.command:
                continue
            if self.command not in ("GET", "HEAD") and self.headers.get("X-Mydns") != "1":
                raise ApiError(403, "Missing X-Mydns header.")
            if not public and not self.authenticated:
                raise ApiError(401, "Log in first.")
            result = fn(self, **match.groupdict())
            if isinstance(result, Reply):
                extra = {"Content-Disposition": f'attachment; filename="{result.filename}"'} if result.filename else {}
                self._send(200, result.body, result.content_type, extra)
            else:
                self._send_json(200, result)
            return
        if allowed_methods:
            raise ApiError(405, "Method not allowed.")
        raise ApiError(404, "No such endpoint.")

    def _static(self, path: str) -> None:
        root = self.app.cfg.static_dir.resolve()
        rel = urllib.parse.unquote(path).lstrip("/") or "index.html"
        target = (root / rel).resolve()
        if not target.is_relative_to(root) or not target.is_file():
            if "." in Path(rel).name:
                raise ApiError(404, "Not found.")
            target = root / "index.html"  # client-side routes
        data = target.read_bytes()
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/manifest+json"):
            ctype += "; charset=utf-8"
        etag = '"' + hashlib.sha1(data).hexdigest()[:16] + '"'
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Content-Length", "0")
            self._common_headers()
            self.end_headers()
            return
        self._send(200, data, ctype, {"ETag": etag}, cache="no-cache")

    def do_GET(self) -> None:  # noqa: N802
        self._dispatch()

    def do_HEAD(self) -> None:  # noqa: N802
        self._dispatch()

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch()

    def do_PATCH(self) -> None:  # noqa: N802
        self._dispatch()

    def do_PUT(self) -> None:  # noqa: N802
        self._dispatch()

    def do_DELETE(self) -> None:  # noqa: N802
        self._dispatch()


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address: tuple[str, int], app: App):
        handler = type("BoundHandler", (Handler,), {"app": app})
        family_host = address[0]
        if ":" in family_host:
            import socket
            self.address_family = socket.AF_INET6
        super().__init__(address, handler)


def build(cfg) -> tuple[App, Syncer, Analytics]:
    catalog = Catalog(cfg.catalog_dir)
    store = Store(cfg.data_dir / "state.json", catalog, cfg.timezone)
    engine = Engine(cfg.engine_url, cfg.engine_setup_url, cfg.engine_user, cfg.engine_password,
                    cfg.dns_listen, cfg.dns_port)
    tailnet = Tailnet(cfg.ts_socket)
    syncer = Syncer(cfg, store, catalog, engine, tailnet)
    companies = Companies(cfg.catalog_dir / "companies.json")
    analytics = Analytics(cfg.data_dir / "analytics.db", engine, syncer, store, companies, cfg.timezone)
    app = App(cfg, catalog, store, engine, tailnet, syncer, analytics)
    return app, syncer, analytics


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    cfg = config_mod.load()
    mimetypes.add_type("application/javascript", ".js")
    mimetypes.add_type("text/css", ".css")
    mimetypes.add_type("image/svg+xml", ".svg")
    mimetypes.add_type("application/manifest+json", ".webmanifest")
    app, syncer, analytics = build(cfg)
    syncer.start()
    syncer.request()
    analytics.start()
    server = Server((cfg.listen_host, cfg.listen_port), app)

    def stop(*_: Any) -> None:
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    log.info("mydns %s console on http://%s:%d", __version__, cfg.listen_host, cfg.listen_port)
    server.serve_forever()
    log.info("bye")
