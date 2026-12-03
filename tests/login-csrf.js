'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const sessionGuard = require('../lib/sessionGuard');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const source = read('server.js');
const clientSource = read('public/js/authSession.js');
const credentials = { username: 'fixture-admin', password: 'synthetic-offline-password' };

function mount(context, method, route) {
  const start = source.indexOf(`app.${method}('${route}',`);
  const end = source.indexOf('\n});', start);
  assert(start >= 0 && end > start);
  vm.runInContext(source.slice(start, end + 4), context);
}

async function main() {
  const app = express();
  app.set('trust proxy', 'loopback');
  app.use(express.json());
  let secure = true, saveFailure = false, verified = 0, loggedErrors = 0;
  const store = new session.MemoryStore();
  app.use(session({
    store, secret: 'offline-login-session-fixture', resave: false, saveUninitialized: false,
    name: '__snfx_sid', cookie: { secure: false, httpOnly: true, sameSite: 'lax' },
  }));
  app.use((req, _res, next) => {
    req.session.cookie.secure = secure;
    if (saveFailure) req.session.save = callback => callback(new Error('synthetic store unavailable'));
    next();
  });
  const context = vm.createContext({
    app, crypto, Buffer, Date, sessionGuard,
    get SESSION_COOKIE_SECURE() { return secure; },
    require: name => {
      assert.equal(name, './lib/canonicalHost');
      return { CANONICAL_ORIGIN: 'https://secure.example.test' };
    },
    logger: { error() { loggedErrors++; }, security() {} },
    accountSecurity: { passwordFactor: async () => false },
    console: { log() {}, error() {} },
    authLimiter: (_req, _res, next) => next(),
    dal: { users: { async verifyPassword(username, password) {
      verified++;
      return username === credentials.username && password === credentials.password
        ? { id: 'fixture', credential_version: 0, must_change_credentials: false } : null;
    } }, audit: { log() {} } },
    widgetAccountScope: () => 'fixture-scope',
  });
  for (const name of ['ensureSessionState', 'verifyCsrf']) {
    const fn = source.match(new RegExp(`^function ${name}\\([^]*?^\\}`, 'm'));
    assert(fn, name);
    vm.runInContext(fn[0], context);
  }
  mount(context, 'get', '/api/csrf');
  mount(context, 'post', '/api/login');
  mount(context, 'get', '/api/auth/check');
  app.post('/api/auth/microsoft', context.verifyCsrf, (_req, res) => res.status(403).json({ error: 'Microsoft account not allowed' }));
  app.use((error, _req, _res, next) => {
    if (!saveFailure || error.message !== 'synthetic store unavailable') next(error);
  });
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    function browser({ https = true, cookies = true, expireOnce = false, loseAfterLogin = false } = {}) {
      let cookie = '', lastSetCookie = '', expired = false;
      const calls = [], navigations = [];
      const request = async (url, init = {}) => {
        calls.push({ url, method: init.method || 'GET' });
        if (url === '/api/login' && expireOnce && !expired) { cookie = ''; expired = true; }
        const headers = new Headers(init.headers);
        if (cookie && cookies) headers.set('cookie', cookie);
        if (https) headers.set('x-forwarded-proto', 'https');
        const response = await fetch(origin + url, { ...init, headers });
        const nextCookie = response.headers.get('set-cookie');
        if (nextCookie) lastSetCookie = nextCookie;
        if (nextCookie && cookies) cookie = nextCookie.split(';')[0];
        if (url === '/api/login' && response.ok && loseAfterLogin) cookie = '';
        return response;
      };
      const window = { location: {
        protocol: https ? 'https:' : 'http:', pathname: '/admin/', search: '', hash: '',
        assign: url => navigations.push(url),
      } };
      vm.runInNewContext(clientSource, { window, fetch: request, URL, Promise, Error });
      return { api: window.snfxAuthSession, request, calls, navigations, cookie: () => cookie, setCookie: () => lastSetCookie };
    }

    const insecure = browser({ https: false });
    const before = verified;
    await assert.rejects(insecure.api.signIn('/api/login', credentials), /requires HTTPS/);
    assert.equal(verified, before, 'HTTP does not attempt password verification');
    assert.equal(insecure.calls.length, 1, 'HTTP never posts credentials');
    assert.deepEqual(insecure.navigations, ['https://secure.example.test/admin/']);
    const blocked = await insecure.request('/api/csrf');
    assert.equal(blocked.status, 409);
    assert.equal(blocked.headers.get('set-cookie'), null);
    assert.equal((await blocked.json()).token, undefined);
    assert.match(blocked.headers.get('cache-control'), /no-store/);

    const normal = browser();
    const [first, second] = await Promise.all([normal.api.csrf(), normal.api.csrf()]);
    assert.equal(first, second);
    assert.equal(normal.calls.length, 1, 'Concurrent bootstrap shares one session creation');
    for (const attribute of ['Secure', 'HttpOnly', 'SameSite=Lax']) {
      assert(normal.setCookie().includes(attribute), attribute + ' cookie protection is retained');
    }
    const sessionBefore = normal.cookie();
    const pending = normal.api.signIn('/api/login', credentials);
    await assert.rejects(normal.api.signIn('/api/auth/microsoft', { idToken: 'offline-fixture' }), /already in progress/);
    const login = await pending;
    assert.equal(login.status, 200);
    assert.notEqual(normal.cookie(), sessionBefore, 'Login still regenerates the session ID');
    assert.equal(normal.calls.filter(call => call.url === '/api/login').length, 1);
    assert.equal((await (await normal.request('/api/auth/check')).json()).authenticated, true);

    const stale = browser({ expireOnce: true });
    const beforeStale = verified;
    assert.equal((await stale.api.signIn('/api/login', credentials)).status, 200);
    assert.equal(stale.calls.filter(call => call.url === '/api/login').length, 2);
    assert.equal(verified - beforeStale, 1, 'Rejected CSRF never reaches credential verification');

    const disabled = browser({ cookies: false });
    await assert.rejects(disabled.api.signIn('/api/login', credentials), /Allow cookies/);
    assert.equal(disabled.calls.filter(call => call.url === '/api/login').length, 2, 'Retry is bounded');
    const lost = browser({ loseAfterLogin: true });
    await assert.rejects(lost.api.signIn('/api/login', credentials), /no authenticated session was found/);
    assert.equal(lost.calls.filter(call => call.url === '/api/login').length, 1, 'Never replay a successful login');

    await new Promise((resolve, reject) => store.all((error, sessions) => {
      if (error) return reject(error);
      const authenticated = Object.entries(sessions).filter(([, value]) => value.authenticated);
      assert(authenticated.length > 0, 'Expiry control must start with authenticated stored sessions');
      Promise.all(authenticated.map(([id, value]) => new Promise((done, fail) => {
        value.createdAt = Date.now() - sessionGuard.MAX_SESSION_AGE_MS - 1000;
        store.set(id, value, error => error ? fail(error) : done());
      }))).then(resolve, reject);
    }));
    const expired = await normal.request('/api/auth/check');
    assert.equal(expired.status, 200, 'Absolute expiry returns a verdict, not a destroyed-session dereference');
    assert.deepEqual(await expired.json(), {
      authenticated: false, mustChangeCredentials: false, accountScope: null,
    });

    const invalid = browser();
    assert.equal((await invalid.api.signIn('/api/login', { ...credentials, password: 'wrong' })).status, 401);
    assert.equal(invalid.calls.filter(call => call.url === '/api/login').length, 1, 'Never retry bad credentials');
    const denied = browser();
    assert.equal((await denied.api.signIn('/api/auth/microsoft', { idToken: 'offline-fixture' })).status, 403);
    assert.equal(denied.calls.filter(call => call.url === '/api/auth/microsoft').length, 1, 'Never retry an authorization rejection');
    await assert.rejects(denied.api.signIn('https://other.example.test', credentials), /Unsupported/);

    const attack = browser();
    await attack.api.csrf();
    for (const token of ['', 'forged-token']) {
      const response = await attack.request('/api/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify(credentials),
      });
      assert.equal(response.status, 403, 'Missing/forged tokens remain rejected');
    }
    saveFailure = true;
    await assert.rejects(browser().api.csrf(), /Could not initialize/);
    assert.equal(loggedErrors, 1, 'Persistence failure is logged and never returns a token');
    saveFailure = false;
    secure = false;
    assert.equal((await browser({ https: false }).api.signIn('/api/login', credentials)).status, 200,
      'Explicit local HTTP bootstrap is preserved');

    for (const [htmlPath, jsPath] of [['public/index.html', 'public/js/app.js'], ['public/admin/index.html', 'public/js/admin.js']]) {
      const html = read(htmlPath), js = read(jsPath);
      assert(html.indexOf('/js/authSession.js?v=') < html.indexOf('/' + jsPath.slice(7) + '?v='));
      for (const endpoint of ['/api/login', '/api/auth/microsoft']) {
        assert(js.includes(`window.snfxAuthSession.signIn('${endpoint}'`), jsPath + ' uses shared sign-in boundary');
        assert(!js.includes(`fetch('${endpoint}'`), jsPath + ' has no stale-token login bypass');
      }
      assert(js.includes('window.snfxAuthSession.csrf()'), jsPath + ' shares bootstrap single-flight');
    }
    const frost = read('public/frost/index.html');
    assert(frost.indexOf('/js/authSession.js?v=') < frost.indexOf('/js/app.js?v='));
    console.log('Login CSRF: transport, persistence, freshness, concurrency, retry and rejection controls passed');
  } finally {
    store.clear();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
