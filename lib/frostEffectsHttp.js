'use strict';

const express = require('express');
const BRIDGE_TOOLS = new Set(['twilio.call', 'messaging.send', 'microsoft.todo.native']);

function createFrostCallReconciler(connect) {
  return async row => {
    if (row.tool !== 'twilio.call') return null;
    let gateway;
    try {
      gateway = await connect();
      if (!gateway.methods?.includes('snfx.calls.effectEvidence')) return null;
      const evidence = await gateway.request('snfx.calls.effectEvidence', { actionId: row.action_id }, 30000);
      if (evidence?.actionId !== row.action_id || evidence.idempotencyKey !== row.idempotency_key
          || !/^CA[0-9a-f]{32}$/i.test(evidence.externalRef || '')
          || !['succeeded', 'failed'].includes(evidence.state) || evidence.confirmed !== true) return null;
      return evidence;
    } finally { await gateway?.stop(); }
  };
}

function createFrostTodoReconciler(connect) {
  return async row => {
    if (row.tool !== 'microsoft.todo.native') return null;
    let gateway;
    try {
      gateway = await connect();
      if (!gateway.methods?.includes('snfx.todo.effectEvidence')) return null;
      const evidence = await gateway.request('snfx.todo.effectEvidence', {
        actionId: row.action_id, idempotencyKey: row.idempotency_key,
      }, 30000);
      if (evidence?.source !== 'microsoft-todo' || evidence.actionId !== row.action_id
          || evidence.idempotencyKey !== row.idempotency_key || evidence.taskId !== row.task_id
          || !/^[^\s/\\?#%]{1,2048}$/.test(evidence.externalRef || '')
          || !['succeeded', 'failed'].includes(evidence.state) || evidence.confirmed !== true) return null;
      return evidence;
    } finally { await gateway?.stop(); }
  };
}

function createFrostEffectsHttpRouter({ store, reconcileCall, reconcileTodo, onError = () => {} }) {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Authorization' });
    next();
  });
  router.post('/', async (req, res) => {
    try {
      const input = req.body;
      const allowedTool = req.effectsTool;
      if (!BRIDGE_TOOLS.has(allowedTool) || req.communicationAuthority?.() !== true) {
        return res.status(403).json({ code: 'effects-tool-forbidden' });
      }
      if (!input || typeof input !== 'object' || Array.isArray(input)
          || !['begin', 'attempting', 'settle', 'reconcile', 'get', 'list'].includes(input.operation)) {
        return res.status(400).json({ code: 'invalid-effects-operation' });
      }
      if (input.operation === 'begin') {
        if (typeof input.idempotencyKey !== 'string' || !input.idempotencyKey
            || typeof input.actionId !== 'string' || typeof input.tool !== 'string'
            || (typeof input.argsHash !== 'string'
              && (!input.args || typeof input.args !== 'object' || Array.isArray(input.args)))) {
          return res.status(400).json({ code: 'invalid-effects-row' });
        }
        if (input.tool !== allowedTool) return res.status(403).json({ code: 'effects-tool-forbidden' });
        if (allowedTool === 'messaging.send' && (!input.audit || !input.toolCallId)) {
          return res.status(400).json({ code: 'message-attempt-audit-required' });
        }
        const row = await store.begin(input);
        return res.json({ source: 'frost-effects', effect: row });
      }
      if (['attempting', 'settle', 'reconcile', 'get'].includes(input.operation)) {
        const row = typeof input.idempotencyKey === 'string' ? await store.get(input.idempotencyKey) : null;
        if (!row || row.tool !== allowedTool) return res.status(403).json({ code: 'effects-tool-forbidden' });
      }
      if (req.communicationAuthority() !== true) return res.status(401).json({ code: 'effects-authority-revoked' });
      if (input.operation === 'attempting') {
        const row = await store.attempting(input.idempotencyKey);
        return res.json({ source: 'frost-effects', effect: row });
      }
      if (input.operation === 'settle') {
        if (Object.keys(input).some(key => !['operation', 'idempotencyKey', 'state', 'expectedState',
          'externalRef', 'lastError', 'auditOutcome'].includes(key))) {
          return res.status(400).json({ code: 'invalid-effects-settlement' });
        }
        if (!['attempting', 'succeeded', 'failed', 'unknown'].includes(input.state)
            || (input.expectedState && input.expectedState !== 'attempting')) {
          return res.status(400).json({ code: 'invalid-effects-state' });
        }
        if (['succeeded', 'failed'].includes(input.state) && allowedTool === 'twilio.call') {
          return res.status(403).json({ code: 'call-provider-reconciliation-required' });
        }
        if (['succeeded', 'failed'].includes(input.state) && allowedTool === 'messaging.send'
            && (typeof input.externalRef !== 'string' || !input.externalRef || input.externalRef.length > 160
              || /[\u0000-\u001f\u007f]/.test(input.externalRef))) {
          return res.status(403).json({ code: 'message-source-receipt-required' });
        }
        if (['succeeded', 'failed'].includes(input.state) && allowedTool !== 'messaging.send') {
          return res.status(403).json({ code: 'message-owner-resolution-required' });
        }
        const row = await store.settle(input.idempotencyKey, input.state, {
          externalRef: input.externalRef || null,
          lastError: input.lastError || null,
          expectedState: input.expectedState || 'attempting',
          auditOutcome: input.auditOutcome,
        });
        return res.json({ source: 'frost-effects', effect: row });
      }
      if (input.operation === 'reconcile') {
        if (typeof input.idempotencyKey !== 'string' || Object.keys(input).some(key => !['operation', 'idempotencyKey'].includes(key))) {
          return res.status(400).json({ code: 'invalid-effects-reconciliation' });
        }
        const reconcile = allowedTool === 'twilio.call' ? reconcileCall
          : allowedTool === 'microsoft.todo.native' ? reconcileTodo : null;
        if (typeof reconcile !== 'function') return res.status(503).json({ code: 'effects-reconciliation-unavailable' });
        const row = await store.reconcile(input.idempotencyKey, reconcile);
        return res.json({ source: 'frost-effects', effect: row });
      }
      if (input.operation === 'get') {
        return res.json({ source: 'frost-effects', effect: await store.get(input.idempotencyKey) });
      }
      return res.json({ source: 'frost-effects', effects: await store.listUnknown(allowedTool) });
    } catch (error) {
      onError({ code: error.code || 'effects-write-unavailable', operation: req.body?.operation });
      const status = error.code === 'frost-effect-unknown' || error.code === 'frost-effect-approval-reused'
        || error.code === 'frost-effect-owner-receipt-required'
        || error.code === 'frost-effect-approval-conflict' ? 409
        : error.code === 'frost-message-rate-limited' ? 429
          : error.code === 'frost-effect-approval-required' || error.code === 'frost-effect-approval-invalid' ? 403 : 502;
      res.status(status).json({ code: error.code || 'effects-write-unavailable',
        message: error.code === 'frost-effect-unknown'
          ? 'This effect is unknown. Reconcile provider evidence before another attempt.'
          : status === 409
            ? 'A current, matching approval receipt is required. Refresh before continuing.'
          : error.code === 'frost-message-rate-limited'
            ? 'The outbound messaging rate limit has been reached.'
          : 'The effects ledger could not be confirmed before provider I/O.' });
    }
  });
  return router;
}

module.exports = { createFrostEffectsHttpRouter, createFrostCallReconciler, createFrostTodoReconciler };
