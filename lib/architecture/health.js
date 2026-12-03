'use strict';

const { resolveHomeAssistantTelemetryConfig } = require('../homeAssistantTelemetryConfig');
const { boundedBody } = require('../architectureStatus');

async function homeAssistantHealth({ settings, env, decrypt, resolveMcpServers, listTools, callTool, signal }) {
  const config = resolveHomeAssistantTelemetryConfig({ settings, env, decrypt, resolveMcpServers });
  if (!config.servers.some(server => server.enabled === true)) throw new Error('health-not-configured');
  const options = { timeoutMs: 4000, bearerToken: config.mcpToken, signal };
  const catalog = await listTools(config.servers, options);
  const tool = catalog.tools?.find(item => item.name === 'ha_get_system_health'
    && item.annotations?.readOnlyHint === true && !item.inputSchema?.required?.length);
  if (catalog.ok !== true || !tool || !catalog.routes?.[tool.name]) throw new Error('health-binding-unavailable');
  // HA awaits integration reachability checks; the complete health read can exceed 15 seconds.
  const result = await callTool(catalog.routes[tool.name], tool.name, {}, { ...options, timeoutMs: 20000 });
  if (result.ok !== true || typeof result.text !== 'string' || Buffer.byteLength(result.text) > 1024 * 1024) {
    throw new Error('health-read-failed');
  }
  const value = JSON.parse(result.text);
  if (value?.success !== true || !value.health_info || typeof value.health_info !== 'object'
      || Array.isArray(value.health_info)) {
    throw new Error('health-response-invalid');
  }
  return { observedAt: new Date().toISOString() };
}

function nativeHealth(receipt, domain, now) {
  const value = receipt?.output?.structuredContent;
  const observed = Date.parse(value?.observedAt);
  if (receipt?.ok !== true || receipt.toolName !== `unifi_${domain}__read` || receipt.source !== 'plugin'
      || receipt.output?.isError === true || value?.source !== 'unifi-direct' || value.domain !== domain
      || value.operation !== 'health' || !Number.isFinite(observed) || observed < now - 60000 || observed > now + 60000) {
    throw new Error('health-response-invalid');
  }
  const base = { source: 'native-' + domain, observedAt: value.observedAt };
  const reachable = { ...base, state: 'live', badge: 'reachable', reason: 'authenticated-api-response' };
  if (domain === 'network') {
    const rows = value.data?.subsystems;
    if (!Array.isArray(rows) || !rows.length || rows.length > 16 || rows.some(row =>
      !['wan', 'lan', 'wlan', 'vpn', 'www'].includes(row?.subsystem)
      || !['ok', 'warning', 'error', 'unknown'].includes(row.status))
      || new Set(rows.map(row => row.subsystem)).size !== rows.length) throw new Error('health-response-invalid');
    const unknown = rows.some(row => row.status === 'unknown');
    const degraded = rows.some(row => ['warning', 'error'].includes(row.status));
    return {
      unifi: { ...base, state: degraded ? 'degraded' : unknown ? 'unknown' : 'live',
        badge: degraded ? 'degraded' : unknown ? 'partial' : 'healthy', reason: 'reported-network-subsystems',
        subsystems: rows.map(row => ({ subsystem: row.subsystem, status: row.status })) },
      'network-tool': reachable,
    };
  }
  const cameras = value.data?.cameras, recorder = value.data?.recorder;
  if (!cameras || ![cameras.total, cameras.connected, cameras.disconnected].every(n => Number.isInteger(n) && n >= 0 && n <= 4096)
      || cameras.connected + cameras.disconnected !== cameras.total || typeof recorder?.isUpdating !== 'boolean'
      || !Number.isFinite(Date.parse(recorder.startedAt)) || Date.parse(recorder.startedAt) > now + 60000) {
    throw new Error('health-response-invalid');
  }
  return {
    protect: { ...base, state: recorder.isUpdating ? 'degraded' : 'live',
      badge: recorder.isUpdating ? 'updating' : 'healthy', reason: 'reported-recorder-health' },
    'protect-tool': reachable,
    'protect-cameras': { ...base, state: !cameras.total ? 'unknown' : cameras.disconnected ? 'degraded' : 'live',
      badge: !cameras.total ? 'no cameras' : cameras.disconnected ? 'degraded' : 'connected',
      reason: 'reported-camera-connectivity', connected: cameras.connected, total: cameras.total },
  };
}

