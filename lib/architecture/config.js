'use strict';

const topology = require('./topology');
const { randomUUID } = require('node:crypto');
const { genericInstance, migrateLegacyInstance, validateOverlays, applyDiscoverySettings } = require('./instance');

function knowledgeDiscoverySettings(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !['enabled', 'sources', 'batchSize', 'minSupport', 'backgroundAI'].includes(key))) {
    throw new Error('Invalid Knowledge Discovery settings');
  }
  const sources = value.sources === undefined ? {} : value.sources;
  if (!sources || typeof sources !== 'object' || Array.isArray(sources)
      || Object.keys(sources).some(key => !['configuration', 'communications', 'events', 'content'].includes(key))) {
    throw new Error('Invalid Knowledge Discovery sources');
  }
  const result = { enabled: value.enabled === undefined ? true : value.enabled,
    sources: Object.fromEntries(['configuration', 'communications', 'events', 'content'].map(key => [key, sources[key] === undefined ? true : sources[key]])),
    batchSize: value.batchSize === undefined ? 100 : value.batchSize, minSupport: value.minSupport === undefined ? 3 : value.minSupport,
    backgroundAI: value.backgroundAI === undefined ? 'off' : value.backgroundAI };
  if (typeof result.enabled !== 'boolean' || Object.values(result.sources).some(flag => typeof flag !== 'boolean')
      || !Number.isInteger(result.batchSize) || result.batchSize < 25 || result.batchSize > 250
      || !Number.isInteger(result.minSupport) || result.minSupport < 3 || result.minSupport > 20
      || !['auto', 'off'].includes(result.backgroundAI)) {
    throw new Error('Discovery requires boolean switches, batch size 25-250 and support 3-20');
  }
  return result;
}

// Shares the normal instance-settings repository; no feature-specific database,
// secret store, filesystem fallback or discovery state is persisted here.
function createArchitectureConfig(repository) {
  let current = null;
  async function initialize({ legacy = false, settings = {} } = {}) {
    const base = topology.getTopology();
    const endpoints = {};
    for (const key of ['lokiUrl', 'grafanaUrl', 'alloyUrl', 'openclawHttpUrl']) {
      endpoints[key] = settings.integrations?.[key] || '';
    }
    await repository.setIfAbsent('system', 'architecture', {
      version: 1, instance: legacy ? migrateLegacyInstance(base) : genericInstance(base),
      discovery: { unifi: false }, endpoints, knowledgeDiscovery: knowledgeDiscoverySettings(),
    }, 'migration');
    return read();
  }
  async function read() {
    const value = await repository.get('system', 'architecture');
    if (!value || value.version !== 1 || value.instance?.version !== 1) {
      throw new Error('Architecture instance configuration is missing or unsupported');
    }
    current = value;
    return structuredClone(current);
  }
  async function save(input, username) {
    const previous = await read();
    const next = { ...previous };
    try {
      if (!input || typeof input !== 'object' || Array.isArray(input)
          || Object.keys(input).some(key => !['overlays', 'discovery', 'endpoints', 'knowledgeDiscovery'].includes(key))) {
        throw new Error('Only overlays, discovery, endpoints and Knowledge Discovery may be updated');
      }
      if (Object.hasOwn(input, 'knowledgeDiscovery')) {
        knowledgeDiscoverySettings(input.knowledgeDiscovery);
        const saved = previous.knowledgeDiscovery === undefined ? {} : previous.knowledgeDiscovery;
        knowledgeDiscoverySettings(saved);
        next.knowledgeDiscovery = { ...saved, ...input.knowledgeDiscovery,
          ...(input.knowledgeDiscovery.sources === undefined ? {}
            : { sources: { ...saved.sources, ...input.knowledgeDiscovery.sources } }) };
        knowledgeDiscoverySettings(next.knowledgeDiscovery);
      }
      if (Object.hasOwn(input, 'overlays')) next.instance = validateOverlays(input.overlays, previous.instance);
      if (Object.hasOwn(input, 'discovery')) {
        const integrations = {};
        applyDiscoverySettings({ architectureDiscovery: input.discovery }, integrations);
        next.discovery = { ...previous.discovery, ...integrations.architectureDiscovery };
      }
      if (Object.hasOwn(input, 'endpoints')) {
        const { applyEndpointUpdates } = require('../architectureService');
        if (!input.endpoints || typeof input.endpoints !== 'object' || Array.isArray(input.endpoints)
            || Object.keys(input.endpoints).some(key => !Object.hasOwn(previous.endpoints, key))) {
          throw new Error('Unknown Architecture endpoint setting');
        }
        next.endpoints = { ...previous.endpoints };
        applyEndpointUpdates(input.endpoints, next.endpoints);
      }
    } catch (error) {
      error.status = 400;
      throw error;
    }
    await repository.set('system', 'architecture', next, username);
    current = next;
    return structuredClone(next);
  }
  async function bindContentChats(enabled, username) {
    if (typeof enabled !== 'boolean' || typeof username !== 'string' || !username.trim()) {
      throw Object.assign(new Error('An authenticated account and enabled boolean are required'), { status: 400 });
    }
    const previous = await read(), binding = previous.contentChatBinding;
    if (binding?.enabled && binding.owner !== username || !enabled && binding?.owner !== username) {
      throw Object.assign(new Error('Only the bound account can change its shared-private chat discovery grant'), { status: 409 });
    }
    previous.contentChatBinding = { version: 1, enabled, owner: username, revision: randomUUID() };
    await repository.set('system', 'architecture', previous, username);
    current = previous;
    return chatBindingStatus(username);
  }
  async function chatBindingStatus(username) {
    const binding = (await read()).contentChatBinding;
    return { enabled: binding?.version === 1 && binding.enabled === true,
      boundToMe: Boolean(binding && binding.owner === username) };
  }
  return { initialize, read, save, bindContentChats, chatBindingStatus, peek: () => current && structuredClone(current) };
}

module.exports = { createArchitectureConfig, knowledgeDiscoverySettings };
