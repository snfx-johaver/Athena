'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  DEFAULT_MODELS,
  configuredModel,
  normalizeLocalModelCatalogue,
  selectChatModel,
  validateLocalChatModelUpdate,
} = require('../lib/chatModelSelection');
const { chatFailureMessage } = require('../public/js/chat-failure');

const integrations = {
  localaiChatModel: 'qwen3.8:27b-q4_K_M',
  openaiModel: 'gpt-4.1',
  anthropicModel: 'claude-sonnet-4-20250514',
};
const available = ['qwen3.8:27b-q4_K_M', 'local-fixture', 'llama3.2:latest'];
const isChatCapable = model => !model.includes('embed');

assert.equal(DEFAULT_MODELS.local, '');
for (const configured of ['', 'qwen3.8:27b-q4_K_M', 'alternate-local-fixture', 'ollama/Qwen3.8:27b-q4_K_M']) {
  assert.equal(configuredModel('local', { localaiChatModel: configured }), configured);
}
assert.equal(configuredModel('local', { localaiChatModel: 'llama3.2:latest' }), 'llama3.2:latest');
assert.equal(configuredModel('openai', { openaiModel: 'qwen-cloud-model' }), 'qwen-cloud-model');
for (const stale of ['qwen3.8:27b-q4_K_M', 'alternate-local-fixture']) {
  const migrated = selectChatModel({
    provider: 'local', requestedModel: stale, integrations,
    availableLocalModels: [...available, 'alternate-local-fixture'],
  });
  assert.equal(migrated.model, stale, 'installed Qwen is admitted without a model-family blacklist');
  assert.equal(migrated.reconciled, false);
}
assert.equal(selectChatModel({
  provider: 'local', requestedModel: 'qwen3.8:27b-q4_K_M', integrations,
  availableLocalModels: ['qwen3.8:27b-q4_K_M', 'llama3.2:latest'],
}).model, 'qwen3.8:27b-q4_K_M', 'an installed requested model does not depend on a second local model');
assert.equal(selectChatModel({
  provider: 'local', integrations: {}, availableLocalModels: available,
}).reason, 'model_not_configured', 'missing configuration must not invent a local model');

const topLevelCatalogue = normalizeLocalModelCatalogue(
  ['qwen3.8:27b-q4_K_M', 'local-fixture', { name: 'llama3.2:latest' }, { id: 'mistral:latest', owned_by: 'local' }],
  isChatCapable
);
assert.deepStrictEqual(topLevelCatalogue.models, [...available, 'mistral:latest']);
assert.deepStrictEqual(topLevelCatalogue.entries, [
  { id: 'qwen3.8:27b-q4_K_M' },
  { id: 'local-fixture' },
  { name: 'llama3.2:latest', id: 'llama3.2:latest' },
  { id: 'mistral:latest', owned_by: 'local' },
]);
const topLevelRuntime = selectChatModel({
  provider: 'local',
  requestedModel: 'qwen3.8:27b-q4_K_M',
  integrations,
  availableLocalModels: topLevelCatalogue.models,
  isChatCapable,
});
assert.strictEqual(
  topLevelRuntime.ok,
  true,
  'MUST-FAIL control: removing top-level catalogue support must reject a valid runtime model'
);
const topLevelAdminAdmission = selectChatModel({
  provider: 'local',
  requestedModel: 'llama3.2:latest',
  integrations: { ...integrations, localaiChatModel: 'llama3.2:latest' },
  availableLocalModels: topLevelCatalogue.models,
  isChatCapable,
});
assert.strictEqual(
  topLevelAdminAdmission.ok,
  true,
  'MUST-FAIL control: settings admission must accept an available model from a top-level catalogue'
);

