'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { prepareSources, validateExtraction, deduplicate, whileIdle, createExtractor,
  inNightWindow, createGraphRebuildWorker, EMBEDDING_MODEL } = require('../lib/keeperGraphRebuild');
const { createGraphActivityPoller } = require('../lib/keeperGraphActivity');
const { createGraphRebuildStore } = require('../lib/keeperGraphRebuildStore');

async function nightScopeTests() {
  const db = new PGlite();
  const query = (sql, params) => params === undefined
    ? db.exec(sql).then(results => results.at(-1)) : db.query(sql, params);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const owner = 'graph-scope-fixture';
  const reads = [];
  function makeStore(runId) {
    return createGraphRebuildStore({ pool, owner, runId, mode: 'night',
      readSources: async refs => {
        reads.push(...refs.map(ref => ref.source_id));
        return refs.map(ref => ({ ...ref, timestamp: ref.source_at.toISOString(), content: 'Fixture evidence.' }));
      }, sourceCurrent: async () => true });
  }
  async function seedRun() {
    const runId = randomUUID();
    const store = makeStore(runId);
    await query(`INSERT INTO keeper_rebuild.runs(id,owner,campaign,graph_name,mode)
      VALUES($1,$2,'graph-rebuild-20261214',$3,'night')`, [runId, owner, store.graph]);
    for (const kind of ['conversation', 'communication_address', 'messaging_channel', 'service', null]) {
      await query(`INSERT INTO keeper_rebuild.sources
        (run_id,source_id,source_version,source_at,old_node_ids,legacy_kind)
        VALUES($1,$2,'v1',clock_timestamp(),'["old-message-fixture"]',$3)`,
      [runId, `message:${kind}`, kind]);
    }
    return { runId, store };
  }
  async function seedConcepts(runId, count) {
    await query(`INSERT INTO keeper_rebuild.sources
      (run_id,source_id,source_version,source_at,old_node_ids,legacy_kind,legacy_entity_id)
      SELECT $1,'concept:'||id,'v1',clock_timestamp(),'[]','concept',id FROM keeper.entities
      WHERE owner=$2 AND kind='concept' ORDER BY id LIMIT $3 ON CONFLICT DO NOTHING`, [runId, owner, count]);
  }
  try {
    // Queue/admission SQL runs in PostgreSQL; AGE and embedding writes are not exercised.
    await db.exec(`CREATE SCHEMA keeper; CREATE SCHEMA keeper_rebuild;
      CREATE TABLE keeper.entities(id uuid PRIMARY KEY,owner text NOT NULL,kind text NOT NULL);
      CREATE TABLE keeper_rebuild.runs(id uuid PRIMARY KEY,owner text,campaign text,graph_name text,mode text,
        sample_ids text[],scope text CHECK(scope IN ('full','messages_only')));
      CREATE TABLE keeper_rebuild.sources(run_id uuid,source_id text,source_version text,source_at timestamptz,
        old_node_ids jsonb,legacy_kind text,legacy_entity_id uuid,state text DEFAULT 'pending',
        lease_id uuid,lease_until timestamptz,reason text,PRIMARY KEY(run_id,source_id));`);
    await query(`INSERT INTO keeper.entities SELECT
      ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,$1,'concept'
      FROM generate_series(1,3369) AS i`, [owner]);
    const messageKinds = ['communication_address', 'conversation', 'messaging_channel'];
    for (const count of [0, 1]) {
      const { runId, store } = await seedRun();
      await seedConcepts(runId, count);
      await assert.rejects(store.claim({ limit: 20, daytimeSample: false }), /scope has not been selected/);
      const selected = await store.selectNightScope();
      assert.equal(selected.scope, 'messages_only');
      assert.equal(selected.concepts_deferred, true);
      assert.equal(selected.concept_manifest.queued, count);
      assert.equal(selected.concept_manifest.missing, 3369 - count);
      reads.length = 0;
      const claim = await store.claim({ limit: 20, daytimeSample: false });
      assert.deepEqual(claim.records.map(record => record.legacy_kind).sort(), messageKinds);
      assert.deepEqual(reads.sort(), messageKinds.map(kind => `message:${kind}`));
      const concepts = await query(`SELECT state FROM keeper_rebuild.sources
        WHERE run_id=$1 AND legacy_kind='concept'`, [runId]);
      assert.ok(concepts.rows.every(row => row.state === 'pending'), 'concepts must remain unleased');
      await store.release(claim, { reason: 'paused' });
      await seedConcepts(runId, 3369);
      const restarted = makeStore(runId);
      assert.equal((await restarted.selectNightScope()).scope, 'messages_only',
        'completing a manifest must not widen a resumed run');
      const resumed = await restarted.claim({ limit: 20, daytimeSample: false });
      assert.deepEqual(resumed.records.map(record => record.legacy_kind).sort(), messageKinds);
      await restarted.release(resumed, { reason: 'paused' });
    }
    const { runId, store } = await seedRun();
    await seedConcepts(runId, 3369);
    const selected = await store.selectNightScope();
    assert.equal(selected.scope, 'full');
    assert.equal(selected.concepts_deferred, false);
    const claim = await store.claim({ limit: 20, daytimeSample: false });
    assert.equal(claim.records.length, 20, 'full scope must retain the batch ceiling');
    assert.ok(claim.records.some(record => record.legacy_kind === 'concept'));
    await store.release(claim, { reason: 'paused' });
    console.log('PASS: PostgreSQL queue selects only message kinds for empty/partial concept manifests, pins restart scope, and admits complete concepts in batches <=20 (no AGE write claim)');
  } finally { await db.close(); }
}

