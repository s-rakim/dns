#!/usr/bin/env python3
"""Write the .env file docker compose reads, and create the data folders.

    python3 scripts/setup.py
    python3 scripts/setup.py --authkey tskey-auth-... --tz Europe/Berlin --yes

It asks for a Tailscale auth key (optional) and your time zone, and makes up a
random engine password. Running it again keeps what's already in .env.
"""

from __future__ import annotations

import argparse
import os
import secrets
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENV = ROOT / ".env"
DATA_DIRS = ["data/tailscale", "data/engine/conf", "data/engine/work/userfilters", "data/console"]


def read_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if path.exists():
        for line in path.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, _, value = line.partition("=")
                values[key.strip()] = value.strip()
    return values


def guess_tz() -> str:
    if os.environ.get("TZ"):
        return os.environ["TZ"]
    try:
        tz = Path("/etc/timezone").read_text().strip()
        if tz:
            return tz
    except OSError:
        pass
    try:
        target = os.path.realpath("/etc/localtime")
        if "zoneinfo/" in target:
            return target.split("zoneinfo/", 1)[1]
    except OSError:
        pass
    return "UTC"


def valid_tz(name: str) -> bool:
    try:
        import zoneinfo

        zoneinfo.ZoneInfo(name)
        return True
    except Exception:  # unknown zone, or no tz database on this machine
        return "/" in name or name == "UTC"


def ask(prompt: str, default: str, interactive: bool) -> str:
    if not interactive:
        return default
    shown = f" [{default}]" if default else ""
    try:
        answer = input(f"{prompt}{shown}: ").strip()
    except EOFError:
        answer = ""
    return answer or default


def main() -> int:
    parser = argparse.ArgumentParser(description="Create the .env file for mydns.")
    parser.add_argument("--authkey", help="Tailscale auth key (tskey-auth-...)")
    parser.add_argument("--tz", help="time zone, like America/Chicago")
    parser.add_argument("--hostname", help="name of mydns on your tailnet (default mydns)")
    parser.add_argument("--yes", action="store_true", help="don't ask, use flags and defaults")
    args = parser.parse_args()
    interactive = not args.yes and sys.stdin.isatty()

    env = read_env(ENV)
    if env:
        print(f"Found {ENV.name}; keeping what's already set.")

    if not env.get("MYDNS_ENGINE_PASSWORD"):
        env["MYDNS_ENGINE_PASSWORD"] = secrets.token_urlsafe(24)
    if not env.get("MYDNS_SECRET"):
        env["MYDNS_SECRET"] = secrets.token_hex(32)

    if args.authkey is not None:
        env["TS_AUTHKEY"] = args.authkey.strip()
    elif not env.get("TS_AUTHKEY"):
        print("A Tailscale auth key lets mydns join your tailnet on its own.")
        print("Make one at https://login.tailscale.com/admin/settings/keys, or press Enter")
        print("and sign in later with the link in `docker compose logs tailscale`.")
        env["TS_AUTHKEY"] = ask("Auth key", "", interactive)
    if env["TS_AUTHKEY"] and not env["TS_AUTHKEY"].startswith("tskey-"):
        print("That doesn't look like a Tailscale key (they start with tskey-). Saved anyway.")

    env["TS_HOSTNAME"] = args.hostname or env.get("TS_HOSTNAME") or ask("Name on your tailnet", "mydns", interactive)

    tz = args.tz or env.get("TZ") or ask("Time zone", guess_tz(), interactive)
    if not valid_tz(tz):
        print(f"Don't know the time zone {tz!r}; using UTC. Fix TZ in .env later if you like.")
        tz = "UTC"
    env["TZ"] = tz

    order = ["MYDNS_ENGINE_PASSWORD", "TS_AUTHKEY", "TS_HOSTNAME", "TZ", "MYDNS_SECRET"]
    lines = ["# Written by scripts/setup.py. See .env.example for every option."]
    lines += [f"{key}={env[key]}" for key in order if key in env]
    lines += [f"{key}={value}" for key, value in env.items() if key not in order]
    ENV.write_text("\n".join(lines) + "\n")
    os.chmod(ENV, 0o600)

    for folder in DATA_DIRS:
        (ROOT / folder).mkdir(parents=True, exist_ok=True)

    print(f"\nWrote {ENV}. Next:\n")
    print("  docker compose up -d")
    if not env["TS_AUTHKEY"]:
        print("  docker compose logs tailscale     # open the sign-in link it prints")
    print(f"\nThen open http://{env['TS_HOSTNAME']}:8080 from any device on your tailnet")
    print("and follow the Setup page to point your tailnet's DNS at mydns.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
