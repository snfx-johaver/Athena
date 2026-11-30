'use strict';

const { resolveServiceConfig, normalizeBaseUrl } = require('./curatorServices');
const { readJson, language: normalizeLanguage, subtitleEvidence } = require('./mediaWorkbench');
const crypto = require('node:crypto');
const OPERATIONS = new Set(['transcode', 'compatibility', 'hdr-transcode', 'hdr-to-sdr', 'remux', 'remuxclean', 'dv7-to-p8', 'subtitle-pipeline', 'extract', 'transcribe', 'clean', 'translate', 'sync']);
const ID = /^[a-f0-9]{32}$/;
const failure = (message, code) => Object.assign(new Error(message), { code });
function transportFailure(error, stage) {
  const code = error?.cause?.code || error?.code;
  const reason = ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT',
    'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(code) ? code
    : ['AbortError', 'TimeoutError'].includes(error?.name) ? error.name : 'transport failure';
  return Object.assign(failure(
    `Media worker response not confirmed (${stage}: ${reason}). Inspect its jobs before retrying.`,
    'MEDIA_UPSTREAM'), { cause: error, stage });
}
const REVIEW_LIFETIME = 15 * 60000;
function createReviewGrant({ id, sha256, owner }, integrations, now = Date.now()) {
  if (!ID.test(id || '') || !/^[a-f0-9]{64}$/.test(sha256 || '') || !/^[a-f0-9]{64}$/.test(owner || '')) {
    throw failure('Choose an exact retained review receipt', 'MEDIA_INVALID_INPUT');
  }
  const body = Buffer.from(JSON.stringify({ id, sha256, owner, expires: now + REVIEW_LIFETIME })).toString('base64url');
  const signature = crypto.createHmac('sha256', config(integrations).token).update('media-review-v1:' + body).digest('hex');
  return body + '.' + signature;
}
function verifyReviewGrant(token, integrations, now = Date.now()) {
  const denied = () => failure('Review link is invalid or expired; open a fresh link from Media', 'MEDIA_INVALID_INPUT');
  if (typeof token !== 'string' || token.length > 512 || !/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(token)) throw denied();
  const [body, signature] = token.split('.');
  const expected = crypto.createHmac('sha256', config(integrations).token).update('media-review-v1:' + body).digest();
  if (!crypto.timingSafeEqual(Buffer.from(signature, 'hex'), expected)) throw denied();
  let value;
  try { value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { throw denied(); }
  if (!value || Object.keys(value).some(key => !['id', 'sha256', 'owner', 'expires'].includes(key))
      || !ID.test(value.id || '') || !/^[a-f0-9]{64}$/.test(value.owner || '')
      || !/^[a-f0-9]{64}$/.test(value.sha256 || '') || !Number.isSafeInteger(value.expires)
      || value.expires <= now || value.expires > now + REVIEW_LIFETIME) throw denied();
  return value;
}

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
      || Object.keys(input).some(key => !['kind', 'fileId', 'libraryId', 'operation', 'sourceLanguage', 'stages', 'confirm'].includes(key))
      || input.confirm !== true || !OPERATIONS.has(input.operation)
      || !['movie', 'episode', 'file'].includes(input.kind)
      || (input.kind === 'file' ? !/^[a-f0-9]{64}$/.test(input.fileId) : !Number.isSafeInteger(input.fileId) || input.fileId <= 0)
      || !Number.isSafeInteger(input.libraryId) || input.libraryId <= 0) {
    throw failure('Choose one current file and confirm a supported operation', 'MEDIA_INVALID_INPUT');
  }
  try { require('../apps/media-worker/policy').validateStages(input.stages, input.operation); }
  catch (error) { throw failure(error.message, 'MEDIA_INVALID_INPUT'); }
  if (input.sourceLanguage !== undefined && (!/^[a-z]{2}$/.test(input.sourceLanguage)
      || !['subtitle-pipeline', 'extract', 'transcribe', 'clean', 'translate', 'sync'].includes(input.operation))) {
    throw failure('Choose a supported subtitle source language', 'MEDIA_INVALID_INPUT');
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
  } catch (error) { throw transportFailure(error, 'request'); }
  if (/^\/jobs\/[a-f0-9]{32}\/preview$/.test(pathname) && response.ok) return response;
  if (method === 'HEAD') throw failure('Retained review output was not confirmed',
    response.status === 409 ? 'MEDIA_BUSY' : 'MEDIA_UPSTREAM');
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
    throw Object.assign(transportFailure(error, 'body'), { responseOk: response.ok === true });
  } finally {
    try { await reader.cancel(); }
    catch (error) { throw transportFailure(error, 'cleanup'); }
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
  if (value.acceptanceRefused !== undefined && (typeof value.acceptanceRefused !== 'boolean'
      || value.acceptanceRefused && value.status !== 'review')) {
    throw failure('Media acceptance refusal was not confirmed', 'MEDIA_UPSTREAM');
  }
  if (value.history !== undefined && (!value.history || typeof value.history.removable !== 'boolean'
      || !/^[a-f0-9]{64}$/.test(value.history.revision || '')
      || (value.history.removable ? value.history.reason !== null
        : typeof value.history.reason !== 'string' || !value.history.reason || value.history.reason.length > 500))) {
    throw failure('Media history protection evidence was not confirmed', 'MEDIA_UPSTREAM');
  }
  if (value.backup !== undefined) validateBackup(value.backup);
  return value;
}
function validateBackup(value) {
  if (!value || !ID.test(value.id || '') || !['not-created', 'not-needed', 'pending', 'retained',
    'checking', 'unconfirmed', 'purged', 'missing', 'changed'].includes(value.state)
      || typeof value.eligible !== 'boolean' || value.bytes !== null && (!Number.isSafeInteger(value.bytes) || value.bytes < 0)
      || value.location !== null && (typeof value.location !== 'string' || value.location.length > 8192 || /[\0\r\n]/.test(value.location))
      || value.reason !== null && (typeof value.reason !== 'string' || !value.reason || value.reason.length > 2000)
      || value.eligible && (value.state !== 'retained' || value.reason !== null || value.bytes === null
        || !/^[a-f0-9]{64}$/.test(value.revision || ''))
      || value.revision !== undefined && !/^[a-f0-9]{64}$/.test(value.revision)) {
    throw failure('Measured backup ownership and protection were not confirmed', 'MEDIA_UPSTREAM');
  }
  return value;
}
function validateActivity(value) {
  if (value !== undefined && value !== null && (typeof value.busy !== 'boolean'
      || ![null, 'processing', 'acceptance', 'backup-purge', 'filesystem-scan'].includes(value.kind))) {
    throw failure('Current Media activity was not confirmed', 'MEDIA_UPSTREAM');
  }
  return value;
}
function validateHistorySummary(value) {
  if (value.historyRevision === undefined && value.removableCount === undefined) return;
  if (!/^[a-f0-9]{64}$/.test(value.historyRevision || '') || !Number.isSafeInteger(value.removableCount)
      || value.removableCount < 0 || value.removableCount > 20000 || value.jobs.some(job => !job.history)) {
    throw failure('Complete history cleanup evidence was not confirmed', 'MEDIA_UPSTREAM');
  }
}
function chooseSidecar(rows, language, operation, sourceLanguage) {
  const choices = rows.map(row => {
    subtitleEvidence(row, language);
    return (row.subtitles || []).filter(track => !track.forced
      && !(Number.isSafeInteger(track.embedded_track_id) && track.embedded_track_id >= 0)
      && typeof track.path === 'string' && track.path.startsWith('/') && /\.srt$/i.test(track.path)
      && (sourceLanguage ? normalizeLanguage(track.code2) === sourceLanguage : normalizeLanguage(track.code2) === language
        || ['subtitle-pipeline', 'translate'].includes(operation) && /^[a-z]{2}$/.test(normalizeLanguage(track.code2))));
  });
  const common = (choices[0] || []).filter(track => choices.every(tracks => tracks.some(other =>
    other.path === track.path && normalizeLanguage(other.code2) === normalizeLanguage(track.code2))));
  const priority = track => normalizeLanguage(track.code2) === language ? 2 : normalizeLanguage(track.code2) === 'en' ? 1 : 0;
  common.sort((a, b) => priority(b) - priority(a) || Number(a.hi) - Number(b.hi));
  return common[0] ? { subtitle: common[0].path, subtitleLanguage: normalizeLanguage(common[0].code2) } : {};
}
async function sidecar(input, file, service, integrations, env, language, read = readJson) {
  if (!['subtitle-pipeline', 'extract', 'clean', 'translate', 'sync'].includes(input.operation)) return {};
  if (input.kind === 'file') return chooseSidecar([{ subtitles: file.sidecars.map(track => ({
    code2: track.language, forced: track.forced, hi: track.hi, path: track.path,
  })) }], language, input.operation, input.sourceLanguage);
  const bazarr = resolveServiceConfig('bazarr', integrations, env);
  if (!bazarr.configured) return {};
  const path = input.kind === 'movie' ? `/api/movies?radarrid[]=${input.libraryId}&start=0&length=2`
    : `/api/episodes?seriesid[]=${input.libraryId}`;
  const value = await read(bazarr, path);
  if (!Array.isArray(value.data) || value.data.length > 20000) {
    throw failure('Bazarr returned invalid subtitle file evidence; no processing started', 'MEDIA_UPSTREAM');
  }
  let identities;
  if (input.kind === 'movie') identities = [input.libraryId];
  else {
    const episodes = await read(service, `/api/v3/episode?seriesId=${input.libraryId}`);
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
  return chooseSidecar(rows.map(matches => matches[0]), language, input.operation, input.sourceLanguage);
}
async function prepare(input, integrations, env = process.env, read = readJson, owner) {
  validateStart(input);
  config(integrations);
  const targetLanguage = integrations.mediaSubtitleLanguage;
  if (!/^[a-z]{2}$/.test(targetLanguage || '')) throw failure('Configure the target subtitle language first', 'MEDIA_UNCONFIGURED');
  const language = input.operation === 'transcribe' ? 'en'
    : ['extract', 'clean', 'sync'].includes(input.operation) && input.sourceLanguage ? input.sourceLanguage : targetLanguage;
  const service = resolveServiceConfig(input.kind === 'movie' ? 'radarr' : 'sonarr', integrations, env);
  let file, title, original;
  if (input.kind === 'file') {
    const indexed = await request(integrations, '/catalogue/file/' + input.fileId, { owner });
    if (indexed.id !== input.fileId || indexed.root !== input.libraryId || indexed.missing
        || !Array.isArray(indexed.sidecars)) throw failure('Catalogue identity changed; scan again before processing', 'MEDIA_INVALID_INPUT');
    file = { path: indexed.providerPath, sidecars: indexed.sidecars }; title = indexed.title;
  } else if (input.kind === 'movie') {
    const movie = await read(service, `/api/v3/movie/${input.libraryId}`);
    if (movie.id !== input.libraryId || movie.hasFile !== true || movie.movieFile?.id !== input.fileId) {
      throw failure('Movie file changed; refresh its evidence before starting', 'MEDIA_INVALID_INPUT');
    }
    file = movie.movieFile; title = movie.title;
    original = movie.originalLanguage;
  } else {
    file = await read(service, `/api/v3/episodefile/${input.fileId}`);
    if (file.id !== input.fileId || file.seriesId !== input.libraryId) {
      throw failure('Episode file changed; refresh its evidence before starting', 'MEDIA_INVALID_INPUT');
    }
    const series = await read(service, `/api/v3/series/${input.libraryId}`);
    if (series.id !== input.libraryId) throw failure('Series identity changed', 'MEDIA_INVALID_INPUT');
    title = series.title;
    original = series.originalLanguage;
  }
  if (typeof file.path !== 'string' || !file.path.startsWith('/')) {
    throw failure('Provider did not return a supported absolute media path', 'MEDIA_UPSTREAM');
  }
  const subtitle = await sidecar(input, file, service, integrations, env, language, read);
  return {
    source: file.path, title: String(title || 'Media file').slice(0, 300),
    identity: { kind: input.kind, fileId: input.fileId, libraryId: input.libraryId },
    operation: input.operation, language, confirm: true, ...subtitle,
    ...(input.sourceLanguage ? { sourceLanguage: input.sourceLanguage } : {}),
    ...(input.stages ? { stages: require('../apps/media-worker/policy').validateStages(input.stages, input.operation) } : {}),
    ...(input.operation === 'remuxclean' ? { keepLanguages: require('../apps/media-worker/tracks').keepLanguages(integrations.mediaKeepLanguages || []) } : {}),
    ...(input.operation === 'remuxclean' && /^[a-z]{2}$/.test(normalizeLanguage(original?.iso6391 || original?.code))
      ? { originalLanguage: normalizeLanguage(original.iso6391 || original.code) } : {}),
  };
}
async function start(input, integrations, env = process.env, owner) {
  const body = await prepare(input, integrations, env, readJson, owner);
  const result = await request(integrations, '/jobs', { method: 'POST', owner, body });
  return validateReceipt(result);
}
async function batch(input, integrations, env, owner) {
  if (!input || Object.keys(input).some(key => !['requestId', 'items', 'mode', 'preview', 'confirm'].includes(key))
      || input.confirm !== true || !ID.test(input.requestId || '') || typeof input.preview !== 'boolean'
      || !['manual', 'scheduled'].includes(input.mode) || !Array.isArray(input.items)
      || input.items.length < 1 || input.items.length > 500) {
    throw failure('Confirm a selection of 1-500 current file identities', 'MEDIA_INVALID_INPUT');
  }
  const unique = new Set();
  for (const item of input.items) {
    validateStart(item);
    if (['transcribe', 'subtitle-pipeline'].includes(item.operation)) {
      throw failure('Audio transcription is a separately warned single-file action; choose one subtitle tool for a batch', 'MEDIA_INVALID_INPUT');
    }
    const key = item.kind + ':' + item.fileId;
    if (unique.has(key)) throw failure('Duplicate batch identity', 'MEDIA_INVALID_INPUT');
    unique.add(key);
  }
  if (new Set(input.items.map(item => item.operation)).size !== 1) {
    throw failure('Choose one operation per batch', 'MEDIA_INVALID_INPUT');
  }
  const cache = new Map(), controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90000);
  const read = (service, pathname) => {
    const key = service.id + ':' + pathname;
    if (!cache.has(key)) cache.set(key, readJson(service, pathname, { signal: controller.signal }));
    return cache.get(key);
  };
  const inputs = new Array(input.items.length);
  let next = 0;
  try {
    await Promise.all(Array.from({ length: Math.min(3, input.items.length) }, async () => {
      while (next < input.items.length) {
        const index = next++;
        if (controller.signal.aborted) throw failure('Batch preparation exceeded its deadline', 'MEDIA_UPSTREAM');
        inputs[index] = await prepare(input.items[index], integrations, env, read, owner);
      }
    }));
    const pathname = input.preview ? '/batches/preview' : '/batches';
    const value = await request(integrations, pathname, { method: 'POST', owner, signal: AbortSignal.timeout(90000),
      body: input.preview ? { inputs, requestId: input.requestId }
        : { inputs, requestId: input.requestId, mode: input.mode, confirm: true } });
    if (input.preview ? value.files !== inputs.length : !ID.test(value.id || '') || !Array.isArray(value.items)) {
      throw failure('Batch receipt was not confirmed; inspect the queue before retrying', 'MEDIA_UPSTREAM');
    }
    return value;
  } finally { clearTimeout(timeout); controller.abort(); }
}
async function batches(integrations, owner, query = {}) {
  if (Object.keys(query).some(key => key !== 'page') || !/^[1-9]\d{0,2}$/.test(query.page || '1') || Number(query.page || 1) > 200) {
    throw failure('Choose a valid batch history page', 'MEDIA_INVALID_INPUT');
  }
  const value = await request(integrations, '/batches?page=' + (query.page || 1), { owner });
  if (value.schemaVersion !== 1 || !Array.isArray(value.batches) || value.batches.length > 200) {
    throw failure('Durable batch support was not confirmed by the worker', 'MEDIA_UPSTREAM');
  }
  validateActivity(value.activity);
  for (const batch of value.batches) for (const item of batch.items || []) if (item.backup) validateBackup(item.backup);
  return value;
}
async function backups(query, integrations, owner) {
  if (!query || Object.keys(query).some(key => key !== 'page') || !/^[1-9]\d{0,2}$/.test(query.page || '1')
      || Number(query.page || 1) > 667) throw failure('Choose a valid backup page', 'MEDIA_INVALID_INPUT');
  const value = await request(integrations, '/backups?' + new URLSearchParams(query), { owner });
  if (!Array.isArray(value.backups) || value.backups.length > 30 || !Number.isSafeInteger(value.total)
      || value.total < 0 || value.total > 20000 || !/^[a-f0-9]{64}$/.test(value.revision || '')) {
    throw failure('Backup inventory was not confirmed', 'MEDIA_UPSTREAM');
  }
  if (value.allRevision !== undefined && (!/^[a-f0-9]{64}$/.test(value.allRevision)
      || !Number.isSafeInteger(value.eligibleCount) || value.eligibleCount < 0 || value.eligibleCount > value.total)) {
    throw failure('Complete backup purge selection was not confirmed', 'MEDIA_UPSTREAM');
  }
  return { ...value, backups: value.backups.map(validateBackup) };
}
async function purgeBackups(input, integrations, owner) {
  if (!input || input.confirm !== true || Object.keys(input).some(key => !['action', 'id', 'revision', 'confirm'].includes(key))
      || !['purge', 'purge-batch', 'purge-all'].includes(input.action)
      || (input.action === 'purge-all' ? input.id !== undefined : !ID.test(input.id || ''))
      || !/^[a-f0-9]{64}$/.test(input.revision || '')) {
    throw failure('Confirm an exact backup purge and current revision', 'MEDIA_INVALID_INPUT');
  }
  const value = await request(integrations, '/backups', { method: 'POST', owner, body: input });
  if (!ID.test(value.operationId || '') || value.state !== 'checking' || !Number.isSafeInteger(value.selected)
      || value.selected < 1 || value.selected > 20000 || !Number.isSafeInteger(value.protected)
      || value.protected < 0 || value.selected + value.protected > 20000
      || value.currentFilesPreserved !== true || value.heldOutputsPreserved !== true) {
    throw failure('Backup purge acknowledgement unconfirmed; inspect before any new action', 'MEDIA_UPSTREAM');
  }
  return value;
}
async function history(query, integrations, owner) {
  if (!query || Object.keys(query).some(key => !['page', 'q', 'status', 'operation'].includes(key))
      || Object.values(query).some(value => typeof value !== 'string')) {
    throw failure('Choose valid job history filters', 'MEDIA_INVALID_INPUT');
  }
  const result = await request(integrations, '/history?' + new URLSearchParams(query), { owner });
  if (!Array.isArray(result.jobs) || result.jobs.length > 30 || !Number.isSafeInteger(result.total)) {
    throw failure('Complete job history was not confirmed', 'MEDIA_UPSTREAM');
  }
  validateHistorySummary(result);
  return { ...result, jobs: result.jobs.map(validateReceipt) };
}
async function historyAction(input, integrations, owner) {
  if (!input || input.confirm !== true || Object.keys(input).some(key => !['action', 'id', 'revision', 'confirm'].includes(key))
      || !['remove', 'overwrite-clean', 'clear-finished', 'clear-stale'].includes(input.action) || !/^[a-f0-9]{64}$/.test(input.revision || '')
      || (['remove', 'overwrite-clean'].includes(input.action) ? !ID.test(input.id || '') : input.id !== undefined)) {
    throw failure('Confirm an exact history removal and its current revision', 'MEDIA_INVALID_INPUT');
  }
  const value = await request(integrations, '/history/action', { method: 'POST', owner, body: input });
  if (!Number.isSafeInteger(value.removed) || value.removed < 0 || value.removed > 20000
      || !Number.isSafeInteger(value.protected) || value.protected < 0 || value.protected > 20000
      || value.filesPreserved !== true || ['remove', 'overwrite-clean'].includes(input.action) && (value.removed !== 1 || value.protected !== 0)) {
    throw failure('History removal was not confirmed. Refresh history before another cleanup.', 'MEDIA_UPSTREAM');
  }
  return value;
}
async function catalogue(input, integrations, owner) {
  const workbench = require('./mediaWorkbench');
  const query = workbench.validateQuery(input);
  const target = integrations.mediaSubtitleLanguage;
  if (!/^[a-z]{2}$/.test(target || '')) throw failure('Configure the target subtitle language first', 'MEDIA_UNCONFIGURED');
  const profiles = require('../apps/media-worker/devices').profiles(integrations.mediaDeviceProfiles);
  const keepLanguages = require('../apps/media-worker/tracks').keepLanguages(integrations.mediaKeepLanguages || []);
  const parameters = new URLSearchParams({ ...input, target, profiles: JSON.stringify(profiles), keepLanguages: JSON.stringify(keepLanguages) });
  const evidence = await request(integrations, '/catalogue?' + parameters, { owner });
  if (!Array.isArray(evidence.items) || evidence.items.length > 50 || !Number.isSafeInteger(evidence.count)
      || !Array.isArray(evidence.roots) || typeof evidence.requiresScan !== 'boolean') {
    throw failure('Filesystem catalogue evidence was not confirmed', 'MEDIA_UPSTREAM');
  }
  const items = evidence.items.map(item => {
    if (!item.facts || !/^[a-f0-9]{64}$/.test(item.id) || !Number.isSafeInteger(item.root)
        || !Array.isArray(item.sidecars)) throw failure('Invalid filesystem identity evidence', 'MEDIA_UPSTREAM');
    return require('../apps/media-worker/metadata').catalogueRow(item, target, profiles, keepLanguages);
  });
  const facets = evidence.facets;
  if (!facets || facets.files !== evidence.count || !Array.isArray(facets.codecs) || !Array.isArray(facets.subtitles)
      || !Array.isArray(facets.candidates) || !facets.dimensions || !facets.estimates) {
    throw failure('Complete filesystem aggregates were not confirmed', 'MEDIA_UPSTREAM');
  }
  return { kind: 'files', source: 'disk', checkedAt: evidence.scan?.finishedAt || evidence.scan?.startedAt || new Date().toISOString(),
    targetLanguage: target, gaps: [...(evidence.scan?.warnings || []), ...(evidence.scan?.error ? [evidence.scan.error] : [])],
    state: evidence.errors || evidence.scan?.status !== 'complete' ? 'degraded' : 'available',
    requiresScan: evidence.requiresScan, scan: evidence.scan, roots: evidence.roots,
    missing: evidence.missing, total: evidence.count, inventoryTotal: evidence.total, page: evidence.page,
    pageSize: evidence.pageSize, facets, query, items };
}
async function catalogueAction(input, integrations, owner) {
  if (!input || input.confirm !== true || Object.keys(input).some(key => !['action', 'full', 'confirm'].includes(key))
      || !['scan', 'stop', 'purge-missing'].includes(input.action) || input.action === 'scan' && typeof input.full !== 'boolean') {
    throw failure('Confirm a fixed read-only inventory action', 'MEDIA_INVALID_INPUT');
  }
  const options = require('../apps/media-worker/catalogue').options(integrations.mediaIndexOptions);
  return request(integrations, '/catalogue/action', { method: 'POST', owner, body: { ...input, ...(input.action === 'scan' ? { options } : {}) } });
}
async function batchAction(input, integrations, owner) {
  if (!input || input.confirm !== true || Object.keys(input).some(key => !['id', 'action', 'hours', 'confirm'].includes(key))
      || !['pause', 'resume', 'cancel', 'override', 'override-off', 'clear-history', 'apply-policy', 'recover'].includes(input.action)
      || input.id !== undefined && !ID.test(input.id)) {
    throw failure('Confirm an exact batch action', 'MEDIA_INVALID_INPUT');
  }
  const policy = require('../apps/media-worker/policy');
  return request(integrations, input.action === 'apply-policy' ? '/batches/policy' : '/batches/action',
    { method: 'POST', owner, body: input.action === 'apply-policy'
      ? policy.validatePolicy(integrations.mediaBatchPolicy || policy.DEFAULT_POLICY) : input });
}
async function jobs(integrations, owner, { signal } = {}) {
  const value = await request(integrations, '/jobs', { owner, signal });
  if (!Array.isArray(value.jobs) || value.jobs.length > 30) throw failure('Invalid media job inventory', 'MEDIA_UPSTREAM');
  if (!value.capabilities || !['cpu', 'nvenc-1080-sdr'].includes(value.capabilities.profile)
      || !Array.isArray(value.capabilities.operations)
      || value.capabilities.operations.some(operation => !OPERATIONS.has(operation))) {
    throw failure('Media worker capabilities were not confirmed', 'MEDIA_UPSTREAM');
  }
  validateHistorySummary(value);
  validateActivity(value.activity);
  return { jobs: value.jobs.map(validateReceipt), capabilities: value.capabilities,
    historyRevision: value.historyRevision, removableCount: value.removableCount, activity: value.activity };
}
async function waitForWorkerStartup(integrations, owner, { timeoutMs = 30000, intervalMs = 250 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000
      || !Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > 1000) {
    throw new TypeError('Invalid bounded Media startup wait');
  }
  const deadline = Date.now() + timeoutMs;
  let lastError;
  for (;;) {
    const attemptBudget = deadline - Date.now();
    if (attemptBudget <= 0) break;
    try {
      await jobs(integrations, owner, { signal: AbortSignal.timeout(attemptBudget) });
      if (Date.now() < deadline) return;
    } catch (error) {
      if (error.stage !== 'request' && !(error.stage === 'body' && error.responseOk === true)) throw error;
      lastError = error;
    }
    const remaining = deadline - Date.now();
    if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(intervalMs, remaining)));
  }
  throw Object.assign(failure('Media worker startup readiness deadline exceeded; lifecycle enable was not sent.'
    + (lastError ? ' ' + lastError.message : ''), 'MEDIA_UPSTREAM'), { cause: lastError, stage: 'startup' });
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
module.exports = { config, request, validateStart, validateReceipt, chooseSidecar, prepare, start,
  batch, batches, batchAction, history, historyAction, backups, purgeBackups, catalogue, catalogueAction, jobs, waitForWorkerStartup, action,
  createReviewGrant, verifyReviewGrant, ID, OPERATIONS };
