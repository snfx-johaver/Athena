'use strict';

const MAX_GRAPH_NODES = 128;
const PAGE_SIZE = 50;
const ACTIVE = new Set(['queued', 'running']);
const TERMINAL = new Set(['done', 'failed', 'interrupted', 'killed', 'timeout']);
const text = (value, max = 1000) => typeof value === 'string'
  && value.trim() && value.length <= max ? value : null;

function nativeContinuation(value, binding) {
  const unavailable = reason => ({ status: 'unavailable', reason });
  const proof = value?.continuation;
  if (!binding || !text(binding.runId) || !text(binding.sessionKey)
      || !text(binding.sessionId) || !text(binding.sessionLifecycleRevision)) {
    return unavailable('requester_binding_unavailable');
  }
  if (value?.runId !== binding.runId || proof?.version !== 1
      || proof.originalRunId !== binding.runId
      || proof.requester?.sessionKey !== binding.sessionKey
      || proof.requester.sessionId !== binding.sessionId
      || proof.requester.sessionLifecycleRevision !== binding.sessionLifecycleRevision) {
    return unavailable('continuation_binding_mismatch');
  }
  if (!['pending', 'unavailable', 'visible', 'failure', 'cancelled'].includes(proof.status)) {
    return unavailable('continuation_status_invalid');
  }
  if (proof.status === 'unavailable') return unavailable('continuation_not_retained');
  const batch = proof.batch;
  if (batch !== undefined && (!Array.isArray(batch.runIds) || !batch.runIds.length
      || batch.runIds.some(id => !text(id)) || new Set(batch.runIds).size !== batch.runIds.length
      || !Number.isSafeInteger(batch.yieldGeneration) || batch.yieldGeneration < 1
      || !Number.isSafeInteger(batch.attempt) || batch.attempt < 0)) {
    return unavailable('continuation_batch_invalid');
  }
  let cancellation;
  if (proof.status === 'cancelled') {
    const value = proof.cancellation;
    if (!Number.isFinite(value?.requestedAt) || value.requestedAt < 0) {
      return unavailable('continuation_cancellation_invalid');
    }
    if (value.status === 'revoked-before-admission') {
      if (proof.continuationRunId !== undefined || value.runId !== undefined
          || value.terminalOutcome !== undefined || value.terminalAt !== undefined) {
        return unavailable('continuation_cancellation_invalid');
      }
      cancellation = { requestedAt: value.requestedAt, status: value.status };
    } else if (value.status === 'terminal' && text(proof.continuationRunId)
        && proof.continuationRunId !== binding.runId && value.runId === proof.continuationRunId
        && ['aborted', 'completed', 'error'].includes(value.terminalOutcome)
        && Number.isFinite(value.terminalAt) && value.terminalAt >= value.requestedAt) {
      cancellation = { requestedAt: value.requestedAt, status: value.status,
        runId: value.runId, terminalOutcome: value.terminalOutcome, terminalAt: value.terminalAt };
    } else {
      return unavailable('continuation_cancellation_invalid');
    }
  }
  if (proof.status !== 'visible') {
    return { version: 1, status: proof.status, originalRunId: binding.runId,
      requester: { ...proof.requester },
      ...(batch ? { batch: { runIds: [...batch.runIds], yieldGeneration: batch.yieldGeneration,
        attempt: batch.attempt } } : {}),
      ...(cancellation ? { cancellation,
        ...(proof.continuationRunId ? { continuationRunId: proof.continuationRunId } : {}) } : {}),
      ...(text(proof.reason) ? { reason: proof.reason } : {}) };
  }
  const receipt = proof.terminalReceipt;
  if (!batch || batch.attempt < 1 || proof.cancellation !== undefined
      || !text(proof.continuationRunId) || proof.continuationRunId === binding.runId
      || receipt?.runId !== proof.continuationRunId || receipt.sessionId !== binding.sessionId
      || receipt.terminalDisposition !== 'visible'
      || proof.terminalReply?.disposition !== 'visible' || !text(proof.terminalReply.text, 20000)) {
    return unavailable('continuation_terminal_invalid');
  }
  const lineage = proof.lineage;
  if (!Array.isArray(lineage) || !lineage.length || lineage.length > MAX_GRAPH_NODES) {
    return unavailable('continuation_lineage_invalid');
  }
  const requesterRuns = new Set([binding.runId]);
  const children = new Set();
  let previousRun = binding.runId;
  for (const edge of lineage) {
    const selected = edge?.batch;
    if (edge?.originalRunId !== previousRun || !text(edge.continuationRunId)
        || requesterRuns.has(edge.continuationRunId)
        || !Array.isArray(selected?.runIds) || !selected.runIds.length
        || selected.runIds.some(id => !text(id) || children.has(id) || requesterRuns.has(id))
        || new Set(selected.runIds).size !== selected.runIds.length
        || !Number.isSafeInteger(selected.yieldGeneration) || selected.yieldGeneration < 1
        || !Number.isSafeInteger(selected.attempt) || selected.attempt < 1) {
      return unavailable('continuation_lineage_invalid');
    }
    for (const id of selected.runIds) children.add(id);
    if (children.has(edge.continuationRunId)
        || children.size + requesterRuns.size >= MAX_GRAPH_NODES) {
      return unavailable('continuation_lineage_invalid');
    }
    requesterRuns.add(edge.continuationRunId);
    previousRun = edge.continuationRunId;
  }
  const first = lineage[0].batch;
  if (previousRun !== proof.continuationRunId || first.yieldGeneration !== batch.yieldGeneration
      || first.attempt !== batch.attempt || first.runIds.length !== batch.runIds.length
      || first.runIds.some((id, index) => id !== batch.runIds[index])) {
    return unavailable('continuation_lineage_invalid');
  }
  return { version: 1, status: 'visible', originalRunId: binding.runId,
    requester: { ...proof.requester },
    batch: { runIds: [...batch.runIds], yieldGeneration: batch.yieldGeneration, attempt: batch.attempt },
    continuationRunId: proof.continuationRunId,
    lineage: lineage.map(edge => ({ originalRunId: edge.originalRunId,
      continuationRunId: edge.continuationRunId, batch: { runIds: [...edge.batch.runIds],
        yieldGeneration: edge.batch.yieldGeneration, attempt: edge.batch.attempt } })),
    terminalReceipt: receipt, terminalReply: proof.terminalReply };
}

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

