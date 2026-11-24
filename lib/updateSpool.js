'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function atomicJson(file, value, mode = 0o600) {
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  const fd = fs.openSync(temp, 'wx', mode);
  try {
    // Host status must remain app-readable under the worker's private umask.
    fs.fchmodSync(fd, mode);
    fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, file);
  if (process.platform !== 'win32') {
    const dir = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  }
}

function readJson(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 65536) throw new Error('Invalid spool record');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

function assertMigrationReady(root, migrationId) {
  const file = path.join(root, 'recovery', 'review-migration.json');
  const migration = readJson(file);
  if (!migration) return;
  const stat = fs.lstatSync(file);
  if (migration.schemaVersion !== 1 || !/^[a-f0-9-]{36}$/.test(migration.id)
      || !/^[a-f0-9]{64}$/.test(migration.planHash)
      || migration.plan !== path.join(root, 'recovery', `review-migration-${migration.id}`, 'plan.json')
      || !/^[a-f0-9]{64}$/.test(migration.anchorId)
      || !['anchor_created', 'queued', 'validating', 'preserving', 'operator_replacement',
        'publishing_review', 'needs_checkpoint', 'failed_unknown', 'recovery_queued', 'ready'].includes(migration.phase)
      || (migration.phase !== 'anchor_created' && !/^[a-f0-9]{64}$/.test(migration.writerId))
      || stat.isSymbolicLink()
      || (process.platform === 'linux' && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()))) {
    throw new Error('Invalid private migration receipt; operator inspection required');
  }
  if (migration.phase !== 'ready' && migrationId !== migration.id) {
    throw new Error('Existing review migration is unfinished; use its scoped bootstrap recovery context');
  }
}

