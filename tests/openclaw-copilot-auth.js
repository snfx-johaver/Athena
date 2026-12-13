'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const {
  connectGateway, createCopilotAuthManager, createCopilotAuthRouter,
  projectStatus, projectWizard, verificationUrl, controlUiUrl,
} = require('../lib/openclawCopilotAuth');

const methods = ['models.authStatus', 'models.authLogin', 'models.authLogout', 'wizard.next', 'wizard.cancel'];
const choiceId = 'installed-provider/native-device-login';
const snapshot = () => ({
  ts: Date.now(),
  providers: [{ provider: 'github-copilot', status: 'ok', profiles: [
    { profileId: 'github-copilot:github', type: 'token', status: 'static', logoutSupported: true, displayName: 'GitHub account' },
  ] }],
  providerCapabilities: [{ provider: 'github-copilot', loginOptions: [
    { id: choiceId, brandId: 'github-copilot', kind: 'device-code', label: 'GitHub device login' },
    { id: 'not-device', brandId: 'github-copilot', kind: 'secret', label: 'API token' },
  ] }],
});
const running = step => ({ done: false, status: 'running', ...(step ? { step } : {}) });

test('paired connector verifies actual hello scopes, refuses new identity and uses official client request options', async () => {
  let client;
  let hello = { auth: { scopes: ['operator.read'] }, features: { methods } };
  class GatewayClient {
    constructor(options) { this.options = options; this.stops = 0; client = this; }
    start() { this.options.onHelloOk(hello); }
    stop() { this.stops++; }
    request(method, params, options) { return { method, params, options }; }
  }
  const store = { loadOrCreateDeviceIdentity: () => ({ fixtureIdentity: true }) };
  const dependencies = {
    loadPackages: async () => ({ GatewayClient, PROTOCOL_VERSION: 4 }),
    createStore(dataDir, options) {
      assert.equal(dataDir, 'fixture-directory');
      assert.deepEqual(options, { allowCreate: false });
      return store;
    },
  };
  const config = { env: { OPENCLAW_GATEWAY_URL: 'ws://fixture.invalid', OPENCLAW_GATEWAY_PASSWORD: '<fixture>' }, dataDir: 'fixture-directory' };
  const connection = await connectGateway(config, dependencies);
  assert.deepEqual(connection.scopes, ['operator.read']);
  assert.deepEqual(client.options.scopes, ['operator.read', 'operator.admin']);
  assert.equal(client.options.hostDeps, store);
  assert.deepEqual(client.options.deviceIdentity, { fixtureIdentity: true });
  assert.equal(client.options.minProtocol, 4);
  assert.equal(client.options.maxProtocol, 4);
  assert.deepEqual(await connection.request('wizard.next', { sessionId: 'test' }, 5000),
    { method: 'wizard.next', params: { sessionId: 'test' }, options: { timeoutMs: 5000 } });
  await connection.stop();
  assert.equal(client.stops, 1);
  const readConnection = await connectGateway({ ...config, admin: false }, dependencies);
  assert.deepEqual(client.options.scopes, ['operator.read']);
  await readConnection.stop();
  hello = { auth: { scopes: [] }, features: { methods } };
  await assert.rejects(connectGateway(config, dependencies), /operator.read/);
  assert.equal(client.stops, 1);
  hello = { auth: { scopes: ['operator.admin'] }, features: {} };
  await assert.rejects(connectGateway(config, dependencies), /invalid account-management/);
  assert.equal(client.stops, 1);
  await assert.rejects(connectGateway({ ...config, env: {} }, dependencies), /Configure and pair/);
  await assert.rejects(connectGateway(config, {
    ...dependencies, createStore: () => ({ loadOrCreateDeviceIdentity() { throw new Error('Pairing absent'); } }),
  }), /Pairing absent/);
});
test('existing-scope connections cannot start without the cached grant and still verify the hello grant', async () => {
  let grant = { token: 'fixture-private-token', scopes: ['operator.admin'] };
  let helloScopes = ['operator.admin'];
  let starts = 0;
  let stops = 0;
  const identity = { deviceId: 'fixture-existing-device' };
  class GatewayClient {
    constructor(options) {
      this.options = options;
      assert.deepEqual(options.scopes, ['operator.admin']);
    }
    start() {
      starts++;
      this.options.onHelloOk({ auth: { scopes: helloScopes }, features: { methods: ['config.get'] } });
    }
    stop() { stops++; }
  }
  const dependencies = {
    loadPackages: async () => ({ GatewayClient, PROTOCOL_VERSION: 4 }),
    createStore: (_directory, options) => {
      assert.deepEqual(options, { allowCreate: false });
      return {
        loadOrCreateDeviceIdentity: () => identity,
        loadDeviceAuthToken: async params => {
          assert.deepEqual(params, { deviceId: identity.deviceId, role: 'operator' });
          return grant;
        },
      };
    },
  };
  const config = { env: { OPENCLAW_GATEWAY_URL: 'ws://fixture.invalid', OPENCLAW_GATEWAY_PASSWORD: '<fixture>' },
    dataDir: 'fixture-directory', scopes: ['operator.admin'], requireExistingScopes: true };
  const connection = await connectGateway(config, dependencies);
  assert.equal(starts, 1);
  await connection.stop();
  assert.equal(stops, 1);
  for (const missing of [null, { token: '', scopes: ['operator.admin'] },
    { token: 'fixture-private-token', scopes: [] },
    { token: 'fixture-private-token', scopes: ['operator.read'] }]) {
    grant = missing;
    await assert.rejects(connectGateway(config, dependencies), error => {
      assert.equal(error.code, 'gateway_scope_required');
      assert.doesNotMatch(error.message, /fixture-private-token|<fixture>|fixture\.invalid/);
      return true;
    });
    assert.equal(starts, 1, 'never connect or initiate a pairing upgrade without an existing grant');
  }
  grant = { token: 'fixture-private-token', scopes: ['operator.admin'] };
  helloScopes = ['operator.read'];
  await assert.rejects(connectGateway(config, dependencies), error => error.code === 'gateway_scope_required');
  assert.equal(starts, 2);
  assert.equal(stops, 2, 'a stale cached grant cannot authorize a downgraded server hello');
});
function fixture(overrides = {}, options = {}) {
  const calls = [];
  const connections = [];
  const connect = async () => {
    const connection = {
      methods, scopes: ['operator.read', 'operator.admin'], stops: 0,
      async request(method, params, timeoutMs) {
        calls.push({ method, params, timeoutMs, connection });
        if (overrides[method]) return overrides[method](params);
        if (method === 'models.authStatus') return snapshot();
        if (method === 'models.authLogin') return { sessionId: params.sessionId, ...running() };
        if (method === 'wizard.next') return { done: true, status: 'done' };
        if (method === 'wizard.cancel') return { status: 'cancelled' };
        if (method === 'models.authLogout') return { provider: 'github-copilot', removedProfiles: params.profileIds };
        assert.fail('Unexpected RPC: ' + method);
      },
      async stop() { this.stops++; },
      ...options.connection,
    };
    connections.push(connection);
    return connection;
  };
  return {
    manager: createCopilotAuthManager({ connect, agentId: 'main', ...options.manager }),
    calls, connections,
  };
}

