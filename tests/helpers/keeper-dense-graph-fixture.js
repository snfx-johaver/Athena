'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { inventoryId } = require('../../lib/keeperInventory');
const { fingerprint } = require('../../lib/keeperKnowledge');
const { createCommunicationCorpusRepository } = require('../../lib/communicationCorpusRepository');
const { graphName, ensureAgeLoaded } = require('../../lib/keeperExtensions');

const at = '2026-01-01T00:00:00.000Z';

function denseGraphFixture() {
  const owner = 'dense-graph-' + randomUUID();
  const nodes = [], edges = [], conversations = [], patterns = [], nonPatterns = [];
  const sources = Array.from({ length: 4 }, () => randomUUID());
  function node(key, category, sourceSystem, extra = {}) {
    const id = inventoryId([owner, sourceSystem, key]);
    nodes.push({ id, key, name: key, kind: ['application', 'messaging_channel'].includes(category) ? 'service' : 'concept',
      category, source_system: sourceSystem, evidence_class: category === 'pattern' ? 'derived' : 'observed', ...extra });
    return id;
  }
  function edge(from, to, predicate, sourceSystem, conversationId = null) {
    edges.push({ id: inventoryId([owner, sourceSystem, from, predicate, to]), from, to, predicate,
      source_system: sourceSystem, conversation_id: conversationId });
  }
  const config = Array.from({ length: 273 }, (_, i) => node('configuration-' + i, 'application', 'athena:configuration'));
  for (let i = 1; i <= 100; i++) edge(config[0], config[i], 'related_to', 'athena:configuration');
  for (let i = 0; i < 266; i++) edge(config[1 + i % 100], config[101 + i % 134], 'related_to', 'athena:configuration');
  for (const [sourceIndex, source] of sources.entries()) {
    const channel = node('channel:' + source, 'messaging_channel', 'athena:communications', { communication_source_id: source });
    const addresses = Array.from({ length: sourceIndex === 0 ? 286 : 285 }, (_, i) => {
      const identity = 'fixture-address-' + i;
      return { identity, entity: node(`address:${source}:${fingerprint(identity)}`, 'communication_address', 'athena:communications',
        { communication_source_id: source, identity }) };
    });
    const threads = Array.from({ length: sourceIndex === 0 ? 169 : 168 }, () => {
      const id = randomUUID();
      const entity = node('conversation:' + id, 'conversation', 'athena:communications',
        { communication_source_id: source, conversation_id: id });
      conversations.push({ id, source_id: source });
      edge(entity, channel, 'retained_in', 'athena:communications', id);
      return { id, entity };
    });
    for (let i = 0; i < (sourceIndex === 0 ? 427 : 426); i++) {
      const conversation = threads[i % threads.length], address = addresses[i % addresses.length];
      const evidence = { source_id: source, conversation_id: conversation.id, identity: address.identity };
      edge(address.entity, conversation.entity, 'participated_in', 'athena:communications', conversation.id);
      if (i < (sourceIndex === 0 ? 324 : 323)) {
        const pattern = node(`pattern:${conversation.id}:${fingerprint(address.identity)}`, 'pattern', 'athena:communications',
          { communication_source_id: source, conversation_id: conversation.id, identity: address.identity, support_threshold: 3 });
        edge(pattern, address.entity, 'recurs_with', 'athena:communications', conversation.id);
        edge(pattern, conversation.entity, 'observed_in', 'athena:communications', conversation.id);
        patterns.push(evidence);
      } else nonPatterns.push(evidence);
    }
  }
  assert.equal(nodes.length, 3384);
  assert.equal(edges.length, 5330);
  assert.equal(patterns.length, 1293);
  assert.equal(nonPatterns.length, 412);
  return { owner, sources, nodes, edges, conversations,
    evidence: [...patterns, ...nonPatterns].map((row, i) => ({ ordinal: i + 1, ...row })), start: config[0], end: config[1] };
}

