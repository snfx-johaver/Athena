'use strict';

const express = require('express');
const { publicCatalog } = require('./widgetCatalog');
const { displayText } = require('../public/js/frost/persona');
const { TYPE, VERSION, UPDATE_TYPE, CLEAR_TYPE, SOURCE_REFRESH_WIDGET_IDS } = require('../public/js/frost/widgetCoordinator');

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
      pulse: { tool: 'pulse_boards_refresh', method: 'POST', path: '/api/frost/presentation/pulse' },
      envoyDrafts: { tool: 'envoy_queue_inspect', method: 'POST', path: '/api/frost/presentation/envoy-drafts' },
      scope: 'Configured private sources only; read-only. Same trusted instance publisher credential. No target overrides.',
    },
  };
}

function createFrostPresentationRouter({ requireToken, readEnabledWidgets, writeLimiter,
  readInfrastructure, readRepository, readPulse, readEnvoyDrafts, widgetAvailable, logger = console }) {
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
  for (const [domain, read] of [['infrastructure', readInfrastructure], ['repository', readRepository],
    ['pulse', readPulse], ['envoy-drafts', readEnvoyDrafts]]) {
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

module.exports = { createFrostPresentationRouter, presentationCatalog, COUNCIL_PERSONA_KEYS, presentationBoardTabs };
