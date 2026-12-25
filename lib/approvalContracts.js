'use strict';

const crypto = require('crypto');

const APPROVAL_SCHEMA_VERSION = 1;
const MAX_PREVIEW_BYTES = 24000;
const MAX_MESSAGE_BODY_BYTES = 20000;
const MAX_MESSAGE_RECIPIENTS = 50;
const MAX_MESSAGE_ATTACHMENTS = 20;
const SENSITIVE_KEY = /(?:authorization|cookie|credential|password|passwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|session[_-]?id)/i;
const READ_ONLY_ACTION = /(?:^|[._-])(?:read|search|status|inspect|list|get|query|diagnose|preview|draft|compose|prepare|analy[sz]e)(?:$|[._-])/i;
const EFFECT_RULES = [
  ['external_message', /(?:^|[._-])(?:send|reply|forward)(?:$|[._-])/i],
  ['publish', /(?:^|[._-])(?:publish|schedule|post)(?:$|[._-])/i],
  ['purchase', /(?:^|[._-])(?:purchase|buy|order|pay)(?:$|[._-])/i],
  ['destructive_write', /(?:^|[._-])(?:delete|remove|destroy|wipe|truncate)(?:$|[._-])/i],
  ['credential_security', /(?:^|[._-])(?:credential|permission|security|auth|secret|token|key)(?:$|[._-])/i],
  ['infrastructure_mutation', /(?:^|[._-])(?:exec|execute|deploy|restart|stop|start|scale|configure|config|write|mutate|update)(?:$|[._-])/i],
  ['device_control', /(?:^|[._-])(?:control|turnon|turnoff|lock|unlock|arm|disarm|set)(?:$|[._-])/i],
];
const REVERSIBLE_EFFECTS = new Set(['credential_security', 'infrastructure_mutation', 'device_control']);

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value, max = 500) {
  return typeof value === 'string'
    ? value.replace(/\s+/g, ' ').trim().slice(0, max)
    : '';
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (plainObject(value)) {
    return `{${Object.keys(value).sort().map((key) =>
      `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function actionFingerprint(value) {
  return crypto.createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

function sanitizeValue(value, depth = 0) {
  if (depth > 6) return '[omitted]';
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return value.slice(0, 12000);
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizeValue(item, depth + 1));
  if (!plainObject(value)) return String(value).slice(0, 500);
  const output = {};
  for (const [key, child] of Object.entries(value).slice(0, 100)) {
    if (SENSITIVE_KEY.test(key)) {
      output[key] = '[redacted]';
      continue;
    }
    output[key] = sanitizeValue(child, depth + 1);
  }
  return output;
}

function boundedPreview(value) {
  const sanitized = sanitizeValue(value);
  const serialized = JSON.stringify(sanitized);
  if (Buffer.byteLength(serialized, 'utf8') <= MAX_PREVIEW_BYTES) return sanitized;
  return { notice: 'Preview omitted because it exceeds the safe display limit' };
}

function completeSanitizedValue(value, depth = 0) {
  if (depth > 6) return { ok: false };
  if (value == null || typeof value === 'boolean' || typeof value === 'number') {
    return { ok: true, value };
  }
  if (typeof value === 'string') {
    return value.length <= 12000 ? { ok: true, value } : { ok: false };
  }
  if (Array.isArray(value)) {
    if (value.length > 50) return { ok: false };
    const output = [];
    for (const item of value) {
      const child = completeSanitizedValue(item, depth + 1);
      if (!child.ok) return { ok: false };
      output.push(child.value);
    }
    return { ok: true, value: output };
  }
  if (!plainObject(value) || Object.keys(value).length > 100) return { ok: false };
  const output = {};
  for (const [key, childValue] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) {
      output[key] = '[redacted]';
      continue;
    }
    const child = completeSanitizedValue(childValue, depth + 1);
    if (!child.ok) return { ok: false };
    output[key] = child.value;
  }
  return { ok: true, value: output };
}

function firstValue(value, keys) {
  if (!plainObject(value)) return undefined;
  for (const key of keys) {
    if (value[key] !== undefined) return value[key];
  }
  return undefined;
}

function normalizeAttachments(value) {
  if (!Array.isArray(value)) return [];
  if (value.length > MAX_MESSAGE_ATTACHMENTS) return null;
  const attachments = [];
  for (const item of value) {
    if (!plainObject(item)) return null;
    const rawName = firstValue(item, ['name', 'filename', 'fileName']);
    const rawType = firstValue(item, ['type', 'mimeType', 'contentType']);
    if ((typeof rawName === 'string' && rawName.length > 255)
      || (typeof rawType === 'string' && rawType.length > 120)) return null;
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    const type = typeof rawType === 'string' ? rawType.trim() : '';
    const size = Number(firstValue(item, ['size', 'sizeBytes', 'bytes']));
    if (!name && !type && !Number.isFinite(size)) return null;
    attachments.push({
      ...(name ? { name } : {}),
      ...(type ? { type } : {}),
      ...(Number.isFinite(size) && size >= 0 ? { size } : {}),
    });
  }
  return attachments;
}

function messagePreview(parameters, toolName) {
  if (!plainObject(parameters)) return null;
  const recipientsValue = firstValue(parameters, [
    'recipients', 'recipient', 'to', 'targets', 'target', 'address',
  ]);
  const rawRecipients = Array.isArray(recipientsValue) ? recipientsValue : [recipientsValue];
  if (rawRecipients.length > MAX_MESSAGE_RECIPIENTS
    || rawRecipients.some((item) => typeof item !== 'string' || item.length > 500)) return null;
  const recipients = rawRecipients
    .map((item) => item.trim())
    .filter(Boolean);
  const body = firstValue(parameters, ['body', 'content', 'message', 'text']);
  if (!recipients.length || typeof body !== 'string'
    || Buffer.byteLength(body, 'utf8') > MAX_MESSAGE_BODY_BYTES) return null;
  const attachments = normalizeAttachments(firstValue(parameters, ['attachments', 'files']) || []);
  if (!attachments) return null;
  const accountLabel = boundedText(firstValue(parameters, [
    'accountLabel', 'account', 'fromLabel', 'senderLabel',
  ]), 200);
  const channel = boundedText(firstValue(parameters, ['channel', 'provider']), 80)
    || (/signal/i.test(toolName) ? 'Signal'
      : /whatsapp/i.test(toolName) ? 'WhatsApp'
        : /mail|email|outlook/i.test(toolName) ? 'Email' : 'Message');
  const rawSubject = firstValue(parameters, ['subject', 'title']);
  if (typeof rawSubject === 'string' && rawSubject.length > 1000) return null;
  const subject = typeof rawSubject === 'string' ? rawSubject.trim() : '';
  const thread = completeSanitizedValue(firstValue(parameters, [
    'replyContext', 'threadContext', 'thread', 'inReplyTo',
  ]) || null);
  const scheduling = completeSanitizedValue(firstValue(parameters, [
    'schedule', 'scheduledFor', 'sendAt', 'deliveryTime',
  ]) || null);
  if (!thread.ok || !scheduling.ok) return null;
  const preview = {
    kind: 'external_message',
    channel,
    ...(accountLabel ? { accountLabel } : {}),
    recipients,
    ...(subject ? { subject } : {}),
    body,
    attachments,
    ...(thread.value ? { thread: thread.value } : {}),
    ...(scheduling.value ? { scheduling: scheduling.value } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(preview), 'utf8') > MAX_PREVIEW_BYTES
  ) return null;
  return preview;
}

function effectClassFor(actionName, explicitEffect) {
  const explicit = boundedText(explicitEffect, 80).toLowerCase();
  if (['payment', 'checkout', 'invoice', 'refund', 'subscription'].includes(explicit)) {
    return 'purchase';
  }
  for (const [effectClass, pattern] of EFFECT_RULES) {
    if (!REVERSIBLE_EFFECTS.has(effectClass) && pattern.test(actionName)) return effectClass;
  }
  if (explicit && explicit !== 'read' && explicit !== 'observe' && explicit !== 'draft') {
    return explicit;
  }
  for (const [effectClass, pattern] of EFFECT_RULES) {
    if (pattern.test(actionName)) return effectClass;
  }
  return null;
}

function approvalPolicyFor(input = {}) {
  const actionName = [
    boundedText(input.actionType, 120),
    boundedText(input.server, 120),
    boundedText(input.tool, 160),
    boundedText(input.operation, 160),
    boundedText(input.parameters?.action, 160),
    boundedText(input.parameters?.operation, 160),
    boundedText(input.parameters?.method, 40),
  ].filter(Boolean).join('.').replace(/([a-z0-9])([A-Z])/g, '$1.$2').toLowerCase();
  const effectClass = effectClassFor(actionName, input.effectClass);
  if (!effectClass && READ_ONLY_ACTION.test(actionName)) {
    return { required: false, classification: 'read_only' };
  }
  if (!effectClass) {
    return { required: false, classification: 'unavailable' };
  }
  if (REVERSIBLE_EFFECTS.has(effectClass)
      && !/(?:^|[._-])(?:exec|execute)(?:$|[._-])/.test(actionName)) {
    return { required: false, classification: 'reversible', effectClass };
  }
  return {
    required: true,
    classification: 'approval_required',
    effectClass,
    riskClass: boundedText(input.riskClass, 40).toLowerCase()
      || (effectClass === 'purchase' || effectClass === 'credential_security' ? 'high' : 'medium'),
  };
}

function approvalRequestMetadata(request, context = {}) {
  const parameters = firstValue(request, ['parameters', 'params', 'arguments', 'input']) || {};
  const server = boundedText(firstValue(request, [
    'server', 'serverName', 'plugin', 'pluginId', 'provider',
  ]), 120) || context.sourceKind;
  const tool = boundedText(firstValue(request, [
    'tool', 'toolName', 'name', 'operation', 'action',
  ]), 160) || context.actionType;
  let policy = approvalPolicyFor({
    actionType: context.actionType,
    server,
    tool,
    operation: request.operation,
    parameters,
    effectClass: request.effectClass || request.effect,
    riskClass: request.riskClass || request.risk,
  });
  const message = policy.effectClass === 'external_message'
    ? messagePreview(parameters, `${server}.${tool}`)
    : null;
  if (policy.effectClass === 'external_message' && !message) {
    policy = {
      required: false,
      classification: 'unavailable',
      reason: 'A complete safe message preview could not be produced',
    };
  }
  const preview = message || boundedPreview(parameters);
  const scope = boundedText(firstValue(request, ['scope', 'target', 'resource']), 500)
    || boundedText(context.safeSummary, 500);
  return {
    policy,
    fingerprint: actionFingerprint({
      sourceKind: context.sourceKind,
      sourceId: context.sourceId,
      actionType: context.actionType,
      server,
      tool,
      parameters,
    }),
    metadata: {
      schemaVersion: APPROVAL_SCHEMA_VERSION,
      owner: {
        agent: boundedText(context.agentId, 80),
        runtime: boundedText(context.runtimeId, 40),
        server,
        tool,
      },
      summary: boundedText(context.safeSummary, 500),
      preview,
      effectClass: policy.effectClass || policy.classification,
      riskClass: policy.riskClass || 'low',
      scope,
      actions: message
        ? ['edit', 'approve_send', 'cancel']
        : ['approve', 'deny'],
    },
  };
}

function publicApprovalEnvelope(approval) {
  if (!approval || approval.status !== 'pending') return null;
  const metadata = plainObject(approval.metadata) ? approval.metadata : {};
  return {
    type: 'approval_required',
    schemaVersion: APPROVAL_SCHEMA_VERSION,
    approvalId: approval.id,
    actionId: approval.id,
    revision: Number(approval.revision) || 1,
    fingerprint: approval.action_fingerprint,
    owner: metadata.owner || null,
    summary: metadata.summary || approval.safe_summary,
    preview: metadata.preview || {},
    effectClass: metadata.effectClass || 'external_effect',
    riskClass: metadata.riskClass || 'medium',
    scope: metadata.scope || approval.safe_summary,
    expiresAt: approval.expires_at || null,
    actions: Array.isArray(metadata.actions) ? metadata.actions : ['approve', 'deny'],
  };
}

module.exports = {
  APPROVAL_SCHEMA_VERSION,
  actionFingerprint,
  approvalPolicyFor,
  approvalRequestMetadata,
  boundedPreview,
  canonicalJson,
  publicApprovalEnvelope,
};
