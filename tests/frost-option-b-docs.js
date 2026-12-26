'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const allow = new Set([
  'docs/decisions/2026-12-20-athena-turn-routing.md',
  // Historical v4 staging guidance is not installed as native guidance.
  'integrations/openclaw/frost-core/guidance/FROST.md',
]);

const splitRequirement = /(?:\btalk\s+binds?\s+to\s+`?frost-voice\b|\b(?:all\s+other|other|conversational|chat\s+and\s+voice)\s+turns?\s+(?:go|goes|route|are routed)\s+to\s+`?frost-voice\b|\bfrost-voice\b.{0,80}\b(?:uses|is\s+tool-free|has\s+no\s+tools|must|is\s+required)\b)/i;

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

assert.match('Talk binds to\n`frost-voice`', splitRequirement);
assert.match('frost-voice uses the 4B model', splitRequirement);
assert.doesNotMatch('The frost-voice / frost-mind split is retired.', splitRequirement);

const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const currentDocs = read('docs/frost-command-center.md');
assert.match(currentDocs, /HEARTH Chat uses the canonical `frost` agent/);
assert.doesNotMatch(currentDocs, /\b4B\b|qwen3-4b|frost-(?:voice|mind)/i);

const operatingContract = read('integrations/openclaw/guidance-sync.cjs');
assert.match(operatingContract, /single `frost` agent/);
assert.doesNotMatch(operatingContract, /\b4B\b|qwen3-4b|frost-(?:voice|mind)/i);

const repositoryInstructions = read('AGENTS.md');
assert.match(repositoryInstructions, /Checked-in source contracts route supported fast paths deterministically and\s+other turns to `frost`/);
assert.match(repositoryInstructions, /Talk configuration guard rejects any agent other\s+than `frost`/);
assert.match(repositoryInstructions, /Full Option B—\s+including NEXUS ownership, explicit slot selection and other\s+runtime\s+boundaries—remains a target and is not deployment-qualified/);

for (const full of walk(root)) {
  const relative = path.relative(root, full).split(path.sep).join('/');
  if (allow.has(relative)) continue;
  const text = fs.readFileSync(full, 'utf8');
  assert.doesNotMatch(text, splitRequirement, `${relative}: split-era binding guidance remains`);
}

console.log('frost-option-b-docs: PASS');
