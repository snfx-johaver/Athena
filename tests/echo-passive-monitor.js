'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { createGridFindingsRouter, normalizeFinding } = require('../lib/gridFindings');

const sourcePath = path.join(__dirname, '..', 'public', 'js', 'frost', 'echoMonitor.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const frost = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js'), 'utf8');
const voice = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js'), 'utf8');
const personas = require('../integrations/openclaw/frost-core/personas.cjs');
const contracts = require('../integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json');
const { operationFor } = require('../lib/agentExecutionContracts');
const { pathToFileURL } = require('url');
const session = require('express-session');
const sessionGuard = require('../lib/sessionGuard');
const { createAccountSessionGate } = require('../lib/adminAccounts');
const { createGridServiceSessions } = require('../lib/gridServiceSession');

const context = { globalThis: null, moduleValue: null, crypto };
context.globalThis = context;
vm.createContext(context);
vm.runInContext(source.replace('export function createEchoMonitor', 'function createEchoMonitor')
  + '\nmoduleValue = createEchoMonitor;', context);
const createEchoMonitor = context.moduleValue;

function harness(fetchImpl, defer, logger = { log() {}, warn() {} }) {
  const monitor = createEchoMonitor({
    fetchImpl, defer, logger,
  });
  return monitor;
}

async function drain() {
  await new Promise(resolve => setImmediate(resolve));
}

async function gridToolHarness(options = {}) {
  const { registerGridFindingTool } = await import(pathToFileURL(path.join(
    __dirname, '..', 'integrations', 'openclaw', 'snfx-board-publisher', 'task-tools.mjs'
  )).href);
  let definition, verifyHandler;
  const requests = [], logs = [];
  const trustedDeviceId = 'a'.repeat(64);
  const runId = crypto.randomUUID();
  const context = {
    agentId: 'echo', sessionKey: 'agent:echo:fixture', sessionId: crypto.randomUUID(),
    assertInvocationCurrent() {},
  };
  const hookContext = { ...context, runId };
  const verifyProof = (proof, overrides = {}) => new Promise((resolve, reject) => verifyHandler({
    params: { proof }, client: { connect: { role: 'operator', device: { id: trustedDeviceId } } },
    hasCurrentClientAuthority: () => true,
    respond: (ok, result) => ok ? resolve(result)
      : reject(Object.assign(new Error('proof denied'), { code: 'UNAVAILABLE' })),
    ...overrides,
  }));
  registerGridFindingTool({
    registerGatewayMethod(name, handler, registration) {
      assert.equal(name, 'snfx.echo.verifyFinding');
      assert.equal(registration.scope, 'operator.admin');
      verifyHandler = handler;
    },
    runtime: { config: { current: () => ({
      plugins: { entries: { 'snfx-board-publisher': { config: { trustedSNFXDeviceId: trustedDeviceId } } } },
    }) } },
    registerTool(value, registration) {
      definition = value;
      assert.equal(value.contextVersion, 2);
      assert.deepEqual(registration, { optional: true, names: ['grid_finding_submit'] });
    },
    logger: { info: line => logs.push(line) },
  }, {
    endpoint: 'https://instance.invalid/api/frost/boards', token: 'service-fixture-'.repeat(3), trustedDeviceId,
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), init });
      if (String(url).endsWith('/grid/session')) {
        const proof = JSON.parse(init.body).proof;
        const bound = await verifyProof(proof);
        assert.equal(bound.runId, runId);
        assert.equal(bound.sessionKey, context.sessionKey);
        assert.equal(bound.bodyHash, crypto.createHash('sha256')
          .update(JSON.stringify({ kind: 'voice-service-failure', evidence: { status: 503 }, idempotencyKey: runId }))
          .digest('hex'));
        await assert.rejects(verifyProof(proof, {
          client: { connect: { role: 'operator', device: { id: 'b'.repeat(64) } } },
        }), /proof denied/);
        await assert.rejects(verifyProof(proof, {
          client: { connect: { role: 'operator' } },
        }), /proof denied/);
        await assert.rejects(verifyProof(proof, {
          hasCurrentClientAuthority: () => false,
        }), /proof denied/);
        const now = Date.now;
        try {
          Date.now = () => now() + 61000;
          await assert.rejects(verifyProof(proof), /proof denied/, 'expired pending proofs cannot mint sessions');
        } finally {
          Date.now = now;
        }
        return { ok: true, headers: { getSetCookie: () => ['__snfx_sid=private-fixture; HttpOnly; Secure'] },
          json: async () => ({ csrfToken: 'private-csrf', runId }) };
      }
      if (options.submit) return options.submit(url, init);
      return { ok: true, json: async () => ({ finding: {
        id: crypto.randomUUID(), idempotency_key: runId,
        source: 'echo-browser-monitor', kind: 'voice-service-failure',
      } }) };
    },
    ...options,
  });
  const tool = definition.create(context);
  const params = { kind: 'voice-service-failure', evidence: { status: 503 } };
  const prepare = (value = params, hooks = hookContext) => tool.prepareBeforeToolCallParams(
    value, { toolCallId: 'call', hookContext: hooks }
  );
  const finalize = (value = prepare()) => tool.finalizeBeforeToolCallParams(value, value);
  return { definition, tool, context, hookContext, runId, params, requests, logs,
    prepare, finalize, verifyProof };
}

