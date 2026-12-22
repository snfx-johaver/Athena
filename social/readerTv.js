'use strict';

const express = require('express');
const { randomBytes } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const rateLimit = require('express-rate-limit');

const fail = (status, message) => Object.assign(new Error(message), { status });
const MAX_PLAYLIST = 1024 * 1024;
const MAX_GUIDE = 8 * 1024 * 1024;
const MAX_MEDIA = 8 * 1024 * 1024;
const MAX_RESOURCES = 3000;
const TTL = 4 * 60 * 60 * 1000;
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const clean = (value, limit = 200) => String(value?.['#text'] ?? value ?? '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, limit);

function publicHttpUrl(value, base) {
  try {
    const url = new URL(value, base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash
        || url.href.length > 2048 || url.port && !['80', '443'].includes(url.port)) return '';
    return url.href;
  } catch { return ''; }
}

async function readBytes(response, maximum) {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum)) {
    await response.body?.cancel();
    throw fail(502, 'TV provider response exceeds the size limit.');
  }
  if (!response.body?.getReader) throw fail(502, 'TV provider response cannot be streamed.');
  const reader = response.body.getReader(), chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) throw fail(502, 'TV provider response exceeds the size limit.');
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  }
  return Buffer.concat(chunks);
}

function parseLineup(raw, base) {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '#EXTM3U') throw fail(422, 'TV lineup must be an extended M3U playlist.');
  const channels = [];
  let pending = null;
  for (const rawLine of lines.slice(1)) {
    const line = rawLine.trim();
    if (line.startsWith('#EXTINF:')) {
      let comma = -1, quoted = false;
      for (let index = 0; index < line.length; index++) {
        if (line[index] === '"') quoted = !quoted;
        if (line[index] === ',' && !quoted) { comma = index; break; }
      }
      if (comma < 0) throw fail(422, 'TV lineup contains an invalid channel.');
      const attrs = line.slice(0, comma);
      const guideId = /\btvg-id="([^"]*)"/i.exec(attrs)?.[1] || '';
      pending = { name: clean(line.slice(comma + 1)), guideId: clean(guideId) };
    } else if (line && !line.startsWith('#') && pending) {
      const url = publicHttpUrl(line, base);
      if (!url || !pending.name) throw fail(422, 'TV lineup contains an invalid channel URL or name.');
      channels.push({ ...pending, url });
      if (channels.length > 200) throw fail(413, 'TV lineup has more than 200 channels.');
      pending = null;
    }
  }
  if (!channels.length) throw fail(422, 'TV lineup contains no channels.');
  return channels;
}

function guideTime(value) {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s+([+-])(\d{2})(\d{2})$/.exec(String(value || ''));
  if (!match) return null;
  const [, y, mo, d, h, mi, s, sign, oh, om] = match;
  const date = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s));
  if (date.getUTCFullYear() !== +y || date.getUTCMonth() !== +mo - 1 || date.getUTCDate() !== +d
      || +h > 23 || +mi > 59 || +s > 59 || +oh > 23 || +om > 59) return null;
  return date.getTime() - (sign === '+' ? 1 : -1) * (+oh * 60 + +om) * 60000;
}

function parseGuide(raw, channelIds, now = Date.now()) {
  if (/<!DOCTYPE|<!ENTITY/i.test(raw) || XMLValidator.validate(raw) !== true) throw fail(422, 'TV guide is invalid XMLTV.');
  const data = new XMLParser({ ignoreAttributes: false, parseTagValue: false }).parse(raw);
  if (!data.tv || typeof data.tv !== 'object') throw fail(422, 'TV guide is not XMLTV.');
  const programmes = list(data.tv.programme);
  if (programmes.length > 50000) throw fail(413, 'TV guide has too many programmes.');
  const output = Object.create(null);
  for (const programme of programmes) {
    const id = String(programme?.['@_channel'] || '');
    if (!channelIds.has(id)) continue;
    const start = guideTime(programme['@_start']), end = guideTime(programme['@_stop']);
    const title = clean(list(programme.title)[0]);
    if (start === null || end === null || end <= start || !title || end < now - 1800000 || start > now + 43200000) continue;
    (output[id] ||= []).push({ start, end, title, description: clean(list(programme.desc)[0], 600) });
  }
  for (const values of Object.values(output)) values.sort((a, b) => a.start - b.start);
  return output;
}

