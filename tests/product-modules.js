'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { DEFINITIONS, normalizeSelection, migrateSelection, seedModuleSelection } = require('../lib/productModules');
const { applyCollectorSettings, connectionCollectorConfig } = require('../lib/serviceCollectorSettings');
const { createProductModuleLifecycle } = require('../lib/productModuleLifecycle');
const { routeRequirement, createProductModuleAdmission } = require('../lib/productModuleRoutes');
const { requestModuleDeployment } = require('../lib/productModuleDeployment');
const { atomicJson } = require('../lib/updateSpool');
const { presentationCatalog } = require('../lib/frostPresentation');

function repository(seed) {
  let stored = seed ? structuredClone(seed) : null;
  return {
    async setIfAbsent(_scope, _key, value) { stored ||= structuredClone(value); return structuredClone(stored); },
    async set(_scope, _key, value) { stored = structuredClone(value); return structuredClone(stored); },
    read() { return structuredClone(stored); },
  };
}

async function lifecycleCases() {
  const empty = normalizeSelection({ version: 1, modules: {} });
  assert.ok(Object.entries(empty.modules).every(([id, state]) => id === 'home-automation'
    ? state.installed && state.enabled : !state.installed && !state.enabled));
  assert.throws(() => normalizeSelection({ version: 1, modules: ['media'] }), /Expected module selection/);
  assert.throws(() => normalizeSelection({ version: 1, modules: { typo: {} } }), /Unknown product/);
  assert.throws(() => normalizeSelection({ version: 1, modules: { media: { installed: false, enabled: true } } }), /Invalid installation/);
  assert.throws(() => normalizeSelection({ version: 1, modules: { media: null } }), /Invalid installation/);
  assert.throws(() => normalizeSelection({ version: 1, modules: {}, images: {} }), /Unknown module selection/);
  const evidence = {
    settings: { integrations: { radarrUrl: 'https://media.example.test' } },
    content: { sections: [{ id: 'tubeqr', template: 'builtin', visible: true },
      { id: 'old-architecture', template: 'architecture', visible: false }] },
  };
  const migrated = migrateSelection(evidence);
  assert.equal(migrated.modules.tubeqr.enabled, true);
  assert.equal(migrated.modules.media.enabled, true);
  assert.equal(migrated.modules.architecture.installed, false);
  assert.deepEqual(migrateSelection({ ...evidence, fresh: true }), empty);
  const saved = repository(empty);
  const legacy = repository({ version: 1, modules: { social: { installed: true, enabled: false } } });
  const upgraded = createProductModuleLifecycle({ repository: legacy });
  await upgraded.initialize();
  assert.equal(legacy.read().modules['home-automation'].enabled, true, 'existing DB selection gains the default-on module persistently');
  await upgraded.transition('home-automation', 'disable');
  await upgraded.initialize();
  assert.equal(upgraded.isEnabled('home-automation'), false, 'initialization must preserve an explicit disable');
  assert.deepEqual(await seedModuleSelection(saved, migrated), empty, 'installer seed preserves authoritative existing state');
  const calls = [];
  let failStart = false;
  const lifecycle = createProductModuleLifecycle({
    repository: saved,
    hooks: { social: {
      start() { assert.equal(lifecycle.isEnabled('social'), true); calls.push('start'); if (failStart) throw new Error('start unavailable'); },
      stop() { assert.equal(lifecycle.isEnabled('social'), false); calls.push('stop'); },
    } },
    provision: async (id, action) => { calls.push(`${id}:${action}`); },
  });
  await lifecycle.initialize(evidence);
  assert.deepEqual(saved.read(), empty, 'existing authoritative empty selection must not be remigrated');
  await assert.rejects(lifecycle.transition('social', 'enable'), /Install/);
  await lifecycle.transition('social', 'install');
  assert.deepEqual(lifecycle.get('social'), { installed: true, enabled: false });
  await lifecycle.transition('social', 'enable');
  assert.equal(lifecycle.isEnabled('social'), true);
  await lifecycle.transition('social', 'disable');
  assert.equal(lifecycle.isInstalled('social'), true);
  assert.equal(lifecycle.isEnabled('social'), false);
  assert.deepEqual(calls, ['social:install', 'social:enable', 'start', 'stop', 'social:disable']);
  failStart = true;
  await assert.rejects(lifecycle.transition('social', 'enable'), /start unavailable/);
  assert.equal(saved.read().modules.social.enabled, false);
  assert.equal((await lifecycle.list()).find(item => item.id === 'social').health.status, 'degraded');
  failStart = false;
  await lifecycle.transition('social', 'enable');
  await lifecycle.transition('social', 'uninstall');
  assert.equal(lifecycle.isInstalled('social'), false);
  assert.equal(lifecycle.templateEnabled('social'), false);
  assert.equal(lifecycle.widgetEnabled('curator-galaxy'), false);
  assert.equal(lifecycle.widgetEnabled('agent-curator'), false);
  assert.equal(lifecycle.widgetEnabled('agent-grid'), true, 'native Grid evidence and identity remain Core');
  assert.equal(lifecycle.widgetEnabled('spotify'), true, 'native music is independently owned');
  const native = presentationCatalog(['curator-galaxy', 'routing-flow', 'spotify'], id => lifecycle.widgetEnabled(id));
  assert.equal(native.catalog.some(item => item.id === 'curator-galaxy'), false);
  assert.equal(native.catalog.some(item => item.id === 'routing-flow'), false);
  assert.equal(native.catalog.some(item => item.id === 'spotify'), true);
  assert.equal(native.evidence.infrastructure.tool, 'infrastructure_inspect', 'shared native evidence stays available');
  for (const [moduleId, widgets] of [
    ['social', ['section-metrics']],
    ['media', ['curator-galaxy', 'agent-curator']],
    ['architecture', ['routing-flow', 'graph-explorer', 'infrastructure']],
    ['home-automation', ['audi', 'home-assistant', 'unifi-cameras', 'system-security']],
    ['communication', ['calendar', 'microsoft-todo', 'calls']],
  ]) {
    await lifecycle.transition(moduleId, 'install');
    await lifecycle.transition(moduleId, 'enable');
    const catalogue = () => presentationCatalog([...widgets, 'spotify'], id => lifecycle.widgetEnabled(id)).catalog;
    for (const id of widgets) assert(catalogue().some(item => item.id === id), `${id} is available with its module enabled`);
    await lifecycle.transition(moduleId, 'disable');
    assert.equal(lifecycle.widgetEnabled('agent-nexus'), true, 'Frost front-door brief remains Core');
    if (moduleId === 'home-automation') {
      assert.equal(lifecycle.templateEnabled('heart'), false);
      assert.equal(lifecycle.widgetInstalled('home-assistant'), true, 'settings remain editable while disabled');
      for (const id of ['navigator', 'frost-awareness', 'network', 'agent-pulse', 'agent-hearth', 'camera-preview']) {
        assert.equal(lifecycle.widgetEnabled(id), true, `${id} must not acquire a household dependency`);
      }
    }
    for (const id of widgets) assert(!catalogue().some(item => item.id === id), `${id} is withdrawn when ${moduleId} is disabled`);
    assert(catalogue().some(item => item.id === 'spotify'), 'module withdrawal leaves Core widgets available');
    assert.equal(lifecycle.isInstalled(moduleId), true, 'widget withdrawal does not uninstall the module');
    await lifecycle.transition(moduleId, 'uninstall');
  }
  assert.equal(lifecycle.templateEnabled('command'), true, 'native boards are Core');
  assert.match(lifecycle.compositionError({ sections: [{ id: 'new-grid', template: 'architecture' }] }), /Install Architecture/);
  assert.equal(lifecycle.compositionError({ sections: [{ id: 'old-grid', template: 'architecture', title: 'Retained data' }] },
    { sections: [{ id: 'old-grid', template: 'architecture' }] }), null, 'withdrawal must not delete retained editor data');
  const startup = createProductModuleLifecycle({
    repository: repository(normalizeSelection({ version: 1, modules: {
      social: { installed: true, enabled: true }, tubeqr: { installed: true, enabled: true },
    } })),
    hooks: { tubeqr: { start() { throw new Error('tools unavailable'); }, stop() {} },
      social: { start() { calls.push('social-after-failed-tubeqr'); } } },
  });
  await startup.initialize({ fresh: true });
  await assert.rejects(startup.startEnabled(), /tools unavailable/);
  assert.equal(startup.isEnabled('tubeqr'), false);
  assert.equal(startup.snapshot().modules.tubeqr.enabled, true, 'startup failure preserves selected intent while denying activity');
  assert.ok(calls.includes('social-after-failed-tubeqr'), 'one startup failure must not skip other selected modules');
  return lifecycle;
}

