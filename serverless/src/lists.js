// Filter lists: downloaded and compiled by the cron job, stored in R2 in
// shards, and looked up per query.
//
// One list version is stored as
//   lists/<id>/<ver>/<n>.txt      one shard: a domain per line, with a prefix
//                                 '' block, '@' allow, '!' important block, '@!' important allow
//   lists/<id>/<ver>/patterns.json  regex and wildcard rules, and rules for bare TLDs
// The shard of a name is fnv1a(last two labels) % shards, so a query and all
// its parent names land in one shard: one read per list per query, at most.
// Shards are kept in memory per isolate and in the edge cache in front of R2.

import * as C from './catalog.js';
import { fnv1a, parseLine, shardKey, suffixes } from './rules.js';
import { getKv, setKv } from './store.js';

export const FORMAT = 1;
const BUCKETS = 1024;
const TARGET_PER_SHARD = 2500;
const MAX_LIST_BYTES = 128 * 1024 * 1024;
const MAX_RULES = 2_000_000;
const MAX_PATTERNS = 2000;
const USER_AGENT = 'mydns/0.2 (serverless DNS filter)';
const META_KEY = 'lists';

// --- which lists are in use --------------------------------------------------

export function expandServices(profile, services) {
  const pc = profile.parentalControl;
  const out = new Map(); // service id -> may be paused during recreation time
  const lists = [];
  const domainSets = [];
  let adult = false;
  for (const e of pc.services) {
    if (e.active) out.set(e.id, (out.get(e.id) ?? true) && e.recreation);
  }
  for (const e of pc.categories) {
    if (!e.active) continue;
    const cat = C.category(e.id) || {};
    lists.push(...(cat.lists || []));
    if (cat.domains) domainSets.push(cat.domains);
    if (cat.engine === 'parental') adult = true;
    const ids = [...(cat.services || [])];
    for (const group of cat.service_groups || []) {
      for (const svc of services?.list || []) if (svc.group === group) ids.push(svc.id);
    }
    for (const sid of ids) out.set(sid, (out.get(sid) ?? true) && e.recreation);
  }
  if (pc.blockBypass) {
    lists.push(...(C.BYPASS.lists || []));
    for (const sid of C.BYPASS.services || []) out.set(sid, false);
  }
  if (services?.byId) {
    for (const sid of [...out.keys()]) if (!services.byId.has(sid)) out.delete(sid);
  }
  return { services: out, lists, domainSets, adult };
}

export function listsFor(state, profile, services) {
  const out = [...profile.privacy.blocklists];
  for (const nid of profile.privacy.natives) {
    const n = C.native(nid);
    if (n) out.push(n.list);
  }
  if (profile.privacy.disguisedTrackers) out.push(...(C.DISGUISED.lists || []));
  if (profile.privacy.allowAffiliate) out.push(...(C.AFFILIATE.lists || []));
  for (const f of C.SECURITY) {
    if (profile.security[f.id]) out.push(...(f.lists || []));
  }
  out.push(...(profile.security.lists || []));
  out.push(...expandServices(profile, services).lists);
  return [...new Set(out)].filter((lid) => C.listById(state, lid));
}

export function wantedLists(state, services) {
  const wanted = new Map();
  for (const [pid, p] of Object.entries(state.profiles)) {
    for (const lid of listsFor(state, p, services)) {
      if (!wanted.has(lid)) wanted.set(lid, new Set());
      wanted.get(lid).add(pid);
    }
  }
  return wanted;
}

// --- list metadata (one JSON value in D1) ------------------------------------

let metaMemo = null;
export async function loadMeta(env, { fresh = false } = {}) {
  if (!fresh && metaMemo && Date.now() - metaMemo.at < 30_000) return metaMemo.meta;
  const meta = await getKv(env, META_KEY, {});
  metaMemo = { meta, at: Date.now() };
  return meta;
}

