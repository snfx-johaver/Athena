'use strict';

const express = require('express');
const { createHash } = require('node:crypto');
const { entryContent } = require('./readerRich');
const { bookContent, validAnchor } = require('./readerLibrary');
const editions = require('./readerEditions');
const { withReaderReceipt } = require('./readerReceipt');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const colors = ['yellow', 'green', 'blue', 'pink', 'purple', 'orange'];
const failure = (status, message) => Object.assign(new Error(message), { status });
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function safeAnnotation(row, content) {
  const safe = { ...row };
  delete safe.creation_hash;
  delete safe.deleted_at;
  return { ...safe, anchor_stale: !!row.anchor && (!content || !validAnchor(row.anchor, content)) };
}

function normalize(input) {
  if (!object(input) || !uuid.test(input.id) || !['bookmark', 'highlight', 'note'].includes(input.kind)
      || typeof input.body !== 'string' || input.body.length > 5000
      || typeof input.quote !== 'string' || input.quote.length > 10000
      || !colors.includes(input.color) || !object(input.anchor)
      || typeof input.anchor.paragraph_id !== 'string' || !Number.isInteger(input.anchor.start)
      || !Number.isInteger(input.anchor.end) || typeof input.anchor.content_revision !== 'string'
      || Object.keys(input).some(key => !['id', 'kind', 'body', 'quote', 'color', 'anchor'].includes(key))
      || Object.keys(input.anchor).some(key => !['paragraph_id', 'start', 'end', 'content_revision'].includes(key))) {
    throw failure(400, 'Invalid story annotation.');
  }
  const anchor = { paragraph_id: input.anchor.paragraph_id, start: input.anchor.start,
    end: input.anchor.end, content_revision: input.anchor.content_revision };
  return { id: input.id.toLowerCase(), kind: input.kind, body: input.body, quote: input.quote, color: input.color, anchor };
}

function checkPassage(annotation, content) {
  if (annotation.anchor.content_revision !== content.revision) throw failure(409, 'Story content changed. Reload before saving.');
  if (!validAnchor(annotation.anchor, content)) throw failure(400, 'Invalid story annotation anchor.');
  const paragraph = content.paragraphs.find(item => item.id === annotation.anchor.paragraph_id);
  const quote = paragraph.text.slice(annotation.anchor.start, annotation.anchor.end);
  if (quote !== annotation.quote || annotation.kind !== 'bookmark' && !quote
      || annotation.kind === 'bookmark' && quote) throw failure(400, 'Story annotation does not match its passage.');
}

