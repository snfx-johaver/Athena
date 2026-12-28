'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const express = require('express');
const { requireAuth } = require('../lib/sessionGuard');
const { createTodoClient, validateRequest, validateConfig, projectTask, graphChanges } =
  require('../integrations/openclaw/snfx-todo/client.cjs');
const { projectTodoReceipt, projectSettings, createMicrosoftTodoRouter } = require('../lib/microsoftTodo');
const { createCommunicationTodoService, createCommunicationTodoRouter } = require('../lib/communicationTodo');
const { createCommunicationRequestGate } = require('../lib/communicationRequestGate');
const { createCommunicationCalendarService, createCommunicationCalendarRouter } = require('../lib/communicationCalendar');
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
const config = { clientId: '00000000-0000-0000-0000-000000000001', tenant: 'common', defaultListId: '' };
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
test('provider cooldown honors seconds and HTTP dates, backs off invalid delays, and blocks queued requests', async () => {
  for (const header of ['45', 'Thu, 01 Jan 1970 00:00:45 GMT', null, 'invalid', '0']) {
    let clock = 0, calls = 0;
    const gate = createCommunicationRequestGate({ now: () => clock });
    const send = async () => { calls++; return new Response(null, {
      status: 429, headers: header === null ? {} : { 'Retry-After': header },
    }); };
    const first = await Promise.allSettled([gate.run('one', send), gate.run('one', send)]);
    const delay = ['45', 'Thu, 01 Jan 1970 00:00:45 GMT'].includes(header) ? 45 : 30;
    assert.equal(first.every(result => result.status === 'rejected' && result.reason.retryAfter === delay), true);
    assert.equal(calls, 1, 'queued requests must not reach the provider after the first throttle');
    await gate.run('two', async () => new Response(null, { status: 204 }));
    clock = delay * 1000 - 1;
    await assert.rejects(gate.run('one', send), { status: 429, retryAfter: 1 });
    assert.equal(calls, 1);
    clock++;
    await assert.rejects(gate.run('one', send), { retryAfter: header === '45' ? 45 : 60 });
    assert.equal(calls, 2);
  }
});
test('To Do and Calendar share account cooldown without replaying provider writes', async () => {
  let calls = 0;
  const accounts = { list: async () => [],
    withAccount: async (id, _capability, callback) => callback({
      id, provider: 'microsoft', accountType: 'personal', capabilities: ['todo', 'calendar'], accessToken: 'synthetic-access',
    }) };
  const fetchImpl = async () => { calls++; return new Response(null, { status: 429, headers: { 'Retry-After': '60' } }); };
  const todo = createCommunicationTodoService({ accounts, fetchImpl });
  const calendar = createCommunicationCalendarService({ accounts, fetchImpl });
  await assert.rejects(todo.execute({ accountId: sharedAccountId, operation: 'snapshot' }), { status: 429, retryAfter: 60 });
  await assert.rejects(calendar.execute({ accountId: sharedAccountId, operation: 'calendars' }), { status: 429 });
  await assert.rejects(calendar.execute({ accountId: sharedAccountId, calendarId: 'primary', operation: 'create',
    confirmed: true, event: { summary: 'Do not replay', start: { date: '2026-12-05' }, end: { date: '2026-12-06' } } }), { status: 429 });
  assert.equal(calls, 1);
});
test('HTTP throttling forwards retry metadata through native-compatible JSON without asking for reconnection', async () => {
  let calls = 0;
  const accounts = { list: async () => [],
    withAccount: async (id, _capability, callback) => callback({
      id, provider: 'microsoft', accountType: 'personal', capabilities: ['todo', 'calendar'], accessToken: 'synthetic-access',
    }) };
  const fetchImpl = async () => { calls++; return new Response(null, { status: 429, headers: { 'Retry-After': '600' } }); };
  const app = express(); app.use(express.json());
  app.use('/todo', createCommunicationTodoRouter({ service: createCommunicationTodoService({ accounts, fetchImpl }) }));
  app.use('/calendar', createCommunicationCalendarRouter({
    service: createCommunicationCalendarService({ accounts, fetchImpl }), onError: () => {},
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    for (const service of ['todo', 'calendar']) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/${service}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: sharedAccountId, operation: service === 'todo' ? 'snapshot' : 'calendars' }),
      });
      assert.equal(response.status, 429);
      const body = await response.json();
      assert.equal(Number(response.headers.get('Retry-After')), body.retryAfter);
      assert.equal(body.retryAfter >= 599 && body.retryAfter <= 600, true);
      assert.match(body.message || body.error, /Microsoft is limiting requests/);
      assert.doesNotMatch(JSON.stringify(body), /Reconnect|synthetic-access/);
    }
    assert.equal(calls, 1);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('task widget retains data and skips manual and scheduled provider reads throughout Retry-After', async () => {
  const dom = fixtureDom();
  let clock = 0, calls = 0;
  dom.globals.Date = class extends Date { static now() { return clock; } };
  const { createMicrosoftTodoWidget } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget']);
  const widget = createMicrosoftTodoWidget({ document: dom.document, fetch: async (_url, init) => {
    if (init.method === 'GET') return json({ accounts: [] });
    calls++;
    if (calls === 1) return json({ source: 'microsoft-todo', operation: 'snapshot',
      checkedAt: '2026-12-05T00:00:00Z', lists: [{ id: 'one', title: 'Retained list' }], listId: 'one', tasks: [] });
    if (calls === 2) return json({ message: 'Wait for Microsoft.', retryAfter: 600 }, 429);
    return json({ source: 'microsoft-todo', operation: 'snapshot',
      checkedAt: '2026-12-05T00:10:00Z', lists: [{ id: 'one', title: 'Fresh list' }], listId: 'one', tasks: [] });
  } });
  try {
    widget.start(); await settle();
    assert.equal([...dom.timers.values()].some(timer => timer.delay === 300000), true);
    dom.button(widget.element, 'Refresh tasks').fire('click'); await settle();
    assert.match(widget.element.textContent, /Retained list/);
    assert.match(widget.element.textContent, /Wait for Microsoft/);
    dom.button(widget.element, 'Refresh tasks').fire('click'); await settle();
    assert.equal(calls, 2);
    assert.equal([...dom.timers.values()].some(timer => timer.delay === 600000), true);
    clock = 600000;
    dom.button(widget.element, 'Refresh tasks').fire('click'); await settle();
    assert.equal(calls, 3);
    assert.match(widget.element.textContent, /Fresh list/);
  } finally { widget.clear(); }
  assert.equal(dom.timers.size, 0);
});
test('real Admin controller saves current revisions, shows device consent, polls and reports errors without leaking tokens', async () => {
  const dom = fixtureDom(), doc = dom.document;
  const form = doc.createElement('section');
  form.setAttribute('data-todo-admin', '');
  doc.body.append(form);
  function element(tag, attribute, value) {
    const node = doc.createElement(tag); node.setAttribute(attribute, value); form.append(node); return node;
  }
  const status = element('p', 'role', 'status');
  const client = element('input', 'name', 'clientId');
  element('input', 'name', 'tenant');
  element('input', 'name', 'defaultListId');
  const signIn = element('div', 'data-todo-signin', '');
  const code = element('code', 'data-todo-code', '');
  const link = element('a', 'data-todo-link', '');
  const buttons = {};
  for (const action of ['get', 'update', 'connect', 'disconnect']) {
    const button = element('button', 'data-todo-action', action);
    button.dataset.todoAction = action;
    button.click = () => form.fire('click', { target: button });
    buttons[action] = button;
  }
  const calls = [];
  let failed = false;
  dom.globals.fetch = async (url, init) => {
    assert.equal(init.headers['X-CSRF-Token'], 'fixture-token');
    assert.equal(init.credentials, 'same-origin');
    const action = url.split('/').pop(), body = JSON.parse(init.body);
    calls.push({ action, body });
    if (failed) return json({ message: 'Planted native setup failure' }, 503);
    return json({ revision: action === 'get' ? 'first-revision' : 'next-revision',
      configured: true, connected: action === 'poll', values: config,
      ...(action === 'connect' ? { verificationUri: 'https://www.microsoft.com/link', userCode: 'ABCD-EFGH', interval: 5000 } : {}) });
  };
  dom.load('microsoftTodoAdmin.js', ['mountMicrosoftTodoAdmin']).mountMicrosoftTodoAdmin(doc.body,
    () => ({ 'X-CSRF-Token': 'fixture-token' }));
  await settle();
  assert.equal(calls[0].action, 'get');
  assert.equal(client.value, config.clientId);
  client.value = '  ' + config.clientId + '  ';
  buttons.update.click(); await settle();
  assert.equal(calls[1].body.expectedRevision, 'first-revision');
  assert.equal(calls[1].body.values.clientId, config.clientId);
  buttons.connect.click(); await settle();
  assert.equal(calls[2].body.expectedRevision, 'next-revision');
  assert.equal(code.textContent, 'ABCD-EFGH');
  assert.equal(link.href, 'https://www.microsoft.com/link');
  assert.equal(signIn.hidden, false);
  const timer = [...dom.timers.values()][0];
  assert.equal(timer.delay, 5000);
  await timer.callback(); await settle();
  assert.equal(calls[3].action, 'poll');
  assert.match(status.textContent, /Microsoft account connected/);
  assert.equal(signIn.hidden, true);
  failed = true;
  buttons.disconnect.click(); await settle();
  assert.equal(calls[4].body.disconnect, true);
  assert.equal(status.textContent, 'Planted native setup failure');
  assert.equal(buttons.update.disabled, false);
});
test('Admin setup awaits headers and retries only a rejected CSRF request, not other failures', async () => {
  const dom = fixtureDom(), doc = dom.document;
  const form = doc.createElement('section');
  form.setAttribute('data-todo-admin', '');
  doc.body.append(form);
  for (const [tag, attribute, value] of [['p', 'role', 'status'], ['input', 'name', 'clientId'],
    ['input', 'name', 'tenant'], ['input', 'name', 'defaultListId'], ['div', 'data-todo-signin', ''],
    ['code', 'data-todo-code', '']]) {
    const node = doc.createElement(tag); node.setAttribute(attribute, value); form.append(node);
  }
  const button = doc.createElement('button');
  button.setAttribute('data-todo-action', 'get'); button.dataset.todoAction = 'get';
  button.click = () => form.fire('click', { target: button }); form.append(button);
  const refreshes = [], requests = [];
  dom.globals.fetch = async (_url, init) => {
    requests.push(init);
    if (requests.length === 1) return json({ error: 'Invalid CSRF token' }, 403);
    if (requests.length === 2) {
      assert.equal(init.headers['X-CSRF-Token'], 'fresh-token');
      return json({ revision: 'current', configured: true, connected: false, values: config });
    }
    return json({ error: 'Operator permission denied' }, 403);
  };
  dom.load('microsoftTodoAdmin.js', ['mountMicrosoftTodoAdmin']).mountMicrosoftTodoAdmin(doc.body, async refresh => {
    refreshes.push(refresh);
    return { 'X-CSRF-Token': refresh ? 'fresh-token' : 'old-token' };
  });
  await settle();
  assert.deepEqual(refreshes, [false, true]);
  assert.equal(form.querySelector('[name="clientId"]').value, config.clientId);
  button.click(); await settle();
  assert.equal(requests.length, 3, 'A non-CSRF failure must not be retried');
  assert.equal(form.querySelector('[role="status"]').textContent, 'Operator permission denied');
});
function rawTask(id = 'task-one') {
  return { id, title: '<script>not executable</script>', status: 'notStarted', importance: 'normal',
    body: { contentType: 'text', content: 'Notes' }, dueDateTime: null,
    lastModifiedDateTime: new Date().toISOString(), checklistItems: [{ id: 'step-one', displayName: 'First step', isChecked: false }] };
}
function fixture(options = {}) {
  let state = options.empty ? null : { version: 1, revision: 'fixture-revision', values: config,
    accessToken: 'fixture-access', refreshToken: 'fixture-refresh', expiresAt: Date.now() + 3600000 };
  let clock = Date.now();
  const calls = [];
  const tasks = new Map([['task-one', rawTask()], ['task-two', rawTask('task-two')]]);
  const controls = { ignoreWrite: false, failReadback: false, failWrite: false, badPage: '', omitChecklist: false,
    pageTasks: false, listId: 'list-one', writeStatus: 0,
    nextDeviceOAuth: null, nextOAuth: null, saves: 0 };
  const clientOptions = {
    rootDir: path.join(__dirname, 'synthetic-private-store-never-created'),
    now: () => clock,
    readFile() { if (!state) throw Object.assign(new Error('missing fixture'), { code: 'ENOENT' }); return JSON.stringify(state); },
    async writeFile({ content, durable }) {
      assert.equal(durable, true);
      controls.saves++;
      if (!options.ignoreSave) state = JSON.parse(content);
    },
    async fetchImpl(url, init) {
      calls.push({ url, init });
      options.onProviderCall?.({ url, method: init.method });
      assert.equal(init.redirect, 'error');
      if (url.includes('login.microsoftonline.com')) {
        const body = new URLSearchParams(init.body);
        assert.equal(body.get('client_id'), config.clientId);
        if (url.endsWith('devicecode')) return controls.nextDeviceOAuth || json({ device_code: 'fixture-device-code', user_code: 'ABCD-EFGH',
          verification_uri: 'https://www.microsoft.com/link', expires_in: 900, interval: 5 });
        return controls.nextOAuth || json({ token_type: 'Bearer', access_token: 'fixture-new-access',
          refresh_token: 'fixture-new-refresh', expires_in: 3600, scope: 'Tasks.ReadWrite' });
      }
      assert.equal(new URL(url).origin, 'https://graph.microsoft.com');
      assert.match(init.headers.Authorization, /^Bearer fixture-/);
      const parsed = new URL(url);
      const parts = parsed.pathname.split('/');
      const taskId = decodeURIComponent(parts[7] || '');
      const stepId = decodeURIComponent(parts[9] || '');
      const method = init.method;
      if (method === 'GET') {
        if (parts.length === 5) return json({ value: [{ id: controls.listId, displayName: 'Personal', isOwner: true, isShared: false }],
          ...(controls.badPage ? { '@odata.nextLink': controls.badPage } : {}) });
        const wireTask = task => {
          if (!controls.omitChecklist) return task;
          const raw = { ...task };
          delete raw.checklistItems;
          if (controls.omitChecklist === 'partial') {
            raw.checklistItems = [];
            raw['checklistItems@odata.nextLink'] = 'https://outside.invalid/untrusted-expanded-page';
          }
          return raw;
        };
        if (parts.length === 7) {
          const value = [...tasks.values()].map(wireTask);
          if (!controls.pageTasks) return json({ value });
          return parsed.searchParams.has('$skip') ? json({ value: value.slice(1) })
            : json({ value: value.slice(0, 1),
              '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/todo/lists/' + controls.listId + '/tasks?$skip=1' });
        }
        if (controls.failReadback) throw new Error('planted readback failure');
        if (parts[8] === 'checklistItems') return json({ value: tasks.get(taskId).checklistItems });
        return tasks.has(taskId) ? json(wireTask(tasks.get(taskId))) : json({ error: 'missing' }, 404);
      }
      if (controls.writeStatus) return json({ error: 'fixture write rejected' }, controls.writeStatus);
      if (controls.failWrite) throw new Error('planted write failure');
      const changes = init.body ? JSON.parse(init.body) : {};
      if (parts[8] === 'checklistItems') {
        const task = tasks.get(taskId);
        if (!controls.ignoreWrite) {
          if (method === 'POST') task.checklistItems.push({ id: 'step-new', ...changes });
          if (method === 'PATCH') Object.assign(task.checklistItems.find(step => step.id === stepId), changes);
          if (method === 'DELETE') task.checklistItems = task.checklistItems.filter(step => step.id !== stepId);
        }
        return method === 'DELETE' ? new Response(null, { status: 204 }) : json({ id: stepId || 'step-new' });
      }
      if (!taskId && method === 'POST') {
        if (!controls.ignoreWrite) tasks.set('task-new', { ...rawTask('task-new'), checklistItems: [], ...changes });
        return json({ id: 'task-new' }, 201);
      }
      if (!controls.ignoreWrite) {
        if (method === 'DELETE') tasks.delete(taskId);
        else Object.assign(tasks.get(taskId), changes);
      }
      return method === 'DELETE' ? new Response(null, { status: 204 }) : json({ id: taskId });
    },
    ...(options.effects ? { effects: options.effects } : {}),
    ...(options.requireEffects ? { requireEffects: true } : {}),
  };
  const client = createTodoClient(clientOptions);
  const guard = () => {};
  return { client, calls, controls, tasks, fetchImpl: clientOptions.fetchImpl, state: () => state, advance: ms => { clock += ms; },
    execute: input => client.execute(input, undefined, guard),
    settings: (action, input) => client.settings(action, input, undefined, guard) };
}
test('typed requests reject field injection, title-based writes, missing revisions and invalid dates', () => {
  for (const input of [
    { operation: 'exec' }, { operation: 'lists', url: 'https://outside.invalid' },
    { operation: 'create', listId: 'list-one', changes: { title: '' } },
    { operation: 'update', listId: 'list-one', taskId: 'task-one', changes: { completed: true } },
    { operation: 'create', listId: 'list-one', changes: { title: 'X', dueDate: '2026-02-31' } },
    { operation: 'create', listId: 'list-one', changes: { title: 'X', dueDate: null, dueInstant: null } },
    { operation: 'create', listId: 'list-one', changes: { title: 'X', completed: 'true' } },
    { operation: 'create', listId: 'list-one', changes: { title: 'X', arbitrary: 'field' } },
  ]) assert.throws(() => validateRequest(input));
  assert.throws(() => validateConfig({ ...config, tenant: '../consumers' }));
  assert.throws(() => validateConfig({ ...config, clientSecret: 'not-supported' }));
  assert.deepEqual(graphChanges({ description: '<b>Text</b>\nMore', dueDate: null }),
    { body: { contentType: 'html', content: '&lt;b&gt;Text&lt;/b&gt;<br>More' }, dueDateTime: null });
});
test('Admin setup is durable, revision checked, device-code based and never returns credentials', async () => {
  const f = fixture({ empty: true });
  assert.equal((await f.settings('get', {})).configured, false);
  const saved = await f.settings('update', { expectedRevision: 'unconfigured', values: config });
  assert.equal(f.controls.saves, 1);
  await assert.rejects(f.settings('update', { expectedRevision: 'unconfigured', values: config }), /todo-settings-conflict/);
  const signIn = await f.settings('connect', { expectedRevision: saved.revision });
  assert.equal(signIn.userCode, 'ABCD-EFGH');
  assert.doesNotMatch(JSON.stringify(signIn), /fixture-device-code|accessToken|refreshToken/);
  assert.equal((await f.settings('poll', { expectedRevision: saved.revision })).pending, true);
  assert.equal(f.calls.length, 1, 'poll interval is enforced natively');
  f.advance(5000);
  f.controls.nextOAuth = json({ error: 'authorization_pending' }, 400);
  assert.equal((await f.settings('poll', { expectedRevision: saved.revision })).pending, true);
  f.advance(5000);
  f.controls.nextOAuth = json({ error: 'slow_down' }, 400);
  assert.equal((await f.settings('poll', { expectedRevision: saved.revision })).interval, 10000);
  f.advance(10000);
  f.controls.nextOAuth = null;
  const connected = await f.settings('poll', { expectedRevision: saved.revision });
  assert.equal(connected.connected, true);
  assert.equal(f.state().refreshToken, 'fixture-new-refresh');
  assert.doesNotMatch(JSON.stringify(projectSettings(connected, 'poll')), /fixture-new|Token/);
  const disconnected = await f.settings('update', { expectedRevision: connected.revision, values: config, disconnect: true });
  assert.equal(disconnected.connected, false);
  assert.equal(f.state().refreshToken, undefined);
  await assert.rejects(f.execute({ operation: 'snapshot' }), /not-connected/);
  const broken = fixture({ empty: true, ignoreSave: true });
  await assert.rejects(broken.settings('update', { expectedRevision: 'unconfigured', values: config }), /readback-failed/);
});
test('Microsoft registration failures identify tenant, app and public-client corrections without returning provider text', async () => {
  for (const [errorCode, expected] of [[50059, 'microsoft-todo-tenant-required'],
    [90002, 'microsoft-todo-tenant-not-found'], [700016, 'microsoft-todo-application-not-found'],
    [7000218, 'microsoft-todo-public-client-required']]) {
    const f = fixture();
    f.controls.nextDeviceOAuth = json({ error: 'invalid_request', error_codes: [errorCode],
      error_description: 'private-provider-details-tripwire' }, 400);
    await assert.rejects(f.settings('connect', { expectedRevision: 'fixture-revision' }), error => {
      assert.equal(error.code, expected);
      assert.doesNotMatch(error.message, /private-provider-details/);
      return true;
    });
    assert.equal(f.calls.length, 1);
    assert.equal(f.controls.saves, 0, 'Registration failure must not discard an existing connection');
  }
});
test('snapshots preserve duplicate titles, provider order, subtasks, dates and inert text', async () => {
  const f = fixture();
  const result = await f.execute({ operation: 'snapshot' });
  assert.equal(result.tasks.length, 2);
  assert.equal(result.tasks[0].title, result.tasks[1].title);
  assert.notEqual(result.tasks[0].id, result.tasks[1].id);
  assert.equal(result.tasks[0].checklist[0].completed, false);
  assert.doesNotMatch(JSON.stringify(projectTodoReceipt(result, { operation: 'snapshot' })), /fixture-access|Authorization/);
  const bad = structuredClone(result); bad.tasks[0].title = 'tampered without changing revision';
  assert.throws(() => projectTodoReceipt(bad, { operation: 'snapshot' }));
  f.controls.badPage = 'https://outside.invalid/steal';
  await assert.rejects(f.execute({ operation: 'lists' }), /invalid-graph-pagination/);
  assert.equal(f.calls.some(call => call.url.includes('outside.invalid')), false);
});
test('omitted or partial expanded checklists are read explicitly, never treated as empty', async () => {
  for (const shape of [true, 'partial']) {
    const f = fixture();
    const expected = projectTask(f.tasks.get('task-one'));
    f.controls.omitChecklist = shape;
    const result = await f.execute({ operation: 'snapshot' });
    assert.deepEqual(result.tasks[0], expected);
    assert.equal(f.calls.filter(call => new URL(call.url).pathname.endsWith('/checklistItems')).length, 2);
    assert.equal(f.calls.some(call => call.url.includes('outside.invalid')), false);
    await f.execute({ operation: 'update', listId: 'list-one', taskId: expected.id,
      expectedRevision: expected.revision, changes: { title: 'Updated with complete checklist' } });
    assert.equal(f.tasks.get(expected.id).title, 'Updated with complete checklist');
    delete f.tasks.get(expected.id).checklistItems[0].isChecked;
    await assert.rejects(f.execute({ operation: 'snapshot' }), /invalid-graph-checklist/);
  }
});
test('pagination accepts equivalent encoded IDs but not a different collection or path structure', async () => {
  const f = fixture();
  f.controls.listId = 'list-one=';
  f.controls.pageTasks = true;
  const result = await f.execute({ operation: 'snapshot' });
  assert.equal(result.tasks.length, 2);
  assert(f.calls.some(call => call.url.includes('/list-one%3D/tasks')));
  assert(f.calls.some(call => call.url.includes('/list-one=/tasks')));
  for (const badPage of ['https://graph.microsoft.com/v1.0/me/todo/lists/other/tasks',
    'https://graph.microsoft.com/v1.0/me/todo%2Flists', 'https://graph.microsoft.com/v1.0/me/todo/%ZZ']) {
    const bad = fixture();
    bad.controls.badPage = badPage;
    await assert.rejects(bad.execute({ operation: 'lists' }), /invalid-graph-pagination/);
    assert.equal(bad.calls.some(call => call.url === badPage), false);
  }
});
test('existing task and checklist mutations use exact IDs, reread revisions and verify changed state', async () => {
  const f = fixture();
  let task = projectTask(f.tasks.get('task-two'));
  const request = (operation, changes, checklistId) => ({ operation, listId: 'list-one', taskId: task.id,
    expectedRevision: task.revision, ...(changes ? { changes } : {}), ...(checklistId ? { checklistId } : {}) });
  const result = await f.execute(request('update', { title: 'Changed', important: true, completed: true, dueDate: '2026-11-12' }));
  assert.equal(result.accepted, true);
  assert.equal(f.tasks.get('task-one').status, 'notStarted');
  assert.equal(f.tasks.get('task-two').status, 'completed');
  await assert.rejects(f.execute(request('update', { title: 'Stale' })), /todo-conflict/);
  task = projectTask(f.tasks.get('task-two'));
  await f.execute(request('checklist-update', { title: 'Renamed in place', completed: true }, 'step-one'));
  assert.equal(f.tasks.get('task-two').checklistItems[0].id, 'step-one');
  assert.equal(f.tasks.get('task-two').checklistItems[0].displayName, 'Renamed in place');
  task = projectTask(f.tasks.get('task-two'));
  await f.execute(request('checklist-create', { title: 'New step', completed: false }));
  task = projectTask(f.tasks.get('task-two'));
  await f.execute(request('checklist-delete', null, 'step-new'));
  assert.equal(f.tasks.get('task-two').checklistItems.length, 1);
  task = projectTask(f.tasks.get('task-two'));
  await f.execute(request('update', { description: 'Updated notes', dueDate: null, completed: false }));
  assert.equal(f.tasks.get('task-two').dueDateTime, null);
  task = projectTask(f.tasks.get('task-two'));
  await f.execute(request('delete'));
  assert.equal(f.tasks.has('task-two'), false);
  assert.equal(f.tasks.has('task-one'), true);
});
test('ignored writes, failed readback and failed creates cannot claim success or automatically retry', async () => {
  const f = fixture();
  f.controls.ignoreWrite = true;
  const task = projectTask(f.tasks.get('task-one'));
  await assert.rejects(f.execute({ operation: 'update', listId: 'list-one', taskId: task.id,
    expectedRevision: task.revision, changes: { important: true } }), /write-sent-refresh-required/);
  assert.equal(f.calls.filter(call => call.init.method === 'PATCH').length, 1);
  f.controls.ignoreWrite = false;
  f.controls.failReadback = true;
  await assert.rejects(f.execute({ operation: 'create', listId: 'list-one', changes: { title: 'Sent once' } }),
    /write-sent-refresh-required/);
  assert.equal(f.calls.filter(call => call.init.method === 'POST').length, 1);
  assert.equal(f.tasks.get('task-new').title, 'Sent once');
  const denied = fixture();
  await assert.rejects(denied.client.execute({ operation: 'lists' }, undefined, () => { throw new Error('revoked'); }), /revoked/);
  assert.equal(denied.calls.length, 0);
});
test('native mutations require write-ahead ledger claims and reconcile only verified provider outcomes', async () => {
  const events = [], rows = new Map();
  let client, f, failAfterWrite = false;
  const effects = {
    async begin(input) {
      events.push('begin');
      const row = { action_id: input.actionId, idempotency_key: input.idempotencyKey,
        task_id: input.taskId, tool: input.tool, state: 'intended' };
      rows.set(input.idempotencyKey, row);
      return row;
    },
    async attempting(idempotencyKey) {
      events.push('attempting');
      const row = rows.get(idempotencyKey);
      row.state = 'attempting';
      return row;
    },
    async reconcile(idempotencyKey) {
      events.push('reconcile');
      const row = rows.get(idempotencyKey);
      const evidence = client.effectEvidence({ actionId: idempotencyKey, idempotencyKey });
      if (evidence) {
        row.state = evidence.state;
        row.external_ref = evidence.externalRef;
      }
      return row;
    },
  };
  f = fixture({ effects, requireEffects: true,
    onProviderCall: ({ method }) => {
      events.push('provider:' + method);
      if (failAfterWrite && method === 'PATCH') f.controls.failReadback = true;
    } });
  client = f.client;
  const snapshot = await f.execute({ operation: 'snapshot', listId: 'list-one' });
  const first = snapshot.tasks.find(task => task.id === 'task-one');
  const firstId = '00000000-0000-4000-8000-000000000221';
  await f.execute({ operation: 'update', listId: 'list-one', taskId: first.id,
    expectedRevision: first.revision, changes: { important: true }, requestId: firstId });
  const writeIndex = events.indexOf('provider:PATCH');
  const readbackIndex = events.lastIndexOf('provider:GET');
  const reconcileIndex = events.indexOf('reconcile');
  assert.equal(events.indexOf('attempting') < writeIndex, true, 'Ledger attempt precedes Graph mutation');
  assert.equal(writeIndex < readbackIndex && readbackIndex < reconcileIndex, true,
    'Only readback-verified changes may be reconciled as succeeded');
  assert.equal(rows.get(firstId).state, 'succeeded');
  assert.equal(rows.get(firstId).external_ref, 'task-one');

  const second = projectTask(f.tasks.get('task-two'));
  const rejectedId = '00000000-0000-4000-8000-000000000222';
  f.controls.writeStatus = 412;
  await assert.rejects(f.execute({ operation: 'update', listId: 'list-one', taskId: second.id,
    expectedRevision: second.revision, changes: { important: true }, requestId: rejectedId }), { code: 'todo-conflict' });
  assert.equal(rows.get(rejectedId).state, 'failed', 'Definitive provider rejection settles failed');

  f.controls.writeStatus = 0;
  failAfterWrite = true;
  const uncertainId = '00000000-0000-4000-8000-000000000223';
  await assert.rejects(f.execute({ operation: 'update', listId: 'list-one', taskId: second.id,
    expectedRevision: second.revision, changes: { important: true }, requestId: uncertainId }),
  { code: 'todo-write-sent-refresh-required' });
  assert.equal(rows.get(uncertainId).state, 'attempting', 'Uncertain provider outcomes remain locked');

  const unconfigured = fixture({ requireEffects: true });
  const unconfiguredTask = projectTask(unconfigured.tasks.get('task-one'));
  await assert.rejects(unconfigured.execute({ operation: 'update', listId: 'list-one', taskId: unconfiguredTask.id,
    expectedRevision: unconfiguredTask.revision, changes: { important: true } }), { code: 'effects-bridge-unconfigured' });
  assert.equal(unconfigured.calls.some(call => call.init.method === 'PATCH'), false,
    'Missing ledger configuration fails before provider I/O');
});
test('expired access refreshes once and persists rotated refresh tokens without leaking them', async () => {
  const f = fixture();
  f.advance(3600000);
  await f.execute({ operation: 'lists' });
  assert.equal(f.calls.filter(call => call.url.includes('/token')).length, 1);
  assert.equal(f.state().refreshToken, 'fixture-new-refresh');
  await f.execute({ operation: 'lists' });
  assert.equal(f.calls.filter(call => call.url.includes('/token')).length, 1);
});
test('native plugin binds AI and gateway operations to current authority; secrets are never tools', async () => {
  const folder = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-todo');
  const source = read('integrations/openclaw/snfx-todo/index.mjs')
    .replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';", 'const definePluginEntry = value => value;')
    .replace("import { readSecretFileSync, writePrivateSecretFileAtomic } from 'openclaw/plugin-sdk/secret-file-runtime';",
      "const readSecretFileSync = () => { throw Error('secret tripwire'); }; const writePrivateSecretFileAtomic = () => { throw Error('write tripwire'); };")
    .replace("'./client.cjs'", JSON.stringify(pathToFileURL(path.join(folder, 'client.cjs')).href))
    .replace("'./effects.cjs'", JSON.stringify(pathToFileURL(path.join(folder, 'effects.cjs')).href));
  const plugin = (await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))).default;
  const tools = [], methods = new Map();
  plugin.register({ registerTool: descriptor => tools.push(descriptor),
    registerGatewayMethod: (name, callback) => methods.set(name, callback), logger: { warn() {} } });
  assert.equal(methods.has('snfx.todo.effectEvidence'), true);
  assert.equal(tools.length, 1);
  const tool = tools[0].create({});
  assert.equal(tool.name, 'microsoft_todo');
  assert.equal(tool.catalogMode, 'direct-only', 'The small source schema must be visible before an agent chooses its operation');
  const validate = new (require('ajv'))({ strict: false }).compile(tool.parameters);
  assert.equal(validate({ operation: 'lists' }), true);
  assert.equal(validate({ operation: 'snapshot', listId: 'list-one' }), true);
  for (const params of [{ help: true }, { operation: 'list' }, { operation: 'snapshot', token: 'injected' }]) {
    assert.equal(validate(params), false, 'Reject the observed guessed calls and injected secrets before source execution');
  }
  assert(Buffer.byteLength(JSON.stringify(tool.parameters)) < 2000, 'Do not expose a large task schema directly');
  await assert.rejects(tools[0].create({}).execute('x', { operation: 'lists' }), /Current native To Do invocation/);
  for (const [name, callback] of methods) {
    let response;
    await callback({ params: {}, client: { connect: { role: 'operator', scopes: ['operator.read'] } },
      hasCurrentClientAuthority: () => true, respond: (...args) => { response = args; } });
    assert.equal(response[0], false, name);
    assert.doesNotMatch(JSON.stringify(response), /secret tripwire/);
  }
});
test('HTTP bridge requires authentication, rejects injected configuration and projects only valid native receipts', async () => {
  const f = fixture();
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.session = req.headers['x-fixture-auth'] ? { authenticated: true } : {}; next(); });
  let calls = 0, stopped = 0;
  app.use('/todo', requireAuth, createMicrosoftTodoRouter({
    connect: async () => ({ methods: ['snfx.todo.execute'], stop() { stopped++; },
      async request(_name, input) { calls++; return f.execute(input); } }), onError() {},
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const request = (body, auth = true) => fetch('http://127.0.0.1:' + server.address().port + '/todo', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { 'X-Fixture-Auth': '1' } : {}) },
      body: JSON.stringify(body),
    });
    assert.equal((await request({ operation: 'lists' }, false)).status, 401);
    assert.equal((await request({ operation: 'lists', token: 'injection' })).status, 400);
    const response = await request({ operation: 'snapshot' });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal((await response.json()).tasks.length, 2);
    assert.equal(calls, 1); assert.equal(stopped, 1);
    assert.match(read('server.js'), /admin \? '\/api\/admin\/frost\/todo' : '\/api\/frost\/todo', requireAuth, verifyCsrfUnsafe/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('Admin bridge exposes actionable registration guidance instead of a generic provider error', async () => {
  const f = fixture();
  f.controls.nextDeviceOAuth = json({ error: 'invalid_request', error_codes: [50059],
    error_description: 'private-provider-details-tripwire' }, 400);
  const app = express(); app.use(express.json());
  app.use('/setup', createMicrosoftTodoRouter({
    admin: true, connect: async () => ({ methods: ['snfx.todo.connect'], stop() {},
      request: (_name, input) => f.settings('connect', input) }), onError() {},
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/setup/connect', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: 'fixture-revision' }),
    });
    assert.equal(response.status, 400);
    const result = await response.json();
    assert.match(result.message, /Directory \(tenant\) ID.*Overview/);
    assert.doesNotMatch(JSON.stringify(result), /private-provider-details|fixture-access|fixture-refresh/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('real task widget sorts, expands, edits, saves via OpenClaw and clears private account state', async () => {
  const dom = fixtureDom();
  const { createMicrosoftTodoWidget, sortTodoTasks } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget', 'sortTodoTasks']);
  const f = fixture();
  const calls = [];
  const widget = createMicrosoftTodoWidget({ document: dom.document, fetch: async (_url, init) => {
    const input = JSON.parse(init.body); calls.push(input);
    try { return json(await f.execute(input)); } catch (error) { return json({ message: error.message }, 409); }
  } });
  dom.document.body.appendChild(widget.element);
  assert.equal(widget.element.getAttribute('aria-label'), 'To Do');
  assert.equal(widget.element.querySelector('h2').textContent, 'To Do');
  widget.start(); await settle();
  assert.equal(widget.element.querySelectorAll('.frost-todo-row').length, 2);
  assert.equal(widget.element.querySelectorAll('script').length, 0);
  assert.equal(sortTodoTasks([{ title: 'Z', important: false }, { title: 'A', important: true }], 'important')[0].title, 'A');
  dom.button(widget.element, 'Show subtasks').fire('click');
  assert.equal(widget.element.querySelectorAll('.frost-todo-step').length, 1);
  dom.button(widget.element, 'Edit task').fire('click');
  dom.button(widget.element, 'Task title').value = 'Unsaved parent';
  dom.button(widget.element, 'Complete subtask').fire('click'); await settle();
  assert.equal(dom.button(widget.element, 'Task title').value, 'Unsaved parent');
  dom.button(widget.element, 'Save task').fire('click');
  assert.match(widget.prepareTaskDraft({ title: 'Cannot replace an active write' }).error, /in progress/);
  await settle();
  assert.equal(f.tasks.get('task-one').title, 'Unsaved parent');
  assert.equal(calls.filter(input => input.operation === 'update').length, 1);
  widget.clear();
  assert.equal(widget.element.querySelectorAll('.frost-todo-row').length, 0);
  assert.doesNotMatch(widget.element.textContent, /Unsaved parent|Notes/);
  assert.equal(dom.timers.size, 0);
});
test('task editor requires an AM/PM period and stores the selected site-zone due instant', async () => {
  const time = require('../public/utils/siteTime');
  time.configure({ siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: '12' });
  const dom = fixtureDom();
  const { createMicrosoftTodoWidget } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget']);
  const f = fixture();
  const calls = [];
  const widget = createMicrosoftTodoWidget({ document: dom.document, fetch: async (_url, init) => {
    const input = JSON.parse(init.body); calls.push(input);
    return json(await f.execute(input));
  } });
  try {
    dom.document.body.appendChild(widget.element);
    widget.start(); await settle();
    dom.button(widget.element, 'Edit task').fire('click');
    const date = dom.button(widget.element, 'Due date');
    const clock = dom.button(widget.element, 'Due time (Europe/Amsterdam)');
    assert.equal(clock.type, 'text');
    date.value = '2026-10-01'; date.fire('input');
    const include = dom.button(widget.element, 'Include time');
    include.checked = true; include.fire('change');
    clock.value = '13:30'; clock.fire('input');
    dom.button(widget.element, 'Save task').fire('click'); await settle();
    assert.equal(calls.filter(input => input.operation === 'update').length, 0);
    assert.match(widget.element.textContent, /AM or PM/);
    clock.value = '1:30 PM'; clock.fire('input');
    dom.button(widget.element, 'Save task').fire('click'); await settle();
    assert.equal(calls.find(input => input.operation === 'update').changes.dueInstant, '2026-10-01T11:30:00.000Z');
    assert.deepEqual(f.tasks.get('task-one').dueDateTime,
      { dateTime: '2026-10-01T11:30:00.000', timeZone: 'UTC' });
  } finally {
    widget.clear();
    time.configure({});
  }
});
test('list picker switches by ID, preserves selection and drafts, and clears account options', async () => {
  const dom = fixtureDom();
  const { createMicrosoftTodoWidget } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget']);
  const lists = [{ id: 'list-one', title: 'Personal' }, { id: 'list-two', title: '<script>Work</script>' }];
  const calls = [];
  let unavailable = false;
  const widget = createMicrosoftTodoWidget({ document: dom.document, fetch: async (_url, init) => {
    const request = JSON.parse(init.body);
    assert.equal(request.operation, 'snapshot');
    calls.push(request);
    if (unavailable && request.listId === 'list-one') return json({ message: 'List unavailable' }, 503);
    const listId = request.listId || 'list-one';
    return json({ source: 'microsoft-todo', operation: 'snapshot', checkedAt: new Date().toISOString(),
      listId, lists, tasks: [projectTask({ ...rawTask(), title: 'Task in ' + listId })] });
  } });
  dom.document.body.appendChild(widget.element);
  widget.start(); await settle();
  const picker = dom.button(widget.element, 'Microsoft To Do list');
  const navigation = widget.element.querySelector('.frost-todo-lists');
  assert.equal(picker.tagName, 'select');
  assert.deepEqual(picker.children.map(option => option.value), ['list-one', 'list-two']);
  assert.equal(navigation.querySelectorAll('button').length, 0);
  assert.equal(picker.value, 'list-one');
  picker.value = 'list-two'; picker.fire('change'); await settle();
  assert.equal(calls.at(-1).listId, 'list-two');
  assert.equal(picker.value, 'list-two');
  assert.equal(widget.element.querySelectorAll('script').length, 0);
  assert.equal(widget.element.querySelector('.frost-todo-task-copy').title, 'Task in list-two');
  dom.button(widget.element, 'Refresh tasks').fire('click'); await settle();
  assert.equal(picker.value, 'list-two');
  dom.button(widget.element, 'Edit task').fire('click');
  dom.button(widget.element, 'Task title').value = 'Unsaved parent';
  const before = calls.length;
  picker.value = 'list-one'; picker.fire('change'); await settle();
  assert.equal(widget.element.querySelector('.frost-todo-confirm').open, true);
  widget.element.querySelector('.frost-todo-confirm').querySelectorAll('button')[0].fire('click');
  assert.equal(picker.value, 'list-two');
  assert.equal(calls.length, before);
  assert.equal(dom.button(widget.element, 'Task title').value, 'Unsaved parent');
  dom.button(widget.element, 'Cancel task edits').fire('click');
  unavailable = true;
  picker.value = 'list-one'; picker.fire('change'); await settle();
  assert.equal(picker.disabled, false);
  picker.value = 'list-two'; picker.fire('change'); await settle();
  assert.equal(picker.value, 'list-two');
  assert.match(widget.element.querySelector('.frost-todo-task-title').textContent, /list-two/);
  widget.clear();
  assert.equal(picker.children.length, 0);
  assert.equal(picker.value, '');
  assert.equal(picker.disabled, true);
  assert.equal(navigation.hidden, true);
  assert.doesNotMatch(widget.element.textContent, /Personal|<script>Work/);
});
test('switching tasks or lists prompts only for actual unsaved parent edits', async () => {
  const dom = fixtureDom();
  const { createMicrosoftTodoWidget } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget']);
  const lists = [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }];
  const widget = createMicrosoftTodoWidget({ document: dom.document, fetch: async (_url, init) => {
    if (init.method === 'GET') return json({ accounts: [] });
    const request = JSON.parse(init.body);
    return json({ source: 'microsoft-todo', operation: 'snapshot', checkedAt: new Date().toISOString(),
      listId: request.listId || 'one', lists, tasks: [projectTask(rawTask())] });
  } });
  try {
    dom.document.body.appendChild(widget.element);
    widget.start(); await settle();
    dom.button(widget.element, 'Edit task').fire('click');
    dom.button(widget.element, 'Edit task').fire('click');
    const confirmation = widget.element.querySelector('.frost-todo-confirm');
    assert.equal(!!confirmation.open, false);
    const title = dom.button(widget.element, 'Task title');
    const original = title.value;
    title.value = 'Changed';
    const picker = dom.button(widget.element, 'Microsoft To Do list');
    picker.value = 'two'; picker.fire('change'); await settle();
    assert.equal(confirmation.open, true);
    confirmation.querySelectorAll('button')[0].fire('click');
    assert.equal(picker.value, 'one');
    picker.value = 'two'; picker.fire('change'); await settle();
    confirmation.querySelectorAll('button')[1].fire('click'); await settle();
    assert.equal(picker.value, 'two');
    dom.button(widget.element, 'Edit task').fire('click');
    const restoredTitle = dom.button(widget.element, 'Task title');
    restoredTitle.value = 'Changed again';
    restoredTitle.value = original;
    picker.value = 'one'; picker.fire('change'); await settle();
    assert.equal(confirmation.open, false);
    assert.equal(picker.value, 'one');
  } finally { widget.clear(); }
});
test('page task view restores the last list and sort for its account', async () => {
  const dom = fixtureDom(), values = new Map(), calls = [];
  const storage = { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) };
  const { createMicrosoftTodoWidget } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget']);
  const lists = [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }];
  const fetch = async (_url, init) => {
    if (init.method === 'GET') return json({ accounts: [] });
    const request = JSON.parse(init.body); calls.push(request);
    return json({ source: 'microsoft-todo', operation: 'snapshot', checkedAt: new Date().toISOString(),
      accountId: sharedAccountId, listId: request.listId || 'one', lists, tasks: [] });
  };
  const first = createMicrosoftTodoWidget({ document: dom.document, surface: 'page', accountId: sharedAccountId, storage, fetch });
  dom.document.body.appendChild(first.element); first.start(); await settle();
  const picker = dom.button(first.element, 'Microsoft To Do list');
  picker.value = 'two'; picker.fire('change'); await settle();
  const sort = dom.button(first.element, 'Sort tasks');
  sort.value = 'title'; sort.fire('change');
  first.clear(); calls.length = 0;
  const second = createMicrosoftTodoWidget({ document: dom.document, surface: 'page', accountId: sharedAccountId, storage, fetch });
  dom.document.body.appendChild(second.element); second.start(); await settle();
  assert.equal(calls[0].listId, 'two');
  assert.equal(dom.button(second.element, 'Sort tasks').value, 'title');
  second.clear();
});
test('page and widget share list navigation, task overlays, guarded writes and retained failed drafts', async () => {
  for (const surface of ['page', 'widget']) {
    const dom = fixtureDom();
    const task = projectTask(rawTask());
    const { createMicrosoftTodoWidget } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget']);
    const calls = [];
    const widget = createMicrosoftTodoWidget({ document: dom.document, surface,
      ...(surface === 'page' ? { accountId: sharedAccountId } : {}), fetch: async (_url, init) => {
      const request = JSON.parse(init.body);
      calls.push(request);
      if (request.operation !== 'snapshot') return json({ message: 'Task changed elsewhere; draft retained.' }, 409);
      const listId = request.listId || 'list-one';
      return json({ source: 'microsoft-todo', operation: 'snapshot', checkedAt: new Date().toISOString(),
        listId, lists: [{ id: 'list-one', title: 'Personal' }, { id: 'list-two', title: 'Errands' }],
        tasks: [task] });
    } });
    dom.document.body.append(widget.element);
    widget.start(); await settle();
    try {
      assert.equal(widget.element.dataset.surface, surface);
      widget.element.querySelector('.frost-todo-menu').fire('click');
      assert.equal(widget.element.classList.contains('is-navigation-open'), true);
      const links = widget.element.querySelectorAll('.frost-todo-list-link');
      links[1].fire('click'); await settle();
      assert.equal(calls.at(-1).listId, 'list-two');
      assert.equal(widget.element.classList.contains('is-navigation-open'), false);
      widget.element.querySelector('.frost-todo-task-copy').fire('click');
      assert.equal(widget.element.classList.contains('is-detail-open'), true);
      dom.button(widget.element, 'Task title').value = 'Keep this failed draft';
      dom.button(widget.element, 'Save task').fire('click'); await settle();
      assert.equal(calls.at(-1).expectedRevision, task.revision);
      assert.equal(calls.at(-1).listId, 'list-two');
      assert.equal(dom.button(widget.element, 'Task title').value, 'Keep this failed draft');
      assert.equal(dom.button(widget.element, 'Save task').disabled, true);
      assert.equal(dom.button(widget.element, 'Close task editor').disabled, false);
      assert.match(widget.element.textContent, /draft retained/);
      dom.button(widget.element, 'Close task editor').fire('click');
      assert.equal(widget.element.classList.contains('is-detail-open'), false);
      assert.equal(widget.element.querySelector('.frost-todo-editor').hidden, true);
    } finally { widget.clear(); }
    assert.equal(dom.timers.size, 0);
    assert.equal(widget.element.querySelectorAll('.frost-todo-list-link').length, 0);
  }
});
const sharedAccountId = '00000000-0000-0000-0000-000000000022';
function sharedAccounts(overrides = {}) {
  const uses = [];
  let enabled = true;
  const account = { id: sharedAccountId, provider: 'microsoft', accountType: 'personal',
    capabilities: ['todo'], accessToken: 'fixture-hub-access', ...overrides };
  return { uses, account, disable() { enabled = false; },
    async withAccount(id, capability, callback) {
      uses.push({ id, capability });
      assert.equal(id, sharedAccountId);
      assert.equal(capability, 'todo');
      if (!enabled) throw new Error('communication-account-disabled-private-detail');
      return callback(account);
    } };
}
test('wake task counts page through large lists using only IDs and status, without snapshot bodies or checklists', async () => {
  const calls = [];
  const service = createCommunicationTodoService({ accounts: sharedAccounts(), fetchImpl: async (target, init) => {
    const url = new URL(target);
    calls.push(url.href);
    assert.equal(init.method, 'GET');
    assert.equal(init.headers.Authorization, 'Bearer fixture-hub-access');
    if (url.pathname.endsWith('/lists')) return json({ value: ['one', 'two'].map(key =>
      ({ id: key, displayName: key, isOwner: true })) });
    assert.equal(url.searchParams.get('$select'), 'id,status');
    assert.equal(url.searchParams.has('$expand'), false);
    const page = Number(url.searchParams.get('page') || 0);
    const first = url.pathname.endsWith('/one/tasks');
    const value = Array.from({ length: first ? 100 : 2 }, (_, index) => ({
      id: `task-${page}-${index}`, status: index % 2 ? 'notStarted' : 'completed',
    }));
    const next = new URL(url); next.searchParams.set('page', String(page + 1));
    return json({ value, ...(first && page < 10 ? { '@odata.nextLink': next.href } : {}) });
  } });
  const result = await service.countIncomplete(sharedAccountId, new AbortController().signal);
  assert.equal(result.complete, true);
  assert.equal(result.count, 551);
  assert.equal(result.listCount, 2);
  assert.equal(calls.length, 13);
});
test('wake task counts reject incomplete or foreign pages, duplicates, unknown statuses and revoked accounts', async () => {
  for (const problem of ['foreign', 'repeat', 'duplicate', 'status', 'revoked', 'limit']) {
    const accounts = sharedAccounts();
    let page = 0;
    const service = createCommunicationTodoService({ accounts, fetchImpl: async target => {
      const url = new URL(target);
      if (url.pathname.endsWith('/lists')) return json({ value: [{ id: 'one', displayName: 'one', isOwner: true }] });
      page++;
      const task = { id: problem === 'duplicate' ? 'same' : `task-${page}`,
        status: problem === 'status' ? 'unknown' : 'notStarted' };
      if (problem === 'revoked') accounts.disable();
      const next = new URL(url); next.searchParams.set('page', String(page));
      return json({ value: [task], '@odata.nextLink': problem === 'foreign' ? 'https://other.invalid/tasks'
        : problem === 'repeat' ? url.href : next.href });
    } });
    await assert.rejects(service.countIncomplete(sharedAccountId), /invalid-graph|account-disabled/);
    assert.ok(page <= 100);
  }
});
test('direct To Do uses shared personal accounts and the same guarded Graph operations without a second token store', async () => {
  const f = fixture();
  const accounts = sharedAccounts();
  const service = createCommunicationTodoService({ accounts, fetchImpl: f.fetchImpl });
  const execute = operation => service.execute({ accountId: sharedAccountId, ...operation });
  const initial = await execute({ operation: 'snapshot' });
  assert.equal(initial.accountId, sharedAccountId);
  assert.equal(initial.tasks[0].revision, projectTask(f.tasks.get('task-one')).revision);
  const task = initial.tasks[0];
  await assert.rejects(execute({ operation: 'update', listId: initial.listId, taskId: task.id,
    expectedRevision: '0'.repeat(64), changes: { title: 'Wrong revision' } }), /todo-conflict/);
  assert.equal(f.calls.some(call => call.init.method !== 'GET'), false);
  const receipt = await execute({ operation: 'update', listId: initial.listId, taskId: task.id,
    expectedRevision: task.revision, changes: { title: 'Hub update', important: true } });
  assert.equal(receipt.accepted, true);
  assert.equal(f.tasks.get(task.id).title, 'Hub update');
  assert.equal(accounts.uses.length > f.calls.length, true, 'Each Graph request must revalidate the account');
  assert.equal(f.calls.every(call => call.init.headers.Authorization === 'Bearer fixture-hub-access'), true);
  assert.equal(f.calls.some(call => call.url.includes('login.microsoftonline.com')), false);
  assert.equal(f.controls.saves, 0);
  assert.doesNotMatch(JSON.stringify(receipt), /Token|fixture-hub|Authorization/);
  await assert.rejects(service.execute({ accountId: sharedAccountId, operation: 'snapshot', accessToken: 'injection' }), /invalid-todo-request/);
  for (const overrides of [{ provider: 'apple' }, { provider: 'google' }, { accountType: 'organization' }]) {
    const unavailable = createCommunicationTodoService({ accounts: sharedAccounts(overrides), fetchImpl: f.fetchImpl });
    await assert.rejects(unavailable.execute({ accountId: sharedAccountId, operation: 'snapshot' }), /todo-provider-unavailable/);
  }
});
test('shared To Do stops disconnected accounts and never confirms ignored writes or retries a create', async () => {
  const f = fixture();
  const accounts = sharedAccounts();
  const service = createCommunicationTodoService({ accounts, fetchImpl: f.fetchImpl });
  f.controls.ignoreWrite = true;
  await assert.rejects(service.execute({ accountId: sharedAccountId, operation: 'create',
    listId: 'list-one', changes: { title: 'Must not appear saved' } }), /todo-write-sent-refresh-required/);
  assert.equal(f.calls.filter(call => call.init.method === 'POST').length, 1);
  accounts.disable();
  const before = f.calls.length;
  await assert.rejects(service.execute({ accountId: sharedAccountId, operation: 'snapshot' }), /disabled/);
  assert.equal(f.calls.length, before);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(service.execute({ accountId: sharedAccountId, operation: 'snapshot' }, controller.signal), /abort/i);
});
test('shared To Do writes persist an action before dispatch and hold unknown list mutations', async () => {
  const { PGlite } = require('@electric-sql/pglite');
  const { randomUUID } = require('node:crypto');
  const { createFrostEffectsStore } = require('../lib/frostEffects');
  const db = new PGlite();
  try {
    await db.exec(read('migrate/015_frost_effects.sql'));
    await db.exec(read('migrate/021_frost_effect_audit.sql'));
    const effects = createFrostEffectsStore(() => ({ query: (...args) => db.query(...args) }));
    const f = fixture();
    let activeActionId;
    const service = createCommunicationTodoService({
      accounts: sharedAccounts(), fetchImpl: async (target, init) => {
        if (init.method !== 'GET') {
          assert.equal((await db.query('SELECT state FROM frost_effects WHERE action_id = $1', [activeActionId])).rows[0].state,
            'attempting', 'The effect must be persisted before provider dispatch');
        }
        return f.fetchImpl(target, init);
      }, effects,
    });
    const completed = { accountId: sharedAccountId, operation: 'create', listId: 'list-one',
      requestId: randomUUID(), changes: { title: 'Ledger task' } };
    activeActionId = completed.requestId;
    assert.equal((await service.execute(completed)).accepted, true);
    assert.equal((await db.query('SELECT state, tool FROM frost_effects WHERE action_id = $1', [completed.requestId]))
      .rows[0].state, 'succeeded');
    assert.equal((await db.query('SELECT tool FROM frost_effects WHERE action_id = $1', [completed.requestId]))
      .rows[0].tool, 'todo.mutate');

    f.controls.ignoreWrite = true;
    const uncertain = { ...completed, requestId: randomUUID(), changes: { title: 'Unknown task' } };
    activeActionId = uncertain.requestId;
    await assert.rejects(service.execute(uncertain), /todo-write-sent-refresh-required/);
    assert.equal((await db.query('SELECT state FROM frost_effects WHERE action_id = $1', [uncertain.requestId]))
      .rows[0].state, 'unknown');
    const posts = f.calls.filter(call => call.init.method === 'POST').length;
    await assert.rejects(service.execute({ ...uncertain, requestId: randomUUID() }), { code: 'frost-effect-unresolved' });
    assert.equal(f.calls.filter(call => call.init.method === 'POST').length, posts);
    await assert.rejects(service.execute({ ...completed, requestId: undefined }), { code: 'todo-action-required' });
  } finally { await db.close(); }
});
test('shared To Do serializes revisions and revalidates account availability immediately before provider writes', async () => {
  const f = fixture();
  const accounts = sharedAccounts();
  const input = { accountId: sharedAccountId, operation: 'update', listId: 'list-one', taskId: 'task-one',
    expectedRevision: projectTask(f.tasks.get('task-one')).revision, changes: { title: 'First writer' } };
  const service = createCommunicationTodoService({ accounts, fetchImpl: f.fetchImpl });
  const results = await Promise.allSettled([service.execute(input),
    service.execute({ ...input, changes: { title: 'Second writer' } })]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].status, 'rejected');
  assert.match(results[1].reason.message, /todo-conflict/);
  assert.equal(f.calls.filter(call => call.init.method === 'PATCH').length, 1);
  const revoked = fixture();
  const changing = sharedAccounts();
  const stopped = createCommunicationTodoService({ accounts: changing, fetchImpl: async (url, init) => {
    const response = await revoked.fetchImpl(url, init);
    if (init.method === 'GET' && url.includes('/task-one?')) changing.disable();
    return response;
  } });
  await assert.rejects(stopped.execute({ ...input, expectedRevision: projectTask(revoked.tasks.get('task-one')).revision }),
    error => /account-disabled/.test(error.message) && !/write-sent/.test(error.message));
  assert.equal(revoked.calls.some(call => call.init.method !== 'GET'), false);
  revoked.controls.failWrite = true;
  const failed = createCommunicationTodoService({ accounts: sharedAccounts(), fetchImpl: revoked.fetchImpl });
  await assert.rejects(failed.execute({ accountId: sharedAccountId, operation: 'create',
    listId: 'list-one', changes: { title: 'Unconfirmed create' } }), /todo-write-sent-refresh-required/);
  assert.equal(revoked.calls.filter(call => call.init.method === 'POST').length, 1);
});
test('direct To Do router rejects credential injection and sanitizes disconnected account errors', async () => {
  const accounts = sharedAccounts();
  accounts.disable();
  const app = express(); app.use(express.json());
  app.use('/todo', createCommunicationTodoRouter({ service: createCommunicationTodoService({
    accounts, fetchImpl: () => { throw new Error('must-not-fetch'); },
  }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const request = body => fetch('http://127.0.0.1:' + server.address().port + '/todo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const invalid = await request({ accountId: sharedAccountId, operation: 'snapshot', accessToken: 'injection' });
    assert.equal(invalid.status, 400);
    assert.equal(accounts.uses.length, 0);
    const disconnected = await request({ accountId: sharedAccountId, operation: 'snapshot' });
    assert.equal(disconnected.status, 409);
    assert.match(disconnected.headers.get('cache-control'), /no-store/);
    const body = await disconnected.json();
    assert.equal(body.code, 'todo-account-unavailable');
    assert.doesNotMatch(JSON.stringify(body), /private-detail|Token|fixture-hub/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('shared To Do UI injects transport endpoint and account ID while preserving the legacy widget route', async () => {
  for (const [options, expected] of [[{}, '/api/frost/todo'],
    [{ surface: 'page', accountId: sharedAccountId }, '/api/communication/todo'],
    [{ endpoint: '/api/frost/shared-todo', accountId: sharedAccountId }, '/api/frost/shared-todo']]) {
    const dom = fixtureDom();
    const { createMicrosoftTodoWidget } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget']);
    const calls = [];
    const widget = createMicrosoftTodoWidget({ document: dom.document, ...options, fetch: async (url, init) => {
      calls.push({ url, input: JSON.parse(init.body) });
      return json({ source: 'microsoft-todo', operation: 'snapshot', checkedAt: new Date().toISOString(),
        lists: [], tasks: [], listId: '' });
    } });
    widget.start(); await settle();
    widget.clear();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, expected);
    assert.equal(calls[0].input.accountId, options.accountId);
  }
});
test('widget discovers only supported task accounts, explicitly switches transports, and persists config without replacing drafts', async () => {
  const dom = fixtureDom();
  const { createMicrosoftTodoWidget } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget']);
  const calls = [], configurations = [];
  const widget = createMicrosoftTodoWidget({ document: dom.document, onConfig: value => configurations.push(value),
    fetch: async (url, init) => {
      if (init.method === 'GET') {
        assert.equal(url, '/api/communication/accounts');
        return json({ accounts: [
          { id: sharedAccountId, provider: 'microsoft', label: '<b>Personal tasks</b>', capabilities: ['todo'] },
          { id: '00000000-0000-0000-0000-000000000033', provider: 'apple', label: 'No Apple tasks', capabilities: ['contacts'] },
          { id: '00000000-0000-0000-0000-000000000044', provider: 'google', label: 'No Google tasks', capabilities: ['mail'] },
        ] });
      }
      const input = JSON.parse(init.body);
      calls.push({ url, input });
      return json({ source: 'microsoft-todo', operation: 'snapshot', checkedAt: new Date().toISOString(),
        ...(input.accountId ? { accountId: input.accountId } : {}),
        lists: [{ id: 'list-one', title: 'Tasks' }], listId: 'list-one', tasks: [projectTask(rawTask())] });
    } });
  dom.document.body.append(widget.element);
  widget.start(); await settle();
  try {
    const picker = dom.button(widget.element, 'To Do account');
    assert.deepEqual(picker.children.map(option => option.value), ['', sharedAccountId]);
    assert.equal(picker.value, '');
    assert.equal(calls[0].url, '/api/frost/todo');
    assert.equal(configurations.length, 0, 'Discovery cannot silently replace the existing connection');
    dom.button(widget.element, 'Edit task').fire('click');
    dom.button(widget.element, 'Task title').value = 'Retain my draft';
    picker.value = sharedAccountId; picker.fire('change'); await settle();
    assert.equal(widget.element.querySelector('.frost-todo-confirm').open, true);
    widget.element.querySelector('.frost-todo-confirm').querySelectorAll('button')[0].fire('click');
    assert.equal(picker.value, '');
    assert.equal(dom.button(widget.element, 'Task title').value, 'Retain my draft');
    assert.equal(calls.length, 1);
    dom.button(widget.element, 'Cancel task edits').fire('click');
    picker.value = sharedAccountId; picker.fire('change'); await settle();
    assert.equal(calls.at(-1).url, '/api/frost/communication/todo');
    assert.deepEqual(calls.at(-1).input, { operation: 'snapshot', accountId: sharedAccountId });
    assert.deepEqual(configurations, [{ accountId: sharedAccountId }]);
    assert.deepEqual(widget.getConfig(), { accountId: sharedAccountId });
    assert.equal(widget.element.querySelectorAll('b').length, 0);
    picker.value = ''; picker.fire('change'); await settle();
    assert.equal(calls.at(-1).url, '/api/frost/todo');
    assert.deepEqual(calls.at(-1).input, { operation: 'snapshot' });
    assert.deepEqual(configurations.at(-1), { accountId: '' });
  } finally { widget.clear(); }
  assert.equal(dom.timers.size, 0);
  assert.equal(dom.button(widget.element, 'To Do account').children.length, 0);
});
test('page account chooser waits for an explicit supported account and restored widget config selects the gateway bridge', async () => {
  for (const surface of ['page', 'widget']) {
    const dom = fixtureDom();
    const { createMicrosoftTodoWidget } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget']);
    const calls = [];
    const widget = createMicrosoftTodoWidget({ document: dom.document, surface,
      ...(surface === 'widget' ? { config: { accountId: sharedAccountId } } : {}),
      fetch: async (url, init) => {
        if (init.method === 'GET') return json({ accounts: [
          { id: sharedAccountId, label: 'Personal', provider: 'microsoft', capabilities: ['todo'] },
        ] });
        calls.push({ url, body: JSON.parse(init.body) });
        return json({ source: 'microsoft-todo', operation: 'snapshot', checkedAt: new Date().toISOString(),
          accountId: sharedAccountId, lists: [], tasks: [], listId: '' });
      } });
    widget.start(); await settle();
    try {
      if (surface === 'page') {
        assert.equal(calls.length, 0);
        const picker = dom.button(widget.element, 'To Do account');
        picker.value = sharedAccountId; picker.fire('change'); await settle();
      }
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, surface === 'page' ? '/api/communication/todo' : '/api/frost/communication/todo');
      assert.equal(calls[0].body.accountId, sharedAccountId);
    } finally { widget.clear(); }
  }
});
test('configure restores saved account selection before start and uses the same unsaved-draft guard without emitting persistence loops', async () => {
  const dom = fixtureDom();
  const { createMicrosoftTodoWidget } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget']);
  const calls = [], emitted = [];
  const widget = createMicrosoftTodoWidget({ document: dom.document, onConfig: value => emitted.push(value),
    fetch: async (url, init) => {
      if (init.method === 'GET') return json({ accounts: [
        { id: sharedAccountId, provider: 'microsoft', label: 'Personal', capabilities: ['todo'] },
      ] });
      calls.push({ url, input: JSON.parse(init.body) });
      return json({ source: 'microsoft-todo', operation: 'snapshot', checkedAt: new Date().toISOString(),
        lists: [{ id: 'list-one', title: 'Tasks' }], listId: 'list-one', tasks: [projectTask(rawTask())] });
    } });
  assert.equal(widget.configure({ accountId: sharedAccountId }), true);
  assert.equal(calls.length, 0);
  widget.start(); await settle();
  try {
    assert.equal(calls[0].url, '/api/frost/communication/todo');
    dom.button(widget.element, 'Edit task').fire('click');
    dom.button(widget.element, 'Task title').value = 'Keep configured-account draft';
    dom.globals.window.confirm = () => false;
    assert.equal(widget.configure({ accountId: '' }), false);
    assert.equal(widget.getConfig().accountId, sharedAccountId);
    assert.equal(dom.button(widget.element, 'Task title').value, 'Keep configured-account draft');
    assert.equal(widget.configure({ accountId: 'invalid' }), false);
    assert.equal(widget.configure({ accountId: sharedAccountId, token: 'injection' }), false);
    dom.button(widget.element, 'Cancel task edits').fire('click');
    assert.equal(widget.configure({ accountId: '' }), true);
    await settle();
    assert.equal(calls.at(-1).url, '/api/frost/todo');
    assert.deepEqual(widget.getConfig(), { accountId: '' });
    assert.equal(emitted.length, 0);
  } finally { widget.clear(); }
});
test('configure cancels obsolete account reads without allowing their late snapshot to replace the restored selection', async () => {
  const dom = fixtureDom();
  const { createMicrosoftTodoWidget } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget']);
  let release, obsoleteSignal;
  const snapshot = title => json({ source: 'microsoft-todo', operation: 'snapshot', checkedAt: new Date().toISOString(),
    lists: [{ id: 'list-one', title }], listId: 'list-one', tasks: [] });
  const widget = createMicrosoftTodoWidget({ document: dom.document, fetch: async (url, init) => {
    if (init.method === 'GET') return json({ accounts: [] });
    if (url === '/api/frost/todo') {
      obsoleteSignal = init.signal;
      return new Promise(resolve => { release = () => resolve(snapshot('Obsolete account')); });
    }
    return snapshot('Restored account');
  } });
  widget.start(); await settle();
  try {
    assert.equal(widget.configure({ accountId: sharedAccountId }), true);
    assert.equal(obsoleteSignal.aborted, true);
    await settle();
    release(); await settle();
    assert.match(widget.element.querySelector('.frost-todo-heading').textContent, /Restored account/);
    assert.doesNotMatch(widget.element.textContent, /Obsolete account/);
    assert.equal(widget.element.getAttribute('aria-busy'), 'false');
  } finally { widget.clear(); }
});
test('message task preparation opens a reviewable shared create editor and never writes until Save task', async () => {
  const dom = fixtureDom();
  const { createMicrosoftTodoWidget } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget']);
  const f = fixture(), calls = [];
  const widget = createMicrosoftTodoWidget({ document: dom.document, fetch: async (_url, init) => {
    if (init.method === 'GET') return json({ accounts: [] });
    const operation = JSON.parse(init.body); calls.push(operation);
    return json(await f.execute(operation));
  } });
  widget.start(); await settle();
  try {
    assert.deepEqual(widget.prepareTaskDraft({ title: 'Follow up with Alice', body: 'Review the quoted message.',
      source: { channel: 'signal', timestamp: '2026-11-30T12:00:00Z', transcriptSource: 1 } }), { ok: true });
    assert.equal(dom.button(widget.element, 'Task title').value, 'Follow up with Alice');
    assert.match(dom.button(widget.element, 'Description').value, /Review the quoted message\.[\s\S]*Source:.*signal/);
    assert.equal(calls.some(operation => operation.operation !== 'snapshot'), false);
    assert.equal(dom.button(widget.element, 'Delete task'), null);
    assert.equal(dom.button(widget.element, 'New subtask title'), null);
    assert.equal(widget.prepareTaskDraft({ title: 'Must not replace existing draft' }).ok, false);
    assert.equal(dom.button(widget.element, 'Task title').value, 'Follow up with Alice');
    dom.button(widget.element, 'Save task').fire('click'); await settle();
    const create = calls.find(operation => operation.operation === 'create');
    assert.equal(create.listId, 'list-one');
    assert.equal(create.changes.title, 'Follow up with Alice');
    assert.match(create.changes.description, /Source:.*signal/);
    assert.equal(Object.hasOwn(create, 'expectedRevision'), false);
    assert.equal(f.tasks.get('task-new').title, 'Follow up with Alice');
    assert.equal(widget.element.querySelector('.frost-todo-editor').hidden, true);
  } finally { widget.clear(); }
});
test('prepared message tasks retain notes while waiting for account selection and preserve existing add-row drafts', async () => {
  const dom = fixtureDom();
  const { createMicrosoftTodoWidget } = dom.load('microsoftTodoWidget.js', ['createMicrosoftTodoWidget']);
  const writes = [];
  const widget = createMicrosoftTodoWidget({ document: dom.document, surface: 'page', fetch: async (_url, init) => {
    if (init.method === 'GET') return json({ accounts: [
      { id: sharedAccountId, provider: 'microsoft', label: 'Personal', capabilities: ['todo'] },
    ] });
    const request = JSON.parse(init.body);
    writes.push(request);
    assert.equal(request.operation, 'snapshot', 'Preparing must never mutate task data');
    return json({ source: 'microsoft-todo', operation: 'snapshot', checkedAt: new Date().toISOString(),
      accountId: sharedAccountId, lists: [{ id: 'list-one', title: 'Tasks' }], listId: 'list-one', tasks: [] });
  } });
  widget.start(); await settle();
  try {
    assert.equal(widget.prepareTaskDraft({ title: 'Retained message', body: 'Original notes', source: 'Signal' }).ok, true);
    assert.equal(writes.length, 0);
    const picker = dom.button(widget.element, 'To Do account');
    picker.value = sharedAccountId; picker.fire('change'); await settle();
    assert.equal(dom.button(widget.element, 'Task title').value, 'Retained message');
    assert.equal(dom.button(widget.element, 'Description').value, 'Original notes\n\nSource: Signal');
    assert.equal(writes.length, 1);
    dom.button(widget.element, 'Cancel task edits').fire('click');
    const add = dom.button(widget.element, 'New task title');
    add.value = 'Do not discard';
    assert.equal(widget.prepareTaskDraft({ title: 'Another message' }).ok, false);
    assert.equal(add.value, 'Do not discard');
    add.value = '';
    assert.equal(widget.prepareTaskDraft({ title: 'x'.repeat(501) }).ok, false);
    assert.equal(widget.prepareTaskDraft({ title: 'Valid', body: 'x'.repeat(32001) }).ok, false);
  } finally { widget.clear(); }
});
