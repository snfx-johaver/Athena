'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const KINDS = new Set(['collections', 'overlays']);
const SAFE_JOB_ID = /^[A-Za-z0-9_.-]+$/;
const MAX_LOG_BYTES = 500 * 1024;

function now() {
  return new Date().toISOString();
}

function jobId(kind) {
  return `${new Date().toISOString().replace(/[:.]/g, '-')}-${kind}-${crypto.randomBytes(4).toString('hex')}`;
}

function assertJobId(value) {
  const id = String(value || '');
  if (!SAFE_JOB_ID.test(id)) {
    const error = new Error('Invalid Kometa job ID');
    error.code = 'KOMETA_JOB_INVALID';
    throw error;
  }
  return id;
}

async function atomicJson(filePath, value) {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let handle;
  try {
    handle = await fs.promises.open(temporary, 'wx', 0o600);
    await handle.writeFile(JSON.stringify(value, null, 2) + '\n', 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.promises.rename(temporary, filePath);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await fs.promises.unlink(temporary).catch(() => {});
  }
}

async function create(root, kind, confirmed) {
  if (!KINDS.has(kind)) {
    const error = new Error('Unsupported Kometa job');
    error.code = 'KOMETA_JOB_INVALID';
    throw error;
  }
  if (confirmed !== true) {
    const error = new Error('Explicit confirmation is required');
    error.code = 'KOMETA_JOB_CONFIRMATION';
    throw error;
  }
  const id = jobId(kind);
  const job = {
    id,
    kind,
    command: `${kind}-only`,
    status: 'queued',
    createdAt: now(),
    startedAt: null,
    finishedAt: null,
    exitCode: null,
  };
  await atomicJson(path.join(root, `${id}.json`), job);
  return job;
}

async function read(root, id) {
  const safe = assertJobId(id);
  const filePath = path.join(root, `${safe}.json`);
  const text = await fs.promises.readFile(filePath, 'utf8');
  try {
    return JSON.parse(text);
  } catch {
    const error = new Error('Corrupted Kometa job record');
    error.code = 'KOMETA_JOB_CORRUPT';
    throw error;
  }
}

async function list(root) {
  try {
    const entries = (await fs.promises.readdir(root))
      .filter((name) => name.endsWith('.json') && SAFE_JOB_ID.test(name.slice(0, -5)))
      .sort().reverse().slice(0, 50);
    const jobs = [];
    for (const name of entries) {
      try { jobs.push(await read(root, name.slice(0, -5))); } catch {}
    }
    return jobs;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function cancel(root, id) {
  const job = await read(root, id);
  if (!['queued', 'running'].includes(job.status)) {
    const error = new Error(`Cannot cancel a ${job.status} job`);
    error.code = 'KOMETA_JOB_CONFLICT';
    throw error;
  }
  if (job.status === 'queued') {
    job.status = 'canceled';
    job.finishedAt = now();
    await atomicJson(path.join(root, `${job.id}.json`), job);
  } else {
    await fs.promises.writeFile(path.join(root, `${job.id}.cancel`), now() + '\n', { flag: 'wx' })
      .catch((error) => {
        if (error.code !== 'EEXIST') throw error;
      });
  }
  return { ...job, cancelRequested: job.status === 'running' };
}

async function log(root, id) {
  const job = await read(root, id);
  const filePath = path.join(root, `${job.id}.log`);
  try {
    const handle = await fs.promises.open(filePath, 'r');
    try {
      const stat = await handle.stat();
      const length = Math.min(stat.size, MAX_LOG_BYTES);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, Math.max(0, stat.size - length));
      return {
        ...job,
        log: (stat.size > length ? '[... earlier output truncated ...]\n' : '') +
          buffer.toString('utf8'),
        logTruncated: stat.size > length,
      };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return {
      ...job,
      log: job.status === 'queued'
        ? 'Job is queued. Output appears when the isolated runner starts it.'
        : 'No runner output was recorded.',
      logTruncated: false,
    };
  }
}

module.exports = {
  KINDS,
  MAX_LOG_BYTES,
  SAFE_JOB_ID,
  atomicJson,
  cancel,
  create,
  list,
  log,
  read,
};
