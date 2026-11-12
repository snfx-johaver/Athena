'use strict';

const crypto = require('node:crypto');
const { resolveServiceConfig } = require('./curatorServices');

const PAGE_SIZE = 50;
const MAX_ROWS = 20000;
const MAX_BYTES = 16 * 1024 * 1024;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const text = value => typeof value === 'string' ? value.slice(0, 300) : '';
const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

function failure(message, code = 'MEDIA_UPSTREAM') {
  return Object.assign(new Error(message), { code });
}

async function readJson(config, pathname, { maxBytes = MAX_BYTES, timeoutMs = 10000, signal } = {}) {
  if (!config.configured) throw failure(`${config.label} is not configured`, 'MEDIA_UNCONFIGURED');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let reader;
  try {
    const response = await fetch(config.url + pathname, {
      headers: { Accept: 'application/json', 'X-Api-Key': config.apiKey },
      redirect: 'error', signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    });
    if (!response.ok) throw failure(`${config.label} returned HTTP ${response.status}`);
    reader = response.body?.getReader();
    if (!reader) throw failure(`${config.label} returned no evidence`);
    const chunks = [];
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw failure(`${config.label} response exceeds the evidence limit`);
      chunks.push(Buffer.from(value));
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw failure(`${config.label} did not return valid JSON`); }
  } catch (error) {
    if (error.code === 'MEDIA_UPSTREAM' || error.code === 'MEDIA_UNCONFIGURED') throw error;
    throw failure(`${config.label} ${controller.signal.aborted || signal?.aborted ? 'request timed out' : 'request failed'}`);
  } finally {
    clearTimeout(timeout);
    try { if (reader) await reader.cancel(); }
    catch { throw failure(`${config.label} response cleanup failed`); }
  }
}

function array(value, label) {
  if (!Array.isArray(value) || value.length > MAX_ROWS || value.some(row => !object(row))) {
    throw failure(`${label} returned an invalid inventory`);
  }
  return value;
}

function language(value) {
  const raw = text(value).trim().toLowerCase();
  return ({ dut: 'nl', nld: 'nl', eng: 'en', ger: 'de', deu: 'de', fre: 'fr', fra: 'fr',
    spa: 'es', ita: 'it', por: 'pt', jpn: 'ja', und: 'und' })[raw] || raw;
}

function languages(value) {
  if (typeof value !== 'string') return null;
  return [...new Set(value.split(/[/,; ]+/).map(language).filter(Boolean))].slice(0, 30);
}

function subtitleEvidence(value, targetLanguage) {
  if (!object(value) || !Array.isArray(value.subtitles)) {
    return { state: 'unknown', route: 'inspect', tracks: null, missing: null };
  }
  if (value.subtitles.length > 200 || value.subtitles.some(track => !object(track)
      || typeof track.code2 !== 'string' || typeof track.forced !== 'boolean'
      || typeof track.hi !== 'boolean')) {
    throw failure('Bazarr returned invalid subtitle tracks');
  }
  const tracks = value.subtitles.map(track => {
    const embedded = Number.isSafeInteger(track.embedded_track_id) && track.embedded_track_id >= 0;
    const extension = typeof track.path === 'string' ? track.path.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() : null;
    return { language: language(track.code2), forced: track.forced, hi: track.hi,
      source: embedded ? 'embedded' : typeof track.path === 'string' && track.path ? 'sidecar' : 'unknown',
      text: ['srt', 'ass', 'ssa', 'vtt', 'subrip', 'webvtt'].includes(extension) ? true : null };
  });
  const full = tracks.filter(track => track.language === targetLanguage && !track.forced);
  const state = full.some(track => !track.hi) ? 'present' : full.length ? 'hi-only' : 'missing';
  const english = tracks.filter(track => track.language === 'en' && !track.forced);
  const route = state === 'present' ? 'available' : state === 'hi-only' ? 'clean'
    : english.some(track => track.source === 'sidecar' && track.text === true) ? 'translate'
      : english.length ? 'inspect-embedded' : 'search';
  return { state, route, tracks, missing: Array.isArray(value.missing_subtitles)
    ? [...new Set(value.missing_subtitles.map(track => language(track?.code2)).filter(Boolean))] : null };
}