test('status projects real provider/profile identity without credential fields or fake login options', () => {
  const raw = snapshot();
  raw.providers[0].token = 'must-not-appear';
  raw.providers[0].profiles[0].tokenRef = 'must-not-appear';
  const result = projectStatus(raw, methods);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.loginOptions, [{ id: choiceId, label: 'GitHub device login' }]);
  assert.equal(result.profiles[0].id, 'github-copilot:github');
  assert.ok(!JSON.stringify(result).includes('must-not-appear'));
  assert.equal(projectStatus(raw, []).loginSupported, false);
  assert.equal(projectStatus({ ts: 1, providers: [] }, methods).status, 'missing');
  assert.equal(projectStatus({ ts: 1, providers: [] }, methods).loginSupported, false);
  for (const bad of [null, {}, { ts: 0, providers: [] }, { ...raw, providerCapabilities: {} }]) {
    assert.throws(() => projectStatus(bad, methods), /invalid account-management/);
  }
  assert.throws(() => projectStatus({ ...raw, unavailable: {} }, methods), /not prepared/);
});

test('verification destinations and credential-like wizard data fail closed', () => {
  assert.equal(verificationUrl('https://github.com/login/device'), 'https://github.com/login/device');
  for (const url of ['http://github.com/login/device', 'https://evil.test/login/device',
    'https://github.com/login/device?token=value', 'https://user@github.com/login/device',
    'https://github.com/login/device#fragment', 'https://github.com/login/device/extra']) {
    assert.throws(() => verificationUrl(url));
  }
  assert.equal(controlUiUrl('https://example.test/claw/'), 'https://example.test/claw/');
  assert.equal(controlUiUrl('https://user:secret@example.test/'), '');
  assert.equal(controlUiUrl('javascript:alert(1)'), '');
  for (const step of [
    { id: 'a', type: 'text' }, { id: 'a', type: 'confirm', sensitive: true },
    { id: 'a', type: 'note', message: 'Bearer forbidden' },
    { id: 'a', type: 'progress', deviceCode: { code: 'not-a-device-code' } },
    { id: 'a', type: 'select', options: [{ label: 'Secret', value: 'github_pat_forbidden' }] },
  ]) assert.throws(() => projectWizard(running(step)));
  assert.throws(() => projectWizard({ done: false, status: 'done' }));
  assert.throws(() => projectWizard(null));
  assert.ok(!JSON.stringify(projectWizard({ done: true, status: 'error', error: 'private details' })).includes('private details'));
});

