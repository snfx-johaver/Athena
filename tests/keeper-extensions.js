'use strict';

const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createKeeperExtensions, graphName } = require('../lib/keeperExtensions');
const { applyKeeperMigration, applyKeeperExtensionsMigration } = require('../migrate/keeperMigration');
const { configurationGraph, communicationGraph, reconcileSource, createKeeperAthenaEnrichment } = require('../lib/keeperAthenaEnrichment');
const { graphVisibility, visibleStatement } = require('../lib/keeperGraphVisibility');
const { createCommunicationCorpusRepository } = require('../lib/communicationCorpusRepository');
const { randomUUID } = require('node:crypto');
const { createKeeperRepository } = require('../migrate/keeperRepository');

async function enrichmentControls(pool) {
  const graph = configurationGraph({
    selection: { modules: { architecture: { installed: true }, 'home-automation': { installed: true } } },
    sections: [{ id: 'grid', label: 'Grid', template: 'architecture' }],
    instance: { system: { nodes: [{ id: 'database', label: 'Database', layer: 'data', token: 'NEVER_COPY_SECRET' }], edges: [] } },
    integrations: { mcpServers: [{ id: 'fixture', name: 'Fixture MCP', enabled: true, token: 'NEVER_COPY_SECRET', url: 'https://private.invalid' }] },
    widgets: { homeAssistantMapping: { badges: [{ entity: 'sensor.fixture', name: 'Fixture sensor' }] } },
  });
  assert(!JSON.stringify(graph).includes('NEVER_COPY_SECRET'));
  assert(!JSON.stringify(graph).includes('private.invalid'));
  assert(graph.nodes.some(node => node.name === 'Grid'));
  assert(graph.nodes.some(node => node.category === 'mapped_home_entity'));
  const first = await reconcileSource(pool, 'private', 'configuration', graph);
  assert(first.changed_observations > 0);
  const again = await reconcileSource(pool, 'private', 'configuration', graph);
  assert.equal(again.changed_observations, 0);
  const withdrawn = await reconcileSource(pool, 'private', 'configuration', { nodes: [], edges: [] });
  assert.equal(withdrawn.changed_observations, first.changed_observations);
  assert.equal((await reconcileSource(pool, 'private', 'configuration', graph)).changed_observations, first.changed_observations,
    'restoring an earlier fingerprint must restore assertions, not reuse an obsolete receipt');

  await createCommunicationCorpusRepository(pool).ensureSchema();
  const source = randomUUID(), conversation = randomUUID(), singleton = randomUUID();
  await pool.query(`INSERT INTO communication_sources(id,owner,account_id,source_type,provider,label,implementation,enabled,connected)
    VALUES($1,'communication:deployment','fixture-account','whatsapp','fixture','Fixture channel','fixture',false,true)`, [source]);
  for (const id of [conversation, singleton]) await pool.query(
    `INSERT INTO communication_conversations(id,owner,source_id,external_id,title)
     VALUES($1,'communication:deployment',$2,$3,'Retained conversation')`, [id, source, id]);
  for (let index = 0; index < 4; index++) {
    const message = randomUUID();
    await pool.query(`INSERT INTO communication_messages
      (id,owner,source_id,conversation_id,external_id,direction,body,occurred_at,content_hash,expires_at,disappearing,provenance)
      VALUES($1,'communication:deployment',$2,$3,$4,'received','NEVER_COPY_BODY',now(),'fixture',NULL,NULL,'{}')`,
    [message, source, index === 3 ? singleton : conversation, message]);
    await pool.query(`INSERT INTO communication_participants(owner,message_id,role,identity)
      VALUES('communication:deployment',$1,'sender','fixture-address')`, [message]);
  }
  const corpus = await communicationGraph(await pool.connect(), 'communication:deployment');
  assert.equal(corpus.nodes.filter(node => node.category === 'conversation').length, 1, 'singletons are not useful graph threads');
  assert.equal(corpus.nodes.filter(node => node.category === 'communication_address').length, 1);
  assert(!JSON.stringify(corpus).includes('NEVER_COPY_BODY'));
  assert.equal(corpus.edges.find(edge => edge.predicate === 'retained_in').unknown_retention_count, 3,
    'unknown provider retention stays unknown, not false');
  assert.equal((await communicationGraph(await pool.connect(), 'other-owner')).nodes.length, 0);
  await reconcileSource(pool, 'private', 'communications', corpus);
  assert.equal((await graphVisibility(await pool.connect(), 'private')).length, 3);
  const repository = createKeeperRepository(pool);
  const conversationEntity = (await repository.listEntities('private', { query: 'Retained conversation' }))[0];
  assert(conversationEntity);
  const conversationObservation = (await repository.listObservations('private', { entity_id: conversationEntity.id }))[0];
  await pool.query('UPDATE communication_sources SET connected=false WHERE id=$1', [source]);
  assert.deepEqual(await graphVisibility(await pool.connect(), 'private'), [], 'disconnection hides source evidence before periodic reconciliation');
  assert.deepEqual(await repository.listEntities('private', { query: 'Retained conversation' }), []);
  assert.deepEqual(await repository.listObservations('private', { entity_id: conversationEntity.id }), []);
  assert.deepEqual(await repository.history('private', conversationObservation.id), []);
  await pool.query('UPDATE communication_sources SET connected=true WHERE id=$1', [source]);
  await pool.query('UPDATE communication_messages SET deleted=true WHERE conversation_id=$1', [conversation]);
  const visible = await graphVisibility(await pool.connect(), 'private');
  assert.equal(visible.length, 2, 'purged conversation is hidden; address still has independently retained singleton evidence');
  const guarded = visibleStatement('MATCH (n0:Entity)-[r0:Relation]->(n1:Entity) WHERE n0.owner=$owner AND r0.owner=$owner AND n1.owner=$owner RETURN n0');
  assert(guarded.includes('n0.entity_id IN $visibleCommunicationIds'));
  assert(guarded.includes('n1.entity_id IN $visibleCommunicationIds'));
  assert(!guarded.includes('r0.entity_id'));
  const errors = [];
  const enrich = createKeeperAthenaEnrichment({ pool, readConfiguration: async () => { throw new Error('fixture'); },
    onError: (error, context) => errors.push(context) });
  const failures = await enrich('private');
  assert.equal(failures[0].status, 'failed');
  assert.equal(failures[1].status, 'unavailable');
  assert.equal(errors.length, 1);
  assert.equal((await pool.query(`SELECT count(*)::int AS total FROM keeper.observations o JOIN keeper.revisions r
    ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
    WHERE o.owner='private' AND r.status='asserted'`)).rows[0].total,
    first.changed_observations + corpus.nodes.length + corpus.edges.length, 'a source failure never retracts its last accepted evidence');
}

