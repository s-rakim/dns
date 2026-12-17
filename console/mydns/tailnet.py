"""Read the tailnet's devices from the local tailscaled.

tailscaled exposes a small HTTP API on a unix socket (the same one the
`tailscale` CLI talks to). mydns shares that socket with the Tailscale
container and asks it for the peer list, which gives every device's name,
addresses, OS, owner and tags. That is how queries get matched to devices,
the way NextDNS shows device names when used with Tailscale.
"""

from __future__ import annotations

import http.client
import json
import socket
import time
from dataclasses import dataclass, field


@dataclass
class Device:
    key: str
    name: str
    ips: list[str]
    dns_name: str = ""
    os: str = ""
    user: str = ""
    tags: list[str] = field(default_factory=list)
    online: bool = False
    last_seen: str = ""
    is_self: bool = False
    source: str = "tailnet"

    def public(self) -> dict:
        return {
            "key": self.key, "name": self.name, "ips": self.ips, "dns_name": self.dns_name,
            "os": self.os, "user": self.user, "tags": self.tags, "online": self.online,
            "last_seen": self.last_seen, "self": self.is_self, "source": self.source,
        }


class _UnixConnection(http.client.HTTPConnection):
    def __init__(self, path: str, timeout: float = 5.0):
        super().__init__("local-tailscaled.sock", timeout=timeout)
        self._path = path

    def connect(self) -> None:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self._path)
        self.sock = sock


# What to tell people when tailscaled is up but not on the tailnet yet.
STATE_HINTS = {
    "NeedsLogin": "Tailscale is waiting to be signed in. Put an auth key in .env, or open the link in "
                  "`docker compose logs tailscale`.",
    "NeedsMachineAuth": "Tailscale is waiting for you to approve this machine in the admin console.",
    "Stopped": "Tailscale is stopped on this machine.",
    "Starting": "Tailscale is still starting.",
    "NoState": "Tailscale is still starting.",
}


class Tailnet:
    def __init__(self, socket_path: str):
        self.socket_path = socket_path
        self._cache: tuple[float, dict | None] = (0.0, None)
        self.last_error = ""

    def _get(self, path: str) -> dict:
        conn = _UnixConnection(self.socket_path)
        try:
            conn.request("GET", path, headers={"Host": "local-tailscaled.sock", "Sec-Tailscale": "localapi"})
            resp = conn.getresponse()
            body = resp.read()
            if resp.status != 200:
                raise OSError(f"tailscaled answered {resp.status}: {body[:200]!r}")
            return json.loads(body)
        finally:
            conn.close()

    def status(self, max_age: float = 15.0) -> dict | None:
        stamp, cached = self._cache
        if cached is not None and time.time() - stamp < max_age:
            return cached
        try:
            data = self._get("/localapi/v0/status")
            self.last_error = ""
        except (OSError, ValueError) as exc:
            self.last_error = f"Can't reach tailscaled at {self.socket_path} ({exc})."
            return None
        self._cache = (time.time(), data)
        return data

    def devices(self) -> list[Device] | None:
        """All tailnet devices including this one, or None if tailscaled is unreachable."""
        data = self.status()
        if data is None:
            return None
        users = {str(uid): (u.get("LoginName") or u.get("DisplayName") or "") for uid, u in (data.get("User") or {}).items()}
        out: list[Device] = []

        def convert(peer: dict, is_self: bool) -> Device | None:
            ips = [ip for ip in peer.get("TailscaleIPs") or [] if ip]
            if not ips:
                return None
            name = peer.get("HostName") or (peer.get("DNSName") or "").split(".")[0] or ips[0]
            return Device(
                key=str(peer.get("ID") or peer.get("PublicKey") or ips[0]),
                name=name,
                ips=sorted(ips, key=lambda ip: (":" in ip, ip)),
                dns_name=(peer.get("DNSName") or "").rstrip("."),
                os=peer.get("OS") or "",
                user=users.get(str(peer.get("UserID")), ""),
                tags=list(peer.get("Tags") or []),
                online=bool(peer.get("Online")) or is_self,
                last_seen=peer.get("LastSeen") or "",
                is_self=is_self,
            )

        if data.get("Self"):
            me = convert(data["Self"], True)
            if me:
                out.append(me)
        for peer in (data.get("Peer") or {}).values():
            dev = convert(peer, False)
            if dev:
                out.append(dev)
        return out

    def self_info(self) -> dict:
        data = self.status() or {}
        me = data.get("Self") or {}
        tailnet = (data.get("CurrentTailnet") or {})
        state = data.get("BackendState", "")
        error = self.last_error
        if not error and state and state != "Running":
            error = STATE_HINTS.get(state, f"Tailscale reports {state}.")
        return {
            "connected": bool(me) and state in ("Running", ""),
            "backend_state": state,
            "name": me.get("HostName", ""),
            "dns_name": (me.get("DNSName") or "").rstrip("."),
            "ips": me.get("TailscaleIPs") or [],
            "tailnet": tailnet.get("Name", ""),
            "magic_dns_suffix": tailnet.get("MagicDNSSuffix") or data.get("MagicDNSSuffix", ""),
            "error": error,
        }
