'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { DatabaseSync } = require('node:sqlite');
const { pathToFileURL } = require('node:url');
const { FILES, SUPPORT, CANDIDATE_2026_11_1, patchAuthoritySource, prepareAgentRunAuthorityPatch,
  prepareAgentRunAuthorityPatch2026111 } =
  require('../integrations/openclaw/agent-run-authority.cjs');

const integration = path.join(__dirname, '../integrations/openclaw');
const bridgeText = fs.readFileSync(path.join(integration, 'plugin-effect-context.mjs'), 'utf8');

function checkPatcher() {
  assert.equal(createHash('sha256').update(bridgeText.replace(/\r?\n/g, '\r\n')).digest('hex'),
    FILES[4][2], 'Repository helper must reproduce the exact reviewed CRLF module');
  const fixtures = [
    '\t\t\tsessionId: options?.sessionId,\n\t\t\ttoolBindings: options?.toolBindings,',
    'import { normalizeToolParameterSchema } from "@openclaw/ai/internal/tool-schema";\n'
      + '\t\trunId: options?.runId,\n\t\ttrigger: options?.trigger,',
    'export { resolveSessionPermissionExecPolicy as S, nativePolicy };\n',
    'import { t as prepareReplyToolAuthority } from "./reply-tool-authority-Bx3PD_Qi.mjs";\n'
      + '\t\t}, runPrepared);',
  ];
  for (let i = 0; i < fixtures.length; i++) {
    const output = patchAuthoritySource(FILES[i][0], fixtures[i]);
    assert.notEqual(output, fixtures[i]);
    if (i === 2) assert.equal(output, fixtures[i] + 'export { intersectSessionPermissionModes };\n');
    assert.throws(() => patchAuthoritySource(FILES[i][0], ''), /anchor missing or ambiguous/);
    assert.throws(() => patchAuthoritySource(FILES[i][0], fixtures[i] + fixtures[i]),
      /anchor missing or ambiguous/);
    assert.throws(() => patchAuthoritySource(FILES[i][0], output), /anchor missing or ambiguous/);
  }
  assert.throws(() => patchAuthoritySource('../unreviewed.mjs', ''), /Unreviewed/);
  const forwarded = patchAuthoritySource(FILES[0][0], fixtures[0]);
  const options = { sessionId: 'host-session', runId: 'host-run', toolBindings: {} };
  assert.equal(vm.runInNewContext(`({${forwarded}})`, { options }).runId, options.runId);
  const hook = patchAuthoritySource(FILES[1][0], fixtures[1]).replace(/^import .*;\n/gm, '');
  const executionSessionKey = 'agent:main:fixture', executionAgentId = 'main';
  let captured;
  vm.runInNewContext(`({${hook}})`, { options, executionSessionKey, executionAgentId,
    createPluginPermissionReader: binding => { captured = binding; return () => {}; } });
  assert.equal(captured.runId, options.runId);
  assert.equal(captured.sessionId, options.sessionId);
  assert.equal(captured.sessionKey, executionSessionKey);
  assert.equal(captured.agentId, executionAgentId);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-authority-pin-'));
  try {
    fs.mkdirSync(path.join(directory, 'dist'));
    fs.writeFileSync(path.join(directory, 'dist', SUPPORT[0][0]), 'unreviewed');
    assert.throws(() => prepareAgentRunAuthorityPatch(directory), /SHA-256 mismatch/);
    assert.deepEqual(fs.readdirSync(path.join(directory, 'dist')), [SUPPORT[0][0]],
      'Preflight failure must not write even one output');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function checkBridge(bridgeSource = bridgeText) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE policy (id INTEGER PRIMARY KEY, value TEXT)');
  const initial = { sessionId: 'fixture-session', lifecycleRevision: 'fixture-revision', permissionMode: 'full' };
  const put = value => db.prepare('INSERT OR REPLACE INTO policy VALUES (1,?)').run(JSON.stringify(value));
  const read = () => {
    const row = db.prepare('SELECT value FROM policy WHERE id=1').get();
    return row ? JSON.parse(row.value) : undefined;
  };
  let source = 1, live = true, releases = 0, retains = 0, reads = 0, ownerError = false;
  // This adapter exercises scope semantics, not the installed native database owner.
  const prepare = async ({ assertActive }) => {
    assertActive();
    if (ownerError) throw new Error('Planted native owner failure');
    const capturedSource = source;
    return { loaded: { entry: read() }, readPlan: { retainNative() {
      retains++;
      let retained = true;
      return { readCurrent() {
        reads++;
        assert(retained && source === capturedSource, 'Planted source replacement');
        return read();
      }, release() { retained = false; releases++; } };
    } } };
  };
  const intersect = (retained, current) => {
    if (retained === current) return retained;
    if (retained === 'read-only' || current === 'read-only') return 'read-only';
    if (retained === 'full') return current;
    if (current === 'full') return retained;
    if (retained === undefined || current === undefined) throw new Error('default and explicit permissions');
    return retained === 'guarded' || current === 'guarded' ? 'guarded' : 'workspace';
  };
  const bridge = vm.runInNewContext(bridgeSource.replace(/^import .*;\r?$/gm, '')
    .replace(/\bexport /g, '') + '\n({withPluginEffectContext,createPluginPermissionReader})',
  { AsyncLocalStorage, prepareGatewaySessionEntryReadOnlyInWorker: prepare,
    intersectSessionPermissionModes: intersect });
  const binding = { agentId: 'main', sessionKey: 'agent:main:fixture',
    sessionId: initial.sessionId, runId: '12345678-1234-4234-8234-123456789abc',
    permissionMode: 'full', assertCurrent() { assert(live, 'Planted revoked run'); } };
  const keeperDirectory = path.join(integration, 'snfx-keeper-native');
  const rawKeeperSource = fs.readFileSync(path.join(keeperDirectory, 'index.mjs'), 'utf8');
  assert.equal(rawKeeperSource.split("'./board-tools.mjs'").length, 2);
  const keeperSource = rawKeeperSource
    .replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';",
      'const definePluginEntry = entry => entry;')
    .replace("'./board-tools.mjs'", JSON.stringify(pathToFileURL(path.join(keeperDirectory, 'board-tools.mjs')).href));
  const keeper = await import('data:text/javascript;base64,' + Buffer.from(keeperSource).toString('base64'));
  const endpoint = 'https://keeper.invalid/api/frost/keeper-native';
  const runtimeConfig = { plugins: { entries: { 'snfx-keeper-native': { enabled: true, config: { endpoint } } } } };
  const context = { ...binding, assertInvocationCurrent: binding.assertCurrent,
    getRuntimeConfig: () => runtimeConfig };
  let requests = 0;
  const params = { idempotency_key: 'fixture', kind: 'device', name: 'fixture',
    observed_at: '2026-10-25T12:00:00Z', identities: [{ namespace: 'fixture', key: 'fixture' }] };
  const tool = () => keeper.createKeeperTools({ config: { endpoint }, context,
    fetchImpl: async () => { requests++; return { ok: true, text: async () => '{"fixture":true}' }; } })
    .find(item => item.name === 'keeper_entity_resolve');
  const prepareWrite = (t, signal) => t.prepareBeforeToolCallParams(params, {
    toolCallId: 'fixture-call', signal,
    hookContext: { ...binding, getPermissionMode: bridge.createPluginPermissionReader(binding) },
  });
  const finalize = (t, prepared) => t.finalizeBeforeToolCallParams(prepared, prepared);
  const tokenName = 'SNFX_KNOWLEDGE_WRITE_TOKEN', previous = process.env[tokenName];
  process.env[tokenName] = 'fixture-only-not-a-real-credential-0000000000000000';
  try {
    for (const mode of ['full', 'guarded', 'workspace', undefined]) {
      put({ ...initial, permissionMode: mode });
      await bridge.withPluginEffectContext({ ...binding, permissionMode: mode }, async () => {
        const t = tool(), prepared = finalize(t, await prepareWrite(t));
        assert.equal((await t.execute('fixture-call', prepared)).structuredContent.fixture, true);
        await assert.rejects(t.execute('fixture-call', prepared), /final effect authority/);
      });
    }
    const positiveRequests = requests;
    for (const mutation of ['restrict-finalize', 'restrict-effect', 'delete', 'session', 'revision',
      'source', 'invalid', 'run', 'abort', 'arguments']) {
      put(initial); live = true;
      await bridge.withPluginEffectContext(binding, async () => {
        const t = tool(), abort = new AbortController();
        const prepared = await prepareWrite(t, abort.signal);
        if (mutation === 'restrict-finalize') {
          put({ ...initial, permissionMode: 'read-only' });
          await assert.rejects(t.execute('fixture-call', finalize(t, prepared)), /final effect authority/);
          return;
        }
        if (mutation === 'arguments') {
          assert.throws(() => t.finalizeBeforeToolCallParams({ ...prepared, name: 'rewritten' }, prepared),
            /final effect authority/);
          return;
        }
        const final = finalize(t, prepared);
        if (mutation === 'restrict-effect') put({ ...initial, permissionMode: 'read-only' });
        if (mutation === 'delete') db.exec('DELETE FROM policy');
        if (mutation === 'session') put({ ...initial, sessionId: 'replacement' });
        if (mutation === 'revision') put({ ...initial, lifecycleRevision: 'replacement' });
        if (mutation === 'source') source++;
        if (mutation === 'invalid') put({ ...initial, permissionMode: 'unknown' });
        if (mutation === 'run') live = false;
        if (mutation === 'abort') abort.abort();
        await assert.rejects(t.execute('fixture-call', final));
      });
    }
    assert.equal(requests, positiveRequests, 'Every denied effect must have zero synthetic transport calls');
    live = true; put(initial);
    let escaped;
    await bridge.withPluginEffectContext(binding, async () => {
      escaped = bridge.createPluginPermissionReader(binding);
      assert.equal(escaped(), 'full');
      for (const key of ['runId', 'sessionId', 'sessionKey', 'agentId']) {
        assert.throws(bridge.createPluginPermissionReader({ ...binding, [key]: 'other' }),
          /effect policy authority/);
      }
    });
    assert.throws(escaped, /effect policy authority/);
    assert.throws(bridge.createPluginPermissionReader(binding), /effect policy authority/);
    put({ ...initial, permissionMode: 'read-only' });
    await bridge.withPluginEffectContext(binding, async () => {
      put(initial);
      assert.equal(bridge.createPluginPermissionReader(binding)(), 'read-only');
    });
    put({ ...initial, permissionMode: 'guarded' });
    await bridge.withPluginEffectContext(binding, async () => {
      put({ ...initial, permissionMode: undefined });
      assert.throws(bridge.createPluginPermissionReader(binding), /default and explicit permissions/);
    });
    for (const row of [undefined, { ...initial, lifecycleRevision: undefined }]) {
      if (row) put(row); else db.exec('DELETE FROM policy');
      await bridge.withPluginEffectContext(binding, async () => {
        assert.throws(bridge.createPluginPermissionReader(binding), /effect policy authority/);
      });
    }
    put(initial);
    await assert.rejects(bridge.withPluginEffectContext(binding, async () => {
      throw new Error('Planted callback failure');
    }), /Planted callback failure/);
    ownerError = true;
    await assert.rejects(bridge.withPluginEffectContext(binding, async () => assert.fail('must not run')),
      /Planted native owner failure/);
    assert.equal(releases, retains, 'Every acquired native claim must release, including failure paths');
    assert(reads > 10);
    for (const key of ['runId', 'sessionId', 'sessionKey', 'agentId', 'assertCurrent']) {
      await assert.rejects(bridge.withPluginEffectContext({ ...binding, [key]: undefined }, () => {}),
        /effect policy authority/);
    }
    console.log(`Agent-run authority: offline anchors, exact helper hash, current policy/lifecycle/run, `
      + `Keeper positive/replay/denials, ${requests} synthetic transports, ${reads} rereads, ${releases} releases passed.`);
  } finally {
    if (previous === undefined) delete process.env[tokenName]; else process.env[tokenName] = previous;
    db.close();
  }
}

