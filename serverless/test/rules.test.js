import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDomain, parseLine, parseServiceRule, rootDomain, shardKey } from '../src/rules.js';

test('normalizes domains like the Docker console', () => {
  assert.equal(normalizeDomain('https://Ads.Example.com/path'), 'ads.example.com');
  assert.equal(normalizeDomain('*.tracker.net'), 'tracker.net');
  assert.equal(normalizeDomain('bücher.de'), 'xn--bcher-kva.de');
  assert.equal(normalizeDomain('not a domain'), null);
  assert.equal(normalizeDomain(''), null);
});

test('reads hosts, plain and adblock lines', () => {
  assert.deepEqual(parseLine('0.0.0.0 ads.example.com tracker.example.com # x', 'dns').map((e) => e.value), ['ads.example.com', 'tracker.example.com']);
  assert.deepEqual(parseLine('127.0.0.1 localhost', 'dns'), []);
  assert.equal(parseLine('ads.example.org', 'dns')[0].value, 'ads.example.org');
  assert.equal(parseLine('||doubleclick.net^', 'browser')[0].value, 'doubleclick.net');
  assert.equal(parseLine('||ads.example^$third-party', 'browser')[0].value, 'ads.example');
  const allow = parseLine('@@||good.example^$important', 'dns')[0];
  assert.ok(allow.allow && allow.important);
  assert.deepEqual(parseLine('example.com##.banner', 'browser'), []);
  assert.deepEqual(parseLine('||example.com/ads.js', 'browser'), []);
  assert.deepEqual(parseLine('||example.com^$script', 'browser'), []);
  assert.deepEqual(parseLine('! comment', 'dns'), []);
});

test('keeps wildcards and regexes as patterns', () => {
  const wild = parseLine('||ads*.example.com^', 'dns')[0];
  assert.equal(wild.kind, 'regex');
  assert.ok(new RegExp(wild.value).test('ads1.example.com'));
  assert.ok(new RegExp(wild.value).test('x.ads-eu.example.com'));
  assert.ok(!new RegExp(wild.value).test('example.com'));
  const re = parseLine('/^ad[0-9]+\\./', 'dns')[0];
  assert.equal(re.kind, 'regex');
  assert.deepEqual(parseLine('/^ad[0-9]+\\./', 'browser'), []);
  assert.deepEqual(parseLine('||ads.example^$dnstype=AAAA', 'dns'), []);
});

test('service rules', () => {
  assert.deepEqual(parseServiceRule('||tiktok.com^'), { kind: 'domain', value: 'tiktok.com', denyallow: [] });
  assert.equal(parseServiceRule('|fbcdn-a.akamaihd.net^').kind, 'exact');
  assert.deepEqual(parseServiceRule('||qq.com^$denyallow=wx.qq.com|weixin.qq.com').denyallow, ['wx.qq.com', 'weixin.qq.com']);
  assert.equal(parseServiceRule('||amazonaws.com^$dnstype=~CNAME'), null);
  assert.equal(parseServiceRule('||mask.icloud.com^$dnsrewrite=NXDOMAIN;;').value, 'mask.icloud.com');
});

test('root domains and shard keys', () => {
  assert.equal(rootDomain('a.b.example.co.uk'), 'example.co.uk');
  assert.equal(rootDomain('www.example.com'), 'example.com');
  assert.equal(shardKey('a.b.example.com'), 'example.com');
  assert.equal(shardKey('com'), 'com');
});