function advice(row) {
  if (!row.codec) return { operation: 'inspect', reason: 'Technical metadata unavailable', executable: false };
  if (['vc1', 'vc-1', 'mpeg2video', 'mpeg-2', 'mpeg4', 'xvid'].includes(row.codec)) {
    return { operation: 'compatibility', reason: 'Legacy codec; check the target player before re-encoding', executable: false };
  }
  if (row.codec === 'h264' && row.bitDepth >= 10) {
    return { operation: 'compatibility', reason: '10-bit H.264 requires a player-specific compatibility review', executable: false };
  }
  if (/\bDV\b|Dolby Vision/i.test(row.dynamicRange || '')) {
    return { operation: 'inspect-dv', reason: 'Verify Dolby Vision profile and base-layer compatibility before conversion', executable: false };
  }
  if (row.codec === 'h264' && row.sizeBytes >= 2 * 1024 ** 3) {
    return { operation: 'compression', reason: 'HEVC candidate; savings and visual quality require a measured output', executable: false };
  }
  return { operation: 'none', reason: 'No specific candidate from available metadata; not a playback guarantee', executable: false };
}

function conversionEstimate(row, info) {
  const unavailable = reason => ({ available: false, reason });
  if (row.codec !== 'h264') return unavailable(row.codec === 'hevc' ? 'Already HEVC' : 'No HEVC estimate');
  if (row.dynamicRange && row.dynamicRange.toUpperCase() !== 'SDR' || row.bitDepth !== 8) {
    return unavailable('Requires 8-bit SDR');
  }
  const resolution = /^(\d+)x(\d+)$/i.exec(row.resolution || '');
  if (!resolution || Number(resolution[1]) <= 0 || Number(resolution[2]) <= 0) return unavailable('Resolution unavailable');
  if (Number(resolution[1]) > 1920 || Number(resolution[2]) > 1080) return unavailable('Outside 1080p profile');
  if (!positive(row.sizeBytes)) return unavailable('File size unavailable');
  if (!(row.bitrate > 0)) return unavailable('Video bitrate unavailable');
  const time = typeof info.runTime === 'string' && /^(\d{1,2}):([0-5]\d):([0-5]\d(?:\.\d+)?)$/.exec(info.runTime);
  if (!time) return unavailable('Duration unavailable');
  const seconds = Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]);
  if (seconds <= 0 || seconds > 48 * 3600) return unavailable('Duration unavailable');
  const videoBytes = Math.round(row.bitrate * seconds / 8);
  if (!positive(videoBytes) || videoBytes > row.sizeBytes) return unavailable('Inconsistent size metadata');
  const minBytes = Math.floor(videoBytes * 0.2), maxBytes = Math.floor(videoBytes * 0.4);
  return { available: true, conditionalOnSdr: !row.dynamicRange, minBytes, maxBytes, outputMinBytes: row.sizeBytes - maxBytes,
    outputMaxBytes: row.sizeBytes - minBytes, minPercent: minBytes / row.sizeBytes * 100,
    maxPercent: maxBytes / row.sizeBytes * 100 };
}

function fileRow(file, metadata, subtitles, targetLanguage) {
  if (!object(file) || !positive(file.id)) throw failure('Provider returned an invalid file identity');
  const info = object(file.mediaInfo) ? file.mediaInfo : {};
  const codec = text(info.videoCodec).toLowerCase();
  const row = {
    id: `${metadata.kind}:${file.id}`, fileId: file.id, providerId: metadata.id,
    libraryId: metadata.libraryId || metadata.id,
    kind: metadata.kind, title: text(metadata.title) || 'Untitled media',
    year: Number.isSafeInteger(metadata.year) ? metadata.year : null,
    sizeBytes: nonnegative(file.size), codec: ({ h265: 'hevc', avc: 'h264', x264: 'h264', x265: 'hevc' })[codec] || codec || null,
    resolution: text(info.resolution) || null, bitDepth: nonnegative(info.videoBitDepth),
    bitrate: nonnegative(info.videoBitrate) > 0 ? info.videoBitrate : null,
    dynamicRange: text(info.videoDynamicRangeType) || text(info.videoDynamicRange) || null,
    audio: languages(info.audioLanguages), reportedSubtitleLanguages: languages(info.subtitles),
    subtitles: subtitleEvidence(subtitles, targetLanguage),
    quality: text(file.quality?.quality?.name) || null,
    observedSource: metadata.kind === 'movie' ? 'Radarr / Bazarr' : 'Sonarr / Bazarr',
  };
  row.advice = advice(row);
  row.estimate = conversionEstimate(row, info);
  return row;
}

