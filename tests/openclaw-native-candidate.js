'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildNativeCandidate, preservedPolicyPaths } = require('../integrations/openclaw/build-native-candidate.cjs');
const { resolveOpenclawWarmupTarget } = require('../lib/modelWarmer');

const source = {
  agents: { ownership: 'explicit', defaults: { models: { 'github-copilot/auto': { agentRuntime: { id: 'copilot' } } } },
    entries: {
      frost: { identity: { name: 'Frost' }, tools: { profile: 'minimal', deny: ['snfx-unifi'] } },
      grid: { identity: { name: 'GRID' }, default: true, tools: { allow: ['unifi_network__read'] } },
    } },
  tools: { profile: 'messaging', allow: ['legacy'], byProvider: { old: { deny: ['*'] } },
    exec: { host: 'sandbox', ask: 'off', security: 'full' },
    github: { authProfile: 'existing' } },
  auth: { profiles: { copilot: { provider: 'github-copilot', mode: 'oauth' } } },
  models: { providers: { llama: { baseUrl: 'http://local.invalid' }, vllm: { baseUrl: 'http://local.invalid/v1' } } },
  channels: { signal: { account: 'fixture' }, whatsapp: { enabled: true } },
  mcp: { servers: { m365: { command: 'existing', approval: 'always' } } },
  plugins: { allow: ['snfx-unifi', 'copilot'], entries: {
    copilot: { enabled: true },
    'snfx-unifi': { enabled: true, config: { origin: 'https://console.invalid', enableWrites: true,
      credentialFiles: { network: '/private/network.json' } } },
    disabled: { enabled: false },
  } },
};
const before = structuredClone(source);
const publisherSource = structuredClone(source);
publisherSource.plugins.entries['snfx-board-publisher'] = {
  enabled: true, config: { agentIds: ['grid', 'frost-mind', 'frost-voice'], marker: 'preserved' },
};
const publisherCandidate = buildNativeCandidate(publisherSource);
assert.deepEqual(publisherCandidate.plugins.entries['snfx-board-publisher'].config,
  { agentIds: ['grid', 'frost'], marker: 'preserved' });
assert.deepEqual(publisherSource.plugins.entries['snfx-board-publisher'].config.agentIds,
  ['grid', 'frost-mind', 'frost-voice']);
const defaultPublisher = structuredClone(publisherSource);
defaultPublisher.plugins.entries['snfx-board-publisher'].config.agentIds = [];
assert.deepEqual(buildNativeCandidate(defaultPublisher).plugins.entries['snfx-board-publisher'].config.agentIds, []);
const invalidPublisher = structuredClone(publisherSource);
invalidPublisher.plugins.entries['snfx-board-publisher'].config.agentIds = ['grid', null];
assert.throws(() => buildNativeCandidate(invalidPublisher), /agentIds must be an agent-name array/);
const candidate = buildNativeCandidate(source);
assert.deepEqual(source, before, 'source must be untouched');
for (const key of ['auth', 'models', 'channels', 'mcp']) assert.deepEqual(candidate[key], source[key]);
assert.deepEqual(candidate.plugins.allow, source.plugins.allow);
assert.equal(candidate.agents.defaults.systemAgent.agentId, 'frost');
assert.equal(candidate.talk.agentId, 'frost');
assert.equal(candidate.skills, undefined, 'candidate does not invent the retired stock 11.10 Workshop key');
assert.equal(candidate.plugins.entries['skill-workshop'].enabled, false,
  'Workshop stays disabled by default');
for (const mode of ['off', 'propose', 'auto']) {
  const selected = structuredClone(source);
  selected.skills = { load: { extraDirs: ['/private/methods'] } };
  selected.plugins.allow.push('skill-workshop');
  selected.plugins.entries['skill-workshop'] = {
    enabled: true, config: { autonomous: { mode, channelNotices: false }, maxSkillBytes: 40000 },
  };
  selected.meta = { owner: 'fixture', migrations: { unrelated: true } };
  const selectedBefore = structuredClone(selected);
  const result = buildNativeCandidate(selected, { workshopEnabled: true });
  assert.deepEqual(selected, selectedBefore);
  assert.deepEqual(result.skills, selected.skills);
  const expectedWorkshop = structuredClone(selected.plugins.entries['skill-workshop']);
  if (mode === 'off') expectedWorkshop.config.autonomous.mode = 'auto';
  assert.deepEqual(result.plugins.entries['skill-workshop'], expectedWorkshop);
  assert.deepEqual(result.plugins.allow, selected.plugins.allow, 'candidate does not authorize plugin access');
  assert.deepEqual(result.meta, {
    ...selected.meta,
    migrations: { ...selected.meta.migrations, ...(mode === 'off' ? { skillWorkshopPlugin: true } : {}) },
  });
  const legacy = structuredClone(source);
  legacy.plugins.allow.push('skill-workshop');
  legacy.skills = { workshop: { autonomous: { mode, channelNotices: false } } };
  const legacyCandidate = buildNativeCandidate(legacy, { workshopEnabled: true });
  assert.deepEqual(legacyCandidate.skills, legacy.skills, 'other legacy skill settings remain unchanged');
  if (mode === 'off') {
    assert.equal(legacyCandidate.plugins.entries['skill-workshop'].config.autonomous.mode, 'auto');
    assert.equal(legacyCandidate.meta.migrations.skillWorkshopPlugin, true);
  } else {
    assert.equal(legacyCandidate.plugins.entries['skill-workshop'], undefined);
    assert.equal(legacyCandidate.meta, undefined, 'propose and auto policies do not trigger migration');
  }
}
const workshopOff = () => {
  const config = structuredClone(source);
  config.plugins.allow.push('skill-workshop');
  config.skills = { workshop: { autonomous: { mode: 'off' } } };
  return config;
};
for (const [label, configure, expectedError] of [
  ['globally disabled', config => { config.plugins.enabled = false; }, /plugins\.enabled is false/],
  ['entry disabled', config => {
    config.plugins.entries['skill-workshop'] = { enabled: false, config: { autonomous: { mode: 'off' } } };
  }, /entries\.skill-workshop\.enabled is false/],
  ['denied', config => { config.plugins.deny = ['skill-workshop']; }, /skill-workshop is denied/],
  ['excluded from allowlist', config => { config.plugins.allow = ['copilot']; }, /plugins\.allow excludes skill-workshop/],
]) {
  const blocked = workshopOff();
  configure(blocked);
  const blockedBefore = structuredClone(blocked);
  assert.throws(() => buildNativeCandidate(blocked, { workshopEnabled: true }), expectedError, label);
  assert.deepEqual(blocked, blockedBefore, `${label} source stays untouched`);
}
const invalidWorkshopMode = workshopOff();
invalidWorkshopMode.plugins.entries['skill-workshop'] = {
  config: { autonomous: { mode: 'experimental' } },
};
assert.throws(() => buildNativeCandidate(invalidWorkshopMode, { workshopEnabled: true }), /"off", "propose", or "auto"/);
const invalidWorkshopPolicy = workshopOff();
invalidWorkshopPolicy.plugins.deny = 'skill-workshop';
assert.throws(() => buildNativeCandidate(invalidWorkshopPolicy, { workshopEnabled: true }), /plugins\.deny must be a plugin-name array/);
const alreadyEnabledWorkshop = structuredClone(source);
alreadyEnabledWorkshop.plugins.entries['skill-workshop'] = {
  enabled: true, config: { autonomous: { mode: 'auto' } },
};
assert.equal(buildNativeCandidate(alreadyEnabledWorkshop).plugins.entries['skill-workshop'].enabled, false,
  'the default gate disables an existing automatic Workshop configuration');
