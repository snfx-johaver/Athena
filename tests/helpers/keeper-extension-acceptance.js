'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createKeeperRepository } = require('../../migrate/keeperRepository');
const { applyKeeperMigration, applyKeeperExtensionsMigration } = require('../../migrate/keeperMigration');
const { createKeeperExtensions, ensureAgeLoaded, graphName } = require('../../lib/keeperExtensions');
const { createKeeperGraphExplorer } = require('../../lib/keeperGraphExplorer');
const { write, verify } = require('../../scripts/keeper-native-import');
const { runKeeperVisibilityControls } = require('./keeper-visibility-controls');
const { createCommunicationCorpusRepository } = require('../../lib/communicationCorpusRepository');
const { reconcileSource } = require('../../lib/keeperAthenaEnrichment');
const { graphReadEquivalence, denseGraphReadControls } = require('./keeper-graph-read-controls');

async function runKeeperExtensionAcceptance(pool, { namePattern } = {}) {
  let checks = 0;
  async function check(name, action) {
    if (namePattern && !namePattern.test(name)) return;
    await action();
    checks++;
    console.log(`  ok real extensions: ${name}`);
  }
  const server = await pool.query("SELECT current_database() AS db,current_setting('server_version_num')::int AS version");
  assert.match(server.rows[0].db, /^keeper_test_/);
  assert(server.rows[0].version >= 170000 && server.rows[0].version < 180000, 'Acceptance target must be PostgreSQL17');
  await applyKeeperMigration(pool);
  await applyKeeperExtensionsMigration(pool);
  await applyKeeperExtensionsMigration(pool);
  const repository = createKeeperRepository(pool);
  const owner = 'fixture-' + randomUUID();
  const other = 'fixture-' + randomUUID();
  const configured = { baseUrl: 'http://fixture.invalid', model: 'keeper-fixture-3d', dimensions: 3 };
  const embed = async input => input.includes('south') ? [0, 1, 0] : [1, 0, 0];
  const service = createKeeperExtensions(pool, { embeddingConfig: configured, generateEmbedding: embed });
  const now = Date.now();
  const time = offset => new Date(now + offset).toISOString();
  const source = { system: 'extension-fixture', key: 'explicit-source-revision' };
  async function entity(scope, key, kind = 'service') {
    return repository.resolveEntity(scope, {
      idempotency_key: randomUUID(), kind, name: key, observed_at: time(-10000),
      identities: [{ namespace: 'fixture', key }],
    });
  }
  const a = await entity(owner, 'node-a');
  const b = await entity(owner, 'node-b');
  const c = await entity(owner, 'node-c');
  const foreign = await entity(other, 'node-a');
  function observation(subject, overrides = {}) {
    return {
      idempotency_key: randomUUID(), expected_revision: 0, entity_id: subject,
      kind: 'fact', predicate: 'region', value: 'north', source,
      observed_at: time(-10000), valid_from: time(-10000), ...overrides,
    };
  }
  const ab = await repository.writeObservation(owner, observation(a.id, {
    kind: 'relationship', target_id: b.id, predicate: 'depends_on',
  }));
  const bc = await repository.writeObservation(owner, observation(b.id, {
    kind: 'relationship', target_id: c.id, predicate: 'depends_on',
  }));
  const foreignFact = await repository.writeObservation(other, observation(foreign.id));
  let fact = await repository.writeObservation(owner, observation(a.id));
  await check('engine identities are installed AGE1.7.0 and supported pgvector0.8.x, not emulated', async () => {
    assert.deepEqual(await repository.status(), { ready: true, schema_version: 2 });
    const capabilities = await service.capabilities();
    assert.equal(capabilities.graph.available, true);
    assert.equal(capabilities.graph.version, '1.7.0');
    assert.equal(capabilities.semantic.available, true);
    assert.match(capabilities.semantic.version, /^0\.8\.[1-9]\d*$/);
    assert.equal(capabilities.semantic.provider.dimensions, 3);
    assert.notEqual(graphName(owner), graphName(other));
  });
  await check('Graph Explorer reads a synchronized private AGE projection and reflects retractions', async () => {
    const scope = 'fixture-explorer-' + randomUUID();
    const isolated = 'fixture-explorer-other-' + randomUUID();
    const first = await entity(scope, 'Explorer alpha "quoted"');
    const second = await entity(scope, 'Explorer beta');
    const stranger = await entity(isolated, 'Explorer private');
    const edge = await repository.writeObservation(scope, observation(first.id, {
      kind: 'relationship', target_id: second.id, predicate: 'depends_on',
    }));
    const explorer = createKeeperGraphExplorer(pool, { requireGraph: service.requireGraph });

    const absent = await explorer.overview(scope);
    assert.equal(absent.status, 'empty');
    assert.equal(absent.sync.status, 'uninitialized');
    await service.syncGraph(scope);
    const overview = await explorer.overview(scope);
    assert.deepEqual(overview.counts, { entities: 2, relationships: 1,
      canonical: { entities: 2, relationships: 1 }, projected: { entities: 2, relationships: 1 },
      explorer: { entities: 2, relationships: 1 } });
    assert.deepEqual(overview.entity_types, [{ name: 'service', count: 2 }]);
    assert.deepEqual(overview.relationship_types, [{ name: 'depends_on', count: 1 }]);
    assert.equal(overview.labels.nodes[0].count, 2);
    assert.deepEqual(overview.labels.relationships, [{ name: 'Relation', count: 1 }]);
    assert.equal(overview.sync.status, 'current');
    assert.equal(overview.timestamp_coverage.timestamped, 1);
    assert.equal(overview.provenance_coverage.sourced, 1);
    assert.equal((await explorer.health(scope)).status, 'healthy');

    const universe = await explorer.universe(scope, { limit: 1 });
    assert.equal(universe.nodes.length, 1);
    assert.equal(universe.truncated, true);
    assert.equal(universe.selection, 'degree');
    assert.equal(universe.nodes[0].degree, 1);
    assert.equal(universe.nodes[0].evidence_class, 'unknown');
    assert.equal((await explorer.universe(scope, { limit: 2 })).relationships[0].evidence_class, 'unknown');
    const landscape = await explorer.landscape(scope);
    assert.deepEqual(landscape.totals, { entities: 2, relationships: 1 });
    assert.equal(landscape.aggregates[0].count, 2);
    assert.equal(landscape.relationships[0].count, 1);
    assert.equal((await explorer.landscape(scope, { type: 'not-present', dimension: 'source' })).aggregates.length, 0);
    const search = await explorer.search(scope, { query: 'alpha' });
    assert.deepEqual(search.results.map(item => item.id), [first.id]);
    assert.equal(search.results[0].name, 'Explorer alpha "quoted"');
    assert.deepEqual((await explorer.search(scope, { query: 'private' })).results, []);
    const neighbors = await explorer.neighborhood(scope, { entity_id: first.id });
    assert.equal(neighbors.relationships[0].observation_id, edge.id);
    assert.equal(neighbors.relationships[0].evidence_class, 'unknown');
    assert.equal(neighbors.relationships[0].stale, false);
    assert.equal((await explorer.neighborhood(scope, { entity_id: first.id, direction: 'incoming' })).relationships.length, 0);
    assert.equal((await explorer.neighborhood(scope, { entity_id: second.id, direction: 'incoming', offset: 1 })).relationships.length, 0);
    const paths = await explorer.paths(scope, { start_id: first.id, end_id: second.id, direction: 'outgoing' });
    assert.deepEqual(paths.paths[0].entities, [first.id, second.id]);
    assert.deepEqual(paths.paths[0].relationships, [edge.id]);
    assert.deepEqual(paths.nodes.map(node => node.id).sort(), [first.id, second.id].sort());
    assert.equal(paths.edges[0].observation_id, edge.id);
    assert.equal(paths.edges[0].evidence_class, 'unknown');
    assert.equal((await explorer.timeline(scope)).events[0].observation_id, edge.id);
    assert.equal((await explorer.timeline(scope, { timestamp_kind: 'recorded_at' })).timestamp_kind, 'recorded_at');
    const provenance = await explorer.provenance(scope, { observation_id: edge.id });
    assert.equal(provenance.records[0].source_key, source.key);
    assert.equal(provenance.records[0].source, first.id);
    assert.equal(provenance.records[0].target, second.id);
    assert.equal(provenance.records[0].evidence_class, 'unknown');
    await assert.rejects(explorer.neighborhood(scope, { entity_id: stranger.id }), /Entity not found/);
    await assert.rejects(explorer.universe(scope, { limit: 101 }), /limit/);

    await repository.writeObservation(scope, observation(first.id, {
      id: edge.id, expected_revision: 1, kind: 'relationship', target_id: second.id,
      predicate: 'depends_on', status: 'retracted', reason: 'Fixture withdrawal',
    }));
    await service.syncGraph(scope);
    assert.equal((await explorer.overview(scope)).counts.relationships, 0);
    assert.deepEqual((await explorer.paths(scope, { start_id: first.id, end_id: second.id })).paths, []);
    assert.equal((await explorer.timeline(scope)).available, false);
    const duplicate = await repository.resolveEntity(scope, {
      idempotency_key: randomUUID(), kind: 'service', name: 'Explorer beta', observed_at: time(-10000),
      identities: [{ namespace: 'fixture', key: 'duplicate-beta' }],
    });
    await service.syncGraph(scope);
    const candidates = (await explorer.health(scope)).findings.find(finding => finding.key === 'duplicate_candidates');
    assert.equal(candidates.groups[0].count, 2);
    assert.deepEqual(candidates.groups[0].members.map(member => member.id).sort(), [second.id, duplicate.id].sort());
    assert.equal(candidates.groups[0].members_truncated, false);
  });
  await check('graph synchronization removes only disconnected stale Keeper vertices', async () => {
    const scope = 'fixture-orphans-' + randomUUID();
    const current = await entity(scope, 'Current vertex');
    await service.syncGraph(scope);
    const ids = { orphan: randomUUID(), attached: randomUUID(), external: randomUUID() };
    async function inGraph(action) {
      const client = await pool.connect();
      try {
        await ensureAgeLoaded(client);
        await client.query('BEGIN');
        await client.query('SET LOCAL search_path=ag_catalog,public');
        const cypher = (statement, params) => client.query(
          `SELECT total::text AS total FROM ag_catalog.cypher('${graphName(scope)}', $keeper$${statement}$keeper$,
           $1::ag_catalog.agtype) AS (total ag_catalog.agtype)`, [JSON.stringify(params)]);
        const result = await action(cypher);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
    await inGraph(async cypher => {
      const vertices = await cypher(
        `UNWIND $vertices AS item
         CREATE (n:Entity {owner:$owner,entity_id:item.id,projection_source:item.source})
         RETURN count(n) AS total`,
        { owner: scope, vertices: [
          { id: ids.orphan, source: 'keeper' },
          { id: ids.attached, source: 'keeper' },
          { id: ids.external, source: 'external' },
        ] });
      assert.equal(Number(vertices.rows[0].total), 3);
      const edge = await cypher(
        `MATCH (a:Entity {owner:$owner,entity_id:$attached})
         MATCH (b:Entity {owner:$owner,entity_id:$external})
         CREATE (a)-[:Relation {projection_source:'external'}]->(b)
         RETURN count(*) AS total`,
        { owner: scope, attached: ids.attached, external: ids.external });
      assert.equal(Number(edge.rows[0].total), 1);
    });

    await service.syncGraph(scope);
    await inGraph(async cypher => {
      async function count(id, staleOnly = false) {
        const result = await cypher(
          `MATCH (n:Entity {owner:$owner,entity_id:$id})
           ${staleOnly ? 'WHERE n.stale=true' : ''}
           RETURN count(n) AS total`, { owner: scope, id });
        return Number(result.rows[0].total);
      }
      assert.equal(await count(ids.orphan), 0);
      assert.equal(await count(ids.attached, true), 1);
      assert.equal(await count(ids.external), 1);
      assert.equal(await count(current.id), 1);
      const edges = await cypher(
        `MATCH (a:Entity {owner:$owner,entity_id:$attached})-[r:Relation]->(b:Entity {owner:$owner,entity_id:$external})
         RETURN count(r) AS total`,
        { owner: scope, attached: ids.attached, external: ids.external });
      assert.equal(Number(edges.rows[0].total), 1);
    });
  });
  await check('inventory import verifies explicit location edges in AGE and indexes all five revisions', async () => {
    const scope = 'fixture-import-' + randomUUID();
    const payload = { batches: [{
      idempotency_key: 'fixture-import', source: 'homeassistant', observed_at: time(-10000),
      records: [
        { key: 'floor:fixture', kind: 'place', name: 'Fixture floor', facts: { source_type: 'floor' } },
        { key: 'area:fixture', kind: 'place', name: 'Fixture area', facts: { source_type: 'area' },
          located_in: 'floor:fixture' },
        { key: 'device:fixture', kind: 'device', name: 'Fixture device', facts: { source_type: 'device' },
          located_in: 'area:fixture' },
      ],
    }] };
    async function invoke(name, args) {
      switch (name) {
        case 'keeper_inventory_reconcile': return repository.inventory(scope, args);
        case 'keeper_entities_search': return { entities: await repository.listEntities(scope, args) };
        case 'keeper_observations_search': return { observations: await repository.listObservations(scope, args) };
        case 'keeper_state_list': return { state: await repository.listState(scope, args) };
        case 'keeper_capabilities': return { capabilities: await service.capabilities() };
        case 'keeper_graph_traverse': return { graph: await service.traverse(scope, args) };
        default: throw new Error('Unexpected isolated inventory tool ' + name);
      }
    }
    const receipts = [];
    await write(invoke, payload, receipt => receipts.push(receipt));
    assert.equal(receipts[0].result.changed_observations, 5);
    assert.equal(receipts[1].result.changed_observations, 0);
    const verified = await verify(invoke, payload);
    assert.equal(verified.verified_entities, 3);
    assert.equal(verified.graph_paths, 2);
    assert.equal(verified.relationships_inferred, 0);
    assert.deepEqual([...verified.observation_ids].sort(), [...receipts[0].result.observation_ids].sort());
    const indexed = await service.index(scope, { observation_ids: verified.observation_ids });
    assert.equal(indexed.indexed.length, 5);
    const { rows: [count] } = await pool.query(
      'SELECT count(*)::int AS total FROM keeper.revisions WHERE owner=$1', [scope]);
    assert.equal(count.total, 5);
    await assert.rejects(verify(async (name, args) => name === 'keeper_graph_traverse'
      ? { graph: { engine: 'apache_age', paths: [] } } : invoke(name, args), payload),
    /missing from AGE readback/);
  });
  await check('actual AGE directed paths contain canonical owned revisions/provenance', async () => {
    const result = await service.traverse(owner, { entity_id: a.id, depth: 2 });
    assert.equal(result.engine, 'apache_age');
    assert(Number.isFinite(Date.parse(result.snapshot.as_of)));
    assert.deepEqual(result.paths.map(item => item.depth), [1, 2]);
    assert.deepEqual(result.paths[1].entities.map(item => item.id), [a.id, b.id, c.id]);
    assert.deepEqual(result.paths[1].relationships.map(item => item.id), [ab.id, bc.id]);
    assert.equal(result.paths[0].relationships[0].source_key, source.key);
    assert.equal(result.paths[0].relationships[0].live, false);
    const client = await pool.connect();
    try {
      await ensureAgeLoaded(client);
      await client.query('BEGIN');
      await client.query('SET LOCAL search_path=ag_catalog,public');
      const vertices = await client.query(
        `SELECT total::text FROM ag_catalog.cypher('${graphName(owner)}',
          $$MATCH (n:Entity) RETURN count(n)$$) AS (total ag_catalog.agtype)`);
      assert.equal(Number(vertices.rows[0].total), 3);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });
  await check('incoming direction, depth and predicate filters execute real Cypher', async () => {
    const incoming = await service.traverse(owner, { entity_id: c.id, direction: 'incoming', depth: 3 });
    assert.deepEqual(incoming.paths.map(item => item.depth), [1, 2]);
    assert.deepEqual(incoming.paths[1].entities.map(item => item.id), [c.id, b.id, a.id]);
    assert.equal((await service.traverse(owner, { entity_id: a.id, depth: 1 })).paths.length, 1);
    assert.equal((await service.traverse(owner, { entity_id: a.id, predicate: 'related_to' })).paths.length, 0);
    assert.equal((await service.traverse(owner, { entity_id: a.id, depth: 2, limit: 1 })).truncated, true);
  });
  await check('both directions use two bounded real AGE queries and one shared result limit', async () => {
    const reads = [];
    const observed = createKeeperExtensions({ query: (...args) => pool.query(...args),
      connect: async () => {
        const client = await pool.connect();
        return { release: () => client.release(), query: (sql, params) => {
          if (sql.includes('AS bounded_paths')) reads.push({ sql, params });
          return client.query(sql, params);
        } };
      } });
    const result = await observed.traverse(owner, { entity_id: b.id, direction: 'both', depth: 3, limit: 2 });
    assert.equal(reads.length, 2);
    assert(reads.every(read => read.params[1] === 2 && read.sql.includes('LIMIT $2')));
    assert.deepEqual(result.paths.map(path => path.direction), ['incoming', 'outgoing']);
    assert.deepEqual(result.paths.map(path => path.entities.map(entity => entity.id)), [[b.id, a.id], [b.id, c.id]]);
    assert.deepEqual(result.paths.map(path => path.relationships[0].id), [ab.id, bc.id]);
    assert.equal(result.paths.length, 2);
    assert.equal((await observed.traverse(owner, { entity_id: b.id, direction: 'both', limit: 1 })).paths.length, 1);
    assert.equal((await observed.traverse(owner, { entity_id: b.id, direction: 'both', predicate: 'related_to' })).paths.length, 0);
    await assert.rejects(observed.traverse(other, { entity_id: b.id, direction: 'both' }), /Entity not found/);
  });
  await check('a restored graph namespace mismatch fails closed without destructive automatic repair', async () => {
    const graph = graphName(owner);
    const oldSchema = 'fixture_restored_' + graph.slice(2, 30);
    const before = (await pool.query(
      'SELECT revision,source_fingerprint,last_succeeded_at FROM keeper.graph_sync_state WHERE owner=$1', [owner])).rows[0];
    let tables, sequences;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Recreate the namespace while retaining graph/label IDs, as a logical restore does.
      await client.query(`ALTER SCHEMA "${graph}" RENAME TO "${oldSchema}"`);
      await client.query(`CREATE SCHEMA "${graph}"`);
      tables = (await client.query(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE n.nspname=$1 AND c.relkind='r'`, [oldSchema])).rows;
      for (const table of tables) {
        assert.match(table.relname, /^[_A-Za-z0-9]+$/);
        await client.query(`ALTER TABLE "${oldSchema}"."${table.relname}" SET SCHEMA "${graph}"`);
      }
      sequences = (await client.query(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE n.nspname=$1 AND c.relkind='S'`, [oldSchema])).rows;
      for (const sequence of sequences) {
        assert.match(sequence.relname, /^[_A-Za-z0-9]+$/);
        await client.query(`ALTER SEQUENCE "${oldSchema}"."${sequence.relname}" SET SCHEMA "${graph}"`);
      }
      await client.query('UPDATE ag_catalog.ag_graph SET namespace=$1::regnamespace WHERE name=$1', [graph]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    try {
      const damaged = (await pool.query(
        'SELECT graphid,namespace::oid AS namespace FROM ag_catalog.ag_graph WHERE name=$1', [graph])).rows[0];
      assert.notEqual(String(damaged.graphid), String(damaged.namespace), 'The fixture must actually corrupt namespace identity');
      await assert.rejects(service.syncGraph(owner), /Keeper graph namespace identity mismatch/);
      await assert.rejects(service.traverse(owner, { entity_id: a.id, depth: 2 }), /Keeper graph namespace identity mismatch/);
      const explorer = createKeeperGraphExplorer(pool, { requireGraph: service.requireGraph });
      await assert.rejects(explorer.overview(owner), /Keeper graph namespace identity mismatch/);
      assert.deepEqual((await pool.query(
        'SELECT revision,source_fingerprint,last_succeeded_at FROM keeper.graph_sync_state WHERE owner=$1', [owner])).rows[0], before);
      assert.deepEqual((await pool.query(
        'SELECT graphid,namespace::oid AS namespace FROM ag_catalog.ag_graph WHERE name=$1', [graph])).rows[0], damaged,
      'Rejected reads/sync must not rewrite the graph catalogue');
      assert.equal((await repository.history(owner, ab.id)).length, 1);
      const retained = (await pool.query(`SELECT count(*)::int AS total FROM "${graph}"."Entity"`)).rows[0].total;
      assert.equal(retained, 3, 'Rejected operations preserve existing projection rows');
    } finally {
      // Undo only this fixture's namespace move; this is not application repair.
      const cleanup = await pool.connect();
      try {
        await cleanup.query('BEGIN');
        for (const table of tables) await cleanup.query(`ALTER TABLE "${graph}"."${table.relname}" SET SCHEMA "${oldSchema}"`);
        for (const sequence of sequences) await cleanup.query(`ALTER SEQUENCE "${graph}"."${sequence.relname}" SET SCHEMA "${oldSchema}"`);
        // Release the temporary namespace from AGE before dropping its empty schema.
        await cleanup.query('UPDATE ag_catalog.ag_graph SET namespace=$2::regnamespace WHERE name=$1', [graph, oldSchema]);
        await cleanup.query(`DROP SCHEMA "${graph}"`);
        await cleanup.query(`ALTER SCHEMA "${oldSchema}" RENAME TO "${graph}"`);
        await cleanup.query('COMMIT');
      } catch (error) {
        await cleanup.query('ROLLBACK');
        throw error;
      } finally { cleanup.release(); }
    }
    const restored = await service.traverse(owner, { entity_id: a.id, depth: 2 });
    assert.deepEqual(restored.paths[1].relationships.map(row => row.id), [ab.id, bc.id]);
  });
  await check('exact AGE observation proof is not hidden by neighborhood limits and can inspect a self-reference', async () => {
    const scope = 'fixture-proof-' + randomUUID();
    const node = await entity(scope, 'proof-node');
    const peer = await entity(scope, 'proof-peer');
    await repository.writeObservation(scope, observation(node.id, {
      id: '00000000-0000-4000-8000-000000000001',
      kind: 'relationship', target_id: peer.id, predicate: 'depends_on',
    }));
    const edge = await repository.writeObservation(scope, observation(node.id, {
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      kind: 'relationship', target_id: peer.id, predicate: 'depends_on',
    }));
    const neighborhood = await service.traverse(scope, { entity_id: node.id, limit: 1, depth: 1 });
    assert.notEqual(neighborhood.paths[0].relationships[0].id, edge.id);
    const proof = await service.traverse(scope, { entity_id: node.id, observation_id: edge.id, limit: 1 });
    assert.equal(proof.paths[0].relationships[0].id, edge.id);
    assert.equal((await service.traverse(scope, {
      entity_id: node.id, observation_id: randomUUID(),
    })).paths.length, 0, 'A nonexistent edge must not return another owned edge');
    await assert.rejects(service.traverse(scope, {
      entity_id: node.id, observation_id: edge.id, depth: 2,
    }), /requires depth 1/);
    const self = await repository.writeObservation(scope, observation(node.id, {
      kind: 'relationship', target_id: node.id, predicate: 'related_to',
    }));
    const loop = await service.traverse(scope, { entity_id: node.id, observation_id: self.id });
    assert.deepEqual(loop.paths[0].entities.map(item => item.id), [node.id, node.id]);
    const both = await service.traverse(scope, { entity_id: node.id, observation_id: self.id, direction: 'both' });
    assert.equal(both.paths.length, 1, 'the same exact self-edge is deduplicated across directions');
    assert.equal(both.paths[0].direction, 'both');
    assert(!(await service.traverse(scope, { entity_id: node.id })).paths
      .some(path => path.relationships.some(item => item.id === self.id)),
    'Normal traversals still exclude cyclic walks');
  });
  await check('graph rejects malformed/unbounded input and cross-owner path starts', async () => {
    for (const input of [
      { entity_id: 'not-uuid' }, { entity_id: a.id, depth: 4 }, { entity_id: a.id, depth: '2' },
      { entity_id: a.id, limit: 51 }, { entity_id: a.id, direction: "outgoing'; DROP GRAPH" },
      { entity_id: a.id, predicate: "x') RETURN n //" },
    ]) await assert.rejects(service.traverse(owner, input));
    await assert.rejects(service.traverse(other, { entity_id: a.id }), /Entity not found/);
    assert.equal((await service.traverse(other, { entity_id: foreign.id })).paths.length, 0);
    await assert.rejects(repository.writeObservation(owner, observation(a.id, {
      kind: 'relationship', target_id: foreign.id, predicate: 'depends_on',
    })), /Entity not found/);
  });
  await check('three-hop AGE paths are real and cyclic walks cannot repeat an entity', async () => {
    const d = await entity(owner, 'node-d');
    const cd = await repository.writeObservation(owner, observation(c.id, {
      kind: 'relationship', target_id: d.id, predicate: 'depends_on',
    }));
    const ca = await repository.writeObservation(owner, observation(c.id, {
      kind: 'relationship', target_id: a.id, predicate: 'related_to',
    }));
    const paths = await service.traverse(owner, { entity_id: a.id, depth: 3 });
    assert.deepEqual(paths.paths.map(item => item.depth), [1, 2, 3]);
    assert.deepEqual(paths.paths[2].entities.map(item => item.id), [a.id, b.id, c.id, d.id]);
    for (const path of paths.paths) assert.equal(new Set(path.entities.map(item => item.id)).size, path.entities.length);
    const incoming = await service.traverse(owner, { entity_id: d.id, direction: 'incoming', depth: 3, predicate: 'depends_on' });
    assert.equal(incoming.paths[2].entities.at(-1).id, a.id);
    const both = await service.traverse(owner, { entity_id: b.id, direction: 'both', depth: 3, predicate: 'depends_on' });
    assert.deepEqual(both.paths.map(path => [path.direction, path.depth, path.entities.at(-1).id]),
      [['incoming', 1, a.id], ['outgoing', 1, c.id], ['outgoing', 2, d.id]]);
    for (const path of both.paths) assert.equal(new Set(path.entities.map(item => item.id)).size, path.entities.length);
    for (const relation of [cd, ca]) {
      await repository.writeObservation(owner, observation(c.id, {
        id: relation.id, expected_revision: 1, kind: 'relationship',
        target_id: relation.target_id, predicate: relation.predicate,
        status: 'retracted', reason: 'Completed bounded traversal fixture',
      }));
    }
  });
  await check('correction/retraction immediately replace/remove graph edges, not stale projections', async () => {
    const corrected = await repository.writeObservation(owner, {
      ...observation(a.id), id: ab.id, expected_revision: 1, kind: 'relationship',
      target_id: b.id, predicate: 'depends_on', value: 'corrected-edge', reason: 'Source corrected edge',
    });
    const read = await service.traverse(owner, { entity_id: a.id, depth: 2 });
    assert.equal(read.paths[0].relationships[0].revision, corrected.revision);
    assert.equal(read.paths[0].relationships[0].value, 'corrected-edge');
    await repository.writeObservation(owner, {
      ...observation(b.id), id: bc.id, expected_revision: 1, kind: 'relationship',
      target_id: c.id, predicate: 'depends_on', status: 'retracted', reason: 'Source withdrew edge',
    });
    assert.deepEqual((await service.traverse(owner, { entity_id: a.id, depth: 3 })).paths.map(item => item.depth), [1]);
    await repository.writeObservation(owner, observation(a.id, {
      kind: 'relationship', target_id: c.id, predicate: 'related_to', valid_until: time(-1000),
    }));
    assert.equal((await service.traverse(owner, { entity_id: a.id })).paths.length, 1);
  });
  await check('real pgvector nearest-neighbor query joins owner and immutable provenance', async () => {
    const indexed = await service.index(owner, { observation_ids: [fact.id] });
    assert.equal(indexed.engine, 'pgvector');
    assert.equal(indexed.indexed[0].revision, 1);
    assert.match(indexed.indexed[0].content_sha256, /^[a-f0-9]{64}$/);
    await service.index(other, { observation_ids: [foreignFact.id] });
    const found = await service.search(owner, { query: 'north' });
    assert.equal(found.engine, 'pgvector');
    assert.equal(found.results.length, 1);
    assert.equal(found.results[0].id, fact.id);
    assert.equal(found.results[0].source_key, source.key);
    assert.equal(found.results[0].revision, 1);
    assert.equal(Number(found.results[0].similarity), 1);
    assert.equal(found.provenance[0].content_sha256, indexed.indexed[0].content_sha256);
    assert((await service.search(other, { query: 'north' })).results.every(row => row.owner === other));
    await assert.rejects(service.index(other, { observation_ids: [fact.id] }), /not found/);
  });
  await check('correction cannot leak old vector; new revision reindex is explicit', async () => {
    fact = await repository.writeObservation(owner, {
      ...observation(a.id), id: fact.id, expected_revision: 1, value: 'south', reason: 'Source correction',
    });
    assert.equal((await service.search(owner, { query: 'north' })).results.length, 0);
    await service.index(owner, { observation_ids: [fact.id] });
    const updated = await service.search(owner, { query: 'south' });
    assert.equal(updated.results[0].value, 'south');
    assert.equal(updated.results[0].revision, 2);
    const indexed = await pool.query('SELECT revision FROM keeper.revision_embeddings WHERE owner=$1 AND observation_id=$2 ORDER BY revision',
      [owner, fact.id]);
    assert.deepEqual(indexed.rows.map(row => row.revision), [1, 2]);
  });
  await check('cosine ordering is actual semantic vector ordering, not text matching', async () => {
    const rankingOwner = 'fixture-ranking-' + randomUUID();
    const subject = await entity(rankingOwner, 'ranking');
    const north = await repository.writeObservation(rankingOwner, observation(subject.id, { value: 'north' }));
    const south = await repository.writeObservation(rankingOwner, observation(subject.id, { value: 'south' }));
    await service.index(rankingOwner, { observation_ids: [north.id, south.id] });
    const results = await service.search(rankingOwner, { query: 'south' });
    assert.deepEqual(results.results.map(row => row.id), [south.id, north.id]);
    assert.equal(Number(results.results[0].similarity), 1);
    assert.equal(Number(results.results[1].similarity), 0);
  });
  await check('correction during embedding generation rejects stale index transaction', async () => {
    let corrected = false;
    const racing = createKeeperExtensions(pool, {
      embeddingConfig: configured,
      generateEmbedding: async () => {
        if (!corrected) {
          corrected = true;
          fact = await repository.writeObservation(owner, {
            ...observation(a.id), id: fact.id, expected_revision: fact.revision,
            value: 'newer north', reason: 'Correction while embedding was running',
          });
        }
        return [1, 0, 0];
      },
    });
    await assert.rejects(racing.index(owner, { observation_ids: [fact.id] }), /changed during embedding/);
    assert.equal((await service.search(owner, { query: 'north' })).results.length, 0);
    await service.index(owner, { observation_ids: [fact.id] });
    assert.equal((await service.search(owner, { query: 'north' })).results[0].revision, 3);
  });
  await check('independent PostgreSQL connections serialize competing revision receipts', async () => {
    const competingFact = await repository.writeObservation(owner, observation(a.id));
    const writes = [1, 2].map(value => repository.writeObservation(owner, {
      ...observation(a.id), id: competingFact.id, expected_revision: 1,
      reason: 'Competing real connection', value,
    }));
    const outcome = await Promise.allSettled(writes);
    assert.equal(outcome.filter(item => item.status === 'fulfilled').length, 1);
    assert.equal(outcome.filter(item => item.status === 'rejected').length, 1);
    assert.equal((await repository.history(owner, competingFact.id)).length, 2);
  });
  await check('model/dimension mismatch, invalid vectors and malformed requests never fallback', async () => {
    const different = createKeeperExtensions(pool, {
      embeddingConfig: { ...configured, model: 'other-model' }, generateEmbedding: embed,
    });
    assert.equal((await different.search(owner, { query: 'north' })).results.length, 0);
    for (const result of [[1, 0], [0, 0, 0], [Infinity, 0, 0]]) {
      const invalid = createKeeperExtensions(pool, { embeddingConfig: configured, generateEmbedding: async () => result });
      await assert.rejects(invalid.search(owner, { query: 'north' }));
    }
    await assert.rejects(service.search(owner, { query: 'north', limit: 13 }));
    await assert.rejects(service.search(owner, { query: '' }));
    await assert.rejects(service.index(owner, { observation_ids: [] }));
    await assert.rejects(createKeeperExtensions(pool).search(owner, { query: 'north' }), /unavailable/);
    const four = createKeeperExtensions(pool, {
      embeddingConfig: { ...configured, dimensions: 4 }, generateEmbedding: async () => [1, 0, 0, 0],
    });
    assert.equal((await four.search(owner, { query: 'north' })).results.length, 0);
  });
  await check('retraction and expired validity remove semantic results without deleting history', async () => {
    const expired = await repository.writeObservation(owner, observation(a.id, { valid_until: time(-1) }));
    await assert.rejects(service.index(owner, { observation_ids: [expired.id] }), /not found/);
    await repository.writeObservation(owner, {
      ...observation(a.id), id: fact.id, expected_revision: 3, status: 'retracted', reason: 'Withdrawn',
    });
    assert.equal((await service.search(owner, { query: 'north' })).results.length, 0);
    assert.equal((await repository.history(owner, fact.id)).length, 4);
    await assert.rejects(service.index(owner, { observation_ids: [fact.id] }), /not found/);
  });
  await check('database rejects malformed actual vector dimensions independently of client validation', async () => {
    await assert.rejects(pool.query(
      `INSERT INTO keeper.revision_embeddings(owner,observation_id,revision,embedding,embedding_model,embedding_dimensions,content_sha256)
       VALUES ($1,$2,1,'[1,0]'::public.vector,'bad-dimension',3,$3)`,
      [owner, fact.id, '0'.repeat(64)]), /check constraint/);
  });
  await check('actual AGE reconciliation pages beyond batch bounds while Explorer remains bounded', async () => {
    const bigOwner = 'fixture-large-' + randomUUID();
    await pool.query('INSERT INTO keeper.owners(owner) VALUES ($1)', [bigOwner]);
    const inserted = await pool.query(
      `INSERT INTO keeper.entities(owner,id,kind,name)
       SELECT $1,gen_random_uuid(),'service','Bound fixture '||i FROM generate_series(1,501) AS i RETURNING id`, [bigOwner]);
    const large = await service.syncGraph(bigOwner);
    assert.equal(Number(large.entity_count), 501);
    assert.equal((await service.traverse(bigOwner, { entity_id: inserted.rows[0].id })).paths.length, 0);
    const edgeOwner = 'fixture-edges-' + randomUUID();
    const left = await entity(edgeOwner, 'left');
    const right = await entity(edgeOwner, 'right');
    await pool.query(
      `INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,target_id,revision)
       SELECT $1,gen_random_uuid(),$2,'depends_on','relationship',$3,1 FROM generate_series(1,1001)`,
      [edgeOwner, left.id, right.id]);
    await pool.query(
      `INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,source_system,source_key,observed_at,valid_from)
       SELECT owner,id,1,'null'::jsonb,'asserted','fixture','bounded-edges',now()-interval '1 minute',now()-interval '1 minute'
       FROM keeper.observations WHERE owner=$1`, [edgeOwner]);
    const receipt = await service.syncGraph(edgeOwner);
    assert.equal(Number(receipt.relationship_count), 1001);
    assert.equal((await service.syncGraph(edgeOwner)).source_fingerprint, receipt.source_fingerprint);
    const explorer = createKeeperGraphExplorer(pool, { requireGraph: service.requireGraph });
    assert.equal((await explorer.overview(edgeOwner)).counts.projected.relationships, 1001);
    const neighborhood = await explorer.neighborhood(edgeOwner, { entity_id: left.id, limit: 25 });
    assert.equal(neighborhood.relationships.length, 25);
    assert.equal(neighborhood.truncated, true);
    const next = await explorer.neighborhood(edgeOwner, { entity_id: left.id, limit: 25, offset: neighborhood.next_offset });
    assert(!next.relationships.some(edge => neighborhood.relationships.some(prior => edge.observation_id === prior.observation_id)));
    assert.equal((await service.traverse(edgeOwner, { entity_id: left.id, limit: 5 })).paths.length, 5);
    const paths = await explorer.paths(edgeOwner, { start_id: left.id, end_id: right.id, depth: 3 });
    assert.equal(paths.paths.length, 50);
    assert.equal(paths.truncated, true, 'The fifty-first actual AGE path must remain the sentinel');
    const universe = await explorer.universe(edgeOwner);
    assert.equal(universe.relationships.length, 200);
    assert.equal(universe.truncated, true, 'The two-hundred-first relationship must remain the sentinel');
  });
  await check('retained communications visibility stays below five seconds with exact support/withdrawal controls', async () => {
    await runKeeperVisibilityControls(pool);
  });
  await check('real AGE paths guard retained pattern intermediate vertices before reconciliation', async () => {
    const scope = 'fixture-visible-path-' + randomUUID();
    const sourceId = randomUUID(), conversationId = randomUUID();
    await createCommunicationCorpusRepository(pool).ensureSchema();
    await pool.query(`INSERT INTO communication_sources(id,owner,account_id,source_type,provider,label,implementation,enabled,connected)
      VALUES($1::uuid,'communication:deployment',($1::uuid)::text,'whatsapp','fixture','Path fixture','fixture',false,true)`, [sourceId]);
    await pool.query(`INSERT INTO communication_conversations(id,owner,source_id,external_id)
      VALUES($1,'communication:deployment',$2,'path-fixture')`, [conversationId, sourceId]);
    const messages = (await pool.query(`INSERT INTO communication_messages
      (id,owner,source_id,conversation_id,external_id,direction,body,occurred_at,content_hash,expires_at,disappearing,provenance)
      SELECT gen_random_uuid(),'communication:deployment',$1,$2,'path-'||i,'received','',now(),'fixture',NULL,NULL,'{}'
      FROM generate_series(1,3) i RETURNING id`, [sourceId, conversationId])).rows;
    await pool.query(`INSERT INTO communication_participants(owner,message_id,role,identity)
      SELECT 'communication:deployment',id,'sender','path-address' FROM unnest($1::uuid[]) id`, [messages.map(row => row.id)]);
    await reconcileSource(pool, scope, 'communications', { nodes: [
      { key: 'pattern', name: 'Retained path pattern', kind: 'concept', category: 'pattern',
        communication_source_id: sourceId, conversation_id: conversationId, identity: 'path-address', support_threshold: 3 },
    ], edges: [] });
    const pattern = (await repository.listEntities(scope, { query: 'Retained path pattern' }))[0];
    const first = await entity(scope, 'Visible path start'), last = await entity(scope, 'Visible path end');
    for (const [from, to] of [[first.id, pattern.id], [pattern.id, last.id]]) {
      await repository.writeObservation(scope, observation(from, { kind: 'relationship', target_id: to, predicate: 'related_to' }));
    }
    await service.syncGraph(scope);
    const explorer = createKeeperGraphExplorer(pool, { requireGraph: service.requireGraph });
    const paths = () => explorer.paths(scope, { start_id: first.id, end_id: last.id, direction: 'outgoing', depth: 3 });
    assert.deepEqual((await paths()).paths[0].entities, [first.id, pattern.id, last.id]);
    for (const [withdraw, restore] of [
      ['deleted=true', 'deleted=false'],
      ["expires_at=statement_timestamp()-interval '1 second'", 'expires_at=NULL'],
    ]) {
      await pool.query(`UPDATE communication_messages SET ${withdraw} WHERE id=$1`, [messages[0].id]);
      assert.deepEqual((await paths()).paths, [], 'an under-supported intermediate pattern cannot be traversed through AGE');
      assert.deepEqual(await repository.listEntities(scope, { query: 'Retained path pattern' }), []);
      await pool.query(`UPDATE communication_messages SET ${restore} WHERE id=$1`, [messages[0].id]);
      assert.equal((await paths()).paths.length, 1, 'restored proofs need no projection refresh');
    }
    await pool.query('UPDATE communication_sources SET connected=false WHERE id=$1', [sourceId]);
    assert.deepEqual((await paths()).paths, [], 'source disconnection hides the intermediate vertex without changing AGE');
    await pool.query('UPDATE communication_sources SET connected=true WHERE id=$1', [sourceId]);
    assert.equal((await paths()).paths.length, 1, 'disabled acquisition on a connected source remains readable');
    const both = () => service.traverse(scope, { entity_id: first.id, direction: 'both', depth: 3 });
    assert.equal((await both()).paths.length, 2);
    await pool.query('UPDATE communication_messages SET deleted=true WHERE id=$1', [messages[0].id]);
    assert.deepEqual((await both()).paths, [], 'both directions retain source-backed intermediate visibility guards');
  });
  await check('graph indexes provision once for new/existing graphs before concurrent read snapshots and sync', async () => {
    const scope = 'fixture-index-' + randomUUID(), graph = graphName(scope);
    await entity(scope, 'Indexed node');
    let creates = 0;
    const indexedPool = { query: (sql, params) => pool.query(sql, params), connect: async () => {
      const client = await pool.connect();
      return { release: () => client.release(), query: async (sql, params) => {
        if (sql.startsWith('CREATE INDEX keeper_entity_id_idx')) creates++;
        return client.query(sql, params);
      } };
    } };
    const indexed = createKeeperExtensions(indexedPool);
    const explorer = createKeeperGraphExplorer(indexedPool, { requireGraph: indexed.requireGraph });
    await indexed.syncGraph(scope);
    assert.equal(creates, 1, 'New graph must be indexed inside synchronization');
    await pool.query(`DROP INDEX "${graph}".keeper_entity_id_idx`);
    const results = await Promise.all([
      explorer.search(scope, { query: 'Indexed' }), explorer.search(scope, { query: 'Indexed' }), indexed.syncGraph(scope),
    ]);
    assert.equal(creates, 2, 'Concurrent first reads and synchronization must create exactly one replacement');
    assert(results[0].results.length && results[1].results.length);
    const indexes = (await pool.query(`SELECT count(*)::int AS count FROM pg_indexes
      WHERE schemaname=$1 AND indexname='keeper_entity_id_idx'`, [graph])).rows;
    assert.equal(indexes[0].count, 1);
    await pool.query(`DROP INDEX "${graph}".keeper_entity_id_idx`);
    await pool.query(`CREATE INDEX keeper_entity_id_idx ON "${graph}"."Entity" USING btree(properties)`);
    const definition = async () => (await pool.query(`SELECT indexdef FROM pg_indexes
      WHERE schemaname=$1 AND indexname='keeper_entity_id_idx'`, [graph])).rows[0].indexdef;
    const before = await definition();
    await assert.rejects(explorer.search(scope, { query: 'Indexed' }), /index shape mismatch/);
    await assert.rejects(indexed.syncGraph(scope), /index shape mismatch/);
    assert.equal(await definition(), before, 'Wrong-shaped index must not be silently replaced or dropped');
    const missing = 'fixture-missing-' + randomUUID();
    assert.deepEqual((await explorer.search(missing, { query: 'Absent' })).results, []);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM keeper.owners WHERE owner=$1', [missing])).rows[0].count, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM ag_catalog.ag_graph WHERE name=$1',
      [graphName(missing)])).rows[0].count, 0);
  });
  await check('58 real AGE query equivalence and immediate visibility withdrawal controls', async () => {
    assert.equal(await graphReadEquivalence(pool), 58);
  });
  await check('dense real AGE paths and globally ranked Universe stay inside unchanged five-second statements', async () => {
    await denseGraphReadControls(pool);
  });
  assert(checks > 0, 'No extension acceptance controls matched');
  return checks;
}

module.exports = { runKeeperExtensionAcceptance };
