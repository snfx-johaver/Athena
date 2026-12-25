'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const { once } = require('node:events');
const { PGlite } = require('@electric-sql/pglite');
const { prepareSources, validateExtraction, deduplicate, whileIdle, createExtractor,
  inNightWindow, createGraphRebuildWorker, createEmbedder, MODEL, EMBEDDING_MODEL } = require('../lib/keeperGraphRebuild');
const { createGraphActivityPoller } = require('../lib/keeperGraphActivity');
const { createGraphRebuildStore } = require('../lib/keeperGraphRebuildStore');
const { createGraphMessageSources } = require('../lib/keeperGraphMessageSources');
const { validateGraphConfig, createGraphRuntime } = require('../lib/keeperGraphRuntime');
const { createGraphModelAdmission } = require('../lib/keeperGraphModelAdmission');
const { applyKeeperMigration } = require('../migrate/keeperMigration');
const { createCommunicationCorpusRepository } = require('../lib/communicationCorpusRepository');

async function extractionRejectionTests() {
  const secret = 'synthetic-response-value-must-not-be-logged';
  const sources = prepareSources([{ source_id: 'rejection-fixture',
    timestamp: '2026-12-19T04:00:00.000Z', content: 'Harmless synthetic evidence.' }]);
  const good = { model: MODEL, choices: [{ finish_reason: 'stop',
    message: { content: '{"nodes":[],"edges":[]}' } }] };
  for (const [code, change] of [
    ['GRAPH_EXTRACTION_MODEL_MISMATCH', result => { result.model = secret; }],
    ['GRAPH_EXTRACTION_CHOICE_COUNT', result => { result.choices = []; }],
    ['GRAPH_EXTRACTION_CHOICE_COUNT', result => { result.choices.push(structuredClone(result.choices[0])); }],
    ['GRAPH_EXTRACTION_FINISH_REASON', result => { result.choices[0].finish_reason = 'length'; }],
    ['GRAPH_EXTRACTION_FINISH_REASON', result => { result.choices[0].finish_reason = secret; }],
    ['GRAPH_EXTRACTION_TOOL_CALLS', result => { result.choices[0].message.tool_calls = [{ arguments: secret }]; }],
    ['GRAPH_EXTRACTION_MODEL_MISMATCH', result => {
      result.model = secret; result.choices[0].finish_reason = 'length';
      result.choices[0].message.tool_calls = [{ arguments: secret }];
    }],
  ]) {
    const result = structuredClone(good);
    result.choices[0].message.content = secret;
    change(result);
    const extract = createExtractor({ baseUrl: 'http://127.0.0.1:8081',
      runModelCall: async ({ signal, request }, execute) => execute({ signal, request }),
      fetchImpl: async () => ({ ok: true, json: async () => result }) });
    await assert.rejects(extract(sources, new AbortController().signal), error => {
      assert.equal(error.code, code);
      assert.equal(error.status, 503);
      assert.match(error.message, /required tool-free 27B model/);
      assert.equal(JSON.stringify({ ...error, message: error.message }).includes(secret), false);
      return true;
    });
  }
  console.log('PASS: unchanged four extraction guards expose only discriminating fixed codes, never response model/reason/content/tool arguments (offline synthetic responses)');
}