assert.deepEqual(candidate.agents.defaults.models, source.agents.defaults.models);
assert.equal(Object.hasOwn(candidate.agents.entries.frost, 'default'), false);
assert.equal(Object.hasOwn(candidate.agents.entries.grid, 'default'), false);
assert.deepEqual(candidate.agents.entries.grid.identity, source.agents.entries.grid.identity);
assert.deepEqual(candidate.agents.entries.frost.tools, source.agents.entries.frost.tools);
assert.deepEqual(candidate.agents.entries.grid.tools, source.agents.entries.grid.tools);
const localGenerationPolicies = {
  llama: { deny: ['image_generate', 'music_generate', 'video_generate', 'tts'] },
};
assert.deepEqual(candidate.tools.byProvider, { ...source.tools.byProvider, ...localGenerationPolicies });
assert.deepEqual(candidate.tools.deny, ['voice_call']);
assert.equal(candidate.tools.profile, source.tools.profile);
assert.equal(candidate.tools.alsoAllow, undefined, 'Enabled plugins do not imply optional tool grants');
assert.deepEqual(candidate.tools.exec, source.tools.exec);
assert.deepEqual(candidate.tools.toolSearch, { enabled: true, mode: 'tools' });
const directory = structuredClone(source);
directory.tools.toolSearch = { enabled: true, mode: 'directory', searchDefaultLimit: 4, maxSearchLimit: 12 };
assert.deepEqual(buildNativeCandidate(directory).tools.toolSearch,
  directory.tools.toolSearch);
const disabledDiscovery = structuredClone(source);
disabledDiscovery.tools.toolSearch = { enabled: false, mode: 'directory' };
assert.deepEqual(buildNativeCandidate(disabledDiscovery).tools.toolSearch, disabledDiscovery.tools.toolSearch);
const unrestricted = structuredClone(source);
delete unrestricted.tools;
delete unrestricted.agents.entries.frost.tools;
delete unrestricted.agents.entries.grid.tools;
const shared = buildNativeCandidate(unrestricted);
assert.deepEqual(shared.tools, { profile: 'full', toolSearch: { enabled: true, mode: 'tools' },
  deny: ['voice_call'], byProvider: localGenerationPolicies });
assert.equal(shared.agents.entries.frost.tools, undefined, 'No persona-specific route or allowlist is required');
assert.equal(shared.agents.entries.grid.tools, undefined);
const restrictive = structuredClone(source);
restrictive.tools.alsoAllow = ['existing'];
restrictive.tools.deny = ['exec', 'snfx-unifi'];
restrictive.tools.toolsBySender = { fixture: { allow: ['read'] } };
restrictive.agents.defaults.tools = { deny: ['write'] };
assert.deepEqual(buildNativeCandidate(restrictive).tools,
  { ...restrictive.tools, byProvider: { ...restrictive.tools.byProvider, ...localGenerationPolicies },
    deny: ['exec', 'snfx-unifi', 'voice_call'], toolSearch: { enabled: true, mode: 'tools' } });
const alreadyDenied = structuredClone(restrictive);
alreadyDenied.tools.deny.push('voice_call');
alreadyDenied.agents.entries.frost.tools.allow = ['voice_call', 'frost_call'];
alreadyDenied.tools.byProvider.llama = { allow: ['voice_call', 'frost_call'] };
const deniedCandidate = buildNativeCandidate(alreadyDenied);
assert.deepEqual(deniedCandidate.tools.deny, ['exec', 'snfx-unifi', 'voice_call']);
assert.deepEqual(deniedCandidate.agents.entries.frost.tools.allow, ['voice_call', 'frost_call']);
assert.deepEqual(deniedCandidate.tools.byProvider.llama.allow, ['voice_call', 'frost_call']);
assert.deepEqual(buildNativeCandidate(deniedCandidate), deniedCandidate);
assert.throws(() => buildNativeCandidate({ ...source, tools: { deny: 'voice_call' } }));
assert.throws(() => buildNativeCandidate({ ...source, tools: { deny: [null] } }));
assert.deepEqual(buildNativeCandidate(restrictive).agents.defaults.tools, restrictive.agents.defaults.tools);
assert.deepEqual(preservedPolicyPaths(source), [
  'agents.entries.frost.tools.deny', 'agents.entries.frost.tools.profile',
  'agents.entries.grid.tools.allow', 'tools.allow', 'tools.byProvider', 'tools.profile',
]);
assert.equal(candidate.tools.elevated, undefined);
assert.equal(candidate.agents.defaults.elevatedDefault, undefined);
assert.equal(candidate.agents.defaults.subagents, undefined);
const delegation = structuredClone(source);
delegation.agents.defaults.subagents = { allowAgents: [], maxSpawnDepth: 2 };
delegation.agents.entries.frost.subagents = { allowAgents: ['frost'], thinking: 'off' };
const delegated = buildNativeCandidate(delegation);
assert.deepEqual(delegated.agents.defaults.subagents, delegation.agents.defaults.subagents);
assert.deepEqual(delegated.agents.entries.frost.subagents, delegation.agents.entries.frost.subagents);
assert.deepEqual(candidate.tools.github, source.tools.github);
assert.deepEqual(candidate.plugins.entries['snfx-unifi'].config,
  { ...source.plugins.entries['snfx-unifi'].config, authorityMode: 'frost-primary' });
