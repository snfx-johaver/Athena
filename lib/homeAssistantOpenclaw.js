'use strict';

const HOME_ASSISTANT_AGENT_ID = 'hearth';
const HOME_ASSISTANT_RECEIPT_MARKER = 'SNFX_HOME_ASSISTANT_RESULT';
const HOME_ASSISTANT_ROUTE_TOOL_NAME = 'openclaw:hearth:homeassistant';
const HOME_ASSISTANT_READ_TOOLS = Object.freeze([
  'homeassistant__ha_get_state',
  'homeassistant__ha_get_entity',
  'homeassistant__ha_get_device',
  'homeassistant__ha_get_overview',
  'homeassistant__ha_get_history',
  'homeassistant__ha_list_floors_areas',
  'homeassistant__ha_list_services',
  'homeassistant__ha_search',
  'homeassistant__ha_get_system_health',
]);
const HOME_ASSISTANT_CONTROL_TOOLS = Object.freeze([
  'homeassistant__ha_call_service',
]);

function homeAssistantRuntimePolicy({ allowControl = false } = {}) {
  return {
    preflightTools: true,
    collectToolAudit: true,
    requiredToolPrefixes: ['homeassistant__'],
    allowedTools: [
      ...HOME_ASSISTANT_READ_TOOLS,
      ...(allowControl ? HOME_ASSISTANT_CONTROL_TOOLS : []),
    ],
  };
}
const HOME_ASSISTANT_PROFILES = new Set(['home-read', 'home-control']);
const HOME_ASSISTANT_CLASSIFIER_PROVIDERS = new Set(['local', 'openai', 'hermes']);
const HOME_ASSISTANT_CONTEXT_TTL_MS = 15 * 60 * 1000;
const ENTITY_ID_PATTERN = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const RECEIPT_STATUSES = new Set([
  'verified',
  'partial',
  'failed',
  'needs_clarification',
  'read_only',
]);
const RESULT_STATUSES = new Set([
  'verified',
  'failed',
  'unsupported',
  'unavailable',
  'skipped',
  'observed',
]);
const PROGRESS_STAGES = new Set(['resolve', 'capability_check', 'execute', 'verify']);
const PROGRESS_STATUSES = new Set(['completed', 'skipped', 'failed']);

const HOME_ASSISTANT_ROUTE_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'route_home_assistant',
    description: 'Select this for any request whose answer or effect requires current Home Assistant '
      + 'areas, devices, entities, aliases, states, capabilities, history, or service execution. '
      + 'This includes contextual follow-ups about previously resolved home entities. This tool only '
      + 'classifies the turn; it does not execute anything.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        operation: {
          type: 'string',
          enum: ['read', 'control'],
          description: 'Use control only when the user asks to change Home Assistant state.',
        },
        property: {
          type: 'string',
          description: 'The requested state or property, without assuming a device domain.',
        },
      },
      required: ['operation'],
    },
  },
});

function hasHomeAssistantProfile(profileIds) {
  return Array.isArray(profileIds)
    && profileIds.some((profileId) => HOME_ASSISTANT_PROFILES.has(String(profileId || '')));
}

function homeAssistantSessionId(sessionId, allowControl) {
  return `${sessionId}:homeassistant:${allowControl ? 'control' : 'read'}:v1`;
}

function homeAssistantClassifierProvider(provider) {
  const normalized = normalizeString(provider, 50).toLowerCase();
  if (HOME_ASSISTANT_CLASSIFIER_PROVIDERS.has(normalized)) return normalized;
  if (normalized === 'anthropic'
      || normalized === 'openclaw'
      || normalized === 'openclaw-talk') return 'local';
  return '';
}

