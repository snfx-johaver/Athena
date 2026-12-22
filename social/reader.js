'use strict';

const express = require('express');
const { lookup } = require('node:dns/promises');
const { isIP } = require('node:net');
const { createHash, randomUUID } = require('node:crypto');
const { Agent } = require('undici');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const sanitize = require('sanitize-html');
const { convert } = require('html-to-text');
const rateLimit = require('express-rate-limit');
const { MAX_SOURCE_CHARS } = require('../lib/writingAssistant');
const { MAX_ARCHIVE_BYTES, parseEpub } = require('./readerEpub');
const { readingContent, validPosition, positionState } = require('./readerContent');
const { normalizeBrowserTaskUrl, isPrivateIp } = require('../lib/browserTaskUrl');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 100;
const MAX_OPML_BYTES = 256 * 1024;
const MAX_OPML_FEEDS = 100;
const MAX_AUDIO_BYTES = 256 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false });
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const readingDefaults = Object.freeze({ theme: 'site', font: 'serif', fontSize: 18, lineHeight: 1.7,
  columns: 'auto', pageColor: 'default', mode: 'pages' });
const readingOptions = {
  theme: ['site', 'light', 'dark', 'eink'],
  font: ['serif', 'classic', 'sans', 'original'],
  columns: ['auto', 'one', 'two'],
  pageColor: ['default', 'paper', 'sepia', 'sage', 'dusk', 'slate', 'black'],
  mode: ['pages', 'scroll'],
};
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

function feedImage(item, content, base) {
  const candidates = [item.image?.['@_href'], item.image?.url, item.image,
    ...list(item.thumbnail).map(image => image?.['@_url']),
    ...list(item.group?.thumbnail).map(image => image?.['@_url']),
    ...list(item.content).concat(list(item.group?.content), list(item.enclosure), list(item.link))
      .filter(media => media?.['@_medium'] === 'image' || /^image\//i.test(media?.['@_type'] || ''))
      .map(media => media['@_url'] || media['@_href'])];
  for (const candidate of candidates) {
    const url = publicUrl(candidate, base);
    if (url) return url;
  }
  let first = '';
  sanitize(typeof content === 'string' ? content : String(content?.['#text'] || ''), {
    allowedTags: ['img'], allowedAttributes: { img: ['src'] },
    transformTags: { img(tagName, attribs) {
      if (!first) first = publicUrl(attribs.src, base);
      return { tagName, attribs };
    } },
  });
  return first;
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
      image: publicUrl(item.image, base) || publicUrl(item.banner_image, base) || feedImage({}, item.content_html, base),
      audio: list(item.attachments).find(attachment => /^audio\//i.test(attachment?.mime_type || ''))?.url,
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
        image: feedImage(item, item.encoded || item.description, base),
        audio: list(item.enclosure).find(enclosure => /^audio\//i.test(enclosure?.['@_type'] || ''))?.['@_url'],
      }));
    } else if (parsed.feed) {
      title = parsed.feed.title;
      items = list(parsed.feed.entry).map(item => ({
        key: item.id, title: item.title,
        url: list(item.link).find(link => !link['@_rel'] || link['@_rel'] === 'alternate')?.['@_href'],
        content: item.content || item.summary, date: item.published || item.updated,
        image: feedImage(item, item.content || item.summary, base),
        audio: list(item.link).find(link => link?.['@_rel'] === 'enclosure' && /^audio\//i.test(link['@_type'] || ''))?.['@_href'],
      }));
    } else throw failure(422, 'Only RSS, Atom and JSON feeds are supported.');
  }
  const entries = items.slice(0, MAX_ENTRIES).map(item => {
    const url = publicUrl(item.url, base);
    const name = text(item.title, 500) || 'Untitled';
    const content = text(item.content, 50000);
    const key = text(item.key, 2000) || url || createHash('sha256').update(name + '\n' + content).digest('hex');
    const date = Date.parse(item.date);
    return { key, title: name, url, content, image: item.image || '', audio: publicUrl(item.audio, base),
      published: Number.isFinite(date) ? new Date(date).toISOString() : null };
  });
  return { title: text(title, 500) || new URL(base).hostname, entries };
}

