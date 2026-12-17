"""Client for the filtering engine (AdGuard Home's HTTP API).

The engine only listens on loopback inside the mydns network namespace, so
nothing but the console can reach it. On the very first start it is still in
setup mode; ensure_ready() finishes that setup through the same API the setup
wizard uses, so nobody ever has to see the engine's own UI.
"""

from __future__ import annotations

import base64
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any


class EngineError(RuntimeError):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: D401
        return None


class Engine:
    def __init__(self, url: str, setup_url: str, user: str, password: str, dns_listen: str, dns_port: int):
        self.url = url.rstrip("/")
        self.setup_url = setup_url.rstrip("/")
        self.user = user
        self.password = password
        self.dns_listen = dns_listen
        self.dns_port = dns_port
        token = base64.b64encode(f"{user}:{password}".encode()).decode()
        self._auth = f"Basic {token}"
        self._opener = urllib.request.build_opener(_NoRedirect)
        self.version = ""

    # plumbing ------------------------------------------------------------

    def _call(self, method: str, path: str, body: Any = None, base: str | None = None,
              auth: bool = True, timeout: float = 30.0, query: dict | None = None) -> Any:
        url = (base or self.url) + "/control" + path
        if query:
            url += "?" + urllib.parse.urlencode(query, doseq=True)
        data = None
        headers = {"Accept": "application/json"}
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        if auth:
            headers["Authorization"] = self._auth
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with self._opener.open(req, timeout=timeout) as resp:
                raw = resp.read()
        except urllib.error.HTTPError as exc:
            detail = exc.read()[:300].decode(errors="replace").strip()
            raise EngineError(f"{method} {path} failed with {exc.code}: {detail}") from None
        except (urllib.error.URLError, OSError) as exc:
            raise EngineError(f"{method} {path}: engine unreachable ({exc})") from None
        if not raw:
            return None
        try:
            return json.loads(raw)
        except ValueError:
            return raw.decode(errors="replace")

    def get(self, path: str, **query: Any) -> Any:
        return self._call("GET", path, query=query or None)

    def post(self, path: str, body: Any = None, timeout: float = 30.0) -> Any:
        return self._call("POST", path, body if body is not None else {}, timeout=timeout)

    def put(self, path: str, body: Any) -> Any:
        return self._call("PUT", path, body)

    # first run -----------------------------------------------------------

    def _in_setup_mode(self) -> bool:
        try:
            self._call("GET", "/install/get_addresses", base=self.setup_url, auth=False, timeout=5)
            return True
        except EngineError:
            return False

    def ensure_ready(self, wait: float = 90.0) -> dict:
        """Make sure the engine is configured and reachable; returns /status."""
        deadline = time.time() + wait
        last = ""
        while time.time() < deadline:
            try:
                status = self.get("/status")
                if isinstance(status, dict):
                    self.version = status.get("version", "")
                    return status
            except EngineError as exc:
                last = str(exc)
            if self._in_setup_mode():
                host, port = self._web_address()
                self._call("POST", "/install/configure", base=self.setup_url, auth=False, body={
                    "web": {"ip": host, "port": port},
                    "dns": {"ip": self.dns_listen, "port": self.dns_port},
                    "username": self.user,
                    "password": self.password,
                })
                time.sleep(2)
                continue
            time.sleep(2)
        raise EngineError(f"engine did not come up: {last or 'no answer'}")

    def _web_address(self) -> tuple[str, int]:
        parsed = urllib.parse.urlparse(self.url)
        return parsed.hostname or "127.0.0.1", parsed.port or 80

    # filtering -----------------------------------------------------------

    def filtering_status(self) -> dict:
        return self.get("/filtering/status") or {}

    def add_filter(self, name: str, url: str) -> None:
        self.post("/filtering/add_url", {"name": name, "url": url, "whitelist": False}, timeout=300)

    def remove_filter(self, url: str) -> None:
        self.post("/filtering/remove_url", {"url": url, "whitelist": False})

    def rename_filter(self, url: str, name: str) -> None:
        self.post("/filtering/set_url", {"url": url, "whitelist": False,
                                         "data": {"name": name, "url": url, "enabled": True}})

    def refresh_filters(self) -> Any:
        return self.post("/filtering/refresh", {"whitelist": False}, timeout=600)

    def set_rules(self, rules: list[str]) -> None:
        self.post("/filtering/set_rules", {"rules": rules}, timeout=120)

    def filtering_config(self, enabled: bool, interval: int) -> None:
        self.post("/filtering/config", {"enabled": enabled, "interval": interval})

    def check_host(self, name: str, client: str = "") -> dict:
        query = {"name": name}
        if client:
            query["client"] = client
        return self.get("/filtering/check_host", **query) or {}

    # protection features -------------------------------------------------

    def safebrowsing(self, enabled: bool) -> None:
        self.post("/safebrowsing/" + ("enable" if enabled else "disable"))

    def parental(self, enabled: bool) -> None:
        self.post("/parental/" + ("enable" if enabled else "disable"))

    def safesearch(self, settings: dict) -> None:
        self.put("/safesearch/settings", settings)

    def blocked_services_catalog(self) -> dict:
        return self.get("/blocked_services/all") or {}

    def blocked_services(self, ids: list[str], schedule: dict) -> None:
        self.put("/blocked_services/update", {"ids": ids, "schedule": schedule})

    # dns, logs, stats ----------------------------------------------------

    def dns_info(self) -> dict:
        return self.get("/dns_info") or {}

    def dns_config(self, settings: dict) -> None:
        self.post("/dns_config", settings)

    def test_upstreams(self, upstreams: list[str], bootstrap: list[str]) -> dict:
        return self.post("/test_upstream_dns", {
            "upstream_dns": upstreams, "bootstrap_dns": bootstrap, "fallback_dns": [], "private_upstream": [],
        }, timeout=60) or {}

    def querylog(self, **query: Any) -> dict:
        return self.get("/querylog", **{k: v for k, v in query.items() if v not in (None, "")}) or {}

    def querylog_config(self, settings: dict) -> None:
        self.put("/querylog/config/update", settings)

    def clear_querylog(self) -> None:
        self.post("/querylog_clear")

    def stats(self) -> dict:
        return self.get("/stats") or {}

    def stats_config(self, settings: dict) -> None:
        self.put("/stats/config/update", settings)

    def reset_stats(self) -> None:
        self.post("/stats_reset")

    # clients -------------------------------------------------------------

    def clients(self) -> dict:
        return self.get("/clients") or {}

    def add_client(self, client: dict) -> None:
        self.post("/clients/add", client)

    def update_client(self, name: str, client: dict) -> None:
        self.post("/clients/update", {"name": name, "data": client})

    def delete_client(self, name: str) -> None:
        self.post("/clients/delete", {"name": name})