async function readNativeCancellation(request, sessionKey, agentId, events, runId, continuationEnabled = false) {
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
  const projection = await readNativeProjection(request, sessionKey, agentId, events, runId, continuationEnabled);
  try {
    const after = (await request('sessions.describe', { key: sessionKey, agentId }))?.session;
    if (continuationEnabled && projection.continuation?.status === 'cancelled') {
      const proof = projection.continuation;
      const current = session => session?.key === sessionKey && session.agentId === agentId
        && session.sessionId === proof.requester.sessionId
        && session.lifecycleRevision === proof.requester.sessionLifecycleRevision
        && session.hasActiveRun === false && Array.isArray(session.activeRunIds)
        && session.activeRunIds.length === 0;
      if (proof.originalRunId === runId && current(before) && current(after)
          && projection.graph?.nodes?.[0]?.sessionId === proof.requester.sessionId
          && projection.graph.nodes[0].lifecycleRevision === proof.requester.sessionLifecycleRevision) {
        return { ...projection, cancellation: { status: 'terminal', runId, sessionKey,
          sessionId: proof.requester.sessionId, agentId,
          lifecycleRevision: proof.requester.sessionLifecycleRevision,
          evidenceSource: 'durable-native-continuation', continuation: proof,
          physicalQuiescence: false } };
      }
      return { ...projection, cancellation: unavailable('continuation_requester_active_or_changed') };
    }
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

function nativeTurnState(graph, runId, continuation) {
  const unavailable = reason => ({ status: 'unavailable', reason });
  if (graph.status !== 'available' || !graph.complete || !text(runId)
      || !Array.isArray(graph.nodes) || !graph.nodes.length) return unavailable('graph_unavailable');
  const requesterRuns = new Set([runId]);
  const selectedChildren = new Map();
  if (continuation?.status === 'visible') {
    for (const edge of continuation.lineage) {
      requesterRuns.add(edge.originalRunId);
      requesterRuns.add(edge.continuationRunId);
      for (const child of edge.batch.runIds) selectedChildren.set(child, edge.originalRunId);
    }
  }
  const currentRuns = new Map([[graph.nodes[0].key, requesterRuns]]);
  const children = [];
  let missing;
  for (const node of graph.nodes.slice(1)) {
    const parentRun = currentRuns.get(node.parentSessionKey);
    if (!parentRun) continue;
    if (!node.spawnParentRunId) { missing = 'birth_edge_unavailable'; continue; }
    if (!parentRun.has(node.spawnParentRunId)) continue;
    if (!node.subagentRunId) { missing = 'child_run_unavailable'; continue; }
    if (continuation?.status === 'visible' && node.parentSessionKey === graph.nodes[0].key
        && selectedChildren.get(node.subagentRunId) !== node.spawnParentRunId) {
      missing = 'continuation_child_binding_mismatch';
      continue;
    }
    selectedChildren.delete(node.subagentRunId);
    currentRuns.set(node.key, new Set([node.subagentRunId]));
    children.push(node);
    if (!node.subagentExecutionStatus) missing = 'child_run_unavailable';
  }
  if (selectedChildren.size) missing = 'continuation_child_unavailable';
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

async function readNativeProjection(request, sessionKey, agentId, events = [], runId, continuationEnabled = false) {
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
  let continuation = { status: 'unavailable', reason: 'continuation_not_requested' };
  const root = graph.nodes?.[0];
  if (continuationEnabled && text(runId) && graph.status === 'available' && graph.complete
      && text(root?.lifecycleRevision)) {
    try {
      const receipt = await request('agent.wait', { runId, timeoutMs: 1 });
      continuation = nativeContinuation(receipt, { runId, sessionKey,
        sessionId: root.sessionId, sessionLifecycleRevision: root.lifecycleRevision });
      const after = (await request('sessions.describe', { key: sessionKey, agentId }))?.session;
      if (after?.sessionId !== root.sessionId || after.lifecycleRevision !== root.lifecycleRevision) {
        continuation = { status: 'unavailable', reason: 'requester_binding_changed' };
      }
    } catch {
      continuation = { status: 'unavailable', reason: 'continuation_request_failed' };
    }
  }
  return { graph, turn: nativeTurnState(graph, runId, continuation), continuation,
    approvals: normalizeNativePending(replay, sessionKey, graph, agentId) };
}

async function resolveNativeApproval(request, sessionKey, agentId, binding, decision, events = [], deadlineMs = 1500) {
  const projection = await readNativeProjection(request, sessionKey, agentId, events);
  const pending = projection.approvals.items.find(item => item.id === binding.id
    && item.sourceSessionKey === binding.sourceSessionKey && item.kind === binding.kind);
  if (projection.approvals.status !== 'available' || !pending
      || !['plugin', 'exec'].includes(pending.kind)
      || !pending.allowedDecisions.includes(decision) || pending.expiresAtMs <= Date.now()) {
    return { ok: false, reason: 'native_approval_unavailable', projection };
  }
  let receipt = null;
  let receiptError = null;
  try {
    const method = pending.kind === 'exec' ? 'exec.approval.resolve' : 'plugin.approval.resolve';
    receipt = await request(method, { id: pending.id, decision });
  } catch (error) {
    receiptError = error;
  }
  if (receipt?.ok === true) return { ok: true, projection, decisionSubmitted: true };
  // The Gateway can apply a deny and still answer the resolve with 'unknown or expired approval id'.
  // Only the Gateway's own terminal record for this exact approval (denied/deny) proves it; a vanished
  // item alone could be an expiry or another reviewer's allow. Never applied to allow.
  if (decision === 'deny' && await nativeDenyConfirmed(events, sessionKey, pending, deadlineMs)) {
    return { ok: true, projection, decisionSubmitted: true, denyConfirmed: true };
  }
  const refreshed = await readNativeProjection(request, sessionKey, agentId, events).catch(() => projection);
  return { ok: false, reason: 'native_decision_unconfirmed', projection: refreshed,
    ...(receiptError ? { code: 'gateway_error' } : {}) };
}

async function nativeDenyConfirmed(events, sessionKey, pending, waitMs) {
  const confirmed = () => events.some(event => event?.sessionKey === sessionKey && event.phase === 'terminal'
    && (typeof event.sourceSessionKey === 'string'
      ? event.sourceSessionKey === pending.sourceSessionKey
      : event.sessionKey === pending.sourceSessionKey)
    && event.approval?.id === pending.id && event.approval.status === 'denied'
    && event.approval.decision === 'deny');
  const until = Date.now() + waitMs;
  while (!confirmed() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
  return confirmed();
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

function acceptedHistorySpawn(message) {
  if (message?.role !== 'toolResult' || message.isError === true
      || !['sessions_spawn', 'tool_call', 'dispatch_action'].includes(message.toolName)) return null;
  const invalid = { invalid: true };
  if (message.__openclaw?.truncated === true) return invalid;
  let result = message.details;
  if (!result) {
    const body = typeof message.content === 'string' ? message.content
      : Array.isArray(message.content) ? message.content.filter(block => block?.type === 'text'
        && typeof block.text === 'string').map(block => block.text).join('\n') : '';
    try { result = JSON.parse(body); } catch { return invalid; }
  }
  result = result?.details || result;
  const wrapped = ['tool_call', 'dispatch_action'].includes(message.toolName);
  const name = wrapped ? result?.tool?.name : message.toolName;
  if (name !== 'sessions_spawn') return null;
  if (wrapped) result = result?.result?.details || result?.result;
  if (Array.isArray(result?.content)) {
    if (result.content.length !== 1 || result.content[0]?.type !== 'text'
        || typeof result.content[0].text !== 'string') return invalid;
    try { result = JSON.parse(result.content[0].text); } catch { return invalid; }
  }
  if (!result || typeof result.status !== 'string') return invalid;
  if (result.status !== 'accepted') return null;
  return text(result.runId) && text(result.childSessionKey)
    ? { runId: result.runId, sessionKey: result.childSessionKey } : invalid;
}

async function readStockConversationContinuation(request, binding) {
  const { sessionKey, agentId, runId, sessionId } = binding;
  const unknown = reason => ({ status: 'unknown', runId, reason,
    delegation: { status: 'pending', attribution: 'native-completion' } });
  const history = await request('chat.history', { sessionKey, agentId,
    limit: 200, maxBytes: 262144, toolResultMaxChars: 6000 });
  if (history?.sessionKey !== sessionKey || history.sessionId !== sessionId
      || !Array.isArray(history.messages) || history.messages.length > 200
      || typeof history.hasMore !== 'boolean') return unknown('continuation_history_unavailable');
  const requesterRuns = new Set([runId]);
  const children = new Map();
  let rootCovered = !history.hasMore;
  let continuationRunId;
  for (const message of history.messages) {
    const owner = message?.__openclaw?.runId;
    if (owner === runId && message.role === 'user') rootCovered = true;
    if (requesterRuns.has(owner)) {
      if (!rootCovered || message.__openclaw?.truncated === true
          && !(message.role === 'toolResult' && message.toolName === 'tool_search')) {
        return unknown('continuation_history_incomplete');
      }
      const spawn = acceptedHistorySpawn(message);
      if (spawn?.invalid) return unknown('continuation_spawn_unavailable');
      if (spawn) {
        const previous = children.get(spawn.runId);
        if (previous && (previous.sessionKey !== spawn.sessionKey || previous.requesterRunId !== owner)
            || requesterRuns.has(spawn.runId)
            || children.size >= MAX_GRAPH_NODES) return unknown('continuation_child_mismatch');
        if (!previous) children.set(spawn.runId, { ...spawn, requesterRunId: owner, outcome: 'pending' });
      }
    }
    // Stock projects private completion input into a compact, producer-confirmed
    // card. Its run is the requester's execution, not the child's answer.
    if (message?.role !== 'assistant' || !Array.isArray(message.content)
        || !message.content.some(block => block?.type === 'subagent_completion')
        || !Array.isArray(message.subagentCompletions)
        || !message.subagentCompletions.some(child => children.has(child?.runId))) continue;
    const completions = message.subagentCompletions;
    if (!text(owner) || children.has(owner) || message.__openclaw?.truncated === true
        || completions.length > MAX_GRAPH_NODES
        || completions.some(child => !children.has(child?.runId)
          || children.get(child.runId).sessionKey !== child.sessionKey
          || child.outcome !== undefined
            && !['failed', 'interrupted', 'killed', 'timeout'].includes(child.outcome))
        || requesterRuns.size >= MAX_GRAPH_NODES) return unknown('continuation_completion_mismatch');
    for (const child of completions) {
      const previous = children.get(child.runId);
      if (owner === previous.requesterRunId || previous.continuationRunId && previous.continuationRunId !== owner) {
        return unknown('continuation_completion_reassigned');
      }
      children.set(child.runId, { ...previous, outcome: child.outcome || 'completed',
        continuationRunId: owner });
    }
    requesterRuns.add(owner);
    continuationRunId = owner;
  }
  if (!children.size || !continuationRunId
      || [...children.values()].some(child => child.outcome === 'pending')) {
    return unknown('native_continuation_pending');
  }
  const outcome = await request('agent.wait', { runId: continuationRunId, timeoutMs: 1000 });
  if (outcome?.runId !== continuationRunId || outcome.yielded === true
      || outcome.terminalReceipt?.runId !== continuationRunId
      || outcome.terminalReceipt.sessionId !== sessionId) return unknown('native_continuation_pending');
  const delegation = { status: 'settled', attribution: 'native-completion',
    children: [...children.values()] };
  if (outcome.status === 'error' && Number.isFinite(outcome.endedAt)) {
    return { status: 'failed', runId, sessionId, continuationRunId, delegation,
      evidenceSource: 'stock-requester-completion', error: 'Native requester continuation failed.' };
  }
  if (outcome.status !== 'ok' || outcome.terminalReceipt.terminalDisposition !== 'visible'
      || outcome.terminalReply?.disposition !== 'visible'
      || !text(outcome.terminalReply.text, 20000)) return unknown('native_continuation_pending');
  const observed = { status: 'continuation_observed', runId, sessionKey, sessionId, continuationRunId,
    evidenceSource: 'stock-requester-completion', delegation,
    receipt: outcome.terminalReceipt, terminalReply: outcome.terminalReply, text: outcome.terminalReply.text };
  return validStockConversationContinuation(observed, binding)
    ? observed : unknown('continuation_graph_mismatch');
}

function validStockConversationContinuation(turn, binding) {
  const children = turn?.delegation?.children;
  if (turn?.status !== 'continuation_observed' || turn.evidenceSource !== 'stock-requester-completion'
      || turn.runId !== binding.runId || turn.sessionKey !== binding.sessionKey
      || !text(turn.sessionId) || !text(turn.continuationRunId)
      || turn.continuationRunId === binding.runId
      || turn.receipt?.runId !== turn.continuationRunId || turn.receipt.sessionId !== turn.sessionId
      || turn.receipt.terminalDisposition !== 'visible' || turn.terminalReply?.disposition !== 'visible'
      || !text(turn.text, 20000) || turn.terminalReply.text !== turn.text
      || turn.delegation?.status !== 'settled' || turn.delegation.attribution !== 'native-completion'
      || !Array.isArray(children) || !children.length || children.length >= MAX_GRAPH_NODES) return false;
  const childIds = new Set(), edges = new Map();
  for (const child of children) {
    if (!text(child?.runId) || !text(child.sessionKey) || !text(child.requesterRunId)
        || !text(child.continuationRunId) || childIds.has(child.runId)
        || child.requesterRunId === child.continuationRunId
        || !['completed', 'failed', 'interrupted', 'killed', 'timeout'].includes(child.outcome)) return false;
    childIds.add(child.runId);
    if (!edges.has(child.requesterRunId)) edges.set(child.requesterRunId, new Set());
    edges.get(child.requesterRunId).add(child.continuationRunId);
  }
  const visiting = new Set(), visited = new Set();
  function visit(run) {
    if (visiting.has(run) || childIds.has(run)) return false;
    if (visited.has(run)) return true;
    visiting.add(run);
    for (const next of edges.get(run) || []) if (!visit(next)) return false;
    visiting.delete(run);
    visited.add(run);
    return true;
  }
  return visit(binding.runId) && visited.has(turn.continuationRunId)
    && [...edges.keys()].every(run => visited.has(run))
    && [...visited].every(run => edges.has(run) || run === turn.continuationRunId);
}

async function readConversationOutcome(request, { sessionKey, agentId, runId, requireContinuation = false,
  allowUnreceipted = false }) {
  let delegation = { status: 'unavailable' };
  const unavailable = reason => ({ status: 'unknown', runId, reason, delegation });
  const before = (await request('sessions.describe', { key: sessionKey, agentId }))?.session;
  if (before?.key !== sessionKey || typeof before.sessionId !== 'string') {
    return unavailable('session_binding_unavailable');
  }
  const outcome = await request('agent.wait', { runId, timeoutMs: 1000 });
  const continuation = outcome?.yielded === true ? nativeContinuation(outcome, { runId, sessionKey,
    sessionId: before.sessionId, sessionLifecycleRevision: before.lifecycleRevision }) : null;
  const stock = outcome?.runId === runId
    && (outcome.yielded === true && continuation.status !== 'visible'
      || requireContinuation && continuation?.status !== 'visible'
      || ['frost', 'frost-mind'].includes(agentId) && outcome.status === 'timeout')
    ? await readStockConversationContinuation(request, { sessionKey, agentId, runId, sessionId: before.sessionId })
    : null;
  const after = (await request('sessions.describe', { key: sessionKey, agentId }))?.session;
  if (after?.key !== sessionKey || before.sessionId !== after.sessionId
      || before.lifecycleRevision !== after.lifecycleRevision
      || before.sessionModelRevision !== after.sessionModelRevision) {
    return unavailable('session_binding_changed');
  }
  if (stock) return stock;
  // The volatile wait cache can expire while the exact native terminal session remains.
  const cancelledSession = session => session.agentId === agentId
    && (typeof session.sessionModelRevision === 'string' && session.sessionModelRevision.length > 0
      || typeof session.lifecycleRevision === 'string' && session.lifecycleRevision.length > 0)
    && session.lastRunId === runId && session.status === 'killed' && session.abortedLastRun === true
    && session.hasActiveRun === false && Array.isArray(session.activeRunIds) && session.activeRunIds.length === 0
    && Number.isSafeInteger(session.endedAt) && session.endedAt > 0;
  if (['error', 'timeout'].includes(outcome?.status) && (outcome.runId === undefined || outcome.runId === runId)
      && cancelledSession(before) && cancelledSession(after) && before.endedAt === after.endedAt) {
    return { status: 'aborted', runId, sessionId: after.sessionId, physicalQuiescence: false,
      evidenceSource: 'native-session-terminal', endedAt: after.endedAt, delegation };
  }
  if (outcome?.runId !== runId) return unavailable('run_outcome_unavailable');
  if (Array.isArray(after.childSessions) && after.childSessions.length <= MAX_GRAPH_NODES
      && after.childSessions.every(key => typeof key === 'string' && key.length > 0 && key.length <= 1000)) {
    delegation = { status: 'observed', attribution: 'session-only', childSessionKeys: [...after.childSessions],
      ...(typeof after.hasActiveSubagentRun === 'boolean' ? { hasActiveSubagentRun: after.hasActiveSubagentRun } : {}) };
  }
  if (outcome.yielded === true) {
    if (continuation.status === 'visible') return { status: 'continuation_observed', runId, sessionKey,
      sessionId: after.sessionId, sessionLifecycleRevision: after.lifecycleRevision,
      continuation, text: continuation.terminalReply.text, delegation };
    return unavailable('native_continuation_unavailable');
  }
  if (outcome.status === 'ok' && outcome.terminalReceipt?.runId === runId
      && outcome.terminalReceipt.sessionId === after.sessionId
      && outcome.terminalReply?.disposition === 'visible'
      && typeof outcome.terminalReply.text === 'string' && outcome.terminalReply.text.trim()) {
    return { status: 'reply_observed', runId, text: outcome.terminalReply.text,
      sessionId: after.sessionId, receipt: outcome.terminalReceipt, delegation };
  }
  if (outcome.status === 'ok' && !outcome.terminalReceipt && allowUnreceipted
      && outcome.terminalReply?.disposition === 'visible'
      && typeof outcome.terminalReply.text === 'string' && outcome.terminalReply.text.trim()) {
    // A before_agent_reply template answers without a model run, so the runtime emits no receipt; the run and session are still fenced.
    return { status: 'reply_observed', runId, text: outcome.terminalReply.text,
      sessionId: after.sessionId, evidenceSource: 'native-wait-reply', delegation };
  }
  if (outcome.status === 'ok' && outcome.terminalReceipt) {
    if (outcome.terminalReceipt.runId !== runId || outcome.terminalReceipt.sessionId !== after.sessionId) {
      return unavailable('terminal_receipt_binding_mismatch');
    }
    if (outcome.terminalReply?.disposition === 'visible'
        && typeof outcome.terminalReply.text === 'string' && !outcome.terminalReply.text.trim()) {
      return unavailable('terminal_reply_empty');
    }
    if (outcome.terminalReply?.disposition && outcome.terminalReply.disposition !== 'visible') {
      return unavailable('terminal_reply_not_visible');
    }
  }
  if (outcome.status === 'error' && outcome.stopReason === 'rpc'
      && after.lastRunId === runId && after.hasActiveRun === false
      && after.abortedLastRun === true) {
    return { status: 'aborted', runId, sessionId: after.sessionId, physicalQuiescence: false, delegation };
  }
  if (['error', 'timeout'].includes(outcome.status) && Number.isFinite(outcome.endedAt)
      && after.lastRunId === runId && after.hasActiveRun === false) {
    return { status: 'failed', runId, sessionId: after.sessionId,
      error: typeof outcome.error === 'string' ? outcome.error : 'Native conversation failed', delegation };
  }
  return unavailable('terminal_outcome_not_retained_or_pending');
}

async function readSettledConversationOutcome(request, binding) {
  const unavailable = reason => ({ status: 'unknown', runId: binding.runId, reason,
    delegation: { status: 'unavailable' } });
  if (typeof binding.sessionId !== 'string' || !binding.sessionId) {
    return { ...unavailable('session_binding_unavailable'), observationAttempts: 0 };
  }
  let bindingChanged = false;
  let revisions;
  const boundRequest = async (method, params) => {
    const response = await request(method, params);
    if (method === 'sessions.describe') {
      const session = response?.session;
      if (!revisions) revisions = { lifecycle: session?.lifecycleRevision, model: session?.sessionModelRevision };
      if (session?.key !== binding.sessionKey || session.sessionId !== binding.sessionId
          || session.lifecycleRevision !== revisions.lifecycle || session.sessionModelRevision !== revisions.model) {
        bindingChanged = true;
      }
    }
    return response;
  };
  // Re-observe the same admitted physical session; never resubmit a turn or relax a per-read revision fence.
  for (let observationAttempts = 1; ; observationAttempts++) {
    const observed = await readConversationOutcome(boundRequest, binding);
    const outcome = bindingChanged ? unavailable('session_binding_changed') : observed;
    if (bindingChanged || outcome.status !== 'unknown' || observationAttempts === 3
        || !['terminal_outcome_not_retained_or_pending', 'native_continuation_pending']
          .includes(outcome.reason)) {
      return { ...outcome, observationAttempts };
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

module.exports = { readConversationOutcome, readSettledConversationOutcome,
  readNativeProjection, readNativeCancellation, rpcCancellationOutcome, nativeCancellationBinding,
  readNativeGraph, nativeContinuation, validStockConversationContinuation,
  resolveNativeApproval, nativeTurnState, abortNativeTurn };
