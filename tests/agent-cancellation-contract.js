'use strict';

// Fake transport/DOM controls do not prove native execution or physical stop.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create } = require('../public/js/agent-task-recovery');
const { createAgentRouter } = require('../lib/agentRouter');

const task = { id: '05114493-ae15-4b0a-9d88-14211ab1d32a', status: 'running' };
const flush = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
}

class EventSource {
  constructor() { this.listeners = new Map(); EventSource.last = this; }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
  emit(name, payload) { this.listeners.get(name)({ data: JSON.stringify(payload) }); }
  close() { this.closed = true; }
}

function recovery(fetch, factory = create) {
  const timers = new Map();
  const observations = { terminals: [], snapshots: [], reconnects: [] };
  let timerId = 0;
  const handle = factory({
    task, EventSource, fetch,
    schedule(callback, delay) { timers.set(++timerId, { callback, delay }); return timerId; },
    cancelSchedule(id) { timers.delete(id); },
    onProgress() {},
    onSnapshot(value) { observations.snapshots.push(value); },
    onTerminal(value) { observations.terminals.push(value); },
    onReconnecting(value, error) { observations.reconnects.push({ value, error }); },
  }).start();
  return {
    handle, timers, observations, source: EventSource.last,
    tick() {
      assert.equal(timers.size, 1, 'exactly one scheduled reconciliation');
      const [id, timer] = timers.entries().next().value;
      timers.delete(id);
      timer.callback();
      return timer.delay;
    },
  };
}

const response = status => ({ ok: true, json: async () => ({ task: { ...task, status } }) });
const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
const cancelSource = app.match(/function createAgentTaskCancelControl\(task, reconcile\) \{[\s\S]*?\n      \}/)?.[0];
assert.ok(cancelSource, 'extract actual production cancel control');

function cancelControl(fetch, { confirm = true, source = cancelSource, initialTask = task } = {}) {
  const requests = [];
  let reconciliations = 0;
  let confirmations = 0;
  const context = {
    document: {
      createElement() {
        return { children: [], listeners: {}, disabled: false,
          append(...values) { this.children.push(...values); },
          addEventListener(name, callback) { this.listeners[name] = callback; } };
      },
    },
    window: {
      confirm() { confirmations++; return confirm; },
      snfxCsrfToken: () => 'inert-csrf',
      snfxCsrfFetch(url, init) { requests.push({ url, init }); return fetch(url, init); },
    },
  };
  const factory = vm.runInNewContext(`(${source})`, context);
  const controls = factory(initialTask, () => { reconciliations++; });
  const [button, status, forceButton] = controls.children;
  return { button, status, forceButton, controls, requests,
    click() { button.listeners.click(); },
    forceRelease() { forceButton.listeners.click(); },
    get reconciliations() { return reconciliations; },
    get confirmations() { return confirmations; } };
}

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`ok ${name}`);
}

async function stoppedFetch(factory = create) {
  const pending = deferred();
  const f = recovery(() => pending.promise, factory);
  const request = f.handle.reconcile(false);
  f.handle.stop();
  pending.resolve(response('cancelled'));
  await request;
  assert.equal(f.source.closed, true);
  assert.equal(f.observations.terminals.length, 0, 'stopped observer cannot receive a late terminal');
  assert.equal(f.observations.snapshots.length, 0, 'stopped observer cannot publish a late snapshot');
  assert.equal(f.timers.size, 0);
}

