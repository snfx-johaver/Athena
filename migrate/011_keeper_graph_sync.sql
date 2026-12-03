CREATE TABLE IF NOT EXISTS keeper.graph_sync_state (
  owner TEXT PRIMARY KEY REFERENCES keeper.owners(owner) ON DELETE CASCADE,
  graph_name TEXT NOT NULL CHECK (graph_name ~ '^k_[a-f0-9]{60}$'),
  revision TEXT NOT NULL CHECK (revision ~ '^[a-f0-9]{64}$'),
  source_fingerprint TEXT NOT NULL CHECK (source_fingerprint ~ '^[a-f0-9]{64}$'),
  entity_count INTEGER NOT NULL CHECK (entity_count >= 0),
  relationship_count INTEGER NOT NULL CHECK (relationship_count >= 0),
  timestamped_relationship_count INTEGER NOT NULL CHECK (timestamped_relationship_count >= 0),
  provenance_relationship_count INTEGER NOT NULL CHECK (provenance_relationship_count >= 0),
  last_succeeded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (timestamped_relationship_count <= relationship_count),
  CHECK (provenance_relationship_count <= relationship_count)
);
