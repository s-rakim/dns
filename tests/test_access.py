import ipaddress
import unittest
from types import SimpleNamespace

from tests import helpers  # noqa: F401
from mydns.config import DEFAULT_TRUSTED
from mydns.server import App


def fake_app(password="", extra_networks=(), hostnames=()):
    nets = tuple(ipaddress.ip_network(n) for n in DEFAULT_TRUSTED + tuple(extra_networks))
    tailnet = SimpleNamespace(self_info=lambda: {"name": "mydns", "dns_name": "mydns.tail1234.ts.net"})
    cfg = SimpleNamespace(admin_password=password, trusted_networks=nets, hostnames=tuple(hostnames))
    return SimpleNamespace(cfg=cfg, tailnet=tailnet, login_required=bool(password))


class WhoGetsIn(unittest.TestCase):
    def test_without_a_password_only_the_tailnet_and_localhost(self):
        app = fake_app()
        for ip in ("100.101.102.103", "fd7a:115c:a1e0::5", "127.0.0.1", "::1"):
            self.assertTrue(App.client_allowed(app, ip), ip)
        for ip in ("192.168.1.10", "8.8.8.8", "172.18.0.1", "garbage"):
            self.assertFalse(App.client_allowed(app, ip), ip)

    def test_extra_networks(self):
        app = fake_app(extra_networks=("192.168.1.0/24",))
        self.assertTrue(App.client_allowed(app, "192.168.1.10"))
        self.assertFalse(App.client_allowed(app, "192.168.2.10"))

    def test_with_a_password_anyone_may_try_to_log_in(self):
        self.assertTrue(App.client_allowed(fake_app(password="x"), "203.0.113.9"))


class HostHeader(unittest.TestCase):
    def test_names_that_belong_to_mydns(self):
        app = fake_app(hostnames=("dns.home.example",))
        for host in ("100.64.0.9:8080", "[fd7a:115c:a1e0::9]:8080", "localhost:8080", "mydns:8080",
                     "mydns.tail1234.ts.net", "mydns.other-name.ts.net:8080", "dns.home.example"):
            self.assertTrue(App.host_allowed(app, host), host)

    def test_rebinding_names_are_refused(self):
        app = fake_app()
        for host in ("evil.example", "mydns.evil.example", "", "attacker.ts.net"):
            self.assertFalse(App.host_allowed(app, host), host)


if __name__ == "__main__":
    unittest.main()
