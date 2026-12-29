'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { prepareActionRequest, normaliseActionItems } = require('../lib/frostActions');
const { createFrostActionStore } = require('../lib/frostActionStore');
const { CANONICAL_ACTIONS, catalogActionItems } = require('../lib/frostBoardActionCatalog');
const { settleNativeOrphan } = require('../lib/nativeOrphanReconciliation');
const { createAgentFabricRepository } = require('../migrate/agentFabricRepository');
const { createWidgetLayoutRepository } = require('../lib/widgetLayout');

async function main() {
  const db = new PGlite({ extensions: { uuid_ossp } });
  try {
    await db.waitReady;
    // A real PostgreSQL engine must reject malformed DDL and unresolved types.
    await assert.rejects(db.exec('CREATE TABLE broken (id );'));
    await assert.rejects(db.exec('CREATE TABLE broken (id nonexistent_ci_type);'));
    const migrations = ['schema.sql', '002_auth_audit.sql', '003_keeper.sql', '004_keeper_ontology.sql',
      '006_instance_settings.sql', '007_admin_bootstrap.sql', '008_account_security.sql',
      '009_communication_corpus.sql', '010_email_cache_period.sql', '011_whatsapp_archive_metadata.sql',
      '011_keeper_graph_sync.sql', '012_keeper_content.sql', '013_keeper_memory_review.sql',
      '015_frost_effects.sql', '016_frost_todo_effect_guard.sql', '017_frost_effect_approval_receipts.sql',
      '018_frost_remaining_effect_guards.sql', '019_frost_approval_receipts.sql', '020_frost_widget_receipts.sql',
      '021_microsoft_owner_identity.sql'];
    for (let pass = 0; pass < 2; pass++) {
      for (const migration of migrations) {
        await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', migration), 'utf8'));
      }
    }
    for (const table of ['social_users', 'reader_feeds', 'reader_entries', 'reader_editions', 'reader_books', 'reader_book_notes', 'blog_posts', 'user_sessions', 'admin_users', 'audit_log', 'instance_settings',
      'admin_account_security', 'admin_passkeys', 'admin_auth_challenges', 'admin_access_tokens', 'system_access_tokens',
      'frost_effect_approval_receipts', 'frost_widget_receipts', 'frost_widget_effect_locks']) {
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
    assert.equal(prepared.action.agentKey, 'hearth');
    assert.equal(board.agent_key, 'curator', 'source identity must remain unchanged');
    assert.equal(prepared.action.authorizationMode, 'observe');
    const altered = { ...catalogActionItems(board)[0],
      target: { type: 'agent-operation', operation: 'home.control' } };
    assert.ok(prepareActionRequest({ board, item: altered, actionType: 'send',
      owner: 'schema-fixture', idempotencyKey: 'schema-altered-owner-control' }).error,
    'a legacy source cannot inherit unrelated successor operations');
    const changedLabel = { ...catalogActionItems(board)[0], label: 'Different action' };
    assert.ok(prepareActionRequest({ board, item: changedLabel, actionType: 'send',
      owner: 'schema-fixture', idempotencyKey: 'schema-changed-label-control' }).error,
    'a changed catalog item cannot inherit successor authority');
    const normalized = normaliseActionItems(catalogActionItems(board)).items[0];
    const normalizedRequest = prepareActionRequest({ board, item: normalized, actionType: 'send',
      owner: 'schema-fixture', idempotencyKey: 'schema-normalized-owner-control' });
    assert.equal(normalizedRequest.error, undefined);
    assert.equal(normalizedRequest.action.agentKey, 'hearth');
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
    assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM frost_widget_layouts')).rows[0].count, 0,
      'A fresh instance must not invent a shared layout');
    const olderLayout = { columns: { left: 1, right: 1 }, widgets: {} };
    const latestLayout = { columns: { left: 4, right: 2 }, widgets: { clock: {
      rail: 'left', column: 1, order: 0, minimized: true, removed: false,
    } } };
    await db.query(`INSERT INTO frost_widget_layouts(owner_id,revision,layout,updated_at)
      VALUES ('admin:fixture',41,$1,'2026-01-01'),('microsoft:fixture',2,$2,'2026-02-01')`,
    [olderLayout, latestLayout]);
    const formerLayouts = (await db.query("SELECT * FROM frost_widget_layouts WHERE owner_id <> 'instance' ORDER BY owner_id")).rows;
    await db.exec(bootSql);
    const layoutRepository = createWidgetLayoutRepository(db);
    assert.deepEqual(await layoutRepository.get('instance'), { revision: 42, layout: latestLayout },
      'The latest timestamp, not the largest per-credential revision, selects the shared layout');
    assert.equal(await layoutRepository.save('instance', 41, olderLayout), null,
      'A pre-migration tab cannot overwrite the shared layout using an old revision');
    assert.deepEqual(await layoutRepository.save('instance', 42, olderLayout), { revision: 43 });
    await db.exec(bootSql);
    assert.deepEqual(await layoutRepository.get('instance'), { revision: 43, layout: olderLayout },
      'Repeated startup must retain the shared workspace, not reimport a former layout');
    assert.deepEqual((await db.query("SELECT * FROM frost_widget_layouts WHERE owner_id <> 'instance' ORDER BY owner_id")).rows, formerLayouts,
      'Migration must preserve all former layouts as recovery records');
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
      assert.equal(requested.action.agentKey, ['curator', 'pulse'].includes(agentKey) ? 'hearth' : agentKey);
      const stored = await store.create(requested.action);
      assert.equal(stored.board_slug, slug);
      assert.equal(stored.authorization_mode, item.immediate ? 'observe' : 'prepare');
      assert.equal(stored.action_payload.target.operation, item.target.operation);
      assert.equal((await store.create(requested.action)).id, stored.id);
    }
    const native = { origin: 'openclaw-native-v1', transport: 'openclaw-chat-v1',
      runId: 'native-orphan-fixture', sessionKey: 'agent:main:orphan-schema' };
    const inserted = await db.query(`INSERT INTO frost_agent_tasks
      (owner,title,objective,status,runtime_id,agent_id,correlation_id,repository_context,error_code,cancellation_state)
      VALUES ('schema-fixture','Orphan','Private fixture','cancellation_requested','openclaw','main','orphan-schema',
        $1,'native_continuation_unavailable','unconfirmed') RETURNING *,updated_at::text AS lifecycle_version`,
    [JSON.stringify({ nativeAgent: native })]);
    const task = inserted.rows[0];
    await db.query("INSERT INTO frost_agent_runs(task_id,runtime_id) VALUES ($1,'openclaw')", [task.id]);
    const evidence = { schemaVersion: 1, status: 'orphaned', reason: 'orphaned_native_execution',
      runId: native.runId, sessionKey: native.sessionKey, agentId: 'main', observedAt: new Date().toISOString(),
      nativeOutcome: 'unknown', effectOutcome: 'unknown', localOnly: true, applicationWorkerOwnership: 'unowned',
      ownership: { pid: 7, sessionId: 'physical', lifecycleRevision: 'revision', sessionStatus: 'done',
        activeRuns: 0, writeCustodyCount: 0, activeWorkerTasks: 0, pendingWorkerTasks: 0, childOwnerCount: 0,
        activeWork: { rootRequests: 0, cronRuns: 0, sessionMutations: 0, terminalPersistence: 0, lifecycleWrites: 0 } },
      lastNativeState: { turnStatus: 'unknown', continuationStatus: 'unavailable' } };
    assert.equal(await settleNativeOrphan(db, { ...task, lifecycle_version: '2000-01-01' }, evidence), null);
    await db.query("UPDATE frost_board_actions SET status='running' WHERE id=$1", [admitted.id]);
    assert.equal(await settleNativeOrphan(db, task, evidence), null);
    await db.query("UPDATE frost_board_actions SET status='queued' WHERE id=$1", [admitted.id]);
    const orphan = await settleNativeOrphan(db, task, evidence);
    assert.equal(orphan.status, 'cancelled');
    assert.equal(orphan.cancellation_state, 'orphaned');
    assert.equal(orphan.repository_context.nativeOrphanReconciliation.nativeOutcome, 'unknown');
    assert.deepEqual(orphan.repository_context.nativeAgent, native);
    const audit = (await db.query("SELECT metadata FROM frost_agent_events WHERE task_id=$1 AND event_type='task.cancelled_orphaned'", [task.id])).rows;
    assert.equal(audit.length, 1);
    assert.equal(audit[0].metadata.previousCancellationState, 'unconfirmed');
    assert.equal(audit[0].metadata.effectOutcome, 'unknown');
    assert.equal((await db.query('SELECT status,error_code,completed_at FROM frost_agent_runs WHERE task_id=$1', [task.id])).rows[0].status, 'cancelled');
    assert.equal(await settleNativeOrphan(db, task, evidence), null);
    assert.equal(await createAgentFabricRepository(db).updateTask(task.id, { status: 'running' }), null);
    const repository = createAgentFabricRepository(db);
    const persistedOrphan = await repository.getTask(task.id, task.owner);
    const continuity = require('../lib/nativeTaskContinuity').nativeTaskContinuity(persistedOrphan,
      await repository.readNativeContinuity(task.id, task.owner));
    assert.equal(continuity.handoff.outcome, 'unknown');
    assert.equal(continuity.handoff.lifecycleStatus, 'cancelled_orphaned');
    assert.equal(continuity.handoff.effectOutcome, 'unknown');
    console.log('Schema: repeatable migrations, action persistence and audited UNKNOWN-outcome orphan cancellation with rejecting controls passed');
  } finally {
    await db.close();
  }
}
main().catch(error => {
  console.error(`Schema validation failed: ${error.message}`);
  process.exitCode = 1;
});
