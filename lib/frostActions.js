'use strict';

const crypto = require('crypto');
const { isDeepStrictEqual } = require('node:util');
const { boardActionPermission } = require('./agentExecutionContracts');
const { hubPreparationInput } = require('./frostHubTeam');
const { draftInput, scoutDraftBoard, scoutDraftTransportReady, privatePreviewBoard } = require('./envoyDraftContract');
const { CANONICAL_ACTIONS, catalogActionItems, catalogBoardOwnerMatches } = require('./frostBoardActionCatalog');
const { MERGED_OWNERS } = require('../integrations/openclaw/frost-core/personas.cjs');

const ACTION_TYPES = new Set(['done', 'dismiss', 'snooze', 'reopen', 'send', 'do_now']);
const FEEDBACK_TYPES = new Set(['done', 'dismiss', 'snooze', 'reopen']);
const FINAL_STATUSES = new Set(['completed', 'failed', 'blocked', 'needs_approval']);
const DEFAULT_IMMEDIATE_CAPABILITIES = new Set([
  'board.update_state',
  'draft.create',
  'health.read',
  'investigation.run',
  'market.read',
  'media.read',
  'memory.read',
  'message.send',
  'task.update',
]);

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function boundedJson(value, maxLength) {
  if (!plainObject(value)) return {};
  const json = JSON.stringify(value);
  return json.length <= maxLength ? JSON.parse(json) : null;
}

function actionItemId(value) {
  const id = String(value || '').trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/.test(id) ? id : '';
}

function capabilityName(value) {
  const capability = String(value || '').trim().toLowerCase();
  return /^[a-z][a-z0-9_.-]{1,79}$/.test(capability) ? capability : '';
}

function safeUrl(value) {
  const input = String(value || '').trim();
  if (!input || input.length > 1000 || /[\u0000-\u001f\u007f]/.test(input)) return '';
  if (/^\/(?!\/)[^\s]*$/.test(input)) return input;
  try {
    const url = new URL(input);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : '';
  } catch {
    return '';
  }
}

function normaliseActionItems(value) {
  if (value == null) return { items: [] };
  if (!Array.isArray(value)) return { error: 'metadata.action_items must be an array' };
  if (value.length > 100) return { error: 'metadata.action_items exceeds 100 items' };

  const seen = new Set();
  const items = [];
  for (const raw of value) {
    if (!plainObject(raw)) return { error: 'Each action item must be an object' };
    const id = actionItemId(raw.id);
    if (!id) return { error: 'Each action item requires a stable id' };
    if (seen.has(id)) return { error: `Duplicate action item id: ${id}` };
    seen.add(id);

    const label = String(raw.label || raw.title || '').trim().slice(0, 300);
    if (!label) return { error: `Action item ${id} requires a label` };
    const capability = capabilityName(raw.capability);
    if (!capability) return { error: `Action item ${id} requires a capability` };
    const payload = boundedJson(raw.payload, 8192);
    if (payload === null) return { error: `Action item ${id} payload exceeds 8192 characters` };
    const target = boundedJson(raw.target, 2048);
    if (target === null) return { error: `Action item ${id} target exceeds 2048 characters` };
    const url = safeUrl(raw.url);
    if (raw.url && !url) return { error: `Action item ${id} has an invalid URL` };
    const dueDateInput = String(raw.due_date || raw.dueDate || '').trim();
    const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(dueDateInput)
      && !Number.isNaN(new Date(`${dueDateInput}T00:00:00.000Z`).getTime())
      ? dueDateInput : '';
    if (dueDateInput && !dueDate) return { error: `Action item ${id} has an invalid due date` };
    const priority = String(raw.priority || 'medium').trim().toLowerCase();
    if (!['critical', 'high', 'medium', 'low'].includes(priority)) {
      return { error: `Action item ${id} has an invalid priority` };
    }
    const employeeId = raw.employee_id == null ? '' : actionItemId(raw.employee_id);
    if (raw.employee_id != null && !employeeId) {
      return { error: `Action item ${id} has an invalid employee id` };
    }

    items.push({
      id,
      label,
      action_label: String(raw.action_label || raw.actionLabel || '').trim().slice(0, 80),
      detail: String(raw.detail || '').trim().slice(0, 2000),
      suggested_action: String(raw.suggested_action || raw.suggestedAction || '').trim().slice(0, 1000),
      capability,
      target,
      payload,
      immediate: raw.immediate === true,
      owner: String(raw.owner || '').trim().slice(0, 120),
      ...(employeeId ? { employee_id: employeeId } : {}),
      due_date: dueDate,
      priority,
      url,
    });
  }
  return { items };
}

