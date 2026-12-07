'use strict';

const assert = require('node:assert/strict');
const { applyForgeSettings, migrateForgeSettings } = require('../lib/forgeSettings');
const { forgeReadiness } = require('../lib/forgeReadiness');
const { createForgeIssue, makeForgeDraft } = require('../lib/forgeDelivery');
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
assert.throws(() => applyForgeSettings({}, { forgeRepositories: [{ repository: 'owner/..', domain: 'Work' }] }),
  error => error.code === 'FORGE_INVALID_REPOSITORIES');
assert.throws(() => applyForgeSettings({}, { forgeRepositories: repositories,
  forgeDefaultRepository: 'elsewhere/repo' }), error => error.code === 'FORGE_INVALID_DEFAULT_REPOSITORY');
console.log('Forge settings defaults and timeout validation passed');

async function readinessChecks() {
  const calls = [];
  let stops = 0;
  const gateway = {
    methods: ['agents.list'],
    async request(method, params) {
      calls.push({ method, params });
      return { agents: [{ id: 'forge' }] };
    },
    stop() { stops++; },
  };
  const health = await forgeReadiness({ connect: async () => gateway, timeoutMinutes: 10 });
  assert.equal(health.token.state, 'failed');
  assert.equal(health.tools.state, 'unverified');
  assert.equal(health.turn.state, 'unverified');
  assert.equal(health.turn.label, 'Unverified');
  assert.equal(health.account, undefined);
  assert.equal(health.copilot, undefined);
  assert.equal(health.timeout.label, '10 minutes');
  assert.deepEqual(calls, [{ method: 'agents.list', params: {} }]);
  assert.equal(stops, 1);
  const missing = await forgeReadiness({ connect: async () => ({ ...gateway,
    request: async () => ({ agents: [{ id: 'main' }] }) }) });
  assert.equal(missing.turn.state, 'failed');
  assert.equal(missing.tools.state, 'unverified');
  const fetchCalls = [];
  const tokenHealth = await forgeReadiness({ connect: async () => gateway, token: 'fixture-secret',
    repositories: [{ repository: 'owner/private', domain: 'Private' }],
    fetchImpl: async (url, options) => {
      fetchCalls.push(url);
      assert.equal(options.headers.Authorization, 'Bearer fixture-secret');
      return { ok: true, json: async () => ({ full_name: 'owner/private' }) };
    } });
  assert.deepEqual(fetchCalls, ['https://api.github.com/user', 'https://api.github.com/repos/owner/private']);
  assert.equal(tokenHealth.token.state, 'unverified');
  assert.match(tokenHealth.token.label, /reachable/);
  assert.match(tokenHealth.token.detail, /do not verify token permissions/);
  assert(!JSON.stringify(tokenHealth).includes('fixture-secret'));
  const failedToken = await forgeReadiness({ connect: async () => gateway, token: 'fixture-secret',
    fetchImpl: async () => ({ ok: false }) });
  assert.equal(failedToken.token.state, 'failed');
  for (const scenario of ['available', 'unavailable', 'malformed', 'error']) {
    const methods = [...gateway.methods, 'models.list', 'models.authStatus'];
    const probeCalls = [];
    const result = await forgeReadiness({ connect: async () => ({ ...gateway, methods,
      async request(method, params, timeout) {
        probeCalls.push({ method, params, timeout });
        if (method === 'models.list') {
          if (scenario === 'error') throw new Error('private token');
          return scenario === 'malformed' ? { models: [{}] } : {
            models: [{ provider: 'github-copilot', id: 'auto', available: scenario === 'available' }],
          };
        }
        if (method === 'models.authStatus') return { ts: Date.now(),
          providers: [{ provider: 'github-copilot', status: 'ok', profiles: [] }] };
        return gateway.request(method, params);
      },
    }) });
    assert.equal(result.turn.state, ['unavailable', 'malformed'].includes(scenario) ? 'failed' : 'unverified');
    assert(probeCalls.some(call => call.method === 'models.list' && call.params.agentId === 'forge'
      && call.timeout === 5000), 'Real FORGE model preflight is bounded');
    assert(probeCalls.every(call => ['agents.list', 'models.list', 'models.authStatus']
      .includes(call.method)), 'Health grants no exec, session mutation or model turn');
    assert(!JSON.stringify(result).includes('private token'));
    for (const value of Object.values(result).filter(value => value.state === 'unverified')) {
      assert(value.detail);
    }
  }
  let error;
  const unavailable = await forgeReadiness({ connect: async () => { throw new Error('private data'); },
    timeoutMinutes: 16, onError: value => { error = value; } });
  assert.equal(unavailable.tools.state, 'unverified');
  assert.equal(unavailable.turn.state, 'unverified');
  assert.equal(unavailable.timeout.state, 'failed');
  assert.deepEqual(error, { code: 'forge_gateway_read_failed' });
  assert(!JSON.stringify(unavailable).includes('private data'));
  console.log('Forge readiness evidence and unavailable states passed');
}

