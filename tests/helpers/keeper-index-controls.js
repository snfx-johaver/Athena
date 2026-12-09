'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createKeeperExtensions, revisionContent, INDEX_BUDGET_MS } = require('../../lib/keeperExtensions');
const { fingerprint } = require('../../lib/keeperKnowledge');

async function keeperIndexControls(pool) {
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
  let onQuery = () => {};
  const query = async (sql, params) => {
    onQuery(sql);
    if (sql.includes('FROM pg_extension')) return { rows: [{ extname: 'vector', nspname: 'public' }] };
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
      await onEmbed(JSON.parse(content));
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
