'use strict';

const { createHash } = require('node:crypto');
const { KeeperError, text, timestamp, jsonValue, fingerprint } = require('./keeperKnowledge');

function inventoryId(parts) {
  const hex = createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function normalizeInventory(input, now = Date.now()) {
  if (!input || Object.keys(input).some(key =>
    !['idempotency_key', 'source', 'observed_at', 'records'].includes(key))) {
    throw new KeeperError('Unknown inventory input');
  }
  const source = text(input.source, 'source', 80);
  if (!['homeassistant', 'unifi-network'].includes(source)) throw new KeeperError('Unsupported inventory source');
  const observedAt = timestamp(input.observed_at, 'observed_at');
  if (Date.parse(observedAt) > now + 60000 || Date.parse(observedAt) < now - 3600000) {
    throw new KeeperError('Inventory must be observed within the last hour, not future-dated');
  }
  if (!Array.isArray(input.records) || input.records.length < 1 || input.records.length > 40) {
    throw new KeeperError('Inventory requires 1-40 records per batch; empty inventory is not deletion');
  }
  const keys = new Set();
  const records = input.records.map(record => {
    if (!record || Object.keys(record).some(key =>
      !['key', 'kind', 'name', 'facts', 'located_in', 'related_to'].includes(key))) throw new KeeperError('Unknown inventory record field');
    const key = text(record.key, 'key', 200);
    if (keys.has(key)) throw new KeeperError('Duplicate source key in inventory batch');
    keys.add(key);
    const kind = text(record.kind, 'kind', 80);
    if (!['device', 'service', 'place'].includes(kind)) throw new KeeperError('Inventory only supports device, service and place');
    const facts = jsonValue(record.facts);
    if (!facts || Array.isArray(facts) || typeof facts !== 'object'
      || Object.keys(facts).length > 20) throw new KeeperError('Inventory facts must be a bounded object');
    if (Object.keys(facts).some(key => !['model', 'manufacturer', 'type', 'mac', 'version',
      'source_type', 'floor_level', 'network_id', 'site_id', 'vlan', 'uplink_mac', 'ap_mac', 'sw_mac'].includes(key))
      || Object.values(facts).some(value => !['string', 'number', 'boolean'].includes(typeof value))) {
      throw new KeeperError('Inventory facts only accept allowed stable metadata and topology join keys');
    }
    if (['network_id', 'site_id', 'uplink_mac', 'ap_mac', 'sw_mac'].some(key =>
      facts[key] !== undefined && (typeof facts[key] !== 'string' || !facts[key] || facts[key].length > 160))
      || ['uplink_mac', 'ap_mac', 'sw_mac'].some(key => facts[key] !== undefined
        && !/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(facts[key]))
      || (facts.vlan !== undefined && (!Number.isInteger(facts.vlan) || facts.vlan < 0 || facts.vlan > 4094))) {
      throw new KeeperError('Invalid inventory topology join key');
    }
    let relatedTo;
    if (record.related_to !== undefined) {
      if (source !== 'unifi-network' || !Array.isArray(record.related_to) || record.related_to.length > 20) {
        throw new KeeperError('Only bounded UniFi topology relationships are supported');
      }
      relatedTo = record.related_to.map(target => text(target, 'related_to', 200)).sort();
      if (new Set(relatedTo).size !== relatedTo.length || relatedTo.includes(key)) {
        throw new KeeperError('Duplicate or self-referential topology relationship');
      }
    }
    return { key, kind, name: text(record.name, 'name', 300), facts,
      ...(record.located_in === undefined ? {} : { located_in: text(record.located_in, 'located_in', 200) }),
      ...(relatedTo === undefined ? {} : { related_to: relatedTo }) };
  }).sort((a, b) => a.key.localeCompare(b.key));
  return { source, observed_at: observedAt, records };
}

async function reconcileInventory(client, owner, payload) {
  const { source, observed_at: observedAt, records } = payload;
  const namespace = `inventory:${source}`;
  const entities = [];
  const observations = [];
  let changed = 0;
  async function resolve(key) {
    const result = await client.query(
      'SELECT entity_id FROM keeper.identities WHERE owner=$1 AND namespace=$2 AND source_key=$3',
      [owner, namespace, key]);
    return result.rows[0]?.entity_id;
  }
  for (const record of records) {
    let id = await resolve(record.key);
    if (!id) {
      id = inventoryId([owner, namespace, record.key]);
      await client.query('INSERT INTO keeper.entities(owner,id,kind,name) VALUES($1,$2,$3,$4)',
        [owner, id, record.kind, record.name]);
      await client.query(
        'INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at) VALUES($1,$2,$3,$4,$5)',
        [owner, namespace, record.key, id, observedAt]);
    } else {
      const existing = (await client.query('SELECT kind FROM keeper.entities WHERE owner=$1 AND id=$2', [owner, id])).rows[0];
      if (existing.kind !== record.kind) throw new KeeperError('Source identity conflicts with existing entity kind', 409);
      const identity = (await client.query(
        'SELECT observed_at FROM keeper.identities WHERE owner=$1 AND namespace=$2 AND source_key=$3',
        [owner, namespace, record.key])).rows[0];
      if (new Date(identity.observed_at).getTime() > Date.parse(observedAt)) {
        throw new KeeperError('Inventory cannot overwrite newer evidence', 409);
      }
      await client.query('UPDATE keeper.entities SET name=$3 WHERE owner=$1 AND id=$2', [owner, id, record.name]);
      await client.query(
        'UPDATE keeper.identities SET observed_at=$4 WHERE owner=$1 AND namespace=$2 AND source_key=$3',
        [owner, namespace, record.key, observedAt]);
    }
    entities.push({ key: record.key, id });
  }
  for (const record of records) {
    const id = entities.find(e => e.key === record.key).id;
    const values = [{ predicate: 'inventory', kind: 'fact', target: null,
      value: { ...record.facts, name: record.name } }];
    if (record.located_in !== undefined) {
      const target = await resolve(record.located_in);
      if (!target) throw new KeeperError('Location source identity is unresolved; import parent locations first', 409);
      values.push({ predicate: 'located_in', kind: 'relationship', target, value: null });
    }
    if (record.related_to !== undefined) {
      for (const key of record.related_to) {
        const target = await resolve(key);
        if (!target) throw new KeeperError('Topology source identity is unresolved; import target entities first', 409);
        values.push({ predicate: 'related_to', kind: 'relationship', target, value: null,
          sourceSystem: 'unifi-network:topology' });
      }
      const desired = new Set(values.filter(value => value.sourceSystem).map(value => value.target));
      const prior = await client.query(
        `SELECT o.id,o.target_id,o.revision,r.observed_at FROM keeper.observations o JOIN keeper.revisions r
         ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
         WHERE o.owner=$1 AND o.entity_id=$2 AND o.predicate='related_to' AND o.kind='relationship'
           AND r.source_system=$3 AND r.source_key=$4 AND r.status='asserted'`,
        [owner, id, 'unifi-network:topology', record.key]);
      for (const old of prior.rows) {
        if (desired.has(old.target_id)) continue;
        if (new Date(old.observed_at).getTime() > Date.parse(observedAt)) {
          throw new KeeperError('Inventory cannot overwrite newer evidence', 409);
        }
        throw new KeeperError('Topology changed or source field is missing; explicitly retract the previous relationship before reconciliation', 409);
      }
    }
    for (const value of values) {
      if (value.predicate === 'located_in') {
        const conflicting = await client.query(
          `SELECT o.id FROM keeper.observations o JOIN keeper.revisions r
           ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
           WHERE o.owner=$1 AND o.entity_id=$2 AND o.predicate=$3 AND o.kind='relationship'
             AND o.target_id<>$4 AND r.source_system=$5 AND r.status='asserted'
             AND (r.valid_until IS NULL OR r.valid_until>$6::timestamptz)`,
          [owner, id, value.predicate, value.target, source, observedAt]);
        if (conflicting.rows.length) throw new KeeperError(
          'Location changed; explicitly retract the previous relationship before reconciliation', 409);
      }
      const observationId = inventoryId([owner, namespace, record.key, value.predicate, value.target]);
      const current = (await client.query(
        `SELECT o.revision,r.value,r.status,r.observed_at FROM keeper.observations o
         JOIN keeper.revisions r ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
         WHERE o.owner=$1 AND o.id=$2`, [owner, observationId])).rows[0];
      if (current && new Date(current.observed_at).getTime() > Date.parse(observedAt)) {
        throw new KeeperError('Inventory cannot overwrite newer evidence', 409);
      }
      const equal = current && current.status === 'asserted'
        && fingerprint(current.value) === fingerprint(value.value);
      if (!equal) {
        const revision = (current?.revision || 0) + 1;
        if (!current) {
          await client.query(
            'INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,target_id,revision) VALUES($1,$2,$3,$4,$5,$6,$7)',
            [owner, observationId, id, value.predicate, value.kind, value.target, revision]);
        } else {
          await client.query('UPDATE keeper.observations SET revision=$3 WHERE owner=$1 AND id=$2',
            [owner, observationId, revision]);
        }
        await client.query(
          `INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,reason,source_system,source_key,observed_at,valid_from)
           VALUES($1,$2,$3,$4::jsonb,'asserted',$5,$6,$7,$8,$8)`,
          [owner, observationId, revision, JSON.stringify(value.value), current ? 'Source inventory changed' : null,
            value.sourceSystem || source, record.key, observedAt]);
        changed++;
      }
      observations.push(observationId);
    }
    await client.query(
      `INSERT INTO keeper.live_state(owner,entity_id,key,value,source_system,source_key,observed_at,expires_at,revision)
       VALUES($1,$2,'inventory_seen',$3::jsonb,$4,$5,$6,$6::timestamptz+interval '26 hours',1)
       ON CONFLICT(owner,entity_id,key) DO UPDATE SET value=EXCLUDED.value,
         observed_at=EXCLUDED.observed_at,expires_at=EXCLUDED.expires_at,revision=keeper.live_state.revision+1
       WHERE keeper.live_state.observed_at<=EXCLUDED.observed_at`,
      [owner, id, JSON.stringify({ present: true }), source, record.key, observedAt]);
  }
  return { source, entities, observation_ids: observations, changed_observations: changed,
    missing_records_deleted: false, freshness: 'inventory_seen expires after 26 hours; not device health' };
}

module.exports = { normalizeInventory, reconcileInventory, inventoryId };
