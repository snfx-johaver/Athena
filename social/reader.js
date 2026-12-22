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
const { validPosition, positionState } = require('./readerContent');
const { articleContent, entryContent, extractMarkup, extractMetadata, extractTitle, richArticle } = require('./readerRich');
const { createReaderLibraryRouter, insertBook } = require('./readerLibrary');
const { createReaderBookProvidersRouter, providerUrl } = require('./readerBookProviders');
const { createReaderAnnotationRouter } = require('./readerAnnotations');
const editions = require('./readerEditions');
const { createReaderMediaRouter } = require('./readerMedia');
const { publicHttpUrl } = require('./readerTv');
const { discoverSource } = require('./readerDiscovery');
const { findEntries } = require('./readerSearch');
const { evaluateRules, createReaderSourceRouter } = require('./readerSources');
const { withReaderReceipt } = require('./readerReceipt');
const { createReaderAiRouter, generateText } = require('./readerAi');
const { relatedCluster } = require('./readerClusters');
const podcast = require('./readerPodcast');
const siteTime = require('../public/utils/siteTime');
const { normalizeBrowserTaskUrl, isPrivateIp } = require('../lib/browserTaskUrl');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 100;
const MAX_ACTIVE_ARTICLES = 2;
const ALWAYS_ARTICLE_LIMIT = 4;
let activePublisherRequests = 0;
const MAX_OPML_BYTES = 256 * 1024;
const MAX_OPML_FEEDS = 100;
const MAX_AUDIO_BYTES = 256 * 1024 * 1024;
const headingSelectors = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']
  .map(selector => ({ selector, options: { uppercase: false } }));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false });
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const readingDefaults = Object.freeze({ theme: 'site', font: 'serif', fontSize: 18, lineHeight: 1.7,
  columns: 'auto', pageColor: 'default', mode: 'pages' });
const todayDefaults = Object.freeze({ evening: false, weekend: false,
  excluded_feed_ids: [], excluded_folders: [], feed_weights: {} });
const listenDefaults = Object.freeze({ trim_silence: false, voice_boost: false,
  auto_downloads_enabled: false, auto_download_limit: 3, continue_new: false });
