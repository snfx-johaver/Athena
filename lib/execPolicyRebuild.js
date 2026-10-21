'use strict';

const assert = require('node:assert/strict');

function object(value, label) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`);
  assert.ok(!Object.hasOwn(value, '$include'), `${label} must be resolved before rebuilding policy`);
  return value;
}

function names(value, label) {
  if (value === undefined) return [];
  assert.ok(Array.isArray(value) && value.every(name => typeof name === 'string'), `${label} must be a tool list`);
  return value;
}

function matchesExec(name) {
  if (name.startsWith('group:')) return true;
  const pattern = name.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${pattern}$`, 'i').test('exec');
}

function rebuildExecPolicy(config) {
  object(config, 'config');
  const entries = object(object(config.agents, 'agents').entries, 'agents.entries');
  assert.ok(config.agents.defaults?.tools === undefined,
    'Default agent tool policy requires effective-policy review before rebuilding');
  const globalTools = object(config.tools || {}, 'tools');
  const denied = () => ({
    security: 'deny', ask: 'off', askFallback: 'deny', autoAllowSkills: false,
  });
  const policy = { version: 1, defaults: denied(), agents: {} };
  const review = [];
  const globalDeny = names(globalTools.deny, 'tools.deny');
  const globalAllow = globalTools.allow === undefined ? null : names(globalTools.allow, 'tools.allow');
  for (const id of Object.keys(entries).sort()) {
    assert.ok(/^[a-z0-9_-]{1,64}$/i.test(id) && id !== '__proto__', 'Invalid agent ID');
    const entry = object(entries[id], 'agent');
    const tools = object(entry.tools || {}, 'agent.tools');
    const allow = names(tools.allow, 'agent.tools.allow');
    const alsoAllow = names(tools.alsoAllow, 'agent.tools.alsoAllow');
    const deny = names(tools.deny, 'agent.tools.deny');
    for (const exec of [globalTools.exec, tools.exec]) {
      if (exec !== undefined) {
        object(exec, 'tools.exec');
        assert.ok(exec.mode === 'deny' || exec.security === 'deny',
          'Explicit execution policy requires review; rebuilding must not overwrite its intent');
      }
    }
    const explicitlyAllowed = [...allow, ...alsoAllow].includes('exec');
    const deniedByConfig = [...globalDeny, ...deny].some(matchesExec)
      || globalTools.exec !== undefined || tools.exec !== undefined
      || globalTools.profile !== undefined || tools.profile !== undefined
      || globalTools.byProvider !== undefined || tools.byProvider !== undefined
      || globalAllow !== null && !globalAllow.some(name => name === 'exec' || name === '*'
        || name === 'group:runtime');
    const canRequest = explicitlyAllowed && !deniedByConfig;
    policy.agents[id] = canRequest
      ? { security: 'allowlist', ask: 'always', askFallback: 'deny',
        autoAllowSkills: false, allowlist: [], mcpTools: [] }
      : denied();
    review.push({ agentId: id, decision: canRequest ? 'human-allow-once-required' : 'deny',
      reason: deniedByConfig ? 'configuration-denies-or-restricts-exec'
        : explicitlyAllowed ? 'explicit-exec-tool-grant' : 'no-explicit-exec-tool-grant' });
  }
  assert.ok(review.length > 0 && review.length <= 128, 'Expected 1-128 configured agents');
  return { policy, review };
}

module.exports = { rebuildExecPolicy };
