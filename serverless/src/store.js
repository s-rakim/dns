// Profiles and settings: the same JSON shape as the Docker console
// (console/mydns/store.py), so an export from one imports into the other.
// It lives in one D1 row. Writes are compare-and-swap on a revision number.

import * as C from './catalog.js';
import { normalizeDomain } from './rules.js';

export const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const LOG_RETENTION = [3600, 21600, 86400, 604800, 2592000, 7776000];
const STATS_RETENTION = [86400, 604800, 2592000, 7776000];
const UPSTREAM_MODES = ['load_balance', 'parallel', 'fastest_addr'];
const BLOCK_MODES = ['default', 'nxdomain', 'refused', 'null_ip'];
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(:00)?$/;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function randomId(length = 6, existing = new Set()) {
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(length));
    const id = Array.from(bytes, (b) => ALPHABET[b % 36]).join('');
    if (!existing.has(id) && !/^\d+$/.test(id)) return id;
  }
}

const bool = (value, fallback = false) => (typeof value === 'boolean' ? value : fallback);
const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const arr = (value) => (Array.isArray(value) ? value : []);
const unique = (items) => [...new Set(items)];

function domains(entries, limit = 5000) {
  const out = [];
  const seen = new Set();
  for (const item of arr(entries)) {
    const raw = item && typeof item === 'object' ? item.id : item;
    const domain = normalizeDomain(raw);
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    out.push({ id: domain, active: item && typeof item === 'object' ? bool(item.active, true) : true });
    if (out.length >= limit) break;
  }
  return out;
}

function hhmm(value) {
  const m = TIME_RE.exec(String(value ?? ''));
  return m ? `${m[1]}:${m[2]}` : null;
}

export function isIp(value) {
  const v = String(value ?? '').trim();
  if (/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(v)) return v.split('.').every((n) => Number(n) <= 255);
  if (!v.includes(':') || /[^0-9a-f:.]/i.test(v)) return false;
  try {
    new URL(`http://[${v}]/`);
    return true;
  } catch {
    return false;
  }
}

function answerKind(content) {
  if (isIp(content)) return content.includes(':') ? 'AAAA' : 'A';
  return normalizeDomain(content) ? 'CNAME' : null;
}

export function defaultProfile(name, timezone, starter = true) {
  const security = {};
  for (const f of C.SECURITY) security[f.id] = Boolean(f.default) && starter;
  security.tlds = [];
  security.lists = [];
  return {
    name,
    endpoint: randomId(12),
    upstream: { provider: 'quad9', variant: 'secure', params: {}, custom: [] },
    security,
    privacy: { blocklists: starter ? [...C.DEFAULT_BLOCKLISTS] : [], natives: [], disguisedTrackers: starter, allowAffiliate: starter },
    parentalControl: {
      services: [], categories: [], safeSearch: false, youtubeRestrictedMode: false, blockBypass: false,
      recreation: { timezone, times: {} },
    },
    denylist: [],
    allowlist: [],
    rewrites: [],
    settings: { logs: true },
    assign: { devices: [], tags: [], users: [] },
  };
}

