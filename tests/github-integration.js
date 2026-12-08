'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomBytes } = require('node:crypto');
const { createInstanceSettingsPersistence } = require('../lib/instanceSettingsPersistence');
const { githubChange, applyGithubConfiguration, testGithubAccess } = require('../lib/githubIntegration');
const { encrypt, decrypt, isEncrypted } = require('../social/crypto');
const root = path.join(__dirname, '..');

function repository() {
  const rows = new Map();
  let fail = false;
  let lostResponse = false;
  return {
    failNext() { fail = true; },
    loseNextResponse() { lostResponse = true; },
    async ensureSchema() {},
    async get(scope, key) { return structuredClone(rows.get(`${scope}/${key}`)); },
    async setManyIfAbsent(entries) {
      return this.setMany(entries.map(entry => ({ ...entry,
        value: rows.get(`${entry.scope}/${entry.key}`) ?? entry.value })));
    },
    async setMany(entries) {
      if (fail) { fail = false; throw new Error('fixture-private-failure'); }
      entries.forEach(entry => rows.set(`${entry.scope}/${entry.key}`, structuredClone(entry.value)));
      if (lostResponse) { lostResponse = false; throw Error('fixture-lost-response'); }
      return structuredClone(entries);
    },
  };
}

async function persistenceChecks() {
  const repo = repository();
  const persistence = createInstanceSettingsPersistence({ repository: repo, crypto: { encrypt, decrypt, isEncrypted } });
  const widget = randomBytes(32).toString('hex'), forge = randomBytes(32).toString('hex');
  const env = { GITHUB_WIDGET_TOKEN: 'fixture-widget-environment', FORGE_GITHUB_TOKEN: 'fixture-forge-environment' };
  await persistence.initialize({ legacyPresent: true, legacySettings: {
    integrations: { forgeRepositories: [{ repository: 'owner/repo', domain: 'Private' }], forgeDefaultRepository: 'owner/repo' },
    frostWidgets: { githubTokenEncrypted: encrypt(widget), githubRepository: 'owner/repo' },
  } });
  await persistence.writeForgeGithubToken(forge, 'admin');
  const staleSettings = persistence.read();
  const initial = persistence.githubStatus(env);
  assert.equal(initial.selected, false);
  assert.equal(initial.conflict, true);
  assert.equal(initial.candidates.length, 4);
  assert(!JSON.stringify(initial).includes(widget));
  assert.equal(persistence.readGithubCredential('widget', env).token, widget);
  assert.equal(persistence.readForgeGithubToken(env).token, forge, 'presence never silently broadens authority');

  assert.throws(() => persistence.writeGithubIntegration({ revision: initial.revision,
    source: 'widget', token: 'fixture-other' }, 'admin', env), /one credential action/);
  assert.throws(() => githubChange({ revision: initial.revision, token: 'a\nb' }), /valid GitHub/);
  assert.throws(() => githubChange({ revision: initial.revision, token: {} }), /Invalid/);
  assert.throws(() => applyGithubConfiguration(staleSettings, { repositories: [], defaultRepository: 'owner/repo' }), /scope/);
  assert.throws(() => applyGithubConfiguration(staleSettings, { repositories: [] }), /scope/);
  assert.throws(() => applyGithubConfiguration(staleSettings, { widgetRepository: 'owner/..' }), /owner\/repo/);
  await assert.rejects(persistence.writeGithubIntegration({ revision: initial.revision,
    source: 'unknown' }, 'admin', env), /unavailable/);
  repo.failNext();
  await assert.rejects(persistence.writeGithubIntegration({ revision: initial.revision,
    source: 'widget' }, 'admin', env), /fixture-private-failure/);
  assert.equal(persistence.githubStatus(env).selected, false, 'failed transaction does not change runtime');
  await assert.rejects(persistence.writeGithubIntegration({ revision: initial.revision,
    source: 'widget' }, 'admin', env), /changed/, 'uncertain writes block mutation until database re-read');
  await persistence.refreshGithubIntegration(env);
  const shared = await persistence.writeGithubIntegration({ revision: initial.revision, source: 'widget',
    repositories: [{ repository: 'team/project', domain: 'Work' }], defaultRepository: 'team/project',
    widgetRepository: '' }, 'admin', env);
  assert.equal(shared.configured, true);
  for (const purpose of ['widget', 'forge']) assert.equal(persistence.readGithubCredential(purpose, env).token, widget);
  assert.equal(shared.widgetRepository, '', 'empty repository disables the environment fallback');
  assert.equal(decrypt((await repo.get('secrets', 'integrations')).forgeGithubToken), forge,
    'conflicting legacy credential is retained, inactive, until explicitly removed');
  const persisted = await repo.get('system', 'settings');
  assert(!JSON.stringify(persisted).includes(widget));
  assert(!JSON.stringify(persisted).includes(forge));
  assert.equal(persistence.read().integrations.githubToken, undefined);
  assert.equal(persistence.read().integrations.forgeGithubToken, undefined);
  await assert.rejects(persistence.writeGithubIntegration({ revision: initial.revision, clear: true }, 'admin', env), /changed/);
  const keep = await persistence.writeGithubIntegration({ revision: shared.revision, token: '••••' }, 'admin', env);
  assert.equal(persistence.readGithubCredential().token, widget);
  await persistence.write(staleSettings);
  assert.equal(persistence.githubStatus(env).defaultRepository, 'team/project', 'unrelated stale save cannot change repository scope');

  const removed = await persistence.writeGithubIntegration({ revision: keep.revision, clear: true }, 'admin', env);
  await persistence.write(staleSettings);
  assert.equal(removed.source, 'cleared');
  for (const purpose of ['widget', 'forge']) assert.equal(persistence.readGithubCredential(purpose, env).token, '');
  const storedSecrets = await repo.get('secrets', 'integrations');
  assert.equal(storedSecrets.githubToken, '');
  assert.equal(storedSecrets.forgeGithubToken, undefined);
  assert.equal(storedSecrets.frostWidgets_githubToken, undefined);
  assert.equal((await repo.get('system', 'settings')).frostWidgets.githubTokenEncrypted, undefined);
  const restarted = createInstanceSettingsPersistence({ repository: repo, crypto: { encrypt, decrypt, isEncrypted } });
  await restarted.initialize({ legacyPresent: true, legacySettings: staleSettings });
  assert.equal(restarted.readGithubCredential('forge', env).token, '');
  const next = restarted.githubStatus(env);
  await restarted.writeGithubIntegration({ revision: next.revision, source: 'forge-environment' }, 'admin', env);
  assert.equal(restarted.readGithubCredential('widget', env).token, env.FORGE_GITHUB_TOKEN);
  const broken = createInstanceSettingsPersistence({ repository: repo, crypto: { encrypt, isEncrypted, decrypt: () => '' } });
  await broken.initialize();
  assert.equal(broken.githubStatus(env).source, 'unavailable');
  assert.equal(broken.readGithubCredential('forge', env).token, '', 'unreadable selected credential cannot fall back');
  const current = restarted.githubStatus(env);
  await restarted.writeGithubIntegration({ revision: current.revision, token: 'fixture-replacement' }, 'admin', env);
  assert.equal(restarted.readGithubCredential('forge', env).token, 'fixture-replacement');
  repo.loseNextResponse();
  await assert.rejects(restarted.writeGithubIntegration({
    revision: restarted.githubStatus(env).revision, token: 'fixture-committed',
  }, 'admin', env), /lost-response/);
  assert.equal(restarted.readGithubCredential('forge', env).source, 'unavailable');
  await assert.rejects(restarted.write(staleSettings), /Reload GitHub settings/);
  await restarted.refreshGithubIntegration(env);
  assert.equal(restarted.readGithubCredential('forge', env).token, 'fixture-committed',
    'reload reconciles a committed write whose response was lost instead of overwriting it');
  console.log('GitHub encrypted selection, conflicts, atomicity, removal, restart and stale-save controls passed');
}

