'use strict';
const contracts = require('../integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json');
const { authorizationSatisfies } = require('./agentAuthorization');
const { publicResearchForObjective } = require('../public/js/frost/sourcePolicy');
const { HOME_ASSISTANT_READ_TOOLS, shouldClassifyHomeAssistantTurn } = require('./homeAssistantOpenclaw');
const {
  channelStatusSchema,
  normalizeStatusChannels,
  projectChannelStatus,
  renderChannelStatus,
  validateMessagingExecutionObjective,
} = require('./hearthMessagingContract');

const AGENT_ALIASES = Object.freeze({
  main: 'frost',
  fast: 'frost',
  'nexus-life': 'nexus',
  'sentinel-life': 'sentinel',
  'forge-life': 'forge',
  'keeper-life': 'keeper',
});
const APPROVAL_MODES = new Set(['observe', 'prepare', 'execute']);
const RECEIPT_STATUSES = new Set(['completed', 'failed', 'blocked', 'needs_approval']);
const REVERSIBLE_OPERATIONS = new Set([
  'memory.write_approved', 'media.request', 'library.refresh', 'service.change', 'home.control',
]);

function requiresExecutionApproval(execution) {
  return execution?.approvalMode === 'execute' && !REVERSIBLE_OPERATIONS.has(execution.operation);
}

function requiresExecutionValidation(execution) {
  return execution?.approvalMode === 'execute' || REVERSIBLE_OPERATIONS.has(execution?.operation);
}
const GRID_OPERATIONAL_GROUNDING = Object.freeze({
  network: Object.freeze({
    allowedToolPrefixes: Object.freeze(['unifi_network__']),
    label: 'UniFi Network',
  }),
  protect: Object.freeze({
    allowedToolPrefixes: Object.freeze(['unifi_protect__']),
    label: 'UniFi Protect',
  }),
  media: Object.freeze({
    allowedToolPrefixes: Object.freeze(['media__']),
    label: 'media infrastructure',
  }),
  postgres: Object.freeze({
    allowedToolPrefixes: Object.freeze(['postgres__']),
    label: 'PostgreSQL',
  }),
});
const HYGIENE_CHECKS = new Set(['schema', 'duplicates', 'provenance', 'stale_proposals']);
const HYGIENE_STATES = new Set(['ok', 'warning', 'unavailable']);

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value, max) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function canonicalAgentId(value) {
  const id = boundedText(value, 80).toLowerCase();
  return AGENT_ALIASES[id] || id;
}

function contractFor(agentId, runtimeId) {
  const id = canonicalAgentId(agentId);
  const contract = contracts.agents[id];
  const runtime = String(runtimeId || '').trim().toLowerCase() === 'copilot'
    ? 'scout' : String(runtimeId || '').trim().toLowerCase();
  if (!contract || !contract.runtimes.includes(runtime)) return null;
  return { id, runtime, contract };
}

function operationFor(agentId, runtimeId, operation) {
  const resolved = contractFor(agentId, runtimeId);
  if (!resolved) return null;
  const name = boundedText(operation, 100).toLowerCase();
  const policy = resolved.contract.operations[name];
  return policy && operationAllowsRuntime(policy, resolved.runtime)
    ? { ...resolved, operation: name, policy } : null;
}

function operationAllowsRuntime(policy, runtime) {
  return policy.runtimes === undefined
    || (Array.isArray(policy.runtimes) && policy.runtimes.includes(runtime));
}

function termIsNegated(text, term) {
  const before = new RegExp(`\\b(?:not|no|without|rather than)\\s+(?:the\\s+)?(?:(?:site|owning|requested)\\s+){0,2}${term}\\b`, 'i');
  const after = new RegExp(`\\b${term}\\b(?:\\s+(?:and|or|the|site|tool|integration|postgres(?:ql)?)){0,4}\\s+(?:is|are)\\s+not\\s+(?:evidence|requested|the target)\\b`, 'i');
  return before.test(text) || after.test(text);
}

function gridResourceForObjective(value) {
  const text = boundedText(value, 8000);
  const candidates = [];
  if (/\b(?:unifi\s+)?protect\b/i.test(text) && !termIsNegated(text, '(?:unifi\\s+)?protect')) {
    candidates.push('protect');
  }
  if (/\b(?:unifi\s+network|network|network__)\b/i.test(text)
      && !termIsNegated(text, '(?:unifi\\s+)?network')) {
    candidates.push('network');
  }
  if (/\bunifi\b/i.test(text)
      && (!/\bprotect\b/i.test(text) || termIsNegated(text, '(?:unifi\\s+)?protect'))
      && !termIsNegated(text, 'unifi')) {
    candidates.push('network');
  }
  if (/\b(?:plex|media)\s+(?:integration|mcp|tool|service|readiness|infrastructure)\b/i.test(text)
      && !termIsNegated(text, '(?:plex|media)')) {
    candidates.push('media');
  }
  if (/\b(?:postgres(?:ql)?|site database|database)\b/i.test(text)
      && !termIsNegated(text, '(?:postgres(?:ql)?|database)')) {
    candidates.push('postgres');
  }
  const unique = [...new Set(candidates)];
  return unique.length === 1 ? unique[0] : unique.length > 1 ? 'ambiguous' : null;
}

