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
  assert.equal(health.worker.label, 'Unverified');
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
  assert.equal(wrongAgent.skill.state, 'failed');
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
    assert.equal(result.worker.state, ['unavailable', 'malformed'].includes(scenario) ? 'failed' : 'unverified');
    assert.equal(result.account.state, 'unverified', 'Model auth never proves native gh authentication');
    assert.equal(result.copilot.state, 'unverified', 'Provider auth never proves repository assignability');
    assert(probeCalls.some(call => call.method === 'models.list' && call.params.agentId === 'forge'
      && call.timeout === 5000), 'Real FORGE model preflight is bounded');
    assert(probeCalls.every(call => ['agents.list', 'skills.status', 'models.list', 'models.authStatus']
      .includes(call.method)), 'Health grants no exec, session mutation or model turn');
    assert(!JSON.stringify(result).includes('private token'));
    for (const value of Object.values(result).filter(value => value.state === 'unverified')) {
      assert.equal(value.label, 'Unverified');
      assert(value.detail.split(/\s+/).length <= 6, 'Unavailable reasons fit six words');
    }
  }
  let error;
  const unavailable = await forgeReadiness({ connect: async () => { throw new Error('private data'); },
    timeoutMinutes: 16, onError: value => { error = value; } });
  assert.equal(unavailable.skill.state, 'unverified');
  assert.equal(unavailable.worker.state, 'unverified');
  assert.equal(unavailable.timeout.state, 'failed');
  assert.deepEqual(error, { code: 'forge_gateway_read_failed' });
  assert(!JSON.stringify(unavailable).includes('private data'));
  const { createForgeReadinessRpc, testing } = await import('../integrations/openclaw/snfx-board-publisher/forge-readiness.mjs');
  const { EventEmitter } = require('node:events');
  for (const scenario of ['overflow', 'abort', 'timeout', 'absent']) {
    const controller = new AbortController();
    let killed;
    const started = Date.now();
    const checked = await testing.runGh(['auth', 'status'], { signal: controller.signal, capture: true },
      (_command, _args, options) => {
        assert.equal(options.shell, false);
        assert.deepEqual(options.stdio, ['ignore', 'pipe', 'ignore']);
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.kill = signal => { killed = signal; queueMicrotask(() => child.emit('close', null)); };
        queueMicrotask(() => {
          if (scenario === 'overflow') child.stdout.emit('data', Buffer.alloc(32769, 'x'));
          if (scenario === 'abort') controller.abort();
          if (scenario === 'absent') {
            child.emit('error', Object.assign(new Error('PRIVATE_ERROR'), { code: 'ENOENT' }));
            child.emit('close', null);
          }
        });
        return child;
      });
    if (scenario === 'timeout') {
      assert(Date.now() - started >= 4900 && Date.now() - started < 7000, 'Execution deadline is five seconds');
      assert.equal(checked.unavailable, 'Native gh check timed out');
    }
    if (scenario === 'overflow') assert.equal(checked.unavailable, 'Native gh response exceeded bound');
    if (scenario === 'absent') assert.equal(checked.unavailable, 'Native gh executable unavailable');
    else assert.equal(killed, 'SIGKILL', 'Output, cancellation and deadline stop the exact child');
    assert(!JSON.stringify(checked).includes('PRIVATE_ERROR'));
  }
  const trustedDeviceId = 'a'.repeat(64);
  for (const scenario of ['ready', 'denied', 'partial', 'malformed', 'auth-failed', 'timeout', 'foreign', 'revoked']) {
    const commands = [];
    let authority = true;
    const rpc = createForgeReadinessRpc({
      trustedDeviceId,
      runtime: { config: { current: () => ({ plugins: { entries: {
        'snfx-board-publisher': { config: { trustedSNFXDeviceId: trustedDeviceId } },
      } } }) } },
      run: async (args, options) => {
        commands.push({ args, options });
        assert(options.signal instanceof AbortSignal);
        assert(args.includes('--hostname') && args.includes('github.com'));
        if (scenario === 'revoked') authority = false;
        if (args[0] === 'auth') {
          assert.equal(options.capture, undefined, 'Never capture authentication stdout or stderr');
          return scenario === 'timeout' ? { unavailable: 'Native gh check timed out' }
            : { code: scenario === 'auth-failed' ? 1 : 0, output: 'PRIVATE_AUTH_TOKEN' };
        }
        assert(!args.some(arg => arg === 'login' || /mutation|--show-token/.test(arg)), 'No mutation or secret query');
        return { code: 0, output: scenario === 'malformed' ? 'PRIVATE_AUTH_TOKEN' : JSON.stringify({
          data: { repository: { suggestedActors: {
            nodes: scenario === 'ready' ? [{ login: 'copilot-swe-agent' }] : [],
            pageInfo: { hasNextPage: scenario === 'partial' },
          } } },
        }) };
      },
    });
    let response;
    await rpc.handler({ params: { repositories: ['owner/repo'] },
      client: { connect: { role: 'operator', device: { id: scenario === 'foreign' ? 'b'.repeat(64) : trustedDeviceId } } },
      hasCurrentClientAuthority: () => authority,
      respond: (ok, value) => { assert(ok); response = value; } });
    assert(!JSON.stringify(response).includes('PRIVATE_AUTH_TOKEN'));
    assert.equal(response.account.state, scenario === 'auth-failed' ? 'failed'
      : ['timeout', 'foreign', 'revoked'].includes(scenario) ? 'unverified' : 'ready', scenario + JSON.stringify(response));
    assert.equal(response.repositories[0].state, scenario === 'ready' ? 'ready'
      : ['denied', 'malformed'].includes(scenario) ? 'failed' : 'unverified');
    if (scenario === 'foreign') assert.equal(commands.length, 0, 'Foreign operator cannot invoke native probes');
    if (['auth-failed', 'timeout', 'revoked'].includes(scenario)) assert.equal(commands.length, 1);
    rpc.stop();
    const nativeGateway = { ...gateway, methods: [...gateway.methods, 'snfx.forge.readiness'],
      request: async (method, params) => method === 'snfx.forge.readiness' ? response : gateway.request(method, params) };
    const projected = await forgeReadiness({ connect: async () => nativeGateway, repositories: ['owner/repo'] });
    assert.equal(projected.account.state, response.account.state);
    assert.equal(projected.copilot.state, response.repositories[0].state);
    assert(!JSON.stringify(projected).includes('PRIVATE_AUTH_TOKEN'));
  }
  let executed = false;
  const refusing = createForgeReadinessRpc({ run: async () => { executed = true; } });
  await refusing.handler({ params: { repositories: ['owner/repo; bad'] },
    respond: ok => { assert.equal(ok, false); } });
  assert.equal(executed, false, 'Malformed repository names never reach gh');
  refusing.stop();
  const foreignReport = await forgeReadiness({ repositories: ['owner/repo'], connect: async () => ({
    ...gateway, methods: [...gateway.methods, 'snfx.forge.readiness'],
    request: async method => method === 'snfx.forge.readiness' ? {
      agentId: 'forge', account: { state: 'ready', reason: 'Native gh authentication verified' },
      repositories: [{ repository: 'other/repo', state: 'ready', reason: 'Copilot is assignable' }],
    } : gateway.request(method, {}),
  }) });
  assert.equal(foreignReport.account.state, 'unverified', 'Foreign results cannot prove configured readiness');
  assert.equal(foreignReport.copilot.state, 'unverified');
  console.log('Forge readiness evidence and unavailable states passed');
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
  const names = ['account', 'copilot', 'skill', 'worker', 'timeout'];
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

readinessChecks().then(healthUiChecks).catch(error => { console.error(error); process.exitCode = 1; });
