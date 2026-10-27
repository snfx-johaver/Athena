'use strict';

const crypto = require('crypto');
const frostActions = require('./frostActions');
const { draftTransportReady, DRAFT_TRANSPORT_UNAVAILABLE } = require('./envoyDraftContract');

const BOARD_SLUG = 'envoy-linkedin-prompt-drafts';
const FINAL_STATUSES = new Set(['completed', 'failed', 'blocked', 'needs_approval', 'cancelled']);
const MAX_BRIEF_LENGTH = 3000;

function boundedPrompt(value) {
  return String(value || '').replace(/\u0000/g, '').trim().slice(0, MAX_BRIEF_LENGTH);
}

function removeExplicitProhibitions(value) {
  return value
    .replace(
      /\b(?:do not|don't|never|no|without)\s+(?:post|share|send|submit|upload|release)(?:\s+(?:or|and|\/)\s+(?:post|share|send|submit|upload|release))*(?:\s+(?:it|this|that|the\s+(?:draft|preview|post)|my\s+(?:draft|preview|post)|an?\s+(?:draft|preview|post)))?(?:\s+to\s+linked[\s-]?in)?\b/gi,
      '',
    )
    .replace(/\b(?:do not|don't|never|no|without)\s+put\s+(?:it|this|that|the\s+(?:draft|preview|post))\s+(?:on|onto)\s+linked[\s-]?in\b/gi, '')
    .replace(/\b(?:do not|don't|never|no|without)\s+make\s+(?:it|this|that|the\s+(?:draft|preview|post))\s+(?:public|live)\b/gi, '')
    .replace(/\b(?:do not|don't|never|no|without)\s+(?:publish|publishing|schedule|scheduling)\s+(?:or|and|\/)\s+(?:publish|publishing|schedule|scheduling)\b/gi, '')
    .replace(/\b(?:do not|don't|never|no|without)\s+(?:publish|publishing|schedule|scheduling)\b/gi, '')
    .replace(/\b(?:publish|schedule|scheduling)\s+(?:is|are|remains?)\s+(?:prohibited|forbidden|not allowed)\b/gi, '');
}

function requiredMarkers(value) {
  const source = String(value || '');
  const markers = new Set();
  const labelled = /\b(?:test[\s_-]*marker|marker)\s*(?:is|[:=])\s*["'`]?([a-z0-9][a-z0-9._:-]{2,119})/gi;
  let match;
  while ((match = labelled.exec(source))) markers.add(match[1]);
  const tokens = source.match(/\b[a-z0-9][a-z0-9._:-]{2,119}marker[a-z0-9._:-]*\b/gi) || [];
  for (const token of tokens) markers.add(token);
  return [...markers].slice(0, 10);
}

function requestsDraftCreation(value) {
  value = value.replace(/\benvoy\b/gi, 'sentinel');
  return /\bsentinel\b(?:\s*[,;:-]\s*|\s+)(?:please\s+)?(?:create|prepare|write|generate|develop|make)\s+(?:(?:a|an|the|this|that|my|one|local|private|unscheduled|saved|scheduler|reversible|bounded|final|new|linked[\s-]?in|social|post)\s+){0,8}(?:draft|preview)\b/i.test(value)
    || /\bsentinel\b(?:\s*[,;:-]\s*|\s+)(?:please\s+)?(?:draft|preview)\b/i.test(value)
    || /\b(?:ask|tell|have)\s+sentinel\s+to\s+(?:draft|preview)\b/i.test(value)
    || /\b(?:ask|tell|have)\s+sentinel\s+to\s+(?:create|prepare|write|generate|develop|make)\s+(?:(?:a|an|the|this|that|my|one|local|private|unscheduled|saved|scheduler|reversible|bounded|final|new|linked[\s-]?in|social|post)\s+){0,8}(?:draft|preview)\b/i.test(value);
}

function requestsExternalSubmission(value) {
  const clause = '(?:^|[,;.!?]\\s*|\\b(?:then|and|also|please)\\s+)';
  const imperative = '(?:(?:go|immediately|now)\\s+|i\\s+want\\s+you\\s+to\\s+'
    + '|(?:can|could|would)\\s+you\\s+|you\\s+should\\s+|please\\s+){0,3}';
  return new RegExp(
    `${clause}${imperative}(?:publish|schedule|post|share|send|submit|upload|release)\\b`
      + '(?:\\s+(?:it|this|that|the|my|a|an|tomorrow|later|now|live|public(?:ly)?))?',
    'i',
  ).test(value)
    || new RegExp(
      `${clause}${imperative}put\\s+(?:it|this|that|the\\s+(?:draft|preview|post))\\s+`
        + '(?:on|onto)\\s+linked[\\s-]?in\\b',
      'i',
    ).test(value)
    || new RegExp(
      `${clause}${imperative}make\\s+(?:it|this|that|the\\s+(?:draft|preview|post))\\s+`
        + '(?:public|live)\\b',
      'i',
    ).test(value);
}

function responseMetadata(result) {
  if (!result || !result.externalAction) return null;
  return {
    external_action: result.externalAction,
  };
}

function classifySentinelLinkedinRequest(value) {
  const requestText = String(value || '').replace(/\u0000/g, '').trim();
  if (!requestText || !/\b(?:sentinel|envoy)\b/i.test(requestText)
      || !/\blinked[\s-]?in\b/i.test(requestText)) return null;
  const sentinelPrefix = requestText.slice(0, requestText.search(/\b(?:sentinel|envoy)\b/i));
  if (/\b(?:explain|describe|advise|review|assess|evaluate|discuss|guide|example|quote|whether|how)\b/i.test(
    sentinelPrefix,
  )) return null;
  if (/^(?:how|can|could|would|should|is|does|what|where|when|why)\b/i.test(requestText)
      || /\bhow\s+(?:do|can|could|would|should)\s+i\s+(?:ask|tell|have)\s+(?:sentinel|envoy)\b/i.test(requestText)) {
    return null;
  }
  if (!/\b(?:draft|preview)\b/i.test(requestText)) return null;
  if (!requestsDraftCreation(requestText)) return null;
  const remaining = removeExplicitProhibitions(requestText);
  const brief = boundedPrompt(requestText);
  return {
    kind: 'draft',
    brief,
    markers: requiredMarkers(brief),
    externalRequested: requestsExternalSubmission(remaining),
  };
}

function requestIdentity(owner, brief) {
  return crypto.createHash('sha256')
    .update(`${String(owner || '').trim().toLowerCase()}\n${brief}`, 'utf8')
    .digest('hex');
}

function directRequestItem({ owner, brief, markers }) {
  const identity = requestIdentity(owner, brief);
  const itemId = `sentinel-linkedin:${identity.slice(0, 32)}`;
  return {
    id: itemId,
    label: 'Develop the requested local LinkedIn preview',
    action_label: 'Develop preview',
    detail: 'SENTINEL-routed request; ENVOY prepares one unscheduled local draft.',
    suggested_action: 'Develop this exact brief into a bounded final preview and local scheduler draft.',
    capability: 'linkedin.scheduler.draft',
    target: {
      type: 'snfx-linkedin-scheduler',
      mode: 'draft',
      operation: 'linkedin.draft',
    },
    payload: {
      source_path: 'sentinel-linkedin-prompts.md',
      section_key: itemId,
      brief,
      request_id: identity,
      required_markers: markers,
    },
    immediate: false,
  };
}

function buildAction({ board, owner, brief, markers }) {
  const identity = requestIdentity(owner, brief);
  const item = directRequestItem({ owner, brief, markers });
  return frostActions.prepareActionRequest({
    board,
    item,
    actionType: 'send',
    owner,
    idempotencyKey: `envoy-openclaw-linkedin:${identity}`,
    userComment: 'Direct SENTINEL prompt routed to the ENVOY-owned reversible draft lifecycle.',
  });
}

function waitMs(env = process.env) {
  const configured = Number.parseInt(env.SENTINEL_LINKEDIN_DRAFT_WAIT_MS, 10);
  if (!Number.isFinite(configured)) return 60000;
  return Math.min(Math.max(configured, 0), 120000);
}

async function waitForFinalAction(store, id, owner, timeoutMs, pollMs = 250) {
  const deadline = Date.now() + timeoutMs;
  let action = await store.getForOwner(id, owner);
  while (action && !FINAL_STATUSES.has(action.status) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, Math.min(pollMs, Math.max(1, deadline - Date.now()))));
    action = await store.getForOwner(id, owner);
  }
  return action;
}

function externalActionUnavailable() {
  return {
    status: 'unavailable',
    reason: 'no_authorized_linkedin_publish_or_schedule_action',
  };
}

function externalBoundaryText(externalRequested) {
  return externalRequested
    ? '\n\nExternal action: unavailable; reason: no_authorized_linkedin_publish_or_schedule_action. '
      + 'No approval was requested and no external submission was attempted.'
    : '';
}

function withExternalBoundary(result, externalRequested) {
  return externalRequested
    ? { ...result, externalAction: externalActionUnavailable() }
    : result;
}

function failedRouteResponse(value) {
  const request = classifySentinelLinkedinRequest(value);
  return withExternalBoundary({
    handled: true,
    ok: false,
    status: 503,
    text: 'The authorized ENVOY LinkedIn draft route failed before a receipt was created. '
      + 'Nothing was published or scheduled.'
      + externalBoundaryText(request && request.externalRequested),
  }, request && request.externalRequested);
}

function completedResponse(action, { externalRequested = false } = {}) {
  const preview = String(action && action.receipt && action.receipt.final_preview || '').trim();
  if (!preview || preview.length > 3000) {
    return withExternalBoundary({
      ok: false,
      status: 502,
      text: 'The ENVOY draft lifecycle completed without the required bounded final preview. '
        + 'Nothing was published or scheduled.'
        + externalBoundaryText(externalRequested),
    }, externalRequested);
  }
  const markers = action && action.action_payload && action.action_payload.payload
    && action.action_payload.payload.required_markers;
  if (Array.isArray(markers) && markers.some(marker => !preview.includes(String(marker)))) {
    return withExternalBoundary({
      ok: false,
      status: 502,
      text: 'The ENVOY draft receipt omitted a required request marker. '
        + 'Nothing was published or scheduled.'
        + externalBoundaryText(externalRequested),
    }, externalRequested);
  }
  if (!action.receipt.scheduler_post_id || action.receipt.scheduler_draft?.status !== 'draft'
      || action.receipt.scheduler_draft?.scheduled_at !== null
      || action.receipt.scheduler_draft?.readback_verified !== true) {
    return withExternalBoundary({
      ok: false, status: 502,
      text: 'The ENVOY receipt did not verify a saved private unscheduled scheduler draft. '
        + 'Nothing was published or scheduled.' + externalBoundaryText(externalRequested),
    }, externalRequested);
  }
  return withExternalBoundary({
    ok: true,
    status: 200,
    text: 'SENTINEL routed the request to the ENVOY-owned LinkedIn draft lifecycle. '
      + 'One local unscheduled draft was created; nothing was published or scheduled.\n\n'
      + `Final preview:\n${preview}\n\n`
      + `Receipt: action ${action.id}; status completed; producer ${action.receipt.producer}; `
      + `saved scheduler draft ${action.receipt.scheduler_post_id}.`
      + externalBoundaryText(externalRequested),
  }, externalRequested);
}

async function routeSentinelLinkedinDraft({
  text,
  owner,
  getBoard,
  store,
  env = process.env,
}) {
  const request = classifySentinelLinkedinRequest(text);
  if (!request) return null;
  if (!draftTransportReady(env)) return withExternalBoundary({
    handled: true, ok: false, status: 503,
    text: DRAFT_TRANSPORT_UNAVAILABLE + ' No request was queued; nothing was published or scheduled.'
      + externalBoundaryText(request.externalRequested),
  }, request.externalRequested);
  const board = await getBoard(BOARD_SLUG);
  if (!board || board.visibility !== 'private' || board.agent_key !== 'envoy'
      || board.metadata?.action_runtime !== 'openclaw' || board.metadata?.trust_domain !== 'private') {
    return withExternalBoundary({
      handled: true,
      ok: false,
      status: 503,
      text: 'The authorized ENVOY LinkedIn draft route is unavailable. '
        + 'Nothing was published or scheduled.'
        + externalBoundaryText(request.externalRequested),
    }, request.externalRequested);
  }
  const prepared = buildAction({
    board,
    owner,
    brief: request.brief,
    markers: request.markers,
  });
  if (prepared.error) {
    return withExternalBoundary({
      handled: true,
      ok: false,
      status: 400,
      text: prepared.error + externalBoundaryText(request.externalRequested),
    }, request.externalRequested);
  }
  const saved = await store.create(prepared.action);
  const sameRequest = saved.board_slug === prepared.action.boardSlug
    && saved.item_id === prepared.action.itemId
    && saved.action_type === prepared.action.actionType
    && saved.action_payload.fingerprint === prepared.action.actionPayload.fingerprint;
  if (!sameRequest) {
    return withExternalBoundary({
      handled: true,
      ok: false,
      status: 409,
      text: 'The draft request id was already used for different scope. Nothing was published or scheduled.'
        + externalBoundaryText(request.externalRequested),
    }, request.externalRequested);
  }
  const action = await waitForFinalAction(store, saved.id, owner, waitMs(env));
  if (!action || !FINAL_STATUSES.has(action.status)) {
    return withExternalBoundary({
      handled: true,
      ok: false,
      status: 202,
      text: `The ENVOY draft request is queued as action ${saved.id}. `
        + 'No success is reported until a bounded final preview receipt arrives; '
        + 'nothing was published or scheduled.'
        + externalBoundaryText(request.externalRequested),
    }, request.externalRequested);
  }
  if (action.status !== 'completed') {
    return withExternalBoundary({
      handled: true,
      ok: false,
      status: 502,
      text: `The ENVOY draft lifecycle ended with status ${action.status}: `
        + `${String(action.error || action.receipt?.summary || 'no receipt summary').slice(0, 1000)} `
        + 'Nothing was published or scheduled.'
        + externalBoundaryText(request.externalRequested),
    }, request.externalRequested);
  }
  return {
    handled: true,
    ...completedResponse(action, { externalRequested: request.externalRequested }),
  };
}

module.exports = {
  BOARD_SLUG,
  buildAction,
  directRequestItem,
  classifySentinelLinkedinRequest,
  completedResponse,
  externalActionUnavailable,
  failedRouteResponse,
  requestIdentity,
  requiredMarkers,
  responseMetadata,
  requestsDraftCreation,
  requestsExternalSubmission,
  routeSentinelLinkedinDraft,
  withExternalBoundary,
  waitForFinalAction,
};
