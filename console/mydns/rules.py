"""Turning filter lists and profile settings into engine rules.

The engine reads adblock-style DNS rules. Two things happen here:

1. Lists are cleaned up. Browser lists (uBlock Origin, EasyList and friends)
   are mostly cosmetic rules and URL rules that mean nothing at the DNS level,
   so only rules that block or allow a whole domain are kept. A rule like
   ||facebook.com^$third-party is dropped on purpose: blocking it at DNS would
   take Facebook down everywhere, which is not what the list author meant.

2. Rules are scoped to profiles with the engine's $client modifier, using the
   tailnet addresses of the devices in each profile. That is how one engine
   serves several profiles at once.
"""

from __future__ import annotations

import ipaddress
import re
from typing import Iterable, Iterator

# Modifiers that still describe "the whole domain" at the DNS level.
# Modifiers that still make sense when a rule blocks the whole domain. Same set
# AdGuard drops when it turns browser lists into DNS lists, plus uBlock's
# informational "reason".
WHOLE_DOMAIN_MODIFIERS = {"important", "all", "document", "doc", "1p", "first-party", "3p", "third-party",
                          "popup", "network", "reason"}
KEEP_MODIFIERS = {"important"}
# Lists written for DNS blockers may also use the engine's own DNS modifiers.
DNS_LIST_MODIFIERS = {"important", "dnstype", "dnsrewrite", "denyallow", "badfilter", "client", "ctag"}

HOSTS_IPS = {"0.0.0.0", "127.0.0.1", "::", "::1", "0", "255.255.255.255", "fe80::1%lo0", "ff02::1", "ff02::2"}
HOSTS_SKIP_NAMES = {
    "localhost", "localhost.localdomain", "local", "broadcasthost", "ip6-localhost",
    "ip6-loopback", "ip6-localnet", "ip6-mcastprefix", "ip6-allnodes", "ip6-allrouters",
    "ip6-allhosts", "0.0.0.0",
}
PATTERN_RE = re.compile(r"^[a-z0-9*_.-]+$")
DOMAIN_RE = re.compile(r"^(?=.{1,253}$)(?!-)([a-z0-9_-]{1,63}\.)*[a-z0-9_-]{1,63}$")
COSMETIC_MARKERS = ("##", "#@#", "#?#", "#$#", "#%#", "#@$#", "#@?#", "$$", "$@$")

# Answers in these ranges are treated as "local" for rebinding protection.
# 100.64.0.0/10 (the tailnet range) is deliberately left out.
REBINDING_RULES = [
    r"/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/",
    r"/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/",
    r"/^169\.254\.\d{1,3}\.\d{1,3}$/",
    r"/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/",
    r"/^192\.168\.\d{1,3}\.\d{1,3}$/",
    r"/^f[cd][0-9a-f]{2}:/",
    r"/^fe[89ab][0-9a-f]:/",
    r"/^::1$/",
]
# Tailscale's IPv6 range sits inside fc00::/7, so it gets an exception.
REBINDING_EXCEPTIONS = [r"/^fd7a:115c:a1e0:/"]
PUNYCODE_RULE = r"/(^|\.)xn--/"


def normalize_domain(value: str) -> str | None:
    """Lowercase, strip wildcards and dots, punycode-encode. None if not a domain."""
    value = (value or "").strip().lower()
    for prefix in ("https://", "http://"):
        if value.startswith(prefix):
            value = value[len(prefix):]
    value = value.split("/", 1)[0].split(":", 1)[0] if not _is_ipv6(value) else value
    value = value.lstrip("*").strip(".")
    if not value:
        return None
    try:
        value = value.encode("idna").decode("ascii")
    except UnicodeError:
        if not all(ord(c) < 128 for c in value):
            return None
    return value if DOMAIN_RE.match(value) else None


def _is_ipv6(value: str) -> bool:
    try:
        return ipaddress.ip_address(value).version == 6
    except ValueError:
        return False


