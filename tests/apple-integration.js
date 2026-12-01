'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createCommunicationAccounts, createAccountsRouter, CONSUMER_TENANT } = require('../lib/communicationAccounts');
const { createAppleAuthRouter, createOidcVerifier, createAppleClientSecret, sanitizeAppleAuth,
  getPublicAppleAuthSettings, createAppleSessionGate, linkAppleIdentity } = require('../lib/appleAuth');
const { createAppleCalendarClient, createAppleCalendarAdapter, icloudUrl, parseMultistatus, projectEvents } = require('../lib/communicationAppleCalendar');
const ICAL = require('ical.js');

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const jwk = { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'fixture-key', alg: 'RS256', use: 'sig' };
const NOW = 1800000000000;
const issuer = 'https://appleid.apple.com';
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function jwt(claims, header = {}) {
  const body = b64({ alg: 'RS256', kid: jwk.kid, ...header }) + '.' + b64(claims);
  return body + '.' + crypto.sign('RSA-SHA256', Buffer.from(body), rsa.privateKey).toString('base64url');
}
const claims = extra => ({ iss: issuer, sub: 'apple-subject', aud: 'example.athena.web',
  iat: NOW / 1000, exp: NOW / 1000 + 300, nonce: 'nonce-fixture', ...extra });
const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const missingNetwork = async url => { throw new Error('Unexpected provider request: ' + url); };

function fixtureHub(fetchImpl = missingNetwork, options = {}) {
  const key = crypto.randomBytes(32);
  let stored = null;
  const cipher = {
    encrypt(raw) {
      const iv = crypto.randomBytes(12), enc = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([enc.update(raw, 'utf8'), enc.final()]);
      return `enc:${iv.toString('hex')}:${enc.getAuthTag().toString('hex')}:${body.toString('hex')}`;
    },
    decrypt(value) {
      const [, iv, tag, body] = value.split(':');
      const dec = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'hex'));
      dec.setAuthTag(Buffer.from(tag, 'hex'));
      return Buffer.concat([dec.update(Buffer.from(body, 'hex')), dec.final()]).toString('utf8');
    },
    isEncrypted: value => typeof value === 'string' && value.startsWith('enc:'),
  };
  const repository = {
    async get(scope, setting) {
      assert.equal(scope, 'secrets'); assert.equal(setting, 'communicationAccounts');
      return stored === null ? null : structuredClone(stored);
    },
    async set(_scope, _setting, value) { stored = structuredClone(value); return value; },
  };
  let now = NOW;
  const hub = createCommunicationAccounts({ repository, crypto: cipher, fetchImpl,
    canonicalOrigin: 'https://athena.example', now: () => now, ...options });
  return { hub, persisted: () => stored, decrypted: () => stored && JSON.parse(cipher.decrypt(stored.ciphertext)),
    setNow: value => { now = value; } };
}
const appleInput = { label: 'Fixture iCloud', capabilities: ['calendar', 'contacts', 'mail'],
  apple: { username: 'fixture@icloud.com', password: 'aaaa-bbbb-cccc-dddd' } };
const appleConfig = { enabled: true, clientId: 'example.athena.web', teamId: 'ABCDEFGHIJ', keyId: 'KLMNOPQRST',
  privateKey: ec.privateKey.export({ type: 'pkcs8', format: 'pem' }), redirectUri: 'https://athena.example/api/auth/apple/callback' };

test('missing or unsuitable OAuth origins preserve non-OAuth accounts and reject browser consent before network access', async () => {
  for (const canonicalOrigin of [undefined, '', 'not-an-origin', 'http://athena.example', 'https://athena.example/path']) {
    const { hub } = fixtureHub(undefined, { canonicalOrigin });
    const status = await hub.status();
    assert.equal(status.providers.google.oauthOriginConfigured, false);
    assert.equal(status.providers.google.redirectUri, '');
    assert.match(status.providers.google.oauthOriginError, /Browser OAuth requires/);
    await hub.saveApple(appleInput);
    assert.equal((await hub.list()).length, 1);
    await hub.configure('google', { clientId: 'fixture.apps.googleusercontent.com', clientSecret: 'fixture-secret' });
    await assert.rejects(hub.beginOAuth('google', { capabilities: ['calendar'] }),
      { code: 'provider-oauth-origin-not-configured' });
  }
});

