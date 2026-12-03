'use strict';

const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createKeeperExtensions, graphName } = require('../lib/keeperExtensions');
const { applyKeeperMigration, applyKeeperExtensionsMigration } = require('../migrate/keeperMigration');

async function main() {
  if (process.argv.includes('--postgres')) {
    if (process.env.KEEPER_TEST_ALLOW_DISPOSABLE !== 'yes' || !process.env.KEEPER_TEST_DATABASE_URL) {
      throw new Error('Real extension acceptance requires KEEPER_TEST_ALLOW_DISPOSABLE=yes and KEEPER_TEST_DATABASE_URL for a keeper_test_* disposable database');
    }
    const pool = new Pool({
      connectionString: process.env.KEEPER_TEST_DATABASE_URL,
      max: 4, connectionTimeoutMillis: 5000, idleTimeoutMillis: 1000,
    });
    try {
      const { runKeeperExtensionAcceptance } = require('./helpers/keeper-extension-acceptance');
      const checks = await runKeeperExtensionAcceptance(pool);
      console.log(`Keeper real extension acceptance: ${checks} checks passed; fixture embeddings, not live provider acceptance.`);
    } finally {
      await pool.end();
    }
    return;
  }
  const { PGlite } = require('@electric-sql/pglite');
  const db = new PGlite();
  await db.waitReady;
  const query = (sql, params) => params === undefined
    ? db.exec(sql).then(results => results.at(-1)) : db.query(sql, params);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  try {
    await applyKeeperMigration(pool);
    const extensions = createKeeperExtensions(pool);
    const unavailable = await extensions.capabilities();
    assert.equal(unavailable.ontology.available, true);
    assert.equal(unavailable.graph.available, false);
    assert.equal(unavailable.semantic.available, false);
    await assert.rejects(applyKeeperExtensionsMigration(pool), /operator-installed/);
    const id = '00000000-0000-4000-8000-000000000001';
    await assert.rejects(extensions.traverse('fixture', { entity_id: id }), /graph unavailable/);
    await assert.rejects(extensions.syncGraph('fixture'), /graph unavailable/);
    await assert.rejects(extensions.index('fixture', { observation_ids: [id] }), /semantic unavailable/);
    await assert.rejects(extensions.search('fixture', { query: 'fixture' }), /semantic unavailable/);
    assert.notEqual(graphName('fixture'), graphName('another-fixture'));
    assert.match(graphName('quote\'; DROP GRAPH --'), /^k_[a-f0-9]{60}$/);
    assert.equal((await db.query('SELECT count(*)::int AS total FROM keeper.entities')).rows[0].total, 0);
    console.log('Keeper extension-negative controls: missing AGE/pgvector explicitly fail; no graph/semantic acceptance claimed by PGlite.');
    console.log('Run npm run test:keeper:postgres with explicit disposable DB configuration for real extension acceptance.');
  } finally {
    await db.close();
  }
}

main().catch(error => {
  console.error(`Keeper extension acceptance failed: ${error.message}`);
  process.exitCode = 1;
});
