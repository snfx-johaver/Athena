'use strict';

const readline = require('node:readline');

const FROST_PREFIX = '[Frost] latency ';
const MCP_PREFIX = '[MCP] ';
const MAX_RECORDS = 250000;
const MAX_LINE_LENGTH = 65536;
const MAX_DURATION_MS = 86400000;
const CATEGORIES = new Set([
  'home-state', 'calendar', 'mail', 'todo', 'onedrive', 'web', 'delegation',
  'keeper', 'clock', 'weather', 'chat', 'call-history', 'unknown',
]);
const LANGUAGES = new Set(['en', 'nl', 'unknown']);
const INGRESSES = new Set(['chat', 'talk', 'unknown']);
const MCP_STATUSES = new Set(['ok', 'error', 'timeout', 'unknown']);
const CALENDAR_CACHE_STATUSES = new Set(['hit', 'miss', 'unavailable', 'unknown']);
const FROST_EVENTS = new Set([
  'turn_metadata', 'foreground_cap', 'household_fast_path', 'calendar_fast_path', 'native_request_dispatched',
  'native_provider_start', 'native_accepted', 'native_first_status',
  'native_first_tool', 'native_first_text_delta', 'native_terminal',
  'native_provider_metrics', 'native_returned', 'final_pass', 'turn_route_stage',
  'delegation_start', 'delegation_result', 'delegation_child_completion_observed',
  'child_completion_to_parent_final', 'talk_recovery_terminal', 'talk_turn_failed',
  'holding_to_native_final', 'chat_answer_delivered', 'talk_answer_delivered', 'talk_response_done_enqueued',
  'legacy_handoff_to_report', 'legacy_handoff_to_delivery',
]);
const BOUNDARY_KINDS = new Map([
  ['holding_to_native_final', new Set(['native_promise_resolution'])],
  ['chat_answer_delivered', new Set(['chat_final_content_write'])],
  ['talk_answer_delivered', new Set(['talk_text_response_done', 'talk_audio_response_done'])],
  ['talk_response_done_enqueued', new Set(['talk_text_response_done_enqueue', 'talk_audio_response_done_enqueue'])],
  ['talk_recovery_terminal', new Set([
    'talk_recovery_response_done_send', 'talk_recovery_error_send',
    'talk_recovery_pending', 'talk_recovery_abandoned',
  ])],
  ['talk_turn_failed', new Set([
    'talk_text_error_send', 'talk_audio_error_send',
    'talk_text_abandoned', 'talk_audio_abandoned',
  ])],
  ['delegation_child_completion_observed',
    new Set(['native_child_completion_observed_in_settled_continuation'])],
  ['legacy_handoff_to_report', new Set(['legacy_handoff_report_available'])],
  ['legacy_handoff_to_delivery', new Set(['legacy_handoff_acknowledgement'])],
]);
const BOUNDARY_STAGES = new Map([
  ['talk_recovery_response_done_send', 'talk_recovery_to_response_done_send'],
  ['talk_recovery_error_send', 'talk_recovery_to_error_send'],
  ['talk_recovery_pending', 'talk_recovery_to_pending'],
  ['talk_recovery_abandoned', 'talk_recovery_to_abandoned'],
  ['talk_text_error_send', 'talk_text_turn_to_error_send'],
  ['talk_audio_error_send', 'talk_audio_turn_to_error_send'],
  ['talk_text_abandoned', 'talk_text_turn_to_abandoned'],
  ['talk_audio_abandoned', 'talk_audio_turn_to_abandoned'],
]);
const EVENT_LATENCIES = new Map([
  ['native_request_dispatched', 'time_to_native_dispatch'],
  ['native_provider_start', 'time_to_provider_start'],
  ['native_accepted', 'time_to_native_acceptance'],
  ['native_first_status', 'time_to_first_status'],
  ['native_first_tool', 'time_to_first_tool'],
  ['native_first_text_delta', 'time_to_first_text_delta'],
  ['native_terminal', 'time_to_native_terminal'],
]);
const DERIVED_INTERVALS = [
  ['native_request_dispatched', 'native_provider_start', 'dispatch_to_provider_start'],
  ['native_request_dispatched', 'native_first_text_delta', 'dispatch_to_first_text_delta'],
  ['native_provider_start', 'native_first_text_delta', 'provider_start_to_first_text_delta'],
  ['native_request_dispatched', 'native_first_status', 'dispatch_to_first_status'],
  ['native_request_dispatched', 'native_first_tool', 'dispatch_to_first_tool'],
  ['native_accepted', 'native_terminal', 'accepted_to_terminal'],
  ['native_request_dispatched', 'native_returned', 'dispatch_to_native_return'],
];
const NATIVE_PROVIDER_METRICS = new Map([
  ['processingMs', 'provider_processing_combined'],
  ['loadMs', 'provider_load'],
  ['prefillMs', 'provider_prefill'],
  ['firstTokenMs', 'provider_first_token'],
]);
const SAFE_ID = /^[A-Za-z0-9_.:-]{1,256}$/;
const SAFE_TOOL = /^[A-Za-z0-9_.:-]{1,128}$/;
const SAFE_VERSION = /^v?\d{1,3}\.\d{1,3}\.\d{1,3}(?:[-+][A-Za-z0-9.-]{1,24})?$/;

