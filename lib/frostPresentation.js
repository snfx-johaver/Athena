'use strict';

const express = require('express');
const { publicCatalog } = require('./widgetCatalog');
const { TYPE, VERSION, UPDATE_TYPE, CLEAR_TYPE, SOURCE_REFRESH_WIDGET_IDS } = require('../public/js/frost/widgetCoordinator');

function presentationCatalog(enabledWidgets) {
  if (!Array.isArray(enabledWidgets)) throw new Error('Effective enabled widget IDs are required');
  const catalog = publicCatalog(enabledWidgets);
  return {
    version: 1,
    catalog,
    widgetPresentation: {
      type: TYPE, version: VERSION,
      behaviors: ['open', 'expand', 'focus', 'highlight'],
      update: { type: UPDATE_TYPE, mode: 'source-refresh', widgetIds: [...SOURCE_REFRESH_WIDGET_IDS],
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
  };
}

function createFrostPresentationRouter({ requireToken, readEnabledWidgets, writeLimiter }) {
  if (typeof requireToken !== 'function' || typeof readEnabledWidgets !== 'function') {
    throw new Error('Presentation catalog requires service authentication and effective widget settings');
  }
  const router = express.Router();
  router.post('/catalog', ...(writeLimiter ? [writeLimiter] : []), requireToken, async (_req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store, private');
      res.json(presentationCatalog(await readEnabledWidgets()));
    } catch (error) {
      next(error);
    }
  });
  return router;
}

module.exports = { createFrostPresentationRouter, presentationCatalog };
