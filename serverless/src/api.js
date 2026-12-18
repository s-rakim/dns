// The dashboard's JSON API, the same routes and shapes as the Docker console
// (console/mydns/server.py), so console/static works against either one.
//
// A Worker is on the open internet, so unlike the Docker version there is
// always a password: MYDNS_ADMIN_PASSWORD, set with `wrangler secret put`.

import * as C from './catalog.js';
import { clearAnalytics, clearLogs, deviceActivity, findCheck, RANGES, readLogs, summary } from './analytics.js';
import { buildQuery } from './dns.js';
import { forgetDevice, forgetDevices, loadDevices, relayStatus } from './devices.js';
import { CHECK_DOMAIN, decide } from './filter.js';
import { listInfo, loadMeta, refreshLists, wantedLists } from './lists.js';
import { normalizeDomain } from './rules.js';
import { loadServices, publicServices } from './services.js';
import { ApiError, defaultProfile, getKv, isIp, loadState, normalizeCustomList, randomId, updateState } from './store.js';
import { testUpstream } from './upstream.js';

export const VERSION = '0.2.0';
const COOKIE = 'mydns_session';
const SESSION_DAYS = 30;
const MAX_BODY = 16 * 1024 * 1024;
const LOGIN_WINDOW = 900_000;
const LOGIN_ATTEMPTS = 10;

const ITEM_SECTIONS = {
  denylist: ['denylist', null, 'domain'],
  allowlist: ['allowlist', null, 'domain'],
  'security.tlds': ['security', 'tlds', 'tld'],
  'security.lists': ['security', 'lists', 'list'],
  'privacy.blocklists': ['privacy', 'blocklists', 'list'],
  'privacy.natives': ['privacy', 'natives', 'native'],
  'parentalControl.services': ['parentalControl', 'services', 'service'],
  'parentalControl.categories': ['parentalControl', 'categories', 'category'],
};
const DICT_ITEMS = new Set(['denylist', 'allowlist', 'parentalControl.services', 'parentalControl.categories']);
const MERGE_SECTIONS = new Set(['upstream', 'security', 'privacy', 'parentalControl', 'settings', 'assign']);
const REPLACE_SECTIONS = new Set(['denylist', 'allowlist', 'rewrites']);

// --- sessions ---------------------------------------------------------------------

const enc = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)), (c) => c.charCodeAt(0));

async function hmacKey(env) {
  const secret = env.MYDNS_SECRET || `pw:${env.MYDNS_ADMIN_PASSWORD}`;
  return crypto.subtle.importKey('raw', enc.encode('mydns-session:' + secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function pwTag(env) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode('pw:' + env.MYDNS_ADMIN_PASSWORD));
  return b64(d).slice(0, 16);
}

async function makeToken(env) {
  const payload = b64(enc.encode(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400, pw: await pwTag(env) })));
  const sig = b64(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(payload)));
  return `${payload}.${sig}`;
}

async function tokenOk(env, token) {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig) return false;
  let ok = false;
  try {
    ok = await crypto.subtle.verify('HMAC', await hmacKey(env), unb64(sig), enc.encode(payload));
  } catch {
    return false;
  }
  if (!ok) return false;
  try {
    const data = JSON.parse(new TextDecoder().decode(unb64(payload)));
    return data.pw === (await pwTag(env)) && data.exp > Date.now() / 1000;
  } catch {
    return false;
  }
}

