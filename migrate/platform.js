'use strict';

// Schema-only lifecycle entrypoint: never import another instance's legacy JSON.
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const { platformSchema } = require('../lib/platformSchema');

async function migrate(client = new Client({
    host: process.env.PG_HOST, port: Number(process.env.PG_PORT || 5432),
    database: process.env.PG_DATABASE, user: process.env.PG_USER, password: process.env.PG_PASSWORD,
    connectionTimeoutMillis: 10000,
  })) {
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '30s'");
    await client.query("SET LOCAL statement_timeout = '120s'");
    for (const name of ['schema.sql', '002_auth_audit.sql', '003_keeper.sql', '004_keeper_ontology.sql', '006_instance_settings.sql', '007_admin_bootstrap.sql', '008_account_security.sql', '009_communication_corpus.sql', '010_email_cache_period.sql', '011_whatsapp_archive_metadata.sql', '011_keeper_graph_sync.sql', '012_keeper_content.sql', '013_keeper_memory_review.sql', '014_keeper_turn_proposals.sql', '015_frost_effects.sql', '016_frost_todo_effect_guard.sql', '017_frost_effect_approval_receipts.sql', '018_frost_remaining_effect_guards.sql', '019_frost_approval_receipts.sql', '020_frost_widget_receipts.sql', '021_microsoft_owner_identity.sql']) {
      const sql = fs.readFileSync(path.join(__dirname, name), 'utf8');
      await client.query(name === 'schema.sql' ? platformSchema(sql, { ATHENA_INSTANCE_MODE: 'clean' }) : sql);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally { await client.end(); }
}

if (require.main === module) {
  migrate().then(() => console.log('Platform schema committed')).catch(() => {
    console.error('Platform migration failed; transaction rolled back');
    process.exitCode = 1;
  });
}
module.exports = { migrate };
