-- mydns on Cloudflare D1. Apply with:  npx wrangler d1 execute mydns --remote --file schema.sql

-- profiles and settings (one JSON row), list metadata, small bits of status
CREATE TABLE IF NOT EXISTS kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 0
);

-- devices: tailnet devices reported by the relay, and devices named in a DoH link
CREATE TABLE IF NOT EXISTS devices (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  ips TEXT NOT NULL DEFAULT '[]',
  dns_name TEXT NOT NULL DEFAULT '',
  os TEXT NOT NULL DEFAULT '',
  user TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  online INTEGER NOT NULL DEFAULT 0,
  is_self INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL,
  profile TEXT NOT NULL DEFAULT '',
  last_seen INTEGER NOT NULL DEFAULT 0
);

-- one row per query (when the profile keeps logs)
CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,            -- milliseconds
  profile TEXT NOT NULL,
  device TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT '',
  client TEXT NOT NULL DEFAULT '',
  domain TEXT NOT NULL,
  root TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,           -- ok, blocked, allowed
  reason TEXT NOT NULL DEFAULT '',
  transport TEXT NOT NULL DEFAULT '',
  dnssec INTEGER NOT NULL DEFAULT 0,
  cached INTEGER NOT NULL DEFAULT 0,
  elapsed REAL NOT NULL DEFAULT 0,
  upstream TEXT NOT NULL DEFAULT '',
  rcode TEXT NOT NULL DEFAULT '',
  answer TEXT NOT NULL DEFAULT '[]',
  rules TEXT NOT NULL DEFAULT '[]',
  company TEXT NOT NULL DEFAULT 'other'
);
CREATE INDEX IF NOT EXISTS logs_ts ON logs (ts);
CREATE INDEX IF NOT EXISTS logs_profile_ts ON logs (profile, ts);
CREATE INDEX IF NOT EXISTS logs_domain ON logs (domain);

-- hourly rollups of the log, so analytics outlive the logs and stay fast
CREATE TABLE IF NOT EXISTS series (
  slot INTEGER, profile TEXT, device TEXT, status TEXT, n INTEGER,
  PRIMARY KEY (slot, profile, device, status)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS domains (
  hour INTEGER, profile TEXT, device TEXT, domain TEXT, root TEXT, status TEXT, reason TEXT, n INTEGER,
  PRIMARY KEY (hour, profile, device, domain, status, reason)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS facets (
  hour INTEGER, profile TEXT, device TEXT, facet TEXT, value TEXT, n INTEGER,
  PRIMARY KEY (hour, profile, device, facet, value)) WITHOUT ROWID;
