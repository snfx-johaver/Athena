'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { bindClientAbandonment } = require('../lib/clientAbandonment');
const { searchSearxng } = require('../lib/searxngSearch');
const { transcriptionLanguage, allowedTranscriptionLanguages, ttsLanguage } = require('../lib/transcriptionLanguage');
const { initialSiteContent } = require('../lib/initialSiteContent');
const { sanitizeContent } = require('../lib/contentSections');
const { speechLatencyMetadata } = require('../lib/ttsProvider');

const root = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const social = fs.readFileSync(path.join(root, 'social', 'db.js'), 'utf8');

function shippedFunction(source, name, indent = '') {
  const match = source.match(new RegExp(`^${indent}(?:async )?function ${name}\\([^]*?^${indent}\\}`, 'm'));
  assert.ok(match, `Missing shipped function ${name}`);
  return match[0];
}

const llamaConnection = require('../lib/llamaConnection');

function endpointContract(source) {
  const integrations = {};
  const env = {};
  const context = vm.createContext({ readJSON: () => ({ integrations }), process: { env }, applicationEndpoint: llamaConnection.applicationEndpoint });
  const endpoints = [
    ['getLocalAIBase', 'localaiUrl', 'LOCALAI_BASE_URL'],
    ['getConfiguredLocalAIBase', 'localaiUrl', 'LOCALAI_BASE_URL'],
    ['getSttBase', 'sttUrl', 'STT_BASE_URL'],
    ['getCoquiTtsUrl', 'coquiTtsUrl', 'COQUI_TTS_URL'],
    ['getKokoroTtsUrl', 'kokoroTtsUrl', 'KOKORO_TTS_URL'],
    ['getSearxngBase', 'searxngUrl', 'SEARXNG_BASE_URL'],
  ];
  for (const [name, key, envKey] of endpoints) {
    vm.runInContext(shippedFunction(source, name), context);
    assert.equal(context[name](), '', `${name} must not invent an endpoint`);
    env[envKey] = 'http://environment.invalid';
    assert.equal(context[name](), 'http://environment.invalid');
    integrations[key] = 'http://configured.invalid';
    assert.equal(context[name](), 'http://configured.invalid', 'Saved endpoint takes precedence');
    delete integrations[key];
    delete env[envKey];
  }
}

async function databaseEditorContract() {
  const nodes = new Map();
  const byId = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', checked: false });
    return nodes.get(id);
  };
  let settings = { postgres: {} };
  const context = vm.createContext({
    document: { getElementById: byId }, console,
    databaseSettingsLoaded: false, databaseSettingsBusy: false, databaseSettingsDirty: false,
    moduleInstalled: () => false, checkDbStatus() {}, headers: () => ({}),
    fetch: async () => ({ ok: true, json: async () => structuredClone(settings) }),
  });
  vm.runInContext(shippedFunction(fs.readFileSync(path.join(root, 'public', 'js', 'admin.js'), 'utf8'),
    'loadDatabaseSettings', '  '), context);
  await context.loadDatabaseSettings();
  assert.equal(byId('db-pg-database').value, '', 'An absent override must not become a legacy database name');
  assert.equal(byId('db-pg-user').value, '', 'An absent override must not become a legacy role');
  assert.equal(context.databaseSettingsLoaded, true);
  for (const database of ['athena', 'existing_custom_database']) {
    settings = { postgres: { database, user: 'existing_custom_role' } };
    await context.loadDatabaseSettings();
    assert.equal(byId('db-pg-database').value, database);
    assert.equal(byId('db-pg-user').value, 'existing_custom_role');
  }
}

