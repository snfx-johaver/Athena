'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { companionUrl, createHomeAutomationConfig, homeWidgetUpdate, preserveHomeWidgetSettings } = require('../lib/homeAutomationConfig');
const { CATALOG, WIDGET_CATALOG_VERSION, normalizeEnabled, normalizeHttpUrl } = require('../lib/widgetCatalog');
const { controlWidgetSettings } = require('../lib/controlWidgetModels');
const { validateHomeAssistantWidgetConfig } = require('../lib/homeAssistantWidgetConfig');

async function widgetOwnership() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = source.indexOf("app.put('/api/admin/frost/widgets',");
  const end = source.indexOf('\nasync function homeAssistantWidgetSnapshot', start);
  assert.ok(start > 0 && end > start);
  let handler, active = true, writes = 0, persisted;
  const homeIds = new Set(['home-assistant', 'audi', 'lights', 'energy', 'system-security', 'unifi-cameras']);
  let current = {
    enabled: ['clock', 'home-assistant', 'audi'],
    homeAssistantMapping: { temperatureEntity: 'sensor.selected_temperature' },
    homeAssistantUrl: 'https://home.example.test/',
    homeAssistantMcpUrlEncrypted: 'enc:old-url', homeAssistantMcpTokenEncrypted: 'enc:old-token',
    homeAssistantMcpDisabled: false, homeAssistantMcpTokenDisabled: false,
    controlWidgets: { quality: 'balanced', vehicleMapping: { batterySoc: 'sensor.selected_vehicle_battery' } },
  };
  vm.runInNewContext(source.slice(start, end), {
    app: { put: (_route, ...handlers) => { handler = handlers.at(-1); } },
    requireAuth() {}, verifyCsrf() {}, WIDGET_CATALOG: CATALOG, WIDGET_CATALOG_VERSION,
    normalizeSettingsStore: value => ({ settings: value }),
    readJSON: () => ({ frostWidgets: structuredClone(current) }),
    productModules: { isEnabled: () => active, widgetModule: id => homeIds.has(id) ? 'home-automation' : null,
      widgetInstalled: () => true, widgetEnabled: () => true },
    normalizeWidgetIds: normalizeEnabled, homeWidgetUpdate, preserveHomeWidgetSettings,
    controlWidgetSettings, validateHomeAssistantWidgetConfig, normalizeWidgetHttpUrl: normalizeHttpUrl,
    decrypt: text => text ? 'test-credential' : '', encrypt: text => 'enc:new-' + text,
    process: { env: { HOME_ASSISTANT_WIDGET_MCP_URL: 'https://fallback.example.test/mcp',
      HOME_ASSISTANT_WIDGET_MCP_TOKEN: 'fallback-token' } },
    applyWeatherUpdate: (current, update) => ({ ...current, ...update }),
    persistSettingsForRequest: async (_req, _res, settings) => { writes++; persisted = structuredClone(settings); return true; },
    clearMcpCatalogueCache() {}, dal: { audit: { log() {} } },
  });
  async function save(body, expectedStatus = 200) {
    let status = 200, result;
    await handler({ body, session: { username: 'operator' }, ip: '127.0.0.1' }, {
      status(value) { status = value; return this; }, json(value) { result = value; return this; },
    });
    assert.equal(status, expectedStatus, JSON.stringify(result));
    return result;
  }
  const unchanged = structuredClone(current);
  active = false;
  for (const body of [
    { enabled: ['clock'] }, { enabled: ['clock', 'home-assistant', 'audi', 'lights'] },
    { enabled: current.enabled, homeAssistantMapping: {} },
    { enabled: current.enabled, homeAssistantUrl: 'https://other.example.test' },
    { enabled: current.enabled, homeAssistantMcpUrl: 'https://other.example.test/mcp' },
    { enabled: current.enabled, homeAssistantMcpToken: 'replacement' },
    { enabled: current.enabled, clearHomeAssistantMcpUrl: true },
    { enabled: current.enabled, clearHomeAssistantMcpToken: true },
    { enabled: current.enabled, controlWidgets: { vehicleMapping: {} } },
    { enabled: ['home-assistant'], scope: 'home-automation' },
  ]) await save(body, 409);
  assert.equal(writes, 0, 'disabled module mutations must never persist through an omitted scope');
  active = true;
  for (const field of ['homeAssistantMapping', 'homeAssistantUrl', 'homeAssistantMcpUrl',
    'homeAssistantMcpToken', 'clearHomeAssistantMcpUrl', 'clearHomeAssistantMcpToken']) {
    await save({ scope: 'widgets', enabled: ['clock'], [field]: field.endsWith('Mapping') ? {} : 'changed' }, 400);
  }
  await save({ scope: 'widgets', enabled: ['clock'], controlWidgets: { vehicleMapping: {} } }, 400);
  await save({ scope: 'widgets', enabled: ['lights'] }, 400);
  await save({ scope: 'widgets', enabled: [' lights '] }, 400);
  assert.equal(writes, 0, 'non-home scope cannot mutate household fields or owned enablement even while active');
  for (const enabled of [true, false]) {
    active = enabled;
    await save({ scope: 'widgets', enabled: ['weather'], controlWidgets: { quality: 'eco' } });
    assert.deepEqual(persisted.frostWidgets.enabled, ['weather', 'home-assistant', 'audi']);
    assert.equal(persisted.frostWidgets.widgetCatalogVersion, WIDGET_CATALOG_VERSION);
    assert.equal(persisted.frostWidgets.controlWidgets.quality, 'eco');
    for (const key of Object.keys(unchanged).filter(key => !['enabled', 'controlWidgets'].includes(key))) {
      assert.deepEqual(persisted.frostWidgets[key], unchanged[key], 'preserve exact retained field ' + key);
    }
    assert.deepEqual(persisted.frostWidgets.controlWidgets.vehicleMapping, unchanged.controlWidgets.vehicleMapping);
  }
  await save({ enabled: current.enabled, controlWidgets: { quality: 'eco' } });
  assert.equal(persisted.frostWidgets.homeAssistantMcpTokenEncrypted, 'enc:old-token');
  active = true;
  await save({ enabled: current.enabled, controlWidgets: { quality: 'eco' } });
  assert.equal(persisted.frostWidgets.homeAssistantMcpTokenEncrypted, 'enc:old-token');
  active = false;
  current = { enabled: ['clock'], controlWidgets: { quality: 'balanced' } };
  await save({ scope: 'widgets', enabled: ['weather'] });
  assert.equal(Object.hasOwn(persisted.frostWidgets, 'homeAssistantMcpUrlEncrypted'), false,
    'ordinary saves must not materialize environment credentials as Home configuration');
  assert.equal(Object.hasOwn(persisted.frostWidgets.controlWidgets, 'vehicleMapping'), false);
  active = true;
  await save({ scope: 'home-automation', enabled: ['lights'], homeAssistantMapping: { badges: [] } });
  assert.deepEqual(persisted.frostWidgets.enabled, ['lights', 'clock']);
  assert.equal(Object.hasOwn(persisted.frostWidgets, 'widgetCatalogVersion'), false);
  assert.deepEqual(persisted.frostWidgets.homeAssistantMapping.badges, []);
}