async function saveMeta(env, meta) {
  await setKv(env, META_KEY, meta);
  metaMemo = { meta, at: Date.now() };
}

export function listInfo(meta) {
  const out = {};
  for (const [lid, m] of Object.entries(meta)) {
    if (lid.startsWith('_')) continue;
    out[lid] = { rules: m.rules || 0, updated: m.updated_at ?? null, fetched: m.fetched_at ?? null, error: m.error || '', size: m.size || 0 };
  }
  return out;
}

// --- downloading and compiling ---------------------------------------------

async function* lines(stream) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_LIST_BYTES) throw new Error('list is larger than 128 MB');
    rest += value;
    const parts = rest.split('\n');
    rest = parts.pop();
    if (parts.length) yield parts;
  }
  if (rest) yield [rest];
}

function prefixFor(e) {
  return (e.allow ? '@' : '') + (e.important ? '!' : '');
}

// Parse a list into shards. Exported for tests.
export async function compileStream(stream, item) {
  const buckets = Array.from({ length: BUCKETS }, () => []);
  const patterns = [];
  let count = 0;
  let sawHtml = false;
  let first = true;
  for await (const batch of lines(stream)) {
    if (first) {
      first = false;
      if (batch.slice(0, 40).join('\n').toLowerCase().includes('<html')) {
        sawHtml = true;
        break;
      }
    }
    for (const raw of batch) {
      for (let e of parseLine(raw, item.format)) {
        if (item.kind === 'allow') e = { ...e, allow: true };
        if (e.kind === 'regex' || !e.value.includes('.')) {
          if (patterns.length < MAX_PATTERNS) {
            patterns.push({ re: e.kind === 'regex' ? e.value : `(^|\\.)${e.value.replace(/[.]/g, '\\.')}$`, allow: e.allow, important: e.important, text: e.text || e.value });
          }
          continue;
        }
        buckets[fnv1a(shardKey(e.value)) % BUCKETS].push(prefixFor(e) + e.value);
        count++;
        if (count > MAX_RULES) throw new Error(`list has more than ${MAX_RULES.toLocaleString('en')} rules`);
      }
    }
  }
  if (sawHtml) throw new Error('got a web page instead of a list');
  let shards = 1;
  while (shards < BUCKETS && count / shards > TARGET_PER_SHARD) shards *= 2;
  const out = Array.from({ length: shards }, () => new Set());
  buckets.forEach((items, b) => {
    const target = out[b % shards];
    for (const x of items) target.add(x);
  });
  const rules = out.reduce((n, s) => n + s.size, 0) + patterns.length;
  return { shards: out.map((s) => [...s].join('\n')), patterns, rules };
}

async function download(item, meta) {
  const errors = [];
  for (const url of item.urls || []) {
    const headers = { 'User-Agent': USER_AGENT };
    const same = meta.url === url && meta.ver;
    if (same && meta.etag) headers['If-None-Match'] = meta.etag;
    if (same && meta.last_modified) headers['If-Modified-Since'] = meta.last_modified;
    let res;
    try {
      res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(90_000) });
    } catch (err) {
      errors.push(`${url}: ${err.message || err}`);
      continue;
    }
    if (res.status === 304) return { notModified: true, url };
    if (!res.ok) {
      errors.push(`${url}: HTTP ${res.status}`);
      res.body?.cancel();
      continue;
    }
    return { res, url };
  }
  throw new Error(errors.join('; ') || 'no download address');
}

