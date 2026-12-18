#!/usr/bin/env python3
"""mydns relay: plain DNS on your tailnet in, DNS-over-HTTPS to the mydns Worker out.

Tailscale's admin console only takes IP addresses as nameservers, and a
Cloudflare Worker only answers HTTPS. This small program sits on any machine
that is already on your tailnet and bridges the two:

* it listens on port 53 (UDP and TCP) on the machine's tailnet address,
* forwards every query to the Worker's /relay/dns-query endpoint, along with
  the tailnet address that asked, so the Worker knows which device it is,
* and once a minute sends the Worker the list of devices on your tailnet
  (names, owners, tags) from the local tailscaled, so the dashboard can show
  them and pick profiles by tag or owner.

It keeps no settings and no cache. Standard library only; Python 3.9+.

    MYDNS_URL=https://mydns.example.workers.dev MYDNS_RELAY_KEY=... sudo -E python3 mydns-relay.py
"""

from __future__ import annotations

import argparse
import http.client
import ipaddress
import json
import logging
import os
import shutil
import socket
import socketserver
import struct
import subprocess
import sys
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

VERSION = "0.2.0"
log = logging.getLogger("mydns-relay")


# --- tailscaled ----------------------------------------------------------------

class _UnixConnection(http.client.HTTPConnection):
    def __init__(self, path: str, timeout: float = 5.0):
        super().__init__("local-tailscaled.sock", timeout=timeout)
        self._path = path

    def connect(self) -> None:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self._path)
        self.sock = sock


def tailscale_status(socket_path: str) -> dict:
    """The same JSON `tailscale status --json` prints."""
    if socket_path and os.path.exists(socket_path):
        conn = _UnixConnection(socket_path)
        try:
            conn.request("GET", "/localapi/v0/status", headers={"Host": "local-tailscaled.sock", "Sec-Tailscale": "localapi"})
            resp = conn.getresponse()
            body = resp.read()
            if resp.status != 200:
                raise OSError(f"tailscaled answered {resp.status}")
            return json.loads(body)
        finally:
            conn.close()
    cli = shutil.which("tailscale")
    if not cli:
        raise OSError(f"no tailscaled socket at {socket_path} and no tailscale command on PATH")
    out = subprocess.run([cli, "status", "--json"], capture_output=True, timeout=10, check=True)
    return json.loads(out.stdout)


def devices_from_status(data: dict) -> tuple[dict, list[dict]]:
    users = {str(uid): (u.get("LoginName") or u.get("DisplayName") or "") for uid, u in (data.get("User") or {}).items()}

    def convert(peer: dict, is_self: bool) -> dict | None:
        ips = [ip for ip in peer.get("TailscaleIPs") or [] if ip]
        if not ips:
            return None
        return {
            "key": str(peer.get("ID") or peer.get("PublicKey") or ips[0]),
            "name": peer.get("HostName") or (peer.get("DNSName") or "").split(".")[0] or ips[0],
            "ips": sorted(ips, key=lambda ip: (":" in ip, ip)),
            "dns_name": (peer.get("DNSName") or "").rstrip("."),
            "os": peer.get("OS") or "",
            "user": users.get(str(peer.get("UserID")), ""),
            "tags": list(peer.get("Tags") or []),
            "online": bool(peer.get("Online")) or is_self,
            "last_seen": peer.get("LastSeen") or "",
            "self": is_self,
        }

    me = convert(data.get("Self") or {}, True) if data.get("Self") else None
    devices = [me] if me else []
    for peer in (data.get("Peer") or {}).values():
        dev = convert(peer, False)
        if dev:
            devices.append(dev)
    return (me or {}), devices


# --- the Worker ----------------------------------------------------------------

