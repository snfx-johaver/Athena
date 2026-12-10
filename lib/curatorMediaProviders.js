'use strict';

const { resolveServiceConfig } = require('./curatorServices');
const IDS = ['sabnzbd', 'bazarr', 'profilarr', 'prowlarr'];
const LIMIT = 8;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' ? value.slice(0, 300) : '';
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const positive = value => Number.isSafeInteger(value) && value > 0;
const numeric = value => (typeof value === 'number' || typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value))
  && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;

function failure(message, code = 'CURATOR_UPSTREAM') {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function request(config, pathname, { method = 'GET', body, params, timeoutMs = 5000,
  signal, fetchImpl = globalThis.fetch } = {}) {
  if (!config.configured) throw failure('Service is not configured', 'CURATOR_UNCONFIGURED');
  const url = new URL(config.url + pathname);
  const headers = { Accept: 'application/json' };
  if (config.id === 'sabnzbd') {
    // SABnzbd requires its key in the API parameters; never return a URL or raw error.
    const values = new URLSearchParams({ output: 'json', apikey: config.apiKey, ...params });
    if (method === 'GET') url.search = values.toString();
    else { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = values.toString(); }
  } else {
    headers['X-Api-Key'] = config.apiKey;
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url.href, { method, headers, body, redirect: 'error',
      signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal });
    if (!response.ok) throw failure(`Provider returned HTTP ${response.status}`);
    if (response.status === 204) return { status: 204, data: null };
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.byteLength;
        if (bytes > 1024 * 1024) throw failure('Provider response exceeds the evidence limit');
        chunks.push(Buffer.from(next.value));
      }
    } finally { await reader.cancel(); }
    let data;
    try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw failure('Provider did not return valid JSON'); }
    if (config.id === 'sabnzbd' && (data?.status === false || data?.error)) {
      throw failure('SABnzbd rejected the API request');
    }
    return { status: response.status, data };
  } catch (error) {
    if (error.code === 'CURATOR_UPSTREAM') throw error;
    throw failure(controller.signal.aborted ? 'Provider request timed out' : 'Provider request failed');
  } finally { clearTimeout(timer); }
}

