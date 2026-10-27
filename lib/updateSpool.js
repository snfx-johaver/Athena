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
  return {
    available,
    reason: available ? null : 'Host updater unavailable: preflight missing, failed or stale',
    operation: readJson(path.join(env.ATHENA_UPDATE_STATUS_DIR, 'operation.json')),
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
