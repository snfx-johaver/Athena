'use strict';

const { randomUUID } = require('node:crypto');
const { argsHash, effectKey } = require('./frostEffects');

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
const TOOLS = new Set(['messaging.send', 'twilio.call']);
const fail = (code, status = 409) => {
  throw Object.assign(new Error(code), { code, status });
};
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 1024
  && !/[\u0000-\u001f\u007f]/.test(value);

function snapshot(value) {
  const check = (item, depth) => {
    if (depth > 20) fail('invalid-approval-data', 400);
    if (item === null || typeof item === 'boolean' || typeof item === 'string'
        || typeof item === 'number' && Number.isFinite(item)) return;
    if (Array.isArray(item)) return item.forEach(child => check(child, depth + 1));
    if (!item || Object.getPrototypeOf(item) !== Object.prototype) fail('invalid-approval-data', 400);
    for (const [key, child] of Object.entries(item)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('invalid-approval-data', 400);
      check(child, depth + 1);
    }
  };
  check(value, 0);
  const encoded = JSON.stringify(value);
  if (!encoded || Buffer.byteLength(encoded) > 16384) fail('invalid-approval-data', 400);
  return JSON.parse(encoded);
}

function validateOrigin(value) {
  const generation = ['agentId', 'sessionKey', 'sessionId', 'lifecycleRevision', 'runId'];
  if (!exact(value, ['conversationId', 'root', 'child', 'toolCallId'])
      || !text(value.conversationId) || !text(value.toolCallId)
      || ![value.root, value.child].every(row => exact(row, generation) && generation.every(key => text(row[key])))) {
    fail('invalid-approval-origin', 400);
  }
}

function hashBrief(owner, tool, action, origin) {
  return argsHash({ owner, tool, action, origin });
}

