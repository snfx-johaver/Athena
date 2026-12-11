'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');
const { createKeeperExtensions } = require('../lib/keeperExtensions');
const { fingerprint } = require('../lib/keeperKnowledge');
const { unifiInventoryBatches } = require('../lib/keeperInventorySources');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { applyKeeperExtensionsMigration, applyKeeperMigration } = require('../migrate/keeperMigration');
const { failureSummary, runUnifiRefresh } = require('../scripts/keeper-native-unifi-refresh');

const embeddingConfig = {
  baseUrl: 'http://fixture.invalid',
  model: 'keeper-fixture-3d',
  dimensions: 3,
};

function fixtureEmbedding(input) {
  const value = String(input).toLowerCase();
  if (value.includes('south')) return [0, 1, 0];
  if (value.includes('west')) return [0, 0, 1];
  return [1, 0, 0];
}

function syntheticUniFiReceipt(observedAt) {
  const items = [
    { _id: 'fixture-north-gateway', name: 'Fixture North Gateway', model: 'Fixture Gateway',
      mac: '02:00:00:00:00:01', state: 1, uptime: 86400, health: 'online' },
    { _id: 'fixture-south-switch', name: 'Fixture South Switch', model: 'Fixture Switch',
      mac: '02:00:00:00:00:02', state: 0, uptime: 43200, health: 'offline' },
    { _id: 'fixture-west-access-point', name: 'Fixture West Access Point', model: 'Fixture AP',
      mac: '02:00:00:00:00:03', state: 1, uptime: 21600, health: 'online' },
  ];
  return {
    ok: true,
    toolName: 'unifi_network__read',
    output: {
      content: [{ type: 'text', text: 'Synthetic UniFi fixture receipt' }],
      structuredContent: {
        source: 'unifi-direct',
        domain: 'network',
        operation: 'devices',
        site: 'default',
        observedAt,
        data: { count: items.length, truncated: false, items },
      },
    },
    source: 'plugin',
  };
}

function assertDisposableExtensions(server, extensions) {
  assert.match(server.database, /^keeper_test_[a-z0-9_]+$/i,
    'Refusing writes outside a disposable keeper_test_* database');
  assert(server.versionNum >= 170000 && server.versionNum < 180000,
    'Keeper refresh database-stage acceptance requires PostgreSQL 17');
  assert.match(server.version, /^17\.8(?:\D|$)/,
    'Use the repository-pinned PostgreSQL 17.8 extension image');
  const installed = new Map(extensions.map(extension => [extension.extname, extension]));
  assert.equal(installed.get('age')?.extversion, '1.7.0');
  assert.equal(installed.get('age')?.schema, 'ag_catalog');
  assert.equal(installed.get('vector')?.extversion, '0.8.1');
  assert.equal(installed.get('vector')?.schema, 'public');
}

