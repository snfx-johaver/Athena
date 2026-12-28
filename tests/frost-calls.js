'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { argsHash, effectKey } = require('../integrations/openclaw/snfx-calls/effect-key.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { validateRequest, toBrief, allowDestination } = require('../integrations/openclaw/snfx-calls/request.cjs');
const { createCallEngine, deliveredMessages, projectReport } = require('../integrations/openclaw/snfx-calls/engine.cjs');
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
const { createFrostCallsRouter, projectCallReceipt } = require('../lib/frostCalls');
const { reconcileTwilioCall, readTwilioCallEvidence } = require('../integrations/openclaw/snfx-calls/twilioReconciliation.cjs');

const identity = { agentId: 'main', sessionKey: 'agent:main:fixture', sessionId: randomUUID(),
  lifecycleRevision: 'fixture-generation',
  runId: randomUUID(), toolCallId: 'fixture-call' };
const request = { objective: 'Ask about appointment availability', destinationName: 'Fixture garage',
  telephoneNumber: '+15550001234', category: 'availability',
  openingMessage: 'Hello, I am Frost, an AI assistant. May I ask about appointments?' };
test('exact outbound Twilio evidence is bounded, redacted and requires the expected account, direction and SID', async () => {
  const accountSid = `AC${'a'.repeat(32)}`, sid = `CA${'b'.repeat(32)}`;
  const voiceConfig = () => ({ twilio: { accountSid, authToken: 'fixture-secret' } });
  let record = { sid, account_sid: accountSid, direction: 'outbound-api', status: 'completed', duration: '32',
    from: 'private', to: 'private', secret: 'private' }, reads = 0;
  const fetchImpl = async (url, options) => {
    reads++;
    assert.equal(url, `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Calls/${sid}.json`);
    assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'error');
    return new Response(JSON.stringify(record));
  };
  assert.deepEqual(await readTwilioCallEvidence({ sid, voiceConfig, fetchImpl, env: {} }),
    { sid, status: 'completed', durationSeconds: 32 });
  for (const change of [{ sid: `CA${'c'.repeat(32)}` }, { account_sid: `AC${'c'.repeat(32)}` },
    { direction: 'inbound' }, { status: 'bogus' }, { duration: '-1' }, { duration: undefined }]) {
    const saved = record; record = { ...record, ...change };
    await assert.rejects(readTwilioCallEvidence({ sid, voiceConfig, fetchImpl, env: {} }), /call-provider-evidence-unavailable/);
    record = saved;
  }
  record.duration = null;
  assert.equal((await readTwilioCallEvidence({ sid, voiceConfig, fetchImpl, env: {} })).durationSeconds, null);
  const before = reads;
  await assert.rejects(readTwilioCallEvidence({ sid, voiceConfig: () => ({}), fetchImpl, env: {} }), /call-provider-evidence-unavailable/);
  assert.equal(reads, before);
  await assert.rejects(readTwilioCallEvidence({ sid, voiceConfig, env: {}, fetchImpl: async () => new Response('x'.repeat(65537)) }),
    /call-provider-evidence-unavailable/);
  await assert.rejects(readTwilioCallEvidence({ sid, voiceConfig, env: {}, fetchImpl: async () => new Response('', { status: 401 }) }),
    /call-provider-evidence-unavailable/);
});
function fixture(options = {}) {
  const rows = new Map(); let version = 0; let initiations = 0; let summaries = 0; let states = [];
  const callIdentity = options.identity || identity;
  let requesterSessionKey = options.requesterSessionKey || callIdentity.sessionKey;
  let activeCalls = []; let callState = 'active'; let statusOverrides = {};
  const callId = randomUUID();
  const effectRows = new Map();
  const effects = {
    async get(key) { return structuredClone(effectRows.get(key) || null); },
    async reconcile(key) {
      const row = effectRows.get(key);
      const evidence = await reconcileCall(row);
      if (!evidence?.confirmed) return null;
      row.state = evidence.state;
      row.external_ref = evidence.externalRef;
      return structuredClone(row);
    },
    async settle(key, state, options = {}) {
      const row = effectRows.get(key);
      if (!row) throw new Error('Missing synthetic approval ledger row');
      row.state = state;
      if (options.externalRef) row.external_ref = options.externalRef;
      if (options.auditOutcome) row.audit_outcome = options.auditOutcome;
      if (options.lastError) row.last_error = options.lastError;
      return structuredClone(row);
    },
  };
  const store = {
    async registerIfAbsent(key, value, options) {
      if (rows.has(key)) return false;
      rows.set(key, { value: structuredClone(value), version: ++version, ttlMs: options?.ttlMs }); return true;
    },
    async observe(key) { return { value: structuredClone(rows.get(key)?.value), comparison: String(rows.get(key)?.version || 0) }; },
    async compareAndApply(key, comparison, intent) {
      if (String(rows.get(key)?.version || 0) !== comparison) return { status: 'conflict' };
      rows.set(key, { value: structuredClone(intent.value), version: ++version, ttlMs: intent.ttlMs }); return { status: 'applied' };
    },
    async entries() { return [...rows].map(([key, row]) => ({ key, value: structuredClone(row.value) })); },
    async lookup(key) { return structuredClone(rows.get(key)?.value); },
    async deleteIfEqual(key, value) {
      assert.equal(typeof value, 'string', 'the upstream store permits only JSON scalars here');
      if (rows.get(key)?.value !== value) return false;
      rows.delete(key); return true;
    },
  };
  const report = `Voice call ${callId}\nOutcome: needs follow-up. No appointment agreed.\nDuration: 4 seconds\nEnd reason: completed\n\nTranscript:\nAssistant: Hello.\nCallee: Nothing available.`;
  async function rpc(method, params) {
    states.push(method);
    if (method === 'voicecall.status') return params.callId
      ? { found: true, call: { callId, state: callState, startedAt: Date.now() - 4000,
        ...(callState === 'completed' ? { endedAt: Date.now() } : {}), ...statusOverrides } } : { found: true, calls: activeCalls };
    if (method === 'voicecall.initiate') {
      initiations++;
      assert.equal(params.mode, 'conversation');
      assert.equal(params.requesterSessionKey, requesterSessionKey);
      assert.equal(params.sessionKey, `agent:${options.callOwner || callIdentity.agentId}:voice:athena:${params.sessionKey.split(':').at(-1)}`);
      assert.equal(params.brief.task, request.objective);
      if (options.lostReceipt) throw new Error('connection lost after dial admission');
      return { initiated: true, callId };
    }
    if (method === 'voicecall.end') {
      if (options.endFailure) return { success: false };
      callState = 'completed'; return { success: true };
    }
    if (method === 'voicecall.steer') return { success: true };
    if (method === 'chat.history') {
      assert.deepEqual(Object.keys(params).sort(), ['agentId', 'limit', 'maxBytes', 'offset', 'sessionKey', 'toolResultMaxChars']);
      return { sessionKey: callIdentity.sessionKey,
        sessionId: options.wrongHistoryIdentity ? 'retired-session' : callIdentity.sessionId, hasMore: false,
        messages: options.noReport ? [] : [
          { role: 'user', content: report },
          { role: 'assistant', provider: 'different-provider', model: 'voice-call', content: report },
          { role: 'assistant', provider: 'openclaw', model: 'voice-call', content: report },
        ] };
    }
    throw new Error(`Unexpected RPC ${method}`);
  }
  const config = { allowedNumbers: [request.telephoneNumber], maxCallsPerHour: 2, retentionDays: 7 };
  const reconcileCall = async row => options.reconcileEvidence === false ? null
    : options.reconcileEvidence || (row.callId ? { confirmed: true, externalRef: row.callId, state: 'succeeded' } : null);
  const build = () => createCallEngine({ store, effects, reconcileCall, config, rpc, readiness: async () => ({ ready: !options.notReady }),
    historyAgentId: options.callOwner, assertCallCurrent: options.assertCallCurrent,
    summarize: async () => { summaries++; return { outcome: 'unavailable', summary: 'No appointments were offered.' }; },
    consulting: () => !!options.consulting });
  async function approval(id, who = callIdentity, save = effect => effectRows.set(effect.key, effect.row)) {
    const row = await store.lookup(id);
    const effectArgs = { to: row.request.telephoneNumber, mode: 'conversation',
      message: row.request.openingMessage, brief: toBrief(row.request) };
    const key = effectKey({ taskId: id, step: 'voicecall.initiate', args: effectArgs });
    const effect = { key, row: { action_id: id, idempotency_key: key, tool: 'twilio.call',
      args_hash: argsHash(effectArgs), task_id: who.runId, tool_call_id: who.toolCallId,
      state: 'attempting', attempt_count: 1, external_ref: null, manual_resolution: null,
      worker_agent_id: who.agentId, masked_recipient: '+*******1234', channel: 'voice',
      audit_outcome: 'attempting' } };
    save(effect);
    return { actionId: id, idempotencyKey: key, argsHash: effect.row.args_hash, tool: 'twilio.call',
      taskId: who.runId, toolCallId: who.toolCallId, state: 'attempting' };
  }
  async function start(id, revision, who = callIdentity, engine = build(), save) {
    return engine.start(id, revision, who, await approval(id, who, save));
  }
  function resolveEffect(id) {
    const effect = [...effectRows.values()].find(row => row.action_id === id);
    effect.state = 'failed';
    effect.manual_resolution = 'failed';
  }
  return { engine: build(), build, store, rows, callId, config, engineRpc: rpc, initiations: () => initiations, summaries: () => summaries,
    effects, effectRows, approval, start, resolveEffect,
    setRequesterSessionKey(value) { requesterSessionKey = value; },
    setState(value) { callState = value; }, setActive(value) { activeCalls = value; },
    setStatusOverrides(value) { statusOverrides = value; }, states: () => states };
}
test('typed briefs reject consequential omissions, invalid dates, unsafe numbers and oversized upstream input', () => {
  const valid = validateRequest(request);
  assert.equal(toBrief(valid).task, request.objective);
  assert.throws(() => validateRequest({ ...request, telephoneNumber: '+310' }), /international/);
  assert.throws(() => validateRequest({ ...request, category: 'reservation' }), /Reservations need/);
  assert.throws(() => validateRequest({ ...request, preferredDate: '2026-02-30' }), /real local date/);
  assert.throws(() => validateRequest({ ...request, preferredTime: '19:00',
    acceptableTimeRange: { earliest: '20:00', latest: '21:00' } }), /time range/);
  assert.throws(() => validateRequest({ ...request, representedPerson: 'Fixture Owner',
    openingMessage: "I am Fixture Owner, not Frost." }), /impersonate/);
  assert.throws(() => validateRequest({ ...request, openingMessage: 'I am the owner.' }), /identify Frost/);
  assert.throws(() => validateRequest({ ...request, specialRequests: Array(12).fill('x'.repeat(250)),
    dietaryRequirements: Array(12).fill('x'.repeat(250)) }), /Shorten/);
  assert.throws(() => allowDestination(request.telephoneNumber, { allowedNumbers: [] }), /allowlist/);
  assert.throws(() => allowDestination(request.telephoneNumber, { allowedPrefixes: ['+1'], blockedPrefixes: ['+1555'] }), /blocked/);
  assert.doesNotThrow(() => allowDestination(request.telephoneNumber, { allowedNumbers: [request.telephoneNumber] }));
});
test('calls refuse dispatch without an owner receipt and consume a bound receipt exactly once', async () => {
  const refused = fixture();
  const unapproved = await refused.engine.prepare(request, identity);
  await assert.rejects(refused.engine.start(unapproved.id, unapproved.revision, identity),
    { code: 'call-owner-approval-required' });
  assert.equal(refused.initiations(), 0);

  const f = fixture();
  const brief = await f.engine.prepare(request, identity);
  const claim = await f.approval(brief.id);
  const results = await Promise.allSettled([f.engine.start(brief.id, brief.revision, identity, claim),
    f.engine.start(brief.id, brief.revision, identity, claim)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(f.initiations(), 1);
  const replay = await f.engine.start(brief.id, brief.revision, identity);
  assert.equal(replay.callId, f.callId); assert.equal(f.initiations(), 1);
  assert.equal(await f.store.lookup('dial-lock'), brief.id,
    'A call remains admission-locked until its outcome is authoritatively resolved');
  const effect = [...f.effectRows.values()][0];
  assert.deepEqual({ worker_agent_id: effect.worker_agent_id, masked_recipient: effect.masked_recipient,
    channel: effect.channel, audit_outcome: effect.audit_outcome },
  { worker_agent_id: 'main', masked_recipient: '+*******1234', channel: 'voice', audit_outcome: 'started' });
});
test('a later explicit call releases only a matching owner-resolved native lock', async () => {
  const f = fixture();
  const rows = new Map();
  let dispatches = 0;
  const effects = {
    async begin(input) {
      if (!rows.has(input.idempotencyKey)) rows.set(input.idempotencyKey, { action_id: input.actionId,
        idempotency_key: input.idempotencyKey, tool: input.tool, state: 'intended',
        external_ref: null, manual_resolution: null });
    },
    async attempting(key) {
      const effect = rows.get(key);
      if (effect.state !== 'intended') throw new Error('Already attempted');
      effect.state = 'attempting';
    },
    async settle(key, state) { rows.get(key).state = state; },
    async get(key) { return rows.get(key) || null; },
  };
  const engine = createCallEngine({ store: f.store, effects, config: f.config, readiness: async () => ({ ready: true }),
    rpc: async (method, params) => {
      if (method === 'voicecall.initiate' && ++dispatches === 1) throw new Error('lost receipt');
      return f.engineRpc(method, params);
    } });
  const first = await engine.prepare(request, identity);
  await assert.rejects(engine.start(first.id, first.revision, identity,
    await f.approval(first.id, identity, effect => rows.set(effect.key, effect.row))), /lost receipt/);
  const original = [...rows.values()].find(row => row.action_id === first.id);
  assert.equal(original.state, 'unknown');
  original.state = 'failed';
  const second = await engine.prepare(request, identity);
  await assert.rejects(engine.start(second.id, second.revision, identity,
    await f.approval(second.id, identity, effect => rows.set(effect.key, effect.row))), /reserved or unresolved/);
  assert.equal(await f.store.lookup('dial-lock'), first.id, 'A terminal state without a manual receipt cannot release the lock');
  original.manual_resolution = 'failed';
  assert.equal(dispatches, 1, 'Recording the decision must not dispatch');
  const third = await engine.prepare(request, identity);
  await engine.start(third.id, third.revision, identity,
    await f.approval(third.id, identity, effect => rows.set(effect.key, effect.row)));
  assert.equal(dispatches, 2, 'Only the separately requested call may dispatch');
  assert.equal((await f.store.lookup(first.id)).phase, 'reconciled');
  assert.equal(await f.store.lookup('dial-lock'), third.id);
});
test('a manually resolved call stays inspectable without inventing provider confirmation', async () => {
  const f = fixture();
  const rows = new Map();
  const effects = {
    async begin(input) { rows.set(input.idempotencyKey, { action_id: input.actionId,
      idempotency_key: input.idempotencyKey, tool: input.tool, state: 'intended',
      external_ref: null, manual_resolution: null }); },
    async attempting(key) { rows.get(key).state = 'attempting'; },
    async settle(key, state) { rows.get(key).state = state; },
    async get(key) { return rows.get(key); },
  };
  const engine = createCallEngine({ store: f.store, effects, config: f.config, rpc: f.engineRpc,
    readiness: async () => ({ ready: true }) });
  const first = await engine.prepare(request, identity);
  await engine.start(first.id, first.revision, identity,
    await f.approval(first.id, identity, effect => rows.set(effect.key, effect.row)));
  const original = [...rows.values()].find(row => row.action_id === first.id);
  original.state = 'failed'; original.manual_resolution = 'failed';
  const next = await engine.prepare(request, identity);
  await engine.start(next.id, next.revision, identity,
    await f.approval(next.id, identity, effect => rows.set(effect.key, effect.row)));
  f.setState('completed');
  const detail = await engine.detail(first.id, identity);
  assert.equal(detail.state, 'reconciled');
  assert.match(detail.error, /owner resolved.*not independently confirmed/i);
  assert.equal(f.initiations(), 2);
});
test('unknown call ledger effects block local history removal', async () => {
  const f = fixture(), key = 'f'.repeat(64), callId = randomUUID();
  const effects = { async get(idempotencyKey) {
    assert.equal(idempotencyKey, key);
    return { action_id: brief.id, idempotency_key: key, tool: 'twilio.call',
      state: 'unknown', external_ref: null, manual_resolution: null };
  } };
  const engine = createCallEngine({ store: f.store, effects, config: f.config,
    readiness: async () => ({ ready: true }), rpc: f.engineRpc });
  const brief = await engine.prepare(request, identity);
  Object.assign(f.rows.get(brief.id).value, { phase: 'started', callId, effectIdempotencyKey: key,
    terminalCall: { callId, state: 'completed', startedAt: Date.now() - 1000, endedAt: Date.now() } });
  await assert.rejects(engine.removeLocal([{ id: brief.id, revision: brief.revision }], identity), /unresolved ledger effect/);
  assert.notEqual(f.rows.get(brief.id).value.phase, 'removed');
});
test('readiness, ownership, revision, concurrency and hourly limits fail before outbound effects', async () => {
  const f = fixture({ notReady: true });
  const brief = await f.engine.prepare(request, identity);
  await assert.rejects(f.engine.start(brief.id, brief.revision, { ...identity, sessionId: 'other' }), /not found/);
  await assert.rejects(f.engine.start(brief.id, 'bad-revision', identity), /brief changed/);
  await assert.rejects(f.engine.start(brief.id, brief.revision, identity), /not ready/);
  assert.equal(f.initiations(), 0);
  const ready = fixture(); const a = await ready.engine.prepare(request, identity);
  ready.setActive([{ callId: randomUUID() }]);
  await assert.rejects(ready.start(a.id, a.revision, identity), /active phone call/);
  ready.setActive([]);
  await ready.start(a.id, a.revision, identity);
  ready.resolveEffect(a.id);
  const b = await ready.engine.prepare(request, identity); await ready.start(b.id, b.revision, identity);
  ready.resolveEffect(b.id);
  const c = await ready.engine.prepare(request, identity);
  await assert.rejects(ready.start(c.id, c.revision, identity), /hourly/);
  assert.equal(ready.initiations(), 2);
});
test('Twilio reconciliation requires and confirms the exact SID', async () => {
  const env = { TWILIO_ACCOUNT_SID: 'AC' + 'a'.repeat(32), TWILIO_AUTH_TOKEN: 'fixture-auth',
    TWILIO_FROM_NUMBER: '+15550001234' };
  const voiceConfig = () => ({ fromNumber: env.TWILIO_FROM_NUMBER,
    twilio: { accountSid: env.TWILIO_ACCOUNT_SID, authToken: { id: 'TWILIO_AUTH_TOKEN' } } });
  const sid = 'CA' + 'b'.repeat(32);
  const exact = await reconcileTwilioCall({
    sid, voiceConfig, env,
    fetchImpl: async () => ({ ok: true, json: async () => ({ sid, status: 'completed' }) }),
  });
  assert.deepEqual(exact, { confirmed: true, externalRef: sid, state: 'succeeded' });
  let requests = 0;
  const missing = await reconcileTwilioCall({
    voiceConfig, env, fetchImpl: async () => { requests++; throw new Error('unexpected provider request'); },
  });
  assert.equal(missing, null);
  assert.equal(requests, 0, 'A missing SID must not fall back to a number/time search');
  const mismatched = await reconcileTwilioCall({
    sid, voiceConfig, env,
    fetchImpl: async url => {
      assert.ok(url.endsWith(`/Calls/${sid}.json`));
      return { ok: true, json: async () => ({ sid: 'CA' + 'c'.repeat(32), status: 'completed' }) };
    },
  });
  assert.equal(mismatched, null, 'A candidate without matching SID readback remains unknown');
  const pending = await reconcileTwilioCall({
    sid, voiceConfig, env,
    fetchImpl: async () => ({ ok: true, json: async () => ({ sid, status: 'in-progress' }) }),
  });
  assert.equal(pending, null);
  const unavailable = await reconcileTwilioCall({
    sid, voiceConfig: () => ({}), env: {}, fetchImpl: async () => ({ ok: false }),
  });
  assert.equal(unavailable, null);
});
test('independent call reconciliation rejects mismatched Gateway evidence', async () => {
  const { createFrostCallReconciler } = require('../lib/frostEffectsHttp');
  const row = { tool: 'twilio.call', action_id: randomUUID(), idempotency_key: 'key' };
  const valid = { actionId: row.action_id, idempotencyKey: row.idempotency_key,
    confirmed: true, state: 'succeeded', externalRef: 'CA' + 'a'.repeat(32) };
  let response = valid, stopped = 0;
  const reconcile = createFrostCallReconciler(async () => ({
    methods: ['snfx.calls.effectEvidence'], request: async () => response, stop: async () => { stopped++; },
  }));
  for (const change of [{ actionId: randomUUID() }, { idempotencyKey: 'other' },
    { externalRef: randomUUID() }, { state: 'attempting' }, { confirmed: false }]) {
    response = { ...valid, ...change };
    assert.equal(await reconcile(row), null);
  }
  response = valid;
  assert.deepEqual(await reconcile(row), valid);
  assert.equal(stopped, 6);
});
test('lost initiation receipt remains unknown across restart and never redials until explicit carrier reconciliation', async () => {
  const f = fixture({ lostReceipt: true });
  const brief = await f.engine.prepare(request, identity);
  await assert.rejects(f.start(brief.id, brief.revision, identity), /connection lost/);
  const restarted = f.build();
  const current = await restarted.start(brief.id, brief.revision, identity);
  assert.equal(current.state, 'unknown'); assert.equal(f.initiations(), 1);
  assert.equal(f.rows.get(brief.id).ttlMs, undefined, 'unresolved ownership must not expire behind the permanent dial lock');
  const another = await restarted.prepare(request, identity);
  await assert.rejects(f.start(another.id, another.revision, identity, restarted), /unresolved/);
  assert.equal(f.initiations(), 1);
  await assert.rejects(restarted.reconcile(brief.id, brief.revision, identity), /unique confirmed Call SID/);
  assert.equal(await f.store.lookup('dial-lock'), brief.id);
  assert.equal(f.initiations(), 1, 'unconfirmed reconciliation never initiates another call');
  const confirmed = fixture({ lostReceipt: true,
    reconcileEvidence: { confirmed: true, externalRef: 'CA' + 'a'.repeat(32), state: 'succeeded' } });
  const confirmedBrief = await confirmed.engine.prepare(request, identity);
  await assert.rejects(confirmed.start(confirmedBrief.id, confirmedBrief.revision, identity), /connection lost/);
  const settled = await confirmed.build().reconcile(confirmedBrief.id, confirmedBrief.revision, identity);
  assert.equal(settled.phase, 'reconciled');
  assert.equal(await confirmed.store.lookup('dial-lock'), undefined);
  assert.equal(confirmed.initiations(), 1, 'a confirmed reconciliation may settle without redial');
});
test('native completion is not booking success; matching stock reports alone supply bounded outcomes', async () => {
  const providerEvidence = { confirmed: true, externalRef: 'CA' + 'a'.repeat(32), state: 'succeeded' };
  const f = fixture({ noReport: true, reconcileEvidence: providerEvidence }); const brief = await f.engine.prepare(request, identity);
  await f.start(brief.id, brief.revision, identity); f.setState('completed');
  const ended = await f.engine.detail(brief.id, identity);
  assert.equal(ended.report, null); assert.equal(ended.fallbackOutcome, 'follow-up-needed'); assert.equal(f.summaries(), 0);
  const g = fixture({ reconcileEvidence: providerEvidence }); const prepared = await g.engine.prepare(request, identity);
  await g.start(prepared.id, prepared.revision, identity); g.setState('completed');
  const report = await g.engine.detail(prepared.id, identity);
  assert.equal(report.report.outcome, 'unavailable');
  assert.deepEqual(report.transcript, ['Assistant: Hello.', 'Callee: Nothing available.']);
  await g.engine.detail(prepared.id, identity); assert.equal(g.summaries(), 1, 'no repeated inference per completed call');
  const h = fixture({ wrongHistoryIdentity: true, reconcileEvidence: providerEvidence }); const other = await h.engine.prepare(request, identity);
  await h.start(other.id, other.revision, identity); h.setState('completed');
  await assert.rejects(h.engine.detail(other.id, identity), /different native session/);
});
test('actual consult state is projected without internal content; failed hang-up stays unconfirmed', async () => {
  const f = fixture({ consulting: true, endFailure: true }); const brief = await f.engine.prepare(request, identity);
  const live = await f.start(brief.id, brief.revision, identity);
  assert.equal(live.state, 'consulting');
  assert.doesNotMatch(JSON.stringify(live), /chain.of.thought|apiKey|authToken/);
  await assert.rejects(f.engine.end(brief.id, identity), /Hang-up was not confirmed/);
  assert.equal((await f.engine.detail(brief.id, identity)).terminal, false);
});
test('report parsing rejects arbitrary provider payloads and never invents a calendar duration', () => {
  assert.throws(() => projectReport({ outcome: 'completed', summary: 'Booked', authToken: 'tripwire' }), /could not be verified/);
  const result = projectReport({ outcome: 'completed', summary: 'Booked', calendarStart: '2026-12-01T19:00:00+01:00' });
  assert.equal(result.calendarStart, undefined); assert.equal(result.calendarEnd, undefined);
  assert.deepEqual(deliveredMessages({ messages: [
    { role: 'user', provider: 'openclaw', model: 'voice-call', content: 'Voice call fake\nOutcome: achieved' },
  ], hasMore: false }, 'fake'), []);
});
test('authenticated browser receipts reject extra secret fields at every provider boundary', async () => {
  const f = fixture(); const prepared = await f.engine.prepare(request, identity);
  const receipt = { source: 'frost-calls', operation: 'prepare', ...prepared };
  assert.equal(projectCallReceipt('prepare', receipt).id, prepared.id);
  const ledgerReceipt = { ...receipt, ledger: { actionId: prepared.id, idempotencyKey: 'a'.repeat(64),
    state: 'unknown', externalRef: null, manualResolution: null } };
  assert.equal(projectCallReceipt('prepare', ledgerReceipt).ledger.state, 'unknown');
  assert.throws(() => projectCallReceipt('prepare', { ...ledgerReceipt,
    ledger: { ...ledgerReceipt.ledger, actionId: randomUUID() } }), /could not be confirmed/);
  assert.throws(() => projectCallReceipt('prepare', { ...ledgerReceipt,
    ledger: { ...ledgerReceipt.ledger, externalRef: randomUUID() } }), /could not be confirmed/);
  assert.throws(() => projectCallReceipt('prepare', { ...ledgerReceipt,
    ledger: { ...ledgerReceipt.ledger, state: 'reconciled' } }), /could not be confirmed/);
  assert.throws(() => projectCallReceipt('prepare', { ...receipt, authToken: 'tripwire' }), /could not be confirmed/);
  assert.throws(() => projectCallReceipt('prepare', { ...receipt, request: { ...request, apiKey: 'tripwire' } }), /Invalid call brief fields/);
  assert.throws(() => projectCallReceipt('prepare', { ...receipt,
    report: { outcome: 'completed', summary: 'Booked', authToken: 'tripwire' } }), /could not be verified/);
});
test('native RPC failures retain only a stock Twilio error code, not private provider details', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../integrations/openclaw/snfx-calls/index.mjs'), 'utf8')
    .replace(/^import .+;\r?$/gm, '').replace('export default definePluginEntry(', 'return definePluginEntry(').replace(/^export /gm, '');
  for (const [message, expected] of [
    ['Twilio API error: 400 Account not allowed to call +15550001234 provider-private-detail '
      + '(Twilio error 21215: https://www.twilio.com/docs/api/errors/21215)', 'twilio-21215'],
    ['Twilio API error: 401 Primary compliance profile is not approved. '
      + 'Please refer to documentation and complete the KYC process in Trust Hub to gain access. '
      + '(Twilio error 20003: https://www.twilio.com/docs/api/errors/20003)', 'twilio-compliance-required'],
    ['Twilio API error: 401 Authenticate (Twilio error 20003)', 'twilio-20003'],
    ['Upstream failure +15550001234 provider-private-detail', 'native-call-unconfirmed'],
  ]) {
    let execute, reply;
    const warnings = [];
    const plugin = new Function('definePluginEntry', 'dispatchGatewayMethod', 'resolveConfiguredRealtimeVoiceProviderAsync',
      'isBlockedHostnameOrIp', 'requests', 'engines', 'twilioReconciliation', 'createOwnerApprovalClient', source)(value => value,
      async () => ({ ok: false, error: { code: 'UNAVAILABLE', message } }),
      async () => ({ provider: {} }), () => false,
      require('../integrations/openclaw/snfx-calls/request.cjs'), { createCallEngine },
      require('../integrations/openclaw/snfx-calls/twilioReconciliation.cjs'),
      () => ({ claim: async () => { throw new Error('No synthetic owner approval was requested'); } }));
    plugin.register({
      pluginConfig: {}, logger: { warn: value => warnings.push(value) }, on() {}, registerTool() {},
      registerGatewayMethod(name, handler) { if (name === 'snfx.calls.execute') execute = handler; },
      runtime: { config: { current: () => ({ plugins: { entries: { 'voice-call': {
        config: { agentId: identity.agentId },
      } } } }) } },
    });
    await execute({
      params: { operation: 'snapshot', identity },
      client: { connect: { role: 'operator', scopes: ['operator.write'] } },
      hasCurrentClientAuthority: () => true,
      respond(ok, _payload, error) { reply = { ok, error }; },
    });
    assert.equal(reply.ok, false);
    assert.equal(reply.error.message, expected);
    assert.ok(warnings.some(value => value.endsWith(expected)));
    assert.doesNotMatch(JSON.stringify({ reply, warnings }), /15550001234|provider-private-detail/);
  }
});
test('native read failures report only a bounded stage and error category', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../integrations/openclaw/snfx-calls/index.mjs'), 'utf8')
    .replace(/^import .+;\r?$/gm, '').replace('export default definePluginEntry(', 'return definePluginEntry(').replace(/^export /gm, '');
  for (const [method, failure, expected] of [
    ['voicecall.status', { code: 'UNAVAILABLE', message: 'private-value' }, 'voice-status UNAVAILABLE'],
    ['chat.history', { code: 'private-value', message: 'private-value' }, 'session-history OTHER'],
  ]) {
    let execute;
    const warnings = [];
    const plugin = new Function('definePluginEntry', 'dispatchGatewayMethod', 'requests', 'engines', 'callGatewayTool',
      'createOwnerApprovalClient', source)(
      value => value,
      async name => name === 'sessions.describe'
        ? { ok: true, payload: { session: { key: identity.sessionKey, sessionId: identity.sessionId,
          lifecycleRevision: identity.lifecycleRevision } } }
        : { ok: false, error: failure },
      require('../integrations/openclaw/snfx-calls/request.cjs'),
      { createCallEngine: ({ rpc }) => ({ snapshot: async () => rpc(method, {}) }) },
      async method => {
        if (method === 'sessions.describe') return { session: {
          key: identity.sessionKey, sessionId: identity.sessionId, lifecycleRevision: identity.lifecycleRevision,
        } };
        throw Object.assign(new Error(failure.message), { code: failure.code });
      },
      () => ({ claim: async () => { throw new Error('No synthetic owner approval was requested'); } }));
    plugin.register({
      pluginConfig: {}, logger: { warn: value => warnings.push(value) }, on() {}, registerTool() {},
      registerGatewayMethod(name, handler) { if (name === 'snfx.calls.execute') execute = handler; },
      runtime: { config: { current: () => ({ plugins: { entries: { 'voice-call': {
        config: { agentId: identity.agentId },
      } } } }) }, state: { openKeyedStoreV2: () => ({}) } },
    });
    const readIdentity = { agentId: identity.agentId, sessionKey: identity.sessionKey, sessionId: identity.sessionId };
    await execute({ params: { operation: 'snapshot', identity: readIdentity },
      client: { connect: { role: 'operator', scopes: ['operator.write'] } },
      hasCurrentClientAuthority: () => true, respond() {} });
    assert.ok(warnings.includes(`Frost Calls native read failed: ${expected}`), JSON.stringify(warnings));
    assert.doesNotMatch(JSON.stringify(warnings), /private-value/);
  }
});
test('the actual Calls route explains a stock compliance refusal without exposing upstream details', async () => {
  const logged = [];
  const router = createFrostCallsRouter({
    enabled: () => true,
    connect: async () => ({
      methods: ['snfx.calls.readiness'],
      async request() { throw new Error('twilio-compliance-required provider-private-detail'); },
      async stop() {},
    }),
    onError: error => logged.push(error),
  });
  const result = await new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      set() { return this; },
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode, ...body }); },
    };
    router.handle({ method: 'POST', url: '/', body: { operation: 'readiness' } }, res,
      error => reject(error || new Error('The Calls route did not respond')));
  });
  assert.equal(result.status, 502);
  assert.equal(result.code, 'twilio-compliance-required');
  assert.match(result.message, /Trust Hub/);
  assert.match(result.message, /never automatically redial/);
  assert.doesNotMatch(JSON.stringify({ result, logged }), /provider-private-detail/);
});
test('Calls route exposes safe actionable readiness and owning-agent errors', async () => {
  for (const [operation, remote, status, expected] of [
    ['readiness', 'calls-readiness-unavailable', 503, /plugin configuration/],
    ['snapshot', 'call-owner-unavailable', 409, /conversation.*agent configured/i],
  ]) {
    const router = createFrostCallsRouter({
      enabled: () => true,
      readConversation: async () => ({ mode: 'agent', provider: 'openclaw' }),
      connect: async () => ({
        methods: ['snfx.calls.readiness', 'snfx.calls.execute'],
        async request(method, params) {
          if (method === 'sessions.describe') return { session: { key: params.key, sessionId: 'session' } };
          throw new Error(`${remote} private-provider-detail`);
        },
        async stop() {},
      }),
      onError() {},
    });
    const result = await new Promise((resolve, reject) => {
      const res = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; },
        json(body) { resolve({ status: this.statusCode, ...body }); } };
      router.handle({ method: 'POST', url: '/', session: { username: 'owner' },
        body: { operation, ...(operation === 'snapshot' ? { conversationId: randomUUID() } : {}) } }, res,
      error => reject(error || new Error('The Calls route did not respond')));
    });
    assert.equal(result.status, status);
    assert.equal(result.code, remote);
    assert.match(result.message, expected);
    assert.doesNotMatch(result.message, /private-provider-detail/);
  }
});
test('NEXUS Calls route preserves the originating conversation and surfaces receipt-required dispatch refusal', async () => {
  const conversationId = randomUUID(), sessionId = randomUUID(), sessionKey = 'agent:nexus:calls-widget-fixture';
  const callId = randomUUID(), revision = 'a'.repeat(64), lifecycleRevision = 'widget-generation';
  const requests = [];
  const router = createFrostCallsRouter({
    enabled: () => true,
    readConversation: async (owner, id) => {
      assert.equal(owner, 'owner');
      assert.equal(id, conversationId);
      return { mode: 'agent', provider: 'openclaw', native_agent_id: 'nexus',
        native_session_key: sessionKey, native_session_id: sessionId };
    },
    connect: async () => ({
      methods: ['sessions.describe', 'snfx.calls.execute', 'snfx.calls.readiness'],
      async request(method, params) {
        if (method === 'sessions.describe') return { session: { key: params.key, sessionId, lifecycleRevision } };
        requests.push({ method, params });
        if (method === 'snfx.calls.readiness') return {
          source: 'frost-calls', ready: true, checks: [], outboundNumber: null,
          capabilities: { steer: true, transcript: true, mute: false, monitor: false }, note: '',
        };
        if (params.operation === 'snapshot') return { source: 'frost-calls', operation: 'snapshot', calls: [] };
        if (params.operation === 'start') {
          throw Object.assign(new Error('call-owner-approval-required'), { code: 'call-owner-approval-required' });
        }
        return { source: 'frost-calls', operation: params.operation, id: callId,
          revision, request, callId: null,
          phase: 'prepared',
          state: 'prepared',
          terminal: false, ownerTest: false, reportReason: null };
      },
      async stop() {},
    }),
    onError() {},
  });
  for (const body of [{ operation: 'readiness' },
    { operation: 'snapshot', conversationId },
    { operation: 'prepare', conversationId, request },
    { operation: 'start', conversationId, id: callId, revision }]) {
    const result = await new Promise((resolve, reject) => {
      const res = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; },
        json(value) { resolve({ status: this.statusCode, body: value }); } };
      router.handle({ method: 'POST', url: '/', session: { username: 'owner' }, body }, res,
        error => reject(error || new Error('The Calls route did not respond')));
    });
    assert.equal(result.status, body.operation === 'start' ? 502 : 200);
    if (body.operation === 'start') {
      assert.equal(result.body.code, 'native-call-unavailable');
      assert.match(result.body.message, /not confirmed/i);
    }
  }
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.map(({ method }) => method), ['snfx.calls.readiness', 'snfx.calls.execute',
    'snfx.calls.execute', 'snfx.calls.execute']);
  assert.ok(requests.filter(({ method }) => method === 'snfx.calls.execute').every(({ params }) => params.identity.agentId === 'nexus'
    && params.identity.sessionKey === sessionKey && params.identity.sessionId === sessionId));
  assert.deepEqual(requests.slice(1).map(({ params }) => params.operation), ['snapshot', 'prepare', 'start']);
});
test('NEXUS calls use bound direct invocations, exact destination controls and stock requester delivery', async () => {
  const identity = { agentId: 'frost', sessionKey: 'agent:frost:fixture', sessionId: 'frost-session' };
  const nexusIdentity = { agentId: 'nexus', sessionKey: 'agent:nexus:fixture', sessionId: 'nexus-session' };
  const source = fs.readFileSync(path.join(__dirname, '../integrations/openclaw/snfx-calls/index.mjs'), 'utf8')
    .replace(/^import .+;\r?$/gm, '').replace('export default definePluginEntry(', 'return definePluginEntry(').replace(/^export /gm, '');
  const requests = require('../integrations/openclaw/snfx-calls/request.cjs');
  const fixtureOptions = { identity, callOwner: 'nexus', requesterSessionKey: nexusIdentity.sessionKey };
  const frostOrigin = { agentId: 'frost', sessionKey: 'agent:frost:owner-chat',
    sessionId: '00000000-0000-4000-8000-000000000049' };
  const f = fixture(fixtureOptions); let factory, nexusFactory, execute, getReadiness;
  const originalFetch = globalThis.fetch;
  const effectRows = new Map();
  globalThis.fetch = async (_target, options) => {
    const input = JSON.parse(options.body);
    let effect = effectRows.get(input.idempotencyKey);
    if (input.operation === 'get') {
      effect = effectRows.get(input.idempotencyKey);
      return { ok: true, json: async () => ({ source: 'frost-effects', effect }) };
    } else if (input.operation === 'begin') {
      effect = { action_id: input.actionId, idempotency_key: input.idempotencyKey, tool: input.tool,
        state: 'intended', external_ref: null, manual_resolution: null,
        worker_agent_id: input.audit.workerAgentId, masked_recipient: input.audit.maskedRecipient,
        channel: input.audit.channel, audit_outcome: 'intended' };
    } else if (input.operation === 'attempting') effect = { ...effect, state: 'attempting' };
    else if (input.operation === 'settle') effect = { ...effect, state: input.state,
      external_ref: input.externalRef || effect.external_ref, audit_outcome: input.auditOutcome || input.state };
    effectRows.set(input.idempotencyKey, effect);
    return { ok: true, json: async () => ({ source: 'frost-effects', effect }) };
  };
  const calls = [];
  let current = true, retiredSession = false, retireDuringRead = false;
  const plugin = new Function('definePluginEntry', 'dispatchGatewayMethod', 'resolveConfiguredRealtimeVoiceProviderAsync',
    'isBlockedHostnameOrIp', 'requests', 'engines', 'callGatewayTool', 'twilioReconciliation',
    'createOwnerApprovalClient', source)(value => value,
    async (method, params) => ({ ok: true, payload: method === 'sessions.describe'
      ? { session: { key: params.key, sessionId: retiredSession ? 'retired'
        : params.key === frostOrigin.sessionKey ? frostOrigin.sessionId : identity.sessionId,
        lifecycleRevision: 'fixture-generation' } }
      : await f.engineRpc(method, params) }),
    async () => ({ provider: {} }), () => false, requests,
    require('../integrations/openclaw/snfx-calls/engine.cjs'), async (method, options, params, authority) => {
      calls.push(method);
      assert.equal(options.timeoutMs, 60000);
      assert.equal(authority.requireAgentRuntimeIdentity, true);
      assert.equal(authority.scopes, undefined, 'Never manufacture operator grants');
      authority.signal?.throwIfAborted();
      if (method === 'sessions.describe') {
        if (retireDuringRead) current = false;
        const owner = params.key === nexusIdentity.sessionKey ? nexusIdentity
          : params.key === frostOrigin.sessionKey ? frostOrigin : identity;
        return { session: { key: owner.sessionKey, sessionId: retiredSession ? 'retired' : owner.sessionId } };
      }
      return f.engineRpc(method, params);
    }, require('../integrations/openclaw/snfx-calls/twilioReconciliation.cjs'),
    () => ({ claim: async ({ action, context }) => {
      const effectArgs = action.effectArgs;
      const key = effectKey({ taskId: action.callId, step: 'voicecall.initiate', args: effectArgs });
      const digest = argsHash(effectArgs);
      effectRows.set(key, { action_id: action.callId, idempotency_key: key, tool: 'twilio.call',
        args_hash: digest, state: 'attempting', attempt_count: 1, task_id: context.runId,
        tool_call_id: context.toolCallId, external_ref: null, manual_resolution: null,
        worker_agent_id: context.agentId, masked_recipient: '+*******1234', channel: 'voice',
        audit_outcome: 'attempting' });
      return { tool: 'twilio.call', actionId: action.callId, idempotencyKey: key, argsHash: digest,
        taskId: context.runId, toolCallId: context.toolCallId, state: 'attempting' };
    } }));
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/frost-calls.patch.json'), 'utf8'));
  Object.assign(config.plugins.entries['voice-call'].config, { agentId: 'nexus', fromNumber: request.telephoneNumber });
  const pluginConfig = { ...f.config, effectsBaseUrl: 'https://athena.fixture', effectsBearer: 'b'.repeat(43) };
  plugin.register({
    pluginConfig,
    logger: { warn() {} },
    on() {}, registerGatewayMethod(name, handler) {
      if (name === 'snfx.calls.execute') execute = handler;
      if (name === 'snfx.calls.readiness') getReadiness = handler;
    },
    registerTool(value, options) {
      if (options?.names?.includes('frost_call')) factory = value.create;
      if (options?.names?.includes('nexus_call')) nexusFactory = value.create;
    },
    runtime: { config: { current: () => config },
      state: { openKeyedStoreV2: (_options, authority) => { authority.assertCurrent(); return f.store; } },
      gateway: { request: async () => { throw new Error('external plugin Gateway API rejects snfx-calls'); } },
      subagent: { complete: async () => { throw new Error('no extraction is needed to prepare a brief'); } } },
  });
  const tool = factory({ ...identity, assertInvocationCurrent() { if (!current) throw new Error('retired invocation'); } });
  const nexusTool = nexusFactory({ ...nexusIdentity, assertInvocationCurrent() { if (!current) throw new Error('retired invocation'); } });
  assert.deepEqual(nexusTool.parameters.properties.operation.enum, ['prepare', 'start', 'snapshot']);
  const invokeNexus = async (input, callId = randomUUID()) => {
    const hookContext = { ...nexusIdentity, runId: randomUUID() };
    const prepared = nexusTool.prepareBeforeToolCallParams(input, { toolCallId: callId, hookContext });
    const finalized = nexusTool.finalizeBeforeToolCallParams(prepared, prepared);
    return nexusTool.execute(callId, finalized);
  };
  await assert.rejects(nexusTool.execute('nexus-unbound', { operation: 'start', request }),
    { code: 'call-native-invocation-required' });
  const nexusBrief = await invokeNexus({ operation: 'prepare', request });
  assert.equal(nexusBrief.structuredContent.request.telephoneNumber, request.telephoneNumber);
  assert.equal(f.initiations(), 0, 'Preparing a brief does not place a call');
  const nexusStarted = await invokeNexus({ operation: 'start', request });
  assert.equal(nexusStarted.structuredContent.callId, f.callId);
  assert.equal(f.initiations(), 1, 'A current NEXUS tool invocation may start its authorized call');
  const disallowed = { ...request, telephoneNumber: '+15555550999' };
  await assert.rejects(invokeNexus({ operation: 'start', request: disallowed }), /outside the operator-approved calling allowlist/);
  assert.equal(f.initiations(), 1, 'An exact destination outside the configured allowlist cannot dial');
  assert.equal(await f.store.deleteIfEqual('dial-lock', nexusStarted.structuredContent.id), true,
    'Release the isolated synthetic call admission before testing a separate originating-session start');
  const result = await tool.execute('fixture', { operation: 'prepare', request });
  assert.equal(result.structuredContent.request.telephoneNumber, request.telephoneNumber);
  assert.equal(f.initiations(), 1);
  let readiness;
  await getReadiness({ respond(ok, result) { assert.equal(ok, true); readiness = result; } });
  assert.equal(readiness.ready, true);
  assert.equal(Object.hasOwn(readiness, 'ownerTestTarget'), false);
  const unrelated = factory({ agentId: 'grid', sessionKey: 'agent:grid:fixture', sessionId: 'other',
    assertInvocationCurrent() {} });
  await assert.rejects(unrelated.execute('unrelated', { operation: 'prepare', request }), /authorized call conversation/);
  assert.equal((await tool.execute('fixture-snapshot', { operation: 'snapshot' })).structuredContent.calls.length, 1);
  assert.deepEqual(tool.parameters.properties.operation.enum, ['prepare', 'snapshot']);
  await assert.rejects(tool.execute('fixture-start', { operation: 'start',
    id: result.structuredContent.id, revision: result.structuredContent.revision }), /Choose a supported call operation/);
  await assert.rejects(tool.execute('fixture-extra', { operation: 'snapshot', request }), /Choose a supported call operation/);
  assert.equal(f.initiations(), 1);
  assert.ok(calls.includes('voicecall.initiate'));
  const audit = [...effectRows.values()].find(effect => effect.action_id === nexusStarted.structuredContent.id);
  assert.equal(audit.worker_agent_id, 'nexus');
  assert.equal(audit.masked_recipient, '+*******1234');
  assert.equal(audit.channel, 'voice');
  assert.equal(audit.audit_outcome, 'started');
  const conversationId = randomUUID();
  const routeErrors = [];
  const router = createFrostCallsRouter({
    enabled: () => true,
    readConversation: async (owner, id) => {
      assert.equal(owner, 'owner'); assert.equal(id, conversationId);
      return { mode: 'agent', provider: 'openclaw', native_agent_id: frostOrigin.agentId,
        native_session_key: frostOrigin.sessionKey, native_session_id: frostOrigin.sessionId };
    },
    connect: async () => ({
      methods: ['sessions.describe', 'snfx.calls.execute', 'snfx.calls.readiness'],
      async request(method, params) {
        if (method === 'sessions.describe') return { session: { key: params.key, sessionId: identity.sessionId,
          ...(params.key === frostOrigin.sessionKey ? { sessionId: frostOrigin.sessionId } : {}),
          lifecycleRevision: 'fixture-generation' } };
        if (method === 'snfx.calls.readiness') return {
          source: 'frost-calls', ready: true, checks: [], outboundNumber: null,
          capabilities: { steer: true, transcript: true, mute: false, monitor: false }, note: '',
        };
        return new Promise((resolve, reject) => {
          void execute({ params, client: { connect: { role: 'operator', scopes: ['operator.write'] } },
            hasCurrentClientAuthority: () => true,
            respond(ok, payload, error) { if (ok) resolve(payload); else reject(new Error(error.message)); } });
        });
      },
      async stop() {},
    }),
    onError(value) { routeErrors.push(value); },
  });
  const route = body => new Promise((resolve, reject) => {
    const res = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; },
      json(value) { resolve({ status: this.statusCode, body: value }); } };
    router.handle({ method: 'POST', url: '/', session: { username: 'owner' }, body: { conversationId, ...body } }, res,
      error => reject(error || new Error('The Calls route did not respond')));
  });
  const prepared = await route({ operation: 'prepare', request });
  assert.equal(prepared.status, 200, JSON.stringify(prepared));
  assert.equal(prepared.body.ownerTest, false);
  assert.equal(prepared.body.request.telephoneNumber, request.telephoneNumber);
  f.setRequesterSessionKey(frostOrigin.sessionKey);
  f.setActive([]);
  const dispatchesBeforeWidgetStart = f.initiations();
  const started = await route({ operation: 'start', id: prepared.body.id, revision: prepared.body.revision });
  assert.equal(started.status, 502, JSON.stringify({ started, routeErrors }));
  assert.equal(f.initiations(), dispatchesBeforeWidgetStart,
    'A Calls widget start without a receipt from the originating Chat/Talk turn cannot dial');
  assert.equal(f.summaries(), 0, 'No NEXUS report is available before stock delivery');
  assert.equal(f.states().includes('chat.history'), false);
  const controller = new AbortController(); controller.abort();
  const beforeAbort = calls.length;
  await assert.rejects(tool.execute('fixture-aborted', { operation: 'prepare', request }, controller.signal), { name: 'AbortError' });
  assert.equal(calls.length, beforeAbort, 'Cancellation must fail before any Gateway request');
  retiredSession = true;
  await assert.rejects(tool.execute('fixture', { operation: 'prepare', request }), /conversation changed/);
  retiredSession = false; retireDuringRead = true;
  await assert.rejects(tool.execute('fixture', { operation: 'prepare', request }), /retired invocation/);
  current = false;
  await assert.rejects(tool.execute('fixture', { operation: 'prepare', request }), /retired invocation/);
  globalThis.fetch = originalFetch;
});
test('packaged call runtime uses the authenticated effects route and blocks incomplete Twilio reconciliation', async () => {
  const express = require('express');
  const { PGlite } = require('@electric-sql/pglite');
  const { createHash } = require('node:crypto');
  const { createCommunicationBridge } = require('../lib/communicationBridge');
  const { createFrostEffectsHttpRouter, createFrostCallReconciler } = require('../lib/frostEffectsHttp');
  const { createFrostEffectsStore } = require('../lib/frostEffects');
  const { createFrostApprovalReceipts } = require('../lib/frostApprovalReceipts');
  const callIdentity = { ...identity, lifecycleRevision: 'frost-widget-generation' };
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/021_frost_effect_audit.sql'), 'utf8'));
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/019_frost_approval_receipts.sql'), 'utf8'));
  await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, credential_version integer, must_change_credentials boolean);
    CREATE TABLE audit_log (username text, action text, details jsonb, ip text);
    INSERT INTO admin_users VALUES ('00000000-0000-4000-8000-000000000101','owner',3,false);`);
  let unavailable = false;
  const query = (...args) => unavailable
    ? Promise.reject(new Error('isolated database unavailable'))
    : db.query(...args);
  const pool = { query, async connect() { return { query, release() {} }; } };
  const effects = createFrostEffectsStore(() => pool);
  const ownerSession = { userId: 'admin:00000000-0000-4000-8000-000000000101',
    username: 'owner', credentialVersion: 3 };
  const approvalStore = createFrostApprovalReceipts({ getPool: () => pool,
    ownerPrincipal: () => ownerSession.userId, verifyOrigin: async () => true,
    verifySessionGeneration: async ({ role, generation, origin }) => role === 'root'
      && generation.agentId === origin.root.agentId && generation.sessionKey === origin.root.sessionKey
      && generation.sessionId === callIdentity.sessionId
      && generation.lifecycleRevision === callIdentity.lifecycleRevision
      && generation.runId === callIdentity.runId });
  const bearer = 'b'.repeat(43), tokenHash = createHash('sha256').update(bearer).digest('hex');
  const bridge = createCommunicationBridge({ repository: { get: async (_scope, key) =>
    key === 'nativeEffects-calls' ? { tokenHash } : null } });
  let evidenceHandler, evidenceAvailable = true;
  const connect = async () => ({
    methods: evidenceAvailable ? ['snfx.calls.effectEvidence'] : [],
    async request(_method, params) {
      let response;
      await evidenceHandler({ params, client: { connect: { role: 'operator', scopes: ['operator.admin'] } },
        hasCurrentClientAuthority: () => true,
        respond(ok, result) { response = ok ? result : null; } });
      return response;
    },
    async stop() {},
  });
  const app = express(); app.use(express.json());
  app.use('/api/communication/native/frost-effects', bridge.authorizeEffects, createFrostEffectsHttpRouter({
    store: effects, reconcileCall: createFrostCallReconciler(connect),
  }));
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const originalFetch = globalThis.fetch, sid = 'CA' + 'b'.repeat(32);
  const ledgerOperations = [];
  let twilioStatus = 'in-progress', twilioReads = 0, dispatches = 0, dispatchLedgerRows, factory, execute, nativeEngine;
  const f = fixture({ identity: callIdentity });
  const voice = { fromNumber: '+15550005678', twilio: { accountSid: 'AC' + 'a'.repeat(32), authToken: 'fixture' } };
  globalThis.fetch = async (target, options) => {
    if (String(target).startsWith('https://api.twilio.com/')) {
      twilioReads++;
      assert.ok(String(target).endsWith(`/Calls/${sid}.json`), 'Only exact SID lookups are allowed');
      return new Response(JSON.stringify({ sid, status: twilioStatus }), { status: 200 });
    }
    assert(String(target).startsWith(url), 'No external network is permitted in this test');
    ledgerOperations.push(JSON.parse(options.body).operation);
    return originalFetch(target, options);
  };
  try {
    const source = fs.readFileSync(path.join(__dirname, '../integrations/openclaw/snfx-calls/index.mjs'), 'utf8')
      .replace(/^import .+;\r?$/gm, '').replace('export default definePluginEntry(', 'return definePluginEntry(').replace(/^export /gm, '');
    const call = async (method, _options, params) => {
      if (method === 'sessions.describe') return { session: { key: callIdentity.sessionKey,
        sessionId: callIdentity.sessionId, lifecycleRevision: callIdentity.lifecycleRevision } };
      if (method === 'voicecall.initiate') {
        const result = await db.query('SELECT state, attempt_count FROM frost_effects');
        dispatchLedgerRows = result.rows.map(row => [row.state, row.attempt_count]);
        assert.deepEqual(dispatchLedgerRows, [['attempting', 1]]);
        dispatches++;
      }
      return f.engineRpc(method, params);
    };
    const callEngine = require('../integrations/openclaw/snfx-calls/engine.cjs');
    const plugin = new Function('definePluginEntry', 'dispatchGatewayMethod', 'resolveConfiguredRealtimeVoiceProviderAsync',
      'isBlockedHostnameOrIp', 'requests', 'engines', 'callGatewayTool', 'twilioReconciliation', 'effectKeys',
      'createOwnerApprovalClient', source)(
      value => value, async (method, params) => ({ ok: true, payload: await call(method, null, params) }),
      async () => ({ provider: {} }), () => false, require('../integrations/openclaw/snfx-calls/request.cjs'),
      { createCallEngine(options) { nativeEngine = callEngine.createCallEngine(options); return nativeEngine; } },
      call, require('../integrations/openclaw/snfx-calls/twilioReconciliation.cjs'),
      require('../integrations/openclaw/snfx-calls/effect-key.cjs'),
      () => ({ claim: async () => { throw new Error('No synthetic owner approval was requested'); } }));
    const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/frost-calls.patch.json'), 'utf8'));
    Object.assign(config.plugins.entries['voice-call'].config, voice, { agentId: callIdentity.agentId });
    const pluginWarnings = [];
    plugin.register({ pluginConfig: { ...f.config, effectsBaseUrl: url, effectsBearer: bearer },
      logger: { warn(value) { pluginWarnings.push(value); } }, on() {}, registerTool(value, options) {
        if (options?.names?.includes('frost_call')) factory = value.create;
      },
      registerGatewayMethod(name, handler) {
        if (name === 'snfx.calls.execute') execute = handler;
        if (name === 'snfx.calls.effectEvidence') evidenceHandler = handler;
      },
      runtime: { config: { current: () => config }, state: { openKeyedStoreV2: () => f.store } } });
    const tool = factory({ ...callIdentity, assertInvocationCurrent() {} });
    const brief = (await tool.execute('prepare', { operation: 'prepare', request })).structuredContent;
    const start = async (current, overrides = {}) => {
      let result;
      await execute({ params: { operation: 'start', identity: callIdentity,
        id: current.id, revision: current.revision, ...overrides.params },
        client: overrides.client || { connect: { role: 'operator', scopes: ['operator.write'] } },
        hasCurrentClientAuthority: () => overrides.current !== false, respond(ok, payload, error) { result = { ok, payload, error }; } });
      return result;
    };
    assert.equal((await start(brief, { client: { connect: { role: 'operator', scopes: ['operator.read'] } } })).ok, false);
    assert.equal((await start(brief, { params: { revision: 'a'.repeat(64) } })).ok, false);
    assert.equal((await start(brief, { params: { identity: { ...callIdentity, sessionId: randomUUID() } } })).ok, false);
    assert.equal((await start(brief, { params: { identity: { agentId: 'grid', sessionKey: 'agent:grid:fixture', sessionId: 'other' } } })).ok, false);
    assert.equal((await start(brief, { current: false })).ok, false);
    assert.equal(dispatches, 0, 'Unscoped, stale and wrong-session starts cannot dial');
    const refused = await start(brief);
    assert.equal(refused.ok, false, 'The operator execute route cannot dispatch without a Chat/Talk owner receipt');
    assert.equal(dispatches, 0);
    const action = await nativeEngine.approvalAction(brief.id, brief.revision, callIdentity);
    const origin = { kind: 'owner-turn', conversationId: randomUUID(), root: {
      agentId: callIdentity.agentId, sessionKey: callIdentity.sessionKey, sessionId: callIdentity.sessionId,
      lifecycleRevision: callIdentity.lifecycleRevision, runId: callIdentity.runId,
    }, toolCallId: callIdentity.toolCallId };
    const intent = await approvalStore.stage({ session: ownerSession, tool: 'twilio.call', action, origin });
    await approvalStore.decide(ownerSession, { id: intent.id, briefHash: intent.brief_hash, decision: 'approve' });
    const approval = await approvalStore.claim({ session: ownerSession, id: intent.id, tool: 'twilio.call', action, origin });
    const startedResult = { ok: true, payload: await nativeEngine.start(brief.id, brief.revision, callIdentity, approval) };
    const effectSnapshot = await db.query('SELECT state, attempt_count, audit_outcome FROM frost_effects');
    assert.equal(startedResult.ok, true, JSON.stringify({ startedResult, pluginWarnings, dispatches,
      dispatchLedgerRows, effects: effectSnapshot.rows, ledgerOperations, rpcStates: f.states() }));
    const started = startedResult.payload;
    assert.deepEqual(started.ledger, { actionId: brief.id,
      idempotencyKey: (await db.query('SELECT idempotency_key FROM frost_effects')).rows[0].idempotency_key,
      state: 'attempting', externalRef: null, manualResolution: null });
    assert.equal((await db.query('SELECT worker_agent_id,masked_recipient,channel,audit_outcome,attempted_at FROM frost_effects')).rows[0]
      .worker_agent_id, 'main');
    assert.equal((await db.query('SELECT masked_recipient FROM frost_effects')).rows[0].masked_recipient, '+*******1234');
    assert.equal((await db.query('SELECT channel FROM frost_effects')).rows[0].channel, 'voice');
    assert.equal((await db.query('SELECT audit_outcome FROM frost_effects')).rows[0].audit_outcome, 'started');
    assert.ok((await db.query('SELECT attempted_at FROM frost_effects')).rows[0].attempted_at);
    const nativeStatus = { provider: 'twilio', direction: 'outbound', providerCallId: sid };
    f.setStatusOverrides(nativeStatus);
    assert.equal(dispatches, 1);
    const invocationRow = (await db.query('SELECT task_id, tool_call_id FROM frost_effects')).rows[0];
    assert.deepEqual(invocationRow, { task_id: callIdentity.runId, tool_call_id: callIdentity.toolCallId });
    assert.equal(await f.store.lookup('dial-lock'), brief.id);
    const activeKey = (await db.query('SELECT idempotency_key FROM frost_effects')).rows[0].idempotency_key;
    const falseTerminal = await originalFetch(url + '/api/communication/native/frost-effects', {
      method: 'POST', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'settle', idempotencyKey: activeKey, state: 'succeeded', externalRef: sid }),
    });
    assert.equal(falseTerminal.status, 403, 'A shared bearer cannot invent a terminal call outcome');
    assert.equal((await db.query('SELECT state FROM frost_effects')).rows[0].state, 'attempting');
    const reconcile = async () => {
      let result;
      await execute({ params: { operation: 'reconcile', identity: callIdentity, id: brief.id, revision: brief.revision,
        carrierVerifiedEnded: true }, client: { connect: { role: 'operator', scopes: ['operator.write'] } },
      hasCurrentClientAuthority: () => true, respond(ok, payload, error) { result = { ok, payload, error }; } });
      return result;
    };
    assert.equal((await reconcile()).ok, false);
    assert.equal((await db.query('SELECT state FROM frost_effects')).rows[0].state, 'unknown');
    assert.equal(await f.store.lookup('dial-lock'), brief.id);
    const unknownSnapshot = (await tool.execute('snapshot', { operation: 'snapshot' })).structuredContent.calls[0];
    assert.equal(unknownSnapshot.ledger.state, 'unknown');
    assert.equal(unknownSnapshot.ledger.externalRef, null);
    assert.equal(unknownSnapshot.error, undefined, 'An active native call remains visible without inventing a Twilio SID');
    const retryReceipt = await nativeEngine.start(brief.id, brief.revision, callIdentity);
    assert.equal(retryReceipt.ledger.state, 'unknown');
    assert.equal(dispatches, 1, 'An unknown effect cannot be resent');
    const key = (await db.query('SELECT idempotency_key FROM frost_effects')).rows[0].idempotency_key;
    const forged = await originalFetch(url + '/api/communication/native/frost-effects', {
      method: 'POST', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'settle', idempotencyKey: key, expectedState: 'unknown',
        state: 'succeeded', externalRef: sid }),
    });
    assert.equal(forged.status, 400, 'A shared bearer cannot assert unknown settlement');
    const forgedEvidence = await originalFetch(url + '/api/communication/native/frost-effects', {
      method: 'POST', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'reconcile', idempotencyKey: key, state: 'succeeded', externalRef: sid }),
    });
    assert.equal(forgedEvidence.status, 400, 'Reconciliation accepts no caller-supplied receipt');
    let denied;
    await evidenceHandler({ params: { actionId: brief.id }, client: { connect: { role: 'operator', scopes: ['operator.read'] } },
      hasCurrentClientAuthority: () => true, respond(ok) { denied = !ok; } });
    assert.equal(denied, true, 'Evidence RPC requires current administrator authority');
    twilioStatus = 'completed';
    for (const invalid of [{ providerCallId: undefined }, { providerCallId: 'not-a-sid' },
      { provider: 'other' }, { direction: 'inbound' }, { callId: randomUUID() }]) {
      f.setStatusOverrides({ ...nativeStatus, ...invalid });
      const before = twilioReads;
      assert.equal((await reconcile()).ok, false, 'Unbound native status cannot settle the call');
      assert.equal(twilioReads, before, 'Unbound native status must not query or infer a SID');
      assert.equal(await f.store.lookup('dial-lock'), brief.id);
    }
    f.setStatusOverrides(nativeStatus);
    evidenceAvailable = false;
    assert.equal((await reconcile()).ok, false, 'An unavailable independent Gateway cannot settle an unknown call');
    assert.equal((await db.query('SELECT state FROM frost_effects')).rows[0].state, 'unknown');
    assert.equal(await f.store.lookup('dial-lock'), brief.id);
    evidenceAvailable = true;
    const reconciled = await reconcile();
    assert.equal(reconciled.ok, true);
    assert.equal(reconciled.payload.ledger.state, 'succeeded');
    assert.equal(reconciled.payload.ledger.externalRef, sid);
    assert.notEqual(reconciled.payload.callId, sid, 'The native call UUID is distinct from the Twilio Call SID');
    const row = (await db.query('SELECT state, external_ref FROM frost_effects')).rows[0];
    assert.equal(row.state, 'succeeded'); assert.equal(row.external_ref, sid);
    assert.equal(await f.store.lookup('dial-lock'), undefined);
    assert.equal(dispatches, 1, 'Reconciliation never redials');
    const response = await originalFetch(url + '/api/communication/native/frost-effects', {
      method: 'POST', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'settle', idempotencyKey: (await db.query('SELECT idempotency_key FROM frost_effects')).rows[0].idempotency_key,
        state: 'failed' }),
    });
    assert.equal(response.status, 403);
    const second = (await tool.execute('prepare-2', { operation: 'prepare', request })).structuredContent;
    await nativeEngine.start(brief.id, brief.revision, callIdentity);
    assert.equal(dispatches, 1, 'Repeating a prepared-call UUID cannot dispatch twice');
    assert.equal((await db.query('SELECT count(*)::int AS count FROM frost_effects')).rows[0].count, 1);
    unavailable = true;
    await assert.rejects(nativeEngine.start(second.id, second.revision, callIdentity));
    assert.equal(dispatches, 1, 'Database failure blocks provider dispatch');
    unavailable = false;
    await effects.begin({ actionId: randomUUID(), idempotencyKey: 'mail-private', taskId: 'owner', tool: 'mail.send', args: {}, guardArgs: {} });
    await effects.attempting('mail-private');
    const unrelated = await originalFetch(url + '/api/communication/native/frost-effects', {
      method: 'POST', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'settle', idempotencyKey: 'mail-private', state: 'succeeded' }),
    });
    assert.equal(unrelated.status, 403, 'The bridge cannot settle an Athena mail effect');
    assert.equal((await effects.get('mail-private')).state, 'attempting');
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
});
test('a retired origin before dispatch cannot dial or automatically replay the reserved call', async () => {
  const frost = { agentId: 'frost', sessionKey: 'agent:frost:fixture', sessionId: 'generation',
    runId: randomUUID(), toolCallId: 'frost-fixture-call' };
  let checks = 0;
  const f = fixture({ identity: frost, callOwner: 'frost', assertCallCurrent: async () => {
    if (++checks === 2) throw new Error('call-session-retired');
  } });
  const brief = await f.engine.prepare(request, frost);
  await assert.rejects(f.start(brief.id, brief.revision, frost), /call-session-retired/);
  assert.equal(f.initiations(), 0);
  assert.equal(await f.store.lookup('dial-lock'), brief.id);
  assert.equal(f.rows.get(brief.id).value.phase, 'dispatching');
  const replay = await f.engine.start(brief.id, brief.revision, frost);
  assert.equal(replay.state, 'unknown');
  assert.equal(f.initiations(), 0);
});
test('Calls contact picker loads all provider pages, chooses an exact number and only drafts or prefills', async () => {
  const dom = fixtureDom();
  const { createCallsWidget } = dom.load('callsWidget.js', ['createCallsWidget']);
  const operations = [], proposals = [];
  const widget = createCallsWidget({ document: dom.document, window: dom.globals.window,
    conversation: () => ({ id: 'conversation' }), propose: text => proposals.push(text),
    fetch: async (url, init) => {
      const body = JSON.parse(init.body); operations.push({ url, ...body });
      let result;
      if (url === '/api/communication/contacts') {
        result = body.operation === 'accounts' ? { accounts: [{ id: 'fixture', label: 'Personal' }, { id: 'broken', label: 'Unavailable account' }] }
          : body.continuation ? { contacts: [{ data: { displayName: 'Garage', phones: [
            { value: '+1 (555) 000-1234', label: 'work' }, { value: '+15550005678', label: 'mobile' }] } }] }
            : { contacts: [{ data: { displayName: 'Local only', phones: [{ value: '0201234567' }] } }], continuation: 'page-2' };
        if (body.accountId === 'broken') return { ok: false, json: async () => ({ message: 'Provider unavailable' }) };
      } else result = body.operation === 'readiness'
        ? { source: 'frost-calls', ready: true, checks: [], capabilities: {} }
        : { source: 'frost-calls', calls: [] };
      return { ok: true, json: async () => result };
    } });
  dom.document.body.append(widget.element); widget.start(); await settle();
  assert.equal(operations.some(row => row.url === '/api/communication/contacts'), false, 'Contacts load only when requested');
  const picker = widget.element.querySelector('.frost-calls-contacts');
  picker.open = true; picker.fire('toggle'); await settle();
  const numbers = widget.element.querySelector('[aria-label="Contact phone number"]');
  assert.equal(numbers.options.length, 3, 'Both phone numbers on the second page are selectable');
  assert.match(picker.textContent, /Incomplete contacts.*Provider unavailable/);
  assert.doesNotMatch(numbers.textContent, /Local only/);
  const mobile = numbers.options.find(option => option.textContent.includes('mobile'));
  const work = numbers.options.find(option => option.textContent.includes('work'));
  numbers.value = mobile.value; numbers.fire('change');
  dom.button(widget.element, 'Create call brief').fire('click');
  assert.equal(widget.element.querySelector('[aria-label="Destination"]').value, 'Garage');
  assert.equal(widget.element.querySelector('[aria-label="Telephone number (international)"]').value, '+15550005678');
  numbers.value = work.value; numbers.fire('change');
  assert.equal(widget.element.querySelector('[aria-label="Telephone number (international)"]').value, '+15550001234');
  const search = widget.element.querySelector('[aria-label="Search contacts for a call"]');
  search.value = 'no match'; search.fire('input');
  assert.equal(numbers.value, work.value, 'The selected destination must stay visible when searching');
  widget.element.querySelector('[aria-label="Call request"]').value = 'Ask about availability';
  widget.element.querySelector('.frost-calls-ask').fire('submit');
  assert.match(proposals[0], /Do not dial yet/);
  assert.match(proposals[0], /"telephoneNumber":"\+15550001234"/);
  assert.equal(operations.some(row => row.operation === 'start' || row.operation === 'prepare'), false);
  widget.stop();
  assert.equal(numbers.options.length, 1, 'Private contacts are cleared when the widget stops');
});
test('Calls polling honors 429 cooldown across refreshes and resumes without retrying actions', async () => {
  const dom = fixtureDom();
  let now = Date.parse('2026-12-28T12:00:00Z');
  dom.globals.Date = class extends Date { static now() { return now; } };
  const { createCallsWidget } = dom.load('callsWidget.js', ['createCallsWidget']);
  const operations = [];
  let throttled = true;
  const widget = createCallsWidget({ document: dom.document, window: dom.globals.window,
    conversation: () => ({ id: 'conversation' }),
    fetch: async (_url, init) => {
      const { operation } = JSON.parse(init.body); operations.push(operation);
      if (throttled) return new Response(JSON.stringify({ error: 'Too many requests' }),
        { status: 429, headers: { 'Retry-After': '45' } });
      return new Response(JSON.stringify(operation === 'readiness'
        ? { source: 'frost-calls', ready: true, checks: [] } : { source: 'frost-calls', calls: [] }));
    } });
  widget.start(); await settle();
  assert.deepEqual(operations, ['readiness']);
  assert.match(widget.element.textContent, /Too many requests/);
  assert.ok([...dom.timers.values()].some(timer => timer.delay === 45000));
  dom.button(widget.element, 'Refresh calls').fire('click');
  widget.conversationChanged(); widget.stop(); widget.start(); await settle();
  assert.deepEqual(operations, ['readiness']);
  throttled = false; now += 45000;
  const timer = [...dom.timers.values()].find(entry => entry.delay === 45000);
  assert.ok(timer); timer.callback(); await settle();
  assert.deepEqual(operations, ['readiness', 'readiness', 'snapshot']);
  assert.ok([...dom.timers.values()].some(entry => entry.delay === 5000));
  widget.stop();
});
test('poll backoff bounds Retry-After and ignores non-429 failures', () => {
  const dom = fixtureDom();
  let now = Date.parse('2026-12-28T12:00:00Z');
  dom.globals.Date = class extends Date { static now() { return now; } };
  const { createPollBackoff } = dom.load('callsWidget.js', ['createPollBackoff']);
  const response = (status, value) => ({ status, headers: { get: () => value } });
  for (const [value, expected] of [['45', 45000], ['Mon, 28 Dec 2026 12:02:00 GMT', 120000],
    [null, 60000], ['invalid', 60000], ['9'.repeat(400), 900000], ['0', 1000]]) {
    const backoff = createPollBackoff();
    backoff.observe(response(429, value));
    assert.equal(backoff.remaining(), expected, String(value));
    now += expected;
    assert.equal(backoff.remaining(), 0, String(value));
    now = Date.parse('2026-12-28T12:00:00Z');
  }
  const backoff = createPollBackoff();
  backoff.observe(response(503, '45'));
  assert.equal(backoff.remaining(), 0);
  backoff.observe(response(429, '45'));
  backoff.observe(response(429, '1'));
  assert.equal(backoff.remaining(), 45000, 'a later response must not shorten the cooldown');
});
test('Calls polling reports other failures and retains its normal interval', async () => {
  const dom = fixtureDom();
  const { createCallsWidget } = dom.load('callsWidget.js', ['createCallsWidget']);
  const widget = createCallsWidget({ document: dom.document, window: dom.globals.window,
    fetch: async () => new Response('unavailable', { status: 503, headers: { 'Retry-After': '120' } }) });
  widget.start(); await settle();
  assert.match(widget.element.textContent, /HTTP 503/);
  assert.ok([...dom.timers.values()].some(timer => timer.delay === 5000));
  widget.stop();
});
test('Calls widget clears a stale owner error after selecting a working conversation', async () => {
  const dom = fixtureDom();
  const { createCallsWidget } = dom.load('callsWidget.js', ['createCallsWidget']);
  let selected = 'wrong';
  const widget = createCallsWidget({ document: dom.document, window: dom.globals.window,
    conversation: () => ({ id: selected }),
    fetch: async (_url, init) => {
      const input = JSON.parse(init.body);
      if (input.operation === 'snapshot' && input.conversationId === 'wrong') return {
        ok: false, status: 409, json: async () => ({ code: 'call-owner-unavailable', message: 'Select the owning agent conversation.' }),
      };
      return { ok: true, json: async () => input.operation === 'readiness'
        ? { source: 'frost-calls', ready: true, checks: [], outboundNumber: '+15******34' }
        : { source: 'frost-calls', calls: [] } };
    } });
  widget.start(); await settle();
  assert.match(widget.element.textContent, /Select the owning agent conversation/);
  assert.equal(widget.element.querySelector('.frost-calls-ask').querySelector('button').disabled, true);
  selected = 'right'; widget.conversationChanged(); await settle();
  assert.doesNotMatch(widget.element.textContent, /Select the owning agent conversation/);
  assert.equal(widget.element.querySelector('.frost-calls-ask').querySelector('button').disabled, false);
  widget.stop();
});
test('Calls contact loading rejects repeated pagination and discards late responses after stopping', async () => {
  const dom = fixtureDom();
  const { createCallsWidget } = dom.load('callsWidget.js', ['createCallsWidget']);
  let release, contactRequests = 0, late = false;
  const widget = createCallsWidget({ document: dom.document, window: dom.globals.window,
    conversation: () => ({ id: '' }),
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      if (url !== '/api/communication/contacts') return { ok: true, json: async () => ({ source: 'frost-calls', ready: true, checks: [] }) };
      contactRequests++;
      if (late) return new Promise(resolve => { release = () => resolve({ ok: true,
        json: async () => ({ accounts: [{ id: 'fixture', label: 'Personal' }] }) }); });
      return { ok: true, json: async () => body.operation === 'accounts'
        ? { accounts: [{ id: 'fixture', label: 'Personal' }] } : { contacts: [], continuation: 'repeated' } };
    } });
  widget.start(); await settle();
  const picker = widget.element.querySelector('.frost-calls-contacts');
  picker.open = true; picker.fire('toggle'); await settle();
  assert.equal(contactRequests, 3, 'A repeated continuation must stop instead of looping');
  assert.match(picker.textContent, /Incomplete contacts.*pagination is incomplete/);
  late = true; dom.button(widget.element, 'Refresh contacts').fire('click'); await settle();
  const requestsBeforeStop = contactRequests;
  widget.stop(); release(); await settle();
  assert.equal(contactRequests, requestsBeforeStop, 'Late account responses must not start provider reads');
  assert.equal(widget.element.querySelector('[aria-label="Contact phone number"]').options.length, 1);
});
test('Calls widget renders review/live/results and authorizes no dial during mount, polling or follow-up', async () => {
  const dom = fixtureDom();
  const createElement = dom.document.createElement;
  dom.document.createElement = tag => { const item = createElement(tag); item.style = { setProperty() {} }; return item; };
  const { createCallsWidget, calendarFile } = dom.load('callsWidget.js', ['createCallsWidget', 'calendarFile']);
  const f = fixture(); const prepared = await f.engine.prepare(request, identity);
  let snapshot = { source: 'frost-calls', calls: [prepared] };
  const operations = [];
  const widget = createCallsWidget({ document: dom.document, window: dom.globals.window,
    conversation: () => ({ id: randomUUID() }),
    fetch: async (_url, init) => {
      const input = JSON.parse(init.body); operations.push(input.operation);
      return { ok: true, json: async () => input.operation === 'readiness'
        ? { source: 'frost-calls', ready: true, checks: [], outboundNumber: '+15******34', capabilities: { steer: true } }
        : input.operation === 'start' ? { source: 'frost-calls', ...prepared, callId: f.callId } : snapshot };
    } });
  const chrome = dom.document.createElement('div'); chrome.className = 'frost-cc-widget-controls';
  const remove = dom.document.createElement('button'); remove.className = 'frost-cc-widget-control';
  remove.setAttribute('aria-label', 'Remove widget'); chrome.append(remove); widget.element.append(chrome);
  dom.document.body.append(widget.element); widget.start();
  assert.equal(remove.disabled, false, 'polling must never disable shared widget chrome');
  await settle();
  assert.equal(widget.element.querySelector('.frost-cc-title').textContent, 'Calls');
  assert.equal(widget.element.querySelectorAll('.frost-cc-widget-controls').length, 1);
  assert.match(widget.element.textContent, /Ask Frost to make a call/);
  assert.match(widget.element.textContent, /Fixture garage/);
  assert.equal(operations.includes('start'), false);
  const start = dom.button(widget.element, 'Start call');
  assert.ok(start); assert.equal(start.disabled, false);
  start.fire('click'); await settle();
  assert.equal(operations.filter(operation => operation === 'start').length, 1);
  widget.stop();
  assert.equal(calendarFile({ ...prepared, report: { outcome: 'completed', summary: 'Booked' } }), null);
  const calendar = calendarFile({ ...prepared, report: { outcome: 'completed', summary: 'Confirmed',
    calendarStart: '2026-12-01T19:00:00+01:00', calendarEnd: '2026-12-01T20:00:00+01:00' } });
  assert.match(calendar, /DTSTART:20261201T180000Z/); assert.doesNotMatch(calendar, /BEGIN:VEVENT\r?\n.*BEGIN:VEVENT/s);
});
test('Calls widget has no owner-test shortcut and retains the ordinary brief flow', async () => {
  const dom = fixtureDom();
  const { createCallsWidget } = dom.load('callsWidget.js', ['createCallsWidget']);
  const operations = [];
  const widget = createCallsWidget({ document: dom.document, window: dom.globals.window,
    conversation: () => ({ id: 'frost-conversation' }),
    fetch: async (_url, init) => {
      const input = JSON.parse(init.body); operations.push(input.operation);
      if (input.operation === 'readiness') return { ok: true, json: async () => ({
        source: 'frost-calls', ready: true, checks: [],
        outboundNumber: '+15******34', capabilities: {}, note: '',
      }) };
      return { ok: true, json: async () => ({ source: 'frost-calls', calls: [] }) };
    } });
  widget.start(); await settle();
  assert.equal(dom.button(widget.element, 'Prepare owner test call to ***049'), null);
  assert.deepEqual(operations, ['readiness', 'snapshot']);
  assert.match(widget.element.textContent, /Ask Frost/);
  widget.stop();
});
test('both Frost entry points load versioned Calls styles and the native companion is opt-in', () => {
  const root = path.join(__dirname, '..');
  for (const file of ['public/index.html', 'public/frost/index.html']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(source, /frost-calls.css\?v=\d+/); assert.match(source, /Frost.js\?v=\d+/);
  }
  const template = JSON.parse(fs.readFileSync(path.join(root, 'config/frost-calls.patch.json')));
  assert.equal(template.plugins.entries['voice-call'].config.agentId, 'nexus');
  assert.equal(template.plugins.entries['voice-call'].config.streaming.enabled, false);
  assert.equal(template.plugins.entries['voice-call'].config.twilio.record, false);
  assert.deepEqual(template.plugins.entries['snfx-calls'].config.allowedNumbers, []);
  assert.equal(Object.hasOwn(template.plugins.entries['snfx-calls'].config, 'ownerTestNumbers'), false);
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /COPY integrations\/openclaw\/snfx-calls\/ \.\/integrations\/openclaw\/snfx-calls\//,
    'the app adapter imports the bundled request validator and must ship it');
});