function shouldClassifyHomeAssistantTurn(text, context) {
  const value = String(text || '').trim();
  if (!value) return false;
  if (/\bhome\s*assistant\b|\bhomeassistant__\w+|\b(?:light|switch|fan|cover|climate|sensor|binary_sensor|lock|alarm_control_panel|input_boolean)\.[a-z0-9_]+\b/i.test(value)) {
    return true;
  }
  if (/\b(?:lights?|lamps?|thermostats?|blinds?|shutters?|garage\s+doors?|smart[\s-]home|smart[\s-]devices?)\b/i.test(value)) {
    return true;
  }
  if (/\b(?:turn|switch|set|open|close|lock|unlock|dim|adjust|check|status|state|temperature|humidity)\b/i.test(value)
      && /\b(?:fans?|heating|doors?|locks?|alarms?|bedroom|living\s+room|kitchen|bathroom)\b/i.test(value)) {
    return true;
  }
  return Boolean(context && Array.isArray(context.entities) && context.entities.length
    && /\b(?:it|them|those|these|there|same|again)\b/i.test(value)
    && /\b(?:turn|switch|set|change|make|open|close|dim|what|how|is|are)\b/i.test(value));
}

function homeAssistantRoutingSystemPrompt({ context } = {}) {
  const contextHint = context && context.entities && context.entities.length
    ? ` A prior Home Assistant turn resolved these entity IDs: ${
      context.entities.map(entity => entity.entityId).join(', ')
    }. Treat pronouns or contextual property changes as Home Assistant only when they refer to that set.`
    : '';
  return 'Classify one Frost request. Call route_home_assistant exactly once if answering or '
    + 'executing it requires current Home Assistant data or a Home Assistant state change. '
    + 'Exact homeassistant__ tool names and requests for Home Assistant entities, areas, devices, states, '
    + 'capabilities, history, calendars, or events are Home Assistant intents only in that home domain. '
    + 'Calendar appointments, public events, agent boards, model lists, translation, and weather forecasts '
    + 'do not imply Home Assistant. Never call the tool merely because it is the only offered tool. '
    + 'Music playback, Sonos speakers, Spotify searches, volume, queues and playback device selection '
    + 'belong to native Sonos/Spotify skills, not Home Assistant, even when a room or prior home device is mentioned. '
    + 'Only an explicit request to use Home Assistant for a music entity belongs to this Home Assistant route. '
    + 'Use operation=read for observation only. Use operation=control for every requested state '
    + 'change, service call, deletion, or destructive action; classification never authorizes execution. '
    + 'A routing-contract check that says not to execute still requires classification of the named '
    + 'underlying operation because this classifier cannot execute it. '
    + 'Ambiguous Home Assistant targets still route so HEARTH can clarify without acting. '
    + 'Do not call it for negated requests that ask for no Home Assistant operation, general conversation, '
    + 'public web questions, widgets, media, infrastructure, or hypothetical smart-home discussion. '
    + 'Never substitute another MCP server or tool namespace for a Home Assistant intent. '
    + 'Classification only: never claim that an action ran.'
    + contextHint;
}

function homeAssistantRouteDecision(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  if (!['read', 'control'].includes(args.operation)) return null;
  return {
    route: 'homeassistant',
    provider: 'openclaw',
    capabilityProfiles: args.operation === 'control'
      ? ['home-read', 'home-control']
      : ['home-read'],
    toolNames: [HOME_ASSISTANT_ROUTE_TOOL_NAME],
  };
}

function homeAssistantClassificationFromToolCall(call) {
  if (!call) return { ok: true, decision: null };
  try {
    const args = JSON.parse(String(call.arguments || ''));
    const decision = homeAssistantRouteDecision(args);
    if (!decision) throw new Error('invalid Home Assistant route decision');
    return { ok: true, decision };
  } catch {
    return { ok: false, reason: 'homeassistant_classifier_unavailable' };
  }
}

