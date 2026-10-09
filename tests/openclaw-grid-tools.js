'use strict';

const assert = require('assert');
const {
  exactGridReadTools,
  patchConfig,
} = require('../integrations/openclaw/configure-grid-tools');

function catalogue(overrides = {}) {
  return {
    schemaVersion: 1,
    generatedAt: '2026-10-09T12:00:00.000Z',
    servers: [],
    tools: [
      { serverId: 'mcp_network', name: 'network__readiness', readOnly: true },
      { serverId: 'mcp_protect', name: 'protect__readiness', readOnly: true },
    ],
    errors: [],
    routing: [
      { toolPrefix: 'network__', status: 'accepted' },
      { toolPrefix: 'protect__', status: 'accepted' },
    ],
    ...overrides,
  };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  \u2713 ${name}`);
}

console.log('\nOpenClaw GRID tool configuration\n' + '\u2500'.repeat(52));

test('grants only exact verified Network and Protect read tools', () => {
  const config = {
    agents: {
      entries: {
        GRID: { tools: { allow: ['postgres__query', 'network__*', 'protect__stale'] } },
      },
    },
  };
  const result = patchConfig(config, { agentId: 'GRID', catalogue: catalogue() });
  assert.deepStrictEqual(result.agents.entries.GRID.tools.allow, [
    'postgres__query',
    'network__readiness',
    'protect__readiness',
  ]);
});

test('fails closed for missing, writable, drifted, or ambiguous ownership', () => {
  assert.throws(() => exactGridReadTools(catalogue({
    tools: [{ serverId: 'mcp_network', name: 'network__restart' }],
  })), /network__ has no verified read-only tool/);
  assert.throws(() => exactGridReadTools(catalogue({
    routing: [
      { toolPrefix: 'network__', status: 'drift', code: 'route_class_mismatch' },
      { toolPrefix: 'protect__', status: 'accepted' },
    ],
  })), /network__ ownership is not accepted/);
  assert.throws(() => patchConfig({
    agents: { entries: { OTHER: {} } },
  }, { agentId: 'GRID', catalogue: catalogue() }), /configured agent not found/);
});

console.log(`\npassed ${passed}   failed 0\n`);
