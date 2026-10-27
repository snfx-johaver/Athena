const TABLE = 'native_continuity_journal';
const TOMBSTONES = 'native_continuity_session_tombstones';
const MAX_MEMBERS = 128;
const string = value => typeof value === 'string' && value.length > 0
  && value.length <= 1000 && value.trim() === value;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;

function canonical(value, depth = 0) {
  if (depth > 16) throw new Error('Native continuity record is too deep');
  if (Array.isArray(value)) return value.map(item => canonical(item, depth + 1));
  if (object(value)) return Object.fromEntries(Object.keys(value).sort()
    .map(key => [key, canonical(value[key], depth + 1)]));
  if (value === null || typeof value === 'string' || typeof value === 'boolean'
      || typeof value === 'number' && Number.isFinite(value)) return value;
  throw new Error('Invalid native continuity JSON value');
}

const encode = value => JSON.stringify(canonical(value));
const same = (left, right) => encode(left) === encode(right);
const ownerKeys = ['sessionKey', 'sessionId', 'sessionLifecycleRevision', 'agentId'];
const validOwner = owner => object(owner) && ownerKeys.every(key => string(owner[key]));
const ownerValues = owner => ownerKeys.map(key => owner[key]);
const ownerPredicate = 'session_key = ? AND session_id = ? AND lifecycle_revision = ? AND agent_id = ?';

