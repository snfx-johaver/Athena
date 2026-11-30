'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const models = require('../lib/controlWidgetModels');
const { createControlWidgets, createControlWidgetRouter } = require('../lib/controlWidgets');
const fixtures = require('./fixtures/control-widgets.cjs');
const { now, settings } = fixtures;
let checks = 0;
async function check(label, run) {
  await run(); checks++; console.log('  ok ' + label);
}

async function main() {
  await check('settings reject secrets, unsupported fields, invalid budgets and arbitrary entity domains', () => {
    assert.throws(() => models.controlWidgetSettings({ token: 'not-allowed' }));
    assert.throws(() => models.controlWidgetSettings({ budgets: { month: 0 } }));
    assert.throws(() => models.controlWidgetSettings({ quality: 'ultra' }));
    assert.throws(() => models.controlWidgetSettings({ vehicleMapping: { location: 'device_tracker.example' } }));
    assert.throws(() => models.controlWidgetSettings({ vehicleMapping: { charging: 'script.example' } }));
    assert.equal(models.controlWidgetSettings().quality, 'balanced');
  });
  await check('awareness enforces four to six lines, evidence identity, expiry and no unsupported urgency', () => {
    const value = fixtures.snapshots()['frost-awareness'];
    assert.equal(models.validateAwareness(value), value);
    assert(value.briefingLines.length >= 4 && value.briefingLines.length <= 6);
    assert.equal(value.overallState, 'partial');
    assert(value.missingDomains.includes('calendar'));
    const unsupported = structuredClone(value); unsupported.briefingLines[0].text = 'Unsupported assertion';
    assert.throws(() => models.validateAwareness(unsupported), /evidence/);
    const gap = structuredClone(value); gap.briefingLines.find(line => line.id.startsWith('gap-')).text = 'An invented urgent issue';
    assert.throws(() => models.validateAwareness(gap), /source evidence/);
    const critical = structuredClone(value); critical.overallState = 'critical';
    assert.throws(() => models.validateAwareness(critical), /source evidence/);
    const stale = models.buildAwareness([{ id: 'old', domain: 'security', text: 'Old alert', severity: 'critical',
      observedAt: new Date(now - 3600000).toISOString() }], now);
    assert.equal(stale.overallState, 'partial');
    assert(stale.staleDomains.includes('security'));
    assert(!stale.briefingLines.some(line => line.text === 'Old alert'));
  });
  await check('actions keep newest ten meaningful receipts, reversibility and failure; exclude operator/noise', () => {
    const rows = [...fixtures.actionRows, { ...fixtures.actionRows[0], id: 'operator', receipt: { ...fixtures.actionRows[0].receipt, autonomous: false } },
      { ...fixtures.actionRows[0], id: 'ping', receipt: { ...fixtures.actionRows[0].receipt, changes: [] } }];
    const actions = models.meaningfulActions(rows, now);
    assert.equal(actions.length, 10);
    assert.equal(actions[0].id, 'action-0');
    assert.equal(actions[9].id, 'action-9');
    assert(!actions.some(action => ['operator', 'ping'].includes(action.id)));
    assert.equal(actions[1].reversible, false);
    assert.equal(actions[1].reversalDeadline, null);
    assert.equal(actions[2].requiresApproval, true);
    assert.equal(actions[3].status, 'failed');
    assert.equal(actions[4].status, 'reverted');
    const unknown = models.meaningfulActions([{ ...fixtures.actionRows[0], receipt: { ...fixtures.actionRows[0].receipt, reversible: undefined } }], now)[0];
    assert.equal(unknown.reversible, null);
    assert.equal(models.meaningfulActions([{ ...fixtures.actionRows[0], receipt: { ...fixtures.actionRows[0].receipt, changes: [''] } }], now).length, 0);
  });
  await check('usage preserves native totals, actual model breakdown and missing rates; compares exact thresholds', () => {
    const value = models.nativeUsage(fixtures.usage, 'month', settings, now);
    assert.equal(value.totals.tokens, 5500);
    assert.equal(value.providers[0].cost, 1.15);
    assert.equal(value.models.length, 2);
    assert.equal(value.agents[0].cost, 1.15);
    assert.equal(value.totals.requests, null, 'Tokens or message counts are not request counts');
    assert.equal(value.toolCalls, 13);
    assert.equal(value.assistantMessages, 8);
    assert.equal(value.errors, 1);
    assert.equal(value.latency.p95Ms, 450);
    const old = structuredClone(fixtures.usage); delete old.aggregates;
    const oldReport = models.nativeUsage(old, 'month', settings, now);
    assert.equal(oldReport.toolCalls, null, 'Never infer calls from tokens, messages or model usage entries');
    assert.equal(oldReport.latency, null);
    const invalidLatency = structuredClone(fixtures.usage); invalidLatency.aggregates.latency.minMs = 501;
    assert.equal(models.nativeUsage(invalidLatency, 'month', settings, now).latency, null);
    assert.equal(value.localCloudSplit, null);
    assert(value.forecast.estimated);
    assert.equal(models.budgetState(69.99, 100), 'normal');
    assert.equal(models.budgetState(70, 100), 'attention');
    assert.equal(models.budgetState(90, 100), 'critical');
    assert.equal(models.budgetState(1000, null), 'neutral');
    const missing = structuredClone(fixtures.usage); delete missing.totals.totalCost;
    assert.equal(models.nativeUsage(missing, 'month', settings, now).totals.cost, null);
    assert.equal(models.nativeUsage(missing, 'month', settings, now).forecast, null);
    assert.equal(models.nativeUsage(fixtures.usage, 'month', { ...settings, currency: 'EUR' }, now).budget, null);
    assert.throws(() => models.nativeUsage({ sessions: null }, 'month', settings, now));
    assert.throws(() => models.nativeUsage(fixtures.usage, 'today', settings, now), /period/);
    const computing = structuredClone(fixtures.usage); computing.sessions[0].usage = null;
    const partial = models.nativeUsage(computing, 'month', settings, now);
    assert.equal(partial.partial, true);
    assert.equal(partial.forecast, null);
    assert.equal(partial.budgetState, 'neutral');
    assert.equal(partial.records[0].tokens, null);
    const rates = structuredClone(fixtures.usage); rates.totals.missingCostEntries = 1;
    assert.equal(models.nativeUsage(rates, 'month', settings, now).totals.cost, null);
    assert.equal(models.nativeUsage(rates, 'month', settings, now).forecast, null);
    const unavailableUsage = structuredClone(fixtures.usage); unavailableUsage.totals.usageReport = { state: 'unavailable' };
    const unavailableReport = models.nativeUsage(unavailableUsage, 'month', settings, now);
    assert.equal(unavailableReport.partial, true);
    assert.equal(unavailableReport.totals.cost, null);
    assert.equal(unavailableReport.forecast, null);
    const staleReport = structuredClone(fixtures.usage); staleReport.updatedAt -= 3600000;
    assert.equal(models.nativeUsage(staleReport, 'month', settings, now).dataFreshness.state, 'stale');
    assert.equal(models.nativeUsage(staleReport, 'month', settings, now).forecast, null);
    const allAggregates = structuredClone(fixtures.usage);
    allAggregates.aggregates = { byProvider: [{ provider: 'full-report-provider', totals: { totalCost: 20 } }] };
    assert.equal(models.nativeUsage(allAggregates, 'month', settings, now).providers[0].cost, 20, 'Full native aggregates are not replaced by capped detail sums');
    assert.deepEqual(models.periodWindow('week', now), { start: '2026-11-09T00:00:00.000Z', end: '2026-11-14T12:00:00.000Z' });
  });
  await check('native fresh-cache authority confirms unchanged usage without changing computation time or costs', () => {
    const source = structuredClone(fixtures.usage);
    source.updatedAt = now - 3600000;
    source.cacheStatus = { status: 'fresh', cachedFiles: 15, pendingFiles: 0, staleFiles: 0, refreshedAt: now - 3600000 };
    source.totals.totalCost = 0;
    source.totals.missingCostEntries = 0;
    source.aggregates.byProvider = [{ provider: 'ollama', totals: { totalCost: 0, missingCostEntries: 0 } }];
    const report = models.nativeUsage(source, 'month', settings, now);
    assert.equal(report.dataFreshness.state, 'current');
    assert.equal(report.dataFreshness.observedAt, new Date(now).toISOString());
    assert.equal(report.confirmedAt, report.checkedAt);
    assert.equal(report.reportComputedAt, new Date(source.updatedAt).toISOString());
    assert.equal(report.totals.cost, 0);
    assert.equal(report.providers[0].cost, 0);
    assert.equal(report.forecast.cost, 0);
    assert(report.rateAssumptions.some(note => note.includes('not provider billing')));
    assert(report.rateAssumptions.some(note => note.includes('electricity cost') && note.includes('unavailable')));
    assert.equal(source.updatedAt, now - 3600000, 'The source report is not rewritten');
    const missingCost = structuredClone(source);
    missingCost.totals.missingCostEntries = 1;
    assert.equal(models.nativeUsage(missingCost, 'month', settings, now).totals.cost, null);
    assert.equal(models.nativeUsage(missingCost, 'month', settings, now).forecast, null);
    delete missingCost.totals.totalCost;
    assert.equal(models.nativeUsage(missingCost, 'month', settings, now).knownCostSubtotal, null);
    const invalid = structuredClone(source);
    invalid.updatedAt = now + 60001;
    assert.throws(() => models.nativeUsage(invalid, 'month', settings, now), /timestamp/);
  });
  await check('native incomplete, stale, unavailable and unconfirmed usage cannot inherit fresh-cache authority', () => {
    for (const change of [
      { cacheStatus: { status: 'stale' } }, { cacheStatus: { status: 'refreshing' } },
      { cacheStatus: { status: 'partial' } }, { cacheStatus: { status: 'unavailable' } },
      { cacheStatus: { status: 'fresh', pendingFiles: 1 } },
      { cacheStatus: { status: 'fresh', staleFiles: 1 } },
      { cacheStatus: { status: 'fresh' }, partial: true },
      { cacheStatus: { status: 'fresh' }, sessions: [{ key: 'fixture', usage: null }] },
      { cacheStatus: { status: 'fresh' }, totals: { totalCost: 0, usageReport: { state: 'unavailable' } } },
    ]) {
      const source = { ...structuredClone(fixtures.usage), ...change };
      const report = models.nativeUsage(source, 'month', settings, now);
      assert.equal(report.partial, true);
      assert.notEqual(report.dataFreshness.state, 'current');
      assert.equal(report.confirmedAt, null);
      assert.equal(report.forecast, null);
      assert.equal(report.budgetState, 'neutral');
      if (change.cacheStatus.status === 'stale') assert.equal(report.dataFreshness.state, 'stale');
      if (change.cacheStatus.status === 'unavailable') assert.equal(report.dataFreshness.state, 'unavailable');
    }
    for (const cacheStatus of [undefined, {}, { status: 'unknown' }]) {
      const source = { ...structuredClone(fixtures.usage), cacheStatus, updatedAt: now - 900000 };
      const report = models.nativeUsage(source, 'month', settings, now);
      assert.equal(report.dataFreshness.state, 'stale');
      assert.equal(report.confirmedAt, null);
      assert.equal(report.forecast, null);
      assert.equal(report.checkedAt, new Date(now).toISOString(), 'A successful read alone does not confirm freshness');
    }
  });
  await check('network validates provenance, groups clients, preserves offline/unknown states and omits private attributes', () => {
    const reads = ['health', 'devices', 'clients', 'networks'].map(fixtures.receipt);
    const value = models.networkSnapshot(reads, now, 900);
    assert.equal(value.deviceGroups.find(group => group.id === 'wired').count, 1);
    assert.equal(value.wan.latencyMs, null);
    assert.equal(value.wan.packetLoss, null);
    assert.equal(value.throughput.downloadMbps, null);
    assert.equal(value.vpns[0].state, 'unknown');
    const wrong = structuredClone(reads); wrong[0].receipt.output.structuredContent.operation = 'clients';
    assert.throws(() => models.networkSnapshot(wrong, now, 900));
    const offline = structuredClone(reads); offline[0].receipt.output.structuredContent.data.subsystems[0].status = 'error';
    assert.equal(models.networkSnapshot(offline, now, 900).wan.state, 'error');
    assert.equal(models.networkSnapshot(reads, now + 3600000, 900).freshness.state, 'stale');
    assert(!JSON.stringify(value).includes('"mac"'));
  });
  await check('vehicle uses explicit typed units, conservative freshness and no commands/location leakage', () => {
    const value = fixtures.snapshots().audi;
    assert.equal(value.batterySoc, 78);
    assert.equal(value.charging, true);
    assert.equal(value.lockState, 'locked');
    assert.deepEqual(value.availableActions, []);
    const json = JSON.stringify(value);
    assert(!json.includes('latitude') && !json.includes('longitude') && !json.includes('FIXTURE_PRIVATE_ATTRIBUTE'));
    const invalid = structuredClone(fixtures.vehicleStates);
    invalid.get(fixtures.vehicleMapping.batterySoc).attributes.unit_of_measurement = 'kWh';
    assert.equal(models.vehicleSnapshot(invalid, fixtures.vehicleMapping, now, 900).batterySoc, null);
    invalid.get(fixtures.vehicleMapping.charging).state = 'off';
    const idle = models.vehicleSnapshot(invalid, fixtures.vehicleMapping, now, 900);
    assert.equal(idle.pluggedIn, true); assert.equal(idle.charging, false);
    const empty = models.vehicleSnapshot(new Map(), {}, now, 900);
    assert.equal(empty.lockState, null); assert.equal(empty.freshness.state, 'unavailable');
    assert.equal(models.vehicleSnapshot(fixtures.vehicleStates, fixtures.vehicleMapping, now + 3600000, 900).freshness.state, 'stale');
    assert.match(empty.setupRequired, /not mapped/);
    const otherUnits = structuredClone(fixtures.vehicleStates);
    otherUnits.get(fixtures.vehicleMapping.estimatedRangeKm).state = '100';
    otherUnits.get(fixtures.vehicleMapping.estimatedRangeKm).attributes.unit_of_measurement = 'mi';
    otherUnits.get(fixtures.vehicleMapping.chargingPowerKw).state = '7400';
    otherUnits.get(fixtures.vehicleMapping.chargingPowerKw).attributes.unit_of_measurement = 'W';
    const converted = models.vehicleSnapshot(otherUnits, fixtures.vehicleMapping, now, 900);
    assert.equal(converted.estimatedRangeKm, 160.9344);
    assert.equal(converted.chargingPowerKw, 7.4);
  });
  await check('vehicle re-reported unchanged fields use source report time without discarding state-update time', () => {
    const states = structuredClone(fixtures.vehicleStates);
    const old = new Date(now - 8 * 3600000).toISOString();
    const reported = new Date(now - 60000).toISOString();
    for (const entity of states.values()) {
      entity.last_updated = old;
      entity.last_reported = reported;
    }
    const snapshot = models.vehicleSnapshot(states, fixtures.vehicleMapping, now, 900);
    assert.equal(snapshot.freshness.state, 'current');
    assert.equal(snapshot.freshness.observedAt, reported);
    assert.equal(snapshot.lastStateUpdated, old);
    assert.equal(snapshot.batterySoc, 78);
    assert.equal(snapshot.lockState, 'locked');
    assert.equal(snapshot.missingFields.includes('cabinTemperature'), true);
    assert(!JSON.stringify(snapshot).includes('FIXTURE_PRIVATE_ATTRIBUTE'));
    assert(snapshot.limitations.some(note => note.includes('nor a widget read proves a new on-vehicle')));
    const oldest = states.get(fixtures.vehicleMapping.lockState);
    oldest.last_reported = new Date(now - 900000).toISOString();
    assert.equal(models.vehicleSnapshot(states, fixtures.vehicleMapping, now, 900).freshness.state, 'stale');
    oldest.last_reported = old;
    assert.equal(models.vehicleSnapshot(states, fixtures.vehicleMapping, now, 900).freshness.observedAt, old);
    oldest.state = 'unavailable';
    assert.equal(models.vehicleSnapshot(states, fixtures.vehicleMapping, now, 900).freshness.state, 'current');
    assert.equal(models.vehicleSnapshot(states, fixtures.vehicleMapping, now, 900).lockState, null);
  });
  await check('invalid or missing vehicle reports fall back conservatively and never stamp reads as telemetry', () => {
    const old = new Date(now - 3600000).toISOString();
    for (const last_reported of [undefined, null, true, now, {}, '', 'invalid', '2026-11-14', '2026-11-14T12:00:00',
      new Date(now + 1).toISOString(), new Date(now + 3600000).toISOString()]) {
      const states = new Map([['sensor.fixture_soc', { state: '78', last_updated: old, last_reported,
        attributes: { unit_of_measurement: '%' } }]]);
      const mapping = { batterySoc: 'sensor.fixture_soc' };
      const snapshot = models.vehicleSnapshot(states, mapping, now, 900);
      assert.equal(snapshot.freshness.state, 'stale');
      assert.equal(snapshot.freshness.observedAt, old);
      states.get(mapping.batterySoc).last_updated = 'invalid';
      const unavailable = models.vehicleSnapshot(states, mapping, now, 900);
      assert.equal(unavailable.freshness.state, 'unavailable');
      assert.equal(unavailable.batterySoc, null);
    }
  });
  await check('vehicle climate attributes preserve units and stale timestamps; unknown charge enums remain null', () => {
    const states = structuredClone(fixtures.vehicleStates);
    const charging = states.get(fixtures.vehicleMapping.charging);
    for (const [state, expected] of [['notReadyForCharging', false], ['readyForCharging', null], ['charging', null], ['unexpected', null], ['unknown', null]]) {
      charging.state = state;
      assert.equal(models.vehicleSnapshot(states, fixtures.vehicleMapping, now, 900).charging, expected);
    }
    const old = new Date(now - 3600000).toISOString();
    states.set('climate.example_car', { state: 'heat', last_updated: old,
      attributes: { temperature: 68, current_temperature: 59, temperature_unit: '\u00b0F' } });
    const mapping = { ...fixtures.vehicleMapping, climateTarget: 'climate.example_car', cabinTemperature: 'climate.example_car' };
    const snapshot = models.vehicleSnapshot(states, mapping, now, 900);
    assert.equal(snapshot.climateTarget, 20);
    assert.equal(snapshot.cabinTemperature, 15);
    assert.equal(snapshot.lastUpdated, old);
    assert.equal(snapshot.freshness.state, 'stale');
    states.get('climate.example_car').attributes.current_temperature = null;
    assert.equal(models.vehicleSnapshot(states, mapping, now, 900).cabinTemperature, null);
    states.get('climate.example_car').attributes.current_temperature = true;
    assert.equal(models.vehicleSnapshot(states, mapping, now, 900).cabinTemperature, null);
    states.get('climate.example_car').attributes.temperature_unit = 'unsupported';
    assert.equal(models.vehicleSnapshot(states, mapping, now, 900).climateTarget, null);
  });
  await check('network projects actual health rates and latency without confusing speed tests, counters or invalid values', async () => {
    const { projectNetwork } = await import('../integrations/openclaw/snfx-unifi/client.mjs');
    const reads = ['health', 'devices', 'clients', 'networks'].map(fixtures.receipt);
    const health = reads[0].receipt.output.structuredContent;
    const input = { meta: { rc: 'ok' }, data: [
      { subsystem: 'wan', status: 'ok', 'rx_bytes-r': 12500000, 'tx_bytes-r': 1250000, latency: 999,
        xput_down: 900, wan_ip: 'PRIVATE', nameservers: ['PRIVATE'] },
      { subsystem: 'www', status: 'ok', latency: 12, speedtest_ping: 88 },
    ] };
    health.data = projectNetwork('health', input);
    const result = models.networkSnapshot(reads, now, 900);
    assert.equal(result.wan.latencyMs, 12, 'Use the www latency measurement, not an unrelated subsystem or old speedtest');
    assert.deepEqual(result.throughput, { downloadMbps: 100, uploadMbps: 10 });
    assert(!JSON.stringify(result).includes('PRIVATE'));
    reads[1].receipt.output.structuredContent.observedAt = new Date(now - 3600000).toISOString();
    assert.equal(models.networkSnapshot(reads, now, 900).freshness.state, 'stale', 'Old inventory cannot inherit fresh health');
    for (const invalid of [-1, null, true, '12', Infinity]) {
      input.data[0]['rx_bytes-r'] = invalid;
      input.data[1].latency = invalid;
      health.data = projectNetwork('health', input);
      const missing = models.networkSnapshot(reads, now, 900);
      assert.equal(missing.throughput.downloadMbps, null);
      assert.equal(missing.wan.latencyMs, null);
    }
    input.data[0]['rx_bytes-r'] = 0; input.data[1].latency = 0;
    health.data = projectNetwork('health', input);
    assert.equal(models.networkSnapshot(reads, now, 900).throughput.downloadMbps, 0);
    assert.equal(models.networkSnapshot(reads, now, 900).wan.latencyMs, 0);
  });
  await check('awareness reuses configured native home energy and security without inventing other domains', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-awareness-source-test-'));
    let security = 'armed home';
    const widgets = createControlWidgets({ dataDir: directory, settings: () => ({ controlWidgets: settings }),
      home: async () => ({ alertSignals: [], security, securityObservedAt: new Date(now).toISOString(),
        measurements: [{ id: 'configured-energy', value: -120, unit: 'W', source_updated_at: new Date(now).toISOString() }] }),
      readVehicle: async () => new Map(), callNative: async () => { throw new Error('offline'); }, onError() {}, now: () => now });
    try {
      const snapshot = await widgets.snapshot('frost-awareness', 'fixture');
      assert.deepEqual(new Set(snapshot.contributingDomains), new Set(['security', 'energy']));
      assert(snapshot.missingDomains.includes('calendar'));
      assert(snapshot.evidence.some(item => item.text.includes('-120 W')));
      security = 'triggered';
      const triggered = await widgets.snapshot('frost-awareness', 'fixture', null, true);
      assert.equal(triggered.overallState, 'critical');
      assert.equal(triggered.briefingLines[0].id, 'home:security');
      security = 'pending';
      assert.equal((await widgets.snapshot('frost-awareness', 'fixture', null, true)).overallState, 'attention');
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  });
  await check('awareness persists evidence, caches without extra queries, refreshes explicitly and isolates owners', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-control-test-'));
    let calls = 0;
    const deps = { dataDir: directory, settings: () => ({ controlWidgets: settings }),
      actions: async () => [], home: async () => { calls++; return { alertSignals: [] }; },
      readVehicle: async () => new Map(), callNative: async () => { throw new Error('offline'); }, onError: () => {}, now: () => now };
    try {
      const widgets = createControlWidgets(deps);
      const a = await widgets.snapshot('frost-awareness', 'fixture-owner');
      assert.equal(a.overallState, 'partial');
      await widgets.snapshot('frost-awareness', 'fixture-owner');
      assert.equal(calls, 1);
      await createControlWidgets(deps).snapshot('frost-awareness', 'fixture-owner');
      assert.equal(calls, 1, 'Durable read must not recollect source data');
      await widgets.snapshot('frost-awareness', 'fixture-owner', null, true);
      assert.equal(calls, 2);
      await widgets.snapshot('frost-awareness', 'second-fixture-owner');
      const files = await fs.readdir(path.join(directory, 'control-widget-awareness'));
      assert.equal(files.length, 2);
      assert(files.every(file => /^[a-f0-9]{64}\.json$/.test(file)));
      const reconfigured = createControlWidgets({ ...deps, settings: () => ({ controlWidgets: { ...settings, staleSeconds: 1800 } }) });
      await reconfigured.snapshot('frost-awareness', 'fixture-owner');
      assert.equal(calls, 4, 'A new source configuration must not reuse the prior durable awareness');
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  });
  await check('awareness withdraws cached household evidence on disable and restores it on enable without losing Network', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-awareness-module-test-'));
    let enabled = true, homeReads = 0, vehicleReads = 0;
    const deps = { dataDir: directory, settings: () => ({ controlWidgets: { ...settings, vehicleMapping: fixtures.vehicleMapping } }), now: () => now,
      homeAutomationEnabled: () => enabled, onError() {},
      home: async () => { homeReads++; return { alertSignals: [], security: 'armed_home', securityObservedAt: new Date(now).toISOString() }; },
      readVehicle: async () => { vehicleReads++; return fixtures.vehicleStates; },
      callNative: async (_method, params) => fixtures.receipt(params.args.operation).receipt,
    };
    try {
      const widgets = createControlWidgets(deps);
      const before = await widgets.snapshot('frost-awareness', 'operator');
      assert(before.contributingDomains.includes('security'));
      assert(before.contributingDomains.includes('vehicle'));
      enabled = false;
      const disabled = await widgets.snapshot('frost-awareness', 'operator');
      assert(!disabled.evidence.some(item => ['home', 'vehicle', 'security', 'energy'].includes(item.domain)));
      assert(disabled.contributingDomains.includes('infrastructure'));
      assert.deepEqual([homeReads, vehicleReads], [1, 1], 'disable must not read household sources');
      const persisted = await createControlWidgets(deps).snapshot('frost-awareness', 'operator');
      assert.deepEqual(persisted.disabledDomains, ['home', 'vehicle', 'security', 'energy']);
      enabled = true;
      const restored = await widgets.snapshot('frost-awareness', 'operator', null, true);
      assert(restored.contributingDomains.includes('vehicle'));
      assert.deepEqual([homeReads, vehicleReads], [2, 1], 'the bounded vehicle cache remains reusable');
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  });
  await check('awareness does not publish an in-flight household read after Home Automation is disabled', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-awareness-transition-test-'));
    let enabled = true, started, release;
    const reading = new Promise(resolve => { started = resolve; });
    const blocked = new Promise(resolve => { release = resolve; });
    const widgets = createControlWidgets({ dataDir: directory, settings: () => ({ controlWidgets: settings }), now: () => now,
      homeAutomationEnabled: () => enabled, onError() {},
      home: async () => { started(); await blocked; return { alertSignals: [], security: 'armed_home', securityObservedAt: new Date(now).toISOString() }; },
      callNative: async (_method, params) => fixtures.receipt(params.args.operation).receipt,
    });
    try {
      const pending = widgets.snapshot('frost-awareness', 'operator');
      await reading;
      enabled = false;
      release();
      await assert.rejects(pending, /Home Automation availability changed/);
      const disabled = await widgets.snapshot('frost-awareness', 'operator');
      assert(disabled.contributingDomains.includes('infrastructure'));
      assert(!disabled.evidence.some(item => item.domain === 'security'));
    } finally { release(); await fs.rm(directory, { recursive: true, force: true }); }
  });
  await check('usage keeps coincident today/week/month caches separate and verifies native date boundaries', async () => {
    const at = Date.parse('2026-06-01T12:00:00Z');
    let calls = 0;
    const widgets = createControlWidgets({ dataDir: '', settings: () => ({ controlWidgets: settings }),
      callNative: async (method, params) => {
        calls++;
        assert.equal(method, 'sessions.usage');
        assert.equal(params.agentScope, 'all');
        return { ...structuredClone(fixtures.usage), startDate: params.startDate, endDate: params.endDate, updatedAt: at };
      }, now: () => at });
    for (const period of ['today', 'week', 'month']) {
      const snapshot = await widgets.snapshot('ai-cost-usage', 'fixture-owner', period);
      assert.equal(snapshot.period, period);
    }
    assert.equal(calls, 3);
    await widgets.snapshot('ai-cost-usage', 'fixture-owner', 'month');
    assert.equal(calls, 3, 'Repeated matching reads share the bounded cache');
  });
  await check('HTTP widget routes enforce enablement, invalid ranges and visibly failed integrations', async () => {
    const express = require('express');
    const app = express();
    app.use(express.json(), (req, res, next) => { req.session = { username: 'fixture' }; next(); });
    app.use(createControlWidgetRouter({ widgets: { snapshot: async () => { throw new Error('offline'); }, config: () => settings },
      enabled: () => ['network'], onError: () => {} }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      assert.equal((await fetch(base + '/audi')).status, 403);
      assert.equal((await fetch(base + '/network?period=bad')).status, 400);
      const failed = await fetch(base + '/network');
      assert.equal(failed.status, 503);
      assert.match(failed.headers.get('cache-control'), /private/);
      assert.match((await failed.json()).error, /unavailable/);
      assert.equal((await fetch(base + '/unknown')).status, 404);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
  await check('visible scenes keep animating without interaction while eco, reduced motion and pause remain static', async () => {
    const source = await fs.readFile(path.join(__dirname, '../public/js/frost/controlWidgetScene.js'), 'utf8');
    const scene = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
    assert.equal(scene.sceneNodes('autonomous-actions', fixtures.snapshots()['autonomous-actions']).length, 10);
    const options = { quality: 'balanced', paused: false, reduced: false, hidden: false, visible: true, idle: false, dirty: false };
    assert.equal(scene.shouldAnimate(options), true);
    for (const override of [{ hidden: true }, { visible: false }, { reduced: true }, { paused: true }, { quality: 'eco' }]) {
      assert.equal(scene.shouldAnimate({ ...options, ...override }), false);
    }
    assert.equal(scene.shouldAnimate({ ...options, quality: 'eco', dirty: true }), true);
    assert.equal(scene.shouldAnimate({ ...options, idle: true }), true, 'A passive visible dashboard must not silently freeze after a minute');
    assert.equal((source.match(/requestAnimationFrame\(/g) || []).length, 1);
    assert.match(source, /renderer\.dispose\(\); renderer\.forceContextLoss\(\)/);
  });
  console.log(`Control widgets: ${checks} focused checks passed.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
