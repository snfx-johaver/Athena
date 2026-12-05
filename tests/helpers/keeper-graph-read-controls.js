'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createKeeperExtensions, ensureAgeLoaded, graphName } = require('../../lib/keeperExtensions');
const { createKeeperGraphExplorer } = require('../../lib/keeperGraphExplorer');
const { visibleStatement } = require('../../lib/keeperGraphVisibility');
const { createCommunicationCorpusRepository } = require('../../lib/communicationCorpusRepository');
const { denseGraphFixture, seedDenseCanonical, seedDenseAge } = require('./keeper-dense-graph-fixture');

function readyIndexRow(graph) {
  return { indisvalid: true, indisready: true, indislive: true, indisunique: false, indnkeyatts: 1, indnatts: 1,
    unfiltered: true, keys: '0', options: 0, table_schema: graph, table_name: 'Entity', method: 'btree',
    opclass_schema: 'ag_catalog', opclass: 'agtype_ops_btree',
    expression: `agtype_access_operator(VARIADIC ARRAY[properties, '"entity_id"'::agtype])` };
}

async function graphReadMockControls() {
  const owner = 'index-fixture', graph = graphName(owner), trace = [];
  let present = true, owned = true, index = null, failure = false, enabled = true, connects = 0;
  let identityReceipt = null;
  const query = async (sql, params) => {
    trace.push(sql);
    if (sql.includes('FROM pg_settings')) return { rows: [{ loaded: true }] };
    if (sql.includes('FROM ag_catalog.ag_graph')) {
      return { rows: present ? [{ graphid: 1, namespace_oid: 1, namespace_name: graph }] : [] };
    }
    if (sql.includes('FROM pg_class index_relation')) return { rows: index ? [index] : [] };
    if (sql.includes('FROM keeper.owners') && sql.includes('FOR UPDATE')) return { rows: owned ? [{ owner }] : [] };
    if (sql.startsWith('CREATE INDEX keeper_entity_id_idx')) {
      if (failure) throw new Error('planted index permission failure');
      index = readyIndexRow(graph);
    }
    if (sql.includes('to_regclass')) return { rows: [{ present: null }] };
    if (sql.includes('AS legacy_participation')) return { rows: [{ entities: 0, relationships: 0, legacy_participation: 0 }] };
    if (sql.includes('SELECT DISTINCT ON (result')) return { rows: identityReceipt ? [{ result: identityReceipt }] : [] };
    return { rows: [] };
  };
  const explorer = createKeeperGraphExplorer({ connect: async () => { connects++; return { query, release() {} }; } }, {
    requireGraph: async () => { if (!enabled) throw new Error('graph unavailable'); },
  });
  const read = () => explorer.search(owner, { query: 'fixture' });
  await read();
  assert.equal(trace.filter(sql => sql.startsWith('CREATE INDEX')).length, 1);
  const snapshot = trace.indexOf('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert(trace.indexOf('COMMIT') < snapshot, 'Preparation must commit before the authority snapshot');
  assert(trace.findIndex(sql => sql.startsWith('CREATE INDEX')) < snapshot);
  trace.length = 0;
  await read();
  assert(!trace.some(sql => sql.startsWith('CREATE INDEX') || sql.includes('FOR UPDATE')));
  index = null;
  trace.length = 0;
  await read();
  assert.equal(trace.filter(sql => sql.startsWith('CREATE INDEX')).length, 1, 'No permanent readiness cache');
  for (const bad of [{ indisunique: true }, { unfiltered: false }, { indisvalid: false },
    { expression: 'properties' }, { table_name: 'Relation' }, { indnatts: 2 }]) {
    index = { ...readyIndexRow(graph), ...bad };
    trace.length = 0;
    await assert.rejects(read(), /index shape mismatch/);
    assert(!trace.some(sql => sql.startsWith('CREATE INDEX') || sql.includes('REPEATABLE READ')));
    assert.equal(trace.at(-1), 'ROLLBACK');
  }
  index = null; failure = true;
  trace.length = 0;
  await assert.rejects(read(), /planted index permission failure/);
  assert(!trace.some(sql => sql.includes('REPEATABLE READ')));
  assert.equal(trace.at(-1), 'ROLLBACK');
  failure = false; owned = false;
  trace.length = 0;
  await assert.rejects(read(), /graph owner unavailable/);
  assert(!trace.some(sql => sql.startsWith('CREATE INDEX') || sql.includes('REPEATABLE READ')));
  present = false;
  trace.length = 0;
  assert.deepEqual((await read()).results, []);
  assert(!trace.some(sql => /INSERT|CREATE|FOR UPDATE/.test(sql)), 'Missing owners/graphs must stay absent');
  enabled = false;
  const before = connects;
  await assert.rejects(read(), /graph unavailable/);
  assert.equal(connects, before, 'Unavailable AGE must fail before preparation');
  enabled = true; present = true; owned = true; index = readyIndexRow(graph);
  trace.length = 0;
  await explorer.paths(owner, { start_id: randomUUID(), end_id: randomUUID(), depth: 3, direction: 'incoming', predicate: 'related_to' });
  const hops = trace.filter(sql => sql.includes('AS node0'));
  assert.equal(hops.length, 3);
  for (const [offset, sql] of hops.entries()) {
    assert(sql.includes(`n0.entity_id=$start AND n${offset + 1}.entity_id=$end`));
    assert.equal((sql.match(/visibleCommunicationIds/g) || []).length, 2 * offset + 3,
      'each vertex and content relationship retains its visibility guard');
    assert(sql.includes('<-[r0:Relation]-') && sql.includes('($predicate IS NULL OR r0.predicate=$predicate)'));
  }
  trace.length = 0;
  await explorer.universe(owner);
  const degree = trace.find(sql => sql.startsWith('WITH eligible AS MATERIALIZED'));
  assert(degree && degree.includes('degrees AS MATERIALIZED') && degree.includes('LEFT JOIN degrees'));
  assert(degree.includes('MATCH (n:Entity)-[r:Relation]-()'));
  assert.equal((degree.match(/LIMIT /g) || []).length, 1, 'No limit before relevance ranking');
  assert(degree.includes('PARTITION BY e.type') && degree.includes('projection_relevance::text'),
    'the bounded Universe ranks by relevance and balances domains before degree');
  identityReceipt = { source_system: 'athena:identity-reconciliation', status: 'current',
    coverage: 'partial', evaluated: 250, unique_matches: 250, ambiguous_matches: 0, unresolved: 0 };
  assert.equal((await explorer.health(owner)).findings.find(row => row.key === 'identity_reconciliation').status, 'concern',
    'a fully matched page cannot make partial identity-sweep coverage healthy');
  identityReceipt = { ...identityReceipt, coverage: 'complete' };
  assert.equal((await explorer.health(owner)).findings.find(row => row.key === 'identity_reconciliation').status, 'measured');
  return degree;
}

function observedPool(pool, statements, legacy = false) {
  return { query: (sql, params) => pool.query(sql, params), connect: async () => {
    const client = await pool.connect();
    return { release: () => client.release(), query: async (sql, params) => {
      if (legacy && sql.startsWith('WITH eligible AS MATERIALIZED')) {
        const graph = /ag_catalog\.cypher\('([^']+)'/.exec(sql)[1];
        const statement = visibleStatement(`MATCH (n:Entity) WHERE n.owner=$owner
          AND ($includeStale=true OR coalesce(n.stale,false)=false)
          AND ($type IS NULL OR coalesce(n.category,n.concept)=$type)
          AND ($source IS NULL OR coalesce(n.source_system,'unknown')=$source)
          OPTIONAL MATCH (n)-[r:Relation]-() WHERE r.owner=$owner AND coalesce(r.stale,false)=false
          RETURN n.entity_id AS id,n.name AS name,coalesce(n.category,n.concept) AS type,n.stale AS stale,count(r) AS degree,
            n.source_system AS source_system,n.evidence_class AS evidence_class,n.observed_at AS observed_at,n.created_at AS created_at
          ORDER BY degree DESC,n.entity_id LIMIT $limit`);
        const fields = ['id', 'name', 'type', 'stale', 'degree', 'source_system', 'evidence_class', 'observed_at', 'created_at'];
        sql = `SELECT ${fields.join(',')} FROM ag_catalog.cypher('${graph}', $keeper$${statement}$keeper$,
          $1::ag_catalog.agtype) AS (${fields.map(name => `${name} ag_catalog.agtype`).join(',')})`;
        params = [JSON.stringify({ ...JSON.parse(params[0]), limit: params[1] })];
      } else if (legacy && sql.includes('AS node0')) {
        const original = sql;
        sql = sql.replace(/ WHERE n0\.entity_id=\$start AND n[1-3]\.entity_id=\$end AND /, ' WHERE ');
        assert.notEqual(sql, original, 'Legacy control must actually remove the redundant endpoint predicates');
      }
      if (sql.startsWith('WITH eligible AS MATERIALIZED') || sql.includes('AS node0')) statements.push({ sql, params });
      return client.query(sql, params);
    } };
  } };
}

