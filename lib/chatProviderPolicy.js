'use strict';

const OPENCLAW_VOICE_PROVIDERS = new Set(['openclaw', 'openclaw-talk']);

function isOpenclawExclusive(integrations = {}) {
  return String(integrations.cloudProvider || '').trim().toLowerCase() === 'openclaw';
}

function isChatProviderAllowed(providerId, integrations = {}) {
  return !isOpenclawExclusive(integrations) || providerId === 'openclaw';
}

function resolveVoiceChatProvider(providerId, integrations = {}) {
  if (!isOpenclawExclusive(integrations) || OPENCLAW_VOICE_PROVIDERS.has(providerId)) {
    return providerId;
  }
  return 'openclaw';
}

module.exports = {
  isOpenclawExclusive,
  isChatProviderAllowed,
  resolveVoiceChatProvider,
};