const malformedCatalogue = normalizeLocalModelCatalogue(
  { object: 'list', models: [{ id: 'qwen3.8:27b-q4_K_M' }] },
  isChatCapable
);
assert.strictEqual(
  malformedCatalogue.ok,
  false,
  'MUST-FAIL control: malformed HTTP-200 catalogue shapes must not become confirmed empty inventory'
);
const malformedRuntime = selectChatModel({
  provider: 'local',
  requestedModel: 'qwen3.8:27b-q4_K_M',
  integrations,
  availableLocalModels: malformedCatalogue.models,
  isChatCapable,
});
assert.strictEqual(malformedRuntime.ok, false);
assert.strictEqual(malformedRuntime.reason, 'model_catalog_unavailable');
assert.notStrictEqual(malformedRuntime.reason, 'model_unavailable');
const malformedAdminAdmission = selectChatModel({
  provider: 'local',
  requestedModel: 'qwen3.8:27b-q4_K_M',
  integrations,
  availableLocalModels: malformedCatalogue.models,
  isChatCapable,
});
assert.strictEqual(
  malformedAdminAdmission.reason,
  'model_catalog_unavailable',
  'settings admission must reject malformed successful catalogues as unknown, not absent'
);

const malformedEntryCatalogue = normalizeLocalModelCatalogue(
  { data: [{}] },
  isChatCapable
);
assert.strictEqual(
  malformedEntryCatalogue.ok,
  false,
  'MUST-FAIL control: unidentifiable catalogue entries must not become confirmed empty inventory'
);
const malformedEntryRuntime = selectChatModel({
  provider: 'local',
  requestedModel: 'qwen3.8:27b-q4_K_M',
  integrations,
  availableLocalModels: malformedEntryCatalogue.models,
  isChatCapable,
});
assert.strictEqual(malformedEntryRuntime.reason, 'model_catalog_unavailable');
assert.notStrictEqual(malformedEntryRuntime.reason, 'model_unavailable');
assert.strictEqual(
  normalizeLocalModelCatalogue(
    { data: [{ id: 'qwen3.8:27b-q4_K_M' }, null] },
    isChatCapable
  ).ok,
  false,
  'mixed valid and malformed entries fail the entire catalogue closed'
);
for (const malformed of [[null], [42], ['']]) {
  assert.strictEqual(
    normalizeLocalModelCatalogue(malformed, isChatCapable).ok,
    false,
    `top-level malformed catalogue ${JSON.stringify(malformed)} must fail closed`
  );
}
for (const malformed of [
  [{ id: 42 }],
  [{ name: { bad: true } }],
  [{ id: true }],
  [{ id: null }],
  [{ id: 'qwen3.8:27b-q4_K_M' }, { name: false }],
]) {
  assert.strictEqual(
    normalizeLocalModelCatalogue(malformed, isChatCapable).ok,
    false,
    `non-string identifiers in ${JSON.stringify(malformed)} must fail closed`
  );
}

const nonChatOnlyCatalogue = normalizeLocalModelCatalogue(
  { data: [{ id: 'nomic-embed-text:latest' }] },
  isChatCapable
);
assert.strictEqual(nonChatOnlyCatalogue.ok, true);
assert.deepStrictEqual(nonChatOnlyCatalogue.models, []);
assert.deepStrictEqual(
  normalizeLocalModelCatalogue([], isChatCapable),
  { ok: true, entries: [], models: [] },
  'a genuinely empty supported catalogue is confirmed empty rather than malformed'
);

const stale = selectChatModel({
  provider: 'local',
  requestedModel: 'dolphin-2.6-mistral-7b',
  integrations,
  availableLocalModels: available,
  isChatCapable,
});
assert.deepStrictEqual(stale, {
  ok: true,
  model: 'qwen3.8:27b-q4_K_M',
  source: 'provider-config',
  reconciled: true,
  reason: 'stale_model',
});
assert.notStrictEqual(
  stale.model,
  'dolphin-2.6-mistral-7b',
  'MUST-FAIL control: a client-wins bypass would forward the retired model'
);

const availableControl = selectChatModel({
  provider: 'local',
  requestedModel: 'llama3.2:latest',
  integrations,
  availableLocalModels: available,
  isChatCapable,
});
assert.strictEqual(availableControl.ok, true);
assert.strictEqual(availableControl.model, 'llama3.2:latest');
assert.strictEqual(availableControl.reconciled, false);

const unavailableConfigured = selectChatModel({
  provider: 'local',
  requestedModel: 'dolphin-2.6-mistral-7b',
  integrations,
  availableLocalModels: ['llama3.2:latest'],
  isChatCapable,
});
assert.strictEqual(unavailableConfigured.ok, false);
assert.strictEqual(unavailableConfigured.status, 424);
assert.strictEqual(unavailableConfigured.reason, 'model_unavailable');
assert.strictEqual(unavailableConfigured.model, 'qwen3.8:27b-q4_K_M');

