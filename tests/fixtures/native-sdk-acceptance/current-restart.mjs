import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

const require = createRequire('/sdk/package.json');
const { GatewayClient } = await import(pathToFileURL(require.resolve('@openclaw/gateway-client')));
const { PROTOCOL_VERSION } = await import(pathToFileURL(require.resolve('@openclaw/gateway-protocol/version')));
const { createDeviceStore, sessionKeyFor } = require('/repo/lib/openclawAgent.js');
const { createOpenClawRuntimeAdapter, createNativeAgentAdmission } = require('/repo/lib/agentRuntimeAdapters.js');
const store = createDeviceStore('/tmp/restart-device');
const env = { ...process.env, OPENCLAW_GATEWAY_URL: 'ws://127.0.0.1:18789',
  OPENCLAW_GATEWAY_PASSWORD: 'disposable-fixture-password-not-production',
  OPENCLAW_AGENT_TIMEOUT_MS: '60000', OPENCLAW_ALLOW_INSECURE_PRIVATE_WS: '1' };
const options = { env, dataDir: '/tmp/restart-device', deviceStore: store,
  clientPackages: { GatewayClient, PROTOCOL_VERSION } };
const adapter = createOpenClawRuntimeAdapter({
  ...options, nativeAgentAdmission: createNativeAgentAdmission(options),
});
const sessionSeed = `restart-${crypto.randomUUID()}`;
const sessionKey = sessionKeyFor(sessionSeed, 'main');
const runId = crypto.randomUUID();
const task = { id: crypto.randomUUID(), status: 'running',
  objective: 'Delegate one task to a subagent, then acknowledge dispatch.',
  repository_context: { nativeAgent: { transport: 'openclaw-chat-v1',
    sessionSeed, sessionKey, runId } } };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let observer;
let restarted;
async function connect() {
  await new Promise((resolve, reject) => {
    observer = new GatewayClient({
      url: env.OPENCLAW_GATEWAY_URL, password: env.OPENCLAW_GATEWAY_PASSWORD,
      role: 'operator', scopes: ['operator.read', 'operator.write'],
      caps: [], mode: 'backend', minProtocol: PROTOCOL_VERSION, maxProtocol: PROTOCOL_VERSION,
      deviceIdentity: store.loadOrCreateDeviceIdentity(), hostDeps: store, env,
      onHelloOk: resolve, onConnectError: reject,
    });
    observer.start();
  });
}
const log = (label, value) => console.log(`${label} ${JSON.stringify(value)}`);
const hashes = () => Object.fromEntries(['openclawConversation', 'nativeAgentProjection',
  'agentRuntimeAdapters', 'openclawAgent'].map(name => [name,
  crypto.createHash('sha256').update(fs.readFileSync(`/repo/lib/${name}.js`)).digest('hex')]));
