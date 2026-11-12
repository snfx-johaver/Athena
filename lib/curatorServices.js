'use strict';

const DEFAULT_TIMEOUT_MS = 5000;
const REQUEST_LIMIT = 8;

const SERVICE_DEFINITIONS = {
  seerr: {
    label: 'Seerr',
    urlKey: 'seerrUrl',
    keyKey: 'seerrApiKey',
    envUrl: 'SEERR_URL',
    envKey: 'SEERR_API_KEY',
  },
  radarr: {
    label: 'Radarr',
    urlKey: 'radarrUrl',
    keyKey: 'radarrApiKey',
    envUrl: 'RADARR_URL',
    envKey: 'RADARR_API_KEY',
  },
  sonarr: {
    label: 'Sonarr',
    urlKey: 'sonarrUrl',
    keyKey: 'sonarrApiKey',
    envUrl: 'SONARR_URL',
    envKey: 'SONARR_API_KEY',
  },
  sabnzbd: {
    label: 'SABnzbd', urlKey: 'sabnzbdUrl', keyKey: 'sabnzbdApiKey',
    envUrl: 'SABNZBD_URL', envKey: 'SABNZBD_API_KEY',
  },
  bazarr: {
    label: 'Bazarr', urlKey: 'bazarrUrl', keyKey: 'bazarrApiKey',
    envUrl: 'BAZARR_URL', envKey: 'BAZARR_API_KEY',
  },
  profilarr: {
    label: 'Profilarr', urlKey: 'profilarrUrl', keyKey: 'profilarrApiKey',
    envUrl: 'PROFILARR_URL', envKey: 'PROFILARR_API_KEY',
  },
  prowlarr: {
    label: 'Prowlarr', urlKey: 'prowlarrUrl', keyKey: 'prowlarrApiKey',
    envUrl: 'PROWLARR_URL', envKey: 'PROWLARR_API_KEY',
  },
};

function normalizeBaseUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return '';
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
  parsed.hash = '';
  parsed.search = '';
  return parsed.toString().replace(/\/+$/, '');
}

function resolveServiceConfig(name, integrations = {}, env = process.env) {
  const definition = SERVICE_DEFINITIONS[name];
  if (!definition) throw new Error(`Unknown curator service: ${name}`);
  const storedUrl = normalizeBaseUrl(integrations[definition.urlKey]);
  const envUrl = normalizeBaseUrl(env[definition.envUrl]);
  const url = storedUrl || envUrl;
  const apiKey = String(integrations[definition.keyKey] || env[definition.envKey] || '').trim();
  const missing = [];
  if (!url) missing.push(definition.envUrl);
  if (!apiKey) missing.push(definition.envKey);
  return {
    id: name,
    label: definition.label,
    url,
    apiKey,
    configured: missing.length === 0,
    missing,
  };
}

function publicServiceConfig(name, integrations, env) {
  const config = resolveServiceConfig(name, integrations, env);
  return {
    id: config.id,
    label: config.label,
    configured: config.configured,
    missing: config.missing,
    url: config.url || null,
  };
}

