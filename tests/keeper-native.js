'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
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
  async search(owner, input) {
    repositoryCalls.push(['semantic', owner, input]);
    return { engine: 'pgvector', retrieval: 'semantic', results: [{ id: 'observation-1' }], provenance: [] };
  },
};

async function testPersistedOwnerBinding() {
  const { PGlite } = require('@electric-sql/pglite');
  const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
  const db = new PGlite({ extensions: { uuid_ossp } });
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8'));
    const context = {
      nativeAgent: { origin: 'openclaw-native-v1', sessionKey: identity.sessionKey, runId: identity.runId },
    };
    const { rows: [task] } = await db.query(
      `INSERT INTO frost_agent_tasks
       (owner,title,objective,status,runtime_id,agent_id,correlation_id,repository_context,started_at)
       VALUES ('owner-a','Fixture','Isolated owner binding','running','openclaw','main',
               'keeper-native-fixture',$1::jsonb,NOW()) RETURNING id`,
      [JSON.stringify(context)],
    );
    const { rows: [run] } = await db.query(
      "INSERT INTO frost_agent_runs(task_id,runtime_id,status) VALUES ($1,'openclaw','running') RETURNING id",
      [task.id],
    );
    assert.notEqual(run.id, identity.runId, 'SNFX run IDs and native run IDs are distinct identities');
    assert.equal(await resolveActiveNativeOwner(db, identity), 'owner-a');
    assert.equal(await resolveActiveNativeOwner(db, { ...identity, runId: run.id }), null,
      'an SNFX run ID cannot substitute for the persisted native run ID');

    const cases = [
      ['queued task', "UPDATE frost_agent_tasks SET status='queued'"],
      ['completed task', "UPDATE frost_agent_tasks SET status='completed',completed_at=NOW()"],
      ['cancelled task', "UPDATE frost_agent_tasks SET status='cancelled'"],
      ['unstarted task', 'UPDATE frost_agent_tasks SET started_at=NULL'],
      ['different task runtime', "UPDATE frost_agent_tasks SET runtime_id='copilot'"],
      ['specialist task', "UPDATE frost_agent_tasks SET agent_id='keeper'"],
      ['shared task', "UPDATE frost_agent_tasks SET sensitivity='shared'"],
      ['missing native context', "UPDATE frost_agent_tasks SET repository_context='{}'::jsonb"],
      ['wrong origin', `UPDATE frost_agent_tasks SET repository_context=
        jsonb_set(repository_context,'{nativeAgent,origin}','"legacy"'::jsonb)`],
      ['wrong session', `UPDATE frost_agent_tasks SET repository_context=
        jsonb_set(repository_context,'{nativeAgent,sessionKey}','"agent:main:another"'::jsonb)`],
      ['wrong native run', `UPDATE frost_agent_tasks SET repository_context=
        jsonb_set(repository_context,'{nativeAgent,runId}','"223e4567-e89b-42d3-a456-426614174000"'::jsonb)`],
      ['no SNFX run', 'DELETE FROM frost_agent_runs'],
      ['wrong run runtime', "UPDATE frost_agent_runs SET runtime_id='copilot'"],
      ['failed run', "UPDATE frost_agent_runs SET status='failed'"],
      ['completed run with stale running status', 'UPDATE frost_agent_runs SET completed_at=NOW()'],
      ['ambiguous run history', `INSERT INTO frost_agent_runs(task_id,runtime_id,status)
        SELECT task_id,runtime_id,'failed' FROM frost_agent_runs`],
      ['blank owner', "UPDATE frost_agent_tasks SET owner=' '"],
      ['invalid owner', "UPDATE frost_agent_tasks SET owner=E'owner\\ninvalid'"],
    ];
    for (const [label, sql] of cases) {
      await db.query('BEGIN');
      try {
        await db.exec(sql);
        assert.equal(await resolveActiveNativeOwner(db, identity), null, label);
      } finally {
        await db.query('ROLLBACK');
      }
      assert.equal(await resolveActiveNativeOwner(db, identity), 'owner-a',
        `${label}: rollback restores the distinguishing positive control`);
    }

    await db.query('BEGIN');
    try {
      const { rows: [parent] } = await db.query(
        `INSERT INTO frost_agent_tasks(owner,title,objective,runtime_id,agent_id,correlation_id)
         VALUES ('owner-a','Parent','Fixture','openclaw','main','fixture-parent') RETURNING id`,
      );
      await db.query('UPDATE frost_agent_tasks SET parent_task_id=$1 WHERE id=$2', [parent.id, task.id]);
      assert.equal(await resolveActiveNativeOwner(db, identity), null, 'delegated tasks are not admitted roots');
    } finally {
      await db.query('ROLLBACK');
    }

    await db.query('BEGIN');
    try {
      const { rows: [other] } = await db.query(
        `INSERT INTO frost_agent_tasks
         (owner,title,objective,status,runtime_id,agent_id,correlation_id,repository_context,started_at)
         VALUES ('owner-b','Other','Fixture','running','openclaw','main',
                 'keeper-native-other',$1::jsonb,NOW()) RETURNING id`,
        [JSON.stringify(context)],
      );
      await db.query(
        "INSERT INTO frost_agent_runs(task_id,runtime_id,status) VALUES ($1,'openclaw','running')", [other.id],
      );
      assert.equal(await resolveActiveNativeOwner(db, identity), null,
        'two independently active owners with the same native identity are ambiguous, not first-owner wins');
      await db.query(
        `UPDATE frost_agent_tasks SET repository_context=
         jsonb_set(repository_context,'{nativeAgent,sessionKey}','"agent:main:owner-b"'::jsonb)
         WHERE id=$1`, [other.id],
      );
      assert.equal(await resolveActiveNativeOwner(db, identity), 'owner-a');
      assert.equal(await resolveActiveNativeOwner(db, { ...identity, sessionKey: 'agent:main:owner-b' }), 'owner-b');
      await db.query("UPDATE frost_agent_tasks SET status='completed' WHERE id=$1", [task.id]);
      assert.equal(await resolveActiveNativeOwner(db, identity), null,
        'an ended owner-a task cannot borrow owner-b through a matching run ID alone');
    } finally {
      await db.query('ROLLBACK');
    }
    console.log('Keeper native persisted binding: real PostgreSQL task/run SQL and 20 boundary controls passed');
  } finally {
    await db.close();
  }
}

async function main() {
  await testPersistedOwnerBinding();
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
    const semantic = await response.json();
    assert.equal(semantic.retrieval, 'pgvector');
    assert.deepEqual(semantic.results, [{ id: 'observation-1' }],
      'Native search should expose the service result list rather than nesting its response object');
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
