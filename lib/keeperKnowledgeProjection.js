'use strict';

const { KeeperError, text, timestamp, jsonValue, fingerprint, uuid } = require('./keeperKnowledge');
const { inventoryId } = require('./keeperInventory');

// Stock CLI JSON arguments must also fit Linux's per-argument execution limit.
const MAX_BYTES = 64 * 1024;
const SOURCE = 'openclaw-knowledge';
const HASH = /^[a-f0-9]{64}$/;

function projected(record) {
  return record.eligible && record.valid && record.lifecycle === 'active'
    && !(record.kind === 'relationship' && record.metadata.assertion_origin === 'agent_inference');
}

function projectionValidityWindow(record, records, captured) {
  const dependencies = record.kind === 'page' ? [record] : [record,
    records.find(page => page.id === record.metadata.from), records.find(page => page.id === record.metadata.to)];
  const starts = dependencies.map(item => item.metadata.valid_from).filter(Boolean);
  const ends = dependencies.flatMap(item => [item.metadata.valid_until, item.metadata.expires_at]).filter(Boolean);
  return {
    valid_from: starts.length ? new Date(Math.max(...starts.map(Date.parse))).toISOString() : captured,
    valid_until: ends.length ? new Date(Math.min(...ends.map(Date.parse))).toISOString() : null,
  };
}

function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !keys.includes(key))) {
    throw new KeeperError('Unknown or malformed Knowledge projection input');
  }
  return value;
}

function hash(value) {
  if (typeof value !== 'string' || !HASH.test(value)) throw new KeeperError('Knowledge hash must be SHA-256');
  return value;
}

function definitionIndex(definitions) {
  const index = new Map();
  for (const definition of definitions) {
    for (const name of [definition.name, ...definition.aliases]) {
      if (index.has(name) && index.get(name) !== definition) {
        throw new KeeperError('Knowledge vocabulary name or alias is ambiguous');
      }
      index.set(name, definition);
    }
  }
  return index;
}

