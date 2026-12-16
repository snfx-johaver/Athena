'use strict';

const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { publicUrl, rejectDuplicateKeys } = require('./envoyPreviewResult');
const { localModel } = require('./llamaConnection');

const CAPABILITY = 'linkedin.scheduler.draft';
function validDraftModelReference(provider, model) {
  return provider === 'llama'
    && typeof model === 'string' && model.length > 0 && model.length <= 200
    && model.trim() === model && !/[\u0000-\u0020\u007f]/.test(model)
    && !model.split('/').some(part => !part || part === '.' || part === '..');
}
async function isLocalDraftModel(provider, model, config, options) {
  if (!validDraftModelReference(provider, model)) return false;
  return await localModel(provider + '/' + model, { valid: true, config }, options) !== null;
}
const DIRECT_BOARD = 'envoy-linkedin-prompt-drafts';
const DRAFT_TRANSPORT_UNAVAILABLE = 'ENVOY private draft creation is unavailable until its authenticated transport is verified.';
const ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE = 'SNFX_ENVOY_ISOLATED_EMPTY_OUTPUT_V1';

function projectIsolatedEmptyOutputDiagnostics(value) {
  const required = ['code', 'stopReason', 'textBlockCount', 'textUtf16Units',
    'thinkingBlockCount', 'thinkingUtf16Units'];
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || value.code !== ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE
      || required.some(key => !Object.hasOwn(value, key))
      || Object.keys(value).some(key => ![...required, 'usage'].includes(key))
      || !['stop', 'length'].includes(value.stopReason)
      || !Number.isSafeInteger(value.textBlockCount) || value.textBlockCount < 0
      || value.textBlockCount > 1024
      || !Number.isSafeInteger(value.textUtf16Units) || value.textUtf16Units < 0
      || value.textUtf16Units > 1000000
      || !Number.isSafeInteger(value.thinkingBlockCount) || value.thinkingBlockCount < 0
      || value.thinkingBlockCount > 1024
      || !Number.isSafeInteger(value.thinkingUtf16Units) || value.thinkingUtf16Units < 0
      || value.thinkingUtf16Units > 1000000) return null;
  const usage = value.usage;
  let safeUsage;
  if (usage !== undefined) {
    if (!usage || typeof usage !== 'object' || Array.isArray(usage)
        || Object.keys(usage).some(key => !['input', 'output'].includes(key))) return null;
    const input = usage.input;
    const output = usage.output;
    if (input !== undefined && (!Number.isSafeInteger(input) || input < 0 || input > 100000000)
        || output !== undefined && (!Number.isSafeInteger(output) || output < 0 || output > 100000000)) {
      return null;
    }
    if (input !== undefined || output !== undefined) {
      safeUsage = { ...(input !== undefined ? { input } : {}), ...(output !== undefined ? { output } : {}) };
    }
  }
  return {
    stopReason: value.stopReason,
    textBlockCount: value.textBlockCount,
    textUtf16Units: value.textUtf16Units,
    thinkingBlockCount: value.thinkingBlockCount,
    thinkingUtf16Units: value.thinkingUtf16Units,
    ...(safeUsage ? { usage: safeUsage } : {}),
  };
}

function draftTransportReady(env = process.env) {
  return env.FROST_ENVOY_DRAFT_TRANSPORT_READY === 'true';
}

function scoutDraftTransportReady(env = process.env) {
  return env.FROST_SCOUT_ENVOY_DRAFTS_ENABLED === 'true'
    && String(env.FROST_SCOUT_ACTION_TOKEN || '').trim().length >= 32;
}

function scoutDraftBoard(board) {
  return ['atlas', 'envoy'].includes(board?.agent_key) && board.visibility === 'private'
    && board.metadata?.producer === 'scout' && board.metadata?.action_runtime === 'scout'
    && board.metadata?.trust_domain === 'work'
    && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}\.md$/.test(board.source_path || '')
    && !board.source_path.includes('..');
}

function privatePreviewBoard(board) {
  return board?.agent_key === 'envoy' && board.visibility === 'private'
    && board.metadata?.producer === 'openclaw' && board.metadata?.action_runtime === 'openclaw'
    && board.metadata?.trust_domain === 'private'
    && (board.source_path === 'openclaw:envoy'
      || board.slug === 'openclaw-envoy-presentation-draft-queue'
        && board.source_path === 'openclaw:presentation:envoy:draft-queue');
}

