'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { atomicJson, readJson } = require('./updateSpool');
const { DEFINITIONS } = require('./productModules');

function moduleDeploymentReady(env = process.env) {
  if (!env.ATHENA_UPDATE_REQUEST_DIR || !env.ATHENA_UPDATE_STATUS_DIR) return false;
  const heartbeat = readJson(path.join(env.ATHENA_UPDATE_STATUS_DIR, 'modules', 'executor.json'));
  const age = Date.now() - Date.parse(heartbeat?.checkedAt);
  return heartbeat?.ready === true && age >= 0 && age < 90000;
}

async function requestModuleDeployment(moduleId, action, {
  env = process.env, timeoutMs = 120000, intervalMs = 500,
} = {}) {
  if (!DEFINITIONS.some(item => item.id === moduleId)
      || !['install', 'enable', 'disable', 'uninstall'].includes(action)) throw new TypeError('Invalid module deployment request');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000
      || !Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > 5000) {
    throw new TypeError('Invalid bounded module deployment wait');
  }
  if (!env.ATHENA_UPDATE_REQUEST_DIR || !env.ATHENA_UPDATE_STATUS_DIR) {
    throw new Error('Module deployment operator unavailable: request/status mounts are not configured');
  }
  const id = crypto.randomBytes(16).toString('hex');
  const request = { id, kind: 'module-compose', moduleId, action };
  const requests = path.join(env.ATHENA_UPDATE_REQUEST_DIR, 'modules');
  const statuses = path.join(env.ATHENA_UPDATE_STATUS_DIR, 'modules');
  const statusFile = path.join(env.ATHENA_UPDATE_STATUS_DIR, 'modules', `${id}.json`);
  if (!moduleDeploymentReady(env)) {
    throw new Error('Module deployment operator readiness missing, failed or stale');
  }
  fs.mkdirSync(requests, { recursive: true });
  for (const file of fs.readdirSync(requests)) {
    if (!/^[a-f0-9]{32}\.json$/.test(file)) continue;
    const previous = readJson(path.join(requests, file));
    if (!previous || previous.id !== file.slice(0, -5) || previous.kind !== 'module-compose'
        || !DEFINITIONS.some(item => item.id === previous.moduleId)
        || !['install', 'enable', 'disable', 'uninstall'].includes(previous.action)) {
      throw new Error(`Module deployment request invalid or unknown; inspect ${file} before retrying`);
    }
    if (previous?.moduleId !== moduleId) continue;
    const receipt = readJson(path.join(statuses, file));
    if (!receipt || receipt.id !== previous.id || receipt.kind !== previous.kind
        || receipt.moduleId !== previous.moduleId || receipt.action !== previous.action
        || !['succeeded', 'failed'].includes(receipt.status)) {
      throw new Error(`Module deployment pending or unknown; inspect request ${previous.id} before retrying`);
    }
  }
  atomicJson(path.join(requests, `${id}.json`), request);
  const deadline = Date.now() + timeoutMs;
  do {
    const receipt = readJson(statusFile);
    if (receipt) {
      if (receipt.id !== id || receipt.kind !== request.kind || receipt.moduleId !== moduleId
          || receipt.action !== action || !['running', 'succeeded', 'failed'].includes(receipt.status)) {
        throw new Error(`Module deployment receipt invalid; inspect request ${id} before retrying`);
      }
      if (receipt.status === 'failed') throw new Error(`Module deployment failed; inspect operator request ${id}`);
      if (receipt.status === 'succeeded') return receipt;
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  } while (Date.now() < deadline);
  throw new Error(`Module deployment not confirmed; inspect pending request ${id} before retrying`);
}

module.exports = { requestModuleDeployment, moduleDeploymentReady };
