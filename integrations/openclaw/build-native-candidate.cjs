#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { workshopFeatureEnabled, disableWorkshop } = require('./configure-frost-experiences.cjs');

const SELECTORS = ['profile', 'allow', 'alsoAllow', 'deny', 'byProvider', 'toolsBySender'];
const PERSONAS = ['grid', 'hearth', 'atlas', 'nexus', 'forge', 'keeper'];
const RETIRED_AGENTS = new Set(['frost-mind', 'frost-voice']);
const WORKSHOP_PLUGIN_ID = 'skill-workshop';
const WORKSHOP_MODES = new Set(['off', 'propose', 'auto']);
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

function fixedSlots(primary) {
  if (typeof primary !== 'string'
      || !/^llama\/(?:qwen3\.8[-:]27b|frost-live|frost-bg)(?:[-_:].*)?$/i.test(primary)) {
    return null;
  }
  return { live: 'llama/frost-live', background: 'llama/frost-bg' };
}

function addSlotCatalogEntries(candidate, selected, slots) {
  const provider = candidate.models?.providers?.llama;
  if (!provider) return;
  object(provider, 'models.providers.llama');
  if (!Array.isArray(provider.models)) throw new Error('llama provider must have a model catalog');
  const ids = [slots.live.slice(6), slots.background.slice(6)];
  const originalId = selected.slice(6);
  const originals = provider.models.filter(model => model?.id === originalId);
  if (originals.length !== 1) throw new Error('Selected llama model must occur exactly once in the provider catalog');
  const metadata = ({ id, name, ...rest }) => rest;
  for (const id of ids) {
    const matches = provider.models.filter(model => model?.id === id);
    if (matches.length > 1) throw new Error(`Duplicate llama model catalog entry: ${id}`);
    if (matches.length && !isDeepStrictEqual(metadata(matches[0]), metadata(originals[0]))) {
      throw new Error(`Conflicting llama slot model metadata: ${id}`);
    }
    if (!matches.length) provider.models.push({ ...structuredClone(originals[0]), id });
  }
}

function applyFixedSlots(candidate) {
  const agents = object(candidate.agents, 'agents');
  const entries = object(agents.entries, 'agents.entries');
  const defaults = object(agents.defaults, 'agents.defaults');
  const frost = entries.frost;
  if (!frost) return;
  const selection = frost.model ?? defaults.model;
  const selected = typeof selection === 'string' ? selection : selection?.primary;
  const slots = fixedSlots(selected);
  if (!slots) return;
  // Fresh installs have no private provider catalog until native onboarding.
  if (!candidate.models?.providers?.llama) return;
  addSlotCatalogEntries(candidate, selected, slots);
  defaults.model = { primary: slots.live, fallbacks: [] };
  defaults.utilityModel = { primary: slots.live, fallbacks: [] };
  defaults.subagents = {
    ...object(defaults.subagents || {}, 'agents.defaults.subagents'),
    model: { primary: slots.background, fallbacks: [] },
  };
  defaults.models ||= {};
  const alreadySlotted = [slots.live, slots.background].includes(selected)
    && Object.hasOwn(defaults.models, slots.live) && Object.hasOwn(defaults.models, slots.background);
  const selectedParams = alreadySlotted ? {}
    : object(defaults.models[selected]?.params ?? {}, `agents.defaults.models.${selected}.params`);
  defaults.models[slots.live] = {
    ...object(defaults.models[slots.live] || {}, `agents.defaults.models.${slots.live}`),
    params: {
      ...selectedParams,
      ...object(defaults.models[slots.live]?.params || {}, `agents.defaults.models.${slots.live}.params`),
      extraBody: {
        ...object(selectedParams.extraBody ?? {}, `agents.defaults.models.${selected}.params.extraBody`),
        ...object(defaults.models[slots.live]?.params?.extraBody ?? {}, `agents.defaults.models.${slots.live}.params.extraBody`),
        id_slot: 0,
      },
    },
  };
  defaults.models[slots.background] = {
    ...object(defaults.models[slots.background] || {}, `agents.defaults.models.${slots.background}`),
    params: {
      ...selectedParams,
      ...object(defaults.models[slots.background]?.params || {}, `agents.defaults.models.${slots.background}.params`),
      extraBody: {
        ...object(selectedParams.extraBody ?? {}, `agents.defaults.models.${selected}.params.extraBody`),
        ...object(defaults.models[slots.background]?.params?.extraBody ?? {}, `agents.defaults.models.${slots.background}.params.extraBody`),
        id_slot: 1,
      },
    },
  };
  frost.model = { primary: slots.live, fallbacks: [] };
  frost.utilityModel = { primary: slots.live, fallbacks: [] };
  for (const id of PERSONAS) {
    if (id === 'forge' || !entries[id]) continue;
    const entry = entries[id];
    const primary = typeof entry.model === 'string' ? entry.model : entry.model?.primary;
    for (const field of ['model', 'utilityModel']) {
      const current = entry[field];
      const ref = typeof current === 'string' ? current : current?.primary;
      if ((ref && !fixedSlots(ref)) || (!ref && primary && !fixedSlots(primary))) continue;
      entry[field] = { primary: slots.background, fallbacks: [] };
    }
  }
}

