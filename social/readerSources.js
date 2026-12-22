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