function applyIntegrationUpdates(current, body) {
  const updated = { ...(current || {}) };
  if ('mediaDeviceProfiles' in body) {
    try { updated.mediaDeviceProfiles = require('../apps/media-worker/devices').profiles(body.mediaDeviceProfiles); }
    catch (error) { throw Object.assign(error, { code: 'CURATOR_INVALID_INPUT' }); }
  }
  if ('mediaIndexOptions' in body) {
    try { updated.mediaIndexOptions = require('../apps/media-worker/catalogue').options(body.mediaIndexOptions); }
    catch (error) { throw Object.assign(error, { code: 'CURATOR_INVALID_INPUT' }); }
  }
  if ('mediaKeepLanguages' in body) {
    try { updated.mediaKeepLanguages = require('../apps/media-worker/tracks').keepLanguages(body.mediaKeepLanguages); }
    catch (error) { throw Object.assign(error, { code: 'CURATOR_INVALID_INPUT' }); }
  }
  if ('mediaBatchPolicy' in body) {
    try { updated.mediaBatchPolicy = require('../apps/media-worker/policy').validatePolicy(body.mediaBatchPolicy); }
    catch (error) { throw Object.assign(error, { code: 'CURATOR_INVALID_INPUT' }); }
  }
  if ('mediaWorkerUrl' in body) {
    const raw = typeof body.mediaWorkerUrl === 'string' ? body.mediaWorkerUrl.trim() : null;
    const normalized = normalizeBaseUrl(raw);
    if (raw === null || raw && !normalized) {
      throw Object.assign(new Error('Media worker URL must be an HTTP(S) base URL without credentials'),
        { code: 'CURATOR_INVALID_INPUT' });
    }
    updated.mediaWorkerUrl = normalized;
  }
  if ('mediaWorkerToken' in body) {
    const token = typeof body.mediaWorkerToken === 'string' ? body.mediaWorkerToken.trim() : null;
    if (token === null || token && !token.startsWith('••') && !/^[a-f0-9]{64}$/.test(token)) {
      throw Object.assign(new Error('Media worker token must be a private 32-byte hexadecimal token'),
        { code: 'CURATOR_INVALID_INPUT' });
    }
    if (token && !token.startsWith('••')) updated.mediaWorkerToken = token;
  }
  if ('mediaSubtitleLanguage' in body) {
    const value = typeof body.mediaSubtitleLanguage === 'string' ? body.mediaSubtitleLanguage.trim().toLowerCase() : null;
    if (value === null || value && !/^[a-z]{2}$/.test(value)) {
      throw Object.assign(new Error('Subtitle target language must be a two-letter ISO language code'),
        { code: 'CURATOR_INVALID_INPUT' });
    }
    updated.mediaSubtitleLanguage = value;
  }
  for (const definition of Object.values(SERVICE_DEFINITIONS)) {
    if (definition.urlKey in body) {
      const raw = String(body[definition.urlKey] || '').slice(0, 300).trim();
      const normalized = normalizeBaseUrl(raw);
      if (raw && !normalized) {
        const error = new Error(`${definition.label} URL must be an http:// or https:// base URL without credentials`);
        error.code = 'CURATOR_INVALID_URL';
        throw error;
      }
      updated[definition.urlKey] = normalized;
    }
    if (definition.keyKey in body) {
      const apiKey = String(body[definition.keyKey] || '').slice(0, 500).trim();
      if (apiKey && !apiKey.startsWith('••')) updated[definition.keyKey] = apiKey;
    }
  }
  return updated;
}

function maskSecrets(integrations) {
  const masked = { ...(integrations || {}) };
  if (masked.mediaWorkerToken) masked.mediaWorkerToken = '••••••••' + String(masked.mediaWorkerToken).slice(-4);
  for (const definition of Object.values(SERVICE_DEFINITIONS)) {
    const value = String(masked[definition.keyKey] || '');
    if (value) masked[definition.keyKey] = value.length > 4 ? `••••••••${value.slice(-4)}` : '••••';
  }
  return masked;
}

async function fetchJson(config, pathname, options = {}) {
  if (!config.configured) {
    return { ok: false, reason: 'unconfigured', missing: config.missing };
  }
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(config.url + pathname, {
      method: 'GET',
      headers: { Accept: 'application/json', 'X-Api-Key': config.apiKey },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok) return { ok: false, reason: 'http', status: response.status };
    const data = await response.json();
    return { ok: true, data };
  } catch (error) {
    return {
      ok: false,
      reason: error && error.name === 'AbortError' ? 'timeout' : 'unreachable',
      detail: error && error.message ? error.message : 'Request failed',
      timeoutMs,
    };
  } finally {
    clearTimeout(timer);
  }
}

function unavailableService(config, detail) {
  return {
    id: config.id,
    label: config.label,
    configured: config.configured,
    state: config.configured ? 'unavailable' : 'unconfigured',
    missing: config.missing,
    url: config.url || null,
    detail: detail || null,
    checkedAt: null,
  };
}

function requestTitle(request) {
  const media = request && request.media;
  return String(
    request && request.title
    || media && (media.title || media.name || media.originalTitle)
    || ''
  ).trim() || 'Untitled request';
}

function summarizeRequest(request) {
  const media = request && request.media || {};
  const requestedBy = request && request.requestedBy || {};
  return {
    id: Number.isFinite(Number(request && request.id)) ? Number(request.id) : null,
    title: requestTitle(request),
    mediaType: String(request && request.type || media.mediaType || 'unknown'),
    status: Number.isFinite(Number(request && request.status)) ? Number(request.status) : null,
    mediaStatus: Number.isFinite(Number(media.status)) ? Number(media.status) : null,
    requestedBy: String(requestedBy.displayName || requestedBy.email || '').trim() || null,
    updatedAt: String(request && (request.updatedAt || request.createdAt) || '').trim() || null,
  };
}

