'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { effectKey, argsHash, createFrostEffectsStore } = require('../lib/frostEffects');
const { createFrostTodoReconciler } = require('../lib/frostEffectsHttp');

function fixtureCsrf(req, res, next) {
  if (req.get('x-csrf-token') !== req.session?.csrfToken) return res.sendStatus(403);
  next();
}

async function checkLegacyUpgrade() {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE frost_effects (
      action_id UUID PRIMARY KEY, idempotency_key TEXT NOT NULL UNIQUE,
      task_id TEXT, tool TEXT NOT NULL, args_hash TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('intended', 'attempting', 'succeeded', 'failed', 'unknown')),
      external_ref TEXT, receipt_json JSONB, attempt_count INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
    );
    INSERT INTO frost_effects(action_id,idempotency_key,tool,args_hash,state)
      VALUES ('00000000-0000-4000-8000-000000000099','legacy-upgrade','mail.send','old','unknown');`);
    const migration = fs.readFileSync(path.join(__dirname, '..', 'migrate', '015_frost_effects.sql'), 'utf8');
    await db.exec(migration);
    await db.exec(migration);
    const todoGuard = fs.readFileSync(path.join(__dirname, '..', 'migrate', '016_frost_todo_effect_guard.sql'), 'utf8');
    await db.exec(todoGuard);
    await db.exec(todoGuard);
    const approvals = fs.readFileSync(path.join(__dirname, '..', 'migrate', '017_frost_effect_approval_receipts.sql'), 'utf8');
    await db.exec(approvals);
    await db.exec(approvals);
    const remainingGuard = fs.readFileSync(path.join(__dirname, '..', 'migrate', '018_frost_remaining_effect_guards.sql'), 'utf8');
    await db.exec(remainingGuard);
    await db.exec(remainingGuard);
    const result = await db.query("SELECT state,guard_hash FROM frost_effects WHERE idempotency_key='legacy-upgrade'");
    assert.deepEqual(result.rows, [{ state: 'unknown', guard_hash: null }]);
    const store = createFrostEffectsStore(() => db);
    await assert.rejects(store.begin({ taskId: null, actionId: '00000000-0000-4000-8000-000000000098',
      idempotencyKey: 'new-upgrade', tool: 'mail.send', guardArgs: { body: 'test' } }),
    { code: 'frost-effect-conflict' });
    let legacyDispatches = 0;
    async function legacyWriter(tool) {
      await db.query(`INSERT INTO frost_effects
        (action_id, idempotency_key, task_id, tool, args_hash, state, attempt_count)
        VALUES ($1,$2,$3,$4,$5,'intended',0)
        ON CONFLICT (idempotency_key) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
        WHERE frost_effects.tool = EXCLUDED.tool AND frost_effects.args_hash = EXCLUDED.args_hash
          AND frost_effects.task_id IS NOT DISTINCT FROM EXCLUDED.task_id
        RETURNING *`,
      ['00000000-0000-4000-8000-000000000097', `legacy-${tool}`, 'older-process', tool, 'old']);
      legacyDispatches++;
    }
    for (const tool of ['mail.send', 'mail.rsvp', 'mail.mutate', 'contacts.mutate', 'todo.mutate',
      'calendar.create', 'calendar.update', 'calendar.delete', 'microsoft.todo.native']) {
      await assert.rejects(legacyWriter(tool), { code: '23514' },
        'An older ledger writer must fail before dispatch');
    }
    assert.equal(legacyDispatches, 0);
    const nativeTodo = { actionId: '00000000-0000-4000-8000-000000000111',
      idempotencyKey: 'native-todo-guard-one', taskId: 'todo-native:list-one:task-one',
      tool: 'microsoft.todo.native', guardArgs: { listId: 'list-one', resourceId: 'task-one' } };
    await store.begin(nativeTodo);
    await store.attempting(nativeTodo.idempotencyKey);
    await assert.rejects(store.begin({ ...nativeTodo, actionId: '00000000-0000-4000-8000-000000000112',
      idempotencyKey: 'native-todo-guard-two' }), { code: 'frost-effect-unresolved' },
    'An unresolved native mutation locks the same parent task');
    await db.query("UPDATE frost_effects SET args_hash='retained' WHERE idempotency_key='legacy-upgrade'");
    assert.equal((await db.query("SELECT state FROM frost_effects WHERE idempotency_key='legacy-upgrade'")).rows[0].state,
      'unknown', 'Existing unresolved records remain available for reconciliation');
  } finally {
    await db.close();
  }
}

const webSession = (id, username, credentialVersion) =>
  ({ authenticated: true, userId: `admin:${id}`, username, credentialVersion, createdAt: Date.now() });
const insertSession = (db, sid, session) => db.query(
  "INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", [sid, session]);

async function checkOwnerReview() {
  const express = require('express');
  const { createFrostEffectsAdminRouter } = require('../lib/frostEffectsAdmin');
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '015_frost_effects.sql'), 'utf8'));
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean, role text DEFAULT 'admin');
    CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false),
      ('00000000-0000-4000-8000-000000000104','second',1,false);`);
  const pool = { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  const store = createFrostEffectsStore(() => pool);
  const id = '00000000-0000-4000-8000-000000000102';
  await store.begin({ actionId: id, idempotencyKey: 'owner-review', taskId: 'turn', tool: 'twilio.call' });
  await store.attempting('owner-review');
  await store.settle('owner-review', 'unknown');
  let actor = webSession('00000000-0000-4000-8000-000000000101', 'owner', 3);
  let sessionId = 'owner-session';
  const second = webSession('00000000-0000-4000-8000-000000000104', 'second', 1);
  await insertSession(db, sessionId, actor);
  await insertSession(db, 'second-session', second);
  const app = express(); app.use(express.json());
  app.use('/admin', (req, _res, next) => { req.session = actor; req.sessionID = sessionId; next(); },
    createFrostEffectsAdminRouter({ getPool: () => pool }));
  const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const url = `http://127.0.0.1:${server.address().port}/admin`;
  const post = input => fetch(`${url}/${id}/resolve`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  try {
    actor = { ...actor, userId: 'admin:00000000-0000-4000-8000-000000000999' };
    assert.equal((await fetch(url)).status, 403);
    actor = { ...actor, userId: 'admin:00000000-0000-4000-8000-000000000101', credentialVersion: 2 };
    assert.equal((await fetch(url)).status, 403, 'A stale owner session cannot review');
    actor = second; sessionId = 'second-session';
    assert.equal((await fetch(url)).status, 200, 'Every active administrator account can review');
    await db.query("UPDATE admin_users SET role='viewer' WHERE username='second'");
    assert.equal((await fetch(url)).status, 200, 'An active account can review regardless of its role');
    actor = webSession('00000000-0000-4000-8000-000000000101', 'owner', 3); sessionId = 'owner-session';
    const listing = await (await fetch(url)).json();
    assert.equal(listing.effects.length, 1);
    const row = listing.effects[0];
    const input = { state: row.state, version: row.version, decision: 'failed',
      note: 'Checked provider status', confirmation: 'I VERIFIED THIS EFFECT IS NOT RUNNING' };
    assert.equal((await post({ ...input, confirmation: 'yes' })).status, 400);
    assert.equal((await post({ ...input, note: '   ' })).status, 400);
    assert.equal((await post({ ...input, version: '2000-01-01T00:00:00Z' })).status, 409);
    actor.credentialVersion = 2;
    assert.equal((await post(input)).status, 403);
    actor.credentialVersion = 3;
    await db.exec('DROP TABLE audit_log');
    assert.equal((await post(input)).status, 503, 'Audit failure rolls back the decision');
    assert.equal((await store.get('owner-review')).state, 'unknown');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_effect_resolutions')).rows[0].n, 0);
    await db.exec('CREATE TABLE audit_log (username text, action text, details jsonb, ip text)');
    assert.equal((await post(input)).status, 200);
    assert.equal((await store.get('owner-review')).state, 'failed');
    assert.equal((await post(input)).status, 409, 'A decision cannot be replayed');
    await assert.rejects(store.attempting('owner-review'), { code: 'frost-effect-already-attempted' });
    const audit = (await db.query('SELECT action,details FROM audit_log')).rows[0];
    assert.equal(audit.action, 'frost.effect.resolve');
    assert.equal(audit.details.note, 'Checked provider status');
    const resolution = (await db.query('SELECT previous_state,decision,note FROM frost_effect_resolutions')).rows[0];
    assert.deepEqual(resolution, { previous_state: 'unknown', decision: 'failed', note: 'Checked provider status' });
    assert.equal((await (await fetch(url)).json()).effects.length, 0);
    await store.begin({ actionId: '00000000-0000-4000-8000-000000000103',
      idempotencyKey: 'review-intended', taskId: 'turn-2', tool: 'twilio.call' });
    const intended = (await (await fetch(url)).json()).effects[0];
    const done = await fetch(`${url}/${intended.action_id}/resolve`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: intended.state,
        version: intended.version, decision: 'succeeded', note: 'Verified completion separately',
        confirmation: 'I VERIFIED THIS EFFECT IS NOT RUNNING' }) });
    assert.equal(done.status, 200);
    await assert.rejects(store.attempting('review-intended'), { code: 'frost-effect-already-attempted' });
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_effect_resolutions')).rows[0].n, 2);
    await db.query(`INSERT INTO frost_effects(action_id,idempotency_key,tool,args_hash,state)
      SELECT gen_random_uuid(), 'page-' || n, 'messaging.send', 'fixture', 'unknown'
      FROM generate_series(1,101) AS n`);
    const firstPage = await (await fetch(url)).json();
    const secondPage = await (await fetch(url + '?offset=100')).json();
    assert.equal(firstPage.effects.length, 100);
    assert.equal(firstPage.hasMore, true);
    assert.equal(secondPage.effects.length, 1);
    assert.equal(secondPage.hasMore, false);
    assert.equal((await fetch(url + '?offset=1')).status, 400);
  } finally { await new Promise(resolve => server.close(resolve)); await db.close(); }
}