function validMilliseconds(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_DURATION_MS ? value : null;
}

function parseMilliseconds(value) {
  if (typeof value !== 'string' || !/^\d{1,10}$/.test(value)) return null;
  const number = Number(value);
  return validMilliseconds(number);
}

function safeContext(value) {
  const category = CATEGORIES.has(value?.category) ? value.category
    : value?.category === undefined ? 'unclassified' : 'unknown';
  const language = LANGUAGES.has(value?.language) ? value.language : 'unknown';
  const ingress = INGRESSES.has(value?.ingress) ? value.ingress : 'unknown';
  const rawVersion = value?.version ?? value?.appVersion;
  const version = rawVersion === 'unavailable' ? 'unavailable'
    : typeof rawVersion === 'string' && SAFE_VERSION.test(rawVersion) ? rawVersion : 'unavailable';
  const rawTurn = value?.turn;
  const turn = rawTurn === 'unavailable' || rawTurn === null || rawTurn === undefined
    ? null : typeof rawTurn === 'string' && SAFE_ID.test(rawTurn) ? rawTurn : null;
  return { category, language, ingress, version, turn };
}

function withoutTimestamp(line) {
  const trimmed = line.trimStart();
  return trimmed.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s+/, '');
}

function parseFrost(line) {
  let value;
  try {
    value = JSON.parse(line.slice(FROST_PREFIX.length));
  } catch {
    return { kind: 'invalid', source: 'frost' };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || value.clock !== 'server' || value.unit !== 'ms'
      || typeof value.event !== 'string') {
    return { kind: 'invalid', source: 'frost' };
  }
  if (!FROST_EVENTS.has(value.event)) return { kind: 'ignored', source: 'frost' };
  if ((value.timedOut !== undefined && typeof value.timedOut !== 'boolean')
      || (value.censored !== undefined && typeof value.censored !== 'boolean')) {
    return { kind: 'invalid', source: 'frost' };
  }
  const context = safeContext(value);
  if (value.turn !== undefined && value.turn !== null && value.turn !== 'unavailable'
      && context.turn === null) return { kind: 'invalid', source: 'frost' };
  if (value.event === 'turn_metadata' && context.turn === null) {
    return { kind: 'invalid', source: 'frost' };
  }
  const elapsedMs = value.elapsedMs === undefined || value.elapsedMs === null
    ? null : validMilliseconds(value.elapsedMs);
  if (value.elapsedMs !== undefined && value.elapsedMs !== null && elapsedMs === null) {
    return { kind: 'invalid', source: 'frost' };
  }
  const requestToRouteMs = value.requestToRouteMs === undefined || value.requestToRouteMs === null
    ? null : validMilliseconds(value.requestToRouteMs);
  const routeToModelStartMs = value.routeToModelStartMs === undefined || value.routeToModelStartMs === null
    ? null : validMilliseconds(value.routeToModelStartMs);
  if ((value.requestToRouteMs !== undefined && value.requestToRouteMs !== null && requestToRouteMs === null)
      || (value.routeToModelStartMs !== undefined && value.routeToModelStartMs !== null
        && routeToModelStartMs === null)) {
    return { kind: 'invalid', source: 'frost' };
  }
  const boundaryKinds = BOUNDARY_KINDS.get(value.event);
  if (boundaryKinds && !boundaryKinds.has(value.boundaryKind)) {
    return { kind: 'invalid', source: 'frost' };
  }
  const cacheStatus = value.event === 'calendar_fast_path' && CALENDAR_CACHE_STATUSES.has(value.cacheStatus)
    ? value.cacheStatus : null;
  if (value.event === 'calendar_fast_path'
      && (cacheStatus === null || context.category !== 'calendar' || context.turn === null)) {
    return { kind: 'invalid', source: 'frost' };
  }
  const boundaryKind = boundaryKinds ? value.boundaryKind : null;
  const attemptId = value.attemptId === undefined ? null
    : typeof value.attemptId === 'string' && SAFE_ID.test(value.attemptId) ? value.attemptId : null;
  if (value.attemptId !== undefined && attemptId === null) {
    return { kind: 'invalid', source: 'frost' };
  }
  const hasRouteToModelStart = Object.hasOwn(value, 'routeToModelStartMs');
  const hasRequestToRoute = Object.hasOwn(value, 'requestToRouteMs');
  const callId = value.callId === undefined ? null
    : typeof value.callId === 'string' && SAFE_ID.test(value.callId) ? value.callId : null;
  const tool = value.tool === undefined ? null
    : typeof value.tool === 'string' && SAFE_TOOL.test(value.tool) ? value.tool : null;
  if (['delegation_start', 'delegation_result', 'delegation_child_completion_observed'].includes(value.event)
      && (!callId || !tool)) return { kind: 'invalid', source: 'frost' };
  if (['talk_recovery_terminal', 'talk_turn_failed', 'delegation_child_completion_observed'].includes(value.event)
      && context.turn === null) return { kind: 'invalid', source: 'frost' };
  if (value.event === 'talk_recovery_terminal'
      && (!attemptId || !['delivered', 'failed', 'pending', 'unknown'].includes(value.status)
        || value.censored !== (value.status === 'unknown'))) {
    return { kind: 'invalid', source: 'frost' };
  }
  if (value.event === 'talk_turn_failed'
      && (!['failed', 'unknown'].includes(value.status)
        || value.censored !== (value.status === 'unknown'))) {
    return { kind: 'invalid', source: 'frost' };
  }
  if (value.event === 'delegation_child_completion_observed'
      && (value.tool !== 'sessions_spawn' || value.status !== 'observed' || value.censored !== false)) {
    return { kind: 'invalid', source: 'frost' };
  }

  const metrics = {};
  if (value.event === 'native_provider_metrics') {
    for (const [field, stage] of NATIVE_PROVIDER_METRICS) {
      const durationMs = validMilliseconds(value[field]);
      metrics[stage] = durationMs;
    }
  }
  return {
    kind: 'frost',
    context,
    event: value.event,
    elapsedMs,
    requestToRouteMs,
    hasRequestToRoute,
    routeToModelStartMs,
    hasRouteToModelStart,
    callId,
    tool,
    attemptId,
    boundaryKind,
    cacheStatus,
    outcome: ['ok', 'failed', 'timeout'].includes(value.outcome) ? value.outcome : 'unknown',
    timedOut: value.timedOut === true,
    capMs: validMilliseconds(value.capMs),
    status: ['ok', 'error', 'timeout', 'unknown', 'handover', 'accepted',
      'failed', 'result_unconfirmed', 'started', 'completed', 'delivered', 'resolved', 'enqueued',
      'pending', 'observed'].includes(value.status)
      ? value.status : 'unknown',
    censored: value.censored === true,
    metrics,
  };
}