async function pagingControls(pool) {
  const owner = 'paging-fixture';
  await pool.query('INSERT INTO keeper.owners(owner) VALUES($1)', [owner]);
  const inserted = await pool.query(`INSERT INTO keeper.entities(owner,id,kind,name)
    SELECT $1,gen_random_uuid(),'service','Fixture '||i FROM generate_series(1,1201) i RETURNING id`, [owner]);
  await pool.query(`INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,target_id,revision)
    SELECT $1,gen_random_uuid(),$2,'depends_on','relationship',$3,1 FROM generate_series(1,1201)`,
  [owner, inserted.rows[0].id, inserted.rows[1].id]);
  await pool.query(`INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,source_system,source_key,observed_at,valid_from)
    SELECT owner,id,1,'null','asserted','fixture','fixture',now(),now() FROM keeper.observations WHERE owner=$1`, [owner]);
  let entities = [], relations = [], fail = false;
  const query = async (sql, params) => {
    if (sql.includes('FROM pg_extension')) return { rows: [{ extname: 'age', nspname: 'ag_catalog' }] };
    if (sql.includes("to_regclass('keeper.revision_embeddings')")) return { rows: [{ vectors: false }] };
    if (sql.includes('FROM pg_settings')) return { rows: [{ loaded: true }] };
    if (sql.includes('FROM ag_catalog.ag_graph')) return { rows: [{ graphid: 1, namespace_oid: 1, namespace_name: graphName(owner) }] };
    if (sql.includes('ag_catalog.cypher')) {
      const payload = JSON.parse(params[0]);
      if (payload.entities) { assert(payload.entities.length <= 500); entities.push(...payload.entities); }
      if (payload.relations) {
        assert(payload.relations.length <= 1000);
        if (fail) throw new Error('planted AGE write failure');
        relations.push(...payload.relations);
      }
      return { rows: [{ updated: String(payload.entities?.length || payload.relations?.length || 0) }] };
    }
    return pool.query(sql, params);
  };
  const fixture = createKeeperExtensions({ query, connect: async () => ({ query, release() {} }) });
  const receipt = await fixture.syncGraph(owner);
  assert.equal(Number(receipt.entity_count), 1201);
  assert.equal(Number(receipt.relationship_count), 1201);
  assert.equal(new Set(entities.map(row => row.entity_id)).size, 1201);
  assert.equal(new Set(relations.map(row => row.observation_id)).size, 1201);
  entities = []; relations = [];
  assert.equal((await fixture.syncGraph(owner)).source_fingerprint, receipt.source_fingerprint);
  fail = true;
  await assert.rejects(fixture.syncGraph(owner), /planted AGE write failure/);
  const retained = (await pool.query('SELECT revision,last_succeeded_at FROM keeper.graph_sync_state WHERE owner=$1', [owner])).rows[0];
  assert.equal(retained.revision, receipt.revision);
}