function timingSafeEqual(a, b) {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

const failures = new Map(); // per isolate; the half-second delay does the rest

// --- helpers --------------------------------------------------------------------------

function profileOf(state, pid) {
  const p = state.profiles[pid];
  if (!p) throw new ApiError(404, "There's no profile with that id.");
  return p;
}

function listStatus(state, meta, services) {
  const wanted = wantedLists(state, services);
  const out = {};
  for (const [lid, pids] of [...wanted.entries()].sort()) {
    const m = meta[lid] || {};
    out[lid] = {
      profiles: [...pids].sort(), error: m.error || '', updated: m.updated_at ?? null, fetched: m.fetched_at ?? null,
      size: m.size || 0, rules: m.rules || 0, active: true, ready: Boolean(m.ver),
    };
  }
  return out;
}

async function status(env, state, services) {
  const meta = await loadMeta(env, { fresh: true });
  const lists = listStatus(state, meta, services);
  const pending = Object.values(lists).filter((l) => !l.ready && !l.error).length;
  const relay = await relayStatus(env);
  const maint = await getKv(env, 'maintenance', {});
  return {
    engine: { ok: true, version: 'Cloudflare Workers', error: '' },
    applying: pending > 0,
    pending_lists: pending,
    last_apply: maint.at ?? null,
    last_error: maint.error || '',
    last_list_update: meta._last_full?.at ?? null,
    lists,
    revision: state.revision,
    applied_revision: state.revision,
    tailnet: relay,
    relay,
    analytics: { last_ingest: null, error: '' },
  };
}

async function devicesWithActivity(env, state) {
  const { devices } = await loadDevices(env, state, { fresh: true });
  const activity = await deviceActivity(env, 24);
  return devices.map((d) => {
    const { link_profile, ...rest } = d;
    void link_profile;
    return { ...rest, activity: activity[d.key] || { queries: 0, blocked: 0, last: 0 } };
  });
}

function cleanItem(state, services, kind, raw) {
  const value = String(raw ?? '').trim();
  if (kind === 'domain') {
    const clean = normalizeDomain(value);
    if (!clean) throw new ApiError(400, `\u201c${value}\u201d doesn't look like a domain.`);
    return clean;
  }
  if (kind === 'tld') {
    const clean = normalizeDomain(value.replace(/^\.+/, ''));
    if (!clean || clean.includes('.')) throw new ApiError(400, `\u201c${value}\u201d isn't a top-level domain like .zip or .xyz.`);
    return clean;
  }
  if (kind === 'list' && !C.listById(state, value)) throw new ApiError(400, 'Unknown list.');
  if (kind === 'native' && !C.native(value)) throw new ApiError(400, 'Unknown native tracker group.');
  if (kind === 'category' && !C.category(value)) throw new ApiError(400, 'Unknown category.');
  if (kind === 'service') {
    if ((services.byId.size && !services.byId.has(value)) || !/^[a-z0-9_]{1,40}$/.test(value)) throw new ApiError(400, 'Unknown service.');
  }
  return value;
}

function itemsOf(profile, top, key) {
  if (key === null) return profile[top];
  profile[top][key] ||= [];
  return profile[top][key];
}

// --- the API ---------------------------------------------------------------------------

export class Api {
  constructor(env, ctx, maintain) {
    this.env = env;
    this.ctx = ctx;
    this.maintain = maintain;
    this.routes = [];
    const r = (method, pattern, fn, isPublic = false) => this.routes.push([method, new RegExp(`^${pattern}$`), fn.bind(this), isPublic]);
    r('GET', '/api/ping', this.ping, true);
    r('GET', '/api/me', this.me, true);
    r('POST', '/api/login', this.login, true);
    r('POST', '/api/logout', this.logout, true);
    r('GET', '/api/bootstrap', this.bootstrap);
    r('GET', '/api/state', this.getState);
    r('GET', '/api/status', this.getStatus);
    r('POST', '/api/sync', this.syncNow);
    r('POST', '/api/profiles', this.createProfile);
    r('PATCH', '/api/profiles/(?<pid>[a-z0-9]{6})', this.patchProfile);
    r('DELETE', '/api/profiles/(?<pid>[a-z0-9]{6})', this.deleteProfile);
    r('POST', '/api/profiles/(?<pid>[a-z0-9]{6})/endpoint', this.newEndpoint);
    r('POST', '/api/profiles/(?<pid>[a-z0-9]{6})/(?<section>[A-Za-z.]+)', this.addItems);
    r('PATCH', '/api/profiles/(?<pid>[a-z0-9]{6})/(?<section>[A-Za-z.]+)/(?<item>[^/]+)', this.patchItem);
    r('DELETE', '/api/profiles/(?<pid>[a-z0-9]{6})/(?<section>[A-Za-z.]+)/(?<item>[^/]+)', this.deleteItem);
    r('PATCH', '/api/settings', this.patchSettings);
    r('POST', '/api/lists', this.addList);
    r('POST', '/api/lists/refresh', this.refreshLists);
    r('DELETE', '/api/lists/(?<lid>custom-[a-z0-9]{6})', this.deleteList);
    r('GET', '/api/devices', this.getDevices);
    r('POST', '/api/devices', this.addDevice);
    r('PATCH', '/api/devices/(?<key>[^/]+)', this.patchDevice);
    r('DELETE', '/api/devices/(?<key>[^/]+)', this.deleteDevice);
    r('GET', '/api/logs', this.getLogs);
    r('GET', '/api/logs/download', this.downloadLogs);
    r('POST', '/api/logs/clear', this.clearLogs);
    r('GET', '/api/analytics', this.getAnalytics);
    r('POST', '/api/analytics/clear', this.clearAnalytics);
    r('GET', '/api/check', this.checkDomain);
    r('POST', '/api/upstream/test', this.testUpstream);
    r('GET', '/api/setup/check', this.setupCheck);
    r('GET', '/api/export', this.exportState);
    r('POST', '/api/import', this.importState);
  }

  async handle(request) {
    const url = new URL(request.url);
    const req = { request, url, query: Object.fromEntries(url.searchParams), cookies: [], ip: request.headers.get('CF-Connecting-IP') || '' };
    try {
      if (!this.env.MYDNS_ADMIN_PASSWORD) {
        throw new ApiError(503, 'Set a dashboard password first: npx wrangler secret put MYDNS_ADMIN_PASSWORD');
      }
      const allowed = new Set();
      for (const [method, pattern, fn, isPublic] of this.routes) {
        const m = pattern.exec(url.pathname);
        if (!m) continue;
        allowed.add(method);
        if (method !== request.method && !(method === 'GET' && request.method === 'HEAD')) continue;
        if (!['GET', 'HEAD'].includes(request.method) && request.headers.get('X-Mydns') !== '1') throw new ApiError(403, 'Missing X-Mydns header.');
        req.authenticated = await tokenOk(this.env, cookie(request, COOKIE));
        if (!isPublic && !req.authenticated) throw new ApiError(401, 'Log in first.');
        const result = await fn(req, m.groups || {});
        return respond(result, req.cookies);
      }
      if (allowed.size) throw new ApiError(405, 'Method not allowed.');
      throw new ApiError(404, 'No such endpoint.');
    } catch (err) {
      if (err instanceof ApiError) return respond({ error: err.message }, req.cookies, err.status);
      console.error('api failed', url.pathname, err?.stack || err);
      return respond({ error: 'Something went wrong in the Worker. Check `wrangler tail` for details.' }, req.cookies, 500);
    }
  }

  async json(req) {
    const length = Number(req.request.headers.get('Content-Length') || 0);
    if (length > MAX_BODY) throw new ApiError(413, "That's too big.");
    const text = await req.request.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new ApiError(400, "That isn't valid JSON.");
    }
  }

  changed({ lists = true } = {}) {
    forgetDevices();
    // newly picked lists get downloaded right away instead of at the next cron run
    if (lists) this.ctx.waitUntil(this.maintain(this.env, { listsOnly: true, budgetMs: 25_000 }).catch((e) => console.warn('maintain', e)));
  }

  async services() {
    return loadServices(this.env);
  }

  // public ----------------------------------------------------------------------

  ping() {
    return { ok: true, version: VERSION };
  }

  me(req) {
    return { authenticated: req.authenticated, login: true, version: VERSION };
  }

  async login(req) {
    const ip = req.ip;
    const now = Date.now();
    const recent = (failures.get(ip) || []).filter((t) => now - t < LOGIN_WINDOW);
    failures.set(ip, recent);
    if (recent.length >= LOGIN_ATTEMPTS) throw new ApiError(429, 'Too many wrong passwords. Wait a few minutes and try again.');
    const body = (await this.json(req)) || {};
    if (!timingSafeEqual(String(body.password || ''), this.env.MYDNS_ADMIN_PASSWORD)) {
      recent.push(now);
      await new Promise((r) => setTimeout(r, 500));
      throw new ApiError(401, "That password isn't right.");
    }
    req.cookies.push(`${COOKIE}=${await makeToken(this.env)}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Strict`);
    return { ok: true };
  }

  logout(req) {
    req.cookies.push(`${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`);
    return { ok: true };
  }

  // state ---------------------------------------------------------------------------

  async you(req, state) {
    // the dashboard is opened over plain HTTPS, so all we know is the address
    const { index } = await loadDevices(this.env, state);
    const who = index.get(req.ip);
    if (who) return { ip: req.ip, device: who.key, name: who.name, profile: who.profile };
    return { ip: req.ip, device: '', name: '', profile: '' };
  }

  async bootstrap(req) {
    const state = await loadState(this.env, { fresh: true });
    const services = await this.services();
    const meta = await loadMeta(this.env, { fresh: true });
    return {
      version: VERSION,
      catalog: C.publicCatalog(state),
      services: publicServices(services),
      service_groups: services.groups,
      state,
      devices: await devicesWithActivity(this.env, state),
      lists: listInfo(meta),
      status: await status(this.env, state, services),
      you: await this.you(req, state),
      server: {
        mode: 'serverless', timezone: this.env.MYDNS_TIMEZONE || 'UTC', check_domain: CHECK_DOMAIN,
        ranges: Object.keys(RANGES), origin: req.url.origin, doh_path: '/dns-query',
      },
    };
  }

  async getState() {
    const state = await loadState(this.env, { fresh: true });
    return { state, lists: listInfo(await loadMeta(this.env, { fresh: true })) };
  }

  async getStatus() {
    const state = await loadState(this.env, { fresh: true });
    return status(this.env, state, await this.services());
  }

  async syncNow() {
    this.ctx.waitUntil(this.maintain(this.env, { budgetMs: 25_000 }).catch((e) => console.warn('maintain', e)));
    return { ok: true };
  }

  // profiles ----------------------------------------------------------------------------

  async createProfile(req) {
    const body = (await this.json(req)) || {};
    const name = String(body.name || '').trim().slice(0, 60);
    const source = String(body.from || '');
    const tz = this.env.MYDNS_TIMEZONE || 'UTC';
    const pid = await updateState(this.env, (state) => {
      const id = randomId(6, new Set(Object.keys(state.profiles)));
      let base;
      if (source) {
        base = structuredClone(profileOf(state, source));
        base.name = name || `${base.name} (copy)`;
        base.assign = { devices: [], tags: [], users: [] };
        base.endpoint = randomId(12);
      } else {
        base = defaultProfile(name || 'New profile', tz, body.starter !== false);
      }
      base.id = id;
      state.profiles[id] = base;
      return id;
    });
    this.changed();
    return { id: pid, profile: (await loadState(this.env)).profiles[pid] };
  }

  async patchProfile(req, { pid }) {
    const body = await this.json(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'Send a JSON object.');
    await updateState(this.env, (state) => {
      const profile = profileOf(state, pid);
      for (const [key, value] of Object.entries(body)) {
        if (key === 'name') {
          const n = String(value || '').trim();
          if (!n) throw new ApiError(400, 'A profile needs a name.');
          profile.name = n;
        } else if (MERGE_SECTIONS.has(key) && value && typeof value === 'object' && !Array.isArray(value)) {
          profile[key] = { ...(profile[key] || {}), ...value };
        } else if (REPLACE_SECTIONS.has(key) && Array.isArray(value)) {
          profile[key] = value;
        }
      }
    });
    this.changed();
    return { profile: (await loadState(this.env)).profiles[pid] };
  }

  async newEndpoint(req, { pid }) {
    await updateState(this.env, (state) => {
      profileOf(state, pid).endpoint = randomId(12);
    });
    this.changed({ lists: false });
    return { profile: (await loadState(this.env)).profiles[pid] };
  }

  async deleteProfile(req, { pid }) {
    await updateState(this.env, (state) => {
      profileOf(state, pid);
      if (Object.keys(state.profiles).length === 1) throw new ApiError(400, "You can't delete your only profile.");
      delete state.profiles[pid];
      if (state.settings.default_profile === pid) {
        const first = Object.values(state.profiles).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))[0];
        state.settings.default_profile = first.id;
      }
    });
    this.changed({ lists: false });
    return { ok: true, default_profile: (await loadState(this.env)).settings.default_profile };
  }

  async addItems(req, { pid, section }) {
    const spec = ITEM_SECTIONS[section];
    if (!spec) throw new ApiError(404, 'Unknown part of the profile.');
    const [top, key, kind] = spec;
    const body = (await this.json(req)) || {};
    const rawIds = Array.isArray(body.ids) ? body.ids : [body.id];
    const state0 = await loadState(this.env, { fresh: true });
    const services = await this.services();
    const ids = [];
    for (const raw of rawIds.slice(0, 5000)) {
      if (raw === null || raw === undefined || !String(raw).trim()) continue;
      const clean = cleanItem(state0, services, kind, raw);
      if (!ids.includes(clean)) ids.push(clean);
    }
    if (!ids.length) throw new ApiError(400, 'Nothing to add.');
    await updateState(this.env, (state) => {
      const items = itemsOf(profileOf(state, pid), top, key);
      if (DICT_ITEMS.has(section)) {
        const byId = new Map(items.map((i) => [i.id, i]));
        const fresh = [];
        for (const iid of ids) {
          const fields = { active: body.active === undefined ? true : Boolean(body.active) };
          if ('recreation' in body) fields.recreation = Boolean(body.recreation);
          if (byId.has(iid)) Object.assign(byId.get(iid), fields);
          else fresh.push({ id: iid, recreation: false, ...fields });
        }
        if (section === 'denylist' || section === 'allowlist') items.unshift(...fresh.reverse());
        else items.push(...fresh);
      } else {
        for (const iid of ids) if (!items.includes(iid)) items.push(iid);
      }
    });
    this.changed();
    return { profile: (await loadState(this.env)).profiles[pid], added: ids };
  }

  async patchItem(req, { pid, section, item }) {
    const spec = ITEM_SECTIONS[section];
    if (!spec) throw new ApiError(404, 'Unknown part of the profile.');
    if (!DICT_ITEMS.has(section)) throw new ApiError(400, 'Nothing to change on that item.');
    const id = decodeURIComponent(item);
    const body = (await this.json(req)) || {};
    await updateState(this.env, (state) => {
      const entry = itemsOf(profileOf(state, pid), spec[0], spec[1]).find((e) => e.id === id);
      if (!entry) throw new ApiError(404, "That item isn't in the profile.");
      for (const field of ['active', 'recreation']) if (field in body) entry[field] = Boolean(body[field]);
    });
    this.changed();
    return { profile: (await loadState(this.env)).profiles[pid] };
  }

  async deleteItem(req, { pid, section, item }) {
    const spec = ITEM_SECTIONS[section];
    if (!spec) throw new ApiError(404, 'Unknown part of the profile.');
    const id = decodeURIComponent(item);
    await updateState(this.env, (state) => {
      const items = itemsOf(profileOf(state, pid), spec[0], spec[1]);
      const keep = items.filter((e) => (typeof e === 'object' ? e.id : e) !== id);
      items.splice(0, items.length, ...keep);
    });
    this.changed({ lists: false });
    return { profile: (await loadState(this.env)).profiles[pid] };
  }

  async patchSettings(req) {
    const body = await this.json(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'Send a JSON object.');
    await updateState(this.env, (state) => {
      for (const [key, value] of Object.entries(body)) {
        if (value && typeof value === 'object' && !Array.isArray(value) && state.settings[key] && typeof state.settings[key] === 'object') {
          Object.assign(state.settings[key], value);
        } else {
          state.settings[key] = value;
        }
      }
    });
    this.changed({ lists: 'list_refresh_hours' in body });
    return { settings: (await loadState(this.env)).settings };
  }

  // lists ---------------------------------------------------------------------------------

  async addList(req) {
    const body = (await this.json(req)) || {};
    const url = String(body.url || '').trim();
    if (C.LISTS.some((item) => (item.urls || []).includes(url))) throw new ApiError(400, 'That list is already in the catalog.');
    const result = {};
    await updateState(this.env, (state) => {
      const clean = normalizeCustomList(body, new Set(state.custom_lists.map((c) => c.id)));
      if (!clean) throw new ApiError(400, "Give the list's full http:// or https:// address.");
      state.custom_lists.push(clean);
      result.list = clean;
      const pid = String(body.profile || '');
      if (state.profiles[pid]) state.profiles[pid].privacy.blocklists.push(clean.id);
    });
    this.ctx.waitUntil(this.maintain(this.env, { listsOnly: true, force: new Set([result.list.id]), budgetMs: 25_000 }).catch(() => {}));
    return { list: result.list, state: await loadState(this.env) };
  }

  async deleteList(req, { lid }) {
    await updateState(this.env, (state) => {
      const before = state.custom_lists.length;
      state.custom_lists = state.custom_lists.filter((c) => c.id !== lid);
      if (state.custom_lists.length === before) throw new ApiError(404, "There's no custom list with that id.");
      for (const p of Object.values(state.profiles)) {
        p.privacy.blocklists = p.privacy.blocklists.filter((i) => i !== lid);
        p.security.lists = (p.security.lists || []).filter((i) => i !== lid);
      }
    });
    this.changed({ lists: false });
    return { state: await loadState(this.env) };
  }

  async refreshLists(req) {
    const body = (await this.json(req)) || {};
    const state = await loadState(this.env, { fresh: true });
    const ids = new Set((body.ids || []).map(String).filter((i) => C.listById(state, i)));
    this.ctx.waitUntil(this.maintain(this.env, { listsOnly: true, force: ids.size ? ids : '*', budgetMs: 25_000 }).catch(() => {}));
    return { ok: true };
  }

  // devices ---------------------------------------------------------------------------------

  async getDevices(req) {
    const state = await loadState(this.env, { fresh: true });
    const relay = await relayStatus(this.env);
    return { devices: await devicesWithActivity(this.env, state), self: relay, you: await this.you(req, state) };
  }

  async addDevice(req) {
    const body = (await this.json(req)) || {};
    const ips = [];
    for (const raw of body.ips || []) {
      const ip = String(raw).trim();
      if (!isIp(ip)) throw new ApiError(400, `\u201c${raw}\u201d isn't an IP address.`);
      ips.push(ip);
    }
    if (!ips.length) throw new ApiError(400, 'Give at least one IP address.');
    const name = String(body.name || ips[0]).trim().slice(0, 60);
    const key = await updateState(this.env, (state) => {
      const k = 'manual-' + randomId(6, new Set(Object.keys(state.devices).map((x) => x.replace(/^manual-/, ''))));
      state.devices[k] = { nickname: '', manual: true, ips, name };
      const pid = String(body.profile || '');
      if (state.profiles[pid]) state.profiles[pid].assign.devices.push(k);
      return k;
    });
    this.changed({ lists: false });
    return { key };
  }

  async patchDevice(req, { key }) {
    const k = decodeURIComponent(key);
    const body = (await this.json(req)) || {};
    await updateState(this.env, (state) => {
      if ('nickname' in body) {
        state.devices[k] ||= {};
        state.devices[k].nickname = String(body.nickname || '').trim().slice(0, 60);
      }
      if ('profile' in body) {
        const target = String(body.profile || '');
        if (target && !state.profiles[target]) throw new ApiError(400, "There's no profile with that id.");
        for (const p of Object.values(state.profiles)) p.assign.devices = p.assign.devices.filter((d) => d !== k);
        if (target) state.profiles[target].assign.devices.push(k);
      }
    });
    this.changed({ lists: false });
    return { ok: true };
  }

  async deleteDevice(req, { key }) {
    const k = decodeURIComponent(key);
    await updateState(this.env, (state) => {
      delete state.devices[k];
      for (const p of Object.values(state.profiles)) p.assign.devices = p.assign.devices.filter((d) => d !== k);
    });
    if (k.startsWith('doh:')) await forgetDevice(this.env, k);
    this.changed({ lists: false });
    return { ok: true };
  }

  // logs and analytics -----------------------------------------------------------------------

  logArgs(req) {
    const q = req.query;
    return {
      profile: q.profile || '',
      device: q.device || '',
      search: String(q.search || '').trim().slice(0, 120),
      status: ['blocked', 'allowed', 'ok'].includes(q.status) ? q.status : '',
      raw: q.raw === '1' || q.raw === 'true',
    };
  }

  async getLogs(req) {
    const args = this.logArgs(req);
    const limit = Math.max(1, Math.min(Number.parseInt(req.query.limit || '100', 10) || 100, 500));
    const result = await readLogs(this.env, { ...args, cursor: req.query.cursor || '', limit });
    if (args.profile) {
      const p = (await loadState(this.env)).profiles[args.profile];
      result.logging = Boolean(p && p.settings.logs);
    }
    return result;
  }

  async downloadLogs(req) {
    const args = { ...this.logArgs(req), raw: true };
    const state = await loadState(this.env);
    const names = Object.fromEntries(Object.entries(state.profiles).map(([pid, p]) => [pid, p.name]));
    const esc = (v) => {
      const s = String(v ?? '');
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [['time', 'domain', 'type', 'status', 'reason', 'device', 'client_ip', 'profile', 'transport', 'dnssec', 'cached', 'elapsed_ms', 'upstream', 'answer'].join(',')];
    let cursor = '';
    let rows = 0;
    while (rows < 100_000) {
      const page = await readLogs(this.env, { ...args, cursor, limit: 500 });
      for (const it of page.items) {
        lines.push([it.time, it.domain, it.type, it.status, it.reason, it.device_name, it.client, names[it.profile] || '', it.transport,
          it.dnssec ? 'True' : 'False', it.cached ? 'True' : 'False', it.elapsed, it.upstream, it.answer.map((a) => a.value).join(' ')].map(esc).join(','));
        rows++;
      }
      cursor = page.cursor;
      if (!cursor) break;
    }
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    return new Response(lines.join('\r\n') + '\r\n', {
      headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="mydns-logs-${stamp}.csv"` },
    });
  }

  async clearLogs() {
    await clearLogs(this.env);
    return { ok: true };
  }

  async getAnalytics(req) {
    const q = req.query;
    const range = RANGES[q.range] ? q.range : '24h';
    const state = await loadState(this.env);
    const { devices, index } = await loadDevices(this.env, state);
    const byKey = new Map(devices.map((d) => [d.key, d]));
    const fold = (key) => (key.startsWith('ip:') && index.get(key.slice(3)) ? index.get(key.slice(3)).key : key);
    const deviceLabel = (key, blank = false) => (byKey.get(key)?.label || (blank ? '' : key.replace(/^ip:/, '')));
    const result = await summary(this.env, range, { profile: q.profile || '', device: q.device || '', tz: this.env.MYDNS_TIMEZONE || 'UTC', deviceLabel, fold });
    if (q.profile) {
      const p = state.profiles[q.profile];
      result.logging = Boolean(p && p.settings.logs);
    }
    return result;
  }

  async clearAnalytics() {
    await clearAnalytics(this.env);
    return { ok: true };
  }

  // tools -------------------------------------------------------------------------------------

  async checkDomain(req) {
    const state = await loadState(this.env, { fresh: true });
    const pid = req.query.profile || state.settings.default_profile;
    const profile = profileOf(state, pid);
    const domain = normalizeDomain(req.query.domain || '');
    if (!domain) throw new ApiError(400, 'Type a domain to test, like example.com.');
    const ctx = { state, services: await this.services(), meta: await loadMeta(this.env, { fresh: true }) };
    const d = await decide(this.env, ctx, profile, domain);
    let label = '';
    let st = 'ok';
    if (d) {
      st = d.status;
      label = d.reason;
    }
    const answer = d?.rewrites ? d.rewrites.filter((r) => r.type !== 'CNAME').map((r) => r.content) : [];
    const cname = d?.rewrites?.find((r) => r.type === 'CNAME')?.content || '';
    const note = d ? '' : 'Nothing in this profile matches. Safe Browsing lookups and CNAME checks happen when a real query comes in.';
    return { domain, known: true, status: st, reason: label, engine_reason: note, rules: d?.rule ? [d.rule] : [], answer, cname };
  }

  async testUpstream(req) {
    const body = (await this.json(req)) || {};
    const upstream = body.upstream && typeof body.upstream === 'object' ? body.upstream : {};
    const addresses = C.upstreamsFor(upstream);
    if (!addresses.length) throw new ApiError(400, 'Pick a provider and fill in any required fields first.');
    const query = buildQuery('example.com', 'A', { id: 0 });
    const results = await Promise.all(addresses.map(async (address) => ({ address, result: await testUpstream(address, query) })));
    return { results };
  }

  async setupCheck(req) {
    const nonce = req.query.nonce || '';
    if (!/^[a-z0-9]{8,32}$/.test(nonce)) throw new ApiError(400, 'Bad check id.');
    const hit = await findCheck(this.env, nonce);
    const state = await loadState(this.env);
    if (hit) {
      return { seen: true, client: hit.client, device: hit.device, device_name: hit.device_name, profile: hit.profile, transport: hit.transport };
    }
    return { seen: false, logging: Object.values(state.profiles).some((p) => p.settings.logs) };
  }

  async exportState() {
    const state = structuredClone(await loadState(this.env, { fresh: true }));
    state.exported_at = Math.floor(Date.now() / 1000);
    state.mydns_version = VERSION;
    const body = JSON.stringify(state, Object.keys(flatKeys(state)).sort(), 2);
    return new Response(body, {
      headers: { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="mydns-config-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}.json"` },
    });
  }

  async importState(req) {
    const body = await this.json(req);
    if (!body || typeof body !== 'object' || !body.profiles || typeof body.profiles !== 'object' || !Object.keys(body.profiles).length) {
      throw new ApiError(400, "That file doesn't look like a mydns export.");
    }
    delete body.exported_at;
    delete body.mydns_version;
    await updateState(this.env, (state) => {
      for (const k of Object.keys(state)) delete state[k];
      Object.assign(state, body);
    });
    this.changed();
    return { state: await loadState(this.env) };
  }
}

// every key at any depth, so JSON.stringify sorts them all
function flatKeys(value, out = {}) {
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (!Array.isArray(value)) out[k] = true;
      flatKeys(v, out);
    }
  }
  return out;
}

function cookie(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return '';
}

function respond(result, cookies = [], statusCode = 200) {
  let res;
  if (result instanceof Response) res = new Response(result.body, result);
  else res = new Response(JSON.stringify(result), { status: statusCode, headers: { 'Content-Type': 'application/json' } });
  res.headers.set('Cache-Control', 'no-store');
  for (const c of cookies) res.headers.append('Set-Cookie', c);
  return res;
}
