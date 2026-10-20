'use strict';

const MAX_GRAPH_NODES = 128;
const PAGE_SIZE = 50;
const ACTIVE = new Set(['queued', 'running']);
const TERMINAL = new Set(['done', 'failed', 'interrupted', 'killed', 'timeout']);
const text = (value, max = 1000) => typeof value === 'string'
  && value.trim() && value.length <= max ? value : null;

function rpcCancellationOutcome(value, runId) {
  if (!text(runId) || !value || value.runId !== runId || !['error', 'timeout'].includes(value.status)
      || value.stopReason !== 'rpc' || !Number.isFinite(value.endedAt) || value.endedAt < 0
      || value.yielded === true || value.pendingError
      || ['queue', 'gateway_draining'].includes(value.timeoutPhase)) return null;
  return { runId, status: value.status, stopReason: 'rpc', endedAt: value.endedAt };
}

function nativeCancellationBinding(session, sessionKey, agentId, runId) {
  if (session?.key !== sessionKey || session.agentId !== agentId || !text(session.sessionId)
      || session.lastRunId !== runId || session.hasActiveRun !== false
      || !Array.isArray(session.activeRunIds) || session.activeRunIds.length !== 0) return null;
  if (session.lifecycleRevision !== undefined && !text(session.lifecycleRevision)
      && !(Number.isSafeInteger(session.lifecycleRevision) && session.lifecycleRevision >= 0)) return null;
  return { sessionKey, sessionId: session.sessionId, agentId,
    ...(session.lifecycleRevision !== undefined ? { lifecycleRevision: session.lifecycleRevision } : {}) };
}

async function readNativeCancellation(request, sessionKey, agentId, events, runId) {
  const unavailable = reason => ({ status: 'unavailable', reason, physicalQuiescence: false });
  let before;
  let outcome;
  let notRetained = false;
  try {
    before = (await request('sessions.describe', { key: sessionKey, agentId }))?.session;
    const terminal = await request('agent.wait', { runId, timeoutMs: 1 });
    outcome = rpcCancellationOutcome(terminal, runId);
    notRetained = terminal?.runId === runId && terminal.status === 'timeout'
      && Object.keys(terminal).length === 2;
  } catch {
    outcome = null;
  }
  const projection = await readNativeProjection(request, sessionKey, agentId, events, runId);
  try {
    const after = (await request('sessions.describe', { key: sessionKey, agentId }))?.session;
    const binding = nativeCancellationBinding(before, sessionKey, agentId, runId);
    if (!binding || !nativeCancellationBinding(after, sessionKey, agentId, runId)
        || before.sessionId !== after.sessionId
        || before.lifecycleRevision !== after.lifecycleRevision
        || projection.graph?.nodes?.[0]?.sessionId !== before.sessionId
        || projection.graph.nodes[0].lifecycleRevision !== before.lifecycleRevision) {
      return { ...projection, cancellation: unavailable('root_binding_changed') };
    }
    return { ...projection, cancellation: outcome
      ? { status: 'terminal', ...binding, evidenceSource: 'runtime-wait',
        outcome, physicalQuiescence: false }
      : notRetained ? { ...unavailable('root_outcome_not_retained'), binding }
        : unavailable('root_outcome_unavailable') };
  } catch {
    return { ...projection, cancellation: unavailable('root_binding_unavailable') };
  }
}