export function normalizeProfile(raw, state, timezone) {
  const base = defaultProfile('Profile', timezone, false);
  const p = { id: String(raw.id || ''), name: String(raw.name || 'Profile').trim().slice(0, 60) || 'Profile' };
  p.endpoint = /^[a-z0-9]{12,32}$/.test(String(raw.endpoint || '')) ? raw.endpoint : base.endpoint;

  const up = obj(raw.upstream);
  let providerId = String(up.provider || 'quad9');
  if (providerId !== 'custom' && !C.provider(providerId)) providerId = 'quad9';
  let variant = String(up.variant || '');
  if (providerId !== 'custom') {
    const prov = C.provider(providerId);
    if (!prov.variants.some((v) => v.id === variant)) variant = prov.variants[0].id;
  }
  const params = {};
  for (const [k, v] of Object.entries(obj(up.params))) params[k] = String(v).trim();
  const custom = arr(up.custom).map((u) => String(u).trim()).filter(Boolean).slice(0, 8);
  p.upstream = { provider: providerId, variant, params, custom };

  const secIn = obj(raw.security);
  const security = {};
  for (const f of C.SECURITY) security[f.id] = bool(secIn[f.id], base.security[f.id]);
  const tlds = [];
  for (const t of arr(secIn.tlds)) {
    const tld = normalizeDomain(t && typeof t === 'object' ? t.id : t);
    if (tld && !tld.includes('.') && !tlds.includes(tld)) tlds.push(tld);
  }
  security.tlds = tlds;
  security.lists = unique(arr(secIn.lists)).filter((i) => C.listById(state, i));
  p.security = security;

  const privIn = obj(raw.privacy);
  p.privacy = {
    blocklists: unique(arr(privIn.blocklists)).filter((i) => C.listById(state, i)),
    natives: unique(arr(privIn.natives)).filter((i) => C.native(i)),
    disguisedTrackers: bool(privIn.disguisedTrackers),
    allowAffiliate: bool(privIn.allowAffiliate),
  };

  const pcIn = obj(raw.parentalControl);
  const entries = (items, valid) => {
    const out = [];
    const seen = new Set();
    for (let item of arr(items)) {
      if (!item || typeof item !== 'object') item = { id: item };
      const iid = String(item.id || '');
      if (!iid || seen.has(iid) || !valid(iid)) continue;
      seen.add(iid);
      out.push({ id: iid, active: bool(item.active, true), recreation: bool(item.recreation, false) });
    }
    return out;
  };
  const recIn = obj(pcIn.recreation);
  const times = {};
  for (const day of WEEKDAYS) {
    const window = obj(obj(recIn.times)[day]);
    const start = hhmm(window.start);
    const end = hhmm(window.end);
    if (start && end && (start < end || end === '00:00') && start !== end) times[day] = { start, end };
  }
  p.parentalControl = {
    services: entries(pcIn.services, (i) => /^[a-z0-9_]{1,40}$/.test(i)),
    categories: entries(pcIn.categories, (i) => C.category(i) !== null),
    safeSearch: bool(pcIn.safeSearch),
    youtubeRestrictedMode: bool(pcIn.youtubeRestrictedMode),
    blockBypass: bool(pcIn.blockBypass),
    recreation: { timezone: String(recIn.timezone || timezone).slice(0, 64), times },
  };
  for (const cat of p.parentalControl.categories) {
    if (!C.categoryAllowsRecreation(cat.id)) cat.recreation = false;
  }

  p.denylist = domains(raw.denylist);
  p.allowlist = domains(raw.allowlist);

  const rewrites = [];
  const seenRw = new Set();
  for (const rw of arr(raw.rewrites)) {
    if (!rw || typeof rw !== 'object') continue;
    const name = String(rw.name || '').trim().toLowerCase();
    const wildcard = name.startsWith('*.');
    const host = normalizeDomain(wildcard ? name.slice(2) : name);
    const content = String(rw.content || '').trim().toLowerCase().replace(/\.$/, '');
    if (!host || !content) continue;
    const kind = answerKind(content);
    if (!kind) continue;
    const key = `${host}|${wildcard}|${content}`;
    if (seenRw.has(key)) continue;
    seenRw.add(key);
    rewrites.push({ name: (wildcard ? '*.' : '') + host, content, type: kind });
  }
  p.rewrites = rewrites.slice(0, 500);

  p.settings = { logs: bool(obj(raw.settings).logs, true) };

  const asIn = obj(raw.assign);
  p.assign = {
    devices: unique(arr(asIn.devices).map(String).filter((d) => d.trim())).slice(0, 500),
    tags: unique(arr(asIn.tags).map((t) => String(t).trim())).filter((t) => /^tag:[A-Za-z0-9_-]{1,60}$/.test(t)),
    users: unique(arr(asIn.users).map((u) => String(u).trim())).filter((u) => u.length > 0 && u.length <= 120),
  };
  return p;
}

export function defaultSettings(profileId) {
  return {
    default_profile: profileId,
    upstream_mode: 'load_balance',
    bootstrap: ['9.9.9.9', '149.112.112.112', '1.1.1.1', '1.0.0.1'],
    cache: { enabled: true, size_mb: 8, optimistic: true, boost: false },
    dnssec: true,
    block_mode: 'default',
    logs: { retention: 604800, drop_ip: false },
    stats_retention: 2592000,
    list_refresh_hours: 24,
  };
}

function normalizeSettings(raw, profileIds) {
  const base = defaultSettings([...profileIds].sort()[0] || '');
  const s = structuredClone(base);
  if (profileIds.has(raw.default_profile)) s.default_profile = raw.default_profile;
  if (UPSTREAM_MODES.includes(raw.upstream_mode)) s.upstream_mode = raw.upstream_mode;
  const boot = arr(raw.bootstrap).map((b) => String(b).trim()).filter(Boolean);
  if (boot.length) s.bootstrap = boot.slice(0, 6);
  const cache = obj(raw.cache);
  const size = cache.size_mb ?? base.cache.size_mb;
  s.cache = {
    enabled: bool(cache.enabled, true),
    size_mb: typeof size === 'number' && size >= 1 && size <= 512 ? Math.trunc(size) : base.cache.size_mb,
    optimistic: bool(cache.optimistic, true),
    boost: bool(cache.boost, false),
  };
  s.dnssec = bool(raw.dnssec, true);
  if (BLOCK_MODES.includes(raw.block_mode)) s.block_mode = raw.block_mode;
  const logs = obj(raw.logs);
  // The Docker version allows up to a year; D1 space is cheap but not free, so cap at 90 days here.
  const retention = LOG_RETENTION.includes(logs.retention) ? logs.retention
    : (typeof logs.retention === 'number' && logs.retention > 7776000 ? 7776000 : base.logs.retention);
  s.logs = { retention, drop_ip: bool(logs.drop_ip, false) };
  if (STATS_RETENTION.includes(raw.stats_retention)) s.stats_retention = raw.stats_retention;
  const hours = raw.list_refresh_hours;
  if (Number.isInteger(hours) && hours >= 1 && hours <= 168) s.list_refresh_hours = hours;
  return s;
}

