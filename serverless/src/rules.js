// Reading filter lists, the same way the Docker console does (console/mydns/rules.py),
// but producing plain match entries instead of AdGuard Home rule text.
//
// A list line becomes zero or more entries:
//   { kind: 'domain', value: 'ads.example', allow: false, important: false }
//   { kind: 'regex',  value: '(^|\\.)xn--', allow: false, important: false, text: '/.../' }
// "domain" means the name and everything under it, which is what ||name^ says.

const WHOLE_DOMAIN_MODIFIERS = new Set(['important', 'all', 'document', 'doc', '1p', 'first-party', '3p',
  'third-party', 'popup', 'network', 'reason']);
const HOSTS_IPS = new Set(['0.0.0.0', '127.0.0.1', '::', '::1', '0', '255.255.255.255', 'fe80::1%lo0', 'ff02::1', 'ff02::2']);
const HOSTS_SKIP_NAMES = new Set(['localhost', 'localhost.localdomain', 'local', 'broadcasthost', 'ip6-localhost',
  'ip6-loopback', 'ip6-localnet', 'ip6-mcastprefix', 'ip6-allnodes', 'ip6-allrouters', 'ip6-allhosts', '0.0.0.0']);
const PATTERN_RE = /^[a-z0-9*_.-]+$/;
const DOMAIN_RE = /^(?=.{1,253}$)(?!-)([a-z0-9_-]{1,63}\.)*[a-z0-9_-]{1,63}$/;
const COSMETIC_MARKERS = ['##', '#@#', '#?#', '#$#', '#%#', '#@$#', '#@?#', '$$', '$@$'];

export function normalizeDomain(raw) {
  let value = String(raw ?? '').trim().toLowerCase();
  for (const prefix of ['https://', 'http://']) {
    if (value.startsWith(prefix)) value = value.slice(prefix.length);
  }
  if (!value.includes('::')) value = value.split('/')[0].split(':')[0];
  value = value.replace(/^\*+/, '').replace(/^\.+|\.+$/g, '');
  if (!value) return null;
  if (/[^\x00-\x7f]/.test(value)) {
    try {
      value = new URL('http://' + value).hostname;
    } catch {
      return null;
    }
  }
  return DOMAIN_RE.test(value) ? value : null;
}

export function splitModifiers(rule) {
  if (rule.startsWith('/') || rule.startsWith('@@/')) {
    const start = rule.startsWith('@@') ? 3 : 1;
    const end = rule.lastIndexOf('/');
    if (end > start) {
      const tail = rule.slice(end + 1);
      if (tail.startsWith('$')) return [rule.slice(0, end + 1), tail.slice(1).split(',').filter(Boolean)];
      if (!tail) return [rule, []];
    }
  }
  const at = rule.indexOf('$');
  if (at >= 0) return [rule.slice(0, at), rule.slice(at + 1).split(',').filter(Boolean)];
  return [rule, []];
}

function wildcardToRegex(pattern) {
  // ||ads*.example^ -> the name, or any name under it, matching the pattern
  const body = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[a-z0-9_.-]*');
  return `(^|\\.)${body}$`;
}

function entry(core, allow, important, text) {
  if (core.includes('*')) {
    return { kind: 'regex', value: wildcardToRegex(core), allow, important, text };
  }
  return { kind: 'domain', value: core, allow, important };
}

// One adblock-style token, already lowercased where it matters, to an entry or null.
function domainRule(line, dnsList) {
  const exception = line.startsWith('@@');
  const body = exception ? line.slice(2) : line;
  const [pattern, mods] = splitModifiers(body);
  let important = false;
  for (const mod of mods) {
    const name = mod.split('=')[0].trim().toLowerCase();
    if (name === 'important') important = true;
    else if (WHOLE_DOMAIN_MODIFIERS.has(name)) continue;
    else return null; // $dnstype, $dnsrewrite, $denyallow, $client... change what the rule means
  }
  if (pattern.startsWith('/') && pattern.endsWith('/') && pattern.length > 2) {
    if (!dnsList) return null;
    const source = pattern.slice(1, -1);
    try {
      new RegExp(source);
    } catch {
      return null;
    }
    return { kind: 'regex', value: source, allow: exception, important, text: line };
  }
  let core;
  if (pattern.startsWith('||')) {
    core = pattern.slice(2);
    if (core.endsWith('^|')) core = core.slice(0, -1);
    if (core.endsWith('^')) core = core.slice(0, -1);
    else if (core.endsWith('.')) core = core.slice(0, -1);
    if (!core || !PATTERN_RE.test(core) || core.replace(/[*.]/g, '') === '') return null;
  } else if (pattern.startsWith('|') || pattern.includes('/') || pattern.slice(0, -1).includes('^')) {
    return null;
  } else {
    const bare = pattern.replace(/\^+$/, '');
    if (!bare || !PATTERN_RE.test(bare) || !bare.replace(/^[*.]+|[*.]+$/g, '').includes('.')) return null;
    core = bare.replace(/^[*.]+/, '');
  }
  core = core.replace(/^\.+/, '');
  if (!core.includes('*') && !DOMAIN_RE.test(core)) return null;
  return entry(core, exception, important, line);
}

