// Just enough of the DNS wire format for a filtering forwarder: read the
// question, read answers for logging, and write small answers of our own.

export const TYPES = {
  1: 'A', 2: 'NS', 5: 'CNAME', 6: 'SOA', 12: 'PTR', 15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV',
  35: 'NAPTR', 41: 'OPT', 43: 'DS', 46: 'RRSIG', 47: 'NSEC', 48: 'DNSKEY', 64: 'SVCB', 65: 'HTTPS', 255: 'ANY',
};
export const TYPE_CODES = Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [v, Number(k)]));
export const RCODES = { 0: 'NOERROR', 1: 'FORMERR', 2: 'SERVFAIL', 3: 'NXDOMAIN', 4: 'NOTIMP', 5: 'REFUSED' };

export class DnsError extends Error {}

function readName(view, offset) {
  const labels = [];
  let jumped = false;
  let end = offset;
  let guard = 0;
  for (;;) {
    if (offset >= view.byteLength || guard++ > 128) throw new DnsError('bad name');
    const len = view.getUint8(offset);
    if (len === 0) {
      if (!jumped) end = offset + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= view.byteLength) throw new DnsError('bad pointer');
      if (!jumped) end = offset + 2;
      offset = ((len & 0x3f) << 8) | view.getUint8(offset + 1);
      jumped = true;
      continue;
    }
    if (len > 63 || offset + 1 + len > view.byteLength) throw new DnsError('bad label');
    let label = '';
    for (let i = 0; i < len; i++) {
      const c = view.getUint8(offset + 1 + i);
      // keep names printable; dots inside a label are escaped like dig does
      label += c === 0x2e ? '\\.' : c >= 0x21 && c <= 0x7e ? String.fromCharCode(c) : `\\${String(c).padStart(3, '0')}`;
    }
    labels.push(label);
    offset += 1 + len;
  }
  return { name: labels.join('.'), end };
}

function encodeName(name) {
  const out = [];
  const clean = name.replace(/\.$/, '');
  if (clean) {
    for (const label of clean.split('.')) {
      const bytes = new TextEncoder().encode(label);
      if (!bytes.length || bytes.length > 63) throw new DnsError('bad label');
      out.push(bytes.length, ...bytes);
    }
  }
  out.push(0);
  return out;
}

// The question of a client's query, plus what we need to answer it.
export function parseQuery(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (buf.byteLength < 12) throw new DnsError('too short');
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const flags = view.getUint16(2);
  const qd = view.getUint16(4);
  if (flags & 0x8000) throw new DnsError('not a query');
  if (qd !== 1) throw new DnsError('expected one question');
  const { name, end } = readName(view, 12);
  if (end + 4 > buf.byteLength) throw new DnsError('truncated question');
  const qtype = view.getUint16(end);
  const qclass = view.getUint16(end + 2);
  // look for an OPT record to echo EDNS back
  let edns = null;
  let off = end + 4;
  const counts = view.getUint16(6) + view.getUint16(8) + view.getUint16(10);
  try {
    for (let i = 0; i < counts; i++) {
      const rr = readName(view, off);
      const type = view.getUint16(rr.end);
      const rdlen = view.getUint16(rr.end + 8);
      if (type === 41) edns = { size: view.getUint16(rr.end + 2), do: (view.getUint16(rr.end + 6) & 0x8000) !== 0 };
      off = rr.end + 10 + rdlen;
    }
  } catch {
    // a malformed additional section doesn't matter for the answer
  }
  return {
    bytes: buf,
    id: view.getUint16(0),
    rd: (flags & 0x0100) !== 0,
    cd: (flags & 0x0010) !== 0,
    name: name.toLowerCase(),
    qtype,
    qclass,
    type: TYPES[qtype] || `TYPE${qtype}`,
    question: buf.slice(12, end + 4),
    edns,
  };
}

function ipv4Bytes(ip) {
  return ip.split('.').map(Number);
}