async function probeProfilarrRoot(config, { timeoutMs = 5000, signal, fetchImpl = globalThis.fetch } = {}) {
  const url = new URL(config.url + '/');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url.href, { method: 'GET', headers: { Accept: '*/*' }, redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal });
    return response.status;
  } catch {
    throw failure(controller.signal.aborted ? 'Provider request timed out' : 'Provider request failed');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function readSabTelemetry(config, { historyLimit = 80, ...options } = {}) {
  if (!Number.isInteger(historyLimit) || historyLimit < 1 || historyLimit > 200) {
    throw failure('SABnzbd history limit must be between 1 and 200', 'CURATOR_INVALID_INPUT');
  }
  options.signal?.throwIfAborted();
  const queue = await request(config, '/api', { ...options, params: { mode: 'queue' } });
  options.signal?.throwIfAborted();
  const history = await request(config, '/api', {
    ...options, params: { mode: 'history', limit: String(historyLimit) },
  });
  if (!object(queue.data?.queue) || !Array.isArray(queue.data.queue.slots)
      || queue.data.queue.slots.length > 1000 || !object(history.data?.history)
      || !Array.isArray(history.data.history.slots) || history.data.history.slots.length > historyLimit) {
    throw failure('SABnzbd returned incomplete queue/history evidence');
  }
  return { queue: queue.data.queue, history: history.data.history };
}

function sabQueue(raw) {
  const q = raw?.queue;
  if (!object(q) || !Array.isArray(q.slots) || q.slots.length > LIMIT
      || count(q.noofslots_total) === null || q.noofslots_total < q.slots.length
      || typeof q.paused !== 'boolean' || typeof q.status !== 'string'
      || q.slots.some(row => !object(row) || !/^SABnzbd_nzo_[A-Za-z0-9_-]+$/.test(row.nzo_id))) return null;
  return { total: q.noofslots_total, sampled: q.slots.length, truncated: q.noofslots_total > q.slots.length,
    paused: q.paused, state: text(q.status), kibPerSecond: numeric(q.kbpersec),
    remainingMiB: numeric(q.mbleft), timeLeft: text(q.timeleft) || null,
    items: q.slots.map(row => {
      const progress = numeric(row.percentage);
      return { id: row.nzo_id, title: text(row.filename) || 'Untitled download',
        state: text(row.status) || 'Unknown', progress: progress !== null && progress <= 100 ? progress : null };
    }) };
}

function sabHistory(raw) {
  const h = raw?.history;
  if (!object(h) || count(h.noofslots) === null || !Array.isArray(h.slots)
      || h.slots.length > LIMIT || h.noofslots < h.slots.length
      || h.slots.some(row => !object(row) || typeof row.status !== 'string')) return null;
  return { total: h.noofslots, sampled: h.slots.length, truncated: h.noofslots > h.slots.length,
    failedSample: h.slots.filter(row => row.status === 'Failed').length,
    items: h.slots.map(row => ({ title: text(row.name) || 'Untitled download',
      state: text(row.status), detail: text(row.fail_message),
      completedAt: numeric(row.completed) !== null && Number.isFinite(new Date(Number(row.completed) * 1000).getTime())
        ? new Date(Number(row.completed) * 1000).toISOString() : null })) };
}

function wanted(raw, kind) {
  if (!object(raw) || count(raw.total) === null || !Array.isArray(raw.data)
      || raw.data.length > LIMIT || raw.total < raw.data.length
      || raw.data.some(row => !object(row) || !positive(kind === 'movies' ? row.radarrId : row.sonarrEpisodeId))) return null;
  return { total: raw.total, sampled: raw.data.length, truncated: raw.total > raw.data.length,
    items: raw.data.map(row => ({ id: kind === 'movies' ? row.radarrId : row.sonarrEpisodeId,
      title: text(kind === 'movies' ? row.title : row.seriesTitle) || 'Untitled media',
      episode: text(row.episode_number), languages: Array.isArray(row.missing_subtitles)
        ? row.missing_subtitles.map(language => text(language.name || language.code2)).filter(Boolean).slice(0, 8) : null })) };
}

function databases(raw) {
  if (!Array.isArray(raw) || raw.length > 100 || raw.some(row => !object(row)
      || !positive(row.id) || typeof row.name !== 'string' || ![0, 1, false, true].includes(row.enabled))) return null;
  return { total: raw.length, items: raw.slice(0, LIMIT).map(row => ({ id: row.id, name: text(row.name),
    enabled: Boolean(row.enabled), autoPull: [0, 1, false, true].includes(row.auto_pull) ? Boolean(row.auto_pull) : null,
    lastSyncedAt: date(row.last_synced_at) })), truncated: raw.length > LIMIT };
}

function applications(raw) {
  if (!Array.isArray(raw) || raw.length > 100 || raw.some(row => !object(row)
      || !positive(row.id) || typeof row.name !== 'string' || !['radarr', 'sonarr'].includes(row.type)
      || ![0, 1, false, true].includes(row.enabled))) return null;
  return { total: raw.length, items: raw.slice(0, LIMIT).map(row => ({ id: row.id, name: text(row.name),
    type: row.type, enabled: Boolean(row.enabled), version: text(row.detected_version),
    detectedAt: date(row.detected_at) })), truncated: raw.length > LIMIT };
}

function indexers(raw, statuses) {
  if (!Array.isArray(raw) || raw.length > 200 || raw.some(row => !object(row) || !positive(row.id)
      || typeof row.name !== 'string' || typeof row.enable !== 'boolean')) return null;
  const knownStatuses = Array.isArray(statuses) && statuses.length <= 200
    && statuses.every(row => object(row) && positive(row.indexerId));
  return { total: raw.length, enabled: raw.filter(row => row.enable).length, items: raw.slice(0, LIMIT).map(row => {
    const status = knownStatuses ? statuses.find(status => status.indexerId === row.id) : null;
    return { id: row.id, name: text(row.name), enabled: row.enable,
      disabledUntil: date(status?.disabledTill), lastFailureAt: date(status?.mostRecentFailure),
      failureEvidenceKnown: knownStatuses };
  }), truncated: raw.length > LIMIT };
}

async function inspectProvider(config, options = {}) {
  const base = { id: config.id, label: config.label, configured: config.configured,
    url: config.url || null, missing: config.missing, state: 'unconfigured', checkedAt: null, gaps: [] };
  if (!config.configured) return base;
  async function read(path, project, params) {
    try {
      const result = await request(config, path, { timeoutMs: options.timeoutMs, params });
      const value = project(result.data);
      if (value === null) throw failure('Invalid provider response');
      return value;
    } catch (error) { base.gaps.push(`${path}: ${error.message}`); return null; }
  }
  let evidence;
  if (config.id === 'sabnzbd') {
    const [queue, history] = await Promise.all([
      read('/api', sabQueue, { mode: 'queue', start: '0', limit: String(LIMIT) }),
      read('/api', sabHistory, { mode: 'history', start: '0', limit: String(LIMIT) }),
    ]);
    evidence = { queue, history };
  } else if (config.id === 'bazarr') {
    const [version, movies, episodes] = await Promise.all([
      read('/api/system/status', value => text(value?.data?.bazarr_version) || null),
      read(`/api/movies/wanted?start=0&length=${LIMIT}`, value => wanted(value, 'movies')),
      read(`/api/episodes/wanted?start=0&length=${LIMIT}`, value => wanted(value, 'episodes')),
    ]);
    evidence = { version, movies, episodes };
  } else if (config.id === 'profilarr') {
    const [rootStatus, health, databaseList, apps] = await Promise.all([
      probeProfilarrRoot(config, { timeoutMs: options.timeoutMs, signal: options.signal })
        .catch(error => { base.gaps.push(`/: ${error.message}`); return null; }),
      read('/api/v1/health', value => value?.status === 'healthy' && date(value.timestamp)
        ? { state: 'healthy', at: value.timestamp } : null),
      read('/api/v1/databases', databases), read('/api/v1/arr', applications),
    ]);
    evidence = { rootStatus, health, databases: databaseList, applications: apps };
  } else {
    const [version, health, rawIndexers, statuses] = await Promise.all([
      read('/api/v1/system/status', value => text(value?.version) || null),
      read('/api/v1/health', value => Array.isArray(value) && value.length <= 100
        && value.every(row => object(row) && typeof row.message === 'string')
        ? value.map(row => text(row.message)).slice(0, LIMIT) : null),
      read('/api/v1/indexer', value => indexers(value, null) ? value : null),
      read('/api/v1/indexerstatus', value => Array.isArray(value) && value.length <= 200
        && value.every(row => object(row) && positive(row.indexerId)) ? value : null),
    ]);
    evidence = { version, health, indexers: rawIndexers ? indexers(rawIndexers, statuses) : null };
  }
  const state = config.id === 'profilarr'
    ? evidence.rootStatus === null ? 'unavailable'
      : [200, 401, 403].includes(evidence.rootStatus) && base.gaps.length === 0 ? 'available' : 'degraded'
    : base.gaps.length === 0 ? 'available'
      : Object.values(evidence).every(value => value === null) ? 'unavailable' : 'degraded';
  return { ...base, ...evidence, checkedAt: new Date().toISOString(), state };
}

async function inspectMediaProviders(integrations, env, options) {
  return Object.fromEntries(await Promise.all(IDS.map(async id => [
    id, await inspectProvider(resolveServiceConfig(id, integrations, env), options),
  ])));
}

const OPERATIONS = {
  sabnzbd: ['pause-download', 'resume-download'],
  bazarr: ['search-movie-subtitles'],
  profilarr: ['sync-database'],
  prowlarr: ['test-indexer'],
};
function validateAction(input) {
  if (!object(input) || Object.keys(input).some(key => !['service', 'operation', 'id', 'confirm'].includes(key))
      || input.confirm !== true || typeof input.service !== 'string' || typeof input.operation !== 'string'
      || !Object.hasOwn(OPERATIONS, input.service) || !OPERATIONS[input.service].includes(input.operation)
      || (input.service === 'sabnzbd'
        ? typeof input.id !== 'string' || !/^SABnzbd_nzo_[A-Za-z0-9_-]{1,100}$/.test(input.id)
        : !positive(input.id))) throw failure('Choose one supported media action and confirm it', 'CURATOR_INVALID_INPUT');
  return input;
}

async function executeAction(input, integrations, env) {
  validateAction(input);
  const { service, operation, id } = input;
  const config = resolveServiceConfig(service, integrations, env);
  if (!config.configured) throw failure('Service is not configured', 'CURATOR_UNCONFIGURED');
  let result;
  let message;
  if (service === 'sabnzbd') {
    const params = { mode: 'queue', nzo_ids: id, start: '0', limit: String(LIMIT) };
    const before = sabQueue((await request(config, '/api', { params })).data);
    if (!before?.items.some(row => row.id === id)) throw failure('Download is no longer in the queue; refresh evidence');
    const pause = operation === 'pause-download';
    const receipt = await request(config, '/api', { method: 'POST',
      params: { mode: 'queue', name: pause ? 'pause' : 'resume', value: id } });
    if (receipt.data?.status !== true) throw failure('SABnzbd did not acknowledge the action; refresh before retrying');
    const after = sabQueue((await request(config, '/api', { params })).data);
    const item = after?.items.find(row => row.id === id);
    if (!item || (pause ? item.state !== 'Paused' : !['Queued', 'Downloading', 'Fetching', 'Propagating'].includes(item.state))) {
      throw failure('Action sent but the requested download state is not confirmed; refresh before retrying');
    }
    result = 'observed';
    message = `Selected download is now ${item.state}. No other queue item was changed.`;
  } else if (service === 'bazarr') {
    const before = (await request(config, `/api/movies?radarrid[]=${id}&start=0&length=1`)).data;
    if (!Array.isArray(before?.data) || before.data.length !== 1 || before.data[0]?.radarrId !== id
        || !Array.isArray(before.data[0].missing_subtitles) || !before.data[0].missing_subtitles.length) {
      throw failure('Selected movie has no confirmed missing-subtitle backlog; refresh evidence');
    }
    const receipt = await request(config, `/api/movies?radarrid=${id}&action=search-missing`, {
      method: 'PATCH', timeoutMs: 15000 });
    if (receipt.status !== 204) throw failure('Unexpected Bazarr receipt; refresh before retrying');
    result = 'acknowledged';
    message = 'Bazarr acknowledged the selected movie subtitle search. This does not confirm subtitle coverage; refresh evidence.';
  } else if (service === 'profilarr') {
    const before = databases((await request(config, '/api/v1/databases')).data);
    if (!before?.items.some(row => row.id === id && row.enabled)) throw failure('Selected database is not in the enabled evidence sample');
    const receipt = await request(config, `/api/v1/databases/${id}/sync`, { method: 'POST' });
    if (receipt.status !== 202 || !positive(receipt.data?.jobId)) throw failure('Unexpected Profilarr job receipt; do not retry automatically');
    result = 'queued';
    message = `Profilarr database sync job ${receipt.data.jobId} queued, not completed. Review the job in Profilarr.`;
  } else {
    const before = (await request(config, `/api/v1/indexer/${id}`)).data;
    if (!object(before) || before.id !== id || before.enable !== true) throw failure('Selected indexer is not enabled; refresh evidence');
    const receipt = await request(config, '/api/v1/indexer/test', { method: 'POST', body: before, timeoutMs: 15000 });
    if (receipt.status !== 200 || !(receipt.data === '{}'
        || object(receipt.data) && Object.keys(receipt.data).length === 0)) {
      throw failure('Unexpected Prowlarr test receipt; review the provider before retrying');
    }
    result = 'tested';
    message = 'Prowlarr accepted the selected indexer connection test. Diagnostic provider queries may run; no media grab or download was requested.';
  }
  return { service, operation, id, result, message, checkedAt: new Date().toISOString() };
}

module.exports = { IDS, LIMIT, sabQueue, sabHistory, wanted, databases, applications, indexers,
  inspectProvider, inspectMediaProviders, validateAction, executeAction, readSabTelemetry };