async function smallFixture(pool) {
  const owner = 'graph-small-' + randomUUID(), source = randomUUID(), conversation = randomUUID();
  await createCommunicationCorpusRepository(pool).ensureSchema();
  const nodes = [['a', 'service'], ['b', 'service'], ['c', 'service'], ['retained', 'concept'], ['hidden', 'concept'],
    ['stale', 'service'], ['orphan-a', 'service'], ['orphan-b', 'service'], ['foreign', 'service']]
    .map(([key, kind]) => ({ id: randomUUID(), key, name: key, kind,
      source_system: ['retained', 'hidden'].includes(key) ? 'athena:communications' : 'athena:configuration' }));
  const byKey = Object.fromEntries(nodes.map(row => [row.key, row])), edges = [];
  function edge(from, to, options = {}) {
    edges.push({ id: randomUUID(), from: byKey[from].id, to: byKey[to].id, predicate: 'related_to', ...options });
  }
  edge('a', 'b'); edge('a', 'b'); edge('b', 'a'); edge('a', 'c', { predicate: 'depends_on' }); edge('c', 'b');
  edge('c', 'b', { predicate: 'depends_on' });
  for (const via of ['retained', 'hidden', 'stale', 'foreign']) { edge('a', via); edge(via, 'b'); }
  edge('a', 'a'); edge('b', 'orphan-a', { stale: true }); edge('a', 'c', { foreign: true });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO communication_sources(id,owner,account_id,source_type,provider,label,implementation,enabled,connected)
      VALUES($1::uuid,'communication:deployment',($1::uuid)::text,'whatsapp','fixture','Small fixture','fixture',false,true)`, [source]);
    await client.query(`INSERT INTO communication_conversations(id,owner,source_id,external_id)
      VALUES($1,'communication:deployment',$2,'small-thread')`, [conversation, source]);
    const messages = (await client.query(`INSERT INTO communication_messages
      (id,owner,source_id,conversation_id,external_id,direction,body,occurred_at,content_hash,expires_at,disappearing,provenance)
      SELECT gen_random_uuid(),'communication:deployment',$1,$2,'small-'||i,'received','',now(),'fixture',NULL,NULL,'{}'
      FROM generate_series(1,3) i RETURNING id`, [source, conversation])).rows;
    await client.query(`INSERT INTO communication_participants(owner,message_id,role,identity)
      SELECT 'communication:deployment',id,'sender','small-address' FROM unnest($1::uuid[]) id`, [messages.map(row => row.id)]);
    await client.query('INSERT INTO keeper.owners(owner) VALUES($1)', [owner]);
    await client.query(`INSERT INTO keeper.entities(owner,id,kind,name)
      SELECT $1,id,kind,name FROM jsonb_to_recordset($2::jsonb) AS node(id uuid,kind text,name text)`, [owner, JSON.stringify(nodes)]);
    const metadata = nodes.map(row => ({ id: randomUUID(), entity_id: row.id, source_system: row.source_system, source_key: row.key,
      value: { category: ['retained', 'hidden'].includes(row.key) ? 'pattern' : row.kind, communication_source_id: source,
        conversation_id: conversation, support_threshold: 3, identity: row.key === 'hidden' ? 'unsupported-address' : 'small-address' } }));
    await client.query(`INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,revision)
      SELECT $1,id,entity_id,'source_metadata','fact',1
      FROM jsonb_to_recordset($2::jsonb) AS fact(id uuid,entity_id uuid)`, [owner, JSON.stringify(metadata)]);
    await client.query(`INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,source_system,source_key,observed_at,valid_from)
      SELECT $1,id,1,value,'asserted',source_system,source_key,now(),now()
      FROM jsonb_to_recordset($2::jsonb) AS fact(id uuid,value jsonb,source_system text,source_key text)`, [owner, JSON.stringify(metadata)]);
    await ensureAgeLoaded(client);
    await client.query('SET LOCAL search_path=ag_catalog,keeper,public');
    const graph = graphName(owner), native = new Map();
    await client.query('SELECT ag_catalog.create_graph($1)', [graph]);
    for (const label of ['Entity', 'External']) await client.query('SELECT ag_catalog.create_vlabel($1,$2)', [graph, label]);
    await client.query("SELECT ag_catalog.create_elabel($1,'Relation')", [graph]);
    async function cypher(statement, params, fields) {
      return client.query(`SELECT ${fields.join(',')} FROM ag_catalog.cypher('${graph}', $small$${statement}$small$,
        $1::ag_catalog.agtype) AS (${fields.map(name => name + ' ag_catalog.agtype').join(',')})`, [JSON.stringify(params)]);
    }
    for (const node of nodes) {
      const result = await cypher(`CREATE (n:Entity {owner:$owner,entity_id:$id,name:$name,concept:$kind,category:$kind,
        source_system:$source,stale:$stale,evidence_class:'observed'}) RETURN id(n) AS native_id`,
      { owner: node.key === 'foreign' ? owner + '-foreign' : owner, id: node.id, name: node.name,
        kind: node.kind, source: node.source_system, stale: node.key === 'stale' }, ['native_id']);
      native.set(node.id, String(result.rows[0].native_id));
    }
    const external = await cypher(`CREATE (n:External {owner:$owner,name:'External fixture'}) RETURN id(n) AS native_id`, { owner }, ['native_id']);
    const duplicate = await cypher(`CREATE (n:Entity {owner:$owner,entity_id:$id,name:'a',concept:'service',
      category:'service',source_system:'athena:configuration',stale:false,evidence_class:'observed'}) RETURN id(n) AS native_id`,
    { owner, id: byKey.a.id }, ['native_id']);
    async function link(from, to, label, relation) {
      assert.match(from, /^[1-9][0-9]*$/); assert.match(to, /^[1-9][0-9]*$/);
      await cypher(`MATCH (a:Entity),(b:${label}) WHERE id(a)=${from} AND id(b)=${to}
        CREATE (a)-[r:Relation {owner:$owner,observation_id:$id,predicate:$predicate,source_system:'fixture',
          stale:$stale,evidence_class:'observed'}]->(b) RETURN count(r) AS updated`,
      { owner: relation.foreign ? owner + '-foreign' : owner, id: relation.id,
        predicate: relation.predicate, stale: relation.stale || false }, ['updated']);
    }
    for (const relation of edges) await link(native.get(relation.from), native.get(relation.to), 'Entity', relation);
    await link(native.get(byKey.b.id), String(external.rows[0].native_id), 'External', { id: randomUUID(), predicate: 'related_to' });
    await link(String(duplicate.rows[0].native_id), native.get(byKey.b.id), 'Entity', { id: randomUUID(), predicate: 'related_to' });
    await client.query(`INSERT INTO keeper.graph_sync_state(owner,graph_name,revision,source_fingerprint,
      entity_count,relationship_count,timestamped_relationship_count,provenance_relationship_count)
      VALUES($1,$2,$3,$3,$4,$5,0,0)`, [owner, graph, '1'.repeat(64), nodes.length + 1, edges.length + 2]);
    await client.query(`ANALYZE "${graph}"."Entity"; ANALYZE "${graph}"."Relation"`);
    await client.query('COMMIT');
    return { owner, source, conversation, byKey, messages: messages.map(row => row.id) };
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}

async function graphReadEquivalence(pool) {
  const fixture = await smallFixture(pool);
  const service = createKeeperExtensions(pool), statements = [];
  const current = createKeeperGraphExplorer(observedPool(pool, statements), { requireGraph: service.requireGraph });
  const original = createKeeperGraphExplorer(observedPool(pool, [], true), { requireGraph: service.requireGraph });
  let cases = 0;
  async function compare(method, input) {
    const expected = await original[method](fixture.owner, input);
    const actual = await current[method](fixture.owner, input);
    assert.deepEqual(actual, expected);
    cases++;
    return actual;
  }
  for (const direction of ['any', 'outgoing', 'incoming']) for (const depth of [1, 2, 3]) {
    for (const predicate of [undefined, 'related_to', 'depends_on']) {
      await compare('paths', { start_id: fixture.byKey.a.id, end_id: fixture.byKey.b.id, direction, depth,
        ...(predicate ? { predicate } : {}) });
    }
  }
  for (const input of [{}, { limit: 1 }, { limit: 2 }, { limit: 100 }, { include_stale: true },
    { type: 'concept' }, { type: 'absent' }, { source: 'athena:communications' }, { source: 'athena:configuration' },
    { source: 'absent' }, { include_stale: true, source: 'athena:configuration', limit: 3 }]) await compare('universe', input);
  const pathInput = { start_id: fixture.byKey.a.id, end_id: fixture.byKey.b.id, depth: 3 };
  const initial = await compare('paths', pathInput);
  assert(initial.paths.some(row => row.entities.includes(fixture.byKey.retained.id)));
  assert(initial.paths.every(row => ['hidden', 'stale', 'foreign'].every(key => !row.entities.includes(fixture.byKey[key].id))));
  const universe = await compare('universe', { limit: 100 });
  for (const key of ['orphan-a', 'orphan-b']) assert.equal(universe.nodes.find(row => row.id === fixture.byKey[key].id)?.degree, 0);
  const zeros = universe.nodes.filter(row => row.degree === 0).map(row => row.id);
  assert.deepEqual(zeros, [...zeros].sort());
  for (const [table, column, id] of [
    ['communication_messages', 'deleted', fixture.messages[0]], ['communication_messages', 'expires_at', fixture.messages[0]],
    ['communication_conversations', 'deleted', fixture.conversation], ['communication_conversations', 'expires_at', fixture.conversation],
    ['communication_sources', 'connected', fixture.source],
  ]) {
    const withdrawn = column === 'expires_at' ? "statement_timestamp()-interval '1 second'" : column === 'connected' ? 'false' : 'true';
    const restored = column === 'expires_at' ? 'NULL' : column === 'connected' ? 'true' : 'false';
    await pool.query(`UPDATE ${table} SET ${column}=${withdrawn} WHERE id=$1`, [id]);
    assert((await compare('paths', pathInput)).paths.every(row => !row.entities.includes(fixture.byKey.retained.id)));
    await compare('universe', { source: 'athena:communications' });
    await pool.query(`UPDATE ${table} SET ${column}=${restored} WHERE id=$1`, [id]);
    assert((await compare('paths', pathInput)).paths.some(row => row.entities.includes(fixture.byKey.retained.id)));
  }
  for (const start of [fixture.byKey.hidden.id, fixture.byKey.foreign.id, randomUUID()]) {
    await compare('paths', { ...pathInput, start_id: start });
  }
  assert.equal(cases, 58);
  return cases;
}

async function denseGraphReadControls(pool) {
  const fixture = denseGraphFixture();
  await seedDenseCanonical(pool, fixture);
  await seedDenseAge(pool, fixture);
  const statements = [], service = createKeeperExtensions(pool);
  const explorer = createKeeperGraphExplorer(observedPool(pool, statements), { requireGraph: service.requireGraph });
  const paths = await explorer.paths(fixture.owner, { start_id: fixture.start, end_id: fixture.end, depth: 3 });
  assert.deepEqual(paths.paths.map(row => row.depth), [1, 3, 3, 3]);
  assert.equal(paths.truncated, false);
  const degrees = new Map(fixture.nodes.map(node => [node.id, 0]));
  for (const edge of fixture.edges) {
    degrees.set(edge.from, degrees.get(edge.from) + 1);
    degrees.set(edge.to, degrees.get(edge.to) + 1);
  }
  const expected = fixture.nodes.map(node => ({ id: node.id, degree: degrees.get(node.id) }))
    .sort((a, b) => b.degree - a.degree || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, 60);
  const universe = await explorer.universe(fixture.owner);
  assert.deepEqual(universe.nodes.map(node => ({ id: node.id, degree: node.degree })), expected);
  assert.equal(universe.truncated, true);
  assert.equal(statements.length, 4);
  for (const query of statements) {
    assert.equal(JSON.parse(query.params[0]).visibleCommunicationIds.length, 3111);
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query("SET LOCAL lock_timeout='3s'");
      await ensureAgeLoaded(client);
      await client.query('SET LOCAL search_path=ag_catalog,keeper,public');
      const result = await client.query('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ' + query.sql, query.params);
      const plan = result.rows[0]['QUERY PLAN'][0], nodes = [];
      function visit(node) { nodes.push(node); for (const child of node.Plans || []) visit(child); }
      visit(plan.Plan);
      assert(plan['Execution Time'] < 5000);
      if (query.sql.includes('AS node0')) {
        assert(nodes.some(node => node['Index Name'] === 'keeper_entity_id_idx' && node['Index Cond']?.includes('"entity_id"')
          && [fixture.start, fixture.end].some(id => node['Index Cond'].includes(id))));
        assert(nodes.some(node => node.Alias === 'n0' && node['Relation Name'] === 'Entity'));
        assert(!nodes.some(node => node.Alias === 'n0' && node['Node Type'] === 'Seq Scan' && node['Actual Loops'] > 1));
      }
      console.log(`  actual dense AGE: ${query.sql.includes('AS node0') ? 'paths' : 'universe'} ${Math.round(plan['Execution Time'])}ms, full 3111 visible IDs`);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
}

module.exports = { readyIndexRow, graphReadMockControls, graphReadEquivalence, denseGraphReadControls, observedPool };
