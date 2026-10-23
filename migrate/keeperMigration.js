'use strict';

const fs = require('node:fs');
const path = require('node:path');

async function applyKeeperMigration(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(fs.readFileSync(path.join(__dirname, '003_keeper.sql'), 'utf8'));
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { applyKeeperMigration };
