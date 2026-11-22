'use strict';

// Read-only evidence admission, not a checkpoint restore or provenance authority.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { spawnSync } = require('node:child_process');
const { validateReview } = require('./athena-existing-driver');
const { SEMVER } = require('../lib/platformRelease');

const HASH = /^[a-f0-9]{64}$/;
const FILES = ['app-image.tar', 'database.dump', 'state.tar.gz'];
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const canonical = value => JSON.stringify(value, null, 2) + '\n';
const fail = message => { throw new Error(message); };

function openPrivate(file, directory = false) {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW
    | (directory ? fs.constants.O_DIRECTORY : fs.constants.O_NONBLOCK);
  const fd = fs.openSync(file, flags);
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if ((directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n)
        || stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o077n) !== 0n) {
      fail('Archive custody is not private and unambiguous');
    }
    return { fd, stat };
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

function sameStat(a, b) {
  return ['dev', 'ino', 'mode', 'nlink', 'uid', 'gid', 'size', 'mtimeNs', 'ctimeNs']
    .every(key => a[key] === b[key]);
}

function digestFile(fd) {
  const hash = crypto.createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024);
  let offset = 0, count;
  while ((count = fs.readSync(fd, buffer, 0, buffer.length, offset)) > 0) {
    hash.update(buffer.subarray(0, count));
    offset += count;
  }
  if (!offset) fail('Checkpoint artifact is empty');
  return hash.digest('hex');
}

function utf8(bytes) {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) fail('Invalid checkpoint text encoding');
  return text;
}

function parseCanonical(raw) {
  try {
    const value = JSON.parse(raw);
    if (!value || Array.isArray(value) || typeof value !== 'object' || canonical(value) !== raw) throw new Error();
    return value;
  } catch {
    fail('Invalid checkpoint JSON');
  }
}

function tar(fd, args) {
  const result = spawnSync('tar', args, {
    stdio: ['ignore', 'pipe', 'pipe', fd], timeout: 300000, maxBuffer: 1024 * 1024,
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
  });
  if (result.error || result.signal || result.status !== 0) fail('Checkpoint archive inspection failed');
  return utf8(result.stdout);
}

function admitArchiveEvidence({ directory, manifestSha256, historicalConfig }) {
  if (process.platform !== 'linux' || typeof process.getuid !== 'function'
      || typeof directory !== 'string' || !path.isAbsolute(directory)
      || path.resolve(directory) !== directory || !HASH.test(manifestSha256 || '')
      || !historicalConfig || typeof historicalConfig.root !== 'string' || !path.isAbsolute(historicalConfig.root)) {
    fail('Explicit historical evidence is required');
  }
  let review;
  try { review = validateReview(historicalConfig); } catch { fail('Complete historical review is required'); }
  const reviewHash = sha(JSON.stringify(review));
  const name = path.basename(directory);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name)) fail('Invalid checkpoint name');
  const opened = [];
  try {
    if (fs.realpathSync(directory) !== directory) fail('Archive custody is not private and unambiguous');
    const base = openPrivate(directory, true);
    opened.push(base);
    const entries = {};
    for (const file of ['checkpoint.json', ...FILES]) {
      entries[file] = openPrivate(`/proc/self/fd/${base.fd}/${file}`);
      opened.push(entries[file]);
    }
    const manifestFile = entries['checkpoint.json'];
    if (manifestFile.stat.size === 0n || manifestFile.stat.size > 65536n) fail('Invalid checkpoint manifest');
    const manifestBytes = Buffer.alloc(Number(manifestFile.stat.size));
    if (fs.readSync(manifestFile.fd, manifestBytes, 0, manifestBytes.length, 0) !== manifestBytes.length
        || sha(manifestBytes) !== manifestSha256) fail('Checkpoint manifest anchor mismatch');
    const manifest = parseCanonical(utf8(manifestBytes));
    if (manifest.schemaVersion !== 1 || manifest.name !== name || !SEMVER.test(manifest.version || '')
        || !/^sha256:[a-f0-9]{64}$/.test(manifest.image || '')
        || manifest.existingReviewSha256 !== reviewHash || !manifest.sha256
        || FILES.some(file => !HASH.test(manifest.sha256[file] || ''))) {
      fail('Checkpoint manifest and historical review do not match');
    }
    const hashes = {};
    for (const file of FILES) {
      if (entries[file].stat.size > BigInt(Number.MAX_SAFE_INTEGER)) fail('Checkpoint artifact is too large');
      hashes[file] = digestFile(entries[file].fd);
      if (hashes[file] !== manifest.sha256[file]) fail('Checkpoint artifact checksum mismatch');
    }
    const archiveFd = entries['state.tar.gz'].fd;
    const members = tar(archiveFd, ['--quoting-style=escape', '-tzf', '/proc/self/fd/3']).split('\n');
    if (members.filter(member => member === 'review.json').length !== 1
        || members.some(member => member !== 'review.json'
          && path.posix.normalize(member.replace(/^\/+/, '')).replace(/\/+$/, '') === 'review.json')) {
      fail('Checkpoint archived review is missing or ambiguous');
    }
    const archived = parseCanonical(tar(archiveFd, ['-xOzf', '/proc/self/fd/3', 'review.json']));
    const database = archived.database;
    if (archived.reviewHash !== reviewHash
        || !isDeepStrictEqual(archived.files, review.files)
        || !isDeepStrictEqual(archived.mounts, review.mounts)
        || !isDeepStrictEqual(archived.preservedContainers, review.preservedContainers)
        || !database || database.systemIdentifier !== review.database.systemIdentifier
        || database.name !== review.database.name || database.owner !== review.database.owner
        || typeof database.oid !== 'string' || !/^\d+$/.test(database.oid)) {
      fail('Checkpoint archived review does not match');
    }
    for (const [file, entry] of Object.entries(entries)) {
      const current = fs.lstatSync(`/proc/self/fd/${base.fd}/${file}`, { bigint: true });
      if (!sameStat(entry.stat, fs.fstatSync(entry.fd, { bigint: true })) || !sameStat(entry.stat, current)
          || digestFile(entry.fd) !== (file === 'checkpoint.json' ? manifestSha256 : hashes[file])) {
        fail('Checkpoint changed during inspection');
      }
    }
    if (!sameStat(base.stat, fs.fstatSync(base.fd, { bigint: true }))
        || !sameStat(base.stat, fs.lstatSync(directory, { bigint: true }))) {
      fail('Checkpoint directory changed during inspection');
    }
    return { scope: 'archive-evidence-only', manifestSha256, historicalReviewSha256: reviewHash,
      artifactSha256: hashes, provenance: 'caller-supplied-anchor', restored: false, recoveryVerified: false };
  } catch (error) {
    if (typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)) {
      fail(`Checkpoint evidence I/O failed (${error.code})`);
    }
    throw error;
  } finally {
    for (const entry of opened.reverse()) fs.closeSync(entry.fd);
  }
}

module.exports = { admitArchiveEvidence };
