'use strict';

const LOCAL = /^(?:llama|llama-voice|llama-embed)\//i;
const REF = /^[a-z0-9_-]+\/[a-z0-9._:-]+$/i;

function isLocal(ref) {
  return typeof ref === 'string' && LOCAL.test(ref);
}

function validRef(ref) {
  return typeof ref === 'string' && REF.test(ref) && !/placeholder/i.test(ref);
}

function references(model, label) {
  if (model === undefined) return [];
  if (typeof model === 'string') {
    if (!validRef(model)) throw new Error(`Invalid model reference: ${label}`);
    return [model];
  }
  if (!model || typeof model !== 'object' || Array.isArray(model)
      || !validRef(model.primary)
      || (model.fallbacks !== undefined && !Array.isArray(model.fallbacks))) {
    throw new Error(`Invalid model reference: ${label}`);
  }
  const fallbacks = model.fallbacks || [];
  if (fallbacks.some(ref => !validRef(ref) || !isLocal(ref))) {
    throw new Error(`Invalid or frontier fallback: ${label}`);
  }
  return [model.primary, ...fallbacks];
}

function assertModelSources(config, modelSources = {}) {
  const defaults = config.agents?.defaults;
  const entries = config.agents?.entries;
  if (!defaults || !entries || typeof entries !== 'object' || Array.isArray(entries) || !entries.forge) {
    throw new Error('Model-source guard requires defaults and FORGE');
  }
  if (!modelSources || typeof modelSources !== 'object' || Array.isArray(modelSources)
      || Object.entries(modelSources).some(([id, value]) => !Object.hasOwn(entries, id)
        || id === 'forge' || !['local', 'frontier'].includes(value))) {
    throw new Error('Invalid per-agent model source settings');
  }
  for (const [label, model] of Object.entries({
    model: defaults.model, utilityModel: defaults.utilityModel, decisionModel: defaults.decisionModel,
  })) {
    const refs = references(model, `defaults.${label}`);
    if (label !== 'decisionModel' && !refs.length) throw new Error(`Default ${label} is required`);
    for (const ref of refs) {
      if (!isLocal(ref)) throw new Error(`Default ${label} must be local`);
    }
  }
  for (const key of Object.keys(defaults.models || {})) {
    if (!validRef(key)) throw new Error('Invalid model reference: defaults.models');
  }
  for (const [provider, providerConfig] of Object.entries(config.models?.providers || {})) {
    if (/placeholder/i.test(provider)
        || (providerConfig.models || []).some(model => typeof model?.id !== 'string' || /placeholder/i.test(model.id))) {
      throw new Error('Invalid model reference: provider catalog');
    }
  }
  for (const [id, entry] of Object.entries(entries)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid agent entry');
    if (entry.modelPolicy?.allow !== undefined && !Array.isArray(entry.modelPolicy.allow)) {
      throw new Error(`Invalid model policy: ${id}`);
    }
    for (const ref of [...Object.keys(entry.models || {}), ...(entry.modelPolicy?.allow || [])]) {
      if (typeof ref !== 'string' || /placeholder/i.test(ref)) {
        throw new Error(`Invalid model reference: ${id} model policy`);
      }
    }
    for (const field of ['model', 'utilityModel', 'decisionModel']) {
      const refs = references(entry[field], `${id}.${field}`);
      if (id === 'forge' && field !== 'decisionModel' && (!refs.length || isLocal(refs[0]))) {
        throw new Error(`FORGE ${field} must be frontier`);
      }
      if (id === 'forge' && field !== 'decisionModel' && refs.length > 1) {
        throw new Error(`FORGE ${field} must not fall back`);
      }
      if (id !== 'forge' && refs.some(ref => !isLocal(ref) && modelSources[id] !== 'frontier')) {
        throw new Error(`Agent ${id} frontier ${field} requires an explicit manual model source`);
      }
    }
    if (id === 'forge' && references(entry.model, 'forge.model')[0]
        !== references(entry.utilityModel, 'forge.utilityModel')[0]) {
      throw new Error('FORGE primary and utility models must match');
    }
  }
}

function assertAvailable(ref, catalog, agentId) {
  if (!validRef(ref) || isLocal(ref) || !Array.isArray(catalog?.models)
      || !catalog.models.some(model => model?.key === ref && model.available === true)) {
    throw new Error(`An available frontier model from models list is required for ${agentId}`);
  }
}

function assertGlobalModelMode(config, mode) {
  if (!['local', 'frontier'].includes(mode)) throw new Error('Select the manual global local or frontier mode');
  const entries = config.agents?.entries || {};
  const ids = ['frost-voice', 'frost-mind', 'grid', 'hearth', 'atlas', 'nexus', 'forge', 'keeper'];
  if (Object.keys(entries).length !== ids.length || ids.some(id => !entries[id])) {
    throw new Error('Global model policy requires the eight-agent roster');
  }
  const frontier = references(entries.forge.model, 'forge.model')[0];
  const settings = mode === 'frontier'
    ? Object.fromEntries(ids.filter(id => !['forge', 'frost-voice'].includes(id)).map(id => [id, 'frontier']))
    : {};
  assertModelSources(config, settings);
  for (const id of ids) {
    const expected = id === 'frost-voice' ? 'llama-voice/qwen3-4b-instruct-2507'
      : id === 'forge' || mode === 'frontier' ? frontier : 'llama/qwen3.8-27b';
    for (const field of ['model', 'utilityModel']) {
      const refs = references(entries[id][field], `${id}.${field}`);
      if (refs.length !== 1 || refs[0] !== expected) {
        throw new Error(`Agent ${id} ${field} does not match the global model mode`);
      }
    }
  }
}

module.exports = { assertAvailable, assertGlobalModelMode, assertModelSources, isLocal, references, validRef };
