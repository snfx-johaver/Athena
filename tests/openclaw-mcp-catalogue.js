'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SOURCE = process.env.OPENCLAW_MCP_CATALOGUE_SRC
  || path.join(ROOT, 'integrations', 'openclaw', 'safe-mcp-catalogue.js');
const CANONICAL_POLICY = process.env.OPENCLAW_MCP_POLICY_SRC
  || path.join(ROOT, 'config', 'openclaw-mcp-catalogue.policy.json');
const {
  assertSafeCatalogue,
  collectCatalogue,
  loadPolicy,
  projectCatalogue,
} = require(SOURCE);

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  \u2713 ${name}`);
}

const SECRET = 'ha-capability-A7mQ9pR2vX4zK8nL6sT3';
const policy = {
  schemaVersion: 1,
  servers: {
    homeassistant: { displayName: 'Home Assistant', routeClass: 'direct' },
    hub: { displayName: 'MCP Hub', routeClass: 'proxy' },
    readonly: { displayName: 'Read only', routeClass: 'direct' },
    networkHub: { displayName: 'Network hub', routeClass: 'proxy' },
    protectHub: { displayName: 'Protect hub', routeClass: 'proxy' },
  },
  routing: [
    { toolPrefix: 'homeassistant__', allowedRouteClasses: ['direct'] },
    { toolPrefix: 'readonly__', allowedRouteClasses: ['direct'], requireReadOnly: true },
    { toolPrefix: 'network__', allowedRouteClasses: ['proxy'], requireReadOnly: true },
    { toolPrefix: 'protect__', allowedRouteClasses: ['proxy'], requireReadOnly: true },
  ],
};

function statusEntry(name, overrides = {}) {
  return {
    name,
    configured: true,
    enabled: true,
    ok: true,
    transport: 'streamable-http',
    requestTimeoutMs: 12000,
    connectionTimeoutMs: 4000,
    supportsParallelToolCalls: true,
    ...overrides,
  };
}

function probe(name, tools, overrides = {}) {
  return {
    ok: true,
    value: {
      generatedAt: '2026-10-09T12:00:00.000Z',
      servers: {
        [name]: {
          launch: `https://ha.invalid/servers/${SECRET}/mcp?access=${SECRET}#${SECRET}`,
          tools: tools.length,
          codexApprovalMode: 'prompt',
          resources: true,
          prompts: false,
          listChanged: { tools: true, resources: false, prompts: false },
          ...overrides,
        },
      },
      tools,
      diagnostics: [],
      headers: { Authorization: 'Bearer ' + SECRET },
      env: { HOME_ASSISTANT_TOKEN: SECRET },
      args: ['--endpoint', `https://user:${SECRET}@ha.invalid/${SECRET}`],
      redirects: [{ location: `https://ha.invalid/callback?code=${SECRET}` }],
      nested: { value: SECRET },
    },
  };
}

console.log('\nOpenClaw safe MCP catalogue\n' + '\u2500'.repeat(52));

test('projects only bounded safe metadata and drops planted secrets everywhere', () => {
  const result = projectCatalogue({
    statusRaw: {
      path: `/home/node/.openclaw/${SECRET}/openclaw.json`,
      servers: [
        statusEntry('homeassistant', {
          launch: `https://ha.invalid/servers/${SECRET}/mcp`,
          auth: 'oauth',
          headers: { Authorization: 'Bearer ' + SECRET },
          env: { TOKEN: SECRET },
          config: { endpoint: `https://ha.invalid/${SECRET}` },
        }),
      ],
    },
    probes: {
      homeassistant: probe('homeassistant', [{
        name: 'homeassistant__get_state',
        description: 'Read a current entity state.',
        inputSchema: {
          type: 'object',
          properties: {
            entity_id: {
              type: 'string',
              description: `Send to https://ha.invalid/${SECRET}`,
              default: SECRET,
            },
          },
          required: ['entity_id'],
          additionalProperties: false,
          examples: [SECRET],
        },
        headers: { Authorization: 'Bearer ' + SECRET },
      }]),
    },
    policy,
    generatedAt: Date.parse('2026-10-09T12:00:00.000Z'),
  });

  assert.deepStrictEqual(result.servers[0], {
    id: result.servers[0].id,
    displayName: 'Home Assistant',
    configured: true,
    enabled: true,
    reachable: true,
    transportClass: 'http',
    authClass: 'oauth',
    routeClass: 'direct',
    approvalMode: 'prompt',
    requestTimeoutMs: 12000,
    connectionTimeoutMs: 4000,
    supportsParallelToolCalls: true,
    capabilities: {
      tools: 1,
      resources: true,
      prompts: false,
      toolListChanged: true,
      resourceListChanged: false,
      promptListChanged: false,
    },
    toolCount: 1,
    healthCode: 'ok',
  });
  assert.deepStrictEqual(result.tools[0], {
    serverId: result.servers[0].id,
    name: 'homeassistant__get_state',
    description: 'Read a current entity state.',
    inputSchema: {
      type: 'object',
      properties: { entity_id: { type: 'string' } },
      required: ['entity_id'],
      additionalProperties: false,
    },
  });
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(SECRET));
  assert.doesNotMatch(
    serialized,
    /https?:|"authorization"\s*:|"headers"\s*:|"env"\s*:|"args"\s*:|"redirects?"\s*:|"launch"\s*:|"config"\s*:/i
  );
  assertSafeCatalogue(result);
});

