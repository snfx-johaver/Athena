'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { fingerprint, timestamp, uuid } = require('../lib/keeperKnowledge');
const { MAX_BYTES, projected, projectionValidityWindow, normalizeKnowledgeProjection } = require('../lib/keeperKnowledgeProjection');
const { acquireLock, findGatewayPasswordFile, unwrapNativeInvokeResponse } = require('./keeper-native-unifi-refresh');

const METADATA = ['aliases', 'fields', 'from', 'to', 'label', 'evidence', 'attribution',
  'assertion_origin', 'supersedes', 'superseded_by', 'merged_into', 'lifecycle_change',
  'recorded_at', 'updated_at', 'valid_from', 'valid_until', 'expires_at'];

async function captureKnowledgeSnapshot(query, now = Date.now) {
  const before = await query('status', {});
  if (before.store !== 'ready' || before.scope !== 'private' || !before.ontologyAvailable
      || !before.snapshot) throw new Error('Stock Knowledge private store is not ready');
  if (typeof before.instanceId !== 'string' || !before.instanceId
      || typeof before.backendRevision !== 'string' || !before.backendRevision) {
    throw new Error('Stock Knowledge native runtime identity is incomplete');
  }
  async function pages(operation, input, field, max) {
    const rows = [];
    const seen = new Set();
    let offset = 0, total;
    do {
      if (seen.has(offset)) throw new Error('Stock Knowledge pagination did not advance');
      seen.add(offset);
      if (seen.size > max + 1) throw new Error('Stock Knowledge pagination exceeded its bounded catalog');
      const result = await query(operation, { ...input, offset, limit: 100 });
      if (operation === 'ontology' && result.fingerprint !== before.ontologyFingerprint) {
        throw new Error('Knowledge vocabulary changed during capture');
      }
      if (!Array.isArray(result[field]) || result.truncated
          || !Number.isInteger(result.total) || result.total < 0 || result.total > max
          || total !== undefined && result.total !== total
          || result.offset !== offset || !(result.nextOffset === null
            || Number.isInteger(result.nextOffset) && result.nextOffset > offset
              && result.nextOffset === offset + result[field].length)) {
        throw new Error('Incomplete or oversized stock Knowledge catalog');
      }
      total = result.total;
      if (operation === 'records_detail'
          && (typeof result.freshness?.queriedAt !== 'string' || typeof result.freshness?.scannedAt !== 'string'
            || !Number.isFinite(Date.parse(result.freshness.queriedAt))
            || !Number.isFinite(Date.parse(result.freshness?.scannedAt))
            || Date.parse(result.freshness.scannedAt) > Date.parse(result.freshness.queriedAt))) {
        throw new Error('Stock Knowledge inventory freshness is incomplete');
      }
      if (operation === 'records_detail' && result.records.some(record => record?.kind !== input.kind)) {
        throw new Error('Stock Knowledge inventory kind does not match its requested scope');
      }
      rows.push(...result[field]);
      if (rows.length > max) throw new Error('Stock Knowledge catalog exceeds projection bounds');
      offset = result.nextOffset;
      if (offset === null && rows.length !== result.total) throw new Error('Stock Knowledge catalog count mismatch');
    } while (offset !== null);
    return rows;
  }
  const definitions = (await pages('ontology', { view: 'definitions' }, 'definitions', 100))
    .map(({ recordCount: _count, records: _records, recordsTruncated: _truncated, ...definition }) => definition);
  const summaries = [
    ...await pages('records_detail', { kind: 'page', lifecycle: 'all' }, 'records', 200),
    ...await pages('records_detail', { kind: 'relationship', lifecycle: 'all' }, 'records', 200),
  ];
  if (summaries.length > 200) throw new Error('Knowledge record projection bound exceeded');
  const eligibleRecords = [
    ...await pages('records_detail', { kind: 'page', lifecycle: 'active' }, 'records', 200),
    ...await pages('records_detail', { kind: 'relationship', lifecycle: 'active' }, 'records', 200),
  ];
  const eligible = new Set(eligibleRecords.map(record => record.id));
  const inventory = new Map(summaries.map(record => [record.id, record]));
  const summaryKeys = ['revision', 'hash', 'kind', 'type', 'path', 'lifecycle', 'valid'];
  if (inventory.size !== summaries.length || eligible.size !== eligibleRecords.length
      || eligibleRecords.some(record => !inventory.has(record.id) || record.lifecycle !== 'active' || !record.valid
        || summaryKeys.some(key => record[key] !== inventory.get(record.id)[key]))) {
    throw new Error('Knowledge eligible records disagree with historical inventory');
  }
  const records = [];
  for (const summary of summaries) {
    const result = await query('record_detail', { id: summary.id, view: 'summary', metadataView: 'full' });
    const record = result.record;
    if (!record || record.id !== summary.id || record.revision !== summary.revision
        || record.hash !== summary.hash
        || ['kind', 'type', 'path', 'lifecycle', 'valid'].some(key => record[key] !== summary[key])
        || result.view !== 'summary' || result.content?.offset !== 0 || result.content.totalChars !== 0
        || result.content.nextOffset !== null || result.omitted?.length
        || !record.metadata || typeof record.metadata !== 'object' || Array.isArray(record.metadata)) {
      throw new Error('Knowledge record read is incomplete or changed');
    }
    const metadata = Object.fromEntries(METADATA.filter(key => Object.hasOwn(record.metadata, key))
      .map(key => [key, record.metadata[key]]));
    for (const endpoint of ['from', 'to']) {
      const redirect = result.redirects?.find(item => item.from === metadata[endpoint]);
      if (redirect) {
        metadata[`authored_${endpoint}`] = metadata[endpoint];
        metadata[endpoint] = redirect.to;
      }
    }
    if (metadata.evidence) metadata.evidence = metadata.evidence.map(({ quote: _quote, ...locator }) => locator);
    records.push(Object.fromEntries(['id', 'title', 'kind', 'type', 'path', 'revision', 'hash', 'lifecycle', 'valid']
      .map(key => [key, record[key]]).concat([['metadata', metadata], ['eligible', eligible.has(record.id)]])));
  }
  const after = await query('status', {});
  for (const key of ['vault', 'snapshot', 'scope', 'store', 'ontologyFingerprint', 'instanceId', 'backendRevision']) {
    if (before[key] !== after[key]) throw new Error('Stock Knowledge changed or restarted during capture');
  }
  const payload = { vault_id: before.vault, scope: 'private', captured_at: new Date(now()).toISOString(),
    snapshot: before.snapshot, ontology: { name: '', version: '', fingerprint: before.ontologyFingerprint, definitions }, records };
  const catalog = await query('ontology', { view: 'catalog' });
  if (catalog.fingerprint !== before.ontologyFingerprint) throw new Error('Knowledge ontology changed at capture completion');
  payload.ontology.name = catalog.name;
  payload.ontology.version = catalog.version;
  payload.idempotency_key = 'knowledge:' + fingerprint(payload);
  normalizeKnowledgeProjection(payload);
  return payload;
}

