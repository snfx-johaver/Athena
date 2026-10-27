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
const { createAgentFabric } = require('../lib/agentFabric');
const { createNativeAgentAdmission, createOpenClawRuntimeAdapter } = require('../lib/agentRuntimeAdapters');
const { conversationAdmission, METHODS: CONVERSATION_METHODS } = require('../lib/openclawConversation');
const { resolveNativeKeeperScope } = require('../lib/keeperNativeRouter');
const { PRIVATE_KEEPER_OWNER } = require('../lib/keeperScope');
const { createKeeperExtensions } = require('../lib/keeperExtensions');
const { createKeeperNativeRouter } = require('../lib/keeperNativeRouter');
const { createAgentFabricRepository } = require('../migrate/agentFabricRepository');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { applyKeeperExtensionsMigration, applyKeeperMigration } = require('../migrate/keeperMigration');
const sharedKnowledge = require('../lib/sharedKnowledge');

const routePath = '/api/frost/keeper-native';
const applicationRoot = path.join(__dirname, '..');
const REQUIRED_KEEPER_TOOLS = [
  'keeper_capabilities',
  'keeper_ontology',
  'keeper_entities_search',
  'keeper_observations_search',
  'keeper_observation_history',
  'keeper_state_list',
  'keeper_graph_traverse',
  'keeper_semantic_search',
  'keeper_inventory_reconcile',
  'keeper_entity_resolve',
  'keeper_observation_write',
  'keeper_state_write',
  'keeper_semantic_index',
];

function assertRequiredKeeperTools(tools) {
  const missing = REQUIRED_KEEPER_TOOLS.filter(name => !Object.hasOwn(tools, name));
  assert.deepEqual(missing, [], `The shipped Keeper plugin is missing required tools: ${missing.join(', ')}`);
}

function assertNativeChatCompletion(task, run, events, expectedSummary) {
  assert.equal(task.status, 'completed', 'A visible native chat reply must complete the task');
  assert.equal(task.error_code, null, 'Native chat completion must not retain a reconciliation error');
  assert.equal(task.progress, 100);
  assert.equal(task.current_activity, 'Native reply received');
  assert.equal(task.result_summary, expectedSummary);
  assert(task.completed_at);
  assert.equal(run.runtime_id, 'openclaw');
  assert.equal(run.status, 'completed', 'The claimed native chat run must complete');
  assert.equal(run.error_code, null);
  assert.equal(run.result_summary, expectedSummary);
  assert(run.completed_at);
  const completions = events.filter(event => event.event_type === 'task.completed');
  assert.equal(completions.length, 1, 'Native chat must persist exactly one completion receipt');
  assert.deepEqual(completions[0].metadata, {
    runId: run.id,
    protocol: 'openclaw-chat-v1',
    outcome: 'reply',
    effectVerification: 'unavailable',
    childProjection: 'native-owned',
  }, 'The completion receipt must identify chat reply settlement without claiming effect verification');
  assert.equal(events.some(event => event.event_type === 'task.reconciliation_required'), false,
    'The agent-v1 root reconciliation lifecycle must not be used for a completed chat reply');
}

function fixtureGatewayHello() {
  return {
    type: 'hello-ok',
    server: { buildId: 'keeper-fixture', bootId: 'keeper-fixture-boot', connId: crypto.randomUUID() },
    auth: { role: 'operator', scopes: ['operator.read', 'operator.write', 'operator.approvals'] },
    features: { methods: [...CONVERSATION_METHODS] },
  };
}

function fixtureKeeperTools(pluginModule, endpoint, context) {
  const tools = {};
  pluginModule.default.register({
    pluginConfig: { endpoint },
    on() {},
    registerTool(definition, registration) {
      for (const name of registration.names || []) {
        const tool = definition.create(context);
        assert.ok(tool, `The shipped Keeper plugin did not create registered tool ${name}`);
        assert.equal(tool.name, name, `The shipped Keeper plugin registered the wrong tool for ${name}`);
        assert.equal(Object.hasOwn(tools, name), false, `The shipped Keeper plugin registered ${name} more than once`);
        tools[name] = tool;
      }
    },
  });
  assertRequiredKeeperTools(tools);
  return tools;
}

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