assert.deepEqual(buildNativeCandidate(candidate), candidate, 'candidate reset is idempotent');
const local = structuredClone(source);
local.models.providers.llama.models = [{
  id: 'qwen3.8:27b-q4_K_M', reasoning: true, maxTokens: 4096, contextWindow: 32768,
  compat: { supportsStore: false },
}, { id: 'other-model', reasoning: false, maxTokens: 512 }];
local.agents.defaults.models['llama/qwen3.8:27b-q4_K_M'] = { alias: 'local', params: {
  temperature: 0.6, chat_template_kwargs: { enable_thinking: false, fixture: true },
  extraBody: { inherited: 'kept' },
} };
local.agents.defaults.model = {
  primary: 'llama/qwen3.8:27b-q4_K_M', fallbacks: ['github-copilot/gpt-5-mini'],
};
local.models.providers.llama.api = 'openai-completions';
local.agents.entries.grid.model = { primary: 'github-copilot/frontier-fixture', fallbacks: [] };
local.agents.defaults.models['llama/frost-live'] = { params: { extraBody: { custom: true, id_slot: 99 } } };
local.agents.defaults.models['llama/frost-bg'] = { params: { extraBody: { other: 'kept' } } };
const localBefore = structuredClone(local);
for (const thinking of [undefined, 'off', 'high']) {
  const configured = structuredClone(local);
  if (thinking) configured.agents.defaults.models['llama/qwen3.8:27b-q4_K_M'].params.thinking = thinking;
  const rebuilt = buildNativeCandidate(configured);
  assert.deepEqual(rebuilt.models.providers.llama.models, [
    ...configured.models.providers.llama.models,
    { ...configured.models.providers.llama.models[0], id: 'frost-live' },
    { ...configured.models.providers.llama.models[0], id: 'frost-bg' },
  ], 'Slot catalog entries retain the selected model metadata and existing entries');
  assert.deepEqual(rebuilt.agents.defaults.model, { primary: 'llama/frost-live', fallbacks: [] });
  assert.deepEqual(rebuilt.agents.defaults.utilityModel, { primary: 'llama/frost-live', fallbacks: [] });
  assert.deepEqual(rebuilt.agents.defaults.subagents.model,
    { primary: 'llama/frost-bg', fallbacks: [] });
  assert.deepEqual(rebuilt.agents.defaults.models['llama/frost-live'].params.extraBody,
    { inherited: 'kept', custom: true, id_slot: 0 });
  assert.deepEqual(rebuilt.agents.defaults.models['llama/frost-bg'].params.extraBody,
    { inherited: 'kept', other: 'kept', id_slot: 1 });
  assert.equal(rebuilt.agents.defaults.models['llama/frost-live'].params.temperature, 0.6);
  assert.equal(rebuilt.agents.defaults.models['llama/frost-bg'].params.temperature, 0.6);
  assert.deepEqual(rebuilt.agents.entries.grid.model, configured.agents.entries.grid.model);
  assert.equal(rebuilt.agents.entries.grid.utilityModel, undefined);
  assert.equal(resolveOpenclawWarmupTarget({ valid: true, config: rebuilt }).model, 'frost-bg');
  assert.equal(resolveOpenclawWarmupTarget({ valid: true, config: rebuilt }).slot, 1);
  assert.equal(rebuilt.agents.defaults.systemAgent.agentId, 'frost');
  assert.ok(rebuilt.agents.defaults.models['llama/qwen3.8:27b-q4_K_M'],
    'Existing provider model params remain native');
  assert.deepEqual(buildNativeCandidate(rebuilt), rebuilt);
}
assert.deepEqual(local, localBefore, 'source model configuration is untouched');
const notOnboarded = structuredClone(local);
delete notOnboarded.models.providers.llama;
assert.deepEqual(buildNativeCandidate(notOnboarded).agents.defaults.model, notOnboarded.agents.defaults.model,
  'Fresh configuration without a private provider catalog does not invent model aliases');
const duplicateSlot = structuredClone(local);
duplicateSlot.models.providers.llama.models.push({ id: 'frost-bg' }, { id: 'frost-bg' });
assert.throws(() => buildNativeCandidate(duplicateSlot), /Duplicate llama model catalog entry/);
const conflictingSlot = structuredClone(local);
conflictingSlot.models.providers.llama.models.push({ ...local.models.providers.llama.models[0],
  id: 'frost-live', maxTokens: 1 });
assert.throws(() => buildNativeCandidate(conflictingSlot), /Conflicting llama slot model metadata/);
const missingSelected = structuredClone(local);
missingSelected.models.providers.llama.models = [];
assert.throws(() => buildNativeCandidate(missingSelected), /Selected llama model must occur exactly once/);
const mixedSelection = structuredClone(local);
mixedSelection.agents.entries.grid.model = 'github-copilot/frontier-fixture';
mixedSelection.agents.entries.grid.utilityModel = { primary: 'github-copilot/utility', fallbacks: ['other/model'] };
const mixedCandidate = buildNativeCandidate(mixedSelection);
assert.deepEqual(mixedCandidate.agents.entries.grid.model, mixedSelection.agents.entries.grid.model);
assert.deepEqual(mixedCandidate.agents.entries.grid.utilityModel, mixedSelection.agents.entries.grid.utilityModel);
const scoped = structuredClone(source);
scoped.tools.byProvider['llama/local-fixture'] = { allow: ['read', 'image_generate'], deny: ['exec'] };
scoped.tools.byProvider['github-copilot/frontier-fixture'] = { allow: ['image_generate'] };
const scopedCandidate = buildNativeCandidate(scoped);
assert.deepEqual(scopedCandidate.tools.byProvider['llama/local-fixture'], {
  allow: ['read', 'image_generate'], deny: ['exec', 'image_generate', 'music_generate', 'video_generate', 'tts'],
}, 'Exact-model overrides must not reoffer generation to local models');
assert.deepEqual(scopedCandidate.tools.byProvider['github-copilot/frontier-fixture'],
  scoped.tools.byProvider['github-copilot/frontier-fixture'], 'Frontier tool authority is unchanged');
