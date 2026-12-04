CREATE TABLE IF NOT EXISTS keeper.content_work (
  owner TEXT NOT NULL REFERENCES keeper.owners(owner),
  source TEXT NOT NULL,
  record_id TEXT NOT NULL,
  source_version TEXT NOT NULL,
  source_at TIMESTAMPTZ NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','leased','complete','low_value','failed')),
  lease_id UUID,
  lease_binding TEXT,
  lease_until TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  result JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(owner,source,record_id)
);
CREATE INDEX IF NOT EXISTS keeper_content_pending ON keeper.content_work(owner,state,updated_at);

CREATE TABLE IF NOT EXISTS keeper.content_candidates (
  owner TEXT NOT NULL REFERENCES keeper.owners(owner),
  id UUID NOT NULL,
  claim_key TEXT NOT NULL,
  candidate JSONB NOT NULL,
  evidence JSONB NOT NULL,
  promoted BOOLEAN NOT NULL DEFAULT false,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(owner,id)
);
CREATE INDEX IF NOT EXISTS keeper_content_claims ON keeper.content_candidates(owner,claim_key);
