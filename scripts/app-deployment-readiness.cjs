'use strict';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIVE_TASKS = new Set(['running', 'waiting_for_approval', 'cancellation_requested']);
const IDLE_LINK_MS = 15 * 60 * 1000;
const COUNTERS = Object.freeze([
  'rootRequests', 'cronRuns', 'sessionMutations', 'terminalPersistence', 'lifecycleWrites',
]);
const STATE_FIELDS = Object.freeze([
  'activeAppTasks', 'activeNativeTasks', 'correlatedNativeTasks',
  'uncorrelatedNativeTasks', 'activeBoardActions', 'resolvingApprovals',
  'inconsistentRunningRuns', 'activeRunsWithInactiveTasks',
]);

function refusal(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function inspectNativeInventory(pages, status, expectedPid, now = Date.now()) {
  if (!Array.isArray(pages) || !pages.length || !Number.isInteger(expectedPid)
      || !status || status.pid !== expectedPid) {
    throw refusal('NATIVE_INVENTORY_UNVERIFIABLE', 'Native runtime identity or inventory is unavailable');
  }
  const total = pages[0].totalCount;
  const sessions = [];
  let offset = 0;
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index];
    if (!page || !Array.isArray(page.sessions) || page.totalCount !== total
        || page.count !== page.sessions.length
        || page.hasMore !== (index < pages.length - 1)
        || (page.hasMore && (!Number.isInteger(page.nextOffset) || page.nextOffset !== offset + page.count))) {
      throw refusal('NATIVE_INVENTORY_UNVERIFIABLE', 'Native session inventory is incomplete');
    }
    offset += page.count;
    sessions.push(...page.sessions);
  }
  if (!Number.isInteger(total) || total < 0 || sessions.length !== total
      || sessions.some(session => !session || typeof session.key !== 'string' || !session.key
        || typeof session.hasActiveRun !== 'boolean'
        || (session.activeRunIds !== undefined
          && (!Array.isArray(session.activeRunIds) || session.activeRunIds.some(id => !UUID.test(id))
            || session.hasActiveRun !== (session.activeRunIds.length > 0))))
      || new Set(sessions.map(session => session.key)).size !== total) {
    throw refusal('NATIVE_INVENTORY_UNVERIFIABLE', 'Native session inventory is inconsistent');
  }
  const activeRunIds = sessions.flatMap(session => session.activeRunIds || []);
  const unknownRunSessions = [];
  const idleUnknownRunSessions = [];
  for (const session of sessions.filter(item => item.hasActiveRun && item.activeRunIds === undefined)) {
    const timestamps = [session.lastActivityAt, session.lastInteractionAt, session.updatedAt]
      .filter(value => Number.isSafeInteger(value) && value > 0 && value <= now);
    const invalidTimestamp = [session.lastActivityAt, session.lastInteractionAt, session.updatedAt]
      .some(value => value != null && (!Number.isSafeInteger(value) || value <= 0 || value > now));
    const lastActivity = Number.isSafeInteger(session.lastActivityAt) && session.lastActivityAt > 0
      && !invalidTimestamp ? Math.max(...timestamps) : null;
    const entry = {
      key: session.key,
      agentId: typeof session.agentId === 'string' && session.agentId ? session.agentId : null,
    };
    if (lastActivity !== null && now - lastActivity >= IDLE_LINK_MS) {
      idleUnknownRunSessions.push({ ...entry, ageSeconds: Math.floor((now - lastActivity) / 1000) });
    } else {
      unknownRunSessions.push(entry);
    }
  }
  if (new Set(activeRunIds).size !== activeRunIds.length) {
    throw refusal('NATIVE_INVENTORY_UNVERIFIABLE', 'Native active-run inventory is ambiguous');
  }
  const work = status.shutdownBudget?.activeWork;
  const maintenanceEvidenceComplete = Boolean(work)
    && COUNTERS.every(key => Number.isSafeInteger(work[key]) && work[key] >= 0)
    && Array.isArray(status.shutdownBudget?.writeCustody)
    && Array.isArray(status.degradedPlugins);
  return {
    activeRunIds,
    sessionCount: total,
    activeRunCount: activeRunIds.length,
    unknownRunCount: unknownRunSessions.length,
    unknownRunSessions,
    idleUnknownRunSessions,
    maintenanceEvidenceState: maintenanceEvidenceComplete ? 'complete' : 'unavailable',
    activeWork: maintenanceEvidenceComplete
      ? Object.fromEntries(COUNTERS.map(key => [key, work[key]])) : null,
    writeCustodyCount: maintenanceEvidenceComplete ? status.shutdownBudget.writeCustody.length : null,
    degradedPluginsCount: maintenanceEvidenceComplete ? status.degradedPlugins.length : null,
  };
}