class Worker:
    def __init__(self, url: str, key: str, timeout: float = 5.0):
        parsed = urllib.parse.urlsplit(url.rstrip("/"))
        if parsed.scheme != "https" and parsed.hostname not in ("localhost", "127.0.0.1"):
            raise SystemExit("MYDNS_URL must be the https:// address of your Worker")
        self.scheme = parsed.scheme
        self.host = parsed.hostname
        self.port = parsed.port
        self.base = parsed.path
        self.key = key
        self.timeout = timeout
        self._local = threading.local()

    def _conn(self) -> http.client.HTTPConnection:
        conn = getattr(self._local, "conn", None)
        if conn is None:
            cls = http.client.HTTPSConnection if self.scheme == "https" else http.client.HTTPConnection
            conn = cls(self.host, self.port, timeout=self.timeout)
            self._local.conn = conn
        return conn

    def post(self, path: str, body: bytes, headers: dict) -> tuple[int, bytes]:
        headers = dict(headers, Authorization=f"Bearer {self.key}", **{"User-Agent": f"mydns-relay/{VERSION}"})
        for attempt in (1, 2):  # a kept-alive connection may have gone stale
            conn = self._conn()
            try:
                conn.request("POST", self.base + path, body=body, headers=headers)
                resp = conn.getresponse()
                return resp.status, resp.read()
            except (OSError, http.client.HTTPException):
                conn.close()
                self._local.conn = None
                if attempt == 2:
                    raise
        raise OSError("unreachable")

    def resolve(self, query: bytes, client: str) -> bytes:
        status, body = self.post("/relay/dns-query", query, {
            "Content-Type": "application/dns-message", "Accept": "application/dns-message", "X-Mydns-Client": client,
        })
        if status != 200:
            raise OSError(f"worker answered HTTP {status}: {body[:120]!r}")
        return body

    def report(self, payload: dict) -> dict:
        status, body = self.post("/relay/devices", json.dumps(payload).encode(), {"Content-Type": "application/json"})
        if status != 200:
            raise OSError(f"worker answered HTTP {status}: {body[:200]!r}")
        return json.loads(body)


# --- DNS bits ----------------------------------------------------------------------

def servfail(query: bytes) -> bytes:
    """A SERVFAIL for the query, made locally when the Worker can't be reached."""
    if len(query) < 12:
        return b""
    qid, flags = struct.unpack("!HH", query[:4])
    # keep the question section only
    end = 12
    while end < len(query) and query[end] != 0:
        end += query[end] + 1
    end += 5
    question = query[12:end] if struct.unpack("!H", query[4:6])[0] == 1 else b""
    out_flags = 0x8000 | (flags & 0x0100) | 0x0080 | 2
    return struct.pack("!HHHHHH", qid, out_flags, 1 if question else 0, 0, 0, 0) + question


def udp_limit(query: bytes) -> int:
    """512 bytes, or what the client offered in EDNS."""
    try:
        if struct.unpack("!H", query[10:12])[0] == 0:
            return 512
        end = 12
        while query[end] != 0:
            end += query[end] + 1
        end += 5
        # the OPT record is usually the only additional record: root name, type 41, size
        if query[end] == 0 and struct.unpack("!H", query[end + 1:end + 3])[0] == 41:
            return max(512, min(struct.unpack("!H", query[end + 3:end + 5])[0], 4096))
    except (IndexError, struct.error):
        pass
    return 512


def truncated(response: bytes) -> bytes:
    """Header and question only, with TC set, so the client retries over TCP."""
    qid, flags, qd = struct.unpack("!HHH", response[:6])
    end = 12
    for _ in range(qd):
        while end < len(response) and response[end] != 0:
            if response[end] & 0xC0 == 0xC0:
                end += 1
                break
            end += response[end] + 1
        end += 5
    return struct.pack("!HHHHHH", qid, flags | 0x0200, qd, 0, 0, 0) + response[12:end]


# --- servers --------------------------------------------------------------------------

class Relay:
    def __init__(self, worker: Worker, threads: int):
        self.worker = worker
        self.pool = ThreadPoolExecutor(max_workers=threads, thread_name_prefix="dns")
        self.errors = 0

    def answer(self, query: bytes, client: str) -> bytes:
        try:
            return self.worker.resolve(query, client)
        except Exception as exc:  # anything at all: the device still gets an answer
            self.errors += 1
            if self.errors % 50 == 1:
                log.warning("can't reach the Worker: %s", exc)
            return servfail(query)


def client_ip(address) -> str:
    ip = address[0]
    if ip.startswith("::ffff:"):
        ip = ip[7:]
    return ip.split("%")[0]


