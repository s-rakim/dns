"""Run the console, or `python -m mydns refresh [list-id ...]` to update lists now."""

import os
import sys


def refresh(args: list[str]) -> int:
    from .client import Client, ClientError, describe

    port = os.environ.get("MYDNS_LISTEN", "0.0.0.0:8080").rpartition(":")[2] or "8080"
    client = Client(f"http://127.0.0.1:{port}", os.environ.get("MYDNS_ADMIN_PASSWORD", ""))
    try:
        status = client.refresh_lists(args or None)
    except ClientError as exc:
        print(f"mydns: {exc}", file=sys.stderr)
        return 1
    print("\n".join(describe(status, args or None)) or "no lists in use")
    failing = [lid for lid, info in (status.get("lists") or {}).items()
               if info.get("error") and info.get("active", True) and (not args or lid in args)]
    return 1 if failing else 0


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "refresh":
        sys.exit(refresh(sys.argv[2:]))
    from .server import main

    main()