function normalizeKnowledgeProjection(input) {
  object(input, ['idempotency_key', 'vault_id', 'scope', 'captured_at', 'snapshot', 'ontology', 'records']);
  if (Buffer.byteLength(JSON.stringify(input), 'utf8') > MAX_BYTES) throw new KeeperError('Knowledge snapshot exceeds 64KB', 413);
  if (input.scope !== 'private') throw new KeeperError('Only explicitly published private Knowledge metadata is supported', 403);
  const captured = timestamp(input.captured_at, 'captured_at');
  const ontology = object(input.ontology, ['name', 'version', 'fingerprint', 'definitions']);
  text(ontology.name, 'ontology.name', 64);
  text(ontology.version, 'ontology.version', 40);
  hash(ontology.fingerprint);
  if (!Array.isArray(ontology.definitions) || !ontology.definitions.length || ontology.definitions.length > 100) {
    throw new KeeperError('Knowledge vocabulary requires 1-100 complete definitions');
  }
  const definitions = ontology.definitions.map(definition => {
    object(definition, ['name', 'kind', 'primitive', 'label', 'description', 'aliases', 'directory',
      'fields', 'fromTypes', 'toTypes', 'pathPrefixes', 'behaviors', 'source', 'ontology', 'version']);
    text(definition.name, 'definition.name', 64);
    if (!['page', 'relationship'].includes(definition.kind)) throw new KeeperError('Unsupported Knowledge definition kind');
    for (const key of ['fromTypes', 'toTypes']) {
      if (!Array.isArray(definition[key]) || definition[key].some(type => typeof type !== 'string')) {
        throw new KeeperError('Incomplete Knowledge endpoint constraints');
      }
      if (!Array.isArray(definition.aliases) || definition.aliases.some(alias => typeof alias !== 'string' || !alias.trim())) {
        throw new KeeperError('Incomplete Knowledge vocabulary aliases');
      }
    }
    return jsonValue(definition);
  });
  const byType = definitionIndex(definitions);
  if (!Array.isArray(input.records) || input.records.length > 200) throw new KeeperError('Knowledge requires a complete bounded record list');
  const ids = new Set();
  const records = input.records.map(record => {
    object(record, ['id', 'title', 'kind', 'type', 'path', 'revision', 'hash', 'lifecycle', 'valid', 'eligible', 'metadata']);
    text(record.id, 'record.id', 96);
    text(record.title, 'record.title', 300);
    text(record.path, 'record.path', 500);
    hash(record.hash);
    if (!Number.isInteger(record.revision) || record.revision < 1
        || typeof record.valid !== 'boolean' || typeof record.eligible !== 'boolean'
        || record.eligible && (!record.valid || record.lifecycle !== 'active')
        || !['active', 'superseded', 'withdrawn', 'merged'].includes(record.lifecycle)) {
      throw new KeeperError('Incomplete Knowledge lifecycle or revision');
    }
    if (!['page', 'relationship'].includes(record.kind) || record.eligible && byType.get(record.type)?.kind !== record.kind) {
      throw new KeeperError('Knowledge record has an unknown ontology type; claims and transcripts are not projected');
    }
    if (ids.has(record.id)) throw new KeeperError('Duplicate Knowledge record identity');
    ids.add(record.id);
    const metadata = object(record.metadata, ['aliases', 'fields', 'from', 'to', 'label', 'evidence',
      'attribution', 'assertion_origin', 'supersedes', 'superseded_by', 'merged_into', 'lifecycle_change',
      'authored_from', 'authored_to', 'recorded_at', 'updated_at', 'valid_from', 'valid_until', 'expires_at']);
    for (const key of ['recorded_at', 'updated_at', 'valid_from', 'valid_until', 'expires_at']) {
      if (metadata[key] !== undefined) timestamp(metadata[key], key);
    }
    if (metadata.evidence !== undefined) {
      if (!Array.isArray(metadata.evidence) || metadata.evidence.length > 100) throw new KeeperError('Invalid Knowledge evidence locators');
      for (const evidence of metadata.evidence) {
        object(evidence, ['source', 'path', 'sha256', 'start_line', 'end_line', 'filename', 'mediaType', 'size', 'attribution']);
        text(evidence.path, 'evidence.path', 500);
        hash(evidence.sha256);
      }
    }
    return jsonValue({ ...record, metadata });
  }).sort((a, b) => a.id.localeCompare(b.id));
  const pages = new Map(records.filter(record => record.kind === 'page').map(record => [record.id, record]));
  for (const record of records.filter(record => record.kind === 'relationship' && projected(record))) {
    const definition = byType.get(record.type);
    for (const [endpoint, constraint] of [['from', 'fromTypes'], ['to', 'toTypes']]) {
      const page = pages.get(record.metadata[endpoint]);
      if (!page || !projected(page) || definition[constraint].length
          && !definition[constraint].some(type => byType.get(type) === byType.get(page.type))) {
        throw new KeeperError('Knowledge relationship endpoint is absent, inactive or incompatible');
      }
    }
  }
  for (const record of records.filter(projected)) {
    const window = projectionValidityWindow(record, records, captured);
    if (Date.parse(window.valid_from) > Date.parse(captured)
        || window.valid_until && Date.parse(window.valid_until) <= Date.parse(captured)) {
      throw new KeeperError('Eligible Knowledge record is outside its source validity window');
    }
  }
  return { vault_id: uuid(input.vault_id, 'vault_id'), scope: 'private',
    captured_at: captured, snapshot: hash(input.snapshot),
    ontology: { name: ontology.name, version: ontology.version, fingerprint: ontology.fingerprint, definitions }, records };
}

