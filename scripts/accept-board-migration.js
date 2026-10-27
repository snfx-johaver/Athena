'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');

const deletedSeeds = [
  'nexus-private-mandate', 'envoy-linkedin-prompt-drafts', 'atlas-linkedin-prompt-drafts',
  'aureus-mandate', 'pulse-mandate', 'envoy-work-mandate', 'envoy-private-mandate',
];
// Freeze the pre-framework projection: additive columns must not affect hashes.
const projections = {
  frost_boards: {
    key: 'slug',
    columns: `id, slug, agent_key, title, summary, body_md, body_html, visibility,
      source_path, checksum, published_at, updated_at, metadata, category, pinned, sort_order, synopsis`,
  },
  frost_agents: {
    key: 'key',
    columns: `key, role_key, name, tagline, accent_color, image_url, sort_order, visible, runtimes, tools`,
  },
  frost_board_actions: {
    key: 'id',
    columns: `id, board_slug, board_checksum, item_id, item_label, runtime, agent_key,
      action_type, capability, action_payload, authorization_mode, requested_by, idempotency_key,
      status, requested_at, not_before, expires_at, claimed_by, claimed_at, lease_expires_at,
      claim_count, completed_at, receipt, error, updated_at`,
  },
};

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.keys(value).sort().map(key => [key, canonical(value[key])]),
  );
  return value;
}

async function snapshot(client, expectedBoards) {
  assert.ok(Number.isSafeInteger(expectedBoards) && expectedBoards > 0, 'Expected Board count must be a positive integer');
  await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await client.query("SET LOCAL TIME ZONE 'UTC'");
    await client.query("SET LOCAL DateStyle = 'ISO, YMD'");
    const tables = {};
    for (const [table, { key, columns }] of Object.entries(projections)) {
      const { rows } = await client.query(
        `SELECT to_jsonb(projected) AS row FROM (SELECT ${columns} FROM ${table}) projected ORDER BY "${key}"`,
      );
      tables[table] = rows.map(({ row }) => ({
        key: row[key],
        sha256: createHash('sha256').update(JSON.stringify(canonical(row))).digest('hex'),
      }));
    }
    const result = { format: 'athena-boards-legacy-projection-v1', expectedBoards, tables };
    validate(result);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

function validate(value) {
  assert.equal(value?.format, 'athena-boards-legacy-projection-v1', 'Unsupported snapshot format');
  assert.ok(Number.isSafeInteger(value.expectedBoards) && value.expectedBoards > 0, 'Invalid expected Board count');
  assert.deepEqual(Object.keys(value.tables).sort(), Object.keys(projections).sort(), 'Snapshot table set differs');
  for (const table of Object.keys(projections)) {
    const rows = value.tables[table];
    assert.ok(Array.isArray(rows), 'Missing snapshot rows: ' + table);
    const keys = new Set();
    for (const row of rows) {
      assert.ok(typeof row.key === 'string' && row.key.length > 0 && !keys.has(row.key), 'Invalid/duplicate identity: ' + table);
      assert.match(row.sha256, /^[a-f0-9]{64}$/, 'Invalid fingerprint: ' + table);
      keys.add(row.key);
    }
  }
  assert.equal(value.tables.frost_boards.length, value.expectedBoards, 'Unexpected Board count');
  assert.ok(value.tables.frost_agents.length > 0, 'Legacy role configuration must not be empty');
  const boards = new Set(value.tables.frost_boards.map(row => row.key));
  for (const seed of deletedSeeds) assert.ok(!boards.has(seed), 'Deleted seed is present: ' + seed);
}

function compare(before, after) {
  validate(before);
  validate(after);
  assert.equal(after.expectedBoards, before.expectedBoards, 'Expected Board count changed');
  for (const table of Object.keys(projections)) {
    const left = new Map(before.tables[table].map(row => [row.key, row.sha256]));
    const right = new Map(after.tables[table].map(row => [row.key, row.sha256]));
    assert.equal(right.size, left.size, 'Row count changed: ' + table);
    for (const [key, hash] of left) {
      assert.ok(right.has(key), 'Missing identity: ' + table + '/' + key);
      assert.equal(right.get(key), hash, 'Legacy column fingerprint changed: ' + table + '/' + key);
    }
  }
}

async function main(args) {
  const [mode, first, second] = args;
  if (args.length !== 3 || !first || !second || !['snapshot', 'compare'].includes(mode)) {
    throw new Error('Usage: node scripts/accept-board-migration.js snapshot FILE EXPECTED_BOARD_COUNT | compare BEFORE AFTER');
  }
  if (mode === 'compare') {
    compare(JSON.parse(fs.readFileSync(first, 'utf8')), JSON.parse(fs.readFileSync(second, 'utf8')));
    console.log('PASS: exact legacy Board identities/content, role configuration and action rows preserved; seven deleted seeds absent.');
    return;
  }
  const expected = Number(second);
  assert.ok(/^[1-9][0-9]*$/.test(second) && Number.isSafeInteger(expected), 'Invalid expected Board count');
  if (!process.env.PGHOST || !process.env.PGDATABASE) throw new Error('Explicit PGHOST and PGDATABASE required; target only a disposable restored clone');
  if (fs.existsSync(first)) throw new Error('Refusing to overwrite existing snapshot: ' + first);
  const { Client } = require('pg');
  const client = new Client({ application_name: 'athena-boards-readonly-acceptance' });
  try {
    await client.connect();
    const result = await snapshot(client, expected);
    fs.writeFileSync(first, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(`Captured ${expected} Boards, ${result.tables.frost_agents.length} roles, ${result.tables.frost_board_actions.length} actions; database read-only.`);
  } finally {
    await client.end();
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
module.exports = { snapshot, compare };
