'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  patchConfig,
  validateAccount,
  validateEndpoint,
} = require('../integrations/openclaw/configure-signal-channel');

const ROOT = path.join(__dirname, '..');
const INSTALLER = fs.readFileSync(
  path.join(ROOT, 'integrations', 'openclaw', 'install-signal-channel.sh'),
  'utf8',
);
const CONTRACT = fs.readFileSync(
  path.join(ROOT, 'integrations', 'openclaw', 'contracts', 'FROST-SIGNAL.md'),
  'utf8',
);
const README = fs.readFileSync(
  path.join(ROOT, 'integrations', 'openclaw', 'README.md'),
  'utf8',
);

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

console.log('\nOpenClaw Signal channel integration\n');

check('validates only credential-free base URLs and E.164 accounts', () => {
  assert.strictEqual(validateEndpoint('http://signal-cli:8080/'), 'http://signal-cli:8080');
  assert.strictEqual(validateAccount('+31612345678'), '+31612345678');
  assert.throws(
    () => validateEndpoint(`http://${'user'}:${'password'}@signal-cli:8080`),
    /must not embed credentials/,
  );
  assert.throws(() => validateEndpoint('http://signal-cli:8080/v1/about'), /base URL/);
  assert.throws(() => validateAccount('0612345678'), /E\.164/);
});

check('reuses the container endpoint and binds Signal ingress to Frost', () => {
  const source = {
    agents: { entries: { main: {}, hearth: {}, sentinel: {} } },
    bindings: [{ agentId: 'main', match: { channel: 'web' } }],
    mcp: { servers: { signal: { url: 'http://mcp-signal:3000' } } },
  };
  const result = patchConfig(source, {
    account: '+31612345678',
    url: 'http://signal-cli:8080',
    frostAgent: 'main',
    hearthAgent: 'hearth',
  });
  assert.deepStrictEqual(result.channels.signal.transport, {
    kind: 'container',
    url: 'http://signal-cli:8080',
  });
  assert.strictEqual(result.channels.signal.configWrites, false);
  assert.strictEqual(result.channels.signal.dmPolicy, 'pairing');
  assert.strictEqual(result.channels.signal.groupPolicy, 'disabled');
  assert.ok(result.bindings.some((binding) =>
    binding.agentId === 'main' && binding.match.channel === 'signal'));
  assert.strictEqual(result.mcp.servers.signal.url, 'http://mcp-signal:3000');
});

check('refuses account, transport, binding, or agent takeover', () => {
  const options = {
    account: '+31612345678',
    url: 'http://signal-cli:8080',
    frostAgent: 'main',
    hearthAgent: 'hearth',
  };
  assert.throws(() => patchConfig({
    agents: { entries: { main: {}, hearth: {} } },
    channels: { signal: { account: '+31600000000' } },
  }, options), /different account/);
  assert.throws(() => patchConfig({
    agents: { entries: { main: {}, hearth: {} } },
    channels: { signal: { transport: { kind: 'managed-native', cliPath: 'signal-cli' } } },
  }, options), /different transport/);
  assert.throws(() => patchConfig({
    agents: { entries: { main: {}, hearth: {} } },
    bindings: [{ agentId: 'hearth', match: { channel: 'signal' } }],
  }, options), /targets another agent/);
  assert.throws(() => patchConfig({
    agents: { entries: { main: {} } },
  }, options), /HEARTH agent not found/);
});

check('installer proves health before and after without registration or linking', () => {
  assert.match(INSTALLER, /signal_endpoint_before healthy/);
  assert.match(INSTALLER, /signal_endpoint_after healthy/);
  assert.match(INSTALLER, /MODE=json-rpc is required/);
  assert.match(INSTALLER, /plugins install @openclaw\/signal/);
  assert.ok(
    INSTALLER.indexOf('cp -p "$HOST_CONFIG" "$BACKUP_PATH"')
      < INSTALLER.indexOf('plugins install @openclaw/signal'),
  );
  assert.match(INSTALLER, /receipt rollback restored_config/);
  assert.match(INSTALLER, /"@openclaw\/signal"/);
  assert.match(INSTALLER, /channels status --probe/);
  assert.match(INSTALLER, /registration_actions 0/);
  assert.match(INSTALLER, /linking_actions 0/);
  assert.doesNotMatch(INSTALLER, /signal-cli (register|link)|qrcodelink|\/v1\/register/);
});

check('contract routes household work to HEARTH and keeps exact send approval', () => {
  assert.match(CONTRACT, /owned by Frost/);
  assert.match(CONTRACT, /delegate household state[\s\S]*to `hearth`/);
  assert.match(CONTRACT, /exact approved target and exact[\s\S]*approved content/);
  assert.match(CONTRACT, /preserve the existing Signal MCP action path/);
  assert.match(README, /Home Assistant coexistence/);
});

console.log(`\n${passed} Signal integration checks passed`);
