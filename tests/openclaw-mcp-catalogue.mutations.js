'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SOURCE = path.join(ROOT, 'integrations', 'openclaw', 'safe-mcp-catalogue.js');
const TEST = path.join(__dirname, 'openclaw-mcp-catalogue.js');
const original = fs.readFileSync(SOURCE, 'utf8').replace(/\r\n/g, '\n');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-openclaw-mcp-catalogue-'));

const mutations = [
  [
    'reintroducing launch output',
    '      id: serverId,\n      displayName,',
    '      id: serverId,\n      displayName,\n      launch: status.launch,',
  ],
  [
    'spreading raw status/config fields',
    '    const server = {\n      id: serverId,',
    '    const server = {\n      ...status,\n      id: serverId,',
  ],
  [
    'interpolating the endpoint-bearing launch into display output',
    '    const displayName = safeDescription(policyServer.displayName) || `MCP server ${index + 1}`;',
    '    const displayName = status.launch || safeDescription(policyServer.displayName) || `MCP server ${index + 1}`;',
  ],
];

let caught = 0;
try {
  for (const [label, anchor, replacement] of mutations) {
    assert.strictEqual(original.split(anchor).length - 1, 1, `mutation anchor must be unique: ${label}`);
    const mutant = original.replace(anchor, replacement);
    assert.notStrictEqual(mutant, original, `mutation must change source: ${label}`);
    const mutantPath = path.join(tempDir, `${caught}.js`);
    fs.writeFileSync(mutantPath, mutant);
    const result = spawnSync(process.execPath, [TEST], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, OPENCLAW_MCP_CATALOGUE_SRC: mutantPath },
    });
    assert.notStrictEqual(result.status, 0, `MUST-FAIL CONTROL: ${label}`);
    caught += 1;
    console.log(`  \u2713 caught ${label}`);
  }
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

console.log(`\nOpenClaw MCP catalogue mutations: ${caught}/${mutations.length} caught\n`);
