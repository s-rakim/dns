"""A small client for the mydns API.

Used by ``python -m mydns refresh`` inside the container and by
scripts/update_lists.py from any machine on the tailnet.
"""

from __future__ import annotations

import http.cookiejar
import json
import time
import urllib.error
import urllib.request
from typing import Any


class ClientError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class Client:
    def __init__(self, base: str, password: str = "", timeout: float = 30.0):
        self.base = base.rstrip("/")
        self.password = password
        self.timeout = timeout
        jar = http.cookiejar.CookieJar()
        self._opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

    def call(self, method: str, path: str, body: Any = None) -> Any:
        data = json.dumps(body).encode() if body is not None else None
        # X-Mydns is the header the dashboard sends with every change; the
        # server refuses changes without it so other web pages can't forge them.
        req = urllib.request.Request(self.base + path, data=data, method=method, headers={
            "X-Mydns": "1", "Content-Type": "application/json", "Accept": "application/json"})
        try:
            with self._opener.open(req, timeout=self.timeout) as resp:
                raw = resp.read()
        except urllib.error.HTTPError as exc:
            try:
                message = json.loads(exc.read() or b"{}").get("error") or exc.reason
            except ValueError:
                message = exc.reason
            raise ClientError(exc.code, str(message)) from None
        except (urllib.error.URLError, OSError) as exc:
            reason = getattr(exc, "reason", exc)
            raise ClientError(0, f"can't reach {self.base}: {reason}") from None
        return json.loads(raw) if raw else None

    def sign_in(self) -> None:
        me = self.call("GET", "/api/me") or {}
        if me.get("login") and not me.get("authenticated"):
            if not self.password:
                raise ClientError(401, "this mydns has a dashboard password; set MYDNS_ADMIN_PASSWORD")
            self.call("POST", "/api/login", {"password": self.password})

    def refresh_lists(self, ids: list[str] | None = None, wait: bool = True, limit: float = 900.0) -> dict:
        """Download lists again now and, when wait is set, return once the engine has them."""
        self.sign_in()
        started = time.time()
        self.call("POST", "/api/lists/refresh", {"ids": ids or []})
        status = self.call("GET", "/api/status")
        while wait and time.time() - started < limit:
            time.sleep(3)
            status = self.call("GET", "/api/status")
            if (status.get("last_apply") or 0) > started and not status.get("applying"):
                break
        return status


def describe(status: dict, ids: list[str] | None = None) -> list[str]:
    lines = []
    for lid, info in sorted((status.get("lists") or {}).items()):
        if ids and lid not in ids:
            continue
        if not info.get("active", True):
            continue
        state = f"problem: {info['error']}" if info.get("error") else f"{info.get('rules') or 0:,} rules"
        lines.append(f"{lid:<34} {state}")
    if status.get("last_error"):
        lines.append(f"last sync error: {status['last_error']}")
    return lines
