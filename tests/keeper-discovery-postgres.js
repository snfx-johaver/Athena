'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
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
    const errors = [], transactionDiagnostics = [];
    const service = createKeeperContentDiscovery({ pool: instrumentedPool,
      extensions: { search: async () => ({ engine: 'pgvector', results: [] }), index: async () => ({}) },
      readSettings: () => ({ backgroundAI: 'off' }), isInteractiveBusy: async () => false,
      onError: (error, context) => errors.push({ error, context }),
      onDiagnostic: event => transactionDiagnostics.push(event) });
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
    assert.ok(transactionDiagnostics.some(event => event.operation === 'candidate_complete'
      && event.transaction_outcome === 'commit_unknown'), 'lost COMMIT acknowledgement is not logged as a definite rollback');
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

    const contendedOwner = await fixture(), diagnostics = [], contentionErrors = [];
    let holder, contendedBinding, originalError;
    const contendedService = createKeeperContentDiscovery({ pool,
      extensions: { search: async () => {
        holder = await pool.connect();
        await holder.query('BEGIN');
        await holder.query('SELECT owner FROM keeper.owners WHERE owner=$1 FOR UPDATE NOWAIT', [contendedOwner]);
        return { engine: 'pgvector', results: [] };
      }, index: async () => ({}) }, readSettings: () => ({ backgroundAI: 'off' }),
      isInteractiveBusy: async () => false,
      onDiagnostic: event => {
        diagnostics.push(event);
        throw new Error('planted diagnostic reporter failure');
      },
      onError: (error, context) => {
        contentionErrors.push({ error, stage: context.stage });
        throw new Error('planted error reporter failure');
      } });
    const contendedRun = await contendedService.runManual(contendedOwner, async ({ runId }) => {
      contendedBinding = { agentId: 'main', sessionKey: 'fixture-' + runId, runId };
      try {
        await contendedService.next(contendedOwner, contendedBinding);
        assert.fail('owner lock contention should fail both handoff and cleanup');
      } catch (error) {
        originalError = error;
      } finally {
        if (holder) {
          await holder.query('ROLLBACK');
          holder.release();
        }
      }
      return { ok: false, nativeSubmission: { state: 'terminal' } };
    });
    assert.equal(originalError.code, '55P03');
    assert.deepEqual(contentionErrors.map(item => [item.stage, item.error.code]),
      [['semantic_matching', '55P03'], ['lease_cleanup', '55P03']]);
    assert.equal(originalError, contentionErrors[0].error, 'cleanup must not replace the first failure');
    assert.equal(contendedRun.status, 'uncertain');
    assert.equal(contendedRun.transaction_outcome, 'not_committed');
    assert.equal(await count(contendedOwner), 0);
    assert.equal((await pool.query('SELECT state FROM keeper.content_work WHERE owner=$1', [contendedOwner])).rows[0].state, 'leased');
    for (const operation of ['semantic_match_handoff', 'lease_cleanup']) {
      const events = diagnostics.filter(event => event.operation === operation);
      assert.equal(events.length, 1, 'one diagnostic event per failed transaction');
      assert.equal(events[0].phase, 'owner_lock_timeout');
      assert.equal(events[0].callsite, 'owner_row_for_update');
      assert.equal(events[0].lock_mode, 'FOR UPDATE');
      assert.equal(events[0].code, '55P03');
      assert.equal(events[0].transaction_outcome, 'rolled_back');
      assert.equal(events[0].holder, 'UNKNOWN');
      assert.equal(events[0].lock_timeout_ms, 250);
      assert.ok(Number.isFinite(Date.parse(events[0].attempt_started_at)));
      assert.match(events[0].run_correlation, /^[a-f0-9]{16}$/);
      assert.ok(events[0].wait_ms >= 0);
    }
    assert.ok(!diagnostics.some(event => event.operation === 'lease_acquire'), 'successful leasing is silent');
    assert.equal((await contendedService.reconcileManualRun(contendedOwner, contendedBinding.runId)).transaction_outcome, 'not_committed');
    assert.ok(diagnostics.some(event => event.phase === 'receipt_reconcile_result' && event.outcome === 'not_committed'));
    let lockProbe;
    const probeService = createKeeperContentDiscovery({ pool,
      extensions: { search: async () => ({ engine: 'pgvector', results: [] }), index: async () => ({}) },
      readSettings: () => ({ backgroundAI: 'off' }), isInteractiveBusy: async () => false,
      onError: (error, context) => errors.push({ error, context }),
      onDiagnostic: event => {
        if (event.phase !== 'receipt_reconcile_result') return;
        const code = `const {Client}=require('pg'); (async()=>{const c=new Client({connectionString:process.env.KEEPER_TEST_DATABASE_URL});
          await c.connect(); await c.query('BEGIN');
          await c.query('SELECT result FROM keeper.operations WHERE owner=$1 AND idempotency_key=$2 FOR UPDATE NOWAIT',
            [process.env.KEEPER_TEST_OWNER,process.env.KEEPER_TEST_KEY]);
          await c.query('ROLLBACK'); await c.end(); console.log('unlocked');
        })().catch(e=>{console.error(e.code||e.message);process.exitCode=1;});`;
        lockProbe = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 5000,
          env: { ...process.env, KEEPER_TEST_OWNER: contendedOwner,
            KEEPER_TEST_KEY: `keeper-manual-discovery:${contendedBinding.runId}` } });
        throw new Error('planted post-commit reporter failure');
      } });
    assert.equal((await probeService.reconcileManualRun(contendedOwner, contendedBinding.runId)).transaction_outcome, 'not_committed');
    assert.equal(lockProbe?.status, 0, 'a slow or throwing reporter must not retain the run lock');
    assert.match(lockProbe.stdout, /unlocked/);
    await assert.rejects(service.runManual(contendedOwner, async () => {}), /previous manual discovery run/);
    await pool.query(`UPDATE keeper.content_work SET lease_until=now()-interval '1 second' WHERE owner=$1`, [contendedOwner]);
    const expiredRun = await contendedService.reconcileManualRun(contendedOwner, contendedBinding.runId);
    assert.equal(expiredRun.status, 'failed');
    assert.equal(expiredRun.finalization_state, 'lease_expired_reconciled');
    assert.equal(expiredRun.transaction_outcome, 'not_committed');
    assert.equal(expiredRun.lease_reconciliation.records.length, 1);
    assert.equal((await pool.query('SELECT state FROM keeper.content_work WHERE owner=$1', [contendedOwner])).rows[0].state, 'pending');
    const retriedRun = await service.runManual(contendedOwner, async ({ runId }) => {
      const retryBinding = { agentId: 'main', sessionKey: 'fixture-' + runId, runId };
      const batch = await service.next(contendedOwner, retryBinding);
      assert.equal(batch.records.length, 1);
      await assert.rejects(service.complete(contendedOwner, contendedBinding,
        { lease_id: contendedRun.lease_id, candidates: [] }));
      const payload = payloadFor(batch);
      await service.complete(contendedOwner, retryBinding, payload);
      await service.complete(contendedOwner, retryBinding, payload);
      await assert.rejects(service.complete(contendedOwner, contendedBinding,
        { lease_id: contendedRun.lease_id, candidates: [] }));
      return { ok: true, nativeSubmission: { state: 'terminal' } };
    });
    assert.equal(retriedRun.status, 'completed');
    assert.equal(retriedRun.receipt.evaluated, 1);
    assert.equal(await count(contendedOwner), 1, 'reconciliation and replay must not duplicate a real candidate');
    const zeroOwner = await fixture();
    let zeroBinding;
    const zeroRun = await service.runManual(zeroOwner, async ({ runId }) => {
      zeroBinding = { agentId: 'main', sessionKey: 'fixture-' + runId, runId };
      return { ok: true, nativeSubmission: { state: 'terminal' } };
    });
    assert.equal(zeroRun.status, 'uncertain');
    let reconcileLocked, releaseReconcile;
    const reconcileReady = new Promise(resolve => { reconcileLocked = resolve; });
    const reconcileReleased = new Promise(resolve => { releaseReconcile = resolve; });
    behavior = { beforeCommit: async () => { reconcileLocked(); await reconcileReleased; } };
    const zeroReconciliation = service.reconcileManualRun(zeroOwner, zeroRun.run_id);
    await reconcileReady;
    const lateNext = service.next(zeroOwner, zeroBinding).then(result => ({ result }), error => ({ error }));
    try {
      let blocked = false;
      for (let attempt = 0; attempt < 20 && !blocked; attempt++) {
        blocked = (await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
          WHERE pid<>pg_backend_pid() AND wait_event_type='Lock'
            AND query LIKE 'SELECT result FROM keeper.operations%FOR UPDATE') AS blocked`)).rows[0].blocked;
        if (!blocked) await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.ok(blocked, 'late acquisition must actually wait on the locked manual receipt');
    } finally { releaseReconcile(); }
    const zeroReconciled = await zeroReconciliation;
    const lateNextResult = await lateNext;
    if (lateNextResult.error) throw lateNextResult.error;
    assert.equal(zeroReconciled.status, 'failed');
    assert.equal(zeroReconciled.finalization_state, 'no_lease_reconciled');
    assert.equal(zeroReconciled.completion_outcome, 'not_confirmed');
    assert.equal(lateNextResult.result.status, 'disabled');
    await assert.rejects(service.complete(zeroOwner, zeroBinding, { lease_id: randomUUID(), candidates: [] }));
    assert.equal((await pool.query('SELECT state FROM keeper.content_work WHERE owner=$1', [zeroOwner])).rows[0].state, 'pending');
    assert.equal(await count(zeroOwner), 0);
    const unknownExpiryOwner = await fixture();
    let unknownExpiryBinding;
    await service.runManual(unknownExpiryOwner, async ({ runId }) => {
      unknownExpiryBinding = { agentId: 'main', sessionKey: 'fixture-' + runId, runId };
      await service.next(unknownExpiryOwner, unknownExpiryBinding);
      return timeout;
    });
    await pool.query(`UPDATE keeper.content_work SET lease_until=now()-interval '1 second' WHERE owner=$1`, [unknownExpiryOwner]);
    const unknownExpiry = await service.reconcileManualRun(unknownExpiryOwner, unknownExpiryBinding.runId);
    assert.equal(unknownExpiry.status, 'uncertain', 'unknown native execution is not reclassified as terminal');
    assert.equal((await pool.query('SELECT state FROM keeper.content_work WHERE owner=$1', [unknownExpiryOwner])).rows[0].state, 'leased');
    const mixedOwner = await fixture(), extraId = randomUUID();
    await pool.query(`INSERT INTO knowledge_documents(id,source_system,source_key,title,content,trust_domain)
      VALUES($1,'openclaw',$2,'Fixture',$3,'private')`, [extraId, extraId, sentence]);
    await pool.query(`INSERT INTO keeper.content_work(owner,source,record_id,source_version,source_at,state)
      VALUES($1,'document',$2,'old',now(),'pending')`, [mixedOwner, extraId]);
    let mixedBinding;
    await service.runManual(mixedOwner, async ({ runId }) => {
      mixedBinding = { agentId: 'main', sessionKey: 'fixture-' + runId, runId };
      assert.equal((await service.next(mixedOwner, mixedBinding)).records.length, 2);
      return { ok: false, nativeSubmission: { state: 'terminal' } };
    });
    await pool.query(`UPDATE keeper.content_work SET lease_until=now()-interval '1 second',attempts=3
      WHERE owner=$1 AND record_id=$2`, [mixedOwner, extraId]);
    assert.equal((await service.reconcileManualRun(mixedOwner, mixedBinding.runId)).status, 'uncertain');
    await pool.query(`UPDATE keeper.content_work SET lease_until=now()-interval '1 second' WHERE owner=$1`, [mixedOwner]);
    const mixedReconciled = await service.reconcileManualRun(mixedOwner, mixedBinding.runId);
    assert.equal(mixedReconciled.status, 'failed');
    assert.ok(mixedReconciled.lease_reconciliation.records.every(row => Array.isArray(row.prior_result.offered)));
    const mixedStates = (await pool.query('SELECT record_id,state FROM keeper.content_work WHERE owner=$1', [mixedOwner])).rows;
    assert.equal(mixedStates.find(row => row.record_id === extraId).state, 'failed');
    assert.equal(mixedStates.find(row => row.record_id !== extraId).state, 'pending');
    const changedOwner = await fixture();
    let changedBinding;
    await service.runManual(changedOwner, async ({ runId }) => {
      changedBinding = { agentId: 'main', sessionKey: 'fixture-' + runId, runId };
      await service.next(changedOwner, changedBinding);
      return { ok: false, nativeSubmission: { state: 'terminal' } };
    });
    await pool.query(`UPDATE keeper.content_work SET lease_until=now()-interval '1 second' WHERE owner=$1`, [changedOwner]);
    const changing = await pool.connect();
    let changingRun;
    try {
      await changing.query('BEGIN');
      await changing.query(`UPDATE keeper.content_work SET state='pending',source_version='new',
        lease_id=NULL,lease_binding=NULL,lease_until=NULL WHERE owner=$1`, [changedOwner]);
      changingRun = service.reconcileManualRun(changedOwner, changedBinding.runId)
        .then(result => ({ result }), error => ({ error }));
      let blocked = false;
      for (let attempt = 0; attempt < 50 && !blocked; attempt++) {
        blocked = (await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
          WHERE pid<>pg_backend_pid() AND wait_event_type='Lock'
            AND query LIKE 'SELECT source,record_id,source_version,result,lease_until%') AS blocked`)).rows[0].blocked;
        if (!blocked) await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.ok(blocked, 'reconciliation must actually wait on the changing work row');
      await changing.query('COMMIT');
      const changed = await changingRun;
      if (changed.error) throw changed.error;
      assert.equal(changed.result.status, 'uncertain', 'a concurrently changed lease must not be declared reconciled');
      assert.equal(await count(changedOwner), 0);
    } finally {
      await changing.query('ROLLBACK');
      changing.release();
      if (changingRun) await changingRun;
    }
    const diagnosticText = JSON.stringify(diagnostics);
    assert.ok(!diagnosticText.includes(sentence) && !diagnosticText.includes(contendedOwner)
      && !diagnosticText.includes(contendedBinding.runId) && !diagnosticText.includes(contendedBinding.sessionKey));
    console.log('Keeper discovery PostgreSQL: abort and commit races, contention diagnostics, expired-lease reconciliation, retry fencing and changed-row race passed.');
  } finally { await pool.end(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
