'use strict';

const { createHash } = require('node:crypto');
const embeddings = require('../social/embeddings');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { KeeperError, text, uuid, observationProjection, fingerprint } = require('./keeperKnowledge');

const MAX_ENTITIES = 500;
const MAX_RELATIONSHIPS = 1000;
const REVISION_COLUMNS = `o.*,r.value,r.status,r.reason,r.source_system,r.source_key,
  r.observed_at,r.valid_from,r.valid_until,r.recorded_at`;
const REVISION_FROM = `FROM keeper.observations o JOIN keeper.revisions r
  ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision`;
const REVISION_SELECT = `SELECT ${REVISION_COLUMNS} ${REVISION_FROM}`;
const ACTIVE = `r.status='asserted' AND r.valid_from<=statement_timestamp()
  AND (r.valid_until IS NULL OR r.valid_until>statement_timestamp())`;

function integer(value, name, fallback, max) {
  const result = value === undefined ? fallback : value;
  if (!Number.isInteger(result) || result < 1 || result > max) throw new KeeperError(`${name} must be an integer from 1 to ${max}`);
  return result;
}

function graphName(owner) {
  return 'k_' + createHash('sha256').update(text(owner, 'owner')).digest('hex').slice(0, 60);
}

async function ensureAgeLoaded(client) {
  const { rows } = await client.query(
    "SELECT EXISTS(SELECT 1 FROM pg_settings WHERE name='age.enable_containment') AS loaded");
  // LOAD still requires superuser permission even when a library was preloaded.
  if (!rows[0].loaded) await client.query("LOAD 'age'");
}

function revisionContent(row) {
  return {
    observation_id: row.id, revision: row.revision, entity_id: row.entity_id,
    predicate: row.predicate, kind: row.kind, target_id: row.target_id, value: row.value,
    source_system: row.source_system, source_key: row.source_key,
    observed_at: new Date(row.observed_at).toISOString(),
    valid_from: new Date(row.valid_from).toISOString(),
    valid_until: row.valid_until == null ? null : new Date(row.valid_until).toISOString(),
  };
}

