'use strict';

const { Pool } = require('pg');
const { keeperEmbeddingTarget } = require('../lib/keeperEmbeddingTarget');
const { createKeeperExtensions } = require('../lib/keeperExtensions');
const { PRIVATE_KEEPER_OWNER } = require('../lib/keeperScope');

async function main() {
  const config = keeperEmbeddingTarget();
  const expectedDatabase = process.env.KEEPER_EMBEDDING_STAGE_DATABASE;
  const confirm = process.env.KEEPER_EMBEDDING_STAGE_CONFIRM;
  if (!config || !expectedDatabase || !['stage-one-batch', 'stage-all-owners'].includes(confirm)) {
    throw Object.assign(new Error('Explicit target, database and stage confirmation required'), { code: 'STAGE_CONFIG_REQUIRED' });
  }
  const pool = new Pool({ max: 2, connectionTimeoutMillis: 5000 });
  try {
    const database = await pool.query('SELECT current_database() AS name');
    if (database.rows[0]?.name !== expectedDatabase) {
      throw Object.assign(new Error('Database identity mismatch'), { code: 'STAGE_DATABASE_MISMATCH' });
    }
    const service = createKeeperExtensions(pool, { embeddingConfig: config });
    if (confirm === 'stage-all-owners') {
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
      const result = await service.stageAllIndex({ limit: 50 });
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
