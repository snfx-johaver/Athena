'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const sourcePath = path.join(root, 'lib', 'mcpTrustBoundary.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const needle = 'if (input.webSearch === true) {';
assert.ok(source.includes(needle), 'negative control anchor must exist');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-mcp-boundary-'));
const mutantPath = path.join(tempDir, 'lib', 'mcpTrustBoundary.js');
fs.mkdirSync(path.dirname(mutantPath), { recursive: true });
const sharedPath = path.join(tempDir, 'public', 'js', 'frost', 'sourcePolicy.js');
fs.mkdirSync(path.dirname(sharedPath), { recursive: true });
fs.copyFileSync(path.join(root, 'public', 'js', 'frost', 'sourcePolicy.js'), sharedPath);

try {
  fs.writeFileSync(mutantPath, source);
  const baseline = spawnSync(process.execPath, [path.join(__dirname, 'mcp-web-grounding-isolation.js')], {
    cwd: root, encoding: 'utf8', env: { ...process.env, MCP_BOUNDARY_SRC: mutantPath },
  });
  assert.strictEqual(baseline.status, 0, `temporary module baseline failed:\n${baseline.stdout}\n${baseline.stderr}`);
  fs.writeFileSync(mutantPath, source.replace(needle, 'if (false) {'));
  const result = spawnSync(process.execPath, [path.join(__dirname, 'mcp-web-grounding-isolation.js')], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, MCP_BOUNDARY_SRC: mutantPath },
  });
  assert.notStrictEqual(result.status, 0,
    'MUST-FAIL CONTROL: disabling the server web-search denial must make the regression test fail');
  assert.match(`${result.stdout}\n${result.stderr}`, /trusted-private[\s\S]*untrusted-web|untrusted-web[\s\S]*trusted-private/,
    'the killed mutant must fail on the changed trust decision, not an unrelated test error');
  console.log('\nMCP web-grounding isolation negative control');
  console.log('  \u2713 disabling the web-search denial is detected\n');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
