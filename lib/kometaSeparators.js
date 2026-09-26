'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');

const MAX_BYTES = 5 * 1024 * 1024;
const MIN_DIMENSION = 100;
const MAX_DIMENSION = 4096;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const fileLocks = new Map();

async function withFileLock(filePath, operation) {
  const key = path.resolve(filePath);
  const previous = fileLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  fileLocks.set(key, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (fileLocks.get(key) === current) fileLocks.delete(key);
  }
}

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function validBasename(value) {
  const name = String(value || '');
  return name.length > 4 &&
    name.length <= 180 &&
    path.basename(name) === name &&
    /^[^<>:"/\\|?*\u0000-\u001f]+\.png$/i.test(name);
}

function inspectPng(content) {
  if (!Buffer.isBuffer(content)) throw new TypeError('PNG content must be a buffer');
  if (content.length > MAX_BYTES) {
    const error = new Error('Separator poster must not exceed 5 MiB');
    error.code = 'KOMETA_PNG_TOO_LARGE';
    throw error;
  }
  if (content.length < PNG_SIGNATURE.length || !content.subarray(0, 8).equals(PNG_SIGNATURE)) {
    const error = new Error('Separator poster must have a valid PNG signature');
    error.code = 'KOMETA_PNG_INVALID';
    throw error;
  }

  let offset = 8;
  let ended = false;
  while (offset + 12 <= content.length) {
    const length = content.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > content.length) break;
    const type = content.toString('ascii', offset + 4, offset + 8);
    offset = end;
    if (type === 'IEND') {
      ended = true;
      break;
    }
  }
  if (!ended || offset !== content.length) {
    const error = new Error('Separator poster contains malformed or trailing PNG data');
    error.code = 'KOMETA_PNG_INVALID';
    throw error;
  }

  let decoded;
  try {
    decoded = PNG.sync.read(content, { checkCRC: true });
  } catch {
    const error = new Error('Separator poster could not be decoded as PNG');
    error.code = 'KOMETA_PNG_INVALID';
    throw error;
  }
  if (
    decoded.width < MIN_DIMENSION || decoded.height < MIN_DIMENSION ||
    decoded.width > MAX_DIMENSION || decoded.height > MAX_DIMENSION
  ) {
    const error = new Error(
      `Separator poster dimensions must be between ${MIN_DIMENSION} and ${MAX_DIMENSION} pixels`
    );
    error.code = 'KOMETA_PNG_DIMENSIONS';
    throw error;
  }
  return { width: decoded.width, height: decoded.height };
}

async function resolveExistingAsset(root, filename) {
  if (!validBasename(filename)) {
    const error = new Error('Unknown separator poster');
    error.code = 'KOMETA_SEPARATOR_UNKNOWN';
    throw error;
  }
  const resolvedRoot = await fs.promises.realpath(root);
  const candidate = path.join(resolvedRoot, filename);
  const stat = await fs.promises.lstat(candidate);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    const error = new Error('Unknown separator poster');
    error.code = 'KOMETA_SEPARATOR_UNKNOWN';
    throw error;
  }
  const resolved = await fs.promises.realpath(candidate);
  if (path.dirname(resolved) !== resolvedRoot || path.basename(resolved) !== filename) {
    const error = new Error('Separator poster escaped its configured directory');
    error.code = 'KOMETA_SEPARATOR_ESCAPE';
    throw error;
  }
  return resolved;
}

async function list(root) {
  try {
    const entries = await fs.promises.readdir(root, { withFileTypes: true });
    const assets = [];
    for (const entry of entries) {
      if (!entry.isFile() || !validBasename(entry.name)) continue;
      try {
        const filePath = await resolveExistingAsset(root, entry.name);
        const [stat, content] = await Promise.all([
          fs.promises.stat(filePath),
          fs.promises.readFile(filePath),
        ]);
        const dimensions = inspectPng(content);
        assets.push({
          filename: entry.name,
          size: stat.size,
          width: dimensions.width,
          height: dimensions.height,
          sha256: sha256(content),
          modifiedAt: stat.mtime.toISOString(),
        });
      } catch {
        // A malformed file is still an existing asset, but cannot safely be
        // previewed or replaced without first being repaired outside Curator.
        const stat = await fs.promises.stat(path.join(root, entry.name)).catch(() => null);
        assets.push({
          filename: entry.name,
          size: stat ? stat.size : null,
          width: null,
          height: null,
          sha256: null,
          modifiedAt: stat ? stat.mtime.toISOString() : null,
          valid: false,
        });
      }
    }
    assets.sort((a, b) => a.filename.localeCompare(b.filename, undefined, { sensitivity: 'base' }));
    return { configured: true, assets, count: assets.length };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return { configured: false, assets: [], count: null, path: root };
    }
    throw error;
  }
}

function stamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

async function atomicWrite(filePath, content) {
  const temporary = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  );
  let handle;
  try {
    handle = await fs.promises.open(temporary, 'wx', 0o600);
    await handle.writeFile(content);
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.promises.rename(temporary, filePath);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await fs.promises.unlink(temporary).catch(() => {});
  }
}

async function replace(root, historyRoot, filename, content, expectedSha256) {
  if (!/^[a-f0-9]{64}$/.test(String(expectedSha256 || ''))) {
    const error = new Error('A valid expected SHA-256 is required');
    error.code = 'KOMETA_SEPARATOR_EXPECTED_SHA';
    throw error;
  }
  const initialPath = await resolveExistingAsset(root, filename);
  return withFileLock(initialPath, async () => {
    const filePath = await resolveExistingAsset(root, filename);
    const current = await fs.promises.readFile(filePath);
    const currentSha256 = sha256(current);
    if (currentSha256 !== expectedSha256) {
      const error = new Error('Separator poster changed on disk; reload before replacing it');
      error.code = 'KOMETA_SEPARATOR_STALE';
      error.actualSha256 = currentSha256;
      throw error;
    }

    const currentDimensions = inspectPng(current);
    const nextDimensions = inspectPng(content);
    if (
      currentDimensions.width !== nextDimensions.width ||
      currentDimensions.height !== nextDimensions.height
    ) {
      const error = new Error(
        `Replacement must match the existing ${currentDimensions.width}×${currentDimensions.height} dimensions`
      );
      error.code = 'KOMETA_PNG_DIMENSIONS';
      throw error;
    }

    const snapshotDir = path.join(historyRoot, filename);
    await fs.promises.mkdir(snapshotDir, { recursive: true });
    const snapshot = path.join(
      snapshotDir,
      `${stamp()}-${crypto.randomBytes(4).toString('hex')}.png`
    );
    await atomicWrite(snapshot, current);
    await atomicWrite(filePath, content);
    return {
      filename,
      size: content.length,
      width: nextDimensions.width,
      height: nextDimensions.height,
      sha256: sha256(content),
      previousSha256: currentSha256,
      snapshot,
    };
  });
}

module.exports = {
  MAX_BYTES,
  MIN_DIMENSION,
  MAX_DIMENSION,
  atomicWrite,
  inspectPng,
  list,
  replace,
  resolveExistingAsset,
  sha256,
  validBasename,
};