function extractArticle(raw) {
  const clean = sanitize(raw, {
    allowedTags: ['article', 'main', 'p', 'br', 'div', 'h1', 'h2', 'h3', 'h4', 'li', 'ul', 'ol', 'blockquote'],
    allowedAttributes: {},
  });
  for (const selector of ['article', 'main']) {
    const output = convert(clean, { wordwrap: false,
      baseElements: { selectors: [selector], returnDomByDefault: false },
      limits: { maxInputLength: MAX_BYTES } }).trim().slice(0, 50000);
    if (output) return output;
  }
  throw failure(422, 'The publisher page does not expose a readable article.');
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

async function openPublicResource(raw, { resolve = lookup, fetchImpl = globalThis.fetch, signal, headers = {},
  timeoutMs = 12000 } = {}) {
  let url;
  try { url = normalizeBrowserTaskUrl(raw); } catch { throw failure(400, 'Enter a public HTTP or HTTPS feed URL.'); }
  if (!url) throw failure(400, 'Enter a feed URL.');
  const timeout = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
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
      const response = await fetchImpl(url, { signal: timeout, redirect: 'manual', dispatcher, headers });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location || redirects === 3) throw failure(502, 'Feed redirected too many times.');
        try { url = normalizeBrowserTaskUrl(new URL(location, url).href); }
        catch { throw failure(400, 'Feed redirected to an invalid address.'); }
        await dispatcher.close();
        continue;
      }
      return { response, url, close: () => dispatcher.close() };
    } catch (error) {
      await dispatcher.close();
      throw error;
    }
  }
  throw failure(502, 'Resource could not be fetched.');
}