async function accessChecks() {
  const calls = [];
  const configuration = { repositories: [{ repository: 'owner/repo', domain: 'Private' }], widgetRepository: 'owner/repo' };
  const result = await testGithubAccess({ token: 'fixture-token', configuration, fetchImpl: async (url, options) => {
    calls.push(url);
    assert.equal(options.method, undefined, 'probe never writes');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer fixture-token');
    return { ok: true, json: async () => url.endsWith('/user') ? { id: 1, login: 'fixture' } : { full_name: 'owner/repo' } };
  } });
  assert.deepEqual(calls, ['https://api.github.com/user', 'https://api.github.com/repos/owner/repo']);
  assert.equal(result.state, 'unverified', 'read access cannot prove write permissions');
  assert.match(result.detail, /Write, Actions and Copilot assignment permissions remain unverified/);
  for (const response of [
    { ok: false }, { ok: true, json: async () => ({}) }, { ok: true, json: async () => { throw Error('fixture-token'); } },
  ]) {
    const failed = await testGithubAccess({ token: 'fixture-token', configuration, fetchImpl: async () => response });
    assert.equal(failed.state, 'failed');
    assert(!JSON.stringify(failed).includes('fixture-token'));
  }
  const missing = await testGithubAccess({ token: '', configuration, fetchImpl: () => assert.fail('No credential must not issue requests') });
  assert.equal(missing.state, 'failed');
  for (const [status, label] of [[401, 'Authentication failed'], [404, 'Repository unavailable'],
    [429, 'Rate limited'], [503, 'GitHub unavailable']]) {
    const failed = await testGithubAccess({ token: 'fixture-token', configuration,
      fetchImpl: async () => ({ ok: false, status }) });
    assert.equal(failed.label, label);
  }
  const invalid = await testGithubAccess({ token: 'fixture-token', configuration: {
    repositories: [{ repository: 'owner/..', domain: 'Private' }],
  }, fetchImpl: () => assert.fail('Invalid scopes must fail before network access') });
  assert.equal(invalid.label, 'Invalid scope');
  console.log('GitHub bounded read-only access evidence and redaction controls passed');
}

