'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { CHAT_TOOLS, applyChatToolPolicy, prepareChatToolPolicy,
  handoffContext, handoffObjective } = require('../lib/frostChatRuntime');
const { createNativeConversations } = require('../lib/nativeConversations');
const { createChatReports } = require('../public/js/agent-task-recovery');

const deviceId = 'a'.repeat(64);
function policyFixture(prior) {
  const session = { key: 'agent:main:fixture', agentId: 'main', hasActiveRun: false,
    sessionId: 'physical', lifecycleRevision: 'revision',
    toolRestrictionOwner: { deviceId, sessionId: 'physical', lifecycleRevision: 'revision' },
    ...(prior ? { toolOverrides: prior } : {}) };
  const calls = [];
  const state = { tools: [...CHAT_TOOLS], mutate: value => value };
  const request = async (method, params) => {
    calls.push({ method, params });
    if (method === 'sessions.patch') return state.mutate({ ok: true, key: session.key,
      entry: { ...session, toolOverrides: params.toolOverrides } });
    assert.equal(method, 'tools.effective');
    return { agentId: 'main', groups: [{ tools: state.tools.map(id => ({ id })) }] };
  };
  return { session, calls, state, request,
    run: () => applyChatToolPolicy(request, session, { agentId: 'main', deviceId }) };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

async function main() {
  const allowed = policyFixture();
  await allowed.run();
  assert.deepEqual(allowed.calls.map(call => call.method), ['sessions.patch', 'tools.effective']);
  const patch = allowed.calls[0].params;
  assert.equal(patch.expectedSessionId, 'physical');
  assert.equal(patch.expectedLifecycleRevision, 'revision');
  assert.deepEqual(patch.toolOverrides.allowedTools, [...CHAT_TOOLS].sort());
  assert.equal(patch.toolOverrides.webSearch, false);
  for (const id of ['browser', 'exec', 'web_search', 'memory_search', 'tool_search', 'tool_call',
    'knowledge_search', 'sessions_spawn', 'apply_patch']) {
    const f = policyFixture();
    f.state.tools.push(id);
    await assert.rejects(f.run(), /ceiling/, `native inventory must reject ${id}`);
  }
  const nine = policyFixture();
  nine.state.tools.push('extra_one', 'extra_two');
  await assert.rejects(nine.run(), /ceiling/);
  const absent = policyFixture();
  absent.state.tools = ['status_overview'];
  await assert.rejects(absent.run(), /handoff/);
  for (const mutate of [
    receipt => ({ ...receipt, ok: false }),
    receipt => ({ ...receipt, key: 'foreign' }),
    receipt => ({ ...receipt, entry: { ...receipt.entry, lifecycleRevision: 'changed' } }),
    receipt => ({ ...receipt, entry: { ...receipt.entry, toolOverrides: null } }),
    receipt => ({ ...receipt, entry: { ...receipt.entry, toolRestrictionOwner: null } }),
  ]) {
    const f = policyFixture();
    f.state.mutate = mutate;
    await assert.rejects(f.run(), /receipt/);
  }
  for (const owner of [null, { deviceId: 'b'.repeat(64), sessionId: 'physical', lifecycleRevision: 'revision' }]) {
    const f = policyFixture();
    f.session.toolRestrictionOwner = owner;
    await assert.rejects(f.run(), /owner/);
    assert.equal(f.calls.length, 0);
  }
  const fresh = policyFixture();
  delete fresh.session.toolRestrictionOwner;
  fresh.state.mutate = receipt => ({ ...receipt, entry: { ...receipt.entry,
    toolRestrictionOwner: { deviceId, sessionId: 'physical', lifecycleRevision: 'revision' } } });
  await fresh.run();
  const strict = policyFixture({ allowedTools: ['agent_handoff'], mcpServers: { private: false },
    skills: { native: false } });
  strict.state.tools = ['agent_handoff'];
  await strict.run();
  assert.deepEqual(strict.calls[0].params.toolOverrides.allowedTools, ['agent_handoff']);
  assert.deepEqual(strict.calls[0].params.toolOverrides.mcpServers, { private: false });
  const empty = policyFixture({ allowedTools: [] });
  empty.state.tools = [];
  await assert.rejects(empty.run(), /handoff/);
  assert.deepEqual(empty.calls[0].params.toolOverrides.allowedTools, []);
  const retained = policyFixture({ allowedTools: ['agent_handoff'], webSearch: false });
  retained.state.tools = ['agent_handoff'];
  await retained.run();
  assert.deepEqual(retained.calls.map(call => call.method), ['tools.effective'],
    'a matching prior receipt must reconcile without replaying the policy mutation');
  console.log('ok native Chat policy enforces exact inventory, ownership, CAS and stricter prior caps');

  for (const mutate of [
    value => value,
    value => ({ ...value, sessionId: 'changed' }),
    value => ({ ...value, lifecycleRevision: 'changed' }),
    value => ({ ...value, agentId: 'foreign' }),
    value => ({ ...value, hasActiveRun: true }),
    value => ({ ...value, archived: true }),
    value => ({ ...value, toolOverrides: { allowedTools: ['agent_handoff'] } }),
    value => ({ ...value, toolRestrictionOwner: { ...value.toolRestrictionOwner, deviceId: 'b'.repeat(64) } }),
  ]) {
    const f = policyFixture();
    Object.assign(f.session, { agentId: 'main', hasActiveRun: false });
    const current = mutate(structuredClone(f.session));
    let stops = 0;
    const prepare = () => prepareChatToolPolicy(async () => ({
      methods: ['sessions.describe', 'sessions.patch', 'tools.effective'], scopes: ['operator.read', 'operator.admin'],
      request: (method, params) => method === 'sessions.describe' ? { session: current } : f.request(method, params),
      stop() { stops++; },
    }), f.session, { agentId: 'main', deviceId });
    if (JSON.stringify(current) === JSON.stringify(f.session)) await prepare();
    else {
      await assert.rejects(prepare(), /changed|owner/);
      assert.equal(f.calls.length, 0, 'identity/policy changes must not reach administrative mutation');
    }
    assert.equal(stops, 1, 'administrative connection must close on success and all failures');
  }
  console.log('ok administrative preparation binds current idle identity and closes without changing foreign or changed policy');

  const messages = Array.from({ length: 10 }, (_, index) => [
    { role: 'user', content: `user-${index}` }, { role: 'tool', content: 'must not be carried' },
    { role: 'assistant', content: `assistant-${index}` },
  ]).flat();
  const context = handoffContext(messages);
  assert.equal(context.length, 6);
  assert.deepEqual(context[0], { user: 'user-4', assistant: 'assistant-4', truncated: false });
  assert(!JSON.stringify(context).includes('must not be carried'));
  const oversized = handoffContext(Array.from({ length: 6 }, () => [
    { role: 'user', content: '\u0000'.repeat(10000) },
    { role: 'assistant', content: '"'.repeat(10000) },
  ]).flat());
  assert(oversized.every(turn => turn.truncated));
  assert(handoffObjective('x'.repeat(2000), oversized).length <= 8000);
  console.log('ok context selects six user-started turns, excludes tools and explicitly marks size truncation');

  const conversationId = crypto.randomUUID();
  const runId = crypto.randomUUID();
  let row = { key: 'agent:main:source', agentId: 'main', sessionId: 'physical',
    lifecycleRevision: 'rev', lastRunId: runId, hasActiveRun: true };
  let history = { sessionKey: row.key, sessionId: row.sessionId, hasMore: false,
    messages: [...messages.filter(message => message.role !== 'tool'),
      { role: 'assistant', hidden: true, content: 'Hidden scratchpad must not cross' }] };
  const historyCalls = [];
  const service = createNativeConversations({
    enabled: () => true,
    repository: { getMetadata: async owner => owner === 'alice'
      ? { native_session_key: row.key, native_agent_id: 'main', native_session_id: 'physical' } : null },
    connect: async () => ({ methods: ['sessions.describe', 'chat.history'], stop() {},
      async request(method, params) {
        historyCalls.push({ method, params });
        return method === 'sessions.describe' ? { session: row } : history;
      } }),
  });
  const caller = { owner: 'alice', repository_context: { nativeAgent: {
    conversationId, sessionKey: row.key, sessionId: row.sessionId, runId,
  } } };
  assert.equal((await service.handoffHistory(caller)).length, 20);
  assert(historyCalls.every(call => !['agent', 'chat.send', 'tools.invoke'].includes(call.method)));
  row = { ...row, lastRunId: crypto.randomUUID() };
  await assert.rejects(service.handoffHistory(caller), /source/);
  row = { ...row, lastRunId: runId };
  history = { ...history, sessionId: 'foreign' };
  await assert.rejects(service.handoffHistory(caller), /invalid conversation response/i);
  history = { ...history, sessionId: 'physical', messages: messages.slice(-3), hasMore: true };
  await assert.rejects(service.handoffHistory(caller), /six Chat turns/);
  console.log('ok context reads only exact owned active native source and rejects incomplete or foreign history');

  let current = { account: 'alice', conversationId };
  const storage = new Map();
  const reports = [];
  const timers = [];
  let resolveResponse;
  let tasks = [];
  const options = { context: () => current, storage: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
  }, fetch: async url => {
    assert(url.includes(`chatReports=${conversationId}`));
    if (resolveResponse === null) return new Promise(resolve => { resolveResponse = resolve; });
    const offset = Number(new URL(url, 'https://fixture.invalid').searchParams.get('offset'));
    return { ok: true, json: async () => ({ tasks: tasks.slice(offset, offset + 100) }) };
  }, onReport: task => reports.push(task.id),
  schedule: callback => { timers.push(callback); return timers.length; }, cancelSchedule() {},
  onError: error => { throw error; } };
  const task = { id: crypto.randomUUID(), status: 'completed', repository_context: { nativeAgent: {
    executionMode: 'background', envelope: { experience: 'agent' }, chatHandoff: { conversationId },
  } } };
  tasks = [task, { ...task, id: crypto.randomUUID(), repository_context: { nativeAgent: {
    executionMode: 'background', envelope: { experience: 'agent' },
  } } }];
  const poller = createChatReports(options);
  poller.start();
  await flush();
  assert.deepEqual(reports, [task.id]);
  timers.shift()();
  await flush();
  assert.equal(reports.length, 1, 'repeated polling cannot replay terminal delivery');
  poller.stop();
  const restored = createChatReports(options);
  restored.start();
  await flush();
  assert.equal(reports.length, 1, 'same-tab reload receipt suppresses duplicate delivery');
  restored.stop();
  resolveResponse = null;
  const delayed = createChatReports(options);
  delayed.start();
  await flush();
  current = { account: 'bob', conversationId };
  resolveResponse({ ok: true, json: async () => ({ tasks: [{ ...task, id: crypto.randomUUID() }] }) });
  await flush();
  assert.equal(reports.length, 1, 'late account-switched response cannot deliver');
  delayed.stop();
  current = { account: 'alice', conversationId };
  resolveResponse = undefined;
  timers.length = 0;
  tasks = Array.from({ length: 101 }, () => ({ ...task, id: crypto.randomUUID() }));
  const paged = createChatReports(options);
  paged.start();
  await flush();
  assert.equal(reports.length, 101);
  timers.shift()();
  await flush();
  assert.equal(reports.length, 102, 'older handoff results cannot starve behind the newest 100 tasks');
  paged.stop();
  console.log('ok report polling isolates Chat origin/account and reads durable results without replaying work');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