const providerMismatch = selectChatModel({
  provider: 'openai',
  requestedModel: 'qwen3.8:27b-q4_K_M',
  integrations,
  availableLocalModels: available,
  isChatCapable,
});
assert.strictEqual(providerMismatch.ok, true);
assert.strictEqual(providerMismatch.model, 'gpt-4.1');
assert.strictEqual(providerMismatch.reconciled, true);
assert.strictEqual(providerMismatch.reason, 'provider_model_mismatch');

const openclawOwned = selectChatModel({
  provider: 'openclaw-talk',
  requestedModel: 'dolphin-2.6-mistral-7b',
  integrations,
  availableLocalModels: available,
  isChatCapable,
});
assert.strictEqual(openclawOwned.ok, true);
assert.strictEqual(openclawOwned.model, '');
assert.strictEqual(openclawOwned.source, 'provider-owned');
assert.strictEqual(openclawOwned.reconciled, false);

const noCrossProviderFallback = selectChatModel({
  provider: 'local',
  requestedModel: 'dolphin-2.6-mistral-7b',
  integrations: { ...integrations, openaiModel: 'gpt-4.1' },
  availableLocalModels: [],
  isChatCapable,
});
assert.strictEqual(noCrossProviderFallback.ok, false);
assert.strictEqual(noCrossProviderFallback.provider, 'local');
assert.notStrictEqual(noCrossProviderFallback.model, configuredModel('openai', integrations));

const nonChat = selectChatModel({
  provider: 'local',
  requestedModel: 'nomic-embed-text:latest',
  integrations,
  availableLocalModels: ['nomic-embed-text:latest', 'qwen3.8:27b-q4_K_M'],
  isChatCapable,
});
assert.strictEqual(nonChat.ok, false);
assert.strictEqual(nonChat.status, 422);
assert.strictEqual(nonChat.reason, 'model_not_chat_capable');

const catalogueFailure = selectChatModel({
  provider: 'local',
  requestedModel: 'qwen3.8:27b-q4_K_M',
  integrations,
  isChatCapable,
});
assert.strictEqual(catalogueFailure.ok, false);
assert.strictEqual(catalogueFailure.status, 502);
assert.strictEqual(catalogueFailure.reason, 'model_catalog_unavailable');
assert.notStrictEqual(
  catalogueFailure.reason,
  unavailableConfigured.reason,
  'inventory unknown must remain distinct from confirmed model absence'
);
assert.notStrictEqual(
  catalogueFailure.status,
  unavailableConfigured.status,
  'inventory failure and confirmed absence must remain operationally distinguishable'
);

assert.match(
  chatFailureMessage(424, 'model_unavailable', 'local', false),
  /configured local chat model is not installed/i
);
assert.match(
  chatFailureMessage(424, 'model_unavailable', 'local', true),
  /voice chat model in settings/i
);

const root = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const admin = fs.readFileSync(path.join(root, 'public/js/admin.js'), 'utf8');
const selectionSource = fs.readFileSync(path.join(root, 'lib/chatModelSelection.js'), 'utf8');
const changedDefault = selectionSource.replace("return model;", "return model || 'local-fixture';");
assert.notEqual(changedDefault, selectionSource, 'mutation control must actually change the default');
const mutant = { exports: {} };
new Function('module', changedDefault)(mutant);
assert.throws(() => assert.equal(mutant.exports.configuredModel('local'), ''),
  'MUST-FAIL control: an implicit instance-specific default must fail the configuration contract');
assert.match(fs.readFileSync(path.join(root, 'public/js/frost/config.js'), 'utf8'), /CHAT_MODEL: ''/);
assert.match(fs.readFileSync(path.join(root, 'lib/writingAssistant.js'), 'utf8'), /getModel && getModel\(\)/,
  'the separate writing assistant uses its configured model');