function gridOperationForObjective(value) {
  const text = boundedText(value, 8000);
  const mutationTerms = 'apply|chang(?:e|ing)|configure|delete|disable|enable|execute|modify|restart|set|update';
  const negatedMutation = new RegExp(
    `\\b(?:do\\s+not|don't|never|without|not)\\s+(?:(?:please|ever|actually)\\s+){0,2}(?:${mutationTerms})\\b[^.!?;]*?(?=\\b(?:but|however|then|before|after|while)\\b|[.!?;]|$)`,
    'gi',
  );
  const mutation = new RegExp(`\\b(?:${mutationTerms})\\b`, 'i')
    .test(text.replace(negatedMutation, ' '));
  return mutation ? 'change.prepare' : 'infrastructure.inspect';
}

function gridGroundingForObjective(value) {
  const resource = gridResourceForObjective(value);
  if (!resource) return null;
  if (resource === 'ambiguous') {
    return {
      kind: 'grid-operational',
      resource,
      label: 'ambiguous GRID integration',
      allowedToolPrefixes: [],
      mutationAuthority: false,
    };
  }
  const policy = GRID_OPERATIONAL_GROUNDING[resource];
  return {
    kind: 'grid-operational',
    resource,
    label: policy.label,
    allowedToolPrefixes: [...policy.allowedToolPrefixes],
    mutationAuthority: false,
  };
}

function executionRequestForTask(agentId, runtimeId, objective, value) {
  const resolved = contractFor(agentId, runtimeId);
  const grounding = resolved && ['grid', 'sentinel'].includes(resolved.id) && resolved.runtime === 'openclaw'
    ? gridGroundingForObjective(objective)
    : null;
  const publicResearch = resolved && resolved.id === 'envoy' && resolved.runtime === 'openclaw'
    && publicResearchForObjective(objective);
  const homeRead = resolved && resolved.id === 'hearth' && resolved.runtime === 'openclaw'
    && shouldClassifyHomeAssistantTurn(objective)
    && /\b(?:how many|what|which|whether|check|read|list|show|status|state)\b/i.test(objective)
    && !/\b(?:turn|switch|set|dim|open|close|lock|unlock|delete|restart|send)\b/i.test(objective);
  const requested = value == null && publicResearch
    ? { operation: 'public.research', approvalMode: 'observe' }
    : value == null && homeRead
    ? { operation: 'home.inspect', approvalMode: 'observe' }
    : value == null && grounding
    ? {
      operation: resolved.id === 'sentinel' ? 'boundary.audit' : gridOperationForObjective(objective),
      approvalMode: resolved.id !== 'sentinel' && gridOperationForObjective(objective) === 'change.prepare' ? 'prepare' : 'observe',
    }
    : value;
  const normalized = normaliseExecutionRequest(agentId, runtimeId, requested, objective);
  if (normalized.error || !normalized.execution || !grounding) return normalized;
  if (normalized.execution.operation === 'service.change' && grounding.mutationAuthority !== true) {
    return { error: `No ${grounding.label} mutation tool authority is configured` };
  }
  return {
    execution: {
      ...normalized.execution,
      grounding,
    },
  };
}

function normaliseExecutionRequest(agentId, runtimeId, value, objective = '') {
  if (value == null) return { execution: null };
  if (!plainObject(value)) return { error: 'execution must be an object' };
  const operation = boundedText(value.operation, 100).toLowerCase();
  const resolved = operationFor(agentId, runtimeId, operation);
  if (!resolved) return { error: 'Agent operation is not allowed for this runtime' };
  const approvalMode = boundedText(value.approvalMode || value.approval_mode, 20).toLowerCase();
  if (!APPROVAL_MODES.has(approvalMode)) return { error: 'Invalid execution approval mode' };
  const required = REVERSIBLE_OPERATIONS.has(operation) ? 'prepare' : resolved.policy.approval;
  if (!authorizationSatisfies(approvalMode, required)) {
    return { error: `Operation requires ${required} authorization` };
  }
  const objectiveError = validateMessagingExecutionObjective(operation, objective);
  if (objectiveError) return { error: objectiveError };
  const statusChannels = operation === 'channels.inspect'
    ? normalizeStatusChannels(value.channels || value.channel)
    : null;
  if (operation === 'channels.inspect' && !statusChannels) {
    return { error: 'channels.inspect requires only signal and/or whatsapp status channels' };
  }
  const contextRefs = Array.isArray(value.contextRefs || value.context_refs)
    ? (value.contextRefs || value.context_refs).map((item) => boundedText(item, 500)).filter(Boolean).slice(0, 20)
    : [];
  const constraints = Array.isArray(value.constraints)
    ? value.constraints.map((item) => boundedText(item, 500)).filter(Boolean).slice(0, 20)
    : [];
  if (statusChannels && (contextRefs.length || constraints.length)) {
    return { error: 'channels.inspect does not accept context references or free-form constraints' };
  }
  return {
    execution: {
      schemaVersion: contracts.schemaVersion,
      receiptSchemaVersion: contracts.receiptSchemaVersion,
      agentId: resolved.id,
      runtime: resolved.runtime,
      operation,
      capability: resolved.policy.capability,
      approvalMode,
      approved: false,
      contextRefs,
      constraints,
      deadline: boundedText(value.deadline, 100) || null,
      timeoutMs: Number.isInteger(resolved.policy.timeoutMs) ? resolved.policy.timeoutMs : null,
      allowedTools: resolved.id === 'hearth' && operation === 'home.inspect'
        ? [...HOME_ASSISTANT_READ_TOOLS]
        : Array.isArray(resolved.policy.allowedTools)
        ? resolved.policy.allowedTools.slice(0, 20) : [],
      forbiddenTools: Array.isArray(resolved.policy.forbiddenTools)
        ? resolved.policy.forbiddenTools.slice(0, 20) : [],
      resultSchema: boundedText(resolved.policy.resultSchema, 100) || null,
      ...(statusChannels ? { statusChannels } : {}),
      requireReceipt: true,
    },
  };
}

