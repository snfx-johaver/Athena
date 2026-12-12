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
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    if (!req.headers['x-test-owner']) return res.sendStatus(401);
    if (req.method === 'POST' && req.headers['x-test-csrf'] !== 'valid') return res.sendStatus(403);
    req.session = { username: req.headers['x-test-owner'] };
    return next();
  });
  app.use('/api/frost/grid/findings', createGridFindingsRouter({
    pool, writeLimiter: (_req, _res, next) => next(), logger: { error() {} },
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
    response = await post(payload);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).finding.id, original.finding.id);
    assert.equal((await post({ ...payload, evidence: { status: 504 } })).status, 409);
    response = await fetch(base, { headers: { 'x-test-owner': 'two' } });
    assert.deepEqual((await response.json()).findings, []);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM frost_grid_findings')).rows[0].count, 1);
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
  await testGridFindings();
  console.log('  ok  browser anomalies are queued asynchronously with bounded GRID-only evidence');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
