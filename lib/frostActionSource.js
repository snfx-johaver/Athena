'use strict';

const { isDeepStrictEqual } = require('node:util');
const { BOARD_SLUG, directRequestItem, requestIdentity, requiredMarkers } = require('./sentinelLinkedinDraft');
const { actionFingerprint, normaliseActionItems } = require('./frostActions');
const { draftInput, validateSource, publicBoardDraftItem, draftTransportReady, scoutDraftBoard, privatePreviewBoard } = require('./envoyDraftContract');

const ACTION_FIELDS = [
  'id', 'board_slug', 'board_checksum', 'item_id', 'item_label', 'runtime',
  'agent_key', 'action_type', 'capability', 'action_payload', 'authorization_mode',
  'requested_at', 'expires_at', 'lease_expires_at',
];

function directActionSource(row, { runtime, workerId, now = Date.now() }) {
  if (!row || !['scout', 'openclaw'].includes(runtime) || row.runtime !== runtime
      || row.claimed_by !== workerId || row.status !== 'running'
      || Date.parse(row.expires_at) <= now || !Number.isFinite(Date.parse(row.expires_at))
      || Date.parse(row.lease_expires_at) <= now || !Number.isFinite(Date.parse(row.lease_expires_at))
      || typeof row.requested_by !== 'string' || !row.requested_by.trim()) return null;
  const metadata = row.source_metadata;
  if (row.board_slug !== BOARD_SLUG || row.source_board_slug !== BOARD_SLUG
      || row.source_agent_key !== 'envoy' || row.agent_key !== (runtime === 'openclaw' ? 'atlas' : 'envoy')
      || row.source_visibility !== 'private'
      || row.source_path !== 'system:sentinel-linkedin-route'
      || metadata?.action_runtime !== runtime
      || metadata?.trust_domain !== (runtime === 'openclaw' ? 'private' : 'work')
      || metadata?.producer !== 'snfx' || metadata?.prompt_route !== 'sentinel-linkedin-draft'
      || row.source_board_checksum !== row.board_checksum
      || !/^[a-f0-9]{64}$/.test(row.board_checksum)
      || row.action_type !== 'send' || row.authorization_mode !== 'prepare'
      || row.capability !== 'linkedin.scheduler.draft') return null;
  const brief = row.action_payload?.payload?.brief;
  if (typeof brief !== 'string' || !brief.trim() || brief.length > 3000
      || brief.includes('\u0000')) return null;
  const board = {
    slug: row.source_board_slug, checksum: row.source_board_checksum,
    agent_key: row.source_agent_key, metadata,
  };
  const item = directRequestItem({ owner: row.requested_by, brief, markers: requiredMarkers(brief) });
  const payload = {
    fingerprint: actionFingerprint(board, item), preview: item.suggested_action,
    target: item.target, payload: item.payload, feedback: {},
    user_comment: 'Direct SENTINEL prompt routed to the ENVOY-owned reversible draft lifecycle.',
  };
  const prefix = runtime === 'openclaw' ? 'envoy-openclaw-linkedin' : 'sentinel-linkedin';
  if (row.item_id !== item.id || row.item_label !== item.label
      || !isDeepStrictEqual(row.action_payload, payload)
      || row.idempotency_key !== `${prefix}:${requestIdentity(row.requested_by, brief)}`) return null;
  return {
    sourceKind: 'owner-authorized-direct-request',
    board: {
      slug: board.slug, checksum: board.checksum, agent_key: board.agent_key,
      visibility: row.source_visibility, source_path: row.source_path,
      metadata: { action_runtime: runtime, trust_domain: metadata.trust_domain, prompt_route: metadata.prompt_route },
    },
    action: Object.fromEntries(ACTION_FIELDS.map(key => [key, row[key]])),
  };
}

