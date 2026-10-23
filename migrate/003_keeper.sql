-- Opt-in staged Keeper schema. Never run automatically at application startup.
CREATE SCHEMA IF NOT EXISTS keeper;

CREATE TABLE IF NOT EXISTS keeper.owners (
  owner TEXT PRIMARY KEY CHECK (length(btrim(owner)) BETWEEN 1 AND 240)
);

CREATE TABLE IF NOT EXISTS keeper.entities (
  owner TEXT NOT NULL REFERENCES keeper.owners(owner),
  id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (length(btrim(kind)) BETWEEN 1 AND 80),
  name TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner, id)
);

CREATE TABLE IF NOT EXISTS keeper.identities (
  owner TEXT NOT NULL,
  namespace TEXT NOT NULL CHECK (length(btrim(namespace)) BETWEEN 1 AND 80),
  source_key TEXT NOT NULL CHECK (length(btrim(source_key)) BETWEEN 1 AND 240),
  entity_id UUID NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL CHECK (isfinite(observed_at)),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner, namespace, source_key),
  FOREIGN KEY (owner, entity_id) REFERENCES keeper.entities(owner, id)
);

CREATE TABLE IF NOT EXISTS keeper.observations (
  owner TEXT NOT NULL,
  id UUID NOT NULL,
  entity_id UUID NOT NULL,
  predicate TEXT NOT NULL CHECK (length(btrim(predicate)) BETWEEN 1 AND 120),
  kind TEXT NOT NULL CHECK (kind IN ('fact', 'relationship')),
  target_id UUID,
  revision INTEGER NOT NULL CHECK (revision > 0),
  PRIMARY KEY (owner, id),
  FOREIGN KEY (owner, entity_id) REFERENCES keeper.entities(owner, id),
  FOREIGN KEY (owner, target_id) REFERENCES keeper.entities(owner, id),
  CHECK ((kind = 'relationship') = (target_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS keeper.revisions (
  owner TEXT NOT NULL,
  observation_id UUID NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  value JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('asserted', 'retracted')),
  reason TEXT,
  source_system TEXT NOT NULL CHECK (length(btrim(source_system)) BETWEEN 1 AND 80),
  source_key TEXT NOT NULL CHECK (length(btrim(source_key)) BETWEEN 1 AND 240),
  observed_at TIMESTAMPTZ NOT NULL CHECK (isfinite(observed_at)),
  valid_from TIMESTAMPTZ NOT NULL CHECK (isfinite(valid_from)),
  valid_until TIMESTAMPTZ CHECK (isfinite(valid_until)),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner, observation_id, revision),
  FOREIGN KEY (owner, observation_id) REFERENCES keeper.observations(owner, id),
  CHECK (valid_until IS NULL OR valid_until > valid_from),
  CHECK (revision = 1 OR length(btrim(reason)) > 0),
  CHECK (revision = 1 OR reason IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS keeper.live_state (
  owner TEXT NOT NULL,
  entity_id UUID NOT NULL,
  key TEXT NOT NULL CHECK (length(btrim(key)) BETWEEN 1 AND 120),
  value JSONB NOT NULL,
  source_system TEXT NOT NULL CHECK (length(btrim(source_system)) BETWEEN 1 AND 80),
  source_key TEXT NOT NULL CHECK (length(btrim(source_key)) BETWEEN 1 AND 240),
  observed_at TIMESTAMPTZ NOT NULL CHECK (isfinite(observed_at)),
  expires_at TIMESTAMPTZ NOT NULL CHECK (isfinite(expires_at) AND expires_at > observed_at),
  revision INTEGER NOT NULL CHECK (revision > 0),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner, entity_id, key),
  FOREIGN KEY (owner, entity_id) REFERENCES keeper.entities(owner, id)
);

CREATE TABLE IF NOT EXISTS keeper.operations (
  owner TEXT NOT NULL REFERENCES keeper.owners(owner),
  idempotency_key TEXT NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 160),
  fingerprint TEXT NOT NULL,
  result JSONB NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner, idempotency_key)
);

CREATE INDEX IF NOT EXISTS keeper_observations_entity ON keeper.observations(owner, entity_id, predicate);
CREATE INDEX IF NOT EXISTS keeper_relationships_target ON keeper.observations(owner, target_id)
  WHERE target_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS keeper.schema_version (
  version INTEGER PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO keeper.schema_version(version) VALUES (1) ON CONFLICT DO NOTHING;
