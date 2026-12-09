'use strict';

const { KeeperError, text, uuid, timestamp } = require('./keeperKnowledge');
const { ensureAgeLoaded, graphName, graphCatalog, prepareGraphRead } = require('./keeperExtensions');
const { graphVisibility, visibleStatement } = require('./keeperGraphVisibility');
const { keeperLockTrace } = require('./keeperLockDiagnostics');

const MAX_UNIVERSE_NODES = 100;
const MAX_UNIVERSE_RELATIONSHIPS = 200;
const MAX_RESULTS = 100;

function decode(value) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    throw new Error('Apache AGE returned an invalid scalar value');
  }
}

function countValue(rows, field = 'count') {
  return Number(decode(rows[0]?.[field] ?? '0'));
}

function createKeeperGraphExplorer(pool, { requireGraph, onDiagnostic } = {}) {
  if (typeof requireGraph !== 'function') throw new Error('Keeper graph capability check is required');

  const visibility = new WeakMap();
  async function cypher(client, graph, statement, params, columns, rawCounts = false) {
    if (!rawCounts) statement = visibleStatement(statement);
    // AGE's text cast unquotes strings; decode needs the raw agtype representation.
    return client.query(
      `SELECT ${columns.join(',')}
       FROM ag_catalog.cypher('${graph}', $keeper$${statement}$keeper$, $1::ag_catalog.agtype)
       AS (${columns.map(name => `${name} ag_catalog.agtype`).join(',')})`,
      [JSON.stringify({ ...params, visibleCommunicationIds: visibility.get(client) || [] })]);
  }

  async function withGraph(owner, callback) {
    await requireGraph();
    const scope = text(owner, 'owner');
    const graph = graphName(scope);
    const client = await pool.connect();
    const trace = keeperLockTrace(onDiagnostic, 'graph_read_prepare', client);
    let preparing = true;
    try {
      await client.query('BEGIN');
      trace.emit('transaction_start', { lock_timeout_ms: 3000 });
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query("SET LOCAL lock_timeout='3s'");
      await ensureAgeLoaded(client);
      await client.query('SET LOCAL search_path=ag_catalog,keeper,public');
      await prepareGraphRead(client, scope, trace);
      trace.commitStart();
      await client.query('COMMIT');
      trace.committed();
      preparing = false;
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query("SET LOCAL lock_timeout='3s'");
      await ensureAgeLoaded(client);
      await client.query('SET LOCAL search_path=ag_catalog,keeper,public');
      const exists = Boolean(await graphCatalog(client, graph));
      const state = await client.query(
        `SELECT revision,source_fingerprint,entity_count,relationship_count,
           timestamped_relationship_count,provenance_relationship_count,last_succeeded_at
         FROM keeper.graph_sync_state WHERE owner=$1`, [scope]);
      visibility.set(client, await graphVisibility(client, scope));
      const result = await callback(client, { owner: scope, graph, exists, sync: state.rows[0] || null });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      if (preparing) trace.failed(error);
      await client.query('ROLLBACK');
      if (preparing) trace.emit('transaction_rollback');
      throw error;
    } finally {
      trace.finalize();
      visibility.delete(client);
      client.release();
    }
  }

  function syncStatus(sync, entityCount, relationshipCount) {
    if (!sync) return { status: 'uninitialized', revision: null, last_succeeded_at: null };
    const matches = Number(sync.entity_count) === entityCount
      && Number(sync.relationship_count) === relationshipCount;
    const lastSucceeded = new Date(sync.last_succeeded_at).getTime();
    const fresh = Number.isFinite(lastSucceeded) && Date.now() - lastSucceeded <= 45 * 60 * 1000;
    return {
      status: matches && fresh ? 'current' : 'stale',
      revision: sync.revision,
      last_succeeded_at: new Date(sync.last_succeeded_at).toISOString(),
    };
  }

  async function overview(owner) {
    return withGraph(owner, async (client, context) => {
      const canonical = (await client.query(
        `SELECT (SELECT count(*)::int FROM keeper.entities WHERE owner=$1) AS entities,
          (SELECT count(*)::int FROM keeper.observations o JOIN keeper.revisions r
            ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
            WHERE o.owner=$1 AND o.kind='relationship' AND r.status='asserted'
            AND r.valid_from<=statement_timestamp() AND (r.valid_until IS NULL OR r.valid_until>statement_timestamp())) AS relationships,
          (SELECT count(DISTINCT e.id)::int FROM keeper.entities e JOIN keeper.observations o
            ON o.owner=e.owner AND (o.entity_id=e.id OR o.target_id=e.id)
            JOIN keeper.revisions r ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
            WHERE e.owner=$1 AND lower(btrim(e.name))='recurring participation' AND r.status='asserted'
              AND r.valid_from<=statement_timestamp() AND (r.valid_until IS NULL OR r.valid_until>statement_timestamp())) AS legacy_participation`,
        [context.owner])).rows[0];
      const sources = (await client.query(
        `SELECT DISTINCT ON (result->>'source_system') result FROM keeper.operations
         WHERE owner=$1 AND result->>'source_system' LIKE 'athena:%'
         ORDER BY result->>'source_system',recorded_at DESC`, [context.owner])).rows.map(row => row.result);
      if (!context.exists) {
        return {
          available: true, scope: 'private', graph: 'apache_age', status: 'empty',
          sync: syncStatus(context.sync, 0, 0), counts: { entities: 0, relationships: 0,
            canonical, projected: { entities: 0, relationships: 0 }, explorer: { entities: 0, relationships: 0 } }, sources,
          labels: { nodes: [], relationships: [] }, entity_types: [], relationship_types: [],
          timestamp_coverage: { available: false, timestamped: 0, total: 0 },
          provenance_coverage: { available: false, sourced: 0, total: 0 },
        };
      }
      const nodes = await cypher(client, context.graph,
        `MATCH (n:Entity) WHERE n.owner=$owner RETURN count(n) AS graph_count`,
        { owner: context.owner }, ['count']);
      const relationships = await cypher(client, context.graph,
        `MATCH (a:Entity)-[r:Relation]->(b:Entity) WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner
         RETURN count(r) AS graph_count`, { owner: context.owner }, ['count']);
      const entityCount = countValue(nodes.rows);
      const relationshipCount = countValue(relationships.rows);
      const entityTypes = await cypher(client, context.graph,
        `MATCH (n:Entity) WHERE n.owner=$owner
         RETURN coalesce(n.category,n.concept) AS name,count(n) AS graph_count ORDER BY name LIMIT 51`,
        { owner: context.owner }, ['name', 'count']);
      const relationshipTypes = await cypher(client, context.graph,
        `MATCH (a:Entity)-[r:Relation]->(b:Entity) WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner
         RETURN r.predicate AS name,count(r) AS graph_count ORDER BY name LIMIT 51`,
        { owner: context.owner }, ['name', 'count']);
      const nodeLabels = await cypher(client, context.graph,
        `MATCH (n) WHERE n.owner=$owner
         RETURN labels(n) AS labels,count(n) AS graph_count ORDER BY labels LIMIT 31`,
        { owner: context.owner }, ['labels', 'count']);
      const edgeLabels = await cypher(client, context.graph,
        `MATCH ()-[r]->() WHERE r.owner=$owner
         RETURN type(r) AS name,count(r) AS graph_count ORDER BY name LIMIT 31`,
        { owner: context.owner }, ['name', 'count']);
      const projectionNodes = await cypher(client, context.graph,
        `MATCH (n:Entity) WHERE n.owner=$owner AND n.projection_source='keeper'
         RETURN count(n) AS graph_count`,
        { owner: context.owner }, ['count'], true);
      const projectionRelationships = await cypher(client, context.graph,
        `MATCH ()-[r:Relation]->() WHERE r.owner=$owner AND r.projection_source='keeper'
         RETURN count(r) AS graph_count`,
        { owner: context.owner }, ['count'], true);
      const coverage = await cypher(client, context.graph,
        `MATCH (a:Entity)-[r:Relation]->(b:Entity) WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner
         RETURN sum(CASE WHEN r.observed_at IS NOT NULL THEN 1 ELSE 0 END) AS timestamped,
           sum(CASE WHEN r.source_system IS NOT NULL AND r.source_key IS NOT NULL THEN 1 ELSE 0 END) AS sourced`,
        { owner: context.owner }, ['timestamped', 'sourced']);
      const timestamped = Number(decode(coverage.rows[0]?.timestamped ?? '0'));
      const sourced = Number(decode(coverage.rows[0]?.sourced ?? '0'));
      const projectionEntityCount = countValue(projectionNodes.rows);
      const projectionRelationshipCount = countValue(projectionRelationships.rows);
      const legacy = await cypher(client, context.graph,
        `MATCH (n:Entity) WHERE n.owner=$owner AND toLower(n.name)='recurring participation'
         AND coalesce(n.stale,false)=false RETURN count(n) AS graph_count`,
        { owner: context.owner }, ['count'], true);
      const synchronization = syncStatus(context.sync, projectionEntityCount, projectionRelationshipCount);
      if (sources.some(source => source.status === 'failed'
          || source.status === 'current' && Date.parse(source.captured_at) > Date.parse(synchronization.last_succeeded_at))) {
        synchronization.status = 'stale';
      }
      return {
        available: true, scope: 'private', graph: 'apache_age', status: 'ready',
        sync: synchronization,
        counts: { entities: entityCount, relationships: relationshipCount, canonical,
          legacy_participation: { keeper: canonical.legacy_participation, age: countValue(legacy.rows) },
          projected: { entities: projectionEntityCount, relationships: projectionRelationshipCount },
          explorer: { entities: entityCount, relationships: relationshipCount } }, sources,
        labels: {
          nodes: nodeLabels.rows.slice(0, 30).map(row => ({ labels: decode(row.labels), count: decode(row.count) })),
          relationships: edgeLabels.rows.slice(0, 30).map(row => ({ name: decode(row.name), count: decode(row.count) })),
          truncated: nodeLabels.rows.length > 30 || edgeLabels.rows.length > 30,
        },
        entity_types: entityTypes.rows.slice(0, 50).map(row => ({ name: decode(row.name), count: decode(row.count) })),
        relationship_types: relationshipTypes.rows.slice(0, 50).map(row => ({ name: decode(row.name), count: decode(row.count) })),
        types_truncated: entityTypes.rows.length > 50 || relationshipTypes.rows.length > 50,
        timestamp_coverage: { available: timestamped > 0, timestamped, total: relationshipCount },
        provenance_coverage: { available: sourced > 0, sourced, total: relationshipCount },
      };
    });
  }

  async function landscape(owner, input = {}) {
    const dimension = input.dimension === undefined ? 'type' : input.dimension;
    if (!['type', 'source'].includes(dimension)) throw new KeeperError('dimension must be type or source');
    const type = input.type === undefined ? null : text(input.type, 'type', 120);
    const source = input.source === undefined ? null : text(input.source, 'source', 80);
    const filtered = alias => `($type IS NULL OR coalesce(${alias}.category,${alias}.concept)=$type)
      AND ($type IS NOT NULL OR NOT (coalesce(${alias}.category,${alias}.concept,'') IN ['communication_address','conversation','messaging_channel']))
      AND ($source IS NULL OR coalesce(${alias}.source_system,'unknown')=$source)`;
    const key = alias => dimension === 'source' ? `coalesce(${alias}.source_system,'unknown')`
      : `coalesce(${alias}.category,${alias}.concept,'unknown')`;
    return withGraph(owner, async (client, context) => {
      if (!context.exists) return { aggregates: [], relationships: [], totals: { entities: 0, relationships: 0 }, truncated: false, revision: null };
      const params = { owner: context.owner, type, source };
      const groups = await cypher(client, context.graph,
        `MATCH (n:Entity) WHERE n.owner=$owner AND coalesce(n.stale,false)=false AND ${filtered('n')}
         RETURN ${key('n')} AS name,count(n) AS members ORDER BY members DESC,name LIMIT 101`,
        params, ['name', 'members']);
      const edges = await cypher(client, context.graph,
        `MATCH (a:Entity)-[r:Relation]->(b:Entity)
         WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner
           AND ${filtered('a')} AND ${filtered('b')}
           AND coalesce(a.stale,false)=false AND coalesce(b.stale,false)=false AND coalesce(r.stale,false)=false
         RETURN ${key('a')} AS source,${key('b')} AS target,count(r) AS relations
         ORDER BY relations DESC,source,target LIMIT 201`, params, ['source', 'target', 'relations']);
      const totals = await cypher(client, context.graph,
        `MATCH (n:Entity) WHERE n.owner=$owner AND coalesce(n.stale,false)=false AND ${filtered('n')} RETURN count(n) AS entities`,
        params, ['entities']);
      const relationshipTotals = await cypher(client, context.graph,
        `MATCH (a:Entity)-[r:Relation]->(b:Entity) WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner
         AND ${filtered('a')} AND ${filtered('b')}
         AND coalesce(a.stale,false)=false AND coalesce(b.stale,false)=false AND coalesce(r.stale,false)=false
         RETURN count(r) AS relationships`, params, ['relationships']);
      const id = value => `aggregate:${dimension}:${value}`;
      const aggregates = groups.rows.slice(0, 100).map(row => {
        const value = decode(row.name);
        return { id: id(value), name: value, type: 'aggregate', count: Number(decode(row.members)),
          relationship_count: 0, dimension, value };
      });
      const selected = new Map(aggregates.map(group => [group.id, group]));
      const relationships = edges.rows.slice(0, 200).map(row => ({
        source: id(decode(row.source)), target: id(decode(row.target)), count: Number(decode(row.relations)),
      })).filter(edge => selected.has(edge.source) && selected.has(edge.target));
      // Incident counts must include edges beyond the bounded cluster-edge display.
      const incident = await cypher(client, context.graph,
        `MATCH (n:Entity)-[r:Relation]-(neighbor:Entity) WHERE n.owner=$owner AND neighbor.owner=$owner
         AND r.owner=$owner AND ${key('n')} IN $groups AND ${filtered('n')}
         AND coalesce(n.stale,false)=false AND coalesce(r.stale,false)=false
         RETURN ${key('n')} AS name,count(r) AS relations ORDER BY name`,
        { ...params, groups: aggregates.map(group => group.value) }, ['name', 'relations']);
      for (const row of incident.rows) {
        const group = selected.get(id(decode(row.name)));
        if (group) group.relationship_count = Number(decode(row.relations));
      }
      return { aggregates, relationships, dimension, revision: context.sync?.revision || null,
        totals: { entities: countValue(totals.rows, 'entities'), relationships: countValue(relationshipTotals.rows, 'relationships') },
        truncated: groups.rows.length > 100 || edges.rows.length > 200 };
    });
  }

  async function universe(owner, input = {}) {
    const limit = input.limit === undefined ? 60 : input.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_UNIVERSE_NODES) {
      throw new KeeperError(`limit must be an integer from 1 to ${MAX_UNIVERSE_NODES}`);
    }
    const includeStale = input.include_stale === undefined ? false : input.include_stale;
    if (typeof includeStale !== 'boolean') throw new KeeperError('include_stale must be a boolean');
    const type = input.type === undefined ? null : text(input.type, 'type', 120);
    const source = input.source === undefined ? null : text(input.source, 'source', 80);
    return withGraph(owner, async (client, context) => {
      if (!context.exists) return { nodes: [], relationships: [], truncated: false };
      const fields = ['id', 'name', 'type', 'stale', 'source_system', 'evidence_class', 'observed_at', 'created_at', 'projection_relevance', 'relevance_signals'];
      const eligible = visibleStatement(
        `MATCH (n:Entity) WHERE n.owner=$owner AND ($includeStale=true OR coalesce(n.stale,false)=false)
           AND ($type IS NULL OR coalesce(n.category,n.concept)=$type)
           AND ($type IS NOT NULL OR NOT (coalesce(n.category,n.concept,'') IN ['communication_address','conversation','messaging_channel']))
           AND ($source IS NULL OR coalesce(n.source_system,'unknown')=$source)
         RETURN n.entity_id AS id,n.name AS name,coalesce(n.category,n.concept) AS type,n.stale AS stale,
           n.source_system AS source_system,n.evidence_class AS evidence_class,n.observed_at AS observed_at,
           n.created_at AS created_at,coalesce(n.projection_relevance,0) AS projection_relevance,
           n.relevance_signals AS relevance_signals,id(n) AS native_id`);
      const total = 'coalesce(sum((d.degree::text)::bigint),0)';
      // Rank the complete eligible set before bounding it; degree is only a tie-breaker.
      const nodes = await client.query(
        `WITH eligible AS MATERIALIZED (
           SELECT ${[...fields, 'native_id'].join(',')}
           FROM ag_catalog.cypher('${context.graph}', $eligible$${eligible}$eligible$, $1::ag_catalog.agtype)
           AS (${[...fields, 'native_id'].map(name => `${name} ag_catalog.agtype`).join(',')})
         ), degrees AS MATERIALIZED (
           SELECT native_id,degree FROM ag_catalog.cypher('${context.graph}', $degrees$
             MATCH (n:Entity)-[r:Relation]-() WHERE r.owner=$owner AND coalesce(r.stale,false)=false
             RETURN id(n) AS native_id,count(r) AS degree
           $degrees$, $1::ag_catalog.agtype) AS (native_id ag_catalog.agtype,degree ag_catalog.agtype)
         ), ranked AS (
         SELECT ${fields.map(name => 'e.' + name).join(',')},${total}::text::ag_catalog.agtype AS degree,
           row_number() OVER (PARTITION BY e.type ORDER BY (e.projection_relevance::text)::numeric DESC,${total} DESC,e.id) AS domain_rank
         FROM eligible e LEFT JOIN degrees d ON d.native_id=e.native_id
         GROUP BY ${fields.map(name => 'e.' + name).join(',')}
         )
         SELECT ${fields.join(',')},degree FROM ranked
         ORDER BY CASE WHEN (projection_relevance::text)::numeric>=5 THEN 0 ELSE 1 END,
           domain_rank,(projection_relevance::text)::numeric DESC,(degree::text)::bigint DESC,id LIMIT $2::integer`,
        [JSON.stringify({ owner: context.owner, includeStale, type, source,
          visibleCommunicationIds: visibility.get(client) || [] }), limit + 1]);
      const truncated = nodes.rows.length > limit;
      const selected = nodes.rows.slice(0, limit).map(row => Object.fromEntries(
        Object.entries(row).map(([name, value]) => [name, decode(value)])));
      const ids = selected.map(node => node.id);
      if (!ids.length) return { nodes: selected, relationships: [], truncated };
      const edges = await cypher(client, context.graph,
        `MATCH (a:Entity)-[r:Relation]->(b:Entity)
         WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner
           AND a.entity_id IN $ids AND b.entity_id IN $ids
           AND ($includeStale=true OR coalesce(r.stale,false)=false)
         RETURN a.entity_id AS source,b.entity_id AS target,r.predicate AS predicate,
           r.observation_id AS observation_id,r.stale AS stale,r.evidence_class AS evidence_class
         ORDER BY source,target,predicate LIMIT $limit`,
        { owner: context.owner, ids, includeStale, limit: MAX_UNIVERSE_RELATIONSHIPS + 1 },
        ['source', 'target', 'predicate', 'observation_id', 'stale', 'evidence_class']);
      return {
        nodes: selected,
        selection: 'projection_relevance', revision: context.sync?.revision || null,
        relationships: edges.rows.slice(0, MAX_UNIVERSE_RELATIONSHIPS).map(row => ({
          source: decode(row.source), target: decode(row.target), predicate: decode(row.predicate),
          observation_id: decode(row.observation_id), stale: decode(row.stale),
          evidence_class: decode(row.evidence_class),
        })),
        truncated: truncated || edges.rows.length > MAX_UNIVERSE_RELATIONSHIPS,
      };
    });
  }

  async function search(owner, input = {}) {
    const query = text(input.query, 'query', 120).toLowerCase();
    const limit = input.limit === undefined ? 20 : input.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) {
      throw new KeeperError(`limit must be an integer from 1 to ${MAX_RESULTS}`);
    }
    return withGraph(owner, async (client, context) => {
      if (!context.exists) return { results: [], truncated: false };
      const result = await cypher(client, context.graph,
        `MATCH (n:Entity) WHERE n.owner=$owner AND coalesce(n.stale,false)=false
          AND (toLower(coalesce(n.name,'')) CONTAINS $query
            OR toLower(coalesce(n.concept,'')) CONTAINS $query OR toLower(coalesce(n.category,'')) CONTAINS $query)
         RETURN n.entity_id AS id,n.name AS name,coalesce(n.category,n.concept) AS type,n.source_system AS source_system,
           n.category AS category,n.evidence_class AS evidence_class
         ORDER BY n.name,n.entity_id LIMIT $limit`,
        { owner: context.owner, query, limit: limit + 1 }, ['id', 'name', 'type', 'source_system', 'category', 'evidence_class']);
      return {
        results: result.rows.slice(0, limit).map(row => Object.fromEntries(
          Object.entries(row).map(([name, value]) => [name, decode(value)]))),
        truncated: result.rows.length > limit,
      };
    });
  }

  async function neighborhood(owner, input = {}) {
    const start = uuid(input.entity_id, 'entity_id');
    const depth = input.depth === undefined ? 1 : input.depth;
    if (!Number.isInteger(depth) || depth < 1 || depth > 3) {
      throw new KeeperError('depth must be an integer from 1 to 3');
    }
    const direction = input.direction === undefined ? 'any' : input.direction;
    if (!['any', 'incoming', 'outgoing'].includes(direction)) throw new KeeperError('Invalid neighborhood direction');
    const predicate = input.predicate === undefined ? null : text(input.predicate, 'predicate', 120);
    const sourceFilter = input.source === undefined ? null : text(input.source, 'source', 80);
    const limit = input.limit === undefined ? MAX_RESULTS : input.limit;
    const offset = input.offset === undefined ? 0 : input.offset;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) throw new KeeperError('Invalid neighborhood limit');
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000) throw new KeeperError('Invalid neighborhood offset');
    return withGraph(owner, async (client, context) => {
      if (!context.exists) throw new KeeperError('Entity not found', 404);
      const root = await cypher(client, context.graph,
        `MATCH (n:Entity {owner:$owner,entity_id:$start})
         WHERE n.owner=$owner AND coalesce(n.stale,false)=false
         RETURN n.entity_id AS id,n.name AS name,coalesce(n.category,n.concept) AS type,
           n.source_system AS source_system,n.evidence_class AS evidence_class`,
        { owner: context.owner, start }, ['id', 'name', 'type', 'source_system', 'evidence_class']);
      if (!root.rows.length) throw new KeeperError('Entity not found', 404);
      const nodeMap = new Map([[start, {
        id: start, name: decode(root.rows[0].name), type: decode(root.rows[0].type), depth: 0,
        source_system: decode(root.rows[0].source_system), evidence_class: decode(root.rows[0].evidence_class),
      }]]);
      const edgeMap = new Map();
      let frontier = [start];
      let truncated = false;
      for (let level = 1; level <= depth && frontier.length; level++) {
        const remaining = limit - edgeMap.size;
        if (remaining <= 0) { truncated = true; break; }
        const found = await cypher(client, context.graph,
          `MATCH (a:Entity)-[r:Relation]->(b:Entity)
           WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner
             AND (($direction='any' AND (a.entity_id IN $frontier OR b.entity_id IN $frontier))
               OR ($direction='incoming' AND b.entity_id IN $frontier)
               OR ($direction='outgoing' AND a.entity_id IN $frontier))
             AND coalesce(r.stale,false)=false AND coalesce(a.stale,false)=false AND coalesce(b.stale,false)=false
             AND ($predicate IS NULL OR r.predicate=$predicate)
             AND ($sourceFilter IS NULL OR r.source_system=$sourceFilter)
             AND NOT r.observation_id IN $seen
           RETURN a.entity_id AS source,a.name AS source_name,coalesce(a.category,a.concept) AS source_type,
             b.entity_id AS target,b.name AS target_name,coalesce(b.category,b.concept) AS target_type,
             r.observation_id AS observation_id,r.revision AS revision,r.predicate AS predicate,
             r.source_system AS source_system,r.source_key AS source_key,r.observed_at AS observed_at,
             a.evidence_class AS source_evidence_class,b.evidence_class AS target_evidence_class,r.evidence_class AS evidence_class,
             r.stale AS stale
           ORDER BY source,target,observation_id SKIP $offset LIMIT $limit`,
          { owner: context.owner, frontier, direction, predicate, sourceFilter,
            seen: [...edgeMap.keys()], offset: level === 1 ? offset : 0, limit: remaining + 1 },
          ['source', 'source_name', 'source_type', 'target', 'target_name', 'target_type',
            'observation_id', 'revision', 'predicate', 'source_system', 'source_key', 'observed_at',
            'source_evidence_class', 'target_evidence_class', 'evidence_class', 'stale']);
        if (found.rows.length > remaining) truncated = true;
        const next = new Set();
        for (const row of found.rows.slice(0, remaining)) {
          const source = decode(row.source);
          const target = decode(row.target);
          if (!nodeMap.has(source)) {
            nodeMap.set(source, { id: source, name: decode(row.source_name), type: decode(row.source_type), depth: level,
              evidence_class: decode(row.source_evidence_class) });
            next.add(source);
          }
          if (!nodeMap.has(target)) {
            nodeMap.set(target, { id: target, name: decode(row.target_name), type: decode(row.target_type), depth: level,
              evidence_class: decode(row.target_evidence_class) });
            next.add(target);
          }
          const observationId = decode(row.observation_id);
          if (observationId) edgeMap.set(observationId, {
            source, target, observation_id: observationId, revision: decode(row.revision),
            predicate: decode(row.predicate), source_system: decode(row.source_system),
            source_key: decode(row.source_key), observed_at: decode(row.observed_at), stale: decode(row.stale),
            evidence_class: decode(row.evidence_class),
          });
        }
        frontier = [...next].filter(id => !frontier.includes(id));
      }
      return { root: nodeMap.get(start), nodes: [...nodeMap.values()], relationships: [...edgeMap.values()], truncated,
        next_offset: truncated ? offset + limit : null, revision: context.sync?.revision || null };
    });
  }

  async function paths(owner, input = {}) {
    const start = uuid(input.start_id, 'start_id');
    const end = uuid(input.end_id, 'end_id');
    const depth = input.depth === undefined ? 3 : input.depth;
    if (!Number.isInteger(depth) || depth < 1 || depth > 3) {
      throw new KeeperError('depth must be an integer from 1 to 3');
    }
    const direction = input.direction === undefined ? 'any' : input.direction;
    if (!['outgoing', 'incoming', 'any'].includes(direction)) {
      throw new KeeperError('direction must be outgoing, incoming, or any');
    }
    const predicate = input.predicate === undefined ? null : text(input.predicate, 'predicate', 120);
    return withGraph(owner, async (client, context) => {
      if (!context.exists) return { paths: [], truncated: false };
      const paths = [];
      let truncated = false;
      for (let hops = 1; hops <= depth && paths.length < 50; hops++) {
        const nodes = Array.from({ length: hops + 1 }, (_, index) => `n${index}`);
        const edges = Array.from({ length: hops }, (_, index) => `r${index}`);
        const pattern = nodes.map((node, index) => {
          if (index === 0) return `(${node}:Entity {owner:$owner,entity_id:$start})`;
          const relationship = direction === 'outgoing' ? `-[${edges[index - 1]}:Relation]->`
            : direction === 'incoming' ? `<-[${edges[index - 1]}:Relation]-` : `-[${edges[index - 1]}:Relation]-`;
          const entity = index === hops ? `(${node}:Entity {owner:$owner,entity_id:$end})` : `(${node}:Entity)`;
          return relationship + entity;
        }).join('');
        const where = [
          'n0.entity_id=$start', `n${hops}.entity_id=$end`,
          ...nodes.map(node => `${node}.owner=$owner`),
          ...edges.map(edge => `${edge}.owner=$owner`),
          ...nodes.map(node => `coalesce(${node}.stale,false)=false`),
          ...edges.map(edge => `coalesce(${edge}.stale,false)=false`),
          ...edges.map(edge => `($predicate IS NULL OR ${edge}.predicate=$predicate)`),
        ];
        for (let left = 0; left < nodes.length; left++) {
          for (let right = left + 1; right < nodes.length; right++) where.push(`${nodes[left]}.entity_id<>${nodes[right]}.entity_id`);
        }
        const columns = [...nodes.map((_, index) => `node${index}`), ...edges.map((_, index) => `edge${index}`)];
        const returned = [
          ...nodes.map((node, index) => `${node}.entity_id AS node${index}`),
          ...edges.map((edge, index) => `${edge}.observation_id AS edge${index}`),
        ];
        const result = await cypher(client, context.graph,
          `MATCH ${pattern} WHERE ${where.join(' AND ')}
           RETURN ${returned.join(',')} ORDER BY ${columns.join(',')} LIMIT $limit`,
          { owner: context.owner, start, end, predicate, limit: 51 - paths.length },
          columns);
        const remaining = 50 - paths.length;
        if (result.rows.length > remaining) truncated = true;
        for (const row of result.rows.slice(0, remaining)) {
          paths.push({
            depth: hops,
            entities: nodes.map((_, index) => decode(row[`node${index}`])),
            relationships: edges.map((_, index) => decode(row[`edge${index}`])),
          });
        }
      }
      const ids = [...new Set(paths.flatMap(path => path.entities))];
      const observationIds = [...new Set(paths.flatMap(path => path.relationships))];
      const nodeRows = ids.length ? await cypher(client, context.graph,
        `MATCH (n:Entity) WHERE n.owner=$owner AND n.entity_id IN $ids
         RETURN n.entity_id AS id,n.name AS name,coalesce(n.category,n.concept) AS type,
           n.evidence_class AS evidence_class,n.source_system AS source_system ORDER BY id`,
        { owner: context.owner, ids }, ['id', 'name', 'type', 'evidence_class', 'source_system']) : { rows: [] };
      const edgeRows = observationIds.length ? await cypher(client, context.graph,
        `MATCH (a:Entity)-[r:Relation]->(b:Entity) WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner
         AND r.observation_id IN $ids RETURN a.entity_id AS source,b.entity_id AS target,
         r.observation_id AS observation_id,r.predicate AS predicate,r.source_system AS source_system,r.evidence_class AS evidence_class
         ORDER BY observation_id`, { owner: context.owner, ids: observationIds },
        ['source', 'target', 'observation_id', 'predicate', 'source_system', 'evidence_class']) : { rows: [] };
      const decoded = rows => rows.map(row => Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, decode(value)])));
      return { paths, nodes: decoded(nodeRows.rows), edges: decoded(edgeRows.rows), truncated,
        revision: context.sync?.revision || null };
    });
  }

  async function timeline(owner, input = {}) {
    const limit = input.limit === undefined ? 100 : input.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) {
      throw new KeeperError(`limit must be an integer from 1 to ${MAX_RESULTS}`);
    }
    const from = input.from === undefined ? null : timestamp(input.from, 'from');
    const to = input.to === undefined ? null : timestamp(input.to, 'to');
    const timeField = input.timestamp_kind === undefined ? 'observed_at' : input.timestamp_kind;
    if (!['observed_at', 'recorded_at', 'valid_from', 'valid_until'].includes(timeField)) throw new KeeperError('Invalid timestamp_kind');
    if (from && to && Date.parse(from) >= Date.parse(to)) throw new KeeperError('from must be earlier than to');
    return withGraph(owner, async (client, context) => {
      if (!context.exists) return { available: false, reason: 'Graph has not been initialized', events: [] };
      const result = await cypher(client, context.graph,
        `MATCH (a:Entity)-[r:Relation]->(b:Entity)
         WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner AND r.${timeField} IS NOT NULL
           AND coalesce(r.stale,false)=false
           AND ($from IS NULL OR r.${timeField} >= $from)
           AND ($to IS NULL OR r.${timeField} < $to)
         RETURN r.observation_id AS observation_id,r.revision AS revision,r.predicate AS predicate,
           r.observed_at AS observed_at,r.source_system AS source_system,r.source_key AS source_key,
           r.evidence_class AS evidence_class,
           a.entity_id AS source,a.name AS source_name,b.entity_id AS target,b.name AS target_name,
           coalesce(a.category,a.concept) AS source_type,coalesce(b.category,b.concept) AS target_type,
           r.recorded_at AS recorded_at,r.valid_from AS valid_from,r.valid_until AS valid_until,r.${timeField} AS time
         ORDER BY time,r.observation_id LIMIT $limit`,
        { owner: context.owner, from, to, limit: limit + 1 },
        ['observation_id', 'revision', 'predicate', 'observed_at', 'source_system', 'source_key', 'evidence_class',
          'source', 'source_name', 'target', 'target_name', 'source_type', 'target_type', 'recorded_at', 'valid_from', 'valid_until', 'time']);
      return {
        available: result.rows.length > 0,
        timestamp_kind: timeField,
        reason: result.rows.length ? null : 'No timestamped relationships match this range',
        events: result.rows.slice(0, limit).map(row => Object.fromEntries(
          Object.entries(row).map(([key, value]) => [key, decode(value)]))),
        truncated: result.rows.length > limit,
      };
    });
  }

  async function provenance(owner, input = {}) {
    const observationId = input.observation_id === undefined ? null : uuid(input.observation_id, 'observation_id');
    const entityId = input.entity_id === undefined ? null : uuid(input.entity_id, 'entity_id');
    if (!observationId && !entityId) throw new KeeperError('observation_id or entity_id is required');
    const limit = input.limit === undefined ? 50 : input.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) {
      throw new KeeperError(`limit must be an integer from 1 to ${MAX_RESULTS}`);
    }
    return withGraph(owner, async (client, context) => {
      if (!context.exists) return { available: false, records: [] };
      const result = await cypher(client, context.graph,
        `MATCH (a:Entity)-[r:Relation]->(b:Entity)
         WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner
           AND ($observation IS NULL OR r.observation_id=$observation)
           AND ($entity IS NULL OR a.entity_id=$entity OR b.entity_id=$entity)
         RETURN r.observation_id AS observation_id,r.revision AS revision,r.predicate AS predicate,
           r.source_system AS source_system,r.source_key AS source_key,r.observed_at AS observed_at,
           r.valid_from AS valid_from,r.valid_until AS valid_until,r.recorded_at AS recorded_at,
           r.evidence_class AS evidence_class,r.derivation_status AS derivation_status,r.method AS method,r.pipeline_version AS pipeline_version,
           a.entity_id AS source,a.name AS source_name,b.entity_id AS target,b.name AS target_name,
           coalesce(a.category,a.concept) AS source_type,coalesce(b.category,b.concept) AS target_type
         ORDER BY r.observation_id,r.revision LIMIT $limit`,
        { owner: context.owner, observation: observationId, entity: entityId, limit: limit + 1 },
        ['observation_id', 'revision', 'predicate', 'source_system', 'source_key', 'observed_at',
          'valid_from', 'valid_until', 'recorded_at', 'evidence_class', 'derivation_status', 'method', 'pipeline_version',
          'source', 'source_name', 'target', 'target_name', 'source_type', 'target_type']);
      const records = result.rows.slice(0, limit).map(row => Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, decode(value)])));
      const contentIds = records.filter(row => row.source_system === 'athena:content').map(row => row.observation_id);
      if (contentIds.length) {
        const evidence = (await client.query(`SELECT o.id,o.revision,r.value->'provenance' AS evidence
          FROM keeper.observations o JOIN keeper.revisions r
            ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
          WHERE o.owner=$1 AND o.id=ANY($2::uuid[]) AND r.source_system='athena:content' AND r.status='asserted'`,
        [context.owner, contentIds])).rows;
        for (const record of records) {
          const current = evidence.find(row => row.id === record.observation_id && row.revision === record.revision);
          if (current) {
            record.content_evidence = current.evidence;
            record.evidence_sources = [...new Set((current.evidence || []).map(ref => ref.source))];
          }
        }
      }
      return {
        available: records.some(row => row.source_system && row.source_key),
        records, truncated: result.rows.length > limit,
      };
    });
  }

  async function health(owner) {
    const data = await overview(owner);
    if (data.status === 'empty') {
      return { status: 'uninitialized', scope: data.scope, sync: data.sync, checks: [] };
    }
    const findings = await withGraph(owner, async (client, context) => {
      const read = async (statement, columns) => (await cypher(client, context.graph, statement,
        { owner: context.owner }, columns)).rows.map(row => Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, decode(value)])));
      const orphans = await read(
        `MATCH (n:Entity) WHERE n.owner=$owner AND coalesce(n.stale,false)=false AND NOT EXISTS((n)--())
         RETURN n.entity_id AS id,n.name AS name,n.concept AS type ORDER BY id LIMIT 101`, ['id', 'name', 'type']);
      const degree = await read(
        `MATCH (n:Entity)-[r:Relation]-() WHERE n.owner=$owner AND r.owner=$owner
         AND coalesce(r.stale,false)=false AND coalesce(n.stale,false)=false
         RETURN n.entity_id AS id,n.name AS name,n.concept AS type,count(r) AS degree
         ORDER BY degree DESC,id LIMIT 21`, ['id', 'name', 'type', 'degree']);
      const gaps = await read(
        `MATCH (a:Entity)-[r:Relation]->(b:Entity) WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner
         AND (r.source_system IS NULL OR r.source_key IS NULL)
         RETURN a.entity_id AS source,b.entity_id AS target,r.observation_id AS observation_id
         ORDER BY source,target LIMIT 101`, ['source', 'target', 'observation_id']);
      const duplicates = await read(
        `MATCH (n:Entity) WHERE n.owner=$owner AND coalesce(n.stale,false)=false
         RETURN toLower(n.name) AS name,coalesce(n.category,n.concept) AS type,count(n) AS members
         ORDER BY members DESC,name LIMIT 101`, ['name', 'type', 'members']);
      const groups = duplicates.filter(row => row.members > 1).slice(0, 100)
        .map(row => ({ name: row.name, type: row.type, count: row.members, members: [] }));
      if (groups.length) {
        const members = await cypher(client, context.graph,
          `MATCH (n:Entity) WHERE n.owner=$owner AND coalesce(n.stale,false)=false
           AND toLower(n.name) IN $names AND coalesce(n.category,n.concept) IN $types
           RETURN n.entity_id AS id,n.name AS name,coalesce(n.category,n.concept) AS type
           ORDER BY name,type,id LIMIT 501`,
          { owner: context.owner, names: groups.map(group => group.name), types: [...new Set(groups.map(group => group.type))] },
          ['id', 'name', 'type']);
        for (const raw of members.rows.slice(0, 500)) {
          const member = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, decode(value)]));
          const group = groups.find(item => item.name === member.name.toLowerCase() && item.type === member.type);
          if (group && group.members.length < 10) group.members.push(member);
        }
        for (const group of groups) group.members_truncated = group.members.length < group.count;
      }
      return [
        { key: 'orphans', status: orphans.length ? 'concern' : 'ok', nodes: orphans.slice(0, 100),
          count: orphans.length > 100 ? null : orphans.length, truncated: orphans.length > 100 },
        { key: 'high_degree', status: 'measured', nodes: degree.slice(0, 20), measure: 'incident_relationship_records',
          truncated: degree.length > 20 },
        { key: 'provenance_gaps', status: gaps.length ? 'concern' : 'ok', relationships: gaps.slice(0, 100),
          count: gaps.length > 100 ? null : gaps.length, truncated: gaps.length > 100 },
        { key: 'duplicate_candidates', status: 'unresolved', groups,
          basis: 'Same case-folded name and type, not identity equivalence', truncated: duplicates.length > 100 },
        { key: 'connected_components', status: 'unknown', reason: 'Component census not computed by bounded health query' },
      ];
    });
    const content = data.sources.find(source => source.source_system === 'athena:content');
    if (content?.content_intelligence) findings.push({ key: 'content_discovery',
      status: content.content_intelligence.failed_batches ? 'concern' : 'measured',
      captured_at: content.captured_at, ...content.content_intelligence });
    const identity = data.sources.find(source => source.source_system === 'athena:identity-reconciliation');
    if (identity) findings.push({ ...identity, key: 'identity_reconciliation',
      status: identity.unresolved || identity.coverage === 'partial' ? 'concern'
        : identity.coverage === 'complete' && Number.isInteger(identity.unresolved) ? 'measured' : 'unknown' });
    if (data.counts.legacy_participation) findings.push({ key: 'legacy_participation',
      status: data.counts.legacy_participation.keeper === 0 && data.counts.legacy_participation.age === 0 ? 'ok' : 'concern',
      counts: data.counts.legacy_participation, basis: 'Current canonical revisions and active AGE vertices, including hidden legacy groups' });
    return {
      status: data.sync.status === 'current' ? 'healthy' : 'stale',
      scope: data.scope, sync: data.sync, findings, sources: data.sources,
      checks: [
        { key: 'projection_counts', status: data.sync.status === 'current' ? 'ok' : 'stale',
          canonical: data.counts.canonical, projected: data.counts.projected, explorer: data.counts.explorer },
        { key: 'timestamps', status: data.timestamp_coverage.available ? 'available' : 'unknown',
          count: data.timestamp_coverage.timestamped, total: data.timestamp_coverage.total },
        { key: 'provenance', status: data.provenance_coverage.available ? 'available' : 'unknown',
          count: data.provenance_coverage.sourced, total: data.provenance_coverage.total },
      ],
    };
  }

  return { overview, landscape, universe, search, neighborhood, paths, timeline, provenance, health };
}

module.exports = { createKeeperGraphExplorer };