function runtimeForBoard(board) {
  const metadataRuntime = String(
    board && board.metadata && board.metadata.action_runtime || ''
  ).trim().toLowerCase();
  if (metadataRuntime === 'scout' || metadataRuntime === 'openclaw') return metadataRuntime;
  return 'scout';
}

function catalogActionAgent(board, item) {
  const successor = MERGED_OWNERS[board?.agent_key];
  if (!successor || board.visibility !== 'private'
      || !catalogBoardOwnerMatches(board)) return board?.agent_key || '';
  const known = catalogActionItems(board).some(candidate =>
    isDeepStrictEqual(candidate, item) || isDeepStrictEqual(normaliseActionItems([candidate]).items[0], item));
  return known ? successor : board.agent_key;
}

function immediateCapabilities(env = process.env) {
  const configured = String(env.FROST_IMMEDIATE_CAPABILITIES || '')
    .split(',')
    .map(capabilityName)
    .filter(Boolean);
  return configured.length ? new Set(configured) : DEFAULT_IMMEDIATE_CAPABILITIES;
}

function actionFingerprint(board, item) {
  const frozen = {
    board_slug: String(board.slug || ''),
    board_checksum: String(board.checksum || ''),
    item,
  };
  return crypto.createHash('sha256').update(JSON.stringify(frozen)).digest('hex');
}

function messagePreview(item) {
  if (!item || item.capability !== 'message.send') return null;
  const target = item.target || {};
  const payload = item.payload || {};
  const allowedTargetKeys = new Set([
    'type', 'operation', 'recipient', 'recipients', 'address', 'id', 'target',
    'label', 'name', 'account_label', 'accountLabel',
  ]);
  const allowedPayloadKeys = new Set([
    'text', 'content', 'message', 'attachments', 'reply_context', 'replyContext',
  ]);
  if (Object.keys(target).some((key) => !allowedTargetKeys.has(key))
      || Object.keys(payload).some((key) => !allowedPayloadKeys.has(key))) return null;
  const scalarDestinations = [target.recipient, target.address, target.id, target.target]
    .filter((value) => typeof value === 'string' && value.trim());
  const arrayDestinations = Array.isArray(target.recipients)
    ? target.recipients.filter((value) => typeof value === 'string' && value.trim())
    : [];
  const destinations = [...scalarDestinations, ...arrayDestinations].map((value) => value.trim());
  const contents = [payload.text, payload.content, payload.message]
    .filter((value) => typeof value === 'string' && value.length);
  const attachments = Array.isArray(payload.attachments) ? payload.attachments : [];
  if (!destinations.length || destinations.length > 20 || contents.length !== 1
      || attachments.length > 10
      || attachments.some((value) => typeof value !== 'string' || !value.trim() || value.length > 1000)) {
    return null;
  }
  const content = contents[0];
  const channel = String(target.type || '').trim().toLowerCase();
  if (!['signal', 'whatsapp'].includes(channel)
      || destinations.some((value) => value.length > 500)
      || Buffer.byteLength(content, 'utf8') > 20000) return null;
  const replyContext = String(payload.reply_context || payload.replyContext || '').trim();
  if (replyContext.length > 2000) return null;
  return {
    channel,
    account_label: String(
      target.account_label || target.accountLabel || target.label || target.name || channel,
    ).trim().slice(0, 120),
    recipients: destinations,
    content,
    attachments: attachments.map((value) => value.trim()),
    reply_context: replyContext,
  };
}

function messageApprovalBinding(item, revision = 1) {
  const preview = messagePreview(item);
  const normalizedRevision = Number.isInteger(revision) && revision > 0 ? revision : null;
  if (!preview || !normalizedRevision) return null;
  const canonical = JSON.stringify({ revision: normalizedRevision, ...preview });
  return {
    revision: normalizedRevision,
    target: preview.recipients.join(', '),
    content_sha256: crypto.createHash('sha256').update(preview.content, 'utf8').digest('hex'),
    content_bytes: Buffer.byteLength(preview.content, 'utf8'),
    preview_sha256: crypto.createHash('sha256').update(canonical, 'utf8').digest('hex'),
    channel: preview.channel,
    account_label: preview.account_label,
    recipients: preview.recipients,
    attachments: preview.attachments,
    reply_context: preview.reply_context,
  };
}

