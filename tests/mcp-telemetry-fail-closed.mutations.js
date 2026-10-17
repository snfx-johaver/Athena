'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const suite = path.join(__dirname, 'mcp-telemetry-fail-closed.js');
const routedSuite = path.join(__dirname, 'routed-capability-evidence.js');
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
for (const name of ['capabilityProfiles.js', 'mcpTelemetryContract.js', 'mcpToolLoop.js', 'aiStreamRelay.js']) {
  fs.copyFileSync(path.join(root, 'lib', name), path.join(tempDir, name));
}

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
    anchor: "if (toolRequirement.mode === 'required' && !requiredToolSatisfied\n        && toolRequirement.capability !== 'routed-read'\n        && (toolRequirement.capability !== 'message-read' || requiredToolAttempted)) {\n      return {",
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
    anchor: "const connectorRequirement = connectorTelemetryToolRequirement(\n    mcpBoundary.reason === 'public-source-request' ? '' : latestUserText);",
    replacement: "const connectorRequirement = { mode: 'optional', namespaces: [], evidence: null };",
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
  {
    name: 'routed reads accept documentation as concrete evidence',
    target: 'contract',
    routed: true,
    anchor: 'if (metadata.test(operation)) return false;',
    replacement: 'if (metadata.test(operation)) return true;',
  },
  {
    name: 'routed wrapper reads accept undiscovered operations',
    target: 'contract',
    routed: true,
    anchor: 'discovered.has(`${namespace}__${args?.tool}`) && wrapperReadPayload(value, args?.tool)',
    replacement: 'wrapperReadPayload(value, args?.tool)',
  },
  {
    name: 'routed evidence ignores semantic tool failures',
    target: 'contract',
    routed: true,
    anchor: "value.success === false || value.ok === false || value.error",
    replacement: 'false',
  },
  {
    name: 'routed wrappers accept arbitrary metadata instead of the successful payload',
    target: 'contract',
    routed: true,
    anchor: "if (hasReadPayload(value.data)) return true;",
    replacement: "if (Object.keys(value).some(key => key !== 'success')) return true;",
  },
  {
    name: 'routed prose leaks before concrete evidence',
    target: 'loop',
    routed: true,
    anchor: "&& (toolRequirement.mode !== 'required' || requiredToolSatisfied)",
    replacement: '&& true',
  },
  {
    name: 'routed schema disclosure ends the required read instead of allowing a later round',
    target: 'loop',
    routed: true,
    anchor: "&& toolRequirement.capability !== 'routed-read'",
    replacement: '&& true',
  },
  {
    name: 'routed round diagnostics omit stopped native calls',
    target: 'loop',
    routed: true,
    anchor: 'nativeCallCount: nativeCalls.length,',
    replacement: 'nativeCallCount: wantsTools ? nativeCalls.length : 0,',
  },
  {
    name: 'routed round diagnostics expose an ungranted model name',
    target: 'loop',
    routed: true,
    anchor: 'nativeCalls.map(call => call.name).filter(grantedName)',
    replacement: 'nativeCalls.map(call => call.name)',
  },
  {
    name: 'an invalid index category is mistaken for an unavailable read capability',
    target: 'loop',
    routed: true,
    anchor: 'if (recoveryArgs) {',
    replacement: 'if (false) {',
  },
];

function run(env = {}, targetSuite = suite) {
  return spawnSync(process.execPath, [targetSuite], {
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
  const routedBaseline = run({}, routedSuite);
  assert.strictEqual(routedBaseline.status, 0,
    `routed baseline must be green:\n${routedBaseline.stdout}\n${routedBaseline.stderr}`);

  let caught = 0;
  for (const mutation of mutations) {
    const original = originals[mutation.target];
    const hits = original.split(mutation.anchor).length - 1;
    assert.strictEqual(hits, 1, `mutation anchor must be unique: ${mutation.name}`);
    const mutant = original.replace(mutation.anchor, mutation.replacement);
    assert.notStrictEqual(mutant, original, `mutation must change source: ${mutation.name}`);
    const mutantPath = path.join(tempDir, `${mutation.target}-${caught}.js`);
    fs.writeFileSync(mutantPath, mutant);
    const env = mutation.target === 'contract'
      ? { MCP_TELEMETRY_CONTRACT_SRC: mutantPath, ROUTED_READ_CONTRACT_SRC: mutantPath }
      : mutation.target === 'loop'
        ? { MCP_TOOL_LOOP_SRC: mutantPath, ROUTED_READ_LOOP_SRC: mutantPath }
        : mutation.target === 'server'
          ? { MCP_SERVER_SRC: mutantPath, ROUTED_READ_SERVER_SRC: mutantPath }
          : { MCP_APP_SRC: mutantPath, ROUTED_READ_APP_SRC: mutantPath };
    const selectedSuite = mutation.routed ? routedSuite : suite;
    // Prove the temporary module can actually load before counting a mutant.
    fs.writeFileSync(mutantPath, original);
    const control = run(env, selectedSuite);
    assert.strictEqual(control.status, 0, `temporary baseline failed: ${mutation.name}\n${control.stdout}\n${control.stderr}`);
    fs.writeFileSync(mutantPath, mutant);
    const result = run(env, selectedSuite);
    assert.notStrictEqual(result.status, 0,
      `MUST-FAIL CONTROL missed: ${mutation.name}\n${result.stdout}\n${result.stderr}`);
    caught += 1;
    console.log(`  \u2713 caught: ${mutation.name}`);
  }
  console.log(`\n  ${caught}/${mutations.length} mutants caught\n`);
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
