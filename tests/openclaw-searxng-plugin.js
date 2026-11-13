'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const script = require('../scripts/configure-openclaw-searxng');

let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log('  ok  ' + label);
}

function mustThrow(label, fn, pattern) {
  assert.throws(fn, pattern);
  checks += 1;
  console.log('  ok  control: ' + label);
}

console.log('openclaw-searxng-plugin');

check('search migration preserves unrelated permissions and deny-only agents', () => {
  const agents = {
    envoy: { tools: { allow: ['searxng__search', 'ollama__*', 'web_search'], deny: ['message.send'] } },
    nexus: { tools: { allow: [], deny: ['*'] } },
    fresh: { tools: { allow: ['web_search'] } },
  };
  assert.deepStrictEqual(script.searchAllowlistUpdates(agents), [{
    path: 'agents.entries.envoy.tools.allow',
    value: ['web_search', 'ollama__*'],
  }]);
  assert.deepStrictEqual(agents.envoy.tools.deny, ['message.send']);
  assert.deepStrictEqual(agents.nexus.tools.allow, []);
});

mustThrow('an invalid agent response cannot masquerade as no updates',
  () => script.searchAllowlistUpdates(null), /did not return an object/);
mustThrow('unsafe agent identifiers cannot become configuration paths',
  () => script.searchAllowlistUpdates({ 'envoy.other': { tools: { allow: ['searxng__search'] } } }),
  /invalid agent/);

check('native search migration keeps sibling web tools and unrelated models denied', () => {
  const agents = {
    envoy: {
      model: { primary: 'ollama/qwen3.8:27b-q4_K_M', fallbacks: ['ollama/fallback-fixture'] },
      tools: { allow: ['web_search'] },
    },
    privateOnly: { model: 'private/model', tools: { allow: ['postgres__*'] } },
  };
  const providers = {
    'ollama/qwen3.8:27b-q4_K_M': { deny: ['group:web', 'browser', 'exec'], profile: 'minimal' },
    'ollama/fallback-fixture': { deny: ['group:web', 'web_search', 'browser'] },
    'private/model': { deny: ['group:web'] },
  };
  const update = script.searchProviderPolicyUpdate(agents, providers);
  assert.strictEqual(update.path, 'tools.byProvider');
  assert.deepStrictEqual(update.value['ollama/qwen3.8:27b-q4_K_M'], {
    deny: ['web_fetch', 'x_search', 'browser', 'exec'], profile: 'minimal',
  });
  assert.deepStrictEqual(update.value['ollama/fallback-fixture'].deny,
    ['web_fetch', 'x_search', 'web_search', 'browser']);
  assert.deepStrictEqual(update.value['private/model'], providers['private/model']);
  assert.deepStrictEqual(providers['ollama/qwen3.8:27b-q4_K_M'].deny, ['group:web', 'browser', 'exec']);
  assert.strictEqual(script.searchProviderPolicyUpdate(agents, update.value), null);
});

check('the official package is exact and deliberately unpinned', () => {
  assert.strictEqual(script.OFFICIAL_PACKAGE, '@openclaw/searxng-plugin');
  assert.ok(!script.OFFICIAL_PACKAGE.includes('@2026.'));
});

check('calendar versions compare numerically', () => {
  assert.deepStrictEqual(script.parseVersion('OpenClaw 2026.7.1'), [2026, 7, 1]);
  assert.strictEqual(script.compareVersions('2026.7.1', script.MIN_HOST_VERSION), 1);
  assert.strictEqual(script.compareVersions('2026.6.9', script.MIN_HOST_VERSION), 0);
  assert.strictEqual(script.compareVersions('2026.6.8', script.MIN_HOST_VERSION), -1);
});

mustThrow(
  'an unparsable version cannot pass compatibility',
  () => script.compareVersions('latest', script.MIN_HOST_VERSION),
  /invalid OpenClaw version/
);

