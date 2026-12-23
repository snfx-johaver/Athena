'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function main() {
  const root = path.join(__dirname, '..');
  const source = fs.readFileSync(path.join(root, 'public', 'js', 'admin.js'), 'utf8');
  const start = source.indexOf('  async function refreshFrostRuntime() {');
  const end = source.indexOf('\n  function collectElevenlabsSettings()', start);
  assert.ok(start > 0 && end > start, 'Execute a nonempty shipped Admin function');
  const body = source.slice(start, end);
  const html = fs.readFileSync(path.join(root, 'public', 'admin', 'index.html'), 'utf8');
  for (const id of ['int-frost-runtime-status', 'int-frost-runtime-refresh']) assert.ok(html.includes(`id="${id}"`));
  assert.match(source, /async function loadIntegrations\(\) \{(?:\s+(?:if \(moduleInstalled\('social'\)\) )?void loadSocialReportAccess\('google'\);)?(?:\s+void loadNativeInventorySettings\(\);)?\s+void refreshForgeHealth\(\);\s+integrationsLoaded = false;\s+await refreshFrostRuntime\(\)/);
  assert.match(source, /updateArchIntegrationStatus\(refreshed\);\s+void refreshFrostRuntime\(\)/);
  for (const secret of ['openclawPassword', 'localaiKey', 'openaiApiKey']) {
    assert.ok(source.includes(`if (!data.${secret}) delete data.${secret};`), 'Blank secrets must remain unchanged');
  }
  const status = { textContent: '' };
  const button = { disabled: false };
  let responses;
  let calls;
  const context = vm.createContext({
    document: { getElementById: id => id.endsWith('status') ? status : button },
    window: { SNFXTime: require('../public/utils/siteTime') },
    AbortSignal, Date, headers: () => ({}),
    applyFrostIntegrationMode: () => {},
    fetch: async (url, options) => {
      calls.push({ url, options });
      const fixture = responses[url];
      if (fixture instanceof Error) throw fixture;
      return { ok: fixture?.ok !== false, status: fixture?.status || 200, json: async () => fixture?.body };
    },
  });
  vm.runInContext(body, context);
  async function run(config, gateway) {
    responses = {
      '/api/ai/config': config,
      '/api/frost/gateway/status': gateway,
    };
    calls = [];
    await vm.runInContext('refreshFrostRuntime()', context);
    assert.equal(calls.length, 2);
    assert.equal(button.disabled, false);
    assert.ok(calls.every(call => call.options.cache === 'no-store' && call.options.credentials === 'same-origin'));
    return status.textContent;
  }
  let message = await run(
    { body: { nativeAgentModeEnabled: true, cloudProvider: 'openclaw' } },
    { body: { openclaw: { reachable: true, healthy: true } } },
  );
  assert.match(message, /Native admission selected/);
  assert.match(message, /Gateway reachable; health: healthy/);
  assert.match(message, /Saved interaction default: openclaw/);
  assert.match(message, /does not prove tool scope or model readiness/);
  message = await run(
    { body: { nativeAgentModeEnabled: false } },
    { body: { openclaw: { reachable: false, reason: 'not_configured' } } },
  );
  assert.match(message, /Native admission is disabled/);
  assert.match(message, /not_configured/);
  assert.doesNotMatch(message, /Gateway reachable/);
  message = await run({ body: {} }, new Error('offline'));
  assert.match(message, /did not report nativeAgentModeEnabled/);
  assert.match(message, /Gateway unavailable\/unknown: offline/);
  message = await run({ ok: false, status: 401 }, { body: {} });
  assert.match(message, /Native path unavailable\/unknown: HTTP 401/);
  assert.doesNotMatch(message, /Native admission selected|Native admission is disabled/);
  message = await run({ body: '<html>login</html>' }, { body: null });
  assert.match(message, /Invalid runtime response/);
  const helpersStart = source.indexOf('  const FROST_LEGACY_KEYS = [');
  assert.ok(helpersStart > 0 && start > helpersStart);
  const elements = new Map();
  const getElement = id => {
    if (!elements.has(id)) {
      const group = { style: {} };
      elements.set(id, {
        style: {}, value: '', checked: false, options: [],
        replaceChildren(...options) { this.options = options; },
        add(option) { this.options.push(option); },
        classList: { add() {}, remove() {} }, closest: () => group,
      });
    }
    return elements.get(id);
  };
  const form = vm.createContext({
    document: { getElementById: getElement, querySelector: () => null },
    toggleProviderSections: () => {},
  });
  vm.runInContext('let frostNativeMode = null; let integrationsLoaded = false;\n' + source.slice(helpersStart, start), form);
  form.applyFrostIntegrationMode(true);
  assert.equal(getElement('save-integrations-btn').disabled, true, 'Runtime evidence alone cannot enable an unloaded form');
  vm.runInContext('integrationsLoaded = true', form);
  form.applyFrostIntegrationMode(true);
  const retiredFieldIds = new Set([
    'int-legacy-interaction', 'int-legacy-voice-backend', 'int-section-anthropic',
    'int-localai-pipeline-model', 'int-localai-chat-model', 'int-openai-model',
    'int-copilot-enabled', 'int-copilot-url', 'int-copilot-token',
    'int-hermes-enabled', 'int-hermes-url', 'int-hermes-key', 'int-hermes-timeout',
    'int-mcp-default', 'int-mcp-timeout', 'int-web-search-default',
    'int-ai-provider-name', 'int-voice-chat-provider', 'int-anthropic-key', 'int-anthropic-model',
    'int-localai-vad-model',
  ]);
  for (const id of retiredFieldIds) {
    assert.ok(!html.includes(`id="${id}"`), 'Retired editors must be absent, not just hidden: ' + id);
    assert.ok(!source.includes(`getElementById('${id}')`), 'Retired editors must not be loaded or saved: ' + id);
  }
  assert.equal(getElement('save-integrations-btn').disabled, false);
  const retiredKeys = vm.runInContext('[...FROST_LEGACY_KEYS]', form);
  const retired = Object.fromEntries(retiredKeys.map(key => [key, `stored-${key}`]));
  const retained = { openclawEnabled: true, openclawUrl: 'ws://gateway.invalid/', openclawPassword: 'new-gateway-fixture',
    openaiApiKey: 'speech-fixture', openaiTtsVoice: 'nova', ttsProvider: 'openai', sttProvider: 'local',
    localaiUrl: 'http://writing.invalid/', localaiKey: 'writing-fixture', localaiTtsModel: 'tts-1',
    localaiWhisperModel: 'whisper', sttUrl: 'http://stt.invalid/', coquiTtsUrl: 'http://tts.invalid/',
    searxngUrl: 'http://search.invalid/', mcpServers: [{ id: 'grid-probe' }], msClientId: 'unchanged' };
  const payload = form.filterFrostIntegrationPayload({ ...retired, ...retained }, true);
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), retained);
  const merged = { ...retired, ...payload };
  for (const key of retiredKeys) assert.equal(merged[key], retired[key], 'Native saves must not erase rollback settings');
  assert.deepEqual(JSON.parse(JSON.stringify(form.filterFrostIntegrationPayload(retired, false))), {});
  const oldFilter = source.slice(helpersStart, start).replace(
    'for (const key of FROST_LEGACY_KEYS) delete payload[key];',
    'if (nativeMode) for (const key of FROST_LEGACY_KEYS) delete payload[key];',
  );
  assert.notEqual(oldFilter, source.slice(helpersStart, start));
  const oldForm = vm.createContext({});
  vm.runInContext(oldFilter, oldForm);
  assert.throws(() => assert.deepEqual(
    JSON.parse(JSON.stringify(oldForm.filterFrostIntegrationPayload(retired, false))), {},
  ), /Expected values/, 'Planted former conditional filter must fail');
  assert.throws(() => form.filterFrostIntegrationPayload(retained, null), /unavailable/);
  form.applyFrostIntegrationMode(false);
  assert.equal(getElement('save-integrations-btn').disabled, false);
  form.applyFrostIntegrationMode(null);
  assert.equal(getElement('save-integrations-btn').disabled, true);
  assert.match(getElement('int-runtime-save-status').textContent, /saving is disabled/);
  assert.ok(source.includes('JSON.stringify(filterFrostIntegrationPayload(data, frostNativeMode))'));
  const loadStart = source.indexOf('  async function loadIntegrations() {');
  const loadEnd = source.indexOf('\n  // The badge deliberately', loadStart);
  assert.ok(loadStart > 0 && loadEnd > loadStart);
  const errors = [];
  const reportLoads = [];
  let forgeHealthLoads = 0;
  const loadData = new Proxy(retained, {
    get(target, key) {
      if (retiredKeys.includes(key)) throw new Error('Retired setting was loaded: ' + key);
      return target[key];
    },
  });
  const loadContext = vm.createContext({
    moduleInstalled: () => true,
    frostNativeMode: true,
    integrationsLoaded: false,
    applyFrostIntegrationMode: mode => {
      getElement('save-integrations-btn').disabled = mode === null || !loadContext.integrationsLoaded;
    },
    refreshFrostRuntime: async () => {},
    refreshForgeHealth: async () => { forgeHealthLoads++; },
    loadSocialReportAccess: provider => { reportLoads.push(provider); },
    loadNativeInventorySettings: async () => {},
    Option: class Option {
      constructor(text, value) { this.text = text; this.value = value; }
    },
    readLlamaConnection: () => {},
    applyAdditionalCuratorFields: () => {}, collectAdditionalCuratorFields: () => {},
    fetch: async url => ({ ok: true, json: async () => url === '/api/frost/code/models'
      ? { models: [{ id: 'fixture-model', name: 'Fixture model' }] } : loadData }), headers: () => ({}),
    document: { getElementById: id => {
      if (retiredFieldIds.has(id)) throw new Error('Retired field was loaded: ' + id);
      return getElement(id);
    } },
    applyMcpToForm: () => {}, updateSearchIntegrationStatus: () => {}, updateArchIntegrationStatus: () => {},
    updateIntegrationStatus: () => {}, updateCuratorIntegrationStatus: () => {},
    updateRedisIntegrationStatus: () => {}, connectLocalAI: async () => {},
    console: { error: (...args) => errors.push(args) },
  });
  vm.runInContext(source.slice(loadStart, loadEnd), loadContext);
  getElement('int-voice-trigger-mode').value = 'wake-word-model';
  getElement('int-prelistener-silence').value = '700';
  for (const mode of [true, false, null]) {
    loadContext.frostNativeMode = mode;
    await loadContext.loadIntegrations();
  }
  assert.deepEqual(errors, [], 'Native Admin load must not read retired settings or inputs');
  assert.equal(getElement('int-voice-trigger-mode').value, 'wake-word-model');
  assert.equal(getElement('int-prelistener-silence').value, '700');
  assert.deepEqual(reportLoads, ['google', 'google', 'google'], 'Report access initialization must not prevent runtime settings from loading');
  assert.equal(forgeHealthLoads, 3, 'Forge health refreshes for each integration load');
  assert.equal(getElement('int-forge-model-status').textContent, 'Gateway-advertised models only.');
  assert.deepEqual(getElement('int-forge-quick-model').options.map(option => option.value), ['', 'fixture-model']);
  retained.forgeQuickModel = 'saved-depth-model';
  await loadContext.loadIntegrations();
  assert.equal(getElement('int-forge-quick-model').value, 'saved-depth-model');
  assert.equal(getElement('int-forge-quick-model').options.at(-1).disabled, true);
  assert.match(getElement('int-forge-model-status').textContent, /unverified/);
  const workingFetch = loadContext.fetch;
  loadContext.fetch = async url => {
    if (url === '/api/frost/code/models') throw new Error('fixture catalogue offline');
    return workingFetch(url);
  };
  await loadContext.loadIntegrations();
  assert.equal(getElement('int-forge-quick-model').value, 'saved-depth-model',
    'A failed catalogue must not silently erase the saved model on the next integration save');
  assert.match(getElement('int-forge-model-status').textContent, /Saved selection retained/);
  loadContext.fetch = workingFetch;
  assert.equal(getElement('int-openai-key').value, '', 'Speech key keeps blank-means-unchanged behavior');
  assert.equal(getElement('int-localai-url').value, retained.localaiUrl, 'Writing assistant endpoint remains editable');
  retained.llamaUrl = 'http://canonical-llama.invalid/';
  await loadContext.loadIntegrations();
  assert.equal(getElement('int-localai-url').value, retained.llamaUrl, 'The canonical llama endpoint takes precedence over its migration alias');
  delete retained.llamaUrl;
  await loadContext.loadIntegrations();
  assert.equal(getElement('int-tts-provider').value, retained.ttsProvider);
  const selections = source.match(/^  function getCurrentModelSelections\(\) \{[^]*?^  \}/m)?.[0];
  assert.ok(selections);
  vm.runInContext(selections, loadContext);
  assert.deepEqual(Object.keys(loadContext.getCurrentModelSelections()),
    ['localaiWhisperModel', 'localaiTtsModel']);
  const saveStart = source.indexOf("  document.getElementById('save-integrations-btn').addEventListener");
  const saveEnd = source.indexOf("\n  document.getElementById('refresh-models-btn').addEventListener", saveStart);
  assert.ok(saveStart > 0 && saveEnd > saveStart);
  let save;
  getElement('save-integrations-btn').addEventListener = (_event, handler) => { save = handler; };
  const saves = [];
  const voiceHelperStart = source.indexOf('  function collectElevenlabsSettings()');
  const voiceHelperEnd = source.indexOf("\n  document.getElementById('int-elevenlabs-check')", voiceHelperStart);
  assert.ok(voiceHelperStart > 0 && voiceHelperEnd > voiceHelperStart);
  vm.runInContext(source.slice(voiceHelperStart, voiceHelperEnd), loadContext);
  Object.assign(loadContext, {
    filterFrostIntegrationPayload: form.filterFrostIntegrationPayload,
    collectMcpServers: () => [{ id: 'grid-probe' }],
    setTimeout() {},
    fetch: async (_url, options) => {
      if (options.method === 'PUT') saves.push(JSON.parse(options.body));
      return { ok: true, json: async () => retained };
    },
  });
  vm.runInContext(source.slice(saveStart, saveEnd), loadContext);
  for (const mode of [true, false]) {
    loadContext.frostNativeMode = mode;
    await save();
  }
  assert.equal(saves.length, 2, 'Execute real save handler with both runtime selections');
  for (const saved of saves) {
    assert.equal(saved.ttsProvider, 'openai');
    assert.equal(saved.localaiUrl, retained.localaiUrl);
    assert.deepEqual(saved.mcpServers, [{ id: 'grid-probe' }]);
    assert.equal(Object.hasOwn(saved, 'voiceTriggerMode'), false);
    assert.equal(Object.hasOwn(saved, 'voicePreListenerSilenceMs'), false);
    for (const key of retiredKeys) assert.equal(Object.hasOwn(saved, key), false);
    for (const key of ['openclawPassword', 'localaiKey', 'openaiApiKey', 'elevenlabsApiKey']) {
      assert.equal(Object.hasOwn(saved, key), false, 'Blank secret must not be submitted');
    }
  }
  assert.doesNotMatch(getElement('integrations-status').textContent, /Connection error/);
  const expectedSaves = saves.length;
  for (const response of [
    { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) },
    { ok: true, json: async () => '<html>login</html>' },
    { ok: true, json: async () => ({}) },
    { ok: true, json: async () => ({ openclawEnabled: null }) },
    { ok: true, json: async () => [] },
    { ok: true, json: async () => { throw new Error('invalid JSON'); } },
  ]) {
    loadContext.fetch = async (_url, options = {}) => {
      if (options.method === 'PUT') saves.push(JSON.parse(options.body));
      return response;
    };
    await loadContext.loadIntegrations();
    assert.equal(loadContext.integrationsLoaded, false);
    assert.equal(getElement('save-integrations-btn').disabled, true);
    assert.match(getElement('integrations-status').textContent, /could not be loaded/);
    await save();
    assert.equal(saves.length, expectedSaves, 'Failed or invalid load must never write default/empty inputs');
  }
  loadContext.fetch = async () => ({ ok: true, json: async () => loadData });
  await loadContext.loadIntegrations();
  assert.equal(loadContext.integrationsLoaded, true, 'A successful reload recovers the form');
  assert.equal(getElement('save-integrations-btn').disabled, false);
  assert.equal(getElement('int-localai-url').value, retained.localaiUrl);
  assert.doesNotMatch(html.slice(html.indexOf('id="panel-music"')), /id="save-follow-up-btn"/);
  assert.doesNotMatch(source, /saveFollowUpSettings|save-follow-up-btn/);
  const saveSource = source.slice(saveStart, saveEnd);
  const unguardedSave = saveSource.replace('if (!integrationsLoaded)', 'if (false)');
  assert.notEqual(unguardedSave, saveSource);
  vm.runInContext(unguardedSave, loadContext);
  loadContext.integrationsLoaded = false;
  loadContext.fetch = async (_url, options = {}) => {
    if (options.method === 'PUT') saves.push(JSON.parse(options.body));
    return { ok: true, json: async () => retained };
  };
  await save();
  assert.throws(() => assert.equal(saves.length, expectedSaves),
    'Planted missing-load guard must fail the no-write acceptance');

  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const normalizeStart = server.indexOf('function normalizeSettingsStore(settings) {');
  const normalizeEnd = server.indexOf('\nfunction publicGaId(', normalizeStart);
  const getStart = server.indexOf("app.get('/api/admin/settings'");
  const getEnd = server.indexOf("app.put('/api/admin/settings'", getStart);
  assert.ok(normalizeStart >= 0 && normalizeEnd > normalizeStart && getStart >= 0 && getEnd > getStart);
  let stored = {
    gaId: 'fixture-ga',
    integrations: {
      ...retired, cloudProvider: 'openclaw', webSearchDefaultEnabled: true,
      webSearchAutoDefaultMigrated: true, openclawEnabled: true,
    },
  };
  const originalIntegrations = structuredClone(stored.integrations);
  let settingsGet;
  let writes = 0;
  let result;
  const settingsContext = vm.createContext({
    app: { get: (_route, ...handlers) => { settingsGet = handlers.at(-1); } },
    requireAuth() {}, readJSON: () => structuredClone(stored),
    persistSettingsForRequest: async (_req, _res, value) => {
      stored = structuredClone(value); writes++; return true;
    },
    instancePresentationSettings: null, redactSettingsCredentials: value => value,
    siteTime: { resolve: () => ({}) },
    logger: { DEFAULT_VOICE_TEXT_RETENTION_DAYS: 30, validateVoiceTextRetentionDays: value => value },
    console,
  });
  vm.runInContext(server.slice(normalizeStart, normalizeEnd), settingsContext);
  vm.runInContext(server.slice(getStart, getEnd), settingsContext);
  await settingsGet({}, { json: value => { result = value; }, status: () => { throw new Error('Unexpected GET failure'); } });
  assert.equal(writes, 1, 'Exercise normalization through the persisting GET path');
  assert.deepEqual(stored.integrations, { ...originalIntegrations, gaId: 'fixture-ga' },
    'Normalization must preserve existing runtime integrations when it writes another migration');
  assert.equal(result.integrations.cloudProvider, 'openclaw');
  await settingsGet({}, { json: value => { result = value; }, status: () => { throw new Error('Unexpected GET failure'); } });
  assert.equal(writes, 1, 'A subsequent GET must not rewrite preserved settings');

  const handlerStart = source.indexOf("  document.getElementById('save-background-tasks-btn').addEventListener");
  const handlerEnd = source.indexOf('\n  // ---- INFRASTRUCTURE / SYSTEMS LINK EDITOR ----', handlerStart);
  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart);
  const handlers = new Map();
  const controlElements = new Map();
  const control = id => {
    if (!controlElements.has(id)) controlElements.set(id, {
      value: '', checked: false, textContent: '', className: '',
      addEventListener(event, handler) {
        assert.equal(event, 'click');
        if (!handlers.has(id)) handlers.set(id, []);
        handlers.get(id).push(handler);
      },
    });
    return controlElements.get(id);
  };
  const requests = [];
  let preference = 'local';
  let background = true;
  let readbackPreference = () => preference;
  const routingContext = vm.createContext({
    document: { getElementById: control }, headers: () => ({}),
    fetch: async (url, options = {}) => {
      requests.push({ url, method: options.method || 'GET' });
      if (options.method === 'PUT') {
        const frost = JSON.parse(options.body).frost;
        if (Object.hasOwn(frost, 'runtimeMode')) preference = frost.runtimeMode;
        if (Object.hasOwn(frost, 'backgroundTasks')) background = frost.backgroundTasks;
        return { ok: true, json: async () => ({ success: true }) };
      }
      if (url === '/api/admin/settings') return { ok: true, json: async () => ({ frost: { runtimeMode: readbackPreference() } }) };
      if (url === '/api/ai/config') return { ok: true, json: async () => ({ backgroundTasksEnabled: background }) };
      throw new Error('Unexpected URL: ' + url);
    },
  });
  vm.runInContext(source.slice(handlerStart, handlerEnd), routingContext);
  assert.equal(handlers.get('save-runtime-routing-mode-btn')?.length, 1, 'Routing handler is registered on initialization');
  control('set-runtime-routing-mode').value = 'frontier';
  await handlers.get('save-runtime-routing-mode-btn')[0]();
  assert.equal(preference, 'frontier');
  assert.match(control('runtime-routing-mode-status').textContent, /Model routing is unchanged/);
  assert.deepEqual(requests.map(request => request.url), ['/api/admin/settings', '/api/admin/settings']);
  control('set-background-tasks').checked = false;
  await handlers.get('save-background-tasks-btn')[0]();
  await handlers.get('save-background-tasks-btn')[0]();
  assert.equal(handlers.get('save-runtime-routing-mode-btn').length, 1, 'Background saves must not register routing handlers');
  readbackPreference = () => 'local';
  await handlers.get('save-runtime-routing-mode-btn')[0]();
  assert.match(control('runtime-routing-mode-status').textContent, /did not match readback/);
  control('set-runtime-routing-mode').value = '';
  const previousRequests = requests.length;
  await handlers.get('save-runtime-routing-mode-btn')[0]();
  assert.equal(requests.length, previousRequests, 'An unset preference cannot be saved');
  assert.match(control('runtime-routing-mode-status').textContent, /Choose a preference/);
  console.log('Frost Admin runtime evidence, loaded-form gating, retained settings and planted failure controls passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