function validateScoutDraftReceipt(action, receipt, content) {
  const input = draftInput({ capability: action.capability,
    target: action.action_payload?.target, payload: action.action_payload?.payload });
  const binding = receipt?.draft_binding;
  if (!input || action.runtime !== 'scout' || !['atlas', 'envoy'].includes(action.agent_key)
      || action.action_type !== 'send' || action.authorization_mode !== 'prepare'
      || receipt?.producer !== action.claimed_by || receipt.operation !== 'linkedin.draft'
      || receipt.schemaVersion !== 1 || receipt.final_preview?.trim() !== content
      || typeof receipt.title !== 'string' || !receipt.title.trim() || receipt.title.length > 160
      || binding?.action_id !== action.id || binding.board_checksum !== action.board_checksum
      || binding.fingerprint !== action.action_payload.fingerprint
      || binding.content_sha256 !== crypto.createHash('sha256').update(content).digest('hex')
      || binding.agent_id !== 'envoy' || binding.runtime !== 'scout'
      || binding.publication_scope !== 'public-safe'
      || input.markers.some(marker => !content.includes(marker))
      || !Array.isArray(receipt.evidence) || !receipt.evidence.some(evidence =>
        evidence?.source_path === action.action_payload.payload.source_path
          && evidence.section_key === action.action_payload.payload.section_key)) {
    throw new Error('Scout draft requires an ENVOY receipt bound to its approved work-board source and public-safe final preview');
  }
}

function draftInput(item) {
  const target = item?.target || {};
  const payload = item?.payload || {};
  if (item?.capability !== CAPABILITY
      || target.type !== 'snfx-linkedin-scheduler' || target.mode !== 'draft'
      || target.operation !== 'linkedin.draft'
      || Object.keys(target).some(key => !['type', 'mode', 'operation'].includes(key))
      || Object.keys(payload).some(key =>
        !['source_path', 'section_key', 'brief', 'request_id', 'required_markers', 'public_sources'].includes(key))
      || typeof payload.brief !== 'string' || !payload.brief.trim()
      || payload.brief.length > 3000 || payload.brief.includes('\u0000')
      || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}\.md$/.test(payload.source_path || '')
      || payload.source_path.includes('..')
      || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/.test(payload.section_key || '')
      || !/^[a-f0-9]{64}$/.test(payload.request_id || '')) return null;
  const markers = payload.required_markers;
  const sources = payload.public_sources || [];
  if (!Array.isArray(markers) || markers.length > 10
      || markers.some(marker => typeof marker !== 'string'
        || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,119}$/.test(marker))
      || !Array.isArray(sources) || sources.length > 3
      || sources.some(url => !publicUrl(url) || url.length > 1000)
      || new Set(sources).size !== sources.length) return null;
  return { brief: payload.brief, markers, sources };
}

function actionInput(action) {
  if (action?.agent_key !== 'envoy' || action.runtime !== 'openclaw'
      || action.action_type !== 'send' || action.authorization_mode !== 'prepare') return null;
  return draftInput({
    capability: action.capability, target: action.action_payload?.target,
    payload: action.action_payload?.payload,
  });
}

function validateSource(action, source, now = Date.now()) {
  const board = source?.board;
  const current = source?.action;
  const input = actionInput(action);
  const fields = ['id', 'board_slug', 'board_checksum', 'item_id', 'item_label', 'runtime',
    'agent_key', 'action_type', 'capability', 'action_payload', 'authorization_mode', 'expires_at'];
  if (!input || board?.slug !== action.board_slug || board.agent_key !== 'envoy'
      || board.visibility !== 'private' || board.checksum !== action.board_checksum
      || board.metadata?.action_runtime !== 'openclaw' || board.metadata?.trust_domain !== 'private'
      || !['owner-authorized-direct-request', 'public-preview-board-item'].includes(source.sourceKind)
      || source.sourceKind === 'owner-authorized-direct-request' && board.slug !== DIRECT_BOARD
      || source.sourceKind === 'public-preview-board-item' && !privatePreviewBoard(board)
      || fields.some(key => !isDeepStrictEqual(action[key], current?.[key]))
      || !Number.isFinite(Date.parse(current?.expires_at)) || Date.parse(current.expires_at) <= now
      || !Number.isFinite(Date.parse(current?.lease_expires_at)) || Date.parse(current.lease_expires_at) <= now) {
    throw new Error('ENVOY draft source, frozen scope or lease changed');
  }
  return input;
}

