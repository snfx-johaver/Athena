'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const sanitize = require('sanitize-html');
const { convert } = require('html-to-text');
const { createReaderWatchRouter } = require('./readerWatch');
const { createReaderTvRouter } = require('./readerTv');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FEED_BYTES = 2 * 1024 * 1024;
const MAX_CHAPTER_BYTES = 1024 * 1024;
const MAX_TRANSCRIPT_BYTES = 4 * 1024 * 1024;
const MAX_CHAPTERS = 1000;
const MAX_CUES = 6000;
const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: false, parseTagValue: false });
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const failure = (status, message) => Object.assign(new Error(message), { status });
const cleanText = (value, limit) => convert(sanitize(typeof value === 'string' ? value : String(value ?? ''),
  { allowedTags: [], allowedAttributes: {} }), { wordwrap: false }).trim().slice(0, limit);
const SHOW_DEFAULTS = Object.freeze({
  arrival: 'new', play_order: 'newest', speed: 1, skip_intro: 0, skip_outro: 0,
  keep_downloads: 'latest2', skip_sponsors: true, allow_shorts: false, position: 0,
  trim_silence: '', voice_boost: '',
});
const SHOW_FIELDS = Object.freeze(Object.keys(SHOW_DEFAULTS));
const SHOW_COLUMNS = Object.freeze({
  arrival: value => ['up_next', 'new', 'library'].includes(value),
  play_order: value => ['newest', 'oldest'].includes(value),
  speed: value => typeof value === 'number' && Number.isFinite(value) && value >= 0.5 && value <= 3,
  skip_intro: value => Number.isInteger(value) && value >= 0 && value <= 600,
  skip_outro: value => Number.isInteger(value) && value >= 0 && value <= 600,
  keep_downloads: value => ['none', 'latest2', 'queue'].includes(value),
  skip_sponsors: value => typeof value === 'boolean',
  allow_shorts: value => typeof value === 'boolean',
  position: value => Number.isInteger(value) && value >= 0,
  trim_silence: value => ['', 'on', 'off'].includes(value),
  voice_boost: value => ['', 'on', 'off'].includes(value),
});

function tubeQrReadiness(isEnabled, getRouter) {
  if (!isEnabled()) return { available: false, reason: 'TinyTubeQR is disabled.' };
  const ready = getRouter().readiness();
  return ready.status === 'ready' ? { available: true } : { available: false, reason: 'TinyTubeQR is not ready.' };
}

function normalizeShowSettings(input, { partial = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure(400, 'Provide show settings.');
  const keys = Object.keys(input);
  if (keys.some(key => !SHOW_FIELDS.includes(key))) throw failure(400, 'Show settings contain an unknown field.');
  if (partial && keys.length === 0) throw failure(400, 'Provide at least one show setting.');
  for (const key of keys) {
    if (!SHOW_COLUMNS[key](input[key])) throw failure(400, `Invalid show setting: ${key}.`);
  }
  return partial ? Object.fromEntries(keys.map(key => [key, input[key]])) : { ...SHOW_DEFAULTS, ...input };
}

function namedValue(object, name) {
  if (!object || typeof object !== 'object') return undefined;
  for (const [key, value] of Object.entries(object)) {
    if (key === name || key.split(':').at(-1) === name) return value;
  }
  return undefined;
}

function linkValue(value, base) {
  const candidate = typeof value === 'string' ? value : value?.['@_url'] || value?.['@_href'] || value?.url || value?.href;
  if (typeof candidate !== 'string' || !candidate.trim()) return '';
  try {
    const url = new URL(candidate, base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
    return url.href;
  } catch { return ''; }
}

function mediaLinks(item, base, audioUrl) {
  const chapterNodes = list(namedValue(item, 'chapters'));
  const transcriptNodes = list(namedValue(item, 'transcript'));
  const attachments = list(item?.attachments);
  const chapter = chapterNodes.find(value => /json/i.test(value?.['@_type'] || ''))
    || chapterNodes[0]
    || attachments.find(value => /chapter/i.test(value?.mime_type || value?.type || ''));
  const transcript = transcriptNodes.find(value => {
    const rel = value?.['@_rel'] || value?.rel;
    return !rel || /transcript|captions/i.test(String(rel));
  }) || attachments.find(value => /transcript|vtt|srt/i.test(value?.mime_type || value?.type || ''));
  const audioMatches = !audioUrl || [
    ...list(item?.enclosure), ...list(namedValue(item, 'link')), ...attachments,
  ].some(value => linkValue(value, base) === audioUrl);
  return audioMatches ? {
    chaptersUrl: linkValue(chapter, base),
    transcriptUrl: linkValue(transcript, base),
  } : null;
}

function podcastItemMatches(item, row, base) {
  const guid = namedValue(item, 'guid');
  const id = typeof guid === 'object' ? guid['#text'] : guid;
  const atomId = namedValue(item, 'id');
  const link = namedValue(item, 'link');
  const key = String(id || atomId || (typeof link === 'string' ? link : link?.['@_href'] || '')).trim();
  if (key && key === row.entry_key) return true;
  return mediaLinks(item, base, row.audio_url) !== null;
}

function extractEpisodeMetadata(raw, feedUrl, row) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > MAX_FEED_BYTES) {
    throw failure(413, 'Podcast feed is too large to inspect.');
  }
  let items;
  if (raw.trimStart().startsWith('{')) {
    let feed;
    try { feed = JSON.parse(raw); } catch { throw failure(422, 'Podcast feed metadata is invalid.'); }
    if (!String(feed.version || '').startsWith('https://jsonfeed.org/version/') || !Array.isArray(feed.items)) {
      throw failure(422, 'Podcast feed metadata is unsupported.');
    }
    items = feed.items;
  } else {
    if (/<!DOCTYPE|<!ENTITY/i.test(raw) || XMLValidator.validate(raw) !== true) {
      throw failure(422, 'Podcast feed metadata is invalid.');
    }
    let feed;
    try { feed = parser.parse(raw); } catch { throw failure(422, 'Podcast feed metadata is invalid.'); }
    const channel = feed.rss?.channel || feed.RDF?.channel;
    items = channel ? list(channel.item || feed.RDF?.item) : list(feed.feed?.entry);
  }
  for (const item of items) {
    if (podcastItemMatches(item, row, feedUrl)) {
      return mediaLinks(item, feedUrl, row.audio_url) || { chaptersUrl: '', transcriptUrl: '' };
    }
  }
  return { chaptersUrl: '', transcriptUrl: '' };
}