function applyMessageRevision(item, value) {
  if (!item || item.capability !== 'message.send') return { item, revision: 1 };
  if (value == null) return { item, revision: 1 };
  if (!plainObject(value)
      || Object.keys(value).some((key) => !['revision', 'content'].includes(key))
      || !Number.isInteger(value.revision) || value.revision < 1
      || typeof value.content !== 'string' || !value.content.length
      || Buffer.byteLength(value.content, 'utf8') > 20000) {
    return { error: 'Message revision must contain only a positive revision and bounded exact content' };
  }
  const revised = structuredClone(item);
  const keys = ['text', 'content', 'message'].filter((key) =>
    typeof revised.payload[key] === 'string' && revised.payload[key].length);
  if (keys.length !== 1) return { error: 'Message draft has no single editable body' };
  revised.payload[keys[0]] = value.content;
  return { item: revised, revision: value.revision };
}

const OPERATION_SCHEMAS = Object.freeze({
  'infrastructure.inspect': Object.freeze({ capability: 'investigation.run', payload: ['scope'] }),
  'media.search': Object.freeze({ capability: 'media.read', payload: ['scope'] }),
  'channels.inspect': Object.freeze({ capability: 'investigation.run', payload: ['scope'] }),
  'memory.search': Object.freeze({ capability: 'memory.read', payload: ['scope'] }),
  'market.quote': Object.freeze({ capability: 'market.read', payload: ['symbol'] }),
  'wellbeing.inspect': Object.freeze({ capability: 'health.read', payload: ['scope'] }),
  'relationship.research': Object.freeze({ capability: 'investigation.run', payload: ['scope'] }),
});

function strictAgentOperation(item) {
  const target = item && item.target || {};
  const payload = item && item.payload || {};
  if (target.type !== 'agent-operation'
      || Object.keys(target).some(key => !['type', 'operation'].includes(key))) return null;
  const operation = String(target.operation || '');
  const schema = OPERATION_SCHEMAS[operation];
  if (!schema || schema.capability !== item.capability) return null;
  if (Object.keys(payload).some(key => !schema.payload.includes(key))) return null;
  if (operation === 'market.quote') {
    return /^[A-Z][A-Z0-9.-]{0,9}$/.test(String(payload.symbol || '')) ? operation : null;
  }
  return typeof payload.scope === 'string' && /^[a-z0-9][a-z0-9._:-]{0,119}$/.test(payload.scope)
    ? operation : null;
}

function hasStrictActionSchema(item) {
  if (!item) return false;
  if (item.target && item.target.type === 'hub-preparation') return Boolean(hubPreparationInput(item));
  if (item.capability === 'message.send') return Boolean(messageApprovalBinding(item));
  if (item.capability !== 'linkedin.scheduler.draft') return Boolean(strictAgentOperation(item));
  const target = item.target || {};
  const payload = item.payload || {};
  if (Object.keys(target).some((key) => !['type', 'mode', 'operation'].includes(key))
      || Object.keys(payload).some((key) =>
        !['source_path', 'section_key', 'brief', 'request_id', 'required_markers'].includes(key))) {
    return false;
  }
  const brief = payload.brief == null ? '' : String(payload.brief);
  const requestId = payload.request_id == null ? '' : String(payload.request_id);
  const markers = payload.required_markers == null ? [] : payload.required_markers;
  return target.type === 'snfx-linkedin-scheduler'
    && target.mode === 'draft'
    && (!target.operation || target.operation === 'linkedin.draft')
    && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}\.md$/.test(String(payload.source_path || ''))
    && !String(payload.source_path || '').includes('..')
    && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/.test(String(payload.section_key || ''))
    && (!brief || brief.length <= 3000)
    && (!brief || /^[a-f0-9]{64}$/.test(requestId))
    && Array.isArray(markers)
    && markers.length <= 10
    && markers.every(marker => /^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,119}$/.test(String(marker)));
}

