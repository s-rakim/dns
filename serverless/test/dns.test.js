import test from 'node:test';
import assert from 'node:assert/strict';
import { agedCopy, buildQuery, buildResponse, parseQuery, parseResponse } from '../src/dns.js';

test('round-trips a query and our own answers', () => {
  const q = parseQuery(buildQuery('Ads.Example.COM', 'AAAA', { id: 4242 }));
  assert.equal(q.id, 4242);
  assert.equal(q.name, 'ads.example.com');
  assert.equal(q.type, 'AAAA');
  assert.ok(q.edns);
  const res = parseResponse(buildResponse(q, { answers: [{ name: q.name, type: 'AAAA', ttl: 10, value: '::' }] }));
  assert.equal(res.id, 4242);
  assert.equal(res.rcode, 0);
  assert.deepEqual(res.answers.map((a) => [a.type, a.value, a.ttl]), [['AAAA', '::', 10]]);
});

test('writes CNAME chains and IPv6 addresses', () => {
  const q = parseQuery(buildQuery('www.google.com', 'A'));
  const bytes = buildResponse(q, { answers: [
    { name: 'www.google.com', type: 'CNAME', ttl: 300, value: 'forcesafesearch.google.com' },
    { name: 'forcesafesearch.google.com', type: 'A', ttl: 60, value: '216.239.38.120' },
  ] });
  const res = parseResponse(bytes);
  assert.equal(res.answers[0].value, 'forcesafesearch.google.com');
  assert.equal(res.answers[1].value, '216.239.38.120');
  assert.equal(res.minTtl, 60);
  const aged = parseResponse(agedCopy(bytes, 50));
  assert.deepEqual(aged.answers.map((a) => a.ttl), [250, 10]);
  const q6 = parseQuery(buildQuery('x.example', 'AAAA'));
  const v6 = parseResponse(buildResponse(q6, { answers: [{ name: 'x.example', type: 'AAAA', ttl: 5, value: 'fd7a:115c:a1e0::1' }] }));
  assert.equal(v6.answers[0].value, 'fd7a:115c:a1e0::1');
});

test('refuses garbage', () => {
  assert.throws(() => parseQuery(new Uint8Array([1, 2, 3])));
  const resp = buildResponse(parseQuery(buildQuery('a.example', 'A')), { rcode: 3 });
  assert.throws(() => parseQuery(resp)); // a response isn't a query
});
