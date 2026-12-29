'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const express = require('express');
const session = require('express-session');
const OTPAuth = require('otpauth');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { isoCBOR } = require('@simplewebauthn/server/helpers');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { createAccountSecurity, resolvePasskeyOrigin } = require('../lib/accountSecurity');
const { createAccountSecurityRouter, createPasskeyLoginRouter } = require('../lib/accountSecurityRouter');
const { createAccessTokenRouter } = require('../lib/accessTokenRouter');
const { createAccountSessionGate, credentialError } = require('../lib/adminAccounts');
const sessionGuard = require('../lib/sessionGuard');
const { getMicrosoftAuthConfig, isMicrosoftEmailAllowed } = require('../lib/microsoftAuth');
const { microsoftWidgetOwner } = require('../lib/widgetLayout');
const { microsoftOwnerGeneration } = require('../lib/ownerAccount');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const source = read('server.js');
const password = 'Synthetic-offline!42';
const expectedOrigin = 'https://auth.example.test';
const b64 = value => Buffer.from(value).toString('base64url');
const sha = value => crypto.createHash('sha256').update(value).digest();

// A synthetic authenticator produces genuine ES256 registration and assertion data.
function authenticator() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const id = crypto.randomBytes(32);
  const cose = isoCBOR.encode(new Map([[1, 2], [3, -7], [-1, 1],
    [-2, new Uint8Array(Buffer.from(jwk.x, 'base64url'))], [-3, new Uint8Array(Buffer.from(jwk.y, 'base64url'))]]));
  function credential(options, register, { origin = expectedOrigin, uv = true, count = 1, badSignature = false } = {}) {
    const clientData = Buffer.from(JSON.stringify({ type: register ? 'webauthn.create' : 'webauthn.get',
      challenge: options.challenge, origin }));
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(count);
    const header = Buffer.concat([sha('auth.example.test'), Buffer.from([(register ? 0x41 : 0x01) | (uv ? 0x04 : 0)]), counter]);
    let response;
    if (register) {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(id.length);
      const authData = Buffer.concat([header, Buffer.alloc(16), length, id, Buffer.from(cose)]);
      response = { clientDataJSON: b64(clientData), attestationObject: b64(isoCBOR.encode(new Map([
        ['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)],
      ]))), transports: ['internal'] };
    } else {
      const signature = crypto.sign('sha256', Buffer.concat([header, sha(clientData)]), privateKey);
      if (badSignature) signature[signature.length - 1] ^= 1;
      response = { clientDataJSON: b64(clientData), authenticatorData: b64(header), signature: b64(signature) };
    }
    return { id: b64(id), rawId: b64(id), type: 'public-key', response, clientExtensionResults: {} };
  }
  return { credential };
}

