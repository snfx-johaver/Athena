'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const http = require('node:http');
const { Pool } = require('pg');
const { applyKeeperMigration } = require('../../migrate/keeperMigration');
const { createKeeperRepository } = require('../../migrate/keeperRepository');
const { createKeeperExtensions } = require('../../lib/keeperExtensions');
const { keeperEmbeddingTarget } = require('../../lib/keeperEmbeddingTarget');
const { PRIVATE_KEEPER_OWNER } = require('../../lib/keeperScope');

async function runKeeperStagingPostgres() {
  const socket = process.env.KEEPER_TEST_PG_SOCKET;
  const database = process.env.KEEPER_TEST_DATABASE;
  if (process.env.KEEPER_TEST_ALLOW_DISPOSABLE !== 'yes' || !socket || !path.isAbsolute(socket)
      || !/^keeper_test_[a-z0-9_]+$/.test(database || '')) {
    throw new Error('Explicit disposable Unix socket and keeper_test_* database required');
  }
  const options = { host: socket, database, user: 'postgres', connectionTimeoutMillis: 5000 };
  const pool = new Pool({ ...options, max: 4 });
  const stagePool = new Pool({ ...options, max: 2 });
  const writerPool = new Pool({ ...options, max: 1 });
  let releaseEmbed;
  try {
    const identity = await pool.query(`SELECT current_database() AS name,
      current_setting('server_version_num')::int AS version,
      to_regnamespace('keeper')::text AS keeper_schema,
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')) AS public_relations,
      (SELECT extversion FROM pg_extension WHERE extname='vector') AS vector_version`);
    const actual = identity.rows[0];
    assert.equal(actual.name, database);
    assert(actual.version >= 170000 && actual.version < 180000);
    assert.equal(actual.keeper_schema, null, 'refuse an existing Keeper schema');
    assert.equal(actual.public_relations, 0, 'refuse a database with existing public relations');
    assert.match(actual.vector_version, /^0\.8\.[1-9]\d*$/);
    await applyKeeperMigration(pool);
    await pool.query(fs.readFileSync(path.join(__dirname, '..', '..', 'migrate', '005_keeper_extensions.sql'), 'utf8'));
    await pool.query("CREATE TABLE public.embeddings (content text); INSERT INTO public.embeddings VALUES ('site sentinel')");

    const owner = 'staging-fixture-' + randomUUID();
    const repository = createKeeperRepository(pool);
    const timestamp = new Date(Date.now() - 60000).toISOString();
    const entity = await repository.resolveEntity(owner, { idempotency_key: randomUUID(), kind: 'service',
      name: 'staging fixture', observed_at: timestamp, identities: [{ namespace: 'fixture', key: randomUUID() }] });
    const observation = value => ({ idempotency_key: randomUUID(), expected_revision: 0, entity_id: entity.id,
      predicate: 'region', kind: 'fact', value, source: { system: 'fixture', key: 'source' },
      observed_at: timestamp, valid_from: timestamp });
    const north = await repository.writeObservation(owner, observation('north'));
    const south = await repository.writeObservation(owner, observation('south'));
    const legacyConfig = { baseUrl: 'http://127.0.0.1:1234', model: 'fixture-model', dimensions: 3 };
    const targetConfig = keeperEmbeddingTarget({ KEEPER_EMBEDDING_TARGET_ENABLED: 'true',
      KEEPER_EMBEDDING_TARGET_URL: 'http://127.0.0.1:1234', KEEPER_EMBEDDING_TARGET_MODEL: 'fixture-model',
      KEEPER_EMBEDDING_TARGET_DIMENSIONS: '3', KEEPER_EMBEDDING_TARGET_GENERATION: 'isolated-test' });
    const legacyEmbed = async input => input.includes('south') ? [0, 1, 0] : [1, 0, 0];
    const targetEmbed = async (input, config) => {
      assert.equal(config.model, 'fixture-model', 'provider gets its real model, not the generation identity');
      return input.includes('south') ? [1, 0, 0] : [0, 1, 0];
    };
    const legacy = createKeeperExtensions(pool, { embeddingConfig: legacyConfig, generateEmbedding: legacyEmbed });
    const target = createKeeperExtensions(pool, { embeddingConfig: targetConfig, generateEmbedding: targetEmbed });
    await legacy.index(owner, { observation_ids: [north.id, south.id] });
    assert.equal((await target.stageIndex(owner)).indexed.length, 2);
    const targetResults = await target.search(owner, { query: 'south' });
    assert.deepEqual(targetResults.results.map(row => row.id), [south.id, north.id]);
    assert.equal(Number(targetResults.results[0].similarity), 1);
    assert.equal(Number(targetResults.results[1].similarity), 0);
    const legacyResults = await legacy.search(owner, { query: 'north' });
    assert.deepEqual(legacyResults.results.map(row => row.id), [north.id, south.id]);
    const vectors = await pool.query(`SELECT embedding_model,count(*)::int AS count
      FROM keeper.revision_embeddings WHERE owner=$1 GROUP BY embedding_model`, [owner]);
    assert.deepEqual(new Map(vectors.rows.map(row => [row.embedding_model, row.count])),
      new Map([[legacyConfig.model, 2], [targetConfig.indexIdentity, 2]]));
    console.log('  ok actual pgvector cosine ranking and separate immutable generations');

    const seedCoverage = await target.coverageAllIndex();
    const seed = await target.exportIndexSeed({
      format: 'keeper-embedding-seed-v1', generation: targetConfig.indexIdentity,
      model: targetConfig.model, dimensions: targetConfig.dimensions,
      provenance: { dumpSha256: 'a'.repeat(64), completionReceiptSha256: 'b'.repeat(64),
        parityReceiptSha256: 'c'.repeat(64), coverage: seedCoverage,
        parity: { passed: true, samples: 50, threshold: 0.9999, minimumCosine: 1,
          generation: targetConfig.indexIdentity, dimensions: targetConfig.dimensions, sampleSha256: 'd'.repeat(64) } },
    });
    const legacyBeforeSeed = await pool.query(`SELECT observation_id,embedding::text,content_sha256
      FROM keeper.revision_embeddings WHERE owner=$1 AND embedding_model=$2 ORDER BY observation_id`,
    [owner, legacyConfig.model]);
    await pool.query(`DELETE FROM keeper.revision_embeddings
      WHERE owner=$1 AND observation_id=$2 AND embedding_model=$3`, [owner, north.id, targetConfig.indexIdentity]);
    const seeded = await createKeeperExtensions(pool, {
      embeddingConfig: targetConfig, generateEmbedding: async () => assert.fail('complete fixture seed called provider'),
    }).stageAllIndex({ seed });
    assert.equal(seeded.seeded.inserted, 1);
    assert.equal(seeded.seeded.existingTargetRows, 1);
    assert.equal(seeded.indexed, 0);
    assert.deepEqual(await target.coverageAllIndex(), seedCoverage);
    assert.deepEqual((await pool.query(`SELECT observation_id,embedding::text,content_sha256
      FROM keeper.revision_embeddings WHERE owner=$1 AND embedding_model=$2 ORDER BY observation_id`,
    [owner, legacyConfig.model])).rows, legacyBeforeSeed.rows);
    console.log('  ok actual pgvector bulk seed insert, partial reuse and unchanged legacy vectors; synthetic provenance only');

    async function waitForLock(pid) {
      const end = Date.now() + 3000;
      while (Date.now() < end) {
        const activity = await pool.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1', [pid]);
        if (activity.rows[0]?.wait_event_type === 'Lock') return;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error('Writer did not reach a PostgreSQL lock wait');
    }

    async function deadline(promise, label, timeoutMs = 5000) {
      let timer;
      try {
        return await Promise.race([promise, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
        })]);
      } finally {
        clearTimeout(timer);
      }
    }

    async function contention(mode) {
      const item = await repository.writeObservation(owner, observation(mode));
      let entered;
      const started = new Promise(resolve => { entered = resolve; });
      const blocked = new Promise(resolve => { releaseEmbed = resolve; });
      let stagePid;
      const wrappedStagePool = {
        query: stagePool.query.bind(stagePool),
        async connect() {
          const client = await stagePool.connect();
          stagePid = client.processID;
          return client;
        },
      };
      const staged = createKeeperExtensions(wrappedStagePool, {
        embeddingConfig: targetConfig,
        generateEmbedding: async () => {
          entered();
          await blocked;
          if (mode === 'failure') throw new Error('planted staged provider failure');
          return [1, 0, 0];
        },
      });
      const stage = staged.stageIndex(owner, { limit: 1 });
      stage.catch(() => {});
      await deadline(Promise.race([started, stage.then(() => {
        throw new Error('Staging ended before generation');
      })]), 'staged generation');
      let writerPid;
      const wrappedWriterPool = {
        query: writerPool.query.bind(writerPool),
        async connect() {
          const client = await writerPool.connect();
          writerPid = client.processID;
          if (mode === 'timeout') await client.query("SET lock_timeout='500ms'");
          return client;
        },
      };
      const writer = createKeeperRepository(wrappedWriterPool);
      const input = { ...observation('corrected'), id: item.id,
        expected_revision: 1, reason: 'concurrent correction' };
      const update = writer.writeObservation(owner, input);
      update.catch(() => {});
      const writerDeadline = Date.now() + 3000;
      while (!writerPid && Date.now() < writerDeadline) await new Promise(resolve => setTimeout(resolve, 5));
      assert(writerPid, 'writer must acquire a separate PostgreSQL connection');
      assert.notEqual(stagePid, writerPid, 'contention must use different PostgreSQL backends');
      await waitForLock(writerPid);
      if (mode === 'timeout') {
        await assert.rejects(deadline(update, 'writer lock timeout'), error => error.code === '55P03');
        assert.equal((await repository.history(owner, item.id)).length, 1, 'timed-out write must roll back');
      }
      releaseEmbed();
      releaseEmbed = null;
      if (mode === 'failure') await assert.rejects(deadline(stage, 'failed staging'), /planted staged provider failure/);
      else assert.equal((await deadline(stage, 'staging commit')).indexed.length, 1);
      assert.equal((await deadline(mode === 'timeout' ? writer.writeObservation(owner, input) : update, 'writer completion')).revision, 2,
        'writer resumes or safely retries after staged transaction ends');
      const rows = await pool.query(`SELECT revision FROM keeper.revision_embeddings
        WHERE owner=$1 AND observation_id=$2 AND embedding_model=$3`, [owner, item.id, targetConfig.indexIdentity]);
      assert.deepEqual(rows.rows.map(row => row.revision), mode === 'failure' ? [] : [1]);
      assert(!(await target.search(owner, { query: 'corrected' })).results.some(row => row.id === item.id),
        'stale revision must not be returned after the writer commits');
      assert.equal((await target.stageIndex(owner, { limit: 1 })).indexed.length, 1);
      assert((await target.search(owner, { query: 'corrected' })).results.some(row => row.id === item.id && row.revision === 2));
    }
    await contention('success');
    await contention('failure');
    await contention('timeout');
    await writerPool.query('RESET lock_timeout');
    const contested = await repository.writeObservation(owner, observation('two indexers'));
    let firstEntered;
    const firstStarted = new Promise(resolve => { firstEntered = resolve; });
    const firstBlocked = new Promise(resolve => { releaseEmbed = resolve; });
    let firstPid, secondPid, redundantCalls = 0;
    const tracked = (source, record) => ({
      query: source.query.bind(source),
      async connect() {
        const client = await source.connect();
        record(client.processID);
        return client;
      },
    });
    const first = createKeeperExtensions(tracked(stagePool, pid => { firstPid = pid; }), {
      embeddingConfig: targetConfig,
      generateEmbedding: async () => { firstEntered(); await firstBlocked; return [0, 1, 0]; },
    });
    const second = createKeeperExtensions(tracked(writerPool, pid => { secondPid = pid; }), {
      embeddingConfig: targetConfig,
      generateEmbedding: async () => { redundantCalls++; return [0, 1, 0]; },
    });
    const firstRun = first.stageIndex(owner, { limit: 1 });
    firstRun.catch(() => {});
    await deadline(Promise.race([firstStarted, firstRun.then(() => {
      throw new Error('First indexer ended before generation');
    })]), 'first indexer');
    const secondRun = second.stageIndex(owner, { limit: 1 });
    secondRun.catch(() => {});
    const secondDeadline = Date.now() + 3000;
    while (!secondPid && Date.now() < secondDeadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert(secondPid && firstPid !== secondPid, 'indexers must use independent PostgreSQL backends');
    await waitForLock(secondPid);
    releaseEmbed();
    releaseEmbed = null;
    assert.equal((await deadline(firstRun, 'first indexer commit')).indexed.length, 1);
    assert.equal((await deadline(secondRun, 'second indexer recheck')).indexed.length, 0);
    assert.equal(redundantCalls, 0, 'waiting indexer must recheck before contacting the provider');
    assert.equal((await pool.query(`SELECT count(*)::int AS count FROM keeper.revision_embeddings
      WHERE owner=$1 AND observation_id=$2 AND embedding_model=$3`, [owner, contested.id, targetConfig.indexIdentity])).rows[0].count, 1);
    const held = await repository.writeObservation(owner, observation('held by writer'));
    const holder = await writerPool.connect();
    let attempts = 0;
    const waitingIndexer = createKeeperExtensions(pool, {
      embeddingConfig: targetConfig, generateEmbedding: async () => { attempts++; return [1, 0, 0]; },
    });
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE', [owner]);
      await assert.rejects(deadline(waitingIndexer.stageIndex(owner, { limit: 1 }), 'indexer lock timeout'),
        error => error.code === '55P03' && error.indexedCount === 0);
      assert.equal(attempts, 0, 'timed-out indexer must not contact the provider');
      assert.equal((await pool.query(`SELECT count(*)::int AS count FROM keeper.revision_embeddings
        WHERE owner=$1 AND observation_id=$2 AND embedding_model=$3`, [owner, held.id, targetConfig.indexIdentity])).rows[0].count, 0);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    assert.equal((await waitingIndexer.stageIndex(owner, { limit: 1 })).indexed.length, 1);

    const privateEntity = await repository.resolveEntity(PRIVATE_KEEPER_OWNER, {
      idempotency_key: randomUUID(), kind: 'service', name: 'CLI fixture', observed_at: timestamp,
      identities: [{ namespace: 'fixture', key: randomUUID() }],
    });
    const privateFact = await repository.writeObservation(PRIVATE_KEEPER_OWNER,
      { ...observation('CLI fixture'), entity_id: privateEntity.id });
    const requests = [];
    const provider = http.createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        requests.push({ url: req.url, body: JSON.parse(body) });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ embedding: [1, 0, 0] }] }));
      });
    });
    await new Promise((resolve, reject) => {
      provider.once('error', reject);
      provider.listen(0, '127.0.0.1', resolve);
    });
    const parityDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-parity-pg-'));
    const parityFile = path.join(parityDirectory, 'samples.json');
    try {
      const env = {
        PATH: process.env.PATH, PGHOST: socket, PGDATABASE: database, PGUSER: 'postgres',
        KEEPER_EMBEDDING_TARGET_ENABLED: 'true', KEEPER_EMBEDDING_TARGET_URL: `http://127.0.0.1:${provider.address().port}`,
        KEEPER_EMBEDDING_TARGET_MODEL: 'cli-fixture-model', KEEPER_EMBEDDING_TARGET_DIMENSIONS: '3',
        KEEPER_EMBEDDING_TARGET_GENERATION: 'cli-fixture', KEEPER_EMBEDDING_STAGE_DATABASE: database,
        KEEPER_EMBEDDING_STAGE_CONFIRM: 'stage-one-batch',
      };
      async function runCli(script, environment) {
        const child = spawn(process.execPath, [path.join(__dirname, '..', '..', 'scripts', script)],
          { env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = '';
        child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
        child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
        const completion = new Promise((resolve, reject) => {
          child.once('error', reject);
          child.once('close', code => resolve(code));
        });
        let result;
        try {
          result = await deadline(completion, 'staging CLI', 30000);
        } catch (error) {
          child.kill();
          await completion.catch(() => {});
          throw error;
        }
        return { result, stdout, stderr };
      }
      const { result, stdout, stderr } = await runCli('keeper-embedding-stage.js', env);
      assert.equal(result, 0, `staging CLI failed: ${stderr}`);
      const receipt = JSON.parse(stdout);
      assert.equal(receipt.indexed, 1);
      assert.equal(receipt.generation, keeperEmbeddingTarget(env).indexIdentity);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].url, '/v1/embeddings');
      assert.equal(requests[0].body.model, 'cli-fixture-model');
      assert.equal((await pool.query(`SELECT count(*)::int AS count FROM keeper.revision_embeddings
        WHERE owner=$1 AND observation_id=$2 AND embedding_model=$3`,
      [PRIVATE_KEEPER_OWNER, privateFact.id, receipt.generation])).rows[0].count, 1);
      fs.writeFileSync(parityFile, JSON.stringify({
        samples: Array.from({ length: 50 }, (_, index) => ({
          input: `Isolated parity sample ${index}`, embedding: [1, 0, 0],
        })),
      }));
      const fullEnv = {
        ...env, KEEPER_EMBEDDING_TARGET_MODEL: 'nomic-fixture-model',
        KEEPER_EMBEDDING_TARGET_GENERATION: 'full-parity-fixture',
        KEEPER_NOMIC_CUTOVER_CONFIRM: 'stage-all-keepers', KEEPER_NOMIC_CUTOVER_QUIESCED: 'true',
        KEEPER_NOMIC_CUTOVER_CHECKPOINT_VERIFIED: 'true',
        KEEPER_NOMIC_CUTOVER_CHECKPOINT_RECEIPT: 'disposable-fixture',
        KEEPER_NOMIC_PARITY_SAMPLES_FILE: parityFile,
      };
      const fullTarget = keeperEmbeddingTarget(fullEnv);
      const source = await pool.query(`SELECT count(*)::int AS count FROM (
        SELECT owner,observation_id,revision FROM keeper.revision_embeddings
        UNION SELECT o.owner,o.id,o.revision FROM keeper.observations o JOIN keeper.revisions r
          ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
          WHERE r.status='asserted' AND r.valid_from<=now()
            AND (r.valid_until IS NULL OR r.valid_until>now())
      ) inventory`);
      const retainedBefore = (await pool.query(`SELECT md5(string_agg(
        row_to_json(e)::text,E'\\n' ORDER BY owner,observation_id,revision,embedding_model,embedding_dimensions)) AS hash
        FROM keeper.revision_embeddings e`)).rows[0].hash;
      const full = await runCli('keeper-nomic-cutover.js', fullEnv);
      assert.equal(full.result, 0, `full staging failed: ${full.stderr}`);
      const [gate, completed] = full.stdout.trim().split('\n').map(line => JSON.parse(line));
      assert.equal(gate.parity.samples, 50);
      assert.equal(gate.parity.minimumCosine, 1);
      assert.equal(gate.parity.passed, true);
      assert.equal(completed.generation, fullTarget.indexIdentity);
      assert.equal(completed.coverage.complete, true);
      assert.equal(completed.coverage.sourceCount, source.rows[0].count);
      assert.equal(completed.coverage.targetCount, source.rows[0].count);
      assert.equal(completed.indexed, source.rows[0].count);
      assert.equal(completed.ownerCount, 2);
      const retainedAfter = (await pool.query(`SELECT md5(string_agg(
        row_to_json(e)::text,E'\\n' ORDER BY owner,observation_id,revision,embedding_model,embedding_dimensions)) AS hash
        FROM keeper.revision_embeddings e WHERE embedding_model<>$1`, [fullTarget.indexIdentity])).rows[0].hash;
      assert.equal(retainedAfter, retainedBefore, 'full reindex must retain every legacy vector byte');
      assert.equal(requests.length, 1 + 50 + source.rows[0].count);
      console.log(`  ok isolated 50-sample parity minimum 1; full generation ${completed.indexed}/${source.rows[0].count} across 2 owners`);
    } finally {
      fs.rmSync(parityFile, { force: true });
      fs.rmdirSync(parityDirectory);
      provider.closeAllConnections();
      await new Promise((resolve, reject) => provider.close(error => error ? reject(error) : resolve()));
    }
    assert.deepEqual((await pool.query('SELECT content FROM public.embeddings')).rows, [{ content: 'site sentinel' }]);
    console.log('  ok separate-backend writer/indexer contention, lock timeout/retry and failure rollback');
    console.log('  ok staging CLI with isolated provider and actual pgvector; Site RAG sentinel retained');
    console.log(`Keeper staging acceptance: PostgreSQL ${actual.version}, pgvector ${actual.vector_version}`);
  } finally {
    releaseEmbed?.();
    await Promise.all([writerPool.end(), stagePool.end(), pool.end()]);
  }
}

module.exports = { runKeeperStagingPostgres };