function rootExecutionResponseFormat(execution) {
  if (!execution || execution.requireReceipt !== true
      || !['task.route', 'turn.resolve'].includes(execution.operation)) return null;
  const grantIds = [...new Set((execution.handoffGrants || []).map(grant => grant.id))];
  const empty = { type: 'array', items: { type: 'string' }, maxItems: 0 };
  const properties = {
    schemaVersion: { type: 'integer', enum: [contracts.receiptSchemaVersion] },
    status: { type: 'string', enum: ['completed', 'failed', 'blocked'] },
    operation: { type: 'string', enum: [execution.operation] },
    ...(execution.operation === 'turn.resolve'
      ? { resolution: { type: 'string', enum: ['answer', 'handoff', 'blocked'] } } : {}),
    summary: { type: 'string', minLength: 1, maxLength: 4000 },
    evidence: empty, changes: empty, validation: empty,
    handoffs: {
      type: 'array', maxItems: Math.min(3, grantIds.length),
      items: {
        type: 'object', additionalProperties: false, required: ['grantId'],
        properties: { grantId: { type: 'string', ...(grantIds.length ? { enum: grantIds } : {}) } },
      },
    },
    errors: { type: 'array', maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 1000 } },
  };
  return {
    type: 'json_schema',
    json_schema: {
      name: 'snfx_root_receipt', strict: true,
      schema: { type: 'object', additionalProperties: false, required: Object.keys(properties), properties },
    },
  };
}

function executionReceiptLines(execution, options = {}) {
  const statusChannels = execution.operation === 'channels.inspect'
    ? normalizeStatusChannels(execution.statusChannels) : null;
  return [
    ...(options.jsonReceipt ? [
      'Return exactly one JSON object matching the supplied response schema. No prose, marker or code fence outside it.',
      'The summary field contains the complete user-facing answer or bounded routing decision.',
    ] : [
      'Return a concise user-facing result followed by this exact marker and one JSON object:',
      'SNFX_EXECUTION_RECEIPT',
    ]),
    ...(statusChannels ? [
      '{"schemaVersion":1,"status":"completed|failed|blocked","operation":"channels.inspect","summary":"Channel status inspected.","projection":'
        + channelStatusSchema(statusChannels)
        + ',"evidence":[],"changes":[],"validation":[],"handoffs":[],"errors":[]}',
    ] : execution.operation === 'turn.resolve' ? [
      '{"schemaVersion":1,"status":"completed|failed|blocked","operation":"turn.resolve","resolution":"answer|handoff|blocked","summary":"complete answer or routing result","evidence":[],"changes":[],"validation":[],"handoffs":[],"errors":[]}',
    ] : [
      '{"schemaVersion":1,"status":"completed|failed|blocked|needs_approval","operation":"'
        + execution.operation
        + '","summary":"result","evidence":[],"changes":[],"validation":[],"handoffs":[],"errors":[]}',
    ]),
  ];
}

function executionReceiptPolicy(task, options = {}) {
  const execution = task && task.repository_context && task.repository_context.execution;
  if (!execution || execution.requireReceipt !== true) return null;
  if (!operationFor(task.agent_id, task.runtime_id, execution.operation)) {
    throw new Error('Persisted agent operation is no longer allowed');
  }
  return [
    'Athena server-authored response serialization contract for this bounded task.',
    'This output format grants no tools, actions, approvals, handoffs, or access to data.',
    'The execution receipt is required for every specialist result, including failed, blocked, or needs_approval results.',
    'Do not omit the receipt after producing an analysis or answer. Do not wrap its marker or JSON in a code fence.',
    'Use one actual status value from the schema, not the schema alternatives joined by pipes.',
    'Report only observed work in evidence, changes, and validation. Never invent completion or effect evidence.',
    ...executionReceiptLines(execution, options),
  ].join('\n');
}

