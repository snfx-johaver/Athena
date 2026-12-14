CREATE TABLE IF NOT EXISTS frost_route_records (
  owner_id VARCHAR(255) NOT NULL CHECK (char_length(btrim(owner_id)) > 0),
  turn_id VARCHAR(128) NOT NULL CHECK (char_length(btrim(turn_id)) > 0),
  session_id VARCHAR(200) NOT NULL CHECK (char_length(btrim(session_id)) > 0),
  started_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  record JSONB NOT NULL CHECK (
    jsonb_typeof(record) = 'object'
    AND octet_length(record::text) <= 65536
    AND record->>'turnId' = turn_id
    AND record->>'sessionId' = session_id
    AND record->>'stage' IN ('input', 'thinking', 'speaking', 'done')
  ),
  PRIMARY KEY (owner_id, turn_id)
);
CREATE INDEX IF NOT EXISTS frost_route_records_owner_recent
  ON frost_route_records (owner_id, started_at DESC, turn_id DESC);
CREATE INDEX IF NOT EXISTS frost_route_records_session_recent
  ON frost_route_records (owner_id, session_id, started_at DESC, turn_id DESC);
CREATE INDEX IF NOT EXISTS frost_route_records_expiry ON frost_route_records (received_at);
