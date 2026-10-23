'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const {
  createKeeperNativeRouter, nativeIdentity, resolveActiveNativeOwner,
} = require('../lib/keeperNativeRouter');

const identity = {
  agentId: 'main',
  sessionKey: 'agent:main:native-session',
  runId: '123e4567-e89b-42d3-a456-426614174000',
};
let active = true;
let duplicate = false;
let privateAccess = true;
let runtime = 'openclaw';
let repositoryCalls = [];
let poolCalls = [];
const pool = { async query(sql, params) {
  poolCalls.push({ sql, params });
  if (!active || params[0] !== identity.sessionKey || params[1] !== identity.runId) return { rows: [] };
  return { rows: duplicate ? [{ owner: 'owner-a' }, { owner: 'owner-b' }] : [{ owner: 'owner-a' }] };
} };
const repository = {
  async ontology() { repositoryCalls.push(['ontology']); return { entityKinds: ['person'] }; },
  async listEntities(owner, input) { repositoryCalls.push(['entities', owner, input]); return [{ id: 'entity-1' }]; },
  async listObservations(owner, input) { repositoryCalls.push(['observations', owner, input]); return []; },
  async history(owner, id) { repositoryCalls.push(['history', owner, id]); return id === 'obs-1' ? [{ revision: 1 }] : []; },
  async listState(owner, input) { repositoryCalls.push(['state', owner, input]); return []; },
};
const extensions = {
  async capabilities() { repositoryCalls.push(['capabilities']); return { age: true, pgvector: true }; },
  async traverse(owner, input) { repositoryCalls.push(['traverse', owner, input]); return { edges: [] }; },
  async search(owner, input) { repositoryCalls.push(['semantic', owner, input]); return []; },
};

async function main() {
  assert.deepEqual(nativeIdentity({ get: key => ({
    'x-openclaw-agent-id': identity.agentId,
    'x-openclaw-session-key': identity.sessionKey,
    'x-openclaw-run-id': identity.runId,
  })[key] }), identity);
  for (const invalid of [
    { ...identity, agentId: 'keeper' },
    { ...identity, sessionKey: ` ${identity.sessionKey}` },
    { ...identity, runId: 'not-a-uuid' },
  ]) assert.equal(await resolveActiveNativeOwner(pool, invalid), null);
  assert.equal(await resolveActiveNativeOwner(pool, identity), 'owner-a');
  assert.deepEqual(poolCalls.at(-1).params, [identity.sessionKey, identity.runId]);
  assert.match(poolCalls.at(-1).sql, /t\.status = 'running'/);
  assert.match(poolCalls.at(-1).sql, /r\.status = 'running' AND r\.completed_at IS NULL/);
  assert.match(poolCalls.at(-1).sql, /count\(\*\) FROM frost_agent_runs active/);
  assert.match(poolCalls.at(-1).sql, /t\.agent_id = 'main'/);
  duplicate = true;
  assert.equal(await resolveActiveNativeOwner(pool, identity), null);
  duplicate = false;

  const app = express();
  app.use(express.json());
  app.use('/api/frost/keeper-native', createKeeperNativeRouter({
    pool, repository, extensions,
    requireReadAuth(req, res, next) {
      if (req.get('authorization') !== 'Bearer test-service-token') {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      req.frostKnowledgeRuntime = runtime;
      req.frostKnowledgeDomains = privateAccess ? ['private', 'shared'] : ['shared'];
      return next();
    },
  }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/frost/keeper-native`;
  const headers = {
    authorization: 'Bearer test-service-token',
    'x-openclaw-agent-id': identity.agentId,
    'x-openclaw-session-key': identity.sessionKey,
    'x-openclaw-run-id': identity.runId,
    'content-type': 'application/json',
  };
  async function request(route, options = {}) {
    return fetch(base + route, { headers, ...options });
  }
  try {
    for (const route of ['/capabilities', '/ontology', '/entities?query=me&limit=2',
      '/observations?entity_id=entity-1', '/observations/obs-1/history', '/state']) {
      const response = await request(route);
      assert.equal(response.status, 200, route);
    }
    let response = await request('/graph/traverse', {
      method: 'POST', body: JSON.stringify({ entity_id: 'entity-1', depth: 2 }),
    });
    assert.equal(response.status, 200);
    response = await request('/semantic/search', {
      method: 'POST', body: JSON.stringify({ query: 'favourite colour', limit: 3 }),
    });
    assert.equal(response.status, 200);
    assert.ok(repositoryCalls.every(call => call[1] === undefined || call[1] === 'owner-a'));
    assert.deepEqual(repositoryCalls.find(call => call[0] === 'entities'),
      ['entities', 'owner-a', { query: 'me', limit: '2' }]);
    assert.deepEqual(repositoryCalls.find(call => call[0] === 'history'),
      ['history', 'owner-a', 'obs-1']);
    assert.deepEqual(repositoryCalls.find(call => call[0] === 'traverse'),
      ['traverse', 'owner-a', { entity_id: 'entity-1', depth: 2 }]);
    assert.deepEqual(repositoryCalls.find(call => call[0] === 'semantic'),
      ['semantic', 'owner-a', { query: 'favourite colour', limit: 3 }]);

    const previous = repositoryCalls.length;
    response = await request('/semantic/search', {
      method: 'POST', body: JSON.stringify({ query: 'x', owner: 'attacker' }),
    });
    assert.equal(response.status, 400);
    assert.equal(repositoryCalls.length, previous);
    response = await request('/graph/traverse', {
      method: 'POST', body: JSON.stringify({ entity_id: 'entity-1', owner_id: 'attacker' }),
    });
    assert.equal(response.status, 400);
    response = await request('/semantic/index', { method: 'POST', body: JSON.stringify({ observation_ids: [] }) });
    assert.equal(response.status, 404, 'native bridge exposes no indexing/write endpoint');

    privateAccess = false;
    response = await request('/ontology');
    assert.equal(response.status, 403, 'openclaw read token must include the private domain');
    privateAccess = true;
    runtime = 'scout';
    response = await request('/ontology');
    assert.equal(response.status, 403, 'service bearer must identify OpenClaw, not any service runtime');
    runtime = 'openclaw';
    response = await fetch(base + '/ontology', { headers: {
      ...headers, authorization: 'Bearer invalid',
    } });
    assert.equal(response.status, 401);
    response = await fetch(base + '/ontology', { headers: { ...headers, 'x-openclaw-run-id': 'bad' } });
    assert.equal(response.status, 403);
    response = await fetch(base + '/ontology', { headers: {
      ...headers, 'x-openclaw-run-id': '223e4567-e89b-42d3-a456-426614174000',
    } });
    assert.equal(response.status, 403, 'a valid but unbound runtime run ID cannot borrow the active owner');
    response = await fetch(base + '/ontology', { headers: { ...headers, 'x-openclaw-agent-id': 'keeper' } });
    assert.equal(response.status, 403);
    active = false;
    const beforeNoOwner = repositoryCalls.length;
    response = await request('/ontology');
    assert.equal(response.status, 403, 'unbound native sessions, including cron, have no owner fallback');
    assert.equal(repositoryCalls.length, beforeNoOwner);
  } finally {
    active = true;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  console.log('Keeper native owner bridge: active owner binding, auth, bounded read routing and unbound-session denial passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
