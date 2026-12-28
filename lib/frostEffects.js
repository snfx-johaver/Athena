'use strict';

const { randomUUID } = require('node:crypto');
const { canonical, argsHash, effectKey } = require('../integrations/openclaw/snfx-calls/effect-key.cjs');

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const APPROVAL_KEYS = ['version', 'receiptId', 'source', 'decision', 'approvedAt', 'actionHash', 'binding'];
const BINDING_KEYS = ['agentId', 'sessionKey', 'sessionId', 'runId', 'toolCallId'];
const OUTBOUND_TOOLS = new Set(['messaging.send', 'twilio.call']);

function validateAudit(audit, tool) {
  if (!OUTBOUND_TOOLS.has(tool)) {
    if (audit !== undefined) throw new Error('Audit metadata is only accepted for outbound effects');
    return null;
  }
  if (!audit || typeof audit !== 'object' || Array.isArray(audit)
      || Object.keys(audit).sort().join(',') !== 'channel,maskedRecipient,workerAgentId'
      || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(audit.workerAgentId || '')
      || !['signal', 'whatsapp', 'voice'].includes(audit.channel)
      || typeof audit.maskedRecipient !== 'string'
      || audit.maskedRecipient.length > 80 || /[\u0000-\u001f\u007f]/.test(audit.maskedRecipient)
      || !audit.maskedRecipient.includes('*') || !/\d{2,4}$/.test(audit.maskedRecipient)
      || tool === 'twilio.call' && audit.channel !== 'voice'
      || tool === 'messaging.send' && audit.channel === 'voice') {
    throw Object.assign(new Error('Valid outbound effect audit metadata is required'), {
      code: 'frost-effect-audit-required',
    });
  }
  return audit;
}

function validateMessagingApprovalReceipt(receipt, input, hash) {
  const keysMatch = (value, expected) => value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
  if (!keysMatch(receipt, APPROVAL_KEYS) || receipt.version !== 1 || !UUID.test(receipt.receiptId || '')
      || receipt.source !== 'openclaw.plugin-approval' || receipt.decision !== 'allow-once'
      || typeof receipt.approvedAt !== 'string' || !Number.isFinite(Date.parse(receipt.approvedAt))
      || !/^[a-f0-9]{64}$/.test(receipt.actionHash || '') || receipt.actionHash !== hash
      || !keysMatch(receipt.binding, BINDING_KEYS)
      || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(receipt.binding.agentId || '')
      || !UUID.test(receipt.binding.sessionId || '') || !UUID.test(receipt.binding.runId || '')
      || receipt.binding.runId !== input.taskId || receipt.binding.toolCallId !== input.toolCallId
      || typeof receipt.binding.sessionKey !== 'string'
      || !receipt.binding.sessionKey.startsWith(`agent:${receipt.binding.agentId}:`)
      || !/^[\x21-\x7e]{1,255}$/.test(receipt.binding.sessionKey)
      || !input.args || typeof input.args !== 'object' || Array.isArray(input.args)
      || argsHash(input.args) !== hash) {
    throw Object.assign(new Error('A matching native allow-once approval receipt is required'), {
      code: 'frost-effect-approval-required',
    });
  }
}

