'use strict';

const assert = require('node:assert/strict');
const { fingerprint } = require('../lib/keeperKnowledge');
const { revisionContent } = require('../lib/keeperExtensions');
const { summarizeFingerprintRows } = require('../scripts/keeper-vector-fingerprint-audit');
const fs = require('node:fs');
const path = require('node:path');

const historical = {
  id: '00000000-0000-4000-8000-000000000001',
  revision: 1,
  entity_id: '00000000-0000-4000-8000-000000000002',
  predicate: 'fixture_fact',
  kind: 'fact',
  target_id: null,
  value: { fact: 'test only' },
  source_system: 'fixture',
  source_key: 'fixture-row',
  observed_at: '2026-01-01T00:00:00.000Z',
  valid_from: '2026-01-01T00:00:00.000Z',
  valid_until: null,
};
const base = { ...historical, current_observation_revision: 2,
  stored_content_sha256: fingerprint(revisionContent(historical)) };
const result = summarizeFingerprintRows([
  base,
  { ...base, revision: 2, stored_content_sha256: 'f'.repeat(64) },
  { ...base, id: null, revision: null },
]);

assert.deepEqual(result, { total: 3, matched: 1, mismatched: 1, missingJoin: 1 },
  'audit fingerprints use the joined historical revision, never the current observation revision');
const output = JSON.stringify(result);
assert(!output.includes('fixture_fact'));
assert(!output.includes(historical.id));
const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'keeper-vector-fingerprint-audit.js'), 'utf8');
assert(script.includes('default_transaction_read_only=on'));
assert(script.includes("current_setting('default_transaction_read_only')"));
assert(script.includes('LEFT JOIN keeper.revisions'));
assert(script.includes('r.revision'));
console.log('  ok read-only historical vector fingerprint audit counts and redaction');
