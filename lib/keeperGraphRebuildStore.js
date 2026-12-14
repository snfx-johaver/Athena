'use strict';

const { randomUUID } = require('node:crypto');
const { KeeperError, text, uuid, fingerprint } = require('./keeperKnowledge');
const { ENTITY_TYPES, EDGE_TYPES, MAX_BATCH } = require('./keeperGraphRebuild');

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
CREATE TABLE IF NOT EXISTS keeper_rebuild.sources (
  run_id uuid NOT NULL REFERENCES keeper_rebuild.runs(id), source_id text NOT NULL,
  source_version text NOT NULL, source_at timestamptz NOT NULL, old_node_ids jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','leased','complete','failed')),
  lease_id uuid, lease_until timestamptz, reason text,
  PRIMARY KEY(run_id,source_id)
);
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

function createGraphRebuildStore({ pool, owner, runId, mode, readSources, sourceCurrent,
  campaign = 'graph-rebuild-20261214' }) {
  owner = text(owner, 'owner');
  runId = uuid(runId, 'runId');
  if (!['sample', 'night'].includes(mode) || typeof readSources !== 'function'
      || typeof sourceCurrent !== 'function') throw new KeeperError('Staging requires authoritative source adapters');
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
        for (const record of records) {
          if (!await sourceCurrent(record)) throw new KeeperError('Source authority or version changed', 409);
          await client.query(`INSERT INTO keeper_rebuild.sources
            (run_id,source_id,source_version,source_at,old_node_ids) VALUES($1,$2,$3,$4,$5::jsonb)
            ON CONFLICT(run_id,source_id) DO NOTHING`, [runId, text(record.source_id, 'source_id'),
            text(record.source_version, 'source_version'), record.timestamp, JSON.stringify(record.old_node_ids || [])]);
        }
      });
    },
    async claim({ limit, daytimeSample }) {
      if (limit !== MAX_BATCH || daytimeSample !== (mode === 'sample')) throw new KeeperError('Incorrect staging batch mode');
      return transaction(async client => {
        const run = await lockRun(client);
        if ((await client.query(`SELECT 1 FROM keeper_rebuild.sources WHERE run_id=$1
          AND state='leased' AND lease_until>clock_timestamp() LIMIT 1`, [runId])).rows.length) {
          throw new KeeperError('A staging batch is already active', 409);
        }
        const refs = (await client.query(`SELECT * FROM keeper_rebuild.sources WHERE run_id=$1
          AND (state='pending' OR state='leased' AND lease_until<=clock_timestamp())
          AND ($2::text[] IS NULL OR source_id=ANY($2))
          ORDER BY source_id LIMIT $3 FOR UPDATE`, [runId, run.sample_ids, limit])).rows;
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
        return { run_id: runId, lease_id: lease, refs, records };
      });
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
      return transaction(async client => {
        await lockRun(client);
        signal.throwIfAborted();
        const refs = (await client.query(`SELECT * FROM keeper_rebuild.sources WHERE run_id=$1
          AND lease_id=$2 AND state='leased' AND lease_until>clock_timestamp() FOR UPDATE`,
        [runId, claim.lease_id])).rows;
        if (refs.length !== claim.records.length || refs.some(ref =>
          !claim.records.some(record => record.source_id === ref.source_id && record.source_version === ref.source_version))) {
          throw new KeeperError('Staging lease expired or changed', 409);
        }
        for (const ref of refs) if (!await sourceCurrent(ref)) throw new KeeperError('Source no longer authorized/current', 409);
        await prepareAge(client);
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
        for (const proposal of staged.review) await client.query(`INSERT INTO keeper_rebuild.curator(run_id,id,proposal)
          VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING`, [runId, fingerprint(proposal), JSON.stringify(proposal)]);
        signal.throwIfAborted();
        await client.query(`UPDATE keeper_rebuild.sources SET state='complete',lease_id=NULL,lease_until=NULL,reason=NULL
          WHERE run_id=$1 AND lease_id=$2`, [runId, claim.lease_id]);
        return { status: 'staged', sources: refs.length, nodes: staged.nodes.length, edges: staged.edges.length,
          curator: staged.review.length };
      });
    },
    async release(claim, { reason }) {
      await pool.query(`UPDATE keeper_rebuild.sources SET state=$3,lease_id=NULL,lease_until=NULL,reason=$4
        WHERE run_id=$1 AND lease_id=$2 AND state='leased'`,
      [runId, claim.lease_id, reason === 'paused' ? 'pending' : 'failed', reason]);
    },
  };
}

module.exports = { createGraphRebuildStore };