async function checkApprovalReceipts() {
  const express = require('express');
  const { createFrostApprovalReceipts, createFrostApprovalRouter } = require('../lib/frostApprovalReceipts');
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
  const migration = fs.readFileSync(path.join(__dirname, '../migrate/019_frost_approval_receipts.sql'), 'utf8');
  await db.exec(migration);
  await db.exec(migration);
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean, role text DEFAULT 'admin');
    CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false),
      ('00000000-0000-4000-8000-000000000102','other',3,false);`);
  const pool = { connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  const session = { ...webSession('00000000-0000-4000-8000-000000000101', 'owner', 3), id: 'approval-owner' };
  const otherSession = { ...webSession('00000000-0000-4000-8000-000000000102', 'other', 3), id: 'approval-other' };
  await insertSession(db, session.id, session);
  await insertSession(db, otherSession.id, otherSession);
  const generation = (agentId, runId) => ({ agentId, sessionKey: `agent:${agentId}:fixture`,
    sessionId: `${agentId}-session`, lifecycleRevision: `${agentId}-generation`, runId });
  const origin = { conversationId: 'conversation', root: generation('frost', 'root-run'),
    child: generation('nexus', 'child-run'), toolCallId: 'tool-call' };
  let validOrigin = true;
  const current = structuredClone(origin);
  const options = { getPool: () => pool, verifyOrigin: async () => validOrigin,
    verifySessionGeneration: async ({ role, generation: candidate }) =>
      require('node:util').isDeepStrictEqual(candidate, current[role]) };
  const store = createFrostApprovalReceipts(options);
  const disabled = createFrostApprovalReceipts({ ...options, verifyOrigin: undefined });
  const noGeneration = createFrostApprovalReceipts({ ...options, verifySessionGeneration: undefined });
  const action = { channel: 'signal', recipient: '+15555550123', message: 'synthetic message' };
  let actor = session;
  const app = express(); app.use(express.json());
  app.use('/approval', (req, _res, next) => { req.session = actor; next(); }, createFrostApprovalRouter({ store }));
  const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const url = `http://127.0.0.1:${server.address().port}/approval`;
  const decision = (id, body) => fetch(`${url}/${id}/decision`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    await assert.rejects(disabled.stage({ session, tool: 'messaging.send', action, origin }), { code: 'approval-origin-unverified' });
    const staged = await store.stage({ session, tool: 'messaging.send', action, origin });
    const listing = await (await fetch(url)).json();
    assert.deepEqual(listing.intents[0].action, action);
    assert.deepEqual(listing.intents[0].origin, origin);
    assert.deepEqual(listing.intents[0].owner, { id: session.userId.slice(6), username: 'owner', credentialVersion: 3 });
    assert.equal(listing.intents[0].canApprove, true);
    assert.equal(listing.intents[0].briefHash, staged.brief_hash);
    assert.equal((await disabled.pending(session))[0].canApprove, false);
    await assert.rejects(disabled.decide(session, { id: staged.id, briefHash: staged.brief_hash, decision: 'approve' }),
      { code: 'approval-origin-unverified' });
    assert.equal((await noGeneration.pending(session))[0].canApprove, false);
    await assert.rejects(noGeneration.decide(session, { id: staged.id, briefHash: staged.brief_hash, decision: 'approve' }),
      { code: 'approval-session-generation-unverified' });
    validOrigin = false;
    assert.equal((await (await fetch(url)).json()).intents[0].canApprove, false);
    assert.equal((await decision(staged.id, { briefHash: staged.brief_hash, decision: 'approve' })).status, 503);
    validOrigin = true;
    actor = { ...session, credentialVersion: 2 };
    assert.equal((await fetch(url)).status, 403);
    actor = otherSession;
    assert.equal((await decision(staged.id, { briefHash: staged.brief_hash, decision: 'approve' })).status, 409,
      'Another administrator cannot approve this account\'s intent');
    assert.deepEqual((await (await fetch(url)).json()).intents, []);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_approval_receipts')).rows[0].n, 0);
    const secondSession = { ...session, id: 'approval-owner-second' };
    await insertSession(db, secondSession.id, secondSession);
    actor = secondSession;
    assert.deepEqual((await (await fetch(url)).json()).intents, [], 'A second session of the account sees no intent');
    assert.equal((await decision(staged.id, { briefHash: staged.brief_hash, decision: 'approve' })).status, 409);
    assert.equal((await decision(staged.id, { briefHash: staged.brief_hash, decision: 'deny' })).status, 409);
    assert.equal((await db.query('SELECT state FROM frost_approval_intents')).rows[0].state, 'pending');
    actor = session;
    const request = { briefHash: staged.brief_hash, decision: 'approve' };
    current.root.sessionId = 'rebound-root';
    assert.equal((await (await fetch(url)).json()).intents[0].canApprove, false);
    assert.equal((await decision(staged.id, request)).status, 503,
      'A rebound root session cannot receive approval');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_approval_receipts')).rows[0].n, 0);
    current.root.sessionId = origin.root.sessionId;
    assert.equal((await decision(staged.id, { ...request, briefHash: '0'.repeat(64) })).status, 409);
    assert.equal((await decision(staged.id, { ...request, approved: true })).status, 400);
    await db.exec('DROP TABLE audit_log');
    assert.equal((await decision(staged.id, request)).status, 503);
    assert.equal((await db.query('SELECT state FROM frost_approval_intents')).rows[0].state, 'pending');
    await db.exec('CREATE TABLE audit_log (username text, action text, details jsonb, ip text)');
    assert.equal((await decision(staged.id, request)).status, 200);
    assert.equal((await decision(staged.id, request)).status, 409);
    assert.deepEqual((await db.query(`SELECT resolver_id,resolver_username,resolver_credential_version
      FROM frost_approval_receipts WHERE intent_id=$1`, [staged.id])).rows[0], {
      resolver_id: session.userId.slice(6), resolver_username: session.username, resolver_credential_version: 3,
    });
    await assert.rejects(store.claim({ session: secondSession, id: staged.id, tool: 'messaging.send', action, origin }),
      { code: 'approval-receipt-unavailable' });
    await assert.rejects(store.claim({ session, id: staged.id, tool: 'messaging.send',
      action: { ...action, message: 'changed' }, origin }), { code: 'approval-receipt-unavailable' });
    await assert.rejects(store.claim({ session, id: staged.id, tool: 'messaging.send', action,
      origin: { ...origin, root: { ...origin.root, runId: 'different' } } }), { code: 'approval-receipt-unavailable' });
    current.child.lifecycleRevision = 'rebound-child';
    await assert.rejects(store.claim({ session, id: staged.id, tool: 'messaging.send', action, origin }),
      { code: 'approval-session-generation-unverified' });
    assert.equal((await db.query('SELECT consumed_at FROM frost_approval_receipts WHERE intent_id=$1', [staged.id])).rows[0].consumed_at, null);
    current.child.lifecycleRevision = origin.child.lifecycleRevision;
    await assert.rejects(noGeneration.claim({ session, id: staged.id, tool: 'messaging.send', action, origin }),
      { code: 'approval-session-generation-unverified' });
    await db.query("UPDATE frost_approval_receipts SET resolver_username='other' WHERE intent_id=$1", [staged.id]);
    await assert.rejects(store.claim({ session, id: staged.id, tool: 'messaging.send', action, origin }),
      { code: 'approval-receipt-unavailable' });
    await db.query("UPDATE frost_approval_receipts SET resolver_username='owner' WHERE intent_id=$1", [staged.id]);
    validOrigin = false;
    await assert.rejects(store.claim({ session, id: staged.id, tool: 'messaging.send', action, origin }),
      { code: 'approval-origin-unverified' });
    validOrigin = true;
    const claim = await store.claim({ session, id: staged.id, tool: 'messaging.send', action, origin });
    assert.equal(claim.state, 'attempting');
    assert.equal((await db.query('SELECT state FROM frost_effects WHERE action_id=$1', [staged.id])).rows[0].state, 'attempting');
    assert.ok((await db.query('SELECT consumed_at FROM frost_approval_receipts WHERE intent_id=$1', [staged.id])).rows[0].consumed_at);
    await assert.rejects(store.claim({ session, id: staged.id, tool: 'messaging.send', action, origin }),
      { code: 'approval-receipt-unavailable' });
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_effects WHERE action_id=$1', [staged.id])).rows[0].n, 1,
      'Replaying a consumed receipt cannot create another effect');
    const conflicting = await store.stage({ session, tool: 'messaging.send', action, origin });
    assert.equal((await decision(conflicting.id, { briefHash: conflicting.brief_hash, decision: 'approve' })).status, 200);
    await assert.rejects(store.claim({ session, id: conflicting.id, tool: 'messaging.send', action, origin }),
      { code: '23505' });
    assert.equal((await db.query('SELECT state FROM frost_approval_intents WHERE id=$1', [conflicting.id])).rows[0].state, 'approved');
    assert.equal((await db.query('SELECT consumed_at FROM frost_approval_receipts WHERE intent_id=$1', [conflicting.id])).rows[0].consumed_at, null,
      'A failed ledger insert rolls back receipt consumption');
    const denied = await store.stage({ session, tool: 'messaging.send', action, origin });
    assert.equal((await decision(denied.id, { briefHash: denied.brief_hash, decision: 'deny' })).status, 200);
    await assert.rejects(store.claim({ session, id: denied.id, tool: 'messaging.send', action, origin }),
      { code: 'approval-receipt-unavailable' });
    const expired = await store.stage({ session, tool: 'twilio.call', action, origin });
    await db.query("UPDATE frost_approval_intents SET expires_at=clock_timestamp() - interval '1 second' WHERE id=$1", [expired.id]);
    assert.equal((await decision(expired.id, { briefHash: expired.brief_hash, decision: 'approve' })).status, 409);
    const approvedExpired = await store.stage({ session, tool: 'twilio.call', action, origin });
    assert.equal((await decision(approvedExpired.id, { briefHash: approvedExpired.brief_hash, decision: 'approve' })).status, 200);
    await db.query("UPDATE frost_approval_intents SET expires_at=clock_timestamp() - interval '1 second' WHERE id=$1", [approvedExpired.id]);
    await assert.rejects(store.claim({ session, id: approvedExpired.id, tool: 'twilio.call', action, origin }),
      { code: 'approval-receipt-unavailable' });
    assert.equal((await db.query('SELECT consumed_at FROM frost_approval_receipts WHERE intent_id=$1',
      [approvedExpired.id])).rows[0].consumed_at, null, 'An expired receipt stays unconsumed');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_effects WHERE action_id=$1',
      [approvedExpired.id])).rows[0].n, 0, 'An expired receipt cannot create an effect');
  } finally { await new Promise(resolve => server.close(resolve)); await db.close(); }
}

