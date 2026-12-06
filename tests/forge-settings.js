'use strict';

const assert = require('node:assert/strict');
const { applyForgeSettings, migrateForgeSettings } = require('../lib/forgeSettings');
const { forgeReadiness } = require('../lib/forgeReadiness');
const { applyGatewaySettings, gatewayRuntimeEnv } = require('../lib/gatewayIntegrationSettings');

const settings = { integrations: { unrelated: 'retained' } };
const migration = migrateForgeSettings(settings);
assert.equal(migration.changed, true);
assert.deepEqual(migration.removed, []);
assert.deepEqual(settings.integrations, { unrelated: 'retained', forgeQuickTimeoutMinutes: 10,
  forgeRepositories: [], forgeDefaultRepository: '', forgeIssueLabel: 'forge', forgeQuickModel: '' });
assert.equal(migrateForgeSettings(settings).changed, false);
assert.equal(gatewayRuntimeEnv(settings.integrations, {}).OPENCLAW_FORGE_QUICK_TIMEOUT_MS, '600000');
assert.equal(gatewayRuntimeEnv(applyGatewaySettings(settings.integrations,
  { forgeQuickTimeoutMinutes: 15 }), {}).OPENCLAW_FORGE_QUICK_TIMEOUT_MS, '900000');
for (const value of [1, 16, 2.5, 'invalid']) {
  assert.throws(() => applyGatewaySettings(settings.integrations, { forgeQuickTimeoutMinutes: value }),
    error => error.code === 'FORGE_INVALID_TIMEOUT');
}
const repositories = [{ repository: 'owner/private', domain: 'Private' },
  { repository: 'company/work', domain: 'Work' }];
assert.deepEqual(applyForgeSettings({}, { forgeRepositories: repositories,
  forgeDefaultRepository: 'company/work' }), { forgeRepositories: repositories, forgeDefaultRepository: 'company/work' });
assert.throws(() => applyForgeSettings({}, { forgeRepositories: [{ repository: 'bad', domain: 'Work' }] }),
  error => error.code === 'FORGE_INVALID_REPOSITORIES');
assert.throws(() => applyForgeSettings({}, { forgeRepositories: repositories,
  forgeDefaultRepository: 'elsewhere/repo' }), error => error.code === 'FORGE_INVALID_DEFAULT_REPOSITORY');
console.log('Forge settings defaults and timeout validation passed');

async function readinessChecks() {
  const calls = [];
  let stops = 0;
  const skill = { name: 'github', skillKey: 'github', bundled: true, source: 'openclaw-bundled',
    requirements: { bins: ['gh'] }, eligible: true, modelVisible: true, disabled: false,
    blockedByAllowlist: false, blockedByAgentFilter: false };
  const gateway = {
    methods: ['agents.list', 'skills.status'],
    async request(method, params) {
      calls.push({ method, params });
      return method === 'agents.list' ? { agents: [{ id: 'forge' }] }
        : { agentId: 'forge', skills: [skill] };
    },
    stop() { stops++; },
  };
  const health = await forgeReadiness({ connect: async () => gateway, timeoutMinutes: 10 });
  assert.equal(health.skill.state, 'ready');
  assert.equal(health.worker.state, 'unverified');
  assert.equal(health.worker.label, 'Registered only');
  assert.equal(health.account.state, 'unverified');
  assert.equal(health.copilot.state, 'unverified');
  assert.equal(health.timeout.label, '10 minutes');
  assert.deepEqual(calls, [{ method: 'agents.list', params: {} },
    { method: 'skills.status', params: { agentId: 'forge' } }]);
  assert.equal(stops, 1);

  skill.modelVisible = false;
  assert.equal((await forgeReadiness({ connect: async () => gateway })).skill.state, 'failed');
  skill.modelVisible = undefined;
  assert.equal((await forgeReadiness({ connect: async () => gateway })).skill.state, 'unverified');
  skill.modelVisible = true;
  skill.disabled = true;
  assert.equal((await forgeReadiness({ connect: async () => gateway })).skill.state, 'failed');
  skill.disabled = false;
  skill.source = 'openclaw-workspace';
  assert.equal((await forgeReadiness({ connect: async () => gateway })).skill.state, 'unverified');
  skill.source = 'openclaw-bundled';

  const missing = await forgeReadiness({ connect: async () => ({ ...gateway,
    request: async () => ({ agents: [{ id: 'main' }] }) }) });
  assert.equal(missing.worker.state, 'failed');
  assert.equal(missing.skill.state, 'unverified');
  const wrongAgent = await forgeReadiness({ connect: async () => ({ ...gateway,
    request: async method => method === 'agents.list' ? { agents: [{ id: 'forge' }] }
      : { agentId: 'main', skills: [skill] } }) });
  assert.equal(wrongAgent.skill.state, 'unverified');
  let error;
  const unavailable = await forgeReadiness({ connect: async () => { throw new Error('private data'); },
    timeoutMinutes: 16, onError: value => { error = value; } });
  assert.equal(unavailable.skill.state, 'unverified');
  assert.equal(unavailable.worker.state, 'unverified');
  assert.equal(unavailable.timeout.state, 'failed');
  assert.deepEqual(error, { code: 'forge_gateway_read_failed' });
  assert(!JSON.stringify(unavailable).includes('private data'));
  console.log('Forge readiness evidence and unavailable states passed');
}

readinessChecks().catch(error => { console.error(error); process.exitCode = 1; });
