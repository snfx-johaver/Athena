CREATE TABLE IF NOT EXISTS keeper.concepts (
  key TEXT PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{0,79}$'),
  description TEXT NOT NULL CHECK (length(btrim(description)) > 0)
);

INSERT INTO keeper.concepts(key, description) VALUES
  ('service', 'A software or operational service, distinct from its observed health.'),
  ('device', 'A physical or virtual managed device.'),
  ('person', 'An explicitly identified person; never inferred from similarity.'),
  ('organization', 'An explicitly identified organization or group.'),
  ('project', 'A named body of work with an explicit identity.'),
  ('place', 'An explicitly identified physical or logical location.'),
  ('document', 'A source-addressable document or publication.'),
  ('concept', 'An explicitly named shared idea, not a claim that an inference is true.')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS keeper.relationship_types (
  key TEXT PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{0,119}$'),
  description TEXT NOT NULL CHECK (length(btrim(description)) > 0),
  domain_concepts TEXT[] NOT NULL CHECK (cardinality(domain_concepts) > 0),
  range_concepts TEXT[] NOT NULL CHECK (cardinality(range_concepts) > 0)
);

INSERT INTO keeper.relationship_types(key, description, domain_concepts, range_concepts) VALUES
  ('depends_on', 'The subject operationally depends on the target; dependency is directed, not ownership.',
    ARRAY['service','device','project'], ARRAY['service','device','project']),
  ('member_of', 'The subject explicitly belongs to the target organization.',
    ARRAY['person','organization'], ARRAY['organization']),
  ('located_in', 'The subject has an explicitly observed physical or logical location.',
    ARRAY['person','organization','device','service','place'], ARRAY['place']),
  ('documents', 'The source document describes the target; description is not proof of correctness.',
    ARRAY['document'], ARRAY['service','device','person','organization','project','place','concept']),
  ('related_to', 'An explicit directed association with no transitive or equivalence inference.',
    ARRAY['service','device','person','organization','project','place','document','concept'],
    ARRAY['service','device','person','organization','project','place','document','concept'])
ON CONFLICT DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname='keeper_entity_concept'
      AND conrelid='keeper.entities'::regclass
  ) THEN
    ALTER TABLE keeper.entities ADD CONSTRAINT keeper_entity_concept
      FOREIGN KEY (kind) REFERENCES keeper.concepts(key);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION keeper.validate_relationship_type() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  domain_kind TEXT;
  range_kind TEXT;
BEGIN
  IF NEW.kind = 'relationship' THEN
    SELECT kind INTO domain_kind FROM keeper.entities
      WHERE owner=NEW.owner AND id=NEW.entity_id;
    SELECT kind INTO range_kind FROM keeper.entities
      WHERE owner=NEW.owner AND id=NEW.target_id;
    IF NOT EXISTS (
      SELECT 1 FROM keeper.relationship_types
      WHERE key=NEW.predicate AND domain_kind=ANY(domain_concepts) AND range_kind=ANY(range_concepts)
    ) THEN
      RAISE EXCEPTION 'Unknown relationship type or incompatible concept endpoints' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS keeper_relationship_type ON keeper.observations;
CREATE TRIGGER keeper_relationship_type BEFORE INSERT OR UPDATE ON keeper.observations
FOR EACH ROW EXECUTE FUNCTION keeper.validate_relationship_type();

-- Existing staged data must meet the same ontology; never silently reinterpret it.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM keeper.observations o
    JOIN keeper.entities a ON a.owner=o.owner AND a.id=o.entity_id
    JOIN keeper.entities b ON b.owner=o.owner AND b.id=o.target_id
    WHERE o.kind='relationship' AND NOT EXISTS (
      SELECT 1 FROM keeper.relationship_types t WHERE t.key=o.predicate
        AND a.kind=ANY(t.domain_concepts) AND b.kind=ANY(t.range_concepts)
    )
  ) THEN
    RAISE EXCEPTION 'Existing staged relationships require explicit ontology reconciliation';
  END IF;
END $$;
INSERT INTO keeper.schema_version(version) VALUES (2) ON CONFLICT DO NOTHING;
