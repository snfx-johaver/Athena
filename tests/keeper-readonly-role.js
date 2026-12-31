'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');

const MIGRATIONS = [
  '003_keeper.sql',
  '004_keeper_ontology.sql',
  '011_keeper_graph_sync.sql',
  '012_keeper_content.sql',
  '013_keeper_memory_review.sql',
  '014_keeper_turn_proposals.sql',
];
const READ_TABLES = [
  'owners',
  'entities',
  'identities',
  'observations',
  'revisions',
  'live_state',
  'concepts',
  'relationship_types',
];
const EXCLUDED_TABLES = [
  'operations',
  'schema_version',
  'revision_embeddings',
  'graph_sync_state',
  'content_work',
  'content_candidates',
  'memory_review_candidates',
  'turn_proposals',
];

function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

async function main() {
  const suffix = randomBytes(6).toString('hex');
  const reader = `keeper_reader_${suffix}`;
  const writer = `keeper_writer_${suffix}`;
  const unsafeMember = `keeper_unsafe_${suffix}`;
  const objectOwner = `keeper_object_owner_${suffix}`;
  const ddlOwner = `keeper_ddl_owner_${suffix}`;
  const db = new PGlite();
  let checks = 0;
  const check = (condition, message) => {
    assert.ok(condition, message);
    checks++;
  };
  const asRole = async (role, action) => {
    await db.exec(`SET ROLE ${quoteIdentifier(role)}`);
    try {
      return await action();
    } finally {
      await db.exec('RESET ROLE');
    }
  };
  const denied = async (role, sql) => {
    await assert.rejects(asRole(role, () => db.query(sql)), /permission denied/i, sql);
    checks++;
  };

  try {
    for (const migration of MIGRATIONS) {
      const source = fs.readFileSync(path.join(__dirname, '..', 'migrate', migration), 'utf8');
      await db.exec(source);
    }

    await db.exec(`
      CREATE TABLE keeper.revision_embeddings (id integer PRIMARY KEY);
      CREATE SCHEMA keeper_rebuild;
      CREATE TABLE keeper_rebuild.runs (id integer PRIMARY KEY);
      CREATE TABLE public.keeper_reader_probe (id integer PRIMARY KEY);
      CREATE TABLE public.effect_receipts (id integer PRIMARY KEY);
      CREATE TABLE public.effect_approvals (id integer PRIMARY KEY);
      GRANT USAGE, CREATE ON SCHEMA keeper TO PUBLIC;
      CREATE ROLE ${quoteIdentifier(reader)}
        NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
      CREATE ROLE ${quoteIdentifier(writer)}
        NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
      CREATE ROLE ${quoteIdentifier(unsafeMember)}
        NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
      CREATE ROLE ${quoteIdentifier(objectOwner)}
        NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
      CREATE ROLE ${quoteIdentifier(ddlOwner)}
        NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
      GRANT SELECT ON keeper.operations, keeper.memory_review_candidates, keeper.turn_proposals TO PUBLIC;
      GRANT SELECT ON keeper.operations TO ${quoteIdentifier(reader)};
      GRANT UPDATE (owner) ON keeper.owners TO ${quoteIdentifier(reader)};
      GRANT SELECT (owner) ON keeper.operations TO PUBLIC;
      GRANT SELECT ON public.effect_receipts TO ${quoteIdentifier(reader)};
      GRANT CREATE ON DATABASE postgres TO ${quoteIdentifier(reader)};
      GRANT UPDATE ON keeper.operations TO ${quoteIdentifier(writer)};
      GRANT ${quoteIdentifier(writer)} TO ${quoteIdentifier(unsafeMember)};
      GRANT USAGE, CREATE ON SCHEMA keeper TO ${quoteIdentifier(objectOwner)};
      GRANT USAGE, CREATE ON SCHEMA keeper TO ${quoteIdentifier(ddlOwner)};
      SET ROLE ${quoteIdentifier(objectOwner)};
      CREATE TABLE keeper.owner_probe (id integer PRIMARY KEY);
      RESET ROLE;
    `);

    check((await db.query(
      'SELECT has_table_privilege($1, $2, $3) AS allowed',
      [reader, 'keeper.operations', 'SELECT'],
    )).rows[0].allowed, 'PUBLIC and direct SELECT are effective before the policy is applied');
    check((await db.query(
      'SELECT has_table_privilege($1, $2, $3) AS allowed',
      [unsafeMember, 'keeper.operations', 'UPDATE'],
    )).rows[0].allowed, 'role membership inherits writer privileges');
    check((await db.query(
      `SELECT c.relowner=(SELECT oid FROM pg_roles WHERE rolname=$1) AS owned
       FROM pg_class c WHERE c.oid='keeper.owner_probe'::regclass`,
      [objectOwner],
    )).rows[0].owned, 'owner probe is owned by a different role');

    const policyPath = path.join(__dirname, '..', 'integrations', 'keeper-postgres', 'keeper-readonly-role.sql');
    const policy = fs.readFileSync(policyPath, 'utf8').replaceAll('keeper_readonly', reader);
    const publicTempBefore = (await db.query(
      `SELECT EXISTS (
         SELECT 1 FROM pg_database d, LATERAL aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
         WHERE d.datname = current_database() AND a.grantee = 0 AND a.privilege_type = 'TEMPORARY'
       ) AS allowed`,
    )).rows[0].allowed;
    check(publicTempBefore, 'fixture starts with PUBLIC TEMPORARY');
    await assert.rejects(db.exec(policy), /can read excluded relation public\.effect_receipts/);
    checks++;
    await db.exec('ROLLBACK');
    check((await db.query(
      'SELECT has_table_privilege($1, $2, $3) AS allowed',
      [reader, 'keeper.operations', 'SELECT'],
    )).rows[0].allowed, 'failed verification rolls back Keeper ACL changes');
    await db.exec(`REVOKE SELECT ON public.effect_receipts FROM ${quoteIdentifier(reader)}`);

    await db.exec(`GRANT MAINTAIN ON public.effect_approvals TO ${quoteIdentifier(reader)}`);
    await assert.rejects(db.exec(policy), /can write public\.effect_approvals/);
    checks++;
    await db.exec(`ROLLBACK; REVOKE MAINTAIN ON public.effect_approvals FROM ${quoteIdentifier(reader)}`);

    await db.exec(`GRANT ${quoteIdentifier(writer)} TO ${quoteIdentifier(reader)}`);
    await assert.rejects(db.exec(policy), /privileged attributes, membership/);
    checks++;
    await db.exec(`ROLLBACK; REVOKE ${quoteIdentifier(writer)} FROM ${quoteIdentifier(reader)}`);

    await db.exec('CREATE FUNCTION public.receipt_probe() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$');
    await assert.rejects(db.exec(policy), /owns or can execute routine (?:public\.)?receipt_probe/);
    checks++;
    await db.exec('ROLLBACK; REVOKE EXECUTE ON FUNCTION public.receipt_probe() FROM PUBLIC');
    await db.exec(policy);

    check((await db.query(
      `SELECT EXISTS (
         SELECT 1 FROM pg_database d, LATERAL aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
         WHERE d.datname = current_database() AND a.grantee = 0 AND a.privilege_type = 'TEMPORARY'
       ) AS allowed`,
    )).rows[0].allowed === publicTempBefore, 'PUBLIC TEMPORARY is preserved');
    const databasePrivileges = (await db.query(
      `SELECT has_database_privilege($1, current_database(), 'CONNECT') AS connect,
              has_database_privilege($1, current_database(), 'TEMPORARY') AS temporary,
              has_database_privilege($1, current_database(), 'CREATE') AS create`,
      [reader],
    )).rows[0];
    check(databasePrivileges.connect && databasePrivileges.temporary && !databasePrivileges.create,
      'reader has CONNECT and TEMPORARY but not database CREATE');
    await asRole(reader, () => db.exec('CREATE TEMPORARY TABLE keeper_temp_probe (id integer)'));
    checks++;
    check(!(await db.query(
      `SELECT has_column_privilege($1, 'keeper.owners', 'owner', 'UPDATE') AS allowed`,
      [reader],
    )).rows[0].allowed, 'direct column UPDATE is revoked');
    check(!(await db.query(
      `SELECT has_column_privilege($1, 'keeper.operations', 'owner', 'SELECT') AS allowed`,
      [reader],
    )).rows[0].allowed, 'PUBLIC column SELECT on an excluded table is revoked');

    const role = (await db.query(
      `SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolinherit
       FROM pg_roles WHERE rolname=$1`,
      [reader],
    )).rows[0];
    check(role && Object.values(role).every(value => value === false),
      'reader role is not privileged and does not inherit');
    const memberships = await db.query(
      `SELECT r.rolname FROM pg_roles r
       WHERE r.rolname <> $1 AND pg_has_role($1, r.oid, 'MEMBER')`,
      [reader],
    );
    check(memberships.rows.length === 0, 'reader has no role memberships');

    const schemaPrivileges = (await db.query(
      `SELECT has_schema_privilege($1, 'keeper', 'USAGE') AS usage,
              has_schema_privilege($1, 'keeper', 'CREATE') AS create`,
      [reader],
    )).rows[0];
    check(schemaPrivileges.usage && !schemaPrivileges.create,
      'reader can resolve Keeper objects but cannot create in the schema');

    for (const table of READ_TABLES) {
      const result = await asRole(reader, () => db.query(
        `SELECT current_user AS role, count(*)::int AS count FROM keeper.${quoteIdentifier(table)}`,
      ));
      check(result.rows[0].role === reader, `query runs as ${reader}`);
      check(Number.isInteger(result.rows[0].count), `SELECT allowed on keeper.${table}`);
      for (const privilege of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) {
        const privilegeResult = await db.query(
          'SELECT has_table_privilege($1, $2, $3) AS allowed',
          [reader, `keeper.${table}`, privilege],
        );
        check(!privilegeResult.rows[0].allowed, `${privilege} denied on keeper.${table}`);
      }
    }

    for (const table of EXCLUDED_TABLES) {
      const result = await db.query(
        'SELECT has_table_privilege($1, $2, $3) AS allowed',
        [reader, `keeper.${table}`, 'SELECT'],
      );
      check(!result.rows[0].allowed, `SELECT denied on keeper.${table}`);
      await denied(reader, `SELECT * FROM keeper.${quoteIdentifier(table)}`);
    }

    for (const relation of [
      'keeper.owner_probe', 'keeper_rebuild.runs', 'public.keeper_reader_probe',
      'public.effect_receipts', 'public.effect_approvals',
    ]) {
      const result = await db.query(
        'SELECT has_table_privilege($1, $2, $3) AS allowed',
        [reader, relation, 'SELECT'],
      );
      check(!result.rows[0].allowed, `no grant on ${relation}`);
      await denied(reader, `SELECT * FROM ${relation}`);
    }
    check((await db.query(
      `SELECT has_function_privilege($1, 'keeper.validate_relationship_type()', 'EXECUTE') AS allowed`,
      [reader],
    )).rows[0].allowed === false, 'PUBLIC execution revoked from the existing Keeper trigger function');
    check((await db.query(
      `SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='keeper' AND c.relowner=(SELECT oid FROM pg_roles WHERE rolname=$1)`,
      [reader],
    )).rows[0].count === 0, 'reader owns no Keeper relations');
    check((await db.query(
      `SELECT c.relowner=(SELECT oid FROM pg_roles WHERE rolname=$1) AS owned
       FROM pg_class c WHERE c.oid='keeper.owner_probe'::regclass`,
      [reader],
    )).rows[0].owned === false, 'reader is not the owner of the probe relation');

    await denied(reader, "INSERT INTO keeper.owners(owner) VALUES ('denied-fixture')");
    await denied(reader, "UPDATE keeper.owners SET owner='denied-fixture'");
    await denied(reader, 'DELETE FROM keeper.owners');
    await denied(reader, 'CREATE TABLE keeper.denied_fixture (id integer)');

    await db.exec(`
      ALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdentifier(ddlOwner)}
        GRANT SELECT ON TABLES TO PUBLIC;
      SET ROLE ${quoteIdentifier(ddlOwner)};
      CREATE TABLE keeper.future_table_probe (id integer PRIMARY KEY);
      CREATE FUNCTION keeper.future_function_probe() RETURNS text
        LANGUAGE sql SECURITY DEFINER AS $$ SELECT 'fixture'::text $$;
      RESET ROLE;
    `);
    check((await db.query(
      'SELECT has_table_privilege($1, $2, $3) AS allowed',
      [reader, 'keeper.future_table_probe', 'SELECT'],
    )).rows[0].allowed, 'global default table ACL is inherited by a future Keeper table');
    const futureTable = await asRole(reader, () => db.query(
      'SELECT count(*)::int AS count FROM keeper.future_table_probe',
    ));
    check(futureTable.rows[0].count === 0, 'PUBLIC default allows the reader to select a future table');
    check((await db.query(
      `SELECT has_function_privilege($1, 'keeper.future_function_probe()', 'EXECUTE') AS allowed`,
      [reader],
    )).rows[0].allowed, 'default PUBLIC EXECUTE applies to a future function');
    const futureFunction = await asRole(reader, () => db.query(
      'SELECT keeper.future_function_probe() AS value',
    ));
    check(futureFunction.rows[0].value === 'fixture', 'PUBLIC default allows execution of a future function');

    await db.exec(`
      REVOKE ALL ON keeper.future_table_probe FROM PUBLIC, ${quoteIdentifier(reader)};
      REVOKE EXECUTE ON FUNCTION keeper.future_function_probe() FROM PUBLIC, ${quoteIdentifier(reader)};
    `);
    await denied(reader, 'SELECT * FROM keeper.future_table_probe');
    await denied(reader, 'SELECT keeper.future_function_probe()');

    console.log(`Keeper read-only role: ${checks} disposable PostgreSQL ACL checks passed.`);
  } finally {
    await db.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
