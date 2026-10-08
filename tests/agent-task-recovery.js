'use strict';

const assert = require('assert');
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

  console.log('Agent task recovery: 13 checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
