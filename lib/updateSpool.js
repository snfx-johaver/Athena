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

function executorStatus(env = process.env, now = Date.now()) {
  if (!env.ATHENA_UPDATE_REQUEST_DIR || !env.ATHENA_UPDATE_STATUS_DIR) {
    return { available: false, reason: 'Host updater unavailable: request/status mounts are not configured' };
  }
  const heartbeat = readJson(path.join(env.ATHENA_UPDATE_STATUS_DIR, 'executor.json'));
  const age = now - Date.parse(heartbeat?.checkedAt);
  const available = heartbeat?.ready === true && age >= 0 && age < 90000;
  const installed = available ? heartbeat.installed ?? null : null;
  if (installed !== null && (!/^\d+\.\d+\.\d+$/.test(installed.version || '')
      || !/^sha256:[a-f0-9]{64}$/.test(installed.image || '')
      || (installed.sourceRevision !== null && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(installed.sourceRevision || '')))) {
    throw new Error('Invalid installed deployment identity');
  }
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
          || !['APP_STATE_UNVERIFIABLE', 'NATIVE_INVENTORY_UNVERIFIABLE', 'PRESERVED_SERVICE_DRIFT',
            'NATIVE_TASK_UNCORRELATED']
            .includes(rawReadiness.reasonCodes[0])) {
        throw new Error('Invalid unavailable app deployment readiness snapshot');
      }
      if (rawReadiness.unresolvedTasks !== undefined
          && (!Array.isArray(rawReadiness.unresolvedTasks)
            || rawReadiness.unresolvedTasks.some(item => !item
              || !/^[0-9a-f-]{36}$/i.test(item.id)
              || !/^[a-z_]{1,80}$/.test(item.reason)))) {
        throw new Error('Invalid unresolved native task inventory');
      }
      readiness = {
        schemaVersion: 1, observedAt: rawReadiness.observedAt, evidenceState: 'unavailable',
        decision: 'blocked', reasonCodes: rawReadiness.reasonCodes,
        ...(rawReadiness.unresolvedTasks === undefined ? {} : {
          unresolvedTasks: rawReadiness.unresolvedTasks.map(item => ({ id: item.id, reason: item.reason })),
        }),
      };
    } else {
      const safeCounts = value => value && typeof value === 'object'
        && Object.values(value).every(count => Number.isSafeInteger(count) && count >= 0);
      const maintenanceEvidenceState = rawReadiness.native?.maintenanceEvidenceState || 'complete';
      const unknownCount = rawReadiness.native?.unknownRunCount;
      const unknownSessions = rawReadiness.native?.unknownRunSessions;
      const legacyUnknown = unknownCount === undefined && unknownSessions === undefined;
      if (rawReadiness.evidenceState !== 'complete' || !rawReadiness.native || !rawReadiness.application
          || !['complete', 'unavailable'].includes(maintenanceEvidenceState)
          || ['sessionCount', 'activeRunCount']
            .some(key => !Number.isSafeInteger(rawReadiness.native[key]) || rawReadiness.native[key] < 0)
          || (!legacyUnknown && (!Number.isSafeInteger(unknownCount) || unknownCount < 0
            || !Array.isArray(unknownSessions) || unknownSessions.length !== unknownCount
            || unknownSessions.some(item => !item || typeof item.key !== 'string' || !item.key
              || (item.agentId !== null && typeof item.agentId !== 'string'))))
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
          || (rawReadiness.decision === 'ready' && (rawReadiness.reasonCodes.length || appHazard
            || rawReadiness.native.activeRunCount > 0 || (!legacyUnknown && unknownCount > 0)))
          || (rawReadiness.decision === 'blocked' && rawReadiness.reasonCodes.length === 0)) {
        throw new Error('Inconsistent app deployment readiness snapshot');
      }
      readiness = {
        schemaVersion: 1, observedAt: rawReadiness.observedAt, evidenceState: 'complete',
        decision: rawReadiness.decision, reasonCodes: rawReadiness.reasonCodes,
        native: {
          sessionCount: rawReadiness.native.sessionCount,
          activeRunCount: rawReadiness.native.activeRunCount,
          unknownRunCount: legacyUnknown ? null : unknownCount,
          unknownRunSessions: legacyUnknown ? null
            : unknownSessions.map(item => ({ key: item.key, agentId: item.agentId })),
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
    installed: installed && { version: installed.version, image: installed.image, sourceRevision: installed.sourceRevision },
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

module.exports = { atomicJson, readJson, executorStatus, enqueue };