async function main() {
  const db = new PGlite({ extensions: { uuid_ossp } });
  let server, mcpClient;
  const memory = new session.MemoryStore();
  try {
    await db.waitReady;
    for (let pass = 0; pass < 2; pass++) {
      for (const file of ['schema.sql', '002_auth_audit.sql', '006_instance_settings.sql',
        '007_admin_bootstrap.sql', '008_account_security.sql', '021_microsoft_owner_identity.sql']) {
        await db.exec(read('migrate/' + file));
      }
    }
    let connection = Promise.resolve();
    const pool = {
      on() {},
      query: (sql, args) => db.query(sql, args).then(r => ({ ...r, rowCount: r.affectedRows ?? r.rows.length })),
      async connect() {
        const previous = connection;
        let release;
        connection = new Promise(resolve => { release = resolve; });
        await previous;
        return { query: pool.query, release };
      },
    };
    const memorySet = memory.set.bind(memory);
    memory.set = (sid, value, callback = () => {}) => {
      pool.query(`INSERT INTO user_sessions(sid,sess,expire) VALUES($1,$2,clock_timestamp() + interval '1 day')
        ON CONFLICT (sid) DO UPDATE SET sess=excluded.sess,expire=excluded.expire`, [sid, value])
        .then(() => memorySet(sid, value, callback), callback);
    };
    const memoryDestroy = memory.destroy.bind(memory);
    memory.destroy = (sid, callback = () => {}) => {
      pool.query('DELETE FROM user_sessions WHERE sid=$1', [sid])
        .then(() => memoryDestroy(sid, callback), callback);
    };
    const localRequire = createRequire(path.join(root, 'migrate', 'dal.js'));
    const dalContext = vm.createContext({ module: { exports: {} }, Buffer, process: { env: {} }, console,
      require: name => name === 'pg' ? { Pool: class { constructor() { return pool; } } } : localRequire(name) });
    vm.runInContext(read('migrate/dal.js'), dalContext);
    const dal = dalContext.module.exports;
    await dal.users.createUser('fixture-admin', password);
    await dal.users.createUser('fixture-other', password);
    const security = createAccountSecurity({ users: dal.users, getPool: () => pool,
      encryptionSecret: 'synthetic-offline-stable-encryption-secret', passkeyOrigin: resolvePasskeyOrigin({ AUTH_ORIGIN: expectedOrigin }) });
    const disabled = createAccountSecurity({ users: dal.users, getPool: () => pool, passkeyOrigin: null });
    assert.throws(() => resolvePasskeyOrigin({ AUTH_ORIGIN: 'http://example.test' }), /HTTPS/);
    assert.throws(() => resolvePasskeyOrigin({ AUTH_ORIGIN: expectedOrigin + '/path' }), /HTTPS/);
    assert.equal(resolvePasskeyOrigin({ AUTH_ORIGIN: 'http://localhost:3000' }).rpID, 'localhost');
    const app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use(session({ store: memory, name: 'fixture_sid', secret: 'offline-cookie-fixture',
      resave: false, saveUninitialized: false, cookie: { httpOnly: true, sameSite: 'lax' } }));
    app.use(createAccountSessionGate(dal.users));
    app.get('/api/csrf', (req, res) => {
      req.session.csrfToken ||= crypto.randomBytes(32).toString('hex');
      res.json({ token: req.session.csrfToken });
    });
    const audits = [];
    const audit = (...args) => audits.push(args);
    const logger = { security() {}, error(_area, message, details) { console.error(message, details); } };
    const limiter = (_req, _res, next) => next();
    const microsoftSettings = { integrations: { msClientId: 'synthetic-client', msAllowedEmail: 'fixture-ms@example.test' } };
    await db.query("INSERT INTO instance_settings(scope,setting_key,value) VALUES ('system','settings',$1)",
      [JSON.stringify(microsoftSettings)]);
    const microsoftClaims = token => ({
      iss: 'https://login.microsoftonline.com/consumers/v2.0', sub: 'synthetic-microsoft-subject',
      email: 'fixture-ms@example.test',
      ...(token === 'fresh' ? { auth_time: Math.floor(Date.now() / 1000) }
        : token === 'stale' ? { auth_time: Math.floor(Date.now() / 1000) - 301 }
          : token === 'future' ? { auth_time: Math.floor(Date.now() / 1000) + 60 } : {}),
    });
    const context = vm.createContext({ app, Buffer, Date, Promise, console, crypto, sessionGuard, credentialError,
      dal: { ...dal, audit: { log: audit } }, accountSecurity: security, logger, authLimiter: limiter,
      widgetAccountScope: () => 'fixture-scope',
      frostMarkdown: require('../lib/frostMarkdown'), frostSynopsis: require('../lib/frostSynopsis'),
      frostActions: require('../lib/frostActions'), frostExecutiveMetadata: require('../lib/frostExecutiveMetadata'),
      frostBoardProducts: require('../public/js/frost/boardProducts'),
      frostHubTeam: require('../lib/frostHubTeam'), catalogActionItems: require('../lib/frostBoardActionCatalog').catalogActionItems,
      readJSON: () => microsoftSettings, getMicrosoftAuthConfig, isMicrosoftEmailAllowed, microsoftWidgetOwner,
      microsoftOwnerGeneration,
      verifyMsIdToken: async token => microsoftClaims(token),
    });
    for (const name of ['verifyCsrf', 'frostSlug', 'normaliseFrostBoard']) {
      const fn = source.match(new RegExp(`^function ${name}\\([^]*?^\\}`, 'm'));
      assert(fn, name);
      vm.runInContext(fn[0], context);
    }
    for (const [method, route] of [['post', '/api/login'], ['get', '/api/auth/check'], ['put', '/api/admin/credentials'],
      ['post', '/api/auth/microsoft']]) {
      const start = source.indexOf(`app.${method}('${route}',`);
      const end = source.indexOf('\n});', start);
      assert(start > 0 && end > start);
      vm.runInContext(source.slice(start, end + 4), context);
    }
    const common = { security, users: dal.users, getPool: () => pool, requireAuth: sessionGuard.requireAuth,
      verifyCsrf: context.verifyCsrf, limiter, audit, logger };
    app.use('/api/admin/security', createAccountSecurityRouter(common));
    // Retained personal-token behavior is exercised without exposing creation in production.
    app.post('/fixture/personal-tokens', sessionGuard.requireAuth, context.verifyCsrf, async (req, res) => {
      try { res.json(await security.createToken(req)); }
      catch (error) { res.status(error.status || 500).json({ error: error.message }); }
    });
    app.use('/api/auth/passkey', createPasskeyLoginRouter(common));
    const indexCalls = [];
    let indexFailure = false;
    app.use('/api/access', createAccessTokenRouter({
      store: security.store, boards: dal.frost, knowledge: dal.knowledge,
      normaliseBoard: context.normaliseFrostBoard, audit, logger, limiter, allowedOrigin: expectedOrigin,
      indexBoard: async slug => { indexCalls.push(slug); if (indexFailure) throw new Error('Synthetic indexing failure'); },
      indexKnowledge: async id => { indexCalls.push(id); },
    }));
    app.use((error, _req, res, _next) => {
      console.error(error);
      res.status(500).json({ error: 'Unexpected test error' });
    });
    server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const origin = 'http://127.0.0.1:' + server.address().port;
    function browser() {
      let cookie = '', csrf = '';
      return async (url, method = 'GET', body, includeCsrf = true) => {
        const response = await fetch(origin + url, { method, redirect: 'manual', headers: {
          cookie, 'content-type': 'application/json', ...(includeCsrf ? { 'x-csrf-token': csrf } : {}),
        }, ...(body ? { body: JSON.stringify(body) } : {}) });
        if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
        const data = await response.json();
        if (url === '/api/csrf') csrf = data.token;
        return { status: response.status, data, cookie };
      };
    }
    async function signIn(client = browser(), proof = {}, username = 'fixture-admin') {
      await client('/api/csrf');
      const result = await client('/api/login', 'POST', { username, password, ...proof });
      return { client, result };
    }
    const prefix = '/api/admin/security';
    const primary = (await signIn()).client;
    const stale = (await signIn()).client;
    assert.equal((await primary(prefix)).data.mfaEnabled, false);
    assert.equal((await browser()(prefix)).status, 401);
    assert.equal((await primary(prefix + '/tokens', 'POST', {}, false)).status, 403);
    const proof = { currentPassword: password };
    const newToken = (client = primary, scopes = ['boards:read', 'knowledge:read']) => client('/fixture/personal-tokens', 'POST',
      { ...proof, label: 'Offline Copilot fixture', scopes, days: 30 });
    const initialToken = (await newToken()).data.token;
    assert(initialToken);
    const bearer = async (token, url, method = 'GET', body, headers = {}) => {
      const response = await fetch(origin + '/api/access' + url, { method,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, data: await response.json() };
    };
    assert.equal((await bearer(initialToken, '/boards')).status, 200);
    assert.equal((await bearer(initialToken, '/boards', 'GET', null,
      { 'x-forwarded-for': '192.0.2.1', 'x-forwarded-proto': 'http' })).status, 400, 'A loopback proxy cannot bypass HTTPS');
    assert.equal((await bearer('bad', '/boards')).status, 401);
    const systemInput = { ...proof, label: 'System fixture', scopes: ['boards:read'], days: 30 };
    const systemToken = (await primary(prefix + '/tokens', 'POST', systemInput)).data;
    assert(systemToken.token);
    assert.equal((await bearer(systemToken.token, '/boards')).status, 200);
    assert.equal((await fetch(origin + prefix + '/tokens', {
      headers: { authorization: 'Bearer ' + systemToken.token },
    })).status, 401, 'System bearer tokens cannot manage Admin tokens');
    assert.equal((await primary(prefix + '/tokens/' + systemToken.id, 'DELETE', proof, false)).status, 403);
    assert.equal((await bearer(systemToken.token, '/knowledge/search', 'POST', { query: 'fixture' })).status, 403);
    assert.equal((await primary(prefix + '/tokens', 'POST', { ...systemInput, currentPassword: 'wrong' })).status, 401);
    const ms = browser();
    await ms('/api/csrf');
    for (const idToken of ['missing', 'stale', 'future']) {
      assert.equal((await ms('/api/auth/microsoft', 'POST', { idToken })).status, 200);
      assert.equal((await ms(prefix)).data.localAccount, false);
      assert((await ms(prefix + '/tokens')).data.tokens.some(token => token.id === systemToken.id));
      assert.equal((await ms(prefix + '/tokens', 'POST', { ...systemInput, auth_time: Date.now() })).status, 401,
        'Missing, stale and future provider authentication cannot authorize system token creation');
      assert.equal((await ms(prefix + '/tokens/' + systemToken.id, 'DELETE', {})).status, 401);
    }
    assert.equal((await ms('/api/auth/microsoft', 'POST', { idToken: 'fresh' })).status, 200);
    const microsoftToken = (await ms(prefix + '/tokens', 'POST', {
      label: 'Microsoft-created system fixture', scopes: ['boards:read'], days: 30,
    })).data;
    assert(microsoftToken.token, 'A recently authenticated Microsoft administrator can create system tokens');
    assert.equal((await ms(prefix + '/totp/setup', 'POST', proof)).status, 403, 'Microsoft identity still cannot manage local MFA');
    microsoftSettings.integrations.msAllowedEmail = 'removed@example.test';
    await db.query("UPDATE instance_settings SET value=$1 WHERE scope='system' AND setting_key='settings'", [microsoftSettings]);
    assert.equal((await ms(prefix + '/tokens')).status, 403, 'Current administrator authority is rechecked');
    assert.equal((await ms(prefix + '/tokens', 'POST', systemInput)).status, 403);
    assert.equal((await ms(prefix + '/tokens/' + systemToken.id, 'DELETE', {})).status, 403);
    microsoftSettings.integrations.msAllowedEmail = 'fixture-ms@example.test';
    await db.query("UPDATE instance_settings SET value=$1 WHERE scope='system' AND setting_key='settings'", [microsoftSettings]);
    assert.equal((await ms(prefix + '/tokens')).status, 403, 'Reauthorization does not revive a revoked session');
    assert.equal((await ms('/api/auth/microsoft', 'POST', { idToken: 'fresh' })).status, 200);
    assert.equal((await bearer(initialToken, '/boards', 'GET', null, { origin: 'https://attacker.invalid' })).status, 403);
    assert.equal((await primary(prefix + '/tokens', 'POST', { ...proof, label: 'bad', days: 366, scopes: ['boards:read'] })).status, 400);
    assert.equal((await newToken(primary, ['admin'])).status, 400);
    assert.equal((await primary(prefix + '/totp/setup', 'POST', { currentPassword: 'wrong' })).status, 401);
    const setup = await primary(prefix + '/totp/setup', 'POST', proof);
    assert.equal(setup.status, 200);
    const otp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(setup.data.secret) });
    assert.equal((await primary(prefix + '/totp/enable', 'POST', { ...proof, setupCode: 'not-six-digits' })).status, 400);
    const enabled = await primary(prefix + '/totp/enable', 'POST', { ...proof, setupCode: otp.generate() });
    assert.equal(enabled.status, 200);
    const recovery = enabled.data.recoveryKey;
    assert.match(recovery, /^athena-recovery_/);
    const stored = (await db.query('SELECT * FROM admin_account_security WHERE totp_secret IS NOT NULL')).rows[0];
    assert(!stored.totp_secret.includes(setup.data.secret), 'TOTP secret is encrypted at rest');
    assert(!stored.recovery_hash.includes(recovery), 'Recovery key is hashed');
    assert.equal((await stale(prefix)).status, 401, 'Enabling MFA invalidates other sessions');
    assert.equal((await bearer(initialToken, '/boards')).status, 401, 'Enabling MFA invalidates existing tokens');
    assert.equal((await bearer(systemToken.token, '/boards')).status, 200, 'Personal MFA changes do not invalidate system tokens');
    assert.equal((await signIn()).result.status, 401, 'MFA-enabled passwords cannot bypass the second factor');
    assert.equal((await signIn(browser(), { code: 'invalid' })).result.status, 401);
    const code = otp.generate({ timestamp: Date.now() + 30000 });
    assert.equal((await signIn(browser(), { code })).result.status, 200);
    assert.equal((await signIn(browser(), { code })).result.status, 401, 'Used TOTP codes cannot be replayed');
    const recoveries = await Promise.all([signIn(browser(), { recoveryKey: recovery }), signIn(browser(), { recoveryKey: recovery })]);
    assert.deepEqual(recoveries.map(r => r.result.status).sort(), [200, 401], 'Recovery is atomically single-use');
    assert.equal((await primary(prefix)).data.recoveryAvailable, false);
    const replacement = await primary(prefix + '/recovery', 'POST', proof);
    assert.equal(replacement.status, 200);
    assert.notEqual(replacement.data.recoveryKey, recovery);
    assert.equal((await signIn(browser(), { recoveryKey: recovery })).result.status, 401);

    const device = authenticator();
    async function registration(properties) {
      const options = await primary(prefix + '/passkeys/options', 'POST', proof);
      assert.equal(options.status, 200);
      return { id: options.data.id, label: '<fixture laptop>', credential: device.credential(options.data.options, true, properties) };
    }
    const wrongOrigin = await registration({ origin: 'https://attacker.invalid' });
    assert.equal((await primary(prefix + '/passkeys', 'POST', wrongOrigin)).status, 400);
    assert.equal((await primary(prefix + '/passkeys', 'POST', wrongOrigin)).status, 401, 'Failed challenges are consumed');
    assert.equal((await primary(prefix + '/passkeys', 'POST', await registration({ uv: false }))).status, 400);
    const registered = await primary(prefix + '/passkeys', 'POST', await registration());
    assert.equal(registered.status, 200, JSON.stringify(registered.data));
    assert.equal((await primary(prefix)).data.passkeys[0].label, '<fixture laptop>');
    const passkeyClient = browser();
    await passkeyClient('/api/csrf');
    const before = (await passkeyClient('/api/auth/check')).cookie;
    async function assertion(properties, client = passkeyClient) {
      const options = await client('/api/auth/passkey/options', 'POST', { username: 'fixture-admin' });
      assert.equal(options.status, 200);
      return { id: options.data.id, credential: device.credential(options.data.options, false, properties) };
    }
    for (const properties of [{ origin: 'https://attacker.invalid' }, { uv: false }, { badSignature: true }]) {
      assert.equal((await passkeyClient('/api/auth/passkey/verify', 'POST', await assertion(properties))).status, 401);
    }
    const goodAssertion = await assertion({ count: 2 });
    const signedIn = await passkeyClient('/api/auth/passkey/verify', 'POST', goodAssertion);
    assert.equal(signedIn.status, 200, JSON.stringify(signedIn.data));
    assert.notEqual(signedIn.cookie, before, 'Passkey sign-in regenerates the session');
    await passkeyClient('/api/csrf');
    assert.equal((await passkeyClient('/api/auth/passkey/verify', 'POST', goodAssertion)).status, 401, 'Signed assertions cannot replay');
    assert.equal((await passkeyClient('/api/auth/passkey/verify', 'POST', await assertion({ count: 1 }))).status, 401, 'Counter rollback is rejected');
    const expired = await assertion({ count: 3 });
    await db.query("UPDATE admin_auth_challenges SET expires_at=NOW()-INTERVAL '1 minute' WHERE id=$1", [expired.id]);
    assert.equal((await passkeyClient('/api/auth/passkey/verify', 'POST', expired)).status, 401);
    const noChallenge = await passkeyClient('/api/auth/passkey/options', 'POST', { username: 'nonexistent' });
    assert.equal(noChallenge.status, 200, 'Options do not disclose unknown usernames');
    assert.equal(noChallenge.data.options.allowCredentials, undefined);
    assert.equal((await passkeyClient('/api/auth/passkey/verify', 'POST',
      { id: noChallenge.data.id, credential: goodAssertion.credential })).status, 401);
    const disabledReq = { session: { userId: 'admin:' + stored.user_id, username: 'fixture-admin',
      credentialVersion: (await dal.users.getByUsername('fixture-admin')).credential_version, strongAuthAt: Date.now() },
    body: proof };
    await assert.rejects(disabled.registrationOptions(disabledReq), /AUTH_ORIGIN/);
    // Encryption availability must be checked before any enrollment is saved.
    await assert.rejects(disabled.beginTotp({ ...disabledReq,
      session: { ...disabledReq.session, username: 'fixture-other', userId: 'admin:' + (await dal.users.getByUsername('fixture-other')).id,
        credentialVersion: 0 } }), /persistent SESSION_SECRET/);

    const readonly = (await newToken(passkeyClient)).data;
    assert(readonly.token);
    assert.equal((await bearer(readonly.token, '/knowledge/search', 'POST', { query: 'fixture' })).status, 200);
    assert.equal((await bearer(readonly.token, '/boards', 'POST', {})).status, 403);
    assert.equal((await bearer(readonly.token, '/knowledge/documents', 'POST', {})).status, 403);
    const adminWithToken = await fetch(origin + prefix, { headers: { authorization: 'Bearer ' + readonly.token } });
    assert.equal(adminWithToken.status, 401, 'Bearer credentials never authenticate Admin routes');
    const writer = (await newToken(passkeyClient, ['boards:write', 'knowledge:write'])).data;
    assert.equal((await bearer(writer.token, '/boards')).status, 403, 'Write does not imply read');
    assert.equal((await bearer(writer.token, '/knowledge/search', 'POST', { query: 'fixture' })).status, 403);
    assert.equal((await bearer(writer.token, '/boards', 'POST', { boardId: 'bad slug', roleId: 'nexus', title: 'Bad', content: '' })).status, 400);
    await dal.frost.registerRole({ key: 'fixture-role', name: 'Fixture', tagline: '', image_url: '', accent_color: '#123456', sort_order: 0, visible: true });
    const boardInput = { boardId: 'fixture-token-board', roleId: 'fixture-role', title: 'Fixture publication',
      content: '# Synthetic fixture\n<script>not executable</script>', visibility: 'private' };
    const published = await bearer(writer.token, '/boards', 'POST', boardInput);
    assert.equal(published.status, 200, JSON.stringify(published.data));
    await dal.frost.registerRole({ key: 'forge', name: 'Forge', tagline: '', image_url: '', accent_color: '#123456', sort_order: 1, visible: true });
    const retiredWork = await bearer(writer.token, '/boards', 'POST', {
      ...boardInput, boardId: 'scout-forge-repository-status', roleId: 'forge',
    });
    assert.equal(retiredWork.status, 400, JSON.stringify(retiredWork.data));
    assert.match(retiredWork.data.error, /Work boards.*retired/);
    assert.equal(await dal.frost.getBoard('scout-forge-repository-status'), null);
    assert.equal((await bearer(readonly.token, '/boards/fixture-token-board')).data.board.content, boardInput.content);
    const boardRow = await dal.frost.getBoard('fixture-token-board');
    assert(!boardRow.body_html.includes('<script>'), 'Board rendering uses the production sanitizer');
    assert.equal(boardRow.metadata.access_token_id, writer.id);
    indexFailure = true;
    const warning = await bearer(writer.token, '/boards', 'POST', boardInput);
    assert.equal(warning.status, 200);
    assert.match(warning.data.warning, /indexing failed/);
    indexFailure = false;
    const knowledgeInput = { source_key: 'fixture/knowledge', title: 'Fixture external knowledge',
      content: 'Synthetic searchable fixture document', trust_domain: 'work' };
    const knowledgeWrite = await bearer(writer.token, '/knowledge/documents', 'POST', knowledgeInput);
    assert.equal(knowledgeWrite.status, 200, JSON.stringify(knowledgeWrite.data));
    assert.equal(knowledgeWrite.data.source_system, 'access-token');
    assert.equal((await bearer(writer.token, '/knowledge/documents', 'POST', { ...knowledgeInput, source_system: 'scout' })).status, 400);
    const knowledgeRead = await bearer(readonly.token, '/knowledge/get', 'POST', { source_system: 'access-token', source_key: knowledgeInput.source_key });
    assert.equal(knowledgeRead.data.content, knowledgeInput.content);
    assert.equal(knowledgeRead.data.metadata.access_token_id, writer.id);
    assert(indexCalls.length >= 3);

    mcpClient = new Client({ name: 'offline-copilot-fixture', version: '1.0.0' });
    await mcpClient.connect(new StreamableHTTPClientTransport(new URL(origin + '/api/access/mcp'),
      { requestInit: { headers: { Authorization: 'Bearer ' + readonly.token } } }));
    const tools = await mcpClient.listTools();
    assert.deepEqual(tools.tools.map(t => t.name).sort(), ['boards_get', 'boards_list', 'knowledge_get', 'knowledge_search']);
    const mcpRead = await mcpClient.callTool({ name: 'boards_get', arguments: { slug: boardInput.boardId } });
    assert.equal(JSON.parse(mcpRead.content[0].text).board.content, boardInput.content);
    assert.equal((await mcpClient.callTool({ name: 'boards_publish', arguments: boardInput })).isError, true);
    assert.equal((await mcpClient.callTool({ name: 'boards_get', arguments: { slug: 'missing' } })).isError, true);
    const writerClient = new Client({ name: 'offline-writer-fixture', version: '1.0.0' });
    try {
      await writerClient.connect(new StreamableHTTPClientTransport(new URL(origin + '/api/access/mcp'),
        { requestInit: { headers: { Authorization: 'Bearer ' + writer.token } } }));
      assert.deepEqual((await writerClient.listTools()).tools.map(t => t.name).sort(), ['boards_publish', 'knowledge_publish']);
      const write = await writerClient.callTool({ name: 'knowledge_publish', arguments: { ...knowledgeInput, content: 'Updated through real MCP' } });
      assert.notEqual(write.isError, true);
      assert.equal((await dal.knowledge.getBySource('access-token', knowledgeInput.source_key, ['work'])).content, 'Updated through real MCP');
    } finally { await writerClient.close(); }
    const overview = (await passkeyClient(prefix)).data;
    assert(!JSON.stringify(overview).includes(readonly.token));
    assert(!JSON.stringify(overview).includes(replacement.data.recoveryKey));
    assert(overview.tokens.some(t => t.last_used_at));
    const other = (await signIn(browser(), {}, 'fixture-other')).client;
    assert.equal((await other(prefix + '/personal-tokens/' + readonly.id, 'DELETE', {})).status, 404, 'Other accounts cannot revoke a personal token');
    assert.equal((await passkeyClient(prefix + '/personal-tokens/' + readonly.id, 'DELETE', {})).status, 200);
    assert.equal((await other(prefix + '/tokens/' + microsoftToken.id, 'DELETE', proof)).status, 200,
      'Another administrator can revoke a Microsoft-created system token');
    assert.equal((await bearer(microsoftToken.token, '/boards')).status, 401);
    assert.equal((await bearer(readonly.token, '/boards')).status, 401);
    await assert.rejects(mcpClient.listTools(), /401|Unauthorized|invalid/i);
    await mcpClient.close(); mcpClient = null;
    await db.query("UPDATE admin_access_tokens SET expires_at=NOW()-INTERVAL '1 second' WHERE id=$1", [writer.id]);
    assert.equal((await bearer(writer.token, '/boards', 'POST', boardInput)).status, 401);
    const rotationToken = (await newToken(passkeyClient)).data.token;
    const pending = await assertion({ count: 4 });
    const rotation = await passkeyClient('/api/admin/credentials', 'PUT', {
      ...proof, newPassword: 'Synthetic-replacement!73',
    });
    assert.equal(rotation.status, 200, JSON.stringify(rotation.data));
    assert.equal((await bearer(rotationToken, '/boards')).status, 401, 'Password rotation revokes tokens');
    assert.equal((await bearer(systemToken.token, '/boards')).status, 200, 'Password rotation leaves system tokens active');
    const systemOverview = (await other(prefix + '/tokens')).data;
    assert(systemOverview.tokens.some(token => token.id === systemToken.id));
    assert(!JSON.stringify(systemOverview).includes(systemToken.token), 'System token listings never reveal token secrets');
    await db.query("UPDATE admin_users SET role='viewer' WHERE username='fixture-other'");
    assert.equal((await other(prefix + '/tokens')).status, 200);
    const crossRoleCreated = (await other(prefix + '/tokens', 'POST', systemInput)).data;
    assert(crossRoleCreated.token);
    assert.equal((await other(prefix + '/tokens/' + systemToken.id, 'DELETE', proof)).status, 200);
    assert.equal((await other(prefix + '/tokens/' + crossRoleCreated.id, 'DELETE', proof)).status, 200);
    await db.query("UPDATE admin_users SET role='admin' WHERE username='fixture-other'");
    assert.equal((await ms(prefix + '/tokens/' + systemToken.id, 'DELETE', {})).status, 404,
      'The cross-role deletion already consumed the system token');
    assert.equal((await bearer(systemToken.token, '/boards')).status, 401);
    const expiringSystem = (await other(prefix + '/tokens', 'POST', systemInput)).data;
    await db.query("UPDATE system_access_tokens SET expires_at=NOW()-INTERVAL '1 second' WHERE id=$1", [expiringSystem.id]);
    assert.equal((await bearer(expiringSystem.token, '/boards')).status, 401, 'Expired system tokens are rejected');
    await dal.users.createUser('fixture-retiring', password);
    const retiring = (await signIn(browser(), {}, 'fixture-retiring')).client;
    const retainedSystem = (await retiring(prefix + '/tokens', 'POST', systemInput)).data;
    await db.query("DELETE FROM admin_users WHERE username='fixture-retiring'");
    assert.equal((await bearer(retainedSystem.token, '/boards')).status, 200, 'Creator account removal does not revoke system tokens');
    assert.equal((await other(prefix + '/tokens/' + retainedSystem.id, 'DELETE', proof)).status, 200);
    await db.query(`INSERT INTO system_access_tokens(created_by,label,token_hash,prefix,scopes,expires_at)
      SELECT 'ceiling-fixture','ceiling-fixture',md5(n::text),'fixture','["boards:read"]',NOW()+INTERVAL '1 day'
      FROM generate_series(1,49) n`);
    const concurrent = await Promise.all([other(prefix + '/tokens', 'POST', systemInput), ms(prefix + '/tokens', 'POST', systemInput)]);
    assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 400], 'Concurrent creation cannot exceed 50 active system tokens');
    await passkeyClient('/api/csrf');
    assert.equal((await passkeyClient('/api/auth/passkey/verify', 'POST', pending)).status, 401, 'Password rotation invalidates passkey challenges');
    assert.equal((await primary(prefix)).status, 401);
    const newProof = { currentPassword: 'Synthetic-replacement!73', recoveryKey: replacement.data.recoveryKey };
    const passkeyId = (await passkeyClient(prefix)).data.passkeys[0].id;
    assert.equal((await passkeyClient(prefix + '/passkeys/' + encodeURIComponent(passkeyId), 'DELETE',
      { currentPassword: 'wrong' })).status, 401);
    assert.equal((await passkeyClient(prefix + '/passkeys/' + encodeURIComponent(passkeyId), 'DELETE', newProof)).status, 200);
    assert.equal((await passkeyClient(prefix)).data.passkeys.length, 0);
    const removed = await assertion({ count: 5 });
    assert.equal((await passkeyClient('/api/auth/passkey/verify', 'POST', removed)).status, 401, 'Removed passkeys cannot authenticate');
    assert.equal((await passkeyClient(prefix + '/totp', 'DELETE', { currentPassword: newProof.currentPassword })).status, 200);
    assert.equal((await passkeyClient(prefix)).data.mfaEnabled, false);
    const afterDisable = await signIn(browser(), {});
    assert.equal(afterDisable.result.status, 401, 'The previous password stays invalid');
    const afterDisableLogin = await afterDisable.client('/api/login', 'POST',
      { username: 'fixture-admin', password: newProof.currentPassword });
    assert.equal(afterDisableLogin.status, 200, 'Disabling MFA restores password-only login');
    assert(audits.some(entry => entry[1] === 'token.knowledge.publish'));
    assert(!JSON.stringify(audits).includes(password));
    assert(!JSON.stringify(audits).includes(readonly.token));
    assert(!JSON.stringify(audits).includes(systemToken.token));
    await clientContracts(device);
    console.log('Account security: encrypted TOTP, replay rejection, single-use recovery, signed WebAuthn, scoped HTTP/MCP persistence, expiry, revocation and credential invalidation passed');
  } finally {
    if (mcpClient) await mcpClient.close();
    if (server) await new Promise(resolve => server.close(resolve));
    memory.clear();
    await db.close();
  }
}