function validateQuery(input = {}) {
  const allowed = ['kind', 'seriesId', 'q', 'codec', 'subtitle', 'sort', 'page', 'review'];
  if (!object(input) || Object.keys(input).some(key => !allowed.includes(key))
      || Object.values(input).some(value => typeof value !== 'string')
      || !['movie', 'series', 'episode'].includes(input.kind || 'movie')
      || (input.q || '').length > 120 || (input.codec || '').length > 30
      || !['', 'present', 'missing', 'hi-only', 'unknown'].includes(input.subtitle || '')
      || !['', '1'].includes(input.review || '')
      || !['title', 'size', 'codec'].includes(input.sort || 'title')
      || input.page !== undefined && (!/^[1-9]\d{0,3}$/.test(input.page) || Number(input.page) > 400)
      || input.kind === 'episode' && (!/^[1-9]\d{0,8}$/.test(input.seriesId || ''))
      || input.kind !== 'episode' && input.seriesId !== undefined) {
    throw failure('Choose a supported media view and valid filters', 'MEDIA_INVALID_INPUT');
  }
  return { kind: input.kind || 'movie', seriesId: input.seriesId ? Number(input.seriesId) : null,
    q: input.q || '', codec: input.codec || '', subtitle: input.subtitle || '',
    sort: input.sort || 'title', page: input.page ? Number(input.page) : 1, review: input.review === '1' };
}

function summary(items) {
  const codecs = new Map(), subtitles = new Map(), candidates = new Map();
  let measuredBytes = 0, knownSizes = 0, estimatedFiles = 0, conditionalFiles = 0, minBytes = 0, maxBytes = 0;
  for (const row of items) {
    codecs.set(row.codec || 'Unknown', (codecs.get(row.codec || 'Unknown') || 0) + 1);
    subtitles.set(row.subtitles.state, (subtitles.get(row.subtitles.state) || 0) + 1);
    candidates.set(row.advice.operation, (candidates.get(row.advice.operation) || 0) + 1);
    if (row.sizeBytes !== null) { measuredBytes += row.sizeBytes; knownSizes++; }
    if (row.estimate?.available) {
      estimatedFiles++;
      if (row.estimate.conditionalOnSdr) conditionalFiles++;
      minBytes += row.estimate.minBytes;
      maxBytes += row.estimate.maxBytes;
    }
  }
  const counts = map => [...map].map(([label, total]) => ({ label, total })).sort((a, b) => b.total - a.total);
  return { files: items.length, measuredBytes, knownSizes, codecs: counts(codecs),
    subtitles: counts(subtitles), candidates: counts(candidates),
    estimates: { files: estimatedFiles, conditionalFiles, minBytes: estimatedFiles ? minBytes : null,
      maxBytes: estimatedFiles ? maxBytes : null } };
}

function pageSnapshot(snapshot, query) {
  let items = snapshot.items.filter(row => (!query.q || row.title.toLowerCase().includes(query.q.toLowerCase()))
    && (!query.codec || row.codec === query.codec)
    && (!query.subtitle || row.subtitles.state === query.subtitle)
    && (!query.review || row.advice.operation !== 'none'));
  const total = items.length;
  const facets = summary(items);
  items = items.slice().sort((a, b) => query.sort === 'size'
    ? (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1) || a.title.localeCompare(b.title)
    : query.sort === 'codec' ? (a.codec || '').localeCompare(b.codec || '') || a.title.localeCompare(b.title)
      : a.title.localeCompare(b.title));
  return { ...snapshot, items: items.slice((query.page - 1) * PAGE_SIZE, query.page * PAGE_SIZE),
    facets, total, inventoryTotal: snapshot.items.length, page: query.page, pageSize: PAGE_SIZE, query };
}

