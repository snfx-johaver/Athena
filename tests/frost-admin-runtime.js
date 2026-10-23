'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function main() {
  const root = path.join(__dirname, '..');
  const source = fs.readFileSync(path.join(root, 'public', 'js', 'admin.js'), 'utf8');
  const start = source.indexOf('  async function refreshFrostRuntime() {');
  const end = source.indexOf("\n  document.getElementById('int-frost-runtime-refresh')", start);
  assert.ok(start > 0 && end > start, 'Execute a nonempty shipped Admin function');
  const body = source.slice(start, end);
  const html = fs.readFileSync(path.join(root, 'public', 'admin', 'index.html'), 'utf8');
  for (const id of ['int-frost-runtime-status', 'int-frost-runtime-refresh']) assert.ok(html.includes(`id="${id}"`));
  assert.match(source, /async function loadIntegrations\(\) \{\s+await refreshFrostRuntime\(\)/);
  assert.match(source, /updateArchIntegrationStatus\(refreshed\);\s+void refreshFrostRuntime\(\)/);
  for (const secret of ['openclawPassword', 'copilotToken']) {
    assert.ok(source.includes(`if (!data.${secret}) delete data.${secret};`), 'Blank secrets must remain unchanged');
  }
  const status = { textContent: '' };
  const button = { disabled: false };
  let responses;
  let calls;
  const context = vm.createContext({
    document: { getElementById: id => id.endsWith('status') ? status : button },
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
  async function run(config, gateway, registry) {
    responses = {
      '/api/ai/config': config,
      '/api/frost/gateway/status': gateway,
      '/api/frost/runtimes': registry,
    };
    calls = [];
    await vm.runInContext('refreshFrostRuntime()', context);
    assert.equal(calls.length, 3);
    assert.equal(button.disabled, false);
    assert.ok(calls.every(call => call.options.cache === 'no-store' && call.options.credentials === 'same-origin'));
    return status.textContent;
  }
  let message = await run(
    { body: { nativeAgentModeEnabled: true, cloudProvider: 'openclaw' } },
    { body: { openclaw: { reachable: true, healthy: true } } },
    { body: { runtimes: [{ id: 'copilot', availability: 'standby', canStartTasks: false }] } },
  );
  assert.match(message, /Native admission selected/);
  assert.match(message, /Gateway reachable; health: healthy/);
  assert.match(message, /task admission unavailable/);
  assert.match(message, /does not prove tool scope or model readiness/);
  message = await run(
    { body: { nativeAgentModeEnabled: false } },
    { body: { openclaw: { reachable: false, reason: 'not_configured' } } },
    { body: { runtimes: [] } },
  );
  assert.match(message, /Native admission is disabled/);
  assert.match(message, /not_configured/);
  assert.doesNotMatch(message, /Gateway reachable/);
  message = await run({ body: {} }, new Error('offline'), { ok: false, status: 403 });
  assert.match(message, /did not report nativeAgentModeEnabled/);
  assert.match(message, /Gateway unavailable\/unknown: offline/);
  assert.match(message, /work-agent status unavailable: HTTP 403/);
  message = await run({ ok: false, status: 401 }, { body: {} }, { body: {} });
  assert.match(message, /Native path unavailable\/unknown: HTTP 401/);
  assert.doesNotMatch(message, /Native admission selected|Native admission is disabled/);
  message = await run({ body: '<html>login</html>' }, { body: null }, { body: [] });
  assert.match(message, /Invalid runtime response/);
  const helpersStart = source.indexOf('  const FROST_LEGACY_KEYS = [');
  assert.ok(helpersStart > 0 && start > helpersStart);
  const elements = new Map();
  const getElement = id => {
    if (!elements.has(id)) {
      const group = { style: {} };
      elements.set(id, { style: {}, closest: () => group });
    }
    return elements.get(id);
  };
  const form = vm.createContext({
    document: { getElementById: getElement, querySelector: () => null },
    toggleProviderSections: () => {},
  });
  vm.runInContext('let frostNativeMode = null;\n' + source.slice(helpersStart, start), form);
  form.applyFrostIntegrationMode(true);
  for (const id of ['int-legacy-interaction', 'int-legacy-voice-backend', 'int-section-anthropic']) {
    assert.equal(getElement(id).style.display, 'none');
  }
  assert.equal(getElement('int-openai-model').closest().style.display, 'none');
  assert.equal(getElement('int-localai-chat-model').closest().style.display, 'none');
  assert.equal(getElement('int-hermes-key').closest().style.display, 'none');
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
  assert.deepEqual(JSON.parse(JSON.stringify(form.filterFrostIntegrationPayload(retired, false))), retired);
  assert.throws(() => form.filterFrostIntegrationPayload(retained, null), /unavailable/);
  form.applyFrostIntegrationMode(false);
  assert.equal(getElement('int-legacy-interaction').style.display, '');
  assert.equal(getElement('int-hermes-key').closest().style.display, '');
  form.applyFrostIntegrationMode(null);
  assert.equal(getElement('save-integrations-btn').disabled, true);
  assert.match(getElement('int-frost-legacy-status').textContent, /saving is disabled/);
  assert.ok(source.includes('JSON.stringify(filterFrostIntegrationPayload(data, frostNativeMode))'));
  const loadStart = source.indexOf('  async function loadIntegrations() {');
  const loadEnd = source.indexOf('\n  // The badge deliberately', loadStart);
  assert.ok(loadStart > 0 && loadEnd > loadStart);
  const retiredFieldIds = new Set([
    ...vm.runInContext('[...FROST_LEGACY_FIELDS]', form),
    'int-ai-provider-name', 'int-voice-chat-provider', 'int-anthropic-key', 'int-anthropic-model',
  ]);
  const errors = [];
  const loadData = new Proxy(retained, {
    get(target, key) {
      if (retiredKeys.includes(key)) throw new Error('Retired setting was loaded: ' + key);
      return target[key];
    },
  });
  const loadContext = vm.createContext({
    frostNativeMode: true,
    refreshFrostRuntime: async () => {},
    fetch: async () => ({ json: async () => loadData }), headers: () => ({}),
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
  await loadContext.loadIntegrations();
  assert.deepEqual(errors, [], 'Native Admin load must not read retired settings or inputs');
  assert.equal(getElement('int-openai-key').value, '', 'Speech key keeps blank-means-unchanged behavior');
  assert.equal(getElement('int-localai-url').value, retained.localaiUrl, 'Writing assistant endpoint remains editable');
  assert.equal(getElement('int-tts-provider').value, retained.ttsProvider);
  console.log('Frost Admin runtime evidence: selected, disabled, unavailable, invalid response and secret-preservation controls passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