async function inspectSeerr(config, options = {}) {
  if (!config.configured) return unavailableService(config);
  const [status, requestResult] = await Promise.all([
    fetchJson(config, '/api/v1/status', options),
    fetchJson(config, `/api/v1/request?take=${REQUEST_LIMIT}&skip=0&sort=modified`, options),
  ]);
  const requests = requestResult.ok && (
    !Array.isArray(requestResult.data && requestResult.data.results) ||
    !requestResult.data.results.every((row) => row && typeof row === 'object' && !Array.isArray(row))
  ) ? { ok: false, reason: 'invalid_response', detail: 'Seerr returned an invalid request list' } : requestResult;
  if (!status.ok && !requests.ok) {
    return unavailableService(config, { status, requests });
  }
  const rows = requests.ok && Array.isArray(requests.data && requests.data.results)
    ? requests.data.results.slice(0, REQUEST_LIMIT).map(summarizeRequest)
    : null;
  if (rows && options.pulse === true) {
    await Promise.all(rows.map(async (row, index) => {
      const source = requests.data.results[index];
      const id = source.media?.tmdbId;
      if (row.title !== 'Untitled request' || !Number.isSafeInteger(id) || id < 1
          || !['tv', 'movie'].includes(row.mediaType)) return;
      const detail = await fetchJson(config, `/api/v1/${row.mediaType}/${id}`, options);
      const title = detail.ok && (detail.data?.title || detail.data?.name);
      if (typeof title === 'string' && title.trim()) row.title = title.trim().slice(0, 300);
    }));
  }
  return {
    id: config.id,
    label: config.label,
    configured: true,
    state: status.ok && requests.ok ? 'available' : 'degraded',
    missing: [],
    url: config.url,
    version: status.ok ? String(status.data && status.data.version || '').trim() || null : null,
    requests: rows,
    requestCount: rows ? rows.length : null,
    detail: {
      status: status.ok ? null : status,
      requests: requests.ok ? null : requests,
    },
    checkedAt: new Date().toISOString(),
  };
}

function healthMessages(value) {
  if (!Array.isArray(value)) return null;
  return value.map((entry) => String(entry && (entry.message || entry.source) || '').trim())
    .filter(Boolean).slice(0, 8);
}

function summarizeQueue(value) {
  if (!value || typeof value !== 'object') return null;
  const total = Number(value.totalRecords ?? value.totalCount);
  return Number.isFinite(total) ? total : null;
}

function summarizeRadarrInventory(value) {
  if (!Array.isArray(value)) return null;
  return {
    total: value.length,
    monitored: value.filter((item) => item && item.monitored === true).length,
    missing: value.filter((item) => item && item.monitored === true && item.hasFile === false).length,
  };
}

function fileCoverage(value, kind) {
  if (!Array.isArray(value) || value.some(row => !row || typeof row !== 'object')) return null;
  if (kind === 'sonarr') {
    const stats = value.map(row => row.statistics);
    if (stats.some(row => !row || !Number.isSafeInteger(row.episodeCount) || row.episodeCount < 0
        || !Number.isSafeInteger(row.episodeFileCount) || row.episodeFileCount < 0)) return null;
    return { files: stats.reduce((sum, row) => sum + row.episodeFileCount, 0),
      episodes: stats.reduce((sum, row) => sum + row.episodeCount, 0), quality: null };
  }
  if (value.some(row => typeof row.hasFile !== 'boolean')) return null;
  const files = value.filter(row => row.hasFile);
  const quality = {};
  for (const row of files) {
    const name = row.movieFile?.quality?.quality?.name;
    const label = typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : 'Unknown quality';
    quality[label] = (quality[label] || 0) + 1;
  }
  return { files: files.length, episodes: null,
    quality: Object.entries(quality).map(([label, total]) => ({ label, total })) };
}

