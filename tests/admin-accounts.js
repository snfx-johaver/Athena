'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const express = require('express');
const session = require('express-session');
const YAML = require('yaml');
const { PGlite } = require('@electric-sql/pglite');
const { credentialError, createAccountSessionGate } = require('../lib/adminAccounts');
const sessionGuard = require('../lib/sessionGuard');
const { getMicrosoftAuthConfig } = require('../lib/microsoftAuth');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const source = read('server.js');
const js = read('public/js/admin.js');
const html = read('public/admin/index.html');
const initial = 'Fixture-initial!42';
const replacement = 'Fixture-replacement!73';
function shippedFunction(name) {
  const result = js.match(new RegExp(`^  (?:async )?function ${name}\\([^]*?^  \\}`, 'm'));
  assert(result, 'Missing client function ' + name);
  return result[0];
}
function mount(context, method, route) {
  const start = source.indexOf(`app.${method}('${route}',`);
  const end = source.indexOf('\n});', start);
  assert(start >= 0 && end > start, 'Missing server route ' + route);
  vm.runInContext(source.slice(start, end + 4), context);
}

async function main() {
  const db = new PGlite();
  let server;
  try {
    await db.waitReady;
    await db.exec(`CREATE TABLE social_users (
      id UUID, session_username TEXT, password_hash TEXT, role TEXT,
      created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ);`);
    await db.exec(read('migrate/002_auth_audit.sql'));
    await db.query("INSERT INTO admin_users(username,password_hash) VALUES ('existing-fixture','not-a-password-hash')");
    await db.exec(read('migrate/007_admin_bootstrap.sql'));
    await db.exec(read('migrate/007_admin_bootstrap.sql'));
    const existing = await db.query('SELECT must_change_credentials, credential_version FROM admin_users');
    assert.equal(existing.rows[0].must_change_credentials, false, 'Existing accounts are never reset by migration');
    assert.equal(existing.rows[0].credential_version, 0);
    await db.exec('DELETE FROM admin_users');

    const env = {};
    const localRequire = createRequire(path.join(root, 'migrate', 'dal.js'));
    const dalContext = vm.createContext({
      module: { exports: {} }, Buffer, process: { env }, console: { log() {}, error() {} },
      require: name => name === 'pg' ? { Pool: class {
        on() {}
        query(sql, args) { return db.query(sql, args).then(result => ({ ...result, rowCount: result.affectedRows ?? result.rows.length })); }
      } } : localRequire(name),
    });
    vm.runInContext(read('migrate/dal.js'), dalContext);
    const users = dalContext.module.exports.users;
    await assert.rejects(users.ensureAdmin(), /INITIAL_ADMIN_PASSWORD/);
    env.INITIAL_ADMIN_PASSWORD = initial;
    await users.ensureAdmin();
    const seeded = await users.verifyPassword('admin', initial);
    assert(seeded);
    assert.equal(seeded.must_change_credentials, true);
    delete env.INITIAL_ADMIN_PASSWORD;
    await users.ensureAdmin();
    assert.equal((await users.list()).length, 1, 'Restart never reseeds existing accounts');
    assert.doesNotMatch(JSON.stringify(await users.list()), /password_hash|Fixture-initial/);

    const app = express();
    app.use(express.json());
    app.use(session({ secret: 'synthetic-offline-session-secret', resave: false, saveUninitialized: false }));
    const rejected = new Set();
    app.use(createAccountSessionGate(users, { onReject: (_req, reason) => rejected.add(reason) }));
    const settings = { integrations: { unrelated: 'preserved' } };
    let writes = 0;
    const context = vm.createContext({
      app, Buffer, Date, Promise, console: { log() {}, error() {} }, sessionGuard, credentialError,
      dal: { users, audit: { log() {} } }, logger: { security() {} },
      accountSecurity: { passwordFactor: async () => false, reauthenticate: async () => {} },
      authLimiter: (_req, _res, next) => next(),
      verifyCsrf: (req, res, next) => req.headers['x-csrf-token'] === req.session.csrfToken
        ? next() : res.status(403).json({ error: 'Invalid CSRF token' }),
      requireAuth: sessionGuard.requireAuth, getMicrosoftAuthConfig,
      widgetAccountScope: () => 'fixture-scope',
      readJSON: () => structuredClone(settings),
      persistSettingsForRequest: async (_req, _res, updated) => { writes++; Object.assign(settings, updated); return true; },
    });
    app.get('/api/csrf', (req, res) => {
      req.session.csrfToken ||= 'fixture-csrf';
      res.json({ token: req.session.csrfToken });
    });
    for (const [method, route] of [['post', '/api/login'], ['get', '/api/auth/check'],
      ['put', '/api/admin/credentials'], ['get', '/api/admin/users'], ['post', '/api/admin/users'],
      ['delete', '/api/admin/users/:email'], ['put', '/api/admin/users/microsoft']]) mount(context, method, route);
    app.get('/admin/', (_req, res) => res.send('credential setup'));
    app.get('/js/admin.js', (_req, res) => res.send('static resource'));
    app.get('/api/private-without-route-guard', (_req, res) => res.json({ forbidden: 'sentinel' }));
    app.get('/api/admin/dashboard', sessionGuard.requireAuth, (_req, res) => res.json({ ok: true }));
    app.get('/social/', sessionGuard.requireAuthOrRedirect, (_req, res) => res.send('private'));
    app.get('/api/admin/updates', sessionGuard.requireAuth, (_req, res) => res.json({ ok: true }));
    app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
    server = await new Promise(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const client = () => {
      let cookie = '', csrf = '';
      return async (url, method = 'GET', body, withCsrf = true) => {
        const response = await fetch(origin + url, {
          method, redirect: 'manual', headers: {
            cookie, 'content-type': 'application/json', ...(withCsrf ? { 'x-csrf-token': csrf } : {}),
          }, ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const newCookie = response.headers.get('set-cookie');
        if (newCookie) cookie = newCookie.split(';')[0];
        const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : await response.text();
        if (url === '/api/csrf') csrf = data.token;
        return { status: response.status, data, location: response.headers.get('location'), cookie };
      };
    };
    const first = client(), stale = client();
    for (const request of [first, stale]) {
      await request('/api/csrf');
      const login = await request('/api/login', 'POST', { username: 'admin', password: initial });
      assert.equal(login.status, 200);
      assert.equal(login.data.mustChangeCredentials, true);
    }
    assert.equal((await first('/api/auth/check')).data.mustChangeCredentials, true);
    assert.equal((await first('/admin/')).status, 200);
    assert.equal((await first('/js/admin.js')).status, 200);
    for (const url of ['/api/admin/users', '/api/admin/dashboard', '/api/private-without-route-guard',
      '/api/admin/updates', '/api/settings/public']) {
      assert.equal((await first(url)).status, 403, 'Bootstrap must not reach ' + url);
    }
    assert.equal((await first('/social/')).location, '/admin/');
    assert.equal((await first('/api/auth/microsoft', 'POST', {})).status, 403);
    const rotation = { currentPassword: initial, newUsername: 'fixture-admin', newPassword: replacement };
    assert.equal((await first('/api/admin/credentials', 'PUT', rotation, false)).status, 403);
    for (const mutation of [
      { newUsername: 'admin' }, { newUsername: '' }, { newPassword: '' },
      { newPassword: initial }, { newPassword: 'weak' }, { newPassword: 42 },
      { newUsername: 'contains spaces' }, { currentPassword: 'wrong' },
    ]) {
      const result = await first('/api/admin/credentials', 'PUT', { ...rotation, ...mutation });
      assert([400, 401].includes(result.status), 'Invalid rotation rejected');
      assert(await users.verifyPassword('admin', initial), 'Invalid rotation must be atomic');
      assert.equal((await first('/api/admin/dashboard')).status, 403);
    }
    const before = (await first('/api/auth/check')).cookie;
    assert.equal((await first('/api/admin/credentials', 'PUT', rotation)).status, 200);
    const after = await first('/api/auth/check');
    assert.notEqual(after.cookie, before, 'Rotation regenerates the session');
    assert.equal(after.data.mustChangeCredentials, false);
    assert.equal((await first('/api/admin/dashboard')).status, 200);
    assert.equal((await stale('/api/admin/dashboard')).status, 401, 'Parallel bootstrap session is revoked');
    assert.deepEqual([...rejected].sort(), ['must-change-credentials', 'session-stale']);
    assert.equal(await users.verifyPassword('admin', initial), null);
    assert(await users.verifyPassword('fixture-admin', replacement));
    await assert.rejects(users.rotateCredentials(seeded, 'racing-fixture', replacement), /concurrently/);
    await first('/api/csrf');
    assert.equal((await first('/api/admin/users', 'POST', { email: 'linked@example.test' })).status, 200);
    assert.equal((await first('/api/admin/users/microsoft', 'PUT', {
      msClientId: '11111111-2222-3333-4444-555555555555', msAllowedEmail: 'primary@example.test', unrelated: 'overwrite',
    })).status, 200);
    assert.equal(settings.integrations.unrelated, 'preserved');
    assert.equal(writes, 1);
    const overview = await first('/api/admin/users');
    assert.equal(overview.data.localUsers[0].username, 'fixture-admin');
    assert.equal(overview.data.microsoft.allowedEmail, 'primary@example.test');
    assert.equal(overview.data.allowedEmails[0].email, 'linked@example.test');
    assert.doesNotMatch(JSON.stringify(overview.data), /password_hash|Fixture-replacement|Fixture-initial/);
    await users.addAllowedEmail('microsoft-session@example.test', 'second@example.test');
    assert((await users.getAllAllowedEmails()).some(entry => entry.email === 'second@example.test'),
      'Microsoft sessions can add linked users without owning a local username');
    assert.equal((await first('/api/admin/users/linked%40example.test', 'DELETE')).status, 200);
    assert(!(await users.getAllAllowedEmails()).some(entry => entry.email === 'linked@example.test'));
    assert.equal((await first('/api/admin/users/microsoft', 'PUT', { msClientId: 'invalid', msAllowedEmail: 'bad' })).status, 400);
    assert.equal(writes, 1, 'Invalid settings never persist');
    assert.equal((await first('/api/admin/users/microsoft', 'PUT', { msClientId: '', msAllowedEmail: '' })).status, 200);
    assert.equal(settings.integrations.msClientId, '', 'Users save can disable Microsoft login');

    assert.equal(credentialError({ ...rotation, newPassword: 'Aa1!' + 'x'.repeat(69) }, seeded), 'Password must be 8-72 UTF-8 bytes');
    assert.equal(sessionGuard.evaluateSession({ session: { authenticated: true, mustChangeCredentials: true } }),
      sessionGuard.SESSION_CREDENTIAL_CHANGE_REQUIRED, 'WebSocket/session guards reject setup sessions too');
    assert(source.indexOf('app.use(createAccountSessionGate(dal.users') < source.indexOf('app.use(express.static('),
      'Bootstrap restriction must precede all static/public and privileged routes');
    await uiContracts(overview.data);
    await inventoryContracts();
    const workflow = YAML.parse(read('.github/workflows/regression.yml'));
    const integration = Object.values(workflow.jobs).flatMap(job => job.steps || [])
      .find(step => step.name === 'Integration suites (site + security)');
    const bootstrap = integration.run.match(/node <<'NODE'\n([^]*?)\nNODE/)?.[1];
    assert(bootstrap, 'Full regression must exercise required first-login rotation before integration suites');
    for (const password of [replacement, 'invalid']) {
      await db.exec('DELETE FROM admin_users');
      env.INITIAL_ADMIN_PASSWORD = initial;
      await users.ensureAdmin();
      const fixtureProcess = { env: { BASE_URL: origin, INITIAL_ADMIN_USERNAME: 'admin',
        INITIAL_ADMIN_PASSWORD: initial, ADMIN_USER: 'ci-admin', ADMIN_PASS: password }, exitCode: 0 };
      const workflowContext = vm.createContext({
        require, fetch, process: fixtureProcess, console: { error() {} },
      });
      await vm.runInContext(bootstrap, workflowContext);
      assert.equal(fixtureProcess.exitCode, password === replacement ? 0 : 1,
        'Workflow bootstrap must observe both successful and rejected credential rotation');
      assert(await users.verifyPassword(password === replacement ? 'ci-admin' : 'admin',
        password === replacement ? replacement : initial));
    }
    console.log('Admin accounts: disposable PostgreSQL migration/seed/rotation, real HTTP sessions, scoped Microsoft save, Users DOM and native form handler controls passed');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

function uiContracts(overview) {
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', textContent: '', innerHTML: '', hidden: true,
      attributes: {}, addEventListener(type, handler) { this[type] = handler; },
      getAttribute(name) { return this.attributes[name]; }, setAttribute(name, value) { this.attributes[name] = value; } });
    return nodes.get(id);
  };
  const context = vm.createContext({
    document: { getElementById: node }, window: { location: { origin: 'https://fixture.example.test' } },
    headers: () => ({}), updateIntegrationStatus() {},
    escapeHtml: value => String(value).replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
    fetch: async () => ({ ok: true, json: async () => overview }),
  });
  vm.runInContext(js.slice(js.indexOf("  document.getElementById('ms-redirect-uri')"), js.indexOf('  async function loadUsers()'))
    + '\n' + shippedFunction('loadUsers'), context);
  assert.equal(node('ms-redirect-uri').textContent, 'https://fixture.example.test/auth-redirect.html');
  const button = node('ms-setup-help-toggle');
  button.click({ currentTarget: button });
  assert.equal(button.attributes['aria-expanded'], 'true');
  assert.equal(node('ms-setup-help').hidden, false);
  button.click({ currentTarget: button });
  assert.equal(node('ms-setup-help').hidden, true);
  assert.match(html.slice(html.indexOf('id="panel-users"')), /Single-page application \(SPA\)/);
  assert.doesNotMatch(html.slice(0, html.indexOf('id="panel-users"')), /id="users-ms-client-id"/);
  assert.doesNotMatch(js, /int-ms-client-id|int-ms-allowed-email/);
  return context.loadUsers().then(() => {
    for (const label of ['fixture-admin', 'primary@example.test', 'linked@example.test']) {
      assert(node('users-list').innerHTML.includes(label), 'Overview must render ' + label);
    }
    assert.equal((node('users-list').innerHTML.match(/class="user-item"/g) || []).length, 3);
    const publicRefresh = read('public/js/app.js').match(/^    async function refreshAuthState\([^]*?^    \}/m)?.[0];
    assert(publicRefresh);
    const redirected = [];
    const publicContext = vm.createContext({
      window: {
        location: { assign: value => redirected.push(value) },
        snfxAuthSession: { check: async () => ({ authenticated: true, mustChangeCredentials: true }) },
      },
      showAuthState: () => { throw new Error('Bootstrap session must not activate public authenticated content'); },
    });
    vm.runInContext(publicRefresh, publicContext);
    return publicContext.refreshAuthState().then(() => assert.deepEqual(redirected, ['/admin/']));
  });
}

async function inventoryContracts() {
  const panels = ['unifi', 'portainer'].map(provider => ({
    dataset: { nativeInventory: provider }, addEventListener(type, handler) { this[type] = handler; },
    querySelectorAll: () => [], setAttribute() {},
  }));
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', checked: false, textContent: '' });
    return nodes.get(id);
  };
  const calls = [];
  const context = vm.createContext({
    document: { querySelectorAll: () => panels, getElementById: node }, headers: () => ({}), AbortSignal,
    window: { confirm: () => true },
    fetch: async (url, options) => {
      calls.push({ url, ...options });
      return { ok: true, json: async () => url.endsWith('/test')
        ? { ok: true, complete: true, count: 10, observedAt: new Date().toISOString() }
        : { provider: url.includes('/unifi') ? 'unifi' : 'portainer',
          revision: 'fixture-revision', origin: 'https://fixture.invalid', configured: true, certificateSha256: '',
          username: 'fixture-reader', site: 'default', secretConfigured: true, owner: 'openclaw-native', mode: 'override' } };
    },
  });
  const begin = js.indexOf('  const nativeInventoryStates');
  const end = js.indexOf('  function updateSearchIntegrationStatus', begin);
  assert(begin > 0 && end > begin, 'exercise the shipped native settings controller');
  vm.runInContext(js.slice(begin, end), context);
  for (const panel of panels) {
    const provider = panel.dataset.nativeInventory;
    const markup = html.match(new RegExp(`<section[^>]+id="int-native-${provider}"[^]*?</section>`))?.[0];
    assert(markup, 'Inventory provider needs a separate section card');
    assert.match(markup, /class="content-block"/);
    assert.match(markup, /class="form-actions"/);
    for (const suffix of ['origin', 'secret', 'pin']) {
      assert.match(markup, new RegExp(`<div class="form-group">\\s*<label for="int-native-${provider}-${suffix}">`));
    }
    for (const action of ['load', 'save', 'test', 'reset']) {
      if (action === 'save') node('int-native-' + provider + '-secret').value = 'fixture-secret';
      await panel.click({ target: { closest: () => ({ dataset: { nativeInventoryAction: action } }) } });
      assert.equal(node('int-native-' + provider + '-secret').value, '');
      const call = calls.at(-1);
      assert.equal(call.method, action === 'load' ? 'GET' : action === 'test' ? 'POST' : 'PUT');
      if (action === 'save') {
        const body = JSON.parse(call.body);
        assert.equal(body.expectedRevision, 'fixture-revision');
        assert.equal(body.values[provider === 'unifi' ? 'password' : 'apiKey'], 'fixture-secret');
        assert.equal(body.clearCredentials, false);
      }
      if (action === 'reset') assert.equal(JSON.parse(call.body).resetToDeployment, true);
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