test('uses opaque identities and safe generic names for unallowlisted servers', () => {
  const result = projectCatalogue({
    statusRaw: { servers: [statusEntry(`unknown-${SECRET}`)] },
    probes: { [`unknown-${SECRET}`]: probe(`unknown-${SECRET}`, []) },
    policy: { schemaVersion: 1, servers: {}, routing: [] },
    generatedAt: 0,
  });
  assert.match(result.servers[0].id, /^mcp_[a-f0-9]{24}$/);
  assert.strictEqual(result.servers[0].displayName, 'MCP server 1');
  assert.ok(!JSON.stringify(result).includes(SECRET));
});

test('retains safe tool schemas while dropping secret-shaped names, descriptions and values', () => {
  const result = projectCatalogue({
    statusRaw: { servers: [statusEntry('readonly', { transport: 'stdio' })] },
    probes: {
      readonly: probe('readonly', [
        {
          name: `readonly__${SECRET}`,
          description: `Bearer ${SECRET}`,
          annotations: { readOnlyHint: true },
          inputSchema: {
            type: 'object',
            properties: {
              mode: { type: 'string', enum: ['summary', 'detail'] },
              callback: { type: 'string', enum: [`https://host.invalid/${SECRET}`] },
            },
          },
        },
      ]),
    },
    policy,
    generatedAt: 0,
  });
  assert.match(result.tools[0].name, /^tool_[a-f0-9]{24}$/);
  assert.strictEqual(result.tools[0].description, undefined);
  assert.strictEqual(result.tools[0].readOnly, true);
  assert.deepStrictEqual(result.tools[0].inputSchema.properties.mode.enum, ['summary', 'detail']);
  assert.strictEqual(result.tools[0].inputSchema.properties.callback.enum, undefined);
});

test('accepts a read-only direct route and detects direct-vs-proxy drift', () => {
  const accepted = projectCatalogue({
    statusRaw: { servers: [statusEntry('readonly')] },
    probes: {
      readonly: probe('readonly', [{
        name: 'readonly__inspect',
        annotations: { readOnlyHint: true },
      }]),
    },
    policy,
    generatedAt: 0,
  });
  assert.deepStrictEqual(accepted.routing.find((row) => row.toolPrefix === 'readonly__'), {
    toolPrefix: 'readonly__',
    status: 'accepted',
  });

  const homeAssistantDirect = projectCatalogue({
    statusRaw: { servers: [statusEntry('homeassistant')] },
    probes: {
      homeassistant: probe('homeassistant', [{
        name: 'homeassistant__ha_config_get_scene',
        annotations: { readOnlyHint: true },
      }]),
    },
    policy,
    generatedAt: 0,
  });
  assert.deepStrictEqual(homeAssistantDirect.routing[0], {
    toolPrefix: 'homeassistant__',
    status: 'accepted',
  });

  const drift = projectCatalogue({
    statusRaw: { servers: [statusEntry('hub')] },
    probes: { hub: probe('hub', ['homeassistant__get_state']) },
    policy,
    generatedAt: 0,
  });
  assert.deepStrictEqual(drift.routing[0], {
    toolPrefix: 'homeassistant__',
    status: 'drift',
    code: 'route_class_mismatch',
  });
  assert.ok(drift.errors.some((row) => row.code === 'route_class_mismatch'));
});

