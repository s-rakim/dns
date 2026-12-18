// Apps and sites for parental control: AdGuard's service catalog, the same
// one AdGuard Home ships. Cached in R2 and refreshed once a day.

import { parseServiceRule, suffixes } from './rules.js';

const SOURCE = 'https://raw.githubusercontent.com/AdguardTeam/HostlistsRegistry/main/assets/services.json';
const KEY = 'meta/services.json';
const MAX_AGE = 86400 * 1000;

let memo = null; // { at, data }

function compile(doc) {
  const list = [];
  const byId = new Map();
  for (const svc of doc.blocked_services || []) {
    const rules = [];
    for (const raw of svc.rules || []) {
      const rule = parseServiceRule(raw);
      if (rule) rules.push(rule.kind === 'regex' ? { ...rule, re: new RegExp(rule.value) } : rule);
    }
    const item = { id: svc.id, name: svc.name || svc.id, group: svc.group || svc.group_id || '', icon: svc.icon_svg || '', rules };
    list.push(item);
    byId.set(svc.id, item);
  }
  list.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  const groups = (doc.groups || []).map((g) => g.id).filter(Boolean);
  return { list, byId, groups };
}

export async function loadServices(env, { allowFetch = true } = {}) {
  if (memo && Date.now() - memo.at < 3600_000) return memo.data;
  let doc = null;
  const obj = await env.LISTS.get(KEY);
  if (obj) doc = await obj.json().catch(() => null);
  if (!doc && allowFetch) doc = await refreshServices(env).catch(() => null);
  const data = compile(doc || {});
  if (doc) memo = { at: Date.now(), data };
  return data;
}

export async function refreshServices(env, { ifOlderThan = 0 } = {}) {
  if (ifOlderThan) {
    const head = await env.LISTS.head(KEY);
    if (head && Date.now() - head.uploaded.getTime() < ifOlderThan) return null;
  }
  const res = await fetch(SOURCE, { headers: { 'User-Agent': 'mydns/0.2' }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`service catalog: HTTP ${res.status}`);
  const doc = await res.json();
  if (!Array.isArray(doc.blocked_services) || !doc.blocked_services.length) throw new Error('service catalog looks empty');
  await env.LISTS.put(KEY, JSON.stringify(doc), { httpMetadata: { contentType: 'application/json' } });
  memo = { at: Date.now(), data: compile(doc) };
  return doc;
}

export const SERVICES_MAX_AGE = MAX_AGE;

// Does any rule of this service cover the name?
export function serviceMatches(svc, name) {
  for (const rule of svc.rules) {
    let hit = false;
    if (rule.kind === 'exact') hit = name === rule.value;
    else if (rule.kind === 'domain') hit = name === rule.value || name.endsWith('.' + rule.value);
    else hit = rule.re.test(name);
    if (!hit) continue;
    if (rule.denyallow.length && suffixes(name).some((s) => rule.denyallow.includes(s))) continue;
    return true;
  }
  return false;
}

// The dashboard expects icons base64-encoded, the way AdGuard Home's API sends them.
function base64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function publicServices(services) {
  return services.list.map((s) => ({ id: s.id, name: s.name, group: s.group, icon: s.icon ? base64(s.icon) : '' }));
}
