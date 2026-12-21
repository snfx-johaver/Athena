'use strict';

const WORK = ['rootRequests', 'cronRuns', 'sessionMutations', 'terminalPersistence', 'lifecycleWrites'];
const TERMINAL_SESSION = new Set(['done', 'failed', 'interrupted', 'killed', 'timeout']);
const SUMMARY = 'Local lifecycle cancelled as orphaned; native outcome UNKNOWN. External effects remain unverified.';

async function observeNativeOrphan(request, binding, readOutcome) {
  const unavailable = reason => ({ status: 'unavailable', reason });
  async function snapshot() {
    const root = (await request('sessions.describe', { key: binding.sessionKey, agentId: binding.agentId }))?.session;
    if (root?.key !== binding.sessionKey || root.agentId !== binding.agentId
        || typeof root.sessionId !== 'string' || typeof root.lifecycleRevision !== 'string'
        || root.hasActiveRun !== false || !Array.isArray(root.activeRunIds) || root.activeRunIds.length
        || !TERMINAL_SESSION.has(root.status) || !Array.isArray(root.childOwnerSessionKeys)
        || root.childOwnerSessionKeys.length || root.hasActiveSubagentRun === true) return null;
    const sessions = [];
    let total;
    for (let offset = 0, pageNumber = 0; pageNumber < 50; pageNumber++) {
      const page = await request('sessions.list', { limit: 100, offset, archived: 'all' });
      if (!Array.isArray(page?.sessions) || page.count !== page.sessions.length
          || !Number.isSafeInteger(page.totalCount) || page.totalCount < 0
          || total !== undefined && total !== page.totalCount
          || typeof page.hasMore !== 'boolean'
          || page.hasMore && (page.nextOffset !== offset + page.count || !page.count)
          || !page.hasMore && offset + page.count !== page.totalCount) return null;
      total = page.totalCount;
      sessions.push(...page.sessions);
      if (!page.hasMore) break;
      offset = page.nextOffset;
    }
    if (sessions.length !== total || new Set(sessions.map(session => session.key)).size !== total
        || sessions.some(session => typeof session.key !== 'string' || !session.key
          || session.hasActiveRun !== false || !Array.isArray(session.activeRunIds) || session.activeRunIds.length
          || ['queued', 'running'].includes(session.status) || session.hasActiveSubagentRun === true
          || ['queued', 'running'].includes(session.subagentExecutionStatus))) return null;
    const status = await request('status', {});
    const work = status.shutdownBudget?.activeWork;
    const pools = Object.values(status.workerPools || {});
    if (!Number.isSafeInteger(status.pid) || status.pid < 1
        || !work || WORK.some(key => work[key] !== 0)
        || !Array.isArray(status.shutdownBudget?.writeCustody) || status.shutdownBudget.writeCustody.length
        || !Array.isArray(status.degradedPlugins) || status.degradedPlugins.length
        || !pools.length || pools.some(pool => pool.activeTasks !== 0 || pool.pendingTasks !== 0)) return null;
    return { pid: status.pid, sessionCount: total,
      sessionId: root.sessionId, lifecycleRevision: root.lifecycleRevision,
      sessionModelRevision: root.sessionModelRevision, lastRunId: root.lastRunId,
      sessionStatus: root.status, activeRuns: 0, activeWork: Object.fromEntries(WORK.map(key => [key, work[key]])),
      writeCustodyCount: 0, activeWorkerTasks: 0, pendingWorkerTasks: 0, childOwnerCount: 0 };
  }
  const before = await snapshot();
  if (!before) return unavailable('execution_or_custody_not_idle');
  const turn = await readOutcome(request, binding);
  if (turn.status !== 'unknown') return { status: 'recoverable', turn };
  const outcome = await request('agent.wait', { runId: binding.runId, timeoutMs: 1 });
  if (outcome?.runId !== binding.runId || outcome.continuation?.status === 'pending'
      || outcome.continuation?.continuationRunId
      || outcome.continuation && outcome.continuation.status !== 'unavailable') {
    return unavailable('continuation_owned_or_recoverable');
  }
  if (outcome.continuation && (outcome.continuation.originalRunId !== binding.runId
      || outcome.continuation.requester?.sessionKey !== binding.sessionKey
      || outcome.continuation.requester.sessionId !== before.sessionId
      || outcome.continuation.requester.sessionLifecycleRevision !== before.lifecycleRevision)) {
    return unavailable('continuation_binding_changed');
  }
  const after = await snapshot();
  if (!after || JSON.stringify(before) !== JSON.stringify(after)) return unavailable('ownership_changed');
  return { schemaVersion: 1, status: 'orphaned', reason: 'orphaned_native_execution',
    runId: binding.runId, sessionKey: binding.sessionKey, agentId: binding.agentId,
    observedAt: new Date().toISOString(), nativeOutcome: 'unknown', effectOutcome: 'unknown',
    localOnly: true, ownership: after,
    lastNativeState: { turnStatus: turn.status, reason: turn.reason,
      continuationStatus: outcome.continuation?.status || 'not_retained',
      yielded: outcome.yielded === true } };
}

