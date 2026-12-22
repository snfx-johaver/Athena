'use strict';

const express = require('express');
const { lookup } = require('node:dns/promises');
const { isIP } = require('node:net');
const { createHash, randomUUID } = require('node:crypto');
const { Agent } = require('undici');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const sanitize = require('sanitize-html');
const { convert } = require('html-to-text');
const rateLimit = require('express-rate-limit');
const { MAX_SOURCE_CHARS } = require('../lib/writingAssistant');
const { MAX_ARCHIVE_BYTES, parseEpub } = require('./readerEpub');
const { normalizeBrowserTaskUrl, isPrivateIp } = require('../lib/browserTaskUrl');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 100;
const MAX_OPML_BYTES = 256 * 1024;
const MAX_OPML_FEEDS = 100;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false });
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const text = (value, limit) => convert(sanitize(typeof value === 'string' ? value : String(value?.['#text'] || ''),
  { allowedTags: [], allowedAttributes: {} }), { wordwrap: false }).trim().slice(0, limit);
const failure = (status, message) => Object.assign(new Error(message), { status });

function publicUrl(value, base) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value, base);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

function parseFeed(raw, base) {
  let title, items;
  if (raw.trimStart().startsWith('{')) {
    let json;
    try { json = JSON.parse(raw); } catch { throw failure(422, 'This is not a valid JSON feed.'); }
    if (!String(json.version || '').startsWith('https://jsonfeed.org/version/') || !Array.isArray(json.items)) {
      throw failure(422, 'This is not a supported feed.');
    }
    title = json.title;
    items = json.items.filter(item => item && typeof item === 'object' && !Array.isArray(item)).map(item => ({
      key: item.id, title: item.title, url: item.url || item.external_url,
      content: item.content_text || item.content_html || item.summary, date: item.date_published,
    }));
  } else {
    if (/<!DOCTYPE|<!ENTITY/i.test(raw) || XMLValidator.validate(raw) !== true) {
      throw failure(422, 'This is not a valid feed.');
    }
    const parsed = parser.parse(raw);
    if (parsed.rss?.channel || parsed.RDF?.channel) {
      const channel = parsed.rss?.channel || parsed.RDF.channel;
      title = channel.title;
      items = list(channel.item || parsed.RDF?.item).map(item => ({
        key: item.guid?.['#text'] || item.guid || item.link, title: item.title,
        url: item.link, content: item.encoded || item.description, date: item.pubDate,
      }));
    } else if (parsed.feed) {
      title = parsed.feed.title;
      items = list(parsed.feed.entry).map(item => ({
        key: item.id, title: item.title,
        url: list(item.link).find(link => !link['@_rel'] || link['@_rel'] === 'alternate')?.['@_href'],
        content: item.content || item.summary, date: item.published || item.updated,
      }));
    } else throw failure(422, 'Only RSS, Atom and JSON feeds are supported.');
  }
  const entries = items.slice(0, MAX_ENTRIES).map(item => {
    const url = publicUrl(item.url, base);
    const name = text(item.title, 500) || 'Untitled';
    const content = text(item.content, 50000);
    const key = text(item.key, 2000) || url || createHash('sha256').update(name + '\n' + content).digest('hex');
    const date = Date.parse(item.date);
    return { key, title: name, url, content, published: Number.isFinite(date) ? new Date(date).toISOString() : null };
  });
  return { title: text(title, 500) || new URL(base).hostname, entries };
}