function parseMcp(line) {
  const fields = Object.create(null);
  for (const token of line.slice(MCP_PREFIX.length).trim().split(/\s+/)) {
    const separator = token.indexOf('=');
    if (separator < 1) return { kind: 'invalid', source: 'mcp' };
    const key = token.slice(0, separator);
    if (Object.hasOwn(fields, key)) return { kind: 'invalid', source: 'mcp' };
    fields[key] = token.slice(separator + 1);
  }
  if (fields.stage !== 'tool') return { kind: 'ignored', source: 'mcp' };
  if (typeof fields.callId !== 'string' || !SAFE_ID.test(fields.callId)
      || typeof fields.tool !== 'string' || !SAFE_TOOL.test(fields.tool)
      || !MCP_STATUSES.has(fields.status)) return { kind: 'invalid', source: 'mcp' };
  const context = safeContext(fields);
  if (fields.turn && fields.turn !== 'unavailable' && context.turn === null) {
    return { kind: 'invalid', source: 'mcp' };
  }
  const elapsedMs = fields.elapsedMs === undefined ? null : parseMilliseconds(fields.elapsedMs);
  const budgetMs = fields.budgetMs === undefined ? null : parseMilliseconds(fields.budgetMs);
  if ((fields.elapsedMs !== undefined && elapsedMs === null)
      || (fields.budgetMs !== undefined && budgetMs === null)) return { kind: 'invalid', source: 'mcp' };
  if ((fields.timedOut !== undefined && !['true', 'false'].includes(fields.timedOut))
      || (fields.censored !== undefined && !['true', 'false'].includes(fields.censored))) {
    return { kind: 'invalid', source: 'mcp' };
  }
  const timedOut = fields.timedOut === 'true';
  if ((timedOut && fields.status !== 'timeout')
      || (fields.status === 'timeout' && fields.timedOut === 'false')) {
    return { kind: 'invalid', source: 'mcp' };
  }
  return {
    kind: 'mcp',
    context,
    callId: fields.callId,
    tool: fields.tool,
    status: fields.status,
    elapsedMs,
    budgetMs,
    timedOut,
    timingCensored: fields.status === 'timeout' || timedOut,
  };
}

function parseTimingLine(rawLine) {
  if (typeof rawLine !== 'string' || rawLine.length > MAX_LINE_LENGTH) {
    return { kind: 'invalid', source: 'line' };
  }
  const line = withoutTimestamp(rawLine);
  if (line.startsWith(FROST_PREFIX)) return parseFrost(line);
  if (line.startsWith(MCP_PREFIX)) return parseMcp(line);
  return null;
}

function contextKey(context) {
  return JSON.stringify([context.category, context.language, context.ingress, context.version]);
}

function knownCategory(category) {
  return CATEGORIES.has(category) && category !== 'unknown';
}