test('canonical policy owns Network and Protect through separate read-only proxy namespaces', () => {
  const canonical = loadPolicy(CANONICAL_POLICY);
  assert.deepStrictEqual(canonical.routing.slice(-2), [
    {
      toolPrefix: 'network__',
      allowedRouteClasses: ['proxy'],
      requireReadOnly: true,
    },
    {
      toolPrefix: 'protect__',
      allowedRouteClasses: ['proxy'],
      requireReadOnly: true,
    },
  ]);
  const result = projectCatalogue({
    statusRaw: { servers: [statusEntry('networkHub'), statusEntry('protectHub')] },
    probes: {
      networkHub: probe('networkHub', [{
        name: 'network__readiness',
        annotations: { readOnlyHint: true },
      }]),
      protectHub: probe('protectHub', [{
        name: 'protect__readiness',
        annotations: { readOnlyHint: true },
      }]),
    },
    policy,
    generatedAt: 0,
  });
  assert.deepStrictEqual(result.routing.slice(-2), [
    { toolPrefix: 'network__', status: 'accepted' },
    { toolPrefix: 'protect__', status: 'accepted' },
  ]);
});

test('rejects wrong ownership, writable routes, namespace overlap, and overlapping policy prefixes', () => {
  const wrongOwner = projectCatalogue({
    statusRaw: { servers: [statusEntry('readonly')] },
    probes: {
      readonly: probe('readonly', [{
        name: 'network__readiness',
        annotations: { readOnlyHint: true },
      }]),
    },
    policy,
    generatedAt: 0,
  });
  assert.deepStrictEqual(
    wrongOwner.routing.find((row) => row.toolPrefix === 'network__'),
    { toolPrefix: 'network__', status: 'drift', code: 'route_class_mismatch' },
  );

  const writable = projectCatalogue({
    statusRaw: { servers: [statusEntry('protectHub')] },
    probes: { protectHub: probe('protectHub', [{ name: 'protect__restart' }]) },
    policy,
    generatedAt: 0,
  });
  assert.deepStrictEqual(
    writable.routing.find((row) => row.toolPrefix === 'protect__'),
    { toolPrefix: 'protect__', status: 'drift', code: 'route_not_read_only' },
  );

  const overlap = projectCatalogue({
    statusRaw: { servers: [statusEntry('networkHub'), statusEntry('protectHub')] },
    probes: {
      networkHub: probe('networkHub', [{
        name: 'network__readiness',
        annotations: { readOnlyHint: true },
      }]),
      protectHub: probe('protectHub', [{
        name: 'network__readiness',
        annotations: { readOnlyHint: true },
      }]),
    },
    policy,
    generatedAt: 0,
  });
  assert.deepStrictEqual(
    overlap.routing.find((row) => row.toolPrefix === 'network__'),
    { toolPrefix: 'network__', status: 'drift', code: 'namespace_owner_overlap' },
  );

  const temp = path.join(__dirname, 'openclaw-mcp-overlap.policy.tmp.json');
  try {
    fs.writeFileSync(temp, JSON.stringify({
      schemaVersion: 1,
      servers: {},
      routing: [
        { toolPrefix: 'network_', allowedRouteClasses: ['proxy'] },
        { toolPrefix: 'network__', allowedRouteClasses: ['proxy'] },
      ],
    }));
    assert.throws(() => loadPolicy(temp), /overlapping tool prefixes/);
  } finally {
    fs.rmSync(temp, { force: true });
  }
});

test('fails closed when route ownership cannot be proved', () => {
  const result = projectCatalogue({
    statusRaw: { servers: [statusEntry('unclassified')] },
    probes: { unclassified: probe('unclassified', ['homeassistant__get_state']) },
    policy,
    generatedAt: 0,
  });
  assert.strictEqual(result.routing[0].status, 'unverifiable');
  assert.strictEqual(result.routing[0].code, 'route_class_unknown');
});

test('rejects forbidden and unknown projected properties instead of redacting them', () => {
  const clean = projectCatalogue({
    statusRaw: { servers: [] },
    probes: {},
    policy: { schemaVersion: 1, servers: {}, routing: [] },
    generatedAt: 0,
  });
  for (const mutation of [
    { ...clean, launch: 'hidden' },
    { ...clean, config: {} },
    { ...clean, endpoint: 'hidden' },
    { ...clean, extra: true },
    { ...clean, servers: [{ ...statusEntry('x'), id: 'mcp_x' }] },
  ]) {
    assert.throws(() => assertSafeCatalogue(mutation), /forbidden additional property|invalid/);
  }
});

