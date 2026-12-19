'use strict';

const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createKeeperExtensions, graphName } = require('../lib/keeperExtensions');
const { applyKeeperMigration, applyKeeperExtensionsMigration } = require('../migrate/keeperMigration');
const { configurationGraph, communicationGraph, eventGraph, reconcileSource, createKeeperAthenaEnrichment } = require('../lib/keeperAthenaEnrichment');
const { graphVisibility, visibleStatement } = require('../lib/keeperGraphVisibility');
const { createCommunicationCorpusRepository } = require('../lib/communicationCorpusRepository');
const { randomUUID } = require('node:crypto');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { readyIndexRow, graphReadMockControls } = require('./helpers/keeper-graph-read-controls');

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
  const legacyCorpus = { ...corpus, edges: corpus.edges.map(edge => {
    if (!['retained_in', 'participated_in'].includes(edge.predicate)) return edge;
    const legacy = { ...edge };
    delete legacy.conversation_id;
    return legacy;
  }) };
  await reconcileSource(pool, 'private', 'communications', legacyCorpus);
  assert.equal(corpus.nodes.filter(node => node.category === 'pattern').length, 0, 'participation counts are measures, not insights');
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
  const retired = await reconcileSource(pool, 'private', 'communications',
    await communicationGraph(await pool.connect(), 'communication:deployment'));
  assert.equal(retired.relationships, 0, 'bounded reconciliation also retires legacy edges without conversation metadata');
  assert.equal(retired.entities, 2, 'shared channel/address assertions are not accidentally retired by a conversation page');
}

