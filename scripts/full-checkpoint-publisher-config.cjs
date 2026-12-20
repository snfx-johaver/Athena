'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function command(program, args) {
  const result = spawnSync(program, args, { encoding: 'utf8', timeout: 30000 });
  if (result.error || result.status !== 0) {
    throw new Error(`Publisher config metadata command ${program} failed (${result.error?.code || result.status})`);
  }
  return result.stdout || '';
}

function metadata(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    throw new Error('Publisher config must be a regular, non-hardlinked file');
  }
  const acl = command('getfacl', ['--omit-header', '--numeric', '--absolute-names', '--', file]);
  const attrs = command('getfattr', ['--dump', '--match=-', '--encoding=hex', '--absolute-names', '--', file])
    .replace(/^# file: [^\n]*\n/, '');
  return { uid: stat.uid, gid: stat.gid, mode: stat.mode & 0o7777, acl, attrs };
}

function hash(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function syncDirectory(directory) {
  const fd = fs.openSync(directory, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function replacePublisherConfig(file, expectedHash, bytes, validate, checkStopped) {
  if (process.platform !== 'linux' || typeof validate !== 'function' || typeof checkStopped !== 'function'
      || !Buffer.isBuffer(bytes) || !/^[a-f0-9]{64}$/.test(expectedHash)) {
    throw new Error('Publisher config replacement requires Linux, an expected hash and validation controls');
  }
  const initialStat = fs.lstatSync(file);
  const initialMetadata = metadata(file);
  if (hash(fs.readFileSync(file)) !== expectedHash) {
    throw new Error('Publisher config changed before preparing the candidate');
  }
  const directory = path.dirname(file);
  const candidate = path.join(directory, `.athena-publisher-${crypto.randomUUID()}.tmp`);
  let created = false;
  let reservedStat;
  try {
    const reserved = fs.openSync(candidate, 'wx', 0o600);
    created = true;
    reservedStat = fs.fstatSync(reserved);
    fs.closeSync(reserved);
    command('cp', ['--preserve=all', '--', file, candidate]);
    const candidateStat = fs.lstatSync(candidate);
    if (candidateStat.dev !== reservedStat.dev || candidateStat.ino !== reservedStat.ino) {
      throw new Error('Publisher candidate identity changed during metadata copy');
    }
    if (JSON.stringify(metadata(candidate)) !== JSON.stringify(initialMetadata)) {
      throw new Error('Publisher candidate metadata differs from the original config');
    }
    const fd = fs.openSync(candidate, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW);
    try {
      const current = fs.fstatSync(fd);
      if (current.dev !== reservedStat.dev || current.ino !== reservedStat.ino) {
        throw new Error('Publisher candidate identity changed before writing');
      }
      fs.ftruncateSync(fd, 0);
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (hash(fs.readFileSync(candidate)) !== hash(bytes)
        || JSON.stringify(metadata(candidate)) !== JSON.stringify(initialMetadata)) {
      throw new Error('Publisher candidate content or metadata changed during preparation');
    }
    validate(candidate);
    const validatedStat = fs.lstatSync(candidate);
    if (validatedStat.dev !== reservedStat.dev || validatedStat.ino !== reservedStat.ino
        || hash(fs.readFileSync(candidate)) !== hash(bytes)
        || JSON.stringify(metadata(candidate)) !== JSON.stringify(initialMetadata)) {
      throw new Error('Publisher candidate changed during validation');
    }
    checkStopped();
    const currentStat = fs.lstatSync(file);
    if (currentStat.dev !== initialStat.dev || currentStat.ino !== initialStat.ino
        || hash(fs.readFileSync(file)) !== expectedHash
        || JSON.stringify(metadata(file)) !== JSON.stringify(initialMetadata)) {
      throw new Error('Publisher config changed before atomic rename');
    }
    const beforeRename = fs.lstatSync(candidate);
    if (beforeRename.dev !== reservedStat.dev || beforeRename.ino !== reservedStat.ino
        || hash(fs.readFileSync(candidate)) !== hash(bytes)
        || JSON.stringify(metadata(candidate)) !== JSON.stringify(initialMetadata)) {
      throw new Error('Publisher candidate changed before atomic rename');
    }
    fs.renameSync(candidate, file);
    created = false;
    syncDirectory(directory);
    if (hash(fs.readFileSync(file)) !== hash(bytes)
        || JSON.stringify(metadata(file)) !== JSON.stringify(initialMetadata)) {
      throw new Error('Publisher config content or metadata differs after atomic rename');
    }
    return { previousHash: expectedHash, nextHash: hash(bytes) };
  } finally {
    if (created) {
      const current = fs.lstatSync(candidate);
      if (current.dev !== reservedStat.dev || current.ino !== reservedStat.ino) {
        throw new Error('Publisher candidate identity changed; refusing cleanup');
      }
      fs.unlinkSync(candidate);
    }
  }
}

function restorePublisherConfigFromVerifiedFile(file, expectedCurrentHash, checkpointFile, expectedCheckpointHash,
  validate, checkStopped) {
  const checkpointMetadata = metadata(checkpointFile);
  const checkpointBytes = fs.readFileSync(checkpointFile);
  if (!/^[a-f0-9]{64}$/.test(expectedCheckpointHash) || hash(checkpointBytes) !== expectedCheckpointHash
      || JSON.stringify(metadata(file)) !== JSON.stringify(checkpointMetadata)) {
    throw new Error('Publisher checkpoint config content or metadata does not match the reviewed original');
  }
  return replacePublisherConfig(file, expectedCurrentHash, checkpointBytes, validate, checkStopped);
}

module.exports = { metadata, replacePublisherConfig, restorePublisherConfigFromVerifiedFile };
