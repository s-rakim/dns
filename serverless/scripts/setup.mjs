#!/usr/bin/env node
// One-shot setup: creates the D1 database and R2 bucket, writes the database id
// into wrangler.toml, creates the tables, sets the secrets and deploys.
// Safe to run again; it skips what already exists.
//
//   cd serverless && npm install && npx wrangler login && npm run setup

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const tomlPath = path.join(root, 'wrangler.toml');
const wranglerBin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler');

function wrangler(args, { input, quiet = false } = {}) {
  const res = spawnSync(wranglerBin, args, { cwd: root, input, encoding: 'utf8', env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' } });
  const out = `${res.stdout || ''}${res.stderr || ''}`;
  if (!quiet) process.stdout.write(out);
  return { ok: res.status === 0, out };
}

function step(text) {
  console.log(`\n== ${text}`);
}

const secret = (n = 24) => randomBytes(n).toString('base64url');

step('Checking your Cloudflare login');
if (!wrangler(['whoami'], { quiet: true }).ok) {
  console.log('Not logged in. Run `npx wrangler login` first, then this again.');
  process.exit(1);
}

let toml = readFileSync(tomlPath, 'utf8');

step('D1 database');
if (toml.includes('REPLACE_WITH_YOUR_D1_ID')) {
  let res = wrangler(['d1', 'create', 'mydns'], { quiet: true });
  if (!res.ok && /already exists/i.test(res.out)) res = wrangler(['d1', 'info', 'mydns'], { quiet: true });
  const id = (res.out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i) || [])[0];
  if (!id) {
    console.log(res.out);
    console.log('Could not find the database id above. Put it in wrangler.toml as database_id and run this again.');
    process.exit(1);
  }
  toml = toml.replace('REPLACE_WITH_YOUR_D1_ID', id);
  console.log(`Using database ${id}`);
} else {
  console.log('Already set in wrangler.toml.');
}

const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
toml = toml.replace(/MYDNS_TIMEZONE = "[^"]*"/, `MYDNS_TIMEZONE = "${tz}"`);
writeFileSync(tomlPath, toml);
console.log(`Time zone for analytics and recreation time: ${tz}`);

step('R2 bucket for the lists');
const bucket = wrangler(['r2', 'bucket', 'create', 'mydns-lists'], { quiet: true });
console.log(bucket.ok ? 'Created mydns-lists.' : /already exists/i.test(bucket.out) ? 'Already there.' : bucket.out);

step('Tables');
if (!wrangler(['d1', 'execute', 'mydns', '--remote', '--file', 'schema.sql', '--yes'], { quiet: true }).ok) {
  wrangler(['d1', 'execute', 'mydns', '--remote', '--file', 'schema.sql']);
} else {
  console.log('Done.');
}

step('Deploying');
const deploy = wrangler(['deploy']);
if (!deploy.ok) process.exit(1);
const url = (deploy.out.match(/https:\/\/[^\s]+\.workers\.dev/) || [])[0] || '(see the deploy output above)';

step('Secrets');
const existing = wrangler(['secret', 'list'], { quiet: true }).out;
const password = process.env.MYDNS_ADMIN_PASSWORD || secret(12);
const relayKey = process.env.MYDNS_RELAY_KEY || secret(24);
const told = {};
for (const [name, value] of [['MYDNS_ADMIN_PASSWORD', password], ['MYDNS_RELAY_KEY', relayKey], ['MYDNS_SECRET', secret(32)]]) {
  if (existing.includes(`"${name}"`) && !process.env[name]) {
    console.log(`${name} is already set; leaving it.`);
    continue;
  }
  if (!wrangler(['secret', 'put', name], { input: value + '\n', quiet: true }).ok) {
    console.log(`Couldn't set ${name}. Set it yourself: npx wrangler secret put ${name}`);
  } else {
    told[name] = value;
  }
}

console.log(`
All set.

  Dashboard:   ${url}
${told.MYDNS_ADMIN_PASSWORD ? `  Password:    ${told.MYDNS_ADMIN_PASSWORD}   (change it any time with: npx wrangler secret put MYDNS_ADMIN_PASSWORD)\n` : ''}${told.MYDNS_RELAY_KEY ? `  Relay key:   ${told.MYDNS_RELAY_KEY}\n` : ''}
The first lists download within ten minutes. Then open Setup in the dashboard
to point devices at it, or run the relay for your whole tailnet:

  MYDNS_URL=${url} MYDNS_RELAY_KEY=<relay key> docker compose -f relay/docker-compose.yml up -d
`);