async function discoveryControls(pool) {
  const owner = 'checkpoint-fixture', corpusOwner = 'communication:checkpoint-fixture', source = randomUUID();
  await pool.query(`INSERT INTO communication_sources(id,owner,account_id,source_type,provider,label,implementation,enabled,connected)
    VALUES($1,$2,'checkpoint-account','email','fixture','Checkpoint channel','fixture',false,true)`, [source, corpusOwner]);
  const conversations = (await pool.query(
    `INSERT INTO communication_conversations(id,owner,source_id,external_id,title)
     SELECT gen_random_uuid(),$1,$2,'thread-'||i,'Fixture thread' FROM generate_series(1,30) i RETURNING id`, [corpusOwner, source])).rows;
  for (const conversation of conversations) {
    const messages = (await pool.query(`INSERT INTO communication_messages
      (id,owner,source_id,conversation_id,external_id,direction,body,occurred_at,content_hash,provenance)
      SELECT gen_random_uuid(),$1,$2,$3::uuid,'message-'||($3::uuid)::text||'-'||i,'received','NEVER_COPY_BODY',now(),'fixture','{}'
      FROM generate_series(1,3) i RETURNING id`, [corpusOwner, source, conversation.id])).rows;
    await pool.query(`INSERT INTO communication_participants(owner,message_id,role,identity)
      SELECT $1,id,'sender','repeated-address' FROM unnest($2::uuid[]) id`, [corpusOwner, messages.map(row => row.id)]);
  }
  const settings = { sources: { configuration: false, events: false }, batchSize: 25, minSupport: 3 };
  const options = { pool, communicationOwner: corpusOwner, readDiscoverySettings: () => settings,
    readConfiguration: () => assert.fail('Excluded sources must not be acquired'), onError: () => {} };
  const first = (await createKeeperAthenaEnrichment({ ...options, isInteractiveBusy: async () => true })(owner))[1];
  assert.equal(first.discovery.checkpoint.coverage, 'partial');
  assert.equal(first.discovery.checkpoint.processed, 25);
  assert.equal(first.discovery.counts.patterns, 0);
  assert.equal(first.entities, 27);
  assert.equal((await pool.query(`SELECT count(*)::int AS count FROM keeper.operations
    WHERE owner=$1 AND result->>'source_system'='athena:consolidation'`, [owner])).rows[0].count, 0,
  'interactive work skips weekly consolidation without advancing its receipt; identity/source reconciliation still commits');
  const failedPool = { ...pool, connect: async () => {
    const client = await pool.connect();
    return { ...client, query: (sql, params) => {
      if (sql.includes('SELECT c.id FROM communication_conversations')) throw new Error('planted source page failure');
      return client.query(sql, params);
    } };
  } };
  assert.equal((await createKeeperAthenaEnrichment({ ...options, pool: failedPool })(owner))[1].status, 'failed');
  const resumed = (await createKeeperAthenaEnrichment(options)(owner))[1];
  assert.equal(resumed.discovery.checkpoint.coverage, 'complete');
  assert.equal(resumed.discovery.checkpoint.processed, 30, 'a new factory resumes the last successful persisted page, not a failed receipt');
  assert.equal(resumed.discovery.counts.patterns, 0);
  assert.equal(resumed.entities, 32, 'source totals are cumulative, not the last five-conversation page');
  assert.equal(resumed.batch.entities, 7);
  const stable = (await createKeeperAthenaEnrichment(options)(owner))[1];
  assert.equal(stable.changed_observations, 0);
  assert.equal(stable.discovery.checkpoint.processed, 25, 'completed scans restart a bounded refresh cycle');
  const disabled = await createKeeperAthenaEnrichment({ ...options, readDiscoverySettings: () => ({ enabled: false }) })(owner);
  assert(disabled.every(result => result.status === 'disabled'));
  const counts = (await pool.query(`SELECT count(*)::int AS total FROM keeper.observations o JOIN keeper.revisions r
    ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision WHERE o.owner=$1 AND r.status='asserted'`, [owner])).rows[0].total;
  assert.equal(counts, 32 + 60, 'pausing must preserve canonical evidence');
  const expired = conversations.map(row => row.id).sort()[0];
  await pool.query('UPDATE communication_messages SET deleted=true WHERE conversation_id=$1', [expired]);
  const refreshed = await reconcileSource(pool, owner, 'communications',
    await communicationGraph(await pool.connect(), corpusOwner, { batchSize: 25 }));
  assert.equal(refreshed.discovery.counts.patterns, 0);
  assert.equal(refreshed.entities, 31);
  assert.equal(refreshed.relationships, 58, 'retire only the changed conversation group; preserve the other completed page');

  await pool.query(`CREATE TABLE frost_agent_tasks(
    id uuid PRIMARY KEY,owner text,runtime_id text,agent_id text,sensitivity text);
    CREATE TABLE frost_agent_events(id bigserial PRIMARY KEY,task_id uuid REFERENCES frost_agent_tasks(id),
      event_type text,sensitivity text,created_at timestamptz,safe_summary text)`);
  const eventOwner = 'episode-fixture', tasks = [];
  for (let index = 1; index <= 6; index++) {
    const id = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    tasks.push(id);
    await pool.query(`INSERT INTO frost_agent_tasks VALUES($1,$2,'fixture-runtime','fixture-agent',$3)`,
      [id, index === 6 ? 'different-owner' : eventOwner, index === 5 ? 'work' : 'private']);
    const types = index === 4 ? ['task.started', 'task.created', 'task.completed'] : ['task.created', 'task.started', 'task.completed'];
    for (let stage = 0; stage < types.length; stage++) await pool.query(
      `INSERT INTO frost_agent_events(task_id,event_type,sensitivity,created_at,safe_summary)
       VALUES($1,$2,'private',$3,'NEVER_COPY_SUMMARY')`, [id, types[stage], new Date(Date.UTC(2026, 0, index, 0, 0, stage)).toISOString()]);
  }
  const graph = await eventGraph(await pool.connect(), eventOwner);
  assert.equal(graph.nodes.filter(node => node.category === 'episode').length, 3,
    'nearby timestamps, wrong stage order, work sensitivity and foreign task ownership do not make episodes');
  assert.equal(graph.nodes.filter(node => node.category === 'process').length, 1);
  assert.equal(graph.nodes.find(node => node.category === 'process').evidence_class, 'inferred');
  assert(!JSON.stringify(graph).includes('NEVER_COPY_SUMMARY'));
  let after = null;
  for (let index = 0; index < 3; index++) {
    const page = await eventGraph(await pool.connect(), eventOwner, { batchSize: 1, cursor: after });
    const accepted = await reconcileSource(pool, eventOwner, 'events', page);
    assert.equal(accepted.discovery.counts.episodes, index + 1);
    assert.equal(accepted.discovery.counts.processes, index === 2 ? 1 : 0,
      'process support accumulates across accepted bounded episode pages');
    after = page.checkpoint.cursor;
  }
  const receipt = await reconcileSource(pool, eventOwner, 'events', graph);
  assert.equal(receipt.discovery.counts.events, 9);
  assert.equal(receipt.discovery.counts.episodes, 3);
  assert.equal(receipt.discovery.unresolved_candidates, 1);
  assert.equal((await reconcileSource(pool, eventOwner, 'events', graph)).changed_observations, 0);
  assert.equal((await graphVisibility(await pool.connect(), eventOwner)).length, 13);
  const processId = (await pool.query(`SELECT o.entity_id FROM keeper.observations o JOIN keeper.revisions r
    ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
    WHERE o.owner=$1 AND o.predicate='source_metadata' AND r.value->>'category'='process'`, [eventOwner])).rows[0].entity_id;
  const processScope = { entityIds: [processId], observationIds: [] };
  assert.deepEqual(await graphVisibility(await pool.connect(), eventOwner, processScope), [processId],
    'scoped process visibility retains support from episodes outside the candidate set');
  await pool.query(`UPDATE frost_agent_events SET sensitivity='work' WHERE task_id=$1 AND event_type='task.completed'`, [tasks[0]]);
  assert.equal((await graphVisibility(await pool.connect(), eventOwner)).length, 10,
    'a missing admitted stage immediately hides its episode and under-supported process, before refresh');
  assert.deepEqual(await graphVisibility(await pool.connect(), eventOwner, processScope), [],
    'scoped process support is withdrawn immediately');
  const partial = await eventGraph(await pool.connect(), eventOwner, { batchSize: 1 });
  const retired = await reconcileSource(pool, eventOwner, 'events', partial);
  assert.equal(retired.discovery.counts.episodes, 2, 'partial replacement preserves unrelated accepted episodes');
  assert.equal(retired.discovery.counts.processes, 0);
}

