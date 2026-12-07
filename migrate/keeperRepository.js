'use strict';

const { randomUUID } = require('node:crypto');
const { normalizeInventory, reconcileInventory } = require('../lib/keeperInventory');
const { normalizeKnowledgeProjection, reconcileKnowledgeProjection } = require('../lib/keeperKnowledgeProjection');
const { graphVisibility, canonicalVisibility, canonicalObservationVisibility } = require('../lib/keeperGraphVisibility');
const { keeperLockTrace } = require('../lib/keeperLockDiagnostics');
const {
  KeeperError, text, uuid, timestamp, jsonValue, provenance, expectedRevision,
  fingerprint, observationProjection, stateProjection,
} = require('../lib/keeperKnowledge');

function createKeeperRepository(pool, { onDiagnostic } = {}) {
  async function write(owner, input, operation, payload, action) {
    owner = text(owner, 'owner');
    const key = text(input.idempotency_key, 'idempotency_key', 160);
    const hash = fingerprint({ operation, payload });
    const client = await pool.connect();
    const trace = keeperLockTrace(onDiagnostic, 'canonical_write', client);
    try {
      await client.query('BEGIN');
      trace.emit('transaction_start');
      trace.start('owner_insert');
      await client.query('INSERT INTO keeper.owners(owner) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);
      trace.acquired();
      trace.start();
      // Serialize this owner's revision and receipt decisions on one connection.
      await client.query('SELECT owner FROM keeper.owners WHERE owner = $1 FOR UPDATE', [owner]);
      trace.acquired();
      const previous = await client.query(
        'SELECT fingerprint, result FROM keeper.operations WHERE owner = $1 AND idempotency_key = $2', [owner, key]);
      let result;
      if (previous.rows.length) {
        if (previous.rows[0].fingerprint !== hash) throw new KeeperError('Idempotency key already used for different input', 409);
        result = previous.rows[0].result;
      } else {
        result = await action(client, owner);
        await client.query(
          'INSERT INTO keeper.operations(owner, idempotency_key, fingerprint, result) VALUES ($1,$2,$3,$4::jsonb)',
          [owner, key, hash, JSON.stringify(result)]);
      }
      trace.commitStart();
      await client.query('COMMIT');
      trace.committed();
      return result;
    } catch (error) {
      trace.failed(error);
      await client.query('ROLLBACK');
      trace.emit('transaction_rollback');
      throw error;
    } finally {
      trace.finalize();
      client.release();
    }
  }

  async function assertEntity(client, owner, id) {
    const visible = await graphVisibility(client, owner);
    const result = await client.query(
      `SELECT e.id FROM keeper.entities e WHERE e.owner=$1 AND e.id=$2 AND ${canonicalVisibility('e.id', '$3')}`,
      [owner, id, visible]);
    if (!result.rows.length) throw new KeeperError('Entity not found', 404);
  }

  async function resolveEntity(owner, input) {
    const payload = {
      kind: text(input.kind, 'kind', 80),
      name: text(input.name, 'name', 300),
      entity_id: input.entity_id == null ? null : uuid(input.entity_id, 'entity_id'),
      observed_at: timestamp(input.observed_at, 'observed_at'),
    };
    if (!Array.isArray(input.identities) || !input.identities.length || input.identities.length > 20) {
      throw new KeeperError('identities must contain 1-20 explicit source identities');
    }
    payload.identities = input.identities.map(identity => ({
      namespace: text(identity?.namespace, 'identity.namespace', 80),
      key: text(identity?.key, 'identity.key'),
    })).sort((a, b) => a.namespace.localeCompare(b.namespace) || a.key.localeCompare(b.key));
    return write(owner, input, 'entity', payload, async (client, scope) => {
      const concept = await client.query('SELECT key FROM keeper.concepts WHERE key=$1', [payload.kind]);
      if (!concept.rows.length) throw new KeeperError('Unknown ontology concept', 400);
      const matched = new Set(payload.entity_id ? [payload.entity_id] : []);
      for (const identity of payload.identities) {
        const result = await client.query(
          'SELECT entity_id FROM keeper.identities WHERE owner = $1 AND namespace = $2 AND source_key = $3',
          [scope, identity.namespace, identity.key]);
        for (const row of result.rows) matched.add(row.entity_id);
      }
      if (matched.size > 1) throw new KeeperError('Identities resolve to different entities; no automatic merge', 409);
      const id = matched.size ? [...matched][0] : randomUUID();
      if (matched.size) {
        await assertEntity(client, scope, id);
        const existing = await client.query('SELECT kind FROM keeper.entities WHERE owner = $1 AND id = $2', [scope, id]);
        if (existing.rows[0].kind !== payload.kind) throw new KeeperError('Entity kind conflicts with identity', 409);
      } else {
        await client.query('INSERT INTO keeper.entities(owner,id,kind,name) VALUES ($1,$2,$3,$4)',
          [scope, id, payload.kind, payload.name]);
      }
      for (const identity of payload.identities) {
        await client.query(
          'INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
          [scope, identity.namespace, identity.key, id, payload.observed_at]);
      }
      const result = await client.query('SELECT * FROM keeper.entities WHERE owner = $1 AND id = $2', [scope, id]);
      return result.rows[0];
    });
  }

  async function writeObservation(owner, input) {
    const revision = expectedRevision(input.expected_revision);
    const payload = {
      id: input.id == null ? null : uuid(input.id, 'id'),
      entity_id: uuid(input.entity_id, 'entity_id'),
      predicate: text(input.predicate, 'predicate', 120),
      kind: input.kind,
      target_id: input.target_id == null ? null : uuid(input.target_id, 'target_id'),
      value: jsonValue(input.value),
      status: input.status === undefined ? 'asserted' : input.status,
      reason: input.reason == null ? null : text(input.reason, 'reason', 1000),
      ...provenance(input.source),
      observed_at: timestamp(input.observed_at, 'observed_at'),
      valid_from: timestamp(input.valid_from, 'valid_from'),
      valid_until: input.valid_until == null ? null : timestamp(input.valid_until, 'valid_until'),
      expected_revision: revision,
    };
    if (!['fact', 'relationship'].includes(payload.kind)
        || (payload.kind === 'relationship') !== (payload.target_id !== null)) {
      throw new KeeperError('kind must be fact without target_id or relationship with target_id');
    }
    if (!['asserted', 'retracted'].includes(payload.status)) throw new KeeperError('Invalid observation status');
    if (revision > 0 && (!payload.id || !payload.reason)) throw new KeeperError('Corrections require id and reason');
    if (revision === 0 && payload.status !== 'asserted') throw new KeeperError('New observations must be asserted');
    if (payload.valid_until && payload.valid_until <= payload.valid_from) throw new KeeperError('valid_until must follow valid_from');
    return write(owner, input, 'observation', payload, async (client, scope) => {
      await assertEntity(client, scope, payload.entity_id);
      if (payload.target_id) {
        await assertEntity(client, scope, payload.target_id);
        const typed = await client.query(
          `SELECT t.key FROM keeper.relationship_types t
           JOIN keeper.entities a ON a.owner=$1 AND a.id=$2 AND a.kind=ANY(t.domain_concepts)
           JOIN keeper.entities b ON b.owner=$1 AND b.id=$3 AND b.kind=ANY(t.range_concepts)
           WHERE t.key=$4`, [scope, payload.entity_id, payload.target_id, payload.predicate]);
        if (!typed.rows.length) throw new KeeperError('Unknown relationship type or incompatible concept endpoints');
      }
      const id = payload.id || randomUUID();
      const previous = await client.query('SELECT * FROM keeper.observations WHERE owner = $1 AND id = $2', [scope, id]);
      if ((previous.rows[0]?.revision || 0) !== revision) throw new KeeperError('Observation revision conflict', 409);
      if (revision > 0) {
        const prior = previous.rows[0];
        if (['entity_id', 'predicate', 'kind', 'target_id'].some(key => prior[key] !== payload[key])) {
          throw new KeeperError('Correction cannot change observation identity; retract and create a new observation', 409);
        }
        await client.query('UPDATE keeper.observations SET revision = revision + 1 WHERE owner = $1 AND id = $2', [scope, id]);
      } else {
        await client.query(
          'INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,target_id,revision) VALUES ($1,$2,$3,$4,$5,$6,1)',
          [scope, id, payload.entity_id, payload.predicate, payload.kind, payload.target_id]);
      }
      const result = await client.query(
        `INSERT INTO keeper.revisions
          (owner,observation_id,revision,value,status,reason,source_system,source_key,observed_at,valid_from,valid_until)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [scope, id, revision + 1, JSON.stringify(payload.value), payload.status, payload.reason,
          payload.source_system, payload.source_key, payload.observed_at, payload.valid_from, payload.valid_until]);
      return { ...result.rows[0], id, entity_id: payload.entity_id, predicate: payload.predicate,
        kind: payload.kind, target_id: payload.target_id };
    }).then(observationProjection);
  }

  async function writeState(owner, input) {
    const payload = {
      entity_id: uuid(input.entity_id, 'entity_id'),
      key: text(input.key, 'key', 120),
      value: jsonValue(input.value),
      ...provenance(input.source),
      observed_at: timestamp(input.observed_at, 'observed_at'),
      expires_at: timestamp(input.expires_at, 'expires_at'),
      expected_revision: expectedRevision(input.expected_revision),
    };
    if (payload.expires_at <= payload.observed_at) throw new KeeperError('expires_at must follow observed_at');
    return write(owner, input, 'state', payload, async (client, scope) => {
      await assertEntity(client, scope, payload.entity_id);
      const existing = await client.query(
        'SELECT revision, observed_at FROM keeper.live_state WHERE owner = $1 AND entity_id = $2 AND key = $3',
        [scope, payload.entity_id, payload.key]);
      const previous = existing.rows[0];
      if ((previous?.revision || 0) !== payload.expected_revision) throw new KeeperError('State revision conflict', 409);
      if (previous && new Date(previous.observed_at).getTime() >= Date.parse(payload.observed_at)) {
        throw new KeeperError('State observation must be newer than stored state', 409);
      }
      const result = await client.query(
        `INSERT INTO keeper.live_state
          (owner,entity_id,key,value,source_system,source_key,observed_at,expires_at,revision)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9)
         ON CONFLICT (owner,entity_id,key) DO UPDATE SET value=EXCLUDED.value,
           source_system=EXCLUDED.source_system,source_key=EXCLUDED.source_key,
           observed_at=EXCLUDED.observed_at,expires_at=EXCLUDED.expires_at,
           revision=EXCLUDED.revision,recorded_at=clock_timestamp() RETURNING *`,
        [scope, payload.entity_id, payload.key, JSON.stringify(payload.value), payload.source_system,
          payload.source_key, payload.observed_at, payload.expires_at, payload.expected_revision + 1]);
      return result.rows[0];
    }).then(stateProjection);
  }

  function options(input = {}) {
    const limit = input.limit == null ? 50 : Number(input.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new KeeperError('limit must be an integer between 1 and 100');
    }
    return {
      entity: input.entity_id == null ? null : uuid(input.entity_id, 'entity_id'),
      limit,
      query: input.query == null ? '' : text(input.query, 'query', 500),
    };
  }

  async function listEntities(owner, input) {
    const { query, limit } = options(input);
    const visible = await graphVisibility(pool, text(owner, 'owner'));
    const result = await pool.query(
      `SELECT e.*, (SELECT jsonb_agg(jsonb_build_object('namespace',i.namespace,'key',i.source_key,
            'observed_at',i.observed_at,'recorded_at',i.recorded_at))
          FROM keeper.identities i WHERE i.owner=e.owner AND i.entity_id=e.id) AS identities
       FROM keeper.entities e WHERE e.owner=$1 AND ($2='' OR position(lower($2) in lower(e.name))>0)
         AND ${canonicalVisibility('e.id', '$4')}
       ORDER BY e.created_at DESC,e.id LIMIT $3`, [text(owner, 'owner'), query, limit, visible]);
    return result.rows;
  }

  async function listObservations(owner, input) {
    const { entity, query, limit } = options(input);
    const visible = await graphVisibility(pool, text(owner, 'owner'));
    const result = await pool.query(
      `SELECT o.*,r.value,r.status,r.reason,r.source_system,r.source_key,
              r.observed_at,r.valid_from,r.valid_until,r.recorded_at
       FROM keeper.observations o JOIN keeper.revisions r
         ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
       WHERE o.owner=$1 AND ($2::uuid IS NULL OR o.entity_id=$2 OR o.target_id=$2)
         AND ($3='' OR position(lower($3) in lower(o.predicate || ' ' || r.value::text))>0)
         AND ${canonicalVisibility('o.entity_id', '$5')} AND ${canonicalVisibility('o.target_id', '$5')}
         AND ${canonicalObservationVisibility('$5')}
       ORDER BY r.recorded_at DESC,o.id LIMIT $4`, [text(owner, 'owner'), entity, query, limit, visible]);
    return result.rows.map(row => observationProjection(row));
  }

  async function history(owner, id) {
    const visible = await graphVisibility(pool, text(owner, 'owner'));
    const result = await pool.query(
      `SELECT r.*,o.entity_id,o.predicate,o.kind,o.target_id,(r.revision=o.revision) AS latest_revision
       FROM keeper.revisions r JOIN keeper.observations o ON o.owner=r.owner AND o.id=r.observation_id
       WHERE r.owner=$1 AND r.observation_id=$2
         AND ${canonicalVisibility('o.entity_id', '$3')} AND ${canonicalVisibility('o.target_id', '$3')}
         AND ${canonicalObservationVisibility('$3', true)}
       ORDER BY r.revision`,
      [text(owner, 'owner'), uuid(id, 'id'), visible]);
    return result.rows.map(row => ({ ...observationProjection(row), superseded: !row.latest_revision }));
  }

  async function listState(owner, input) {
    const { entity, limit } = options(input);
    const visible = await graphVisibility(pool, text(owner, 'owner'));
    const result = await pool.query(
      `SELECT s.* FROM keeper.live_state s WHERE s.owner=$1 AND ($2::uuid IS NULL OR s.entity_id=$2)
         AND ${canonicalVisibility('s.entity_id', '$4')}
       ORDER BY s.recorded_at DESC,s.entity_id,s.key LIMIT $3`, [text(owner, 'owner'), entity, limit, visible]);
    return result.rows.map(row => stateProjection(row));
  }

  async function status() {
    const present = await pool.query(
      `SELECT bool_and(to_regclass('keeper.' || name) IS NOT NULL) AS present
       FROM unnest($1::text[]) AS name`,
      [['owners', 'entities', 'identities', 'observations', 'revisions', 'live_state', 'operations',
        'schema_version', 'concepts', 'relationship_types']]);
    if (!present.rows[0]?.present) return { ready: false, schema_version: null };
    const version = await pool.query('SELECT version FROM keeper.schema_version ORDER BY version DESC LIMIT 1');
    return { ready: version.rows[0]?.version === 2, schema_version: version.rows[0]?.version || null };
  }

  async function ontology() {
    const concepts = await pool.query('SELECT * FROM keeper.concepts ORDER BY key');
    const relationships = await pool.query('SELECT * FROM keeper.relationship_types ORDER BY key');
    return { concepts: concepts.rows, relationship_types: relationships.rows, inference: false };
  }

  async function inventory(owner, input) {
    const payload = normalizeInventory(input);
    return write(owner, input, 'inventory', payload, (client, scope) => reconcileInventory(client, scope, payload));
  }

  async function knowledgeProjection(owner, input) {
    const payload = normalizeKnowledgeProjection(input);
    return write(owner, input, 'knowledge_projection', payload,
      (client, scope) => reconcileKnowledgeProjection(client, scope, payload));
  }

  return { resolveEntity, listEntities, writeObservation, listObservations, history, writeState, listState, status, ontology, inventory, knowledgeProjection };
}

module.exports = { createKeeperRepository };
