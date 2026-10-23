'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const express = require('express');
const { presentationCatalog, createFrostPresentationRouter } = require('../lib/frostPresentation');
const { createKeeperRouter } = require('../lib/keeperRouter');
const { createKeeperNativeRouter } = require('../lib/keeperNativeRouter');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { createKeeperExtensions } = require('../lib/keeperExtensions');
const { CATALOG, normalizeEnabled: normalizeWidgetIds } = require('../lib/widgetCatalog');
const { resolveWeatherConfig } = require('../lib/weather');
const coordinator = require('../public/js/frost/widgetCoordinator');

async function main() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  function serverFunction(name) {
    const match = source.match(new RegExp(`^function ${name}\\([^]*?^}`, 'm'));
    assert.ok(match, `Execute the shipped ${name} function`);
    return match[0];
  }
  let settings = { frostWidgets: { enabled: ['clock', 'weather'] }, integrations: { weatherEnabled: false } };
  const effectiveWidgets = vm.runInNewContext(`${serverFunction('frostEnabledWidgetIds')}; frostEnabledWidgetIds`, {
    readJSON: () => settings, normalizeSettingsStore: value => ({ settings: value }),
    defaultIntegrations: () => ({ weatherEnabled: true }), normalizeWidgetIds, resolveWeatherConfig,
  });
  assert.deepEqual(Array.from(effectiveWidgets()), ['clock']);
  settings.integrations.weatherEnabled = true;
  assert.deepEqual(Array.from(effectiveWidgets()), ['clock', 'weather']);
  settings.frostWidgets.enabled = ['clock'];
  assert.deepEqual(Array.from(effectiveWidgets()), ['clock']);
  const widgetRouteStart = source.indexOf("app.get('/api/frost/widgets',");
  assert.ok(widgetRouteStart > 0);
  assert.match(source.slice(widgetRouteStart, widgetRouteStart + 400), /const enabled = frostEnabledWidgetIds\(settings\)/);

  const pool = { query: async () => { throw new Error('Unexpected fixture database call'); } };
  let embeddingSettings = { embeddings: { enabled: false, model: 'fixture-model', dimensions: 3 } };
  const embeddingConfig = vm.runInNewContext(`${serverFunction('getKeeperEmbeddingConfig')}; getKeeperEmbeddingConfig`, {
    loadSocialSettings: () => embeddingSettings, dal: { getPool: () => pool },
    getConfiguredLocalAIBase: () => '', getLocalAIKey: () => 'fixture-key',
    siteEmbeddings: { resolveConfig: value => value },
  });
  assert.equal(embeddingConfig(), null, 'Disabled embedding integration stays disabled');
  embeddingSettings.embeddings.enabled = true;
  assert.equal(embeddingConfig().baseUrl, '', 'An unconfigured provider must not inherit the site proxy fallback URL');
  assert.equal(embeddingConfig().embeddingModel, 'fixture-model');
  assert.equal(embeddingConfig().embeddingDimensions, 3);
  assert.equal(embeddingConfig().db, pool);

  const mountStart = source.indexOf("if (process.env.SNFX_NATIVE_AGENT_MODE_ENABLED === 'true') {");
  const mountEnd = source.indexOf("\napp.use('/api/frost', frostInteractiveAuth", mountStart);
  assert.ok(mountStart > 0 && mountEnd > mountStart, 'Native service mounts precede interactive Frost authentication');
  const mounts = source.slice(mountStart, mountEnd);
  for (const flag of [undefined, 'false', 'TRUE', true]) {
    let mounted = 0;
    vm.runInNewContext(mounts, {
      process: { env: { SNFX_NATIVE_AGENT_MODE_ENABLED: flag } }, app: { use: () => { mounted++; } },
    });
    assert.equal(mounted, 0, 'Only the exact native opt-in exposes new routes');
  }

  const catalog = presentationCatalog(['clock', 'browser-tasks', 'curator-galaxy', 'agent-grid']);
  assert.deepEqual(catalog.catalog.map(widget => widget.id), CATALOG.map(widget => widget.id));
  assert.equal(catalog.catalog.find(widget => widget.id === 'weather').enabled, false);
  assert.equal(catalog.widgetPresentation.resetsLayout, false);
  assert.ok(catalog.boards.personas.includes('hub') && catalog.boards.personas.includes('grid'));
  assert.throws(() => presentationCatalog(), /Effective enabled/);
  assert.throws(() => createFrostPresentationRouter({}), /service authentication/);
  const frost = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js'), 'utf8');
  const start = frost.indexOf('    function presentNativeWidget(action) {');
  const end = frost.indexOf("\n    window.addEventListener('frost:native-presentation'", start);
  assert.ok(start > 0 && end > start, 'Execute the nonempty shipped native widget handler');
  let rendered = 0;
  const notice = { textContent: '' };
  const browser = vm.createContext({
    Set, globalThis: { FrostWidgetPresentation: coordinator },
    modes: { mode: 'command-center' }, widgetPreferencesReady: true, catalogLoaded: true, catalogError: '',
    catalog: catalog.catalog, enabledWidgetIds: new Set(['clock', 'browser-tasks', 'curator-galaxy', 'agent-grid']),
    presentWidgetAction: () => { rendered++; return { label: 'Existing widget' }; },
    contextNotice: notice, setStatus: message => { notice.textContent = message; },
  });
  vm.runInContext(frost.slice(start, end), browser);
  const action = { type: 'widget.present', version: 1, requestId: 'request-1', taskId: 'task-1',
    runId: 'run-1', widgetId: 'browser-tasks', behavior: ['open'], reason: 'runtime-request',
    source: 'openclaw', ttlMs: 10000 };
  assert.equal(browser.presentNativeWidget(action).mode, 'active');
  assert.equal(rendered, 1, 'Native requests use the existing presenter even with legacy rollout flags absent');
  assert.equal(browser.presentNativeWidget({ ...action, widgetId: 'weather' }).ok, false);
  assert.match(notice.textContent, /Widget was not displayed.*disabled/);
  assert.equal(browser.presentNativeWidget({ ...action, html: '<div>not a widget</div>' }).ok, false);
  assert.equal(browser.presentNativeWidget({ ...action, source: 'model-text' }).ok, false);
  browser.widgetPreferencesReady = false;
  assert.equal(browser.presentNativeWidget(action).ok, false);
  browser.widgetPreferencesReady = true;
  browser.modes.mode = 'classic';
  assert.equal(browser.presentNativeWidget(action).ok, false);
  assert.equal(rendered, 1);
  assert.match(notice.textContent, /Open the command centre/);
  const transcriptStart = frost.indexOf('    onTranscript: (text) => {');
  const transcriptEnd = frost.indexOf('\n\n    onResponseStart:', transcriptStart);
  assert.ok(transcriptStart > 0 && transcriptEnd > transcriptStart);
  const transcript = frost.slice(transcriptStart + '    onTranscript: '.length, transcriptEnd).trim().replace(/,$/, '');
  const dispatched = [];
  const voiceWindow = {
    SNFXNativeAgentModeEnabled: true, SNFXFrostChatRouteSelection: { mode: 'agent', provider: 'openclaw' },
    dispatchEvent: event => dispatched.push(event),
  };
  const onTranscript = vm.runInNewContext(`(${transcript})`, {
    window: voiceWindow, appendMessageToChat: () => {}, panel: {},
    voiceHistoryClearGeneration: 0, parseWidgetCommand: () => null,
    CustomEvent: class { constructor(type) { this.type = type; } },
  });
  onTranscript('show the browser task widget');
  assert.equal(dispatched.length, 0, 'Native voice intent must reach main, not local widget intent interception');
  voiceWindow.SNFXFrostChatRouteSelection.mode = 'direct';
  onTranscript('show the browser task widget');
  assert.equal(dispatched.length, 1, 'Direct voice preserves contextual widget handling');
  voiceWindow.SNFXFrostChatRouteSelection.mode = 'agent';
  voiceWindow.SNFXNativeAgentModeEnabled = false;
  onTranscript('show the browser task widget');
  assert.equal(dispatched.length, 2, 'Default-off preserves the existing voice path');
  const routeStart = frost.indexOf('  function stopLegacyTalkForNativeRoute(event) {');
  const routeEnd = frost.indexOf("\n  window.addEventListener('snfx-frost-route'", routeStart);
  assert.ok(routeStart > 0 && routeEnd > routeStart);
  let ended = 0;
  const voiceController = { realtimeWs: {}, endRealtimeSession: () => { ended++; } };
  const routeContext = vm.createContext({ window: voiceWindow, voiceController });
  vm.runInContext(frost.slice(routeStart, routeEnd), routeContext);
  const nativeRoute = { detail: { mode: 'agent', provider: 'openclaw' } };
  routeContext.stopLegacyTalkForNativeRoute(nativeRoute);
  assert.equal(ended, 0, 'Default-off does not close legacy Talk');
  voiceWindow.SNFXNativeAgentModeEnabled = true;
  routeContext.stopLegacyTalkForNativeRoute({ detail: { mode: 'direct', provider: 'openclaw' } });
  assert.equal(ended, 0);
  routeContext.stopLegacyTalkForNativeRoute(nativeRoute);
  assert.equal(ended, 1, 'Switching to the native path closes an existing legacy Talk socket');
  voiceController.realtimeWs = null;
  routeContext.stopLegacyTalkForNativeRoute(nativeRoute);
  assert.equal(ended, 1);
  const app = express();
  const token = 'presentation-fixture-token'.padEnd(40, 'x');
  const readToken = 'openclaw-read-fixture-token'.padEnd(40, 'x');
  const scoutToken = 'scout-read-fixture-token'.padEnd(40, 'x');
  let reads = 0;
  const fixtureProcess = { env: {
    SNFX_NATIVE_AGENT_MODE_ENABLED: 'true', FROST_INGEST_TOKEN: token,
    FROST_OPENCLAW_KNOWLEDGE_READ_TOKEN: readToken, FROST_SCOUT_KNOWLEDGE_READ_TOKEN: scoutToken,
  } };
  const requireToken = vm.runInNewContext(
    `${serverFunction('frostIngestToken')}\n${serverFunction('requireFrostToken')}\nrequireFrostToken`, {
      process: fixtureProcess, Buffer, crypto: require('node:crypto'), logger: { security() {} },
    });
  const readAuth = vm.runInNewContext(
    `${serverFunction('frostKnowledgeToken')}\n${serverFunction('requireFrostKnowledgeAccess')}\nrequireFrostKnowledgeAccess`, {
      process: fixtureProcess, Buffer, crypto: require('node:crypto'), logger: { security() {} },
      sharedKnowledge: require('../lib/sharedKnowledge'),
    });
  const nativeParser = "app.use('/api/frost/keeper-native', express.json({ limit: '16kb' }));";
  assert.ok(source.indexOf(nativeParser) > 0
    && source.indexOf(nativeParser) < source.indexOf("app.use(express.json({ limit: '5mb' }))"),
  'The 16KB parser must precede the general parser, not silently accept its already-parsed body');
  vm.runInNewContext(nativeParser, { app, express });
  app.use(express.json({ limit: '5mb' }));
  vm.runInNewContext(mounts, {
    process: fixtureProcess, app, createFrostPresentationRouter, createKeeperRouter,
    createKeeperNativeRouter, createKeeperRepository, createKeeperExtensions,
    requireFrostKnowledgeAccess: readAuth,
    requireFrostToken: requireToken, frostIngestLimiter: (_req, _res, next) => next(),
    frostEnabledWidgetIds: () => { reads++; return ['clock', 'browser-tasks', 'curator-galaxy', 'agent-grid']; },
    dal: { getPool: () => pool }, getKeeperEmbeddingConfig: embeddingConfig,
    requireAuth: (_req, res) => res.status(401).json({ error: 'Session required' }),
    verifyCsrfUnsafe: () => { throw new Error('Unauthenticated Keeper request reached CSRF middleware'); },
  });
  app.use('/api/frost', (_req, res) => res.status(418).json({ error: 'Interactive authentication control' }));
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.type || error.message }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  try {
    const endpoint = `http://127.0.0.1:${server.address().port}/api/frost/presentation/catalog`;
    assert.equal((await fetch(endpoint, { method: 'POST' })).status, 401);
    assert.equal(reads, 0, 'Authentication must run before private catalog reads');
    assert.equal((await fetch(endpoint)).status, 418, 'GET falls through to interactive authentication, not a public catalog');
    assert.equal((await fetch(endpoint, {
      method: 'POST', headers: { authorization: `Bearer ${token}wrong` },
    })).status, 401);
    assert.equal((await fetch(endpoint.replace('/presentation/catalog', '/keeper/status'), {
      headers: { authorization: `Bearer ${token}` },
    })).status, 401, 'The ingest token is not a Keeper owner credential');
    const nativeEndpoint = endpoint.replace('/presentation/catalog', '/keeper-native/ontology');
    assert.equal((await fetch(nativeEndpoint, {
      headers: { authorization: `Bearer ${token}` },
    })).status, 401, 'The native bridge cannot use the broad ingest token');
    assert.equal((await fetch(nativeEndpoint, {
      headers: { authorization: `Bearer ${scoutToken}` },
    })).status, 403, 'Real service middleware must identify OpenClaw, not Scout');
    const unbound = await fetch(nativeEndpoint, { headers: { authorization: `Bearer ${readToken}` } });
    assert.equal(unbound.status, 403, 'A valid native service token alone cannot borrow an owner');
    assert.match(unbound.headers.get('cache-control'), /private.*no-store/);
    assert.match(unbound.headers.get('vary'), /Authorization/);
    assert.equal((await fetch(nativeEndpoint.replace('/ontology', '/semantic/search'), {
      method: 'POST', headers: { authorization: `Bearer ${readToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'x'.repeat(16 * 1024) }),
    })).status, 413, 'The real mounted native path enforces 16KB despite the general 5MB parser');
    const response = await fetch(endpoint, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.deepEqual(await response.json(), catalog);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  const { registerPresentationTools } = await import(pathToFileURL(path.join(__dirname, '..',
    'integrations', 'openclaw', 'snfx-board-publisher', 'presentation.mjs')).href);
  let fixture = catalog;
  let receipt;
  const requests = [];
  const actor = { agentId: 'main', sessionKey: 'agent:main:fixture', runId: 'run-fixture', assertInvocationCurrent() {} };
  function tools(options = {}, context = actor) {
    const registered = {};
    registerPresentationTools({ registerTool: registration => {
      const tool = registration.create ? registration.create(context) : registration;
      registered[tool.name] = tool;
    } }, {
      endpoint: 'https://snfx.invalid/api/frost/boards', token, timeoutMs: 1000,
      fetchImpl: async (url, options) => {
        requests.push({ url: String(url), ...options });
        if (url.pathname.endsWith('/catalog')) {
          return { ok: true, json: async () => fixture };
        }
        const board = JSON.parse(options.body).boards[0];
        return { ok: true, json: async () => receipt || {
          accepted: 1, rejected: 0, results: [{ slug: board.slug, agent_key: board.agent_key, visibility: 'private', action: 'created' }],
        } };
      }, ...options,
    });
    return registered;
  }
  const registered = tools();
  assert.equal(Object.keys(registered).length, 3);
  const Ajv = require('ajv');
  const validatePublication = new Ajv({
    strict: false, formats: { 'date-time': true, date: true },
  }).compile(registered.presentation_publish_board.parameters);
  const registerBoard = { persona: 'keeper', boardId: 'boundaries-policies',
    title: 'Boundries and policies', summary: 'Current register',
    body_md: 'Area | Current rule | Everyday impact | Origin | Last checked',
    executive: { schema_version: 1, items: [], as_of: '2026-10-23T06:00:00Z',
      source_sections: [{ id: 'runtime', label: 'Runtime', source: 'Live configuration',
        state: 'available', detail: 'Current native settings', observed_at: '2026-10-23T06:00:00Z' }] } };
  assert.equal(validatePublication(registerBoard), true, JSON.stringify(validatePublication.errors));
  for (const mutate of [
    executive => { delete executive.schema_version; executive.version = 1; },
    executive => { delete executive.source_sections[0].label; executive.source_sections[0].title = 'Runtime'; },
    executive => { executive.source_sections[0].state = 'ok'; },
    executive => { executive.items = [{ id: 'x', type: 'issue', title: 'Check', status: 'ok' }]; },
    executive => { executive.items = [{ id: 'x', type: 'issue', title: 'Check', origin: 'operator' }]; },
    executive => { executive.items = [{ id: 'x', type: 'issue', title: 'Check', action_id: 'execute' }]; },
  ]) {
    const invalid = structuredClone(registerBoard);
    mutate(invalid.executive);
    assert.equal(validatePublication(invalid), false, 'Reject the invalid shape before a model invokes the tool');
  }
  const invoke = (name, params) => registered[name].execute('tool-fixture', params);
  assert.deepEqual((await invoke('presentation_catalog', {})).details, catalog);
  for (const widgetId of ['clock', 'browser-tasks', 'curator-galaxy', 'agent-grid']) {
    const shown = await invoke('presentation_present_widget', { widgetId, behavior: ['open', 'highlight'] });
    assert.equal(shown.details.status, 'requested', 'Never claim the browser rendered');
    assert.equal(shown.details.presentation.type, 'widget.present');
    assert.equal(shown.details.presentation.version, 1);
    assert.equal(shown.details.presentation.widgetId, widgetId);
  }
  await assert.rejects(invoke('presentation_present_widget', { widgetId: 'weather', behavior: ['open'] }), /disabled/);
  await assert.rejects(invoke('presentation_present_widget', { widgetId: 'invented', behavior: ['open'] }), /Unknown/);
  await assert.rejects(invoke('presentation_present_widget', { widgetId: 'clock', behavior: ['delete'] }), /not allowed/);
  await assert.rejects(invoke('presentation_present_widget', { widgetId: 'clock', behavior: ['open'], html: '<b>x</b>' }), /Invalid/);
  await assert.rejects(invoke('presentation_present_widget', { widgetId: 'clock', behavior: ['open'], requestId: 'spoofed' }), /Invalid/);
  const board = { persona: 'grid', boardId: 'health', title: 'Measured health',
    summary: 'One service unavailable', body_md: '# Measured health\nNo external action taken.',
    executive: { schema_version: 1, headline: 'One service unavailable',
      kpis: [{ id: 'unavailable', label: 'Unavailable services', value: '1', status: 'bad' }] } };
  assert.equal((await invoke('presentation_publish_board', board)).details.status, 'persisted');
  const payload = JSON.parse(requests.at(-1).body).boards[0];
  assert.equal(payload.slug, 'openclaw-grid-presentation-health');
  assert.equal(payload.visibility, 'private');
  assert.equal(payload.metadata.trust_domain, 'private');
  assert.equal(payload.agent_key, 'grid');
  assert.equal(payload.metadata.acting_agent_id, 'main', 'Persona grouping must not impersonate worker execution');
  assert.equal(payload.metadata.agentId, 'main');
  assert.equal(payload.metadata.sessionKey, actor.sessionKey);
  assert.equal(payload.metadata.executive.kpis[0].value, '1');
  await assert.rejects(invoke('presentation_publish_board', { ...board, persona: 'scout' }), /Unknown Council/);
  await assert.rejects(invoke('presentation_publish_board', { ...board, visibility: 'public' }), /Invalid/);
  await assert.rejects(invoke('presentation_publish_board', { ...board, executive: {
    schema_version: 1, items: [{ id: 'x', type: 'decision', title: 'Decide', action_id: 'execute' }],
  } }), /cannot create action bindings/);
  await assert.rejects(invoke('presentation_publish_board', { ...board, executive: {
    schema_version: 1, kpis: [{ id: 'x', label: 'Bad link', value: '1', url: 'javascript:alert(1)' }],
  } }), /invalid URL/);
  receipt = { accepted: 1, rejected: 1, results: [{ slug: payload.slug, visibility: 'private' }] };
  await assert.rejects(invoke('presentation_publish_board', board), /did not confirm/);
  receipt = { accepted: 1, rejected: 0, results: [{ slug: 'wrong-board', visibility: 'private' }] };
  await assert.rejects(invoke('presentation_publish_board', board), /did not confirm/);
  receipt = { accepted: 1, rejected: 0, results: [{ slug: payload.slug, agent_key: 'scout', visibility: 'private' }] };
  await assert.rejects(invoke('presentation_publish_board', board), /did not confirm/);
  await assert.rejects(tools({}, {}).presentation_publish_board.execute('x', board), /acting-agent context/);
  const retiredActor = { ...actor, assertInvocationCurrent: () => { throw new Error('Invocation retired'); } };
  await assert.rejects(tools({}, retiredActor).presentation_publish_board.execute('x', board), /Invocation retired/);
  let currencyChecks = 0;
  const expiringActor = { ...actor, assertInvocationCurrent: () => {
    if (++currencyChecks > 1) throw new Error('Invocation changed during catalog lookup');
  } };
  const beforeExpired = requests.length;
  await assert.rejects(tools({}, expiringActor).presentation_publish_board.execute('x', board), /changed during catalog/);
  assert.equal(requests.length, beforeExpired + 1, 'Expired native context cannot issue the board POST');
  fixture = {};
  await assert.rejects(invoke('presentation_catalog', {}), /supported presentation catalog/);
  for (const options of [
    { token: '' }, { endpoint: '' }, { endpoint: 'https://snfx.invalid/other' },
    { endpoint: 'https://user:password@snfx.invalid/api/frost/boards' },
  ]) await assert.rejects(tools(options).presentation_catalog.execute('x', {}), /not configured|canonical/);
  await assert.rejects(tools({ fetchImpl: async () => ({ ok: false, status: 503 }) })
    .presentation_catalog.execute('x', {}), /HTTP 503/);
  assert.ok(requests.every(request => request.redirect === 'error' && request.signal instanceof AbortSignal));
  console.log('Frost runtime presentation: authenticated catalog, existing widget events, private typed boards and failing controls passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
