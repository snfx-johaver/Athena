'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { keeperLockTrace } = require('./keeperLockDiagnostics');
const embeddings = require('../social/embeddings');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { KeeperError, text, uuid, observationProjection, fingerprint } = require('./keeperKnowledge');
const { graphVisibility, visibleStatement, canonicalVisibility, canonicalObservationVisibility } = require('./keeperGraphVisibility');
const { assertSeedHeader, assertSeedVector, validateSeed, seedError } = require('./keeperEmbeddingSeed');

const MAX_ENTITIES = 500;
const MAX_RELATIONSHIPS = 1000;
const DEFAULT_INDEX_BATCH = 10;
const INDEX_BUDGET_MS = 30000;
const REVISION_COLUMNS = `o.*,r.revision AS revision,r.value,r.status,r.reason,r.source_system,r.source_key,
  r.observed_at,r.valid_from,r.valid_until,r.recorded_at`;
const REVISION_FROM = `FROM keeper.observations o JOIN keeper.revisions r
  ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision`;
const REVISION_SELECT = `SELECT ${REVISION_COLUMNS} ${REVISION_FROM}`;
const ACTIVE = `r.status='asserted' AND r.valid_from<=statement_timestamp()
  AND (r.valid_until IS NULL OR r.valid_until>statement_timestamp())`;
const GRAPH_ENTITY_INDEX = 'keeper_entity_id_idx';
const GRAPH_ENTITY_EXPRESSION = `agtype_access_operator(VARIADIC ARRAY[properties, '"entity_id"'::agtype])`;

function projectionRelevance(row) {
  const metadata = row.evidence_metadata || {};
  const category = row.category || row.kind;
  const signals = {
    durable_identity: Number(row.identity_count) > 0 && ['person', 'project', 'organization', 'document', 'place', 'concept'].includes(row.kind),
    resolved_identity: metadata.details?.identity_status === 'resolved',
    provenance_complete: Boolean(row.source_system && row.source_key && row.observed_at),
    evidence_class: row.evidence_class || 'unknown',
    support_count: Number(metadata.support_count) || 0,
    source_diversity: Number(metadata.source_diversity)
      || new Set((metadata.provenance || []).map(ref => ref.source)).size,
    meaningful_structure: ['decision', 'commitment', 'event', 'change', 'pattern', 'episode', 'process'].includes(category),
    configuration_only: row.source_system === 'athena:configuration',
    raw_record: ['communication_address', 'conversation', 'messaging_channel'].includes(category),
    generic_label: /^(?:recurring participation|unknown|message|conversation|summary|tag|keyword)$/i.test(row.name || ''),
    recent_support: Boolean(row.observed_at && Date.now() - Date.parse(row.observed_at) < 30 * 86400000),
  };
  const score = 2 + (signals.durable_identity ? 2 : 0) + (signals.resolved_identity ? 1 : 0)
    + (signals.provenance_complete ? 1 : -1) + (signals.evidence_class === 'confirmed' ? 2 : 0)
    + Math.min(2, Math.floor(signals.support_count / 3)) + (signals.source_diversity > 1 ? 1 : 0)
    + (signals.meaningful_structure ? 2 : 0) + (signals.recent_support ? 1 : 0)
    - (signals.configuration_only ? 2 : 0) - (signals.raw_record ? 6 : 0) - (signals.generic_label ? 5 : 0)
    - (signals.evidence_class === 'inferred' && signals.support_count < 2 ? 2 : 0);
  return { score: Math.max(0, Math.min(10, score)), signals };
}

function integer(value, name, fallback, max) {
  const result = value === undefined ? fallback : value;
  if (!Number.isInteger(result) || result < 1 || result > max) throw new KeeperError(`${name} must be an integer from 1 to ${max}`);
  return result;
}

