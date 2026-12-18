'use strict';

const { Pool } = require('pg');
const { keeperEmbeddingTarget } = require('../lib/keeperEmbeddingTarget');
const { createKeeperExtensions } = require('../lib/keeperExtensions');

async function main() {
  const config = keeperEmbeddingTarget();
  const expectedDatabase = process.env.KEEPER_EMBEDDING_STAGE_DATABASE;
  if (!config || !expectedDatabase || process.env.KEEPER_NOMIC_INVENTORY_CONFIRM !== 'read-only-counts') {
    throw Object.assign(new Error('Explicit target, database and read-only inventory confirmation required'), {
      code: 'INVENTORY_CONFIG_REQUIRED',
    });
  }
  const pool = new Pool({ max: 2, connectionTimeoutMillis: 5000,
    options: '-c default_transaction_read_only=on' });
  try {
    const database = await pool.query('SELECT current_database() AS name');
    if (database.rows[0]?.name !== expectedDatabase) {
      throw Object.assign(new Error('Database identity mismatch'), { code: 'INVENTORY_DATABASE_MISMATCH' });
    }
    const service = createKeeperExtensions(pool, { embeddingConfig: config });
    const counts = await service.inventoryCountsAllIndex();
    console.log(JSON.stringify(counts));
  } finally {
    await pool.end();
  }
}

if (require.main === module) main().catch(error => {
  const code = typeof error.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code)
    ? error.code : 'INVENTORY_FAILED';
  console.error(`Keeper Nomic inventory failed: ${code}`);
  process.exitCode = 1;
});

module.exports = { main };
