'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

const manifest = require('../config/kometa-manager-manifest.json');
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_DIFF_BYTES = 300 * 1024;
const SAFE_ID = /^[a-z0-9-]+$/;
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
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function definition(id) {
  if (!SAFE_ID.test(String(id || '')) || !Object.hasOwn(manifest.definitions, id)) {
    const error = new Error('Unknown Kometa definition');
    error.code = 'KOMETA_DEFINITION_UNKNOWN';
    throw error;
  }
  return manifest.definitions[id];
}

async function resolveDefinition(root, id) {
  const entry = definition(id);
  const resolvedRoot = await fs.promises.realpath(root);
  const relative = entry.path;
  if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) {
    const error = new Error('Invalid Kometa definition manifest');
    error.code = 'KOMETA_DEFINITION_MANIFEST';
    throw error;
  }
  const candidate = path.resolve(resolvedRoot, relative);
  if (candidate === resolvedRoot || !candidate.startsWith(resolvedRoot + path.sep)) {
    const error = new Error('Kometa definition escaped its configured directory');
    error.code = 'KOMETA_DEFINITION_ESCAPE';
    throw error;
  }
  const stat = await fs.promises.lstat(candidate);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    const error = new Error('Allowed Kometa definition is not a regular file');
    error.code = 'KOMETA_DEFINITION_ESCAPE';
    throw error;
  }
  const real = await fs.promises.realpath(candidate);
  if (real !== candidate) {
    const error = new Error('Kometa definition symlinks are not allowed');
    error.code = 'KOMETA_DEFINITION_ESCAPE';
    throw error;
  }
  return { entry, path: candidate, stat };
}

function validate(content, entry) {
  if (typeof content !== 'string') {
    const error = new Error('Definition content must be text');
    error.code = 'KOMETA_DEFINITION_INVALID';
    throw error;
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_BYTES) {
    const error = new Error('Definition exceeds the 2 MiB limit');
    error.code = 'KOMETA_DEFINITION_TOO_LARGE';
    throw error;
  }
  if (content.includes('\0')) {
    const error = new Error('Definition must not contain NUL bytes');
    error.code = 'KOMETA_DEFINITION_INVALID';
    throw error;
  }
  const document = YAML.parseDocument(content, {
    keepSourceTokens: true,
    prettyErrors: false,
    strict: true,
    uniqueKeys: true,
  });
  if (document.errors.length) {
    const parseError = document.errors[0];
    const line = Array.isArray(parseError.linePos) && parseError.linePos[0]
      ? ` at line ${parseError.linePos[0].line}` : '';
    const error = new Error(`Invalid YAML${line}: ${parseError.code || parseError.message}`);
    error.code = 'KOMETA_DEFINITION_INVALID';
    throw error;
  }
  const value = document.toJS();
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    const error = new Error('A Kometa definition must have a mapping at its root');
    error.code = 'KOMETA_DEFINITION_ROOT';
    throw error;
  }
  const found = entry.requiredAny.some((key) => Object.hasOwn(value, key));
  if (!found) {
    const error = new Error(`Definition must contain at least one of: ${entry.requiredAny.join(', ')}`);
    error.code = 'KOMETA_DEFINITION_ROOT';
    throw error;
  }
  return { rootKeys: Object.keys(value).slice(0, 50) };
}

function unifiedDiff(id, current, proposed) {
  if (current === proposed) return '';
  const before = current.split(/\r?\n/);
  const after = proposed.split(/\r?\n/);
  let output = `--- ${id}:current\n+++ ${id}:proposed\n@@ -1,${before.length} +1,${after.length} @@\n`;
  output += before.map((line) => `-${line}\n`).join('');
  output += after.map((line) => `+${line}\n`).join('');
  if (Buffer.byteLength(output, 'utf8') > MAX_DIFF_BYTES) {
    output = output.slice(0, MAX_DIFF_BYTES) + '\n... diff truncated ...\n';
  }
  return output;
}

async function atomicWrite(filePath, content) {
  const temporary = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  );
  let handle;
  try {
    handle = await fs.promises.open(temporary, 'wx', 0o600);
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.promises.rename(temporary, filePath);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await fs.promises.unlink(temporary).catch(() => {});
  }
}

function timestamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

async function list(root) {
  const rows = [];
  for (const [id, entry] of Object.entries(manifest.definitions)) {
    try {
      const resolved = await resolveDefinition(root, id);
      rows.push({
        id,
        label: entry.label,
        path: entry.path,
        available: true,
        size: resolved.stat.size,
        modifiedAt: resolved.stat.mtime.toISOString(),
      });
    } catch (error) {
      rows.push({
        id,
        label: entry.label,
        path: entry.path,
        available: false,
        error: error.code === 'ENOENT' ? 'Allowed file is missing' : error.message,
      });
    }
  }
  return rows;
}

async function read(root, id) {
  const resolved = await resolveDefinition(root, id);
  if (resolved.stat.size > MAX_BYTES) {
    const error = new Error('Definition exceeds the 2 MiB limit');
    error.code = 'KOMETA_DEFINITION_TOO_LARGE';
    throw error;
  }
  const content = await fs.promises.readFile(resolved.path, 'utf8');
  const inspected = validate(content, resolved.entry);
  return {
    id,
    label: resolved.entry.label,
    path: resolved.entry.path,
    content,
    sha256: sha256(content),
    rootKeys: inspected.rootKeys,
  };
}

async function preview(root, id, content) {
  const current = await read(root, id);
  const entry = definition(id);
  const inspected = validate(content, entry);
  return {
    valid: true,
    changed: current.content !== content,
    expectedSha256: current.sha256,
    rootKeys: inspected.rootKeys,
    diff: unifiedDiff(id, current.content, content),
  };
}

async function save(root, historyRoot, id, content, expectedSha256) {
  if (!/^[a-f0-9]{64}$/.test(String(expectedSha256 || ''))) {
    const error = new Error('A valid expected SHA-256 is required');
    error.code = 'KOMETA_DEFINITION_EXPECTED_SHA';
    throw error;
  }
  const initial = await resolveDefinition(root, id);
  return withFileLock(initial.path, async () => {
    const resolved = await resolveDefinition(root, id);
    validate(content, resolved.entry);
    const current = await fs.promises.readFile(resolved.path, 'utf8');
    const currentSha256 = sha256(current);
    if (currentSha256 !== expectedSha256) {
      const error = new Error('Definition changed on disk; reload before saving');
      error.code = 'KOMETA_DEFINITION_STALE';
      error.actualSha256 = currentSha256;
      throw error;
    }
    const snapshotDir = path.join(historyRoot, id);
    await fs.promises.mkdir(snapshotDir, { recursive: true });
    const snapshot = path.join(
      snapshotDir,
      `${timestamp()}-${crypto.randomBytes(4).toString('hex')}.yml`
    );
    await atomicWrite(snapshot, current);
    await atomicWrite(resolved.path, content);
    return {
      id,
      sha256: sha256(content),
      previousSha256: currentSha256,
      snapshot,
      changed: current !== content,
    };
  });
}

module.exports = {
  MAX_BYTES,
  atomicWrite,
  definition,
  list,
  preview,
  read,
  resolveDefinition,
  save,
  sha256,
  unifiedDiff,
  validate,
  withFileLock,
};
