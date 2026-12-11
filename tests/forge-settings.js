'use strict';

const assert = require('node:assert/strict');
const { applyForgeSettings, forgeTokenChange, migrateForgeSettings } = require('../lib/forgeSettings');
const { forgeReadiness } = require('../lib/forgeReadiness');
const { createForgeIssue, makeForgeDraft, findForgePullRequest, watchForgeDelivery } = require('../lib/forgeDelivery');
const { createOpenClawRuntimeAdapter } = require('../lib/agentRuntimeAdapters');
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

async function tokenAdminChecks() {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const start = server.indexOf("app.put('/api/admin/forge/token'");
  const end = server.indexOf('\n});', start);
  assert(start >= 0 && end > start, 'Legacy Forge token route points to the shared settings destination');
  const auth = () => {};
  const admin = () => {};
  const csrf = () => {};
  let handler;
  const logs = [];
  vm.runInNewContext(server.slice(start, end + '\n});'.length), {
    app: { put(route, a, b, c, fn) {
      assert.equal(route, '/api/admin/forge/token');
      assert.deepEqual([a, b, c], [auth, admin, csrf]);
      handler = fn;
    } },
    requireAuth: auth, moduleAdministrator: admin, verifyCsrf: csrf,
    dal: { audit: { log: (...value) => logs.push(value) } },
    logger: { error: (...value) => logs.push(value) },
  });
  async function save(body, status, expected) {
    let result;
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; },
      json(value) { result = JSON.stringify(value); return this; } };
    await handler({ body, session: { username: 'admin' } }, res);
    assert.equal(res.statusCode, status);
    assert.deepEqual(JSON.parse(result), expected);
    assert(!result.includes('fixture-'));
  }
  for (const body of [{}, { token: ' ' }, { token: '••••' }]) {
    await save(body, 409, { error: 'GitHub credentials moved to Integrations > GitHub.',
      settingsUrl: '/admin#integrations/github' });
  }
  for (const body of [{ token: 'fixture-replacement' }, { clear: true }]) {
    await save(body, 409, { error: 'GitHub credentials moved to Integrations > GitHub.',
      settingsUrl: '/admin#integrations/github' });
  }
  assert(!JSON.stringify(logs).includes('fixture-'));

  const logStart = server.indexOf('const logExpressError = logger.expressErrorHandler();');
  const logEnd = server.indexOf('\n});', logStart);
  assert(logStart >= 0 && logEnd > logStart, 'Express credential error handling is present');
  let logError;
  vm.runInNewContext(server.slice(logStart, logEnd + '\n});'.length), {
    app: { use(fn) { logError = fn; } },
    logger: { error: (...value) => logs.push(value),
      expressErrorHandler: () => (error, _req, _res, next) => next(error) },
  });
  const parseError = Object.assign(new SyntaxError('Unexpected fixture-malformed-token'), { status: 400 });
  const forward = (error) => assert.equal(JSON.stringify(error), '{"status":400}');
  for (const path of ['/api/admin/FORGE/token/', '/api/admin/github', '/api/admin/frost/widgets',
    '/api/admin/integrations']) {
    logError(parseError, { method: 'PUT', path }, {}, forward);
  }
  assert.equal(logs.at(-1)[1], 'GitHub token request failed');
  assert(!JSON.stringify(logs).includes('fixture-'));
  console.log('Forge token Admin authorization, preservation and redaction passed');
}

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
    repositories: [{ repository: 'owner/private', domain: 'Private' },
      { repository: 'company/work', domain: 'Work' }],
    fetchImpl: async (url, options) => {
      fetchCalls.push({ url, method: options.method || 'GET' });
      assert.equal(options.headers.Authorization, 'Bearer fixture-secret');
      assert.equal(options.redirect, 'error');
      return { ok: true, json: async () => ({
        full_name: url.endsWith('/owner/private') ? 'owner/private' : 'company/work',
      }) };
    } });
  assert.deepEqual(fetchCalls, [
    { url: 'https://api.github.com/user', method: 'GET' },
    { url: 'https://api.github.com/repos/owner/private', method: 'GET' },
    { url: 'https://api.github.com/repos/company/work', method: 'GET' },
  ]);
  assert.equal(tokenHealth.token.state, 'unverified');
  assert.match(tokenHealth.token.label, /reachable/);
  assert.match(tokenHealth.token.detail, /permissions remain unverified/);
  assert(!JSON.stringify(tokenHealth).includes('fixture-secret'));
  const unavailableRepo = await forgeReadiness({ connect: async () => gateway, token: 'fixture-secret',
    repositories: [{ repository: 'owner/private' }, { repository: 'company/work' }],
    fetchImpl: async url => ({ ok: !url.endsWith('/company/work'),
      json: async () => ({ full_name: 'owner/private' }) }) });
  assert.equal(unavailableRepo.token.state, 'failed');
  assert(!JSON.stringify(unavailableRepo).includes('fixture-secret'));
  const noRepositories = await forgeReadiness({ connect: async () => gateway, token: 'fixture-secret',
    fetchImpl: async () => ({ ok: true }) });
  assert.equal(noRepositories.token.state, 'unverified');
  assert.match(noRepositories.token.detail, /No scoped repositories/);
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
  for (const request of ['Merge pull request 42', 'Deploy the application']) {
    const calls = [];
    const actionDraft = makeForgeDraft(request, 'owner/repo', 'forge');
    const result = await createForgeIssue({ draft: actionDraft, repository: 'owner/repo', token: 'fixture-secret',
      fetchImpl: async (url, options) => {
        calls.push({ url, method: options.method, authorization: options.headers.Authorization,
          redirect: options.redirect });
        return { status: 201, json: async () => ({
          number: 1, html_url: 'https://github.com/owner/repo/issues/1',
          labels: [{ name: 'forge' }], assignees: [{ type: 'Bot', html_url: 'https://github.com/apps/copilot-swe-agent' }],
        }) };
      } });
    assert.equal(result.ok, true);
    assert.deepEqual(calls, [{ url: 'https://api.github.com/repos/owner/repo/issues',
      method: 'POST', authorization: 'Bearer fixture-secret', redirect: 'error' }]);
    assert(!JSON.stringify(result).includes('fixture-secret'));
  }
  let timelineCalls = 0;
  const prLookup = await findForgePullRequest({
    repository: 'owner/repo', issueNumber: 1,
    issueUrl: 'https://github.com/owner/repo/issues/1',
    token: 'fixture-secret',
    fetchImpl: async (url, options) => {
      timelineCalls++;
      assert.equal(options.headers.Authorization, 'Bearer fixture-secret');
      if (url.includes('/timeline')) {
        return { ok: true, json: async () => [{
          event: 'cross-referenced',
          source: { issue: { number: 42,
            html_url: 'https://github.com/other/repo/pull/42',
            pull_request: { html_url: 'https://github.com/other/repo/pull/42' } } },
        }] };
      }
      assert.fail('A cross-repository timeline link must not become a FORGE PR.');
    },
  });
  assert.equal(prLookup.ok, false);
  assert.equal(prLookup.code, 'forge_pr_pending');
  assert.equal(timelineCalls, 1);
  const status = [];
  const watched = await watchForgeDelivery({
    repository: 'owner/repo', issueNumber: 1,
    issueUrl: 'https://github.com/owner/repo/issues/1',
    token: 'fixture-secret', timeoutMs: 300, pollMs: 100,
    fetchImpl: async (url) => {
      if (url.includes('/timeline')) return { ok: true, json: async () => [{
        event: 'cross-referenced',
        source: { issue: { number: 42,
          html_url: 'https://github.com/owner/repo/pull/42',
          pull_request: { html_url: 'https://github.com/owner/repo/pull/42' } } },
      }] };
      if (url.endsWith('/pulls/42')) return { ok: true, json: async () => ({
        number: 42, html_url: 'https://github.com/owner/repo/pull/42',
        state: 'open', draft: false, merged_at: null,
      }) };
      assert.fail(`Unexpected GitHub URL: ${url}`);
    },
    onStatus: value => status.push(value),
  });
  assert.equal(watched.ok, true);
  assert.equal(watched.prUrl, 'https://github.com/owner/repo/pull/42');
  assert.equal(status.at(-1).stage, 'pr_ready');
}

