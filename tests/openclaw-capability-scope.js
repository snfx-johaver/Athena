'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { runOpenclawAgentTurn, sessionKeyFor } = require('../lib/openclawAgent');
const { createOpenClawRuntimeAdapter, createNativeAgentAdmission } = require('../lib/agentRuntimeAdapters');
const { nativeAgentContext, ORIGIN, matchesNativeAgentRequest } = require('../lib/nativeAgentMode');
const { CAPABILITY, createCapabilityScopeVerifier,
  normalizeCapabilityScope } = require('../lib/openclawCapabilityScope');

const sessionId = crypto.randomUUID();
const revision = crypto.randomUUID();
const scope = { version: 1, allowedTools: ['web_fetch', 'read'] };
let passed = 0;

function frame(params, change = {}) {
  const receipt = {
    version: 1, runId: params.idempotencyKey, sessionKey: params.sessionKey,
    sessionId, sessionLifecycleRevision: revision, scopePresent: true,
    appliedScope: params.capabilityScope,
    ...change,
  };
  return { event: 'agent', payload: {
    runId: params.idempotencyKey, sessionKey: params.sessionKey, sessionId, seq: 1,
    stream: 'lifecycle', data: { phase: 'capability_scope', capabilityScopeReceipt: receipt },
  } };
}

function fixture(settings = {}) {
  const calls = [];
  const runId = crypto.randomUUID();
  let created = false;
  class GatewayClient {
    constructor(options) { this.options = options; }
    start() {
      this.options.onHelloOk({
        type: 'hello-ok',
        server: { buildId: 'fixture-build', bootId: 'fixture-boot', connId: 'fixture-connection', ...settings.server },
        auth: { role: 'operator', scopes: ['operator.read', 'operator.write', 'operator.approvals'] },
        features: { capabilities: ['mcp.final_effect_approval.v1', 'subagents.spawn_parent_outcome.v1',
          ...(settings.advertised === false ? [] : [CAPABILITY])] },
      });
    }
    async request(method, params) {
      calls.push({ method, params });
      if (method === settings.unsupportedMethod) throw new Error('Unsupported fixture API');
      if (method === 'sessions.describe' && settings.describe) return { session: settings.describe(params) };
      if (method === 'sessions.describe') return { session: settings.session === null || settings.fresh && !created ? null : {
        key: params.key, sessionId, lifecycleRevision: revision, ...settings.session,
      } };
      if (method === 'sessions.create') {
        created = true;
        return { ok: true, key: params.key, sessionId, runStarted: false, ...settings.creation };
      }
      if (method === 'sessions.patch' && Object.hasOwn(params, 'model')) {
        return { ok: true, key: params.key, entry: { sessionId } };
      }
      if (method === 'sessions.messages.subscribe') return settings.subscription || {
        subscribed: true, key: params.key, agentId: params.agentId,
        approvalReplay: { sessionKey: params.key, updatedAtMs: 1, truncated: false, approvals: [] },
      };
      if (method === 'sessions.messages.unsubscribe') return { ok: true };
      if (method === 'sessions.list') {
        const sessions = settings.children?.(params) || [];
        return { sessions, count: sessions.length, totalCount: sessions.length, hasMore: false, nextOffset: null };
      }
      if (method === 'chat.history') return { messages: [] };
      if (method === 'agent') {
        if (settings.events) settings.events(params, this.options.onEvent);
        else this.options.onEvent(frame(params));
        if (settings.disconnect) this.options.onClose(1006, 'fixture disconnect');
        return { status: 'accepted', runId: params.idempotencyKey, sessionKey: params.sessionKey,
          agentId: params.agentId, ...settings.ack };
      }
      if (method === 'sessions.abort') {
        return settings.abortUnconfirmed ? { ok: false }
          : { ok: true, status: 'aborted', abortedRunId: params.runId };
      }
      if (method === 'agent.wait') {
        if (calls.some(call => call.method === 'sessions.abort')) {
          return { runId: params.runId, status: 'error', stopReason: 'rpc', endedAt: 1 };
        }
        if (settings.wait) return settings.wait;
        return { runId: params.runId, status: 'ok', terminalReply: { disposition: 'visible', text: 'FIXTURE ONLY' } };
      }
      if (method === 'audit.list') return { events: [], hasMore: false };
      throw new Error(`Unexpected method ${method}`);
    }
    stop() {}
    async stopAndWait() {}
  }
  return {
    calls, runId,
    options: {
      env: { OPENCLAW_GATEWAY_URL: 'ws://inert-fixture', OPENCLAW_GATEWAY_PASSWORD: 'fixture' },
      sessionId: 'scope-fixture', agentId: 'frost', reservedRunId: runId,
      requireNativeAdmission: true, checkNativeAdmission: () => ({ ok: true }),
      capabilityScope: scope, clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 },
      deviceStore: { loadOrCreateDeviceIdentity: () => ({}) },
      messages: [{ role: 'user', content: 'Inspect inert fixture' }],
    },
  };
}

