'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const { createReadStream, createWriteStream, constants } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createBatches, previewEvidence } = require('./batches');
const tracks = require('./tracks');
const { createCatalogue } = require('./catalogue');
const { createBackups } = require('./backups');
const { fileStamp } = require('./metadata');
const { DEFAULT_POLICY, validatePolicy } = require('./policy');
const execute = promisify(execFile);
const ID = /^[a-f0-9]{32}$/;
const OWNER = /^[a-f0-9]{64}$/;
const OPERATIONS = new Set(['transcode', 'compatibility', 'hdr-transcode', 'hdr-to-sdr', 'remux', 'remuxclean', 'dv7-to-p8', 'subtitle-pipeline', 'extract', 'transcribe', 'clean', 'translate', 'sync']);
const ENCODERS = new Set(['transcode', 'compatibility', 'hdr-transcode', 'hdr-to-sdr']);
const SETTLED = new Set(['accepted', 'declined', 'failed', 'canceled']);

function reject(message, status = 400) { return Object.assign(new Error(message), { status }); }
function inside(root, file) {
  const separator = root.includes('\\') ? '\\' : '/';
  return file.startsWith(root.replace(/[\\/]$/, '') + separator);
}
function bind(source, destination, readonly = false) {
  const entry = 'src=' + source;
  return `type=bind,"${entry.replace(/"/g, '""')}",dst=${destination}${readonly ? ',readonly' : ''}`;
}
async function hash(file, onProgress, signal) {
  const result = crypto.createHash('sha256');
  let processed = 0;
  for await (const chunk of createReadStream(file, { signal })) {
    result.update(chunk); processed += chunk.length; onProgress?.(processed);
  }
  return result.digest('hex');
}
async function atomic(file, value) {
  const temporary = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  const handle = await fs.open(temporary, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); }
  finally { await handle.close(); }
  for (let attempt = 0; ; attempt++) {
    try { await fs.rename(temporary, file); break; }
    catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 5) throw error;
      await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)));
    }
  }
  await syncDirectory(path.dirname(file));
}
async function syncDirectory(directory) {
  if (process.platform !== 'win32') {
    const handle = await fs.open(directory, 'r');
    try { await handle.sync(); } finally { await handle.close(); }
  }
}
async function regular(file) {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.isSymbolicLink()) throw reject('Source must be a regular, non-symbolic file');
  return info;
}
function project(job) {
  return {
    id: job.id, title: job.title, operation: job.operation, status: job.status, phase: job.phase,
    percent: job.percent ?? null, profile: job.profile, language: job.language, limits: job.limits || null,
    reportedAt: job.progressUpdatedAt || null,
    createdAt: job.createdAt, finishedAt: job.finishedAt || null,
    message: job.message || null,
    acceptanceRefused: job.acceptanceRefused === true,
    result: job.result ? { sourceBytes: job.result.sourceBytes, outputBytes: job.result.outputBytes,
      sourceSha256: job.result.sourceSha256, outputSha256: job.result.outputSha256,
      metrics: job.result.metrics, elapsedSeconds: job.result.elapsedSeconds } : null,
    originalPreserved: true,
  };
}
function configuration(value) {
  if (!value || !Array.isArray(value.roots) || !value.roots.length
      || !value.roots.every(root => ['provider', 'local', 'host'].every(key =>
        typeof root[key] === 'string' && (key === 'local' ? path.isAbsolute(root[key]) : root[key].startsWith('/'))
        && root[key].length > 1 && !root[key].includes(',') && !root[key].split(/[\\/]/).includes('..')))
      || !['state', 'scratch', 'hostScratch', 'models', 'hostModels'].every(key =>
        typeof value[key] === 'string' && (key.startsWith('host') ? value[key].startsWith('/') : path.isAbsolute(value[key])) && value[key].length > 1
        && !value[key].includes(',') && !value[key].split('/').includes('..'))
      || !/^(?:sha256:|[a-zA-Z0-9][a-zA-Z0-9._:/-]*@sha256:)[a-f0-9]{64}$/.test(value.image || '')
      || !['cpu', 'nvenc-1080-sdr'].includes(value.profile)) {
    throw reject('Invalid private media-worker configuration');
  }
  if (value.project !== undefined && !/^athena-[a-z0-9][a-z0-9_-]{0,40}$/.test(value.project)
      || value.icon !== undefined && (typeof value.icon !== 'string' || !value.icon.startsWith('/')
        || /[\0\r\n]/.test(value.icon))) throw reject('Invalid private media deployment identity');
  if (value.roots.some(root => inside(root.local, value.scratch) || root.local === value.scratch
      || inside(root.host, value.hostScratch) || root.host === value.hostScratch)) {
    throw reject('Media scratch must be isolated from original media');
  }
  return value;
}
async function hostMemoryAvailable() {
  const memory = await fs.readFile('/proc/meminfo', 'utf8');
  const match = memory.match(/^MemAvailable:\s+(\d+)\s+kB$/m);
  if (!match) throw reject('Host memory availability could not be established', 503);
  return Number(match[1]) * 1024;
}