function errorDetail(error) {
  const text = (typeof error === 'string' ? [error] : [error?.code, error?.message])
    .filter(value => typeof value === 'string').join(': ').replace(/[^\x20-\x7e]/g, ' ').slice(0, 200);
  return text ? ` (${text})` : '';
}

function createKnowledgeInvoker({ agent, sourceAgent = agent, startPid = process.ppid,
  cli = '/app/openclaw.mjs', stateRoot = process.env.OPENCLAW_STATE_DIR || '/home/node/.openclaw' } = {}) {
  for (const id of [agent, sourceAgent]) {
    if (!id || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
      throw new Error('KEEPER_KNOWLEDGE_AGENT (and optional KEEPER_KNOWLEDGE_SOURCE_AGENT) must name a configured agent');
    }
  }
  const config = JSON.parse(fs.readFileSync(process.env.OPENCLAW_CONFIG_PATH || path.join(stateRoot, 'openclaw.json'), 'utf8'));
  if (config.gateway?.mode === 'remote' || config.gateway?.auth?.mode !== 'password') {
    throw new Error('Knowledge sync requires the existing local password-authenticated Gateway');
  }
  const password = fs.readFileSync(findGatewayPasswordFile({ startPid }), 'utf8').trim();
  if (!password) throw new Error('Gateway password file is empty');
  function call(method, params) {
    const result = spawnSync(process.execPath, [cli, 'gateway', 'call', method, '--json', '--timeout', '60000',
      '--url', 'ws://127.0.0.1:18789', '--password', password, '--params', JSON.stringify(params)],
    { encoding: 'utf8', timeout: 75000, maxBuffer: 1024 * 1024 });
    if (result.error || result.status !== 0) {
      throw new Error(`Stock Gateway ${method} failed; no result confirmed (exit ${result.status})`);
    }
    return JSON.parse(result.stdout);
  }
  return {
    query(operation, input) {
      if (!['status', 'ontology', 'records_detail', 'record_detail'].includes(operation)) throw new Error('Knowledge query is not allowlisted');
      const response = call('plugins.sessionAction', {
        pluginId: 'knowledge', actionId: 'agent_query', payload: { agent: sourceAgent, operation, input },
      });
      if (response.ok !== true) throw new Error(`Stock Knowledge ${operation} did not confirm success${errorDetail(response.error)}`);
      if (!response.result || typeof response.result !== 'object' || Array.isArray(response.result)) {
        throw new Error(`Stock Knowledge ${operation} returned an invalid result`);
      }
      return response.result;
    },
    invoke(name, args) {
      if (!['keeper_knowledge_project', 'keeper_graph_traverse', 'keeper_capabilities'].includes(name)) {
        throw new Error('Knowledge sync attempted an unapproved native tool');
      }
      const response = call('tools.invoke', {
        name, args, agentId: agent, conversationReadOrigin: 'direct-operator',
      });
      if (response?.ok === false && response.toolName === name) {
        throw new Error(`Native ${name} was rejected${errorDetail(response.error)}`);
      }
      return unwrapNativeInvokeResponse(name, response);
    },
  };
}