async function readNativeGraph(request, sessionKey, agentId) {
  const unavailable = reason => ({
    status: 'unavailable', reason, complete: false, turnAttribution: 'unavailable', nodes: [],
  });
  try {
    const described = await request('sessions.describe', { key: sessionKey, agentId });
    const root = described?.session;
    if (root?.key !== sessionKey || !text(root.sessionId)) return unavailable('invalid_root');
    const nodes = [{ key: sessionKey, sessionId: root.sessionId, agentId,
      lifecycleRevision: root.lifecycleRevision }];
    const seen = new Set([sessionKey]);
    for (let index = 0; index < nodes.length; index++) {
      const parent = nodes[index];
      const parentBefore = await request('sessions.describe', { key: parent.key, agentId: parent.agentId });
      if (parentBefore?.session?.key !== parent.key || parentBefore.session.sessionId !== parent.sessionId
          || parentBefore.session.lifecycleRevision !== parent.lifecycleRevision) return unavailable('parent_changed');
      let offset = 0;
      let totalCount;
      for (;;) {
        const page = await request('sessions.list', {
          spawnedBy: parent.key, archived: 'all', limit: PAGE_SIZE, offset,
        });
        if (!page || !Array.isArray(page.sessions)
            || page.count !== page.sessions.length || !Number.isSafeInteger(page.totalCount)
            || page.totalCount < offset + page.count || typeof page.hasMore !== 'boolean'
            || page.hasMore && (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset)
            || !page.hasMore && page.nextOffset !== null
            || page.count > PAGE_SIZE || page.hasMore && page.count === 0) {
          return unavailable('invalid_page');
        }
        if (totalCount !== undefined && totalCount !== page.totalCount) return unavailable('changing_page');
        totalCount = page.totalCount;
        for (const row of page.sessions) {
          if (!text(row?.key) || !text(row.sessionId) || !text(row.agentId)
              || row.parentSessionKey !== parent.key || !text(row.parentSessionId)
              || row.spawnedBy !== parent.key || seen.has(row.key)) return unavailable('invalid_edge');
          if (row.parentSessionId !== parent.sessionId) continue;
          seen.add(row.key);
          nodes.push({
            key: row.key, sessionId: row.sessionId, agentId: row.agentId,
            lifecycleRevision: row.lifecycleRevision,
            parentSessionKey: parent.key, parentSessionId: parent.sessionId,
            status: ACTIVE.has(row.status) || TERMINAL.has(row.status) ? row.status : 'unknown',
            ...(text(row.subagentRunId) ? { subagentRunId: row.subagentRunId } : {}),
            ...(text(row.spawnParentRunId) ? { spawnParentRunId: row.spawnParentRunId } : {}),
            ...(text(row.lastRunId) ? { lastRunId: row.lastRunId } : {}),
            ...(['queued', 'running', 'interrupted', 'terminal'].includes(row.subagentExecutionStatus)
              ? { subagentExecutionStatus: row.subagentExecutionStatus } : {}),
            ...(['ok', 'error', 'timeout', 'unknown'].includes(row.subagentRunOutcome?.status)
              ? { subagentRunOutcome: { status: row.subagentRunOutcome.status,
                ...(['subagent-complete', 'subagent-error', 'subagent-killed'].includes(row.subagentRunOutcome.reason)
                  ? { reason: row.subagentRunOutcome.reason } : {}) } } : {}),
          });
          if (nodes.length > MAX_GRAPH_NODES) return unavailable('graph_limit');
        }
        const checked = await request('sessions.describe', { key: sessionKey, agentId });
        if (checked?.session?.sessionId !== root.sessionId
            || checked.session.lifecycleRevision !== root.lifecycleRevision) return unavailable('root_changed');
        const parentAfter = await request('sessions.describe', { key: parent.key, agentId: parent.agentId });
        if (parentAfter?.session?.key !== parent.key || parentAfter.session.sessionId !== parent.sessionId
            || parentAfter.session.lifecycleRevision !== parent.lifecycleRevision) return unavailable('parent_changed');
        if (!page.hasMore) {
          if (offset + page.count !== page.totalCount) return unavailable('incomplete_page');
          break;
        }
        if (page.nextOffset !== offset + page.count) return unavailable('invalid_offset');
        offset = page.nextOffset;
        if (offset > MAX_GRAPH_NODES) return unavailable('graph_limit');
      }
    }
    return {
      status: 'available', reason: null, complete: true, turnAttribution: 'unavailable', nodes,
      activeCount: nodes.slice(1).filter(row => ACTIVE.has(row.status)).length,
      unknownCount: nodes.slice(1).filter(row => row.status === 'unknown').length,
    };
  } catch {
    return unavailable('request_failed');
  }
}