function ipv6Bytes(ip) {
  let [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  let t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
  let v4 = null;
  const last = (t.length ? t : h).at(-1);
  if (last && last.includes('.')) {
    v4 = ipv4Bytes(last);
    if (t.length) t = t.slice(0, -1);
    else h.pop();
  }
  const groups = 8 - (v4 ? 2 : 0);
  const fill = tail !== undefined ? groups - h.length - t.length : 0;
  const all = [...h, ...Array(Math.max(fill, 0)).fill('0'), ...t].map((g) => parseInt(g || '0', 16));
  const out = [];
  for (const g of all) out.push(g >> 8, g & 0xff);
  if (v4) out.push(...v4);
  return out;
}

function ipv6Text(bytes) {
  const groups = [];
  for (let i = 0; i < 16; i += 2) groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
  // collapse the longest run of zeros
  let best = [-1, 0];
  for (let i = 0; i < 8;) {
    if (groups[i] !== '0') { i++; continue; }
    let j = i;
    while (j < 8 && groups[j] === '0') j++;
    if (j - i > best[1] && j - i > 1) best = [i, j - i];
    i = j;
  }
  if (best[0] < 0) return groups.join(':');
  const left = groups.slice(0, best[0]).join(':');
  const right = groups.slice(best[0] + best[1]).join(':');
  return `${left}::${right}`;
}

// Our own answer to a query. answers: [{ name, type: 'A'|'AAAA'|'CNAME', ttl, value }]
export function buildResponse(q, { rcode = 0, answers = [], ra = true } = {}) {
  const out = [];
  const flags = 0x8000 | (q.rd ? 0x0100 : 0) | (ra ? 0x0080 : 0) | (rcode & 0xf);
  out.push(q.id >> 8, q.id & 0xff, flags >> 8, flags & 0xff, 0, 1, answers.length >> 8, answers.length & 0xff, 0, 0, 0, q.edns ? 1 : 0);
  out.push(...q.question);
  for (const a of answers) {
    out.push(...encodeName(a.name));
    let rdata;
    if (a.type === 'A') rdata = ipv4Bytes(a.value);
    else if (a.type === 'AAAA') rdata = ipv6Bytes(a.value);
    else if (a.type === 'CNAME') rdata = encodeName(a.value);
    else throw new DnsError(`can't write ${a.type}`);
    const code = TYPE_CODES[a.type];
    const ttl = Math.max(0, Math.min(a.ttl ?? 60, 0x7fffffff));
    out.push(code >> 8, code & 0xff, 0, 1, (ttl >>> 24) & 0xff, (ttl >>> 16) & 0xff, (ttl >>> 8) & 0xff, ttl & 0xff,
      rdata.length >> 8, rdata.length & 0xff, ...rdata);
  }
  if (q.edns) out.push(0, 0, 41, 0x04, 0xd0, 0, 0, 0, 0, 0, 0); // OPT, 1232 byte payload
  return new Uint8Array(out);
}

export function buildQuery(name, type, { id = 0, rd = true, edns = true, ad = false } = {}) {
  const code = typeof type === 'number' ? type : TYPE_CODES[type];
  const flags = (rd ? 0x0100 : 0) | (ad ? 0x0020 : 0);
  const out = [id >> 8, id & 0xff, flags >> 8, flags & 0xff, 0, 1, 0, 0, 0, 0, 0, edns ? 1 : 0];
  out.push(...encodeName(name), code >> 8, code & 0xff, 0, 1);
  if (edns) out.push(0, 0, 41, 0x04, 0xd0, 0, 0, 0, 0, 0, 0);
  return new Uint8Array(out);
}

function readRecords(view, off, count, records) {
  for (let i = 0; i < count; i++) {
    const rr = readName(view, off);
    const type = view.getUint16(rr.end);
    const ttl = view.getUint32(rr.end + 4);
    const rdlen = view.getUint16(rr.end + 8);
    const start = rr.end + 10;
    if (start + rdlen > view.byteLength) throw new DnsError('truncated record');
    let value = '';
    if (type === 1 && rdlen === 4) value = [0, 1, 2, 3].map((k) => view.getUint8(start + k)).join('.');
    else if (type === 28 && rdlen === 16) value = ipv6Text(Array.from({ length: 16 }, (_, k) => view.getUint8(start + k)));
    else if (type === 5 || type === 2 || type === 12) value = readName(view, start).name;
    else if (type === 16) {
      const parts = [];
      for (let p = start; p < start + rdlen;) {
        const len = view.getUint8(p);
        parts.push(new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset + p + 1, len)));
        p += 1 + len;
      }
      value = parts.join('');
      records.push({ name: rr.name.toLowerCase(), type: 'TXT', ttl, value, parts, ttlOffset: rr.end + 4 });
      off = start + rdlen;
      continue;
    } else if (type === 65 || type === 64) value = 'svcb';
    records.push({ name: rr.name.toLowerCase(), type: TYPES[type] || `TYPE${type}`, ttl, value, ttlOffset: rr.end + 4 });
    off = start + rdlen;
  }
  return off;
}

// What came back from upstream, for logging and for the post-answer checks.
export function parseResponse(bytes) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.byteLength < 12) throw new DnsError('too short');
  const flags = view.getUint16(2);
  const qd = view.getUint16(4);
  const an = view.getUint16(6);
  const ns = view.getUint16(8);
  const ar = view.getUint16(10);
  let off = 12;
  for (let i = 0; i < qd; i++) off = readName(view, off).end + 4;
  const answers = [];
  off = readRecords(view, off, an, answers);
  const authority = [];
  try {
    off = readRecords(view, off, ns, authority);
    const extra = [];
    readRecords(view, off, ar, extra);
  } catch {
    // only the answer section matters to us
  }
  const ttls = [...answers, ...authority].filter((r) => r.type !== 'OPT').map((r) => r.ttl);
  return {
    id: view.getUint16(0),
    rcode: flags & 0xf,
    rcodeName: RCODES[flags & 0xf] || String(flags & 0xf),
    ad: (flags & 0x0020) !== 0,
    tc: (flags & 0x0200) !== 0,
    answers,
    authority,
    minTtl: ttls.length ? Math.min(...ttls) : 0,
  };
}

export function withId(bytes, id) {
  const out = new Uint8Array(bytes);
  out[0] = id >> 8;
  out[1] = id & 0xff;
  return out;
}

// Take `age` seconds off every TTL (answers and authority), for answers served from cache.
export function agedCopy(bytes, age, floor = 0) {
  const out = new Uint8Array(bytes);
  const view = new DataView(out.buffer);
  const res = parseResponse(out);
  for (const r of [...res.answers, ...res.authority]) {
    view.setUint32(r.ttlOffset, Math.max(floor, r.ttl - age));
  }
  return out;
}

export function servfail(q) {
  return buildResponse(q, { rcode: 2 });
}