function parseDraftResult(text, action, publicSources) {
  if (typeof text !== 'string' || text.length > 8000) throw new Error('Invalid ENVOY draft result bound');
  rejectDuplicateKeys(text);
  const result = JSON.parse(text);
  const fields = ['action_id', 'board_checksum', 'fingerprint', 'title', 'final_preview', 'sources'];
  const input = actionInput(action);
  const links = typeof result?.final_preview === 'string'
    ? result.final_preview.match(/(?:https?|ftp):\/\/[^\s"'<>`\\)\]]+/gu) || [] : [];
  if (!input || !result || Array.isArray(result) || Object.keys(result).length !== fields.length
      || fields.some(key => !Object.hasOwn(result, key))
      || result.action_id !== action.id || result.board_checksum !== action.board_checksum
      || result.fingerprint !== action.action_payload.fingerprint
      || typeof result.title !== 'string' || !result.title.trim() || result.title.length > 160
      || typeof result.final_preview !== 'string' || !result.final_preview.trim()
      || result.final_preview.length > 3000
      || input.markers.some(marker => !result.final_preview.includes(marker))
      || !Array.isArray(result.sources) || !result.sources.length || result.sources.length > 3
      || new Set(result.sources).size !== result.sources.length
      || result.sources.some(url => !publicUrl(url) || !publicSources.includes(url))
      || links.some(url => !publicUrl(url) || !publicSources.includes(url))
      || /\b(?:javascript|file|data):/i.test(result.final_preview)) {
    throw new Error('ENVOY draft result does not match its source, identity or public evidence');
  }
  return result;
}

function validateDraftReceipt(action, receipt, content) {
  const binding = receipt?.draft_binding;
  const input = actionInput(action);
  if (!input || !binding || receipt.operation !== 'linkedin.draft'
      || receipt.producer !== action.claimed_by
      || receipt.schemaVersion !== 1
      || typeof receipt.final_preview !== 'string' || receipt.final_preview.trim() !== content
      || typeof receipt.title !== 'string' || !receipt.title.trim() || receipt.title.length > 160
      || binding.action_id !== action.id || binding.board_checksum !== action.board_checksum
      || binding.fingerprint !== action.action_payload.fingerprint
      || binding.content_sha256 !== crypto.createHash('sha256').update(content).digest('hex')
      || binding.agent_id !== 'envoy' || !validDraftModelReference(binding.provider, binding.model)
      || binding.execution_mode !== 'isolated-agent-runtime'
      || binding.execution_owner?.kind !== 'harness' || binding.execution_owner?.id !== 'openclaw'
      || !/^[a-f0-9]{64}$/.test(binding.voice_sha256 || '')
      || !/^[a-f0-9]{64}$/.test(binding.skill_sha256 || '')
      || !/^[a-f0-9]{64}$/.test(binding.admission_sha256 || '')
      || typeof binding.search_provider !== 'string' || !binding.search_provider
      || input.markers.some(marker => !content.includes(marker))
      || !Array.isArray(binding.public_sources) || !binding.public_sources.length
      || binding.public_sources.length > 3
      || new Set(binding.public_sources).size !== binding.public_sources.length
      || binding.public_sources.some(url => !publicUrl(url))
      || !receipt.evidence?.some(evidence => evidence.tool === 'web_search'
        && evidence.provider === binding.search_provider
        && isDeepStrictEqual(evidence.sources, binding.public_sources))) {
    throw new Error('Saved draft requires a source-bound isolated ENVOY runtime receipt');
  }
}

function publicPreviewAction(text) {
  let value;
  try {
    rejectDuplicateKeys(text);
    value = JSON.parse(text.replace(/^```json\r?\n([\s\S]*?)\r?\n```$/u, '$1'));
  } catch {
    return null;
  }
  if (value?.agent !== 'envoy' || value.status !== 'preview' || value.published !== false
      || value.scheduled_at !== null || value.approval_required !== true
      || typeof value.title !== 'string' || !value.title.trim() || value.title.length > 160
      || typeof value.body !== 'string' || !value.body.trim() || value.body.length > 2500
      || !Array.isArray(value.sources) || !value.sources.length || value.sources.length > 3
      || Object.keys(value).length !== 8 || new Set(value.sources).size !== value.sources.length
      || value.sources.some(url => !publicUrl(url) || url.length > 1000)) return null;
  const brief = `${value.title}\n\n${value.body}`;
  const identity = crypto.createHash('sha256').update(JSON.stringify([brief, value.sources])).digest('hex');
  return {
    id: `public-preview:${identity.slice(0, 32)}`,
    label: value.title,
    action_label: 'Create private scheduler draft',
    detail: 'ENVOY independently checks public sources and saves one unscheduled private draft.',
    suggested_action: brief,
    capability: CAPABILITY,
    target: { type: 'snfx-linkedin-scheduler', mode: 'draft', operation: 'linkedin.draft' },
    payload: {
      source_path: 'openclaw-envoy-public-preview.md', section_key: `public-preview:${identity.slice(0, 32)}`,
      brief, request_id: identity, required_markers: [], public_sources: value.sources,
    },
    immediate: false,
  };
}

function publicBoardDraftItem(board) {
  if (board?.agent_key !== 'envoy' || board.visibility !== 'private'
      || board.source_path !== 'openclaw:envoy' || board.metadata?.producer !== 'openclaw'
      || board.metadata?.action_runtime !== 'openclaw' || board.metadata?.trust_domain !== 'private'
      || typeof board.body_md !== 'string' || board.body_md.length > 20000) return null;
  const result = /\n## Result\n([\s\S]*)$/.exec(board.body_md);
  return publicPreviewAction((result ? result[1] : board.body_md).trim());
}

module.exports = { CAPABILITY, isLocalDraftModel, DIRECT_BOARD, DRAFT_TRANSPORT_UNAVAILABLE,
  ISOLATED_EMPTY_OUTPUT_DIAGNOSTIC_CODE, projectIsolatedEmptyOutputDiagnostics,
  draftTransportReady, scoutDraftTransportReady, scoutDraftBoard, privatePreviewBoard,
  validateScoutDraftReceipt, actionInput, draftInput,
  parseDraftResult, publicPreviewAction, publicBoardDraftItem, validateSource, validateDraftReceipt };
