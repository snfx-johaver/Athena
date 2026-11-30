'use strict';

const express = require('express');
const framework = require('./boardFramework');
const markdown = require('./frostMarkdown');

function createBoardFrameworkRouter({ store, requirePublisher, requireAuth, verifyCsrf,
  writeLimiter, normaliseBoard, indexBoard, audit, logger, boardEnabled = () => true }) {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store, private');
    res.set('Vary', 'Cookie');
    next();
  });
  function route(handler) {
    return async (req, res) => {
      try { await handler(req, res); } catch (error) {
        logger.error('app', 'Board framework request failed', { message: error.message }, req.ip);
        res.status(500).json({ error: 'Board framework request failed' });
      }
    };
  }
  function validate(res, fn) {
    try { return fn(); } catch (error) {
      res.status(400).json({ error: error.message });
      return null;
    }
  }

  router.post('/publish', writeLimiter, requirePublisher, route(async (req, res) => {
    const payload = validate(res, () => framework.publication(req.body));
    if (!payload) return;
    const roles = await store.agents({ includeHidden: true });
    if (!roles.some(role => role.key === payload.agent_key)) {
      return res.status(400).json({ error: 'Register the role before publishing' });
    }
    const result = normaliseBoard(payload, new Set(roles.map(role => role.key)));
    if (result.error) return res.status(400).json({ error: result.error });
    result.board.visibility = req.body.visibility || 'private';
    const saved = await store.upsertBoard(result.board);
    audit('frost-ingest', 'boards.publish', { slug: saved.slug, publisher: payload.metadata.publisher.id }, req.ip);
    try { await indexBoard(saved.slug); } catch (error) {
      logger.error('app', 'Board indexing failed after publication', { slug: saved.slug, message: error.message }, req.ip);
      return res.status(202).json({ board: saved, warning: 'Stored, but search indexing failed' });
    }
    res.json({ board: saved });
  }));

  router.post('/roles', writeLimiter, requirePublisher, route(async (req, res) => {
    const config = validate(res, () => framework.role(req.body));
    if (!config) return;
    const saved = await store.registerRole(config);
    audit('frost-ingest', 'boards.role.register', { key: saved.key }, req.ip);
    res.json({ role: saved });
  }));

  router.get('/:slug/history', requireAuth, route(async (req, res) => {
    const board = await store.getBoard(req.params.slug);
    if (!board || !boardEnabled(board)) return res.status(404).json({ error: 'Board not found' });
    // Even a public current report may have private historical sources. History
    // stays behind the same session boundary as the private Boards catalogue.
    const publications = await store.publications(board.slug);
    const curator = require('./curatorPulse');
    if (board.agent_key === 'curator' && board.slug === curator.SLUG) {
      for (const slug of curator.RETIRED) {
        const older = await store.getBoard(slug);
        if (!older || older.agent_key !== 'curator') continue;
        const history = await store.publications(slug);
        publications.push(...(history.length ? history : [{
          id: 'retained:' + slug, received_at: older.updated_at, snapshot: older,
        }]).map(entry => ({ ...entry, origin: older.title || slug })));
      }
      publications.sort((a, b) => Date.parse(b.received_at) - Date.parse(a.received_at));
    }
    res.json({ publications: publications.filter(entry => boardEnabled(entry.snapshot)).map(entry => ({
      id: entry.id, received_at: entry.received_at,
      origin: entry.origin || '',
      published_at: entry.snapshot.published_at,
      title: entry.snapshot.title, summary: entry.snapshot.summary,
      publisher: entry.snapshot.metadata?.publisher || entry.snapshot.metadata?.producer || '',
      body_html: markdown.render(entry.snapshot.body_md || ''),
    })) });
  }));

  router.get('/admin/config', requireAuth, route(async (_req, res) => {
    res.json({ roles: await store.agents({ includeHidden: true }), boards: (await store.listBoards({ limit: 500 })).filter(boardEnabled),
      settings: await store.boardSettings() });
  }));

  router.get('/:slug', requireAuth, route(async (req, res) => {
    const board = await store.getBoard(req.params.slug);
    if (!board || !boardEnabled(board)) return res.status(404).json({ error: 'Board not found' });
    res.json({ board });
  }));

  router.put('/admin/settings', requireAuth, verifyCsrf, route(async (req, res) => {
    const label = req.body?.role_label;
    if (typeof label !== 'string' || !label.trim() || label.length > 80) {
      return res.status(400).json({ error: 'role_label must contain 1-80 characters' });
    }
    const settings = await store.setBoardSettings({ role_label: label.trim() });
    audit(req.session.username, 'boards.settings', settings, req.ip);
    res.json({ settings });
  }));

  router.put('/admin/roles/:key', requireAuth, verifyCsrf, route(async (req, res) => {
    if (!framework.ID.test(req.params.key)) return res.status(400).json({ error: 'Invalid role id' });
    const overrides = validate(res, () => framework.presentation(req.body, 'role'));
    if (!overrides) return;
    const saved = await store.setRolePresentation(req.params.key, overrides);
    if (!saved) return res.status(404).json({ error: 'Role not found' });
    audit(req.session.username, 'boards.role.presentation', { key: saved.key }, req.ip);
    res.json({ role: saved });
  }));

  router.post('/admin/roles', requireAuth, verifyCsrf, route(async (req, res) => {
    const config = validate(res, () => framework.role(req.body));
    if (!config) return;
    const saved = await store.registerRole(config);
    audit(req.session.username, 'boards.role.register', { key: saved.key }, req.ip);
    res.json({ role: saved });
  }));

  router.put('/admin/boards/:slug', requireAuth, verifyCsrf, route(async (req, res) => {
    const overrides = validate(res, () => {
      if (!req.body || !Number.isInteger(req.body.history_limit) || req.body.history_limit < 1 || req.body.history_limit > 100) {
        throw new Error('history_limit must be an integer between 1 and 100');
      }
      return framework.presentation(req.body.presentation, 'board');
    });
    if (!overrides) return;
    const saved = await store.setBoardPresentation(req.params.slug, overrides, req.body.history_limit);
    if (!saved) return res.status(404).json({ error: 'Board not found' });
    audit(req.session.username, 'boards.presentation', { slug: saved.slug }, req.ip);
    try { await indexBoard(saved.slug); } catch (error) {
      logger.error('app', 'Board indexing failed after presentation update', { message: error.message }, req.ip);
      return res.status(202).json({ board: saved, warning: 'Saved, but search indexing failed' });
    }
    res.json({ board: saved });
  }));
  return router;
}

module.exports = { createBoardFrameworkRouter };