function graphName(owner) {
  return 'k_' + createHash('sha256').update(text(owner, 'owner')).digest('hex').slice(0, 60);
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function ensureAgeLoaded(client) {
  const { rows } = await client.query(
    "SELECT EXISTS(SELECT 1 FROM pg_settings WHERE name='age.enable_containment') AS loaded");
  // LOAD still requires superuser permission even when a library was preloaded.
  if (!rows[0].loaded) await client.query("LOAD 'age'");
}

async function graphCatalog(client, graph) {
  const { rows } = await client.query(
    `SELECT graphid,namespace::oid AS namespace_oid,namespace::text AS namespace_name
     FROM ag_catalog.ag_graph WHERE name=$1`, [graph]);
  const row = rows[0];
  if (row && (row.namespace_name !== graph || String(row.graphid) !== String(row.namespace_oid))) {
    throw new KeeperError('Keeper graph namespace identity mismatch', 503);
  }
  return row || null;
}

async function graphEntityIndexReady(client, graph) {
  const { rows } = await client.query(
    `SELECT i.indisvalid,i.indisready,i.indislive,i.indisunique,i.indnkeyatts,i.indnatts,
       i.indpred IS NULL AS unfiltered,i.indkey::text AS keys,i.indoption[0] AS options,
       pg_get_expr(i.indexprs,i.indrelid) AS expression,
       table_namespace.nspname AS table_schema,table_relation.relname AS table_name,
       am.amname AS method,opclass_namespace.nspname AS opclass_schema,opclass.opcname AS opclass
     FROM pg_class index_relation JOIN pg_namespace index_namespace ON index_namespace.oid=index_relation.relnamespace
     LEFT JOIN pg_index i ON i.indexrelid=index_relation.oid
     LEFT JOIN pg_class table_relation ON table_relation.oid=i.indrelid
     LEFT JOIN pg_namespace table_namespace ON table_namespace.oid=table_relation.relnamespace
     LEFT JOIN pg_am am ON am.oid=index_relation.relam
     LEFT JOIN pg_opclass opclass ON opclass.oid=i.indclass[0]
     LEFT JOIN pg_namespace opclass_namespace ON opclass_namespace.oid=opclass.opcnamespace
     WHERE index_namespace.nspname=$1 AND index_relation.relname=$2`, [graph, GRAPH_ENTITY_INDEX]);
  if (!rows.length) return false;
  const row = rows[0];
  if (rows.length !== 1 || !row.indisvalid || !row.indisready || !row.indislive || row.indisunique
      || row.indnkeyatts !== 1 || row.indnatts !== 1 || !row.unfiltered || row.keys !== '0' || row.options !== 0
      || row.table_schema !== graph || row.table_name !== 'Entity' || row.method !== 'btree'
      || row.opclass_schema !== 'ag_catalog' || row.opclass !== 'agtype_ops_btree'
      || row.expression !== GRAPH_ENTITY_EXPRESSION) {
    throw new KeeperError('Keeper graph entity index shape mismatch', 503);
  }
  return true;
}

async function ensureGraphEntityIndex(client, graph) {
  if (!/^k_[a-f0-9]{60}$/.test(graph)) throw new Error('Invalid internal Keeper graph name');
  if (await graphEntityIndexReady(client, graph)) return;
  await client.query(`CREATE INDEX ${GRAPH_ENTITY_INDEX} ON "${graph}"."Entity" USING btree
    ((ag_catalog.agtype_access_operator(VARIADIC ARRAY[properties, '"entity_id"'::ag_catalog.agtype])))`);
  if (!await graphEntityIndexReady(client, graph)) throw new KeeperError('Keeper graph entity index unavailable', 503);
}

async function prepareGraphRead(client, owner, trace) {
  const graph = graphName(owner);
  if (!await graphCatalog(client, graph) || await graphEntityIndexReady(client, graph)) return;
  // Serialize first-read upgrades with graph synchronization, then recheck after waiting.
  trace?.start();
  const locked = await client.query('SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE', [owner]);
  trace?.acquired();
  if (locked.rows.length !== 1) throw new KeeperError('Keeper graph owner unavailable', 503);
  if (await graphCatalog(client, graph)) await ensureGraphEntityIndex(client, graph);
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

function createKeeperExtensions(pool, { embeddingConfig, generateEmbedding = embeddings.generateEmbedding, onDiagnostic } = {}) {
  const repository = createKeeperRepository(pool, { onDiagnostic });
  async function vectorConfig() {
    const input = typeof embeddingConfig === 'function' ? await embeddingConfig() : embeddingConfig;
    if (!input) throw new KeeperError('Keeper semantic retrieval has no server-owned embedding configuration', 503);
    const config = embeddings.resolveConfig({ ...input, db: pool });
    if (!config.baseUrl) throw new KeeperError('Keeper embedding provider URL is not configured', 503);
    const indexIdentity = input.indexIdentity === undefined ? config.model : text(input.indexIdentity, 'embedding identity', 200);
    return { ...config, indexIdentity };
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
        max_depth: 3, entity_batch_size: MAX_ENTITIES, relationship_batch_size: MAX_RELATIONSHIPS },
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

  async function transaction(owner, callback, {
    age = false, operation = 'extension_transaction', runId, timeoutMs = 5000, signal, createOwner = true,
  } = {}) {
    owner = text(owner, 'owner');
    const statementTimeoutMs = Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 30000
      ? timeoutMs : 5000;
    const lockTimeoutMs = Math.min(3000, statementTimeoutMs);
    if (signal?.aborted) throw signal.reason || new Error('Keeper extension transaction aborted');
    const client = await pool.connect();
    const trace = keeperLockTrace(onDiagnostic, operation, client, runId);
    let committing = false, releaseError;
    try {
      if (signal?.aborted) throw signal.reason || new Error('Keeper extension transaction aborted');
      await client.query('BEGIN');
      trace.emit('transaction_start', {
        lock_timeout_ms: lockTimeoutMs, statement_timeout_ms: statementTimeoutMs,
      });
      await client.query("SELECT set_config('statement_timeout',$1,true)", [`${statementTimeoutMs}ms`]);
      await client.query("SELECT set_config('lock_timeout',$1,true)", [`${lockTimeoutMs}ms`]);
      if (createOwner) {
        trace.start('owner_insert');
        await client.query('INSERT INTO keeper.owners(owner) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);
        trace.acquired();
      }
      trace.start();
      const locked = await client.query('SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE', [owner]);
      if (!createOwner && locked.rows.length !== 1) throw seedError('STAGE_SEED_OWNER_CHANGED');
      trace.acquired();
      if (age) {
        await ensureAgeLoaded(client);
        await client.query('SET LOCAL search_path=ag_catalog,keeper,public');
      }
      const result = await callback(client, owner);
      committing = true;
      trace.commitStart();
      await client.query('COMMIT');
      trace.committed();
      return result;
    } catch (error) {
      trace.failed(error);
      if (committing) {
        releaseError = error;
      }
      try {
        await client.query('ROLLBACK');
        trace.emit('transaction_rollback');
      } catch (rollbackError) {
        releaseError = rollbackError;
        trace.emit('transaction_rollback_failed');
        if (!onDiagnostic) console.error('Keeper extension transaction rollback failed');
      }
      throw error;
    } finally {
      trace.finalize();
      client.release(releaseError);
    }
  }

  function cypherSelect(graph, statement, columns) {
    // Graph names are server-derived hashes; all values use AGE's agtype parameter map.
    if (!/^k_[a-f0-9]{60}$/.test(graph)) throw new Error('Invalid internal Keeper graph name');
    return `SELECT ${columns.map(name => `${name}::text AS ${name}`).join(',')}
       FROM ag_catalog.cypher('${graph}', $keeper$${statement}$keeper$, $1::ag_catalog.agtype)
       AS (${columns.map(name => `${name} ag_catalog.agtype`).join(',')})`;
  }

  async function cypher(client, graph, statement, params, columns) {
    return client.query(cypherSelect(graph, statement, columns), [JSON.stringify(params)]);
  }

  async function* canonicalPages(client, owner, kind, asOf) {
    let after = null;
    const limit = kind === 'entities' ? MAX_ENTITIES : MAX_RELATIONSHIPS;
    for (;;) {
      const result = kind === 'entities'
        ? await client.query(
          `SELECT e.*,evidence.source_system,evidence.source_key,evidence.observed_at,
             coalesce(evidence.value->>'category',
               CASE WHEN evidence.source_system='openclaw-knowledge' THEN evidence.value->>'type' END) AS category,
             evidence.value->>'evidence_class' AS evidence_class,evidence.value AS evidence_metadata,
             (SELECT count(*)::int FROM keeper.identities i WHERE i.owner=e.owner AND i.entity_id=e.id) AS identity_count
           FROM keeper.entities e LEFT JOIN LATERAL (
             SELECT r.source_system,r.source_key,r.observed_at,r.value,r.status FROM keeper.observations o
             JOIN keeper.revisions r ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
             WHERE o.owner=e.owner AND o.entity_id=e.id AND o.kind='fact'
             ORDER BY (o.predicate='source_metadata') DESC,(r.status='asserted') DESC,r.recorded_at DESC,o.id LIMIT 1
           ) evidence ON true
           WHERE e.owner=$1 AND ($2::uuid IS NULL OR e.id>$2)
             AND NOT (coalesce(evidence.source_system LIKE 'athena:%',false) AND evidence.status='retracted'
               AND NOT EXISTS (
                 SELECT 1 FROM keeper.observations linked JOIN keeper.revisions head
                   ON head.owner=linked.owner AND head.observation_id=linked.id AND head.revision=linked.revision
                 WHERE linked.owner=e.owner AND (linked.entity_id=e.id OR linked.target_id=e.id)
                   AND linked.kind='relationship' AND head.status='asserted'
                   AND head.valid_from<=$4::timestamptz AND (head.valid_until IS NULL OR head.valid_until>$4::timestamptz)
               ))
           ORDER BY e.id LIMIT $3`, [owner, after, limit, asOf])
        : await client.query(
          `${REVISION_SELECT} WHERE o.owner=$1 AND o.kind='relationship' AND r.status='asserted'
           AND r.valid_from<=$4::timestamptz AND (r.valid_until IS NULL OR r.valid_until>$4::timestamptz)
           AND ($2::uuid IS NULL OR o.id>$2) ORDER BY o.id LIMIT $3`, [owner, after, limit, asOf]);
      if (!result.rows.length) break;
      yield result.rows;
      after = result.rows.at(-1).id;
      if (result.rows.length < limit) break;
    }
  }

  async function syncGraph(owner) {
    await requireCapability('graph');
    return transaction(owner, async (client, scope) => {
      const asOf = new Date((await client.query('SELECT statement_timestamp() AS as_of')).rows[0].as_of).toISOString();
      const graph = graphName(scope);
      if (!await graphCatalog(client, graph)) {
        await client.query('SELECT ag_catalog.create_graph($1)', [graph]);
        await client.query('SELECT ag_catalog.create_vlabel($1,$2)', [graph, 'Entity']);
        await client.query('SELECT ag_catalog.create_elabel($1,$2)', [graph, 'Relation']);
      }
      await ensureGraphEntityIndex(client, graph);

      const digest = createHash('sha256');
      let entityCount = 0, relationshipCount = 0, timestamped = 0, provenance = 0;
      await cypher(client, graph,
        `MATCH (n:Entity) WHERE n.owner=$owner AND n.projection_source='keeper'
         SET n.stale=true RETURN count(n) AS updated`,
        { owner: scope }, ['updated']);
      await cypher(client, graph,
        `MATCH ()-[r:Relation]->() WHERE r.owner=$owner AND r.projection_source='keeper'
         SET r.stale=true RETURN count(r) AS updated`,
        { owner: scope }, ['updated']);
      const legacyProgress = (await client.query(`SELECT result FROM keeper.operations WHERE owner=$1
        AND result->>'source_system'='athena:legacy-projection' ORDER BY recorded_at DESC LIMIT 1`, [scope])).rows[0]?.result;
      const legacy = await cypher(client, graph,
        `MATCH (n:Entity) WHERE n.owner=$owner AND toLower(n.name)='recurring participation'
         AND coalesce(n.stale,false)=false AND ($cursor IS NULL OR id(n)>toInteger($cursor))
         RETURN id(n) AS native_id,n.entity_id AS entity_id,n.source_system AS source_system,
           n.projection_source AS projection_source ORDER BY native_id LIMIT 250`,
        { owner: scope, cursor: legacyProgress?.cursor || null }, ['native_id', 'entity_id', 'source_system', 'projection_source']);
      const legacyRows = legacy.rows.map(row => {
        if (typeof row.native_id !== 'string' || !/^\d+$/.test(row.native_id)) throw new Error('Invalid legacy AGE vertex identifier');
        const decode = value => typeof value === 'string' ? JSON.parse(value) : value;
        return { native_id: row.native_id, entity_id: decode(row.entity_id),
          source_system: decode(row.source_system), projection_source: decode(row.projection_source) };
      });
      const legacyIds = legacyRows.map(row => row.entity_id).filter(id => typeof id === 'string'
        && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)).map(id => id.toLowerCase());
      const canonicalLegacy = legacyIds.length ? (await client.query(`SELECT e.id,
          lower(btrim(e.name))='recurring participation'
            AND EXISTS (SELECT 1 FROM keeper.identities i WHERE i.owner=e.owner AND i.entity_id=e.id AND i.namespace='athena:communications')
            AND NOT EXISTS (SELECT 1 FROM keeper.observations o JOIN keeper.revisions r
              ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
              WHERE o.owner=e.owner AND (o.entity_id=e.id OR o.target_id=e.id) AND r.status='asserted'
                AND r.valid_from<=$3 AND (r.valid_until IS NULL OR r.valid_until>$3)) AS retired
          FROM keeper.entities e WHERE e.owner=$1 AND e.id=ANY($2::uuid[])`,
      [scope, legacyIds, asOf])).rows : [];
      const canonicalById = new Map(canonicalLegacy.map(row => [row.id, row]));
      const retired = legacyRows.filter(row => {
        const canonical = typeof row.entity_id === 'string' && canonicalById.get(row.entity_id.toLowerCase());
        return canonical ? canonical.retired
          : row.source_system === 'athena:communications' || row.projection_source === 'keeper';
      }).map(row => row.native_id);
      if (retired.length) {
        const retiredObservations = (await client.query(`SELECT id FROM keeper.observations WHERE owner=$1
          AND (entity_id=ANY($2::uuid[]) OR target_id=ANY($2::uuid[])) ORDER BY id LIMIT 1000`,
        [scope, canonicalLegacy.filter(row => row.retired).map(row => row.id)])).rows.map(row => row.id);
        await cypher(client, graph,
          `MATCH (a:Entity)-[r:Relation]->(b:Entity) WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner
           AND (toString(id(a)) IN $retired OR toString(id(b)) IN $retired)
           AND (r.projection_source='keeper' OR r.source_system='athena:communications'
             OR r.observation_id IN $retiredObservations)
           SET r.projection_source='keeper',r.stale=true RETURN count(r) AS updated`,
          { owner: scope, retired, retiredObservations }, ['updated']);
        await cypher(client, graph,
          `MATCH (n:Entity) WHERE n.owner=$owner AND toString(id(n)) IN $retired
           SET n.projection_source='keeper',n.stale=true RETURN count(n) AS updated`,
          { owner: scope, retired }, ['updated']);
      }
      const legacyCheckpoint = { source_system: 'athena:legacy-projection', status: 'current',
        evaluated: legacyRows.length, retired_vertices: retired.length, unproven_vertices: legacyRows.length - retired.length,
        cursor: legacyRows.length === 250 ? legacyRows.at(-1).native_id : null };
      await client.query(`INSERT INTO keeper.operations(owner,idempotency_key,fingerprint,result) VALUES($1,$2,$3,$4::jsonb)`,
      [scope, `legacy-projection:${randomUUID()}`, fingerprint(legacyCheckpoint), JSON.stringify(legacyCheckpoint)]);

      for await (const rows of canonicalPages(client, scope, 'entities', asOf)) {
        const projectedEntities = rows.map(row => ({
          entity_id: row.id, concept: row.kind, name: row.name,
          created_at: row.created_at == null ? null : new Date(row.created_at).toISOString(),
          source_system: row.source_system || null, source_key: row.source_key || null,
          observed_at: row.observed_at == null ? null : new Date(row.observed_at).toISOString(),
          category: row.category || row.kind,
          evidence_class: ['observed', 'derived', 'inferred', 'confirmed', 'unknown'].includes(row.evidence_class) ? row.evidence_class : 'unknown',
          projection_relevance: projectionRelevance(row).score,
          relevance_signals: projectionRelevance(row).signals,
        }));
        for (const row of projectedEntities) digest.update(fingerprint(row));
        entityCount += rows.length;
        await cypher(client, graph,
          `UNWIND $entities AS item
           MERGE (n:Entity {owner:$owner,entity_id:item.entity_id})
           SET n.concept=item.concept,n.name=item.name,n.created_at=item.created_at,
             n.source_system=item.source_system,n.source_key=item.source_key,n.observed_at=item.observed_at,
             n.category=item.category,n.evidence_class=item.evidence_class,
             n.projection_relevance=item.projection_relevance,n.relevance_signals=item.relevance_signals,
             n.projection_source='keeper',n.stale=false
           RETURN count(n) AS updated`,
          { owner: scope, entities: projectedEntities }, ['updated']);
      }
      for await (const rows of canonicalPages(client, scope, 'relationships', asOf)) {
        const projectedRelations = rows.map(row => ({
          ...revisionContent(row),
          recorded_at: row.recorded_at == null ? null : new Date(row.recorded_at).toISOString(),
          projection_key: `${row.id}:${row.revision}`,
          evidence_class: ['observed', 'derived', 'inferred', 'confirmed', 'unknown'].includes(row.value?.evidence_class)
            ? row.value.evidence_class : 'unknown',
          derivation_status: row.value?.derivation_status || 'stored',
          method: typeof row.value?.method === 'string' ? row.value.method.slice(0, 120) : null,
          pipeline_version: Number.isInteger(row.value?.pipeline_version) ? row.value.pipeline_version : null,
        }));
        for (const row of projectedRelations) digest.update(fingerprint(row));
        relationshipCount += rows.length;
        timestamped += rows.filter(row => row.observed_at != null).length;
        provenance += rows.filter(row => row.source_system && row.source_key).length;
        const result = await cypher(client, graph,
          `UNWIND $relations AS item
           MATCH (a:Entity {owner:$owner,entity_id:item.entity_id})
           MATCH (b:Entity {owner:$owner,entity_id:item.target_id})
           MERGE (a)-[r:Relation {owner:$owner,projection_key:item.projection_key}]->(b)
           SET r.observation_id=item.observation_id,r.revision=item.revision,
             r.predicate=item.predicate,r.source_system=item.source_system,r.source_key=item.source_key,
             r.observed_at=item.observed_at,r.valid_from=item.valid_from,r.valid_until=item.valid_until,
             r.evidence_class=item.evidence_class,r.derivation_status=item.derivation_status,
             r.method=item.method,r.pipeline_version=item.pipeline_version,
             r.recorded_at=item.recorded_at,r.projection_source='keeper',r.stale=false
           RETURN count(r) AS updated`,
          { owner: scope, relations: projectedRelations }, ['updated']);
        if (Number(result.rows[0]?.updated) !== projectedRelations.length) {
          throw new Error('Keeper graph synchronization did not project every active relationship');
        }
        // Older traversal projections had no projection_source/key. Remove only
        // exact canonical duplicates, never unrelated externally supplied edges.
        await cypher(client, graph,
          `MATCH (a:Entity)-[old:Relation]->(b:Entity),(a)-[current:Relation]->(b)
           WHERE old.owner=$owner AND old.projection_source IS NULL
             AND current.owner=$owner AND current.projection_source='keeper'
             AND old.observation_id=current.observation_id AND old.revision=current.revision
           DELETE old RETURN count(*) AS deleted`, { owner: scope }, ['deleted']);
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

      const sourceFingerprint = digest.digest('hex');
      const revision = fingerprint({ graph, sourceFingerprint });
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
        [scope, graph, revision, sourceFingerprint, entityCount, relationshipCount, timestamped, provenance]);
      return { graph: 'apache_age', scope: 'private', as_of: asOf, ...state.rows[0] };
    }, { age: true, operation: 'age_sync' });
  }

  async function traverse(owner, input) {
    const start = uuid(input.entity_id, 'entity_id');
    const observation = input.observation_id === undefined ? null : uuid(input.observation_id, 'observation_id');
    const depth = integer(input.depth, 'depth', observation ? 1 : 2, 3);
    if (observation && depth !== 1) throw new KeeperError('Exact observation readback requires depth 1');
    const limit = integer(input.limit, 'limit', 20, 50);
    const direction = input.direction === undefined ? 'outgoing' : input.direction;
    if (!['incoming', 'outgoing', 'both'].includes(direction)) throw new KeeperError('direction must be incoming, outgoing, or both');
    const predicate = input.predicate === undefined ? null : text(input.predicate, 'predicate', 120);
    await syncGraph(owner);
    return transaction(owner, async (client, scope) => {
      if (predicate) {
        const type = await client.query('SELECT key FROM keeper.relationship_types WHERE key=$1', [predicate]);
        if (!type.rows.length) throw new KeeperError('Unknown ontology relationship type');
      }
      const asOf = new Date((await client.query('SELECT statement_timestamp() AS as_of')).rows[0].as_of).toISOString();
      const root = await client.query('SELECT id FROM keeper.entities WHERE owner=$1 AND id=$2', [scope, start]);
      if (!root.rows.length) throw new KeeperError('Entity not found', 404);
      const graph = graphName(scope);
      const visibleCommunicationIds = await graphVisibility(client, scope);
      function pathQuery(hops, side) {
        const nodes = Array.from({ length: hops + 1 }, (_, index) => `n${index}`);
        const edges = Array.from({ length: hops }, (_, index) => `r${index}`);
        const pattern = nodes.map((node, index) => {
          if (index === 0) return `(${node}:Entity {entity_id:$start})`;
          return side === 'outgoing' ? `-[${edges[index - 1]}:Relation]->(${node}:Entity)`
            : `<-[${edges[index - 1]}:Relation]-(${node}:Entity)`;
        }).join('');
        const where = [
          ...nodes.map(node => `${node}.owner=$owner`),
          ...edges.map(edge => `${edge}.owner=$owner`),
          ...edges.map(edge => `${edge}.projection_source='keeper' AND coalesce(${edge}.stale,false)=false`),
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
        const statement = visibleStatement(`MATCH ${pattern} WHERE ${where.join(' AND ')} RETURN ${returned.join(',')}
           ORDER BY ${columns.join(',')} LIMIT $limit`);
        return { statement, columns, nodes, edges };
      }
      const candidates = [];
      let truncated = false;
      const params = { owner: scope, start, predicate, observation, visibleCommunicationIds, limit };
      if (direction === 'both') {
        const sides = [];
        for (const side of ['incoming', 'outgoing']) {
          const queries = Array.from({ length: depth }, (_, index) => {
            const hops = index + 1;
            const { statement, columns, nodes, edges } = pathQuery(hops, side);
            return `SELECT ${hops} AS depth,
              ARRAY[${nodes.map((_, n) => `node${n}`).join(',')}] AS entity_ids,
              ARRAY[${edges.map((_, n) => `edge${n}`).join(',')}] AS observation_ids
              FROM (${cypherSelect(graph, statement, columns)}) AS hop`;
          });
          const result = await client.query(
            `SELECT depth,entity_ids,observation_ids FROM (${queries.join(' UNION ALL ')}) AS bounded_paths
             ORDER BY depth,entity_ids,observation_ids LIMIT $2`,
            [JSON.stringify(params), limit]);
          truncated ||= result.rows.length === limit;
          sides.push(result.rows.map(row => ({ ...row, direction: side })));
        }
        const unique = new Map();
        // Interleave bounded sides so a busy direction cannot hide the other.
        for (let index = 0; index < Math.max(...sides.map(rows => rows.length)); index++) {
          for (const rows of sides) {
            const row = rows[index];
            if (!row) continue;
            const key = JSON.stringify([row.entity_ids, row.observation_ids]);
            if (unique.has(key)) unique.get(key).direction = 'both';
            else unique.set(key, row);
          }
        }
        truncated ||= unique.size > limit;
        candidates.push(...[...unique.values()].slice(0, limit));
      } else {
        for (let hops = 1; hops <= depth && candidates.length < limit; hops++) {
          const { statement, columns, nodes, edges } = pathQuery(hops, direction);
          const result = await cypher(client, graph, statement, { ...params, limit: limit - candidates.length }, columns);
          candidates.push(...result.rows.map(row => ({ depth: hops,
            entity_ids: nodes.map((_, index) => row[`node${index}`]),
            observation_ids: edges.map((_, index) => row[`edge${index}`]) })));
        }
      }
      const paths = [];
      for (const candidate of candidates) {
        const entityIds = candidate.entity_ids;
        const observationIds = candidate.observation_ids;
        const entities = await client.query('SELECT * FROM keeper.entities WHERE owner=$1 AND id=ANY($2::uuid[])', [scope, entityIds]);
        const relations = await client.query(`${REVISION_SELECT} WHERE o.owner=$1 AND o.id=ANY($2::uuid[]) AND ${ACTIVE}`, [scope, observationIds]);
        const byId = new Map(entities.rows.map(entity => [entity.id, entity]));
        const byObservation = new Map(relations.rows.map(relation => [relation.id, relation]));
        if (entityIds.some(id => !byId.has(id)) || observationIds.some(id => !byObservation.has(id))) {
          throw new Error('AGE returned a path outside the authorized canonical snapshot');
        }
        paths.push({ depth: candidate.depth, ...(candidate.direction ? { direction: candidate.direction } : {}),
          entities: entityIds.map(id => byId.get(id)),
          relationships: observationIds.map(id => observationProjection(byObservation.get(id), Date.parse(asOf))) });
      }
      const counts = (await client.query('SELECT entity_count,relationship_count FROM keeper.graph_sync_state WHERE owner=$1', [scope])).rows[0];
      return { engine: 'apache_age', direction, paths, snapshot: { as_of: asOf,
        entities: Number(counts.entity_count), active_relationships: Number(counts.relationship_count),
      }, truncated: truncated || paths.length === limit };
    }, { age: true, operation: 'age_traverse' });
  }

  async function indexCurrent(owner, input, config, lockedClient) {
    owner = text(owner, 'owner');
    if (!Array.isArray(input.observation_ids) || !input.observation_ids.length || input.observation_ids.length > 50) {
      throw new KeeperError('observation_ids must contain 1-50 owned UUIDs');
    }
    const ids = [...new Set(input.observation_ids.map(id => uuid(id, 'observation_id')))];
    if (lockedClient && ids.length !== 1) throw new KeeperError('Staged indexing requires one observation per transaction');
    if (!lockedClient) await requireCapability('semantic');
    config = config || await vectorConfig();
    const reader = lockedClient || pool;
    const visible = await graphVisibility(reader, owner);
    const selected = await reader.query(
      `${REVISION_SELECT} WHERE o.owner=$1 AND o.id=ANY($2::uuid[]) AND ${ACTIVE}
       AND ${canonicalVisibility('o.entity_id', '$3')} AND ${canonicalVisibility('o.target_id', '$3')}
       AND ${canonicalObservationVisibility('$3')}`, [owner, ids, visible]);
    if (selected.rows.length !== ids.length) throw new KeeperError('Owned active observations not found', 404);
    if (lockedClient) {
      const row = selected.rows[0];
      const existing = await lockedClient.query(
        `SELECT 1 FROM keeper.revision_embeddings WHERE owner=$1 AND observation_id=$2 AND revision=$3
         AND embedding_model=$4 AND embedding_dimensions=$5`,
        [owner, row.id, row.revision, config.indexIdentity, config.dimensions]);
      if (existing.rows.length) return { engine: 'pgvector', indexed: [], model: config.model, dimensions: config.dimensions };
    }
    const generated = [];
    for (const row of selected.rows) {
      const content = revisionContent(row);
      const embedding = validateVector(await generateEmbedding(JSON.stringify(content), config), config.dimensions);
      generated.push({ row, embedding, hash: fingerprint(content) });
    }
    const commit = async (client, scope) => {
      const currentVisible = await graphVisibility(client, scope);
      const current = await client.query(
        `${REVISION_SELECT} WHERE o.owner=$1 AND o.id=ANY($2::uuid[]) AND ${ACTIVE}
         AND ${canonicalVisibility('o.entity_id', '$3')} AND ${canonicalVisibility('o.target_id', '$3')}
         AND ${canonicalObservationVisibility('$3')}`, [scope, ids, currentVisible]);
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
          [scope, item.row.id, item.row.revision, JSON.stringify(item.embedding), config.indexIdentity, config.dimensions, item.hash]);
      }
      return { engine: 'pgvector', indexed: generated.map(item => ({
        observation_id: item.row.id, revision: item.row.revision, content_sha256: item.hash,
      })), model: config.model, dimensions: config.dimensions };
    };
    return lockedClient ? commit(lockedClient, owner) : transaction(owner, commit, { operation: 'semantic_index' });
  }

  async function search(owner, input, { runId, signal, timeoutMs } = {}) {
    owner = text(owner, 'owner');
    const query = text(input.query, 'query', embeddings.MAX_QUERY_CHARS);
    const limit = integer(input.limit, 'limit', 6, 12);
    if (signal?.aborted) throw signal.reason || new Error('Keeper semantic search aborted');
    await requireCapability('semantic');
    const config = await vectorConfig();
    const vector = validateVector(await generateEmbedding(query, config, { signal }), config.dimensions);
    if (signal?.aborted) throw signal.reason || new Error('Keeper semantic search aborted');
    return transaction(owner, async (client, scope) => {
      const candidates = await client.query(
        `SELECT o.id,o.entity_id,o.target_id ${REVISION_FROM}
         JOIN keeper.revision_embeddings e ON e.owner=o.owner AND e.observation_id=o.id AND e.revision=o.revision
         WHERE o.owner=$1 AND e.owner=$1 AND e.embedding_model=$2 AND e.embedding_dimensions=$3 AND ${ACTIVE}`,
        [scope, config.indexIdentity, config.dimensions]);
      const observationIds = candidates.rows.map(row => row.id);
      const entityIds = [...new Set(candidates.rows.flatMap(row => [row.entity_id, row.target_id]).filter(Boolean))];
      const visible = await graphVisibility(client, scope, { entityIds, observationIds });
      const rows = await client.query(
        `SELECT e.content_sha256,1-(e.embedding OPERATOR(public.<=>) $4::public.vector) AS similarity,
         ${REVISION_COLUMNS} ${REVISION_FROM}
         JOIN keeper.revision_embeddings e ON e.owner=o.owner AND e.observation_id=o.id AND e.revision=o.revision
         WHERE o.owner=$1 AND e.owner=$1 AND e.embedding_model=$2 AND e.embedding_dimensions=$3 AND ${ACTIVE}
           AND o.id=ANY($7::uuid[])
           AND ${canonicalVisibility('o.entity_id', '$6')} AND ${canonicalVisibility('o.target_id', '$6')}
           AND ${canonicalObservationVisibility('$6')}
         ORDER BY e.embedding OPERATOR(public.<=>) $4::public.vector,o.id LIMIT $5`,
        [scope, config.indexIdentity, config.dimensions, JSON.stringify(vector), limit, visible, observationIds]);
      if (rows.rows.some(row => row.content_sha256 !== fingerprint(revisionContent(row)))) {
        throw new Error('Keeper embedding provenance does not match its immutable source revision');
      }
      if (rows.rows.some(row => row.similarity == null || !Number.isFinite(Number(row.similarity))
          || Math.abs(Number(row.similarity)) > 1.000001)) {
        throw new Error('Keeper semantic search returned an invalid cosine similarity');
      }
      const results = rows.rows.map(row => ({ ...observationProjection(row), similarity: Number(row.similarity) }));
      return { engine: 'pgvector', retrieval: 'semantic', model: config.model, dimensions: config.dimensions,
        results, provenance: results.map(row => ({ observation_id: row.id, revision: row.revision,
          content_sha256: fingerprint(revisionContent(row)) })) };
    }, {
      operation: 'semantic_match_read',
      runId,
      signal,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
  }

  async function exactEntityFact(owner, entityName, { signal, timeoutMs } = {}) {
    entityName = text(entityName, 'entity name', 300);
    return transaction(owner, async (client, scope) => {
      const entities = await client.query(
        'SELECT id FROM keeper.entities WHERE owner=$1 AND lower(name)=$2 ORDER BY id LIMIT 2',
        [scope, entityName]);
      if (entities.rows.length !== 1) return [];
      const candidates = await client.query(
        `SELECT o.id,o.entity_id,o.target_id ${REVISION_FROM}
         WHERE o.owner=$1 AND o.entity_id=$2 AND o.kind='fact' AND ${ACTIVE}
         ORDER BY o.id LIMIT 2`, [scope, entities.rows[0].id]);
      if (candidates.rows.length !== 1) return [];
      const candidate = candidates.rows[0];
      const visible = await graphVisibility(client, scope, {
        entityIds: [candidate.entity_id, candidate.target_id].filter(Boolean), observationIds: [candidate.id],
      });
      const rows = await client.query(
        `SELECT ${REVISION_COLUMNS},e.name AS entity_name ${REVISION_FROM}
         JOIN keeper.entities e ON e.owner=o.owner AND e.id=o.entity_id
         WHERE o.owner=$1 AND o.id=$2 AND o.kind='fact' AND lower(e.name)=$3 AND ${ACTIVE}
           AND ${canonicalVisibility('o.entity_id', '$4')} AND ${canonicalVisibility('o.target_id', '$4')}
           AND ${canonicalObservationVisibility('$4')}`,
        [scope, candidate.id, entityName, visible]);
      return rows.rows.map(row => observationProjection(row));
    }, { operation: 'exact_entity_fact_read', signal, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  }

  async function index(owner, input) {
    return indexCurrent(owner, input);
  }

  async function reconcileIndex(owner, { limit = DEFAULT_INDEX_BATCH, isInteractiveBusy = () => false } = {}, isolated = false) {
    owner = text(owner, 'owner');
    limit = integer(limit, 'limit', DEFAULT_INDEX_BATCH, 50);
    if (typeof isInteractiveBusy !== 'function') throw new TypeError('Keeper embedding sync requires a busy predicate');
    const startedAt = Date.now();
    await requireCapability('semantic');
    const config = await vectorConfig();
    if (isolated && !/^keeper-generation:[a-f0-9]{64}$/.test(config.indexIdentity)) {
      throw new KeeperError('Keeper staged indexing requires a dedicated generation identity', 400);
    }
    const visible = await graphVisibility(pool, owner);
    const selected = await pool.query(
      `SELECT o.id ${REVISION_FROM}
       WHERE o.owner=$1 AND ${ACTIVE}
         AND ${canonicalVisibility('o.entity_id', '$4')} AND ${canonicalVisibility('o.target_id', '$4')}
         AND ${canonicalObservationVisibility('$4')}
         AND NOT EXISTS (
           SELECT 1 FROM keeper.revision_embeddings e
           WHERE e.owner=o.owner AND e.observation_id=o.id AND e.revision=o.revision
             AND e.embedding_model=$2 AND e.embedding_dimensions=$3
         )
       ORDER BY r.recorded_at,o.id LIMIT $5`,
      [owner, config.indexIdentity, config.dimensions, visible, limit]);
    const result = { engine: 'pgvector', indexed: [], model: config.model, dimensions: config.dimensions, deferred: null };
    for (const row of selected.rows) {
      if (await isInteractiveBusy()) {
        result.deferred = 'interactive_busy';
        break;
      }
      if (Date.now() - startedAt >= INDEX_BUDGET_MS) {
        result.deferred = 'time_budget';
        break;
      }
      try {
        const receipt = isolated
          ? await transaction(owner, client => indexCurrent(owner, { observation_ids: [row.id] }, config, client),
            { operation: 'semantic_stage_index', timeoutMs: 30000 })
          : await indexCurrent(owner, { observation_ids: [row.id] }, config);
        result.indexed.push(...receipt.indexed);
      } catch (error) {
        error.indexedCount = result.indexed.length;
        throw error;
      }
    }
    return result;
  }

  async function stageIndex(owner, options) {
    return reconcileIndex(owner, options, true);
  }

  async function reconcileStoredVectorIndex(owner, limit, config) {
    const startedAt = Date.now();
    const { rows } = await pool.query(
      `SELECT DISTINCT ON (o.id,r.revision) ${REVISION_COLUMNS}
       FROM keeper.revision_embeddings source
       JOIN keeper.observations o ON o.owner=source.owner AND o.id=source.observation_id
       JOIN keeper.revisions r ON r.owner=source.owner AND r.observation_id=source.observation_id
         AND r.revision=source.revision
       WHERE source.owner=$1 AND source.embedding_model<>$2
         AND NOT EXISTS (
           SELECT 1 FROM keeper.revision_embeddings target
           WHERE target.owner=source.owner AND target.observation_id=source.observation_id
             AND target.revision=source.revision AND target.embedding_model=$2 AND target.embedding_dimensions=$3
         )
       ORDER BY o.id,r.revision,source.embedding_model LIMIT $4`,
      [owner, config.indexIdentity, config.dimensions, limit]);
    let indexed = 0;
    let deferred = null;
    for (const row of rows) {
      if (Date.now() - startedAt >= INDEX_BUDGET_MS) {
        deferred = 'time_budget';
        break;
      }
      const receipt = await transaction(owner, async (client, scope) => {
        const existing = await client.query(
          `SELECT 1 FROM keeper.revision_embeddings
           WHERE owner=$1 AND observation_id=$2 AND revision=$3
             AND embedding_model=$4 AND embedding_dimensions=$5`,
          [scope, row.id, row.revision, config.indexIdentity, config.dimensions]);
        if (existing.rows.length) return false;
        const source = await client.query(
          `SELECT 1 FROM keeper.revision_embeddings
           WHERE owner=$1 AND observation_id=$2 AND revision=$3 AND embedding_model<>$4 LIMIT 1`,
          [scope, row.id, row.revision, config.indexIdentity]);
        if (!source.rows.length) return false;
        const content = revisionContent(row);
        const embedding = validateVector(await generateEmbedding(JSON.stringify(content), config), config.dimensions);
        const hash = fingerprint(content);
        await client.query(
          `INSERT INTO keeper.revision_embeddings
            (owner,observation_id,revision,embedding,embedding_model,embedding_dimensions,content_sha256)
           VALUES ($1,$2,$3,$4::public.vector,$5,$6,$7)
           ON CONFLICT (owner,observation_id,revision,embedding_model,embedding_dimensions) DO NOTHING`,
          [scope, row.id, row.revision, JSON.stringify(embedding), config.indexIdentity, config.dimensions, hash]);
        return true;
      }, { operation: 'semantic_stage_history', timeoutMs: 30000 });
      if (receipt) indexed++;
    }
    return { indexed, deferred };
  }

  async function stageAllIndex({ limit = DEFAULT_INDEX_BATCH, maxBatches = 10000, seed, maxSeedRemaining = 0 } = {}) {
    limit = integer(limit, 'limit', DEFAULT_INDEX_BATCH, 50);
    if (!Number.isInteger(maxBatches) || maxBatches < 1 || maxBatches > 100000) {
      throw new KeeperError('maxBatches must be an integer from 1 to 100000');
    }
    const config = await vectorConfig();
    if (!/^keeper-generation:[a-f0-9]{64}$/.test(config.indexIdentity)) {
      throw new KeeperError('Keeper staged indexing requires a dedicated generation identity', 400);
    }
    let seeded;
    if (seed) {
      if (!Number.isSafeInteger(maxSeedRemaining) || maxSeedRemaining < 0 || maxSeedRemaining > 50000) {
        throw seedError('STAGE_SEED_BUDGET_INVALID');
      }
      const plan = await seedIndexRows(seed, config, true);
      if (plan.remaining > maxSeedRemaining) throw seedError('STAGE_SEED_REMAINDER_EXCEEDED');
      seeded = await seedIndexRows(seed, config, false);
      if (seeded.remaining > maxSeedRemaining) throw seedError('STAGE_SEED_REMAINDER_EXCEEDED');
    }
    const { rows } = await pool.query('SELECT owner FROM keeper.owners ORDER BY owner');
    const owners = rows.map(row => row.owner).sort(compareText);
    let activeIndexedCount = 0;
    let storedIndexedCount = 0;
    let batches = 0;
    let budgetReached = false;
    for (const owner of owners) {
      while (true) {
        if (batches >= maxBatches) {
          budgetReached = true;
          break;
        }
        const result = await reconcileIndex(owner, { limit }, true);
        batches++;
        activeIndexedCount += result.indexed.length;
        if (result.deferred === 'interactive_busy') {
          throw new KeeperError('Keeper staged indexing deferred because an interactive task is busy', 409);
        }
        if (result.deferred === 'time_budget') {
          continue;
        }
        if (result.indexed.length === 0) break;
      }
      if (budgetReached) break;
      while (true) {
        if (batches >= maxBatches) {
          budgetReached = true;
          break;
        }
        const result = await reconcileStoredVectorIndex(owner, limit, config);
        batches++;
        storedIndexedCount += result.indexed;
        if (result.deferred === 'time_budget') continue;
        if (!result.indexed) break;
      }
      if (budgetReached) break;
    }
    if (budgetReached) {
      throw new KeeperError('Keeper staged indexing exceeded the bounded batch allowance', 409);
    }
    return {
      engine: 'pgvector',
      indexed: activeIndexedCount + storedIndexedCount,
      activeIndexed: activeIndexedCount,
      storedVectorIndexed: storedIndexedCount,
      ownerCount: owners.length,
      batches,
      model: config.model,
      dimensions: config.dimensions,
      generation: config.indexIdentity,
      ...(seeded ? { seeded } : {}),
    };
  }

  async function coverageSource(client, owner, config) {
    const visible = await graphVisibility(client, owner);
    const storedSource = await client.query(
      `SELECT
         fingerprint_row.content_sha256 AS stored_content_sha256,
         ${REVISION_COLUMNS}
       FROM keeper.revision_embeddings fingerprint_row
       JOIN keeper.observations o ON o.owner=fingerprint_row.owner AND o.id=fingerprint_row.observation_id
       JOIN keeper.revisions r ON r.owner=fingerprint_row.owner
         AND r.observation_id=fingerprint_row.observation_id AND r.revision=fingerprint_row.revision
       WHERE fingerprint_row.owner=$1 AND fingerprint_row.embedding_model<>$2
       ORDER BY o.id,r.revision,fingerprint_row.embedding_model`,
      [owner, config.indexIdentity]);
    const currentSource = await client.query(
      `${REVISION_SELECT} WHERE o.owner=$1 AND ${ACTIVE}
       AND ${canonicalVisibility('o.entity_id', '$2')} AND ${canonicalVisibility('o.target_id', '$2')}
       AND ${canonicalObservationVisibility('$2')}`,
      [owner, visible]);
    const sourceMap = new Map();
    let sourceFingerprintMismatch = 0;
    for (const row of [...storedSource.rows, ...currentSource.rows]) {
      const key = `${row.id}:${row.revision}`;
      const hash = fingerprint(revisionContent(row));
      if (row.stored_content_sha256 && row.stored_content_sha256 !== hash) sourceFingerprintMismatch++;
      const previous = sourceMap.get(key);
      if (previous && previous !== hash) sourceFingerprintMismatch++;
      sourceMap.set(key, hash);
    }
    return { sourceMap, sourceFingerprintMismatch };
  }

  async function seedAllIndex(seed, { dryRun = true } = {}) {
    if (typeof dryRun !== 'boolean') throw seedError('STAGE_SEED_MODE_INVALID');
    const config = await vectorConfig();
    return seedIndexRows(seed, config, dryRun);
  }

  async function seedIndexRows(seed, config, dryRun) {
    const seedOwners = validateSeed(seed, config);
    const { rows: owners } = await pool.query('SELECT owner FROM keeper.owners ORDER BY owner');
    const totals = { sourceCount: 0, seedRows: seed.rows.length, matchedSeedRows: 0, changedSeedRows: 0,
      unmatchedSeedRows: seed.rows.length, existingTargetRows: 0, inserted: 0, remaining: 0 };
    for (const { owner } of owners) {
      const run = async client => {
        const source = await coverageSource(client, owner, config);
        if (source.sourceFingerprintMismatch) throw seedError('STAGE_SEED_SOURCE_INVALID');
        async function targets() {
          const result = await client.query(
            `SELECT observation_id,revision,content_sha256,embedding_dimensions,embedding::text AS seed_embedding
             FROM keeper.revision_embeddings WHERE owner=$1 AND embedding_model=$2`,
            [owner, config.indexIdentity]);
          const map = new Map();
          for (const row of result.rows) {
            const key = `${row.observation_id}:${row.revision}`;
            if (row.embedding_dimensions !== config.dimensions || map.has(key) || !source.sourceMap.has(key)
                || source.sourceMap.get(key) !== row.content_sha256) {
              throw seedError('STAGE_SEED_TARGET_CONFLICT');
            }
            assertSeedVector(JSON.parse(row.seed_embedding), config.dimensions);
            map.set(key, row.content_sha256);
          }
          return map;
        }
        const existing = await targets();
        const missing = [];
        let matched = 0, changed = 0;
        for (const row of seedOwners.get(owner) || []) {
          const key = `${row.observation_id}:${row.revision}`;
          if (!source.sourceMap.has(key)) continue;
          if (source.sourceMap.get(key) !== row.content_sha256) { changed++; continue; }
          matched++;
          if (!existing.has(key)) missing.push(row);
        }
        let inserted = 0;
        if (!dryRun) {
          for (let offset = 0; offset < missing.length; offset += 100) {
            const batch = missing.slice(offset, offset + 100);
            const result = await client.query(
              `INSERT INTO keeper.revision_embeddings
                 (owner,observation_id,revision,embedding,embedding_model,embedding_dimensions,content_sha256)
               SELECT $1,t.id,t.revision,t.embedding::public.vector,$6,$7,t.hash
               FROM unnest($2::uuid[],$3::int[],$4::text[],$5::text[]) AS t(id,revision,embedding,hash)
               ON CONFLICT (owner,observation_id,revision,embedding_model,embedding_dimensions) DO NOTHING`,
              [owner, batch.map(row => row.observation_id), batch.map(row => row.revision),
                batch.map(row => JSON.stringify(row.embedding)), batch.map(row => row.content_sha256),
                config.indexIdentity, config.dimensions]);
            if (!Number.isInteger(result.rowCount) || result.rowCount !== batch.length) {
              throw seedError('STAGE_SEED_INSERT_CONFLICT');
            }
            inserted += result.rowCount;
          }
          const after = await coverageSource(client, owner, config);
          const entries = map => JSON.stringify([...map].sort(([a], [b]) => compareText(a, b)));
          if (after.sourceFingerprintMismatch || entries(after.sourceMap) !== entries(source.sourceMap)) {
            throw seedError('STAGE_SEED_SOURCE_CHANGED');
          }
          if ((await targets()).size !== existing.size + inserted) throw seedError('STAGE_SEED_INSERT_CONFLICT');
        }
        return { sourceCount: source.sourceMap.size, matchedSeedRows: matched, changedSeedRows: changed,
          existingTargetRows: existing.size, inserted,
          remaining: source.sourceMap.size - existing.size - missing.length };
      };
      const result = dryRun ? await run(pool)
        : await transaction(owner, run, { operation: 'semantic_stage_seed', timeoutMs: 30000, createOwner: false });
      for (const key of Object.keys(result)) totals[key] += result[key];
      totals.unmatchedSeedRows -= result.matchedSeedRows + result.changedSeedRows;
    }
    return totals;
  }

  async function exportIndexSeed(header) {
    const config = await vectorConfig();
    assertSeedHeader(header, config);
    const { rows: owners } = await pool.query('SELECT owner FROM keeper.owners ORDER BY owner');
    const seed = { header, rows: [] }, receipts = [];
    for (const { owner } of owners) {
      const { rows } = await pool.query(
        `SELECT e.observation_id AS seed_id,e.revision AS seed_revision,
           e.content_sha256 AS seed_hash,e.embedding_dimensions,e.embedding::text AS seed_embedding,
           ${REVISION_COLUMNS}
         FROM keeper.revision_embeddings e
         LEFT JOIN keeper.observations o ON o.owner=e.owner AND o.id=e.observation_id
         LEFT JOIN keeper.revisions r ON r.owner=e.owner AND r.observation_id=e.observation_id AND r.revision=e.revision
         WHERE e.owner=$1 AND e.embedding_model=$2 ORDER BY e.observation_id,e.revision LIMIT $3`,
        [owner, config.indexIdentity, header.provenance.coverage.sourceCount - seed.rows.length + 1]);
      if (seed.rows.length + rows.length > header.provenance.coverage.sourceCount) {
        throw seedError('STAGE_SEED_COUNT_INVALID');
      }
      const entries = [];
      for (const row of rows) {
        if (!row.id || row.seed_revision !== row.revision || row.embedding_dimensions !== config.dimensions
            || fingerprint(revisionContent(row)) !== row.seed_hash) throw seedError('STAGE_SEED_SOURCE_INVALID');
        seed.rows.push({ owner, observation_id: row.seed_id, revision: row.seed_revision,
          content_sha256: row.seed_hash, embedding: JSON.parse(row.seed_embedding) });
        entries.push([`${row.seed_id}:${row.seed_revision}`, row.seed_hash]);
      }
      entries.sort(([a], [b]) => compareText(a, b));
      // Complete original coverage had identical source/target entries.
      // Reconstruct that proof without applying today's retention clock to the archive.
      receipts.push([owner, createHash('sha256').update(JSON.stringify({
        sourceEntries: entries, targetEntries: entries,
      })).digest('hex')]);
    }
    receipts.sort(([a], [b]) => compareText(a, b));
    const receipt = createHash('sha256').update(JSON.stringify({ owners: receipts })).digest('hex');
    if (header.provenance.coverage.receipt !== receipt
        || header.provenance.coverage.ownerCount !== owners.length) throw seedError('STAGE_SEED_RECEIPT_MISMATCH');
    validateSeed(seed, config);
    return seed;
  }

  async function coverageIndex(owner) {
    owner = text(owner, 'owner');
    const config = await vectorConfig();
    const { sourceMap, sourceFingerprintMismatch } = await coverageSource(pool, owner, config);
    const target = await pool.query(
      `SELECT observation_id,revision,content_sha256
       FROM keeper.revision_embeddings
       WHERE owner=$1 AND embedding_model=$2 AND embedding_dimensions=$3`,
      [owner, config.indexIdentity, config.dimensions]);
    const targetMap = new Map();
    for (const row of target.rows) {
      const key = `${row.observation_id}:${row.revision}`;
      if (targetMap.has(key)) throw new KeeperError('Duplicate target vector identity', 503);
      targetMap.set(key, row.content_sha256);
    }
    const missing = [...sourceMap.keys()].filter(key => !targetMap.has(key)).sort();
    const unexpected = [...targetMap.keys()].filter(key => !sourceMap.has(key)).sort();
    const mismatched = [...sourceMap.keys()].filter(key => targetMap.has(key)
      && sourceMap.get(key) !== targetMap.get(key)).sort();
    const sourceEntries = [...sourceMap.entries()].sort(([a], [b]) => compareText(a, b));
    const targetEntries = [...targetMap.entries()].sort(([a], [b]) => compareText(a, b));
    const receipt = createHash('sha256').update(JSON.stringify({ sourceEntries, targetEntries })).digest('hex');
    return {
      sourceCount: sourceMap.size,
      targetCount: targetMap.size,
      missingCount: missing.length,
      unexpectedCount: unexpected.length,
      mismatchedCount: mismatched.length,
      sourceFingerprintMismatch,
      complete: missing.length === 0 && unexpected.length === 0 && mismatched.length === 0
       && sourceFingerprintMismatch === 0 && sourceMap.size === targetMap.size,
      receipt,
    };
  }

  async function coverageAllIndex() {
    const { rows } = await pool.query('SELECT owner FROM keeper.owners ORDER BY owner');
    const owners = rows.map(row => row.owner).sort(compareText);
    const coverage = [];
    for (const owner of owners) coverage.push(await coverageIndex(owner));
    const totals = coverage.reduce((sum, row) => ({
      sourceCount: sum.sourceCount + row.sourceCount,
      targetCount: sum.targetCount + row.targetCount,
      missingCount: sum.missingCount + row.missingCount,
      unexpectedCount: sum.unexpectedCount + row.unexpectedCount,
      mismatchedCount: sum.mismatchedCount + row.mismatchedCount,
      sourceFingerprintMismatch: sum.sourceFingerprintMismatch + row.sourceFingerprintMismatch,
    }), { sourceCount: 0, targetCount: 0, missingCount: 0, unexpectedCount: 0,
      mismatchedCount: 0, sourceFingerprintMismatch: 0 });
    const receipt = createHash('sha256').update(JSON.stringify({
      owners: owners.map((owner, index) => [owner, coverage[index].receipt]),
    })).digest('hex');
    return { ...totals, ownerCount: coverage.length, complete: totals.missingCount === 0
      && totals.unexpectedCount === 0 && totals.mismatchedCount === 0
      && totals.sourceFingerprintMismatch === 0
      && totals.sourceCount === totals.targetCount, coverage, receipt };
  }

  async function inventoryCountsAllIndex() {
    const { rows } = await pool.query('SELECT owner FROM keeper.owners ORDER BY owner');
    const config = await vectorConfig();
    const totals = { ownerCount: rows.length, storedVectorCount: 0, activeVisibleCurrentCount: 0,
      overlapCount: 0, storedOutsideActiveCount: 0 };
    for (const { owner } of rows) {
      const visible = await graphVisibility(pool, owner);
      const counts = await pool.query(
        `WITH stored AS (
           SELECT DISTINCT observation_id,revision FROM keeper.revision_embeddings
           WHERE owner=$1 AND embedding_model<>$2
         ), active_visible AS (
           SELECT o.id AS observation_id,o.revision ${REVISION_FROM}
           WHERE o.owner=$1 AND ${ACTIVE}
             AND ${canonicalVisibility('o.entity_id', '$3')} AND ${canonicalVisibility('o.target_id', '$3')}
             AND ${canonicalObservationVisibility('$3')}
         )
         SELECT (SELECT count(*)::int FROM stored) AS stored_vector_count,
           (SELECT count(*)::int FROM active_visible) AS active_visible_current_count,
           (SELECT count(*)::int FROM stored s JOIN active_visible a
             USING (observation_id,revision)) AS overlap_count`,
        [owner, config.indexIdentity, visible]);
      const count = counts.rows[0];
      totals.storedVectorCount += count.stored_vector_count;
      totals.activeVisibleCurrentCount += count.active_visible_current_count;
      totals.overlapCount += count.overlap_count;
    }
    totals.storedOutsideActiveCount = totals.storedVectorCount - totals.overlapCount;
    return totals;
  }

  return { capabilities, traverse, syncGraph, requireGraph: () => requireCapability('graph'), index, search, exactEntityFact,
    reconcileIndex, stageIndex, stageAllIndex, seedAllIndex, exportIndexSeed,
    coverageIndex, coverageAllIndex, inventoryCountsAllIndex };
}

module.exports = {
  createKeeperExtensions, ensureAgeLoaded, graphName, graphCatalog, prepareGraphRead,
  revisionContent, projectionRelevance, MAX_ENTITIES, MAX_RELATIONSHIPS,
  DEFAULT_INDEX_BATCH, INDEX_BUDGET_MS,
};