function workshopMode(value, label) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !WORKSHOP_MODES.has(value)) {
    throw new Error(`${label} must be "off", "propose", or "auto"`);
  }
  return value;
}

function workshopPluginList(value, label) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string')) {
    throw new Error(`${label} must be a plugin-name array`);
  }
  return value;
}

function isWorkshopPlugin(id) {
  return id.trim().toLowerCase() === WORKSHOP_PLUGIN_ID;
}

function migrateWorkshopOffToAuto(candidate) {
  const skills = candidate.skills === undefined ? {} : object(candidate.skills, 'skills');
  const legacyWorkshop = skills.workshop === undefined ? {} : object(skills.workshop, 'skills.workshop');
  const legacyAutonomous = legacyWorkshop.autonomous === undefined ? {}
    : object(legacyWorkshop.autonomous, 'skills.workshop.autonomous');
  const plugins = candidate.plugins === undefined ? {} : object(candidate.plugins, 'plugins');
  const entries = plugins.entries === undefined ? {} : object(plugins.entries, 'plugins.entries');
  const entry = entries[WORKSHOP_PLUGIN_ID] === undefined ? {}
    : object(entries[WORKSHOP_PLUGIN_ID], `plugins.entries.${WORKSHOP_PLUGIN_ID}`);
  const config = entry.config === undefined ? {} : object(entry.config, `plugins.entries.${WORKSHOP_PLUGIN_ID}.config`);
  const autonomous = config.autonomous === undefined ? {}
    : object(config.autonomous, `plugins.entries.${WORKSHOP_PLUGIN_ID}.config.autonomous`);
  const pluginMode = workshopMode(autonomous.mode, `plugins.entries.${WORKSHOP_PLUGIN_ID}.config.autonomous.mode`);
  const legacyMode = workshopMode(legacyAutonomous.mode, 'skills.workshop.autonomous.mode');
  if (pluginMode === 'auto' || pluginMode === 'propose'
      || legacyMode === 'auto' || legacyMode === 'propose') return;

  if (plugins.enabled !== undefined && typeof plugins.enabled !== 'boolean') {
    throw new Error('plugins.enabled must be a boolean before enabling Skill Workshop learning');
  }
  if (plugins.enabled === false) {
    throw new Error('Cannot enable Skill Workshop learning: plugins.enabled is false');
  }
  if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') {
    throw new Error(`plugins.entries.${WORKSHOP_PLUGIN_ID}.enabled must be a boolean`);
  }
  if (entry.enabled === false) {
    throw new Error(`Cannot enable Skill Workshop learning: plugins.entries.${WORKSHOP_PLUGIN_ID}.enabled is false`);
  }
  const deny = workshopPluginList(plugins.deny, 'plugins.deny');
  if (deny?.some(isWorkshopPlugin)) {
    throw new Error(`Cannot enable Skill Workshop learning: ${WORKSHOP_PLUGIN_ID} is denied`);
  }
  const allow = workshopPluginList(plugins.allow, 'plugins.allow');
  if (allow?.length && !allow.some(isWorkshopPlugin)) {
    throw new Error(`Cannot enable Skill Workshop learning: nonempty plugins.allow excludes ${WORKSHOP_PLUGIN_ID}`);
  }

  candidate.plugins = {
    ...plugins,
    entries: {
      ...entries,
      [WORKSHOP_PLUGIN_ID]: {
        ...entry,
        enabled: true,
        config: {
          ...config,
          autonomous: { ...autonomous, mode: 'auto', channelNotices: true },
        },
      },
    },
  };
  const meta = candidate.meta === undefined ? {} : object(candidate.meta, 'meta');
  const migrations = meta.migrations === undefined ? {} : object(meta.migrations, 'meta.migrations');
  candidate.meta = { ...meta, migrations: { ...migrations, skillWorkshopPlugin: true } };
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

