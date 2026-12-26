'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { validateRequest, toBrief, allowDestination } = require('../integrations/openclaw/snfx-calls/request.cjs');
const { createCallEngine, deliveredMessages, projectReport } = require('../integrations/openclaw/snfx-calls/engine.cjs');
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
const { createFrostCallsRouter, projectCallReceipt } = require('../lib/frostCalls');
const { createFrostWidgetCallApprovalRouter } = require('../lib/frostWidgetCallApproval');
const { effectKey } = require('../integrations/openclaw/snfx-calls/effect-key.cjs');
const { reconcileTwilioCall, readTwilioCallEvidence } = require('../integrations/openclaw/snfx-calls/twilioReconciliation.cjs');

const identity = { agentId: 'main', sessionKey: 'agent:main:fixture', sessionId: 'fixture-session' };
const request = { objective: 'Ask about appointment availability', destinationName: 'Fixture garage',
  telephoneNumber: '+15550001234', category: 'availability',
  openingMessage: 'Hello, I am Frost, an AI assistant. May I ask about appointments?' };

test('owner widget call decisions recheck the complete prepared action and native generation', async () => {
  const conversationId = randomUUID(), id = randomUUID(), revision = 'a'.repeat(64);
  const nativeSession = { agentId: 'nexus', sessionKey: 'agent:nexus:fixture', sessionId: 'generation-one' };
  let describedId = nativeSession.sessionId, retireDuringDetail = false, call = { source: 'frost-calls', operation: 'detail', id, revision,
    request, phase: 'prepared', state: 'prepared', terminal: false, callId: null, ledger: null };
  let issued = 0, calls = [], language = 'en';
  const receipts = {
    async authorize(req) { if (!req.session?.owner) throw Object.assign(new Error('owner'), { code: 'widget-owner-required' }); },
    async issue(req, action, origin, options) {
      issued++; assert.equal(req.sessionID, 'owner-session');
      assert.equal(options.expectedSessionHash.length, 64); assert.ok(options.notAfter > Date.now());
      assert.deepEqual(origin, { widget: 'calls', conversationId, revision, nativeSession });
      assert.equal(action.actionId, id);
      assert.equal(action.idempotencyKey, effectKey({ taskId: id, step: 'voicecall.initiate', args: action.args }));
      assert.equal(action.args.to, request.telephoneNumber);
      assert.equal(action.args.message, request.openingMessage);
      assert.deepEqual(action.args.brief, toBrief(validateRequest(request)));
      return { id: randomUUID(), token: 'fixture' };
    },
  };
  const router = createFrostWidgetCallApprovalRouter({ enabled: () => true, receipts,
    resolveLanguage: async (owner, selected) => {
      assert.equal(owner, 'owner'); assert.equal(selected, conversationId);
      if (language === 'error') throw new Error('history unavailable');
      return language;
    },
    readConversation: async (owner, selected) => owner === 'owner' && selected === conversationId
      ? { mode: 'agent', provider: 'openclaw', native_agent_id: nativeSession.agentId,
        native_session_key: nativeSession.sessionKey, native_session_id: nativeSession.sessionId } : null,
    connect: async () => ({ methods: ['snfx.calls.execute'],
      async request(method, params) {
        calls.push({ method, params });
        if (method === 'sessions.describe') return { session: { key: params.key, sessionId: describedId } };
        assert.equal(params.operation, 'detail');
        if (retireDuringDetail) describedId = 'generation-two';
        return structuredClone(call);
      },
      async stop() {},
    }),
  });
  const post = (url, body, sessionID = 'owner-session', owner = true) => new Promise((resolve, reject) => {
    const res = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; },
      json(value) { resolve({ status: this.statusCode, body: value }); } };
    router.handle({ method: 'POST', url, sessionID, session: { username: 'owner', owner }, body }, res,
      error => reject(error || new Error('Review route did not respond')));
  });
  const input = { conversationId, id, revision };
  const createReview = async () => {
    const result = await post('/review', input);
    assert.equal(result.status, 200); assert.equal(result.body.receiptExecutionAvailable, false);
    assert.equal(result.body.language, language);
    assert.equal(result.body.action.args.to, request.telephoneNumber);
    return result.body.reviewId;
  };
  assert.equal((await post('/review', { ...input, action: { to: 'forged' } })).status, 400);
  assert.equal((await post('/review', { ...input, language: 'nl' })).status, 400);
  assert.equal((await post('/review', input, 'owner-session', false)).status, 403);
  language = 'error';
  assert.equal((await post('/review', input)).status, 503);
  language = 'fr';
  assert.equal((await post('/review', input)).status, 503);
  language = 'nl';
  await createReview();
  language = null;
  await createReview();
  language = 'en';
  const first = await createReview();
  assert.equal((await post('/decision', { reviewId: first }, 'other-session')).status, 403);
  assert.equal((await post('/decision', { reviewId: first, action: {} })).status, 400);
  call = { ...call, request: { ...request, objective: 'Changed objective' } };
  assert.equal((await post('/decision', { reviewId: first })).status, 409);
  assert.equal((await post('/decision', { reviewId: first })).status, 409);
  call = { ...call, request };
  const second = await createReview();
  describedId = 'generation-two';
  assert.equal((await post('/decision', { reviewId: second })).status, 409);
  describedId = nativeSession.sessionId;
  retireDuringDetail = true;
  assert.equal((await post('/review', input)).status, 409);
  retireDuringDetail = false;
  describedId = nativeSession.sessionId;
  const third = await createReview();
  const concurrent = await Promise.all([post('/decision', { reviewId: third }), post('/decision', { reviewId: third })]);
  assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 409]);
  assert.equal(concurrent.find(result => result.status === 200).body.receiptExecutionAvailable, false);
  assert.equal(issued, 1);
  assert.ok(calls.every(({ method, params }) => method === 'sessions.describe' || params.operation === 'detail'));
});

