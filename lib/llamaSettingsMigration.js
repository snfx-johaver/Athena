'use strict';

const { connectionBase } = require('./llamaConnection');
const { isDeepStrictEqual } = require('node:util');

function mappedReference(value, legacyId, targetProvider, modelMap = {}) {
  if (!legacyId || typeof value !== 'string' || !value.startsWith(legacyId + '/')) return value;
  const model = Object.hasOwn(modelMap, value) ? modelMap[value] : value.slice(legacyId.length + 1);
  if (!targetProvider.models.some(row => row.id === model)) throw new Error('llama_migration_model_mapping_required');
  return 'llama/' + model;
}

// Pure candidate transformation. The caller owns backup, persistence and activation.
function migrateLlamaSettings(source, { legacyEndpoint, targetProvider, embeddingProvider, embeddingModel, clearMemoryCredential, modelMap = {} }) {
  if (!source || typeof source !== 'object' || Array.isArray(source)
      || !targetProvider || targetProvider.api !== 'openai-completions'
      || !Array.isArray(targetProvider.models) || !targetProvider.models.length) {
    throw new Error('llama_migration_input_invalid');
  }
  const embeddingBase = embeddingProvider ? connectionBase(embeddingProvider.baseUrl) : '';
  const embeddingIds = (embeddingProvider?.models || []).map(row => row?.id);
  if (embeddingProvider && (!embeddingIds.length || embeddingIds.some(id => typeof id !== 'string' || !id))) {
    throw new Error('llama_migration_embedding_provider_invalid');
  }
  const before = connectionBase(legacyEndpoint);
  const after = connectionBase(targetProvider.baseUrl);
  const resolved = value => !value || typeof value !== 'object'
    || !Object.hasOwn(value, '$include') && Object.values(value).every(resolved);
  if (!resolved(source)) throw new Error('llama_migration_unresolved_configuration');
  const ids = targetProvider.models.map(row => row?.id);
  if (ids.some(id => typeof id !== 'string' || !id || id.includes('..'))
      || new Set(ids).size !== ids.length) throw new Error('llama_migration_target_models_invalid');
  const config = structuredClone(source);
  const providers = config.models?.providers;
  if (!providers || typeof providers !== 'object' || Array.isArray(providers)) {
    throw new Error('llama_migration_providers_unavailable');
  }
  const matches = Object.entries(providers).filter(([id, provider]) => {
    if (id === 'llama' || typeof provider?.baseUrl !== 'string') return false;
    try { return connectionBase(provider.baseUrl) === before; }
    catch { return false; }
  });
  const existing = providers.llama;
  if (matches.length > 1 || existing && JSON.stringify(existing) !== JSON.stringify(targetProvider)) {
    throw new Error('llama_migration_ambiguous');
  }
  if (!matches.length) {
    if (!existing || connectionBase(existing.baseUrl) !== after) throw new Error('llama_migration_source_not_found');
  }
  const [legacyId, legacyProvider] = matches[0] || [];
  if (!modelMap || typeof modelMap !== 'object' || Array.isArray(modelMap)
      || Object.entries(modelMap).some(([key, value]) => !key.includes('/')
        || legacyId && !key.startsWith(legacyId + '/') || !ids.includes(value))) {
    throw new Error('llama_migration_model_map_invalid');
  }
  if (legacyProvider && (!Array.isArray(legacyProvider.models) || !legacyProvider.models.length
      || new Set(legacyProvider.models.map(row => row?.id)).size !== legacyProvider.models.length)) {
    throw new Error('llama_migration_model_mapping_required');
  }
  for (const row of legacyProvider?.models || []) mappedReference(legacyId + '/' + row.id, legacyId, targetProvider, modelMap);
  const ref = value => {
    const result = mappedReference(value, legacyId, targetProvider, modelMap);
    if (typeof result === 'string' && result.startsWith('llama/') && !ids.includes(result.slice(6))) {
      throw new Error('llama_migration_model_mapping_required');
    }
    return result;
  };
  const rewriteSelection = value => {
    if (typeof value === 'string') return ref(value);
    if (!value || typeof value !== 'object') return value;
    return { ...value, ...(Object.hasOwn(value, 'primary') ? { primary: ref(value.primary) } : {}),
      ...(Array.isArray(value.fallbacks) ? { fallbacks: value.fallbacks.map(ref) } : {}) };
  };
  const rewriteMap = (map, providerKeys = false) => {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return map;
    const result = {};
    for (const [key, value] of Object.entries(map)) {
      const next = providerKeys && key === legacyId ? 'llama' : ref(key);
      if (Object.hasOwn(result, next)) throw new Error('llama_migration_reference_collision');
      result[next] = value;
    }
    return result;
  };
  const agents = [config.agents?.defaults, ...Object.values(config.agents?.entries || {}),
    ...(Array.isArray(config.agents?.list) ? config.agents.list : [])].filter(Boolean);
  for (const agent of agents) {
    if (Object.hasOwn(agent, 'model')) agent.model = rewriteSelection(agent.model);
    if (agent.subagents?.model) agent.subagents.model = rewriteSelection(agent.subagents.model);
    if (agent.models) agent.models = rewriteMap(agent.models);
    if (agent.tools?.byProvider) agent.tools.byProvider = rewriteMap(agent.tools.byProvider, true);
  }
  if (config.tools?.byProvider) config.tools.byProvider = rewriteMap(config.tools.byProvider, true);
  if (legacyId) delete providers[legacyId];
  providers.llama = structuredClone(targetProvider);
  const search = config.memory?.search;
  if (search) {
    if (search.provider !== 'openai' && search.provider !== legacyId || !search.remote) {
      throw new Error('llama_migration_memory_configuration_invalid');
    }
    const endpoint = connectionBase(search.remote.baseUrl);
    if (!embeddingBase) throw new Error('llama_migration_embedding_provider_required');
    if (![before, after, embeddingBase].includes(endpoint)) throw new Error('llama_migration_memory_endpoint_mismatch');
    if (embeddingBase === after) throw new Error('llama_migration_embeddings_resolve_to_chat');
    const model = embeddingModel || (legacyId
      ? ref(legacyId + '/' + search.model).slice(6) : search.model);
    if (!embeddingIds.includes(model)) throw new Error('llama_migration_memory_model_mapping_required');
    if (endpoint !== embeddingBase && search.remote.apiKey) {
      if (clearMemoryCredential !== true) throw new Error('llama_migration_memory_credential_decision_required');
      delete search.remote.apiKey;
    }
    search.provider = 'openai';
    search.model = model;
    search.remote.baseUrl = embeddingBase;
  }
  return { config, changed: JSON.stringify(config) !== JSON.stringify(source) };
}