checkPatcher();
(async () => {
  await checkBridge();
  if (process.argv[2] === '--candidate-root') {
    assert.ok(process.argv[3], 'Pass the extracted OpenClaw 2026.11.1 /app root');
    const root = path.resolve(process.argv[3]);
    const outputs = prepareAgentRunAuthorityPatch2026111(root);
    const bridge = outputs.find(([file]) => path.basename(file) === 'plugin-effect-context.mjs')?.[1];
    assert.ok(bridge, 'Candidate authority preparation includes its versioned bridge');
    assert.match(bridge, /session-utils-store-worker-CcMIlwyn\.mjs/);
    assert.match(bridge, /gateway-caller-context-C_CpiC_T\.mjs/);
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-authority-candidate-'));
    try {
      for (const [file, content] of outputs) {
        const target = path.join(temp, path.basename(file));
        fs.writeFileSync(target, content, { flag: 'wx' });
        const syntax = require('node:child_process').spawnSync(process.execPath, ['--check', target],
          { encoding: 'utf8' });
        assert.equal(syntax.status, 0, `Candidate authority owner must parse: ${path.basename(file)}: ${syntax.stderr}`);
      }
      const failureRoot = path.join(temp, 'drift');
      const failureDist = path.join(failureRoot, 'dist');
      fs.mkdirSync(failureDist, { recursive: true });
      fs.copyFileSync(path.join(root, 'package.json'), path.join(failureRoot, 'package.json'));
      for (const [name] of CANDIDATE_2026_11_1.support) {
        fs.copyFileSync(path.join(root, 'dist', name), path.join(failureDist, name));
      }
      for (const [name, before] of CANDIDATE_2026_11_1.files) {
        if (before !== null) fs.copyFileSync(path.join(root, 'dist', name), path.join(failureDist, name));
      }
      const driftedOwner = path.join(failureDist, CANDIDATE_2026_11_1.files[1][0]);
      fs.appendFileSync(driftedOwner, '\n');
      assert.throws(() => prepareAgentRunAuthorityPatch2026111(failureRoot),
        /SHA-256 mismatch: agent-tools-l-d1iQzK\.mjs/);
      assert.equal(fs.existsSync(path.join(failureDist, 'plugin-effect-context.mjs')), false,
        'Candidate authority drift must fail before creating any bridge');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
    await checkBridge(bridge);
    console.log('OpenClaw 2026.11.1 authority candidate: exact pins, drift rejection, syntax and capability controls passed.');
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