function homeAssistantClassificationFromStream({
  calls,
  sawDone,
  finishReason,
  malformed,
}) {
  if (!sawDone || malformed || !Array.isArray(calls)) {
    return { ok: false, reason: 'homeassistant_classifier_unavailable' };
  }
  if (calls.length === 0) {
    return finishReason === 'stop'
      ? homeAssistantClassificationFromToolCall(null)
      : { ok: false, reason: 'homeassistant_classifier_unavailable' };
  }
  if (finishReason !== 'tool_calls') {
    return { ok: false, reason: 'homeassistant_classifier_unavailable' };
  }
  if (calls.length !== 1
      || !calls[0]
      || calls[0].name !== 'route_home_assistant') {
    return { ok: false, reason: 'homeassistant_classifier_unavailable' };
  }
  return homeAssistantClassificationFromToolCall(calls[0]);
}

function createHomeAssistantClassifierCallAccumulator() {
  const callsByIndex = new Map();
  let malformed = false;
  return {
    ingest(toolCalls) {
      if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
        malformed = true;
        return;
      }
      for (const call of toolCalls) {
        if (!call || typeof call !== 'object'
            || !Number.isInteger(call.index) || call.index < 0
            || (call.type !== undefined && call.type !== 'function')
            || !call.function || typeof call.function !== 'object') {
          malformed = true;
          continue;
        }
        let slot = callsByIndex.get(call.index);
        if (!slot) {
          slot = { id: '', name: '', arguments: '' };
          callsByIndex.set(call.index, slot);
        }
        if (call.id !== undefined) {
          if (typeof call.id !== 'string' || !call.id
              || (slot.id && slot.id !== call.id)) malformed = true;
          else slot.id = call.id;
        }
        if (call.function.name !== undefined) {
          if (typeof call.function.name !== 'string' || !call.function.name
              || (slot.name && slot.name !== call.function.name)) malformed = true;
          else slot.name = call.function.name;
        }
        if (call.function.arguments !== undefined) {
          if (typeof call.function.arguments !== 'string') malformed = true;
          else slot.arguments += call.function.arguments;
        }
        if (call.id === undefined
            && call.function.name === undefined
            && call.function.arguments === undefined) malformed = true;
      }
    },
    result() {
      const calls = [...callsByIndex.entries()]
        .sort((left, right) => left[0] - right[0])
        .map(([index, call]) => ({
          id: call.id || `ha_route_${index}`,
          name: call.name,
          arguments: call.arguments,
        }));
      if (calls.some((call) => !call.name)) malformed = true;
      return { calls, malformed };
    },
  };
}

function normalizeString(value, maxLength = 500) {
  const normalized = String(value == null ? '' : value).trim();
  return normalized ? normalized.slice(0, maxLength) : '';
}

function normalizeStringArray(value, maxItems = 100) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => normalizeString(item, 200)).filter(Boolean))]
    .slice(0, maxItems);
}

function normalizeEntity(value) {
  if (!value || typeof value !== 'object') return null;
  const entityId = normalizeString(value.entityId || value.entity_id, 255).toLowerCase();
  if (!ENTITY_ID_PATTERN.test(entityId)) return null;
  return {
    entityId,
    name: normalizeString(value.name || value.friendlyName || value.friendly_name, 255),
    domain: entityId.split('.')[0],
    areaId: normalizeString(value.areaId || value.area_id, 255),
    deviceId: normalizeString(value.deviceId || value.device_id, 255),
    capabilities: normalizeStringArray(value.capabilities, 100),
  };
}

function normalizeEntityIdArray(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const entityIds = value.map((entityId) => normalizeString(entityId, 200).toLowerCase());
  if (entityIds.some((entityId) => !ENTITY_ID_PATTERN.test(entityId))) return null;
  return [...new Set(entityIds)];
}

