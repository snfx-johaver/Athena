'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { normalizeInventory } = require('../lib/keeperInventory');
const { unifiInventoryBatches } = require('../lib/keeperInventorySources');
const { buildKeeperInventoryAutomation } = require('../integrations/openclaw/frost-core/keeper-inventory.cjs');
const { snapshot, write, verify } = require('../scripts/keeper-native-import');

(async () => {
  const db = new PGlite();
  await db.waitReady;
  const pool = { query: (...args) => db.query(...args),
    async connect() { return { query: (...args) => db.query(...args), release() {} }; } };
  try {
    const automation = buildKeeperInventoryAutomation();
    assert.ok(automation.nativeArguments.includes('--disabled'), 'No unattended activation before qualification');
    assert.ok(automation.nativeArguments.includes('--no-deliver'));
    assert.ok(automation.nativeArguments.includes('0 7 * * *'));
    assert.ok(automation.nativeArguments.at(-1).includes('skills/keeper-inventory/SKILL.md'));
    assert.equal(automation.nativeArguments.includes('--model'), false, 'Native model defaults remain authoritative');
    for (const file of ['003_keeper.sql', '004_keeper_ontology.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', file), 'utf8'));
    }
    const repo = createKeeperRepository(pool);
    const input = {
      idempotency_key: 'initial', source: 'homeassistant', observed_at: new Date().toISOString(),
      records: [
        { key: 'floor:one', kind: 'place', name: 'Ground', facts: { floor_level: 0 } },
        { key: 'area:one', kind: 'place', name: 'Office', facts: {}, located_in: 'floor:one' },
        { key: 'device:one', kind: 'device', name: 'Lamp', facts: { model: 'Fixture' }, located_in: 'area:one' },
      ],
    };
    const first = await repo.inventory('home', input);
    assert.equal(first.entities.length, 3);
    assert.equal(first.observation_ids.length, 5);
    assert.equal(first.changed_observations, 5);
    assert.deepEqual(await repo.inventory('home', input), first, 'Exact replay returns original receipt');
    const repeat = await repo.inventory('home', { ...input, idempotency_key: 'second' });
    assert.deepEqual(repeat.entities, first.entities);
    assert.equal(repeat.changed_observations, 0, 'Unchanged snapshot does not grow observations/revisions');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM keeper.revisions')).rows[0].n, 5);
    assert.equal((await repo.listState('home', {})).length, 3);
    assert.equal((await repo.listState('home', {}))[0].freshness, 'current');
    assert.equal((await repo.listState('home', {}))[0].value.present, true);
    await assert.rejects(repo.inventory('home', { ...input, records: [input.records[0]] }), /different input/);
    const changed = structuredClone(input);
    changed.idempotency_key = 'renamed';
    changed.records[2].name = 'Renamed lamp';
    assert.equal((await repo.inventory('home', changed)).changed_observations, 1);
    assert.equal((await repo.listEntities('home', { query: 'Renamed' }))[0].id, first.entities.find(e => e.key === 'device:one').id);
    const missing = await repo.inventory('home', { ...input, idempotency_key: 'partial', records: [input.records[0]] });
    assert.equal(missing.missing_records_deleted, false);
    assert.equal((await repo.listEntities('home', {})).length, 3, 'Partial scans never delete');
    const other = await repo.inventory('another-owner', { ...input, idempotency_key: 'other' });
    assert.notEqual(other.entities[0].id, first.entities[0].id);
    const unifi = await repo.inventory('home', { ...input, idempotency_key: 'network', source: 'unifi-network',
      records: [{ key: 'device:one', kind: 'device', name: 'Lamp', facts: {} }] });
    assert.notEqual(unifi.entities[0].id, first.entities.find(e => e.key === 'device:one').id,
      'Identical source key/name in different sources is not a proven identity merge');
    const count = (await db.query('SELECT count(*)::int AS n FROM keeper.entities')).rows[0].n;
    for (const records of [
      [{ key: 'fresh', kind: 'device', name: 'New', facts: {}, located_in: 'missing' }],
      [{ ...input.records[0], kind: 'device' }],
      [{ key: 'bad-target', kind: 'device', name: 'X', facts: {}, located_in: 'device:one' }],
    ]) {
      await assert.rejects(repo.inventory('home', { ...input, idempotency_key: 'rollback-' + records[0].key, records }));
      assert.equal((await db.query('SELECT count(*)::int AS n FROM keeper.entities')).rows[0].n, count, 'Whole batch rolls back');
    }
    const stale = { ...input, idempotency_key: 'old', observed_at: new Date(Date.now() - 10000).toISOString() };
    await assert.rejects(repo.inventory('home', stale), /newer evidence/);
    const secondFloor = { key: 'floor:two', kind: 'place', name: 'Upper', facts: {} };
    await repo.inventory('home', { ...input, idempotency_key: 'second-floor', records: [secondFloor] });
    const moved = { ...input, idempotency_key: 'moved',
      records: [{ ...input.records[1], located_in: secondFloor.key }] };
    await assert.rejects(repo.inventory('home', moved), /explicitly retract/);
    const areaId = first.entities.find(entity => entity.key === 'area:one').id;
    const previousLocation = (await repo.listObservations('home', { entity: areaId }))
      .find(observation => observation.entity_id === areaId && observation.predicate === 'located_in');
    assert.ok(previousLocation);
    await repo.writeObservation('home', { idempotency_key: 'retract-old-location',
      id: previousLocation.id, entity_id: areaId, kind: 'relationship',
      predicate: 'located_in', target_id: previousLocation.target_id, value: null,
      status: 'retracted', reason: 'Source moved area to another floor',
      source: { system: 'homeassistant', key: 'area:one' },
      observed_at: input.observed_at, valid_from: input.observed_at, expected_revision: 1 });
    assert.equal((await repo.inventory('home', moved)).changed_observations, 1);
    const history = await repo.history('home', previousLocation.id);
    assert.deepEqual(history.map(revision => revision.status), ['asserted', 'retracted'],
      'Moving appends a new relationship without rewriting the old target or its history');
    const newerTime = new Date(Date.parse(input.observed_at) + 1000).toISOString();
    await repo.inventory('home', { ...input, idempotency_key: 'newer-unchanged',
      observed_at: newerTime, records: [input.records[0]] });
    await assert.rejects(repo.inventory('home', { ...input, idempotency_key: 'older-unchanged',
      records: [input.records[0]] }), /newer evidence/,
    'Identity freshness rejects older evidence even when stable facts have not changed');
    for (const invalid of [
      { records: [] }, { records: Array(41).fill(input.records[0]) },
      { records: [input.records[0], input.records[0]] }, { owner: 'override' },
      { source: 'work' }, { observed_at: new Date(Date.now() + 120000).toISOString() },
      { observed_at: '2020-01-01T00:00:00Z' },
      { records: [{ ...input.records[0], facts: { password: 'not-accepted' } }] },
      { records: [{ ...input.records[0], facts: { health: 'online' } }] },
    ]) assert.throws(() => normalizeInventory({ ...input, ...invalid }));
    const nativeReceipt = { ok: true, toolName: 'unifi_network__read', output: { structuredContent: {
      source: 'unifi-direct', domain: 'network', operation: 'devices', observedAt: input.observed_at,
      data: { count: 1, truncated: false, items: [
        { _id: 'native-source', name: 'Native fixture', model: 'Fixture', state: 1, uptime: 123 },
      ] },
    } } };
    const [nativeBatch] = unifiInventoryBatches(nativeReceipt).batches;
    const nativeStored = await repo.inventory('native-source-owner', nativeBatch);
    assert.equal(nativeStored.changed_observations, 1);
    assert.deepEqual(await repo.inventory('native-source-owner', nativeBatch), nativeStored);
    assert.equal((await repo.inventory('native-source-owner', {
      ...nativeBatch, idempotency_key: nativeBatch.idempotency_key + ':verify',
    })).changed_observations, 0);
    const [nativeObservation] = await repo.listObservations('native-source-owner', {
      entity_id: nativeStored.entities[0].id,
    });
    assert.equal(nativeObservation.source_key, 'device:native-source');
    assert.equal(nativeObservation.source_system, 'unifi-network');
    assert.equal(new Date(nativeObservation.observed_at).toISOString(), input.observed_at);
    assert.deepEqual(nativeObservation.value, {
      name: 'Native fixture', model: 'Fixture', source_type: 'device',
    });
    assert.equal(nativeObservation.knowledge_type, 'remembered_observation');
    assert.equal(nativeObservation.live, false);
    const invoke = async (name, args) => {
      const owner = 'native-source-owner';
      switch (name) {
        case 'keeper_capabilities': return { capabilities: { graph: { available: true } } };
        case 'keeper_entities_search': return { entities: await repo.listEntities(owner, args) };
        case 'keeper_observations_search': return { observations: await repo.listObservations(owner, args) };
        case 'keeper_observation_history': return { revisions: await repo.history(owner, args.observation_id) };
        case 'keeper_state_list': return { state: await repo.listState(owner, args) };
        case 'keeper_inventory_reconcile': return repo.inventory(owner, args);
        case 'keeper_graph_traverse':
          assert.equal(args.direction, 'outgoing', 'Use a repository-supported traversal direction');
          return { graph: { engine: 'apache_age', paths: [] } };
        default: throw new Error('Unexpected orchestration tool ' + name);
      }
    };
    const before = await snapshot(invoke);
    assert.equal(before.entities.length, 1);
    assert.equal(before.histories.length, 1);
    const receipts = [];
    await write(invoke, { batches: [nativeBatch] }, receipt => receipts.push(receipt));
    assert.equal(receipts.length, 2, 'A bounded native write records original and unchanged new-key receipts');
    const readback = await verify(invoke, { batches: [nativeBatch] });
    assert.equal(readback.verified_entities, 1);
    assert.equal(readback.relationships_inferred, 0);
    assert.deepEqual(readback.observation_ids, [nativeObservation.id]);
    await assert.rejects(snapshot(async name => name === 'keeper_capabilities' ? {}
      : { entities: Array(100).fill({ id: nativeStored.entities[0].id }) }), /saturated/);
    await assert.rejects(verify(async (name, args) => name === 'keeper_observations_search'
      ? { observations: [] } : invoke(name, args), { batches: [nativeBatch] }), /fact not confirmed/);
    await assert.rejects(verify(async (name, args) => name === 'keeper_state_list'
      ? { state: [] } : invoke(name, args), { batches: [nativeBatch] }), /freshness missing/);
    await assert.rejects(verify(async (name, args) => name === 'keeper_graph_traverse'
      ? { graph: { engine: 'keyword', paths: [] } } : invoke(name, args), { batches: [nativeBatch] }));
    await assert.rejects(verify(async (name, args) => name === 'keeper_capabilities'
      ? { capabilities: { graph: { available: false } } } : invoke(name, args), { batches: [nativeBatch] }), /AGE capability is unavailable/);
    let attemptedWrites = 0;
    await assert.rejects(write(async () => { attemptedWrites++; }, {
      batches: [{ ...nativeBatch, observed_at: '2000-01-01T00:00:00Z' }],
    }, () => {}), /within the last hour/);
    assert.equal(attemptedWrites, 0, 'Stale prepared source is rejected before any native effect');
    await assert.rejects(write(async () => ({ ...nativeStored, entities: [] }),
      { batches: [nativeBatch] }, () => { throw new Error('Invalid receipt must not be recorded'); }));
    let receiptCalls = 0;
    const uncertain = [];
    await assert.rejects(write(async () => {
      receiptCalls++;
      if (receiptCalls === 2) throw new Error('Synthetic ambiguous native transport');
      return nativeStored;
    }, { batches: [nativeBatch] }, receipt => uncertain.push(receipt)), /ambiguous native transport/);
    assert.equal(uncertain.length, 1, 'Confirmed original receipt survives a later replay failure');
    await assert.rejects(write(async () => nativeStored, {
      batches: [nativeBatch],
    }, () => {}), /Unchanged new-key reconciliation/);
    console.log('Keeper inventory: real PostgreSQL atomicity, replay, duplicate-free reruns, revisions, '
      + 'scope/source separation, typed locations, partial-scan safety, freshness and invalid-input controls passed');
  } finally { await db.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
