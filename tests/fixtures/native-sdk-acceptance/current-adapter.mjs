import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import crypto from 'node:crypto';

const require = createRequire('/sdk/package.json');
const sdk = await import(pathToFileURL(require.resolve('@openclaw/gateway-client')));
const { PROTOCOL_VERSION } = await import(pathToFileURL(require.resolve('@openclaw/gateway-protocol/version')));
const { createDeviceStore, sessionKeyFor } = require('/repo/lib/openclawAgent.js');
const { createOpenClawRuntimeAdapter, createNativeAgentAdmission } = require('/repo/lib/agentRuntimeAdapters.js');
const scenario = process.env.CASE || 'plain';
const mcpScenario = scenario.startsWith('mcp-');
const effectPath = mcpScenario ? '/tmp/inert-mcp-effects.log' : '/tmp/current-effects.log';
const allow = ['allow', 'mcp-allow'].includes(scenario);
const approvalScenario = ['deny', 'allow', 'mcp-deny', 'mcp-allow'].includes(scenario);
const decision = allow ? 'allow-once' : 'deny';
const decisionStatus = allow ? 'allowed' : 'denied';
const pinned = ['pinned', 'switch'].includes(scenario);
const runId = crypto.randomUUID();
const sessionSeed = `current-adapter-${scenario}-${crypto.randomUUID()}`;
const sessionKey = sessionKeyFor(sessionSeed, 'main');
const trace = [];
const events = [];
const outputs = {};
const sourceFiles = ['lib/openclawAgent.js', 'lib/openclawConversation.js',
  'lib/nativeAgentProjection.js', 'lib/agentRuntimeAdapters.js', 'lib/nativeAgentMode.js',
  'lib/agentFabric.js', 'public/js/frost/nativeAttachments.js'];
