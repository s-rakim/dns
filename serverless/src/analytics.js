// Logs and the numbers behind Analytics, on D1.
//
// Every query (for profiles that keep logs) is one row in `logs`. Once an
// hour the cron job folds finished hours into three rollup tables, the same
// ones the Docker console keeps (series, domains, facets). Analytics read the
// rollups plus whatever hasn't been rolled up yet straight from `logs`.

import { companyName } from './catalog.js';
import { getKv, setKv } from './store.js';

export const RANGES = {
  '30m': [1800, 60],
  '6h': [21600, 600],
  '24h': [86400, 3600],
  '7d': [604800, 21600],
  '30d': [2592000, 86400],
  '90d': [7776000, 86400],
};
const KEEP_ROLLUPS = 92 * 86400;
const NOT_CHECK = "reason != 'Setup check'";

// --- writing ---------------------------------------------------------------------

const COLUMNS = ['ts', 'profile', 'device', 'device_name', 'client', 'domain', 'root', 'type', 'status', 'reason',
  'transport', 'dnssec', 'cached', 'elapsed', 'upstream', 'rcode', 'answer', 'rules', 'company'];
const INSERT = `INSERT INTO logs (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})`;

export async function writeLog(env, row) {
  await env.DB.prepare(INSERT).bind(...COLUMNS.map((c) => row[c] ?? '')).run();
}

async function marks(env) {
  return getKv(env, 'analytics', { wm: 0, floor: 0 });
}