function createFrostApprovalReceipts({ getPool, ownerPrincipal = () => process.env.KEEPER_REVIEW_OWNER_USER_ID,
  verifyOrigin, verifySessionGeneration } = {}) {
  async function transaction(work) {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  async function owner(client, session) {
    const configured = ownerPrincipal();
    if (typeof configured !== 'string' || !configured.startsWith('admin:') || !UUID.test(configured.slice(6))) {
      fail('approval-owner-unconfigured', 503);
    }
    if (session?.userId !== configured || !text(session.username) || !Number.isInteger(session.credentialVersion)) {
      fail('approval-owner-required', 403);
    }
    const { rows } = await client.query(`SELECT id FROM admin_users WHERE id=$1 AND username=$2
      AND credential_version=$3 AND NOT must_change_credentials FOR SHARE`,
    [configured.slice(6), session.username, session.credentialVersion]);
    if (!rows.length) fail('approval-owner-required', 403);
    return { id: configured.slice(6), username: session.username, credentialVersion: session.credentialVersion };
  }
  function verifyRow(row) {
    const principal = { id: row.owner_id, username: row.owner_username, credentialVersion: row.credential_version };
    if (!TOOLS.has(row.tool) || hashBrief(principal, row.tool, row.action, row.origin) !== row.brief_hash) {
      fail('approval-intent-corrupt', 503);
    }
    return principal;
  }
  async function checkOrigin(origin) {
    if (typeof verifyOrigin !== 'function' || await verifyOrigin(origin) !== true) {
      fail('approval-origin-unverified', 503);
    }
  }
  async function currentGenerations(origin) {
    if (typeof verifySessionGeneration !== 'function') return false;
    for (const role of ['root', 'child']) {
      if (await verifySessionGeneration({ role, generation: origin[role], origin }) !== true) return false;
    }
    return true;
  }
  async function checkGenerations(origin) {
    if (!await currentGenerations(origin)) fail('approval-session-generation-unverified', 503);
  }
  return {
    async stage({ session, tool, action, origin }) {
      if (!TOOLS.has(tool)) fail('invalid-approval-tool', 400);
      action = snapshot(action);
      origin = snapshot(origin);
      if (!action || typeof action !== 'object' || Array.isArray(action)) fail('invalid-approval-data', 400);
      validateOrigin(origin);
      return transaction(async client => {
        const principal = await owner(client, session);
        await checkOrigin(origin);
        const id = randomUUID(), hash = hashBrief(principal, tool, action, origin);
        const { rows } = await client.query(`INSERT INTO frost_approval_intents
          (id,owner_id,owner_username,credential_version,tool,action,origin,brief_hash,state,expires_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',clock_timestamp() + interval '2 minutes')
          RETURNING id,tool,action,origin,brief_hash,expires_at`,
        [id, principal.id, principal.username, principal.credentialVersion, tool, action, origin, hash]);
        return rows[0];
      });
    },
    async pending(session) {
      return transaction(async client => {
        const principal = await owner(client, session);
        const { rows } = await client.query(`SELECT * FROM frost_approval_intents
          WHERE owner_id=$1 AND owner_username=$2 AND credential_version=$3
            AND state='pending' AND expires_at > clock_timestamp()
          ORDER BY created_at, id LIMIT 100`,
        [principal.id, principal.username, principal.credentialVersion]);
        return Promise.all(rows.map(async row => {
          const principal = verifyRow(row);
          const canApprove = typeof verifyOrigin === 'function' && await verifyOrigin(row.origin) === true
            && await currentGenerations(row.origin);
          return { id: row.id, owner: principal, tool: row.tool, action: row.action, origin: row.origin,
            briefHash: row.brief_hash, expiresAt: row.expires_at, canApprove };
        }));
      });
    },
    async decide(session, { id, briefHash, decision }, ip) {
      if (!UUID.test(id || '') || !HASH.test(briefHash || '') || !['approve', 'deny'].includes(decision)) {
        fail('invalid-approval-decision', 400);
      }
      return transaction(async client => {
        const principal = await owner(client, session);
        const { rows } = await client.query(`SELECT * FROM frost_approval_intents
          WHERE id=$1 AND owner_id=$2 AND owner_username=$3 AND credential_version=$4
            AND state='pending' AND expires_at > clock_timestamp() FOR UPDATE`,
        [id, principal.id, principal.username, principal.credentialVersion]);
        const row = rows[0];
        if (!row || row.brief_hash !== briefHash) fail('approval-intent-changed');
        verifyRow(row);
        if (decision === 'approve') {
          await checkOrigin(row.origin);
          await checkGenerations(row.origin);
        }
        const updated = await client.query(`UPDATE frost_approval_intents SET state=$2
          WHERE id=$1 AND state='pending' AND expires_at > clock_timestamp() RETURNING id`,
        [id, decision === 'approve' ? 'approved' : 'denied']);
        if (!updated.rows.length) fail('approval-intent-changed');
        if (decision === 'approve') {
          await client.query(`INSERT INTO frost_approval_receipts
            (intent_id,owner_id,brief_hash,resolver_id,resolver_username,resolver_credential_version)
            VALUES ($1,$2,$3,$2,$4,$5)`,
          [id, principal.id, briefHash, principal.username, principal.credentialVersion]);
        }
        await client.query('INSERT INTO audit_log(username,action,details,ip) VALUES ($1,$2,$3,$4)',
          [principal.username, 'frost.approval.decision', JSON.stringify({ intentId: id, briefHash, decision }), ip || null]);
        return { id, decision };
      });
    },
    async claim({ session, id, tool, action, origin }) {
      if (!UUID.test(id || '') || !TOOLS.has(tool)) fail('invalid-approval-claim', 400);
      action = snapshot(action);
      origin = snapshot(origin);
      validateOrigin(origin);
      return transaction(async client => {
        const principal = await owner(client, session);
        const { rows } = await client.query(`SELECT i.* FROM frost_approval_intents i
          JOIN frost_approval_receipts r ON r.intent_id=i.id
          WHERE i.id=$1 AND i.owner_id=$2 AND i.owner_username=$3 AND i.credential_version=$4
            AND i.state='approved' AND i.expires_at > clock_timestamp()
            AND r.owner_id=i.owner_id AND r.resolver_id=i.owner_id
            AND r.resolver_username=i.owner_username AND r.resolver_credential_version=i.credential_version
            AND r.brief_hash=i.brief_hash AND r.consumed_at IS NULL
          FOR UPDATE OF i, r`, [id, principal.id, principal.username, principal.credentialVersion]);
        const row = rows[0];
        if (!row || row.tool !== tool || row.brief_hash !== hashBrief(principal, tool, action, origin)) {
          fail('approval-receipt-unavailable');
        }
        verifyRow(row);
        await checkOrigin(origin);
        await checkGenerations(origin);
        const stillCurrent = await client.query(`UPDATE frost_approval_intents SET state='consumed'
          WHERE id=$1 AND state='approved' AND expires_at > clock_timestamp() RETURNING id`, [id]);
        if (!stillCurrent.rows.length) fail('approval-receipt-unavailable');
        const key = effectKey({ taskId: id, step: tool, args: action });
        await client.query(`INSERT INTO frost_effects
          (action_id,idempotency_key,task_id,tool_call_id,tool,args_hash,state,attempt_count)
          VALUES ($1,$2,$3,$4,$5,$6,'attempting',1)`,
        [id, key, origin.child.runId, origin.toolCallId, tool, argsHash(action)]);
        const consumed = await client.query(`UPDATE frost_approval_receipts SET consumed_at=clock_timestamp(),effect_id=$1
          WHERE intent_id=$1 AND consumed_at IS NULL RETURNING intent_id`, [id]);
        if (!consumed.rows.length) fail('approval-receipt-unavailable');
        return { actionId: id, idempotencyKey: key, state: 'attempting' };
      });
    },
  };
}

function createFrostApprovalRouter({ store, onError = () => {} }) {
  const router = require('express').Router();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' }); next(); });
  const failure = (res, error) => {
    onError({ code: error.code || 'approval-unavailable' });
    res.status(error.status || 503).json({ code: error.code || 'approval-unavailable' });
  };
  router.get('/', async (req, res) => {
    try { res.json({ intents: await store.pending(req.session) }); }
    catch (error) { failure(res, error); }
  });
  router.post('/:id/decision', async (req, res) => {
    try {
      if (!exact(req.body, ['briefHash', 'decision'])) fail('invalid-approval-decision', 400);
      res.json(await store.decide(req.session, { id: req.params.id, ...req.body }, req.ip));
    } catch (error) { failure(res, error); }
  });
  return router;
}

module.exports = { createFrostApprovalReceipts, createFrostApprovalRouter };
