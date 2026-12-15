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
      `SELECT coordination FROM frost_model_supervisor WHERE id = 1${lock ? ' FOR UPDATE' : ''}`);
    if (!rows[0]) throw new Error('Task Supervisor schema is unavailable');
    return rows[0].coordination;
  }

  function locked(operation) {
    return transaction(async client => {
      const state = await read(client, true);
      const result = operation(state);
      await client.query('UPDATE frost_model_supervisor SET coordination = $1 WHERE id = 1', [state]);
      return result;
    });
  }

  function entryFor(state, id) {
    return state.background?.id === id ? state.background : state.live[id] || state.waiting[id];
  }

  function observed(state, id) {
    const entry = entryFor(state, id);
    if (!entry) return null;
    const waiting = Object.hasOwn(state.waiting, id);
    return { state: waiting ? 'queued' : 'running', native_source: entry.nativeSource };
  }

  return {
    async snapshot() {
      const state = await read();
      return { live: Object.keys(state.live).length, background: state.background ? 1 : 0,
        queued: Object.keys(state.waiting).length };
    },
    async getAdmission(id) {
      const state = await read();
      return observed(state, id);
    },
    create({ id, priority, nativeSource = null }) {
      return locked(state => {
        if (entryFor(state, id)) throw new Error('Model admission already exists');
        const entries = [...Object.values(state.live), ...Object.values(state.waiting), state.background].filter(Boolean);
        if (nativeSource && entries.some(entry => entry.nativeSource?.requestId === nativeSource.requestId)) {
          const error = new Error('Native model admission already active');
          error.status = 409;
          error.code = 'native_model_admission_already_active';
          throw error;
        }
        state.waiting[id] = { id, priority, nativeSource };
      });
    },
    admit(id) {
      return locked(state => {
        const entry = entryFor(state, id);
        if (!entry) throw new Error('Model admission disappeared');
        if (!state.waiting[id]) return 'running';
        if (entry.priority > 0 && (state.background || Object.keys(state.live).length
            || Object.values(state.waiting).some(other => other.priority < entry.priority))) return 'queued';
        delete state.waiting[id];
        if (entry.priority === 0) state.live[id] = entry;
        else state.background = entry;
        return 'running';
      });
    },
    finish(id) {
      return locked(state => {
        if (!entryFor(state, id)) throw new Error('Model admission disappeared');
        if (state.background?.id === id) state.background = null;
        delete state.live[id];
        delete state.waiting[id];
      });
    },
  };
}

module.exports = { createTaskSupervisorRepository };