async function reconciliationCases() {
  const calls = [];
  const saved = repository(normalizeSelection({ version: 1, modules: { media: { installed: true, enabled: true } } }));
  const persist = saved.set;
  saved.set = async (...args) => { calls.push('persist:' + args[2].modules.media.enabled); return persist(...args); };
  let release, failHandshake = false;
  const lifecycle = createProductModuleLifecycle({
    repository: saved,
    hooks: { media: {
      beforeTransition() { calls.push('marker:disable'); },
      stop() { calls.push('stop'); },
      reconcile: async () => { calls.push('handshake'); if (failHandshake) throw new Error('Worker echo missing'); await new Promise(resolve => { release = resolve; }); },
    } },
  });
  await lifecycle.initialize();
  const first = lifecycle.reconcile('media');
  const second = lifecycle.reconcile('media');
  assert.equal(first, second, 'concurrent request reconciliations share one handshake');
  await new Promise(resolve => setImmediate(resolve));
  const disabled = lifecycle.transition('media', 'disable');
  release();
  await first;
  await disabled;
  assert.deepEqual(calls, ['handshake', 'marker:disable', 'persist:false', 'stop']);
  await lifecycle.reconcile('media');
  assert.equal(calls.filter(call => call === 'handshake').length, 1, 'disabled selection cannot re-arm a restarted operator');
  await lifecycle.transition('media', 'enable');
  failHandshake = true;
  const response = { status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
  let admitted = false;
  await createProductModuleAdmission(lifecycle, {
    reconcileEnabled: () => lifecycle.reconcile('media'), logError() {},
  })({ path: '/api/curator/processing/status', method: 'GET' }, response, () => { admitted = true; });
  assert.equal(admitted, false);
  assert.equal(response.code, 503);
  assert.equal(lifecycle.isEnabled('media'), false, 'an unconfirmed lifecycle echo cannot admit activity');
  assert.equal(saved.read().modules.media.enabled, true, 'request reconciliation does not invent a persisted operator flag');

  let stopped = false;
  const failing = createProductModuleLifecycle({
    repository: { ...repository(normalizeSelection({ version: 1, modules: { social: { installed: true, enabled: true } } })),
      async set() { throw new Error('PostgreSQL unavailable'); } },
    hooks: { social: { start() { throw new Error('Activation failed'); }, stop() { stopped = true; } } },
  });
  await failing.initialize();
  await assert.rejects(failing.startEnabled(), error =>
    error.message === 'social: Activation failed', 'startup health never attempts to persist a disable');
  assert.equal(stopped, true, 'startup failure still cleans up partly-started work');
  assert.equal(failing.isEnabled('social'), false, 'startup failure cannot admit a partly-started module');
  assert.equal(failing.snapshot().modules.social.enabled, true);

  let withdrawalStopped = false, rearmed = false;
  const withdrawal = createProductModuleLifecycle({
    repository: { ...repository(normalizeSelection({ version: 1, modules: { media: { installed: true, enabled: true } } })),
      async set() { throw new Error('PostgreSQL unavailable'); } },
    hooks: { media: { stop() { withdrawalStopped = true; }, reconcile() { rearmed = true; } } },
  });
  await withdrawal.initialize();
  await assert.rejects(withdrawal.transition('media', 'disable'), /PostgreSQL unavailable/);
  assert.equal(withdrawalStopped, true, 'failed withdrawal persistence still stops active work');
  assert.equal(withdrawal.isEnabled('media'), false);
  assert.equal(withdrawal.snapshot().modules.media.enabled, true, 'failed persistence cannot fabricate a DB selection change');
  await assert.rejects(withdrawal.reconcile('media'), /Retry the failed/);
  assert.equal(rearmed, false, 'status refresh cannot re-arm a failed explicit withdrawal');

  const selected = repository(normalizeSelection({ version: 1, modules: {
    media: { installed: true, enabled: true },
  } }));
  let unavailable = true, starts = 0, stops = 0;
  const hooks = { media: {
    start() { starts++; if (unavailable) throw new Error('Worker unavailable at startup'); },
    stop() { stops++; },
    reconcile() { throw new Error('Reconciliation must not bypass failed startup'); },
  } };
  const recovering = createProductModuleLifecycle({ repository: selected, hooks });
  await recovering.initialize();
  await assert.rejects(recovering.startEnabled(), /Worker unavailable at startup/);
  assert.equal(stops, 1);
  assert.equal(selected.read().modules.media.enabled, true);
  assert.equal(recovering.isEnabled('media'), false);
  await assert.rejects(recovering.reconcile('media'), /Retry the failed/);
  unavailable = false;
  const restarted = createProductModuleLifecycle({ repository: selected, hooks });
  await restarted.initialize();
  await restarted.startEnabled();
  assert.equal(restarted.isEnabled('media'), true, 'a healthy restart recovers the saved enabled selection');
  await recovering.transition('media', 'enable');
  assert.equal(recovering.isEnabled('media'), true, 'explicit activation retry also recovers degraded startup');
  await recovering.transition('media', 'disable');
  const disabledRestart = createProductModuleLifecycle({ repository: selected, hooks });
  await disabledRestart.initialize();
  const before = starts;
  await disabledRestart.startEnabled();
  assert.equal(starts, before, 'a later restart never re-enables an explicit disable');
  assert.equal(disabledRestart.isEnabled('media'), false);
}

function collectorSettingsCases() {
  const current = { sabnzbdMonitoringEnabled: true,
    connectionMonitoring: { enabled: true, groupIds: ['media'], intervalMs: 45000 } };
  assert.equal(applyCollectorSettings(current, {}).sabnzbdMonitoringEnabled, true);
  assert.deepEqual(applyCollectorSettings(current, { connectionMonitoring: { enabled: false } }).connectionMonitoring.groupIds, ['media']);
  assert.throws(() => applyCollectorSettings({}, { sabnzbdMonitoringEnabled: 'true' }), /boolean/);
  assert.throws(() => applyCollectorSettings({}, { connectionMonitoring: { bearerToken: 'not-a-setting' } }), /Invalid connection/);
  assert.throws(() => applyCollectorSettings({}, { connectionMonitoring: { intervalMs: 14999 } }), /interval/);
  assert.throws(() => applyCollectorSettings({}, { connectionMonitoring: { enabled: true, groupIds: ['whatsapp'] } }), /multiplexing/);
  const integrations = applyCollectorSettings({
    mcpServers: [{ id: 'whatsapp', url: 'https://proxy.example.test/mcp', enabled: false }],
  }, { connectionMonitoring: { enabled: true, groupIds: ['whatsapp'], whatsappMultiplexed: true, signalEnabled: true } });
  const result = connectionCollectorConfig(integrations, { SIGNAL_API_URL: 'https://signal.example.test', SIGNAL_API_TOKEN: 'private' });
  assert.equal(integrations.connectionMonitoring.sourceKind, 'direct', 'existing selections never auto-select a hub');
  assert.deepEqual(result.groups, [{ id: 'whatsapp', url: 'https://proxy.example.test/mcp', multiplexed: true }]);
  assert.equal(integrations.mcpServers[0].enabled, false, 'independent monitoring never grants chat tool delivery');
  assert.equal(result.signal.bearerToken, 'private');
  assert.equal(Object.hasOwn(integrations.connectionMonitoring, 'bearerToken'), false);
  assert.throws(() => connectionCollectorConfig(integrations, {}), /private SIGNAL_API_URL/);
  integrations.mcpBearerTokens = JSON.stringify({ whatsapp: {
    url: integrations.mcpServers[0].url, token: 'fixture-token',
  } });
  assert.equal(connectionCollectorConfig(integrations, { SIGNAL_API_URL: 'https://signal.example.test' })
    .groups[0].bearerToken, 'fixture-token', 'monitoring uses the URL-bound authoritative MCP credential');
  integrations.mcpServers[0].url = 'https://replacement.example.test/mcp';
  assert.equal(Object.hasOwn(connectionCollectorConfig(integrations, { SIGNAL_API_URL: 'https://signal.example.test' })
    .groups[0], 'bearerToken'), false, 'a replacement endpoint must not receive the previous endpoint credential');
  const hub = applyCollectorSettings({
    mcpServers: [{ id: 'selected-hub', url: 'https://hub.example.test/mcp', enabled: true }],
    mcpBearerTokens: JSON.stringify({ 'selected-hub': { url: 'https://hub.example.test/mcp', token: 'fixture-token' } }),
  }, { connectionMonitoring: { enabled: true, sourceKind: 'hub', sourceServerId: 'selected-hub',
    groupIds: ['llama', 'postgres', 'signal', 'whatsapp'] } });
  assert.deepEqual(connectionCollectorConfig(hub, {}).groups, ['llama', 'postgres', 'signal', 'whatsapp'].map(id => ({
    id, sourceKind: 'hub', url: 'https://hub.example.test/mcp', bearerToken: 'fixture-token',
  })));
  assert.equal(applyCollectorSettings(hub, { connectionMonitoring: { intervalMs: 60000 } })
    .connectionMonitoring.sourceServerId, 'selected-hub', 'partial saves preserve the explicit mapping');
  const retained = applyCollectorSettings({
    ...hub, connectionMonitoring: { enabled: true, groupIds: ['llama', 'postgres', 'signal', 'whatsapp'],
      intervalMs: 45000, host: 'selected-label', signalEnabled: true, whatsappMultiplexed: true },
  }, { connectionMonitoring: { sourceKind: 'hub', sourceServerId: 'selected-hub' } });
  const retainedConfig = connectionCollectorConfig(retained, {
    SIGNAL_API_URL: 'https://signal.example.test', SIGNAL_API_TOKEN: 'fixture-signal-token',
  });
  assert.equal(retainedConfig.intervalMs, 45000);
  assert.equal(retainedConfig.host, 'selected-label');
  assert.deepEqual(retainedConfig.signal, { url: 'https://signal.example.test', bearerToken: 'fixture-signal-token' });
  assert.equal(retained.connectionMonitoring.whatsappMultiplexed, true);
  for (const change of [
    value => { value.mcpServers[0].enabled = false; },
    value => { value.mcpServers.push({ ...value.mcpServers[0] }); },
    value => { value.mcpServers[0].url = 'https://replacement.example.test/mcp'; },
    value => { delete value.mcpBearerTokens; },
    value => { value.connectionMonitoring.sourceServerId = 'missing'; },
    value => { value.mcpServers[0].url = 'https://hub.example.test/servers/whatsapp/mcp';
      value.mcpBearerTokens = JSON.stringify({ 'selected-hub': { url: value.mcpServers[0].url, token: 'fixture-token' } }); },
  ]) {
    const value = structuredClone(hub);
    change(value);
    assert.throws(() => connectionCollectorConfig(value, {}), { code: 'COLLECTOR_INVALID_INPUT' });
  }
  for (const value of [
    { sourceKind: 'automatic' }, { sourceKind: 'hub', groupIds: ['llama'] },
    { sourceKind: 'hub', sourceServerId: 'selected-hub', groupIds: [] },
    { sourceKind: 'hub', sourceServerId: 'selected-hub', groupIds: ['llama', 'llama'] },
  ]) assert.throws(() => applyCollectorSettings({}, { connectionMonitoring: value }),
    { code: 'COLLECTOR_INVALID_INPUT' });
}

async function installedSchemaCases() {
  let schemas = 0, starts = 0;
  const lifecycle = createProductModuleLifecycle({
    repository: repository(),
    hooks: { social: { install() { schemas++; }, start() { starts++; } } },
  });
  await lifecycle.initialize({ fresh: true });
  await lifecycle.startEnabled();
  assert.equal(schemas, 0, 'fresh uninstalled modules do not prepare product persistence');
  await lifecycle.transition('social', 'install');
  assert.equal(schemas, 1, 'installation prepares configuration tables even when disabled');
  assert.equal(starts, 0);
  await lifecycle.startEnabled();
  assert.equal(starts, 0, 'seeded installed/disabled modules cannot start workers');

  const filename = path.join(__dirname, '..', 'social', 'index.js');
  const calls = [];
  const context = {
    module: { exports: {} }, console,
    require(name) {
      if (name === './router') return {
        router: {}, loadSocialSettings: () => ({ postgres: {} }), configureReaderRefreshStatus() {},
      };
      if (name === './db') return {
        getPool: () => ({ connect: async () => ({ query: async () => calls.push('probe'), release: () => calls.push('release') }) }),
        migrate: async () => calls.push('schema'),
      };
      if (name === './queue') return { setActivityGuard() {}, startWorker: () => calls.push('worker') };
      if (name === './readerRefresh') return { startReaderRefresh: () => calls.push('reader-worker') };
      if (name === './reconcile') return {};
      if (name === './ws') return { init: () => calls.push('listener') };
      throw new Error('Unexpected install dependency: ' + name);
    },
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  await context.module.exports.install();
  await context.module.exports.install();
  assert.deepEqual(calls, ['probe', 'release', 'schema'], 'Social install is bounded/idempotent with no worker/listener launch');
}

async function mediaHookCases() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const marker = source.match(/^function setKometaModuleMarker\([^]*?^}/m)?.[0];
  const activity = source.match(/^async function setMediaModuleActivity\([^]*?^}/m)?.[0];
  const hooks = source.match(/^    media: \{[^]*?^      reconcile:[^]*?^    },/m)?.[0];
  assert.ok(marker && activity && hooks, 'exercise the shipped Media transport and collector stop ownership');
  const events = [];
  let echo = true, completeSab;
  const context = {
    path, crypto: require('node:crypto'), AbortSignal,
    KOMETA_JOB_DIR: 'fixture-jobs', KOMETA_CONFIG_FILE: 'fixture-config',
    fs: { existsSync: () => true, mkdirSync() {},
      writeFileSync() { events.push('marker:disable'); }, unlinkSync() { events.push('marker:enable'); } },
    mediaProcessingIntegrations: () => ({ mediaWorkerUrl: 'https://worker.example.test', mediaWorkerToken: 'private' }),
    mediaProcessing: { request: async (_config, endpoint, options) => {
      assert.equal(endpoint, '/lifecycle');
      assert.equal(options.method, 'POST');
      assert.deepEqual(Object.keys(options.body), ['enabled']);
      assert.match(options.owner, /^[a-f0-9]{64}$/);
      events.push('worker:' + options.body.enabled);
      return { enabled: echo };
    } },
    sabCollector: { stop: () => new Promise(resolve => { completeSab = () => { events.push('sab:stopped'); resolve(); }; }) },
    connectionCollector: { async stop() { events.push('connections:stopped'); }, start() { events.push('connections:core-start'); } },
    connectionMonitoringEnabled: () => true, syncServiceCollectors: async () => {},
  };
  vm.createContext(context);
  vm.runInContext(marker + '\n' + activity + `\nconst hooks={${hooks}};`, context);
  await context.setMediaModuleActivity(true);
  assert.deepEqual(events, ['worker:true', 'marker:enable'], 'Kometa admission opens only after a confirmed worker echo');
  events.length = 0;
  echo = false;
  await assert.rejects(context.setMediaModuleActivity(true), /not confirmed/);
  assert.deepEqual(events, ['worker:true'], 'an invalid echo never opens Kometa dispatch');
  events.length = 0;
  const stopped = vm.runInContext('hooks.media.stop()', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, [], 'Media disable awaits SAB abort/settlement before proceeding');
  completeSab();
  await stopped;
  assert.deepEqual(events, ['sab:stopped', 'connections:stopped', 'marker:disable', 'worker:false', 'connections:core-start']);
}

async function mediaStartupCases() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const activity = source.match(/^async function setMediaModuleActivity\([^]*?^}/m)?.[0];
  const hooks = source.match(/^    media: \{[^]*?^      reconcile:[^]*?^    },/m)?.[0];
  assert.ok(activity && hooks);
  const filename = path.join(__dirname, '..', 'lib', 'mediaProcessing.js');
  const integrations = { mediaWorkerUrl: 'https://worker.example.test', mediaWorkerToken: 'b'.repeat(64) };
  const inventory = { jobs: [{ id: 'a'.repeat(32), operation: 'sync', status: 'review', originalPreserved: true }],
    capabilities: { profile: 'cpu', operations: ['sync'], cpuTranscription: false } };
  const connectionError = () => Object.assign(new TypeError('private URL and token must not appear in diagnostics'),
    { cause: Object.assign(new Error('private connection diagnostics'), { code: 'ECONNREFUSED' }) });
  async function scenario(read, write = async enabled => ({ enabled }), timeoutMs = 1000) {
    const events = [];
    let reads = 0;
    const transport = {
      require: createRequire(filename), module: { exports: {} }, Buffer, AbortSignal, setTimeout,
      fetch: async (url, options) => {
        assert.equal(options.redirect, 'error');
        assert.equal(options.headers.Authorization, 'Bearer ' + integrations.mediaWorkerToken);
        assert.match(options.headers['X-Media-Owner'], /^[a-f0-9]{64}$/);
        if (url.endsWith('/jobs')) {
          assert.equal(options.method, 'GET');
          assert.equal(options.body, undefined);
          events.push('read');
          return read(++reads, options.signal);
        }
        assert.equal(url, integrations.mediaWorkerUrl + '/lifecycle');
        assert.equal(options.method, 'POST');
        assert.equal(options.headers['X-Media-Confirm'], 'true');
        const body = JSON.parse(options.body);
        assert.deepEqual(Object.keys(body), ['enabled']);
        events.push('post:' + body.enabled);
        return new Response(JSON.stringify(await write(body.enabled)));
      },
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), transport, { filename });
    const processing = transport.module.exports;
    const context = {
      crypto: require('node:crypto'), AbortSignal,
      mediaProcessingIntegrations: () => integrations,
      mediaProcessing: { ...processing, waitForWorkerStartup: (config, owner) =>
        processing.waitForWorkerStartup(config, owner, { timeoutMs, intervalMs: 1 }) },
      setKometaModuleMarker: enabled => events.push('marker:' + enabled),
      syncServiceCollectors: async () => events.push('collectors'),
      sabCollector: { async stop() {} }, connectionCollector: { async stop() {}, start() {} },
      connectionMonitoringEnabled: () => false,
    };
    vm.createContext(context);
    vm.runInContext(activity + `\nconst hooks={${hooks}};`, context);
    const saved = repository(normalizeSelection({ version: 1, modules: {
      media: { installed: true, enabled: true }, social: { installed: true, enabled: true },
    } }));
    const lifecycle = createProductModuleLifecycle({
      repository: saved, hooks: { ...vm.runInContext('hooks', context),
        social: { start: () => events.push('social') } },
    });
    await lifecycle.initialize();
    return { events, processing, lifecycle, saved, context };
  }
  const ready = () => new Response(JSON.stringify(inventory));
  let workerReady = false;
  const delayed = await scenario(async attempt => {
    if (attempt <= 2) throw connectionError();
    workerReady = true;
    return ready();
  }, async enabled => {
    if (enabled && !workerReady) throw connectionError();
    return { enabled };
  });
  await delayed.lifecycle.startEnabled();
  assert.deepEqual(delayed.events, ['social', 'read', 'read', 'read', 'post:true', 'marker:true', 'collectors']);
  assert.equal(delayed.saved.read().modules.media.enabled, true, 'delayed worker readiness must not disable saved Media');
  assert.equal(delayed.saved.read().modules.social.enabled, true, 'other selected modules retain normal startup');
  delayed.events.length = 0;
  await delayed.lifecycle.reconcile('media');
  assert.deepEqual(delayed.events, ['post:true', 'marker:true'], 'reconciliation is not a startup readiness retry');
  delayed.events.length = 0;
  await delayed.context.setMediaModuleActivity(true);
  assert.deepEqual(delayed.events, ['post:true', 'marker:true'], 'non-startup activation remains single-shot');

  const deadline = await scenario(async (_attempt, signal) => new Promise((_resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const timer = setTimeout(() => reject(new Error('Fixture transport was not aborted')), 1200);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  }), undefined, 40);
  const started = Date.now();
  await assert.rejects(deadline.lifecycle.startEnabled(), /startup readiness deadline exceeded/);
  assert.ok(Date.now() - started < 1000, 'a hung read must be aborted within the finite startup budget');
  assert.equal(deadline.saved.read().modules.media.enabled, true, 'worker timeout must not rewrite operator intent');
  assert.equal(deadline.lifecycle.isEnabled('media'), false, 'failed startup still blocks all Media admission');
  const degraded = (await deadline.lifecycle.list()).find(item => item.id === 'media');
  assert.equal(degraded.state, 'enabled');
  assert.equal(degraded.health.status, 'degraded');
  assert.match(degraded.health.error, /startup readiness deadline exceeded/);
  assert.equal(deadline.saved.read().modules.social.enabled, true);
  assert.equal(deadline.events.includes('post:true'), false, 'no enable write before readiness');
  assert.equal(deadline.events.filter(event => event === 'post:false').length, 1, 'existing failure cleanup remains intact');

  for (const response of [
    () => new Response('{"error":"denied"}', { status: 401 }),
    () => new Response('<html>not worker evidence</html>'),
    () => new Response('{}'),
  ]) {
    const invalid = await scenario(response);
    await assert.rejects(invalid.lifecycle.startEnabled(), /denied|invalid evidence|Invalid media job inventory/);
    assert.equal(invalid.events.filter(event => event === 'read').length, 1, 'auth/schema failures are not readiness retries');
    assert.equal(invalid.events.includes('post:true'), false);
    assert.equal(invalid.saved.read().modules.media.enabled, true);
    assert.equal(invalid.lifecycle.isEnabled('media'), false);
  }
  for (const write of [
    async enabled => { if (enabled) throw connectionError(); return { enabled }; },
    async enabled => ({ enabled: enabled ? false : enabled }),
    async enabled => enabled ? undefined : { enabled },
  ]) {
    const uncertain = await scenario(ready, write);
    await assert.rejects(uncertain.lifecycle.startEnabled(), /not confirmed|invalid evidence|no evidence/);
    assert.equal(uncertain.events.filter(event => event === 'post:true').length, 1,
      'uncertain or mismatched lifecycle writes must never be replayed');
    assert.equal(uncertain.events.includes('marker:true'), false);
    assert.equal(uncertain.saved.read().modules.media.enabled, true);
    assert.equal(uncertain.lifecycle.isEnabled('media'), false);
  }
  let canceled = 0;
  const interrupted = await scenario(attempt => attempt === 1 ? {
    ok: true, body: { getReader: () => ({
      read: async () => { throw connectionError(); },
      cancel: async () => { canceled++; },
    }) },
  } : ready());
  await interrupted.lifecycle.startEnabled();
  assert.equal(canceled, 1, 'interrupted read evidence is cleaned up before retrying');
  assert.equal(interrupted.events.filter(event => event === 'read').length, 2);
  assert.equal(interrupted.events.filter(event => event === 'post:true').length, 1);
  for (const status of [401, 403]) {
    let deniedCleanup = 0;
    const denied = await scenario(() => ({
      ok: false, status, body: { getReader: () => ({
        read: async () => { throw connectionError(); },
        cancel: async () => { deniedCleanup++; },
      }) },
    }));
    await assert.rejects(denied.lifecycle.startEnabled(), /body: ECONNREFUSED/);
    assert.equal(denied.events.filter(event => event === 'read').length, 1,
      `HTTP ${status} must not become retryable when its body is interrupted`);
    assert.equal(deniedCleanup, 1, 'rejected HTTP evidence still settles body cleanup');
    assert.equal(denied.events.includes('post:true'), false);
    assert.equal(denied.saved.read().modules.media.enabled, true);
    assert.equal(denied.lifecycle.isEnabled('media'), false);
    const hung = await scenario((_attempt, signal) => ({
      ok: false, status, body: { getReader: () => ({
        read: () => new Promise((_resolve, reject) => {
          if (signal.aborted) { reject(signal.reason); return; }
          const timer = setTimeout(() => reject(new Error('Fixture body was not aborted')), 1200);
          signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
        }),
        cancel: async () => { deniedCleanup++; },
      }) },
    }), undefined, 40);
    await assert.rejects(hung.lifecycle.startEnabled(), error =>
      /body: TimeoutError/.test(error.message) && !/startup readiness deadline exceeded/.test(error.message));
    assert.equal(hung.events.filter(event => event === 'read').length, 1, 'hung rejected HTTP body never re-enters readiness');
    assert.equal(deniedCleanup, 2);
    assert.equal(hung.events.includes('post:true'), false);
  }
  const cleanup = await scenario(() => ({
    ok: true, body: { getReader: () => ({
      read: async () => ({ done: true }),
      cancel: async () => { throw connectionError(); },
    }) },
  }));
  await assert.rejects(cleanup.lifecycle.startEnabled(), /cleanup: ECONNREFUSED/);
  assert.equal(cleanup.events.filter(event => event === 'read').length, 1, 'unconfirmed cleanup is never swallowed by retrying');
  assert.equal(cleanup.events.includes('post:true'), false);
  const diagnostic = await scenario(async () => { throw connectionError(); }, undefined, 40);
  let error;
  try {
    await diagnostic.processing.waitForWorkerStartup(integrations, 'c'.repeat(64), { timeoutMs: 40, intervalMs: 1 });
  } catch (caught) { error = caught; }
  assert.ok(error, 'the permanent refusal control must fail');
  assert.match(error.message, /request: ECONNREFUSED/);
  assert.equal(error.message.includes('private'), false, 'bounded diagnostics must not expose raw transport messages');
  assert.equal(error.cause.cause.cause.code, 'ECONNREFUSED', 'retain underlying cause without publishing it');
}