test('Apple client secret is ES256 P-256, short-lived, and bound to Services ID and Apple', () => {
  const token = createAppleClientSecret(appleConfig, NOW);
  const [head, body, signature] = token.split('.');
  assert.equal(JSON.parse(Buffer.from(head, 'base64url')).alg, 'ES256');
  const values = JSON.parse(Buffer.from(body, 'base64url'));
  assert.equal(values.iss, appleConfig.teamId);
  assert.equal(values.sub, appleConfig.clientId);
  assert.equal(values.aud, issuer);
  assert.equal(values.exp - values.iat, 300);
  assert.equal(crypto.verify('sha256', Buffer.from(head + '.' + body),
    { key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')), true);
  assert.throws(() => createAppleClientSecret({ ...appleConfig, privateKey: rsa.privateKey.export({ format: 'pem', type: 'pkcs8' }) }, NOW));
});

test('OIDC verifies signature and mandatory nonce, issuer, audience, expiry and signing algorithm', async () => {
  let requests = 0;
  const verify = createOidcVerifier({ fetchImpl: async () => { requests++; return json({ keys: [jwk] }); }, now: () => NOW });
  const options = { audience: appleConfig.clientId, issuer, jwksUri: issuer + '/auth/keys', nonce: 'nonce-fixture' };
  assert.equal((await verify(jwt(claims()), options)).sub, 'apple-subject');
  for (const extra of [{ nonce: 'wrong' }, { iss: 'https://evil.example' }, { aud: ['example.athena.web', 'evil'] },
    { exp: NOW / 1000 }, { exp: undefined }, { iat: undefined }, { iat: NOW / 1000 + 120 }, { sub: '' }]) {
    await assert.rejects(verify(jwt(claims(extra)), options));
  }
  await assert.rejects(verify(jwt(claims(), { alg: 'HS256' }), options));
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const parts = jwt(claims()).split('.');
  parts[2] = crypto.sign('sha256', Buffer.from(parts[0] + '.' + parts[1]), other.privateKey).toString('base64url');
  await assert.rejects(verify(parts.join('.'), options));
  assert.equal(requests, 1, 'cached keys do not bypass cryptographic or claim checks');
});

test('Apple auth config cannot silently enable incomplete config or expose private key', () => {
  const integrations = sanitizeAppleAuth({}, { appleEnabled: true, appleClientId: appleConfig.clientId,
    appleTeamId: appleConfig.teamId, appleKeyId: appleConfig.keyId, applePrivateKey: appleConfig.privateKey,
    appleRedirectUri: appleConfig.redirectUri });
  assert.deepEqual(getPublicAppleAuthSettings({ integrations }), { appleEnabled: true });
  assert.deepEqual(getPublicAppleAuthSettings({ integrations: {} }), { appleEnabled: false });
  assert.throws(() => sanitizeAppleAuth({}, { appleEnabled: true }));
  assert.throws(() => sanitizeAppleAuth({}, { appleAccountLinks: [{ subject: 'same', username: 'a' }, { subject: 'same', username: 'b' }] }));
});

test('hub persists only encrypted secrets and returns strict public projections', async () => {
  const { hub, persisted } = fixtureHub();
  await hub.saveApple(appleInput);
  const publicAccounts = await hub.list();
  assert.equal(publicAccounts.length, 1);
  assert.deepEqual(Object.keys(publicAccounts[0]).sort(), ['capabilities', 'id', 'label', 'provider']);
  const storage = JSON.stringify(persisted());
  for (const secret of ['fixture@icloud.com', 'aaaa-bbbb-cccc-dddd']) assert.equal(storage.includes(secret), false);
  const status = JSON.stringify(await hub.status());
  assert.equal(status.includes(appleInput.apple.password), false);
  const value = await hub.withAccount(publicAccounts[0].id, 'contacts', account => account.apple.password);
  assert.equal(value, appleInput.apple.password);
  await assert.rejects(hub.withAccount(publicAccounts[0].id, 'todo', () => assert.fail('must not invoke callback')));
});

test('reuse discovery preserves existing Athena Microsoft app when optional native discovery fails safely', async () => {
  const { hub, decrypted } = fixtureHub(missingNetwork, {
    getSettings: () => ({ integrations: { msClientId: '11111111-2222-4333-8444-555555555555' } }),
    getReusableApplications: async () => { throw new Error('fixture-private-discovery-error'); },
  });
  const status = await hub.status();
  assert.equal(status.providers.microsoft.reuseDiscovery, 'partial');
  assert.equal(status.providers.google.reuseDiscovery, 'unavailable');
  const source = status.providers.microsoft.reusableApplications[0];
  assert.equal(source.sourceId, 'athena-microsoft-signin');
  assert.equal(source.flow, 'device-code');
  assert.equal(source.usable, true);
  assert.equal(source.clientSecretConfigured, false);
  assert.equal(JSON.stringify(status).includes('fixture-private-discovery-error'), false);
  await hub.configure('microsoft', { sourceId: source.sourceId });
  assert.equal(decrypted().providers.microsoft.sourceId, source.sourceId);
  assert.equal(decrypted().providers.microsoft.clientSecret, undefined);
  assert.deepEqual(decrypted().accounts, []);
});

test('reused web applications resolve live secret references without copying them into the account store', async () => {
  let secret = 'fixture-source-web-secret';
  let present = true;
  const { hub, decrypted } = fixtureHub(missingNetwork, {
    getReusableApplications: async provider => provider === 'google' && present ? [{
      sourceId: 'existing-google-web', label: 'Existing fixture web client', source: 'Supported fixture configuration',
      clientId: 'fixture.apps.googleusercontent.com', clientSecret: secret, flow: 'authorization-code',
    }] : [],
  });
  await hub.configure('google', { sourceId: 'existing-google-web' });
  assert.equal(decrypted().providers.google.sourceId, 'existing-google-web');
  assert.equal(decrypted().providers.google.clientSecret, undefined);
  assert.equal(JSON.stringify(decrypted()).includes(secret), false);
  assert.equal(JSON.stringify(await hub.status()).includes(secret), false);
  const { pending } = await hub.beginOAuth('google', { capabilities: ['calendar'] });
  secret = 'fixture-rotated-source-secret';
  await assert.rejects(hub.completeOAuth('google', pending, { state: pending.state, code: 'fixture-code' }),
    error => error.code === 'provider-settings-changed');
  present = false;
  await assert.rejects(hub.beginOAuth('google', { capabilities: ['calendar'] }),
    error => error.code === 'existing-oauth-application-source-unavailable');
  assert.equal(decrypted().providers.google.clientSecret, undefined);
});

test('Microsoft reused public app device consent handles pending/slowdown and verifies personal identity without a secret', async () => {
  const clientId = '11111111-2222-4333-8444-555555555555';
  let currentClientId = clientId;
  let mode = 'pending', polls = 0, refreshes = 0;
  const fixture = fixtureHub(async (url, options) => {
    if (url.endsWith('/discovery/v2.0/keys')) return json({ keys: [jwk] });
    const body = options.body;
    assert.equal(body.get('client_id'), clientId);
    assert.equal(body.has('client_secret'), false);
    if (url.endsWith('/devicecode')) {
      assert.equal(body.get('scope').includes('Mail.ReadWrite'), true);
      return json({ device_code: 'fixture-device-code-secret', user_code: 'ABCD-EFGH',
        verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900, interval: 5 });
    }
    assert.equal(url, 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token');
    if (body.get('grant_type') === 'refresh_token') {
      refreshes++;
      return json({ access_token: 'fixture-refreshed-device-access', refresh_token: 'fixture-refreshed-device-refresh',
        scope: 'Mail.ReadWrite Mail.Send', expires_in: 3600, token_type: 'Bearer' });
    }
    assert.equal(body.get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code');
    assert.equal(body.get('device_code'), 'fixture-device-code-secret');
    polls++;
    if (mode !== 'complete') return new Response(JSON.stringify({
      error: mode === 'pending' ? 'authorization_pending' : 'slow_down',
    }), { status: 400 });
    return json({ access_token: 'fixture-device-access', refresh_token: 'fixture-device-refresh',
      scope: 'Mail.ReadWrite Mail.Send', expires_in: 3600, token_type: 'Bearer',
      id_token: jwt(claims({ iss: `https://login.microsoftonline.com/${CONSUMER_TENANT}/v2.0`,
        aud: clientId, tid: CONSUMER_TENANT, sub: 'fixture-personal-subject', nonce: undefined })) });
  }, { canonicalOrigin: '', getSettings: () => ({ integrations: { msClientId: currentClientId } }) });
  const { hub } = fixture;
  assert.equal((await hub.status()).providers.microsoft.oauthOriginConfigured, false);
  await hub.configure('microsoft', { sourceId: 'athena-microsoft-signin' });
  const started = await hub.beginOAuth('microsoft', { capabilities: ['mail'] });
  assert.equal(started.url, undefined);
  assert.equal(started.device.userCode, 'ABCD-EFGH');
  assert.equal(JSON.stringify(started.device).includes('fixture-device-code-secret'), false);
  assert.equal((await hub.pollOAuth('microsoft', started.pending)).retryAfter, 5);
  assert.equal(polls, 0, 'too-fast checks do not poll Microsoft');
  fixture.setNow(NOW + 5000);
  assert.equal((await hub.pollOAuth('microsoft', started.pending)).status, 'pending');
  mode = 'slow';
  fixture.setNow(NOW + 10000);
  assert.equal((await hub.pollOAuth('microsoft', started.pending)).retryAfter, 10);
  mode = 'complete';
  fixture.setNow(NOW + 20000);
  assert.deepEqual(await hub.pollOAuth('microsoft', started.pending), { status: 'complete' });
  const [account] = await hub.list();
  assert.deepEqual(account.capabilities, ['mail']);
  assert.equal(await hub.withAccount(account.id, 'mail', value => value.accessToken), 'fixture-device-access');
  assert.equal(await hub.withAccount(account.id, 'mail', () => {
    currentClientId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    return 'pinned application result';
  }), 'pinned application result');
  currentClientId = clientId;
  fixture.setNow(NOW + 3700000);
  assert.equal(await hub.withAccount(account.id, 'mail', value => value.accessToken), 'fixture-refreshed-device-access');
  assert.equal(refreshes, 1);
  await hub.configure('microsoft', { clientId, clientSecret: 'fixture-existing-web-secret', flow: 'authorization-code' });
  await assert.rejects(hub.withAccount(account.id, 'mail', () => assert.fail('changed client flow must reconnect')));
  await assert.rejects(hub.pollOAuth('microsoft', started.pending),
    error => error.code === 'provider-device-authorization-expired');
});

test('selected native public application stays pinned through metadata outages, consent, reads and refresh', async () => {
  const pinnedId = '11111111-2222-4333-8444-555555555555';
  let nativeId = pinnedId, available = true, discoveries = 0, refreshes = 0;
  const fixture = fixtureHub(async (url, options) => {
    if (url.endsWith('/discovery/v2.0/keys')) return json({ keys: [jwk] });
    assert.equal(options.body.get('client_id'), pinnedId);
    assert.equal(options.body.has('client_secret'), false);
    if (url.endsWith('/devicecode')) return json({ device_code: 'fixture-pinned-device-code', user_code: 'ABCD-EFGH',
      verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900, interval: 5 });
    if (options.body.get('grant_type') === 'refresh_token') {
      refreshes++;
      return json({ access_token: 'fixture-pinned-refreshed-access', refresh_token: 'fixture-pinned-refreshed-refresh',
        token_type: 'Bearer', scope: 'Tasks.ReadWrite', expires_in: 3600 });
    }
    return json({ access_token: 'fixture-pinned-access', refresh_token: 'fixture-pinned-refresh',
      token_type: 'Bearer', scope: 'Tasks.ReadWrite', expires_in: 3600,
      id_token: jwt(claims({ iss: `https://login.microsoftonline.com/${CONSUMER_TENANT}/v2.0`,
        aud: pinnedId, tid: CONSUMER_TENANT, sub: 'fixture-pinned-subject', nonce: undefined })) });
  }, { getReusableApplications: async provider => {
    if (provider !== 'microsoft') return [];
    discoveries++;
    if (!available) throw new Error('fixture-native-metadata-offline');
    return [{ sourceId: 'native-ms-todo', source: 'OpenClaw snfx.todo.get',
      label: 'Existing native Microsoft application', clientId: nativeId, flow: 'device-code' }];
  } });
  const { hub } = fixture;
  await hub.configure('microsoft', { sourceId: 'native-ms-todo' });
  assert.equal(fixture.decrypted().providers.microsoft.clientId, pinnedId);
  assert.equal(fixture.decrypted().providers.microsoft.flow, 'device-code');
  assert.equal(fixture.decrypted().providers.microsoft.sourceId, 'native-ms-todo');
  const selectedDiscoveries = discoveries;
  available = false;
  const { pending } = await hub.beginOAuth('microsoft', { capabilities: ['todo'] });
  fixture.setNow(NOW + 5000);
  assert.deepEqual(await hub.pollOAuth('microsoft', pending), { status: 'complete' });
  const [account] = await hub.list();
  assert.equal(await hub.withAccount(account.id, 'todo', value => value.accessToken), 'fixture-pinned-access');
  fixture.setNow(NOW + 3700000);
  assert.equal(await hub.withAccount(account.id, 'todo', value => value.accessToken), 'fixture-pinned-refreshed-access');
  assert.equal(refreshes, 1);
  assert.equal(discoveries, selectedDiscoveries, 'provider operations must not inspect native metadata');
  nativeId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  available = true;
  await hub.beginOAuth('microsoft', { capabilities: ['todo'] });
  assert.equal(discoveries, selectedDiscoveries, 'native registration changes must not silently switch the selected app');
  const status = await hub.status();
  assert.equal(status.providers.microsoft.clientId, pinnedId);
  assert.equal(status.providers.microsoft.reusableApplications[0].clientId, nativeId);
  assert.equal(discoveries, selectedDiscoveries + 1, 'only explicit Admin discovery inspects available alternatives');
});

test('device consent rejects an organizational identity and never stores an account on incomplete consent', async () => {
  const clientId = '11111111-2222-4333-8444-555555555555';
  const fixture = fixtureHub(async url => {
    if (url.endsWith('/discovery/v2.0/keys')) return json({ keys: [jwk] });
    if (url.endsWith('/devicecode')) return json({ device_code: 'fixture-device-secret', user_code: 'ABCD-EFGH',
      verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900, interval: 5 });
    return json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', scope: 'Tasks.ReadWrite', expires_in: 3600, token_type: 'Bearer',
      id_token: jwt(claims({ iss: 'https://login.microsoftonline.com/fixture-organization/v2.0',
        aud: clientId, tid: 'fixture-organization', nonce: undefined })) });
  });
  await fixture.hub.configure('microsoft', { clientId, flow: 'device-code' });
  const { pending } = await fixture.hub.beginOAuth('microsoft', { capabilities: ['todo'] });
  fixture.setNow(NOW + 5000);
  await assert.rejects(fixture.hub.pollOAuth('microsoft', pending));
  assert.deepEqual(await fixture.hub.list(), []);
});

test('Admin device routes keep device credentials server-only and bind polling to the initiating session owner', async () => {
  const next = (_req, _res, callback) => callback();
  let polls = 0, complete = false, expired = false;
  const router = createAccountsRouter({ requireAdmin: next, verifyCsrf: next, limiter: next,
    accounts: {
      async beginOAuth() {
        return { pending: { provider: 'microsoft', deviceCode: 'fixture-private-device-code' },
          device: { userCode: 'ABCD-EFGH', verificationUri: 'https://microsoft.com/devicelogin',
            expiresAt: NOW + 900000, interval: 5 } };
      },
      async pollOAuth(_provider, pending) {
        assert.equal(pending.deviceCode, 'fixture-private-device-code');
        polls++;
        if (expired) throw Object.assign(new Error('expired fixture'), { status: 401, code: 'provider-device-authorization-expired' });
        return complete ? { status: 'complete' } : { status: 'pending', retryAfter: 5 };
      },
    } });
  const req = { body: { capabilities: ['mail'] }, params: { provider: 'microsoft' },
    session: { userId: 1, save: callback => callback() } };
  const start = () => invoke(routeHandlers(router, 'post', '/oauth/:provider/start'), req);
  const poll = () => invoke(routeHandlers(router, 'post', '/oauth/:provider/poll'), req);
  const opened = await start();
  assert.equal(opened.body.device.userCode, 'ABCD-EFGH');
  assert.equal(JSON.stringify(opened.body).includes('fixture-private-device-code'), false);
  req.session.userId = 2;
  assert.equal((await poll()).statusCode, 401);
  assert.equal(polls, 0);
  req.session.userId = 1;
  assert.equal((await poll()).body.status, 'pending');
  complete = true;
  assert.equal((await poll()).body.status, 'complete');
  assert.equal(req.session.communicationOAuth, undefined);
  await start();
  expired = true;
  assert.equal((await poll()).statusCode, 401);
  assert.equal(req.session.communicationOAuth, undefined);
});

test('grouped Admin UI reuses a discovered application and completes explicit device consent without a new secret', async () => {
  const { fixtureDom, settle } = require('./helpers/native-widget-dom.cjs');
  const { document } = fixtureDom();
  const create = document.createElement;
  document.createElement = tag => {
    const element = create(tag);
    Object.defineProperty(element, 'parentElement', { get: () => element.parent });
    return element;
  };
  document.createTextNode = text => { const element = create('text'); element.textContent = text; return element; };
  const host = document.createElement('main'); document.body.append(host);
  const { hub } = fixtureHub(missingNetwork, {
    getSettings: () => ({ integrations: { msClientId: '11111111-2222-4333-8444-555555555555' } }),
  });
  const fs = require('node:fs');
  const raw = fs.readFileSync(require('node:path').join(__dirname, '..', 'public', 'js', 'communication', 'accountsAdmin.js'), 'utf8');
  const dependency = raw.match(/import\('\.\/appleAdmin\.js\?v=\d+'\)/)?.[0];
  assert.ok(dependency, 'test substitution targets only the unrelated child component');
  const stub = 'data:text/javascript,' + encodeURIComponent('export async function mountAppleAuthAdmin(){return {stop(){}}}');
  const identityUrl = 'data:text/javascript;base64,' + Buffer.from(fs.readFileSync(
    require('node:path').join(__dirname, '..', 'public', 'js', 'frost', 'identity.js'), 'utf8')).toString('base64');
  const iconsUrl = 'data:text/javascript;base64,' + Buffer.from(fs.readFileSync(
    require('node:path').join(__dirname, '..', 'public', 'js', 'frost', 'widgetIcons.js'), 'utf8')).toString('base64');
  const uiUrl = 'data:text/javascript;base64,' + Buffer.from(fs.readFileSync(
    require('node:path').join(__dirname, '..', 'public', 'js', 'communication', 'adminUi.js'), 'utf8')
    .replace(/'\.\.\/frost\/widgetIcons\.js\?v=\d+'/, JSON.stringify(iconsUrl))).toString('base64');
  const source = raw.replace(dependency, `import(${JSON.stringify(stub)})`)
    .replace(/'\.\/adminUi\.js\?v=\d+'/, JSON.stringify(uiUrl))
    .replace(/'\.\.\/frost\/identity\.js\?v=\d+'/, JSON.stringify(identityUrl));
  const { mountAccountsAdmin } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  let reuse = 0, polls = 0;
  const view = await mountAccountsAdmin(host, { headers: async () => ({ 'X-CSRF-Token': 'fixture-csrf' }),
    window: { location: { assign() { assert.fail('device flow must not replace the Admin page'); } } },
    fetch: async (url, options) => {
      if (options.method !== 'GET') assert.equal(options.headers['X-CSRF-Token'], 'fixture-csrf');
      if (url.endsWith('/providers/microsoft')) {
        assert.deepEqual(JSON.parse(options.body), { sourceId: 'athena-microsoft-signin' });
        reuse++;
        return json(await hub.configure('microsoft', JSON.parse(options.body)));
      }
      if (url.endsWith('/oauth/microsoft/start')) return json({ device: { userCode: 'ABCD-EFGH',
        verificationUri: 'https://microsoft.com/devicelogin', expiresAt: NOW + 900000, interval: 5 } });
      if (url.endsWith('/oauth/microsoft/poll')) return json(++polls === 1
        ? { status: 'pending', retryAfter: 5 } : { status: 'complete' });
      assert.equal(options.method, 'GET');
      return json(await hub.status());
    } });
  const button = text => host.querySelectorAll('button').find(element => element.textContent === text);
  const setups = host.querySelectorAll('.communication-admin-details');
  assert.equal(setups.every(details => !details.open), true, 'setup starts collapsed');
  assert.equal(host.querySelectorAll('button').every(element => element.classList.contains('btn')), true);
  const help = host.querySelector('.report-field-help');
  assert.equal(help.querySelector('summary').textContent, '?', 'reuse the standard help icon');
  assert.equal(host.querySelectorAll('a').every(link => link.closest('.report-field-help')), true,
    'external setup links belong in help, not the main form');
  button('Use application').fire('click');
  await settle();
  assert.equal(reuse, 1);
  const flow = host.querySelector('select');
  assert.equal(flow.value, 'device-code');
  const secret = flow.closest('form').querySelectorAll('input').find(input => input.name === 'clientSecret');
  assert.equal(secret.parentElement.hidden, true);
  button('Connect Microsoft personal').fire('click');
  await settle();
  assert.equal(host.textContent.includes('ABCD-EFGH'), true);
  assert.equal(host.querySelectorAll('a').some(link => link.href === 'https://microsoft.com/devicelogin'), true);
  button('Check connection').fire('click');
  await settle();
  assert.equal(host.textContent.includes('Microsoft consent is pending'), true);
  button('Check connection').fire('click');
  await settle();
  assert.equal(host.textContent.includes('Microsoft personal account connected.'), true);
  assert.equal(polls, 2);
  view.stop();
});

test('Apple website private key uses the existing encrypted integration secret mechanism', () => {
  const { protectSettings, runtimeSettings } = require('../lib/instanceSettingsPersistence');
  const saved = new Map();
  const cipher = { isEncrypted: value => String(value).startsWith('enc:'),
    encrypt(value) {
      const envelope = 'enc:' + 'a'.repeat(24) + ':' + 'b'.repeat(32) + ':' + Buffer.from(value).toString('hex');
      saved.set(envelope, value);
      return envelope;
    }, decrypt: value => saved.get(value) };
  const result = protectSettings({ integrations: { applePrivateKey: appleConfig.privateKey, appleEnabled: true } }, cipher);
  assert.equal(result.settings.integrations.applePrivateKey, undefined);
  assert.equal(cipher.isEncrypted(result.secrets.applePrivateKey), true);
  assert.equal(runtimeSettings(result.settings, result.secrets, cipher).integrations.applePrivateKey, appleConfig.privateKey);
});

test('Apple password preservation, target changes, unsupported services and disable/revoke fail closed', async () => {
  const { hub } = fixtureHub();
  await hub.saveApple(appleInput);
  const id = (await hub.list())[0].id;
  await hub.saveApple({ ...appleInput, id, label: 'New label', apple: { ...appleInput.apple, password: '' } });
  assert.equal(await hub.withAccount(id, 'mail', account => account.apple.password), appleInput.apple.password);
  await assert.rejects(hub.saveApple({ ...appleInput, id, apple: { username: 'other@icloud.com', password: '' } }));
  await assert.rejects(hub.saveApple({ ...appleInput, capabilities: ['todo'] }));
  await assert.rejects(hub.saveApple({ ...appleInput, apple: { ...appleInput.apple, addressBookUrl: 'https://icloud.com.evil.example/' } }));
  await assert.rejects(hub.saveApple({ ...appleInput, apple: { ...appleInput.apple, password: 'main-account-password' } }));
  await hub.setEnabled(id, false);
  assert.deepEqual(await hub.list(), []);
  await assert.rejects(hub.withAccount(id, 'mail', () => assert.fail('disabled callback')));
  await hub.remove(id);
  await assert.rejects(hub.setEnabled(id, true));
});

test('withAccount discards a late result when shared account authority changes during its callback', async () => {
  const { hub } = fixtureHub();
  await hub.saveApple(appleInput);
  const id = (await hub.list())[0].id;
  await assert.rejects(hub.withAccount(id, 'calendar', async () => {
    await hub.setEnabled(id, false);
    return 'must-not-return-this-result';
  }), /provider-account-changed/);
});

async function microsoftFixture({ organization = false, missingConsent = false } = {}) {
  let pending, refreshCalls = 0;
  let refreshRelease;
  const gate = new Promise(resolve => { refreshRelease = resolve; });
  const fixture = fixtureHub(async (url, options) => {
    if (url.endsWith('/keys')) return json({ keys: [jwk] });
    if (url.endsWith('/token')) {
      const body = new URLSearchParams(options.body);
      if (body.get('grant_type') === 'refresh_token') {
        refreshCalls++;
        await gate;
        return json({ access_token: 'fresh-access-token', refresh_token: 'rotated-refresh-token',
          expires_in: 3600, token_type: 'Bearer', scope: 'Mail.ReadWrite Mail.Send Contacts.ReadWrite Tasks.ReadWrite' });
      }
      assert.equal(body.get('code_verifier'), pending.verifier);
      return json({ access_token: 'fixture-access-token', refresh_token: 'fixture-refresh-token', expires_in: 120,
        token_type: 'Bearer', scope: missingConsent ? 'Contacts.ReadWrite' : 'Mail.ReadWrite Mail.Send Contacts.ReadWrite Tasks.ReadWrite',
        id_token: jwt(claims({ iss: organization ? 'https://login.microsoftonline.com/organization/v2.0'
          : `https://login.microsoftonline.com/${CONSUMER_TENANT}/v2.0`, aud: '11111111-2222-4333-8444-555555555555',
        tid: organization ? 'organization' : CONSUMER_TENANT, nonce: pending.nonce, email: 'fixture@outlook.com' })) });
    }
    return missingNetwork(url);
  });
  await fixture.hub.configure('microsoft', { clientId: '11111111-2222-4333-8444-555555555555', clientSecret: 'fixture-client-secret' });
  const begin = await fixture.hub.beginOAuth('microsoft', { capabilities: ['mail', 'contacts', 'todo'] });
  pending = begin.pending;
  const url = new URL(begin.url);
  assert.equal(url.pathname, '/consumers/oauth2/v2.0/authorize');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://athena.example/api/admin/communication/accounts/oauth/microsoft/callback');
  return { ...fixture, pending, begin, refreshCalls: () => refreshCalls, refreshRelease };
}

test('Microsoft consumers OAuth validates personal issuer/tenant and service-specific consent', async () => {
  for (const options of [{ organization: true }, { missingConsent: true }]) {
    const fixture = await microsoftFixture(options);
    if (options.organization) {
      await assert.rejects(fixture.hub.completeOAuth('microsoft', fixture.pending, { state: fixture.pending.state, code: 'fixture-code' }));
      assert.deepEqual(await fixture.hub.list(), []);
    } else {
      await fixture.hub.completeOAuth('microsoft', fixture.pending, { state: fixture.pending.state, code: 'fixture-code' });
      const [account] = await fixture.hub.list();
      assert.equal(account.capabilities.includes('mail'), false, 'Mail.Send omission cannot expose mail');
      assert.equal(account.capabilities.includes('contacts'), true);
    }
  }
});

test('OAuth rejects CSRF state, expired attempts and changed provider configuration', async () => {
  const fixture = await microsoftFixture();
  await assert.rejects(fixture.hub.completeOAuth('microsoft', fixture.pending, { state: 'wrong', code: 'fixture' }));
  fixture.setNow(NOW + 301000);
  await assert.rejects(fixture.hub.completeOAuth('microsoft', fixture.pending, { state: fixture.pending.state, code: 'fixture' }));
  fixture.setNow(NOW);
  await fixture.hub.configure('microsoft', { clientId: '11111111-2222-4333-8444-555555555555', clientSecret: 'changed-secret' });
  await assert.rejects(fixture.hub.completeOAuth('microsoft', fixture.pending, { state: fixture.pending.state, code: 'fixture' }));
  assert.throws(() => createAccountsRouter({ accounts: fixture.hub }), /guards/);
});

test('Google OAuth rejects Workspace accounts and keeps only scopes actually granted', async () => {
  for (const workspace of [false, true]) {
    let pending;
    const fixture = fixtureHub(async url => {
      if (url.endsWith('/certs')) return json({ keys: [jwk] });
      if (url.endsWith('/token')) return json({ access_token: 'fixture-google-access',
        refresh_token: 'fixture-google-refresh', expires_in: 3600, token_type: 'Bearer',
        scope: 'openid email https://www.googleapis.com/auth/contacts',
        id_token: jwt(claims({ iss: 'https://accounts.google.com', aud: 'fixture.apps.googleusercontent.com',
          nonce: pending.nonce, email: 'fixture@gmail.com', ...(workspace ? { hd: 'work.example' } : {}) })) });
      return missingNetwork(url);
    });
    await fixture.hub.configure('google', { clientId: 'fixture.apps.googleusercontent.com', clientSecret: 'fixture-secret' });
    const begin = await fixture.hub.beginOAuth('google', { capabilities: ['contacts', 'mail'] });
    pending = begin.pending;
    assert.equal(new URL(begin.url).searchParams.get('access_type'), 'offline');
    const finish = fixture.hub.completeOAuth('google', pending, { state: pending.state, code: 'fixture-code' });
    if (workspace) await assert.rejects(finish);
    else {
      await finish;
      assert.deepEqual((await fixture.hub.list())[0].capabilities, ['contacts']);
      assert.equal(JSON.stringify(await fixture.hub.status()).includes('fixture-google-refresh'), false);
    }
  }
});

test('OAuth refresh singleflights concurrent callers, rotates secrets, supports nested account rechecks', async () => {
  const fixture = await microsoftFixture();
  await fixture.hub.completeOAuth('microsoft', fixture.pending, { state: fixture.pending.state, code: 'fixture-code' });
  const [publicAccount] = await fixture.hub.list();
  fixture.setNow(NOW + 90000);
  const reads = Array.from({ length: 5 }, () => fixture.hub.withAccount(publicAccount.id, 'mail', async account => {
    assert.equal(account.accountType, 'personal');
    assert.equal(account.tenantId, CONSUMER_TENANT);
    return fixture.hub.withAccount(publicAccount.id, 'mail', current => current.accessToken);
  }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fixture.refreshCalls(), 1);
  fixture.refreshRelease();
  assert.deepEqual(await Promise.all(reads), Array(5).fill('fresh-access-token'));
  assert.equal(JSON.stringify(fixture.persisted()).includes('rotated-refresh-token'), false);
});

test('Disabling an account during refresh cannot resurrect it', async () => {
  const fixture = await microsoftFixture();
  await fixture.hub.completeOAuth('microsoft', fixture.pending, { state: fixture.pending.state, code: 'fixture-code' });
  const id = (await fixture.hub.list())[0].id;
  fixture.setNow(NOW + 90000);
  const pending = fixture.hub.withAccount(id, 'mail', () => assert.fail('revoked callback'));
  const rejection = assert.rejects(pending);
  await new Promise(resolve => setImmediate(resolve));
  await fixture.hub.setEnabled(id, false);
  fixture.refreshRelease();
  await rejection;
  assert.deepEqual(await fixture.hub.list(), []);
});

const xml = responses => '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
  + responses.map(({ href, prop }) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${prop}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`).join('') + '</d:multistatus>';
const eventText = `BEGIN:VCALENDAR\r
VERSION:2.0\r
BEGIN:VEVENT\r
UID:fixture-uid\r
DTSTART:20270115T100000Z\r
DTEND:20270115T110000Z\r
RRULE:FREQ=DAILY;COUNT=3\r
SUMMARY:Fixture meeting\r
END:VEVENT\r
END:VCALENDAR\r
`;
const calendarId = 'https://p01-caldav.icloud.com/123/calendars/personal/';
function davFixture({ redirect, assertCurrent = () => {}, writable = false, initialEvent = eventText,
  weakEtag = false, rejectWrites = false, loseWriteResponse = false, ignoreWrites = false } = {}) {
  const calls = [];
  let version = 1;
  const resources = new Map([[calendarId + 'fixture.ics', { raw: initialEvent, etag: weakEtag ? 'W/"fixture-1"' : '"fixture-1"' }]]);
  const accounts = { async withAccount(id, capability, callback) {
    assert.equal(id, 'fixture-account'); assert.equal(capability, 'calendar');
    return callback({ provider: 'apple', apple: { username: 'fixture@icloud.com', password: 'aaaa-bbbb-cccc-dddd' } });
  } };
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    assertCurrent();
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from('fixture@icloud.com:aaaa-bbbb-cccc-dddd').toString('base64'));
    if (redirect) return new Response(null, { status: 302, headers: { location: redirect } });
    if (['GET', 'PUT', 'DELETE'].includes(options.method)) {
      const current = resources.get(url);
      if (options.method === 'GET') return current
        ? new Response(current.raw, { headers: { etag: current.etag, 'Content-Type': 'text/calendar' } })
        : new Response(null, { status: 404 });
      if (loseWriteResponse) throw new Error('fixture connection lost');
      if (rejectWrites || options.headers['If-None-Match'] === '*' && current
          || options.headers['If-Match'] && options.headers['If-Match'] !== current?.etag) return new Response(null, { status: 412 });
      if (!ignoreWrites) {
        if (options.method === 'DELETE') resources.delete(url);
        else resources.set(url, { raw: options.body, etag: `"fixture-${++version}"` });
      }
      return new Response(null, { status: options.method === 'PUT' && !current ? 201 : 204 });
    }
    let responses;
    if (options.body.includes('current-user-principal')) {
      responses = [{ href: '/', prop: '<d:current-user-principal><d:href>https://p01-caldav.icloud.com/123/principal/</d:href></d:current-user-principal>' }];
    } else if (options.body.includes('calendar-home-set')) {
      responses = [{ href: '/123/principal/', prop: '<c:calendar-home-set><d:href>/123/calendars/</d:href></c:calendar-home-set>' }];
    } else if (options.method === 'PROPFIND') {
      responses = [{ href: calendarId, prop: '<d:displayname>Personal</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>'
        + (writable ? '<d:current-user-privilege-set><d:privilege><d:read/></d:privilege><d:privilege><d:write/></d:privilege></d:current-user-privilege-set>' : '') }];
    } else {
      responses = [...resources].map(([href, value]) => ({ href, prop:
        '<d:getetag>' + value.etag + '</d:getetag><c:calendar-data><![CDATA[' + value.raw + ']]></c:calendar-data>' }));
    }
    return new Response(xml(responses), { status: 207 });
  };
  return { client: createAppleCalendarClient({ accounts, fetchImpl, ical: ICAL }), calls, resources, accounts, fetchImpl };
}

test('CalDAV discovers principal/home/VEVENT calendars and reads actual recurring iCalendar data', async () => {
  const { client, calls } = davFixture();
  const calendars = await client.read('fixture-account', { operation: 'calendars' });
  assert.deepEqual(calendars.items.map(item => item.id), [calendarId]);
  const events = await client.read('fixture-account', { operation: 'events', calendarId,
    start: '2027-01-15T00:00:00.000Z', end: '2027-01-19T00:00:00.000Z' });
  assert.equal(events.items.length, 3);
  assert.equal(events.truncated, false);
  assert.equal(events.items[1].start.dateTime, '2027-01-16T10:00:00.000Z');
  assert.equal(calls.at(-1).options.method, 'REPORT');
  assert.equal(calls.some(call => call.options.method === 'PUT'), false);
  assert.equal(JSON.stringify(events).includes('aaaa-bbbb'), false);
});

test('CalDAV does not forward credentials to an external redirect or caller-supplied collection', async () => {
  const redirect = davFixture({ redirect: 'https://attacker.example/steal' });
  await assert.rejects(redirect.client.read('fixture-account', { operation: 'calendars' }));
  assert.equal(redirect.calls.length, 1);
  const fixture = davFixture();
  await assert.rejects(fixture.client.read('fixture-account', { operation: 'events',
    calendarId: 'https://p01-caldav.icloud.com/other/', start: '2027-01-15T00:00:00Z', end: '2027-01-19T00:00:00Z' }));
  assert.equal(fixture.calls.some(call => call.options.method === 'REPORT'), false);
  assert.throws(() => icloudUrl('https://icloud.com.evil.example/'));
  assert.throws(() => parseMultistatus('<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a/>'));
  assert.throws(() => parseMultistatus('<html/>'));
  assert.deepEqual(parseMultistatus('<d:multistatus xmlns:d="DAV:"/>'), [], 'a genuine empty DAV result remains valid');
});

test('CalDAV rejects partial provider responses and stale invocation before further work', async () => {
  assert.throws(() => parseMultistatus('<d:multistatus xmlns:d="DAV:"><d:response><d:href>/</d:href><d:propstat><d:status>HTTP/1.1 403 Forbidden</d:status></d:propstat></d:response></d:multistatus>'));
  const fixture = davFixture();
  await assert.rejects(fixture.client.read('fixture-account', { operation: 'calendars' }, {
    assertCurrent: () => { throw new Error('revoked'); },
  }), /revoked/);
  assert.equal(fixture.calls.length, 0);
});

const singleEvent = eventText.replace('RRULE:FREQ=DAILY;COUNT=3\r\n', '').replace('SUMMARY:Fixture meeting',
  'X-FIXTURE:preserve-me\r\nX-ALT-DESC;FMTTYPE=text/html:Old HTML notes\r\nX-APPLE-STRUCTURED-LOCATION:geo:0,0\r\nSUMMARY:Fixture meeting');
const changedEvent = { summary: 'Updated fixture', description: 'Readback proves the saved description',
  location: 'Fixture room', start: { dateTime: '2027-01-15T12:00:00Z' }, end: { dateTime: '2027-01-15T13:00:00Z' } };
async function selectedEvent(fixture) {
  return (await fixture.client.read('fixture-account', { operation: 'events', calendarId,
    start: '2027-01-15T00:00:00Z', end: '2027-01-20T00:00:00Z' })).items[0];
}

test('CalDAV create uses If-None-Match and confirms exact fields through independent GET readback', async () => {
  const fixture = davFixture({ writable: true, initialEvent: singleEvent });
  const calendars = await fixture.client.read('fixture-account', { operation: 'calendars' });
  assert.equal(calendars.items[0].canEdit, true, 'actual collection privileges enable supported writes');
  const result = await fixture.client.execute('fixture-account', {
    operation: 'create', calendarId, event: changedEvent, confirmed: true,
  });
  assert.equal(result.verified, true);
  assert.equal(result.event.canEdit, true);
  assert.equal(result.event.summary, changedEvent.summary);
  assert.match(result.event.id, /^[a-f0-9]{64}$/);
  const put = fixture.calls.find(call => call.options.method === 'PUT');
  assert.equal(put.options.headers['If-None-Match'], '*');
  assert.equal(put.options.headers['Content-Type'], 'text/calendar; charset=utf-8');
  assert.equal(fixture.calls.at(-1).options.method, 'GET');
  assert.equal(result.event.revision.length, 64);
});

test('CalDAV event detail/update preserve unknown properties, require current ETag and verify readback', async () => {
  const fixture = davFixture({ writable: true, initialEvent: singleEvent });
  const selected = await selectedEvent(fixture);
  const detail = await fixture.client.execute('fixture-account', { operation: 'event', calendarId, eventId: selected.id });
  assert.equal(detail.event.revision, selected.revision);
  const updated = await fixture.client.execute('fixture-account', { operation: 'update', calendarId,
    eventId: selected.id, revision: selected.revision, event: changedEvent, confirmed: true });
  assert.equal(updated.verified, true);
  assert.equal(updated.event.id, selected.id, 'moving a standalone event keeps its stable resource identity');
  assert.notEqual(updated.event.revision, selected.revision);
  assert.equal(updated.event.description, changedEvent.description);
  assert.equal(fixture.calls.find(call => call.options.method === 'PUT').options.headers['If-Match'], '"fixture-1"');
  assert.match(fixture.resources.get(calendarId + 'fixture.ics').raw, /X-FIXTURE:preserve-me/);
  assert.doesNotMatch(fixture.resources.get(calendarId + 'fixture.ics').raw, /X-ALT-DESC|X-APPLE-STRUCTURED-LOCATION/);
  assert.equal(fixture.calls.at(-1).options.method, 'GET');
});

test('CalDAV delete uses strong If-Match and proves resource absence rather than trusting 204', async () => {
  const fixture = davFixture({ writable: true, initialEvent: singleEvent });
  const selected = await selectedEvent(fixture);
  const result = await fixture.client.execute('fixture-account', { operation: 'delete', calendarId,
    eventId: selected.id, revision: selected.revision, confirmed: true });
  assert.equal(result.deleted, true); assert.equal(result.verified, true);
  assert.equal(fixture.calls.find(call => call.options.method === 'DELETE').options.headers['If-Match'], '"fixture-1"');
  assert.equal(fixture.calls.at(-1).options.method, 'GET');
  assert.equal(fixture.resources.has(calendarId + 'fixture.ics'), false);
});

test('CalDAV recurrence update/delete affect only the selected occurrence, preserving its series', async () => {
  const fixture = davFixture({ writable: true });
  const input = { operation: 'events', calendarId, start: '2027-01-15T00:00:00Z', end: '2027-01-20T00:00:00Z' };
  const selected = (await fixture.client.read('fixture-account', input)).items[1];
  const event = { ...changedEvent, start: { dateTime: '2027-01-16T12:00:00Z' }, end: { dateTime: '2027-01-16T13:00:00Z' } };
  const updated = await fixture.client.execute('fixture-account', { operation: 'update', calendarId,
    eventId: selected.id, revision: selected.revision, event, confirmed: true });
  assert.equal(updated.mutationScope, 'occurrence');
  assert.equal(updated.event.id, selected.id);
  const after = await fixture.client.read('fixture-account', input);
  assert.equal(after.items.length, 3);
  assert.equal(after.items.find(item => item.id === selected.id).start.dateTime, '2027-01-16T12:00:00.000Z');
  assert.equal(after.items[0].start.dateTime, '2027-01-15T10:00:00.000Z');
  const removed = await fixture.client.execute('fixture-account', { operation: 'delete', calendarId,
    eventId: selected.id, revision: updated.event.revision, confirmed: true });
  assert.equal(removed.mutationScope, 'occurrence');
  const remaining = await fixture.client.read('fixture-account', input);
  assert.equal(remaining.items.length, 2);
  assert.match(fixture.resources.get(calendarId + 'fixture.ics').raw, /RRULE:FREQ=DAILY;COUNT=3/);
  assert.equal(fixture.calls.some(call => call.options.method === 'DELETE'), false, 'a recurring occurrence never deletes its series resource');
});

test('CalDAV all-day writes keep DATE values and exclusive end dates', async () => {
  const fixture = davFixture({ writable: true });
  const result = await fixture.client.execute('fixture-account', { operation: 'create', calendarId,
    event: { summary: 'All-day fixture', start: { date: '2027-01-17' }, end: { date: '2027-01-19' } }, confirmed: true });
  assert.deepEqual(result.event.start, { date: '2027-01-17' });
  assert.deepEqual(result.event.end, { date: '2027-01-19' });
  assert.match(fixture.calls.find(call => call.options.method === 'PUT').options.body, /DTSTART;VALUE=DATE:20270117/);
  const allDaySeries = eventText.replace('DTSTART:20270115T100000Z', 'DTSTART;VALUE=DATE:20270115')
    .replace('DTEND:20270115T110000Z', 'DTEND;VALUE=DATE:20270116');
  const series = davFixture({ writable: true, initialEvent: allDaySeries });
  const selected = await selectedEvent(series);
  await series.client.execute('fixture-account', { operation: 'delete', calendarId, eventId: selected.id,
    revision: selected.revision, confirmed: true });
  assert.match(series.resources.get(calendarId + 'fixture.ics').raw, /EXDATE;VALUE=DATE:20270115/);
});

test('CalDAV rejects unconfirmed, read-only, weak-ETag, stale and unknown-selection writes before PUT', async () => {
  for (const options of [{}, { writable: true, weakEtag: true }, { writable: true, stale: true }]) {
    const fixture = davFixture({ ...options, initialEvent: singleEvent });
    const selected = await selectedEvent(fixture);
    if (!options.writable || options.weakEtag) assert.equal(selected.canEdit, false);
    await assert.rejects(fixture.client.execute('fixture-account', { operation: 'update', calendarId,
      eventId: selected.id, revision: options.stale ? '0'.repeat(64) : selected.revision, event: changedEvent, confirmed: true }));
    assert.equal(fixture.calls.some(call => call.options.method === 'PUT'), false);
  }
  const fixture = davFixture({ writable: true, initialEvent: singleEvent });
  assert.throws(() => fixture.client.execute('fixture-account', { operation: 'create', calendarId, event: changedEvent }));
  await assert.rejects(fixture.client.execute('fixture-account', { operation: 'delete', calendarId,
    eventId: '0'.repeat(64), revision: '0'.repeat(64), confirmed: true }));
  assert.equal(fixture.calls.some(call => ['PUT', 'DELETE'].includes(call.options.method)), false);
});

test('CalDAV provider 412 and uncertain write responses never report verified success or replay mutations', async () => {
  for (const options of [{ rejectWrites: true }, { loseWriteResponse: true }, { ignoreWrites: true }]) {
    const fixture = davFixture({ ...options, writable: true, initialEvent: singleEvent });
    const selected = await selectedEvent(fixture);
    await assert.rejects(fixture.client.execute('fixture-account', { operation: 'update', calendarId,
      eventId: selected.id, revision: selected.revision, event: changedEvent, confirmed: true }), error =>
      error.status === (options.rejectWrites ? 409 : 502));
    assert.equal(fixture.calls.filter(call => call.options.method === 'PUT').length, 1);
    assert.match(fixture.resources.get(calendarId + 'fixture.ics').raw, /SUMMARY:Fixture meeting/);
  }
  const fixture = davFixture({ writable: true, initialEvent: singleEvent, ignoreWrites: true });
  const selected = await selectedEvent(fixture);
  await assert.rejects(fixture.client.execute('fixture-account', { operation: 'delete', calendarId,
    eventId: selected.id, revision: selected.revision, confirmed: true }), /readback-mismatch/);
});

test('Apple adapter matches parent Calendar service signatures while read remains backward compatible', async () => {
  const fixture = davFixture({ writable: true, initialEvent: singleEvent });
  const adapter = createAppleCalendarAdapter({ accounts: fixture.accounts, fetchImpl: fixture.fetchImpl, ical: ICAL });
  const account = { id: 'fixture-account', provider: 'apple' };
  const calendars = await adapter(account, { operation: 'calendars', accountId: account.id, provider: 'apple' });
  assert.equal(calendars.calendars[0].canEdit, true); assert.equal(calendars.complete, true);
  const created = await adapter(account, { operation: 'create', calendarId, accountId: account.id,
    event: changedEvent, confirmed: true });
  assert.equal(created.verified, true);
  const legacyRead = await fixture.client.read(account.id, { operation: 'calendars', accountId: account.id, provider: 'apple' });
  assert.equal(legacyRead.operation, 'calendars');
});

test('Calendar preserves all-day dates, recurrence exceptions and excludes cancelled events', () => {
  const data = eventText.replace('DTSTART:20270115T100000Z', 'DTSTART;VALUE=DATE:20270115')
    .replace('DTEND:20270115T110000Z', 'DTEND;VALUE=DATE:20270116');
  const value = projectEvents(data, Date.parse('2027-01-15'), Date.parse('2027-01-20'), ICAL);
  assert.equal(value.items.length, 3);
  assert.deepEqual(value.items[0].start, { date: '2027-01-15' });
  const cancelled = eventText.replace('SUMMARY:Fixture meeting', 'STATUS:CANCELLED\r\nSUMMARY:Fixture meeting');
  assert.deepEqual(projectEvents(cancelled, Date.parse('2027-01-15'), Date.parse('2027-01-20'), ICAL).items, []);
  const exception = 'BEGIN:VEVENT\r\nUID:fixture-uid\r\nRECURRENCE-ID:20270116T100000Z\r\n'
    + 'DTSTART:20270116T120000Z\r\nDTEND:20270116T130000Z\r\nSUMMARY:Rescheduled\r\nEND:VEVENT\r\n';
  const changed = projectEvents(eventText.replace('END:VCALENDAR', exception + 'END:VCALENDAR'),
    Date.parse('2027-01-15'), Date.parse('2027-01-20'), ICAL);
  assert.equal(changed.items.find(item => item.summary === 'Rescheduled').start.dateTime, '2027-01-16T12:00:00.000Z');
  const movedOutside = 'BEGIN:VEVENT\r\nUID:fixture-uid\r\nRECURRENCE-ID:20270115T100000Z\r\n'
    + 'DTSTART:20270215T120000Z\r\nDTEND:20270215T130000Z\r\nSUMMARY:Moved outside\r\nEND:VEVENT\r\n';
  const unaffected = projectEvents(eventText.replace('END:VCALENDAR', movedOutside + 'END:VCALENDAR'),
    Date.parse('2027-01-15'), Date.parse('2027-01-20'), ICAL);
  assert.equal(unaffected.items.length, 2, 'a moved first instance does not suppress later in-range occurrences');
});

test('Calendar uses embedded timezones without contaminating another account or the global registry', () => {
  const zone = 'BEGIN:VTIMEZONE\r\nTZID:Fixture/PlusTwo\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\n'
    + 'TZOFFSETFROM:+0200\r\nTZOFFSETTO:+0200\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n';
  const data = eventText.replace('BEGIN:VEVENT', zone + 'BEGIN:VEVENT')
    .replace('DTSTART:20270115T100000Z', 'DTSTART;TZID=Fixture/PlusTwo:20270115T100000')
    .replace('DTEND:20270115T110000Z', 'DTEND;TZID=Fixture/PlusTwo:20270115T110000');
  const parsed = projectEvents(data, Date.parse('2027-01-15'), Date.parse('2027-01-20'), ICAL);
  assert.equal(parsed.items[0].start.dateTime, '2027-01-15T08:00:00.000Z');
  assert.equal(ICAL.TimezoneService.has('Fixture/PlusTwo'), false);
  assert.equal(projectEvents(eventText, Date.parse('2027-01-15'), Date.parse('2027-01-20'), ICAL).items[0].start.dateTime,
    '2027-01-15T10:00:00.000Z');
  const xmlEntity = parseMultistatus(xml([{ href: '/fixture', prop: '<d:displayname>Fixture &amp; meeting</d:displayname>' }]));
  assert.equal(xmlEntity[0].prop.displayname, 'Fixture & meeting');
});

function routeHandlers(router, method, path) {
  return router.stack.find(layer => layer.route?.path === path && layer.route.methods[method]).route.stack.map(layer => layer.handle);
}
async function invoke(handlers, req) {
  const output = { statusCode: 200 };
  const res = {
    status(code) { output.statusCode = code; return this; },
    json(value) { output.body = value; return this; },
    send(value) { output.body = value; return this; },
    redirect(value) { output.redirect = value; return this; },
  };
  for (const handler of handlers) {
    let proceed = false;
    await handler(req, res, () => { proceed = true; });
    if (!proceed) break;
  }
  return output;
}

test('Site Apple sign-in never email-links a private relay token and consumes callback state', async () => {
  const integrations = { appleEnabled: true, appleClientId: appleConfig.clientId, appleTeamId: appleConfig.teamId,
    appleKeyId: appleConfig.keyId, applePrivateKey: appleConfig.privateKey, appleRedirectUri: appleConfig.redirectUri };
  const req = { body: {}, query: {}, session: { save: callback => callback() } };
  let sessions = 0, lookups = 0;
  const next = (_req, _res, callback) => callback();
  const router = createAppleAuthRouter({ getSettings: () => ({ integrations }), users: {
    getByUsername: async () => { lookups++; return { id: 1, username: 'admin' }; },
  }, limiter: next, verifyCsrf: next, now: () => NOW, establishSession: async () => { sessions++; },
  fetchImpl: async url => url.endsWith('/keys') ? json({ keys: [jwk] }) : json({
    id_token: jwt(claims({ nonce: req.session.appleAuth?.nonce || req.usedNonce,
      email: 'relay@privaterelay.appleid.com', email_verified: true })),
  }) });
  const start = await invoke(routeHandlers(router, 'post', '/start'), req);
  assert.equal(new URL(start.body.url).searchParams.get('response_mode'), 'query');
  assert.equal(new URL(start.body.url).searchParams.has('scope'), false);
  req.query = { state: req.session.appleAuth.state, code: 'fixture-code' };
  req.usedNonce = req.session.appleAuth.nonce;
  const callback = await invoke(routeHandlers(router, 'get', '/callback'), req);
  assert.equal(callback.statusCode, 403);
  assert.equal(sessions, 0);
  assert.equal(lookups, 0, 'email cannot select an Athena user');
  assert.equal(req.session.appleAuth, undefined);
  const replay = await invoke(routeHandlers(router, 'get', '/callback'), req);
  assert.equal(replay.statusCode, 401);
});

test('Site Apple sign-in establishes existing account session only from explicit verified subject binding', async () => {
  const user = { id: 1, username: 'admin', must_change_credentials: false, credential_version: 2 };
  const integrations = { appleEnabled: true, appleClientId: appleConfig.clientId, appleTeamId: appleConfig.teamId,
    appleKeyId: appleConfig.keyId, applePrivateKey: appleConfig.privateKey, appleRedirectUri: appleConfig.redirectUri,
    appleAccountLinks: [{ subject: 'apple-subject', username: 'admin' }] };
  const req = { body: {}, query: {}, session: { save: callback => callback() } };
  const next = (_req, _res, callback) => callback();
  let established = false;
  const router = createAppleAuthRouter({ getSettings: () => ({ integrations }), users: {
    getByUsername: async username => username === user.username ? user : null,
  }, limiter: next, verifyCsrf: next, now: () => NOW, establishSession: async (_req, selected, strong) => {
    assert.equal(selected, user); assert.equal(strong, false); established = true;
  }, fetchImpl: async url => url.endsWith('/keys') ? json({ keys: [jwk] }) : json({
    id_token: jwt(claims({ nonce: req.usedNonce, email: 'untrusted@example.invalid' })),
  }) });
  await invoke(routeHandlers(router, 'post', '/start'), req);
  req.query = { state: req.session.appleAuth.state, code: 'fixture-code' };
  req.usedNonce = req.session.appleAuth.nonce;
  const output = await invoke(routeHandlers(router, 'get', '/callback'), req);
  assert.equal(output.redirect, '/admin/');
  assert.equal(established, true);
  assert.deepEqual(req.session.appleIdentity, { issuer, subject: 'apple-subject' });
});

test('Apple subject linking refuses reassignment and live Apple sessions observe disable/unlink', () => {
  const initial = linkAppleIdentity({}, { subject: 'apple-subject', username: 'admin' });
  assert.throws(() => linkAppleIdentity(initial, { subject: 'apple-subject', username: 'another' }), /already linked/);
  let integrations = { ...initial, appleEnabled: true };
  const gate = createAppleSessionGate({ getSettings: () => ({ integrations }) });
  let destroyed = false, admitted = false, status;
  const req = { session: { username: 'admin', appleIdentity: { issuer, subject: 'apple-subject' },
    destroy: () => { destroyed = true; } } };
  const res = { status(value) { status = value; return this; }, json() {} };
  gate(req, res, () => { admitted = true; });
  assert.equal(admitted, true);
  integrations = { ...integrations, appleAccountLinks: [] };
  admitted = false;
  gate(req, res, () => { admitted = true; });
  assert.equal(admitted, false); assert.equal(destroyed, true); assert.equal(status, 401);
});

test('Apple login initialization distinguishes normal opt-out from safely reported configuration failures', async () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'apple-auth.js'), 'utf8');
  for (const mode of ['disabled', 'network-failure', 'invalid-config']) {
    const warnings = [];
    const button = { hidden: false, addEventListener() {} };
    const context = { document: { readyState: 'complete', querySelectorAll: () => [button] },
      console: { warn: (...values) => warnings.push(values.join(' ')) },
      fetch: async () => {
        if (mode === 'network-failure') throw new Error('fixture-private-value');
        return { ok: true, json: async () => mode === 'disabled' ? { appleEnabled: false } : {} };
      } };
    vm.runInNewContext(source, context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(button.hidden, true);
    assert.equal(warnings.length, mode === 'disabled' ? 0 : 1);
    assert.equal(warnings.some(warning => warning.includes('fixture-private-value')), false);
  }
});
(async () => {
  console.log('\nApple integration and shared provider accounts');
  for (const { name, fn } of tests) {
    try { await fn(); passed++; console.log('  PASS ' + name); }
    catch (error) { console.error('  FAIL ' + name + '\n' + error.stack); process.exitCode = 1; }
  }
  console.log(`${passed}/${tests.length} passed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
