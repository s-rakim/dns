# NextDNS features and their mydns counterparts

This maps the NextDNS dashboard, page by page, to what mydns does. "Same" means
it behaves the way you'd expect from NextDNS. "Different" means mydns gets you
there another way. "Not in mydns" lists what a self-hosted box can't do, and
why. The same list is on the Server page of the dashboard.

The Cloudflare Workers build ([serverless/README.md](../serverless/README.md))
matches this map with a few changes: devices connect over DNS-over-HTTPS (each
profile gets its own link, like NextDNS endpoints) or through the tailnet relay,
DNS-over-TLS endpoints and DoQ/DNSCrypt upstreams aren't possible from a Worker,
and logs are kept for up to 90 days.

## Setup

| NextDNS | mydns | How |
| --- | --- | --- |
| Endpoints (DoH, DoT, IPv6, linked IP) | Different | Devices reach mydns through Tailscale. You add its 100.x address as the tailnet's nameserver; WireGuard encrypts the trip. |
| Setup guides per platform | Different | One guide for the tailnet admin console, shown on the Setup page with your address filled in. |
| "This device is using NextDNS" check | Same | The Setup page makes a test lookup from your browser and looks for it in the logs. |
| Device identification | Same | Every device is known by its tailnet address, named after its Tailscale name. You can rename devices. |
| Several configurations | Same | Profiles. Devices join one by hand, by Tailscale tag or by owner. |

## Security

| NextDNS | mydns | How |
| --- | --- | --- |
| Threat Intelligence Feeds | Same | URLhaus, the phishing filter, uBlock Origin's badware list and HaGeZi's threat feeds. |
| Google Safe Browsing | Different | AdGuard's Safe Browsing service, queried by hash prefix. Needs internet access from the box. |
| Cryptojacking protection | Same | NoCoin list. |
| DNS rebinding protection | Same | Answers pointing a public name at a private address are dropped. Tailnet addresses are left alone. |
| IDN homograph protection | Same | Blocks punycode (`xn--`) domains, with your allowlist as the way out. |
| Newly registered domains | Same | Four NRD lists covering the last 30 days. |
| DGA protection | Same | HaGeZi's DGA list. |
| Dynamic DNS hostnames | Same | HaGeZi's DynDNS list. |
| Free hosting, tunneling endpoints, data drops, Web3 gateways | Same | Built-in domain sets. |
| Block TLDs | Same | Any TLD, with suggestions for the most abused ones, plus HaGeZi's abused-TLD list as a switch. |
| Scams and fake shops | Same | HaGeZi's Fake list. |
| Extra threat lists | Added | Any security list from the catalog on top of the switches. |
| AI-driven threat detection, newly active domains, untrusted certificates, residential hosting, DNS payload delivery, parked domains | Not in mydns | These need traffic from millions of users, crawlers or commercial databases. |

## Privacy

| NextDNS | mydns | How |
| --- | --- | --- |
| Blocklists | Same | 80+ lists: uBlock Origin, AdGuard, EasyList, HaGeZi, OISD, 1Hosts, Steven Black and regional lists. Any other list by URL. |
| Native tracking protection | Same | Apple, Samsung, Windows, Xiaomi, Alexa, LG, Huawei, Roku, TikTok, Vivo, OPPO and Realme. |
| Block disguised third-party trackers | Same | AdGuard's CNAME tracker list. |
| Allow affiliate and tracking links | Same | HaGeZi's referral allowlist. |
| Block rotating ad domains | Not in mydns | Relies on NextDNS's own ad-infrastructure detection. |

Browser lists only keep the rules that block whole domains. Cosmetic rules and
rules for single files can't work at the DNS level.

## Parental control

| NextDNS | mydns | How |
| --- | --- | --- |
| Websites, apps and games | Same | 140+ services from AdGuard's service catalog, with icons and search. |
| Categories | Same | Porn, gambling, dating, piracy, mixed-content platforms, online gaming, social media, remote access tools, video streaming, messaging, AI assistants. |
| Recreation time | Same | Per-day windows in your time zone. Services and categories marked for it are let through during those hours. |
| SafeSearch | Same | Google, Bing, DuckDuckGo, Ecosia, Yandex and Pixabay. |
| YouTube Restricted Mode | Same | |
| Block bypass methods | Same | VPNs, proxies, other DoH resolvers and iCloud Private Relay. |

## Denylist and allowlist

| NextDNS | mydns | How |
| --- | --- | --- |
| Denylist | Same | Blocks the domain and everything under it. Wins over lists. Paste many at once. |
| Allowlist | Same | Wins over everything, including the denylist. |
| Switch entries off without deleting them | Same | |

## Analytics

| NextDNS | mydns | How |
| --- | --- | --- |
| Queries and blocked queries over time | Same | 30 minutes to 3 months, with a table view. |
| Resolved, blocked and allowed domains | Same | With root-domain folding and the list that blocked each one. |
| Devices and client IPs | Same | |
| Big Tech share (GAFAM) | Same | Google, Amazon, Meta, Apple and Microsoft. |
| Encrypted DNS share | Different | Lookups that came over the tailnet count as encrypted, since WireGuard carries them. |
| DNSSEC | Same | |
| Query types and upstream | Same | |
| Traffic destination countries | Not in mydns | Needs a GeoIP database. |

## Logs

| NextDNS | mydns | How |
| --- | --- | --- |
| Live log with search | Same | |
| Blocked only, allowed only, per device | Same | |
| Raw DNS logs | Same | Without it, A/AAAA/HTTPS lookups for the same name are folded together. |
| Allow or block from a log entry | Same | |
| Download and clear | Same | CSV download. |

## Settings

| NextDNS | mydns | How |
| --- | --- | --- |
| Profile name, duplicate, delete | Same | |
| Logs on/off, log client IPs, retention | Same | Retention and client IPs apply to the whole server. |
| Log storage location, sharing with other accounts | Different | Logs stay on your machine. Access follows your tailnet (or a password if you set one). |
| Block page | Not in mydns | A page for blocked HTTPS sites needs a certificate the browser trusts. Blocked names get 0.0.0.0 instead. |
| Anonymized EDNS Client Subnet | Not in mydns | Not needed: upstreams already see your own server's location. |
| Cache boost | Same | On the Server page. |
| CNAME flattening, Web3 resolution | Not in mydns | The engine doesn't do either. |
| Bypass age verification | Not in mydns | Depends on rewrites NextDNS maintains per site. |
| Rewrites | Same | Names and their subdomains, to an IPv4, IPv6 or another host name. |
| Upstream provider | Added | NextDNS always resolves itself. mydns lets you pick Quad9, AdGuard DNS, Cloudflare, Google, OpenDNS, CleanBrowsing, DNS4EU, Control D, a NextDNS profile or your own servers, per profile. |
| CSAM blocking | Not in mydns | The Project Arachnid feed only goes to vetted DNS operators. |

## Things mydns adds

- Upstream choice per profile, including NextDNS itself as the upstream.
- A Server page with resolver settings, list refresh, backups and restore.
- Devices on the home network can use it too (`docker-compose.lan.yml`).
- Everything runs on hardware you control; no account, no query limits.
