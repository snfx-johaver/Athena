'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { createKeeperNativeRouter, resolveNativeKeeperScope } = require('../lib/keeperNativeRouter');
const { createKeeperRouter } = require('../lib/keeperRouter');
const { PRIVATE_KEEPER_OWNER } = require('../lib/keeperScope');
const { createKeeperRepository } = require('../migrate/keeperRepository');

async function main() {
  const db = new PGlite();
  const pool = { query: (...args) => db.query(...args), async connect() {
    return { query: (...args) => db.query(...args), release() {} };
  } };
  let server;
  try {
    for (const file of ['003_keeper.sql', '004_keeper_ontology.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', file), 'utf8'));
    }
    const repository = createKeeperRepository(pool);
    const input = {
      idempotency_key: 'native-shared-fixture', kind: 'service', name: 'Shared home service',
      observed_at: new Date().toISOString(), identities: [{ namespace: 'fixture', key: 'shared' }],
    };
    const entity = await repository.resolveEntity(PRIVATE_KEEPER_OWNER, input);
    await repository.resolveEntity('other-scope', { ...input, idempotency_key: 'other-scope' });
    const identity = {
      agentId: 'main', sessionKey: 'agent:main:cron:daily',
      runId: '123e4567-e89b-42d3-a456-426614174000',
    };
    assert.equal(resolveNativeKeeperScope(identity), PRIVATE_KEEPER_OWNER);
    for (const invalid of [
      { ...identity, agentId: '' }, { ...identity, runId: 'bad' },
      { ...identity, sessionKey: ' ' },
    ]) assert.equal(resolveNativeKeeperScope(invalid), null);
    assert.equal(resolveNativeKeeperScope({ ...identity, agentId: 'keeper' }), PRIVATE_KEEPER_OWNER,
      'Native delegated workers use the same knowledge capability');
    let runtime = 'openclaw';
    let domains = ['private', 'shared'];
    const app = express();
    app.use(express.json({ limit: '16kb' }));
    app.use('/native', createKeeperNativeRouter({
      pool, repository,
      extensions: {
        capabilities: async () => ({ ready: true }),
        traverse: async (owner, params) => ({ owner, ...params }),
        search: async (owner, params) => ({ owner, results: [], query: params.query }),
      },
      requireReadAuth(req, res, next) {
        if (req.get('authorization') !== 'Bearer fixture-read') return res.sendStatus(401);
        req.frostKnowledgeRuntime = runtime;
        req.frostKnowledgeDomains = domains;
        next();
      },
    }));
    app.use('/browser', createKeeperRouter({
      pool,
      requireAuth(req, res, next) {
        if (!req.get('x-fixture-login')) return res.sendStatus(401);
        req.session = { authenticated: true, username: req.get('x-fixture-login') };
        next();
      },
      verifyCsrfUnsafe: (_req, _res, next) => next(),
    }));
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = {
      authorization: 'Bearer fixture-read',
      'x-openclaw-agent-id': identity.agentId,
      'x-openclaw-session-key': identity.sessionKey,
      'x-openclaw-run-id': identity.runId,
    };
    const get = (route, overrides = {}) => fetch(base + route, { headers: { ...headers, ...overrides } });
    let response = await get('/native/entities?query=Shared');
    assert.equal(response.status, 200, 'Native cron reads need no SNFX task, run or conversation tables');
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual((await response.json()).entities.map(row => row.id), [entity.id]);
    for (const username of ['admin-one', 'admin-two']) {
      response = await fetch(base + '/browser/entities?query=Shared', { headers: { 'x-fixture-login': username } });
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).entities.map(row => row.id), [entity.id],
        'Authenticated cockpit accounts and native runs share the private/home store');
    }
    response = await fetch(base + '/browser/entities');
    assert.equal(response.status, 401);
    response = await get('/native/entities', { authorization: '' });
    assert.equal(response.status, 401);
    runtime = 'scout';
    response = await get('/native/entities');
    assert.equal(response.status, 403);
    runtime = 'openclaw';
    domains = ['shared'];
    response = await get('/native/entities');
    assert.equal(response.status, 403);
    domains = ['private', 'shared'];
    response = await get('/native/entities', { 'x-openclaw-run-id': 'bad' });
    assert.equal(response.status, 403);
    response = await get('/native/entities', {
      'x-openclaw-run-id': '223e4567-e89b-42d3-a456-426614174000',
    });
    assert.equal(response.status, 200, 'A new native run is not dependent on SNFX admission');
    response = await fetch(base + '/native/semantic/search', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'home', owner: 'other-scope' }),
    });
    assert.equal(response.status, 400, 'Tool arguments cannot switch the private store');
    response = await fetch(base + '/native/semantic/search', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'home' }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).owner, PRIVATE_KEEPER_OWNER);
    console.log('Keeper native: real shared-store reads without task tables, browser parity, service auth, domain isolation and input controls passed');
  } finally {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
