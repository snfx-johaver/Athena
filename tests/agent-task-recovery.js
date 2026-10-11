'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { create } = require('../public/js/agent-task-recovery');

class FakeEventSource {
  constructor(url) {
    this.url = url;
    this.listeners = new Map();
    this.closed = false;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }

  emit(type, data = {}) {
    for (const listener of this.listeners.get(type) || []) {
      listener({ type, data: JSON.stringify(data) });
    }
  }

  close() {
    this.closed = true;
  }
}
FakeEventSource.instances = [];

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function main() {
  const scheduled = [];
  const fetches = [];
  const reconnecting = [];
  const terminal = [];
  const events = [];
  let endCalls = 0;
  const task = { id: '05114493-ae15-4b0a-9d88-14211ab1d32a', title: 'Recover me' };
  const states = [
    { status: 'running', current_activity: 'Still working' },
    { status: 'completed', result_summary: 'Recovered result' },
  ];

  create({
    task,
    EventSource: FakeEventSource,
    fetch(url, options) {
      fetches.push({ url, options });
      const next = states.shift();
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ task: { ...task, ...next } }),
      });
    },
    schedule(fn, delay) {
      scheduled.push({ fn, delay });
      return scheduled.length;
    },
    cancelSchedule() {},
    onProgress() {},
    onEvent(type, data) { events.push([type, data.id]); },
    onReconnecting(latest) { reconnecting.push(latest); },
    onTerminal(latest) {
      terminal.push(latest);
      endCalls += 1;
    },
  }).start();

  const source = FakeEventSource.instances[0];
  source.emit('task.approval_requested', { id: 'event-approval' });
  source.emit('task.artifact_created', { id: 'event-artifact' });
  source.emit('task.handoff_received', { id: 'event-handoff' });
  assert.deepStrictEqual(events, [
    ['task.approval_requested', 'event-approval'],
    ['task.artifact_created', 'event-artifact'],
    ['task.handoff_received', 'event-handoff'],
  ]);
  source.onerror();
  await flush();
  assert.strictEqual(fetches.length, 1, 'SSE failure must immediately reconcile through authenticated GET');
  assert.strictEqual(fetches[0].url, '/api/frost/tasks/' + encodeURIComponent(task.id));
  assert.deepStrictEqual(fetches[0].options, { cache: 'no-store' });
  assert.strictEqual(reconnecting.at(-1).status, 'running');
  assert.strictEqual(scheduled[0].delay, 1000, 'nonterminal recovery must use bounded backoff');

  scheduled.shift().fn();
  await flush();
  assert.strictEqual(terminal.length, 1);
  assert.strictEqual(terminal[0].result_summary, 'Recovered result');
  assert.strictEqual(endCalls, 1, 'terminal recovery must end the chat turn exactly once');
  assert.strictEqual(source.closed, true);

  source.emit('task.completed');
  source.onerror();
  await flush();
  assert.strictEqual(fetches.length, 2, 'late duplicate events must not trigger another reconciliation');
  assert.strictEqual(endCalls, 1, 'late duplicate events must not end the turn twice');

  const immediateTerminal = [];
  FakeEventSource.instances = [];
  create({
    task,
    EventSource: FakeEventSource,
    fetch: () => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ task: { ...task, status: 'failed', error_code: 'runtime_failed' } }),
    }),
    onProgress() {},
    onReconnecting() {},
    onTerminal(latest) { immediateTerminal.push(latest); },
  }).start();
  FakeEventSource.instances[0].emit('task.failed');
  await flush();
  assert.strictEqual(immediateTerminal[0].error_code, 'runtime_failed',
    'terminal SSE must still render the authoritative GET payload');

  {
    const timers = new Map();
    let timerId = 0;
    let polls = 0;
    let completions = 0;
    const reconnectMessages = [];
    const snapshots = [
      { ...task, status: 'running' },
      { ...task, status: 'completed', result_summary: 'Completed without a terminal SSE event' },
    ];
    const handle = create({
      task,
      EventSource: FakeEventSource,
      fetch: () => {
        polls++;
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ task: snapshots.shift() }) });
      },
      schedule(fn, delay) { timers.set(++timerId, { fn, delay }); return timerId; },
      cancelSchedule(id) { timers.delete(id); },
      onProgress() {},
      onReconnecting(latest) { reconnectMessages.push(latest); },
      onTerminal(latest) {
        assert.strictEqual(latest.result_summary, 'Completed without a terminal SSE event');
        completions++;
      },
    }).start();
    const liveSource = FakeEventSource.instances.at(-1);
    liveSource.onopen();
    liveSource.onopen();
    assert.strictEqual(timers.size, 1, 'duplicate opens retain exactly one completion watchdog');
    assert.strictEqual([...timers.values()][0].delay, 5000, 'healthy task reconciliation is bounded');
    function tick() {
      const [id, timer] = timers.entries().next().value;
      timers.delete(id);
      timer.fn();
    }
    tick();
    await flush();
    assert.strictEqual(reconnectMessages.length, 0, 'healthy snapshots must not claim disconnection');
    assert.strictEqual(timers.size, 1, 'a nonterminal healthy snapshot schedules another check');
    tick();
    await flush();
    assert.strictEqual(polls, 2);
    assert.strictEqual(completions, 1, 'lost terminal SSE still completes the composer exactly once');
    assert.strictEqual(liveSource.closed, true);
    assert.strictEqual(timers.size, 0, 'terminal completion cancels all watchdog timers');
    liveSource.emit('task.completed');
    await handle.reconcile(true);
    assert.strictEqual(completions, 1, 'late terminal signals cannot duplicate completion');
  }

  {
    const timers = new Map();
    let timerId = 0;
    let settleSnapshot;
    let requests = 0;
    const results = [];
    const handle = create({
      task,
      EventSource: FakeEventSource,
      fetch: () => {
        requests++;
        if (requests === 1) {
          return new Promise(resolve => { settleSnapshot = resolve; });
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ task: { ...task, status: 'completed', result_summary: 'Raced completion' } }),
        });
      },
      schedule(fn, delay) { timers.set(++timerId, { fn, delay }); return timerId; },
      cancelSchedule(id) { timers.delete(id); },
      onProgress() {},
      onReconnecting() {},
      onTerminal(latest) { results.push(latest); },
    }).start();
    const racingSource = FakeEventSource.instances.at(-1);
    racingSource.onopen();
    const pending = handle.reconcile(false);
    racingSource.emit('task.completed');
    racingSource.onopen();
    assert.strictEqual(requests, 1, 'terminal hint during GET coalesces instead of overlapping fetches');
    settleSnapshot({
      ok: true,
      json: () => Promise.resolve({ task: { ...task, status: 'running' } }),
    });
    await pending;
    assert.strictEqual(timers.size, 1);
    const [id, immediate] = timers.entries().next().value;
    assert.strictEqual(immediate.delay, 0, 'pending terminal hint schedules a fresh GET after in-flight cleanup');
    timers.delete(id);
    immediate.fn();
    await flush();
    assert.strictEqual(requests, 2);
    assert.strictEqual(results.length, 1, 'stale nonterminal snapshot cannot swallow terminal completion');
    assert.strictEqual(results[0].result_summary, 'Raced completion');
    assert.strictEqual(timers.size, 0);
  }

  {
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const handler = app.match(/onTerminal: function\(latest\) \{([\s\S]*?)\n            \},/);
    assert.ok(handler, 'real task completion renderer must be extractable');
    for (const status of ['completed', 'failed', 'cancelled']) {
      let unlocked = 0;
      const history = [];
      const persisted = [];
      const context = {
        updateRequestPath() {},
        requestPath: { id: 'request-1' },
        agentLabel: 'GRID',
        taskMessage: {},
        formatMarkdown: value => value,
        appendExecutionVisibility() {},
        taskExecution: { agentId: 'grid', agentName: 'GRID' },
        chatHistory: history,
        persistDurableMessage: (...args) => persisted.push(args),
        taskRuntime: 'openclaw',
        task,
        endChatTurn() { unlocked++; },
      };
      const onTerminal = vm.runInNewContext(`(function(latest) { ${handler[1]} })`, context);
      create({
        task,
        EventSource: FakeEventSource,
        fetch: () => Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ task: { ...task, status, result_summary: 'Actual GRID result' } }),
        }),
        onProgress() {},
        onReconnecting() {},
        onTerminal,
      }).start();
      FakeEventSource.instances.at(-1).emit('task.' + status);
      await flush();
      assert.strictEqual(unlocked, 1, `${status} must execute actual composer cleanup`);
      assert.strictEqual(history[0].content, 'Actual GRID result');
      assert.strictEqual(persisted[0][2].runtimeId, 'openclaw');
      context.formatMarkdown = () => { throw new Error('planted renderer failure'); };
      assert.throws(() => onTerminal({ ...task, status }), /planted renderer failure/);
      assert.strictEqual(unlocked, 2, 'renderer failure must still unlock composer in finally');
    }
  }

  console.log('Agent task recovery: error recovery, healthy-stream watchdog and terminal races passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
