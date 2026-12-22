'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { transaction } = require('./readerEditions');

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const videoIdPattern = /^[A-Za-z0-9_-]{11}$/;
const categories = new Set(['sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'preview', 'music_offtopic', 'poi_highlight', 'filler']);
const fail = (status, message) => Object.assign(new Error(message), { status });
const watchSource = "f.source_type = 'feed' OR (f.source_type = 'saved' AND f.url = 'urn:athena:reader:watch')";

function youtubeId(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return '';
    const id = ['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname) && url.pathname === '/watch'
      ? url.searchParams.get('v') : url.hostname === 'youtu.be' && /^\/[^/]+$/.test(url.pathname) ? url.pathname.slice(1) : '';
    return videoIdPattern.test(id || '') ? id : '';
  } catch { return ''; }
}

function normalizeSegments(data) {
  if (!Array.isArray(data) || data.length > 500) throw fail(502, 'SponsorBlock returned invalid metadata.');
  return data.map(item => {
    if (!item || !categories.has(item.category) || !Array.isArray(item.segment) || item.segment.length !== 2
        || !item.segment.every(value => typeof value === 'number' && Number.isFinite(value))
        || item.segment[0] < 0 || item.segment[1] <= item.segment[0] || item.segment[1] > 604800
        || typeof item.UUID !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(item.UUID)) {
      throw fail(502, 'SponsorBlock returned invalid metadata.');
    }
    return { id: item.UUID, category: item.category, start: item.segment[0], end: item.segment[1] };
  }).sort((a, b) => a.start - b.start);
}

async function readBounded(response, maxBytes = 256 * 1024, label = 'SponsorBlock metadata') {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    await response.body?.cancel();
    throw fail(502, `${label} is too large.`);
  }
  if (!response.body?.getReader) throw fail(502, `${label} response cannot be streamed.`);
  const reader = response.body.getReader(), chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw fail(502, `${label} is too large.`);
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  }
  return Buffer.concat(chunks).toString('utf8');
}

