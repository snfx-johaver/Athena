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
  const accounts = [];
  let memberId = 'fixture-member';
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
            const existing = accounts.find(row => row.user_id === params[0] && row.provider_account_id === params[1]);
            linkedinAccount = { id: existing?.id || `00000000-0000-4000-8000-${String(accounts.length + 1).padStart(12, '0')}`,
              user_id: params[0], session_username: params[0].slice(0, -7), provider: 'linkedin',
              provider_account_id: params[1], updated_at: new Date().toISOString(),
              account_name: params[2], access_token: params[3], scopes: params[6],
              token_expires_at: new Date(Date.now() + params[5] * 1000).toISOString() };
            if (existing) accounts.splice(accounts.indexOf(existing), 1);
            accounts.push(linkedinAccount);
            return { rows: [{ id: linkedinAccount.id }] };
          }
          if (sql.includes('FROM social_accounts a')) {
            if (rejectAccountRead) throw new Error('fixture LinkedIn account unreadable');
            const candidates = accounts.filter(row => /a\.id = \$1/.test(sql)
              ? row.id === params[0] : row.session_username === params[0]);
            candidates.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id));
            return { rows: candidates.slice(0, 1) };
          }
          if (/^\s*SELECT\b/.test(sql) && sql.includes('FROM social_accounts WHERE')) {
            const rows = accounts.filter(row => params.length === 2
              ? (row.user_id === params[0] && row.provider !== 'linkedin')
                || (row.id === params[1] && row.provider === 'linkedin')
              : row.user_id === params[0]);
            return { rows: rows.map(({ id, provider, account_name, token_expires_at }) =>
              ({ id, provider, account_name, token_expires_at })) };
          }
          if (sql.includes('DELETE FROM social_accounts')) {
            const index = accounts.findIndex(row => row.id === params[0]
              && (sql.includes("provider = 'linkedin'") ? row.provider === 'linkedin' : row.user_id === params[1]));
            if (index >= 0) accounts.splice(index, 1);
            return { rows: [] };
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
      async getProfile() { return { id: memberId, name: 'Fixture member' }; }
    };
    if (name === '../lib/socialInsights') {
      const actual = normalRequire(name);
      return { ...actual, createInsightsService: options => actual.createInsightsService({
        ...options,
        fetchImpl: async (url, init) => {
          assert.equal(new URL(url).hostname, 'api.linkedin.com', 'fixture reports never access a live provider');
          assert.equal(init.headers.Authorization, 'Bearer fixture-token');
          return { ok: true, json: async () => ({ elements: [{
            count: 7, metricType: new URL(url).searchParams.get('queryType'),
            dateRange: { start: { year: 2026, month: 11, day: 17 } },
          }] }) };
        },
      }) };
    }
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
    if (['PUT', 'POST', 'PATCH', 'DELETE'].includes(req.method)
      && req.get('X-CSRF-Token') !== 'fixture-csrf') return res.sendStatus(403);
    next();
  }, routerModule.exports.router || routerModule.exports);
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  async function req(route, body, csrf = true, method) {
    const response = await fetch(url + '/social' + route, {
      ...(body === undefined ? {} : { method: 'PUT', body: JSON.stringify(body) }),
      ...(method ? { method } : {}),
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': 'fixture-csrf' } : {}) },
    });
    const text = await response.text();
    return { status: response.status, text, body: /^[{[]/.test(text) ? JSON.parse(text) : null,
      cache: response.headers.get('cache-control'), location: response.headers.get('location') };
  }
  try {
    user = null;
    for (const route of ['/api/insights', '/api/insights/settings', '/api/status', '/api/accounts']) {
      assert.equal((await req(route)).status, 401);
    }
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
      profileAccess: 'basic', analyticsEnabled: true, sharedConnection: false,
    } });
    assert.equal(unified.status, 200);
    assert.deepEqual(unified.body.linkedin, {
      clientId: 'unified-fixture-app', clientSecret: '••••••••', redirectUri: 'https://fixture.invalid/callback',
      profileAccess: 'basic', analyticsEnabled: true, sharedConnection: false,
    });
    assert.ok(!unified.text.includes('fixture-client-secret') && !stored.includes('fixture-client-secret'));
    assert.ok(JSON.parse(stored).linkedin.clientSecret.startsWith('enc:'));
    assert.equal((await req('/api/admin/settings')).body.linkedin.profileAccess, 'basic');
    assert.equal((await req('/api/insights/settings')).body.credentialsConfigured, false, 'unified LinkedIn save preserves Google settings');
    await req('/api/admin/settings', { linkedin: { clientSecret: '••••••••' } });
    assert.equal(routerModule.exports.loadSocialSettings(true).linkedin.clientSecret, 'fixture-client-secret');
    const beforeBadLinkedIn = stored;
    for (const linkedin of [{ profileAccess: 'unsupported' }, { analyticsEnabled: 'yes' },
      { sharedConnection: 'yes' }, { sharedAccountId: '00000000-0000-4000-8000-000000000001' },
      { clientId: {} }, null, []]) {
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
    const sharedId = linkedinAccount.id;
    user = 'alice';
    const personalReport = await req('/api/insights?days=7');
    assert.equal(personalReport.body.linkedin.state, 'not_connected', 'another login cannot use this connection before explicit sharing');
    user = 'bob';
    const shared = await req('/api/admin/settings', { linkedin: { sharedConnection: true } });
    assert.equal(shared.status, 200);
    assert.equal(shared.body.linkedin.sharedConnection, true);
    assert.equal(JSON.parse(stored).linkedin.sharedAccountId, sharedId, 'sharing pins the current owner-selected account');
    user = 'alice';
    const alignedStatus = await req('/api/status');
    const alignedReport = await req('/api/insights?days=7');
    assert.equal(alignedStatus.body.linkedinReporting.state, 'granted');
    assert.equal(alignedStatus.body.linkedin.connectionScope, 'shared');
    assert.equal(alignedReport.body.linkedin.state, 'ready', 'switching scope invalidates the previously cached missing account');
    assert.equal(alignedReport.body.linkedin.totals.IMPRESSION, 7);
    assert.equal(alignedReport.body.linkedin.accountName, alignedStatus.body.linkedin.accountName);
    assert.equal(alignedReport.body.linkedin.connectionScope, 'shared');
    assert.ok(queries.some(q => q.sql.includes('FROM social_posts p') && q.params[0] === 'alice'),
      'sharing a connection does not share post ownership or publishing counts');
    const listed = await req('/api/accounts');
    assert.deepEqual(listed.body.map(row => row.id), [sharedId], 'account UI exposes the same selected connection to another login');
    assert.ok(!JSON.stringify([alignedStatus, alignedReport, listed]).includes('fixture-token'));
    await req('/api/admin/settings', { linkedin: { clientSecret: '••••••••', sharedConnection: true } });
    assert.equal(JSON.parse(stored).linkedin.sharedAccountId, sharedId, 'saving from another login does not silently replace the shared selection');

    memberId = 'replacement-member';
    const replacement = await req('/api/oauth/linkedin');
    await req('/api/oauth/linkedin/callback?code=fixture-code&state=' + new URL(replacement.body.url).searchParams.get('state'));
    const replacementId = JSON.parse(stored).linkedin.sharedAccountId;
    assert.notEqual(replacementId, sharedId, 'new consent replaces the explicit shared selection even across app-scoped member IDs');
    const replacementAccount = linkedinAccount;
    const pinned = accounts.find(row => row.id === sharedId);
    pinned.updated_at = '2099-01-01T00:00:00Z';
    user = 'bob';
    assert.deepEqual((await req('/api/accounts')).body.map(row => row.id), [replacementId],
      'a newer timestamp on an older account cannot switch the shared account');
    assert.equal((await req('/api/status')).body.linkedinReporting.state, 'granted');
    await req('/api/insights?days=7');
    assert.equal((await req('/api/accounts/' + replacementId, undefined, false, 'DELETE')).status, 403);
    assert.equal((await req('/api/accounts/' + replacementId, undefined, true, 'DELETE')).status, 200);
    assert.ok(!accounts.includes(replacementAccount), 'disconnecting the shared connection from another authorized login removes the selected row');
    assert.equal((await req('/api/status')).body.linkedinReporting.state, 'not_linked');
    assert.equal((await req('/api/insights?days=7')).body.linkedin.state, 'not_connected',
      'a missing pinned account never falls back to another owner or older token');
    accounts.push(replacementAccount);
    await req('/api/admin/settings', { linkedin: { sharedConnection: false } });
    assert.equal(JSON.parse(stored).linkedin.sharedAccountId, undefined);
    assert.equal((await req('/api/status')).body.linkedin.connectionScope, 'personal');
    assert.deepEqual((await req('/api/accounts')).body.map(row => row.id), [sharedId], 'disabling sharing restores per-login account lists');
    linkedinAccount = pinned;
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
