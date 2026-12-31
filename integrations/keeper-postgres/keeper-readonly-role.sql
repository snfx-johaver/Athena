BEGIN;

-- Run only after the Wave 3 preflight in README.md.
DO $policy$
DECLARE
  db_name text := current_database();
  item record;
  columns_list text;
BEGIN
  EXECUTE format('REVOKE CREATE ON DATABASE %I FROM keeper_readonly', db_name);
  EXECUTE format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO keeper_readonly', db_name);

  -- Table-level REVOKE does not remove separately granted column privileges.
  FOR item IN
    SELECT c.oid, n.nspname, c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'keeper' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  LOOP
    SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum)
    INTO columns_list
    FROM pg_attribute a
    WHERE a.attrelid = item.oid AND a.attnum > 0 AND NOT a.attisdropped;
    IF columns_list IS NOT NULL THEN
      EXECUTE format('REVOKE ALL (%s) ON TABLE %I.%I FROM PUBLIC, keeper_readonly',
                     columns_list, item.nspname, item.relname);
    END IF;
  END LOOP;
END
$policy$;

REVOKE ALL ON SCHEMA keeper FROM PUBLIC, keeper_readonly;
REVOKE ALL ON ALL TABLES IN SCHEMA keeper FROM PUBLIC, keeper_readonly;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA keeper FROM PUBLIC, keeper_readonly;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA keeper FROM PUBLIC, keeper_readonly;

GRANT USAGE ON SCHEMA keeper TO keeper_readonly;
GRANT SELECT ON TABLE
  keeper.owners,
  keeper.entities,
  keeper.identities,
  keeper.observations,
  keeper.revisions,
  keeper.live_state,
  keeper.concepts,
  keeper.relationship_types
TO keeper_readonly;

-- Abort the transaction if a PUBLIC grant, ownership or membership still
-- gives the reader authority beyond the reviewed policy.
DO $verify$
DECLARE
  reader oid := 'keeper_readonly'::regrole;
  item record;
  allowed_tables text[] := ARRAY[
    'owners', 'entities', 'identities', 'observations', 'revisions',
    'live_state', 'concepts', 'relationship_types'
  ];
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE oid = reader AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
  ) OR EXISTS (
    SELECT 1 FROM pg_roles WHERE oid <> reader AND pg_has_role(reader, oid, 'MEMBER')
  ) OR EXISTS (
    SELECT 1 FROM pg_database WHERE datname = current_database() AND datdba = reader
  ) OR has_database_privilege(reader, current_database(), 'CREATE') THEN
    RAISE EXCEPTION 'keeper_readonly has privileged attributes, membership, database ownership or CREATE';
  END IF;

  FOR item IN
    SELECT n.oid, n.nspname, n.nspowner
    FROM pg_namespace n
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_toast%'
      AND n.nspname NOT LIKE 'pg_temp_%'
  LOOP
    IF item.nspowner = reader OR has_schema_privilege(reader, item.oid, 'CREATE') THEN
      RAISE EXCEPTION 'keeper_readonly owns or can create in schema %', item.nspname;
    END IF;
  END LOOP;

  FOR item IN
    SELECT c.oid, c.relname, c.relowner, c.relkind, n.nspname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_toast%'
      AND n.nspname NOT LIKE 'pg_temp_%'
  LOOP
    IF item.relowner = reader THEN
      RAISE EXCEPTION 'keeper_readonly owns %.%', item.nspname, item.relname;
    END IF;
    IF item.relkind = 'S' THEN
      IF has_sequence_privilege(reader, item.oid, 'USAGE, SELECT, UPDATE') THEN
        RAISE EXCEPTION 'keeper_readonly has sequence privilege on %.%', item.nspname, item.relname;
      END IF;
    ELSE
      IF has_table_privilege(reader, item.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
         OR has_any_column_privilege(reader, item.oid, 'INSERT, UPDATE, REFERENCES') THEN
        RAISE EXCEPTION 'keeper_readonly can write %.%', item.nspname, item.relname;
      END IF;
      IF NOT (item.nspname = 'keeper' AND item.relname = ANY (allowed_tables))
         AND (has_table_privilege(reader, item.oid, 'SELECT')
              OR has_any_column_privilege(reader, item.oid, 'SELECT')) THEN
        RAISE EXCEPTION 'keeper_readonly can read excluded relation %.%', item.nspname, item.relname;
      END IF;
    END IF;
  END LOOP;

  FOR item IN
    SELECT p.oid, p.proowner, n.nspname
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_toast%'
      AND n.nspname NOT LIKE 'pg_temp_%'
  LOOP
    IF item.proowner = reader OR has_function_privilege(reader, item.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'keeper_readonly owns or can execute routine %', item.oid::regprocedure;
    END IF;
  END LOOP;
END
$verify$;

COMMIT;
