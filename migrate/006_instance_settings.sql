CREATE TABLE IF NOT EXISTS instance_settings (
  scope TEXT NOT NULL,
  setting_key TEXT NOT NULL,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT,
  PRIMARY KEY (scope, setting_key),
  CHECK (scope ~ '^[a-zA-Z][a-zA-Z0-9_-]{0,63}$'),
  CHECK (setting_key ~ '^[a-zA-Z][a-zA-Z0-9_-]{0,63}$')
);

CREATE INDEX IF NOT EXISTS idx_instance_settings_updated_at
  ON instance_settings (updated_at DESC);
