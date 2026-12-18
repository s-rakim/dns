// Sending what passed the filter to the profile's DNS provider.
//
// A Worker can speak DoH (fetch) and plain TCP or TLS (cloudflare:sockets),
// so https://, tls:// and plain/tcp:// addresses work. quic:// and sdns://
// are skipped; if nothing usable is left, Quad9 over DoH takes over.

import { agedCopy, parseResponse, withId } from './dns.js';

export const FALLBACK = 'https://dns.quad9.net/dns-query';
const TIMEOUT_MS = 4000;

export function usable(address) {
  const a = String(address).trim();
  if (a.startsWith('https://')) return { kind: 'doh', url: a, label: a };
  if (a.startsWith('tls://')) {
    const { host, port } = hostPort(a.slice(6), 853);
    return host ? { kind: 'tls', host, port, label: a } : null;
  }
  if (a.startsWith('tcp://')) {
    const { host, port } = hostPort(a.slice(6), 53);
    return host ? { kind: 'tcp', host, port, label: a } : null;
  }
  if (a.startsWith('udp://')) {
    const { host, port } = hostPort(a.slice(6), 53);
    return host ? { kind: 'tcp', host, port, label: a } : null; // same server, over TCP
  }
  if (/^[\d.]+(:\d+)?$/.test(a) || /^\[?[0-9a-f:]+\]?(:\d+)?$/i.test(a)) {
    const { host, port } = hostPort(a, 53);
    return host ? { kind: 'tcp', host, port, label: a } : null;
  }
  return null;
}

function hostPort(text, defPort) {
  const t = text.replace(/\/.*$/, '');
  let m = /^\[([0-9a-f:]+)\](?::(\d+))?$/i.exec(t);
  if (m) return { host: m[1], port: Number(m[2] || defPort) };
  if ((t.match(/:/g) || []).length > 1) return { host: t, port: defPort }; // bare IPv6
  m = /^([^:]+)(?::(\d+))?$/.exec(t);
  return m ? { host: m[1], port: Number(m[2] || defPort) } : {};
}

async function viaDoh(up, query) {
  const res = await fetch(up.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/dns-message', Accept: 'application/dns-message' },
    body: query,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function viaSocket(up, query) {
  const { connect } = await import('cloudflare:sockets');
  const socket = connect({ hostname: up.host, port: up.port }, { secureTransport: up.kind === 'tls' ? 'on' : 'off', allowHalfOpen: false });
  const timer = setTimeout(() => socket.close().catch(() => {}), TIMEOUT_MS);
  try {
    const writer = socket.writable.getWriter();
    const framed = new Uint8Array(query.length + 2);
    framed[0] = query.length >> 8;
    framed[1] = query.length & 0xff;
    framed.set(query, 2);
    await writer.write(framed);
    writer.releaseLock();
    const reader = socket.readable.getReader();
    let buf = new Uint8Array(0);
    for (;;) {
      const { value, done } = await reader.read();
      if (value) {
        const next = new Uint8Array(buf.length + value.length);
        next.set(buf);
        next.set(value, buf.length);
        buf = next;
      }
      if (buf.length >= 2) {
        const len = (buf[0] << 8) | buf[1];
        if (buf.length >= len + 2) return buf.slice(2, len + 2);
      }
      if (done) throw new Error('connection closed early');
    }
  } finally {
    clearTimeout(timer);
    socket.close().catch(() => {});
  }
}

async function ask(up, query) {
  const started = Date.now();
  const bytes = up.kind === 'doh' ? await viaDoh(up, query) : await viaSocket(up, query);
  parseResponse(bytes); // throws on garbage
  return { bytes, upstream: up.label, elapsed: Date.now() - started };
}

function shuffle(items) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Ask the upstreams; returns { bytes, upstream, elapsed }. query must have id 0.
export async function exchange(addresses, query, mode = 'load_balance') {
  let ups = addresses.map(usable).filter(Boolean);
  if (!ups.length) ups = [usable(FALLBACK)];
  if (mode === 'parallel' || mode === 'fastest_addr') {
    return Promise.any(ups.map((up) => ask(up, query))).catch((err) => {
      throw new Error(err.errors?.map((e) => e.message).join('; ') || 'no upstream answered');
    });
  }
  const errors = [];
  for (const up of shuffle(ups)) {
    try {
      return await ask(up, query);
    } catch (err) {
      errors.push(`${up.label}: ${err.message || err}`);
    }
  }
  throw new Error(errors.join('; '));
}

export async function testUpstream(address, query) {
  const up = usable(address);
  if (!up) return "this kind of address can't be used from a Worker (only https://, tls:// and plain or tcp:// servers)";
  try {
    const r = await ask(up, query);
    const res = parseResponse(r.bytes);
    if (res.rcode !== 0) return `answered ${res.rcodeName}`;
    return 'OK';
  } catch (err) {
    return String(err.message || err);
  }
}

// --- answer cache -----------------------------------------------------------
// A small per-isolate cache. Workers get recycled often, so this mostly
// helps with bursts (a page load asks for the same few names many times).

const MAX_ENTRIES = 4000;
const answers = new Map(); // key -> { bytes, storedAt, ttl, upstream }

export function cacheKey(addresses, q) {
  return `${addresses.join(',')}|${q.qtype}|${q.edns?.do ? 1 : 0}|${q.cd ? 1 : 0}|${q.name}`;
}

export function cacheGet(key, { optimistic = false } = {}) {
  const hit = answers.get(key);
  if (!hit) return null;
  const age = Math.floor((Date.now() - hit.storedAt) / 1000);
  if (age < hit.ttl) return { bytes: agedCopy(hit.bytes, age), upstream: hit.upstream, stale: false };
  if (optimistic && age < hit.ttl + 3600) return { bytes: staleCopy(hit.bytes, 30), upstream: hit.upstream, stale: true };
  answers.delete(key);
  return null;
}

export function cachePut(key, bytes, upstream, { boost = false } = {}) {
  let res;
  try {
    res = parseResponse(bytes);
  } catch {
    return;
  }
  if (res.tc || (res.rcode !== 0 && res.rcode !== 3)) return;
  let ttl = res.minTtl;
  if (res.rcode === 3 || !res.answers.length) ttl = Math.min(ttl || 60, 300);
  if (boost) ttl = Math.max(ttl, 300);
  ttl = Math.min(ttl, 86400);
  if (ttl <= 0) return;
  answers.delete(key);
  answers.set(key, { bytes: withId(bytes, 0), storedAt: Date.now(), ttl, upstream });
  while (answers.size > MAX_ENTRIES) answers.delete(answers.keys().next().value);
}

export function staleCopy(bytes, ttl = 30) {
  // every TTL set to a short value while a fresh answer is fetched
  const res = parseResponse(bytes);
  const out = new Uint8Array(bytes);
  const view = new DataView(out.buffer);
  for (const r of [...res.answers, ...res.authority]) view.setUint32(r.ttlOffset, ttl);
  return out;
}
