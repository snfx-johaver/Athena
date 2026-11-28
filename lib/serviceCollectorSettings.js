'use strict';

const { resolveServers } = require('./mcpSettings');

function invalid(message) {
  throw Object.assign(new TypeError(message), { code: 'COLLECTOR_INVALID_INPUT' });
}

function applyCollectorSettings(current = {}, body = {}) {
  const updated = { ...current };
  if (Object.hasOwn(body, 'sabnzbdMonitoringEnabled')) {
    if (typeof body.sabnzbdMonitoringEnabled !== 'boolean') invalid('SABnzbd monitoring must be boolean');
    updated.sabnzbdMonitoringEnabled = body.sabnzbdMonitoringEnabled;
  }
  if (Object.hasOwn(body, 'connectionMonitoring')) {
    const value = body.connectionMonitoring;
    const keys = ['enabled', 'groupIds', 'intervalMs', 'host', 'signalEnabled', 'whatsappMultiplexed',
      'sourceKind', 'sourceServerId'];
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).some(key => !keys.includes(key))) invalid('Invalid connection monitoring settings');
    const next = { enabled: false, groupIds: [], intervalMs: 300000, host: '',
      signalEnabled: false, whatsappMultiplexed: false, sourceKind: 'direct', sourceServerId: '',
      ...current.connectionMonitoring, ...value };
    for (const key of ['enabled', 'signalEnabled', 'whatsappMultiplexed']) {
      if (typeof next[key] !== 'boolean') invalid(`Connection monitoring ${key} must be boolean`);
    }
    if (!Array.isArray(next.groupIds) || next.groupIds.length > 16
        || next.groupIds.some(id => typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(id))
        || new Set(next.groupIds).size !== next.groupIds.length) invalid('Choose unique configured MCP group IDs');
    if (!Number.isSafeInteger(next.intervalMs) || next.intervalMs < 15000 || next.intervalMs > 604800000) {
      invalid('Connection monitoring interval must be 15000-604800000 milliseconds');
    }
    if (typeof next.host !== 'string' || !/^[A-Za-z0-9_.:-]{0,120}$/.test(next.host)) {
      invalid('Monitoring host label must be at most 120 letters, numbers, dots, colons, underscores or hyphens');
    }
    if (!['direct', 'hub'].includes(next.sourceKind)
        || typeof next.sourceServerId !== 'string'
        || !/^[A-Za-z0-9_-]{0,64}$/.test(next.sourceServerId)) invalid('Invalid monitoring source selection');
    if (next.sourceKind === 'hub' && (!next.sourceServerId || !next.groupIds.length)) {
      invalid('Hub monitoring requires an explicit source server ID and upstream group IDs');
    }
    if (next.enabled && !next.groupIds.length && !next.signalEnabled) invalid('Select a connection source before enabling monitoring');
    if (next.enabled && next.sourceKind === 'direct' && next.groupIds.includes('whatsapp') && !next.whatsappMultiplexed) {
      invalid('Confirm the selected WhatsApp endpoint is its multiplexing proxy');
    }
    updated.connectionMonitoring = next;
  }
  return updated;
}

function connectionCollectorConfig(integrations = {}, env = process.env) {
  const settings = applyCollectorSettings({}, {
    connectionMonitoring: integrations.connectionMonitoring || {},
  }).connectionMonitoring;
  const servers = resolveServers(integrations);
  let hub;
  if (settings.sourceKind === 'hub') {
    const matches = servers.filter(server => server.id === settings.sourceServerId);
    if (matches.length !== 1 || !matches[0].enabled || !matches[0].bearerToken) {
      invalid('Hub monitoring requires one enabled source with its URL-bound MCP bearer credential');
    }
    hub = matches[0];
    let url;
    try { url = new URL(hub.url); } catch { invalid('Invalid hub MCP endpoint'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
        || url.pathname !== '/mcp' || url.search || url.hash) invalid('Hub monitoring requires its origin /mcp endpoint');
  }
  const groups = settings.groupIds.map(id => {
    if (hub) return { id, sourceKind: 'hub', url: hub.url, bearerToken: hub.bearerToken };
    const server = servers.find(candidate => candidate.id === id);
    if (!server) invalid(`Monitoring group ${id} is not a configured MCP server`);
    return { id, url: server.url, ...(server.bearerToken ? { bearerToken: server.bearerToken } : {}),
      ...(id === 'whatsapp' ? { multiplexed: settings.whatsappMultiplexed } : {}) };
  });
  if (settings.signalEnabled && !env.SIGNAL_API_URL) invalid('Signal monitoring requires private SIGNAL_API_URL configuration');
  return { groups, intervalMs: settings.intervalMs, host: settings.host,
    ...(settings.signalEnabled ? { signal: { url: env.SIGNAL_API_URL, bearerToken: env.SIGNAL_API_TOKEN || '' } } : {}) };
}

module.exports = { applyCollectorSettings, connectionCollectorConfig };
