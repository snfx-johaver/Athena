'use strict';

const assert = require('assert');
const {
  createRuntimeRegistry,
  executionVisibility,
  publicRegistry,
} = require('../lib/runtimeRegistry');
const {
  DIRECT_TOOL_DEFAULTS,
  filterMcpCatalogue,
} = require('../lib/capabilityProfiles');
const {
  applyCopilotSettings,
  maskCopilotSecrets,
  resolveCopilotConfig,
} = require('../lib/copilotIntegrationSettings');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error.message}`);
  }
}

console.log('Runtime registry and capability policy\n');

check('public registry separates direct, agent, work, voice, STT, TTS and tools', () => {
  const registry = publicRegistry(createRuntimeRegistry({
    openclawEnabled: true,
    openclawUrl: 'ws://gateway.invalid',
    copilotEnabled: true,
    copilotUrl: 'https://copilot.invalid',
    copilotToken: 'secret-token',
    mcpServers: [{ name: 'hub', url: 'https://mcp.invalid', enabled: true }],
  }, {}));
  assert.strictEqual(registry.find((r) => r.id === 'local').runtimeType, 'direct-provider');
  assert.strictEqual(registry.find((r) => r.id === 'openclaw').runtimeType, 'agent-runtime');
  assert.strictEqual(registry.find((r) => r.id === 'openclaw-talk').runtimeType, 'voice-runtime');
  assert.strictEqual(registry.find((r) => r.id === 'copilot').runtimeType, 'work-agent-runtime');
  assert.strictEqual(registry.find((r) => r.id === 'mcp-hub').runtimeType, 'tool-fabric');
  assert.strictEqual(registry.find((r) => r.id === 'whisper').runtimeType, 'speech-to-text');
  assert.strictEqual(registry.find((r) => r.id === 'xttsv2').runtimeType, 'text-to-speech');
  assert.ok(!JSON.stringify(registry).includes('secret-token'));
  assert.ok(!JSON.stringify(registry).includes('gateway.invalid'));
  const openclaw = registry.find((r) => r.id === 'openclaw');
  assert.strictEqual(openclaw.canStartTasks, true);
  assert.strictEqual(openclaw.supportsArtifacts, true);
  assert.strictEqual(openclaw.supportsApprovals, false);
  assert.strictEqual(openclaw.supportsDelegation, false);
  assert.strictEqual(openclaw.supportsToolEvents, false);
  assert.strictEqual(registry.find((r) => r.id === 'copilot').canStartTasks, false);
  assert.strictEqual(registry.find((r) => r.id === 'openclaw-talk').canStartTasks, false);
  assert.strictEqual(registry.find((r) => r.id === 'openclaw-talk').supportsStreaming, false);
  assert.strictEqual(registry.find((r) => r.id === 'local').dataBoundary, 'local');
  assert.strictEqual(registry.find((r) => r.id === 'openai').dataBoundary, 'cloud');
  assert.strictEqual(registry.find((r) => r.id === 'anthropic').privacyLabel, 'Cloud');
  assert.strictEqual(registry.find((r) => r.id === 'hermes').dataBoundary, 'configured');
  assert.strictEqual(openclaw.dataBoundary, 'runtime');
  assert.strictEqual(registry.find((r) => r.id === 'copilot').privacyLabel, 'Cloud work agent');
});

check('execution visibility preserves the actual route without guessing deployment topology', () => {
  assert.deepStrictEqual(executionVisibility('local', 'explicit-provider'), {
    runtimeId: 'local',
    executionClass: 'direct-provider',
    dataBoundary: 'local',
    privacyLabel: 'Local',
    routingReason: 'explicit-provider',
  });
  assert.strictEqual(executionVisibility('hermes', 'admin-default').dataBoundary, 'configured');
  assert.strictEqual(executionVisibility('unknown-runtime').dataBoundary, 'unknown');
  assert.strictEqual(executionVisibility('github-copilot').dataBoundary, 'cloud');
  assert.strictEqual(executionVisibility('github-copilot').executionClass, 'direct-provider');
  const copilotChat = publicRegistry(createRuntimeRegistry({}, {
    COPILOT_CHAT_URL: 'http://private-copilot.invalid',
    COPILOT_CHAT_API_TOKEN: 'private-sidecar-token',
  })).find(runtime => runtime.id === 'github-copilot');
  assert.strictEqual(copilotChat.configured, true);
  assert.strictEqual(copilotChat.supportsConversation, true);
  assert.strictEqual(copilotChat.canStartTasks, false);
  assert.strictEqual(copilotChat.toolOwnership, 'none');
  assert.ok(!JSON.stringify(copilotChat).includes('private-sidecar-token'));
});

check('OpenClaw approvals are advertised only when gateway approval events are enabled', () => {
  const registry = publicRegistry(createRuntimeRegistry({
    openclawEnabled: true,
    openclawUrl: 'ws://gateway.invalid',
  }, {
    OPENCLAW_AGENT_APPROVAL_EVENTS: 'true',
  }));
  const openclaw = registry.find((r) => r.id === 'openclaw');
  assert.strictEqual(openclaw.approvals, true);
  assert.strictEqual(openclaw.supportsApprovals, true);
});

check('OpenClaw browser Talk is advertised only when its relay is enabled', () => {
  const registry = publicRegistry(createRuntimeRegistry({
    openclawEnabled: true,
    openclawUrl: 'ws://gateway.invalid',
  }, {
    OPENCLAW_BROWSER_TALK_ENABLED: 'true',
  }));
  const talk = registry.find((runtime) => runtime.id === 'openclaw-talk');
  assert.strictEqual(talk.availability, 'unknown');
  assert.strictEqual(talk.streaming, true);
  assert.strictEqual(talk.supportsStreaming, true);
  assert.strictEqual(talk.supportsConversation, true);
});

check('disabled OpenClaw is never advertised as startable', () => {
  const registry = publicRegistry(createRuntimeRegistry({
    openclawEnabled: false,
    openclawUrl: 'ws://gateway.invalid',
  }, {}));
  const openclaw = registry.find((r) => r.id === 'openclaw');
  assert.strictEqual(openclaw.configured, true);
  assert.strictEqual(openclaw.enabled, false);
  assert.strictEqual(openclaw.availability, 'disabled');
  assert.strictEqual(openclaw.canStartTasks, false);
});

check('legacy Scout settings resolve as Copilot without rewriting the source object', () => {
  const source = { scoutEnabled: true, scoutUrl: 'https://legacy.invalid', scoutToken: 'legacy' };
  assert.deepStrictEqual(resolveCopilotConfig(source, {}), {
    enabled: true,
    url: 'https://legacy.invalid',
    token: 'legacy',
    configured: true,
  });
  assert.deepStrictEqual(source, {
    scoutEnabled: true,
    scoutUrl: 'https://legacy.invalid',
    scoutToken: 'legacy',
  });
});

check('masked Copilot secrets never expose the complete token', () => {
  const masked = maskCopilotSecrets({ copilotToken: 'very-secret-token' });
  assert.strictEqual(masked.copilotToken, '••••••••oken');
  assert.ok(!masked.copilotToken.includes('very-secret'));
});

check('masked placeholder never overwrites a stored Copilot token', () => {
  const current = { copilotToken: 'keep-me' };
  assert.strictEqual(applyCopilotSettings(current, {
    copilotToken: '••••••••p-me',
  }).copilotToken, 'keep-me');
});

check('direct capability profiles cannot expose a second Home Assistant path', () => {
  const server = { name: 'hub', url: 'https://mcp.invalid', enabled: true };
  const catalogue = {
    ok: true,
    tools: [
      { name: 'searxng__search' },
      { name: 'homeassistant__get_state' },
      { name: 'homeassistant__entity_action', inputSchema: { type: 'object', properties: {} } },
      { name: 'homeassistant__call_service_tool', inputSchema: { type: 'object', properties: {} } },
      { name: 'signal__send_message' },
    ],
    routes: {
      searxng__search: server,
      homeassistant__get_state: server,
      homeassistant__entity_action: server,
      homeassistant__call_service_tool: server,
      signal__send_message: server,
    },
  };
  const filtered = filterMcpCatalogue(catalogue, DIRECT_TOOL_DEFAULTS);
  assert.deepStrictEqual(filtered.tools.map((tool) => tool.name), [
    'searxng__search',
  ]);
  assert.deepStrictEqual(Object.keys(filtered.routes), [
    'searxng__search',
  ]);

  const controlled = filterMcpCatalogue(catalogue, ['home-read', 'home-control']);
  assert.deepStrictEqual(controlled.tools.map((tool) => tool.name), []);
  assert.deepStrictEqual(Object.keys(controlled.routes), []);
  assert.ok(controlled.grantedProfiles.includes('home-control'));
});

if (failed) {
  console.error(`\n${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