async function runKnowledgeSync({ query, invoke, stateDirectory, now = Date.now }) {
  fs.mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const directory = fs.lstatSync(stateDirectory);
  if (!directory.isDirectory() || directory.isSymbolicLink()
      || process.platform !== 'win32' && (directory.mode & 0o077 || directory.uid !== process.getuid())) {
    throw new Error('Knowledge sync requires its own private state directory');
  }
  const release = acquireLock(stateDirectory, now());
  const pendingFile = path.join(stateDirectory, 'knowledge.pending.json');
  try {
    let pending;
    if (fs.existsSync(pendingFile)) {
      const stat = fs.lstatSync(pendingFile);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES
          || process.platform !== 'win32' && (stat.mode & 0o077 || stat.uid !== process.getuid())) {
        throw new Error('Knowledge pending snapshot is not a bounded private file');
      }
      pending = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
      normalizeKnowledgeProjection(pending);
    } else {
      pending = await captureKnowledgeSnapshot(query, now);
      const fd = fs.openSync(pendingFile, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify(pending));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    }
    const { idempotency_key: key, ...content } = pending;
    if (key !== 'knowledge:' + fingerprint(content)) throw new Error('Knowledge pending snapshot fingerprint changed');
    const result = await invoke('keeper_knowledge_project', pending);
    const expected = pending.records.filter(projected).length;
    const relationships = new Map(pending.records.filter(record => record.kind === 'relationship' && projected(record))
      .map(record => [record.id, record]));
    if (result.source_system !== 'openclaw-knowledge'
        || result.vault_id !== pending.vault_id || result.snapshot !== pending.snapshot
        || result.captured_at !== pending.captured_at
        || result.ontology_fingerprint !== pending.ontology.fingerprint
        || !Array.isArray(result.relationships) || !Array.isArray(result.entity_ids)
        || result.relationships.length !== relationships.size
        || result.entity_ids.length !== expected - relationships.size
        || result.projected_records !== expected || result.inferred_relationships !== 0
        || !Number.isInteger(result.changed_observations) || !Number.isInteger(result.retracted_observations)
        || result.retracted_observations < 0 || result.changed_observations < result.retracted_observations
        || result.raw_conversations_copied !== false
        || !Array.isArray(result.observation_ids) || result.observation_ids.length !== expected
        || (result.projected_records || result.retracted_observations) && result.graph_engine !== 'apache_age') {
      throw new Error('Knowledge projection receipt or AGE rebuild did not match the retained snapshot');
    }
    for (const ids of [result.entity_ids, result.observation_ids]) {
      if (new Set(ids).size !== ids.length) throw new Error('Knowledge projection receipt contains duplicate identities');
      for (const id of ids) uuid(id, 'projection receipt identity');
    }
    for (const relationship of result.relationships) {
      const source = relationships.get(relationship.source_record_id);
      if (!source || !result.entity_ids.includes(relationship.entity_id)
          || !result.entity_ids.includes(relationship.target_id)
          || !result.observation_ids.includes(relationship.observation_id)) {
        throw new Error('Knowledge relationship receipt does not match the complete source identities');
      }
      relationships.delete(source.id);
      const window = projectionValidityWindow(source, pending.records, pending.captured_at);
      if (window.valid_from !== relationship.valid_from || window.valid_until !== relationship.valid_until) {
        throw new Error('Knowledge relationship receipt changed its source validity window');
      }
      const readback = await invoke('keeper_graph_traverse', {
        entity_id: relationship.entity_id, observation_id: relationship.observation_id,
        predicate: relationship.predicate, depth: 1, limit: 1,
      });
      if (readback.graph?.engine !== 'apache_age' || !Array.isArray(readback.graph.paths)) {
        throw new Error('Knowledge relationship readback did not confirm the AGE engine');
      }
      const asOf = Date.parse(timestamp(readback.graph.snapshot?.as_of, 'AGE snapshot time'));
      const active = Date.parse(window.valid_from) <= asOf
        && (!window.valid_until || Date.parse(window.valid_until) > asOf);
      const present = readback.graph.paths.some(path =>
        path.entities?.[1]?.id === relationship.target_id
        && path.relationships?.[0]?.id === relationship.observation_id);
      if (active !== present) {
        throw new Error('Projected explicit relationship AGE readback disagrees with its source validity window');
      }
    }
    const audit = { completed_at: new Date(now()).toISOString(), vault_id: result.vault_id,
      snapshot: result.snapshot, projected_records: result.projected_records,
      changed_observations: result.changed_observations, retracted_observations: result.retracted_observations,
      graph_engine: result.graph_engine, explicit_relationships: result.relationships.length };
    const auditFile = path.join(stateDirectory, 'knowledge.last-success.json');
    const temporary = path.join(stateDirectory, `knowledge-audit-${fingerprint(audit)}.tmp`);
    fs.writeFileSync(temporary, JSON.stringify(audit), { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, auditFile);
    fs.unlinkSync(pendingFile);
    return audit;
  } finally {
    release();
  }
}

if (require.main === module) {
  if (process.env.KEEPER_KNOWLEDGE_PUBLISH_PRIVATE !== 'yes') {
    console.error('Knowledge projection is disabled: explicit private/home metadata publishing opt-in is required');
    process.exitCode = 1;
  } else {
    Promise.resolve().then(() => createKnowledgeInvoker({ agent: process.env.KEEPER_KNOWLEDGE_AGENT,
      sourceAgent: process.env.KEEPER_KNOWLEDGE_SOURCE_AGENT || undefined }))
      .then(native => runKnowledgeSync({ ...native, stateDirectory: process.env.KEEPER_KNOWLEDGE_STATE_DIRECTORY
        || path.join(process.env.OPENCLAW_STATE_DIR || '/home/node/.openclaw', 'keeper-knowledge', 'state') }))
      .then(result => console.log(JSON.stringify(result)))
      .catch(error => { console.error(`Knowledge sync failed: ${error.message}; any retained pending input must be reconciled before a new capture`); process.exitCode = 1; });
  }
}

module.exports = { captureKnowledgeSnapshot, createKnowledgeInvoker, runKnowledgeSync };
