'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { PGlite } = require('@electric-sql/pglite');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { normalizeKnowledgeProjection } = require('../lib/keeperKnowledgeProjection');
const { captureKnowledgeSnapshot, runKnowledgeSync } = require('../scripts/keeper-native-knowledge-sync');

const vault = '00000000-0000-4000-8000-000000000001';
const definition = (name, kind = 'page', fromTypes = [], toTypes = []) => ({
  name, kind, label: name, description: name === 'company' ? 'An organization or product, without narrowing.' : name,
  primitive: kind === 'page' ? 'entity' : '', aliases: [], fromTypes, toTypes,
});
const definitions = [definition('company'), definition('project'), definition('supports', 'relationship', ['company'], ['project'])];
const record = (id, type, metadata = {}) => ({ id, title: id, kind: type === 'supports' ? 'relationship' : 'page',
  type, path: `${id}.md`, revision: 1, hash: 'b'.repeat(64), lifecycle: 'active', valid: true, eligible: true, metadata });
const records = [record('company-a', 'company'), record('project-a', 'project'),
  record('support-a', 'supports', { from: 'company-a', to: 'project-a' })];
function fixture(overrides = {}) {
  return { idempotency_key: 'initial', vault_id: vault, captured_at: new Date().toISOString(),
    scope: 'private', snapshot: 'a'.repeat(64), ontology: {
      name: 'fixture', version: '1.0', fingerprint: 'c'.repeat(64), definitions,
    }, records: structuredClone(records), ...overrides };
}
function stockQuery(input = fixture(), change = false) {
  let reads = 0;
  return async (operation, args) => {
    if (operation === 'status') return { store: 'ready', scope: 'private', ontologyAvailable: true,
      snapshot: change && reads++ ? 'd'.repeat(64) : input.snapshot, vault: vault,
      ontologyFingerprint: input.ontology.fingerprint, instanceId: 'fixture', backendRevision: 'fixture' };
    if (operation === 'ontology') return { ...input.ontology, total: definitions.length, offset: 0, nextOffset: null };
    if (operation === 'records_detail') {
      const selected = input.records.filter(item => item.kind === args.kind
        && (args.lifecycle === 'all' || item.eligible));
      const end = Math.min(selected.length, args.offset + args.limit);
      return { records: selected.slice(args.offset, end), total: selected.length, offset: args.offset,
        nextOffset: end < selected.length ? end : null,
        freshness: { queriedAt: input.captured_at, scannedAt: input.captured_at } };
    }
    if (operation === 'record_detail') {
      assert.deepEqual(args, { id: args.id, view: 'summary', metadataView: 'full' });
      return { view: 'summary', record: input.records.find(item => item.id === args.id),
        content: { offset: 0, totalChars: 0, nextOffset: null }, issues: [] };
    }
    throw new Error('Unexpected fixture query');
  };
}

function invokerControls() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'keeper-native-knowledge-sync.js'), 'utf8');
  const calls = [];
  let response = { ok: true, result: { marker: 'complete' } };
  const exported = { exports: {} };
  vm.runInNewContext(source, {
    module: exported, process: { env: {}, ppid: 1, execPath: 'node' },
    require(name) {
      if (name === 'node:fs') return { readFileSync(file) {
        return file.endsWith('openclaw.json') ? '{"gateway":{"auth":{"mode":"password"}}}' : 'fixture-password';
      } };
      if (name === 'node:child_process') return { spawnSync(_cli, args) {
        calls.push(JSON.parse(args.at(-1)));
        return { status: 0, stdout: JSON.stringify(response) };
      } };
      if (name === './keeper-native-unifi-refresh') return { findGatewayPasswordFile: () => 'fixture-password-file' };
      return require(name.startsWith('../') ? path.join(__dirname, '..', 'scripts', name) : name);
    },
  });
  const native = exported.exports.createKnowledgeInvoker({ agent: 'keeper', sourceAgent: 'frost' });
  assert.throws(() => exported.exports.createKnowledgeInvoker(), /KEEPER_KNOWLEDGE_AGENT/);
  for (const operation of ['status', 'ontology', 'records_detail', 'record_detail']) {
    assert.equal(native.query(operation, {}).marker, 'complete');
    assert.equal(calls.at(-1).actionId, 'agent_query');
    assert.equal(calls.at(-1).payload.operation, operation);
    assert.equal(calls.at(-1).payload.agent, 'frost');
  }
  const before = calls.length;
  for (const operation of ['records', 'record', 'connections', 'stores_change']) {
    assert.throws(() => native.query(operation, {}), /not allowlisted/);
  }
  assert.equal(calls.length, before, 'Agent-only reads and mutations must not reach the operator RPC');
  response = { ok: false, error: 'Unknown query operation' };
  assert.throws(() => native.query('records_detail', {}), /did not confirm success \(Unknown query operation\)/);
  response = { ok: true };
  assert.throws(() => native.query('records_detail', {}), /invalid result/);
  response = { ok: false, toolName: 'keeper_knowledge_project',
    error: { code: 'validation_error', message: 'Unknown agent id "keeper"' } };
  assert.throws(() => native.invoke('keeper_knowledge_project', {}), /validation_error: Unknown agent id "keeper"/);
  assert.equal(calls.at(-1).agentId, 'keeper');
}

