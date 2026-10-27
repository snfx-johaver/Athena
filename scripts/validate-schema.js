'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');

async function main() {
  const db = new PGlite({ extensions: { uuid_ossp } });
  try {
    await db.waitReady;
    // A real PostgreSQL engine must reject malformed DDL and unresolved types.
    await assert.rejects(db.exec('CREATE TABLE broken (id );'));
    await assert.rejects(db.exec('CREATE TABLE broken (id nonexistent_ci_type);'));
    const migrations = ['schema.sql', '002_auth_audit.sql', '006_instance_settings.sql', '007_admin_bootstrap.sql'];
    for (let pass = 0; pass < 2; pass++) {
      for (const migration of migrations) {
        await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', migration), 'utf8'));
      }
    }
    for (const table of ['social_users', 'blog_posts', 'user_sessions', 'admin_users', 'audit_log', 'instance_settings']) {
      const { rows } = await db.query('SELECT to_regclass($1)::text AS name', [table]);
      assert.equal(rows[0].name, table, `Migration did not create ${table}`);
    }
    const { rows } = await db.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'blog_posts'");
    for (const column of ['linkedin_url', 'author_id', 'metadata']) {
      assert(rows.some(row => row.column_name === column), `Missing blog_posts.${column}`);
    }
    await db.query("INSERT INTO instance_settings(scope, setting_key, value) VALUES ('system', 'schema-control', $1)", [{ retained: true }]);
    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '006_instance_settings.sql'), 'utf8'));
    const retained = await db.query("SELECT value FROM instance_settings WHERE scope='system' AND setting_key='schema-control'");
    assert.deepEqual(retained.rows[0].value, { retained: true });
    await assert.rejects(db.query("INSERT INTO instance_settings(scope, setting_key, value) VALUES ('invalid scope', 'control', '{}')"));
    const credentials = await db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'admin_users'");
    for (const column of ['must_change_credentials', 'credential_version']) assert(credentials.rows.some(row => row.column_name === column));
    console.log('Schema: four migrations applied twice in disposable PostgreSQL (PGlite); settings preservation and DDL/type rejection controls passed');
  } finally {
    await db.close();
  }
}
main().catch(error => {
  console.error(`Schema validation failed: ${error.message}`);
  process.exitCode = 1;
});
