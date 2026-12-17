'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PGlite } = require('@electric-sql/pglite');
const { createFrostActionStore } = require('../lib/frostActionStore');
const { createAgentFabricRepository } = require('../migrate/agentFabricRepository');
const { createAgentFabric } = require('../lib/agentFabric');

async function dispatcherControls() {
  const timers = new Map();
  const cleared = new Set();
  let scans = 0;
  let boardScans = 0;
  let release;
  let fail = false;
  const errors = [];
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'lib', 'jobs', 'agentDispatch.js'), 'utf8'), {
    module,
    queueMicrotask,
    setInterval(callback, delay) {
      assert.equal(timers.has(delay), false, 'no duplicate timer');
      const timer = { callback, unrefed: false, unref() { this.unrefed = true; } };
      timers.set(delay, timer);
      return timer;
    },
    clearInterval(timer) { cleared.add(timer); },
    console,
  });
  const dispatcher = module.exports.createAgentDispatcher({
    service: {
      async recoverStaleTasks() {
        scans += 1;
        if (fail) throw new Error('database unavailable');
        await new Promise(resolve => { release = resolve; });
      },
    },
    async recoverActions() { boardScans += 1; return []; },
    logger: { warn() {}, error(...args) { errors.push(args.join(' ')); } },
  });
  assert.equal(dispatcher.start(), dispatcher, 'start returns dispatcher');
  assert.equal(dispatcher.start(), dispatcher, 'start is idempotent');
  assert.deepEqual([...timers.keys()].sort((a, b) => a - b), [15_000, 60_000]);
  assert.ok([...timers.values()].every(timer => timer.unrefed), 'both timers are unrefed');
  const tick = timers.get(60_000).callback;
  assert.equal(scans, 1, 'startup recovery');
  timers.get(15_000).callback();
  assert.equal(scans, 1, 'native queue polling does not start recovery');
  const pending = tick();
  assert.equal(scans, 1, 'no overlapping sweep');
  release();
  await pending;
  assert.equal(boardScans, 1);
  fail = true;
  await tick();
  assert.equal(errors.length, 1);
  assert.match(errors[0], /database unavailable/, 'recovery errors are visible');
  fail = false;
  const last = tick();
  let closed = false;
  const closing = dispatcher.close().then(() => { closed = true; });
  await Promise.resolve();
  assert.deepEqual(cleared, new Set(timers.values()), 'close clears both timers');
  assert.equal(closed, false, 'close waits for in-flight recovery');
  release();
  await last;
  await closing;
  assert.equal(closed, true);
}