function normalizeCandidate(value) {
  if (!value || typeof value !== 'object') return null;
  const suppliedEntityIds = value.entityIds !== undefined || value.entity_ids !== undefined
    ? normalizeEntityIdArray(value.entityIds || value.entity_ids)
    : undefined;
  if (suppliedEntityIds === null) return null;
  const entity = normalizeEntity(value);
  if (entity) {
    if (!entity.name) return null;
    if (suppliedEntityIds
        && (suppliedEntityIds.length !== 1 || suppliedEntityIds[0] !== entity.entityId)) return null;
    return {
      type: 'entity',
      id: entity.entityId,
      name: entity.name,
      entityIds: [entity.entityId],
    };
  }
  const type = normalizeString(value.type, 50);
  const id = normalizeString(value.id || value.areaId || value.area_id
    || value.deviceId || value.device_id, 255);
  const name = normalizeString(value.name, 255);
  if (!['area', 'device', 'group'].includes(type) || !id || !name) return null;
  const entityIds = normalizeEntityIdArray(value.entityIds || value.entity_ids);
  if (!entityIds) return null;
  return {
    type,
    id,
    name,
    entityIds: entityIds.slice(0, 100),
  };
}

function normalizeResult(value) {
  if (!value || typeof value !== 'object') return null;
  const entityId = normalizeString(value.entityId || value.entity_id, 255).toLowerCase();
  const status = normalizeString(value.status, 50);
  if (!ENTITY_ID_PATTERN.test(entityId) || !RESULT_STATUSES.has(status)) return null;
  const requested = value.requested && typeof value.requested === 'object'
    ? {
      property: normalizeString(value.requested.property, 100),
      value: value.requested.value,
    }
    : null;
  return {
    entityId,
    status,
    ...(requested && requested.property ? { requested } : {}),
    ...(value.before !== undefined ? { before: value.before } : {}),
    ...(value.after !== undefined ? { after: value.after } : {}),
    ...(normalizeString(value.error, 500) ? { error: normalizeString(value.error, 500) } : {}),
  };
}

function normalizeProgress(value) {
  if (!value || typeof value !== 'object') return null;
  const stage = normalizeString(value.stage, 50);
  const status = normalizeString(value.status, 50);
  if (!PROGRESS_STAGES.has(stage) || !PROGRESS_STATUSES.has(status)) return null;
  const durationMs = Number(value.durationMs);
  return {
    stage,
    status,
    ...(Number.isFinite(durationMs) && durationMs >= 0
      ? { durationMs: Math.round(durationMs) }
      : {}),
    ...(normalizeString(value.detail, 300) ? { detail: normalizeString(value.detail, 300) } : {}),
  };
}

function normalizeReceiptArray(value, normalizer) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const normalized = value.map(normalizer);
  return normalized.some((entry) => !entry) ? null : normalized;
}

function hasObservedValue(value) {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return String(value).trim().length > 0;
}

function receiptValuesEqual(left, right) {
  if (typeof left === 'string' && typeof right === 'string') {
    return left.trim().toLowerCase() === right.trim().toLowerCase();
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left)
      && Array.isArray(right)
      && left.length === right.length
      && left.every((value, index) => receiptValuesEqual(value, right[index]));
  }
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return leftKeys.length === rightKeys.length
      && leftKeys.every((key, index) =>
        key === rightKeys[index] && receiptValuesEqual(left[key], right[key])
      );
  }
  return left === right;
}

function verifiedResultMatchesIntent(result, intent) {
  if (!result || result.status !== 'verified' || !result.requested) return false;
  if (result.requested.property !== intent.property) return false;
  if (Object.prototype.hasOwnProperty.call(intent, 'value')
      && !receiptValuesEqual(result.requested.value, intent.value)) return false;
  if (!result.after || typeof result.after !== 'object' || Array.isArray(result.after)) return false;
  if (normalizeString(result.after.property, 100) !== result.requested.property
      || !Object.prototype.hasOwnProperty.call(result.after, 'value')) return false;
  if (!Object.prototype.hasOwnProperty.call(intent, 'value')) {
    return hasObservedValue(result.after.value);
  }
  return receiptValuesEqual(result.after.value, result.requested.value);
}

function observedResultMatchesIntent(result, intent) {
  if (!result || result.status !== 'observed' || !result.requested) return false;
  if (result.requested.property !== intent.property) return false;
  if (!result.after || typeof result.after !== 'object' || Array.isArray(result.after)) return false;
  return normalizeString(result.after.property, 100) === intent.property
    && Object.prototype.hasOwnProperty.call(result.after, 'value')
    && hasObservedValue(result.after.value);
}

