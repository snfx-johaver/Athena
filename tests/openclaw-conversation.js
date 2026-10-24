'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { createOpenClawRuntimeAdapter, createNativeAgentAdmission } = require('../lib/agentRuntimeAdapters');
const { METHODS, conversationAdmission, runConversation } = require('../lib/openclawConversation');
const { readConversationOutcome } = require('../lib/nativeAgentProjection');
const { sessionKeyFor } = require('../lib/openclawAgent');

const hello = () => ({ type: 'hello-ok', auth: { role: 'operator',
  scopes: ['operator.read', 'operator.write', 'operator.approvals'] }, features: { methods: [...METHODS] } });
function fixture({ mutateHello, mutateChat, pending = [], replay, resolve, failure, close, signal, describe,
  abortReceipt } = {}) {
  const calls = [];
  const native = { origin: 'openclaw-native-v1', transport: 'openclaw-chat-v1',
    sessionSeed: 'official-fixture', runId: 'reserved-run', sessionKey: sessionKeyFor('official-fixture') };
  const task = { objective: 'Original public-only user intent', repository_context: { nativeAgent: native } };
  class GatewayClient {
    constructor(options) { this.options = options; }
    start() {
      calls.push({ method: 'connect', params: { caps: this.options.caps } });
      this.options.onHelloOk(mutateHello ? mutateHello(hello()) : hello());
    }
    stop() { calls.push({ method: 'stop' }); }
    async request(method, params) {
      calls.push({ method, params });
      if (failure === method) throw new Error('inert transport failure');
      if (method === 'sessions.describe') return describe || { session: { key: native.sessionKey, sessionId: 'physical-session' } };
      if (method === 'sessions.patch') return { ok: true, key: native.sessionKey, entry: { sessionId: 'physical-session' } };
      if (method === 'sessions.messages.subscribe') return { subscribed: true, key: native.sessionKey, agentId: 'main',
        approvalReplay: { sessionKey: native.sessionKey, approvals: pending, truncated: false, ...replay } };
      if (method === 'approval.resolve') return resolve || { applied: true, approval: {
        id: params.id, status: params.decision === 'deny' ? 'denied' : 'allowed',
        decision: params.decision, presentation: { kind: params.kind } } };
      if (method === 'chat.abort') {
        this.options.onEvent({ event: 'chat', payload: { runId: native.runId, sessionKey: native.sessionKey,
          seq: 2, state: 'aborted' } });
        return { aborted: true };
      }
      if (method === 'sessions.abort') return abortReceipt
        || { ok: true, status: 'aborted', abortedRunId: native.runId };
      if (method === 'chat.send') {
        if (close) this.options.onClose();
        else if (signal) signal.abort();
        else {
          const payload = { runId: native.runId, sessionKey: native.sessionKey, seq: 1,
            state: 'final', message: { content: [{ type: 'text', text: 'Runtime-owned reply' }] } };
          this.options.onEvent({ event: 'chat', payload: mutateChat ? mutateChat(payload) : payload });
        }
        return { status: 'started', runId: native.runId };
      }
      if (method === 'agent.wait') return { runId: native.runId, status: 'timeout' };
      throw new Error(`Unexpected native RPC ${method}`);
    }
  }
  const options = { env: { OPENCLAW_GATEWAY_URL: 'ws://inert-native-fixture',
    OPENCLAW_GATEWAY_PASSWORD: 'fixture', OPENCLAW_AGENT_TIMEOUT_MS: '20' },
  clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 }, deviceStore: { loadOrCreateDeviceIdentity: () => ({}) } };
  options.nativeAgentAdmission = createNativeAgentAdmission(options);
  const adapter = createOpenClawRuntimeAdapter(options);
  return { calls, task, options, adapter, run: () => adapter.startNativeTurn(task, { signal: signal?.signal }) };
}

const approval = { id: 'approval-owned', status: 'pending', expiresAtMs: Date.now() + 60000,
  sourceSessionKey: 'native-child', presentation: { kind: 'plugin', title: 'Prepare test',
    description: 'Inert request only', allowedDecisions: ['allow-once', 'deny'] } };
let count = 0;
async function check(name, fn) { await fn(); count++; console.log(`ok ${name}`); }

