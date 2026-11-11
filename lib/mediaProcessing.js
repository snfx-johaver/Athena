'use strict';

const { resolveServiceConfig, normalizeBaseUrl } = require('./curatorServices');
const { readJson, language: normalizeLanguage, subtitleEvidence } = require('./mediaWorkbench');
const OPERATIONS = new Set(['transcode', 'compatibility', 'remux', 'dv7-to-p8', 'subtitle-pipeline', 'extract', 'clean', 'sync']);
const ID = /^[a-f0-9]{32}$/;
const failure = (message, code) => Object.assign(new Error(message), { code });

function config(integrations) {
  const url = normalizeBaseUrl(integrations.mediaWorkerUrl);
  const token = integrations.mediaWorkerToken;
  if (!url || !/^[a-f0-9]{64}$/.test(token || '')) {
    throw failure('Configure the isolated Media worker in Admin > Integrations > Media', 'MEDIA_UNCONFIGURED');
  }
  return { url, token };
}
function validateStart(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !['kind', 'fileId', 'libraryId', 'operation', 'confirm'].includes(key))
      || input.confirm !== true || !OPERATIONS.has(input.operation)
      || !['movie', 'episode'].includes(input.kind)
      || !Number.isSafeInteger(input.fileId) || input.fileId <= 0
      || !Number.isSafeInteger(input.libraryId) || input.libraryId <= 0) {
    throw failure('Choose one current file and confirm a supported operation', 'MEDIA_INVALID_INPUT');
  }
  return input;
}
async function request(integrations, pathname, { method = 'GET', body, sha256, signal, owner, range } = {}) {
  const { url, token } = config(integrations);
  if (!/^[a-f0-9]{64}$/.test(owner || '')) throw failure('Authenticated Media job owner required', 'MEDIA_INVALID_INPUT');
  let response;
  try {
    response = await fetch(url + pathname, {
      method, redirect: 'error', signal: signal || AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', 'X-Media-Owner': owner,
        ...(method === 'POST' ? { 'Content-Type': 'application/json', 'X-Media-Confirm': 'true' } : {}),
        ...(range ? { Range: range } : {}),
        ...(sha256 ? { 'X-Media-Output-Sha256': sha256 } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch { throw failure('Media worker response not confirmed. Inspect its jobs before retrying.', 'MEDIA_UPSTREAM'); }
  if (pathname.endsWith('/preview') && response.ok) return response;
  if (!response.body) throw failure('Media worker returned no evidence', 'MEDIA_UPSTREAM');
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 1024 * 1024) throw failure('Worker evidence exceeded its bound', 'MEDIA_UPSTREAM');
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (error.code === 'MEDIA_UPSTREAM') throw error;
    throw failure('Media worker response not confirmed. Inspect its jobs before retrying.', 'MEDIA_UPSTREAM');
  } finally {
    try { await reader.cancel(); }
    catch { throw failure('Media worker response cleanup not confirmed', 'MEDIA_UPSTREAM'); }
  }
  const text = Buffer.concat(chunks).toString('utf8');
  let value;
  try { value = JSON.parse(text); }
  catch { throw failure('Media worker returned invalid evidence', 'MEDIA_UPSTREAM'); }
  if (!response.ok) throw failure(typeof value.error === 'string' ? value.error.slice(0, 500)
    : 'Media worker request not confirmed', response.status === 409 ? 'MEDIA_BUSY' : 'MEDIA_UPSTREAM');
  return value;
}
function validateReceipt(value) {
  if (!value || !ID.test(value.id || '') || !OPERATIONS.has(value.operation)
      || !['starting', 'running', 'review', 'accepted', 'declined', 'failed', 'canceled', 'interrupted', 'accepting'].includes(value.status)
      || value.originalPreserved !== true) throw failure('Media worker returned an invalid job receipt', 'MEDIA_UPSTREAM');
  return value;
}
function chooseSidecar(rows, language, operation) {
  const choices = rows.map(row => {
    subtitleEvidence(row, language);
    return (row.subtitles || []).filter(track => !track.forced
      && !(Number.isSafeInteger(track.embedded_track_id) && track.embedded_track_id >= 0)
      && typeof track.path === 'string' && track.path.startsWith('/') && /\.srt$/i.test(track.path)
      && (normalizeLanguage(track.code2) === language
        || operation === 'subtitle-pipeline' && normalizeLanguage(track.code2) === 'en'));
  });
  const common = (choices[0] || []).filter(track => choices.every(tracks => tracks.some(other =>
    other.path === track.path && normalizeLanguage(other.code2) === normalizeLanguage(track.code2))));
  common.sort((a, b) => Number(normalizeLanguage(b.code2) === language)
    - Number(normalizeLanguage(a.code2) === language) || Number(a.hi) - Number(b.hi));
  return common[0] ? { subtitle: common[0].path, subtitleLanguage: normalizeLanguage(common[0].code2) } : {};
}
async function sidecar(input, file, service, integrations, env, language) {
  if (!['subtitle-pipeline', 'extract', 'clean', 'sync'].includes(input.operation)) return {};
  const bazarr = resolveServiceConfig('bazarr', integrations, env);
  if (!bazarr.configured) return {};
  const path = input.kind === 'movie' ? `/api/movies?radarrid[]=${input.libraryId}&start=0&length=2`
    : `/api/episodes?seriesid[]=${input.libraryId}`;
  const value = await readJson(bazarr, path);
  if (!Array.isArray(value.data) || value.data.length > 20000) {
    throw failure('Bazarr returned invalid subtitle file evidence; no processing started', 'MEDIA_UPSTREAM');
  }
  let identities;
  if (input.kind === 'movie') identities = [input.libraryId];
  else {
    const episodes = await readJson(service, `/api/v3/episode?seriesId=${input.libraryId}`);
    if (!Array.isArray(episodes) || episodes.length > 20000) {
      throw failure('Episode identity evidence unavailable; no processing started', 'MEDIA_UPSTREAM');
    }
    identities = episodes.filter(episode => episode.episodeFileId === file.id).map(episode => episode.id);
    if (!identities.length || identities.some(id => !Number.isSafeInteger(id) || id <= 0)) {
      throw failure('Episode file association changed; refresh before starting', 'MEDIA_UPSTREAM');
    }
  }
  const key = input.kind === 'movie' ? 'radarrId' : 'sonarrEpisodeId';
  const rows = identities.map(id => value.data.filter(row => row[key] === id));
  if (rows.some(matches => matches.length > 1)) {
    throw failure('Ambiguous Bazarr subtitle identity; no processing started', 'MEDIA_UPSTREAM');
  }
  if (rows.some(matches => matches.length !== 1)) return {};
  return chooseSidecar(rows.map(matches => matches[0]), language, input.operation);
}
async function start(input, integrations, env = process.env, owner) {
  validateStart(input);
  config(integrations);
  const language = integrations.mediaSubtitleLanguage;
  if (!/^[a-z]{2}$/.test(language || '')) throw failure('Configure the target subtitle language first', 'MEDIA_UNCONFIGURED');
  const service = resolveServiceConfig(input.kind === 'movie' ? 'radarr' : 'sonarr', integrations, env);
  let file, title;
  if (input.kind === 'movie') {
    const movie = await readJson(service, `/api/v3/movie/${input.libraryId}`);
    if (movie.id !== input.libraryId || movie.hasFile !== true || movie.movieFile?.id !== input.fileId) {
      throw failure('Movie file changed; refresh its evidence before starting', 'MEDIA_INVALID_INPUT');
    }
    file = movie.movieFile; title = movie.title;
  } else {
    file = await readJson(service, `/api/v3/episodefile/${input.fileId}`);
    if (file.id !== input.fileId || file.seriesId !== input.libraryId) {
      throw failure('Episode file changed; refresh its evidence before starting', 'MEDIA_INVALID_INPUT');
    }
    const series = await readJson(service, `/api/v3/series/${input.libraryId}`);
    if (series.id !== input.libraryId) throw failure('Series identity changed', 'MEDIA_INVALID_INPUT');
    title = series.title;
  }
  if (typeof file.path !== 'string' || !file.path.startsWith('/')) {
    throw failure('Provider did not return a supported absolute media path', 'MEDIA_UPSTREAM');
  }
  const subtitle = await sidecar(input, file, service, integrations, env, language);
  const result = await request(integrations, '/jobs', { method: 'POST', owner, body: {
    source: file.path, title: String(title || 'Media file').slice(0, 300),
    operation: input.operation, language, confirm: true, ...subtitle,
  } });
  return validateReceipt(result);
}
async function jobs(integrations, owner) {
  const value = await request(integrations, '/jobs', { owner });
  if (!Array.isArray(value.jobs) || value.jobs.length > 30) throw failure('Invalid media job inventory', 'MEDIA_UPSTREAM');
  if (!value.capabilities || !['cpu', 'nvenc-1080-sdr'].includes(value.capabilities.profile)
      || !Array.isArray(value.capabilities.operations)
      || value.capabilities.operations.some(operation => !OPERATIONS.has(operation))) {
    throw failure('Media worker capabilities were not confirmed', 'MEDIA_UPSTREAM');
  }
  return { jobs: value.jobs.map(validateReceipt), capabilities: value.capabilities };
}
async function action(input, integrations, owner) {
  if (!input || Object.keys(input).some(key => !['id', 'action', 'sha256', 'confirm'].includes(key))
      || input.confirm !== true || !ID.test(input.id || '') || !['cancel', 'accept', 'decline'].includes(input.action)
      || input.action !== 'cancel' && !/^[a-f0-9]{64}$/.test(input.sha256 || '')) {
    throw failure('Confirm an exact current job and output receipt', 'MEDIA_INVALID_INPUT');
  }
  return validateReceipt(await request(integrations, `/jobs/${input.id}/${input.action}`, {
    method: 'POST', sha256: input.sha256, owner,
  }));
}
module.exports = { config, request, validateStart, validateReceipt, chooseSidecar, start, jobs, action, ID, OPERATIONS };
