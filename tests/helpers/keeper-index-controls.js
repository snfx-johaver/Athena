'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { createKeeperExtensions, revisionContent, INDEX_BUDGET_MS } = require('../../lib/keeperExtensions');
const { fingerprint } = require('../../lib/keeperKnowledge');
const { keeperEmbeddingTarget, activeKeeperEmbeddingTarget } = require('../../lib/keeperEmbeddingTarget');

async function keeperIndexControls(pool) {
  const refusal = spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'keeper-embedding-stage.js')], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(refusal.status, 1, 'staging without explicit target and confirmation must fail');
  assert.match(refusal.stderr, /STAGE_CONFIG_REQUIRED/);
  // Exercise real selection/transaction SQL with JSON vectors, not pgvector acceptance.
  await pool.query(`CREATE TABLE keeper.revision_embeddings (
    owner text, observation_id uuid, revision integer, embedding jsonb,
    embedding_model text, embedding_dimensions integer, content_sha256 text,
    PRIMARY KEY(owner,observation_id,revision,embedding_model,embedding_dimensions),
    FOREIGN KEY(owner,observation_id,revision) REFERENCES keeper.revisions(owner,observation_id,revision))`);
  const owner = 'index-controls-' + randomUUID();
  const subject = randomUUID(), hidden = randomUUID();
  await pool.query('INSERT INTO keeper.owners(owner) VALUES($1)', [owner]);
  for (const id of [subject, hidden]) {
    await pool.query("INSERT INTO keeper.entities(owner,id,kind,name) VALUES($1,$2,'service','Index fixture')", [owner, id]);
  }
  await pool.query(`INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at)
    VALUES($1,'athena:content','hidden-index-fixture',$2,now())`, [owner, hidden]);
  let onQuery = () => {}, simulateSearch = false;
  const query = async (sql, params) => {
    await onQuery(sql, params);
    if (sql.includes('FROM pg_extension')) return { rows: [{ extname: 'vector', nspname: 'public' }] };
    if (sql.includes('OPERATOR(public.<=>)')) {
      if (!simulateSearch) return { rows: [] };
      sql = sql.replaceAll('e.embedding OPERATOR(public.<=>) $4::public.vector',
        '((e.embedding->>0)::double precision + 0 * jsonb_array_length($4::jsonb))');
    }
    if (sql.includes('INSERT INTO keeper.revision_embeddings')) {
      assert(sql.includes('$4::public.vector'), 'the canonical indexer owns vector writes');
      sql = sql.replace('$4::public.vector', '$4::jsonb');
    }
    return pool.query(sql, params);
  };
  const instrumented = { query, connect: async () => ({ query, release() {} }) };
  let config = { baseUrl: 'http://fixture.invalid', model: 'index-fixture', dimensions: 3 };
  let calls = 0, onEmbed = async () => {};
  const service = createKeeperExtensions(instrumented, {
    embeddingConfig: () => config,
    generateEmbedding: async (content, resolved) => {
      calls++;
      await onEmbed(content.startsWith('{') ? JSON.parse(content) : content);
      return Array(resolved.dimensions).fill(1);
    },
  });
  async function observation({ entity = subject, target = null, status = 'asserted', source = 'fixture', validity = 'current' } = {}) {
    const id = randomUUID();
    await pool.query(`INSERT INTO keeper.observations(owner,id,entity_id,predicate,kind,target_id,revision)
      VALUES($1,$2,$3,$6,$4,$5,1)`, [owner, id, entity, target ? 'relationship' : 'fact', target,
      target ? 'depends_on' : 'index_fixture']);
    await pool.query(`INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,source_system,source_key,observed_at,valid_from,valid_until)
      VALUES($1,$2,1,'"fixture"',$3,$4,'fixture',now(),$5,$6)`, [owner, id, status, source,
      new Date(Date.now() + (validity === 'future' ? 86400000 : -86400000)).toISOString(),
      validity === 'expired' ? new Date(Date.now() - 1000).toISOString() : null]);
    return id;
  }
  async function revision(id, status = 'asserted') {
    await pool.query(`INSERT INTO keeper.revisions(owner,observation_id,revision,value,status,reason,source_system,source_key,observed_at,valid_from)
      SELECT owner,observation_id,revision+1,value,$3,'fixture correction',source_system,source_key,observed_at,valid_from
      FROM keeper.revisions WHERE owner=$1 AND observation_id=$2
      ORDER BY revision DESC LIMIT 1`, [owner, id, status]);
    await pool.query('UPDATE keeper.observations SET revision=revision+1 WHERE owner=$1 AND id=$2', [owner, id]);
  }
  async function reset() {
    await pool.query('DELETE FROM keeper.revision_embeddings WHERE owner=$1', [owner]);
    await pool.query("UPDATE keeper.revisions SET status='retracted' WHERE owner=$1", [owner]);
    calls = 0;
    onEmbed = async () => {};
    onQuery = () => {};
  }
  try {
    for (const limit of [0, 51, 1.5, '5']) {
      await assert.rejects(service.reconcileIndex(owner, { limit }), /limit/);
    }
    const eligible = [];
    for (let i = 0; i < 62; i++) eligible.push(await observation());
    for (const options of [{ status: 'retracted' }, { validity: 'expired' }, { validity: 'future' },
      { entity: hidden }, { target: hidden }, { source: 'athena:content' }]) {
      await observation(options);
    }
    assert.equal((await service.reconcileIndex(owner + '-foreign')).indexed.length, 0);
    const busy = await service.reconcileIndex(owner, { isInteractiveBusy: () => true });
    assert.equal(busy.deferred, 'interactive_busy');
    assert.equal(calls, 0);
    assert.equal((await service.reconcileIndex(owner)).indexed.length, 10, 'default batch is small');
    assert.equal((await service.reconcileIndex(owner, { limit: 50 })).indexed.length, 50,
      'an explicit maximum-sized batch never drains the unbounded backlog');
    assert.equal((await service.reconcileIndex(owner)).indexed.length, 2,
      'only current, active, owner-visible assertions are eligible; prior current receipts are skipped');
    assert.equal((await service.reconcileIndex(owner)).indexed.length, 0);
    assert.equal(calls, 62, 'a completed current-revision pass issues no more provider requests');
    const rows = await pool.query(`SELECT o.*,r.* FROM keeper.observations o JOIN keeper.revisions r
      ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision WHERE o.owner=$1 AND o.id=$2`, [owner, eligible[0]]);
    const stored = await pool.query('SELECT content_sha256 FROM keeper.revision_embeddings WHERE owner=$1 AND observation_id=$2', [owner, eligible[0]]);
    assert.equal(stored.rows[0].content_sha256, fingerprint(revisionContent(rows.rows[0])));
    await revision(eligible[0]);
    assert.equal((await service.reconcileIndex(owner)).indexed[0].revision, 2, 'historical rows do not cover a new head');
    await revision(eligible[0], 'retracted');
    assert.equal((await service.reconcileIndex(owner)).indexed.length, 0);
    config = { ...config, model: 'changed-model' };
    assert.equal((await service.reconcileIndex(owner, { limit: 1 })).indexed.length, 1);
    config = { ...config, dimensions: 4 };
    assert.equal((await service.reconcileIndex(owner, { limit: 1 })).indexed.length, 1);

    await reset();
    await observation();
    await observation();
    onEmbed = async () => { if (calls === 2) throw new Error('planted provider failure'); };
    await assert.rejects(service.reconcileIndex(owner), error =>
      error.message === 'planted provider failure' && error.indexedCount === 1);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM keeper.revision_embeddings WHERE owner=$1', [owner])).rows[0].n, 1,
      'one failed provider request preserves previously committed progress');
    onEmbed = async () => {};
    assert.equal((await service.reconcileIndex(owner)).indexed.length, 1, 'retry indexes only the failed remainder');
    assert.equal((await service.reconcileIndex(owner)).indexed.length, 0);

    await reset();
    await observation();
    await observation();
    const contention = Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
    onQuery = sql => {
      if (calls === 2 && sql === 'SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE') throw contention;
    };
    await assert.rejects(service.reconcileIndex(owner), error =>
      error === contention && error.code === '55P03' && error.indexedCount === 1,
    'owner-lock contention must surface unchanged with previously committed progress');
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM keeper.revision_embeddings WHERE owner=$1', [owner])).rows[0].n, 1);
    onQuery = () => {};
    assert.equal((await service.reconcileIndex(owner)).indexed.length, 1,
      'the contended assertion remains eligible next cycle; it is not skipped as bad data');

    await reset();
    await observation();
    await observation();
    const interrupted = await service.reconcileIndex(owner, { isInteractiveBusy: () => calls > 0 });
    assert.equal(interrupted.indexed.length, 1);
    assert.equal(interrupted.deferred, 'interactive_busy', 'interactive arrival defers the next provider call');
    await reset();
    await observation();
    await observation();
    const now = Date.now;
    let elapsed = 0;
    Date.now = () => now() + elapsed;
    onEmbed = async () => { elapsed += INDEX_BUDGET_MS; };
    try {
      const bounded = await service.reconcileIndex(owner);
      assert.equal(bounded.indexed.length, 1);
      assert.equal(bounded.deferred, 'time_budget');
    } finally { Date.now = now; }
    await reset();
    const historicalId = await observation();
    const historicalId2 = await observation();
    config = { baseUrl: 'http://fixture.invalid', model: 'legacy-fixture', dimensions: 3 };
    assert.equal((await service.reconcileIndex(owner)).indexed.length, 2);
    await revision(historicalId);
    await revision(historicalId2);
    config = {
      baseUrl: 'http://fixture.invalid',
      model: 'nomic-fixture',
      dimensions: 3,
      indexIdentity: `keeper-generation:${'a'.repeat(64)}`,
    };
    const nowForContinuation = Date.now;
    let continuationElapsed = 0;
    Date.now = () => nowForContinuation() + continuationElapsed;
    onEmbed = async () => { continuationElapsed += INDEX_BUDGET_MS; };
    try {
      const continued = await service.stageAllIndex({ limit: 50, maxBatches: 20 });
      assert.equal(continued.indexed, 4);
      assert.equal(continued.activeIndexed, 2);
      assert.equal(continued.storedVectorIndexed, 2,
        'stageAllIndex reindexes historical source vectors across time-budgeted batches');
      assert.equal(continued.ownerCount, 1);
      const firstCoverage = await service.coverageAllIndex();
      assert.equal(firstCoverage.complete, true);
      assert.equal(firstCoverage.sourceCount, 4);
      assert.equal(firstCoverage.targetCount, 4);
      const inventory = await service.inventoryCountsAllIndex();
      assert.deepEqual(inventory, { ownerCount: 1, storedVectorCount: 2,
        activeVisibleCurrentCount: 2, overlapCount: 0, storedOutsideActiveCount: 2 });
      const addedId = await observation();
      const addedCoverage = await service.coverageAllIndex();
      assert.equal(addedCoverage.complete, false);
      assert.equal(addedCoverage.missingCount, 1);
      assert.notEqual(addedCoverage.receipt, firstCoverage.receipt,
        'source identity additions change the deterministic coverage receipt');
      await pool.query(`UPDATE keeper.revisions SET value='"drifted"'
        WHERE owner=$1 AND observation_id=$2 AND revision=1`, [owner, historicalId]);
      const driftedCoverage = await service.coverageAllIndex();
      assert.equal(driftedCoverage.sourceFingerprintMismatch, 1);
      assert.notEqual(driftedCoverage.receipt, addedCoverage.receipt,
        'source content fingerprint drift changes the deterministic coverage receipt');
      assert(addedId);
    } finally { Date.now = nowForContinuation; }
    await reset();
    await observation();
    await observation();
    const pinned = { ...config };
    onEmbed = async () => { config = { ...config, model: 'mid-batch-change', dimensions: 5 }; };
    const coherent = await service.reconcileIndex(owner);
    assert.equal(coherent.indexed.length, 2);
    assert.equal(coherent.model, pinned.model);
    assert.equal(coherent.dimensions, pinned.dimensions);
    onEmbed = async () => {};
    assert.equal((await service.reconcileIndex(owner)).indexed.length, 2,
      'configuration changes apply next cycle without mixing model/dimension coverage within one receipt');

    await reset();
    const stagedId = await observation();
    config = { baseUrl: 'http://fixture.invalid', model: 'same-provider-model', dimensions: 3 };
    await service.reconcileIndex(owner);
    const legacy = await pool.query('SELECT embedding,content_sha256 FROM keeper.revision_embeddings WHERE owner=$1 AND observation_id=$2', [owner, stagedId]);
    await assert.rejects(service.stageIndex(owner), /dedicated generation identity/);
    const env = {
      KEEPER_EMBEDDING_TARGET_ENABLED: 'true', KEEPER_EMBEDDING_TARGET_URL: 'http://127.0.0.1:1234',
      KEEPER_EMBEDDING_TARGET_MODEL: 'same-provider-model', KEEPER_EMBEDDING_TARGET_DIMENSIONS: '3',
      KEEPER_EMBEDDING_TARGET_GENERATION: 'fixture-v1',
    };
    config = keeperEmbeddingTarget(env);
    assert.equal(activeKeeperEmbeddingTarget(env), null, 'staging configuration alone does not activate searches');
    assert.deepEqual(activeKeeperEmbeddingTarget({ ...env, KEEPER_EMBEDDING_TARGET_ACTIVATE: 'true' }), config);
    assert.throws(() => activeKeeperEmbeddingTarget({ KEEPER_EMBEDDING_TARGET_ACTIVATE: 'true' }), /configuration_invalid/);
    assert.match(config.indexIdentity, /^keeper-generation:[a-f0-9]{64}$/);
    assert.notEqual(config.indexIdentity, keeperEmbeddingTarget({ ...env, KEEPER_EMBEDDING_TARGET_GENERATION: 'fixture-v2' }).indexIdentity);
    assert.equal(keeperEmbeddingTarget({ ...env, KEEPER_EMBEDDING_TARGET_ENABLED: 'false' }), null);
    assert.throws(() => keeperEmbeddingTarget({ ...env, KEEPER_EMBEDDING_TARGET_DIMENSIONS: '3x' }), /configuration_invalid/);
    await pool.query("CREATE TEMP TABLE embeddings (content text); INSERT INTO embeddings VALUES ('site fixture')");
    let ownerLocked = false;
    let searchIdentity, candidateIds;
    onQuery = (sql, params) => {
      if (sql === 'BEGIN') ownerLocked = false;
      if (sql === 'SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE') ownerLocked = true;
      if (sql === 'COMMIT' || sql === 'ROLLBACK') ownerLocked = false;
      if (sql.includes('OPERATOR(public.<=>)')) {
        searchIdentity = params[1];
        candidateIds = params[6];
      }
      assert(!/^\s*(DELETE FROM|UPDATE|INSERT INTO)\s+(public\.)?embeddings\b/i.test(sql),
        'Keeper staging must never mutate Site RAG embeddings');
    };
    onEmbed = async () => assert(ownerLocked, 'staged generation must hold the owner lock');
    const staged = await service.stageIndex(owner);
    assert.equal(staged.indexed.length, 1);
    assert.equal((await service.stageIndex(owner)).indexed.length, 0);
    const stagedRows = await pool.query('SELECT embedding_model,embedding,content_sha256 FROM keeper.revision_embeddings WHERE owner=$1 AND observation_id=$2 ORDER BY embedding_model', [owner, stagedId]);
    assert.equal(stagedRows.rows.length, 2);
    const retained = stagedRows.rows.find(row => row.embedding_model === 'same-provider-model');
    assert.deepEqual({ embedding: retained.embedding, content_sha256: retained.content_sha256 }, legacy.rows[0]);
    assert(stagedRows.rows.some(row => row.embedding_model === config.indexIdentity));
    onEmbed = async () => {};
    const hiddenSearchId = await observation({ entity: hidden });
    const otherSearchId = await observation();
    const searchRows = (await pool.query(`SELECT o.*,r.* FROM keeper.observations o JOIN keeper.revisions r
      ON r.owner=o.owner AND r.observation_id=o.id AND r.revision=o.revision
      WHERE o.owner=$1 AND o.id=ANY($2::uuid[])`, [owner, [hiddenSearchId, otherSearchId]])).rows;
    await pool.query(`INSERT INTO keeper.revision_embeddings
      (owner,observation_id,revision,embedding,embedding_model,embedding_dimensions,content_sha256)
      VALUES ($1,$2,1,'[0,1,1]',$4,3,$5),($1,$3,1,'[0.1,1,1]',$4,3,$6)`,
    [owner, hiddenSearchId, otherSearchId, config.indexIdentity,
      fingerprint(revisionContent(searchRows.find(row => row.id === hiddenSearchId))),
      fingerprint(revisionContent(searchRows.find(row => row.id === otherSearchId)))]);
    simulateSearch = true;
    const scopedSearch = await service.search(owner, { query: 'fixture', limit: 1 });
    simulateSearch = false;
    assert.equal(searchIdentity, config.indexIdentity, 'target searches use the staged identity, not the provider model');
    assert.deepEqual([...candidateIds].sort(), [stagedId, hiddenSearchId, otherSearchId].sort(),
      'visibility sees all current vectors, including denied and lower-ranked candidates');
    assert.deepEqual(scopedSearch.results.map(row => row.id), [otherSearchId],
      'denied nearer vectors cannot crowd out a visible lower-ranked result');
    await pool.query('DELETE FROM keeper.revision_embeddings WHERE owner=$1 AND observation_id=ANY($2::uuid[])',
      [owner, [hiddenSearchId, otherSearchId]]);
    await pool.query("UPDATE keeper.revisions SET status='retracted' WHERE owner=$1 AND observation_id=ANY($2::uuid[])",
      [owner, [hiddenSearchId, otherSearchId]]);
    const competingId = await observation();
    const callsBeforeCompeting = calls;
    let injected = false;
    onQuery = async sql => {
      if (!injected && sql === 'SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE') {
        injected = true;
        await pool.query(`INSERT INTO keeper.revision_embeddings
          (owner,observation_id,revision,embedding,embedding_model,embedding_dimensions,content_sha256)
          VALUES($1,$2,1,'[1,1,1]',$3,3,$4)`,
        [owner, competingId, config.indexIdentity, 'a'.repeat(64)]);
      }
    };
    assert.equal((await service.stageIndex(owner)).indexed.length, 0,
      'a vector committed before the lock is not reported as newly indexed');
    assert.equal(calls, callsBeforeCompeting, 'the locked recheck avoids a redundant provider request');
    const failedId = await observation();
    onQuery = () => {};
    onEmbed = async () => { throw new Error('staged provider failed'); };
    await assert.rejects(service.stageIndex(owner), /staged provider failed/);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM keeper.revision_embeddings WHERE owner=$1 AND observation_id=$2', [owner, failedId])).rows[0].n, 0);
    assert.deepEqual((await pool.query('SELECT content FROM embeddings')).rows, [{ content: 'site fixture' }]);
    await pool.query('DROP TABLE embeddings');

    for (const race of ['revision', 'retraction', 'visibility']) {
      await reset();
      const id = await observation();
      onEmbed = async () => {
        if (race === 'visibility') {
          await pool.query(`INSERT INTO keeper.identities(owner,namespace,source_key,entity_id,observed_at)
            VALUES($1,'athena:content','revoked-during-index',$2,now())`, [owner, subject]);
        } else await revision(id, race === 'retraction' ? 'retracted' : 'asserted');
      };
      await assert.rejects(service.reconcileIndex(owner), /changed during embedding/);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM keeper.revision_embeddings WHERE owner=$1', [owner])).rows[0].n, 0,
        `${race} race must never commit a stale or hidden embedding`);
    }
  } finally {
    await pool.query('DROP TABLE keeper.revision_embeddings');
  }
}

module.exports = { keeperIndexControls };
