'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const crypto = require('node:crypto');
const express = require('express');
const sessionGuard = require('../lib/sessionGuard');

async function main() {
  const file = path.join(__dirname, '../social/router.js');
  const realFs = require('node:fs');
  let stored = JSON.stringify({ linkedin: { clientId: 'original-publishing-id' } });
  let inaccessible = false;
  let linkedinAccount = null, rejectAccountWrite = false, rejectAccountRead = false;
  let linkedinScopes = 'openid profile w_member_social';
  const queries = [];
  const sandboxFs = { ...realFs,
    existsSync(p) { return String(p).endsWith('social-settings.json') ? true : realFs.existsSync(p); },
    readFileSync(p, ...args) {
      if (!String(p).endsWith('social-settings.json')) return realFs.readFileSync(p, ...args);
      if (inaccessible) throw new Error('test unreadable settings');
      return stored;
    },
    writeFileSync(p, value) {
      assert.ok(String(p).endsWith('social-settings.json'), 'the sandbox never writes production settings');
      stored = value;
    },
  };
  const routerModule = new Module(file, module);
  routerModule.filename = file;
  routerModule.paths = Module._nodeModulePaths(path.dirname(file));
  const normalRequire = routerModule.require.bind(routerModule);
  routerModule.require = function (name) {
    if (name === 'fs') return sandboxFs;
    if (name === 'net') return { createConnection() { throw new Error('fixture Redis unavailable'); } };
    if (name === './db') return {
      getOrCreateSocialUser: async username => ({ id: username + '-social' }),
      getPool: () => ({
        connect: async () => ({ query: async () => ({ rows: [] }), release() {} }),
        query: async (sql, params) => {
          queries.push({ sql, params });
          if (sql.includes('FROM pg_tables')) return { rows: [{}, {}, {}] };
          if (sql.includes('SELECT COUNT(*)')) return { rows: [{ count: '0' }] };
          if (sql.includes('INSERT INTO social_accounts')) {
            if (rejectAccountWrite) throw new Error('fixture account write failed');
            linkedinAccount = { account_name: params[2], access_token: params[3], scopes: params[6],
              token_expires_at: new Date(Date.now() + params[5] * 1000).toISOString() };
          }
          if (sql.includes('SELECT a.account_name')) {
            if (rejectAccountRead) throw new Error('fixture LinkedIn account unreadable');
            return { rows: linkedinAccount ? [linkedinAccount] : [] };
          }
          return { rows: [] };
        },
      }),
    };
    if (name === './providers/linkedinProvider') return class extends require('../social/providers/linkedinProvider') {
      async exchangeCode(code) {
        assert.equal(code, 'fixture-code');
        return { accessToken: 'fixture-token', expiresIn: 3600, scope: linkedinScopes };
      }
      async getProfile() { return { id: 'fixture-member', name: 'Fixture member' }; }
    };
    if (name === './queue') return {};
    return normalRequire(name);
  };
  routerModule._compile(fs.readFileSync(file, 'utf8'), file);
  let user = 'alice', stale = false;
  const fixtureSession = {};
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use((req, res, next) => {
    if (user) req.session = Object.assign(fixtureSession, { authenticated: true, username: user,
      createdAt: Date.now() - (stale ? 25 : 1) * 3600000, destroy(cb) { cb(); } });
    next();
  });
  app.use('/social', sessionGuard.requireAuthOrRedirect, (req, res, next) => {
    if (req.method === 'PUT' && req.get('X-CSRF-Token') !== 'fixture-csrf') return res.sendStatus(403);
    next();
  }, routerModule.exports.router || routerModule.exports);
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  async function req(route, body, csrf = true) {
    const response = await fetch(url + '/social' + route, {
      ...(body === undefined ? {} : { method: 'PUT', body: JSON.stringify(body) }),
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': 'fixture-csrf' } : {}) },
    });
    const text = await response.text();
    return { status: response.status, text, body: text.startsWith('{') ? JSON.parse(text) : null,
      cache: response.headers.get('cache-control'), location: response.headers.get('location') };
  }
  try {
    user = null;
    for (const route of ['/api/insights', '/api/insights/settings']) assert.equal((await req(route)).status, 401);
    assert.equal((await req('/api/insights/settings', {})).status, 401);
    user = 'alice'; stale = true;
    assert.equal((await req('/api/insights')).status, 401);
    stale = false;
    assert.equal((await req('/api/insights/settings', {}, false)).status, 403);
    assert.equal((await req('/api/insights?days=999')).status, 400);
    const response = await req('/api/insights?days=7');
    assert.equal(response.status, 200);
    assert.match(response.cache, /no-store/);
    assert.equal(response.body.linkedin.state, 'not_connected');
    assert.equal(response.body.website.state, 'setup_required');
    assert.ok(queries.every(q => q.params[0] === 'alice'));
    user = 'bob';
    await req('/api/insights?days=7');
    assert.ok(queries.slice(2).every(q => q.params[0] === 'bob'));
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const account = JSON.stringify({ type: 'service_account',
      client_email: 'fixture@fixture.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
    const saved = await req('/api/insights/settings', {
      propertyId: '12345', serviceAccountJson: account, linkedinAnalyticsEnabled: true,
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.credentialsConfigured, true);
    assert.equal(saved.body.linkedinAnalyticsEnabled, true);
    assert.ok(JSON.parse(stored).analytics.serviceAccountJson.startsWith('enc:'), 'report key is encrypted on disk');
    assert.ok(!stored.includes('PRIVATE KEY'));
    assert.equal(JSON.parse(stored).linkedin.clientId, 'original-publishing-id', 'report setup preserves publishing credentials');
    for (const route of ['/api/insights/settings', '/api/admin/settings']) {
      const read = await req(route);
      assert.ok(!read.text.includes('PRIVATE KEY') && !read.text.includes('private_key') && !read.text.includes('enc:'), 'no settings reader returns secret key material');
    }
    const prior = JSON.parse(stored).analytics.serviceAccountJson;
    await req('/api/insights/settings', { serviceAccountJson: '' });
    const changed = JSON.parse(stored).analytics.serviceAccountJson;
    assert.notEqual(changed, prior, 'saving uses a fresh encryption IV');
    assert.equal((await req('/api/insights/settings')).body.credentialsConfigured, true);
    const beforeInvalid = stored;
    assert.equal((await req('/api/insights/settings', { propertyId: 'G-not-a-property' })).status, 400);
    assert.equal(stored, beforeInvalid, 'invalid input cannot alter stored access');
    assert.equal((await req('/api/insights/settings', { linkedinAnalyticsEnabled: false })).status, 200);
    const beforeUnreadable = stored;
    inaccessible = true;
    assert.equal((await req('/api/insights/settings')).status, 500);
    assert.equal((await req('/api/insights/settings', { clearCredentials: true })).status, 500);
    assert.equal((await req('/api/admin/settings')).status, 500);
    assert.equal((await req('/api/admin/settings', { linkedin: { clientId: 'must-not-write' } })).status, 500);
    assert.equal(stored, beforeUnreadable, 'unreadable configuration is not replaced with defaults');
    inaccessible = false;
    assert.equal((await req('/api/insights/settings', { clearCredentials: true })).body.credentialsConfigured, false);
    assert.equal(JSON.parse(stored).linkedin.clientId, 'original-publishing-id');
    assert.equal((await req('/api/insights?days=7')).body.linkedin.state, 'not_connected');
    const unified = await req('/api/admin/settings', { linkedin: {
      clientId: 'unified-fixture-app', clientSecret: 'fixture-client-secret', redirectUri: 'https://fixture.invalid/callback',
      profileAccess: 'basic', analyticsEnabled: true,
    } });
    assert.equal(unified.status, 200);
    assert.deepEqual(unified.body.linkedin, {
      clientId: 'unified-fixture-app', clientSecret: '••••••••', redirectUri: 'https://fixture.invalid/callback',
      profileAccess: 'basic', analyticsEnabled: true,
    });
    assert.ok(!unified.text.includes('fixture-client-secret') && !stored.includes('fixture-client-secret'));
    assert.ok(JSON.parse(stored).linkedin.clientSecret.startsWith('enc:'));
    assert.equal((await req('/api/admin/settings')).body.linkedin.profileAccess, 'basic');
    assert.equal((await req('/api/insights/settings')).body.credentialsConfigured, false, 'unified LinkedIn save preserves Google settings');
    await req('/api/admin/settings', { linkedin: { clientSecret: '••••••••' } });
    assert.equal(routerModule.exports.loadSocialSettings(true).linkedin.clientSecret, 'fixture-client-secret');
    const beforeBadLinkedIn = stored;
    for (const linkedin of [{ profileAccess: 'unsupported' }, { analyticsEnabled: 'yes' }, { clientId: {} }, null, []]) {
      assert.equal((await req('/api/admin/settings', { linkedin })).status, 400);
      assert.equal(stored, beforeBadLinkedIn, 'invalid unified settings cannot partly overwrite credentials');
    }
    const start = await req('/api/oauth/linkedin');
    const authorization = new URL(start.body.url);
    assert.equal(authorization.searchParams.get('scope'), 'r_basicprofile w_member_social r_member_postAnalytics');
    assert.equal(authorization.searchParams.get('client_id'), 'unified-fixture-app');
    const state = new URL(start.body.url).searchParams.get('state');
    const callback = await req('/api/oauth/linkedin/callback?code=fixture-code&state=' + state);
    assert.equal(callback.status, 302);
    assert.equal(callback.location, '/admin?connected=linkedin#integrations/social');
    assert.equal((await req('/api/insights?days=7')).body.linkedin.state, 'permission_required',
      'successful reconnection invalidates the previously cached missing account immediately');
    rejectAccountWrite = true;
    const retry = await req('/api/oauth/linkedin');
    const retryState = new URL(retry.body.url).searchParams.get('state');
    const rejected = await req('/api/oauth/linkedin/callback?code=fixture-code&state=' + retryState);
    assert.match(rejected.location, /oauth_error=linkedin_failed/);
    const beforeCachedRead = queries.length;
    assert.equal((await req('/api/insights?days=7')).body.linkedin.state, 'permission_required');
    assert.equal(queries.length, beforeCachedRead, 'a failed account write does not invalidate existing reports');
    const postingStatus = await req('/api/status');
    assert.match(postingStatus.cache, /no-store/);
    assert.equal(postingStatus.body.linkedinReporting.state, 'permission_required');
    linkedinScopes = 'r_basicprofile w_member_social r_member_postAnalytics';
    rejectAccountWrite = false;
    const approved = await req('/api/oauth/linkedin');
    await req('/api/oauth/linkedin/callback?code=fixture-code&state=' + new URL(approved.body.url).searchParams.get('state'));
    const approvedStatus = await req('/api/status');
    assert.equal(approvedStatus.body.linkedinReporting.state, 'granted',
      'approved consent is projected from the actual saved token scopes, not the opt-in checkbox');
    assert.equal(approvedStatus.body.linkedin.expiresAt, linkedinAccount.token_expires_at,
      'status uses the expiry written by the successful callback');
    assert.ok(!approvedStatus.text.includes('fixture-token'), 'connection status never returns the access token');
    for (const query of queries.filter(q => q.sql.includes('SELECT a.account_name'))) {
      assert.match(query.sql, /ORDER BY a\.updated_at DESC, a\.id DESC/,
        'status and reports select the same most recently updated account');
    }
    linkedinAccount.token_expires_at = new Date(Date.now() - 1000).toISOString();
    const expiredStatus = await req('/api/status');
    assert.equal(expiredStatus.body.linkedinReporting.state, 'expired', 'scope alone cannot claim usable report access');
    rejectAccountRead = true;
    const failedStatus = await req('/api/status');
    assert.equal(failedStatus.body.linkedin.state, 'unavailable');
    assert.equal(failedStatus.body.linkedinReporting.state, 'unavailable',
      'failed account reads are not presented as disconnected or approved');
    const serverSource = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
    assert.match(serverSource, /app\.use\('\/social', sessionGuard\.requireAuthOrRedirect, verifyCsrfUnsafe, social\.router\)/,
      'production retains the real shared CSRF and auth boundaries');
    console.log('Social insights HTTP: real router auth, identity, encrypted persistence, masking, retention and invalid-write controls passed');
  } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
