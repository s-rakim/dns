import test from 'node:test';
import assert from 'node:assert/strict';
import { compileStream, matchLists, forgetCaches } from '../src/lists.js';
import { fnv1a, shardKey } from '../src/rules.js';
import { memoryBucket, streamOf } from './helpers.js';

const LIST = `! a test list
||ads.example.com^
||tracker.example.net^
@@||ok.ads.example.com^
||badexample.org^$important
0.0.0.0 hosts.example.io
||wild*.example.com^
`;

async function install(bucket, lid, text, fmt = 'dns', kind = 'block') {
  const c = await compileStream(streamOf(text), { format: fmt, kind });
  const ver = 'v1';
  c.shards.forEach((s, i) => bucket.store.set(`lists/${lid}/${ver}/${i}.txt`, s));
  bucket.store.set(`lists/${lid}/${ver}/patterns.json`, JSON.stringify(c.patterns));
  return { ver, shards: c.shards.length, patterns: c.patterns.length, rules: c.rules };
}

test('compiles, shards and looks up lists', async () => {
  forgetCaches();
  const bucket = memoryBucket();
  const meta = { one: await install(bucket, 'one', LIST) };
  assert.equal(meta.one.rules, 6);
  const env = { LISTS: bucket };
  const hit = await matchLists(env, meta, ['one'], 'x.ads.example.com');
  assert.deepEqual(hit, { list: 'one', allow: false, important: false, rule: '||ads.example.com^' });
  assert.equal((await matchLists(env, meta, ['one'], 'ok.ads.example.com')).allow, true);
  assert.equal(await matchLists(env, meta, ['one'], 'example.com'), null);
  assert.equal((await matchLists(env, meta, ['one'], 'wild7.example.com')).allow, false);
  assert.ok(await matchLists(env, meta, ['one'], 'hosts.example.io'));
});

test('important blocks beat allows from other lists, important allows beat everything', async () => {
  forgetCaches();
  const bucket = memoryBucket();
  const meta = {
    block: await install(bucket, 'block', LIST),
    allow: await install(bucket, 'allow', 'badexample.org\nads.example.com\n', 'dns', 'allow'),
    vip: await install(bucket, 'vip', '@@||tracker.example.net^$important\n'),
  };
  const env = { LISTS: bucket };
  assert.equal((await matchLists(env, meta, ['block', 'allow'], 'badexample.org')).allow, false);
  assert.equal((await matchLists(env, meta, ['block', 'allow'], 'ads.example.com')).allow, true);
  assert.equal((await matchLists(env, meta, ['block', 'vip'], 'tracker.example.net')).list, 'vip');
});

test('big lists spread over many shards, and parents share a shard', async () => {
  const lines = Array.from({ length: 20000 }, (_, i) => `site${i}.example${i % 500}.com`).join('\n');
  const c = await compileStream(streamOf(lines), { format: 'dns', kind: 'block' });
  assert.ok(c.shards.length >= 8);
  assert.equal(c.rules, 20000);
  const n = fnv1a(shardKey('a.b.site5.example5.com')) % c.shards.length;
  assert.ok(c.shards[n].split('\n').includes('site5.example5.com'));
});

test('a web page is not a list', async () => {
  await assert.rejects(compileStream(streamOf('<!doctype html><html><body>404</body></html>'), { format: 'dns', kind: 'block' }), /web page/);
});
