'use strict';

const { Pool } = require('pg');
const { keeperEmbeddingTarget } = require('../lib/keeperEmbeddingTarget');
const { createKeeperExtensions } = require('../lib/keeperExtensions');
const { PRIVATE_KEEPER_OWNER } = require('../lib/keeperScope');
const { readSeedProvenance, readEmbeddingSeed, writeEmbeddingSeed } = require('../lib/keeperEmbeddingSeed');

async function main({ PoolClass = Pool } = {}) {
  const config = keeperEmbeddingTarget();
  const expectedDatabase = process.env.KEEPER_EMBEDDING_STAGE_DATABASE;
  const confirm = process.env.KEEPER_EMBEDDING_STAGE_CONFIRM;
  if (!config || !expectedDatabase
      || !['stage-one-batch', 'stage-all-owners', 'export-isolated-seed', 'inventory-seed'].includes(confirm)) {
    throw Object.assign(new Error('Explicit target, database and stage confirmation required'), { code: 'STAGE_CONFIG_REQUIRED' });
  }
  const seedFile = process.env.KEEPER_EMBEDDING_SEED_FILE;
  const seedSha256 = process.env.KEEPER_EMBEDDING_SEED_SHA256;
  const rawMaxRemaining = process.env.KEEPER_EMBEDDING_SEED_MAX_REMAINING;
  const readOnly = ['export-isolated-seed', 'inventory-seed'].includes(confirm);
  if (((seedFile || seedSha256) && confirm === 'stage-one-batch')
      || (confirm === 'stage-all-owners' && Boolean(seedFile) !== Boolean(seedSha256))
      || (confirm === 'export-isolated-seed' && (!seedFile || seedSha256))
      || (confirm === 'inventory-seed' && (!seedFile || !seedSha256))
      || (rawMaxRemaining !== undefined && (confirm !== 'stage-all-owners' || !seedFile
        || !/^(?:0|[1-9]\d*)$/.test(rawMaxRemaining) || Number(rawMaxRemaining) > 50000))) {
    throw Object.assign(new Error('Explicit seed file, digest and matching command required'), {
      code: 'STAGE_SEED_CONFIG_REQUIRED',
    });
  }
  const seed = confirm !== 'export-isolated-seed' && (seedFile || seedSha256)
    ? await readEmbeddingSeed(seedFile, seedSha256, config) : undefined;
  const pool = new PoolClass({ max: 2, connectionTimeoutMillis: 5000,
    ...(readOnly ? { options: '-c default_transaction_read_only=on' } : {}) });
  try {
    const database = await pool.query('SELECT current_database() AS name');
    if (database.rows[0]?.name !== expectedDatabase) {
      throw Object.assign(new Error('Database identity mismatch'), { code: 'STAGE_DATABASE_MISMATCH' });
    }
    const service = createKeeperExtensions(pool, { embeddingConfig: config });
    if (readOnly) {
      const mode = await pool.query("SELECT current_setting('default_transaction_read_only') AS read_only");
      if (mode.rows[0]?.read_only !== 'on') {
        throw Object.assign(new Error('Seed export/inventory requires read-only PostgreSQL'), {
          code: 'STAGE_SEED_READ_ONLY_REQUIRED',
        });
      }
      if (confirm === 'export-isolated-seed') {
        const header = await readSeedProvenance({
          dumpFile: process.env.KEEPER_EMBEDDING_SEED_DUMP_FILE,
          completionFile: process.env.KEEPER_EMBEDDING_SEED_COMPLETION_FILE,
          parityFile: process.env.KEEPER_EMBEDDING_SEED_PARITY_FILE,
        }, config);
        const exported = await service.exportIndexSeed(header);
        console.log(JSON.stringify({ seed: await writeEmbeddingSeed(seedFile, exported, config) }));
      } else {
        console.log(JSON.stringify({ seedSha256, generation: config.indexIdentity,
          dimensions: config.dimensions, seed: await service.seedAllIndex(seed) }));
      }
    } else if (confirm === 'stage-all-owners') {
      if (process.env.KEEPER_NOMIC_CUTOVER_QUIESCED !== 'true') {
        throw Object.assign(new Error('Quiescence confirmation required for all-owner staging'), {
          code: 'STAGE_NOT_QUIESCED',
        });
      }
      if (process.env.KEEPER_NOMIC_CUTOVER_CHECKPOINT_VERIFIED !== 'true'
          || !/^[a-zA-Z0-9._:-]{1,200}$/.test(process.env.KEEPER_NOMIC_CUTOVER_CHECKPOINT_RECEIPT || '')) {
        throw Object.assign(new Error('Verified checkpoint receipt required for all-owner staging'), {
          code: 'STAGE_CHECKPOINT_NOT_VERIFIED',
        });
      }
      const result = await service.stageAllIndex({ limit: 50,
        ...(seed ? { seed, maxSeedRemaining: Number(rawMaxRemaining || 0) } : {}) });
      const firstCoverage = await service.coverageAllIndex();
      const secondCoverage = await service.coverageAllIndex();
      if (firstCoverage.receipt !== secondCoverage.receipt
          || !firstCoverage.complete || !secondCoverage.complete) {
        throw Object.assign(new Error('Keeper staged source/target coverage did not remain complete and stable'), {
          code: 'STAGE_COVERAGE_NOT_COMPLETE',
          first: firstCoverage,
          second: secondCoverage,
        });
      }
      console.log(JSON.stringify({
        indexed: result.indexed, ownerCount: result.ownerCount, batches: result.batches,
        generation: result.generation, dimensions: result.dimensions,
        coverage: secondCoverage,
        ...(result.seeded ? { seed: result.seeded } : {}),
      }));
    } else {
      const owner = process.env.KEEPER_EMBEDDING_STAGE_OWNER || PRIVATE_KEEPER_OWNER;
      const result = await service.stageIndex(owner, { limit: 10 });
      console.log(JSON.stringify({ indexed: result.indexed.length, deferred: result.deferred,
        generation: config.indexIdentity, dimensions: config.dimensions }));
    }
  } finally {
    await pool.end();
  }
}

if (require.main === module) main().catch(error => {
  const code = typeof error.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code) ? error.code
    : error.message === 'keeper_embedding_target_configuration_invalid' || error.message === 'llama_endpoint_invalid'
      ? 'STAGE_TARGET_INVALID' : 'STAGE_FAILED';
  const committed = Number.isSafeInteger(error.indexedCount) ? `; committed before failure: ${error.indexedCount}` : '';
  console.error(`Keeper staged indexing failed: ${code}${committed}`);
  process.exitCode = 1;
});

module.exports = { main };