function admissionCases(lifecycle) {
  const policy = (path, method = 'GET', body) => routeRequirement({ path, method, body });
  assert.deepEqual(policy('/tubeqr/api/qr/generate', 'POST'), { id: 'tubeqr' });
  assert.deepEqual(policy('/apps/tubeqr/index.html'), { id: 'tubeqr' });
  assert.deepEqual(policy('/api/curator/processing/review', 'POST', { action: 'cancel' }), { id: 'media', installedOnly: true });
  assert.equal(policy('/api/curator/processing/review', 'POST', { action: 'accept' }).installedOnly, false);
  assert.equal(policy('/api/curator/processing/batches/action', 'POST', { action: 'resume' }).installedOnly, false);
  assert.equal(policy('/api/curator/overview').installedOnly, false, 'disabled modules cannot keep provider polling active');
  assert.equal(policy('/api/curator/processing/history').installedOnly, true, 'disabled modules retain inspection and cancellation');
  assert.equal(policy('/api/curator/processing/history/action', 'POST', { action: 'clear-finished' }).installedOnly, true,
    'Disabled Media retains explicit history cleanup without enabling processing');
  assert.equal(policy('/api/architecture/topology').id, 'architecture');
  assert.equal(policy('/api/architecture/llama'), null);
  assert.equal(policy('/api/admin/architecture/bindings/unifi'), null);
  assert.equal(policy('/api/frost/media/execute', 'POST'), null, 'native music must remain independent of library Media');
  for (const path of ['/api/frost/widgets/home-assistant', '/api/frost/widgets/control/audi',
    '/api/frost/cameras/view', '/api/frost/cameras/streams/fixture']) {
    assert.deepEqual(policy(path), { id: 'home-automation' });
    const response = { status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
    createProductModuleAdmission(lifecycle)({ path, method: 'GET' }, response, () => assert.fail('uninstalled Home admitted'));
    assert.equal(response.code, 404);
  }
  for (const path of ['/api/frost/widgets/data', '/api/frost/widgets/control/network',
    '/api/frost/widgets/control/frost-awareness', '/api/frost/navigator', '/api/admin/architecture/bindings/unifi']) {
    assert.equal(policy(path), null, `${path} remains independent`);
  }
  let next = false;
  const response = { status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
  createProductModuleAdmission(lifecycle)({ path: '/tubeqr/api/video/download/start', method: 'POST' }, response, () => { next = true; });
  assert.equal(next, false);
  assert.equal(response.code, 404);
  assert.equal(response.value.code, 'MODULE_NOT_INSTALLED');
}

async function moduleUiCases() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin.js'), 'utf8');
  const body = source.match(/^  async function loadProductModules\([^]*?^  \}/m)?.[0];
  const healthHelper = source.match(/^  function moduleHealthPresentation\([^]*?^  \}/m)?.[0];
  const iconHelper = source.match(/^  function moduleControlIcon\([^]*?^  \}/m)?.[0];
  assert.ok(body, 'test the shipped Admin module controls');
  class Element {
    constructor(tagName) {
      this.tagName = tagName;
      this.children = []; this.dataset = {}; this.listeners = {}; this.attributes = {};
      this.classList = { toggle() {} };
    }
    append(...children) { this.children.push(...children); }
    appendChild(child) { this.append(child); }
    prepend(child) { this.children.unshift(child); }
    replaceChildren() { this.children = []; }
    addEventListener(name, callback) { this.listeners[name] = callback; }
    setAttribute(name, value) { this.attributes[name] = value; }
    getAttribute(name) { return this.attributes[name]; }
  }
  const nodes = new Map();
  const node = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
  const lifecycle = createProductModuleLifecycle({ repository: repository() });
  await lifecycle.initialize({ fresh: true });
  const requests = [];
  let failRequest = false, contentLoads = 0, viewModules = null;
  const context = {
    document: { getElementById: node, createElement: tag => new Element(tag),
      createElementNS: (_namespace, tag) => new Element(tag), querySelectorAll: () => [] },
    window: { confirm: () => true }, headers: () => ({ 'X-CSRF-Token': 'fixture' }),
    loadContent: async () => { contentLoads++; },
    loadWidgets: async () => {},
    fetch: async (url, init) => {
      if (init.method === 'POST') {
        requests.push({ url, body: init.body });
        if (failRequest) return { ok: false, json: async () => ({ error: 'Provisioning UNKNOWN; inspect request' }) };
        const [, id, action] = url.match(/\/modules\/([^/]+)\/([^/]+)$/);
        await lifecycle.transition(id, action);
        return { ok: true, json: async () => ({ dataPreserved: true }) };
      }
      return { ok: true, json: async () => ({ modules: viewModules || await lifecycle.list(), selection: lifecycle.snapshot() }) };
    },
  };
  vm.createContext(context);
  vm.runInContext(`let productModuleStates={},productModuleDefinitions=[],csrfToken='fixture';
    function moduleInstalled(id) { return productModuleStates[id]?.installed === true; }
    ${healthHelper}\n${iconHelper}\n${body}`, context);
  const descendants = element => element.children.flatMap(child => [child, ...descendants(child)]);
  const button = action => descendants(node('modules-list').children[0])
    .find(child => child.getAttribute('aria-label') === `${action} TinyTubeQR`);
  await context.loadProductModules();
  assert.equal(node('modules-list').children.length, DEFINITIONS.length);
  assert(node('modules-list').children.every(card => card.tagName === 'article'));
  assert.equal(new Set(node('modules-list').children.map(card =>
    descendants(card).find(child => child.tagName === 'img').src)).size, DEFINITIONS.length, 'each module has distinct dimensional artwork');
  assert.equal(button('Install').children[0].tagName, 'svg', 'lifecycle buttons are graphical with accessible names');
  await button('Install').listeners.click();
  assert.equal(lifecycle.isEnabled('tubeqr'), false, 'install is not implicit enable');
  assert.equal(button('Configure').href, '#layout');
  await button('Enable').listeners.click();
  assert.equal(lifecycle.isEnabled('tubeqr'), true);
  await button('Disable').listeners.click();
  assert.equal(lifecycle.isInstalled('tubeqr'), true);
  await button('Uninstall').listeners.click();
  assert.equal(lifecycle.isInstalled('tubeqr'), false);
  assert.equal(contentLoads, 4, 'successful actions refresh retained editor composition');
  assert.deepEqual(requests.map(request => request.url.split('/').pop()), ['install', 'enable', 'disable', 'uninstall']);
  assert.ok(requests.every(request => request.body === '{}'), 'Admin never supplies provisioning commands or images');
  failRequest = true;
  await button('Install').listeners.click();
  assert.match(node('modules-status').textContent, /UNKNOWN/);
  assert.equal(lifecycle.isInstalled('tubeqr'), false, 'a failed receipt must not produce installed UI state');
  viewModules = (await lifecycle.list()).map((module, index) => ({ ...module, installed: true, enabled: true,
    health: [{ status: 'ready' }, { status: 'unverified', description: 'Account access has not been verified.' },
      { status: 'degraded', error: 'Worker not confirmed' },
      { status: 'down' }][index] || { status: 'unverified' } }));
  await context.loadProductModules();
  const indicators = node('modules-list').children.map(card =>
    descendants(card).find(child => child.className === 'snfx-status-indicator module-health-icon'));
  assert.deepEqual(indicators.map(icon => icon.dataset.statusState),
    ['live', 'unknown', 'degraded', 'down', ...DEFINITIONS.slice(4).map(() => 'unknown')]);
  assert.deepEqual(indicators.map(icon => icon.dataset.statusAnimated), DEFINITIONS.map((_, index) => String(index === 0)),
    'unknown or unverified health must not animate as a verified live check');
  assert.equal(descendants(node('modules-list').children[1])
    .find(child => child.className === 'module-health-description').textContent, 'Account access has not been verified.',
  'an unverified result explains the missing evidence, not just a generic status');
  assert.equal(context.moduleHealthPresentation({ installed: true, enabled: false, health: { status: 'ready' } }).state, 'disabled');
  assert.equal(context.moduleHealthPresentation({ installed: true, enabled: false,
    health: { status: 'degraded', missing: ['provider'] } }).state, 'disabled',
  'intentionally disabled modules do not appear broken merely because configuration is incomplete');
  assert.equal(context.moduleHealthPresentation({ installed: true, enabled: false,
    health: { status: 'degraded', error: 'Stop failed' } }).state, 'degraded',
  'an actual lifecycle failure remains visible even when the module was disabled');
  assert.equal(context.moduleHealthPresentation({ installed: true, enabled: true, health: { status: 'new-status' } }).state, 'unknown');
  assert.match(descendants(node('modules-list').children[2]).find(child => child.className === 'module-health-note').textContent,
    /Worker not confirmed/, 'health errors remain visible, not hidden behind the artwork');
}

async function tubeqrCases() {
  const filename = path.join(__dirname, '..', 'apps', 'tubeqr', 'router.js');
  const source = fs.readFileSync(filename, 'utf8');
  const routes = new Map();
  const middleware = [];
  const router = Object.assign(() => {}, {
    use(fn) { middleware.push(fn); },
    post(route, fn) { routes.set('POST ' + route, fn); },
    get(route, fn) { routes.set('GET ' + route, fn); },
  });
  const mutations = [];
  const spawned = [];
  let videoInfoPayload = {
    title: 'Fixture video', thumbnail: 'https://i.ytimg.com/vi/fixture/hqdefault.jpg',
    duration_string: '2:00', duration: 120, uploader: 'Fixture channel',
    description: 'Fixture description',
    chapters: [
      { start_time: 0, end_time: 30, title: '  Opening  ' },
      { start_time: 20, end_time: 40, title: 'Overlapping chapter' },
      { start_time: 30, end_time: 120, title: 'Main section' },
      { start_time: '90', end_time: 110, title: 'String timestamp' },
      { start_time: 90, end_time: 80, title: 'Invalid end' },
    ],
  };
  let videoInfoExitCode = 0;
  const fakeFs = { ...fs,
    existsSync: () => false,
    mkdirSync(dir) { mutations.push(['mkdir', dir]); },
    rmSync() { throw new Error('Import or enable must not delete preserved downloads'); },
  };
  const nativeRequire = createRequire(filename);
  const context = {
    module: { exports: {} }, __dirname: path.dirname(filename),
    process: { env: { ...process.env, IMGFLIP_API_KEY: '' }, platform: 'win32', execPath: process.execPath },
    require(name) {
      if (name === 'express') return { Router: () => router };
      if (name === 'qrcode') return { toDataURL: async () => 'data:image/png;base64,test' };
      if (name === 'fs') return fakeFs;
      if (name === '../../migrate/dal') return { audit: { log() {} } };
      if (name === 'child_process') return {
        spawnSync: () => ({ status: 0 }),
        spawn(command, args, options) {
          const proc = new EventEmitter();
          proc.pid = 1000 + spawned.length;
          proc.stdout = new EventEmitter(); proc.stderr = new EventEmitter();
          proc.kill = () => { setImmediate(() => proc.emit('close', null)); return true; };
          spawned.push({ command, args, options, proc });
          if (args.includes('--dump-single-json')) setImmediate(() => {
            if (videoInfoExitCode === 0) proc.stdout.emit('data', JSON.stringify(videoInfoPayload));
            proc.emit('close', videoInfoExitCode);
          });
          if (command === 'taskkill.exe') setImmediate(() => {
            spawned.find(child => child.proc.pid === Number(args[1])).proc.emit('close', null);
            proc.emit('close', 0);
          });
          return proc;
        },
      };
      return nativeRequire(name);
    },
    console, setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, URL, URLSearchParams, AbortSignal, AbortController, Buffer,
  };
  const before = { TEMP: process.env.TEMP, TMP: process.env.TMP };
  vm.runInNewContext(source, context, { filename });
  assert.equal(mutations.length, 0, 'bundled TubeQR import must be inert');
  assert.equal(spawned.length, 0);
  assert.deepEqual({ TEMP: process.env.TEMP, TMP: process.env.TMP }, before);
  const api = context.module.exports;
  api.start();
  assert.equal(mutations.length, 2);
  const response = { status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
  response.setHeader = () => {};
  const infoResponse = { status(code) { this.code = code; return this; }, json(value) { this.value = value; } };
  await routes.get('POST /api/video/info')({ body: { url: 'https://www.youtube.com/watch?v=fixture' } }, infoResponse);
  assert.equal(infoResponse.value.metadataSource, 'yt-dlp');
  assert.equal(infoResponse.value.description, 'Fixture description');
  assert.equal(infoResponse.value.descriptionAvailable, true);
  assert.deepEqual(JSON.parse(JSON.stringify(infoResponse.value.chapters)), [
    { startTime: 0, endTime: 30, title: 'Opening' },
    { startTime: 30, endTime: 120, title: 'Main section' },
  ], 'only ordered, bounded chapters with valid numeric timestamps are returned');
  assert.equal(infoResponse.value.chaptersAvailable, true);
  videoInfoPayload = { title: 'Long description', description: 'x'.repeat(20005), duration: 10, chapters: [] };
  await routes.get('POST /api/video/info')({ body: { url: 'https://youtu.be/fixture' } }, infoResponse);
  assert.equal(infoResponse.value.description.length, 20000, 'returned descriptions have a fixed size bound');
  assert.equal(infoResponse.value.chaptersAvailable, false);
  assert.equal(infoResponse.value.chaptersUnavailableReason, 'yt-dlp did not return valid chapter metadata.');
  videoInfoExitCode = 1;
  let oembedRequest;
  context.fetch = async (url, options) => {
    oembedRequest = { url, options };
    return { ok: true, json: async () => ({ title: 'oEmbed title', author_name: 'oEmbed author' }) };
  };
  await routes.get('POST /api/video/info')({ body: { url: 'https://www.youtube.com/watch?v=fixture' } }, infoResponse);
  assert.equal(oembedRequest.url, 'https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=fixture&format=json');
  assert.equal(oembedRequest.options.signal.aborted, false, 'oEmbed uses the existing lifecycle-bound timeout signal');
  assert.equal(infoResponse.value.metadataSource, 'oembed');
  assert.equal(infoResponse.value.description, '');
  assert.equal(infoResponse.value.descriptionAvailable, false);
  assert.match(infoResponse.value.descriptionUnavailableReason, /oEmbed does not provide/);
  assert.deepEqual(JSON.parse(JSON.stringify(infoResponse.value.chapters)), []);
  assert.equal(infoResponse.value.chaptersAvailable, false);
  assert.match(infoResponse.value.chaptersUnavailableReason, /oEmbed does not provide/);
  videoInfoExitCode = 0;
  const memeRequests = [];
  context.fetch = async (url, options) => {
    memeRequests.push({ url, options });
    return { ok: true, json: async () => ({ success: true, data: url.endsWith('get_memes')
      ? { memes: [{ id: '123', name: 'Template', url: 'https://i.imgflip.com/example.jpg', box_count: 3 }] }
      : { url: 'https://i.imgflip.com/result.jpg' } }) };
  };
  await routes.get('GET /api/memes/templates')({}, response);
  assert.equal(response.value.templates[0].box_count, 3);
  assert.equal(response.value.configured, false);
  const memeRequest = { body: { templateId: '123', captions: ['First', '', 'Third'] } };
  await routes.get('POST /api/memes/generate')(memeRequest, response);
  assert.equal(response.code, 503, 'missing credentials fail explicitly');
  context.process.env.IMGFLIP_API_KEY = 'fixture-only';
  await routes.get('POST /api/memes/generate')(memeRequest, response);
  assert.equal(response.value.url, 'https://i.imgflip.com/result.jpg');
  assert.equal(memeRequests.length, 2, 'templates are cached and generation is sent once');
  assert.equal(memeRequests[1].options.headers.Authorization, 'Bearer fixture-only');
  assert.equal(memeRequests[1].options.body.get('boxes[2][text]'), 'Third');
  await routes.get('POST /api/memes/generate')({ body: { templateId: '123', captions: ['Wrong count'] } }, response);
  assert.equal(response.code, 400);
  context.fetch = async () => ({ ok: true, json: async () => ({ success: false }) });
  await routes.get('POST /api/memes/generate')(memeRequest, response);
  assert.equal(response.code, 502, 'an Imgflip success:false must never appear successful');
  await routes.get('POST /api/video/download/start')({ body: { url: 'https://www.youtube.com/watch?v=test' } }, response);
  assert.ok(response.value.jobId);
  const jobId = response.value.jobId;
  const downloadProcess = spawned.at(-1);
  assert.ok(downloadProcess.options.env.TEMP.endsWith(path.join('bin', 'temp')));
  assert.deepEqual({ TEMP: process.env.TEMP, TMP: process.env.TMP }, before);
  await api.stop();
  const killer = spawned.find(child => child.command === 'taskkill.exe');
  assert.deepEqual(Array.from(killer.args), ['/PID', String(downloadProcess.proc.pid), '/T', '/F'],
    'Windows cancellation targets the tracked process tree, never a program name');
  let admitted = false;
  middleware[0]({}, response, () => { admitted = true; });
  assert.equal(admitted, false);
  assert.equal(response.code, 409);
  api.start();
  downloadProcess.proc.stdout.emit('data', '[download] 60.0%');
  // A retained job is tested directly because public admission deliberately
  // rejects disabled endpoints before reaching this handler.
  routes.get('GET /api/video/download/status/:jobId')({ params: { jobId } }, response);
  assert.equal(response.value.status, 'error');
  assert.match(response.value.error, /interrupted/);
  await api.stop();
}

async function deploymentCases() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-module-tests-'));
  const requests = path.join(root, 'requests'), statuses = path.join(root, 'statuses');
  fs.mkdirSync(path.join(statuses, 'modules'), { recursive: true });
  const env = { ATHENA_UPDATE_REQUEST_DIR: requests, ATHENA_UPDATE_STATUS_DIR: statuses };
  try {
    await assert.rejects(requestModuleDeployment('media', 'install', { env, timeoutMs: 20, intervalMs: 1 }), /readiness/);
    atomicJson(path.join(statuses, 'modules', 'executor.json'), { ready: true, checkedAt: new Date().toISOString() });
    const operation = requestModuleDeployment('media', 'install', { env, timeoutMs: 1000, intervalMs: 1 });
    const file = fs.readdirSync(path.join(requests, 'modules'))[0];
    const request = JSON.parse(fs.readFileSync(path.join(requests, 'modules', file), 'utf8'));
    atomicJson(path.join(statuses, 'modules', file), { ...request, status: 'running' });
    await new Promise(resolve => setTimeout(resolve, 5));
    atomicJson(path.join(statuses, 'modules', file), { ...request, status: 'succeeded' });
    assert.equal((await operation).status, 'succeeded');
    await assert.rejects(requestModuleDeployment('media', 'enable', { env, timeoutMs: 5, intervalMs: 1 }), /not confirmed/);
    await assert.rejects(requestModuleDeployment('media', 'enable', { env, timeoutMs: 5, intervalMs: 1 }), /pending or unknown/);
    assert.equal(fs.readdirSync(path.join(requests, 'modules')).length, 2, 'unknown outcome must not enqueue another request');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function socialAdmissionCases() {
  const queue = require('../social/queue');
  let queries = 0;
  queue.setActivityGuard(() => false);
  await assert.rejects(queue.publishToPlatform({ query() { queries++; } }, {}, {}, 'linkedin', 'user', 'post', 1), /disabled/);
  await assert.rejects(queue.schedulePost('post', new Date().toISOString(), 'user'), /disabled/);
  await assert.rejects(queue.getQueueStats(), /disabled/);
  assert.equal(queries, 0, 'disabled workers must reject before account reads or token refresh');
  queue.setActivityGuard(() => true);
}

(async () => {
  admissionCases(await lifecycleCases());
  await reconciliationCases();
  collectorSettingsCases();
  await installedSchemaCases();
  await mediaHookCases();
  await mediaStartupCases();
  await moduleUiCases();
  await tubeqrCases();
  await deploymentCases();
  await socialAdmissionCases();
  console.log('Product module lifecycle, admission, inert import, cancellation and deployment controls passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