async function assertFreshKeeperFixture(pool) {
  const { rows: [fixture] } = await pool.query(
    "SELECT to_regnamespace('keeper')::text AS keeper_schema",
  );
  assert.equal(fixture.keeper_schema, null,
    'Keeper acceptance requires a fresh dedicated database without an existing keeper schema; retained data must not be cleaned');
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
  let fabricTaskId;
  let fabricOwner;
  let fabricForeignOwner;
  const previousReadToken = process.env.SNFX_KNOWLEDGE_READ_TOKEN;
  try {
    const { rows: [database] } = await pool.query(
      `SELECT current_database() AS name,current_setting('server_version_num')::int AS version_num`,
    );
    assert.match(database.name, /^keeper_test_[a-z0-9_]+$/i,
      'Refusing schema installation outside a disposable keeper_test_* database');
    assert(database.version_num >= 170000 && database.version_num < 180000,
      'Composed acceptance requires PostgreSQL 17');
    await assertFreshKeeperFixture(pool);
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
    owner = PRIVATE_KEEPER_OWNER;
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
    const tools = fixtureKeeperTools(pluginModule, endpoint, context);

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
    const unboundTools = fixtureKeeperTools(pluginModule, endpoint, unboundContext);
    assert.equal((await invoke('keeper_capabilities', {}, unboundTools)).capabilities.graph.available, true,
      'Native background runs do not require an SNFX task');

    duplicateTaskId = await insertTask(`keeper-composed-other-${crypto.randomUUID()}`, {
      ...nativeAgent, conversationId: crypto.randomUUID(),
    });
    assert.equal((await invoke('keeper_capabilities')).capabilities.graph.available, true,
      'SNFX task ownership does not gate the authenticated private service');
    await pool.query('DELETE FROM frost_agent_tasks WHERE id=$1', [duplicateTaskId]);
    duplicateTaskId = null;
    assert.equal((await invoke('keeper_capabilities')).capabilities.graph.available, true,
      'Removing the ambiguity must restore the positive owner control');

    await pool.query(
      `UPDATE frost_agent_tasks SET status='completed',completed_at=NOW() WHERE id=$1`,
      [taskId],
    );
    assert.equal((await invoke('keeper_capabilities')).capabilities.graph.available, true,
      'A completed SNFX task does not disable current native invocations');

    const fabricRepository = createAgentFabricRepository(pool);
    fabricOwner = PRIVATE_KEEPER_OWNER;
    fabricForeignOwner = `keeper-fabric-foreign-${crypto.randomUUID()}`;
    const fabricEntityName = `Fabric admitted entity ${crypto.randomUUID()}`;
    async function createScopedEntity(entityOwner) {
      return repository.resolveEntity(entityOwner, {
        idempotency_key: crypto.randomUUID(),
        kind: 'service',
        name: fabricEntityName,
        observed_at: observedAt,
        identities: [{ namespace: 'keeper-fabric-composed-fixture', key: crypto.randomUUID() }],
      });
    }
    const fabricEntity = await createScopedEntity(fabricOwner);
    const foreignEntity = await createScopedEntity(fabricForeignOwner);
    const conversationId = crypto.randomUUID();
    const turnId = crypto.randomUUID();
    const fabricRunToken = crypto.randomBytes(36).toString('base64url');
    const gatewayCalls = [];
    const toolExecution = {};
    const gatewaySessionId = crypto.randomUUID();
    const gatewaySessionRevision = 'keeper-fixture-session-revision';
    class FixtureGatewayClient {
      constructor(options) {
        this.options = options;
        gatewayCalls.push({ kind: 'client', scopes: options.scopes });
      }

      start() {
        this.options.onHelloOk(fixtureGatewayHello());
      }

      async request(method, params) {
        gatewayCalls.push({ kind: 'request', method, params });
        if (method === 'chat.history') return { messages: [] };
        if (method === 'sessions.describe') return {
          session: {
            key: params.key,
            sessionId: gatewaySessionId,
            lifecycleRevision: gatewaySessionRevision,
            sessionModelRevision: gatewaySessionRevision,
          },
        };
        if (method === 'sessions.patch') return {
          ok: true,
          key: params.key,
          entry: { sessionId: gatewaySessionId, modelOverride: null, providerOverride: null },
        };
        if (method === 'sessions.messages.subscribe') return {
          subscribed: true,
          key: params.key,
          agentId: params.agentId,
          approvalReplay: { sessionKey: params.key, approvals: [], truncated: false },
        };
        if (method === 'chat.send') {
          const nativeIdentity = {
            agentId: params.agentId,
            sessionKey: params.sessionKey,
            runId: params.idempotencyKey,
          };
          assert.equal(params.agentId, 'main');
          assert.equal(nativeIdentity.sessionKey, admittedNative.sessionKey);
          assert.equal(nativeIdentity.runId, admittedNative.runId);
          assert.equal(resolveNativeKeeperScope(nativeIdentity), PRIVATE_KEEPER_OWNER,
            'A live native conversation uses the shared private store');

          const unboundIdentity = { ...nativeIdentity, runId: crypto.randomUUID() };
          const unboundTools = fixtureKeeperTools(pluginModule, endpoint, {
            ...unboundIdentity, assertInvocationCurrent() {},
          });
          const backgroundResult = await unboundTools.keeper_entities_search.execute('keeper-fabric-unbound', {
              query: fabricEntityName, limit: 5,
            });
          assert.deepEqual(JSON.parse(backgroundResult.content[0].text).entities.map(item => item.id),
            [fabricEntity.id], 'A native run without SNFX admission reads the same private store');

          const runtimeTools = fixtureKeeperTools(pluginModule, endpoint, {
            ...nativeIdentity, assertInvocationCurrent() {},
          });
          const callId = 'keeper-fabric-gateway-call';
          const output = await runtimeTools.keeper_entities_search.execute(callId, {
            query: fabricEntityName, limit: 5,
          });
          toolExecution.identity = nativeIdentity;
          toolExecution.entities = JSON.parse(output.content[0].text).entities;
          this.options.onEvent({ event: 'chat', payload: {
            runId: nativeIdentity.runId,
            sessionKey: nativeIdentity.sessionKey,
            agentId: nativeIdentity.agentId,
            seq: 1,
            state: 'final',
            message: { content: 'Keeper fixture tool result verified.' },
          } });
          return {
            status: 'started', runId: nativeIdentity.runId,
          };
        }
        if (method === 'agent.wait') {
          return {
            runId: params.runId,
            status: 'ok',
            terminalReceipt: { runId: params.runId, sessionId: gatewaySessionId },
            terminalReply: { disposition: 'visible', text: 'Keeper fixture tool result verified.' },
          };
        }
        throw new Error(`Unexpected fixture Gateway request: ${method}`);
      }

      stop() {}
      async stopAndWait() {}
    }

    const fixtureGatewayOptions = {
      env: {
        OPENCLAW_GATEWAY_URL: 'ws://disposable-gateway.invalid',
        OPENCLAW_GATEWAY_PASSWORD: fabricRunToken,
      },
      clientPackages: { GatewayClient: FixtureGatewayClient, PROTOCOL_VERSION: 4 },
      deviceStore: { loadOrCreateDeviceIdentity: () => ({}) },
    };
    const nativeAdmission = createNativeAgentAdmission(fixtureGatewayOptions);
    const adapter = createOpenClawRuntimeAdapter({
      ...fixtureGatewayOptions,
      nativeAgentAdmission: nativeAdmission,
    });
    let admittedNative;
    const fabric = createAgentFabric({
      repository: fabricRepository,
      adapters: new Map([['openclaw', adapter]]),
      env: { ...fixtureGatewayOptions.env, SNFX_NATIVE_AGENT_MODE_ENABLED: 'true' },
      logger: { error() {} },
      readConversation: async (actor, id) => actor === fabricOwner && id === conversationId
        ? { mode: 'agent' } : null,
    });
    fabric.setDispatcher({ enqueue: async () => {}, cancel: async () => false });
    const admitted = await fabric.createTask({
      mode: 'native-agent',
      runtimeId: 'openclaw',
      conversationId,
      turnId,
      objective: 'Read the admitted Keeper fixture entity.',
    }, fabricOwner);
    assert.equal(admitted.ok, true, JSON.stringify(admitted));
    fabricTaskId = admitted.task.id;
    assert.equal(admitted.task.status, 'queued');
    admittedNative = admitted.task.repository_context.nativeAgent;
    assert.equal(admittedNative.origin, 'openclaw-native-v1');
    assert.equal(admittedNative.transport, 'openclaw-chat-v1');
    assert.equal(admittedNative.conversationId, conversationId);
    assert.match(admittedNative.sessionKey, /^agent:main:/);
    assert.match(admittedNative.runId, /^[0-9a-f-]{36}$/i);

    const persistedBeforeClaim = await fabricRepository.getTask(fabricTaskId, fabricOwner, {
      includeObjective: true,
    });
    assert.deepEqual(persistedBeforeClaim.repository_context.nativeAgent, admittedNative,
      'Native session and run identities must be persisted by real Agent Fabric admission');
    assert.equal(persistedBeforeClaim.correlation_id, turnId);
    await fabric.executeTask(fabricTaskId);

    const persistedAfterTurn = await fabricRepository.getTask(fabricTaskId, fabricOwner, {
      includeObjective: true,
    });
    assert.deepEqual(persistedAfterTurn.repository_context.nativeAgent, admittedNative);
    const { rows: claimedRuns } = await pool.query(
      `SELECT id,runtime_id,status,error_code,result_summary,completed_at
       FROM frost_agent_runs WHERE task_id=$1`,
      [fabricTaskId],
    );
    assert.equal(claimedRuns.length, 1, 'The admitted conversation must claim exactly one persisted run');
    const [claimedRun] = claimedRuns;
    assertNativeChatCompletion(persistedAfterTurn, claimedRun,
      await fabricRepository.listEvents(fabricTaskId), 'Keeper fixture tool result verified.');
    assert.notEqual(claimedRun.id, admittedNative.runId,
      'The persisted SNFX run row ID must remain distinct from OpenClaw native runId');
    assert.deepEqual(toolExecution.identity, {
      agentId: 'main', sessionKey: admittedNative.sessionKey, runId: admittedNative.runId,
    });
    assert.deepEqual(toolExecution.entities.map(item => item.id), [fabricEntity.id]);
    assert.notEqual(foreignEntity.id, fabricEntity.id);
    assert.equal(resolveNativeKeeperScope(toolExecution.identity), PRIVATE_KEEPER_OWNER,
      'SNFX completion does not revoke the native service credential');
    const completedTools = fixtureKeeperTools(pluginModule, endpoint, {
      ...toolExecution.identity, assertInvocationCurrent() {},
    });
    const completedResult = await completedTools.keeper_entities_search.execute('keeper-fabric-completed', {
        query: fabricEntityName, limit: 5,
      });
    assert.deepEqual(JSON.parse(completedResult.content[0].text).entities.map(item => item.id), [fabricEntity.id]);
    assert(gatewayCalls.some(call => call.kind === 'request' && call.method === 'chat.send'),
      'The native OpenClaw adapter must dispatch a Gateway conversation turn');
    assert.equal(gatewayCalls.filter(call => call.kind === 'client').length, 2,
      'One Gateway connection qualifies admission and another runs the admitted turn');
    console.log('Keeper Fabric acceptance: native conversation persistence, OpenClaw adapter, HTTPS plugin and independent background reads passed through a disposable Gateway transport.');
    console.log('Keeper composed acceptance: verified HTTPS, existing read-token middleware, AGE paths, pgvector retrieval, and denial controls passed.');
  } finally {
    if (previousReadToken === undefined) delete process.env.SNFX_KNOWLEDGE_READ_TOKEN;
    else process.env.SNFX_KNOWLEDGE_READ_TOKEN = previousReadToken;
    try {
      if (duplicateTaskId) await pool.query('DELETE FROM frost_agent_tasks WHERE id=$1', [duplicateTaskId]);
      if (fabricTaskId) await pool.query('DELETE FROM frost_agent_tasks WHERE id=$1', [fabricTaskId]);
      if (taskId) await pool.query('DELETE FROM frost_agent_tasks WHERE id=$1', [taskId]);
      if (fabricTaskId) {
        const { rows: [remainingTask] } = await pool.query(
          'SELECT count(*)::int AS count FROM frost_agent_tasks WHERE id=$1',
          [fabricTaskId],
        );
        assert.equal(remainingTask.count, 0, 'The admitted task and claimed run must be cleaned from the fixture');
      }
      for (const fabricScope of [fabricOwner, fabricForeignOwner]) {
        if (!fabricScope) continue;
        await pool.query('DELETE FROM keeper.revision_embeddings WHERE owner=$1', [fabricScope]);
        await pool.query('DELETE FROM keeper.revisions WHERE owner=$1', [fabricScope]);
        await pool.query('DELETE FROM keeper.observations WHERE owner=$1', [fabricScope]);
        await pool.query('DELETE FROM keeper.identities WHERE owner=$1', [fabricScope]);
        await pool.query('DELETE FROM keeper.live_state WHERE owner=$1', [fabricScope]);
        await pool.query('DELETE FROM keeper.operations WHERE owner=$1', [fabricScope]);
        await pool.query('DELETE FROM keeper.entities WHERE owner=$1', [fabricScope]);
        await pool.query('DELETE FROM keeper.owners WHERE owner=$1', [fabricScope]);
      }
      const fabricScopes = [fabricOwner, fabricForeignOwner].filter(Boolean);
      if (fabricScopes.length) {
        const { rows: [remainingEntities] } = await pool.query(
          'SELECT count(*)::int AS count FROM keeper.entities WHERE owner=ANY($1::text[])',
          [fabricScopes],
        );
        assert.equal(remainingEntities.count, 0, 'Fabric-owned Keeper fixture data must be cleaned');
      }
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

async function verifyFixtureContracts() {
  const summary = 'Keeper fixture tool result verified.';
  const task = { status: 'completed', error_code: null, progress: 100,
    current_activity: 'Native reply received', result_summary: summary, completed_at: new Date() };
  const run = { id: crypto.randomUUID(), runtime_id: 'openclaw', status: 'completed',
    error_code: null, result_summary: summary, completed_at: new Date() };
  const events = [{ event_type: 'task.completed', metadata: {
    runId: run.id, protocol: 'openclaw-chat-v1', outcome: 'reply',
    effectVerification: 'unavailable', childProjection: 'native-owned',
  } }];
  assertNativeChatCompletion(task, run, events, summary);
  const rejectLifecycle = (candidateTask, candidateRun, candidateEvents) =>
    assert.throws(() => assertNativeChatCompletion(candidateTask, candidateRun, candidateEvents, summary),
      { code: 'ERR_ASSERTION' });
  rejectLifecycle({ ...task, status: 'running' }, run, events);
  rejectLifecycle(task, { ...run, status: 'running' }, events);
  rejectLifecycle({ ...task, error_code: 'native_delegation_unreconciled' }, run, events);
  rejectLifecycle(task, { ...run, error_code: 'native_delegation_unreconciled' }, events);
  rejectLifecycle(task, run, [{ ...events[0], metadata: {
    ...events[0].metadata, protocol: 'openclaw-agent-v1',
  } }]);
  rejectLifecycle(task, run, [{ ...events[0], metadata: {
    ...events[0].metadata, effectVerification: 'verified',
  } }]);
  rejectLifecycle({ ...task, result_summary: 'Wrong reply' }, run, events);
  rejectLifecycle(task, { ...run, result_summary: 'Wrong reply' }, events);
  rejectLifecycle(task, run, [...events, { event_type: 'task.reconciliation_required' }]);
  console.log('Keeper chat lifecycle controls: exact completion accepted; wrong task/run status, error, protocol, effect claim, result and reconciliation rejected.');

  const hello = fixtureGatewayHello();
  assert.equal(conversationAdmission(hello).ok, true,
    'The fake Gateway hello must satisfy the current native conversation admission contract');
  const missingMethod = { ...hello, features: { methods: hello.features.methods.filter(
    method => method !== CONVERSATION_METHODS[0],
  ) } };
  assert.equal(conversationAdmission(missingMethod).ok, false,
    'The admission control must reject a Gateway missing a required conversation method');

  const pluginFile = path.join(applicationRoot, 'integrations', 'openclaw', 'snfx-keeper-native', 'index.mjs');
  const importLine = "import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';";
  const pluginSource = fs.readFileSync(pluginFile, 'utf8');
  assert.equal(pluginSource.split(importLine).length, 2,
    'Only the SDK entry wrapper may be replaced to load the shipped tool factory in this fixture');
  const pluginModule = await import(
    `data:text/javascript;base64,${Buffer.from(
      pluginSource.replace(importLine, 'const definePluginEntry = entry => entry;'),
    ).toString('base64')}`,
  );
  const tools = fixtureKeeperTools(pluginModule, 'https://127.0.0.1/api/frost/keeper-native', {
    agentId: 'main',
    sessionKey: 'agent:main:keeper-fixture-contract',
    runId: crypto.randomUUID(),
    assertInvocationCurrent() {},
  });
  assertRequiredKeeperTools({ ...tools, keeper_future_tool: {} });
  const missingTool = { ...tools };
  delete missingTool.keeper_semantic_index;
  assert.throws(() => assertRequiredKeeperTools(missingTool), /keeper_semantic_index/,
    'The registered-tool control must fail when a required shipped tool is absent');
  console.log('Keeper composed fixture contracts: current Gateway admission, missing-method denial, shipped plugin registrations, additive tools, and missing-tool denial passed.');
}

if (process.env.KEEPER_COMPOSED_CONTRACT_ONLY === 'yes') {
  verifyFixtureContracts().catch(error => {
    console.error(`Keeper composed fixture contract failed: ${error.message}`);
    process.exitCode = 1;
  });
} else {
  main().catch(error => {
    console.error(`Keeper composed acceptance failed: ${error.message}`);
    process.exitCode = 1;
  });
}