assert.deepEqual(buildNativeCandidate(scopedCandidate), scopedCandidate);
assert.throws(() => buildNativeCandidate({ ...source, tools: { byProvider: [] } }));
assert.throws(() => buildNativeCandidate({ ...source, tools: { byProvider: { llama: { deny: 'exec' } } } }));
const graph = structuredClone(source);
graph.plugins.entries['microsoft-graph'] = { enabled: true, config: {
  enabled: true, warningApprovalsRequired: true, policy: {
    version: 2, rules: { default: 'deny' }, services: {
      mail: { agents: { nexus: { resources: ['me'], operations: ['read', 'draft', 'send'] } } },
      calendar: { agents: {} },
      contacts: { agents: {
        hearth: { resources: ['me'], operations: ['read', 'create', 'update'] },
        nexus: { resources: ['me'], operations: ['read', 'delete'] },
      } },
      todo: { agents: { hearth: { operations: ['read', 'create'] } } },
      onedrive: { allowed_roots: [{ label: 'documents', drive_id: 'fixture-drive', item_id: 'fixture-item',
        include_descendants: true, permissions: { read: true, write: true, delete: false },
        agents: { hearth: { permissions: { read: true, write: true, delete: true } } } }] },
    },
  },
} };
assert.deepEqual(buildNativeCandidate(graph).plugins.entries['microsoft-graph'],
  graph.plugins.entries['microsoft-graph'], 'Candidate discovery must not union explicit integration grants');
assert.deepEqual(graph.plugins.entries['microsoft-graph'].config.policy.services.contacts.agents,
  { hearth: { resources: ['me'], operations: ['read', 'create', 'update'] },
    nexus: { resources: ['me'], operations: ['read', 'delete'] } },
  'Existing per-agent Graph authority remains distinct');
assert.equal('alignGraphNativeAccess' in require('../integrations/openclaw/build-native-candidate.cjs'), false,
  'No helper may union grants across agent identities');
for (const invalid of [
  null, {}, { agents: { list: [] } }, { agents: { entries: [] } },
  { agents: { entries: { grid: {} } } },
  { ...source, plugins: { entries: { test: { config: { $include: 'private.json' } } } } },
]) assert.throws(() => buildNativeCandidate(invalid));
const legacyMain = structuredClone(source);
legacyMain.agents.entries.main = legacyMain.agents.entries.frost;
delete legacyMain.agents.entries.frost;
const canonical = buildNativeCandidate(legacyMain);
assert.deepEqual(Object.keys(canonical.agents.entries).sort(), ['frost', 'grid']);
assert.deepEqual(canonical.agents.entries.frost, legacyMain.agents.entries.main);
assert.throws(() => buildNativeCandidate({ ...source, agents: { ...source.agents,
  entries: { ...source.agents.entries, main: {} } } }), /one canonical/);

const split = structuredClone(source);
const personas = ['grid', 'hearth', 'atlas', 'nexus', 'forge', 'keeper'];
split.agents.defaults.model = { primary: 'llama/qwen3.8-27b', fallbacks: [] };
split.models.providers.llama.models = [{
  id: 'qwen3.8-27b', name: 'Qwen 27B', contextWindow: 32768, maxTokens: 1024,
}];
split.agents.defaults.systemAgent = { agentId: 'frost-mind', fixture: true };
split.agents.defaults.subagents = { maxConcurrent: 2, maxSpawnDepth: 2, thinking: 'off' };
delete split.agents.entries.frost;
for (const id of personas) split.agents.entries[id] = { identity: { name: id } };
split.agents.entries.forge.model = { primary: 'github-copilot/gpt-6.2-sol', fallbacks: [] };
split.agents.entries['frost-mind'] = {
  identity: { name: 'Frost' }, workspace: '/private/workspaces/frost-mind',
  agentDir: '/private/agents/frost-mind/agent',
  model: { primary: 'llama/qwen3.8-27b', fallbacks: [] },
  tools: { allow: ['sessions_spawn', 'existing'], deny: ['hearth_assist'] },
  subagents: { allowAgents: personas, requireAgentId: true, thinking: 'off' },
  memory: { search: { enabled: true } },
};
split.agents.entries['frost-voice'] = {
  workspace: '/private/workspaces/frost-voice',
  model: { primary: 'llama-voice/qwen3-4b-instruct-2507', fallbacks: [] },
  tools: { allow: [], deny: ['*'], codeMode: { enabled: false } },
  skills: [], memory: { search: { enabled: false } },
};
split.talk = { agentId: 'frost-voice', provider: 'existing' };
split.bindings = [{ agentId: 'frost-mind', match: { channel: 'signal' } },
  { agentId: 'frost-voice', match: { channel: 'whatsapp' } },
  { agentId: 'grid', match: { channel: 'other' } }];
