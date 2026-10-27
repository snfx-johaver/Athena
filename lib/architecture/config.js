'use strict';

const topology = require('./topology');
const { genericInstance, migrateLegacyInstance, validateOverlays, applyDiscoverySettings } = require('./instance');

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
      discovery: { unifi: false }, endpoints,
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
          || Object.keys(input).some(key => !['overlays', 'discovery', 'endpoints'].includes(key))) {
        throw new Error('Only overlays, discovery and endpoints may be updated');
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
  return { initialize, read, save, peek: () => current && structuredClone(current) };
}

module.exports = { createArchitectureConfig };