async function main() {
  if (process.argv.includes('--postgres')) {
    if (process.env.KEEPER_TEST_ALLOW_DISPOSABLE !== 'yes' || !process.env.KEEPER_TEST_DATABASE_URL) {
      throw new Error('Real extension acceptance requires KEEPER_TEST_ALLOW_DISPOSABLE=yes and KEEPER_TEST_DATABASE_URL for a keeper_test_* disposable database');
    }
    const pool = new Pool({
      connectionString: process.env.KEEPER_TEST_DATABASE_URL,
      max: 4, connectionTimeoutMillis: 5000, idleTimeoutMillis: 1000,
    });
    try {
      const { runKeeperExtensionAcceptance } = require('./helpers/keeper-extension-acceptance');
      const checks = await runKeeperExtensionAcceptance(pool);
      console.log(`Keeper real extension acceptance: ${checks} checks passed; fixture embeddings, not live provider acceptance.`);
    } finally {
      await pool.end();
    }
    return;
  }
  const { PGlite } = require('@electric-sql/pglite');
  const db = new PGlite();
  await db.waitReady;
  const query = (sql, params) => params === undefined
    ? db.exec(sql).then(results => results.at(-1)) : db.query(sql, params);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  try {
    await applyKeeperMigration(pool);
    const extensions = createKeeperExtensions(pool);
    const unavailable = await extensions.capabilities();
    assert.equal(unavailable.ontology.available, true);
    assert.equal(unavailable.graph.available, false);
    assert.equal(unavailable.semantic.available, false);
    await assert.rejects(applyKeeperExtensionsMigration(pool), /operator-installed/);
    const id = '00000000-0000-4000-8000-000000000001';
    await assert.rejects(extensions.traverse('fixture', { entity_id: id }), /graph unavailable/);
    await assert.rejects(extensions.syncGraph('fixture'), /graph unavailable/);
    await assert.rejects(extensions.index('fixture', { observation_ids: [id] }), /semantic unavailable/);
    await assert.rejects(extensions.search('fixture', { query: 'fixture' }), /semantic unavailable/);
    assert.notEqual(graphName('fixture'), graphName('another-fixture'));
    assert.match(graphName('quote\'; DROP GRAPH --'), /^k_[a-f0-9]{60}$/);
    assert.equal((await db.query('SELECT count(*)::int AS total FROM keeper.entities')).rows[0].total, 0);
    console.log('Keeper extension-negative controls: missing AGE/pgvector explicitly fail; no graph/semantic acceptance claimed by PGlite.');
    console.log('Run npm run test:keeper:postgres with explicit disposable DB configuration for real extension acceptance.');
    await enrichmentControls(pool);
    await pagingControls(pool);
    console.log('Keeper enrichment: idempotency, retirement/reappearance, source failures, metadata redaction and read-time retention controls passed.');
    console.log('Keeper pagination: 1201 entities/1201 relationships, finite batches and failed-checkpoint rollback passed with instrumented AGE writes, not engine acceptance.');
  } finally {
    await db.close();
  }
}

main().catch(error => {
  console.error(`Keeper extension acceptance failed: ${error.message}`);
  process.exitCode = 1;
});
