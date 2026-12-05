-- T21 website builder (ported from Ship It). One row per site; every build or restore is a new version.
CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,           -- sha256 of the edit key the builder's browser holds
  mint TEXT, coin_name TEXT, coin_symbol TEXT,
  current_version INTEGER NOT NULL DEFAULT 0,
  slug TEXT UNIQUE, published_version INTEGER, published_at INTEGER,
  build_lock INTEGER,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS site_versions (
  site_id TEXT NOT NULL, version INTEGER NOT NULL,
  prompt TEXT, summary TEXT, html TEXT NOT NULL, model TEXT NOT NULL,
  ip_hash TEXT NOT NULL DEFAULT '',  -- sha256 of the builder's IP, only for the daily cap
  created_at INTEGER NOT NULL,
  PRIMARY KEY (site_id, version)
);
CREATE INDEX IF NOT EXISTS site_versions_ip ON site_versions (ip_hash, created_at);
