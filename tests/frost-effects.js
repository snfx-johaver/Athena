'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { effectKey, argsHash, createFrostEffectsStore } = require('../lib/frostEffects');
const { createFrostApprovalReceipts } = require('../lib/frostApprovalReceipts');
const { createFrostTodoReconciler } = require('../lib/frostEffectsHttp');

async function applyAuditMigration(db) {
  await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '021_frost_effect_audit.sql'), 'utf8'));
}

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
    await applyAuditMigration(db);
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

async function checkOwnerReview() {
  const express = require('express');
  const { createFrostEffectsAdminRouter } = require('../lib/frostEffectsAdmin');
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '015_frost_effects.sql'), 'utf8'));
  await applyAuditMigration(db);
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false);`);
  const pool = { query: (...args) => db.query(...args),
    connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  const store = createFrostEffectsStore(() => pool);
  const id = '00000000-0000-4000-8000-000000000102';
  await store.begin({ actionId: id, idempotencyKey: 'owner-review', taskId: 'turn', tool: 'twilio.call',
    audit: { workerAgentId: 'nexus', maskedRecipient: '+*******1111', channel: 'voice' } });
  await db.query("UPDATE frost_effects SET state='unknown',attempt_count=1 WHERE idempotency_key='owner-review'");
  let actor = { userId: 'admin:00000000-0000-4000-8000-000000000101', username: 'owner', credentialVersion: 3 };
  let owner = actor.userId;
  const app = express(); app.use(express.json());
  app.use('/admin', (req, _res, next) => { req.session = actor; next(); },
    createFrostEffectsAdminRouter({ getPool: () => pool, ownerPrincipal: () => owner }));
  const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const url = `http://127.0.0.1:${server.address().port}/admin`;
  const post = input => fetch(`${url}/${id}/resolve`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  try {
    actor = { ...actor, userId: 'admin:00000000-0000-4000-8000-000000000999' };
    assert.equal((await fetch(url)).status, 403);
    actor = { ...actor, userId: owner, credentialVersion: 2 };
    assert.equal((await fetch(url)).status, 403, 'A stale owner session cannot review');
    actor.credentialVersion = 3;
    owner = '';
    assert.equal((await fetch(url)).status, 503, 'Missing owner binding fails closed');
    owner = actor.userId;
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
    await assert.rejects(store.attempting('owner-review'), { code: 'frost-effect-owner-receipt-required' });
    const audit = (await db.query('SELECT action,details FROM audit_log')).rows[0];
    assert.equal(audit.action, 'frost.effect.resolve');
    assert.equal(audit.details.note, 'Checked provider status');
    const resolution = (await db.query('SELECT previous_state,decision,note FROM frost_effect_resolutions')).rows[0];
    assert.deepEqual(resolution, { previous_state: 'unknown', decision: 'failed', note: 'Checked provider status' });
    assert.equal((await (await fetch(url)).json()).effects.length, 0);
    await store.begin({ actionId: '00000000-0000-4000-8000-000000000103',
      idempotencyKey: 'review-intended', taskId: 'turn-2', tool: 'twilio.call',
      audit: { workerAgentId: 'nexus', maskedRecipient: '+*******1111', channel: 'voice' } });
    const intended = (await (await fetch(url)).json()).effects[0];
    const done = await fetch(`${url}/${intended.action_id}/resolve`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: intended.state,
        version: intended.version, decision: 'succeeded', note: 'Verified completion separately',
        confirmation: 'I VERIFIED THIS EFFECT IS NOT RUNNING' }) });
    assert.equal(done.status, 200);
    await assert.rejects(store.attempting('review-intended'), { code: 'frost-effect-owner-receipt-required' });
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
  const { createFrostApprovalReceipts, createFrostApprovalRouter, denyUnboundToolApprovals } = require('../lib/frostApprovalReceipts');
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
  await applyAuditMigration(db);
  const migration = fs.readFileSync(path.join(__dirname, '../migrate/019_frost_approval_receipts.sql'), 'utf8');
  await db.exec(migration);
  await db.exec(migration);
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false),
      ('00000000-0000-4000-8000-000000000102','other',3,false);`);
  const pool = { connect: async () => ({ query: (...args) => db.query(...args), release() {} }) };
  const session = { userId: 'admin:00000000-0000-4000-8000-000000000101', username: 'owner', credentialVersion: 3 };
  const generation = (agentId, runId) => ({ agentId, sessionKey: `agent:${agentId}:fixture`,
    sessionId: `${agentId}-session`, lifecycleRevision: `${agentId}-generation`, runId });
  const widgetRoot = { agentId: 'frost', sessionKey: 'agent:frost:widget-fixture',
    sessionId: 'frost-widget-session', lifecycleRevision: 'frost-widget-generation' };
  const origin = { kind: 'owner-turn', conversationId: 'conversation',
    root: generation('frost', 'root-run'), toolCallId: 'tool-call' };
  let validOrigin = true, expireReceiptOnVerify = null;
  const current = structuredClone(origin);
  const options = { getPool: () => pool, ownerPrincipal: () => session.userId, verifyOrigin: async () => {
    if (expireReceiptOnVerify) {
      await db.query(`UPDATE frost_approval_receipts SET approved_at=clock_timestamp() - interval '121 seconds'
        WHERE intent_id=$1`, [expireReceiptOnVerify]);
    }
    return validOrigin;
  },
    verifySessionGeneration: async ({ role, generation: candidate, origin: candidateOrigin }) =>
      require('node:util').isDeepStrictEqual(candidate,
        candidateOrigin?.kind === 'calls-widget' ? widgetRoot : current.root) && role === 'root' };
  const store = createFrostApprovalReceipts(options);
  const disabled = createFrostApprovalReceipts({ ...options, verifyOrigin: undefined });
  const noGeneration = createFrostApprovalReceipts({ ...options, verifySessionGeneration: undefined });
  const action = { channel: 'signal', recipient: '+15555550123', message: 'synthetic message' };
  let actor = session;
  const app = express(); app.use(express.json());
  app.use('/approval', (req, _res, next) => { req.session = actor; next(); }, createFrostApprovalRouter({ store }));
  let blockedOperations = 0;
  app.use('/unbound-tool', denyUnboundToolApprovals, (_req, res) => { blockedOperations++; res.sendStatus(200); });
  const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const url = `http://127.0.0.1:${server.address().port}/approval`;
  const decision = (id, body) => fetch(`${url}/${id}/decision`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    for (const operation of ['stage', 'status', 'claim']) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/unbound-tool`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operation }) });
      assert.equal(response.status, 503);
      assert.equal((await response.json()).code, 'approval-ingress-unverified');
    }
    assert.equal(blockedOperations, 0, 'Unbound tool operations cannot reach the receipt store');
    await assert.rejects(disabled.stage({ session, tool: 'messaging.send', action, origin }), { code: 'approval-origin-unverified' });
    await assert.rejects(store.stage({ session, tool: 'messaging.send', action,
      origin: { conversationId: 'conversation', root: origin.root,
        child: generation('nexus', 'child-run'), toolCallId: 'tool-call' } }), { code: 'invalid-approval-origin' });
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
    actor = { userId: 'admin:00000000-0000-4000-8000-000000000102', username: 'other', credentialVersion: 3 };
    assert.equal((await decision(staged.id, { briefHash: staged.brief_hash, decision: 'approve' })).status, 403,
      'A different authenticated resolver cannot approve the owner intent');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_approval_receipts')).rows[0].n, 0);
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
    await assert.rejects(store.claim({ session, id: staged.id, tool: 'messaging.send',
      action: { ...action, message: 'changed' }, origin }), { code: 'approval-receipt-unavailable' });
    await assert.rejects(store.claim({ session, id: staged.id, tool: 'messaging.send', action,
      origin: { ...origin, root: { ...origin.root, runId: 'different' } } }), { code: 'approval-receipt-unavailable' });
    current.root.lifecycleRevision = 'rebound-root';
    await assert.rejects(store.claim({ session, id: staged.id, tool: 'messaging.send', action, origin }),
      { code: 'approval-session-generation-unverified' });
    assert.equal((await db.query('SELECT consumed_at FROM frost_approval_receipts WHERE intent_id=$1', [staged.id])).rows[0].consumed_at, null);
    current.root.lifecycleRevision = origin.root.lifecycleRevision;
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
    const expired = await store.stage({ session, tool: 'messaging.send', action, origin });
    await db.query("UPDATE frost_approval_intents SET expires_at=clock_timestamp() - interval '1 second' WHERE id=$1", [expired.id]);
    assert.equal((await decision(expired.id, { briefHash: expired.brief_hash, decision: 'approve' })).status, 409);
    const approvedExpired = await store.stage({ session, tool: 'messaging.send', action, origin });
    assert.equal((await decision(approvedExpired.id, { briefHash: approvedExpired.brief_hash, decision: 'approve' })).status, 200);
    await db.query("UPDATE frost_approval_intents SET expires_at=clock_timestamp() - interval '1 second' WHERE id=$1", [approvedExpired.id]);
    await assert.rejects(store.claim({ session, id: approvedExpired.id, tool: 'messaging.send', action, origin }),
      { code: 'approval-receipt-unavailable' });
    assert.equal((await db.query('SELECT consumed_at FROM frost_approval_receipts WHERE intent_id=$1',
      [approvedExpired.id])).rows[0].consumed_at, null, 'An expired receipt stays unconsumed');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_effects WHERE action_id=$1',
      [approvedExpired.id])).rows[0].n, 0, 'An expired receipt cannot create an effect');

    const receiptExpired = await store.stage({ session, tool: 'messaging.send', action, origin });
    assert.equal((await decision(receiptExpired.id, { briefHash: receiptExpired.brief_hash, decision: 'approve' })).status, 200);
    await db.query(`UPDATE frost_approval_receipts SET approved_at=clock_timestamp() - interval '121 seconds'
      WHERE intent_id=$1`, [receiptExpired.id]);
    await assert.rejects(store.claim({ session, id: receiptExpired.id, tool: 'messaging.send', action, origin }),
      { code: 'approval-receipt-unavailable' });
    assert.equal((await db.query('SELECT consumed_at FROM frost_approval_receipts WHERE intent_id=$1',
      [receiptExpired.id])).rows[0].consumed_at, null, 'A stale receipt stays unconsumed');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_effects WHERE action_id=$1',
      [receiptExpired.id])).rows[0].n, 0, 'A stale receipt cannot create an effect while its intent is live');

    const expiresDuringVerification = await store.stage({ session, tool: 'messaging.send', action, origin });
    assert.equal((await decision(expiresDuringVerification.id,
      { briefHash: expiresDuringVerification.brief_hash, decision: 'approve' })).status, 200);
    expireReceiptOnVerify = expiresDuringVerification.id;
    await assert.rejects(store.claim({ session, id: expiresDuringVerification.id, tool: 'messaging.send', action, origin }),
      { code: 'approval-receipt-unavailable' });
    expireReceiptOnVerify = null;
    assert.equal((await db.query('SELECT state FROM frost_approval_intents WHERE id=$1',
      [expiresDuringVerification.id])).rows[0].state, 'approved');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_effects WHERE action_id=$1',
      [expiresDuringVerification.id])).rows[0].n, 0, 'Expiry during verification rolls back the claim');

    const callId = '00000000-0000-4000-8000-000000000121';
    const callRevision = 'd'.repeat(64);
    const requestId = '00000000-0000-4000-8000-000000000122';
    const effectArgs = { to: '+15555550123', mode: 'conversation', message: 'Hello, I am Frost.',
      brief: { task: 'Fixture availability' } };
    const callAction = { callId, revision: callRevision, effectArgs };
    const callOrigin = { kind: 'calls-widget', conversationId: 'owner-conversation', callId,
      callRevision, requestId, root: widgetRoot };
    const callIntent = await store.stage({ session, tool: 'twilio.call', action: callAction, origin: callOrigin });
    assert.equal((await decision(callIntent.id, { briefHash: callIntent.brief_hash, decision: 'approve' })).status, 200);
    await assert.rejects(store.claim({ session, id: callIntent.id, tool: 'twilio.call',
      action: { ...callAction, revision: 'e'.repeat(64) }, origin: callOrigin }),
    { code: 'approval-receipt-unavailable' }, 'A call receipt cannot be rebound to a changed brief revision');
    const callClaim = await store.claim({ session, id: callIntent.id, tool: 'twilio.call',
      action: callAction, origin: callOrigin });
    const callKey = effectKey({ taskId: callId, step: 'voicecall.initiate', args: effectArgs });
    assert.deepEqual(callClaim, { intentId: callIntent.id, actionId: callId, idempotencyKey: callKey, state: 'attempting',
      tool: 'twilio.call', argsHash: argsHash(effectArgs), taskId: callId, toolCallId: requestId, origin: callOrigin });
    assert.deepEqual((await db.query(`SELECT action_id,idempotency_key,task_id,tool_call_id,tool,args_hash,state
      FROM frost_effects WHERE action_id=$1`, [callId])).rows[0], {
      action_id: callId, idempotency_key: callKey, task_id: callId, tool_call_id: requestId,
      tool: 'twilio.call', args_hash: argsHash(effectArgs), state: 'attempting',
    });
    assert.equal((await db.query('SELECT effect_id FROM frost_approval_receipts WHERE intent_id=$1',
      [callIntent.id])).rows[0].effect_id, callId);
    await assert.rejects(store.claim({ session, id: callIntent.id, tool: 'twilio.call',
      action: callAction, origin: callOrigin }), { code: 'approval-receipt-unavailable' },
    'A consumed call receipt cannot be replayed');
  } finally { await new Promise(resolve => server.close(resolve)); await db.close(); }
}

async function checkApprovalOriginVerifier() {
  const { createFrostApprovalOriginVerifier } = require('../lib/frostApprovalOrigin');
  const conversationId = randomUUID(), sessionId = randomUUID();
  const rootInput = { agentId: 'frost', sessionKey: 'agent:frost:personal', sessionId,
    runId: 'root-run' };
  let gatewayCalls = 0;
  const verifier = createFrostApprovalOriginVerifier({
    ownerPrincipal: () => 'admin:00000000-0000-4000-8000-000000000101',
    getPool: () => ({ async query() { return { rows: [{ id: conversationId }] }; } }),
    async connect() {
      return { async request(method, params) {
        gatewayCalls++;
        assert.equal(method, 'sessions.describe');
        assert.deepEqual(params, { key: rootInput.sessionKey, agentId: rootInput.agentId });
        return { session: { key: rootInput.sessionKey, sessionId, lifecycleRevision: 'root-generation',
          activeRunIds: ['root-run'], archived: false } };
      }, async stop() {} };
    },
  });
  const resolved = await verifier.resolveToolOrigin({ root: rootInput, toolCallId: 'tool-call' });
  assert.deepEqual(resolved, { kind: 'owner-turn', conversationId, toolCallId: 'tool-call',
    root: { agentId: rootInput.agentId, sessionKey: rootInput.sessionKey, sessionId,
      lifecycleRevision: 'root-generation', runId: 'root-run' } });
  assert.equal(await verifier.verifyOrigin(resolved), true);
  assert.equal(await verifier.verifySessionGeneration({ role: 'root', generation: resolved.root, origin: resolved }), true);
  assert.equal(await verifier.verifySessionGeneration({ role: 'child', generation: resolved.root, origin: resolved }), false);
  const beforeChild = gatewayCalls;
  await assert.rejects(verifier.resolveToolOrigin({ root: rootInput,
    child: { agentId: 'nexus', sessionKey: 'agent:nexus:child', sessionId: randomUUID(), runId: 'child-run' },
    toolCallId: 'tool-call' }), { code: 'approval-origin-unverified' });
  assert.equal(gatewayCalls, beforeChild, 'Child-origin input is refused before Gateway resolution');
  assert.equal(await verifier.verifyOrigin({ ...resolved, child: { agentId: 'nexus' } }), false);
}

async function checkWidgetReceipts() {
  const { createFrostWidgetReceipts } = require('../lib/frostWidgetReceipts');
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
  await applyAuditMigration(db);
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/020_frost_widget_receipts.sql'), 'utf8'));
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean);
    CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false);`);
  const principal = 'admin:00000000-0000-4000-8000-000000000101';
  const session = { authenticated: true, userId: principal, username: 'owner', credentialVersion: 3, createdAt: Date.now() };
  await db.query("INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", ['owner-session', session]);
  const query = (...args) => db.query(...args);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const ownerPrincipal = () => principal;
  const receipts = createFrostWidgetReceipts({ getPool: () => pool, ownerPrincipal });
  const effects = createFrostEffectsStore(() => pool, { widgetOwnerPrincipal: ownerPrincipal });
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
  const { createAdministratorGuard } = require('../lib/platformUpdates');
  const csrf = fixtureCsrf;
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
  await applyAuditMigration(db);
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/020_frost_widget_receipts.sql'), 'utf8'));
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean);
    CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false);`);
  const principal = 'admin:00000000-0000-4000-8000-000000000101';
  const session = { authenticated: true, userId: principal, username: 'owner', credentialVersion: 3,
    createdAt: Date.now(), csrfToken: 'fixture-csrf' };
  for (const id of ['calendar-owner', 'another-owner-session']) {
    await db.query("INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", [id, session]);
  }
  const query = (...args) => db.query(...args);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const ownerPrincipal = () => principal;
  const receipts = createFrostWidgetReceipts({ getPool: () => pool, ownerPrincipal });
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
  }, microsoftWritePlan(input) {
    const update = input.operation === 'update';
    return { origin: 'https://graph.microsoft.com', method: update ? 'PATCH' : 'POST',
      path: `/v1.0/me/calendars/${encodeURIComponent(input.calendarId)}/events`
        + (update ? `/${encodeURIComponent(input.eventId)}` : ''),
      headers: update ? { 'If-Match': input.revision } : {},
      body: { subject: input.event.summary, body: {}, location: {}, isAllDay: false, start: {}, end: {} } };
  } };
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    req.sessionID = req.get('x-session') || 'calendar-owner';
    req.session = req.get('x-unauthenticated') ? { ...session, authenticated: false }
      : req.get('x-not-owner') ? { ...session, userId: 'admin:00000000-0000-4000-8000-000000000102' }
        : req.get('x-not-admin') ? { ...session, username: 'nonadmin' } : session;
    next();
  });
  app.use('/approval', requireAuth, csrf, createAdministratorGuard({
    users: { getByUsername: async name => ({ role: name === 'nonadmin' ? 'viewer' : 'admin' }) },
  }), createFrostWidgetCalendarApprovalRouter({ service, receipts, enabled: () => true, dispatchEnabled: () => dispatchEnabled,
    ownerTestTarget: () => ({ accountId: 'account-one', calendarId: 'calendar-one', name: 'Haverkort - Family Calendar' }),
    readConversation: async (owner, id, options) => {
      assert.equal(owner, 'owner'); assert.deepEqual(options, { offset: 0 });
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
    assert.equal((await (await post('/context', { conversationId })).json()).turnRef, null);
    assert.equal((await post('/review', input)).status, 409);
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
    assert.equal(unknownExecution.receiptExecutionAvailable, false, 'an unknown turn language is review-only');
    reviewProvider = 'google'; dispatchEnabled = false;
    ownerTurn = '123'; previousTurn = 'Is het licht aan in mijn kantoor?';
    const fallback = await (await post('/review', input)).json();
    assert.equal(fallback.language, 'nl');
    previousTurn = null;
    const unknown = await (await post('/review', input)).json();
    assert.equal(unknown.language, null);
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
    const effects = createFrostEffectsStore(() => pool, { widgetOwnerPrincipal: ownerPrincipal });
    const auth = { request: { sessionID: 'calendar-owner', session, socket: { destroyed: false } },
      receipt: decision.receipt, origin: valid.origin };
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
  const { createAdministratorGuard } = require('../lib/platformUpdates');
  const csrf = fixtureCsrf;
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
  await applyAuditMigration(db);
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/020_frost_widget_receipts.sql'), 'utf8'));
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean);
    CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false);`);
  const principal = 'admin:00000000-0000-4000-8000-000000000101';
  const session = { authenticated: true, userId: principal, username: 'owner', credentialVersion: 3,
    createdAt: Date.now(), csrfToken: 'fixture-csrf' };
  for (const id of ['owner-session', 'other-session']) {
    await db.query("INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", [id, session]);
  }
  const query = (...args) => db.query(...args);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const ownerPrincipal = () => principal;
  const receipts = createFrostWidgetReceipts({ getPool: () => pool, ownerPrincipal });
  const store = createFrostEffectsStore(() => pool, { widgetOwnerPrincipal: ownerPrincipal });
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
    assert.equal(owner, 'owner'); assert.deepEqual(options, { offset: 0 });
    if (!historyAvailable || ![conversationId, otherConversation].includes(id)) return null;
    return { id, messages: [{ role: 'user', id: 'fixture-turn:user', content: ownerTurn }] };
  };
  app.use('/approval', requireAuth, csrf, createAdministratorGuard({
    users: { getByUsername: async () => ({ role: 'admin' }) },
  }), createFrostWidgetCalendarApprovalRouter({ service, receipts, enabled: () => enabled,
    dispatchEnabled: () => dispatchEnabled, readConversation,
    ownerTestTarget: () => ({ accountId: 'personal', calendarId: 'calendar-one', name: 'Haverkort - Family Calendar' }) }));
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
  await applyAuditMigration(db);
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/020_frost_widget_receipts.sql'), 'utf8'));
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean);
    CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false);`);
  const principal = 'admin:00000000-0000-4000-8000-000000000101';
  const session = { authenticated: true, userId: principal, username: 'owner', credentialVersion: 3,
    createdAt: Date.now(), csrfToken: 'fixture-csrf' };
  let ownerTurn = 'Please create an event', ownerTurnId = 'turn-one', conversationGeneration = 1;
  await db.query("INSERT INTO user_sessions VALUES ($1,$2,clock_timestamp() + interval '1 hour')", ['widget-session', session]);
  const query = (...args) => db.query(...args);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const ownerPrincipal = () => principal;
  const conversation = '00000000-0000-4000-8000-000000000102';
  const entity = calendarEntityId('calendar-one', 'microsoft', 'personal');
  const accounts = { list: async () => [{ id: 'personal', provider: 'microsoft', capabilities: ['calendar'] }],
    withAccount: async (_id, _capability, run) => run({ id: 'personal', provider: 'microsoft', accessToken: 'fixture' }) };
  let writes = 0, savedEvent = null;
  const approvalResponses = [];
  const service = createCommunicationCalendarService({ accounts,
    effects: createFrostEffectsStore(() => pool, { widgetOwnerPrincipal: ownerPrincipal }),
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).origin, 'https://graph.microsoft.com');
      if (new URL(url).pathname === '/v1.0/me/calendars') {
        return new Response(JSON.stringify({ value: [{ id: 'calendar-one', name: 'Haverkort - Family Calendar', canEdit: true }] }));
      }
      if (init.method === 'POST') {
        writes++;
        savedEvent = { id: 'created-event', '@odata.etag': 'W/"created"', type: 'singleInstance',
          isCancelled: false,
          recurrence: null, attendees: [], ...JSON.parse(init.body) };
        return new Response(JSON.stringify(savedEvent), { status: 201 });
      }
      if (savedEvent && new URL(url).pathname.endsWith('/created-event')) {
        return new Response(JSON.stringify(savedEvent));
      }
      throw new Error('Unexpected provider request in the synthetic Calendar fixture');
    },
  });
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.sessionID = 'widget-session'; req.session = session; next(); });
  app.use('/approval', requireAuth, csrf, createAdministratorGuard({
    users: { getByUsername: async () => ({ role: 'admin' }) },
  }), createFrostWidgetCalendarApprovalRouter({
    service, receipts: createFrostWidgetReceipts({ getPool: () => pool, ownerPrincipal }),
    enabled: () => true, dispatchEnabled: () => true,
    ownerTestTarget: () => ({ accountId: 'personal', calendarId: 'calendar-one', name: 'Haverkort - Family Calendar' }),
    readConversation: async (owner, id) => ({ id, messages: [{ role: 'user', id: ownerTurnId, content: ownerTurn }] }),
  }));
  const server = await new Promise(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  try {
    const dom = fixtureDom(), win = dom.globals.window, doc = dom.document;
    doc.documentElement = doc.createElement('html'); doc.documentElement.lang = 'en';
    win.FrostCalendarConfig = require('../public/js/frost/calendarConfig');
    win.location = { origin: 'http://fixture.invalid' }; win.navigator = { language: 'en' };
    win.crypto = require('node:crypto').webcrypto;
    win.getComputedStyle = () => ({ getPropertyValue: () => '' });
    win.matchMedia = () => ({ matches: false });
    win.MutationObserver = class { observe() {} disconnect() {} };
    win.addEventListener = () => {};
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
        return { ok: true, json: async () => service.execute(JSON.parse(init.body)) };
      }
      assert.ok(url.startsWith('/api/frost/calendar/approval/'));
      const response = await fetch(`http://127.0.0.1:${server.address().port}/approval/` + url.split('/').at(-1),
        { ...init, headers: { ...init.headers, 'x-csrf-token': 'fixture-csrf' } });
      if (url.endsWith('/decision') || url.endsWith('/dispatch')) {
        approvalResponses.push({ route: url.split('/').at(-1), status: response.status, body: await response.clone().json() });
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
    const find = (root, text) => [...root.querySelectorAll('button')].find(button => button.textContent === text);
    async function openAndReview(summary, reviewLabel, approveLabel) {
      dom.button(widget.element, 'Add event').fire('click');
      await waitFor(() => [...widget.element.querySelectorAll('dialog')].some(item => item.open));
      const dialog = [...widget.element.querySelectorAll('dialog')].find(item => item.open);
      const inputs = dialog.querySelectorAll('input');
      inputs[0].value = summary; inputs[2].value = '2027-01-01T10:00'; inputs[3].value = '2027-01-01T11:00';
      find(dialog, reviewLabel).fire('click');
      await waitFor(() => Boolean(find(dialog, approveLabel)));
      return dialog;
    }
    const dialog = await openAndReview('FROST TEST - delete me',
      'Review Microsoft change', 'Confirm and apply change');
    find(dialog, 'Confirm and apply change').fire('click');
    await waitFor(() => dialog.textContent.includes('The calendar change was confirmed.'));
    dialog.close();
    ownerTurn = 'Maak een afspraak aan'; ownerTurnId = 'turn-two'; conversationGeneration++;
    const dutchDialog = await openAndReview('FROST TEST - delete me',
      'Microsoft-wijziging bekijken', 'Wijziging bevestigen en uitvoeren');
    find(dutchDialog, 'Wijziging bevestigen en uitvoeren').fire('click');
    await waitFor(() => dutchDialog.textContent.includes('De agendawijziging is bevestigd.'));
    assert.equal(writes, 2);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM frost_effects WHERE tool='calendar.create' AND state='succeeded'")).rows[0].n, 2);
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
      await setup.query(fs.readFileSync(path.join(__dirname, '../migrate/021_frost_effect_audit.sql'), 'utf8'));
      await setup.query(fs.readFileSync(path.join(__dirname, '../migrate/019_frost_approval_receipts.sql'), 'utf8'));
      await setup.query(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean);
        CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
        INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false)`);
    } finally { setup.release(); }
    const session = { userId: 'admin:00000000-0000-4000-8000-000000000101', username: 'owner', credentialVersion: 3 };
    const generation = (agentId, runId) => ({ agentId, sessionKey: `agent:${agentId}:fixture`,
      sessionId: `${agentId}-session`, lifecycleRevision: `${agentId}-generation`, runId });
    const origin = { kind: 'owner-turn', conversationId: 'conversation',
      root: generation('frost', 'root-run'), toolCallId: 'tool-call' };
    const action = { channel: 'signal', recipient: '+15555550123', message: 'synthetic message' };
    const store = createFrostApprovalReceipts({ getPool: () => scoped,
      ownerPrincipal: () => session.userId, verifyOrigin: async () => true, verifySessionGeneration: async () => true });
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
  await checkApprovalOriginVerifier();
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
  await applyAuditMigration(db);
  await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '017_frost_effect_approval_receipts.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '019_frost_approval_receipts.sql'), 'utf8'));
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false);`);
  const query = (...args) => db.query(...args);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const store = createFrostEffectsStore(() => pool);
  const ownerSession = { userId: 'admin:00000000-0000-4000-8000-000000000101',
    username: 'owner', credentialVersion: 3 };
  const approvals = createFrostApprovalReceipts({ getPool: () => pool,
    ownerPrincipal: () => ownerSession.userId, verifyOrigin: async () => true,
    verifySessionGeneration: async () => true });

  const receipts = [];
  for (let index = 0; index < 21; index++) {
    const runId = randomUUID();
    const action = { channel: 'whatsapp', recipient: '15555550123@s.whatsapp.net', message: `fixture ${index}` };
    const origin = { kind: 'owner-turn', conversationId: randomUUID(),
      root: { agentId: 'frost', sessionKey: 'agent:frost:fixture', sessionId: randomUUID(),
        lifecycleRevision: 'root-generation', runId }, toolCallId: `message-tool-${index}` };
    const intent = await approvals.stage({ session: ownerSession, tool: 'messaging.send', action, origin });
    await approvals.decide(ownerSession, { id: intent.id, briefHash: intent.brief_hash, decision: 'approve' });
    receipts.push({ intent, action, origin });
    if (index < 20) {
      await approvals.claim({ session: ownerSession, id: intent.id, tool: 'messaging.send', action, origin });
    }
  }
  const firstEffect = (await db.query('SELECT idempotency_key FROM frost_effects WHERE tool_call_id=$1',
    ['message-tool-0'])).rows[0];
  const audited = await store.get(firstEffect.idempotency_key);
  assert.equal(audited.worker_agent_id, 'frost');
  assert.equal(audited.masked_recipient, '+*******0123');
  assert.equal(audited.channel, 'whatsapp');
  assert.equal(audited.audit_outcome, 'attempting');
  assert.ok(audited.attempted_at);
  await store.settle(firstEffect.idempotency_key, 'unknown', { auditOutcome: 'unknown' });
  await assert.rejects(approvals.claim({ session: ownerSession, id: receipts[0].intent.id,
    tool: 'messaging.send', action: receipts[0].action, origin: receipts[0].origin }),
  { code: 'approval-receipt-unavailable' },
    'An unknown messaging outcome cannot be dispatched again');
  await assert.rejects(approvals.claim({ session: ownerSession, id: receipts[20].intent.id,
    tool: 'messaging.send', action: receipts[20].action, origin: receipts[20].origin }),
  { code: 'frost-message-rate-limited' },
    'The 21st outbound messaging attempt within the rolling hour is refused');

  const args = { callId: randomUUID(), revision: 'a'.repeat(64),
    effectArgs: { to: '+15550001111', mode: 'conversation', message: 'short test brief', brief: {} } };
  const callOrigin = { kind: 'owner-turn', conversationId: randomUUID(), root: {
    agentId: 'main', sessionKey: 'agent:main:personal', sessionId: randomUUID(),
    lifecycleRevision: 'personal-generation', runId: randomUUID(),
  }, toolCallId: 'owner-call-tool' };
  const callIntent = await approvals.stage({ session: ownerSession, tool: 'twilio.call', action: args, origin: callOrigin });
  await approvals.decide(ownerSession, { id: callIntent.id, briefHash: callIntent.brief_hash, decision: 'approve' });
  const callClaim = await approvals.claim({ session: ownerSession, id: callIntent.id,
    tool: 'twilio.call', action: args, origin: callOrigin });
  const key = callClaim.idempotencyKey;
  const attempting = await store.get(key);
  assert.equal(attempting.state, 'attempting');

  const secondProcess = createFrostEffectsStore(() => pool);
  assert.equal((await secondProcess.get(key)).state, 'attempting');
  await assert.rejects(secondProcess.attempting(key), { code: 'frost-effect-owner-receipt-required' });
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
    args: messageArgs, guardArgs: messageArgs,
    audit: { workerAgentId: 'main', maskedRecipient: '+*******1111', channel: 'whatsapp' },
    approvalReceipt: messageReceipt('call-1') };
  const approvedMessage = await store.begin(invocation);
  assert.equal(approvedMessage.approval_receipt.receiptId, invocation.approvalReceipt.receiptId);
  assert.equal((await db.query("SELECT receipt->>'decision' AS decision FROM frost_effect_approval_receipts WHERE action_id=$1",
    [invocation.actionId])).rows[0].decision, 'allow-once');
  const directMessageArgs = { body: 'unapproved intent' };
  const directMessage = await store.begin({ ...invocation, actionId: '00000000-0000-4000-8000-000000000116',
    idempotencyKey: 'no-receipt', taskId: 'task-no-receipt', toolCallId: 'call-no-receipt',
    args: directMessageArgs, guardArgs: directMessageArgs, approvalReceipt: undefined });
  assert.equal(directMessage.approval_receipt, undefined,
    'An intent may be recorded before dispatch approval is claimed');
  await assert.rejects(store.attempting('no-receipt'), { code: 'frost-effect-owner-receipt-required' });
  await assert.rejects(store.begin({ ...invocation, idempotencyKey: 'wrong-args',
    args: { changed: true }, guardArgs: { changed: true } }), { code: 'frost-effect-approval-required' });
  await assert.rejects(store.begin({ ...invocation, actionId: '00000000-0000-4000-8000-000000000009',
    idempotencyKey: 'different-key', guardArgs: { changed: true } }), { code: 'frost-effect-conflict' });
  const distinct = { ...invocation, actionId: '00000000-0000-4000-8000-000000000010',
    idempotencyKey: 'other-invocation-key', toolCallId: 'call-2', approvalReceipt: {
      ...messageReceipt('call-2'), receiptId: '00000000-0000-4000-8000-000000000113',
    }, guardArgs: { call: 2 } };
  assert.equal((await store.begin(distinct)).tool_call_id, 'call-2',
    'Different tool calls in the same turn remain distinct actions');
  await assert.rejects(store.begin({ ...distinct, actionId: '00000000-0000-4000-8000-000000000114',
    idempotencyKey: 'replayed-approval', toolCallId: 'call-3',
    guardArgs: { call: 3 },
    approvalReceipt: { ...distinct.approvalReceipt, binding: { ...distinct.approvalReceipt.binding, toolCallId: 'call-3' } } }),
  { code: 'frost-effect-approval-reused' });
  await assert.rejects(store.begin({ ...invocation, taskId: null }), /valid turn and tool call/);
  await store.settle(key, 'unknown');
  await assert.rejects(approvals.claim({ session: ownerSession, id: callIntent.id,
    tool: 'twilio.call', action: args, origin: callOrigin }), { code: 'approval-receipt-unavailable' });

  assert.equal((await store.reconcile(key, async () => null)).state, 'unknown');
  await assert.rejects(store.reconcile(key, async () => ({ confirmed: true, state: 'pending' })),
    /invalid terminal evidence/);
  await store.reconcile(key, async () => ({
    confirmed: true, state: 'succeeded', externalRef: 'CA0123456789abcdef0123456789abcdef',
  }));
  const reconciled = await store.get(key);
  assert.equal(reconciled.state, 'succeeded');
  assert.equal(reconciled.external_ref, 'CA0123456789abcdef0123456789abcdef');
  await assert.rejects(store.attempting(key), { code: 'frost-effect-owner-receipt-required' });
  await assert.rejects(store.settle(key, 'failed'), { code: 'frost-effect-conflict' });

  const secondArgs = { to: 'recipient@example.test', body: 'second action' };
  const secondKey = effectKey({ taskId: 'task-1', step: 'send', args: secondArgs });
  await store.begin({
    actionId: '00000000-0000-4000-8000-000000000002',
    idempotencyKey: secondKey,
    taskId: 'task-1',
    tool: 'send',
    args: secondArgs,
  });
  await store.attempting(secondKey);
  await store.settle(secondKey, 'succeeded', { externalRef: 'CA22222222222222222222222222222222' });

  const duplicate = await store.begin({
    actionId: '00000000-0000-4000-8000-000000000002',
    idempotencyKey: secondKey,
    taskId: 'task-1',
    tool: 'send',
    args: secondArgs,
  });
  assert.equal(duplicate.action_id, '00000000-0000-4000-8000-000000000002');
  await assert.rejects(store.begin({ actionId: '00000000-0000-4000-8000-000000000003',
    idempotencyKey: secondKey, taskId: 'task-1', tool: 'send', args: secondArgs }),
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