function createFrostEffectsStore(getPool, { widgetOwnerPrincipal } = {}) {
  async function begin(input, widgetApproval = null, startWidgetAttempt = false) {
    if (!input || !input.idempotencyKey || !input.tool) throw new Error('Frost effect key and tool are required');
    if (input.toolCallId !== undefined && (typeof input.taskId !== 'string' || !input.taskId
        || typeof input.toolCallId !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(input.toolCallId))) {
      throw new Error('A valid turn and tool call are required');
    }
    const actionId = input.actionId || randomUUID();
    const hash = input.argsHash || argsHash(input.args || {});
    const guardHash = input.guardArgs === undefined ? null : argsHash(input.guardArgs);
    const audit = validateAudit(input.audit, input.tool);
    if (input.tool === 'messaging.send') {
      if (input.approvalReceipt) {
        validateMessagingApprovalReceipt(input.approvalReceipt, input, hash);
      }
    } else if (input.approvalReceipt !== undefined) {
      throw Object.assign(new Error('This effect does not accept a messaging approval receipt'), {
        code: 'frost-effect-approval-invalid',
      });
    }
    const insert = async client => {
      const { rows } = await client.query(
        `INSERT INTO frost_effects
         (action_id, idempotency_key, task_id, tool, args_hash, guard_hash, tool_call_id, state, attempt_count,
          worker_agent_id, masked_recipient, channel, audit_outcome)
         SELECT $1,$2,$3,$4,$5,$6,$7,'intended',0,$8,$9,$10,CASE WHEN $8::text IS NULL THEN NULL ELSE 'intended' END
         WHERE $6::text IS NULL OR NOT EXISTS (
           SELECT 1 FROM frost_effects
           WHERE task_id IS NOT DISTINCT FROM $3 AND tool = $4 AND guard_hash IS NULL
             AND state IN ('intended', 'attempting', 'unknown')
         )
         ON CONFLICT (idempotency_key) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
         WHERE frost_effects.tool = EXCLUDED.tool AND frost_effects.args_hash = EXCLUDED.args_hash
           AND frost_effects.task_id IS NOT DISTINCT FROM EXCLUDED.task_id
           AND frost_effects.action_id = EXCLUDED.action_id
           AND frost_effects.guard_hash IS NOT DISTINCT FROM EXCLUDED.guard_hash
           AND frost_effects.tool_call_id IS NOT DISTINCT FROM EXCLUDED.tool_call_id
           AND frost_effects.worker_agent_id IS NOT DISTINCT FROM EXCLUDED.worker_agent_id
           AND frost_effects.masked_recipient IS NOT DISTINCT FROM EXCLUDED.masked_recipient
           AND frost_effects.channel IS NOT DISTINCT FROM EXCLUDED.channel
         RETURNING *`,
        [actionId, input.idempotencyKey, input.taskId || null, input.tool, hash, guardHash,
          input.toolCallId || null, audit?.workerAgentId || null, audit?.maskedRecipient || null, audit?.channel || null]
      );
      if (!rows[0]) throw Object.assign(new Error('Effect key does not match the existing action'), {
        code: 'frost-effect-conflict',
      });
      return rows[0];
    };
    try {
      if (widgetApproval) {
        const client = await getPool().connect();
        try {
          await client.query('BEGIN');
          const { lockWidgetReceipt } = require('./frostWidgetReceipts');
          const lockedReceipt = await lockWidgetReceipt(client, widgetApproval, input, widgetOwnerPrincipal);
          if (startWidgetAttempt && widgetApproval.origin.widget === 'calendar') {
            await client.query(`INSERT INTO frost_widget_effect_locks (owner_id, action_type)
              VALUES ($1,'calendar') ON CONFLICT DO NOTHING`, [lockedReceipt.ownerId]);
            const lock = await client.query(`SELECT effect_id FROM frost_widget_effect_locks
              WHERE owner_id=$1 AND action_type='calendar' FOR UPDATE`, [lockedReceipt.ownerId]);
            if (!lock.rows.length) throw Object.assign(new Error('Owner Calendar lock unavailable'), {
              code: 'frost-effect-unresolved',
            });
            const previous = lock.rows[0].effect_id
              ? await client.query('SELECT state FROM frost_effects WHERE action_id=$1', [lock.rows[0].effect_id]) : null;
            if (previous && (!previous.rows.length || ['intended', 'attempting', 'unknown'].includes(previous.rows[0].state))) {
              throw Object.assign(new Error('An owner Calendar action is unresolved'), {
                code: 'frost-effect-unresolved',
              });
            }
          }
          let row = await insert(client);
          if (startWidgetAttempt) {
            const attempted = await client.query(
              `UPDATE frost_effects SET state='attempting', attempt_count=1, updated_at=clock_timestamp()
               WHERE idempotency_key=$1 AND state='intended' AND attempt_count=0 RETURNING *`,
              [input.idempotencyKey]
            );
            if (!attempted.rows[0]) throw Object.assign(new Error('Effect could not be attempted'), {
              code: 'frost-effect-not-runnable',
            });
            row = attempted.rows[0];
            if (widgetApproval.origin.widget === 'calendar') {
              await client.query(`UPDATE frost_widget_effect_locks SET effect_id=$2
                WHERE owner_id=$1 AND action_type='calendar'`, [lockedReceipt.ownerId, actionId]);
            }
          }
          await lockWidgetReceipt(client, widgetApproval, input, widgetOwnerPrincipal);
          const consumed = await client.query(`UPDATE frost_widget_receipts
            SET consumed_at=clock_timestamp(),effect_id=$2
            WHERE id=$1 AND consumed_at IS NULL AND expires_at > clock_timestamp() RETURNING id`,
          [lockedReceipt.id, actionId]);
          if (!consumed.rows.length) throw Object.assign(new Error('Widget receipt unavailable'), {
            code: 'widget-receipt-unavailable',
          });
          await client.query('COMMIT');
          return row;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally { client.release(); }
      }
      if (input.approvalReceipt) {
        const pool = getPool();
        if (typeof pool.connect !== 'function') {
          throw Object.assign(new Error('Transactional persistence is required for approval receipts'), {
            code: 'frost-effect-transaction-required',
          });
        }
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const row = await insert(client);
          const saved = await client.query(`INSERT INTO frost_effect_approval_receipts
            (action_id, receipt_id, receipt) VALUES ($1,$2,$3::jsonb)
            ON CONFLICT (action_id) DO UPDATE SET action_id=EXCLUDED.action_id
            WHERE frost_effect_approval_receipts.receipt_id=EXCLUDED.receipt_id
              AND frost_effect_approval_receipts.receipt=EXCLUDED.receipt
            RETURNING action_id`,
          [actionId, input.approvalReceipt.receiptId, JSON.stringify(input.approvalReceipt)]);
          if (!saved.rows.length) throw Object.assign(new Error('Approval receipt does not match the existing action'), {
            code: 'frost-effect-approval-conflict',
          });
          await client.query('COMMIT');
          return { ...row, approval_receipt: input.approvalReceipt };
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally { client.release(); }
      }
      return await insert(getPool());
    } catch (error) {
      if (error.code === '23505' && error.constraint === 'idx_frost_effects_unresolved_guard') {
        throw Object.assign(new Error('A matching effect is unresolved; reconcile before another attempt'), {
          code: 'frost-effect-unresolved',
        });
      }
      if (error.code === '23505' && error.constraint === 'frost_effect_approval_receipts_receipt_id_key') {
        throw Object.assign(new Error('This approval receipt was already used'), { code: 'frost-effect-approval-reused' });
      }
      if (error.code === '23505' && ['frost_effects_pkey', 'idx_frost_effects_invocation'].includes(error.constraint)) {
        throw Object.assign(new Error('Action ID does not match the existing effect'), { code: 'frost-effect-conflict' });
      }
      throw error;
    }
  }

  async function beginWithWidgetReceipt(input, { request, receipt, origin } = {}, startAttempt = false) {
    const { widgetEffectBinding } = require('./frostWidgetReceipts');
    const action = widgetEffectBinding(input, origin);
    return begin({ actionId: action.actionId, idempotencyKey: action.idempotencyKey, taskId: action.taskId,
      tool: action.tool, args: action.args, ...(action.guardArgs === null ? {} : { guardArgs: action.guardArgs }) },
    { request, receipt: receipt && { ...receipt }, origin: action.origin }, startAttempt);
  }

  async function attempting(idempotencyKey) {
    const pool = getPool();
    const found = await pool.query('SELECT action_id,tool FROM frost_effects WHERE idempotency_key=$1', [idempotencyKey]);
    const tool = found.rows[0]?.tool;
    if (tool === 'twilio.call') {
      throw Object.assign(new Error('A one-use owner call receipt is required before dispatch'), {
        code: 'frost-effect-owner-receipt-required', status: 409,
      });
    }
    if (tool === 'messaging.send') {
      const approval = await pool.query(`SELECT 1 FROM frost_effect_approval_receipts WHERE action_id=$1`,
        [found.rows[0].action_id]);
      if (!approval.rows.length) {
        throw Object.assign(new Error('A one-use owner message receipt is required before dispatch'), {
          code: 'frost-effect-owner-receipt-required', status: 409,
        });
      }
    }
    if (tool === 'messaging.send') {
      if (typeof pool.connect !== 'function') {
        throw Object.assign(new Error('Transactional persistence is required for the messaging rate limit'), {
          code: 'frost-message-rate-limit-unavailable',
        });
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT pg_advisory_xact_lock(hashtext('athena:frost-message-rate-limit'))");
        const existing = await client.query(
          'SELECT state,attempt_count FROM frost_effects WHERE idempotency_key=$1 FOR UPDATE', [idempotencyKey]
        );
        if (existing.rows[0]?.state !== 'intended' || existing.rows[0]?.attempt_count !== 0) {
          await client.query('ROLLBACK');
          await attemptingConflict(pool, idempotencyKey);
        }
        const count = await client.query(
          `SELECT count(*)::int AS count FROM frost_effects
           WHERE tool='messaging.send' AND attempted_at >= clock_timestamp() - interval '1 hour'`
        );
        if (count.rows[0].count >= 20) {
          await client.query('ROLLBACK');
          throw Object.assign(new Error('The outbound messaging rate limit has been reached'), {
            code: 'frost-message-rate-limited',
          });
        }
        const { rows } = await client.query(
          `UPDATE frost_effects
           SET state='attempting', attempt_count=1, attempted_at=clock_timestamp(),
               audit_outcome='attempting', updated_at=clock_timestamp()
           WHERE idempotency_key=$1 AND state='intended' AND attempt_count=0
           RETURNING *`,
          [idempotencyKey]
        );
        if (!rows[0]) {
          await client.query('ROLLBACK');
          await attemptingConflict(pool, idempotencyKey);
        }
        await client.query('COMMIT');
        return rows[0];
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch { /* Preserve the original transaction error. */ }
        throw error;
      } finally { client.release(); }
    }
    const { rows } = await pool.query(
      `UPDATE frost_effects
       SET state = 'attempting', attempt_count = attempt_count + 1,
           attempted_at = clock_timestamp(),
           audit_outcome = CASE WHEN worker_agent_id IS NULL THEN audit_outcome ELSE 'attempting' END,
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

  async function attemptingConflict(pool, idempotencyKey) {
    const existing = await pool.query(
      'SELECT state,attempt_count FROM frost_effects WHERE idempotency_key=$1', [idempotencyKey]
    );
    const row = existing.rows[0];
    if (row?.state === 'unknown') throw Object.assign(new Error('Unknown effects must be reconciled before retry'), {
      code: 'frost-effect-unknown', effect: row,
    });
    if (row?.state === 'succeeded' || row?.state === 'failed') {
      throw Object.assign(new Error('This effect has already been attempted'), {
        code: 'frost-effect-already-attempted', effect: row,
      });
    }
    if (row?.state === 'attempting') throw Object.assign(new Error('Effect attempt is already in progress'), {
      code: 'frost-effect-in-progress', effect: row,
    });
    throw Object.assign(new Error('Effect could not be attempted'), {
      code: 'frost-effect-not-runnable', effect: row,
    });
  }

  async function settle(idempotencyKey, state, { externalRef, lastError, expectedState = 'attempting', auditOutcome } = {}) {
    if (!['attempting', 'succeeded', 'failed', 'unknown'].includes(state)
        || !['attempting', 'unknown'].includes(expectedState)
        || expectedState === 'unknown' && !['succeeded', 'failed', 'unknown'].includes(state)
        || auditOutcome !== undefined && (typeof auditOutcome !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(auditOutcome))) {
      throw new Error('Invalid Frost effect transition');
    }
    const { rows } = await getPool().query(
      `UPDATE frost_effects
       SET state = $2,
           external_ref = COALESCE($3, external_ref),
           last_error = $4,
           audit_outcome = COALESCE($6, CASE WHEN $2 IN ('succeeded','failed','unknown') THEN $2 ELSE audit_outcome END),
           updated_at = clock_timestamp()
       WHERE idempotency_key = $1 AND state = $5 AND attempt_count = 1
       RETURNING *`,
      [idempotencyKey, state, externalRef || null, lastError || null, expectedState, auditOutcome || null]
    );
    if (!rows[0]) throw Object.assign(new Error('Effect state changed before settlement'), {
      code: 'frost-effect-conflict',
    });
    return rows[0];
  }

  async function get(idempotencyKey) {
    const { rows } = await getPool().query(
      `SELECT f.*, r.decision AS manual_resolution FROM frost_effects f
       LEFT JOIN frost_effect_resolutions r ON r.action_id=f.action_id WHERE f.idempotency_key=$1`,
      [idempotencyKey]
    );
    return rows[0] || null;
  }

  async function listUnknown(tool = null) {
    const { rows } = await getPool().query(
      `SELECT * FROM frost_effects
       WHERE state = 'unknown' AND ($1::text IS NULL OR tool = $1)
       ORDER BY updated_at ASC LIMIT 500`, [tool]
    );
    return rows;
  }

  async function reconcile(idempotencyKey, resolver) {
    if (typeof resolver !== 'function') throw new Error('Frost effect reconciliation resolver is required');
    const row = await get(idempotencyKey);
    if (!row) return null;
    if (!['attempting', 'unknown'].includes(row.state)) return row;
    const result = await resolver(row);
    if (result === null) return row;
    if (!result || typeof result !== 'object' || typeof result.confirmed !== 'boolean') {
      throw new Error('Frost effect reconciliation returned invalid evidence');
    }
    if (!result.confirmed) return row;
    if (!['succeeded', 'failed'].includes(result.state) || !result.externalRef) {
      throw new Error('Frost effect reconciliation returned invalid terminal evidence');
    }
    return settle(idempotencyKey, result.state, {
      externalRef: result.externalRef,
      lastError: result.lastError || null,
      expectedState: row.state,
    });
  }

  return { begin: input => begin(input), beginWithWidgetReceipt,
    beginWidgetAttempt: (input, approval) => beginWithWidgetReceipt(input, approval, true),
    attempting, settle, get, listUnknown, reconcile };
}

async function beginFrostEffectAttempt(store, { actionId, taskId, tool, args, guardArgs }) {
  if (!store || typeof store.begin !== 'function' || typeof store.attempting !== 'function'
      || typeof store.settle !== 'function' || typeof actionId !== 'string' || !actionId
      || typeof taskId !== 'string' || !taskId || typeof tool !== 'string' || !tool) {
    throw Object.assign(new Error('A valid effects ledger and action identity are required'), {
      code: 'frost-effect-ledger-required',
    });
  }
  const idempotencyKey = effectKey({ taskId: actionId, step: tool, args });
  await store.begin({ actionId, idempotencyKey, taskId, tool, args, guardArgs });
  await store.attempting(idempotencyKey);
  return idempotencyKey;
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

module.exports = { canonical, argsHash, effectKey, createFrostEffectsStore, beginFrostEffectAttempt, createFrostEffectBridge };