test('collector invokes only read-only status and per-server probe commands', () => {
  const calls = [];
  const run = (_command, args) => {
    calls.push(args);
    if (args.join(' ') === 'mcp status --json') {
      return {
        status: 0,
        stdout: JSON.stringify({
          servers: [
            statusEntry('homeassistant'),
            statusEntry('disabled', { enabled: false }),
            statusEntry(`unsafe-${SECRET}`),
          ],
        }),
        stderr: '',
      };
    }
    if (args.join(' ') === 'mcp probe homeassistant --json') {
      return { status: 0, stdout: JSON.stringify(probe('homeassistant', []).value), stderr: '' };
    }
    throw new Error(`unexpected command: ${args.join(' ')}`);
  };
  collectCatalogue({ run, policy, now: 0 });
  assert.deepStrictEqual(calls, [
    ['mcp', 'status', '--json'],
    ['mcp', 'probe', 'homeassistant', '--json'],
  ]);
  assert.ok(calls.flat().every((arg) => !/config|set|add|unset|login|logout|reload/i.test(arg)));
});

test('collector failures never reproduce captured output or diagnostics', () => {
  const statusSecret = `status-${SECRET}`;
  assert.throws(
    () => collectCatalogue({
      run: () => ({ status: 1, stdout: statusSecret, stderr: statusSecret }),
      policy,
      now: 0,
    }),
    (error) => error.message === 'OpenClaw MCP status collection failed'
      && !error.message.includes(statusSecret)
  );

  const calls = [];
  const result = collectCatalogue({
    run: (_command, args) => {
      calls.push(args);
      if (args[1] === 'status') {
        return {
          status: 0,
          stdout: JSON.stringify({ servers: [statusEntry('homeassistant')] }),
          stderr: '',
        };
      }
      return { status: 1, stdout: `not-json-${SECRET}`, stderr: `failed-${SECRET}` };
    },
    policy,
    now: 0,
  });
  assert.ok(!JSON.stringify(result).includes(SECRET));
  assert.deepStrictEqual(result.errors[0], {
    serverId: result.servers[0].id,
    code: 'probe_failed',
  });
});

test('an offline-only probe refusal is not reported as a connectivity failure', () => {
  const result = collectCatalogue({
    run: (_command, args) => args[1] === 'status'
      ? { status: 0, stdout: JSON.stringify({ servers: [statusEntry('homeassistant')] }), stderr: '' }
      : {
        status: 1,
        stdout: JSON.stringify({ ok: false, error: {
          type: 'cli_error',
          message: `Cannot admit mcp.probe in state root /tmp/${SECRET}. This command is offline-only. To run offline, stop the Gateway.`,
        } }),
        stderr: '',
      },
    policy,
    now: 0,
  });
  assert.strictEqual(result.servers[0].healthCode, 'probe_unavailable');
  assert.strictEqual(result.servers[0].reachable, false);
  assert.deepStrictEqual(result.errors[0], {
    serverId: result.servers[0].id,
    code: 'probe_offline_only',
  });
  assert.ok(!JSON.stringify(result).includes(SECRET));
});

test('every repository-owned deployment/config consumer calls the safe boundary', () => {
  for (const relative of [
    path.join('scripts', 'configure-openclaw-searxng.js'),
    path.join('integrations', 'openclaw', 'install-copilot-runtime.sh'),
    path.join('integrations', 'openclaw', 'install-signal-channel.sh'),
  ]) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    assert.match(source, /safe-mcp-catalogue/);
    assert.doesNotMatch(source, /openclaw\s+mcp\s+(?:status|probe)\b[^\n]*--json/i);
  }
});

test('automation contains the raw probe command only inside the sanitizer boundary', () => {
  const roots = ['scripts', 'integrations', '.github'];
  const hits = [];
  function visit(relative) {
    const absolute = path.join(ROOT, relative);
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (/\.(?:js|mjs|cjs|sh|ps1|ya?ml)$/.test(entry.name)) {
        const text = fs.readFileSync(path.join(ROOT, child), 'utf8');
        if (/mcp(?:["'\],\s]+)probe[\s\S]{0,80}--json/i.test(text)) hits.push(child.replace(/\\/g, '/'));
      }
    }
  }
  roots.forEach(visit);
  assert.deepStrictEqual(hits, ['integrations/openclaw/safe-mcp-catalogue.js']);
});

console.log(`\npassed ${passed}   failed 0\n`);