function prepareActionRequest({
  board, item, actionType, owner, idempotencyKey, snoozeUntil, userComment, messageRevision, env,
}) {
  if (!ACTION_TYPES.has(actionType)) return { error: 'Unsupported action type' };
  let key = String(idempotencyKey || '').trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{15,119}$/.test(key)) {
    return { error: 'A valid idempotency key is required' };
  }
  if (!owner) return { error: 'An authenticated owner is required' };
  const canonical = CANONICAL_ACTIONS[board.slug];
  if (canonical && !FEEDBACK_TYPES.has(actionType)
      && (board.visibility !== 'private' || !catalogBoardOwnerMatches(board)
        || runtimeForBoard(board) !== 'openclaw')) {
    return { error: 'Canonical operational actions require the matching private OpenClaw board identity' };
  }
  if (item.capability === 'linkedin.scheduler.draft' && actionType === 'send'
      && board.slug !== 'envoy-linkedin-prompt-drafts') {
    key = 'envoy-board-draft:' + crypto.createHash('sha256').update(JSON.stringify([
      String(owner), actionFingerprint(board, item), String(userComment || '').trim().slice(0, 2000),
    ])).digest('hex');
  }
  const scoutDraft = item.capability === 'linkedin.scheduler.draft' && scoutDraftBoard(board);
  if (scoutDraft && !FEEDBACK_TYPES.has(actionType)
      && (!scoutDraftTransportReady(env || process.env) || actionType !== 'send' || !draftInput(item)
        || item.payload.source_path !== board.source_path)) {
    return { error: 'Scout ENVOY draft consumer is unavailable or the approved brief does not match this work board' };
  }
  if (item.capability === 'linkedin.scheduler.draft' && !scoutDraft && !FEEDBACK_TYPES.has(actionType)
      && (board.agent_key !== 'envoy' || runtimeForBoard(board) !== 'openclaw'
        || board.visibility !== 'private'
        || !(privatePreviewBoard(board)
          || board.slug === 'envoy-linkedin-prompt-drafts'
            && board.source_path === 'system:sentinel-linkedin-route'
            && board.metadata?.producer === 'snfx'
            && board.metadata?.prompt_route === 'sentinel-linkedin-draft')
        || board.metadata?.trust_domain !== 'private' || !draftInput(item)
        || actionType !== 'send')) {
    return { error: 'New LinkedIn drafts require the private ENVOY OpenClaw prepare lifecycle' };
  }
  if (board.agent_key === 'hub' && runtimeForBoard(board) === 'scout'
      && String((env || process.env).FROST_SCOUT_HUB_ACTIONS_ENABLED || '') !== 'true') {
    return { error: 'Scout HUB action consumer is unavailable; no request was queued' };
  }

  const notBefore = new Date();
  let snoozeAt = null;
  if (actionType === 'snooze') {
    const parsed = new Date(snoozeUntil);
    const max = Date.now() + 366 * 24 * 60 * 60 * 1000;
    if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now() || parsed.getTime() > max) {
      return { error: 'Snooze must be between now and one year from now' };
    }
    snoozeAt = parsed;
  }

  const revised = applyMessageRevision(item, messageRevision);
  if (revised.error) return { error: revised.error };
  item = revised.item;

  if (actionType === 'do_now') {
    if (!item.immediate) return { error: 'This item is not authorized for immediate execution' };
    if (!immediateCapabilities(env).has(item.capability)) {
      return { error: 'This capability is not allowed for immediate execution' };
    }
  }

  const actionAgent = item.capability === 'linkedin.scheduler.draft' && actionType === 'send' && !scoutDraft
    ? 'atlas' : catalogActionAgent(board, item);
  let authorizationMode = actionType === 'do_now' ? 'execute'
    : actionType === 'send' ? 'prepare'
      : 'feedback';
  if (!FEEDBACK_TYPES.has(actionType)) {
    const permission = boardActionPermission(
      scoutDraft ? 'envoy' : actionAgent,
      runtimeForBoard(board),
      item.capability,
      authorizationMode,
      item.target && item.target.operation,
    );
    if (!permission.ok) return { error: permission.error };
    if (actionType === 'do_now') authorizationMode = permission.policy.approval;
    if (item.capability === 'message.send' && !messageApprovalBinding(item, revised.revision)) {
      return { error: 'message.send requires an exact target and message content' };
    }
    if (!hasStrictActionSchema(item) && !(item.capability === 'linkedin.scheduler.draft' && draftInput(item))) {
      return { error: `Capability ${item.capability} has no strict board-action schema` };
    }
    if (item.target && item.target.type === 'hub-preparation'
        && (board.agent_key !== 'hub' || runtimeForBoard(board) !== 'scout')) {
      return { error: 'HUB preparation is restricted to the authorized HUB Scout consumer' };
    }
    if (item.target && item.target.type === 'hub-preparation'
        && String((env || process.env).FROST_SCOUT_HUB_ACTIONS_ENABLED || '') !== 'true') {
      return { error: 'Scout HUB preparation consumer is unavailable; no request was queued' };
    }
    if (item.target && item.target.type === 'hub-preparation'
        && (!String(userComment || '').trim() || String(userComment).length > 2000)) {
      return { error: 'HUB preparation requires an editable prompt of 1-2000 characters' };
    }
  }
  const messageApproval = item.capability === 'message.send'
    ? messageApprovalBinding(item, revised.revision)
    : null;
  if (item.capability === 'message.send' && !messageApproval) {
    return { error: 'message.send requires an exact target and message content' };
  }
  return {
    action: {
      boardSlug: board.slug,
      boardChecksum: board.checksum || '',
      itemId: item.id,
      itemLabel: item.label,
      runtime: runtimeForBoard(board),
      agentKey: actionAgent,
      actionType,
      capability: item.capability,
      actionPayload: {
        fingerprint: actionFingerprint(board, item),
        preview: item.suggested_action || item.label,
        target: item.target,
        payload: item.payload,
        ...(item.capability === 'message.send' ? { message_revision: revised.revision } : {}),
        ...(messageApproval ? { message_approval: messageApproval } : {}),
        feedback: snoozeAt ? { snooze_until: snoozeAt.toISOString() }
          : ['done', 'dismiss'].includes(actionType) ? {
            disposition: actionType === 'done' ? 'completed' : 'dismissed',
            work_performed: actionType === 'done',
            reason: String(userComment || '').trim().slice(0, 2000)
              || (actionType === 'done' ? 'Owner marked completed' : 'Owner dismissed as no longer relevant'),
            owner: item.owner || '',
            employee_id: item.employee_id || item.payload && item.payload.employee_id || '',
          } : {},
        user_comment: String(userComment || '').trim().slice(0, 2000),
      },
      authorizationMode,
      requestedBy: owner,
      idempotencyKey: key,
      notBefore,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    },
  };
}

