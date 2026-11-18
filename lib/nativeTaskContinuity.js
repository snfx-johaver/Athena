'use strict';

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const NATIVE_TIMING_FIELDS = new Set(['connectMs', 'admissionMs', 'sessionPreparationMs',
  'subscriptionMs', 'dispatchMs', 'dispatchToFirstStatusMs', 'timeToFirstToolMs',
  'agentWaitMs', 'requestMessageBytes', 'totalMs']);
const NATIVE_MILESTONES = new Set(['connected', 'admitted', 'session_prepared', 'subscribed',
  'accepted', 'first_status', 'first_tool', 'terminal']);

function nativeTaskContinuity(task, snapshot) {
  const native = task.repository_context.nativeAgent;
  const unavailable = reason => ({ version: 1, status: 'unavailable', reason,
    executionOwner: 'openclaw', replayAllowed: false });
  if (!snapshot) return unavailable('private_task_snapshot_unavailable');
  if (snapshot.task_id !== task.id || snapshot.status !== task.status || snapshot.sensitivity !== task.sensitivity
      || String(snapshot.updated_at) !== String(task.updated_at)
      || snapshot.native_run_id !== native.runId || snapshot.native_session_key !== native.sessionKey
      || !Array.isArray(snapshot.events) || snapshot.events.some(event => event.task_id !== task.id)) {
    return unavailable('task_snapshot_changed');
  }
  const retained = snapshot.events.slice(0, 50).filter(event =>
    (!event.runtime_run_id || event.runtime_run_id === native.runId)
      && (!event.submitted_run_id || event.submitted_run_id === native.runId));
  const evidence = retained.map(event => {
    const elapsed = event.milestone_elapsed_ms === null || event.milestone_elapsed_ms === undefined
      ? NaN : Number(event.milestone_elapsed_ms);
    const timingSource = event.native_timings;
    const nativeTimings = timingSource && typeof timingSource === 'object' && !Array.isArray(timingSource)
      ? Object.fromEntries(Object.entries(timingSource).filter(([key, value]) =>
        NATIVE_TIMING_FIELDS.has(key) && Number.isFinite(value) && value >= 0)
        .map(([key, value]) => [key, Math.round(value)]))
      : {};
    return { eventId: String(event.id), type: event.event_type,
      summary: event.safe_summary, createdAt: event.created_at,
      ...(NATIVE_MILESTONES.has(event.milestone) ? { milestone: event.milestone } : {}),
      ...(Number.isFinite(elapsed) && elapsed >= 0 ? { milestoneElapsedMs: Math.round(elapsed) } : {}),
      ...(Object.keys(nativeTimings).length ? { nativeTimings } : {}) };
  });
  const latest = task.native_projection;
  const terminal = TERMINAL.has(task.status);
  const orphaned = task.cancellation_state === 'orphaned';
  const approvals = task.native_pending_approvals;
  const kind = orphaned ? 'review_unknown_effects' : terminal ? 'read_retained_result'
    : task.status === 'queued' ? 'await_native_dispatch'
      : approvals?.length ? 'review_native_approval'
        : latest?.turn?.status === 'active' ? 'observe_native_run' : 'reconcile_native_run';
  return {
    version: 1, status: 'available', executionOwner: 'openclaw', replayAllowed: false,
    scope: { taskId: task.id, conversationId: native.conversationId, sessionKey: native.sessionKey,
      runId: native.runId, sensitivity: task.sensitivity, grantsAuthority: false },
    goal: snapshot.goal,
    constraints: { source: 'original-user-intent', interpretationOwner: 'openclaw',
      ...(Object.hasOwn(native, 'capabilityScope') ? { requestedCapabilityScope: native.capabilityScope } : {}),
      authorizationReferencesAreGrants: false },
    progress: { status: task.status, percent: task.progress, activity: task.current_activity,
      updatedAt: snapshot.updated_at },
    evidence: { source: 'persisted-task-events', truncated: snapshot.events.length > 50, items: evidence },
    handoff: { status: terminal ? 'terminal' : 'pending', outcome: orphaned ? 'unknown' : task.status,
      ...(orphaned ? { lifecycleStatus: 'cancelled_orphaned', nativeOutcome: 'unknown', effectOutcome: 'unknown' } : {}),
      result: terminal ? task.result_summary : null,
      context: 'this-task-and-native-session-only', effectVerification: 'unavailable',
      transcriptIncluded: false, evidenceEventIds: evidence.map(item => item.eventId) },
    nextSteps: [{ kind, taskId: task.id, runId: native.runId, replay: false }],
  };
}

module.exports = { nativeTaskContinuity };