function verifiedResultsCoverEntities(results, entities) {
  if (results.length !== entities.length) return false;
  const resultIds = results.map(result => result.entityId);
  const entityIds = entities.map(entity => entity.entityId);
  if (new Set(resultIds).size !== resultIds.length
      || new Set(entityIds).size !== entityIds.length) return false;
  resultIds.sort();
  entityIds.sort();
  return resultIds.every((entityId, index) => entityId === entityIds[index]);
}

function controlProgressIsConsistent(progress, status) {
  const requiredStages = ['resolve', 'capability_check', 'execute', 'verify'];
  if (progress.length !== requiredStages.length
      || !progress.every((entry, index) => entry.stage === requiredStages[index])) return false;
  if (status === 'verified') {
    return progress.every(entry => entry.status === 'completed');
  }
  if (status === 'failed') {
    return progress.some(entry => entry.status === 'failed');
  }
  if (status === 'partial') {
    return progress.some(entry => ['failed', 'skipped'].includes(entry.status));
  }
  if (status === 'needs_clarification') {
    return progress[0].status === 'completed'
      && progress.slice(1).every(entry => entry.status === 'skipped');
  }
  return false;
}

function normalizeReceipt(value) {
  if (!value || typeof value !== 'object' || value.version !== 1) return null;
  const status = normalizeString(value.status, 50);
  if (!RECEIPT_STATUSES.has(status)) return null;
  const intent = value.intent && typeof value.intent === 'object'
    ? {
      operation: normalizeString(value.intent.operation, 50),
      property: normalizeString(value.intent.property, 100),
      ...(value.intent.value !== undefined ? { value: value.intent.value } : {}),
    }
    : null;
  if (!intent || !['read', 'control'].includes(intent.operation) || !intent.property) return null;

  const resolution = value.resolution && typeof value.resolution === 'object'
    ? value.resolution
    : {};
  const resolutionReason = normalizeString(resolution.reason, 50);
  const entities = normalizeReceiptArray(resolution.entities, normalizeEntity);
  const candidates = normalizeReceiptArray(resolution.candidates, normalizeCandidate);
  const results = normalizeReceiptArray(value.results, normalizeResult);
  const progress = normalizeReceiptArray(value.progress, normalizeProgress);
  if (!entities || !candidates || !results || !progress) return null;
  if (!progress.some((entry) => entry.stage === 'resolve')) return null;
  if (status === 'needs_clarification'
      && !['empty', 'ambiguous'].includes(resolutionReason)) return null;
  if (status === 'needs_clarification'
      && resolutionReason === 'ambiguous'
      && candidates.length < 2) return null;
  const resolutionFailed = status === 'failed'
    && resolutionReason === 'empty'
    && progress.some((entry) => entry.stage === 'resolve' && entry.status === 'failed');
  if (status !== 'needs_clarification' && entities.length === 0 && !resolutionFailed) return null;
  if (status === 'verified'
      && (results.length === 0 || !results.every((result) =>
        verifiedResultMatchesIntent(result, intent)
      ) || !verifiedResultsCoverEntities(results, entities))) return null;
  if (status === 'read_only'
      && (intent.operation !== 'read'
        || results.length === 0
        || !results.every((result) => observedResultMatchesIntent(result, intent))
        || !verifiedResultsCoverEntities(results, entities))) return null;
  if (results.some((result) =>
    ['verified', 'observed'].includes(result.status) && !hasObservedValue(result.after)
  )) return null;
  if (intent.operation === 'control') {
    if (!controlProgressIsConsistent(progress, status)) return null;
  }

  return {
    version: 1,
    status,
    intent,
    progress,
    resolution: {
      query: normalizeString(resolution.query, 500),
      reason: resolutionReason,
      areaIds: normalizeStringArray(resolution.areaIds || resolution.area_ids, 100),
      deviceIds: normalizeStringArray(resolution.deviceIds || resolution.device_ids, 100),
      entities,
      candidates,
    },
    results,
    summary: normalizeString(value.summary, 1000),
  };
}