function nativeTurnState(graph, runId) {
  const unavailable = reason => ({ status: 'unavailable', reason });
  if (graph.status !== 'available' || !graph.complete || !text(runId)
      || !Array.isArray(graph.nodes) || !graph.nodes.length) return unavailable('graph_unavailable');
  const currentRuns = new Map([[graph.nodes[0].key, runId]]);
  const children = [];
  let missing;
  for (const node of graph.nodes.slice(1)) {
    const parentRun = currentRuns.get(node.parentSessionKey);
    if (!parentRun) continue;
    if (!node.spawnParentRunId) { missing = 'birth_edge_unavailable'; continue; }
    if (node.spawnParentRunId !== parentRun) continue;
    if (!node.subagentRunId) { missing = 'child_run_unavailable'; continue; }
    currentRuns.set(node.key, node.subagentRunId);
    children.push(node);
    if (!node.subagentExecutionStatus) missing = 'child_run_unavailable';
  }
  if (missing) return { ...unavailable(missing), childCount: children.length, children };
  if (children.some(node => ['queued', 'running'].includes(node.subagentExecutionStatus))) {
    return { status: 'active', reason: null, childCount: children.length, children };
  }
  if (children.some(node => node.subagentExecutionStatus !== 'terminal'
      || !['ok', 'error', 'timeout'].includes(node.subagentRunOutcome?.status)
      || node.subagentRunOutcome.status === 'ok'
        && !['subagent-complete', 'subagent-error', 'subagent-killed'].includes(node.subagentRunOutcome.reason))) {
    return { ...unavailable('child_outcome_unavailable'), childCount: children.length, children };
  }
  const failed = children.some(node => node.subagentRunOutcome.status !== 'ok'
    || node.subagentRunOutcome.reason !== 'subagent-complete');
  return {
    status: failed ? 'failed' : 'settled',
    reason: failed ? 'child_failed' : null,
    childCount: children.length,
    children,
  };
}

function normalizeNativePending(replay, sessionKey, graph, agentId) {
  const unavailable = reason => ({ status: 'unavailable', reason, complete: false, items: [] });
  if (!replay || replay.sessionKey !== sessionKey || !Number.isSafeInteger(replay.updatedAtMs)
      || replay.updatedAtMs < 0 || !Array.isArray(replay.approvals)
      || typeof replay.truncated !== 'boolean') return unavailable('invalid_snapshot');
  if (replay.truncated) return unavailable('truncated');
  const seen = new Set();
  const items = [];
  for (const approval of replay.approvals) {
    const source = approval?.sourceSessionKey;
    const presentation = approval?.presentation;
    const sourceAgent = source === sessionKey ? agentId : graph.nodes.find(node => node.key === source)?.agentId;
    if (!text(approval?.id, 255) || seen.has(approval.id) || approval.status !== 'pending'
        || !text(source) || source !== sessionKey
          && (graph.status !== 'available' || !graph.nodes.some(node => node.key === source))
        || !Number.isSafeInteger(approval.createdAtMs) || approval.createdAtMs < 0
        || !Number.isSafeInteger(approval.expiresAtMs) || approval.expiresAtMs <= approval.createdAtMs
        || !presentation || !['plugin', 'exec', 'system-agent'].includes(presentation.kind)
        || !Array.isArray(presentation.allowedDecisions)
        || presentation.allowedDecisions.some(decision => !['allow-once', 'allow-always', 'deny'].includes(decision))
        || !presentation.allowedDecisions.includes('deny')) return unavailable('invalid_approval');
    const title = presentation.kind === 'exec' ? presentation.commandText : presentation.title;
    if (!text(title, 4000) || presentation.agentId != null
        && (!text(presentation.agentId, 255) || presentation.agentId !== sourceAgent)
        || ['description', 'detail', 'toolName', 'pluginId', 'scope', 'severity'].some(field =>
          presentation[field] != null && (typeof presentation[field] !== 'string'
            || presentation[field].length > 32768
            || Array.from(presentation[field]).length > 16384))) return unavailable('invalid_presentation');
    seen.add(approval.id);
    items.push({
      id: approval.id, sourceSessionKey: source, kind: presentation.kind,
      createdAtMs: approval.createdAtMs, expiresAtMs: approval.expiresAtMs,
      title, description: presentation.description || '',
      detail: presentation.detail || '', toolName: presentation.toolName || '',
      pluginId: presentation.pluginId || '', scope: presentation.scope || '', severity: presentation.severity || '',
      agentId: presentation.agentId || null,
      allowedDecisions: presentation.allowedDecisions.filter(decision => decision !== 'allow-always'),
    });
  }
  return { status: 'available', reason: null, complete: true, items };
}

