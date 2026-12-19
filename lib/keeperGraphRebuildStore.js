'use strict';

const { randomUUID } = require('node:crypto');
const { KeeperError, text, uuid, fingerprint } = require('./keeperKnowledge');
const { ENTITY_TYPES, EDGE_TYPES, MAX_BATCH, prepareSources } = require('./keeperGraphRebuild');

const STAGING_DDL = `
CREATE SCHEMA IF NOT EXISTS keeper_rebuild;
CREATE TABLE IF NOT EXISTS keeper_rebuild.runs (
  id uuid PRIMARY KEY, owner text NOT NULL, campaign text NOT NULL,
  graph_name text NOT NULL UNIQUE CHECK(graph_name ~ '^gr_[a-f0-9]{40}$'),
  mode text NOT NULL CHECK(mode IN ('sample','night')), sample_ids text[],
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX IF NOT EXISTS keeper_rebuild_one_sample
  ON keeper_rebuild.runs(owner,campaign) WHERE mode='sample';
ALTER TABLE keeper_rebuild.runs ADD COLUMN IF NOT EXISTS scope text
  CHECK(scope IN ('full','messages_only'));
ALTER TABLE keeper_rebuild.runs ADD COLUMN IF NOT EXISTS legacy_manifest jsonb;
CREATE TABLE IF NOT EXISTS keeper_rebuild.sources (
  run_id uuid NOT NULL REFERENCES keeper_rebuild.runs(id), source_id text NOT NULL,
  source_version text NOT NULL, source_at timestamptz NOT NULL, old_node_ids jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','leased','complete','failed')),
  lease_id uuid, lease_until timestamptz, reason text,
  PRIMARY KEY(run_id,source_id)
);
ALTER TABLE keeper_rebuild.sources ADD COLUMN IF NOT EXISTS legacy_kind text;
ALTER TABLE keeper_rebuild.sources ADD COLUMN IF NOT EXISTS legacy_entity_id uuid;
ALTER TABLE keeper_rebuild.sources ADD COLUMN IF NOT EXISTS disposition jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS keeper_rebuild_concept_identity
  ON keeper_rebuild.sources(run_id,legacy_entity_id) WHERE legacy_kind='concept';
CREATE TABLE IF NOT EXISTS keeper_rebuild.nodes (
  run_id uuid NOT NULL REFERENCES keeper_rebuild.runs(id), id text NOT NULL,
  type text NOT NULL, name text NOT NULL, embedding public.vector NOT NULL,
  PRIMARY KEY(run_id,id)
);
CREATE TABLE IF NOT EXISTS keeper_rebuild.identities (
  run_id uuid NOT NULL, namespace text NOT NULL, key text NOT NULL, node_id text NOT NULL,
  PRIMARY KEY(run_id,namespace,key),
  FOREIGN KEY(run_id,node_id) REFERENCES keeper_rebuild.nodes(run_id,id)
);
CREATE TABLE IF NOT EXISTS keeper_rebuild.edges (
  run_id uuid NOT NULL, id text NOT NULL, from_id text NOT NULL, to_id text NOT NULL,
  type text NOT NULL, channel text NOT NULL, confidence double precision NOT NULL CHECK(confidence BETWEEN 0 AND 1),
  first_seen timestamptz NOT NULL, last_seen timestamptz NOT NULL, evidence jsonb NOT NULL,
  PRIMARY KEY(run_id,id),
  FOREIGN KEY(run_id,from_id) REFERENCES keeper_rebuild.nodes(run_id,id),
  FOREIGN KEY(run_id,to_id) REFERENCES keeper_rebuild.nodes(run_id,id),
  CHECK(first_seen<=last_seen)
);
CREATE TABLE IF NOT EXISTS keeper_rebuild.curator (
  run_id uuid NOT NULL REFERENCES keeper_rebuild.runs(id), id text NOT NULL,
  proposal jsonb NOT NULL, state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','accepted','rejected')),
  PRIMARY KEY(run_id,id)
);
CREATE TABLE IF NOT EXISTS keeper_rebuild.evidence_map (
  run_id uuid NOT NULL, old_node_id text NOT NULL, edge_id text NOT NULL, source_id text NOT NULL,
  PRIMARY KEY(run_id,old_node_id,edge_id,source_id),
  FOREIGN KEY(run_id,edge_id) REFERENCES keeper_rebuild.edges(run_id,id),
  FOREIGN KEY(run_id,source_id) REFERENCES keeper_rebuild.sources(run_id,source_id)
);`;

