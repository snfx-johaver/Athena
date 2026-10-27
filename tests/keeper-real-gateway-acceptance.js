'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFile, execFileSync, spawnSync } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const vm = require('node:vm');
const express = require('express');
const { Pool } = require('pg');
const { createAgentFabric } = require('../lib/agentFabric');
const { resolveNativeKeeperScope } = require('../lib/keeperNativeRouter');
const { PRIVATE_KEEPER_OWNER } = require('../lib/keeperScope');
const { createKeeperNativeRouter } = require('../lib/keeperNativeRouter');
const { createAgentFabricRepository } = require('../migrate/agentFabricRepository');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { createKeeperExtensions } = require('../lib/keeperExtensions');
const { applyKeeperExtensionsMigration, applyKeeperMigration } = require('../migrate/keeperMigration');
const sharedKnowledge = require('../lib/sharedKnowledge');

const execFileAsync = promisify(execFile);
const routePath = '/api/frost/keeper-native';
const entityName = 'Keeper real Gateway owner-scoped fixture entity';

function databaseConnectionString() {
  const connectionString = process.env.KEEPER_TEST_DATABASE_URL;
  if (!process.env.KEEPER_TEST_DATABASE_HOST) return connectionString;
  const url = new URL(connectionString);
  url.hostname = process.env.KEEPER_TEST_DATABASE_HOST;
  return url.toString();
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    if (!server?.listening) return resolve();
    server.close(error => error ? reject(error) : resolve());
  });
}

function replaceExactlyOnce(source, search, replacement, label) {
  const first = source.indexOf(search);
  assert.notEqual(first, -1, `The isolated model fixture is missing its ${label} contract`);
  assert.equal(source.indexOf(search, first + search.length), -1,
    `The isolated model fixture has an ambiguous ${label} contract`);
  return `${source.slice(0, first)}${replacement}${source.slice(first + search.length)}`;
}

function getJson(url, { identity, token, ca }) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, {
      ca,
      rejectUnauthorized: true,
      headers: {
        authorization: `Bearer ${token}`,
        'x-openclaw-agent-id': identity.agentId,
        'x-openclaw-session-key': identity.sessionKey,
        'x-openclaw-run-id': identity.runId,
      },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch (error) {
          reject(error);
          return;
        }
        resolve({ status: response.statusCode, body });
      });
    });
    request.once('error', reject);
  });
}

function waitForChild(child, timeoutMs = 3000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
      resolve();
    }, timeoutMs);
    timer.unref();
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

