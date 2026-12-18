# mydns

A DNS filter for your tailnet. Every device sends its lookups to mydns, mydns drops the ads, trackers and junk
using the lists you pick from a catalog of nearly 90 (uBlock Origin, AdGuard,
EasyList, HaGeZi, OISD and more), and passes everything else to the DNS
provider you choose.

you add one nameserver in the
Tailscale admin console and you're done. The difference is that the filtering,
the logs and the dashboard all live on your own machine.

What you get:

- **Profiles** with their own blocklists, security switches, parental controls,
  denylist, allowlist, rewrites and upstream provider. Devices land in a profile
  by hand, by Tailscale tag (`tag:kids`) or by who owns them.
- **Security**: threat feeds, newly registered domains, DGA domains, DNS rebinding
  protection, crypto miners, risky TLDs, punycode look-alikes and more.
- **Privacy**: uBlock Origin, AdGuard and EasyList lists turned into DNS rules,
  native tracking lists for Apple, Samsung, Windows, Xiaomi, Alexa, Roku and
  others, and disguised (CNAME) tracker blocking.
- **Parental control**: 140+ apps and sites you can block one by one, content
  categories, recreation time, SafeSearch, YouTube Restricted Mode and blocking
  of VPN/DoH bypasses.
- **Logs and analytics** per profile and per device: blocked and resolved
  domains, what blocked them, Big Tech share, DNSSEC, query types and more.
- **Any upstream**: Quad9, AdGuard DNS, Cloudflare, Google, OpenDNS,
  CleanBrowsing, DNS4EU, Control D, your NextDNS profile, or your own DoH, DoT,
  DoQ or plain servers.

## Two ways to run it

- **On a box of yours, with Docker.** That's what the rest of this page covers.
  AdGuard Home does the DNS work, and everything stays in your house.
- **On Cloudflare Workers, with no server.** Same dashboard, same profiles and
  lists, with settings and logs in your Cloudflare account. Devices reach it
  over DNS-over-HTTPS, or the whole tailnet goes through a small relay. Needs
  the $5/month Workers plan. See [serverless/README.md](serverless/README.md).

A settings export from either one imports into the other.

## How it fits together

```
 phone, laptop, TV ...           your box (docker compose)
 ┌──────────────┐  tailnet   ┌──────────────────────────────────────────┐
 │ Tailscale    │ ─────────► │ tailscale  ── 100.x address, real client │
 │ DNS: 100.x   │  port 53   │   │           IPs (kernel networking)    │
 └──────────────┘            │   ├─ engine   AdGuard Home, does the DNS  │
                             │   └─ console  dashboard on :8080, drives  │
                             │               the engine, builds lists   │
                             └──────────────────────────┬───────────────┘
                                                        │ what's allowed
                                                        ▼
                                          Quad9 / AdGuard DNS / your pick
```

All three containers share the network stack that the Tailscale container
creates, so DNS and the dashboard sit on the tailnet address of `mydns` and
nothing is published on the host. The engine is [AdGuard Home], run headless:
mydns sets it up on first start and keeps its web API on `127.0.0.1`, so you
never use its own interface.

[AdGuard Home]: https://github.com/AdguardTeam/AdGuardHome

## Setup

You need a Linux machine with Docker and the Compose plugin, `/dev/net/tun`
(any normal Linux box or VM has it), and a Tailscale account. A Raspberry Pi 4
is plenty.

