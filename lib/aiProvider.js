'use strict';

const PROVIDER_NAMES = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
};

function cleanName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  return name.slice(0, 80);
}

function resolveAiProviderName(integrations = {}, env = process.env) {
  const cloudProvider = String(integrations.cloudProvider || 'local').trim().toLowerCase();
  if (PROVIDER_NAMES[cloudProvider]) return PROVIDER_NAMES[cloudProvider];

  return cleanName(
    integrations.aiProviderName
      || integrations.providerName
      || env.AI_PROVIDER
      || 'Ollama'
  ) || 'Ollama';
}

module.exports = { resolveAiProviderName };
