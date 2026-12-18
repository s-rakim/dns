// mydns as a Cloudflare Worker.
//
//   /dns-query/<link>[/<device>]   DNS-over-HTTPS for one profile (RFC 8484)
//   /relay/dns-query               DNS from the tailnet relay, tagged with the device's address
//   /relay/devices                 the relay's view of the tailnet, once a minute
//   /api/*                         the dashboard's API
//   everything else                the dashboard (console/static)
//
// A cron trigger keeps lists fresh and folds logs into analytics.

import { Api } from './api.js';
import { rollup, writeLog } from './analytics.js';
import { DnsError, parseQuery, parseResponse } from './dns.js';
import { dohDeviceKey, loadDevices, noteDohDevice, relayReport } from './devices.js';
import { CHECK_DOMAIN, logRow, resolve } from './filter.js';
import { loadMeta, refreshLists } from './lists.js';
import { loadServices, refreshServices, SERVICES_MAX_AGE } from './services.js';
import { loadState, setKv } from './store.js';

const DNS_TYPE = 'application/dns-message';
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; "
  + `img-src 'self' data: http://*.${CHECK_DOMAIN} https://*.${CHECK_DOMAIN}; `
  + "font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

export async function maintain(env, { listsOnly = false, force = null, budgetMs = 20_000 } = {}) {
  const started = Date.now();
  let error = '';
  try {
    if (!listsOnly) {
      await refreshServices(env, { ifOlderThan: SERVICES_MAX_AGE }).catch((e) => {
        error = `service catalog: ${e.message || e}`;
      });
    }
    const state = await loadState(env, { fresh: true });
    const services = await loadServices(env);
    await refreshLists(env, state, services, { force, budgetMs });
    if (!listsOnly) await rollup(env, state);
  } catch (err) {
    error = String(err.message || err);
    console.error('maintenance failed', err?.stack || err);
  }
  await setKv(env, 'maintenance', { at: Date.now() / 1000, took: Date.now() - started, error }).catch(() => {});
}

