'use strict';

const { createHash } = require('node:crypto');

class KeeperError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'KeeperError';
    this.status = status;
  }
}

function text(value, name, max = 240) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw new KeeperError(`${name} must be a nonempty string of at most ${max} characters`);
  }
  return value.trim();
}

function uuid(value, name) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new KeeperError(`${name} must be a UUID`);
  }
  return value.toLowerCase();
}

function timestamp(value, name) {
  const parts = typeof value === 'string'
    ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value)
    : null;
  const calendar = parts && new Date(`${parts[1]}-${parts[2]}-${parts[3]}T00:00:00.000Z`);
  if (!parts || !Number.isFinite(Date.parse(value))
      || calendar.toISOString().slice(0, 10) !== value.slice(0, 10)
      || Number(parts[4]) > 23 || Number(parts[5]) > 59 || Number(parts[6]) > 59) {
    throw new KeeperError(`${name} must be an ISO timestamp with timezone`);
  }
  return new Date(value).toISOString();
}

function jsonValue(value) {
  if (value === undefined) throw new KeeperError('value is required');
  let encoded;
  try {
    encoded = JSON.stringify(value, (key, item) => {
      if (typeof item === 'number' && !Number.isFinite(item)
          || ['undefined', 'function', 'symbol', 'bigint'].includes(typeof item)) {
        throw new Error('Non-JSON value');
      }
      return item;
    });
  } catch {
    throw new KeeperError('value must be JSON');
  }
  if (!encoded || Buffer.byteLength(encoded) > 16384) throw new KeeperError('value exceeds 16384 bytes');
  return JSON.parse(encoded);
}

function provenance(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new KeeperError('source is required');
  }
  return {
    source_system: text(input.system, 'source.system', 80),
    source_key: text(input.key, 'source.key'),
  };
}

function expectedRevision(value) {
  if (!Number.isInteger(value) || value < 0 || value >= 2147483647) {
    throw new KeeperError('expected_revision must be an integer from 0 to 2147483646');
  }
  return value;
}

function fingerprint(value) {
  function stable(item) {
    if (Array.isArray(item)) return item.map(stable);
    if (item !== null && typeof item === 'object') {
      return Object.fromEntries(Object.keys(item).sort().map(key => [key, stable(item[key])]));
    }
    return item;
  }
  return createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
}

function observationProjection(row, now = Date.now()) {
  const valid = new Date(row.valid_from).getTime() <= now
    && (row.valid_until === null || new Date(row.valid_until).getTime() > now);
  return {
    ...row,
    knowledge_type: 'remembered_observation',
    validity: row.status === 'retracted' ? 'retracted' : valid ? 'within_validity' : 'outside_validity',
    live: false,
  };
}

function stateProjection(row, now = Date.now()) {
  const current = new Date(row.observed_at).getTime() <= now && new Date(row.expires_at).getTime() > now;
  return { ...row, knowledge_type: 'operational_state', freshness: current ? 'current' : 'stale', live: current };
}

module.exports = {
  KeeperError, text, uuid, timestamp, jsonValue, provenance, expectedRevision,
  fingerprint, observationProjection, stateProjection,
};