async function main() {
  endpointContract(server);
  await databaseEditorContract();
  const mutant = server.replace(
    "process.env.STT_BASE_URL || ''",
    "process.env.STT_BASE_URL || 'http://personal.invalid'",
  );
  assert.notEqual(mutant, server, 'Endpoint mutation must land');
  assert.throws(() => endpointContract(mutant), /must not invent an endpoint/);
  const architectureSource = fs.readFileSync(path.join(root, 'lib', 'architecture', 'instance.js'), 'utf8');
  const migration = shippedFunction(architectureSource, 'migrateLegacyInstance');
  function migrationContract(source) {
    const context = vm.createContext({ structuredClone });
    vm.runInContext(source, context);
    const migrated = context.migrateLegacyInstance({ system: {}, routing: {}, tabs: [], notes: {} });
    assert.deepEqual(JSON.parse(JSON.stringify(migrated.endpointDefaults)), {}, 'Migration cannot invent endpoints');
  }
  migrationContract(migration);
  const oldMigration = migration.replace('endpointDefaults: {},', "endpointDefaults: { lokiUrl: 'http://personal.invalid' },");
  assert.notEqual(oldMigration, migration, 'Architecture fallback mutation must land');
  assert.throws(() => migrationContract(oldMigration), /Migration cannot invent endpoints/);

  const noNetwork = () => { throw new Error('Unconfigured services must not attempt network access'); };
  assert.deepEqual(await searchSearxng({ baseUrl: '', query: 'fixture', fetchImpl: noNetwork }), {
    ok: false, reason: 'not_configured',
  });
  let requested = '';
  const search = await searchSearxng({
    baseUrl: 'http://search.invalid/', query: 'fixture',
    fetchImpl: async url => { requested = url; return { ok: true, json: async () => ({ results: [] }) }; },
  });
  assert.equal(search.ok, true);
  assert.match(requested, /^http:\/\/search\.invalid\/search\?/);

  const modelContext = vm.createContext({
    getLocalAIBase: () => '', getLocalAIKey: () => '', fetch: noNetwork, AbortSignal,
  });
  vm.runInContext(shippedFunction(server, 'loadLocalChatModels'), modelContext);
  const catalogue = await modelContext.loadLocalChatModels();
  assert.equal(catalogue.reason, 'not_configured');
  assert.equal(catalogue.status, 424);

  for (const [method, route, body, speechMode] of [
    ['post', '/api/admin/integrations/test-localai', {}],
    ['post', '/api/admin/integrations/test-searxng', {}],
    ['get', '/api/ai/models', {}],
    ['post', '/api/ai/search', { query: 'fixture' }],
    ['post', '/api/ai/transcribe', { audio: 'Zml4dHVyZQ==' }],
    ['post', '/api/ai/tts', { input: 'fixture' }],
    ['post', '/api/ai/transcribe', { audio: 'Zml4dHVyZQ==' }, 'openai'],
    ['post', '/api/ai/tts', { input: 'fixture' }, 'openai'],
  ]) {
    const start = server.indexOf(`app.${method}('${route}',`);
    const end = server.indexOf('\n});', start);
    assert.ok(start >= 0 && end > start, 'Missing HTTP route ' + route);
    let handler;
    const context = vm.createContext({
      app: { [method]: (...args) => { handler = args.at(-1); } },
      requireAuth() {}, aiLimiter() {}, transcribeLimiter() {}, ...llamaConnection,
      getLocalAIBase: () => '', getLocalAIKey: () => '', getSearxngBase: () => '',
      getSttBase: () => '', getCoquiTtsUrl: () => '', getKokoroTtsUrl: () => '',
      getSttRoute: () => speechMode || 'local', getTtsRoute: () => speechMode || 'coqui',
      getOpenAIKey: () => '', getFrostEnabled: () => true,
      transcriptionLanguage, allowedTranscriptionLanguages, ttsLanguage, previewText: () => 'fixture',
      AbortController, AbortSignal, bindClientAbandonment, performance, speechLatencyMetadata,
      elevenlabsSpeech: require('../lib/elevenlabsSpeech'),
      azureSpeech: require('../lib/azureSpeech'),
      STT_TIMEOUT_MS: Number(server.match(/^const STT_TIMEOUT_MS = (\d+);/m)?.[1]),
      readJSON: () => ({ integrations: {} }), process: { env: {} }, Buffer,
      fetch: noNetwork, console: { log() {}, error: (...args) => {
        if (route === '/api/ai/transcribe' && args[0] === '[AI] Whisper proxy error:' && args[1] === 'not_configured') return;
        noNetwork();
      } },
      logger: { info: (...args) => {
        if (route === '/api/ai/transcribe' && args[0] === 'voice' && args[1] === 'whisper-request'
            && args[2]?.outcome === 'error' && args[2]?.reason === 'not_configured' && args[2]?.status === 424) return;
        assert.fail(`Unexpected proxy failure log: ${JSON.stringify(args)}`);
      } },
    });
    vm.runInContext(server.slice(start, end + 4), context);
    const request = Object.assign(new EventEmitter(), { body, query: {}, id: 'fixture' });
    const response = Object.assign(new EventEmitter(), {
      statusCode: 200, payload: null,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.payload = payload; return this; },
      setHeader() {},
    });
    if (route === '/api/ai/transcribe' && !speechMode) {
      delete context.allowedTranscriptionLanguages;
      await assert.rejects(handler(request, response),
        /Unexpected proxy failure log/, 'A missing route dependency must fail, not become an unavailable-service result');
      context.allowedTranscriptionLanguages = allowedTranscriptionLanguages;
    }
    await handler(request, response);
    assert.equal(response.statusCode, 424, route + ' must report missing configuration');
    assert.equal(response.payload.reason, 'not_configured');
  }

  for (const name of ['openRealtimeProxy', 'openTranscribeStreamProxy', 'openOpenclawRealtime']) {
    const closed = [];
    const counts = new Map([['fixture', 1]]);
    const context = vm.createContext({
      wss: { handleUpgrade: (_req, _socket, _head, callback) => callback({ close: (...args) => closed.push(args) }) },
      wsConnectionCounts: counts,
      getLocalAIBase: () => '', getSttBase: () => '', getCoquiTtsUrl: () => '',
      getSttRoute: () => 'local',
      readJSON: () => ({ integrations: { openclawEnabled: true } }),
      process: { env: { OPENCLAW_BROWSER_TALK_ENABLED: 'true' } },
      WebSocket: noNetwork,
    });
    vm.runInContext(shippedFunction(server, name, '  '), context);
    context[name]({}, {}, {}, new URL('http://fixture.invalid/'), 'fixture');
    assert.equal(closed.length, 1);
    assert.equal(closed[0][0], 1013);
    assert.match(closed[0][1], /not configured/);
    assert.equal(counts.get('fixture'), 0, 'Unavailable stream releases its connection slot');
  }

  let content;
  const writes = [];
  const initContext = vm.createContext({
    fs: { existsSync: () => true }, DATA_DIR: 'fixture',
    process: { env: {} }, initialSiteContent,
    readJSON: () => content,
    writeJSON: (name, value) => { writes.push(name); content = value; },
    migrateInfraLinksIntoContent: () => {},
    dal: new Proxy({}, { get: () => { throw new Error('Initialization must not create published posts'); } }),
  });
  vm.runInContext(shippedFunction(server, 'initData'), initContext);
  await initContext.initData();
  assert.deepEqual(writes, ['content.json']);
  assert.match(content.hero.mainTitle, /Athena/);
  assert.deepEqual(sanitizeContent(content).errors, []);
  assert.deepEqual(sanitizeContent(content).content, content, 'The real editor schema must retain every starter field');
  assert.deepEqual(content.sections.filter(section => section.visible).map(section => section.template),
    ['about', 'text'], 'Fresh installations must actually show editable starter sections');
  assert.ok(content.sections.filter(section => section.visible).every(section =>
    section.body.trim() && /sample|Customize/.test(section.body)));
  const contact = content.sections.find(section => section.id === 'contact');
  assert.equal(contact.visible, false, 'Contact stays hidden until configured');
  assert.equal(contact.email, '');
  assert.deepEqual(contact.socials, []);
  assert.doesNotMatch(JSON.stringify(content), /snfx|https?:\/\/|@/i);
  const edited = initialSiteContent();
  edited.hero.mainTitle = '<p>SNFX</p>';
  edited.sections[0].body = '<p>My own introduction</p>';
  const saved = sanitizeContent(edited);
  assert.deepEqual(saved.errors, []);
  assert.deepEqual(saved.content, edited);
  for (const existing of [
    { heroTitle: 'Installed title', contact: { email: 'owner@fixture.invalid' } },
    saved.content,
    { hero: { mainTitle: 'Intentionally empty site' }, sections: [] },
  ]) {
    const before = JSON.stringify(existing);
    content = existing;
    await initContext.initData();
    assert.equal(content, existing, 'Existing content is never overwritten');
    assert.equal(JSON.stringify(content), before);
    assert.equal(writes.length, 1);
    initContext.process.env.ATHENA_INSTANCE_MODE = 'clean';
    await initContext.initData();
    assert.equal(content, existing, 'Clean-instance restarts must not reseed content either');
    assert.equal(writes.length, 1);
    delete initContext.process.env.ATHENA_INSTANCE_MODE;
  }
  initContext.process.env.ATHENA_INSTANCE_MODE = 'clean';
  content = null;
  await assert.rejects(initContext.initData(), /missing or invalid/);
  assert.equal(writes.length, 1, 'A missing clean-instance state is not silently reset');

  function socialPool(env, opts) {
    let config;
    const context = vm.createContext({
      pool: null, process: { env },
      Pool: class { constructor(value) { config = value; } on() {} },
    });
    vm.runInContext(shippedFunction(social, 'getPool'), context);
    context.getPool(opts);
    return config;
  }
  const generic = socialPool({});
  assert.equal(generic.host, 'localhost');
  assert.equal(generic.port, 5432);
  assert.equal(generic.database, 'snfx');
  assert.equal(generic.user, 'snfx');
  assert.equal(socialPool({ PG_HOST: 'database.fixture', PG_PORT: '5544' }).host, 'database.fixture');
  const configured = socialPool({ PG_HOST: 'environment.fixture' }, { host: 'saved.fixture', port: 5555 });
  assert.equal(configured.host, 'saved.fixture');
  assert.equal(configured.port, 5555);
  console.log('Installation defaults: endpoint precedence, no-network unavailable states, generic content, disk/DB preservation and planted fallback control passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