export function normalizeCustomList(raw, existing) {
  let url;
  try {
    // a saved list keeps its address under "urls"; a new one from the API sends "url"
    url = new URL(String(raw.url || (Array.isArray(raw.urls) ? raw.urls[0] : '') || '').trim());
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol) || !url.host) return null;
  const name = String(raw.name || url.host).trim().slice(0, 80);
  let lid = String(raw.id || '');
  if (!/^custom-[a-z0-9]{6}$/.test(lid)) {
    lid = 'custom-' + randomId(6, new Set([...existing].map((e) => e.replace(/^custom-/, ''))));
  }
  return {
    id: lid, name, source: 'Custom', group: 'custom', kind: raw.kind === 'allow' ? 'allow' : 'block',
    format: raw.format === 'browser' ? 'browser' : 'dns', urls: [url.href], homepage: '', description: 'Added by you.',
  };
}

export function normalizeState(raw, timezone) {
  raw = obj(raw);
  const customLists = [];
  for (const item of arr(raw.custom_lists)) {
    const clean = item && typeof item === 'object' ? normalizeCustomList(item, new Set(customLists.map((c) => c.id))) : null;
    if (clean) customLists.push(clean);
  }
  const ctx = { custom_lists: customLists };
  const profiles = {};
  for (const [pid, p] of Object.entries(obj(raw.profiles))) {
    if (!/^[a-z0-9]{6}$/.test(pid) || !p || typeof p !== 'object') continue;
    profiles[pid] = normalizeProfile({ ...p, id: pid }, ctx, timezone);
  }
  if (!Object.keys(profiles).length) {
    const pid = randomId();
    profiles[pid] = normalizeProfile({ ...defaultProfile('Default', timezone, true), id: pid }, ctx, timezone);
  }
  // DoH links must stay unique; a copied profile gets a fresh one
  const endpoints = new Set();
  for (const p of Object.values(profiles)) {
    while (endpoints.has(p.endpoint)) p.endpoint = randomId(12);
    endpoints.add(p.endpoint);
  }
  const settings = normalizeSettings(obj(raw.settings), new Set(Object.keys(profiles)));
  const devices = {};
  for (const [key, dev] of Object.entries(obj(raw.devices))) {
    if (!dev || typeof dev !== 'object') continue;
    const entry = { nickname: String(dev.nickname || '').trim().slice(0, 60) };
    if (dev.manual) {
      const ips = unique(arr(dev.ips).map((v) => String(v).trim()).filter(isIp)).sort();
      if (!ips.length) continue;
      Object.assign(entry, { manual: true, ips, name: String(dev.name || ips[0]).slice(0, 60) });
    }
    devices[String(key).slice(0, 80)] = entry;
  }
  return {
    version: 1,
    revision: Number.parseInt(raw.revision, 10) || 0,
    settings,
    profiles,
    custom_lists: customLists,
    devices,
  };
}

// --- D1 ---------------------------------------------------------------------

let memo = null; // { state, rev, at }
const MEMO_MS = 10_000;

export async function loadState(env, { fresh = false } = {}) {
  if (!fresh && memo && Date.now() - memo.at < MEMO_MS) return memo.state;
  const tz = env.MYDNS_TIMEZONE || 'UTC';
  let row = await env.DB.prepare("SELECT v, rev FROM kv WHERE k = 'state'").first();
  if (!row) {
    const initial = normalizeState({}, tz);
    await env.DB.prepare("INSERT OR IGNORE INTO kv (k, v, rev) VALUES ('state', ?, 0)").bind(JSON.stringify(initial)).run();
    row = await env.DB.prepare("SELECT v, rev FROM kv WHERE k = 'state'").first();
  }
  const state = JSON.parse(row.v);
  memo = { state, rev: row.rev, at: Date.now() };
  return state;
}

// Run mutate() on a fresh copy, clean the result up and save it. Retries if
// someone else saved in between.
export async function updateState(env, mutate) {
  const tz = env.MYDNS_TIMEZONE || 'UTC';
  for (let attempt = 0; attempt < 5; attempt++) {
    await loadState(env, { fresh: true });
    const { rev } = memo;
    const draft = structuredClone(memo.state);
    const result = await mutate(draft);
    draft.revision = (Number(memo.state.revision) || 0) + 1;
    const clean = normalizeState(draft, tz);
    const res = await env.DB.prepare("UPDATE kv SET v = ?, rev = rev + 1 WHERE k = 'state' AND rev = ?")
      .bind(JSON.stringify(clean), rev).run();
    if (res.meta.changes === 1) {
      memo = { state: clean, rev: rev + 1, at: Date.now() };
      return result;
    }
  }
  throw new ApiError(409, 'Someone else changed the settings at the same moment. Try again.');
}

export async function getKv(env, key, fallback = null) {
  const row = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(key).first();
  if (!row) return fallback;
  try {
    return JSON.parse(row.v);
  } catch {
    return fallback;
  }
}

export async function setKv(env, key, value) {
  await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
    .bind(key, JSON.stringify(value)).run();
}
