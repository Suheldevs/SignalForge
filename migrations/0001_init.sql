-- SignalForge initial schema.
-- Tenancy rule: every tenant-owned table carries tenant_id and every query on it
-- goes through code that requires a tenant id (see src/worker/lib/tenant.ts).
-- D1 has no row-level security, so isolation is enforced in the data layer.

PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,               -- sha256 of the cookie token, never the token itself
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  onboarding_state TEXT NOT NULL DEFAULT 'profile',  -- profile | review | active
  daily_ai_budget INTEGER NOT NULL DEFAULT 50,
  crawl_interval_hours INTEGER NOT NULL DEFAULT 6,
  next_crawl_at INTEGER,                              -- null = not scheduled
  created_at INTEGER NOT NULL
);

CREATE TABLE memberships (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','member')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX memberships_user ON memberships(user_id);

CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY,
  tenant_id TEXT REFERENCES tenants(id) ON DELETE CASCADE,  -- null = invite to create a new workspace
  email TEXT COLLATE NOCASE,
  role TEXT NOT NULL DEFAULT 'member',
  created_by TEXT REFERENCES users(id),
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE business_profiles (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  data TEXT NOT NULL,           -- JSON BusinessProfile
  updated_at INTEGER NOT NULL,
  updated_by TEXT REFERENCES users(id)
);

-- Versioned engine configurations. kind: crawler | intelligence | filters.
CREATE TABLE config_versions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('crawler','intelligence','filters')),
  version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','active','archived')),
  data TEXT NOT NULL,
  origin TEXT NOT NULL,         -- generated | edited | default
  note TEXT,
  created_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL,
  activated_at INTEGER,
  UNIQUE (tenant_id, kind, version)
);
CREATE INDEX config_active ON config_versions(tenant_id, kind, status);

-- Raw collected evidence. scope_key = '' when the source's terms allow sharing
-- the record across tenants, otherwise the collecting tenant's id.
CREATE TABLE source_records (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_record_id TEXT NOT NULL,
  scope_key TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',   -- JSON: structured source fields (budget, skills, author...)
  published_at INTEGER,
  collected_at INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  source_status TEXT,
  UNIQUE (source, source_record_id, scope_key)
);
CREATE INDEX source_records_published ON source_records(source, published_at);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  trigger TEXT NOT NULL,             -- schedule | manual
  status TEXT NOT NULL,              -- queued | running | done | failed | partial
  crawler_version INTEGER NOT NULL,
  intelligence_version INTEGER NOT NULL,
  filters_version INTEGER NOT NULL,
  stats TEXT NOT NULL DEFAULT '{}',  -- JSON counters
  error TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX runs_tenant ON runs(tenant_id, created_at DESC);

-- Durable job queue (D1-backed; cron drains it).
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
  type TEXT NOT NULL,                -- collect | research
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | running | done | failed
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 4,
  run_after INTEGER NOT NULL,
  locked_until INTEGER,
  last_error TEXT,
  dedupe_key TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX jobs_ready ON jobs(status, run_after);
CREATE INDEX jobs_run ON jobs(run_id);

-- Per tenant + source cursor so collection resumes where it stopped.
CREATE TABLE checkpoints (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  query TEXT NOT NULL,
  cursor TEXT,
  last_seen_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, source, query)
);

-- Tenant-scoped research output for one source record.
CREATE TABLE research_records (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_record_id TEXT NOT NULL REFERENCES source_records(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  intelligence_version INTEGER NOT NULL,
  filters_version INTEGER NOT NULL,
  status TEXT NOT NULL,              -- prefiltered | researched | failed
  extraction TEXT,                   -- JSON Extraction with field states + evidence
  score TEXT,                        -- JSON ScoreResult
  outcome TEXT NOT NULL,             -- lead | filtered | skipped
  reasons TEXT NOT NULL DEFAULT '[]',
  model TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (tenant_id, source_record_id)
);
CREATE INDEX research_tenant ON research_records(tenant_id, created_at DESC);

CREATE TABLE leads (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  research_id TEXT NOT NULL REFERENCES research_records(id) ON DELETE CASCADE,
  source_record_id TEXT NOT NULL REFERENCES source_records(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  demand_type TEXT NOT NULL,
  score INTEGER NOT NULL,
  confidence REAL NOT NULL,
  priority TEXT NOT NULL,            -- high | normal
  status TEXT NOT NULL DEFAULT 'new',   -- new | reviewing | qualified | dismissed
  position REAL NOT NULL DEFAULT 0,     -- order inside a board column
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  contact_note TEXT,                 -- manually entered contact path
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (tenant_id, source_record_id)
);
CREATE INDEX leads_board ON leads(tenant_id, status, position);

CREATE TABLE lead_notes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX lead_notes_lead ON lead_notes(tenant_id, lead_id);

-- Audit / review history.
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  entity TEXT NOT NULL,              -- lead | config | run | member | tenant
  entity_id TEXT,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX events_tenant ON events(tenant_id, created_at DESC);
CREATE INDEX events_entity ON events(tenant_id, entity, entity_id);

-- Daily AI usage counter per tenant (UTC day).
CREATE TABLE ai_usage (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, day)
);
