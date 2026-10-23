'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const { Pool } = require('pg');
const { createKeeperExtensions } = require('../lib/keeperExtensions');
const { createKeeperNativeRouter } = require('../lib/keeperNativeRouter');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { applyKeeperExtensionsMigration, applyKeeperMigration } = require('../migrate/keeperMigration');
const sharedKnowledge = require('../lib/sharedKnowledge');

const routePath = '/api/frost/keeper-native';
const applicationRoot = path.join(__dirname, '..');

function serverFunction(source, name) {
  const match = source.match(new RegExp(`^function ${name}\\([^]*?^}`, 'm'));
  assert.ok(match, `The shipped server.js must define ${name}`);
  return match[0];
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    if (!server?.listening) return resolve();
    server.close(error => error ? reject(error) : resolve());
  });
}

function databaseConnectionString() {
  const connectionString = process.env.KEEPER_TEST_DATABASE_URL;
  if (!process.env.KEEPER_TEST_DATABASE_HOST) return connectionString;
  const url = new URL(connectionString);
  url.hostname = process.env.KEEPER_TEST_DATABASE_HOST;
  return url.toString();
}

async function main() {
  if (process.env.KEEPER_TEST_ALLOW_DISPOSABLE !== 'yes'
      || !process.env.KEEPER_TEST_DATABASE_URL) {
    throw new Error('Composed Keeper acceptance requires explicit disposable keeper_test_* database settings');
  }
  const certificateFile = process.env.KEEPER_FIXTURE_TLS_CERT_FILE;
  const keyFile = process.env.KEEPER_FIXTURE_TLS_KEY_FILE;
  const caFile = process.env.NODE_EXTRA_CA_CERTS;
  if (![certificateFile, keyFile, caFile].every(file => file && fs.existsSync(file))) {
    throw new Error('Composed Keeper acceptance requires fixture TLS cert, key, and NODE_EXTRA_CA_CERTS files');
  }

  const pool = new Pool({
    connectionString: databaseConnectionString(),
    max: 6,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 1000,
  });
  let embeddingServer;
  let routerServer;
  let taskId;
  let duplicateTaskId;
  let owner;
  const previousReadToken = process.env.SNFX_KNOWLEDGE_READ_TOKEN;
  try {
    const { rows: [database] } = await pool.query(
      `SELECT current_database() AS name,current_setting('server_version_num')::int AS version_num`,
    );
    assert.match(database.name, /^keeper_test_[a-z0-9_]+$/i,
      'Refusing schema installation outside a disposable keeper_test_* database');
    assert(database.version_num >= 170000 && database.version_num < 180000,
      'Composed acceptance requires PostgreSQL 17');
    const { rows: extensionRows } = await pool.query(
      `SELECT e.extname,e.extversion,n.nspname FROM pg_extension e
       JOIN pg_namespace n ON n.oid=e.extnamespace
       WHERE e.extname IN ('age','vector','vchord')`,
    );
    const installed = new Map(extensionRows.map(row => [row.extname, row]));
    assert.equal(installed.get('age')?.extversion, '1.7.0');
    assert.equal(installed.get('age')?.nspname, 'ag_catalog');
    assert.equal(installed.get('vector')?.extversion, '0.8.1');
    assert.equal(installed.get('vchord')?.extversion, '0.5.3');

    await pool.query(fs.readFileSync(path.join(applicationRoot, 'migrate', 'schema.sql'), 'utf8'));
    await applyKeeperMigration(pool);
    await applyKeeperExtensionsMigration(pool);

    const embeddingRequests = [];
    embeddingServer = http.createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/embeddings') {
        res.writeHead(404).end();
        return;
      }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 16 * 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.equal(body.model, 'keeper-fixture-3d');
      assert.equal(typeof body.input, 'string');
      embeddingRequests.push(body.input);
      const embedding = body.input.toLowerCase().includes('south') ? [0, 1, 0] : [1, 0, 0];
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ data: [{ embedding }] }));
    });
    await listen(embeddingServer);

    const embeddingConfig = {
      baseUrl: `http://127.0.0.1:${embeddingServer.address().port}`,
      model: 'keeper-fixture-3d',
      dimensions: 3,
    };
    const repository = createKeeperRepository(pool);
    const extensions = createKeeperExtensions(pool, { embeddingConfig });
    owner = `keeper-composed-${crypto.randomUUID()}`;
    const identity = {
      agentId: 'main',
      sessionKey: `agent:main:${crypto.randomUUID()}`,
      runId: crypto.randomUUID(),
    };
    const nativeAgent = {
      origin: 'openclaw-native-v1',
      sessionKey: identity.sessionKey,
      runId: identity.runId,
      conversationId: crypto.randomUUID(),
    };

    async function insertTask(taskOwner, nativeIdentity) {
      const { rows: [task] } = await pool.query(
        `INSERT INTO frost_agent_tasks
         (owner,title,objective,status,runtime_id,agent_id,correlation_id,repository_context,
          sensitivity,started_at)
         VALUES ($1,'Composed Keeper fixture','Isolated end-to-end read acceptance',
                 'running','openclaw','main',$2,$3::jsonb,'private',NOW())
         RETURNING id`,
        [taskOwner, `keeper-composed-${crypto.randomUUID()}`, JSON.stringify({ nativeAgent: nativeIdentity })],
      );
      await pool.query(
        `INSERT INTO frost_agent_runs(task_id,runtime_id,status)
         VALUES ($1,'openclaw','running')`,
        [task.id],
      );
      return task.id;
    }

    taskId = await insertTask(owner, nativeAgent);
    const { rows: [run] } = await pool.query(
      'SELECT id FROM frost_agent_runs WHERE task_id=$1',
      [taskId],
    );
    assert.notEqual(run.id, identity.runId, 'Native and SNFX run IDs must remain distinct');

    const observedAt = new Date(Date.now() - 10000).toISOString();
    const source = { system: 'keeper-composed-fixture', key: crypto.randomUUID() };
    async function entity(name) {
      return repository.resolveEntity(owner, {
        idempotency_key: crypto.randomUUID(),
        kind: 'service',
        name,
        observed_at: observedAt,
        identities: [{ namespace: 'keeper-composed-fixture', key: crypto.randomUUID() }],
      });
    }
    const first = await entity('Composed fixture node A');
    const second = await entity('Composed fixture node B');
    const edge = await repository.writeObservation(owner, {
      idempotency_key: crypto.randomUUID(),
      expected_revision: 0,
      entity_id: first.id,
      kind: 'relationship',
      target_id: second.id,
      predicate: 'depends_on',
      value: 'fixture edge',
      source,
      observed_at: observedAt,
      valid_from: observedAt,
    });
    const fact = await repository.writeObservation(owner, {
      idempotency_key: crypto.randomUUID(),
      expected_revision: 0,
      entity_id: first.id,
      kind: 'fact',
      predicate: 'region',
      value: 'north',
      source,
      observed_at: observedAt,
      valid_from: observedAt,
    });
    const indexed = await extensions.index(owner, { observation_ids: [fact.id] });
    assert.equal(indexed.indexed[0].observation_id, fact.id);
    assert.equal(embeddingRequests.length, 1,
      'The actual embedding HTTP client must call only the deterministic local fixture');

    const serverSource = fs.readFileSync(path.join(applicationRoot, 'server.js'), 'utf8');
    const fixtureEnv = {
      FROST_OPENCLAW_KNOWLEDGE_READ_TOKEN: crypto.randomBytes(36).toString('base64url'),
      FROST_SCOUT_KNOWLEDGE_READ_TOKEN: crypto.randomBytes(36).toString('base64url'),
    };
    const logger = { security() {} };
    const requireKnowledgeAccess = vm.runInNewContext(
      `${serverFunction(serverSource, 'frostKnowledgeToken')}\n`
        + `${serverFunction(serverSource, 'requireFrostKnowledgeAccess')}\n`
        + 'requireFrostKnowledgeAccess',
      { process: { env: fixtureEnv }, Buffer, crypto, logger, sharedKnowledge },
    );
    const readAuth = requireKnowledgeAccess('read');

    const application = express();
    application.use(routePath, express.json({ limit: '16kb' }));
    application.use(routePath, createKeeperNativeRouter({
      pool, repository, extensions, requireReadAuth: readAuth,
    }));
    application.use((error, _req, res, _next) => {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      res.status(status).json({ error: status === 413 ? 'Request body too large' : 'Fixture request failed' });
    });
    routerServer = https.createServer({
      key: fs.readFileSync(keyFile),
      cert: fs.readFileSync(certificateFile),
    }, application);
    await listen(routerServer);
    const endpoint = `https://127.0.0.1:${routerServer.address().port}${routePath}`;
    process.env.SNFX_KNOWLEDGE_READ_TOKEN = fixtureEnv.FROST_OPENCLAW_KNOWLEDGE_READ_TOKEN;

    const pluginFile = path.join(applicationRoot, 'integrations', 'openclaw', 'snfx-keeper-native', 'index.mjs');
    const importLine = "import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';";
    const pluginSource = fs.readFileSync(pluginFile, 'utf8');
    assert.equal(pluginSource.split(importLine).length, 2,
      'Only the SDK entry wrapper may be replaced to load the shipped tool factory in this fixture');
    const loadableSource = pluginSource.replace(importLine, 'const definePluginEntry = entry => entry;');
    const pluginModule = await import(
      `data:text/javascript;base64,${Buffer.from(loadableSource).toString('base64')}`,
    );
    const context = { ...identity, assertInvocationCurrent() {} };
    const tools = Object.fromEntries(pluginModule.createKeeperTools({
      config: { endpoint },
      context,
    }).map(tool => [tool.name, tool]));
    assert.equal(Object.keys(tools).length, 8);

    async function invoke(name, input = {}, activeTools = tools) {
      const response = await activeTools[name].execute(`keeper-composed-${name}`, input);
      return JSON.parse(response.content[0].text);
    }
    const capabilities = await invoke('keeper_capabilities');
    assert.equal(capabilities.capabilities.graph.available, true);
    assert.equal(capabilities.capabilities.graph.version, '1.7.0');
    assert.equal(capabilities.capabilities.semantic.available, true);
    assert.equal(capabilities.capabilities.semantic.version, '0.8.1');
    assert.equal((await invoke('keeper_ontology')).ontology.inference, false);
    const foundEntities = await invoke('keeper_entities_search', { query: 'Composed fixture node A', limit: 5 });
    assert(foundEntities.entities.some(row => row.id === first.id));
    const foundObservations = await invoke('keeper_observations_search', { entity_id: first.id, limit: 5 });
    assert(foundObservations.observations.some(row => row.id === edge.id));
    assert(foundObservations.observations.some(row => row.id === fact.id));
    assert.equal((await invoke('keeper_observation_history', { observation_id: fact.id })).revisions.length, 1);
    assert(Array.isArray((await invoke('keeper_state_list')).state));
    const graph = await invoke('keeper_graph_traverse', { entity_id: first.id, depth: 1 });
    assert.equal(graph.graph.engine, 'apache_age');
    assert.equal(graph.graph.paths.length, 1);
    assert.deepEqual(graph.graph.paths[0].entities.map(item => item.id), [first.id, second.id]);
    assert.equal(graph.graph.paths[0].relationships[0].id, edge.id);
    const semantic = await invoke('keeper_semantic_search', { query: 'north', limit: 3 });
    assert.equal(semantic.retrieval, 'pgvector');
    assert.equal(semantic.results.length, 1);
    assert.equal(semantic.results[0].id, fact.id);
    assert.equal(Number(semantic.results[0].similarity), 1);
    assert.equal(embeddingRequests.length, 2,
      'Index and plugin search must each use the configured deterministic embedding HTTP fixture');

    const headersFor = (token, actor = identity) => ({
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      'x-openclaw-agent-id': actor.agentId,
      'x-openclaw-session-key': actor.sessionKey,
      'x-openclaw-run-id': actor.runId,
    });
    const unauthenticated = await fetch(`${endpoint}/ontology`, {
      headers: headersFor(''),
    });
    assert.equal(unauthenticated.status, 401, 'Existing middleware must reject missing read tokens');
    const scout = await fetch(`${endpoint}/ontology`, {
      headers: headersFor(fixtureEnv.FROST_SCOUT_KNOWLEDGE_READ_TOKEN),
    });
    assert.equal(scout.status, 403, 'Scout credentials cannot read OpenClaw private Keeper data');

    const oversized = await fetch(`${endpoint}/semantic/search`, {
      method: 'POST',
      headers: { ...headersFor(fixtureEnv.FROST_OPENCLAW_KNOWLEDGE_READ_TOKEN), 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'x'.repeat(17 * 1024) }),
    });
    assert.equal(oversized.status, 413, 'The native mount must enforce the 16KB body limit');

    const unboundContext = {
      ...identity, sessionKey: `agent:main:unbound-${crypto.randomUUID()}`,
      runId: crypto.randomUUID(), assertInvocationCurrent() {},
    };
    const unboundTools = Object.fromEntries(pluginModule.createKeeperTools({
      config: { endpoint }, context: unboundContext,
    }).map(tool => [tool.name, tool]));
    await assert.rejects(invoke('keeper_capabilities', {}, unboundTools), /No active SNFX native task/);

    duplicateTaskId = await insertTask(`keeper-composed-other-${crypto.randomUUID()}`, {
      ...nativeAgent, conversationId: crypto.randomUUID(),
    });
    await assert.rejects(invoke('keeper_capabilities'), /No active SNFX native task/,
      'Two active owners with the same native identity must be ambiguous and denied');
    await pool.query('DELETE FROM frost_agent_tasks WHERE id=$1', [duplicateTaskId]);
    duplicateTaskId = null;
    assert.equal((await invoke('keeper_capabilities')).capabilities.graph.available, true,
      'Removing the ambiguity must restore the positive owner control');

    await pool.query(
      `UPDATE frost_agent_tasks SET status='completed',completed_at=NOW() WHERE id=$1`,
      [taskId],
    );
    await assert.rejects(invoke('keeper_capabilities'), /No active SNFX native task/,
      'A completed task cannot continue reading through an active-looking plugin context');
    console.log('Keeper composed acceptance: actual plugin tool factory, verified HTTPS, existing OpenClaw token middleware, persisted owner, AGE paths, pgvector retrieval, and denial controls passed.');
  } finally {
    if (previousReadToken === undefined) delete process.env.SNFX_KNOWLEDGE_READ_TOKEN;
    else process.env.SNFX_KNOWLEDGE_READ_TOKEN = previousReadToken;
    try {
      if (duplicateTaskId) await pool.query('DELETE FROM frost_agent_tasks WHERE id=$1', [duplicateTaskId]);
      if (taskId) await pool.query('DELETE FROM frost_agent_tasks WHERE id=$1', [taskId]);
      if (owner) {
        await pool.query('DELETE FROM keeper.revision_embeddings WHERE owner=$1', [owner]);
        await pool.query('DELETE FROM keeper.revisions WHERE owner=$1', [owner]);
        await pool.query('DELETE FROM keeper.observations WHERE owner=$1', [owner]);
        await pool.query('DELETE FROM keeper.identities WHERE owner=$1', [owner]);
        await pool.query('DELETE FROM keeper.live_state WHERE owner=$1', [owner]);
        await pool.query('DELETE FROM keeper.operations WHERE owner=$1', [owner]);
        await pool.query('DELETE FROM keeper.entities WHERE owner=$1', [owner]);
        await pool.query('DELETE FROM keeper.owners WHERE owner=$1', [owner]);
      }
    } finally {
      await close(routerServer);
      await close(embeddingServer);
      await pool.end();
    }
  }
}

main().catch(error => {
  console.error(`Keeper composed acceptance failed: ${error.message}`);
  process.exitCode = 1;
});
