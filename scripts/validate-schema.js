'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { prepareActionRequest } = require('../lib/frostActions');
const { createFrostActionStore } = require('../lib/frostActionStore');
const { CANONICAL_ACTIONS, catalogActionItems } = require('../lib/frostBoardActionCatalog');

async function main() {
  const db = new PGlite({ extensions: { uuid_ossp } });
  try {
    await db.waitReady;
    // A real PostgreSQL engine must reject malformed DDL and unresolved types.
    await assert.rejects(db.exec('CREATE TABLE broken (id );'));
    await assert.rejects(db.exec('CREATE TABLE broken (id nonexistent_ci_type);'));
    const migrations = ['schema.sql', '002_auth_audit.sql', '006_instance_settings.sql', '007_admin_bootstrap.sql', '008_account_security.sql'];
    for (let pass = 0; pass < 2; pass++) {
      for (const migration of migrations) {
        await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', migration), 'utf8'));
      }
    }
    for (const table of ['social_users', 'blog_posts', 'user_sessions', 'admin_users', 'audit_log', 'instance_settings',
      'admin_account_security', 'admin_passkeys', 'admin_auth_challenges', 'admin_access_tokens']) {
      const { rows } = await db.query('SELECT to_regclass($1)::text AS name', [table]);
      assert.equal(rows[0].name, table, `Migration did not create ${table}`);
    }
    const { rows } = await db.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'blog_posts'");
    for (const column of ['linkedin_url', 'author_id', 'metadata']) {
      assert(rows.some(row => row.column_name === column), `Missing blog_posts.${column}`);
    }
    await db.query("INSERT INTO instance_settings(scope, setting_key, value) VALUES ('system', 'schema-control', $1)", [{ retained: true }]);
    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '006_instance_settings.sql'), 'utf8'));
    const retained = await db.query("SELECT value FROM instance_settings WHERE scope='system' AND setting_key='schema-control'");
    assert.deepEqual(retained.rows[0].value, { retained: true });
    await assert.rejects(db.query("INSERT INTO instance_settings(scope, setting_key, value) VALUES ('invalid scope', 'control', '{}')"));
    const credentials = await db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'admin_users'");
    for (const column of ['must_change_credentials', 'credential_version']) assert(credentials.rows.some(row => row.column_name === column));
    const board = { slug: 'openclaw-curator-presentation-media-pulse', agent_key: 'curator',
      visibility: 'private', source_path: 'openclaw:curator', checksum: 'a'.repeat(64),
      metadata: { action_runtime: 'openclaw', trust_domain: 'private' } };
    await db.query('INSERT INTO frost_boards(slug,agent_key,checksum,metadata) VALUES ($1,$2,$3,$4)',
      [board.slug, board.agent_key, board.checksum, board.metadata]);
    const prepared = prepareActionRequest({ board, item: catalogActionItems(board)[0],
      actionType: 'do_now', owner: 'schema-fixture', idempotencyKey: 'schema-observe-control' });
    assert.equal(prepared.error, undefined);
    assert.equal(prepared.action.authorizationMode, 'observe');
    const store = createFrostActionStore(() => db);
    await db.exec(`ALTER TABLE frost_board_actions DROP CONSTRAINT frost_board_actions_authorization_mode_check;
      ALTER TABLE frost_board_actions ADD CONSTRAINT frost_board_actions_authorization_mode_check
        CHECK (authorization_mode IN ('feedback','prepare','execute'));`);
    await assert.rejects(store.create(prepared.action), error =>
      error.code === '23514' && error.message.includes('frost_board_actions_authorization_mode_check'));
    const historical = await store.create({ ...prepared.action, authorizationMode: 'execute',
      idempotencyKey: 'schema-historical-control' });
    await db.query("UPDATE frost_board_actions SET status='blocked',error='Retained historical refusal' WHERE id=$1", [historical.id]);
    const schema = fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8');
    const bootSql = schema.split('-- >>> FROST COMMAND CENTER BEGIN')[1].split('-- <<< FROST COMMAND CENTER END')[0];
    await db.exec(bootSql);
    await db.exec(bootSql);
    const admitted = await store.create(prepared.action);
    assert.equal(admitted.authorization_mode, 'observe');
    assert.equal(admitted.status, 'queued');
    assert.equal(admitted.action_payload.fingerprint, prepared.action.actionPayload.fingerprint);
    assert.equal((await store.create(prepared.action)).id, admitted.id);
    const retainedAction = (await db.query('SELECT status,error,authorization_mode FROM frost_board_actions WHERE id=$1', [historical.id])).rows[0];
    assert.deepEqual(retainedAction, { status: 'blocked', error: 'Retained historical refusal', authorization_mode: 'execute' });
    await assert.rejects(store.create({ ...prepared.action, authorizationMode: 'invalid',
      idempotencyKey: 'schema-invalid-control' }), error => error.code === '23514');
    for (const [slug, [agentKey]] of Object.entries(CANONICAL_ACTIONS)) {
      const canonical = { ...board, slug, agent_key: agentKey };
      await db.query('INSERT INTO frost_boards(slug,agent_key,checksum,metadata) VALUES ($1,$2,$3,$4) ON CONFLICT (slug) DO NOTHING',
        [slug, agentKey, canonical.checksum, canonical.metadata]);
      const item = catalogActionItems(canonical)[0];
      const requested = prepareActionRequest({ board: canonical, item,
        actionType: item.immediate ? 'do_now' : 'send',
        owner: 'schema-fixture', idempotencyKey: `canonical-schema-${slug}` });
      assert.equal(requested.error, undefined);
      const stored = await store.create(requested.action);
      assert.equal(stored.board_slug, slug);
      assert.equal(stored.authorization_mode, item.immediate ? 'observe' : 'prepare');
      assert.equal(stored.action_payload.target.operation, item.target.operation);
      assert.equal((await store.create(requested.action)).id, stored.id);
    }
    console.log('Schema: repeatable migrations and boot upgrade, real observe-action persistence/deduplication, historical receipt preservation and rejecting controls passed');
  } finally {
    await db.close();
  }
}
main().catch(error => {
  console.error(`Schema validation failed: ${error.message}`);
  process.exitCode = 1;
});
