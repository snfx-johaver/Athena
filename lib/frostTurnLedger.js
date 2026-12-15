'use strict';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EVENTS = new Set(['end-of-speech', 'playback-started', 'playback-ended', 'playback-error']);

function createFrostTurnLedger(pool) {
  return {
    async record(owner, input) {
      if (!UUID.test(input?.turnId || '') || !EVENTS.has(input.event)
          || !['ack', 'answer'].includes(input.item)
          || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(input.audioItemId || '')
          || !Number.isFinite(input.elapsedMs) || input.elapsedMs < 0
          || input.elapsedMs > 3600000 || !Number.isFinite(Date.parse(input.at))) {
        throw Object.assign(new Error('Invalid original-turn audio event'), { status: 400 });
      }
      const clientAt = new Date(input.at).toISOString();
      await pool.query(
        `WITH turn AS (
           INSERT INTO frost_voice_turns(owner, turn_id, end_of_speech_at)
           VALUES ($1, $2, $3::timestamptz - $4 * INTERVAL '1 millisecond')
           ON CONFLICT (owner, turn_id) DO NOTHING
         ), event AS (
           INSERT INTO frost_voice_events(owner, turn_id, audio_item_id, item, event, client_at, elapsed_ms)
           VALUES ($1, $2, $5, $6, $7, $3, $4)
           ON CONFLICT DO NOTHING RETURNING *
         )
         UPDATE frost_agent_tasks SET lifecycle_state = 'acknowledged'
         WHERE owner = $1 AND correlation_id = $2::text AND lifecycle_state = 'received'
           AND EXISTS (SELECT 1 FROM event WHERE item = 'ack' AND event = 'playback-ended')`,
        [owner, input.turnId, clientAt, input.elapsedMs, input.audioItemId, input.item, input.event]);
      console.log('[Frost] audio event', JSON.stringify({ turnId: input.turnId,
        audioItemId: input.audioItemId, item: input.item, event: input.event,
        at: clientAt, elapsedMs: input.elapsedMs }));
    },

    async read(owner, turnId) {
      if (!UUID.test(turnId || '')) throw Object.assign(new Error('Invalid turn ID'), { status: 400 });
      const { rows } = await pool.query(
        `SELECT v.turn_id, v.end_of_speech_at, v.reconciliation_required,
                t.id AS task_id, COALESCE(t.lifecycle_state, CASE
                  WHEN v.reconciliation_required THEN 'needs_reconciliation'
                  WHEN EXISTS (SELECT 1 FROM frost_voice_events a
                    WHERE a.owner = v.owner AND a.turn_id = v.turn_id
                      AND a.item = 'ack' AND a.event = 'playback-ended')
                    THEN 'acknowledged' ELSE 'received' END) AS lifecycle_state, t.verified_result,
                COALESCE((SELECT jsonb_agg(e ORDER BY e.elapsed_ms, e.id)
                  FROM frost_voice_events e WHERE e.owner = v.owner AND e.turn_id = v.turn_id), '[]'::jsonb) AS audio
         FROM frost_voice_turns v LEFT JOIN frost_agent_tasks t
           ON t.owner = v.owner AND t.correlation_id = v.turn_id::text
         WHERE v.owner = $1 AND v.turn_id = $2`, [owner, turnId]);
      return rows[0] || null;
    },

    async reconcileRestart() {
      // Observation-only recovery: never dispatch a turn or repeat an effect.
      await pool.query(
        `UPDATE frost_agent_tasks SET lifecycle_state = 'needs_reconciliation'
         WHERE lifecycle_state IN ('received','acknowledged','running','awaiting_result');
         UPDATE frost_voice_turns v SET reconciliation_required = TRUE
         WHERE NOT EXISTS (SELECT 1 FROM frost_agent_tasks t
           WHERE t.owner = v.owner AND t.correlation_id = v.turn_id::text
             AND t.lifecycle_state IN ('completed','failed','cancelled'))`);
    },
  };
}

module.exports = { createFrostTurnLedger };
