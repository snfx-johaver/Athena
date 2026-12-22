'use strict';

const express = require('express');
const editions = require('./readerEditions');
const { createReaderBulkRouter } = require('./readerBulk');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const failure = (status, message) => Object.assign(new Error(message), { status });
const actions = new Set(['keep', 'block', 'mute']);

function validRules(rules) {
  return Array.isArray(rules) && rules.length <= 50 && rules.every(rule =>
    rule && typeof rule === 'object' && !Array.isArray(rule)
    && Object.keys(rule).length === 2 && actions.has(rule.action)
    && typeof rule.term === 'string' && rule.term === rule.term.trim()
    && rule.term.length > 0 && rule.term.length <= 100);
}

function evaluateRules(rules, entry) {
  if (!validRules(rules)) throw new Error('Stored source rules are invalid.');
  const text = `${entry.title || ''}\n${entry.content || ''}`.slice(0, 20000).toLowerCase();
  const matches = new Set(rules.filter(rule => text.includes(rule.term.toLowerCase())).map(rule => rule.action));
  return matches.has('keep') ? 'normal' : matches.has('block') ? 'blocked' : matches.has('mute') ? 'muted' : 'normal';
}

function createReaderSourceRouter({ getPool, getUser }) {
  const router = express.Router();
  router.use(createReaderBulkRouter({ getPool, getUser }));
  const handle = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(error => {
    console.error('[Reader] Source settings failed:', error.status ? error.message : 'internal error');
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Reader source settings failed.' });
  });
  router.patch('/view-layout', handle(async (req, res) => {
    const { revision, key, list, reader } = req.body || {};
    const viewId = typeof key === 'string' && key.startsWith('view:') ? key.slice(5) : '';
    const feedId = typeof key === 'string' && key.startsWith('feed:') ? key.slice(5) : '';
    const folder = typeof key === 'string' && key.startsWith('folder:') ? key.slice(7) : null;
    if (!Number.isInteger(revision) || revision < 0 || revision >= 2147483647
        || !['all', 'saved'].includes(key) && !uuid.test(viewId) && !uuid.test(feedId)
          && !(folder !== null && folder.length <= 80 && folder === folder.trim())
        || !['list', 'cards'].includes(list) || !['beside', 'paged', 'full'].includes(reader)) {
      throw failure(400, 'Invalid view layout.');
    }
    const user = await getUser(req.session);
    const result = await editions.transaction(getPool(), user.id, async client => {
      const views = await client.query('SELECT id FROM reader_saved_views WHERE user_id = $1', [user.id]);
      const ids = new Set(views.rows.map(row => row.id));
      const feeds = await client.query("SELECT id, folder FROM reader_feeds WHERE user_id = $1 AND source_type = 'feed'", [user.id]);
      const feedIds = new Set(feeds.rows.map(row => row.id));
      const folders = new Set(feeds.rows.map(row => row.folder));
      if (viewId && !ids.has(viewId.toLowerCase())) throw failure(404, 'Saved view not found.');
      if (feedId && !feedIds.has(feedId.toLowerCase())) throw failure(404, 'Source not found.');
      if (folder !== null && !folders.has(folder)) throw failure(404, 'Folder not found.');
      await client.query('INSERT INTO reader_preferences (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [user.id]);
      const current = await client.query('SELECT preferences, revision FROM reader_preferences WHERE user_id = $1', [user.id]);
      if (current.rows[0].revision !== revision) throw failure(409, 'Reader preferences changed on another device.');
      const stored = current.rows[0].preferences.view_layouts;
      const layouts = Object.fromEntries(Object.entries(stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {})
        .filter(([name]) => name === 'all' || name === 'saved' || name.startsWith('view:') && ids.has(name.slice(5))
          || name.startsWith('feed:') && feedIds.has(name.slice(5))
          || name.startsWith('folder:') && folders.has(name.slice(7))));
      layouts[viewId ? 'view:' + viewId.toLowerCase() : feedId ? 'feed:' + feedId.toLowerCase() : key] = { list, reader };
      const updated = await client.query(`UPDATE reader_preferences SET preferences = jsonb_set(preferences, '{view_layouts}', $3::jsonb),
        revision = revision + 1 WHERE user_id = $1 AND revision = $2 RETURNING revision`, [user.id, revision, JSON.stringify(layouts)]);
      if (!updated.rows.length) throw failure(409, 'Reader preferences changed on another device.');
      return { layouts, revision: updated.rows[0].revision };
    });
    res.json(result);
  }));
  router.get('/source-settings/:id', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid source.');
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT id, title, publisher_title, title_override, source_color, source_rules,
      source_revision, rules_blocked, rules_muted, last_attempt_at, last_error, auto_refresh, folder
      FROM reader_feeds WHERE id = $1 AND user_id = $2 AND source_type = 'feed'`, [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Source not found.');
    res.json(result.rows[0]);
  }));
  router.patch('/source-settings/:id', handle(async (req, res) => {
    const body = req.body;
    if (!uuid.test(req.params.id) || !body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).some(key => !['revision', 'title', 'color', 'rules'].includes(key))
        || !Number.isInteger(body.revision) || body.revision < 0 || body.revision >= 2147483647
        || !['title', 'color', 'rules'].some(key => Object.hasOwn(body, key))
        || Object.hasOwn(body, 'title') && body.title !== null && (typeof body.title !== 'string'
          || body.title !== body.title.trim() || !body.title || body.title.length > 200)
        || Object.hasOwn(body, 'color') && (typeof body.color !== 'string' || !/^(?:|#[0-9a-fA-F]{6})$/.test(body.color))
        || Object.hasOwn(body, 'rules') && !validRules(body.rules)) throw failure(400, 'Invalid source settings.');
    const user = await getUser(req.session);
    const updated = await editions.transaction(getPool(), user.id, async client => {
      const current = await client.query(`SELECT source_revision FROM reader_feeds
        WHERE id = $1 AND user_id = $2 AND source_type = 'feed'`, [req.params.id, user.id]);
      if (!current.rows.length) throw failure(404, 'Source not found.');
      if (current.rows[0].source_revision !== body.revision) throw failure(409, 'Source settings changed on another device.');
      const result = await client.query(`UPDATE reader_feeds SET
        title_override = CASE WHEN $3::boolean THEN $4::text ELSE title_override END,
        title = CASE WHEN $3::boolean THEN COALESCE($4::text, publisher_title) ELSE title END,
        source_color = COALESCE($5::text, source_color), source_rules = COALESCE($6::jsonb, source_rules),
        source_revision = source_revision + 1
        WHERE id = $1 AND user_id = $2 RETURNING id, title, publisher_title, title_override,
          source_color, source_rules, source_revision, rules_blocked, rules_muted, last_attempt_at, last_error, auto_refresh, folder`,
      [req.params.id, user.id, Object.hasOwn(body, 'title'), body.title ?? null,
        body.color ?? null, body.rules === undefined ? null : JSON.stringify(body.rules)]);
      return result.rows[0];
    });
    res.json(updated);
  }));
  return router;
}

module.exports = { createReaderSourceRouter, evaluateRules, validRules };
