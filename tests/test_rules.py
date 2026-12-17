import unittest

from tests import helpers  # noqa: F401  (puts console/ on the path)
from mydns import rules as R


class NormalizeDomain(unittest.TestCase):
    def test_cleans_up_what_people_paste(self):
        self.assertEqual(R.normalize_domain("  HTTPS://Ads.Example.COM/path?q=1 "), "ads.example.com")
        self.assertEqual(R.normalize_domain("*.tracker.example."), "tracker.example")
        self.assertEqual(R.normalize_domain("example.com:443"), "example.com")

    def test_international_names_become_punycode(self):
        self.assertEqual(R.normalize_domain("bücher.example"), "xn--bcher-kva.example")

    def test_rejects_junk(self):
        for junk in ("", "bad thing", "exa mple.com", "*", "...", "a$b.com"):
            self.assertIsNone(R.normalize_domain(junk), junk)


class ClientScoping(unittest.TestCase):
    def test_ipv6_is_quoted_and_sorted(self):
        self.assertEqual(R.client_modifier(include=["100.64.0.2", "fd7a:115c:a1e0::2"]),
                         "client=100.64.0.2|'fd7a:115c:a1e0::2'")

    def test_exclusions_are_negated(self):
        self.assertEqual(R.client_modifier(exclude=["100.64.0.3"]), "client=~100.64.0.3")

    def test_scope_for_everyone(self):
        profiles = {"aaaaaa": ["100.64.0.1"], "bbbbbb": ["100.64.0.2"]}
        self.assertEqual(R.scope({"aaaaaa", "bbbbbb"}, profiles, "aaaaaa"), "")

    def test_default_profile_means_everyone_but_the_others(self):
        profiles = {"aaaaaa": ["100.64.0.1"], "bbbbbb": ["100.64.0.2", "100.64.0.3"]}
        self.assertEqual(R.scope({"aaaaaa"}, profiles, "aaaaaa"), "client=~100.64.0.2|~100.64.0.3")

    def test_other_profiles_list_their_devices(self):
        profiles = {"aaaaaa": ["100.64.0.1"], "bbbbbb": ["100.64.0.2"]}
        self.assertEqual(R.scope({"bbbbbb"}, profiles, "aaaaaa"), "client=100.64.0.2")

    def test_profile_without_devices_gets_nothing(self):
        profiles = {"aaaaaa": ["100.64.0.1"], "bbbbbb": []}
        self.assertIsNone(R.scope({"bbbbbb"}, profiles, "aaaaaa"))
        self.assertIsNone(R.scope(set(), profiles, "aaaaaa"))


class Modifiers(unittest.TestCase):
    def test_split_handles_regex_rules(self):
        self.assertEqual(R.split_modifiers("/^ad[0-9]+\\./$important"), ("/^ad[0-9]+\\./", ["important"]))
        self.assertEqual(R.split_modifiers("||example.com^$client=1.2.3.4,important"),
                         ("||example.com^", ["client=1.2.3.4", "important"]))

    def test_with_modifiers_adds_client_and_important(self):
        self.assertEqual(R.with_modifiers("||example.com^", "client=100.64.0.2", important=True),
                         "||example.com^$important,client=100.64.0.2")
        self.assertIsNone(R.with_modifiers("||example.com^", None))

    def test_rules_already_scoped_by_their_author_are_skipped(self):
        self.assertIsNone(R.with_modifiers("||example.com^$client=10.0.0.1", "client=100.64.0.2"))


class ParseLine(unittest.TestCase):
    def test_hosts_files(self):
        self.assertEqual(R.parse_line("0.0.0.0 ads.example.com tracker.example.net # note", "hosts"),
                         ["||ads.example.com^", "||tracker.example.net^"])
        self.assertEqual(R.parse_line("127.0.0.1 localhost", "hosts"), [])

    def test_adblock_domain_rules_survive(self):
        self.assertEqual(R.parse_line("||Ads.Example.com^", "adblock"), ["||ads.example.com^"])
        self.assertEqual(R.parse_line("@@||good.example.com^", "adblock"), ["@@||good.example.com^"])
        # third-party-only and whole-page rules still mean "block this domain" at DNS level
        for line in ("||ads.example.com^$third-party", "||ads.example.com^$3p", "||ads.example.com^$doc,reason=scam"):
            self.assertEqual(R.parse_line(line, "adblock"), ["||ads.example.com^"], line)

    def test_browser_only_rules_are_dropped(self):
        for line in ("example.com##.banner", "##.ad", "||example.com/ads.js", "/banner/*/img",
                     "||example.com^$script", "||cdn.example^$domain=site.example", "! comment", "[Adblock Plus 2.0]", "example.com#@#.ad"):
            self.assertEqual(R.parse_line(line, "adblock"), [], line)

    def test_plain_domain_lists(self):
        self.assertEqual(R.parse_line("Tracker.Example.org", "dns"), ["||tracker.example.org^"])

    def test_dns_lists_keep_dns_modifiers_and_regex(self):
        self.assertEqual(R.parse_line("||example.org^$dnstype=AAAA", "dns"), ["||example.org^$dnstype=AAAA"])
        self.assertEqual(R.parse_line("/^ads?[0-9]*\\./", "dns"), ["/^ads?[0-9]*\\./"])

    def test_compile_list_scopes_and_dedupes(self):
        lines = ["||a.example^", "||a.example^", "b.example", "example.com##.x"]
        self.assertEqual(list(R.compile_list(lines, "adblock", "block", "client=100.64.0.2")),
                         ["||a.example^$client=100.64.0.2", "||b.example^$client=100.64.0.2"])

    def test_allow_lists_become_exceptions(self):
        self.assertEqual(list(R.compile_list(["||ok.example^"], "adblock", "allow", "")), ["@@||ok.example^"])


class ProfileRules(unittest.TestCase):
    def test_denylist_and_allowlist_are_important(self):
        self.assertEqual(R.domain_rules(["Bad.example", "not a domain"], "client=100.64.0.2"),
                         ["||bad.example^$important,client=100.64.0.2"])
        self.assertEqual(R.domain_rules(["good.example"], "", allow=True), ["@@||good.example^$important"])
        self.assertEqual(R.domain_rules(["x.example"], None), [])

    def test_rewrites_cover_subdomains(self):
        rules = R.rewrite_rules([{"name": "nas.home", "content": "100.64.0.20", "type": "A"},
                                 {"name": "*.lab.home", "content": "nas.home", "type": "CNAME"}], "client=~100.64.0.3")
        self.assertEqual(rules, ["||nas.home^$dnsrewrite=NOERROR;A;100.64.0.20,client=~100.64.0.3",
                                 "||lab.home^$dnsrewrite=NOERROR;CNAME;nas.home,client=~100.64.0.3"])

    def test_rebinding_rules_spare_the_tailnet(self):
        rules = R.rebinding_rules("")
        self.assertTrue(any("192\\.168" in r for r in rules))
        self.assertTrue(any(r.startswith("@@") for r in rules), "tailnet answers need an exception")

    def test_punycode_rule(self):
        self.assertEqual(len(R.punycode_rules("")), 1)
        self.assertEqual(R.punycode_rules(None), [])


if __name__ == "__main__":
    unittest.main()