def client_value(ip: str) -> str:
    """How one address is written inside $client=."""
    return f"'{ip}'" if ":" in ip else ip


def client_modifier(include: Iterable[str] = (), exclude: Iterable[str] = ()) -> str:
    inc = sorted(set(include))
    exc = sorted(set(exclude))
    if inc:
        return "client=" + "|".join(client_value(ip) for ip in inc)
    if exc:
        return "client=" + "|".join("~" + client_value(ip) for ip in exc)
    return ""


def scope(enabled: set[str], profiles: dict[str, list[str]], default_id: str) -> str | None:
    """Work out the $client modifier for a rule that some profiles want.

    profiles maps profile id -> tailnet addresses of its devices. The default
    profile also covers every device nobody assigned, so it is expressed as
    "everyone except the devices of the profiles that don't want this".

    Returns "" for everyone, a modifier string, or None when no device at all
    should get the rule.
    """
    enabled = set(enabled) & set(profiles)
    if not enabled:
        return None
    if enabled == set(profiles):
        return ""
    if default_id in enabled:
        excluded = [ip for pid, ips in profiles.items() if pid not in enabled for ip in ips]
        return client_modifier(exclude=excluded)
    included = [ip for pid in enabled for ip in profiles.get(pid, [])]
    return client_modifier(include=included) if included else None


def split_modifiers(rule: str) -> tuple[str, list[str]]:
    """Split 'pattern$mod1,mod2' into its parts, regex rules included."""
    if rule.startswith("/") or rule.startswith("@@/"):
        start = 3 if rule.startswith("@@") else 1
        end = rule.rfind("/")
        if end > start:
            tail = rule[end + 1:]
            if tail.startswith("$"):
                return rule[:end + 1], [m for m in tail[1:].split(",") if m]
            if not tail:
                return rule, []
    if "$" in rule:
        pattern, _, mods = rule.partition("$")
        return pattern, [m for m in mods.split(",") if m]
    return rule, []


def with_modifiers(rule: str, client: str | None, important: bool = False) -> str | None:
    """Add $client (and optionally $important) to a rule. None means skip it."""
    if client is None:
        return None
    pattern, mods = split_modifiers(rule)
    names = {m.split("=", 1)[0].lstrip("~") for m in mods}
    if client and ({"client", "ctag"} & names):
        return None  # already scoped by the list author; can't safely merge
    if important and "important" not in names and "dnsrewrite" not in names:
        mods.append("important")
    if client:
        mods.append(client)
    return pattern + ("$" + ",".join(mods) if mods else "")


def _domain_rule(line: str, dns_list: bool) -> str | None:
    """Reduce one adblock-style line to a whole-domain rule, or None."""
    exception = line.startswith("@@")
    body = line[2:] if exception else line
    pattern, mods = split_modifiers(body)
    kept = []
    for mod in mods:
        name = mod.split("=", 1)[0].strip().lower()
        if dns_list and name in DNS_LIST_MODIFIERS:
            kept.append(mod.strip() if "=" in mod else name)
        elif name in KEEP_MODIFIERS:
            kept.append(name)
        elif name in WHOLE_DOMAIN_MODIFIERS:
            continue
        else:
            return None
    allow_regex = dns_list
    if pattern.startswith("/") and pattern.endswith("/") and len(pattern) > 2:
        if not allow_regex:
            return None
        core = pattern
    elif pattern.startswith("||"):
        core = pattern[2:]
        if core.endswith("^|"):
            core = core[:-1]
        if core.endswith("^"):
            core = core[:-1]
        elif core.endswith("."):
            core = core[:-1]
        if not core or not PATTERN_RE.match(core) or core.strip("*.") == "":
            return None
        core = "||" + core + "^"
    elif pattern.startswith("|") or "/" in pattern or "^" in pattern[:-1]:
        return None
    else:
        # bare "example.com" or "example.com^" style
        bare = pattern.rstrip("^")
        if not bare or not PATTERN_RE.match(bare) or "." not in bare.strip("*."):
            return None
        core = "||" + bare.lstrip("*.").lstrip(".") + "^"
    return ("@@" if exception else "") + core + ("$" + ",".join(kept) if kept else "")