async function checkWidgetReceipts() {
  const { createFrostWidgetReceipts } = require('../lib/frostWidgetReceipts');
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/020_frost_widget_receipts.sql'), 'utf8'));
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean, role text DEFAULT 'admin');
    CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false);`);
  const principal = 'admin:00000000-0000-4000-8000-000000000101';
  const session = { authenticated: true, userId: principal, username: 'owner', credentialVersion: 3, createdAt: Date.now() };
  await db.query("INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", ['owner-session', session]);
  const query = (...args) => db.query(...args);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const receipts = createFrostWidgetReceipts({ getPool: () => pool });
  const effects = createFrostEffectsStore(() => pool);
  const request = { sessionID: 'owner-session', session, socket: { destroyed: false } };
  const origin = { widget: 'calendar', conversationId: '00000000-0000-4000-8000-000000000205', language: 'en',
    turnRef: 'a'.repeat(64), reviewHash: 'b'.repeat(64), execution: true };
  const input = { actionId: '00000000-0000-4000-8000-000000000201', idempotencyKey: 'calendar-action-one',
    taskId: 'event-one', tool: 'calendar.update',
    args: { accountId: 'account-one', calendarId: 'calendar-one', eventId: 'event-one', revision: 'r1',
      event: { summary: 'FROST TEST - delete me' } },
    guardArgs: { accountId: 'account-one', calendarId: 'calendar-one', operation: 'update', eventId: 'event-one' } };
  try {
    await receipts.authorize(request);
    await assert.rejects(receipts.issue(request, input, origin, { expectedSessionHash: '0'.repeat(64) }),
      { code: 'widget-owner-required' });
    await assert.rejects(receipts.issue(request, input, origin, { notAfter: Date.now() - 1 }),
      { code: 'widget-review-expired' });
    await assert.rejects(receipts.issue(request, { ...input, tool: 'twilio.call' }, origin),
      { code: 'invalid-widget-action' });
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_widget_receipts')).rows[0].n, 0);

    const receipt = await receipts.issue(request, input, origin);
    const auth = { request, receipt, origin };
    const saved = (await db.query('SELECT token_hash, session_hash, consumed_at, widget FROM frost_widget_receipts WHERE id=$1',
      [receipt.id])).rows[0];
    assert.notEqual(saved.token_hash, receipt.token);
    assert.notEqual(saved.session_hash, request.sessionID);
    assert.equal(saved.consumed_at, null);
    assert.equal(saved.widget, 'calendar');
    for (const change of [
      { actionId: '00000000-0000-4000-8000-000000000203' },
      { taskId: 'another-event' }, { idempotencyKey: 'another-key' },
      { args: { ...input.args, eventId: 'other-event' } },
      { guardArgs: { ...input.guardArgs, eventId: 'other-event' } },
    ]) await assert.rejects(effects.beginWithWidgetReceipt({ ...input, ...change }, auth),
      { code: 'widget-receipt-unavailable' });
    for (const changedOrigin of [
      { ...origin, conversationId: '00000000-0000-4000-8000-000000000206' },
      { ...origin, reviewHash: 'c'.repeat(64) }, { ...origin, turnRef: 'd'.repeat(64) },
    ]) await assert.rejects(effects.beginWithWidgetReceipt(input, { ...auth, origin: changedOrigin }),
      { code: 'widget-receipt-unavailable' });
    await assert.rejects(effects.beginWithWidgetReceipt(input,
      { ...auth, receipt: { ...receipt, token: 'A'.repeat(43) } }), { code: 'widget-receipt-unavailable' });
    await db.query("INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", ['other-session', session]);
    await assert.rejects(effects.beginWithWidgetReceipt(input,
      { ...auth, request: { ...request, sessionID: 'other-session' } }), { code: 'widget-receipt-unavailable' });
    assert.equal((await db.query('SELECT consumed_at FROM frost_widget_receipts WHERE id=$1', [receipt.id])).rows[0].consumed_at, null);

    assert.equal((await effects.beginWidgetAttempt(input, auth)).state, 'attempting');
    assert.ok((await db.query('SELECT consumed_at FROM frost_widget_receipts WHERE id=$1', [receipt.id])).rows[0].consumed_at);
    await assert.rejects(effects.beginWidgetAttempt(input, auth), { code: 'widget-receipt-unavailable' });
  } finally { await db.close(); }
}

async function checkWidgetCalendarHttpReceipt() {
  const express = require('express');
  const { createFrostWidgetReceipts } = require('../lib/frostWidgetReceipts');
  const { createFrostWidgetCalendarApprovalRouter } = require('../lib/frostWidgetCalendarApproval');
  const { requireAuth } = require('../lib/sessionGuard');
  const csrf = fixtureCsrf;
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/020_frost_widget_receipts.sql'), 'utf8'));
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean, role text DEFAULT 'admin', allowed_emails jsonb DEFAULT '[]');
    CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false),
      ('00000000-0000-4000-8000-000000000103','second',5,false);`);
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/006_instance_settings.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/021_microsoft_owner_identity.sql'), 'utf8'));
  await db.query("INSERT INTO instance_settings(scope,setting_key,value) VALUES ('system','settings',$1)",
    [JSON.stringify({ integrations: { msClientId: 'fixture-client', msAllowedEmail: 'microsoft@example.test' } })]);
  const principal = 'admin:00000000-0000-4000-8000-000000000101';
  const session = { authenticated: true, userId: principal, username: 'owner', credentialVersion: 3,
    createdAt: Date.now(), csrfToken: 'fixture-csrf' };
  for (const id of ['calendar-owner', 'another-owner-session']) {
    await db.query("INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", [id, session]);
  }
  let second = { ...webSession('00000000-0000-4000-8000-000000000103', 'second', 5), csrfToken: 'fixture-csrf' };
  await insertSession(db, 'second-session', second);
  const identity = { issuer: 'https://issuer.example.test', subject: 'fixture-subject' };
  const microsoft = { authenticated: true, username: 'microsoft@example.test',
    userId: require('../lib/widgetLayout').microsoftWidgetOwner({ iss: identity.issuer, sub: identity.subject }),
    microsoftIdentity: identity, microsoftOwnerGeneration: 1, createdAt: Date.now(), csrfToken: 'fixture-csrf' };
  await insertSession(db, 'microsoft-session', microsoft);
  const reasons = [];
  const query = (...args) => db.query(...args);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const receipts = createFrostWidgetReceipts({ getPool: () => pool });
  const conversationId = require('node:crypto').randomUUID();
  let revision = '"revision-one"', editable = true, readCount = 0, existingSummary = 'FROST TEST - delete me', sourceAvailable = true;
  let reviewDetail = 'original participant state';
  let reviewProvider = 'google';
  let dispatchEnabled = false;
  let historyAvailable = true, historyFails = false, ownerTurn = 'Are the lights on in my office?', previousTurn = null;
  let ownerTurnId = 'turn-one:user';
  const event = { summary: 'FROST TEST - delete me', description: '', location: '',
    start: { date: '2027-01-01' }, end: { date: '2027-01-02' } };
  const service = { async execute(input) {
    readCount++;
    const base = { source: 'athena-communication-calendar', provider: reviewProvider,
      accountId: input.accountId, operation: input.operation, complete: true };
    if (input.operation === 'calendars') return { ...base,
      calendars: [{ id: 'calendar-one', name: 'Haverkort - Family Calendar', canEdit: editable }] };
    throw new Error('review must never invoke a provider mutation: ' + input.operation);
  }, async reviewEvent(input) {
    readCount++;
    return { source: 'athena-communication-calendar', provider: reviewProvider,
      accountId: input.accountId, operation: 'event', complete: true,
      event: { id: 'event-one', revision, canEdit: editable, ...event, summary: existingSummary },
      reviewSource: sourceAvailable ? { format: reviewProvider === 'microsoft' ? 'microsoft-event-v1' : 'google-event-v1', mutationScope: 'event',
        event: { id: 'event-one', subject: existingSummary, etag: revision, type: 'singleInstance', recurrence: null,
          seriesMasterId: null, isOrganizer: true, hideAttendees: false, isOnlineMeeting: false,
          hasAttachments: false, locations: [], organizer: { emailAddress: { address: 'owner@example.invalid' } },
          attendees: [], reviewDetail }, series: null } : null };
  }, microsoftWritePlan: require('../lib/communicationCalendar').createCommunicationCalendarService({ accounts: {} }).microsoftWritePlan };
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    req.sessionID = req.get('x-microsoft') ? 'microsoft-session'
      : req.get('x-second') ? 'second-session' : req.get('x-session') || 'calendar-owner';
    req.session = req.get('x-microsoft') ? microsoft : req.get('x-second') ? second
      : req.get('x-unauthenticated') ? { ...session, authenticated: false }
      : req.get('x-not-owner') ? { ...session, userId: 'admin:00000000-0000-4000-8000-000000000102' }
        : req.get('x-not-admin') ? { ...session, username: 'nonadmin' } : session;
    next();
  });
  app.use('/approval', requireAuth, csrf, createFrostWidgetCalendarApprovalRouter({ service, receipts, enabled: () => true, dispatchEnabled: () => dispatchEnabled,
    onError: ({ reason }) => reasons.push(reason),
    readConversation: async (owner, id, options) => {
      assert.ok(['owner', 'second', 'microsoft@example.test'].includes(owner)); assert.deepEqual(options, { offset: 0 });
      if (historyFails) throw new Error('synthetic history failure');
      if (!historyAvailable || id !== conversationId) return null;
      return { id, messages: [
        ...(previousTurn ? [{ role: 'user', content: previousTurn }] : []),
        { role: 'user', id: ownerTurnId, content: ownerTurn }, { role: 'assistant', content: 'Hello, what is the weather?' },
      ] };
    } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/approval`;
    const post = (route, body, headers = {}) => fetch(base + route, { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': 'fixture-csrf', ...headers },
      body: JSON.stringify(body) });
    const input = { conversationId, operation: 'update', accountId: 'account-one', calendarId: 'calendar-one',
      eventId: 'event-one', revision, event: { ...event, description: 'Changed fixture' } };
    assert.equal((await post('/review', input, { 'x-unauthenticated': '1' })).status, 401);
    assert.equal((await post('/review', input, { 'x-csrf-token': 'invalid' })).status, 403);
    assert.equal((await post('/review', input, { 'x-not-admin': '1' })).status, 403);
    assert.equal((await post('/review', input, { 'x-not-owner': '1' })).status, 403);
    assert.equal(readCount, 0);
    assert.equal((await post('/context', { conversationId }, { 'x-unauthenticated': '1' })).status, 401);
    assert.equal((await post('/context', { conversationId }, { 'x-csrf-token': 'invalid' })).status, 403);
    assert.equal((await post('/context', { conversationId }, { 'x-not-owner': '1' })).status, 403);
    assert.equal((await post('/context', { conversationId, language: 'nl' })).status, 400);
    assert.equal((await post('/context', { conversationId: require('node:crypto').randomUUID() })).status, 409);
    assert.deepEqual(await (await post('/context', { conversationId })).json(),
      { conversationId, language: 'en', turnRef: argsHash({ id: ownerTurnId, content: ownerTurn }) });
    ownerTurnId = null;
    assert.equal((await (await post('/context', { conversationId })).json()).turnRef,
      argsHash({ widget: 'calendar', conversationId }));
    assert.equal((await post('/review', input)).status, 200);
    ownerTurnId = 'turn-one:user';
    const withoutConversation = { ...input };
    delete withoutConversation.conversationId;
    assert.equal((await post('/review', withoutConversation)).status, 400);
    assert.equal((await post('/review', { ...input, conversationId: require('node:crypto').randomUUID() })).status, 409);
    historyFails = true;
    assert.equal((await post('/review', input)).status, 503);
    historyFails = false;
    assert.equal((await post('/review', { ...input, language: 'en' })).status, 400);
    assert.equal((await post('/review', { ...input, actionId: 'client-selected' })).status, 400);
    assert.equal((await post('/review', { ...input, calendarId: 'other' })).status, 409);
    assert.equal((await post('/review', { ...input, eventId: 'other' })).status, 409);
    sourceAvailable = false;
    assert.equal((await post('/review', input)).status, 409);
    sourceAvailable = true;
    reviewProvider = 'microsoft'; dispatchEnabled = true;
    for (const candidate of [
      { conversationId, operation: 'create', accountId: input.accountId, calendarId: input.calendarId, event },
      input,
    ]) {
      const microsoft = await post('/review', candidate);
      assert.equal(microsoft.status, 200);
      const reviewed = await microsoft.json();
      assert.equal(reviewed.reviewSource.write.method, candidate.operation === 'create' ? 'POST' : 'PATCH');
      assert.equal(reviewed.origin.reviewHash, argsHash({ calendar: reviewed.calendar,
        existing: reviewed.existing, reviewSource: reviewed.reviewSource }));
      assert.equal((await post('/decision', { reviewId: reviewed.reviewId }, { 'x-session': 'another-owner-session' })).status, 403);
      assert.equal((await post('/decision', { reviewId: reviewed.reviewId })).status, 200);
      assert.equal((await post('/decision', { reviewId: reviewed.reviewId })).status, 409);
    }
    assert.equal((await post('/review', { ...input, operation: 'delete', event: undefined })).status, 409);
    reviewProvider = 'google';
    dispatchEnabled = true;
    const unsupportedExecution = await (await post('/review', input)).json();
    assert.equal(unsupportedExecution.receiptExecutionAvailable, false, 'Google is review-only');
    assert.equal((await post('/decision', { reviewId: unsupportedExecution.reviewId })).status, 409);
    reviewProvider = 'microsoft'; ownerTurn = '123'; previousTurn = null;
    const unknownExecution = await (await post('/review', input)).json();
    assert.equal(unknownExecution.receiptExecutionAvailable, true, 'unknown turn language uses the browser language');
    reviewProvider = 'google'; dispatchEnabled = false;
    ownerTurn = '123'; previousTurn = 'Is het licht aan in mijn kantoor?';
    const fallback = await (await post('/review', input)).json();
    assert.equal(fallback.language, 'nl');
    previousTurn = null;
    const unknown = await (await post('/review', input)).json();
    assert.equal(unknown.language, 'en');
    ownerTurn = 'Are the lights on in my office?';
    for (const candidate of [
      { conversationId, operation: 'create', accountId: input.accountId, calendarId: input.calendarId, event },
      { conversationId, operation: 'delete', accountId: input.accountId, calendarId: input.calendarId,
        eventId: input.eventId, revision: input.revision },
    ]) {
      const response = await post('/review', candidate);
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.action.tool, `calendar.${candidate.operation}`);
      assert.equal(result.action.args.eventId, candidate.eventId || null);
      assert.deepEqual(result.action.args.event, candidate.event || null);
      assert.equal((await post('/decision', { reviewId: result.reviewId })).status, 409);
    }
    reviewProvider = 'microsoft'; dispatchEnabled = true;
    const review = async () => {
      const response = await post('/review', input);
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.language, 'en');
      assert.deepEqual(result.origin, { widget: 'calendar', conversationId, language: 'en',
        turnRef: argsHash({ id: ownerTurnId, content: ownerTurn }),
        reviewHash: argsHash({ calendar: result.calendar, existing: result.existing, reviewSource: result.reviewSource }),
        execution: true });
      assert.equal(result.receiptExecutionAvailable, true);
      assert.equal(result.action.args.accountId, input.accountId);
      assert.equal(result.action.args.eventId, input.eventId);
      assert.equal(result.action.args.revision, input.revision);
      assert.deepEqual(result.action.args.event, input.event);
      assert.equal(result.existing.summary, event.summary);
      return result;
    };
    const stale = await review();
    assert.equal((await post('/decision', { reviewId: stale.reviewId }, { 'x-session': 'another-owner-session' })).status, 403);
    revision = '"revision-two"';
    assert.equal((await post('/decision', { reviewId: stale.reviewId })).status, 409);
    revision = input.revision;
    const revokedHistory = await review();
    historyAvailable = false;
    assert.equal((await post('/decision', { reviewId: revokedHistory.reviewId })).status, 409);
    historyAvailable = true;
    const changedReviewSource = await review();
    reviewDetail = 'changed participant state';
    assert.equal((await post('/decision', { reviewId: changedReviewSource.reviewId })).status, 409);
    reviewDetail = 'original participant state';
    const changed = await review();
    existingSummary = 'Changed independently';
    assert.equal((await post('/decision', { reviewId: changed.reviewId })).status, 409);
    existingSummary = event.summary;
    const unavailable = await review();
    editable = false;
    assert.equal((await post('/decision', { reviewId: unavailable.reviewId })).status, 409);
    editable = true;
    const valid = await review();
    assert.equal((await post('/decision', { reviewId: valid.reviewId, event })).status, 400);
    const decisions = await Promise.all([post('/decision', { reviewId: valid.reviewId }),
      post('/decision', { reviewId: valid.reviewId })]);
    assert.deepEqual(decisions.map(response => response.status).sort(), [200, 409]);
    const decision = await decisions.find(response => response.status === 200).json();
    assert.equal(decision.receiptExecutionAvailable, true);
    const effects = createFrostEffectsStore(() => pool);
    const auth = { request: { sessionID: 'calendar-owner', session, socket: { destroyed: false } },
      receipt: decision.receipt, origin: valid.origin };

    // A second active account reviews and approves; receipts never cross accounts.
    await db.query("UPDATE admin_users SET role='viewer' WHERE username='second'");
    const asSecond = { 'x-second': '1' };
    const secondReview = await (await post('/review',
      { ...input, event: { ...input.event, description: 'Second administrator' } }, asSecond)).json();
    assert.equal((await post('/decision', { reviewId: secondReview.reviewId })).status, 403);
    const secondResponse = await post('/decision', { reviewId: secondReview.reviewId }, asSecond);
    assert.equal(secondResponse.status, 200);
    const secondDecision = await secondResponse.json();
    assert.equal(secondDecision.receiptExecutionAvailable, true);
    const secondAuth = { request: { sessionID: 'second-session', session: second, socket: { destroyed: false } },
      receipt: secondDecision.receipt, origin: secondReview.origin };
    await assert.rejects(effects.beginWithWidgetReceipt(secondReview.action, { ...auth, receipt: secondDecision.receipt,
      origin: secondReview.origin }), { code: 'widget-receipt-unavailable' });
    assert.equal((await effects.beginWithWidgetReceipt(secondReview.action, secondAuth)).state, 'intended');

    const asMicrosoft = { 'x-microsoft': '1' };
    const microsoftResponse = await post('/review',
      { ...input, event: { ...input.event, description: 'Microsoft owner' } }, asMicrosoft);
    assert.equal(microsoftResponse.status, 200);
    const microsoftReview = await microsoftResponse.json();
    assert.equal((await post('/decision', { reviewId: microsoftReview.reviewId }, asSecond)).status, 403);
    const microsoftDecision = await (await post('/decision', { reviewId: microsoftReview.reviewId }, asMicrosoft)).json();
    const microsoftAuth = { request: { sessionID: 'microsoft-session', session: microsoft, socket: { destroyed: false } },
      receipt: microsoftDecision.receipt, origin: microsoftReview.origin };
    await assert.rejects(effects.beginWithWidgetReceipt(microsoftReview.action, { ...secondAuth,
      receipt: microsoftDecision.receipt, origin: microsoftReview.origin }), { code: 'widget-receipt-unavailable' });
    assert.equal((await effects.beginWithWidgetReceipt(microsoftReview.action, microsoftAuth)).state, 'intended');
    await assert.rejects(effects.beginWithWidgetReceipt(microsoftReview.action, microsoftAuth),
      { code: 'widget-receipt-unavailable' });

    for (const [reason, change, restore] of [
      ['credential-version', () => db.query("UPDATE admin_users SET credential_version=6 WHERE username='second'"),
        () => db.query("UPDATE admin_users SET credential_version=5 WHERE username='second'")],
      ['must-change-credentials', () => db.query("UPDATE admin_users SET must_change_credentials=true WHERE username='second'"),
        () => db.query("UPDATE admin_users SET must_change_credentials=false WHERE username='second'")],
      ['session-row-missing', () => db.query("DELETE FROM user_sessions WHERE sid='second-session'"),
        () => insertSession(db, 'second-session', second)],
      ['session-stale', () => { second = { ...second, createdAt: 1 }; }, () => {}],
    ]) {
      await change();
      reasons.length = 0;
      const response = await post('/context', { conversationId }, asSecond);
      if (reason === 'session-stale') assert.equal(response.status, 401);
      else {
        assert.equal(response.status, 403);
        assert.deepEqual(await response.json(), { code: 'widget-owner-required' });
        assert.deepEqual(reasons, [reason]);
      }
      await restore();
    }

    await assert.rejects(effects.beginWithWidgetReceipt({ ...valid.action,
      args: { ...valid.action.args, eventId: 'other' } }, auth), { code: 'widget-receipt-unavailable' });
    assert.equal((await effects.beginWithWidgetReceipt(valid.action, auth)).state, 'intended');
    await assert.rejects(effects.beginWithWidgetReceipt(valid.action, auth), { code: 'widget-receipt-unavailable' });
    assert.ok(readCount > 0);
  } finally { await new Promise(resolve => server.close(resolve)); await db.close(); }
}

async function checkWidgetCalendarDispatch() {
  const express = require('express');
  const { createFrostWidgetReceipts } = require('../lib/frostWidgetReceipts');
  const { createFrostWidgetCalendarApprovalRouter } = require('../lib/frostWidgetCalendarApproval');
  const { createCommunicationCalendarService } = require('../lib/communicationCalendar');
  const { requireAuth } = require('../lib/sessionGuard');
  const csrf = fixtureCsrf;
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/020_frost_widget_receipts.sql'), 'utf8'));
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean, role text DEFAULT 'admin', allowed_emails jsonb DEFAULT '[]');
    CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false);`);
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/006_instance_settings.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/021_microsoft_owner_identity.sql'), 'utf8'));
  await db.query("INSERT INTO instance_settings(scope,setting_key,value) VALUES ('system','settings',$1)",
    [JSON.stringify({ integrations: { msClientId: 'fixture-client', msAllowedEmail: 'microsoft@example.test' } })]);
  const identity = { issuer: 'https://issuer.example.test', subject: 'fixture-subject' };
  const session = { authenticated: true, username: 'microsoft@example.test',
    userId: require('../lib/widgetLayout').microsoftWidgetOwner({ iss: identity.issuer, sub: identity.subject }),
    microsoftIdentity: identity, microsoftOwnerGeneration: 1, createdAt: Date.now(), csrfToken: 'fixture-csrf' };
  for (const id of ['owner-session', 'other-session']) {
    await db.query("INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", [id, session]);
  }
  const query = (...args) => db.query(...args);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const receipts = createFrostWidgetReceipts({ getPool: () => pool });
  const store = createFrostEffectsStore(() => pool);
  const conversationId = require('node:crypto').randomUUID(), otherConversation = require('node:crypto').randomUUID();
  let dispatchEnabled = false, historyAvailable = true, ownerTurn = 'Are the lights on in my office?';
  let enabled = true, revokeAfterClaim = false, crashAfterClaim = false, failWrite = false, writes = 0;
  const effects = { ...store, async beginWidgetAttempt(...args) {
    const row = await store.beginWidgetAttempt(...args);
    if (revokeAfterClaim) enabled = false;
    if (crashAfterClaim) throw new Error('simulated interruption after commit');
    return row;
  } };
  const accounts = { list: async () => [{ id: 'personal', provider: 'microsoft', capabilities: ['calendar'] }],
    withAccount: async (_id, _capability, run) => run({ id: 'personal', provider: 'microsoft', accessToken: 'fixture' }) };
  const original = { summary: 'FROST TEST - delete me', description: '', location: '',
    start: { date: '2027-01-01' }, end: { date: '2027-01-02' } };
  const baseBody = createCommunicationCalendarService({ accounts }).microsoftWritePlan({
    operation: 'update', calendarId: 'calendar-one', eventId: 'event-one', revision: 'W/"revision-one"', event: original,
  }).body;
  let stored = { id: 'event-one', '@odata.etag': 'W/"revision-one"', isCancelled: false, changeKey: 'fixture-change',
    type: 'singleInstance', recurrence: null, seriesMasterId: null, isOrganizer: true, hideAttendees: false,
    isOnlineMeeting: false, hasAttachments: false, locations: [], attendees: [],
    originalStartTimeZone: 'UTC', originalEndTimeZone: 'UTC',
    organizer: { emailAddress: { address: 'owner@example.invalid' } }, ...baseBody };
  const service = createCommunicationCalendarService({ accounts, effects, fetchImpl: async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/v1.0/me/calendars') return new Response(JSON.stringify({
      value: [{ id: 'calendar-one', name: 'Haverkort - Family Calendar', canEdit: true }],
    }));
    if (init.method === 'GET') return new Response(JSON.stringify(stored));
    writes++;
    if (failWrite) throw new Error('synthetic provider disconnect');
    if (init.method === 'POST') {
      stored = { ...stored, ...JSON.parse(init.body), id: 'created-event', '@odata.etag': 'W/"revision-created"' };
      return new Response(JSON.stringify(stored));
    }
    assert.equal(init.method, 'PATCH');
    assert.equal(init.headers['If-Match'], 'W/"revision-one"');
    stored = { ...stored, ...JSON.parse(init.body), '@odata.etag': 'W/"revision-two"' };
    return new Response(JSON.stringify(stored));
  } });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    req.sessionID = req.get('x-session') || 'owner-session';
    req.session = req.get('x-unauthenticated') ? { ...session, authenticated: false } : session;
    next();
  });
  const readConversation = async (owner, id, options) => {
    assert.equal(owner, 'microsoft@example.test'); assert.deepEqual(options, { offset: 0 });
    if (!historyAvailable || ![conversationId, otherConversation].includes(id)) return null;
    return { id, messages: [{ role: 'user', id: 'fixture-turn:user', content: ownerTurn }] };
  };
  app.use('/approval', requireAuth, csrf, createFrostWidgetCalendarApprovalRouter({ service, receipts, enabled: () => enabled,
    dispatchEnabled: () => dispatchEnabled, readConversation }));
  app.use('/held', requireAuth, csrf, createFrostWidgetCalendarApprovalRouter({
    service, receipts, enabled: () => enabled, readConversation,
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/approval`;
    const post = (route, body, headers = {}) => fetch(base + route, { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': 'fixture-csrf', ...headers },
      body: JSON.stringify(body) });
    const input = { conversationId, operation: 'update', accountId: 'personal', calendarId: 'calendar-one',
      eventId: 'event-one', revision: 'W/"revision-one"', event: { ...original, description: 'Updated fixture' } };
    await service.execute({ operation: 'calendars', accountId: 'personal' });
    await service.reviewEvent({ operation: 'event', accountId: 'personal', calendarId: 'calendar-one', eventId: 'event-one' });
    async function prepare(action) {
      const reviewResponse = await post('/review', action);
      assert.equal(reviewResponse.status, 200);
      const review = await reviewResponse.json();
      assert.equal(review.receiptExecutionAvailable, dispatchEnabled);
      assert.equal(review.origin.execution, dispatchEnabled);
      const decisionResponse = await post('/decision', { reviewId: review.reviewId });
      assert.equal(decisionResponse.status, 200);
      const decision = await decisionResponse.json();
      assert.equal(decision.receiptExecutionAvailable, dispatchEnabled);
      return { ...action, actionId: review.action.actionId, receipt: decision.receipt, origin: review.origin };
    }
    const approvalOnly = await (await post('/review', input)).json();
    assert.equal(writes, 0);
    assert.equal(approvalOnly.receiptExecutionAvailable, false);
    assert.equal((await post('/decision', { reviewId: approvalOnly.reviewId })).status, 409);
    const beforeToggle = await (await post('/review', input)).json();
    dispatchEnabled = true;
    assert.equal((await post('/decision', { reviewId: beforeToggle.reviewId })).status, 409);
    const approved = await prepare(input);
    const held = await fetch(`http://127.0.0.1:${server.address().port}/held/dispatch`, { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': 'fixture-csrf' }, body: JSON.stringify(approved) });
    assert.equal(held.status, 503, 'production-default dispatch remains disabled');
    dispatchEnabled = false;
    assert.equal((await post('/dispatch', approved)).status, 503, 'dispatch defaults to disabled');
    dispatchEnabled = true;
    assert.equal((await post('/dispatch', approved, { 'x-unauthenticated': '1' })).status, 401);
    assert.equal((await post('/dispatch', approved, { 'x-csrf-token': 'invalid' })).status, 403);
    assert.equal((await post('/dispatch', approved, { 'x-session': 'other-session' })).status, 409);
    assert.equal((await post('/dispatch', { ...approved, receipt: { ...approved.receipt, token: 'A'.repeat(43) } })).status, 409);
    assert.equal((await post('/dispatch', { ...approved, origin: undefined })).status, 400);
    assert.equal((await post('/dispatch', { ...approved, event: { ...input.event, summary: 'Different fixture' } })).status, 409);
    assert.equal((await post('/dispatch', { ...approved, accountId: 'other-account' })).status, 409);
    assert.equal((await post('/dispatch', { ...approved, conversationId: otherConversation })).status, 400);
    assert.equal((await post('/dispatch', { ...approved, conversationId: otherConversation })).status, 400);
    for (const origin of [
      { ...approved.origin, turnRef: 'a'.repeat(64) },
      { ...approved.origin, language: 'nl' },
      { ...approved.origin, conversationId: otherConversation },
      { ...approved.origin, reviewHash: 'b'.repeat(64) },
    ]) assert.notEqual((await post('/dispatch', { ...approved, origin })).status, 200);
    stored.attendees = [{ emailAddress: { address: 'attendee@example.invalid' } }];
    assert.equal((await post('/dispatch', approved)).status, 409);
    stored.attendees = [];
    const expired = await prepare(input);
    await db.query("UPDATE frost_widget_receipts SET expires_at=clock_timestamp() - interval '1 second' WHERE id=$1", [expired.receipt.id]);
    assert.equal((await post('/dispatch', expired)).status, 409);
    const revokedSession = await prepare(input);
    await db.query('DELETE FROM user_sessions WHERE sid=$1', ['owner-session']);
    assert.equal((await post('/dispatch', revokedSession)).status, 403);
    await db.query("INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", ['owner-session', session]);
    assert.equal(writes, 0);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_effects')).rows[0].n, 0);
    const response = await post('/dispatch', approved);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).result.verified, true);
    assert.equal(writes, 1);
    const row = (await db.query(`SELECT f.state, r.consumed_at FROM frost_effects f
      JOIN frost_widget_receipts r ON r.effect_id=f.action_id WHERE f.action_id=$1`, [approved.actionId])).rows[0];
    assert.equal(row.state, 'succeeded'); assert.ok(row.consumed_at);
    assert.notEqual((await post('/dispatch', approved)).status, 200);
    assert.equal(writes, 1);

    const createInput = { conversationId, operation: 'create', accountId: 'personal', calendarId: 'calendar-one',
      event: { ...original, description: 'Created fixture' } };
    const created = await prepare(createInput);
    assert.equal((await post('/dispatch', created)).status, 200);
    assert.equal(writes, 2);
    assert.notEqual((await post('/dispatch', created)).status, 200);
    assert.equal(writes, 2);

    stored = { ...stored, id: 'event-one', '@odata.etag': 'W/"revision-one"', ...baseBody };
    const interrupted = await prepare({ ...input, event: { ...input.event, description: 'Interrupted fixture' } });
    crashAfterClaim = true;
    assert.equal((await post('/dispatch', interrupted)).status, 502);
    crashAfterClaim = false;
    assert.equal((await db.query('SELECT state FROM frost_effects WHERE action_id=$1', [interrupted.actionId])).rows[0].state, 'attempting');
    assert.notEqual((await post('/dispatch', interrupted)).status, 200);
    assert.equal(writes, 2);
    const interruptedKey = (await db.query('SELECT idempotency_key FROM frost_effects WHERE action_id=$1',
      [interrupted.actionId])).rows[0].idempotency_key;
    await store.settle(interruptedKey, 'failed');

    const uncertain = await prepare(input);
    failWrite = true;
    assert.equal((await post('/dispatch', uncertain)).status, 502);
    assert.equal((await db.query('SELECT state FROM frost_effects WHERE action_id=$1', [uncertain.actionId])).rows[0].state, 'unknown');
    assert.equal(writes, 3);
    assert.notEqual((await post('/dispatch', uncertain)).status, 200);
    assert.equal(writes, 3);
    const repeated = await prepare(input);
    assert.equal((await post('/dispatch', repeated)).status, 409,
      'a newly issued receipt cannot repeat an unresolved exact effect');
    assert.equal(writes, 3);

    const distinct = { ...input, event: { ...input.event, description: 'Separate fixture' } };
    const revoked = await prepare(distinct);
    assert.equal((await post('/dispatch', revoked)).status, 409, 'an unknown owner Calendar action blocks a distinct action');
    const uncertainKey = (await db.query('SELECT idempotency_key FROM frost_effects WHERE action_id=$1',
      [uncertain.actionId])).rows[0].idempotency_key;
    await store.settle(uncertainKey, 'failed', { expectedState: 'unknown' });
    failWrite = false; revokeAfterClaim = true;
    assert.equal((await post('/dispatch', revoked)).status, 503);
    assert.equal(writes, 3);
    assert.equal((await db.query('SELECT state FROM frost_effects WHERE action_id=$1', [revoked.actionId])).rows[0].state, 'unknown');
  } finally { await new Promise(resolve => server.close(resolve)); await db.close(); }
}