// Fold finished hours into the rollups, then trim old rows.
export async function rollup(env, state) {
  const m = await marks(env);
  const now = Math.floor(Date.now() / 1000);
  const hourEnd = now - (now % 3600);
  if (hourEnd > m.wm) {
    const from = Math.max(m.wm * 1000, m.floor || 0);
    const to = hourEnd * 1000;
    const where = `ts >= ?1 AND ts < ?2 AND ${NOT_CHECK}`;
    const hour = '(ts/1000) - (ts/1000) % 3600';
    const upsert = (table, cols) => `ON CONFLICT(${cols}) DO UPDATE SET n = n + excluded.n`;
    const facet = (name, expr, extra = '') => env.DB.prepare(
      `INSERT INTO facets (hour, profile, device, facet, value, n) SELECT ${hour}, profile, device, '${name}', ${expr}, COUNT(*) `
      + `FROM logs WHERE ${where}${extra} GROUP BY 1, 2, 3, 5 ${upsert('facets', 'hour, profile, device, facet, value')}`).bind(from, to);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO series (slot, profile, device, status, n) SELECT (ts/1000) - (ts/1000) % 300, profile, device, status, COUNT(*) `
        + `FROM logs WHERE ${where} GROUP BY 1, 2, 3, 4 ${upsert('series', 'slot, profile, device, status')}`).bind(from, to),
      env.DB.prepare(`INSERT INTO domains (hour, profile, device, domain, root, status, reason, n) SELECT ${hour}, profile, device, domain, root, status, reason, COUNT(*) `
        + `FROM logs WHERE ${where} GROUP BY 1, 2, 3, 4, 5, 6, 7 ${upsert('domains', 'hour, profile, device, domain, status, reason')}`).bind(from, to),
      facet('type', 'type'),
      facet('transport', 'transport'),
      facet('ip', 'client'),
      facet('company', 'company'),
      facet('dnssec', "CASE WHEN dnssec = 1 THEN 'yes' ELSE 'no' END", " AND status != 'blocked'"),
      facet('upstream', "CASE WHEN cached = 1 THEN 'cache' WHEN upstream = '' THEN 'local' ELSE upstream END", " AND status != 'blocked'"),
    ]);
    m.wm = hourEnd;
    await setKv(env, 'analytics', m);
  }
  // logs go once they're past their retention and rolled up
  const keepLogs = Math.min(now - state.settings.logs.retention, m.wm) * 1000;
  for (let i = 0; i < 20; i++) {
    const res = await env.DB.prepare('DELETE FROM logs WHERE id IN (SELECT id FROM logs WHERE ts < ? LIMIT 20000)').bind(keepLogs).run();
    if ((res.meta.changes || 0) < 20000) break;
  }
  const keepStats = now - Math.min(state.settings.stats_retention, KEEP_ROLLUPS);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM series WHERE slot < ?').bind(keepStats),
    env.DB.prepare('DELETE FROM domains WHERE hour < ?').bind(keepStats),
    env.DB.prepare('DELETE FROM facets WHERE hour < ?').bind(keepStats),
  ]);
}

export async function clearAnalytics(env) {
  await env.DB.batch(['series', 'domains', 'facets'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  const m = await marks(env);
  m.floor = Date.now();
  await setKv(env, 'analytics', m);
}

export async function clearLogs(env) {
  for (let i = 0; i < 50; i++) {
    const res = await env.DB.prepare('DELETE FROM logs WHERE id IN (SELECT id FROM logs LIMIT 20000)').run();
    if ((res.meta.changes || 0) < 20000) break;
  }
}

// --- reading numbers back ----------------------------------------------------------

function tzOffset(tz, sec) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(sec * 1000));
  } catch {
    return 0;
  }
  const p = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 - sec;
}

export function edges(span, bucket, now, tz) {
  const start = now - span;
  if (bucket >= 86400) {
    const off = tzOffset(tz, start);
    const localMidnight = Math.floor((start + off) / 86400) * 86400;
    const out = [];
    for (let day = localMidnight; ; day += 86400) {
      const t = day - tzOffset(tz, day - off);
      if (t >= now) break;
      out.push(t);
    }
    return out.length ? out : [Math.floor(start)];
  }
  const off = tzOffset(tz, now);
  const first = Math.floor((start + off) / bucket) * bucket - off;
  const out = [];
  for (let t = first; t <= now; t += bucket) out.push(t);
  return out.length ? out : [first];
}

function filters(profile, device) {
  let sql = '';
  const args = [];
  if (profile) {
    sql += ' AND profile = ?';
    args.push(profile);
  }
  if (device) {
    sql += ' AND device = ?';
    args.push(device);
  }
  return { sql, args };
}

function bisectRight(list, x) {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (x < list[mid]) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

class Counter extends Map {
  add(key, n) {
    this.set(key, (this.get(key) || 0) + n);
  }
  top(limit) {
    return [...this.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
  }
}

// devices: { key -> label }, fold: maps 'ip:x' to a device key when known
export async function summary(env, rangeKey, { profile = '', device = '', tz = 'UTC', deviceLabel = (k) => k, fold = (k) => k } = {}) {
  const [span, bucket] = RANGES[rangeKey] || RANGES['24h'];
  const now = Date.now() / 1000;
  const e = edges(span, bucket, now, tz);
  const since = e[0];
  const m = await marks(env);
  const f = filters(profile, device);
  const short = rangeKey === '30m';
  const wm = short ? 0 : m.wm;
  const liveFrom = Math.max(short ? since * 1000 : Math.max(since, wm) * 1000, m.floor || 0);
  const slotSize = short ? 60 : 300;
  const rolledFrom = short ? 0 : since;
  const rolledTo = short ? 0 : wm;
  const hourFrom = short ? 0 : since - (since % 3600);
  const live = `ts >= ? AND ${NOT_CHECK}${f.sql}`;
  const liveArgs = [liveFrom, ...f.args];

  const seriesSql = `SELECT slot, device, status, SUM(n) n FROM (
      SELECT slot, device, status, n FROM series WHERE slot >= ? AND slot < ?${f.sql}
      UNION ALL
      SELECT (ts/1000) - (ts/1000) % ${slotSize} AS slot, device, status, COUNT(*) FROM logs WHERE ${live} GROUP BY 1, 2, 3
    ) GROUP BY slot, device, status`;
  const dCte = `WITH d AS (
      SELECT domain, root, status, reason, n FROM domains WHERE hour >= ? AND hour < ?${f.sql}
      UNION ALL
      SELECT domain, root, status, reason, COUNT(*) FROM logs WHERE ${live} GROUP BY domain, root, status, reason)`;
  const dArgs = [hourFrom, rolledTo, ...f.args, ...liveArgs];
  // D1 caps compound SELECTs at a few terms, so each live facet is its own statement
  const liveFacet = (name, expr, extra = '') => env.DB.prepare(
    `SELECT '${name}' AS facet, ${expr} AS value, COUNT(*) AS n FROM logs WHERE ${live}${extra} GROUP BY 2`).bind(...liveArgs);
  const facetStatements = [
    env.DB.prepare(`SELECT facet, value, SUM(n) AS n FROM facets WHERE hour >= ? AND hour < ?${f.sql} GROUP BY facet, value`).bind(hourFrom, rolledTo, ...f.args),
    liveFacet('type', 'type'), liveFacet('transport', 'transport'), liveFacet('ip', 'client'), liveFacet('company', 'company'),
    liveFacet('dnssec', "CASE WHEN dnssec = 1 THEN 'yes' ELSE 'no' END", " AND status != 'blocked'"),
    liveFacet('upstream', "CASE WHEN cached = 1 THEN 'cache' WHEN upstream = '' THEN 'local' ELSE upstream END", " AND status != 'blocked'"),
  ];

  const results = (await env.DB.batch([
    env.DB.prepare(seriesSql).bind(rolledFrom, rolledTo, ...f.args, ...liveArgs),
    env.DB.prepare(`${dCte} SELECT domain, SUM(n) c FROM d WHERE status != 'blocked' GROUP BY domain ORDER BY c DESC LIMIT 50`).bind(...dArgs),
    env.DB.prepare(`${dCte} SELECT domain, SUM(n) c, MAX(reason) r FROM d WHERE status = 'blocked' GROUP BY domain ORDER BY c DESC LIMIT 50`).bind(...dArgs),
    env.DB.prepare(`${dCte} SELECT root, SUM(n) c FROM d WHERE status != 'blocked' GROUP BY root ORDER BY c DESC LIMIT 50`).bind(...dArgs),
    env.DB.prepare(`${dCte} SELECT domain, SUM(n) c, MAX(reason) r FROM d WHERE status = 'allowed' GROUP BY domain ORDER BY c DESC LIMIT 20`).bind(...dArgs),
    env.DB.prepare(`${dCte} SELECT reason, SUM(n) c FROM d WHERE status = 'blocked' GROUP BY reason`).bind(...dArgs),
    ...facetStatements,
  ])).map((r) => r.results);
  const [seriesRows, resolved, blocked, roots, allowed, reasonRows] = results;
  const facetRows = results.slice(6).flat();

  const buckets = e.map((t) => ({ t, queries: 0, blocked: 0 }));
  const totals = new Counter();
  const perDevice = new Map();
  for (const { slot, device: dev, status, n } of seriesRows) {
    const i = bisectRight(e, slot) - 1;
    if (i < 0) continue;
    buckets[i].queries += n;
    totals.add('queries', n);
    totals.add(status, n);
    const key = fold(dev);
    const d = perDevice.get(key) || { queries: 0, blocked: 0 };
    d.queries += n;
    if (status === 'blocked') {
      buckets[i].blocked += n;
      d.blocked += n;
    }
    perDevice.set(key, d);
  }
  const reasons = new Counter();
  for (const { reason, c } of reasonRows) for (const label of (reason || 'Other').split(', ')) reasons.add(label, c);
  const facets = {};
  for (const row of facetRows) {
    const name = row.facet;
    (facets[name] ||= new Counter()).add(row.value, row.n);
  }
  const ranked = (counter, limit = 50) => (counter ? counter.top(limit).map(([name, count]) => ({ name, count })) : []);
  const ipCounter = facets.ip || new Counter();
  return {
    totals: { queries: totals.get('queries') || 0, blocked: totals.get('blocked') || 0, allowed: totals.get('allowed') || 0 },
    series: buckets,
    resolved: resolved.map((r) => ({ name: r.domain, count: r.c })),
    blocked: blocked.map((r) => ({ name: r.domain, count: r.c, reason: r.r })),
    allowed: allowed.map((r) => ({ name: r.domain, count: r.c, reason: r.r })),
    roots: roots.map((r) => ({ name: r.root, count: r.c })),
    reasons: ranked(reasons, 20),
    devices: [...perDevice.entries()].map(([key, v]) => ({ key, name: deviceLabel(key), count: v.queries, blocked: v.blocked }))
      .sort((a, b) => b.count - a.count).slice(0, 50),
    ips: ipCounter.top(50).map(([ip, count]) => ({ name: ip, device: deviceLabel(fold(`ip:${ip}`), true) || '', count })),
    companies: (facets.company ? facets.company.top(100) : []).map(([id, count]) => ({ id, name: companyName(id), count })),
    transport: ranked(facets.transport),
    dnssec: { yes: facets.dnssec?.get('yes') || 0, no: facets.dnssec?.get('no') || 0 },
    types: ranked(facets.type, 20),
    upstreams: ranked(facets.upstream, 20),
    range: rangeKey,
    since,
    until: Math.floor(now),
    bucket,
  };
}

export async function deviceActivity(env, hours = 24) {
  const since = Math.floor(Date.now() / 1000) - hours * 3600;
  const m = await marks(env);
  const liveFrom = Math.max(since, m.wm) * 1000;
  const { results } = await env.DB.prepare(`SELECT device, status, SUM(n) n, MAX(last) last FROM (
      SELECT device, status, n, slot AS last FROM series WHERE slot >= ? AND slot < ?
      UNION ALL
      SELECT device, status, COUNT(*), MAX(ts) / 1000 FROM logs WHERE ts >= ? AND ${NOT_CHECK} GROUP BY device, status
    ) GROUP BY device, status`).bind(since, m.wm, liveFrom).all();
  const out = {};
  for (const r of results) {
    const item = (out[r.device] ||= { queries: 0, blocked: 0, last: 0 });
    item.queries += r.n;
    if (r.status === 'blocked') item.blocked += r.n;
    item.last = Math.max(item.last, r.last || 0);
  }
  return out;
}

// --- the log page -------------------------------------------------------------------

function item(row) {
  const parse = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return [];
    }
  };
  return {
    id: row.id,
    time: new Date(row.ts).toISOString(),
    ts: row.ts / 1000,
    domain: row.domain,
    root: row.root,
    type: row.type,
    client: row.client,
    device: row.device,
    device_name: row.device_name || row.client,
    profile: row.profile,
    status: row.status,
    reason: row.reason,
    transport: row.transport,
    dnssec: Boolean(row.dnssec),
    cached: Boolean(row.cached),
    elapsed: Math.round(row.elapsed * 100) / 100,
    upstream: row.upstream,
    rcode: row.rcode,
    answer: parse(row.answer),
    rules: parse(row.rules),
  };
}

export function collapse(items) {
  const out = [];
  for (const it of items) {
    const prev = out.at(-1);
    if (prev && prev.domain === it.domain && prev.client === it.client && prev.status === it.status && Math.abs(prev.ts - it.ts) < 2) {
      prev.types ||= [prev.type];
      if (!prev.types.includes(it.type)) prev.types.push(it.type);
      continue;
    }
    out.push(it);
  }
  return out;
}

export async function readLogs(env, { profile = '', device = '', search = '', status = '', raw = false, cursor = '', limit = 100 } = {}) {
  let sql = 'SELECT * FROM logs WHERE 1 = 1';
  const args = [];
  if (profile) {
    sql += ' AND profile = ?';
    args.push(profile);
  }
  if (device) {
    if (device.startsWith('ip:')) {
      sql += ' AND (device = ? OR client = ?)';
      args.push(device, device.slice(3));
    } else {
      sql += ' AND device = ?';
      args.push(device);
    }
  }
  if (status) {
    sql += ' AND status = ?';
    args.push(status);
  }
  if (search) {
    sql += " AND (domain LIKE ? ESCAPE '\\' OR client = ?)";
    args.push(`%${search.replace(/[\\%_]/g, (c) => '\\' + c)}%`, search);
  }
  if (!raw) sql += " AND domain NOT LIKE '%.arpa' AND domain != ''";
  const before = Number.parseInt(cursor, 10);
  if (before > 0) {
    sql += ' AND id < ?';
    args.push(before);
  }
  sql += ' ORDER BY id DESC LIMIT ?';
  args.push(limit + 1);
  const { results } = await env.DB.prepare(sql).bind(...args).all();
  const more = results.length > limit;
  const rows = results.slice(0, limit).map(item);
  const next = more ? String(rows.at(-1).id) : null;
  return { items: raw ? rows : collapse(rows), cursor: next };
}

export async function findCheck(env, nonce) {
  const row = await env.DB.prepare('SELECT * FROM logs WHERE ts > ? AND domain LIKE ? ORDER BY id DESC LIMIT 1')
    .bind(Date.now() - 600_000, `${nonce}.%`).first();
  return row ? item(row) : null;
}
