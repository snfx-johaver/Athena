'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildNativeCandidate, alignGraphNativeAccess, preservedPolicyPaths } = require('../integrations/openclaw/build-native-candidate.cjs');

const source = {
  agents: { ownership: 'explicit', defaults: { models: { 'github-copilot/auto': { agentRuntime: { id: 'copilot' } } } },
    entries: {
      main: { identity: { name: 'Frost' }, tools: { profile: 'minimal', deny: ['snfx-unifi'] } },
      grid: { identity: { name: 'GRID' }, default: true, tools: { allow: ['unifi_network__read'] } },
    } },
  tools: { profile: 'messaging', allow: ['legacy'], byProvider: { old: { deny: ['*'] } },
    exec: { host: 'sandbox', ask: 'off', security: 'full' },
    github: { authProfile: 'existing' } },
  auth: { profiles: { copilot: { provider: 'github-copilot', mode: 'oauth' } } },
  models: { providers: { ollama: { baseUrl: 'http://local.invalid' }, vllm: { baseUrl: 'http://local.invalid/v1' } } },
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
const candidate = buildNativeCandidate(source);
assert.deepEqual(source, before, 'source must be untouched');
for (const key of ['auth', 'models', 'channels', 'mcp']) assert.deepEqual(candidate[key], source[key]);
assert.deepEqual(candidate.plugins.allow, source.plugins.allow);
assert.deepEqual(candidate.agents.defaults.models, source.agents.defaults.models);
assert.equal(Object.hasOwn(candidate.agents.entries.main, 'default'), false);
assert.equal(Object.hasOwn(candidate.agents.entries.grid, 'default'), false);
assert.deepEqual(candidate.agents.entries.grid.identity, source.agents.entries.grid.identity);
assert.deepEqual(candidate.agents.entries.main.tools, source.agents.entries.main.tools);
assert.deepEqual(candidate.agents.entries.grid.tools, source.agents.entries.grid.tools);
assert.deepEqual(candidate.tools.byProvider, source.tools.byProvider);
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
delete unrestricted.agents.entries.main.tools;
delete unrestricted.agents.entries.grid.tools;
const shared = buildNativeCandidate(unrestricted);
assert.deepEqual(shared.tools, { profile: 'full', toolSearch: { enabled: true, mode: 'tools' } });
assert.equal(shared.agents.entries.main.tools, undefined, 'No persona-specific route or allowlist is required');
assert.equal(shared.agents.entries.grid.tools, undefined);
const restrictive = structuredClone(source);
restrictive.tools.alsoAllow = ['existing'];
restrictive.tools.deny = ['exec', 'snfx-unifi'];
restrictive.tools.toolsBySender = { fixture: { allow: ['read'] } };
restrictive.agents.defaults.tools = { deny: ['write'] };
assert.deepEqual(buildNativeCandidate(restrictive).tools,
  { ...restrictive.tools, toolSearch: { enabled: true, mode: 'tools' } });
assert.deepEqual(buildNativeCandidate(restrictive).agents.defaults.tools, restrictive.agents.defaults.tools);
assert.deepEqual(preservedPolicyPaths(source), [
  'agents.entries.grid.tools.allow', 'agents.entries.main.tools.deny',
  'agents.entries.main.tools.profile', 'tools.allow', 'tools.byProvider', 'tools.profile',
]);
assert.equal(candidate.tools.elevated, undefined);
assert.equal(candidate.agents.defaults.elevatedDefault, undefined);
assert.equal(candidate.agents.defaults.subagents, undefined);
const delegation = structuredClone(source);
delegation.agents.defaults.subagents = { allowAgents: [], maxSpawnDepth: 2 };
delegation.agents.entries.main.subagents = { allowAgents: ['main'], thinking: 'off' };
const delegated = buildNativeCandidate(delegation);
assert.deepEqual(delegated.agents.defaults.subagents, delegation.agents.defaults.subagents);
assert.deepEqual(delegated.agents.entries.main.subagents, delegation.agents.entries.main.subagents);
assert.deepEqual(candidate.tools.github, source.tools.github);
assert.deepEqual(candidate.plugins.entries['snfx-unifi'].config,
  { ...source.plugins.entries['snfx-unifi'].config, authorityMode: 'frost-primary' });
assert.deepEqual(buildNativeCandidate(candidate), candidate, 'candidate reset is idempotent');
const local = structuredClone(source);
local.models.providers.vllm.models = [{
  id: 'nemotron', reasoning: false, maxTokens: 1024, contextWindow: 32768,
  compat: { supportsStore: false },
}, { id: 'other-model', reasoning: false, maxTokens: 512 }];
local.agents.defaults.models['vllm/nemotron'] = { alias: 'nemotron', params: {
  temperature: 0.6, chat_template_kwargs: { enable_thinking: false, fixture: true },
} };
const thinking = buildNativeCandidate(local);
assert.deepEqual(thinking.models.providers.vllm.models[0], {
  id: 'nemotron', reasoning: true, maxTokens: 8192, contextWindow: 32768,
  compat: { supportsStore: false, thinkingFormat: 'qwen-chat-template' },
});
assert.deepEqual(thinking.agents.defaults.models['vllm/nemotron'], { alias: 'nemotron', params: {
  temperature: 0.6, thinking: 'low',
  chat_template_kwargs: { enable_thinking: true, fixture: true },
} });
assert.deepEqual(thinking.models.providers.vllm.models[1], local.models.providers.vllm.models[1]);
assert.equal(thinking.agents.defaults.thinkingDefault, undefined, 'Cloud defaults remain native');
assert.deepEqual(buildNativeCandidate(thinking), thinking);
assert.equal(local.models.providers.vllm.models[0].reasoning, false, 'source is untouched');
for (const maxTokens of [0, -1, 1.5, '8192', NaN, Infinity]) {
  const invalid = structuredClone(local);
  invalid.models.providers.vllm.models[0].maxTokens = maxTokens;
  assert.throws(() => buildNativeCandidate(invalid), /maxTokens must be a positive safe integer/);
}
for (const contextWindow of [0, 8192, undefined, '32768']) {
  const invalid = structuredClone(local);
  invalid.models.providers.vllm.models[0].contextWindow = contextWindow;
  assert.throws(() => buildNativeCandidate(invalid), /must leave room/);
}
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
alignGraphNativeAccess(graph);
const policy = graph.plugins.entries['microsoft-graph'].config.policy;
for (const id of ['main', 'grid']) {
  assert.deepEqual(policy.services.mail.agents[id], policy.services.mail.agents.nexus);
  assert.deepEqual(policy.services.contacts.agents[id],
    { resources: ['me'], operations: ['read', 'create', 'update', 'delete'] });
  assert.deepEqual(policy.services.todo.agents[id], { resources: ['me'], operations: ['read', 'create'] });
  assert.deepEqual(policy.services.onedrive.allowed_roots[0].agents[id].permissions,
    { read: true, write: true, delete: false });
}
assert.deepEqual(policy.services.calendar.agents, {}, 'Do not activate an ungranted service');
assert.deepEqual(policy.rules, { default: 'deny' });
assert.equal(graph.plugins.entries['microsoft-graph'].config.warningApprovalsRequired, true);
assert.equal(policy.services.onedrive.allowed_roots[0].item_id, 'fixture-item');
const readOnlyContacts = structuredClone(graph);
readOnlyContacts.plugins.entries['microsoft-graph'].config.policy.services.contacts.agents = {
  hearth: { resources: ['me'], operations: ['read'] },
};
alignGraphNativeAccess(readOnlyContacts);
assert.deepEqual(readOnlyContacts.plugins.entries['microsoft-graph'].config.policy.services.contacts.agents.main,
  { resources: ['me'], operations: ['read'] }, 'Existing read-only consent is not expanded to writes');
for (const contacts of [undefined, { agents: {} }]) {
  const ungranted = structuredClone(graph);
  const services = ungranted.plugins.entries['microsoft-graph'].config.policy.services;
  if (contacts === undefined) delete services.contacts;
  else services.contacts = contacts;
  alignGraphNativeAccess(ungranted);
  assert.deepEqual(services.contacts, contacts, 'Do not activate an absent or ungranted contacts service');
}
for (const flag of ['enabled', 'pluginEnabled']) {
  const disabled = structuredClone(graph);
  const plugin = disabled.plugins.entries['microsoft-graph'];
  plugin.config.policy.services.contacts.agents = { hearth: { resources: ['me'], operations: ['read'] } };
  if (flag === 'enabled') plugin.config.enabled = false;
  else plugin.enabled = false;
  const beforeDisabled = structuredClone(disabled);
  alignGraphNativeAccess(disabled);
  assert.deepEqual(disabled, beforeDisabled, 'Disabled Graph integrations are not activated or realigned');
}
const alignedGraph = structuredClone(graph);
alignGraphNativeAccess(graph);
assert.deepEqual(graph, alignedGraph);
for (const invalid of [
  null, {}, { agents: { list: [] } }, { agents: { entries: [] } },
  { agents: { entries: { grid: {} } } },
  { ...source, plugins: { entries: { test: { config: { $include: 'private.json' } } } } },
]) assert.throws(() => buildNativeCandidate(invalid));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-native-candidate-'));
const input = path.join(dir, 'source.json');
const output = path.join(dir, 'candidate.json');
const cli = path.join(__dirname, '..', 'integrations', 'openclaw', 'build-native-candidate.cjs');
const run = (out = output) => spawnSync(process.execPath, [cli, '--source', input, '--output', out], { encoding: 'utf8' });
try {
  fs.writeFileSync(input, JSON.stringify(source));
  const created = run();
  assert.equal(created.status, 0, created.stderr);
  assert.match(created.stderr, /agents\.entries\.main\.tools\.deny/);
  assert.doesNotMatch(created.stderr, /private-fixture|credentialFiles|network\.json/);
  assert.deepEqual(JSON.parse(fs.readFileSync(output)), candidate);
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
