#!/usr/bin/env node
'use strict';

// Mutation control for tests/frost-search-context-bound.js. Each mutant edits a
// COPY of app.js (never the tracked file) and the suite must fail against it.
// A mutation whose anchor does not match is a survivor, never a pass.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SUITE = path.join(__dirname, 'frost-search-context-bound.js');
const TARGET = path.join(__dirname, '..', 'public', 'js', 'app.js');
const ORIGINAL = fs.readFileSync(TARGET, 'utf8');

const MUTANTS = [
  { name: 'forward search context to the model', from: 'message && !message.searchContext && [', to: 'message && [' },
  { name: 'remove the history cap', from: '}).slice(-13).map(', to: '}).map(' },
  { name: 'forward provenance markers', from: 'return { role: message.role, content: message.content };',
    to: 'return message;' },
];

function run(env) {
  return spawnSync(process.execPath, [SUITE], { env: { ...process.env, ...env }, encoding: 'utf8' });
}

console.log('frost-search-context-bound.mutations');
let failures = 0;
const baseline = run({});
if (baseline.status !== 0) {
  console.log('  \u2717 baseline passes unmutated');
  process.exit(1);
}
console.log('  \u2713 baseline passes unmutated');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-bound-'));
try {
  for (const mutant of MUTANTS) {
    if (!ORIGINAL.includes(mutant.from)) {
      failures++;
      console.log('  \u2717 ' + mutant.name + ': anchor did not match (survivor)');
      continue;
    }
    const copy = path.join(dir, 'app.js');
    fs.writeFileSync(copy, ORIGINAL.replace(mutant.from, mutant.to));
    const result = run({ SEARCH_CONTEXT_SRC: copy });
    if (result.status === 0) {
      failures++;
      console.log('  \u2717 ' + mutant.name + ': suite still passed (survivor)');
    } else console.log('  \u2713 ' + mutant.name + ': killed');
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
if (failures) {
  console.log('frost-search-context-bound.mutations: FAILED');
  process.exit(1);
}
console.log('frost-search-context-bound.mutations: all mutants killed');