async function routeChecks() {
  const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const start = source.indexOf("app.get('/api/admin/github'");
  const end = source.indexOf("app.get('/api/admin/forge/health'", start);
  assert(start > 0 && end > start);
  const routes = new Map(), logs = [];
  const auth = () => {}, admin = () => {}, csrf = () => {};
  const safe = { revision: 'fixture-revision', selected: true, configured: true };
  const context = {
    app: Object.fromEntries(['get', 'put', 'post'].map(verb => [verb, (url, ...handlers) => {
      const expected = verb === 'get' ? [auth, admin] : [auth, admin, csrf];
      assert.deepEqual(handlers.slice(0, -1), expected, 'GitHub settings require administrator and mutation CSRF guards');
      routes.set(`${verb}:${url}`, handlers.at(-1));
    }])),
    requireAuth: auth, moduleAdministrator: admin, verifyCsrf: csrf,
    instanceSettingsPersistence: {
      githubStatus: () => safe,
      refreshGithubIntegration: async () => safe,
      readGithubCredential: () => ({ token: 'fixture-token' }),
      async writeGithubIntegration(body) {
        if (body.fail) throw Error('fixture-token');
        if (body.stale) throw Object.assign(Error('Reload before saving.'), { status: 409 });
        return safe;
      },
    },
    testGithubAccess: async () => ({ state: 'unverified', label: 'Read access confirmed', detail: 'No writes performed.' }),
    dal: { audit: { log: (...args) => logs.push(args) } }, logger: { error: (...args) => logs.push(args) },
  };
  vm.runInNewContext(source.slice(start, end), context);
  async function invoke(verb, url, body = {}) {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; },
      setHeader() {}, json(value) { this.value = value; return this; } };
    await routes.get(`${verb}:${url}`)({ body, session: { username: 'admin' } }, res);
    assert(!JSON.stringify(res.value).includes('fixture-token'));
    return res;
  }
  assert.equal((await invoke('get', '/api/admin/github')).statusCode, 200);
  assert.equal((await invoke('put', '/api/admin/github', { fail: true })).statusCode, 503);
  assert.equal((await invoke('put', '/api/admin/github', { stale: true })).statusCode, 409);
  assert.equal((await invoke('put', '/api/admin/github')).statusCode, 200);
  assert.equal((await invoke('post', '/api/admin/github/test')).statusCode, 200);
  safe.selected = false;
  assert.equal((await invoke('post', '/api/admin/github/test')).statusCode, 409);
  assert(!JSON.stringify(logs).includes('fixture-token'));
  assert.equal((source.match(/process\.env\.GITHUB_WIDGET_TOKEN/g) || []).length, 0,
    'server consumers must use the shared resolver, never bypass explicit removal');
  assert.match(source, /resolveForgeToken: \(\) => instanceSettingsPersistence\.readForgeGithubToken\(\)\.token/);
  console.log('GitHub administrator, CSRF, disconnected and redacted failure routes passed');
}

