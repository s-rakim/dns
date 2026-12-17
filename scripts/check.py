#!/usr/bin/env python3
"""Quick sanity check for a mydns resolver.

Sends a few real DNS queries straight at the resolver and reports what came
back. No third-party packages needed.

    python3 scripts/check.py 100.101.102.103
    python3 scripts/check.py 100.101.102.103 --block doubleclick.net --allow example.com

A domain counts as blocked when the answer is NXDOMAIN, REFUSED, or only
0.0.0.0 / :: addresses, which is what the engine returns for filtered names.
Exit code is 0 when every expectation holds, 1 otherwise.
"""

from __future__ import annotations

import argparse
import ipaddress
import random
import socket
import struct
import sys

QTYPES = {"A": 1, "AAAA": 28, "HTTPS": 65}
RCODES = {0: "NOERROR", 1: "FORMERR", 2: "SERVFAIL", 3: "NXDOMAIN", 4: "NOTIMP", 5: "REFUSED"}

DEFAULT_BLOCKED = ["doubleclick.net", "googleadservices.com", "pagead2.googlesyndication.com"]
DEFAULT_ALLOWED = ["example.com", "wikipedia.org"]


def build_query(name: str, qtype: int) -> tuple[int, bytes]:
    tid = random.randint(0, 0xFFFF)
    header = struct.pack(">HHHHHH", tid, 0x0100, 1, 0, 0, 0)  # recursion desired
    qname = b"".join(
        bytes([len(label)]) + label.encode("idna") for label in name.rstrip(".").split(".") if label
    ) + b"\x00"
    return tid, header + qname + struct.pack(">HH", qtype, 1)


def skip_name(msg: bytes, off: int) -> int:
    while True:
        length = msg[off]
        if length == 0:
            return off + 1
        if length & 0xC0 == 0xC0:  # compression pointer
            return off + 2
        off += length + 1


def parse_answer(msg: bytes) -> tuple[str, list[str]]:
    _, flags, qd, an, _, _ = struct.unpack(">HHHHHH", msg[:12])
    rcode = RCODES.get(flags & 0x000F, str(flags & 0x000F))
    off = 12
    for _ in range(qd):
        off = skip_name(msg, off) + 4
    addrs: list[str] = []
    for _ in range(an):
        off = skip_name(msg, off)
        rtype, _, _, rdlen = struct.unpack(">HHIH", msg[off:off + 10])
        off += 10
        rdata = msg[off:off + rdlen]
        off += rdlen
        if rtype == 1 and rdlen == 4:
            addrs.append(socket.inet_ntop(socket.AF_INET, rdata))
        elif rtype == 28 and rdlen == 16:
            addrs.append(socket.inet_ntop(socket.AF_INET6, rdata))
    return rcode, addrs


def resolve(server: str, port: int, name: str, qtype: int = 1, timeout: float = 3.0,
            source: str = "") -> tuple[str, list[str]]:
    family = socket.AF_INET6 if ":" in server else socket.AF_INET
    tid, packet = build_query(name, qtype)
    with socket.socket(family, socket.SOCK_DGRAM) as sock:
        sock.settimeout(timeout)
        if source:
            sock.bind((source, 0))
        sock.sendto(packet, (server, port))
        while True:
            data, _ = sock.recvfrom(4096)
            if len(data) >= 12 and struct.unpack(">H", data[:2])[0] == tid:
                return parse_answer(data)


def looks_blocked(rcode: str, addrs: list[str]) -> bool:
    if rcode in ("NXDOMAIN", "REFUSED"):
        return True
    if rcode != "NOERROR" or not addrs:
        return False
    return all(ipaddress.ip_address(a).is_unspecified for a in addrs)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("server", help="resolver address, e.g. the mydns tailnet IP")
    ap.add_argument("--port", type=int, default=53)
    ap.add_argument("--block", action="append", help="domain that should be blocked (repeatable)")
    ap.add_argument("--allow", action="append", help="domain that should resolve normally (repeatable)")
    ap.add_argument("--timeout", type=float, default=3.0)
    ap.add_argument("--source", default="", help="send queries from this local address")
    args = ap.parse_args(argv)

    expectations = [(d, True) for d in (args.block or DEFAULT_BLOCKED)]
    expectations += [(d, False) for d in (args.allow or DEFAULT_ALLOWED)]

    failures = 0
    for domain, want_blocked in expectations:
        try:
            rcode, addrs = resolve(args.server, args.port, domain, timeout=args.timeout, source=args.source)
        except (OSError, socket.timeout) as exc:
            print(f"FAIL  {domain:<34} no answer ({exc})")
            failures += 1
            continue
        blocked = looks_blocked(rcode, addrs)
        ok = blocked == want_blocked
        failures += not ok
        verdict = "blocked" if blocked else "resolved"
        shown = ", ".join(addrs) if addrs else rcode
        print(f"{'ok  ' if ok else 'FAIL'}  {domain:<34} {verdict:<9} {shown}")

    if failures:
        print(f"\n{failures} check(s) failed.")
        return 1
    print("\nAll good.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
