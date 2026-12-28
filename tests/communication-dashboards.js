'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
const { createCallEngine } = require('../integrations/openclaw/snfx-calls/engine.cjs');
const { effectKey, argsHash } = require('../integrations/openclaw/snfx-calls/effect-key.cjs');
const { projectCallReceipt } = require('../lib/frostCalls');
const { createCommunicationMessagingRouter, projectMessagingReceipt, createCommunicationMessagingAdminRouter,
  projectMessagingSettings } = require('../lib/communicationMessaging');
const { createCommunicationCallsHistoryRouter, projectCallHistoryReceipt } = require('../lib/frostCalls');
const root = path.join(__dirname, '..');
const identity = { agentId: 'main', sessionKey: 'agent:main:dashboard-fixture', sessionId: randomUUID() };
const request = { objective: 'Ask about availability', destinationName: 'Synthetic fixture',
  telephoneNumber: '+15555550123', category: 'availability',
  openingMessage: 'Hello, I am Frost, an AI assistant. May I ask about availability?' };
function engineFixture(options = {}) {
  const rows = new Map(), versions = new Map(), effects = [];
  const ledgerRows = new Map();
  const ledger = options.ledger || {
    async get(key) { return ledgerRows.get(key); },
    async reconcile(key) {
      const row = ledgerRows.get(key);
      if (!row) throw new Error('synthetic-call-effect-missing');
      row.state = 'succeeded';
      row.external_ref = `CA${'a'.repeat(32)}`;
      return { state: row.state, external_ref: row.external_ref };
    },
    async settle(key, state, detail = {}) {
      const row = ledgerRows.get(key);
      if (!row) throw new Error('synthetic-call-effect-missing');
      Object.assign(row, detail, { state });
      return row;
    },
  };
  const activeIdentity = options.identity || identity;
  const historySessions = new Set([activeIdentity.sessionId, ...(options.historySessionIds || [])]);
  let version = 0, state = 'active';
  const store = {
    async registerIfAbsent(key, value) { if (rows.has(key)) return false; rows.set(key, structuredClone(value)); versions.set(key, ++version); return true; },
    async observe(key) { return { value: structuredClone(rows.get(key)), comparison: versions.get(key) }; },
    async compareAndApply(key, comparison, update) {
      if (versions.get(key) !== comparison) return { status: 'conflict' };
      rows.set(key, structuredClone(update.value)); versions.set(key, ++version); return { status: 'applied' };
    },
    async entries() { return [...rows].map(([key, value]) => ({ key, value: structuredClone(value) })); },
    async lookup(key) { return rows.get(key); },
    async deleteIfEqual(key, value) { if (rows.get(key) !== value) return false; rows.delete(key); return true; },
  };
  const callId = randomUUID();
  const engine = createCallEngine({ store, historyAgentId: activeIdentity.agentId,
    effects: ledger, readProviderEvidence: options.readProviderEvidence,
    reconcileCall: async () => ({ confirmed: true, externalRef: `CA${'a'.repeat(32)}`, state: 'succeeded' }),
    assertHistoryCurrent: options.assertHistoryCurrent,
    authorizeHistory: async row => { if (!historySessions.has(row.sessionId)) throw new Error('call-session-retired'); },
    config: { allowedNumbers: [request.telephoneNumber, ...(options.allowedNumbers || [])],
      retentionDays: 7, maxCallsPerHour: 1 },
    readiness: async () => ({ ready: true }), summarize: async () => { throw new Error('No synthetic report'); },
    rpc: async (method, input) => {
      effects.push(method);
      options.onRpc?.(method);
      if (method === 'voicecall.status') return input.callId
        ? { found: true, call: { callId, state, startedAt: Date.now() - 3000, ...(state === 'completed' ? { endedAt: Date.now() } : {}),
          ...options.nativeStatus } }
        : { found: true, calls: [] };
      if (method === 'voicecall.initiate') return { initiated: true, callId };
      if (method === 'chat.history') {
        assert.deepEqual(Object.keys(input).sort(), ['agentId', 'limit', 'maxBytes', 'offset', 'sessionKey', 'toolResultMaxChars']);
        return options.history ? options.history(input)
          : { sessionKey: activeIdentity.sessionKey, sessionId: activeIdentity.sessionId, hasMore: false, messages: [] };
      }
      throw new Error(`Unexpected synthetic RPC ${method}`);
    } });
  async function start(id, revision, owner = activeIdentity) {
    const invocation = { ...owner, runId: owner.runId || randomUUID(), toolCallId: owner.toolCallId || randomUUID() };
    const action = await engine.approvalAction(id, revision, invocation);
    const key = effectKey({ taskId: id, step: 'voicecall.initiate', args: action.effectArgs });
    const hash = argsHash(action.effectArgs);
    ledgerRows.set(key, { action_id: id, idempotency_key: key, tool: 'twilio.call', state: 'attempting',
      args_hash: hash, task_id: invocation.runId, tool_call_id: invocation.toolCallId,
      attempt_count: 1, external_ref: null, manual_resolution: null });
    return engine.start(id, revision, invocation, { actionId: id, idempotencyKey: key,
      argsHash: hash, tool: 'twilio.call', state: 'attempting', taskId: invocation.runId,
      toolCallId: invocation.toolCallId });
  }
  return { engine, rows, effects, store, callId, start, setState(value) {
    state = value;
  } };
}
test('local call removal redacts history but cannot remove active/uncertain calls or reset hourly admission', async () => {
  const f = engineFixture(), brief = await f.engine.prepare(request, identity);
  const selection = [{ id: brief.id, revision: brief.revision }];
  await assert.rejects(f.engine.removeLocal(selection, { ...identity, sessionId: randomUUID() }), /not found/);
  await assert.rejects(f.engine.removeLocal([{ id: brief.id, revision: 'wrong' }], identity), /Only reviewed/);
  await f.start(brief.id, brief.revision, identity);
  await assert.rejects(f.engine.removeLocal(selection, identity), /unresolved ledger effect is locked/);
  f.setState('completed'); await f.engine.detail(brief.id, identity);
  f.setState('active');
  await assert.rejects(f.engine.removeLocal(selection, identity), /active or uncertain/);
  f.setState('completed'); await f.engine.detail(brief.id, identity);
  const receipt = await f.engine.removeLocal(selection, identity);
  assert.deepEqual(receipt, { removed: [brief.id], providerDeleted: false });
  assert.equal(f.rows.get(brief.id).request, undefined);
  assert.equal(f.rows.get(brief.id).callId, undefined);
  assert.ok(f.rows.get(brief.id).dispatchedAt);
  assert.deepEqual((await f.engine.snapshot(identity)).calls, []);
  await assert.rejects(f.engine.detail(brief.id, identity), /not found/);
  const next = await f.engine.prepare(request, identity);
  await assert.rejects(f.start(next.id, next.revision, identity), /hourly/);
  assert.equal(f.effects.filter(method => method === 'voicecall.initiate').length, 1);
  assert.equal(f.effects.some(method => /delete|remove|end/.test(method)), false);
});
test('bulk local removal validates all rows before redaction, requires exact revisions and rejects unresolved locks', async () => {
  const f = engineFixture(), a = await f.engine.prepare(request, identity), b = await f.engine.prepare(request, identity);
  const rows = [a, b].map(({ id, revision }) => ({ id, revision }));
  f.rows.set('dial-lock', b.id);
  await assert.rejects(f.engine.removeLocal(rows, identity), /Active and uncertain/);
  assert.ok(f.rows.get(a.id).request, 'An invalid bulk selection must not partially redact an earlier row');
  f.rows.delete('dial-lock'); f.rows.get(b.id).phase = 'reconciled';
  await assert.rejects(f.engine.removeLocal(rows, identity), /Only reviewed/);
  f.rows.get(b.id).phase = 'prepared';
  assert.equal((await f.engine.removeLocal(rows, identity)).removed.length, 2);
  assert.throws(() => projectCallReceipt('remove-local', {
    source: 'frost-calls', operation: 'remove-local', removed: [a.id], providerDeleted: true,
  }), /could not be confirmed/);
});
test('administrator retained history paginates across source sessions without widening per-conversation action admission', async () => {
  const f = engineFixture(), other = { ...identity, sessionKey: 'agent:main:another', sessionId: randomUUID() };
  const local = await f.engine.prepare(request, identity);
  const remote = await f.engine.prepare({ ...request, destinationName: 'Remote fixture' }, other);
  await f.engine.prepare({ ...request, destinationName: 'Remote fixture' }, identity);
  await f.engine.prepare(request, { ...identity, agentId: 'other-agent', sessionKey: 'agent:other-agent:private' });
  const first = await f.engine.retainedHistory({ limit: 1 });
  assert.equal(first.page.matching, 3); assert.ok(first.page.nextCursor);
  assert.equal(first.scope.kind, 'configured-agent-retained-local'); assert.equal(first.provider.available, false);
  const ids = [...first.calls.map(row => row.id)];
  let cursor = first.page.nextCursor;
  while (cursor) {
    const page = await f.engine.retainedHistory({ limit: 1, cursor });
    ids.push(...page.calls.map(row => row.id)); cursor = page.page.nextCursor;
  }
  assert.equal(new Set(ids).size, 3); assert.ok(ids.includes(remote.id)); assert.ok(ids.includes(local.id));
  assert.deepEqual(f.effects, [], 'Listing retained metadata must not poll providers, read transcripts or generate reports');
  const filtered = await f.engine.retainedHistory({ search: 'remote', limit: 1 });
  assert.equal(filtered.page.matching, 2);
  await assert.rejects(f.engine.retainedHistory({ search: 'different', cursor: filtered.page.nextCursor }), /valid local-record filters/);
  await assert.rejects(f.engine.retainedHistory({ limit: 51 }), /bounded history page/);
  await assert.rejects(f.engine.start(remote.id, remote.revision, identity), /not found/);
  assert.equal((await f.engine.snapshot(identity)).calls.length, 2);
  const at = Date.parse('2026-01-02T00:00:00.000Z');
  Object.assign(f.rows.get(remote.id), { phase: 'started', callId: f.callId, createdAt: at,
    terminalCall: { callId: f.callId, state: 'completed', startedAt: at, endedAt: at + 3000 },
    report: { outcome: 'unavailable', summary: 'No synthetic availability.' } });
  const narrowed = await f.engine.retainedHistory({ state: 'completed', outcome: 'unavailable',
    after: '2026-01-01T00:00:00.000Z', before: '2026-01-03T00:00:00.000Z' });
  assert.deepEqual(narrowed.calls.map(row => row.id), [remote.id]);
  assert.equal((await f.engine.retainedHistory({ after: '2026-01-03T00:00:00.000Z', state: 'completed' })).calls.length, 0);
});
test('configured NEXUS agent retains Calls history in the administrator Calls widget projection', async () => {
  const nexus = { agentId: 'nexus', sessionKey: 'agent:nexus:dashboard-fixture', sessionId: randomUUID() };
  const f = engineFixture({ identity: nexus });
  await f.engine.prepare(request, nexus);
  const router = createCommunicationCallsHistoryRouter({ enabled: () => true,
    connect: async () => ({ methods: ['snfx.calls.history'],
      async request(method, input) {
        assert.equal(method, 'snfx.calls.history');
        const { operation, ...query } = input;
        assert.equal(operation, 'list');
        return f.engine.retainedHistory(query);
      }, async stop() {} }) });
  const projected = await routeRequest(router, { operation: 'list', limit: 10 });
  assert.equal(projected.status, 200);
  assert.equal(projected.body.scope.agentId, 'nexus');
  assert.equal(projected.body.page.returned, 1);
  assert.equal(projected.body.calls[0].origin.agentId, 'nexus');
  assert.equal(projected.body.calls[0].origin.sessionKey, nexus.sessionKey);
  assert.deepEqual(f.effects, [], 'Showing NEXUS call history does not start or poll a provider call');
});
test('administrator retained Calls history continues masking legacy owner-test records', async () => {
  const nexus = { agentId: 'nexus', sessionKey: 'agent:nexus:dashboard-fixture', sessionId: randomUUID() };
  const frost = { agentId: 'frost', sessionKey: 'agent:frost:owner-widget', sessionId: randomUUID() };
  const target = '+15555555049';
  const f = engineFixture({ identity: nexus, allowedNumbers: [target], historySessionIds: [frost.sessionId] });
  const brief = await f.engine.prepare({ ...request, telephoneNumber: target }, frost);
  f.rows.get(brief.id).ownerTest = true;
  const router = createCommunicationCallsHistoryRouter({ enabled: () => true,
    connect: async () => ({ methods: ['snfx.calls.history'],
      async request(_method, input) {
        const { operation, ...query } = input;
        return operation === 'list' ? f.engine.retainedHistory(query)
          : f.engine.retainedDetail(input.id);
      }, async stop() {} }) });
  const listed = await routeRequest(router, { operation: 'list', limit: 10 });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.calls[0].request.telephoneNumber, '***049');
  assert.doesNotMatch(JSON.stringify(listed.body), /\+15555555049/);
  const detail = await routeRequest(router, { operation: 'detail', id: brief.id });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.call.request.telephoneNumber, '***049');
  assert.doesNotMatch(JSON.stringify(detail.body), /\+15555555049/);
});
test('NEXUS administrator can read Frost and legacy origins without acquiring their action or removal authority', async () => {
  const nexus = { agentId: 'nexus', sessionKey: 'agent:nexus:dashboard-fixture', sessionId: randomUUID() };
  const frost = { agentId: 'frost', sessionKey: 'agent:frost:fixture', sessionId: randomUUID() };
  const legacy = { agentId: 'frost-mind', sessionKey: 'agent:frost-mind:fixture', sessionId: randomUUID() };
  const other = { agentId: 'grid', sessionKey: 'agent:grid:fixture', sessionId: randomUUID() };
  const f = engineFixture({ identity: nexus });
  const own = await f.engine.prepare(request, nexus);
  const current = await f.engine.prepare(request, frost);
  const previous = await f.engine.prepare(request, legacy);
  const excluded = await f.engine.prepare(request, other);
  const before = JSON.stringify([...f.rows]);
  const list = await f.engine.retainedHistory();
  assert.deepEqual(new Set(list.calls.map(row => row.id)), new Set([own.id, current.id, previous.id]));
  assert.equal(projectCallHistoryReceipt('list', list), list);
  assert.equal((await f.engine.retainedDetail(previous.id)).call.origin.sessionId, legacy.sessionId);
  await assert.rejects(f.engine.retainedDetail(excluded.id), /not found/);
  await assert.rejects(f.engine.start(previous.id, previous.revision, nexus), /not found/);
  await assert.rejects(f.engine.removeHistory([{ id: previous.id, revision: previous.revision }]), /not found/);
  await assert.rejects(f.engine.removeHistory([{ id: current.id, revision: current.revision }]), /not found/);
  const forged = structuredClone(list);
  forged.calls[0].origin.sessionKey = 'agent:grid:fixture';
  assert.throws(() => projectCallHistoryReceipt('list', forged), /could not be verified/);
  assert.equal(JSON.stringify([...f.rows]), before);
  assert.deepEqual(f.effects, []);
});
test('Frost administrator retains legacy call history without acquiring its action or removal authority', async () => {
  const frost = { agentId: 'frost', sessionKey: 'agent:frost:fixture', sessionId: randomUUID() };
  const legacy = { agentId: 'frost-mind', sessionKey: 'agent:frost-mind:fixture', sessionId: randomUUID() };
  const other = { agentId: 'grid', sessionKey: 'agent:grid:fixture', sessionId: randomUUID() };
  const f = engineFixture({ identity: frost });
  const own = await f.engine.prepare(request, frost);
  const previous = await f.engine.prepare(request, legacy);
  const excluded = await f.engine.prepare(request, other);
  const before = JSON.stringify([...f.rows]);
  const list = await f.engine.retainedHistory();
  assert.deepEqual(new Set(list.calls.map(row => row.id)), new Set([own.id, previous.id]));
  assert.equal(projectCallHistoryReceipt('list', list), list);
  assert.equal((await f.engine.retainedDetail(previous.id)).call.origin.sessionId, legacy.sessionId);
  await assert.rejects(f.engine.retainedDetail(excluded.id), /not found/);
  await assert.rejects(f.engine.start(previous.id, previous.revision, frost), /not found/);
  await assert.rejects(f.engine.removeHistory([{ id: previous.id, revision: previous.revision }]), /not found/);
  assert.equal(JSON.stringify([...f.rows]), before);
  assert.deepEqual(f.effects, []);
});
test('administrator detail is read-only and refuses transcript substitution for retired source generations', async () => {
  const f = engineFixture(), brief = await f.engine.prepare(request, identity);
  await f.start(brief.id, brief.revision, identity); f.setState('completed');
  await f.engine.detail(brief.id, identity);
  const before = JSON.stringify([...f.rows]);
  const detail = await f.engine.retainedDetail(brief.id);
  assert.equal(detail.call.transcriptComplete, true);
  assert.equal(detail.call.origin.sessionId, identity.sessionId);
  assert.equal(JSON.stringify([...f.rows]), before, 'Admin reads must not mutate report state, admission locks or call state');
  const retired = await f.engine.prepare(request, { ...identity, sessionId: randomUUID() });
  Object.assign(f.rows.get(retired.id), { phase: 'started', callId: f.callId,
    terminalCall: { callId: f.callId, state: 'completed', startedAt: Date.now() - 3000, endedAt: Date.now() } });
  f.effects.length = 0;
  const unavailable = await f.engine.retainedDetail(retired.id);
  assert.equal(unavailable.call.transcriptComplete, false);
  assert.match(unavailable.call.transcriptNotice, /No transcript was read from another session generation/);
  assert.deepEqual(f.effects, ['voicecall.status']);
});
test('ordinary snapshots and administrator detail accept the stock history shape but reject a changed response session', async () => {
  let mismatch = false, historyReads = 0;
  const f = engineFixture({ history: input => {
    historyReads++;
    return { sessionKey: input.sessionKey, sessionId: mismatch ? randomUUID() : identity.sessionId, hasMore: false, messages: [] };
  } });
  const brief = await f.engine.prepare(request, identity);
  await f.start(brief.id, brief.revision, identity);
  assert.equal((await f.engine.snapshot(identity)).calls[0].id, brief.id);
  assert.equal((await f.engine.retainedDetail(brief.id)).call.id, brief.id);
  mismatch = true;
  await assert.rejects(f.engine.snapshot(identity), /different native session generation/);
  await assert.rejects(f.engine.retainedDetail(brief.id), /different native session generation/);
  assert.ok(historyReads >= 4);
});
test('administrator exact provider evidence requires a matching ledger and native SID and rechecks authority', async () => {
  const sid = `CA${'a'.repeat(32)}`, key = 'b'.repeat(64);
  let current = true, revoke = false, providerReads = 0, effect;
  const f = engineFixture({
    ledger: { async get() { return effect; } },
    assertHistoryCurrent() { if (!current) throw new Error('revoked'); },
    nativeStatus: { provider: 'twilio', direction: 'outbound', providerCallId: sid },
    readProviderEvidence: async requested => {
      providerReads++; assert.equal(requested, sid); if (revoke) current = false;
      return { sid, status: 'completed', durationSeconds: 30 };
    },
  });
  const brief = await f.engine.prepare(request, identity);
  Object.assign(f.rows.get(brief.id), { phase: 'started', callId: f.callId, effectIdempotencyKey: key });
  effect = { action_id: brief.id, idempotency_key: key, tool: 'twilio.call', state: 'succeeded', external_ref: sid };
  assert.deepEqual(await f.engine.retainedProviderEvidence(brief.id),
    { source: 'frost-calls-provider-evidence', id: brief.id, sid, status: 'completed', durationSeconds: 30 });
  effect.external_ref = `CA${'c'.repeat(32)}`;
  await assert.rejects(f.engine.retainedProviderEvidence(brief.id), /could not be verified/);
  assert.equal(providerReads, 1);
  effect.external_ref = sid; revoke = true;
  await assert.rejects(f.engine.retainedProviderEvidence(brief.id), /revoked/);
  assert.equal(f.effects.includes('voicecall.initiate'), false);
});
test('administrator removal allows only confirmed terminal records and preserves admission accounting', async () => {
  const f = engineFixture(), brief = await f.engine.prepare(request, identity), selection = [{ id: brief.id, revision: brief.revision }];
  await assert.rejects(f.engine.removeHistory(selection), /Only reviewed/);
  await f.start(brief.id, brief.revision, identity);
  await assert.rejects(f.engine.removeHistory(selection), /unresolved ledger effect is locked/);
  f.setState('completed'); await f.engine.detail(brief.id, identity);
  const result = await f.engine.removeHistory(selection);
  assert.equal(result.source, 'frost-calls-history'); assert.equal(result.providerDeleted, false);
  assert.ok(f.rows.get(brief.id).dispatchedAt); assert.equal(f.rows.get(brief.id).request, undefined);
  const next = await f.engine.prepare(request, identity);
  await assert.rejects(f.start(next.id, next.revision, identity), /hourly/);
  const receipt = await f.engine.retainedHistory();
  assert.equal(receipt.page.matching, 1);
  assert.throws(() => projectCallHistoryReceipt('list', { ...receipt, provider: {
    available: true, providerWide: true, reason: 'Unsupported provider-wide claim',
  } }), /could not be verified/);
});
test('administrator transcripts report output bounds and recheck current authority after native reads', async () => {
  let current = true, revoke = false;
  const f = engineFixture({
    assertHistoryCurrent() { if (!current) throw new Error('retired-administrator-request'); },
    onRpc(method) { if (revoke && method === 'chat.history') current = false; },
    history: input => ({ sessionKey: input.sessionKey, sessionId: identity.sessionId, hasMore: false,
      messages: [{ role: 'assistant', provider: 'openclaw', model: 'voice-call',
        content: `Voice call ${f.callId}\nTranscript:\n` + Array(600).fill('Assistant: Synthetic bounded speech.').join('\n') }] }),
  });
  const brief = await f.engine.prepare(request, identity);
  await f.start(brief.id, brief.revision, identity);
  const detail = await f.engine.retainedDetail(brief.id);
  assert.equal(detail.call.transcript.length, 500);
  assert.equal(detail.call.transcriptComplete, false);
  assert.match(detail.call.transcriptNotice, /output bound reached/);
  revoke = true;
  await assert.rejects(f.engine.retainedDetail(brief.id), /retired-administrator-request/);
  assert.equal(f.effects.filter(method => method === 'voicecall.initiate').length, 1);
});
test('native retained-history methods require current administrator scopes and cannot become live-call action routes', async () => {
  const f = engineFixture(), methods = new Map(), registrations = new Map();
  await f.engine.prepare(request, identity);
  const source = fs.readFileSync(path.join(root, 'integrations', 'openclaw', 'snfx-calls', 'index.mjs'), 'utf8')
    .replace(/^import .+;\r?$/gm, '').replace('export default definePluginEntry(', 'return definePluginEntry(').replace(/^export /gm, '');
  const plugin = new Function('definePluginEntry', 'dispatchGatewayMethod', 'resolveConfiguredRealtimeVoiceProviderAsync',
    'isBlockedHostnameOrIp', 'requests', 'engines', 'twilioReconciliation', 'createOwnerApprovalClient', source)(value => value,
    async () => { throw new Error('No external RPC is authorized by this fixture'); }, async () => null, () => false,
    require('../integrations/openclaw/snfx-calls/request.cjs'), { createCallEngine },
    require('../integrations/openclaw/snfx-calls/twilioReconciliation.cjs'),
    () => ({ claim: async () => { throw new Error('No synthetic owner approval was requested'); } }));
  plugin.register({ pluginConfig: {}, logger: { warn() {} }, on() {}, registerTool() {},
    registerGatewayMethod(name, handler, options) { methods.set(name, handler); registrations.set(name, options.scope); },
    runtime: { config: { current: () => ({ plugins: { entries: { 'voice-call': { config: { agentId: identity.agentId } } } } }) },
      state: { openKeyedStoreV2(_options, authority) { authority.assertCurrent(); return f.store; } } } });
  assert.equal(registrations.get('snfx.calls.history'), 'operator.read');
  assert.equal(registrations.get('snfx.calls.history.remove'), 'operator.admin');
  let current = true;
  const invoke = async (method, scopes, params) => {
    let response;
    await methods.get(method)({ params, client: { connect: { role: 'operator', scopes } },
      hasCurrentClientAuthority: () => current, respond: (ok, data, error) => { response = { ok, data, error }; } });
    return response;
  };
  assert.equal((await invoke('snfx.calls.history', ['operator.read'], { operation: 'list' })).ok, false);
  const scopes = ['operator.read', 'operator.admin'];
  assert.equal((await invoke('snfx.calls.history', scopes, { operation: 'list' })).data.page.returned, 1);
  assert.equal((await invoke('snfx.calls.history', scopes, { operation: 'start' })).ok, false);
  assert.equal((await invoke('snfx.calls.history', scopes, { operation: 'list', identity })).ok, false);
  assert.equal((await invoke('snfx.calls.history.remove', scopes, { operation: 'remove-local', records: [], confirmLocalRemoval: true })).ok, false);
  const entries = f.store.entries;
  f.store.entries = async () => { const result = await entries(); current = false; return result; };
  assert.equal((await invoke('snfx.calls.history', scopes, { operation: 'list' })).ok, false);
  assert.equal(f.rows.size, 1); assert.deepEqual(f.effects, []);
});
test('Frost native history reads only the exact legacy session generation', async () => {
  const frost = { agentId: 'frost', sessionKey: 'agent:frost:fixture', sessionId: randomUUID() };
  const legacy = { agentId: 'frost-mind', sessionKey: 'agent:frost-mind:fixture', sessionId: randomUUID() };
  const f = engineFixture({ identity: frost }), methods = new Map();
  const brief = await f.engine.prepare(request, legacy);
  Object.assign(f.rows.get(brief.id), { phase: 'started', callId: f.callId });
  let currentSession = legacy.sessionId, historyReads = 0;
  const source = fs.readFileSync(path.join(root, 'integrations', 'openclaw', 'snfx-calls', 'index.mjs'), 'utf8')
    .replace(/^import .+;\r?$/gm, '').replace('export default definePluginEntry(', 'return definePluginEntry(').replace(/^export /gm, '');
  const plugin = new Function('definePluginEntry', 'dispatchGatewayMethod', 'requests', 'engines',
    'createOwnerApprovalClient', source)(value => value,
    async (method, params) => {
      if (method === 'sessions.describe') return { ok: true, payload: { session: { key: params.key, sessionId: currentSession } } };
      if (method === 'voicecall.status') return { ok: true, payload: { found: true,
        call: { callId: f.callId, state: 'completed', startedAt: 1, endedAt: 2 } } };
      if (method === 'chat.history') {
        historyReads++;
        return { ok: true, payload: { sessionKey: legacy.sessionKey, sessionId: legacy.sessionId, hasMore: false,
          messages: [{ role: 'assistant', provider: 'openclaw', model: 'voice-call',
            content: `Voice call ${f.callId}\nOutcome: completed\n\nTranscript:\nCallee: Confirmed.` }] } };
      }
      throw new Error(`Unexpected RPC ${method}`);
    }, require('../integrations/openclaw/snfx-calls/request.cjs'), { createCallEngine },
    () => ({ claim: async () => { throw new Error('No synthetic owner approval was requested'); } }));
  plugin.register({ pluginConfig: {}, logger: { warn() {} }, on() {}, registerTool() {},
    registerGatewayMethod(name, handler) { methods.set(name, handler); },
    runtime: { config: { current: () => ({ plugins: { entries: { 'voice-call': { config: { agentId: 'frost' } } } } }) },
      state: { openKeyedStoreV2(_options, authority) { authority.assertCurrent(); return f.store; } } } });
  const detail = async () => {
    let response;
    await methods.get('snfx.calls.history')({ params: { operation: 'detail', id: brief.id },
      client: { connect: { role: 'operator', scopes: ['operator.read', 'operator.admin'] } },
      hasCurrentClientAuthority: () => true, respond(ok, payload) { response = { ok, payload }; } });
    return response;
  };
  const original = await detail();
  assert.equal(original.ok, true);
  assert.deepEqual(original.payload.call.transcript, ['Callee: Confirmed.']);
  assert.equal(projectCallHistoryReceipt('detail', original.payload), original.payload);
  currentSession = randomUUID();
  const rebound = await detail();
  assert.equal(rebound.ok, true);
  assert.deepEqual(rebound.payload.call.transcript, []);
  assert.equal(rebound.payload.call.transcriptComplete, false);
  assert.equal(historyReads, 1, 'A replacement generation must not be read');
});
test('provider evidence gateway requires live admin read authority before and after the provider read', async () => {
  const methods = new Map(), id = randomUUID(), sid = `CA${'a'.repeat(32)}`;
  let current = true, revoke = false, reads = 0;
  const source = fs.readFileSync(path.join(root, 'integrations', 'openclaw', 'snfx-calls', 'index.mjs'), 'utf8')
    .replace(/^import .+;\r?$/gm, '').replace('export default definePluginEntry(', 'return definePluginEntry(').replace(/^export /gm, '');
  const plugin = new Function('definePluginEntry', 'requests', 'engines', 'createOwnerApprovalClient', source)(value => value,
    require('../integrations/openclaw/snfx-calls/request.cjs'), { createCallEngine: () => ({
      async retainedProviderEvidence(requestId) {
        reads++; assert.equal(requestId, id); if (revoke) current = false;
        return { source: 'frost-calls-provider-evidence', id, sid, status: 'completed', durationSeconds: 12 };
      },
    }) }, () => ({ claim: async () => { throw new Error('No synthetic owner approval was requested'); } }));
  plugin.register({ pluginConfig: {}, logger: { warn() {} }, on() {}, registerTool() {},
    registerGatewayMethod(name, handler) { methods.set(name, handler); },
    runtime: { config: { current: () => ({}) }, state: { openKeyedStoreV2() { return {}; } } } });
  const invoke = async (scopes, params = { operation: 'provider-evidence', id }) => {
    let response;
    await methods.get('snfx.calls.history')({ params, client: { connect: { role: 'operator', scopes } },
      hasCurrentClientAuthority: () => current, respond(ok, payload) { response = { ok, payload }; } });
    return response;
  };
  assert.equal((await invoke(['operator.read'])).ok, false);
  assert.equal(reads, 0);
  assert.equal((await invoke(['operator.read', 'operator.admin'], { operation: 'provider-evidence', id, sid })).ok, false);
  assert.equal(reads, 0);
  assert.equal((await invoke(['operator.read', 'operator.admin'])).payload.sid, sid);
  revoke = true;
  assert.equal((await invoke(['operator.read', 'operator.admin'])).ok, false);
});
function dashboard() {
  return { source: 'communications-dashboard', channels: { signal: { history: true, draft: true },
    whatsapp: { history: false, draft: true } }, drafts: [], notice: 'Exact native approval remains required.' };
}
const receipt = (toolName, structuredContent) => ({ ok: true, source: 'plugin', toolName, output: { structuredContent } });
test('messaging projections reject invented WhatsApp history, excessive messages and private extra fields', () => {
  const valid = dashboard();
  assert.deepEqual(projectMessagingReceipt('dashboard', receipt('messaging_dashboard', valid)), valid);
  assert.throws(() => projectMessagingReceipt('dashboard', receipt('messaging_dashboard',
    { ...valid, channels: { ...valid.channels, whatsapp: { history: true, draft: true } } })), /could not be verified/);
  assert.throws(() => projectMessagingReceipt('dashboard', receipt('messaging_dashboard', { ...valid, credential: 'never expose' })), /could not be verified/);
  assert.throws(() => projectMessagingReceipt('dashboard', receipt('messaging_send', valid)), /could not be verified/);
  assert.throws(() => projectMessagingReceipt('signal-history', receipt('signal_history_read', {
    source: 'signal-ingested-personal-transcripts', count: 21, messages: Array(21).fill({}), coverage: {},
  })), /could not be verified/);
});
async function routeRequest(router, input, url = '/') {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode, body }); } };
    router.handle({ method: 'POST', url, session: { username: 'fixture-owner' }, body: input }, res,
      error => reject(error || new Error('Router did not respond')));
  });
}
test('messaging router binds stock tool invocation to the owned native session and never exposes a send route', async () => {
  const calls = [], id = randomUUID();
  const router = createCommunicationMessagingRouter({ enabled: () => true,
    readConversation: async (owner, key) => {
      assert.equal(owner, 'fixture-owner'); assert.equal(key, id);
      return { mode: 'agent', provider: 'openclaw', native_agent_id: identity.agentId,
        native_session_key: identity.sessionKey, native_session_id: identity.sessionId };
    },
    connect: async () => ({ methods: ['tools.invoke'],
      async request(method, input) {
        calls.push({ method, input });
        if (method === 'sessions.describe') return { session: { key: identity.sessionKey, sessionId: identity.sessionId } };
        assert.deepEqual(input, { name: 'messaging_dashboard', args: {}, agentId: identity.agentId,
          sessionKey: identity.sessionKey, conversationReadOrigin: 'direct-operator' });
        return receipt('messaging_dashboard', dashboard());
      }, async stop() {} }),
  });
  assert.equal((await routeRequest(router, { operation: 'dashboard', conversationId: id })).status, 200);
  assert.equal(calls.filter(row => row.method === 'tools.invoke').length, 1);
  for (const operation of ['send', 'delete', 'whatsapp-history']) {
    assert.equal((await routeRequest(router, { operation, conversationId: id })).status, 400);
  }
  assert.equal(calls.filter(row => row.method === 'tools.invoke').length, 1);
});
test('administrator history router accepts only explicit local-history operations and verified native projections', async () => {
  const f = engineFixture(); await f.engine.prepare(request, identity);
  const requests = [];
  const router = createCommunicationCallsHistoryRouter({ enabled: () => true,
    connect: async () => ({ methods: ['snfx.calls.history'],
      async request(method, input) {
        requests.push({ method, input }); const { operation, ...query } = input;
        assert.equal(operation, 'list'); return f.engine.retainedHistory(query);
      }, async stop() {} }) });
  const result = await routeRequest(router, { operation: 'list', limit: 10 });
  assert.equal(result.status, 200);
  assert.equal(result.body.page.returned, 1);
  assert.equal(requests[0].method, 'snfx.calls.history');
  assert.equal((await routeRequest(router, { operation: 'list', conversationId: randomUUID() })).status, 400);
  assert.equal((await routeRequest(router, { operation: 'start', id: randomUUID() })).status, 400);
  assert.equal((await routeRequest(router, { operation: 'remove-local', records: [], confirmLocalRemoval: false })).status, 400);
  assert.equal(requests.length, 1);
});
test('administrator exact provider receipt excludes private fields and cannot be substituted', async () => {
  const id = randomUUID(), sid = `CA${'a'.repeat(32)}`;
  let response = { source: 'frost-calls-provider-evidence', id, sid, status: 'completed', durationSeconds: 12 }, reads = 0;
  const router = createCommunicationCallsHistoryRouter({ enabled: () => true,
    connect: async () => ({ methods: ['snfx.calls.history'],
      async request(method, input) { reads++; assert.equal(method, 'snfx.calls.history');
        assert.deepEqual(input, { operation: 'provider-evidence', id }); return response; },
      async stop() {} }) });
  assert.equal((await routeRequest(router, { operation: 'provider-evidence', id })).status, 200);
  for (const change of [{ id: randomUUID() }, { sid: 'invalid' }, { durationSeconds: -1 }, { phone: 'private' }]) {
    const saved = response; response = { ...response, ...change };
    assert.equal((await routeRequest(router, { operation: 'provider-evidence', id })).status, 502);
    response = saved;
  }
  assert.equal((await routeRequest(router, { operation: 'provider-evidence', id, sid })).status, 400);
  assert.equal(reads, 5);
});
test('native direct-operator reads still require exact current personal grants; operator sends cannot bypass approval', async () => {
  const dir = path.join(root, 'integrations', 'openclaw', 'snfx-communications');
  const { assertCaller } = await import(pathToFileURL(path.join(dir, 'access.mjs')).href);
  const { createMessagingSender } = await import(pathToFileURL(path.join(dir, 'send-policy.mjs')).href);
  const binding = { ...identity, lifecycleRevision: 'current' };
  const entry = { ...binding, chatType: 'direct' };
  const grant = { agentId: identity.agentId, callers: [binding] };
  const context = { ...identity, conversationReadOrigin: 'direct-operator', senderIsOwner: false };
  assert.equal(assertCaller(context, { grant }, () => entry), grant);
  assert.throws(() => assertCaller({ ...context, conversationReadOrigin: 'delegated' }, { grant }, () => entry), /owner-required/);
  assert.throws(() => assertCaller(context, { grant }, () => ({ ...entry, lifecycleRevision: 'retired' })), /not-authorized/);
  const sender = createMessagingSender({ store: { read: () => ({ grant }) }, getEntry: () => entry, sources: {} });
  await assert.rejects(sender.send(context, { draftId: randomUUID() }, 'operator-call'), /current-message-invocation-required/);
});
function domFixture() {
  const dom = fixtureDom(), create = dom.document.createElement;
  dom.document.createElement = tag => {
    const item = create(tag); item.style = { setProperty() {} };
    item.insertBefore = (child, target) => {
      child.remove(); const index = item.children.indexOf(target);
      if (index < 0) throw new Error('Missing fixture insertion target');
      item.children.splice(index, 0, child); child.parent = item;
    };
    return item;
  };
  const source = fs.readFileSync(path.join(root, 'public', 'js', 'frost', 'widgetIcons.js'), 'utf8') + '\n'
    + fs.readFileSync(path.join(root, 'public', 'js', 'communication', 'messaging.js'), 'utf8');
  dom.messaging = new Function(...Object.keys(dom.globals), source.replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '')
    + '\nreturn {createMessagingView,messageInsights};')(...Object.values(dom.globals));
  return dom;
}
test('Calls page reuses the widget transport, charts only returned records, and confirms exact local removal', async () => {
  const dom = domFixture();
  const { createCallsWidget, callStatistics } = dom.load('callsWidget.js', ['createCallsWidget', 'callStatistics']);
  const id = randomUUID(), conversationId = randomUUID(), revision = createHash('sha256').update('fixture').digest('hex');
  const calls = [{ id, revision, request, createdAt: Date.now(), phase: 'prepared', state: 'prepared',
    callId: null, terminal: false, report: null, durationSeconds: null }];
  const operations = []; let confirmations = 0, allow = false;
  const view = createCallsWidget({ document: dom.document, window: dom.globals.window,
    surface: 'page', endpoint: '/fixture-calls', conversation: () => ({ id: conversationId }),
    confirm: () => { confirmations++; return allow; },
    fetch: async (url, init) => {
      assert.equal(url, '/fixture-calls'); const input = JSON.parse(init.body); operations.push(input);
      return { ok: true, json: async () => input.operation === 'readiness'
        ? { source: 'frost-calls', ready: true, checks: [], capabilities: {} }
        : input.operation === 'remove-local' ? { source: 'frost-calls', removed: [id], providerDeleted: false }
          : { source: 'frost-calls', calls } };
    } });
  view.start(); await settle();
  assert.equal(view.element.dataset.surface, 'page');
  assert.match(view.element.textContent, /1 loaded records/);
  assert.deepEqual(callStatistics(calls).outcomes, { prepared: 1 });
  dom.button(view.element, 'Clear eligible local records').fire('click'); await settle();
  assert.equal(confirmations, 1);
  assert.deepEqual(operations.map(row => row.operation), ['readiness', 'snapshot']);
  allow = true; dom.button(view.element, 'Clear eligible local records').fire('click'); await settle();
  assert.equal(confirmations, 2);
  assert.deepEqual(operations.find(row => row.operation === 'remove-local'), { operation: 'remove-local',
    conversationId, records: [{ id, revision }], confirmLocalRemoval: true });
  view.clear();
});
test('Calls widget locks unresolved ledger actions and displays only a verified Twilio SID', async () => {
  const dom = domFixture();
  const { createCallsWidget } = dom.load('callsWidget.js', ['createCallsWidget']);
  const render = async call => {
    const view = createCallsWidget({ document: dom.document, window: dom.globals.window,
      surface: 'page', endpoint: '/fixture-calls', conversation: () => ({ id: identity.sessionId }),
      fetch: async (_url, init) => {
        const input = JSON.parse(init.body);
        return { ok: true, json: async () => input.operation === 'readiness'
          ? { source: 'frost-calls', ready: true, checks: [], capabilities: {} }
          : { source: 'frost-calls', calls: [call] } };
      } });
    view.start(); await settle();
    return view;
  };
  const unknownId = randomUUID();
  const unknown = await render({ id: unknownId, revision: 'a'.repeat(64), request, createdAt: Date.now(),
    phase: 'prepared', state: 'unknown', callId: null, terminal: false, report: null, durationSeconds: null,
    ledger: { actionId: unknownId, idempotencyKey: 'b'.repeat(64), state: 'unknown',
      externalRef: null, manualResolution: null }, error: 'This call action may already have been attempted. Do not retry it.' });
  assert.match(unknown.element.textContent, /Ledger state · unknown/);
  assert.equal(dom.button(unknown.element, 'Start call'), null);
  assert.equal(dom.button(unknown.element, 'Prepare follow-up call'), null);
  assert.equal(dom.button(unknown.element, 'Clear eligible local records').disabled, true);
  assert.doesNotMatch(unknown.element.textContent, /Twilio Call SID/);
  unknown.clear();

  const id = randomUUID(), nativeCallId = randomUUID(), callSid = `CA${'c'.repeat(32)}`;
  const confirmed = await render({ id, revision: 'c'.repeat(64), request, createdAt: Date.now(),
    phase: 'started', state: 'completed', callId: nativeCallId, terminal: true,
    startedAt: Date.now() - 3000, endedAt: Date.now(), report: null, durationSeconds: 3,
    ledger: { actionId: id, idempotencyKey: 'd'.repeat(64), state: 'succeeded',
      externalRef: callSid, manualResolution: null } });
  assert.match(confirmed.element.textContent, new RegExp(`Twilio Call SID · ${callSid}`));
  assert.match(confirmed.element.textContent, /Ledger action ID/);
  assert.match(confirmed.element.textContent, /Ledger idempotency key/);
  assert.doesNotMatch(confirmed.element.textContent, new RegExp(nativeCallId));
  confirmed.clear();
});
test('shared Calls page browses paginated administrator history without inheriting historical live-call authority', async () => {
  const dom = domFixture(), f = engineFixture(), operations = [];
  for (let i = 0; i < 12; i++) {
    const brief = await f.engine.prepare({ ...request, destinationName: i === 0 ? 'Filter target' : `Fixture ${i}` }, identity);
    Object.assign(f.rows.get(brief.id), { phase: 'started', callId: f.callId,
      terminalCall: { callId: f.callId, state: 'completed', startedAt: Date.now() - 3000, endedAt: Date.now() } });
  }
  f.setState('completed');
  const { createCallsWidget } = dom.load('callsWidget.js', ['createCallsWidget']);
  const view = createCallsWidget({ document: dom.document, window: dom.globals.window,
    surface: 'page', historyEndpoint: '/fixture-history', conversation: () => ({ id: '' }),
    confirm: () => true,
    fetch: async (url, init) => {
      const input = JSON.parse(init.body); operations.push({ url, input });
      if (url !== '/fixture-history') return { ok: true, json: async () => ({ source: 'frost-calls', ready: true, checks: [], capabilities: {} }) };
      assert.equal(Object.hasOwn(input, 'conversationId'), false);
      const { operation, ...query } = input;
      const result = operation === 'list' ? await f.engine.retainedHistory(query)
        : operation === 'detail' ? await f.engine.retainedDetail(input.id) : await f.engine.removeHistory(input.records);
      return { ok: true, json: async () => result };
    } });
  view.start(); await settle();
  const scope = view.element.querySelector('[aria-label="Call history scope"]');
  scope.value = 'deployment'; scope.fire('change'); await settle();
  assert.match(view.element.textContent, /12 matching retained records/);
  assert.match(view.element.textContent, /Provider-wide Twilio logs are unavailable/);
  assert.equal(dom.button(view.element, 'Start call'), null);
  assert.equal(dom.button(view.element, 'End call'), null);
  assert.equal(dom.button(view.element, 'Prepare follow-up call'), null);
  view.element.querySelector('[aria-label="Retained calls per page"]').value = '10';
  dom.button(view.element, 'Apply retained history filters').fire('click'); await settle();
  assert.match(view.element.textContent, /10 returned on this page/);
  dom.button(view.element, 'Next retained calls page').fire('click'); await settle();
  assert.match(view.element.textContent, /2 returned on this page/);
  dom.button(view.element, 'Previous retained calls page').fire('click'); await settle();
  assert.match(view.element.textContent, /10 returned on this page/);
  view.element.querySelector('[aria-label="Search calls and reports"]').value = 'Filter target';
  dom.button(view.element, 'Apply retained history filters').fire('click'); await settle();
  assert.match(view.element.textContent, /1 matching retained records/);
  const transcript = view.element.querySelector('.frost-calls-transcript');
  transcript.open = true; transcript.fire('toggle'); await settle();
  assert.ok(operations.some(row => row.url === '/fixture-history' && row.input.operation === 'detail'));
  dom.button(view.element, 'Remove local record').fire('click'); await settle();
  assert.ok(operations.some(row => row.url === '/fixture-history' && row.input.operation === 'remove-local'
    && row.input.confirmLocalRemoval === true));
  assert.equal(operations.some(row => ['start', 'end', 'steer', 'reconcile'].includes(row.input.operation)), false);
  view.clear(); assert.equal(dom.timers.size, 0);
});
test('administrator explicitly checks exact Twilio evidence without starting a call', async () => {
  const dom = domFixture(), f = engineFixture(), operations = [], sid = `CA${'a'.repeat(32)}`;
  const brief = await f.engine.prepare(request, identity);
  Object.assign(f.rows.get(brief.id), { phase: 'started', callId: f.callId,
    terminalCall: { callId: f.callId, state: 'completed', startedAt: Date.now() - 3000, endedAt: Date.now() } });
  let failure = false;
  const { createCallsWidget } = dom.load('callsWidget.js', ['createCallsWidget']);
  const view = createCallsWidget({ document: dom.document, window: dom.globals.window,
    surface: 'page', historyEndpoint: '/fixture-history', conversation: () => ({ id: '' }),
    fetch: async (url, init) => {
      const input = JSON.parse(init.body); operations.push(input.operation);
      if (url !== '/fixture-history') return { ok: true, json: async () => ({ source: 'frost-calls', ready: true, checks: [] }) };
      if (input.operation === 'provider-evidence') return failure
        ? { ok: false, status: 502, json: async () => ({ message: 'unavailable' }) }
        : { ok: true, json: async () => ({ source: 'frost-calls-provider-evidence', id: brief.id, sid, status: 'completed', durationSeconds: 12 }) };
      const page = await f.engine.retainedHistory({});
      page.calls[0].ledger = { actionId: brief.id, idempotencyKey: 'b'.repeat(64), state: 'succeeded', externalRef: sid, manualResolution: null };
      return { ok: true, json: async () => page };
    } });
  view.start(); await settle();
  const scope = view.element.querySelector('[aria-label="Call history scope"]');
  scope.value = 'deployment'; scope.fire('change'); await settle();
  assert.equal(operations.includes('provider-evidence'), false);
  dom.button(view.element, 'Check Twilio evidence').fire('click'); await settle();
  assert.match(view.element.textContent, new RegExp(`Twilio REST · ${sid} · completed · 12s`));
  assert.match(view.element.textContent, /does not establish conversation or booking success/);
  failure = true; dom.button(view.element, 'Check Twilio evidence').fire('click'); await settle();
  assert.match(view.element.textContent, /Twilio evidence could not be verified/);
  assert.doesNotMatch(view.element.textContent, /Twilio REST ·/);
  assert.equal(operations.some(op => ['start', 'end', 'steer', 'reconcile'].includes(op)), false);
  view.clear();
});
test('Messaging split view makes history reads explicit, escapes source text and stages only', async () => {
  const dom = domFixture(), operations = [], proposals = [], todos = [], id = randomUUID();
  const view = dom.messaging.createMessagingView({ document: dom.document, window: dom.globals.window,
    endpoint: '/fixture-messaging', conversation: () => ({ id }), propose: text => proposals.push(text),
    onCreateTodo: async item => todos.push(item),
    fetch: async (url, init) => {
      assert.equal(url, '/fixture-messaging'); const input = JSON.parse(init.body); operations.push(input);
      let data = dashboard();
      if (input.operation === 'signal-history') data = { source: 'signal-ingested-personal-transcripts',
        coverage: { scope: 'Synthetic granted transcripts only.', after: new Date(Date.now() - 86400000).toISOString(),
          before: new Date().toISOString(), sourceCount: 1, scannedItems: 1, scanLimited: true, resultLimited: false, textTruncated: false },
        messages: [{ source: 1, direction: 'received', timestamp: new Date().toISOString(), text: '<img src=x onerror=alert(1)>', truncated: false }] };
      if (input.operation === 'draft') data = { status: 'draft-only', draftId: randomUUID(), channel: input.channel,
        recipientLabel: input.recipient, message: input.message, expiresAt: new Date(Date.now() + 120000).toISOString(),
        notice: 'Draft only; it has not been sent.' };
      return { ok: true, json: async () => data };
    } });
  view.start(); await settle();
  assert.deepEqual(operations.map(row => row.operation), ['dashboard']);
  assert.match(view.element.textContent, /WhatsApp/); assert.match(view.element.textContent, /Signal/);
  dom.button(view.element, 'Load last 24 hours of Signal transcripts').fire('click'); await settle();
  assert.match(view.element.textContent, /Scan limit reached/);
  assert.match(view.element.textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(view.element.querySelectorAll('img').length, 0);
  dom.button(view.element, 'Draft To Do from this message').fire('click'); await settle();
  assert.equal(todos.length, 1);
  assert.equal(todos[0].draftOnly, true);
  const signal = view.element.querySelectorAll('.communication-channel')[1];
  signal.querySelector('input').value = '+15555550123'; signal.querySelector('textarea').value = 'Synthetic draft only';
  signal.querySelector('form').fire('submit'); await settle();
  assert.deepEqual(operations.map(row => row.operation), ['dashboard', 'signal-history', 'draft']);
  dom.button(view.element, 'Send exact draft in Frost').fire('click');
  assert.equal(proposals.length, 1); assert.match(proposals[0], /exact persisted messaging draft/);
  assert.doesNotMatch(proposals[0], /approval receipt|allow-once/i);
  assert.equal(operations.some(row => row.operation === 'send'), false);
  view.clear();
  assert.doesNotMatch(view.element.textContent, /Synthetic draft only|<img src=/);
  assert.equal(dom.timers.size, 0);
});
test('Messaging conversation changes reject late history/draft projections from the previous authority binding', async () => {
  const dom = domFixture();
  let id = randomUUID(), resolveOld, requests = 0;
  const view = dom.messaging.createMessagingView({ document: dom.document, window: dom.globals.window,
    conversation: () => ({ id }),
    fetch: async () => {
      requests++;
      if (requests === 1) return new Promise(resolve => { resolveOld = resolve; });
      return { ok: true, json: async () => ({ ...dashboard(), notice: 'Current conversation only' }) };
    } });
  view.start(); await settle();
  assert.equal(typeof resolveOld, 'function');
  id = randomUUID(); view.conversationChanged(); await settle();
  assert.match(view.element.textContent, /Current conversation only/);
  resolveOld({ ok: true, json: async () => ({ ...dashboard(), drafts: [{ channel: 'signal', draftId: randomUUID(),
    recipientLabel: '+15555550123', message: 'Previous authority private draft', expiresAt: new Date(Date.now() + 120000).toISOString() }],
  notice: 'Retired conversation' }) });
  await settle();
  assert.doesNotMatch(view.element.textContent, /Previous authority private draft|Retired conversation/);
  assert.match(view.element.textContent, /Current conversation only/);
  view.clear(); assert.equal(dom.timers.size, 0);
});
const settingsFixture = (overrides = {}) => ({ revision: 'fixture-revision', configured: true,
  signalRead: true, whatsappRead: false, signalSend: true, whatsappSend: false, personalChats: false,
  callerCount: 1, signalSourceCount: 1, signalRecipientCount: 1, draftCount: 0, attemptCount: 0, ...overrides });
test('Messaging loads genuine configuration without a conversation and rebinds when an active page gains one', async () => {
  const dom = domFixture(), requests = [];
  let id = '';
  const view = dom.messaging.createMessagingView({ document: dom.document, window: dom.globals.window,
    conversation: () => ({ id }), fetch: async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => url.endsWith('/get')
        ? { source: 'communications-settings', ...settingsFixture({ whatsappRead: true }) } : dashboard() };
    } });
  view.start(); await settle();
  assert.deepEqual(requests, [{ url: '/api/admin/communication/messaging/get', body: {} }]);
  assert.match(view.element.textContent, /Read enabled/);
  assert.match(view.element.textContent, /Conversation authorization not yet checked/);
  assert.equal(view.element.querySelectorAll('form').every(form => form.hidden), true);
  id = randomUUID(); view.start(); await settle();
  assert.equal(requests[1].body.operation, 'dashboard');
  assert.equal(requests[1].body.conversationId, id);
  assert.match(view.element.textContent, /Exact drafts authorized/);
  view.clear();
});
test('Messaging does not mistake failed configuration reads for disabled grants', async () => {
  const dom = domFixture();
  const view = dom.messaging.createMessagingView({ document: dom.document, window: dom.globals.window,
    fetch: async () => ({ ok: false, json: async () => ({ message: 'Administrator access required' }) }) });
  view.start(); await settle();
  assert.match(view.element.textContent, /Administrator access required/);
  assert.match(view.element.textContent, /configuration unavailable/);
  assert.doesNotMatch(view.element.textContent, /Read disabled|Send disabled/);
  assert.equal(view.element.querySelectorAll('form').every(form => form.hidden), true);
  view.clear();
});
test('messaging Admin adapter projects no credentials and admits only explicit, revision-bound native grant updates', async () => {
  const requests = [];
  let native = settingsFixture();
  const router = createCommunicationMessagingAdminRouter({ enabled: () => true,
    connect: async () => ({ methods: ['snfx.communications.get', 'snfx.communications.update'],
      async request(method, input) { requests.push({ method, input }); return native; }, async stop() {} }) });
  const initial = await routeRequest(router, {}, '/get');
  assert.equal(initial.status, 200); assert.equal(initial.body.source, 'communications-settings');
  assert.equal((await routeRequest(router, { token: 'not-accepted' }, '/get')).status, 400);
  assert.equal((await routeRequest(router, { expectedRevision: native.revision, grant: null }, '/update')).status, 400);
  assert.equal(requests.length, 1);
  const revoke = { expectedRevision: native.revision, grant: null, confirmation: 'REVOKE PRIVATE MESSAGING GRANT' };
  assert.equal((await routeRequest(router, revoke, '/update')).status, 502, 'A success-shaped unchanged native receipt cannot verify revocation');
  native = settingsFixture({ revision: 'revoked', configured: false, signalRead: false, signalSend: false,
    callerCount: 0, signalSourceCount: 0, signalRecipientCount: 0 });
  assert.equal((await routeRequest(router, revoke, '/update')).status, 200);
  assert.deepEqual(requests.at(-1), { method: 'snfx.communications.update', input: { expectedRevision: revoke.expectedRevision, grant: null } });
  assert.throws(() => projectMessagingSettings({ ...native, token: 'fixture-secret' }), /could not be verified/);
  assert.throws(() => projectMessagingSettings({ ...native, callerCount: 33 }), /could not be verified/);
  const grant = { agentId: identity.agentId, callers: [{ sessionKey: identity.sessionKey, sessionId: identity.sessionId,
    lifecycleRevision: 'current' }], signalSources: [], signalRead: false, signalSend: false,
  whatsappRead: true, whatsappSend: false, signalRecipients: [] };
  native = settingsFixture({ revision: 'replacement', whatsappRead: true, signalRead: false, signalSend: false,
    signalSourceCount: 0, signalRecipientCount: 0 });
  assert.equal((await routeRequest(router, { expectedRevision: 'revoked', grant,
    confirmation: 'REPLACE PRIVATE MESSAGING GRANT' }, '/update')).status, 200);
  assert.deepEqual(requests.at(-1).input.grant, grant);
  const personalGrant = { ...grant, personalChats: true };
  assert.equal((await routeRequest(router, { expectedRevision: 'replacement', grant: personalGrant,
    confirmation: 'REPLACE PRIVATE MESSAGING GRANT' }, '/update')).status, 502,
  'An older native plugin cannot silently drop personal-chat consent');
  native = { ...native, revision: 'personal-chats', personalChats: true };
  assert.equal((await routeRequest(router, { expectedRevision: 'replacement', grant: personalGrant,
    confirmation: 'REPLACE PRIVATE MESSAGING GRANT' }, '/update')).status, 200);
  assert.equal(requests.at(-1).input.grant.personalChats, true);
  const count = requests.length;
  assert.notEqual((await routeRequest(router, { expectedRevision: 'replacement', grant: { ...grant, accountPassword: 'never-forward' },
    confirmation: 'REPLACE PRIVATE MESSAGING GRANT' }, '/update')).status, 200);
  assert.equal(requests.length, count, 'Malformed grants and unknown credential fields never reach the native gateway');
});
function providerAdminFixture() {
  const dom = fixtureDom();
  const source = ['frost/widgetIcons.js', 'communication/adminUi.js', 'communication/providersAdmin.js']
    .map(file => fs.readFileSync(path.join(root, 'public', 'js', file), 'utf8'))
    .join('\n').replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  dom.mount = new Function(...Object.keys(dom.globals), source
    + '\nreturn mountCommunicationProvidersAdmin;')(...Object.values(dom.globals));
  return dom;
}
test('grouped provider Admin reads native setup only, masks/preserves credentials, and confirms exact grant replacement', async () => {
  const dom = providerAdminFixture(), requests = [], host = dom.document.createElement('div');
  let allow = false, failUpdate = false;
  const controller = await dom.mount(host, { window: dom.globals.window,
    callsEndpoint: '/fixture-calls', messagingEndpoint: '/fixture-settings', headers: async () => ({ 'X-CSRF-Token': 'fixture-csrf' }),
    confirm: () => allow,
    fetch: async (url, init) => {
      const input = JSON.parse(init.body); requests.push({ url, input });
      assert.equal(init.headers['X-CSRF-Token'], 'fixture-csrf');
      if (failUpdate && url.endsWith('/update')) return { ok: false, json: async () => ({ message: 'Native fixture grant changed' }) };
      return { ok: true, json: async () => url === '/fixture-calls'
        ? { source: 'frost-calls', ready: false, outboundNumber: '***0123',
          checks: [{ ok: false, message: 'Fixture signature checks require setup <img src=x>' }], note: 'No synthetic provider verification.' }
        : url.endsWith('/get') ? projectMessagingSettings(settingsFixture())
          : projectMessagingSettings(settingsFixture({ revision: 'saved', signalRead: false, signalSend: false,
            whatsappRead: true, personalChats: true, signalSourceCount: 0, signalRecipientCount: 0 })) };
    } });
  assert.deepEqual(requests.map(row => row.url), ['/fixture-calls', '/fixture-settings/get']);
  assert.equal(host.querySelectorAll('input').filter(item => item.type === 'password').length, 0);
  assert.equal(host.querySelectorAll('img').length, 0);
  assert.match(host.textContent, /existing outbound number: \*\*\*0123/i);
  assert.match(host.textContent, /cannot change native calling configuration/);
  assert.match(host.textContent, /Personal Microsoft accounts do not provide/);
  const input = label => host.querySelectorAll('input,textarea').find(item => item.getAttribute('aria-label') === label);
  input('Native agent ID').value = identity.agentId;
  const bindings = [{ sessionKey: identity.sessionKey, sessionId: identity.sessionId, lifecycleRevision: 'current' }];
  input('Personal caller bindings (JSON)').value = JSON.stringify(bindings);
  input('WhatsApp reads').checked = true;
  input('Messaging access across personal Frost chats').checked = true;
  dom.button(host, 'Replace grant').fire('click'); await settle();
  assert.equal(requests.length, 2, 'Cancelled confirmation never writes');
  allow = true; dom.button(host, 'Replace grant').fire('click'); await settle();
  assert.deepEqual(requests.at(-1), { url: '/fixture-settings/update', input: {
    expectedRevision: 'fixture-revision', confirmation: 'REPLACE PRIVATE MESSAGING GRANT',
    grant: { agentId: identity.agentId, callers: bindings, signalSources: [], signalRecipients: [],
      signalRead: false, whatsappRead: true, signalSend: false, whatsappSend: false, personalChats: true } } });
  assert.match(host.textContent, /No message sent/);
  failUpdate = true; dom.button(host, 'Revoke grant').fire('click'); await settle();
  assert.match(host.textContent, /Native fixture grant changed/);
  assert.equal(dom.button(host, 'Replace grant').disabled, true);
  const count = requests.length; await settle(); assert.equal(requests.length, count, 'Uncertain writes must not retry automatically');
  controller.stop(); assert.equal(dom.timers.size, 0);
  assert.equal(dom.button(host, 'Revoke grant').disabled, true);
});
test('provider Admin shows native setup failures and discards late grants across an explicit revoke', async () => {
  const dom = providerAdminFixture(), host = dom.document.createElement('div');
  let reads = 0, resolveOld, rejectWrites = true, writes = 0;
  const controller = await dom.mount(host, { window: dom.globals.window, fetch: async (url) => {
    if (url === '/api/frost/calls') return { ok: false, json: async () => ({ message: 'Native fixture plugin unavailable' }) };
    if (url.endsWith('/get')) {
      if (++reads > 1) return new Promise(resolve => { resolveOld = resolve; });
      return { ok: true, json: async () => projectMessagingSettings(settingsFixture()) };
    }
    writes++;
    return { ok: !rejectWrites, json: async () => rejectWrites ? { message: 'Native authority was retired' }
      : projectMessagingSettings(settingsFixture({ revision: 'revoked', configured: false, signalRead: false, signalSend: false,
        callerCount: 0, signalSourceCount: 0, signalRecipientCount: 0 })) };
  } });
  assert.match(host.textContent, /Native fixture plugin unavailable/);
  const pending = controller.refresh(); await settle();
  rejectWrites = false; dom.button(host, 'Revoke grant').fire('click'); await settle();
  assert.equal(writes, 1);
  resolveOld({ ok: true, json: async () => projectMessagingSettings(settingsFixture({ callerCount: 31 })) });
  await pending;
  assert.match(host.textContent, /Permissions saved/);
  assert.doesNotMatch(host.textContent, /31/);
  assert.equal(dom.button(host, 'Revoke grant').disabled, true);
  controller.stop(); assert.equal(dom.timers.size, 0);
});
