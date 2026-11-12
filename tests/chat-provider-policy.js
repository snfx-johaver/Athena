'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const {
  isOpenclawExclusive,
  isChatProviderAllowed,
  resolveVoiceChatProvider,
} = require('../lib/chatProviderPolicy');

const ordinaryInstall = { cloudProvider: 'local' };
const openclawInstall = { cloudProvider: 'openclaw' };

assert.strictEqual(isOpenclawExclusive(openclawInstall), true);
assert.strictEqual(isOpenclawExclusive({ cloudProvider: ' OpenClaw ' }), true);
assert.strictEqual(isOpenclawExclusive(ordinaryInstall), false);
for (const provider of ['local', 'openai', 'anthropic', 'hermes', 'openclaw']) {
  assert.strictEqual(isChatProviderAllowed(provider, ordinaryInstall), true);
}
assert.strictEqual(isChatProviderAllowed('openclaw', openclawInstall), true);
for (const provider of ['local', 'openai', 'anthropic', 'hermes']) {
  assert.strictEqual(isChatProviderAllowed(provider, openclawInstall), false);
}

assert.strictEqual(resolveVoiceChatProvider('openclaw', openclawInstall), 'openclaw');
assert.strictEqual(resolveVoiceChatProvider('openclaw-talk', openclawInstall), 'openclaw-talk');
assert.strictEqual(resolveVoiceChatProvider('local', openclawInstall), 'openclaw');
assert.strictEqual(resolveVoiceChatProvider('hermes', openclawInstall), 'openclaw');
assert.strictEqual(resolveVoiceChatProvider('local', ordinaryInstall), 'local');

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const client = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
assert.match(server, /if \(!isChatProviderAllowed\(providerId, int\)\) return false;/);
assert.match(server, /openclawExclusive:\s*isOpenclawExclusive\(int\)/);
assert.match(client, /openclawExclusive = cfg && cfg\.openclawExclusive === true/);
assert.match(client, /window\.SNFXNativeAgentModeEnabled === true \|\| openclawExclusive/);
assert.match(client, /modeSelect\.hidden = nativeConversation \|\| openclawExclusive/);

const usableSource = server.match(/^function isChatProviderUsable\(providerId, int\) \{[\s\S]*?^}/m)?.[0];
assert.ok(usableSource, 'Extract actual provider admission function');
const voiceSource = server.match(/^function isVoiceChatProviderUsable\(providerId, int\) \{[\s\S]*?^}/m)?.[0];
assert.ok(voiceSource, 'Extract actual voice admission function');
const context = {
  isChatProviderAllowed, getOpenAIKey: () => 'fixture',
  getAnthropicKey: () => 'fixture', getHermesBase: () => 'http://fixture.invalid',
  getHermesKey: () => 'fixture', isOpenclawConfigured: () => true,
};
vm.runInNewContext(usableSource + '\n' + voiceSource, context);
const integrations = { ...openclawInstall, openclawEnabled: true, hermesEnabled: true };
for (const provider of ['local', 'openai', 'anthropic', 'hermes']) {
  assert.equal(context.isChatProviderUsable(provider, integrations), false);
}
const begin = server.indexOf('  let provider;\n  let routingReason;', server.indexOf("app.post('/api/ai/chat'"));
const end = server.indexOf('\n  const connectorRequirement', begin);
assert.ok(begin > 0 && end > begin, 'Extract actual chat request provider gate');
const route = new Function('req', 'res', 'readJSON', 'CHAT_PROVIDERS', 'VOICE_CHAT_PROVIDERS',
  'isChatProviderUsable', 'isVoiceChatProviderUsable', 'getVoiceChatRoute', 'getCloudProvider',
  server.slice(begin, end) + '\nreturn {provider,routingReason};');
for (const provider of ['local', 'openai', 'anthropic', 'hermes']) {
  const res = { status(code) { this.code = code; return this; }, json(body) { return { code: this.code, body }; } };
  const result = route({ body: { provider } }, res, () => ({ integrations }),
    ['local', 'openai', 'anthropic', 'hermes', 'openclaw'], ['openclaw', 'openclaw-talk'],
    context.isChatProviderUsable, context.isVoiceChatProviderUsable, () => 'openclaw', () => 'openclaw');
  assert.equal(result.code, 424, provider + ' rejected before inference');
}
const selectionBegin = client.indexOf('        interactionMode = window.SNFXNativeAgentModeEnabled === true || openclawExclusive');
const selectionEnd = client.indexOf('        renderInteractionMode();', selectionBegin);
assert.ok(selectionBegin > 0 && selectionEnd > selectionBegin);
for (const stored of ['local', 'hermes', 'copilot']) {
  const state = { window: { SNFXNativeAgentModeEnabled: false }, openclawExclusive: true,
    stored, storedMode: 'direct', adminDefault: 'openclaw', configuredDirectProviders: [] };
  vm.runInNewContext(client.slice(selectionBegin, selectionEnd), state);
  assert.equal(state.interactionMode, 'agent');
  assert.equal(state.currentProvider, 'openclaw');
}
const graphFixture = {
  nodes: [{ id: 'direct', layer: 'athena-backend' }, { id: 'local' }, { id: 'hermes-api' }],
  edges: [{ from: 'direct', to: 'local' }, { from: 'direct', to: 'hermes-api' }],
};
const configuration = { providers: { local: { configured: false }, hermes: { configured: false } } };
const { projectConfiguration } = require('../lib/architecture/system');
const graph = projectConfiguration(graphFixture, { ...configuration, openclawExclusive: true });
assert.deepStrictEqual(graph.nodes.map(node => node.id), ['direct']);
assert.equal(graph.nodes[0].routeState, 'implemented', 'Native conversation transport remains available');
assert.deepStrictEqual(graph.edges, [], 'Omitted compatibility providers leave no dangling routes');
const ordinaryGraph = projectConfiguration(graphFixture, { ...configuration, openclawExclusive: false });
assert.deepStrictEqual(ordinaryGraph.nodes.map(node => node.id), ['direct', 'local', 'hermes-api']);
assert.ok(ordinaryGraph.nodes.slice(1).every(node => node.routeState === 'disabled'));
console.log('OpenClaw-exclusive chat provider policy: ok');
