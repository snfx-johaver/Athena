'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { PGlite } = require('@electric-sql/pglite');
const { createTaskSupervisorRepository } = require('../migrate/taskSupervisorRepository');
const { createTaskSupervisor, modelRequestFor, validatePersonaResult } = require('../lib/taskSupervisor');
const { createAgentDispatcher } = require('../lib/jobs/agentDispatch');
const { createOpenClawRuntimeAdapter } = require('../lib/agentRuntimeAdapters');

async function until(predicate, message) {
  const end = Date.now() + 4000;
  while (!await predicate()) {
    if (Date.now() >= end) throw new Error(message);
    await delay(10);
  }
}

test('shared PostgreSQL fake-endpoint priority smoke', { timeout: 20000 }, async () => {
  const db = new PGlite();
  const requests = new Map();
  const bodies = new Map();
  const starts = [];
  const finishes = new Map();
  const calls = [];
  const cleanup = new AbortController();
  let activeBackground = 0;
  let maxBackground = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    bodies.set(body.tag, body);
    starts.push(body.tag);
    if (!body.tag.startsWith('live')) {
      activeBackground += 1;
      maxBackground = Math.max(maxBackground, activeBackground);
      res.once('close', () => { activeBackground -= 1; });
    }
    requests.set(body.tag, () => {
      if (body.tag === 'live-streaming') {
        res.end('"live-streaming"}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ answer: body.tag }));
    });
    if (body.tag === 'live-streaming') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"answer":');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  let dispatcher;
  try {
    await db.waitReady;
    await assert.rejects(db.exec('CREATE TABLE control (id nonexistent_supervisor_type)'));
    const schema = fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8')
      .split('-- >>> TASK SUPERVISOR BEGIN')[1].split('-- <<< TASK SUPERVISOR END')[0];
    await db.exec(schema);
    await db.exec(schema);
    const repositories = [createTaskSupervisorRepository(db), createTaskSupervisorRepository(db)];
    const supervisors = repositories.map(repository => createTaskSupervisor({ repository, pollMs: 10 }));
    const run = (index, tag, priority, extra = {}) => {
      const call = supervisors[index].runModelCall({
        priority, request: { model: 'fake', messages: [{ role: 'user', content: tag }], max_tokens: 9000, tag },
        ...extra, signal: extra.signal ? AbortSignal.any([extra.signal, cleanup.signal]) : cleanup.signal,
      }, async ({ request, signal, ready }) => {
        const response = await fetch(endpoint, { method: 'POST', body: JSON.stringify(request), signal });
        assert.equal(response.status, 200);
        await ready();
        return response.json();
      });
      calls.push(call);
      call.catch(() => {}); // Failure assertions await the original promise; cleanup also settles every call.
      return call;
    };
    const waitStarted = tag => until(() => requests.has(tag), `${tag} did not reach fake endpoint`);
    const release = tag => requests.get(tag)();
    const waitQueued = count => until(async () =>
      (await db.query("SELECT COUNT(*)::int AS n FROM frost_model_admissions WHERE state = 'queued'"))
        .rows[0].n === count, `expected ${count} queued admissions`);

    const first = run(0, 'board-first', 'board');
    await waitStarted('board-first');
    const graph = run(1, 'graph', 'graph');
    await waitQueued(1);
    const liveStarted = Date.now();
    const live = run(1, 'live', 'live');
    await waitStarted('live');
    assert(Date.now() - liveStarted < 1000, 'live bypasses an already running background model call');
    assert.deepEqual(await supervisors[0].sharedSnapshot(), { live: 1, background: 1, queued: 1 },
      'the shared snapshot observes live work admitted by another supervisor instance');
    const next = run(0, 'board-next', 'board');
    await waitQueued(2);
    release('board-first');
    await first;
    await delay(100);
    assert.deepEqual(starts, ['board-first', 'live'], 'next background call is held throughout the live turn');
    release('live');
    await live;
    await waitStarted('board-next');
    assert(!requests.has('graph'), 'board has priority over the earlier queued graph call');
    release('board-next');
    await next;
    await waitStarted('graph');
    release('graph');
    await graph;
    assert.equal(maxBackground, 1, 'independent supervisor instances share one PostgreSQL background slot');
    assert.equal(bodies.get('board-first').max_tokens, 1024);
    assert.equal(bodies.get('board-first').reasoning_effort, 'xhigh');
    assert.equal(bodies.get('live').reasoning_effort, 'low');

    const waitingBackground = run(0, 'board-starvation', 'board');
    const backgroundRejected = assert.rejects(waitingBackground, /live_turn_wait_exceeded/);
    await waitStarted('board-starvation');
    const waitStart = Date.now();
    const waitingLive = run(1, 'live-waiting', 'live');
    await waitStarted('live-waiting');
    await delay(500);
    assert.equal((await db.query(
      "SELECT state FROM frost_model_admissions WHERE priority = 2 AND state <> 'finished'")).rows[0].state,
    'running', 'a short live wait does not cancel background work');
    await backgroundRejected;
    assert(Date.now() - waitStart >= 2000, 'cancellation only occurs after the live wait exceeds two seconds');
    release('live-waiting');
    await waitingLive;

    const streamingBackground = run(0, 'board-streaming', 'board');
    await waitStarted('board-streaming');
    let firstDelta;
    const progressed = new Promise(resolve => { firstDelta = resolve; });
    const streamingLive = supervisors[1].runModelCall({
      priority: 'live', signal: cleanup.signal,
      request: { messages: [{ role: 'user', content: 'stream' }], tag: 'live-streaming' },
    }, async ({ request, signal, ready }) => {
      const response = await fetch(endpoint, { method: 'POST', body: JSON.stringify(request), signal });
      const reader = response.body.getReader();
      const first = await reader.read();
      assert.equal(Buffer.from(first.value).toString('utf8'), '{"answer":');
      await ready();
      firstDelta();
      const chunks = [first.value];
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        chunks.push(chunk.value);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    });
    calls.push(streamingLive);
    streamingLive.catch(() => {});
    await progressed;
    await delay(2150);
    assert.equal((await db.query(
      "SELECT state FROM frost_model_admissions WHERE priority = 2 AND state <> 'finished'")).rows[0].state,
    'running', 'a live turn already streaming for over two seconds does not cancel background work');
    release('board-streaming');
    await streamingBackground;
    release('live-streaming');
    await streamingLive;

    const stale = run(0, 'live-stale', 'live', { requestKey: 'owner:conversation', revision: 'old' });
    const staleRejected = assert.rejects(stale, /request_superseded/);
    await waitStarted('live-stale');
    const replacement = run(1, 'live-new', 'live', { requestKey: 'owner:conversation', revision: 'new' });
    await waitStarted('live-new');
    await staleRejected;
    release('live-new');
    await replacement;

    const hold = await supervisors[0].beginLiveTurn();
    await hold.ready();
    const cancel = new AbortController();
    const cancelled = run(1, 'graph-cancelled', 'graph', { signal: cancel.signal });
    const cancelledRejected = assert.rejects(cancelled, /changed request/);
    await waitQueued(1);
    cancel.abort(new Error('changed request'));
    await cancelledRejected;
    await hold.end();
    assert(!requests.has('graph-cancelled'), 'cancelled queued work never reaches the model');

    await supervisors[0].runModelCall({ priority: 'task' },
      async () => ({ cancellationState: 'unconfirmed' }));
    const retained = (await db.query("SELECT id FROM frost_model_admissions WHERE state = 'unknown'")).rows;
    assert.equal(retained.length, 1, 'an unconfirmed remote cancellation retains shared custody');
    const blocked = new AbortController();
    const blockedCall = run(1, 'graph-blocked', 'graph', { signal: blocked.signal });
    const blockedRejected = assert.rejects(blockedCall, /operator stop/);
    await waitQueued(1);
    await delay(50);
    assert(!requests.has('graph-blocked'));
    blocked.abort(new Error('operator stop'));
    await blockedRejected;
    await repositories[0].finish(retained[0].id);

    assert.throws(() => modelRequestFor('graph', { messages: [{ content: 'x'.repeat(32768) }] }), /context budget/);
    assert.throws(() => modelRequestFor('task', { max_tokens: -1 }), /positive integer/);
    assert.deepEqual(modelRequestFor('graph', { model: 'nomic-embed', input: 'embedding' }),
      { model: 'nomic-embed', input: 'embedding' });
    const persona = { status: 'completed', answer: 'Done', facts: [{ fact: 'Observed', source: 'fixture' }],
      proposed_action: null, needs_approval: false };
    assert.equal(validatePersonaResult(persona), persona);
    assert.throws(() => validatePersonaResult({ ...persona, facts: [{ fact: 'Unattributed' }] }), /Invalid persona/);
    await assert.rejects(createTaskSupervisor().runModelCall({ priority: 'task' }, async () => true), /not configured/);
    const adapter = createOpenClawRuntimeAdapter({
      taskSupervisor: supervisors[0],
      runAgentTurn: async request => {
        assert.equal(request.thinking, 'xhigh');
        assert.equal(request.modelRequest.max_tokens, 1024);
        assert(request.supervisorLease.signal);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM frost_model_admissions WHERE state = 'running'"))
          .rows[0].n, 1, 'native adapter owns actual shared admission');
        return { ok: true, text: JSON.stringify(persona) };
      },
    });
    const adapterResult = await adapter.startTask({ id: 'fixture', agent_id: 'atlas',
      objective: 'Return the fixture result', owner: 'fixture', repository_context: {} });
    assert.equal(adapterResult.ok, true);
    assert.deepEqual(adapterResult.personaResult, persona);

    const executions = [];
    dispatcher = createAgentDispatcher({ service: {
      async recoverStaleTasks() {},
      async canDispatchTask() { return true; },
      async isNativeForegroundTask(id) { return id === 'live-dispatch'; },
      async nativeForegroundQueueKey(id) {
        return ['task-dispatch', 'live-dispatch'].includes(id) ? 'fake-local' : null;
      },
      async isNativeForegroundModelAvailable() { return true; },
      async taskPriorityClass(id) { return id.startsWith('graph') ? 'graph' : id.startsWith('board') ? 'board' : 'task'; },
      async executeTask(id) {
        executions.push(id);
        await new Promise(resolve => finishes.set(id, resolve));
      },
    } });
    await dispatcher.enqueue('graph-dispatch');
    await dispatcher.enqueue('board-dispatch');
    await dispatcher.enqueue('task-dispatch');
    dispatcher.start();
    await until(() => finishes.has('task-dispatch'), 'task was not first in dispatcher');
    await dispatcher.enqueue('live-dispatch');
    await until(() => finishes.has('live-dispatch'), 'live did not bypass dispatcher background slot');
    finishes.get('task-dispatch')();
    await delay(50);
    assert.deepEqual(executions, ['task-dispatch', 'live-dispatch']);
    finishes.get('live-dispatch')();
    await until(() => finishes.has('board-dispatch'), 'board did not resume after live');
    finishes.get('board-dispatch')();
    await until(() => finishes.has('graph-dispatch'), 'graph did not resume after board');
    finishes.get('graph-dispatch')();
    await dispatcher.close();
    dispatcher = null;
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM frost_model_admissions WHERE state <> 'finished'")).rows[0].n, 0);
  } finally {
    cleanup.abort();
    for (const finish of finishes.values()) finish();
    if (dispatcher) await dispatcher.close();
    server.closeAllConnections();
    await Promise.allSettled(calls);
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
});
