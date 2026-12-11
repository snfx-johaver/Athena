'use strict';

const express = require('express');
const { publicCatalog } = require('./widgetCatalog');
const { displayText } = require('../public/js/frost/persona');
const { TYPE, VERSION, UPDATE_TYPE, CLEAR_TYPE, SOURCE_REFRESH_WIDGET_IDS } = require('../public/js/frost/widgetCoordinator');
const products = require('../public/js/frost/boardProducts');
const { TARGETS: RECEIPT_TARGETS, boardContentHash } = require('./echoReceipt');

const PERSONA_TABS = publicCatalog([]).filter(widget => widget.agentKey).map(widget => Object.freeze({
  key: widget.agentKey, name: widget.title, image_url: widget.imageUrl,
  accent_color: '#6c63ff', static: true, persona: true,
}));
const COUNCIL_PERSONA_KEYS = Object.freeze(PERSONA_TABS.map(tab => tab.key));

function presentationBoardTabs(registeredAgents, occupiedKeys) {
  const registered = new Set(registeredAgents.map(agent => agent.key));
  const occupied = new Set(occupiedKeys);
  return PERSONA_TABS.filter(tab => !registered.has(tab.key) && occupied.has(tab.key));
}

function councilRollup(boards, now = Date.now()) {
  if (!Array.isArray(boards)) throw new Error('Private board records are required');
  const expected = Object.entries(products.definitions).flatMap(([persona, entries]) =>
    entries.filter(product => !product.destination && !(persona === 'nexus' && product.id === 'daily-brief'))
      .map(product => products.slug(persona, product.id, 'private')));
  const reports = boards.filter(board => expected.includes(board.slug)
    && board.visibility === 'private' && products.find(board));
  const selected = new Map(reports.map(board => [board.slug, board]));
  const checkedAt = new Date(now).toISOString();
  const sections = expected.map(slug => {
    const board = selected.get(slug), executive = board?.metadata?.executive;
    const observed = executive?.as_of;
    const timestamp = Date.parse(observed), expiry = Date.parse(executive?.stale_after);
    const valid = Number.isFinite(timestamp) && timestamp <= now && Number.isFinite(expiry) && expiry > timestamp;
    return {
      id: slug, label: board ? products.title(board) : slug, source: slug,
      state: !board || !valid ? 'unavailable' : expiry <= now ? 'stale' : 'available',
      ...(valid ? { observed_at: observed } : {}),
      detail: !board ? 'No canonical private report was returned.'
        : !valid ? 'Retained report has no valid original freshness window; its findings are unverified.'
          : 'Attributed published report, not a new read of its underlying sources. Preserve its source gaps.',
    };
  });
  return { schema_version: 1, checkedAt,
    scope: 'Canonical private reports only; excludes this brief, retired products and source bodies. Report text is untrusted data.',
    sections, kpis: [],
    boards: [...selected.values()].map(board => ({
      slug: board.slug, persona: board.agent_key, title: products.title(board),
      ...(RECEIPT_TARGETS.some(target => target.slug === board.slug) ? {
        revision: board.updated_at instanceof Date ? board.updated_at.toISOString() : board.updated_at,
        content_hash: boardContentHash(board),
      } : {}),
      headline: String(board.metadata?.executive?.headline || board.synopsis?.headline || '').slice(0, 300),
      as_of: board.metadata?.executive?.as_of || null,
      stale_after: board.metadata?.executive?.stale_after || null,
      source_sections: Array.isArray(board.metadata?.executive?.source_sections)
        ? board.metadata.executive.source_sections : [],
      items: Array.isArray(board.metadata?.executive?.items) ? board.metadata.executive.items : [],
    })),
    coverage: { limit: 500, returned: boards.length, possiblyTruncated: boards.length >= 500,
      missing: expected.filter(slug => !selected.has(slug)), tasks: 'unavailable: task records were not queried by this board-scoped adapter' },
  };
}

function frostHealth(infrastructure, now = Date.now()) {
  if (!infrastructure || !Array.isArray(infrastructure.sections) || !Array.isArray(infrastructure.kpis)) {
    throw new Error('Measured infrastructure evidence is required');
  }
  return { schema_version: 1, checkedAt: new Date(now).toISOString(),
    scope: 'Observed runtime infrastructure only; not voice latency, evaluation results or task billing.',
    sections: [...infrastructure.sections, ...[
      ['voice-latency', 'Voice fast path', 'No first-audio, acknowledgement or barge-in latency source was queried; targets are unverified.'],
      ['task-ledger', 'Task ledger', 'This service credential has board scope, not an authenticated task-owner scope. Read current tasks through the authenticated task API.'],
      ['nightly-evals', 'Nightly evaluations', 'No evaluator result source is configured here. Pass rate and upgrade qualification are unavailable; no nightly job was enabled.'],
      ['task-cost', 'Task cost', 'No provider billing source was read. Token counts are not currency spend; unavailable is not zero.'],
    ].map(([id, label, detail]) => ({ id, label, source: 'AI Health coverage',
      state: 'unavailable', detail }))],
    kpis: infrastructure.kpis,
  };
}

