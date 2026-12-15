'use strict';

function createTaskSupervisorRepository(pool) {
  async function transaction(operation) {
    if (typeof pool.connect !== 'function') {
      if (typeof pool.transaction === 'function') return pool.transaction(operation);
      throw new Error('Task Supervisor requires a transactional PostgreSQL pool');
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async function locked(operation) {
    return transaction(async client => {
      // One shared row serializes admission decisions, not model execution.
      const guard = await client.query('SELECT id FROM frost_model_supervisor WHERE id = 1 FOR UPDATE');
      if (!guard.rows.length) throw new Error('Task Supervisor schema is unavailable');
      return operation(client);
    });
  }

  return {
    async snapshot() {
      const { rows } = await pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE priority = 0 AND state IN ('queued','running','cancel_requested','unknown'))::int AS live,
           COUNT(*) FILTER (WHERE priority > 0 AND (state IN ('running','unknown')
             OR state = 'cancel_requested' AND started_at IS NOT NULL))::int AS background,
           COUNT(*) FILTER (WHERE state = 'queued')::int AS queued
         FROM frost_model_admissions WHERE state <> 'finished'`);
      return rows[0];
    },
    async create({ id, priority, requestKey, revision }) {
      return locked(async client => {
        if (requestKey && revision !== undefined) {
          await client.query(
            `UPDATE frost_model_admissions SET state = 'cancel_requested', reason = 'request_superseded'
             WHERE request_key = $1 AND revision IS DISTINCT FROM $2
               AND state IN ('queued', 'running')`,
            [requestKey, String(revision)]);
        }
        await client.query(
          `INSERT INTO frost_model_admissions(id, priority, request_key, revision)
           VALUES ($1, $2, $3, $4)`, [id, priority, requestKey || null, revision === undefined ? null : String(revision)]);
      });
    },
    async admit(id) {
      return locked(async client => {
        const { rows } = await client.query('SELECT * FROM frost_model_admissions WHERE id = $1', [id]);
        const row = rows[0];
        if (!row) throw new Error('Task Supervisor admission disappeared');
        if (row.state !== 'queued') return row.state;
        if (row.priority !== 0) {
          const blockers = await client.query(
            `SELECT id FROM frost_model_admissions
             WHERE id <> $1 AND (
               (priority = 0 AND state IN ('queued','running','cancel_requested','unknown'))
               OR (priority > 0 AND state IN ('running','unknown'))
               OR (priority > 0 AND state = 'cancel_requested' AND started_at IS NOT NULL)
               OR (state = 'queued' AND (priority < $2 OR
                 (priority = $2 AND (created_at, id) <
                   (SELECT created_at, id FROM frost_model_admissions WHERE id = $1))))
             ) LIMIT 1`, [id, row.priority]);
          if (blockers.rows.length) return 'queued';
        }
        await client.query(
          "UPDATE frost_model_admissions SET state = 'running', started_at = clock_timestamp() WHERE id = $1", [id]);
        return 'running';
      });
    },
    async inspect(id) {
      await pool.query(
        `UPDATE frost_model_admissions SET state = 'cancel_requested', reason = 'live_turn_wait_exceeded'
         WHERE id = $1 AND priority > 0 AND state = 'running'
           AND EXISTS (SELECT 1 FROM frost_model_admissions live
             WHERE live.priority = 0 AND live.state = 'running' AND live.ready_at IS NULL
               AND live.started_at < clock_timestamp() - INTERVAL '2 seconds')`, [id]);
      const { rows } = await pool.query('SELECT state, reason FROM frost_model_admissions WHERE id = $1', [id]);
      if (!rows[0]) throw new Error('Task Supervisor admission disappeared');
      return rows[0];
    },
    async ready(id) {
      const { rows } = await pool.query(
        `UPDATE frost_model_admissions SET ready_at = COALESCE(ready_at, clock_timestamp())
         WHERE id = $1 AND state = 'running' RETURNING id`, [id]);
      if (!rows.length) throw new Error('Live admission is no longer running');
    },
    async finish(id, unknown = false) {
      const { rows } = await pool.query(
        `UPDATE frost_model_admissions SET state = $2, completed_at = clock_timestamp()
         WHERE id = $1 RETURNING id`, [id, unknown ? 'unknown' : 'finished']);
      if (!rows.length) throw new Error('Task Supervisor admission disappeared');
    },
  };
}

module.exports = { createTaskSupervisorRepository };