async function pagingControls(pool) {
  const owner = 'paging-fixture';
  await pool.query('INSERT INTO keeper.owners(owner) VALUES($1)', [owner]);
  const inserted = await pool.query(`INSERT INTO keeper.entities(owner,id,kind,name)
    SELECT $1,gen_random_uuid(),'service','Fixture '||i FROM generate_series(1,1201) i RETURNING id`, [owner]);
  await pool.query(`INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,target_id,revision)
    SELECT $1,gen_random_uuid(),CASE WHEN i=1201 THEN $3::uuid ELSE $2::uuid END,
      'depends_on','relationship',CASE WHEN i=1201 THEN $2::uuid ELSE $3::uuid END,1 FROM generate_series(1,1201) i`,
  [owner, inserted.rows[0].id, inserted.rows[1].id]);
  await pool.query(`INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,source_system,source_key,observed_at,valid_from)
    SELECT owner,id,1,'null','asserted','fixture','fixture',now(),now() FROM keeper.observations WHERE owner=$1`, [owner]);
  let entities = [], relations = [], fail = false, mismatch = false, graphWrites = 0;
  const directionalReads = [];
  let failOutgoing = false, foreignPath = false;
  const legacyVertices = [{ native_id: '1', entity_id: inserted.rows[0].id, source_system: 'external-fixture' },
    { native_id: '2', entity_id: randomUUID(), source_system: 'external-fixture' },
    ...Array.from({ length: 301 }, (_, index) => ({ native_id: String(index + 3),
      entity_id: randomUUID(), source_system: 'athena:communications' }))];
  const query = async (sql, params) => {
    if (sql.includes('FROM pg_extension')) return { rows: [{ extname: 'age', nspname: 'ag_catalog' }] };
    if (sql.includes("to_regclass('keeper.revision_embeddings')")) return { rows: [{ vectors: false }] };
    if (sql.includes('FROM pg_settings')) return { rows: [{ loaded: true }] };
    if (sql.includes('FROM ag_catalog.ag_graph')) return { rows: [{ graphid: 1, namespace_oid: mismatch ? 2 : 1, namespace_name: graphName(owner) }] };
    if (sql.includes('FROM pg_class index_relation')) return { rows: [readyIndexRow(graphName(owner))] };
    if (sql.includes('AS bounded_paths')) {
      const payload = JSON.parse(params[0]);
      const incoming = sql.includes('<-[r0:Relation]-');
      directionalReads.push({ sql, params, incoming });
      assert.equal(payload.owner, owner);
      assert.equal(payload.limit, params[1]);
      assert(sql.includes('ORDER BY depth,entity_ids,observation_ids LIMIT $2'));
      assert.equal((sql.match(/UNION ALL/g) || []).length, payload.observation ? 0 : 2);
      assert(sql.includes("r0.projection_source='keeper'") && sql.includes('n0.owner=$owner'));
      assert(sql.includes('$visibleCommunicationIds') && sql.includes('$predicate') && sql.includes('$observation'));
      if (!incoming && failOutgoing) throw new Error('planted outgoing traversal failure');
      if (foreignPath) return { rows: [{ depth: 1, entity_ids: [payload.start, randomUUID()],
        observation_ids: [randomUUID()] }] };
      const selected = await pool.query(`SELECT id,entity_id,target_id FROM keeper.observations
        WHERE owner=$1 AND ${incoming ? 'target_id' : 'entity_id'}=$2
          AND ($4::uuid IS NULL OR id=$4) AND ($5::text IS NULL OR predicate=$5)
        ORDER BY id LIMIT $3`, [owner, payload.start, params[1], payload.observation, payload.predicate]);
      return { rows: selected.rows.map(row => ({ depth: 1,
        entity_ids: [payload.start, incoming ? row.entity_id : row.target_id], observation_ids: [row.id] })) };
    }
    if (sql.includes('ag_catalog.cypher')) {
      graphWrites++;
      const payload = JSON.parse(params[0]);
      if (sql.includes('RETURN id(n) AS native_id')) {
        assert(sql.includes('coalesce(n.stale,false)=false'));
        assert(sql.includes('id(n)>toInteger($cursor)'));
        assert(sql.includes('n.owner=$owner'));
        return { rows: legacyVertices.filter(row => !row.stale && Number(row.native_id) > Number(payload.cursor || 0))
          .slice(0, 250).map(row => ({ native_id: row.native_id, entity_id: JSON.stringify(row.entity_id),
            source_system: JSON.stringify(row.source_system), projection_source: 'null' })) };
      }
      if (payload.retired) {
        assert(!payload.retired.includes('1'), 'an active/unrelated canonical entity is not retired');
        assert(!payload.retired.includes('2'), 'an unproven external orphan is retained');
        if (sql.includes('SET n.projection_source')) {
          for (const row of legacyVertices) if (payload.retired.includes(row.native_id)) row.stale = true;
        } else assert(sql.includes('r.observation_id IN $retiredObservations'), 'unrelated incident edges are not marked stale');
      }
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
  assert(relations.every(row => row.evidence_class === 'unknown'), 'unclassified canonical evidence must not be presented as confirmed');
  assert.equal(legacyVertices.filter(row => row.stale).length, 248);
  entities = []; relations = [];
  assert.equal((await fixture.syncGraph(owner)).source_fingerprint, receipt.source_fingerprint);
  assert.equal(legacyVertices.filter(row => row.stale).length, 301,
    'the next bounded page retires later proven legacy orphans despite earlier protected vertices');
  assert(legacyVertices.slice(0, 2).every(row => !row.stale), 'unrelated vertices remain active');
  const both = await fixture.traverse(owner, { entity_id: inserted.rows[0].id, direction: 'both', depth: 3, limit: 2 });
  assert.equal(directionalReads.length, 2, 'both performs exactly two bounded directional reads');
  assert.deepEqual(both.paths.map(path => path.direction), ['incoming', 'outgoing']);
  assert.equal(both.paths.length, 2, 'the limit is shared across directions');
  assert.equal(both.truncated, true, 'bounded output must not imply complete dependency coverage');
  assert(both.paths.every(path => path.entities[0].id === inserted.rows[0].id
    && path.entities[1].id === inserted.rows[1].id && path.relationships[0].source_system === 'fixture'));
  const empty = await fixture.traverse(owner, { entity_id: inserted.rows[0].id, direction: 'both', depth: 3, predicate: 'related_to' });
  assert.deepEqual(empty.paths, []);
  assert.equal(empty.truncated, false);
  const one = await fixture.traverse(owner, { entity_id: inserted.rows[0].id, direction: 'both', depth: 3, limit: 1 });
  assert.equal(one.paths.length, 1);
  assert.equal(one.truncated, true);
  const maximum = await fixture.traverse(owner, { entity_id: inserted.rows[0].id, direction: 'both', depth: 3, limit: 50 });
  assert.equal(maximum.paths.length, 50, 'fifty is one global cap, not fifty paths per side');
  assert.equal(maximum.truncated, true);
  assert(directionalReads.slice(-2).every(read => read.params[1] === 50));
  failOutgoing = true;
  await assert.rejects(fixture.traverse(owner, { entity_id: inserted.rows[0].id, direction: 'both', depth: 3 }),
    /planted outgoing traversal failure/, 'a failed side must not become a successful partial result');
  failOutgoing = false;
  foreignPath = true;
  await assert.rejects(fixture.traverse(owner, { entity_id: inserted.rows[0].id, direction: 'both', depth: 3 }),
    /outside the authorized canonical snapshot/);
  foreignPath = false;
  fail = true;
  await assert.rejects(fixture.syncGraph(owner), /planted AGE write failure/);
  const retained = (await pool.query('SELECT revision,last_succeeded_at FROM keeper.graph_sync_state WHERE owner=$1', [owner])).rows[0];
  assert.equal(retained.revision, receipt.revision);
  mismatch = true;
  const writesBefore = graphWrites;
  await assert.rejects(fixture.syncGraph(owner), /Keeper graph namespace identity mismatch/);
  await assert.rejects(fixture.traverse(owner, { entity_id: inserted.rows[0].id }), /Keeper graph namespace identity mismatch/);
  assert.equal(graphWrites, writesBefore, 'a namespace mismatch must reject before any AGE mutation or automatic repair');
  assert.deepEqual((await pool.query('SELECT revision,last_succeeded_at FROM keeper.graph_sync_state WHERE owner=$1', [owner])).rows[0], retained);
}

async function main() {
  if (process.argv.includes('--staging-postgres')) {
    await require('./helpers/keeper-staging-postgres').runKeeperStagingPostgres();
    return;
  }
  if (process.argv.includes('--postgres')) {
    if (process.env.KEEPER_TEST_ALLOW_DISPOSABLE !== 'yes' || !process.env.KEEPER_TEST_DATABASE_URL) {
      throw new Error('Real extension acceptance requires KEEPER_TEST_ALLOW_DISPOSABLE=yes and KEEPER_TEST_DATABASE_URL for a keeper_test_* disposable database');
    }
    await graphReadMockControls();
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
    await require('./helpers/keeper-index-controls').keeperIndexControls(pool);
    console.log('Keeper embedding reconciliation: bounded current coverage, provenance, partial progress, busy/budget deferral and race rejection passed with instrumented vectors, not pgvector acceptance.');
    await enrichmentControls(pool);
    await discoveryControls(pool);
    await pagingControls(pool);
    await require('./helpers/keeper-visibility-controls').runKeeperVisibilityControls(pool);
    console.log('Keeper enrichment: durable bounded checkpoints, source failures, repeated patterns, linked episodes/process candidates, immutable retirement and read-time source guards passed.');
    console.log('Keeper pagination: 1201 entities/1201 relationships, finite batches and failed-checkpoint rollback passed with instrumented AGE writes, not engine acceptance.');
  } finally {
    await db.close();
  }
}

main().catch(error => {
  console.error(`Keeper extension acceptance failed: ${error.stack || error.message}`);
  process.exitCode = 1;
});