function applicationStateQuery(activeRunIds, unknownTaskIds = []) {
  if (!Array.isArray(activeRunIds) || activeRunIds.some(id => !UUID.test(id))) {
    throw refusal('NATIVE_INVENTORY_UNVERIFIABLE', 'Native run identifiers are invalid');
  }
  if (!Array.isArray(unknownTaskIds) || unknownTaskIds.some(id => !UUID.test(id))) {
    throw refusal('APP_STATE_UNVERIFIABLE', 'Unknown native task identifiers are invalid');
  }
  const activeRunsJson = JSON.stringify(activeRunIds);
  const unknownTasksJson = JSON.stringify(unknownTaskIds);
  return `
WITH active_native_runs AS (
  SELECT value AS run_id
  FROM jsonb_array_elements_text('${activeRunsJson}'::jsonb)
),
idle_unknown_tasks AS (
  SELECT t.id, t.agent_id, GREATEST(t.updated_at, COALESCE(MAX(e.created_at), t.updated_at)) AS last_activity
  FROM frost_agent_tasks t
  LEFT JOIN frost_agent_events e ON e.task_id = t.id
  WHERE t.id IN (SELECT value::uuid FROM jsonb_array_elements_text('${unknownTasksJson}'::jsonb))
    AND t.runtime_id = 'openclaw'
    AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
    AND t.status IN ('queued', 'running', 'delegated', 'waiting_for_approval', 'cancellation_requested')
    AND NOT EXISTS (SELECT 1 FROM active_native_runs n
      WHERE n.run_id = t.repository_context->'nativeAgent'->>'runId')
  GROUP BY t.id
  HAVING GREATEST(t.updated_at, COALESCE(MAX(e.created_at), t.updated_at)) <= NOW() - INTERVAL '15 minutes'
),
task_state AS (
  SELECT t.id, t.status, t.runtime_id, t.parent_task_id, t.sensitivity,
         t.repository_context->'nativeAgent'->>'origin' AS native_origin,
         t.repository_context->'nativeAgent'->>'runId' AS native_run_id,
         COUNT(DISTINCT r.id)::int AS run_count,
         COUNT(DISTINCT r.id) FILTER (WHERE r.runtime_id = t.runtime_id AND r.status = 'running'
           AND r.completed_at IS NULL)::int AS running_run_count,
         COUNT(DISTINCT a.id) FILTER (WHERE a.status = 'pending')::int AS pending_approval_count
  FROM frost_agent_tasks t
  LEFT JOIN frost_agent_runs r ON r.task_id = t.id
  LEFT JOIN frost_agent_approvals a ON a.task_id = t.id
  WHERE (t.status IN ('running', 'waiting_for_approval', 'cancellation_requested')
    OR (t.status IN ('queued', 'delegated') AND t.runtime_id = 'openclaw'
      AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'))
    AND NOT EXISTS (SELECT 1 FROM idle_unknown_tasks idle WHERE idle.id = t.id)
  GROUP BY t.id
),
native_tasks AS (
  SELECT *, COALESCE(native_origin = 'openclaw-native-v1' AND runtime_id = 'openclaw'
    AND parent_task_id IS NULL AND sensitivity = 'private'
    AND native_run_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$', false)
    AS has_valid_binding
  FROM task_state
),
active_run_task_conflicts AS (
  SELECT COUNT(*)::int AS count
  FROM active_native_runs n
  JOIN frost_agent_tasks t
    ON t.repository_context->'nativeAgent'->>'runId' = n.run_id
   AND t.repository_context->'nativeAgent'->>'origin' = 'openclaw-native-v1'
  WHERE t.status NOT IN ('queued', 'running', 'delegated', 'waiting_for_approval', 'cancellation_requested')
),
inconsistent_running_runs AS (
  SELECT COUNT(*)::int AS count
  FROM frost_agent_runs r
  JOIN frost_agent_tasks t ON t.id = r.task_id
  WHERE r.status = 'running' AND r.completed_at IS NULL
    AND (t.status NOT IN ('running', 'waiting_for_approval', 'cancellation_requested')
      OR t.runtime_id <> r.runtime_id)
)
SELECT json_build_object(
  'activeAppTasks', (SELECT COUNT(*)::int FROM native_tasks WHERE NOT has_valid_binding),
  'activeNativeTasks', (SELECT COUNT(*)::int FROM native_tasks WHERE has_valid_binding),
  'correlatedNativeTasks', (SELECT COUNT(*)::int FROM native_tasks t
    WHERE has_valid_binding
      AND EXISTS (SELECT 1 FROM active_native_runs n WHERE n.run_id = t.native_run_id)
      AND run_count = 1 AND running_run_count = 1
      AND (status <> 'waiting_for_approval' OR pending_approval_count > 0)),
  'uncorrelatedNativeTasks', (SELECT COUNT(*)::int FROM native_tasks t
    WHERE has_valid_binding
      AND (NOT EXISTS (SELECT 1 FROM active_native_runs n WHERE n.run_id = t.native_run_id)
        OR run_count <> 1 OR running_run_count <> 1
        OR (status = 'waiting_for_approval' AND pending_approval_count = 0))),
  'activeBoardActions', (SELECT COUNT(*)::int FROM frost_board_actions WHERE status = 'running'),
  'resolvingApprovals', (SELECT COUNT(*)::int FROM frost_agent_approvals WHERE status = 'resolving'),
  'inconsistentRunningRuns', (SELECT count FROM inconsistent_running_runs),
  'activeRunsWithInactiveTasks', (SELECT count FROM active_run_task_conflicts),
  'idleUnknownTasks', (SELECT COALESCE(json_agg(json_build_object(
      'id', id, 'agentId', agent_id, 'ageSeconds', FLOOR(EXTRACT(EPOCH FROM (NOW() - last_activity)))::bigint
    ) ORDER BY id), '[]'::json) FROM idle_unknown_tasks)
)::text;
`.trim();
}