async function digest(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function deletePrefix(env, prefix, keep) {
  let cursor;
  do {
    const page = await env.LISTS.list({ prefix, cursor });
    const doomed = page.objects.map((o) => o.key).filter((k) => !keep || !k.startsWith(keep));
    if (doomed.length) await env.LISTS.delete(doomed);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

async function refreshOne(env, state, lid, meta) {
  const item = C.listById(state, lid);
  const m = meta[lid] || (meta[lid] = {});
  m.fetched_at = Date.now() / 1000;
  try {
    const got = await download(item, m);
    if (got.notModified) {
      m.error = '';
      return false;
    }
    const compiled = await compileStream(got.res.body, item);
    const fingerprint = await digest(compiled.shards.join('\u0000') + JSON.stringify(compiled.patterns));
    if (fingerprint === m.sha && m.ver && m.format === FORMAT) {
      Object.assign(m, { url: got.url, etag: got.res.headers.get('ETag') || '', last_modified: got.res.headers.get('Last-Modified') || '', error: '' });
      return false;
    }
    const ver = fingerprint.slice(0, 12);
    const base = `lists/${lid}/${ver}/`;
    // a handful of parallel writes at a time
    for (let i = 0; i < compiled.shards.length; i += 16) {
      await Promise.all(compiled.shards.slice(i, i + 16).map((text, k) => env.LISTS.put(`${base}${i + k}.txt`, text)));
    }
    await env.LISTS.put(`${base}patterns.json`, JSON.stringify(compiled.patterns));
    Object.assign(m, {
      url: got.url, etag: got.res.headers.get('ETag') || '', last_modified: got.res.headers.get('Last-Modified') || '',
      sha: fingerprint, ver, format: FORMAT, shards: compiled.shards.length, patterns: compiled.patterns.length,
      rules: compiled.rules, size: Number(got.res.headers.get('Content-Length')) || m.size || 0,
      updated_at: Date.now() / 1000,
      error: compiled.rules ? '' : 'The list downloaded fine but has no rules that work at the DNS level.',
    });
    await deletePrefix(env, `lists/${lid}/`, base);
    return true;
  } catch (err) {
    // keep serving the last good copy
    m.error = String(err.message || err).slice(0, 400);
    return false;
  }
}

// Bring lists up to date. `force` is a set of list ids, or '*' for all.
// Stops starting new downloads once `budgetMs` has passed.
export async function refreshLists(env, state, services, { force = null, budgetMs = 60_000 } = {}) {
  const started = Date.now();
  const meta = await loadMeta(env, { fresh: true });
  const hours = state.settings.list_refresh_hours;
  const wanted = wantedLists(state, services);
  const now = Date.now() / 1000;
  const due = [];
  for (const lid of [...wanted.keys()].sort()) {
    const m = meta[lid] || {};
    const failedRecently = m.error && !m.ver && now - (m.fetched_at || 0) < 600;
    const missing = !m.ver || m.format !== FORMAT;
    const stale = now - (m.fetched_at || 0) > hours * 3600;
    const forced = force === '*' || (force instanceof Set && force.has(lid));
    if (forced || (missing && !failedRecently) || (stale && !(m.error && now - (m.fetched_at || 0) < 600))) due.push(lid);
  }
  let changed = 0;
  let done = 0;
  for (const lid of due) {
    if (Date.now() - started > budgetMs) break;
    if (await refreshOne(env, state, lid, meta)) changed++;
    done++;
    await saveMeta(env, meta);
  }
  if (done && done === due.length && (force === '*' || due.length === wanted.size)) meta._last_full = { at: Date.now() / 1000 };
  // forget lists nobody uses any more, but keep custom lists' files until they're deleted
  for (const lid of Object.keys(meta)) {
    if (lid.startsWith('_') || wanted.has(lid)) continue;
    if (now - (meta[lid].fetched_at || 0) > 7 * 86400) {
      await deletePrefix(env, `lists/${lid}/`);
      delete meta[lid];
    }
  }
  await saveMeta(env, meta);
  return { due: due.length, done, changed, pending: due.length - done };
}

// --- lookups -----------------------------------------------------------------

const MAX_CACHED_ENTRIES = 600_000;
const shardMemo = new Map(); // key -> Map(domain -> flags)
let cachedEntries = 0;

function remember(key, value, size) {
  shardMemo.set(key, value);
  cachedEntries += size;
  while (cachedEntries > MAX_CACHED_ENTRIES && shardMemo.size > 1) {
    const [oldKey, old] = shardMemo.entries().next().value;
    shardMemo.delete(oldKey);
    cachedEntries -= old.size ?? 1;
  }
}

async function fetchObject(env, key) {
  const cacheUrl = `https://lists.mydns.internal/${key}`;
  let cache = null;
  try {
    cache = globalThis.caches?.default ?? null;
    const hit = cache && (await cache.match(cacheUrl));
    if (hit) return await hit.text();
  } catch {
    cache = null;
  }
  const obj = await env.LISTS.get(key);
  if (!obj) return null;
  const text = await obj.text();
  if (cache) {
    // versioned keys never change, so they can live in the edge cache for long
    cache.put(cacheUrl, new Response(text, { headers: { 'Cache-Control': 'public, max-age=604800' } })).catch(() => {});
  }
  return text;
}

async function loadShard(env, lid, m, n) {
  const key = `lists/${lid}/${m.ver}/${n}.txt`;
  const hit = shardMemo.get(key);
  if (hit) {
    shardMemo.delete(key);
    shardMemo.set(key, hit); // most recently used goes last
    return hit;
  }
  const text = await fetchObject(env, key);
  const map = new Map();
  if (text) {
    for (const line of text.split('\n')) {
      if (!line) continue;
      let flags = 0;
      let i = 0;
      if (line[i] === '@') { flags |= 1; i++; }
      if (line[i] === '!') { flags |= 2; i++; }
      map.set(line.slice(i), flags);
    }
  }
  remember(key, map, map.size || 1);
  return map;
}

async function loadPatterns(env, lid, m) {
  if (!m.patterns) return [];
  const key = `lists/${lid}/${m.ver}/patterns.json`;
  const hit = shardMemo.get(key);
  if (hit) return hit.list;
  const text = await fetchObject(env, key);
  const list = [];
  for (const p of text ? JSON.parse(text) : []) {
    try {
      list.push({ re: new RegExp(p.re), flags: (p.allow ? 1 : 0) | (p.important ? 2 : 0), text: p.text });
    } catch {
      // skip a pattern this runtime can't compile
    }
  }
  remember(key, { list, size: list.length || 1 }, list.length || 1);
  return list;
}

// How strong a match is, AdGuard style: important allow > important block > allow > block.
// flags: 0 block, 1 allow, 2 important block, 3 important allow
const RANK = { 0: 1, 1: 2, 2: 3, 3: 4 };

// Check a name against several lists. Returns the strongest match or null:
// { list, allow, important, rule }
export async function matchLists(env, meta, listIds, name) {
  const names = suffixes(name);
  const shardName = shardKey(name);
  const h = fnv1a(shardName);
  const results = await Promise.all(listIds.map(async (lid) => {
    const m = meta[lid];
    if (!m || !m.ver) return null;
    let best = null;
    const [map, patterns] = await Promise.all([loadShard(env, lid, m, h % (m.shards || 1)), loadPatterns(env, lid, m)]);
    for (const s of names) {
      const flags = map.get(s);
      if (flags !== undefined && (!best || RANK[flags] > RANK[best.flags])) best = { flags, rule: `||${s}^` };
    }
    for (const p of patterns) {
      if ((!best || RANK[p.flags] > RANK[best.flags]) && p.re.test(name)) best = { flags: p.flags, rule: p.text };
    }
    return best ? { list: lid, ...best } : null;
  }));
  let winner = null;
  for (const r of results) {
    if (r && (!winner || RANK[r.flags] > RANK[winner.flags])) winner = r;
  }
  if (!winner) return null;
  return { list: winner.list, allow: (winner.flags & 1) === 1, important: (winner.flags & 2) === 2, rule: winner.rule };
}

export function forgetCaches() {
  shardMemo.clear();
  cachedEntries = 0;
}
