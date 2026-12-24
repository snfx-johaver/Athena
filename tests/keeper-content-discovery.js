'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { PGlite } = require('@electric-sql/pglite');
const { applyKeeperMigration } = require('../migrate/keeperMigration');
const { createCommunicationCorpusRepository } = require('../lib/communicationCorpusRepository');
const { createKeeperContentDiscovery, candidateInput, claimKey, episodeGroups, consolidateRecentContent,
  MANUAL_NATIVE_TIMEOUT_MS } = require('../lib/keeperContentDiscovery');
const { contribution, potentialKnowledge, liveContent, contentVisibility } = require('../lib/keeperContentSources');
const { communicationGraph, reconcileSource, reconcileCommunicationIdentities, retireLegacyParticipation } = require('../lib/keeperAthenaEnrichment');
const { projectionRelevance } = require('../lib/keeperExtensions');
const { graphReadMockControls } = require('./helpers/keeper-graph-read-controls');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { createArchitectureConfig } = require('../lib/architecture/config');
const { visibleStatement } = require('../lib/keeperGraphVisibility');
const { keeperLockTrace, keeperDiagnosticCode } = require('../lib/keeperLockDiagnostics');
const { buildNativeContentDiscovery, nativeContentDiscoveryMessage, buildNativeMemoryReview,
  nativeMemoryReviewMessage } = require('../integrations/openclaw/frost-core/automations.cjs');