async function readNativeProjection(request, sessionKey, agentId, events = [], runId) {
  let replay;
  try {
    const subscribed = await request('sessions.messages.subscribe', {
      key: sessionKey, agentId, subscriptionId: 'snfx-native-projection', includeApprovals: true,
    });
    replay = subscribed?.approvalReplay;
  } catch {
    replay = null;
  }
  const graph = await readNativeGraph(request, sessionKey, agentId);
  if (events.includes(null) || events.some(event => event?.sessionKey === sessionKey
      && (!['pending', 'terminal'].includes(event.phase) || !text(event.approval?.id, 255)
        || !Number.isSafeInteger(event.updatedAtMs)))) return {
    graph, approvals: { status: 'unavailable',
      reason: events.includes(null) ? 'event_limit' : 'invalid_event', complete: false, items: [] },
  };
  if (replay && Array.isArray(replay.approvals)
      && replay.approvals.every(item => text(item?.id, 255))) {
    const pending = new Map(replay.approvals.map(item => [item.id, item]));
    const terminal = new Set();
    for (const event of events) {
      if (event?.sessionKey !== sessionKey || !text(event.approval?.id, 255)
          || !Number.isSafeInteger(event.updatedAtMs)) continue;
      if (event.phase === 'terminal') {
        terminal.add(event.approval.id);
        pending.delete(event.approval.id);
      } else if (event.phase === 'pending' && !terminal.has(event.approval.id)
          && event.updatedAtMs >= replay.updatedAtMs) {
        pending.set(event.approval.id, { ...event.approval,
          sourceSessionKey: event.approval.sourceSessionKey || event.sourceSessionKey });
      }
    }
    replay = { ...replay, approvals: [...pending.values()] };
  }
  return { graph, turn: nativeTurnState(graph, runId),
    approvals: normalizeNativePending(replay, sessionKey, graph, agentId) };
}

async function resolveNativeApproval(request, sessionKey, agentId, binding, decision, events = []) {
  const projection = await readNativeProjection(request, sessionKey, agentId, events);
  const pending = projection.approvals.items.find(item => item.id === binding.id
    && item.sourceSessionKey === binding.sourceSessionKey && item.kind === binding.kind);
  if (projection.approvals.status !== 'available' || !pending
      || pending.kind !== 'plugin'
      || !pending.allowedDecisions.includes(decision) || pending.expiresAtMs <= Date.now()) {
    return { ok: false, reason: 'native_approval_unavailable', projection };
  }
  const receipt = await request('plugin.approval.resolve', { id: pending.id, decision });
  if (receipt?.ok !== true) return { ok: false, reason: 'native_decision_unconfirmed', projection };
  return { ok: true, projection, decisionSubmitted: true };
}

async function abortNativeTurn(request, sessionKey, agentId, runId) {
  if (!text(runId)) return { status: 'unavailable', reason: 'run_id_unavailable', physicalQuiescence: false };
  let acknowledged = 0;
  const stop = async target => {
    try {
      const receipt = await request('sessions.abort', target);
      if (receipt?.ok === true && !Object.hasOwn(receipt, 'warning')
          && (receipt.status === 'aborted' && receipt.abortedRunId === target.runId
            || receipt.status === 'no-active-run' && receipt.abortedRunId === null)) acknowledged++;
    } catch {
      // Other exact, owner-bound run stops can still be attempted.
    }
  };
  await stop({ key: sessionKey, agentId, runId });
  const graph = await readNativeGraph(request, sessionKey, agentId);
  const turn = nativeTurnState(graph, runId);
  const targets = (turn.children || []).filter(node =>
    !['terminal', 'interrupted'].includes(node.subagentExecutionStatus)).map(node => ({
    key: node.key, agentId: node.agentId, runId: node.subagentRunId,
  }));
  for (const target of targets) await stop(target);
  return {
    status: acknowledged === targets.length + 1 && turn.status !== 'unavailable'
      ? 'acknowledged' : 'incomplete',
    acknowledged, requested: targets.length + 1, physicalQuiescence: false,
  };
}

module.exports = { readNativeProjection, readNativeCancellation, rpcCancellationOutcome, nativeCancellationBinding,
  resolveNativeApproval, nativeTurnState, abortNativeTurn };
