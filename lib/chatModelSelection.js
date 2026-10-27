'use strict';

const DEFAULT_MODELS = Object.freeze({
  local: 'nemotron',
  openai: 'gpt-4o',
  anthropic: 'claude-sonnet-4-20250514',
  hermes: 'hermes-agent',
});

function cleanModel(value) {
  return String(value || '').trim().slice(0, 200);
}

function isRetiredLocalChatModel(value) {
  return /(?:^|\/)qwen/i.test(cleanModel(value));
}

function configuredModel(provider, integrations = {}) {
  switch (provider) {
    case 'local': {
      const model = cleanModel(integrations.localaiChatModel);
      return model && !isRetiredLocalChatModel(model) ? model : DEFAULT_MODELS.local;
    }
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

  const normalized = entries.map((entry) => {
    if (typeof entry === 'string') return cleanModel(entry);
    if (!entry || typeof entry !== 'object') return '';
    if (typeof entry.id === 'string') return cleanModel(entry.id);
    if (typeof entry.name === 'string') return cleanModel(entry.name);
    return '';
  });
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
  if (requested && !isRetiredLocalChatModel(requested) && available.has(requested)) {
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

async function validateLocalChatModelUpdate({
  requestedModel,
  integrations = {},
  loadCatalogue,
  isChatCapable = () => true,
} = {}) {
  const catalogue = await loadCatalogue();
  if (!catalogue.ok) {
    return {
      ok: false,
      status: catalogue.reason === 'model_catalog_timeout' ? 504 : 503,
      reason: catalogue.reason,
    };
  }

  const selection = selectChatModel({
    provider: 'local',
    requestedModel,
    integrations,
    availableLocalModels: catalogue.models,
    isChatCapable,
  });
  if (!selection.ok || selection.model !== configuredModel('local', integrations)) {
    return {
      ok: false,
      status: 400,
      reason: selection.reason || 'model_unavailable',
      model: configuredModel('local', integrations),
    };
  }
  return {
    ok: true,
    selection,
  };
}

module.exports = {
  DEFAULT_MODELS,
  cleanModel,
  isRetiredLocalChatModel,
  configuredModel,
  normalizeLocalModelCatalogue,
  selectChatModel,
  validateLocalChatModelUpdate,
};
