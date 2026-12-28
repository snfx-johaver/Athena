ALTER TABLE frost_effects ADD COLUMN IF NOT EXISTS worker_agent_id TEXT;
ALTER TABLE frost_effects ADD COLUMN IF NOT EXISTS masked_recipient TEXT;
ALTER TABLE frost_effects ADD COLUMN IF NOT EXISTS channel TEXT;
ALTER TABLE frost_effects ADD COLUMN IF NOT EXISTS audit_outcome TEXT;
ALTER TABLE frost_effects ADD COLUMN IF NOT EXISTS attempted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_frost_effects_messaging_rate
  ON frost_effects(attempted_at)
  WHERE tool = 'messaging.send' AND attempted_at IS NOT NULL;
