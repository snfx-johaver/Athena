CREATE TABLE IF NOT EXISTS frost_effect_approval_receipts (
  action_id UUID PRIMARY KEY REFERENCES frost_effects(action_id),
  receipt_id UUID NOT NULL UNIQUE,
  receipt JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (receipt->>'receiptId' = receipt_id::text),
  CHECK (receipt->>'source' = 'openclaw.plugin-approval'),
  CHECK (receipt->>'decision' = 'allow-once')
);