function createReaderAnnotationRouter({ getPool, getUser }) {
  const router = express.Router();
  const handle = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(error => {
    console.error('[Reader] Annotation request failed:', error.status ? error.message : 'internal error');
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Annotation request failed.' });
  });
  async function ownedEntry(client, id, userId, lock = false) {
    const result = await client.query(`SELECT e.id, e.content, e.full_content, e.content_rich, e.full_content_rich, f.fulltext_policy
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
      WHERE e.id = $1 AND f.user_id = $2${lock ? ' FOR UPDATE OF e' : ''}`, [id, userId]);
    if (!result.rows.length) throw failure(404, 'Entry not found.');
    return result.rows[0];
  }
  router.get('/entries/:id/annotations', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid story.');
    const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
    if (!Number.isInteger(offset) || offset < 0 || offset > 1000000) throw failure(400, 'Invalid annotation page.');
    const user = await getUser(req.session);
    const entry = await ownedEntry(getPool(), req.params.id, user.id);
    const result = await getPool().query(`SELECT id, entry_id, kind, body, quote, color, anchor, revision, created_at
      FROM reader_story_annotations WHERE entry_id = $1 AND deleted_at IS NULL
      ORDER BY created_at DESC, id DESC LIMIT 201 OFFSET $2`, [entry.id, offset]);
    res.json({ annotations: result.rows.slice(0, 200).map(row => safeAnnotation(row, entryContent(entry))),
      next_offset: result.rows.length > 200 ? offset + 200 : null });
  }));
  router.post('/entries/:id/annotations', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid story.');
    const input = normalize(req.body);
    const user = await getUser(req.session);
    const fingerprint = createHash('sha256').update(JSON.stringify([req.params.id.toLowerCase(), input])).digest('hex');
    const result = await editions.transaction(getPool(), user.id, async client => {
      const entry = await ownedEntry(client, req.params.id, user.id, true);
      const existing = await client.query(`SELECT n.* FROM reader_story_annotations n
        JOIN reader_entries e ON e.id = n.entry_id JOIN reader_feeds f ON f.id = e.feed_id
        WHERE n.id = $1 AND f.user_id = $2`, [input.id, user.id]);
      if (existing.rows.length) {
        if (existing.rows[0].deleted_at) throw failure(409, 'Story annotation was deleted.');
        if (existing.rows[0].entry_id !== entry.id || existing.rows[0].creation_hash !== fingerprint) {
          throw failure(409, 'Story annotation ID is already in use.');
        }
        return { row: existing.rows[0], content: entryContent(entry), created: false };
      }
      const content = entryContent(entry);
      checkPassage(input, content);
      const inserted = await client.query(`INSERT INTO reader_story_annotations
        (id, entry_id, kind, body, quote, color, anchor, creation_hash)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8) ON CONFLICT (id) DO NOTHING RETURNING *`,
      [input.id, entry.id, input.kind, input.body, input.quote, input.color, JSON.stringify(input.anchor), fingerprint]);
      if (!inserted.rows.length) throw failure(409, 'Story annotation ID is already in use.');
      return { row: inserted.rows[0], content, created: true };
    });
    res.status(result.created ? 201 : 200).json(safeAnnotation(result.row, result.content));
  }));
  router.get('/entries/:id/annotations/:annotationId', handle(async (req, res) => {
    if (!uuid.test(req.params.id) || !uuid.test(req.params.annotationId)) throw failure(400, 'Invalid story annotation.');
    const user = await getUser(req.session);
    const entry = await ownedEntry(getPool(), req.params.id, user.id);
    const result = await getPool().query(`SELECT id, entry_id, kind, body, quote, color, anchor, revision, created_at
      FROM reader_story_annotations WHERE id = $1 AND entry_id = $2 AND deleted_at IS NULL`, [req.params.annotationId, entry.id]);
    if (!result.rows.length) throw failure(404, 'Story annotation not found.');
    res.json(safeAnnotation(result.rows[0], entryContent(entry)));
  }));
  router.patch('/entries/:id/annotations/:annotationId', handle(async (req, res) => {
    const { revision, body, color } = req.body || {};
    if (!uuid.test(req.params.id) || !uuid.test(req.params.annotationId) || !object(req.body)
        || !Number.isInteger(revision) || revision < 0 || revision >= 2147483647
        || body === undefined && color === undefined || body !== undefined && (typeof body !== 'string' || body.length > 5000)
        || color !== undefined && !colors.includes(color)
        || Object.keys(req.body).some(key => !['revision', 'body', 'color'].includes(key))) {
      throw failure(400, 'Invalid annotation update.');
    }
    const user = await getUser(req.session);
    const result = await withReaderReceipt({ pool: getPool(), userId: user.id, req }, async client => {
      const entry = await ownedEntry(client, req.params.id, user.id, true);
      const current = await client.query('SELECT * FROM reader_story_annotations WHERE id = $1 AND entry_id = $2 AND deleted_at IS NULL',
        [req.params.annotationId, entry.id]);
      if (!current.rows.length) throw failure(404, 'Story annotation not found.');
      const saved = await client.query(`UPDATE reader_story_annotations SET body = COALESCE($4, body),
        color = COALESCE($5, color), revision = revision + 1
        WHERE id = $1 AND entry_id = $2 AND revision = $3 AND deleted_at IS NULL RETURNING *`,
      [req.params.annotationId, entry.id, revision, body ?? null, color ?? null]);
      if (!saved.rows.length) throw failure(409, 'Story annotation changed on another device.');
      return { status: 200, body: safeAnnotation(saved.rows[0], entryContent(entry)) };
    });
    res.status(result.status).json(result.body);
  }));
  router.delete('/entries/:id/annotations/:annotationId', handle(async (req, res) => {
    if (!uuid.test(req.params.id) || !uuid.test(req.params.annotationId)
        || !Number.isInteger(req.body?.revision) || req.body.revision < 0) throw failure(400, 'Invalid annotation deletion.');
    const user = await getUser(req.session);
    const result = await withReaderReceipt({ pool: getPool(), userId: user.id, req }, async client => {
      const entry = await ownedEntry(client, req.params.id, user.id, true);
      const existing = await client.query('SELECT id FROM reader_story_annotations WHERE id = $1 AND entry_id = $2 AND deleted_at IS NULL',
        [req.params.annotationId, entry.id]);
      if (!existing.rows.length) throw failure(404, 'Story annotation not found.');
      const deleted = await client.query(`UPDATE reader_story_annotations SET deleted_at = NOW(), revision = revision + 1
        WHERE id = $1 AND entry_id = $2 AND revision = $3 AND deleted_at IS NULL RETURNING id`,
        [req.params.annotationId, entry.id, req.body.revision]);
      if (!deleted.rows.length) throw failure(409, 'Story annotation changed on another device.');
      return { status: 200, body: deleted.rows[0] };
    });
    res.status(result.status).json(result.body);
  }));

  async function commonplace(req, userId) {
    const search = req.query.search ?? '';
    const source = req.query.source ?? '';
    const kind = req.query.kind ?? '';
    const sourceId = req.query.source_id ?? '';
    const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
    const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
    if (typeof search !== 'string' || search.length > 200 || !['', 'story', 'book'].includes(source)
        || !['', 'bookmark', 'highlight', 'note'].includes(kind)
        || typeof sourceId !== 'string' || sourceId !== '' && !uuid.test(sourceId)
        || !Number.isInteger(limit) || limit < 1 || limit > 100
        || !Number.isInteger(offset) || offset < 0 || offset > 1000000) throw failure(400, 'Invalid Commonplace query.');
    const result = await getPool().query(`WITH notes AS (
      SELECT 'story'::text AS source, n.id, e.id AS source_id, e.title, f.title AS source_title, e.url,
        NULL::integer AS chapter, NULL::text AS chapter_title, NULL::real AS progress, n.kind, n.body, n.quote, n.color, n.anchor, n.revision, n.created_at,
        e.content, e.full_content, e.content_rich, e.full_content_rich, f.fulltext_policy, NULL::jsonb AS chapter_data
      FROM reader_story_annotations n JOIN reader_entries e ON e.id = n.entry_id
      JOIN reader_feeds f ON f.id = e.feed_id WHERE f.user_id = $1 AND n.deleted_at IS NULL
      UNION ALL
      SELECT 'book', n.id, b.id, b.title, ''::text, ''::text, n.chapter, b.chapters -> n.chapter ->> 'title', n.progress,
        n.annotation_kind, n.body, n.quote, ''::text, n.anchor, n.revision, n.created_at,
        ''::text, ''::text, NULL::jsonb, NULL::jsonb, NULL::text, b.chapters -> n.chapter
      FROM reader_book_notes n JOIN reader_books b ON b.id = n.book_id WHERE b.user_id = $1
    ) SELECT * FROM notes WHERE ($2 = '' OR position(lower($2) in lower(title || ' ' || source_title || ' ' || body || ' ' || quote)) > 0)
      AND ($3 = '' OR source = $3) AND ($4 = '' OR kind = $4)
      AND ($5 = '' OR source_id::text = lower($5))
      ORDER BY created_at DESC, id DESC, source LIMIT $6 OFFSET $7`, [userId, search, source, kind, sourceId, limit + 1, offset]);
    const hasMore = result.rows.length > limit;
    const items = result.rows.slice(0, limit).map(row => {
      const { content, full_content, content_rich, full_content_rich, fulltext_policy, chapter_data, ...safe } = row;
      const current = row.source === 'story'
        ? entryContent({ id: row.source_id, content, full_content, content_rich, full_content_rich, fulltext_policy })
        : chapter_data ? bookContent(chapter_data) : null;
      return safeAnnotation(safe, current);
    });
    return { items, next_offset: hasMore ? offset + limit : null };
  }
  router.get('/commonplace', handle(async (req, res) => {
    const user = await getUser(req.session);
    res.json(await commonplace(req, user.id));
  }));
  router.get('/commonplace/export', handle(async (req, res) => {
    if (!['json', 'markdown'].includes(req.query.format)) throw failure(400, 'Choose json or markdown export.');
    const user = await getUser(req.session);
    const items = [];
    let offset = 0, bytes = 0;
    do {
      const page = await commonplace({ query: { search: req.query.search, source: req.query.source,
        kind: req.query.kind, source_id: req.query.source_id, limit: 100, offset } }, user.id);
      for (const item of page.items) {
        items.push(item);
        bytes += Buffer.byteLength(JSON.stringify(item));
      }
      if (items.length > 2000 || bytes > 8 * 1024 * 1024) throw failure(413, 'Commonplace export is too large; narrow the search.');
      offset = page.next_offset;
    } while (offset !== null);
    if (req.query.format === 'json') return res.attachment('commonplace.json').type('application/json').send(JSON.stringify({ items }, null, 2));
    const escape = value => String(value || '').replace(/[\\`*_{}\[\]<>]/g, '\\$&');
    const lines = items.map(item => [
      `## ${escape(item.title)}`, `${item.source}${item.chapter === null ? '' : ` · chapter ${item.chapter + 1}${item.chapter_title ? `: ${escape(item.chapter_title)}` : ''}`}`,
      item.source_title ? `Source: ${escape(item.source_title)}` : '', item.url ? `URL: ${escape(item.url)}` : '',
      item.anchor_stale ? 'Anchor: stale' : '', item.quote ? item.quote.split(/\r?\n/).map(line => `> ${escape(line)}`).join('\n') : '',
      item.body ? escape(item.body) : '', `ID: ${item.id}`, `Source ID: ${item.source_id}`,
      item.anchor ? `Anchor: \`${JSON.stringify(item.anchor).replace(/`/g, '\\`')}\`` : '', '',
    ].filter(Boolean).join('\n\n'));
    res.attachment('commonplace.md').type('text/markdown').send(`# Commonplace\n\n${lines.join('\n\n')}\n`);
  }));
  return router;
}

module.exports = { createReaderAnnotationRouter };
