'use strict';

const { isDeepStrictEqual } = require('node:util');
const { BOARD_SLUG, buildAction, requiredMarkers } = require('./sentinelLinkedinDraft');

const ACTION_FIELDS = [
  'id', 'board_slug', 'board_checksum', 'item_id', 'item_label', 'runtime',
  'agent_key', 'action_type', 'capability', 'action_payload', 'authorization_mode',
  'requested_at', 'expires_at', 'lease_expires_at',
];

function directActionSource(row, { runtime, workerId, now = Date.now() }) {
  if (!row || runtime !== 'scout' || row.runtime !== runtime
      || row.claimed_by !== workerId || row.status !== 'running'
      || Date.parse(row.expires_at) <= now || !Number.isFinite(Date.parse(row.expires_at))
      || Date.parse(row.lease_expires_at) <= now || !Number.isFinite(Date.parse(row.lease_expires_at))
      || typeof row.requested_by !== 'string' || !row.requested_by.trim()) return null;
  const metadata = row.source_metadata;
  if (row.board_slug !== BOARD_SLUG || row.source_board_slug !== BOARD_SLUG
      || row.source_agent_key !== 'envoy' || row.agent_key !== 'envoy'
      || row.source_visibility !== 'private'
      || row.source_path !== 'system:sentinel-linkedin-route'
      || metadata?.action_runtime !== 'scout' || metadata?.trust_domain !== 'work'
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
  const rebuilt = buildAction({
    board, owner: row.requested_by, brief, markers: requiredMarkers(brief),
  });
  const expected = rebuilt.action;
  if (!expected || row.item_id !== expected.itemId || row.item_label !== expected.itemLabel
      || !isDeepStrictEqual(row.action_payload, expected.actionPayload)
      || row.idempotency_key !== expected.idempotencyKey) return null;
  return {
    sourceKind: 'owner-authorized-direct-request',
    board: {
      slug: board.slug, checksum: board.checksum, agent_key: board.agent_key,
      visibility: row.source_visibility, source_path: row.source_path,
      metadata: { action_runtime: 'scout', trust_domain: 'work', prompt_route: metadata.prompt_route },
    },
    action: Object.fromEntries(ACTION_FIELDS.map(key => [key, row[key]])),
  };
}

function createFrostActionSourceHandler({ store, workerIdFor, logger }) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const workerId = workerIdFor(req.body?.worker_id);
    if (!workerId || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(req.params.id)) {
      return res.status(400).json({ error: 'A valid action id and stable worker_id are required' });
    }
    try {
      const row = await store.getClaimedSource(req.params.id, req.frostActionRuntime, workerId);
      const source = directActionSource(row, { runtime: req.frostActionRuntime, workerId });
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

module.exports = { ACTION_FIELDS, directActionSource, createFrostActionSourceHandler };