function mergeContext(left, right) {
  const result = {};
  const conflicts = [];
  for (const key of ['category', 'language', 'ingress', 'version']) {
    const missingValues = key === 'category' ? new Set(['unclassified', 'unknown'])
      : key === 'version' ? new Set(['unavailable']) : new Set(['unknown']);
    const missing = key === 'category' ? 'unclassified'
      : key === 'version' ? 'unavailable' : 'unknown';
    const a = left?.[key] || missing;
    const b = right?.[key] || missing;
    if (a === b) result[key] = a;
    else if (missingValues.has(a)) result[key] = b;
    else if (missingValues.has(b)) result[key] = a;
    else {
      result[key] = missing;
      conflicts.push(key);
    }
  }
  return { context: result, conflicts };
}

function mergeMcpContext(left, right) {
  const merged = mergeContext({ ...left, category: 'unknown' }, { ...right, category: 'unknown' });
  const category = knownCategory(left.category) ? left.category
    : knownCategory(right.category) ? right.category
      : left.category === 'unknown' || right.category === 'unknown' ? 'unknown' : 'unclassified';
  return { context: { ...merged.context, category }, conflicts: merged.conflicts };
}

function applyContextConflicts(context, conflicts) {
  const result = { ...context };
  for (const key of conflicts) {
    result[key] = key === 'category' ? 'unclassified'
      : key === 'version' ? 'unavailable' : 'unknown';
  }
  return result;
}

function createGroup(context, stage, measure) {
  return {
    context: {
      category: context.category,
      language: context.language,
      ingress: context.ingress,
      version: context.version,
    },
    stage, measure, n: 0, completedN: 0, failedN: 0, censoredN: 0,
    unavailableN: 0, unknownOutcomeN: 0, durations: [], censorBounds: new Map(),
    budgets: new Map(),
  };
}

function addObservation(groups, context, stage, measure, details = {}) {
  const key = JSON.stringify([contextKey(context), stage, measure]);
  let group = groups.get(key);
  if (!group) {
    group = createGroup(context, stage, measure);
    groups.set(key, group);
  }
  group.n++;
  const { durationMs, status = 'ok', censored = false, budgetMs = null } = details;
  if (budgetMs !== null) group.budgets.set(budgetMs, (group.budgets.get(budgetMs) || 0) + 1);
  if (status === 'error' || status === 'failed') group.failedN++;
  if (status === 'unknown') group.unknownOutcomeN++;
  if (censored) {
    group.censoredN++;
    if (durationMs !== null) group.censorBounds.set(durationMs, (group.censorBounds.get(durationMs) || 0) + 1);
    else group.unavailableN++;
    return;
  }
  if (durationMs === null) {
    group.unavailableN++;
    return;
  }
  if (status === 'unknown') return;
  group.completedN++;
  group.durations.push(durationMs);
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function nearestRank(values, percentile) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(percentile * sorted.length) - 1)];
}

function sameEvent(left, right) {
  return left.elapsedMs === right.elapsedMs
    && left.requestToRouteMs === right.requestToRouteMs
    && left.hasRequestToRoute === right.hasRequestToRoute
    && left.routeToModelStartMs === right.routeToModelStartMs
    && left.callId === right.callId
    && left.tool === right.tool
    && left.attemptId === right.attemptId
    && left.boundaryKind === right.boundaryKind
    && left.cacheStatus === right.cacheStatus
    && left.outcome === right.outcome
    && left.status === right.status
    && left.censored === right.censored
    && contextKey(left.context) === contextKey(right.context)
    && JSON.stringify(left.metrics) === JSON.stringify(right.metrics);
}