function assertOrphanEvidence(task, evidence, now = Date.now()) {
  const native = task.repository_context?.nativeAgent;
  const age = now - Date.parse(evidence?.observedAt);
  const state = evidence?.ownership;
  if (!native || native.origin !== 'openclaw-native-v1' || native.transport !== 'openclaw-chat-v1'
      || task.runtime_id !== 'openclaw' || task.parent_task_id
      || !['running', 'cancellation_requested'].includes(task.status)
      || evidence?.schemaVersion !== 1 || evidence.status !== 'orphaned'
      || evidence.reason !== 'orphaned_native_execution' || evidence.localOnly !== true
      || evidence.nativeOutcome !== 'unknown' || evidence.effectOutcome !== 'unknown'
      || evidence.applicationWorkerOwnership !== 'unowned'
      || evidence.runId !== native.runId || evidence.sessionKey !== native.sessionKey
      || evidence.agentId !== 'main' || !Number.isFinite(age) || age < 0 || age > 60000
      || typeof task.lifecycle_version !== 'string'
      || !state || !Number.isSafeInteger(state.pid) || state.pid < 1
      || typeof state.sessionId !== 'string' || !state.sessionId
      || typeof state.lifecycleRevision !== 'string' || !state.lifecycleRevision
      || !TERMINAL_SESSION.has(state.sessionStatus)
      || ['activeRuns', 'writeCustodyCount', 'activeWorkerTasks', 'pendingWorkerTasks', 'childOwnerCount']
        .some(key => state[key] !== 0)
      || WORK.some(key => state.activeWork?.[key] !== 0)
      || evidence.lastNativeState?.turnStatus !== 'unknown'
      || !['unavailable', 'not_retained'].includes(evidence.lastNativeState?.continuationStatus)) {
    throw new TypeError('Fresh, bound, idle native orphan evidence is required');
  }
}

async function settleNativeOrphan(pool, task, evidence, reason = 'orphaned_native_execution') {
  assertOrphanEvidence(task, evidence);
  if (!['orphaned_native_execution', 'orphaned-after-restart'].includes(reason)) {
    throw new TypeError('Invalid native orphan reason');
  }
  const { rows } = await pool.query(
    `WITH candidate AS (
       SELECT t.id, t.status AS previous_status, t.cancellation_state AS previous_cancellation,
         t.error_code AS previous_error, t.repository_context, t.sensitivity, r.id AS run_id
       FROM frost_agent_tasks t JOIN frost_agent_runs r ON r.task_id = t.id AND r.runtime_id = 'openclaw'
       WHERE t.id = $1 AND t.owner = $2 AND t.updated_at = $3
         AND t.status IN ('running', 'cancellation_requested')
         AND t.parent_task_id IS NULL AND t.runtime_id = 'openclaw'
         AND t.repository_context->'nativeAgent' = $4::jsonb
         AND t.status = $7 AND t.error_code IS NOT DISTINCT FROM $8
         AND r.status = 'running' AND r.completed_at IS NULL
         AND (SELECT count(*) FROM frost_agent_runs runs WHERE runs.task_id = t.id) = 1
         AND NOT EXISTS (SELECT 1 FROM frost_agent_tasks c WHERE c.parent_task_id = t.id
           AND c.status NOT IN ('completed','failed','cancelled'))
         AND NOT EXISTS (SELECT 1 FROM frost_agent_approvals a WHERE a.task_id = t.id
           AND a.status IN ('pending','resolving'))
         AND NOT EXISTS (SELECT 1 FROM frost_board_actions WHERE status = 'running')
       FOR UPDATE OF t, r
     ), stopped_run AS (
       UPDATE frost_agent_runs r SET status = 'cancelled', error_code = $9, result_summary = $5,
         completed_at = NOW()
       FROM candidate c WHERE r.id = c.run_id RETURNING c.id
     ), audit AS (
       INSERT INTO frost_agent_events(task_id,event_type,safe_summary,metadata,sensitivity)
       SELECT c.id,'task.cancelled_orphaned',$5,
         $6::jsonb || jsonb_build_object('previousStatus',c.previous_status,
           'previousCancellationState',c.previous_cancellation,'previousErrorCode',c.previous_error,
           'nativeReferences',c.repository_context->'nativeAgent','appRunId',c.run_id,
           'reconciledAt',NOW()),c.sensitivity
       FROM candidate c JOIN stopped_run s ON s.id = c.id RETURNING task_id,metadata
     )
     UPDATE frost_agent_tasks t SET status = 'cancelled', cancellation_state = 'orphaned',
       error_code = $9, current_activity = $5, result_summary = $5,
       repository_context = jsonb_set(t.repository_context,'{nativeOrphanReconciliation}',a.metadata),
       completed_at = NOW(), updated_at = NOW()
     FROM audit a WHERE t.id = a.task_id RETURNING t.*`,
    [task.id, task.owner, task.lifecycle_version, JSON.stringify(task.repository_context.nativeAgent),
      SUMMARY, JSON.stringify(evidence), task.status, task.error_code || null, reason],
  );
  return rows[0] || null;
}

module.exports = { observeNativeOrphan, assertOrphanEvidence, settleNativeOrphan };