test('Calls approval HTTP mount requires authentication and the production CSRF guard', async () => {
  const express = require('express');
  const { requireAuth } = require('../lib/sessionGuard');
  const serverSource = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  assert.match(serverSource, /app\.use\('\/api\/frost\/calls\/approval', requireAuth, verifyCsrfUnsafe, createAdministratorGuard/);
  const start = serverSource.indexOf('function verifyCsrfUnsafe(');
  const end = serverSource.indexOf('\n}', serverSource.indexOf('function verifyCsrf(', start)) + 2;
  assert.ok(start > 0 && end > start);
  const csrf = new Function('crypto', 'CSRF_SAFE_METHODS', serverSource.slice(start, end) + ';return verifyCsrfUnsafe;')(
    require('node:crypto'), new Set(['GET', 'HEAD', 'OPTIONS']));
  let gatewayRequests = 0;
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => {
    req.sessionID = 'session';
    req.session = req.headers['x-fixture-auth'] ? { authenticated: true, username: 'owner', csrfToken: 'fixture-csrf' } : {};
    next();
  });
  app.use('/approval', requireAuth, csrf, createFrostWidgetCallApprovalRouter({
    enabled: () => true, receipts: { async authorize() {}, async issue() {} },
    readConversation: async () => { gatewayRequests++; return null; },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/approval/review`;
    const body = JSON.stringify({ conversationId: randomUUID(), id: randomUUID(), revision: 'a'.repeat(64) });
    const post = headers => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
    assert.equal((await post({ 'x-csrf-token': 'fixture-csrf' })).status, 401);
    assert.equal((await post({ 'x-fixture-auth': 'yes' })).status, 403);
    assert.equal(gatewayRequests, 0);
    assert.equal((await post({ 'x-fixture-auth': 'yes', 'x-csrf-token': 'fixture-csrf' })).status, 409);
    assert.equal(gatewayRequests, 1);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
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
  let activeCalls = []; let callState = 'active'; let statusOverrides = {};
  const callId = randomUUID();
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
      assert.equal(params.mode, 'conversation'); assert.equal(params.requesterSessionKey, callIdentity.sessionKey);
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
  const reconcileCall = async row => options.reconcileEvidence === false ? null : row.callId
    ? { confirmed: true, externalRef: row.callId, state: 'succeeded' }
    : options.reconcileEvidence || null;
  const build = () => createCallEngine({ store, effects: null, reconcileCall, config, rpc, readiness: async () => ({ ready: !options.notReady }),
    historyAgentId: options.callOwner, assertCallCurrent: options.assertCallCurrent,
    summarize: async () => { summaries++; return { outcome: 'unavailable', summary: 'No appointments were offered.' }; },
    consulting: () => !!options.consulting });
  return { engine: build(), build, store, rows, callId, config, engineRpc: rpc, initiations: () => initiations, summaries: () => summaries,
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
test('concurrent starts admit exactly one dial and later replay reads the receipt', async () => {
  const f = fixture();
  const brief = await f.engine.prepare(request, identity);
  const results = await Promise.allSettled([f.engine.start(brief.id, brief.revision, identity),
    f.engine.start(brief.id, brief.revision, identity)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(f.initiations(), 1);
  const replay = await f.engine.start(brief.id, brief.revision, identity);
  assert.equal(replay.callId, f.callId); assert.equal(f.initiations(), 1);
  assert.equal(await f.store.lookup('dial-lock'), undefined);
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
  await assert.rejects(engine.start(first.id, first.revision, identity), /lost receipt/);
  const original = [...rows.values()].find(row => row.action_id === first.id);
  assert.equal(original.state, 'unknown');
  original.state = 'failed';
  const second = await engine.prepare(request, identity);
  await assert.rejects(engine.start(second.id, second.revision, identity), /reserved or unresolved/);
  assert.equal(await f.store.lookup('dial-lock'), first.id, 'A terminal state without a manual receipt cannot release the lock');
  original.manual_resolution = 'failed';
  assert.equal(dispatches, 1, 'Recording the decision must not dispatch');
  const third = await engine.prepare(request, identity);
  await engine.start(third.id, third.revision, identity);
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
  await engine.start(first.id, first.revision, identity);
  const original = [...rows.values()].find(row => row.action_id === first.id);
  original.state = 'failed'; original.manual_resolution = 'failed';
  const next = await engine.prepare(request, identity);
  await engine.start(next.id, next.revision, identity);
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
  await assert.rejects(ready.engine.start(a.id, a.revision, identity), /active phone call/);
  ready.setActive([]);
  await ready.engine.start(a.id, a.revision, identity);
  const b = await ready.engine.prepare(request, identity); await ready.engine.start(b.id, b.revision, identity);
  const c = await ready.engine.prepare(request, identity);
  await assert.rejects(ready.engine.start(c.id, c.revision, identity), /hourly/);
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
  await assert.rejects(f.engine.start(brief.id, brief.revision, identity), /connection lost/);
  const restarted = f.build();
  const current = await restarted.start(brief.id, brief.revision, identity);
  assert.equal(current.state, 'unknown'); assert.equal(f.initiations(), 1);
  assert.equal(f.rows.get(brief.id).ttlMs, undefined, 'unresolved ownership must not expire behind the permanent dial lock');
  const another = await restarted.prepare(request, identity);
  await assert.rejects(restarted.start(another.id, another.revision, identity), /unresolved/);
  assert.equal(f.initiations(), 1);
  await assert.rejects(restarted.reconcile(brief.id, brief.revision, identity), /unique confirmed Call SID/);
  assert.equal(await f.store.lookup('dial-lock'), brief.id);
  assert.equal(f.initiations(), 1, 'unconfirmed reconciliation never initiates another call');
  const confirmed = fixture({ lostReceipt: true,
    reconcileEvidence: { confirmed: true, externalRef: 'CA' + 'a'.repeat(32), state: 'succeeded' } });
  const confirmedBrief = await confirmed.engine.prepare(request, identity);
  await assert.rejects(confirmed.engine.start(confirmedBrief.id, confirmedBrief.revision, identity), /connection lost/);
  const settled = await confirmed.build().reconcile(confirmedBrief.id, confirmedBrief.revision, identity);
  assert.equal(settled.phase, 'reconciled');
  assert.equal(await confirmed.store.lookup('dial-lock'), undefined);
  assert.equal(confirmed.initiations(), 1, 'a confirmed reconciliation may settle without redial');
});
test('native completion is not booking success; matching stock reports alone supply bounded outcomes', async () => {
  const f = fixture({ noReport: true }); const brief = await f.engine.prepare(request, identity);
  await f.engine.start(brief.id, brief.revision, identity); f.setState('completed');
  const ended = await f.engine.detail(brief.id, identity);
  assert.equal(ended.report, null); assert.equal(ended.fallbackOutcome, 'follow-up-needed'); assert.equal(f.summaries(), 0);
  const g = fixture(); const prepared = await g.engine.prepare(request, identity);
  await g.engine.start(prepared.id, prepared.revision, identity); g.setState('completed');
  const report = await g.engine.detail(prepared.id, identity);
  assert.equal(report.report.outcome, 'unavailable');
  assert.deepEqual(report.transcript, ['Assistant: Hello.', 'Callee: Nothing available.']);
  await g.engine.detail(prepared.id, identity); assert.equal(g.summaries(), 1, 'no repeated inference per completed call');
  const h = fixture({ wrongHistoryIdentity: true }); const other = await h.engine.prepare(request, identity);
  await h.engine.start(other.id, other.revision, identity); h.setState('completed');
  await assert.rejects(h.engine.detail(other.id, identity), /different native session/);
});
test('actual consult state is projected without internal content; failed hang-up stays unconfirmed', async () => {
  const f = fixture({ consulting: true, endFailure: true }); const brief = await f.engine.prepare(request, identity);
  const live = await f.engine.start(brief.id, brief.revision, identity);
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
      'isBlockedHostnameOrIp', 'requests', 'engines', 'twilioReconciliation', source)(value => value,
      async () => ({ ok: false, error: { code: 'UNAVAILABLE', message } }),
      async () => ({ provider: {} }), () => false,
      require('../integrations/openclaw/snfx-calls/request.cjs'), { createCallEngine },
      require('../integrations/openclaw/snfx-calls/twilioReconciliation.cjs'));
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
    const plugin = new Function('definePluginEntry', 'dispatchGatewayMethod', 'requests', 'engines', source)(
      value => value,
      async name => name === 'sessions.describe'
        ? { ok: true, payload: { session: { key: identity.sessionKey, sessionId: identity.sessionId } } }
        : { ok: false, error: failure },
      require('../integrations/openclaw/snfx-calls/request.cjs'),
      { createCallEngine: ({ rpc }) => ({ snapshot: async () => rpc(method, {}) }) });
    plugin.register({
      pluginConfig: {}, logger: { warn: value => warnings.push(value) }, on() {}, registerTool() {},
      registerGatewayMethod(name, handler) { if (name === 'snfx.calls.execute') execute = handler; },
      runtime: { config: { current: () => ({ plugins: { entries: { 'voice-call': {
        config: { agentId: identity.agentId },
      } } } }) }, state: { openKeyedStoreV2: () => ({}) } },
    });
    await execute({ params: { operation: 'snapshot', identity },
      client: { connect: { role: 'operator', scopes: ['operator.write'] } },
      hasCurrentClientAuthority: () => true, respond() {} });
    assert.ok(warnings.includes(`Frost Calls native read failed: ${expected}`));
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
test('Calls widget binds NEXUS conversation operations to the configured native agent', async () => {
  const conversationId = randomUUID(), sessionId = randomUUID(), sessionKey = 'agent:nexus:calls-widget-fixture';
  const callId = randomUUID(), revision = 'a'.repeat(64);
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
      methods: ['sessions.describe', 'snfx.calls.execute'],
      async request(method, params) {
        if (method === 'sessions.describe') return { session: { key: params.key, sessionId } };
        requests.push({ method, params });
        if (params.operation === 'snapshot') return { source: 'frost-calls', operation: 'snapshot', calls: [] };
        return { source: 'frost-calls', operation: params.operation, id: callId,
          revision, request, state: params.operation === 'start' ? 'initiated' : 'prepared', terminal: false };
      },
      async stop() {},
    }),
    onError() {},
  });
  for (const body of [
    { operation: 'snapshot', conversationId },
    { operation: 'prepare', conversationId, request },
    { operation: 'start', conversationId, id: callId, revision },
  ]) {
    const result = await new Promise((resolve, reject) => {
      const res = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; },
        json(value) { resolve({ status: this.statusCode, body: value }); } };
      router.handle({ method: 'POST', url: '/', session: { username: 'owner' }, body }, res,
        error => reject(error || new Error('The Calls route did not respond')));
    });
    assert.equal(result.status, 200);
  }
  assert.equal(requests.length, 3);
  assert.ok(requests.every(({ method }) => method === 'snfx.calls.execute'));
  assert.ok(requests.every(({ params }) => params.identity.agentId === 'nexus'
    && params.identity.sessionKey === sessionKey && params.identity.sessionId === sessionId));
  assert.deepEqual(requests[2].params, {
    identity: { agentId: 'nexus', sessionKey, sessionId }, operation: 'start', id: callId, revision,
  });
});
test('Frost widget starts through operator admission while the model tool cannot start a call', async () => {
  const identity = { agentId: 'frost', sessionKey: 'agent:frost:fixture', sessionId: 'frost-session' };
  const source = fs.readFileSync(path.join(__dirname, '../integrations/openclaw/snfx-calls/index.mjs'), 'utf8')
    .replace(/^import .+;\r?$/gm, '').replace('export default definePluginEntry(', 'return definePluginEntry(').replace(/^export /gm, '');
  const requests = require('../integrations/openclaw/snfx-calls/request.cjs');
  const f = fixture({ identity, callOwner: 'frost' }); let factory, execute, getReadiness;
  const originalFetch = globalThis.fetch;
  const effectRows = new Map();
  globalThis.fetch = async (_target, options) => {
    const input = JSON.parse(options.body);
    let effect = effectRows.get(input.idempotencyKey);
    if (input.operation === 'begin') {
      effect = { action_id: input.actionId, idempotency_key: input.idempotencyKey, tool: input.tool,
        state: 'intended', external_ref: null, manual_resolution: null };
    } else if (input.operation === 'attempting') effect = { ...effect, state: 'attempting' };
    else if (input.operation === 'settle') effect = { ...effect, state: input.state,
      external_ref: input.externalRef || effect.external_ref };
    effectRows.set(input.idempotencyKey, effect);
    return { ok: true, json: async () => ({ source: 'frost-effects', effect }) };
  };
  const calls = [];
  let current = true, retiredSession = false, retireDuringRead = false;
  const plugin = new Function('definePluginEntry', 'dispatchGatewayMethod', 'resolveConfiguredRealtimeVoiceProviderAsync',
    'isBlockedHostnameOrIp', 'requests', 'engines', 'callGatewayTool', 'twilioReconciliation', source)(value => value,
    async (method, params) => ({ ok: true, payload: method === 'sessions.describe'
      ? { session: { key: params.key, sessionId: retiredSession ? 'retired' : identity.sessionId } }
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
        return { session: { key: identity.sessionKey, sessionId: retiredSession ? 'retired' : identity.sessionId } };
      }
      return f.engineRpc(method, params);
    }, require('../integrations/openclaw/snfx-calls/twilioReconciliation.cjs'));
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/frost-calls.patch.json'), 'utf8'));
  Object.assign(config.plugins.entries['voice-call'].config, { agentId: 'nexus', fromNumber: request.telephoneNumber });
  plugin.register({
    pluginConfig: { ...f.config, effectsBaseUrl: 'https://athena.fixture', effectsBearer: 'b'.repeat(43) },
    logger: { warn() {} },
    on() {}, registerGatewayMethod(name, handler) {
      if (name === 'snfx.calls.execute') execute = handler;
      if (name === 'snfx.calls.readiness') getReadiness = handler;
    },
    registerTool(value) { factory = value.create; },
    runtime: { config: { current: () => config },
      state: { openKeyedStoreV2: (_options, authority) => { authority.assertCurrent(); return f.store; } },
      gateway: { request: async () => { throw new Error('external plugin Gateway API rejects snfx-calls'); } },
      subagent: { complete: async () => { throw new Error('no extraction is needed to prepare a brief'); } } },
  });
  const tool = factory({ ...identity, assertInvocationCurrent() { if (!current) throw new Error('retired invocation'); } });
  const result = await tool.execute('fixture', { operation: 'prepare', request });
  assert.equal(result.structuredContent.request.telephoneNumber, request.telephoneNumber);
  assert.equal(f.initiations(), 0);
  let readiness;
  await getReadiness({ respond(ok, result) { assert.equal(ok, true); readiness = result; } });
  assert.equal(readiness.ready, false);
  assert.equal(readiness.checks.find(check => check.id === 'report-generation').ok, false);
  let blocked;
  await execute({ params: { operation: 'start', identity, id: result.structuredContent.id,
    revision: result.structuredContent.revision },
  client: { connect: { role: 'operator', scopes: ['operator.write'] } }, hasCurrentClientAuthority: () => true,
  respond(ok, payload, error) { blocked = { ok, payload, error }; } });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.message, 'call-report-binding-unavailable');
  assert.equal(f.initiations(), 0);
  const unrelated = factory({ agentId: 'grid', sessionKey: 'agent:grid:fixture', sessionId: 'other',
    assertInvocationCurrent() {} });
  await assert.rejects(unrelated.execute('unrelated', { operation: 'prepare', request }), /authorized call conversation/);
  assert.equal((await tool.execute('fixture-snapshot', { operation: 'snapshot' })).structuredContent.calls.length, 1);
  assert.deepEqual(tool.parameters.properties.operation.enum, ['prepare', 'snapshot']);
  await assert.rejects(tool.execute('fixture-start', { operation: 'start',
    id: result.structuredContent.id, revision: result.structuredContent.revision }), /only prepare or inspect/);
  await assert.rejects(tool.execute('fixture-extra', { operation: 'snapshot', request }), /only prepare or inspect/);
  assert.equal(f.initiations(), 0);
  assert.ok(!calls.includes('voicecall.initiate'));
  config.plugins.entries['voice-call'].config.agentId = 'frost';
  await getReadiness({ respond(ok, result) { assert.equal(ok, true); readiness = result; } });
  assert.equal(readiness.ready, true);
  const conversationId = randomUUID();
  const router = createFrostCallsRouter({
    enabled: () => true,
    readConversation: async (owner, id) => {
      assert.equal(owner, 'owner'); assert.equal(id, conversationId);
      return { mode: 'agent', provider: 'openclaw', native_agent_id: identity.agentId,
        native_session_key: identity.sessionKey, native_session_id: identity.sessionId };
    },
    connect: async () => ({
      methods: ['sessions.describe', 'snfx.calls.execute'],
      async request(method, params) {
        if (method === 'sessions.describe') return { session: { key: params.key, sessionId: identity.sessionId } };
        return new Promise((resolve, reject) => {
          void execute({ params, client: { connect: { role: 'operator', scopes: ['operator.write'] } },
            hasCurrentClientAuthority: () => true,
            respond(ok, payload, error) { if (ok) resolve(payload); else reject(new Error(error.message)); } });
        });
      },
      async stop() {},
    }),
    onError() {},
  });
  const route = body => new Promise((resolve, reject) => {
    const res = { statusCode: 200, set() { return this; }, status(code) { this.statusCode = code; return this; },
      json(value) { resolve({ status: this.statusCode, body: value }); } };
    router.handle({ method: 'POST', url: '/', session: { username: 'owner' }, body: { conversationId, ...body } }, res,
      error => reject(error || new Error('The Calls route did not respond')));
  });
  const prepared = await route({ operation: 'prepare', request });
  assert.equal(prepared.status, 200);
  const started = await route({ operation: 'start', id: prepared.body.id, revision: prepared.body.revision });
  assert.equal(started.status, 200);
  assert.equal(started.body.callId, f.callId);
  assert.equal(f.initiations(), 1);
  assert.equal([...effectRows.values()].find(effect => effect.action_id === prepared.body.id)?.state, 'attempting');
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
  const db = new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, '../migrate/015_frost_effects.sql'), 'utf8'));
  let unavailable = false;
  const effects = createFrostEffectsStore(() => ({ query: (...args) => {
    if (unavailable) throw new Error('isolated database unavailable');
    return db.query(...args);
  } }));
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
  let twilioStatus = 'in-progress', twilioReads = 0, dispatches = 0, factory, execute, nativeEngine;
  const f = fixture();
  const voice = { fromNumber: '+15550005678', twilio: { accountSid: 'AC' + 'a'.repeat(32), authToken: 'fixture' } };
  globalThis.fetch = async (target, options) => {
    if (String(target).startsWith('https://api.twilio.com/')) {
      twilioReads++;
      assert.ok(String(target).endsWith(`/Calls/${sid}.json`), 'Only exact SID lookups are allowed');
      return new Response(JSON.stringify({ sid, status: twilioStatus }), { status: 200 });
    }
    assert(String(target).startsWith(url), 'No external network is permitted in this test');
    return originalFetch(target, options);
  };
  try {
    const source = fs.readFileSync(path.join(__dirname, '../integrations/openclaw/snfx-calls/index.mjs'), 'utf8')
      .replace(/^import .+;\r?$/gm, '').replace('export default definePluginEntry(', 'return definePluginEntry(').replace(/^export /gm, '');
    const call = async (method, _options, params) => {
      if (method === 'sessions.describe') return { session: { key: identity.sessionKey, sessionId: identity.sessionId } };
      if (method === 'voicecall.initiate') {
        const result = await db.query('SELECT state, attempt_count FROM frost_effects');
        assert.deepEqual(result.rows.map(row => [row.state, row.attempt_count]), [['attempting', 1]]);
        dispatches++;
      }
      return f.engineRpc(method, params);
    };
    const plugin = new Function('definePluginEntry', 'dispatchGatewayMethod', 'resolveConfiguredRealtimeVoiceProviderAsync',
      'isBlockedHostnameOrIp', 'requests', 'engines', 'callGatewayTool', 'twilioReconciliation', 'effectKeys', source)(
      value => value, async (method, params) => ({ ok: true, payload: await call(method, null, params) }),
      async () => ({ provider: {} }), () => false, require('../integrations/openclaw/snfx-calls/request.cjs'),
      { createCallEngine(options) { nativeEngine = createCallEngine(options); return nativeEngine; } },
      call, require('../integrations/openclaw/snfx-calls/twilioReconciliation.cjs'),
      require('../integrations/openclaw/snfx-calls/effect-key.cjs'));
    const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/frost-calls.patch.json'), 'utf8'));
    Object.assign(config.plugins.entries['voice-call'].config, voice, { agentId: identity.agentId });
    plugin.register({ pluginConfig: { ...f.config, effectsBaseUrl: url, effectsBearer: bearer },
      logger: { warn() {} }, on() {}, registerTool(value) { factory = value.create; },
      registerGatewayMethod(name, handler) {
        if (name === 'snfx.calls.execute') execute = handler;
        if (name === 'snfx.calls.effectEvidence') evidenceHandler = handler;
      },
      runtime: { config: { current: () => config }, state: { openKeyedStoreV2: () => f.store } } });
    const tool = factory({ ...identity, assertInvocationCurrent() {} });
    const brief = (await tool.execute('prepare', { operation: 'prepare', request })).structuredContent;
    const start = async (current, overrides = {}) => {
      let result;
      await execute({ params: { operation: 'start', identity, id: current.id, revision: current.revision, ...overrides.params },
        client: overrides.client || { connect: { role: 'operator', scopes: ['operator.write'] } },
        hasCurrentClientAuthority: () => overrides.current !== false, respond(ok, payload, error) { result = { ok, payload, error }; } });
      return result;
    };
    assert.equal((await start(brief, { client: { connect: { role: 'operator', scopes: ['operator.read'] } } })).ok, false);
    assert.equal((await start(brief, { params: { revision: 'a'.repeat(64) } })).ok, false);
    assert.equal((await start(brief, { params: { identity: { ...identity, sessionId: randomUUID() } } })).ok, false);
    assert.equal((await start(brief, { params: { identity: { agentId: 'grid', sessionKey: 'agent:grid:fixture', sessionId: 'other' } } })).ok, false);
    assert.equal((await start(brief, { current: false })).ok, false);
    assert.equal(dispatches, 0, 'Unscoped, stale and wrong-session starts cannot dial');
    const startedResult = await start(brief);
    assert.equal(startedResult.ok, true);
    const started = startedResult.payload;
    assert.deepEqual(started.ledger, { actionId: brief.id,
      idempotencyKey: (await db.query('SELECT idempotency_key FROM frost_effects')).rows[0].idempotency_key,
      state: 'attempting', externalRef: null, manualResolution: null });
    const nativeStatus = { provider: 'twilio', direction: 'outbound', providerCallId: sid };
    f.setStatusOverrides(nativeStatus);
    assert.equal(dispatches, 1);
    const invocationRow = (await db.query('SELECT task_id, tool_call_id FROM frost_effects')).rows[0];
    assert.deepEqual(invocationRow, { task_id: brief.id, tool_call_id: null });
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
      await execute({ params: { operation: 'reconcile', identity, id: brief.id, revision: brief.revision,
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
    const retryReceipt = await nativeEngine.start(brief.id, brief.revision, identity);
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
    await nativeEngine.start(brief.id, brief.revision, identity);
    assert.equal(dispatches, 1, 'Repeating a prepared-call UUID cannot dispatch twice');
    assert.equal((await db.query('SELECT count(*)::int AS count FROM frost_effects')).rows[0].count, 1);
    unavailable = true;
    await assert.rejects(nativeEngine.start(second.id, second.revision, identity));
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
  const frost = { agentId: 'frost', sessionKey: 'agent:frost:fixture', sessionId: 'generation' };
  let checks = 0;
  const f = fixture({ identity: frost, callOwner: 'nexus', assertCallCurrent: async () => {
    if (++checks === 2) throw new Error('call-session-retired');
  } });
  const brief = await f.engine.prepare(request, frost);
  await assert.rejects(f.engine.start(brief.id, brief.revision, frost), /call-session-retired/);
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
test('both Frost entry points load versioned Calls styles and the native companion is opt-in', () => {
  const root = path.join(__dirname, '..');
  for (const file of ['public/index.html', 'public/frost/index.html']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(source, /frost-calls.css\?v=\d+/); assert.match(source, /Frost.js\?v=\d+/);
  }
  const template = JSON.parse(fs.readFileSync(path.join(root, 'config/frost-calls.patch.json')));
  assert.equal(template.plugins.entries['voice-call'].config.streaming.enabled, false);
  assert.equal(template.plugins.entries['voice-call'].config.twilio.record, false);
  assert.deepEqual(template.plugins.entries['snfx-calls'].config.allowedNumbers, []);
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /COPY integrations\/openclaw\/snfx-calls\/ \.\/integrations\/openclaw\/snfx-calls\//,
    'the app adapter imports the bundled request validator and must ship it');
});
