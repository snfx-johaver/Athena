'use strict';

const { validateRouteRecord } = require('./routeRecord');

const SECRET = /-----BEGIN [^-]*PRIVATE KEY-----|\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_.=-]+|\b(?:gh[pousr]_[A-Za-z0-9]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{20,})\b|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b|(?:password|passwd|secret|token|api[_-]?key|credential|authorization|cookie)\s*["']?\s*[:=]\s*["']?[^\s"',;}\]]+|https?:\/\/[^/\s:@]+:[^/\s@]+@/i;

function identifier(value, field, max) {
  if (typeof value !== 'string' || !value.trim() || [...value].length > max || value.includes('\0')) {
    throw new TypeError(`Invalid route record ${field}`);
  }
  return value;
}

function listOptions({ ownerId, sessionId, limit = 30 } = {}) {
  identifier(ownerId, 'owner', 255);
  if (sessionId !== undefined) identifier(sessionId, 'sessionId', 200);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new TypeError('Invalid route record limit');
  }
  return { ownerId, sessionId, limit };
}

function sensitive(value) {
  if (typeof value === 'string') return value.includes('\0') || SECRET.test(value);
  if (value && typeof value === 'object') return Object.values(value).some(sensitive);
  return false;
}

function createRouteRecordStore({ pool }) {
  async function prune() {
    const result = await pool.query(
      "DELETE FROM frost_route_records WHERE received_at <= NOW() - INTERVAL '7 days'",
    );
    return result.rowCount;
  }

  async function save(record, { ownerId } = {}) {
    identifier(ownerId, 'owner', 255);
    validateRouteRecord(record);
    record = JSON.parse(JSON.stringify(record));
    validateRouteRecord(record);
    identifier(record.turnId, 'turnId', 128);
    identifier(record.sessionId, 'sessionId', 200);
    const encoded = JSON.stringify(record);
    if (Buffer.byteLength(encoded) > 65536 || sensitive(record)) {
      throw new TypeError('Route record contains sensitive or oversized data');
    }
    if (record.turnId.startsWith('sample-') || record.sessionId === 'sample-route-session') {
      throw new TypeError('Sample route records cannot be telemetry');
    }
    await prune();
    const { rows } = await pool.query(
      `INSERT INTO frost_route_records (owner_id, turn_id, session_id, started_at, record)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (owner_id, turn_id) DO UPDATE SET record = EXCLUDED.record
       WHERE frost_route_records.session_id = EXCLUDED.session_id
         AND frost_route_records.started_at = EXCLUDED.started_at
         AND array_position(ARRAY['input','thinking','speaking','done'], EXCLUDED.record->>'stage')
           >= array_position(ARRAY['input','thinking','speaking','done'], frost_route_records.record->>'stage')
       RETURNING record`,
      [ownerId, record.turnId, record.sessionId, record.startedAt, encoded],
    );
    if (!rows[0]) throw new Error('Route record identity or lifecycle conflict');
    return rows[0].record;
  }

  async function get(turnId, { ownerId } = {}) {
    identifier(ownerId, 'owner', 255);
    identifier(turnId, 'turnId', 128);
    await prune();
    const { rows } = await pool.query(
      `SELECT record FROM frost_route_records WHERE owner_id = $1 AND turn_id = $2
       AND received_at > NOW() - INTERVAL '7 days'`,
      [ownerId, turnId],
    );
    return rows[0]?.record || null;
  }

  async function list(options) {
    const { ownerId, sessionId, limit } = listOptions(options);
    await prune();
    const { rows } = await pool.query(
      `SELECT record FROM frost_route_records WHERE owner_id = $1
       AND ($2::text IS NULL OR session_id = $2)
       AND received_at > NOW() - INTERVAL '7 days'
       ORDER BY started_at DESC, turn_id DESC LIMIT $3`,
      [ownerId, sessionId ?? null, limit],
    );
    return rows.map(row => row.record);
  }

  return { save, get, list, prune };
}

module.exports = { createRouteRecordStore, identifier, listOptions };