const booksDefaults = Object.freeze({ annual_goal: 0, catalog_url: '', dictionary_url: '' });
const aiDefaults = Object.freeze({ hidden: [] });
const watchTvDefaults = Object.freeze({ enabled: false, lineup_url: '', guide_url: '' });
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
  let title, items, podcastMetadata = false;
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
      richInput: item.content_html,
      author: list(item.authors)[0] || item.author,
      image: publicUrl(item.image, base) || publicUrl(item.banner_image, base) || feedImage({}, item.content_html, base),
      audio: list(item.attachments).find(attachment => /^audio\//i.test(attachment?.mime_type || ''))?.url,
      video: list(item.attachments).find(attachment => /^video\//i.test(attachment?.mime_type || ''))?.url,
    }));
  } else {
    if (/<!DOCTYPE|<!ENTITY/i.test(raw) || XMLValidator.validate(raw) !== true) {
      throw failure(422, 'This is not a valid feed.');
    }
    const parsed = parser.parse(raw);
    if (parsed.rss?.channel || parsed.RDF?.channel) {
      const channel = parsed.rss?.channel || parsed.RDF.channel;
      title = channel.title;
      podcastMetadata = ['episodic', 'serial'].includes(String(channel.type || '').toLowerCase())
        && /<itunes:type\b/i.test(raw);
      items = list(channel.item || parsed.RDF?.item).map(item => ({
        key: item.guid?.['#text'] || item.guid || item.link, title: item.title,
        url: item.link, content: item.encoded || item.description, date: item.pubDate,
        richInput: item.encoded || item.description,
        authorName: item.creator || item.author, discussionUrl: item.comments,
        image: feedImage(item, item.encoded || item.description, base),
        audio: list(item.enclosure).find(enclosure => /^audio\//i.test(enclosure?.['@_type'] || ''))?.['@_url'],
        video: list(item.enclosure).concat(list(item.content), list(item.group?.content))
          .find(media => /^video\//i.test(media?.['@_type'] || '') || media?.['@_medium'] === 'video')?.['@_url'],
      }));
    } else if (parsed.feed) {
      title = parsed.feed.title;
      items = list(parsed.feed.entry).map(item => ({
        key: item.id, title: item.title,
        url: list(item.link).find(link => !link['@_rel'] || link['@_rel'] === 'alternate')?.['@_href'],
        content: item.content || item.summary, date: item.published || item.updated,
        richInput: item.content || item.summary,
        authorName: list(item.author)[0]?.name, authorUrl: list(item.author)[0]?.uri,
        discussionUrl: list(item.link).find(link => link?.['@_rel'] === 'replies'
          && (!link['@_type'] || /^text\/html(?:;|$)/i.test(link['@_type'])))?.['@_href'],
        image: feedImage(item, item.content || item.summary, base),
        audio: list(item.link).find(link => link?.['@_rel'] === 'enclosure' && /^audio\//i.test(link['@_type'] || ''))?.['@_href'],
        video: list(item.link).find(link => link?.['@_rel'] === 'enclosure' && /^video\//i.test(link['@_type'] || ''))?.['@_href'],
      }));
    } else throw failure(422, 'Only RSS, Atom and JSON feeds are supported.');
  }
  const entries = items.slice(0, MAX_ENTRIES).map(item => {
    const url = publicUrl(item.url, base);
    const name = text(item.title, 500) || 'Untitled';
    const rawRich = typeof item.richInput === 'string' ? item.richInput : item.richInput?.['#text'];
    const rich = typeof rawRich === 'string' && /<[a-z][\s\S]*?>/i.test(rawRich) ? richArticle(rawRich, url || base) : null;
    const content = rich ? convert(rich.html, { wordwrap: false, selectors: headingSelectors }).trim() : text(item.content, 50000);
    const key = text(item.key, 2000) || url || createHash('sha256').update(name + '\n' + content).digest('hex');
    const date = Date.parse(item.date);
    const audio = publicUrl(item.audio, base);
    return { key, title: name, url, content, rich, image: item.image || '', audio,
      author_name: text(item.authorName || item.author?.name, 500),
      author_url: publicUrl(item.authorUrl || item.author?.url, base),
      discussion_url: publicUrl(item.discussionUrl, base),
      media_kind: item.video ? 'video' : item.audio ? 'audio' : 'article',
      published: Number.isFinite(date) ? new Date(date).toISOString() : null };
  });
  const host = new URL(base).hostname.toLowerCase();
  const audioCount = entries.filter(entry => entry.audio).length;
  const kind = /(^|\.)youtube\.com$/.test(host) ? 'youtube'
    : audioCount >= 3 && audioCount / entries.length >= 0.6
      || audioCount > 0 && podcastMetadata ? 'podcast' : 'article';
  return { title: text(title, 500) || host, entries, kind };
}

function extractArticle(raw) {
  const clean = sanitize(raw, {
    allowedTags: ['article', 'main', 'p', 'br', 'div', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'blockquote'],
    allowedAttributes: {},
  });
  for (const selector of ['article', 'main']) {
    const output = convert(clean, { wordwrap: false, selectors: headingSelectors,
      baseElements: { selectors: [selector], returnDomByDefault: false },
      limits: { maxInputLength: MAX_BYTES } }).trim();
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

async function fetchArticle(raw, { resourceOpener = openPublicResource, signal } = {}) {
  if (activePublisherRequests >= MAX_ACTIVE_ARTICLES) throw failure(429, 'Publisher text extraction is busy.');
  activePublisherRequests++;
  try {
    const resource = await resourceOpener(raw, {
      signal, headers: { Accept: 'text/html, application/xhtml+xml' },
    });
    try {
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
      signal?.throwIfAborted();
      const page = Buffer.concat(chunks).toString('utf8');
      const content = extractArticle(page);
      const markup = extractMarkup(page);
      if (!markup) throw failure(422, 'The publisher page does not expose a readable article.');
      const base = resource.url || raw;
      const metadata = extractMetadata(page, base);
      metadata.author_name = text(metadata.author_name, 500);
      return { content, rich: richArticle(markup, base), title: extractTitle(markup) || extractTitle(page), metadata };
    } finally { await resource.close(); }
  } finally { activePublisherRequests--; }
}

async function storeFetchedArticle(pool, userId, entryId, url, article, { signal, always = false, active = () => true } = {}) {
  const { content, rich, metadata } = article;
  signal?.throwIfAborted();
  if (!active()) throw new Error('Reader refresh stopped.');
  const saved = await pool.query(`UPDATE reader_entries e
    SET full_content = $3, full_content_rich = $4::jsonb, fulltext_error = '', fulltext_attempt_at = NOW(), fulltext_source_url = $5,
      author_name = COALESCE(NULLIF($6, ''), e.author_name),
      author_url = COALESCE(NULLIF($7, ''), e.author_url),
      discussion_url = COALESCE(NULLIF($8, ''), e.discussion_url)
    FROM reader_feeds f WHERE e.id = $1 AND e.feed_id = f.id AND f.user_id = $2 AND e.url = $5
      AND f.fulltext_policy ${always ? "= 'always'" : "<> 'rss_only'"}
    RETURNING e.full_content, e.revision, e.reading_position AS position, e.position_updated_at, e.position_device`,
  [entryId, userId, content, JSON.stringify(rich), url, metadata.author_name, metadata.author_url, metadata.discussion_url]);
  if (!saved.rows.length) throw failure(409, 'Story or full-text policy changed during extraction.');
  return { row: saved.rows[0], rich };
}

async function fetchAndStoreArticle(pool, userId, entryId, url, options = {}) {
  const article = await fetchArticle(url, options);
  return storeFetchedArticle(pool, userId, entryId, url, article, options);
}

async function populateAlwaysArticles(pool, userId, feedId, { resourceOpener, signal, active = () => true } = {}) {
  const entries = await pool.query(`SELECT e.id, e.url FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
    WHERE f.id = $1 AND f.user_id = $2 AND f.fulltext_policy = 'always' AND f.source_type = 'feed'
      AND e.url <> '' AND e.media_kind = 'article'
      AND (e.full_content = '' OR (e.fulltext_source_url <> '' AND e.fulltext_source_url <> e.url))
      AND (e.fulltext_error = '' OR e.fulltext_attempt_at < NOW() - INTERVAL '1 hour')
    ORDER BY e.fulltext_attempt_at ASC NULLS FIRST, e.created_at, e.id LIMIT $3`,
  [feedId, userId, ALWAYS_ARTICLE_LIMIT]);
  const budget = AbortSignal.timeout(20000);
  let failures = 0, attempted = 0;
  for (const entry of entries.rows) {
    if (!active()) throw new Error('Reader refresh stopped.');
    signal?.throwIfAborted();
    if (budget.aborted) break;
    const timeout = AbortSignal.timeout(6000);
    const requestSignal = AbortSignal.any([budget, timeout, ...(signal ? [signal] : [])]);
    let article;
    try {
      attempted++;
      article = await fetchArticle(entry.url, { resourceOpener, signal: requestSignal });
    }
    catch (error) {
      if (!active() || signal?.aborted) throw error;
      if (error.status === 429) { attempted--; break; }
      failures++;
      console.error('[Reader] Publisher extraction failed:', error.status ? error.message : 'internal error');
      await pool.query(`UPDATE reader_entries e SET fulltext_error = $4, fulltext_attempt_at = NOW()
        FROM reader_feeds f WHERE e.id = $1 AND e.feed_id = f.id AND f.user_id = $2
          AND e.url = $3 AND f.fulltext_policy = 'always'`,
      [entry.id, userId, entry.url, requestSignal.aborted ? 'Publisher extraction timed out.' : error.status ? error.message : 'Publisher extraction failed.']);
      continue;
    }
    await storeFetchedArticle(pool, userId, entry.id, entry.url, article, { signal: requestSignal, active, always: true });
  }
  return { attempted, failures };
}

async function saveFeed(pool, userId, feed, { feedId, folder = '', kind, active = () => true } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM social_users WHERE id = $1 FOR UPDATE', [userId]);
    if (!active()) throw new Error('Reader refresh stopped.');
    const result = feedId
      ? await client.query(`UPDATE reader_feeds SET publisher_title = $3, title = COALESCE(title_override, $3), updated_at = NOW(), last_error = '',
          kind = CASE WHEN kind_source <> 'manual' AND $4 <> 'article' THEN $4 ELSE kind END,
          kind_source = CASE WHEN kind_source <> 'manual' AND $4 <> 'article' THEN 'auto' ELSE kind_source END
          WHERE id = $1 AND user_id = $2 AND source_type = 'feed' RETURNING id, source_rules`, [feedId, userId, feed.title, feed.kind || 'article'])
      : await client.query(`INSERT INTO reader_feeds (user_id, url, title, publisher_title, folder, kind, kind_source)
          VALUES ($1, $2, $3, $3, $4, $5, $6)
          ON CONFLICT (user_id, url) DO UPDATE SET publisher_title = EXCLUDED.publisher_title,
            title = COALESCE(reader_feeds.title_override, EXCLUDED.publisher_title), updated_at = NOW(), last_error = '',
            kind = CASE WHEN EXCLUDED.kind_source = 'manual' OR
              (reader_feeds.kind_source <> 'manual' AND EXCLUDED.kind <> 'article')
              THEN EXCLUDED.kind ELSE reader_feeds.kind END,
            kind_source = CASE WHEN EXCLUDED.kind_source = 'manual' OR
              (reader_feeds.kind_source <> 'manual' AND EXCLUDED.kind <> 'article')
              THEN EXCLUDED.kind_source ELSE reader_feeds.kind_source END
          WHERE reader_feeds.source_type = 'feed' RETURNING id, source_rules`,
      [userId, feed.url, feed.title, folder, kind || feed.kind || 'article', kind ? 'manual' : 'auto']);
    if (!result.rows.length) throw failure(feedId ? 404 : 409, feedId ? 'Feed not found.' : 'This URL cannot be used as a subscription.');
    const prior = await client.query('SELECT 1 FROM reader_entries WHERE feed_id = $1 LIMIT 1', [result.rows[0].id]);
    const initial = !prior.rows.length;
    const settings = await client.query('SELECT arrival, play_order FROM reader_show_media_settings WHERE feed_id = $1', [result.rows[0].id]);
    const { arrival = 'new', play_order: playOrder = 'newest' } = settings.rows[0] || {};
    const insertedAudio = [], initialNew = [];
    let blocked = 0, muted = 0;
    for (const entry of feed.entries) {
      if (!active()) throw new Error('Reader refresh stopped.');
      const visibility = evaluateRules(result.rows[0].source_rules, entry);
      if (visibility === 'blocked') blocked++;
      if (visibility === 'muted') muted++;
      const params = [result.rows[0].id, entry.key, entry.title, entry.url, entry.content, entry.published, entry.audio || '', entry.image || '',
        entry.media_kind || (entry.audio ? 'audio' : 'article'), entry.audio && arrival === 'new' && !initial ? 'new' : 'library',
        entry.author_name || '', entry.author_url || '', entry.discussion_url || '', entry.rich ? JSON.stringify(entry.rich) : null, visibility];
      const inserted = await client.query(`INSERT INTO reader_entries (feed_id, entry_key, title, url, content, published_at, audio_url, image_url, media_kind, podcast_state, author_name, author_url, discussion_url, content_rich, source_visibility, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15, clock_timestamp()) ON CONFLICT (feed_id, entry_key)
        DO NOTHING RETURNING id, published_at, created_at`, params);
      if (inserted.rows.length && entry.audio && visibility === 'normal' && arrival === 'up_next') insertedAudio.push(inserted.rows[0]);
      if (inserted.rows.length && entry.audio && visibility === 'normal' && arrival === 'new' && initial) initialNew.push(inserted.rows[0]);
      if (!inserted.rows.length) await client.query(`UPDATE reader_entries SET title = $3, url = $4, content = $5,
        fulltext_source_url = CASE WHEN full_content <> '' AND fulltext_source_url = '' THEN url ELSE fulltext_source_url END,
        fulltext_error = CASE WHEN url IS DISTINCT FROM $4 THEN '' ELSE fulltext_error END,
        fulltext_attempt_at = CASE WHEN url IS DISTINCT FROM $4 THEN NULL ELSE fulltext_attempt_at END,
        published_at = $6, audio_url = $7, image_url = $8, media_kind = $9,
        author_name = $10, author_url = $11, discussion_url = $12, content_rich = $13::jsonb, source_visibility = $14 WHERE feed_id = $1 AND entry_key = $2`,
      [...params.slice(0, 9), ...params.slice(10)]);
    }
    await client.query('UPDATE reader_feeds SET rules_blocked = $2, rules_muted = $3 WHERE id = $1',
      [result.rows[0].id, blocked, muted]);
    if (initialNew.length) {
      initialNew.sort((a, b) => {
        const left = a.published_at ? new Date(a.published_at).getTime() : -Infinity;
        const right = b.published_at ? new Date(b.published_at).getTime() : -Infinity;
        return right - left || a.id.localeCompare(b.id);
      });
      await client.query("UPDATE reader_entries SET podcast_state = 'new' WHERE id = $1", [initialNew[0].id]);
    }
    if (insertedAudio.length) {
      const existing = await client.query('SELECT COUNT(*)::integer AS count, COALESCE(MAX(position), 0)::integer AS last FROM reader_podcast_queue WHERE user_id = $1', [userId]);
      if (existing.rows[0].count + insertedAudio.length > 100) throw failure(409, 'Podcast queue is full; feed was not refreshed.');
      insertedAudio.sort((a, b) => {
        const difference = new Date(a.published_at || a.created_at) - new Date(b.published_at || b.created_at);
        return (playOrder === 'oldest' ? difference : -difference) || a.id.localeCompare(b.id);
      });
      for (const [index, entry] of insertedAudio.entries()) {
        await client.query('INSERT INTO reader_podcast_queue (user_id, entry_id, position) VALUES ($1, $2, $3)',
          [userId, entry.id, existing.rows[0].last + index + 1]);
      }
      await client.query(`INSERT INTO reader_podcast_queue_revisions (user_id, revision) VALUES ($1, 1)
        ON CONFLICT (user_id) DO UPDATE SET revision = reader_podcast_queue_revisions.revision + 1`, [userId]);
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
  getEmbeddings = () => null, getTimeZone = () => 'UTC', now = null,
  resourceOpener = openPublicResource, getTubeQrReadiness }) {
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
  const bookProviderLimiter = rateLimit({
    windowMs: 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many book provider requests; try again shortly.' },
  });
  const activeAudio = new Map();
  const activeImages = new Map();
  let imageRequests = 0;
  let relatedActive = false, activeArticles = 0;
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    next();
  });
  router.use('/media', createReaderMediaRouter({ getPool, getUser, getAi, resourceOpener, getTubeQrReadiness }));
  const handle = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(error => {
    console.error('[Reader] Request failed:', error.status ? error.message : 'internal error');
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Reader request failed.' });
  });
  const readTimeZone = () => {
    try { return siteTime.resolve({ siteTimeZone: getTimeZone() }).siteTimeZone; }
    catch (error) {
      if (error instanceof RangeError) throw failure(503, 'Reader site timezone configuration is invalid.');
      throw error;
    }
  };
  const readInstant = async client => now ? now() : (await client.query('SELECT clock_timestamp() AS instant')).rows[0].instant;
  const preferenceResponse = row => ({
    preferences: { ...row.preferences, reading: { ...readingDefaults, ...row.preferences.reading },
      today: { ...todayDefaults, ...row.preferences.today }, listen: { ...listenDefaults, ...row.preferences.listen },
      books: { ...booksDefaults, ...row.preferences.books }, ai: { ...aiDefaults, ...row.preferences.ai },
      watch_tv: { ...watchTvDefaults, ...row.preferences.watch_tv } },
    revision: row.revision,
  });
  const readingEntry = entry => {
    const safe = { ...entry };
    delete safe.content_rich;
    delete safe.full_content_rich;
    const content = entryContent(entry);
    if (entry.fulltext_policy === 'rss_only') safe.full_content = '';
    return { ...safe, reading_content: content, ...positionState(entry.position, content) };
  };
  router.get('/preferences', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query('SELECT preferences, revision FROM reader_preferences WHERE user_id = $1', [user.id]);
    res.json(preferenceResponse(result.rows[0] || { preferences: {}, revision: 0 }));
  }));
  router.patch('/preferences', handle(async (req, res) => {
    const { revision, changes } = req.body || {};
    const reading = changes?.reading;
    const today = changes?.today;
    const listen = changes?.listen;
    const books = changes?.books;
    const ai = changes?.ai;
    const watchTv = changes?.watch_tv;
    const validObject = value => value && typeof value === 'object' && !Array.isArray(value);
    if (!Number.isInteger(revision) || revision < 0 || revision >= 2147483647
        || !validObject(changes) || !Object.keys(changes).length
        || Object.keys(changes).some(key => !['reading', 'today', 'listen', 'books', 'ai', 'watch_tv'].includes(key))
        || watchTv !== undefined && (!validObject(watchTv) || !Object.keys(watchTv).length || Object.entries(watchTv).some(([key, value]) => {
          if (key === 'enabled') return typeof value !== 'boolean';
          if (key === 'lineup_url' || key === 'guide_url') return typeof value !== 'string' || value !== '' && !publicHttpUrl(value);
          return true;
        }))
        || ai !== undefined && (!validObject(ai) || Object.keys(ai).length !== 1 || !Array.isArray(ai.hidden)
          || ai.hidden.some(kind => !['summary', 'today', 'digest'].includes(kind))
          || new Set(ai.hidden).size !== ai.hidden.length)
        || books !== undefined && (!validObject(books) || !Object.keys(books).length || Object.entries(books).some(([key, value]) => {
          if (key === 'annual_goal') return !Number.isInteger(value) || value < 0 || value > 10000;
          if (key === 'catalog_url') return !providerUrl(value);
          if (key === 'dictionary_url') return !providerUrl(value, true);
          return true;
        }))
        || listen !== undefined && (!validObject(listen) || !Object.keys(listen).length || Object.entries(listen).some(([key, value]) => {
          if (key === 'auto_download_limit') return !Number.isInteger(value) || value < 1 || value > 3;
          return !Object.hasOwn(listenDefaults, key) || typeof value !== 'boolean';
        }))
        || reading !== undefined && (!validObject(reading) || !Object.keys(reading).length || Object.entries(reading).some(([key, value]) => {
          if (key === 'fontSize') return typeof value !== 'number' || !Number.isFinite(value) || value < 12 || value > 36;
          if (key === 'lineHeight') return typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 3;
          return !Object.hasOwn(readingOptions, key) || !readingOptions[key].includes(value);
        }))
        || today !== undefined && (!validObject(today) || !Object.keys(today).length || Object.entries(today).some(([key, value]) => {
          if (key === 'evening' || key === 'weekend') return typeof value !== 'boolean';
          if (key === 'excluded_feed_ids') return !Array.isArray(value) || value.length > 500
            || value.some(id => typeof id !== 'string' || !uuid.test(id)) || new Set(value.map(id => id.toLowerCase())).size !== value.length;
          if (key === 'excluded_folders') return !Array.isArray(value) || value.length > 500
            || value.some(folder => typeof folder !== 'string' || folder.length > 80)
            || new Set(value).size !== value.length;
          if (key === 'feed_weights') return !validObject(value) || Object.entries(value).length > 500
            || Object.entries(value).some(([id, weight]) => !uuid.test(id)
              || typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 3)
            || new Set(Object.keys(value).map(id => id.toLowerCase())).size !== Object.keys(value).length;
          return true;
        }))) throw failure(400, 'Invalid Reader preferences.');
    const user = await getUser(req.session);
    const pool = getPool();
    const normalizedToday = today ? { ...today } : {};
    if (today?.excluded_feed_ids) normalizedToday.excluded_feed_ids = today.excluded_feed_ids.map(id => id.toLowerCase());
    if (today?.feed_weights) normalizedToday.feed_weights = Object.fromEntries(
      Object.entries(today.feed_weights).map(([id, weight]) => [id.toLowerCase(), weight]));
    const feedIds = [...new Set([...(normalizedToday.excluded_feed_ids || []), ...Object.keys(normalizedToday.feed_weights || {})])];
    const updated = await editions.transaction(pool, user.id, async client => {
      if (feedIds.length) {
        const owned = await client.query('SELECT id FROM reader_feeds WHERE user_id = $1 AND id = ANY($2::uuid[])', [user.id, feedIds]);
        if (owned.rows.length !== feedIds.length) throw failure(400, 'Feed preferences must name your feeds.');
      }
      await client.query('INSERT INTO reader_preferences (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [user.id]);
      const result = await client.query(`UPDATE reader_preferences SET
        preferences = jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(preferences, '{reading}', COALESCE(preferences->'reading', '{}'::jsonb) || $3::jsonb),
          '{today}', COALESCE(preferences->'today', '{}'::jsonb) || $4::jsonb),
          '{listen}', COALESCE(preferences->'listen', '{}'::jsonb) || $5::jsonb),
          '{books}', COALESCE(preferences->'books', '{}'::jsonb) || $6::jsonb),
          '{ai}', COALESCE(preferences->'ai', '{}'::jsonb) || $7::jsonb),
          '{watch_tv}', COALESCE(preferences->'watch_tv', '{}'::jsonb) || $8::jsonb),
        revision = revision + 1 WHERE user_id = $1 AND revision = $2 RETURNING preferences, revision`,
      [user.id, revision, JSON.stringify(reading || {}), JSON.stringify(normalizedToday), JSON.stringify(listen || {}),
        JSON.stringify(books || {}), JSON.stringify(ai || {}), JSON.stringify(watchTv || {})]);
      if (!result.rows.length) throw failure(409, 'Reader preferences changed on another device. Reload before saving.');
      return result.rows[0];
    });
    res.json(preferenceResponse(updated));
  }));
  router.get('/feeds', handle(async (req, res) => {
    const user = await getUser(req.session);
    const { folder, kind } = req.query;
    if (folder !== undefined && (typeof folder !== 'string' || folder.length > 80)
        || kind !== undefined && !['article', 'podcast', 'youtube'].includes(kind)) throw failure(400, 'Invalid source filter.');
    const result = await getPool().query(`SELECT id, url, title, folder, kind, kind_source, auto_refresh, fulltext_policy, source_color, last_attempt_at, last_error, updated_at
      FROM reader_feeds WHERE user_id = $1 AND source_type = 'feed'
      AND ($2::text IS NULL OR folder = $2) AND ($3::text IS NULL OR kind = $3)
      ORDER BY folder, title, id`, [user.id, folder ?? null, kind ?? null]);
    res.json({ feeds: result.rows, refresh: getRefreshStatus() });
  }));
  router.get('/folders', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT folder, count(*)::integer AS feeds,
      count(*) FILTER (WHERE last_error <> '')::integer AS failing
      FROM reader_feeds WHERE user_id = $1 AND source_type = 'feed' GROUP BY folder ORDER BY folder`, [user.id]);
    res.json({ folders: result.rows });
  }));
  router.patch('/folders', handle(async (req, res) => {
    const { from, to } = req.body || {};
    if (typeof from !== 'string' || !from.trim() || from !== from.trim() || from.length > 80
        || typeof to !== 'string' || to !== to.trim() || to.length > 80 || from === to) {
      throw failure(400, 'Invalid folder rename.');
    }
    const user = await getUser(req.session);
    const updated = await editions.transaction(getPool(), user.id, async client => {
      const feeds = await client.query("SELECT id FROM reader_feeds WHERE user_id = $1 AND folder = $2 AND source_type = 'feed' ORDER BY id", [user.id, from]);
      if (!feeds.rows.length) throw failure(404, 'Folder not found.');
      if (to) {
        const target = await client.query("SELECT 1 FROM reader_feeds WHERE user_id = $1 AND folder = $2 AND source_type = 'feed' LIMIT 1", [user.id, to]);
        if (target.rows.length) throw failure(409, 'Destination folder already exists.');
      }
      const pref = await client.query('SELECT preferences FROM reader_preferences WHERE user_id = $1', [user.id]);
      const today = pref.rows[0]?.preferences?.today || {};
      const layouts = pref.rows[0]?.preferences?.view_layouts;
      const oldLayoutKey = 'folder:' + from, newLayoutKey = 'folder:' + to;
      const moveLayout = layouts && typeof layouts === 'object' && !Array.isArray(layouts)
        && Object.hasOwn(layouts, oldLayoutKey);
      const excludedFolders = today.excluded_folders || [];
      const sourceExcluded = excludedFolders.includes(from);
      if (excludedFolders.includes(to) && !sourceExcluded) {
        throw failure(409, 'The destination is excluded from Today; update Today preferences before moving this folder.');
      }
      if (sourceExcluded) {
        const nextFolders = excludedFolders.filter(folder => folder !== from);
        const nextIds = [...new Set([...(today.excluded_feed_ids || []),
          ...(!to && !excludedFolders.includes('') ? feeds.rows.map(feed => feed.id) : [])])];
        if (nextIds.length > 500) throw failure(409, 'Too many excluded feeds to ungroup safely.');
        if (to && !nextFolders.includes(to)) nextFolders.push(to);
        today.excluded_folders = nextFolders;
        today.excluded_feed_ids = nextIds;
      }
      if (sourceExcluded || moveLayout) {
        const nextPreferences = { ...pref.rows[0].preferences };
        if (sourceExcluded) nextPreferences.today = today;
        if (moveLayout) {
          const nextLayouts = { ...layouts };
          if (!Object.hasOwn(nextLayouts, newLayoutKey)) nextLayouts[newLayoutKey] = nextLayouts[oldLayoutKey];
          delete nextLayouts[oldLayoutKey];
          nextPreferences.view_layouts = nextLayouts;
        }
        await client.query('UPDATE reader_preferences SET preferences = $2::jsonb, revision = revision + 1 WHERE user_id = $1',
          [user.id, JSON.stringify(nextPreferences)]);
      }
      await client.query("UPDATE reader_feeds SET folder = $3 WHERE user_id = $1 AND folder = $2 AND source_type = 'feed'", [user.id, from, to]);
      if (to) await client.query(`UPDATE reader_saved_views SET filters = jsonb_set(filters, '{folder}', to_jsonb($3::text)),
        revision = revision + 1, updated_at = NOW() WHERE user_id = $1 AND filters->>'folder' = $2`,
      [user.id, 'g:' + from, 'g:' + to]);
      return feeds.rows.length;
    });
    res.json({ from, to, updated });
  }));
  router.post('/discover', articleLimiter, handle(async (req, res) => {
    await getUser(req.session);
    res.json(await discoverSource(req.body?.url, { opener: resourceOpener, parseFeed }));
  }));
  router.get('/views', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT id, name, query, filters, revision, created_at, updated_at
      FROM reader_saved_views WHERE user_id = $1 ORDER BY created_at, id`, [user.id]);
    res.json({ views: result.rows });
  }));
  const validViewName = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 100;
  const validViewQuery = value => typeof value === 'string' && value.length <= 200;
  const viewFilters = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const keys = ['feed_id', 'folder', 'kind', 'read', 'saved'];
    if (Object.keys(value).some(key => !keys.includes(key) || typeof value[key] !== 'string')) return null;
    const result = {};
    for (const key of keys) {
      const item = value[key];
      if (!item) continue;
      if (key === 'feed_id' && !uuid.test(item)
          || key === 'folder' && item !== 'u:' && !(item.startsWith('g:') && item.length > 2 && item.length <= 82)
          || key === 'kind' && !['article', 'podcast', 'youtube'].includes(item)
          || ['read', 'saved'].includes(key) && !['true', 'false'].includes(item)) return null;
      result[key] = item;
    }
    return result;
  };
  const validViewScope = (query, filters) => validViewQuery(query) && filters
    && (query.trim().length > 0 || Object.keys(filters).length > 0);
  router.post('/views', handle(async (req, res) => {
    const { id = randomUUID(), name, query, filters = {} } = req.body || {};
    const scope = viewFilters(filters);
    if (!uuid.test(id) || !validViewName(name) || !validViewScope(query, scope)) throw failure(400, 'Invalid saved view.');
    const user = await getUser(req.session);
    const view = await editions.transaction(getPool(), user.id, async client => {
      const existing = await client.query('SELECT id, name, query, filters, revision, created_at, updated_at FROM reader_saved_views WHERE id = $1 AND user_id = $2', [id, user.id]);
      if (existing.rows.length) {
        const row = existing.rows[0];
        if (row.name !== name.trim() || row.query !== query
            || JSON.stringify(viewFilters(row.filters)) !== JSON.stringify(scope)) throw failure(409, 'Saved view ID is already in use.');
        return { row, created: false };
      }
      const count = await client.query('SELECT count(*)::integer AS count FROM reader_saved_views WHERE user_id = $1', [user.id]);
      if (count.rows[0].count >= 100) throw failure(409, 'Saved view limit reached.');
      const inserted = await client.query(`INSERT INTO reader_saved_views (id, user_id, name, query, filters)
        VALUES ($1, $2, $3, $4, $5::jsonb) ON CONFLICT (id) DO NOTHING
        RETURNING id, name, query, filters, revision, created_at, updated_at`, [id, user.id, name.trim(), query, JSON.stringify(scope)]);
      if (!inserted.rows.length) throw failure(409, 'Saved view ID is already in use.');
      return { row: inserted.rows[0], created: true };
    });
    res.status(view.created ? 201 : 200).json(view.row);
  }));
  router.patch('/views/:id', handle(async (req, res) => {
    const { revision, name, query, filters } = req.body || {};
    const scope = filters === undefined ? undefined : viewFilters(filters);
    if (!uuid.test(req.params.id) || !Number.isInteger(revision) || revision < 0 || revision >= 2147483647
        || name === undefined && query === undefined && filters === undefined || name !== undefined && !validViewName(name)
        || query !== undefined && !validViewQuery(query) || filters !== undefined && !scope) throw failure(400, 'Invalid saved view.');
    const user = await getUser(req.session);
    const row = await editions.transaction(getPool(), user.id, async client => {
      const existing = await client.query('SELECT revision, query, filters FROM reader_saved_views WHERE id = $1 AND user_id = $2', [req.params.id, user.id]);
      if (!existing.rows.length) throw failure(404, 'Saved view not found.');
      if (existing.rows[0].revision !== revision) throw failure(409, 'Saved view changed on another device.');
      if (!validViewScope(query ?? existing.rows[0].query, scope ?? viewFilters(existing.rows[0].filters))) throw failure(400, 'Invalid saved view.');
      const result = await client.query(`UPDATE reader_saved_views SET name = COALESCE($3, name), query = COALESCE($4, query),
        filters = COALESCE($5::jsonb, filters),
        revision = revision + 1, updated_at = NOW() WHERE id = $1 AND user_id = $2
        RETURNING id, name, query, filters, revision, created_at, updated_at`,
      [req.params.id, user.id, name === undefined ? null : name.trim(), query ?? null, scope === undefined ? null : JSON.stringify(scope)]);
      return result.rows[0];
    });
    res.json(row);
  }));
  router.delete('/views/:id', handle(async (req, res) => {
    const { revision } = req.body || {};
    if (!uuid.test(req.params.id) || !Number.isInteger(revision) || revision < 0) throw failure(400, 'Invalid saved view.');
    const user = await getUser(req.session);
    await editions.transaction(getPool(), user.id, async client => {
      const existing = await client.query('SELECT revision FROM reader_saved_views WHERE id = $1 AND user_id = $2', [req.params.id, user.id]);
      if (!existing.rows.length) throw failure(404, 'Saved view not found.');
      if (existing.rows[0].revision !== revision) throw failure(409, 'Saved view changed on another device.');
      await client.query('DELETE FROM reader_saved_views WHERE id = $1 AND user_id = $2', [req.params.id, user.id]);
    });
    res.json({ id: req.params.id });
  }));
  router.get('/entries', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await findEntries(getPool(), user.id, req.query);
    res.json({ ...result, entries: result.entries.map(readingEntry) });
  }));
  router.post('/entries/save-url', articleLimiter, handle(async (req, res) => {
    if (typeof req.body?.url !== 'string' || req.body.url.length > 2048) throw failure(400, 'Enter a public story URL.');
    let url;
    try { url = normalizeBrowserTaskUrl(req.body.url); }
    catch { throw failure(400, 'Enter a public story URL.'); }
    if (!url) throw failure(400, 'Enter a public story URL.');
    const user = await getUser(req.session);
    if (activeArticles >= 2) throw failure(429, 'Publisher text extraction is busy.');
    activeArticles++;
    const controller = new AbortController();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', onClose);
    let extracted, extractionError = '';
    try {
      try { extracted = await fetchArticle(url, { resourceOpener, signal: controller.signal }); }
      catch (error) {
        if (controller.signal.aborted || error.status === 400) throw error;
        extractionError = error.status ? error.message : 'Publisher extraction failed.';
      }
      controller.signal.throwIfAborted();
      const entry = await editions.transaction(getPool(), user.id, async client => {
        const source = await client.query(`INSERT INTO reader_feeds (user_id, url, title, source_type)
          VALUES ($1, 'urn:athena:reader:saved', 'Read later', 'saved')
          ON CONFLICT (user_id, url) DO NOTHING RETURNING id`, [user.id]);
        const existingSource = source.rows[0] || (await client.query(`SELECT id FROM reader_feeds
          WHERE user_id = $1 AND url = 'urn:athena:reader:saved' AND source_type = 'saved'`, [user.id])).rows[0];
        if (!existingSource) throw failure(409, 'Read-later source conflicts with an existing subscription.');
        const saved = await client.query(`INSERT INTO reader_entries
          (feed_id, entry_key, title, url, is_saved, full_content, full_content_rich, fulltext_error, fulltext_attempt_at,
            author_name, author_url, discussion_url)
          VALUES ($1, $2, $3, $2, true, $4, $5::jsonb, $6, NOW(), $7, $8, $9)
          ON CONFLICT (feed_id, entry_key) DO UPDATE SET is_saved = true,
            revision = reader_entries.revision + CASE WHEN reader_entries.is_saved THEN 0 ELSE 1 END,
            title = CASE WHEN $4 <> '' THEN EXCLUDED.title ELSE reader_entries.title END,
            full_content = CASE WHEN $4 <> '' THEN EXCLUDED.full_content ELSE reader_entries.full_content END,
            full_content_rich = CASE WHEN $4 <> '' THEN EXCLUDED.full_content_rich ELSE reader_entries.full_content_rich END,
            fulltext_error = EXCLUDED.fulltext_error, fulltext_attempt_at = NOW(),
            author_name = COALESCE(NULLIF(EXCLUDED.author_name, ''), reader_entries.author_name),
            author_url = COALESCE(NULLIF(EXCLUDED.author_url, ''), reader_entries.author_url),
            discussion_url = COALESCE(NULLIF(EXCLUDED.discussion_url, ''), reader_entries.discussion_url)
          RETURNING id, feed_id, title, url, content, full_content, content_rich, full_content_rich,
            author_name, author_url, discussion_url, is_saved, revision, fulltext_error, fulltext_attempt_at, reading_position AS position`,
        [existingSource.id, url, extracted?.title || url, extracted?.content || '',
          extracted ? JSON.stringify(extracted.rich) : null, extractionError, extracted?.metadata.author_name || '',
          extracted?.metadata.author_url || '', extracted?.metadata.discussion_url || '']);
        return saved.rows[0];
      });
      res.status(201).json({ state: extractionError ? 'failed' : 'extracted', entry: readingEntry(entry) });
    } finally {
      res.off('close', onClose);
      activeArticles--;
    }
  }));
  router.get('/entries/:id', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid story.');
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT e.id, e.feed_id, e.title, e.url, e.content, e.full_content,
        e.content_rich, e.full_content_rich, e.author_name, e.author_url, e.discussion_url,
        e.fulltext_error, e.fulltext_attempt_at, e.is_read, e.is_saved, e.progress, e.revision,
        e.reading_position AS position, e.position_updated_at, e.position_device,
        e.published_at, e.media_kind, (e.image_url <> '') AS has_image, f.title AS feed_title, f.folder, f.fulltext_policy
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id WHERE e.id = $1 AND f.user_id = $2`,
    [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Entry not found.');
    res.json({ ...readingEntry(result.rows[0]), also: await relatedCluster(getPool(), user.id, req.params.id) });
  }));
  async function snapshotEdition(userId, { issueId, replace = false } = {}) {
    return editions.transaction(getPool(), userId, async client => {
      const prefs = await client.query('SELECT preferences FROM reader_preferences WHERE user_id = $1', [userId]);
      const timezone = readTimeZone();
      const instant = await readInstant(client);
      const today = { ...prefs.rows[0]?.preferences?.today, local_date: editions.localDate(instant, timezone) };
      if (!issueId && !replace) await editions.ensureDue(client, userId, timezone, instant, today);
      let issue = issueId ? await editions.readIssue(client, userId, issueId) : await editions.currentIssue(client, userId);
      if (replace || !issue) {
        if (replace && !(await editions.candidates(client, userId, today)).total) {
          throw failure(409, 'Nothing new to bind.');
        }
        issue = await editions.insertIssue(client, userId, timezone, replace ? 'manual' : 'initial', instant, today);
      }
      const entries = (await editions.entriesForIssue(client, userId, issue)).map(entry => {
        const snapshot = issue.cards?.[entry.id] || editions.cardSnapshot(entry);
        const { image_source, ...card } = snapshot;
        const live = { ...entry };
        delete live.image_url;
        return readingEntry({ ...live, title: card.title, feed_title: card.feed_title, folder: card.folder,
          feed_url: card.feed_url, published_at: card.published_at, url: card.url, has_image: !!image_source,
          card: { ...card, image_url: image_source
            ? `/social/api/reader/entries/${entry.id}/image?edition=${issue.id}` : null } });
      });
      const latest = await editions.currentIssue(client, userId);
      const newCount = issue.bound_at
        ? (await editions.candidates(client, userId, today, issue.arrival_watermark, issue.entry_ids)).total : null;
      const week = await client.query(`SELECT to_char(e.read_at AT TIME ZONE $2, 'YYYY-MM-DD') AS date, COUNT(*)::integer AS count
        FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
        WHERE f.user_id = $1 AND e.is_read AND e.read_at IS NOT NULL
          AND (e.read_at AT TIME ZONE $2)::date BETWEEN $3::date - 6 AND $3::date
        GROUP BY 1`, [userId, timezone, today.local_date]);
      const held = await client.query(`SELECT h.entry_id, h.issue_id AS edition_id, h.release_date, e.title, e.feed_id
        FROM reader_held_entries h JOIN reader_entries e ON e.id = h.entry_id
        WHERE h.user_id = $1 AND h.release_date > $2::date ORDER BY h.release_date, h.entry_id`,
      [userId, today.local_date]);
      const counts = new Map(week.rows.map(row => [row.date, row.count]));
      const end = new Date(`${today.local_date}T12:00:00Z`);
      const readingWeek = Array.from({ length: 7 }, (_, index) => {
        const day = new Date(end.getTime() - (6 - index) * 86400000).toISOString().slice(0, 10);
        return { date: day, read: counts.get(day) || 0 };
      });
      const edition = editions.publicIssue(issue);
      const visibleIds = new Set(entries.map(entry => entry.id));
      if (!prefs.rows[0]?.preferences?.ai?.hidden?.includes('today')
          && issue.ai_note?.lines?.every(line => line.ids.every(id => visibleIds.has(id)))) edition.ai_note = issue.ai_note;
      return { entries, edition, new_count: newCount,
        new_edition: latest && latest.id !== issue.id ? editions.publicIssue(latest) : null,
        completion: { total: entries.length, read: entries.filter(entry => entry.is_read).length,
          remaining: entries.filter(entry => !entry.is_read).length }, reading_week: readingWeek,
        held_for_tomorrow: held.rows.map(row => ({ ...row,
          release_date: row.release_date instanceof Date ? row.release_date.toISOString().slice(0, 10) : String(row.release_date).slice(0, 10) })) };
    });
  }
  async function generateReaderText(source, instruction) {
    return generateText(getAi, source, instruction);
  }
  router.use('/ai', createReaderAiRouter({ getPool, getUser, getEmbeddings, generateReaderText, snapshotEdition, aiLimiter }));
  router.get('/edition', handle(async (req, res) => {
    if (req.query.issue !== undefined && (typeof req.query.issue !== 'string' || !uuid.test(req.query.issue))) {
      throw failure(400, 'Invalid edition.');
    }
    const user = await getUser(req.session);
    res.json(await snapshotEdition(user.id, { issueId: req.query.issue }));
  }));
  router.post('/edition/refresh', handle(async (req, res) => {
    const user = await getUser(req.session);
    res.json(await snapshotEdition(user.id, { replace: true }));
  }));
  router.get('/editions', handle(async (req, res) => {
    const user = await getUser(req.session);
    const current = await editions.currentIssue(getPool(), user.id);
    const result = await getPool().query(`SELECT * FROM reader_issues WHERE user_id = $1 AND id <> $2
      ORDER BY bound_at DESC NULLS LAST, edition_date DESC, issue_order DESC LIMIT 14`, [user.id, current?.id || null]);
    res.json({ editions: result.rows.map(row => ({ ...editions.publicIssue(row), stories: row.entry_ids.length })) });
  }));
  async function changeIssue(req, operation) {
    const { edition_id: id, revision, entry_id: suppliedEntryId } = req.body || {};
    if (typeof id !== 'string' || !uuid.test(id) || !Number.isInteger(revision) || revision < 0
        || revision >= 2147483647 || operation !== 'add' && (typeof suppliedEntryId !== 'string' || !uuid.test(suppliedEntryId))) {
      throw failure(400, 'Invalid edition change.');
    }
    const entryId = suppliedEntryId?.toLowerCase();
    const user = await getUser(req.session);
    await editions.transaction(getPool(), user.id, async client => {
      const result = await client.query('SELECT * FROM reader_issues WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, user.id]);
      if (!result.rows.length) throw failure(404, 'Edition not found.');
      const issue = result.rows[0];
      if (issue.revision !== revision) throw failure(409, 'Edition changed on another device.');
      const instant = await readInstant(client);
      const sections = issue.sections.map(section => ({ ...section, entry_ids: [...section.entry_ids] }));
      const cards = { ...issue.cards };
      let cover = issue.cover_entry_id;
      let changed = false;
      if (operation === 'add') {
        if (!issue.bound_at) throw failure(409, 'The original edition time is unknown.');
        const prefs = await client.query('SELECT preferences FROM reader_preferences WHERE user_id = $1', [user.id]);
        const today = { ...prefs.rows[0]?.preferences?.today, local_date: editions.localDate(instant, readTimeZone()) };
        const arrivals = (await editions.candidates(client, user.id, today, issue.arrival_watermark, issue.entry_ids))
          .entries.slice(0, Math.max(0, 200 - issue.entry_ids.length));
        if (!arrivals.length) throw failure(409, 'No additional stories are available.');
        let section = sections.find(item => item.kind === 'arrivals');
        if (!section) {
          section = { id: 'arrivals', title: 'New since this edition', kind: 'arrivals', entry_ids: [] };
          sections.push(section);
        }
        section.entry_ids.push(...arrivals.map(entry => entry.id));
        for (const entry of arrivals) cards[entry.id] = editions.cardSnapshot(entry);
        if (!cover) cover = arrivals[0].id;
        changed = true;
      } else if (operation === 'unhold') {
        const date = editions.localDate(instant, readTimeZone());
        await client.query('DELETE FROM reader_held_entries WHERE user_id = $1 AND release_date <= $2::date', [user.id, date]);
        const held = await client.query(`SELECT * FROM reader_held_entries
          WHERE user_id = $1 AND entry_id = $2 FOR UPDATE`, [user.id, entryId]);
        if (held.rows.length) {
          const item = held.rows[0];
          if (item.issue_id !== issue.id) throw failure(409, 'This story was held from another edition.');
          let section = sections.find(section => section.id === item.section_id);
          if (!section) {
            section = { id: item.section_id, title: item.section_title, kind: item.section_kind, entry_ids: [] };
            sections.splice(Math.min(item.section_index, sections.length), 0, section);
          }
          if (!issue.entry_ids.includes(entryId)) section.entry_ids.splice(Math.min(item.position, section.entry_ids.length), 0, entryId);
          if (!cover) cover = entryId;
          await client.query('DELETE FROM reader_held_entries WHERE user_id = $1 AND entry_id = $2', [user.id, entryId]);
          changed = true;
        }
      } else {
        const sectionIndex = sections.findIndex(section => section.entry_ids.includes(entryId));
        if (sectionIndex < 0) throw failure(404, 'Story is not in this edition.');
        const section = sections[sectionIndex];
        const position = section.entry_ids.indexOf(entryId);
        if (operation === 'hold') {
          const date = editions.localDate(instant, readTimeZone());
          await client.query('DELETE FROM reader_held_entries WHERE user_id = $1 AND release_date <= $2::date', [user.id, date]);
          const count = await client.query('SELECT COUNT(*)::integer AS count FROM reader_held_entries WHERE user_id = $1', [user.id]);
          if (count.rows[0].count >= 50) throw failure(409, 'Too many stories are held.');
          const tomorrow = new Date(`${date}T12:00:00Z`);
          tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
          await client.query(`INSERT INTO reader_held_entries
            (user_id, entry_id, issue_id, section_id, section_title, section_kind, section_index, position, release_date)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
            ON CONFLICT (user_id, entry_id) DO UPDATE SET issue_id = EXCLUDED.issue_id,
              section_id = EXCLUDED.section_id, section_title = EXCLUDED.section_title, section_kind = EXCLUDED.section_kind,
              section_index = EXCLUDED.section_index, position = EXCLUDED.position, release_date = EXCLUDED.release_date`,
          [user.id, entryId, issue.id, section.id, section.title, section.kind, sectionIndex, position,
            tomorrow.toISOString().slice(0, 10)]);
          section.entry_ids.splice(position, 1);
          if (cover === entryId) cover = null;
        } else {
          section.entry_ids.splice(position, 1);
          let top = sections.find(item => item.kind === 'top');
          if (!top) {
            top = { id: 'top', title: 'Top stories', kind: 'top', entry_ids: [] };
            sections.unshift(top);
          }
          top.entry_ids.unshift(entryId);
          cover = entryId;
        }
        changed = true;
      }
      if (changed) {
        const nonempty = sections.filter(section => section.entry_ids.length);
        const ids = nonempty.flatMap(section => section.entry_ids);
        if (!cover) cover = ids[0] || null;
        await client.query(`UPDATE reader_issues SET sections = $2::jsonb, entry_ids = $3::uuid[],
          cover_entry_id = $4, cards = $5::jsonb, ai_note = NULL, revision = revision + 1 WHERE id = $1`,
        [id, JSON.stringify(nonempty), ids, cover, JSON.stringify(cards)]);
      }
    });
    return snapshotEdition(user.id, { issueId: id });
  }
  for (const operation of ['add', 'lead', 'hold', 'unhold']) {
    router.post(`/edition/${operation}`, handle(async (req, res) => {
      res.json(await changeIssue(req, operation));
    }));
  }
  router.put('/edition/weights', handle(async (req, res) => {
    const { feed_id: suppliedId, revision, bump, weight } = req.body || {};
    if (typeof suppliedId !== 'string' || !uuid.test(suppliedId)
        || !Number.isInteger(revision) || revision < 0 || revision >= 2147483647
        || (bump === true) === (weight !== undefined)
        || bump !== undefined && bump !== true
        || weight !== undefined && (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 3)) {
      throw failure(400, 'Invalid feed weight.');
    }
    const user = await getUser(req.session);
    const feedId = suppliedId.toLowerCase();
    const result = await editions.transaction(getPool(), user.id, async client => {
      const feed = await client.query('SELECT id FROM reader_feeds WHERE id = $1 AND user_id = $2', [feedId, user.id]);
      if (!feed.rows.length) throw failure(404, 'Feed not found.');
      await client.query('INSERT INTO reader_preferences (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [user.id]);
      const current = (await client.query('SELECT preferences, revision FROM reader_preferences WHERE user_id = $1', [user.id])).rows[0];
      if (current.revision !== revision) throw failure(409, 'Reader preferences changed on another device. Reload before saving.');
      const weights = { ...current.preferences.today?.feed_weights };
      const before = weights[feedId] ?? 1;
      weights[feedId] = bump ? Math.max(0, before - 0.25) : weight;
      const updated = await client.query(`UPDATE reader_preferences SET
        preferences = jsonb_set(preferences, '{today}', COALESCE(preferences->'today', '{}'::jsonb) || $2::jsonb),
        revision = revision + 1 WHERE user_id = $1 RETURNING preferences, revision`,
      [user.id, JSON.stringify({ feed_weights: weights })]);
      return { before, ...preferenceResponse(updated.rows[0]) };
    });
    res.json(result);
  }));
  router.delete('/edition/weights', handle(async (req, res) => {
    const revision = req.body?.revision;
    if (!Number.isInteger(revision) || revision < 0 || revision >= 2147483647) throw failure(400, 'Invalid revision.');
    const user = await getUser(req.session);
    const result = await editions.transaction(getPool(), user.id, async client => {
      await client.query('INSERT INTO reader_preferences (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [user.id]);
      const updated = await client.query(`UPDATE reader_preferences SET
        preferences = jsonb_set(preferences, '{today}', COALESCE(preferences->'today', '{}'::jsonb) || '{"feed_weights":{}}'::jsonb),
        revision = revision + 1 WHERE user_id = $1 AND revision = $2 RETURNING preferences, revision`, [user.id, revision]);
      if (!updated.rows.length) throw failure(409, 'Reader preferences changed on another device. Reload before saving.');
      return preferenceResponse(updated.rows[0]);
    });
    res.json(result);
  }));
  router.post('/edition/digest', aiLimiter, handle(async (req, res) => {
    const user = await getUser(req.session);
    const { entries } = await snapshotEdition(user.id);
    if (!entries.length) throw failure(422, 'Today’s edition has no stories.');
    const source = entries.slice(0, 10).map(entry => `${entry.title}\n${entry.full_content || entry.content}`).join('\n\n');
    res.json({ ...await generateReaderText(source,
      'Write a concise digest of these stories. Identify uncertainty and do not invent facts.'), stories: Math.min(entries.length, 10) });
  }));
  router.post('/entries/:id/ai', aiLimiter, handle(async (req, res) => {
    const languages = { en: 'English', nl: 'Dutch', fr: 'French', de: 'German', es: 'Spanish' };
    const action = req.body?.action;
    if (!uuid.test(req.params.id) || !['summarize', 'translate'].includes(action)
        || action === 'translate' && !Object.hasOwn(languages, req.body?.language)) {
      throw failure(400, 'Invalid Reader AI request.');
    }
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT e.title, e.content,
      CASE WHEN f.fulltext_policy = 'rss_only' THEN '' ELSE e.full_content END AS full_content FROM reader_entries e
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
  router.get(['/entries/:id/image', '/entries/:id/assets/:assetId'], imageLimiter, handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid story.');
    if (req.params.assetId && !/^[0-9a-f]{64}$/.test(req.params.assetId)) throw failure(400, 'Invalid story image.');
    if (req.query.edition !== undefined && (typeof req.query.edition !== 'string' || !uuid.test(req.query.edition))) {
      throw failure(400, 'Invalid edition.');
    }
    const user = await getUser(req.session);
    const result = req.params.assetId
      ? await getPool().query(`SELECT e.content_rich, e.full_content_rich, e.full_content, f.fulltext_policy FROM reader_entries e
        JOIN reader_feeds f ON f.id = e.feed_id WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id])
      : req.query.edition
      ? await getPool().query(`SELECT CASE WHEN i.cards ? e.id::text THEN i.cards -> e.id::text ->> 'image_source'
          ELSE e.image_url END AS image_url
        FROM reader_issues i JOIN reader_entries e ON e.id = $1 AND e.id = ANY(i.entry_ids)
        JOIN reader_feeds f ON f.id = e.feed_id
        WHERE i.id = $3 AND i.user_id = $2 AND f.user_id = $2`, [req.params.id, user.id, req.query.edition])
      : await getPool().query(`SELECT e.image_url FROM reader_entries e
        JOIN reader_feeds f ON f.id = e.feed_id WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
    const imageUrl = req.params.assetId
      ? (result.rows[0]?.full_content && result.rows[0]?.fulltext_policy !== 'rss_only'
        ? result.rows[0]?.full_content_rich : result.rows[0]?.content_rich)?.images?.[req.params.assetId]
      : result.rows[0]?.image_url;
    if (typeof imageUrl !== 'string' || !imageUrl) throw failure(404, 'Story image not found.');
    if (imageRequests >= 8 || (activeImages.get(user.id) || 0) >= 4) throw failure(429, 'Reader images are busy.');
    imageRequests++;
    activeImages.set(user.id, (activeImages.get(user.id) || 0) + 1);
    const controller = new AbortController();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', onClose);
    let resource;
    try {
      resource = await resourceOpener(imageUrl, {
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
    const result = await getPool().query(`SELECT e.url, f.fulltext_policy FROM reader_entries e
      JOIN reader_feeds f ON f.id = e.feed_id WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Entry not found.');
    if (!result.rows[0].url) throw failure(422, 'This story has no publisher link.');
    if (result.rows[0].fulltext_policy === 'rss_only') throw failure(409, 'This source is configured to use feed text only.');
    if (activeArticles >= 2) throw failure(429, 'Publisher text extraction is busy.');
    activeArticles++;
    const controller = new AbortController();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', onClose);
    try {
      const { row, rich } = await fetchAndStoreArticle(getPool(), user.id, req.params.id, result.rows[0].url,
        { resourceOpener, signal: controller.signal });
      const reading = articleContent(row.full_content, rich, req.params.id);
      res.json({ content: row.full_content, reading_content: reading, ...positionState(row.position, reading),
        position_updated_at: row.position_updated_at, position_device: row.position_device, revision: row.revision });
    } finally {
      res.off('close', onClose);
      activeArticles--;
    }
  }));
  router.post('/entries/:id/related', relatedLimiter, handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid story.');
    if (relatedActive) throw failure(429, 'Related-story search is busy.');
    relatedActive = true;
    try {
      const user = await getUser(req.session);
      const source = await getPool().query(`SELECT e.id, e.title, e.content,
        CASE WHEN f.fulltext_policy = 'rss_only' THEN '' ELSE e.full_content END AS full_content FROM reader_entries e
        JOIN reader_feeds f ON f.id = e.feed_id WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
      if (!source.rows.length) throw failure(404, 'Entry not found.');
      const embedding = getEmbeddings();
      if (!embedding || typeof embedding.embed !== 'function') throw failure(503, 'Social embeddings are not enabled.');
      const candidates = await getPool().query(`SELECT e.id, e.title, e.content,
        CASE WHEN f.fulltext_policy = 'rss_only' THEN '' ELSE e.full_content END AS full_content, f.title AS feed_title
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
    const snapshot = await editions.transaction(getPool(), user.id, async client => {
      const result = await client.query(`SELECT e.id, e.feed_id, e.title, e.content,
      CASE WHEN f.fulltext_policy = 'rss_only' THEN '' ELSE e.full_content END AS full_content, e.published_at, e.created_at,
      e.media_kind, (e.image_url <> '') AS has_image, (e.audio_url <> '') AS has_audio,
      e.audio_position, e.audio_revision, f.title AS feed_title
      FROM reader_podcast_queue q JOIN reader_entries e ON e.id = q.entry_id
      JOIN reader_feeds f ON f.id = e.feed_id
      WHERE q.user_id = $1 AND f.user_id = $1
      ORDER BY q.position, q.added_at, q.entry_id LIMIT 100`, [user.id]);
      const revision = await client.query('SELECT revision FROM reader_podcast_queue_revisions WHERE user_id = $1', [user.id]);
      return { episodes: result.rows, revision: revision.rows[0]?.revision || 0 };
    });
    res.json(snapshot);
  }));
  const bumpQueue = (client, userId) => client.query(`INSERT INTO reader_podcast_queue_revisions (user_id, revision) VALUES ($1, 1)
    ON CONFLICT (user_id) DO UPDATE SET revision = reader_podcast_queue_revisions.revision + 1 RETURNING revision`, [userId]);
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
      const result = await client.query(`INSERT INTO reader_podcast_queue (user_id, entry_id, position)
        SELECT $1, $2, COALESCE(MAX(position), 0) + 1 FROM reader_podcast_queue WHERE user_id = $1 HAVING COUNT(*) < 100
        ON CONFLICT (user_id, entry_id) DO NOTHING RETURNING entry_id`, [user.id, id]);
      if (!result.rows.length) {
        const current = await client.query('SELECT entry_id FROM reader_podcast_queue WHERE user_id = $1 AND entry_id = $2', [user.id, id]);
        if (!current.rows.length) throw failure(409, 'Podcast queue is full.');
      }
      if (result.rows.length) {
        await client.query(`UPDATE reader_entries SET podcast_state = 'library', podcast_state_revision = podcast_state_revision + 1,
          podcast_new_until = NULL WHERE id = $1`, [id]);
        await bumpQueue(client, user.id);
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
    await editions.transaction(getPool(), user.id, async client => {
      const result = await client.query('DELETE FROM reader_podcast_queue WHERE user_id = $1 AND entry_id = $2 RETURNING entry_id',
        [user.id, req.params.id]);
      if (!result.rows.length) throw failure(404, 'Queued episode not found.');
      await client.query(`UPDATE reader_entries SET podcast_state = 'library', podcast_state_revision = podcast_state_revision + 1,
        podcast_new_until = NULL WHERE id = $1`, [req.params.id]);
      await bumpQueue(client, user.id);
    });
    res.json({ id: req.params.id });
  }));
  router.put('/podcasts/queue', handle(async (req, res) => {
    const { ids, revision } = req.body || {};
    if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== 'string' || !uuid.test(id))
        || new Set(ids.map(id => id.toLowerCase())).size !== ids.length
        || !Number.isInteger(revision) || revision < 0 || revision >= 2147483647) throw failure(400, 'Invalid queue order.');
    const user = await getUser(req.session);
    const next = await editions.transaction(getPool(), user.id, async client => {
      const current = await client.query('SELECT entry_id FROM reader_podcast_queue WHERE user_id = $1', [user.id]);
      const version = await client.query('SELECT revision FROM reader_podcast_queue_revisions WHERE user_id = $1', [user.id]);
      if ((version.rows[0]?.revision || 0) !== revision) throw failure(409, 'Podcast queue changed on another device.');
      const actual = new Set(current.rows.map(row => row.entry_id));
      if (actual.size !== ids.length || ids.some(id => !actual.has(id.toLowerCase()))) throw failure(409, 'Queue order must contain exactly the current episodes.');
      for (const [index, id] of ids.entries()) {
        await client.query('UPDATE reader_podcast_queue SET position = $3 WHERE user_id = $1 AND entry_id = $2',
          [user.id, id, index + 1]);
      }
      return (await bumpQueue(client, user.id)).rows[0].revision;
    });
    res.json({ revision: next });
  }));
  router.get('/podcasts/new', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT e.id, e.feed_id, e.title, e.content,
      CASE WHEN f.fulltext_policy = 'rss_only' THEN '' ELSE e.full_content END AS full_content, e.published_at,
      e.created_at, e.media_kind, (e.image_url <> '') AS has_image, e.audio_position, e.audio_revision, f.title AS feed_title
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
      WHERE f.user_id = $1 AND e.audio_url <> '' AND e.podcast_state = 'new' AND e.source_visibility = 'normal'
        AND (e.created_at >= NOW() - INTERVAL '14 days' OR e.podcast_new_until > NOW())
        AND NOT EXISTS (SELECT 1 FROM reader_podcast_queue q WHERE q.user_id = $1 AND q.entry_id = e.id)
      ORDER BY e.created_at DESC, e.id LIMIT 200`, [user.id]);
    res.json({ episodes: result.rows });
  }));
  router.post('/podcasts/new/sweep', handle(async (req, res) => {
    const user = await getUser(req.session);
    res.json(await editions.transaction(getPool(), user.id, client => podcast.sweepUser(client, user.id)));
  }));
  router.get('/podcasts/new/sweep', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT id, swept_at, expires_at, consumed_at, jsonb_array_length(changes) AS swept,
      expires_at > NOW() AS available FROM reader_podcast_sweeps WHERE user_id = $1`, [user.id]);
    const row = result.rows[0];
    res.json({ last_sweep: row ? { swept: row.swept, swept_at: row.swept_at,
      undo: row.available && !row.consumed_at ? { token: row.id, expires_at: row.expires_at } : null } : null });
  }));
  router.post('/podcasts/new/sweep/undo', handle(async (req, res) => {
    const token = req.body?.token;
    if (typeof token !== 'string' || !uuid.test(token)) throw failure(400, 'Invalid sweep undo token.');
    const user = await getUser(req.session);
    res.json(await editions.transaction(getPool(), user.id, client => podcast.undoSweep(client, user.id, token)));
  }));
  router.put('/podcasts/episodes/:id/state', handle(async (req, res) => {
    const state = req.body?.state;
    if (!uuid.test(req.params.id) || !['new', 'library', 'played', 'skipped'].includes(state)) throw failure(400, 'Invalid episode state.');
    const user = await getUser(req.session);
    const changed = await editions.transaction(getPool(), user.id, async client => {
      const result = await client.query(`UPDATE reader_entries e SET podcast_state = $3,
        podcast_state_revision = e.podcast_state_revision + 1,
        podcast_new_until = CASE WHEN $3 = 'new' THEN NOW() + INTERVAL '14 days' ELSE NULL END,
        is_read = CASE WHEN $3 = 'played' THEN true ELSE e.is_read END,
        read_at = CASE WHEN $3 = 'played' AND NOT e.is_read THEN NOW() ELSE e.read_at END,
        revision = CASE WHEN $3 = 'played' THEN e.revision + 1 ELSE e.revision END FROM reader_feeds f
        WHERE e.id = $1 AND e.feed_id = f.id AND f.user_id = $2 AND e.audio_url <> ''
        RETURNING e.id, e.podcast_state AS state, e.is_read, e.read_at, e.revision, e.audio_position, e.audio_revision`,
      [req.params.id, user.id, state]);
      if (!result.rows.length) throw failure(404, 'Podcast episode not found.');
      const removed = await client.query('DELETE FROM reader_podcast_queue WHERE user_id = $1 AND entry_id = $2 RETURNING entry_id',
        [user.id, req.params.id]);
      if (removed.rows.length) await bumpQueue(client, user.id);
      return result.rows[0];
    });
    res.json(changed);
  }));
  router.get('/entries/:id/audio-progress', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid episode.');
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT LEFT(e.title, 500) AS title, e.audio_position, e.audio_revision
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
      WHERE e.id = $1 AND f.user_id = $2 AND e.audio_url <> ''`, [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Podcast episode not found.');
    res.json(result.rows[0]);
  }));
  router.post('/entries/:id/audio-progress', handle(async (req, res) => {
    const { position, revision } = req.body || {};
    if (!uuid.test(req.params.id) || typeof position !== 'number' || !Number.isFinite(position)
        || position < 0 || position > 604800 || !Number.isInteger(revision) || revision < 0 || revision >= 2147483647) {
      throw failure(400, 'Invalid podcast progress.');
    }
    const user = await getUser(req.session);
    const outcome = await withReaderReceipt({ pool: getPool(), userId: user.id, req }, async client => {
      const result = await client.query(`UPDATE reader_entries e SET audio_position = $3, audio_revision = e.audio_revision + 1
      FROM reader_feeds f WHERE e.id = $1 AND e.feed_id = f.id AND f.user_id = $2
        AND e.audio_url <> '' AND e.audio_revision = $4 RETURNING e.audio_position, e.audio_revision`,
    [req.params.id, user.id, position, revision]);
      if (!result.rows.length) {
        const current = await client.query(`SELECT e.id FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
          WHERE e.id = $1 AND f.user_id = $2 AND e.audio_url <> ''`, [req.params.id, user.id]);
        if (!current.rows.length) throw failure(404, 'Podcast episode not found.');
        throw failure(409, 'Podcast progress changed on another device. Reload before saving.');
      }
      return { status: 200, body: result.rows[0] };
    });
    res.status(outcome.status).json(outcome.body);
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
    const result = await getPool().query("SELECT title, url, folder FROM reader_feeds WHERE user_id = $1 AND source_type = 'feed' ORDER BY folder, title", [user.id]);
    res.type('application/xml').attachment('reader-feeds.opml').send(exportOpml(result.rows));
  }));
  router.post('/opml/parse', handle(async (req, res) => {
    res.json({ feeds: parseOpml(req.body?.opml) });
  }));
  router.use('/books/provider', bookProviderLimiter, createReaderBookProvidersRouter({ getPool, getUser, resourceOpener, insertBook }));
  router.use(createReaderLibraryRouter({ getPool, getUser }));
  router.use(createReaderAnnotationRouter({ getPool, getUser }));
  router.use(createReaderSourceRouter({ getPool, getUser }));
  router.post('/feeds', handle(async (req, res) => {
    if (req.body?.source_type !== undefined || req.body?.sourceType !== undefined) throw failure(400, 'Source type is not a subscription setting.');
    const channel = req.body?.youtubeChannel;
    if (channel !== undefined && (typeof channel !== 'string' || !/^UC[A-Za-z0-9_-]{22}$/.test(channel)
        || req.body.url !== undefined)) throw failure(400, 'Enter a valid YouTube channel ID.');
    const url = channel === undefined ? req.body?.url : `https://www.youtube.com/feeds/videos.xml?channel_id=${channel}`;
    if (typeof url !== 'string' || url.length > 2048) throw failure(400, 'Enter a feed URL.');
    if (req.body.folder !== undefined && (typeof req.body.folder !== 'string' || req.body.folder.length > 80)) {
      throw failure(400, 'Invalid folder.');
    }
    if (req.body.kind !== undefined && !['article', 'podcast', 'youtube'].includes(req.body.kind)) {
      throw failure(400, 'Invalid feed kind.');
    }
    if (req.body.fulltextPolicy !== undefined && !['rss_only', 'on_demand', 'always'].includes(req.body.fulltextPolicy)) {
      throw failure(400, 'Invalid full-text policy.');
    }
    const user = await getUser(req.session);
    const feed = await fetcher(url);
    const id = await saveFeed(getPool(), user.id, feed, { folder: req.body.folder?.trim() || '', kind: req.body.kind });
    if (req.body.fulltextPolicy !== undefined) {
      await getPool().query("UPDATE reader_feeds SET fulltext_policy = $3 WHERE id = $1 AND user_id = $2 AND source_type = 'feed'",
        [id, user.id, req.body.fulltextPolicy]);
    }
    const controller = new AbortController();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', onClose);
    try {
      const fulltext = await populateAlwaysArticles(getPool(), user.id, id, { resourceOpener, signal: controller.signal });
      const saved = await getPool().query('SELECT kind, kind_source, fulltext_policy FROM reader_feeds WHERE id = $1 AND user_id = $2', [id, user.id]);
      res.json({ id, title: feed.title, imported: feed.entries.length, fulltext, ...saved.rows[0] });
    } finally { res.off('close', onClose); }
  }));
  router.patch('/feeds/:id', handle(async (req, res) => {
    const { folder, autoRefresh, kind, fulltextPolicy } = req.body || {};
    if (!uuid.test(req.params.id) || folder === undefined && autoRefresh === undefined && kind === undefined && fulltextPolicy === undefined
        || folder !== undefined && (typeof folder !== 'string' || folder.length > 80)
        || autoRefresh !== undefined && typeof autoRefresh !== 'boolean'
        || kind !== undefined && !['article', 'podcast', 'youtube'].includes(kind)
        || fulltextPolicy !== undefined && !['rss_only', 'on_demand', 'always'].includes(fulltextPolicy)) {
      throw failure(400, 'Invalid feed settings.');
    }
    const user = await getUser(req.session);
    const updated = await editions.transaction(getPool(), user.id, async client => {
      const result = await client.query(`UPDATE reader_feeds SET folder = COALESCE($3, folder),
        auto_refresh = COALESCE($4, auto_refresh), kind = COALESCE($5, kind),
        fulltext_policy = COALESCE($6, fulltext_policy),
        kind_source = CASE WHEN $5::text IS NULL THEN kind_source ELSE 'manual' END
        WHERE id = $1 AND user_id = $2 AND source_type = 'feed'
        RETURNING id, folder, auto_refresh, kind, kind_source, fulltext_policy`,
      [req.params.id, user.id, folder === undefined ? null : folder.trim(), autoRefresh ?? null, kind ?? null, fulltextPolicy ?? null]);
      if (!result.rows.length) throw failure(404, 'Feed not found.');
      return result.rows[0];
    });
    res.json(updated);
  }));
  async function lockBatch(client, userId, ids) {
    const result = await client.query(`SELECT e.id, e.is_read, e.read_at, e.revision
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
      WHERE f.user_id = $1 AND e.id = ANY($2::uuid[]) ORDER BY e.id FOR UPDATE OF e`, [userId, ids]);
    return new Map(result.rows.map(row => [row.id.toLowerCase(), row]));
  }
  router.post('/entries/read-batch', handle(async (req, res) => {
    const { entries, read, edition_id: editionId } = req.body || {};
    if (!Array.isArray(entries) || !entries.length || entries.length > 200 || typeof read !== 'boolean'
        || editionId !== undefined && (typeof editionId !== 'string' || !uuid.test(editionId))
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
      if (editionId !== undefined) {
        const edition = await client.query('SELECT entry_ids FROM reader_issues WHERE id = $1 AND user_id = $2 FOR SHARE',
          [editionId, user.id]);
        if (!edition.rows.length) throw failure(404, 'Edition not found.');
        const members = new Set(edition.rows[0].entry_ids.map(id => id.toLowerCase()));
        if (entries.some(item => !members.has(item.id.toLowerCase()))) {
          throw failure(409, 'Story is not in this edition.');
        }
      }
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
          const updated = await client.query(`UPDATE reader_entries SET is_read = $2,
            read_at = CASE WHEN $2 THEN NOW() ELSE NULL END, revision = revision + 1 WHERE id = $1 RETURNING revision`,
            [row.id, read]);
          revision = updated.rows[0].revision;
          changes.push({ id: row.id, revision, is_read: row.is_read, read_at: row.read_at });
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
        WHERE id = $1 AND user_id = $2 AND receipt_kind = 'read' AND consumed_at IS NULL AND expires_at > NOW() FOR UPDATE`, [token, user.id]);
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
        const result = await client.query(`UPDATE reader_entries SET is_read = $2, read_at = $3, revision = revision + 1
          WHERE id = $1 RETURNING id, is_read, revision`, [item.id, item.is_read, item.read_at ?? null]);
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
    const outcome = await withReaderReceipt({ pool: getPool(), userId: user.id, req }, async client => {
      const result = await client.query(`UPDATE reader_entries e SET is_read = $3,
      read_at = CASE WHEN NOT $3 THEN NULL WHEN NOT e.is_read THEN NOW() ELSE e.read_at END,
      revision = e.revision + 1 FROM reader_feeds f
      WHERE e.id = $1 AND e.feed_id = f.id AND f.user_id = $2 AND ($4::integer IS NULL OR e.revision = $4)
      RETURNING e.id, e.revision`, [req.params.id, user.id, req.body.read, revision ?? null]);
      if (!result.rows.length) {
        const current = await client.query(`SELECT e.id FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
          WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
        if (!current.rows.length) throw failure(404, 'Entry not found.');
        throw failure(409, 'Story state changed on another device. Reload before saving.');
      }
      return { status: 200, body: { id: result.rows[0].id, read: req.body.read, revision: result.rows[0].revision } };
    });
    res.status(outcome.status).json(outcome.body);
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
    const outcome = await withReaderReceipt({ pool: getPool(), userId: user.id, req }, async client => {
      if (position !== undefined) {
        const selected = await client.query(`SELECT e.id, e.content, e.full_content, e.content_rich, e.full_content_rich, e.revision, f.fulltext_policy FROM reader_entries e
          JOIN reader_feeds f ON f.id = e.feed_id WHERE e.id = $1 AND f.user_id = $2 FOR UPDATE OF e`,
        [req.params.id, user.id]);
        const entry = selected.rows[0];
        if (!entry) throw failure(404, 'Entry not found.');
        const content = entryContent(entry);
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
        return { status: 200, body: result.rows[0] };
      }
      const result = await client.query(`UPDATE reader_entries e
      SET is_saved = COALESCE($3, e.is_saved), progress = COALESCE($4, e.progress), revision = e.revision + 1,
        reading_position = CASE WHEN $4::real IS NULL THEN e.reading_position ELSE NULL END,
        position_updated_at = CASE WHEN $4::real IS NULL THEN e.position_updated_at ELSE NULL END,
        position_device = CASE WHEN $4::real IS NULL THEN e.position_device ELSE '' END
      FROM reader_feeds f WHERE e.id = $1 AND e.feed_id = f.id AND f.user_id = $2
        AND ($5::integer IS NULL OR e.revision = $5)
      RETURNING e.id, e.is_saved, e.progress, e.revision`, [req.params.id, user.id, saved ?? null, progress ?? null, revision ?? null]);
      if (!result.rows.length) {
        const current = await client.query(`SELECT e.id FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
          WHERE e.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
        if (!current.rows.length) throw failure(404, 'Entry not found.');
        throw failure(409, 'Story state changed on another device. Reload before saving.');
      }
      return { status: 200, body: result.rows[0] };
    });
    res.status(outcome.status).json(outcome.body);
  }));
  router.delete('/feeds/:id', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid feed.');
    const user = await getUser(req.session);
    const id = await editions.transaction(getPool(), user.id, async client => {
      const queued = await client.query(`SELECT 1 FROM reader_podcast_queue q JOIN reader_entries e ON e.id = q.entry_id
        WHERE q.user_id = $1 AND e.feed_id = $2 LIMIT 1`, [user.id, req.params.id]);
      const result = await client.query("DELETE FROM reader_feeds WHERE id = $1 AND user_id = $2 AND source_type = 'feed' RETURNING id", [req.params.id, user.id]);
      if (!result.rows.length) throw failure(404, 'Feed not found.');
      if (queued.rows.length) await bumpQueue(client, user.id);
      return result.rows[0].id;
    });
    res.json({ id });
  }));
  return router;
}

module.exports = { createReaderRouter, parseFeed, parseOpml, exportOpml, fetchFeed, fetchArticle, saveFeed, populateAlwaysArticles, openPublicResource };