async function main() {
  invokerControls();
  const db = new PGlite();
  await db.waitReady;
  const query = (sql, params) => params === undefined ? db.exec(sql).then(results => results.at(-1)) : db.query(sql, params);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-knowledge-test-'));
  if (process.platform !== 'win32') fs.chmodSync(directory, 0o700);
  try {
    for (const file of ['003_keeper.sql', '004_keeper_ontology.sql']) {
      await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', file), 'utf8'));
    }
    const repository = createKeeperRepository(pool);
    const input = fixture();
    const receipt = await repository.knowledgeProjection('fixture', input);
    assert.equal(receipt.projected_records, 3);
    assert.equal(receipt.changed_observations, 3);
    assert.deepEqual(await repository.knowledgeProjection('fixture', input), receipt);
    assert.equal((await repository.knowledgeProjection('fixture', { ...input, idempotency_key: 'repeat' })).changed_observations, 0);
    const relationships = await repository.listObservations('fixture', { query: 'support-a' });
    assert.equal(relationships.length, 1);
    assert.equal(relationships[0].kind, 'relationship');
    const vocabulary = await repository.ontology();
    assert(vocabulary.concepts.some(item => item.description.includes('organization or product')));
    const changed = fixture({ idempotency_key: 'changed' });
    changed.records[1].revision = 2;
    changed.records[1].hash = 'd'.repeat(64);
    changed.records[1].metadata.fields = { status: 'planned' };
    assert.equal((await repository.knowledgeProjection('fixture', changed)).changed_observations, 1);
    const withdrawn = fixture({ idempotency_key: 'withdrawn', records: changed.records });
    withdrawn.records[2].lifecycle = 'withdrawn';
    withdrawn.records[2].eligible = false;
    withdrawn.records[2].revision = 2;
    const withdrawnReceipt = await repository.knowledgeProjection('fixture', withdrawn);
    assert.equal(withdrawnReceipt.retracted_observations, 1);
    const history = await repository.history('fixture', relationships[0].id);
    assert.equal(history.length, 2);
    assert.equal(history.at(-1).status, 'retracted');
    assert.equal(history.at(-1).value.withdrawal.lifecycle, 'withdrawn');
    const removed = await repository.knowledgeProjection('fixture', fixture({ idempotency_key: 'empty', records: [] }));
    assert.equal(removed.retracted_observations, 2);
    assert(removed.graph_entity_id, 'An empty snapshot still supplies a canonical start to rebuild away withdrawn edges');
    assert.equal((await repository.listObservations('other', {})).length, 0);
    const clock = Date.now();
    const ordered = fixture({ idempotency_key: 'older', captured_at: new Date(clock - 5000).toISOString() });
    await repository.knowledgeProjection('ordered-fixture', ordered);
    const newer = { ...ordered, idempotency_key: 'newer', captured_at: new Date(clock - 1000).toISOString() };
    assert.equal((await repository.knowledgeProjection('ordered-fixture', newer)).changed_observations, 0);
    await assert.rejects(repository.knowledgeProjection('ordered-fixture', {
      ...ordered, idempotency_key: 'out-of-order', captured_at: new Date(clock - 3000).toISOString(),
    }), /newer accepted source snapshot/);
    const aliases = fixture({ idempotency_key: 'aliases' });
    aliases.ontology = structuredClone(aliases.ontology);
    aliases.ontology.definitions[0].aliases = ['vendor'];
    aliases.records[0].type = 'vendor';
    assert.equal((await repository.knowledgeProjection('alias-fixture', aliases)).relationships.length, 1);
    const inference = fixture({ idempotency_key: 'inference' });
    inference.records[2].metadata.assertion_origin = 'agent_inference';
    assert.equal((await repository.knowledgeProjection('inference-fixture', inference)).projected_records, 2);
    const unavailable = fixture({ idempotency_key: 'unavailable' });
    unavailable.records[2].eligible = false;
    assert.equal((await repository.knowledgeProjection('unavailable-fixture', unavailable)).relationships.length, 0);
    for (const invalid of [
      fixture({ scope: 'shared' }),
      fixture({ records: [records[0], records[0]] }),
      fixture({ records: [records[2]] }),
      fixture({ records: [record('unknown', 'unknown')] }),
      fixture({ records: [{ ...records[0], body: 'raw transcript' }] }),
      fixture({ records: [record('quoted', 'company', { evidence: [{ path: 'source.md', sha256: 'a'.repeat(64), quote: 'raw text' }] })] }),
      fixture({ records: [record('expired', 'company', { expires_at: new Date(Date.now() - 1000).toISOString() })] }),
      fixture({ records: [record('future', 'company', { valid_from: new Date(Date.now() + 60000).toISOString() })] }),
    ]) assert.throws(() => normalizeKnowledgeProjection(invalid));
    await assert.rejects(repository.knowledgeProjection('fixture', {
      ...input, idempotency_key: 'stale', captured_at: new Date(Date.now() - 7200000).toISOString(),
    }), /within the last hour/);
    const snapshot = await captureKnowledgeSnapshot(stockQuery());
    assert.equal(snapshot.records.length, 3);
    const metadataFixture = fixture();
    metadataFixture.records[0].metadata = { aliases: ['complete alias'], fields: { status: 'planned' },
      recorded_at: metadataFixture.captured_at, evidence: [{ path: 'fixture.md', sha256: 'e'.repeat(64),
        quote: 'Do not project raw source text' }] };
    const completeMetadata = await captureKnowledgeSnapshot(stockQuery(metadataFixture));
    assert.deepEqual(completeMetadata.records[0].metadata.fields, { status: 'planned' });
    assert.deepEqual(completeMetadata.records[0].metadata.aliases, ['complete alias']);
    assert.equal(completeMetadata.records[0].metadata.recorded_at, metadataFixture.captured_at);
    assert.deepEqual(completeMetadata.records[0].metadata.evidence,
      [{ path: 'fixture.md', sha256: 'e'.repeat(64) }]);
    const pagedFixture = fixture({ records: Array.from({ length: 101 }, (_, i) => record(`page-${i}`, 'company')) });
    const pagedQuery = stockQuery(pagedFixture);
    const offsets = [];
    const paged = await captureKnowledgeSnapshot(async (operation, args) => {
      if (operation === 'records_detail' && args.kind === 'page') offsets.push(args.offset);
      return pagedQuery(operation, args);
    });
    assert.equal(paged.records.length, 101);
    assert.deepEqual(offsets, [0, 100, 0, 100], 'Follow nextOffset for both historical and eligible inventories');
    for (const change of [
      result => ({ ...result, omitted: ['metadata.evidence'] }),
      result => ({ ...result, record: { ...result.record, hash: 'f'.repeat(64) } }),
      result => ({ ...result, content: { offset: 0, totalChars: 10, nextOffset: 5 } }),
      result => ({ ...result, record: { ...result.record, metadata: undefined } }),
    ]) {
      const query = stockQuery();
      await assert.rejects(captureKnowledgeSnapshot(async (operation, args) => {
        const result = await query(operation, args);
        return operation === 'record_detail' ? change(result) : result;
      }), /incomplete or changed/);
    }
    for (const change of [
      result => ({ ...result, freshness: undefined }),
      result => ({ ...result, nextOffset: 2 }),
      result => ({ ...result, total: result.total + 1 }),
    ]) {
      await assert.rejects(captureKnowledgeSnapshot(async (operation, args) => {
        const result = await pagedQuery(operation, args);
        return operation === 'records_detail' && args.offset === 100 ? change(result) : result;
      }), /freshness is incomplete|Incomplete or oversized/);
    }
    for (const change of [
      result => ({ ...result, records: [result.records[0], result.records[0]] }),
      result => ({ ...result, records: result.records.map(record => ({ ...record, revision: 2 })) }),
    ]) {
      const query = stockQuery();
      await assert.rejects(captureKnowledgeSnapshot(async (operation, args) => {
        const result = await query(operation, args);
        return operation === 'records_detail' && args.kind === 'page' && args.lifecycle === 'active'
          ? change(result) : result;
      }), /disagree with historical inventory/);
    }
    const merged = fixture();
    merged.records[0].lifecycle = 'merged';
    merged.records[0].eligible = false;
    merged.records[0].metadata.merged_into = 'company-b';
    merged.records.push(record('company-b', 'company'));
    const mergedQuery = stockQuery(merged);
    const redirected = await captureKnowledgeSnapshot(async (operation, args) => {
      const result = await mergedQuery(operation, args);
      if (operation === 'record_detail' && args.id === 'support-a') result.redirects = [{ from: 'company-a', to: 'company-b' }];
      return result;
    });
    const redirectedRelationship = redirected.records.find(item => item.id === 'support-a');
    assert.equal(redirectedRelationship.metadata.from, 'company-b');
    assert.equal(redirectedRelationship.metadata.authored_from, 'company-a');
    assert.equal((await repository.knowledgeProjection('merge-fixture', redirected)).relationships.length, 1);
    await assert.rejects(captureKnowledgeSnapshot(stockQuery(fixture(), true)), /changed or restarted/);
    const completeQuery = stockQuery();
    await assert.rejects(captureKnowledgeSnapshot(async (operation, args) => {
      const result = await completeQuery(operation, args);
      return operation === 'status' ? { ...result, instanceId: undefined } : result;
    }), /runtime identity is incomplete/);
    const malformed = stockQuery();
    await assert.rejects(captureKnowledgeSnapshot(async (operation, args) => operation === 'records_detail'
      ? { records: [], total: 1, offset: 0, nextOffset: null,
        freshness: { queriedAt: input.captured_at, scannedAt: input.captured_at } } : malformed(operation, args)), /count mismatch/);
    const pending = path.join(directory, 'knowledge.pending.json');
    let submitted;
    await assert.rejects(runKnowledgeSync({ query: stockQuery(), stateDirectory: directory,
      invoke: async (_name, payload) => { submitted = payload; throw new Error('lost response'); } }), /lost response/);
    assert(fs.existsSync(pending));
    await assert.rejects(runKnowledgeSync({ query: () => { throw new Error('must not reread'); }, stateDirectory: directory,
      invoke: async (_name, payload) => {
        assert.deepEqual(payload, submitted);
        return { vault_id: payload.vault_id, snapshot: payload.snapshot, ontology_fingerprint: payload.ontology.fingerprint,
          projected_records: 0, relationships: [], entity_ids: [] };
      } }), /receipt or AGE/);
    assert(fs.existsSync(pending), 'A success-shaped incomplete receipt cannot settle the retained snapshot');
    let confirmed;
    const project = async (_name, payload) => {
      confirmed = { ...await repository.knowledgeProjection('pending-fixture', payload), graph_engine: 'apache_age' };
      return confirmed;
    };
    await assert.rejects(runKnowledgeSync({ query: stockQuery(), stateDirectory: directory,
      invoke: async (name, payload) => ({ ...await project(name, payload), relationships: [] }) }), /receipt or AGE/);
    const completed = await runKnowledgeSync({ query: () => { throw new Error('must resume exact pending'); },
      stateDirectory: directory, invoke: async (name, payload) => {
        if (name === 'keeper_knowledge_project') return project(name, payload);
        const edge = confirmed.relationships[0];
        assert.equal(payload.observation_id, edge.observation_id);
        return { graph: { engine: 'apache_age', snapshot: { as_of: new Date().toISOString() },
          paths: [{ entities: [{ id: edge.entity_id }, { id: edge.target_id }],
            relationships: [{ id: edge.observation_id }] }] } };
      } });
    assert.equal(completed.explicit_relationships, 1);
    assert(!fs.existsSync(pending), 'Only confirmed exact AGE readback settles pending input');
    let delayedClock = Date.now();
    const expiring = fixture();
    expiring.records[0].metadata.expires_at = new Date(delayedClock + 60000).toISOString();
    await runKnowledgeSync({ query: stockQuery(expiring), stateDirectory: directory, now: () => delayedClock,
      invoke: async (name, payload) => {
        if (name === 'keeper_knowledge_project') return {
          ...await repository.knowledgeProjection('expiry-fixture', payload), graph_engine: 'apache_age',
        };
        delayedClock += 120000;
        return { graph: { engine: 'apache_age', snapshot: { as_of: new Date(delayedClock).toISOString() }, paths: [] } };
      } });
    assert(!fs.existsSync(pending), 'A source endpoint expiring during execution must disappear from the AGE snapshot');
    console.log('Knowledge projection: typed metadata, exact provenance, replay, revisions, withdrawal, empty snapshot, privacy and failing capture/receipt controls passed');
  } finally {
    for (const file of ['knowledge.pending.json', 'knowledge.last-success.json', 'unifi-refresh.lock']) {
      const target = path.join(directory, file);
      if (fs.existsSync(target)) fs.unlinkSync(target);
    }
    fs.rmdirSync(directory);
    await db.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
