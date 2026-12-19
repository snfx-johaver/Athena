'use strict';

const fs = require('node:fs');
const path = require('node:path');

async function applyKeeperMigration(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const file of ['003_keeper.sql', '004_keeper_ontology.sql', '011_keeper_graph_sync.sql', '012_keeper_content.sql', '013_keeper_memory_review.sql', '014_keeper_turn_proposals.sql']) {
      await client.query(fs.readFileSync(path.join(__dirname, file), 'utf8'));
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function applyKeeperExtensionsMigration(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const installed = await client.query(
      `SELECT e.extname,n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
       WHERE e.extname IN ('age','vector')`);
    if (!installed.rows.some(row => row.extname === 'age' && row.nspname === 'ag_catalog')
        || !installed.rows.some(row => row.extname === 'vector' && row.nspname === 'public')) {
      throw new Error('Keeper extension migration requires operator-installed AGE in ag_catalog and pgvector in public');
    }
    await client.query(fs.readFileSync(path.join(__dirname, '005_keeper_extensions.sql'), 'utf8'));
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { applyKeeperMigration, applyKeeperExtensionsMigration };