split.plugins.entries['active-memory'] = { config: { agents: ['frost-mind'], mode: 'existing' } };
split.plugins.entries['voice-call'] = { enabled: true, config: {
  agentId: 'frost-mind', inboundPolicy: 'allowlist', allowFrom: ['+15550000001'],
  numbers: { '+15550000002': { inboundGreeting: 'fixture', agentId: 'frost-mind' } },
} };
const splitBefore = structuredClone(split);
const migrated = buildNativeCandidate(split);
assert.deepEqual(split, splitBefore, 'split source is not mutated');
assert.deepEqual(Object.keys(migrated.agents.entries).sort(), ['frost', ...personas].sort());
assert.deepEqual(migrated.agents.entries.frost, {
  ...split.agents.entries['frost-mind'],
  model: { primary: 'llama/frost-live', fallbacks: [] },
  utilityModel: { primary: 'llama/frost-live', fallbacks: [] },
  subagents: { ...split.agents.entries['frost-mind'].subagents, requireAgentId: true },
});
assert.deepEqual(migrated.agents.defaults.subagents, {
  ...split.agents.defaults.subagents, maxConcurrent: 1, maxSpawnDepth: 1, requireAgentId: true,
  model: { primary: 'llama/frost-bg', fallbacks: [] },
});
assert.deepEqual(migrated.agents.defaults.model, { primary: 'llama/frost-live', fallbacks: [] });
assert.deepEqual(migrated.agents.defaults.utilityModel, { primary: 'llama/frost-live', fallbacks: [] });
assert.deepEqual(migrated.agents.defaults.models['llama/frost-live'].params.extraBody, { id_slot: 0 });
assert.deepEqual(migrated.agents.defaults.models['llama/frost-bg'].params.extraBody, { id_slot: 1 });
for (const id of personas.filter(id => id !== 'forge')) {
  assert.deepEqual(migrated.agents.entries[id].model, { primary: 'llama/frost-bg', fallbacks: [] }, id);
  assert.deepEqual(migrated.agents.entries[id].utilityModel, { primary: 'llama/frost-bg', fallbacks: [] }, id);
}
assert.deepEqual(migrated.agents.defaults.systemAgent, { agentId: 'frost', fixture: true });
assert.deepEqual(migrated.talk, { agentId: 'frost', provider: 'existing' });
assert.deepEqual(migrated.bindings.map(binding => binding.agentId), ['frost', 'frost', 'grid']);
assert.deepEqual(migrated.bindings.map(binding => binding.match), split.bindings.map(binding => binding.match));
assert.deepEqual(migrated.plugins.entries['active-memory'].config, { agents: ['frost'], mode: 'existing' });
assert.deepEqual(migrated.plugins.entries['voice-call'], {
  ...split.plugins.entries['voice-call'],
  config: { ...split.plugins.entries['voice-call'].config, agentId: 'frost',
    numbers: { '+15550000002': { inboundGreeting: 'fixture', agentId: 'frost' } } },
}, 'Only documented call owners change; inbound restrictions and other per-number settings remain untouched');
for (const key of ['auth', 'channels', 'mcp']) assert.deepEqual(migrated[key], split[key]);
assert.deepEqual(migrated.models.providers.llama.models, [
  ...split.models.providers.llama.models,
  { ...split.models.providers.llama.models[0], id: 'frost-live' },
  { ...split.models.providers.llama.models[0], id: 'frost-bg' },
]);
assert.deepEqual(migrated.agents.entries.frost.tools, split.agents.entries['frost-mind'].tools,
  'migration never broadens the existing tool grant');
assert.deepEqual(buildNativeCandidate(migrated), migrated, 'split candidate is idempotent');
const nexusSelected = structuredClone(migrated);
nexusSelected.tools = { profile: 'full' };
nexusSelected.plugins.allow.push('voice-call', 'snfx-calls', 'snfx-communications');
nexusSelected.plugins.entries['snfx-calls'] = { enabled: true };
nexusSelected.plugins.entries['snfx-communications'] = { enabled: true };
nexusSelected.agents.entries.nexus.tools = { allow: ['existing'] };
const nexusBefore = structuredClone(nexusSelected);
const nexusCandidate = buildNativeCandidate(nexusSelected);
assert.deepEqual(nexusSelected, nexusBefore, 'candidate does not modify its source');
assert.deepEqual(nexusCandidate.agents.entries.nexus.tools.allow,
  ['existing', 'nexus_call', 'nexus_messaging_send']);
assert(nexusCandidate.agents.entries.frost.subagents.allowAgents.includes('nexus'));
assert(nexusCandidate.agents.entries.frost.tools.allow.includes('sessions_spawn'));
assert.equal(nexusCandidate.plugins.entries['voice-call'].config.agentId, 'nexus');
assert.equal(nexusCandidate.plugins.entries['voice-call'].config.numbers['+15550000002'].agentId, 'nexus');
assert.deepEqual(nexusCandidate.plugins.entries['voice-call'].config.allowFrom,
  nexusSelected.plugins.entries['voice-call'].config.allowFrom);
assert.deepEqual(buildNativeCandidate(nexusCandidate), nexusCandidate, 'NEXUS candidate is idempotent');
const noCalls = structuredClone(nexusSelected);
noCalls.plugins.entries['snfx-calls'].enabled = false;
const messagingOnly = buildNativeCandidate(noCalls);
assert.equal(messagingOnly.plugins.entries['voice-call'].config.agentId, 'frost');
assert.deepEqual(messagingOnly.agents.entries.nexus.tools.allow, ['existing', 'nexus_messaging_send']);
for (const mutate of [
  x => { x.tools.deny = ['nexus_call']; },
  x => { x.tools.allow = ['sessions_spawn']; },
  x => { x.tools.byProvider = { llama: { deny: ['nexus_messaging_send'] } }; },
  x => { x.agents.entries.nexus.tools.deny = ['nexus_call']; },
  x => { x.agents.entries.nexus.tools.allow = []; },
  x => { x.agents.entries.nexus.tools.byProvider = { llama: { deny: ['nexus_call'] } }; },
  x => { x.agents.entries.frost.tools.deny.push('sessions_spawn'); },
  x => { x.plugins.deny = ['snfx-communications']; },
  x => { x.plugins.allow = x.plugins.allow.filter(id => id !== 'snfx-calls'); },
  x => { x.plugins.entries['voice-call'].enabled = false; },
  x => { x.plugins.entries['voice-call'].config.agentId = 'grid'; },
  x => { x.plugins.entries['voice-call'].config.numbers['+15550000002'].agentId = 'grid'; },
  x => { delete x.agents.entries.frost.subagents.allowAgents; },
]) {
  const blocked = structuredClone(nexusSelected);
  mutate(blocked);
  const snapshot = structuredClone(blocked);
  assert.throws(() => buildNativeCandidate(blocked), 'restricted NEXUS candidate fails closed');
  assert.deepEqual(blocked, snapshot, 'rejection preserves the source configuration');
}
const splitGraph = structuredClone(split);
splitGraph.agents.entries['frost-mind'].tools.allow.push('ask_user');
splitGraph.plugins.allow.push('microsoft-graph', 'snfx-board-publisher');
splitGraph.plugins.entries['snfx-board-publisher'] = { enabled: true };
splitGraph.plugins.entries['microsoft-graph'] = { enabled: true, config: {
  enabled: true, warningApprovalsRequired: true, policy: { services: {
  mail: { agents: { 'frost-mind': { resources: ['me'], operations: ['read', 'draft', 'update', 'send'] },
    nexus: { resources: ['other'], operations: ['read'] } } },
  calendar: { agents: { 'frost-mind': { resources: ['calendar'], operations: ['read', 'create', 'update', 'respond'] },
    hearth: { resources: ['me'], operations: ['read'] } } },
  todo: { agents: { 'frost-mind': { resources: ['tasks'], operations: ['read', 'create', 'update'] } } },
  onedrive: { allowed_roots: [{ label: 'fixture', permissions: { read: true, write: true, delete: false }, agents: {
    'frost-mind': { permissions: { read: true, write: true, delete: false } },
    hearth: { permissions: { read: true, write: false } },
  } }] },
} } } };
const splitGraphBefore = structuredClone(splitGraph);
const expectedGraph = structuredClone(splitGraph.plugins.entries['microsoft-graph']);
const services = expectedGraph.config.policy.services;
for (const agents of [services.mail.agents, services.calendar.agents, services.todo.agents,
  services.onedrive.allowed_roots[0].agents]) {
  agents.frost = agents['frost-mind'];
  delete agents['frost-mind'];
}
const graphMigration = buildNativeCandidate(splitGraph);
assert.deepEqual(graphMigration.plugins.entries['microsoft-graph'], expectedGraph,
  'only the four mind keys move, retaining all grant data and other agents exactly');
