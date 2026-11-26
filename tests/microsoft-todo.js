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
const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
const config = { clientId: '00000000-0000-0000-0000-000000000001', tenant: 'common', defaultListId: '' };
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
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
    pageTasks: false, listId: 'list-one',
    nextDeviceOAuth: null, nextOAuth: null, saves: 0 };
  const client = createTodoClient({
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
  });
  const guard = () => {};
  return { client, calls, controls, tasks, state: () => state, advance: ms => { clock += ms; },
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
    .replace("'./client.cjs'", JSON.stringify(pathToFileURL(path.join(folder, 'client.cjs')).href));
  const plugin = (await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))).default;
  const tools = [], methods = new Map();
  plugin.register({ registerTool: descriptor => tools.push(descriptor),
    registerGatewayMethod: (name, callback) => methods.set(name, callback), logger: { warn() {} } });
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
  dom.button(widget.element, 'Save task').fire('click'); await settle();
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
  dom.globals.window.confirm = () => false;
  const before = calls.length;
  picker.value = 'list-one'; picker.fire('change'); await settle();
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