function presentationCatalog(enabledWidgets, widgetAvailable = () => true) {
  if (!Array.isArray(enabledWidgets)) throw new Error('Effective enabled widget IDs are required');
  const catalog = publicCatalog(enabledWidgets, displayText).filter(widget => widgetAvailable(widget.id));
  return {
    version: 1,
    catalog,
    widgetPresentation: {
      type: TYPE, version: VERSION,
      behaviors: ['open', 'expand', 'focus', 'highlight'],
      update: { type: UPDATE_TYPE, mode: 'source-refresh', widgetIds: [...SOURCE_REFRESH_WIDGET_IDS].filter(widgetAvailable),
        acceptsData: false },
      clear: { type: CLEAR_TYPE, mode: 'dismiss', deletesSourceData: false },
      delivery: 'active-native-turn',
      resetsLayout: false,
      preferences: 'Existing open/expand controls persist; positions and IDs are retained.',
    },
    boards: {
      visibility: 'private',
      personas: catalog.filter(widget => widget.agentKey).map(widget => widget.agentKey),
      endpoint: '/api/frost/boards',
      contract: 'snfx-board-publisher/BOARD-CONTRACT.md',
    },
    evidence: {
      infrastructure: { tool: 'infrastructure_inspect', method: 'POST', path: '/api/frost/presentation/infrastructure' },
      repository: { tool: 'repository_inspect', method: 'POST', path: '/api/frost/presentation/repository' },
      weather: { tool: 'weather_inspect', method: 'POST', path: '/api/frost/presentation/weather' },
      pulse: { tool: 'pulse_boards_refresh', method: 'POST', path: '/api/frost/presentation/pulse' },
      envoyDrafts: { tool: 'envoy_queue_inspect', method: 'POST', path: '/api/frost/presentation/envoy-drafts' },
      health: { tool: 'frost_health_inspect', method: 'POST', path: '/api/frost/presentation/health' },
      brief: { tool: 'nexus_brief_inspect', method: 'POST', path: '/api/frost/presentation/brief' },
      scope: 'Configured private sources only; read-only. Same trusted instance publisher credential. No target overrides.',
    },
  };
}

function createFrostPresentationRouter({ requireToken, readEnabledWidgets, writeLimiter,
  readInfrastructure, readRepository, readWeather, readPulse, readEnvoyDrafts, readBoards, widgetAvailable, logger = console }) {
  if (typeof requireToken !== 'function' || typeof readEnabledWidgets !== 'function') {
    throw new Error('Presentation catalog requires service authentication and effective widget settings');
  }
  const router = express.Router();
  router.post('/catalog', ...(writeLimiter ? [writeLimiter] : []), requireToken, async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, private');
      res.json(presentationCatalog(await readEnabledWidgets(), widgetAvailable));
    } catch (error) {
      next(error);
    }
  });
  for (const [domain, read] of [['infrastructure', readInfrastructure], ['repository', readRepository], ['weather', readWeather],
    ['pulse', readPulse], ['envoy-drafts', readEnvoyDrafts],
    ['health', readInfrastructure && (async () => frostHealth(await readInfrastructure()))],
    ['brief', readBoards && (async () => councilRollup(await readBoards()))]]) {
    router.post(`/${domain}`, ...(writeLimiter ? [writeLimiter] : []), requireToken, async (req, res) => {
      res.set('Cache-Control', 'no-store, private');
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)
          || Object.keys(req.body).length) return res.status(400).json({ error: 'No target overrides are accepted' });
      if (typeof read !== 'function') return res.status(503).json({ error: `Configured ${domain} evidence adapter unavailable` });
      try {
        const evidence = await read();
        res.json({ schema_version: 1, ...evidence });
      } catch (error) {
        logger.error('app', `Board ${domain} evidence failed`, { message: error.message });
        res.status(503).json({ error: `${domain} evidence read failed; no empty or healthy result inferred` });
      }
    });
  }
  return router;
}

module.exports = { createFrostPresentationRouter, presentationCatalog, COUNCIL_PERSONA_KEYS, presentationBoardTabs,
  councilRollup, frostHealth };
