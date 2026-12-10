'use strict';

const { KeeperError, fingerprint, text, timestamp } = require('./keeperKnowledge');
const { normalizeInventory } = require('./keeperInventory');

function unifiInventoryBatches(receipt, now = Date.now()) {
  const result = receipt?.output;
  const source = result?.structuredContent;
  if (receipt?.ok !== true || receipt.toolName !== 'unifi_network__read' || !result || result.isError
      || source?.source !== 'unifi-direct' || source.domain !== 'network' || source.operation !== 'devices') {
    throw new KeeperError('Expected a successful native UniFi network device receipt');
  }
  const data = source.data;
  if (!data || data.truncated !== false || !Array.isArray(data.items)
      || !Number.isInteger(data.count) || data.count !== data.items.length) {
    throw new KeeperError('UniFi inventory must have an explicit complete count and no truncation');
  }
  const observedAt = timestamp(source.observedAt, 'source observedAt');
  if (Date.parse(observedAt) > now + 60000 || Date.parse(observedAt) < now - 3600000) {
    throw new KeeperError('Native UniFi inventory evidence is stale or future-dated; refresh the source');
  }
  const site = source.site;
  if (site !== undefined && typeof site !== 'string') {
    throw new KeeperError('Native UniFi inventory site scope must be a string when present');
  }
  const siteKey = typeof site === 'string' && site ? `site:${site}` : null;
  const keys = new Set();
  const records = data.items.map(item => {
    const key = `device:${text(item?._id, 'UniFi device identity', 193)}`;
    if (keys.has(key)) throw new KeeperError('Duplicate UniFi device source identity');
    keys.add(key);
    const facts = { source_type: 'device' };
    for (const name of ['model', 'mac', 'version', 'type']) {
      if (item[name] !== undefined && item[name] !== null) facts[name] = item[name];
    }
    const record = { key, kind: 'device', name: item.name, facts, ...(siteKey ? { located_in: siteKey } : {}) };
    return normalizeInventory({ source: 'unifi-network', observed_at: observedAt, records: [record] }, now).records[0];
  }).sort((a, b) => a.key.localeCompare(b.key));
  if (records.length && siteKey) {
    records.push(normalizeInventory({
      source: 'unifi-network',
      observed_at: observedAt,
      records: [{
        key: siteKey,
        kind: 'place',
        name: `UniFi site ${site}`,
        facts: { source_type: 'place' },
      }],
    }, now).records[0]);
  }
  function batch(items) {
    const input = { source: 'unifi-network', observed_at: observedAt, records: items };
    return { idempotency_key: `inventory:unifi-network:${fingerprint(input)}`, ...input };
  }
  const batches = [];
  let pending = [];
  for (const record of records) {
    const candidate = [...pending, record];
    if (candidate.length > 40 || Buffer.byteLength(JSON.stringify(batch(candidate)), 'utf8') >= 16384) {
      if (!pending.length) throw new KeeperError('One UniFi inventory record exceeds the native input byte limit');
      batches.push(batch(pending));
      pending = [];
    }
    pending.push(record);
    if (Buffer.byteLength(JSON.stringify(batch(pending)), 'utf8') >= 16384) {
      throw new KeeperError('One UniFi inventory record exceeds the native input byte limit');
    }
  }
  if (pending.length) batches.push(batch(pending));
  return {
    source: 'unifi-network', tool_name: receipt.toolName, observed_at: observedAt,
    record_count: records.length, complete: true, missing_records_deleted: false,
    batches,
  };
}

module.exports = { unifiInventoryBatches };
