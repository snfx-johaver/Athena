CREATE TABLE IF NOT EXISTS keeper.turn_proposals (
  owner TEXT NOT NULL REFERENCES keeper.owners(owner),
  id UUID NOT NULL,
  source_agent TEXT NOT NULL CHECK (source_agent = 'frost-mind'),
  source_session TEXT NOT NULL,
  source_turn UUID NOT NULL,
  claim TEXT NOT NULL,
  confidence DOUBLE PRECISION NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  proposal_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_at TIMESTAMPTZ,
  reviewed_by TEXT,
  approved_claim TEXT,
  PRIMARY KEY (owner, id),
  UNIQUE (owner, proposal_key)
);
