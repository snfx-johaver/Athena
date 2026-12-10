'use strict';

const assert = require('node:assert/strict');
const { unifiInventoryBatches } = require('../lib/keeperInventorySources');

const now = Date.parse('2026-10-23T20:00:00Z');
const observedAt = new Date(now).toISOString();
function receipt(items, extra = {}) {
  return { ok: true, toolName: 'unifi_network__read', output: {
    structuredContent: { source: 'unifi-direct', domain: 'network', operation: 'devices', site: 'default', observedAt,
      data: { count: items.length, truncated: false, items, ...extra } },
  } };
}
const device = { _id: 'fixture', name: 'Synthetic device', model: 'fixture-model',
  mac: '00:00:00:00:00:01', type: 'fixture', version: '1', state: 1, uptime: 999, adopted: true,
  network_id: 'net-main' };
const input = receipt([device]);
const result = unifiInventoryBatches(input, now);
assert.equal(result.record_count, 2);
assert.equal(result.complete, true);
assert.equal(result.missing_records_deleted, false);
assert.deepEqual(result.batches[0].records, [{
  key: 'device:fixture', kind: 'device', name: device.name,
  facts: { model: device.model, mac: device.mac, type: device.type, version: device.version, source_type: 'device' },
  located_in: 'site:default',
}, {
  key: 'site:default', kind: 'place', name: 'UniFi site default', facts: { source_type: 'place' },
}]);
assert.equal(result.batches[0].observed_at, observedAt);
assert.doesNotMatch(JSON.stringify(result.batches), /uptime|adopted|"state"/);
assert.deepEqual(unifiInventoryBatches(input, now), result, 'An exact source replay gives identical idempotency keys');
const reordered = receipt([{ ...device, _id: 'b' }, { ...device, _id: 'a' }]);
assert.deepEqual(unifiInventoryBatches(reordered, now),
  unifiInventoryBatches(receipt([...reordered.output.structuredContent.data.items].reverse()), now));
const changed = receipt([{ ...device, version: '2' }]);
assert.notEqual(unifiInventoryBatches(changed, now).batches[0].idempotency_key, result.batches[0].idempotency_key);
const refreshed = structuredClone(input);
refreshed.output.structuredContent.observedAt = new Date(now + 1).toISOString();
assert.notEqual(unifiInventoryBatches(refreshed, now).batches[0].idempotency_key, result.batches[0].idempotency_key);
const many = {
  output: {
    structuredContent: {
      ...input.output.structuredContent,
      data: { count: 81, truncated: false, items: Array.from({ length: 81 }, (_, index) => ({ ...device, _id: `fixture-${index}` })) },
    },
  },
  ok: true,
  toolName: 'unifi_network__read',
};
assert.deepEqual(unifiInventoryBatches(many, now).batches.map(b => b.records.length), [40, 40, 2]);
const unicode = receipt(Array.from({ length: 40 }, (_, index) => ({
  ...device, _id: `unicode-${index}`, name: '\u{1f680}'.repeat(100), model: '\u{1f680}'.repeat(100),
})));
const byteBatches = unifiInventoryBatches(unicode, now).batches;
assert.ok(byteBatches.length > 1, 'UTF-8 byte ceiling, not JS UTF-16 length, splits the input');
assert.equal(byteBatches.flatMap(b => b.records).length, 41);
assert.ok(byteBatches.every(b => Buffer.byteLength(JSON.stringify(b), 'utf8') < 16384 && b.records.length <= 40));
for (const invalid of [
  { ...input, ok: false }, { ...input, toolName: 'another' }, { ...input, output: undefined },
  { ...input, output: { ...input.output, isError: true } },
  receipt([device], { truncated: true }), receipt([device], { truncated: undefined }),
  receipt([device], { count: 2 }), receipt([device], { count: '1' }),
  receipt([device, device]), receipt([{ ...device, _id: '' }]),
  receipt([{ ...device, name: undefined }]), receipt([{ ...device, model: {} }]),
  receipt([{ ...device, model: 'a'.repeat(17000) }]),
  receipt([{ ...device, name: 'a'.repeat(300), model: 'a'.repeat(16000) }]),
]) {
  assert.throws(() => unifiInventoryBatches(invalid, now));
}
for (const [key, value] of [
  ['source', 'another'], ['domain', 'protect'], ['operation', 'clients'], ['observedAt', undefined],
  ['observedAt', new Date(now - 3600001).toISOString()], ['observedAt', new Date(now + 60001).toISOString()],
]) {
  const invalid = structuredClone(input);
  invalid.output.structuredContent[key] = value;
  assert.throws(() => unifiInventoryBatches(invalid, now));
}
assert.deepEqual(unifiInventoryBatches(receipt([]), now).batches, [],
  'An empty complete inventory does not become deletion');
console.log('Keeper source payloads: native receipt/provenance, complete counts, stable batches, UTF-8 bounds and freshness controls passed');