assert.deepEqual(splitGraph, splitGraphBefore, 'Graph migration leaves the source untouched');
assert.deepEqual(buildNativeCandidate(graphMigration), graphMigration, 'Graph migration is idempotent');
const graphTools = [
  'outlook_mail_read', 'outlook_mail_write', 'outlook_calendar_read', 'outlook_calendar_write',
  'microsoft_todo_read', 'microsoft_todo_write', 'onedrive_search', 'onedrive_list',
  'onedrive_read', 'onedrive_download', 'onedrive_agents_instructions', 'onedrive_upload',
  'onedrive_update', 'onedrive_metadata_update', 'onedrive_create_folder',
];
assert.deepEqual(graphMigration.agents.entries.frost.tools, {
  ...splitGraph.agents.entries['frost-mind'].tools,
  allow: [...splitGraph.agents.entries['frost-mind'].tools.allow, ...graphTools],
}, 'Frost receives only the registered tools justified by its own Graph grants');
assert.equal(graphMigration.agents.entries.frost.tools.allow.includes('onedrive_delete'), false);
for (const id of personas) {
  assert.deepEqual(graphMigration.agents.entries[id], migrated.agents.entries[id],
    'Graph grants do not change other personas beyond the existing slot migration');
}
const readOnlyGraph = structuredClone(splitGraph);
const readServices = readOnlyGraph.plugins.entries['microsoft-graph'].config.policy.services;
readServices.mail.agents['frost-mind'].operations = ['read'];
readServices.calendar.agents['frost-mind'].operations = ['read'];
readServices.todo.agents['frost-mind'].operations = [];
readServices.onedrive.allowed_roots[0].permissions.write = false;
delete readOnlyGraph.plugins.entries['snfx-board-publisher'];
const readTools = buildNativeCandidate(readOnlyGraph).agents.entries.frost.tools.allow;
assert(readTools.includes('outlook_calendar_read'), 'calendar read is effective in Frost native allowlist');
assert(!readTools.includes('outlook_calendar_write') && !readTools.includes('outlook_mail_write'));
assert(!readTools.includes('microsoft_todo_read') && !readTools.includes('onedrive_upload'));
const additiveGraph = structuredClone(readOnlyGraph);
delete additiveGraph.agents.entries['frost-mind'].tools.allow;
const additivePolicy = buildNativeCandidate(additiveGraph).agents.entries.frost.tools;
assert.equal(additivePolicy.allow, undefined, 'an unrestricted policy is not narrowed');
assert(additivePolicy.alsoAllow.includes('outlook_calendar_read'));
for (const mutate of [
  x => { x.plugins.entries['snfx-board-publisher'].enabled = false; },
  x => { x.plugins.allow = x.plugins.allow.filter(id => id !== 'snfx-board-publisher'); },
  x => { x.plugins.entries['microsoft-graph'].config.warningApprovalsRequired = false; },
  x => { x.agents.entries['frost-mind'].tools.allow = ['sessions_spawn']; },
  x => { x.agents.entries['frost-mind'].tools.deny.push('ask_user'); },
]) {
  const withoutApproval = structuredClone(splitGraph);
  mutate(withoutApproval);
  assert.throws(() => buildNativeCandidate(withoutApproval), /approval|ask_user/i);
}
const blockedGraphPlugin = structuredClone(readOnlyGraph);
blockedGraphPlugin.plugins.allow = blockedGraphPlugin.plugins.allow.filter(id => id !== 'microsoft-graph');
assert.throws(() => buildNativeCandidate(blockedGraphPlugin), /microsoft-graph in the plugin allowlist/);
for (const locate of [
  x => x.mail.agents,
  x => x.calendar.agents,
  x => x.todo.agents,
  x => x.onedrive.allowed_roots[0].agents,
]) {
  const collision = structuredClone(splitGraph);
  locate(collision.plugins.entries['microsoft-graph'].config.policy.services).frost = {};
  const snapshot = structuredClone(collision);
  assert.throws(() => buildNativeCandidate(collision), /Graph service agent policy has both frost-mind and frost/);
  assert.deepEqual(collision, snapshot, 'a Graph collision leaves the source untouched');
}
const unknownGraphReference = structuredClone(splitGraph);
unknownGraphReference.plugins.entries['microsoft-graph'].config.policy.other = { agents: { 'frost-mind': {} } };
assert.throws(() => buildNativeCandidate(unknownGraphReference), /Unresolved retired agent policy/);
const v4Source = structuredClone(source);
v4Source.agents.entries = { main: { workspace: '/private/workspace', tools: { deny: ['existing'] } } };
for (const id of personas) v4Source.agents.entries[id] = {};
const { configureV4 } = require('../integrations/openclaw/frost-core/v4.cjs');
const v4 = configureV4(v4Source, {
  mode: 'local', frontierModel: 'github-copilot/gpt-6.2-sol',
  modelCatalogs: { forge: { models: [{ key: 'github-copilot/gpt-6.2-sol', available: true }] } },
  mindUrl: 'http://mind.example.test/v1', voiceUrl: 'http://voice.example.test/v1',
  embeddingUrl: 'http://embedding.example.test/v1',
});
const v4Migrated = buildNativeCandidate(v4);
assert.deepEqual(Object.keys(v4Migrated.agents.entries).sort(), ['frost', ...personas].sort(),
  'configuration produced by the retired v4 generator migrates offline');