export function parseLine(raw, fmt) {
  const line = raw.trim();
  if (!line || '!#['.includes(line[0])) return [];
  if (COSMETIC_MARKERS.some((m) => line.includes(m))) return [];

  const parts = line.split('#')[0].split(/\s+/).filter(Boolean);
  if (parts.length >= 2 && HOSTS_IPS.has(parts[0])) {
    const out = [];
    for (let name of parts.slice(1)) {
      name = name.toLowerCase().replace(/^\.+|\.+$/g, '');
      if (HOSTS_SKIP_NAMES.has(name)) continue;
      const domain = normalizeDomain(name);
      if (domain && domain.includes('.')) out.push({ kind: 'domain', value: domain, allow: false, important: false });
    }
    return out;
  }
  if (parts.length !== 1) return [];

  let [pattern, mods] = splitModifiers(parts[0]);
  if (!(pattern.startsWith('/') || pattern.startsWith('@@/'))) pattern = pattern.toLowerCase();
  if (fmt === 'dns' && !mods.length && DOMAIN_RE.test(pattern) && pattern.includes('.')) {
    return [{ kind: 'domain', value: pattern, allow: false, important: false }];
  }
  const rule = domainRule(pattern + (mods.length ? '$' + mods.join(',') : ''), fmt === 'dns');
  return rule ? [rule] : [];
}

// Rules from AdGuard's service catalog: mostly ||name^, a few |exact^ and
// wildcards, and a handful of DNS modifiers.
export function parseServiceRule(raw) {
  const [pattern, mods] = splitModifiers(String(raw).trim());
  let denyallow = [];
  for (const mod of mods) {
    const [name, value = ''] = mod.split('=');
    if (name === 'denyallow') denyallow = value.split('|').map((d) => d.trim().toLowerCase()).filter(Boolean);
    else if (name === 'dnstype') return null; // only touches some record types; not worth guessing
    else if (name !== 'important' && name !== 'dnsrewrite') return null;
  }
  if (pattern.startsWith('/')) return null;
  let exact = false;
  let core;
  if (pattern.startsWith('||')) core = pattern.slice(2);
  else if (pattern.startsWith('|')) {
    core = pattern.slice(1);
    exact = true;
  } else return null;
  core = core.replace(/\^\|?$/, '').toLowerCase();
  if (!core || !PATTERN_RE.test(core)) return null;
  if (core.includes('*')) {
    const body = core.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[a-z0-9_.-]*');
    return { kind: 'regex', value: (exact ? '^' : '(^|\\.)') + body + '$', denyallow };
  }
  return { kind: exact ? 'exact' : 'domain', value: core, denyallow };
}

// Every name a rule for "x" would cover when the query is for qname, most specific first.
export function suffixes(qname) {
  const labels = qname.split('.');
  const out = [];
  for (let i = 0; i < labels.length; i++) out.push(labels.slice(i).join('.'));
  return out;
}

export function matchesDomainSet(qname, set) {
  for (const s of suffixes(qname)) {
    if (set.has(s)) return s;
  }
  return null;
}

// FNV-1a, 32 bit. Used to split lists into shards; the compiler and the
// resolver must agree on it, so don't change it without bumping FORMAT.
export function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// Everything a query and its parents can match lives in the same shard: the
// shard is picked by the last two labels.
export function shardKey(name) {
  const labels = name.split('.');
  return labels.length <= 2 ? name : labels.slice(-2).join('.');
}

const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'gob', 'gouv',
  'nic', 'mil', 'ltd', 'plc', 'sch', 'nhs', 'gen', 'biz', 'info', 'nom', 'web']);

export function rootDomain(name) {
  const labels = name.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  if (labels[labels.length - 1] === 'arpa') return labels.slice(-2).join('.');
  if (labels[labels.length - 1].length === 2 && SECOND_LEVEL.has(labels[labels.length - 2])) return labels.slice(-3).join('.');
  return labels.slice(-2).join('.');
}

// A rough public suffix: the TLD, or co.uk-style pairs.
export function publicSuffix(name) {
  const root = rootDomain(name);
  const i = root.indexOf('.');
  return i >= 0 ? root.slice(i + 1) : root;
}
