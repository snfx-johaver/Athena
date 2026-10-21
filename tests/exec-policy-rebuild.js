'use strict';

const assert = require('node:assert/strict');
const { rebuildExecPolicy } = require('../lib/execPolicyRebuild');
const config = { agents: { entries: {
  forge: { tools: { allow: ['exec', 'read'] } },
  grid: { tools: { allow: ['read'] } },
  main: {},
} } };
const before = JSON.stringify(config);
const { policy } = rebuildExecPolicy(config);
assert.equal(JSON.stringify(config), before);
assert.deepEqual(policy.agents.forge, {
  security: 'allowlist', ask: 'always', askFallback: 'deny',
  autoAllowSkills: false, allowlist: [], mcpTools: [],
});
assert.equal(policy.defaults.security, 'deny');
assert.equal(policy.agents.grid.security, 'deny');
assert.equal(policy.agents.main.security, 'deny');
assert.deepEqual(rebuildExecPolicy(config).policy, policy);
for (const deny of [['exec'], ['*'], ['ex*'], ['group:runtime']]) {
  const candidate = structuredClone(config);
  candidate.agents.entries.forge.tools.deny = deny;
  assert.equal(rebuildExecPolicy(candidate).policy.agents.forge.security, 'deny');
}
const global = { ...config, tools: { allow: ['read'] } };
assert.equal(rebuildExecPolicy(global).policy.agents.forge.security, 'deny');
for (const tools of [{ profile: 'messaging' }, { byProvider: {} }]) {
  assert.equal(rebuildExecPolicy({ ...config, tools }).policy.agents.forge.security, 'deny');
}
const unknown = structuredClone(config);
unknown.agents.entries.forge.tools.allow = ['*'];
assert.equal(rebuildExecPolicy(unknown).policy.agents.forge.security, 'deny');
for (const candidate of [
  { agents: { $include: 'agents.json' } },
  { ...config, tools: { $include: 'tools.json' } },
  { ...config, tools: { exec: { mode: 'full' } } },
  { agents: { ...config.agents, defaults: { tools: { deny: ['exec'] } } } },
  { agents: { entries: { forge: { tools: { allow: 'exec' } } } } },
]) assert.throws(() => rebuildExecPolicy(candidate));
const denied = { ...config, tools: { exec: { mode: 'deny' } } };
assert.equal(rebuildExecPolicy(denied).policy.agents.forge.security, 'deny');
console.log('Execution policy rebuild: deterministic explicit grants, approval-only execution, denial and refusal controls passed');
