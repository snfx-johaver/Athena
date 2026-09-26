'use strict';

const fs = require('fs');
const YAML = require('yaml');
const curatorServices = require('./curatorServices');

const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_RESULT_LIMIT = 10;
const FILMOGRAPHY_LIMIT = 30;
const REQUEST_TIMEOUT_MS = 8000;

async function readTmdbKey(configFile, env = process.env) {
  const fromEnvironment = String(env.TMDB_API_KEY || env.TMDB_TOKEN || '').trim();
  if (fromEnvironment) return fromEnvironment;
  try {
    const text = await fs.promises.readFile(configFile, 'utf8');
    const parsed = YAML.parse(text);
    return String(parsed && parsed.tmdb && (parsed.tmdb.apikey || parsed.tmdb.api_key) || '').trim();
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return '';
    throw error;
  }
}

async function requestJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: options.method || 'GET',
      headers: {
        Accept: 'application/json',
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(options.headers || {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: 'error',
      signal: controller.signal,
    });
    const raw = await response.text();
    let data = null;
    if (raw) {
      try { data = JSON.parse(raw); } catch { data = null; }
    }
    if (!response.ok) {
      const message = Array.isArray(data)
        ? data.map((item) => item && (item.errorMessage || item.message)).filter(Boolean).join('; ')
        : data && (data.errorMessage || data.message || data.error);
      const error = new Error(message || `Upstream returned HTTP ${response.status}`);
      error.code = 'CURATOR_UPSTREAM';
      error.status = response.status;
      throw error;
    }
    return data;
  } catch (error) {
    if (error.name === 'AbortError') {
      const timeout = new Error('Upstream request timed out');
      timeout.code = 'CURATOR_TIMEOUT';
      throw timeout;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function tmdbUrl(pathname, key, params = {}) {
  const url = new URL(TMDB_BASE + pathname);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
  const headers = {};
  if (/^eyJ[A-Za-z0-9._-]+$/.test(key)) headers.Authorization = `Bearer ${key}`;
  else url.searchParams.set('api_key', key);
  return { url: url.toString(), headers };
}

async function searchPeople(query, key) {
  const text = String(query || '').trim();
  if (text.length < 2 || text.length > 80) {
    const error = new Error('Search query must be between 2 and 80 characters');
    error.code = 'CURATOR_INVALID_INPUT';
    throw error;
  }
  if (!key) {
    const error = new Error('TMDb is not configured');
    error.code = 'CURATOR_UNCONFIGURED';
    throw error;
  }
  const request = tmdbUrl('/search/person', key, {
    query: text,
    include_adult: 'false',
    page: 1,
  });
  const data = await requestJson(request.url, { headers: request.headers });
  return (Array.isArray(data && data.results) ? data.results : []).slice(0, TMDB_RESULT_LIMIT).map((person) => ({
    id: Number(person.id),
    name: String(person.name || '').trim(),
    department: String(person.known_for_department || '').trim() || null,
    profilePath: /^\/[A-Za-z0-9._/-]+$/.test(String(person.profile_path || ''))
      ? person.profile_path : null,
    knownFor: (Array.isArray(person.known_for) ? person.known_for : []).slice(0, 4)
      .map((item) => String(item.title || item.name || '').trim()).filter(Boolean),
  })).filter((person) => Number.isSafeInteger(person.id) && person.id > 0 && person.name);
}

function normalizeTitle(value) {
  return String(value || '').trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function creditRows(data) {
  const cast = Array.isArray(data && data.cast) ? data.cast : [];
  const crew = Array.isArray(data && data.crew) ? data.crew : [];
  const combined = [
    ...cast.map((item) => ({ ...item, role: 'Cast' })),
    ...crew
      .filter((item) => ['Director', 'Producer', 'Writer', 'Screenplay'].includes(item.job))
      .map((item) => ({ ...item, role: item.job })),
  ];
  const byId = new Map();
  for (const item of combined) {
    const id = Number(item.id);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const release = String(item.release_date || '');
    const year = /^\d{4}/.test(release) ? Number(release.slice(0, 4)) : null;
    const row = {
      tmdbId: id,
      title: String(item.title || item.original_title || '').trim(),
      year,
      role: item.role,
      releaseDate: /^\d{4}-\d{2}-\d{2}$/.test(release) ? release : null,
      posterPath: /^\/[A-Za-z0-9._/-]+$/.test(String(item.poster_path || ''))
        ? item.poster_path : null,
      popularity: Number.isFinite(Number(item.popularity)) ? Number(item.popularity) : 0,
    };
    if (!row.title) continue;
    const previous = byId.get(id);
    if (!previous || row.popularity > previous.popularity) byId.set(id, row);
  }
  return [...byId.values()]
    .sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || '') || b.popularity - a.popularity)
    .slice(0, FILMOGRAPHY_LIMIT);
}

function radarrConfig(integrations, env) {
  return curatorServices.resolveServiceConfig('radarr', integrations, env);
}

async function radarrRequest(config, pathname, options = {}) {
  if (!config.configured) {
    const error = new Error(`Radarr is not configured: ${config.missing.join(', ')}`);
    error.code = 'CURATOR_UNCONFIGURED';
    throw error;
  }
  return requestJson(config.url + '/api/v3' + pathname, {
    ...options,
    headers: { 'X-Api-Key': config.apiKey, ...(options.headers || {}) },
  });
}

async function radarrOptions(config) {
  const [profiles, roots] = await Promise.all([
    radarrRequest(config, '/qualityprofile'),
    radarrRequest(config, '/rootfolder'),
  ]);
  return {
    qualityProfiles: (Array.isArray(profiles) ? profiles : []).map((profile) => ({
      id: Number(profile.id),
      name: String(profile.name || '').trim(),
    })).filter((profile) => Number.isSafeInteger(profile.id) && profile.name),
    rootFolders: (Array.isArray(roots) ? roots : []).map((root) => ({
      id: Number(root.id),
      path: String(root.path || '').trim(),
      freeSpace: Number.isFinite(Number(root.freeSpace)) ? Number(root.freeSpace) : null,
    })).filter((root) => Number.isSafeInteger(root.id) && root.path),
  };
}

function summarizeImportList(item) {
  const fields = Object.fromEntries((Array.isArray(item && item.fields) ? item.fields : [])
    .filter((field) => field && typeof field.name === 'string')
    .map((field) => [field.name, field.value]));
  return {
    id: Number(item && item.id),
    name: String(item && item.name || '').trim(),
    enabled: item && typeof item.enable === 'boolean'
      ? item.enable : (item && typeof item.enabled === 'boolean' ? item.enabled : null),
    implementation: String(item && (item.implementationName || item.implementation) || '').trim() || null,
    qualityProfileId: Number.isFinite(Number(item && item.qualityProfileId))
      ? Number(item.qualityProfileId) : null,
    rootFolderPath: String(item && item.rootFolderPath || '').trim() || null,
    searchOnAdd: item && typeof item.searchOnAdd === 'boolean' ? item.searchOnAdd : null,
    personId: Number.isFinite(Number(fields.personId)) ? Number(fields.personId) : null,
    cast: typeof fields.personCast === 'boolean' ? fields.personCast : null,
    director: typeof fields.personCastDirector === 'boolean' ? fields.personCastDirector : null,
    producer: typeof fields.personCastProducer === 'boolean' ? fields.personCastProducer : null,
    writer: typeof fields.personCastWriting === 'boolean' ? fields.personCastWriting : null,
  };
}

async function listRadarrImportLists(config) {
  const rows = await radarrRequest(config, '/importlist');
  return (Array.isArray(rows) ? rows : []).map(summarizeImportList)
    .filter((item) => Number.isSafeInteger(item.id) && item.id > 0);
}

async function validatedCreatePayload(config, input) {
  if (input.confirm !== true) {
    const error = new Error('Explicit confirmation is required');
    error.code = 'CURATOR_CONFIRMATION_REQUIRED';
    throw error;
  }
  const personId = Number(input.personId);
  const qualityProfileId = Number(input.qualityProfileId);
  const name = String(input.name || '').trim();
  const rootFolderPath = String(input.rootFolderPath || '').trim();
  if (!Number.isSafeInteger(personId) || personId <= 0 || name.length < 1 || name.length > 120) {
    const error = new Error('A valid TMDb person and list name are required');
    error.code = 'CURATOR_INVALID_INPUT';
    throw error;
  }
  const options = await radarrOptions(config);
  if (!options.qualityProfiles.some((profile) => profile.id === qualityProfileId)) {
    const error = new Error('Selected Radarr quality profile is no longer available');
    error.code = 'CURATOR_STALE_OPTION';
    throw error;
  }
  if (!options.rootFolders.some((root) => root.path === rootFolderPath)) {
    const error = new Error('Selected Radarr root folder is no longer available');
    error.code = 'CURATOR_STALE_OPTION';
    throw error;
  }
  const cast = input.cast !== false;
  const director = input.director === true;
  const producer = input.producer === true;
  const writer = input.writer === true;
  if (!cast && !director && !producer && !writer) {
    const error = new Error('Select at least one person credit type');
    error.code = 'CURATOR_INVALID_INPUT';
    throw error;
  }
  return {
    name,
    enable: input.enabled !== false,
    enableAuto: true,
    monitor: 'movieOnly',
    qualityProfileId,
    rootFolderPath,
    searchOnAdd: input.searchOnAdd === true,
    minimumAvailability: 'tba',
    listType: 'tmdb',
    listOrder: 1,
    minRefreshInterval: '12:00:00',
    implementationName: 'TMDb Person',
    implementation: 'TMDbPersonImport',
    configContract: 'TMDbPersonSettings',
    tags: [],
    fields: [
      { name: 'personId', value: String(personId) },
      { name: 'personCast', value: cast },
      { name: 'personCastDirector', value: director },
      { name: 'personCastProducer', value: producer },
      { name: 'personCastSound', value: false },
      { name: 'personCastWriting', value: writer },
    ],
  };
}

async function createRadarrPersonList(config, input) {
  const payload = await validatedCreatePayload(config, input);
  return radarrRequest(config, '/importlist', { method: 'POST', body: payload });
}

async function mutateRadarrImportList(config, listId, action, input = {}) {
  const id = Number(listId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    const error = new Error('Invalid Radarr import-list ID');
    error.code = 'CURATOR_INVALID_INPUT';
    throw error;
  }
  if (input.confirm !== true) {
    const error = new Error('Explicit confirmation is required');
    error.code = 'CURATOR_CONFIRMATION_REQUIRED';
    throw error;
  }
  if (action === 'delete') {
    await radarrRequest(config, `/importlist/${id}`, { method: 'DELETE' });
    return { success: true, id };
  }
  const current = await radarrRequest(config, `/importlist/${id}`);
  if (!current || Number(current.id) !== id) {
    const error = new Error('Radarr returned an unexpected import list');
    error.code = 'CURATOR_UPSTREAM';
    throw error;
  }
  if (action === 'toggle') {
    current.enable = input.enabled === true;
    if (Object.hasOwn(current, 'enabled')) current.enabled = input.enabled === true;
  }
  if (action === 'update') {
    const options = await radarrOptions(config);
    const qualityProfileId = Number(input.qualityProfileId);
    const rootFolderPath = String(input.rootFolderPath || '').trim();
    if (!options.qualityProfiles.some((profile) => profile.id === qualityProfileId) ||
        !options.rootFolders.some((root) => root.path === rootFolderPath)) {
      const error = new Error('Selected Radarr options are no longer available');
      error.code = 'CURATOR_STALE_OPTION';
      throw error;
    }
    const name = String(input.name || '').trim();
    if (!name || name.length > 120) {
      const error = new Error('Import-list name must be between 1 and 120 characters');
      error.code = 'CURATOR_INVALID_INPUT';
      throw error;
    }
    current.name = name;
    current.qualityProfileId = qualityProfileId;
    current.rootFolderPath = rootFolderPath;
    current.searchOnAdd = input.searchOnAdd === true;
    current.enable = input.enabled !== false;
    if (Object.hasOwn(current, 'enabled')) current.enabled = input.enabled !== false;
  }
  const updated = await radarrRequest(config, `/importlist/${id}`, { method: 'PUT', body: current });
  return summarizeImportList(updated);
}

async function syncRadarr(config, confirm) {
  if (confirm !== true) {
    const error = new Error('Explicit confirmation is required');
    error.code = 'CURATOR_CONFIRMATION_REQUIRED';
    throw error;
  }
  return radarrRequest(config, '/command', { method: 'POST', body: { name: 'ImportListSync' } });
}

async function personFilmography(personId, key, plexMovies, radarrMovies, seerrConfig) {
  const id = Number(personId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    const error = new Error('Invalid TMDb person ID');
    error.code = 'CURATOR_INVALID_INPUT';
    throw error;
  }
  const request = tmdbUrl(`/person/${id}/movie_credits`, key);
  const credits = creditRows(await requestJson(request.url, { headers: request.headers }));
  const owned = plexMovies === null ? null : new Set((plexMovies || []).map((movie) =>
    `${normalizeTitle(movie.title)}\0${movie.year || ''}`));
  const radarrByTmdb = radarrMovies === null
    ? null : new Map((radarrMovies || []).map((movie) => [Number(movie.tmdbId), movie]));
  const result = [];
  for (const credit of credits) {
    const radarr = radarrByTmdb && radarrByTmdb.get(credit.tmdbId);
    let requestStatus = null;
    if (seerrConfig && seerrConfig.configured) {
      try {
        const found = await curatorServices.fetchJson(
          seerrConfig,
          `/api/v1/search?query=${encodeURIComponent(credit.title)}&page=1`
        );
        const match = found.ok && Array.isArray(found.data && found.data.results)
          ? found.data.results.find((item) => Number(item.tmdbId || item.id) === credit.tmdbId)
          : null;
        requestStatus = match && match.mediaInfo
          ? Number(match.mediaInfo.status) || null
          : null;
      } catch {
        requestStatus = null;
      }
    }
    result.push({
      ...credit,
      owned: owned === null ? null
        : owned.has(`${normalizeTitle(credit.title)}\0${credit.year || ''}`),
      radarr: radarrByTmdb === null ? null
        : radarr ? {
            present: true,
            id: Number(radarr.id),
            monitored: radarr.monitored === true,
            hasFile: radarr.hasFile === true,
          } : { present: false },
      requestStatus,
    });
  }
  return { personId: id, films: result, count: result.length, truncated: result.length >= FILMOGRAPHY_LIMIT };
}

module.exports = {
  FILMOGRAPHY_LIMIT,
  createRadarrPersonList,
  creditRows,
  listRadarrImportLists,
  mutateRadarrImportList,
  normalizeTitle,
  personFilmography,
  radarrConfig,
  radarrOptions,
  radarrRequest,
  readTmdbKey,
  requestJson,
  searchPeople,
  summarizeImportList,
  syncRadarr,
  validatedCreatePayload,
};
