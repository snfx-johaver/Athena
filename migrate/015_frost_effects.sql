CREATE TABLE IF NOT EXISTS frost_effects (
  action_id UUID PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  task_id TEXT,
  tool_call_id TEXT,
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
ALTER TABLE frost_effects ADD COLUMN IF NOT EXISTS tool_call_id TEXT;

CREATE INDEX IF NOT EXISTS idx_frost_effects_recovery
  ON frost_effects(state, updated_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_frost_effects_unresolved_guard
  ON frost_effects(COALESCE(task_id, ''), tool, guard_hash)
  WHERE guard_hash IS NOT NULL AND state IN ('intended', 'attempting', 'unknown');

CREATE UNIQUE INDEX IF NOT EXISTS idx_frost_effects_invocation
  ON frost_effects(task_id, tool_call_id) WHERE tool_call_id IS NOT NULL;

CREATE OR REPLACE FUNCTION frost_effects_require_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.guard_hash IS NULL AND NEW.tool IN
    ('calendar.create', 'calendar.update', 'calendar.delete', 'mail.send', 'mail.rsvp',
     'mail.mutate', 'contacts.mutate', 'todo.mutate') THEN
    RAISE EXCEPTION 'Effect guard required for this tool' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS frost_effects_require_guard ON frost_effects;
CREATE TRIGGER frost_effects_require_guard BEFORE INSERT ON frost_effects
  FOR EACH ROW EXECUTE FUNCTION frost_effects_require_guard();

CREATE TABLE IF NOT EXISTS frost_effect_resolutions (
  action_id UUID PRIMARY KEY REFERENCES frost_effects(action_id),
  previous_state TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('succeeded', 'failed')),
  owner_id UUID NOT NULL,
  owner_username TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