async function testGridTool() {
  const h = await gridToolHarness();
  assert.equal(h.tool.catalogMode, 'direct-only',
    'ECHO must invoke GRID directly without authorizing discovery or a dispatcher');
  await assert.rejects(h.tool.execute('call', h.params), /not current/);
  assert.throws(() => h.definition.create({ ...h.context, agentId: 'main' })
    .prepareBeforeToolCallParams(h.params, { toolCallId: 'call', hookContext: h.hookContext }), /ECHO invocation/);
  assert.throws(() => h.prepare(h.params, { ...h.hookContext, runId: 'forged' }), /source or parameters/);
  assert.throws(() => h.prepare({ ...h.params, idempotencyKey: crypto.randomUUID() }), /source or parameters/);
  const prepared = h.prepare();
  assert.throws(() => h.tool.finalizeBeforeToolCallParams({
    ...prepared, evidence: { status: 504 },
  }, prepared), /changed after native preparation/);
  const mutated = h.finalize();
  mutated.evidence.status = 504;
  await assert.rejects(h.tool.execute('call', mutated), /not current/);
  const revoked = h.finalize();
  h.context.assertInvocationCurrent = () => { throw new Error('revoked'); };
  await assert.rejects(h.tool.execute('call', revoked), /revoked/);
  h.context.assertInvocationCurrent = () => {};
  assert.equal(h.requests.length, 0, 'identity, mutation and revocation failures never reach transport');
  const value = h.finalize();
  const result = await h.tool.execute('call', value);
  assert.equal(result.details.finding.idempotency_key, h.runId);
  await assert.rejects(h.tool.execute('call', value), /not current/, 'prepared authority is one-shot');
  await h.tool.execute('call', h.finalize());
  assert.equal(h.requests.length, 4);
  for (const { url, init } of h.requests.filter(request => request.url.endsWith('/findings'))) {
    assert.equal(url, 'https://instance.invalid/api/frost/grid/findings');
    assert.deepEqual(init.headers, { cookie: '__snfx_sid=private-fixture', authorization: `Bearer ${'service-fixture-'.repeat(3)}`,
      'x-csrf-token': 'private-csrf', 'content-type': 'application/json' });
    assert.deepEqual(JSON.parse(init.body), { ...h.params, idempotencyKey: h.runId });
    assert.equal(init.redirect, 'error');
  }
  assert.match(h.logs[0], new RegExp(h.runId));
  const proof = JSON.parse(h.requests[0].init.body).proof;
  await assert.rejects(h.verifyProof(proof), /proof denied/, 'authority is revoked after transport settles');
  await assert.rejects(h.verifyProof('b'.repeat(64)), /proof denied/, 'shared bearer cannot invent a native proof');
  assert.doesNotMatch(JSON.stringify({ result, logs: h.logs }), /private-fixture|private-csrf|session\.json/);
  const expiry = await gridToolHarness({
    fetchImpl: async () => ({ ok: false, status: 401 }),
  });
  await assert.rejects(expiry.tool.execute('call', expiry.finalize()), /HTTP 401/);
  const wrongReceipt = await gridToolHarness({
    submit: async () => ({ ok: true, json: async () => ({ finding: {
      id: crypto.randomUUID(), idempotency_key: crypto.randomUUID(),
      source: 'echo-browser-monitor', kind: 'voice-service-failure',
    } }) }),
  });
  await assert.rejects(wrongReceipt.tool.execute('call', wrongReceipt.finalize()), /did not confirm/);
  const missingPair = await gridToolHarness({ trustedDeviceId: '' });
  await assert.rejects(missingPair.tool.execute('call', missingPair.finalize()), /proof denied/,
    'missing configured paired device never falls back to bearer-only authority');
}