function createKeeperExtensions(pool, { embeddingConfig, generateEmbedding = embeddings.generateEmbedding } = {}) {
  const repository = createKeeperRepository(pool);
  async function vectorConfig() {
    const input = typeof embeddingConfig === 'function' ? await embeddingConfig() : embeddingConfig;
    if (!input) throw new KeeperError('Keeper semantic retrieval has no server-owned embedding configuration', 503);
    const config = embeddings.resolveConfig({ ...input, db: pool });
    if (!config.baseUrl) throw new KeeperError('Keeper embedding provider URL is not configured', 503);
    return config;
  }

  function validateVector(value, dimensions) {
    const vector = embeddings.assertEmbedding(value, dimensions);
    if (!vector.some(component => component !== 0)) throw new KeeperError('Embedding provider returned a zero vector; cosine retrieval is undefined', 503);
    return vector;
  }

  async function capabilities() {
    const core = await repository.status();
    const result = await pool.query(
      `SELECT e.extname,e.extversion,n.nspname FROM pg_extension e
       JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname IN ('age','vector')`);
    const relations = await pool.query(
      `SELECT to_regclass('keeper.revision_embeddings') IS NOT NULL AS vectors,
              current_setting('server_version') AS postgres_version`);
    const schema = relations.rows[0];
    const age = result.rows.find(row => row.extname === 'age' && row.nspname === 'ag_catalog');
    const vector = result.rows.find(row => row.extname === 'vector' && row.nspname === 'public');
    let provider = { configured: false, reason: 'No server-owned embedding configuration' };
    if (embeddingConfig) {
      try {
        const config = await vectorConfig();
        provider = { configured: true, model: config.model, dimensions: config.dimensions, health: 'not_probed' };
      } catch (error) {
        if (!(error instanceof KeeperError)) throw error;
        provider = { configured: false, reason: error.message };
      }
    }
    return {
      postgres_version: schema.postgres_version,
      core_schema: core,
      availability_basis: 'installed_extensions_schema_and_server_configuration',
      ontology: { available: core.ready, inference: false },
      graph: { engine: 'apache_age', available: Boolean(age && core.ready), version: age?.extversion || null,
        max_depth: 3, max_entities: MAX_ENTITIES, max_relationships: MAX_RELATIONSHIPS },
      semantic: { engine: 'pgvector', available: Boolean(core.ready && vector && schema.vectors && provider.configured),
        storage_available: Boolean(core.ready && vector && schema.vectors), version: vector?.extversion || null, provider },
    };
  }

  async function requireCapability(key) {
    const status = await capabilities();
    if (!status[key].available) {
      throw new KeeperError(`Keeper ${key} unavailable: install required extensions and apply the isolated Keeper migrations`, 503);
    }
    return status;
  }

  async function transaction(owner, callback, { age = false } = {}) {
    owner = text(owner, 'owner');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query("SET LOCAL lock_timeout='3s'");
      await client.query('INSERT INTO keeper.owners(owner) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);
      await client.query('SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE', [owner]);
      if (age) {
        await ensureAgeLoaded(client);
        await client.query('SET LOCAL search_path=ag_catalog,keeper,public');
      }
      const result = await callback(client, owner);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function cypher(client, graph, statement, params, columns) {
    // Graph names are server-derived hashes; all values use AGE's agtype parameter map.
    if (!/^k_[a-f0-9]{60}$/.test(graph)) throw new Error('Invalid internal Keeper graph name');
    return client.query(
      `SELECT ${columns.map(name => `${name}::text AS ${name}`).join(',')}
       FROM ag_catalog.cypher('${graph}', $keeper$${statement}$keeper$, $1::ag_catalog.agtype)
       AS (${columns.map(name => `${name} ag_catalog.agtype`).join(',')})`,
      [JSON.stringify(params)]);
  }

  async function canonicalSnapshot(client, owner) {
    const entities = await client.query(
      'SELECT * FROM keeper.entities WHERE owner=$1 ORDER BY id LIMIT $2', [owner, MAX_ENTITIES + 1]);
    if (entities.rows.length > MAX_ENTITIES) throw new KeeperError('Keeper graph snapshot entity bound exceeded', 413);
    const snapshotTime = await client.query('SELECT statement_timestamp() AS as_of');
    const asOf = new Date(snapshotTime.rows[0].as_of).toISOString();
    const relations = await client.query(
      `${REVISION_SELECT} WHERE o.owner=$1 AND o.kind='relationship' AND r.status='asserted'
       AND r.valid_from<=$3::timestamptz AND (r.valid_until IS NULL OR r.valid_until>$3::timestamptz)
       ORDER BY o.id LIMIT $2`,
      [owner, MAX_RELATIONSHIPS + 1, asOf]);
    if (relations.rows.length > MAX_RELATIONSHIPS) {
      throw new KeeperError('Keeper graph snapshot relationship bound exceeded', 413);
    }
    return { entities, relations, asOf };
  }

  async function syncGraph(owner) {
    await requireCapability('graph');
    return transaction(owner, async (client, scope) => {
      const { entities, relations, asOf } = await canonicalSnapshot(client, scope);
      const graph = graphName(scope);
      const catalog = await client.query(
        `SELECT graphid,namespace::oid AS namespace_oid,namespace::text AS namespace_name
         FROM ag_catalog.ag_graph WHERE name=$1`, [graph]);
      if (catalog.rows.length) {
        const row = catalog.rows[0];
        if (row.namespace_name !== graph || String(row.graphid) !== String(row.namespace_oid)) {
          throw new KeeperError('Keeper graph namespace identity mismatch', 503);
        }
      } else {
        await client.query('SELECT ag_catalog.create_graph($1)', [graph]);
        await client.query('SELECT ag_catalog.create_vlabel($1,$2)', [graph, 'Entity']);
        await client.query('SELECT ag_catalog.create_elabel($1,$2)', [graph, 'Relation']);
      }

      const projectedEntities = entities.rows.map(row => ({
        entity_id: row.id, concept: row.kind, name: row.name,
        created_at: row.created_at == null ? null : new Date(row.created_at).toISOString(),
      }));
      const projectedRelations = relations.rows.map(row => ({
        ...revisionContent(row),
        recorded_at: row.recorded_at == null ? null : new Date(row.recorded_at).toISOString(),
        projection_key: `${row.id}:${row.revision}`,
      }));
      const sourceFingerprint = fingerprint({
        entities: projectedEntities,
        relations: projectedRelations,
      });

      await cypher(client, graph,
        `MATCH (n:Entity) WHERE n.owner=$owner AND n.projection_source='keeper'
         SET n.stale=true RETURN count(n) AS updated`,
        { owner: scope }, ['updated']);
      await cypher(client, graph,
        `MATCH ()-[r:Relation]->() WHERE r.owner=$owner AND r.projection_source='keeper'
         SET r.stale=true RETURN count(r) AS updated`,
        { owner: scope }, ['updated']);

      if (projectedEntities.length) {
        await cypher(client, graph,
          `UNWIND $entities AS item
           MERGE (n:Entity {owner:$owner,entity_id:item.entity_id})
           SET n.concept=item.concept,n.name=item.name,n.created_at=item.created_at,
             n.projection_source='keeper',n.stale=false
           RETURN count(n) AS updated`,
          { owner: scope, entities: projectedEntities }, ['updated']);
      }
      if (projectedRelations.length) {
        const result = await cypher(client, graph,
          `UNWIND $relations AS item
           MATCH (a:Entity {owner:$owner,entity_id:item.entity_id})
           MATCH (b:Entity {owner:$owner,entity_id:item.target_id})
           MERGE (a)-[r:Relation {owner:$owner,projection_key:item.projection_key}]->(b)
           SET r.observation_id=item.observation_id,r.revision=item.revision,
             r.predicate=item.predicate,r.source_system=item.source_system,r.source_key=item.source_key,
             r.observed_at=item.observed_at,r.valid_from=item.valid_from,r.valid_until=item.valid_until,
             r.recorded_at=item.recorded_at,r.projection_source='keeper',r.stale=false
           RETURN count(r) AS updated`,
          { owner: scope, relations: projectedRelations }, ['updated']);
        if (Number(result.rows[0]?.updated) !== projectedRelations.length) {
          throw new Error('Keeper graph synchronization did not project every active relationship');
        }
      }
      await cypher(client, graph,
        `MATCH ()-[r:Relation]->()
         WHERE r.owner=$owner AND r.projection_source='keeper' AND r.stale=true
         DELETE r RETURN count(*) AS deleted`,
        { owner: scope }, ['deleted']);
      await cypher(client, graph,
        `MATCH (n:Entity)
         WHERE n.owner=$owner AND n.projection_source='keeper' AND n.stale=true AND NOT EXISTS((n)--())
         DELETE n RETURN count(*) AS deleted`,
        { owner: scope }, ['deleted']);

      const revision = fingerprint({ graph, sourceFingerprint });
      const timestamped = relations.rows.filter(row => row.observed_at != null).length;
      const provenance = relations.rows.filter(row => row.source_system && row.source_key).length;
      const state = await client.query(
        `INSERT INTO keeper.graph_sync_state
          (owner,graph_name,revision,source_fingerprint,entity_count,relationship_count,
           timestamped_relationship_count,provenance_relationship_count,last_succeeded_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp())
         ON CONFLICT (owner) DO UPDATE SET graph_name=EXCLUDED.graph_name,revision=EXCLUDED.revision,
           source_fingerprint=EXCLUDED.source_fingerprint,entity_count=EXCLUDED.entity_count,
           relationship_count=EXCLUDED.relationship_count,
           timestamped_relationship_count=EXCLUDED.timestamped_relationship_count,
           provenance_relationship_count=EXCLUDED.provenance_relationship_count,
           last_succeeded_at=clock_timestamp()
         RETURNING revision,source_fingerprint,entity_count,relationship_count,
           timestamped_relationship_count,provenance_relationship_count,last_succeeded_at`,
        [scope, graph, revision, sourceFingerprint, entities.rows.length, relations.rows.length, timestamped, provenance]);
      return { graph: 'apache_age', scope: 'private', as_of: asOf, ...state.rows[0] };
    }, { age: true });
  }

  async function traverse(owner, input) {
    const start = uuid(input.entity_id, 'entity_id');
    const observation = input.observation_id === undefined ? null : uuid(input.observation_id, 'observation_id');
    const depth = integer(input.depth, 'depth', observation ? 1 : 2, 3);
    if (observation && depth !== 1) throw new KeeperError('Exact observation readback requires depth 1');
    const limit = integer(input.limit, 'limit', 20, 50);
    const direction = input.direction === undefined ? 'outgoing' : input.direction;
    if (!['incoming', 'outgoing'].includes(direction)) throw new KeeperError('direction must be incoming or outgoing');
    const predicate = input.predicate === undefined ? null : text(input.predicate, 'predicate', 120);
    await requireCapability('graph');
    return transaction(owner, async (client, scope) => {
      if (predicate) {
        const type = await client.query('SELECT key FROM keeper.relationship_types WHERE key=$1', [predicate]);
        if (!type.rows.length) throw new KeeperError('Unknown ontology relationship type');
      }
      const { entities, relations, asOf } = await canonicalSnapshot(client, scope);
      if (!entities.rows.some(row => row.id === start)) throw new KeeperError('Entity not found', 404);
      const graph = graphName(scope);
      const present = await client.query(
        `SELECT graphid,namespace::oid AS namespace_oid,namespace::text AS namespace_name
         FROM ag_catalog.ag_graph WHERE name=$1`, [graph]);
      if (present.rows.length) {
        const catalog = present.rows[0];
        if (catalog.namespace_name !== graph) throw new KeeperError('Keeper graph namespace identity mismatch', 503);
        // AGE uses the namespace OID as graphid; a logical restore can retain the old ID.
        if (String(catalog.graphid) !== String(catalog.namespace_oid)) {
          await client.query('SELECT ag_catalog.drop_graph($1,true)', [graph]);
          present.rows.length = 0;
        }
      }
      if (!present.rows.length) {
        await client.query('SELECT ag_catalog.create_graph($1)', [graph]);
        await client.query('SELECT ag_catalog.create_vlabel($1,$2)', [graph, 'Entity']);
        await client.query('SELECT ag_catalog.create_elabel($1,$2)', [graph, 'Relation']);
      }
      await cypher(client, graph, 'MATCH (n) DETACH DELETE n', {}, ['deleted']);
      await cypher(client, graph,
        `UNWIND $entities AS item CREATE (:Entity {entity_id:item.entity_id,
          owner:$owner, concept:item.concept, name:item.name, projection_source:'keeper', stale:false})`,
        { owner: scope, entities: entities.rows.map(row => ({ entity_id: row.id, concept: row.kind, name: row.name })) },
        ['created']);
      if (relations.rows.length) {
        await cypher(client, graph,
          `UNWIND $relations AS item MATCH (a:Entity),(b:Entity)
           WHERE a.entity_id=item.entity_id AND b.entity_id=item.target_id AND a.owner=$owner AND b.owner=$owner
           CREATE (a)-[:Relation {owner:$owner,observation_id:item.observation_id,revision:item.revision,
             predicate:item.predicate,source_system:item.source_system,source_key:item.source_key,
             observed_at:item.observed_at,valid_from:item.valid_from,valid_until:item.valid_until,
             recorded_at:item.recorded_at,projection_key:item.projection_key,
             projection_source:'keeper',stale:false}]->(b)
           RETURN count(*) AS created`,
          { owner: scope, relations: relations.rows.map(row => ({
            ...revisionContent(row),
            recorded_at: row.recorded_at == null ? null : new Date(row.recorded_at).toISOString(),
            projection_key: `${row.id}:${row.revision}`,
          })) }, ['created']);
      }
      const paths = [];
      const byId = new Map(entities.rows.map(row => [row.id, row]));
      const byObservation = new Map(relations.rows.map(row => [row.id, row]));
      for (let hops = 1; hops <= depth && paths.length < limit; hops++) {
        const nodes = Array.from({ length: hops + 1 }, (_, index) => `n${index}`);
        const edges = Array.from({ length: hops }, (_, index) => `r${index}`);
        const pattern = nodes.map((node, index) => {
          if (index === 0) return `(${node}:Entity {entity_id:$start})`;
          return direction === 'outgoing' ? `-[${edges[index - 1]}:Relation]->(${node}:Entity)`
            : `<-[${edges[index - 1]}:Relation]-(${node}:Entity)`;
        }).join('');
        const where = [
          ...nodes.map(node => `${node}.owner=$owner`),
          ...edges.map(edge => `${edge}.owner=$owner`),
          ...edges.map(edge => `($predicate IS NULL OR ${edge}.predicate=$predicate)`),
          ...edges.map(edge => `($observation IS NULL OR ${edge}.observation_id=$observation)`),
        ];
        for (let left = 0; left < nodes.length; left++) {
          for (let right = left + 1; right < nodes.length; right++) {
            if (!observation) where.push(`${nodes[left]}.entity_id<>${nodes[right]}.entity_id`);
          }
        }
        const columns = [...nodes.map((node, index) => `node${index}`), ...edges.map((edge, index) => `edge${index}`)];
        const returned = [...nodes.map((node, index) => `${node}.entity_id AS node${index}`),
          ...edges.map((edge, index) => `${edge}.observation_id AS edge${index}`)];
        const result = await cypher(client, graph,
          `MATCH ${pattern} WHERE ${where.join(' AND ')} RETURN ${returned.join(',')}
           ORDER BY ${columns.join(',')} LIMIT $limit`,
          { owner: scope, start, predicate, observation, limit: limit - paths.length }, columns);
        for (const row of result.rows) {
          const entityIds = nodes.map((node, index) => row[`node${index}`]);
          const observationIds = edges.map((edge, index) => row[`edge${index}`]);
          if (entityIds.some(id => !byId.has(id)) || observationIds.some(id => !byObservation.has(id))) {
            throw new Error('AGE returned a path outside the authorized canonical snapshot');
          }
          paths.push({ depth: hops, entities: entityIds.map(id => byId.get(id)),
            relationships: observationIds.map(id => observationProjection(byObservation.get(id), Date.parse(asOf))) });
        }
      }
      return { engine: 'apache_age', direction, paths, snapshot: { as_of: asOf,
        entities: entities.rows.length, active_relationships: relations.rows.length,
      }, truncated: paths.length === limit };
    }, { age: true });
  }

  async function index(owner, input) {
    owner = text(owner, 'owner');
    if (!Array.isArray(input.observation_ids) || !input.observation_ids.length || input.observation_ids.length > 50) {
      throw new KeeperError('observation_ids must contain 1-50 owned UUIDs');
    }
    const ids = [...new Set(input.observation_ids.map(id => uuid(id, 'observation_id')))];
    await requireCapability('semantic');
    const config = await vectorConfig();
    const selected = await pool.query(
      `${REVISION_SELECT} WHERE o.owner=$1 AND o.id=ANY($2::uuid[]) AND ${ACTIVE}`, [owner, ids]);
    if (selected.rows.length !== ids.length) throw new KeeperError('Owned active observations not found', 404);
    const generated = [];
    for (const row of selected.rows) {
      const content = revisionContent(row);
      const embedding = validateVector(await generateEmbedding(JSON.stringify(content), config), config.dimensions);
      generated.push({ row, embedding, hash: fingerprint(content) });
    }
    return transaction(owner, async (client, scope) => {
      const current = await client.query(
        `${REVISION_SELECT} WHERE o.owner=$1 AND o.id=ANY($2::uuid[]) AND ${ACTIVE}`, [scope, ids]);
      const heads = new Map(current.rows.map(row => [row.id, row]));
      if (generated.some(item => heads.get(item.row.id)?.revision !== item.row.revision)) {
        throw new KeeperError('Observation changed during embedding generation; retry indexing the new revision', 409);
      }
      for (const item of generated) {
        await client.query(
          `INSERT INTO keeper.revision_embeddings
            (owner,observation_id,revision,embedding,embedding_model,embedding_dimensions,content_sha256)
           VALUES ($1,$2,$3,$4::public.vector,$5,$6,$7)
           ON CONFLICT (owner,observation_id,revision,embedding_model,embedding_dimensions) DO NOTHING`,
          [scope, item.row.id, item.row.revision, JSON.stringify(item.embedding), config.model, config.dimensions, item.hash]);
      }
      return { engine: 'pgvector', indexed: generated.map(item => ({
        observation_id: item.row.id, revision: item.row.revision, content_sha256: item.hash,
      })), model: config.model, dimensions: config.dimensions };
    });
  }

  async function search(owner, input) {
    owner = text(owner, 'owner');
    const query = text(input.query, 'query', embeddings.MAX_QUERY_CHARS);
    const limit = integer(input.limit, 'limit', 6, 12);
    await requireCapability('semantic');
    const config = await vectorConfig();
    const vector = validateVector(await generateEmbedding(query, config), config.dimensions);
    return transaction(owner, async (client, scope) => {
      const rows = await client.query(
        `SELECT e.content_sha256,1-(e.embedding OPERATOR(public.<=>) $4::public.vector) AS similarity,
         ${REVISION_COLUMNS} ${REVISION_FROM}
         JOIN keeper.revision_embeddings e ON e.owner=o.owner AND e.observation_id=o.id AND e.revision=o.revision
         WHERE o.owner=$1 AND e.owner=$1 AND e.embedding_model=$2 AND e.embedding_dimensions=$3 AND ${ACTIVE}
         ORDER BY e.embedding OPERATOR(public.<=>) $4::public.vector,o.id LIMIT $5`,
        [scope, config.model, config.dimensions, JSON.stringify(vector), limit]);
      if (rows.rows.some(row => row.content_sha256 !== fingerprint(revisionContent(row)))) {
        throw new Error('Keeper embedding provenance does not match its immutable source revision');
      }
      const results = rows.rows.map(row => observationProjection(row));
      return { engine: 'pgvector', retrieval: 'semantic', model: config.model, dimensions: config.dimensions,
        results, provenance: results.map(row => ({ observation_id: row.id, revision: row.revision,
          content_sha256: fingerprint(revisionContent(row)) })) };
    });
  }

  return { capabilities, traverse, syncGraph, requireGraph: () => requireCapability('graph'), index, search };
}

module.exports = { createKeeperExtensions, ensureAgeLoaded, graphName, revisionContent, MAX_ENTITIES, MAX_RELATIONSHIPS };