const integrationsRouteStart = server.indexOf("app.put('/api/admin/integrations'");
const integrationsRouteEnd = server.indexOf("app.post('/api/admin/integrations/test-localai'", integrationsRouteStart);
const integrationsRoute = server.slice(integrationsRouteStart, integrationsRouteEnd);
function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  if (start === -1) return '';
  let depth = 0;
  let sawBrace = false;
  for (let index = start; index < source.length; index++) {
    if (source[index] === '{') {
      depth++;
      sawBrace = true;
    } else if (source[index] === '}') {
      depth--;
      if (sawBrace && depth === 0) return source.slice(start, index + 1);
    }
  }
  return '';
}
const selectionErrorSource = extractFunction(server, 'sendChatModelSelectionError');
assert.ok(selectionErrorSource);
const sendSelectionError = new Function(`${selectionErrorSource}; return sendChatModelSelectionError;`)();
const selectionResponse = {
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
};
sendSelectionError(selectionResponse, {
  status: 422, provider: 'openclaw', reason: 'model_unavailable',
  error: 'The selected OpenClaw model is unavailable',
});
assert.equal(selectionResponse.statusCode, 422);
assert.equal(selectionResponse.body.error, 'The selected OpenClaw model is unavailable');
sendSelectionError(selectionResponse, { status: 424, provider: 'local', reason: 'model_unavailable' });
assert.equal(selectionResponse.body.error, 'The configured local chat model is not installed');
const resolveChatModelStateSource = extractFunction(app, 'resolveChatModelState');
assert.ok(resolveChatModelStateSource);
const resolveChatModelState = new Function(
  `${resolveChatModelStateSource}; return resolveChatModelState;`
)();
const modelsFirst = resolveChatModelState('', '', ['llama3.2:latest', 'local-fixture'], false);
assert.strictEqual(modelsFirst, '');
assert.strictEqual(
  resolveChatModelState(modelsFirst, 'local-fixture', ['llama3.2:latest', 'local-fixture'], false),
  'local-fixture',
  'models-first then config must leave the visible and requested model on the configured model'
);
assert.strictEqual(
  resolveChatModelState('qwen3.8:27b-q4_K_M', 'qwen3.8:27b-q4_K_M', ['llama3.2:latest', 'local-fixture'], false),
  'qwen3.8:27b-q4_K_M',
  'an unavailable configured model remains visible instead of selecting a different installed model'
);
assert.strictEqual(
  resolveChatModelState('retired-model', 'retired-model', ['llama3.2:latest'], false),
  'retired-model',
  'an unavailable configured model must remain explicit'
);
assert.equal(resolveChatModelState('alternate-local-fixture', 'qwen3.8:27b-q4_K_M', available, true), 'alternate-local-fixture',
  'deliberate model pins are preserved, including unavailable models');
assert.equal(resolveChatModelState('llama3.2:latest', 'local-fixture', available, true), 'llama3.2:latest',
  'deliberate supported alternatives are preserved');
assert.equal(resolveChatModelState('qwen3.8:27b-q4_K_M', 'local-fixture', ['qwen3.8:27b-q4_K_M'], true), 'qwen3.8:27b-q4_K_M',
  'an explicit installed Qwen selection is preserved');
const localPickerFilter = server.match(/data:\s*(catalogue\.entries\.filter\(model => isChatCapableModelId\(model\.id\)\))/);
assert.ok(localPickerFilter);
const browserPickerFilter = app.match(/var chatModels = data\.data\.filter\(function\(m\) \{([^]*?)\}\);/);
assert.ok(browserPickerFilter, 'the actual browser picker filter must be extractable');
const filterBrowserModels = new Function('isChatCapableModelId', 'm', browserPickerFilter[1])
  .bind(null, isChatCapable);