async function checkCalendarWidgetReview() {
  const express = require('express');
  const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
  const { createFrostWidgetReceipts } = require('../lib/frostWidgetReceipts');
  const { createFrostWidgetCalendarApprovalRouter } = require('../lib/frostWidgetCalendarApproval');
  const { createCommunicationCalendarService } = require('../lib/communicationCalendar');
  const { calendarEntityId } = require('../lib/frostCalendar');
  const { requireAuth } = require('../lib/sessionGuard');
  const { createAdministratorGuard } = require('../lib/platformUpdates');
  const csrf = fixtureCsrf;
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/020_frost_widget_receipts.sql'), 'utf8'));
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean, role text DEFAULT 'admin');
    CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false);`);
  const principal = 'admin:00000000-0000-4000-8000-000000000101';
  const session = { authenticated: true, userId: principal, username: 'owner', credentialVersion: 3,
    createdAt: Date.now(), csrfToken: 'fixture-csrf' };
  let ownerTurn = null, ownerTurnId = null, conversationGeneration = 1;
  await db.query("INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", ['widget-session', session]);
  await db.query("INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", ['other-widget-session', session]);
  const query = (...args) => db.query(...args);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const conversation = '00000000-0000-4000-8000-000000000102';
  const entity = calendarEntityId('calendar-one', 'microsoft', 'personal');
  const accounts = { list: async () => [{ id: 'personal', provider: 'microsoft', capabilities: ['calendar'] }],
    withAccount: async (_id, _capability, run) => run({ id: 'personal', provider: 'microsoft', accessToken: 'fixture' }) };
  let writes = 0, crossSessionStatus = null;
  let savedEvent = { id: 'event-one', '@odata.etag': 'W/"revision-one"', changeKey: 'change-one',
    type: 'singleInstance', isCancelled: false, isAllDay: false, recurrence: null, seriesMasterId: null,
    isOrganizer: true, hideAttendees: false, isOnlineMeeting: false, hasAttachments: false, locations: [],
    organizer: { emailAddress: { address: 'owner@example.invalid' } }, attendees: [], subject: 'Initial fixture',
    body: { contentType: 'text', content: '' }, location: { displayName: '' },
    start: { dateTime: '2027-01-01T10:00:00', timeZone: 'UTC' },
    end: { dateTime: '2027-01-01T11:00:00', timeZone: 'UTC' } };
  const approvalResponses = [];
  const service = createCommunicationCalendarService({ accounts,
    effects: createFrostEffectsStore(() => pool),
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).origin, 'https://graph.microsoft.com');
      if (new URL(url).pathname === '/v1.0/me/calendars') {
        return new Response(JSON.stringify({ value: [{ id: 'calendar-one', name: 'Haverkort - Family Calendar', canEdit: true }] }));
      }
      if (init.method === 'PATCH') {
        writes++;
        savedEvent = { ...savedEvent, ...JSON.parse(init.body) };
        return new Response(JSON.stringify(savedEvent));
      }
      if (new URL(url).pathname.endsWith('/event-one')) {
        return new Response(JSON.stringify(savedEvent));
      }
      throw new Error('Unexpected provider request in the synthetic Calendar fixture');
    },
  });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.sessionID = req.get('x-session') || 'widget-session'; req.session = session; next(); });
  app.use('/approval', requireAuth, csrf, createAdministratorGuard({
    getPool: () => pool,
  }), createFrostWidgetCalendarApprovalRouter({
    service, receipts: createFrostWidgetReceipts({ getPool: () => pool }),
    enabled: () => true, dispatchEnabled: () => true,
    readConversation: async (owner, id) => ({ id, messages: ownerTurn === null
      ? [] : [{ role: 'user', id: ownerTurnId, content: ownerTurn }] }),
  }));
  const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  try {
    const dom = fixtureDom(), win = dom.globals.window, doc = dom.document, listeners = {};
    doc.documentElement = doc.createElement('html'); doc.documentElement.lang = 'en';
    win.FrostCalendarConfig = require('../public/js/frost/calendarConfig');
    win.location = { origin: 'http://fixture.invalid' }; win.navigator = { language: 'en' };
    win.crypto = require('node:crypto').webcrypto;
    win.getComputedStyle = () => ({ getPropertyValue: () => '' });
    win.matchMedia = () => ({ matches: false });
    win.MutationObserver = class { observe() {} disconnect() {} };
    win.addEventListener = (name, listener) => { listeners[name] = listener; };
    const create = doc.createElement;
    doc.createElement = tag => {
      const element = create(tag);
      if (tag === 'iframe') element.contentWindow = { postMessage() {} };
      if (tag === 'dialog') {
        element.open = false;
        element.showModal = () => { element.open = true; };
        element.close = () => { element.open = false; element.fire('close'); };
      }
      return element;
    };
    const uiFetch = async (url, init) => {
      if (url === '/api/communication/accounts') return { ok: true, json: async () => ({ accounts: [] }) };
      if (url === '/api/frost/communication/calendar') {
        return { ok: true, json: async () => {
          const input = JSON.parse(init.body), result = await service.execute(input);
          if (input.operation === 'event') result.event.oneStepEligible = false;
          return result;
        } };
      }
      assert.ok(url.startsWith('/api/frost/calendar/approval/'));
      if (url.endsWith('/dispatch') && crossSessionStatus === null) {
        const other = await fetch(`http://127.0.0.1:${server.address().port}/approval/dispatch`,
          { ...init, headers: { ...init.headers, 'x-csrf-token': 'fixture-csrf', 'x-session': 'other-widget-session' } });
        crossSessionStatus = other.status;
        assert.equal(writes, 0, 'another session must not consume the receipt or invoke the provider');
      }
      const response = await fetch(`http://127.0.0.1:${server.address().port}/approval/` + url.split('/').at(-1),
        { ...init, headers: { ...init.headers, 'x-csrf-token': 'fixture-csrf' } });
      if (url.endsWith('/decision') || url.endsWith('/dispatch')) {
        approvalResponses.push({ route: url.split('/').at(-1), status: response.status, body: await response.clone().json(),
          request: JSON.parse(init.body) });
      }
      return response;
    };
    const { createCalendarWidget } = dom.load('calendarWidget.js', ['createCalendarWidget']);
    const widget = createCalendarWidget({ document: doc, window: win, fetch: uiFetch, conversation: () => conversation,
      conversationContext: () => ({ id: conversation, generation: conversationGeneration }), randomUUID: () => conversation });
    widget.configure({ accountIds: ['personal'], entities: [entity] });
    doc.body.append(widget.element); widget.start();
    const waitFor = async predicate => {
      for (let i = 0; i < 150; i++) { if (predicate()) return; await settle(); }
      assert.fail(`Widget fixture did not reach expected state: ${widget.element.textContent}; ${JSON.stringify(approvalResponses)}`);
    };
    await waitFor(() => widget.element.textContent.includes('Calendars loaded.'));
    const frame = widget.element.querySelector('iframe'), port = { postMessage() {}, close() {} };
    listeners.message({ source: frame.contentWindow, origin: 'null',
      data: { channel: 'frost-calendar', nonce: frame.src.split('#')[1] }, ports: [port] });
    const find = (root, text) => [...root.querySelectorAll('button')].find(button => button.textContent === text);
    async function openAndReview(summary, reviewLabel, approveLabel) {
      port.onmessage({ data: { type: 'selected', calendarId: entity, eventId: 'event-one' } });
      dom.button(widget.element, 'Edit selected event').fire('click');
      await waitFor(() => [...widget.element.querySelectorAll('dialog')].some(item => item.open));
      const dialog = [...widget.element.querySelectorAll('dialog')].find(item => item.open);
      const inputs = dialog.querySelectorAll('input');
      inputs[0].value = summary; inputs[2].value = '2027-01-01T10:00'; inputs[3].value = '2027-01-01T11:00';
      find(dialog, reviewLabel).fire('click');
      await waitFor(() => Boolean(find(dialog, approveLabel)));
      return dialog;
    }
    const dialog = await openAndReview('Ordinary appointment',
      'Review Microsoft change', 'Confirm and apply change');
    const form = dialog.querySelector('form'), save = find(dialog, 'Save event');
    assert.equal(save.disabled, false);
    dialog.querySelectorAll('input')[0].value = 'Edited appointment';
    form.fire('input');
    assert.equal(save.disabled, true);
    form.fire('submit');
    await settle();
    assert.equal(approvalResponses.length, 0, 'a changed review cannot issue a receipt');
    find(dialog, 'Review Microsoft change').fire('click');
    await waitFor(() => !save.disabled);
    form.fire('submit');
    await waitFor(() => dialog.textContent.includes('The calendar change was confirmed.'));
    assert.equal(crossSessionStatus, 409);
    assert.deepEqual(approvalResponses.map(row => [row.route, row.status]), [['decision', 200], ['dispatch', 200]]);
    const dispatch = approvalResponses.find(row => row.route === 'dispatch').request;
    const replay = headers => fetch(`http://127.0.0.1:${server.address().port}/approval/dispatch`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': 'fixture-csrf', ...headers },
      body: JSON.stringify(dispatch),
    });
    assert.notEqual((await replay({ 'x-session': 'other-widget-session' })).status, 200);
    assert.notEqual((await replay({})).status, 200);
    assert.equal(writes, 1, 'a receipt cannot be replayed or used by another session');
    dialog.close();
    ownerTurn = 'Maak een afspraak aan'; ownerTurnId = 'turn-two'; conversationGeneration++;
    const dutchDialog = await openAndReview('Gewone afspraak',
      'Microsoft-wijziging bekijken', 'Wijziging bevestigen en uitvoeren');
    find(dutchDialog, 'Wijziging bevestigen en uitvoeren').fire('click');
    await waitFor(() => dutchDialog.textContent.includes('De agendawijziging is bevestigd.'));
    assert.equal(writes, 2);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM frost_effects WHERE tool='calendar.update' AND state='succeeded'")).rows[0].n, 2);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_widget_receipts WHERE consumed_at IS NOT NULL')).rows[0].n, 2);
    widget.stop();
  } finally { await new Promise(resolve => server.close(resolve)); await db.close(); }
}