test('status closes its connection and read-only pairing never enables mutations', async () => {
  const f = fixture({}, { connection: { scopes: ['operator.read'] } });
  const status = await f.manager.status();
  assert.equal(status.status, 'ok');
  assert.equal(status.loginSupported, false);
  assert.match(status.guidance, /read-only/);
  assert.equal(f.connections[0].stops, 1);
  await assert.rejects(f.manager.login('owner', choiceId), /operator.admin/);
  await assert.rejects(f.manager.logout(['github-copilot:github']), /operator.admin/);
  assert.equal(f.calls.filter(call => call.method === 'models.authLogin').length, 0);
});

test('missing native RPC capability is unavailable, not authenticated success', async () => {
  const f = fixture({}, { connection: { methods: [] } });
  await assert.rejects(f.manager.status(), /does not advertise/);
  assert.equal(f.connections[0].stops, 1);
  const partial = fixture({}, { connection: { methods: ['models.authStatus'] } });
  assert.equal((await partial.manager.status()).loginSupported, false);
  await assert.rejects(partial.manager.login('owner', choiceId), /currently advertised/);
  assert.equal(partial.calls.some(call => call.method === 'models.authLogin'), false);
});

test('login uses discovered choice, selected agent, browser ownership and persistent connection', async () => {
  const f = fixture({
    'wizard.next': () => running({
      id: 'device', type: 'progress', executor: 'gateway',
      externalUrl: 'https://github.com/login/device',
      deviceCode: { code: 'ABCD-1234', expiresInMinutes: 15 },
    }),
  });
  try {
    await assert.rejects(f.manager.login('owner', 'made-up/choice'), /currently advertised/);
    const start = await f.manager.login('owner', choiceId);
    assert.equal(start.done, false);
    const login = f.calls.find(call => call.method === 'models.authLogin');
    assert.equal(login.params.authChoice, choiceId);
    assert.equal(login.params.agentId, 'main');
    assert.equal(login.connection.stops, 0);
    await assert.rejects(f.manager.login('another', choiceId), /active Copilot/);
    await assert.rejects(f.manager.logout(['github-copilot:github']), /active Copilot/);
    await assert.rejects(f.manager.advance('another', start.requestId), /not found/);
    await assert.rejects(f.manager.cancel('another', start.requestId), /not found/);
    const step = await f.manager.advance('owner', start.requestId);
    assert.equal(step.step.deviceCode, 'ABCD-1234');
    assert.equal(f.calls.at(-1).connection, login.connection);
    assert.equal(login.connection.stops, 0);
    const end = await f.manager.cancel('owner', start.requestId);
    assert.equal(end.status, 'cancelled');
    assert.equal(login.connection.stops, 1);
    assert.deepEqual(f.calls.at(-1).params, { sessionId: start.requestId, closeInput: true });
  } finally { await f.manager.stop(); }
});

