'use strict';

const assert = require('node:assert/strict');
const { Pool } = require('pg');

function databaseConnectionString() {
  const connectionString = process.env.KEEPER_TEST_DATABASE_URL;
  if (!process.env.KEEPER_TEST_DATABASE_HOST) return connectionString;
  const url = new URL(connectionString);
  url.hostname = process.env.KEEPER_TEST_DATABASE_HOST;
  return url.toString();
}

async function main() {
  const prepare = process.argv.includes('--prepare');
  if (process.env.KEEPER_TEST_ALLOW_DISPOSABLE !== 'yes'
      || !process.env.KEEPER_TEST_DATABASE_URL) {
    throw new Error('Image compatibility requires explicit disposable keeper_test_* database settings');
  }
  const pool = new Pool({
    connectionString: databaseConnectionString(),
    max: 2,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 1000,
  });
  try {
    const { rows: [server] } = await pool.query(
      `SELECT current_database() AS database,current_setting('server_version') AS version,
              current_setting('server_version_num')::int AS version_num`,
    );
    assert.match(server.database, /^keeper_test_[a-z0-9_]+$/i,
      'Refusing image compatibility checks outside a disposable keeper_test_* database');
    assert(server.version_num >= 170000 && server.version_num < 180000,
      'The image compatibility fixture must run PostgreSQL 17');
    assert.match(server.version, /^17\.8(?:\D|$)/,
      'The database must preserve the installed PostgreSQL 17.8 base version');

    const { rows: availableRows } = await pool.query(
      `SELECT name,default_version,installed_version
       FROM pg_available_extensions WHERE name IN ('age','vector','vchord')`,
    );
    const available = new Map(availableRows.map(row => [row.name, row]));
    assert.equal(available.get('vector')?.default_version, '0.8.1');
    assert.equal(available.get('vchord')?.default_version, '0.5.3');

    if (prepare) {
      assert.equal(available.has('age'), false,
        'The pinned base control must establish that AGE is supplied only by the derived image');
      await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
      await pool.query('CREATE EXTENSION IF NOT EXISTS vchord');
      const { rows: installedRows } = await pool.query(
        `SELECT extname,extversion FROM pg_extension WHERE extname IN ('vector','vchord')`,
      );
      const installed = new Map(installedRows.map(row => [row.extname, row.extversion]));
      assert.equal(installed.get('vector'), '0.8.1');
      assert.equal(installed.get('vchord'), '0.5.3');
      await pool.query('DROP TABLE IF EXISTS public.keeper_image_compatibility');
      await pool.query(
        `CREATE TABLE public.keeper_image_compatibility (
           key TEXT PRIMARY KEY,
           value TEXT NOT NULL,
           embedding public.vector(3) NOT NULL
         )`,
      );
      await pool.query(
        `INSERT INTO public.keeper_image_compatibility(key,value,embedding) VALUES
           ('north','persisted-before-image-change','[1,0,0]'),
           ('south','other-fixture-row','[0,1,0]')`,
      );
      await pool.query(
        `CREATE INDEX keeper_image_compatibility_embedding_idx
         ON public.keeper_image_compatibility USING vchordrq (embedding vector_l2_ops)`,
      );
      const { rows: [nearest] } = await pool.query(
        `SELECT key,value FROM public.keeper_image_compatibility
         ORDER BY embedding OPERATOR(public.<->) '[1,0,0]'::public.vector LIMIT 1`,
      );
      assert.deepEqual(nearest, { key: 'north', value: 'persisted-before-image-change' });
      console.log('Keeper image compatibility: pinned base holds PostgreSQL 17.8, vector 0.8.1, and vchord 0.5.3; synthetic data/index prepared.');
      return;
    }

    assert.equal(available.get('age')?.default_version, '1.7.0',
      'The derived image must add Apache AGE 1.7.0');
    const { rows: installedRows } = await pool.query(
      `SELECT extname,extversion FROM pg_extension WHERE extname IN ('age','vector','vchord')`,
    );
    const installed = new Map(installedRows.map(row => [row.extname, row.extversion]));
    assert.equal(installed.get('vector'), '0.8.1');
    assert.equal(installed.get('vchord'), '0.5.3');
    await pool.query('CREATE EXTENSION IF NOT EXISTS age');
    const { rows: [age] } = await pool.query(
      `SELECT extversion FROM pg_extension WHERE extname='age'`,
    );
    assert.equal(age?.extversion, '1.7.0');

    const { rows: [nearest] } = await pool.query(
      `SELECT key,value FROM public.keeper_image_compatibility
       ORDER BY embedding OPERATOR(public.<->) '[1,0,0]'::public.vector LIMIT 1`,
    );
    assert.deepEqual(nearest, { key: 'north', value: 'persisted-before-image-change' },
      'The same synthetic database contents must remain readable after the derived-image restart');
    const client = await pool.connect();
    let plan;
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_seqscan=off');
      plan = await client.query(
        `EXPLAIN (COSTS OFF) SELECT key FROM public.keeper_image_compatibility
         ORDER BY embedding OPERATOR(public.<->) '[1,0,0]'::public.vector LIMIT 1`,
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    assert.match(plan.rows.map(row => row['QUERY PLAN']).join('\n'),
      /keeper_image_compatibility_embedding_idx/,
      'The retained VectorChord index must remain usable after the image transition');
    console.log('Keeper image compatibility: derived image retained the PostgreSQL 17.8 database, vector 0.8.1, vchord 0.5.3 indexed data, and added AGE 1.7.0.');
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(`Keeper image compatibility failed: ${error.message}`);
  process.exitCode = 1;
});
