import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, inRecreation, isRebindingAddress, blockedAnswer } from '../src/filter.js';
import { buildQuery, parseQuery, parseResponse } from '../src/dns.js';
import { normalizeState } from '../src/store.js';
import { forgetCaches } from '../src/lists.js';
import { memoryBucket } from './helpers.js';

function setup(edit = () => {}) {
  const state = normalizeState({}, 'UTC');
  const pid = state.settings.default_profile;
  const p = state.profiles[pid];
  p.privacy.blocklists = [];
  for (const f of Object.keys(p.security)) if (typeof p.security[f] === 'boolean') p.security[f] = false;
  p.privacy.disguisedTrackers = false;
  p.privacy.allowAffiliate = false;
  edit(p);
  const services = {
    list: [{ id: 'tiktok', name: 'TikTok', group: 'social_network', rules: [{ kind: 'domain', value: 'tiktok.com', denyallow: [] }] }],
    byId: new Map(),
    groups: [],
  };
  services.byId.set('tiktok', services.list[0]);
  return { env: { LISTS: memoryBucket() }, ctx: { state, services, meta: {} }, p };
}

test('allowlist beats denylist, denylist covers subdomains', async () => {
  forgetCaches();
  const { env, ctx, p } = setup((p) => {
    p.denylist = [{ id: 'example.com', active: true }];
    p.allowlist = [{ id: 'good.example.com', active: true }];
  });
  assert.equal((await decide(env, ctx, p, 'x.example.com')).status, 'blocked');
  assert.equal((await decide(env, ctx, p, 'good.example.com')).status, 'allowed');
  assert.equal(await decide(env, ctx, p, 'example.org'), null);
});

test('rewrites, TLDs, punycode and services', async () => {
  const { env, ctx, p } = setup((p) => {
    p.rewrites = [{ name: 'nas.home', content: '100.64.0.10', type: 'A' }];
    p.security.tlds = ['zip'];
    p.security.idnHomographs = true;
    p.parentalControl.services = [{ id: 'tiktok', active: true, recreation: false }];
  });
  const rw = await decide(env, ctx, p, 'files.nas.home');
  assert.equal(rw.reason, 'Rewrite');
  assert.equal((await decide(env, ctx, p, 'evil.zip')).reason, 'Blocked TLDs');
  assert.equal((await decide(env, ctx, p, 'v16.tiktok.com')).reason, 'Parental control: TikTok');
  assert.equal((await decide(env, ctx, p, 'xn--pple-43d.com')).status, 'blocked');
});

test('SafeSearch and YouTube rewrite to the safe hosts', async () => {
  const { env, ctx, p } = setup((p) => {
    p.parentalControl.safeSearch = true;
    p.parentalControl.youtubeRestrictedMode = true;
  });
  const g = await decide(env, ctx, p, 'www.google.com');
  assert.deepEqual(g.rewrites, [{ type: 'CNAME', content: 'forcesafesearch.google.com' }]);
  const yt = await decide(env, ctx, p, 'www.youtube.com');
  assert.equal(yt.rewrites[0].content, 'restrictmoderate.youtube.com');
});

test('the setup check name is answered locally', async () => {
  const { env, ctx, p } = setup();
  assert.equal((await decide(env, ctx, p, 'abc123xyz.check.mydns.home.arpa')).local, 'nxdomain');
});

test('rebinding ranges leave the tailnet alone', () => {
  assert.ok(isRebindingAddress('192.168.1.1'));
  assert.ok(isRebindingAddress('10.0.0.8'));
  assert.ok(isRebindingAddress('172.20.1.1'));
  assert.ok(!isRebindingAddress('172.32.1.1'));
  assert.ok(!isRebindingAddress('100.100.1.1'));
  assert.ok(isRebindingAddress('fd12:3456::1'));
  assert.ok(!isRebindingAddress('fd7a:115c:a1e0::5'));
  assert.ok(!isRebindingAddress('8.8.8.8'));
});

test('blocked answers follow the blocking mode', () => {
  const q = parseQuery(buildQuery('ads.example', 'A', { id: 7 }));
  assert.equal(parseResponse(blockedAnswer(q, 'default')).answers[0].value, '0.0.0.0');
  assert.equal(parseResponse(blockedAnswer(q, 'nxdomain')).rcode, 3);
  assert.equal(parseResponse(blockedAnswer(q, 'refused')).rcode, 5);
});

test('recreation windows use the profile time zone', () => {
  const { p } = setup((p) => {
    p.parentalControl.recreation = { timezone: 'America/Chicago', times: { saturday: { start: '10:00', end: '12:00' } } };
  });
  assert.ok(inRecreation(p, new Date('2026-12-19T16:30:00Z'))); // 10:30 in Chicago
  assert.ok(!inRecreation(p, new Date('2026-12-19T19:00:00Z')));
});
