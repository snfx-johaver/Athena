import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import crypto from 'node:crypto';

const require = createRequire('/sdk/package.json');
const { GatewayClient } = await import(pathToFileURL(require.resolve('@openclaw/gateway-client')));
const { PROTOCOL_VERSION } = await import(pathToFileURL(require.resolve('@openclaw/gateway-protocol/version')));
const { createDeviceStore } = require('/repo/lib/openclawAgent.js');
const store = createDeviceStore('/tmp/current-device');
const scenario = process.env.CASE || 'plain';
const sessionKey = `agent:main:snfx-current-${scenario}-${crypto.randomUUID()}`;
const runId = crypto.randomUUID();
const events = [];
let resolveHello;
let rejectHello;
const hello = new Promise((resolve, reject) => { resolveHello = resolve; rejectHello = reject; });
const client = new GatewayClient({
  url: 'ws://127.0.0.1:18789',
  password: 'disposable-fixture-password-not-production',
  role: 'operator', scopes: ['operator.read', 'operator.write', 'operator.admin', 'operator.approvals'],
  caps: ['tool-events', 'exec-approvals', 'plugin-approvals'],
  clientDisplayName: 'Isolated native acceptance', clientVersion: 'fixture',
  mode: 'backend', platform: 'linux', deviceFamily: 'server',
  minProtocol: PROTOCOL_VERSION, maxProtocol: PROTOCOL_VERSION,
  deviceIdentity: store.loadOrCreateDeviceIdentity(), hostDeps: store,
  env: { ...process.env, OPENCLAW_ALLOW_INSECURE_PRIVATE_WS: '1' },
  onHelloOk: resolveHello, onConnectError: rejectHello,
  onEvent: frame => {
    events.push(frame);
    if (!['health', 'tick'].includes(frame.event)) {
      console.log(`EVENT ${JSON.stringify(frame)}`);
    }
  },
});
const deadline = setTimeout(() => {
  console.error('Native acceptance deadline exceeded');
  process.exit(1);
}, 90000);