function executorStatus(env = process.env, now = Date.now()) {
  if (!env.ATHENA_UPDATE_REQUEST_DIR || !env.ATHENA_UPDATE_STATUS_DIR) {
    return { available: false, reason: 'Host updater unavailable: request/status mounts are not configured' };
  }
  const heartbeat = readJson(path.join(env.ATHENA_UPDATE_STATUS_DIR, 'executor.json'));
  const age = now - Date.parse(heartbeat?.checkedAt);
  const available = heartbeat?.ready === true && age >= 0 && age < 90000;
  const rawReadiness = readJson(path.join(env.ATHENA_UPDATE_STATUS_DIR, 'deployment-readiness.json'));
  let readiness = null;
  if (rawReadiness !== null) {
    const counters = ['rootRequests', 'cronRuns', 'sessionMutations', 'terminalPersistence', 'lifecycleWrites'];
    const application = ['activeAppTasks', 'activeNativeTasks', 'correlatedNativeTasks',
      'uncorrelatedNativeTasks', 'activeBoardActions', 'resolvingApprovals',
      'inconsistentRunningRuns', 'activeRunsWithInactiveTasks'];
    if (rawReadiness.schemaVersion !== 1 || !['ready', 'blocked'].includes(rawReadiness.decision)
        || typeof rawReadiness.observedAt !== 'string' || !Number.isFinite(Date.parse(rawReadiness.observedAt))
        || !Array.isArray(rawReadiness.reasonCodes)
        || rawReadiness.reasonCodes.some(code => typeof code !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(code))) {
      throw new Error('Invalid app deployment readiness snapshot');
    }
    if (rawReadiness.evidenceState === 'unavailable') {
      if (rawReadiness.decision !== 'blocked' || rawReadiness.reasonCodes.length !== 1
          || !['APP_STATE_UNVERIFIABLE', 'NATIVE_INVENTORY_UNVERIFIABLE', 'PRESERVED_SERVICE_DRIFT']
            .includes(rawReadiness.reasonCodes[0])) {
        throw new Error('Invalid unavailable app deployment readiness snapshot');
      }
      readiness = {
        schemaVersion: 1, observedAt: rawReadiness.observedAt, evidenceState: 'unavailable',
        decision: 'blocked', reasonCodes: rawReadiness.reasonCodes,
      };
    } else {
      const safeCounts = value => value && typeof value === 'object'
        && Object.values(value).every(count => Number.isSafeInteger(count) && count >= 0);
      const maintenanceEvidenceState = rawReadiness.native?.maintenanceEvidenceState || 'complete';
      if (rawReadiness.evidenceState !== 'complete' || !rawReadiness.native || !rawReadiness.application
          || !['complete', 'unavailable'].includes(maintenanceEvidenceState)
          || ['sessionCount', 'activeRunCount']
            .some(key => !Number.isSafeInteger(rawReadiness.native[key]) || rawReadiness.native[key] < 0)
          || (maintenanceEvidenceState === 'complete'
            && (!safeCounts(rawReadiness.native.activeWork)
              || counters.some(key => !Number.isSafeInteger(rawReadiness.native.activeWork[key])
                || rawReadiness.native.activeWork[key] < 0)
              || ['writeCustodyCount', 'degradedPluginsCount']
                .some(key => !Number.isSafeInteger(rawReadiness.native[key]) || rawReadiness.native[key] < 0)))
          || (maintenanceEvidenceState === 'unavailable'
            && (rawReadiness.native.activeWork !== null
              || rawReadiness.native.writeCustodyCount !== null
              || rawReadiness.native.degradedPluginsCount !== null))
          || application.some(key => !Number.isSafeInteger(rawReadiness.application[key])
            || rawReadiness.application[key] < 0)) {
        throw new Error('Invalid complete app deployment readiness snapshot');
      }
      const state = rawReadiness.application;
      const appHazard = state.activeAppTasks > 0 || state.uncorrelatedNativeTasks > 0
        || state.activeBoardActions > 0 || state.resolvingApprovals > 0
        || state.activeRunsWithInactiveTasks > 0;
      if (state.correlatedNativeTasks + state.uncorrelatedNativeTasks !== state.activeNativeTasks
          || (rawReadiness.decision === 'ready' && (rawReadiness.reasonCodes.length || appHazard))
          || (rawReadiness.decision === 'blocked' && rawReadiness.reasonCodes.length === 0)) {
        throw new Error('Inconsistent app deployment readiness snapshot');
      }
      readiness = {
        schemaVersion: 1, observedAt: rawReadiness.observedAt, evidenceState: 'complete',
        decision: rawReadiness.decision, reasonCodes: rawReadiness.reasonCodes,
        native: {
          sessionCount: rawReadiness.native.sessionCount,
          activeRunCount: rawReadiness.native.activeRunCount,
          maintenanceEvidenceState,
          activeWork: maintenanceEvidenceState === 'complete'
            ? Object.fromEntries(counters.map(key => [key, rawReadiness.native.activeWork[key]])) : null,
          writeCustodyCount: rawReadiness.native.writeCustodyCount,
          degradedPluginsCount: rawReadiness.native.degradedPluginsCount,
        },
        application: Object.fromEntries(application.map(key => [key, rawReadiness.application[key]])),
      };
    }
  }
  return {
    available,
    reason: available ? null : 'Host updater unavailable: preflight missing, failed or stale',
    operation: readJson(path.join(env.ATHENA_UPDATE_STATUS_DIR, 'operation.json')),
    readiness,
  };
}

function enqueue(env, release) {
  const lock = path.join(env.ATHENA_UPDATE_REQUEST_DIR, 'pending.lock');
  try {
    fs.mkdirSync(lock);
  } catch (e) {
    if (e.code === 'EEXIST') throw new Error('An update is already queued or awaiting host recovery');
    throw e;
  }
  const request = { id: crypto.randomUUID(), version: release.version, image: release.image, requestedAt: new Date().toISOString() };
  try {
    atomicJson(path.join(env.ATHENA_UPDATE_REQUEST_DIR, 'pending.json'), request);
  } catch (e) {
    fs.rmdirSync(lock);
    throw e;
  }
  return request;
}

module.exports = { atomicJson, readJson, assertMigrationReady, executorStatus, enqueue };