function grantFrostGraphTools(candidate) {
  const graph = candidate.plugins?.entries?.['microsoft-graph'];
  const services = graph?.config?.policy?.services;
  if (graph?.enabled !== true || graph.config?.enabled !== true || services === undefined) return;
  object(services, 'Graph policy services');
  const tools = new Set();
  for (const [service, read, write, writeOperations] of [
    ['mail', 'outlook_mail_read', 'outlook_mail_write', ['draft', 'update', 'send']],
    ['calendar', 'outlook_calendar_read', 'outlook_calendar_write', ['create', 'update', 'respond']],
    ['todo', 'microsoft_todo_read', 'microsoft_todo_write', ['create', 'update']],
  ]) {
    const grant = services[service]?.agents?.frost;
    if (grant === undefined) continue;
    object(grant, `Graph ${service} frost grant`);
    if (!Array.isArray(grant.operations) || grant.operations.some(op => typeof op !== 'string')) {
      throw new Error(`Graph ${service} frost operations must be an array`);
    }
    if (grant.operations.includes('read')) tools.add(read);
    if (writeOperations.some(op => grant.operations.includes(op))) tools.add(write);
  }
  const roots = services.onedrive?.allowed_roots;
  if (roots !== undefined) {
    if (!Array.isArray(roots)) throw new Error('Graph OneDrive allowed_roots must be an array');
    for (const root of roots) {
      object(root, 'Graph OneDrive root');
      const permissions = root.agents?.frost?.permissions;
      if (root.permissions?.read === true && permissions?.read === true) {
        for (const tool of ['onedrive_search', 'onedrive_list', 'onedrive_read', 'onedrive_download',
          'onedrive_agents_instructions']) tools.add(tool);
      }
      if (root.permissions?.write === true && permissions?.write === true) {
        for (const tool of ['onedrive_upload', 'onedrive_update', 'onedrive_metadata_update',
          'onedrive_create_folder', 'onedrive_agents_instructions']) tools.add(tool);
      }
    }
  }
  if (!tools.size) return;
  const allowedPlugins = candidate.plugins.allow;
  if (Array.isArray(allowedPlugins) && !allowedPlugins.includes('microsoft-graph')) {
    throw new Error('Frost Graph tools require microsoft-graph in the plugin allowlist');
  }
  const frost = candidate.agents.entries.frost;
  const policy = object(frost.tools ?? {}, 'agents.entries.frost.tools');
  for (const key of ['allow', 'alsoAllow']) {
    if (policy[key] !== undefined && (!Array.isArray(policy[key])
        || policy[key].some(name => typeof name !== 'string'))) {
      throw new Error(`agents.entries.frost.tools.${key} must be a tool-name array`);
    }
  }
  const writes = ['outlook_mail_write', 'outlook_calendar_write', 'microsoft_todo_write',
    'onedrive_upload', 'onedrive_update', 'onedrive_metadata_update', 'onedrive_create_folder'];
  if (writes.some(tool => tools.has(tool))) {
    const publisher = candidate.plugins.entries['snfx-board-publisher'];
    if (graph.config.warningApprovalsRequired !== true || publisher?.enabled !== true
        || Array.isArray(allowedPlugins) && !allowedPlugins.includes('snfx-board-publisher')) {
      throw new Error('Graph write tools require the enabled native approval hook and Graph warning approvals');
    }
    if (!(policy.allow || []).includes('ask_user') && !(policy.alsoAllow || []).includes('ask_user')) {
      throw new Error('Graph write tools require Frost ask_user access');
    }
    if ([candidate.tools, candidate.agents.defaults?.tools, policy].some(entry =>
      Array.isArray(entry?.deny) && (entry.deny.includes('*') || entry.deny.includes('ask_user')))) {
      throw new Error('Graph write tools require Frost ask_user not to be denied');
    }
  }
  const key = policy.allow !== undefined ? 'allow' : 'alsoAllow';
  frost.tools = { ...policy, [key]: [...new Set([...(policy[key] || []), ...tools])] };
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
    else if (!['frost', 'nexus'].includes(voiceCall.config.agentId)) {
      throw new Error('Ambiguous Voice Call owner: review it before migration');
    }
  }
  if (voiceCall?.config?.numbers !== undefined) {
    const numbers = object(voiceCall.config.numbers, 'voice-call.config.numbers');
    for (const route of Object.values(numbers)) {
      object(route, 'voice-call number route');
      if (route.agentId === 'frost-mind') route.agentId = 'frost';
      else if (route.agentId !== undefined && !['frost', 'nexus'].includes(route.agentId)) {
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

function configureNexusCallsAndMessaging(candidate) {
  const plugins = candidate.plugins?.entries || {};
  const voice = plugins['voice-call'];
  const calls = plugins['snfx-calls']?.enabled === true;
  const messaging = plugins['snfx-communications']?.enabled === true;
  if (calls && voice?.enabled !== true) throw new Error('NEXUS calls require the Voice Call plugin');
  if (calls) {
    const config = object(voice.config, 'voice-call.config');
    if (!['frost', 'nexus'].includes(config.agentId)) {
      throw new Error('Ambiguous Voice Call owner: review it before migration');
    }
    if (!candidate.agents.entries.nexus) throw new Error('Voice Call requires an existing NEXUS agent');
    config.agentId = 'nexus';
    if (config.numbers !== undefined) {
      for (const route of Object.values(object(config.numbers, 'voice-call.config.numbers'))) {
        object(route, 'voice-call number route');
        if (route.agentId !== undefined && !['frost', 'nexus'].includes(route.agentId)) {
          throw new Error('Ambiguous inbound Voice Call owner: review it before migration');
        }
        if (route.agentId !== undefined) route.agentId = 'nexus';
      }
    }
  }
  if (!calls && !messaging) return;
  const nexus = object(candidate.agents.entries.nexus, 'agents.entries.nexus');
  const frost = object(candidate.agents.entries.frost, 'agents.entries.frost');
  const names = [...(calls ? ['nexus_call'] : []), ...(messaging ? ['nexus_messaging_send'] : [])];
  for (const key of ['allow', 'deny']) {
    if (candidate.plugins[key] !== undefined && (!Array.isArray(candidate.plugins[key])
        || candidate.plugins[key].some(id => typeof id !== 'string'))) {
      throw new Error(`plugins.${key} must be a plugin-name array`);
    }
  }
  for (const plugin of [...(calls ? ['snfx-calls', 'voice-call'] : []),
    ...(messaging ? ['snfx-communications'] : [])]) {
    if (candidate.plugins.enabled === false || candidate.plugins.deny?.includes(plugin)
        || candidate.plugins.deny?.includes('*')
        || Array.isArray(candidate.plugins.allow) && !candidate.plugins.allow.includes(plugin)) {
      throw new Error(`NEXUS requires ${plugin} to be admitted by the plugin policy`);
    }
  }
  function checkInherited(policy, label, required) {
    if (!policy) return;
    object(policy, label);
    for (const field of ['allow', 'alsoAllow', 'deny']) {
      if (policy[field] !== undefined && (!Array.isArray(policy[field])
          || policy[field].some(value => typeof value !== 'string'))) {
        throw new Error(`${label}.${field} must be a tool-name array`);
      }
    }
    if (policy.deny?.some(value => value.includes('*') || value.startsWith('group:')
        || required.includes(value))) throw new Error(`${label}.deny requires review`);
    if (policy.allow?.length && required.some(name => !policy.allow.includes(name) && !policy.allow.includes('*'))) {
      throw new Error(`${label}.allow does not admit the required tools`);
    }
    if (policy.profile && policy.profile !== 'full'
        && required.some(name => !policy.allow?.includes(name) && !policy.alsoAllow?.includes(name))) {
      throw new Error(`${label}.profile requires review`);
    }
    if (policy.toolsBySender !== undefined) throw new Error(`${label}.toolsBySender requires review`);
    if (policy.byProvider !== undefined) {
      for (const [provider, child] of Object.entries(object(policy.byProvider, `${label}.byProvider`))) {
        checkInherited(child, `${label}.byProvider.${provider}`, required);
      }
    }
  }
  for (const [agent, label, required] of [
    [nexus, 'agents.entries.nexus.tools', names],
    [frost, 'agents.entries.frost.tools', ['sessions_spawn']],
  ]) {
    checkInherited(candidate.tools, 'tools', required);
    checkInherited(candidate.agents.defaults.tools, 'agents.defaults.tools', required);
    if (agent.tools?.byProvider !== undefined) {
      for (const [provider, policy] of Object.entries(object(agent.tools.byProvider, `${label}.byProvider`))) {
        checkInherited(policy, `${label}.byProvider.${provider}`, required);
      }
    }
    if (agent.tools?.toolsBySender !== undefined) throw new Error(`${label}.toolsBySender requires review`);
  }
  function admit(agent, label, required) {
    const policy = object(agent.tools ?? {}, `${label}.tools`);
    for (const field of ['allow', 'alsoAllow', 'deny']) {
      if (policy[field] !== undefined && (!Array.isArray(policy[field])
          || policy[field].some(value => typeof value !== 'string'))) {
        throw new Error(`${label}.tools.${field} must be a tool-name array`);
      }
    }
    if (policy.allow !== undefined && policy.alsoAllow !== undefined) {
      throw new Error(`${label} cannot set both allow and alsoAllow`);
    }
    if (policy.allow?.length === 0) {
      throw new Error(`${label}.tools.allow is empty and needs review before adding optional tools`);
    }
    if (policy.deny?.some(value => value === '*' || required.includes(value)
        || value.includes('*') || value.startsWith('group:'))) {
      throw new Error(`${label} has a deny policy requiring review`);
    }
    const field = policy.allow !== undefined ? 'allow' : 'alsoAllow';
    agent.tools = { ...policy, [field]: [...new Set([...(policy[field] || []), ...required])] };
  }
  admit(nexus, 'agents.entries.nexus', names);
  admit(frost, 'agents.entries.frost', ['sessions_spawn']);
  const subagents = object(frost.subagents ?? {}, 'agents.entries.frost.subagents');
  if (!Array.isArray(subagents.allowAgents)
      || subagents.allowAgents.some(id => typeof id !== 'string')) {
    throw new Error('Frost subagent allowAgents must be an agent-name array');
  }
  for (const limits of [candidate.agents.defaults.subagents, subagents]) {
    if (limits?.maxConcurrent === 0 || limits?.maxSpawnDepth === 0) {
      throw new Error('Frost subagent limits require review');
    }
  }
  frost.subagents = { ...subagents, allowAgents: [...new Set([...(subagents.allowAgents || []), 'nexus'])] };
}

function buildNativeCandidate(source, { workshopEnabled = workshopFeatureEnabled() } = {}) {
  object(source, 'config');
  assertResolved(source);
  const candidate = structuredClone(source);
  const agents = object(candidate.agents, 'agents');
  if (Object.hasOwn(agents, 'list')) throw new Error('Use native agents.entries, not legacy agents.list');
  const entries = object(agents.entries, 'agents.entries');
  const split = Object.hasOwn(entries, 'frost-mind') || Object.hasOwn(entries, 'frost-voice');
  if (split) migrateSplit(agents, candidate);
  const publisherConfig = candidate.plugins?.entries?.['snfx-board-publisher']?.config;
  if (publisherConfig && Object.hasOwn(publisherConfig, 'agentIds')) {
    if (!Array.isArray(publisherConfig.agentIds) || publisherConfig.agentIds.some(id => typeof id !== 'string')) {
      throw new Error('snfx-board-publisher.config.agentIds must be an agent-name array');
    }
    if (publisherConfig.agentIds.length) {
      publisherConfig.agentIds = [...new Set([...publisherConfig.agentIds.filter(id => !RETIRED_AGENTS.has(id)), 'frost'])];
    }
  }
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
  applyFixedSlots(candidate);
  if (workshopEnabled) {
    migrateWorkshopOffToAuto(candidate);
  } else {
    disableWorkshop(candidate);
  }
  if (split) rejectRetiredReferences(candidate);
  for (const [id, value] of Object.entries(entries)) {
    const entry = object(value, `agents.entries.${id}`);
    delete entry.default; // explicit ownership rejects legacy default markers
    if (entry.tools !== undefined) object(entry.tools, `agents.entries.${id}.tools`);
  }
  grantFrostGraphTools(candidate);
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
  configureNexusCallsAndMessaging(candidate);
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