function parseOpml(raw) {
  if (typeof raw !== 'string') throw failure(400, 'Provide an OPML file.');
  if (Buffer.byteLength(raw, 'utf8') > MAX_OPML_BYTES) {
    throw failure(400, 'OPML file is too large.');
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(raw) || XMLValidator.validate(raw) !== true) {
    throw failure(422, 'This is not a valid OPML file.');
  }
  const parsed = parser.parse(raw);
  if (!parsed.opml?.body) throw failure(422, 'This is not a valid OPML file.');
  const feeds = [];
  const seen = new Set();
  function visit(outlines, folder = '', depth = 0) {
    if (depth > 20) throw failure(422, 'OPML folders are nested too deeply.');
    for (const outline of list(outlines)) {
      if (!outline || typeof outline !== 'object') continue;
      const url = outline['@_xmlUrl'] || outline['@_xmlurl'];
      if (url) {
        const valid = publicUrl(url);
        if (!valid) throw failure(422, 'OPML contains an invalid feed URL.');
        if (!seen.has(valid)) {
          seen.add(valid);
          feeds.push({ url: valid, folder });
          if (feeds.length > MAX_OPML_FEEDS) throw failure(422, 'OPML contains too many feeds.');
        }
      }
      const nextFolder = url ? folder : text(outline['@_title'] || outline['@_text'], 80) || folder;
      visit(outline.outline, nextFolder, depth + 1);
    }
  }
  visit(parsed.opml.body.outline);
  return feeds;
}

function exportOpml(feeds) {
  const escape = value => String(value).replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
  const groups = new Map();
  for (const feed of feeds) {
    const folder = feed.folder || '';
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder).push(feed);
  }
  const body = [...groups].map(([folder, items]) => {
    const lines = items.map(feed =>
      `      <outline text="${escape(feed.title)}" type="rss" xmlUrl="${escape(feed.url)}"/>`).join('\n');
    return folder ? `    <outline text="${escape(folder)}">\n${lines}\n    </outline>` : lines;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0"><head><title>Reader feeds</title></head><body>\n${body}\n</body></opml>\n`;
}

async function fetchFeed(raw, { resolve = lookup, fetchImpl = globalThis.fetch, signal } = {}) {
  let url;
  try { url = normalizeBrowserTaskUrl(raw); } catch { throw failure(400, 'Enter a public HTTP or HTTPS feed URL.'); }
  if (!url) throw failure(400, 'Enter a feed URL.');
  const timeout = signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
  for (let redirects = 0; redirects <= 3; redirects++) {
    timeout.throwIfAborted();
    const target = new URL(url);
    if (target.port && !['80', '443'].includes(target.port)) throw failure(400, 'Feed URL uses an unsupported port.');
    const host = target.hostname.replace(/^\[|\]$/g, '');
    const addresses = isIP(host) ? [{ address: host, family: isIP(host) }]
      : await Promise.race([resolve(host, { all: true }), new Promise((_, reject) => {
        timeout.addEventListener('abort', () => reject(failure(504, 'Feed request timed out.')), { once: true });
      })]);
    if (!addresses.length || addresses.some(row => !isIP(row.address) || isPrivateIp(row.address))) {
      throw failure(400, 'Feed addresses must be public.');
    }
    const dispatcher = new Agent({ connect: { lookup(name, options, callback) {
      if (name.toLowerCase() !== host.toLowerCase()) return callback(new Error('feed_host_changed'));
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    } } });
    try {
      const response = await fetchImpl(url, { signal: timeout, redirect: 'manual', dispatcher,
        headers: { Accept: 'application/atom+xml, application/rss+xml, application/feed+json, application/xml, text/xml, application/json' } });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location || redirects === 3) throw failure(502, 'Feed redirected too many times.');
        try { url = normalizeBrowserTaskUrl(new URL(location, url).href); }
        catch { throw failure(400, 'Feed redirected to an invalid address.'); }
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw failure(502, `Feed returned HTTP ${response.status}.`);
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > MAX_BYTES) throw failure(413, 'Feed is too large.');
        chunks.push(chunk);
      }
      return { url, ...parseFeed(Buffer.concat(chunks).toString('utf8'), url) };
    } finally { await dispatcher.close(); }
  }
  throw failure(502, 'Feed could not be fetched.');
}