export function createNativeContinuityJournal(isIncognitoSessionKey) {
  if (typeof isIncognitoSessionKey !== 'function') throw new Error('Native privacy classifier required');

  function privateOwner(owner) {
    return validOwner(owner) && isIncognitoSessionKey(owner.sessionKey);
  }

  function requireTransaction(db) {
    if (db.isTransaction !== true) throw new Error('Native continuity requires its owning SQLite transaction');
  }

  function exists(db, table) {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
  }

  function ensure(db) {
    requireTransaction(db);
    db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
      original_run_id TEXT NOT NULL, child_run_id TEXT NOT NULL,
      session_key TEXT NOT NULL, session_id TEXT NOT NULL,
      lifecycle_revision TEXT NOT NULL, agent_id TEXT NOT NULL,
      generation INTEGER NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0),
      status TEXT NOT NULL CHECK (status IN ('selected','admitted','visible','cancelled')),
      payload_json TEXT NOT NULL,
      PRIMARY KEY (original_run_id, child_run_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS native_continuity_child ON ${TABLE}(child_run_id);
    CREATE TABLE IF NOT EXISTS ${TOMBSTONES} (
      session_key TEXT NOT NULL, session_id TEXT NOT NULL,
      lifecycle_revision TEXT NOT NULL, agent_id TEXT NOT NULL,
      PRIMARY KEY (session_key,session_id,lifecycle_revision,agent_id)
    ) STRICT;`);
  }

  function normalize(record, childRunId) {
    if (!string(childRunId) || !object(record) || record.version !== 1 || !string(record.originalRunId)
        || !validOwner(record.requester)
        || !['selected', 'admitted', 'visible', 'cancelled'].includes(record.status)) {
      throw new Error('Invalid native continuity origin');
    }
    const normalized = { version: 1, originalRunId: record.originalRunId,
      requester: Object.fromEntries(ownerKeys.map(key => [key, record.requester[key]])),
      status: record.status };
    const batch = record.batch;
    if (batch !== undefined) {
      if (!object(batch) || !Array.isArray(batch.runIds) || !batch.runIds.length
          || batch.runIds.length > MAX_MEMBERS || !batch.runIds.every(string)
          || new Set(batch.runIds).size !== batch.runIds.length
          || batch.runIds.some((id, index) => index > 0 && batch.runIds[index - 1] >= id)
          || !batch.runIds.includes(childRunId) || batch.runIds.includes(record.originalRunId)
          || !integer(batch.yieldGeneration) || batch.yieldGeneration < 1 || !integer(batch.attempt)) {
        throw new Error('Invalid native continuity batch');
      }
      normalized.batch = { runIds: [...batch.runIds],
        yieldGeneration: batch.yieldGeneration, attempt: batch.attempt };
    } else if (record.status !== 'selected' && record.status !== 'cancelled') {
      throw new Error('Native continuity admission requires its selected batch');
    }
    if (record.admission !== undefined) {
      if (!batch || batch.attempt < 1 || !validOwner(record.admission)
          || !string(record.admission.runId) || record.admission.runId === record.originalRunId
          || batch.runIds.includes(record.admission.runId)
          || ownerKeys.some(key => record.admission[key] !== record.requester[key])) {
        throw new Error('Invalid native continuity admitted identity');
      }
      normalized.admission = { runId: record.admission.runId,
        ...Object.fromEntries(ownerKeys.map(key => [key, record.admission[key]])) };
    }
    if (['admitted', 'visible'].includes(record.status) && !normalized.admission) {
      throw new Error('Native continuity is missing accepted admission');
    }
    if (record.status === 'visible') {
      const receipt = record.terminalReceipt;
      const reply = record.terminalReply;
      if (!object(receipt) || receipt.runId !== normalized.admission.runId
          || receipt.sessionId !== normalized.requester.sessionId
          || receipt.terminalDisposition !== 'visible'
          || !object(reply) || reply.disposition !== 'visible'
          || typeof reply.text !== 'string' || !reply.text.trim() || reply.text.length > 20000
          || encode(receipt).length > 32000) {
        throw new Error('Invalid native continuity finalized receipt');
      }
      normalized.terminalReceipt = canonical(receipt);
      normalized.terminalReply = { disposition: 'visible', text: reply.text };
    } else if (record.terminalReceipt !== undefined || record.terminalReply !== undefined) {
      throw new Error('Non-visible native continuity contains terminal evidence');
    }
    return normalized;
  }

  function cancelled(record) {
    const next = { ...record, status: 'cancelled' };
    delete next.terminalReceipt;
    delete next.terminalReply;
    return next;
  }

  function invalidated(db, requester) {
    return exists(db, TOMBSTONES)
      && Boolean(db.prepare(`SELECT 1 FROM ${TOMBSTONES} WHERE ${ownerPredicate}`)
        .get(...ownerValues(requester)));
  }

  function store(db, childRunId, incoming) {
    ensure(db);
    if (invalidated(db, incoming.requester)) return 'revoked';
    const previousRows = db.prepare(`SELECT * FROM ${TABLE} WHERE original_run_id = ? LIMIT 129`)
      .all(incoming.originalRunId);
    if (previousRows.length > MAX_MEMBERS
        || previousRows.length === MAX_MEMBERS && !previousRows.some(row => row.child_run_id === childRunId)) {
      throw new Error('Native continuity membership limit exceeded');
    }
    const generation = incoming.batch?.yieldGeneration ?? 0;
    const latest = Math.max(-1, ...previousRows.map(row => row.generation));
    if (generation < latest) throw new Error('Stale native continuity generation');
    for (const row of previousRows) {
      if (ownerValues(incoming.requester).some((value, index) => value !== [
        row.session_key, row.session_id, row.lifecycle_revision, row.agent_id,
      ][index])) throw new Error('Native continuity origin changed physical ownership');
      if (row.generation !== generation) continue;
      const previous = JSON.parse(row.payload_json);
      if (previous.batch && (!incoming.batch
          || !same(previous.batch.runIds, incoming.batch.runIds))) {
        throw new Error('Native continuity same-generation batch conflict');
      }
      if (previous.batch && incoming.batch && previous.batch.attempt > incoming.batch.attempt) {
        throw new Error('Stale native continuity attempt');
      }
      if (row.status === 'cancelled') incoming = cancelled(incoming);
      const advancingAttempt = incoming.batch && previous.batch
        && incoming.batch.attempt > previous.batch.attempt;
      if (row.status !== 'cancelled' && incoming.status !== 'cancelled'
          && previous.admission && !advancingAttempt
          && (!incoming.admission || !same(previous.admission, incoming.admission))) {
        throw new Error('Native continuity same-attempt admission conflict');
      }
      if (row.status === 'visible' && incoming.status !== 'cancelled'
          && !same(previous, incoming)) throw new Error('Native continuity finalized evidence changed');
    }
    if (generation > latest) {
      for (const row of previousRows) {
        if (row.status === 'cancelled') continue;
        const payload = cancelled(JSON.parse(row.payload_json));
        db.prepare(`UPDATE ${TABLE} SET status = 'cancelled', payload_json = ?, revision = revision + 1
          WHERE original_run_id = ? AND child_run_id = ?`)
          .run(encode(payload), row.original_run_id, row.child_run_id);
      }
    }
    const previous = previousRows.find(row => row.child_run_id === childRunId);
    const payload = encode(incoming);
    if (previous?.generation === generation && previous.payload_json === payload) return 'unchanged';
    db.prepare(`INSERT INTO ${TABLE}
      (original_run_id,child_run_id,session_key,session_id,lifecycle_revision,agent_id,
       generation,revision,status,payload_json) VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(original_run_id,child_run_id) DO UPDATE SET
      generation=excluded.generation,revision=${TABLE}.revision+1,
      status=excluded.status,payload_json=excluded.payload_json`)
      .run(incoming.originalRunId, childRunId, ...ownerValues(incoming.requester),
        generation, 1, incoming.status, payload);
    return 'archived';
  }

  function fromRow(row) {
    if (typeof row?.payload_json !== 'string' || row.payload_json.length > 100000) {
      throw new Error('Invalid native registry continuity row');
    }
    const parsed = JSON.parse(row.payload_json);
    return parsed?.parentCompletion?.completionTarget === 'parent' ? parsed.parentCompletion : parsed;
  }

  function suppressed(payload) {
    return payload.suppressCompletionDelivery === true || payload.killIntent != null
      || payload.killReconciliation != null;
  }

  function archiveNativeContinuity(db, values, deleteRunIds) {
    requireTransaction(db);
    if (!Array.isArray(values) || !Array.isArray(deleteRunIds)) {
      throw new Error('Native continuity requires exact native registry changes');
    }
    const result = { archived: 0, unchanged: 0, revoked: 0, excluded: 0 };
    const archiveRecord = (runId, record) => { result[store(db, runId, record)]++; };
    for (const row of values) {
      const payload = fromRow(row);
      const record = payload?.nativeContinuity;
      if (record !== undefined) {
        if (privateOwner(record.requester) || privateOwner(record.admission)
            || isIncognitoSessionKey(row.child_session_key)) {
          result.excluded++;
          continue;
        }
        const normalized = normalize(record, row.run_id);
        if (row.requester_session_key !== normalized.requester.sessionKey) {
          throw new Error('Native continuity row has foreign requester');
        }
        archiveRecord(row.run_id, suppressed(payload) ? cancelled(normalized) : normalized);
      }
      if (suppressed(payload) && exists(db, TABLE)) {
        for (const old of db.prepare(`SELECT * FROM ${TABLE} AS journal WHERE child_run_id = ?
          AND generation = (SELECT MAX(generation) FROM ${TABLE} WHERE original_run_id = journal.original_run_id)`)
          .all(row.run_id)) {
          archiveRecord(row.run_id, cancelled(JSON.parse(old.payload_json)));
        }
      }
    }
    for (const runId of deleteRunIds) {
      if (!string(runId)) throw new Error('Invalid native continuity retired run');
      const old = db.prepare('SELECT * FROM subagent_runs WHERE run_id = ?').get(runId);
      if (old) {
        const payload = fromRow(old);
        const known = exists(db, TABLE) && db.prepare(`SELECT 1 FROM ${TABLE}
          WHERE child_run_id = ?`).get(runId);
        if (!known || suppressed(payload)) {
          const nested = archiveNativeContinuity(db, [old], []);
          for (const key of Object.keys(result)) result[key] += nested[key];
        }
      }
      if (!exists(db, TABLE)) continue;
      for (const row of db.prepare(`SELECT * FROM ${TABLE} AS journal WHERE child_run_id = ?
        AND generation = (SELECT MAX(generation) FROM ${TABLE} WHERE original_run_id = journal.original_run_id)`)
        .all(runId)) {
        if (row.status !== 'visible' && row.status !== 'cancelled') {
          archiveRecord(runId, cancelled(JSON.parse(row.payload_json)));
        }
      }
    }
    return result;
  }

  function invalidateNativeContinuity(db, { agentId, generations }) {
    requireTransaction(db);
    if (!string(agentId) || !Array.isArray(generations)) throw new Error('Invalid native lifecycle deletion');
    for (const generation of generations) {
      const owner = { agentId, sessionKey: generation.sessionKey, sessionId: generation.sessionId,
        sessionLifecycleRevision: generation.lifecycleRevision };
      if (privateOwner(owner)) continue;
      if (!string(owner.sessionKey) || !string(owner.sessionId)) {
        throw new Error('Native lifecycle deletion lacks exact physical session');
      }
      if (owner.sessionLifecycleRevision == null) {
        if (exists(db, TABLE)) {
          const stored = db.prepare(`SELECT DISTINCT lifecycle_revision FROM ${TABLE}
            WHERE agent_id = ? AND session_key = ? AND session_id = ?`)
            .all(agentId, owner.sessionKey, owner.sessionId);
          invalidateNativeContinuity(db, { agentId, generations: stored.map(row => ({
            sessionKey: owner.sessionKey, sessionId: owner.sessionId, lifecycleRevision: row.lifecycle_revision,
          })) });
        }
        continue;
      }
      if (!validOwner(owner)) throw new Error('Native lifecycle deletion lacks exact physical generation');
      ensure(db);
      db.prepare(`INSERT OR IGNORE INTO ${TOMBSTONES}
        (session_key,session_id,lifecycle_revision,agent_id) VALUES (?,?,?,?)`).run(...ownerValues(owner));
      db.prepare(`DELETE FROM ${TABLE} WHERE ${ownerPredicate}`).run(...ownerValues(owner));
    }
  }

  function isNativeContinuityCommand(command) {
    return object(command) && command.type === 'subagents.continuity'
      && string(command.runId) && validOwner(command.requester)
      && Object.keys(command).length === 3 && Object.keys(command.requester).length === ownerKeys.length
      && !privateOwner(command.requester);
  }

  function readNativeContinuity(db, command) {
    if (!isNativeContinuityCommand(command)) throw new Error('Invalid native continuity read binding');
    const requester = Object.fromEntries(ownerKeys.map(key => [key, command.requester[key]]));
    const base = { version: 1, originalRunId: command.runId, requester };
    const result = (status, rest = {}) => ({ ok: true, type: command.type,
      continuation: { ...base, status, ...rest } });
    if (!exists(db, TABLE) || invalidated(db, requester)) return result('unavailable');
    function edge(runId) {
      const rows = db.prepare(`SELECT * FROM ${TABLE} WHERE original_run_id = ?
        AND ${ownerPredicate} ORDER BY child_run_id LIMIT 129`).all(runId, ...ownerValues(requester));
      if (rows.length > MAX_MEMBERS) throw new Error('Native continuity membership limit exceeded');
      const generation = Math.max(-1, ...rows.map(row => row.generation));
      const current = rows.filter(row => row.generation === generation);
      if (!current.length) return null;
      if (current.some(row => row.status === 'cancelled')) return { cancelled: true };
      const record = normalize(JSON.parse(current[0].payload_json), current[0].child_run_id);
      if (!record.batch) return { pending: true };
      if (current.length !== record.batch.runIds.length
          || current.some((row, index) => row.child_run_id !== record.batch.runIds[index]
            || row.payload_json !== current[0].payload_json)) return { pending: true };
      return record;
    }
    const lineage = [];
    const seenRuns = new Set([command.runId]);
    const children = new Set();
    let record = edge(command.runId);
    let firstBatch;
    while (record) {
      if (record.cancelled) return result('unavailable');
      firstBatch ??= record.batch;
      if (record.pending || !record.admission) return result('pending', firstBatch ? { batch: firstBatch } : {});
      for (const child of record.batch.runIds) {
        if (seenRuns.has(child) || children.has(child)) return result('unavailable');
        children.add(child);
      }
      const successor = record.admission.runId;
      if (seenRuns.has(successor) || children.has(successor)
          || children.size + seenRuns.size >= MAX_MEMBERS) return result('unavailable');
      seenRuns.add(successor);
      lineage.push({ originalRunId: record.originalRunId, continuationRunId: successor, batch: record.batch });
      const next = edge(successor);
      if (next) {
        record = next;
        continue;
      }
      if (record.status !== 'visible') return result('pending', { batch: firstBatch });
      return result('visible', { batch: firstBatch, continuationRunId: successor, lineage,
        terminalReceipt: record.terminalReceipt, terminalReply: record.terminalReply });
    }
    return result('unavailable');
  }

  return { archiveNativeContinuity, invalidateNativeContinuity,
    isNativeContinuityCommand, readNativeContinuity };
}