async function testGridFindings() {
  const db = new PGlite({ extensions: { uuid_ossp } });
  await db.waitReady;
  await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8'));
  let writes = 0;
  const pool = {
    async query(sql, params) {
      if (sql.includes('INSERT INTO frost_grid_findings')) writes++;
      return db.query(sql, params);
    },
  };
  const logs = [];
  const app = express();
  app.use(express.json());
  const sessionStore = new session.MemoryStore();
  app.use(session({ secret: 'fixture-secret-'.repeat(3), name: '__snfx_sid', store: sessionStore,
    resave: false, saveUninitialized: false, cookie: { secure: false } }));
  let nativeVerify = async () => null, serviceOwner = 'one', credentialVersion = 1;
  const users = { getByUsername: async username => ['one', 'two'].includes(username)
    ? { id: username, username, credential_version: credentialVersion, must_change_credentials: false } : null };
  const serviceSessions = createGridServiceSessions({
    verifyProof: proof => nativeVerify(proof), users, readOwner: () => serviceOwner,
    logger: { error() {} },
  });
  app.use(serviceSessions.scopeGuard);
  app.use(createAccountSessionGate(users));
  const runtimeAuth = (req, res, next) => {
    if (req.headers.authorization !== `Bearer ${'service-fixture-'.repeat(3)}`) return res.sendStatus(401);
    req.frostActionRuntime = 'openclaw';
    return next();
  };
  app.post('/api/frost/grid/session', runtimeAuth, serviceSessions.bootstrap);
  app.use((req, res, next) => {
    const owner = req.headers['x-test-owner'];
    if (owner) Object.assign(req.session, { username: owner, authenticated: true, csrfToken: 'private-csrf' });
    if (sessionGuard.evaluateSession(req) !== sessionGuard.SESSION_OK) return res.sendStatus(401);
    if (req.method === 'POST' && req.headers['x-test-csrf'] !== 'valid'
        && req.headers['x-csrf-token'] !== req.session.csrfToken) return res.sendStatus(403);
    return next();
  });
  app.use('/api/frost/grid/findings',
    (req, res, next) => req.session?.gridFindingScope ? runtimeAuth(req, res, next) : next(),
    serviceSessions.authorize, createGridFindingsRouter({
    pool, writeLimiter: (_req, _res, next) => next(),
    logger: { error() {}, info: (...args) => logs.push(args) },
  }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/frost/grid/findings`;
    const payload = { idempotencyKey: crypto.randomUUID(), kind: 'voice-service-failure', evidence: { status: 503 } };
    const post = (body, headers = { 'x-test-owner': 'one', 'x-test-csrf': 'valid' }) => fetch(base, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    assert.equal((await post(payload, {})).status, 401);
    assert.equal((await post(payload, { 'x-test-owner': 'one' })).status, 403);
    for (const bad of [
      { ...payload, agentId: 'forge' }, { ...payload, source: 'echo' },
      { ...payload, evidence: { status: 503, transcript: 'private words' } },
      { ...payload, kind: 'message.send' }, { ...payload, evidence: { status: 200 } },
      { ...payload, idempotencyKey: 'not-a-uuid' },
      { ...payload, kind: 'voice-latency', evidence: { latenciesMs: [600, 600, 300, 300, 300] } },
      { ...payload, kind: 'playback-failure', evidence: { failedChunks: 1001 } },
    ]) assert.equal((await post(bad)).status, 400);
    assert.equal(writes, 0, 'rejected input never reaches storage');
    let response = await post(payload);
    assert.equal(response.status, 201);
    const original = await response.json();
    assert.equal(original.finding.source, 'echo-browser-monitor');
    assert.equal(original.finding.idempotency_key, payload.idempotencyKey);
    response = await post(payload);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).finding.id, original.finding.id);
    assert.equal((await post({ ...payload, evidence: { status: 504 } })).status, 409);
    response = await fetch(base, { headers: { 'x-test-owner': 'two' } });
    assert.deepEqual((await response.json()).findings, []);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM frost_grid_findings')).rows[0].count, 1);
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${'service-fixture-'.repeat(3)}` };
    assert.equal((await fetch(base.replace('/findings', '/session'), {
      method: 'POST', headers, body: JSON.stringify({ proof: '0'.repeat(64) }),
    })).status, 403, 'bearer alone cannot create a finding session when no native proof exists');
    assert.equal((await fetch(base.replace('/findings', '/session'), {
      method: 'POST', headers, body: JSON.stringify({ proof: '0'.repeat(64),
        agentId: 'echo', runId: crypto.randomUUID(), requested_by: 'two' }),
    })).status, 400, 'model-supplied identity does not authorize service sessions');
    let captured;
    const wrapper = await gridToolHarness({
      endpoint: base.replace('/grid/findings', '/boards'),
      fetchImpl: async (url, init) => {
        if (String(url).endsWith('/findings')) {
          captured = init;
          assert.equal((await fetch(url, { ...init, headers: {
            cookie: init.headers.cookie, 'content-type': 'application/json',
          } })).status, 403, 'service session still requires CSRF');
          assert.equal((await fetch(url, { ...init, headers: {
            ...init.headers, authorization: 'Bearer revoked',
          } })).status, 401, 'service credential revocation is rechecked');
          assert.equal((await fetch(url, { ...init, body: JSON.stringify({
            ...JSON.parse(init.body), evidence: { status: 504 },
          }) })).status, 403, 'session cannot authorize a different observation');
          assert.equal((await fetch(url, { ...init, body: JSON.stringify({
            ...JSON.parse(init.body), requested_by: 'two',
          }) })).status, 403, 'service session cannot select another owner');
          const currentOwner = serviceOwner;
          serviceOwner = 'two';
          assert.equal((await fetch(url, init)).status, 403, 'owner rebinding revokes the existing session');
          serviceOwner = currentOwner;
          for (const [method, route] of [['GET', '/api/frost/grid/findings'],
            ['GET', '/api/admin/security'], ['POST', '/api/frost/actions/claim'],
            ['GET', '/api/csrf'], ['POST', '/api/frost/grid/session'], ['GET', '/']]) {
            assert.equal((await fetch(new URL(route, base), { method, headers: init.headers,
              ...(method === 'POST' ? { body: '{}' } : {}) })).status, 403, route);
          }
          const scope = { agentId: 'echo', expiresAt: Date.now() + 1000 };
          assert.equal(sessionGuard.evaluateSession({ method: 'POST', url: '/api/frost/grid/findings',
            headers: { upgrade: 'websocket' }, session: { authenticated: true, gridFindingScope: scope } }),
          sessionGuard.SESSION_UNAUTHENTICATED, 'upgrades never admit a service session');
          scope.expiresAt = Date.now() - 1;
          assert.equal(sessionGuard.evaluateSession({ method: 'POST', url: '/api/frost/grid/findings',
            headers: {}, session: { authenticated: true, gridFindingScope: scope } }),
          sessionGuard.SESSION_UNAUTHENTICATED, 'expiry cannot roll forward with cookie activity');
          const sessions = await new Promise((resolve, reject) =>
            sessionStore.all((error, records) => error ? reject(error) : resolve(records)));
          const [id, stored] = Object.entries(sessions).find(([, record]) =>
            record.gridFindingScope?.runId === JSON.parse(init.body).idempotencyKey
            && record.csrfToken === init.headers['x-csrf-token']);
          const expiresAt = stored.gridFindingScope.expiresAt;
          const store = () => new Promise((resolve, reject) =>
            sessionStore.set(id, stored, error => error ? reject(error) : resolve()));
          stored.gridFindingScope.expiresAt = Date.now() - 1;
          await store();
          assert.equal((await fetch(url, init)).status, 403, 'expired HTTP service sessions cannot submit');
          stored.gridFindingScope.expiresAt = expiresAt;
          await store();
        }
        return fetch(url, init);
      },
    });
    nativeVerify = wrapper.verifyProof;
    const receipt = await wrapper.tool.execute('call', wrapper.finalize());
    const replay = await wrapper.tool.execute('call', wrapper.finalize());
    assert.equal(replay.details.finding.id, receipt.details.finding.id);
    assert.equal(replay.details.deduplicated, true);
    assert.equal((await fetch(base, captured)).status, 403, 'completed native invocation proof is no longer usable');
    credentialVersion++;
    assert.equal((await fetch(base, captured)).status, 401, 'owner credential rotation revokes the service session');
    const queue = await (await fetch(base, { headers: { 'x-test-owner': 'one' } })).json();
    const correlated = queue.findings.filter(row => row.idempotency_key === wrapper.runId);
    assert.equal(correlated.length, 1, 'one native run produces one owner-visible queue finding');
    assert.equal(correlated[0].id, receipt.details.finding.id);
    assert(logs.some(args => args[2].idempotencyKey === wrapper.runId
      && args[2].findingId === correlated[0].id), 'app log matches stored run key and finding');
    assert.equal((await db.query('SELECT count(*)::int AS count FROM frost_grid_findings')).rows[0].count, 2);
    await assert.rejects(db.query(
      `INSERT INTO frost_grid_findings (requested_by,idempotency_key,source,kind,evidence)
       VALUES ('one',$1,'other','voice-service-failure','{}')`, [crypto.randomUUID()]
    ));
    assert.equal(normalizeFinding({ ...payload, evidence: { status: 599 } }).kind, 'voice-service-failure');
    const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(serverSource, /app\.use\('\/api\/frost\/grid\/findings', requireAuth, verifyCsrfUnsafe,/);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await db.close();
  }
}

async function main() {
  console.log('ECHO passive voice monitor');
  assert.match(frost, /createEchoMonitor\(\)/);
  assert.match(frost, /frost:voice-timing/);
  assert.match(voice, /window\.dispatchEvent\(\s*new CustomEvent\('frost:voice-timing'/);
  assert.match(voice, /setTimeout\(\(\) => \{/);
  assert.equal(contracts.agents.echo.runtimes.length, 0);
  assert.deepEqual(Object.keys(contracts.agents.echo.operations), []);
  assert.equal(contracts.agents.frost.handoffs.some(item => item.to === 'echo'), false);
  assert.equal(contracts.agents.nexus.handoffs.some(item => item.to === 'echo'), false);
  assert.deepEqual(contracts.agents.echo.handoffs.map(item => item.to), ['grid']);
  assert.equal(operationFor('grid', 'openclaw', 'infrastructure.inspect').policy.approval, 'observe');
  assert.equal(operationFor('forge', 'openclaw', 'implementation.plan').policy.approval, 'observe');
  assert.match(personas.PERSONAS.find(item => item.id === 'echo').method, /Never speak, answer, gate, or delay/);
  assert.throws(() => personas.personaContext(['echo']), /passive monitor/);

  const deferred = [];
  const requests = [];
  const observations = [];
  context.window = { snfxRefreshCsrfToken: async () => 'csrf-test' };
  const monitor = harness(async (url, options) => {
    requests.push({ url, options });
    return { ok: true, json: async () => ({ finding: { id: '12345678-1234-4234-8234-123456789abc', source: 'echo-browser-monitor', kind: 'voice-latency' } }) };
  }, callback => deferred.push(callback), { log: (label, record) => observations.push({ label, record }), warn() {} });
  for (const [index, audioMs] of [700, 700, 400, 700, 400].entries()) {
    const turn = `turn-${index}`;
    assert.equal(monitor.observe({
      turn, clock: 'browser', event: 'first_answer_text', elapsedMs: 100, transcript: 'secret transcript',
    }), true);
    assert.equal(monitor.observe({ turn, clock: 'browser', event: 'first_audio_played', elapsedMs: audioMs }), true);
  }
  assert.equal(monitor.observe({
    turn: 'turn-secret transcript', clock: 'browser', event: 'first_answer_text', elapsedMs: 100,
  }), false, 'untrusted turn labels are rejected');
  assert.equal(monitor.observe({
    turn: 'turn-0', clock: 'browser', event: 'secret transcript', elapsedMs: 100,
  }), false, 'unrecognized event names are rejected');
  assert.equal(observations.length, 10, 'safe timing events are recorded without transcript content');
  assert.doesNotMatch(JSON.stringify(observations), /secret transcript/i);
  assert.equal(requests.length, 0, 'the monitor defers task admission outside the voice callback');
  deferred.splice(0).forEach(callback => callback());
  await drain();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/frost/grid/findings');
  const latencyTask = JSON.parse(requests[0].options.body);
  assert.equal(latencyTask.kind, 'voice-latency');
  assert.deepEqual(latencyTask.evidence.latenciesMs, [600, 600, 300, 600, 300]);
  assert.doesNotMatch(JSON.stringify(latencyTask), /transcript|answer text:|private response/i);
  assert.equal(monitor.observe({ turn: 'turn-5', clock: 'browser', event: 'first_answer_text', elapsedMs: 100 }), true);
  assert.equal(monitor.observe({ turn: 'turn-5', clock: 'browser', event: 'first_audio_played', elapsedMs: 700 }), true);
  assert.equal(deferred.length, 0, 'a page queues at most one task per issue category');

  const controlDeferred = [];
  const controlMonitor = harness(async () => {
    assert.fail('two slow turns in five must not queue a fix task');
  }, callback => controlDeferred.push(callback));
  for (const [index, audioMs] of [700, 400, 400, 700, 400].entries()) {
    const turn = `control-${index}`;
    controlMonitor.observe({
      turn, clock: 'browser', event: 'first_answer_text', elapsedMs: 100, transcript: 'secret transcript',
    });
    controlMonitor.observe({ turn, clock: 'browser', event: 'first_audio_played', elapsedMs: audioMs });
  }
  assert.equal(controlDeferred.length, 0, 'isolated latency spikes do not trigger tasks');

  const gridDeferred = [];
  const gridRequests = [];
  const gridMonitor = harness(async (url, options) => {
    gridRequests.push({ url, options });
    return { ok: true, json: async () => ({ finding: { id: '22345678-1234-4234-8234-123456789abc', source: 'echo-browser-monitor', kind: 'voice-service-failure' } }) };
  }, callback => gridDeferred.push(callback));
  assert.equal(gridMonitor.observe({
    turn: 'turn-b', clock: 'browser', event: 'voice_service_unavailable', elapsedMs: 900, status: 503,
  }), true);
  gridDeferred.splice(0).forEach(callback => callback());
  await drain();
  const gridTask = JSON.parse(gridRequests[0].options.body);
  assert.equal(gridRequests[0].url, '/api/frost/grid/findings');
  assert.equal(gridTask.kind, 'voice-service-failure');
  assert.deepEqual(gridTask.evidence, { status: 503 });
  assert.equal(gridMonitor.observe({
    turn: 'turn-c', clock: 'server', event: 'first_audio_played', elapsedMs: 900,
  }), false, 'cross-clock data is not compared');

  const incompleteDeferred = [];
  const incompleteRequests = [];
  const incompleteMonitor = harness(async (url, options) => {
    incompleteRequests.push({ url, options });
    return { ok: true, json: async () => ({ finding: { id: '32345678-1234-4234-8234-123456789abc', source: 'echo-browser-monitor', kind: 'playback-failure' } }) };
  }, callback => incompleteDeferred.push(callback));
  incompleteMonitor.observe({
    turn: 'turn-d', clock: 'browser', event: 'tts_playback_incomplete', elapsedMs: 1400, failedChunks: 2,
  });
  incompleteDeferred.splice(0).forEach(callback => callback());
  await drain();
  const incompleteTask = JSON.parse(incompleteRequests[0].options.body);
  assert.equal(incompleteRequests[0].url, '/api/frost/grid/findings');
  assert.equal(incompleteTask.kind, 'playback-failure');
  assert.deepEqual(incompleteTask.evidence, { failedChunks: 2 });

  const neverResolves = harness(() => new Promise(() => {}), callback => callback());
  assert.equal(neverResolves.observe({
    turn: 'turn-e', clock: 'browser', event: 'voice_service_unavailable', elapsedMs: 10, status: 503,
  }), true, 'monitoring returns without waiting for task transport');
  const retryDeferred = [];
  const retryBodies = [];
  let retryCount = 0;
  const retryMonitor = harness(async (_url, options) => {
    retryBodies.push(JSON.parse(options.body));
    if (retryCount++ === 0) throw new Error('receipt lost');
    return { ok: true, json: async () => ({ finding: {
      id: '42345678-1234-4234-8234-123456789abc', source: 'echo-browser-monitor', kind: 'voice-service-failure',
    } }) };
  }, callback => retryDeferred.push(callback));
  retryMonitor.observe({ turn: 'retry-1', clock: 'browser', event: 'voice_service_unavailable', elapsedMs: 1, status: 503 });
  retryDeferred.shift()();
  await drain();
  retryMonitor.observe({ turn: 'retry-2', clock: 'browser', event: 'voice_service_unavailable', elapsedMs: 1, status: 504 });
  retryDeferred.shift()();
  await drain();
  assert.deepEqual(retryBodies[1], retryBodies[0], 'uncertain writes retry the same idempotent observation');
  await testGridTool();
  await testGridFindings();
  console.log('  ok  browser anomalies are queued asynchronously with bounded GRID-only evidence');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
