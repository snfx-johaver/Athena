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
    for (const name of ['model', 'mac', 'version', 'type', 'network_id', 'site_id', 'vlan', 'uplink_mac']) {
      if (item[name] !== undefined && item[name] !== null) facts[name] = item[name];
    }
    const record = { key, kind: 'device', name: item.name, facts, ...(siteKey ? { located_in: siteKey } : {}) };
    return normalizeInventory({ source: 'unifi-network', observed_at: observedAt, records: [record] }, now).records[0];
  }).sort((a, b) => a.key.localeCompare(b.key));
  if (records.length && siteKey) {
    records.unshift(normalizeInventory({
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
    const input = { source: 'unifi-network', observed_at: observedAt,
      records: [...items].sort((a, b) => a.key.localeCompare(b.key)) };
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

function unifiTopologyBatches(receipts, now = Date.now()) {
  const operations = ['devices', 'clients', 'networks'];
  const sources = operations.map(operation => {
    const receipt = receipts?.[operation];
    const source = receipt?.output?.structuredContent;
    const data = source?.data;
    if (receipt?.ok !== true || receipt.toolName !== 'unifi_network__read' || receipt.output?.isError
        || source?.source !== 'unifi-direct' || source.domain !== 'network' || source.operation !== operation
        || typeof source.site !== 'string' || !source.site || !data || data.truncated !== false
        || !Array.isArray(data.items) || !Number.isInteger(data.count) || data.count !== data.items.length) {
      throw new KeeperError(`Expected a complete native UniFi ${operation} receipt with site scope`);
    }
    const observed = timestamp(source.observedAt, 'source observedAt');
    if (Date.parse(observed) > now + 60000 || Date.parse(observed) < now - 3600000) {
      throw new KeeperError('Native UniFi topology evidence is stale or future-dated');
    }
    return source;
  });
  if (new Set(sources.map(source => source.site)).size !== 1) {
    throw new KeeperError('UniFi topology receipts have different site scopes');
  }
  const siteIds = new Set(sources.flatMap(source => source.data.items.map(item => item.site_id).filter(Boolean)));
  if (siteIds.size > 1) throw new KeeperError('UniFi topology receipts contain conflicting site identities');
  const observedAt = new Date(Math.min(...sources.map(source => Date.parse(source.observedAt)))).toISOString();
  const site = sources[0].site;
  const siteKey = `site:${site}`;
  const records = new Map();
  const devicesByMac = new Map();
  const networksByVlan = new Map();
  const add = record => {
    const normalized = normalizeInventory({ source: 'unifi-network', observed_at: observedAt, records: [record] }, now).records[0];
    if (records.has(normalized.key)) throw new KeeperError('Duplicate UniFi topology source identity');
    records.set(normalized.key, normalized);
  };
  add({ key: siteKey, kind: 'place', name: `UniFi site ${site}`, facts: { source_type: 'place' } });
  for (const [index, operation] of operations.entries()) {
    for (const item of sources[index].data.items) {
      const id = text(item?._id, `UniFi ${operation} identity`, 191);
      const prefix = operation === 'devices' ? 'device' : operation === 'clients' ? 'client' : 'network';
      const facts = { source_type: prefix };
      for (const field of ['model', 'mac', 'version', 'type', 'network_id', 'site_id', 'vlan',
        'uplink_mac', 'ap_mac', 'sw_mac']) {
        if (item[field] !== undefined && item[field] !== null && item[field] !== '') facts[field] = item[field];
      }
      const key = `${prefix}:${id}`;
      add({ key, kind: operation === 'networks' ? 'place' : 'device',
        name: item.name || item.hostname || item.mac || id, facts, located_in: siteKey });
      if (operation === 'devices' && typeof item.mac === 'string') {
        const mac = item.mac.toLowerCase();
        if (devicesByMac.has(mac)) throw new KeeperError('Duplicate UniFi device MAC');
        devicesByMac.set(mac, key);
      }
      if (operation === 'networks' && item.vlan_enabled === true && Number.isInteger(item.vlan)) {
        const matches = networksByVlan.get(item.vlan) || [];
        matches.push(key);
        networksByVlan.set(item.vlan, matches);
      }
    }
  }
  const links = [];
  for (const [index, operation] of operations.entries()) {
    for (const item of sources[index].data.items) {
      const prefix = operation === 'devices' ? 'device' : operation === 'clients' ? 'client' : 'network';
      const record = records.get(`${prefix}:${item._id}`);
      const targets = new Set();
      let complete = true;
      for (const field of operation === 'devices' ? ['uplink_mac'] : operation === 'clients' ? ['ap_mac', 'sw_mac'] : []) {
        if (!item[field]) continue;
        const target = devicesByMac.get(item[field].toLowerCase());
        if (!target || target === record.key) complete = false;
        else targets.add(target);
      }
      if (operation !== 'networks') {
        if (item.network_id) {
          const target = `network:${item.network_id}`;
          if (!records.has(target)) complete = false;
          else targets.add(target);
        } else if (item.vlan !== undefined) {
          const matches = networksByVlan.get(item.vlan) || [];
          if (matches.length !== 1) complete = false;
          else targets.add(matches[0]);
        }
      }
      if (complete) links.push({ ...record, related_to: [...targets].sort() });
    }
  }
  function makeBatches(items) {
    const batches = [];
    let pending = [];
    function batch(records) {
      const input = { source: 'unifi-network', observed_at: observedAt,
        records: [...records].sort((a, b) => a.key.localeCompare(b.key)) };
      return { idempotency_key: `inventory:unifi-network:${fingerprint(input)}`, ...input };
    }
    for (const record of items) {
      const candidate = [...pending, record];
      if (candidate.length > 40 || Buffer.byteLength(JSON.stringify(batch(candidate)), 'utf8') >= 16384) {
        if (!pending.length) throw new KeeperError('One UniFi topology record exceeds the native input byte limit');
        batches.push(batch(pending));
        pending = [];
      }
      pending.push(record);
      if (Buffer.byteLength(JSON.stringify(batch(pending)), 'utf8') >= 16384) {
        throw new KeeperError('One UniFi topology record exceeds the native input byte limit');
      }
    }
    if (pending.length) batches.push(batch(pending));
    return batches;
  }
  const entities = [...records.values()].sort((a, b) =>
    a.key === siteKey ? -1 : b.key === siteKey ? 1 : a.key.localeCompare(b.key));
  links.sort((a, b) => a.key.localeCompare(b.key));
  return { source: 'unifi-network', tool_name: 'unifi_network__read', observed_at: observedAt,
    record_count: records.size, complete: true, missing_records_deleted: false,
    batches: [...makeBatches(entities), ...makeBatches(links)] };
}

module.exports = { unifiInventoryBatches, unifiTopologyBatches };