function createGraphRebuildStore({ pool, owner, runId, mode, readSources, sourceCurrent, sourcesCurrent,
  campaign = 'graph-rebuild-20261214' }) {
  owner = text(owner, 'owner');
  runId = uuid(runId, 'runId');
  if (!['sample', 'night'].includes(mode) || typeof readSources !== 'function'
      || typeof sourceCurrent !== 'function'
      || sourcesCurrent !== undefined && typeof sourcesCurrent !== 'function') {
    throw new KeeperError('Staging requires authoritative source adapters');
  }
  const graph = 'gr_' + fingerprint({ owner, runId }).slice(0, 40);
  const vector = values => {
    if (!Array.isArray(values) || !values.length || values.some(value => !Number.isFinite(value))) {
      throw new KeeperError('Invalid staging embedding');
    }
    return `[${values.join(',')}]`;
  };
  async function transaction(action) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s';SET LOCAL lock_timeout='500ms'");
      const result = await action(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  async function age(client, statement, params) {
    const result = await client.query(`SELECT * FROM ag_catalog.cypher('${graph}', $rebuild$${statement}$rebuild$,
      $1::ag_catalog.agtype) AS (result ag_catalog.agtype)`, [JSON.stringify(params)]);
    if (result.rows.length !== 1 || result.rows[0].result == null) {
      throw new KeeperError('Staging graph write did not return exactly one record', 503);
    }
  }
  async function prepareAge(client) {
    const loaded = (await client.query(
      "SELECT EXISTS(SELECT 1 FROM pg_settings WHERE name='age.enable_containment') AS loaded")).rows[0].loaded;
    if (!loaded) await client.query("LOAD 'age'");
    await client.query('SET LOCAL search_path=ag_catalog,public');
  }
  async function lockRun(client) {
    const row = (await client.query('SELECT * FROM keeper_rebuild.runs WHERE id=$1 FOR UPDATE', [runId])).rows[0];
    if (!row || row.owner !== owner || row.graph_name !== graph || row.mode !== mode || row.campaign !== campaign) {
      throw new KeeperError('Staging run identity does not match', 409);
    }
    return row;
  }
  async function conceptInventory(client) {
    return (await client.query(`SELECT count(*)::int AS current,
      count(*) FILTER(WHERE NOT EXISTS (SELECT 1 FROM keeper_rebuild.sources s
        WHERE s.run_id=$1 AND s.legacy_kind='concept' AND s.legacy_entity_id=e.id))::int AS missing
      FROM keeper.entities e WHERE owner=$2 AND kind='concept'`, [runId, owner])).rows[0];
  }
  return {
    graph,
    async initialize() {
      return transaction(async client => {
        const extensions = (await client.query(
          "SELECT extname FROM pg_extension WHERE extname IN ('age','vector')")).rows;
        if (extensions.length !== 2) throw new KeeperError('Existing AGE and pgvector extensions are required', 503);
        await client.query(STAGING_DDL);
        await client.query(`INSERT INTO keeper_rebuild.runs(id,owner,campaign,graph_name,mode)
          VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING`, [runId, owner, campaign, graph, mode]);
        await lockRun(client);
        await prepareAge(client);
        if (!(await client.query('SELECT 1 FROM ag_catalog.ag_graph WHERE name=$1', [graph])).rows.length) {
          await client.query('SELECT ag_catalog.create_graph($1)', [graph]);
          await client.query("SELECT ag_catalog.create_vlabel($1,'Entity')", [graph]);
          await client.query("SELECT ag_catalog.create_elabel($1,'Relation')", [graph]);
        }
        return { status: 'staging_ready', graph };
      });
    },
    async enqueue(records) {
      if (!Array.isArray(records) || !records.length || records.length > MAX_BATCH) {
        throw new KeeperError('Enqueue requires 1-20 admitted source references');
      }
      return transaction(async client => {
        await lockRun(client);
        if (sourcesCurrent && await sourcesCurrent(records) !== true) {
          throw new KeeperError('Source authority or version changed', 409);
        }
        for (const record of records) {
          if (!sourcesCurrent && !await sourceCurrent(record)) throw new KeeperError('Source authority or version changed', 409);
          const conceptId = record.legacy_kind === 'concept' ? uuid(record.legacy_entity_id, 'legacy_entity_id') : null;
          if (conceptId && !(await client.query(
            "SELECT 1 FROM keeper.entities WHERE owner=$1 AND id=$2 AND kind='concept'", [owner, conceptId])).rows.length) {
            throw new KeeperError('Legacy concept source does not identify a canonical concept', 409);
          }
          const saved = await client.query(`INSERT INTO keeper_rebuild.sources
            (run_id,source_id,source_version,source_at,old_node_ids,legacy_kind,legacy_entity_id)
            VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)
            ON CONFLICT(run_id,source_id) DO UPDATE SET source_id=EXCLUDED.source_id
              WHERE keeper_rebuild.sources.source_version=EXCLUDED.source_version
                AND keeper_rebuild.sources.source_at=EXCLUDED.source_at
                AND keeper_rebuild.sources.old_node_ids=EXCLUDED.old_node_ids
                AND keeper_rebuild.sources.legacy_kind IS NOT DISTINCT FROM EXCLUDED.legacy_kind
                AND keeper_rebuild.sources.legacy_entity_id IS NOT DISTINCT FROM EXCLUDED.legacy_entity_id
            RETURNING source_id`, [runId, text(record.source_id, 'source_id'),
            text(record.source_version, 'source_version'), record.timestamp, JSON.stringify(record.old_node_ids || []),
            record.legacy_kind == null ? null : text(record.legacy_kind, 'legacy_kind', 80), conceptId]);
          if (saved.rows.length !== 1) throw new KeeperError('Queued source changed; a run cannot replace its evidence version', 409);
        }
      });
    },
    async legacyManifest() {
      return transaction(async client => (await lockRun(client)).legacy_manifest || null);
    },
    async saveLegacyManifest(manifest) {
      if (!manifest || manifest.owner !== owner || !/^k_[a-f0-9]{60}$/.test(manifest.graph)
          || typeof manifest.revision !== 'string' || !manifest.revision
          || !Number.isFinite(Date.parse(manifest.captured_at))
          || !Array.isArray(manifest.nodes) || !manifest.nodes.length
          || manifest.nodes.length > 10000
          || new Set(manifest.nodes.map(node => node.id)).size !== manifest.nodes.length) {
        throw new KeeperError('A complete nonempty legacy message manifest is required');
      }
      for (const node of manifest.nodes) {
        uuid(node.id, 'legacy node'); uuid(node.source_id, 'legacy source');
        if (!['conversation', 'communication_address', 'messaging_channel'].includes(node.kind)) {
          throw new KeeperError('Legacy manifest contains a non-message node');
        }
        if (node.kind === 'conversation') uuid(node.conversation_id, 'legacy conversation');
        if (node.kind === 'communication_address') text(node.identity, 'legacy identity', 500);
      }
      return transaction(async client => {
        const run = await lockRun(client);
        if (run.legacy_manifest && fingerprint(run.legacy_manifest) !== fingerprint(manifest)) {
          throw new KeeperError('A sealed legacy manifest cannot be replaced', 409);
        }
        await client.query('UPDATE keeper_rebuild.runs SET legacy_manifest=$2::jsonb WHERE id=$1',
          [runId, JSON.stringify(manifest)]);
        return manifest;
      });
    },
    async claim({ limit, daytimeSample }) {
      if (limit !== MAX_BATCH || daytimeSample !== (mode === 'sample')) throw new KeeperError('Incorrect staging batch mode');
      return transaction(async client => {
        const run = await lockRun(client);
        if (mode === 'night' && !['full', 'messages_only'].includes(run.scope)) {
          throw new KeeperError('Night staging scope has not been selected', 409);
        }
        if ((await client.query(`SELECT 1 FROM keeper_rebuild.sources WHERE run_id=$1
          AND state='leased' AND lease_until>clock_timestamp() LIMIT 1`, [runId])).rows.length) {
          throw new KeeperError('A staging batch is already active', 409);
        }
        const refs = (await client.query(`SELECT * FROM keeper_rebuild.sources WHERE run_id=$1
          AND (state='pending' OR state='leased' AND lease_until<=clock_timestamp())
          AND ($2::text[] IS NULL OR source_id=ANY($2))
          AND ($4::text[] IS NULL OR legacy_kind=ANY($4))
          ORDER BY source_id LIMIT $3 FOR UPDATE`, [runId, run.sample_ids, limit,
          run.scope === 'messages_only' ? ['conversation', 'communication_address', 'messaging_channel'] : null])).rows;
        if (!refs.length) return null;
        if (mode === 'sample' && !run.sample_ids) await client.query(
          'UPDATE keeper_rebuild.runs SET sample_ids=$2 WHERE id=$1', [runId, refs.map(row => row.source_id)]);
        const records = await readSources(refs);
        if (!Array.isArray(records) || records.length !== refs.length || refs.some(ref =>
          records.filter(record => record.source_id === ref.source_id && record.source_version === ref.source_version).length !== 1)) {
          throw new KeeperError('Admitted source batch is incomplete or changed', 409);
        }
        const lease = randomUUID();
        await client.query(`UPDATE keeper_rebuild.sources SET state='leased',lease_id=$2,
          lease_until=clock_timestamp()+interval '10 minutes' WHERE run_id=$1 AND source_id=ANY($3)`,
        [runId, lease, refs.map(row => row.source_id)]);
        return { run_id: runId, lease_id: lease, refs, records: records.map(record => ({
          ...record, legacy_kind: refs.find(ref => ref.source_id === record.source_id).legacy_kind,
        })) };
      });
    },
    async renew(claim, remaining) {
      const result = await pool.query(`UPDATE keeper_rebuild.sources
        SET lease_until=clock_timestamp()+interval '10 minutes' WHERE run_id=$1 AND lease_id=$2
        AND state='leased' AND lease_until>clock_timestamp() RETURNING source_id`, [runId, claim.lease_id]);
      if (result.rows.length !== remaining) throw new KeeperError('Staging lease changed between items', 409);
    },
    async findExact(identity) {
      return (await pool.query(`SELECT n.id,n.type FROM keeper_rebuild.identities i JOIN keeper_rebuild.nodes n
        ON n.run_id=i.run_id AND n.id=i.node_id WHERE i.run_id=$1 AND i.namespace=$2 AND i.key=$3`,
      [runId, identity.namespace, identity.key])).rows;
    },
    async nearest(type, embedding) {
      return (await pool.query(`SELECT id,greatest(0,least(1,1-(embedding<=>$3::public.vector))) AS confidence
        FROM keeper_rebuild.nodes WHERE run_id=$1 AND type=$2 AND 1-(embedding<=>$3::public.vector)>=0.5
        ORDER BY embedding<=>$3::public.vector,id LIMIT 5`, [runId, type, vector(embedding)])).rows;
    },
    async commit(claim, staged, { signal }) {
      if (claim.records.length !== 1) throw new KeeperError('Staging commits exactly one admitted item at a time');
      return transaction(async client => {
        await lockRun(client);
        signal.throwIfAborted();
        const refs = (await client.query(`SELECT * FROM keeper_rebuild.sources WHERE run_id=$1
          AND lease_id=$2 AND state='leased' AND lease_until>clock_timestamp()
          AND source_id=$3 FOR UPDATE`,
        [runId, claim.lease_id, claim.records[0].source_id])).rows;
        if (refs.length !== claim.records.length || refs.some(ref =>
          !claim.records.some(record => record.source_id === ref.source_id && record.source_version === ref.source_version))) {
          throw new KeeperError('Staging lease expired or changed', 409);
        }
        for (const ref of refs) if (!await sourceCurrent(ref)) throw new KeeperError('Source no longer authorized/current', 409);
        if (staged.nodes.length || staged.edges.length) await prepareAge(client);
        for (const node of staged.nodes) {
          if (!ENTITY_TYPES.includes(node.type)) throw new KeeperError('Invalid staging entity type');
          await client.query(`INSERT INTO keeper_rebuild.nodes(run_id,id,type,name,embedding)
            VALUES($1,$2,$3,$4,$5::public.vector) ON CONFLICT(run_id,id) DO UPDATE SET name=EXCLUDED.name,embedding=EXCLUDED.embedding`,
          [runId, node.id, node.type, node.name, vector(node.vector)]);
          for (const identity of node.identifiers) {
            const result = await client.query(`INSERT INTO keeper_rebuild.identities(run_id,namespace,key,node_id)
              VALUES($1,$2,$3,$4) ON CONFLICT(run_id,namespace,key) DO UPDATE SET key=EXCLUDED.key
              WHERE keeper_rebuild.identities.node_id=EXCLUDED.node_id RETURNING node_id`,
            [runId, identity.namespace, identity.key, node.id]);
            if (!result.rows.length) throw new KeeperError('Concurrent exact identity conflict', 409);
          }
          const identities = (await client.query(`SELECT namespace,key FROM keeper_rebuild.identities
            WHERE run_id=$1 AND node_id=$2 ORDER BY namespace,key`, [runId, node.id])).rows;
          const properties = { entity_id: node.id, owner, name: node.name, concept: node.type, category: node.type,
            source_system: 'keeper-rebuild', email_addresses: identities.filter(id => id.namespace === 'email').map(id => id.key),
            phone_numbers: identities.filter(id => id.namespace === 'phone').map(id => id.key),
            device_ids: identities.filter(id => id.namespace === 'device_id').map(id => id.key) };
          await age(client, `UNWIND $entities AS item
            MERGE (n:Entity {owner:$owner,entity_id:item.entity_id})
            SET ${Object.keys(properties).map(key => `n.${key}=item.${key}`).join(',')} RETURN n`,
          { owner, entities: [properties] });
        }
        for (const edge of staged.edges) {
          if (!EDGE_TYPES.includes(edge.type)) throw new KeeperError('Invalid staging edge type');
          const id = fingerprint({ from: edge.from, to: edge.to, type: edge.type, channel: edge.channel });
          const saved = (await client.query(`INSERT INTO keeper_rebuild.edges
            (run_id,id,from_id,to_id,type,channel,confidence,first_seen,last_seen,evidence)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
            ON CONFLICT(run_id,id) DO UPDATE SET confidence=greatest(keeper_rebuild.edges.confidence,EXCLUDED.confidence),
              first_seen=least(keeper_rebuild.edges.first_seen,EXCLUDED.first_seen),
              last_seen=greatest(keeper_rebuild.edges.last_seen,EXCLUDED.last_seen),
              evidence=(SELECT jsonb_agg(DISTINCT value) FROM jsonb_array_elements(keeper_rebuild.edges.evidence||EXCLUDED.evidence))
            RETURNING *`, [runId, id, edge.from, edge.to, edge.type, edge.channel, edge.confidence,
            edge.first_seen, edge.last_seen, JSON.stringify(edge.evidence)])).rows[0];
          const properties = {
            observation_id: id, owner, predicate: edge.type, channel: edge.channel, confidence: saved.confidence,
            first_seen: saved.first_seen.toISOString(), last_seen: saved.last_seen.toISOString(),
            observed_at: saved.last_seen.toISOString(), evidence: saved.evidence,
            source_system: 'keeper-rebuild', source_key: id,
          };
          await age(client, `UNWIND $relations AS item
            MATCH (a:Entity {owner:$owner,entity_id:item.from_id})
            MATCH (b:Entity {owner:$owner,entity_id:item.to_id})
            MERGE (a)-[r:Relation {owner:$owner,observation_id:item.observation_id}]->(b)
            SET ${Object.keys(properties).map(key => `r.${key}=item.${key}`).join(',')} RETURN r`,
          { owner, relations: [{ ...properties, from_id: edge.from, to_id: edge.to }] });
          for (const ref of edge.evidence) {
            const source = refs.find(row => row.source_id === ref.source_id);
            if (!source) throw new KeeperError('Edge refers to a source outside the leased batch', 409);
            for (const oldId of source.old_node_ids) await client.query(`INSERT INTO keeper_rebuild.evidence_map
              (run_id,old_node_id,edge_id,source_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [runId, oldId, id, ref.source_id]);
          }
        }
        const uncovered = refs.filter(ref => ref.old_node_ids.length
          && !staged.edges.some(edge => edge.evidence.some(evidence => evidence.source_id === ref.source_id)));
        const review = [...staged.review, ...uncovered.map(ref => ({ reviewer: 'hearth',
          reason: 'unmapped_legacy_evidence', source_id: ref.source_id, source_version: ref.source_version,
          old_node_ids: ref.old_node_ids, evidence: prepareSources(claim.records).map(source => source.evidence) }))];
        for (const proposal of review) await client.query(`INSERT INTO keeper_rebuild.curator(run_id,id,proposal)
          VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING`, [runId, fingerprint(proposal), JSON.stringify(proposal)]);
        signal.throwIfAborted();
        const types = [...new Set(staged.nodes.map(node => node.type))].sort();
        await client.query(`UPDATE keeper_rebuild.sources SET state='complete',lease_id=NULL,lease_until=NULL,reason=NULL,
          disposition=$4::jsonb WHERE run_id=$1 AND lease_id=$2 AND source_id=$3`, [runId, claim.lease_id,
          claim.records[0].source_id, JSON.stringify({ outcome: uncovered.length ? 'unresolved'
            : types.length ? 'mapped' : 'noise', types })]);
        return { status: 'staged', sources: refs.length, nodes: staged.nodes.length, edges: staged.edges.length,
          curator: review.length };
      });
    },
    async release(claim, { reason }) {
      await pool.query(`UPDATE keeper_rebuild.sources SET state=$3,lease_id=NULL,lease_until=NULL,reason=$4
        WHERE run_id=$1 AND lease_id=$2 AND state='leased'`,
      [runId, claim.lease_id, reason === 'paused' ? 'pending' : 'failed', reason]);
    },
    async verifyStagingParity() {
      return transaction(async client => {
        await lockRun(client);
        const ledger = (await client.query(`SELECT
          (SELECT count(*)::int FROM keeper_rebuild.nodes WHERE run_id=$1) AS nodes,
          (SELECT count(*)::int FROM keeper_rebuild.edges WHERE run_id=$1) AS edges`, [runId])).rows[0];
        await prepareAge(client);
        const graphCounts = {};
        for (const [key, statement] of [
          ['nodes', 'MATCH (n) RETURN count(n)'],
          ['edges', 'MATCH ()-[r]->() RETURN count(r)'],
        ]) {
          const result = await client.query(`SELECT result::text AS count FROM ag_catalog.cypher(
            '${graph}', $rebuild$${statement}$rebuild$) AS (result ag_catalog.agtype)`);
          const raw = result.rows.length === 1 ? result.rows[0].count : null;
          if (typeof raw !== 'string' || !/^(0|[1-9]\d*)$/.test(raw)
              || !Number.isSafeInteger(Number(raw))) {
            throw new KeeperError('Staging graph count is unavailable or invalid', 503);
          }
          graphCounts[key] = Number(raw);
        }
        if (!ledger || !Number.isSafeInteger(ledger.nodes) || ledger.nodes < 0
            || !Number.isSafeInteger(ledger.edges) || ledger.edges < 0) {
          throw new KeeperError('Staging ledger count is unavailable or invalid', 503);
        }
        return { ledger: { nodes: ledger.nodes, edges: ledger.edges }, graph: graphCounts,
          exact: ledger.nodes === graphCounts.nodes && ledger.edges === graphCounts.edges };
      });
    },
    async report() {
      return transaction(async client => {
        const run = await lockRun(client);
        const inventory = await conceptInventory(client);
        const counts = (await client.query(`SELECT
          (SELECT count(*)::int FROM keeper_rebuild.nodes WHERE run_id=$1) AS nodes,
          (SELECT count(*)::int FROM keeper_rebuild.edges WHERE run_id=$1) AS edges,
          (SELECT count(*)::int FROM keeper_rebuild.curator WHERE run_id=$1 AND state='pending') AS curator`,
        [runId])).rows[0];
        const concepts = (await client.query(`SELECT count(*)::int AS queued,
          count(*) FILTER(WHERE state='complete' AND disposition->>'outcome'='mapped')::int AS mapped,
          count(*) FILTER(WHERE state='complete' AND disposition->>'outcome'='noise')::int AS noise,
          count(*) FILTER(WHERE state<>'complete' OR disposition IS NULL OR disposition->>'outcome'='unresolved')::int AS unresolved
          FROM keeper_rebuild.sources WHERE run_id=$1 AND legacy_kind='concept'`, [runId])).rows[0];
        const byType = (await client.query(`SELECT type,count(*)::int AS concepts
          FROM keeper_rebuild.sources s CROSS JOIN LATERAL jsonb_array_elements_text(s.disposition->'types') AS mapped(type)
          WHERE run_id=$1 AND legacy_kind='concept' AND state='complete'
          GROUP BY type ORDER BY type`, [runId])).rows;
        const mapped = (await client.query(`SELECT count(DISTINCT old_node_id)::int AS count
          FROM keeper_rebuild.evidence_map WHERE run_id=$1
            AND old_node_id IN (SELECT value->>'id' FROM jsonb_array_elements($2::jsonb))`,
        [runId, JSON.stringify(run.legacy_manifest?.nodes || [])])).rows[0].count;
        const legacyTotal = run.legacy_manifest?.nodes.length || 0;
        const sourceCoverage = (await client.query(`SELECT count(*)::int AS queued,
          count(*) FILTER(WHERE s.state<>'complete' OR s.disposition IS NULL OR s.disposition->>'outcome'='unresolved'
            OR NOT EXISTS(SELECT 1 FROM keeper_rebuild.evidence_map m
              WHERE m.run_id=s.run_id AND m.source_id=s.source_id))::int AS unresolved
          FROM keeper_rebuild.sources s WHERE s.run_id=$1 AND jsonb_array_length(s.old_node_ids)>0`,
        [runId])).rows[0];
        return { legacy_evidence: { total: legacyTotal, mapped, unmapped: legacyTotal - mapped,
          source_references: sourceCoverage.queued, unresolved_sources: sourceCoverage.unresolved,
          coverage_complete: legacyTotal > 0 && mapped === legacyTotal
            && sourceCoverage.queued > 0 && sourceCoverage.unresolved === 0 },
          scope: run.scope || (mode === 'sample' ? 'sample' : null),
          concepts_deferred: run.scope === 'messages_only',
          counts, relationships_per_age_entity: counts.nodes ? counts.edges / counts.nodes : null,
          entity_types: (await client.query(`SELECT type,count(*)::int AS count FROM keeper_rebuild.nodes
            WHERE run_id=$1 GROUP BY type ORDER BY type`, [runId])).rows,
          concept_split: { baseline: 3369, current: inventory.current, missing: inventory.missing, ...concepts,
            mapped_by_type: byType, type_counts_can_overlap: true,
            coverage_complete: concepts.queued >= 3369 && concepts.queued === inventory.current
              && inventory.missing === 0 && concepts.unresolved === 0 },
          baseline_feed_last_seen: { home_assistant: '2026-10-24', unifi: '2026-12-11' } };
      });
    },
    async selectNightScope() {
      if (mode !== 'night') throw new KeeperError('Night scope selection requires night mode');
      return transaction(async client => {
        const run = await lockRun(client);
        const inventory = await conceptInventory(client);
        const queued = (await client.query(`SELECT count(*)::int AS count FROM keeper_rebuild.sources
          WHERE run_id=$1 AND legacy_kind='concept'`, [runId])).rows[0].count;
        const complete = inventory.current >= 3369 && queued === inventory.current && inventory.missing === 0;
        const scope = run.scope || (complete ? 'full' : 'messages_only');
        if (!run.scope) {
          await client.query('UPDATE keeper_rebuild.runs SET scope=$2 WHERE id=$1', [runId, scope]);
        }
        return { scope, concepts_deferred: scope === 'messages_only',
          reason: run.scope ? 'persisted_run_scope' : complete ? 'complete_concept_manifest' : 'incomplete_concept_manifest',
          concept_manifest: { baseline: 3369, ...inventory, queued } };
      });
    },
  };
}

module.exports = { createGraphRebuildStore };