function playerClassification(raw, finalUrl, id) {
  const marker = /\bytInitialPlayerResponse\s*=\s*\{/g.exec(raw);
  if (!marker) return { broadcast: 'unknown', short: null };
  const start = marker.index + marker[0].lastIndexOf('{');
  let depth = 0, quoted = false, escaped = false, end = -1;
  for (let index = start; index < raw.length; index++) {
    const char = raw[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) { end = index + 1; break; }
  }
  let player;
  try { player = JSON.parse(raw.slice(start, end)); }
  catch { return { broadcast: 'unknown', short: null }; }
  if (player?.videoDetails?.videoId !== id) return { broadcast: 'unknown', short: null };
  let short = null;
  try {
    const url = new URL(finalUrl);
    if (url.protocol === 'https:' && ['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(url.hostname)) {
      if (url.pathname === `/shorts/${id}`) short = true;
      else if (url.pathname === '/watch' && url.searchParams.get('v') === id) short = false;
    }
  } catch { /* Unknown redirect destination. */ }
  const details = player.videoDetails;
  const broadcastDetails = player.microformat?.playerMicroformatRenderer?.liveBroadcastDetails;
  const status = player.playabilityStatus?.status;
  let broadcast = 'unknown';
  if (broadcastDetails?.isLiveNow === true) broadcast = 'live';
  else if (status === 'LIVE_STREAM_OFFLINE') broadcast = 'upcoming';
  else if (details.isLiveContent === false && status === 'OK' && !broadcastDetails) broadcast = 'normal';
  else if (broadcastDetails?.isLiveNow === false && broadcastDetails.endTimestamp && status === 'OK') broadcast = 'normal';
  return { broadcast, short };
}

function parseSegments(raw) {
  try { return normalizeSegments(JSON.parse(raw)); }
  catch { throw fail(502, 'SponsorBlock returned invalid JSON.'); }
}

function createReaderWatchRouter({ getPool, getUser, resourceOpener, getAi = () => null }) {
  const router = express.Router();
  const limiter = rateLimit({ windowMs: 60000, max: 120, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many Watch metadata requests; try again shortly.' } });
  const handle = fn => (req, res) => Promise.resolve().then(() => fn(req, res)).catch(error => {
    console.error('[Reader watch] Request failed:', error.status ? error.message : 'internal error');
    if (res.headersSent || res.destroyed) return res.destroy();
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Watch request failed.' });
  });
  async function entry(id, userId) {
    if (!uuid.test(id)) throw fail(400, 'Invalid video.');
    const result = await getPool().query(`SELECT e.id, e.url, e.title FROM reader_entries e
      JOIN reader_feeds f ON f.id = e.feed_id
      WHERE e.id = $1 AND f.user_id = $2 AND (${watchSource}) AND f.kind = 'youtube'`, [id, userId]);
    if (!result.rows.length || !youtubeId(result.rows[0].url)) throw fail(404, 'Video not found.');
    return result.rows[0];
  }
  router.get('/channels', handle(async (req, res) => {
    const user = await getUser(req.session);
    const result = await getPool().query(`SELECT f.id, f.title, COALESCE(s.allow_shorts, false) AS allow_shorts
      FROM reader_feeds f LEFT JOIN reader_show_media_settings s ON s.feed_id = f.id
      WHERE f.user_id = $1 AND f.source_type = 'feed' AND f.kind = 'youtube'
      ORDER BY f.title, f.id LIMIT 500`, [user.id]);
    res.json({ channels: result.rows });
  }));
  router.post('/items', handle(async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).some(key => !['video_id', 'title'].includes(key))
        || typeof body.video_id !== 'string' || !videoIdPattern.test(body.video_id)
        || typeof body.title !== 'string' || !body.title.trim() || body.title.length > 500) {
      throw fail(400, 'Invalid YouTube video.');
    }
    const user = await getUser(req.session);
    const row = await transaction(getPool(), user.id, async client => {
      const candidates = await client.query(`SELECT e.id, e.feed_id, e.title, e.url, e.content, e.published_at,
        (e.image_url <> '') AS has_image, f.title AS feed_title,
        COALESCE(settings.allow_shorts, false) AS allow_shorts,
        COALESCE(s.saved, e.is_saved) AS saved, COALESCE(s.position_seconds, 0) AS position_seconds,
        COALESCE(s.duration_seconds, 0) AS duration_seconds, s.watched_at, COALESCE(s.revision, 0) AS revision
        FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
        LEFT JOIN reader_watch_state s ON s.entry_id = e.id
        LEFT JOIN reader_show_media_settings settings ON settings.feed_id = f.id
        WHERE f.user_id = $1 AND (${watchSource}) AND f.kind = 'youtube' AND strpos(e.url, $2) > 0
        ORDER BY (f.source_type = 'saved') DESC, e.created_at, e.id`, [user.id, body.video_id]);
      const existing = candidates.rows.find(candidate => youtubeId(candidate.url) === body.video_id);
      if (existing) return existing;
      const source = await client.query(`INSERT INTO reader_feeds (user_id, url, title, source_type, kind)
        VALUES ($1, 'urn:athena:reader:watch', 'YouTube videos', 'saved', 'youtube')
        ON CONFLICT (user_id, url) DO NOTHING RETURNING id`, [user.id]);
      const feed = source.rows[0] || (await client.query(`SELECT id FROM reader_feeds
        WHERE user_id = $1 AND url = 'urn:athena:reader:watch' AND source_type = 'saved' AND kind = 'youtube'`,
      [user.id])).rows[0];
      if (!feed) throw fail(409, 'Watch source conflicts with an existing subscription.');
      const inserted = await client.query(`INSERT INTO reader_entries (feed_id, entry_key, title, url, media_kind)
        VALUES ($1, $2, $3, $4, 'video')
        ON CONFLICT (feed_id, entry_key) DO NOTHING RETURNING id`,
      [feed.id, body.video_id, body.title.trim(), `https://www.youtube.com/watch?v=${body.video_id}`]);
      if (!inserted.rows.length) throw fail(409, 'Watch item changed; retry.');
      return { id: inserted.rows[0].id, feed_id: feed.id, title: body.title.trim(),
        url: `https://www.youtube.com/watch?v=${body.video_id}`, content: '', published_at: null,
        has_image: false, feed_title: 'YouTube videos', allow_shorts: false, saved: false,
        position_seconds: 0, duration_seconds: 0, watched_at: null, revision: 0 };
    });
    res.json({ video: { ...row, video_id: body.video_id } });
  }));
  router.get('/videos', handle(async (req, res) => {
    const user = await getUser(req.session);
    const view = req.query.view || 'new';
    const offset = req.query.offset ?? '0';
    if (!['new', 'later', 'history', 'all'].includes(view)
        || typeof offset !== 'string' || !/^\d{1,7}$/.test(offset) || Number(offset) > 1000000) {
      throw fail(400, 'Invalid Watch view or offset.');
    }
    const result = await getPool().query(`SELECT e.id, e.feed_id, e.title, e.url, e.content, e.published_at,
      (e.image_url <> '') AS has_image,
      f.title AS feed_title, COALESCE(show_settings.allow_shorts, false) AS allow_shorts,
      COALESCE(s.saved, e.is_saved) AS saved, COALESCE(s.position_seconds, 0) AS position_seconds,
      COALESCE(s.duration_seconds, 0) AS duration_seconds, s.watched_at, COALESCE(s.revision, 0) AS revision
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
      LEFT JOIN reader_watch_state s ON s.entry_id = e.id
      LEFT JOIN reader_show_media_settings show_settings ON show_settings.feed_id = f.id
      WHERE f.user_id = $1 AND (${watchSource}) AND f.kind = 'youtube'
        AND ($2 = 'all' OR $2 = 'new' AND s.watched_at IS NULL
          OR $2 = 'later' AND COALESCE(s.saved, e.is_saved) = true OR $2 = 'history' AND s.watched_at IS NOT NULL)
      ORDER BY CASE WHEN $2 = 'history' THEN s.watched_at END DESC NULLS LAST,
        COALESCE(e.published_at, e.created_at) DESC, e.id LIMIT 21 OFFSET $3`, [user.id, view, Number(offset)]);
    res.json({ videos: result.rows.slice(0, 20).filter(row => youtubeId(row.url)).map(row => ({
      ...row, video_id: youtubeId(row.url), classification: 'unknown',
    })), nextOffset: result.rows.length > 20 && Number(offset) + 20 <= 1000000 ? Number(offset) + 20 : null, classificationAvailable: false,
    classificationReason: 'Feed entries require an individual YouTube classification check.' });
  }));
  async function classifyVideo(id, res) {
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    let resource;
    try {
      resource = await resourceOpener(`https://www.youtube.com/shorts/${id}`, {
        timeoutMs: 12000, signal: controller.signal, headers: { Accept: 'text/html' },
      });
      if (!resource.response.ok) throw fail(502, `YouTube returned HTTP ${resource.response.status}.`);
      const raw = await readBounded(resource.response, 4 * 1024 * 1024, 'YouTube metadata');
      res.json(playerClassification(raw, resource.url, id));
    } finally {
      res.off('close', close);
      if (resource) await resource.close();
    }
  }
  router.get('/videos/:id/classification', limiter, handle(async (req, res) => {
    const user = await getUser(req.session);
    const row = await entry(req.params.id, user.id);
    await classifyVideo(youtubeId(row.url), res);
  }));
  router.get('/lookup/:id/classification', limiter, handle(async (req, res) => {
    await getUser(req.session);
    if (!videoIdPattern.test(req.params.id)) throw fail(400, 'Invalid video.');
    await classifyVideo(req.params.id, res);
  }));
  router.post('/videos/:id/calm-title', limiter, handle(async (req, res) => {
    const user = await getUser(req.session);
    const row = await entry(req.params.id, user.id);
    const ai = getAi();
    if (!ai) throw fail(503, 'Reader AI is not configured.');
    let result;
    try {
      result = await ai.transform({ instruction: 'Rewrite this video title in a calm, neutral tone. Preserve the facts and language, add nothing, and return only the title.',
        source: row.title, scope: 'whole' });
    } catch (error) {
      const mapped = ai.errorResponse(error);
      throw fail(mapped.status, mapped.error);
    }
    if (typeof result?.text !== 'string' || !result.text.trim()) throw fail(502, 'Reader AI returned an empty title.');
    res.json({ title: result.text.trim().slice(0, 500), generated: true });
  }));
  router.patch('/videos/:id/state', handle(async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).some(key => !['revision', 'saved', 'position_seconds', 'duration_seconds', 'started'].includes(key))
        || !Number.isInteger(body.revision) || body.revision < 0 || body.revision >= 2147483647
        || !['saved', 'position_seconds', 'duration_seconds', 'started'].some(key => key in body)
        || 'saved' in body && typeof body.saved !== 'boolean'
        || 'started' in body && body.started !== true
        || ['position_seconds', 'duration_seconds'].some(key => key in body
          && (typeof body[key] !== 'number' || !Number.isFinite(body[key]) || body[key] < 0 || body[key] > 604800))) {
      throw fail(400, 'Invalid Watch state.');
    }
    const user = await getUser(req.session);
    await entry(req.params.id, user.id);
    const result = await getPool().query(`INSERT INTO reader_watch_state
      (entry_id, saved, position_seconds, duration_seconds, watched_at, revision)
      SELECT e.id, COALESCE($4::boolean, e.is_saved), COALESCE($5::double precision, 0),
        COALESCE($6::double precision, 0), CASE WHEN $7::boolean THEN NOW() END, 1
      FROM reader_entries e JOIN reader_feeds f ON f.id = e.feed_id
      WHERE e.id = $1 AND f.user_id = $2 AND (${watchSource}) AND f.kind = 'youtube'
        AND ($3 = 0 OR EXISTS (SELECT 1 FROM reader_watch_state WHERE entry_id = e.id))
      ON CONFLICT (entry_id) DO UPDATE SET
        saved = COALESCE($4::boolean, reader_watch_state.saved),
        position_seconds = COALESCE($5::double precision, reader_watch_state.position_seconds),
        duration_seconds = COALESCE($6::double precision, reader_watch_state.duration_seconds),
        watched_at = CASE WHEN $7::boolean THEN NOW() ELSE reader_watch_state.watched_at END,
        revision = reader_watch_state.revision + 1
      WHERE reader_watch_state.revision = $3
      RETURNING saved, position_seconds, duration_seconds, watched_at, revision`,
    [req.params.id, user.id, body.revision, body.saved ?? null, body.position_seconds ?? null,
      body.duration_seconds ?? null, body.started === true]);
    if (!result.rows.length) throw fail(409, 'Watch state changed on another device. Reload before saving.');
    res.json({ state: result.rows[0] });
  }));
  async function fetchSegments(id, req, res) {
    const selected = typeof req.query.categories === 'string' ? req.query.categories.split(',') : [];
    if (!selected.length || selected.some(value => !categories.has(value)) || new Set(selected).size !== selected.length) {
      throw fail(400, 'Select valid SponsorBlock categories.');
    }
    const url = new URL('https://sponsor.ajay.app/api/skipSegments');
    url.searchParams.set('videoID', id);
    url.searchParams.set('categories', JSON.stringify(selected));
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', close);
    let resource;
    try {
      resource = await resourceOpener(url.href, { timeoutMs: 12000, signal: controller.signal,
        headers: { Accept: 'application/json' } });
      if (resource.response.status === 404) return res.json({ segments: [] });
      if (!resource.response.ok) throw fail(502, `SponsorBlock returned HTTP ${resource.response.status}.`);
      res.json({ segments: parseSegments(await readBounded(resource.response))
        .filter(segment => selected.includes(segment.category)) });
    } finally {
      res.off('close', close);
      if (resource) await resource.close();
    }
  }
  router.get('/videos/:id/segments', limiter, handle(async (req, res) => {
    const user = await getUser(req.session);
    const row = await entry(req.params.id, user.id);
    await fetchSegments(youtubeId(row.url), req, res);
  }));
  router.get('/lookup/:id/segments', limiter, handle(async (req, res) => {
    await getUser(req.session);
    if (!videoIdPattern.test(req.params.id)) throw fail(400, 'Invalid video.');
    await fetchSegments(req.params.id, req, res);
  }));
  return router;
}

module.exports = { createReaderWatchRouter, youtubeId, normalizeSegments, playerClassification };