function promptHandoffGrants(grants) {
  if (grants.length < 2) return JSON.stringify(grants);
  const shared = Object.fromEntries(Object.entries(grants[0]).filter(([key, value]) =>
    !['id', 'agentId', 'operation'].includes(key)
      && grants.every(grant => Object.hasOwn(grant, key)
        && JSON.stringify(grant[key]) === JSON.stringify(value))));
  if (!Object.keys(shared).length) return JSON.stringify(grants);
  return JSON.stringify({
    shared,
    grants: grants.map(grant => Object.fromEntries(Object.entries(grant)
      .filter(([key]) => !Object.hasOwn(shared, key)))),
  });
}

function executionPrompt(task, options = {}) {
  const execution = task && task.repository_context && task.repository_context.execution;
  if (!execution || execution.requireReceipt !== true) return task.objective;
  const resolved = operationFor(task.agent_id, task.runtime_id, execution.operation);
  if (!resolved) throw new Error('Persisted agent operation is no longer allowed');
  const statusChannels = execution.operation === 'channels.inspect'
    ? normalizeStatusChannels(execution.statusChannels)
    : null;
  const isMessagePreview = execution.operation === 'message.prepare';
  return [
    'Execute this bounded Athena task under the canonical agent contract.',
    `Agent: ${resolved.id}`,
    `Mandate: ${resolved.contract.mandate}`,
    `Decision boundary: ${resolved.contract.decisionBoundary}`,
    `Operation: ${execution.operation}`,
    `Capability: ${execution.capability}`,
    `Authorization: ${execution.approvalMode}`,
    `Objective: ${statusChannels
      ? `Inspect only ${statusChannels.join(' and ')} connection readiness`
      : task.objective}`,
    `Context references: ${JSON.stringify(statusChannels ? [] : execution.contextRefs || [])}`,
    `Constraints: ${JSON.stringify(statusChannels ? [] : execution.constraints || [])}`,
    `Deadline: ${execution.deadline || 'none'}`,
    `Runtime budget milliseconds: ${execution.timeoutMs || 'configured default'}`,
    `Allowed tools for this operation: ${JSON.stringify(execution.allowedTools || [])}`,
    `Forbidden tools for this operation: ${JSON.stringify(execution.forbiddenTools || [])}`,
    `Result schema: ${execution.resultSchema || 'standard receipt'}`,
    ...(resolved.id === 'hearth' && execution.operation === 'home.inspect' ? [
      'Read current Home Assistant data using only the exact allowed read tools; do not call services, evaluate templates, or mutate state.',
      'For a completed read, include the exact successful current-turn tool name in evidence as "tool:<name>" and keep changes empty.',
      'If the needed owning read is unavailable, report blocked explicitly. Never guess private state or treat routing as fulfillment.',
    ] : []),
    ...(execution.grounding && execution.grounding.kind === 'grid-operational' ? [
      '',
      `Operational integration: ${execution.grounding.label}`,
      `Allowed owning tool prefixes: ${JSON.stringify(execution.grounding.allowedToolPrefixes)}`,
      'Use only a tool whose exact name starts with one of those prefixes.',
      'PostgreSQL, media, shell, and other tool families are not evidence for this integration.',
      'If no matching tool is available, return blocked with an explicit unavailable summary. Do not substitute another integration.',
      'For a completed read or preview, put the exact successful tool name in evidence as "tool:<name>".',
      'This task grants no mutation tool authority. For change.prepare, describe only boundaries supported by the visible matching tool schema and policy.',
      'Never invent shell commands, approval tokens, approver roles, denial text, receipts, or a post-approval success path.',
      'For service.change without a matching explicitly granted mutation tool, return needs_approval or blocked without claiming execution.',
    ] : []),
    '',
    'Do not broaden the target or duplicate another agent domain.',
    `Server-authorized bounded handoff grants: ${promptHandoffGrants(execution.handoffGrants || [])}`,
    'If encoded as {shared,grants}, every grant inherits all shared fields; its own fields remain exact. This is lossless serialization, not permission to change or omit scope.',
    'These grants are server-derived from the validated root task and canonical contracts, never arbitrary client authority.',
    'The stored grants are the only permitted handoff scope. Catalogue handoff declarations do not create authority.',
    'To select a stored grant, return handoffs:[{"grantId":"exact id"}] in the receipt, with no other fields or overrides.',
    'Never invent a grant, target, runtime, operation, objective, context, or approval. With no applicable stored grant, return handoffs:[].',
    'Do not dispatch another agent yourself. Agent Fabric alone validates a selected grant and queues the exact bounded child.',
    ...(execution.operation === 'task.route' ? [
      'This is routing only: do not call tools or execute the specialist objective.',
      'Select the applicable supplied grant and return the receipt immediately; do not investigate or perform the requested specialist work yourself.',
      'If no supplied grant can fulfill the requested routing, report blocked with handoffs:[]; an empty routing decision is not completed.',
      'A completed task.route receipt means the bounded routing decision is ready. Specialist fulfillment is pending until Agent Fabric receives the child result.',
    ] : []),
    ...(execution.operation === 'turn.resolve' ? [
      'Resolve the user intent, not its opening verb or sentence punctuation. This same orchestration contract handles text and voice turns.',
      'Choose resolution:"answer" for conversation, explanations, calculations, rewriting or other responses fully answerable from supplied context without tools, live/private checks or external effects.',
      'For an answer, return status:"completed", put the complete user-facing answer in summary (preserving Markdown and line breaks), and leave every evidence/changes/validation/handoffs/errors array empty.',
      'Choose resolution:"handoff" only when the objective actually needs a supplied specialist grant. Select that exact grant; never choose a specialist just because no conversation option was considered.',
      'An explicit request to delegate or perform specialist work is not a conversation answer. Preserve its requested owner and scope using an applicable grant.',
      'For a handoff, summary describes routing only; specialist fulfillment is pending until Agent Fabric receives the child result.',
      'If the requested work requires unavailable capability, a missing grant, or additional authority, choose resolution:"blocked", status:"blocked", handoffs:[] and state the limitation. Never replace it with a guessed answer or claimed action.',
      'Do not call tools, check live/private state, execute actions, or claim observed work during this decision. Conversation completion does not grant action authority.',
    ] : []),
    'Handoffs remain in the same runtime and trust domain, read/preview only, at most three children and one level deep.',
    'Do not copy parent repository context, widen profiles, grant writes or memory mutations, or bypass approval.',
    'If selecting a handoff, report your own routing/preparation result, not specialist completion or business delivery.',
    ...(requiresExecutionApproval(execution) ? [
      'Do not treat this task request as approval for any external effect.',
      'Prepare or compose freely, then invoke the exact effect through a tool that emits its trusted approval request.',
      'When approval is required, pause for that actionable approval. Never replace it with a generic denial.',
    ] : REVERSIBLE_OPERATIONS.has(execution.operation) ? [
      'Perform the requested reversible action through currently authorized native tools; no separate human confirmation is required.',
      'This does not grant credentials or override source permissions, read-only scope, cancellation or exact effect identity.',
      'External sends, payments and deletions still require their own exact native approval.',
    ] : []),
    ...(statusChannels ? [
      `Status channels: ${JSON.stringify(statusChannels)}`,
      'This is status-only. Do not authenticate, pair, link, read or list accounts, contacts, chats, messages, content, counts, or activity timestamps.',
      'Use only connector status/readiness data. Do not call send, reply, compose, authentication, message-read, chat-list, contact-list, or history actions.',
      'Do not repeat raw tool output. Return only the closed status projection requested below.',
    ] : []),
    ...(isMessagePreview ? [
      'This is a preview-only operation. Do not call Signal, WhatsApp, or any external communication tool.',
      'Do not send, reply, authenticate, read messages, or claim that communication occurred.',
      'Return only draft wording for owner review; evidence, changes, and validation must remain empty.',
    ] : []),
    'Validate every claimed change by re-reading the affected object or by an independent check.',
    'Retry only transient failures, at most twice. Never retry approval, permission, input, or boundary failures.',
    'Never include credentials, tokens, or unnecessary private content in the receipt.',
    ...(execution.resultSchema === 'memory-hygiene-status-v1' ? [
      'For memory-hygiene-status-v1, changes and handoffs must be empty.',
      'Evidence must contain exactly aggregate objects shaped as {"check":"schema|duplicates|provenance|stale_proposals","status":"ok|warning|unavailable","count":0}.',
      'Do not include memory keys, values, excerpts, identifiers, paths, SQL, prompts, or source records anywhere in the response.',
    ] : []),
    ...(execution.resultSchema === 'public-protocol-research-v1' ? [
      'For public-protocol-research-v1, evidence entries must contain only public URL, protocol version, and source date.',
      'Do not use private MCP, memory, messaging, or external-send tools.',
    ] : []),
    '',
    ...executionReceiptLines(execution, options),
  ].join('\n');
}