(async () => {
  await check('observer stop suppresses an already-in-flight cancelled GET', () => stoppedFetch());
  await check('cancelled GET wins over a misleading completed SSE hint exactly once', async () => {
    let requests = 0;
    const f = recovery(async () => { requests++; return response('cancelled'); });
    f.source.emit('task.completed', { status: 'completed' });
    await flush();
    assert.equal(f.observations.terminals.length, 1);
    assert.equal(f.observations.terminals[0].status, 'cancelled');
    f.source.emit('task.completed', {});
    f.source.onerror();
    await flush();
    assert.equal(requests, 1);
    assert.equal(f.timers.size, 0);
  });
  await check('cancel request SSE is nonterminal until authoritative cancellation is observed', async () => {
    const states = ['cancellation_requested', 'cancelled'];
    const f = recovery(async () => response(states.shift()));
    f.source.emit('task.cancellation_requested', { status: 'cancellation_requested' });
    assert.equal(f.observations.terminals.length, 0);
    await f.handle.reconcile(false);
    assert.equal(f.observations.terminals.length, 0);
    assert.equal(f.tick(), 5000);
    await flush();
    assert.equal(f.observations.terminals[0].status, 'cancelled');
    assert.equal(f.timers.size, 0);
  });
  await check('transport failures use capped GET-only backoff and recover to cancelled', async () => {
    let requests = 0;
    const f = recovery(async (url, options) => {
      requests++;
      assert.equal(url, '/api/frost/tasks/' + task.id);
      assert.deepEqual(options, { cache: 'no-store' });
      if (requests <= 7) throw new Error('inert disconnected transport');
      return response('cancelled');
    });
    f.source.onerror();
    await flush();
    const delays = [];
    while (f.observations.terminals.length === 0) {
      assert.ok(delays.length < 9, 'bounded fake timer execution');
      delays.push(f.tick());
      await flush();
    }
    assert.deepEqual(delays, [1000, 2000, 4000, 8000, 15000, 15000, 15000]);
    assert.equal(requests, 8);
    assert.equal(f.observations.terminals[0].status, 'cancelled');
  });
  await check('stopping during a pending retry removes timers and ignores late SSE', async () => {
    let requests = 0;
    const f = recovery(async () => { requests++; throw new Error('inert offline'); });
    f.source.onerror();
    await flush();
    assert.equal(f.timers.size, 1);
    f.handle.stop();
    f.source.emit('task.cancelled', {});
    f.source.onerror();
    await flush();
    assert.equal(f.timers.size, 0);
    assert.equal(requests, 1);
    assert.equal(f.observations.terminals.length, 0);
  });
  await check('malformed SSE progress reconciles with GET instead of asserting terminal state', async () => {
    const f = recovery(async () => response('cancelled'));
    f.source.listeners.get('task.cancellation_requested')({ data: '{invalid' });
    await flush();
    assert.equal(f.observations.terminals.length, 1);
    assert.equal(f.observations.terminals[0].status, 'cancelled');
  });
  await check('cancel button posts only its exact task and blocks rapid repeated submission', async () => {
    const pending = deferred();
    const f = cancelControl(() => pending.promise);
    f.click();
    f.click();
    assert.equal(f.requests.length, 1);
    assert.equal(f.confirmations, 1);
    assert.equal(f.requests[0].url, '/api/frost/tasks/' + task.id + '/cancel');
    assert.equal(f.requests[0].init.method, 'POST');
    assert.equal(f.requests[0].init.headers['X-CSRF-Token'], 'inert-csrf');
    assert.equal(f.requests[0].init.body, '{}');
    pending.resolve(response('cancellation_requested'));
    await flush();
    assert.equal(f.status.textContent, 'Task status: cancellation requested');
    assert.equal(f.reconciliations, 1);
    assert.equal(f.button.disabled, true);
  });
  await check('declined cancel confirmation performs no request or state change', async () => {
    const f = cancelControl(() => { throw new Error('must not fetch'); }, { confirm: false });
    f.click();
    assert.equal(f.requests.length, 0);
    assert.equal(f.reconciliations, 0);
    assert.equal(f.button.disabled, false);
  });
  await check('unconfirmed cancellation displays actionable persisted diagnostic as text without claiming stop', async () => {
    const diagnostic = '[native_exact_abort_unavailable] Exact-run cancellation API unavailable; task remains unsettled.';
    const f = cancelControl(async () => ({ ok: true, json: async () => ({
      task: { ...task, status: 'cancellation_requested', current_activity: diagnostic },
    }) }));
    f.click();
    await flush();
    assert.equal(f.status.textContent, diagnostic);
    assert.equal(f.reconciliations, 1);
    assert.equal(f.button.disabled, true);
    assert.equal(f.status.innerHTML, undefined, 'No diagnostic HTML execution');
  });
  await check('force release requires the exact unconfirmed native task and validates its terminal receipt', async () => {
    const nativeTask = { ...task, status: 'cancellation_requested', cancellation_state: 'unconfirmed',
      runtime_id: 'openclaw', repository_context: { nativeAgent: { origin: 'openclaw-native-v1' } } };
    const diagnostic = 'Native stop unavailable; the task remains unsettled.';
    const released = { ...nativeTask, status: 'failed', cancellation_state: 'force_released',
      error_code: 'native_cancellation_force_released',
      current_activity: 'Conversation force-released; the native action may still be running' };
    const f = cancelControl(async url => {
      assert.equal(url, '/api/frost/tasks/' + task.id + '/force-release');
      return { ok: true, json: async () => ({ task: released }) };
    }, { initialTask: nativeTask });
    assert.equal(f.forceButton.hidden, false, 'An already-unconfirmed task exposes release immediately on load');
    f.controls.updateTask({ ...nativeTask, current_activity: diagnostic });
    assert.equal(f.forceButton.hidden, false);
    assert.equal(f.status.textContent, diagnostic);
    f.forceRelease();
    await flush();
    assert.equal(f.requests[0].url, '/api/frost/tasks/' + task.id + '/force-release');
    assert.equal(f.requests[0].init.method, 'POST');
    assert.equal(f.requests[0].init.headers['X-CSRF-Token'], 'inert-csrf');
    assert.equal(f.forceButton.hidden, true);
    assert.equal(f.status.textContent, released.current_activity);
    assert.equal(f.reconciliations, 1);
  });
  await check('force release route is owner-scoped and audited', async () => {
    const calls = [];
    const router = createAgentRouter({
      repository: {}, readIntegrations: () => ({}),
      audit: (...args) => calls.push(['audit', ...args]),
      service: { forceReleaseNativeCancellation: async (id, username) => {
        calls.push(['release', id, username]);
        return username === 'alice'
          ? { ok: true, task: { id, status: 'failed', error_code: 'native_cancellation_force_released' } }
          : { ok: false, status: 404, error: 'Task not found' };
      } },
    });
    const route = router.stack.find(layer => layer.route
      && layer.route.path === '/tasks/:taskId/force-release').route.stack[0].handle;
    for (const username of ['alice', 'bob']) {
      const result = {
        status(code) { this.code = code; return this; },
        json(body) { this.body = body; return this; },
      };
      await route({ params: { taskId: task.id }, session: { username }, ip: '127.0.0.1' },
        result, error => { throw error; });
      assert.equal(result.code || 200, username === 'alice' ? 200 : 404);
    }
    assert.deepEqual(calls.slice(0, 2), [
      ['release', task.id, 'alice'], ['audit', 'alice', 'frost.task.force_release',
        { taskId: task.id }, '127.0.0.1'],
    ]);
    assert.deepEqual(calls[2], ['release', task.id, 'bob']);
  });
  await check('ambiguous cancellation transport failure is visible and is never auto-replayed', async () => {
    const f = cancelControl(async () => { throw new Error('inert uncertain cancellation'); });
    f.click();
    await flush();
    assert.equal(f.status.textContent, 'inert uncertain cancellation');
    assert.equal(f.button.disabled, false);
    assert.equal(f.requests.length, 1);
    assert.equal(f.reconciliations, 0);
  });
  await check('non-OK or missing-status cancellation receipts never claim cancellation', async () => {
    for (const reply of [
      { ok: false, json: async () => ({ error: 'Exact run is already settled' }) },
      { ok: true, json: async () => ({}) },
    ]) {
      const f = cancelControl(async () => reply);
      f.click();
      await flush();
      assert.equal(f.button.disabled, false);
      assert.equal(f.reconciliations, 0);
      assert.doesNotMatch(f.status.textContent, /^Task status:/);
    }
  });
  await check('planted stopped-observer guard removal fails the actual late-snapshot control', async () => {
    const original = create.toString();
    const needle = 'if (stopped) return null;';
    assert.ok(original.includes(needle), 'mutation must match actual stopped snapshot guard');
    const mutated = original.replace(needle, '');
    const broken = vm.runInNewContext(`(${mutated})`, {
      TERMINAL_STATUSES: new Set(['completed', 'failed', 'cancelled']),
      PROGRESS_EVENTS: [], PASSIVE_EVENTS: [], TERMINAL_EVENTS: [],
      RETRY_DELAYS_MS: [1000], TASK_RECONCILE_MS: 5000, console,
    });
    await assert.rejects(stoppedFetch(broken), /stopped observer cannot publish a late snapshot/);
  });
  await check('planted duplicate-click guard removal fails the actual cancel submission control', async () => {
    const needle = 'button.disabled || ';
    assert.ok(cancelSource.includes(needle), 'mutation must match actual duplicate-click guard');
    const pending = deferred();
    const f = cancelControl(() => pending.promise, { source: cancelSource.replace(needle, '') });
    f.click();
    f.click();
    assert.throws(() => assert.equal(f.requests.length, 1), assert.AssertionError);
    pending.resolve(response('cancellation_requested'));
    await flush();
  });
  console.log(`Cancellation/recovery contract: ${passed} checks passed (fake transport/DOM; no physical-stop proof)`);
})().catch(error => { console.error(error); process.exitCode = 1; });