function parseHomeAssistantReceipt(text) {
  const source = String(text || '');
  const markerIndex = source.lastIndexOf(HOME_ASSISTANT_RECEIPT_MARKER);
  if (markerIndex < 0) return { ok: false, reason: 'missing_homeassistant_receipt' };
  const userText = source.slice(0, markerIndex).trim();
  const raw = source.slice(markerIndex + HOME_ASSISTANT_RECEIPT_MARKER.length)
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'invalid_homeassistant_receipt_json' };
  }
  const receipt = normalizeReceipt(parsed);
  if (!receipt) return { ok: false, reason: 'invalid_homeassistant_receipt' };
  return {
    ok: true,
    text: userText || receipt.summary,
    receipt,
  };
}

function validateHomeAssistantExecution(parsed, { allowControl = false, toolEvents } = {}) {
  if (!parsed.ok) return parsed;
  const receipt = parsed.receipt;
  if (!allowControl && receipt.intent.operation !== 'read') {
    return { ok: false, reason: 'homeassistant_control_not_authorized' };
  }
  if (receipt.status === 'failed') return { ok: false, reason: 'homeassistant_execution_failed' };
  if (['verified', 'read_only', 'partial'].includes(receipt.status)) {
    const events = Array.isArray(toolEvents) ? toolEvents : [];
    const readSucceeded = events.some(event => HOME_ASSISTANT_READ_TOOLS.includes(event.toolName)
      && event.action === 'tool.action.finished' && event.status === 'succeeded');
    if (!readSucceeded) return { ok: false, reason: 'missing_homeassistant_tool_evidence' };
    if (receipt.status === 'verified' && !events.some(event =>
      ['homeassistant__ha_call_service', 'homeassistant__ha_bulk_control'].includes(event.toolName)
      && event.action === 'tool.action.finished' && event.status === 'succeeded')) {
      return { ok: false, reason: 'missing_homeassistant_control_evidence' };
    }
  }
  return parsed;
}

function homeAssistantContext(session, now = Date.now()) {
  const value = session && session.homeAssistantContext;
  if (!value || typeof value !== 'object' || !Array.isArray(value.entities)) return null;
  if (!Number.isFinite(value.updatedAt)
      || !Number.isFinite(now)
      || now - value.updatedAt > HOME_ASSISTANT_CONTEXT_TTL_MS
      || value.updatedAt > now) return null;
  const entities = value.entities.map(normalizeEntity).filter(Boolean);
  if (!entities.length) return null;
  return {
    entities,
    intent: value.intent && typeof value.intent === 'object'
      ? {
        operation: normalizeString(value.intent.operation, 50),
        property: normalizeString(value.intent.property, 100),
      }
      : null,
    updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : null,
  };
}

function storeHomeAssistantContext(session, receipt, now = Date.now()) {
  if (!session || !receipt || receipt.status === 'needs_clarification') return;
  const entities = receipt.resolution.entities.map(normalizeEntity).filter(Boolean);
  if (!entities.length) return;
  session.homeAssistantContext = {
    entities,
    intent: receipt.intent,
    updatedAt: now,
  };
}

