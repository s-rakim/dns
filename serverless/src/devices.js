// Which device a query came from, and which profile that device uses.
//
// Two kinds of devices show up here:
//   tailnet  reported by the relay, which reads them from tailscaled; the
//            relay tells us each query's tailnet address, so the Docker
//            version's rules (by hand, by tag, by owner) all still work
//   doh      a device that talks DoH to the Worker directly; its link names
//            the profile and, optionally, the device
// plus devices you add by IP, for a relay that also answers your LAN.

import { getKv, setKv } from './store.js';

const ONLINE_MS = 10 * 60 * 1000;

export function profileFor(dev, state) {
  const profiles = state.profiles;
  const defaultId = state.settings.default_profile;
  const ordered = Object.values(profiles).sort((a, b) => (a.id !== defaultId) - (b.id !== defaultId) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  for (const p of ordered) {
    if (p.assign.devices.includes(dev.key) || dev.ips.some((ip) => p.assign.devices.includes(ip))) return [p.id, 'device'];
  }
  if (dev.source === 'doh' && profiles[dev.link_profile]) return [dev.link_profile, 'link'];
  for (const p of ordered) {
    if ((dev.tags || []).some((t) => p.assign.tags.includes(t))) return [p.id, 'tag'];
  }
  for (const p of ordered) {
    if (dev.user && p.assign.users.includes(dev.user)) return [p.id, 'user'];
  }
  return [defaultId, 'default'];
}

function fromRow(r) {
  const parse = (t) => {
    try {
      return JSON.parse(t);
    } catch {
      return [];
    }
  };
  const lastMs = Number(r.last_seen) || 0;
  return {
    key: r.key,
    name: r.name,
    ips: parse(r.ips),
    dns_name: r.dns_name,
    os: r.os,
    user: r.user,
    tags: parse(r.tags),
    online: r.source === 'doh' ? Date.now() - lastMs < ONLINE_MS : Boolean(r.online),
    last_seen: lastMs ? new Date(lastMs).toISOString() : '',
    self: Boolean(r.is_self),
    source: r.source,
    link_profile: r.profile,
  };
}

let memo = null; // { at, rev, devices, index }

export async function loadDevices(env, state, { fresh = false } = {}) {
  if (!fresh && memo && memo.revision === state.revision && Date.now() - memo.at < 30_000) return memo;
  const { results } = await env.DB.prepare('SELECT * FROM devices ORDER BY source, name').all();
  const devices = results.map(fromRow);
  const known = new Set(devices.flatMap((d) => d.ips));
  for (const [key, dev] of Object.entries(state.devices)) {
    if (dev.manual && !dev.ips.some((ip) => known.has(ip))) {
      devices.push({ key, name: dev.name || dev.ips[0], ips: dev.ips, dns_name: '', os: '', user: '', tags: [], online: false,
        last_seen: '', self: false, source: 'manual' });
    }
  }
  for (const d of devices) {
    const extra = state.devices[d.key] || {};
    d.nickname = extra.nickname || '';
    d.label = d.nickname || d.name;
    [d.profile, d.assigned_by] = profileFor(d, state);
  }
  const index = new Map();
  for (const d of devices) for (const ip of d.ips) if (!index.has(ip)) index.set(ip, { key: d.key, name: d.label, profile: d.profile });
  memo = { at: Date.now(), revision: state.revision, devices, index };
  return memo;
}

export function forgetDevices() {
  memo = null;
}

// The relay sends the whole tailnet every minute; only write when it changed.
export async function relayReport(env, report) {
  const devices = (Array.isArray(report.devices) ? report.devices : []).slice(0, 2000).map((d) => ({
    key: String(d.key || '').slice(0, 80),
    name: String(d.name || '').slice(0, 80),
    ips: (Array.isArray(d.ips) ? d.ips : []).map(String).slice(0, 8),
    dns_name: String(d.dns_name || '').slice(0, 200),
    os: String(d.os || '').slice(0, 40),
    user: String(d.user || '').slice(0, 120),
    tags: (Array.isArray(d.tags) ? d.tags : []).map(String).slice(0, 20),
    online: d.online ? 1 : 0,
    is_self: d.self ? 1 : 0,
    last_seen: Date.parse(d.last_seen || '') || 0,
  })).filter((d) => d.key && d.ips.length);
  const digest = JSON.stringify(devices.map((d) => [d.key, d.name, d.ips, d.dns_name, d.os, d.user, d.tags, d.online, d.is_self]));
  const prev = await getKv(env, 'relay', {});
  const info = {
    at: Date.now(),
    version: String(report.version || '').slice(0, 20),
    name: String(report.self?.name || '').slice(0, 80),
    dns_name: String(report.self?.dns_name || '').slice(0, 200),
    ips: (report.self?.ips || []).map(String).slice(0, 4),
    tailnet: String(report.tailnet || '').slice(0, 120),
    listen: (report.listen || []).map(String).slice(0, 8),
    digest,
  };
  const changed = digest !== prev.digest;
  if (changed || Date.now() - (prev.devices_at || 0) > 15 * 60 * 1000) {
    const stmts = [env.DB.prepare("DELETE FROM devices WHERE source = 'tailnet'")];
    for (const d of devices) {
      stmts.push(env.DB.prepare(`INSERT INTO devices (key, name, ips, dns_name, os, user, tags, online, is_self, source, last_seen)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'tailnet', ?)
        ON CONFLICT(key) DO UPDATE SET name = excluded.name, ips = excluded.ips, dns_name = excluded.dns_name, os = excluded.os,
          user = excluded.user, tags = excluded.tags, online = excluded.online, is_self = excluded.is_self, source = 'tailnet',
          last_seen = excluded.last_seen`)
        .bind(d.key, d.name, JSON.stringify(d.ips), d.dns_name, d.os, d.user, JSON.stringify(d.tags), d.online, d.is_self, d.last_seen));
    }
    await env.DB.batch(stmts);
    info.devices_at = Date.now();
    forgetDevices();
  } else {
    info.devices_at = prev.devices_at;
  }
  // the heartbeat itself is cheap to write but there's no need to do it every minute
  if (changed || Date.now() - (prev.at || 0) > 5 * 60 * 1000 || info.devices_at !== prev.devices_at) await setKv(env, 'relay', info);
  return { ok: true, devices: devices.length, changed };
}

export async function relayStatus(env) {
  const info = await getKv(env, 'relay', null);
  if (!info) return { connected: false, seen: null, error: 'No relay has checked in yet.' };
  const fresh = Date.now() - info.at < 12 * 60 * 1000;
  return {
    connected: fresh,
    seen: info.at / 1000,
    name: info.name,
    dns_name: info.dns_name,
    ips: info.ips,
    tailnet: info.tailnet,
    listen: info.listen,
    version: info.version,
    error: fresh ? '' : 'The relay hasn\'t checked in for a while. Is it running?',
  };
}

const seen = new Map(); // device key -> last write

export function dohDeviceKey(endpoint, name) {
  return `doh:${endpoint.slice(0, 6)}:${name}`;
}

export async function noteDohDevice(env, key, name, profileId) {
  const last = seen.get(key) || 0;
  if (Date.now() - last < 5 * 60 * 1000) return;
  seen.set(key, Date.now());
  await env.DB.prepare(`INSERT INTO devices (key, name, source, profile, last_seen) VALUES (?, ?, 'doh', ?, ?)
    ON CONFLICT(key) DO UPDATE SET name = excluded.name, profile = excluded.profile, last_seen = excluded.last_seen`)
    .bind(key, name, profileId, Date.now()).run();
  if (!last) forgetDevices();
}

export async function forgetDevice(env, key) {
  await env.DB.prepare("DELETE FROM devices WHERE key = ? AND source = 'doh'").bind(key).run();
  forgetDevices();
}
