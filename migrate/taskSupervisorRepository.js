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

  async function read(client = pool, lock = false) {
    const { rows } = await client.query(
      `SELECT coordination, EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS now
       FROM frost_model_supervisor WHERE id = 1${lock ? ' FOR UPDATE' : ''}`);
    if (!rows[0]) throw new Error('Task Supervisor schema is unavailable');
    return { state: rows[0].coordination, now: Number(rows[0].now) };
  }

  function locked(operation) {
    return transaction(async client => {
      const { state, now } = await read(client, true);
      const result = operation(state, now);
      await client.query('UPDATE frost_model_supervisor SET coordination = $1 WHERE id = 1', [state]);
      return result;
    });
  }

  function entryFor(state, id) {
    return state.background?.id === id ? state.background : state.live[id] || state.waiting[id];
  }

  function observed(state, now, id) {
    const entry = entryFor(state, id);
    if (!entry) return null;
    const waiting = Object.hasOwn(state.waiting, id);
    const liveWaiting = Object.values(state.live).some(live =>
      live.waitMarker && !live.ready && now - live.startedAt > 2000);
    const cancelled = !waiting && entry.priority > 0 && liveWaiting;
    return { state: cancelled ? 'cancel_requested' : waiting ? 'queued' : 'running',
      reason: cancelled ? 'live_turn_wait_exceeded' : null, native_source: entry.nativeSource };
  }

  return {
    async snapshot() {
      const { state } = await read();
      return { live: Object.keys(state.live).length, background: state.background ? 1 : 0,
        queued: Object.keys(state.waiting).length };
    },
    async getAdmission(id) {
      const { state, now } = await read();
      return observed(state, now, id);
    },
    create({ id, priority, waitMarker = true, nativeSource = null }) {
      return locked((state, now) => {
        if (entryFor(state, id)) throw new Error('Model admission already exists');
        const entries = [...Object.values(state.live), ...Object.values(state.waiting), state.background].filter(Boolean);
        if (nativeSource && entries.some(entry => entry.nativeSource?.requestId === nativeSource.requestId)) {
          const error = new Error('Native model admission already active');
          error.status = 409;
          error.code = 'native_model_admission_already_active';
          throw error;
        }
        state.waiting[id] = { id, priority, createdAt: now, waitMarker, nativeSource };
      });
    },
    admit(id) {
      return locked((state, now) => {
        const entry = entryFor(state, id);
        if (!entry) throw new Error('Model admission disappeared');
        if (!state.waiting[id]) return 'running';
        if (entry.priority > 0 && (state.background || Object.keys(state.live).length
            || Object.values(state.waiting).some(other => other.priority < entry.priority))) return 'queued';
        delete state.waiting[id];
        entry.startedAt = now;
        if (entry.priority === 0) state.live[id] = entry;
        else state.background = entry;
        return 'running';
      });
    },
    async inspect(id) {
      const { state, now } = await read();
      const result = observed(state, now, id);
      if (!result) throw new Error('Model admission disappeared');
      return result;
    },
    ready(id) {
      return locked(state => {
        if (!state.live[id]) throw new Error('Live model admission disappeared');
        state.live[id].ready = true;
      });
    },
    finish(id, unknown = false) {
      return locked(state => {
        if (!entryFor(state, id)) throw new Error('Model admission disappeared');
        // An in-flight token is not a second task ledger. Only an ended model call releases it.
        if (unknown) return;
        if (state.background?.id === id) state.background = null;
        delete state.live[id];
        delete state.waiting[id];
      });
    },
  };
}

module.exports = { createTaskSupervisorRepository };