async function readDnsMessage(request, url) {
  if (request.method === 'GET') {
    const param = url.searchParams.get('dns');
    if (!param) throw new DnsError('missing dns parameter');
    const bin = atob(param.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (param.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  }
  if (request.method === 'POST') {
    const type = (request.headers.get('Content-Type') || '').split(';')[0].trim();
    if (type !== DNS_TYPE) throw new DnsError('expected application/dns-message');
    const body = new Uint8Array(await request.arrayBuffer());
    if (body.length > 4096) throw new DnsError('query too large');
    return body;
  }
  throw new DnsError('method');
}

function dnsResponse(bytes) {
  let maxAge = 0;
  try {
    maxAge = Math.min(parseResponse(bytes).minTtl, 300);
  } catch {
    // fine, don't cache
  }
  return new Response(bytes, {
    headers: { 'Content-Type': DNS_TYPE, 'Cache-Control': `max-age=${maxAge}`, 'Access-Control-Allow-Origin': '*' },
  });
}

const DEVICE_NAME_RE = /[^A-Za-z0-9 ._'-]/g;

// who is asking, and which profile applies
async function identify(env, state, { endpoint, deviceName, relayIp, clientIp = '' }) {
  if (relayIp !== undefined) {
    const { index } = await loadDevices(env, state);
    const who = index.get(relayIp);
    const profile = state.profiles[who?.profile] || state.profiles[state.settings.default_profile];
    return { profile, who: { ip: relayIp, device: who?.key || '', name: who?.name || relayIp, transport: 'tailnet' } };
  }
  const profile = Object.values(state.profiles).find((p) => p.endpoint === endpoint);
  if (!profile) return null;
  if (!deviceName) return { profile, who: { ip: clientIp, device: `doh:${endpoint.slice(0, 6)}`, name: `${profile.name} (no device name)`, transport: 'doh' } };
  const key = dohDeviceKey(endpoint, deviceName);
  // a device picked by hand on the Devices page wins over its link
  const { devices } = await loadDevices(env, state);
  const known = devices.find((d) => d.key === key);
  const chosen = known && state.profiles[known.profile] ? state.profiles[known.profile] : profile;
  return { profile: chosen, linkProfile: profile, who: { ip: clientIp, device: key, name: known?.label || deviceName, transport: 'doh' }, newDevice: !known };
}

async function handleDns(request, env, ctx, url, target) {
  let q;
  try {
    q = parseQuery(await readDnsMessage(request, url));
  } catch (err) {
    return new Response(err instanceof DnsError ? `Bad DNS request: ${err.message}` : 'Bad DNS request', { status: 400 });
  }
  const [state, services, meta] = await Promise.all([loadState(env), loadServices(env, { allowFetch: false }), loadMeta(env)]);
  const id = await identify(env, state, target);
  if (!id) return new Response('Unknown link. Copy it again from the Setup page.', { status: 404 });
  const { bytes, log } = await resolve(env, { state, services, meta }, id.profile, q, (p) => ctx.waitUntil(p));
  if (id.profile.settings.logs) {
    ctx.waitUntil(writeLog(env, logRow(log, id.who, id.profile.id, state.settings)).catch((e) => console.warn('log write failed', e)));
  }
  if (target.deviceName) {
    ctx.waitUntil(noteDohDevice(env, id.who.device, target.deviceName, id.linkProfile.id).catch(() => {}));
  }
  return dnsResponse(bytes);
}

function relayAuthorized(request, env) {
  const key = env.MYDNS_RELAY_KEY;
  if (!key) return false;
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (given.length !== key.length) return false;
  let diff = 0;
  for (let i = 0; i < key.length; i++) diff |= given.charCodeAt(i) ^ key.charCodeAt(i);
  return diff === 0;
}

async function staticAsset(request, env) {
  const res = await env.ASSETS.fetch(request);
  const out = new Response(res.body, res);
  out.headers.set('Content-Security-Policy', CSP);
  out.headers.set('X-Content-Type-Options', 'nosniff');
  out.headers.set('Referrer-Policy', 'no-referrer');
  out.headers.set('X-Frame-Options', 'DENY');
  out.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  return out;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/dns-query' || path.startsWith('/dns-query/')) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' } });
      }
      const [, , endpoint = '', rawDevice = ''] = path.split('/');
      if (!/^[a-z0-9]{12,32}$/.test(endpoint)) return new Response('This DoH address needs the link from the Setup page.', { status: 404 });
      let deviceName = '';
      try {
        deviceName = decodeURIComponent(rawDevice).replace(/--/g, ' ').replace(DEVICE_NAME_RE, '').trim().slice(0, 40);
      } catch {
        deviceName = '';
      }
      const clientIp = request.headers.get('CF-Connecting-IP') || '';
      return handleDns(request, env, ctx, url, { endpoint, deviceName, clientIp });
    }

    if (path.startsWith('/relay/')) {
      if (!relayAuthorized(request, env)) return new Response('Wrong or missing relay key.', { status: 401 });
      if (path === '/relay/dns-query' && request.method === 'POST') {
        const ip = (request.headers.get('X-Mydns-Client') || '').trim().slice(0, 64);
        return handleDns(request, env, ctx, url, { relayIp: ip });
      }
      if (path === '/relay/devices' && request.method === 'POST') {
        const report = await request.json().catch(() => null);
        if (!report) return new Response('Expected JSON.', { status: 400 });
        return Response.json(await relayReport(env, report));
      }
      return new Response('Not found.', { status: 404 });
    }

    if (path.startsWith('/api/')) {
      return new Api(env, ctx, maintain).handle(request);
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed.', { status: 405 });
    return staticAsset(request, env);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(maintain(env, { budgetMs: 20_000 }));
  },
};
