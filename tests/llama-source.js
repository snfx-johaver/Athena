'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { admitEndpoint, localModel, loadLocalModel, fetchLocalInference, applicationEndpoint, applicationKey,
  applicationSettingsPatch, connectionBase, embeddingEndpoint, embeddingKey } = require('../lib/llamaConnection');
const { migrateLlamaSettings, migrateLlamaBundle } = require('../lib/llamaSettingsMigration');
const { applyLlamaBundle } = require('../lib/llamaSettingsApplicator');
const { createLlamaExplorer, nativeConnection } = require('../lib/llamaExplorer');
const { createLlamaModelManager } = require('../lib/llamaModelManager');
const { createModelWarmer } = require('../lib/modelWarmer');
const { inspect, assertControls } = require('../scripts/check-model-source.cjs');

async function main() {
  const provider = { baseUrl: 'http://127.0.0.1:8080/v1', api: 'openai-completions',
    models: [{ id: 'local-model' }] };
  const resolved = { valid: true, config: { models: { providers: { llama: provider } } } };
  const modelConfig = { models: { providers: { llama: { ...provider, apiKey: 'fixture-secret',
    models: [{ id: 'local-model', contextWindow: 8192, maxTokens: 1024, reasoning: false,
      input: ['text', 'image'], cost: { input: 0, output: 1 }, apiKey: 'must-not-leak' }] } } },
  agents: { defaults: { models: { 'llama/local-model': { params: {
    temperature: 0.3, topP: 0.8, headers: { authorization: 'must-not-leak' },
  } } } } } };
  const native = nativeConnection({ valid: true, config: modelConfig });
  const settingsExplorer = createLlamaExplorer({ resolveConnection: async () => native, fetchImpl: async url =>
    Response.json(url.endsWith('/models') ? { data: [{ id: 'local-model' }] } : {}) });
  const details = await settingsExplorer.getDetails('local-model');
  assert.deepEqual(details.configured, { contextWindow: 8192, maxTokens: 1024, reasoning: false,
    input: ['text', 'image'], cost: { input: 0, output: 1 }, sampling: { temperature: 0.3, topP: 0.8 } });
  assert.doesNotMatch(JSON.stringify(await settingsExplorer.getOverview()), /fixture-secret|must-not-leak|apiKey|authorization/);
  const malformed = structuredClone(modelConfig);
  malformed.models.providers.llama.models.push({ id: 'local-model' });
  const malformedNative = nativeConnection({ valid: true, config: malformed });
  const malformedExplorer = createLlamaExplorer({ resolveConnection: async () => malformedNative, fetchImpl: async url =>
    Response.json(url.endsWith('/models') ? { data: [{ id: 'local-model' }] } : {}) });
  assert.equal((await malformedExplorer.getDetails('local-model')).modelSettingsError, 'duplicate_native_model');
  for (const host of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.1', '[::1]']) {
    assert.ok(await admitEndpoint('http://' + host + ':8080'));
    assert.ok(await admitEndpoint('http://' + host + ':8080', {
      configuredEndpoint: 'http://' + host + ':8080/v1',
    }));
  }
  for (const host of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '169.254.1.1', '[fc00::1]']) {
    await assert.rejects(admitEndpoint('http://' + host + ':8080'), /not_local/);
    await assert.rejects(admitEndpoint('http://' + host + ':8080', {
      configuredEndpoint: 'http://' + host + ':8080/v1',
    }), /not_local/);
  }
  await assert.rejects(admitEndpoint('http://mixed.example', {
    configuredEndpoint: 'http://mixed.example/v1',
    lookupImpl: async () => [{ address: '127.0.0.1' }, { address: '1.1.1.1' }],
  }), /not_local/);
  assert.equal(await admitEndpoint('http://model-service:8080', {
    configuredEndpoint: 'http://model-service:8080/v1',
    lookupImpl: async () => [{ address: '10.0.0.2' }, { address: '192.168.1.2' }],
  }), 'http://model-service:8080/v1');
  for (const url of ['http://u:p@localhost', 'http://localhost/v1?key=x', 'file:///model', 'http://localhost/other']) {
    await assert.rejects(admitEndpoint(url), /invalid/);
  }
  assert.equal(await localModel('llama/local-model', resolved), 'llama/local-model');
  assert.equal(await localModel('frontier/local-model', resolved), null);
  await assert.rejects(localModel('llama/local-model', { valid: true, config: {} }), /configuration_invalid/);
  let admissionConnectionsClosed = 0;
  const connectForAdmission = async options => {
    assert.deepEqual(options.scopes, ['operator.admin']);
    assert.equal(options.requireExistingScopes, true);
    return {
      request: async (method, params) => {
        assert.equal(method, 'config.get');
        assert.deepEqual(params, {});
        return resolved;
      },
      stop: async () => { admissionConnectionsClosed++; },
    };
  };
  assert.equal(await loadLocalModel('llama/local-model', connectForAdmission), 'llama/local-model');
  await assert.rejects(loadLocalModel('llama/missing', connectForAdmission), /configuration_invalid/);
  assert.equal(admissionConnectionsClosed, 2);
  for (const snapshot of [
    { valid: true, config: { models: { providers: { llama: { apiKey: '__OPENCLAW_REDACTED__' } } } } },
    { valid: true, config: { models: { providers: { llama: { ...provider,
      models: [{ id: 'local-model' }, { id: 'local-model' }] } } } } },
  ]) {
    await assert.rejects(loadLocalModel('llama/local-model', async options => {
      assert.equal(options.requireExistingScopes, true);
      return { request: async () => snapshot, stop: async () => { admissionConnectionsClosed++; } };
    }), /configuration_invalid/);
  }
  await assert.rejects(loadLocalModel('llama/local-model', async () => {
    throw new Error('fixture-admin-grant-required');
  }), /fixture-admin-grant-required/);
  await assert.rejects(loadLocalModel('llama/local-model', async () => ({
    request: async () => { throw new Error('fixture-config-unavailable'); },
    stop: async () => { admissionConnectionsClosed++; },
  })), /fixture-config-unavailable/);
  assert.equal(admissionConnectionsClosed, 5);
  const publicConfig = structuredClone(resolved);
  publicConfig.config.models.providers.llama.baseUrl = 'http://8.8.8.8/v1';
  await assert.rejects(localModel('llama/local-model', publicConfig), /not_local/);
  const configured = { llamaUrl: 'http://models.example:8080', localaiUrl: 'http://old.example:9000',
    localaiKey: 'fixture-old-key' };
  assert.equal(applicationEndpoint(configured, {}), 'http://models.example:8080');
  assert.equal(applicationKey(configured, {}), '', 'a retired endpoint key must not follow the canonical URL');
  assert.equal(applicationKey({ ...configured, llamaKey: 'fixture-new-key' }, {}), 'fixture-new-key');
  const changedEndpoint = applicationSettingsPatch({ llamaUrl: 'http://127.0.0.1:8080', llamaKey: 'fixture-old-key' },
    { localaiUrl: 'http://127.0.0.2:8080', localaiKey: '\u2022\u2022\u2022\u2022' }, {});
  assert.equal(applicationKey(changedEndpoint, {}), '');
  const protectedChange = require('../lib/instanceSettingsPersistence').protectSettings(
    { integrations: changedEndpoint }, { encrypt: () => assert.fail('No stale key should be encrypted') });
  assert.deepEqual(protectedChange.clearSecrets, ['llamaKey', 'localaiKey']);
  const explicitNewKey = applicationSettingsPatch(changedEndpoint, { llamaKey: 'fixture-new-key' }, {});
  assert.equal(applicationKey(explicitNewKey, {}), 'fixture-new-key');
  assert.throws(() => applicationEndpoint({ ...configured, localInferenceProvider: 'llama' }, {}), /alias_mismatch/);
  const stored = { llamaUrl: 'http://models.example:8080', localInferenceProvider: 'llama' };
  assert.equal(applicationEndpoint(stored, { LOCALAI_BASE_URL: 'http://old.example:9000' }), 'http://models.example:8080',
    'a stale legacy environment alias must not override the stored canonical endpoint');
  assert.throws(() => applicationEndpoint({ localInferenceProvider: 'llama', llamaUrl: '' },
    { LLAMA_BASE_URL: 'http://models.example:8080', LOCALAI_BASE_URL: 'http://old.example:9000' }), /alias_mismatch/);
  const configuredPublic = structuredClone(resolved);
  configuredPublic.config.models.providers.llama.baseUrl = applicationEndpoint(configured, {});
  assert.equal(await localModel('llama/local-model', configuredPublic,
    { configuredEndpoint: () => applicationEndpoint(configured, {}),
      lookupImpl: async () => [{ address: '10.0.0.2' }] }), 'llama/local-model');
  await assert.rejects(localModel('llama/local-model', configuredPublic,
    { configuredEndpoint: () => applicationEndpoint(configured, {}),
      lookupImpl: async () => [{ address: '8.8.8.8' }] }), /not_local/);
  await assert.rejects(localModel('llama/local-model', { valid: true, config: { agents: {} } },
    { configuredEndpoint: configured.llamaUrl }), /configuration_invalid/,
  'an app endpoint cannot invent an omitted native provider mapping');
  await assert.rejects(admitEndpoint('http://slow.example', { lookupTimeoutMs: 5,
    lookupImpl: () => new Promise(() => {}) }), /lookup_timeout/);
  for (const route of ['/models', '/chat/completions', '/embeddings']) {
    await assert.rejects(fetchLocalInference('http://8.8.8.8', route, {}, {
      fetchImpl: () => assert.fail('Public local-inference requests must never reach transport'),
    }), /not_local/);
    const response = await fetchLocalInference('http://127.0.0.1:8080/v1', route,
      { redirect: 'follow', headers: { Authorization: 'Bearer fixture-key' } }, {
        fetchImpl: async (url, init) => {
          assert.equal(url, 'http://127.0.0.1:8080/v1' + route);
          assert.equal(init.redirect, 'error');
          assert.equal(init.headers.Authorization, 'Bearer fixture-key');
          return { ok: true };
        },
      });
    assert.equal(response.ok, true);
  }
  const cancelled = new AbortController();
  await assert.rejects(fetchLocalInference('http://private.example', '/chat/completions',
    { signal: cancelled.signal }, {
      lookupImpl: async () => {
        cancelled.abort(new Error('fixture_cancelled'));
        return [{ address: '10.0.0.2' }];
      },
      fetchImpl: () => assert.fail('Cancellation during admission must prevent transport'),
    }), /fixture_cancelled/);
  const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const admissionSource = serverSource.slice(serverSource.indexOf('async function resolveNativeLocalModel('),
    serverSource.indexOf('async function validateOpenclawModel('));
  assert.ok(admissionSource.startsWith('async function resolveNativeLocalModel('));
  const resolveNativeLocalModel = new Function('connectGateway', 'getGatewayEnv', 'DATA_DIR', 'pkg',
    'loadLocalModel', 'getLocalAIBase', admissionSource + '\nreturn resolveNativeLocalModel;')(
    async options => {
      assert.deepEqual(options.scopes, ['operator.admin']);
      assert.equal(options.requireExistingScopes, true);
      return connectForAdmission(options);
    }, () => ({}), 'fixture-directory', { version: 'fixture' }, loadLocalModel,
    () => 'http://127.0.0.1:8080');
  assert.equal(await resolveNativeLocalModel('llama/local-model'), 'llama/local-model');
  const socialSource = fs.readFileSync(path.join(__dirname, '..', 'social', 'router.js'), 'utf8');
  const socialHelpers = socialSource.slice(socialSource.indexOf('let readEmbeddingIntegrations'),
    socialSource.indexOf('function saveSocialSettings'));
  const socialEnv = { LOCALAI_BASE_URL: 'http://127.0.0.1:19000', LOCALAI_API_KEY: 'fixture-retired-key' };
  const socialSettings = { embeddings: { model: 'nomic-embed', dimensions: 2 } };
  const socialConnection = new Function('require', 'process', 'loadSocialSettings',
    socialHelpers + '\nreturn { configureEmbeddingIntegrations, embeddingConfig };')(
    require, { env: socialEnv }, () => socialSettings);
  assert.equal(socialConnection.embeddingConfig().baseUrl, socialEnv.LOCALAI_BASE_URL,
    'standalone Social preserves its explicitly configured environment connection');
  let savedIntegrations = { llamaUrl: 'http://127.0.0.1:8080', llamaKey: 'fixture-chat-key',
    llamaEmbeddingUrl: 'http://127.0.0.1:8082' };
  const socialWiring = serverSource.match(/social\.configureEmbeddingIntegrations\(\(\) => readJSON\('settings\.json'\)\.integrations \|\| \{\}\);/);
  assert.ok(socialWiring, 'the app supplies Social with the current persisted integrations reader');
  new Function('social', 'readJSON', socialWiring[0])(socialConnection, () => ({ integrations: savedIntegrations }));
  const socialConfig = socialConnection.embeddingConfig(socialSettings, {});
  assert.equal(socialConfig.baseUrl, savedIntegrations.llamaEmbeddingUrl,
    'saved embedding settings must win over the retired environment endpoint');
  assert.equal(socialConfig.apiKey, '', 'the dedicated endpoint must not receive the chat or retired key');
  const socialFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      assert.equal(url, 'http://127.0.0.1:8082/v1/embeddings');
      assert.equal(init.headers.Authorization, undefined);
      assert.deepEqual(JSON.parse(init.body), { input: 'private fixture', model: 'nomic-embed' });
      return { ok: true, json: async () => ({ data: [{ embedding: [0.2, 0.4] }] }) };
    };
    assert.deepEqual(await require('../social/embeddings').generateEmbedding('private fixture', socialConfig), [0.2, 0.4]);
  } finally { globalThis.fetch = socialFetch; }
  savedIntegrations = { llamaUrl: 'http://127.0.0.1:8084', llamaKey: 'fixture-current-key' };
  assert.equal(socialConnection.embeddingConfig().baseUrl, savedIntegrations.llamaUrl,
    'later Admin changes are read without restarting Social');
  assert.equal(socialConnection.embeddingConfig().apiKey, savedIntegrations.llamaKey);
  socialConnection.configureEmbeddingIntegrations(() => { throw new Error('fixture_settings_unavailable'); });
  assert.throws(() => socialConnection.embeddingConfig(), /fixture_settings_unavailable/,
    'a failed settings read must not silently reuse the retired environment endpoint');
  const catalogueSource = serverSource.match(/async function loadLocalChatModels\([\s\S]*?\n\}/);
  assert.ok(catalogueSource);
  const loadCatalogue = new Function('fetchLocalInference', 'getLocalAIBase', 'getLocalAIKey',
    'return (' + catalogueSource[0] + ')')(fetchLocalInference, () => 'http://8.8.8.8', () => 'fixture-key');
  assert.deepEqual(await loadCatalogue(), { ok: false, status: 0, reason: 'llama_endpoint_not_local' });
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = () => assert.fail('Public embeddings must fail before transport');
    await assert.rejects(require('../social/embeddings').generateEmbedding('private fixture', {
      db: {}, baseUrl: 'http://8.8.8.8', apiKey: 'fixture-key', model: 'embedding',
    }), /not_local/);
  } finally { globalThis.fetch = originalFetch; }
  const blockedProbe = await require('../lib/architectureStatus').probeAll({
    endpoints: { llamaUrl: 'http://8.8.8.8' },
    fetchImpl: () => assert.fail('Public inference probes must not reach transport'),
  });
  assert.equal(blockedProbe.probes.llama.state, 'unknown');
  assert.equal(blockedProbe.probes.llama.reason, 'llama_endpoint_not_local');

  const source = { note: 'previous/local-model is historical prose',
    models: { providers: { previous: { baseUrl: 'http://127.0.0.1:9000', models: [{ id: 'local-model' }] } } },
    agents: { defaults: { model: { primary: 'previous/local-model', fallbacks: ['cloud/other'] },
      models: { 'previous/local-model': { params: { temperature: 0 } } } },
    entries: { specialist: { model: 'previous/local-model', tools: { allow: ['read'] } } } },
    tools: { byProvider: { previous: { deny: ['image_generate'] } } } };
  const original = structuredClone(source);
  const plan = { legacyEndpoint: 'http://127.0.0.1:9000', targetProvider: provider };
  const migrated = migrateLlamaSettings(source, plan);
  assert.deepEqual(source, original);
  assert.equal(migrated.config.agents.defaults.model.primary, 'llama/local-model');
  assert.equal(migrated.config.agents.entries.specialist.model, 'llama/local-model');
  assert.deepEqual(migrated.config.tools.byProvider.llama, { deny: ['image_generate'] });
  assert.equal(migrated.config.note, original.note);
  assert.deepEqual(migrateLlamaSettings(migrated.config, plan), { config: migrated.config, changed: false });
  const ambiguous = structuredClone(source);
  ambiguous.models.providers.duplicate = structuredClone(source.models.providers.previous);
  assert.throws(() => migrateLlamaSettings(ambiguous, plan), /ambiguous/);
  assert.throws(() => migrateLlamaSettings(source, { ...plan,
    targetProvider: { ...provider, models: [{ id: 'different-model' }] } }), /model_mapping/);
  const unresolved = structuredClone(source);
  unresolved.agents.entries.specialist.$include = '/private/config.json';
  assert.throws(() => migrateLlamaSettings(unresolved, plan), /unresolved/);
  const bundle = { openclaw: structuredClone(source), databaseRows: [
    { scope: 'system', setting_key: 'settings', value: { integrations: {
      localaiUrl: plan.legacyEndpoint, localaiChatModel: 'local-model', localaiPipelineModel: 'previous/local-model',
    }, untouched: true } },
    { scope: 'secrets', setting_key: 'integrations', value: { localaiKey: 'fixture-credential' } },
  ], cron: { version: 1, jobs: [{ id: 'one', model: 'previous/local-model',
    payload: { model: 'previous/local-model' }, schedule: { cron: '0 12 * * *' }, enabled: false }] } };
  bundle.openclaw.memory = { search: { provider: 'openai', model: 'old-embedding',
    remote: { baseUrl: plan.legacyEndpoint, apiKey: 'fixture-memory-credential' }, fallback: 'none' } };
  const embeddingProvider = { baseUrl: 'http://127.0.0.1:8082/v1', models: [{ id: 'served-embedding' }] };
  const mappedPlan = { ...plan, targetProvider: { ...provider, models: [{ id: 'served-chat' }] },
    embeddingProvider, embeddingModel: 'served-embedding',
    modelMap: { 'previous/local-model': 'served-chat' },
    clearApplicationCredential: true, clearMemoryCredential: true };
  const bundleBefore = structuredClone(bundle);
  assert.throws(() => migrateLlamaBundle(bundle, { ...mappedPlan, clearMemoryCredential: false }), /credential_decision/);
  assert.throws(() => migrateLlamaBundle(bundle, { ...mappedPlan, clearApplicationCredential: false }), /credential_decision/);
  assert.throws(() => migrateLlamaBundle(bundle, { ...mappedPlan, modelMap: {} }), /model_mapping/);
  // Embeddings must never resolve to the chat endpoint, and must be configured.
  assert.throws(() => migrateLlamaBundle(bundle, { ...mappedPlan, embeddingProvider: undefined }), /embedding_provider_required/);
  assert.throws(() => migrateLlamaBundle(bundle, { ...mappedPlan,
    embeddingProvider: { ...embeddingProvider, baseUrl: provider.baseUrl } }), /embeddings_resolve_to_chat/);
  assert.throws(() => migrateLlamaBundle(bundle, { ...mappedPlan, embeddingModel: 'missing' }), /memory_model_mapping/);
  const migratedBundle = migrateLlamaBundle(bundle, mappedPlan);
  assert.deepEqual(bundle, bundleBefore);
  assert.equal(migratedBundle.bundle.openclaw.agents.defaults.model.primary, 'llama/served-chat');
  assert.equal(migratedBundle.bundle.databaseRows[0].value.integrations.localaiChatModel, 'served-chat');
  assert.equal(migratedBundle.bundle.databaseRows[0].value.integrations.llamaUrl, 'http://127.0.0.1:8080');
  assert.equal(migratedBundle.bundle.databaseRows[0].value.integrations.llamaEmbeddingUrl, 'http://127.0.0.1:8082');
  assert.equal(migratedBundle.bundle.databaseRows[1].value.localaiKey, undefined);
  assert.equal(migratedBundle.bundle.cron.jobs[0].payload.model, 'llama/served-chat');
  assert.equal(migratedBundle.bundle.cron.jobs[0].enabled, false);
  assert.deepEqual(migratedBundle.bundle.openclaw.memory.search, { provider: 'openai', model: 'served-embedding',
    remote: { baseUrl: connectionBase(embeddingProvider.baseUrl) }, fallback: 'none' });
  assert.notEqual(migratedBundle.bundle.openclaw.memory.search.remote.baseUrl, connectionBase(provider.baseUrl));
  const migratedIntegrations = migratedBundle.bundle.databaseRows[0].value.integrations;
  assert.equal(embeddingEndpoint(migratedIntegrations, { LLAMA_BASE_URL: 'http://127.0.0.1:8080' }), 'http://127.0.0.1:8082');
  assert.equal(applicationEndpoint(migratedIntegrations, {}), 'http://127.0.0.1:8080');
  assert.equal(embeddingKey({ ...migratedIntegrations, llamaKey: 'fixture' }, {}), '');
  const dedicatedEnv = { LLAMA_BASE_URL: 'http://127.0.0.1:8080', LLAMA_API_KEY: 'fixture-chat-key',
    ATHENA_DEDICATED_EMBEDDING_URL: 'http://127.0.0.1:8083/v1' };
  assert.equal(embeddingEndpoint({}, dedicatedEnv), 'http://127.0.0.1:8080');
  assert.equal(embeddingKey({}, dedicatedEnv), 'fixture-chat-key');
  assert.equal(embeddingEndpoint(migratedIntegrations, dedicatedEnv), 'http://127.0.0.1:8082');
  assert.equal(embeddingEndpoint({}, { ...dedicatedEnv, LLAMA_EMBEDDING_BASE_URL: 'http://127.0.0.1:8084' }),
    'http://127.0.0.1:8084');
  const optedIn = { ...dedicatedEnv, ATHENA_DEDICATED_EMBEDDING_ENABLED: 'true' };
  assert.equal(embeddingEndpoint(migratedIntegrations, optedIn), 'http://127.0.0.1:8083');
  assert.equal(embeddingEndpoint({}, optedIn), 'http://127.0.0.1:8083');
  assert.equal(embeddingKey({}, optedIn), '', 'chat credentials must not follow the dedicated endpoint');
  assert.throws(() => embeddingEndpoint({}, { ...optedIn, ATHENA_DEDICATED_EMBEDDING_URL: '' }),
    /dedicated_embedding_endpoint_required/);
  assert.throws(() => embeddingKey({}, { ...optedIn, ATHENA_DEDICATED_EMBEDDING_URL: '' }),
    /dedicated_embedding_endpoint_required/);
  assert.throws(() => embeddingEndpoint({}, { ...optedIn, ATHENA_DEDICATED_EMBEDDING_URL: 'http://127.0.0.1:8080/v1' }),
    /dedicated_embedding_endpoint_matches_chat/);
  assert.throws(() => embeddingEndpoint({}, { ...optedIn, ATHENA_DEDICATED_EMBEDDING_URL: 'http://127.0.0.1/model' }),
    /llama_endpoint_invalid/);
  const embeddingTransport = require('../social/embeddings');
  const savedEmbeddingFetch = globalThis.fetch;
  const savedLlamaUrl = process.env.LLAMA_BASE_URL;
  const savedLlamaKey = process.env.LLAMA_API_KEY;
  try {
    process.env.LLAMA_BASE_URL = optedIn.ATHENA_DEDICATED_EMBEDDING_URL;
    process.env.LLAMA_API_KEY = 'fixture-stale-chat-key';
    globalThis.fetch = async (url, init) => {
      assert.equal(url, 'http://127.0.0.1:8083/v1/embeddings');
      assert.equal(init.headers.Authorization, undefined);
      assert.deepEqual(JSON.parse(init.body), { input: 'fixture', model: 'nomic-fixture' });
      return { ok: true, json: async () => ({ data: [{ embedding: [1, 0, 0] }] }) };
    };
    for (const settings of [migratedIntegrations, {}]) {
      const config = { db: {}, baseUrl: embeddingEndpoint(settings, optedIn),
        apiKey: embeddingKey(settings, optedIn), model: 'nomic-fixture', dimensions: 3 };
      assert.deepEqual(await embeddingTransport.generateEmbedding('fixture', config), [1, 0, 0]);
    }
  } finally {
    globalThis.fetch = savedEmbeddingFetch;
    if (savedLlamaUrl === undefined) delete process.env.LLAMA_BASE_URL;
    else process.env.LLAMA_BASE_URL = savedLlamaUrl;
    if (savedLlamaKey === undefined) delete process.env.LLAMA_API_KEY;
    else process.env.LLAMA_API_KEY = savedLlamaKey;
  }
  assert.deepEqual(migrateLlamaBundle(migratedBundle.bundle, mappedPlan),
    { bundle: migratedBundle.bundle, changed: false });

  fs.mkdirSync(path.join(process.cwd(), '.tmp'), { recursive: true });
  const scratch = fs.mkdtempSync(path.join(process.cwd(), '.tmp', 'llama-source-'));
  try {
    const sourcePath = path.join(scratch, 'source.json');
    const planPath = path.join(scratch, 'plan.json');
    const candidatePath = path.join(scratch, 'candidate.json');
    const sourceText = Buffer.from(JSON.stringify(bundle));
    const hash = createHash('sha256').update(sourceText).digest('hex');
    fs.writeFileSync(sourcePath, sourceText);
    fs.writeFileSync(planPath, JSON.stringify(mappedPlan));
    const run = args => spawnSync(process.execPath, [path.resolve('integrations', 'openclaw',
      'migrate-llama-settings.cjs'), ...args], { encoding: 'utf8', timeout: 5000 });
    const preview = run(['--preview', sourcePath, planPath]);
    assert.equal(preview.status, 0, preview.stderr);
    assert.equal(JSON.parse(preview.stdout).persistenceApplied, false);
    assert.equal(JSON.parse(preview.stdout).summary.cronJobsChanged, 1);
    assert.doesNotMatch(preview.stdout + preview.stderr, /fixture-credential|fixture-memory-credential/);
    assert.deepEqual(fs.readdirSync(scratch).sort(), ['plan.json', 'source.json']);
    assert.equal(run(['--candidate', sourcePath, planPath, candidatePath, '--expect-source', '0'.repeat(64)]).status, 1);
    assert.equal(fs.existsSync(candidatePath), false);
    assert.equal(run(['--candidate', sourcePath, planPath, candidatePath, '--expect-source', hash]).status, 0);
    assert.equal(run(['--candidate', sourcePath, planPath, candidatePath, '--expect-source', hash]).status, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(candidatePath)), migratedBundle.bundle);
    const nativePath = path.join(scratch, 'native.json');
    const cronPath = path.join(scratch, 'cron.json');
    fs.writeFileSync(nativePath, JSON.stringify(bundle.openclaw));
    fs.writeFileSync(cronPath, JSON.stringify(bundle.cron));
    let rows = structuredClone(bundle.databaseRows);
    let staged;
    const queries = [];
    const client = { async query(sql, values) {
      queries.push(sql);
      if (sql.startsWith('BEGIN')) staged = structuredClone(rows);
      if (sql.startsWith('SELECT')) return { rows: staged.filter(row => row.scope === values[0]
        && row.setting_key === values[1]).map(row => ({ value: row.value })) };
      if (sql.startsWith('UPDATE')) {
        staged.find(row => row.scope === values[0] && row.setting_key === values[1]).value = JSON.parse(values[2]);
        return { rowCount: 1 };
      }
      if (sql === 'COMMIT') rows = structuredClone(staged);
      return { rows: [] };
    } };
    const applyOptions = { sourceText, plan: mappedPlan, expectedSourceSha256: hash, client,
      openclawPath: nativePath, cronPath, backupDirectory: path.join(scratch, 'backup'), servicesStopped: true };
    await assert.rejects(applyLlamaBundle({ ...applyOptions, servicesStopped: false }), /precondition/);
    assert.equal(queries.length, 0);
    const applied = await applyLlamaBundle(applyOptions);
    assert.equal(applied.persistenceApplied, true);
    assert.equal(applied.runtimeActivated, false);
    assert.deepEqual(rows, migratedBundle.bundle.databaseRows);
    assert.deepEqual(JSON.parse(fs.readFileSync(nativePath)), migratedBundle.bundle.openclaw);
    assert.deepEqual(JSON.parse(fs.readFileSync(cronPath)), migratedBundle.bundle.cron);
    assert.deepEqual(fs.readFileSync(path.join(scratch, 'backup', 'source.json')), sourceText);
    const currentText = Buffer.from(JSON.stringify(migratedBundle.bundle));
    assert.equal((await applyLlamaBundle({ ...applyOptions, sourceText: currentText,
      expectedSourceSha256: createHash('sha256').update(currentText).digest('hex') })).changed, false);
    fs.writeFileSync(nativePath, JSON.stringify(bundle.openclaw));
    fs.writeFileSync(cronPath, JSON.stringify(bundle.cron));
    rows = structuredClone(bundle.databaseRows);
    const failingClient = { async query(sql, values) {
      const result = await client.query(sql, values);
      if (sql.startsWith('UPDATE')) fs.writeFileSync(cronPath, '{"externalChange":true}');
      return result;
    } };
    await assert.rejects(applyLlamaBundle({ ...applyOptions, client: failingClient,
      backupDirectory: path.join(scratch, 'rollback-backup') }), /target_changed/);
    assert.deepEqual(JSON.parse(fs.readFileSync(nativePath)), bundle.openclaw, 'a completed first file write is rolled back');
    assert.deepEqual(JSON.parse(fs.readFileSync(cronPath)), { externalChange: true }, 'external state is not overwritten');
    assert.deepEqual(rows, bundle.databaseRows);
    assert.equal(queries.at(-1), 'ROLLBACK');
    for (const phase of ['commit', 'readback']) {
      fs.writeFileSync(nativePath, JSON.stringify(bundle.openclaw));
      fs.writeFileSync(cronPath, JSON.stringify(bundle.cron));
      rows = structuredClone(bundle.databaseRows);
      const uncertainClient = { async query(sql, values) {
        const result = await client.query(sql, values);
        if (phase === 'commit' && sql === 'COMMIT') throw new Error('simulated lost commit receipt');
        if (phase === 'readback' && sql.startsWith('SELECT') && !sql.endsWith('FOR UPDATE')) return { rows: [] };
        return result;
      } };
      await assert.rejects(applyLlamaBundle({ ...applyOptions, client: uncertainClient,
        backupDirectory: path.join(scratch, phase + '-backup') }),
      /(?:commit_uncertain|postcommit_verification_failed)_backup_preserved/);
      assert.deepEqual(JSON.parse(fs.readFileSync(nativePath)), migratedBundle.bundle.openclaw);
      assert.deepEqual(rows, migratedBundle.bundle.databaseRows,
        'uncertain/committed persistence must not be followed by a destructive automatic restore');
      assert.equal(fs.existsSync(path.join(scratch, phase + '-backup', 'source.json')), true);
    }
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }

  const registry = require('../lib/runtimeRegistry').createRuntimeRegistry({ llamaUrl: provider.baseUrl }, {});
  assert.equal(registry.get('whisper').configured, false);
  assert.equal(registry.get('xttsv2').configured, false);

  const calls = [];
  let busy = false;
  const fetchImpl = async (url, init) => {
    const pathname = new URL(url).pathname;
    calls.push({ pathname, init });
    assert.equal(init.redirect, 'error');
    if (pathname === '/health') return Response.json({ status: 'ok' });
    if (pathname === '/slots') return Response.json([{ id: 0, is_processing: busy }]);
    if (pathname === '/v1/models') return Response.json({ data: [{ id: 'local-model' }] });
    if (pathname === '/v1/chat/completions') {
      assert.deepEqual(JSON.parse(init.body), { model: 'local-model', messages: [{ role: 'user', content: 'ping' }],
        stream: false, max_tokens: 1, temperature: 0, reasoning_effort: 'none' });
      return Response.json({ model: 'local-model', choices: [{ finish_reason: 'length',
        message: { role: 'assistant', content: '' } }] });
    }
    assert.fail('Unexpected endpoint: ' + pathname);
  };
  const explorer = createLlamaExplorer({ resolveConnection: async () => ({ ...provider, source: 'fixture' }), fetchImpl });
  const overview = await explorer.getOverview();
  assert.equal(overview.inventory.models[0].name, 'local-model');
  assert.equal(overview.health.status, 'ok');
  assert.equal(overview.slots.available, 1);
  assert.equal(overview.residency.models, null);
  assert.equal(overview.residency.state, 'unavailable');
  assert.ok(calls.every(call => !call.init.method || call.init.method === 'GET'));
  assert.ok(overview.operations.every(row => row.allowed === false));
  const warmer = createModelWarmer({ resolveTarget: async () => ({ ...provider, model: 'local-model',
    modelRef: 'llama/local-model' }), fetchImpl });
  assert.equal((await warmer.warmOnce('startup')).ok, true);
  assert.equal(warmer.getStatus().lastObservedResidentAt, null);
  busy = true;
  const before = calls.length;
  assert.equal((await warmer.warmOnce()).failureReason, 'llama_slots_busy');
  assert.ok(calls.slice(before).every(call => call.pathname !== '/v1/chat/completions'));
  const manager = createLlamaModelManager({ fetchImpl: () => assert.fail('Unsupported mutations must not send requests') });
  for (const kind of ['pull', 'copy', 'delete', 'load', 'unload']) {
    await assert.rejects(manager.start({ confirmed: true, kind }), /not_supported/);
  }
  const liveCalls = [];
  const server = require('node:http').createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      liveCalls.push({ method: req.method, url: req.url, host: req.headers.host, body });
      const payload = {
        '/health': { status: 'ok' }, '/slots': [{ id: 0, is_processing: false }],
        '/v1/models': { data: [{ id: 'local-model' }] },
        '/v1/chat/completions': { model: 'local-model',
          choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '' } }] },
      }[req.url];
      res.writeHead(payload ? 200 : 404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload || { error: 'unexpected_path' }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const target = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      model: 'local-model', modelRef: 'llama/local-model' };
    const liveExplorer = createLlamaExplorer({ resolveConnection: async () => target });
    assert.equal((await liveExplorer.getOverview()).inventory.models[0].name, target.model);
    const liveWarmer = createModelWarmer({ resolveTarget: async () => target });
    assert.equal((await liveWarmer.warmOnce()).ok, true);
    assert.equal(liveCalls.length, 7);
    assert.equal(liveCalls.filter(call => call.method === 'POST').length, 1);
    assert.equal(liveCalls.find(call => call.method === 'POST').url, '/v1/chat/completions');
    assert.equal(JSON.parse(liveCalls.find(call => call.method === 'POST').body).max_tokens, 1);
    assert.equal(liveWarmer.getStatus().lastObservedResidentAt, null);
    let resolutions = 0;
    const lookupImpl = async () => [{ address: ++resolutions === 1 ? '127.0.0.1' : '8.8.8.8' }];
    const hostname = 'llama-pin.invalid:' + server.address().port;
    const pinned = await fetchLocalInference('http://' + hostname, '/models',
      { signal: AbortSignal.timeout(4000) }, { lookupImpl });
    assert.equal((await pinned.json()).data[0].id, 'local-model');
    assert.equal(resolutions, 1, 'Transport must use the admitted addresses without resolving again');
    assert.equal(liveCalls.at(-1).host, hostname, 'The original authority must survive address pinning');
    await assert.rejects(fetchLocalInference('http://' + hostname, '/models', {}, { lookupImpl }), /not_local/);
    assert.equal(resolutions, 2);
    assert.equal(liveCalls.length, 8, 'A subsequent public DNS answer must be rejected before transport');
  } finally { await new Promise(resolve => server.close(resolve)); }

  const checker = fs.readFileSync(require.resolve('../scripts/check-model-source.cjs'), 'utf8');
  assertControls();
  assert.deepEqual(inspect([{ file: 'lib/planted.cjs', content: checker }]), ['lib/planted.cjs'],
    'copying the checker literal into ordinary source must fail the gate');
  assert.deepEqual(inspect([{ file: 'scripts/check-model-source.cjs', content: checker },
    { file: 'docs/history.md', content: checker }, { file: 'CHANGELOG.md', content: checker }]), []);
  assert.deepEqual(inspect([{ file: 'tests/fixture.js', content: checker }]), ['tests/fixture.js'],
    'tests and migration code have no exclusion');
  console.log('llama source: endpoint admission, migration idempotence/ambiguity, stock availability, unknown residency, mutation denial and failing gate controls passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