async function streamingEnumerationTests() {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  async function run({ streaming = true, incomplete = false, auditFails = false, scope = 'messages_only' } = {}) {
    const events = [], logs = [], pending = [];
    let enumerated = 0, staged = 0, closed = false;
    const adapterPath = path.resolve('.tmp', 'graph-stream-fixture.cjs');
    const adapter = { mode: 'night', timeZone: 'Europe/Amsterdam',
      ...(streaming ? { sourceScope: 'messages_only' } : {}),
      pool: { async end() { closed = true; } },
      activity: { snapshot() {}, subscribe() {} }, readSources() {}, sourceCurrent() {}, runModelCall() {},
      async *listSources() {
        for (let page = 0; page < 3; page++) {
          if (streaming && page) assert.equal(staged, page * 20, 'drain admitted page before enumerating another');
          if (incomplete && page === 1) throw new Error('incomplete manifest coverage');
          enumerated += 20;
          events.push('enumerate');
          yield Array.from({ length: 20 }, (_, item) => ({ source_id: `fixture:${page}:${item}` }));
        }
        events.push('enumeration_complete');
      },
      async auditSources() {
        assert.equal(enumerated, 60);
        events.push('audit');
        if (auditFails) throw new Error('revoked completed source');
      } };
    const store = { async initialize() {}, async selectNightScope() { return { scope }; },
      async enqueue(refs) { pending.push(...refs); },
      async report() { events.push('report'); return {}; }, async verifyStagingParity() { return { exact: true }; } };
    const worker = { async batch() {
      if (!pending.length) return { status: 'idle' };
      if (!streaming) assert.equal(enumerated, 60, 'generic adapters retain complete enumeration before inference');
      events.push('stage');
      staged += pending.splice(0, 20).length;
      return { status: 'staged' };
    } };
    const dependencies = {
      'node:path': path, 'node:timers/promises': require('node:timers/promises'),
      '../lib/keeperGraphRebuild': { createExtractor() {}, createEmbedder() {},
        createGraphRebuildWorker: () => worker, inNightWindow: () => true,
        whileIdle: async (_activity, action) => action(new AbortController().signal) },
      '../lib/keeperGraphRebuildStore': { createGraphRebuildStore: () => store },
      '../lib/keeperGraphActivity': {}, '../lib/keeperGraphRuntime': {}, [adapterPath]: adapter,
    };
    const context = { module: { exports: {} }, require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `unexpected streaming fixture dependency ${name}`);
      return dependencies[name];
    }, console: { log: line => logs.push(JSON.parse(line)), error: assert.fail } };
    vm.runInNewContext(fs.readFileSync(path.resolve('scripts', 'keeper-graph-rebuild.js'), 'utf8'),
      context, { timeout: 1000 });
    const action = context.module.exports.main(['--adapter', adapterPath]);
    if (incomplete || auditFails || scope !== 'messages_only') {
      await assert.rejects(action, /incomplete manifest coverage|revoked completed source|messages_only staging scope/);
      assert.ok(!logs.some(row => row.status === 'staging_report'), 'partial staging is never a successful final report');
      assert.ok(!events.includes('report'));
      assert.equal(staged, scope !== 'messages_only' ? 0 : incomplete ? 20 : 60);
    } else {
      await action;
      assert.equal(staged, 60);
      assert.equal(logs.at(-1).status, 'staging_report');
      assert.ok(events.lastIndexOf('audit') < events.indexOf('report'));
      if (streaming) assert.ok(events.indexOf('stage') < events.indexOf('enumeration_complete'));
    }
    assert.equal(closed, true);
  }
  await run();
  await run({ streaming: false });
  await run({ incomplete: true });
  await run({ auditFails: true });
  await run({ scope: 'full' });
  console.log('PASS: messages-only CLI stages after 20 of 60 references, preserves generic enumeration, rejects incomplete/revoked enumeration without final success or scope widening (offline orchestration fixture)');
}