async function main() {
  await dispatcherControls();
  const db = new PGlite();
  const schema = fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8');
  const client = { query: (...args) => db.query(...args), release() {} };
  const pool = { ...client, connect: async () => client };
  const store = createFrostActionStore(() => pool);
  const repository = createAgentFabricRepository(pool);
  try {
    for (const table of [
      'frost_boards', 'frost_board_actions', 'frost_agent_tasks', 'frost_agent_runs',
      'frost_agent_events', 'frost_agent_approvals', 'frost_agent_artifacts', 'frost_agent_handoffs',
    ]) {
      const statement = schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\([\\s\\S]*?\\n\\);`));
      assert.ok(statement, `actual schema must contain ${table}`);
      await db.exec(statement[0].replaceAll('uuid_generate_v4()', 'gen_random_uuid()'));
    }
    await db.exec('ALTER TABLE frost_agent_tasks ADD COLUMN IF NOT EXISTS activity_hidden_at TIMESTAMPTZ');
    await db.exec("ALTER TABLE frost_agent_tasks ADD COLUMN IF NOT EXISTS lifecycle_state VARCHAR(40) NOT NULL DEFAULT 'received'");
    await db.exec('ALTER TABLE frost_agent_tasks ADD COLUMN IF NOT EXISTS verified_result JSONB');
    await db.exec("INSERT INTO frost_boards (slug, checksum) VALUES ('test', 'checksum'); BEGIN;");
    const boardIds = new Map();
    async function board(name, status, idle, extra = {}) {
      const { rows } = await db.query(
        `INSERT INTO frost_board_actions
         (board_slug, board_checksum, item_id, item_label, runtime, action_type,
          capability, authorization_mode, requested_by, idempotency_key, status,
          updated_at, not_before, expires_at, lease_expires_at, claimed_by, claim_count)
         VALUES ('test','checksum',$1,$1,'openclaw','send','message.send','execute',
          'owner',$1,$2,NOW()-$3::interval,NOW()+$4::interval,NOW()+$5::interval,
          CASE WHEN $6::text IS NULL THEN NULL ELSE NOW()+$6::interval END,'old-worker',$7)
         RETURNING id`,
        [name, status, idle, extra.due || '-1 hour', extra.expiry || '1 day',
          extra.lease || null, extra.claims || 0]
      );
      boardIds.set(name, rows[0].id);
      return rows[0].id;
    }
    await board('young', 'queued', '29 minutes 59 seconds');
    await board('threshold', 'queued', '30 minutes');
    await board('expired', 'queued', '2 hours', { expiry: '-1 minute' });
    await board('future', 'queued', '2 hours', { due: '1 hour' });
    await board('just-due', 'queued', '2 hours', { due: '-1 minute' });
    await board('live-lease', 'running', '2 hours', { lease: '1 minute', claims: 1 });
    await board('lost-send', 'running', '30 minutes', { lease: '-1 minute', claims: 1 });
    await board('missing-lease', 'running', '2 hours', { claims: 1 });
    await board('approval', 'needs_approval', '2 hours');
    await board('done', 'completed', '2 hours');
    await board('failed', 'failed', '2 hours');
    const recovered = await store.recoverStaleActions();
    assert.deepEqual(new Set(recovered.map(row => row.item_id)),
      new Set(['threshold', 'expired', 'lost-send', 'missing-lease']));
    assert.ok(recovered.every(row => row.status === 'failed' && row.completed_at && !row.lease_expires_at));
    const lost = recovered.find(row => row.item_id === 'lost-send');
    assert.match(lost.error, /Outcome is unknown/);
    assert.deepEqual(lost.receipt, {}, 'no manufactured success receipt');
    assert.equal(lost.claim_count, 1, 'no replay');
    assert.equal((await store.recoverStaleActions()).length, 0, 'idempotent recovery');
    const ownerRows = await store.listForOwner('owner');
    assert.ok(ownerRows.find(row => row.item_id === 'lost-send').error);
    assert.equal(ownerRows.filter(row => ['queued', 'running'].includes(row.status)).length, 4,
      'active counter projection excludes recovered rows');

    const taskIds = new Map();
    async function task(name, status, idle, run = null) {
      const { rows } = await db.query(
        `INSERT INTO frost_agent_tasks (owner,title,objective,status,runtime_id,agent_id,correlation_id,updated_at,cancellation_state)
         VALUES ('owner',$1,'test',$2,'openclaw','main',$1,NOW()-$3::interval,$4) RETURNING id`,
        [name, status, idle, status === 'cancellation_requested' ? 'requested' : null]
      );
      const id = rows[0].id;
      taskIds.set(name, id);
      if (run) {
        await db.query(
          `INSERT INTO frost_agent_runs (task_id,runtime_id,status,result_summary,error_code,completed_at)
           VALUES ($1,'openclaw',$2,$3,$4,CASE WHEN $5 THEN NOW()-INTERVAL '1 hour' ELSE NULL END)`,
          [id, run.status, run.summary || null, run.error || null, run.terminal !== false]
        );
      }
      return id;
    }
    await task('young', 'queued', '29 minutes 59 seconds');
    await task('queued', 'queued', '30 minutes');
    await task('orphan', 'running', '30 minutes', { status: 'running', terminal: false });
    await task('completed-run', 'running', '2 hours', { status: 'completed', summary: 'Verified result' });
    await task('failed-run', 'running', '2 hours', { status: 'failed', error: 'tool_timeout' });
    await task('cancelled-run', 'cancellation_requested', '2 hours', { status: 'cancelled' });
    await task('unconfirmed-cancel', 'cancellation_requested', '2 hours');
    await task('cancel-vs-complete', 'cancellation_requested', '2 hours', { status: 'completed', summary: 'Result' });
    await task('empty-success', 'running', '2 hours', { status: 'completed' });
    await task('active', 'running', '2 hours', { status: 'running', terminal: false });
    await task('approval-wait', 'waiting_for_approval', '2 hours');
    await task('delegated', 'delegated', '2 hours');
    await task('done', 'completed', '2 hours');
    for (const status of ['pending', 'resolving']) {
      const id = await task(status, 'running', '2 hours');
      await db.query(
        `INSERT INTO frost_agent_approvals (task_id,action_type,safe_summary,status)
         VALUES ($1,'send','Approval',$2)`, [id, status]
      );
    }
    const service = createAgentFabric({ repository });
    const published = [];
    const enqueued = new Set();
    service.setDispatcher({ async enqueue(id) { enqueued.add(id); } });
    service.events.on('*', event => published.push(event));
    const originalRecovery = repository.recoverStaleTasks;
    repository.recoverStaleTasks = async ids => {
      assert.deepEqual(ids, [], 'service supplies local active exclusion list');
      return originalRecovery([taskIds.get('active')]);
    };
    await service.recoverStaleTasks();
    assert.ok(enqueued.has(taskIds.get('queued')), 'stale unclaimed work is offered for dispatch');
    assert.ok(!published.some(event => event.task_id === taskIds.get('queued')),
      'unclaimed queued work does not receive a terminal event');
    assert.equal(published.length, 7, 'one durable SSE event per recovered task');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM frost_agent_events')).rows[0].n, 7);
    const tasks = (await db.query('SELECT * FROM frost_agent_tasks')).rows;
    const get = name => tasks.find(row => row.id === taskIds.get(name));
    assert.equal(get('young').status, 'queued');
    assert.equal(get('queued').status, 'queued', 'unclaimed queued work remains dispatchable');
    assert.equal(get('orphan').error_code, 'stale_execution');
    assert.match(get('orphan').current_activity, /Outcome unknown/);
    assert.equal(get('completed-run').status, 'completed');
    assert.equal(get('completed-run').result_summary, 'Verified result');
    assert.equal(get('completed-run').progress, 100);
    assert.equal(get('failed-run').error_code, 'tool_timeout');
    assert.equal(get('cancelled-run').status, 'cancelled');
    assert.equal(get('cancelled-run').cancellation_state, 'confirmed');
    assert.equal(get('unconfirmed-cancel').status, 'failed');
    assert.equal(get('unconfirmed-cancel').cancellation_state, 'unconfirmed');
    assert.equal(get('cancel-vs-complete').status, 'failed');
    assert.equal(get('cancel-vs-complete').result_summary, null, 'no success-looking cancelled result');
    assert.equal(get('empty-success').status, 'failed', 'empty run is not completion evidence');
    for (const name of ['active', 'pending', 'resolving']) assert.equal(get(name).status, 'running');
    assert.equal(get('approval-wait').status, 'waiting_for_approval');
    assert.equal(get('delegated').status, 'delegated');
    assert.equal(get('done').status, 'completed');
    assert.equal((await db.query(
      'SELECT status FROM frost_agent_runs WHERE task_id=$1', [taskIds.get('orphan')]
    )).rows[0].status, 'failed', 'orphan run counter also terminalizes');
    await service.recoverStaleTasks();
    assert.equal(published.length, 7, 'no duplicate audit/SSE events');
    for (const cancelling of [false, true]) {
      const parentId = await task(`handoff-parent-${cancelling}`,
        cancelling ? 'cancellation_requested' : 'delegated', '2 hours');
      await db.query(
        `UPDATE frost_agent_tasks SET repository_context='{"handoffOutcome":{}}'::jsonb WHERE id=$1`,
        [parentId]
      );
      const childId = await task(`handoff-child-${cancelling}`,
        cancelling ? 'cancellation_requested' : 'running', '29 minutes 59 seconds');
      await db.query('UPDATE frost_agent_tasks SET parent_task_id=$2 WHERE id=$1', [childId, parentId]);
      await service.recoverStaleTasks();
      assert.equal((await repository.getTask(parentId, 'owner')).status,
        cancelling ? 'cancellation_requested' : 'delegated',
        'age alone cannot kill a parent waiting for a live child');
      await db.query(
        "UPDATE frost_agent_tasks SET updated_at=NOW()-INTERVAL '31 minutes' WHERE id=$1", [childId]
      );
      await service.recoverStaleTasks();
      const parent = await repository.getTask(parentId, 'owner');
      assert.equal(parent.status, 'failed', 'recovered child terminal event reconciles its parent');
      assert.equal(parent.error_code, cancelling ? 'cancellation_unconfirmed' : 'handoff_failed');
      if (cancelling) {
        assert.equal(parent.cancellation_state, 'unconfirmed',
          'unknown child stop must not fabricate confirmed parent cancellation');
      }
      assert.ok(published.some(event => event.task_id === parentId && event.event_type === 'task.failed'),
        'parent reconciliation publishes its own durable terminal event');
    }
    assert.ok(await repository.claimRun(taskIds.get('queued'), 'openclaw'),
      'unclaimed queued work can be dispatched');
    assert.equal(await repository.claimRun(taskIds.get('queued'), 'openclaw'), null,
      'claimed work cannot be dispatched twice');
    await db.query('UPDATE frost_agent_tasks SET updated_at=NOW() WHERE id=$1', [taskIds.get('young')]);
    await db.exec('COMMIT');

    const late = await store.acknowledge({
      id: lost.id, runtime: 'openclaw', workerId: 'old-worker', status: 'completed',
      receipt: { summary: 'Late unverified completion' },
    });
    assert.equal(late.status, 'failed', 'late acknowledgement cannot revive stale execution');
    assert.deepEqual(late.receipt, {});

    let finishActive;
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    const activeId = await task('local-active', 'queued', '1 minute');
    const live = createAgentFabric({
      repository,
      adapters: new Map([['openclaw', {
        startTask() {
          started();
          return new Promise(resolve => { finishActive = resolve; });
        },
      }]]),
    });
    const execution = live.executeTask(activeId);
    await ready;
    await db.query("UPDATE frost_agent_tasks SET updated_at=NOW()-INTERVAL '1 hour' WHERE id=$1", [activeId]);
    repository.recoverStaleTasks = ids => {
      assert.deepEqual(ids, [activeId], 'actual executing run is excluded even when idle');
      return originalRecovery([...ids, taskIds.get('active')]);
    };
    await live.recoverStaleTasks();
    assert.equal((await repository.getTask(activeId, 'owner')).status, 'running');
    finishActive({ ok: true, text: 'Bounded result' });
    await execution;
    assert.equal((await repository.getTask(activeId, 'owner')).status, 'completed');

    // An expired lease younger than the recovery ceiling must not replay either.
    await board('no-replay', 'running', '10 minutes', { lease: '-1 minute', claims: 1 });
    await db.query("UPDATE frost_board_actions SET status='failed' WHERE status='queued'");
    assert.equal(await store.claim('openclaw', 'new-worker'), null);
    assert.equal((await db.query(
      'SELECT claim_count FROM frost_board_actions WHERE id=$1', [boardIds.get('no-replay')]
    )).rows[0].claim_count, 1);

    await db.exec('BEGIN');
    for (let i = 0; i < 105; i += 1) await board(`batch-${i}`, 'queued', '1 hour');
    assert.equal((await store.recoverStaleActions()).length, 100, 'bounded board batch');
    assert.equal((await store.recoverStaleActions()).length, 5);
    assert.equal((await store.recoverStaleActions()).length, 0);
    for (let i = 0; i < 105; i += 1) await task(`batch-${i}`, 'running', '1 hour');
    assert.equal((await originalRecovery([taskIds.get('active')])).length, 100, 'bounded task batch');
    assert.equal((await originalRecovery([taskIds.get('active')])).length, 5);
    assert.equal((await originalRecovery([taskIds.get('active')])).length, 0);
    await db.exec('COMMIT');
    const queued = await task('stale-admission', 'queued', '30 minutes');
    assert.ok(await repository.claimRun(queued, 'openclaw'),
      'unclaimed queued tasks can start after 30 minutes');
    assert.equal(await repository.claimRun(queued, 'openclaw'), null,
      'claimed tasks cannot start twice');
    const staleBoard = await board('stale-admission', 'queued', '30 minutes');
    assert.equal(await store.claim('openclaw', 'new-worker'), null,
      'stale queued actions cannot execute before the sweep');
    assert.equal((await store.getForOwner(staleBoard, 'owner')).claim_count, 0);
    console.log('Stale actions: real PostgreSQL 29:59/30:00 controls, receipts, cancellation, approval, counters, no replay and bounded batches passed');
  } finally {
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
