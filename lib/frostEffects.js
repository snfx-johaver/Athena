'use strict';

const { randomUUID } = require('node:crypto');
const { canonical, argsHash, effectKey } = require('../integrations/openclaw/snfx-calls/effect-key.cjs');

function createFrostEffectsStore(getPool) {
  async function begin(input) {
    if (!input || !input.idempotencyKey || !input.tool) throw new Error('Frost effect key and tool are required');
    const actionId = input.actionId || randomUUID();
    const hash = input.argsHash || argsHash(input.args || {});
    const { rows } = await getPool().query(
      `INSERT INTO frost_effects
       (action_id, idempotency_key, task_id, tool, args_hash, state, attempt_count)
       VALUES ($1,$2,$3,$4,$5,'intended',0)
       ON CONFLICT (idempotency_key) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
       WHERE frost_effects.tool = EXCLUDED.tool AND frost_effects.args_hash = EXCLUDED.args_hash
         AND frost_effects.task_id IS NOT DISTINCT FROM EXCLUDED.task_id
       RETURNING *`,
      [actionId, input.idempotencyKey, input.taskId || null, input.tool, hash]
    );
    if (!rows[0]) throw Object.assign(new Error('Effect key does not match the existing action'), {
      code: 'frost-effect-conflict',
    });
    return rows[0];
  }

  async function attempting(idempotencyKey) {
    const { rows } = await getPool().query(
      `UPDATE frost_effects
       SET state = 'attempting', attempt_count = attempt_count + 1,
           updated_at = clock_timestamp()
       WHERE idempotency_key = $1 AND state = 'intended' AND attempt_count = 0
       RETURNING *`,
      [idempotencyKey]
    );
    if (!rows[0]) {
      const existing = await getPool().query(
        'SELECT * FROM frost_effects WHERE idempotency_key = $1',
        [idempotencyKey]
      );
      const row = existing.rows[0];
      if (row?.state === 'unknown') {
        throw Object.assign(new Error('Unknown effects must be reconciled before retry'), {
          code: 'frost-effect-unknown',
          effect: row,
        });
      }
      if (row?.state === 'succeeded' || row?.state === 'failed') {
        throw Object.assign(new Error('This effect has already been attempted'), {
          code: 'frost-effect-already-attempted', effect: row,
        });
      }
      if (row?.state === 'attempting') {
        throw Object.assign(new Error('Effect attempt is already in progress'), {
          code: 'frost-effect-in-progress',
          effect: row,
        });
      }
      throw Object.assign(new Error('Effect could not be attempted'), {
        code: 'frost-effect-not-runnable',
        effect: row,
      });
    }
    return rows[0];
  }

  async function settle(idempotencyKey, state, { externalRef, lastError, expectedState = 'attempting' } = {}) {
    if (!['attempting', 'succeeded', 'failed', 'unknown'].includes(state)
        || !['attempting', 'unknown'].includes(expectedState)
        || expectedState === 'unknown' && !['succeeded', 'failed', 'unknown'].includes(state)) {
      throw new Error('Invalid Frost effect transition');
    }
    const { rows } = await getPool().query(
      `UPDATE frost_effects
       SET state = $2,
           external_ref = COALESCE($3, external_ref),
           last_error = $4,
           updated_at = clock_timestamp()
       WHERE idempotency_key = $1 AND state = $5 AND attempt_count = 1
       RETURNING *`,
      [idempotencyKey, state, externalRef || null, lastError || null, expectedState]
    );
    if (!rows[0]) throw Object.assign(new Error('Effect state changed before settlement'), {
      code: 'frost-effect-conflict',
    });
    return rows[0];
  }

  async function recoverAttemptingAsUnknown() {
    const { rows } = await getPool().query(
      `UPDATE frost_effects
       SET state = 'unknown', last_error = COALESCE(last_error, 'Process interrupted before outcome confirmation'),
           updated_at = clock_timestamp()
       WHERE state = 'attempting'
       RETURNING *`
    );
    return rows;
  }

  async function get(idempotencyKey) {
    const { rows } = await getPool().query(
      'SELECT * FROM frost_effects WHERE idempotency_key = $1',
      [idempotencyKey]
    );
    return rows[0] || null;
  }

  async function listUnknown() {
    const { rows } = await getPool().query(
      `SELECT * FROM frost_effects
       WHERE state = 'unknown'
       ORDER BY updated_at ASC LIMIT 500`
    );
    return rows;
  }

  async function reconcile(idempotencyKey, resolver) {
    if (typeof resolver !== 'function') throw new Error('Frost effect reconciliation resolver is required');
    const row = await get(idempotencyKey);
    if (!row) return null;
    if (row.state !== 'unknown') return row;
    if (!row.external_ref) return row;
    const result = await resolver(row.external_ref, row);
    if (!result || typeof result !== 'object' || typeof result.confirmed !== 'boolean') {
      throw new Error('Frost effect reconciliation returned invalid evidence');
    }
    if (!result.confirmed) return row;
    return settle(idempotencyKey, result.state === 'failed' ? 'failed' : 'succeeded', {
      externalRef: row.external_ref,
      lastError: result.lastError || null,
      expectedState: 'unknown',
    });
  }

  return { begin, attempting, settle, recoverAttemptingAsUnknown, get, listUnknown, reconcile };
}

function createFrostEffectBridge(store) {
  if (!store || typeof store.begin !== 'function' || typeof store.attempting !== 'function'
      || typeof store.settle !== 'function') throw new Error('Frost effects store is required');
  return {
    async begin({ actionId, taskId, step, tool, args, externalRef = null }) {
      const key = effectKey({ taskId, step, args });
      await store.begin({ actionId, idempotencyKey: key, taskId, tool, args });
      await store.attempting(key);
      if (externalRef) await store.settle(key, 'attempting', { externalRef });
      return { actionId: actionId || null, idempotencyKey: key, state: 'attempting' };
    },
    async succeeded(idempotencyKey, externalRef, lastError = null) {
      return store.settle(idempotencyKey, 'succeeded', { externalRef, lastError });
    },
    async failed(idempotencyKey, externalRef = null, lastError = null) {
      return store.settle(idempotencyKey, 'failed', { externalRef, lastError });
    },
    async unknown(idempotencyKey, lastError = null, externalRef = null) {
      return store.settle(idempotencyKey, 'unknown', { externalRef, lastError });
    },
    async reconcile(idempotencyKey, resolver) {
      return store.reconcile(idempotencyKey, resolver);
    },
  };
}

module.exports = { canonical, argsHash, effectKey, createFrostEffectsStore, createFrostEffectBridge };
