#!/usr/bin/env python3
"""Make mydns download its blocklists again right now.

mydns already refreshes lists on its own schedule (Server page, "Update
every ..."). Use this to force it, for example from cron after you add a list
somewhere, or to see which lists are failing.

From any device on your tailnet:

    python3 scripts/update_lists.py --url http://mydns:8080
    python3 scripts/update_lists.py --url http://100.101.102.103:8080 hagezi-pro ublock-ads

From the Docker host, without opening anything up:

    docker compose exec console python -m mydns refresh

If you set a dashboard password, pass it through MYDNS_ADMIN_PASSWORD.
Exit code is 1 when mydns can't be reached or a list has a problem.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "console"))

from mydns.client import Client, ClientError, describe  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Download mydns blocklists again now.")
    parser.add_argument("lists", nargs="*", help="list ids to refresh (default: every list in use)")
    parser.add_argument("--url", default=os.environ.get("MYDNS_URL", "http://mydns:8080"),
                        help="dashboard address (default: $MYDNS_URL or http://mydns:8080)")
    parser.add_argument("--no-wait", action="store_true", help="start the refresh and return right away")
    args = parser.parse_args()

    client = Client(args.url, os.environ.get("MYDNS_ADMIN_PASSWORD", ""))
    try:
        status = client.refresh_lists(args.lists or None, wait=not args.no_wait)
    except ClientError as exc:
        print(f"update_lists: {exc}", file=sys.stderr)
        return 1
    if args.no_wait:
        print("refresh started")
        return 0
    lines = describe(status, args.lists or None)
    print("\n".join(lines) if lines else "no lists in use")
    failing = [lid for lid, info in (status.get("lists") or {}).items()
               if info.get("error") and info.get("active", True) and (not args.lists or lid in args.lists)]
    return 1 if failing else 0


if __name__ == "__main__":
    sys.exit(main())
