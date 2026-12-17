import tempfile
import unittest
from pathlib import Path

from tests import helpers
from mydns import analytics as A


class Helpers(unittest.TestCase):
    def test_parse_ns_keeps_nanoseconds_and_zones(self):
        self.assertEqual(A.parse_ns("2026-01-02T03:04:05.123456789Z") % 1_000_000_000, 123456789)
        utc = A.parse_ns("2026-01-02T03:04:05Z")
        self.assertEqual(A.parse_ns("2026-01-01T21:04:05-06:00"), utc)
        self.assertEqual(A.parse_ns("not a time"), 0)

    def test_root_domain(self):
        self.assertEqual(A.root_domain("www.bbc.co.uk"), "bbc.co.uk")
        self.assertEqual(A.root_domain("a.b.example.com."), "example.com")
        self.assertEqual(A.root_domain("example.com"), "example.com")
        self.assertEqual(A.root_domain("4.3.2.1.in-addr.arpa"), "in-addr.arpa")

    def test_tailnet_addresses(self):
        self.assertTrue(A.is_tailnet("100.101.102.103"))
        self.assertTrue(A.is_tailnet("fd7a:115c:a1e0::1"))
        self.assertFalse(A.is_tailnet("192.168.1.5"))
        self.assertFalse(A.is_tailnet("nonsense"))

    def test_entry_status_and_transport(self):
        self.assertEqual(A.entry_status({"reason": "FilteredBlackList"}), "blocked")
        self.assertEqual(A.entry_status({"reason": "NotFilteredWhiteList"}), "allowed")
        self.assertEqual(A.entry_status({"reason": "NotFilteredNotFound"}), "ok")
        self.assertEqual(A.transport({"client_proto": "doh", "client": "1.2.3.4"}), "doh")
        self.assertEqual(A.transport({"client": "100.64.0.9"}), "tailnet")
        self.assertEqual(A.transport({"client": "192.168.1.9"}), "plain")


class CompanyMatching(unittest.TestCase):
    def test_suffix_match(self):
        companies = A.Companies(helpers.CATALOG / "companies.json")
        self.assertEqual(companies.owner("i.ytimg.com"), "google")
        self.assertEqual(companies.owner("graph.facebook.com"), "meta")
        self.assertEqual(companies.owner("example.org"), "other")

    def test_missing_file_is_harmless(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(A.Companies(Path(tmp) / "nope.json").owner("google.com"), "other")


if __name__ == "__main__":
    unittest.main()