async function fetchFeed(raw, options = {}) {
  const { response, url, close } = await openPublicResource(raw, { ...options,
    headers: { Accept: 'application/atom+xml, application/rss+xml, application/feed+json, application/xml, text/xml, application/json' } });
  try {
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
  } finally { await close(); }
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
      await client.query(`INSERT INTO reader_entries (feed_id, entry_key, title, url, content, published_at, audio_url, image_url)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (feed_id, entry_key)
        DO UPDATE SET title = EXCLUDED.title, url = EXCLUDED.url, content = EXCLUDED.content,
          published_at = EXCLUDED.published_at, audio_url = EXCLUDED.audio_url, image_url = EXCLUDED.image_url`,
      [result.rows[0].id, entry.key, entry.title, entry.url, entry.content, entry.published, entry.audio || '', entry.image || '']);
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
  getRefreshStatus = () => ({ available: false, error: 'Reader automatic refresh is not running.' }),
  getEmbeddings = () => null, resourceOpener = openPublicResource }) {
  const router = express.Router();
  const aiLimiter = rateLimit({
    windowMs: 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many Reader AI requests; try again shortly.' },
  });
  const articleLimiter = rateLimit({
    windowMs: 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many publisher requests; try again shortly.' },
  });
  const audioLimiter = rateLimit({
    windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many podcast requests; try again shortly.' },
  });
  const imageLimiter = rateLimit({
    windowMs: 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many Reader image requests; try again shortly.' },
  });
  const relatedLimiter = rateLimit({
    windowMs: 60 * 1000, max: 6, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many related-story requests; try again shortly.' },
  });
  const activeAudio = new Map();
  const activeImages = new Map();
  let imageRequests = 0;
  let relatedActive = false, activeArticles = 0;
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    next();
  });
  const handle = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(error => {
    console.error('[Reader] Request failed:', error.status ? error.message : 'internal error');
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Reader request failed.' });
  });
  const preferenceResponse = row => ({
    preferences: { ...row.preferences, reading: { ...readingDefaults, ...row.preferences.reading } },
    revision: row.revision,
  });
  const readingEntry = entry => {
    const content = readingContent(entry.full_content || entry.content);
    return { ...entry, reading_content: content, ...positionState(entry.position, content) };
  };
  router.get('/preferences', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query('SELECT preferences, revision FROM reader_preferences WHERE user_id = $1', [user.id]);
    res.json(preferenceResponse(result.rows[0] || { preferences: {}, revision: 0 }));
  }));
  router.patch('/preferences', handle(async (req, res) => {
    const { revision, changes } = req.body || {};
    const reading = changes?.reading;
    if (!Number.isInteger(revision) || revision < 0 || revision >= 2147483647
        || !changes || typeof changes !== 'object' || Array.isArray(changes)
        || Object.keys(changes).length !== 1 || !reading || typeof reading !== 'object' || Array.isArray(reading)
        || !Object.keys(reading).length || Object.entries(reading).some(([key, value]) => {
          if (key === 'fontSize') return typeof value !== 'number' || !Number.isFinite(value) || value < 12 || value > 36;
          if (key === 'lineHeight') return typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 3;
          return !Object.hasOwn(readingOptions, key) || !readingOptions[key].includes(value);
        })) throw failure(400, 'Invalid Reader preferences.');
    const user = await getUser(req.session);
    const pool = getPool();
    await pool.query('INSERT INTO reader_preferences (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [user.id]);
    const result = await pool.query(`UPDATE reader_preferences SET
      preferences = jsonb_set(preferences, '{reading}', COALESCE(preferences->'reading', '{}'::jsonb) || $3::jsonb),
      revision = revision + 1 WHERE user_id = $1 AND revision = $2 RETURNING preferences, revision`,
    [user.id, revision, JSON.stringify(reading)]);
    if (!result.rows.length) throw failure(409, 'Reader preferences changed on another device. Reload before saving.');
    res.json(preferenceResponse(result.rows[0]));
  }));
  router.get('/feeds', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query('SELECT id, url, title, folder, auto_refresh, last_attempt_at, last_error, updated_at FROM reader_feeds WHERE user_id = $1 ORDER BY folder, title', [user.id]);
    res.json({ feeds: result.rows, refresh: getRefreshStatus() });
  }));
  router.get('/entries', handle(async (req, res) => {
    const user = await getUser(req.session);
    const search = req.query.search;
    if (search !== undefined && (typeof search !== 'string' || search.length > 200)) throw failure(400, 'Invalid search.');
    const result = await getPool().query(`SELECT e.id, e.title, e.url, e.content, e.full_content, e.audio_url, e.audio_position, e.audio_revision,
        e.published_at, e.is_read, e.is_saved, e.progress, e.revision, e.reading_position AS position,
        e.position_updated_at, e.position_device, (e.image_url <> '') AS has_image,
        f.title AS feed_title, f.folder, f.url AS feed_url
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
      WHERE f.user_id = $1 AND ($2 = '' OR position(lower($2) in lower(e.title || ' ' || e.content || ' ' || e.full_content)) > 0)
      ORDER BY e.published_at DESC NULLS LAST, e.created_at DESC LIMIT 200`, [user.id, search || '']);
    res.json({ entries: result.rows.map(readingEntry) });
  }));
  async function snapshotEdition(userId, replace) {
    await getPool().query(`INSERT INTO reader_editions (user_id, edition_date, entry_ids)
      SELECT $1, (NOW() AT TIME ZONE 'UTC')::date, COALESCE(array_agg(id), ARRAY[]::uuid[])
      FROM (SELECT e.id FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
        WHERE f.user_id = $1 ORDER BY e.published_at DESC NULLS LAST, e.created_at DESC, e.id LIMIT 80) selected
      HAVING COUNT(*) > 0
      ON CONFLICT (user_id, edition_date) DO ${replace ? 'UPDATE SET entry_ids = EXCLUDED.entry_ids' : 'NOTHING'}`, [userId]);
    const result = await getPool().query(`SELECT e.id, e.title, e.url, e.content, e.full_content, e.audio_url, e.audio_position, e.audio_revision, e.published_at, e.is_read,
        e.is_saved, e.progress, e.revision, e.reading_position AS position, e.position_updated_at, e.position_device,
        (e.image_url <> '') AS has_image, f.title AS feed_title, f.folder, f.url AS feed_url
      FROM reader_editions d CROSS JOIN LATERAL unnest(d.entry_ids) WITH ORDINALITY AS item(id, position)
      JOIN reader_entries e ON e.id = item.id JOIN reader_feeds f ON f.id = e.feed_id
      WHERE d.user_id = $1 AND d.edition_date = (NOW() AT TIME ZONE 'UTC')::date AND f.user_id = $1
      ORDER BY item.position`, [userId]);
    return result.rows.map(readingEntry);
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
    const source = edition.slice(0, 10).map(entry => `${entry.title}\n${entry.full_content || entry.content}`).join('\n\n');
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
    const result = await getPool().query(`SELECT e.title, e.content, e.full_content FROM reader_entries e
      JOIN reader_feeds f ON f.id = e.feed_id WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Entry not found.');
    const entry = result.rows[0];
    const content = entry.full_content || entry.content;
    if (!content.trim()) throw failure(422, 'This story does not include text to process.');
    const instruction = action === 'summarize'
      ? 'Summarize this story concisely. Identify uncertainty and do not invent facts.'
      : `Translate this story into ${languages[req.body.language]}. Preserve its meaning.`;
    res.json(await generateReaderText(`${entry.title}\n\n${content}`, instruction));
  }));
  router.get('/entries/:id/image', imageLimiter, handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid story.');
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT e.image_url FROM reader_entries e
      JOIN reader_feeds f ON f.id = e.feed_id WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
    if (!result.rows[0]?.image_url) throw failure(404, 'Story image not found.');
    if (imageRequests >= 8 || (activeImages.get(user.id) || 0) >= 4) throw failure(429, 'Reader images are busy.');
    imageRequests++;
    activeImages.set(user.id, (activeImages.get(user.id) || 0) + 1);
    const controller = new AbortController();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', onClose);
    let resource;
    try {
      resource = await resourceOpener(result.rows[0].image_url, {
        signal: controller.signal, headers: { Accept: 'image/jpeg, image/png, image/webp, image/gif' },
      });
      const upstream = resource.response;
      const type = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!upstream.ok || !upstream.body || !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(type)) {
        await upstream.body?.cancel();
        throw failure(502, 'The feed did not return a supported image.');
      }
      if (Number(upstream.headers.get('content-length')) > MAX_BYTES) {
        await upstream.body.cancel();
        throw failure(413, 'Story image is too large.');
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of upstream.body) {
        size += chunk.length;
        if (size > MAX_BYTES) throw failure(413, 'Story image is too large.');
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      const valid = type === 'image/jpeg' ? bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
        : type === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          : type === 'image/webp' ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
            : /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6));
      if (!valid) throw failure(502, 'The feed returned invalid image data.');
      controller.signal.throwIfAborted();
      res.set({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox" }).send(bytes);
    } finally {
      res.off('close', onClose);
      try { if (resource) await resource.close(); }
      finally {
        imageRequests--;
        const remaining = activeImages.get(user.id) - 1;
        if (remaining) activeImages.set(user.id, remaining); else activeImages.delete(user.id);
      }
    }
  }));
  router.post('/entries/:id/full-text', articleLimiter, handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid story.');
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT e.url FROM reader_entries e
      JOIN reader_feeds f ON f.id = e.feed_id WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Entry not found.');
    if (!result.rows[0].url) throw failure(422, 'This story has no publisher link.');
    if (activeArticles >= 2) throw failure(429, 'Publisher text extraction is busy.');
    activeArticles++;
    const controller = new AbortController();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', onClose);
    let resource;
    try {
      resource = await resourceOpener(result.rows[0].url, {
        signal: controller.signal, headers: { Accept: 'text/html, application/xhtml+xml' },
      });
      const upstream = resource.response;
      if (!upstream.ok) {
        await upstream.body?.cancel();
        throw failure(502, `Publisher returned HTTP ${upstream.status}.`);
      }
      const type = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!['text/html', 'application/xhtml+xml'].includes(type) || !upstream.body) {
        await upstream.body?.cancel();
        throw failure(422, 'The publisher did not return an HTML article.');
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of upstream.body) {
        size += chunk.length;
        if (size > MAX_BYTES) throw failure(413, 'Publisher page is too large.');
        chunks.push(chunk);
      }
      const content = extractArticle(Buffer.concat(chunks).toString('utf8'));
          controller.signal.throwIfAborted();
      const saved = await getPool().query(`UPDATE reader_entries e SET full_content = $3 FROM reader_feeds f
        WHERE e.id = $1 AND e.feed_id = f.id AND f.user_id = $2
        RETURNING e.full_content, e.revision, e.reading_position AS position, e.position_updated_at, e.position_device`,
      [req.params.id, user.id, content]);
      if (!saved.rows.length) throw failure(404, 'Entry not found.');
      const row = saved.rows[0];
      const reading = readingContent(row.full_content);
      res.json({ content: row.full_content, reading_content: reading, ...positionState(row.position, reading),
        position_updated_at: row.position_updated_at, position_device: row.position_device, revision: row.revision });
    } finally {
      res.off('close', onClose);
      try {
        if (resource) await resource.close();
      } finally { activeArticles--; }
    }
  }));
  router.post('/entries/:id/related', relatedLimiter, handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid story.');
    if (relatedActive) throw failure(429, 'Related-story search is busy.');
    relatedActive = true;
    try {
      const user = await getUser(req.session);
      const source = await getPool().query(`SELECT e.id, e.title, e.content, e.full_content FROM reader_entries e
        JOIN reader_feeds f ON f.id = e.feed_id WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
      if (!source.rows.length) throw failure(404, 'Entry not found.');
      const embedding = getEmbeddings();
      if (!embedding || typeof embedding.embed !== 'function') throw failure(503, 'Social embeddings are not enabled.');
      const candidates = await getPool().query(`SELECT e.id, e.title, e.content, e.full_content, f.title AS feed_title
        FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
        WHERE f.user_id = $1 AND e.id <> $2
        ORDER BY e.published_at DESC NULLS LAST, e.created_at DESC, e.id LIMIT 10`, [user.id, req.params.id]);
      if (!candidates.rows.length) return res.json({ model: embedding.model, stories: [] });
      if (res.destroyed) return;
      const controller = new AbortController();
      const onClose = () => { if (!res.writableEnded) controller.abort(); };
      res.on('close', onClose);
      const rows = [source.rows[0], ...candidates.rows], vectors = new Array(rows.length);
      let cursor = 0;
      async function worker() {
        while (cursor < rows.length) {
            controller.signal.throwIfAborted();
          const index = cursor++;
          const row = rows[index];
          vectors[index] = await embedding.embed(`${row.title}\n${(row.full_content || row.content).slice(0, 1000)}`, controller.signal);
        }
      }
      const workers = [worker(), worker()];
      try {
        await Promise.all(workers);
        const base = vectors[0];
        if (!Array.isArray(base) || !base.length || !base.every(Number.isFinite)) throw new Error('Invalid embedding.');
        const baseLength = Math.hypot(...base);
        if (!baseLength || !Number.isFinite(baseLength)) throw new Error('Invalid embedding.');
        const stories = candidates.rows.map((row, index) => {
          const vector = vectors[index + 1];
          if (!Array.isArray(vector) || vector.length !== base.length || !vector.every(Number.isFinite)) throw new Error('Invalid embedding.');
          const length = Math.hypot(...vector);
          if (!length || !Number.isFinite(length)) throw new Error('Invalid embedding.');
          const score = vector.reduce((sum, value, i) => sum + value * base[i], 0) / (length * baseLength);
          if (!Number.isFinite(score)) throw new Error('Invalid embedding.');
          return { id: row.id, title: row.title, feed_title: row.feed_title, score };
        }).sort((a, b) => b.score - a.score).slice(0, 5);
        res.json({ model: embedding.model, stories });
      } catch (error) {
        controller.abort();
        await Promise.allSettled(workers);
        if (res.destroyed) return;
        throw failure(502, 'Related-story embeddings are unavailable.');
      } finally {
        res.off('close', onClose);
      }
    } finally { relatedActive = false; }
  }));
  router.get('/podcasts/queue', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT e.id, e.title, e.audio_position, e.audio_revision, f.title AS feed_title
      FROM reader_podcast_queue q JOIN reader_entries e ON e.id = q.entry_id
      JOIN reader_feeds f ON f.id = e.feed_id
      WHERE q.user_id = $1 AND f.user_id = $1 AND e.audio_url <> ''
      ORDER BY q.added_at, q.entry_id LIMIT 100`, [user.id]);
    res.json({ episodes: result.rows });
  }));
  router.post('/podcasts/queue', handle(async (req, res) => {
    const id = req.body?.id;
    if (!uuid.test(id || '')) throw failure(400, 'Invalid episode.');
    const user = await getUser(req.session);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM social_users WHERE id = $1 FOR UPDATE', [user.id]);
      const valid = await client.query(`SELECT e.id FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
        WHERE e.id = $1 AND f.user_id = $2 AND e.audio_url <> ''`, [id, user.id]);
      if (!valid.rows.length) throw failure(404, 'Podcast episode not found.');
      const result = await client.query(`INSERT INTO reader_podcast_queue (user_id, entry_id)
        SELECT $1, $2 WHERE (SELECT COUNT(*) FROM reader_podcast_queue WHERE user_id = $1) < 100
        ON CONFLICT (user_id, entry_id) DO NOTHING RETURNING entry_id`, [user.id, id]);
      if (!result.rows.length) {
        const current = await client.query('SELECT entry_id FROM reader_podcast_queue WHERE user_id = $1 AND entry_id = $2', [user.id, id]);
        if (!current.rows.length) throw failure(409, 'Podcast queue is full.');
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
    res.json({ id });
  }));
  router.delete('/podcasts/queue/:id', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid episode.');
    const user = await getUser(req.session);
    const result = await getPool().query('DELETE FROM reader_podcast_queue WHERE user_id = $1 AND entry_id = $2 RETURNING entry_id',
      [user.id, req.params.id]);
    if (!result.rows.length) throw failure(404, 'Queued episode not found.');
    res.json({ id: result.rows[0].entry_id });
  }));
  router.post('/entries/:id/audio-progress', handle(async (req, res) => {
    const { position, revision } = req.body || {};
    if (!uuid.test(req.params.id) || typeof position !== 'number' || !Number.isFinite(position)
        || position < 0 || position > 604800 || !Number.isInteger(revision) || revision < 0) {
      throw failure(400, 'Invalid podcast progress.');
    }
    const user = await getUser(req.session);
    const result = await getPool().query(`UPDATE reader_entries e SET audio_position = $3, audio_revision = e.audio_revision + 1
      FROM reader_feeds f WHERE e.id = $1 AND e.feed_id = f.id AND f.user_id = $2
        AND e.audio_url <> '' AND e.audio_revision = $4 RETURNING e.audio_position, e.audio_revision`,
    [req.params.id, user.id, position, revision]);
    if (!result.rows.length) {
      const current = await getPool().query(`SELECT e.id FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
        WHERE e.id = $1 AND f.user_id = $2 AND e.audio_url <> ''`, [req.params.id, user.id]);
      if (!current.rows.length) throw failure(404, 'Podcast episode not found.');
      throw failure(409, 'Podcast progress changed on another device. Reload before saving.');
    }
    res.json(result.rows[0]);
  }));
  router.get('/entries/:id/audio', audioLimiter, async (req, res) => {
    const controller = new AbortController();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', onClose);
    let resource, audioUser;
    try {
      if (!uuid.test(req.params.id)) throw failure(400, 'Invalid episode.');
      const range = req.get('Range');
      if (range && !/^bytes=(?:\d{1,15}-\d{0,15}|-\d{1,15})$/.test(range)) throw failure(416, 'Invalid audio range.');
      const user = await getUser(req.session);
      if ((activeAudio.get(user.id) || 0) >= 2) throw failure(429, 'Too many podcast streams for this account.');
      audioUser = user.id;
      activeAudio.set(audioUser, (activeAudio.get(audioUser) || 0) + 1);
      const result = await getPool().query(`SELECT e.audio_url FROM reader_entries e
        JOIN reader_feeds f ON f.id = e.feed_id WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
      if (!result.rows[0]?.audio_url) throw failure(404, 'Podcast audio not found.');
      resource = await resourceOpener(result.rows[0].audio_url, {
        signal: controller.signal, timeoutMs: 180000, headers: { Accept: 'audio/*', ...(range ? { Range: range } : {}) },
      });
      const upstream = resource.response;
      if (![200, 206].includes(upstream.status)) {
        await upstream.body?.cancel();
        throw failure(502, `Podcast host returned HTTP ${upstream.status}.`);
      }
      const type = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const length = upstream.headers.get('content-length');
      if (!/^audio\/[a-z0-9.+-]+$/.test(type) && type !== 'application/octet-stream') {
        await upstream.body?.cancel();
        throw failure(502, 'Podcast host did not return audio.');
      }
      if (length && (!/^\d+$/.test(length) || Number(length) > MAX_AUDIO_BYTES)) {
        await upstream.body?.cancel();
        throw failure(413, 'Podcast audio is too large.');
      }
      if (!upstream.body) throw failure(502, 'Podcast audio is empty.');
      res.status(upstream.status).set({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
      for (const header of ['content-length', 'content-range', 'accept-ranges']) {
        const value = upstream.headers.get(header);
        if (value) res.set(header, value);
      }
      let total = 0;
      const limiter = new Transform({ transform(chunk, _encoding, callback) {
        total += chunk.length;
        callback(total > MAX_AUDIO_BYTES ? new Error('Podcast audio exceeded its limit.') : null, chunk);
      } });
      await pipeline(Readable.fromWeb(upstream.body), limiter, res);
    } catch (error) {
      if (!controller.signal.aborted) {
        console.error('[Reader] Podcast playback failed:', error.status ? error.message : 'internal error');
        if (!res.headersSent && !res.destroyed) res.status(error.status || 502).json({ error: error.status ? error.message : 'Podcast playback failed.' });
        else res.destroy();
      }
    } finally {
      res.off('close', onClose);
      if (resource) {
        try { await resource.close(); }
        catch { console.error('[Reader] Podcast connection cleanup failed.'); }
      }
      if (audioUser) {
        const remaining = activeAudio.get(audioUser) - 1;
        if (remaining > 0) activeAudio.set(audioUser, remaining);
        else activeAudio.delete(audioUser);
      }
    }
  });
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
    const result = await getPool().query(`SELECT id, title, chapters, chapter, progress, revision, updated_at,
      reading_position AS position, position_device FROM reader_books WHERE id = $1 AND user_id = $2`,
      [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Book not found.');
    const notes = await getPool().query('SELECT id, chapter, progress, quote, created_at FROM reader_book_notes WHERE book_id = $1 ORDER BY created_at', [req.params.id]);
    const book = result.rows[0];
    const chapters = book.chapters.map(chapter => ({ ...chapter, reading_content: readingContent(chapter.text) }));
    res.json({ ...book, chapters, ...positionState(book.position, chapters[book.chapter]?.reading_content), notes: notes.rows });
  }));
  router.post('/books/:id/progress', handle(async (req, res) => {
    const { chapter, progress, revision, position, device } = req.body || {};
    if (!uuid.test(req.params.id) || !Number.isInteger(chapter) || chapter < 0
        || typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1
        || !Number.isInteger(revision) || revision < 0
        || device !== undefined && (typeof device !== 'string' || device.length > 80)) throw failure(400, 'Invalid book progress.');
    const user = await getUser(req.session);
    if (position !== undefined) {
      const client = await getPool().connect();
      try {
        await client.query('BEGIN');
        const selected = await client.query('SELECT chapters, revision FROM reader_books WHERE id = $1 AND user_id = $2 FOR UPDATE',
          [req.params.id, user.id]);
        const book = selected.rows[0];
        if (!book) throw failure(404, 'Book not found.');
        if (chapter >= book.chapters.length) throw failure(400, 'Invalid book chapter.');
        const content = readingContent(book.chapters[chapter].text);
        if (revision !== book.revision || position?.content_revision !== content.revision) {
          throw failure(409, 'Book content or progress changed on another device. Reload before saving.');
        }
        if (!validPosition(position, content)) throw failure(400, 'Invalid book position.');
        const result = await client.query(`UPDATE reader_books SET chapter = $3, progress = $4, revision = revision + 1,
          updated_at = NOW(), reading_position = $5::jsonb, position_device = $6 WHERE id = $1 AND user_id = $2
          RETURNING chapter, progress, revision, updated_at, reading_position AS position, position_device`,
        [req.params.id, user.id, chapter, progress, JSON.stringify({
          paragraph_id: position.paragraph_id, offset: position.offset, content_revision: position.content_revision,
        }), device || '']);
        await client.query('COMMIT');
        return res.json(result.rows[0]);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    }
    const result = await getPool().query(`UPDATE reader_books SET chapter = $3, progress = $4, revision = revision + 1, updated_at = NOW()
      , reading_position = NULL, position_device = '' WHERE id = $1 AND user_id = $2 AND revision = $5 AND $3 < jsonb_array_length(chapters)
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
    const channel = req.body?.youtubeChannel;
    if (channel !== undefined && (typeof channel !== 'string' || !/^UC[A-Za-z0-9_-]{22}$/.test(channel)
        || req.body.url !== undefined)) throw failure(400, 'Enter a valid YouTube channel ID.');
    const url = channel === undefined ? req.body?.url : `https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`;
    if (typeof url !== 'string' || url.length > 2048) throw failure(400, 'Enter a feed URL.');
    if (req.body.folder !== undefined && (typeof req.body.folder !== 'string' || req.body.folder.length > 80)) {
      throw failure(400, 'Invalid folder.');
    }
    const user = await getUser(req.session);
    const feed = await fetcher(url);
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
  async function lockBatch(client, userId, ids) {
    const result = await client.query(`SELECT e.id, e.is_read, e.revision
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
      WHERE f.user_id = $1 AND e.id = ANY($2::uuid[]) ORDER BY e.id FOR UPDATE OF e`, [userId, ids]);
    return new Map(result.rows.map(row => [row.id.toLowerCase(), row]));
  }
  router.post('/entries/read-batch', handle(async (req, res) => {
    const { entries, read, edition_id: editionId } = req.body || {};
    if (!Array.isArray(entries) || !entries.length || entries.length > 200 || typeof read !== 'boolean'
        || editionId !== undefined
        || entries.some(item => !item || typeof item !== 'object' || Array.isArray(item)
          || typeof item.id !== 'string' || !uuid.test(item.id)
          || !Number.isInteger(item.revision) || item.revision < 0 || item.revision >= 2147483647)
        || new Set(entries.map(item => item.id.toLowerCase())).size !== entries.length) {
      throw failure(400, 'Invalid batch read request.');
    }
    const user = await getUser(req.session);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM reader_read_receipts WHERE id IN
        (SELECT id FROM reader_read_receipts WHERE user_id = $1 AND expires_at <= NOW() ORDER BY expires_at LIMIT 100)`,
      [user.id]);
      const current = await lockBatch(client, user.id, entries.map(item => item.id));
      if (entries.some(item => current.get(item.id.toLowerCase())?.revision !== item.revision)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Story state changed or is unavailable.' });
      }
      const result = [], changes = [];
      for (const item of entries) {
        const row = current.get(item.id.toLowerCase());
        const before = { is_read: row.is_read, revision: row.revision };
        let revision = row.revision;
        if (row.is_read !== read) {
          const updated = await client.query('UPDATE reader_entries SET is_read = $2, revision = revision + 1 WHERE id = $1 RETURNING revision',
            [row.id, read]);
          revision = updated.rows[0].revision;
          changes.push({ id: row.id, revision, is_read: row.is_read });
        }
        result.push({ id: row.id, is_read: read, revision, before });
      }
      const receipt = await client.query(`INSERT INTO reader_read_receipts (user_id, changes, expires_at)
        VALUES ($1, $2::jsonb, NOW() + INTERVAL '10 minutes') RETURNING id, expires_at`,
      [user.id, JSON.stringify(changes)]);
      await client.query('COMMIT');
      res.json({ entries: result, undo: { token: receipt.rows[0].id, expires_at: receipt.rows[0].expires_at } });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }));
  router.post('/entries/read-batch/undo', handle(async (req, res) => {
    const token = req.body?.token;
    if (typeof token !== 'string' || !uuid.test(token)) throw failure(400, 'Invalid undo token.');
    const user = await getUser(req.session);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const receipt = await client.query(`SELECT changes FROM reader_read_receipts
        WHERE id = $1 AND user_id = $2 AND consumed_at IS NULL AND expires_at > NOW() FOR UPDATE`, [token, user.id]);
      if (!receipt.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Undo is unavailable or expired.' });
      }
      const changes = receipt.rows[0].changes;
      const current = await lockBatch(client, user.id, changes.map(item => item.id));
      if (changes.some(item => current.get(item.id.toLowerCase())?.revision !== item.revision)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Story state changed or is unavailable.' });
      }
      const entries = [];
      for (const item of changes) {
        const result = await client.query(`UPDATE reader_entries SET is_read = $2, revision = revision + 1
          WHERE id = $1 RETURNING id, is_read, revision`, [item.id, item.is_read]);
        entries.push(result.rows[0]);
      }
      await client.query('UPDATE reader_read_receipts SET consumed_at = NOW() WHERE id = $1', [token]);
      await client.query('COMMIT');
      res.json({ entries });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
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
    const { saved, progress, revision, position, device } = req.body || {};
    if (!uuid.test(req.params.id) || (saved === undefined && progress === undefined && position === undefined)
        || (saved !== undefined && typeof saved !== 'boolean')
        || (progress !== undefined && (typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1))
        || (revision !== undefined && (!Number.isInteger(revision) || revision < 0))
        || (position !== undefined && revision === undefined)
        || (device !== undefined && (typeof device !== 'string' || device.length > 80))) {
      throw failure(400, 'Invalid entry state.');
    }
    const user = await getUser(req.session);
    if (position !== undefined) {
      const client = await getPool().connect();
      try {
        await client.query('BEGIN');
        const selected = await client.query(`SELECT e.content, e.full_content, e.revision FROM reader_entries e
          JOIN reader_feeds f ON f.id = e.feed_id WHERE e.id = $1 AND f.user_id = $2 FOR UPDATE OF e`,
        [req.params.id, user.id]);
        const entry = selected.rows[0];
        if (!entry) throw failure(404, 'Entry not found.');
        const content = readingContent(entry.full_content || entry.content);
        if (revision !== entry.revision || position?.content_revision !== content.revision) {
          throw failure(409, 'Story content or progress changed on another device. Reload before saving.');
        }
        if (!validPosition(position, content)) throw failure(400, 'Invalid story position.');
        const result = await client.query(`UPDATE reader_entries SET is_saved = COALESCE($2, is_saved),
          progress = COALESCE($3, progress), revision = revision + 1, reading_position = $4::jsonb,
          position_updated_at = NOW(), position_device = $5 WHERE id = $1
          RETURNING id, is_saved, progress, revision, reading_position AS position, position_updated_at, position_device`,
        [req.params.id, saved ?? null, progress ?? null, JSON.stringify({
          paragraph_id: position.paragraph_id, offset: position.offset, content_revision: position.content_revision,
        }), device || '']);
        await client.query('COMMIT');
        return res.json(result.rows[0]);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally { client.release(); }
    }
    const result = await getPool().query(`UPDATE reader_entries e
      SET is_saved = COALESCE($3, e.is_saved), progress = COALESCE($4, e.progress), revision = e.revision + 1,
        reading_position = CASE WHEN $4::real IS NULL THEN e.reading_position ELSE NULL END,
        position_updated_at = CASE WHEN $4::real IS NULL THEN e.position_updated_at ELSE NULL END,
        position_device = CASE WHEN $4::real IS NULL THEN e.position_device ELSE '' END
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