async function main() {
  if (process.env.KEEPER_TEST_ALLOW_DISPOSABLE !== 'yes'
      || !process.env.KEEPER_TEST_DATABASE_URL) {
    const error = new Error('Requires KEEPER_TEST_ALLOW_DISPOSABLE=yes and a disposable KEEPER_TEST_DATABASE_URL');
    error.code = 'DISPOSABLE_DATABASE_OPT_IN_REQUIRED';
    throw error;
  }

  const pool = new Pool({
    connectionString: process.env.KEEPER_TEST_DATABASE_URL,
    max: 6,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 1000,
  });
  const stateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-unifi-db-stage-'));
  try {
    const { rows: [database] } = await pool.query(
      `SELECT current_database() AS database,current_setting('server_version') AS version,
              current_setting('server_version_num')::int AS "versionNum"`,
    );
    assert.match(database.database, /^keeper_test_[a-z0-9_]+$/i,
      'Refusing writes outside a disposable keeper_test_* database');
    assert(database.versionNum >= 170000 && database.versionNum < 180000,
      'Keeper refresh database-stage acceptance requires PostgreSQL 17');
    assert.match(database.version, /^17\.8(?:\D|$)/,
      'Use the repository-pinned PostgreSQL 17.8 extension image');

    const { rows: availableRows } = await pool.query(
      `SELECT name,default_version FROM pg_available_extensions
       WHERE name IN ('age','vector')`,
    );
    const available = new Map(availableRows.map(row => [row.name, row.default_version]));
    assert.equal(available.get('age'), '1.7.0');
    assert.equal(available.get('vector'), '0.8.1');
    await pool.query('CREATE EXTENSION IF NOT EXISTS age');
    await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
    const { rows: extensionRows } = await pool.query(
      `SELECT e.extname,e.extversion,n.nspname AS schema
       FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
       WHERE e.extname IN ('age','vector')`,
    );
    assertDisposableExtensions(database, extensionRows);

    await applyKeeperMigration(pool);
    await applyKeeperExtensionsMigration(pool);

    const repository = createKeeperRepository(pool);
    const extensions = createKeeperExtensions(pool, {
      embeddingConfig,
      generateEmbedding: fixtureEmbedding,
    });
    const owner = `keeper-test-unifi-refresh-${crypto.randomUUID()}`;
    const observedAt = new Date(Date.now() - 10000).toISOString();
    const sourceReceipt = syntheticUniFiReceipt(observedAt);
    let syntheticSourceReads = 0;
    let loseCommittedWriteResponse = true;
    const attemptedKeys = [];

    async function invoke(name, args) {
      switch (name) {
        case 'unifi_network__read':
          syntheticSourceReads++;
          return structuredClone(sourceReceipt);
        case 'keeper_capabilities':
          return { capabilities: await extensions.capabilities() };
        case 'keeper_inventory_reconcile': {
          attemptedKeys.push(args.idempotency_key);
          const receipt = await repository.inventory(owner, args);
          if (loseCommittedWriteResponse) {
            loseCommittedWriteResponse = false;
            const error = new Error('Synthetic lost response after disposable PostgreSQL commit');
            error.code = 'FIXTURE_RESPONSE_LOST';
            throw error;
          }
          return receipt;
        }
        case 'keeper_entities_search':
          return { entities: await repository.listEntities(owner, args) };
        case 'keeper_observations_search':
          return { observations: await repository.listObservations(owner, args) };
        case 'keeper_observation_history':
          return { revisions: await repository.history(owner, args.observation_id) };
        case 'keeper_state_list':
          return { state: await repository.listState(owner, args) };
        case 'keeper_graph_traverse':
          return { graph: await extensions.traverse(owner, args) };
        case 'keeper_semantic_index':
          return await extensions.index(owner, args);
        default:
          throw new Error(`Unexpected injected database-stage tool: ${name}`);
      }
    }

    const uncertainWrite = await runUnifiRefresh({ invoke, stateDirectory, topology: false })
      .then(() => assert.fail('The synthetic post-commit response loss must be observed'), error => error);
    assert.deepEqual(failureSummary(uncertainWrite), {
      stage: 'keeper_write',
      code: 'FIXTURE_RESPONSE_LOST',
    });
    assert.equal(uncertainWrite.cause.code, 'FIXTURE_RESPONSE_LOST');
    assert.equal(syntheticSourceReads, 1);
    const pendingPath = path.join(stateDirectory, 'unifi-refresh.pending.json');
    assert.equal(fs.existsSync(pendingPath), true,
      'The runner must preserve the synthetic receipt and original idempotency key after an ambiguous commit');

    const recovered = await runUnifiRefresh({ invoke, stateDirectory, topology: false });
    assert.equal(syntheticSourceReads, 1,
      'Recovery reuses the exact synthetic source receipt without another source read');
    assert.equal(attemptedKeys[0], attemptedKeys[1],
      'Recovery retries the exact original idempotency key after the committed response was lost');
    assert.equal(recovered.source_records, 4);
    assert.equal(recovered.verified_entities, 4);
    assert.equal(recovered.graph_engine, 'apache_age');
    assert.equal(recovered.graph_paths, 3,
      'UniFi inventory maps each device to a source-backed site node, yielding traversable location edges');
    assert.equal(recovered.indexed_observations, 7);
    assert.equal(recovered.semantic_engine, 'pgvector');
    assert.equal(fs.existsSync(pendingPath), false,
      'Pending evidence is removed only after real repository readback and indexing succeed');

    const repeated = await runUnifiRefresh({ invoke, stateDirectory, topology: false });
    assert.equal(syntheticSourceReads, 2);
    assert.equal(repeated.verified_entities, 4);
    assert.equal(repeated.indexed_observations, 7);

    const entities = await repository.listEntities(owner, { limit: 100 });
    const observations = await repository.listObservations(owner, { limit: 100 });
    const states = await repository.listState(owner, { limit: 100 });
    assert.equal(entities.length, 4, 'Exact replay must not duplicate source-identified entities');
    assert.equal(observations.length, 7, 'Exact replay must not duplicate canonical inventory facts and location edges');
    assert.equal(states.length, 4, 'Each source record keeps a separate inventory_seen state');
    assert(observations.every(row => row.source_system === 'unifi-network'
      && row.knowledge_type === 'remembered_observation' && row.live === false));
    assert(states.every(row => row.key === 'inventory_seen'
      && row.knowledge_type === 'operational_state' && row.freshness === 'current'));
    assert(observations.every(row => !Object.hasOwn(row.value, 'health')
      && !Object.hasOwn(row.value, 'uptime') && !Object.hasOwn(row.value, 'state')),
    'Health/status/uptime fields from the synthetic source must not become remembered facts');

    const { rows: [counts] } = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM keeper.entities WHERE owner=$1) AS entities,
         (SELECT count(*)::int FROM keeper.observations WHERE owner=$1) AS observations,
         (SELECT count(*)::int FROM keeper.revisions WHERE owner=$1) AS revisions,
         (SELECT count(*)::int FROM keeper.live_state WHERE owner=$1) AS states,
         (SELECT count(*)::int FROM keeper.revision_embeddings WHERE owner=$1) AS embeddings`,
      [owner],
    );
    assert.deepEqual(counts, {
      entities: 4,
      observations: 7,
      revisions: 7,
      states: 4,
      embeddings: 7,
    });

    const retrieved = await extensions.search(owner, {
      query: 'Fixture North Gateway',
      limit: 3,
    });
    assert.equal(retrieved.engine, 'pgvector');
    assert.equal(retrieved.results[0].id, observations.find(row => row.source_key === 'device:fixture-north-gateway').id);
    assert.equal(Number(retrieved.results[0].similarity), 1,
      'The deterministic fixture embedding must traverse real pgvector storage and retrieval');

    const beforeInvalid = counts.entities;
    const invalidDirectory = path.join(stateDirectory, 'invalid');
    const invalidInvoke = async (name, args) => {
      if (name === 'unifi_network__read') {
        const receipt = syntheticUniFiReceipt(observedAt);
        receipt.output.structuredContent.data.truncated = true;
        return receipt;
      }
      if (name === 'keeper_inventory_reconcile') {
        throw new Error('Invalid source must be rejected before repository writes');
      }
      return invoke(name, args);
    };
    const invalid = await runUnifiRefresh({ invoke: invalidInvoke, stateDirectory: invalidDirectory, topology: false })
      .then(() => assert.fail('Truncated synthetic source must fail closed'), error => error);
    assert.deepEqual(failureSummary(invalid), {
      stage: 'source_validation',
      code: 'SOURCE_RECEIPT_INVALID',
    });
    const { rows: [{ entities: afterInvalid }] } = await pool.query(
      'SELECT count(*)::int AS entities FROM keeper.entities WHERE owner=$1', [owner]);
    assert.equal(afterInvalid, beforeInvalid);

    const staleDirectory = path.join(stateDirectory, 'stale');
    fs.mkdirSync(staleDirectory, { recursive: true, mode: 0o700 });
    const stalePreparedAt = Date.now() - 3600001;
    const staleSource = syntheticUniFiReceipt(new Date(stalePreparedAt - 10000).toISOString());
    const stalePending = {
      format: 'keeper-native-inventory-v1',
      source_receipt_sha256: fingerprint(staleSource),
      prepared_at: new Date(stalePreparedAt).toISOString(),
      ...unifiInventoryBatches(staleSource, stalePreparedAt),
      source_receipt: staleSource,
      receipts: [],
    };
    fs.writeFileSync(path.join(staleDirectory, 'unifi-refresh.pending.json'),
      JSON.stringify(stalePending), { mode: 0o600, flag: 'wx' });
    const stale = await runUnifiRefresh({
      invoke: async () => assert.fail('Stale pending evidence must not call source or repository tools'),
      stateDirectory: staleDirectory,
    }).then(() => assert.fail('Stale pending evidence must fail closed'), error => error);
    assert.deepEqual(failureSummary(stale), {
      stage: 'source_validation',
      code: 'SOURCE_RECEIPT_INVALID',
    });
    assert.match(stale.cause.message, /stale/i);

    console.log(JSON.stringify({
      qualification: 'synthetic-source-to-runner-to-disposable-postgresql',
      database: { name: database.database, version: database.version },
      extensions: Object.fromEntries(extensionRows.map(row => [row.extname, row.extversion])),
      database_adapter: 'injected actual repository and extension service; no OpenClaw SDK identity',
      source: 'synthetic UniFi receipt only; zero live source calls',
      recovery: 'same source receipt and idempotency key after committed response loss',
      entities: counts.entities,
      observations: counts.observations,
      states: counts.states,
      revisions: counts.revisions,
      pgvector_embeddings: counts.embeddings,
      graph_engine: recovered.graph_engine,
      graph_paths: recovered.graph_paths,
      semantic_retrieval: retrieved.engine,
      truncation_rejected_before_write: true,
      stale_receipt_rejected_before_source_or_write: true,
      production_source_calls: 0,
      production_keeper_writes: 0,
      native_gateway_auth_or_sdk: 'not exercised; independently qualified by runtime owner',
      unattended_scheduler: 'not exercised',
    }));
  } finally {
    try {
      await pool.end();
    } finally {
      fs.rmSync(stateDirectory, { recursive: true, force: true });
    }
  }
}

if (require.main === module) {
  main().catch(error => {
    const summary = error && typeof error === 'object' && error.stage && error.code
      ? { stage: error.stage, code: error.code }
      : { stage: 'qualification', code: typeof error?.code === 'string' ? error.code : 'FAILED' };
    console.error(JSON.stringify({ event: 'keeper_unifi_postgres_qualification_failed', ...summary }));
    if (error instanceof assert.AssertionError) console.error(error.stack);
    process.exitCode = 1;
  });
}

module.exports = { assertDisposableExtensions, fixtureEmbedding, syntheticUniFiReceipt };
