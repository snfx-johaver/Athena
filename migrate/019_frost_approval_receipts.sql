CREATE TABLE IF NOT EXISTS frost_approval_intents (
  id UUID PRIMARY KEY,
  owner_id UUID NOT NULL,
  owner_username TEXT NOT NULL,
  credential_version INTEGER NOT NULL,
  tool TEXT NOT NULL CHECK (tool IN ('twilio.call', 'messaging.send')),
  action JSONB NOT NULL,
  origin JSONB NOT NULL,
  brief_hash TEXT NOT NULL CHECK (brief_hash ~ '^[a-f0-9]{64}$'),
  state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'denied', 'consumed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  expires_at TIMESTAMPTZ NOT NULL
);

-- Rows without a session hash never match a session and stay unusable.
ALTER TABLE frost_approval_intents
  ADD COLUMN IF NOT EXISTS session_hash TEXT CHECK (session_hash ~ '^[a-f0-9]{64}$');

CREATE TABLE IF NOT EXISTS frost_approval_receipts (
  intent_id UUID PRIMARY KEY REFERENCES frost_approval_intents(id),
  owner_id UUID NOT NULL,
  brief_hash TEXT NOT NULL CHECK (brief_hash ~ '^[a-f0-9]{64}$'),
  resolver_id UUID NOT NULL CHECK (resolver_id = owner_id),
  resolver_username TEXT NOT NULL,
  resolver_credential_version INTEGER NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  consumed_at TIMESTAMPTZ,
  effect_id UUID UNIQUE REFERENCES frost_effects(action_id),
  CHECK ((consumed_at IS NULL) = (effect_id IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_frost_approval_pending
  ON frost_approval_intents(owner_id, expires_at) WHERE state = 'pending';