def parse_line(line: str, fmt: str) -> list[str]:
    """Turn one raw list line into zero or more normalized rules."""
    line = line.strip()
    # "!" and "[" start adblock comments and headers; "#" starts hosts comments
    # and generic cosmetic rules. None of them block anything at DNS level.
    if not line or line[0] in "!#[":
        return []
    if any(marker in line for marker in COSMETIC_MARKERS):
        return []

    # hosts file: "0.0.0.0 ads.example.com other.example.com # comment"
    parts = line.split("#", 1)[0].split()
    if len(parts) >= 2 and parts[0] in HOSTS_IPS:
        out = []
        for name in parts[1:]:
            name = name.lower().strip(".")
            if name in HOSTS_SKIP_NAMES:
                continue
            domain = normalize_domain(name)
            if domain and "." in domain:
                out.append("||" + domain + "^")
        return out
    if len(parts) != 1:
        return []

    token = parts[0]
    pattern, mods = split_modifiers(token)
    if not (pattern.startswith("/") or pattern.startswith("@@/")):
        pattern = pattern.lower()  # hostnames are case-insensitive, modifier values are not
    if fmt == "dns" and not mods and DOMAIN_RE.match(pattern) and "." in pattern:
        return ["||" + pattern + "^"]
    rule = _domain_rule(pattern + ("$" + ",".join(mods) if mods else ""), dns_list=(fmt == "dns"))
    return [rule] if rule else []


def compile_list(lines: Iterable[str], fmt: str, kind: str, client: str) -> Iterator[str]:
    """Yield engine rules for one list, scoped with the given $client modifier.

    client "" means everyone. For allow lists every rule becomes an exception.
    """
    seen: set[str] = set()
    for raw in lines:
        for rule in parse_line(raw, fmt):
            if kind == "allow" and not rule.startswith("@@"):
                rule = "@@" + rule
            final = with_modifiers(rule, client)
            if final and final not in seen:
                seen.add(final)
                yield final


def domain_rules(domains: Iterable[str], client: str | None, allow: bool = False, important: bool = True) -> list[str]:
    if client is None:
        return []
    out = []
    for domain in domains:
        d = normalize_domain(domain)
        if not d:
            continue
        rule = ("@@" if allow else "") + "||" + d + "^"
        final = with_modifiers(rule, client, important=important)
        if final:
            out.append(final)
    return out


def rewrite_rules(rewrites: list[dict], client: str | None) -> list[str]:
    """NextDNS-style rewrites: the name and all its subdomains get the answer."""
    if client is None:
        return []
    out = []
    for rw in rewrites:
        name = rw["name"][2:] if rw["name"].startswith("*.") else rw["name"]
        content = rw["content"]
        if rw.get("type") == "CNAME":
            value = f"NOERROR;CNAME;{content}"
        elif rw.get("type") == "AAAA":
            value = f"NOERROR;AAAA;{content}"
        else:
            value = f"NOERROR;A;{content}"
        mods = [f"dnsrewrite={value}"]
        if client:
            mods.append(client)
        out.append(f"||{name}^$" + ",".join(mods))
    return out


def service_rules(rules: Iterable[str], client: str | None) -> list[str]:
    out = []
    for rule in rules:
        final = with_modifiers(rule.strip(), client, important=True)
        if final:
            out.append(final)
    return out


def rebinding_rules(client: str | None) -> list[str]:
    if client is None:
        return []
    out = [with_modifiers(r, client) for r in REBINDING_RULES]
    out += [with_modifiers("@@" + r, client) for r in REBINDING_EXCEPTIONS]
    return [r for r in out if r]


def punycode_rules(client: str | None) -> list[str]:
    rule = with_modifiers(PUNYCODE_RULE, client, important=False)
    return [rule] if rule else []
