'use strict';

const models = require('../../lib/controlWidgetModels');
const now = Date.parse('2026-11-14T12:00:00Z');
const settings = models.controlWidgetSettings({
  quality: 'balanced', period: 'today', staleSeconds: 900, currency: 'USD', budgets: { month: 100 },
});
function receipt(operation) {
  const items = {
    devices: [{ _id: 'gateway', name: 'Gateway', type: 'udm', state: 1 }, { _id: 'ap', name: 'Access point', type: 'uap', state: 1 }],
    clients: [{ _id: 'desktop', name: 'Desktop', is_wired: true, satisfaction: 98 },
      { _id: 'mobile', hostname: 'Mobile', is_wired: false, signal: -50, satisfaction: 91 },
      { _id: 'guest', name: 'Guest device', is_guest: true }],
    networks: [{ _id: 'lan', name: 'Private network', vlan: 10 }],
  };
  return { operation, receipt: { ok: true, toolName: 'unifi_network__read', source: 'plugin',
    output: { structuredContent: { source: 'unifi-direct', domain: 'network', operation,
      observedAt: new Date(now).toISOString(),
      data: operation === 'health' ? { subsystems: [{ subsystem: 'wan', status: 'ok' }, { subsystem: 'vpn', status: 'unknown' }] }
        : { items: items[operation], count: items[operation].length, truncated: false },
    } } } };
}
const actionRows = Array.from({ length: 12 }, (_, index) => ({
  id: 'action-' + index, item_label: 'Prepared local summary ' + index, agent_key: 'main',
  status: index === 2 ? 'needs_approval' : index === 3 ? 'failed' : index === 4 ? 'reverted' : 'completed',
  updated_at: new Date(now - index * 60000).toISOString(),
  receipt: { autonomous: true, meaningful: true, trigger: 'Scheduled context refresh',
    summary: 'Saved an evidence-backed local draft. Nothing was published.',
    changes: ['local draft saved'], reversible: index === 1 ? false : index !== 2,
    evidenceRefs: ['fixture:local-receipt-' + index], tools: ['fixture_local_write'],
    irreversibleReason: index === 1 ? 'Historical receipt retained' : undefined },
}));
const usage = { updatedAt: now, startDate: '2026-11-01', endDate: '2026-11-14', sessions: [{ key: 'agent:main:fixture', sessionId: 'fixture-session', agentId: 'main', usage: {
  input: 3500, output: 1500, cacheRead: 500, totalTokens: 5500, totalCost: 1.15,
  modelUsage: [
    { provider: 'fixture-provider', model: 'fixture-model-a', count: 4, totals: { input: 2000, output: 1000, cacheRead: 500, totalTokens: 3500, totalCost: .9 } },
    { provider: 'fixture-provider', model: 'fixture-model-b', count: 2, totals: { input: 1500, output: 500, cacheRead: 0, totalTokens: 2000, totalCost: .25 } },
  ],
} }], totals: { input: 3500, output: 1500, cacheRead: 500, totalTokens: 5500, totalCost: 1.15 },
aggregates: { tools: { totalCalls: 13 }, messages: { assistant: 8, errors: 1 },
  latency: { count: 8, avgMs: 250, p95Ms: 450, minMs: 100, maxMs: 500 } } };
const vehicleMapping = { batterySoc: 'sensor.fixture_soc', estimatedRangeKm: 'sensor.fixture_range',
  pluggedIn: 'binary_sensor.fixture_plug', charging: 'binary_sensor.fixture_charge',
  chargingPowerKw: 'sensor.fixture_power', lockState: 'lock.fixture_vehicle', climateState: 'sensor.fixture_climate' };
const vehicleStates = new Map(Object.entries({
  batterySoc: ['78', '%'], estimatedRangeKm: ['310', 'km'], pluggedIn: ['on'], charging: ['on'],
  chargingPowerKw: ['7.4', 'kW'], lockState: ['locked'], climateState: ['off'],
}).map(([field, [state, unit]]) => [vehicleMapping[field], {
  entity_id: vehicleMapping[field], state, attributes: { unit_of_measurement: unit, latitude: 1, longitude: 2, secret: 'FIXTURE_PRIVATE_ATTRIBUTE' },
  last_updated: new Date(now).toISOString(),
}]));
function snapshots() {
  return {
    'frost-awareness': models.buildAwareness([
      { id: 'fixture:home', text: 'Configured home alert is inactive.', domain: 'home', source: 'Development fixture', observedAt: new Date(now).toISOString() },
      { id: 'fixture:vehicle', text: 'Vehicle battery last confirmed at 78%; charging was active.', domain: 'vehicle', source: 'Development fixture', observedAt: new Date(now).toISOString() },
    ], now),
    'autonomous-actions': { actions: models.meaningfulActions(actionRows, now), checkedAt: new Date(now).toISOString(), coverage: 'Isolated development receipts. Not live activity.' },
    network: models.networkSnapshot(['health', 'devices', 'clients', 'networks'].map(receipt), now, 900),
    'ai-cost-usage': models.nativeUsage(usage, 'month', settings, now),
    audi: models.vehicleSnapshot(vehicleStates, vehicleMapping, now, 900),
  };
}
module.exports = { now, settings, receipt, actionRows, usage, vehicleMapping, vehicleStates, snapshots };