function publicBoardActionSource(row, context) {
  if (!row || context.runtime !== 'openclaw' || row.runtime !== 'openclaw'
      || row.claimed_by !== context.workerId || row.status !== 'running'
      || row.source_board_slug !== row.board_slug || row.source_agent_key !== 'envoy'
      || row.agent_key !== 'atlas' || row.source_visibility !== 'private'
      || !privatePreviewBoard({ slug: row.source_board_slug, agent_key: row.source_agent_key,
        visibility: row.source_visibility, source_path: row.source_path, metadata: row.source_metadata })
      || row.source_metadata?.action_runtime !== 'openclaw'
      || row.source_metadata?.trust_domain !== 'private'
      || row.source_board_checksum !== row.board_checksum
      || !/^[a-f0-9]{64}$/.test(row.board_checksum || '')) return null;
  const projection = publicBoardDraftItem({
    agent_key: row.source_agent_key, visibility: row.source_visibility,
    source_path: row.source_path, metadata: row.source_metadata, body_md: row.source_body_md,
  });
  const items = normaliseActionItems(row.source_metadata.action_items
    || (projection ? [projection] : []));
  const item = items.items?.find(candidate => candidate.id === row.item_id);
  if (!item || !draftInput(item) || item.label !== row.item_label) return null;
  const board = {
    slug: row.source_board_slug, checksum: row.source_board_checksum,
    agent_key: row.source_agent_key, visibility: row.source_visibility,
    source_path: row.source_path,
    metadata: { producer: 'openclaw', action_runtime: 'openclaw', trust_domain: 'private' },
  };
  if (row.action_payload?.fingerprint !== actionFingerprint(board, item)
      || row.action_payload?.preview !== (item.suggested_action || item.label)
      || !isDeepStrictEqual(row.action_payload?.target, item.target)
      || !isDeepStrictEqual(row.action_payload?.payload, item.payload)) return null;
  const source = {
    sourceKind: 'public-preview-board-item', board,
    action: Object.fromEntries(ACTION_FIELDS.map(key => [key, row[key]])),
  };
  try {
    validateSource(source.action, source, context.now);
    return source;
  } catch {
    return null;
  }
}

function currentActionSource(row, context) {
  return directActionSource(row, context) || publicBoardActionSource(row, context)
    || scoutBoardActionSource(row, context);
}

function scoutBoardActionSource(row, { runtime, workerId, now = Date.now() }) {
  if (!row || runtime !== 'scout' || row.runtime !== runtime || row.claimed_by !== workerId
      || row.status !== 'running' || row.source_board_slug !== row.board_slug
      || row.source_agent_key !== row.agent_key || row.source_board_checksum !== row.board_checksum
      || !/^[a-f0-9]{64}$/.test(row.board_checksum || '')
      || row.action_type !== 'send' || row.authorization_mode !== 'prepare'
      || row.capability !== 'linkedin.scheduler.draft'
      || !Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= now
      || !Number.isFinite(Date.parse(row.lease_expires_at)) || Date.parse(row.lease_expires_at) <= now) return null;
  const board = { slug: row.source_board_slug, checksum: row.source_board_checksum,
    agent_key: row.source_agent_key, visibility: row.source_visibility,
    source_path: row.source_path, metadata: row.source_metadata };
  if (!scoutDraftBoard(board)) return null;
  const normalized = normaliseActionItems(board.metadata.action_items);
  const item = normalized.items?.find(candidate => candidate.id === row.item_id);
  if (!item || !draftInput(item) || item.payload.source_path !== board.source_path
      || item.label !== row.item_label || actionFingerprint(board, item) !== row.action_payload?.fingerprint
      || row.action_payload.preview !== (item.suggested_action || item.label)
      || !isDeepStrictEqual(row.action_payload.target, item.target)
      || !isDeepStrictEqual(row.action_payload.payload, item.payload)) return null;
  return { sourceKind: 'scout-work-board-item',
    board: { ...board, metadata: { action_runtime: 'scout', trust_domain: 'work' } },
    action: Object.fromEntries(ACTION_FIELDS.map(key => [key, row[key]])) };
}

function createFrostActionSourceHandler({ store, workerIdFor, logger, env = process.env }) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-SNFX-ENVOY-Draft-Transport-Ready', String(draftTransportReady(env)));
    const workerId = workerIdFor(req.body?.worker_id);
    if (!workerId || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(req.params.id)) {
      return res.status(400).json({ error: 'A valid action id and stable worker_id are required' });
    }
    try {
      const row = await store.getClaimedSource(req.params.id, req.frostActionRuntime, workerId);
      const source = currentActionSource(row, { runtime: req.frostActionRuntime, workerId });
      if (!source) return res.status(409).json({
        error: 'Current source is unavailable, changed or outside this worker lease',
      });
      return res.json(source);
    } catch (error) {
      logger.error('app', 'Frost action source read failed', { message: error.message }, req.ip);
      return res.status(500).json({ error: 'Failed to read current action source' });
    }
  };
}

module.exports = { ACTION_FIELDS, directActionSource, publicBoardActionSource,
  currentActionSource, createFrostActionSourceHandler };
