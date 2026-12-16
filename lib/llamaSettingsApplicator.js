'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { migrateLlamaBundle } = require('./llamaSettingsMigration');

const digest = value => createHash('sha256').update(value).digest('hex');

// The deployment owner must stop both writers before invoking this applicator.
async function applyLlamaBundle({ sourceText, plan, expectedSourceSha256, client,
  openclawPath, cronPath, backupDirectory, servicesStopped }) {
  if (servicesStopped !== true || !Buffer.isBuffer(sourceText)
      || digest(sourceText) !== expectedSourceSha256
      || ![openclawPath, cronPath, backupDirectory].every(value => typeof value === 'string' && path.isAbsolute(value))
      || new Set([openclawPath, cronPath, backupDirectory].map(value => path.resolve(value).toLowerCase())).size !== 3) {
    throw new Error('llama_migration_apply_precondition_failed');
  }
  const source = JSON.parse(sourceText);
  const result = migrateLlamaBundle(source, plan);
  const files = [
    { path: openclawPath, before: source.openclaw, after: result.bundle.openclaw, name: 'openclaw.json' },
    { path: cronPath, before: source.cron, after: result.bundle.cron, name: 'cron.json' },
  ];
  for (const file of files) {
    if (!fs.lstatSync(file.path).isFile()) throw new Error('llama_migration_target_not_regular');
    file.original = fs.readFileSync(file.path);
    if (!isDeepStrictEqual(JSON.parse(file.original), file.before)) throw new Error('llama_migration_target_changed');
    file.candidate = Buffer.from(JSON.stringify(file.after, null, 2) + '\n');
    file.stage = file.path + '.' + randomUUID() + '.tmp';
    file.written = false;
  }
  let transaction = false;
  let committing = false;
  let committed = false;
  const locks = [];
  try {
    for (const file of files) {
      const lock = file.path + '.llama-migration.lock';
      fs.writeFileSync(lock, '', { flag: 'wx', mode: 0o600 });
      locks.push(lock);
    }
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    transaction = true;
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL statement_timeout = '15s'");
    const changedRows = [];
    for (let index = 0; index < source.databaseRows.length; index++) {
      const row = source.databaseRows[index];
      const after = result.bundle.databaseRows[index];
      if (!(row.scope === 'system' && row.setting_key === 'settings'
          || row.scope === 'secrets' && row.setting_key === 'integrations')) {
        if (isDeepStrictEqual(row, after)) continue;
        throw new Error('llama_migration_database_scope_invalid');
      }
      const current = await client.query(
        'SELECT value FROM instance_settings WHERE scope = $1 AND setting_key = $2 FOR UPDATE',
        [row.scope, row.setting_key]);
      if (current.rows.length !== 1 || !isDeepStrictEqual(current.rows[0].value, row.value)) {
        throw new Error('llama_migration_database_changed');
      }
      if (!isDeepStrictEqual(row, after)) changedRows.push(after);
    }
    for (const file of files) {
      if (!fs.readFileSync(file.path).equals(file.original)) throw new Error('llama_migration_target_changed');
    }
    if (!result.changed) {
      await client.query('ROLLBACK');
      transaction = false;
      return { changed: false, persistenceApplied: false, runtimeActivated: false, verified: true };
    }
    fs.mkdirSync(backupDirectory, { mode: 0o700 });
    fs.writeFileSync(path.join(backupDirectory, 'source.json'), sourceText, { flag: 'wx', mode: 0o600 });
    for (const file of files) {
      fs.writeFileSync(path.join(backupDirectory, file.name), file.original, { flag: 'wx', mode: 0o600 });
      fs.writeFileSync(file.stage, file.candidate, { flag: 'wx', mode: 0o600 });
    }
    for (const row of changedRows) {
      const updated = await client.query(
        'UPDATE instance_settings SET value = $3::jsonb, updated_at = NOW(), updated_by = $4 WHERE scope = $1 AND setting_key = $2',
        [row.scope, row.setting_key, JSON.stringify(row.value), 'llama-settings-migration']);
      if (updated.rowCount !== 1) throw new Error('llama_migration_database_write_failed');
    }
    for (const file of files) {
      if (!fs.readFileSync(file.path).equals(file.original)) throw new Error('llama_migration_target_changed');
      fs.renameSync(file.stage, file.path);
      file.written = true;
      if (!fs.readFileSync(file.path).equals(file.candidate)) throw new Error('llama_migration_file_write_failed');
    }
    committing = true;
    await client.query('COMMIT');
    transaction = false;
    committed = true;
    committing = false;
    for (const row of result.bundle.databaseRows.filter(row => row.scope === 'system' && row.setting_key === 'settings'
        || row.scope === 'secrets' && row.setting_key === 'integrations')) {
      const current = await client.query('SELECT value FROM instance_settings WHERE scope = $1 AND setting_key = $2',
        [row.scope, row.setting_key]);
      if (current.rows.length !== 1 || !isDeepStrictEqual(current.rows[0].value, row.value)) {
        throw new Error('llama_migration_database_readback_failed');
      }
    }
    for (const file of files) {
      if (!fs.readFileSync(file.path).equals(file.candidate)) throw new Error('llama_migration_file_readback_failed');
    }
    return { changed: true, persistenceApplied: true, runtimeActivated: false, verified: true,
      sourceSha256: expectedSourceSha256, candidateSha256: digest(JSON.stringify(result.bundle)) };
  } catch (error) {
    if (committed) throw new Error('llama_migration_postcommit_verification_failed_backup_preserved', { cause: error });
    if (committing) throw new Error('llama_migration_commit_uncertain_backup_preserved', { cause: error });
    const failures = [error];
    if (transaction) {
      try { await client.query('ROLLBACK'); } catch (failure) { failures.push(failure); }
    }
    for (const file of files.filter(entry => entry.written).reverse()) {
      try {
        if (!fs.readFileSync(file.path).equals(file.candidate)) throw new Error('llama_migration_rollback_target_changed');
        fs.writeFileSync(file.stage, file.original, { flag: 'wx', mode: 0o600 });
        fs.renameSync(file.stage, file.path);
        if (!fs.readFileSync(file.path).equals(file.original)) throw new Error('llama_migration_rollback_failed');
      } catch (failure) { failures.push(failure); }
    }
    if (failures.length > 1) throw new AggregateError(failures, 'llama_migration_rollback_incomplete_backup_preserved');
    throw error;
  } finally {
    for (const file of files) if (fs.existsSync(file.stage)) fs.unlinkSync(file.stage);
    for (const lock of locks) fs.unlinkSync(lock);
  }
}

module.exports = { applyLlamaBundle };