def make_udp(relay: Relay, host: str, port: int) -> socket.socket:
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    sock = socket.socket(family, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind((host, port))

    def handle(data: bytes, addr) -> None:
        resp = relay.answer(data, client_ip(addr))
        if not resp:
            return
        if len(resp) > udp_limit(data):
            resp = truncated(resp)
        try:
            sock.sendto(resp, addr)
        except OSError:
            pass

    def loop() -> None:
        while True:
            try:
                data, addr = sock.recvfrom(4096)
            except OSError:
                continue
            if len(data) >= 12:
                relay.pool.submit(handle, data, addr)

    threading.Thread(target=loop, name=f"udp-{host}", daemon=True).start()
    return sock


def make_tcp(relay: Relay, host: str, port: int) -> socketserver.ThreadingTCPServer:
    class Handler(socketserver.BaseRequestHandler):
        def handle(self) -> None:
            conn = self.request
            conn.settimeout(10)
            ip = client_ip(self.client_address)
            while True:
                head = self._read(2)
                if not head:
                    return
                (length,) = struct.unpack("!H", head)
                data = self._read(length)
                if not data:
                    return
                resp = relay.answer(data, ip)
                conn.sendall(struct.pack("!H", len(resp)) + resp)

        def _read(self, n: int) -> bytes:
            buf = b""
            while len(buf) < n:
                try:
                    chunk = self.request.recv(n - len(buf))
                except OSError:
                    return b""
                if not chunk:
                    return b""
                buf += chunk
            return buf

    class Server(socketserver.ThreadingTCPServer):
        daemon_threads = True
        allow_reuse_address = True
        address_family = socket.AF_INET6 if ":" in host else socket.AF_INET

    server = Server((host, port), Handler)
    threading.Thread(target=server.serve_forever, name=f"tcp-{host}", daemon=True).start()
    return server


# --- main --------------------------------------------------------------------------------

def parse_listen(item: str) -> tuple[str, int]:
    """'100.64.0.2', '100.64.0.2:5353', '[fd7a::1]:53' or a bare IPv6 address."""
    item = item.strip()
    if item.startswith("["):
        host, _, rest = item[1:].partition("]")
        return host, int(rest.lstrip(":") or 53)
    if item.count(":") == 1:
        host, port = item.split(":")
        return host, int(port or 53)
    return item, 53


def listen_addresses(args, status: dict | None) -> list[tuple[str, int]]:
    out = [parse_listen(item) for item in args.listen]
    if not out and status:
        for ip in (status.get("Self") or {}).get("TailscaleIPs") or []:
            out.append((ip, 53))
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Plain DNS on your tailnet in, DoH to the mydns Worker out.")
    parser.add_argument("--url", default=os.environ.get("MYDNS_URL", ""), help="the Worker, e.g. https://mydns.you.workers.dev")
    parser.add_argument("--key", default=os.environ.get("MYDNS_RELAY_KEY", ""), help="the relay key set with wrangler secret put MYDNS_RELAY_KEY")
    parser.add_argument("--listen", action="append", default=[a for a in os.environ.get("MYDNS_LISTEN", "").split(",") if a.strip()],
                        help="address[:port] to answer on; repeat for more. Default: this machine's tailnet addresses")
    parser.add_argument("--socket", default=os.environ.get("TS_SOCKET", "/var/run/tailscale/tailscaled.sock"), help="tailscaled's local API socket")
    parser.add_argument("--threads", type=int, default=int(os.environ.get("MYDNS_THREADS", "32")))
    parser.add_argument("--report-every", type=int, default=60, help="seconds between device reports")
    parser.add_argument("-v", "--verbose", action="store_true")
    args = parser.parse_args()
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if not args.url or not args.key:
        parser.error("set MYDNS_URL and MYDNS_RELAY_KEY (or --url and --key)")

    worker = Worker(args.url, args.key)
    relay = Relay(worker, args.threads)

    # wait for tailscaled to be up, unless we were told where to listen
    status = None
    while True:
        try:
            status = tailscale_status(args.socket)
            if (status.get("Self") or {}).get("TailscaleIPs") or args.listen:
                break
            log.info("waiting for Tailscale to come up (%s)", status.get("BackendState", "?"))
        except (OSError, ValueError, subprocess.SubprocessError) as exc:
            if args.listen:
                log.warning("can't read tailscaled (%s); devices won't get names or tags", exc)
                break
            log.info("waiting for tailscaled: %s", exc)
        time.sleep(5)

    addresses = listen_addresses(args, status)
    if not addresses:
        sys.exit("nothing to listen on; pass --listen")
    for host, port in addresses:
        for attempt in range(30):
            try:
                make_udp(relay, host, port)
                make_tcp(relay, host, port)
                log.info("answering DNS on %s port %d", host, port)
                break
            except OSError as exc:
                if attempt == 29:
                    sys.exit(f"can't listen on {host}:{port}: {exc}")
                time.sleep(2)  # the tailnet address can take a moment to appear

    listening = [f"{h}:{p}" for h, p in addresses]
    log.info("forwarding to %s", args.url)
    while True:
        try:
            status = tailscale_status(args.socket)
            me, devices = devices_from_status(status)
            tailnet = (status.get("CurrentTailnet") or {}).get("Name", "")
            result = worker.report({"version": VERSION, "self": me, "tailnet": tailnet, "listen": listening, "devices": devices})
            log.debug("reported %s devices", result.get("devices"))
        except Exception as exc:  # keep relaying DNS even when reporting fails
            log.warning("device report failed: %s", exc)
        time.sleep(args.report_every)


if __name__ == "__main__":
    main()