async function seedDenseCanonical(pool, fixture) {
  await createCommunicationCorpusRepository(pool).ensureSchema();
  const { owner, sources, nodes, edges, conversations, evidence } = fixture;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO communication_sources(id,owner,account_id,source_type,provider,label,implementation,enabled,connected)
      SELECT id,'communication:deployment',id::text,'whatsapp','fixture','Dense fixture','fixture',false,true
      FROM unnest($1::uuid[]) id`, [sources]);
    await client.query(`INSERT INTO communication_conversations(id,owner,source_id,external_id,title)
      SELECT id,'communication:deployment',source_id,id::text,'Fixture thread'
      FROM jsonb_to_recordset($1::jsonb) AS conversation(id uuid,source_id uuid)`, [JSON.stringify(conversations)]);
    await client.query('ANALYZE communication_sources; ANALYZE communication_conversations');
    await client.query(`INSERT INTO communication_messages
      (id,owner,source_id,conversation_id,external_id,direction,body,occurred_at,content_hash,expires_at,disappearing,provenance,metadata)
      SELECT gen_random_uuid(),'communication:deployment',e.source_id,e.conversation_id,
        'dense-'||i,'received','',$2,'fixture',NULL,NULL,'{}',jsonb_build_object('fixture_identity',e.identity)
      FROM generate_series(1,166000) i JOIN jsonb_to_recordset($1::jsonb)
        AS e(ordinal int,source_id uuid,conversation_id uuid,identity text)
        ON e.ordinal=CASE WHEN i<=165588 THEN 1+(i-1)%1293 ELSE 1293+i-165588 END`,
    [JSON.stringify(evidence), at]);
    await client.query('ANALYZE communication_messages');
    await client.query(`INSERT INTO communication_participants(owner,message_id,role,identity)
      SELECT owner,id,'sender',metadata->>'fixture_identity' FROM communication_messages WHERE source_id=ANY($1::uuid[])`, [sources]);
    await client.query('INSERT INTO keeper.owners(owner) VALUES($1)', [owner]);
    await client.query(`INSERT INTO keeper.relationship_types(key,description,domain_concepts,range_concepts)
      SELECT key,'Synthetic association',ARRAY['service','concept'],ARRAY['service','concept']
      FROM unnest($1::text[]) key ON CONFLICT DO NOTHING`, [[...new Set(edges.map(row => row.predicate))]]);
    await client.query(`INSERT INTO keeper.entities(owner,id,kind,name,created_at)
      SELECT $1,id,kind,name,$3 FROM jsonb_to_recordset($2::jsonb) AS n(id uuid,kind text,name text)`,
    [owner, JSON.stringify(nodes), at]);
    await client.query(`INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at)
      SELECT $1,source_system,key,id,$3 FROM jsonb_to_recordset($2::jsonb) AS n(id uuid,key text,source_system text)`,
    [owner, JSON.stringify(nodes), at]);
    const facts = nodes.map(row => ({ id: inventoryId([owner, row.source_system, row.key, 'metadata']),
      entity_id: row.id, predicate: 'source_metadata', kind: 'fact', target_id: null,
      source_system: row.source_system, source_key: row.key,
      value: { ...row, source_fingerprint: fingerprint(row), first_seen: at } }));
    const relations = edges.map(row => ({ id: row.id, entity_id: row.from, target_id: row.to,
      predicate: row.predicate, kind: 'relationship', source_system: row.source_system, source_key: 'relation:' + row.id,
      value: { conversation_id: row.conversation_id, evidence_class: 'observed', source_fingerprint: fingerprint(row) } }));
    const records = JSON.stringify([...facts, ...relations]);
    await client.query(`INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,target_id,revision)
      SELECT $1,id,entity_id,predicate,kind,target_id,1 FROM jsonb_to_recordset($2::jsonb)
      AS r(id uuid,entity_id uuid,predicate text,kind text,target_id uuid)`, [owner, records]);
    await client.query(`INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,source_system,source_key,observed_at,valid_from)
      SELECT $1,id,1,value,'asserted',source_system,source_key,$3,$3 FROM jsonb_to_recordset($2::jsonb)
      AS r(id uuid,value jsonb,source_system text,source_key text)`, [owner, records, at]);
    await client.query('ANALYZE communication_participants; ANALYZE keeper.entities; ANALYZE keeper.identities; ANALYZE keeper.observations; ANALYZE keeper.revisions');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

async function seedDenseAge(pool, fixture) {
  const client = await pool.connect(), graph = graphName(fixture.owner), nativeIds = new Map();
  try {
    await client.query('BEGIN');
    await ensureAgeLoaded(client);
    await client.query('SET LOCAL search_path=ag_catalog,keeper,public');
    await client.query('SELECT ag_catalog.create_graph($1)', [graph]);
    await client.query("SELECT ag_catalog.create_vlabel($1,'Entity')", [graph]);
    await client.query("SELECT ag_catalog.create_elabel($1,'Relation')", [graph]);
    for (let offset = 0; offset < fixture.nodes.length; offset += 250) {
      const result = await client.query(`SELECT native_id,entity_id FROM ag_catalog.cypher('${graph}', $fixture$
        UNWIND $nodes AS item CREATE (n:Entity {owner:$owner,entity_id:item.id,name:item.name,concept:item.kind,
          category:item.category,source_system:item.source_system,source_key:item.key,evidence_class:item.evidence_class,
          created_at:$at,observed_at:$at,projection_source:'keeper',stale:false})
        RETURN id(n) AS native_id,n.entity_id AS entity_id
        $fixture$, $1::ag_catalog.agtype) AS (native_id ag_catalog.agtype,entity_id ag_catalog.agtype)`,
      [JSON.stringify({ owner: fixture.owner, nodes: fixture.nodes.slice(offset, offset + 250), at })]);
      for (const row of result.rows) {
        const id = Number(row.native_id);
        assert(Number.isSafeInteger(id), 'Fresh fixture graph IDs must fit exact JSON integers');
        nativeIds.set(JSON.parse(row.entity_id), id);
      }
    }
    assert.equal(nativeIds.size, fixture.nodes.length);
    for (let offset = 0; offset < fixture.edges.length; offset += 100) {
      const edges = fixture.edges.slice(offset, offset + 100).map(row => ({
        ...row, from_native: nativeIds.get(row.from), to_native: nativeIds.get(row.to),
        projection_key: row.id + ':1', source_key: 'relation:' + row.id,
      }));
      const result = await client.query(`SELECT updated FROM ag_catalog.cypher('${graph}', $fixture$
        UNWIND $edges AS item MATCH (a:Entity) WHERE id(a)=item.from_native
        MATCH (b:Entity) WHERE id(b)=item.to_native
        CREATE (a)-[r:Relation {owner:$owner,observation_id:item.id,revision:1,projection_key:item.projection_key,
          predicate:item.predicate,source_system:item.source_system,source_key:item.source_key,
          evidence_class:'observed',projection_source:'keeper',stale:false,observed_at:$at,
          recorded_at:$at,valid_from:$at}]->(b) RETURN count(r) AS updated
        $fixture$, $1::ag_catalog.agtype) AS (updated ag_catalog.agtype)`,
      [JSON.stringify({ owner: fixture.owner, edges, at })]);
      assert.equal(Number(result.rows[0].updated), edges.length);
    }
    await client.query(`INSERT INTO keeper.graph_sync_state(owner,graph_name,revision,source_fingerprint,
      entity_count,relationship_count,timestamped_relationship_count,provenance_relationship_count)
      VALUES($1,$2,$3,$3,3384,5330,5330,5330)`, [fixture.owner, graph, '0'.repeat(64)]);
    await client.query(`ANALYZE "${graph}"."Entity"; ANALYZE "${graph}"."Relation"`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

module.exports = { denseGraphFixture, seedDenseCanonical, seedDenseAge };
