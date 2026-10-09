'use strict';

const DEFAULT_MODELS = Object.freeze({
  local: 'qwen3:8b',
  openai: 'gpt-4o',
  anthropic: 'claude-sonnet-4-20250514',
  hermes: 'hermes-agent',
});

function cleanModel(value) {
  return String(value || '').trim().slice(0, 200);
}

function configuredModel(provider, integrations = {}) {
  switch (provider) {
    case 'local':
      return cleanModel(integrations.localaiChatModel) || DEFAULT_MODELS.local;
    case 'openai':
      return cleanModel(integrations.openaiModel) || DEFAULT_MODELS.openai;
    case 'anthropic':
      return cleanModel(integrations.anthropicModel) || DEFAULT_MODELS.anthropic;
    case 'hermes':
      return DEFAULT_MODELS.hermes;
    default:
      return '';
  }
}

function normalizeLocalModelCatalogue(payload, isChatCapable = () => true) {
  const entries = Array.isArray(payload)
    ? payload
    : payload && Array.isArray(payload.data)
      ? payload.data
      : null;
  if (!entries) {
    return {
      ok: false,
      reason: 'model_catalog_unavailable',
    };
  }

  const normalized = entries.map(entry => cleanModel(
    typeof entry === 'string'
      ? entry
      : entry && (entry.id || entry.name)
  ));
  if (normalized.some(model => !model)) {
    return {
      ok: false,
      reason: 'model_catalog_unavailable',
    };
  }
  const canonicalEntries = entries.map((entry, index) => (
    entry && typeof entry === 'object'
      ? { ...entry, id: normalized[index] }
      : { id: normalized[index] }
  ));

  return {
    ok: true,
    entries: canonicalEntries,
    models: normalized.filter(isChatCapable),
  };
}

function selectChatModel({
  provider,
  requestedModel,
  integrations = {},
  availableLocalModels,
  isChatCapable = () => true,
} = {}) {
  const requested = cleanModel(requestedModel);

  if (provider === 'openclaw' || provider === 'openclaw-talk') {
    return {
      ok: true,
      model: '',
      source: 'provider-owned',
      reconciled: false,
    };
  }

  const configured = configuredModel(provider, integrations);
  if (provider !== 'local') {
    return {
      ok: true,
      model: configured,
      source: 'provider-config',
      reconciled: Boolean(requested && requested !== configured),
      reason: requested && requested !== configured ? 'provider_model_mismatch' : undefined,
    };
  }

  if (requested && !isChatCapable(requested)) {
    return {
      ok: false,
      status: 422,
      provider,
      model: requested,
      reason: 'model_not_chat_capable',
    };
  }

  if (!Array.isArray(availableLocalModels)) {
    return {
      ok: false,
      status: 502,
      provider,
      reason: 'model_catalog_unavailable',
    };
  }

  const available = new Set(
    availableLocalModels.map(cleanModel).filter(Boolean)
  );
  if (requested && available.has(requested)) {
    return {
      ok: true,
      model: requested,
      source: 'request',
      reconciled: false,
    };
  }
  if (available.has(configured)) {
    return {
      ok: true,
      model: configured,
      source: 'provider-config',
      reconciled: Boolean(requested && requested !== configured),
      reason: requested && requested !== configured ? 'stale_model' : undefined,
    };
  }
  return {
    ok: false,
    status: 424,
    provider,
    model: configured,
    reason: 'model_unavailable',
  };
}

module.exports = {
  DEFAULT_MODELS,
  cleanModel,
  configuredModel,
  normalizeLocalModelCatalogue,
  selectChatModel,
};