async function checkApprovalReceiptView() {
  const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
  const { document, globals, load } = fixtureDom();
  globals.window.snfxCsrfToken = () => 'test-csrf';
  const host = document.createElement('main');
  document.body.append(host);
  const { createApprovalReceiptView } = load('approvalReceiptView.js', ['createApprovalReceiptView']);
  let scope = 'a'.repeat(64), outcome = 'uncertain', intent = {
    id: '00000000-0000-4000-8000-000000000101', briefHash: 'b'.repeat(64),
    tool: 'messaging.send', action: { message: '<img src=x> \u202e', recipient: 'fixture' },
    origin: { conversationId: 'original', child: { runId: 'run' } },
    owner: { id: 'owner-id', username: 'owner', credentialVersion: 3 },
    expiresAt: new Date(Date.now() + 60000).toISOString(), canApprove: false,
  };
  const requests = [];
  const fetcher = async (url, init) => {
    requests.push({ url, ...init });
    if (init.method === 'POST') {
      if (outcome === 'uncertain') throw new Error('response lost');
      return new Response(JSON.stringify({ id: intent.id, decision: 'approve' }));
    }
    return new Response(JSON.stringify({ intents: [intent] }));
  };
  const view = createApprovalReceiptView(host, { accountScope: () => scope, fetch: fetcher });
  const button = name => host.querySelectorAll('button').find(item => item.textContent === name);
  await view.refresh();
  assert.equal(button('Approve').disabled, true, 'An unverified origin must not offer approval');
  assert.match(host.textContent, /Approval unavailable/);
  assert.match(host.textContent, /<img src=x> \\u202e/);
  assert.equal(host.querySelector('img'), null);
  assert.match(host.textContent, /"conversationId": "original"/);
  assert.match(host.textContent, /"credentialVersion": 3/);
  assert.match(host.textContent, new RegExp(intent.briefHash));
  button('Approve').fire('click');
  assert.equal(requests.filter(item => item.method === 'POST').length, 0);

  intent = { ...intent, canApprove: true };
  await view.refresh();
  button('Approve').fire('click');
  button('Approve').fire('click');
  await settle();
  const posts = requests.filter(item => item.method === 'POST');
  assert.equal(posts.length, 1, 'A pending decision is never sent twice');
  assert.deepEqual(JSON.parse(posts[0].body), { briefHash: intent.briefHash, decision: 'approve' });
  assert.equal(posts[0].headers['X-CSRF-Token'], 'test-csrf');
  assert.match(host.textContent, /Decision not confirmed/);
  const before = requests.length;
  await view.refresh();
  assert.equal(requests.length, before, 'Uncertain decisions cannot be automatically refreshed or resent');
  outcome = 'confirmed';
  button('Refresh approvals').fire('click');
  await settle();
  button('Approve').fire('click');
  await settle();
  assert.match(host.textContent, /Decision recorded.*does not confirm/);
  assert.equal(requests.filter(item => item.method === 'POST').length, 2);

  intent = { ...intent, expiresAt: new Date(Date.now() - 1000).toISOString() };
  await view.refresh();
  button('Approve').fire('click');
  await settle();
  assert.match(host.textContent, /expired/);
  assert.equal(requests.filter(item => item.method === 'POST').length, 2);
  scope = 'c'.repeat(64);
  view.clear();
  assert.equal(host.hidden, true);
  assert.doesNotMatch(host.textContent, /fixture/);

  let release;
  const delayedHost = document.createElement('main');
  document.body.append(delayedHost);
  const delayed = createApprovalReceiptView(delayedHost, { accountScope: () => scope,
    fetch: () => new Promise(resolve => { release = resolve; }) });
  const pending = delayed.refresh();
  scope = 'd'.repeat(64);
  delayed.clear();
  release(new Response(JSON.stringify({ intents: [{ ...intent, canApprove: true }] })));
  await pending;
  assert.equal(delayedHost.hidden, true, 'An old account response cannot restore approval details');
  assert.doesNotMatch(delayedHost.textContent, /fixture/);

  intent = { ...intent, expiresAt: new Date(Date.now() + 60000).toISOString() };
  await view.refresh();
  let releaseCsrf;
  globals.window.snfxRefreshCsrfToken = () => new Promise(resolve => { releaseCsrf = resolve; });
  button('Approve').fire('click');
  scope = 'e'.repeat(64);
  view.clear();
  releaseCsrf('test-csrf');
  await settle();
  assert.equal(requests.filter(item => item.method === 'POST').length, 2,
    'An account transition during CSRF refresh must not send a decision');
  assert.equal(host.hidden, true);
}

