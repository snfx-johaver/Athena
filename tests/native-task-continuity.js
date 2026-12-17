'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');

function plant(moduleName, ...edits) {
  const file = require.resolve(moduleName);
  let source = fs.readFileSync(file, 'utf8');
  for (const [before, after] of edits) {
    assert.equal(source.split(before).length, 2, 'Continuity mutation must match exactly once');
    source = source.replace(before, after);
  }
  require(file);
  require.cache[file].exports = vm.compileFunction(source + '\nreturn module.exports;',
    ['require', 'module', '__dirname', '__filename'])(
    createRequire(file), { exports: {} }, path.dirname(file), file);
}

async function phase(stage, directory, mutation) {
  if (mutation === 'yield') plant('../lib/nativeAgentProjection',
    ['if (outcome.yielded === true) {', 'if (false) {'],
    ['&& (outcome.yielded === true && continuation.status !== \'visible\'', '&& (false']);
  if (mutation === 'replay') plant('../lib/agentFabric', [
    'return adapter.reconcileNativeTurn(task);',
    `const replay = await repository.readNativeContinuity(task.id, task.owner);
await adapter.startNativeTurn({ ...task, objective: replay.goal });
return adapter.reconcileNativeTurn(task);`]);
  const { createAgentFabricRepository } = require('../migrate/agentFabricRepository');
  const { createChatHistoryRepository } = require('../migrate/chatHistoryRepository');
  const { createAgentFabric } = require('../lib/agentFabric');
  const { createAgentRouter } = require('../lib/agentRouter');
  const { createOpenClawRuntimeAdapter, createNativeAgentAdmission } = require('../lib/agentRuntimeAdapters');
  const { METHODS } = require('../lib/openclawConversation');
  const { nativeTaskContinuity } = require('../lib/nativeTaskContinuity');
  const express = require('express');
  const db = new PGlite(path.join(directory, 'postgres'), { extensions: { uuid_ossp } });
  let server;
  try {
    if (stage === 'seed') await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8'));
    let mutationApplied = false;
    const repository = createAgentFabricRepository({ query: (sql, args) => {
      if (sql.includes('AS native_run_id') && mutation === 'owner') {
        const anchor = 't.owner = $2';
        assert.equal(sql.split(anchor).length, 2);
        sql = sql.replace(anchor, '(t.owner = $2 OR t.owner <> $2)');
        mutationApplied = true;
      }
      if (sql.includes('AS native_run_id') && mutation === 'privacy') {
        const anchor = 'AND sensitivity = t.sensitivity';
        assert.equal(sql.split(anchor).length, 2);
        sql = sql.replace(anchor, '');
        mutationApplied = true;
      }
      return db.query(sql, args);
    } });
    const history = createChatHistoryRepository({ query: (...args) => db.query(...args),
      connect: async () => ({ query: (...args) => db.query(...args), release() {} }) });
    const fixtureFile = path.join(directory, 'synthetic-native.json');
    const fixture = stage === 'seed' ? { sessions: {}, tasks: [] }
      : JSON.parse(fs.readFileSync(fixtureFile, 'utf8'));
    let sends = 0;
    let effects = 0;
    let waitReads = 0;
    class GatewayClient {
      constructor(options) { this.options = options; }
      start() {
        this.options.onHelloOk({ type: 'hello-ok', auth: { role: 'operator',
          scopes: ['operator.read', 'operator.write', 'operator.approvals'] }, features: { methods: METHODS } });
      }
      stop() {}
      async request(method, params) {
        if (method === 'sessions.describe') {
          const physical = fixture.sessions[params.key]?.physical || `physical-${Object.keys(fixture.sessions).length}`;
          fixture.sessions[params.key] ||= { physical };
          return { session: { key: params.key, agentId: String(params.key || params.sessionKey).split(':')[1], sessionId: physical,
            lifecycleRevision: 'birth', sessionModelRevision: 'model', hasActiveRun: false,
            activeRunIds: [], lastRunId: fixture.sessions[params.key].runId } };
        }
        if (method === 'chat.history') return { sessionKey: params.sessionKey, sessionId: fixture.sessions[params.sessionKey].physical,
          messages: [], totalMessages: 0, hasMore: false };
        if (method === 'sessions.patch') return { ok: true, key: params.key,
          entry: { sessionId: fixture.sessions[params.key].physical } };
        if (method === 'sessions.messages.subscribe') return { subscribed: true, key: params.key, agentId: String(params.key || params.sessionKey).split(':')[1],
          approvalReplay: { sessionKey: params.key, approvals: [], truncated: false } };
        if (method === 'agent.wait') {
          waitReads++;
          const session = Object.values(fixture.sessions).find(value => value.runId === params.runId);
          assert(session, 'Recovery must query an exact reserved run');
          if (session.unknown) return { runId: params.runId, status: 'timeout' };
          const batch = { runIds: ['native-child'], yieldGeneration: 1, attempt: 1 };
          const continuation = session.continued && stage !== 'seed' ? {
            version: 1, originalRunId: params.runId, status: 'visible',
            requester: { sessionKey: Object.keys(fixture.sessions).find(key => fixture.sessions[key] === session),
              sessionId: session.physical, sessionLifecycleRevision: 'birth' },
            batch, continuationRunId: `successor-${params.runId}`,
            lineage: [{ originalRunId: params.runId, continuationRunId: `successor-${params.runId}`, batch }],
            terminalReceipt: { runId: `successor-${params.runId}`, sessionId: session.physical,
              terminalDisposition: 'visible' },
            terminalReply: { disposition: 'visible', text: 'Final native successor result' },
          } : undefined;
          session.mutateContinuation?.(continuation);
          return { runId: params.runId, status: 'ok', yielded: session.yielded, continuation,
            terminalReceipt: { runId: params.runId, sessionId: session.physical, terminalDisposition: 'visible' },
            terminalReply: { disposition: 'visible', text: session.yielded ? 'Handed to native child' : 'Retained result' } };
        }
        assert.equal(method, 'chat.send', `Unexpected continuity RPC ${method}`);
        sends++;
        effects++;
        const session = fixture.sessions[params.sessionKey];
        session.runId = params.idempotencyKey;
        if (stage === 'seed') {
          session.yielded = fixture.tasks.length !== 1;
          session.continued = fixture.tasks.length === 2;
        }
        for (const [index, phase] of ['start', 'result'].entries()) {
          this.options.onEvent({ event: 'agent', payload: { runId: params.idempotencyKey,
            sessionKey: params.sessionKey, sessionId: session.physical, agentId: String(params.key || params.sessionKey).split(':')[1],
            seq: index + 1, stream: 'tool', data: { phase, name: 'inert_completed_effect',
              toolCallId: 'synthetic-effect', isError: false, args: { password: 'DO_NOT_COPY_TOOL_BODY' },
              result: { secret: 'DO_NOT_COPY_TOOL_BODY' } } } });
        }
        if (session.yielded) this.options.onEvent({ event: 'chat', payload: { runId: params.idempotencyKey,
          sessionKey: params.sessionKey, seq: 1, state: 'final', yielded: true,
          message: { content: 'Handed to native child' } } });
        else this.options.onClose();
        return { status: 'started', runId: params.idempotencyKey };
      }
    }
    const options = { env: { OPENCLAW_GATEWAY_URL: 'ws://inert-continuity',
      OPENCLAW_GATEWAY_PASSWORD: 'fixture', OPENCLAW_AGENT_TIMEOUT_MS: '20' },
    clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 },
    deviceStore: { loadOrCreateDeviceIdentity: () => ({}) } };
    options.nativeAgentAdmission = createNativeAgentAdmission(options);
    const adapter = createOpenClawRuntimeAdapter(options);
    const service = createAgentFabric({ repository, env: { ...options.env, SNFX_NATIVE_AGENT_MODE_ENABLED: 'true' },
      adapters: new Map([['openclaw', adapter]]), readConversation: (owner, id) => history.get(owner, id),
      persistNativeAnswers: (owner, id) => history.recoverNativeAnswers(owner, id) });
    service.setDispatcher({ enqueue: async () => {} });
    if (stage === 'seed') {
      for (const suffix of ['yielded', 'interrupted', 'continued']) {
        const conversation = await history.create('alice', { mode: 'agent', provider: 'openclaw' });
        const input = { mode: 'native-agent', experience: 'agent', runtimeId: 'openclaw', conversationId: conversation.id,
          turnId: crypto.randomUUID(), objective: `Goal ${suffix}: retain progress; do not repeat the completed effect.` };
        const created = await service.createTask(input, 'alice');
        assert.equal(created.ok, true, JSON.stringify(created));
        await service.executeTask(created.task.id);
        const stored = await repository.getTask(created.task.id, 'alice');
        assert.equal(stored.status, 'running', JSON.stringify(stored));
        const retry = await service.createTask(input, 'alice');
        assert.equal(retry.task.id, created.task.id, 'Exact turn retry must reuse the persisted task');
        await repository.addEvent({ taskId: created.task.id, eventType: 'task.progress',
          safeSummary: 'WRONG_PRIVACY_SCOPE', sensitivity: 'public', metadata: {} });
        fixture.tasks.push({ id: created.task.id, goal: input.objective, conversationId: conversation.id });
      }
      assert.equal(sends, 3);
      assert.equal(effects, 3);
      fs.writeFileSync(fixtureFile, JSON.stringify(fixture));
      console.log('PASS separate seed process persisted native tasks and completed-effect progress');
      return;
    }
    const [yielded, interrupted, continued] = fixture.tasks;
    const unknownSession = Object.values(fixture.sessions).find(session => !session.yielded);
    unknownSession.unknown = true;
    const uncertain = await service.readTask(interrupted.id, 'alice');
    assert.equal(uncertain.status, 'running');
    assert.equal(uncertain.continuity.nextSteps[0].kind, 'reconcile_native_run');
    assert.equal(uncertain.continuity.handoff.result, null, 'Unknown outcome is not a handoff result');
    unknownSession.unknown = false;
    const root = await service.readTask(yielded.id, 'alice');
    assert.equal(root.status, 'running', 'A yielded root acknowledgment must not complete the task');
    assert.equal(root.native_projection.turn.reason, 'native_continuation_pending');
    assert.equal(root.continuity.handoff.status, 'pending');
    assert.equal(root.continuity.goal, yielded.goal);
    assert.equal(root.continuity.nextSteps[0].kind, 'reconcile_native_run');
    assert.equal(root.continuity.evidence.items.some(event => event.summary === 'WRONG_PRIVACY_SCOPE'), false,
      'Continuity must exclude events outside the task privacy scope');
    assert(root.continuity.evidence.items.some(event => event.summary.includes('inert_completed_effect')));
    assert.equal(root.continuity.scope.grantsAuthority, false);
    assert.equal(root.continuity.constraints.authorizationReferencesAreGrants, false);
    assert.equal(root.continuity.replayAllowed, false);
    assert.equal(JSON.stringify(root.continuity).includes('DO_NOT_COPY_TOOL_BODY'), false);
    const wrongSnapshot = await repository.readNativeContinuity(yielded.id, 'bob');
    assert.equal(wrongSnapshot, null, 'Foreign owner must not read durable goal/context');
    const snapshot = await repository.readNativeContinuity(yielded.id, 'alice');
    await repository.addEvent({ taskId: yielded.id, eventType: 'task.progress', sensitivity: 'private',
      safeSummary: 'First native tool activity observed', metadata: { runtimeRunId: snapshot.native_run_id,
        milestone: 'first_tool', milestoneElapsedMs: 24,
        nativeTimings: { connectMs: 8, timeToFirstToolMs: 17, prompt: 'MUST_NOT_PROJECT' } } });
    const timed = await service.readTask(yielded.id, 'alice');
    const timingEvidence = timed.continuity.evidence.items.find(event => event.milestone === 'first_tool');
    assert.equal(timingEvidence.milestoneElapsedMs, 24);
    assert.deepEqual(timingEvidence.nativeTimings, { connectMs: 8, timeToFirstToolMs: 17 });
    assert.doesNotMatch(JSON.stringify(timed.continuity), /MUST_NOT_PROJECT/);
    for (const changed of [{ ...snapshot, task_id: interrupted.id },
      { ...snapshot, native_run_id: crypto.randomUUID() }, { ...snapshot, native_session_key: 'foreign' },
      { ...snapshot, sensitivity: 'public' }, { ...snapshot, status: 'completed' },
      { ...snapshot, updated_at: '2000-01-01T00:00:00.000Z' },
      { ...snapshot, events: [{ ...snapshot.events[0], task_id: interrupted.id }] }]) {
      assert.equal(nativeTaskContinuity(root, changed).status, 'unavailable',
        'Foreign task/run/session/privacy or mixed snapshot must not become continuity');
    }
    assert.equal(await service.readTask(yielded.id, 'bob'), null);
    for (let index = 0; index < 55; index++) {
      await repository.addEvent({ taskId: yielded.id, eventType: 'task.progress', sensitivity: 'private',
        safeSummary: `Retained progress ${index}`, metadata: { runtimeRunId: snapshot.native_run_id } });
    }
    await repository.addEvent({ taskId: yielded.id, eventType: 'task.progress', sensitivity: 'private',
      safeSummary: 'WRONG_NATIVE_RUN', metadata: { runtimeRunId: crypto.randomUUID() } });
    const bounded = (await service.readTask(yielded.id, 'alice')).continuity;
    assert.equal(bounded.evidence.truncated, true);
    assert(bounded.evidence.items.length > 0 && bounded.evidence.items.length <= 50);
    assert.equal(bounded.evidence.items.some(event => event.summary === 'WRONG_NATIVE_RUN'), false);
    assert.equal(bounded.goal, yielded.goal, 'Evidence window must not truncate the durable goal');
    const completed = await Promise.all(Array.from({ length: 4 }, () => service.readTask(interrupted.id, 'alice')));
    assert(completed.every(task => task.status === 'completed'));
    assert.equal(completed[0].continuity.handoff.result, 'Retained result');
    assert.equal(completed[0].continuity.handoff.effectVerification, 'unavailable');
    assert.equal(completed[0].continuity.nextSteps[0].kind, 'read_retained_result');
    assert.equal((await repository.listEvents(interrupted.id)).filter(event =>
      event.event_type === 'task.completed').length, 1, 'Concurrent reads cannot duplicate terminal projection');
    const saved = await history.get('alice', interrupted.conversationId);
    assert.equal(saved.messages.filter(message => message.role === 'assistant').length, 1);
    const continuedSession = Object.values(fixture.sessions).find(session => session.continued);
    for (const mutate of [
      proof => { proof.originalRunId = 'foreign'; },
      proof => { proof.requester.sessionKey = 'foreign'; },
      proof => { proof.requester.sessionId = 'replacement'; },
      proof => { proof.requester.sessionLifecycleRevision = 'reset'; },
      proof => { proof.lineage[0].originalRunId = 'foreign'; },
      proof => { proof.batch.attempt = 0; },
      proof => { proof.terminalReceipt.runId = 'foreign'; },
      proof => { proof.terminalReceipt.sessionId = 'foreign'; },
      proof => { proof.terminalReply.disposition = 'empty'; },
    ]) {
      continuedSession.mutateContinuation = mutate;
      assert.equal((await service.readTask(continued.id, 'alice')).status, 'running',
        'Foreign/replaced/unfinalized native continuation cannot settle a task');
    }
    delete continuedSession.mutateContinuation;
    const successorResults = await Promise.all(Array.from({ length: 4 }, () => service.readTask(continued.id, 'alice')));
    assert(successorResults.every(task => task.status === 'completed'));
    assert.equal(successorResults[0].continuity.handoff.result, 'Final native successor result');
    assert.equal((await repository.listEvents(continued.id)).filter(event => event.event_type === 'task.completed').length, 1);
    assert.equal((await history.get('alice', continued.conversationId)).messages.filter(message =>
      message.role === 'assistant' && message.content === 'Final native successor result').length, 1);
    const wrongBound = structuredClone(successorResults[0].native_projection.turn);
    wrongBound.sessionKey = 'foreign';
    wrongBound.continuation.requester.sessionKey = 'foreign';
    assert.equal(await repository.settleNativeConversation(yielded.id,
      wrongBound.runId, wrongBound), null, 'A receipt cannot settle a different durable task/root');
    assert.equal((await db.query('SELECT count(*)::int AS count FROM frost_agent_runs')).rows[0].count, 3);
    const app = express();
    app.use((req, _res, next) => { req.session = { username: req.headers['x-test-owner'] || 'alice' }; next(); });
    app.use('/tasks-api', createAgentRouter({ repository, service }));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}/tasks-api/tasks/`;
    const response = await fetch(base + interrupted.id);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /private/);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal((await response.json()).task.continuity.goal, interrupted.goal);
    assert.equal((await fetch(base + yielded.id, { headers: { 'x-test-owner': 'bob' } })).status, 404);
    assert(waitReads > 0, 'Controls must exercise the actual SDK callback snapshot');
    assert.equal(sends, 0, 'Recovery must not dispatch native work');
    assert.equal(effects, 0, 'Recovery must not repeat a completed effect');
    if (['owner', 'privacy'].includes(mutation)) assert.equal(mutationApplied, true);
    console.log('PASS continuity route, PostgreSQL process restart, exact receipt handoff, privacy and zero replay');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

if (process.argv[2]) {
  phase(...process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
} else {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-native-continuity-'));
  try {
    const run = (...args) => spawnSync(process.execPath, [__filename, ...args], { encoding: 'utf8', timeout: 60000 });
    const seed = path.join(directory, 'seed');
    fs.mkdirSync(seed);
    for (const stage of ['seed', 'recover']) {
      const target = stage === 'seed' ? seed : path.join(directory, 'positive');
      if (stage !== 'seed') fs.cpSync(seed, target, { recursive: true });
      const result = run(stage, target);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /PASS /, 'A clean exit without executed assertions is not success');
      process.stdout.write(result.stdout);
    }
    for (const [mutation, message] of [
      ['yield', /yielded root acknowledgment must not complete/],
      ['owner', /Foreign owner must not read/],
      ['privacy', /exclude events outside the task privacy scope/],
      ['replay', /Recovery must not dispatch native work/],
    ]) {
      const target = path.join(directory, `control-${mutation}`);
      fs.cpSync(seed, target, { recursive: true });
      const result = run('recover', target, mutation);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, message, `Planted ${mutation} control must fail the intended assertion`);
      console.log(`PASS planted ${mutation} regression rejected by its actual assertion`);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