function createWorkbench({ read = readJson, now = Date.now } = {}) {
  const cache = new Map();
  let active = 0;

  async function snapshot(query, integrations, env) {
    const targetLanguage = language(integrations.mediaSubtitleLanguage || '');
    if (!/^[a-z]{2}$/.test(targetLanguage)) {
      throw failure('Choose the subtitle target language in Admin > Integrations > Media', 'MEDIA_UNCONFIGURED');
    }
    const configs = Object.fromEntries(['radarr', 'sonarr', 'bazarr'].map(id =>
      [id, resolveServiceConfig(id, integrations, env)]));
    const key = crypto.createHash('sha256').update(JSON.stringify([
      query.kind, query.seriesId, targetLanguage, configs,
    ])).digest('hex');
    const saved = cache.get(key);
    if (saved && now() - saved.createdAt < 60000) return saved.promise;
    if (active >= 2) throw failure('Media evidence is already refreshing; try again shortly', 'MEDIA_BUSY');
    if (cache.size >= 8) cache.delete(cache.keys().next().value);
    active++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    const scopedRead = (config, pathname) => {
      if (controller.signal.aborted) throw failure('Media evidence exceeded its total deadline');
      return read(config, pathname, { signal: controller.signal });
    };
    const promise = load(query, targetLanguage, configs, scopedRead)
      .catch(error => { cache.delete(key); throw error; })
      .finally(() => { controller.abort(); active--; clearTimeout(timer); });
    cache.set(key, { createdAt: now(), promise });
    return promise;
  }

  async function bazarrMovies(config, gaps, scopedRead) {
    if (!config.configured) { gaps.push('Bazarr not configured; subtitle coverage unknown'); return new Map(); }
    try {
      const result = new Map();
      let total;
      for (let start = 0; start < (total ?? 1); start += 500) {
        const page = await scopedRead(config, `/api/movies?start=${start}&length=500`);
        if (!object(page) || !Number.isSafeInteger(page.total) || page.total < 0 || page.total > MAX_ROWS
            || !Array.isArray(page.data) || page.data.length > 500
            || page.data.some(row => !object(row) || !positive(row.radarrId))
            || total !== undefined && page.total !== total || page.data.length !== Math.min(500, page.total - start)) {
          throw failure('Bazarr inventory pagination changed or is invalid');
        }
        total = page.total;
        for (const row of page.data) {
          if (result.has(row.radarrId)) throw failure('Bazarr returned duplicate movie identities');
          result.set(row.radarrId, row);
        }
      }
      return result;
    } catch (error) {
      gaps.push(error.message);
      return new Map();
    }
  }

  async function load(query, targetLanguage, configs, scopedRead) {
    const checkedAt = new Date(now()).toISOString();
    const gaps = [];
    if (query.kind === 'series') {
      const rows = array(await scopedRead(configs.sonarr, '/api/v3/series'), 'Sonarr');
      if (rows.some(row => !positive(row.id)) || new Set(rows.map(row => row.id)).size !== rows.length) {
        throw failure('Sonarr returned invalid series identities');
      }
      return { kind: 'series', checkedAt, targetLanguage, gaps, state: 'available',
        items: rows.map(row => ({ id: row.id, title: text(row.title) || 'Untitled series',
          year: Number.isSafeInteger(row.year) ? row.year : null,
          files: nonnegative(row.statistics?.episodeFileCount) })) };
    }
    let items;
    if (query.kind === 'movie') {
      const [movies, subtitleMap] = await Promise.all([
        scopedRead(configs.radarr, '/api/v3/movie').then(value => array(value, 'Radarr')),
        bazarrMovies(configs.bazarr, gaps, scopedRead),
      ]);
      if (movies.some(row => !positive(row.id) || typeof row.hasFile !== 'boolean')
          || new Set(movies.map(row => row.id)).size !== movies.length) {
        throw failure('Radarr returned invalid movie identities');
      }
      items = movies.filter(row => row.hasFile).map(row => fileRow(row.movieFile,
        { kind: 'movie', id: row.id, title: row.title, year: row.year }, subtitleMap.get(row.id), targetLanguage));
    } else {
      const series = await scopedRead(configs.sonarr, `/api/v3/series/${query.seriesId}`);
      if (!object(series) || series.id !== query.seriesId) throw failure('Sonarr series identity changed');
      const [files, episodes] = await Promise.all([
        scopedRead(configs.sonarr, `/api/v3/episodefile?seriesId=${query.seriesId}`).then(value => array(value, 'Sonarr')),
        scopedRead(configs.sonarr, `/api/v3/episode?seriesId=${query.seriesId}`).then(value => array(value, 'Sonarr')),
      ]);
      if (episodes.some(row => !positive(row.id) || row.seriesId !== query.seriesId
          || !Number.isSafeInteger(row.episodeFileId) || row.episodeFileId < 0
          || !Number.isSafeInteger(row.seasonNumber) || row.seasonNumber < 0
          || !Number.isSafeInteger(row.episodeNumber) || row.episodeNumber < 0)
          || new Set(episodes.map(row => row.id)).size !== episodes.length) {
        throw failure('Sonarr returned invalid episode identities');
      }
      let bazarr = [];
      try {
        const value = await scopedRead(configs.bazarr, `/api/episodes?seriesid[]=${query.seriesId}`);
        const rows = array(value?.data, 'Bazarr');
        if (rows.some(row => !positive(row.sonarrEpisodeId))
            || new Set(rows.map(row => row.sonarrEpisodeId)).size !== rows.length) {
          throw failure('Bazarr episode identities are invalid');
        }
        bazarr = rows;
      } catch (error) { gaps.push(error.message); }
      const byId = new Map(bazarr.map(row => [row.sonarrEpisodeId, row]));
      const byFile = new Map();
      for (const episode of episodes) {
        if (!episode.episodeFileId) continue;
        if (!byFile.has(episode.episodeFileId)) byFile.set(episode.episodeFileId, []);
        byFile.get(episode.episodeFileId).push(episode);
      }
      items = files.map(file => {
        if (file.seriesId !== query.seriesId) throw failure('Sonarr returned files from another series');
        const associated = byFile.get(file.id) || [];
        const subtitleRows = associated.map(row => byId.get(row.id));
        const evidence = subtitleRows.map(row => subtitleEvidence(row, targetLanguage));
        const sameCoverage = associated.length && evidence.every(row =>
          row.state !== 'unknown' && row.state === evidence[0].state);
        const subtitle = sameCoverage ? subtitleRows[0] : null;
        const title = text(series.title) + (associated.length ? ' / ' + associated.map(row =>
          `S${String(row.seasonNumber).padStart(2, '0')}E${String(row.episodeNumber).padStart(2, '0')}`).join(' + ') : ' / Episode identity unknown');
        return fileRow(file, { kind: 'episode', id: associated.length === 1 ? associated[0].id : null,
          title, year: series.year, libraryId: query.seriesId }, subtitle, targetLanguage);
      });
    }
    if (new Set(items.map(row => row.id)).size !== items.length) throw failure('Provider returned duplicate file identities');
    return { kind: query.kind, checkedAt, targetLanguage, gaps, state: gaps.length ? 'degraded' : 'available', items };
  }

  return {
    async inspect(input, integrations = {}, env = process.env) {
      const query = validateQuery(input);
      const result = await snapshot(query, integrations, env);
      if (query.kind === 'series') {
        const items = result.items.filter(row => !query.q || row.title.toLowerCase().includes(query.q.toLowerCase()));
        return { ...result, items: items.slice((query.page - 1) * PAGE_SIZE, query.page * PAGE_SIZE),
          total: items.length, inventoryTotal: result.items.length, page: query.page, pageSize: PAGE_SIZE, query };
      }
      return pageSnapshot(result, query);
    },
  };
}

module.exports = { PAGE_SIZE, MAX_BYTES, readJson, validateQuery, language, languages,
  subtitleEvidence, advice, conversionEstimate, fileRow, summary, pageSnapshot, createWorkbench };
