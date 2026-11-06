-- Company research agent: who is behind a lead and how to reach them.
CREATE TABLE lead_research (
  lead_id TEXT PRIMARY KEY REFERENCES leads(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  status TEXT NOT NULL,             -- queued | running | done | skipped | failed
  trigger TEXT NOT NULL,            -- auto | manual
  company TEXT,                     -- JSON: name, website, domain, summary, location, address
  contacts TEXT NOT NULL DEFAULT '[]', -- JSON Contact[] (each with source_url + status)
  people TEXT NOT NULL DEFAULT '[]',   -- JSON Person[]
  steps TEXT NOT NULL DEFAULT '[]',    -- JSON audit trail of what the agent did
  note TEXT,                        -- why skipped / failed, in plain words
  credits_used INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX lead_research_tenant ON lead_research(tenant_id, updated_at DESC);

-- Paid-provider usage per tenant per UTC day (Firecrawl credits).
CREATE TABLE provider_usage (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  provider TEXT NOT NULL,
  units INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, day, provider)
);

ALTER TABLE tenants ADD COLUMN daily_research_credits INTEGER NOT NULL DEFAULT 30;
