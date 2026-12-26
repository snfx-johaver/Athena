CREATE TABLE IF NOT EXISTS frost_widget_receipts (
  id UUID PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  owner_id UUID NOT NULL,
  owner_username TEXT NOT NULL,
  credential_version INTEGER NOT NULL,
  session_hash TEXT NOT NULL CHECK (session_hash ~ '^[a-f0-9]{64}$'),
  action_id UUID NOT NULL,
  widget TEXT NOT NULL CHECK (widget IN ('calls', 'calendar')),
  binding_hash TEXT NOT NULL CHECK (binding_hash ~ '^[a-f0-9]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  effect_id UUID UNIQUE REFERENCES frost_effects(action_id),
  CHECK ((consumed_at IS NULL) = (effect_id IS NULL))
);

CREATE TABLE IF NOT EXISTS frost_widget_effect_locks (
  owner_id UUID NOT NULL,
  action_type TEXT NOT NULL CHECK (action_type = 'calendar'),
  effect_id UUID REFERENCES frost_effects(action_id),
  PRIMARY KEY (owner_id, action_type)
);
