'use strict';

const { randomUUID, createHash } = require('node:crypto');

const STATES = new Set(['intended', 'attempting', 'succeeded', 'failed', 'unknown']);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function argsHash(args) {
  return createHash('sha256').update(JSON.stringify(canonical(args))).digest('hex');
}

function effectKey({ taskId = '', step = '', args = {} } = {}) {
  if (!taskId || !step) throw new Error('Frost effect taskId and step are required');
  return createHash('sha256').update(JSON.stringify({
    taskId: String(taskId),
    step: String(step),
    argsHash: argsHash(args),
  })).digest('hex');
}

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
       RETURNING *`,
      [actionId, input.idempotencyKey, input.taskId || null, input.tool, hash]
    );
    return rows[0];
  }

  async function attempting(idempotencyKey) {
    const { rows } = await getPool().query(
      `UPDATE frost_effects
       SET state = 'attempting', attempt_count = attempt_count + 1,
           updated_at = clock_timestamp()
       WHERE idempotency_key = $1 AND state IN ('intended', 'failed')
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
      if (row?.state === 'succeeded') return row;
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

  async function settle(idempotencyKey, state, { externalRef, lastError } = {}) {
    if (!STATES.has(state)) throw new Error('Invalid Frost effect state');
    const { rows } = await getPool().query(
      `UPDATE frost_effects
       SET state = $2,
           external_ref = COALESCE($3, external_ref),
           last_error = $4,
           updated_at = clock_timestamp()
       WHERE idempotency_key = $1
       RETURNING *`,
      [idempotencyKey, state, externalRef || null, lastError || null]
    );
    return rows[0] || null;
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
