'use strict';

const assert = require('node:assert/strict');
const { prepareSources, validateExtraction, deduplicate, whileIdle, createExtractor,
  inNightWindow, createGraphRebuildWorker, EMBEDDING_MODEL } = require('../lib/keeperGraphRebuild');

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
  }, commit: async (claim, staged) => {
    commits++;
    assert.equal(staged.edges.length, 20);
    return { status: 'staged' };
  }, release: async () => {}, findExact: async () => [], nearest: async () => [] };
  const worker = createGraphRebuildWorker({ store, activity, extract: async () => graph,
    embed: async () => [1, 0], embeddingModel: EMBEDDING_MODEL,
    timeZone: 'Europe/Amsterdam', now: () => new Date(at) });
  assert.equal((await worker.batch()).reason, 'outside_night_window');
  assert.equal(claims, 0);
  assert.equal((await worker.batch({ daytimeSample: true })).status, 'staged');
  assert.equal(commits, 1);
  console.log('PASS: injected activity preempts work and unknown activity refuses admission (not the required live-Chat proof)');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
