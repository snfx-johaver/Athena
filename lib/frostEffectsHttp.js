'use strict';

const express = require('express');

function createFrostEffectsHttpRouter({ store, onError = () => {} }) {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Authorization' });
    next();
  });
  router.post('/', async (req, res) => {
    try {
      const input = req.body;
      if (!input || typeof input !== 'object' || Array.isArray(input)
          || !['begin', 'attempting', 'settle', 'get', 'list'].includes(input.operation)) {
        return res.status(400).json({ code: 'invalid-effects-operation' });
      }
      if (input.operation === 'begin') {
        if (typeof input.idempotencyKey !== 'string' || !input.idempotencyKey
            || typeof input.actionId !== 'string' || typeof input.tool !== 'string'
            || typeof input.argsHash !== 'string') {
          return res.status(400).json({ code: 'invalid-effects-row' });
        }
        const row = await store.begin(input);
        return res.json({ source: 'frost-effects', effect: row });
      }
      if (input.operation === 'attempting') {
        const row = await store.attempting(input.idempotencyKey);
        return res.json({ source: 'frost-effects', effect: row });
      }
      if (input.operation === 'settle') {
        if (!['attempting', 'succeeded', 'failed', 'unknown'].includes(input.state)
            || !['attempting', 'unknown'].includes(input.expectedState || 'attempting')) {
          return res.status(400).json({ code: 'invalid-effects-state' });
        }
        const row = await store.settle(input.idempotencyKey, input.state, {
          externalRef: input.externalRef || null,
          lastError: input.lastError || null,
          expectedState: input.expectedState || 'attempting',
        });
        return res.json({ source: 'frost-effects', effect: row });
      }
      if (input.operation === 'get') {
        return res.json({ source: 'frost-effects', effect: await store.get(input.idempotencyKey) });
      }
      return res.json({ source: 'frost-effects', effects: await store.listUnknown() });
    } catch (error) {
      onError({ code: error.code || 'effects-write-unavailable', operation: req.body?.operation });
      const status = error.code === 'frost-effect-unknown' ? 409 : 502;
      res.status(status).json({ code: error.code || 'effects-write-unavailable',
        message: error.code === 'frost-effect-unknown'
          ? 'This effect is unknown. Reconcile provider evidence before another attempt.'
          : 'The effects ledger could not be confirmed before provider I/O.' });
    }
  });
  return router;
}

module.exports = { createFrostEffectsHttpRouter };