function migrateLlamaBundle(source, plan) {
  if (!source?.openclaw || !Array.isArray(source.databaseRows) || !Array.isArray(source.cron?.jobs)) {
    throw new Error('llama_migration_bundle_invalid');
  }
  const bundle = structuredClone(source);
  const before = connectionBase(plan.legacyEndpoint);
  const after = connectionBase(plan.targetProvider?.baseUrl);
  const matches = Object.entries(bundle.openclaw.models?.providers || {}).filter(([id, provider]) => {
    if (id === 'llama' || typeof provider?.baseUrl !== 'string') return false;
    try { return connectionBase(provider.baseUrl) === before; } catch { return false; }
  });
  const native = migrateLlamaSettings(bundle.openclaw, plan);
  bundle.openclaw = native.config;
  const legacyId = matches.length === 1 ? matches[0][0] : null;
  const ref = value => mappedReference(value, legacyId, plan.targetProvider, plan.modelMap);
  const settingRows = bundle.databaseRows.filter(row => row?.scope === 'system' && row.setting_key === 'settings');
  const secretRows = bundle.databaseRows.filter(row => row?.scope === 'secrets' && row.setting_key === 'integrations');
  if (settingRows.length !== 1 || secretRows.length > 1) throw new Error('llama_migration_settings_ambiguous');
  const integrations = settingRows[0].value?.integrations;
  if (!integrations || typeof integrations !== 'object' || Array.isArray(integrations)) {
    throw new Error('llama_migration_settings_invalid');
  }
  const configured = integrations.llamaUrl || integrations.localaiUrl;
  if (!configured || ![before, after].includes(connectionBase(configured))) {
    throw new Error('llama_migration_application_endpoint_mismatch');
  }
  if (integrations.llamaUrl && integrations.localaiUrl
      && connectionBase(integrations.llamaUrl) !== connectionBase(integrations.localaiUrl)) {
    throw new Error('llama_migration_application_endpoint_ambiguous');
  }
  const secrets = secretRows[0]?.value;
  if (connectionBase(configured) !== after
      && (integrations.localaiKey || secrets?.localaiKey || integrations.llamaKey || secrets?.llamaKey)) {
    if (plan.clearApplicationCredential !== true) throw new Error('llama_migration_credential_decision_required');
    delete integrations.localaiKey;
    delete integrations.llamaKey;
    if (secrets) delete secrets.localaiKey;
    if (secrets) delete secrets.llamaKey;
  }
  integrations.llamaUrl = after.replace(/\/v1$/, '');
  integrations.localaiUrl = integrations.llamaUrl;
  integrations.localInferenceProvider = 'llama';
  const embeddingBase = plan.embeddingProvider ? connectionBase(plan.embeddingProvider.baseUrl) : '';
  if (!embeddingBase) throw new Error('llama_migration_embedding_provider_required');
  if (embeddingBase === after) throw new Error('llama_migration_embeddings_resolve_to_chat');
  integrations.llamaEmbeddingUrl = embeddingBase.replace(/\/v1$/, '');
  for (const key of ['localaiChatModel', 'localaiPipelineModel']) {
    if (Object.hasOwn(integrations, key)) {
      const selected = integrations[key];
      if (typeof selected !== 'string') throw new Error('llama_migration_application_model_invalid');
      const selectedRef = selected.startsWith('llama/') || legacyId && selected.startsWith(legacyId + '/')
        ? ref(selected) : legacyId && selected ? ref(legacyId + '/' + selected) : selected;
      const model = selectedRef.startsWith('llama/') ? selectedRef.slice(6) : selectedRef;
      if (model && !plan.targetProvider.models.some(row => row.id === model)) {
        throw new Error('llama_migration_application_model_mapping_required');
      }
      integrations[key] = model;
    }
  }
  const jobIds = new Set();
  for (const job of bundle.cron.jobs) {
    if (!job || typeof job.id !== 'string' || jobIds.has(job.id)) throw new Error('llama_migration_cron_invalid');
    jobIds.add(job.id);
    for (const owner of [job, job.payload].filter(Boolean)) {
      if (!Object.hasOwn(owner, 'model')) continue;
      if (typeof owner.model !== 'string') throw new Error('llama_migration_cron_model_invalid');
      owner.model = ref(owner.model);
      if (owner.model.startsWith('llama/')
          && !plan.targetProvider.models.some(row => 'llama/' + row.id === owner.model)) {
        throw new Error('llama_migration_cron_model_mapping_required');
      }
    }
  }
  return { bundle, changed: JSON.stringify(bundle) !== JSON.stringify(source) };
}

