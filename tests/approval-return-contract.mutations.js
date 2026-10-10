'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CONTRACT = path.join(ROOT, 'lib', 'approvalContracts.js');
const FABRIC = path.join(ROOT, 'lib', 'agentFabric.js');
const TEST = path.join(__dirname, 'approval-return-contract.js');
const contractSource = fs.readFileSync(CONTRACT, 'utf8').replace(/\r\n/g, '\n');
const fabricSource = fs.readFileSync(FABRIC, 'utf8').replace(/\r\n/g, '\n');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-approval-return-'));

const mutations = [
  {
    label: 'bypassing external-message approval',
    file: 'contract',
    anchor: "  ['external_message', /(?:^|[._-])(?:send|reply|forward)(?:$|[._-])/i],",
    replacement: "  ['external_message', /never-match-external-message/],",
  },
  {
    label: 'leaking token fields into the preview',
    file: 'contract',
    anchor: 'const SENSITIVE_KEY = /(?:authorization|cookie|credential|password|passwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|session[_-]?id)/i;',
    replacement: 'const SENSITIVE_KEY = /never-sensitive/;',
  },
  {
    label: 'allowing parameter drift under the same fingerprint',
    file: 'contract',
    anchor: "  return crypto.createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');",
    replacement: "  return '0'.repeat(64);",
  },
  {
    label: 'converting approval into a generic denial',
    file: 'fabric',
    anchor: '              approvalRequired: envelope,',
    replacement: "              denial: 'Permission denied',",
  },
];

let caught = 0;
try {
  for (const mutation of mutations) {
    const source = mutation.file === 'contract' ? contractSource : fabricSource;
    assert.strictEqual(source.split(mutation.anchor).length - 1, 1,
      `mutation anchor must be unique: ${mutation.label}`);
    const mutant = source.replace(mutation.anchor, mutation.replacement);
    const mutantPath = path.join(tempDir, `${caught}-${mutation.file}.js`);
    fs.writeFileSync(mutantPath, mutant);
    const env = { ...process.env };
    if (mutation.file === 'contract') env.APPROVAL_CONTRACT_SRC = mutantPath;
    else env.APPROVAL_FABRIC_SRC = mutantPath;
    const result = spawnSync(process.execPath, [TEST], {
      cwd: ROOT,
      encoding: 'utf8',
      env,
    });
    assert.notStrictEqual(result.status, 0, `MUST-FAIL CONTROL: ${mutation.label}`);
    caught += 1;
    console.log(`  \u2713 caught ${mutation.label}`);
  }
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

console.log(`\napproval return mutations: ${caught}/${mutations.length} caught\n`);
