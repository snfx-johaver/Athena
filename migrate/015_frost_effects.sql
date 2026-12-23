CREATE TABLE IF NOT EXISTS frost_effects (
  action_id UUID PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  task_id TEXT,
  tool TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  state TEXT NOT NULL
    CHECK (state IN ('intended', 'attempting', 'succeeded', 'failed', 'unknown')),
  external_ref TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_frost_effects_recovery
  ON frost_effects(state, updated_at);