async function reconcileKnowledgeProjection(client, owner, payload, now = Date.now()) {
  const { vault_id: vault, captured_at: captured, records, ontology } = payload;
  if (Date.parse(captured) < now - 3600000 || Date.parse(captured) > now + 60000) {
    throw new KeeperError('A new Knowledge projection requires a snapshot captured within the last hour');
  }
  const prefix = `${vault}:`;
  const latest = (await client.query(
    `SELECT max((result->>'captured_at')::timestamptz) AS captured_at FROM keeper.operations
     WHERE owner=$1 AND result->>'source_system'=$2 AND result->>'vault_id'=$3`,
    [owner, SOURCE, vault])).rows[0].captured_at;
  if (latest && Date.parse(latest) > Date.parse(captured)) {
    throw new KeeperError('Knowledge snapshot cannot overwrite a newer accepted source snapshot', 409);
  }
  const previous = (await client.query(
    `SELECT o.*,r.value,r.status,r.observed_at,r.source_key FROM keeper.observations o
     JOIN keeper.revisions r ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
     WHERE o.owner=$1 AND r.source_system=$2 AND left(r.source_key,length($3))=$3`,
    [owner, SOURCE, prefix])).rows;
  if (previous.some(row => Date.parse(row.observed_at) > Date.parse(captured))) {
    throw new KeeperError('Knowledge snapshot cannot overwrite newer projected evidence', 409);
  }
  const concepts = new Map();
  const byType = definitionIndex(ontology.definitions);
  for (const definition of ontology.definitions.filter(item => item.kind === 'page')) {
    const key = 'oc_' + fingerprint({ vault, definition }).slice(0, 40);
    const description = JSON.stringify(definition);
    await client.query('INSERT INTO keeper.concepts(key,description) VALUES($1,$2) ON CONFLICT DO NOTHING', [key, description]);
    concepts.set(definition.name, key);
  }
  const predicates = new Map();
  const pageDefinitions = ontology.definitions.filter(item => item.kind === 'page');
  for (const definition of ontology.definitions.filter(item => item.kind === 'relationship')) {
    const types = side => pageDefinitions.filter(page => !definition[side].length
      || definition[side].some(type => type === page.name || page.aliases?.includes(type)))
      .map(page => concepts.get(page.name)).sort();
    const domain = types('fromTypes'), range = types('toTypes');
    if (!domain.length || !range.length) throw new KeeperError('Knowledge vocabulary has an unresolved endpoint type');
    const key = 'oc_' + fingerprint({ vault, definition, domain, range }).slice(0, 40);
    await client.query(
      `INSERT INTO keeper.relationship_types(key,description,domain_concepts,range_concepts)
       VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [key, JSON.stringify(definition), domain, range]);
    predicates.set(definition.name, key);
  }
  const entities = new Map();
  const namespace = `knowledge:${vault}`;
  for (const page of records.filter(record => record.kind === 'page' && projected(record))) {
    const kind = concepts.get(byType.get(page.type).name);
    // A changed type meaning is a new representation, not an in-place identity rewrite.
    const key = `${page.id}:${kind}`;
    const id = inventoryId([owner, namespace, key]);
    const identity = (await client.query(
      'SELECT entity_id FROM keeper.identities WHERE owner=$1 AND namespace=$2 AND source_key=$3',
      [owner, namespace, key])).rows[0];
    if (identity && identity.entity_id !== id) throw new KeeperError('Knowledge source identity already maps to another entity', 409);
    const existing = (await client.query(
      'SELECT * FROM keeper.entities WHERE owner=$1 AND id=$2', [owner, id])).rows[0];
    if (existing && existing.kind !== kind) throw new KeeperError('Knowledge entity identity conflict', 409);
    await client.query(
      `INSERT INTO keeper.entities(owner,id,kind,name) VALUES($1,$2,$3,$4)
       ON CONFLICT(owner,id) DO UPDATE SET name=EXCLUDED.name`, [owner, id, kind, page.title]);
    await client.query(
      `INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at) VALUES($1,$2,$3,$4,$5)
       ON CONFLICT(owner,namespace,source_key) DO UPDATE SET observed_at=EXCLUDED.observed_at`,
      [owner, namespace, key, id, captured]);
    entities.set(page.id, id);
  }
  const wanted = new Map();
  for (const record of records) {
    if (!projected(record)) continue;
    const subject = entities.get(record.kind === 'page' ? record.id : record.metadata.from);
    const target = record.kind === 'page' ? null : entities.get(record.metadata.to);
    const predicate = record.kind === 'page' ? 'knowledge_page' : predicates.get(byType.get(record.type).name);
    const id = inventoryId([owner, namespace, record.id, subject, predicate, target]);
    const { valid_from: validFrom, valid_until: validUntil } = projectionValidityWindow(record, records, captured);
    if (validUntil && Date.parse(validUntil) <= Date.parse(validFrom)) throw new KeeperError('Knowledge validity window is inconsistent');
    wanted.set(id, { id, entity_id: subject, target_id: target, predicate,
      kind: record.kind === 'page' ? 'fact' : 'relationship',
      source_key: prefix + record.id, valid_from: validFrom, valid_until: validUntil,
      value: { ...record, vault_id: vault, scope: 'private',
        ontology: { name: ontology.name, version: ontology.version, fingerprint: ontology.fingerprint } } });
  }
  let changed = 0, retracted = 0;
  const current = new Map(previous.map(row => [row.id, row]));
  async function append(row, status, reason) {
    const prior = current.get(row.id);
    if (prior && prior.status === status && fingerprint(prior.value) === fingerprint(row.value)) return;
    const revision = (prior?.revision || 0) + 1;
    if (!prior) await client.query(
      `INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,target_id,revision)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [owner, row.id, row.entity_id, row.predicate, row.kind, row.target_id, revision]);
    else await client.query('UPDATE keeper.observations SET revision=$3 WHERE owner=$1 AND id=$2', [owner, row.id, revision]);
    await client.query(
      `INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,reason,source_system,source_key,observed_at,valid_from,valid_until)
       VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,$11)`,
      [owner, row.id, revision, JSON.stringify(row.value), status, reason, SOURCE, row.source_key, captured,
        status === 'retracted' ? captured : row.valid_from, status === 'retracted' ? null : row.valid_until]);
    changed++;
    if (status === 'retracted') retracted++;
  }
  for (const row of previous) {
    if (!wanted.has(row.id) && row.status === 'asserted') {
      const sourceRecord = records.find(record => prefix + record.id === row.source_key);
      await append({ ...row, value: { ...row.value,
        withdrawal: { snapshot: payload.snapshot, lifecycle: sourceRecord?.lifecycle || 'absent',
          eligible: sourceRecord?.eligible ?? false,
          source_revision: sourceRecord?.revision ?? null, source_hash: sourceRecord?.hash ?? null,
          merged_into: sourceRecord?.metadata.merged_into ?? null } } },
      'retracted', 'Complete source snapshot withdrew, invalidated, merged or replaced this representation');
    }
  }
  for (const row of wanted.values()) await append(row, 'asserted', 'Explicit stock Knowledge metadata projection; no inference');
  return { source_system: SOURCE, vault_id: vault, captured_at: captured, snapshot: payload.snapshot,
    ontology_fingerprint: ontology.fingerprint, projected_records: wanted.size,
    changed_observations: changed, retracted_observations: retracted,
    entity_ids: [...entities.values()], observation_ids: [...wanted.keys()],
    graph_entity_id: entities.values().next().value || previous[0]?.entity_id || null,
    relationships: [...wanted.values()].filter(row => row.kind === 'relationship')
      .map(row => ({ entity_id: row.entity_id, target_id: row.target_id, predicate: row.predicate,
        observation_id: row.id, source_record_id: row.value.id, valid_from: row.valid_from, valid_until: row.valid_until })),
    raw_conversations_copied: false, inferred_relationships: 0 };
}

module.exports = { MAX_BYTES, projected, projectionValidityWindow, normalizeKnowledgeProjection, reconcileKnowledgeProjection };
