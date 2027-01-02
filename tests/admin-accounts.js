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
    await calendarRefusalDiagnostics(db, users, dalContext.module.exports.audit);
    await legacyMicrosoftOwner();
    console.log('Admin accounts: disposable PostgreSQL migration/seed/rotation, real HTTP sessions, scoped Microsoft save, Users DOM and native form handler controls passed');
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

async function legacyMicrosoftOwner() {
  const { verifyOwnerAccount } = require('../lib/ownerAccount');
  const { microsoftWidgetOwner } = require('../lib/widgetLayout');
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE admin_users (id uuid PRIMARY KEY, username text, role text,
      credential_version integer, must_change_credentials boolean, allowed_emails jsonb DEFAULT '[]');
      CREATE TABLE user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);`);
    await db.exec(read('migrate/006_instance_settings.sql'));
    const settings = { integrations: { msClientId: 'fixture-client', msAllowedEmail: 'global@example.test' } };
    await db.query("INSERT INTO instance_settings(scope,setting_key,value) VALUES ('system','settings',$1)",
      [JSON.stringify(settings)]);
    await db.exec("UPDATE instance_settings SET updated_at=clock_timestamp() - interval '1 second'");
    const identity = { issuer: 'https://issuer.example.test', subject: 'legacy-subject' };
    const session = { authenticated: true, username: 'global@example.test',
      userId: microsoftWidgetOwner({ iss: identity.issuer, sub: identity.subject }),
      microsoftIdentity: identity, createdAt: Date.now() };
    await db.query("INSERT INTO user_sessions VALUES ('legacy-session',$1,clock_timestamp() + interval '1 hour')",
      [JSON.stringify(session)]);
    const oldSession = { ...session, createdAt: session.createdAt - 3000 };
    await db.query("INSERT INTO user_sessions VALUES ('old-session',$1,clock_timestamp() + interval '1 hour')",
      [JSON.stringify(oldSession)]);
    await db.exec(read('migrate/021_microsoft_owner_identity.sql'));
    const verify = (current = session, sessionId = 'legacy-session') =>
      verifyOwnerAccount(db, { session: current, sessionId });
    const owner = await verify();
    assert.equal(owner.username, session.username);
    assert.equal(owner.credentialVersion, 1);
    assert.equal((await verify()).id, owner.id, 'Existing sessions have a stable independent owner identity');
    await assert.rejects(verify(session, 'missing-session'), { ownerReason: 'session-row-missing' });
    await assert.rejects(verify({ ...session, mustChangeCredentials: true }),
      { ownerReason: 'must-change-credentials' });
    await assert.rejects(verify({ ...session, createdAt: 1 }), { ownerReason: 'session-stale' });
    await assert.rejects(verify({ ...session, microsoftIdentity: { ...identity, subject: 'other' } }),
      { ownerReason: 'session-stale' });
    await assert.rejects(verify(oldSession, 'old-session'), { ownerReason: 'credential-version' },
      'A legacy session is refused when settings may have changed since login');
    await db.query(`UPDATE instance_settings SET updated_at=to_timestamp($1 / 1000.0)
      WHERE scope='system' AND setting_key='settings'`, [session.createdAt + 1000]);
    assert.equal((await verify()).id, owner.id,
      'Unrelated settings saves do not invalidate an enrolled legacy session');
    await db.query(`INSERT INTO admin_users(id,username,allowed_emails)
      VALUES ('00000000-0000-4000-8000-000000000001','other',$1)`,
    [JSON.stringify([{ email: session.username }])]);
    await assert.rejects(verify(), { ownerReason: 'credential-version' });
    await db.exec("DELETE FROM admin_users WHERE username='other'");
    await assert.rejects(verify(), { ownerReason: 'credential-version' });
    const generation = (await db.query('SELECT generation FROM microsoft_owner_auth_generation')).rows[0].generation;
    await db.exec(read('migrate/021_microsoft_owner_identity.sql'));
    assert.equal((await db.query('SELECT generation FROM microsoft_owner_auth_generation')).rows[0].generation,
      generation, 'Reapplying the migration never resets the authorization generation');
    const renewed = { ...session, createdAt: Date.now(), microsoftOwnerGeneration: generation };
    await db.query("UPDATE user_sessions SET sess=$1 WHERE sid='legacy-session'", [JSON.stringify(renewed)]);
    assert.equal((await verify(renewed)).id, owner.id);
  } finally { await db.close(); }
}

// Runs the shipped approval middleware, Microsoft login, Admin log/audit APIs and panel renderers.
async function calendarRefusalDiagnostics(db, users, audit) {
  await db.exec(`DELETE FROM admin_users; DELETE FROM audit_log;
    CREATE TABLE IF NOT EXISTS user_sessions (sid text PRIMARY KEY, sess json NOT NULL, expire timestamp NOT NULL);
    CREATE TABLE logs (id serial PRIMARY KEY, level text, category text, message text, metadata jsonb, ip text,
      created_at timestamptz DEFAULT now());`);
  await db.exec(read('migrate/006_instance_settings.sql'));
  await db.exec(read('migrate/021_microsoft_owner_identity.sql'));
  const microsoftSettings = { integrations: { msClientId: '11111111-2222-3333-4444-555555555555',
    msAllowedEmail: 'global@example.test' } };
  await db.query("INSERT INTO instance_settings(scope,setting_key,value) VALUES ('system','settings',$1)",
    [JSON.stringify(microsoftSettings)]);
  await users.createUser('diag-admin', replacement);
  await users.createUser('diag-linked', replacement);
  await users.addAllowedEmail('diag-linked', 'linked@example.test');
  await db.query("UPDATE admin_users SET credential_version=4 WHERE username='diag-linked'");
  assert.equal((await users.getLinkedAdmin('linked@example.test')).credential_version, 4);
  assert.equal(await users.getLinkedAdmin('unlinked@example.test'), null);
  await users.addAllowedEmail('diag-admin', 'linked@example.test');
  assert.equal(await users.getLinkedAdmin('linked@example.test'), null, 'Ambiguous links are refused');
  await db.query("UPDATE admin_users SET allowed_emails='[]' WHERE username='diag-admin'");
  await db.query("INSERT INTO audit_log(username, action) VALUES ('Linked@Example.test','fixture.email-era'), ('diag-linked','fixture.local'), ('stranger@example.test','fixture.stranger')");
  const auditRows = (await audit.list({ limit: 50 })).entries;
  assert.deepEqual(auditRows.map(row => row.username).sort(), ['diag-linked', 'diag-linked', 'stranger@example.test'],
    'an email-era audit entry is shown under the linked account');
  assert.equal(auditRows.find(row => row.action === 'fixture.email-era').recorded_username, 'Linked@Example.test');
  assert.equal((await audit.list({ username: 'diag-linked' })).total, 2, 'filtering by the account includes its linked login');
  assert.equal((await audit.list({ username: 'linked@example.test' })).total, 1);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_log WHERE username='Linked@Example.test'")).rows[0].n, 1,
    'the stored audit row is not rewritten');
  await db.query("DELETE FROM audit_log");
  const query = (sql, args) => db.query(sql, args);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const writes = [];
  const log = (level, category, message, metadata) => writes.push(query(
    'INSERT INTO logs(level,category,message,metadata) VALUES($1,$2,$3,$4)',
    [level, category, message, JSON.stringify(metadata || {})]));
  const app = express();
  app.use(express.json());
  app.use(session({ secret: 'synthetic-offline-session-secret', resave: false, saveUninitialized: false }));
  app.get('/api/csrf', (req, res) => { req.session.csrfToken ||= 'fixture-csrf'; res.json({ token: req.session.csrfToken }); });
  app.get('/fixture/whoami', (req, res) => res.json({ username: req.session.username, userId: req.session.userId,
    method: req.session.microsoftIdentity ? 'microsoft' : 'local' }));
  app.get('/fixture/persist', async (req, res) => {
    await query(`INSERT INTO user_sessions VALUES($1,$2,clock_timestamp() + interval '1 hour')
      ON CONFLICT (sid) DO UPDATE SET sess=excluded.sess`, [req.sessionID, JSON.stringify(req.session)]);
    res.json({});
  });
  const conversationId = require('node:crypto').randomUUID();
  const context = vm.createContext({
    app, Buffer, Date, Promise, console: { log() {}, error() {} }, process: { env: {} },
    require: createRequire(path.join(root, 'server.js')), crypto: require('node:crypto'), sessionGuard,
    createAccountSessionGate, createAdministratorGuard: require('../lib/platformUpdates').createAdministratorGuard,
    microsoftOwnerGeneration: require('../lib/ownerAccount').microsoftOwnerGeneration,
    CSRF_SAFE_METHODS: new Set(['GET', 'HEAD', 'OPTIONS']), getMicrosoftAuthConfig,
    isMicrosoftEmailAllowed: require('../lib/microsoftAuth').isMicrosoftEmailAllowed,
    microsoftWidgetOwner: require('../lib/widgetLayout').microsoftWidgetOwner,
    verifyMsIdToken: async token => ({ sub: token.startsWith('other:') ? 'other-subject' : 'fixture-subject',
      iss: 'https://issuer.example.test', email: token.replace(/^other:/, '') }),
    readJSON: () => microsoftSettings,
    dal: { users, audit, getPool: () => pool },
    logger: { isReady: true, voiceTextRetentionDays: 30,
      warn: (category, message, meta) => log('warn', category, message, meta),
      error: (category, message, meta) => log('error', category, message, meta),
      security: (level, message, meta) => log(level, 'security', message, meta) },
    accountSecurity: { passwordFactor: async () => false }, authLimiter: (_req, _res, next) => next(),
    requireAuth: sessionGuard.requireAuth, communicationCalendarService: {},
    nativeConversations: { get: async (_owner, id) => ({ id, messages: [{ role: 'user', id: 't', content: 'Hello' }] }) },
    productModules: { isEnabled: () => true }, frostEnabledWidgetIds: () => ['calendar'],
  });
  const between = (from, to) => {
    const start = source.indexOf(from), end = source.indexOf(to, start);
    assert(start >= 0 && end > start, 'Missing server source ' + from);
    return source.slice(start, end);
  };
  vm.runInContext(between('function verifyCsrfUnsafe(', 'function verifyCsrf(')
    + between('function verifyCsrf(', '\n}') + '\n}', context);
  vm.runInContext(between('// Reason codes go to the audit log', 'function ensureSessionState'), context);
  vm.runInContext(between('app.use(createAccountSessionGate(dal.users, {', '\n}));') + '\n}));', context);
  mount(context, 'post', '/api/login');
  mount(context, 'post', '/api/auth/microsoft');
  vm.runInContext(between('const calendarApprovalAuth', 'const communicationTodoService'), context);
  mount(context, 'get', '/api/admin/logs');
  mount(context, 'get', '/api/admin/audit');
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const client = async () => {
    let cookie = '';
    const request = async (url, body, csrf = 'fixture-csrf') => {
      const response = await fetch(origin + url, { method: body ? 'POST' : 'GET',
        headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': csrf },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie;
      return { status: response.status, data: await response.json() };
    };
    await request('/api/csrf');
    return request;
  };
  const signIn = async (username, persist = true) => {
    const request = await client();
    assert.equal((await request('/api/login', { username, password: replacement })).status, 200);
    if (persist) await request('/fixture/persist');
    return request;
  };
  // The session cookie name is production's; the shipped auth hook only records requests carrying it.
  const originalCookieCheck = sessionGuard.requestHasCookie;
  context.sessionGuard = { ...sessionGuard, requestHasCookie: req => originalCookieCheck(req, 'connect.sid') };
  const setUser = (column, value, username = 'diag-admin') =>
    query(`UPDATE admin_users SET ${column}=$1 WHERE username=$2`, [value, username]);
  const refused = async (request, status, reason, csrf) => {
    await query('DELETE FROM logs'); await query('DELETE FROM audit_log');
    const response = await request('/api/frost/calendar/approval/context', { conversationId }, csrf);
    assert.equal(response.status, status, reason);
    assert.doesNotMatch(JSON.stringify(response.data), /session-stale|credential-version|session-row|must-change-credentials/);
    await new Promise(resolve => setTimeout(resolve, 50));
    await Promise.all(writes);
  };
  try {
    const admin = await signIn('diag-admin');
    const viewer = await signIn('diag-admin');
    const panels = async reason => {
      const logs = await admin('/api/admin/logs');
      assert(logs.data.entries.some(entry => entry.message === 'Frost Calendar approval refused: ' + reason), reason);
      const trail = await admin('/api/admin/audit?action=frost.widget.approval.refused');
      assert(trail.data.entries.some(entry => entry.details.reason === reason), reason);
      const nodes = new Map();
      const node = id => {
        if (!nodes.has(id)) nodes.set(id, { value: '', innerHTML: '', querySelectorAll: () => [] });
        return nodes.get(id);
      };
      const view = vm.createContext({
        document: { getElementById: node }, URLSearchParams, console, logsPage: 0, auditPage: 0,
        LOGS_PER_PAGE: 100, AUDIT_PER_PAGE: 100, escapeHtml: value => String(value).replaceAll('<', '&lt;'),
        window: { SNFXTime: { dateTime: String } },
        fetch: async url => ({ json: async () => url.startsWith('/api/admin/logs') ? logs.data : trail.data }),
      });
      vm.runInContext(shippedFunction('loadLogs') + '\n' + shippedFunction('loadAudit'), view);
      await view.loadLogs(); await view.loadAudit();
      assert(node('logs-tbody').innerHTML.includes(reason), 'Logs panel shows ' + reason);
      assert(node('audit-tbody').innerHTML.includes(reason), 'Audit panel shows ' + reason);
    };

    await refused(await client(), 401, 'session-stale'); await panels('session-stale');
    await refused(admin, 403, 'csrf', 'wrong'); await panels('csrf');
    await refused(await signIn('diag-admin', false), 403, 'session-row-missing'); await panels('session-row-missing');
    await setUser('role', 'viewer');
    assert.equal((await viewer('/api/frost/calendar/approval/context', { conversationId })).status, 200,
      'An authenticated active account is an owner regardless of its role');
    await setUser('role', 'admin');
    await setUser('must_change_credentials', true);
    await refused(viewer, 403, 'must-change-credentials');
    await setUser('must_change_credentials', false); await panels('must-change-credentials');
    await setUser('credential_version', 1);
    await refused(viewer, 401, 'credential-version');
    await setUser('credential_version', 0);
    const reader = await signIn('diag-admin');
    const admin2Logs = await reader('/api/admin/logs');
    assert(admin2Logs.data.entries.some(entry => entry.message.endsWith(': credential-version')));

    const globalMicrosoft = await client();
    assert.equal((await globalMicrosoft('/api/auth/microsoft', { idToken: 'global@example.test' })).status, 200);
    await globalMicrosoft('/fixture/persist');
    assert.equal((await globalMicrosoft('/api/frost/calendar/approval/context', { conversationId })).status, 200,
      'A globally allowed Microsoft account can access calendar approval');
    const changedSettings = { integrations: { ...microsoftSettings.integrations, msAllowedEmail: 'other@example.test' } };
    await db.query("UPDATE instance_settings SET value=$1 WHERE scope='system' AND setting_key='settings'",
      [JSON.stringify(changedSettings)]);
    assert.equal((await globalMicrosoft('/api/frost/calendar/approval/context', { conversationId })).status, 403,
      'Revoking the Microsoft authorization refuses the existing session');
    await db.query("UPDATE instance_settings SET value=$1 WHERE scope='system' AND setting_key='settings'",
      [JSON.stringify(microsoftSettings)]);
    assert.equal((await globalMicrosoft('/api/frost/calendar/approval/context', { conversationId })).status, 403,
      'Restoring the allowlist does not revive the old session');
    const renewedMicrosoft = await client();
    assert.equal((await renewedMicrosoft('/api/auth/microsoft', { idToken: 'global@example.test' })).status, 200);
    await renewedMicrosoft('/fixture/persist');
    assert.equal((await renewedMicrosoft('/api/frost/calendar/approval/context', { conversationId })).status, 200,
      'A new authorized session uses the current generation');

    const microsoftSession = async () => {
      const request = await client();
      assert.equal((await request('/api/auth/microsoft', { idToken: 'linked@example.test' })).status, 200);
      await request('/fixture/persist');
      return request;
    };
    let microsoft = await microsoftSession();
    const context200 = () => microsoft('/api/frost/calendar/approval/context', { conversationId });
    assert.equal((await context200()).status, 200, 'linked Microsoft session is an owner');
    for (const [column, value, restore, reason] of [['credential_version', 5, 4, 'credential-version'],
      ['must_change_credentials', true, false, 'must-change-credentials']]) {
      await setUser(column, value, 'diag-linked');
      await refused(microsoft, reason === 'credential-version' ? 401 : 403, reason);
      assert((await reader('/api/admin/logs')).data.entries.some(entry => entry.message.endsWith(': ' + reason)));
      await setUser(column, restore, 'diag-linked');
      microsoft = await microsoftSession();
    }
    const whoami = async request => (await request('/fixture/whoami')).data;
    const local = await signIn('diag-linked');
    assert.equal((await whoami(microsoft)).username, 'diag-linked', 'Microsoft login acts as its account');
    assert.deepEqual({ ...(await whoami(microsoft)), method: '' }, { ...(await whoami(local)), method: '' },
      'Local and linked Microsoft logins share one principal');
    const conversations = async request => JSON.stringify((await request('/api/frost/calendar/approval/context', { conversationId })).status);
    assert.equal(await conversations(microsoft), await conversations(local));
    const stranger = await client();
    assert.equal((await stranger('/api/auth/microsoft', { idToken: 'stranger@example.test' })).status, 403,
      'A Microsoft account that is neither linked nor the global owner is refused');
    await users.removeAllowedEmail('diag-linked', 'linked@example.test');
    assert([401, 403].includes((await context200()).status), 'Unlinking revokes the Microsoft session');
    await users.addAllowedEmail('diag-linked', 'linked@example.test');
    await query(`UPDATE admin_users SET allowed_emails = jsonb_set(allowed_emails, '{0,microsoftIssuer}', '"https://issuer.example.test"')
      WHERE username='diag-linked'`);
    await query(`UPDATE admin_users SET allowed_emails = jsonb_set(allowed_emails, '{0,microsoftSubject}', '"fixture-subject"')
      WHERE username='diag-linked'`);
    assert.equal((await (await client())('/api/auth/microsoft', { idToken: 'linked@example.test' })).status, 200,
      'The bound Microsoft id signs in');
    assert.equal((await (await client())('/api/auth/microsoft', { idToken: 'other:linked@example.test' })).status, 403,
      'The same email with a different Microsoft id is refused');

    await db.exec('ALTER TABLE audit_log RENAME TO audit_log_offline');
    try {
      await query('DELETE FROM logs');
      assert.equal((await reader('/api/frost/calendar/approval/context', { conversationId }, 'wrong')).status, 403);
      await new Promise(resolve => setTimeout(resolve, 50));
      await Promise.all(writes);
      const failure = await query("SELECT message FROM logs WHERE level='error'");
      assert.deepEqual(failure.rows.map(row => row.message), ['Frost Calendar approval refusal audit write failed: csrf']);
    } finally { await db.exec('ALTER TABLE audit_log_offline RENAME TO audit_log'); }
  } finally { await new Promise(resolve => server.close(resolve)); }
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
