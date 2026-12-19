'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { applyKeeperMigration } = require('../migrate/keeperMigration');
const { createKeeperExtensions } = require('../lib/keeperExtensions');
const { keeperEmbeddingTarget } = require('../lib/keeperEmbeddingTarget');
const { readSeedProvenance, readEmbeddingSeed, writeEmbeddingSeed, validateSeed } = require('../lib/keeperEmbeddingSeed');
const { main: stageMain } = require('../scripts/keeper-embedding-stage');

async function main() {
  const db = new PGlite();
  await db.waitReady;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'keeper-seed-'));
  const raw = { query: (sql, params) => params === undefined
    ? db.exec(sql).then(results => results.at(-1)) : db.query(sql, params) };
  let hook = async () => {}, providerCalls = 0;
  const writes = [];
  const query = async (sql, params) => {
    if (/^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) writes.push(sql);
    if (sql.includes('FROM pg_extension')) return { rows: [{ extname: 'vector', nspname: 'public' }] };
    const translated = sql.replace('$4::public.vector', '$4::jsonb').replace('t.embedding::public.vector', 't.embedding::jsonb');
    const result = await raw.query(translated, params);
    await hook(sql, params, result);
    return result;
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const config = keeperEmbeddingTarget({
    KEEPER_EMBEDDING_TARGET_ENABLED: 'true', KEEPER_EMBEDDING_TARGET_URL: 'http://fixture.invalid:1234',
    KEEPER_EMBEDDING_TARGET_MODEL: 'nomic-fixture', KEEPER_EMBEDDING_TARGET_DIMENSIONS: '3',
    KEEPER_EMBEDDING_TARGET_GENERATION: 'seed-fixture',
  });
  const service = createKeeperExtensions(pool, {
    embeddingConfig: config, generateEmbedding: async () => { providerCalls++; return [1, 2, 3]; },
  });
  try {
    await applyKeeperMigration(pool);
    await raw.query(`CREATE TABLE keeper.revision_embeddings (
      owner text,observation_id uuid,revision integer,embedding jsonb,
      embedding_model text,embedding_dimensions integer,content_sha256 text,
      PRIMARY KEY(owner,observation_id,revision,embedding_model,embedding_dimensions))`);
    const owner = 'seed-fixture', other = 'seed-other';
    const entity = randomUUID(), hidden = randomUUID();
    for (const scope of [owner, other]) {
      await raw.query('INSERT INTO keeper.owners(owner) VALUES($1)', [scope]);
      for (const id of [entity, hidden]) await raw.query(
        "INSERT INTO keeper.entities(owner,id,kind,name) VALUES($1,$2,'service','Seed fixture')", [scope, id]);
    }
    async function observation(value, scope = owner, id = randomUUID(), subject = entity) {
      await raw.query(`INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,revision)
        VALUES($1,$2,$3,'fixture','fact',1)`, [scope, id, subject]);
      await raw.query(`INSERT INTO keeper.revisions
        (owner,observation_id,revision,value,status,source_system,source_key,observed_at,valid_from)
        VALUES($1,$2,1,$3,'asserted','fixture','seed','2026-01-01','2026-01-01')`,
      [scope, id, JSON.stringify(value)]);
      return id;
    }
    const historical = await observation('historical');
    const legacy = createKeeperExtensions(pool, {
      embeddingConfig: { ...config, indexIdentity: 'legacy-fixture' }, generateEmbedding: async () => [3, 2, 1],
    });
    await legacy.index(owner, { observation_ids: [historical] });
    await raw.query(`INSERT INTO keeper.revisions
      (owner,observation_id,revision,value,status,reason,source_system,source_key,observed_at,valid_from)
      SELECT owner,observation_id,2,'"corrected"','asserted','fixture',source_system,source_key,observed_at,valid_from
      FROM keeper.revisions WHERE owner=$1 AND observation_id=$2`, [owner, historical]);
    await raw.query('UPDATE keeper.observations SET revision=2 WHERE owner=$1 AND id=$2', [owner, historical]);
    const changed = await observation('old');
    const partial = await observation('partial');
    await observation('hidden later', owner, randomUUID(), hidden);
    const foreign = await observation('same exact payload', other);
    assert.equal((await service.stageAllIndex()).indexed, 6);
    const coverage = await service.coverageAllIndex();
    assert.equal(coverage.complete, true);
    const completionFile = path.join(directory, 'completion.json'), parityFile = path.join(directory, 'parity.json');
    const dumpFile = path.join(directory, 'fixture.dump'), seedFile = path.join(directory, 'seed.jsonl');
    const parity = { passed: true, samples: 50, threshold: 0.9999, minimumCosine: 1,
      generation: config.indexIdentity, dimensions: config.dimensions, sampleSha256: 'a'.repeat(64) };
    await fs.writeFile(dumpFile, 'Synthetic fixture only; not a PostgreSQL archive.');
    await fs.writeFile(completionFile, JSON.stringify({ generation: config.indexIdentity, dimensions: 3, coverage }));
    await fs.writeFile(parityFile, JSON.stringify({ parity }));
    const header = await readSeedProvenance({ dumpFile, completionFile, parityFile }, config);
    const originalCompletion = { kind: 'stageComplete', generation: config.indexIdentity,
      separateDatabase: true, unixSocket: true, productionWrites: 0, activated: false,
      legacyVectorsUnchanged: true, coverage, parity, spotRecall: { queries: 3, matches: 3, limit: 12 } };
    await fs.writeFile(completionFile, JSON.stringify(originalCompletion));
    const originalHeader = await readSeedProvenance({ dumpFile, completionFile, parityFile: completionFile }, config);
    assert.deepEqual(originalHeader.provenance.parity, parity);
    assert.equal(originalHeader.provenance.parityReceiptSha256, originalHeader.provenance.completionReceiptSha256);
    for (const change of [{ dimensions: 4 }, { kind: undefined }, { legacyVectorsUnchanged: false },
      { productionWrites: 1 }, { activated: true }, { separateDatabase: false }, { unixSocket: false },
      { spotRecall: { queries: 3, matches: 2 } }, { parity: { ...parity, minimumCosine: 0.9 } }]) {
      await fs.writeFile(completionFile, JSON.stringify({ ...originalCompletion, ...change }));
      await assert.rejects(readSeedProvenance({ dumpFile, completionFile, parityFile }, config),
        error => ['STAGE_SEED_BINDING_INVALID', 'STAGE_SEED_COMPLETION_INVALID'].includes(error.code));
    }
    await fs.writeFile(completionFile, JSON.stringify(originalCompletion));
    await fs.writeFile(parityFile, JSON.stringify({ parity: { ...parity, generation: 'readonly-parity:fixture' } }));
    await assert.rejects(readSeedProvenance({ dumpFile, completionFile, parityFile }, config),
      error => error.code === 'STAGE_SEED_COMPLETION_INVALID');
    await fs.writeFile(completionFile, JSON.stringify({ generation: config.indexIdentity, dimensions: 3, coverage }));
    await fs.writeFile(parityFile, JSON.stringify({ parity }));
    const seed = await service.exportIndexSeed(header);
    const output = await writeEmbeddingSeed(seedFile, seed, config);
    assert.equal(output.rows, 6);
    assert.deepEqual(await readEmbeddingSeed(seedFile, output.sha256, config), seed);
    await assert.rejects(writeEmbeddingSeed(seedFile, seed, config), error => error.code === 'EEXIST');
    await assert.rejects(readEmbeddingSeed(seedFile, 'b'.repeat(64), config),
      error => error.code === 'STAGE_SEED_DIGEST_MISMATCH');
    await assert.rejects(readEmbeddingSeed(seedFile, output.sha256, { ...config, dimensions: 4 }),
      error => error.code === 'STAGE_SEED_BINDING_INVALID');
    const duplicate = structuredClone(seed);
    duplicate.rows.push(duplicate.rows[0]);
    duplicate.header.provenance.coverage.sourceCount++;
    duplicate.header.provenance.coverage.targetCount++;
    assert.throws(() => validateSeed(duplicate, config), error => error.code === 'STAGE_SEED_DUPLICATE');
    for (const vector of [[0, 0, 0], [1, 2], [Infinity, 0, 0], [1e100, 0, 0], [1e-100, 0, 0]]) {
      const invalid = structuredClone(seed);
      invalid.rows[0].embedding = vector;
      assert.throws(() => validateSeed(invalid, config), error => error.code === 'STAGE_SEED_VECTOR_INVALID');
    }
    const invalidProof = structuredClone(header);
    invalidProof.provenance.parity.minimumCosine = 0.99989;
    await assert.rejects(service.exportIndexSeed(invalidProof), error => error.code === 'STAGE_SEED_BINDING_INVALID');
    const wrongReceipt = structuredClone(header);
    wrongReceipt.provenance.coverage.receipt = 'f'.repeat(64);
    await assert.rejects(service.exportIndexSeed(wrongReceipt), error => error.code === 'STAGE_SEED_RECEIPT_MISMATCH');

    await raw.query('DELETE FROM keeper.revision_embeddings WHERE embedding_model=$1 AND observation_id<>$2',
      [config.indexIdentity, partial]);
    await raw.query("UPDATE keeper.revision_embeddings SET embedding='[0,1,0]' WHERE embedding_model=$1",
      [config.indexIdentity]);
    await raw.query(`UPDATE keeper.revisions SET value='"changed"' WHERE owner=$1 AND observation_id=$2`, [owner, changed]);
    await raw.query(`INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at)
      VALUES($1,'athena:content','now-hidden',$2,'2026-01-01')`, [owner, hidden]);
    await observation('new missing revision');
    await observation('same exact payload', owner, foreign);
    const snapshot = async () => JSON.stringify((await raw.query(`SELECT 'observations' AS kind,row_to_json(o)::text AS row
      FROM keeper.observations o UNION ALL SELECT 'revisions',row_to_json(r)::text FROM keeper.revisions r
      UNION ALL SELECT 'owners',row_to_json(o)::text FROM keeper.owners o
      UNION ALL SELECT 'entities',row_to_json(e)::text FROM keeper.entities e
      UNION ALL SELECT 'identities',row_to_json(i)::text FROM keeper.identities i
      UNION ALL SELECT 'legacy',row_to_json(e)::text FROM keeper.revision_embeddings e
      WHERE embedding_model='legacy-fixture' ORDER BY kind,row`)).rows);
    const before = await snapshot();
    providerCalls = 0;
    writes.length = 0;
    const plan = await service.seedAllIndex(seed);
    assert.deepEqual(plan, { sourceCount: 7, seedRows: 6, matchedSeedRows: 4, changedSeedRows: 1,
      unmatchedSeedRows: 1, existingTargetRows: 1, inserted: 0, remaining: 3 });
    assert.equal(writes.length, 0, 'default inventory has no write statements or provider calls');
    assert.equal(providerCalls, 0);
    await assert.rejects(service.stageAllIndex({ seed }), error => error.code === 'STAGE_SEED_REMAINDER_EXCEEDED');
    await assert.rejects(service.stageAllIndex({ seed, maxSeedRemaining: 2 }),
      error => error.code === 'STAGE_SEED_REMAINDER_EXCEEDED');
    await assert.rejects(service.stageAllIndex({ seed, maxSeedRemaining: '3' }),
      error => error.code === 'STAGE_SEED_BUDGET_INVALID');
    assert.equal(writes.length, 0, 'default zero cold budget rejects before seed writes or provider calls');
    assert.equal(providerCalls, 0);
    await raw.query("UPDATE keeper.revision_embeddings SET content_sha256=$1 WHERE embedding_model=$2",
      ['f'.repeat(64), config.indexIdentity]);
    await assert.rejects(service.seedAllIndex(seed), error => error.code === 'STAGE_SEED_TARGET_CONFLICT');
    const original = seed.rows.find(row => row.observation_id === partial);
    await raw.query('UPDATE keeper.revision_embeddings SET content_sha256=$1 WHERE embedding_model=$2',
      [original.content_sha256, config.indexIdentity]);
    const result = await service.stageAllIndex({ seed, maxSeedRemaining: 3 });
    assert.equal(result.seeded.inserted, 3, 'bulk promotion inserts only missing, exactly matching eligible tuples');
    assert.equal(result.seeded.remaining, 3);
    assert.equal(result.indexed, 3);
    assert.equal(providerCalls, 3, 'only changed, absent and cross-owner revisions use the provider');
    assert.equal(await snapshot(), before, 'canonical facts/revisions and legacy vector bytes remain unchanged');
    assert.deepEqual((await raw.query(
      'SELECT embedding FROM keeper.revision_embeddings WHERE owner=$1 AND observation_id=$2 AND embedding_model=$3',
      [owner, partial, config.indexIdentity])).rows[0].embedding, [0, 1, 0], 'valid partial vector is never overwritten');
    const covered = await service.coverageAllIndex();
    assert(covered.complete);
    assert.equal(covered.sourceCount, 7);
    assert.deepEqual(await service.coverageAllIndex(), covered, 'unchanged full-coverage gate is stable');
    assert.equal((await service.stageAllIndex({ seed })).seeded.inserted, 0);
    assert.equal(providerCalls, 3, 'replaying the immutable seed cannot repeat inference or overwrite partials');

    await raw.query(`DELETE FROM keeper.revision_embeddings
      WHERE owner=$1 AND observation_id=$2 AND revision=1 AND embedding_model=$3`, [owner, historical, config.indexIdentity]);
    let injected = false;
    hook = async sql => {
      if (!injected && sql.includes('FROM unnest(')) {
        injected = true;
        await raw.query(`UPDATE keeper.revisions SET value='"raced"' WHERE owner=$1 AND observation_id=$2`, [owner, changed]);
      }
    };
    await assert.rejects(service.stageAllIndex({ seed }), error => error.code === 'STAGE_SEED_SOURCE_CHANGED');
    assert.equal(await snapshot(), before, 'source drift rolls back the entire owner seed transaction');
    assert.equal((await raw.query(`SELECT count(*)::int AS count FROM keeper.revision_embeddings
      WHERE owner=$1 AND observation_id=$2 AND revision=1 AND embedding_model=$3`,
    [owner, historical, config.indexIdentity])).rows[0].count, 0);
    hook = async (sql, _params, result) => { if (sql.includes('FROM unnest(')) result.rowCount = 0; };
    await assert.rejects(service.stageAllIndex({ seed }), error => error.code === 'STAGE_SEED_INSERT_CONFLICT');
    hook = async () => {};
    assert.equal((await service.stageAllIndex({ seed })).seeded.inserted, 1, 'failed batch remains safely resumable');

    const environment = { KEEPER_EMBEDDING_TARGET_ENABLED: 'true',
      KEEPER_EMBEDDING_TARGET_URL: config.baseUrl, KEEPER_EMBEDDING_TARGET_MODEL: config.model,
      KEEPER_EMBEDDING_TARGET_DIMENSIONS: '3', KEEPER_EMBEDDING_TARGET_GENERATION: 'seed-fixture',
      KEEPER_EMBEDDING_STAGE_DATABASE: 'fixture', KEEPER_EMBEDDING_STAGE_CONFIRM: 'inventory-seed',
      KEEPER_EMBEDDING_SEED_FILE: seedFile, KEEPER_EMBEDDING_SEED_SHA256: output.sha256 };
    const guardKeys = ['KEEPER_EMBEDDING_SEED_MAX_REMAINING',
      'KEEPER_NOMIC_CUTOVER_QUIESCED', 'KEEPER_NOMIC_CUTOVER_CHECKPOINT_VERIFIED',
      'KEEPER_NOMIC_CUTOVER_CHECKPOINT_RECEIPT'];
    const previous = Object.fromEntries([...Object.keys(environment), ...guardKeys].map(key => [key, process.env[key]]));
    let constructed = 0;
    class RefusedReadOnly {
      constructor(options) { constructed++; assert.equal(options.options, '-c default_transaction_read_only=on'); }
      async query(sql) { return { rows: [sql.includes('current_database') ? { name: 'fixture' } : { read_only: 'off' }] }; }
      async end() {}
    }
    class FixturePool {
      async query(sql, params) {
        if (sql.includes('current_database()')) return { rows: [{ name: 'fixture' }] };
        if (sql.includes("current_setting('default_transaction_read_only')")) return { rows: [{ read_only: 'on' }] };
        return query(sql, params);
      }
      async connect() { return pool.connect(); }
      async end() {}
    }
    const log = console.log, records = [];
    try {
      Object.assign(process.env, environment);
      delete process.env.KEEPER_EMBEDDING_SEED_MAX_REMAINING;
      console.log = value => records.push(JSON.parse(value));
      await assert.rejects(stageMain({ PoolClass: RefusedReadOnly }),
        error => error.code === 'STAGE_SEED_READ_ONLY_REQUIRED');
      assert.equal(constructed, 1);
      process.env.KEEPER_EMBEDDING_STAGE_CONFIRM = 'stage-one-batch';
      await assert.rejects(stageMain({ PoolClass: RefusedReadOnly }),
        error => error.code === 'STAGE_SEED_CONFIG_REQUIRED');
      assert.equal(constructed, 1, 'unsupported mode is rejected before connecting');
      process.env.KEEPER_EMBEDDING_STAGE_CONFIRM = 'inventory-seed';
      writes.length = 0;
      await stageMain({ PoolClass: FixturePool });
      assert.equal(records.at(-1).seed.remaining, 0);
      assert.equal(records.at(-1).seedSha256, output.sha256);
      assert.equal(records.at(-1).generation, config.indexIdentity);
      assert.equal(records.at(-1).dimensions, config.dimensions);
      assert.equal(writes.length, 0, 'successful inventory remains read-only');
      process.env.KEEPER_EMBEDDING_STAGE_CONFIRM = 'stage-all-owners';
      process.env.KEEPER_NOMIC_CUTOVER_QUIESCED = 'false';
      await assert.rejects(stageMain({ PoolClass: FixturePool }), error => error.code === 'STAGE_NOT_QUIESCED');
      process.env.KEEPER_NOMIC_CUTOVER_QUIESCED = 'true';
      process.env.KEEPER_NOMIC_CUTOVER_CHECKPOINT_VERIFIED = 'false';
      await assert.rejects(stageMain({ PoolClass: FixturePool }), error => error.code === 'STAGE_CHECKPOINT_NOT_VERIFIED');
      assert.equal(writes.length, 0, 'seed flags cannot bypass either staging admission gate');
      process.env.KEEPER_NOMIC_CUTOVER_CHECKPOINT_VERIFIED = 'true';
      process.env.KEEPER_NOMIC_CUTOVER_CHECKPOINT_RECEIPT = 'fixture';
      await stageMain({ PoolClass: FixturePool });
      assert.equal(records.at(-1).seed.inserted, 0);
      assert.equal(records.at(-1).coverage.complete, true);
      let tailReads = 0;
      hook = async (sql, _params, result) => {
        if (sql.startsWith('SELECT observation_id,revision,content_sha256\n') && tailReads++ === 0) {
          result.rows[0].content_sha256 = 'f'.repeat(64);
        }
      };
      await assert.rejects(stageMain({ PoolClass: FixturePool }), error => error.code === 'STAGE_COVERAGE_NOT_COMPLETE');
      assert(tailReads > 0, 'planted coverage mismatch reaches the actual unchanged tail gate');
    } finally {
      console.log = log;
      hook = async () => {};
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    console.log('Keeper seed controls: pinned artifact/provenance, exact current eligibility, bulk insert-only intersection,');
    console.log('partial reuse, three cold provider calls, stable coverage, rollback/race controls and read-only CLI guards passed.');
    console.log('Synthetic JSON-vector PostgreSQL controls only, not real provider or pgvector acceptance.');
  } finally {
    await db.close();
    for (const name of ['completion.json', 'parity.json', 'fixture.dump', 'seed.jsonl']) {
      await fs.rm(path.join(directory, name), { force: true });
    }
    await fs.rmdir(directory);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
