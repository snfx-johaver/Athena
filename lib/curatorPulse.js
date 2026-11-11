'use strict';

const services = require('./curatorServices');
const SLUG = 'openclaw-curator-presentation-media-pulse';
const RETIRED = Object.freeze([
  'openclaw-curator-presentation-curator-media-pulse',
  'openclaw-curator-presentation-curator-plex',
  'openclaw-curator-library',
]);
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const text = value => typeof value === 'string' ? value.slice(0, 300) : '';

function visibleBoards(boards) {
  const canonical = boards.some(board => board.agent_key === 'curator' && board.slug === SLUG);
  return boards.filter(board => !(canonical && board.agent_key === 'curator' && RETIRED.includes(board.slug)));
}

function queuePage(value) {
  if (!value || count(value.totalRecords) === null || !Array.isArray(value.records)
      || value.records.length > 20 || value.totalRecords < value.records.length
      || value.records.some(row => !row || typeof row !== 'object' || Array.isArray(row))) return null;
  return {
    total: value.totalRecords, sampled: value.records.length, truncated: value.totalRecords > value.records.length,
    items: value.records.map(row => {
      const size = typeof row.size === 'number' && row.size > 0 ? row.size : null;
      const left = typeof row.sizeleft === 'number' && row.sizeleft >= 0 ? row.sizeleft : null;
      const progress = size !== null && left !== null && left <= size ? Math.round((size - left) / size * 100) : null;
      const messages = Array.isArray(row.statusMessages) ? row.statusMessages.flatMap(entry =>
        Array.isArray(entry?.messages) ? entry.messages.filter(message => typeof message === 'string') : []) : [];
      return { title: text(row.title) || 'Untitled download', progress,
        state: text(row.trackedDownloadState) || text(row.status) || 'Unknown',
        blocked: row.trackedDownloadState === 'importBlocked' || row.trackedDownloadStatus === 'error'
          || Boolean(row.errorMessage),
        detail: text(row.errorMessage) || messages.map(text).join('; ').slice(0, 500) };
    }),
  };
}

function historyPage(value) {
  if (!value || !Array.isArray(value.records) || value.records.length > 8
      || count(value.totalRecords) === null
      || value.records.some(row => !row || !Number.isFinite(Date.parse(row.date)))) return null;
  return value.records.map(row => ({
    title: text(row.movie?.title) || text(row.series?.title) || text(row.sourceTitle) || 'Imported media',
    date: row.date,
  }));
}

async function inspectArrPulse(config, options) {
  if (!config.configured) return { queue: null, recent: null, state: 'unconfigured' };
  const [queue, recent] = await Promise.all([
    services.fetchJson(config, '/api/v3/queue?page=1&pageSize=20&sortKey=timeleft&sortDirection=ascending', options),
    services.fetchJson(config, '/api/v3/history?page=1&pageSize=8&sortKey=date&sortDirection=descending&eventType=3&includeMovie=true&includeSeries=true', options),
  ]);
  const queueData = queue.ok ? queuePage(queue.data) : null;
  const recentData = recent.ok ? historyPage(recent.data) : null;
  return { queue: queueData, recent: recentData,
    state: queueData && recentData ? 'available' : 'degraded',
    gaps: [!queueData ? 'Download queue unavailable or invalid' : '',
      !recentData ? 'Recent imports unavailable or invalid' : ''].filter(Boolean) };
}

function requestCounts(value) {
  if (!value || !['total', 'pending', 'approved', 'declined', 'completed']
    .every(key => count(value[key]) !== null)) return null;
  if (['pending', 'approved', 'declined', 'completed'].reduce((sum, key) => sum + value[key], 0) > value.total) return null;
  return Object.fromEntries(['total', 'pending', 'approved', 'declined', 'completed']
    .map(key => [key, value[key]]));
}

async function inspectRequestCounts(config, options) {
  if (!config.configured) return null;
  const result = await services.fetchJson(config, '/api/v1/request/count', options);
  return result.ok ? requestCounts(result.data) : null;
}

async function inspectSignals(integrations, dependencies = {}) {
  const { resolveServers } = require('./mcpSettings');
  const { listTools, callTool } = dependencies.listTools ? dependencies : require('./mcpClient');
  const unavailable = detail => ({ state: 'unavailable', movies: null, episodes: null,
    activeSessions: null, detail });
  try {
    const catalogue = await listTools(resolveServers(integrations), { timeoutMs: 5000, requireComplete: true });
    if (catalogue.ok !== true || !Array.isArray(catalogue.tools)
        || !Array.isArray(catalogue.errors) || catalogue.errors.length
        || !Array.isArray(catalogue.warnings) || catalogue.warnings.length) {
      return unavailable('Media tool discovery is incomplete or failed; no tools were invoked.');
    }
    async function read(name, args, field) {
      const tools = catalogue.tools.filter(tool => tool.name === name);
      if (tools.length !== 1 || tools[0].annotations?.readOnlyHint !== true) return null;
      const result = await callTool(catalogue.routes[name], name, args, { timeoutMs: 8000 });
      if (!result.ok) return null;
      let data;
      try { data = JSON.parse(result.text); } catch { return null; }
      return count(data?.[field]);
    }
    const [movies, episodes, activeSessions] = await Promise.all([
      read('media__get_subtitle_status', { kind: 'movies', limit: 1 }, 'totalMissing'),
      read('media__get_subtitle_status', { kind: 'episodes', limit: 1 }, 'totalMissing'),
      read('media__get_active_sessions', {}, 'activeSessions'),
    ]);
    return { state: [movies, episodes, activeSessions].every(value => value !== null) ? 'available' : 'degraded',
      movies, episodes, activeSessions,
      detail: 'Bazarr missing-subtitle totals and Plex active sessions from explicitly read-only media tools. Missing readings remain unknown.' };
  } catch {
    return unavailable('The configured media tool read failed. Subtitle coverage and active playback remain unknown.');
  }
}

async function inspectPulse(integrations, env, options = {}) {
  const [radarr, sonarr, requests, signals] = await Promise.all([
    inspectArrPulse(services.resolveServiceConfig('radarr', integrations, env), options),
    inspectArrPulse(services.resolveServiceConfig('sonarr', integrations, env), options),
    inspectRequestCounts(services.resolveServiceConfig('seerr', integrations, env), options),
    inspectSignals(integrations, options),
  ]);
  return { checkedAt: new Date().toISOString(), radarr, sonarr, requests, signals };
}

module.exports = { SLUG, RETIRED, visibleBoards, queuePage, historyPage, requestCounts, inspectSignals, inspectPulse };
