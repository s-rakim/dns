// The resolver: decide what to do with one query, answer it, and say why.

import * as C from './catalog.js';
import { buildQuery, buildResponse, parseResponse, servfail, withId, TYPES } from './dns.js';
import { expandServices, listsFor, matchLists } from './lists.js';
import { matchesDomainSet, rootDomain, suffixes, publicSuffix } from './rules.js';
import { serviceMatches } from './services.js';
import { cacheGet, cacheKey, cachePut, exchange, FALLBACK } from './upstream.js';
import SAFESEARCH from './safesearch.json' with { type: 'json' };

export const CHECK_DOMAIN = 'check.mydns.home.arpa';
const BLOCKED_TTL = 10;
const SAFE_SEARCH_ENGINES = ['bing', 'duckduckgo', 'ecosia', 'google', 'pixabay', 'yandex'];
const HASH_SERVER = 'https://family.adguard-dns.com/dns-query';
const SB_SUFFIX = 'sb.dns.adguard.com';
const PC_SUFFIX = 'pc.dns.adguard.com';

// --- small helpers -------------------------------------------------------------

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function inRecreation(profile, now = new Date()) {
  const rec = profile.parentalControl.recreation;
  if (!rec || !Object.keys(rec.times || {}).length) return false;
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: rec.timezone || 'UTC', weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  }
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const day = String(get('weekday')).toLowerCase();
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  const window = rec.times[day] || rec.times[DAY_NAMES[DAY_NAMES.indexOf(day)]];
  if (!window) return false;
  const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const start = toMin(window.start);
  const end = window.end === '00:00' ? 1440 : toMin(window.end);
  return minutes >= start && minutes < end;
}

function activeDomains(entries) {
  return new Set(entries.filter((e) => e.active).map((e) => e.id));
}

const PRIVATE_V4 = [[10, 8], [127, 8], [169 << 8 | 254, 16], [172 << 8 | 16, 12], [192 << 8 | 168, 16]];

export function isRebindingAddress(ip) {
  if (ip.includes('.') && !ip.includes(':')) {
    const [a, b] = ip.split('.').map(Number);
    const top16 = (a << 8) | b;
    return PRIVATE_V4.some(([net, bits]) => (bits === 8 ? a === net : bits === 16 ? top16 === net : (top16 >> 4) === (net >> 4)));
  }
  const v = ip.toLowerCase();
  if (v === '::1') return true;
  if (v.startsWith('fd7a:115c:a1e0:')) return false; // Tailscale's own range
  return /^f[cd][0-9a-f]{2}:/.test(v) || /^fe[89ab][0-9a-f]:/.test(v);
}

// --- hash-prefix lookups (AdGuard's Safe Browsing and adult-site services) ----

const hashMemo = new Map(); // `${suffix}|${hex}` -> blocked?