test('only exact visible confirm/select answers can reach the Gateway', async () => {
  let step = { id: 'confirm', type: 'confirm', message: 'Replace saved account?' };
  const f = fixture({ 'wizard.next': () => running(step) });
  try {
    const start = await f.manager.login('owner', choiceId);
    await f.manager.advance('owner', start.requestId);
    for (const answer of [{ stepId: 'old', value: true }, { stepId: 'confirm', value: 'yes' },
      { stepId: 'confirm', value: true, token: 'forbidden' }]) {
      await assert.rejects(f.manager.advance('owner', start.requestId, answer), /visible sign-in step/);
    }
    step = { id: 'select', type: 'select', options: [{ value: 'known', label: 'Known account' }] };
    await f.manager.advance('owner', start.requestId, { stepId: 'confirm', value: false });
    await assert.rejects(f.manager.advance('owner', start.requestId, { stepId: 'select', value: 'invented' }));
    await f.manager.advance('owner', start.requestId, { stepId: 'select', value: 'known' });
    assert.deepEqual(f.calls.at(-1).params.answer, { stepId: 'select', value: 'known' });
  } finally { await f.manager.stop(); }
});

test('device waiting keeps one RPC outstanding across bounded polls', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let resolveNext;
  const f = fixture({ 'wizard.next': () => new Promise(resolve => { resolveNext = resolve; }) });
  try {
    const start = await f.manager.login('owner', choiceId);
    const pending = f.manager.advance('owner', start.requestId);
    t.mock.timers.tick(20000);
    assert.equal((await pending).pending, true);
    assert.equal((await f.manager.advance('owner', start.requestId)).pending, true);
    assert.equal(f.calls.filter(call => call.method === 'wizard.next').length, 1);
    resolveNext({ done: true, status: 'done' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await f.manager.advance('owner', start.requestId)).status, 'done');
    assert.equal(f.connections[0].stops, 1);
  } finally { await f.manager.stop(); t.mock.timers.reset(); }
});

test('deadline stops login and cancellation uncertainty is explicit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture({}, { manager: { timeoutMs: 1000 } });
  const start = await f.manager.login('owner', choiceId);
  t.mock.timers.tick(1001);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await f.manager.advance('owner', start.requestId)).status, 'expired');
  assert.equal(f.connections[0].stops, 1);
  await f.manager.stop();
  t.mock.timers.reset();
  const failed = fixture({ 'wizard.cancel': () => { throw new Error('private token details'); } });
  const second = await failed.manager.login('owner', choiceId);
  const result = await failed.manager.cancel('owner', second.requestId);
  assert.equal(result.status, 'error');
  assert.match(result.error, /Could not confirm/);
  assert.ok(!JSON.stringify(result).includes('private token'));
  assert.equal(failed.connections[0].stops, 1);
});

test('browser logout cancels only its owned flow, shutdown prevents in-flight new login', async () => {
  const f = fixture();
  const start = await f.manager.login('owner', choiceId);
  await f.manager.cancelOwner('other');
  assert.equal(f.connections[0].stops, 0);
  await f.manager.cancelOwner('owner');
  assert.equal((await f.manager.advance('owner', start.requestId)).status, 'cancelled');
  assert.equal(f.connections[0].stops, 1);
  await f.manager.stop();
  await assert.rejects(f.manager.login('owner', choiceId), /shutting down/);

  let resolveStatus;
  const pending = fixture({ 'models.authStatus': () => new Promise(resolve => { resolveStatus = resolve; }) });
  const login = pending.manager.login('owner', choiceId);
  await new Promise(resolve => setImmediate(resolve));
  await pending.manager.stop();
  resolveStatus(snapshot());
  await assert.rejects(login, /shutting down/);
  assert.equal(pending.connections[0].stops, 1);
  assert.equal(pending.calls.some(call => call.method === 'models.authLogin'), false);
});

test('gateway-owned actions are polled rather than acknowledged as user prompts', async () => {
  const f = fixture({
    'wizard.next': () => running({ id: 'action', type: 'action', executor: 'gateway', message: 'Finishing sign-in' }),
  });
  try {
    const start = await f.manager.login('owner', choiceId);
    const result = await f.manager.advance('owner', start.requestId);
    assert.equal(result.step.requiresAnswer, false);
    await assert.rejects(f.manager.advance('owner', start.requestId, { stepId: 'action' }), /visible sign-in step/);
  } finally { await f.manager.stop(); }
});

test('unsupported steps and Gateway errors terminate retained connections', async () => {
  for (const response of [
    () => running({ id: 'secret', type: 'text', sensitive: true }),
    () => { throw new Error('private gateway failure'); },
  ]) {
    const f = fixture({ 'wizard.next': response });
    const start = await f.manager.login('owner', choiceId);
    await assert.rejects(f.manager.advance('owner', start.requestId));
    assert.equal(f.connections[0].stops, 1);
    assert.equal(f.calls.at(-1).method, 'wizard.cancel');
    await f.manager.stop();
  }
});

