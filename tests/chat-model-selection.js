'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  configuredModel,
  normalizeLocalModelCatalogue,
  selectChatModel,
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
assert.doesNotMatch(app, /dolphin-2\.6-mistral-7b/i);
assert.match(server, /resolveRequestChatModel\(\s*provider,\s*requestedModel/);
assert.match(server, /X-SNFX-AI-Model-Reconciled/);
assert.match(
  server,
  /if \('localaiChatModel' in body\) \{[\s\S]*?loadLocalChatModels[\s\S]*?selectChatModel/,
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
const admissionIndex = integrationsRoute.indexOf('const catalogue = await loadLocalChatModels');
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

console.log('chat-model-selection: all assertions passed');
