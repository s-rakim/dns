// The same catalog the Docker console reads (console/catalog/*.json), bundled
// into the Worker. Lists the user adds by URL live in the state and are merged
// in per request.

import listsDoc from '../../console/catalog/lists.json' with { type: 'json' };
import providersDoc from '../../console/catalog/providers.json' with { type: 'json' };
import companiesDoc from '../../console/catalog/companies.json' with { type: 'json' };

export const LISTS = listsDoc.lists;
export const NATIVES = listsDoc.natives;
export const SECURITY = listsDoc.security;
export const CATEGORIES = listsDoc.categories;
export const BUILTIN_DOMAINS = listsDoc.builtin_domains || {};
export const BYPASS = listsDoc.bypass || {};
export const DISGUISED = listsDoc.disguised_trackers || {};
export const AFFILIATE = listsDoc.affiliate || {};
export const DEFAULT_BLOCKLISTS = (listsDoc.default_profile || {}).privacy_blocklists || [];
export const PROVIDERS = providersDoc.providers;

// Entries from the Docker version's list that read differently here.
const NOT_HERE = new Set(['Log storage location and sharing', 'Linked IP and per-profile DoH/DoT addresses', 'Anonymized EDNS Client Subnet']);

// What a Worker can't do on top of what the Docker version can't.
const SERVERLESS_GAPS = [
  { area: 'Settings', name: 'Log storage location and sharing', why: 'Logs live in the D1 database in your own Cloudflare account, in whatever region Cloudflare placed it. You can\'t pick a country, and there is no sharing with other accounts.' },
  { area: 'Setup', name: 'Linked IP', why: 'Not needed: devices reach the Worker by its DoH link or through the relay, never by their public IP.' },
  { area: 'Setup', name: 'DNS-over-TLS endpoint (Android Private DNS)', why: 'Workers only answer HTTPS, so there is no DoT hostname to give Android. Phones on your tailnet go through the relay instead.' },
  { area: 'Setup', name: 'Plain DNS on port 53', why: 'Same reason. The relay is the piece that speaks plain DNS to your tailnet and DoH to the Worker.' },
  { area: 'Settings', name: 'DNS-over-QUIC and DNSCrypt upstreams', why: 'A Worker can open HTTPS and TCP connections, not QUIC or UDP. Those upstream addresses are skipped; DoH, DoT and plain TCP work.' },
];

const byId = (items) => Object.fromEntries(items.map((x) => [x.id, x]));
const NATIVE_BY_ID = byId(NATIVES);
const CATEGORY_BY_ID = byId(CATEGORIES);
const PROVIDER_BY_ID = byId(PROVIDERS);
const BASE_LISTS = byId(LISTS);

export function listById(state, id) {
  if (BASE_LISTS[id]) return BASE_LISTS[id];
  return (state?.custom_lists || []).find((c) => c.id === id) || null;
}

export function allLists(state) {
  return [...LISTS, ...(state?.custom_lists || [])];
}

export const native = (id) => NATIVE_BY_ID[id] || null;
export const category = (id) => CATEGORY_BY_ID[id] || null;
export const provider = (id) => PROVIDER_BY_ID[id] || null;

export function categoryAllowsRecreation(id) {
  const cat = CATEGORY_BY_ID[id] || {};
  return !cat.lists && !cat.domains && !cat.engine;
}

export function upstreamsFor(upstream) {
  if (!upstream) return [];
  if (upstream.provider === 'custom') return (upstream.custom || []).filter(Boolean);
  const prov = PROVIDER_BY_ID[upstream.provider];
  if (!prov) return [];
  const variant = prov.variants.find((v) => v.id === upstream.variant) || prov.variants[0];
  const params = upstream.params || {};
  const specs = byId(prov.params || []);
  const out = [];
  for (const template of variant.upstreams) {
    let value = template;
    for (const [, name] of template.matchAll(/\{(\w+)\}/g)) {
      const given = String(params[name] ?? '').trim();
      const pattern = specs[name]?.pattern;
      if (!given || (pattern && !new RegExp(`^(?:${pattern})$`).test(given))) {
        value = '';
        break;
      }
      value = value.replace(`{${name}}`, given);
    }
    if (value) out.push(value);
  }
  return out;
}

export function publicCatalog(state) {
  return {
    lists: allLists(state).map((item) => {
      const out = {};
      for (const k of ['id', 'name', 'source', 'group', 'kind', 'format', 'homepage', 'description', 'urls']) out[k] = item[k] ?? null;
      return out;
    }),
    natives: NATIVES,
    security: SECURITY,
    categories: CATEGORIES.map((c) => ({ ...c, recreation: categoryAllowsRecreation(c.id) })),
    providers: PROVIDERS,
    not_available: [...(listsDoc.not_available || []).filter((x) => !NOT_HERE.has(x.name)), ...SERVERLESS_GAPS],
    builtin_domains: BUILTIN_DOMAINS,
  };
}

// Big Tech share in analytics
const COMPANY_NAMES = { other: 'Everything else' };
const COMPANY_OWNER = new Map();
for (const company of companiesDoc.companies || []) {
  COMPANY_NAMES[company.id] = company.name;
  for (const domain of company.domains || []) COMPANY_OWNER.set(domain.toLowerCase(), company.id);
}

export function companyOf(name) {
  const labels = name.toLowerCase().replace(/\.$/, '').split('.');
  for (let i = labels.length - 1; i >= 0; i--) {
    const hit = COMPANY_OWNER.get(labels.slice(i).join('.'));
    if (hit) return hit;
  }
  return 'other';
}

export const companyName = (id) => COMPANY_NAMES[id] || id;
