'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');
const { create, createHandoffReportPoller, createAgentModelChoicePoller,
  createChatTurnRegistry, createChatTurnLookup } = require('../public/js/agent-task-recovery');
const { createAgentRouter } = require('../lib/agentRouter');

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
  {
    const conversationId = '00000000-0000-4000-8000-000000000001';
    const otherConversation = '00000000-0000-4000-8000-000000000002';
    const turnId = '00000000-0000-4000-8000-000000000003';
    const entries = new Map();
    const storage = {
      get length() { return entries.size; },
      key(index) { return [...entries.keys()][index] || null; },
      setItem(key, value) { entries.set(key, value); },
      removeItem(key) { entries.delete(key); },
    };
    createChatTurnRegistry(storage).save(conversationId, turnId);
    const registry = createChatTurnRegistry(storage);
    assert.deepEqual(registry.list(conversationId), [turnId], 'a reload finds the original turn');
    assert.deepEqual(registry.list(otherConversation), [], 'turn recovery is conversation scoped');
    assert(!JSON.stringify([...entries]).includes('private objective'), 'the registry does not store prompt text');
    const scheduled = [], found = [], errors = [], requests = [];
    let responses = [
      { ok: false, status: 404 },
      { ok: true, json: async () => ({ task: { id: 'task', objective: 'private objective',
        correlation_id: turnId, repository_context: { nativeAgent: {
          origin: 'openclaw-native-v1', binding: 'native-chat-turn-v1', conversationId: otherConversation,
        } } } }) },
      { ok: true, json: async () => ({ task: { id: 'task', objective: 'private objective',
        correlation_id: turnId, repository_context: { nativeAgent: {
          origin: 'openclaw-native-v1', binding: 'native-chat-turn-v1', conversationId,
        } } } }) },
    ];
    const lookup = createChatTurnLookup({
      conversationId, turnId,
      fetch: async (url, options) => { requests.push([url, options]); return responses.shift(); },
      onFound: task => found.push(task), onError: error => errors.push(error),
      schedule(fn) { scheduled.push(fn); return scheduled.length; }, cancelSchedule() {},
    });
    lookup.start();
    await flush();
    assert.equal(found.length, 0, 'not found is unconfirmed, not permission to resend');
    scheduled.shift()();
    await flush();
    assert.equal(found.length, 0, 'a mismatched conversation cannot attach');
    assert.equal(errors.length, 1);
    scheduled.shift()();
    await flush();
    assert.equal(found.length, 1, 'the exact original task attaches after admission becomes visible');
    assert(requests.every(([url, options]) => url.includes(encodeURIComponent(turnId))
      && !options.method && options.cache === 'no-store'), 'recovery only reads the exact turn');
    assert.equal(scheduled.length, 0, 'resolved lookups stop');
    registry.remove(conversationId, turnId);
    assert.deepEqual(registry.list(conversationId), []);
  }
  {
    const conversationId = '00000000-0000-4000-8000-000000000001';
    const turnId = '00000000-0000-4000-8000-000000000003';
    const task = { id: 'owned-task', runtime_id: 'openclaw', correlation_id: turnId,
      repository_context: { nativeAgent: { origin: 'openclaw-native-v1',
        binding: 'native-chat-turn-v1', conversationId } } };
    const reads = [];
    const router = createAgentRouter({ repository: {
      async getChatTurnByCorrelation(owner, conversation, turn) {
        reads.push([owner, conversation, turn]);
        return owner === 'alice' && conversation === conversationId && turn === turnId ? task : null;
      },
    } });
    const route = router.stack.find(layer => layer.route?.path === '/tasks/chat-turn').route.stack[0].handle;
    async function read(owner, conversation, turn) {
      const response = { code: 200, set() {}, status(code) { this.code = code; return this; },
        json(body) { this.body = body; return this; } };
      await route({ query: { conversationId: conversation, turnId: turn },
        session: { username: owner } }, response, error => { throw error; });
      return response;
    }
    assert.equal((await read('alice', conversationId, turnId)).body.task.id, 'owned-task');
    assert.equal((await read('bob', conversationId, turnId)).code, 404);
    assert.equal((await read('alice', '00000000-0000-4000-8000-000000000002', turnId)).code, 404);
    assert.equal((await read('alice', conversationId, 'invalid')).code, 400);
    assert.deepEqual(reads[0], ['alice', conversationId, turnId]);
  }
  {
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const start = app.indexOf('      var handoffReportPoller = ');
    const end = app.indexOf('      var agentModelChoicePoller = ', start);
    assert(start >= 0 && end > start);
    const speech = require('../public/js/frost/speechText');
    const events = [];
    let config;
    const scope = vm.createContext({
      window: { SNFXAgentTaskRecovery: {
        createHandoffReportPoller(value) { config = value; return { start() {}, visibilityChanged() {} }; },
      }, FrostSpeechText: speech, Frost: { voiceController: {
        queueBackgroundSpeech() {}, _cleanForSpeech: text => text,
      } } },
      localStorage: {}, document: { addEventListener() {}, dispatchEvent(event) { events.push(event.detail); } },
      CustomEvent: class { constructor(_name, options) { this.detail = options.detail; } },
      nativeConversationMode: true, experience: 'chat', chatInFlight: false, handoffRoutingInFlight: 0,
      historyClearing: false, experienceSwitching: false, mcpAccountScope: 'owner',
      currentConversationId: 'chat', browserConversationGeneration: 3, clientTurnGeneration: 4,
      handoffSubmissionGeneration: 5, handoffSpeechReady: () => true, console,
      taskVoiceResponse: async () => responseText,
    });
    let responseText = 'Energy use fell 12 percent. That saved 300 kWh. Further detail follows.';
    vm.runInContext(app.slice(start, end), scope);
    assert.equal(config.onChoices, undefined, 'the shipped Chat poller cannot render a queue question');
    const context = { accountScope: 'owner', conversationId: 'chat', generation: 3 };
    const complete = () => {};
    const report = { status: 'completed', targetAgentId: 'nexus',
      resultSummary: 'Energy use fell 12 percent. That saved 300 kWh. Further detail follows.' };
    assert.equal(config.onReport(report, context, complete), true);
    await flush();
    assert.equal(events[0].text, 'Energy use fell 12 percent. That saved 300 kWh.');
    assert.equal(events[0].onComplete, complete, 'speech keeps the original durable delivery receipt callback');
    assert.equal(events[0].isCurrent(), true);
    scope.clientTurnGeneration++;
    assert.equal(events[0].isCurrent(), false, 'a new turn invalidates the queued report before speech');
    scope.chatInFlight = true;
    assert.equal(config.onReport(report, context, complete), false, 'reports wait for the next Chat pause');
    scope.chatInFlight = false;
    assert.equal(config.onReport(report, { ...context, conversationId: 'other' }, complete), false);
    responseText = '';
    const emptyResults = [];
    assert.equal(config.onReport({ ...report, resultSummary: '' }, context, result => emptyResults.push(result)), true);
    await flush();
    assert.deepEqual(emptyResults, ['failed'], 'an empty result cannot become a success-shaped generic completion');
    assert.equal(events.length, 1, 'stale, active-turn and empty reports cannot enqueue speech');
  }
  {
    let context = { accountScope: 'owner', conversationId: 'agent-chat', generation: 1, experience: 'agent' };
    const choice = { taskId: 'child', correlationId: 'turn', targetAgentId: '7research', localModel: 'llama/local' };
    const cursor = '00000000-0000-4000-8000-000000000001';
    function fixture(beforeResponse = async () => {}) {
      const offered = [], scheduled = [], reads = [];
      const poller = createAgentModelChoicePoller({
        getContext: () => context,
        fetch: async (_context, after) => {
          reads.push(after);
          await beforeResponse();
          return { ok: true, json: async () => ({ choices: [choice],
            coverage: { taskIds: [choice.taskId], nextCursor: after ? null : cursor } }) };
        },
        onChoices: values => offered.push(...values),
        schedule(fn) { scheduled.push(fn); return scheduled.length; }, cancelSchedule() {},
      });
      poller.start();
      return { poller, offered, scheduled, reads };
    }
    const first = fixture();
    await flush();
    assert.equal(first.offered.length, 1, 'read-only discovery must surface a pending Agent choice');
    assert.equal(first.offered[0].taskId, 'child', 'Agent children including main receive discoverable choices');
    first.scheduled.shift()();
    await flush();
    assert.deepEqual(first.reads, [null, cursor], 'choice discovery traverses bounded pages');
    first.poller.stop();
    const reloaded = fixture();
    await flush();
    assert.equal(reloaded.offered[0].taskId, 'child', 'reload discovers durable choices without local snapshots');
    reloaded.poller.stop();
    let release;
    const stale = fixture(() => new Promise(resolve => { release = resolve; }));
    await flush();
    context = { ...context, generation: 2 };
    release();
    await flush();
    assert.equal(stale.offered.length, 0, 'a late discovery response cannot render into a different turn');
    stale.poller.stop();
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const start = app.indexOf('      var agentModelChoicePoller = ');
    const end = app.indexOf('      function handoffChoiceKey(', start);
    let config;
    const scope = vm.createContext({ window: { SNFXAgentTaskRecovery: {
      createAgentModelChoicePoller(value) { config = value; return { start() {}, visibilityChanged() {} }; },
    } }, document: { addEventListener() {} }, nativeConversationMode: true, experience: 'agent',
    currentConversationId: 'agent-chat', mcpAccountScope: 'owner', browserConversationGeneration: 1,
    historyClearing: false, experienceSwitching: false });
    vm.runInContext(app.slice(start, end), scope);
    assert.equal(config.getContext().experience, 'agent');
    scope.experience = 'code';
    assert.equal(config.getContext(), null, 'the shipped poller never activates for Code');
    scope.experience = 'chat';
    assert.equal(config.getContext(), null, 'Chat keeps its separate discovery path');
    context = null;
  }
  for (const full of [false, true]) {
    const storageKey = 'snfx-chat-handoff-reports:account:chat';
    const legacy = full ? Array.from({ length: 199 }, (_, n) => 'legacy-' + n) : ['legacy'];
    const stored = new Map([[storageKey, JSON.stringify(legacy)]]);
    let tail = Promise.resolve();
    const withReceiptLock = (_context, run) => {
      const next = tail.then(run);
      tail = next.catch(() => {});
      return next;
    };
    function tab(reports = [], fail = true) {
      const offered = [];
      const scheduled = [];
      const errors = [];
      const callbacks = [];
      let values = reports;
      const poller = createHandoffReportPoller({
        storage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
        withReceiptLock,
        getContext: () => ({ accountScope: 'account', conversationId: 'chat', generation: 1, paused: true }),
        fetch: async () => ({ ok: true, json: async () => ({ choices: [], reports: values }) }),
        acknowledge: async () => { if (fail) throw new Error('Unconfirmed receipt POST'); },
        onReport: (report, _context, complete) => { offered.push(report.taskId); callbacks.push(complete); return true; },
        onError: error => errors.push(error.message),
        schedule(fn) { scheduled.push(fn); return scheduled.length; }, cancelSchedule() {},
        visibility: () => 'visible',
      });
      return { poller, offered, scheduled, callbacks, errors, setReports(reports) { values = reports; } };
    }
    const report = taskId => ({ taskId, correlationId: taskId, status: 'completed' });
    const a = tab([report('tab-a')]);
    const b = tab();
    b.poller.start();
    await flush();
    b.setReports([report('tab-b')]);
    a.poller.start();
    await flush();
    assert.deepEqual(a.offered, ['tab-a']);
    b.scheduled.shift()();
    await flush();
    assert.equal(b.offered.length, 0, 'another tab cannot mutate receipts while playback owns the lock');
    await a.callbacks[0]('spoken');
    await flush();
    if (full) {
      assert.equal(b.offered.length, 0, 'a concurrent tab sees the filled capacity before it can speak');
      assert.equal(b.errors.length, 1, 'full shared receipt capacity is reported rather than evicting');
    } else {
      assert.deepEqual(b.offered, ['tab-b']);
      await b.callbacks[0]('spoken');
      await flush();
    }
    const receipts = JSON.parse(stored.get(storageKey));
    assert.deepEqual(receipts, [...legacy, 'tab-a', ...(full ? [] : ['tab-b'])],
      'two-tab interleaving preserves legacy and every unconfirmed spoken receipt without stale-array overwrite');
    assert(receipts.length <= 200);
    a.poller.stop();
    b.poller.stop();
    const reload = tab(receipts.map(report), false);
    reload.poller.start();
    await flush();
    assert.equal(reload.offered.length, 0, 'reload migrates all shared receipts without repeating either tab playback');
    assert.deepEqual(JSON.parse(stored.get(storageKey)), [], 'confirmed migrations release shared bounded capacity');
    reload.poller.stop();
  }
  {
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const start = app.indexOf('        withReceiptLock: function(context, run) {');
    const end = app.indexOf('        getContext: function()', start);
    assert(start >= 0 && end > start);
    const warnings = [];
    const unavailable = vm.runInNewContext('({' + app.slice(start, end) + '}).withReceiptLock', {
      navigator: {}, handoffLockWarningShown: false, console: { error: message => warnings.push(message) },
    });
    const choices = [];
    const scheduled = [];
    const cursors = [];
    const nextCursor = '00000000-0000-4000-8000-000000000100';
    const poller = createHandoffReportPoller({
      withReceiptLock: unavailable,
      storage: { getItem() { throw new Error('Read-only discovery must not access receipts'); },
        setItem() { throw new Error('Read-only discovery must not write receipts'); } },
      getContext: () => ({ accountScope: 'account', conversationId: 'chat', generation: 1, paused: true }),
      fetch: async (_context, cursor) => {
        cursors.push(cursor);
        return { ok: true, json: async () => ({
          choices: [{ taskId: cursor ? 'old-choice' : 'new-choice', correlationId: 'correlation',
            targetAgentId: 'nexus', localModel: 'llama/fixture' }],
          reports: [{ taskId: 'report', correlationId: 'report', status: 'completed' }],
          coverage: { nextCursor: cursor ? null : nextCursor },
        }) };
      },
      onChoices: values => choices.push(values[0].taskId),
      onReport() { throw new Error('Unlocked speech must never be dispatched'); },
      schedule(fn) { scheduled.push(fn); return scheduled.length; }, cancelSchedule() {},
      visibility: () => 'visible',
    });
    poller.start();
    await flush();
    scheduled.shift()();
    await flush();
    assert.deepEqual(choices, ['new-choice', 'old-choice'], 'no Web Locks still discovers paginated model choices');
    assert.deepEqual(cursors, [null, nextCursor]);
    assert.equal(warnings.length, 1, 'unsafe speech remains explicitly parked without hiding choices');
    poller.stop();
  }
  {
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const start = app.indexOf('        withReceiptLock: function(context, run) {');
    const end = app.indexOf('        getContext: function()', start);
    let tail = Promise.resolve();
    let requests = 0;
    const locks = { request(_key, _options, run) {
      requests++;
      const next = tail.then(run);
      tail = next.catch(() => {});
      return next;
    } };
    function tab(ready, fetch) {
      const choices = [];
      const callbacks = [];
      const withReceiptLock = vm.runInNewContext('({' + app.slice(start, end) + '}).withReceiptLock', {
        navigator: { locks }, handoffSpeechReady: () => ready, handoffLockWarningShown: false,
      });
      const poller = createHandoffReportPoller({
        withReceiptLock, canSpeak: () => ready,
        storage: { getItem: () => null, setItem() {} },
        getContext: () => ({ accountScope: 'account', conversationId: 'chat', generation: 1, paused: true }),
        fetch,
        onChoices: values => choices.push(values),
        onReport: (_report, _context, complete) => { callbacks.push(complete); return true; },
        schedule: () => 1, cancelSchedule() {}, visibility: () => 'visible',
      });
      return { poller, choices, callbacks, setReady(value) { ready = value; } };
    }
    const payload = { choices: [{ taskId: 'choice', correlationId: 'correlation',
      targetAgentId: 'nexus', localModel: 'llama/fixture' }],
      reports: [{ taskId: 'report', correlationId: 'report', status: 'completed' }] };
    let releaseMutedFetch;
    const muted = tab(false, () => new Promise(resolve => { releaseMutedFetch = resolve; }));
    const audible = tab(true, async () => ({ ok: true, json: async () => payload }));
    muted.poller.start();
    await flush();
    audible.poller.start();
    await flush();
    assert.equal(requests, 1, 'muted discovery never acquires or holds the speech lock');
    assert.equal(audible.choices.length, 1, 'another tab discovers choices without waiting for the muted tab');
    assert.equal(audible.callbacks.length, 1, 'another tab can play reports while the muted fetch is pending');
    releaseMutedFetch({ ok: true, json: async () => payload });
    await flush();
    assert.equal(muted.choices.length, 1, 'the muted tab still discovers its choices');
    assert.equal(muted.callbacks.length, 0, 'muted discovery never queues playback under a lock');
    await audible.callbacks[0]('spoken');
    await flush();
    muted.poller.stop();
    audible.poller.stop();
    const blocking = tab(true, async () => ({ ok: true, json: async () => payload }));
    let releaseWaitingFetch;
    const waiting = tab(true, () => new Promise(resolve => { releaseWaitingFetch = resolve; }));
    blocking.poller.start();
    await flush();
    waiting.poller.start();
    await flush();
    waiting.setReady(false);
    await blocking.callbacks[0]('failed');
    await flush();
    const third = tab(true, async () => ({ ok: true, json: async () => payload }));
    third.poller.start();
    await flush();
    assert.equal(third.choices.length, 1, 'a tab muted while awaiting its lock releases it before read-only fetching');
    assert.equal(third.callbacks.length, 1, 'a waiting muted tab cannot block another tab playback');
    releaseWaitingFetch({ ok: true, json: async () => payload });
    await flush();
    assert.equal(waiting.callbacks.length, 0);
    await third.callbacks[0]('failed');
    await flush();
    blocking.poller.stop();
    waiting.poller.stop();
    third.poller.stop();
  }
  for (const kind of ['legacy', 'failed-post', 'uncertain-post']) {
    const stored = new Map();
    const scheduled = [];
    const offered = [];
    const errors = [];
    const report = { taskId: 'spoken-task', correlationId: 'spoken-correlation', status: 'completed' };
    const key = 'snfx-chat-handoff-reports:account:chat';
    if (kind === 'legacy') stored.set(key, JSON.stringify([report.taskId]));
    let acknowledgments = 0;
    let serverDelivered = false;
    let time = 1000;
    const poller = createHandoffReportPoller({
      storage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
      getContext: () => ({ accountScope: 'account', conversationId: 'chat', generation: 1, paused: true }),
      fetch: async () => ({ ok: true, json: async () => ({
        choices: [], reports: serverDelivered ? [] : [report],
        coverage: { deliveredTaskIds: serverDelivered ? [report.taskId] : [] },
      }) }),
      acknowledge: async () => {
        acknowledgments++;
        if (acknowledgments === 1 && kind !== 'legacy') {
          if (kind === 'uncertain-post') serverDelivered = true;
          throw new Error('Receipt response unavailable');
        }
        serverDelivered = true;
      },
      onReport: (value, _context, complete) => { offered.push(value); complete('spoken'); return true; },
      onError: error => errors.push(error.message), now: () => time,
      schedule(fn) { scheduled.push(fn); return scheduled.length; }, cancelSchedule() {},
      visibility: () => 'visible',
    });
    poller.start();
    await flush();
    assert.equal(offered.length, kind === 'legacy' ? 0 : 1, 'legacy receipts migrate without playback');
    assert.equal(acknowledgments, 1);
    if (kind !== 'legacy') {
      assert.deepEqual(JSON.parse(stored.get(key)), [report.taskId], 'spoken receipt persists before the failed POST');
      assert.equal(errors.length, 1, 'receipt failures are surfaced');
    }
    time += 15000;
    scheduled.shift()();
    await flush();
    assert.equal(offered.length, kind === 'legacy' ? 0 : 1, 'fresh reads retry only receipts, never spoken audio');
    assert.equal(acknowledgments, kind === 'failed-post' ? 2 : 1,
      'a saved-but-uncertain receipt is reconciled without repeating the POST');
    assert.deepEqual(JSON.parse(stored.get(key)), [], 'confirmed server receipts free bounded local capacity');
    poller.stop();
  }
  {
    const stored = new Map([['snfx-chat-handoff-reports:account:chat',
      JSON.stringify(Array.from({ length: 200 }, (_, n) => 'legacy-' + n))]]);
    const scheduled = [];
    const offered = [];
    const report = { taskId: 'new-task', correlationId: 'new-correlation', status: 'completed' };
    const poller = createHandoffReportPoller({
      storage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
      getContext: () => ({ accountScope: 'account', conversationId: 'chat', generation: 1, paused: true }),
      fetch: async () => ({ ok: true, json: async () => ({
        choices: [], reports: [report], coverage: { deliveredTaskIds: [] },
      }) }),
      acknowledge: async () => { throw new Error('No migration was offered'); },
      onReport: report => { offered.push(report); return true; },
      schedule(fn) { scheduled.push(fn); return scheduled.length; }, cancelSchedule() {},
      visibility: () => 'visible',
    });
    poller.start();
    await flush();
    assert.equal(offered.length, 0, 'full unconfirmed storage parks new speech instead of evicting old receipts');
    assert.equal(JSON.parse([...stored.values()][0]).length, 200);
    poller.stop();
  }
  {
    const stored = new Map();
    const delivered = new Set();
    const ids = Array.from({ length: 205 }, (_, n) =>
      `00000000-0000-4000-8000-${String(205 - n).padStart(12, '0')}`);
    function fixture() {
      const scheduled = [];
      const offered = [];
      const poller = createHandoffReportPoller({
        storage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
        getContext: () => ({ accountScope: 'account', conversationId: 'chat', generation: 1, paused: true }),
        fetch: async (_context, cursor) => {
          const rest = ids.filter(id => !cursor || id < cursor);
          const page = rest.slice(0, 100);
          return { ok: true, json: async () => ({
            choices: [], reports: page.filter(id => !delivered.has(id))
              .map(taskId => ({ taskId, correlationId: taskId, status: 'completed' })),
            coverage: { nextCursor: rest.length > 100 ? page.at(-1) : null },
          }) };
        },
        acknowledge: async report => { delivered.add(report.taskId); },
        onReport: (report, _context, complete) => { offered.push(report.taskId); complete('spoken'); return true; },
        schedule(fn) { scheduled.push(fn); return scheduled.length; }, cancelSchedule() {},
        visibility: () => 'visible',
      });
      return { poller, scheduled, offered };
    }
    const first = fixture();
    first.poller.start();
    await flush();
    for (let n = 0; n < 2; n++) { first.scheduled.shift()(); await flush(); }
    assert.equal(delivered.size, 205, 'all paged spoken reports have server receipts');
    assert.equal(JSON.parse([...stored.values()][0]).length, 0, 'server confirmation frees the bounded client cache');
    first.poller.stop();
    const reloaded = fixture();
    reloaded.poller.start();
    await flush();
    for (let n = 0; n < 2; n++) { reloaded.scheduled.shift()(); await flush(); }
    assert.equal(reloaded.offered.length, 0, 'reload cannot replay old reports evicted from the bounded cache');
    reloaded.poller.stop();
  }
  {
    const { createAgentFabricRepository } = require('../migrate/agentFabricRepository');
    const queries = [];
    const repository = createAgentFabricRepository({ query: async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [] };
    } });
    const cursor = '00000000-0000-4000-8000-000000000100';
    await repository.listTasks('owner', {
      chatHandoffConversationId: 'chat', chatHandoffBeforeTaskId: cursor, limit: 101,
    });
    assert.equal(queries.length, 1, 'each handoff page requires only one bounded repository read');
    assert.match(queries[0].sql, /t\.owner = \$1/);
    assert.match(queries[0].sql, /t\.id < \$3::uuid/);
    assert.match(queries[0].sql, /ORDER BY t\.id DESC LIMIT \$4/);
    assert.deepEqual(queries[0].params, ['owner', 'chat', cursor, 101]);
    await repository.acknowledgeChatHandoffReport('owner', cursor, cursor, cursor);
    assert.match(queries[1].sql, /owner = \$1 AND id = \$2 AND correlation_id = \$4/);
    assert.match(queries[1].sql, /status IN \('completed', 'failed', 'cancelled'\)/);
    assert.match(queries[1].sql, /jsonb_set\(repository_context, '\{chatHandoffReportReceipt\}'/);
    assert.deepEqual(queries[1].params, ['owner', cursor, cursor, cursor]);
  }
  {
    const scheduled = [];
    const cursors = [];
    const stored = new Map();
    const oldCursor = '00000000-0000-4000-8000-000000000100';
    let late = false;
    let paused = true;
    const received = [];
    const poller = createHandoffReportPoller({
      storage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
      getContext: () => ({ accountScope: 'account', conversationId: 'chat', generation: 1, paused }),
      fetch: async (_context, cursor) => {
        cursors.push(cursor);
        return { ok: true, json: async () => ({
          choices: [], reports: cursor && late ? [{
            taskId: 'old-task', correlationId: 'old-correlation', status: 'completed',
          }] : [], coverage: { nextCursor: cursor ? null : oldCursor },
        }) };
      },
      onReport: (report, _context, complete) => { received.push(report); complete('spoken'); return true; },
      schedule(fn) { scheduled.push(fn); return scheduled.length; }, cancelSchedule() {},
      visibility: () => 'visible',
    });
    poller.start();
    await flush();
    paused = false;
    scheduled.shift()();
    await flush();
    assert.deepEqual(cursors, [null], 'active Chat does not advance pagination');
    paused = true;
    scheduled.shift()();
    await flush();
    late = true;
    scheduled.shift()();
    await flush();
    scheduled.shift()();
    await flush();
    assert.deepEqual(cursors, [null, oldCursor, null, oldCursor],
      'one page per pause poll completes and restarts sweeps instead of rereading only the newest page');
    assert.equal(received[0].taskId, 'old-task', 'a later sweep discovers an old late result');
    assert.equal(JSON.parse([...stored.values()][0])[0], 'old-task');
    poller.stop();
  }
  for (const stage of ['fetch', 'json', 'choices']) {
    const stored = new Map();
    const scheduled = [];
    const offered = [];
    let paused = true;
    let release;
    let delayed = true;
    const wait = () => delayed ? new Promise(resolve => { release = resolve; }) : Promise.resolve();
    const report = { taskId: 'pause-race', correlationId: 'pause-correlation', status: 'completed' };
    const poller = createHandoffReportPoller({
      storage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
      getContext: () => ({ accountScope: 'account', conversationId: 'chat', generation: 1, paused }),
      fetch: async () => {
        if (stage === 'fetch') await wait();
        return { ok: true, json: async () => {
          if (stage === 'json') await wait();
          return { choices: [], reports: [report] };
        } };
      },
      onChoices: async () => { if (stage === 'choices') await wait(); },
      onReport: (_report, _context, complete) => { offered.push(complete); return true; },
      schedule(fn) { scheduled.push(fn); return scheduled.length; },
      cancelSchedule() {},
      visibility: () => 'visible',
    });
    poller.start();
    await flush();
    paused = false;
    delayed = false;
    release();
    await flush();
    assert.equal(offered.length, 0, stage + ': a text turn starting during async work prevents delivery');
    assert.equal(stored.size, 0);
    paused = true;
    scheduled.shift()();
    await flush();
    assert.equal(offered.length, 1, stage + ': the next real pause offers the report');
    paused = false;
    offered[0]('spoken');
    assert.equal(stored.size, 0, 'activity at completion cannot persist a spoken receipt');
    paused = true;
    scheduled.shift()();
    await flush();
    assert.equal(offered.length, 2, 'temporary activity releases pending delivery for the next pause');
    offered[1]('spoken');
    assert.equal(JSON.parse([...stored.values()][0])[0], report.taskId);
    poller.stop();
  }
  {
    const stored = new Map();
    const scheduled = [];
    const callbacks = [];
    const context = { accountScope: 'account-a', conversationId: 'conversation-a',
      generation: 1, paused: true };
    const choice = { taskId: 'choice-task', correlationId: 'choice-correlation',
      targetAgentId: 'nexus', localModel: 'llama/qwen3.8:27b-q4_K_M' };
    const report = { taskId: 'task-a', correlationId: 'correlation-a',
      status: 'completed', targetAgentId: 'nexus', resultSummary: 'Done' };
    let reads = 0;
    const choiceSnapshots = [];
    const poller = createHandoffReportPoller({
      storage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
      getContext: () => context,
      fetch: async () => {
        reads++;
        return { ok: true, json: async () => ({ choices: [choice], reports: [report] }) };
      },
      onChoices: (values, receivedContext, coverage) => {
        choiceSnapshots.push({ values, receivedContext, coverage });
      },
      onReport: (value, receivedContext, onComplete) => {
        callbacks.push({ value, receivedContext, onComplete });
        return true;
      },
      schedule(fn, delay) { scheduled.push({ fn, delay }); return scheduled.length; },
      cancelSchedule() {},
      visibility: () => 'visible',
      activeDelayMs: 1500,
    });
    poller.start();
    await flush();
    assert.equal(choiceSnapshots.length, 1, 'pending model choices are surfaced at a Chat pause');
    assert.equal(choiceSnapshots[0].values[0].taskId, choice.taskId);
    assert.equal(choiceSnapshots[0].receivedContext, context);
    assert.equal(callbacks.length, 1, 'a terminal report is offered once while the same Chat is paused');
    assert.equal(callbacks[0].value.correlationId, report.correlationId);
    callbacks[0].onComplete('spoken');
    scheduled.shift().fn();
    await flush();
    assert.equal(reads, 2);
    assert.equal(choiceSnapshots.length, 2, 'pending model choices are refreshed on later polls');
    assert.equal(callbacks.length, 1, 'spoken report receipts survive later polls');
    context.paused = false;
    scheduled.shift().fn();
    await flush();
    assert.equal(reads, 2, 'reports are not fetched during a Chat turn');
    poller.stop();
  }
  {
    let time = 100000;
    const stored = new Map();
    const scheduled = [];
    const offered = [];
    const context = { accountScope: 'account-a', conversationId: 'conversation-a',
      generation: 1, paused: true };
    const report = { taskId: 'task-retry', correlationId: 'corr-retry',
      status: 'completed', targetAgentId: 'nexus', resultSummary: 'Done' };
    const poller = createHandoffReportPoller({
      storage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
      getContext: () => context,
      fetch: async () => ({ ok: true, json: async () => ({ choices: [], reports: [report] }) }),
      onReport: (_report, _context, onComplete) => { offered.push(onComplete); return true; },
      now: () => time,
      schedule(fn) { scheduled.push(fn); return scheduled.length; },
      cancelSchedule() {},
      visibility: () => 'visible',
    });
    poller.start();
    await flush();
    offered[0]('failed');
    assert.equal(stored.size, 0, 'failed playback never persists a spoken receipt');
    scheduled.shift()();
    await flush();
    assert.equal(offered.length, 1, 'a failed report is not retried on every short poll');
    time += 15000;
    scheduled.shift()();
    await flush();
    assert.equal(offered.length, 2, 'a failed report can be offered again after the retry delay');
    offered[1]('spoken');
    assert.equal(JSON.parse([...stored.values()][0])[0], report.taskId);
    poller.stop();
  }
  {
    const emitter = new EventEmitter();
    const history = { id: 'h', event_type: 'task.progress', metadata: { code: 'tool_started' } };
    const buffered = { id: 'b', event_type: 'task.progress', metadata: { code: 'tool_result_received' } };
    let historyLength = 1;
    const router = createAgentRouter({ service: { events: emitter }, repository: {
      getTask: async () => ({ id: 'owned-task' }),
      listEvents: async () => {
        emitter.emit('owned-task', history);
        emitter.emit('owned-task', buffered);
        return Array.from({ length: historyLength }, (_, index) =>
          index === 0 ? history : { id: `h-${index}`, event_type: 'task.progress' });
      },
    } });
    const route = router.stack.find(layer => layer.route?.path === '/tasks/:taskId/events/stream').route.stack[0].handle;
    const response = new EventEmitter();
    const chunks = [];
    Object.assign(response, { setHeader() {}, flushHeaders() {}, flush() {},
      write(chunk) { chunks.push(chunk); }, writableEnded: false });
    await route({ params: { taskId: 'owned-task' }, session: { username: 'alice' } }, response,
      error => { throw error; });
    const transcript = chunks.join('');
    assert(transcript.indexOf('event: task.replay_started') < transcript.indexOf('"id":"h"'));
    assert(transcript.indexOf('"id":"h"') < transcript.indexOf('"id":"b"'));
    assert(transcript.indexOf('"id":"b"') < transcript.indexOf('event: task.replay_complete'));
    assert(transcript.includes('event: task.replay_complete\ndata: {"complete":true}'));
    assert.equal(transcript.match(/"id":"h"/g).length, 1, 'buffered history must be deduplicated');
    emitter.emit('owned-task', { id: 'live', event_type: 'task.progress' });
    assert(chunks.join('').indexOf('"id":"live"') > chunks.join('').indexOf('event: task.replay_complete'));
    response.emit('close');
    for (const [length, complete] of [[999, true], [1000, false]]) {
      historyLength = length;
      chunks.length = 0;
      await route({ params: { taskId: 'owned-task' }, session: { username: 'alice' } }, response,
        error => { throw error; });
      assert(chunks.join('').includes(`event: task.replay_complete\ndata: {"complete":${complete}}`),
        'the history cap must conservatively signal incomplete replay');
      response.emit('close');
    }
  }
  {
    const delivered = [];
    const handle = create({
      task: { id: 'replay' }, EventSource: FakeEventSource,
      fetch: async () => ({ ok: true, json: async () => ({ task: { status: 'running' } }) }),
      schedule() { return 1; }, cancelSchedule() {}, onProgress() {},
      onReplayStart() { delivered.push('start'); },
      onReplayComplete(result) { delivered.push(result.complete ? 'complete' : 'incomplete'); },
      onEvent(type, data, replaying) { delivered.push([type, data.id, replaying]); },
      onReconnecting() {}, onTerminal() {},
    }).start();
    const stream = FakeEventSource.instances.at(-1);
    for (let pass = 0; pass < 2; pass++) {
      stream.emit('task.replay_started');
      stream.emit('task.progress', { id: 'history' });
      stream.emit('task.progress', { id: 'buffered' });
      stream.emit('task.replay_complete', { complete: true });
      stream.emit('task.progress', { id: 'live' });
    }
    assert.deepStrictEqual(delivered, Array(2).fill([
      'start', ['task.progress', 'history', true], ['task.progress', 'buffered', true],
      'complete', ['task.progress', 'live', false],
    ]).flat(), 'first connection and reconnect must expose the same replay boundary');
    stream.emit('task.replay_started');
    stream.emit('task.replay_complete', { complete: false });
    assert.strictEqual(delivered.at(-1), 'incomplete', 'truncated history must not be reported complete');
    handle.stop();
    FakeEventSource.instances = [];
  }
  const scheduled = [];
  const fetches = [];
  const reconnecting = [];
  const terminal = [];
  const events = [];
  const toolEvents = [];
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
    onEvent(type, data) {
      events.push([type, data.id]);
      if (type === 'task.progress') toolEvents.push(data.metadata);
    },
    onReconnecting(latest) { reconnecting.push(latest); },
    onTerminal(latest) {
      terminal.push(latest);
      endCalls += 1;
    },
  }).start();

  const source = FakeEventSource.instances[0];
  source.emit('task.answer_delta', { id: 'event-delta', metadata: { sequence: 1, text: 'partial' } });
  source.emit('task.approval_requested', { id: 'event-approval' });
  source.emit('task.artifact_created', { id: 'event-artifact' });
  source.emit('task.handoff_received', { id: 'event-handoff' });
  source.emit('task.progress', { id: 'event-tool', metadata: {
    code: 'tool_started', toolCallId: 'tool-1', runtimeRunId: 'owned-run',
  } });
  assert.deepStrictEqual(events, [
    ['task.answer_delta', 'event-delta'],
    ['task.approval_requested', 'event-approval'],
    ['task.artifact_created', 'event-artifact'],
    ['task.handoff_received', 'event-handoff'],
    ['task.progress', 'event-tool'],
  ]);
  assert.deepStrictEqual(toolEvents, [{
    code: 'tool_started', toolCallId: 'tool-1', runtimeRunId: 'owned-run',
  }], 'Tool correlation must survive the recovery event stream');
  {
    const presentationEvents = [
      ['task.presentation_requested', { id: 'event-widget', metadata: {
        presentation: { type: 'widget.clear', widgetId: 'clock', taskId: task.id },
      } }],
      ['task.presentation_unavailable', { id: 'event-unavailable', metadata: {
        reason: 'widget_unavailable',
      } }],
    ];
    function verifyPresentationDelivery(createRecovery) {
      const delivered = [];
      let progressCalls = 0;
      let fetchCalls = 0;
      let terminalCalls = 0;
      const handle = createRecovery({
        task,
        EventSource: FakeEventSource,
        fetch() {
          fetchCalls++;
          return Promise.resolve({ ok: true, json: async () => ({ task: { ...task, status: 'running' } }) });
        },
        schedule() { return 1; },
        cancelSchedule() {},
        onEvent(type, data) { delivered.push([type, JSON.parse(JSON.stringify(data))]); },
        onProgress() { progressCalls++; },
        onReconnecting() {},
        onTerminal() { terminalCalls++; },
      }).start();
      const presentationSource = FakeEventSource.instances.at(-1);
      try {
        assert.strictEqual(presentationSource.url, '/api/frost/tasks/' + task.id + '/events/stream');
        for (const [type, data] of presentationEvents) presentationSource.emit(type, data);
        assert.deepStrictEqual(delivered, presentationEvents,
          'Presentation events must reach the existing task callback with their complete typed metadata');
        assert.strictEqual(progressCalls, 0, 'Presentation delivery must not impersonate task progress');
        assert.strictEqual(fetchCalls, 0, 'Passive presentation events do not reconcile or resubmit the task');
        assert.strictEqual(terminalCalls, 0, 'A presentation request is not task completion');
      } finally {
        handle.stop();
      }
      for (const [type, data] of presentationEvents) presentationSource.emit(type, data);
      assert.strictEqual(delivered.length, 2, 'Stopped task streams ignore late widget requests');
    }
    verifyPresentationDelivery(create);
    const recoverySource = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'agent-task-recovery.js'), 'utf8');
    for (const [type] of presentationEvents) {
      const mutation = recoverySource.replace(`    '${type}',\n`, '');
      assert.notStrictEqual(mutation, recoverySource, 'The planted missing-listener control must change the shipped source');
      const context = { module: { exports: {} }, setTimeout, clearTimeout, console };
      vm.runInNewContext(mutation, context, { timeout: 1000 });
      assert.throws(() => verifyPresentationDelivery(context.module.exports.create),
        /Presentation events must reach/, 'Omitting either event subscription must fail the delivery assertion');
    }
  }
  source.onerror();
  await flush();
  assert.strictEqual(fetches.length, 1, 'SSE failure must immediately reconcile through authenticated GET');
  assert.strictEqual(fetches[0].url, '/api/frost/tasks/' + encodeURIComponent(task.id));
  assert.deepStrictEqual(fetches[0].options, { cache: 'no-store' });
  assert.strictEqual(reconnecting.at(-1).status, 'running');
  assert.strictEqual(scheduled[0].delay, 1000, 'nonterminal recovery must use bounded backoff');

  source.onerror();
  await flush();
  assert.strictEqual(fetches.length, 1, 'repeated stream errors must not bypass backoff');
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

  {
    const timers = new Map();
    let timerId = 0;
    let requests = 0;
    const outcomes = [];
    const handle = create({
      task,
      EventSource: FakeEventSource,
      fetch: async (url, settings) => {
        assert.strictEqual(url, '/api/frost/tasks/' + task.id);
        assert.strictEqual(settings.method, undefined, 'recovery never submits work again');
        if (++requests === 1) return { ok: false, status: 429, headers: new Headers({ 'Retry-After': '45' }) };
        const latest = requests === 2 ? { status: 'running', error_code: 'native_continuation_unavailable' }
          : { status: 'completed', result_summary: 'Delegated reply' };
        return { ok: true, json: async () => ({ task: { ...task, ...latest } }) };
      },
      schedule(fn, delay) { timers.set(++timerId, { fn, delay }); return timerId; },
      cancelSchedule(id) { timers.delete(id); },
      onProgress() {},
      onReconnecting() {},
      onTerminal(latest) { outcomes.push(latest.result_summary); },
    }).start();
    const liveSource = FakeEventSource.instances.at(-1);
    async function tickAfter(delay) {
      assert.strictEqual(timers.size, 1);
      const [id, timer] = timers.entries().next().value;
      assert.strictEqual(timer.delay, delay);
      timers.delete(id);
      timer.fn();
      await flush();
    }
    liveSource.onerror();
    await flush();
    liveSource.onopen();
    liveSource.onerror();
    liveSource.emit('task.completed');
    await handle.reconcile();
    assert.strictEqual(requests, 1, 'reopen, errors and terminal hints cannot bypass Retry-After');
    await tickAfter(45000);
    assert.strictEqual(requests, 2);
    assert.deepStrictEqual(outcomes, [], 'an unavailable native continuation remains nonterminal');
    await tickAfter(30000);
    assert.deepStrictEqual(outcomes, ['Delegated reply']);
    assert.strictEqual(timers.size, 0);
  }

  const immediateTerminal = [];
  FakeEventSource.instances = [];
  create({
    task,
    EventSource: FakeEventSource,
    fetch: url => {
      assert.strictEqual(url, '/api/frost/tasks/' + task.id + '?terminal=true',
        'terminal hints request the durable receipt without redundant native reconciliation');
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ task: { ...task, status: 'failed', error_code: 'runtime_failed' } }),
      });
    },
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
    const voiceSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js'), 'utf8');
    const doChat = voiceSource.slice(voiceSource.indexOf('  async _doChat(userText) {'),
      voiceSource.indexOf('\n  // ---- HTTP TTS (for greeting and fallback)'));
    assert(doChat.startsWith('  async _doChat'));
    const voiceFailure = voiceSource.match(/function voiceChatFailureMessage\(err\) \{[\s\S]*?\n\}/);
    assert(voiceFailure);
    async function routingFailureControl(mutate = source => source, turn = 'Tell me in 3 sentences what a rainbow is',
      previousTurn, expected = /request routing.*nothing was executed/i) {
      let answerRequests = 0;
      let followed = 0;
      let finished = 0;
      const errors = [];
      const context = {
        window: {
          FrostSourcePolicy: { sourceRequestPolicy: () => ({ publicOnly: false }) },
          SNFXChatFailure: require('../public/js/chat-failure'),
          SNFXResponseLanguage: require('../public/js/response-language'),
        },
        AbortController, console: { error() {} }, recordVoiceActivity() {},
      };
      const method = vm.runInNewContext(voiceFailure[0] + '\n({' + mutate(doChat) + '})._doChat', context);
      const pending = { interrupted: false, finish() { finished++; } };
      const voice = {
        config: {}, chatHistory: previousTurn ? [{ role: 'user', content: previousTurn }] : [],
        beginPendingModelTurn() { this._pendingModelTurn = pending; return pending; },
        tryWidgetTask: () => null, tryBrowserTask: () => null, tryAgentTask: () => null,
        resolveTurnRoute: async () => ({ route: 'routing-error', status: 503, reason: 'invalid_intent_classification' }),
        _fetchWithRetry() { answerRequests++; throw new Error('answer must not be requested'); },
        _setState(key, value) { this[key] = value; },
        _setStates(values) { Object.assign(this, values); },
        _continueConversation(delay, usable) { assert.equal(delay, 400); assert.equal(usable, false); followed++; return true; },
        onError(message) { errors.push(message); },
      };
      await method.call(voice, turn);
      assert.equal(answerRequests, 0);
      assert.equal(errors.length, 1);
      assert.match(errors[0], expected);
      assert.doesNotMatch(errors[0], /model service|OpenClaw/);
      assert.equal(voice.isProcessing, false);
      assert.equal(followed, 1);
      assert.equal(finished, 1);
    }
    await routingFailureControl();
    await routingFailureControl(source => source, 'Okay.', 'Is het licht aan in mijn kantoor?',
      /routering.*niets uitgevoerd/i);
    await assert.rejects(routingFailureControl(source => source.replace("error.stage = 'routing';", '')),
      /request routing/, 'planted missing stage must reproduce the model-service misattribution');
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const handler = app.match(/onTerminal: function\(latest\) \{([\s\S]*?)\n            \},/);
    assert.ok(handler, 'real task completion renderer must be extractable');
    for (const { status, nativeTurn, clockTemplate } of [
      ...['completed', 'failed', 'cancelled'].flatMap(status => [false, true].map(nativeTurn => ({ status, nativeTurn }))),
      { status: 'completed', nativeTurn: true, clockTemplate: true },
    ]) {
      let unlocked = 0;
      let voiceSettled = 0;
      let activityFinished = 0;
      const activity = { open: true, finishLive() { activityFinished++; } };
      const history = [];
      const persisted = [];
      const lineBreak = { tagName: 'BR' };
      const context = {
        document: { createElement(tag) { assert.equal(tag, 'br'); return lineBreak; } },
        clearGeneration: 0,
        historyClearGeneration: 0,
        updateRequestPath() {},
        requestPath: { id: 'request-1' },
        agentLabel: 'GRID',
        nativeTurn,
        nativeSpeech: null,
        recoveredTask: null,
        backgroundMode: false,
        unconfirmedOutcomeReported: false,
        taskExperience: 'agent',
        window: { SNFXNativeReplyMedia: require('../public/js/frost/nativeReplyMedia') },
        surface: 'voice',
        nativeActivity: nativeTurn ? activity : null,
        taskMessage: { appendChild(node) { assert.ok(node === activity || node === lineBreak); } },
        formatMarkdown: value => value,
        appendExecutionVisibility() {},
        taskExecution: { agentId: 'grid', agentName: 'GRID' },
        chatHistory: history,
        persistDurableMessage: (...args) => persisted.push(args),
        taskRuntime: 'openclaw',
        forgeTask: null,
        ownsConversation: () => true,
        conversationGeneration: 0,
        task,
        turn: { interrupted: false },
        nativeTaskFinished: false,
        clearNativeAdmissionTimer() {},
        clearNativeToolTimers() {},
        clearNativeAnswerPreview() {},
        endChatTurn() { unlocked++; },
        finishVoiceTask(latest) { voiceSettled++; assert.equal(latest.status, status); },
      };
      const onTerminal = vm.runInNewContext(`(function(latest) { ${handler[1]} })`, context);
      create({
        task,
        EventSource: FakeEventSource,
        fetch: () => Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ task: { ...task, status, result_summary: 'Actual GRID result',
            repository_context: { ...(clockTemplate ? { answerSource: 'clock-fast-path' } : {}),
              nativeAgent: { conversationId: 'fixture-conversation', runId: 'fixture-run',
                ...(clockTemplate ? { origin: 'openclaw-native-v1' } : {}) } } } }),
        }),
        onProgress() {},
        onReconnecting() {},
        onTerminal,
      }).start();
      FakeEventSource.instances.at(-1).emit('task.' + status);
      await flush();
      assert.strictEqual(unlocked, 1, `${status} must execute actual composer cleanup`);
      assert.strictEqual(voiceSettled, 1, `${status} must settle the voice delegation lifetime`);
      assert.strictEqual(activityFinished, nativeTurn && !clockTemplate ? 1 : 0,
        `${status} must stop live activity without replacing its open disclosure`);
      assert.strictEqual(history[0].content, 'Actual GRID result');
      assert.strictEqual(context.taskMessage.innerHTML, nativeTurn
        ? 'Actual GRID result' : '**GRID ' + status + '**\n\nActual GRID result');
      if (clockTemplate) assert.equal(persisted.length, 0, 'native clock history is server-owned');
      else assert.strictEqual(persisted[0][2].runtimeId, 'openclaw');
      if (nativeTurn && status === 'completed') {
        let spoken = 0;
        context.recoveredTask = { id: 'existing-task' };
        context.surface = 'text';
        context.window.Frost = { voiceController: { outputMuted: false } };
        context.document.dispatchEvent = () => { spoken++; };
        onTerminal({ ...task, status, result_summary: 'Recovered answer',
          repository_context: { answerSource: 'clock-fast-path' } });
        assert.equal(spoken, 0, 'reattachment must not replay speech');
        context.recoveredTask = null;
        context.surface = 'voice';
        unlocked--;
        voiceSettled--;
      }
      context.formatMarkdown = () => { throw new Error('planted renderer failure'); };
      assert.throws(() => onTerminal({ ...task, status }), /planted renderer failure/);
      assert.strictEqual(unlocked, 2, 'renderer failure must still unlock composer in finally');
      assert.strictEqual(voiceSettled, 2, 'renderer failure must still settle voice ownership in finally');
    }
  }

  {
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const source = app.match(/function doOpenclawTurn\(objective, surface, runtimeId, signal, nativeInput, voiceTiming\) \{[\s\S]*?\n      \}/);
    assert.ok(source);
    for (const admission of ['pending', 'unknown']) {
      let rejectAdmission;
      let turn;
      let lookup;
      let speechStops = 0;
      let cancelRequests = 0;
      const saved = [];
      const requests = [];
      const context = {
        historyClearGeneration: 0, browserConversationGeneration: 0, clientTurnGeneration: 1,
        currentConversationId: 'original-thread', currentProvider: 'openclaw', experience: 'chat',
        backgroundTasksEnabled: false, selectedOpenclawModel: '', nativeConversationReadOnly: false,
        nativeModelWriteError: null, openclawConfigured: true, openclawModelError: '',
        openclawModelEntries: [], codeModelError: '', codeModelEntries: [],
        chatInFlight: false, isStreaming: false, sendBtn: {}, chatHistory: [],
        historyWriteChain: Promise.resolve(), showTyping() {}, hideTyping() {},
        publishRequestPath: () => ({ id: 'request' }), updateRequestPath() {},
        appendMessage: () => ({ appendChild() {}, before() {} }),
        agentTaskVisibility: () => ({}), formatMarkdown: value => value,
        beginClientTurn: () => (turn = { interrupted: false, generation: 1 }),
        endChatTurn() {}, createNativeTurnId: () => 'original-turn',
        chatTurnRegistry: { save: (...args) => saved.push(args), remove() {} },
        setTimeout() { return 1; }, clearTimeout() {}, fetch() {}, EventSource: FakeEventSource,
        console, window: {
          SNFXNativeAgentModeEnabled: true,
          Frost: { voiceController: { createNativeSpeech: () => ({ stop() { speechStops++; } }) } },
          snfxCsrfFetch(url, options) {
            if (url.endsWith('/cancel')) cancelRequests++;
            requests.push({ url, body: JSON.parse(options.body) });
            return new Promise((_resolve, reject) => { rejectAdmission = reject; });
          },
          SNFXAgentTaskRecovery: {
            createChatTurnLookup(options) {
              lookup = options;
              return { start() {}, stop() {} };
            },
          },
        },
      };
      const run = vm.runInNewContext(`${source[0]}\ndoOpenclawTurn`, context);
      const pending = run('Are the lights on?', 'voice', 'openclaw');
      await flush();
      assert.deepStrictEqual(saved, [['original-thread', 'original-turn']]);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].body.surface, 'voice');
      if (admission === 'unknown') {
        rejectAdmission(new Error('connection lost'));
        await flush();
        assert.equal(lookup.conversationId, 'original-thread');
        assert.equal(lookup.turnId, 'original-turn');
      }
      turn.detachForNavigation();
      const result = await pending;
      assert.equal(result.status, 'detached');
      assert.equal(result.speechHandled, true);
      assert.equal(speechStops, 1);
      assert.equal(cancelRequests, 0, 'navigation does not cancel the original task');
      assert.equal(requests.length, 1, 'detachment and unknown admission must not resubmit');
    }
    for (const switchAt of ['create', 'terminal', 'error', 'reopen', 'history', 'blank-history', 'invalid', 'cleared', 'never']) {
      let resolveCreation;
      let recovery;
      let ended = 0;
      const displayed = [];
      const persisted = [];
      const requests = [];
      let resolveHistory;
      const context = {
        assistantText: require('../public/js/frost/persona').displayText,
        historyClearGeneration: 0,
        browserConversationGeneration: 0,
        currentConversationId: switchAt === 'blank-history' ? '' : 'original-thread',
        currentProvider: 'openclaw',
        selectedOpenclawModel: '', experience: 'agent',
        backgroundTasksEnabled: false,
        openclawModelError: '', openclawModelEntries: [],
        codeModelError: '', codeModelEntries: [],
        openclawConfigured: true,
        chatInFlight: false, isStreaming: false,
        sendBtn: {},
        chatHistory: [{ role: 'user', content: 'Ask GRID to inspect' }],
        historyWriteChain: switchAt === 'history' || switchAt === 'blank-history'
          ? new Promise(resolve => { resolveHistory = resolve; }) : Promise.resolve(),
        showTyping() {}, hideTyping() {},
        resolveAgentTaskOwner: () => ({ id: 'grid', name: 'GRID' }),
        explicitAgentTaskExecution: () => null,
        publishRequestPath: () => ({ id: 'old-request' }),
        updateRequestPath() {},
        formatMarkdown: value => value,
        appendExecutionVisibility() {},
        appendMessage: (_role, text) => {
          const message = { textContent: text, appendChild() {} };
          displayed.push(message);
          return message;
        },
        createAgentTaskCancelControl: () => ({}),
        persistDurableMessage: (...args) => persisted.push(args),
        beginClientTurn: () => ({ interrupted: false }),
        endChatTurn() { ended++; },
        lifecycleProjector: null,
        CustomEvent: function(type, init) { return { type, detail: init.detail }; },
        document: { createElement: () => ({ appendChild() {} }),
          dispatchEvent(event) { assert.strictEqual(event.detail.text, 'GRID result'); } },
        clearTimeout() {},
        fetch() {}, EventSource: FakeEventSource,
        window: {
          SNFXChatHistoryState: { buildAgentTaskObjective: (_history, text) => text },
          snfxCsrfFetch: (url, init) => {
            requests.push(JSON.parse(init.body));
            return new Promise(resolve => { resolveCreation = resolve; });
          },
          SNFXAgentTaskRecovery: {
            create(options) { recovery = options; return { start() {} }; },
          },
        },
      };
      const visibility = ['agentTaskVisibility', 'delegatedAgentLabel'].map(name =>
        app.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n      \\}`))[0]).join('\n');
      const run = vm.runInNewContext(`${visibility}\n${source[0]}\ndoOpenclawTurn`, context);
      const pending = run('Ask GRID to inspect', 'text', 'openclaw');
      const moveThread = () => {
        context.browserConversationGeneration++;
        context.currentConversationId = switchAt === 'reopen' ? 'original-thread' : 'unrelated-thread';
        context.chatHistory = [];
      };
      if (switchAt === 'history' || switchAt === 'blank-history') {
        moveThread();
        resolveHistory();
      }
      await flush();
      if (switchAt === 'blank-history') {
        await pending;
        assert.strictEqual(requests.length, 0, 'navigation before correlation creation cannot bind a task to the newly selected chat');
        assert.strictEqual(ended, 1);
        continue;
      }
      if (switchAt === 'create' || switchAt === 'error') moveThread();
      resolveCreation({
        ok: switchAt !== 'error',
        json: () => Promise.resolve(switchAt === 'error'
          ? { error: 'Task creation failed' }
          : switchAt === 'invalid' ? {}
          : { task: { ...task, agent_id: 'grid', runtime_id: 'openclaw' } }),
      });
      await pending;
      assert.strictEqual(requests[0].correlationId, 'original-thread');
      if (switchAt === 'invalid') {
        assert.match(displayed[0].textContent, /no durable task/);
        assert.strictEqual(ended, 1, 'invalid successful responses fail visibly and unlock');
        continue;
      }
      if (switchAt === 'error') {
        assert.strictEqual(displayed.length, 1, 'late task error cannot append into unrelated thread');
        assert.strictEqual(displayed[0].textContent, 'Requesting agent task...');
        assert.strictEqual(ended, 1);
        continue;
      }
      if (switchAt === 'terminal' || switchAt === 'reopen' || switchAt === 'cleared') moveThread();
      if (switchAt === 'cleared') context.historyClearGeneration++;
      recovery.onProgress({ ...task, status: 'running', current_activity: 'Late progress' });
      recovery.onTerminal({ ...task, status: 'completed', result_summary: 'GRID result', runtime_id: 'openclaw' });
      assert.strictEqual(ended, switchAt === 'cleared' ? 0 : 1,
        'late task releases its own lock but not a new post-clear turn');
      if (switchAt !== 'never') {
        assert.strictEqual(context.chatHistory.length, 0, 'late result cannot pollute current history');
        assert.strictEqual(persisted.length, 0, 'late result cannot persist into current thread');
        if (switchAt === 'create') {
          assert.strictEqual(displayed.length, 1, 'late queued task cannot append into unrelated thread');
          assert.strictEqual(displayed[0].textContent, 'Requesting agent task...');
        }
      } else {
        assert.strictEqual(context.chatHistory.at(-1).content, 'GRID result');
        assert.strictEqual(persisted[0][3], 0, 'persistence carries generation for queued-write guard');
      }
    }
  }

  {
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const ensureSource = app.match(/function ensureConversation\(firstContent\) \{[\s\S]*?\n      \}/);
    const persistSource = app.match(/function persistDurableMessage\([^]*?\n      \}/);
    assert.ok(ensureSource && persistSource);
    for (const switchAt of ['queued', 'creating', 'never']) {
      let resolveHistory;
      let resolveCreation;
      const requests = [];
      const activeWrites = [];
      const context = {
        nativeConversationMode: false,
        experience: 'agent',
        rememberExperienceSession() {},
        conversationApi: () => '/api/frost/conversations',
        historyClearGeneration: 0,
        historyClearing: false,
        pendingConversationCreates: new Set(),
        pendingConversationCreation: null,
        browserConversationGeneration: 0,
        currentConversationId: '',
        currentConversationTitle: '',
        interactionMode: 'agent',
        currentProvider: 'openclaw',
        selectedOpenclawModel: '',
        updateConversationMetadata() {},
        historyWriteChain: switchAt === 'queued'
          ? new Promise(resolve => { resolveHistory = resolve; }) : Promise.resolve(),
        historyReady: Promise.resolve(),
        historyHeaders: () => ({}),
        activeConversationStore: { write: id => activeWrites.push(id) },
        refreshConversationList: () => Promise.resolve(),
        console,
        window: {
          snfxCsrfFetch(url) {
            requests.push(url);
            return new Promise(resolve => { resolveCreation = resolve; });
          },
        },
      };
      const persist = vm.runInNewContext(`${ensureSource[0]}\n${persistSource[0]}\npersistDurableMessage`, context);
      const pending = persist('assistant', 'Original result', {}, 0);
      function moveThread() {
        context.browserConversationGeneration++;
        context.currentConversationId = 'unrelated-thread';
      }
      if (switchAt === 'queued') {
        moveThread();
        resolveHistory();
        await pending;
        assert.strictEqual(requests.length, 0, 'queued stale persistence must not even create a conversation');
      } else {
        await flush();
        if (switchAt === 'creating') moveThread();
        resolveCreation({ ok: true, json: () => Promise.resolve({ conversation: { id: 'original-thread' } }) });
        await flush();
        if (switchAt === 'never') {
          assert.strictEqual(requests[1], '/api/frost/conversations/original-thread/messages');
          resolveCreation({ ok: true, json: () => Promise.resolve({}) });
        }
        await pending;
        if (switchAt === 'creating') {
          assert.strictEqual(context.currentConversationId, 'unrelated-thread', 'late creation cannot change selected conversation');
          assert.strictEqual(activeWrites.length, 0);
          assert.strictEqual(requests.length, 1, 'late creation cannot persist into new conversation');
        } else {
          assert.strictEqual(activeWrites[0], 'original-thread', 'positive persistence control saves the original thread');
        }
      }
    }
  }

  {
    const voiceSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js'), 'utf8');
    const doChat = voiceSource.slice(voiceSource.indexOf('  async _doChat(userText) {'),
      voiceSource.indexOf('\n  // ---- HTTP TTS (for greeting and fallback)'));
    assert(doChat.startsWith('  async _doChat'));
    for (const [kind, status] of [
      ...['completed', 'failed', 'cancelled', 'error', 'interrupted', 'superseded', 'superseded-error', 'inactive']
        .map(status => ['agent', status]),
      ['widget', 'completed'], ['widget', 'superseded'],
      ['browser', 'completed'], ['browser', 'failed'], ['browser', 'superseded'],
    ]) {
      let settle;
      const completion = new Promise((resolve, reject) => { settle = status.endsWith('error') ? reject : resolve; });
      let followed = 0;
      let resumed = 0;
      let finished = 0;
      let onError = 0;
      const pending = { interrupted: false, finish() {
        if (voice._pendingModelTurn === this) {
          voice._pendingModelTurn = null;
          voice.isProcessing = false;
        }
        finished++;
      } };
      const context = {
        window: { FrostSourcePolicy: { sourceRequestPolicy: () => ({ publicOnly: false }) } },
        AbortController, console: { error() {} }, recordVoiceActivity() {},
        voiceChatFailureMessage: error => error.message,
      };
      const method = vm.runInNewContext('({' + doChat + '})._doChat', context);
      const voice = {
        config: {}, _pendingModelTurn: null,
        beginPendingModelTurn() { this._pendingModelTurn = pending; this.isProcessing = true; return pending; },
        tryWidgetTask: () => kind === 'widget' ? completion : null,
        tryBrowserTask: () => kind === 'browser' ? completion : null,
        tryAgentTask: () => kind === 'agent' ? completion : null,
        _setState(key, value) { this[key] = value; },
        _setStates(values) { Object.assign(this, values); },
        _continueConversation(delay, usable) {
          assert.equal(delay, kind === 'widget' ? 0 : 400);
          assert.equal(usable, status === 'completed');
          followed++;
          return status !== 'inactive';
        },
        resumeListening() { resumed++; },
        onError() { onError++; },
      };
      const result = method.call(voice, 'What is the weather today?');
      assert.equal(voice.isProcessing, true);
      if (status === 'interrupted') pending.interrupted = true;
      if (status.startsWith('superseded')) voice._pendingModelTurn = { interrupted: false };
      if (status.endsWith('error')) settle(new Error('synthetic task creation failure'));
      else settle(kind === 'browser' && status === 'failed' ? null : { status });
      await result;
      assert.equal(voice.isProcessing, status.startsWith('superseded'), status + ' does not clear a newer waiting state');
      assert.equal(followed, status === 'interrupted' || status.startsWith('superseded') ? 0 : 1,
        status + ' reopens only its own bounded conversation recorder');
      assert.equal(resumed, status === 'inactive' ? 1 : 0, 'only inactive conversations return to the wake-word trigger');
      assert.equal(finished, 1);
      assert.equal(onError, status === 'error' ? 1 : 0);
    }
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const begin = app.match(/function beginClientTurn\(cancel, signal, voiceInput\) \{[\s\S]*?\n      \}/);
    const end = app.match(/function endChatTurn\(turn, keepMonitor\) \{[\s\S]*?\n      \}/);
    assert(begin && end);
    let monitors = 0;
    let monitorFinishes = 0;
    let cancellations = 0;
    const context = {
      activeClientTurn: null, chatInFlight: true, isStreaming: true, sendBtn: { disabled: true },
      clientTurnGeneration: 0, syncStopResponseControl() {},
      window: { Frost: { voiceController: { beginPendingModelTurn() {
        monitors++;
        return { finish() { monitorFinishes++; } };
      } } } },
    };
    vm.runInNewContext(begin[0] + '\n' + end[0], context);
    const abort = new AbortController();
    const delegated = context.beginClientTurn(() => { cancellations++; }, abort.signal, true);
    assert.equal(monitors, 0, 'voice delegation must not overwrite the existing outer voice owner');
    abort.abort();
    assert.equal(cancellations, 1, 'the existing signal still interrupts delegated work exactly once');
    assert.equal(delegated.interrupted, true);
    context.endChatTurn(delegated);
    const typed = context.beginClientTurn(() => {}, null, false);
    assert.equal(monitors, 1, 'typed requests retain their own existing monitor lifecycle');
    context.endChatTurn(delegated);
    assert.equal(context.activeClientTurn, typed, 'late old cleanup cannot clear a newer task');
    context.endChatTurn(typed);
    assert.equal(monitorFinishes, 1);
    assert.equal(context.chatInFlight, false);
    assert.equal(context.sendBtn.disabled, false);
  }
  {
    class Element {
      constructor(tag) {
        this.tagName = tag;
        this.children = [];
        this.listeners = new Map();
        this.parentNode = null;
        this.attributes = {};
        this.disabled = false;
        this.value = '';
        this.textContent = '';
      }
      appendChild(child) {
        if (child.parentNode) child.remove();
        this.children.push(child);
        child.parentNode = this;
        if (this.tagName === 'select' && !this.value) this.value = child.value;
        return child;
      }
      append(...children) { children.forEach(child => this.appendChild(child)); }
      remove() {
        if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this);
        this.parentNode = null;
      }
      setAttribute(name, value) { this.attributes[name] = value; }
      addEventListener(name, handler) { this.listeners.set(name, handler); }
      click() { if (!this.disabled) return this.listeners.get('click')?.(); }
    }
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const start = app.indexOf('          function renderNativeModelChoice(latest) {');
    const end = app.indexOf('          function renderNativeProgress(latest, progress) {', start);
    assert(start >= 0 && end > start, 'Read the actual native model choice control');
    const source = app.slice(start, end);
    const snapshotStart = app.indexOf('onSnapshot: function(latest) {', start);
    const modelChoiceCall = app.indexOf('renderNativeModelChoice(latest);', snapshotStart);
    const projectionGuard = app.indexOf('if (!latest.native_projection) return;', snapshotStart);
    assert(snapshotStart >= 0 && modelChoiceCall >= snapshotStart && projectionGuard > modelChoiceCall,
      'Render the local queue choice before requiring a native projection');
    const requests = [];
    let reconciles = 0;
    const context = vm.createContext({
      nativeTurn: true,
      task: { id: 'queued-native-task', repository_context: { nativeAgent: {
        envelope: { experience: 'agent' },
      } } },
      taskMessage: new Element('div'),
      nativeModelChoice: null,
      nativeModelChoiceDismissed: false,
      nativeModelChoiceSubmitted: false,
      openclawModelEntries: [
        { id: 'llama/qwen3.8:27b-q4_K_M', owned_by: 'llama', runtime: 'openclaw', name: 'Local 27B' },
        { id: 'github-copilot/gpt-5.3-codex', owned_by: 'github-copilot', runtime: 'openclaw', name: 'Frontier' },
      ],
      document: { createElement: tag => new Element(tag) },
      window: { snfxCsrfFetch: (url, options) => {
        requests.push({ url, options });
        return Promise.resolve({ ok: true, json: async () => ({ task: { id: 'queued-native-task' } }) });
      } },
      taskRecovery: { reconcile() { reconciles += 1; } },
      console, encodeURIComponent,
    });
    vm.runInContext(`${source}\nrenderNativeModelChoice`, context);
    const waiting = { status: 'queued', current_activity: 'Waiting for local model slot' };
    context.renderNativeModelChoice(waiting);
    const choice = context.taskMessage.children[0];
    assert.match(choice.children[0].textContent, /Wait locally or run this task on a frontier model\?/);
    const selector = choice.children[1];
    assert.equal(selector.children.length, 1, 'local models are excluded from frontier choices');
    assert.equal(selector.value, 'github-copilot/gpt-5.3-codex');
    assert.equal(requests.length, 0, 'silence leaves the task queued locally');
    await choice.children[2].click();
    await flush();
    assert.equal(requests.length, 1, 'one explicit answer sends one route request');
    assert.equal(requests[0].url, '/api/frost/tasks/queued-native-task/model');
    assert.deepEqual(JSON.parse(requests[0].options.body), { model: 'github-copilot/gpt-5.3-codex' });
    assert.equal(reconciles, 1);
    assert.equal(context.taskMessage.children.length, 0, 'confirmed choice removes the prompt');
    await choice.children[2].click();
    assert.equal(requests.length, 1, 'a repeated click cannot route the task twice');

    const keepContext = vm.createContext({
      nativeTurn: true,
      task: { id: 'queued-native-task', repository_context: { nativeAgent: {
        envelope: { experience: 'agent' },
      } } },
      taskMessage: new Element('div'),
      nativeModelChoice: null,
      nativeModelChoiceDismissed: false,
      nativeModelChoiceSubmitted: false,
      openclawModelEntries: context.openclawModelEntries,
      document: { createElement: tag => new Element(tag) },
      window: context.window,
      taskRecovery: { reconcile() {} },
      console, encodeURIComponent,
    });
    vm.runInContext(`${source}\nrenderNativeModelChoice`, keepContext);
    keepContext.renderNativeModelChoice(waiting);
    const keepChoice = keepContext.taskMessage.children[0];
    keepChoice.children[3].click();
    await flush();
    assert.deepEqual(JSON.parse(requests[1].options.body), { model: 'local' },
      'an explicit local choice releases the durable choice hold through the same endpoint');
    keepContext.renderNativeModelChoice(waiting);
    assert.equal(keepContext.taskMessage.children.length, 0, 'an explicit local choice dismisses the one question');
    keepContext.nativeModelChoiceDismissed = false;
    keepContext.renderNativeModelChoice({ ...waiting, repository_context: { nativeAgent: { modelChoice: 'selected' } } });
    assert.equal(keepContext.taskMessage.children.length, 0, 'a persisted choice is not asked again on refresh');
    keepContext.openclawModelEntries = [];
    keepContext.renderNativeModelChoice(waiting);
    const localOnlyChoice = keepContext.taskMessage.children[0];
    assert.equal(localOnlyChoice.children[2].textContent, 'Wait locally',
      'the local answer remains available when the frontier catalog is empty');
    let failedRequests = 0;
    let readback;
    keepContext.window = { snfxCsrfFetch(_url, options) {
      if (options?.method === 'POST') {
        failedRequests += 1;
        return Promise.reject(new Error('Unconfirmed transport'));
      }
      return new Promise(resolve => { readback = resolve; });
    } };
    localOnlyChoice.children[2].click();
    await flush();
    keepContext.renderNativeModelChoice(waiting);
    assert.equal(localOnlyChoice.children[2].disabled, true,
      'an uncertain POST cannot enable retry without persisted pending readback');
    assert.equal(failedRequests, 1, 'reconciliation does not automatically retry the uncertain POST');
    const confirmedPending = { ...waiting, id: keepContext.task.id,
      repository_context: { nativeAgent: { modelChoice: 'pending' } } };
    keepContext.renderNativeModelChoice(confirmedPending);
    assert.equal(localOnlyChoice.children[2].disabled, true, 'an older stream snapshot cannot confirm the failed POST');
    readback({ ok: true, json: async () => ({ task: confirmedPending }) });
    await flush();
    const retryChoice = keepContext.taskMessage.children[0];
    assert.notEqual(retryChoice, localOnlyChoice);
    assert.equal(retryChoice.children[2].disabled, false,
      'confirmed pending state enables an explicit manual retry');
    assert.equal(failedRequests, 1);
    retryChoice.children[2].click();
    await flush();
    assert.equal(failedRequests, 2, 'only a new owner click retries the choice');
    readback({ ok: false, status: 503 });
    await flush();
    assert.equal(retryChoice.children[2].disabled, true, 'failed readback leaves the uncertain choice disabled');
  }
  for (const [choiceExperience, postStatus, choiceRoute, nativeAgentId] of [
    ['chat', 200, 'local'], ['agent', 200, 'local', '7research'],
    ['agent', 200, 'github-copilot/gpt-5.3-codex', 'A'.repeat(80)],
    ['agent', 409, 'github-copilot/gpt-5.3-codex'],
  ]) {
    class Element {
      constructor(tagName) {
        this.tagName = tagName;
        this.children = [];
        this.listeners = new Map();
        this.attributes = {};
        this.parentNode = null;
        this.disabled = false;
        this.value = '';
        this.textContent = '';
      }
      appendChild(child) {
        if (child.parentNode) child.remove();
        this.children.push(child);
        child.parentNode = this;
        if (this.tagName === 'select' && !this.value) this.value = child.value;
        return child;
      }
      append(...children) { children.forEach(child => this.appendChild(child)); }
      remove() {
        if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this);
        this.parentNode = null;
      }
      setAttribute(name, value) { this.attributes[name] = value; }
      getAttribute(name) { return this.attributes[name]; }
      addEventListener(name, handler) { this.listeners.set(name, handler); }
      click() { if (!this.disabled) return this.listeners.get('click')?.(); }
    }
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const start = app.indexOf('      function handoffChoiceKey(context, taskId) {');
    const end = app.indexOf('      function invalidateBrowserTaskSnapshots()', start);
    assert(start >= 0 && end > start, 'Read the actual Chat handoff choice UI');
    const source = app.slice(start, end);
    const context = { accountScope: 'account-a', conversationId: 'conversation-a', generation: 5,
      ...(choiceExperience === 'agent' ? { experience: 'agent' } : {}) };
    const requests = [];
    const selectedTask = {
      id: 'handoff-task', status: 'queued', current_activity: 'Waiting for local model slot',
      repository_context: { nativeAgent: { modelChoice: 'selected' } },
    };
    const vmContext = vm.createContext({
      handoffChoiceViews: new Map(),
      handoffChoiceRequests: new Set(),
      nativeConversationMode: true,
      experience: choiceExperience,
      historyClearing: false,
      experienceSwitching: false,
      mcpAccountScope: context.accountScope,
      currentConversationId: context.conversationId,
      browserConversationGeneration: context.generation,
      messagesEl: new Element('messages'),
      openclawModelEntries: [
        { id: 'llama/qwen3.8:27b-q4_K_M', owned_by: 'llama', runtime: 'openclaw', name: 'Local 27B' },
        { id: 'github-copilot/gpt-5.3-codex', owned_by: 'github-copilot', runtime: 'openclaw', name: 'Frontier' },
      ],
      openclawModelError: '',
      document: { createElement: tag => new Element(tag) },
      window: { snfxCsrfFetch: async (url, options) => {
        requests.push({ url, options });
        if (options.method === 'POST') {
          return { ok: postStatus === 200, status: postStatus, json: async () => ({ task: selectedTask }) };
        }
        return { ok: true, json: async () => ({ task: selectedTask }) };
      } },
      console, encodeURIComponent,
    });
    vm.runInContext(`${source}\nrenderChatHandoffChoices`, vmContext);
    const choice = { taskId: selectedTask.id, correlationId: 'corr-1',
      targetAgentId: choiceExperience === 'agent' ? nativeAgentId || 'main' : 'nexus',
      taskSummary: 'Read <script>literal text</script> safely', localModel: 'llama/qwen3.8:27b-q4_K_M' };
    vmContext.renderChatHandoffChoices([choice], context, { complete: true });
    if (choiceExperience === 'chat') {
      assert.equal(vmContext.messagesEl.children.length, 0, 'Chat never renders a local/frontier queue question');
      assert.equal(requests.length, 0, 'suppressing a legacy Chat choice never submits a model request');
      continue;
    }
    let card = vmContext.messagesEl.children[0];
    assert(card.children[0].textContent.includes(choice.targetAgentId.toUpperCase() + ' task is waiting'));
    if (choiceExperience === 'agent') {
      const sibling = { ...choice, taskId: 'another-child', taskSummary: 'A different research task' };
      vmContext.renderChatHandoffChoices([choice, sibling], context, { complete: true });
      assert.equal(vmContext.messagesEl.children.length, 2);
      assert.notEqual(card.children[0].textContent, vmContext.messagesEl.children[1].children[0].textContent);
      assert(card.children[0].textContent.includes(choice.taskSummary));
      assert(card.children[0].textContent.includes('[' + choice.taskId + ']'));
      assert.equal(card.children[0].children.length, 0, 'task summaries remain literal text, never HTML');
      vmContext.renderChatHandoffChoices([choice], context, { complete: true });
    }
    if (choiceExperience === 'agent' && choiceRoute === 'local') {
      const models = vmContext.openclawModelEntries;
      vmContext.openclawModelEntries = [];
      let catalogueReads = 0, config;
      vmContext.fetch = async () => ++catalogueReads === 1 ? { ok: false }
        : { ok: true, json: async () => ({ data: models }) };
      vmContext.renderChatModelOptions = () => {};
      vmContext.document.addEventListener = () => {};
      vmContext.window.SNFXAgentTaskRecovery = { createAgentModelChoicePoller(value) {
        config = value; return { start() {}, visibilityChanged() {} };
      } };
      const loaderStart = app.indexOf('      function loadOpenclawModelOptions() {');
      const loaderEnd = app.indexOf('      // Load configured default chat model', loaderStart);
      vm.runInContext(app.slice(loaderStart, loaderEnd), vmContext);
      const pollerStart = app.indexOf('      var agentModelChoicePoller = ');
      vm.runInContext(app.slice(pollerStart, app.indexOf('      function handoffChoiceKey(', pollerStart)), vmContext);
      await config.onChoices([choice], context, { complete: true });
      assert.equal(catalogueReads, 1);
      const failedCard = vmContext.messagesEl.children[0];
      assert.equal(failedCard.children[1].children.some(element => element.textContent === 'Use frontier model'), false);
      await config.onChoices([choice], context, { complete: true });
      assert.equal(catalogueReads, 2, 'the shipped poller retries a failed catalogue');
      card = vmContext.messagesEl.children[0];
      assert.notEqual(card, failedCard, 'an existing card refreshes after catalogue recovery');
      assert(card.children[1].children.some(element => element.textContent === 'Use frontier model'));
      assert.equal(requests.length, 0, 'catalogue recovery never submits a model choice');
    }
    const controls = card.children[1];
    assert.equal(controls.children[0].textContent, 'Use local model',
      'a local route is offered even when it must wait for a model slot');
    assert.equal(controls.children[1].children.length, 1,
      'local models are excluded from frontier choices');
    assert.equal(requests.length, 0, 'no answer leaves the task queued without a POST');
    card.getAttribute = name => card.attributes[name];
    vmContext.renderChatHandoffChoices([], context, { complete: true, taskIds: ['other-task'] });
    assert.equal(vmContext.messagesEl.children.length, 1,
      'the final page cannot remove an unanswered choice from another page');
    const choiceButton = controls.children[choiceRoute === 'local' ? 0 : 2];
    await Promise.all([choiceButton.click(), choiceButton.click()]);
    await flush();
    assert.equal(requests.filter(request => request.options.method === 'POST').length, 1);
    assert.deepEqual(JSON.parse(requests[0].options.body), { model: choiceRoute });
    assert.equal(requests.some(request => request.options.method === 'GET'),
      true, 'a successful route choice is reconciled with a task read');
    assert.equal(vmContext.messagesEl.children.length, 0,
      'the choice is removed only after the selected state is read back');
    await choiceButton.click();
    assert.equal(requests.filter(request => request.options.method === 'POST').length, 1,
      'a resolved handoff cannot submit a second choice');
  }
  console.log('Agent task recovery: error recovery, healthy-stream watchdog and terminal races passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
