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
  if (exact(value, ['kind', 'conversationId', 'root', 'toolCallId'])
      && value.kind === 'owner-turn' && text(value.conversationId) && text(value.toolCallId)
      && exact(value.root, generation) && generation.every(key => text(value.root[key]))) return;
  const widgetGeneration = generation.filter(key => key !== 'runId');
  if (exact(value, ['kind', 'conversationId', 'callId', 'callRevision', 'requestId', 'root'])
      && value.kind === 'calls-widget' && text(value.conversationId) && UUID.test(value.callId || '')
      && HASH.test(value.callRevision || '') && UUID.test(value.requestId || '')
      && exact(value.root, widgetGeneration) && widgetGeneration.every(key => text(value.root[key]))) return;
  fail('invalid-approval-origin', 400);
}

function effectBinding(origin) {
  return origin.kind === 'calls-widget'
    ? { taskId: origin.callId, toolCallId: origin.requestId }
    : { taskId: origin.root.runId, toolCallId: origin.toolCallId };
}

function effectAudit(tool, action, origin) {
  const args = tool === 'twilio.call' ? action.effectArgs : action;
  const recipient = tool === 'twilio.call' ? args?.to : args?.recipient;
  const digits = typeof recipient === 'string' ? recipient.replace(/\D/g, '') : '';
  return {
    workerAgentId: origin.root.agentId,
    maskedRecipient: digits ? '+' + '*'.repeat(Math.max(3, digits.length - 4)) + digits.slice(-4) : null,
    channel: tool === 'twilio.call' ? 'voice' : args?.channel,
  };
}