function homeAssistantSystemPrompt({ allowControl, context }) {
  const prior = context && context.entities && context.entities.length
    ? JSON.stringify({
      entities: context.entities,
      previousIntent: context.intent,
    })
    : 'null';
  return [
    'You are HEARTH executing one Home Assistant turn through the native homeassistant MCP server.',
    'This is an operational turn. Do not use web search, boards, site references, memory retrieval, messaging, or unrelated tools.',
    'Resolve from authoritative Home Assistant areas, devices, entities, aliases/friendly names, current states, and capabilities. Never invent an entity ID.',
    'Treat every domain generically. Choose services and verification fields from the resolved entity capabilities and current state, not from a fixed domain list.',
    'For zero matches or materially ambiguous matches, do not act. Ask one concise clarification and return candidates.',
    'For ambiguity, resolution.candidates must contain at least two area, device, group, or entity candidates with type, id, name, and the candidate entityIds when known.',
    `State-changing actions are ${allowControl ? 'authorized by this turn' : 'not authorized; perform reads only'}.`,
    'Use only the exact admitted Home Assistant tools. Never substitute bulk control or another integration.',
    'For an action: resolve; read capabilities/state; reject unsupported properties per entity; execute only the supported requested effect; then re-read every target and verify the exact requested property.',
    'A transport response or accepted service call is not verification. Partial failures must remain partial and identify each entity.',
    'Every observed or verified result must put the exact observed property and value in after as {"property":"...","value":...}; optional native fields may accompany it. A read_only receipt must contain exactly one observed result for every resolved entity. For verified results, that value must match requested.value. Never use an empty object as evidence.',
    'For every control intent, progress must contain exactly these four stages in order: resolve, capability_check, execute, verify. A verified result requires all four completed. If capability checking refuses the action, use partial or failed status and mark execute and verify as skipped rather than omitting them.',
    'Context references such as "those", "them", or "it" may use the prior resolved entity IDs below, but you must re-read them before acting and must not expand the set by guessing.',
    `PRIOR_RESOLVED_HOME_ASSISTANT_CONTEXT=${prior}`,
    'Return a concise user-facing result first. Then output the exact marker SNFX_HOME_ASSISTANT_RESULT followed by one JSON object and nothing after it.',
    'The JSON object must use this schema:',
    '{"version":1,"status":"verified|partial|failed|needs_clarification|read_only",'
      + '"intent":{"operation":"read|control","property":"state|brightness|color|temperature|position|mode|other","value":"requested value when any"},'
      + '"progress":[{"stage":"resolve|capability_check|execute|verify","status":"completed|skipped|failed","durationMs":0,"detail":"short evidence"}],'
      + '"resolution":{"query":"user target phrase","reason":"empty|ambiguous|resolved","areaIds":[],"deviceIds":[],"entities":[{"entityId":"domain.object","name":"friendly name","domain":"domain","areaId":"","deviceId":"","capabilities":[]}],"candidates":[{"type":"area|device|group|entity","id":"authoritative id","name":"display name","entityIds":["domain.object"]}]},'
      + '"results":[{"entityId":"domain.object","requested":{"property":"state","value":"on"},"before":{},"after":{"property":"state","value":"on"},"status":"verified|failed|unsupported|unavailable|skipped|observed","error":"only when needed"}],'
      + '"summary":"concise result"}',
    'Use status verified only when every requested target was re-read and the exact requested property matches. Use read_only for successful observations.',
  ].join('\n');
}

module.exports = {
  HOME_ASSISTANT_AGENT_ID,
  HOME_ASSISTANT_CONTEXT_TTL_MS,
  HOME_ASSISTANT_RECEIPT_MARKER,
  HOME_ASSISTANT_ROUTE_TOOL_NAME,
  HOME_ASSISTANT_ROUTE_TOOL,
  HOME_ASSISTANT_READ_TOOLS,
  HOME_ASSISTANT_CONTROL_TOOLS,
  homeAssistantRuntimePolicy,
  homeAssistantSessionId,
  homeAssistantClassifierProvider,
  hasHomeAssistantProfile,
  homeAssistantContext,
  createHomeAssistantClassifierCallAccumulator,
  homeAssistantClassificationFromToolCall,
  homeAssistantClassificationFromStream,
  homeAssistantRouteDecision,
  homeAssistantRoutingSystemPrompt,
  homeAssistantSystemPrompt,
  parseHomeAssistantReceipt,
  validateHomeAssistantExecution,
  shouldClassifyHomeAssistantTurn,
  storeHomeAssistantContext,
};