function rewriteManifest(raw, base, register, depth) {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '#EXTM3U') throw fail(422, 'The TV stream is not an HLS playlist.');
  let playlistNext = false;
  const output = lines.map(rawLine => {
    const line = rawLine.trim();
    if (!line) return '';
    if (!line.startsWith('#')) {
      const kind = playlistNext ? 'playlist' : 'media';
      playlistNext = false;
      return register(line, base, kind, depth + (kind === 'playlist' ? 1 : 0));
    }
    if (line.startsWith('#EXT-X-STREAM-INF:')) { playlistNext = true; return line; }
    if (/^#EXT-X-(?:SESSION-KEY|SESSION-DATA|CONTENT-STEERING|DEFINE|PART|PRELOAD-HINT|RENDITION-REPORT|SKIP):/i.test(line)) {
      throw fail(422, 'This TV stream uses an unsupported HLS feature.');
    }
    if (line.startsWith('#EXT-X-KEY:') && !/^#EXT-X-KEY:METHOD=(?:NONE|AES-128)(?:,|$)/.test(line)) {
      throw fail(422, 'This TV stream uses unsupported encryption.');
    }
    if (/\bURI\s*=/i.test(line)) {
      const match = /^(#EXT-X-(MEDIA|I-FRAME-STREAM-INF|MAP|KEY):.*?\bURI=)"([^"]+)"(.*)$/.exec(line);
      if (!match || /\bURI\s*=/i.test(match[4])) throw fail(422, 'This TV stream uses an unsupported HLS resource.');
      const kind = ['MEDIA', 'I-FRAME-STREAM-INF'].includes(match[2]) ? 'playlist' : match[2] === 'KEY' ? 'key' : 'media';
      return `${match[1]}"${register(match[3], base, kind, depth + (kind === 'playlist' ? 1 : 0))}"${match[4]}`;
    }
    return line;
  });
  if (playlistNext) throw fail(422, 'TV stream playlist is incomplete.');
  return output.join('\n');
}