async function saveFeed(pool, userId, feed, { feedId, folder = '', active = () => true } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (!active()) throw new Error('Reader refresh stopped.');
    const result = feedId
      ? await client.query(`UPDATE reader_feeds SET title = $3, updated_at = NOW(), last_error = ''
          WHERE id = $1 AND user_id = $2 RETURNING id`, [feedId, userId, feed.title])
      : await client.query(`INSERT INTO reader_feeds (user_id, url, title, folder) VALUES ($1, $2, $3, $4)
          ON CONFLICT (user_id, url) DO UPDATE SET title = EXCLUDED.title, updated_at = NOW(), last_error = '' RETURNING id`,
      [userId, feed.url, feed.title, folder]);
    if (!result.rows.length) throw failure(404, 'Feed not found.');
    for (const entry of feed.entries) {
      if (!active()) throw new Error('Reader refresh stopped.');
      await client.query(`INSERT INTO reader_entries (feed_id, entry_key, title, url, content, published_at)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (feed_id, entry_key)
        DO UPDATE SET title = EXCLUDED.title, url = EXCLUDED.url, content = EXCLUDED.content, published_at = EXCLUDED.published_at`,
      [result.rows[0].id, entry.key, entry.title, entry.url, entry.content, entry.published]);
    }
    if (!active()) throw new Error('Reader refresh stopped.');
    await client.query('COMMIT');
    return result.rows[0].id;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

function createReaderRouter({ getPool, getUser, fetcher = fetchFeed, getAi = () => null,
  getRefreshStatus = () => ({ available: false, error: 'Reader automatic refresh is not running.' }) }) {
  const router = express.Router();
  const aiLimiter = rateLimit({
    windowMs: 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many Reader AI requests; try again shortly.' },
  });
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    next();
  });
  const handle = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(error => {
    console.error('[Reader] Request failed:', error.status ? error.message : 'internal error');
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Reader request failed.' });
  });
  router.get('/feeds', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query('SELECT id, url, title, folder, auto_refresh, last_attempt_at, last_error, updated_at FROM reader_feeds WHERE user_id = $1 ORDER BY folder, title', [user.id]);
    res.json({ feeds: result.rows, refresh: getRefreshStatus() });
  }));
  router.get('/entries', handle(async (req, res) => {
    const user = await getUser(req.session);
    const search = req.query.search;
    if (search !== undefined && (typeof search !== 'string' || search.length > 200)) throw failure(400, 'Invalid search.');
    const result = await getPool().query(`SELECT e.id, e.title, e.url, e.content, e.published_at, e.is_read, e.is_saved, e.progress, e.revision,
        f.title AS feed_title, f.folder, f.url AS feed_url
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
      WHERE f.user_id = $1 AND ($2 = '' OR position(lower($2) in lower(e.title || ' ' || e.content)) > 0)
      ORDER BY e.published_at DESC NULLS LAST, e.created_at DESC LIMIT 200`, [user.id, search || '']);
    res.json({ entries: result.rows });
  }));
  async function snapshotEdition(userId, replace) {
    await getPool().query(`INSERT INTO reader_editions (user_id, edition_date, entry_ids)
      SELECT $1, (NOW() AT TIME ZONE 'UTC')::date, COALESCE(array_agg(id), ARRAY[]::uuid[])
      FROM (SELECT e.id FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
        WHERE f.user_id = $1 ORDER BY e.published_at DESC NULLS LAST, e.created_at DESC, e.id LIMIT 80) selected
      HAVING COUNT(*) > 0
      ON CONFLICT (user_id, edition_date) DO ${replace ? 'UPDATE SET entry_ids = EXCLUDED.entry_ids' : 'NOTHING'}`, [userId]);
    const result = await getPool().query(`SELECT e.id, e.title, e.url, e.content, e.published_at, e.is_read,
        e.is_saved, e.progress, e.revision, f.title AS feed_title, f.folder, f.url AS feed_url
      FROM reader_editions d CROSS JOIN LATERAL unnest(d.entry_ids) WITH ORDINALITY AS item(id, position)
      JOIN reader_entries e ON e.id = item.id JOIN reader_feeds f ON f.id = e.feed_id
      WHERE d.user_id = $1 AND d.edition_date = (NOW() AT TIME ZONE 'UTC')::date AND f.user_id = $1
      ORDER BY item.position`, [userId]);
    return result.rows;
  }
  async function generateReaderText(source, instruction) {
    const ai = getAi();
    if (!ai) throw failure(503, 'Reader AI is not configured.');
    const characters = Array.from(source);
    if (!source.trim()) throw failure(422, 'This content has no text to process.');
    try {
      const result = await ai.transform({ instruction, source: characters.slice(0, MAX_SOURCE_CHARS).join(''), scope: 'whole' });
      return { text: result.text, model: result.model, truncated: characters.length > MAX_SOURCE_CHARS };
    } catch (error) {
      const mapped = ai.errorResponse(error);
      throw failure(mapped.status, mapped.error);
    }
  }
  router.get('/edition', handle(async (req, res) => {
    const user = await getUser(req.session);
    res.json({ entries: await snapshotEdition(user.id, false) });
  }));
  router.post('/edition/refresh', handle(async (req, res) => {
    const user = await getUser(req.session);
    res.json({ entries: await snapshotEdition(user.id, true) });
  }));
  router.post('/edition/digest', aiLimiter, handle(async (req, res) => {
    const user = await getUser(req.session);
    const edition = await snapshotEdition(user.id, false);
    if (!edition.length) throw failure(422, 'Today’s edition has no stories.');
    const source = edition.slice(0, 10).map(entry => `${entry.title}\n${entry.content}`).join('\n\n');
    res.json({ ...await generateReaderText(source,
      'Write a concise digest of these stories. Identify uncertainty and do not invent facts.'), stories: Math.min(edition.length, 10) });
  }));
  router.post('/entries/:id/ai', aiLimiter, handle(async (req, res) => {
    const languages = { en: 'English', nl: 'Dutch', fr: 'French', de: 'German', es: 'Spanish' };
    const action = req.body?.action;
    if (!uuid.test(req.params.id) || !['summarize', 'translate'].includes(action)
        || action === 'translate' && !Object.hasOwn(languages, req.body?.language)) {
      throw failure(400, 'Invalid Reader AI request.');
    }
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT e.title, e.content FROM reader_entries e
      JOIN reader_feeds f ON f.id = e.feed_id WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Entry not found.');
    const entry = result.rows[0];
    if (!entry.content.trim()) throw failure(422, 'This story does not include text to process.');
    const instruction = action === 'summarize'
      ? 'Summarize this story concisely. Identify uncertainty and do not invent facts.'
      : `Translate this story into ${languages[req.body.language]}. Preserve its meaning.`;
    res.json(await generateReaderText(`${entry.title}\n\n${entry.content}`, instruction));
  }));
  router.get('/opml', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query('SELECT title, url, folder FROM reader_feeds WHERE user_id = $1 ORDER BY folder, title', [user.id]);
    res.type('application/xml').attachment('reader-feeds.opml').send(exportOpml(result.rows));
  }));
  router.post('/opml/parse', handle(async (req, res) => {
    res.json({ feeds: parseOpml(req.body?.opml) });
  }));
  router.get('/books', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT id, title, chapter, progress, revision, updated_at
      FROM reader_books WHERE user_id = $1 ORDER BY updated_at DESC`, [user.id]);
    res.json({ books: result.rows });
  }));
  router.post('/books', handle(async (req, res) => {
    const encoded = req.body?.epub;
    if (typeof encoded !== 'string' || encoded.length > Math.ceil(MAX_ARCHIVE_BYTES / 3) * 4
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
      throw failure(400, 'Upload a valid EPUB file under 3 MiB.');
    }
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded) throw failure(400, 'Upload a valid EPUB file.');
    const user = await getUser(req.session);
    const book = await parseEpub(bytes);
    const result = await getPool().query(`INSERT INTO reader_books (user_id, title, chapters)
      VALUES ($1, $2, $3::jsonb) RETURNING id, title, chapter, progress, revision`,
    [user.id, book.title, JSON.stringify(book.chapters)]);
    res.status(201).json(result.rows[0]);
  }));
  router.get('/books/:id', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid book.');
    const user = await getUser(req.session);
    const result = await getPool().query('SELECT id, title, chapters, chapter, progress, revision FROM reader_books WHERE id = $1 AND user_id = $2',
      [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Book not found.');
    const notes = await getPool().query('SELECT id, chapter, progress, quote, created_at FROM reader_book_notes WHERE book_id = $1 ORDER BY created_at', [req.params.id]);
    res.json({ ...result.rows[0], notes: notes.rows });
  }));
  router.post('/books/:id/progress', handle(async (req, res) => {
    const { chapter, progress, revision } = req.body || {};
    if (!uuid.test(req.params.id) || !Number.isInteger(chapter) || chapter < 0
        || typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1
        || !Number.isInteger(revision) || revision < 0) throw failure(400, 'Invalid book progress.');
    const user = await getUser(req.session);
    const result = await getPool().query(`UPDATE reader_books SET chapter = $3, progress = $4, revision = revision + 1, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND revision = $5 AND $3 < jsonb_array_length(chapters)
      RETURNING chapter, progress, revision`, [req.params.id, user.id, chapter, progress, revision]);
    if (!result.rows.length) {
      const current = await getPool().query('SELECT revision, jsonb_array_length(chapters) AS count FROM reader_books WHERE id = $1 AND user_id = $2',
        [req.params.id, user.id]);
      if (!current.rows.length) throw failure(404, 'Book not found.');
      if (chapter >= current.rows[0].count) throw failure(400, 'Invalid book chapter.');
      throw failure(409, 'Book progress changed on another device. Reload before saving.');
    }
    res.json(result.rows[0]);
  }));
  router.post('/books/:id/notes', handle(async (req, res) => {
    const { chapter, progress, quote, id } = req.body || {};
    if (!uuid.test(req.params.id) || !Number.isInteger(chapter) || chapter < 0
        || typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1
        || typeof quote !== 'string' || quote.length > 1000 || id !== undefined && !uuid.test(id)) {
      throw failure(400, 'Invalid book note.');
    }
    const user = await getUser(req.session);
    const result = await getPool().query('SELECT chapters FROM reader_books WHERE id = $1 AND user_id = $2', [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Book not found.');
    const text = result.rows[0].chapters[chapter]?.text;
    if (typeof text !== 'string' || quote && !text.includes(quote)) throw failure(400, 'The highlighted text is not in this chapter.');
    const noteId = id || randomUUID();
    const note = await getPool().query(`INSERT INTO reader_book_notes (id, book_id, chapter, progress, quote)
      VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING RETURNING id, chapter, progress, quote, created_at`,
    [noteId, req.params.id, chapter, progress, quote]);
    if (note.rows.length) return res.status(201).json(note.rows[0]);
    const existing = await getPool().query(`SELECT id, chapter, progress, quote, created_at FROM reader_book_notes
      WHERE id = $1 AND book_id = $2`, [noteId, req.params.id]);
    const row = existing.rows[0];
    if (!row || row.chapter !== chapter || Math.abs(row.progress - progress) > 0.000001 || row.quote !== quote) {
      throw failure(409, 'Book note ID is already in use.');
    }
    res.json(row);
  }));
  router.delete('/books/:id/notes/:noteId', handle(async (req, res) => {
    if (!uuid.test(req.params.id) || !uuid.test(req.params.noteId)) throw failure(400, 'Invalid book note.');
    const user = await getUser(req.session);
    const result = await getPool().query(`DELETE FROM reader_book_notes n USING reader_books b
      WHERE n.id = $1 AND n.book_id = $2 AND b.id = n.book_id AND b.user_id = $3 RETURNING n.id`,
    [req.params.noteId, req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Book note not found.');
    res.json({ id: result.rows[0].id });
  }));
  router.delete('/books/:id', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid book.');
    const user = await getUser(req.session);
    const result = await getPool().query('DELETE FROM reader_books WHERE id = $1 AND user_id = $2 RETURNING id', [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Book not found.');
    res.json({ id: result.rows[0].id });
  }));
  router.post('/feeds', handle(async (req, res) => {
    if (typeof req.body?.url !== 'string' || req.body.url.length > 2048) throw failure(400, 'Enter a feed URL.');
    if (req.body.folder !== undefined && (typeof req.body.folder !== 'string' || req.body.folder.length > 80)) {
      throw failure(400, 'Invalid folder.');
    }
    const user = await getUser(req.session);
    const feed = await fetcher(req.body.url);
    const id = await saveFeed(getPool(), user.id, feed, { folder: req.body.folder?.trim() || '' });
    res.json({ id, title: feed.title, imported: feed.entries.length });
  }));
  router.patch('/feeds/:id', handle(async (req, res) => {
    const { folder, autoRefresh } = req.body || {};
    if (!uuid.test(req.params.id) || folder === undefined && autoRefresh === undefined
        || folder !== undefined && (typeof folder !== 'string' || folder.length > 80)
        || autoRefresh !== undefined && typeof autoRefresh !== 'boolean') {
      throw failure(400, 'Invalid feed settings.');
    }
    const user = await getUser(req.session);
    const result = await getPool().query(`UPDATE reader_feeds SET folder = COALESCE($3, folder),
      auto_refresh = COALESCE($4, auto_refresh) WHERE id = $1 AND user_id = $2 RETURNING id, folder, auto_refresh`,
    [req.params.id, user.id, folder === undefined ? null : folder.trim(), autoRefresh ?? null]);
    if (!result.rows.length) throw failure(404, 'Feed not found.');
    res.json(result.rows[0]);
  }));
  router.post('/entries/:id/read', handle(async (req, res) => {
    const revision = req.body?.revision;
    if (!uuid.test(req.params.id) || typeof req.body?.read !== 'boolean'
        || revision !== undefined && (!Number.isInteger(revision) || revision < 0)) throw failure(400, 'Invalid entry.');
    const user = await getUser(req.session);
    const result = await getPool().query(`UPDATE reader_entries e SET is_read = $3, revision = e.revision + 1 FROM reader_feeds f
      WHERE e.id = $1 AND e.feed_id = f.id AND f.user_id = $2 AND ($4::integer IS NULL OR e.revision = $4)
      RETURNING e.id, e.revision`, [req.params.id, user.id, req.body.read, revision ?? null]);
    if (!result.rows.length) {
      const current = await getPool().query(`SELECT e.id FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
        WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
      if (!current.rows.length) throw failure(404, 'Entry not found.');
      throw failure(409, 'Story state changed on another device. Reload before saving.');
    }
    res.json({ id: result.rows[0].id, read: req.body.read, revision: result.rows[0].revision });
  }));
  router.post('/entries/:id/state', handle(async (req, res) => {
    const { saved, progress, revision } = req.body || {};
    if (!uuid.test(req.params.id) || (saved === undefined && progress === undefined)
        || (saved !== undefined && typeof saved !== 'boolean')
        || (progress !== undefined && (typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1))
        || (revision !== undefined && (!Number.isInteger(revision) || revision < 0))) {
      throw failure(400, 'Invalid entry state.');
    }
    const user = await getUser(req.session);
    const result = await getPool().query(`UPDATE reader_entries e
      SET is_saved = COALESCE($3, e.is_saved), progress = COALESCE($4, e.progress), revision = e.revision + 1
      FROM reader_feeds f WHERE e.id = $1 AND e.feed_id = f.id AND f.user_id = $2
        AND ($5::integer IS NULL OR e.revision = $5)
      RETURNING e.id, e.is_saved, e.progress, e.revision`, [req.params.id, user.id, saved ?? null, progress ?? null, revision ?? null]);
    if (!result.rows.length) {
      const current = await getPool().query(`SELECT e.id FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
        WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
      if (!current.rows.length) throw failure(404, 'Entry not found.');
      throw failure(409, 'Story state changed on another device. Reload before saving.');
    }
    res.json(result.rows[0]);
  }));
  router.delete('/feeds/:id', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid feed.');
    const user = await getUser(req.session);
    const result = await getPool().query('DELETE FROM reader_feeds WHERE id = $1 AND user_id = $2 RETURNING id', [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Feed not found.');
    res.json({ id: result.rows[0].id });
  }));
  return router;
}

module.exports = { createReaderRouter, parseFeed, parseOpml, exportOpml, fetchFeed, saveFeed };
