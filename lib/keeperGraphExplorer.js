'use strict';

const { KeeperError, text, uuid, timestamp } = require('./keeperKnowledge');
const { ensureAgeLoaded, graphName, MAX_ENTITIES, MAX_RELATIONSHIPS } = require('./keeperExtensions');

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

function createKeeperGraphExplorer(pool, { requireGraph } = {}) {
  if (typeof requireGraph !== 'function') throw new Error('Keeper graph capability check is required');

  async function cypher(client, graph, statement, params, columns) {
    // AGE's text cast unquotes strings; decode needs the raw agtype representation.
    return client.query(
      `SELECT ${columns.join(',')}
       FROM ag_catalog.cypher('${graph}', $keeper$${statement}$keeper$, $1::ag_catalog.agtype)
       AS (${columns.map(name => `${name} ag_catalog.agtype`).join(',')})`,
      [JSON.stringify(params)]);
  }

  async function withGraph(owner, callback) {
    await requireGraph();
    const scope = text(owner, 'owner');
    const graph = graphName(scope);
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query("SET LOCAL lock_timeout='3s'");
      await ensureAgeLoaded(client);
      await client.query('SET LOCAL search_path=ag_catalog,keeper,public');
      const catalog = await client.query(
        `SELECT graphid,namespace::oid AS namespace_oid,namespace::text AS namespace_name
         FROM ag_catalog.ag_graph WHERE name=$1`, [graph]);
      const exists = catalog.rows.length > 0;
      if (exists && (catalog.rows[0].namespace_name !== graph
          || String(catalog.rows[0].graphid) !== String(catalog.rows[0].namespace_oid))) {
        throw new KeeperError('Keeper graph namespace identity mismatch', 503);
      }
      const state = await client.query(
        `SELECT revision,source_fingerprint,entity_count,relationship_count,
           timestamped_relationship_count,provenance_relationship_count,last_succeeded_at
         FROM keeper.graph_sync_state WHERE owner=$1`, [scope]);
      const result = await callback(client, { owner: scope, graph, exists, sync: state.rows[0] || null });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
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
      if (!context.exists) {
        return {
          available: true, scope: 'private', graph: 'apache_age', status: 'empty',
          sync: syncStatus(context.sync, 0, 0), counts: { entities: 0, relationships: 0 },
          labels: { nodes: [], relationships: [] }, entity_types: [], relationship_types: [],
          timestamp_coverage: { available: false, timestamped: 0, total: 0 },
          provenance_coverage: { available: false, sourced: 0, total: 0 },
        };
      }
      const nodes = await cypher(client, context.graph,
        `MATCH (n:Entity) WHERE n.owner=$owner RETURN count(n) AS graph_count`,
        { owner: context.owner }, ['count']);
      const relationships = await cypher(client, context.graph,
        `MATCH ()-[r:Relation]->() WHERE r.owner=$owner RETURN count(r) AS graph_count`,
        { owner: context.owner }, ['count']);
      const entityCount = countValue(nodes.rows);
      const relationshipCount = countValue(relationships.rows);
      const entityTypes = await cypher(client, context.graph,
        `MATCH (n:Entity) WHERE n.owner=$owner
         RETURN n.concept AS name,count(n) AS graph_count ORDER BY name LIMIT 51`,
        { owner: context.owner }, ['name', 'count']);
      const relationshipTypes = await cypher(client, context.graph,
        `MATCH ()-[r:Relation]->() WHERE r.owner=$owner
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
        { owner: context.owner }, ['count']);
      const projectionRelationships = await cypher(client, context.graph,
        `MATCH ()-[r:Relation]->() WHERE r.owner=$owner AND r.projection_source='keeper'
         RETURN count(r) AS graph_count`,
        { owner: context.owner }, ['count']);
      const coverage = await cypher(client, context.graph,
        `MATCH ()-[r:Relation]->() WHERE r.owner=$owner
         RETURN sum(CASE WHEN r.observed_at IS NOT NULL THEN 1 ELSE 0 END) AS timestamped,
           sum(CASE WHEN r.source_system IS NOT NULL AND r.source_key IS NOT NULL THEN 1 ELSE 0 END) AS sourced`,
        { owner: context.owner }, ['timestamped', 'sourced']);
      const timestamped = Number(decode(coverage.rows[0]?.timestamped ?? '0'));
      const sourced = Number(decode(coverage.rows[0]?.sourced ?? '0'));
      const projectionEntityCount = countValue(projectionNodes.rows);
      const projectionRelationshipCount = countValue(projectionRelationships.rows);
      return {
        available: true, scope: 'private', graph: 'apache_age', status: 'ready',
        sync: syncStatus(context.sync, projectionEntityCount, projectionRelationshipCount),
        counts: { entities: entityCount, relationships: relationshipCount },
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

  async function universe(owner, input = {}) {
    const limit = input.limit === undefined ? 60 : input.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_UNIVERSE_NODES) {
      throw new KeeperError(`limit must be an integer from 1 to ${MAX_UNIVERSE_NODES}`);
    }
    const includeStale = input.include_stale === undefined ? false : input.include_stale;
    if (typeof includeStale !== 'boolean') throw new KeeperError('include_stale must be a boolean');
    return withGraph(owner, async (client, context) => {
      if (!context.exists) return { nodes: [], relationships: [], truncated: false };
      const nodes = await cypher(client, context.graph,
        `MATCH (n:Entity) WHERE n.owner=$owner AND ($includeStale=true OR coalesce(n.stale,false)=false)
         RETURN n.entity_id AS id,n.name AS name,n.concept AS type,n.stale AS stale
         ORDER BY n.entity_id LIMIT $limit`,
        { owner: context.owner, includeStale, limit: limit + 1 }, ['id', 'name', 'type', 'stale']);
      const truncated = nodes.rows.length > limit;
      const selected = nodes.rows.slice(0, limit).map(row => ({
        id: decode(row.id), name: decode(row.name), type: decode(row.type), stale: decode(row.stale),
      }));
      const ids = selected.map(node => node.id);
      if (!ids.length) return { nodes: selected, relationships: [], truncated };
      const edges = await cypher(client, context.graph,
        `MATCH (a:Entity)-[r:Relation]->(b:Entity)
         WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner
           AND a.entity_id IN $ids AND b.entity_id IN $ids
         RETURN a.entity_id AS source,b.entity_id AS target,r.predicate AS predicate,
           r.observation_id AS observation_id,r.stale AS stale
         ORDER BY source,target,predicate LIMIT $limit`,
        { owner: context.owner, ids, limit: MAX_UNIVERSE_RELATIONSHIPS + 1 },
        ['source', 'target', 'predicate', 'observation_id', 'stale']);
      return {
        nodes: selected,
        relationships: edges.rows.slice(0, MAX_UNIVERSE_RELATIONSHIPS).map(row => ({
          source: decode(row.source), target: decode(row.target), predicate: decode(row.predicate),
          observation_id: decode(row.observation_id), stale: decode(row.stale),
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
            OR toLower(coalesce(n.concept,'')) CONTAINS $query)
         RETURN n.entity_id AS id,n.name AS name,n.concept AS type
         ORDER BY n.name,n.entity_id LIMIT $limit`,
        { owner: context.owner, query, limit: limit + 1 }, ['id', 'name', 'type']);
      return {
        results: result.rows.slice(0, limit).map(row => ({
          id: decode(row.id), name: decode(row.name), type: decode(row.type),
        })),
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
    return withGraph(owner, async (client, context) => {
      if (!context.exists) throw new KeeperError('Entity not found', 404);
      const root = await cypher(client, context.graph,
        `MATCH (n:Entity {owner:$owner,entity_id:$start})
         RETURN n.entity_id AS id,n.name AS name,n.concept AS type`,
        { owner: context.owner, start }, ['id', 'name', 'type']);
      if (!root.rows.length) throw new KeeperError('Entity not found', 404);
      const nodeMap = new Map([[start, {
        id: start, name: decode(root.rows[0].name), type: decode(root.rows[0].type), depth: 0,
      }]]);
      const edgeMap = new Map();
      let frontier = [start];
      let truncated = false;
      for (let level = 1; level <= depth && frontier.length; level++) {
        const remaining = MAX_RESULTS - edgeMap.size;
        if (remaining <= 0) { truncated = true; break; }
        const found = await cypher(client, context.graph,
          `MATCH (a:Entity)-[r:Relation]->(b:Entity)
           WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner
             AND (a.entity_id IN $frontier OR b.entity_id IN $frontier)
           RETURN a.entity_id AS source,a.name AS source_name,a.concept AS source_type,
             b.entity_id AS target,b.name AS target_name,b.concept AS target_type,
             r.observation_id AS observation_id,r.revision AS revision,r.predicate AS predicate,
             r.source_system AS source_system,r.source_key AS source_key,r.observed_at AS observed_at,
             r.stale AS stale
           ORDER BY source,target,observation_id LIMIT $limit`,
          { owner: context.owner, frontier, limit: remaining + 1 },
          ['source', 'source_name', 'source_type', 'target', 'target_name', 'target_type',
            'observation_id', 'revision', 'predicate', 'source_system', 'source_key', 'observed_at', 'stale']);
        if (found.rows.length > remaining) truncated = true;
        const next = new Set();
        for (const row of found.rows.slice(0, remaining)) {
          const source = decode(row.source);
          const target = decode(row.target);
          if (!nodeMap.has(source)) {
            nodeMap.set(source, { id: source, name: decode(row.source_name), type: decode(row.source_type), depth: level });
            next.add(source);
          }
          if (!nodeMap.has(target)) {
            nodeMap.set(target, { id: target, name: decode(row.target_name), type: decode(row.target_type), depth: level });
            next.add(target);
          }
          const observationId = decode(row.observation_id);
          if (observationId) edgeMap.set(observationId, {
            source, target, observation_id: observationId, revision: decode(row.revision),
            predicate: decode(row.predicate), source_system: decode(row.source_system),
            source_key: decode(row.source_key), observed_at: decode(row.observed_at), stale: decode(row.stale),
          });
        }
        frontier = [...next].filter(id => !frontier.includes(id));
      }
      return { root: nodeMap.get(start), nodes: [...nodeMap.values()], relationships: [...edgeMap.values()], truncated };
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
          ...nodes.map(node => `${node}.owner=$owner`),
          ...edges.map(edge => `${edge}.owner=$owner`),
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
      return { paths, truncated };
    });
  }

  async function timeline(owner, input = {}) {
    const limit = input.limit === undefined ? 100 : input.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) {
      throw new KeeperError(`limit must be an integer from 1 to ${MAX_RESULTS}`);
    }
    const from = input.from === undefined ? null : timestamp(input.from, 'from');
    const to = input.to === undefined ? null : timestamp(input.to, 'to');
    if (from && to && Date.parse(from) >= Date.parse(to)) throw new KeeperError('from must be earlier than to');
    return withGraph(owner, async (client, context) => {
      if (!context.exists) return { available: false, reason: 'Graph has not been initialized', events: [] };
      const result = await cypher(client, context.graph,
        `MATCH (a:Entity)-[r:Relation]->(b:Entity)
         WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner AND r.observed_at IS NOT NULL
           AND ($from IS NULL OR r.observed_at >= $from)
           AND ($to IS NULL OR r.observed_at < $to)
         RETURN r.observation_id AS observation_id,r.revision AS revision,r.predicate AS predicate,
           r.observed_at AS observed_at,r.source_system AS source_system,r.source_key AS source_key,
           a.entity_id AS source,a.name AS source_name,b.entity_id AS target,b.name AS target_name
         ORDER BY r.observed_at,r.observation_id LIMIT $limit`,
        { owner: context.owner, from, to, limit: limit + 1 },
        ['observation_id', 'revision', 'predicate', 'observed_at', 'source_system', 'source_key',
          'source', 'source_name', 'target', 'target_name']);
      return {
        available: result.rows.length > 0,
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
           a.entity_id AS source,a.name AS source_name,b.entity_id AS target,b.name AS target_name
         ORDER BY r.observation_id,r.revision LIMIT $limit`,
        { owner: context.owner, observation: observationId, entity: entityId, limit: limit + 1 },
        ['observation_id', 'revision', 'predicate', 'source_system', 'source_key', 'observed_at',
          'valid_from', 'valid_until', 'recorded_at', 'source', 'source_name', 'target', 'target_name']);
      const records = result.rows.slice(0, limit).map(row => Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, decode(value)])));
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
    return {
      status: data.sync.status === 'current' ? 'healthy' : 'stale',
      scope: data.scope, sync: data.sync,
      checks: [
        { key: 'entity_bound', status: data.counts.entities <= MAX_ENTITIES ? 'ok' : 'over_limit',
          count: data.counts.entities, limit: MAX_ENTITIES },
        { key: 'relationship_bound', status: data.counts.relationships <= MAX_RELATIONSHIPS ? 'ok' : 'over_limit',
          count: data.counts.relationships, limit: MAX_RELATIONSHIPS },
        { key: 'timestamps', status: data.timestamp_coverage.available ? 'available' : 'unknown',
          count: data.timestamp_coverage.timestamped, total: data.timestamp_coverage.total },
        { key: 'provenance', status: data.provenance_coverage.available ? 'available' : 'unknown',
          count: data.provenance_coverage.sourced, total: data.provenance_coverage.total },
      ],
    };
  }

  return { overview, universe, search, neighborhood, paths, timeline, provenance, health };
}

module.exports = { createKeeperGraphExplorer };