function createReaderTvRouter({ getPool, getUser, resourceOpener }) {
  const router = express.Router();
  const sessions = new Map(), activeByUser = new Map();
  let activeRequests = 0;
  router.use(['/lineup', '/guide'], rateLimit({ windowMs: 60000, max: 30, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many TV metadata requests; try again shortly.' } }));
  const handle = fn => (req, res) => void Promise.resolve(fn(req, res)).catch(error => {
    if (!res.headersSent) res.status(error.status || 502).json({ error: error.status ? error.message : 'TV provider request failed.' });
    else res.destroy();
  });
  async function settings(req) {
    const user = await getUser(req.session);
    const row = (await getPool().query('SELECT preferences FROM reader_preferences WHERE user_id = $1', [user.id])).rows[0];
    const tv = row?.preferences?.watch_tv;
    if (!tv?.enabled || !publicHttpUrl(tv.lineup_url)) throw fail(403, 'Live TV is disabled or not configured.');
    return { user, tv };
  }
  async function fetchBytes(url, maxBytes, signal, headers = {}) {
    const resource = await resourceOpener(url, { signal, timeoutMs: 15000, headers });
    try {
      if (!resource.response.ok) {
        await resource.response.body?.cancel();
        throw fail(502, `TV provider returned HTTP ${resource.response.status}.`);
      }
      return { bytes: await readBytes(resource.response, maxBytes), url: resource.url || url,
        status: resource.response.status, headers: resource.response.headers };
    } finally { await resource.close(); }
  }
  function prune() {
    for (const [key, session] of sessions) if (session.expires <= Date.now()) sessions.delete(key);
  }
  const token = () => randomBytes(18).toString('hex');
  function reserve(userId) {
    if (activeRequests >= 16 || (activeByUser.get(userId) || 0) >= 4) throw fail(429, 'Too many TV stream requests.');
    activeRequests++; activeByUser.set(userId, (activeByUser.get(userId) || 0) + 1);
    return () => {
      activeRequests--;
      const remaining = activeByUser.get(userId) - 1;
      if (remaining) activeByUser.set(userId, remaining); else activeByUser.delete(userId);
    };
  }
  function addResource(session, url, base, kind, depth = 0) {
    const target = publicHttpUrl(url, base);
    if (!target || depth > 4) throw fail(422, 'TV stream references an invalid or deeply nested resource.');
    const key = `${kind}:${depth}:${target}`;
    let id = session.byUrl.get(key);
    if (!id) {
      if (session.resources.size >= MAX_RESOURCES) throw fail(429, 'TV stream has too many resources.');
      id = token(); session.byUrl.set(key, id); session.resources.set(id, { url: target, kind, depth });
    }
    return `/social/api/reader/media/tv/stream/${session.id}/${id}`;
  }
  router.get('/lineup', handle(async (req, res) => {
    const { user, tv } = await settings(req);
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const release = reserve(user.id);
    try {
      const result = await fetchBytes(tv.lineup_url, MAX_PLAYLIST, controller.signal);
      const channels = parseLineup(result.bytes.toString('utf8'), result.url);
      prune();
      for (const [key, session] of sessions) if (session.userId === user.id) sessions.delete(key);
      if (sessions.size >= 64) throw fail(503, 'TV streaming capacity is busy.');
      const session = { id: token(), userId: user.id, lineupUrl: tv.lineup_url, expires: Date.now() + TTL,
        resources: new Map(), byUrl: new Map() };
      sessions.set(session.id, session);
      res.json({ channels: channels.map(channel => ({ name: channel.name, guideId: channel.guideId,
        stream: addResource(session, channel.url, result.url, 'playlist') })) });
    } finally { release(); }
  }));
  router.get('/guide', handle(async (req, res) => {
    const { user, tv } = await settings(req);
    if (!publicHttpUrl(tv.guide_url)) throw fail(424, 'No public XMLTV guide is configured.');
    prune();
    const session = [...sessions.values()].find(item => item.userId === user.id && item.lineupUrl === tv.lineup_url);
    if (!session) throw fail(409, 'Load the TV lineup before its guide.');
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const release = reserve(user.id);
    try {
      const lineup = await fetchBytes(tv.lineup_url, MAX_PLAYLIST, controller.signal);
      const ids = new Set(parseLineup(lineup.bytes.toString('utf8'), lineup.url).map(channel => channel.guideId).filter(Boolean));
      const guide = await fetchBytes(tv.guide_url, MAX_GUIDE, controller.signal);
      res.json({ programmes: parseGuide(guide.bytes.toString('utf8'), ids) });
    } finally { release(); }
  }));
  router.get('/player.js', handle(async (req, res) => {
    await settings(req);
    res.type('application/javascript').send(await readFile(require.resolve('hls.js/dist/hls.min.js')));
  }));
  router.get('/stream/:session/:resource', handle(async (req, res) => {
    const { user, tv } = await settings(req);
    prune();
    const session = sessions.get(req.params.session), item = session?.resources.get(req.params.resource);
    if (!session || session.userId !== user.id || session.lineupUrl !== tv.lineup_url || !item) throw fail(404, 'TV stream has expired.');
    const range = req.get('range');
    const rangeMatch = range && /^bytes=(\d+)-(\d*)$/.exec(range);
    const start = rangeMatch && Number(rangeMatch[1]);
    const end = rangeMatch?.[2] ? Number(rangeMatch[2]) : null;
    if (range && (!rangeMatch || !Number.isSafeInteger(start)
        || end !== null && (!Number.isSafeInteger(end) || end - start >= MAX_MEDIA || end < start)
        || item.kind !== 'media' && (item.kind !== 'playlist' || range !== 'bytes=0-'))) {
      throw fail(416, 'Unsupported TV byte range.');
    }
    const release = reserve(user.id);
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      const result = await fetchBytes(item.url, item.kind === 'playlist' ? MAX_PLAYLIST : item.kind === 'key' ? 64 : MAX_MEDIA,
        controller.signal, range && item.kind === 'media' ? { Range: range } : {});
      if (range && item.kind === 'media') {
        const contentRange = /^bytes (\d+)-(\d+)\/(?:\d+|\*)$/.exec(result.headers.get('content-range') || '');
        const actualEnd = contentRange && Number(contentRange[2]);
        if (result.status !== 206 || !contentRange || Number(contentRange[1]) !== start
            || !Number.isSafeInteger(actualEnd) || actualEnd < start || end !== null && actualEnd !== end
            || result.bytes.length !== actualEnd - start + 1) {
          throw fail(502, 'TV provider did not honor the byte range.');
        }
        res.status(206).set('Content-Range', result.headers.get('content-range'));
      }
      if (item.kind === 'playlist') {
        const output = rewriteManifest(result.bytes.toString('utf8'), result.url,
          (url, base, kind, depth) => addResource(session, url, base, kind, depth), item.depth);
        res.type('application/vnd.apple.mpegurl').send(output);
      } else {
        res.type('application/octet-stream').send(result.bytes);
      }
    } finally {
      release();
    }
  }));
  return router;
}

module.exports = { createReaderTvRouter, publicHttpUrl, parseLineup, parseGuide, rewriteManifest };