function summarizeLlamaMigration(source, candidate) {
  const before = source.databaseRows.find(row => row.scope === 'system' && row.setting_key === 'settings')?.value?.integrations || {};
  const after = candidate.databaseRows.find(row => row.scope === 'system' && row.setting_key === 'settings')?.value?.integrations || {};
  return {
    nativeProviderRecordsChanged: !isDeepStrictEqual(source.openclaw.models, candidate.openclaw.models),
    nativeAgentSelectionsChanged: !isDeepStrictEqual(source.openclaw.agents, candidate.openclaw.agents),
    nativeProviderPoliciesChanged: !isDeepStrictEqual(source.openclaw.tools, candidate.openclaw.tools),
    memorySearchChanged: !isDeepStrictEqual(source.openclaw.memory, candidate.openclaw.memory),
    applicationFieldsChanged: ['llamaUrl', 'llamaEmbeddingUrl', 'localaiUrl', 'localInferenceProvider', 'localaiChatModel', 'localaiPipelineModel']
      .filter(key => !isDeepStrictEqual(before[key], after[key])),
    credentialRowsChanged: source.databaseRows.filter((row, index) => row.scope === 'secrets'
      && !isDeepStrictEqual(row, candidate.databaseRows[index])).length,
    cronJobsChanged: source.cron.jobs.filter((job, index) => !isDeepStrictEqual(job, candidate.cron.jobs[index])).length,
  };
}

module.exports = { migrateLlamaSettings, migrateLlamaBundle, summarizeLlamaMigration };