function summarizeSonarrInventory(value) {
  if (!Array.isArray(value)) return null;
  let episodes = 0;
  let files = 0;
  let episodeCountsKnown = true;
  for (const series of value) {
    const stats = series && series.statistics;
    const total = Number(stats && stats.totalEpisodeCount);
    const fileCount = Number(stats && stats.episodeFileCount);
    if (!Number.isFinite(total) || !Number.isFinite(fileCount)) {
      episodeCountsKnown = false;
      continue;
    }
    episodes += total;
    files += fileCount;
  }
  return {
    total: value.length,
    monitored: value.filter((item) => item && item.monitored === true).length,
    missingEpisodes: episodeCountsKnown ? Math.max(0, episodes - files) : null,
  };
}

function summarizeImportLists(value) {
  if (!Array.isArray(value)) return null;
  return {
    count: value.length,
    items: value.slice(0, 12).map((item) => ({
      id: Number.isFinite(Number(item && item.id)) ? Number(item.id) : null,
      name: String(item && item.name || '').trim() || 'Unnamed import list',
      implementation: String(item && (item.implementationName || item.implementation) || '').trim() || null,
      enabled: typeof (item && item.enable) === 'boolean'
        ? item.enable : (typeof (item && item.enabled) === 'boolean' ? item.enabled : null),
      automaticAdd: typeof (item && item.enableAutomaticAdd) === 'boolean'
        ? item.enableAutomaticAdd : null,
      searchOnAdd: typeof (item && item.searchOnAdd) === 'boolean' ? item.searchOnAdd : null,
    })),
    truncated: value.length > 12,
  };
}

async function inspectArr(config, kind, options = {}) {
  if (!config.configured) return unavailableService(config);
  const inventoryPath = kind === 'radarr' ? '/api/v3/movie' : '/api/v3/series';
  const [status, queue, health, inventory, importLists] = await Promise.all([
    fetchJson(config, '/api/v3/system/status', options),
    fetchJson(config, '/api/v3/queue/status', options),
    fetchJson(config, '/api/v3/health', options),
    fetchJson(config, inventoryPath, options),
    fetchJson(config, '/api/v3/importlist', options),
  ]);
  const responses = [status, queue, health, inventory, importLists];
  if (responses.every((result) => !result.ok)) {
    return unavailableService(config, { status, queue, health, inventory, importLists });
  }
  return {
    id: config.id,
    label: config.label,
    configured: true,
    state: responses.every((result) => result.ok) ? 'available' : 'degraded',
    missing: [],
    url: config.url,
    version: status.ok ? String(status.data && status.data.version || '').trim() || null : null,
    queue: queue.ok ? summarizeQueue(queue.data) : null,
    health: health.ok ? healthMessages(health.data) : null,
    inventory: inventory.ok
      ? (kind === 'radarr' ? summarizeRadarrInventory(inventory.data) : summarizeSonarrInventory(inventory.data))
      : null,
    importLists: importLists.ok ? summarizeImportLists(importLists.data) : null,
    ...(options.pulse === true ? { fileCoverage: inventory.ok ? fileCoverage(inventory.data, kind) : null } : {}),
    detail: {
      status: status.ok ? null : status,
      queue: queue.ok ? null : queue,
      health: health.ok ? null : health,
      inventory: inventory.ok ? null : inventory,
      importLists: importLists.ok ? null : importLists,
    },
    checkedAt: new Date().toISOString(),
  };
}

async function inspectMediaServices(integrations, env, options = {}) {
  const seerr = resolveServiceConfig('seerr', integrations, env);
  const radarr = resolveServiceConfig('radarr', integrations, env);
  const sonarr = resolveServiceConfig('sonarr', integrations, env);
  const [seerrResult, radarrResult, sonarrResult, additional] = await Promise.all([
    inspectSeerr(seerr, options),
    inspectArr(radarr, 'radarr', options),
    inspectArr(sonarr, 'sonarr', options),
    require('./curatorMediaProviders').inspectMediaProviders(integrations, env, options),
  ]);
  return { seerr: seerrResult, radarr: radarrResult, sonarr: sonarrResult, ...additional };
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  REQUEST_LIMIT,
  SERVICE_DEFINITIONS,
  applyIntegrationUpdates,
  fetchJson,
  inspectArr,
  inspectMediaServices,
  inspectSeerr,
  maskSecrets,
  normalizeBaseUrl,
  publicServiceConfig,
  resolveServiceConfig,
  summarizeRadarrInventory,
  summarizeImportLists,
  summarizeRequest,
  summarizeSonarrInventory,
  fileCoverage,
};