check('the endpoint validator accepts a secret-supplied private base URL', () => {
  assert.strictEqual(script.validateBaseUrl('http://searxng:8080/'), 'http://searxng:8080');
});

mustThrow(
  'embedded credentials are rejected',
  () => script.validateBaseUrl('http://user:secret@searxng:8080'),
  /must not embed credentials/
);

check('the redundant MCP route is addressed by exact key', () => {
  assert.strictEqual(script.configPathForMcpServer('searxng'), 'mcp.servers.searxng');
});

mustThrow(
  'an unsafe MCP key cannot become a config path',
  () => script.configPathForMcpServer('searxng.other'),
  /unsupported characters/
);

check('plugin inspection recognises only the official identity', () => {
  assert.strictEqual(
    script.jsonContainsOfficialPlugin({
      plugin: { id: 'searxng', packageName: '@openclaw/searxng-plugin' },
    }),
    true
  );
  assert.strictEqual(
    script.jsonContainsOfficialPlugin({
      plugin: { id: 'searxng', packageName: 'community-plugin' },
    }),
    false
  );
});

check('the config patch uses an env SecretRef and selects web_search', () => {
  const patch = fs.readFileSync(script.PATCH_FILE, 'utf8');
  assert.match(patch, /provider:\s*"searxng"/);
  assert.match(patch, /source:\s*"env"/);
  assert.match(patch, /provider:\s*"default"/);
  assert.match(patch, /id:\s*"SEARXNG_BASE_URL"/);
  assert.doesNotMatch(patch, /192\.168\.|localhost|127\.0\.0\.1/);
});

check('architecture keeps bounded site search without inventing a removed MCP proxy', () => {
  const now = fs.readFileSync(path.join(ROOT, 'lib', 'architecture', 'tabs', 'now.html'), 'utf8');
  assert.match(now, /class="arch-stack-content"/);
  const topology = require('../lib/architecture/topology').getTopology();
  const search = topology.routing.nodes.filter(node => node.id === 'search');
  assert.strictEqual(search.length, 1);
  assert.strictEqual(search[0].probe, 'searxng');
  assert.match(search[0].detail, /opt-in.*bounded/i);
  assert.strictEqual(topology.system.nodes.filter(node => node.id === 'search').length, 1);
  assert.ok([...topology.routing.nodes, ...topology.system.nodes]
    .every(node => node.id !== 'mcp-proxy-searxng'));
});

check('the runbook requires the direct JSON GET API rather than an MCP endpoint', () => {
  const runbook = fs.readFileSync(path.join(ROOT, 'docs', 'openclaw-searxng-plugin.md'), 'utf8');
  assert.match(runbook, /direct SearXNG HTTP base URL/);
  assert.match(runbook, /search\.formats/);
  assert.match(runbook, /server\.method: "GET"/);
  assert.match(runbook, /not an MCP proxy or SSE endpoint/);
});

