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
    if (name === './db') return { getPool: () => ({ query: async (sql, params) => {
      queries.push({ sql, params }); return { rows: [] };
    } }) };
    if (name === './queue') return {};
    return normalRequire(name);
  };
  routerModule._compile(fs.readFileSync(file, 'utf8'), file);
  let user = 'alice', stale = false;
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use((req, res, next) => {
    if (user) req.session = { authenticated: true, username: user,
      createdAt: Date.now() - (stale ? 25 : 1) * 3600000, destroy(cb) { cb(); } };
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
      headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': 'fixture-csrf' } : {}) },
    });
    const text = await response.text();
    return { status: response.status, text, body: text.startsWith('{') ? JSON.parse(text) : null,
      cache: response.headers.get('cache-control') };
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
    assert.equal(stored, beforeUnreadable, 'unreadable configuration is not replaced with defaults');
    inaccessible = false;
    assert.equal((await req('/api/insights/settings', { clearCredentials: true })).body.credentialsConfigured, false);
    assert.equal(JSON.parse(stored).linkedin.clientId, 'original-publishing-id');
    const serverSource = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
    assert.match(serverSource, /app\.use\('\/social', sessionGuard\.requireAuthOrRedirect, verifyCsrfUnsafe, social\.router\)/,
      'production retains the real shared CSRF and auth boundaries');
    console.log('Social insights HTTP: real router auth, identity, encrypted persistence, masking, retention and invalid-write controls passed');
  } finally { await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
