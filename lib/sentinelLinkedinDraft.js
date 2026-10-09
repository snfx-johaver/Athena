'use strict';

const crypto = require('crypto');
const frostActions = require('./frostActions');

const BOARD_SLUG = 'atlas-linkedin-prompt-drafts';
const FINAL_STATUSES = new Set(['completed', 'failed', 'blocked', 'needs_approval']);
const MAX_BRIEF_LENGTH = 3000;

function boundedPrompt(value) {
  return String(value || '').replace(/\u0000/g, '').trim().slice(0, MAX_BRIEF_LENGTH);
}

function removeExplicitProhibitions(value) {
  return value
    .replace(
      /\b(?:do not|don't|never|no|without)\s+(?:post|share|send|submit)\s+(?:it|this|that|the\s+(?:draft|preview|post)|my\s+(?:draft|preview|post)|an?\s+(?:draft|preview|post))(?:\s+to\s+linked[\s-]?in)?\b/gi,
      '',
    )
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
  return /\b(?:create|prepare|write|generate|develop|make)\b[\s\S]{0,160}\b(?:draft|preview)\b/i.test(value)
    || /\b(?:draft|preview)\b\s+(?:a|an|this|that|the|my|one|local|new)\b/i.test(value)
    || /\bsentinel\b\s*,?\s+(?:please\s+)?(?:draft|preview)\b/i.test(value)
    || /\bsentinel\b\s+to\s+(?:draft|preview)\b/i.test(value);
}

function requestsExternalSubmission(value) {
  return /\b(?:publish|publishing|schedule|scheduling)\b/i.test(value)
    || /\b(?:post|share|send|submit)\b\s+(?:it|this|that|the|my|a|an)\b/i.test(value)
    || /\b(?:post|share|send|submit)\b[\s\S]{0,80}\b(?:linkedin|live|public(?:ly)?)\b/i.test(value)
    || /\bsend\s+(?:it\s+)?live\b/i.test(value);
}

function classifySentinelLinkedinRequest(value) {
  const brief = boundedPrompt(value);
  if (!brief || !/\bsentinel\b/i.test(brief) || !/\blinked[\s-]?in\b/i.test(brief)) return null;
  if (!/\b(?:draft|preview)\b/i.test(brief)) return null;
  if (!requestsDraftCreation(brief)) return null;
  const remaining = removeExplicitProhibitions(brief);
  if (requestsExternalSubmission(remaining)) {
    return {
      kind: 'refuse',
      text: 'approval_required: SENTINEL can prepare the local LinkedIn draft or final preview now, '
        + 'but scheduling or publishing requires a separate immutable scheduler action and explicit approval. '
        + 'No external submission was attempted.',
    };
  }
  return {
    kind: 'draft',
    brief,
    markers: requiredMarkers(brief),
  };
}

function requestIdentity(owner, brief) {
  return crypto.createHash('sha256')
    .update(`${String(owner || '').trim().toLowerCase()}\n${brief}`, 'utf8')
    .digest('hex');
}

function buildAction({ board, owner, brief, markers }) {
  const identity = requestIdentity(owner, brief);
  const itemId = `sentinel-linkedin:${identity.slice(0, 32)}`;
  const item = {
    id: itemId,
    label: 'Develop the requested local LinkedIn preview',
    action_label: 'Develop preview',
    detail: 'SENTINEL-routed request; ATLAS prepares one unscheduled local draft.',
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
  return frostActions.prepareActionRequest({
    board,
    item,
    actionType: 'send',
    owner,
    idempotencyKey: `sentinel-linkedin:${identity}`,
    userComment: 'Direct SENTINEL prompt routed to the ATLAS-owned reversible draft lifecycle.',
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

function completedResponse(action) {
  const preview = String(action && action.receipt && action.receipt.final_preview || '').trim();
  if (!preview || preview.length > 3000) {
    return {
      ok: false,
      status: 502,
      text: 'The ATLAS draft lifecycle completed without the required bounded final preview. '
        + 'Nothing was published or scheduled.',
    };
  }
  const markers = action && action.action_payload && action.action_payload.payload
    && action.action_payload.payload.required_markers;
  if (Array.isArray(markers) && markers.some(marker => !preview.includes(String(marker)))) {
    return {
      ok: false,
      status: 502,
      text: 'The ATLAS draft receipt omitted a required request marker. '
        + 'Nothing was published or scheduled.',
    };
  }
  return {
    ok: true,
    status: 200,
    text: 'SENTINEL routed the request to the ATLAS-owned LinkedIn draft lifecycle. '
      + 'One local unscheduled draft was created; nothing was published or scheduled.\n\n'
      + `Final preview:\n${preview}\n\n`
      + `Receipt: action ${action.id}; status completed; producer ${action.receipt.producer}.`,
  };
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
  if (request.kind === 'refuse') return { handled: true, ok: false, status: 403, text: request.text };
  const board = await getBoard(BOARD_SLUG);
  if (!board || board.visibility !== 'private' || board.agent_key !== 'atlas') {
    return {
      handled: true,
      ok: false,
      status: 503,
      text: 'The authorized ATLAS LinkedIn draft route is unavailable. '
        + 'Nothing was published or scheduled.',
    };
  }
  const prepared = buildAction({
    board,
    owner,
    brief: request.brief,
    markers: request.markers,
  });
  if (prepared.error) {
    return { handled: true, ok: false, status: 400, text: prepared.error };
  }
  const saved = await store.create(prepared.action);
  const sameRequest = saved.board_slug === prepared.action.boardSlug
    && saved.item_id === prepared.action.itemId
    && saved.action_type === prepared.action.actionType
    && saved.action_payload.fingerprint === prepared.action.actionPayload.fingerprint;
  if (!sameRequest) {
    return {
      handled: true,
      ok: false,
      status: 409,
      text: 'The draft request id was already used for different scope. Nothing was published or scheduled.',
    };
  }
  const action = await waitForFinalAction(store, saved.id, owner, waitMs(env));
  if (!action || !FINAL_STATUSES.has(action.status)) {
    return {
      handled: true,
      ok: false,
      status: 202,
      text: `The ATLAS draft request is queued as action ${saved.id}. `
        + 'No success is reported until a bounded final preview receipt arrives; '
        + 'nothing was published or scheduled.',
    };
  }
  if (action.status !== 'completed') {
    return {
      handled: true,
      ok: false,
      status: 502,
      text: `The ATLAS draft lifecycle ended with status ${action.status}: `
        + `${String(action.error || action.receipt?.summary || 'no receipt summary').slice(0, 1000)} `
        + 'Nothing was published or scheduled.',
    };
  }
  return { handled: true, ...completedResponse(action) };
}

module.exports = {
  BOARD_SLUG,
  buildAction,
  classifySentinelLinkedinRequest,
  completedResponse,
  requestIdentity,
  requiredMarkers,
  requestsDraftCreation,
  requestsExternalSubmission,
  routeSentinelLinkedinDraft,
  waitForFinalAction,
};
