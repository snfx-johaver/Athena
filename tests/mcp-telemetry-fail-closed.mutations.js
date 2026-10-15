'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const suite = path.join(__dirname, 'mcp-telemetry-fail-closed.js');
const contractPath = path.join(root, 'lib', 'mcpTelemetryContract.js');
const loopPath = path.join(root, 'lib', 'mcpToolLoop.js');
const serverPath = path.join(root, 'server.js');
const appPath = path.join(root, 'public', 'js', 'app.js');
const originals = {
  contract: fs.readFileSync(contractPath, 'utf8'),
  loop: fs.readFileSync(loopPath, 'utf8'),
  server: fs.readFileSync(serverPath, 'utf8'),
  app: fs.readFileSync(appPath, 'utf8'),
};
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-mcp-telemetry-mutants-'));

const mutations = [
  {
    name: 'live connector telemetry is downgraded from required to optional',
    target: 'contract',
    anchor: "mode: 'required',\n    capability: 'connector-telemetry',",
    replacement: "mode: 'optional',\n    capability: 'connector-telemetry',",
  },
  {
    name: 'message reads are downgraded to optional model-only answers',
    target: 'contract',
    anchor: "mode: 'required',\n      capability: 'message-read',",
    replacement: "mode: 'optional',\n      capability: 'message-read',",
  },
  {
    name: 'model prose is streamed before required evidence exists',
    target: 'loop',
    anchor: "&& (toolRequirement.mode !== 'required' || requiredToolSatisfied)",
    replacement: '&& true',
  },
  {
    name: 'a failed required tool is allowed to continue to another model request',
    target: 'loop',
    anchor: "if (toolRequirement.mode === 'required' && !requiredToolSatisfied\n        && (toolRequirement.capability !== 'message-read' || requiredToolAttempted)) {\n      return {",
    replacement: "if (false) {\n      return {",
  },
  {
    name: 'documentation is mistaken for message-read evidence',
    target: 'loop',
    anchor: '&& (!evidenceTools || evidenceTools.includes(name))',
    replacement: '&& true',
  },
  {
    name: 'chat discovery is mistaken for received-message evidence',
    target: 'loop',
    anchor: 'const evidenceTools = toolRequirement.evidenceToolNames || toolRequirement.toolNames;',
    replacement: 'const evidenceTools = toolRequirement.toolNames;',
  },
  {
    name: 'budget synthesis receives executable tools',
    target: 'loop',
    anchor: '      tools: null,',
    replacement: '      tools,',
  },
  {
    name: 'route classification calls a model before applying the required telemetry contract',
    target: 'server',
    anchor: 'const toolRequirement = connectorTelemetryToolRequirement(text);',
    replacement: "const toolRequirement = { mode: 'optional', namespaces: [], evidence: null };",
  },
  {
    name: 'direct chat ignores required telemetry unless the MCP toggle is enabled',
    target: 'server',
    anchor: "const mcpRequested = req.body.mcp === true || directToolRequirement.mode === 'required';",
    replacement: 'const mcpRequested = req.body.mcp === true;',
  },
  {
    name: 'direct chat performs model selection before required telemetry preflight',
    target: 'server',
    anchor: 'const directToolRequirement = connectorTelemetryToolRequirement(latestUserText);',
    replacement: "const directToolRequirement = { mode: 'optional', namespaces: [], evidence: null };",
  },
  {
    name: 'client routing discards required telemetry failure and delegates to an agent',
    target: 'app',
    anchor: 'if (!response.ok && body && body.requiredTelemetryUnavailable === true) {',
    replacement: 'if (false) {',
  },
  {
    name: 'client routing treats telemetry preflight transport failure as permission to delegate',
    target: 'app',
    anchor: 'if (requiredTelemetryLabel) {',
    replacement: 'if (false) {',
  },
  {
    name: 'Search-enabled dispatch drops the explicit private read route',
    target: 'app',
    anchor: "return profile !== 'web-research' && profile !== 'conversation-basic';",
    replacement: 'return false;',
  },
  {
    name: 'Search-enabled dispatch only honors messaging and drops other private profiles',
    target: 'app',
    anchor: "return profile !== 'web-research' && profile !== 'conversation-basic';",
    replacement: "return profile === 'communications-read' || profile === 'whatsapp-message-read';",
  },
];

function run(env = {}) {
  return spawnSync(process.execPath, [suite], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

console.log('\nMCP telemetry fail-closed mutation control\n');

try {
  const baseline = run();
  assert.strictEqual(baseline.status, 0,
    `baseline must be green before mutation results mean anything:\n${baseline.stdout}\n${baseline.stderr}`);

  let caught = 0;
  for (const mutation of mutations) {
    const original = originals[mutation.target];
    const hits = original.split(mutation.anchor).length - 1;
    assert.strictEqual(hits, 1, `mutation anchor must be unique: ${mutation.name}`);
    const mutant = original.replace(mutation.anchor, mutation.replacement);
    assert.notStrictEqual(mutant, original, `mutation must change source: ${mutation.name}`);
    const mutantPath = path.join(tempDir, `${mutation.target}-${caught}.js`);
    fs.writeFileSync(mutantPath, mutant);
    const result = run(mutation.target === 'contract'
      ? { MCP_TELEMETRY_CONTRACT_SRC: mutantPath }
      : mutation.target === 'loop'
        ? { MCP_TOOL_LOOP_SRC: mutantPath }
        : mutation.target === 'server'
          ? { MCP_SERVER_SRC: mutantPath }
          : { MCP_APP_SRC: mutantPath });
    assert.notStrictEqual(result.status, 0,
      `MUST-FAIL CONTROL missed: ${mutation.name}\n${result.stdout}\n${result.stderr}`);
    caught += 1;
    console.log(`  \u2713 caught: ${mutation.name}`);
  }
  console.log(`\n  ${caught}/${mutations.length} mutants caught\n`);
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