function summarize(records, counters = {}) {
  const groups = new Map();
  const turnEvents = new Map();
  const turnContexts = new Map();
  const turnContextConflicts = new Map();
  const routeContexts = new Map();
  const mcpCategoriesByTurn = new Map();
  let duplicateRecords = 0;
  let ambiguousEvents = 0;
  let metadataConflicts = 0;
  const seenCalls = new Map();

  for (const record of records) {
    if (record.kind === 'frost') {
      if (!record.context.turn) {
        addFrostObservations(groups, record);
        continue;
      }
      const context = turnContexts.get(record.context.turn);
      if (!context) turnContexts.set(record.context.turn, record.context);
      else {
        const merged = mergeContext(context, record.context);
        turnContexts.set(record.context.turn, merged.context);
        if (merged.conflicts.length) {
          metadataConflicts++;
          const conflicts = turnContextConflicts.get(record.context.turn) || new Set();
          for (const key of merged.conflicts) conflicts.add(key);
          turnContextConflicts.set(record.context.turn, conflicts);
        }
      }
      let events = turnEvents.get(record.context.turn);
      if (!events) {
        events = new Map();
        turnEvents.set(record.context.turn, events);
      }
      const eventKey = ['delegation_start', 'delegation_result',
        'delegation_child_completion_observed'].includes(record.event)
        ? `${record.event}:${record.callId}`
        : record.event === 'talk_recovery_terminal'
          ? `${record.event}:${record.attemptId}:${record.boundaryKind}` : record.event;
      if (events.has(eventKey)) {
        const prior = events.get(eventKey);
        if (prior && sameEvent(prior, record)) duplicateRecords++;
        else {
          events.set(eventKey, null);
          ambiguousEvents++;
        }
      } else events.set(eventKey, record);
    }
  }

  for (const [turn, events] of turnEvents) {
    const route = events.get('turn_route_stage');
    if (route && knownCategory(route.context.category)) routeContexts.set(turn, route.context);
  }

  const frostTurnContexts = new Map([...turnContexts].map(([turn, context]) => [turn, { ...context }]));

  for (const record of records) {
    if (record.kind === 'mcp' && record.context.turn) {
      const categories = mcpCategoriesByTurn.get(record.context.turn) || new Set();
      if (knownCategory(record.context.category)) categories.add(record.context.category);
      mcpCategoriesByTurn.set(record.context.turn, categories);
      const context = turnContexts.get(record.context.turn);
      if (!context) turnContexts.set(record.context.turn, record.context);
      else {
        const merged = mergeMcpContext(context, record.context);
        turnContexts.set(record.context.turn, merged.context);
        if (merged.conflicts.length) {
          metadataConflicts++;
          const conflicts = turnContextConflicts.get(record.context.turn) || new Set();
          for (const key of merged.conflicts) conflicts.add(key);
          turnContextConflicts.set(record.context.turn, conflicts);
        }
      }
    }
  }

  const uncorrelatedCalls = [];
  for (const record of records) {
    if (record.kind !== 'mcp') continue;
    const dedupeKey = record.context.turn ? `${record.context.turn}:${record.callId}` : null;
    if (!dedupeKey) {
      uncorrelatedCalls.push(record);
      continue;
    }
    if (!seenCalls.has(dedupeKey)) {
      seenCalls.set(dedupeKey, record);
      continue;
    }
    const prior = seenCalls.get(dedupeKey);
    if (!prior) continue;
    if (prior.tool === record.tool && prior.elapsedMs === record.elapsedMs
        && prior.status === record.status && prior.budgetMs === record.budgetMs
        && prior.timedOut === record.timedOut) duplicateRecords++;
    else {
      seenCalls.set(dedupeKey, null);
      ambiguousEvents++;
    }
  }
  const uniqueCalls = [...uncorrelatedCalls, ...[...seenCalls.values()].filter(Boolean)];
  for (const record of uniqueCalls) {
    const parentContext = record.context.turn ? turnContexts.get(record.context.turn) : null;
    const merged = parentContext ? mergeMcpContext(parentContext, record.context)
      : { context: record.context, conflicts: [] };
    if (merged.conflicts.length) metadataConflicts++;
    const context = applyContextConflicts(merged.context,
      turnContextConflicts.get(record.context.turn) || []);
    const routeContext = record.context.turn ? routeContexts.get(record.context.turn) : null;
    const frostContext = record.context.turn ? frostTurnContexts.get(record.context.turn) : null;
    if (routeContext && knownCategory(routeContext.category)) context.category = routeContext.category;
    else if (frostContext && knownCategory(frostContext.category)) context.category = frostContext.category;
    else if (knownCategory(record.context.category)) context.category = record.context.category;
    const status = record.status === 'ok' ? 'ok' : record.status === 'error' ? 'error' : 'unknown';
    addObservation(groups, context, `tool:${record.tool}`, 'duration', {
      durationMs: record.elapsedMs,
      status,
      censored: record.timingCensored,
      budgetMs: record.budgetMs,
    });
  }

  for (const [turn, events] of turnEvents) {
    const baseContext = turnContexts.get(turn) || safeContext({});
    const routeContext = routeContexts.get(turn);
    const context = routeContext ? { ...baseContext, category: routeContext.category } : baseContext;
    for (const record of events.values()) {
      if (record) addFrostObservations(groups, { ...record, context });
    }
    for (const [startName, endName, stage] of DERIVED_INTERVALS) {
      const start = events.get(startName), end = events.get(endName);
      if (!start || !end) continue;
      if (start.elapsedMs === null || end.elapsedMs === null) {
        addObservation(groups, context, stage, 'duration', { durationMs: null, status: 'unknown' });
        continue;
      }
      const durationMs = end.elapsedMs - start.elapsedMs;
      if (durationMs < 0) {
        ambiguousEvents++;
        continue;
      }
      addObservation(groups, context, stage, 'duration', { durationMs });
    }
  }

  const resultGroups = [...groups.values()].map(group => ({
    ...group,
    p50Ms: median(group.durations),
    p95Ms: nearestRank(group.durations, 0.95),
    durations: undefined,
    censorBounds: [...group.censorBounds.entries()].sort((a, b) => a[0] - b[0]),
    budgets: [...group.budgets.entries()].sort((a, b) => a[0] - b[0]),
  })).sort((a, b) => contextKey(a.context).localeCompare(contextKey(b.context))
    || a.stage.localeCompare(b.stage) || a.measure.localeCompare(b.measure));

  const categories = new Map();
  const eventCounts = new Map([...FROST_EVENTS].map(event => [event, 0]));
  for (const record of records) {
    if (record.kind === 'frost') eventCounts.set(record.event, eventCounts.get(record.event) + 1);
  }
  for (const [turn, baseContext] of turnContexts) {
    const routeContext = routeContexts.get(turn);
    const frostContext = frostTurnContexts.get(turn);
    let category = routeContext?.category;
    if (!category && knownCategory(frostContext?.category)) category = frostContext.category;
    if (!category) {
      const toolCategories = mcpCategoriesByTurn.get(turn) || new Set();
      category = toolCategories.size === 1 ? [...toolCategories][0]
        : toolCategories.size > 1 ? 'unknown' : frostContext?.category || baseContext.category;
    }
    const context = { ...baseContext, category };
    const key = JSON.stringify([context.category, context.language, context.ingress, context.version]);
    categories.set(key, (categories.get(key) || 0) + 1);
  }
  const toolTurnCount = new Set(records.filter(record => record.kind === 'mcp' && record.context.turn)
    .map(record => record.context.turn)).size;

  return {
    counters: {
      frostRecords: records.filter(record => record.kind === 'frost').length,
      mcpRecords: records.filter(record => record.kind === 'mcp').length,
      invalidRecords: counters.invalidRecords || 0,
      ignoredEvents: counters.ignoredEvents || 0,
      duplicateRecords,
      ambiguousEvents,
      metadataConflicts,
      turns: turnContexts.size,
      turnsWithTools: toolTurnCount,
      uncorrelatedToolRecords: records.filter(record => record.kind === 'mcp' && !record.context.turn).length,
    },
    eventCoverage: [...eventCounts.entries()].map(([event, count]) => ({ event, count })),
    categoryCoverage: [...categories.entries()].map(([key, count]) => ({ dimensions: JSON.parse(key), count })),
    groups: resultGroups,
  };
}

