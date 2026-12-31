#!/usr/bin/env node
'use strict';

// Copy-only reconciliation of an installed native workspace into its canonical path.
// Dependency-free so it can run in a one-off stock Gateway container. Dry run unless --apply.
// Procedure: docs/athena-lifecycle.md, "Reconciling an installed native workspace".

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const GUIDANCE = ['AGENTS.md', 'SOUL.md', 'IDENTITY.md', 'USER.md',
  'frost-writing.md', 'frost-calls.md'];
const MARKER = '.athena-workspace-reconciled.json';

const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const lstat = file => fs.lstatSync(file, { throwIfNoEntry: false });

function listFiles(root, relative = '') {
  const files = [];
  for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...listFiles(root, name));
    else if (entry.isFile()) files.push(name);
    else throw new Error(`Refusing link or special file: ${path.join(root, name)}`);
  }
  return files.sort();
}

function directory(value, label) {
  const resolved = path.resolve(value);
  if (!lstat(resolved)?.isDirectory()) throw new Error(`${label} must be an existing directory: ${resolved}`);
  return fs.realpathSync(resolved);
}

const overlaps = (a, b) => a === b || a.startsWith(`${b}${path.sep}`) || b.startsWith(`${a}${path.sep}`);

function reconcileWorkspace({ from, to, guidance, backup, apply = false }) {
  const source = directory(from, '--from');
  const target = path.resolve(to);
  if (lstat(target) && directory(target, '--to') !== target) {
    throw new Error(`--to must not be reached through a link: ${target}`);
  }
  if (overlaps(source, target)) throw new Error('--from and --to must be separate directories');
  if (!guidance) throw new Error('--guidance is required');
  const root = directory(guidance, '--guidance');
  const guidanceFiles = new Map();
  for (const name of GUIDANCE) {
    const file = path.join(root, name);
    if (!lstat(file)?.isFile()) throw new Error(`Missing guidance file: ${file}`);
    guidanceFiles.set(name, file);
  }

  const marker = path.join(target, MARKER);
  if (lstat(marker)) {
    if (!lstat(marker).isFile()) throw new Error('Invalid reconciliation receipt');
    const receipt = JSON.parse(fs.readFileSync(marker, 'utf8'));
    if (!receipt || receipt.applied !== true || receipt.from !== source || receipt.to !== target ||
        !receipt.files || typeof receipt.files !== 'object') {
      throw new Error('Reconciliation receipt does not match these workspaces');
    }
    const hashes = {};
    for (const [name, file] of guidanceFiles) {
      const current = path.join(target, name);
      const hash = sha256(file);
      if (!lstat(current)?.isFile() || sha256(current) !== hash || receipt.files[name] !== hash) {
        throw new Error(`Reconciled guidance differs from receipt or repository: ${name}`);
      }
      hashes[name] = hash;
    }
    return { from: source, to: target, applied: false, alreadyReconciled: true, files: hashes };
  }

  // Later entries win: the six repository guidance files override the installed copies.
  const inputs = new Map(listFiles(source).map(name => [name, path.join(source, name)]));
  if (inputs.has(MARKER)) throw new Error(`Source contains reserved receipt: ${MARKER}`);
  for (const [name, file] of guidanceFiles) {
    inputs.set(name, file);
  }

  const existing = lstat(target) ? listFiles(target) : [];
  const report = { from: source, to: target, applied: false, added: [], replaced: [], unchanged: [],
    targetOnly: existing.filter(name => !inputs.has(name)), files: {} };
  for (const [name, input] of inputs) {
    const parts = name.split('/');
    for (let depth = 1; depth < parts.length; depth++) {
      const parent = lstat(path.join(target, ...parts.slice(0, depth)));
      if (parent && !parent.isDirectory()) throw new Error(`File/directory clash: ${name}`);
    }
    const current = lstat(path.join(target, name));
    if (current && !current.isFile()) throw new Error(`File/directory clash: ${name}`);
    report.files[name] = sha256(input);
    if (!current) report.added.push(name);
    else if (sha256(path.join(target, name)) === report.files[name]) report.unchanged.push(name);
    else report.replaced.push(name);
  }
  if (!apply) return report;

  if (!backup) throw new Error('--backup is required with --apply');
  const saved = path.resolve(backup);
  if (lstat(saved)) throw new Error(`--backup must not already exist: ${saved}`);
  if (overlaps(saved, source) || overlaps(saved, target)) {
    throw new Error('--backup must be outside both workspaces');
  }
  fs.mkdirSync(saved, { recursive: true, mode: 0o700 });
  // Preserve every file about to be replaced before the first write.
  for (const name of report.replaced) {
    const copy = path.join(saved, 'replaced', name);
    fs.mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(target, name), copy, fs.constants.COPYFILE_EXCL);
  }
  for (const name of [...report.added, ...report.replaced]) {
    const output = path.join(target, name);
    fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o700 });
    fs.copyFileSync(inputs.get(name), output,
      report.added.includes(name) ? fs.constants.COPYFILE_EXCL : 0);
    if (sha256(output) !== report.files[name]) throw new Error(`Readback mismatch: ${name}`);
  }
  for (const [name, file] of guidanceFiles) {
    if (sha256(file) !== report.files[name] || sha256(path.join(target, name)) !== report.files[name]) {
      throw new Error(`Guidance readback mismatch: ${name}`);
    }
  }
  report.applied = true;
  const receipt = `${JSON.stringify(report, null, 2)}\n`;
  fs.writeFileSync(path.join(saved, 'receipt.json'), receipt, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(path.join(target, MARKER), receipt, { flag: 'wx', mode: 0o600 });
  return report;
}

module.exports = { reconcileWorkspace, GUIDANCE, MARKER };

if (require.main === module) {
  try {
    const { values } = require('node:util').parseArgs({ options: {
      from: { type: 'string' }, to: { type: 'string' }, guidance: { type: 'string' },
      backup: { type: 'string' }, apply: { type: 'boolean' },
    } });
    if (!values.from || !values.to) {
      throw new Error('Usage: --from <dir> --to <dir> --guidance <dir> [--apply --backup <new dir>]');
    }
    console.log(JSON.stringify(reconcileWorkspace(values), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