function actionDisposition(action, now = Date.now()) {
  if (!action) return { state: 'open', label: 'Open' };
  if (['queued', 'running'].includes(action.status)
      && FEEDBACK_TYPES.has(action.action_type)) {
    return { state: 'pending', label: `${action.action_type} pending` };
  }
  if (action.status === 'completed') {
    if (action.action_type === 'dismiss') return { state: 'dismissed', label: 'Dismissed' };
    if (action.agent_key === 'hub' && action.action_type === 'send') {
      return { state: 'open', label: 'Preparation ready; owner completion still required' };
    }
    if (action.action_type === 'done' || ['send', 'do_now'].includes(action.action_type)) {
      return { state: 'done', label: 'Completed' };
    }
    if (action.action_type === 'reopen') return { state: 'open', label: 'Reopened' };
    if (action.action_type === 'snooze') {
      const until = new Date(
        action.action_payload && action.action_payload.feedback
          && action.action_payload.feedback.snooze_until
        || action.feedback && action.feedback.snooze_until
        || action.not_before
        || action.requested_at
      );
      if (!Number.isNaN(until.getTime()) && until.getTime() > now) {
        return { state: 'snoozed', label: 'Snoozed', until: until.toISOString() };
      }
      return { state: 'open', label: 'Snooze ended' };
    }
  }
  if (action.status === 'needs_approval') return { state: 'open', label: 'Approval needed' };
  if (action.status === 'blocked') return { state: 'open', label: 'Blocked' };
  if (action.status === 'failed') return { state: 'open', label: 'Failed' };
  return { state: 'open', label: String(action.status || 'open').replace(/_/g, ' ') };
}

function latestItemStates(actions, now = Date.now()) {
  const states = new Map();
  for (const action of Array.isArray(actions) ? actions : []) {
    const key = `${action.board_slug}:${action.item_id}`;
    if (!states.has(key)) states.set(key, actionDisposition(action, now));
  }
  return states;
}

function publicAction(row) {
  if (!row) return null;
  const feedback = row.action_payload && row.action_payload.feedback || {};
  return {
    id: row.id,
    board_slug: row.board_slug,
    item_id: row.item_id,
    item_label: row.item_label,
    runtime: row.runtime,
    agent_key: row.agent_key,
    action_type: row.action_type,
    capability: row.capability,
    authorization_mode: row.authorization_mode,
    status: row.status,
    requested_at: row.requested_at,
    not_before: row.not_before,
    expires_at: row.expires_at,
    completed_at: row.completed_at,
    receipt: row.receipt || {},
    error: row.error || '',
    feedback,
    item_state: actionDisposition({ ...row, feedback }),
  };
}

module.exports = {
  ACTION_TYPES,
  FINAL_STATUSES,
  actionDisposition,
  actionFingerprint,
  immediateCapabilities,
  hasStrictActionSchema,
  applyMessageRevision,
  messageApprovalBinding,
  messagePreview,
  latestItemStates,
  normaliseActionItems,
  prepareActionRequest,
  publicAction,
  runtimeForBoard,
  strictAgentOperation,
};
