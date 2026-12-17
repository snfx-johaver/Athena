'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { createAgentFabricRepository } = require('../migrate/agentFabricRepository');
const { createAgentFabric } = require('../lib/agentFabric');
const { createChatHistoryRepository } = require('../migrate/chatHistoryRepository');

(async () => {
  const db = new PGlite({ extensions: { uuid_ossp } });
  let count = 0;
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8'));
    const repository = createAgentFabricRepository(db);
    const history = createChatHistoryRepository({ query: (...args) => db.query(...args),
      connect: async () => ({ query: (...args) => db.query(...args), release() {} }) });
    let sends = 0;
    let snapshots = 0;
    let unknown = false;
    let pending = [];
    let retainedCancellation = false;
    let retainedUnknown = false;
    const persisted = [];
    const adapter = {
      capabilities: {},
      admitNativeTurn: async () => ({ ok: true }),
      startNativeTurn: async task => {
        sends++;
        return { protocol: 'openclaw-chat-v1', ok: !unknown,
          nativeSubmission: { runId: task.repository_context.nativeAgent.runId,
            state: unknown ? 'submission_unknown' : 'terminal' },
          text: 'Native conversational reply', summary: 'Uncertain network outcome',
          outcome: 'reply', effectVerification: 'unavailable' };
      },
      reconcileNativeTurn: async task => {
        snapshots++;
        const runId = task.repository_context.nativeAgent.runId;
        return { ok: true, nativeProjection: { protocol: 'openclaw-chat-v1', status: 'available',
          turn: retainedUnknown ? { status: 'unknown', runId, reason: 'terminal_outcome_not_retained_or_pending' }
            : retainedCancellation ? { status: 'aborted', runId, sessionId: 'physical',
            evidenceSource: 'native-session-terminal', endedAt: 100, physicalQuiescence: false }
            : { status: 'reply_observed', runId, sessionId: 'physical',
            receipt: { runId, sessionId: 'physical' }, text: 'Retained native reply' },
          approvals: { status: 'available', complete: true, items: pending },
          graph: { status: 'unavailable', reason: 'native_owns_delegation' }, effectVerification: 'unavailable' } };
      },
    };
    const factory = () => {
      const service = createAgentFabric({
        env: { SNFX_NATIVE_AGENT_MODE_ENABLED: 'true' }, repository,
        readConversation: (owner, id) => history.get(owner, id), adapters: new Map([['openclaw', adapter]]),
        persistNativeAnswers: async (owner, conversation) => {
          persisted.push({ owner, conversation });
          await history.recoverNativeAnswers(owner, conversation);
        },
      });
      service.setDispatcher({ enqueue: async () => {}, cancel: async () => false });
      return service;
    };
    const create = async (service, conversationId) => {
      if (!conversationId) conversationId = (await history.create('alice', { mode: 'agent', provider: 'openclaw' })).id;
      const created = await service.createTask({ mode: 'native-agent', runtimeId: 'openclaw',
        conversationId, experience: 'agent', turnId: crypto.randomUUID(), objective: 'Original user intent' }, 'alice');
      assert.equal(created.ok, true, JSON.stringify(created));
      return created.task;
    };
    let service = factory();
    const task = await create(service);
    await service.executeTask(task.id);
    const completed = await repository.getTask(task.id, 'alice');
    assert.equal(completed.status, 'completed');
    assert.equal(completed.current_activity, 'Native reply received');
    assert.equal(completed.result_summary, 'Native conversational reply');
    const events = await repository.listEvents(task.id);
    const event = events.find(event => event.event_type === 'task.completed');
    assert.equal(event.metadata.outcome, 'reply');
    assert.equal(event.metadata.effectVerification, 'unavailable');
    assert.equal(event.metadata.childProjection, 'native-owned');
    assert.equal(persisted.length, 1);
    assert.equal((await history.get('alice', task.repository_context.nativeAgent.conversationId))
      .messages.at(-1).content, 'Native conversational reply');
    count++;
    console.log('ok PostgreSQL stores native reply completion without inventing child/effect settlement');

    unknown = true;
    const uncertain = await create(service);
    await service.executeTask(uncertain.id);
    assert.equal((await repository.getTask(uncertain.id, 'alice')).status, 'running');
    const before = sends;
    service = factory();
    const recovered = await service.readTask(uncertain.id, 'alice');
    assert.equal(recovered.status, 'completed');
    assert.equal(recovered.result_summary, 'Retained native reply');
    assert.equal((await repository.getTask(uncertain.id, 'alice')).error_code, null);
    assert.equal(sends, before, 'Recovery must not resubmit an uncertain turn');
    const saved = await history.get('alice', uncertain.repository_context.nativeAgent.conversationId);
    assert.equal(saved.messages.at(-1).content, 'Retained native reply');
    assert.equal(saved.messages.filter(message => message.role === 'assistant').length, 1);
    assert.equal(await repository.settleNativeConversation(uncertain.id,
      uncertain.repository_context.nativeAgent.runId, recovered.native_projection.turn), null,
    'A competing recovery cannot overwrite settled state');
    count++;
    console.log('ok restart atomically recovers exact retained native reply without another send');

    const cancelled = await create(service);
    await service.executeTask(cancelled.id);
    await repository.updateTask(cancelled.id, { status: 'cancellation_requested', cancellationState: 'requested' });
    let planted = false;
    const oldPolicy = createAgentFabricRepository({ query: (sql, values) => {
      const anchor = "AND t.runtime_id = 'openclaw' AND t.parent_task_id IS NULL";
      assert.equal(sql.split(anchor).length, 2);
      planted = true;
      return db.query(sql.replace(anchor,
        "AND (t.status = 'running' OR $3::varchar IN ('cancelled', 'failed'))\n" + anchor), values);
    } });
    const plantedResult = await oldPolicy.settleNativeConversation(cancelled.id,
      cancelled.repository_context.nativeAgent.runId, { status: 'reply_observed',
        runId: cancelled.repository_context.nativeAgent.runId, sessionId: 'physical',
        receipt: { runId: cancelled.repository_context.nativeAgent.runId, sessionId: 'physical' },
        text: 'Retained native reply' });
    assert.equal(planted, true);
    assert.throws(() => assert.equal(plantedResult?.status, 'completed'), assert.AssertionError,
      'Restoring the old cancellation veto must fail the required receipt-backed completion');
    const late = await service.readTask(cancelled.id, 'alice');
    assert.equal(late.status, 'completed', 'Exact native completion wins an unconfirmed cancellation request');
    assert.equal(late.cancellation_state, null, 'Completed is not confirmed cancellation');
    assert.equal(late.result_summary, 'Retained native reply');
    assert.equal((await history.get('alice', cancelled.repository_context.nativeAgent.conversationId))
      .messages.at(-1).content, 'Retained native reply');
    assert.equal(await repository.settleNativeConversation(cancelled.id,
      cancelled.repository_context.nativeAgent.runId, { status: 'aborted',
        runId: cancelled.repository_context.nativeAgent.runId, sessionId: 'physical', physicalQuiescence: false }), null,
    'A competing cancellation recovery cannot overwrite the exact completed result');
    const aborted = await create(service);
    await service.executeTask(aborted.id);
    await repository.updateTask(aborted.id, { status: 'cancellation_requested', cancellationState: 'requested' });
    const stopped = await repository.settleNativeConversation(aborted.id,
      aborted.repository_context.nativeAgent.runId, { status: 'aborted',
        runId: aborted.repository_context.nativeAgent.runId, sessionId: 'physical', physicalQuiescence: false });
    assert.equal(stopped.status, 'cancelled');
    assert.equal(stopped.cancellation_state, 'lifecycle_confirmed');
    assert.match(stopped.current_activity, /physical effects unverified/);
    count++;
    console.log('ok exact completed receipt resolves requested cancellation as completed; native abort confirms lifecycle only');

    const racing = await create(service);
    await service.executeTask(racing.id);
    const reconcile = adapter.reconcileNativeTurn;
    try {
      adapter.reconcileNativeTurn = async cancelling => {
        assert.equal(cancelling.id, racing.id);
        const runId = cancelling.repository_context.nativeAgent.runId;
        const settled = await repository.settleNativeConversation(cancelling.id, runId,
          { status: 'reply_observed', runId, sessionId: 'physical',
            receipt: { runId, sessionId: 'physical' }, text: 'Completion during cancellation' });
        assert.equal(settled.status, 'completed');
        return { ok: false, cancellation: { status: 'unconfirmed', physicalQuiescence: false } };
      };
      const cancellationResult = await service.cancelTask(racing.id, 'alice');
      assert.equal(cancellationResult.ok, true);
      assert.equal(cancellationResult.task.status, 'completed',
        'Late cancellation diagnostics cannot reopen a receipt-backed completion');
      assert.equal(cancellationResult.task.cancellation_state, null);
      assert.equal((await repository.listEvents(racing.id))
        .some(event => event.event_type === 'task.cancellation_unconfirmed'), false);
      assert.equal(await repository.updateTask(racing.id,
        { status: 'cancellation_requested', cancellationState: 'requested' }), null,
      'A stale initial cancellation update cannot reopen a settled native task');
      assert.equal((await repository.getTask(racing.id, 'alice')).status, 'completed');
    } finally {
      adapter.reconcileNativeTurn = reconcile;
    }
    count++;
    console.log('ok cancellation completion race preserves native terminal state and suppresses stale diagnostics');

    pending = [{ id: 'native-pending', kind: 'exec', title: 'Inert native approval',
      description: 'No effect', sourceSessionKey: task.repository_context.nativeAgent.sessionKey,
      allowedDecisions: ['allow-once', 'deny'], expiresAtMs: Date.now() + 60000 }];
    assert.equal((await service.readTask(task.id, 'alice')).native_pending_approvals.length, 1);
    const newer = await create(service, task.repository_context.nativeAgent.conversationId);
    const reads = snapshots;
    assert.equal((await service.readTask(task.id, 'alice')).native_pending_approvals, undefined);
    assert.equal(snapshots, reads, 'Historical task must not attach newer native session approvals');
    assert.equal(await service.readTask(newer.id, 'bob'), null);
    count++;
    console.log('ok only latest owned conversation task can expose session approvals after root reply');

    const protectedTask = await create(service);
    await service.executeTask(protectedTask.id);
    const runId = protectedTask.repository_context.nativeAgent.runId;
    const turn = { status: 'reply_observed', runId, sessionId: 'physical',
      receipt: { runId, sessionId: 'physical' }, text: 'Bound reply' };
    await assert.rejects(repository.settleNativeConversation(protectedTask.id, 'foreign', turn));
    await repository.updateTask(protectedTask.id, { status: 'cancellation_requested', cancellationState: 'unconfirmed' });
    for (const invalid of [{ ...turn, receipt: undefined },
      { ...turn, receipt: { runId: 'foreign', sessionId: 'physical' } },
      { ...turn, receipt: { runId, sessionId: 'foreign' } }, { ...turn, text: '' }]) {
      await assert.rejects(repository.settleNativeConversation(protectedTask.id, runId, invalid));
    }
    assert.equal((await repository.getTask(protectedTask.id, 'alice')).status, 'cancellation_requested');
    await repository.createRun(protectedTask.id, 'openclaw');
    assert.equal(await repository.settleNativeConversation(protectedTask.id, runId, turn), null);
    assert.equal((await repository.getTask(protectedTask.id, 'alice')).status, 'cancellation_requested');
    count++;
    console.log('ok recovery rejects wrong run and ambiguous duplicate persisted application runs');
    const legacy = await create(service);
    await service.executeTask(legacy.id);
    await db.query(`UPDATE frost_agent_tasks SET status='cancellation_requested',
      repository_context=repository_context #- '{nativeAgent,transport}' WHERE id=$1`, [legacy.id]);
    const legacyRun = legacy.repository_context.nativeAgent.runId;
    const cancellation = { status: 'aborted', runId: legacyRun, sessionId: 'physical',
      evidenceSource: 'native-session-terminal', endedAt: 100, physicalQuiescence: false };
    assert.equal(await repository.settleNativeConversation(legacy.id, legacyRun,
      { ...cancellation, evidenceSource: 'unverified' }), null);
    assert.equal((await repository.settleNativeConversation(legacy.id, legacyRun, cancellation)).status, 'cancelled');
    count++;
    console.log('ok legacy cancellation requires persistent exact native terminal evidence, not an acknowledgement');
    const blocked = await create(service);
    await service.executeTask(blocked.id);
    await repository.updateTask(blocked.id, { status: 'cancellation_requested' });
    retainedUnknown = true;
    const blockedInput = { mode: 'native-agent', runtimeId: 'openclaw',
      conversationId: blocked.repository_context.nativeAgent.conversationId,
      turnId: crypto.randomUUID(), objective: 'Next user turn' };
    const conflict = await service.createTask(blockedInput, 'alice');
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, 'native_conversation_busy');
    assert.equal(conflict.taskId, blocked.id);
    assert.equal((await repository.getTask(blocked.id, 'alice')).status, 'cancellation_requested');
    const sendCount = sends;
    retainedUnknown = false;
    retainedCancellation = true;
    await db.query(`UPDATE frost_agent_tasks SET repository_context=
      repository_context #- '{nativeAgent,transport}' WHERE id=$1`, [blocked.id]);
    const next = await service.createTask(blockedInput, 'alice');
    assert.equal(next.ok, true, JSON.stringify(next));
    assert.equal((await repository.getTask(blocked.id, 'alice')).status, 'cancelled');
    assert.equal((await service.createTask(blockedInput, 'alice')).task.id, next.task.id);
    assert.equal(sends, sendCount, 'Admission recovery never resends or executes a turn');
    count++;
    console.log('ok conversation admission reports unsettled turn and recovers proven legacy abort without replay');
    const originalLookup = repository.getTaskByCorrelation;
    try {
      repository.getTaskByCorrelation = async () => null;
      const retry = await service.createTask(blockedInput, 'alice');
      assert.equal(retry.ok, true, 'A retry missing the first correlation read must reuse the exact active turn');
      assert.equal(retry.task.id, next.task.id);
      const distinct = await service.createTask({ ...blockedInput, turnId: crypto.randomUUID() }, 'alice');
      assert.equal(distinct.code, 'native_conversation_busy',
        'Identical text with a distinct turn ID is not an idempotent retry');
      const changed = await service.createTask({ ...blockedInput, objective: 'Different intent' }, 'alice');
      assert.equal(changed.ok, false, 'Same turn ID cannot borrow a task with another request hash');
      assert.equal(sends, sendCount);
    } finally {
      repository.getTaskByCorrelation = originalLookup;
    }
    count++;
    console.log('ok concurrent retry after a stale first correlation read preserves exact turn idempotency');
    unknown = true;
    retainedUnknown = true;
    const forceReleased = await create(service);
    await service.executeTask(forceReleased.id);
    await repository.updateTask(forceReleased.id, {
      status: 'cancellation_requested',
      cancellationState: 'unconfirmed',
      errorCode: 'native_cancel_unconfirmed',
      currentActivity: 'Native cancellation remains unconfirmed',
    });
    const deniedRelease = await service.forceReleaseNativeCancellation(forceReleased.id, 'bob');
    assert.equal(deniedRelease.ok, false);
    assert.equal(deniedRelease.status, 404);
    const release = await service.forceReleaseNativeCancellation(forceReleased.id, 'alice');
    assert.equal(release.ok, true);
    assert.equal(release.task.status, 'failed');
    assert.equal(release.task.cancellation_state, 'force_released');
    assert.equal(release.task.error_code, 'native_cancellation_force_released');
    assert.match(release.task.current_activity, /may still be running/);
    assert.equal(await repository.updateTask(forceReleased.id, {
      status: 'completed', resultSummary: 'Late result must not overwrite force-release',
    }), null);
    const sendsBeforeNextTurn = sends;
    const nextAfterRelease = await service.createTask({
      mode: 'native-agent', runtimeId: 'openclaw',
      conversationId: forceReleased.repository_context.nativeAgent.conversationId,
      turnId: crypto.randomUUID(), objective: 'Start a fresh turn after explicit force-release',
    }, 'alice');
    assert.equal(nextAfterRelease.ok, true, JSON.stringify(nextAfterRelease));
    assert.equal(sends, sendsBeforeNextTurn, 'Admission does not replay either task');
    count++;
    console.log('ok explicit force-release frees only the owner conversation and protects its warning from late results');
    const ordinaryFailure = await create(service);
    await repository.updateTask(ordinaryFailure.id, { status: 'failed', errorCode: null });
    const updatedFailure = await repository.updateTask(ordinaryFailure.id, {
      currentActivity: 'Ordinary failure diagnostics remain writable',
    });
    assert.equal(updatedFailure?.current_activity, 'Ordinary failure diagnostics remain writable',
      'The force-release guard must not reject ordinary failures with a null error code');
    const oldRelease = repository.forceReleaseNativeCancellation;
    let finishActive;
    let startedActive;
    const activeStarted = new Promise(resolve => { startedActive = resolve; });
    const originalStart = adapter.startNativeTurn;
    adapter.startNativeTurn = async () => {
      startedActive();
      return new Promise(resolve => { finishActive = resolve; });
    };
    const active = await create(service);
    const execution = service.executeTask(active.id);
    await activeStarted;
    await repository.updateTask(active.id, {
      status: 'cancellation_requested', cancellationState: 'unconfirmed',
    });
    repository.forceReleaseNativeCancellation = async () => { throw new Error('inert storage failure'); };
    await assert.rejects(service.forceReleaseNativeCancellation(active.id, 'alice'), /inert storage failure/);
    repository.forceReleaseNativeCancellation = oldRelease;
    finishActive({ protocol: 'openclaw-chat-v1', ok: true,
      nativeSubmission: { state: 'terminal', runId: active.repository_context.nativeAgent.runId },
      text: 'Retained after unsuccessful force-release', outcome: 'reply' });
    await execution;
    adapter.startNativeTurn = originalStart;
    assert.equal((await repository.getTask(active.id, 'alice')).status, 'completed',
      'A failed force-release must not discard the active native result');
    count++;
    console.log('ok force-release storage failure preserves active completion and null-code failure updates');
    console.log(`${count} PostgreSQL conversation recovery checks passed`);
  } finally {
    await db.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
