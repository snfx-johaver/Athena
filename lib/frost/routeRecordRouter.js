'use strict';

const express = require('express');
const samples = require('./routeRecordSamples.json');
const { identifier, listOptions } = require('./routeRecordStore');

function createRouteRecordRouter({ store, goldenStore, onError = () => {} }) {
  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.vary('Cookie');
    if (!req.session?.username) return res.status(401).json({ error: 'Authentication required' });
    next();
  });

  function read(detail) {
    return async (req, res) => {
      let options;
      try {
        if (Object.keys(req.query).some(key => !['sample', 'sessionId', 'limit'].includes(key))
            || req.query.sample !== undefined && !['true', 'false'].includes(req.query.sample)
            || req.query.limit !== undefined && (typeof req.query.limit !== 'string' || !/^[1-9]\d{0,2}$/.test(req.query.limit))) {
          throw new TypeError('Invalid route record query');
        }
        options = listOptions({ ownerId: req.session.username, sessionId: req.query.sessionId,
          limit: req.query.limit === undefined ? 30 : Number(req.query.limit) });
        if (detail) identifier(req.params.turnId, 'turnId', 128);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        return res.status(400).json({ error: error.message });
      }
      const source = req.query.sample === 'true' ? 'sample' : 'telemetry';
      try {
        if (detail) {
          const record = source === 'sample'
            ? samples.find(item => item.turnId === req.params.turnId) || null
            : await store.get(req.params.turnId, { ownerId: options.ownerId });
          if (!record || options.sessionId !== undefined && record.sessionId !== options.sessionId) {
            return res.status(404).json({ error: 'Route record not found' });
          }
          return res.json({ source, record });
        }
        const records = source === 'sample'
          ? samples.filter(item => options.sessionId === undefined || item.sessionId === options.sessionId)
            .slice().sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)
              || b.turnId.localeCompare(a.turnId)).slice(0, options.limit)
          : await store.list(options);
        return res.json({ source, records });
      } catch {
        onError({ code: 'route_record_read_failed' });
        return res.status(503).json({ error: 'Route records unavailable' });
      }
    };
  }

  function golden(write) {
    return async (req, res) => {
      if (Object.keys(req.query).length) return res.status(400).json({ error: 'Invalid golden query' });
      if (!goldenStore) return res.status(503).json({ error: 'Golden summary unavailable' });
      try {
        const options = { ownerId: req.session.username };
        const summary = write ? await goldenStore.publish(req.body, options) : await goldenStore.latest(options);
        return res.json({ source: 'telemetry', summary });
      } catch (error) {
        if (write && error instanceof TypeError) return res.status(400).json({ error: 'Invalid golden evidence' });
        onError({ code: 'golden_summary_unavailable' });
        return res.status(503).json({ error: 'Golden summary unavailable' });
      }
    };
  }

  router.get('/golden', golden(false));
  router.post('/golden', golden(true));
  router.get('/', read(false));
  router.get('/:turnId', read(true));
  return router;
}

module.exports = { createRouteRecordRouter };