test('logout targets only currently removable profiles and rejects incomplete success', async () => {
  const f = fixture();
  await assert.rejects(f.manager.logout(['other-provider:account']), /cannot be removed/);
  assert.equal(f.calls.some(call => call.method === 'models.authLogout'), false);
  await f.manager.logout(['github-copilot:github']);
  assert.deepEqual(f.calls.at(-1).params, { agentId: 'main', provider: 'github-copilot', profileIds: ['github-copilot:github'] });
  assert.equal(f.connections.at(-1).stops, 1);
  const failed = fixture({ 'models.authLogout': () => ({ provider: 'github-copilot', removedProfiles: [] }) });
  await assert.rejects(failed.manager.logout(['github-copilot:github']), /did not confirm removal/);
  assert.equal(failed.connections[0].stops, 1);
});

test('router requires Admin authentication, session ownership and CSRF; sanitizes errors', async () => {
  assert.throws(() => createCopilotAuthRouter({}), /requires Admin auth and CSRF/);
  const f = fixture();
  const app = express();
  app.use(express.json());
  const router = createCopilotAuthRouter({
    manager: f.manager,
    requireAuth(req, res, next) {
      if (req.headers['x-test-admin'] !== 'yes') return res.sendStatus(401);
      req.sessionID = req.headers['x-test-session'];
      next();
    },
    verifyCsrfUnsafe(req, res, next) {
      if (req.method !== 'GET' && req.headers['x-csrf-token'] !== 'test-csrf') return res.sendStatus(403);
      next();
    },
  });
  app.use('/account', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + '/account';
  const request = (endpoint, body, extra = {}) => fetch(base + endpoint, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-admin': 'yes', 'x-test-session': 'owner', ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  try {
    assert.equal((await request('/status', undefined, { 'x-test-admin': 'no' })).status, 401);
    assert.equal((await request('/status', undefined, { 'x-test-session': '' })).status, 401);
    assert.equal((await request('/login', { choiceId })).status, 403);
    assert.equal(f.calls.length, 0);
    const status = await request('/status');
    assert.equal(status.headers.get('cache-control'), 'no-store');
    assert.equal((await status.json()).status, 'ok');
    assert.equal((await request('/login', { choiceId, token: 'not-allowed' }, { 'x-csrf-token': 'test-csrf' })).status, 400);
    const start = await (await request('/login', { choiceId }, { 'x-csrf-token': 'test-csrf' })).json();
    const other = await request('/login/' + start.requestId + '/next', {}, { 'x-csrf-token': 'test-csrf', 'x-test-session': 'other' });
    assert.equal(other.status, 404);
    assert.equal((await request('/login/' + start.requestId + '/cancel', {}, { 'x-csrf-token': 'test-csrf' })).status, 200);
    f.manager.status = async () => { throw new Error('credential must remain private'); };
    const failure = await request('/status');
    assert.equal(failure.status, 502);
    assert.ok(!(await failure.text()).includes('credential must'));
  } finally {
    await f.manager.stop();
    await new Promise(resolve => server.close(resolve));
  }
});

function adminFixture() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin.js'), 'utf8');
  const start = source.indexOf('  const copilotAccountBase =');
  const end = source.indexOf('  // ---- AUTH CHECK ----', start);
  assert.ok(start > 0 && end > start);
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin', 'index.html'), 'utf8');
  const elements = new Map();
  const node = () => ({
    textContent: '', hidden: false, disabled: false, value: '', children: [], listeners: {},
    addEventListener(event, callback) { this.listeners[event] = callback; },
    appendChild(child) { this.children.push(child); if (!this.value) this.value = child.value; },
    replaceChildren() { this.children = []; this.value = ''; },
    removeAttribute(name) { delete this[name]; },
  });
  const requests = [];
  const responses = [];
  const timers = [];
  const context = {
    URL, console, csrfToken: 'csrf-test', fetchCsrf: async () => {},
    headers: () => ({ 'X-CSRF-Token': 'csrf-test' }),
    window: { confirm: () => true },
    document: {
      getElementById(id) {
        assert.ok(html.includes('id="' + id + '"'), 'Missing Admin element ' + id);
        if (!elements.has(id)) elements.set(id, node());
        return elements.get(id);
      },
      createElement: node,
    },
    fetch: async (url, options) => {
      requests.push({ url, options });
      assert.ok(responses.length, 'Unexpected Admin request ' + url);
      return { ok: true, json: async () => responses.shift() };
    },
    setTimeout(callback) { timers.push(callback); return timers.length; },
    clearTimeout() {},
  };
  vm.createContext(context);
  vm.runInContext(source.slice(start, end) + '\nthis.api={refreshCopilotAccount,renderCopilotAccountStep,advanceCopilotAccount};', context);
  return { context, elements, requests, responses, timers, get: name => context.document.getElementById('int-openclaw-copilot-' + name) };
}