assert.deepEqual([
  { id: 'qwen3.8:27b-q4_K_M' }, { id: 'ollama/qwen3.8:27b-q4_K_M' },
  { id: 'local-fixture' }, { id: 'nomic-embed-text:latest' },
].filter(filterBrowserModels).map(model => model.id),
['qwen3.8:27b-q4_K_M', 'ollama/qwen3.8:27b-q4_K_M', 'local-fixture'],
'the browser picker must admit installed chat models without a family blacklist');
const pickerEntries = new Function('catalogue', 'isChatCapableModelId',
  `return ${localPickerFilter[1]};`)(
  { entries: [{ id: 'alternate-local-fixture' }, { id: 'qwen3.8:27b-q4_K_M' }, { id: 'local-fixture' }, { id: 'llama3.2:latest' }] },
  isChatCapable
);
assert.deepEqual(pickerEntries.map(entry => entry.id), ['alternate-local-fixture', 'qwen3.8:27b-q4_K_M', 'local-fixture', 'llama3.2:latest']);
assert.deepEqual(new Function('catalogue', 'isChatCapableModelId',
  `return ${localPickerFilter[1]};`)(
  { entries: [{ id: 'qwen3.8:27b-q4_K_M' }] }, isChatCapable
), [{ id: 'qwen3.8:27b-q4_K_M' }], 'the picker exposes installed Qwen without inventing another model');
assert.match(app, /missingLocalOption\.textContent = currentModel \+ ' \(unavailable\)'/);
assert.doesNotMatch(app, /dolphin-2\.6-mistral-7b/i);
assert.match(server, /resolveRequestChatModel\(\s*provider,\s*requestedModel/);
assert.match(server, /X-SNFX-AI-Model-Reconciled/);
assert.match(
  server,
  /if \('localaiChatModel' in body\) \{[\s\S]*?validateLocalChatModelUpdate[\s\S]*?loadLocalChatModels/,
  'settings admission must validate a saved local chat model against the live catalogue'
);
assert.match(
  server,
  /normalizeLocalModelCatalogue\(data, isChatCapableModelId\)[\s\S]*?if \(!catalogue\.ok\)/,
  'runtime and settings admission must classify malformed successful catalogues as unknown'
);
assert.match(
  server,
  /data:\s*catalogue\.entries\.filter\(model => isChatCapableModelId\(model\.id\)\)/,
  'the browser model endpoint must return canonical id-bearing catalogue entries'
);
assert.match(
  app,
  /data\.data\.filter\(function\(m\)[\s\S]*?m && m\.id[\s\S]*?chatModels\.map\(function\(m\) \{ return m\.id; \}\)/,
  'the browser picker contract consumes canonical id-bearing entries'
);
assert.match(
  app,
  /availableChatModels = chatModels\.map[\s\S]*?reconcileChatModelState\(\)/,
  'catalogue resolution must update model state and the visible picker atomically'
);
assert.doesNotMatch(
  server,
  /Array\.isArray\(data && data\.data\)[\s\S]{0,200}:\s*\[\]/,
  'MUST-FAIL control: unsupported catalogue shapes must not silently become confirmed empty inventory'
);
assert.doesNotMatch(
  server,
  /if \('localaiChatModel' in body\) updated\.localaiChatModel[^;]*;\s*settings\.integrations = updated;/,
  'MUST-FAIL control: bounded-string persistence alone must not bypass catalogue admission'
);
const admissionIndex = integrationsRoute.indexOf('const admission = await validateLocalChatModelUpdate');
const redisSaveIndex = integrationsRoute.indexOf('saveSocialSettings(socialSettings)');
const redisEnvIndex = integrationsRoute.indexOf('process.env.REDIS_HOST');
assert.ok(admissionIndex !== -1 && redisSaveIndex !== -1 && redisEnvIndex !== -1);
assert.ok(
  admissionIndex < redisSaveIndex && admissionIndex < redisEnvIndex,
  'MUST-FAIL control: rejected model admission must return before Redis persistence or runtime mutation'
);
assert.match(admin, /data-model-state="unavailable"/);
assert.match(admin, /data-model-state="unknown"/);
assert.match(
  server,
  /if \(provider !== 'local'\) \{\s*return \{ ok: false, status: 400, chunks: null, label: '' \};/,
  'MCP classification must not fall through from an unsupported provider to local Ollama'
);

async function runAtomicityControls() {
  const resolverSource = extractFunction(server, 'resolveRequestChatModel');
  assert.ok(resolverSource);
  const routeCalls = [];
  let liveModels = ['local-fixture'];
  let nativeAdmission = { ok: true };
  const resolveModel = new Function(
    'getLocalAIBase', 'getLocalAIKey',
    'loadLocalChatModels', 'selectChatModel', 'isChatCapableModelId', 'validateOpenclawModel',
    `return async ${resolverSource};`
  )(() => 'http://ollama:11434', () => 'ollama-key',
    async (signal, options) => {
      routeCalls.push(options);
      return { ok: true, models: liveModels };
    }, selectChatModel, isChatCapable, async () => nativeAdmission);
  const nativeModel = await resolveModel('openclaw', 'github-copilot/gpt-5-mini', integrations);
  assert.strictEqual(nativeModel.model, 'github-copilot/gpt-5-mini');
  assert.strictEqual(nativeModel.reconciled, false);
  nativeAdmission = { ok: false, status: 503, reason: 'model_catalog_unavailable' };
  assert.strictEqual((await resolveModel('openclaw-talk', 'github-copilot/gpt-5-mini', integrations)).status, 503);
  nativeAdmission = { ok: false, status: 422, reason: 'model_unavailable' };
  assert.strictEqual((await resolveModel('openclaw', 'unknown/model', integrations)).status, 422);
  assert.strictEqual((await resolveModel('openclaw', '', integrations)).model, '');
  const selectedLocal = await resolveModel('local', 'local-fixture', integrations);
  assert.strictEqual(selectedLocal.model, 'local-fixture');
  assert.deepStrictEqual(routeCalls.pop(), { baseUrl: 'http://ollama:11434', apiKey: 'ollama-key' });
  for (const config of [{ localaiChatModel: 'local-fixture' }]) {
    assert.strictEqual((await resolveModel('local', '', config)).model, 'local-fixture');
    assert.deepStrictEqual(routeCalls.pop(), { baseUrl: 'http://ollama:11434', apiKey: 'ollama-key' });
  }
  liveModels = ['qwen3.8:27b-q4_K_M'];
  assert.strictEqual((await resolveModel('local', 'qwen3.8:27b-q4_K_M', integrations)).model, 'qwen3.8:27b-q4_K_M');
  assert.deepStrictEqual(routeCalls.pop(), { baseUrl: 'http://ollama:11434', apiKey: 'ollama-key' });
  assert.strictEqual((await resolveModel('local', '', {})).reason, 'model_not_configured');
  routeCalls.pop();
  liveModels = ['llama3.2:latest'];
  assert.strictEqual((await resolveModel('local', 'llama3.2:latest', integrations)).model, 'llama3.2:latest');
  assert.deepStrictEqual(routeCalls.pop(), { baseUrl: 'http://ollama:11434', apiKey: 'ollama-key' });
  const missingLocal = await resolveModel('local', 'local-fixture', integrations);
  assert.strictEqual(missingLocal.ok, false);
  assert.strictEqual(missingLocal.reason, 'model_unavailable');

  async function combinedSave(catalogue) {
    let persistedSocialSettings = '{"redis":{"host":"sentinel","port":6379}}';
    const runtimeEnv = {
      REDIS_HOST: 'sentinel',
      REDIS_PORT: '6379',
    };
    const result = await validateLocalChatModelUpdate({
      requestedModel: 'qwen3.8:27b-q4_K_M',
      integrations,
      loadCatalogue: async () => catalogue,
      isChatCapable,
    });
    if (result.ok) {
      persistedSocialSettings = '{"redis":{"host":"changed","port":6380}}';
      runtimeEnv.REDIS_HOST = 'changed';
      runtimeEnv.REDIS_PORT = '6380';
    }
    return { result, persistedSocialSettings, runtimeEnv };
  }

  const rejected = await combinedSave({ ok: true, models: [] });
  assert.strictEqual(rejected.result.ok, false);
  assert.strictEqual(rejected.persistedSocialSettings, '{"redis":{"host":"sentinel","port":6379}}');
  assert.deepStrictEqual(rejected.runtimeEnv, {
    REDIS_HOST: 'sentinel',
    REDIS_PORT: '6379',
  });

  const accepted = await combinedSave({ ok: true, models: ['qwen3.8:27b-q4_K_M'] });
  assert.strictEqual(accepted.result.ok, true);
  assert.strictEqual(accepted.persistedSocialSettings, '{"redis":{"host":"changed","port":6380}}');
  assert.deepStrictEqual(accepted.runtimeEnv, {
    REDIS_HOST: 'changed',
    REDIS_PORT: '6380',
  }, 'positive control: the harness must observe side effects after accepted admission');
}

runAtomicityControls()
  .then(() => console.log('chat-model-selection: all assertions passed'))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