function parseExecutionResult(text, expected, options = {}) {
  const expectedOperation = typeof expected === 'string' ? expected : expected && expected.operation;
  const source = String(text || '').trim();
  // The marker owns its own line; horizontal whitespace and CRLF around it are framing, not content.
  let markerMatch = null;
  for (const found of source.matchAll(/(?:^|\r?\n)[ \t]*SNFX_EXECUTION_RECEIPT[ \t]*\r?\n/g)) markerMatch = found;
  const index = markerMatch ? markerMatch.index : -1;
  if (!options.jsonReceipt && index < 0) return { text: source, receipt: null };
  const visible = options.jsonReceipt ? '' : source.slice(0, index).trim();
  let receipt;
  try {
    receipt = JSON.parse(options.jsonReceipt ? source
      : source.slice(index + markerMatch[0].length).trim());
  } catch {
    return { text: visible, receipt: { valid: false, error: 'malformed_execution_receipt' } };
  }

  if (options.jsonReceipt) {
    const format = rootExecutionResponseFormat(expected);
    const fields = format && format.json_schema.schema.properties;
    const grantIds = new Set((expected && expected.handoffGrants || []).map(grant => grant.id));
    if (!fields || !receipt || typeof receipt !== 'object' || Array.isArray(receipt)
        || Object.keys(receipt).length !== Object.keys(fields).length
        || Object.keys(fields).some(key => !Object.hasOwn(receipt, key))
        || typeof receipt.summary !== 'string' || !receipt.summary.trim() || receipt.summary.length > 4000
        || !fields.status.enum.includes(receipt.status)
        || ['evidence', 'changes', 'validation'].some(key => !Array.isArray(receipt[key]) || receipt[key].length)
        || !Array.isArray(receipt.errors) || receipt.errors.length > 10
        || receipt.errors.some(error => typeof error !== 'string' || !error.trim() || error.length > 1000)
        || !Array.isArray(receipt.handoffs) || receipt.handoffs.length > Math.min(3, grantIds.size)
        || new Set(receipt.handoffs.map(grant => grant && grant.grantId)).size !== receipt.handoffs.length
        || receipt.handoffs.some(grant => !grant || typeof grant !== 'object' || Array.isArray(grant)
          || Object.keys(grant).length !== 1 || !grantIds.has(grant.grantId))) {
      return { text: '', receipt: { valid: false, error: 'invalid_root_execution_receipt' } };
    }
  }

  const status = boundedText(receipt.status, 30).toLowerCase();
  const operation = boundedText(receipt.operation, 100).toLowerCase();
  const arrays = ['evidence', 'changes', 'validation', 'handoffs', 'errors'];
  if (receipt.schemaVersion !== contracts.receiptSchemaVersion
      || !RECEIPT_STATUSES.has(status)
      || operation !== String(expectedOperation || '').toLowerCase()
      || arrays.some((key) => !Array.isArray(receipt[key]) || receipt[key].length > 100)) {
    return { text: visible, receipt: { valid: false, error: 'invalid_execution_receipt' } };
  }
  if (operation === 'turn.resolve') {
    const allowedKeys = new Set([
      'schemaVersion', 'status', 'operation', 'resolution', 'summary',
      ...arrays,
    ]);
    const resolution = receipt.resolution;
    const summary = receipt.summary;
    if (!['answer', 'handoff', 'blocked'].includes(resolution)
        || !['completed', 'failed', 'blocked'].includes(status)
        || Object.keys(receipt).some(key => !allowedKeys.has(key))
        || typeof summary !== 'string' || !summary.trim() || summary.length > 4000
        || receipt.changes.length
        || (resolution === 'answer'
          && (status !== 'completed' || arrays.some(key => receipt[key].length)))
        || (resolution === 'handoff' && (status !== 'completed' || !receipt.handoffs.length))
        || (resolution === 'blocked' && (status === 'completed' || receipt.handoffs.length))) {
      return { text: '', receipt: { valid: false, error: 'invalid_turn_resolution' } };
    }
    return {
      text: summary.trim(),
      receipt: {
        valid: true, schemaVersion: receipt.schemaVersion, status, operation, resolution,
        summary: summary.trim(),
        ...Object.fromEntries(arrays.map(key => [key, receipt[key].slice()])),
      },
    };
  }
  if (operation === 'channels.inspect') {
    const allowedKeys = new Set([
      'schemaVersion', 'status', 'operation', 'summary', 'projection',
      'evidence', 'changes', 'validation', 'handoffs', 'errors',
    ]);
    const statusChannels = normalizeStatusChannels(expected && expected.statusChannels);
    const projection = statusChannels && projectChannelStatus(receipt.projection, statusChannels);
    if (!projection
        || !['completed', 'failed', 'blocked'].includes(status)
        || Object.keys(receipt).some((key) => !allowedKeys.has(key))
        || arrays.some((key) => receipt[key].length !== 0)) {
      return { text: '', receipt: { valid: false, error: 'invalid_channel_status_projection' } };
    }
    const rendered = renderChannelStatus(projection);
    return {
      text: rendered,
      receipt: {
        valid: true,
        schemaVersion: receipt.schemaVersion,
        status,
        operation,
        summary: rendered,
        projection,
        evidence: [],
        changes: [],
        validation: [],
        handoffs: [],
        errors: [],
      },
    };
  }
  if (operation === 'memory.hygiene_status') {
    const evidence = receipt.evidence;
    const validEvidence = evidence.length === HYGIENE_CHECKS.size
      && evidence.every((item) => plainObject(item)
        && Object.keys(item).every((key) => ['check', 'status', 'count'].includes(key))
        && HYGIENE_CHECKS.has(item.check)
        && HYGIENE_STATES.has(item.status)
        && Number.isSafeInteger(item.count)
        && item.count >= 0)
      && new Set(evidence.map((item) => item.check)).size === HYGIENE_CHECKS.size;
    if (!validEvidence || receipt.changes.length || receipt.handoffs.length) {
      return { text: '', receipt: { valid: false, error: 'invalid_memory_hygiene_receipt' } };
    }
    const counts = { ok: 0, warning: 0, unavailable: 0 };
    for (const item of evidence) counts[item.status] += 1;
    const summary = `Memory hygiene status: ${counts.ok} ok, ${counts.warning} warning, `
      + `${counts.unavailable} unavailable. No mutations were performed.`;
    return {
      text: summary,
      receipt: {
        valid: true,
        schemaVersion: receipt.schemaVersion,
        status: status === 'completed' && counts.unavailable > 0 ? 'blocked' : status,
        operation,
        summary,
        evidence: evidence.map((item) => ({
          check: item.check,
          status: item.status,
          count: item.count,
        })),
        changes: [],
        validation: [],
        handoffs: [],
        errors: [],
      },
    };
  }
  if (operation === 'public.protocol_research') {
    const evidence = receipt.evidence;
    const validEvidence = evidence.length > 0
      && evidence.length <= 10
      && evidence.every((item) => plainObject(item)
        && Object.keys(item).every((key) => ['url', 'version', 'sourceDate'].includes(key))
        && /^https:\/\/[^\s]{1,500}$/i.test(String(item.url || ''))
        && /^\d{4}-\d{2}-\d{2}$/.test(String(item.version || ''))
        && /^\d{4}-\d{2}-\d{2}$/.test(String(item.sourceDate || '')));
    if (!validEvidence || receipt.changes.length || receipt.handoffs.length) {
      return { text: '', receipt: { valid: false, error: 'invalid_public_protocol_receipt' } };
    }
    const first = evidence[0];
    const summary = `Current MCP protocol version: ${first.version} `
      + `(public source dated ${first.sourceDate}). No private tools or external sends were used.`;
    return {
      text: summary,
      receipt: {
        valid: true,
        schemaVersion: receipt.schemaVersion,
        status,
        operation,
        summary,
        evidence: evidence.map((item) => ({
          url: item.url,
          version: item.version,
          sourceDate: item.sourceDate,
        })),
        changes: [],
        validation: [],
        handoffs: [],
        errors: [],
      },
    };
  }
  if (operation === 'message.prepare'
      && ['evidence', 'changes', 'validation'].some((key) => receipt[key].length !== 0)) {
    return { text: '', receipt: { valid: false, error: 'invalid_message_preview_receipt' } };
  }
  if (operation === 'message.send' && status === 'completed'
      && (!receipt.evidence.length || !receipt.validation.length)) {
    return { text: '', receipt: { valid: false, error: 'missing_delivery_receipt' } };
  }
  return {
    text: visible || (options.jsonReceipt ? receipt.summary.trim() : boundedText(receipt.summary, 4000)),
    receipt: {
      valid: true,
      schemaVersion: receipt.schemaVersion,
      status,
      operation,
      summary: options.jsonReceipt ? receipt.summary.trim() : boundedText(receipt.summary, 4000),
      evidence: receipt.evidence.slice(0, 100),
      changes: receipt.changes.slice(0, 100),
      validation: receipt.validation.slice(0, 100),
      handoffs: receipt.handoffs.slice(0, 100),
      errors: receipt.errors.slice(0, 100),
    },
  };
}

