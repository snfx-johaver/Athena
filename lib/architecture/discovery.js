'use strict';

const { unifiInventoryBatches } = require('../keeperInventorySources');
const { portainerNodes } = require('./portainer');

const SOURCE_TIMEOUT_MS = 8000;
const MAX_SOURCE_BYTES = 1024 * 1024;

// The native invocation/identity must be supplied by an already-authorized
// binding. Discovery never creates an agent session or guesses a tool grant.
async function discoverUnifi({ settings, readUnifiInventory, now, timeoutMs = SOURCE_TIMEOUT_MS }) {
  const enabled = settings?.integrations?.architectureDiscovery?.unifi === true;
  const source = {
    id: 'unifi-network', kind: 'device-inventory', enabled,
    state: enabled ? 'unsupported' : 'not-configured', complete: false,
    observedAt: null, checkedAt: now, count: null,
    reason: enabled ? 'authorized-native-read-binding-unavailable' : 'source-not-enabled',
  };
  if (!enabled || typeof readUnifiInventory !== 'function') return { sources: [source], nodes: [] };
  const controller = new AbortController();
  let timer;
  try {
    const receipt = await Promise.race([
      Promise.resolve().then(() => readUnifiInventory({
        toolName: 'unifi_network__read', args: { operation: 'devices' }, signal: controller.signal,
      })),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('source-deadline'));
        }, timeoutMs);
      }),
    ]);
    if (Buffer.byteLength(JSON.stringify(receipt), 'utf8') > MAX_SOURCE_BYTES) {
      throw new Error('source-response-too-large');
    }

    // Reuse the strict keeper native receipt contract, including freshness,
    // explicit non-truncation, counts, duplicate identities and fact validation.
    const inventory = unifiInventoryBatches(receipt, now);
    if (Date.parse(inventory.observed_at) < now - 60000) throw new Error('source-evidence-stale');
    if (inventory.record_count > 200) throw new Error('source-record-limit');
    const nodes = inventory.batches.flatMap(batch => batch.records).map(record => ({
      id: 'unifi-' + Buffer.from(record.key).toString('hex'),
      label: record.name, layer: 'discovered-devices', kind: 'data',
      detail: 'UniFi device inventory; reachability, links and hosting are not inferred.',
      inventoryDiscovered: true, source: source.id, observedAt: inventory.observed_at,
      sourceIdentity: record.key, facts: record.facts,
    }));
    return {
      sources: [{ ...source, state: 'complete', complete: true, reason: 'validated-native-device-receipt',
        observedAt: inventory.observed_at, count: nodes.length }],
      nodes,
    };
  } catch (error) {
    // Native exceptions may contain URLs or secrets. Keep the public reason
    // finite and structural; never return the raw tool output/error.
    const reason = ['source-deadline', 'source-response-too-large', 'source-record-limit'].includes(error.message)
      ? error.message : 'source-read-or-receipt-invalid';
    return { sources: [{ ...source, state: 'error', reason }], nodes: [] };
  } finally {
    clearTimeout(timer);
  }
}

async function discoverPortainer({ settings, readPortainerInventory, now, timeoutMs = 15000 }) {
  const enabled = settings?.integrations?.architectureDiscovery?.portainer === true;
  const source = { id: 'portainer', kind: 'container-inventory', enabled,
    state: enabled ? 'unsupported' : 'not-configured', complete: false,
    observedAt: null, checkedAt: now, count: null,
    reason: enabled ? 'authorized-native-read-binding-unavailable' : 'source-not-enabled' };
  if (!enabled || typeof readPortainerInventory !== 'function') return { sources: [source], nodes: [] };
  const controller = new AbortController();
  let timer;
  try {
    const receipt = await Promise.race([
      Promise.resolve().then(() => readPortainerInventory({
        toolName: 'portainer_inventory__read', args: { operation: 'containers' }, signal: controller.signal,
      })),
      new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error('source-deadline')); }, timeoutMs);
      }),
    ]);
    if (Buffer.byteLength(JSON.stringify(receipt), 'utf8') > MAX_SOURCE_BYTES) throw new Error('source-response-too-large');
    const inventory = portainerNodes(receipt, now);
    return { nodes: inventory.nodes, sources: [{ ...source, state: 'complete', complete: true,
      count: inventory.nodes.length, observedAt: inventory.observedAt,
      reason: 'validated-native-container-receipt; authorized-endpoints-only; running-is-not-application-health' }] };
  } catch (error) {
    const reason = ['source-deadline', 'source-response-too-large'].includes(error.message)
      ? error.message : 'source-read-or-receipt-invalid';
    return { sources: [{ ...source, state: 'error', reason }], nodes: [] };
  } finally { clearTimeout(timer); }
}

async function discoverInfrastructure(options) {
  const results = await Promise.all([discoverUnifi(options), discoverPortainer(options)]);
  return { sources: results.flatMap(result => result.sources), nodes: results.flatMap(result => result.nodes) };
}

function probeSources(snapshot) {
  const checkedAt = snapshot.checkedAt;
  const hub = snapshot.probes?.mcpHub;
  return [
    { id: 'configured-endpoints', kind: 'reachability', checkedAt, observedAt: checkedAt,
      state: 'partial', complete: false,
      count: Object.values(snapshot.probes || {}).filter(probe => probe.source === 'http').length,
      reason: 'only-configured-verified-health-paths; not-host-inventory' },
    { id: 'mcp-registry', kind: 'capability-catalogue', checkedAt,
      observedAt: hub?.state === 'live' ? checkedAt : null,
      state: hub?.detail ? 'complete' : hub?.reason === 'not-configured' ? 'not-configured' : 'unavailable',
      complete: !!hub?.detail, count: hub?.detail?.upstreams?.length ?? null,
      reason: 'registry-membership-is-not-target-health-or-permission' },
    { id: 'loki-window', kind: 'log-observation', checkedAt,
      observedAt: snapshot.loki?.ok ? checkedAt : null,
      state: snapshot.loki?.ok ? 'partial' : snapshot.loki?.reason === 'not-configured' ? 'not-configured' : 'unavailable',
      complete: false, count: snapshot.loki?.ok ? snapshot.loki.containers.length : null,
      windowMs: snapshot.loki?.windowMs ?? null,
      reason: 'windowed-log-labels-are-not-host-inventory; quiet-is-not-down' },
    { id: 'nas-metrics', kind: 'telemetry', checkedAt, observedAt: null,
      state: 'unsupported', complete: false, count: null,
      reason: 'GET /metrics exposes only gpuPercent, gpuMemoryPercent, diskPercent; no-inventory-contract' },
  ];
}

module.exports = { discoverInfrastructure, probeSources, SOURCE_TIMEOUT_MS };