const sourceHashes = hashes();
log('RESTART_SOURCES', sourceHashes);
try {
  await connect();
  assert.equal((await observer.request('cron.status', {})).enabled, false);
  const parent = await adapter.startNativeTurn(task, {});
  assert.equal(parent.ok, true, JSON.stringify(parent));
  assert.equal(parent.outcome, 'reply');
  for (let i = 0; i < 100 && !fs.existsSync('/tmp/restart-child-requests.jsonl'); i += 1) await delay(100);
  assert.ok(fs.existsSync('/tmp/restart-child-requests.jsonl'), 'child must actually enter the model before interruption');
  const rootBefore = await observer.request('chat.history', { sessionKey, limit: 30 });
  const spawnResult = rootBefore.messages.find(message => message.role === 'toolResult'
    && message.toolCallId?.startsWith('spawn-') && message.__openclaw?.runId === runId);
  assert.ok(spawnResult && !spawnResult.isError);
  const childReceipt = JSON.parse(spawnResult.content.find(item => item.type === 'text').text).result.details;
  assert.equal(childReceipt.status, 'accepted');
  const childKey = childReceipt.childSessionKey;
  const childRunId = childReceipt.runId;
  const childBefore = await observer.request('chat.history', { sessionKey: childKey, limit: 30 });
  assert.equal(childBefore.sessionInfo.spawnedBy, sessionKey);
  assert.ok(!childBefore.messages.some(message => message.role === 'assistant'
    && message.__openclaw?.runId === childRunId
    && JSON.stringify(message.content).includes('CHILD_NATIVE_COMPLETE')));
  log('RESTART_BEFORE', { runId, childReceipt, parentOutcome: parent.nativeOutcome,
    root: rootBefore.sessionInfo, child: childBefore.sessionInfo });
  observer.stop();
  const originalPid = Number(process.env.FIXTURE_GATEWAY_PID);
  assert.ok(Number.isSafeInteger(originalPid) && originalPid > 1);
  process.kill(originalPid, 'SIGKILL');
  for (let i = 0; i < 100; i += 1) {
    try { process.kill(originalPid, 0); } catch (error) {
      assert.equal(error.code, 'ESRCH');
      break;
    }
    await delay(100);
    if (i === 99) assert.fail('original fixture Gateway did not stop');
  }
  const fd = fs.openSync('/tmp/restarted-gateway.log', 'w');
  restarted = spawn(process.execPath, ['/app/openclaw.mjs', 'gateway', '--port', '18789'],
    { env: process.env, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  let ready = false;
  for (let i = 0; i < 600; i += 1) {
    assert.equal(restarted.exitCode, null, 'restarted Gateway exited before health readiness');
    try { ready = (await fetch('http://127.0.0.1:18789/healthz')).ok; } catch {}
    if (ready) break;
    await delay(100);
  }
  assert.ok(ready, 'same-state fixture Gateway must become responsive');
  await connect();
  // Release only the fixture model response; never redispatch the original task.
  fs.writeFileSync('/tmp/restart-release', '');
  await delay(10000);
  const rootAfter = await observer.request('chat.history', { sessionKey, limit: 30 });
  const childAfter = await observer.request('chat.history', { sessionKey: childKey, limit: 30 });
  const childWait = await observer.request('agent.wait', { runId: childRunId, timeoutMs: 1000 });
  const rootRecovery = await adapter.reconcileNativeTurn(task, {}, { kind: 'snapshot' });
  const foreignTask = { ...task, repository_context: { nativeAgent: {
    ...task.repository_context.nativeAgent, runId: crypto.randomUUID() } } };
  const foreign = await adapter.reconcileNativeTurn(foreignTask, {}, { kind: 'snapshot' });
  assert.equal(foreign.nativeProjection.turn.status, 'unknown');
  assert.ok(!foreign.nativeProjection.turn.text, 'foreign reservation must not inherit retained root answer');
  assert.equal(rootAfter.sessionInfo.sessionId, rootBefore.sessionInfo.sessionId);
  assert.equal(childAfter.sessionInfo.sessionId, childBefore.sessionInfo.sessionId);
  assert.equal(childAfter.sessionInfo.spawnedBy, sessionKey);
  assert.equal(childAfter.sessionInfo.status, 'interrupted');
  assert.equal(childAfter.sessionInfo.subagentRunState, 'historical');
  assert.equal(childAfter.sessionInfo.abortedLastRun, true);
  assert.equal(childAfter.sessionInfo.hasActiveRun, false);
  assert.deepEqual(childWait, { runId: childRunId, status: 'timeout' });
  assert.equal(rootRecovery.nativeProjection.turn.status, 'unknown');
  assert.ok(!rootRecovery.nativeProjection.turn.text);
  assert.ok(rootAfter.messages.some(message => message.role === 'assistant'
    && message.__openclaw?.runId === runId && JSON.stringify(message.content).includes(parent.text)));
  const childCompleted = childAfter.messages.some(message => message.role === 'assistant'
    && message.__openclaw?.runId === childRunId
    && JSON.stringify(message.content).includes('CHILD_NATIVE_COMPLETE'));
  const requests = fs.readFileSync('/tmp/restart-child-requests.jsonl', 'utf8').trim().split('\n').length;
  assert.equal(requests, 1, 'same-state restart must not silently redispatch the interrupted child');
  log('RESTART_AFTER', { root: rootAfter.sessionInfo, child: childAfter.sessionInfo,
    childWait, rootRecovery, foreignRecovery: foreign.nativeProjection.turn,
    childCompleted, childModelRequests: requests,
    childMessages: childAfter.messages, noExplicitRedispatch: true });
  // The planted control must fail if a visible root answer is mistaken for child success.
  const control = spawnSync(process.execPath, ['--input-type=module', '-e',
    "import assert from 'node:assert/strict'; assert.equal(JSON.parse(process.argv[1]).childCompleted, true, 'root reply is not recovered child completion');",
    JSON.stringify({ childCompleted })], { encoding: 'utf8' });
  log('RESTART_FALSE_SUCCESS_CONTROL', { exit: control.status, stderr: control.stderr });
  assert.equal(control.status, 1, 'this measured interrupted child must not pass a child-completed control');
  assert.equal(childCompleted, false);
  assert.deepEqual(hashes(), sourceHashes);
  log('RESTART_PASS', { rootTranscriptRetained: true, childIdentityRetained: true,
    childCompleted, childModelRequests: requests, automaticRecoveryQualified: false,
    foreignReplyNotInherited: true, falseSuccessControlExit: control.status });
} finally {
  observer?.stop();
  if (restarted && restarted.exitCode === null) {
    restarted.kill('SIGTERM');
    await new Promise(resolve => restarted.once('exit', resolve));
  }
}
