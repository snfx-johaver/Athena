'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { applyKeeperMigration } = require('../migrate/keeperMigration');
const { createKeeperContentDiscovery } = require('../lib/keeperContentDiscovery');

async function main() {
  if (process.env.KEEPER_TEST_ALLOW_DISPOSABLE !== 'yes' || !process.env.KEEPER_TEST_DATABASE_URL) {
    if (process.argv.includes('--required')) throw new Error('Disposable PostgreSQL opt-in and URL are required');
    console.log('SKIP Keeper discovery PostgreSQL integration: disposable database not configured');
    return;
  }
  const pool = new Pool({ connectionString: process.env.KEEPER_TEST_DATABASE_URL, max: 6,
    connectionTimeoutMillis: 5000, idleTimeoutMillis: 1000 });
  try {
    const database = (await pool.query(`SELECT current_database() AS name,
      to_regnamespace('keeper') AS existing_keeper,
      to_regclass('public.knowledge_documents') AS existing_documents`)).rows[0];
    assert.match(database.name, /^keeper_test_[a-z0-9_]+$/i, 'Refusing a non-disposable database');
    assert.equal(database.existing_keeper, null, 'Refusing an existing Keeper database');
    assert.equal(database.existing_documents, null, 'Refusing an existing document corpus');
    await applyKeeperMigration(pool);
    await pool.query(`CREATE TABLE knowledge_documents (
      id uuid PRIMARY KEY, source_system text NOT NULL, source_key text NOT NULL,
      title text NOT NULL DEFAULT '', content text NOT NULL, trust_domain text NOT NULL,
      source_hash text NOT NULL DEFAULT '', source_updated_at timestamptz,
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
    const sentence = 'Project Beacon uses Relay for durable document delivery.';
    let behavior = null, blockConnections = false;
    const instrumentedPool = {
      query: (...args) => pool.query(...args),
      async connect() {
        if (blockConnections) throw new Error('fixture database unavailable');
        const client = await pool.connect();
        return {
          release: error => client.release(error),
          async query(sql, params) {
            if (behavior?.beforeCommit && sql === 'COMMIT') {
              const action = behavior.beforeCommit;
              behavior.beforeCommit = null;
              await action();
            }
            if (behavior?.onCommit && sql === 'COMMIT') {
              const action = behavior.onCommit;
              behavior.onCommit = null;
              const result = await client.query(sql, params);
              await action();
              return result;
            }
            const result = await client.query(sql, params);
            if (behavior?.onCandidate && String(sql).includes('INSERT INTO keeper.content_candidates')) {
              const action = behavior.onCandidate;
              behavior.onCandidate = null;
              await action();
            }
            return result;
          },
        };
      },
    };
    const errors = [];
    const service = createKeeperContentDiscovery({ pool: instrumentedPool,
      extensions: { search: async () => ({ engine: 'pgvector', results: [] }), index: async () => ({}) },
      readSettings: () => ({ backgroundAI: 'off' }), isInteractiveBusy: async () => false,
      onError: (error, context) => errors.push({ error, context }) });
    const fixture = async () => {
      const owner = 'postgres-' + randomUUID(), id = randomUUID();
      await pool.query('INSERT INTO keeper.owners(owner) VALUES($1)', [owner]);
      await pool.query(`INSERT INTO knowledge_documents(id,source_system,source_key,title,content,trust_domain)
        VALUES($1,'openclaw',$2,'Fixture',$3,'private')`, [id, id, sentence]);
      await pool.query(`INSERT INTO keeper.content_work(owner,source,record_id,source_version,source_at,state)
        VALUES($1,'document',$2,'old',now(),'pending')`, [owner, id]);
      return owner;
    };
    const payloadFor = batch => ({ lease_id: batch.lease_id, candidates: [{
      type: 'relationship', subject: { kind: 'project', label: 'Project Beacon' },
      predicate: 'uses', object: { kind: 'service', label: 'Relay' },
      label: 'Project Beacon uses Relay', evidence: [{ record_id: batch.records[0].record_id, quote: sentence }],
      evidence_class: 'inferred', uncertainty: 'Unconfirmed fixture', contradiction_status: 'none',
    }] });
    const count = async owner => (await pool.query(
      'SELECT count(*)::int AS count FROM keeper.content_candidates WHERE owner=$1', [owner])).rows[0].count;
    const timeout = { ok: false, code: 'native_timeout', nativeSubmission: { state: 'submission_unknown' } };
    for (const stage of ['before', 'during', 'after']) {
      const owner = await fixture(), controller = new AbortController();
      let binding, input;
      const result = await service.runManual(owner, async ({ runId, onLifecycleEvent }) => {
        binding = { agentId: 'main', sessionKey: 'fixture-' + runId, runId };
        const batch = await service.next(owner, binding);
        assert.equal(batch.records.length, 1);
        input = payloadFor(batch);
        if (stage === 'before') controller.abort();
        if (stage === 'during') behavior = { onCandidate: async () => {
          assert.equal(await count(owner), 0, 'uncommitted insert is invisible on another connection');
          controller.abort();
        } };
        if (stage === 'after') behavior = { onCommit: async () => controller.abort() };
        if (stage === 'after') {
          await service.complete(owner, binding, input, { signal: controller.signal });
        } else {
          await assert.rejects(service.complete(owner, binding, input, { signal: controller.signal }), /disconnected before commit/);
        }
        onLifecycleEvent({ stage: 'tool', code: 'tool_failed', tool: 'keeper_discovery_complete',
          toolFailure: { phase: 'execution', reason: 'aborted' } });
        return timeout;
      });
      assert.equal(await count(owner), stage === 'after' ? 1 : 0);
      assert.equal(result.transaction_outcome, stage === 'after' ? 'committed' : 'not_committed');
      assert.equal(result.status, 'uncertain', 'native timeout is not native success');
      assert.equal(result.abort_state, 'observed');
      assert.equal(result.completion_outcome, stage === 'after' ? 'committed' : 'failure_observed');
      assert.equal(result.records_leased, 1);
      assert.equal(result.background_ai, 'off');
      await assert.rejects(service.runManual(owner, async () => {}), /previous manual discovery run/);
      if (stage === 'after') {
        assert.equal((await service.reconcileManualRun(owner, binding.runId)).transaction_outcome, 'committed');
        await service.complete(owner, binding, input);
        assert.equal(await count(owner), 1, 'same fingerprint replay never duplicates candidates');
        await assert.rejects(service.complete(owner, binding, { ...input, candidates: [] }), /completion is closed/);
      }
    }

    const racingOwner = await fixture(), racingController = new AbortController();
    let writeStarted, releaseWrite, racingCompletion;
    const writeReady = new Promise(resolve => { writeStarted = resolve; });
    const writeReleased = new Promise(resolve => { releaseWrite = resolve; });
    const racingRun = await service.runManual(racingOwner, async ({ runId }) => {
      const currentBinding = { agentId: 'main', sessionKey: 'fixture-' + runId, runId };
      const payload = payloadFor(await service.next(racingOwner, currentBinding));
      behavior = { onCandidate: async () => { writeStarted(); await writeReleased; } };
      racingCompletion = service.complete(racingOwner, currentBinding, payload, { signal: racingController.signal })
        .then(() => null, error => error);
      await writeReady;
      setTimeout(() => { racingController.abort(); releaseWrite(); }, 50);
      return timeout;
    });
    assert.match((await racingCompletion).message, /disconnected before commit/);
    assert.equal(racingRun.transaction_outcome, 'not_committed', 'finalization waits for the real transaction');
    assert.equal(await count(racingOwner), 0);

    const fencedOwner = await fixture();
    let blockSearch = false, searchStarted, releaseSearch, lateCompletion;
    const searchReady = new Promise(resolve => { searchStarted = resolve; });
    const searchReleased = new Promise(resolve => { releaseSearch = resolve; });
    const fencedService = createKeeperContentDiscovery({ pool: instrumentedPool,
      extensions: { search: async () => {
        if (blockSearch) { blockSearch = false; searchStarted(); await searchReleased; }
        return { engine: 'pgvector', results: [] };
      }, index: async () => ({}) }, readSettings: () => ({ backgroundAI: 'off' }),
      isInteractiveBusy: async () => false, onError: (error, context) => errors.push({ error, context }) });
    const fencedRun = await fencedService.runManual(fencedOwner, async ({ runId }) => {
      const currentBinding = { agentId: 'main', sessionKey: 'fixture-' + runId, runId };
      const payload = payloadFor(await fencedService.next(fencedOwner, currentBinding));
      blockSearch = true;
      lateCompletion = fencedService.complete(fencedOwner, currentBinding, payload).then(() => null, error => error);
      await searchReady;
      return timeout;
    });
    releaseSearch();
    assert.match((await lateCompletion).message, /completion is closed/);
    assert.equal(fencedRun.transaction_outcome, 'not_committed');
    assert.equal(await count(fencedOwner), 0, 'a late native call cannot write after finalization');

    const owner = await fixture();
    let binding, input;
    await assert.rejects(service.runManual(owner, async ({ runId }) => {
      binding = { agentId: 'main', sessionKey: 'fixture-' + runId, runId };
      input = payloadFor(await service.next(owner, binding));
      behavior = { onCommit: async () => { blockConnections = true; throw new Error('fixture lost COMMIT acknowledgement'); } };
      await assert.rejects(service.complete(owner, binding, input), /lost COMMIT acknowledgement/);
      return timeout;
    }), /database unavailable/);
    blockConnections = false;
    const unresolved = await service.manualRun(owner, binding.runId);
    assert.equal(unresolved.transaction_outcome, 'committed', 'the atomic receipt proves the server committed');
    assert.equal(await count(owner), 1, 'the real server committed despite the lost acknowledgement');
    await pool.query(`UPDATE keeper.operations SET result=jsonb_set(result,'{started_at}',to_jsonb($3::text))
      WHERE owner=$1 AND idempotency_key=$2`,
    [owner, `keeper-manual-discovery:${binding.runId}`, new Date(Date.now() - 9 * 60 * 1000).toISOString()]);
    await pool.query(`UPDATE keeper.operations SET result=jsonb_set(result,'{submission_hash}',to_jsonb('mismatch'::text))
      WHERE owner=$1 AND idempotency_key=$2`, [owner, `keeper-manual-discovery:${binding.runId}`]);
    const mismatch = await service.reconcileManualRun(owner, binding.runId);
    assert.equal(mismatch.transaction_outcome, 'uncertain', 'inconsistent durable evidence cannot establish commit or rollback');
    assert.equal(mismatch.completion_outcome, 'not_confirmed');
    await pool.query(`UPDATE keeper.operations SET result=jsonb_set(result,'{submission_hash}',to_jsonb($3::text))
      WHERE owner=$1 AND idempotency_key=$2`, [owner, `keeper-manual-discovery:${binding.runId}`, unresolved.submission_hash]);
    const recovered = await service.reconcileManualRun(owner, binding.runId);
    assert.equal(recovered.transaction_outcome, 'committed');
    assert.equal(recovered.status, 'uncertain', 'reconciliation does not invent a native terminal result');
    await service.complete(owner, binding, input);
    assert.equal(await count(owner), 1);
    const unknownOwner = await fixture();
    let unknownBinding;
    await assert.rejects(service.runManual(unknownOwner, async ({ runId }) => {
      unknownBinding = { agentId: 'main', sessionKey: 'fixture-' + runId, runId };
      const payload = payloadFor(await service.next(unknownOwner, unknownBinding));
      behavior = { beforeCommit: async () => {
        blockConnections = true;
        throw new Error('fixture connection lost during commit');
      } };
      await assert.rejects(service.complete(unknownOwner, unknownBinding, payload), /connection lost during commit/);
      return timeout;
    }), /database unavailable/);
    blockConnections = false;
    const unknown = await service.manualRun(unknownOwner, unknownBinding.runId);
    assert.equal(unknown.transaction_outcome, 'uncertain');
    assert.notEqual(unknown.completion_outcome, 'committed');
    assert.equal(await count(unknownOwner), 0);
    await pool.query(`UPDATE keeper.operations SET result=jsonb_set(result,'{started_at}',to_jsonb($3::text))
      WHERE owner=$1 AND idempotency_key=$2`,
    [unknownOwner, `keeper-manual-discovery:${unknownBinding.runId}`, new Date(Date.now() - 9 * 60 * 1000).toISOString()]);
    assert.equal((await service.reconcileManualRun(unknownOwner, unknownBinding.runId)).transaction_outcome, 'not_committed');
    assert.equal(errors.length, 0);
    console.log('Keeper discovery PostgreSQL: pre-transaction abort, in-transaction rollback, committed abort race, lost acknowledgement and fingerprint reconciliation passed.');
  } finally { await pool.end(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