async function clientContracts(device) {
  const options = { challenge: b64(crypto.randomBytes(32)), user: { id: b64('fixture-user') } };
  const signed = device.credential(options, true);
  let called = 0;
  const window = { isSecureContext: true, PublicKeyCredential: class {} };
  const context = vm.createContext({
    window, navigator: { credentials: { async create({ publicKey }) {
      called++;
      assert.equal(b64(publicKey.challenge), options.challenge);
      assert.equal(b64(publicKey.user.id), options.user.id);
      return { ...signed, rawId: Buffer.from(signed.rawId, 'base64url'),
        response: { clientDataJSON: Buffer.from(signed.response.clientDataJSON, 'base64url'),
          attestationObject: Buffer.from(signed.response.attestationObject, 'base64url'), getTransports: () => ['internal'] },
        getClientExtensionResults: () => ({}) };
    } } }, Uint8Array, atob, btoa,
  });
  vm.runInContext(read('public/js/authSession.js'), context);
  const result = await window.snfxAuthSession.credential(options, true);
  assert.equal(result.response.attestationObject, signed.response.attestationObject);
  assert.equal(called, 1);
  assert.equal(window.snfxAuthSession.factor(' 123456 ').code, '123456');
  assert.equal(window.snfxAuthSession.factor('athena-recovery_fixture').recoveryKey, 'athena-recovery_fixture');
  window.isSecureContext = false;
  await assert.rejects(window.snfxAuthSession.credential(options, true), /HTTPS/);

  const nodes = new Map();
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, { value: '', hidden: false, disabled: false, textContent: '', children: [],
      addEventListener(type, handler) { this[type] = handler; }, appendChild(child) { this.children.push(child); },
      replaceChildren(...children) { this.children = children; } });
    return nodes.get(id);
  }
  const calls = [];
  let mfaEnabled = false;
  let localAccount = true;
  const uiWindow = { snfxAuthSession: window.snfxAuthSession,
    confirm: () => true, addEventListener() {}, location: { origin: expectedOrigin } };
  uiWindow.snfxAuthSession.csrf = async () => 'fixture-csrf';
  const uiContext = vm.createContext({ window: uiWindow, Date, Array, Number, String, Error,
    document: { getElementById: node, createElement: id => node('generated:' + nodes.size + ':' + id),
      querySelectorAll: () => [{ value: 'boards:read' }] },
    fetch: async (url, init) => {
      calls.push({ url, ...init });
      let data;
      if (url.endsWith('/totp')) { mfaEnabled = false; data = { success: true }; }
      else if (url.endsWith('/totp/enable')) { mfaEnabled = true; data = { recoveryKey: 'fixture-recovery-reveal' }; }
      else if (url.endsWith('/tokens')) data = init.method === 'POST'
        ? { token: 'fixture-token-reveal' } : { localAccount, tokens: [] };
      else if (url.endsWith('/totp/setup')) data = { secret: 'fixture-manual-setup' };
      else data = { localAccount, message: 'Microsoft manages personal MFA.', mfaEnabled, recoveryAvailable: true, passkeysAvailable: true, mfaAvailable: true,
        passkeys: [{ id: 'fixture', label: '<img src=x onerror=alert(1)>' }], tokens: [] };
      return { ok: true, json: async () => data };
    },
  });
  vm.runInContext(read('public/js/account-security.js'), uiContext);
  await uiWindow.SNFXAccountSecurity.load();
  assert.equal(node('security-passkeys').children[0].children[0].textContent, 'Passkey: <img src=x onerror=alert(1)> ');
  assert.equal(node('security-totp-disable').disabled, true);
  node('security-password').value = password;
  await node('security-totp-setup').click();
  assert.equal(node('security-totp-secret').value, 'fixture-manual-setup');
  node('security-totp-code').value = '123456';
  await node('security-totp-enable').click();
  assert.equal(node('security-recovery-key').value, 'fixture-recovery-reveal');
  assert.equal(node('security-recovery-output').hidden, false);
  assert.equal(node('security-totp-setup').disabled, true, 'An action cannot re-enable a now-inapplicable button');
  assert.equal(node('security-totp-secret').value, '');
  await node('security-totp-disable').click();
  assert.equal(node('security-totp-disable').disabled, true);
  node('security-token-password').value = password;
  node('security-token-factor').value = '123456';
  node('security-token-name').value = 'Copilot';
  node('security-token-days').value = '30';
  await node('security-token-create').click();
  const creation = calls.find(call => call.url.endsWith('/tokens') && call.method === 'POST');
  assert.deepEqual(JSON.parse(creation.body), { currentPassword: password, code: '123456',
    label: 'Copilot', days: 30, scopes: ['boards:read'] });
  assert.equal(node('security-token-value').value, 'fixture-token-reveal');
  assert.equal(node('security-token-password').value, '');
  node('security-hide-secrets').click();
  assert.equal(node('security-token-value').value, '');
  assert.equal(node('security-token-output').hidden, true);
  localAccount = false;
  await uiWindow.SNFXAccountSecurity.load();
  assert.equal(node('security-controls').hidden, true, 'Microsoft personal MFA controls remain hidden');
  assert.equal(node('security-token-controls').hidden, false, 'Microsoft administrators can see system token controls');
  assert.equal(node('security-token-local-proof').hidden, true);
  assert.equal(node('security-token-microsoft-proof').hidden, false);
  await node('security-token-create').click();
  const microsoftCreation = calls.filter(call => call.url.endsWith('/tokens') && call.method === 'POST').at(-1);
  assert.deepEqual(JSON.parse(microsoftCreation.body), { label: 'Copilot', days: 30, scopes: ['boards:read'] },
    'Microsoft token creation does not send hidden local passwords or factors');

  let reauthenticated = false;
  uiWindow.SNFXMicrosoftSignIn = async () => { reauthenticated = true; };
  await node('security-token-reauthenticate').click();
  assert.equal(reauthenticated, true);
  assert.equal(node('security-token-value').value, '', 'Reauthentication clears revealed token secrets');

  const admin = read('public/js/admin.js');
  const start = admin.indexOf('    async function signInMicrosoft(');
  const end = admin.indexOf("    msBtn.addEventListener('click',", start);
  assert(start > 0 && end > start);
  let popupUrl;
  const oauthContext = vm.createContext({
    document: { getElementById: node }, publicSettingsReady: Promise.resolve(), msClientId: 'synthetic-client',
    MS_AUTH_URL: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize',
    MS_REDIRECT_URI: expectedOrigin + '/auth-redirect.html',
    generatePKCE: async () => ({ verifier: 'synthetic-verifier', challenge: 'synthetic-challenge' }),
    generateRandomString: () => 'synthetic-state', sessionStorage: { setItem() {} },
    URLSearchParams, JSON, console, setInterval: () => 1,
    window: { snfxAuthSession: { prepareSignIn: async () => {} }, addEventListener() {},
      open: url => { popupUrl = new URL(url); return { closed: false }; } },
  });
  vm.runInContext(admin.slice(start, end), oauthContext);
  await vm.runInContext('signInMicrosoft(true)', oauthContext);
  assert.equal(popupUrl.searchParams.get('prompt'), 'login', 'System-token step-up requires interactive provider login');
  assert.equal(popupUrl.searchParams.get('max_age'), '0');
  assert.deepEqual(JSON.parse(popupUrl.searchParams.get('claims')), { id_token: { auth_time: { essential: true } } });
  await vm.runInContext('signInMicrosoft()', oauthContext);
  assert.equal(popupUrl.searchParams.has('prompt'), false, 'Ordinary Microsoft sign-in behavior is unchanged');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
