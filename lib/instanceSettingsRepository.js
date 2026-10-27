'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_SCHEMA_PATH = path.join(__dirname, '..', 'migrate', '006_instance_settings.sql');

function validateName(value, label) {
  const name = String(value || '');
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name)) {
    throw new TypeError(`Invalid instance setting ${label}`);
  }
  return name;
}

function serializeValue(value) {
  let encoded;
  try {
    encoded = JSON.stringify(value);
  } catch (error) {
    throw new TypeError(`Instance setting value is not JSON serializable: ${error.message}`);
  }
  if (encoded === undefined) throw new TypeError('Instance setting value must be JSON serializable');
  return encoded;
}

function createInstanceSettingsRepository(pool, options = {}) {
  if (!pool || typeof pool.query !== 'function') {
    throw new TypeError('A PostgreSQL-compatible pool is required');
  }

  const schemaPath = options.schemaPath || DEFAULT_SCHEMA_PATH;
  let schemaPromise = null;

  function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = fs.promises.readFile(schemaPath, 'utf8')
        .then((sql) => pool.query(sql))
        .catch((error) => {
          schemaPromise = null;
          throw error;
        });
    }
    return schemaPromise;
  }

  async function get(scope, key) {
    const validScope = validateName(scope, 'scope');
    const validKey = validateName(key, 'key');
    await ensureSchema();
    const result = await pool.query(
      'SELECT value FROM instance_settings WHERE scope = $1 AND setting_key = $2',
      [validScope, validKey],
    );
    return result.rows.length ? result.rows[0].value : null;
  }

  async function set(scope, key, value, updatedBy = null) {
    const validScope = validateName(scope, 'scope');
    const validKey = validateName(key, 'key');
    const encoded = serializeValue(value);
    const actor = updatedBy == null ? null : String(updatedBy).slice(0, 120);
    await ensureSchema();
    const result = await pool.query(
      `INSERT INTO instance_settings (scope, setting_key, value, updated_by)
       VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (scope, setting_key) DO UPDATE SET
         value = EXCLUDED.value,
         updated_at = NOW(),
         updated_by = EXCLUDED.updated_by
       RETURNING value`,
      [validScope, validKey, encoded, actor],
    );
    return result.rows[0].value;
  }

  async function setIfAbsent(scope, key, value, updatedBy = null) {
    const validScope = validateName(scope, 'scope');
    const validKey = validateName(key, 'key');
    const encoded = serializeValue(value);
    const actor = updatedBy == null ? null : String(updatedBy).slice(0, 120);
    await ensureSchema();
    const result = await pool.query(
      `INSERT INTO instance_settings (scope, setting_key, value, updated_by)
       VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (scope, setting_key) DO NOTHING
       RETURNING value`,
      [validScope, validKey, encoded, actor],
    );
    if (result.rows.length) return result.rows[0].value;
    return get(validScope, validKey);
  }

  async function writeMany(entries, updatedBy, ifAbsent) {
    if (!Array.isArray(entries) || entries.length === 0 || entries.length > 100) {
      throw new TypeError('Instance settings batch must contain between 1 and 100 entries');
    }
    const seen = new Set();
    const values = [];
    const parameters = [];
    for (const entry of entries) {
      const scope = validateName(entry && entry.scope, 'scope');
      const key = validateName(entry && entry.key, 'key');
      const compound = `${scope}\u0000${key}`;
      if (seen.has(compound)) throw new TypeError('Instance settings batch contains duplicate keys');
      seen.add(compound);
      const actor = entry.updatedBy == null
        ? (updatedBy == null ? null : String(updatedBy).slice(0, 120))
        : String(entry.updatedBy).slice(0, 120);
      values.push(`($${parameters.length + 1}, $${parameters.length + 2}, $${parameters.length + 3}::jsonb, $${parameters.length + 4})`);
      parameters.push(scope, key, serializeValue(entry.value), actor);
    }
    await ensureSchema();
    const result = await pool.query(
      `INSERT INTO instance_settings (scope, setting_key, value, updated_by)
       VALUES ${values.join(', ')}
       ON CONFLICT (scope, setting_key) ${ifAbsent ? 'DO NOTHING' : `DO UPDATE SET
         value = EXCLUDED.value,
         updated_at = NOW(),
         updated_by = EXCLUDED.updated_by`}
       RETURNING scope, setting_key, value`,
      parameters,
    );
    const written = new Map(result.rows.map((row) => [`${row.scope}\u0000${row.setting_key}`, row.value]));
    const resolved = [];
    for (const entry of entries) {
      const scope = validateName(entry.scope, 'scope');
      const key = validateName(entry.key, 'key');
      const compound = `${scope}\u0000${key}`;
      resolved.push({
        scope,
        key,
        value: written.has(compound) ? written.get(compound) : await get(scope, key),
      });
    }
    return resolved;
  }

  function setMany(entries, updatedBy = null) {
    return writeMany(entries, updatedBy, false);
  }

  function setManyIfAbsent(entries, updatedBy = null) {
    return writeMany(entries, updatedBy, true);
  }

  async function getScope(scope) {
    const validScope = validateName(scope, 'scope');
    await ensureSchema();
    const result = await pool.query(
      'SELECT setting_key, value FROM instance_settings WHERE scope = $1 ORDER BY setting_key',
      [validScope],
    );
    return Object.fromEntries(result.rows.map((row) => [row.setting_key, row.value]));
  }

  return Object.freeze({
    ensureSchema,
    get,
    set,
    setIfAbsent,
    setMany,
    setManyIfAbsent,
    getScope,
  });
}

module.exports = { createInstanceSettingsRepository, validateName, serializeValue };