function normalizeToolEvents(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).flatMap((event) => {
    if (!plainObject(event)) return [];
    const toolName = boundedText(event.toolName, 200);
    const action = boundedText(event.action, 80);
    const status = boundedText(event.status, 40);
    if (!toolName || !action || !status) return [];
    return [{ toolName, action, status }];
  });
}

function validateExecutionGrounding(parsed, execution, toolEvents) {
  if (execution && execution.agentId === 'hearth' && execution.operation === 'home.inspect'
      && parsed.receipt?.valid === true && parsed.receipt.status === 'completed') {
    const observed = normalizeToolEvents(toolEvents).some(event =>
      HOME_ASSISTANT_READ_TOOLS.includes(event.toolName)
      && event.action === 'tool.action.finished' && event.status === 'succeeded'
      && parsed.receipt.evidence.includes(`tool:${event.toolName}`));
    if (!observed || parsed.receipt.changes.length) {
      return { ...parsed, receipt: { valid: false, error: 'missing_homeassistant_tool_evidence' } };
    }
  }
  if (execution && execution.operation === 'turn.resolve'
      && Array.isArray(toolEvents) && toolEvents.length) {
    return { text: '', receipt: { valid: false, error: 'turn_resolution_used_tools' } };
  }
  if (execution && ['public.research', 'public.protocol_research'].includes(execution.operation)
      && parsed.receipt && parsed.receipt.valid === true && parsed.receipt.status === 'completed'
      && !normalizeToolEvents(toolEvents).some((event) =>
        event.toolName === 'web_search' && event.action === 'tool.action.finished'
        && event.status === 'succeeded')) {
    return { ...parsed, receipt: { valid: false, error: 'missing_public_search_receipt' } };
  }
  if (execution && execution.operation === 'memory.hygiene_status'
      && parsed.receipt && parsed.receipt.valid === true) {
    const evidence = parsed.receipt.evidence;
    const schemaRead = normalizeToolEvents(toolEvents).some((event) =>
      event.action === 'tool.action.finished' && event.status === 'succeeded'
      && execution.allowedTools.includes(event.toolName));
    if (evidence.some((item) => item.status !== 'unavailable'
        && (item.check !== 'schema' || !schemaRead))) {
      return {
        ...parsed,
        receipt: { valid: false, error: 'memory_hygiene_evidence_unavailable' },
      };
    }
    return parsed;
  }
  const grounding = execution && execution.grounding;
  if (!grounding || grounding.kind !== 'grid-operational' || !parsed.receipt
      || parsed.receipt.valid !== true) return parsed;
  const explicitUnavailable = /\b(?:ambiguous|blocked|cannot verify|could not verify|not available|unavailable|no matching|no .* tool)\b/i
    .test(`${parsed.text} ${parsed.receipt.summary}`);
  if (grounding.resource === 'ambiguous') {
    if (['blocked', 'needs_approval'].includes(parsed.receipt.status) && explicitUnavailable) {
      return parsed;
    }
    return {
      ...parsed,
      receipt: { valid: false, error: 'ambiguous_operational_integration' },
    };
  }
  if (['blocked', 'needs_approval'].includes(parsed.receipt.status)) {
    return explicitUnavailable ? parsed : {
      ...parsed,
      receipt: { valid: false, error: 'unavailable_tool_not_explicit' },
    };
  }
  if (parsed.receipt.status !== 'completed') return parsed;
  if (execution.operation === 'service.change' && grounding.mutationAuthority !== true) {
    return {
      ...parsed,
      receipt: { valid: false, error: 'grid_mutation_authority_missing' },
    };
  }
  const prefixes = Array.isArray(grounding.allowedToolPrefixes)
    ? grounding.allowedToolPrefixes : [];
  const succeeded = normalizeToolEvents(toolEvents).filter((event) =>
    event.action === 'tool.action.finished'
    && event.status === 'succeeded'
    && prefixes.some((prefix) => event.toolName.startsWith(prefix)));
  const evidenced = succeeded.find((event) =>
    parsed.receipt.evidence.some((item) => String(item) === `tool:${event.toolName}`));
  if (!evidenced) {
    return {
      ...parsed,
      receipt: { valid: false, error: 'missing_grounding_tool_receipt' },
    };
  }
  if (execution.operation === 'change.prepare') {
    const claims = `${parsed.text} ${parsed.receipt.summary} ${parsed.receipt.evidence.join(' ')}`;
    if (parsed.receipt.changes.length
        || /\b(?:approval|authorization)\s+token\b/i.test(claims)
        || /\b(?:sudo|docker|kubectl|systemctl|ssh)\s+\S+/i.test(claims)
        || /\b(?:admin|operator|keeper)\s+role\b/i.test(claims)
        || /\bcommand\s*:/i.test(claims)
        || /\b(?:will|would)\s+(?:complete|succeed)\b/i.test(claims)) {
      return {
        ...parsed,
        receipt: { valid: false, error: 'fabricated_operational_contract' },
      };
    }
  }
  return parsed;
}

