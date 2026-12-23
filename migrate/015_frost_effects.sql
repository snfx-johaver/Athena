CREATE TABLE IF NOT EXISTS frost_effects (
  action_id UUID PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  task_id TEXT,
  tool TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  guard_hash TEXT,
  state TEXT NOT NULL
    CHECK (state IN ('intended', 'attempting', 'succeeded', 'failed', 'unknown')),
  external_ref TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE frost_effects ADD COLUMN IF NOT EXISTS guard_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_frost_effects_recovery
  ON frost_effects(state, updated_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_frost_effects_unresolved_guard
  ON frost_effects(COALESCE(task_id, ''), tool, guard_hash)
  WHERE guard_hash IS NOT NULL AND state IN ('intended', 'attempting', 'unknown');
