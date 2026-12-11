'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { unifiInventoryBatches, unifiTopologyBatches } = require('../lib/keeperInventorySources');
const { normalizeInventory } = require('../lib/keeperInventory');
const { fingerprint } = require('../lib/keeperKnowledge');

const execute = promisify(execFile);
const save = (file, value, exclusive = false) =>
  fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600, flag: exclusive ? 'wx' : 'w' });
function boundedRows(rows, label) {
  assert.ok(Array.isArray(rows) && rows.length < 100, `${label} backup/readback is missing or saturated; no complete snapshot confirmed`);
  return rows;
}
function inventoryReceipt(result, batch) {
  assert.equal(result.source, batch.source);
  assert.equal(result.missing_records_deleted, false);
  assert.deepEqual(result.entities.map(row => row.key).sort(), batch.records.map(row => row.key).sort());
  assert.ok(result.entities.every(row => typeof row.id === 'string'));
  const expectedObservations = batch.records.reduce((count, record) =>
    count + 1 + Number(record.located_in !== undefined) + (record.related_to?.length || 0), 0);
  assert.ok(Array.isArray(result.observation_ids) && result.observation_ids.length === expectedObservations);
  assert.ok(result.observation_ids.every(id => typeof id === 'string' && id.length > 0));
  assert.equal(new Set(result.observation_ids).size, expectedObservations, 'Inventory receipt has duplicate observations');
  assert.ok(Number.isInteger(result.changed_observations) && result.changed_observations >= 0
    && result.changed_observations <= result.observation_ids.length);
}
async function snapshot(invoke) {
  const capabilities = await invoke('keeper_capabilities', {});
  const entities = boundedRows((await invoke('keeper_entities_search', { limit: 100 })).entities, 'Entities');
  const states = [];
  const observations = new Map();
  for (const entity of entities) {
    states.push(...boundedRows((await invoke('keeper_state_list', { entity_id: entity.id, limit: 100 })).state, 'State'));
    for (const observation of boundedRows((await invoke('keeper_observations_search', {
      entity_id: entity.id, limit: 100,
    })).observations, 'Observations')) {
      observations.set(observation.id, observation);
    }
  }
  const histories = [];
  for (const observation of observations.values()) {
    const history = await invoke('keeper_observation_history', { observation_id: observation.id });
    assert.ok(Array.isArray(history.revisions) && history.revisions.length > 0, 'Missing observation history');
    histories.push({ observation_id: observation.id, revisions: history.revisions });
  }
  return { created_at: new Date().toISOString(), capabilities, entities, states,
    observations: [...observations.values()], histories,
    backup_scope: 'Native logical knowledge snapshot; not a database/embedding/idempotency-receipt dump' };
}
async function write(invoke, payload, recordReceipt) {
  for (const batch of payload.batches) {
    normalizeInventory(batch);
    const result = await invoke('keeper_inventory_reconcile', batch);
    inventoryReceipt(result, batch);
    recordReceipt({ idempotency_key: batch.idempotency_key, result });
    const replay = await invoke('keeper_inventory_reconcile', {
      ...batch, idempotency_key: batch.idempotency_key + ':verify',
    });
    inventoryReceipt(replay, batch);
    assert.deepEqual(replay.entities, result.entities);
    assert.deepEqual(replay.observation_ids, result.observation_ids);
    assert.equal(replay.changed_observations, 0, 'Unchanged new-key reconciliation must append no canonical revisions');
    recordReceipt({ idempotency_key: batch.idempotency_key + ':verify', result: replay });
  }
}
async function verify(invoke, payload) {
  let verified = 0;
  let root;
  const observationIds = new Set();
  const relationships = new Map();
  const resolved = new Map();
  const records = new Map(payload.batches.flatMap(batch => batch.records.map(record =>
    [`${batch.source}\0${record.key}`, record])));
  async function resolveEntity(source, key) {
    const identity = `${source}\0${key}`;
    if (!resolved.has(identity)) {
      const record = records.get(identity);
      const matches = boundedRows((await invoke('keeper_entities_search', {
        ...(record ? { query: record.name } : {}), limit: 100,
      })).entities, 'Entity matches').filter(row => row.identities?.some(item =>
        item.namespace === `inventory:${source}` && item.key === key));
      assert.equal(matches.length, 1, 'Imported native source identity not found or ambiguous');
      resolved.set(identity, matches[0]);
    }
    return resolved.get(identity);
  }
  for (const batch of payload.batches) {
    for (const record of batch.records) {
      if (records.get(`${batch.source}\0${record.key}`) !== record) continue;
      const entity = await resolveEntity(batch.source, record.key);
      assert.equal(entity.kind, record.kind);
      assert.equal(entity.name, record.name);
      const facts = boundedRows((await invoke('keeper_observations_search', {
        entity_id: entity.id, limit: 100,
      })).observations, 'Observations');
      const fact = facts.find(row => row.entity_id === entity.id && row.kind === 'fact'
        && row.predicate === 'inventory' && row.source_system === batch.source && row.source_key === record.key);
      assert.ok(fact && fact.status === 'asserted', 'Native inventory fact not confirmed');
      assert.deepEqual(fact.value, { ...record.facts, name: record.name });
      assert.equal(fact.knowledge_type, 'remembered_observation');
      assert.equal(fact.live, false);
      assert.ok(Date.parse(fact.observed_at) <= Date.parse(batch.observed_at), 'Source revision cannot be from the future');
      observationIds.add(fact.id);
      if (record.located_in !== undefined) {
        const target = await resolveEntity(batch.source, record.located_in);
        const relation = facts.find(row => row.entity_id === entity.id && row.kind === 'relationship'
          && row.predicate === 'located_in' && row.target_id === target.id
          && row.source_system === batch.source && row.source_key === record.key);
        assert.ok(relation && relation.status === 'asserted', 'Native inventory location relationship not confirmed');
        assert.equal(relation.knowledge_type, 'remembered_observation');
        assert.equal(relation.live, false);
        assert.equal(relation.validity, 'within_validity');
        assert.equal(relation.value, null);
        assert.ok(Date.parse(relation.observed_at) <= Date.parse(batch.observed_at),
          'Location revision cannot be from the future');
        observationIds.add(relation.id);
        relationships.set(relation.id, { entityId: entity.id, targetId: target.id });
      }
      for (const key of record.related_to || []) {
        const target = await resolveEntity(batch.source, key);
        const relation = facts.find(row => row.entity_id === entity.id && row.kind === 'relationship'
          && row.predicate === 'related_to' && row.target_id === target.id
          && row.source_system === 'unifi-network:topology' && row.source_key === record.key);
        assert.ok(relation && relation.status === 'asserted' && relation.validity === 'within_validity'
          && relation.value === null, 'Native inventory topology relationship not confirmed');
        observationIds.add(relation.id);
        relationships.set(relation.id, { entityId: entity.id, targetId: target.id });
      }
      const state = boundedRows((await invoke('keeper_state_list', {
        entity_id: entity.id, limit: 100,
      })).state, 'State').find(row => row.key === 'inventory_seen');
      assert.ok(state, 'Inventory observation freshness missing');
      assert.equal(state.source_system, batch.source);
      assert.equal(state.source_key, record.key);
      assert.equal(new Date(state.observed_at).toISOString(), batch.observed_at);
      assert.deepEqual(state.value, { present: true });
      assert.equal(state.knowledge_type, 'operational_state');
      assert.equal(state.freshness, 'current');
      root ||= entity.id;
      verified++;
    }
  }
  let graph = null;
  let graphPaths = 0;
  if (root) {
    const capabilities = (await invoke('keeper_capabilities', {})).capabilities;
    assert.equal(capabilities?.graph?.available, true, 'Keeper Apache AGE capability is unavailable; canonical writes may still be persisted');
    const checks = relationships.size ? [...relationships].map(([observationId, relation]) =>
      ({ observationId, ...relation })) : [{ entityId: root }];
    for (const { entityId, targetId, observationId } of checks) {
      graph = (await invoke('keeper_graph_traverse', {
        entity_id: entityId, depth: 1, direction: 'outgoing', limit: 10,
        ...(observationId ? { observation_id: observationId } : {}),
      })).graph;
      assert.equal(graph.engine, 'apache_age');
      assert.ok(Array.isArray(graph.paths));
      if (observationId) assert.ok(graph.paths.some(path => path.depth === 1
        && path.entities?.[0]?.id === entityId && path.entities?.[1]?.id === targetId
        && path.relationships?.[0]?.id === observationId),
      'Native inventory relationship is missing from AGE readback');
      graphPaths += graph.paths.length;
    }
  }
  return { verified_entities: verified, observation_ids: [...observationIds],
    graph_engine: graph?.engine || null, graph_paths: graphPaths,
    relationships_inferred: 0 };
}
async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 6 || args[0] !== '--helper' || args[2] !== '--payload'
      || args[4] !== '--phase' || !['snapshot', 'write', 'verify', 'index'].includes(args[5])) {
    throw new Error('Usage: node scripts/keeper-native-import.js --helper <native-cli.cjs> --payload <payload.private.json> --phase snapshot|write|verify|index');
  }
  const helper = path.resolve(args[1]);
  const file = path.resolve(args[3]);
  const phase = args[5];
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(['keeper-native-inventory-v1', 'keeper-native-topology-v2'].includes(payload.format));
  const source = JSON.parse(fs.readFileSync(file.replace(/\.payload\.private\.json$/, '.source.private.json'), 'utf8'));
  assert.equal(fingerprint(source), payload.source_receipt_sha256, 'Original source receipt hash changed');
  const expected = payload.format === 'keeper-native-topology-v2'
    ? unifiTopologyBatches(source, Date.parse(payload.prepared_at))
    : unifiInventoryBatches(source, Date.parse(payload.prepared_at));
  assert.equal(fingerprint(payload.batches), fingerprint(expected.batches), 'Prepared source batches changed');
  async function invoke(name, input) {
    const params = { name, args: input, agentId: 'main', conversationReadOrigin: 'direct-operator' };
    let stdout;
    try {
      ({ stdout } = await execute(process.execPath, [helper, 'gateway', 'call', 'tools.invoke',
        '--params', JSON.stringify(params), '--json', '--timeout', '25000'],
      { timeout: 35000, maxBuffer: 1024 * 1024 }));
    } catch (error) {
      throw new Error(`${name}: native helper ${error.killed ? 'timed out' : 'process failed'}; no result confirmed`);
    }
    const start = stdout.indexOf('{\n');
    if (start < 0) throw new Error(`${name}: no native JSON result`);
    const rpc = JSON.parse(stdout.slice(start));
    if (rpc.ok !== true || rpc.output?.isError) throw new Error(`${name}: ${rpc.error?.code || 'native_tool_error'}; no result confirmed`);
    if (rpc.output.structuredContent) return rpc.output.structuredContent;
    assert.equal(rpc.output.content?.length, 1, `${name}: missing structured native result`);
    return JSON.parse(rpc.output.content[0].text);
  }
  const hash = fingerprint(payload);
  const beforeFile = file + '.before.private.json';
  let result;
  if (phase === 'snapshot') {
    result = { payload_sha256: hash, ...await snapshot(invoke) };
    save(beforeFile, result, true);
    result = { snapshot_path: beforeFile, entities: result.entities.length, observations: result.observations.length,
      backup_scope: result.backup_scope, writes_performed: 0 };
  } else if (phase === 'write') {
    const before = JSON.parse(fs.readFileSync(beforeFile, 'utf8'));
    assert.equal(before.payload_sha256, hash, 'A prior logical knowledge snapshot for this exact payload is required');
    const receipts = [];
    await write(invoke, payload, receipt => {
      receipts.push(receipt);
      save(file + '.writes.private.json', { payload_sha256: hash, receipts });
    });
    result = { batches: payload.batches.length, receipts: receipts.length, readback_required: true };
  } else {
    result = await verify(invoke, payload);
    save(file + '.readback.private.json', result);
    if (phase === 'index') {
      const capabilities = (await invoke('keeper_capabilities', {})).capabilities;
      assert.equal(capabilities?.semantic?.available, true,
        'Keeper pgvector/provider unavailable; canonical readback is separate from semantic indexing');
      const indexed = [];
      for (let offset = 0; offset < result.observation_ids.length; offset += 50) {
        const ids = result.observation_ids.slice(offset, offset + 50);
        const index = await invoke('keeper_semantic_index', { observation_ids: ids });
        assert.equal(index.engine, 'pgvector');
        assert.deepEqual(index.indexed.map(row => row.observation_id).sort(), [...ids].sort());
        indexed.push(index);
        save(file + '.index.private.json', { indexed });
      }
      const query = payload.batches[0]?.records[0]?.name;
      if (query) {
        const semantic = await invoke('keeper_semantic_search', { query, limit: 3 });
        assert.equal(semantic.engine, 'pgvector');
        assert.ok(Array.isArray(semantic.results));
        save(file + '.semantic.private.json', semantic);
        result.semantic_results = semantic.results.length;
      }
      result.indexed_observations = indexed.flatMap(row => row.indexed).length;
    }
  }
  console.log(JSON.stringify({ phase, payload_sha256: hash, ...result }));
}

if (require.main === module) main().catch(error => {
  console.error('Keeper native import stopped; persisted batches may exist. Retry the same payload/idempotency keys.', error.message);
  process.exitCode = 1;
});
module.exports = { snapshot, write, verify };