async function forgeRuntimeIsolationChecks() {
  const env = { FORGE_GITHUB_TOKEN: 'fixture-secret', OPENCLAW_GATEWAY_URL: 'ws://fixture' };
  let observed;
  const adapter = createOpenClawRuntimeAdapter({ env, runAgentTurn: async options => {
    observed = options;
    return { ok: false, code: 'fixture' };
  } });
  await adapter.startTask({ id: 'fixture', agent_id: 'forge', objective: 'Inspect',
    repository_context: {} }, { env });
  assert(observed);
  assert.equal(observed.env.FORGE_GITHUB_TOKEN, undefined);
  assert.equal(observed.env.OPENCLAW_GATEWAY_URL, 'ws://fixture');
  assert(!JSON.stringify(observed.messages).includes('fixture-secret'));
  assert.equal(env.FORGE_GITHUB_TOKEN, 'fixture-secret');
}

async function toolPreviewChecks() {
  const rows = ['one', 'two'].map(key => ({
    key: `agent:forge:${key}`, agentId: 'forge', hasActiveRun: false, activeRunIds: [],
  }));
  const preview = () => ({
    agentId: 'forge', profile: 'minimal',
    groups: [{ id: 'core', tools: [{ id: 'session_status' }, { id: 'exec', deniedBySession: true }] }],
    toolAccess: { checked: 'live-session', profiles: [{ profile: 'minimal', source: 'agent', active: true }],
      tools: [{ id: 'session_status', status: 'available', reasons: [] },
        { id: 'exec', status: 'excluded', reasons: [{ kind: 'profile' }] }] },
    notices: [],
  });
  async function observe(scenario) {
    const calls = [];
    const errors = [];
    const health = await forgeReadiness({ onError: error => errors.push(error), connect: async () => ({
      methods: ['agents.list', 'sessions.list', 'tools.effective'],
      async request(method, params, timeout) {
        calls.push({ method, params, timeout });
        if (method === 'agents.list') return { agents: [{ id: 'forge' }] };
        assert.equal(timeout, 5000);
        if (method === 'sessions.list') {
          assert.equal(params.agentId, 'forge');
          assert.equal(params.archived, false);
          assert.equal(params.limit, 25);
          if (scenario === 'too-many') return { count: 1, totalCount: 26, hasMore: true, nextOffset: 1,
            sessions: [rows[0]] };
          if (scenario === 'empty') return { count: 0, totalCount: 0, hasMore: false, sessions: [] };
          if (scenario === 'bad-page') return { count: 1, totalCount: 2, hasMore: true, nextOffset: 2,
            sessions: [rows[0]] };
          if (scenario === 'page-limit') return { count: 1, totalCount: 4, hasMore: true,
            nextOffset: params.offset + 1,
            sessions: [{ key: `agent:forge:page-${params.offset}`, hasActiveRun: false }] };
          if (scenario === 'duplicate') return { count: 2, totalCount: 2, hasMore: false, sessions: [rows[0], rows[0]] };
          if (scenario === 'bad-activity') return { count: 1, totalCount: 1, hasMore: false,
            sessions: [{ ...rows[0], hasActiveRun: true, activeRunIds: [] }] };
          if (params.offset === 0) return { count: 1, totalCount: 2, hasMore: true, nextOffset: 1,
            sessions: [rows[0]] };
          assert.equal(params.offset, 1);
          return { count: 1, totalCount: scenario === 'changing-total' ? 3 : 2, hasMore: false, nextOffset: null,
            sessions: [rows[1]] };
        }
        assert.equal(method, 'tools.effective');
        assert.equal(params.agentId, 'forge');
        if (scenario === 'error') throw new Error('fixture-secret');
        const result = preview();
        if (scenario === 'wrong-agent') result.agentId = 'other';
        if (scenario === 'missing-access') delete result.toolAccess;
        if (scenario.startsWith('mcp-')) result.notices = [{ id: scenario, severity: 'info',
          message: 'fixture-secret' }];
        if (scenario === 'exec') {
          result.groups[0].tools[1] = { id: 'exec' };
          result.toolAccess.tools[1] = { id: 'exec', status: 'available', reasons: [] };
        }
        return result;
      },
      stop() {},
    }) });
    assert.equal(health.tools.state, 'unverified', `${scenario} never proves the effective boundary`);
    assert(!JSON.stringify(health).includes('fixture-secret'));
    assert(!JSON.stringify(health).includes('agent:forge:'));
    assert(calls.every(call => ['agents.list', 'sessions.list', 'tools.effective'].includes(call.method)),
      'Preview only uses read-only Gateway methods');
    return { health, calls, errors };
  }
  const normal = await observe('normal');
  assert.match(normal.health.tools.detail, /2 session previews: session_status/);
  assert(!normal.health.tools.detail.includes('exec'), 'Excluded tools are not listed as projected');
  assert.equal(normal.calls.filter(call => call.method === 'tools.effective').length, 2);
  for (const notice of ['mcp-not-yet-connected', 'mcp-not-yet-listed', 'mcp-stale-catalog']) {
    assert.match((await observe(notice)).health.tools.detail, /MCP pending/);
  }
  assert.match((await observe('exec')).health.tools.detail, /exec/);
  assert.match((await observe('empty')).health.tools.detail, /No visible sessions/);
  assert.match((await observe('too-many')).health.tools.detail, /Too many visible sessions/);
  const truncated = await observe('page-limit');
  assert.equal(truncated.health.tools.detail, 'Session preview incomplete');
  assert.equal(truncated.calls.filter(call => call.method === 'sessions.list').length, 3);
  assert(!truncated.calls.some(call => call.method === 'tools.effective'));
  for (const scenario of ['bad-page', 'duplicate', 'bad-activity', 'changing-total',
    'wrong-agent', 'missing-access', 'error']) {
    const result = await observe(scenario);
    assert.equal(result.health.tools.detail, 'Tool preview unavailable');
    assert.deepEqual(result.errors, [{ code: 'forge_tool_preview_unavailable' }]);
  }
  console.log('Forge tool previews remain bounded and unverified passed');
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
  assert.match(html, /Required for Copilot assignment: metadata read; actions, contents, issues and pull requests read\/write/);
  assert.match(html, /Actual token permissions are unverified/);
  const names = ['token', 'tools', 'turn', 'timeout'];
  for (const name of names) {
    const tile = html.match(new RegExp(`<div id="forge-health-${name}"[^>]*>[\\s\\S]*?</div>`))?.[0];
    assert(tile && /data-state="running"/.test(tile) && /<small>Checking<\/small>/.test(tile),
      `${name} initially indicates a pending health read`);
  }
  for (const scenario of ['network', 'http', 'malformed', 'unverified', 'preview', 'ready']) {
    const tiles = Object.fromEntries(names.map(name => {
      const label = { textContent: 'Previous result' };
      return ['forge-health-' + name, { dataset: { state: 'ready' }, title: 'Previous detail',
        querySelector: selector => { assert.equal(selector, 'small'); return label; } }];
    }));
    tiles['int-forge-token-status'] = { textContent: '' };
    let resolveFetch, rejectFetch;
    const pending = new Promise((resolve, reject) => { resolveFetch = resolve; rejectFetch = reject; });
    const warnings = [];
    const context = vm.createContext({
      document: { getElementById: id => tiles[id] }, headers: () => ({}),
      fetch: () => pending, console: { warn: value => warnings.push(value) },
    });
    vm.runInContext(source.slice(start, end), context);
    const refresh = vm.runInContext('refreshForgeHealth()', context);
    for (const name of names) {
      const tile = tiles['forge-health-' + name];
      assert.equal(tile.dataset.state, 'running', 'Pending refresh does not retain stale verification');
      assert.equal(tile.querySelector('small').textContent, 'Checking');
    }
    if (scenario === 'network') rejectFetch(new Error('PRIVATE_NETWORK_ERROR'));
    else resolveFetch({ ok: scenario !== 'http', json: async () => ({
      tokenSource: 'saved',
      health: scenario === 'malformed' ? {} : Object.fromEntries(names.map(name => [name,
        ['unverified', 'preview'].includes(scenario)
          ? { state: 'unverified', label: 'Unverified',
            detail: scenario === 'preview' && name === 'tools'
              ? '2 session previews: session_status; MCP pending' : 'Native policy check unavailable' }
          : { state: 'ready', label: 'Verified', detail: 'Check completed' }])),
    }) });
    await refresh;
    assert.equal(tiles['int-forge-token-status'].textContent,
      ['ready', 'unverified', 'preview'].includes(scenario) ? 'Configured in Admin' : 'Token configuration unavailable');
    for (const name of names) {
      const id = 'forge-health-' + name;
      const tile = tiles[id];
      assert.equal(tile.dataset.state, scenario === 'ready' ? 'ready' : 'unverified');
      const reason = scenario === 'preview' && id === 'forge-health-tools'
        ? '2 session previews: session_status; MCP pending'
        : ['unverified', 'preview'].includes(scenario) ? 'Native policy check unavailable' : 'Health check unavailable';
      assert.equal(tile.querySelector('small').textContent,
        scenario === 'ready' ? 'Verified' : 'Unverified: ' + reason);
      if (scenario !== 'ready') {
        assert.equal(tile.title, reason);
        assert(tile.title.trim().split(/\s+/).length <= 6, 'Unverified reason fits six words');
        assert(tile.querySelector('small').textContent.includes(tile.title),
          'Unavailable reason is visible rather than tooltip-only');
      }
    }
    assert.equal(warnings.length, ['ready', 'unverified', 'preview'].includes(scenario) ? 0 : 1);
    assert(!JSON.stringify(tiles).includes('PRIVATE_NETWORK_ERROR'));
  }
  console.log('Forge health UI pending and failure states passed');
}

tokenAdminChecks().then(readinessChecks).then(deliveryResponseChecks).then(forgeRuntimeIsolationChecks)
  .then(toolPreviewChecks).then(healthUiChecks)
  .catch(error => { console.error(error); process.exitCode = 1; });
