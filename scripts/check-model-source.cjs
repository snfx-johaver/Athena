'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const forbidden = /ollama|:\s*11434\b|\b[\w-]*port["']?\s*[:=]\s*["']?11434\b/i;
const self = 'scripts/check-model-source.cjs';

function excluded(file) {
  return file === self || file === 'CHANGELOG.md' || file.startsWith('docs/');
}

function inspect(records) {
  return records.filter(({ file, content }) => !excluded(file)
    && (forbidden.test(file) || forbidden.test(content))).map(row => row.file);
}

function assertControls() {
  const assert = require('node:assert/strict');
  for (const content of ['provider: ollama', '/api/ollama/chat', 'OLLAMA_HOST=x',
    'http://localhost:11434/v1', 'MODEL_PORT=11434', '{"port": 11434}']) {
    assert.deepEqual(inspect([{ file: 'lib/control.js', content }]), ['lib/control.js']);
    assert.deepEqual(inspect([{ file: 'tests/control.js', content }]), ['tests/control.js']);
  }
  assert.deepEqual(inspect([{ file: 'lib/control.js', content: 'http://localhost:8080/v1' },
    { file: 'mesh.json', content: '[11434,0.11434,1]' },
    { file: 'integrity.lock', content: 'abcdef11434fedcba' }]), []);
}

function check(root = path.resolve(__dirname, '..')) {
  assertControls();
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  if (!files.length) throw new Error('Source enumeration is empty');
  const records = [...new Set(files)].filter(file => fs.existsSync(path.join(root, file)))
    .map(file => {
      const absolute = path.join(root, file);
      if (!fs.statSync(absolute).isFile()) throw new Error('Source path is not a regular file: ' + file);
      return { file, content: fs.readFileSync(absolute).toString('utf8') };
    });
  const failures = inspect(records);
  if (failures.length) throw new Error('Retired backend references remain in: ' + failures.join(', '));
  console.log('Model source gate passed; only docs/, CHANGELOG.md and checker self are excluded.');
}

if (require.main === module) {
  try { check(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { check, inspect, assertControls };