function addFrostObservations(groups, record) {
  const { context, event, elapsedMs } = record;
  if (event === 'turn_route_stage') {
    addObservation(groups, context, 'request_to_route', 'latency', {
      durationMs: record.requestToRouteMs,
    });
  } else if (event === 'turn_metadata' && record.hasRequestToRoute) {
    addObservation(groups, context, 'task_creation_to_adapter_metadata', 'latency', {
      durationMs: record.requestToRouteMs,
    });
  } else if (event === 'native_request_dispatched') {
    addObservation(groups, context, EVENT_LATENCIES.get(event), 'latency', { durationMs: elapsedMs });
    if (record.hasRouteToModelStart) {
      addObservation(groups, context, 'route_to_model_start', 'latency', {
        durationMs: record.routeToModelStartMs,
      });
    }
  } else if (EVENT_LATENCIES.has(event)) {
    addObservation(groups, context, EVENT_LATENCIES.get(event), 'latency', { durationMs: elapsedMs });
  } else if (event === 'delegation_result') {
    const status = record.status === 'failed' ? 'failed' : 'ok';
    addObservation(groups, context, 'delegation_start_to_result', 'duration', {
      durationMs: elapsedMs, status,
    });
    if (record.status === 'accepted') {
      addObservation(groups, context, 'delegation_start_to_acceptance', 'duration', {
        durationMs: elapsedMs,
      });
    }
  } else if (event === 'delegation_child_completion_observed') {
    addObservation(groups, context,
      'delegation_acceptance_to_continuation_observed_upper_bound', 'duration', {
        durationMs: elapsedMs,
      });
  } else if (event === 'child_completion_to_parent_final') {
    addObservation(groups, context, 'child_completion_to_parent_final', 'duration', {
      durationMs: elapsedMs,
      status: record.status === 'failed' ? 'failed' : record.status === 'completed' ? 'ok' : 'unknown',
    });
  } else if (event === 'holding_to_native_final') {
    addObservation(groups, context, 'holding_to_native_promise_resolution', 'duration', {
      durationMs: elapsedMs,
      status: record.status === 'failed' ? 'failed'
        : ['resolved', 'delivered'].includes(record.status) ? 'ok' : 'unknown',
    });
  } else if (event === 'chat_answer_delivered') {
    addObservation(groups, context, 'chat_holding_to_final_content_write', 'duration', {
      durationMs: elapsedMs,
      status: record.status === 'delivered' ? 'ok' : 'unknown',
    });
  } else if (event === 'talk_answer_delivered' || event === 'talk_response_done_enqueued') {
    const stage = ['talk_audio_response_done', 'talk_audio_response_done_enqueue'].includes(record.boundaryKind)
      ? 'talk_turn_to_audio_response_done_enqueue' : 'talk_turn_to_text_response_done_enqueue';
    addObservation(groups, context, stage, 'duration', {
      durationMs: elapsedMs,
      status: (event === 'talk_answer_delivered' && record.status === 'delivered')
        || (event === 'talk_response_done_enqueued' && record.status === 'enqueued') ? 'ok' : 'unknown',
    });
  } else if (event === 'talk_recovery_terminal') {
    addObservation(groups, context, BOUNDARY_STAGES.get(record.boundaryKind), 'duration', {
      durationMs: elapsedMs,
      status: record.status === 'failed' ? 'failed' : record.status === 'unknown' ? 'unknown' : 'ok',
      censored: record.censored,
    });
  } else if (event === 'talk_turn_failed') {
    addObservation(groups, context, BOUNDARY_STAGES.get(record.boundaryKind), 'duration', {
      durationMs: elapsedMs,
      status: record.status === 'failed' ? 'failed' : 'unknown',
      censored: record.censored,
    });
  } else if (event === 'legacy_handoff_to_report') {
    addObservation(groups, context, 'legacy_handoff_to_report_available', 'duration', {
      durationMs: elapsedMs,
    });
  } else if (event === 'legacy_handoff_to_delivery') {
    addObservation(groups, context, 'legacy_handoff_to_delivery_ack', 'duration', {
      durationMs: elapsedMs,
      status: record.status === 'delivered' ? 'ok' : 'unknown',
    });
  } else if (event === 'native_returned') {
    addObservation(groups, context, 'native_conversation_to_return', 'latency', {
      durationMs: elapsedMs,
      status: record.outcome === 'ok' ? 'ok' : record.outcome === 'failed' ? 'failed' : 'unknown',
      censored: record.timedOut || record.status === 'timeout' || record.status === 'censored',
    });
  } else if (event === 'final_pass') {
    addObservation(groups, context, 'final_pass', 'duration', {
      durationMs: elapsedMs,
      status: record.outcome === 'ok' ? 'ok' : record.outcome === 'failed' ? 'failed' : 'unknown',
      censored: record.timedOut || record.status === 'timeout' || record.status === 'censored',
    });
  } else if (event === 'foreground_cap') {
    addObservation(groups, context, 'foreground_handover', 'duration', {
      durationMs: elapsedMs, status: 'ok', budgetMs: record.capMs,
    });
  } else if (event === 'household_fast_path') {
    addObservation(groups, context, 'household_fast_path', 'duration', { durationMs: elapsedMs });
  } else if (event === 'calendar_fast_path') {
    addObservation(groups, context, `calendar_fast_path_cache_${record.cacheStatus}`, 'duration', {
      durationMs: elapsedMs,
    });
  } else if (event === 'native_provider_metrics') {
    for (const [stage, durationMs] of Object.entries(record.metrics)) {
      addObservation(groups, context, stage, 'duration', {
        durationMs,
        status: durationMs === null ? 'unknown' : 'ok',
      });
    }
  }
}

