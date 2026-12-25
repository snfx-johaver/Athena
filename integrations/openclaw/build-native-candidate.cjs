#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SELECTORS = ['profile', 'allow', 'alsoAllow', 'deny', 'byProvider', 'toolsBySender'];
const PERSONAS = ['grid', 'hearth', 'atlas', 'nexus', 'forge', 'keeper'];
const RETIRED_AGENTS = new Set(['frost-mind', 'frost-voice']);
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}
function assertResolved(value) {
  if (!value || typeof value !== 'object') return;
  if (Object.hasOwn(value, '$include')) throw new Error('Resolve every $include with the native runtime before building a candidate');
  for (const child of Object.values(value)) assertResolved(child);
}
function preservedPolicyPaths(source) {
  const paths = [];
  const inspect = (value, prefix) => {
    for (const key of SELECTORS) {
      if (Object.hasOwn(value || {}, key)) paths.push(`${prefix}.${key}`);
    }
  };
  inspect(source.tools, 'tools');
  for (const [prefix, entry] of [
    ['agents.defaults', source.agents?.defaults],
    ...Object.entries(source.agents?.entries || {}).map(([id, entry]) => [`agents.entries.${id}`, entry]),
  ]) {
    inspect(entry?.tools, `${prefix}.tools`);
    if (Object.hasOwn(entry || {}, 'skills')) paths.push(`${prefix}.skills`);
    if (Object.hasOwn(entry?.subagents || {}, 'allowAgents')) paths.push(`${prefix}.subagents.allowAgents`);
  }
  if (source.plugins?.entries?.['microsoft-graph']?.config?.policy) {
    paths.push('plugins.entries.microsoft-graph.config.policy');
  }
  return paths.sort();
}

function rejectRetiredReferences(value, key = '') {
  if (typeof value === 'string') {
    if (key !== 'workspace' && key !== 'agentDir'
        && (RETIRED_AGENTS.has(value) || /^agent:frost-(?:mind|voice):/.test(value))) {
      throw new Error('Unresolved retired agent reference: review configuration before migration');
    }
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [childKey, child] of Object.entries(value)) {
    if (RETIRED_AGENTS.has(childKey)) {
      throw new Error('Unresolved retired agent policy: review configuration before migration');
    }
    rejectRetiredReferences(child, childKey);
  }
}

function rekeyGraphMindPolicy(candidate) {
  const services = candidate.plugins?.entries?.['microsoft-graph']?.config?.policy?.services;
  if (services === undefined) return;
  const rekey = value => {
    const agents = object(value, 'Graph service agents');
    if (!Object.hasOwn(agents, 'frost-mind')) return;
    if (Object.hasOwn(agents, 'frost')) {
      throw new Error('Graph service agent policy has both frost-mind and frost');
    }
    agents.frost = agents['frost-mind'];
    delete agents['frost-mind'];
  };
  for (const [name, value] of Object.entries(object(services, 'Graph policy services'))) {
    const service = object(value, 'Graph policy service');
    if (service.agents !== undefined) rekey(service.agents);
    if (name === 'onedrive' && service.allowed_roots !== undefined) {
      if (!Array.isArray(service.allowed_roots)) throw new Error('Graph OneDrive allowed_roots must be an array');
      for (const value of service.allowed_roots) {
        const root = object(value, 'Graph OneDrive root');
        if (root.agents !== undefined) rekey(root.agents);
      }
    }
  }
}