1. Get the code and write the `.env` file:

   ```sh
   git clone https://github.com/s-rakim/dns.git mydns
   cd mydns
   python3 scripts/setup.py
   ```

   It makes up an engine password and asks for a Tailscale auth key and your
   time zone. Make the key at
   [Settings → Keys](https://login.tailscale.com/admin/settings/keys) in the
   admin console. A reusable key isn't needed. You can also skip it and sign in
   with the link that `docker compose logs tailscale` prints.

2. Start it:

   ```sh
   docker compose up -d
   ```

   In the Tailscale admin console, open the new `mydns` machine and turn off key
   expiry, so it doesn't drop off the tailnet in six months.

3. Open the dashboard from any device on your tailnet:
   `http://mydns:8080` with MagicDNS, or `http://100.x.y.z:8080` using the
   address the admin console shows for `mydns`.

4. Point the tailnet at it. The Setup page walks you through this with the right
   address filled in:
   - Admin console → **DNS** → **Nameservers** → **Add nameserver** → **Custom**,
     and enter the `100.x.y.z` address of mydns.
   - Turn on **Override DNS servers**.
   - Remove any other global nameserver. Tailscale sends lookups to all of them,
     so a second one would let blocked names through.
   - If you use exit nodes, open the nameserver's menu and turn on **Use with
     exit node**.

5. Reload the Setup page. It runs a test lookup from your browser and tells you
   whether that device is going through mydns.

Lookups first go to your devices' Tailscale client, then over WireGuard to
mydns, so they're encrypted on the way even though mydns itself speaks plain
DNS.

## Profiles and devices

Every device starts in the default profile. To give a device different rules,
make another profile and assign devices to it. A device's profile is decided in
this order:

1. Picked by hand on the **Devices** page.
2. A Tailscale tag listed on the profile's Setup page (for example `tag:kids`).
3. The device's owner, also on the Setup page.
4. Otherwise the default profile.

Because mydns sees each device's real tailnet address, nothing has to be
installed or configured on the devices themselves.

## Lists

Pick lists on the Privacy and Security pages, or paste any list URL with **Add
by URL**. mydns downloads them itself, refreshes them every 24 hours (change it
on the Server page) and converts them for the engine. Hosts files, plain domain
lists, AdGuard DNS lists and browser (adblock) lists all work.

One thing to know about browser lists like uBlock Origin's and EasyList: DNS can
only say yes or no to a whole domain. It can't hide page elements or block a
single script on a site you visit. So mydns keeps the rules that block whole
domains (`||ads.example^`, including third-party-only ones) and drops the rest.
The rule count next to each list tells you how many made it through. For
cosmetic filtering, keep uBlock Origin in your browser as well; the two work
fine together.

To force a refresh:

```sh
docker compose exec console python -m mydns refresh            # on the Docker host
python3 scripts/update_lists.py --url http://mydns:8080       # from any tailnet device
```

Both print each list with its rule count or the problem it ran into, and exit
with 1 if a list failed, so they're cron-friendly.

## Who can open the dashboard

There's no login screen by default. Instead mydns only answers:

- addresses on your tailnet (`100.64.0.0/10` and `fd7a:115c:a1e0::/48`) and the
  machine itself,
- requests whose `Host` is an IP address, `localhost`, the machine's tailnet name
  or its `*.ts.net` name, which stops DNS rebinding tricks from other websites,
- and for changes, requests carrying the header the dashboard sends, so another
  page in your browser can't submit forms to it.

If other people share your tailnet and you don't want them changing settings,
set `MYDNS_ADMIN_PASSWORD` in `.env` and restart. The dashboard then asks for
that password. You can also narrow access with Tailscale ACLs, for example by
only allowing your own devices to reach `mydns:8080` while everyone can reach
port 53.

Other knobs in `.env.example`: `MYDNS_TRUSTED_NETWORKS` to let a LAN subnet open
the dashboard, and `MYDNS_HOSTNAMES` if you put it behind a reverse proxy with
its own name.

## Devices that can't run Tailscale

TVs, consoles and printers can use mydns over your home network too. Run it
with the LAN override, which publishes port 53 and the dashboard on the host:

```sh
docker compose -f docker-compose.yml -f docker-compose.lan.yml up -d
```

Set `MYDNS_LAN_IP` in `.env` to the machine's LAN address so port 53 doesn't
clash with a local resolver like systemd-resolved, then point your router's DHCP
DNS setting at that address. Add those devices by IP on the Devices page to give
them names and profiles.

## Checking it from the command line

`scripts/check.py` sends real DNS queries and tells you what came back:

```sh
python3 scripts/check.py 100.x.y.z
python3 scripts/check.py 100.x.y.z --block doubleclick.net --allow example.com
```

## Backups and upgrades

Everything lives in `./data`: `data/console` has your profiles and analytics,
`data/engine` the engine's config and logs, `data/tailscale` the machine's
identity. Copy that folder to back it all up. The Server page can also export
and import your setup as one JSON file.

To upgrade:

```sh
git pull
docker compose pull
docker compose up -d --build
```

## Good to know

- **Safe Browsing lookups** (Security page) check new domains against AdGuard's
  hash-prefix service, so the machine needs to reach the internet for them.
  Only a short hash prefix of each domain leaves your server.
- **Browsers with their own secure DNS** (Chrome's or Firefox's DNS-over-HTTPS
  setting) skip the system resolver, and with it mydns. The Setup page check
  will show this. Turn that setting off, or block bypass methods in Parental
  control.
- **Exit nodes**: without **Use with exit node** on the nameserver, devices
  using an exit node resolve through the exit node instead.
- **Blocked names** get `0.0.0.0` and `::` by default. You can switch to
  NXDOMAIN or REFUSED on the Server page.

A few NextDNS features need things a home server doesn't have, like
crowd-sourced threat detection or a block page with a trusted certificate. The
Server page lists them, and [docs/feature-map.md](docs/feature-map.md) maps
every NextDNS feature to what mydns does instead.

## Troubleshooting

| What you see | What to try |
| --- | --- |
| Setup page says the device isn't using mydns | Check that mydns is the only global nameserver and **Override DNS servers** is on. Turn Tailscale off and on again on the device. Check the browser's secure DNS setting. |
| Dashboard says Tailscale is waiting to sign in | Add `TS_AUTHKEY` to `.env` and `docker compose up -d`, or open the link in `docker compose logs tailscale`. |
| A list shows a problem | The message says why (404, no DNS rules in it, network error). Lists that fail keep their last good copy. |
| Lookups are slow | Try another upstream with **Test** on the Settings page. Turn off Safe Browsing if the machine can't reach the internet directly. |
| Something blocked that shouldn't be | Find it on the Logs page, open the entry and press **Allow**. The entry shows which list or rule blocked it. |

Logs from the dashboard side: `docker compose logs console`.

## Development

The console is plain Python (standard library only) and a no-build vanilla JS
dashboard.

```sh
python3 -m unittest discover -s tests -t .
```

To run the console outside Docker against an AdGuard Home you started yourself,
set at least `MYDNS_ENGINE_PASSWORD`, `MYDNS_ENGINE_URL`,
`MYDNS_ENGINE_SETUP_URL`, `MYDNS_DATA`, `MYDNS_LISTS_DIR` and
`MYDNS_TS_SOCKET`, then run `python3 -m mydns` from `console/`.
`console/mydns/config.py` lists every setting with its default.

List and provider definitions live in `console/catalog/*.json`. Adding a list or
an upstream provider is an edit there, no code needed.