async function waitForHttp(url, child, label) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${label} exited before becoming ready`);
    try {
      const response = await fetch(url);
      if (response.status > 0) return;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
  throw new Error(`${label} did not become ready`);
}

async function assertFreshKeeperFixture(pool) {
  const { rows: [fixture] } = await pool.query(
    "SELECT to_regnamespace('keeper')::text AS keeper_schema",
  );
  assert.equal(fixture.keeper_schema, null,
    'Keeper acceptance requires a fresh dedicated database without an existing keeper schema; retained data must not be cleaned');
}

async function main() {
  if (process.env.KEEPER_REAL_GATEWAY_ACCEPTANCE !== 'yes'
      || process.env.KEEPER_TEST_ALLOW_DISPOSABLE !== 'yes'
      || !process.env.KEEPER_TEST_DATABASE_URL) {
    throw new Error('Real Gateway acceptance requires explicit disposable keeper_test_* database settings');
  }
  const fixtureDir = process.env.KEEPER_NATIVE_SDK_FIXTURE_DIR || '/fx';
  const modelFixtureSource = path.join(fixtureDir, 'mock-services.mjs');
  const gatewayEntry = '/app/openclaw.mjs';
  const pluginDir = '/plugin';
  for (const file of [modelFixtureSource, gatewayEntry, path.join(pluginDir, 'index.mjs')]) {
    if (!fs.existsSync(file)) throw new Error(`Required isolated Gateway fixture file is missing: ${file}`);
  }

  const pool = new Pool({
    connectionString: databaseConnectionString(),
    max: 6,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 1000,
  });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-real-gateway-'));
  const tlsDir = '/tmp/tls';
  const keyFile = path.join(tlsDir, 'k.pem');
  const certFile = path.join(tlsDir, 'c.pem');
  const stateDir = path.join(tempDir, 'openclaw');
  const configFile = path.join(stateDir, 'openclaw.json');
  const modelLog = path.join(tempDir, 'model.jsonl');
  const modelFixture = path.join(tempDir, 'mock-services.mjs');
  const gatewayLog = fs.createWriteStream(path.join(tempDir, 'gateway.log'));
  const modelLogOutput = fs.createWriteStream(path.join(tempDir, 'model-process.log'));
  const gatewayToken = crypto.randomBytes(36).toString('base64url');
  const readToken = crypto.randomBytes(36).toString('base64url');
  const owner = PRIVATE_KEEPER_OWNER;
  const foreignOwner = `keeper-real-gateway-foreign-${crypto.randomUUID()}`;
  const routeRequests = [];
  const routeResponses = [];
  let taskId;
  let schemaReady = false;
  let ownsTlsDir = false;
  let routerServer;
  let gatewayProcess;
  let modelProcess;
  try {
    const { rows: [database] } = await pool.query(
      `SELECT current_database() AS name,current_setting('server_version_num')::int AS version_num`,
    );
    assert.match(database.name, /^keeper_test_[a-z0-9_]+$/i,
      'Refusing schema installation outside a disposable keeper_test_* database');
    assert(database.version_num >= 170000 && database.version_num < 180000,
      'Real Gateway acceptance requires PostgreSQL 17');
    await assertFreshKeeperFixture(pool);
    await pool.query(fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8'));
    await applyKeeperMigration(pool);
    await applyKeeperExtensionsMigration(pool);
    schemaReady = true;

    assert.equal(fs.existsSync(tlsDir), false,
      'Refusing to replace an existing TLS directory outside this isolated fixture container');
    fs.mkdirSync(tlsDir, { recursive: true });
    ownsTlsDir = true;
    fs.mkdirSync(stateDir, { recursive: true });
    const modelSource = fs.readFileSync(modelFixtureSource, 'utf8');
    const modelSourceWithToolResolution = replaceExactlyOnce(
      modelSource,
      'function: { name: step.tool, arguments: JSON.stringify(step.args || {}) }',
      'function: { name: names.find(name => name === step.tool || name.endsWith(step.tool)) || step.tool, arguments: JSON.stringify(step.args || {}) }',
      'tool-name selection',
    );
    const modelSourceWithFullDiscoveryResult = replaceExactlyOnce(
      modelSourceWithToolResolution,
      'JSON.stringify(m.content).slice(0, 500)',
      'JSON.stringify(m.content).slice(0, 20000)',
      'tool discovery result logging',
    );
    fs.writeFileSync(modelFixture, modelSourceWithFullDiscoveryResult);
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyFile, '-out', certFile, '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
    ], { stdio: 'ignore' });
    fs.writeFileSync(configFile, JSON.stringify({
      gateway: {
        mode: 'local', bind: 'loopback', port: 18789,
        auth: { mode: 'token', token: gatewayToken },
      },
      models: {
        providers: {
          mock: {
            baseUrl: 'http://127.0.0.1:9101/v1',
            apiKey: 'keeper-fixture-only',
            api: 'openai-completions',
            models: [{
              id: 'mock', name: 'mock', reasoning: false, input: ['text'],
              contextWindow: 32000, maxTokens: 2000,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            }],
          },
        },
      },
      agents: { defaults: { model: { primary: 'mock/mock' } } },
      plugins: {
        load: { paths: [pluginDir] },
        allow: ['snfx-keeper-native'],
        entries: {
          'snfx-keeper-native': {
            enabled: true,
            config: { endpoint: 'https://localhost:8444/api/frost/keeper-native' },
          },
          'memory-core': { enabled: false },
        },
      },
      tools: { profile: 'full', alsoAllow: ['snfx-keeper-native'] },
    }, null, 2));

    const gatewayEnv = {
      PATH: process.env.PATH,
      HOME: process.env.HOME || '/home/node',
      NODE_ENV: 'production',
      ACCEPT_LOG: modelLog,
      NODE_EXTRA_CA_CERTS: certFile,
      OPENCLAW_STATE_DIR: stateDir,
      OPENCLAW_CONFIG_PATH: configFile,
      SNFX_KNOWLEDGE_READ_TOKEN: readToken,
    };
    const modelEnv = {
      PATH: process.env.PATH,
      HOME: process.env.HOME || '/home/node',
      ACCEPT_LOG: modelLog,
      DUMP_SCHEMAS: '1',
      MODEL_SCRIPT: JSON.stringify([
        { tool: 'tool_search', args: { query: 'keeper_entities_search' } },
        { tool: 'tool_call', args: {
          id: 'openclaw:snfx-keeper-native:keeper_entities_search',
          args: { query: entityName, limit: 5 },
        } },
        { text: 'Keeper returned the owner-scoped fixture result.' },
      ]),
    };
    modelProcess = spawn(process.execPath, [modelFixture], {
      cwd: '/app', env: modelEnv, stdio: ['ignore', modelLogOutput, modelLogOutput],
    });
    await waitForHttp('http://127.0.0.1:9101/fixture-readiness', modelProcess, 'Scripted loopback model');
    gatewayProcess = spawn(process.execPath, [gatewayEntry, 'gateway', '--port', '18789'], {
      cwd: '/app', env: gatewayEnv, stdio: ['ignore', gatewayLog, gatewayLog],
    });
    await waitForHttp('http://127.0.0.1:18789/healthz', gatewayProcess, 'Pinned OpenClaw Gateway');
    const pluginInventory = JSON.parse(execFileSync(process.execPath, [
      gatewayEntry, 'plugins', 'list', '--json', '--verbose',
    ], { cwd: '/app', env: gatewayEnv, encoding: 'utf8' }));
    const pluginDoctor = spawnSync(process.execPath, [
      gatewayEntry, 'plugins', 'doctor', '--json',
    ], { cwd: '/app', env: gatewayEnv, encoding: 'utf8', timeout: 10000 });
    assert.equal(pluginDoctor.status, 0,
      `The pinned Gateway must load without plugin diagnostics: ${pluginDoctor.stdout} ${pluginDoctor.stderr}`);
    assert(pluginInventory.plugins.some(plugin => plugin.id === 'snfx-keeper-native'),
      'The pinned Gateway plugin inventory must include the shipped Keeper plugin');

    const application = express();
    const fixtureAuthEnv = {
      FROST_OPENCLAW_KNOWLEDGE_READ_TOKEN: readToken,
      FROST_SCOUT_KNOWLEDGE_READ_TOKEN: crypto.randomBytes(36).toString('base64url'),
    };
    const logger = { security() {} };
    const requireReadAuth = vmMiddleware(fixtureAuthEnv, logger);
    const repository = createKeeperRepository(pool);
    const extensions = createKeeperExtensions(pool);
    const routerRepository = createAgentFabricRepository(pool);
    application.use(routePath, express.json({ limit: '16kb' }));
    application.use(routePath, async (req, res, next) => {
      const identity = {
        agentId: req.get('x-openclaw-agent-id'),
        sessionKey: req.get('x-openclaw-session-key'),
        runId: req.get('x-openclaw-run-id'),
      };
      try {
        const resolvedOwner = resolveNativeKeeperScope(identity);
        const record = { path: req.path, identity, owner: resolvedOwner, status: null };
        routeRequests.push(record);
        const sendJson = res.json.bind(res);
        res.json = body => {
          if (req.path === '/entities') {
            routeResponses.push({ ...record, status: res.statusCode, body });
          }
          return sendJson(body);
        };
        res.once('finish', () => { record.status = res.statusCode; });
        next();
      } catch (error) {
        next(error);
      }
    });
    application.use(routePath, createKeeperNativeRouter({
      pool, repository, extensions, requireReadAuth,
    }));
    application.use((error, _req, res, _next) => {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      res.status(status).json({ error: status === 413 ? 'Request body too large' : 'Fixture request failed' });
    });
    routerServer = https.createServer({
      key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile),
    }, application);
    await listen(routerServer, 8444);

    const observedAt = new Date().toISOString();
    const entity = await repository.resolveEntity(owner, {
      idempotency_key: crypto.randomUUID(),
      kind: 'service',
      name: entityName,
      observed_at: observedAt,
      identities: [{ namespace: 'keeper-real-gateway-fixture', key: crypto.randomUUID() }],
    });
    const foreignEntity = await repository.resolveEntity(foreignOwner, {
      idempotency_key: crypto.randomUUID(),
      kind: 'service',
      name: entityName,
      observed_at: observedAt,
      identities: [{ namespace: 'keeper-real-gateway-fixture', key: crypto.randomUUID() }],
    });

    const adapter = {
      id: 'openclaw',
      capabilities: { supportsApprovals: true },
      async admitNativeTurn() { return { ok: true }; },
      async startNativeTurn(task) {
        const native = task.repository_context.nativeAgent;
        const params = JSON.stringify({
          message: task.objective,
          agentId: 'main',
          sessionKey: native.sessionKey,
          idempotencyKey: native.runId,
          thinking: 'off',
          deliver: false,
          timeout: 90,
        });
        await execFileAsync(process.execPath, [
          gatewayEntry, 'gateway', 'call', 'agent',
          '--url', 'ws://127.0.0.1:18789',
          '--token', gatewayToken,
          '--params', params,
          '--json', '--expect-final', '--timeout', '110000',
        ], { cwd: '/app', env: gatewayEnv, timeout: 120000, maxBuffer: 1024 * 1024 });
        return {
          ok: true,
          text: 'The real Gateway completed the owner-scoped Keeper tool turn.',
          nativeSubmission: { runId: native.runId, state: 'terminal' },
        };
      },
    };
    const conversationId = crypto.randomUUID();
    const turnId = crypto.randomUUID();
    const fabric = createAgentFabric({
      repository: routerRepository,
      adapters: new Map([['openclaw', adapter]]),
      env: { SNFX_NATIVE_AGENT_MODE_ENABLED: 'true' },
      logger: { error() {} },
      readConversation: async (actor, id) => actor === owner && id === conversationId
        ? { mode: 'agent' } : null,
    });
    fabric.setDispatcher({ enqueue: async () => {}, cancel: async () => false });
    const created = await fabric.createTask({
      mode: 'native-agent',
      runtimeId: 'openclaw',
      conversationId,
      turnId,
      objective: `Search Keeper for the exact entity named "${entityName}".`,
    }, owner);
    assert.equal(created.ok, true, JSON.stringify(created));
    taskId = created.task.id;
    const native = created.task.repository_context.nativeAgent;
    assert.equal(native.origin, 'openclaw-native-v1');
    assert.equal(native.conversationId, conversationId);
    assert.match(native.sessionKey, /^agent:main:/);
    assert.match(native.runId, /^[0-9a-f-]{36}$/i);
    const persisted = await routerRepository.getTask(taskId, owner, { includeObjective: true });
    assert.deepEqual(persisted.repository_context.nativeAgent, native);
    assert.equal(persisted.correlation_id, turnId);

    await fabric.executeTask(taskId);
    const afterTurn = await routerRepository.getTask(taskId, owner, { includeObjective: true });
    assert.equal(afterTurn.status, 'running');
    assert.equal(afterTurn.error_code, 'native_delegation_unreconciled',
      'The native root remains pending the separately owned lifecycle reconciliation');
    assert.deepEqual(afterTurn.repository_context.nativeAgent, native);
    const { rows: [claimedRun] } = await pool.query(
      `SELECT id,runtime_id,status,completed_at FROM frost_agent_runs WHERE task_id=$1`,
      [taskId],
    );
    assert.equal(claimedRun.runtime_id, 'openclaw');
    assert.equal(claimedRun.status, 'completed');
    assert(claimedRun.completed_at);
    assert.notEqual(claimedRun.id, native.runId,
      'The SNFX run-row UUID must remain distinct from the native Gateway runId');

    const positive = routeResponses.filter(record => record.status === 200
      && record.owner === owner && record.path === '/entities'
      && record.identity.sessionKey === native.sessionKey
      && record.identity.runId === native.runId);
    const modelRequests = fs.readFileSync(modelLog, 'utf8').trim().split(/\r?\n/)
      .filter(Boolean).map(line => JSON.parse(line)).filter(entry => entry.kind === 'model-request');
    assert(modelRequests.length >= 2,
      `The scripted model must run the tool call and consume its result; saw ${modelRequests.length} request(s)`);
    assert(modelRequests.some(entry => entry.toolNames?.includes('tool_search')),
      `The real Gateway must expose native tool discovery; names=${JSON.stringify(modelRequests.map(entry => ({
        toolNames: entry.toolNames, schemas: entry.schemas, toolResults: entry.toolResults,
      })))}`);
    const toolSearchResults = modelRequests.flatMap(entry => entry.toolResults || [])
      .map(result => String(result.content || ''));
    assert(positive.length >= 1,
      `The real Gateway plugin must send the persisted v2 SDK identity while the SNFX run is active; `
      + `route=${JSON.stringify(routeRequests.map(record => ({
        path: record.path,
        status: record.status,
        ownerResolved: Boolean(record.owner),
        agentIsMain: record.identity.agentId === 'main',
        sessionKeyMatches: record.identity.sessionKey === native.sessionKey,
        runIdMatches: record.identity.runId === native.runId,
      })))} modelToolNames=${JSON.stringify(modelRequests.map(entry => (
        entry.toolNames
      )))} toolSearchResults=${JSON.stringify(toolSearchResults.map(result => result.slice(0, 500)))} gatewayLog=${
        fs.readFileSync(path.join(tempDir, 'gateway.log'), 'utf8').slice(-8000)}`);
    assert.deepEqual(positive[0].body.entities.map(item => item.id), [entity.id],
      'The real Gateway plugin response must include only the admitted owner entity');
    assert.notEqual(entity.id, foreignEntity.id);

    const ca = fs.readFileSync(certFile);
    const baseUrl = 'https://localhost:8444/api/frost/keeper-native/entities';
    const unboundRunId = crypto.randomUUID();
    const unbound = await getJson(`${baseUrl}?query=${encodeURIComponent(entityName)}&limit=5`, {
      identity: { ...native, agentId: 'main', runId: unboundRunId }, token: readToken, ca,
    });
    assert.equal(unbound.status, 200, 'A native background run needs no persisted SNFX task');
    assert.deepEqual(unbound.body.entities.map(item => item.id), [entity.id]);
    assert(routeRequests.some(record => record.identity.runId === unboundRunId
      && record.owner === PRIVATE_KEEPER_OWNER && record.status === 200));
    const completed = await getJson(`${baseUrl}?query=${encodeURIComponent(entityName)}&limit=5`, {
      identity: { ...native, agentId: 'main' }, token: readToken, ca,
    });
    assert.equal(completed.status, 200, 'SNFX task completion does not disable native service access');
    assert.deepEqual(completed.body.entities.map(item => item.id), [entity.id]);
    assert(routeRequests.some(record => record.identity.runId === native.runId
      && record.owner === PRIVATE_KEEPER_OWNER && record.status === 200));
    console.log('Keeper real Gateway acceptance: v2 plugin reached the shared private store over HTTPS; native runs remain usable without active SNFX tasks.');
  } finally {
    await waitForChild(gatewayProcess);
    await waitForChild(modelProcess);
    await close(routerServer);
    gatewayLog.end();
    modelLogOutput.end();
    if (schemaReady) {
      if (taskId) await pool.query('DELETE FROM frost_agent_tasks WHERE id=$1', [taskId]);
      for (const fixtureOwner of [owner, foreignOwner]) {
        await pool.query('DELETE FROM keeper.revision_embeddings WHERE owner=$1', [fixtureOwner]);
        await pool.query('DELETE FROM keeper.revisions WHERE owner=$1', [fixtureOwner]);
        await pool.query('DELETE FROM keeper.observations WHERE owner=$1', [fixtureOwner]);
        await pool.query('DELETE FROM keeper.identities WHERE owner=$1', [fixtureOwner]);
        await pool.query('DELETE FROM keeper.live_state WHERE owner=$1', [fixtureOwner]);
        await pool.query('DELETE FROM keeper.operations WHERE owner=$1', [fixtureOwner]);
        await pool.query('DELETE FROM keeper.entities WHERE owner=$1', [fixtureOwner]);
        await pool.query('DELETE FROM keeper.owners WHERE owner=$1', [fixtureOwner]);
      }
    }
    await pool.end();
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (ownsTlsDir) fs.rmSync(tlsDir, { recursive: true, force: true });
  }
}

function vmMiddleware(env, logger) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const matchFunction = name => {
    const match = source.match(new RegExp(`^function ${name}\\([^]*?^}`, 'm'));
    assert.ok(match, `The shipped server.js must define ${name}`);
    return match[0];
  };
  return vm.runInNewContext(
    `${matchFunction('frostKnowledgeToken')}\n${matchFunction('requireFrostKnowledgeAccess')}\nrequireFrostKnowledgeAccess`,
    { process: { env }, Buffer, crypto, logger, sharedKnowledge },
  )('read');
}

async function mainWithErrorReporting() {
  await main();
}

mainWithErrorReporting().catch(error => {
  process.stderr.write(`Keeper real Gateway acceptance failed: ${error.stack || error.message}\n`);
  process.exitCode = 1;
});
