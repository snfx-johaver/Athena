'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const { execFileSync, spawnSync } = require('node:child_process');

if (typeof vm.SourceTextModule !== 'function') {
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', __filename], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exit(result.status === null ? 1 : result.status);
}

const root = path.join(__dirname, '..');
const deleted = new Set(execFileSync('git', ['ls-files', '-z', '--deleted'],
  { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean));
const files = [...new Set(execFileSync('git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean))]
  .filter(file => /\.(?:js|cjs|mjs)$/.test(file) && !file.startsWith('public/')
    && !deleted.has(file));
if (!files.includes('server.js') || !files.some(file => file.startsWith('lib/'))) {
  throw new Error('Server syntax enumeration missed required source files');
}

// Compiling a wrapper checks CommonJS without importing or executing services.
const packageTypes = new Map();
function isModule(full) {
  if (full.endsWith('.mjs')) return true;
  if (full.endsWith('.cjs')) return false;
  for (let dir = path.dirname(full); ; dir = path.dirname(dir)) {
    if (packageTypes.has(dir)) return packageTypes.get(dir) === 'module';
    const packageFile = path.join(dir, 'package.json');
    if (fs.existsSync(packageFile)) {
      const type = JSON.parse(fs.readFileSync(packageFile, 'utf8')).type || 'commonjs';
      packageTypes.set(dir, type);
      return type === 'module';
    }
    if (dir === root) throw new Error(`Cannot determine package scope for ${full}`);
  }
}
for (const file of files) {
  const full = path.join(root, file);
  const source = fs.readFileSync(full, 'utf8').replace(/^#![^\n]*\n/, '\n');
  if (isModule(full)) {
    new vm.SourceTextModule(source, { identifier: file });
  } else {
    new vm.Script(Module.wrap(source), { filename: file });
  }
}
console.log(`Server/tool syntax: ${files.length} files compiled without execution`);