const hashes = () => Object.fromEntries(sourceFiles.map(file => [
  file, crypto.createHash('sha256').update(fs.readFileSync(`/repo/${file}`)).digest('hex'),
]));
const sourceHashes = hashes();
console.log(`ADAPTER_SOURCES ${JSON.stringify(sourceHashes)}`);
class RecordingClient extends sdk.GatewayClient {
  constructor(options) {
    super({ ...options, onEvent: frame => { events.push(frame); options.onEvent?.(frame); } });
  }
  async request(method, params, options) {
    trace.push({ method, params });
    const result = await super.request(method, params, options);
    outputs[method] = result;
    return result;
  }
}
const options = {
  env: { ...process.env, OPENCLAW_GATEWAY_URL: 'ws://127.0.0.1:18789',
    OPENCLAW_GATEWAY_PASSWORD: 'disposable-fixture-password-not-production',
    OPENCLAW_AGENT_TIMEOUT_MS: '60000', OPENCLAW_ALLOW_INSECURE_PRIVATE_WS: '1' },
  dataDir: '/tmp/current-app-data',
  deviceStore: createDeviceStore('/tmp/current-app-data'),
  clientPackages: { GatewayClient: RecordingClient, PROTOCOL_VERSION },
};
const task = {
  id: crypto.randomUUID(), status: 'running',
  objective: scenario.startsWith('read') ? 'Read /tmp/workspace/sentinel.txt and return its exact contents.'
    : scenario === 'file' ? 'Return the exact sentinel in the attached text file.'
    : approvalScenario ? 'Run the inert fixture script once, if approved.'
    : scenario === 'delegate' ? 'Delegate one short task to a subagent, then report the outcome.'
    : 'Reply NATIVE_CURRENT_COMPLETE.',
  repository_context: {
    ...(pinned ? { chatModel: 'mock/other' } : {}),
    nativeAgent: { transport: 'openclaw-chat-v1', sessionSeed, sessionKey, runId,
      ...(scenario === 'file' ? { attachments: [{
        type: 'file', mimeType: 'text/plain', fileName: 'sentinel.txt',
        content: Buffer.from('FILE_NATIVE_SENTINEL\n').toString('base64'),
      }] } : {}) },
  },
};
const adapter = createOpenClawRuntimeAdapter({
  ...options, nativeAgentAdmission: createNativeAgentAdmission(options),
});
const lifecycle = [];
const lifecycleErrors = [];
let finished = false;
const turn = adapter.startNativeTurn(task, {
  onLifecycleEvent: event => lifecycle.push(event),
  onLifecycleError: error => { lifecycleErrors.push(error.message); },
});
turn.finally(() => { finished = true; });
const deadline = setTimeout(() => {
  console.error('Actual adapter acceptance deadline exceeded');
  process.exit(1);
}, 100000);
try {
  if (scenario === 'cancel' || approvalScenario) {
    for (let i = 0; i < 300 && !fs.existsSync('/tmp/current-model.jsonl') && !finished; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(fs.existsSync('/tmp/current-model.jsonl'), 'the native model must actually have started');
  }
  if (scenario === 'cancel') {
    const cancelled = await adapter.reconcileNativeTurn(task, {}, { kind: 'cancel' });
    console.log(`ADAPTER_CANCEL ${JSON.stringify(cancelled)}`);
    assert.equal(cancelled.cancellation.status, 'acknowledged');
    assert.equal(cancelled.cancellation.physicalQuiescence, false);
  }
  let pending;
  if (approvalScenario) {
    for (let i = 0; i < 100 && !finished; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 100));
      let snapshot;
      for (let i = 0; i < 20; i += 1) {
        snapshot = await adapter.reconcileNativeTurn(task, {}, { kind: 'snapshot' });
        if (snapshot.nativeProjection?.turn?.status !== 'unknown') break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(snapshot.ok, true, JSON.stringify(snapshot));
      pending = snapshot.nativeProjection?.approvals?.items?.[0];
      if (pending) break;
    }
    assert.ok(pending, 'approval qualification requires an actual native pending approval');
    assert.ok(!fs.existsSync(effectPath));
    console.log(`ADAPTER_PENDING ${JSON.stringify(pending)}`);
    if (mcpScenario) {
      assert.equal(pending.kind, 'plugin');
      assert.ok(JSON.stringify(pending).includes('current-approved-value'), 'display the exact MCP args');
    }
    const foreign = await adapter.reconcileNativeTurn(task, {}, {
      kind: 'resolve', binding: { id: pending.id, kind: pending.kind,
        sourceSessionKey: `${pending.sourceSessionKey}-foreign` }, decision: 'allow-once',
    });
    assert.equal(foreign.ok, false);
    assert.equal(foreign.code, 'native_approval_unavailable');
    assert.ok(!fs.existsSync(effectPath));
    const resolved = await adapter.reconcileNativeTurn(task, {}, {
      kind: 'resolve', binding: { id: pending.id, kind: pending.kind,
        sourceSessionKey: pending.sourceSessionKey }, decision,
    });
    console.log(`ADAPTER_DECISION ${JSON.stringify(resolved)}`);
    assert.equal(resolved.ok, true);
    assert.equal(resolved.approval.id, pending.id);
    assert.equal(resolved.approval.status, decisionStatus);
    assert.equal(resolved.approval.decision, decision);
    const replay = await adapter.reconcileNativeTurn(task, {}, {
      kind: 'resolve', binding: { id: pending.id, kind: pending.kind,
        sourceSessionKey: pending.sourceSessionKey }, decision: 'allow-once',
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'native_approval_unavailable');
  }
  const result = await turn;
  assert.deepEqual(lifecycleErrors, []);
  console.log(`ADAPTER_RESULT ${JSON.stringify(result)}`);
  const snapshot = await adapter.reconcileNativeTurn(task, {}, { kind: 'snapshot' });
  console.log(`ADAPTER_SNAPSHOT ${JSON.stringify(snapshot)}`);
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.nativeProjection.protocol, 'openclaw-chat-v1');
  assert.equal(result.nativeSubmission.runId, runId);
  assert.equal(trace.filter(item => item.method === 'chat.send').length, 1, 'never redispatch a reserved turn');
  assert.equal(trace.filter(item => item.method === 'agent').length, 0, 'use the supported conversation entrypoint');
  assert.equal(trace.find(item => item.method === 'sessions.patch').params.model,
    pinned ? 'mock/other' : null, 'Auto and pinned preferences must reach native session settings');
  if (scenario === 'plain') {
    const foreignTask = { ...task, repository_context: { ...task.repository_context,
      nativeAgent: { ...task.repository_context.nativeAgent, runId: crypto.randomUUID() } } };
    const foreign = await adapter.reconcileNativeTurn(foreignTask, {}, { kind: 'snapshot' });
    assert.equal(foreign.nativeProjection.turn.status, 'unknown',
      'a different reservation must not inherit the visible answer');
    assert.ok(!foreign.nativeProjection.turn.text);
  }
  if (scenario === 'cancel') {
    assert.equal(result.ok, false);
    assert.equal(result.code, 'cancelled');
    assert.equal(snapshot.nativeProjection.turn.status, 'aborted');
  } else {
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.outcome, 'reply', 'a native answer is not verified action success');
    assert.equal(result.effectVerification, 'unavailable');
    assert.equal(snapshot.nativeProjection.turn.runId, runId);
    assert.equal(snapshot.nativeProjection.turn.status, 'reply_observed');
    assert.equal(snapshot.nativeProjection.turn.receipt.effective.model, pinned ? 'other' : 'mock');
    const expected = scenario.startsWith('read') ? 'READONLY_NATIVE_SENTINEL'
      : scenario === 'file' ? 'FILE_NATIVE_SENTINEL' : 'NATIVE_CURRENT_COMPLETE';
    assert.equal(result.text.trim(), expected);
  }
  if (scenario.startsWith('read')) {
    const requests = fs.readFileSync('/tmp/current-model.jsonl', 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(requests.some(request => request.messages.some(message => message.role === 'tool'
      && JSON.stringify(message.content).includes('READONLY_NATIVE_SENTINEL'))));
  }
  if (scenario === 'file') {
    const requests = fs.readFileSync('/tmp/current-model.jsonl', 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(requests.some(request => JSON.stringify(request.messages).includes('FILE_NATIVE_SENTINEL')));
    assert.equal(trace.find(item => item.method === 'chat.send').params.attachments.length, 1);
  }
  if (approvalScenario) {
    if (!allow) assert.ok(!fs.existsSync(effectPath));
    else assert.equal(fs.readFileSync(effectPath, 'utf8'),
      mcpScenario ? 'MCPEXEC {"value":"current-approved-value"}\n' : 'INERT_EFFECT\n');
    assert.equal(snapshot.nativeProjection.approvals.items.length, 0);
    const explicitOutcome = events.find(event => event.event === 'session.approval'
      && event.payload?.approval?.id === pending.id
      && event.payload.approval.status === decisionStatus
      && event.payload.approval.decision === decision);
    assert.ok(explicitOutcome, 'pending disappearance is not decision evidence');
  }
  let observer;
  try {
    await new Promise((resolve, reject) => {
      observer = new RecordingClient({
        url: options.env.OPENCLAW_GATEWAY_URL, password: options.env.OPENCLAW_GATEWAY_PASSWORD,
        role: 'operator', scopes: ['operator.read', ...(scenario === 'delegate' ? ['operator.write'] : [])],
        caps: [],
        deviceIdentity: options.deviceStore.loadOrCreateDeviceIdentity(), hostDeps: options.deviceStore,
        env: options.env, mode: 'backend', minProtocol: PROTOCOL_VERSION, maxProtocol: PROTOCOL_VERSION,
        onHelloOk: resolve, onConnectError: reject,
      });
      observer.start();
    });
    const history = await observer.request('chat.history', { sessionKey, limit: 30 });
    if (scenario === 'cancel') {
      assert.equal(history.sessionInfo.abortedLastRun, true);
      assert.equal(history.sessionInfo.hasActiveRun, false);
    } else {
      assert.ok(history.messages.some(message => message.role === 'assistant'
        && message.__openclaw?.runId === runId
        && JSON.stringify(message.content).includes(result.text.trim())),
      'the same native response must remain durably readable after dispatch client disconnects');
    }
    if (scenario === 'delegate') {
      const spawn = history.messages.find(message => message.role === 'toolResult'
        && message.toolCallId?.startsWith('spawn-') && message.__openclaw?.runId === runId);
      assert.ok(spawn && !spawn.isError);
      const childReceipt = JSON.parse(spawn.content.find(item => item.type === 'text').text).result.details;
      assert.equal(childReceipt.status, 'accepted');
      const childOutcome = await observer.request('agent.wait', { runId: childReceipt.runId, timeoutMs: 30000 });
      assert.equal(childOutcome.status, 'ok');
      const child = await observer.request('chat.history', { sessionKey: childReceipt.childSessionKey, limit: 20 });
      assert.equal(child.sessionInfo.spawnedBy, sessionKey);
      assert.ok(child.messages.some(message => message.role === 'assistant'
        && message.__openclaw?.runId === childReceipt.runId
        && JSON.stringify(message.content).includes('CHILD_NATIVE_COMPLETE')));
      console.log(`ADAPTER_CHILD ${JSON.stringify({
        rootRunId: runId, childRunId: childReceipt.runId, childSessionKey: childReceipt.childSessionKey,
        spawnedBy: child.sessionInfo.spawnedBy, childOutcome: childOutcome.status,
        descendantSettlementCertifiedByRootReply: false,
      })}`);
    }
  } finally {
    observer?.stop();
  }
  if (scenario === 'switch') {
    const autoRunId = crypto.randomUUID();
    const autoTask = { ...task, repository_context: {
      nativeAgent: { ...task.repository_context.nativeAgent, runId: autoRunId },
    } };
    const auto = await adapter.startNativeTurn(autoTask);
    assert.equal(auto.ok, true);
    assert.equal(auto.nativeSubmission.runId, autoRunId);
    assert.equal(auto.nativeOutcome.receipt.effective.model, 'mock');
    assert.equal(auto.text, 'NATIVE_CURRENT_COMPLETE');
    assert.deepEqual(trace.filter(item => item.method === 'sessions.patch').map(item => item.params.model),
      ['mock/other', null], 'Auto must clear the same session pinned preference');
    assert.equal(trace.filter(item => item.method === 'chat.send').length, 2);
    console.log(`ADAPTER_SWITCH ${JSON.stringify({ sessionKey, pinnedRunId: runId, autoRunId,
      pinnedModel: result.nativeOutcome.receipt.effective.model, autoModel: auto.nativeOutcome.receipt.effective.model })}`);
  }
  console.log(`ADAPTER_TRACE ${JSON.stringify(trace.map(item => ({
    method: item.method, runId: item.params.idempotencyKey || item.params.runId,
    model: item.method === 'sessions.patch' ? item.params.model : undefined,
  })))}`);
  assert.deepEqual(hashes(), sourceHashes, 'candidate bytes must not change during qualification');
  console.log(`ADAPTER_PASS ${JSON.stringify({ scenario, runId, sessionKey,
    outcome: result.outcome || result.code, effectVerification: 'unavailable', lifecycleEvents: lifecycle.length })}`);
} catch (error) {
  console.log(`ADAPTER_DIAGNOSTIC ${JSON.stringify({ outputs,
    events: events.filter(frame => ['session.approval', 'exec.approval.requested', 'exec.approval.resolved']
      .includes(frame.event) || frame.event === 'agent' && frame.payload?.stream === 'tool'
      || frame.event === 'chat' && ['final', 'aborted', 'error'].includes(frame.payload?.state)),
  })}`);
  throw error;
} finally {
  clearTimeout(deadline);
}
