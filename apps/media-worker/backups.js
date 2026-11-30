'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const ID = /^[a-f0-9]{32}$/;
const SHA = /^[a-f0-9]{64}$/;
const reject = (message, status = 409) => Object.assign(new Error(message), { status });
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const stamp = info => info ? Object.fromEntries(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'mode', 'uid', 'gid', 'nlink']
  .map(key => [key, String(info[key])])) : null;
const directoryStamp = info => info ? Object.fromEntries(['dev', 'ino', 'mode', 'uid', 'gid']
  .map(key => [key, String(info[key])])) : null;
const inside = (root, file) => {
  const relative = path.relative(root, file);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
};

function createBackups(config, { write, sync }) {
  const directory = path.join(config.state, 'backups');
  const file = id => {
    if (!ID.test(id || '')) throw reject('Invalid backup ownership identity', 400);
    return path.join(directory, id + '.json');
  };
  function paths(record) {
    if (!record || record.schemaVersion !== 1 || !ID.test(record.id || '')
        || typeof record.source !== 'string' || record.source.length > 4096 || /[\\\0\r\n]/.test(record.source)
        || typeof record.targetName !== 'string' || path.basename(record.targetName) !== record.targetName
        || !SHA.test(record.targetSha256 || '') || !SHA.test(record.originalSha256 || '')
        || !['pending', 'retained', 'checking', 'unconfirmed', 'purged'].includes(record.state)
        || record.backupName !== record.targetName + '.athena-' + record.id + '.original') {
      throw reject('Backup ownership metadata is invalid; no files may be purged');
    }
    const root = config.roots.filter(item => record.source.startsWith(item.provider.replace(/\/$/, '') + '/'))
      .sort((a, b) => b.provider.length - a.provider.length)[0];
    if (!root) throw reject('Backup source is outside current configured media roots');
    const relative = record.source.slice(root.provider.replace(/\/$/, '').length + 1);
    if (relative.split('/').some(part => !part || part === '..' || part === '.')) throw reject('Backup source identity changed');
    const source = path.join(root.local, ...relative.split('/'));
    const parent = path.dirname(source), sourceName = path.basename(source);
    if (!inside(root.local, parent) || !(record.targetName === sourceName
        || new RegExp('^[a-z]{2}\\.srt$').test(record.targetName.slice(sourceName.replace(/\.[^.]+$/, '').length + 1))
          && record.targetName.startsWith(sourceName.replace(/\.[^.]+$/, '') + '.'))) {
      throw reject('Backup destination does not match its movie or subtitle source');
    }
    if (record.quarantineName !== undefined && !/^\.purge-[a-f0-9]{32}$/.test(record.quarantineName)) {
      throw reject('Backup quarantine identity is invalid');
    }
    return { parent, source, target: path.join(parent, record.targetName),
      backup: path.join(parent, record.backupName), original: path.join(parent, record.backupName, 'original') };
  }
  function fromJob(job) {
    if (!job?.backup) return null;
    const targetName = path.basename(job.target || '');
    const record = { schemaVersion: 1, id: job.id, source: job.source?.provider, targetName,
      backupName: targetName + '.athena-' + job.id + '.original',
      targetSha256: job.result?.outputSha256,
      originalSha256: job.target === job.source?.local ? job.result?.sourceSha256 : job.expectedTargetSha256,
      state: job.status === 'accepted' ? 'retained' : 'pending', acceptedAt: job.finishedAt || null };
    if (job.backup !== paths(record).original) throw reject('Stored backup path is not the exact acceptance-owned original');
    return record;
  }
  async function read(id, job) {
    try {
      const info = await fs.lstat(file(id));
      if (!info.isFile() || info.isSymbolicLink()) throw reject('Backup ownership record is not a regular private file');
      if (info.size > 16384) throw reject('Backup ownership record exceeds its supported bound');
      const record = JSON.parse(await fs.readFile(file(id), 'utf8'));
      if (record.id !== id) throw reject('Backup ownership record identity changed');
      paths(record);
      return record;
    } catch (error) {
      if (error.code === 'ENOENT') return fromJob(job);
      throw error;
    }
  }
  async function physical(record) {
    const location = paths(record);
    const stat = async (name, kind) => {
      let info;
      try { info = await fs.lstat(name, { bigint: true }); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      if (info.isSymbolicLink() || !(kind === 'directory' ? info.isDirectory() : info.isFile())) {
        throw reject('Backup or current target contains a symbolic link or unexpected file type');
      }
      return info;
    };
    const parent = await stat(location.parent, 'directory');
    if (parent && await fs.realpath(location.parent) !== location.parent) throw reject('Backup parent directory identity changed');
    const backup = await stat(location.backup, 'directory');
    const original = backup ? await stat(location.original, 'file') : null;
    const target = await stat(location.target, 'file');
    let quarantine = null;
    if (backup && record.quarantineName) {
      const name = path.join(location.backup, record.quarantineName);
      let info;
      try { info = await fs.lstat(name, { bigint: true }); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      quarantine = info?.isDirectory() && !info.isSymbolicLink()
        ? await stat(path.join(name, 'original'), 'file') : info ? await stat(name, 'file') : null;
    }
    const names = backup ? (await fs.readdir(location.backup)).sort() : [];
    return { parent: directoryStamp(parent), backup: directoryStamp(backup),
      original: stamp(original), target: stamp(target), quarantine: stamp(quarantine), names };
  }
  async function describe(id, job, context) {
    let record;
    try { record = await read(id, job); }
    catch (error) {
      if (!error.status) throw error;
      return { public: { id, state: 'changed', eligible: false, bytes: null, location: null,
        reason: error.message, revision: digest({ id, invalidOwnership: job?.backup }) }, record: null };
    }
    if (!record) return { public: { id, state: job?.status === 'accepted' && job.expectedTargetSha256 === null
      && job.target !== job.source?.local ? 'not-needed' : 'not-created',
      eligible: false, bytes: 0, location: null, reason: job?.status === 'accepted'
        ? 'No registered original backup. A newly created sidecar needs no previous-file backup.'
        : 'Original-file backups are created only after successful acceptance.' }, record: null };
    let actual, reason = context.reason(record);
    try { actual = await physical(record); }
    catch (error) { if (!error.status) throw error; reason ||= error.message; actual = null; }
    let state = record.state;
    if (!actual) {
      if (!['checking', 'unconfirmed', 'pending'].includes(state)) state = 'changed';
    } else if (state === 'purged') {
      if (actual?.original || actual?.quarantine || actual?.names.length) {
        state = 'changed'; reason ||= 'Files appeared after confirmed purge; they are not eligible for deletion.';
      }
    } else if (!actual?.backup || !actual.original) {
      if (!['checking', 'unconfirmed'].includes(state)) state = 'missing';
      reason ||= actual?.quarantine ? 'Backup is quarantined; purge outcome requires inspection.'
        : 'Original backup is missing; this is not a confirmed purge.';
    } else if (!actual.target) {
      state = 'changed'; reason ||= 'Current installed target is missing; preserve its original backup.';
    } else if (!equal(actual.names, ['original']) && state !== 'checking' && state !== 'unconfirmed') {
      state = 'changed'; reason ||= 'Unexpected backup contents; no recursive cleanup is permitted.';
    } else if (record.stamps && ['parent', 'backup', 'original', 'target'].some(key => !equal(record.stamps[key], actual[key]))) {
      if (!['checking', 'unconfirmed'].includes(state)) state = 'changed';
      reason ||= 'Backup or installed target changed since verified ownership was recorded.';
    }
    if (record.state === 'pending') reason ||= 'Acceptance ownership is not yet durably confirmed.';
    if (record.state === 'checking') reason ||= 'Manual purge is checking exact files; deletion is not yet confirmed.';
    if (record.state === 'unconfirmed') reason ||= record.reason || 'Purge outcome unconfirmed; inspect before any further action.';
    const bytes = actual?.original?.size ?? actual?.quarantine?.size;
    const value = bytes === undefined ? null : Number(bytes);
    if (value !== null && !Number.isSafeInteger(value)) throw reject('Backup size exceeds the supported measurement bound');
    const publicRecord = { id, state, eligible: state === 'retained' && !reason,
      bytes: state === 'purged' ? 0 : value, location: record.source.slice(0, record.source.lastIndexOf('/') + 1)
        + record.backupName + '/' + (actual?.quarantine ? record.quarantineName : 'original'),
      reason, purgedAt: record.purgedAt || null,
      revision: digest({ record, actual, dependencies: context.revision }) };
    return { public: publicRecord, record, actual };
  }
  async function capture(job, state = 'retained', verifiedStamps) {
    const existing = await read(job.id);
    if (existing) return existing;
    const record = fromJob(job);
    if (!record) return null;
    const actual = await physical(record);
    const owned = { ...record, state, stamps: { parent: actual.parent, backup: actual.backup,
      original: actual.original, target: actual.target }, originalBytes: actual.original ? Number(actual.original.size) : null };
    if (verifiedStamps && Object.keys(owned.stamps).every(key => {
      const expected = verifiedStamps[key], actual = owned.stamps[key];
      return expected && actual && Object.keys(actual).every(field => expected[field] === actual[field]);
    })) owned.verifiedStamps = owned.stamps;
    await write(file(job.id), owned);
    return owned;
  }
  async function confirm(id) {
    const record = await read(id);
    if (!record) return;
    const actual = await physical(record);
    if (!record.stamps || ['parent', 'backup', 'original', 'target'].some(key => !equal(record.stamps[key], actual[key]))
        || !equal(actual.names, ['original'])) throw reject('Backup ownership changed before acceptance confirmation');
    await write(file(id), { ...record, state: 'retained' });
  }
  async function names() {
    const entries = (await fs.readdir(directory)).filter(name => ID.test(name.slice(0, -5)) && name.endsWith('.json'));
    if (entries.length > 20000) throw reject('Backup ownership inventory exceeds its bound; inspect retained records');
    return entries.map(name => name.slice(0, -5));
  }
  async function pending(entry, operationId) {
    const record = { ...entry.record, state: 'checking', operationId, quarantineName: '.purge-' + operationId,
      stamps: { parent: entry.actual.parent, backup: entry.actual.backup,
        original: entry.actual.original, target: entry.actual.target }, originalBytes: entry.public.bytes };
    await write(file(record.id), record);
    return record;
  }
  async function guard(record) {
    const bytes = await fs.readFile(file(record.id));
    if (!equal(JSON.parse(bytes), record)) throw reject('Backup ownership changed before purge; no deletion may start');
    return { file: file(record.id), sha256: crypto.createHash('sha256')
      .update(bytes).digest('hex') };
  }
  async function finish(record, error) {
    const current = await read(record.id);
    if (!current || current.operationId !== record.operationId) throw reject('Backup purge ownership changed; outcome unconfirmed');
    if (!error && !equal(current, record)) throw reject('Backup ownership changed after purge; completion unconfirmed');
    await write(file(record.id), { ...current, state: error ? 'unconfirmed' : 'purged',
      ...(error ? { reason: 'Purge completion could not be durably confirmed. Inspect original/current files and private worker diagnostics; nothing will be replayed.' }
        : { purgedAt: new Date().toISOString() }) });
  }
  async function unattempted(record) {
    const current = await read(record.id);
    if (!equal(current, record)) throw reject('Unattempted backup ownership changed; preserve current evidence');
    const retained = { ...current, state: 'retained' };
    delete retained.operationId;
    delete retained.quarantineName;
    await write(file(record.id), retained);
  }
  async function init() {
    const created = await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    if (await fs.realpath(directory) !== directory) throw reject('Private backup ownership directory is symbolic or changed');
    if (created) await sync(config.state);
    for (const id of await names()) {
      const record = await read(id);
      if (record.state === 'checking') await finish(record, Error('Worker restarted during backup purge. Nothing will be replayed.'));
    }
  }
  async function prune(hasReference) {
    for (const id of await names()) {
      const record = await read(id);
      if (record.state === 'purged' && !await hasReference(id) && !(await physical(record)).names.length) {
        await fs.unlink(file(id));
        await sync(directory);
      }
    }
  }
  return { init, read, names, describe, capture, confirm, pending, guard, finish, unattempted, paths, prune,
    revision: entries => digest(entries.map(entry => [entry.public.id, entry.public.revision || null])) };
}

module.exports = { createBackups };
