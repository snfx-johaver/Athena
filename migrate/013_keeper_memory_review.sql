CREATE TABLE IF NOT EXISTS keeper.memory_review_candidates (
  owner TEXT NOT NULL REFERENCES keeper.owners(owner),
  id UUID NOT NULL,
  proposal_key TEXT NOT NULL,
  proposal JSONB NOT NULL,
  evidence JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review','approved','rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(owner,id),
  UNIQUE(owner,proposal_key)
);
CREATE INDEX IF NOT EXISTS keeper_memory_review_pending
  ON keeper.memory_review_candidates(owner,created_at)
  WHERE status='pending_review';
ALTER TABLE keeper.memory_review_candidates ADD COLUMN IF NOT EXISTS reviewed_by TEXT;
ALTER TABLE keeper.memory_review_candidates ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
