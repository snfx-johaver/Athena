'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  configuredModel,
  normalizeLocalModelCatalogue,
  selectChatModel,
  validateLocalChatModelUpdate,
} = require('../lib/chatModelSelection');
const { chatFailureMessage } = require('../public/js/chat-failure');

const integrations = {
  localaiChatModel: 'qwen3:8b',
  openaiModel: 'gpt-4.1',
  anthropicModel: 'claude-sonnet-4-20250514',
};
const available = ['qwen3:8b', 'llama3.2:latest'];
const isChatCapable = model => !model.includes('embed');

const topLevelCatalogue = normalizeLocalModelCatalogue(
  ['qwen3:8b', { name: 'llama3.2:latest' }, { id: 'mistral:latest', owned_by: 'local' }],
  isChatCapable
);
assert.deepStrictEqual(topLevelCatalogue.models, [...available, 'mistral:latest']);
assert.deepStrictEqual(topLevelCatalogue.entries, [
  { id: 'qwen3:8b' },
  { name: 'llama3.2:latest', id: 'llama3.2:latest' },
  { id: 'mistral:latest', owned_by: 'local' },
]);
const topLevelRuntime = selectChatModel({
  provider: 'local',
  requestedModel: 'qwen3:8b',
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
  { object: 'list', models: [{ id: 'qwen3:8b' }] },
  isChatCapable
);
assert.strictEqual(
  malformedCatalogue.ok,
  false,
  'MUST-FAIL control: malformed HTTP-200 catalogue shapes must not become confirmed empty inventory'
);
const malformedRuntime = selectChatModel({
  provider: 'local',
  requestedModel: 'qwen3:8b',
  integrations,
  availableLocalModels: malformedCatalogue.models,
  isChatCapable,
});
assert.strictEqual(malformedRuntime.ok, false);
assert.strictEqual(malformedRuntime.reason, 'model_catalog_unavailable');
assert.notStrictEqual(malformedRuntime.reason, 'model_unavailable');
const malformedAdminAdmission = selectChatModel({
  provider: 'local',
  requestedModel: 'qwen3:8b',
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
  requestedModel: 'qwen3:8b',
  integrations,
  availableLocalModels: malformedEntryCatalogue.models,
  isChatCapable,
});
assert.strictEqual(malformedEntryRuntime.reason, 'model_catalog_unavailable');
assert.notStrictEqual(malformedEntryRuntime.reason, 'model_unavailable');
assert.strictEqual(
  normalizeLocalModelCatalogue(
    { data: [{ id: 'qwen3:8b' }, null] },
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
  [{ id: 'qwen3:8b' }, { name: false }],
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
  model: 'qwen3:8b',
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
assert.strictEqual(unavailableConfigured.model, 'qwen3:8b');

const providerMismatch = selectChatModel({
  provider: 'openai',
  requestedModel: 'qwen3:8b',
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
  availableLocalModels: ['nomic-embed-text:latest', 'qwen3:8b'],
  isChatCapable,
});
assert.strictEqual(nonChat.ok, false);
assert.strictEqual(nonChat.status, 422);
assert.strictEqual(nonChat.reason, 'model_not_chat_capable');

const catalogueFailure = selectChatModel({
  provider: 'local',
  requestedModel: 'qwen3:8b',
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
const resolveChatModelStateSource = extractFunction(app, 'resolveChatModelState');
assert.ok(resolveChatModelStateSource);
const resolveChatModelState = new Function(
  `${resolveChatModelStateSource}; return resolveChatModelState;`
)();
const modelsFirst = resolveChatModelState('', '', ['llama3.2:latest', 'qwen3:8b'], false);
assert.strictEqual(modelsFirst, 'llama3.2:latest');
assert.strictEqual(
  resolveChatModelState(modelsFirst, 'qwen3:8b', ['llama3.2:latest', 'qwen3:8b'], false),
  'qwen3:8b',
  'models-first then config must leave the visible and requested model on the configured model'
);
assert.strictEqual(
  resolveChatModelState('qwen3:8b', 'qwen3:8b', ['llama3.2:latest', 'qwen3:8b'], false),
  'qwen3:8b',
  'config-first then models must resolve to the same configured model'
);
assert.strictEqual(
  resolveChatModelState('retired-model', 'retired-model', ['llama3.2:latest'], false),
  'llama3.2:latest',
  'an unavailable configured model must visibly fall back to the first available model'
);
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
  const { copilotChatConfig, loadCopilotChatModels } = require('../lib/copilotChat');
  assert.deepStrictEqual(copilotChatConfig({}), { configured: false });
  const copilotEnv = { COPILOT_CHAT_URL: 'http://copilot:18003', COPILOT_CHAT_API_TOKEN: 'sidecar-only' };
  let catalogBody = { data: [{ id: 'copilot/gpt-test', name: 'Test model', privateField: 'not-forwarded' }] };
  const fetchCopilot = async (url, init) => {
    assert.strictEqual(url, 'http://copilot:18003/v1/models');
    assert.strictEqual(init.headers.Authorization, 'Bearer sidecar-only');
    return { ok: true, json: async () => catalogBody };
  };
  const copilotModels = await loadCopilotChatModels({ env: copilotEnv, fetchImpl: fetchCopilot });
  assert.deepStrictEqual(copilotModels.entries, [{ id: 'copilot/gpt-test', name: 'Test model', owned_by: 'github-copilot' }]);
  catalogBody = { data: [{ id: 'untrusted-model' }] };
  assert.strictEqual((await loadCopilotChatModels({ env: copilotEnv, fetchImpl: fetchCopilot })).ok, false);
  assert.strictEqual((await loadCopilotChatModels({ env: {} })).reason, 'not_configured');
  assert.strictEqual((await loadCopilotChatModels({
    env: copilotEnv, fetchImpl: async () => ({ ok: false, status: 401 }),
  })).ok, false);
  const { localChatEndpoint } = require('../lib/aiChatOptions');
  const resolverSource = extractFunction(server, 'resolveRequestChatModel');
  assert.ok(resolverSource);
  const routeCalls = [];
  let liveModels = ['nemotron'];
  let copilotCatalogue = { ok: true, models: ['copilot/gpt-test'] };
  const runtime = { env: { NEMOTRON_BASE_URL: 'http://vllm:8000' } };
  const resolveModel = new Function(
    'process', 'localChatEndpoint', 'getLocalAIBase', 'getLocalAIKey',
    'loadLocalChatModels', 'selectChatModel', 'isChatCapableModelId', 'loadCopilotChatModels',
    `return async ${resolverSource};`
  )(runtime, localChatEndpoint, () => 'http://ollama:11434', () => 'ollama-key',
    async (signal, options) => {
      routeCalls.push(options);
      return { ok: true, models: liveModels };
    }, selectChatModel, isChatCapable, async () => copilotCatalogue);
  const selectedNemotron = await resolveModel('local', 'nemotron', integrations);
  assert.strictEqual(selectedNemotron.model, 'nemotron');
  assert.deepStrictEqual(routeCalls.pop(), { baseUrl: 'http://vllm:8000', apiKey: '' });
  liveModels = ['qwen3:8b'];
  assert.strictEqual((await resolveModel('local', 'qwen3:8b', integrations)).model, 'qwen3:8b');
  assert.deepStrictEqual(routeCalls.pop(), { baseUrl: 'http://ollama:11434', apiKey: 'ollama-key' });
  const missingNemotron = await resolveModel('local', 'nemotron', integrations);
  assert.strictEqual(missingNemotron.ok, false);
  assert.strictEqual(missingNemotron.reason, 'model_unavailable');
  delete runtime.env.NEMOTRON_BASE_URL;
  assert.strictEqual((await resolveModel('local', 'nemotron', integrations)).status, 424);
  assert.strictEqual((await resolveModel('github-copilot', 'copilot/gpt-test', integrations)).model, 'copilot/gpt-test');
  assert.strictEqual((await resolveModel('github-copilot', 'copilot/not-authorized', integrations)).status, 422);
  copilotCatalogue = { ok: false, reason: 'model_catalog_unavailable' };
  assert.strictEqual((await resolveModel('github-copilot', 'copilot/gpt-test', integrations)).status, 424);

  async function combinedSave(catalogue) {
    let persistedSocialSettings = '{"redis":{"host":"sentinel","port":6379}}';
    const runtimeEnv = {
      REDIS_HOST: 'sentinel',
      REDIS_PORT: '6379',
    };
    const result = await validateLocalChatModelUpdate({
      requestedModel: 'qwen3:8b',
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

  const accepted = await combinedSave({ ok: true, models: ['qwen3:8b'] });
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