async function deliveryResponseChecks() {
  const draft = makeForgeDraft('Change the README', 'owner/repo', 'forge');
  for (const scenario of ['http', 'invalid-json', 'wrong-url', 'lost']) {
    let writes = 0;
    const result = await createForgeIssue({ draft, repository: 'owner/repo', token: 'fixture-secret',
      fetchImpl: async () => {
        writes++;
        if (scenario === 'lost') throw new Error('fixture-secret');
        return { status: scenario === 'http' ? 500 : 201, json: async () => {
          if (scenario === 'invalid-json') throw new Error('fixture-secret');
          return { number: 1, html_url: 'https://github.com/other/repo/issues/1',
            labels: [{ name: 'forge' }], assignees: [{ type: 'Bot', html_url: 'https://github.com/apps/copilot-swe-agent' }] };
        } };
      } });
    assert.equal(writes, 1);
    assert.equal(result.code, 'forge_delivery_unknown');
    assert(!JSON.stringify(result).includes('fixture-secret'));
  }
}

async function healthUiChecks() {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../public/js/admin.js'), 'utf8');
  const start = source.indexOf('  let forgeHealthRevision = 0;');
  const end = source.indexOf("  document.getElementById('forge-health-refresh')", start);
  assert(start >= 0 && end > start, 'Actual Forge health refresh is available for execution');
  const html = fs.readFileSync(path.join(__dirname, '../public/admin/index.html'), 'utf8');
  const names = ['token', 'tools', 'turn', 'timeout'];
  for (const name of names) {
    const tile = html.match(new RegExp(`<div id="forge-health-${name}"[^>]*>[\\s\\S]*?</div>`))?.[0];
    assert(tile && /data-state="running"/.test(tile) && /<small>Checking<\/small>/.test(tile),
      `${name} initially indicates a pending health read`);
  }
  for (const scenario of ['network', 'http', 'malformed', 'unverified', 'ready']) {
    const tiles = Object.fromEntries(names.map(name => {
      const label = { textContent: 'Previous result' };
      return ['forge-health-' + name, { dataset: { state: 'ready' }, title: 'Previous detail',
        querySelector: selector => { assert.equal(selector, 'small'); return label; } }];
    }));
    let resolveFetch, rejectFetch;
    const pending = new Promise((resolve, reject) => { resolveFetch = resolve; rejectFetch = reject; });
    const warnings = [];
    const context = vm.createContext({
      document: { getElementById: id => tiles[id] }, headers: () => ({}),
      fetch: () => pending, console: { warn: value => warnings.push(value) },
    });
    vm.runInContext(source.slice(start, end), context);
    const refresh = vm.runInContext('refreshForgeHealth()', context);
    for (const tile of Object.values(tiles)) {
      assert.equal(tile.dataset.state, 'running', 'Pending refresh does not retain stale verification');
      assert.equal(tile.querySelector('small').textContent, 'Checking');
    }
    if (scenario === 'network') rejectFetch(new Error('PRIVATE_NETWORK_ERROR'));
    else resolveFetch({ ok: scenario !== 'http', json: async () => ({
      health: scenario === 'malformed' ? {} : Object.fromEntries(names.map(name => [name,
        scenario === 'unverified'
          ? { state: 'unverified', label: 'Unverified', detail: 'Native policy check unavailable' }
          : { state: 'ready', label: 'Verified', detail: 'Check completed' }])),
    }) });
    await refresh;
    for (const tile of Object.values(tiles)) {
      assert.equal(tile.dataset.state, scenario === 'ready' ? 'ready' : 'unverified');
      const reason = scenario === 'unverified' ? 'Native policy check unavailable' : 'Health check unavailable';
      assert.equal(tile.querySelector('small').textContent,
        scenario === 'ready' ? 'Verified' : 'Unverified: ' + reason);
      if (scenario !== 'ready') {
        assert.equal(tile.title, reason);
        assert(tile.title.trim().split(/\s+/).length <= 6, 'Unverified reason fits six words');
        assert(tile.querySelector('small').textContent.includes(tile.title),
          'Unavailable reason is visible rather than tooltip-only');
      }
    }
    assert.equal(warnings.length, ['ready', 'unverified'].includes(scenario) ? 0 : 1);
    assert(!JSON.stringify(tiles).includes('PRIVATE_NETWORK_ERROR'));
  }
  console.log('Forge health UI pending and failure states passed');
}

readinessChecks().then(deliveryResponseChecks).then(healthUiChecks)
  .catch(error => { console.error(error); process.exitCode = 1; });
