# mydns on Cloudflare Workers

This is mydns without a server to babysit. The filtering, the profiles, the
dashboard, the logs and the analytics all run as one Cloudflare Worker, with
settings and logs in D1 and the compiled blocklists in R2. Nothing in your
house has to stay on for filtering to work, unless you want your whole tailnet
to use it with zero per-device setup. More on that below, because it's the one
part that doesn't come for free.

It's the same mydns: the dashboard is the exact same files as the Docker
version (`console/static`), the catalog of lists and providers is the same
(`console/catalog`), and a settings export from one imports into the other.

## Why Cloudflare Workers

DNS is on the path of every page load, so whatever answers it has to be fast
and close. Workers run in the Cloudflare location nearest to each request, start
in a few milliseconds, and come with everything mydns needs next to them: a
SQL database (D1) for settings and logs, object storage (R2) for the lists,
cron triggers for list updates, and outbound TCP and TLS sockets, so DoT and
plain-DNS upstreams work as well as DoH.

The other options each miss a piece. Vercel and Netlify functions run in a
region you pick rather than next to whoever is asking, and the database comes
from a separate provider. Lambda needs API Gateway in front and has the same
region problem. Deno Deploy is the closest, but Workers have the database,
the object storage and raw TCP sockets built in, which keeps this to one
account and one deploy.

## What it costs

You need the Workers Paid plan, which is $5 a month. The free plan stops every
request after 10 ms of CPU time, and downloading and compiling a big list takes
a few seconds.

What's included in the $5 covers a household easily:

| | A busy home (about 40k lookups a day) | Included each month |
| --- | --- | --- |
| Worker requests | about 1.2 million a month | 10 million |
| D1 rows written (one per logged lookup) | about 1.2 million | 50 million |
| D1 storage (90 days of logs) | a few hundred MB | 5 GB |
| R2 storage (compiled lists) | 20 to 100 MB | 10 GB |

Turning off logs for a profile (Settings page) stops the D1 writes for it.

## What's different from the Docker version

| | Docker | Workers |
| --- | --- | --- |
| Filtering engine | AdGuard Home | mydns's own resolver in the Worker |
| How devices reach it | Plain DNS on the tailnet address | DNS-over-HTTPS, or plain DNS through the relay |
| Device identity | Tailnet address | Tailnet address (relay) or the device name in its DoH link |
| Profiles by tag and owner | Yes | Yes, through the relay |
| Dashboard access | Your tailnet, no password by default | The internet, always behind a password |
| Upstreams | DoH, DoT, DoQ, DNSCrypt, plain | DoH, DoT, plain over TCP. DoQ and DNSCrypt are skipped |
| Logs kept | Up to a year | Up to 90 days |
| Blocklist rules | Everything AdGuard Home understands | Whole-domain rules, `$important`, wildcards and regexes. Rules with `$dnstype`, `$dnsrewrite`, `$client` and similar are skipped |

Safe Browsing, the adult-site lookup, SafeSearch, YouTube Restricted Mode,
recreation time, CNAME (disguised tracker) checks, rebinding protection,
rewrites and the allow and deny lists all work the way they do in Docker.

## Setting it up

You need a Cloudflare account on the Workers Paid plan and Node.js 18 or newer.

```sh
git clone https://github.com/s-rakim/dns.git mydns
cd mydns/serverless
npm install
npx wrangler login
npm run setup
```

`npm run setup` creates the D1 database and the R2 bucket, writes the database
id into `wrangler.toml`, creates the tables, deploys, and sets three secrets: a
dashboard password, a relay key and a cookie-signing key. It prints the
dashboard address, the password and the relay key at the end. Run it again any
time; it skips what already exists. To pick your own password, run it as
`MYDNS_ADMIN_PASSWORD=... npm run setup`.

The first lists download within ten minutes (the cron runs every ten). The
status line in the dashboard says "Downloading lists…" until they're in.

<details>
<summary>The same thing by hand</summary>