async function main() {
  for (const url of ['https://home.example.test', 'http://192.168.10.2:8123', 'http://localhost:8123']) {
    assert.equal(companionUrl(url), url);
  }
  for (const url of ['https://user:password@home.example.test', 'https://home.example.test/?token=secret',
    'https://home.example.test/api', 'http://public.example.test', 'file:///etc/passwd']) {
    assert.throws(() => companionUrl(url));
  }
  let stored = null;
  const cipher = {
    encrypt: text => 'enc:' + Buffer.from(text).toString('base64'),
    decrypt: text => Buffer.from(text.slice(4), 'base64').toString(),
    isEncrypted: text => text.startsWith('enc:'),
  };
  const config = createHomeAutomationConfig({
    repository: { get: async () => stored, set: async (_scope, _key, value) => { stored = value; } },
    crypto: cipher,
  });
  assert.deepEqual(await config.load(), { version: 1, provider: 'legacy' });
  await config.update(current => ({ ...current, token: 'private-test-token' }), 'operator');
  assert.equal(JSON.stringify(stored).includes('private-test-token'), false);
  assert.equal((await config.load()).token, 'private-test-token');
  await assert.rejects(config.update(() => { throw new Error('test failure'); }), /test failure/);
  await config.update(current => ({ ...current, provider: 'companion' }));
  assert.equal((await config.load()).provider, 'companion', 'failed writes must not poison later configuration writes');
  stored = { version: 1, ciphertext: 'plaintext' };
  await assert.rejects(config.load(), /home-automation-store-invalid/);
  await widgetOwnership();
  console.log('Home Automation encrypted configuration checks passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