async function main() {
  const at = '2026-12-14T10:00:00.000Z';
  const sources = prepareSources(Array.from({ length: 20 }, (_, i) => ({
    source_id: `fixture:${i}`, timestamp: at, content: `Person ${i} works with the documented organisation.`,
    subject: `Message subject ${i}`, channel: 'email',
    identifiers: [{ namespace: 'email', key: `person${i}@example.test` }],
  })));
  const graph = {
    nodes: [...sources.map((source, i) => ({ id: `p${i}`, type: 'person', name: `Person ${i}`,
      identifiers: source.identifiers })), { id: 'org', type: 'organisation', name: 'Example', identifiers: [] }],
    edges: sources.map((source, i) => ({ from: `p${i}`, to: 'org', type: 'member_of',
      confidence: 0.9, first_seen: at, last_seen: at, channel: 'email', evidence: [source.evidence] })),
  };
  const extractionFor = source => {
    const edge = graph.edges.find(item => item.evidence[0].source_id === source.source_id);
    return { nodes: graph.nodes.filter(node => [edge.from, edge.to].includes(node.id)), edges: [edge] };
  };
  assert.equal(validateExtraction(graph, sources).edges.length, 20);
  const invalid = structuredClone(graph);
  invalid.nodes[0].name = 'Message subject 0';
  assert.throws(() => validateExtraction(invalid, sources), /cannot be graph nodes/);
  invalid.nodes[0].name = 'Person 0';
  invalid.edges[0].evidence[0].snippet_hash = '0'.repeat(64);
  assert.throws(() => validateExtraction(invalid, sources), /not an admitted source/);
  const calls = [];
  const extractor = createExtractor({ baseUrl: 'http://127.0.0.1:11434',
    fetchImpl: async (url, options) => {
      calls.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ model: 'qwen3.8:27b', done: true,
        message: { content: JSON.stringify(graph) } }) };
    } });
  await extractor(sources, new AbortController().signal);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].think, false);
  assert.equal(Object.hasOwn(calls[0], 'tools'), false);
  assert.throws(() => prepareSources([...sources, sources[0]]), /bounds/);
  console.log('PASS: fixed schema accepts 20 fixture sources and rejects subject nodes and invented evidence (not a live model sample)');

  const duplicates = structuredClone(graph);
  duplicates.nodes.splice(20, 0, { ...structuredClone(duplicates.nodes[0]), id: 'same-person' });
  const result = await deduplicate(duplicates, { findExact: async () => [], nearest: async () => [],
    embed: async () => [1, 0], allocateId: node => node.id });
  assert.equal(result.nodes.filter(node => node.type === 'person').length, 20);
  assert.equal(new Set(result.nodes.filter(node => node.type === 'person')
    .map(node => node.identifiers[0].key)).size, 20);
  let id = 0;
  const uncertain = await deduplicate({ nodes: [graph.nodes[0]], edges: [] }, {
    findExact: async () => [], nearest: async () => [{ id: 'candidate', confidence: 0.79 }],
    embed: async () => [1, 0], allocateId: () => `new${id++}` });
  assert.notEqual(uncertain.nodes[0].id, 'candidate');
  assert.equal(uncertain.review[0].reviewer, 'curator');
  assert.equal(uncertain.review[0].reason, 'below_0.8');
  console.log('PASS: exact dedup retains 20 distinct fixture persons; uncertain similarity goes to Curator without merging');

  let listener, unsubscribed = false, started = false;
  const idle = { chat: false, voice: false, agent: false };
  const activity = { snapshot: async () => idle, subscribe: callback => {
    listener = callback; return () => { unsubscribed = true; };
  } };
  await assert.rejects(whileIdle(activity, async signal => {
    started = true;
    listener({ ...idle, chat: true });
    signal.throwIfAborted();
  }), /preempted/);
  assert.ok(started && unsubscribed);
  await assert.rejects(whileIdle({ snapshot: async () => ({ ...idle, chat: true }),
    subscribe: () => () => {} }, () => assert.fail('must not start')), /paused/);
  await assert.rejects(whileIdle({}, () => assert.fail('must fail closed')), /authoritative/);
  assert.equal(inNightWindow(new Date('2026-12-15T00:00:00Z'), 'Europe/Amsterdam'), true);
  assert.equal(inNightWindow(new Date('2026-12-15T05:00:00Z'), 'Europe/Amsterdam'), false);
  let commits = 0, claims = 0;
  const store = { claim: async ({ limit }) => {
    claims++;
    assert.equal(limit, 20);
    return { run_id: 'fixture', records: sources.map(source => ({
      source_id: source.source_id, content: source.content, timestamp: source.timestamp,
      identifiers: source.identifiers,
    })) };
  }, renew: async () => {}, commit: async (claim, staged) => {
    commits++;
    assert.equal(claim.records.length, 1);
    assert.equal(staged.edges.length, 1);
    return { status: 'staged', sources: 1, nodes: staged.nodes.length, edges: 1, curator: staged.review.length };
  }, release: async () => {}, findExact: async () => [], nearest: async () => [] };
  const worker = createGraphRebuildWorker({ store, activity, extract: async ([source]) => extractionFor(source),
    embed: async () => [1, 0], embeddingModel: EMBEDDING_MODEL,
    timeZone: 'Europe/Amsterdam', now: () => new Date(at) });
  assert.equal((await worker.batch()).reason, 'outside_night_window');
  assert.equal(claims, 0);
  assert.equal((await worker.batch({ daytimeSample: true })).status, 'staged');
  assert.equal(commits, 20);
  console.log('PASS: injected activity preempts work and unknown activity refuses admission (offline control, not live acceptance)');

  let state = { ...idle, idleSinceMs: 1 }, unavailable = false, polls = 0;
  const poller = createGraphActivityPoller({ url: 'http://127.0.0.1:3000/api/frost/activity',
    headers: () => ({ Cookie: 'fixture-only-not-a-real-session' }),
    timers: { setInterval: () => ({ unref() {} }), clearInterval() {} },
    fetchImpl: async (url, options) => {
      polls++;
      assert.equal(url.hostname, '127.0.0.1');
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      if (unavailable) throw new Error('simulated unavailable endpoint');
      return { ok: true, headers: new Headers({ 'Content-Type': 'application/json' }), json: async () => state };
    } });
  const completed = new Set(), extracted = [];
  const pollingStore = { ...store, claim: async () => ({ run_id: 'fixture',
    records: sources.filter(source => !completed.has(source.source_id)).map(source => ({
      source_id: source.source_id, timestamp: source.timestamp, content: source.content, identifiers: source.identifiers,
    })) }), commit: async (claim, staged) => {
    completed.add(claim.records[0].source_id);
    if (completed.size === 1) state = { ...idle, chat: true, idleSinceMs: null };
    return { sources: 1, nodes: staged.nodes.length, edges: staged.edges.length, curator: staged.review.length };
  } };
  const pollingWorker = createGraphRebuildWorker({ store: pollingStore, activity: poller,
    extract: async ([source]) => { extracted.push(source.source_id); return extractionFor(source); },
    embed: async () => [1, 0], embeddingModel: EMBEDDING_MODEL, timeZone: 'Europe/Amsterdam',
    now: () => new Date(at) });
  await assert.rejects(pollingWorker.batch({ daytimeSample: true }), { code: 'GRAPH_REBUILD_PAUSED' });
  assert.equal(extracted.length, 1, 'active turn must pause before the next item');
  await assert.rejects(pollingWorker.batch({ daytimeSample: true }), { code: 'GRAPH_REBUILD_PAUSED' });
  assert.equal(extracted.length, 1, 'active turn must not admit another batch');
  state = { ...idle, idleSinceMs: 2 };
  const resumed = await pollingWorker.batch({ daytimeSample: true });
  assert.equal(resumed.sources, 19);
  assert.equal(new Set(extracted).size, 20);
  assert.equal(extracted.length, 20, 'resume must not repeat the committed first item');
  assert.ok(polls > 20, 'fresh polling must happen between items, not just once at startup');
  state = { ...idle, voice: null, idleSinceMs: null };
  await assert.rejects(poller.snapshot(), { code: 'GRAPH_REBUILD_PAUSED' });
  unavailable = true;
  await assert.rejects(poller.snapshot(), { code: 'GRAPH_REBUILD_PAUSED' });
  assert.throws(() => createGraphActivityPoller({ url: 'https://example.test/api/frost/activity',
    headers: () => ({}) }), /loopback/);
  console.log('PASS: one simulated active turn pauses polling worker between items and idle resumes without replay; unknown/unreachable fails closed');
  await nightScopeTests();
}

main().catch(error => { console.error(error); process.exitCode = 1; });
