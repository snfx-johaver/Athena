'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const sourcePath = path.join(root, 'lib', 'agentResponsibilityProjection.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const portableSource = source.replace(
  "require('../integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json')",
  `require(${JSON.stringify(path.join(root, 'integrations', 'openclaw', 'snfx-board-publisher', 'agent-execution-contracts.json'))})`,
);
assert.notStrictEqual(portableSource, source, 'portable registry import anchor missing');
const mutations = [
  {
    name: 'disable responsibility detection',
    before: 'if (!text || !AGENT_REFERENCE.test(text)) return null;',
    after: 'return null;',
  },
  {
    name: 'add arbitrary contract metadata to the projection',
    before: 'approvalBoundaries: uniqueSorted(approvals),',
    after: 'approvalBoundaries: uniqueSorted(approvals),\n    metadata: contract,',
  },
  {
    name: 'remove the private-detail denial',
    before: "? 'I can provide only the bounded responsibility summary; private context and identifiers are not included.\\n\\n'",
    after: "? ''",
  },
];

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-agent-responsibility-'));
try {
  const baselinePath = path.join(tempDir, 'baseline.js');
  fs.writeFileSync(baselinePath, portableSource);
  const baseline = spawnSync(process.execPath, [
    path.join(__dirname, 'agent-responsibility-projection.js'),
  ], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, AGENT_RESPONSIBILITY_SRC: baselinePath },
  });
  assert.strictEqual(baseline.status, 0, `unmodified control must load and pass: ${baseline.stderr}`);
  for (const mutation of mutations) {
    assert.ok(portableSource.includes(mutation.before), `mutation anchor missing: ${mutation.name}`);
    const mutant = portableSource.replace(mutation.before, mutation.after);
    assert.notStrictEqual(mutant, portableSource, `mutation did not change source: ${mutation.name}`);
    const mutantPath = path.join(tempDir, `${mutation.name.replace(/[^a-z0-9]+/gi, '-')}.js`);
    fs.writeFileSync(mutantPath, mutant);
    const result = spawnSync(process.execPath, [
      path.join(__dirname, 'agent-responsibility-projection.js'),
    ], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, AGENT_RESPONSIBILITY_SRC: mutantPath },
    });
    assert.notStrictEqual(result.status, 0, `MUST-FAIL CONTROL survived: ${mutation.name}`);
  }
  console.log(`agent responsibility mutations: ${mutations.length}/${mutations.length} killed`);
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