function createWorker(rawConfig, { command = execute, launch = spawn, now = () => new Date().toISOString(),
  memoryAvailable = hostMemoryAvailable, clock = () => Number(process.hrtime.bigint() / 1000000n) } = {}) {
  const config = configuration(rawConfig);
  const containerName = (id, inspection = false) => config.project
    ? `${config.project}-media-${inspection ? 'inspect' : 'processor'}-${id}`
    : `athena-media-${inspection ? 'inspect-' : ''}${id}`;
  const labels = component => config.project ? [
    '--label', 'com.docker.compose.project=' + config.project,
    '--label', 'athena.product=athena', '--label', 'athena.component=' + component,
    ...(config.icon ? ['--label', 'net.unraid.docker.icon=' + config.icon] : []),
  ] : [];
  let enabled = process.env.MEDIA_REQUIRE_ENABLE !== 'true';
  function assertEnabled() {
    if (!enabled) throw reject('Media processing is disabled; no new work admitted', 409);
  }
  const records = new Map();
  const remember = job => {
    if (records.size >= 128 && !records.has(job.id)) records.delete(records.keys().next().value);
    records.set(job.id, JSON.stringify(job));
  };
  let active = null, batchPending = () => false, historyGuard = () => null, receiptGeneration = 0;
  let backupGuard = () => 'Batch dependency state is not yet confirmed.', backupReferences = () => true;
  let backupGuardRevision = () => null;
  const backups = createBackups(config, { write: atomic, sync: syncDirectory });
  const inspectionMarker = path.join(config.state, 'inspection.json');
  const catalogue = createCatalogue({ directory: config.state, roots: config.roots,
    probe: inspect, isBusy: () => Boolean(active) || batchPending() });
  const recordPath = id => path.join(config.state, id + '.json');
  async function save(job) { await atomic(recordPath(job.id), job); remember(job); }
  async function read(id) {
    if (!ID.test(id)) throw reject('Invalid job identity');
    if (active?.job?.id === id && records.has(id)) return reported(JSON.parse(records.get(id)));
    const generation = receiptGeneration;
    let job;
    try { job = (await receipt(id)).job; }
    catch (error) { if (error.code === 'ENOENT') throw reject('Job not found', 404); throw error; }
    if (job.id !== id) throw reject('Job receipt identity changed', 409);
    if (generation !== receiptGeneration) return read(id);
    remember(job);
    return job;
  }
  function reported(job) {
    return active?.kind === 'acceptance' && active.job.id === job.id && job.status === 'accepted'
      ? { ...job, status: 'accepting', phase: 'acceptance-finalizing', percent: null } : job;
  }
  async function receipt(id) {
    const file = recordPath(id);
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = fileStamp(await fs.lstat(file, { bigint: true }));
      const text = await fs.readFile(file, 'utf8');
      const after = fileStamp(await fs.lstat(file, { bigint: true }));
      if (JSON.stringify(before) !== JSON.stringify(after)) continue;
      const job = JSON.parse(text);
      if (job.id !== id) throw reject('Job receipt identity changed', 409);
      return { job, stamp: after, revision: crypto.createHash('sha256').update(text).digest('hex') };
    }
    throw reject('Job receipt changed repeatedly; refresh history', 409);
  }
  function historyReason(job, lock) {
    if (active && active !== lock) return 'A media operation or its cleanup is still active. Wait for it to settle.';
    if (!SETTLED.has(job.status)) return job.status === 'review'
      ? 'Held output needs an explicit accept or decline decision.'
      : job.status === 'interrupted' ? 'Interrupted execution or acceptance needs inspection; its outcome is unconfirmed.'
        : 'This job has not settled.';
    if (!Number.isFinite(Date.parse(job.finishedAt))) return 'No confirmed completion time is recorded.';
    if (['failed', 'canceled'].includes(job.status) && job.result) return 'Retained output evidence needs inspection.';
    return historyGuard(job);
  }
  async function receiptInventory() {
    const names = (await fs.readdir(config.state)).filter(name => /^[a-f0-9]{32}\.json$/.test(name)).sort();
    if (names.length > 20000) throw reject('Job receipt inventory exceeds its supported bound; inspect private history', 409);
    const entries = [];
    for (const name of names) entries.push(await receipt(name.slice(0, -5)));
    const revision = crypto.createHash('sha256').update(JSON.stringify(entries.map(entry =>
      [entry.job.id, entry.revision, entry.stamp]))).digest('hex');
    return { entries, revision };
  }
  function backupContext(inventory) {
    return { revision: [inventory.revision, backupGuardRevision()], reason: record => {
      if (active || catalogue.running()) return 'A Media operation or cleanup is active; wait for it to settle.';
      const location = backups.paths(record);
      const dependent = inventory.entries.map(entry => entry.job).find(job =>
        (job.id === record.id && job.status !== 'accepted')
        || job.id !== record.id && (job.source?.provider === record.source || job.source?.local === location.source
          || job.target === location.target) && (!SETTLED.has(job.status)
            || ['failed', 'canceled'].includes(job.status) && job.result));
      return dependent ? 'Unsettled execution, review or acceptance depends on this file. Preserve the original backup.'
        : backupGuard(record);
    } };
  }
  async function backupSnapshot(ids, inventory) {
    inventory ||= await receiptInventory();
    const jobs = new Map(inventory.entries.map(entry => [entry.job.id, entry.job]));
    const context = backupContext(inventory);
    const entries = await Promise.all(ids.map(id => backups.describe(id, jobs.get(id), context)));
    return { entries, revision: backups.revision(entries), inventory };
  }
  async function backupStatuses(ids, inventory) {
    const snapshot = await backupSnapshot([...new Set(ids)], inventory);
    return { backups: snapshot.entries.map(entry => entry.public), revision: snapshot.revision };
  }
  async function listBackups(owner, query = {}) {
    if (!OWNER.test(owner || '')) throw reject('Authenticated operator required', 403);
    if (Object.keys(query).some(key => key !== 'page') || !/^[1-9]\d{0,2}$/.test(query.page || '1')
        || Number(query.page || 1) > 667) throw reject('Choose a valid backup page', 400);
    const { ids, inventory } = await backupSelection(owner);
    const page = Number(query.page || 1);
    const snapshot = await backupSnapshot(ids, inventory);
    const selected = snapshot.entries.slice((page - 1) * 30, page * 30);
    return { backups: selected.map(entry => entry.public), revision: backups.revision(selected),
      allRevision: snapshot.revision, eligibleCount: snapshot.entries.filter(entry => entry.public.eligible).length,
      total: ids.length, page, pageSize: 30 };
  }
  async function backupSelection(owner) {
    if (!OWNER.test(owner || '')) throw reject('Authenticated operator required', 403);
    const inventory = await receiptInventory();
    const ids = [...new Set([...await backups.names(), ...inventory.entries.filter(entry => entry.job.backup)
      .map(entry => entry.job.id)])].sort().reverse();
    if (ids.length > 20000) throw reject('Backup ownership inventory exceeds its supported bound');
    return { ids, inventory };
  }
  async function processorContainers() {
    try {
      const { stdout } = await command('docker', ['container', 'ls', '--all', '--format', '{{json .}}'],
        { timeout: 10000, maxBuffer: 1024 * 1024 });
      if (typeof stdout !== 'string') throw Error('Container inventory missing');
      const rows = stdout.trim() ? stdout.trim().split(/\r?\n/).map(line => JSON.parse(line)) : [];
      if (rows.some(row => !row || !/^[a-f0-9]{12,64}$/.test(row.ID || '') || typeof row.Names !== 'string'
          || !row.Names || typeof row.Labels !== 'string')) throw Error('Container inventory invalid');
      return rows;
    } catch (error) {
      console.error('Media container inventory failed:', error.message);
      throw reject('Processor container inventory could not be confirmed. No cleanup started.', 503);
    }
  }
  async function purgeBackups(input, owner, ids, dependencyGuard) {
    if (!OWNER.test(owner || '')) throw reject('Authenticated operator required', 403);
    if (!input || input.confirm !== true || Object.keys(input).some(key => !['action', 'id', 'revision', 'confirm'].includes(key))
        || !['purge', 'purge-batch', 'purge-all'].includes(input.action)
        || (input.action === 'purge-all' ? input.id !== undefined : !ID.test(input.id || ''))
        || !/^[a-f0-9]{64}$/.test(input.revision || '') || !Array.isArray(ids) || ids.length > 20000
        || ids.some(id => !ID.test(id))) throw reject('Confirm exact backups and their current revision', 400);
    ids = [...new Set(ids)];
    if (input.action === 'purge' && (ids.length !== 1 || ids[0] !== input.id)) throw reject('Select the exact original backup', 400);
    if (active || catalogue.running()) throw reject('A Media operation is active. No backup purge started.');
    const snapshot = await backupSnapshot(ids);
    const revision = input.action === 'purge' ? snapshot.entries[0]?.public.revision : snapshot.revision;
    if (revision !== input.revision) throw reject('Backup or dependency evidence changed. Refresh before purging.');
    const containers = await processorContainers();
    const eligible = snapshot.entries.filter(entry => {
      if (!entry.public.eligible) return false;
      const location = backups.paths(entry.record);
      const related = new Set([entry.record.id, ...snapshot.inventory.entries.filter(({ job }) =>
        job.source?.provider === entry.record.source || job.source?.local === location.source || job.target === location.target)
        .map(({ job }) => job.id)]);
      return !containers.some(row => [...related].some(id => row.Names.split(',').includes(containerName(id))
        || row.Labels.split(',').includes('athena.media.job=' + id)));
    });
    if (!eligible.length) throw reject(snapshot.entries[0]?.public.reason
      || 'No eligible backups. Current dependencies or retained processor containers protect them.');
    if (active || catalogue.running()) throw reject('A Media operation started during inspection. No backup purge started.');
    const lock = { kind: 'backup-purge', abort: new AbortController() };
    const operationId = crypto.randomBytes(16).toString('hex');
    active = lock;
    const prepared = [];
    try {
      if (backups.revision((await backupSnapshot(ids)).entries) !== snapshot.revision) {
        throw reject('Backup evidence changed during container inspection; nothing purged.');
      }
      // The reservation itself changes protection, not the file/revision evidence.
      const guards = await dependencyGuard();
      for (const entry of eligible) prepared.push(await backups.pending(entry, operationId));
      lock.promise = (async () => {
        let settled = false;
        try {
          for (let index = 0; index < prepared.length; index++) {
            const record = prepared[index];
            try {
              lock.abort.signal.throwIfAborted();
              const location = backups.paths(record);
              const receipt = snapshot.inventory.entries.find(entry => entry.job.id === record.id);
              const result = await command('python3', [path.join(__dirname, 'purge-backup.py'), JSON.stringify({
                ...record, directory: location.parent,
                guards: [...guards, await backups.guard(record), ...(receipt
                  ? [{ file: recordPath(record.id), sha256: receipt.revision }] : [])],
              })], { timeout: 3600000, maxBuffer: 4096, signal: lock.abort.signal });
              const value = JSON.parse(result.stdout);
              if (value.purged !== true || value.bytes !== record.originalBytes
                  || value.currentFilesPreserved !== true || value.heldOutputsPreserved !== true) {
                throw reject('No valid backup purge confirmation returned');
              }
              await backups.finish(record);
            } catch (error) {
              console.error('Media backup purge not confirmed:', error.message);
              await backups.finish(record, error);
              for (const remaining of prepared.slice(index + 1)) {
                await backups.unattempted(remaining);
              }
              break;
            }
          }
          settled = true;
        } finally { if (settled && active === lock) active = null; }
      })();
      lock.promise.catch(error => { console.error('Media backup purge persistence failed:', error.message); });
      return { operationId, state: 'checking', selected: prepared.length, protected: ids.length - prepared.length,
        currentFilesPreserved: true, heldOutputsPreserved: true };
    } catch (error) {
      for (const record of prepared) await backups.finish(record, error);
      if (active === lock) active = null;
      throw error;
    }
  }
  async function pruneBackups() {
    await backups.prune(async id => {
      if (backupReferences(id)) return true;
      try { await fs.lstat(recordPath(id)); return true; }
      catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    });
  }
  async function resolveSource(providerPath) {
    if (typeof providerPath !== 'string' || providerPath.length > 2000 || /[\0\r\n]/.test(providerPath)) {
      throw reject('Invalid source path');
    }
    const root = config.roots.filter(item => inside(item.provider, providerPath))
      .sort((a, b) => b.provider.length - a.provider.length)[0];
    if (!root) throw reject('Provider file is outside the configured media roots', 409);
    const relative = providerPath.slice(root.provider.replace(/\/$/, '').length + 1);
    if (relative.split('/').some(part => !part || part === '.' || part === '..')) throw reject('Invalid source path');
    const local = path.join(root.local, relative);
    const actualRoot = await fs.realpath(root.local);
    const actual = await fs.realpath(local);
    if (!inside(actualRoot, actual) || actual !== local) throw reject('Media path contains an unsupported symbolic link');
    await regular(local);
    return { local, host: path.posix.join(root.host, relative), root: actualRoot, provider: providerPath };
  }
  async function gpu() {
    const { stdout } = await command('nvidia-smi', [
      '--query-gpu=memory.free,utilization.encoder', '--format=csv,noheader,nounits',
    ], { timeout: 5000, maxBuffer: 4096 });
    const rows = stdout.trim().split('\n');
    const match = rows.length === 1 && rows[0].match(/^\s*(\d+)\s*,\s*(\d+)\s*$/);
    if (!match) throw reject('Single-GPU capacity evidence unavailable; no work started', 503);
    return { freeMiB: Number(match[1]), encoderPercent: Number(match[2]) };
  }
  async function init() {
    await fs.mkdir(config.state, { recursive: true, mode: 0o700 });
    await fs.mkdir(config.scratch, { recursive: true, mode: 0o700 });
    if (await fs.realpath(config.scratch) !== config.scratch) throw reject('Scratch cannot be a symbolic link');
    try {
      const marker = JSON.parse(await fs.readFile(inspectionMarker, 'utf8'));
      if (!ID.test(marker.id || '')) throw reject('Stored inspection identity changed', 409);
      await command('docker', ['rm', '-f', '-v', containerName(marker.id, true)], { timeout: 20000, maxBuffer: 4096 })
        .catch(error => { if (!String(error.stderr).includes('No such container')) throw error; });
      await fs.unlink(inspectionMarker);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await catalogue.init();
    await backups.init();
    for (const name of await fs.readdir(config.state)) {
      if (!/^[a-f0-9]{32}\.json$/.test(name)) continue;
      const job = await read(name.slice(0, -5));
      if (['running', 'starting', 'canceling', 'accepting'].includes(job.status)) {
        await command('docker', ['rm', '-f', '-v', containerName(job.id)], { timeout: 20000, maxBuffer: 4096 })
          .catch(error => {
            if (!String(error.stderr).includes('No such container')) throw error;
          });
        job.status = 'interrupted';
        job.finishedAt = now();
        job.message = 'Worker restarted. Nothing was resumed; inspect the retained output and any acceptance backup.';
        await save(job);
      }
    }
  }
  async function list(owner, query) {
    if (!/^[a-f0-9]{64}$/.test(owner || '')) throw reject('Authenticated job owner required', 403);
    const inventory = await receiptInventory();
    const jobs = await Promise.all(inventory.entries.map(async ({ job, revision }) => {
      const reason = historyReason(job) || await backupHistoryReason(job);
      return { ...project(reported(job)), history: { removable: !reason, reason, revision } };
    }));
    jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const decorate = async selected => {
      const owned = await backupStatuses(selected.map(job => job.id), inventory);
      return selected.map((job, index) => ({ ...job, backup: owned.backups[index] }));
    };
    if (!query) return decorate(jobs.slice(0, 30));
    if (Object.keys(query).some(key => !['page', 'q', 'status', 'operation'].includes(key))
        || query.q && (typeof query.q !== 'string' || query.q.length > 120)
        || query.status && !['starting', 'running', 'review', 'accepted', 'declined', 'failed', 'canceled', 'interrupted', 'accepting'].includes(query.status)
        || query.operation && !OPERATIONS.has(query.operation) || !/^[1-9]\d{0,2}$/.test(query.page || '1')) {
      throw reject('Choose valid job history filters');
    }
    const selected = jobs.filter(job => (!query.status || job.status === query.status)
      && (!query.operation || job.operation === query.operation)
      && (!query.q || job.id === query.q || job.title.toLowerCase().includes(query.q.toLowerCase())));
    const page = Number(query.page || 1);
    return { jobs: await decorate(selected.slice((page - 1) * 30, page * 30)), total: selected.length, page, pageSize: 30,
      historyRevision: inventory.revision, removableCount: jobs.filter(job => job.history.removable).length };
  }
  async function backupHistoryReason(job, overwriteClean = false) {
    if (!job.backup) return null;
    try {
      const ownership = await backups.read(job.id, job);
      if (overwriteClean && ownership?.state === 'unconfirmed' && ID.test(ownership.operationId || '')) return null;
      return ['pending', 'checking', 'unconfirmed'].includes(ownership?.state)
        ? 'Backup or acceptance completion is unconfirmed; preserve its receipt until inspected.' : null;
    } catch (error) { if (error.status) return error.message; throw error; }
  }
  async function staleHistory(job) {
    const files = [job.source?.local, job.subtitle?.local, job.target, job.backup,
      job.directory && job.result?.output ? path.join(job.directory, job.result.output) : null].filter(Boolean);
    if (!files.length) return false;
    for (const file of files) {
      if (!path.isAbsolute(file) || ![config.scratch, ...config.roots.map(root => root.local)]
        .some(root => inside(root, file))) return false;
      try { await fs.lstat(file); return false; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    // An unavailable mount is not evidence that the referenced files were removed.
    for (const root of config.roots.filter(root => files.some(file => inside(root.local, file)))) {
      if (await fs.realpath(root.local) !== root.local || !(await fs.stat(root.local)).isDirectory()
          || !(await fs.readdir(root.local)).length) return false;
    }
    if (job.backup) {
      try { if ((await fs.readdir(path.dirname(job.backup))).length) return false; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return true;
  }
  async function removeHistory(input, owner, verifyDependencies) {
    if (!/^[a-f0-9]{64}$/.test(owner || '')) throw reject('Authenticated operator required', 403);
    if (!input || input.confirm !== true || Object.keys(input).some(key => !['action', 'id', 'revision', 'confirm'].includes(key))
        || !['remove', 'overwrite-clean', 'clear-finished', 'clear-stale'].includes(input.action) || !/^[a-f0-9]{64}$/.test(input.revision || '')
        || (['remove', 'overwrite-clean'].includes(input.action) ? !ID.test(input.id || '') : input.id !== undefined)) {
      throw reject('Confirm an exact history removal and its current revision');
    }
    if (active || catalogue.running()) throw reject('A media operation, inspection or cleanup is still active. No history removed.', 409);
    const lock = { history: true, abort: new AbortController() };
    active = lock;
    let removed = 0;
    try {
      if (await fs.realpath(config.state) !== config.state) throw reject('Private receipt directory identity changed', 409);
      const before = await receiptInventory();
      const single = ['remove', 'overwrite-clean'].includes(input.action);
      const selected = single ? before.entries.filter(entry => entry.job.id === input.id) : before.entries;
      if (!selected.length && single) throw reject('Job history record not found; refresh history', 409);
      if ((single ? selected[0].revision : before.revision) !== input.revision) {
        throw reject('History changed after confirmation. Refresh before removing records.', 409);
      }
      const candidates = selected.filter(entry => !historyReason(entry.job, lock));
      if (single && !candidates.length) throw reject(historyReason(selected[0].job, lock), 409);
      let protectedCount = selected.length - candidates.length;
      if (candidates.length) {
        // Read-only container evidence: history cleanup never stops a process or clears a lock.
        const containers = await processorContainers();
        const after = await receiptInventory();
        if (before.revision !== after.revision) throw reject('History changed during inspection; no history removed', 409);
        await verifyDependencies();
        for (const entry of candidates) {
          const job = entry.job;
          const reason = historyReason(job, lock)
            || await backupHistoryReason(job, input.action === 'overwrite-clean')
            || (input.action === 'clear-stale' && !await staleHistory(job) ? 'Referenced files are not confirmed gone.' : null)
            || (containers.some(row =>
            row.Names.split(',').includes(containerName(job.id))
            || row.Labels.split(',').includes('athena.media.job=' + job.id))
            ? 'A processor container is still retained for this job. Inspect and settle it separately.' : null);
          if (reason) {
            if (single) throw reject(reason, 409);
            protectedCount++; continue;
          }
          await verifyDependencies();
          lock.abort.signal.throwIfAborted();
          const current = await receipt(job.id);
          if (current.revision !== entry.revision || JSON.stringify(current.stamp) !== JSON.stringify(entry.stamp)) {
            throw reject('History changed during removal; refresh to inspect the remaining records', 409);
          }
          lock.abort.signal.throwIfAborted();
          await backups.capture(job);
          if (input.action === 'clear-stale' && !await staleHistory(job)) {
            protectedCount++; continue;
          }
          const retained = await receipt(job.id);
          if (retained.revision !== entry.revision || JSON.stringify(retained.stamp) !== JSON.stringify(entry.stamp)) {
            throw reject('History changed while preserving backup ownership; nothing further removed.');
          }
          await fs.unlink(recordPath(job.id));
          receiptGeneration++;
          records.delete(job.id);
          removed++;
        }
        await syncDirectory(config.state);
        await pruneBackups();
      }
      return { removed, protected: protectedCount, filesPreserved: true };
    } catch (error) {
      if (removed) {
        console.error('Media history cleanup incomplete:', error.message);
        throw reject(`History cleanup incomplete: ${removed} records removed. Refresh to inspect remaining history. Files were not removed.`, 503);
      }
      throw error;
    } finally { if (active === lock) active = null; }
  }
  async function authorized(id, owner) {
    if (!/^[a-f0-9]{64}$/.test(owner || '')) throw reject('Authenticated operator required', 403);
    return read(id);
  }
  async function pin(providerPath) {
    const source = await resolveSource(providerPath);
    return fileStamp(await fs.lstat(source.local, { bigint: true }));
  }
  async function inspect(providerPath, { signal, refresh = false } = {}) {
    const source = await resolveSource(providerPath);
    const sourcePin = await pin(providerPath);
    const cacheDirectory = path.join(config.state, 'probes');
    const cacheFile = path.join(cacheDirectory, crypto.createHash('sha256').update(providerPath).digest('hex') + '.json');
    try {
      const size = (await fs.stat(cacheFile)).size;
      if (size > 1024 * 1024) throw reject('Stored probe exceeds its evidence bound', 409);
      const cached = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
      if (!refresh && JSON.stringify(cached.sourcePin) === JSON.stringify(sourcePin)) return cached;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (active) throw reject('A media operation is active; inspect after it completes', 409);
    const current = { id: crypto.randomBytes(16).toString('hex'), abort: new AbortController() };
    active = current;
    let cleaned = false, attempted = false;
    try {
      if (await memoryAvailable() < 8 * 1024 ** 3) throw reject('Insufficient memory headroom for media inspection; Frost unchanged', 409);
      await atomic(inspectionMarker, { id: current.id });
      attempted = true;
      const result = await command('docker', ['run', '--rm', '--pull', 'never',
        '--name', containerName(current.id, true), ...labels('media-inspect'), '--network', 'none', '--read-only',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--cpus', '0.5', '--memory', '256m',
        '--pids-limit', '64', '--mount', bind(source.host, '/input/source', true),
        '--entrypoint', 'ffprobe', config.image, '-v', 'error', '-threads', '1', '-show_format', '-show_streams', '-of', 'json', '/input/source'],
      { timeout: 65000, maxBuffer: 1024 * 1024,
        signal: signal ? AbortSignal.any([signal, current.abort.signal]) : current.abort.signal });
      const info = JSON.parse(result.stdout);
      if (!info || !Array.isArray(info.streams) || info.streams.length > 200 || !info.format
          || JSON.stringify(await pin(providerPath)) !== JSON.stringify(sourcePin)) {
        throw reject('File changed or probe evidence is incomplete; no cache was accepted', 409);
      }
      delete info.format.filename;
      const evidence = { sourcePin, checkedAt: now(), info };
      await fs.mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
      await atomic(cacheFile, evidence);
      return evidence;
    } finally {
      if (!attempted) {
        if (active === current) active = null;
      } else try {
        await command('docker', ['rm', '-f', '-v', containerName(current.id, true)], { timeout: 15000, maxBuffer: 4096 });
        cleaned = true;
      } catch (error) {
        if (String(error.stderr).includes('No such container')) cleaned = true;
        else { console.error('Media inspection cleanup failed:', error.message); throw reject('Inspection cleanup not confirmed; further processing is blocked', 503); }
      }
      if (cleaned) {
        await fs.unlink(inspectionMarker);
        if (active === current) active = null;
      }
    }
  }
  async function trackPlan(providerPath, keepLanguages, originalLanguage) {
    const evidence = await inspect(providerPath);
    return { ...tracks.planTracks(evidence.info, keepLanguages, originalLanguage), sourcePin: evidence.sourcePin };
  }
  async function snapshot(file, destination, signal, expected, onProgress) {
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const before = fileStamp(await handle.stat({ bigint: true }));
      const current = fileStamp(await fs.lstat(file, { bigint: true }));
      if (expected && JSON.stringify(before) !== JSON.stringify(expected)) {
        throw reject('Source changed after batch selection; no processing started', 409);
      }
      if (await fs.realpath(file) !== file || before.dev !== current.dev || before.ino !== current.ino) {
        throw reject('Source path changed before snapshot', 409);
      }
      let copied = 0;
      const progress = new Transform({ transform(chunk, _encoding, done) {
        copied += chunk.length; onProgress?.(copied); done(null, chunk);
      } });
      await pipeline(handle.createReadStream({ autoClose: false }), progress,
        createWriteStream(destination, { flags: 'wx', mode: 0o600 }), { signal });
      const after = fileStamp(await handle.stat({ bigint: true }));
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        throw reject('Source changed during snapshot; no processing started', 409);
      }
    } finally { await handle.close(); }
  }
  function validateInput(input, owner) {
    if (!/^[a-f0-9]{64}$/.test(owner || '') || !input || Object.keys(input).some(key => !['source', 'identity', 'subtitle', 'subtitleLanguage', 'sourceLanguage', 'stages', 'keepLanguages', 'originalLanguage', 'title', 'operation', 'language', 'confirm'].includes(key))
        || input.confirm !== true || !OPERATIONS.has(input.operation)
        || !/^[a-z]{2}$/.test(input.language || '') || typeof input.title !== 'string' || input.title.length > 300) {
      throw reject('Invalid confirmed media request');
    }
    require('./policy').validateStages(input.stages, input.operation);
    if (input.operation === 'remuxclean') tracks.keepLanguages(input.keepLanguages);
    else if (input.keepLanguages !== undefined) throw reject('Track policy is only supported for track cleanup');
    if (input.originalLanguage !== undefined && (input.operation !== 'remuxclean' || !/^[a-z]{2}$/.test(input.originalLanguage))) {
      throw reject('Verified original audio policy is only supported for track cleanup');
    }
    if (input.sourceLanguage !== undefined && !/^[a-z]{2}$/.test(input.sourceLanguage)) throw reject('Invalid source language');
    if (input.identity && (!['movie', 'episode', 'file'].includes(input.identity.kind)
        || (input.identity.kind === 'file' ? !/^[a-f0-9]{64}$/.test(input.identity.fileId)
          : !Number.isSafeInteger(input.identity.fileId) || input.identity.fileId <= 0)
        || !Number.isSafeInteger(input.identity.libraryId) || input.identity.libraryId <= 0
        || Object.keys(input.identity).some(key => !['kind', 'fileId', 'libraryId'].includes(key)))) {
      throw reject('Invalid provider file identity');
    }
  }
  async function start(input, owner, expectedSource, expectedTrackPlan, expectedSubtitle, executionPolicy = DEFAULT_POLICY) {
    assertEnabled();
    if (catalogue.running()) throw reject('A read-only inventory scan is active; stop it or wait before processing', 409);
    if (active) throw reject('One media operation is already active; no second job started', 409);
    validateInput(input, owner);
    const policy = validatePolicy(executionPolicy);
    const cleanupPlan = input.operation === 'remuxclean' ? await trackPlan(input.source, input.keepLanguages, input.originalLanguage) : null;
    if (expectedTrackPlan && cleanupPlan?.sha256 !== expectedTrackPlan) throw reject('Track preview changed; no processing started', 409);
    assertEnabled();
    if (active) throw reject('One media operation is already active; no second job started', 409);
    active = { id: crypto.randomBytes(16).toString('hex'), canceled: false, abort: new AbortController() };
    const current = active;
    try {
      const receipts = (await fs.readdir(config.state)).filter(name => /^[a-f0-9]{32}\.json$/.test(name));
      if (receipts.length > 20000) throw reject('Job receipt inventory exceeds its supported bound; inspect private history', 409);
      for (const name of receipts) {
        const previous = await read(name.slice(0, -5));
        if (previous.source.provider === input.source && previous.operation === input.operation
            && ['starting', 'running', 'review', 'accepting', 'interrupted'].includes(previous.status)) {
          throw reject('This file and operation already have an unresolved receipt; review it before starting again', 409);
        }
      }
      const source = await resolveSource(input.source);
      if (await memoryAvailable() < 8 * 1024 ** 3) {
        throw reject('Media not started: less than 8 GiB host memory available. Frost was not changed.', 409);
      }
      const subtitle = input.subtitle ? await resolveSource(input.subtitle) : null;
      if (subtitle && (!/\.srt$/i.test(subtitle.local) || !/^[a-z]{2}$/.test(input.subtitleLanguage || ''))) {
        throw reject('Subtitle sidecar must be a configured-language SRT file');
      }
      const encoding = ['transcode', 'compatibility'].includes(input.operation) && config.profile === 'nvenc-1080-sdr';
      if (encoding) {
        const capacity = await gpu();
        if (capacity.freeMiB < 1280 || capacity.encoderPercent > 0) {
          throw reject('Media not started: need 1280 MiB free GPU memory and an idle encoder. Frost was not changed.', 409);
        }
      }
      const directory = path.join(config.scratch, current.id);
      await fs.mkdir(directory, { mode: 0o700 });
      const capacity = await fs.statfs(config.scratch);
      const sourceInfo = await regular(source.local);
      if (Number(capacity.bavail) * Number(capacity.bsize) < sourceInfo.size * 3 + 2 * 1024 ** 3) {
        throw reject('Insufficient isolated scratch for input, output and safety reserve; original unchanged', 409);
      }
      const target = ENCODERS.has(input.operation) || ['remux', 'remuxclean', 'dv7-to-p8'].includes(input.operation)
        ? source.local : source.local.replace(/\.[^.]+$/, '') + '.' + input.language + '.srt';
      const existing = target === source.local ? null : await fs.lstat(target).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (existing) await regular(target);
      const job = { id: current.id, owner, title: input.title, operation: input.operation, language: input.language,
        profile: encoding ? 'nvenc-1080-sdr' : 'cpu', createdAt: now(), status: 'starting', phase: 'preparing',
        limits: { maxRuntimeHours: policy.maxRuntimeHours, stallMinutes: policy.stallMinutes, inputReadRate: policy.inputReadRate },
        source, expectedSource: expectedSource || cleanupPlan?.sourcePin, trackPlan: cleanupPlan,
        subtitle, expectedSubtitle, subtitleLanguage: input.subtitleLanguage,
        sourceLanguage: input.sourceLanguage, stages: input.stages, directory, target,
        expectedTargetSha256: existing ? await hash(target, undefined, current.abort.signal) : null };
      assertEnabled();
      current.abort.signal.throwIfAborted();
      await save(job);
      current.job = job;
      current.promise = processJob(current);
      current.promise.catch(error => { console.error('Media job persistence/cleanup failed:', error.message); });
      return project(job);
    } catch (error) { active = null; throw error; }
  }
  function dockerArgs(job) {
    const args = ['create', '--pull', 'never', '--name', containerName(job.id), '--label', 'athena.media.job=' + job.id,
      ...labels('media-processor'),
      '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--cpus', '2', '--memory', '6g', '--pids-limit', '128', '--tmpfs', '/tmp:size=256m,noexec,nosuid',
      '--mount', bind(path.posix.join(config.hostScratch, job.id, 'source'), '/input/source', true),
      '--mount', bind(path.posix.join(config.hostScratch, job.id), '/work'),
      '--mount', bind(config.hostModels, '/models', true)];
    if (job.subtitle) args.push('--mount', bind(path.posix.join(config.hostScratch, job.id, 'subtitle.srt'), '/input/subtitle.srt', true),
      '-e', 'MEDIA_SUBTITLE_SOURCE_LANGUAGE=' + job.subtitleLanguage);
    else if (job.sourceLanguage) args.push('-e', 'MEDIA_SUBTITLE_SOURCE_LANGUAGE=' + job.sourceLanguage);
    if (job.stages) args.push('-e', 'MEDIA_SUBTITLE_STAGES=' + JSON.stringify(job.stages));
    args.push('-e', 'MEDIA_MAX_RUNTIME_SECONDS=' + job.limits.maxRuntimeHours * 3600,
      '-e', 'MEDIA_STALL_SECONDS=' + job.limits.stallMinutes * 60,
      '-e', 'MEDIA_INPUT_READ_RATE=' + (job.limits.inputReadRate ?? 2));
    if (job.profile === 'nvenc-1080-sdr') {
      args.push('--gpus', 'device=0', '-e', 'NVIDIA_DRIVER_CAPABILITIES=compute,video,utility');
    }
    args.push(config.image, job.operation, job.language, job.profile);
    return args;
  }
  async function removeContainer(current, timeout = 20000) {
    if (current.containerRemoved) return;
    if (current.removing) return current.removing;
    current.removing = (async () => {
      try {
        return await command('docker', ['rm', '-f', '-v', containerName(current.id)], { timeout, maxBuffer: 4096 });
      } catch (error) {
        if (error.code !== 'EAGAIN') throw error;
        await new Promise(resolve => setTimeout(resolve, 250));
        return command('docker', ['rm', '-f', '-v', containerName(current.id)], { timeout, maxBuffer: 4096 });
      }
    })()
      .catch(error => { if (!String(error.stderr).includes('No such container')) throw error; })
      .then(() => { current.containerRemoved = true; current.containerCreated = false; });
    try { await current.removing; }
    finally { current.removing = null; }
  }
  async function stopContainer(current, reason) {
    if (current.stopping) return current.stopping;
    current.canceled = true;
    current.reason = reason;
    current.abort.abort();
    current.stopping = current.containerCreated ? removeContainer(current, 15000) : Promise.resolve();
    return current.stopping;
  }
  async function processJob(current) {
    const job = current.job;
    let monitor, deadline, diagnostic = 0, pending = '', cleanupFailed = false;
    let checking = null, saving = Promise.resolve();
    let log, verifiedResult, observing = true;
    const finishObserving = () => {
      observing = false;
      clearInterval(monitor); clearTimeout(deadline);
    };
    let lastAdvance = clock();
    const progress = new Map();
    const advance = (phase, processed = 0) => {
      if (!progress.has(phase) || processed > progress.get(phase)) {
        progress.set(phase, processed); lastAdvance = clock();
      }
    };
    const stop = reason => !observing || current.canceled ? Promise.resolve() : stopContainer(current, reason).catch(error => {
      console.error('Media stop failed:', error.message);
    });
    try {
      log = await fs.open(path.join(job.directory, 'worker.log'), 'a', 0o600);
      job.status = 'running';
      job.phase = 'snapshotting-source';
      await save(job);
      if (job.limits.maxRuntimeHours) deadline = setTimeout(() => {
        void stop('Operation reached its configured ' + job.limits.maxRuntimeHours + '-hour deadline');
      }, job.limits.maxRuntimeHours * 3600000);
      monitor = setInterval(() => {
        if (!observing || checking || current.canceled) return;
        checking = (async () => {
          try {
            for (const name of ['audio.wav', 'initial.srt', 'prepared.srt', 'output.mkv', 'output.mp4',
              'output.srt', 'dv7.hevc', 'dv81.hevc', 'timestamps.txt', 'encoded.hevc', 'dolby.hevc',
              'source-rpu.bin', 'output-rpu.bin', 'output-timestamps.txt']) {
              const info = await fs.lstat(path.join(job.directory, name)).catch(error => {
                if (error.code === 'ENOENT') return null;
                throw error;
              });
              if (!observing || current.canceled) return;
              if (info) {
                if (!info.isFile()) throw reject('Invalid scratch progress artifact', 409);
                advance('file:' + name, info.size);
              }
            }
            if (clock() - lastAdvance >= job.limits.stallMinutes * 60000) {
              await stop('No measurable processing progress for ' + job.limits.stallMinutes + ' minutes; only this media job was stopped');
              return;
            }
            const availableMemory = await memoryAvailable();
            if (!observing || current.canceled) return;
            if (availableMemory < 2 * 1024 ** 3) {
              await stop('Host memory reserve fell below 2 GiB; only this media job was stopped');
              return;
            }
            const capacity = await fs.statfs(config.scratch);
            if (!observing || current.canceled) return;
            if (Number(capacity.bavail) * Number(capacity.bsize) < 1024 ** 3) {
              await stop('Private scratch reserve fell below 1 GiB; only this media job was stopped');
              return;
            }
            if (current.containerCreated && job.profile === 'nvenc-1080-sdr') {
              const capacity = await gpu();
              if (!observing || current.canceled) return;
              if (capacity.freeMiB < 768) await stop('GPU reserve fell below 768 MiB; only this media job was stopped');
            }
          } catch (error) {
            console.error('Media capacity observation failed:', error.message);
            await stop('Resource capacity could not be observed; only this media job was stopped');
          }
        })().finally(() => { checking = null; });
      }, job.profile === 'nvenc-1080-sdr' ? 500 : 2000);
      await snapshot(job.source.local, path.join(job.directory, 'source'), current.abort.signal, job.expectedSource,
        copied => advance('snapshotting-source', copied));
      if (job.trackPlan) await atomic(path.join(job.directory, 'track-plan.json'), job.trackPlan);
      if (job.subtitle) await snapshot(job.subtitle.local, path.join(job.directory, 'subtitle.srt'), current.abort.signal, job.expectedSubtitle,
        copied => advance('snapshotting-subtitle', copied));
      current.abort.signal.throwIfAborted();
      if (await memoryAvailable() < 8 * 1024 ** 3) throw reject('Host memory headroom changed; no processor started', 409);
      if (job.profile === 'nvenc-1080-sdr') {
        const capacity = await gpu();
        if (capacity.freeMiB < 1280 || capacity.encoderPercent > 0) {
          throw reject('GPU headroom changed while preparing; no encoder started', 409);
        }
      }
      await command('docker', dockerArgs(job), { timeout: 30000, maxBuffer: 4096 });
      current.containerCreated = true;
      current.abort.signal.throwIfAborted();
      const child = launch('docker', ['start', '--attach', containerName(job.id)],
        { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stderr.on('data', chunk => {
        if (diagnostic < 1024 * 1024) {
          const value = chunk.subarray(0, 1024 * 1024 - diagnostic);
          diagnostic += value.length;
          saving = saving.then(() => log.write(value));
        }
      });
      child.stdout.on('data', chunk => {
        pending += chunk.toString('utf8');
        if (pending.length > 16384) { pending = ''; return; }
        let newline;
        while ((newline = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, newline); pending = pending.slice(newline + 1);
          let value;
          try { value = JSON.parse(line); } catch { continue; }
          if (!/^[a-z-]{1,40}$/.test(value.phase || '')) continue;
          job.phase = value.phase;
          job.progressUpdatedAt = now();
          if (value.processed === undefined) advance(value.phase,
            Number.isFinite(value.percent) && value.percent >= 0 && value.percent <= 100 ? value.percent : 0);
          else if (Number.isSafeInteger(value.processed) && value.processed >= 0) advance(value.phase, value.processed);
          if (typeof value.percent === 'number' && value.percent >= 0 && value.percent <= 100) job.percent = value.percent;
          saving = saving.then(() => save(job));
        }
      });
      const exit = await new Promise((resolve, rejectPromise) => {
        child.once('exit', finishObserving);
        child.once('error', error => { finishObserving(); rejectPromise(error); });
        child.once('close', code => { finishObserving(); resolve(code); });
      });
      if (checking) await checking;
      await saving;
      if (current.canceled) {
        job.status = 'canceled'; job.message = current.reason;
      } else if (exit !== 0) {
        job.status = 'failed'; job.message = 'Processing failed. Original preserved; private diagnostics retained.';
      } else {
        const result = JSON.parse(await fs.readFile(path.join(job.directory, 'result.json'), 'utf8'));
        if (!['output.mkv', 'output.mp4', 'output.srt'].includes(result.output)
            || !/^[a-f0-9]{64}$/.test(result.sourceSha256 || '') || !/^[a-f0-9]{64}$/.test(result.outputSha256 || '')
            || !Number.isSafeInteger(result.outputBytes) || result.outputBytes <= 0) {
          throw reject('Worker returned invalid output evidence');
        }
        const output = path.join(job.directory, result.output);
        if ((await regular(output)).size !== result.outputBytes) throw reject('Output byte count changed');
        if (await hash(output, bytes => advance('validating-output-hash', bytes), current.abort.signal) !== result.outputSha256) {
          throw reject('Output checksum changed');
        }
        current.abort.signal.throwIfAborted();
        verifiedResult = result;
      }
    } catch (error) {
      job.status = current.canceled ? 'canceled' : 'failed';
      job.message = current.canceled ? current.reason : 'Processing or output validation failed. Original preserved.';
      if (!current.canceled) console.error('Media processing failed:', error.message);
    } finally {
      finishObserving();
      if (checking) await checking;
      if (current.stopping) await current.stopping.catch(error => {
        console.error('Media stop attempt failed; final removal must confirm cleanup:', error.message);
      });
      await saving.catch(error => { cleanupFailed = true; console.error('Progress persistence failed:', error.message); });
      if (log) await log.close().catch(error => {
        cleanupFailed = true; console.error('Media diagnostic close failed:', error.message);
      });
      try {
        await removeContainer(current);
      } catch (error) {
        cleanupFailed = true;
        console.error('Media container cleanup failed:', error.message);
      }
      if (!cleanupFailed) for (const name of ['source', 'subtitle.srt', 'audio.wav', 'initial.srt', 'prepared.srt',
        'track-plan.json', 'dv7.hevc', 'dv81.hevc', 'timestamps.txt', 'encoded.hevc', 'dolby.hevc',
        'source-rpu.bin', 'output-rpu.bin', 'output-timestamps.txt']) {
        try { await fs.unlink(path.join(job.directory, name)); }
        catch (error) {
          if (error.code !== 'ENOENT') {
            cleanupFailed = true;
            console.error('Media scratch cleanup failed:', error.message);
          }
        }
      }
      if (cleanupFailed) {
        job.status = 'failed';
        job.message = 'Worker cleanup or persistence not confirmed. Inspect this job before starting another.';
      } else if (current.canceled) {
        job.status = 'canceled'; job.message = current.reason;
      } else if (verifiedResult) {
        job.result = verifiedResult; job.status = 'review'; job.percent = 100;
        job.message = 'Output ready for review, not applied. Preview and explicitly accept or decline.';
      }
      if (job.status !== 'review') delete job.result;
      job.finishedAt = now();
      await save(job);
      if (!cleanupFailed && active === current) active = null;
    }
  }
  async function cancel(id, owner) {
    await authorized(id, owner);
    if (!active || active.id !== id || !active.job || !['running', 'starting'].includes(active.job.status)) {
      throw reject('This job is not currently running', 409);
    }
    const current = active;
    await stopContainer(current, 'Stopped by user; original preserved');
    await current.promise;
    return project(await read(id));
  }
  async function review(id, action, expectedSha256, owner) {
    if (action === 'accept') assertEnabled();
    if (active) throw reject('Another media operation is active', 409);
    const lock = { id, abort: new AbortController() };
    active = lock;
    try {
      const job = await authorized(id, owner);
      if (job.status !== 'review' || !job.result || job.result.outputSha256 !== expectedSha256
          || !['accept', 'decline'].includes(action)) throw reject('Review receipt changed; refresh before deciding', 409);
      if (action === 'decline') {
        if (job.directory !== path.join(config.scratch, job.id)) throw reject('Invalid private output directory');
        await fs.rm(job.directory, { recursive: true });
        job.status = 'declined'; job.message = 'Output discarded. Original unchanged.';
        delete job.acceptanceRefused;
      } else {
        job.status = 'accepting';
        job.phase = 'checking-acceptance';
        job.percent = null;
        job.message = 'Acceptance requested. Checking source and output; installation is not yet confirmed.';
        delete job.acceptanceRefused;
        lock.kind = 'acceptance';
        await save(job);
        lock.job = job;
        lock.promise = acceptReviewed(job, expectedSha256, lock);
        lock.promise.catch(error => { console.error('Media acceptance persistence failed:', error.message); });
        return project(job);
      }
      job.finishedAt = now();
      await save(job);
      return project(job);
    } finally { if (active === lock && lock.kind !== 'acceptance') active = null; }
  }
  async function acceptReviewed(job, expectedSha256, lock) {
    let installationStarted = false, settled = false;
    try {
      lock.abort.signal.throwIfAborted();
      const source = await resolveSource(job.source.provider);
      if (source.local !== job.source.local || await hash(source.local, undefined, lock.abort.signal) !== job.result.sourceSha256) {
        throw reject('Original changed since processing; acceptance refused', 409);
      }
      const target = ENCODERS.has(job.operation) || ['remux', 'remuxclean', 'dv7-to-p8'].includes(job.operation) ? source.local
        : source.local.replace(/\.[^.]+$/, '') + '.' + job.language + '.srt';
      if (job.target !== target || job.directory !== path.join(config.scratch, job.id)) {
        throw reject('Stored destination identity changed', 409);
      }
      const output = path.join(job.directory, job.result.output);
      await regular(output);
      if (await hash(output, undefined, lock.abort.signal) !== expectedSha256) throw reject('Reviewed output changed; acceptance refused', 409);
      const existing = await fs.lstat(job.target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      const replacingSource = job.target === job.source.local;
      if (existing) await regular(job.target);
      const expected = replacingSource ? job.result.sourceSha256 : job.expectedTargetSha256;
      if (Boolean(existing) !== Boolean(replacingSource || expected)
          || existing && await hash(job.target, undefined, lock.abort.signal) !== expected) throw reject('Destination changed; acceptance refused', 409);
      const backup = path.basename(job.target) + '.athena-' + job.id + '.original';
      job.backup = existing ? path.join(path.dirname(job.target), backup, 'original') : null;
      job.phase = 'installing-reviewed-output';
      job.message = 'Installing the reviewed output with an original backup. Wait for confirmed acceptance.';
      await save(job);
      lock.abort.signal.throwIfAborted();
      installationStarted = true;
      const committed = await command('python3', [path.join(__dirname, 'accept.py'), JSON.stringify({
        directory: path.dirname(job.target), source: path.basename(job.source.local),
        target: path.basename(job.target), output, backup,
        sourceSha256: job.result.sourceSha256, outputSha256: expectedSha256, targetSha256: expected,
      })], { timeout: 3600000, maxBuffer: 4096, signal: lock.abort.signal });
      const applied = JSON.parse(committed.stdout);
      if (applied.applied !== true) throw reject('Acceptance not confirmed', 409);
      job.status = 'accepted';
      job.phase = 'accepted';
      job.percent = 100;
      job.finishedAt = now();
      await backups.capture(job, 'pending', applied.verifiedStamps);
      job.message = existing ? 'Reviewed output applied. Previous file retained beside it as a private backup.'
        : 'Reviewed subtitle sidecar saved. Original video unchanged.';
      await save(job);
      await backups.confirm(job.id);
      await fs.unlink(output);
      settled = true;
    } catch (error) {
      console.error('Media acceptance not confirmed:', error.message);
      if (!installationStarted) {
        job.status = 'review';
        job.phase = 'review';
        job.percent = 100;
        job.acceptanceRefused = true;
        job.message = 'Acceptance refused before installation. Original and held output unchanged. '
          + (error.status ? error.message : 'Inspect private diagnostics before a new decision.');
      } else {
        job.status = 'interrupted';
        job.phase = 'acceptance-unconfirmed';
        job.percent = null;
        job.message = 'Acceptance not confirmed. Installation may have completed; inspect the target, backup and retained output before any new decision. Nothing will be replayed.';
      }
      job.finishedAt = now();
      await save(job);
      settled = true;
    } finally { if (settled && active === lock) active = null; }
  }
  async function preview(id, owner, expectedSha256) {
    const job = await authorized(id, owner);
    if (job.status !== 'review' || !job.result) throw reject('No retained review output', 409);
    if (expectedSha256 && job.result.outputSha256 !== expectedSha256) throw reject('Review receipt changed', 409);
    if (job.directory !== path.join(config.scratch, job.id)) throw reject('Stored output identity changed', 409);
    const file = path.join(job.directory, job.result.output);
    await regular(file);
    return { file, type: job.result.output === 'output.srt' ? 'text/plain; charset=utf-8'
      : job.result.output === 'output.mp4' ? 'video/mp4' : 'video/x-matroska' };
  }
  async function capabilities() {
    const installed = async file => fs.stat(file).then(info => info.isFile()).catch(error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    return { profile: config.profile, operations: [...OPERATIONS],
      cpuTranscription: await installed(path.join(config.models, 'whisper', 'model.bin')) };
  }
  async function setEnabled(value) {
    if (typeof value !== 'boolean') throw reject('Lifecycle enabled must be boolean');
    enabled = value;
    if (!value) {
      if (catalogue.running()) catalogue.stop();
      const current = active;
      if (current?.kind === 'acceptance' || current?.kind === 'backup-purge') {
        current.abort.abort();
        await current.promise;
      } else if (current?.job) {
        await stopContainer(current, 'Module disabled or worker stopped; original preserved');
        await current.promise;
      } else current?.abort?.abort();
    }
    return { enabled };
  }
  async function shutdown() {
    await setEnabled(false);
    const deadline = Date.now() + 20000;
    while (active || catalogue.running()) {
      if (Date.now() >= deadline) throw reject('Worker shutdown not settled; retained receipts require inspection', 503);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    catalogue.close();
  }
  return { init, start, list, read, cancel, review, preview, gpu, dockerArgs, resolveSource, capabilities, removeHistory,
    listBackups, backupSelection, backupStatuses, purgeBackups, pruneBackups,
    setBackupGuard: (guard, references, revision) => {
      backupGuard = guard; backupReferences = references; backupGuardRevision = revision;
    },
    busy: () => Boolean(active), activity: () => ({ busy: Boolean(active) || catalogue.running(),
      kind: active?.kind || (active ? 'processing' : catalogue.running() ? 'filesystem-scan' : null) }),
    receiptExists: async id => {
      if (!ID.test(id || '')) throw reject('Invalid job identity');
      try { await regular(recordPath(id)); return true; }
      catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    },
    setHistoryGuard: guard => { historyGuard = guard; },
    enabled: () => enabled, assertEnabled, setEnabled, shutdown,
    validateInput, pin, inspect, trackPlan, catalogue,
    inspectionBusy: () => catalogue.running(), setBatchGuard: guard => { batchPending = guard; } };
}

async function serve(configFile, token, { port = 9084, host = '0.0.0.0', workerOptions = {} } = {}) {
  if (!/^[a-f0-9]{64}$/.test(token || '')) throw reject('Media worker needs a private 32-byte token');
  const privateConfig = JSON.parse(await fs.readFile(configFile, 'utf8'));
  const worker = createWorker(privateConfig, workerOptions);
  const batches = createBatches(privateConfig.state, { worker });
  try { await worker.init(); await batches.init(); }
  catch (error) {
    batches.close();
    worker.catalogue.close();
    throw error;
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const authorization = req.headers.authorization || '';
    const expected = 'Bearer ' + token;
    if (Buffer.byteLength(authorization) !== Buffer.byteLength(expected)
        || !crypto.timingSafeEqual(Buffer.from(authorization), Buffer.from(expected))) {
      res.writeHead(401); return res.end();
    }
    try {
      const url = new URL(req.url, 'http://worker');
      let result;
      const owner = req.headers['x-media-owner'];
      if (url.pathname === '/lifecycle') {
        if (req.method !== 'POST' || req.headers['x-media-confirm'] !== 'true'
            || !/^[a-f0-9]{64}$/.test(owner || '')) throw reject('Confirmed operator lifecycle action required', 403);
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (Buffer.byteLength(body) > 128) throw reject('Lifecycle request exceeds its bound', 413);
        }
        const input = JSON.parse(body);
        if (!input || Object.keys(input).length !== 1 || typeof input.enabled !== 'boolean') throw reject('Choose a fixed lifecycle state');
        result = await worker.setEnabled(input.enabled);
        if (!input.enabled) await batches.pauseAll();
      } else if (url.pathname.startsWith('/catalogue')) {
        if (!/^[a-f0-9]{64}$/.test(owner || '')) throw reject('Authenticated operator required', 403);
        if (req.method === 'GET') {
          if (url.pathname === '/catalogue/status') result = worker.catalogue.status();
          else if (url.pathname === '/catalogue') result = worker.catalogue.list(Object.fromEntries(url.searchParams));
          else {
            const match = url.pathname.match(/^\/catalogue\/file\/([a-f0-9]{64})$/);
            if (!match) throw reject('Unknown catalogue read', 404);
            result = worker.catalogue.get(match[1]);
          }
        } else {
          if (req.method !== 'POST' || req.headers['x-media-confirm'] !== 'true') throw reject('Confirm the inventory action');
          let body = '';
          for await (const chunk of req) {
            body += chunk;
            if (Buffer.byteLength(body) > 8192) throw reject('Inventory request exceeds its bound', 413);
          }
          const input = JSON.parse(body);
          if (!input || input.confirm !== true || Object.keys(input).some(key => !['action', 'full', 'options', 'confirm'].includes(key))) throw reject('Confirm a fixed inventory action');
          if (input.action === 'scan') { worker.assertEnabled(); result = await worker.catalogue.scan(input); }
          else if (input.action === 'stop') result = worker.catalogue.stop();
          else if (input.action === 'purge-missing') result = worker.catalogue.purge();
          else throw reject('Unknown inventory action');
        }
      }
      else if (url.pathname === '/batches' || url.pathname === '/batches/preview'
          || url.pathname === '/batches/action' || url.pathname === '/batches/policy') {
        if (req.method === 'GET' && url.pathname === '/batches') {
          if ([...url.searchParams.keys()].some(key => key !== 'page')
              || !/^[1-9]\d{0,2}$/.test(url.searchParams.get('page') || '1')) throw reject('Invalid batch history query');
          result = await batches.list(owner, Number(url.searchParams.get('page') || 1));
        }
        else {
          if (req.method !== 'POST' || req.headers['x-media-confirm'] !== 'true') throw reject('Explicit batch confirmation required');
          let body = '', bytes = 0;
          for await (const chunk of req) {
            bytes += chunk.length;
            if (bytes > 2 * 1024 * 1024) throw reject('Batch request exceeds its bound', 413);
            body += chunk;
          }
          const input = JSON.parse(body);
          if (url.pathname === '/batches') { worker.assertEnabled(); result = await batches.submit(input, owner); }
          else if (url.pathname === '/batches/action') result = await batches.action(input, owner);
          else if (url.pathname === '/batches/policy') result = await batches.setPolicy(input, owner);
          else {
            const items = await batches.preview(input.inputs, owner, input.requestId);
            result = previewEvidence(items);
          }
        }
      }
      else if (req.method === 'GET' && url.pathname === '/jobs') {
        result = { ...await worker.list(owner, {}), capabilities: await worker.capabilities(), activity: worker.activity() };
      }
      else if (req.method === 'GET' && url.pathname === '/history') {
        result = await worker.list(owner, Object.fromEntries(url.searchParams));
      }
      else if (url.pathname === '/history/action') {
        if (req.method !== 'POST' || req.headers['x-media-confirm'] !== 'true') throw reject('Explicit history confirmation required');
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (Buffer.byteLength(body) > 1024) throw reject('History request exceeds its bound', 413);
        }
        result = await batches.removeHistory(JSON.parse(body), owner);
      }
      else if (url.pathname === '/backups') {
        if (req.method === 'GET') result = await worker.listBackups(owner, Object.fromEntries(url.searchParams));
        else {
          if (req.method !== 'POST' || req.headers['x-media-confirm'] !== 'true') throw reject('Explicit backup purge confirmation required');
          let body = '';
          for await (const chunk of req) {
            body += chunk;
            if (Buffer.byteLength(body) > 1024) throw reject('Backup purge request exceeds its bound', 413);
          }
          result = await batches.purgeBackups(JSON.parse(body), owner);
        }
      }
      else if (req.method === 'POST' && url.pathname === '/jobs') {
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (Buffer.byteLength(body) > 8192) throw reject('Media request too large', 413);
        }
        result = await batches.start(JSON.parse(body), owner);
      } else {
        const match = url.pathname.match(/^\/jobs\/([a-f0-9]{32})\/(cancel|accept|decline|preview)$/);
        if (!match) throw reject('Unknown worker operation', 404);
        if (['GET', 'HEAD'].includes(req.method) && match[2] === 'preview') {
          const output = await worker.preview(match[1], owner, req.headers['x-media-output-sha256']);
          const stat = await fs.stat(output.file);
          let start = 0, end = stat.size - 1;
          if (req.headers.range) {
            const range = req.headers.range.match(/^bytes=(\d*)-(\d*)$/);
            if (!range || !range[1] && !range[2]) throw reject('Unsupported review range', 416);
            start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
            end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
            if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end) {
              throw reject('Review range outside retained output', 416);
            }
          }
          res.writeHead(req.headers.range ? 206 : 200, { 'Content-Type': output.type,
            'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
            ...(req.headers.range ? { 'Content-Range': `bytes ${start}-${end}/${stat.size}` } : {}),
            'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'attachment; filename="media-review.'
              + (output.type.startsWith('text/') ? 'srt' : output.type === 'video/mp4' ? 'mp4' : 'mkv') + '"' });
          if (req.method === 'HEAD') return res.end();
          const stream = createReadStream(output.file, { start, end });
          res.once('close', () => stream.destroy());
          stream.once('error', error => { console.error('Media review read failed:', error.message); res.destroy(); });
          return stream.pipe(res);
        }
        if (req.method !== 'POST' || req.headers['x-media-confirm'] !== 'true') throw reject('Explicit review confirmation required');
        result = match[2] === 'cancel' ? await worker.cancel(match[1], owner)
          : await worker.review(match[1], match[2], req.headers['x-media-output-sha256'], owner);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(result));
    } catch (error) {
      console.error('Media worker request failed:', error.message);
      res.writeHead(error.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error.status ? error.message : 'Media worker operation failed; inspect private diagnostics' }));
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => { server.removeListener('error', reject); resolve(); });
    });
  } catch (error) { batches.close(); await worker.shutdown(); throw error; }
  let stopping;
  server.operatorStop = () => {
    if (stopping) return stopping;
    batches.close();
    stopping = worker.shutdown().then(() => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeIdleConnections();
    }));
    return stopping;
  };
  server.once('close', () => { batches.close(); if (!worker.catalogue.running()) worker.catalogue.close(); });
  return server;
}

module.exports = { createWorker, configuration, hash, project, serve, OPERATIONS, bind };
if (require.main === module) {
  serve(process.env.MEDIA_WORKER_CONFIG || '/config/worker.json', process.env.MEDIA_WORKER_TOKEN)
    .then(server => {
      for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
        server.operatorStop().catch(error => { console.error('Media shutdown failed:', error.message); process.exitCode = 1; });
      });
    })
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
