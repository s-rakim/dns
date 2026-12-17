"""Runtime settings, all read from environment variables."""

from __future__ import annotations

import ipaddress
import os
import secrets
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlparse

# Who may open the dashboard when no password is set: the tailnet and this box.
DEFAULT_TRUSTED = ("100.64.0.0/10", "fd7a:115c:a1e0::/48", "127.0.0.0/8", "::1/128")

HERE = Path(__file__).resolve().parent


@dataclass(frozen=True)
class Config:
    listen_host: str
    listen_port: int
    data_dir: Path
    lists_dir: Path
    engine_lists_dir: str
    engine_url: str
    engine_setup_url: str
    engine_user: str
    engine_password: str
    dns_listen: str
    dns_port: int
    admin_password: str
    secret: str
    ts_socket: str
    timezone: str
    catalog_dir: Path
    static_dir: Path
    trusted_networks: tuple
    hostnames: tuple

    @property
    def engine_web(self) -> tuple[str, int]:
        parsed = urlparse(self.engine_url)
        return parsed.hostname or "127.0.0.1", parsed.port or 80


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def load() -> Config:
    data_dir = Path(_env("MYDNS_DATA", "/data"))
    lists_dir = Path(_env("MYDNS_LISTS_DIR", "/lists"))
    # Optional. Without it there is no login screen and the dashboard only
    # answers addresses in MYDNS_TRUSTED_NETWORKS (your tailnet by default).
    admin_password = _env("MYDNS_ADMIN_PASSWORD")
    secret = _env("MYDNS_SECRET") or secrets.token_hex(32)
    engine_password = _env("MYDNS_ENGINE_PASSWORD")
    if not engine_password:
        raise SystemExit("mydns: MYDNS_ENGINE_PASSWORD is missing. Run scripts/setup.py to create a .env file.")
    networks = []
    for raw in list(DEFAULT_TRUSTED) + _env("MYDNS_TRUSTED_NETWORKS").split(","):
        raw = raw.strip()
        if not raw:
            continue
        try:
            networks.append(ipaddress.ip_network(raw, strict=False))
        except ValueError:
            raise SystemExit(f"mydns: {raw!r} in MYDNS_TRUSTED_NETWORKS isn't a network like 192.168.1.0/24") from None
    hostnames = tuple(h.strip().lower() for h in _env("MYDNS_HOSTNAMES").split(",") if h.strip())
    listen = _env("MYDNS_LISTEN", "0.0.0.0:8080")
    host, _, port = listen.rpartition(":")
    return Config(
        listen_host=host or "0.0.0.0",
        listen_port=int(port or 8080),
        data_dir=data_dir,
        lists_dir=lists_dir,
        engine_lists_dir=_env("MYDNS_ENGINE_LISTS_DIR", "/opt/adguardhome/work/userfilters"),
        engine_url=_env("MYDNS_ENGINE_URL", "http://127.0.0.1:3001").rstrip("/"),
        engine_setup_url=_env("MYDNS_ENGINE_SETUP_URL", "http://127.0.0.1:3000").rstrip("/"),
        engine_user=_env("MYDNS_ENGINE_USER", "mydns"),
        engine_password=engine_password,
        dns_listen=_env("MYDNS_DNS_LISTEN", "0.0.0.0"),
        dns_port=int(_env("MYDNS_DNS_PORT", "53")),
        admin_password=admin_password,
        secret=secret,
        ts_socket=_env("MYDNS_TS_SOCKET", "/var/run/tailscale/tailscaled.sock"),
        timezone=_env("TZ", "UTC") or "UTC",
        catalog_dir=Path(_env("MYDNS_CATALOG", str(HERE.parent / "catalog"))),
        static_dir=Path(_env("MYDNS_STATIC", str(HERE.parent / "static"))),
        trusted_networks=tuple(networks),
        hostnames=hostnames,
    )
