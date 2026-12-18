-- Factúrate motor v2: tablas propias, separadas de las del sitio actual (no se toca ninguna tabla existente).
CREATE TABLE IF NOT EXISTS engine_profiles (
  user_id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  inbound_alias TEXT NOT NULL UNIQUE,
  standing_authorization INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS engine_files (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  object_key TEXT NOT NULL,
  mime TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, kind, sha256)
);
CREATE TABLE IF NOT EXISTS engine_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  state TEXT NOT NULL,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS engine_jobs_user ON engine_jobs (user_id, created_at);
CREATE INDEX IF NOT EXISTS engine_jobs_state ON engine_jobs (state, updated_at);
CREATE TABLE IF NOT EXISTS engine_events (
  id TEXT PRIMARY KEY,
  job_id TEXT,
  user_id TEXT NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS engine_events_user ON engine_events (user_id, at);