async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hashPrefixBlocked(name, suffix) {
  const labels = name.split('.');
  const host = labels.slice(-4).join('.');
  const pub = publicSuffix(name);
  const names = [];
  for (const s of suffixes(host)) {
    if (s === pub) break;
    names.push(s);
  }
  if (!names.length) return false;
  const hashes = await Promise.all(names.map(sha256Hex));
  const known = hashes.map((h) => hashMemo.get(`${suffix}|${h}`));
  if (known.some((k) => k === true)) return true;
  if (known.every((k) => k === false)) return false;
  const question = hashes.map((h) => h.slice(0, 4)).join('.') + '.' + suffix;
  const res = await fetch(HASH_SERVER, {
    method: 'POST',
    headers: { 'Content-Type': 'application/dns-message', Accept: 'application/dns-message' },
    body: buildQuery(question, 'TXT', { edns: false }),
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) throw new Error(`hash lookup HTTP ${res.status}`);
  const parsed = parseResponse(new Uint8Array(await res.arrayBuffer()));
  const received = new Set();
  for (const a of parsed.answers) {
    if (a.type !== 'TXT') continue;
    for (const part of a.parts || []) if (/^[0-9a-f]{64}$/i.test(part)) received.add(part.toLowerCase());
  }
  let blocked = false;
  for (const h of hashes) {
    const hit = received.has(h);
    hashMemo.set(`${suffix}|${h}`, hit);
    blocked ||= hit;
  }
  while (hashMemo.size > 20000) hashMemo.delete(hashMemo.keys().next().value);
  return blocked;
}

// --- the decision -----------------------------------------------------------------

function securityChecks(profile) {
  const out = [];
  for (const f of C.SECURITY) {
    if (!profile.security[f.id]) continue;
    if (f.domains) out.push({ kind: 'domains', set: new Set(C.BUILTIN_DOMAINS[f.domains] || []), label: f.name });
    if (f.rules === 'punycode') out.push({ kind: 'punycode', label: f.name });
    if (f.rules === 'rebinding') out.push({ kind: 'rebinding', label: f.name });
    if (f.engine === 'safebrowsing') out.push({ kind: 'safebrowsing', label: 'Safe Browsing' });
  }
  return out;
}

function findRewrites(profile, name) {
  let best = null;
  let bestLen = -1;
  for (const rw of profile.rewrites) {
    const host = rw.name.startsWith('*.') ? rw.name.slice(2) : rw.name;
    if (name === host || name.endsWith('.' + host)) {
      if (host.length > bestLen) {
        best = [rw];
        bestLen = host.length;
      } else if (host.length === bestLen) best.push(rw);
    }
  }
  return best;
}

function safeSearchTarget(profile, name) {
  const pc = profile.parentalControl;
  if (pc.youtubeRestrictedMode && SAFESEARCH.youtube[name]) return SAFESEARCH.youtube[name];
  if (pc.safeSearch) {
    for (const engine of SAFE_SEARCH_ENGINES) {
      const hit = SAFESEARCH[engine]?.[name];
      if (hit) return hit;
    }
  }
  return null;
}

// What the profile says about a name, before asking anyone. Returns null when
// nothing matched and the query should go upstream.
export async function decide(env, ctx, profile, name, { forCname = false } = {}) {
  const { state, services, meta } = ctx;
  if (!forCname && (name === CHECK_DOMAIN || name.endsWith('.' + CHECK_DOMAIN))) {
    return { status: 'ok', reason: 'Setup check', local: 'nxdomain' };
  }
  const allowed = matchesDomainSet(name, activeDomains(profile.allowlist));
  if (allowed) return { status: 'allowed', reason: 'Allowlist', rule: `@@||${allowed}^` };
  if (!forCname) {
    const rewrites = findRewrites(profile, name);
    if (rewrites) return { status: 'ok', reason: 'Rewrite', rewrites };
  }
  const denied = matchesDomainSet(name, activeDomains(profile.denylist));
  if (denied) return { status: 'blocked', reason: 'Denylist', rule: `||${denied}^` };
  const tld = name.split('.').at(-1);
  if ((profile.security.tlds || []).includes(tld)) return { status: 'blocked', reason: 'Blocked TLDs', rule: `||${tld}^` };
  for (const check of securityChecks(profile)) {
    if (check.kind === 'domains') {
      const hit = matchesDomainSet(name, check.set);
      if (hit) return { status: 'blocked', reason: check.label, rule: `||${hit}^` };
    } else if (check.kind === 'punycode' && /(^|\.)xn--/.test(name)) {
      return { status: 'blocked', reason: check.label, rule: '/(^|\\.)xn--/' };
    }
  }
  const pcx = expandServices(profile, services);
  const recreation = inRecreation(profile);
  for (const [sid, pausable] of pcx.services) {
    if (pausable && recreation) continue;
    const svc = services.byId.get(sid);
    if (svc && serviceMatches(svc, name)) return { status: 'blocked', reason: `Parental control: ${svc.name}`, rule: sid };
  }
  for (const key of pcx.domainSets) {
    const hit = matchesDomainSet(name, new Set(C.BUILTIN_DOMAINS[key] || []));
    if (hit) return { status: 'blocked', reason: 'Parental control', rule: `||${hit}^` };
  }
  if (!forCname) {
    const target = safeSearchTarget(profile, name);
    if (target) return { status: 'ok', reason: 'SafeSearch', rewrites: [{ type: target[0], content: target[1] }] };
  }
  const ids = listsFor(state, profile, services);
  if (ids.length) {
    const hit = await matchLists(env, meta, ids, name);
    if (hit) {
      const label = C.listById(state, hit.list)?.name || hit.list;
      return { status: hit.allow ? 'allowed' : 'blocked', reason: label, rule: hit.rule, list: hit.list };
    }
  }
  return null;
}

// --- answering ----------------------------------------------------------------------

export function blockedAnswer(q, mode) {
  if (mode === 'nxdomain') return buildResponse(q, { rcode: 3 });
  if (mode === 'refused') return buildResponse(q, { rcode: 5 });
  if (q.qtype === 1) return buildResponse(q, { answers: [{ name: q.name, type: 'A', ttl: BLOCKED_TTL, value: '0.0.0.0' }] });
  if (q.qtype === 28) return buildResponse(q, { answers: [{ name: q.name, type: 'AAAA', ttl: BLOCKED_TTL, value: '::' }] });
  return buildResponse(q, {});
}

export function upstreamsFor(state, profile) {
  const own = C.upstreamsFor(profile.upstream);
  if (own.length) return own;
  const def = state.profiles[state.settings.default_profile];
  const fallback = def ? C.upstreamsFor(def.upstream) : [];
  return fallback.length ? fallback : [FALLBACK];
}

// Answer a local rewrite or SafeSearch rule. CNAME targets get resolved upstream.
async function rewriteAnswer(q, rewrites, upstreams, mode) {
  const cname = rewrites.find((r) => r.type === 'CNAME');
  if (cname) {
    const answers = [{ name: q.name, type: 'CNAME', ttl: 300, value: cname.content }];
    if (q.qtype === 1 || q.qtype === 28) {
      try {
        const r = await exchange(upstreams, buildQuery(cname.content, q.qtype), mode);
        for (const a of parseResponse(r.bytes).answers) {
          if (a.type === TYPES[q.qtype] || a.type === 'CNAME') answers.push({ name: a.name, type: a.type, ttl: a.ttl, value: a.value });
        }
      } catch {
        // the CNAME alone still points the device the right way
      }
    }
    return buildResponse(q, { answers });
  }
  const want = q.qtype === 1 ? 'A' : q.qtype === 28 ? 'AAAA' : null;
  const answers = rewrites.filter((r) => r.type === want).map((r) => ({ name: q.name, type: want, ttl: 300, value: r.content }));
  return buildResponse(q, { answers });
}

function answerSummary(bytes) {
  try {
    const res = parseResponse(bytes);
    return {
      rcode: res.rcodeName,
      ad: res.ad,
      answer: res.answers.filter((a) => a.type !== 'OPT').slice(0, 12).map((a) => ({ type: a.type, value: a.value, ttl: a.ttl })),
      parsed: res,
    };
  } catch {
    return { rcode: 'SERVFAIL', ad: false, answer: [], parsed: null };
  }
}

// The whole thing for one query. Returns { bytes, log }.
export async function resolve(env, ctx, profile, q, waitUntil = () => {}) {
  const started = Date.now();
  const { state } = ctx;
  const settings = state.settings;
  const upstreams = upstreamsFor(state, profile);
  const log = {
    domain: q.name, type: q.type, status: 'ok', reason: '', rules: [], upstream: '', cached: false, dnssec: false,
    rcode: 'NOERROR', answer: [],
  };
  const finish = (bytes) => {
    const s = answerSummary(bytes);
    log.rcode = s.rcode;
    log.dnssec = s.ad;
    if (!log.answer.length) log.answer = s.answer;
    log.elapsed = Date.now() - started;
    return { bytes, log };
  };

  let decision = null;
  try {
    decision = await decide(env, ctx, profile, q.name);
  } catch (err) {
    console.warn('filter failed', q.name, err);
  }

  if (decision?.local === 'nxdomain') {
    log.reason = decision.reason;
    log.upstream = 'local';
    return finish(buildResponse(q, { rcode: 3 }));
  }
  if (decision) {
    log.status = decision.status;
    log.reason = decision.reason;
    if (decision.rule) log.rules = [decision.rule];
  }
  if (decision?.status === 'blocked') {
    log.upstream = 'local';
    return finish(blockedAnswer(q, settings.block_mode));
  }
  if (decision?.rewrites) {
    log.upstream = 'local';
    return finish(await rewriteAnswer(q, decision.rewrites, upstreams, settings.upstream_mode));
  }

  // hash-prefix lookups run alongside the upstream query
  const lookups = [];
  if (decision?.status !== 'allowed' && q.qtype !== 12) {
    const sec = securityChecks(profile);
    if (sec.some((c) => c.kind === 'safebrowsing')) lookups.push(hashPrefixBlocked(q.name, SB_SUFFIX).then((b) => (b ? 'Safe Browsing' : null), () => null));
    if (expandServices(profile, ctx.services).adult) lookups.push(hashPrefixBlocked(q.name, PC_SUFFIX).then((b) => (b ? 'Adult content lookup' : null), () => null));
  }

  // upstream, through the small answer cache
  const query = withId(q.bytes, 0);
  if (settings.dnssec && !q.cd) query[3] |= 0x20; // AD bit: ask for validated answers
  const key = cacheKey(upstreams, q);
  let bytes;
  const cached = settings.cache.enabled ? cacheGet(key, { optimistic: settings.cache.optimistic }) : null;
  if (cached) {
    bytes = cached.bytes;
    log.cached = true;
    log.upstream = cached.upstream;
    if (cached.stale) {
      waitUntil(exchange(upstreams, query, settings.upstream_mode)
        .then((r) => cachePut(key, r.bytes, r.upstream, { boost: settings.cache.boost }), () => {}));
    }
  } else {
    try {
      const r = await exchange(upstreams, query, settings.upstream_mode);
      bytes = r.bytes;
      log.upstream = r.upstream;
      if (settings.cache.enabled) cachePut(key, bytes, r.upstream, { boost: settings.cache.boost });
    } catch (err) {
      log.reason = log.reason || `Upstream failed: ${String(err.message || err).slice(0, 160)}`;
      log.upstream = 'unreachable';
      return finish(servfail(q));
    }
  }

  const hashHit = (await Promise.all(lookups)).find(Boolean);
  if (hashHit) {
    Object.assign(log, { status: 'blocked', reason: hashHit, rules: [], upstream: 'local' });
    return finish(blockedAnswer(q, settings.block_mode));
  }

  const summary = answerSummary(bytes);
  if (decision?.status !== 'allowed' && summary.parsed) {
    // disguised trackers: the answer's CNAME chain gets the same checks
    for (const a of summary.parsed.answers) {
      if (a.type !== 'CNAME' || !a.value) continue;
      const hit = await decide(env, ctx, profile, a.value.toLowerCase(), { forCname: true }).catch(() => null);
      if (hit?.status === 'blocked') {
        Object.assign(log, { status: 'blocked', reason: `${hit.reason} (CNAME ${a.value})`, rules: hit.rule ? [hit.rule] : [], upstream: 'local' });
        return finish(blockedAnswer(q, settings.block_mode));
      }
    }
    if (securityChecks(profile).some((c) => c.kind === 'rebinding')) {
      const bad = summary.parsed.answers.find((a) => (a.type === 'A' || a.type === 'AAAA') && isRebindingAddress(a.value));
      if (bad) {
        Object.assign(log, { status: 'blocked', reason: 'DNS rebinding protection', rules: [bad.value], upstream: 'local' });
        return finish(blockedAnswer(q, settings.block_mode));
      }
    }
  }
  return finish(withId(bytes, q.id));
}

export function logRow(log, who, profileId, settings) {
  let client = who.ip || '';
  if (settings.logs.drop_ip && client) {
    client = client.includes(':') ? client.split(':').slice(0, 3).join(':') + '::' : client.replace(/\.\d+$/, '.0');
  }
  return {
    ts: Date.now(),
    profile: profileId,
    device: who.device || (who.ip ? `ip:${who.ip}` : ''),
    device_name: who.name || '',
    client,
    domain: log.domain,
    root: rootDomain(log.domain),
    type: log.type,
    status: log.status,
    reason: log.reason,
    transport: who.transport || 'doh',
    dnssec: log.dnssec ? 1 : 0,
    cached: log.cached ? 1 : 0,
    elapsed: log.elapsed || 0,
    upstream: log.upstream,
    rcode: log.rcode,
    answer: JSON.stringify(log.answer),
    rules: JSON.stringify(log.rules),
    company: C.companyOf(log.domain),
  };
}