async function uiChecks() {
  const source = fs.readFileSync(path.join(root, 'public', 'js', 'githubAdmin.js'), 'utf8');
  const nodes = new Map();
  function node() {
    return { value: '', checked: false, disabled: true, dataset: {}, options: [], textContent: '', handlers: {},
      querySelector() { return this.small ||= { textContent: '' }; },
      addEventListener(event, handler) { this.handlers[event] = handler; },
      replaceChildren(...options) { this.options = options; this.value = options[0]?.value || ''; },
      add(option) { this.options.push(option); } };
  }
  const ids = [...source.matchAll(/field\('([^']+)'\)/g)].map(match => match[1]);
  for (const id of [...ids, 'credential-state', 'access-state', 'repositories', 'default', 'widget-repository']) nodes.set(id, node());
  const snapshot = { revision: 'fixture-revision', selected: false, configured: false, source: 'legacy',
    conflict: true, candidates: [{ id: 'widget', label: 'Saved widget token', state: 'available' }],
    repositories: [], defaultRepository: '', widgetRepository: '' };
  let failSave = false;
  const requests = [];
  const context = {
    Option: function(text, value) { this.text = text; this.value = value; },
    window: { confirm: () => true },
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (options.method === 'PUT') {
        if (failSave) throw Error('private-error');
        snapshot.selected = true;
        snapshot.configured = true;
        snapshot.source = 'saved';
      }
      return { ok: true, json: async () => structuredClone(snapshot) };
    },
  };
  vm.createContext(context);
  vm.runInContext(source.replace('export async function', 'async function'), context);
  await context.mountGithubAdmin({ querySelector: selector => nodes.get(selector.slice(8)) },
    { headers: async () => ({}), initHelp() {} });
  assert.match(nodes.get('selection-notice').textContent, /Different credentials/);
  assert.equal(nodes.get('test').disabled, true, 'legacy presence is not a shared connection');
  nodes.get('source').value = 'widget';
  await nodes.get('save').handlers.click();
  assert.equal(JSON.parse(requests.at(-1).options.body).source, 'widget');
  assert.equal(nodes.get('token').value, '');
  assert.equal(nodes.get('test').disabled, false);
  nodes.get('token').value = 'fixture-token';
  nodes.get('token').handlers.input();
  assert.equal(nodes.get('test').disabled, true, 'unsaved changes invalidate access evidence');
  failSave = true;
  await nodes.get('save').handlers.click();
  assert.equal(nodes.get('token').value, '', 'secret cleared even on uncertain save');
  assert.equal(nodes.get('save').disabled, true, 'uncertain save requires fresh read');
  assert.equal(nodes.get('reload').disabled, false);
  assert(!nodes.get('status').textContent.includes('private-error'));
  console.log('GitHub UI explicit selection, secret clearing, stale evidence and uncertain-save controls passed');
}

(async () => {
  await persistenceChecks();
  await accessChecks();
  await routeChecks();
  await uiChecks();
})().catch(error => { console.error(error); process.exitCode = 1; });
