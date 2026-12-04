'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { applyKeeperMigration } = require('../migrate/keeperMigration');
const { createCommunicationCorpusRepository } = require('../lib/communicationCorpusRepository');
const { createKeeperContentDiscovery, candidateInput, claimKey } = require('../lib/keeperContentDiscovery');
const { contribution, potentialKnowledge, liveContent, contentVisibility } = require('../lib/keeperContentSources');
const { communicationGraph, reconcileSource } = require('../lib/keeperAthenaEnrichment');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { createArchitectureConfig } = require('../lib/architecture/config');
const { visibleStatement } = require('../lib/keeperGraphVisibility');
const { buildNativeContentDiscovery } = require('../integrations/openclaw/frost-core/automations.cjs');

async function main() {
  const db = new PGlite();
  await db.waitReady;
  const query = (sql, params) => params === undefined ? db.exec(sql).then(rows => rows.at(-1)) : db.query(sql, params);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const owner = 'private', corpusOwner = 'communication:deployment', errors = [];
  let busy = false, semanticAvailable = true, semanticEngine = 'pgvector', discoverySettings = { backgroundAI: 'auto' };
  let afterSemanticSearch = () => {};
  let binding = { agentId: 'main', sessionKey: 'fixture', runId: randomUUID() };
  const extensions = {
    search: async () => {
      if (!semanticAvailable) throw new Error('fixture embedding provider unavailable');
      const results = (await query("SELECT id AS entity_id FROM keeper.entities WHERE owner=$1 AND name IN ('Project Beacon','Relay') LIMIT 3", [owner])).rows;
      afterSemanticSearch();
      return { engine: semanticEngine, results };
    },
    index: async (_owner, input) => ({ indexed: input.observation_ids.length }),
  };
  const service = createKeeperContentDiscovery({ pool, extensions, communicationOwner: corpusOwner, readSettings: () => discoverySettings,
    isInteractiveBusy: async () => busy, onError: (error, context) => errors.push(context) });
  const corpus = createCommunicationCorpusRepository(pool);
  const ids = {}, sources = {};
  const sentence = 'Project Beacon uses Relay for durable document delivery.';
  function candidate(row, extra = {}) {
    return { type: 'relationship', subject: { kind: 'project', label: 'Project Beacon' },
      predicate: 'uses', object: { kind: 'service', label: 'Relay' }, label: 'Project Beacon uses Relay',
      evidence: [{ record_id: row.record_id, quote: sentence }], evidence_class: 'explicit',
      uncertainty: '', contradiction_status: 'none', ...extra };
  }
  try {
    let inertCalls = 0;
    const forbiddenWhileOff = async () => { inertCalls++; throw new Error('Off must not access the source/database/native/semantic work path'); };
    const inertDependencies = { pool: { query: forbiddenWhileOff, connect: forbiddenWhileOff },
      extensions: { search: forbiddenWhileOff, index: forbiddenWhileOff },
      isInteractiveBusy: forbiddenWhileOff, onError: forbiddenWhileOff };
    for (const disabled of [{}, { backgroundAI: 'off' }, { enabled: false, backgroundAI: 'auto' }]) {
      const staged = createKeeperContentDiscovery({ ...inertDependencies, readSettings: () => disabled });
      assert.equal((await staged.prepare(owner)).status, 'disabled');
      assert.equal((await staged.next(owner, binding)).status, 'disabled');
      await assert.rejects(staged.complete(owner, binding, { lease_id: randomUUID(), candidates: [] }), /discovery disabled/);
    }
    assert.equal(inertCalls, 0, 'missing/Off/paused settings produce no content work or identity/context growth');
    await applyKeeperMigration(pool);
    await corpus.ensureSchema();
    const repository = createKeeperRepository(pool);
    const existing = [];
    for (const [kind, name] of [['project', 'Project Beacon'], ['service', 'Relay']]) {
      existing.push(await repository.resolveEntity(owner, { kind, name, observed_at: '2026-01-01T00:00:00Z',
        identities: [{ namespace: 'fixture', key: name }], idempotency_key: 'fixture:' + name }));
    }
    await query(`CREATE TABLE knowledge_documents(id uuid PRIMARY KEY,source_system text,source_key text,content text,title text,
      source_hash text DEFAULT '',source_updated_at timestamptz,updated_at timestamptz DEFAULT now(),metadata jsonb DEFAULT '{}',
      trust_domain text,visibility text);
      CREATE TABLE frost_chat_conversations(id uuid PRIMARY KEY,owner text,title text,provider text);
      CREATE TABLE frost_chat_messages(id uuid PRIMARY KEY,conversation_id uuid,owner text,role text,content text,metadata jsonb DEFAULT '{}',created_at timestamptz DEFAULT now());
      CREATE TABLE instance_settings(scope text,setting_key text,value jsonb,PRIMARY KEY(scope,setting_key));`);
    const configRepository = {
      get: async () => (await query("SELECT value FROM instance_settings WHERE scope='system' AND setting_key='architecture'")).rows[0]?.value,
      setIfAbsent: async (_scope, _key, value) => query("INSERT INTO instance_settings VALUES('system','architecture',$1::jsonb) ON CONFLICT DO NOTHING", [JSON.stringify(value)]),
      set: async (_scope, _key, value) => query("UPDATE instance_settings SET value=$1::jsonb WHERE scope='system' AND setting_key='architecture'", [JSON.stringify(value)]),
    };
    const config = createArchitectureConfig(configRepository);
    await config.initialize();
    await config.bindContentChats(true, 'alice');
    await assert.rejects(config.bindContentChats(false, 'bob'), error => error.status === 409);
    for (const type of ['whatsapp', 'email', 'signal', 'contacts']) {
      sources[type] = randomUUID();
      await query(`INSERT INTO communication_sources(id,owner,account_id,source_type,provider,label,implementation,enabled,connected)
        VALUES($1,$2,$3,$3,'fixture',$3,'fixture',true,true)`, [sources[type], corpusOwner, type]);
    }
    for (const [type, body, day] of [['whatsapp', sentence, 1],
      ['email', sentence + '\n\nOn Monday wrote:\n> Obsolete quoted project marketing.', 2],
      ['signal', sentence, 3], ['whatsapp', 'Hi! Thanks, have a good day!', 4]]) {
      const result = await corpus.upsert(corpusOwner, sources[type], { externalId: randomUUID(), text: body,
        timestamp: `2026-01-0${day}T12:00:00Z`, retentionKnown: true, subject: 'Fixture content',
        conversation: { externalId: 'beacon-' + type, title: 'Fixture thread' },
        participants: [{ identity: '12025550123@s.whatsapp.net', role: 'sender', name: 'Untrusted alias' }] });
      ids[type + day] = result.id;
    }
    await corpus.upsert(corpusOwner, sources.contacts, { externalId: 'contact-1', text: 'contact',
      subject: 'Resolved Fixture', timestamp: '2026-01-01T12:00:00Z',
      participants: [{ identity: '+1 (202) 555-0123', role: 'identity' }] });
    const graph = await communicationGraph(await pool.connect(), corpusOwner, { minSupport: 1 });
    assert.equal(graph.nodes.filter(node => node.kind === 'person').length, 1, 'JID -> normalized phone -> one contact-backed person');
    assert(!graph.nodes.some(node => node.name === 'Untrusted alias'), 'display names are not identity proof');
    await reconcileSource(pool, owner, 'communications', graph);
    const chat = randomUUID();
    await query("INSERT INTO frost_chat_conversations VALUES($1,'alice','Fixture conversation','openclaw')", [chat]);
    ids.proposal = randomUUID();
    ids.user = randomUUID();
    await query(`INSERT INTO frost_chat_messages(id,conversation_id,owner,role,content,created_at)
      VALUES($1,$3,'alice','assistant',$4,'2026-01-04'),($2,$3,'alice','user',$4,'2026-01-05')`,
    [ids.proposal, ids.user, chat, sentence]);
    await query(`INSERT INTO frost_chat_messages(id,conversation_id,owner,role,content,metadata)
      VALUES($1,$2,'bob','user',$3,'{}'),($4,$2,'alice','user',$3,'{"synthetic":true}'),($5,$2,'alice','user',$3,'{"trust_domain":"work"}')`,
    [randomUUID(), chat, sentence, randomUUID(), randomUUID()]);
    ids.document = randomUUID();
    await query(`INSERT INTO knowledge_documents(id,source_system,source_key,content,title,trust_domain,source_updated_at)
      VALUES($1,'openclaw','fixture',$2,'Fixture document','private','2026-01-06'),
      ($3,'scout','work',$2,'Work document','work','2026-01-06')`, [ids.document, sentence, randomUUID()]);
    const prepared = await service.prepare(owner);
    assert.equal(prepared.evaluated, 7, 'only authorized retained non-synthetic sources are evaluated');
    assert.equal(prepared.rejected, 1);
    assert.equal((await service.prepare(owner)).evaluated, 0, 'unchanged records are not repeatedly evaluated');
    busy = true;
    assert.equal((await service.next(owner, binding)).reason, 'interactive_workload');
    busy = false;
    semanticAvailable = false;
    assert.equal((await service.next(owner, binding)).reason, 'semantic_matching_unavailable');
    assert.equal((await service.status(owner)).pending_candidates, 6, 'model/provider failure preserves the deterministic queue');
    semanticAvailable = true;
    assert.equal((await service.next(owner, binding)).reason, 'native_batch_finished', 'a failed run cannot claim another batch');
    binding = { ...binding, runId: randomUUID() };
    semanticEngine = 'unavailable';
    assert.equal((await service.next(owner, binding)).reason, 'semantic_matching_unavailable', 'success-shaped non-pgvector retrieval is rejected');
    semanticEngine = 'pgvector';
    binding = { ...binding, runId: randomUUID() };
    let completed = 0;
    for (;;) {
      const batch = await service.next(owner, binding);
      if (batch.status === 'idle') break;
      assert.equal(batch.status, 'ready');
      assert(batch.records.length <= 4);
      assert.equal((await service.next(owner, { ...binding, runId: randomUUID() })).reason, 'background_worker_active');
      const whatsapp = batch.records.find(row => row.source === 'whatsapp');
      if (whatsapp) assert.equal(whatsapp.people[0].name, 'Resolved Fixture', 'identity resolution precedes model evidence');
      const payload = { lease_id: batch.lease_id, candidates: batch.records.map(row => candidate(row, {
        subject: { kind: 'project', label: 'Project Beacon', existing_entity_id: existing[0].id },
        object: { kind: 'service', label: 'Relay', existing_entity_id: existing[1].id },
      })) };
      discoverySettings = { backgroundAI: 'off' };
      const beforePause = await query('SELECT count(*)::int AS count FROM keeper.content_candidates WHERE owner=$1', [owner]);
      assert.equal((await service.prepare(owner)).reason, 'background_ai_off');
      assert.equal((await service.next(owner, binding)).status, 'disabled');
      await assert.rejects(service.complete(owner, binding, payload), /discovery disabled/);
      assert.deepEqual(await query('SELECT count(*)::int AS count FROM keeper.content_candidates WHERE owner=$1', [owner]), beforePause,
        'Off during an active lease cannot promote knowledge; the receipt and lease remain untouched');
      discoverySettings = { backgroundAI: 'auto' };
      const receipt = await service.complete(owner, binding, payload);
      assert.equal(receipt.status, 'complete');
      assert.equal(receipt.semantic_index, 'indexed');
      assert.deepEqual(await service.complete(owner, binding, payload), receipt, 'exact lease replay is idempotent');
      assert.equal((await service.next(owner, binding)).reason, 'native_batch_finished', 'one native run cannot drain multiple batches');
      completed += receipt.evaluated;
      assert(!JSON.stringify(batch).includes('Obsolete quoted'), 'quoted mail history is not repeatedly analyzed');
      binding = { ...binding, runId: randomUUID() };
    }
    assert.equal(completed, 6);
    const entities = (await repository.listEntities(owner, { query: 'Project Beacon' })).filter(row => row.kind === 'project');
    assert.equal(entities.length, 1, 'cross-source evidence reinforces one project');
    const facts = await repository.listObservations(owner, { entity_id: entities[0].id });
    assert(facts.some(row => row.value.support_count >= 5), 'several source types reinforce one supported claim');
    const relationship = facts.find(row => row.predicate === 'uses');
    assert.equal((await repository.history(owner, relationship.id)).length, 1, 'superseded model-content evidence remains internal, not an authority workaround');
    await query('UPDATE communication_sources SET connected=false WHERE id=$1', [sources.contacts]);
    assert(!(await repository.listObservations(owner, { entity_id: entities[0].id })).some(row => row.id === relationship.id),
      'withdrawn contact identity proof invalidates content attribution even when messages are unchanged');
    await query('UPDATE communication_sources SET connected=true WHERE id=$1', [sources.contacts]);
    assert((await repository.listObservations(owner, { entity_id: entities[0].id })).some(row => row.id === relationship.id));
    const counts = await service.status(owner);
    assert.equal(counts.inferred_candidates, 1, 'assistant proposal cannot become a verified fact');
    assert.equal(counts.patterns, 0, 'copied claims reinforce knowledge but do not manufacture a recurring pattern');
    const stored = (await query('SELECT candidate FROM keeper.content_candidates WHERE owner=$1', [owner])).rows;
    assert(stored.every(row => row.candidate.evidence.every(ref => ref.authority_scope === 'private')));
    const liveBefore = await contentVisibility(await pool.connect(), owner);
    assert(liveBefore.length > 0);
    const userEvidence = (await liveContent(await pool.connect(), owner, corpusOwner, "record_id=$3", [ids.user]))[0];
    const explicit = candidate({ record_id: ids.user });
    const derived = candidateInput(explicit, [{ ...userEvidence, content: sentence }], []);
    assert.equal(derived.promoted, true);
    const unrelated = candidateInput(explicit, [{ ...userEvidence, content: sentence, conversation_id: randomUUID() }], []);
    assert.notEqual(claimKey(derived), claimKey(unrelated), 'matching labels alone do not merge projects across unrelated contexts');
    const person = { id: randomUUID(), name: 'Resolved Fixture', kind: 'person' };
    const commitment = 'I will deliver the Project Beacon document tomorrow.';
    const commitmentInput = candidate({ record_id: ids.user }, { type: 'commitment', label: 'Deliver the Project Beacon document',
      subject: { kind: 'person', label: person.name, existing_entity_id: person.id }, object: null,
      evidence: [{ record_id: ids.user, quote: commitment }] });
    assert.equal(candidateInput(commitmentInput, [{ ...userEvidence, content: commitment,
      people: [{ ...person, role: 'sender' }] }], [person]).promoted, true, 'first-person commitment uses the trusted sender, not name similarity');
    assert.throws(() => candidateInput(commitmentInput, [{ ...userEvidence, content: commitment }], [person]), /literally evidenced/);
    assert.throws(() => candidateInput({ ...explicit, evidence: [{ record_id: ids.user, quote: 'fabricated exact support' }] },
      [{ ...userEvidence, content: sentence }], []), /quote/);
    assert.throws(() => candidateInput({ ...explicit, type: 'pattern' }, [{ ...userEvidence, content: sentence }], []), /three independent/);
    assert.equal(candidateInput({ ...explicit, uncertainty: 'Potentially another system' }, [{ ...userEvidence, content: sentence }], []).promoted, false);
    assert.equal(candidateInput({ ...explicit, contradiction_status: 'contradicts' }, [{ ...userEvidence, content: sentence }], []).promoted, false);
    for (let episode = 1; episode <= 3; episode++) {
      for (const [type, hour] of [['started', 0], ['completed', episode]]) {
        await query(`INSERT INTO knowledge_documents(id,source_system,source_key,content,title,trust_domain,source_updated_at,updated_at)
          VALUES($1,'openclaw',$2,$3,'Fixture episode','private',$4,$4)`,
        [randomUUID(), `episode:${episode}:${type}`, `Project Beacon process ${type} with an explicitly recorded stage.`,
          `2026-02-0${episode}T0${hour}:00:00Z`]);
      }
    }
    assert.equal((await service.prepare(owner)).evaluated, 6);
    await query("UPDATE keeper.content_work SET updated_at=source_at WHERE owner=$1 AND state='pending'", [owner]);
    for (;;) {
      const batch = await service.next(owner, binding);
      if (batch.status === 'idle') break;
      const pairs = new Map();
      for (const row of batch.records) {
        const key = row.source_at.slice(0, 10);
        if (!pairs.has(key)) pairs.set(key, []);
        pairs.get(key).push(row);
      }
      const candidates = [...pairs].map(([day, rows]) => {
        assert.equal(rows.length, 2, 'fixture episode is fully represented in the bounded batch');
        rows.sort((a, b) => a.source_at.localeCompare(b.source_at));
        return { ...candidate(rows[0]), type: 'episode', subject: { kind: 'project', label: 'Project Beacon',
          existing_entity_id: existing[0].id }, object: null, label: `Project Beacon process episode ${day}`,
        evidence: rows.map(row => ({ record_id: row.record_id, quote: row.content })),
        stages: rows.map(row => ({ type: row.content.includes('started') ? 'started' : 'completed',
          record_id: row.record_id, at: row.source_at })) };
      });
      await service.complete(owner, binding, { lease_id: batch.lease_id, candidates });
      binding = { ...binding, runId: randomUUID() };
    }
    const process = (await query("SELECT candidate,promoted FROM keeper.content_candidates WHERE candidate->>'type'='process'")).rows;
    assert.equal(process.length, 1, 'three disjoint explicit episodes form one process candidate');
    assert.equal(process[0].promoted, false);
    assert.deepEqual(process[0].candidate.durations_ms.toSorted(), [3600000, 7200000, 10800000].toSorted());
    const changing = randomUUID();
    await query(`INSERT INTO knowledge_documents(id,source_system,source_key,content,title,trust_domain)
      VALUES($1,'openclaw','changing',$2,'Fixture changing source','private')`, [changing, sentence]);
    await service.prepare(owner);
    const stale = await service.next(owner, binding);
    await query("UPDATE knowledge_documents SET content='Project Beacon deadline changed; source revision is now different.' WHERE id=$1", [changing]);
    await assert.rejects(service.complete(owner, binding, { lease_id: stale.lease_id, candidates: [] }), /source changed/);
    assert.equal((await service.prepare(owner)).evaluated, 1);
    binding = { ...binding, runId: randomUUID() };
    const changed = await service.next(owner, binding);
    assert.equal((await service.complete(owner, binding, { lease_id: changed.lease_id, candidates: [] })).no_useful_durable_knowledge, true);
    await config.bindContentChats(false, 'alice');
    assert(!(await liveContent(await pool.connect(), owner, corpusOwner)).some(row => row.source === 'frost'));
    await query('UPDATE communication_sources SET connected=false WHERE owner=$1', [corpusOwner]);
    await query('DELETE FROM knowledge_documents');
    assert.deepEqual(await contentVisibility(await pool.connect(), owner), [], 'revoked evidence disappears before graph refresh');
    assert.deepEqual(await repository.listObservations(owner, { entity_id: entities[0].id }), []);
    assert(visibleStatement('MATCH (a:Entity)-[r:Relation]->(b:Entity) WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner RETURN r')
      .includes('r.observation_id IN $visibleCommunicationIds'), 'content relationships between existing entities are also guarded');
    assert.equal(potentialKnowledge('Thanks, hello!'), false);
    assert(Buffer.byteLength(contribution('🚀'.repeat(2000), 'whatsapp')) <= 3000);
    const job = buildNativeContentDiscovery();
    assert.equal(job.enabled, false);
    assert(job.nativeArguments.includes('--agent') && job.nativeArguments.includes('main'));
    assert(!/qwen|llama|ollama\//.test(job.nativeArguments.at(-1)));
    await query(`INSERT INTO knowledge_documents(id,source_system,source_key,content,title,trust_domain)
      VALUES($1,'openclaw','paused-handoff',$2,'Fixture paused handoff','private')`, [randomUUID(), sentence]);
    assert.equal((await service.prepare(owner)).evaluated, 1);
    binding = { ...binding, runId: randomUUID() };
    afterSemanticSearch = () => { discoverySettings = { backgroundAI: 'off' }; };
    const pausedHandoff = await service.next(owner, binding);
    assert.equal(pausedHandoff.status, 'disabled', 'turning Off during matching blocks content handoff');
    assert.equal(pausedHandoff.records, undefined);
    assert.equal((await service.next(owner, binding)).status, 'disabled');
    assert.equal(errors.length, 2);
    console.log('Content discovery: retained WhatsApp/email/Signal, owner-bound Frost, private documents, exact contact resolution, low-value rejection, bounded pgvector/native handoff, reinforcement, meaningful recurrence, idempotency, inference and live authority controls passed.');
  } finally { await db.close(); }
}

main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