async function localAdmissionTests() {
  const at = '2026-12-14T10:00:00.000Z';
  const sources = prepareSources([{ source_id: 'isolated-local-fixture', timestamp: at,
    content: 'Harmless synthetic fixture.' }]);
  const posts = [];
  let busy = false, missingSlot = false, liveBusy = false;
  let missing = false, redirect = false, fail = false, wrongModel = false;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/health') return res.end(JSON.stringify({ status: 'ok' }));
    if (req.url === '/slots') return res.end(JSON.stringify([
      ...(missingSlot ? [] : [{ id: 1, is_processing: busy }]),
      { id: 0, is_processing: liveBusy },
    ]));
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: missing ? [] : [
      { id: MODEL }, { id: EMBEDDING_MODEL },
    ] }));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    posts.push({ route: req.url, request });
    if (redirect) {
      res.writeHead(307, { Location: 'http://8.8.8.8/v1/chat/completions' });
      return res.end('{}');
    }
    if (fail) { res.statusCode = 503; return res.end('{}'); }
    const model = wrongModel ? 'frontier/fixture' : request.model;
    res.end(JSON.stringify(req.url === '/v1/embeddings'
      ? { model, data: [{ index: 0, embedding: [1, 0] }] }
      : { model, choices: [{ finish_reason: 'stop', message: { content: '{"nodes":[],"edges":[]}' } }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const config = { modelProvider: 'llama', modelBaseUrl: baseUrl, embeddingBaseUrl: baseUrl };
    const runModelCall = createGraphModelAdmission(config);
    const extractor = createExtractor({ baseUrl, runModelCall });
    const embed = createEmbedder({ baseUrl, runModelCall });
    const signal = new AbortController().signal;
    assert.deepEqual(await extractor(sources, signal), { nodes: [], edges: [] });
    assert.deepEqual(await embed('Synthetic person', signal), [1, 0]);
    assert.deepEqual(posts.map(row => row.route), ['/v1/chat/completions', '/v1/embeddings']);
    assert.equal(posts[0].request.max_tokens, 1024);
    assert.equal(posts[0].request.reasoning_effort, 'xhigh');
    assert.equal(posts[0].request.id_slot, 1);
    assert.equal(Object.hasOwn(posts[0].request, 'tools'), false);
    const request = posts[0].request;
    const url = new URL('/v1/chat/completions', baseUrl);
    const call = (change = {}, execute = () => assert.fail('invalid call executed')) =>
      runModelCall({ priority: 'graph', signal, request, url, ...change }, execute);
    assert.throws(() => createGraphModelAdmission({ ...config, modelProvider: 'frontier' }), /local llama provider/);
    for (const endpoint of ['https://user:secret@example.test', 'http://127.0.0.1/path',
      'http://127.0.0.1/?key=fixture', 'ftp://127.0.0.1']) {
      assert.throws(() => createGraphModelAdmission({ ...config, modelBaseUrl: endpoint }), /endpoint_invalid/);
    }
    await assert.rejects(call({ priority: 'interactive' }), /Bounded graph/);
    await assert.rejects(call({ url: new URL('/v1/chat/completions', 'http://8.8.8.8') }), /pinned local provider/);
    for (const change of [{ model: 'frontier/fixture' }, { max_tokens: 1025 }, { tools: [] },
      { stream: true }, { messages: [{ role: 'user', content: 'unbounded' }] }]) {
      await assert.rejects(call({ request: { ...request, ...change } }), /contract|pinned local provider/);
    }
    await assert.rejects(embed('x'.repeat(301), signal), /bounded entity name/);
    await assert.rejects(extractor(sources, AbortSignal.abort(new Error('fixture cancelled'))), /fixture cancelled/);
    assert.equal(posts.length, 2, 'rejecting controls must not reach inference');
    busy = true;
    await assert.rejects(extractor(sources, signal), { code: 'GRAPH_REBUILD_PAUSED', reason: 'local_model_busy' });
    assert.equal(posts.length, 2, 'Free live slot must not admit inference to a busy background slot');
    busy = false; missingSlot = true;
    await assert.rejects(extractor(sources, signal), /Required local graph model slot is unavailable/);
    assert.equal(posts.length, 2, 'Missing background slot must not fall back to the free live slot');
    missingSlot = false; liveBusy = true;
    assert.deepEqual(await extractor(sources, signal), { nodes: [], edges: [] });
    assert.equal(posts.length, 3, 'Free background slot remains usable while the live slot is busy');
    assert.equal(posts[2].request.id_slot, 1);
    liveBusy = false; missing = true;
    await assert.rejects(extractor(sources, signal), /not served/);
    missing = false;
    assert.equal(posts.length, 3);
    let release, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const running = call({}, async () => { entered(); await new Promise(resolve => { release = resolve; }); });
    await ready;
    await assert.rejects(extractor(sources, signal), /already running/);
    release(); await running;
    wrongModel = true;
    await assert.rejects(extractor(sources, signal), /required tool-free 27B/);
    wrongModel = false; fail = true;
    const beforeFailure = posts.length;
    await assert.rejects(extractor(sources, signal), /HTTP 503/);
    assert.equal(posts.length, beforeFailure + 1, 'HTTP errors must not retry or fall back');
    fail = false; redirect = true;
    await assert.rejects(extractor(sources, signal), /fetch failed/);
    redirect = false;
    const forbiddenFetch = () => assert.fail('public or mixed DNS reached transport');
    for (const lookupImpl of [
      async () => [{ address: '8.8.8.8' }],
      async () => [{ address: '127.0.0.1' }, { address: '8.8.8.8' }],
    ]) {
      const remote = { ...config, modelBaseUrl: 'http://provider.example' };
      const rejectAdmission = createGraphModelAdmission(remote, { fetchImpl: forbiddenFetch, lookupImpl });
      await assert.rejects(createExtractor({ baseUrl: remote.modelBaseUrl, runModelCall: rejectAdmission,
        fetchImpl: forbiddenFetch, lookupImpl })(sources, signal), /not_local/);
    }
    let lookups = 0;
    const rebindingUrl = `http://provider.example:${server.address().port}`;
    const lookupImpl = async () => [{ address: ++lookups <= 4 ? '127.0.0.1' : '8.8.8.8' }];
    const beforeRebinding = posts.length;
    await assert.rejects(createExtractor({ baseUrl: rebindingUrl, lookupImpl,
      runModelCall: createGraphModelAdmission({ ...config, modelBaseUrl: rebindingUrl }, { lookupImpl }) })
    (sources, signal), /not_local/);
    assert.equal(posts.length, beforeRebinding, 'DNS rebinding after admission must not send an inference request');
    const privateConfig = { owner: 'fixture', communicationOwner: 'fixture', runId: randomUUID(),
      liveGraph: 'k_' + 'a'.repeat(60), expectedLegacyCount: 1, timeZone: 'Europe/Amsterdam',
      socketPath: require('node:path').resolve('unused.sock'), ...config };
    await assert.rejects(createGraphRuntime({ ...privateConfig, modelBaseUrl: 'http://8.8.8.8' }, {}),
      /not_local/, 'production runtime must reject public destinations before opening PostgreSQL');
    await assert.rejects(createGraphRuntime({ ...privateConfig, embeddingBaseUrl: 'http://8.8.8.8' }, {}), /not_local/);
    assert.throws(() => validateGraphConfig({ ...privateConfig, modelProvider: 'github-copilot' }), /local llama provider/);
    const runtime = await createGraphRuntime(privateConfig, { PG_HOST: '127.0.0.1', PG_PORT: '5432',
      PG_DATABASE: 'unused_fixture', PG_USER: 'unused_fixture', PG_PASSWORD: 'unused_fixture' });
    try {
      assert.equal(runtime.mode, 'night');
      assert.deepEqual(await createExtractor({ baseUrl, runModelCall: runtime.runModelCall })(sources, signal),
        { nodes: [], edges: [] }, 'production runtime supplies admission without an injected callback');
    } finally { await runtime.pool.end(); }
    console.log('PASS: production graph admission uses real isolated loopback calls, rejects frontier/public/mixed-DNS/redirect/busy/unserved/unbounded requests without fallback');
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
}

async function stagingParityTests() {
  const owner = 'parity-fixture', runId = randomUUID(), queries = [], graphTargets = [];
  let graphCounts = ['4', '3'];
  let ledger = { nodes: 4, edges: 3 };
  let store;
  const client = {
    async query(sql, params) {
      queries.push(sql);
      if (sql.includes("extname IN ('age','vector')")) return { rows: [{ extname: 'age' }, { extname: 'vector' }] };
      if (sql.includes('FROM keeper_rebuild.runs WHERE id=$1 FOR UPDATE')) {
        return { rows: [{ owner, graph_name: store.graph, mode: 'night', campaign: 'graph-rebuild-20261214' }] };
      }
      if (sql.includes('ag_catalog.ag_graph') || sql.includes('ag_catalog.create_')) {
        graphTargets.push(params[0]);
        return { rows: [] };
      }
      if (sql.includes('FROM keeper_rebuild.nodes WHERE run_id=$1')) return { rows: [ledger] };
      if (sql.includes('FROM pg_settings')) return { rows: [{ loaded: true }] };
      if (sql.includes('ag_catalog.cypher')) {
        assert.ok(sql.includes(`'${store.graph}'`), 'parity must read only the staging graph');
        return { rows: [{ count: sql.includes('MATCH (n)') ? graphCounts[0] : graphCounts[1] }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  store = createGraphRebuildStore({ pool: { connect: async () => client }, owner, runId,
    mode: 'night', readSources: async () => [], sourceCurrent: async () => true });
  assert.match(store.graph, /^gr_[a-f0-9]{40}$/);
  assert.equal(store.promote, undefined);
  assert.equal((await store.initialize()).graph, store.graph);
  assert.deepEqual(graphTargets, [store.graph, store.graph, store.graph, store.graph],
    'initialization must target only the per-run staging graph');
  queries.length = 0;
  assert.deepEqual(await store.verifyStagingParity(), {
    ledger: { nodes: 4, edges: 3 }, graph: { nodes: 4, edges: 3 }, exact: true,
  });
  graphCounts = ['5', '3'];
  assert.equal((await store.verifyStagingParity()).exact, false);
  graphCounts = ['4', '2'];
  assert.equal((await store.verifyStagingParity()).exact, false);
  graphCounts = ['4', null];
  await assert.rejects(store.verifyStagingParity(), /count is unavailable or invalid/);
  graphCounts = ['4', '3'];
  ledger = { nodes: null, edges: 3 };
  await assert.rejects(store.verifyStagingParity(), /ledger count is unavailable or invalid/);
  assert.ok(queries.every(sql => !/^\s*(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP)\b/i.test(sql)),
    'parity check must not write either graph');
  console.log('PASS: staging parity requires exact ledger and isolated graph node and edge counts; missing counts fail closed');
}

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
        sample_ids text[],scope text CHECK(scope IN ('full','messages_only')),legacy_manifest jsonb);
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

async function retainedSourceTests() {
  const db = new PGlite();
  const queries = [];
  const query = (sql, params) => {
    queries.push(sql);
    return params === undefined ? db.exec(sql).then(results => results.at(-1)) : db.query(sql, params);
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const owner = 'private', communicationOwner = 'communication:fixture', runId = randomUUID();
  const liveGraph = 'k_' + 'a'.repeat(60), sourceId = randomUUID(), address = 'alex@example.test';
  const body = '🙂'.repeat(4001) + 'Retained project delivery detail. '.repeat(2200) + '\nFinal retained evidence.';
  try {
    await applyKeeperMigration(pool);
    const corpus = createCommunicationCorpusRepository(pool);
    await corpus.ensureSchema();
    await query("INSERT INTO keeper.owners(owner) VALUES($1)", [owner]);
    await query(`INSERT INTO communication_sources
      (id,owner,account_id,source_type,provider,label,implementation,enabled,connected)
      VALUES($1,$2,'fixture','email','fixture','Mail','fixture',true,true)`, [sourceId, communicationOwner]);
    const inserted = await corpus.upsert(communicationOwner, sourceId, { externalId: 'message-1',
      conversation: { externalId: 'thread-1', title: 'Re: Delivery' }, subject: 'Re: Delivery', text: body,
      sender: address, timestamp: new Date(Date.now() - 60000).toISOString(),
      participants: [{ identity: address, name: 'Alex', role: 'sender' }] });
    const message = (await query('SELECT id,conversation_id FROM communication_messages WHERE id=$1', [inserted.id])).rows[0];
    const nodes = [
      { id: randomUUID(), kind: 'conversation', conversation_id: message.conversation_id },
      { id: randomUUID(), kind: 'communication_address', identity: address },
      { id: randomUUID(), kind: 'messaging_channel' },
    ];
    for (const node of nodes) {
      const observation = randomUUID();
      await query("INSERT INTO keeper.entities(owner,id,kind,name) VALUES($1,$2,'concept','Legacy fixture')", [owner, node.id]);
      await query(`INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,revision)
        VALUES($1,$2,$3,'source_metadata','fact',1)`, [owner, observation, node.id]);
      await query(`INSERT INTO keeper.revisions
        (owner,observation_id,revision,value,status,source_system,source_key,observed_at,valid_from)
        VALUES($1,$2,1,$3::jsonb,'asserted','athena:communications',$4,now(),now())`,
      [owner, observation, JSON.stringify({ category: node.kind, visibility: 'private',
        canonical_source: 'athena:communications', communication_source_id: sourceId,
        conversation_id: node.conversation_id || null, identity: node.identity || null }), node.id]);
    }
    await query(`INSERT INTO keeper.graph_sync_state(owner,graph_name,revision,source_fingerprint,
      entity_count,relationship_count,timestamped_relationship_count,provenance_relationship_count)
      VALUES($1,$2,$3,$3,3,0,0,0)`, [owner, liveGraph, 'b'.repeat(64)]);
    await db.exec(`CREATE SCHEMA keeper_rebuild;
      CREATE TABLE keeper_rebuild.runs(id uuid PRIMARY KEY,owner text,campaign text,graph_name text,mode text,
        sample_ids text[],scope text,legacy_manifest jsonb);
      CREATE TABLE keeper_rebuild.sources(run_id uuid,source_id text,source_version text,source_at timestamptz,
        old_node_ids jsonb,legacy_kind text,legacy_entity_id uuid,disposition jsonb,state text DEFAULT 'pending',
        lease_id uuid,lease_until timestamptz,reason text,PRIMARY KEY(run_id,source_id));
      CREATE TABLE keeper_rebuild.curator(run_id uuid,id text,proposal jsonb,state text DEFAULT 'pending',
        PRIMARY KEY(run_id,id));
      CREATE TABLE keeper_rebuild.evidence_map(run_id uuid,old_node_id text,edge_id text,source_id text);
      CREATE TABLE keeper_rebuild.nodes(run_id uuid,type text);
      CREATE TABLE keeper_rebuild.edges(run_id uuid);`);
    const options = { pool, owner, runId, communicationOwner, liveGraph, expectedLegacyCount: 3,
      readLegacyNodes: async () => nodes.map(node => ({ id: node.id, kind: node.kind })) };
    const adapter = createGraphMessageSources(options);
    const store = createGraphRebuildStore({ pool, owner, runId, mode: 'night', ...adapter });
    await query(`INSERT INTO keeper_rebuild.runs(id,owner,campaign,graph_name,mode)
      VALUES($1,$2,'graph-rebuild-20261214',$3,'night')`, [runId, owner, store.graph]);
    assert.throws(() => createGraphMessageSources({ ...options, expectedLegacyCount: 0 }), /positive bounded/);
    await assert.rejects(createGraphMessageSources({ ...options, readLegacyNodes: async () => [] })
      .captureLegacyManifest(), /expected 3, observed 0/);
    await adapter.prepareLegacyManifest(store);
    const refs = [];
    for await (const page of adapter.listSources()) refs.push(...page);
    assert.equal(refs.length, 20, 'full bounded admission batch must preserve every long-message fragment');
    assert.ok(refs.every(ref => !Object.hasOwn(ref, 'content')), 'staging queue must not copy message bodies');
    const records = await adapter.readSources(refs);
    assert.equal(records.map(record => record.content.split(/\nBody segment \d+\/\d+:\n/)[1]).join(''), body);
    assert.equal([...records[0].content.split(/\nBody segment \d+\/\d+:\n/)[1]].length, 4000);
    assert.ok(records.every(record => record.content.length <= 12000));
    assert.deepEqual(new Set(records.flatMap(record => record.old_node_ids)), new Set(nodes.map(node => node.id)));
    assert.ok(records[0].identifiers.some(id => id.namespace === 'email' && id.key === address));
    queries.length = 0;
    const individualStart = performance.now();
    for (const ref of refs) assert.equal(await adapter.sourceCurrent(ref), true);
    const individual = { queries: queries.length, milliseconds: performance.now() - individualStart };
    queries.length = 0;
    const batchStart = performance.now();
    assert.equal(await adapter.sourcesCurrent(refs), true);
    const batched = { queries: queries.length, milliseconds: performance.now() - batchStart };
    assert.equal(individual.queries, batched.queries * 20, 'batch must perform fresh shared authority reads once, not once per fragment');
    for (const replacement of [
      { source_version: 'changed' }, { timestamp: new Date().toISOString() }, { old_node_ids: [] },
    ]) {
      const stale = [...refs.slice(0, -1), { ...refs.at(-1), ...replacement }];
      assert.equal(await adapter.sourcesCurrent(stale), false);
      await assert.rejects(store.enqueue(stale), /authority or version changed/);
      assert.equal((await query('SELECT count(*)::int AS count FROM keeper_rebuild.sources')).rows[0].count, 0,
        'one stale reference must reject the entire page without a queued prefix');
    }
    await assert.rejects(adapter.sourcesCurrent([]), /1-20 references/);
    await assert.rejects(adapter.sourcesCurrent([...refs, refs[0]]), /1-20 references/);
    queries.length = 0;
    await store.enqueue(refs);
    assert.equal(queries.filter(sql => sql.startsWith('SELECT owner,legacy_manifest')).length, 1,
      'enqueue must actually use one batched revalidation, not per-reference sourceCurrent');
    let fallbackChecks = 0;
    await createGraphRebuildStore({ pool, owner, runId, mode: 'night', ...adapter, sourcesCurrent: undefined,
      sourceCurrent: async ref => { fallbackChecks++; return adapter.sourceCurrent(ref); } }).enqueue(refs.slice(0, 2));
    assert.equal(fallbackChecks, 2, 'existing private adapters retain per-reference checks');
    console.log('PASS: bounded 20-fragment current-source check performance (offline PGlite): ' + JSON.stringify({
      individual, batched, queryReductionFactor: individual.queries / batched.queries,
    }));
    const resumed = createGraphMessageSources({ ...options,
      readLegacyNodes: async () => assert.fail('resume must use the sealed manifest, not recapture live nodes') });
    await resumed.prepareLegacyManifest(store);
    const sealed = await store.legacyManifest();
    await assert.rejects(store.saveLegacyManifest({ ...sealed,
      captured_at: new Date(Date.parse(sealed.captured_at) + 1).toISOString() }), /sealed legacy manifest/);
    assert.deepEqual(await store.legacyManifest(), sealed);
    const resumedRefs = [];
    for await (const page of resumed.listSources()) resumedRefs.push(...page);
    assert.deepEqual(resumedRefs, refs);
    await store.enqueue(resumedRefs);
    assert.equal((await resumed.auditSources()).authorized_message_sources, refs.length);
    await assert.rejects(createGraphMessageSources({ ...options, expectedLegacyCount: 4 })
      .prepareLegacyManifest(store), /manifest is unavailable/);

    await store.selectNightScope();
    const claim = await store.claim({ limit: 20, daytimeSample: false });
    const result = await store.commit({ ...claim, records: [claim.records[0]] },
      { nodes: [], edges: [], review: [] }, { signal: new AbortController().signal });
    assert.equal(result.curator, 1, 'edge-free legacy evidence must go to review, not vanish as noise');
    await store.release(claim, { reason: 'paused' });
    const report = await store.report();
    assert.equal(report.legacy_evidence.total, 3);
    assert.equal(report.legacy_evidence.mapped, 0);
    assert.equal(report.legacy_evidence.coverage_complete, false);
    for (const node of nodes) await query(`INSERT INTO keeper_rebuild.evidence_map
      (run_id,old_node_id,edge_id,source_id) VALUES($1,$2,'prior-edge-fixture',$3)`, [runId, node.id, refs[0].source_id]);
    const partial = await store.report();
    assert.equal(partial.legacy_evidence.mapped, 3);
    assert.equal(partial.legacy_evidence.unresolved_sources, refs.length);
    assert.equal(partial.legacy_evidence.coverage_complete, false,
      'one edge mapping each old ID cannot hide unresolved or unprocessed message fragments');
    const proposal = (await query('SELECT proposal FROM keeper_rebuild.curator')).rows[0].proposal;
    assert.equal(proposal.reason, 'unmapped_legacy_evidence');
    assert.deepEqual(new Set(proposal.old_node_ids), new Set(nodes.map(node => node.id)));
    assert.equal(proposal.evidence[0].snippet_hash.length, 64);
    await query('UPDATE communication_messages SET body=$2 WHERE id=$1', [message.id, 'Changed retained body.']);
    assert.equal(await resumed.sourceCurrent(refs[0]), false);
    assert.equal(await resumed.sourcesCurrent(refs), false);
    await assert.rejects(resumed.readSources(refs), /changed, expired/);
    const changed = [];
    for await (const page of resumed.listSources()) changed.push(...page);
    await assert.rejects(store.enqueue(changed), /cannot replace its evidence version/);
    await query('UPDATE communication_messages SET body=$2 WHERE id=$1', [message.id, body]);
    for (const [apply, restore] of [
      ["UPDATE communication_messages SET expires_at=now()-interval '1 second'", "UPDATE communication_messages SET expires_at=now()+interval '1 day'"],
      ["UPDATE communication_sources SET connected=false", 'UPDATE communication_sources SET connected=true'],
      [`UPDATE communication_messages SET metadata='{"trust_domain":"work"}'`, "UPDATE communication_messages SET metadata='{}'"],
      ['UPDATE communication_messages SET deleted=true', 'UPDATE communication_messages SET deleted=false'],
    ]) {
      await db.exec(apply);
      assert.equal(await resumed.sourceCurrent(refs[0]), false);
      assert.equal(await resumed.sourcesCurrent(refs), false);
      await assert.rejects(store.enqueue(refs), /authority or version changed/);
      await assert.rejects(resumed.readSources(refs), /no longer authorized/);
      await assert.rejects(resumed.auditSources(), /no longer authorized/);
      const drain = async () => { for await (const page of resumed.listSources()) assert.equal(page.length, 0); };
      await assert.rejects(drain(), /without retained authorized message evidence/);
      await db.exec(restore);
    }
    await db.exec("UPDATE communication_participants SET display_name='Changed attribution'");
    assert.equal(await resumed.sourceCurrent(refs[0]), false);
    await db.exec("UPDATE communication_participants SET display_name='Alex'");
    await assert.rejects(createGraphMessageSources({ ...options, owner: 'another-owner' }).readSources(refs),
      /authorized owner/);
    await db.exec("UPDATE keeper.revisions SET status='retracted'");
    await assert.rejects(resumed.readSources(refs), /missing, withdrawn or ambiguous/);
    await db.exec("UPDATE keeper.revisions SET status='asserted'");
    await assert.rejects(resumed.auditSources(AbortSignal.abort(new Error('stop audit'))), /stop audit/);
    const config = { owner, communicationOwner, runId, liveGraph, expectedLegacyCount: 3,
      timeZone: 'Europe/Amsterdam', modelProvider: 'llama', modelBaseUrl: 'http://127.0.0.1:8081',
      embeddingBaseUrl: 'http://127.0.0.1:8083',
      socketPath: require('node:path').resolve('fixture-activity.sock') };
    assert.equal(validateGraphConfig(config), config);
    assert.throws(() => validateGraphConfig({ ...config, password: 'not-an-accepted-config-field' }), /exact private/);
    console.log('PASS: retained/versioned PostgreSQL sources preserve full Unicode chunks and all legacy IDs, resume without replacement, reject revocation/expiry, and retain unmapped evidence in Curator (AGE census boundary simulated)');
  } finally { await db.close(); }
}

async function main() {
  await extractionRejectionTests();
  await streamingEnumerationTests();
  await localAdmissionTests();
  await stagingParityTests();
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
  const extractor = createExtractor({ baseUrl: 'http://127.0.0.1:8081',
    runModelCall: async ({ priority, signal, request }, execute) => {
      assert.equal(priority, 'graph');
      return execute({ signal, request });
    },
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).pathname, '/v1/chat/completions');
      calls.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ model: 'frost-bg',
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(graph) } }] }) };
    } });
  await extractor(sources, new AbortController().signal);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'frost-bg');
  assert.equal(calls[0].id_slot, 1);
  assert.equal(calls[0].reasoning_effort, 'xhigh');
  assert.equal(calls[0].max_tokens, 1024);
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
  assert.equal(uncertain.review[0].reviewer, 'hearth');
  assert.equal(uncertain.review[0].reason, 'below_0.8');
  console.log('PASS: exact dedup retains 20 distinct fixture persons; uncertain similarity goes to Hearth without merging');

  let started = false;
  const idle = { chat: false, voice: false, agent: false };
  let liveActivity = idle;
  const activity = { snapshot: async () => liveActivity };
  await whileIdle(activity, async signal => {
    started = true;
    liveActivity = { ...idle, chat: true };
    assert.equal(signal.aborted, false, 'a live turn must not abort an admitted call');
  });
  assert.ok(started);
  await assert.rejects(whileIdle(activity, () => assert.fail('next call must wait')), /paused/);
  liveActivity = idle;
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
  console.log('PASS: injected activity holds the next call without aborting active work; unknown activity refuses admission (offline control, not live acceptance)');

  let state = { ...idle, idleSinceMs: 1 }, unavailable = false, polls = 0;
  let observedLive;
  const liveObserved = new Promise(resolve => { observedLive = resolve; });
  const poller = createGraphActivityPoller({ url: 'http://127.0.0.1:3000/api/frost/activity',
    headers: () => ({ Cookie: 'fixture-only-not-a-real-session' }),
    timers: { setInterval: () => ({ unref() {} }), clearInterval() {} },
    fetchImpl: async (url, options) => {
      polls++;
      assert.equal(url.hostname, '127.0.0.1');
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      if (unavailable) throw new Error('simulated unavailable endpoint');
      if (state.chat) observedLive();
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
  const pending = pollingWorker.batch({ daytimeSample: true });
  await liveObserved;
  assert.equal(extracted.length, 1, 'active turn must pause before the next item');
  await assert.rejects(pollingWorker.batch({ daytimeSample: true }), /already running/);
  assert.equal(extracted.length, 1, 'active turn must not admit another batch');
  state = { ...idle, idleSinceMs: 2 };
  const resumed = await pending;
  assert.equal(resumed.sources, 20);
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
  await retainedSourceTests();
}

main().catch(error => { console.error(error); process.exitCode = 1; });