async function readLimited(response, maxBytes, label) {
  if (!response?.ok) throw failure(502, `${label} host returned HTTP ${response?.status || 0}.`);
  const declared = response.headers?.get?.('content-length');
  if (declared !== null && declared !== undefined
      && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    await response.body?.cancel?.();
    throw failure(413, `${label} is too large.`);
  }
  if (!response.body?.getReader) throw failure(502, `${label} response cannot be safely streamed.`);
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw failure(413, `${label} is too large.`);
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function fetchPublicText(resourceOpener, url, { accept, maxBytes, label, timeoutMs = 12000, signal }) {
  let resource;
  try {
    resource = await resourceOpener(url, { timeoutMs, signal, headers: { Accept: accept } });
    return await readLimited(resource.response, maxBytes, label);
  } finally {
    if (resource) await resource.close();
  }
}

async function loadEpisodeMetadata(getPool, userId, episodeId, resourceOpener, signal) {
  const result = await getPool().query(`SELECT e.id, e.entry_key, e.audio_url, f.url AS feed_url
    FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
    WHERE e.id = $1 AND f.user_id = $2`, [episodeId, userId]);
  const row = result.rows[0];
  if (!row) throw failure(404, 'Podcast episode not found.');
  if (!row.audio_url) throw failure(404, 'Podcast episode not found.');
  const raw = await fetchPublicText(resourceOpener, row.feed_url, {
    accept: 'application/rss+xml, application/atom+xml, application/feed+json, application/json, application/xml, text/xml;q=0.9',
    maxBytes: MAX_FEED_BYTES,
    label: 'Podcast feed',
    signal,
  });
  return { row, links: extractEpisodeMetadata(raw, row.feed_url, row) };
}

function parseChapterIndex(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { throw failure(422, 'Podcast chapter metadata is invalid JSON.'); }
  if (!data || !Array.isArray(data.chapters) || data.chapters.length > MAX_CHAPTERS) {
    throw failure(422, 'Podcast chapter metadata has an invalid shape.');
  }
  let previous = -1;
  const chapters = data.chapters.map(chapter => {
    const startTime = chapter?.startTime;
    const title = cleanText(chapter?.title, 500);
    if (typeof startTime !== 'number' || !Number.isFinite(startTime) || startTime < 0
        || startTime > 604800 || startTime <= previous || !title) {
      throw failure(422, 'Podcast chapter metadata contains an invalid chapter.');
    }
    previous = startTime;
    return { startTime, title };
  });
  return chapters;
}

function parseTimestamp(value) {
  const match = String(value).match(/^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/);
  if (!match) return null;
  return Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000;
}

function parseTranscript(raw) {
  const content = String(raw).replace(/^\uFEFF/, '').trim();
  if (!content) throw failure(422, 'Podcast transcript is empty.');
  if (content.startsWith('{') || content.startsWith('[')) {
    let data;
    try { data = JSON.parse(content); } catch { throw failure(422, 'Podcast transcript metadata is invalid JSON.'); }
    const segments = Array.isArray(data) ? data : data?.segments;
    if (!Array.isArray(segments) || segments.length > MAX_CUES) throw failure(422, 'Podcast transcript metadata has an invalid shape.');
    const result = segments.map(segment => {
      const t = segment?.t ?? segment?.start;
      const end = segment?.end;
      const text = cleanText(segment?.text, 400);
      if (typeof t !== 'number' || !Number.isFinite(t) || t < -1 || t > 604800
          || end !== undefined && (typeof end !== 'number' || !Number.isFinite(end) || end < t || end > 604800)
          || !text) throw failure(422, 'Podcast transcript contains an invalid segment.');
      return { t, ...(end === undefined ? {} : { end }), text };
    });
    return result;
  }
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const segments = [];
  for (let index = 0; index < lines.length;) {
    if (/^(WEBVTT|NOTE\b|STYLE\b|REGION\b)/i.test(lines[index].trim()) || !lines[index].trim()) { index++; continue; }
    let timing = lines[index].trim();
    if (!timing.includes('-->') && index + 1 < lines.length && lines[index + 1].includes('-->')) timing = lines[++index].trim();
    const match = timing.match(/^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/);
    if (!match) { index++; continue; }
    const start = parseTimestamp(match[1]), end = parseTimestamp(match[2]);
    index++;
    const text = [];
    while (index < lines.length && lines[index].trim()) text.push(lines[index++]);
    const value = cleanText(text.join('\n'), 400);
    if (start !== null && end !== null && end >= start && value) segments.push({ t: start, end, text: value });
    if (segments.length > MAX_CUES) throw failure(413, 'Podcast transcript has too many segments.');
  }
  if (!segments.length) {
    if (/^WEBVTT\b/m.test(content) || content.includes('-->')) {
      throw failure(422, 'Podcast transcript has no readable timed segments.');
    }
    const plain = cleanText(content, MAX_TRANSCRIPT_BYTES);
    if (!plain) throw failure(422, 'Podcast transcript has no readable text.');
    return [{ t: -1, text: plain }];
  }
  return segments;
}

function createReaderMediaRouter({ getPool, getUser, resourceOpener, getTubeQrReadiness, getAi } = {}) {
  if (typeof getPool !== 'function' || typeof getUser !== 'function' || typeof resourceOpener !== 'function') {
    throw new TypeError('Reader media router requires the existing pool, user resolver, and public resource opener.');
  }
  const router = express.Router();
  const metadataLimiter = rateLimit({
    windowMs: 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many Reader media metadata requests; try again shortly.' },
  });
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    next();
  });
  router.use('/watch', createReaderWatchRouter({ getPool, getUser, resourceOpener, getAi }));
  router.use('/tv', createReaderTvRouter({ getPool, getUser, resourceOpener }));
  const withRequestSignal = (res, callback) => {
    const controller = new AbortController();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', onClose);
    return Promise.resolve().then(() => callback(controller.signal)).finally(() => res.off('close', onClose));
  };
  const handle = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(error => {
    console.error('[Reader media] Request failed:', error.status ? error.message : 'internal error');
    if (res.headersSent || res.destroyed) return res.destroy();
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Reader media request failed.' });
  });

  router.get('/shows/:id/settings', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid show.');
    const user = await getUser(req.session);
    const sqlValue = value => typeof value === 'string' ? `'${value.replace(/'/g, "''")}'` : String(value);
    const result = await getPool().query(`SELECT ${SHOW_FIELDS.map(field =>
      `COALESCE(s.${field}, ${sqlValue(SHOW_DEFAULTS[field])}) AS ${field}`).join(', ')}
      FROM reader_feeds f LEFT JOIN reader_show_media_settings s ON s.feed_id = f.id
      WHERE f.id = $1 AND f.user_id = $2`, [req.params.id, user.id]);
    if (!result.rows.length) throw failure(404, 'Podcast show not found.');
    res.json({ settings: normalizeShowSettings(result.rows[0]) });
  }));
  router.put('/shows/:id/settings', handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid show.');
    const changes = normalizeShowSettings(req.body, { partial: true });
    const user = await getUser(req.session);
    const fields = Object.keys(changes);
    const params = [req.params.id, user.id, ...fields.map(field => changes[field])];
    const updates = fields.map((field, index) => `${field} = $${index + 3}`).join(', ');
    const result = await getPool().query(`INSERT INTO reader_show_media_settings (feed_id, ${fields.join(', ')}, updated_at)
      SELECT f.id, ${fields.map((_, index) => `$${index + 3}`).join(', ')}, NOW()
      FROM reader_feeds f WHERE f.id = $1 AND f.user_id = $2
      ON CONFLICT (feed_id) DO UPDATE SET ${updates}, updated_at = NOW()
      RETURNING ${SHOW_FIELDS.join(', ')}`, params);
    if (!result.rows.length) throw failure(404, 'Podcast show not found.');
    res.json({ settings: normalizeShowSettings(result.rows[0]) });
  }));
  router.get('/download-candidates', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query(`WITH ranked AS (
      SELECT e.id, e.feed_id, e.published_at, e.created_at, e.source_visibility,
        COALESCE(s.keep_downloads, 'latest2') AS keep_downloads,
        ROW_NUMBER() OVER (PARTITION BY e.feed_id ORDER BY (e.source_visibility = 'normal') DESC,
          COALESCE(e.published_at, e.created_at) DESC, e.id) AS show_rank,
        EXISTS (SELECT 1 FROM reader_podcast_queue q WHERE q.user_id = $1 AND q.entry_id = e.id) AS queued
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
      LEFT JOIN reader_show_media_settings s ON s.feed_id = f.id
      WHERE f.user_id = $1 AND f.kind <> 'youtube' AND e.media_kind = 'audio' AND e.audio_url <> ''
    )
    SELECT id, feed_id, keep_downloads FROM ranked
    WHERE (keep_downloads = 'latest2' AND show_rank <= 2 AND source_visibility = 'normal') OR (keep_downloads = 'queue' AND queued)
    ORDER BY COALESCE(published_at, created_at) DESC, id LIMIT 3`, [user.id]);
    res.json({ episodes: result.rows });
  }));
  router.get('/episodes/:id/metadata', metadataLimiter, handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid podcast episode.');
    const user = await getUser(req.session);
    await withRequestSignal(res, async signal => {
      const { links } = await loadEpisodeMetadata(getPool, user.id, req.params.id, resourceOpener, signal);
      res.json({
        chaptersAvailable: Boolean(links.chaptersUrl),
        transcriptAvailable: Boolean(links.transcriptUrl),
      });
    });
  }));
  router.get('/episodes/:id/chapters', metadataLimiter, handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid podcast episode.');
    const user = await getUser(req.session);
    await withRequestSignal(res, async signal => {
      const { links } = await loadEpisodeMetadata(getPool, user.id, req.params.id, resourceOpener, signal);
      if (!links.chaptersUrl) return res.json({ available: false, chapters: [], reason: 'This episode does not publish chapter metadata.' });
      const raw = await fetchPublicText(resourceOpener, links.chaptersUrl, {
        accept: 'application/json, application/json+chapters;q=0.9',
        maxBytes: MAX_CHAPTER_BYTES,
        label: 'Podcast chapters',
        signal,
      });
      res.json({ available: true, chapters: parseChapterIndex(raw) });
    });
  }));
  router.get('/episodes/:id/transcript', metadataLimiter, handle(async (req, res) => {
    if (!uuid.test(req.params.id)) throw failure(400, 'Invalid podcast episode.');
    const user = await getUser(req.session);
    await withRequestSignal(res, async signal => {
      const { links } = await loadEpisodeMetadata(getPool, user.id, req.params.id, resourceOpener, signal);
      if (!links.transcriptUrl) return res.json({ available: false, segments: [], reason: 'This episode does not publish a transcript.' });
      const raw = await fetchPublicText(resourceOpener, links.transcriptUrl, {
        accept: 'text/vtt, text/plain, application/json, text/html;q=0.9',
        maxBytes: MAX_TRANSCRIPT_BYTES,
        label: 'Podcast transcript',
        signal,
      });
      res.json({ available: true, segments: parseTranscript(raw) });
    });
  }));
  router.get('/watch/download-readiness', handle(async (_req, res) => {
    if (typeof getTubeQrReadiness !== 'function') throw failure(503, 'TinyTubeQR readiness is not connected to Reader.');
    const readiness = await getTubeQrReadiness();
    if (!readiness || typeof readiness.available !== 'boolean') throw failure(503, 'TinyTubeQR readiness could not be verified.');
    res.json({ videoDownload: { available: readiness.available,
      ...(!readiness.available ? { reason: String(readiness.reason || 'TinyTubeQR video downloads are unavailable.') } : {}) } });
  }));
  return router;
}

module.exports = {
  createReaderMediaRouter, normalizeShowSettings, extractEpisodeMetadata,
  parseChapterIndex, parseTranscript, parseTimestamp, tubeQrReadiness,
};
