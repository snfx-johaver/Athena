-- age/vector must already be installed in this isolated database by its operator.
-- No extension installation, service configuration or live migration is implicit.
CREATE TABLE IF NOT EXISTS keeper.revision_embeddings (
  owner TEXT NOT NULL,
  observation_id UUID NOT NULL,
  revision INTEGER NOT NULL,
  embedding public.vector NOT NULL,
  embedding_model TEXT NOT NULL CHECK (length(btrim(embedding_model)) BETWEEN 1 AND 200),
  embedding_dimensions INTEGER NOT NULL CHECK (embedding_dimensions BETWEEN 1 AND 65535),
  content_sha256 TEXT NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  indexed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner, observation_id, revision, embedding_model, embedding_dimensions),
  FOREIGN KEY (owner, observation_id, revision) REFERENCES keeper.revisions(owner, observation_id, revision),
  CHECK (public.vector_dims(embedding) = embedding_dimensions)
);

CREATE INDEX IF NOT EXISTS keeper_embeddings_owner
  ON keeper.revision_embeddings(owner, embedding_model, embedding_dimensions);