async function checkApprovalReceiptPostgresRace() {
  if (process.env.KEEPER_TEST_ALLOW_DISPOSABLE !== 'yes' || !process.env.KEEPER_TEST_DATABASE_URL) {
    if (process.argv.includes('--require-receipt-postgres')) {
      throw new Error('Disposable PostgreSQL opt-in and URL are required for the receipt race');
    }
    console.log('SKIP receipt race: disposable multi-connection PostgreSQL not configured');
    return;
  }
  const { randomUUID } = require('node:crypto');
  const { Pool } = require('pg');
  const { createFrostApprovalReceipts } = require('../lib/frostApprovalReceipts');
  const pool = new Pool({ connectionString: process.env.KEEPER_TEST_DATABASE_URL, max: 4, connectionTimeoutMillis: 5000 });
  const schema = 'receipt_test_' + randomUUID().replace(/-/g, '');
  let created = false, racing = false, waiting = 0, releaseBarrier;
  const barrier = new Promise(resolve => { releaseBarrier = resolve; });
  const participants = new Set();
  const scoped = {
    async connect() {
      const client = await pool.connect();
      try {
        await client.query(`SET search_path TO "${schema}"`);
        const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        return {
          release: () => client.release(),
          async query(sql, params) {
            if (racing && sql.includes('FOR UPDATE OF i, r')) {
              participants.add(pid);
              if (++waiting === 2) releaseBarrier();
              let timer;
              try {
                await Promise.race([barrier, new Promise((_, reject) => {
                  timer = setTimeout(() => reject(new Error('Receipt race did not reach both connections')), 5000);
                })]);
              } finally { clearTimeout(timer); }
            }
            return client.query(sql, params);
          },
        };
      } catch (error) { client.release(); throw error; }
    },
    async query(sql, params) {
      const client = await this.connect();
      try { return await client.query(sql, params); } finally { client.release(); }
    },
  };
  try {
    const database = (await pool.query('SELECT current_database() AS name')).rows[0].name;
    assert.match(database, /^keeper_test_[a-z0-9_]+$/i, 'Refusing a non-disposable database');
    await pool.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    const setup = await scoped.connect();
    try {
      await setup.query(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
      await setup.query(fs.readFileSync(path.join(__dirname, '../migrate/019_frost_approval_receipts.sql'), 'utf8'));
      await setup.query(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean, role text DEFAULT 'admin');
        CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
        CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
        INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false)`);
    } finally { setup.release(); }
    const session = { ...webSession('00000000-0000-4000-8000-000000000101', 'owner', 3), id: 'race-session' };
    await insertSession(scoped, session.id, session);
    const generation = (agentId, runId) => ({ agentId, sessionKey: `agent:${agentId}:fixture`,
      sessionId: `${agentId}-session`, lifecycleRevision: `${agentId}-generation`, runId });
    const origin = { conversationId: 'conversation', root: generation('frost', 'root-run'),
      child: generation('nexus', 'child-run'), toolCallId: 'tool-call' };
    const action = { channel: 'signal', recipient: '+15555550123', message: 'synthetic message' };
    const store = createFrostApprovalReceipts({ getPool: () => scoped,
      verifyOrigin: async () => true, verifySessionGeneration: async () => true });
    const intent = await store.stage({ session, tool: 'messaging.send', action, origin });
    await store.decide(session, { id: intent.id, briefHash: intent.brief_hash, decision: 'approve' });
    racing = true;
    const claims = await Promise.allSettled(Array.from({ length: 2 },
      () => store.claim({ session, id: intent.id, tool: 'messaging.send', action, origin })));
    racing = false;
    assert.equal(participants.size, 2, 'The race must use two distinct PostgreSQL connections');
    assert.equal(claims.filter(result => result.status === 'fulfilled').length, 1);
    const failure = claims.find(result => result.status === 'rejected');
    assert.equal(failure?.reason?.code, 'approval-receipt-unavailable');
    const check = await scoped.connect();
    try {
      const result = await check.query(`SELECT i.state, r.consumed_at, f.state AS effect_state,
        (SELECT count(*)::int FROM frost_effects) AS effect_count
        FROM frost_approval_intents i JOIN frost_approval_receipts r ON r.intent_id=i.id
        JOIN frost_effects f ON f.action_id=r.effect_id WHERE i.id=$1`, [intent.id]);
      assert.equal(result.rows.length, 1);
      assert.equal(result.rows[0].state, 'consumed');
      assert.ok(result.rows[0].consumed_at);
      assert.equal(result.rows[0].effect_state, 'attempting');
      assert.equal(result.rows[0].effect_count, 1);
    } finally { check.release(); }
    console.log('Receipt race: two PostgreSQL connections, one effect and one consumed receipt');
  } finally {
    if (created) await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
    await pool.end();
  }
}

async function main() {
  await checkWidgetReceipts();
  await checkWidgetCalendarHttpReceipt();
  await checkWidgetCalendarDispatch();
  await checkCalendarWidgetReview();
  await checkLegacyUpgrade();
  await checkApprovalReceipts();
  await checkApprovalReceiptView();
  await checkApprovalReceiptPostgresRace();
  const todoRow = { action_id: '00000000-0000-4000-8000-000000000121', idempotency_key: 'todo-action',
    task_id: 'todo-native:list-one:task-one', tool: 'microsoft.todo.native' };
  const todoEvidence = { source: 'microsoft-todo', actionId: todoRow.action_id,
    idempotencyKey: todoRow.idempotency_key, taskId: todoRow.task_id, externalRef: 'task-one',
    state: 'succeeded', confirmed: true };
  let gatewayStops = 0;
  const reconcileTodo = createFrostTodoReconciler(async () => ({
    methods: ['snfx.todo.effectEvidence'],
    async request(method, input) {
      assert.equal(method, 'snfx.todo.effectEvidence');
      assert.deepEqual(input, { actionId: todoRow.action_id, idempotencyKey: todoRow.idempotency_key });
      return todoEvidence;
    },
    async stop() { gatewayStops++; },
  }));
  assert.deepEqual(await reconcileTodo(todoRow), todoEvidence);
  assert.equal(gatewayStops, 1);
  assert.equal(await reconcileTodo({ ...todoRow, task_id: 'wrong-task' }), null,
    'Provider evidence cannot settle an effect for a different task');
  await checkOwnerReview();
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '015_frost_effects.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '017_frost_effect_approval_receipts.sql'), 'utf8'));
  const query = (...args) => db.query(...args);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const store = createFrostEffectsStore(() => pool);

  const args = { to: '+15550001111', body: 'short test brief' };
  const key = effectKey({ taskId: 'task-1', step: 'twilio.call', args });
  await store.begin({
    actionId: '00000000-0000-4000-8000-000000000001',
    idempotencyKey: key,
    taskId: 'task-1',
    tool: 'twilio.call',
    args,
  });
  const attempting = await store.attempting(key);
  assert.equal(attempting.state, 'attempting');

  const secondProcess = createFrostEffectsStore(() => pool);
  assert.equal((await secondProcess.get(key)).state, 'attempting');
  await assert.rejects(secondProcess.attempting(key), { code: 'frost-effect-in-progress' });
  assert.equal((await secondProcess.reconcile(key, async () => null)).state, 'attempting');
  assert.equal((await secondProcess.reconcile(key, async () => ({ confirmed: false }))).state, 'attempting');
  assert.equal((await store.get(key)).state, 'attempting', 'Another process must not recover a live attempt without evidence');
  const messageArgs = {};
  const messageReceipt = callId => ({
    version: 1, receiptId: '00000000-0000-4000-8000-000000000111',
    source: 'openclaw.plugin-approval', decision: 'allow-once',
    approvedAt: '2026-12-23T12:00:00.000Z', actionHash: argsHash(messageArgs),
    binding: { agentId: 'main', sessionKey: 'agent:main:personal',
      sessionId: '00000000-0000-4000-8000-000000000112',
      runId: '00000000-0000-4000-8000-000000000115', toolCallId: callId },
  });
  const invocation = { actionId: '00000000-0000-4000-8000-000000000008',
    idempotencyKey: 'invocation-key', taskId: '00000000-0000-4000-8000-000000000115', toolCallId: 'call-1', tool: 'messaging.send',
    args: messageArgs, approvalReceipt: messageReceipt('call-1') };
  const approvedMessage = await store.begin(invocation);
  assert.equal(approvedMessage.approval_receipt.receiptId, invocation.approvalReceipt.receiptId);
  assert.equal((await db.query("SELECT receipt->>'decision' AS decision FROM frost_effect_approval_receipts WHERE action_id=$1",
    [invocation.actionId])).rows[0].decision, 'allow-once');
  await assert.rejects(store.begin({ ...invocation, approvalReceipt: undefined, idempotencyKey: 'no-receipt' }),
    { code: 'frost-effect-approval-required' });
  await assert.rejects(store.begin({ ...invocation, toolCallId: undefined, approvalReceipt: undefined,
    idempotencyKey: 'missing-tool-call' }), { code: 'frost-effect-approval-required' });
  await assert.rejects(store.begin({ ...invocation, idempotencyKey: 'wrong-args',
    args: { changed: true } }), { code: 'frost-effect-approval-required' });
  await assert.rejects(store.begin({ ...invocation, actionId: '00000000-0000-4000-8000-000000000009',
    idempotencyKey: 'different-key' }), { code: 'frost-effect-conflict' });
  const distinct = { ...invocation, actionId: '00000000-0000-4000-8000-000000000010',
    idempotencyKey: 'other-invocation-key', toolCallId: 'call-2', approvalReceipt: {
      ...messageReceipt('call-2'), receiptId: '00000000-0000-4000-8000-000000000113',
    } };
  assert.equal((await store.begin(distinct)).tool_call_id, 'call-2',
    'Different tool calls in the same turn remain distinct actions');
  await assert.rejects(store.begin({ ...distinct, actionId: '00000000-0000-4000-8000-000000000114',
    idempotencyKey: 'replayed-approval', toolCallId: 'call-3',
    approvalReceipt: { ...distinct.approvalReceipt, binding: { ...distinct.approvalReceipt.binding, toolCallId: 'call-3' } } }),
  { code: 'frost-effect-approval-reused' });
  await assert.rejects(store.begin({ ...invocation, taskId: null }), /valid turn and tool call/);
  await store.settle(key, 'unknown');
  await assert.rejects(store.attempting(key), { code: 'frost-effect-unknown' });

  assert.equal((await store.reconcile(key, async () => null)).state, 'unknown');
  await assert.rejects(store.reconcile(key, async () => ({ confirmed: true, state: 'pending' })),
    /invalid terminal evidence/);
  await store.reconcile(key, async () => ({
    confirmed: true, state: 'succeeded', externalRef: 'CA0123456789abcdef0123456789abcdef',
  }));
  const reconciled = await store.get(key);
  assert.equal(reconciled.state, 'succeeded');
  assert.equal(reconciled.external_ref, 'CA0123456789abcdef0123456789abcdef');
  await assert.rejects(store.attempting(key), { code: 'frost-effect-already-attempted' });
  await assert.rejects(store.settle(key, 'failed'), { code: 'frost-effect-conflict' });

  const secondArgs = { to: '+15550002222', body: 'second action' };
  const secondKey = effectKey({ taskId: 'task-1', step: 'twilio.call', args: secondArgs });
  await store.begin({
    actionId: '00000000-0000-4000-8000-000000000002',
    idempotencyKey: secondKey,
    taskId: 'task-1',
    tool: 'twilio.call',
    args: secondArgs,
  });
  await store.attempting(secondKey);
  await store.settle(secondKey, 'succeeded', { externalRef: 'CA22222222222222222222222222222222' });

  const duplicate = await store.begin({
    actionId: '00000000-0000-4000-8000-000000000002',
    idempotencyKey: secondKey,
    taskId: 'task-1',
    tool: 'twilio.call',
    args: secondArgs,
  });
  assert.equal(duplicate.action_id, '00000000-0000-4000-8000-000000000002');
  await assert.rejects(store.begin({ actionId: '00000000-0000-4000-8000-000000000003',
    idempotencyKey: secondKey, taskId: 'task-1', tool: 'twilio.call', args: secondArgs }),
  { code: 'frost-effect-conflict' });
  await assert.rejects(store.attempting(secondKey), { code: 'frost-effect-already-attempted' });
  await assert.rejects(store.begin({ idempotencyKey: secondKey, tool: 'different', args: secondArgs }),
    { code: 'frost-effect-conflict' });
  const thirdKey = effectKey({ taskId: 'task-2', step: 'send', args: {} });
  await store.begin({ idempotencyKey: thirdKey, taskId: 'task-2', tool: 'send', args: {} });
  const concurrent = await Promise.allSettled([store.attempting(thirdKey), secondProcess.attempting(thirdKey)]);
  assert.equal(concurrent.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(concurrent.filter(result => result.status === 'rejected').length, 1);
  const restartedStore = createFrostEffectsStore(() => pool);
  await assert.rejects(restartedStore.attempting(thirdKey), { code: 'frost-effect-in-progress' },
    'An interrupted claim cannot be dispatched again by a new store instance');
  await restartedStore.settle(thirdKey, 'unknown');
  await assert.rejects(secondProcess.attempting(thirdKey), { code: 'frost-effect-unknown' });
  await assert.rejects(store.settle(thirdKey, 'succeeded'), { code: 'frost-effect-conflict' });
  await assert.rejects(store.attempting(thirdKey), { code: 'frost-effect-unknown' });
  assert.equal((await store.get(thirdKey)).state, 'unknown');
  const pendingArgs = { accountId: 'account', body: 'identical' };
  const intent = id => ({ actionId: id, taskId: 'owner', tool: 'mail.send', args: pendingArgs,
    guardArgs: pendingArgs, idempotencyKey: effectKey({ taskId: id, step: 'send', args: pendingArgs }) });
  const first = intent('00000000-0000-4000-8000-000000000004');
  const later = intent('00000000-0000-4000-8000-000000000005');
  const claims = await Promise.allSettled([store.begin(first), secondProcess.begin(later)]);
  assert.equal(claims.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(claims.filter(item => item.status === 'rejected' && item.reason.code === 'frost-effect-unresolved').length, 1);
  const winner = claims[0].status === 'fulfilled' ? first : later;
  const loser = winner === first ? later : first;
  await store.begin(winner);
  await assert.rejects(store.begin({ ...winner, idempotencyKey: 'changed-key', args: { body: 'changed' },
    guardArgs: { body: 'changed' } }), { code: 'frost-effect-conflict' });
  await store.attempting(winner.idempotencyKey);
  await store.settle(winner.idempotencyKey, 'unknown');
  await assert.rejects(store.begin(loser), { code: 'frost-effect-unresolved' });
  await store.reconcile(winner.idempotencyKey, async () => ({ confirmed: true, state: 'succeeded', externalRef: 'confirmed' }));
  assert.equal((await store.begin(loser)).action_id, loser.actionId, 'Distinct identical actions can follow a confirmed outcome');
  console.log('Frost effects ledger: ok');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