function formatMs(value) {
  if (value === null || value === undefined) return 'N/A';
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function formatCounts(entries) {
  return entries.length ? entries.map(([ms, count]) => `>=${ms} ms x ${count}`).join(', ') : '-';
}

function formatBudgets(entries) {
  return entries.length ? entries.map(([ms, count]) => `${ms} ms x ${count}`).join(', ') : '-';
}

function renderReport(summary) {
  const { counters, groups } = summary;
  const observedCategories = new Set(summary.categoryCoverage.map(({ dimensions }) => dimensions[0]));
  const allowedCategories = [...CATEGORIES].filter(category => category !== 'unknown');
  const lines = [
    '# Turn timing aggregate',
    '',
    `Records: ${counters.frostRecords} Frost, ${counters.mcpRecords} MCP; invalid: ${counters.invalidRecords}; `
      + `ignored event types: ${counters.ignoredEvents}.`,
    `Correlated turns: ${counters.turns}; turns with tools: ${counters.turnsWithTools}; `
      + `uncorrelated tool records: ${counters.uncorrelatedToolRecords}; duplicate records: ${counters.duplicateRecords}; `
      + `ambiguous events: ${counters.ambiguousEvents}; metadata conflicts: ${counters.metadataConflicts}.`,
    'p50 is the median; p95 uses nearest rank. Quantiles use completed observations only. '
      + 'Timed-out/censored observations remain counted with their observed lower bounds; missing timings are N/A.',
    'MCP `censored:true` denotes withheld content, not timing censoring. For Talk recovery/failure events, `censored:true` with `status:unknown` marks a right-censored lower bound.',
    'For MCP rows, `elapsedMs` and `budgetMs` describe only the first `callTool` wrapper await and its effective timeout. The wrapper may reject by policy before network transport. `status` reflects the final result after recovery/verification, so it may describe a later stage than the measured interval.',
    '',
    '| Category | Language | Ingress | Version | Stage / tool | Measure | n | Complete | Failed | Timed out / censored | Timing unavailable | Outcome unknown | Budget values | p50 ms | p95 ms | Censor lower bounds |',
    '|---|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---|',
  ];
  for (const group of groups) {
    lines.push(`| ${group.context.category} | ${group.context.language} | ${group.context.ingress} | ${group.context.version} `
      + `| ${group.stage} | ${group.measure} | ${group.n} | ${group.completedN} | ${group.failedN} `
      + `| ${group.censoredN} | ${group.unavailableN} | ${group.unknownOutcomeN} `
      + `| ${formatBudgets(group.budgets)} | ${formatMs(group.p50Ms)} | ${formatMs(group.p95Ms)} `
      + `| ${formatCounts(group.censorBounds)} |`);
  }
  const slow = groups.filter(group => group.p95Ms !== null)
    .sort((a, b) => b.p95Ms - a.p95Ms || b.n - a.n).slice(0, 3);
  lines.push('', '## Slowest measured stages');
  if (!slow.length) lines.push('', 'No completed stage-duration observations were available to rank.');
  else {
    lines.push('', '| Rank | Category | Language | Ingress | Stage / tool | n | p95 ms | Censored |',
      '|---:|---|---|---|---|---:|---:|---:|');
    slow.forEach((group, index) => lines.push(`| ${index + 1} | ${group.context.category} | ${group.context.language} `
      + `| ${group.context.ingress} | ${group.stage} | ${group.n} | ${formatMs(group.p95Ms)} | ${group.censoredN} |`));
  }
  lines.push('', '## Category coverage', '');
  if (summary.categoryCoverage.length) {
    lines.push('| Category | Language | Ingress | Version | Correlated turns |',
      '|---|---|---|---|---:|');
    for (const { dimensions, count } of summary.categoryCoverage) {
      lines.push(`| ${dimensions[0]} | ${dimensions[1]} | ${dimensions[2]} | ${dimensions[3]} | ${count} |`);
    }
  } else {
    lines.push('No turn IDs were available to count categorized turns.');
  }
  const missingCategories = allowedCategories.filter(category => !observedCategories.has(category));
  lines.push('', `Allowed categories with no tagged correlated turns: ${missingCategories.join(', ') || 'none'}.`,
    '', '## Frost event coverage', '',
    '| Event | Records |', '|---|---:|');
  for (const { event, count } of summary.eventCoverage) lines.push(`| ${event} | ${count} |`);
  lines.push('', 'Uninstrumented boundaries: true delegated-child execution/completion (the collector reports `delegation_acceptance_to_continuation_observed_upper_bound`, from accepted spawn to observed requester continuation, not child execution); end-to-end client receipt/render/playback after server-side Chat/Talk boundaries. Talk recovery and failure events measure server send/abandon boundaries only; each recovery interval uses an independent turn and is not joined to the original Talk input. Absence of a Talk enqueue record is not evidence of a timeout or failure. `chat_answer_delivered` measures the server-side final content write; `talk_response_done_enqueued` and legacy `talk_answer_delivered` measure only the non-throwing server WebSocket send invocation, not client receipt, rendering or playback. `holding_to_native_final` measures holding emission to original-run Promise resolution, not final-answer delivery. Legacy handoff report availability and delivery acknowledgements are reported separately. `sessions_spawn` measures start to tool result/acceptance, not child execution time. No percentiles are reported for unmeasured boundaries.',
    '', 'Raw prompts, replies, tool call IDs, arguments, results, model names and other unapproved fields are omitted.');
  return lines.join('\n');
}

function createCollector() {
  const records = [];
  const counters = { invalidRecords: 0, ignoredEvents: 0 };
  let overflow = false;
  return {
    addLine(line) {
      const parsed = parseTimingLine(line);
      if (!parsed) return;
      if (parsed.kind === 'invalid') {
        counters.invalidRecords++;
        return;
      }
      if (parsed.kind === 'ignored') {
        counters.ignoredEvents++;
        return;
      }
      if (records.length >= MAX_RECORDS) {
        overflow = true;
        return;
      }
      records.push(parsed);
    },
    finish() {
      if (overflow) throw new Error('Timing record limit exceeded; narrow the input window.');
      if (!records.length) throw new Error('No recognized timing records were found.');
      return summarize(records, counters);
    },
  };
}

async function main() {
  if (process.stdin.isTTY) {
    process.stderr.write('Pipe server log lines to this command; it writes only an aggregate report.\n');
    process.exitCode = 2;
    return;
  }
  const collector = createCollector();
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  try {
    for await (const line of input) collector.addLine(line);
    const summary = collector.finish();
    process.stdout.write(`${renderReport(summary)}\n`);
    if (summary.counters.invalidRecords > 0 || summary.counters.ambiguousEvents > 0
        || summary.counters.metadataConflicts > 0) process.exitCode = 2;
  } catch (error) {
    process.stderr.write(`Timing report unavailable: ${error.message}\n`);
    process.exitCode = 2;
  }
}

if (require.main === module) main();

module.exports = { createCollector, renderReport };