try {
  client.start();
  const connected = await hello;
  console.log(`RPC_METHODS ${JSON.stringify(connected.features?.methods || [])}`);
  console.log(`RPC_EVENTS ${JSON.stringify(connected.features?.events || [])}`);
  const cron = await client.request('cron.status', {});
  assert.equal(cron.enabled, false, 'the disposable Gateway must not execute cron jobs');
  await client.request('sessions.messages.subscribe', { key: sessionKey, includeApprovals: true });
  const message = scenario === 'read'
    ? 'Read /tmp/workspace/sentinel.txt and return its exact contents.'
    : scenario === 'delegate' ? 'Delegate one short task to a subagent, then report the outcome.'
    : 'Reply NATIVE_CURRENT_COMPLETE.';
  const receipt = await client.request('chat.send', {
    sessionKey, message, idempotencyKey: runId,
  });
  console.log(`SEND ${JSON.stringify(receipt)}`);
  assert.equal(receipt.runId, runId, 'the native receipt must retain the caller reservation');
  let denied;
  if (scenario === 'deny') {
    let pending;
    for (let i = 0; i < 300; i += 1) {
      const replay = await client.request('sessions.messages.subscribe', {
        key: sessionKey, includeApprovals: true,
      });
      console.log(`PENDING_REPLAY ${JSON.stringify(replay)}`);
      pending = replay.approvalReplay?.approvals?.find(approval => approval.status === 'pending');
      if (pending) break;
      if (fs.existsSync('/tmp/current-effects.log')) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(pending, 'no effect gate was observed; absence cannot be called a deny');
    assert.ok(!fs.existsSync('/tmp/current-effects.log'), 'the effect must not precede approval');
    console.log(`DENY_PENDING ${JSON.stringify(pending)}`);
    denied = await client.request('approval.resolve', {
      id: pending.id, kind: pending.presentation.kind, decision: 'deny',
    });
    console.log(`DENY ${JSON.stringify(denied)}`);
  }
  if (scenario === 'cancel') {
    for (let i = 0; i < 300 && !fs.existsSync('/tmp/current-model.jsonl'); i += 1) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(fs.existsSync('/tmp/current-model.jsonl'), 'cancel must interrupt actual model work');
    console.log(`ABORT ${JSON.stringify(await client.request('chat.abort', { sessionKey, runId }))}`);
  }
  let terminal;
  for (let i = 0; i < 400; i += 1) {
    terminal = events.find(frame => frame.event === 'chat'
      && frame.payload?.runId === runId
      && ['final', 'aborted', 'error'].includes(frame.payload?.state));
    if (terminal) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(terminal, 'a receipt alone is not a completed turn');
  assert.equal(terminal.payload.sessionKey, sessionKey);
  assert.equal(terminal.payload.state, scenario === 'cancel' ? 'aborted' : 'final');
  const history = await client.request('chat.history', { sessionKey, limit: 20 });
  console.log(`HISTORY ${JSON.stringify(history)}`);
  console.log(`WAIT ${JSON.stringify(await client.request('agent.wait', { runId, timeoutMs: 1000 }))}`);
  console.log(`DESCRIBE ${JSON.stringify(await client.request('sessions.describe', { key: sessionKey }))}`);
  console.log(`APPROVAL_REPLAY ${JSON.stringify(await client.request('sessions.messages.subscribe', {
    key: sessionKey, includeApprovals: true,
  }))}`);
  const requests = fs.readFileSync('/tmp/current-model.jsonl', 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(requests.length > 0, 'the mock model must actually have been invoked');
  console.log(`TOOL_SCHEMAS ${JSON.stringify(requests[0].tools.filter(tool =>
    ['sessions_spawn', 'exec', 'tool_search', 'tool_call'].includes(tool.function?.name)))}`);
  if (scenario === 'read') {
    assert.ok(requests.some(request => request.messages.some(message =>
      message.role === 'tool' && JSON.stringify(message.content).includes('READONLY_NATIVE_SENTINEL'))),
    'completion text is not evidence that a file was read');
  }
  if (scenario === 'deny') {
    assert.ok(!fs.existsSync('/tmp/current-effects.log'), 'denied exec must have no inert effect');
    const approval = events.find(frame => frame.event === 'session.approval'
      && frame.payload?.approval?.status === 'denied');
    assert.ok(approval, 'a resolve receipt alone is not an authoritative denied outcome');
    assert.equal(approval.payload.sessionKey, sessionKey);
    console.log(`DENIED_TERMINAL ${JSON.stringify(approval.payload)}`);
  }
  if (scenario !== 'cancel') {
    const sentinel = scenario === 'read' ? 'READONLY_NATIVE_SENTINEL' : 'NATIVE_CURRENT_COMPLETE';
    assert.ok(JSON.stringify(history.messages).includes(sentinel), 'completion must be durably readable');
  }
  if (scenario === 'delegate') {
    const spawn = history.messages.find(message =>
      message.role === 'toolResult' && message.toolCallId?.startsWith('spawn-'));
    assert.ok(spawn && !spawn.isError, 'a spawn attempt or text claim is not a child run');
    const wrapped = JSON.parse(spawn.content.find(item => item.type === 'text').text);
    const result = wrapped.result.details;
    console.log(`SPAWN ${JSON.stringify(result)}`);
    assert.equal(result.status, 'accepted');
    assert.ok(result.childSessionKey);
    const wait = await client.request('agent.wait', { runId: result.runId, timeoutMs: 30000 });
    console.log(`CHILD_WAIT ${JSON.stringify(wait)}`);
    const child = await client.request('chat.history', { sessionKey: result.childSessionKey, limit: 20 });
    console.log(`CHILD_HISTORY ${JSON.stringify(child)}`);
    assert.ok(child.messages.some(item => item.role === 'assistant'
      && JSON.stringify(item.content).includes('CHILD_NATIVE_COMPLETE')));
    assert.equal(child.sessionInfo.spawnedBy, sessionKey, 'the child must belong to the observed root');
  }
  console.log(`PASS ${JSON.stringify({ scenario, runId, sessionKey, state: terminal.payload.state,
    modelRequests: requests.length, persistedMessages: history.messages?.length })}`);
} finally {
  clearTimeout(deadline);
  client.stop();
}