async function main() {
  const diagnosticEvents = [];
  const trace = keeperLockTrace(event => diagnosticEvents.push(event), 'lease_acquire', { processID: 1 }, randomUUID());
  trace.emit('transaction_start', { lock_timeout_ms: 250 });
  trace.start();
  trace.acquired();
  trace.commitStart();
  trace.committed();
  trace.finalize();
  assert.equal(diagnosticEvents.length, 0, 'successful transactions do not emit diagnostics');
  assert.equal(keeperDiagnosticCode({ code: 'private-value' }), 'unknown');
  assert.equal(keeperDiagnosticCode({ code: '55P03' }), '55P03');
  let reportingFailures = 0;
  const originalConsoleError = console.error;
  try {
    console.error = message => { if (message === 'Keeper diagnostic reporting failed') reportingFailures++; };
    const failingTrace = keeperLockTrace(() => Promise.reject(new Error('planted')), 'lease_cleanup', { processID: 2 });
    failingTrace.emit('transaction_start');
    failingTrace.start();
    failingTrace.failed({ code: '55P03' });
    failingTrace.emit('transaction_rollback');
    failingTrace.finalize();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reportingFailures, 1, 'a rejected asynchronous reporter is observed without changing transaction flow');
  } finally { console.error = originalConsoleError; }
  assert(MANUAL_NATIVE_TIMEOUT_MS > 120000 && MANUAL_NATIVE_TIMEOUT_MS < 15 * 60 * 1000,
    'manual native budget exceeds the exhausted run budget but remains within the lease');
  const db = new PGlite();
  await db.waitReady;
  const query = (sql, params) => params === undefined ? db.exec(sql).then(rows => rows.at(-1)) : db.query(sql, params);
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const owner = 'private', corpusOwner = 'communication:deployment', errors = [];
  let busy = false, semanticAvailable = true, semanticEngine = 'pgvector', discoverySettings = { backgroundAI: 'auto' };
  let afterSemanticSearch = () => {};
  const existing = [];
  let binding = { agentId: 'keeper', sessionKey: 'fixture', runId: randomUUID() };
  const extensions = {
    search: async (_owner, input) => {
      if (!semanticAvailable) throw new Error('fixture embedding provider unavailable');
      const results = (await query("SELECT id AS entity_id FROM keeper.entities WHERE owner=$1 AND name IN ('Project Beacon','Relay') LIMIT 3", [owner])).rows;
      afterSemanticSearch();
      return { engine: semanticEngine, results: results.map(row => ({ ...row,
        similarity: input.query === 'Beacon Workspace' && row.entity_id === existing[0]?.id ? 0.95 : 0.1 })) };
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
    const forbiddenWhileOff = async () => { inertCalls++; throw new Error('Disabled work path must not be accessed'); };
    const inertDependencies = { pool: {
      query: sql => String(sql).includes('keeper.operations') ? Promise.resolve({ rows: [] }) : forbiddenWhileOff(),
      connect: forbiddenWhileOff,
    },
      extensions: { search: forbiddenWhileOff, index: forbiddenWhileOff },
      isInteractiveBusy: forbiddenWhileOff, onError: forbiddenWhileOff };
    for (const disabled of [{}, { backgroundAI: 'off' }, { enabled: false, backgroundAI: 'auto' }]) {
      const staged = createKeeperContentDiscovery({ ...inertDependencies, readSettings: () => disabled });
      if (disabled.enabled === false) assert.equal((await staged.prepare(owner)).status, 'disabled');
      assert.equal((await staged.next(owner, binding)).status, 'disabled');
      await assert.rejects(staged.complete(owner, binding, { lease_id: randomUUID(), candidates: [] }), /discovery disabled/);
    }
    assert.equal(inertCalls, 0, 'Off prevents native work; paused Discovery also prevents preparation');
    await applyKeeperMigration(pool);
    await corpus.ensureSchema();
    const rankingSql = await graphReadMockControls();
    await query('CREATE SCHEMA ag_catalog; CREATE DOMAIN ag_catalog.agtype AS jsonb;');
    const fields = ['id', 'name', 'type', 'stale', 'source_system', 'evidence_class', 'observed_at', 'created_at', 'projection_relevance', 'relevance_signals', 'native_id'];
    const fixtureSql = rankingSql
      .replace(/FROM ag_catalog\.cypher\('[^']+', \$eligible\$[\s\S]*?\$eligible\$, \$1::ag_catalog\.agtype\)\s+AS \([^)]*\)/,
        `FROM jsonb_to_recordset($1::jsonb->'nodes') AS fixture(${fields.map(field => field + ' jsonb').join(',')})`)
      .replace(/FROM ag_catalog\.cypher\('[^']+', \$degrees\$[\s\S]*?\$degrees\$, \$1::ag_catalog\.agtype\)\s+AS \([^)]*\)/,
        "FROM jsonb_to_recordset($1::jsonb->'degrees') AS fixture(native_id jsonb,degree jsonb)");
    assert(!fixtureSql.includes('ag_catalog.cypher'), 'both AGE inputs must be replaced, not the ranking logic');
    const anchors = [
      { id: 'project', type: 'project', native_id: 1, projection_relevance: 9 },
      { id: 'concept', type: 'concept', native_id: 2, projection_relevance: 8 },
      { id: 'infrastructure', type: 'service', native_id: 3, projection_relevance: 2 },
    ];
    const ranked = (await query(fixtureSql, [JSON.stringify({ nodes: anchors,
      degrees: [{ native_id: 1, degree: 0 }, { native_id: 2, degree: 1 }, { native_id: 3, degree: 10000 }] }), 3])).rows;
    assert.deepEqual(ranked.slice(0, 2).map(row => row.id), ['project', 'concept'],
      'actual PostgreSQL ranking favors evidence-rich anchors over a 10000-degree infrastructure hub');
    const identityOwner = 'communication:identity-fixture', identityKeeper = 'identity-keeper-fixture';
    const contactSource = randomUUID(), messageSource = randomUUID();
    for (const [id, type] of [[contactSource, 'contacts'], [messageSource, 'whatsapp']]) {
      await query(`INSERT INTO communication_sources(id,owner,account_id,source_type,provider,label,implementation,enabled,connected)
        VALUES($1,$2,$3,$3,'fixture',$3,'fixture',true,true)`, [id, identityOwner, type]);
    }
    for (const [key, phone] of [['unique', '+12025550111'], ['ambiguous-one', '+12025550112'], ['ambiguous-two', '+12025550112']]) {
      await corpus.upsert(identityOwner, contactSource, { externalId: key, subject: 'Same display name', text: 'contact',
        timestamp: '2026-01-01T00:00:00Z', participants: [{ identity: phone, role: 'identity' }] });
    }
    const workContactSource = randomUUID();
    await query(`INSERT INTO communication_sources(id,owner,account_id,source_type,provider,label,implementation,enabled,connected,config)
      VALUES($1,$2,'work-fixture','contacts','fixture','Work fixture','fixture',true,true,'{"trust_domain":"work"}')`,
    [workContactSource, identityOwner]);
    await corpus.upsert(identityOwner, workContactSource, { externalId: 'work-contact', text: 'contact', subject: 'Work fixture contact',
      timestamp: '2026-01-01T00:00:00Z', participants: [{ identity: '+12025550111', role: 'identity' }] });
    for (const [key, phone, metadata] of [['synthetic-duplicate', '+12025550111', { synthetic: true }],
      ['synthetic-only', '+12025550113', { synthetic: true }],
      ['excluded-only', '+12025550114', { knowledge_discovery_excluded: true }]]) {
      await corpus.upsert(identityOwner, contactSource, { externalId: key, subject: 'Unadmitted fixture', text: 'contact', metadata,
        timestamp: '2026-01-01T00:00:00Z', participants: [{ identity: phone, role: 'identity' }] });
    }
    const unadmittedContacts = ['+12025550113', '+12025550114'].map(identity => ({ participants: [{ identity }] }));
    await corpus.matchContacts(identityOwner, unadmittedContacts, { privateOnly: true });
    assert(unadmittedContacts.every(row => row.participants[0].contactMatch.status === 'UNMATCHED'),
      'synthetic and excluded contact rows cannot establish Keeper identities');
    await corpus.matchContacts(identityOwner, unadmittedContacts);
    assert(unadmittedContacts.every(row => row.participants[0].contactMatch.status === 'MATCHED'),
      'generic retained contact matching preserves its existing behavior');
    for (const phone of ['12025550111', '12025550112']) {
      await corpus.upsert(identityOwner, messageSource, { externalId: phone, text: 'Hi', timestamp: '2026-01-01T00:00:00Z',
        conversation: { externalId: phone, title: 'Fixture thread' },
        participants: [{ identity: phone + '@s.whatsapp.net', role: 'sender' }] });
    }
    const identities = await reconcileCommunicationIdentities(pool, identityKeeper, identityOwner);
    assert.equal(identities.evaluated, 2);
    assert.equal(identities.unique_matches, 1);
    assert.equal(identities.ambiguous_matches, 1);
    await reconcileCommunicationIdentities(pool, identityKeeper, identityOwner);
    assert.equal((await query("SELECT count(*)::int AS count FROM keeper.entities WHERE owner=$1 AND kind='person'", [identityKeeper])).rows[0].count, 1);
    await reconcileSource(pool, identityKeeper, 'communications',
      await communicationGraph(await pool.connect(), identityOwner, { keeperOwner: identityKeeper, minSupport: 1 }));
    const originalPerson = (await query("SELECT id FROM keeper.entities WHERE owner=$1 AND kind='person'", [identityKeeper])).rows[0].id;
    const participationBefore = (await query(`SELECT count(*)::int AS count FROM keeper.observations o JOIN keeper.revisions r
      ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
      WHERE o.owner=$1 AND o.predicate='participated_in' AND r.status='asserted'`, [identityKeeper])).rows[0].count;
    const originalEvidence = (await query('SELECT id FROM keeper.observations WHERE owner=$1 AND entity_id=$2', [identityKeeper, originalPerson])).rows.map(row => row.id);
    const canonicalPerson = await createKeeperRepository(pool).resolveEntity(identityKeeper, {
      kind: 'person', name: 'Same display name', observed_at: '2026-01-01T00:00:00Z',
      identities: [{ namespace: 'fixture-explicit', key: 'canonical-person' }], idempotency_key: 'fixture:canonical-person',
    });
    await corpus.link(identityOwner, ['+12025550111'], canonicalPerson.id, 'Fixture explicit retained-contact identity link');
    assert.equal((await reconcileCommunicationIdentities(pool, identityKeeper, identityOwner)).duplicate_people_reconciled, 1);
    assert.equal((await reconcileCommunicationIdentities(pool, identityKeeper, identityOwner)).duplicate_people_reconciled, 0);
    assert.equal((await query(`SELECT count(*)::int AS count FROM keeper.observations o JOIN keeper.revisions r
      ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
      WHERE o.owner=$1 AND o.predicate='participated_in' AND r.status='asserted'`, [identityKeeper])).rows[0].count, participationBefore,
      'participation relationships are redirected, not lost');
    assert.equal((await query(`SELECT count(*)::int AS count FROM keeper.observations o JOIN keeper.revisions r
      ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
      WHERE o.owner=$1 AND o.entity_id=$2 AND r.status='asserted'`, [identityKeeper, originalPerson])).rows[0].count, 0);
    assert.equal((await query(`SELECT count(*)::int AS count FROM keeper.revisions WHERE owner=$1
      AND observation_id=ANY($2::uuid[]) AND revision=1`, [identityKeeper, originalEvidence])).rows[0].count, originalEvidence.length,
      'proven duplicate retirement preserves every original evidence revision');
    await reconcileSource(pool, identityKeeper, 'communications', {
      nodes: [{ key: 'legacy:disconnected', name: 'Recurring participation', kind: 'concept', category: 'pattern' }], edges: [],
    });
    await query('UPDATE communication_sources SET connected=false WHERE owner=$1', [identityOwner]);
    assert.equal((await retireLegacyParticipation(pool, identityKeeper)).retired_observations, 1);
    assert.equal((await retireLegacyParticipation(pool, identityKeeper)).retired_observations, 0);
    assert.equal((await query(`SELECT count(*)::int AS count FROM keeper.observations o JOIN keeper.entities e ON e.owner=o.owner AND e.id=o.entity_id
      JOIN keeper.revisions r ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
      WHERE o.owner=$1 AND e.name='Recurring participation' AND r.status='asserted'`, [identityKeeper])).rows[0].count, 0);
    assert.equal((await query(`SELECT count(*)::int AS count FROM keeper.revisions r JOIN keeper.observations o
      ON o.owner=r.owner AND o.id=r.observation_id JOIN keeper.entities e ON e.owner=o.owner AND e.id=o.entity_id
      WHERE r.owner=$1 AND e.name='Recurring participation'`, [identityKeeper])).rows[0].count, 2,
      'legacy retirement retains the original evidence revision');
    const repository = createKeeperRepository(pool);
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
      assert.equal((await service.prepare(owner)).model_processing, 'disabled');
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
    const counterOwner = 'counter-fixture';
    await query('INSERT INTO keeper.owners(owner) VALUES($1)', [counterOwner]);
    const existingEndpoint = { kind: 'concept', existing_entity_id: randomUUID() };
    const counterCandidates = [
      { subject: existingEndpoint, object: null },
      { subject: { kind: 'project' }, object: existingEndpoint },
      { subject: existingEndpoint, object: existingEndpoint },
      { subject: { kind: 'person', existing_entity_id: randomUUID() }, object: null },
      { subject: existingEndpoint, object: null, promoted: false },
    ];
    for (const [index, record] of counterCandidates.entries()) await query(`INSERT INTO keeper.content_candidates
      (owner,id,claim_key,candidate,evidence,promoted) VALUES($1,$2,$3,$4::jsonb,'[]',$5)`,
    [counterOwner, randomUUID(), `counter:${index}`, JSON.stringify(record), record.promoted !== false]);
    await query(`INSERT INTO keeper.content_work(owner,source,record_id,source_version,source_at,state)
      VALUES($1,'document',$2,'fixture',now(),'low_value')`, [counterOwner, randomUUID()]);
    const counterStatus = await service.status(counterOwner);
    assert.equal(counterStatus.reinforcing_candidate_records, 3,
      'promoted candidate records count either existing non-person endpoint once, excluding people and unpromoted records');
    assert.equal(counterStatus.concept_support_records, 2, 'the legacy subject-only counter retains its API meaning');
    assert.equal(counterStatus.records_rejected_low_value, 1, 'low-value count is source work, not Keeper entities');
    const stored = (await query('SELECT candidate FROM keeper.content_candidates WHERE owner=$1', [owner])).rows;
    assert(stored.every(row => row.candidate.evidence.every(ref => ref.authority_scope === 'private')));
    const liveBefore = await contentVisibility(await pool.connect(), owner);
    assert(liveBefore.length > 0);
    const contentScope = { entityIds: [entities[0].id], observationIds: [relationship.id] };
    const scopedBefore = await contentVisibility(await pool.connect(), owner, corpusOwner, contentScope);
    const targetIds = [entities[0].id, relationship.id];
    assert.deepEqual(scopedBefore.filter(id => targetIds.includes(id)).sort(),
      liveBefore.filter(id => targetIds.includes(id)).sort(), 'scoped content preserves live entity and observation visibility');
    assert(scopedBefore.includes(relationship.id));
    await query('UPDATE communication_sources SET connected=false WHERE id=$1', [sources.contacts]);
    assert(!((await contentVisibility(await pool.connect(), owner, corpusOwner, contentScope)).includes(relationship.id)),
      'scoped content immediately withdraws revoked contact provenance');
    await query('UPDATE communication_sources SET connected=true WHERE id=$1', [sources.contacts]);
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
    assert.throws(() => candidateInput(commitmentInput, [{ ...userEvidence, content: commitment }], [person]), /resolved identity/);
    const namedCommitment = `${person.name} committed to deliver the supported work.`;
    assert.throws(() => candidateInput({ ...commitmentInput,
      evidence: [{ record_id: userEvidence.record_id, quote: namedCommitment }] },
    [{ ...userEvidence, content: namedCommitment }], [person]), /resolved identity/,
    'an exact display name is not stable evidence of person identity');
    assert.throws(() => candidateInput({ ...explicit, evidence: [{ record_id: ids.user, quote: 'fabricated exact support' }] },
      [{ ...userEvidence, content: sentence }], []), /quote/);
    assert.throws(() => candidateInput({ ...explicit, type: 'pattern' }, [{ ...userEvidence, content: sentence }], []), /three independent/);
    assert.equal(candidateInput({ ...explicit, uncertainty: 'Potentially another system' }, [{ ...userEvidence, content: sentence }], []).promoted, false);
    assert.equal(candidateInput({ ...explicit, contradiction_status: 'contradicts' }, [{ ...userEvidence, content: sentence }], []).promoted, false);
    const negated = 'Project Beacon no longer uses Relay for durable document delivery.';
    assert.equal(candidateInput({ ...explicit, evidence: [{ record_id: ids.user, quote: negated }] },
      [{ ...userEvidence, content: negated }], []).promoted, false, 'an exact negative quote never becomes a positive relationship');
    const inferred = candidateInput({ ...explicit, evidence_class: 'inferred',
      subject: { kind: 'project', label: 'Project Beacon', existing_entity_id: existing[0].id },
      object: { kind: 'service', label: 'Relay', existing_entity_id: existing[1].id } },
    [{ ...userEvidence, content: sentence }], existing.map(row => ({ ...row, name: row.name || (row.kind === 'project' ? 'Project Beacon' : 'Relay') })));
    assert.equal(inferred.promoted, true);
    assert.equal(inferred.evidence_class, 'inferred', 'reinforcement never changes inferred knowledge to observed fact');
    const aliasQuote = 'Beacon Workspace is a durable project for document delivery.';
    const aliasInput = { ...explicit, type: 'concept', label: 'Beacon Workspace project',
      subject: { kind: 'project', label: 'Beacon Workspace', existing_entity_id: existing[0].id }, object: null,
      evidence: [{ record_id: ids.user, quote: aliasQuote }], evidence_class: 'inferred' };
    const semanticOffer = { id: existing[0].id, name: 'Project Beacon', kind: 'project',
      semantic_labels: [{ label: 'beacon workspace', similarity: 0.95, ambiguous: false }] };
    const aliasCandidate = candidateInput(aliasInput, [{ ...userEvidence, content: aliasQuote }], [semanticOffer]);
    assert.equal(aliasCandidate.subject.canonical_entity_id, existing[0].id);
    assert.equal(aliasCandidate.promoted, true);
    assert.equal(candidateInput({ ...aliasInput, evidence_class: 'explicit' },
      [{ ...userEvidence, content: aliasQuote }], [semanticOffer]).evidence_class, 'inferred',
    'semantic equivalence remains inferred even when the source label is explicit');
    assert.throws(() => candidateInput({ ...aliasInput, subject: { ...aliasInput.subject, kind: 'person' } },
      [{ ...userEvidence, content: aliasQuote }], [{ ...semanticOffer, kind: 'person' }]), /exact evidenced candidate/,
    'vector similarity never establishes a person identity');
    const relevant = projectionRelevance({ kind: 'project', identity_count: 1, name: 'Beacon', source_system: 'athena:content',
      source_key: 'fixture', observed_at: new Date().toISOString(), evidence_class: 'inferred',
      evidence_metadata: { support_count: 4, provenance: [{ source: 'email' }, { source: 'document' }] } });
    const technical = projectionRelevance({ kind: 'service', name: 'Configured service', source_system: 'athena:configuration' });
    assert(relevant.score > technical.score);
    assert.equal(projectionRelevance({ kind: 'concept', category: 'communication_address', name: 'opaque' }).score, 0);
    const variants = [['Task.Started', 'Task.Completed'], ['task started', 'task inspected', 'task completed'],
      ['TASK_STARTED', 'TASK_COMPLETED']].map((stages, index) => ({
      id: randomUUID(), candidate: { subject: aliasCandidate.subject, stages: stages.map(type => ({ type })) },
      evidence: [{ source: 'document', record_id: String(index), source_at: `2026-02-0${index + 1}T00:00:00Z` }],
    }));
    assert.equal([...episodeGroups(variants).values()][0].length, 3, 'normalized stage order permits an optional stage without hard-coded synonyms');
    const reversed = { ...variants[2], candidate: { ...variants[2].candidate, stages: [{ type: 'task completed' }, { type: 'task started' }] } };
    assert.equal(episodeGroups([variants[0], reversed]).size, 2, 'stage order remains meaningful');
    const alternateBranch = variants.map((episode, index) => ({ ...episode, id: randomUUID(),
      candidate: { ...episode.candidate, stages: ['Task.Started', 'Task.Paused', 'Task.Abandoned'].map(type => ({ type })) },
      evidence: [{ source: 'document', record_id: `alternate:${index}`, source_at: `2026-02-0${index + 4}T00:00:00Z` }] }));
    const branches = episodeGroups([...variants, ...alternateBranch]);
    assert.deepEqual([...branches.values()].map(group => group.length), [3, 3],
      'incompatible branches with the same first stage each retain three independent episodes');
    assert.deepEqual([...branches.keys()], [...episodeGroups([...variants, ...alternateBranch]).keys()],
      'rerunning branch partitioning preserves candidate identities');
    assert.deepEqual([...branches.keys()], [...episodeGroups([...alternateBranch, ...variants].reverse()).keys()],
      'input ordering cannot swap independent process candidate identities');
    const semanticEvidence = ['initiated', 'finished'].map((type, index) => ({
      ...userEvidence, source: 'document', record_id: randomUUID(), evidence_class: 'documented',
      content: `Project Beacon task ${type} with explicit source evidence.`,
      source_at: `2026-02-06T0${index}:00:00Z`,
    }));
    const semanticEpisodeInput = { ...explicit, type: 'episode',
      subject: { kind: 'project', label: 'Project Beacon', existing_entity_id: existing[0].id }, object: null,
      label: 'Project Beacon semantic stage episode',
      evidence: semanticEvidence.map(row => ({ record_id: row.record_id, quote: row.content })),
      stages: semanticEvidence.map((row, index) => ({ type: index ? 'finished' : 'initiated',
        existing_stage_type: index ? 'Task.Completed' : 'Task.Started', record_id: row.record_id, at: row.source_at })),
    };
    const stageMatches = semanticEpisodeInput.stages.map(stage => ({
      source_type: stage.type, type: stage.existing_stage_type, similarity: 0.95,
    }));
    const semanticEpisode = candidateInput(semanticEpisodeInput, semanticEvidence, [semanticOffer], owner, stageMatches);
    assert.equal(semanticEpisode.evidence_class, 'inferred');
    assert.equal(semanticEpisode.stages[0].type, 'initiated', 'original stage quotation is preserved');
    assert.equal([...episodeGroups([...variants, { id: randomUUID(), candidate: semanticEpisode, evidence: semanticEpisode.evidence }]).values()][0].length, 4);
    assert.throws(() => candidateInput(semanticEpisodeInput, semanticEvidence, [semanticOffer], owner,
      stageMatches.map(match => ({ ...match, similarity: 0.2 }))), /semantic evidence/);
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
    assert.equal((await consolidateRecentContent(pool, owner, corpusOwner)).status, 'current');
    assert.equal((await consolidateRecentContent(pool, owner, corpusOwner)).status, 'not_due');
    assert.equal((await query("SELECT count(*)::int AS count FROM keeper.content_candidates WHERE owner=$1 AND candidate->>'type'='process'", [owner])).rows[0].count, 1,
      'weekly consolidation reuses the same process identity');
    const semanticBodies = [aliasQuote, 'Orion Spectrum is a different project for spectral measurement.',
      'Project Beacon uses Relay for quarterly delivery reports.',
      'Project Beacon uses Relay to archive verified releases.',
      'Project Beacon uses Relay for signed document delivery.'];
    for (const [index, body] of semanticBodies.entries()) {
      await query(`INSERT INTO knowledge_documents(id,source_system,source_key,content,title,trust_domain,source_updated_at,updated_at)
        VALUES($1,'openclaw',$2,$3,'Fixture semantic evidence','private',$4,$4)`,
      [randomUUID(), `semantic:${index}`, body, `2026-03-0${index + 1}T00:00:00Z`]);
    }
    assert.equal((await service.prepare(owner)).evaluated, 5);
    for (;;) {
      const batch = await service.next(owner, binding);
      if (batch.status === 'idle') break;
      const candidates = batch.records.map(row => {
        if (row.content === aliasQuote) return { ...aliasInput, subject: { kind: 'project', label: 'Beacon Workspace' },
          evidence: [{ record_id: row.record_id, quote: aliasQuote }] };
        if (row.content.includes('Orion Spectrum')) return { ...candidate(row), type: 'concept',
          subject: { kind: 'concept', label: 'Orion Spectrum' }, object: null, label: 'Orion Spectrum measurement concept',
          evidence: [{ record_id: row.record_id, quote: row.content }] };
        return candidate(row, {
          subject: { kind: 'project', label: 'Project Beacon', existing_entity_id: existing[0].id },
          object: { kind: 'service', label: 'Relay', existing_entity_id: existing[1].id },
          evidence: [{ record_id: row.record_id, quote: row.content }],
        });
      });
      await service.complete(owner, binding, { lease_id: batch.lease_id, candidates });
      binding = { ...binding, runId: randomUUID() };
    }
    await query("UPDATE keeper.operations SET recorded_at=now()-interval '8 days' WHERE result->>'source_system'='athena:consolidation'");
    assert.equal((await consolidateRecentContent(pool, owner, corpusOwner)).semantic_review_source_work, 1,
      'weekly consolidation queues a bounded source-backed semantic review, not the whole corpus');
    const semanticReview = await service.next(owner, binding);
    assert(semanticReview.existing_entities.some(entity => entity.id === existing[0].id));
    afterSemanticSearch = () => { discoverySettings = { backgroundAI: 'off' }; afterSemanticSearch = () => {}; };
    await assert.rejects(service.complete(owner, binding, { lease_id: semanticReview.lease_id,
      candidates: [{ ...aliasInput, evidence: [{ record_id: semanticReview.records[0].record_id, quote: aliasQuote }] }] }), /discovery disabled/,
    'Off during label-specific semantic validation prevents promotion and preserves the lease');
    discoverySettings = { backgroundAI: 'auto' };
    await service.complete(owner, binding, { lease_id: semanticReview.lease_id,
      candidates: [{ ...aliasInput, evidence: [{ record_id: semanticReview.records[0].record_id, quote: aliasQuote }] }] });
    binding = { ...binding, runId: randomUUID() };
    assert.equal((await query("SELECT count(*)::int AS count FROM keeper.content_candidates WHERE owner=$1 AND candidate->>'semantic_review_pending'='true'", [owner])).rows[0].count, 0,
      'a resolved equivalence does not keep scheduling the old duplicate candidate');
    assert.equal((await query("SELECT count(*)::int AS count FROM keeper.entities WHERE owner=$1 AND name='Beacon Workspace'", [owner])).rows[0].count, 0,
      'label-specific pgvector evidence and model equivalence reinforce the existing project');
    assert.equal((await query("SELECT count(*)::int AS count FROM keeper.entities WHERE owner=$1 AND name='Orion Spectrum'", [owner])).rows[0].count, 1,
      'clearly different semantics create a separate concept');
    const typedPatterns = (await query("SELECT candidate FROM keeper.content_candidates WHERE owner=$1 AND candidate->>'type'='pattern'", [owner])).rows;
    assert.equal(typedPatterns.length, 1);
    assert.equal(typedPatterns[0].candidate.pattern_type, 'entity_relationship_recurrence');
    const conflictInput = { expected_revision: 0, entity_id: existing[0].id, target_id: existing[1].id,
      kind: 'relationship', predicate: 'depends_on', value: { evidence_class: 'confirmed' },
      source: { system: 'fixture', key: 'existing-dependency' }, observed_at: '2026-01-01T00:00:00Z',
      valid_from: '2026-01-01T00:00:00Z', idempotency_key: 'fixture:dependency' };
    const priorDependency = await repository.writeObservation(owner, conflictInput);
    const conflictBody = 'Project Beacon no longer depends on Relay for durable document delivery.';
    await query(`INSERT INTO knowledge_documents(id,source_system,source_key,content,title,trust_domain)
      VALUES($1,'openclaw','conflicting-dependency',$2,'Fixture contradiction','private')`, [randomUUID(), conflictBody]);
    await service.prepare(owner);
    const conflictBatch = await service.next(owner, binding);
    await service.complete(owner, binding, { lease_id: conflictBatch.lease_id, candidates: [candidate(conflictBatch.records[0], {
      subject: { kind: 'project', label: 'Project Beacon', existing_entity_id: existing[0].id },
      object: { kind: 'service', label: 'Relay', existing_entity_id: existing[1].id }, predicate: 'depends_on',
      label: 'Project Beacon no longer depends on Relay', evidence: [{ record_id: conflictBatch.records[0].record_id, quote: conflictBody }],
    })] });
    assert((await repository.listObservations(owner, { entity_id: existing[0].id })).some(row => row.id === priorDependency.id));
    const conflicting = (await query("SELECT candidate,promoted FROM keeper.content_candidates WHERE candidate->'conflicting_observation_ids' ? $1",
      [priorDependency.id])).rows[0];
    assert.equal(conflicting.promoted, false);
    assert.equal(conflicting.candidate.contradiction_status, 'possible');
    assert.equal(conflicting.candidate.evidence.length, 1, 'new conflicting evidence and the original observation both survive');
    await repository.writeObservation(owner, { ...conflictInput, id: priorDependency.id, expected_revision: 1,
      status: 'retracted', reason: 'Fixture complete', idempotency_key: 'fixture:dependency-retired' });
    binding = { ...binding, runId: randomUUID() };
    const changing = randomUUID();
    await query(`INSERT INTO knowledge_documents(id,source_system,source_key,content,title,trust_domain)
      VALUES($1,'openclaw','changing',$2,'Fixture changing source','private')`, [changing, sentence]);
    await service.prepare(owner);
    const stale = await service.next(owner, binding);
    assert.equal(stale.status, 'ready', `fresh source should yield a bounded lease: ${JSON.stringify(stale)}`);
    assert.match(stale.lease_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      `ready batch must carry its lease id: ${JSON.stringify(stale)}`);
    await query("UPDATE knowledge_documents SET content='Project Beacon deadline changed; source revision is now different.' WHERE id=$1", [changing]);
    await assert.rejects(service.complete(owner, binding, { lease_id: stale.lease_id, candidates: [] }), /source changed/);
    assert.equal((await service.prepare(owner)).evaluated, 1);
    binding = { ...binding, runId: randomUUID() };
    const changed = await service.next(owner, binding);
    assert.equal((await service.complete(owner, binding, { lease_id: changed.lease_id, candidates: [] })).no_useful_durable_knowledge, true);
    const reviewOwner = 'review-paging-fixture';
    const reviewSource = (await liveContent(pool, reviewOwner, corpusOwner))[0];
    await query('INSERT INTO keeper.owners(owner) VALUES($1)', [reviewOwner]);
    await query(`INSERT INTO keeper.content_candidates(owner,id,claim_key,candidate,evidence,promoted)
      SELECT $1,gen_random_uuid(),'review:'||i,'{"type":"concept"}',$2::jsonb,true FROM generate_series(1,201) i`,
    [reviewOwner, JSON.stringify([{ source: reviewSource.source, record_id: reviewSource.record_id, source_version: reviewSource.source_version }])]);
    const reviewWatermark = (await query(`SELECT recorded_at,id FROM keeper.content_candidates
      WHERE owner=$1 ORDER BY recorded_at DESC,id DESC LIMIT 1`, [reviewOwner])).rows[0];
    await query(`INSERT INTO keeper.operations(owner,idempotency_key,fingerprint,result,recorded_at)
      VALUES($1,'review-seed','fixture',$2::jsonb,now()-interval '8 days')`,
    [reviewOwner, JSON.stringify({ source_system: 'athena:consolidation', status: 'current',
      watermark: { at: reviewWatermark.recorded_at, id: reviewWatermark.id }, more: false })]);
    const firstReview = await consolidateRecentContent(pool, reviewOwner, corpusOwner);
    assert.equal(firstReview.evaluated, 0, 'review-only backlog is independent of new candidate paging');
    assert.equal(firstReview.reviewed_candidates, 200);
    assert.equal(firstReview.more, true);
    assert(firstReview.review_cursor);
    const finalReview = await consolidateRecentContent(pool, reviewOwner, corpusOwner);
    assert.equal(finalReview.status, 'current', 'remaining validity review resumes without waiting another week');
    assert.equal(finalReview.reviewed_candidates, 1);
    assert.equal(finalReview.review_cursor, null);
    assert.equal(finalReview.more, false);
    assert.equal((await consolidateRecentContent(pool, reviewOwner, corpusOwner)).status, 'not_due');
    await config.bindContentChats(false, 'alice');
    assert(!(await liveContent(await pool.connect(), owner, corpusOwner)).some(row => row.source === 'frost'));
    await query('UPDATE communication_sources SET connected=false WHERE owner=$1', [corpusOwner]);
    await query('DELETE FROM knowledge_documents');
    assert.deepEqual(await contentVisibility(await pool.connect(), owner), [], 'revoked evidence disappears before graph refresh');
    assert.deepEqual((await repository.listObservations(owner, { entity_id: entities[0].id }))
      .filter(row => row.source_system === 'athena:content'), []);
    assert(visibleStatement('MATCH (a:Entity)-[r:Relation]->(b:Entity) WHERE a.owner=$owner AND b.owner=$owner AND r.owner=$owner RETURN r')
      .includes('r.observation_id IN $visibleCommunicationIds'), 'content relationships between existing entities are also guarded');
    assert.equal(potentialKnowledge('Thanks, hello!'), false);
    assert(Buffer.byteLength(contribution('🚀'.repeat(2000), 'whatsapp')) <= 3000);
    const job = buildNativeContentDiscovery();
    assert.equal(job.enabled, false);
    assert(job.nativeArguments.includes('--agent') && job.nativeArguments.includes('main'));
    assert(!/qwen|llama|llama\//.test(job.nativeArguments.at(-1)));
    assert.equal(nativeContentDiscoveryMessage(), job.nativeArguments.at(-1), 'the existing scheduled prompt remains unchanged');
    assert.match(nativeContentDiscoveryMessage({ manual: true }), /explicitly requested/);
    assert.match(nativeContentDiscoveryMessage({ manual: true }), /invoke the matching function directly as tool\(arguments\)/);
    assert.match(nativeContentDiscoveryMessage({ manual: true }), /complete\(\{ lease_id, candidates \}\)/);
    assert.doesNotMatch(nativeContentDiscoveryMessage({ manual: true }), /prefer the policy default\/local model/i);
    const memoryReview = buildNativeMemoryReview();
    assert.equal(memoryReview.enabled, false);
    assert.deepEqual(memoryReview.schedule, { cron: '0 4 * * *', timeZone: 'UTC' });
    assert.deepEqual(memoryReview.nativeArguments.slice(0, 9), [
      'cron', 'add', '--agent', 'main', '--session', 'isolated',
      '--declaration-key', 'frost-short-term-memory-review', '--name',
    ]);
    assert(memoryReview.nativeArguments.includes('--disabled'));
    assert(memoryReview.nativeArguments.includes('--no-deliver'));
    const toolIndex = memoryReview.nativeArguments.indexOf('--tools');
    assert(toolIndex >= 0);
    assert.deepEqual(memoryReview.nativeArguments[toolIndex + 1].split(','), [
      'memory_search', 'memory_get', 'keeper_memory_review_propose', 'tool_search', 'dispatch_action',
    ]);
    assert.match(nativeMemoryReviewMessage(), /memory_search, memory_get and keeper_memory_review_propose/);
    assert.match(nativeMemoryReviewMessage(), /daily-note paths matching memory\/YYYY-MM-DD\*\.md/);
    assert.match(nativeMemoryReviewMessage(), /pending-review proposals only; it does not approve or promote them/);
    assert.match(nativeMemoryReviewMessage(), /Do not query session transcripts/);
    assert.throws(() => buildNativeMemoryReview({ cron: '0 4 * * *\n--run-now' }));
    assert.throws(() => buildNativeMemoryReview({ timeZone: 'not/a-timezone' }));
    const offRecord = randomUUID();
    await query(`INSERT INTO knowledge_documents(id,source_system,source_key,content,title,trust_domain)
      VALUES($1,'openclaw','paused-handoff',$2,'Fixture paused handoff','private')`, [offRecord, sentence]);
    const candidatesBeforeOff = (await service.status(owner)).candidates;
    for (const offSettings of [{}, { backgroundAI: 'off' }]) {
      const offService = createKeeperContentDiscovery({ pool, communicationOwner: corpusOwner,
        extensions: { search: forbiddenWhileOff, index: forbiddenWhileOff },
        readSettings: () => offSettings, onError: forbiddenWhileOff });
      const preparedOff = await offService.prepare(owner);
      assert.equal(preparedOff.status, 'current');
      assert.equal(preparedOff.model_processing, 'disabled');
      assert.equal(preparedOff.counts.background_ai, 'off');
      assert.equal((await offService.next(owner, binding)).status, 'disabled');
      await assert.rejects(offService.complete(owner, binding, { lease_id: randomUUID(), candidates: [] }), /discovery disabled/);
      assert.equal((await offService.status(owner)).candidates, candidatesBeforeOff);
    }
    const offWork = (await query('SELECT state,attempts,lease_id FROM keeper.content_work WHERE owner=$1 AND record_id=$2',
      [owner, offRecord])).rows[0];
    assert.equal(offWork.state, 'pending');
    assert.equal(offWork.attempts, 0);
    assert.equal(offWork.lease_id, null);
    assert.equal(inertCalls, 0, 'Off preparation never performs semantic indexing/retrieval or native handoff');
    for (let index = 0; index < 6; index++) {
      await query(`INSERT INTO knowledge_documents(id,source_system,source_key,content,title,trust_domain)
        VALUES($1,'openclaw',$2,$3,$2,'private')`, [randomUUID(), `manual-fixture-${index}`, sentence]);
    }
    discoverySettings = { backgroundAI: 'auto' };
    let unexpectedNativeCalls = 0;
    await assert.rejects(service.runManual(owner, async () => { unexpectedNativeCalls++; }), /Background AI Off/);
    assert.equal(unexpectedNativeCalls, 0, 'manual execution cannot be used to alter Auto behavior');
    discoverySettings = { backgroundAI: 'off' };
    assert.equal((await service.prepare(owner)).model_processing, 'disabled', 'manual source preparation stays deterministic while Off');
    const pluginFile = path.join(__dirname, '..', 'integrations', 'openclaw', 'snfx-keeper-native', 'index.mjs');
    const pluginSource = fs.readFileSync(pluginFile, 'utf8')
      .replace("import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';", 'const definePluginEntry = entry => entry;')
      .replace("'./board-tools.mjs'", JSON.stringify(pathToFileURL(path.join(path.dirname(pluginFile), 'board-tools.mjs')).href));
    const { createKeeperTools } = await import(`data:text/javascript;base64,${Buffer.from(pluginSource).toString('base64')}`);
    let manualRecords = [], manualQuote = '', manualExecutions = 0;
    const manualRun = await service.runManual(owner, async ({ runId, onLifecycleEvent }) => {
      manualExecutions++;
      const manualBinding = { agentId: 'keeper', sessionKey: 'fixture', runId };
      const batch = await service.next(owner, manualBinding);
      assert.equal(batch.status, 'ready', JSON.stringify({ batch, manual: await service.manualRun(owner, runId) }));
      assert(batch.records.length <= 4);
      assert.equal((await service.next(owner, { ...manualBinding, toolCallId: 'second-discovery-tool-call' })).status,
        'disabled', 'one manual native run cannot claim a second batch under a new tool binding');
      manualRecords = batch.records.map(({ source, record_id }) => ({ source, record_id }));
      await service.prepare(owner);
      assert.equal((await query("SELECT count(*)::int AS count FROM keeper.content_work WHERE owner=$1 AND lease_id=$2 AND state='leased'",
        [owner, batch.lease_id])).rows[0].count, batch.records.length, 'source refresh cannot revoke a live batch lease');
      const record = batch.records[0];
      manualQuote = record.content.slice(0, 100);
      const payload = { lease_id: batch.lease_id, candidates: [
        candidate(record, { evidence: [{ record_id: record.record_id, quote: manualQuote }],
          subject: { kind: 'project', label: 'Project Beacon', existing_entity_id: existing[0].id },
          object: { kind: 'service', label: 'Relay', existing_entity_id: existing[1].id } }),
      ] };
      const endpoint = 'https://snfx.invalid/api/frost/keeper-native';
      const sessionId = 'manual-binding-fixture';
      const context = { agentId: 'keeper', sessionKey: 'fixture', sessionId,
        assertInvocationCurrent() {}, getRuntimeConfig: () => ({ plugins: { entries: {
          'snfx-keeper-native': { enabled: true, config: { endpoint } },
        } } }) };
      let validatedPayload;
      const complete = createKeeperTools({ config: { endpoint }, context,
        fetchImpl: async (url, init) => {
          assert.equal(String(url), `${endpoint}/discovery/complete`);
          validatedPayload = JSON.parse(init.body);
          const result = await service.complete(owner, manualBinding, validatedPayload);
          return { ok: true, status: 200, text: async () => JSON.stringify(result) };
        } }).find(tool => tool.name === 'keeper_discovery_complete');
      const savedToken = globalThis.process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
      globalThis.process.env.SNFX_KNOWLEDGE_WRITE_TOKEN = 'w'.repeat(40);
      try {
        const handle = async input => {
          const bridged = JSON.parse(JSON.stringify(['complete', input]))[1] ?? {};
          const original = await complete.prepareBeforeToolCallParams(bridged, {
            toolCallId: 'complete-fixture', hookContext: { ...manualBinding, sessionId },
          });
          const final = complete.finalizeBeforeToolCallParams(original, original);
          return complete.execute('complete-fixture', final);
        };
        await assert.rejects(handle.call(payload), /Invalid Keeper write input/);
        assert.equal(validatedPayload, undefined, 'malformed invocation never reaches Keeper');
        const result = await handle(payload);
        assert.deepEqual(validatedPayload, payload, 'lease and candidates reach real Keeper validation');
        assert.equal(result.structuredContent.status, 'complete');
        const inFlight = await service.manualRun(owner, runId);
        assert.equal(inFlight.status, 'leased', 'a committed lease does not end the still-running native turn');
        assert.equal(inFlight.completion_outcome, 'committed');
        await assert.rejects(service.runManual(owner, async () => {}), /previous manual discovery run/);
      } finally {
        if (savedToken === undefined) delete globalThis.process.env.SNFX_KNOWLEDGE_WRITE_TOKEN;
        else globalThis.process.env.SNFX_KNOWLEDGE_WRITE_TOKEN = savedToken;
      }
      onLifecycleEvent({ code: 'native_model_selected', model: 'llama/fixture-policy-model' });
      return { ok: true, nativeSubmission: { runId, state: 'terminal' }, nativeTimings: { totalMs: 17 } };
    });
    assert.equal(manualRun.status, 'completed');
    assert.equal(manualExecutions, 1, 'one Admin action invokes one native-main turn');
    assert.equal(manualRun.agent_id, 'main');
    assert.equal(manualRun.background_ai, 'off');
    assert.equal(manualRun.model, 'llama/fixture-policy-model');
    assert.equal(manualRun.records_sent_to_model, null, 'offered records are not proof of model delivery');
    assert.equal(manualRun.model_responses, null, 'tool lifecycle events do not count model responses');
    assert.equal(manualRun.failure_counts_complete, false, 'native callbacks are not a complete audit');
    assert.equal(manualRun.elapsed_ms, 17);
    assert.equal(manualRun.failures, 0);
    assert(manualRun.receipt.evaluated > 0 && manualRun.receipt.evaluated <= 4);
    assert.equal(manualRun.receipt.candidates, 1);
    assert.equal(manualRun.candidate_records.length, 1);
    assert(manualRun.candidate_records[0].evidence.some(ref => manualRecords.some(record =>
      record.source === ref.source && record.record_id === ref.record_id)
      && ref.source_version && ref.quote_hash && ref.excerpt?.includes(manualQuote)),
    `manual candidates retain traceable source/version/evidence provenance: ${JSON.stringify({
      manualRecords, manualQuote, evidence: manualRun.candidate_records[0].evidence,
    })}`);
    assert.equal((await service.status(owner)).background_ai, 'off', 'manual execution leaves the saved Background AI setting Off');
    assert.equal((await service.next(owner, { agentId: 'keeper', sessionKey: 'fixture', runId: manualRun.run_id })).status,
      'disabled', 'a completed manual run cannot claim a second batch');
    assert((await service.status(owner)).pending_source_work > 0, 'the bounded run leaves remaining backlog untouched');
    assert.equal((await service.prepare(owner)).evaluated, 0, 'source-only preparation remains idempotent');
    const staleOwner = 'manual-stale-source-fixture';
    await query('INSERT INTO keeper.owners(owner) VALUES($1)', [staleOwner]);
    const staleIds = Array.from({ length: 5 }, () => randomUUID());
    for (let index = 0; index < staleIds.length; index++) {
      await query(`INSERT INTO knowledge_documents(id,source_system,source_key,content,title,trust_domain,metadata)
        VALUES($1,'openclaw',$2,$3,'Fixture','private',$4::jsonb)`,
      [staleIds[index], `stale-manual-${index}`, index === 2 ? 'Thanks!' : sentence,
        JSON.stringify(index === 3 ? { discovery: 'excluded' } : {})]);
      await query(`INSERT INTO keeper.content_work(owner,source,record_id,source_version,source_at,state,updated_at)
        VALUES($1,'document',$2,'obsolete',now(),'pending',now()+($3::int * interval '1 second'))`,
      [staleOwner, staleIds[index], index]);
    }
    const staleRun = await service.runManual(staleOwner, async ({ runId, onLifecycleEvent }) => {
      const staleBinding = { agentId: 'keeper', sessionKey: 'stale-fixture', runId };
      const batch = await service.next(staleOwner, staleBinding);
      assert.equal(batch.status, 'ready');
      assert.deepEqual(batch.records.map(record => record.record_id), staleIds.slice(0, 2));
      assert.equal((await query(`SELECT state FROM keeper.content_work WHERE owner=$1 AND record_id=$2`,
        [staleOwner, staleIds[4]])).rows[0].state, 'pending', 'the fifth source is not consumed');
      await service.complete(staleOwner, staleBinding, { lease_id: batch.lease_id, candidates: [] });
      for (let i = 0; i < 2; i++) onLifecycleEvent({ stage: 'tool', code: 'tool_failed', tool: 'exec',
        toolFailure: { code: 'internal_error', phase: 'guest', bridge_call_count: 0,
          reason: 'descriptor_method_not_available' } });
      return { ok: true, nativeSubmission: { state: 'terminal' }, nativeTimings: { totalMs: 17 } };
    });
    assert.equal(staleRun.records_offered, 2);
    assert.deepEqual(staleRun.rejected_before_ai, { source_unavailable: 1, low_value: 1, source_disabled: 0 });
    assert.equal(staleRun.receipt.evaluated, 2);
    assert.equal(staleRun.receipt.failures, undefined, 'completed lease receipt is separate from native tool failures');
    assert.equal(staleRun.failures, 2);
    assert.equal(staleRun.native_tool_failures.length, 2);
    assert.equal(staleRun.native_tool_failures[0].reason, 'descriptor_method_not_available');
    assert.equal(staleRun.native_code, 'internal_error');
    assert.equal(staleRun.native_code_source, 'tool');
    const unavailableWork = (await query(`SELECT state,result FROM keeper.content_work WHERE owner=$1 AND record_id=$2`,
      [staleOwner, staleIds[3]])).rows[0];
    assert.equal(unavailableWork.state, 'pending', 'an unadmitted source is not classified as low-value');
    assert.equal(unavailableWork.result.reason, 'source_unavailable');
    const revised = (await liveContent(pool, staleOwner, corpusOwner,
      'source=$3 AND record_id=$4', ['document', staleIds[0]]))[0];
    assert.equal((await query('SELECT source_version FROM keeper.content_work WHERE owner=$1 AND record_id=$2',
      [staleOwner, staleIds[0]])).rows[0].source_version, revised.source_version,
    'refreshed source retains its current canonical fingerprint');
    const emptyOwner = 'manual-unavailable-source-fixture';
    await query('INSERT INTO keeper.owners(owner) VALUES($1)', [emptyOwner]);
    await query(`INSERT INTO keeper.content_work(owner,source,record_id,source_version,source_at,state)
      VALUES($1,'document',$2,'obsolete',now(),'pending')`, [emptyOwner, staleIds[3]]);
    const emptyRun = await service.runManual(emptyOwner, async ({ runId }) => {
      const batch = await service.next(emptyOwner, { agentId: 'keeper', sessionKey: 'empty-fixture', runId });
      assert.deepEqual(batch, { status: 'idle', reason: 'no_eligible_work_in_batch' });
      return { ok: true, nativeSubmission: { state: 'terminal' } };
    });
    assert.equal(emptyRun.records_offered, 0);
    assert.equal(emptyRun.rejected_before_ai.source_unavailable, 1);
    assert.equal(emptyRun.receipt.no_useful_durable_knowledge, null);
    const zeroOwner = 'manual-terminal-zero-lease-fixture';
    await query('INSERT INTO keeper.owners(owner) VALUES($1)', [zeroOwner]);
    await query(`INSERT INTO keeper.content_work(owner,source,record_id,source_version,source_at,state)
      VALUES($1,'document',$2,'obsolete',now(),'pending')`, [zeroOwner, staleIds[0]]);
    let zeroBinding;
    const zeroRun = await service.runManual(zeroOwner, async ({ runId }) => {
      zeroBinding = { agentId: 'keeper', sessionKey: 'zero-fixture', runId };
      return { ok: true, nativeSubmission: { state: 'terminal' } };
    });
    assert.equal(zeroRun.status, 'uncertain');
    assert.equal(zeroRun.transaction_outcome, 'not_applicable');
    await assert.rejects(service.runManual(zeroOwner, async () => {}), /previous manual discovery run/);
    const zeroKey = `keeper-manual-discovery:${zeroRun.run_id}`;
    const setZero = result => query('UPDATE keeper.operations SET result=$3::jsonb WHERE owner=$1 AND idempotency_key=$2',
      [zeroOwner, zeroKey, JSON.stringify(result)]);
    for (const conflict of [
      { run_id: randomUUID() }, { agent_id: 'other' }, { background_ai: 'auto' },
      { native_state: 'submission_unknown' }, { completion_closed: false }, { finalization_state: 'running' },
      { transaction_outcome: 'uncertain' }, { completion_outcome: 'committed' },
      { records_leased: 1 }, { lease_id: randomUUID() },
      { receipt: { status: 'complete' } }, { submission_hash: 'conflict' }, { candidate_ids: [randomUUID()] },
      { candidate_ids: 'invalid' },
    ]) {
      await setZero({ ...zeroRun, ...conflict });
      assert.equal((await service.reconcileManualRun(zeroOwner, zeroRun.run_id)).status, 'uncertain',
        `conflicting ${Object.keys(conflict)[0]} must not admit another run`);
    }
    await setZero(zeroRun);
    const zeroReconciled = await service.reconcileManualRun(zeroOwner, zeroRun.run_id);
    assert.equal(zeroReconciled.status, 'failed');
    assert.equal(zeroReconciled.finalization_state, 'no_lease_reconciled');
    assert.equal(zeroReconciled.completion_outcome, 'not_confirmed');
    assert.equal((await service.next(zeroOwner, zeroBinding)).status, 'disabled');
    await assert.rejects(service.complete(zeroOwner, zeroBinding, { lease_id: randomUUID(), candidates: [] }));
    assert.equal((await query('SELECT state FROM keeper.content_work WHERE owner=$1', [zeroOwner])).rows[0].state, 'pending');
    assert.equal((await query('SELECT count(*)::int AS count FROM keeper.content_candidates WHERE owner=$1',
      [zeroOwner])).rows[0].count, 0);
    const abortOwner = 'manual-abort-before-commit-fixture';
    await query('INSERT INTO keeper.owners(owner) VALUES($1)', [abortOwner]);
    await query(`INSERT INTO keeper.content_work(owner,source,record_id,source_version,source_at,state)
      VALUES($1,'document',$2,'obsolete',now(),'pending')`, [abortOwner, staleIds[0]]);
    const controller = new AbortController();
    let remainingSettings = 0;
    const abortService = createKeeperContentDiscovery({ pool, extensions, communicationOwner: corpusOwner,
      readSettings: () => {
        if (remainingSettings && --remainingSettings === 0) controller.abort();
        return discoverySettings;
      }, isInteractiveBusy: async () => false, onError: (error, context) => errors.push(context),
      onDiagnostic: event => diagnosticEvents.push(event) });
    const aborted = await abortService.runManual(abortOwner, async ({ runId, onLifecycleEvent }) => {
      const currentBinding = { agentId: 'keeper', sessionKey: 'abort-fixture', runId };
      const batch = await abortService.next(abortOwner, currentBinding);
      remainingSettings = 3;
      await assert.rejects(abortService.complete(abortOwner, currentBinding,
        { lease_id: batch.lease_id, candidates: [candidate(batch.records[0])] },
        { signal: controller.signal }), /disconnected before commit/);
      onLifecycleEvent({ code: 'native_model_selected', model: 'llama/fixture-policy-model' });
      onLifecycleEvent({ stage: 'tool', code: 'tool_failed', tool: 'keeper_discovery_complete',
        toolFailure: { phase: 'execution', reason: 'aborted' } });
      return { ok: false, code: 'native_timeout', nativeSubmission: { state: 'submission_unknown' } };
    });
    assert.equal(aborted.status, 'uncertain');
    assert.equal(aborted.native_code, 'native_timeout');
    assert.equal(aborted.model, 'llama/fixture-policy-model');
    assert.equal(aborted.failures, 1);
    assert.equal(aborted.completion_outcome, 'failure_observed');
    const abortedDiagnostic = diagnosticEvents.find(event => event.operation === 'candidate_complete');
    assert.equal(abortedDiagnostic.transaction_outcome, 'rolled_back');
    assert.equal(abortedDiagnostic.callsite, 'before_commit');
    assert.equal(abortedDiagnostic.wait_ms, null);
    assert.equal(abortedDiagnostic.holder, 'UNKNOWN');
    assert.equal((await query('SELECT count(*)::int AS count FROM keeper.content_candidates WHERE owner=$1',
      [abortOwner])).rows[0].count, 0, 'abort before commit rolls back candidate persistence');
    assert.equal((await query('SELECT state FROM keeper.content_work WHERE owner=$1', [abortOwner])).rows[0].state,
      'leased', 'abort rolls back completion and preserves the lease');
    await assert.rejects(abortService.runManual(abortOwner, async () => {}), /previous manual discovery run/);
    await query("UPDATE keeper.content_work SET lease_until=now()-interval '1 second' WHERE owner=$1", [abortOwner]);
    const proof = { runId: aborted.run_id, sessionKey: 'abort-fixture', sessionId: 'physical',
      revision: 'revision', startedAt: Date.parse(aborted.started_at), endedAt: Date.now(), pid: 1 };
    const recover = (observe, expected) => abortService.recoverManualTimeout(abortOwner, aborted.run_id, observe, expected);
    await assert.rejects(recover(async () => ({ ...proof, sessionKey: 'foreign' })), /evidence did not match/);
    const preview = await recover(async () => proof);
    assert.deepEqual({ ...preview, fingerprint: null }, { run_id: aborted.run_id, released: 1,
      pending: 1, failed: 0, canonical_writes: 0, deletes: 0, fingerprint: null });
    await assert.rejects(recover(async () => ({ ...proof, revision: 'changed' }), preview.fingerprint), /preview changed/);
    assert.equal((await abortService.manualRun(abortOwner)).native_state, 'submission_unknown');
    const recovered = await recover(async () => proof, preview.fingerprint);
    assert.equal(recovered.native_state, 'terminal');
    assert.equal(recovered.native_terminal_evidence.source, 'native-session-timeout');
    assert.equal(recovered.status, 'failed');
    assert.equal(recovered.transaction_outcome, 'not_committed');
    assert.equal(recovered.lease_reconciliation.records.length, 1);
    assert.equal((await query('SELECT state FROM keeper.content_work WHERE owner=$1', [abortOwner])).rows[0].state, 'pending');
    assert.equal((await query('SELECT count(*)::int AS count FROM keeper.content_candidates WHERE owner=$1',
      [abortOwner])).rows[0].count, 0);

    const lateOwner = 'manual-committed-timeout-fixture';
    await query('INSERT INTO keeper.owners(owner) VALUES($1)', [lateOwner]);
    await query(`INSERT INTO keeper.content_work(owner,source,record_id,source_version,source_at,state)
      VALUES($1,'document',$2,'obsolete',now(),'pending')`, [lateOwner, staleIds[0]]);
    const lateController = new AbortController();
    let abortOnCommit = false;
    const racingPool = { ...pool, connect: async () => ({ release() {}, query: (sql, params) => {
      if (sql === 'COMMIT' && abortOnCommit) {
        abortOnCommit = false;
        lateController.abort();
      }
      return query(sql, params);
    } }) };
    const racingService = createKeeperContentDiscovery({ pool: racingPool, extensions, communicationOwner: corpusOwner,
      readSettings: () => discoverySettings, isInteractiveBusy: async () => false,
      onError: (error, context) => errors.push(context) });
    const late = await racingService.runManual(lateOwner, async ({ runId, onLifecycleEvent }) => {
      const currentBinding = { agentId: 'keeper', sessionKey: 'late-fixture', runId };
      const batch = await racingService.next(lateOwner, currentBinding);
      abortOnCommit = true;
      await racingService.complete(lateOwner, currentBinding,
        { lease_id: batch.lease_id, candidates: [candidate(batch.records[0])] }, { signal: lateController.signal });
      assert.equal(lateController.signal.aborted, true, 'disconnect races after the pre-commit check');
      onLifecycleEvent({ code: 'native_model_selected', model: 'llama/fixture-policy-model' });
      return { ok: false, code: 'native_timeout', nativeSubmission: { state: 'submission_unknown' } };
    });
    assert.equal(late.status, 'uncertain', 'a committed candidate does not turn a native timeout into success');
    assert.equal(late.completion_outcome, 'committed');
    assert.equal(late.receipt.candidates, 1);
    assert.equal(late.native_code, 'native_timeout');
    assert.equal(late.model, 'llama/fixture-policy-model');
    await assert.rejects(service.runManual(lateOwner, async () => {}), /previous manual discovery run/);
    const failureOwner = 'manual-native-failure-fixture';
    await query('INSERT INTO keeper.owners(owner) VALUES($1)', [failureOwner]);
    await query(`INSERT INTO keeper.content_work(owner,source,record_id,source_version,source_at,state)
      VALUES($1,'document',$2,'obsolete',now(),'pending')`, [failureOwner, staleIds[0]]);
    const failedRun = await service.runManual(failureOwner, async ({ runId, onLifecycleEvent }) => {
      const failedBinding = { agentId: 'keeper', sessionKey: 'failure-fixture', runId };
      assert.equal((await service.next(failureOwner, failedBinding)).status, 'ready');
      assert.equal((await service.next(failureOwner, { ...failedBinding, toolCallId: 'another-call' })).status, 'disabled');
      for (let i = 0; i < 2; i++) {
        onLifecycleEvent({ stage: 'tool', code: 'tool_failed', tool: 'keeper_discovery_complete',
          toolCallId: `child-${i}`, parentToolCallId: `exec-${i}`,
          toolFailure: { phase: 'input_validation', reason: 'invalid_keeper_write_input' } });
        onLifecycleEvent({ stage: 'tool', code: 'tool_failed', tool: 'exec', toolCallId: `exec-${i}`,
          toolFailure: { code: 'internal_error', phase: 'bridge', reason: 'invalid_keeper_write_input' } });
      }
      for (const reason of ['candidate_quote_not_evidenced', 'invalid_candidate_valid_from', 'candidate_requires_distinct_evidence', 'existing_entity_not_evidenced']) {
        onLifecycleEvent({ stage: 'tool', code: 'tool_failed', tool: 'keeper_discovery_complete',
          toolCallId: `child-${reason}`, parentToolCallId: `exec-${reason}`,
          toolFailure: { phase: 'validation', reason } });
        onLifecycleEvent({ stage: 'tool', code: 'tool_failed', tool: 'exec', toolCallId: `exec-${reason}`,
          toolFailure: { code: 'internal_error', phase: 'bridge', reason } });
      }
      onLifecycleEvent({ stage: 'tool', code: 'tool_failed', tool: 'keeper_discovery_complete',
        toolCallId: 'other-child', parentToolCallId: 'other-exec',
        toolFailure: { phase: 'input_validation', reason: 'invalid_keeper_write_input' } });
      onLifecycleEvent({ stage: 'tool', code: 'tool_failed', tool: 'exec', toolCallId: 'other-exec',
        toolFailure: { code: 'internal_error', phase: 'bridge' } });
      onLifecycleEvent({ stage: 'tool', code: 'tool_failed', tool: 'keeper_discovery_complete',
        toolCallId: 'mismatched-child', parentToolCallId: 'mismatched-exec',
        toolFailure: { phase: 'validation', reason: 'candidate_quote_not_evidenced' } });
      onLifecycleEvent({ stage: 'tool', code: 'tool_failed', tool: 'exec', toolCallId: 'mismatched-exec',
        toolFailure: { code: 'internal_error', phase: 'bridge', reason: 'invalid_candidate_valid_from' } });
      onLifecycleEvent({ stage: 'tool', code: 'tool_failed', tool: 'exec', toolCallId: 'unrelated',
        toolFailure: { code: 'internal_error', phase: 'guest' } });
      return { nativeSubmission: { state: 'terminal' } };
    });
    assert.equal(failedRun.status, 'uncertain', 'a failed terminal turn does not prove descendant quiescence');
    assert.equal(failedRun.completion_outcome, 'failure_observed');
    assert.equal(failedRun.failures, 11, 'only matching nested failures are deduplicated');
    assert.equal(failedRun.validation_failures, 9);
    assert.equal(failedRun.native_tool_failures.length, 11);
    assert.equal(failedRun.native_tool_failures[0].reason, 'invalid_keeper_write_input');
    assert.deepEqual(failedRun.native_tool_failures[0].wrapper,
      { code: 'internal_error', phase: 'bridge', reason: 'invalid_keeper_write_input' });
    for (const reason of ['candidate_quote_not_evidenced', 'invalid_candidate_valid_from', 'candidate_requires_distinct_evidence', 'existing_entity_not_evidenced']) {
      assert.equal(failedRun.native_tool_failures.filter(item => item.reason === reason
        && item.wrapper?.reason === reason).length, 1);
    }
    assert.equal(failedRun.native_code, 'internal_error');
    assert.equal(failedRun.native_code_source, 'tool');
    assert(!JSON.stringify(failedRun.native_tool_failures).includes('child-0'), 'correlation ids are not persisted');
    binding = { ...binding, runId: randomUUID() };
    discoverySettings = { backgroundAI: 'auto' };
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