function deploymentDecision(native, state, { requireNativeIdle = false } = {}) {
  if (!native || !state || STATE_FIELDS.some(key => !Number.isSafeInteger(state[key]) || state[key] < 0)
      || !Number.isSafeInteger(native.activeRunCount) || native.activeRunCount < 0
      || !Number.isSafeInteger(native.unknownRunCount) || native.unknownRunCount < 0
      || !Array.isArray(native.unknownRunSessions)
      || native.unknownRunCount !== native.unknownRunSessions.length) {
    throw refusal('APP_STATE_UNVERIFIABLE', 'Application execution state is unavailable or malformed');
  }
  if (state.correlatedNativeTasks + state.uncorrelatedNativeTasks !== state.activeNativeTasks
      || state.correlatedNativeTasks > state.activeNativeTasks) {
    throw refusal('APP_STATE_UNVERIFIABLE', 'Application/native task correlation is inconsistent');
  }
  const reasons = [];
  if (state.activeAppTasks > 0) reasons.push('APP_TASK_IN_FLIGHT');
  if (native.activeRunCount > 0) reasons.push('NATIVE_RUN_IN_FLIGHT');
  if (native.unknownRunCount > 0) reasons.push('NATIVE_RUN_LINK_UNKNOWN');
  if (state.activeBoardActions > 0) reasons.push('APP_EFFECT_IN_FLIGHT');
  if (state.resolvingApprovals > 0) reasons.push('APPROVAL_TRANSITION_IN_FLIGHT');
  if (state.uncorrelatedNativeTasks > 0) reasons.push('NATIVE_TASK_UNCORRELATED');
  if (state.activeRunsWithInactiveTasks > 0) {
    reasons.push('TASK_RUN_STATE_INCONSISTENT');
  }
  if (requireNativeIdle) {
    if (native.maintenanceEvidenceState !== 'complete') {
      reasons.push('NATIVE_MAINTENANCE_UNVERIFIABLE');
    } else if (native.activeRunCount > 0
        || COUNTERS.some(key => native.activeWork[key] !== 0)
        || native.writeCustodyCount > 0 || native.degradedPluginsCount > 0) {
      reasons.push('NATIVE_MAINTENANCE_BUSY');
    }
  }
  return {
    schemaVersion: 1,
    observedAt: new Date().toISOString(),
    evidenceState: 'complete',
    decision: reasons.length ? 'blocked' : 'ready',
    reasonCodes: reasons,
    native: {
      sessionCount: native.sessionCount,
      activeRunCount: native.activeRunCount,
      unknownRunCount: native.unknownRunCount,
      unknownRunSessions: native.unknownRunSessions,
      maintenanceEvidenceState: native.maintenanceEvidenceState,
      activeWork: native.activeWork,
      writeCustodyCount: native.writeCustodyCount,
      degradedPluginsCount: native.degradedPluginsCount,
    },
    application: Object.fromEntries(STATE_FIELDS.map(key => [key, state[key]])),
  };
}

function unavailableDecision(code) {
  return {
    schemaVersion: 1,
    observedAt: new Date().toISOString(),
    evidenceState: 'unavailable',
    decision: 'blocked',
    reasonCodes: [code],
  };
}

module.exports = {
  COUNTERS,
  STATE_FIELDS,
  applicationStateQuery,
  deploymentDecision,
  inspectNativeInventory,
  refusal,
  unavailableDecision,
};