async function collectHealthEvidence({ settings, env = process.env, readUnifiHealth, readProtectHealth,
  readHomeAssistantHealth, now, timeoutMs, fetchImpl = fetch }) {
  const unifiEnabled = settings.integrations?.architectureDiscovery?.unifi === true;
  const widget = settings.frostWidgets || {};
  const specs = [
    { id: 'network-health', enabled: unifiEnabled, read: readUnifiHealth, nodes: ['unifi', 'network-tool'], domain: 'network' },
    { id: 'protect-health', enabled: unifiEnabled, read: readProtectHealth, nodes: ['protect', 'protect-tool', 'protect-cameras'], domain: 'protect' },
    { id: 'home-assistant-health', enabled: Boolean(widget.homeAssistantUrl
        || settings.integrations?.homeAssistantUrl || env.HOME_ASSISTANT_URL
        || widget.homeAssistantMcpDisabled !== true
          && (widget.homeAssistantMcpUrlEncrypted || env.HOME_ASSISTANT_WIDGET_MCP_URL)),
      read: readHomeAssistantHealth, nodes: ['homeassistant'] },
    { id: 'unraid-metrics-health', enabled: Boolean(env.UNRAID_METRICS_URL), nodes: ['unraid-metrics'],
      read: async ({ signal }) => {
        const response = await fetchImpl(env.UNRAID_METRICS_URL, { signal, redirect: 'manual',
          headers: env.UNRAID_METRICS_TOKEN ? { Authorization: 'Bearer ' + env.UNRAID_METRICS_TOKEN } : {} });
        if (!response.ok) throw new Error('health-read-failed');
        const value = await boundedBody(response, true);
        const metrics = ['gpuPercent', 'gpuMemoryPercent', 'diskPercent'];
        if (metrics.some(key => !Number.isFinite(value?.[key]) || value[key] < 0 || value[key] > 100)) {
          throw new Error('health-response-invalid');
        }
        return { observedAt: new Date().toISOString(),
          metrics: Object.fromEntries(metrics.map(key => [key, value[key]])) };
      } },
  ];
  const results = await Promise.all(specs.map(async spec => {
    const source = { id: spec.id, kind: 'service-observation', enabled: spec.enabled, checkedAt: now,
      observedAt: null, count: null, complete: false,
      state: spec.enabled ? 'unsupported' : 'not-configured',
      reason: spec.enabled ? 'authorized-health-binding-unavailable' : 'source-not-enabled' };
    const absent = () => ({ source, nodes: Object.fromEntries(spec.nodes.map(id => [id, {
      state: 'unknown', badge: source.state === 'error' ? 'unavailable' : 'unmeasured',
      source: spec.id, reason: source.reason, observedAt: null,
    }])) });
    if (!spec.enabled || typeof spec.read !== 'function') return absent();
    const controller = new AbortController();
    let timer;
    try {
      const receipt = await Promise.race([
        Promise.resolve().then(() => spec.read({ signal: controller.signal })),
        new Promise((_, reject) => {
          timer = setTimeout(() => { controller.abort(); reject(new Error('health-deadline')); },
            timeoutMs ?? (spec.id === 'home-assistant-health' ? 25000 : 8000));
        }),
      ]);
      if (Buffer.byteLength(JSON.stringify(receipt)) > 1024 * 1024) throw new Error('health-response-invalid');
      const nodes = spec.domain ? nativeHealth(receipt, spec.domain, now) : Object.fromEntries(spec.nodes.map(id => [id, {
        state: 'live', source: spec.id, badge: spec.id === 'unraid-metrics-health' ? 'reporting' : 'reachable',
        reason: spec.id === 'unraid-metrics-health' ? 'validated-resource-metrics' : 'authenticated-ha-health-response',
        observedAt: receipt.observedAt, ...(receipt.metrics ? { metrics: receipt.metrics } : {}),
      }]));
      const observedAt = Object.values(nodes)[0].observedAt;
      const observed = Date.parse(observedAt);
      if (!Number.isFinite(observed) || observed < now - 60000 || observed > Date.now() + 60000) {
        throw new Error('health-response-invalid');
      }
      return { source: { ...source, observedAt, state: 'complete', complete: true, count: 1,
        reason: 'validated-read-only-health-response' }, nodes };
    } catch (error) {
      source.state = 'error';
      source.reason = ['home-automation-disabled', 'health-deadline', 'health-not-configured', 'health-binding-unavailable',
        'health-read-failed', 'health-response-invalid'].includes(error.message) ? error.message : 'health-read-or-receipt-invalid';
      return absent();
    } finally { clearTimeout(timer); }
  }));
  return { nodes: Object.assign({}, ...results.map(result => result.nodes)), sources: results.map(result => result.source) };
}

module.exports = { collectHealthEvidence, homeAssistantHealth };
