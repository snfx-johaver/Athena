'use strict';

const { Pool } = require('pg');
const { fingerprint } = require('../lib/keeperKnowledge');
const { revisionContent } = require('../lib/keeperExtensions');

function summarizeFingerprintRows(rows) {
  const result = { total: rows.length, matched: 0, mismatched: 0, missingJoin: 0 };
  for (const row of rows) {
    if (row.id == null || row.revision == null) {
      result.missingJoin++;
      continue;
    }
    const source = fingerprint(revisionContent(row));
    if (source === row.stored_content_sha256) result.matched++;
    else result.mismatched++;
  }
  return result;
}

async function main() {
  const expectedDatabase = process.env.KEEPER_VECTOR_AUDIT_DATABASE;
  if (!expectedDatabase || process.env.KEEPER_VECTOR_AUDIT_CONFIRM !== 'read-only-counts') {
    throw Object.assign(new Error('Explicit database and read-only audit confirmation required'), {
      code: 'VECTOR_AUDIT_CONFIG_REQUIRED',
    });
  }
  const pool = new Pool({ max: 2, connectionTimeoutMillis: 5000,
    options: '-c default_transaction_read_only=on' });
  try {
    const database = await pool.query(`SELECT current_database() AS name,
      current_setting('default_transaction_read_only') AS read_only`);
    if (database.rows[0]?.name !== expectedDatabase) {
      throw Object.assign(new Error('Database identity mismatch'), { code: 'VECTOR_AUDIT_DATABASE_MISMATCH' });
    }
    if (database.rows[0]?.read_only !== 'on') {
      throw Object.assign(new Error('Read-only transaction mode unavailable'), { code: 'VECTOR_AUDIT_NOT_READ_ONLY' });
    }
    const { rows } = await pool.query(
      `SELECT o.id,r.revision,r.value,o.entity_id,o.predicate,o.kind,o.target_id,
         r.source_system,r.source_key,r.observed_at,r.valid_from,r.valid_until,
         e.content_sha256 AS stored_content_sha256
       FROM keeper.revision_embeddings e
       LEFT JOIN keeper.observations o
         ON o.owner=e.owner AND o.id=e.observation_id
       LEFT JOIN keeper.revisions r
         ON r.owner=e.owner AND r.observation_id=e.observation_id AND r.revision=e.revision
       ORDER BY e.owner,e.observation_id,e.revision,e.embedding_model,e.embedding_dimensions`);
    console.log(JSON.stringify(summarizeFingerprintRows(rows)));
  } finally {
    await pool.end();
  }
}

if (require.main === module) main().catch(error => {
  const code = typeof error.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code)
    ? error.code : 'VECTOR_AUDIT_FAILED';
  console.error(`Keeper vector fingerprint audit failed: ${code}`);
  process.exitCode = 1;
});

module.exports = { main, summarizeFingerprintRows };