check('activation removes MCP only after official runtime inspection succeeds', () => {
  const calls = [];
  let agents = { envoy: { tools: { allow: ['searxng__search', 'ollama__*'] } } };
  const official = JSON.stringify({
    plugin: { id: 'searxng', packageName: '@openclaw/searxng-plugin' },
  });
  const fakeRun = (_command, args) => {
    calls.push(args);
    if (args.length === 1 && args[0] === '--version') {
      return { status: 0, stdout: 'OpenClaw 2026.7.1\n', stderr: '' };
    }
    if (args.join(' ') === 'plugins inspect searxng --json') {
      return { status: 1, stdout: '', stderr: 'not installed' };
    }
    if (args.join(' ') === 'plugins inspect searxng --runtime --json') {
      return { status: 0, stdout: official, stderr: '' };
    }
    if (args.join(' ') === 'config get mcp.servers.searxng --json') {
      return { status: 0, stdout: '{"url":"http://proxy.invalid/mcp"}', stderr: '' };
    }
    if (args.join(' ') === 'config get agents.entries --json') {
      return { status: 0, stdout: JSON.stringify(agents), stderr: '' };
    }
    if (args[0] === 'config' && args[1] === 'set' && !args.includes('--dry-run')) {
      agents = { envoy: { tools: { allow: JSON.parse(args[3])[0].value } } };
    }
    return { status: 0, stdout: '{}', stderr: '' };
  };

  script.main({ SEARXNG_BASE_URL: 'http://searxng:8080' }, fakeRun);

  const labels = calls.map((args) => args.join(' '));
  assert.ok(labels.includes('plugins install @openclaw/searxng-plugin'));
  assert.ok(!labels.some((label) => /@openclaw\/searxng-plugin@/.test(label)));
  assert.ok(
    labels.indexOf('plugins inspect searxng --runtime --json') <
      labels.indexOf('config unset mcp.servers.searxng')
  );
  assert.ok(labels.includes('gateway status --deep --require-rpc'));
  assert.deepStrictEqual(agents.envoy.tools.allow, ['web_search', 'ollama__*']);
  assert.ok(labels.findIndex(label => label.startsWith('config set --batch-json')) <
    labels.indexOf('config unset mcp.servers.searxng'));
});

mustThrow('a successful write with unchanged configuration cannot pass activation', () => {
  const official = JSON.stringify({ plugin: { id: 'searxng', packageName: '@openclaw/searxng-plugin' } });
  const fakeRun = (_command, args) => {
    if (args[0] === '--version') return { status: 0, stdout: '2026.7.1' };
    if (args[0] === 'plugins') return { status: 0, stdout: official };
    if (args.join(' ') === 'config get agents.entries --json') {
      return { status: 0, stdout: '{"envoy":{"tools":{"allow":["searxng__search"]}}}' };
    }
    return { status: 0, stdout: '{}' };
  };
  script.main({ SEARXNG_BASE_URL: 'http://searxng:8080' }, fakeRun);
}, /not persisted/);

mustThrow('a successful model-policy write with unchanged deny rules cannot pass activation', () => {
  const official = JSON.stringify({ plugin: { id: 'searxng', packageName: '@openclaw/searxng-plugin' } });
  const fakeRun = (_command, args) => {
    if (args[0] === '--version') return { status: 0, stdout: '2026.7.1' };
    if (args[0] === 'plugins') return { status: 0, stdout: official };
    if (args.join(' ') === 'config get agents.entries --json') {
      return { status: 0, stdout: '{"envoy":{"model":"ollama/fallback-fixture","tools":{"allow":["web_search"]}}}' };
    }
    if (args.join(' ') === 'config get tools --json') {
      return { status: 0, stdout: '{"byProvider":{"ollama/fallback-fixture":{"deny":["group:web","browser"]}}}' };
    }
    return { status: 0, stdout: '{}' };
  };
  script.main({ SEARXNG_BASE_URL: 'http://searxng:8080' }, fakeRun);
}, /model policy update was not persisted/);

mustThrow(
  'a community package cannot authorize deletion of the MCP route',
  () => {
    const calls = [];
    const fakeRun = (_command, args) => {
      calls.push(args.join(' '));
      if (args.length === 1 && args[0] === '--version') {
        return { status: 0, stdout: 'OpenClaw 2026.7.1\n', stderr: '' };
      }
      if (args.join(' ') === 'plugins inspect searxng --json') {
        return {
          status: 0,
          stdout: '{"plugin":{"id":"searxng","packageName":"community-plugin"}}',
          stderr: '',
        };
      }
      return { status: 0, stdout: '{}', stderr: '' };
    };
    assert.throws(
      () => script.main({ SEARXNG_BASE_URL: 'http://searxng:8080' }, fakeRun),
      /unexpected package/
    );
    assert.ok(!calls.includes('config unset mcp.servers.searxng'));
    throw new Error('control');
  },
  /control/
);

console.log(`openclaw-searxng-plugin: ${checks} checks passed`);