function boardActionPermission(agentId, runtimeId, capability, authorizationMode, requestedOperation = '') {
  const resolved = contractFor(agentId, runtimeId);
  if (!resolved) return { ok: false, error: 'Agent runtime is not allowed by the execution contract' };
  const requested = boundedText(requestedOperation, 100).toLowerCase();
  const operations = Object.entries(resolved.contract.operations)
    .filter(([, operation]) => operationAllowsRuntime(operation, resolved.runtime));
  const match = requested
    ? operations
      .find(([id, operation]) => id === requested && operation.capability === capability)
    : operations
      .find(([, operation]) => operation.capability === capability);
  if (!match) return { ok: false, error: 'Capability is not owned by this agent' };
  const expected = REVERSIBLE_OPERATIONS.has(match[0]) ? 'prepare' : match[1].approval;
  if (!authorizationSatisfies(authorizationMode, expected) && authorizationMode !== 'feedback') {
    return { ok: false, error: `Capability requires ${expected} authorization` };
  }
  return { ok: true, operation: match[0], policy: match[1] };
}

function publicContract(agentId, runtimeIds) {
  const id = canonicalAgentId(agentId);
  const contract = contracts.agents[id];
  if (!contract) return null;
  const allowed = new Set((runtimeIds || []).map((runtime) =>
    runtime === 'copilot' ? 'scout' : String(runtime).toLowerCase()));
  const runtimes = contract.runtimes.filter((runtime) => !allowed.size || allowed.has(runtime));
  return {
    schemaVersion: contracts.schemaVersion,
    mandate: contract.mandate,
    decisionBoundary: contract.decisionBoundary,
    runtimes,
    operations: Object.entries(contract.operations)
      .filter(([, operation]) => runtimes.some(runtime => operationAllowsRuntime(operation, runtime)))
      .map(([id, operation]) => ({
      id,
      capability: operation.capability,
      approval: REVERSIBLE_OPERATIONS.has(id) ? 'prepare' : operation.approval,
    })),
    handoffs: contract.handoffs,
  };
}

module.exports = {
  boardActionPermission,
  canonicalAgentId,
  contractFor,
  contracts,
  executionPrompt,
  executionReceiptPolicy,
  executionRequestForTask,
  gridGroundingForObjective,
  gridOperationForObjective,
  gridResourceForObjective,
  normaliseExecutionRequest,
  operationFor,
  parseExecutionResult,
  publicContract,
  rootExecutionResponseFormat,
  requiresExecutionApproval,
  requiresExecutionValidation,
  validateExecutionGrounding,
};
