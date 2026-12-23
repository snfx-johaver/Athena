'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const allow = new Set([
  'docs/decisions/2026-12-20-athena-turn-routing.md',
]);

function walk(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', '.git', '.tmp'].includes(entry.name)) files.push(...walk(full));
    } else if (entry.name.endsWith('.md')) files.push(full);
  }
  return files;
}

for (const directory of [
  path.join(root, 'docs'),
  path.join(root, 'scripts', 'repro'),
]) {
  for (const full of walk(directory)) {
  const relative = path.relative(root, full).split(path.sep).join('/');
  if (allow.has(relative)) continue;
  const text = fs.readFileSync(full, 'utf8');
  assert.doesNotMatch(text,
    /(?:Talk\s+binds?\s+to\s+`?frost-voice|Every other conversational turn goes to\s+`?frost-voice|goes to\s+`?frost-mind|frost-voice uses local)/i,
    `${relative}: split-era binding guidance remains`);
  }
}

console.log('frost-option-b-docs: PASS');