assert.deepEqual(v4Migrated.agents.entries.frost.tools, v4.agents.entries['frost-mind'].tools);
assert.deepEqual(v4Migrated.channels, v4.channels);
assert.deepEqual(v4Migrated.auth, v4.auth);
assert.deepEqual(v4Migrated.mcp, v4.mcp);
assert.deepEqual(v4Migrated.models.providers.llama.models, [
  ...v4.models.providers.llama.models,
  { ...v4.models.providers.llama.models[0], id: 'frost-live' },
  { ...v4.models.providers.llama.models[0], id: 'frost-bg' },
]);
for (const mutate of [
  x => { delete x.agents.entries['frost-voice']; },
  x => { x.agents.entries.frost = {}; },
  x => { x.agents.entries.main = {}; },
  x => { x.agents.entries.unclassified = {}; },
  x => { delete x.agents.entries.nexus; },
  x => { x.agents.entries['frost-mind'].subagents.allowAgents = ['grid']; },
  x => { x.agents.entries['frost-mind'].subagents.maxConcurrent = 3; },
  x => { x.agents.entries['frost-mind'].subagents.maxSpawnDepth = 3; },
  x => { x.agents.entries['frost-mind'].model.fallbacks = ['github-copilot/auto']; },
  x => { x.agents.entries['frost-mind'].model.primary = 'github-copilot/qwen3.8-27b'; },
  x => { x.agents.entries['frost-voice'].tools.alsoAllow = ['exec']; },
  x => { x.agents.entries['frost-voice'].memory.search.enabled = true; },
  x => { delete x.agents.entries['frost-voice'].memory; },
  x => { x.agents.entries['frost-voice'].subagents = { allowAgents: ['nexus'] }; },
  x => { x.agents.entries.forge.model.primary = 'llama/qwen3.8-27b'; },
  x => { x.agents.entries.nexus.model = 'llama-voice/qwen3-4b-instruct-2507'; },
  x => { x.talk.agentId = 'grid'; },
  x => { x.bindings.push({ agentId: 'main', match: { channel: 'fixture' } }); },
  x => { x.plugins.entries['active-memory'].config.agents.push('frost-voice'); },
  x => { x.plugins.entries.other = { config: { agents: { 'frost-mind': { allow: ['write'] } } } }; },
  x => { x.plugins.entries.other = { config: { sessionKey: 'agent:frost-mind:fixture' } }; },
  x => { x.plugins.entries['voice-call'].config.agentId = 'grid'; },
  x => { delete x.plugins.entries['voice-call'].config.agentId; },
  x => { x.plugins.entries['voice-call'].config.numbers['+15550000002'].agentId = 'grid'; },
]) {
  const ambiguous = structuredClone(split);
  mutate(ambiguous);
  const snapshot = structuredClone(ambiguous);
  assert.throws(() => buildNativeCandidate(ambiguous), 'ambiguous split configuration must fail closed');
  assert.deepEqual(ambiguous, snapshot, 'rejected input is not modified');
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-native-candidate-'));
const input = path.join(dir, 'source.json');
const output = path.join(dir, 'candidate.json');
const cli = path.join(__dirname, '..', 'integrations', 'openclaw', 'build-native-candidate.cjs');
const run = (out = output) => spawnSync(process.execPath, [cli, '--source', input, '--output', out], { encoding: 'utf8' });
try {
  fs.writeFileSync(input, JSON.stringify(source));
  const created = run();
  assert.equal(created.status, 0, created.stderr);
  assert.match(created.stderr, /agents\.entries\.frost\.tools\.deny/);
  assert.doesNotMatch(created.stderr, /private-fixture|credentialFiles|network\.json/);
  assert.deepEqual(JSON.parse(fs.readFileSync(output)), candidate);
  fs.writeFileSync(input, JSON.stringify(split));
  const splitOutput = path.join(dir, 'split-candidate.json');
  const splitCreated = run(splitOutput);
  assert.equal(splitCreated.status, 0, splitCreated.stderr);
  assert.match(splitCreated.stderr, /qualify persona grants, guidance, credentials and native references/);
  assert.deepEqual(JSON.parse(fs.readFileSync(splitOutput)), migrated);
  fs.unlinkSync(splitOutput);
  fs.writeFileSync(input, JSON.stringify(source));
  assert.notEqual(run().status, 0, 'existing output cannot be replaced');
  assert.notEqual(run(input).status, 0, 'source cannot be replaced');
  assert.deepEqual(JSON.parse(fs.readFileSync(input)), source);
  fs.writeFileSync(input, '{"password":"private-fixture", broken');
  const failure = run(path.join(dir, 'invalid.json'));
  assert.notEqual(failure.status, 0);
  assert.doesNotMatch(failure.stderr, /private-fixture/);
} finally {
  for (const file of [input, output]) fs.unlinkSync(file);
  fs.rmdirSync(dir);
}
console.log('Native integration candidate: native-policy preservation, discovery defaults, rejection, CLI non-overwrite and redaction controls passed');

const {
  configureHomeAssistantMcp, nativeHomeAssistantSetupArgs, applyNativeHomeAssistantSetup,
} = require('../integrations/openclaw/configure-homeassistant-mcp.cjs');
const haOptions = {
  serverName: 'home-assistant', url: 'https://ha.example.invalid/api/mcp/assist',
  clientMetadataUrl: 'https://client.example.invalid/ha.json',
  redirectUrl: 'http://127.0.0.1:8989/oauth/callback',
};
const ha = configureHomeAssistantMcp(source, haOptions);
assert.deepEqual(source, before);
assert.deepEqual(ha.config.channels, source.channels, 'native WhatsApp continuity is preserved');
assert.deepEqual(ha.config.auth, source.auth, 'account credentials are not rewritten');
assert.deepEqual(ha.config.mcp.servers.m365, source.mcp.servers.m365);
assert.equal(ha.config.mcp.servers['home-assistant'].transport, 'streamable-http');
assert.equal(ha.config.mcp.servers['home-assistant'].toolFilter, undefined, 'no artificial read-only tool selection');
assert.equal(ha.clientMetadata.client_id, haOptions.clientMetadataUrl);
assert.deepEqual(ha.clientMetadata.redirect_uris, [haOptions.redirectUrl]);
assert.deepEqual(configureHomeAssistantMcp(ha.config, haOptions), ha, 'candidate setup is idempotent');
const disabledHa = structuredClone(ha.config);
disabledHa.mcp.servers['home-assistant'].enabled = false;
assert.equal(configureHomeAssistantMcp(disabledHa, haOptions).config.mcp.servers['home-assistant'].enabled,
  false, 'existing disabled connection is not activated by the pure candidate API');
const nativeArgs = nativeHomeAssistantSetupArgs(haOptions);
assert.deepEqual(nativeArgs.slice(0, 3), ['mcp', 'add', 'home-assistant']);
assert.ok(nativeArgs.includes('--no-probe'), 'setup does not connect to HA');
assert.ok(!nativeArgs.includes('--header') && !nativeArgs.includes('--env'), 'no exported credentials');
let nativeCalls = 0;
assert.equal(applyNativeHomeAssistantSetup(haOptions, (command, args) => {
  nativeCalls++;
  assert.equal(command, 'openclaw');
  assert.deepEqual(args, nativeArgs);
  return { status: 0 };
}).authenticated, false, 'saving settings is not successful login');
assert.equal(nativeCalls, 1);
assert.throws(() => applyNativeHomeAssistantSetup(haOptions, () => ({ status: 1 })), /setup failed/);
assert.throws(() => applyNativeHomeAssistantSetup(haOptions, () => ({})), /setup failed/);
for (const change of [
  { url: 'http://ha.example.invalid/api/mcp/assist' },
  { url: 'https://user:secret@ha.example.invalid/api/mcp/assist' },
  { url: 'https://ha.example.invalid/api/mcp/assist?token=private' },
  { url: 'https://ha.example.invalid/api/mcp/custom-admin-api' },
  { clientMetadataUrl: 'https://client.example.invalid/' },
  { clientMetadataUrl: 'https://client.example.invalid/ha.json#' },
  { redirectUrl: 'http://external.example.invalid/callback' },
  { serverName: '--unsafe' },
]) assert.throws(() => nativeHomeAssistantSetupArgs({ ...haOptions, ...change }));
for (const existing of [
  { url: 'https://different.example.invalid/api/mcp/assist' },
  { command: 'existing-connector' },
  { headers: { Authorization: 'synthetic-account' } },
  { oauth: { authProfileId: 'existing-profile' } },
  { oauth: { identity: 'per-requester' } },
  { oauth: { redirectUrl: 'http://localhost:7777/old' } },
  { sslVerify: false },
]) {
  assert.throws(() => configureHomeAssistantMcp({ mcp: { servers: {
    'home-assistant': existing,
  } } }, haOptions), /Existing/);
}
const {
  remediateWhatsAppCandidate, REVISION,
} = require('../integrations/openclaw/remediate-whatsapp-candidate.cjs');
assert.match(REVISION, /^[a-f0-9]{40}$/);
for (const inputValue of [undefined, {}, { mcp: Buffer.from('unreviewed') }]) {
  assert.throws(() => remediateWhatsAppCandidate(inputValue), /does not match reviewed/);
}
const {
  remediateNativeWhatsApp, REVISION: nativeWhatsAppRevision, PIN: nativeQuotePin,
} = require('../integrations/openclaw/remediate-native-whatsapp.cjs');
const { verifySources, PINS: nativeWhatsAppPins } = require('../scripts/qualify-native-whatsapp.cjs');
assert.match(nativeWhatsAppRevision, /^[a-f0-9]{40}$/);
assert.match(nativeQuotePin, /^[a-f0-9]{64}$/);
assert.equal(nativeWhatsAppPins['quoted-message.ts'], nativeQuotePin);
for (const value of [undefined, '', Buffer.from('unreviewed')]) {
  assert.throws(() => remediateNativeWhatsApp(value), /does not match reviewed/);
}
for (const value of [undefined, {}, { 'quoted-message.ts': Buffer.from('unreviewed') }]) {
  assert.throws(() => verifySources(value), /source pin invalid/);
}
console.log('Native HA setup: exact native create-only command, preserved auth/channels, no probe, URL/credential/overwrite denial controls passed');
const { verifySources: verifyCapabilitySources, PINS: capabilityPins, REVISION: capabilityRevision } =
  require('../scripts/qualify-skill-capability-runtime.cjs');
assert.equal(capabilityRevision, 'fe06181dc5ecc01cf8904abbfc26925925efefbc');
assert.equal(Object.keys(capabilityPins).length, 13);
for (const pin of Object.values(capabilityPins)) assert.match(pin, /^[a-f0-9]{64}$/);
for (const name of Object.keys(capabilityPins)) {
  assert.throws(() => verifyCapabilitySources({ [name]: Buffer.from('unreviewed') }), /source pin invalid/);
}
assert.throws(() => verifyCapabilitySources(), /source pin invalid/);
const { ARTIFACT, LICENSE_PIN, RUNTIME_LOCK_PIN, buildNativeWhatsAppPackage } =
  require('../integrations/openclaw/package-native-whatsapp.cjs');
assert.equal(ARTIFACT.version, '2026.10.6');
assert.equal(ARTIFACT.files, 1680);
for (const pin of [ARTIFACT.sha256, LICENSE_PIN, RUNTIME_LOCK_PIN]) assert.match(pin, /^[a-f0-9]{64}$/);
for (const input of [undefined, Buffer.alloc(0), Buffer.from('unreviewed distribution')]) {
  assert.throws(() => buildNativeWhatsAppPackage(input, Buffer.from('unreviewed license')), /reviewed official ClawHub artifact/);
}
const lockBytes = fs.readFileSync(path.join(__dirname, '..', 'integrations', 'openclaw', 'whatsapp-runtime-lock.json'));
assert.equal(require('node:crypto').createHash('sha256').update(lockBytes).digest('hex'), RUNTIME_LOCK_PIN);
const runtimeLock = JSON.parse(lockBytes);
assert.equal(runtimeLock.lockfileVersion, 3);
assert.equal(runtimeLock.packages[''].name, '@openclaw/whatsapp');
assert.equal(runtimeLock.packages[''].version, ARTIFACT.version);
assert.equal(runtimeLock.packages['node_modules/baileys'].version, '7.0.0-rc14');
assert.equal(runtimeLock.packages['node_modules/audio-decode'].version, '3.12.0');
assert.equal(runtimeLock.packages['node_modules/typebox'].version, '1.3.34');
assert.equal(runtimeLock.packages['node_modules/openclaw'], undefined, 'SDK stays owned by the actual native host');
assert(Object.values(runtimeLock.packages).every(entry => !entry.resolved?.startsWith('git')),
  'Native package preparation must not weaken npm Git-source admission');