async function check(name, run) {
  await run();
  passed++;
  console.log(`ok ${name}`);
}

(async () => {
  await check('exact normalizer preserves deny-all and rejects present undefined, duplicates and wildcard names', () => {
    assert.deepEqual(normalizeCapabilityScope({ version: 1, allowedTools: [] }).allowedTools, []);
    for (const input of [undefined, null, { version: 1 }, { version: 1, allowedTools: ['read', 'read'] },
      { version: 1, allowedTools: ['read*'] }, { version: 1, allowedTools: [' read'] },
      { version: 1, allowedTools: ['read'], network: 'public-only' },
      { version: 1, allowedTools: [], extra: true }]) {
      assert.throws(() => normalizeCapabilityScope(input));
    }
  });
  await check('actual adapter routes only bound historical snapshots to the real metadata-only reader', async () => {
    const inspect = async (mutation, settings = {}, createAdapter = createOpenClawRuntimeAdapter) => {
      const f = fixture(settings);
      if (settings.rpcTerminal) {
        settings.wait = { runId: f.runId, status: 'error', stopReason: 'rpc', endedAt: 1 };
        settings.session = { agentId: 'frost', hasActiveRun: false, activeRunIds: [],
          lastRunId: f.runId, ...settings.session };
      }
      const key = sessionKeyFor(f.options.sessionId, 'frost');
      const native = { origin: ORIGIN, sessionSeed: f.options.sessionId, sessionKey: key,
        runId: f.runId, capabilityScope: scope };
      const nativeScopeEvidence = { version: 1,
        runtime: { buildId: 'fixture-build', bootId: 'fixture-boot', connId: 'fixture-connection' },
        receipt: { version: 1, runId: f.runId, sessionKey: key, sessionId,
          sessionLifecycleRevision: revision, scopePresent: true, appliedScope: scope } };
      const task = { status: 'cancellation_requested', repository_context: { nativeAgent: native } };
      const context = { nativeScopeEvidence };
      mutation?.({ native, context });
      const adapter = createAdapter({ ...f.options, nativeAgentAdmission: () => ({ ok: true }) });
      const result = await adapter.reconcileNativeTurn(task, context);
      assert.ok(f.calls.every(call => ['sessions.describe', 'sessions.list', 'agent.wait',
        'sessions.messages.subscribe', 'sessions.messages.unsubscribe'].includes(call.method)),
      JSON.stringify(f.calls));
      return { result, calls: f.calls };
    };
    const positive = await inspect();
    assert.equal(positive.result.ok, true, JSON.stringify(positive.result));
    assert.ok(positive.calls.some(call => call.method === 'agent.wait'));
    assert.ok(positive.calls.some(call => call.method === 'sessions.describe'));
    assert.ok(positive.result.nativeProjection.nativeScopeEvidence);
    assert.notEqual(positive.result.nativeProjection.cancellation?.status, 'terminal');
    const terminal = await inspect(null, { rpcTerminal: true });
    assert.equal(terminal.result.nativeProjection.cancellation.status, 'terminal');
    assert.equal(terminal.result.nativeProjection.cancellation.evidenceSource, 'runtime-wait');
    assert.equal(terminal.result.nativeProjection.cancellation.physicalQuiescence, false);
    const foreignRun = await inspect(null, { rpcTerminal: true, session: { lastRunId: 'foreign' } });
    assert.equal(foreignRun.result.nativeProjection.cancellation.status, 'unavailable');
    for (const mutation of [
      ({ native }) => { native.origin = 'spoof'; },
      ({ native }) => { native.sessionKey = 'foreign'; },
      ({ native }) => { native.runId = 'invalid'; },
      ({ native }) => { native.transport = null; },
      ({ native }) => { native.transport = 'unknown'; },
      ({ context }) => { delete context.nativeScopeEvidence; },
      ({ context }) => { context.nativeScopeEvidence.receipt.runId = crypto.randomUUID(); },
      ({ context }) => { context.nativeScopeEvidence.receipt.appliedScope = { version: 1, allowedTools: [] }; },
      ({ context }) => { context.nativeScopeEvidence.runtime.bootId = 'foreign'; },
      ({ context }) => { context.nativeScopeEvidence.receipt.sessionId = 'foreign'; },
    ]) {
      const rejected = await inspect(mutation);
      assert.equal(rejected.result.ok, false, JSON.stringify(rejected.result));
    }
    for (const unsupportedMethod of ['sessions.describe', 'sessions.list', 'agent.wait']) {
      const unsupported = await inspect(null, { unsupportedMethod });
      assert.notEqual(unsupported.result.nativeProjection?.cancellation?.status, 'terminal');
      assert.ok(unsupported.result.ok === false
        || unsupported.result.nativeProjection.graph.status === 'unavailable'
        || unsupported.result.nativeProjection.cancellation.status === 'unavailable');
    }
    const missingScope = await inspect(null, { advertised: false });
    assert.equal(missingScope.result.ok, false);
    assert.ok(missingScope.calls.every(call => call.method === 'sessions.messages.unsubscribe'));
    const weakIdle = await inspect(null, { session: { agentId: 'frost', hasActiveRun: false,
      activeRunIds: [], abortedLastRun: true, lastRunId: 'foreign', status: 'killed', endedAt: 1 } });
    assert.notEqual(weakIdle.result.nativeProjection.cancellation.status, 'terminal');
    const filename = require.resolve('../lib/agentRuntimeAdapters');
    const source = require('node:fs').readFileSync(filename, 'utf8');
    const mutated = source.replace('legacySnapshot ? runOpenclawAgentTurn : runOpenclawConversation',
      'runOpenclawConversation');
    assert.notEqual(mutated, source, 'CONTROL must remove the actual protocol route');
    const compiled = { exports: {} };
    require('node:vm').runInNewContext(mutated, { module: compiled,
      require: require('node:module').createRequire(filename), process });
    const broken = await inspect(null, {}, compiled.exports.createOpenClawRuntimeAdapter);
    assert.throws(() => assert.equal(broken.result.ok, true),
      'CONTROL must detect the original scoped recovery routing dead end');
  });
  await check('real transport subscribes before dispatch and accepts exact applied scope before ACK', async () => {
    const f = fixture({ events: (params, emit) =>
      emit(frame(params, { appliedScope: { version: 1, allowedTools: ['read', 'web_fetch'] } })) });
    const result = await runOpenclawAgentTurn(f.options);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.nativeCapabilityScopeReceipt.appliedScope.allowedTools, ['read', 'web_fetch']);
    assert.equal(result.nativeCapabilityScopeReceipt.sessionId, sessionId);
    const methods = f.calls.map(call => call.method);
    assert.ok(methods.indexOf('sessions.describe') < methods.indexOf('sessions.messages.subscribe'));
    assert.ok(methods.indexOf('sessions.messages.subscribe') < methods.indexOf('agent'));
    assert.equal(methods.filter(method => method === 'sessions.messages.unsubscribe').length, 1);
    const request = f.calls.find(call => call.method === 'agent').params;
    assert.equal(request.expectedExistingSessionId, sessionId);
    assert.equal(request.expectedExistingSessionLifecycleRevision, revision);
    assert.deepEqual(request.capabilityScope, result.nativeCapabilityScopeReceipt.appliedScope);
    assert.equal(f.calls.some(call => call.method === 'sessions.patch'
      && Object.hasOwn(call.params, 'toolOverrides')), false);
    assert.equal(methods.includes('sessions.abort'), false);
  });
  await check('absent scope is legacy, present empty is deny-all, present undefined is invalid before connection', async () => {
    const empty = fixture();
    empty.options.capabilityScope = { version: 1, allowedTools: [] };
    const result = await runOpenclawAgentTurn(empty.options);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.nativeCapabilityScopeReceipt.appliedScope.allowedTools, []);
    const legacy = fixture({ advertised: false, events() {} });
    delete legacy.options.capabilityScope;
    assert.equal((await runOpenclawAgentTurn(legacy.options)).ok, true);
    assert.equal(legacy.calls.some(call => call.method === 'sessions.messages.subscribe'), false);
    assert.equal(Object.hasOwn(legacy.calls.find(call => call.method === 'agent').params, 'capabilityScope'), false);
    const invalid = fixture();
    invalid.options.capabilityScope = undefined;
    assert.equal((await runOpenclawAgentTurn(invalid.options)).reason, 'native_scope_invalid');
    assert.equal(invalid.calls.length, 0);
  });
  await check('missing advertisement/session/lifecycle/subscription and unsupported composition reject without dispatch', async () => {
    for (const settings of [{ advertised: false }, { session: null },
      { session: { lifecycleRevision: undefined } }, { session: { sessionId: '' } },
      { subscription: { subscribed: true, key: 'another-session', agentId: 'frost' } }]) {
      const f = fixture(settings);
      assert.equal((await runOpenclawAgentTurn(f.options)).ok, false);
      assert.equal(f.calls.some(call => call.method === 'agent'), false);
    }
    const f = fixture();
    f.options.preflightTools = true;
    assert.equal((await runOpenclawAgentTurn(f.options)).reason, 'native_scope_unavailable');
    assert.equal(f.calls.length, 0);
  });
  await check('ACK, requested echo, wrong run and missing receipt cannot prove application; owned run is cancelled', async () => {
    for (const settings of [
      { events() {} },
      { events: (params, emit) => emit({ event: 'agent', payload: { ...params, stream: 'lifecycle',
        runId: params.idempotencyKey, data: { phase: 'start', capabilityScope: params.capabilityScope } } }) },
      { events: (params, emit) => emit(frame({ ...params, idempotencyKey: crypto.randomUUID() })) },
      { events() {}, abortUnconfirmed: true },
    ]) {
      const f = fixture(settings);
      const result = await runOpenclawAgentTurn(f.options);
      assert.equal(result.reason, 'native_scope_receipt_missing', JSON.stringify(result));
      assert.equal(result.ok, false);
      assert.equal(result.cancellationState, settings.abortUnconfirmed ? 'unconfirmed' : 'confirmed');
      assert.equal(f.calls.find(call => call.method === 'sessions.abort').params.runId, f.runId);
    }
  });
  await check('all receipt bindings, presence and exact normalized scope reject mismatches including narrower scopes', async () => {
    for (const change of [
      { runId: crypto.randomUUID() }, { sessionKey: 'other' }, { sessionId: crypto.randomUUID() },
      { sessionLifecycleRevision: 'other-revision' }, { scopePresent: false }, { scopePresent: undefined },
      { appliedScope: undefined }, { appliedScope: { version: 1, allowedTools: [] } },
      { appliedScope: { version: 1, allowedTools: ['read', 'web_fetch', 'exec'] } },
      { appliedScope: { version: 1, allowedTools: ['web_fetch'], network: 'public-only' } },
    ]) {
      const f = fixture({ events: (params, emit) => emit(frame(params, change)) });
      const result = await runOpenclawAgentTurn(f.options);
      assert.equal(result.ok, false, JSON.stringify(change));
      assert.equal(result.reason, 'native_scope_receipt_invalid', JSON.stringify(result));
      assert.equal(f.calls.find(call => call.method === 'sessions.abort').params.runId, f.runId);
    }
  });
  await check('a conflicting duplicate cannot restore success and invalid ACK still cancels the reserved run', async () => {
    const duplicate = fixture({ events: (params, emit) => {
      emit(frame(params));
      emit(frame(params, { sessionLifecycleRevision: 'changed' }));
      emit(frame(params));
    } });
    assert.equal((await runOpenclawAgentTurn(duplicate.options)).ok, false);
    const invalidAck = fixture({ ack: { runId: crypto.randomUUID() } });
    assert.equal((await runOpenclawAgentTurn(invalidAck.options)).reason, 'native_acceptance_unverified');
    assert.equal(invalidAck.calls.find(call => call.method === 'sessions.abort').params.runId, invalidAck.runId);
    const disconnected = fixture({ disconnect: true });
    const result = await runOpenclawAgentTurn(disconnected.options);
    assert.equal(result.reason, 'native_connection_changed');
    assert.equal(result.cancellationState, 'confirmed');
  });
  await check('missing receipt deadline uses the existing bounded scheduler and cancels a waiting owned run', async () => {
    const f = fixture({ events() {}, wait: new Promise(() => {}) });
    const scheduled = [];
    f.options.schedule = (callback, ms) => { const timer = { callback, ms }; scheduled.push(timer); return timer; };
    f.options.cancelSchedule = () => {};
    const resultPromise = runOpenclawAgentTurn(f.options);
    for (let tick = 0; tick < 40 && !f.calls.some(call => call.method === 'agent.wait'); tick++) {
      await Promise.resolve();
    }
    const deadline = scheduled.at(-1);
    assert.equal(deadline.ms, 10000);
    deadline.callback();
    const result = await resultPromise;
    assert.equal(result.reason, 'native_scope_receipt_missing');
    assert.equal(result.cancellationState, 'confirmed');
  });
  await check('pure verifier ignores noncanonical streams but rejects canonical envelope corruption', () => {
    const params = { idempotencyKey: crypto.randomUUID(), sessionKey: 'session', capabilityScope: scope };
    const verifier = createCapabilityScopeVerifier({
      runId: params.idempotencyKey, sessionKey: params.sessionKey,
      sessionId, sessionLifecycleRevision: revision, scope,
    });
    const valid = frame(params);
    assert.equal(verifier.accept({ ...valid, event: 'chat' }), false);
    for (const change of [{ sessionId: 'wrong' }, { sessionKey: 'wrong' }, { seq: 0 }]) {
      assert.throws(() => verifier.accept({ ...valid, payload: { ...valid.payload, ...change } }));
    }
    assert.equal(verifier.receipt, null);
  });
  await check('adapter requires server-owned native identity and does not allow unverified scoped recovery', async () => {
    const f = fixture();
    const adapter = createOpenClawRuntimeAdapter({ ...f.options, nativeAgentAdmission: () => ({ ok: true }) });
    const nativeAgent = { origin: ORIGIN, runId: f.runId, sessionSeed: 'scope-fixture',
      sessionKey: sessionKeyFor('scope-fixture', 'frost'), capabilityScope: scope };
    const task = { agent_id: 'frost', objective: 'Inspect inert fixture', repository_context: { nativeAgent } };
    const result = await adapter.startNativeTurn(task);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.reason, 'native_scope_unavailable');
    assert.equal(f.calls.length, 0, 'Official adapter cannot silently drop a historical restriction');
    assert.equal((await adapter.reconcileNativeTurn(task)).reason, 'native_scope_recovery_unavailable');
    assert.equal((await adapter.reconcileNativeTurn(task, {}, { kind: 'resolve', decision: 'allow-once' })).ok, false);
    nativeAgent.origin = 'client-supplied';
    assert.equal((await adapter.startNativeTurn(task)).reason, 'native_scope_authority_unavailable');
  });
  await check('public-only intent is native-owned while untrusted scope creation remains blocked', async () => {
    const input = { conversationId: crypto.randomUUID(), turnId: crypto.randomUUID(),
      objective: 'Use only public sources to research RFC 9110' };
    const read = async () => ({ mode: 'agent' });
    assert.equal((await nativeAgentContext(input, 'fixture-owner', read)).context.nativeAgent.capabilityScope, undefined);
    for (const change of [{ capabilityScope: scope }, { repositoryContext: { nativeAgent: { capabilityScope: scope } } }]) {
      assert.equal((await nativeAgentContext({ ...input, objective: 'Inspect fixture', ...change },
        'fixture-owner', read)).status, 409);
    }
    const legacy = await nativeAgentContext({ ...input, objective: 'Inspect fixture' }, 'fixture-owner', read);
    assert.equal(Object.hasOwn(legacy.context.nativeAgent, 'capabilityScope'), false);
  });
  await check('server no longer derives a custom public fetch scope or calls its retired qualifier', async () => {
    const input = { conversationId: crypto.randomUUID(), turnId: crypto.randomUUID(),
      objective: 'Use only public sources to research RFC 9110' };
    const read = async () => ({ mode: 'agent' });
    for (const advertised of [false, true]) {
      const f = fixture({ advertised });
      const admission = createNativeAgentAdmission(f.options);
      const context = await nativeAgentContext(input, 'fixture-owner', read,
        repository_context => admission({ repository_context }));
      assert.equal(context.context.nativeAgent.capabilityScope, undefined);
      assert.equal(context.context.nativeAgent.transport, 'openclaw-chat-v1');
      const qualifierCalls = f.calls.filter(call => call.method === 'agent');
      assert.equal(qualifierCalls.length, 0);
      assert.equal(f.calls.filter(call => call.method === 'sessions.create').length, 0);
    }
    assert.equal((await nativeAgentContext(input, 'fixture-owner', read, async () => {
      throw new Error('Retired classifier qualifier must not run');
    })).context.nativeAgent.capabilityScope, undefined);
    let called = false;
    assert.equal((await nativeAgentContext({ ...input, capabilityScope: scope }, 'fixture-owner', read, async () => {
      called = true;
    })).status, 409);
    assert.equal(called, false);
  });
  await check('fresh scoped sessions use metadata-only creation then pin exact read-back physical identity and lifecycle', async () => {
    const f = fixture({ fresh: true });
    assert.equal((await runOpenclawAgentTurn(f.options)).ok, true);
    assert.deepEqual(f.calls.filter(call => ['sessions.describe', 'sessions.create', 'sessions.messages.subscribe', 'agent']
      .includes(call.method)).map(call => call.method),
    ['sessions.describe', 'sessions.create', 'sessions.describe', 'sessions.describe', 'sessions.messages.subscribe', 'agent']);
    for (const creation of [{ sessionId: crypto.randomUUID() }, { runStarted: true }, { key: 'other' }]) {
      const invalid = fixture({ fresh: true, creation });
      const result = await runOpenclawAgentTurn(invalid.options);
      assert.equal(result.reason, 'native_scope_binding_unavailable');
      assert.equal(invalid.calls.some(call => call.method === 'agent'), false);
    }
  });
  await check('idempotent turn reuse distinguishes stored legacy authority, exact scope and lost scope presence', () => {
    const native = { origin: ORIGIN, conversationId: crypto.randomUUID(), requestHash: 'fixture-hash',
      capabilityScope: scope };
    const context = { nativeAgent: native };
    const task = { repository_context: { nativeAgent: { ...native } } };
    assert.equal(matchesNativeAgentRequest(task, context), true);
    task.repository_context.nativeAgent.capabilityScope = { version: 1, allowedTools: [] };
    assert.equal(matchesNativeAgentRequest(task, context), false);
    delete task.repository_context.nativeAgent.capabilityScope;
    assert.equal(matchesNativeAgentRequest(task, context), false);
    const legacy = { nativeAgent: { ...task.repository_context.nativeAgent } };
    assert.equal(matchesNativeAgentRequest(task, legacy), true);
    task.repository_context.nativeAgent.capabilityScope = scope;
    assert.equal(matchesNativeAgentRequest(task, legacy), false);
  });
  await check('scoped root persists actual admitted evidence and settles its exact graph after service restart using real PostgreSQL', async () => {
    const { PGlite } = require('@electric-sql/pglite');
    const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
    const { createAgentFabric } = require('../lib/agentFabric');
    const { createAgentFabricRepository } = require('../migrate/agentFabricRepository');
    const db = new PGlite({ extensions: { uuid_ossp } });
    try {
      await db.exec(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8'));
      const repository = createAgentFabricRepository(db);
      const prepare = async (settings = {}, objective = 'Use only public sources to research RFC 9110') => {
        const f = fixture(settings);
        // Retain historical producer/consumer tests without routing them through
        // the official adapter, which correctly refuses this retired contract.
        const historicalTurn = (task, extra = {}) => {
          const options = { ...f.options, sessionId: task.repository_context.nativeAgent.sessionSeed,
            agentId: task.repository_context.nativeAgent.agentId,
            reservedRunId: task.repository_context.nativeAgent.runId, ...extra };
          if (!options.capabilityScope) delete options.capabilityScope;
          return runOpenclawAgentTurn(options);
        };
        const adapter = {
          capabilities: {},
          admitNativeTurn(task) {
            if (objective !== 'Inspect supplied fixture') task.repository_context.nativeAgent.capabilityScope = {
              version: 1, allowedTools: ['web_fetch'], network: 'public-only',
            };
            delete task.repository_context.nativeAgent.transport;
            return historicalTurn(task, { nativeAction: { kind: 'qualify' },
              capabilityScope: task.repository_context.nativeAgent.capabilityScope });
          },
          startNativeTurn(task) {
            return historicalTurn(task, { capabilityScope: task.repository_context.nativeAgent.capabilityScope });
          },
          reconcileNativeTurn(task, context = {}) {
            return historicalTurn(task, { nativeAction: { kind: 'snapshot' },
              capabilityScope: task.repository_context.nativeAgent.capabilityScope,
              nativeScopeEvidence: context.nativeScopeEvidence });
          },
        };
        const factory = () => createAgentFabric({
          env: { ...f.options.env, SNFX_NATIVE_AGENT_MODE_ENABLED: 'true' }, repository,
          readConversation: async () => ({ mode: 'agent' }),
          adapters: new Map([['openclaw', adapter]]),
        });
        const service = factory();
        service.setDispatcher({ enqueue: async () => {}, cancel: async () => false });
        const created = await service.createTask({ mode: 'native-agent', runtimeId: 'openclaw',
          conversationId: crypto.randomUUID(), turnId: crypto.randomUUID(),
          objective }, 'fixture-owner');
        assert.equal(created.ok, true, JSON.stringify(created));
        await service.executeTask(created.task.id);
        return { f, factory, service, task: created.task };
      };
      const sameRuntime = {};
      const successful = await prepare(sameRuntime);
      const stored = await repository.readNativeScopeEvidence(successful.task.id, 'fixture-owner');
      assert.ok(stored?.metadata.nativeScopeEvidence, JSON.stringify({
        task: await repository.getTask(successful.task.id, 'fixture-owner'),
        events: await repository.listEvents(successful.task.id),
        runs: (await db.query('SELECT * FROM frost_agent_runs WHERE task_id = $1', [successful.task.id])).rows,
      }));
      assert.equal(stored.metadata.nativeScopeEvidence.receipt.runId,
        successful.task.repository_context.nativeAgent.runId);
      assert.equal(stored.metadata.nativeScopeEvidence.runtime.bootId, 'fixture-boot');
      sameRuntime.server = { connId: 'another-connection-on-same-boot' };
      const before = successful.f.calls.length;
      const restarted = successful.factory();
      const settled = await restarted.readTask(successful.task.id, 'fixture-owner');
      assert.equal(settled.status, 'completed', JSON.stringify(settled));
      assert.equal(settled.native_projection.turn.status, 'settled');
      assert.equal(settled.native_projection.graph.nodes[0].sessionId, sessionId);
      assert.equal(successful.f.calls.slice(before).some(call => call.method === 'agent'), false);
      assert.equal(successful.f.calls.slice(before).some(call => call.method.endsWith('approval.resolve')), false);

      for (const mutation of ['missing', 'binding', 'scope', 'request-scope-lost', 'boot', 'build', 'lifecycle',
        'physical', 'duplicate-event', 'duplicate-run', 'graph-race', 'missing-advertisement']) {
        const settings = {};
        const current = await prepare(settings);
        const evidence = await repository.readNativeScopeEvidence(current.task.id, 'fixture-owner');
        const proof = structuredClone(evidence.metadata);
        if (mutation === 'missing') delete proof.nativeScopeEvidence;
        if (mutation === 'binding') proof.nativeScopeEvidence.receipt.runId = crypto.randomUUID();
        if (mutation === 'scope') proof.nativeScopeEvidence.receipt.appliedScope.allowedTools = [];
        if (['missing', 'binding', 'scope'].includes(mutation)) {
          await db.query('UPDATE frost_agent_events SET metadata = $2 WHERE id = $1',
            [evidence.id, JSON.stringify(proof)]);
        }
        if (mutation === 'request-scope-lost') {
          await db.query(`UPDATE frost_agent_tasks SET repository_context =
            repository_context #- '{nativeAgent,capabilityScope}' WHERE id = $1`, [current.task.id]);
        }
        if (mutation === 'boot') settings.server = { bootId: 'another-boot' };
        if (mutation === 'build') settings.server = { buildId: 'another-build' };
        if (mutation === 'lifecycle') settings.session = { lifecycleRevision: 'another-revision' };
        if (mutation === 'physical') settings.session = { sessionId: crypto.randomUUID() };
        if (mutation === 'missing-advertisement') settings.advertised = false;
        if (mutation === 'duplicate-event') {
          await repository.addEvent({ taskId: current.task.id, eventType: 'task.native_projection',
            safeSummary: 'Duplicate fixture', metadata: proof, sensitivity: 'private' });
        }
        if (mutation === 'duplicate-run') await repository.createRun(current.task.id, 'openclaw');
        if (mutation === 'graph-race') {
          let reads = 0;
          settings.describe = params => ({ key: params.key, sessionId,
            lifecycleRevision: ++reads >= 3 ? 'replaced-during-graph' : revision });
        }
        const count = current.f.calls.length;
        const observed = await current.factory().readTask(current.task.id, 'fixture-owner');
        assert.equal(observed.status, 'running', `${mutation}: ${JSON.stringify(observed)}`);
        assert.equal(observed.native_projection.status, 'unavailable', mutation);
        assert.equal(current.f.calls.slice(count).some(call => call.method === 'agent'), false, mutation);
        assert.equal(await repository.settleNativeTask(current.task.id,
          current.task.repository_context.nativeAgent.runId, false), null, mutation);
        if (['missing', 'binding', 'scope', 'duplicate-event', 'duplicate-run'].includes(mutation)) {
          assert.equal(await repository.settleNativeTask(current.task.id,
            current.task.repository_context.nativeAgent.runId, false, evidence.metadata.nativeScopeEvidence), null, mutation);
        }
      }

      for (const settings of [{ events() {} }, {
        events: (params, emit) => emit(frame(params, { sessionLifecycleRevision: 'forged' })),
      }]) {
        const denied = await prepare(settings);
        const deniedRun = (await db.query('SELECT status FROM frost_agent_runs WHERE task_id = $1',
          [denied.task.id])).rows[0];
        assert.equal(deniedRun.status, 'failed');
        assert.equal(await repository.readNativeScopeEvidence(denied.task.id, 'fixture-owner'), null);
        assert.equal((await denied.factory().readTask(denied.task.id, 'fixture-owner')).status, 'running');
      }

      const withChild = await prepare();
      const native = withChild.task.repository_context.nativeAgent;
      const childKey = 'agent:frost:scope-child';
      const childId = crypto.randomUUID();
      const child = { key: childKey, sessionId: childId, agentId: 'frost', lifecycleRevision: 'child-revision',
        parentSessionKey: native.sessionKey, parentSessionId: sessionId, spawnedBy: native.sessionKey,
        spawnParentRunId: native.runId, subagentRunId: crypto.randomUUID(),
        status: 'done', subagentExecutionStatus: 'terminal',
        subagentRunOutcome: { status: 'ok', reason: 'subagent-complete' } };
      const childFixture = fixture({
        describe: params => params.key === childKey ? child
          : { key: params.key, sessionId, lifecycleRevision: revision },
        children: params => params.spawnedBy === native.sessionKey ? [child] : [],
      });
      const childAdapter = {
        reconcileNativeTurn(task, context) {
          return runOpenclawAgentTurn({ ...childFixture.options, sessionId: native.sessionSeed,
            agentId: native.agentId,
            reservedRunId: native.runId, nativeAction: { kind: 'snapshot' },
            capabilityScope: task.repository_context.nativeAgent.capabilityScope,
            nativeScopeEvidence: context.nativeScopeEvidence });
        },
      };
      const childService = createAgentFabric({ repository, env: { SNFX_NATIVE_AGENT_MODE_ENABLED: 'true' },
        adapters: new Map([['openclaw', childAdapter]]) });
      child.subagentExecutionStatus = 'running';
      child.status = 'running';
      const childActive = await childService.readTask(withChild.task.id, 'fixture-owner');
      assert.equal(childActive.status, 'running');
      assert.equal(childActive.native_projection.turn.status, 'active');
      child.subagentExecutionStatus = 'terminal';
      child.status = 'done';
      const childSettled = await childService.readTask(withChild.task.id, 'fixture-owner');
      assert.equal(childSettled.status, 'completed', JSON.stringify(childSettled));
      assert.equal(childSettled.native_projection.turn.childCount, 1);
      assert.equal(childFixture.calls.some(call => call.method === 'agent'), false);
      const legacy = await prepare({ events() {} }, 'Inspect supplied fixture');
      assert.equal(await repository.readNativeScopeEvidence(legacy.task.id, 'fixture-owner'), null);
      const legacySettled = await legacy.factory().readTask(legacy.task.id, 'fixture-owner');
      assert.equal(legacySettled.status, 'completed', JSON.stringify(legacySettled));
      assert.equal(Object.hasOwn(legacySettled.repository_context.nativeAgent, 'capabilityScope'), false);
    } finally {
      await db.close();
    }
  });
  console.log(`${passed} capability scope controls passed (inert Gateway, no sockets or model calls).`);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
