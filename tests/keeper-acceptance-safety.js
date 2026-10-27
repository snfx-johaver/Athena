'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PGlite } = require('@electric-sql/pglite');

async function main() {
  let checks = 0;
  for (const name of ['keeper-composed-acceptance.js', 'keeper-real-gateway-acceptance.js']) {
    const source = fs.readFileSync(path.join(__dirname, name), 'utf8');
    const guard = source.match(/^async function assertFreshKeeperFixture\(pool\) \{[^]*?^}/m);
    assert(guard, `${name}: missing fresh-database guard`);
    const check = vm.runInNewContext(`(${guard[0]})`, { assert });
    const queries = [];
    const pool = value => ({ async query(sql) {
      queries.push(sql);
      return { rows: [{ keeper_schema: value }] };
    } });
    await check(pool(null));
    checks++;
    for (const existing of ['keeper', '']) {
      await assert.rejects(check(pool(existing)), /fresh dedicated database/);
      checks++;
    }
    const failure = new Error('Fixture catalogue unavailable');
    await assert.rejects(check({ async query() { throw failure; } }), error => error === failure);
    checks++;
    assert(queries.every(sql => sql === "SELECT to_regnamespace('keeper')::text AS keeper_schema"),
      `${name}: freshness probe must be read-only and cover every existing Keeper schema`);
    checks++;
    const invocation = source.indexOf('await assertFreshKeeperFixture(pool);');
    const schemaWrite = source.indexOf('await pool.query(fs.readFileSync(');
    assert(invocation > source.indexOf('try {') && invocation < schemaWrite,
      `${name}: refuse retained schemas before schema installation or fixture writes`);
    if (name.includes('real-gateway')) {
      assert(source.indexOf('schemaReady = true;') > invocation);
      assert.match(source, /if \(schemaReady\) \{/);
    } else {
      assert(source.indexOf('owner = PRIVATE_KEEPER_OWNER') > invocation);
      assert.match(source, /if \(owner\) \{/);
    }
    checks++;
    const database = new PGlite();
    try {
      await check(database);
      checks++;
      await database.exec("CREATE SCHEMA keeper; CREATE TABLE keeper.retained(value text); INSERT INTO keeper.retained VALUES ('do not remove')");
      await assert.rejects(check(database), /fresh dedicated database/);
      const { rows } = await database.query('SELECT value FROM keeper.retained');
      assert.equal(rows.length, 1);
      assert.equal(rows[0].value, 'do not remove');
      checks++;
    } finally {
      await database.close();
    }
  }
  console.log(`Keeper acceptance safety: ${checks} checks passed; retained schemas and failed probes refuse writes/cleanup.`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