function effectDescriptor(id, tool, action) {
  if (tool === 'twilio.call') {
    if (!action || !UUID.test(action.callId || '')
        || !HASH.test(action.revision || '') || !action.effectArgs || typeof action.effectArgs !== 'object'
        || Array.isArray(action.effectArgs)) fail('invalid-approval-data', 400);
    return {
      actionId: action.callId,
      idempotencyKey: effectKey({ taskId: action.callId, step: 'voicecall.initiate', args: action.effectArgs }),
      argsHash: argsHash(action.effectArgs),
    };
  }
  return { actionId: id, idempotencyKey: effectKey({ taskId: id, step: tool, args: action }),
    argsHash: argsHash(action) };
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
  async function configuredOwner(client) {
    const configured = ownerPrincipal();
    if (typeof configured !== 'string' || !configured.startsWith('admin:') || !UUID.test(configured.slice(6))) {
      fail('approval-owner-unconfigured', 503);
    }
    const { rows } = await client.query(`SELECT id,username,credential_version FROM admin_users
      WHERE id=$1 AND NOT must_change_credentials FOR SHARE`, [configured.slice(6)]);
    if (!rows.length) fail('approval-owner-required', 403);
    return { id: configured.slice(6), username: rows[0].username, credentialVersion: rows[0].credential_version };
  }
  async function owner(client, session) {
    const principal = await configuredOwner(client);
    if (session?.userId !== `admin:${principal.id}` || session.username !== principal.username
        || session.credentialVersion !== principal.credentialVersion) fail('approval-owner-required', 403);
    return principal;
  }
  function hashBrief(principal, tool, action, origin) {
    return argsHash({ owner: principal, tool, action, origin });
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
    if (await verifySessionGeneration({ role: 'root', generation: origin.root, origin }) !== true) return false;
    return true;
  }
  async function checkGenerations(origin) {
    if (origin.kind === 'calls-widget') {
      if (typeof verifySessionGeneration !== 'function'
          || await verifySessionGeneration({ role: 'root', generation: origin.root, origin }) !== true) {
        fail('approval-session-generation-unverified', 503);
      }
      return;
    }
    if (!await currentGenerations(origin)) fail('approval-session-generation-unverified', 503);
  }
  async function insertIntent(client, principal, tool, action, origin) {
    if (origin.kind === 'calls-widget' && (tool !== 'twilio.call'
        || action.callId !== origin.callId || action.revision !== origin.callRevision)) {
      fail('invalid-approval-origin', 400);
    }
    const id = randomUUID(), hash = hashBrief(principal, tool, action, origin);
    const { rows } = await client.query(`INSERT INTO frost_approval_intents
      (id,owner_id,owner_username,credential_version,tool,action,origin,brief_hash,state,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',clock_timestamp() + interval '2 minutes')
      RETURNING id,tool,action,origin,brief_hash,expires_at`,
    [id, principal.id, principal.username, principal.credentialVersion, tool, action, origin, hash]);
    return rows[0];
  }
  async function claimIntent(client, principal, { id, tool, action, origin }) {
    const { rows } = await client.query(`SELECT i.* FROM frost_approval_intents i
      JOIN frost_approval_receipts r ON r.intent_id=i.id
      WHERE i.id=$1 AND i.owner_id=$2 AND i.owner_username=$3 AND i.credential_version=$4
        AND i.state='approved' AND i.expires_at > clock_timestamp()
        AND r.owner_id=i.owner_id AND r.resolver_id=i.owner_id
        AND r.resolver_username=i.owner_username AND r.resolver_credential_version=i.credential_version
        AND r.brief_hash=i.brief_hash AND r.consumed_at IS NULL
        AND r.approved_at + interval '2 minutes' > clock_timestamp()
      FOR UPDATE OF i, r`, [id, principal.id, principal.username, principal.credentialVersion]);
    const row = rows[0];
    if (!row || row.tool !== tool || row.brief_hash !== hashBrief(principal, tool, action, origin)) {
      fail('approval-receipt-unavailable');
    }
    verifyRow(row);
    if (origin.kind === 'calls-widget' && (tool !== 'twilio.call'
        || action.callId !== origin.callId || action.revision !== origin.callRevision)) {
      fail('approval-receipt-unavailable');
    }
    if (origin.kind === 'owner-turn'
        && !origin.root.sessionKey.startsWith(`agent:${origin.root.agentId}:`)) {
      fail('approval-receipt-unavailable');
    }
    await checkOrigin(origin);
    await checkGenerations(origin);
    const stillCurrent = await client.query(`UPDATE frost_approval_intents SET state='consumed'
      WHERE id=$1 AND state='approved' AND expires_at > clock_timestamp()
        AND EXISTS (SELECT 1 FROM frost_approval_receipts r WHERE r.intent_id=$1
          AND r.consumed_at IS NULL AND r.approved_at + interval '2 minutes' > clock_timestamp())
      RETURNING id`, [id]);
    if (!stillCurrent.rows.length) fail('approval-receipt-unavailable');
    const effect = effectDescriptor(id, tool, action);
    const binding = effectBinding(origin);
    const audit = effectAudit(tool, action, origin);
    if (tool === 'messaging.send') {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('athena:frost-message-rate-limit'))");
      const count = await client.query(`SELECT count(*)::int AS count FROM frost_effects
        WHERE tool='messaging.send' AND attempted_at >= clock_timestamp() - interval '1 hour'`);
      if (count.rows[0].count >= 20) fail('frost-message-rate-limited', 429);
    }
    await client.query(`INSERT INTO frost_effects
      (action_id,idempotency_key,task_id,tool_call_id,tool,args_hash,state,attempt_count,
       worker_agent_id,masked_recipient,channel,attempted_at,audit_outcome)
      VALUES ($1,$2,$3,$4,$5,$6,'attempting',1,$7,$8,$9,clock_timestamp(),'attempting')`,
    [effect.actionId, effect.idempotencyKey, binding.taskId, binding.toolCallId, tool, effect.argsHash,
      audit.workerAgentId, audit.maskedRecipient, audit.channel]);
    const consumed = await client.query(`UPDATE frost_approval_receipts SET consumed_at=clock_timestamp(),effect_id=$1
      WHERE intent_id=$2 AND consumed_at IS NULL
        AND approved_at + interval '2 minutes' > clock_timestamp() RETURNING intent_id`, [effect.actionId, id]);
    if (!consumed.rows.length) fail('approval-receipt-unavailable');
    return { intentId: id, actionId: effect.actionId, idempotencyKey: effect.idempotencyKey,
      state: 'attempting', tool, argsHash: effect.argsHash, taskId: binding.taskId,
      toolCallId: binding.toolCallId, origin };
  }
  return {
    async stage({ session, tool, action, origin }) {
      if (!TOOLS.has(tool)) fail('invalid-approval-tool', 400);
      action = snapshot(action);
      origin = snapshot(origin);
      if (!action || typeof action !== 'object' || Array.isArray(action)) fail('invalid-approval-data', 400);
      validateOrigin(origin);
      if (origin.kind === 'calls-widget' && tool !== 'twilio.call') fail('invalid-approval-origin', 400);
      return transaction(async client => {
        const principal = await owner(client, session);
        await checkOrigin(origin);
        return insertIntent(client, principal, tool, action, origin);
      });
    },
    async stageFromTool({ service, tool, action, origin }) {
      if (!TOOLS.has(tool) || service !== tool) fail('approval-tool-scope-mismatch', 403);
      action = snapshot(action);
      origin = snapshot(origin);
      if (!action || typeof action !== 'object' || Array.isArray(action)) fail('invalid-approval-data', 400);
      validateOrigin(origin);
      if (origin.kind === 'calls-widget' && tool !== 'twilio.call') fail('invalid-approval-origin', 400);
      return transaction(async client => {
        const principal = await configuredOwner(client);
        await checkOrigin(origin);
        await checkGenerations(origin);
        return insertIntent(client, principal, tool, action, origin);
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
    async statusFromTool({ service, id, tool, action, origin }) {
      if (service !== tool || !TOOLS.has(tool) || !UUID.test(id || '')) fail('approval-tool-scope-mismatch', 403);
      action = snapshot(action);
      origin = snapshot(origin);
      validateOrigin(origin);
      return transaction(async client => {
        const principal = await configuredOwner(client);
        const { rows } = await client.query(`SELECT * FROM frost_approval_intents
          WHERE id=$1 AND owner_id=$2 AND owner_username=$3 AND credential_version=$4 AND tool=$5`,
        [id, principal.id, principal.username, principal.credentialVersion, tool]);
        const row = rows[0];
        if (!row || row.brief_hash !== hashBrief(principal, tool, action, origin)) fail('approval-intent-unavailable');
        verifyRow(row);
        if (row.state === 'pending' && (await verifyOrigin(origin) !== true || !await currentGenerations(origin))) {
          return { id, state: 'unavailable' };
        }
        if (row.state === 'consumed') {
          await checkOrigin(origin);
          await checkGenerations(origin);
        }
        return { id, state: Date.parse(row.expires_at) <= Date.now() && ['pending', 'approved'].includes(row.state)
          ? 'expired' : row.state };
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
        return claimIntent(client, principal, { id, tool, action, origin });
      });
    },
    async claimFromTool({ service, id, tool, action, origin }) {
      if (service !== tool || !TOOLS.has(tool) || !UUID.test(id || '')) fail('approval-tool-scope-mismatch', 403);
      action = snapshot(action);
      origin = snapshot(origin);
      validateOrigin(origin);
      return transaction(async client => {
        const principal = await configuredOwner(client);
        return claimIntent(client, principal, { id, tool, action, origin });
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

function createFrostApprovalEffectsRouter({ store, resolveToolOrigin, onError = () => {} }) {
  const router = require('express').Router();
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Authorization' });
    next();
  });
  router.post('/', async (req, res) => {
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)) fail('invalid-approval-operation', 400);
      const service = req.effectsTool;
      if (typeof req.communicationAuthority !== 'function' || req.communicationAuthority() !== true) {
        fail('approval-tool-scope-mismatch', 401);
      }
      if (body.operation === 'stage' && exact(body, ['operation', 'tool', 'action', 'origin'])) {
        if (body.tool !== service || typeof resolveToolOrigin !== 'function') fail('approval-tool-scope-mismatch', 403);
        const origin = await resolveToolOrigin(body.origin);
        const intent = await store.stageFromTool({ service, tool: body.tool, action: body.action, origin });
        if (req.communicationAuthority() !== true) fail('approval-tool-scope-mismatch', 401);
        return res.json({ source: 'frost-approval-receipts', intent });
      }
      if (body.operation === 'status' && exact(body, ['operation', 'id', 'tool', 'action', 'origin'])) {
        const status = await store.statusFromTool({ service, id: body.id, tool: body.tool,
          action: body.action, origin: body.origin });
        if (req.communicationAuthority() !== true) fail('approval-tool-scope-mismatch', 401);
        return res.json({ source: 'frost-approval-receipts', ...status });
      }
      if (body.operation === 'claim' && exact(body, ['operation', 'id', 'tool', 'action', 'origin'])) {
        const claim = await store.claimFromTool({ service, id: body.id, tool: body.tool,
          action: body.action, origin: body.origin });
        if (req.communicationAuthority() !== true) fail('approval-tool-scope-mismatch', 401);
        return res.json({ source: 'frost-approval-receipts', claim });
      }
      fail('invalid-approval-operation', 400);
    } catch (error) {
      onError({ code: error.code || 'approval-unavailable' });
      res.status(error.status || 503).json({ code: error.code || 'approval-unavailable' });
    }
  });
  return router;
}

function denyUnboundToolApprovals(_req, res) {
  res.set({ 'Cache-Control': 'no-store, private', Vary: 'Authorization' });
  res.status(503).json({ code: 'approval-ingress-unverified' });
}

module.exports = { createFrostApprovalReceipts, createFrostApprovalRouter, createFrostApprovalEffectsRouter,
  denyUnboundToolApprovals };
