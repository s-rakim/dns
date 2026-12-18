import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeState } from '../src/store.js';

test('a fresh state has one starter profile with a DoH link', () => {
  const s = normalizeState({}, 'UTC');
  const profiles = Object.values(s.profiles);
  assert.equal(profiles.length, 1);
  assert.match(profiles[0].endpoint, /^[a-z0-9]{12}$/);
  assert.equal(s.settings.default_profile, profiles[0].id);
  assert.ok(profiles[0].privacy.blocklists.length > 0);
});

test('reads an export from the Docker version and drops junk', () => {
  const s = normalizeState({
    profiles: {
      abc123: { name: 'Kids', denylist: [{ id: 'Example.COM', active: true }, 'bad domain'], rewrites: [{ name: '*.lab.home', content: '100.64.0.9' }, { name: 'x', content: '' }],
        upstream: { provider: 'nope' }, assign: { tags: ['tag:kids', 'kids'] } },
      'bad id': { name: 'x' },
    },
    settings: { default_profile: 'abc123', logs: { retention: 31536000 } },
  }, 'UTC');
  const p = s.profiles.abc123;
  assert.deepEqual(Object.keys(s.profiles), ['abc123']);
  assert.deepEqual(p.denylist, [{ id: 'example.com', active: true }]);
  assert.deepEqual(p.rewrites, [{ name: '*.lab.home', content: '100.64.0.9', type: 'A' }]);
  assert.equal(p.upstream.provider, 'quad9');
  assert.deepEqual(p.assign.tags, ['tag:kids']);
  assert.equal(s.settings.logs.retention, 7776000);
});

test('copied profiles get their own link', () => {
  const s = normalizeState({ profiles: { aaaaa1: { name: 'A', endpoint: 'sameendpoint1' }, bbbbb2: { name: 'B', endpoint: 'sameendpoint1' } } }, 'UTC');
  assert.notEqual(s.profiles.aaaaa1.endpoint, s.profiles.bbbbb2.endpoint);
});

test('custom lists keep their address across saves', () => {
  const once = normalizeState({ custom_lists: [{ url: 'https://example.com/list.txt', name: 'Mine' }] }, 'UTC');
  const twice = normalizeState(once, 'UTC');
  assert.equal(twice.custom_lists.length, 1);
  assert.deepEqual(twice.custom_lists[0].urls, ['https://example.com/list.txt']);
  assert.equal(twice.custom_lists[0].id, once.custom_lists[0].id);
});