```sh
npx wrangler d1 create mydns              # put the id it prints into wrangler.toml
npx wrangler r2 bucket create mydns-lists
npm run db:init
npm run deploy
npx wrangler secret put MYDNS_ADMIN_PASSWORD
npx wrangler secret put MYDNS_RELAY_KEY   # any long random string
npx wrangler secret put MYDNS_SECRET      # optional, another long random string
```

Set `MYDNS_TIMEZONE` in `wrangler.toml` to your time zone (for example
`America/Chicago`) so analytics days and recreation time line up with yours.

</details>

To update later: `git pull`, then `npm run deploy` in this folder. If a release
changes `schema.sql`, run `npm run db:init` too; it only adds what's missing.

A custom domain is worth adding if you have a domain on Cloudflare (the
Worker's **Settings → Domains & Routes**). Cloudflare documents its edge cache,
which mydns uses to keep list shards close, as working on custom domains. On
`workers.dev` mydns still works, it just reads list shards from R2 a bit more
often.

## Connecting devices, and the honest bit about Tailscale

The Docker version is a DNS server on your tailnet: you give Tailscale its
100.x address and every device is covered. A Worker can't be that, for two
reasons that have nothing to do with mydns:

- **Tailscale only takes IP addresses for custom nameservers.** The only
  DNS-over-HTTPS addresses it accepts are the providers it knows by name, like
  NextDNS and Control D. You can't paste a DoH link into the admin console.
- **Workers only answer HTTPS.** No plain DNS on port 53, no DNS-over-TLS on
  853, so no IP address to give Tailscale, and nothing for Android's Private DNS
  setting to use either.

So there are two ways in, and you can mix them.

### 1. The whole tailnet, through the relay

The relay is a small program (`relay/mydns-relay.py`, a few hundred lines of
standard-library Python) that runs on any machine that's already on your
tailnet and stays on: a Raspberry Pi, a NAS, a cheap VM, the box that used to
run the Docker stack. It listens on that machine's tailnet address on port 53,
forwards each lookup to the Worker over HTTPS along with the tailnet address of
the device that asked, and once a minute sends the Worker your device list
from tailscaled. It stores nothing. Every setting stays in the Worker.

With it you get exactly the Docker experience: one nameserver in the admin
console, devices named after their Tailscale names, and profiles picked by
hand, by tag or by owner.

This isn't serverless, and I'd rather say so than pretend. Something on your
tailnet has to answer port 53, and a Worker can't. What the relay changes is
that the always-on part is stateless and tiny, so it can live on hardware you
already have, and you can run two of them for redundancy (Tailscale asks every
global nameserver at once, and both relays send to the same Worker).

**With Docker**, on a Linux machine with `/dev/net/tun`:

```sh
cp relay/.env.example relay/.env     # fill in MYDNS_URL, MYDNS_RELAY_KEY, TS_AUTHKEY
docker compose -f relay/docker-compose.yml up -d
```

This brings its own Tailscale node called `mydns-relay`. Turn off key expiry
for it in the admin console.

**Without Docker**, on a machine that already runs Tailscale:

```sh
sudo tailscale set --accept-dns=false     # the relay must not resolve through itself
MYDNS_URL=https://mydns.you.workers.dev MYDNS_RELAY_KEY=... sudo -E python3 relay/mydns-relay.py
```

`relay/mydns-relay.service` is a systemd unit for running it permanently; the
comments at the top say how to install it. Any Python from 3.9 up works, on
Linux, macOS or Windows (it reads the tailnet from the `tailscale` command when
it can't find tailscaled's socket).

Then, in the Tailscale admin console, under
[DNS](https://login.tailscale.com/admin/dns):

1. **Add nameserver → Custom**, and enter the relay machine's 100.x address.
   The Setup page in the dashboard shows it once the relay checks in.
2. Turn on **Override DNS servers**.
3. Remove any other global nameserver, or blocked names will leak through it.
4. If you use exit nodes, turn on **Use with exit node** for the nameserver.

If the relay goes down, devices on the tailnet lose DNS until it's back,
exactly like the Docker version. Two relays on two machines avoid that.

The relay can also answer your home network for TVs and consoles that can't run
Tailscale: add `--listen 192.168.1.20` (or `MYDNS_LISTEN`) with the machine's
LAN address, point your router's DHCP DNS at it, and add those devices by IP on
the Devices page.

### 2. One device at a time, with a DoH link

Every profile has its own DNS-over-HTTPS link, shown on its Setup page:

```
https://mydns.you.workers.dev/dns-query/<link-id>
https://mydns.you.workers.dev/dns-query/<link-id>/Maya--iPad
```

The part after the link id is an optional device name (`--` becomes a space).
With a name, the device gets its own row in logs, analytics and on the Devices
page. No relay needed.

- **iPhone, iPad, Mac**: the Setup page downloads a configuration profile
  with the link in it. Install it under Settings → General → VPN & Device
  Management (System Settings → Privacy & Security → Profiles on a Mac).
- **Chrome, Edge, Brave, Firefox**: paste the link into the browser's secure
  DNS setting. This covers the browser only.
- **Android**: Private DNS needs DNS-over-TLS, which a Worker can't offer. Use
  the relay over Tailscale, or Chrome's secure DNS for the browser.
- **Windows and Linux**: Windows 11's DoH setting ties the link to a server IP
  address, which doesn't fit a Worker well, and most Linux resolvers don't do
  DoH at all. Use the relay, or the browser setting.

The link id is effectively a password for that profile: anyone with it gets
answers from your Worker (on your bill). If one leaks, press **New link** on the
Setup page and update your devices.

A device that runs Tailscale with **Override DNS servers** on uses whatever
Tailscale says, so pick one path per device: the relay, or its own link.

## The dashboard

Open the Worker's address and log in with the password. It's the same
dashboard as the Docker version, with a different Setup page (the relay and the
DoH links) and a few labels changed. Because it's on the open internet there's
always a password; change it with `npx wrangler secret put MYDNS_ADMIN_PASSWORD`,
which also logs everyone out. If you want a second lock, put
[Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/applications/configure-apps/self-hosted-apps/)
in front of `/api/*` and `/` (leave `/dns-query/*` and `/relay/*` outside it).

## Moving from the Docker version

On the old dashboard, **Server → Back up your setup → Export**. On the new one,
**Server → Import**. Profiles, lists, rewrites, devices you added by IP and
profile assignments by tag, owner or device all carry over, because the relay
reports the same Tailscale device ids the Docker console used. Logs and
analytics history stay behind.

## How it works

- `src/index.js` routes requests: DoH, the relay endpoints, the API, and the
  dashboard's static files.
- `src/filter.js` decides each query: setup check, allowlist, rewrites,
  denylist, blocked TLDs, security switches, parental control services and
  categories, SafeSearch, blocklists, then the upstream, then the post-answer
  checks (Safe Browsing and adult lookups run in parallel with the upstream,
  CNAME targets get the same checks, rebinding protection looks at the
  addresses).
- `src/lists.js` downloads lists on the cron, keeps only rules that work at the
  DNS level, and stores each list in R2 split into shards by the hash of a
  name's last two labels. A lookup reads one shard per list, which then stays
  in the Worker's memory and Cloudflare's edge cache.
- `src/analytics.js` writes a row per logged query to D1 and folds finished
  hours into the same rollup tables the Docker console uses.
- `src/api.js` is a port of `console/mydns/server.py`, same routes and shapes.

## Developing

```sh
cp .dev.vars.example .dev.vars
npm run db:init:local
npm run dev            # http://localhost:8787, with local D1 and R2
npm test
```

`curl "http://localhost:8787/__scheduled?cron=*/10+*+*+*+*"` runs the cron by
hand when `npm run dev` is started with `-- --test-scheduled`.