function migrateSplit(agents, candidate) {
  const entries = agents.entries;
  if (!Object.hasOwn(entries, 'frost-mind') || !Object.hasOwn(entries, 'frost-voice')
      || Object.hasOwn(entries, 'frost') || Object.hasOwn(entries, 'main')
      || PERSONAS.some(id => !Object.hasOwn(entries, id))
      || Object.keys(entries).some(id => !RETIRED_AGENTS.has(id) && !PERSONAS.includes(id))) {
    throw new Error('Split migration requires one mind, one voice and all six personas without main or frost');
  }
  const mind = object(entries['frost-mind'], 'frost-mind');
  const voice = object(entries['frost-voice'], 'frost-voice');
  const defaults = object(agents.defaults, 'agents.defaults');
  for (const id of [defaults.systemAgent?.agentId, candidate.talk?.agentId]) {
    if (id !== undefined && !RETIRED_AGENTS.has(id)) {
      throw new Error('Ambiguous existing system or Talk agent: review it before migration');
    }
  }
  const model = value => typeof value === 'string' ? { primary: value } : object(value, 'model');
  const localModel = value => {
    const selected = model(value);
    if (typeof selected.primary !== 'string'
        || !/^llama\/qwen3\.8[:-]27b(?:[-_:].*)?$/i.test(selected.primary)
        || selected.fallbacks !== undefined && (!Array.isArray(selected.fallbacks) || selected.fallbacks.length)) {
      throw new Error('Split migration requires an explicit local 27B model without fallback');
    }
    return selected.primary;
  };
  const primary = localModel(mind.model ?? defaults.model);
  localModel(defaults.model);
  if (mind.utilityModel !== undefined) localModel(mind.utilityModel);
  if (defaults.utilityModel !== undefined) localModel(defaults.utilityModel);
  object(candidate.models?.providers?.llama, 'models.providers.llama');
  const forgeModel = model(object(entries.forge, 'forge').model);
  if (forgeModel.primary !== 'github-copilot/gpt-6.2-sol'
      || forgeModel.fallbacks !== undefined && (!Array.isArray(forgeModel.fallbacks) || forgeModel.fallbacks.length)) {
    throw new Error('Split migration requires Forge frontier without fallback');
  }
  const delegation = object(mind.subagents, 'frost-mind.subagents');
  if (Object.hasOwn(delegation, 'maxConcurrent') || Object.hasOwn(delegation, 'maxSpawnDepth')) {
    throw new Error('Per-agent subagent bounds are unsupported; review the native defaults');
  }
  if (!Array.isArray(delegation.allowAgents) || delegation.allowAgents.length !== PERSONAS.length
      || new Set(delegation.allowAgents).size !== PERSONAS.length
      || PERSONAS.some(id => !delegation.allowAgents.includes(id))) {
    throw new Error('Split migration requires the exact six-persona allowlist');
  }
  const voiceTools = object(voice.tools, 'frost-voice.tools');
  if (!Array.isArray(voiceTools.allow) || voiceTools.allow.length
      || !Array.isArray(voiceTools.deny) || !voiceTools.deny.includes('*')
      || Object.keys(voiceTools).some(key => !['allow', 'deny', 'codeMode'].includes(key))
      || voiceTools.codeMode?.enabled === true
      || !Array.isArray(voice.skills) || voice.skills.length
      || voice.memory?.search?.enabled !== false
      || voice.subagents?.allowAgents !== undefined
        && (!Array.isArray(voice.subagents.allowAgents) || voice.subagents.allowAgents.length)) {
    throw new Error('Voice agent has nontrivial authority or memory: review it before migration');
  }
  for (const entry of Object.values(entries)) object(entry, 'Agent');
  for (const [id, entry] of Object.entries(entries)) {
    if (id === 'frost-voice') continue;
    for (const field of ['model', 'utilityModel']) {
      const selected = entry[field];
      if (selected && typeof selected === 'object' && selected.fallbacks !== undefined
          && !Array.isArray(selected.fallbacks)) {
        throw new Error('Agent model fallbacks must be an array');
      }
      const refs = typeof selected === 'string' ? [selected]
        : selected && typeof selected === 'object' ? [selected.primary, ...(selected.fallbacks || [])] : [];
      if (refs.some(ref => typeof ref === 'string' && /^llama-voice\//i.test(ref))) {
        throw new Error('A retained agent still selects the retired voice provider');
      }
    }
  }
  if (candidate.bindings !== undefined) {
    if (!Array.isArray(candidate.bindings)) throw new Error('bindings must be an array');
    for (const binding of candidate.bindings) {
      object(binding, 'binding');
      if (binding.agentId === 'main') throw new Error('Ambiguous main channel binding: review it before migration');
      if (RETIRED_AGENTS.has(binding.agentId)) binding.agentId = 'frost';
    }
  }
  const activeMemory = candidate.plugins?.entries?.['active-memory']?.config;
  if (activeMemory && Object.hasOwn(activeMemory, 'agents')) {
    if (!Array.isArray(activeMemory.agents) || activeMemory.agents.includes('frost-voice')
        || activeMemory.agents.includes('frost') && activeMemory.agents.includes('frost-mind')) {
      throw new Error('Ambiguous active-memory agent policy: review it before migration');
    }
    activeMemory.agents = activeMemory.agents.map(id => id === 'frost-mind' ? 'frost' : id);
  }
  const voiceCall = candidate.plugins?.entries?.['voice-call'];
  if (voiceCall?.enabled === true && !Object.hasOwn(voiceCall.config || {}, 'agentId')) {
    throw new Error('Voice Call owner is missing: review it before migration');
  }
  if (voiceCall?.config && Object.hasOwn(voiceCall.config, 'agentId')) {
    if (voiceCall.config.agentId === 'frost-mind') voiceCall.config.agentId = 'frost';
    else if (voiceCall.config.agentId !== 'frost') {
      throw new Error('Ambiguous Voice Call owner: review it before migration');
    }
  }
  if (voiceCall?.config?.numbers !== undefined) {
    const numbers = object(voiceCall.config.numbers, 'voice-call.config.numbers');
    for (const route of Object.values(numbers)) {
      object(route, 'voice-call number route');
      if (route.agentId === 'frost-mind') route.agentId = 'frost';
      else if (route.agentId !== undefined && route.agentId !== 'frost') {
        throw new Error('Ambiguous inbound Voice Call owner: review it before migration');
      }
    }
  }
  rekeyGraphMindPolicy(candidate);
  const subagents = object(defaults.subagents ?? {}, 'agents.defaults.subagents');
  defaults.subagents = { ...subagents, maxConcurrent: 1, maxSpawnDepth: 1, requireAgentId: true };
  entries.frost = { ...mind, model: { ...model(mind.model ?? defaults.model), primary, fallbacks: [] },
    subagents: { ...delegation, requireAgentId: true } };
  delete entries['frost-mind'];
  delete entries['frost-voice'];
}

function buildNativeCandidate(source) {
  object(source, 'config');
  assertResolved(source);
  const candidate = structuredClone(source);
  const agents = object(candidate.agents, 'agents');
  if (Object.hasOwn(agents, 'list')) throw new Error('Use native agents.entries, not legacy agents.list');
  const entries = object(agents.entries, 'agents.entries');
  const split = Object.hasOwn(entries, 'frost-mind') || Object.hasOwn(entries, 'frost-voice');
  if (split) migrateSplit(agents, candidate);
  if (Object.hasOwn(entries, 'main')) {
    if (Object.hasOwn(entries, 'frost')) throw new Error('Use one canonical agents.entries.frost identity');
    entries.frost = entries.main;
    delete entries.main;
  }
  object(entries.frost, 'agents.entries.frost');
  agents.ownership = 'explicit';
  agents.defaults = object(agents.defaults || {}, 'agents.defaults');
  agents.defaults.systemAgent = { ...object(agents.defaults.systemAgent || {}, 'agents.defaults.systemAgent'),
    agentId: 'frost' };
  candidate.talk = { ...object(candidate.talk || {}, 'talk'), agentId: 'frost' };
  if (split) rejectRetiredReferences(candidate);
  for (const [id, value] of Object.entries(entries)) {
    const entry = object(value, `agents.entries.${id}`);
    delete entry.default; // explicit ownership rejects legacy default markers
    if (entry.tools !== undefined) object(entry.tools, `agents.entries.${id}.tools`);
  }
  candidate.tools = object(candidate.tools || {}, 'tools');
  if (candidate.tools.deny !== undefined && (!Array.isArray(candidate.tools.deny)
      || candidate.tools.deny.some(name => typeof name !== 'string'))) {
    throw new Error('tools.deny must be a tool-name array');
  }
  candidate.tools.deny = [...new Set([...(candidate.tools.deny || []), 'voice_call'])];
  candidate.tools.profile ??= 'full';
  candidate.tools.toolSearch = { enabled: true, mode: 'tools', ...candidate.tools.toolSearch };
  const byProvider = object(candidate.tools.byProvider ?? {}, 'tools.byProvider');
  const localKeys = new Set(['llama', ...Object.keys(byProvider)
    .filter(key => /^llama(?:\/|$)/i.test(key))]);
  for (const key of localKeys) {
    const policy = object(byProvider[key] ?? {}, `tools.byProvider.${key}`);
    if (policy.deny !== undefined && (!Array.isArray(policy.deny)
        || policy.deny.some(name => typeof name !== 'string'))) {
      throw new Error(`tools.byProvider.${key}.deny must be a tool-name array`);
    }
    byProvider[key] = { ...policy, deny: [...new Set([...(policy.deny || []),
      'image_generate', 'music_generate', 'video_generate', 'tts'])] };
  }
  candidate.tools.byProvider = byProvider;
  // Discovery does not grant optional plugin tools or erase native restrictions.
  const plugins = candidate.plugins?.entries || {};
  object(plugins, 'plugins.entries');
  const unifi = plugins['snfx-unifi'];
  if (unifi) {
    unifi.config = { ...object(unifi.config || {}, 'snfx-unifi.config'), authorityMode: 'frost-primary' };
  }
  return candidate;
}

function main(argv) {
  if (argv.length !== 4 || argv[0] !== '--source' || argv[2] !== '--output') {
    throw new Error('Usage: build-native-candidate.cjs --source <resolved-private.json> --output <new-private.json>');
  }
  const input = path.resolve(argv[1]);
  const output = path.resolve(argv[3]);
  if (input === output) throw new Error('Candidate output must not replace its source');
  const source = JSON.parse(fs.readFileSync(input, 'utf8'));
  const candidate = buildNativeCandidate(source);
  fs.writeFileSync(output, `${JSON.stringify(candidate, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  const paths = preservedPolicyPaths(source);
  if (paths.length) console.warn(`Preserved native policy; review provenance before retiring legacy boundaries: ${paths.join(', ')}`);
  if (source.agents?.entries?.['frost-mind']) {
    console.warn('Split candidate preserves existing grants and workspace paths; qualify persona grants, guidance, credentials and native references before any apply.');
  }
  console.log('Native candidate created; no runtime configuration was applied. Treat output as credential-bearing.');
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    // Native parse errors can quote credential-bearing source text.
    console.error(error instanceof SyntaxError ? 'Invalid source JSON' : error.message);
    process.exitCode = 1;
  }
}
module.exports = {
  buildNativeCandidate,
  preservedPolicyPaths,
};
