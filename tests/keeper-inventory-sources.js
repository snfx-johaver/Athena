'use strict';

const assert = require('node:assert/strict');
const { unifiInventoryBatches, unifiTopologyBatches } = require('../lib/keeperInventorySources');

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
  facts: { model: device.model, mac: device.mac, type: device.type, version: device.version,
    network_id: device.network_id, source_type: 'device' },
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
assert.ok(unifiInventoryBatches(many, now).batches[0].records.some(record => record.key === 'site:default'),
  'The site identity is created before devices in later batches reference it');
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
  receipt([{ ...device, network_id: true }]), receipt([{ ...device, vlan: 4095 }]),
  receipt([{ ...device, uplink_mac: 'not-a-mac' }]),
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
const topologyReceipt = (operation, items) => ({ ok: true, toolName: 'unifi_network__read',
  output: { structuredContent: { source: 'unifi-direct', domain: 'network', operation, site: 'default',
    observedAt, data: { count: items.length, truncated: false, items } } } });
const topology = {
  devices: topologyReceipt('devices', [
    { _id: 'ap', name: 'AP', mac: '00:00:00:00:00:01', uplink_mac: '00:00:00:00:00:02', network_id: 'lan' },
    { _id: 'switch', name: 'Switch', mac: '00:00:00:00:00:02' },
  ]),
  clients: topologyReceipt('clients', [{ _id: 'client', name: 'Client', ap_mac: '00:00:00:00:00:01', vlan: 12 }]),
  networks: topologyReceipt('networks', [{ _id: 'lan', name: 'LAN', vlan_enabled: true, vlan: 12 }]),
};
const topologyResult = unifiTopologyBatches(topology, now);
const reorderedTopology = structuredClone(topology);
reorderedTopology.devices.output.structuredContent.data.items.reverse();
assert.deepEqual(unifiTopologyBatches(reorderedTopology, now), topologyResult,
  'Source ordering must not change topology batches or idempotency keys');
const topologyLinks = topologyResult.batches.flatMap(batch => batch.records).filter(row => row.related_to);
assert.deepEqual(topologyLinks.find(row => row.key === 'client:client').related_to, ['device:ap', 'network:lan']);
assert.deepEqual(topologyLinks.find(row => row.key === 'device:ap').related_to, ['device:switch', 'network:lan']);
const missingTarget = structuredClone(topology);
missingTarget.clients.output.structuredContent.data.items[0].ap_mac = '00:00:00:00:00:ff';
assert.ok(!unifiTopologyBatches(missingTarget, now).batches.flatMap(batch => batch.records)
  .some(row => row.key === 'client:client' && row.related_to),
'An unresolved source attachment must not retract previous topology');
const otherSite = structuredClone(topology);
otherSite.clients.output.structuredContent.site = 'other';
assert.throws(() => unifiTopologyBatches(otherSite, now), /site scopes/);
console.log('Keeper source payloads: native receipt/provenance, complete counts, stable batches, UTF-8 bounds and freshness controls passed');