test('Admin discovers account choices, safely renders codes and sends selected-profile disconnect with CSRF', async () => {
  const f = adminFixture();
  const status = { ...projectStatus(snapshot(), methods), controlUiUrl: '' };
  f.responses.push(status);
  await f.context.api.refreshCopilotAccount();
  assert.equal(f.get('login-choice').value, choiceId);
  assert.equal(f.get('connect').disabled, false);
  const step = { requestId: 'request', ...running({
    id: 'device', type: 'progress', title: '<img src=x>', message: 'Authorize only your requested code',
    deviceCode: 'ABCD-1234', verificationUrl: 'https://github.com/login/device',
  }) };
  f.context.api.renderCopilotAccountStep(step);
  assert.equal(f.get('verify').href, 'https://github.com/login/device');
  assert.match(f.get('code').textContent, /ABCD-1234/);
  assert.match(f.get('step').textContent, /<img src=x>/);
  assert.equal(f.get('step').children.length, 0);
  f.responses.push(status);
  f.context.api.renderCopilotAccountStep({ requestId: 'request', done: true, status: 'done' });
  await new Promise(resolve => setImmediate(resolve));
  f.responses.push({ removedProfiles: ['github-copilot:github'] }, status);
  await f.get('disconnect').listeners.click();
  const logout = f.requests.find(request => request.url.endsWith('/logout'));
  assert.deepEqual(JSON.parse(logout.options.body), { profileIds: ['github-copilot:github'] });
  assert.equal(logout.options.headers['X-CSRF-Token'], 'csrf-test');
  assert.equal(logout.options.credentials, 'same-origin');
});

test('Admin bounded-pending prompt stays disabled and status failures never report success', async () => {
  const f = adminFixture();
  f.context.api.renderCopilotAccountStep({ requestId: 'request', ...running({ id: 'confirm', type: 'confirm', message: 'Replace account?' }) });
  f.context.api.renderCopilotAccountStep({ requestId: 'request', pending: true, ...running({ id: 'confirm', type: 'confirm', message: 'Replace account?' }) });
  assert.equal(f.get('answers').children.length, 2);
  assert.ok(f.get('answers').children.every(button => button.disabled));
  assert.ok(f.timers.length > 0);
  f.context.fetch = async () => ({ ok: false, json: async () => ({ message: 'Gateway unavailable' }) });
  await f.context.api.refreshCopilotAccount();
  assert.match(f.get('status').textContent, /unavailable: Gateway unavailable/);
  assert.equal(f.get('connect').disabled, true);
});

test('Admin cancellation ignores a late poll response rather than resurrecting a login', async () => {
  const f = adminFixture();
  f.context.api.renderCopilotAccountStep({ requestId: 'request', ...running() });
  let resolvePoll;
  const status = { ...projectStatus(snapshot(), methods), controlUiUrl: '' };
  f.context.fetch = async url => {
    if (url.endsWith('/next')) return new Promise(resolve => { resolvePoll = resolve; });
    if (url.endsWith('/cancel')) return { ok: true, json: async () => ({ requestId: 'request', done: true, status: 'cancelled' }) };
    if (url.endsWith('/status')) return { ok: true, json: async () => status };
    assert.fail('Unexpected request');
  };
  const poll = f.context.api.advanceCopilotAccount();
  await f.get('cancel').listeners.click();
  resolvePoll({ ok: true, json: async () => ({ requestId: 'request', ...running({ id: 'late', type: 'note', message: 'Late result' }) }) });
  await poll;
  assert.equal(f.get('cancel').hidden, true);
  assert.match(f.get('step').textContent, /cancelled/);
  assert.ok(!f.get('step').textContent.includes('Late result'));
});