(async () => {
  await check('conversation device storage defaults match the existing adapter without creating identities', async () => {
    const f = fixture();
    const dependencies = { readAgentConfig: () => ({ configured: true, password: 'fixture', timeoutMs: 20 }),
      sessionKeyFor, createDeviceStore: (dataDir, settings) => {
        assert.equal(dataDir, path.join(__dirname, '..', 'data'));
        assert.deepEqual(settings, { allowCreate: false });
        return f.options.deviceStore;
      } };
    const options = { ...f.options, deviceStore: undefined, sessionId: 'official-fixture',
      reservedRunId: 'reserved-run', messages: [{ role: 'user', content: 'Original user intent' }] };
    assert.equal((await runConversation(options, dependencies)).ok, true);
    const explicitDir = path.join(__dirname, 'fixture-data');
    assert.equal((await runConversation({ ...options, dataDir: explicitDir }, { ...dependencies,
      createDeviceStore: (dataDir, settings) => {
        assert.equal(dataDir, explicitDir);
        assert.deepEqual(settings, { allowCreate: false });
        return f.options.deviceStore;
      } })).ok, true);
    assert.equal((await runConversation({ ...options, deviceStore: f.options.deviceStore }, {
      ...dependencies, createDeviceStore: () => { throw new Error('Injected device store must win'); },
    })).ok, true);
    const before = f.calls.filter(call => call.method === 'chat.send').length;
    assert.equal((await runConversation(options, { ...dependencies,
      createDeviceStore: () => { throw new Error('Device storage unavailable'); },
    })).ok, false);
    assert.equal(f.calls.filter(call => call.method === 'chat.send').length, before,
      'Storage failure must not dispatch inference or return success');
    assert.equal((await runConversation(undefined, dependencies)).reason, 'native_binding_missing');
  });
  await check('official APIs and granted scopes qualify without custom semantic capabilities', async () => {
    assert.equal(conversationAdmission(hello()).ok, true);
    for (const mutate of [value => ({ ...value, auth: { role: 'operator', scopes: [] } }),
      value => ({ ...value, features: { methods: value.features.methods.filter(method => method !== 'chat.abort') } })]) {
      const f = fixture({ mutateHello: mutate });
      assert.equal((await f.run()).ok, false);
      assert.equal(f.calls.some(call => call.method === 'chat.send'), false);
    }
    const f = fixture();
    assert.equal((await f.adapter.admitNativeTurn(f.task)).ok, true);
    assert.equal(f.calls.some(call => call.method === 'chat.send'), false, 'Qualification must not infer');
    assert.deepEqual(f.calls.find(call => call.method === 'connect').params.caps, ['tool-events'],
      'Metadata qualification does not advertise an approval delivery route');
    const result = await f.run();
    assert.equal(result.ok, true);
    assert.equal(result.outcome, 'reply');
    assert.equal(result.effectVerification, 'unavailable');
    const sent = f.calls.find(call => call.method === 'chat.send').params;
    assert.equal(sent.message, f.task.objective);
    assert.equal(sent.idempotencyKey, 'reserved-run');
    assert.equal(f.calls.some(call => call.method === 'agent'), false);
    assert.equal(f.calls.some(call => call.method === 'sessions.patch'), true);
    for (const describe of [{}, { session: {} }, { session: { key: 'foreign', sessionId: 'physical' } }]) {
      const invalid = fixture({ describe });
      assert.equal((await invalid.run()).ok, false);
      assert.equal(invalid.calls.some(call => ['sessions.create', 'chat.send'].includes(call.method)), false,
        'A malformed description is not an absent session and cannot authorize metadata creation');
    }
  });
  await check('foreign run/session, duplicate ordering, unknown submission and reconnect never become success', async () => {
    for (const settings of [{ mutateChat: value => ({ ...value, runId: 'foreign' }) },
      { mutateChat: value => ({ ...value, sessionKey: 'foreign' }) },
      { mutateChat: value => ({ ...value, agentId: 'foreign' }) },
      { mutateChat: value => ({ ...value, seq: -1 }) }, { close: true }, { failure: 'chat.send' }]) {
      const f = fixture(settings);
      const result = await f.run();
      assert.equal(result.ok, false);
      assert.equal(result.nativeSubmission.state, 'submission_unknown');
      assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1);
    }
    const f = fixture({ mutateChat: value => ({ ...value, yielded: true }) });
    assert.equal((await f.run()).nativeSubmission.state, 'yielded');
    const error = await fixture({ mutateChat: value => ({ ...value, state: 'error', errorMessage: 'Native refusal' }) }).run();
    assert.equal(error.ok, false);
    assert.equal(error.summary, 'Native refusal');
    assert.equal(error.nativeSubmission.state, 'terminal');
  });
  await check('active abort uses exact chat run and distinguishes lifecycle stop from physical effects', async () => {
    const signal = new AbortController();
    const f = fixture({ signal });
    const result = await f.run();
    assert.equal(result.cancellationState, 'lifecycle_confirmed');
    assert.deepEqual(f.calls.find(call => call.method === 'chat.abort').params,
      { sessionKey: f.task.repository_context.nativeAgent.sessionKey, agentId: 'main', runId: 'reserved-run' });
    assert.match(result.summary, /not verified/);
  });
  await check('approval resolution replays native owner set and preserves first-answer authority', async () => {
    const action = { kind: 'resolve', binding: { id: approval.id, kind: 'plugin',
      sourceSessionKey: 'native-child' }, decision: 'deny' };
    const f = fixture({ pending: [approval] });
    assert.equal((await f.adapter.reconcileNativeTurn(f.task, {}, action)).ok, true);
    assert.deepEqual(f.calls.find(call => call.method === 'approval.resolve').params,
      { id: approval.id, kind: 'plugin', decision: 'deny' });
    for (const settings of [{ pending: [] }, { pending: [approval], replay: { truncated: true } },
      { pending: [{ ...approval, sourceSessionKey: 'foreign' }] },
      { pending: [{ ...approval, expiresAtMs: 1 }] }]) {
      const f = fixture(settings);
      assert.equal((await f.adapter.reconcileNativeTurn(f.task, {}, action)).ok, false);
      assert.equal(f.calls.some(call => call.method === 'approval.resolve'), false);
    }
    const raced = fixture({ pending: [approval], resolve: { applied: false,
      approval: { id: approval.id, status: 'allowed', decision: 'allow-once', presentation: { kind: 'plugin' } } } });
    assert.equal((await raced.adapter.reconcileNativeTurn(raced.task, {}, action)).reason, 'native_decision_unconfirmed');
  });
  await check('legacy exact agent cancellation uses sessions.abort, not chat-only cancellation', async () => {
    for (const receipt of [undefined, { ok: true, status: 'no-active-run', abortedRunId: null },
      { ok: true, status: 'aborted', abortedRunId: 'other' },
      { ok: true, status: 'aborted', abortedRunId: 'reserved-run', warning: 'history incomplete' }]) {
      const f = fixture({ abortReceipt: receipt, mutateHello: value => ({
        ...value, features: { methods: [...value.features.methods, 'sessions.abort'] },
      }) });
      delete f.task.repository_context.nativeAgent.transport;
      const result = await f.adapter.reconcileNativeTurn(f.task, {}, { kind: 'cancel' });
      assert.equal(result.cancellation.status, receipt ? 'unconfirmed' : 'acknowledged');
      assert.equal(result.cancellation.physicalQuiescence, false);
      assert.equal(f.calls.some(call => call.method === 'chat.abort'), false);
      assert.deepEqual(f.calls.find(call => call.method === 'sessions.abort').params,
        { key: f.task.repository_context.nativeAgent.sessionKey, agentId: 'main', runId: 'reserved-run' });
    }
  });
  await check('expired wait cache can recover only exact stable persistent native cancellation', async () => {
    const binding = { sessionKey: 'owned', agentId: 'main', runId: 'reserved' };
    const session = { key: 'owned', agentId: 'main', sessionId: 'physical', sessionModelRevision: 'revision',
      status: 'killed', lastRunId: 'reserved', abortedLastRun: true, hasActiveRun: false,
      activeRunIds: [], endedAt: 100 };
    const outcome = await readConversationOutcome(async method => method === 'sessions.describe'
      ? { session } : { status: 'timeout' }, binding);
    assert.equal(outcome.status, 'aborted');
    assert.equal(outcome.evidenceSource, 'native-session-terminal');
    assert.equal(outcome.physicalQuiescence, false);
    for (const delta of [{ lastRunId: 'other' }, { status: 'done' }, { abortedLastRun: false },
      { hasActiveRun: true }, { activeRunIds: ['active'] }, { activeRunIds: undefined },
      { endedAt: undefined }, { agentId: 'other' }, { sessionId: 'recreated' },
      { sessionModelRevision: 'changed' }]) {
      let reads = 0;
      const bad = await readConversationOutcome(async method => method === 'sessions.describe'
        ? { session: ++reads === 1 ? session : { ...session, ...delta } }
        : { status: 'timeout' }, binding);
      assert.equal(bad.status, 'unknown', JSON.stringify(delta));
    }
    for (const delta of [{ sessionModelRevision: undefined }, { endedAt: 0 }]) {
      const bad = await readConversationOutcome(async method => method === 'sessions.describe'
        ? { session: { ...session, ...delta } } : { status: 'timeout' }, binding);
      assert.equal(bad.status, 'unknown');
    }
    for (const wait of [{ runId: 'foreign', status: 'timeout' }, { status: 'ok' }, {}]) {
      const bad = await readConversationOutcome(async method => method === 'sessions.describe'
        ? { session } : wait, binding);
      assert.equal(bad.status, 'unknown');
    }
    const source = readConversationOutcome.toString();
    const mutation = source.replace('session.lastRunId === runId', 'true');
    assert.notEqual(source, mutation, 'CONTROL must remove the actual persistent exact-run guard');
    const broken = vm.runInNewContext(`(${mutation})`, { MAX_GRAPH_NODES: 128 });
    const foreign = await broken(async method => method === 'sessions.describe'
      ? { session: { ...session, lastRunId: 'foreign' } } : { status: 'timeout' }, binding);
    assert.throws(() => assert.equal(foreign.status, 'unknown'),
      'CONTROL: removing the persistent run guard incorrectly confirms another run cancellation');
  });
  await check('durable recovery requires matching native receipt and physical session, not last assistant text', async () => {
    const sessionKey = 'owned';
    const binding = { sessionKey, agentId: 'main', runId: 'reserved' };
    const session = { key: sessionKey, sessionId: 'physical', lifecycleRevision: 'incarnation',
      childSessions: ['native-child'], hasActiveSubagentRun: true };
    const terminal = { runId: 'reserved', status: 'ok',
      terminalReceipt: { runId: 'reserved', sessionId: 'physical' },
      terminalReply: { disposition: 'visible', text: 'Durable native reply' } };
    const request = async method => method === 'sessions.describe' ? { session } : terminal;
    const reply = await readConversationOutcome(request, binding);
    assert.equal(reply.status, 'reply_observed');
    assert.deepEqual(reply.delegation, { status: 'observed', attribution: 'session-only',
      childSessionKeys: ['native-child'], hasActiveSubagentRun: true },
    'A root reply is not descendant settlement; only observed session facts are projected');
    for (const receipt of [null, { runId: 'foreign', sessionId: 'physical' },
      { runId: 'reserved', sessionId: 'recreated' }]) {
      const outcome = await readConversationOutcome(async method => method === 'sessions.describe'
        ? { session } : { ...terminal, terminalReceipt: receipt }, binding);
      assert.equal(outcome.status, 'unknown');
    }
    const source = readConversationOutcome.toString();
    const mutation = source.replace('outcome.terminalReceipt.sessionId === after.sessionId', 'true');
    assert.notEqual(source, mutation, 'CONTROL mutation must match the real physical-session guard');
    const broken = vm.runInNewContext(`(${mutation})`, { MAX_GRAPH_NODES: 128 });
    const outcome = await broken(async method => method === 'sessions.describe'
      ? { session } : { ...terminal, terminalReceipt: { runId: 'reserved', sessionId: 'foreign' } }, binding);
    assert.throws(() => assert.equal(outcome.status, 'unknown'),
      'CONTROL: removing the session binding admits the foreign receipt rejected by the real consumer');
  });
  console.log(`${count} official conversation checks passed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
