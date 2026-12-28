'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const express = require('express');
const { presentationCatalog, createFrostPresentationRouter, councilRollup, frostHealth } = require('../lib/frostPresentation');
const { createKeeperRouter } = require('../lib/keeperRouter');
const { createKeeperNativeRouter } = require('../lib/keeperNativeRouter');
const { createNativeTaskRouter } = require('../lib/agentRouter');
const { createKeeperRepository } = require('../migrate/keeperRepository');
const { createKeeperExtensions } = require('../lib/keeperExtensions');
const { createKeeperChatContext } = require('../lib/keeperChatContext');
const { createKeeperGraphSyncService } = require('../lib/keeperGraphSyncService');
const { createKeeperAthenaEnrichment } = require('../lib/keeperAthenaEnrichment');
const { createKeeperContentDiscovery } = require('../lib/keeperContentDiscovery');
const { createKeeperMemoryReview } = require('../lib/keeperMemoryReview');
const { createKeeperTurnProposals } = require('../lib/keeperTurnProposals');
const { knowledgeDiscoverySettings } = require('../lib/architecture/config');
const { PRIVATE_KEEPER_OWNER } = require('../lib/keeperScope');
const { TARGETS, MARKER, boardContentHash, createEchoReceiptService } = require('../lib/echoReceipt');
const { CATALOG, WIDGET_CATALOG_VERSION, normalizeEnabledForCatalog: normalizeWidgetIdsForCatalog } = require('../lib/widgetCatalog');
const { resolveWeatherConfig } = require('../lib/weather');
const coordinator = require('../public/js/frost/widgetCoordinator');

async function main() {
  {
    let clock = Date.parse('2026-12-01T12:00:00Z');
    let stored = null, writes = 0, failRead = false, failWrite = false;
    const sessionKey = 'agent:main:cron:fixture-job:run:fixture-run';
    const originals = TARGETS.map(target => ({
      slug: target.slug, agent_key: target.persona, visibility: 'private',
      title: 'Saved report', summary: 'Measured source evidence', body_md: '# Original evidence',
      updated_at: new Date(clock - 1000),
      metadata: { producer: 'openclaw', action_runtime: 'openclaw', trust_domain: 'private',
        acting_agent_id: 'main', sessionKey,
        executive: { schema_version: 1, as_of: new Date(clock - 2000).toISOString(),
          stale_after: new Date(clock + 86400000).toISOString(),
          source_sections: [{ id: 'fixture', state: 'available' }],
          items: [{ id: 'one', status: 'open' }, { id: 'closed', status: 'done' }] } },
    }));
    let boards = structuredClone(originals);
    const service = createEchoReceiptService({
      now: () => clock,
      getBoard: async slug => {
        if (failRead) throw new Error('fixture read failure');
        return boards.find(board => board.slug === slug) || null;
      },
      repository: {
        get: async () => stored,
        set: async (_scope, _key, value) => {
          if (failWrite) throw new Error('fixture write failure');
          writes++;
          stored = structuredClone(value);
        },
      },
    });
    const publication = () => {
      const saved = boards[0];
      return { slug: saved.slug, agentKey: saved.agent_key, title: saved.title, summary: saved.summary,
        bodyMd: saved.body_md, metadata: structuredClone(saved.metadata), visibility: 'private' };
    };
    const transport = () => ({ schema_version: 1, readback_at: new Date(clock).toISOString(),
      boards: boards.map(board => ({ slug: board.slug, revision: board.updated_at.toISOString(),
        content_hash: boardContentHash(board) })) });
    const request = (value = transport()) => {
      const result = publication();
      result.bodyMd += MARKER + JSON.stringify(value) + '\n-->';
      return result;
    };
    const save = async submitted => {
      const plan = await service.prepare(submitted);
      boards[0] = { ...boards[0], body_md: submitted.bodyMd, updated_at: new Date(clock) };
      return service.finish(plan, boards[0]);
    };
    assert.equal((await service.read()).state, 'missing');
    assert.equal(await service.prepare(publication()), null);
    for (const mutate of [
      value => { value.boards.pop(); },
      value => { value.boards[1] = { ...value.boards[0] }; },
      value => { value.boards[0].content_hash = '0'.repeat(64); },
      value => { value.boards[0].revision = new Date(clock - 5000).toISOString(); },
      value => { value.boards[0].revision = new Date(clock - 7200001).toISOString(); },
      value => { value.readback_at = new Date(clock + 1000).toISOString(); },
      value => { value.readback_at = new Date(clock - 600001).toISOString(); },
      value => { value.readback_at = [new Date(clock).toISOString()]; },
      value => { value.claimedSuccess = true; },
    ]) {
      const value = transport(); mutate(value);
      await assert.rejects(service.prepare(request(value)), /receipt|Receipt|revision|Saved board/);
      assert.equal(writes, 0);
    }
    const changedContent = request();
    changedContent.bodyMd = changedContent.bodyMd.replace('Original evidence', 'Fabricated replacement');
    await assert.rejects(service.prepare(changedContent), /preserve/);
    const crossJob = request();
    crossJob.metadata.sessionKey = 'agent:main:cron:other-job:run:other-run';
    await assert.rejects(service.prepare(crossJob), /attribution/);
    const chat = request();
    chat.metadata.sessionKey = 'agent:main:main';
    await assert.rejects(service.prepare(chat), /isolated ECHO job/);
    const wrongTarget = request();
    wrongTarget.slug = TARGETS[1].slug;
    await assert.rejects(service.prepare(wrongTarget), /trailing ECHO/);
    const malformed = publication(); malformed.bodyMd += MARKER + '{}';
    await assert.rejects(service.prepare(malformed), /trailing ECHO/);
    const submitted = request();
    const result = await save(submitted);
    assert.equal(result.status, 'recorded');
    assert.equal(stored.verification, 'saved-content-readback');
    assert.equal(stored.boards[0].revision, boards[0].updated_at.toISOString());
    assert.equal(stored.boards[0].content_hash, boardContentHash(boards[0]),
      'Stored proof hashes final saved transport, not its superseded pre-save ECHO body');
    assert.equal(stored.boards[0].open_items, 1);
    assert.equal((await service.read()).state, 'current');
    const confirmed = structuredClone(stored);
    stored.boards[0].stale_after = 'invalid';
    await assert.rejects(service.read(), /invalid/);
    stored = confirmed;
    boards[0].metadata.producer = 'scout';
    assert.equal((await service.read()).state, 'stale');
    boards[0].metadata.producer = 'openclaw';
    boards[1].body_md += '\nConcurrent change';
    assert.equal((await service.read()).state, 'stale');
    boards = structuredClone(originals);
    boards[0].metadata.executive.source_sections = [];
    boards[1].metadata.executive.source_sections.push({ id: '<img onerror=alert(1)>', state: 'unavailable' });
    await save(request());
    assert.equal((await service.read()).state, 'partial');
    assert.deepEqual(stored.boards[1].sources, { available: 1, total: 2 });
    assert.deepEqual(stored.boards[0].sources, { available: 0, total: 0 });
    assert.equal(stored.boards[1].gaps.length, 1);
    clock += 37 * 3600000;
    assert.equal((await service.read()).state, 'stale');
    failRead = true;
    await assert.rejects(service.read(), /fixture read failure/);
    failRead = false;
    clock -= 37 * 3600000;
    boards = structuredClone(originals);
    const plan = await service.prepare(request());
    boards[1].metadata.sessionKey = 'agent:main:cron:other-job:run:other-run';
    boards[0].updated_at = new Date(clock);
    await assert.rejects(service.finish(plan, boards[0]), /Saved board/);
    boards = structuredClone(originals);
    failWrite = true;
    await assert.rejects(save(request()), /fixture write failure/);
    assert.equal(writes, 2, 'Rejected or uncertain writes do not manufacture a new receipt');
    stored = { schema_version: 1, verification: 'metadata-only' };
    await assert.rejects(service.read(), /invalid/);
  }
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  {
    const dalSource = fs.readFileSync(path.join(__dirname, '..', 'migrate', 'dal.js'), 'utf8');
    const raw = { slug: TARGETS[0].slug, title: 'Stored title', presentation: { title: 'Display override' } };
    const listStart = dalSource.indexOf('  async listBoards(');
    const listEnd = dalSource.indexOf('  async boardAgentKeys(', listStart);
    const getStart = dalSource.indexOf('  async getBoard(');
    const getEnd = dalSource.indexOf('\n  // Upsert by slug.', getStart);
    assert(listStart > 0 && listEnd > listStart && getStart > 0 && getEnd > getStart);
    const readers = vm.runInNewContext(`({${dalSource.slice(listStart, listEnd)}${dalSource.slice(getStart, getEnd)}})`, {
      getPool: () => ({ query: async () => ({ rows: [raw] }) }),
      boardFramework: require('../lib/boardFramework'),
    });
    assert.equal((await readers.getBoard(raw.slug)).title, 'Display override');
    assert.equal((await readers.getBoard(raw.slug, { presentation: false })).title, 'Stored title');
    assert.equal((await readers.listBoards())[0].title, 'Display override');
    assert.equal((await readers.listBoards({ presentation: false }))[0].title, 'Stored title',
      'Readback must hash raw saved content, not an operator presentation override');
  }
  function serverFunction(name) {
    const match = source.match(new RegExp(`^function ${name}\\([^]*?^}`, 'm'));
    assert.ok(match, `Execute the shipped ${name} function`);
    return match[0];
  }
  let settings = { frostWidgets: { enabled: ['clock', 'weather'], widgetCatalogVersion: WIDGET_CATALOG_VERSION }, integrations: { weatherEnabled: false } };
  const effectiveWidgets = vm.runInNewContext(`${serverFunction('frostEnabledWidgetIds')}; frostEnabledWidgetIds`, {
    readJSON: () => settings, normalizeSettingsStore: value => ({ settings: value }),
    defaultIntegrations: () => ({ weatherEnabled: true }), normalizeWidgetIdsForCatalog, resolveWeatherConfig,
    productModules: { widgetEnabled: () => true },
  });
  assert.deepEqual(Array.from(effectiveWidgets()), ['clock']);
  settings.integrations.weatherEnabled = true;
  assert.deepEqual(Array.from(effectiveWidgets()), ['clock', 'weather']);
  settings.frostWidgets.enabled = ['clock'];
  assert.deepEqual(Array.from(effectiveWidgets()), ['clock']);
  const widgetRouteStart = source.indexOf("app.get(['/api/frost/widgets',");
  assert.ok(widgetRouteStart > 0);
  assert.match(source.slice(widgetRouteStart, widgetRouteStart + 400), /const enabled = frostEnabledWidgetIds\(settings\)/);

  const pool = {
    query: async () => { throw new Error('Unexpected fixture database call'); },
    connect: async () => { throw new Error('Unexpected fixture database connection'); },
  };
  let embeddingSettings = { embeddings: { enabled: false, model: 'fixture-model', dimensions: 3 } };
  let activeTarget = null;
  const embeddingConfig = vm.runInNewContext(`${serverFunction('getKeeperEmbeddingConfig')}; getKeeperEmbeddingConfig`, {
    require: name => {
      assert.equal(name, './lib/keeperEmbeddingTarget');
      return { activeKeeperEmbeddingTarget: () => activeTarget };
    },
    loadSocialSettings: () => embeddingSettings, dal: { getPool: () => pool },
    getEmbeddingEndpoint: () => '', getEmbeddingKey: () => 'fixture-key',
    siteEmbeddings: { resolveConfig: value => value },
  });
  assert.equal(embeddingConfig(), null, 'Disabled embedding integration stays disabled');
  activeTarget = { model: 'keeper-target', dimensions: 3, indexIdentity: 'fixture-generation' };
  assert.equal(embeddingConfig(), activeTarget, 'An active Keeper target takes precedence over disabled Site RAG');
  activeTarget = null;
  embeddingSettings.embeddings.enabled = true;
  assert.equal(embeddingConfig().baseUrl, '', 'An unconfigured provider must not inherit the site proxy fallback URL');
  assert.equal(embeddingConfig().embeddingModel, 'fixture-model');
  assert.equal(embeddingConfig().embeddingDimensions, 3);
  assert.equal(embeddingConfig().db, pool);

  const mountStart = source.indexOf("if (process.env.SNFX_NATIVE_AGENT_MODE_ENABLED === 'true') {");
  const mountEnd = source.indexOf('\n}', mountStart);
  const interactiveMount = source.indexOf("\napp.use('/api/frost', frostInteractiveAuth", mountStart);
  assert.ok(mountStart > 0 && mountEnd > mountStart && interactiveMount > mountEnd,
    'Native service mounts precede interactive Frost authentication');
  // Execute only the native opt-in block, not intervening interactive routes.
  const mounts = source.slice(mountStart, mountEnd + '\n}'.length);
  const presentationMount = mounts.slice(mounts.indexOf("app.use('/api/frost/presentation'"));
  assert.match(presentationMount, /createFrostPresentationRouter\(\{[^]*?readBoards: \(\) => dal\.frost\.listBoards\(\{ limit: 500, presentation: false \}\)/,
    'Wire the private board reader into the actual presentation router, not an unrelated service');
  for (const flag of [undefined, 'false', 'TRUE', true]) {
    let mounted = 0;
    vm.runInNewContext(mounts, {
      productModules: { widgetEnabled: () => true },
      process: { env: { SNFX_NATIVE_AGENT_MODE_ENABLED: flag } }, app: { use: () => { mounted++; } },
    });
    assert.equal(mounted, 0, 'Only the exact native opt-in exposes new routes');
  }

  const catalog = presentationCatalog(['clock', 'browser-tasks', 'curator-galaxy', 'agent-grid']);
  assert.deepEqual(catalog.catalog.map(widget => widget.id), CATALOG.map(widget => widget.id));
  assert.equal(catalog.catalog.find(widget => widget.id === 'weather').enabled, false);
  assert.equal(catalog.widgetPresentation.resetsLayout, false);
  assert.equal(catalog.widgetPresentation.update.mode, 'source-refresh');
  assert.equal(catalog.widgetPresentation.update.acceptsData, false);
  assert.equal(catalog.widgetPresentation.clear.mode, 'dismiss');
  assert.equal(catalog.widgetPresentation.clear.deletesSourceData, false);
  assert.ok(catalog.boards.personas.includes('echo') && catalog.boards.personas.includes('grid'));
  assert.ok(!catalog.boards.personas.includes('hub'));
  {
    const now = Date.parse('2026-12-01T12:00:00Z');
    const report = (persona, id, expiry) => ({
      slug: `openclaw-${persona}-presentation-${id}`, agent_key: persona, visibility: 'private',
      metadata: { producer: 'openclaw', action_runtime: 'openclaw', trust_domain: 'private',
        executive: { as_of: '2026-12-01T10:00:00Z', stale_after: expiry,
          headline: 'Source-backed report', source_sections: [{ id: 'missing', state: 'unavailable' }],
          items: [{ id: 'fix', title: 'Inspect the observed fault', status: 'open' }] } },
    });
    const fresh = report('grid', 'actions', '2026-12-01T20:00:00Z');
    const stale = report('atlas', 'research-learning', '2026-12-01T11:00:00Z');
    const oldPeople = { ...fresh, slug: 'hub-one-on-one-prep', agent_key: 'hub' };
    const before = structuredClone([fresh, stale, oldPeople]);
    const rolled = councilRollup([...before, report('nexus', 'daily-brief', '2026-12-01T20:00:00Z')], now);
    assert.deepEqual(rolled.boards.map(board => board.slug), [fresh.slug, stale.slug]);
    assert.equal(rolled.sections.find(source => source.id === stale.slug).state, 'stale');
    assert.equal(rolled.sections.find(source => source.id === fresh.slug).observed_at, fresh.metadata.executive.as_of);
    assert.equal(rolled.boards[0].source_sections[0].state, 'unavailable');
    assert(rolled.coverage.missing.includes('openclaw-echo-presentation-frost-health'));
    assert.match(rolled.coverage.tasks, /unavailable/);
    assert.deepEqual([fresh, stale, oldPeople], before, 'Projection must not rewrite records or source dates');
    const health = frostHealth({ sections: [{ id: 'runtime', state: 'available',
      observed_at: fresh.metadata.executive.as_of }], kpis: [{ id: 'gpu', value: '42', unit: '%' }] }, now);
    assert.equal(health.sections[0].observed_at, fresh.metadata.executive.as_of);
    assert.equal(health.kpis[0].value, '42');
    for (const id of ['voice-latency', 'task-ledger', 'nightly-evals', 'task-cost']) {
      assert.equal(health.sections.find(source => source.id === id).state, 'unavailable');
      assert(!health.kpis.some(kpi => kpi.id === id));
    }
    assert.throws(() => frostHealth({ sections: [] }), /Measured infrastructure/);
    assert.throws(() => councilRollup(null), /Private board records/);
  }
  assert.throws(() => presentationCatalog(), /Effective enabled/);
  assert.throws(() => createFrostPresentationRouter({}), /service authentication/);
  const frost = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js'), 'utf8');
  const start = frost.indexOf('    async function presentNativeWidget(action, isCurrent) {');
  const end = frost.indexOf("\n    window.addEventListener('frost:native-presentation'", start);
  assert.ok(start > 0 && end > start, 'Execute the nonempty shipped native widget handler');
  let rendered = 0;
  const notice = { textContent: '' };
  const browser = vm.createContext({
    Set, globalThis: { FrostWidgetPresentation: coordinator },
    modes: { mode: 'command-center' }, widgetPreferencesReady: true, catalogLoaded: true, catalogError: '',
    catalog: catalog.catalog, enabledWidgetIds: new Set(['clock', 'browser-tasks', 'curator-galaxy', 'agent-grid']),
    applyNativeWidgetAction: () => { rendered++; return { label: 'Existing widget' }; },
    contextNotice: notice, setStatus: message => { notice.textContent = message; },
  });
  vm.runInContext(frost.slice(start, end), browser);
  const action = { type: 'widget.present', version: 1, requestId: 'request-1', taskId: 'task-1',
    runId: 'run-1', widgetId: 'browser-tasks', behavior: ['open'], reason: 'runtime-request',
    source: 'openclaw', ttlMs: 10000 };
  assert.equal((await browser.presentNativeWidget(action)).mode, 'active');
  assert.equal(rendered, 1, 'Native requests use the existing presenter even with legacy rollout flags absent');
  assert.equal((await browser.presentNativeWidget({ ...action, widgetId: 'weather' })).ok, false);
  assert.match(notice.textContent, /Widget was not displayed.*disabled/);
  assert.equal((await browser.presentNativeWidget({ ...action, html: '<div>not a widget</div>' })).ok, false);
  assert.equal((await browser.presentNativeWidget({ ...action, source: 'model-text' })).ok, false);
  browser.widgetPreferencesReady = false;
  assert.equal((await browser.presentNativeWidget(action)).ok, false);
  browser.widgetPreferencesReady = true;
  browser.modes.mode = 'classic';
  assert.equal((await browser.presentNativeWidget(action)).ok, false);
  assert.equal(rendered, 1);
  assert.match(notice.textContent, /Open the command centre/);
  browser.modes.mode = 'command-center';
  const mutation = { ...action, type: 'widget.update', widgetId: 'agent-grid' };
  delete mutation.behavior;
  assert.equal((await browser.presentNativeWidget(mutation)).ok, true);
  assert.equal((await browser.presentNativeWidget({ ...mutation, data: { healthy: true } })).ok, false);
  assert.equal((await browser.presentNativeWidget({ ...mutation, widgetId: 'browser-tasks' })).ok, false);
  assert.equal((await browser.presentNativeWidget({ ...mutation, type: 'widget.clear' })).ok, true);
  browser.applyNativeWidgetAction = async () => { throw new Error('Actual source failed'); };
  assert.equal((await browser.presentNativeWidget(mutation)).ok, false);
  assert.match(notice.textContent, /Actual source failed/);
  const mutationStart = frost.indexOf('    async function applyNativeWidgetAction(action, isCurrent) {');
  assert.ok(mutationStart > 0 && mutationStart < start);
  const sourceReads = [], sourceRenders = [], dismissed = [];
  const opened = [];
  const panel = { dataset: {} };
  const live = vm.createContext({
    restoreGeneration: 1, widgetPreferencesReady: true, enabledWidgetIds: new Set(['github', 'agent-grid']),
    widgetRegistry: new Map([['github', panel], ['agent-grid', panel]]), nativeActivityEnabled: true,
    activityWidgetId: id => id, widgetConnected: () => true,
    presentWidgetAction: action => { opened.push(action.widgetId); return { label: action.widgetId }; },
    cancelWidgetPresentation: id => dismissed.push(['cancel-highlight', id]),
    removeWidget: (node, persist) => {
      assert.equal(node, panel);
      assert.equal(persist, false, 'Native dismissal must not recompute unrelated widget placement');
      dismissed.push(['dismiss']);
    },
    queueWidgetPreferences: () => dismissed.push(['save-existing-preferences']),
    renderGithub: value => sourceRenders.push(value), AbortSignal,
    agentWidgets: { refreshWidget: async id => ({ status: 'rendered', widgetId: id }) },
    fetch: async (url, options) => {
      sourceReads.push({ url, options });
      return { ok: true, json: async () => ({ github: { source: 'actual-private-source' } }) };
    },
  });
  vm.runInContext(frost.slice(mutationStart, start), live);
  const applyLive = action => live.applyNativeWidgetAction(action, () => true);
  assert.equal((await applyLive(action)).label, 'browser-tasks');
  await assert.rejects(live.applyNativeWidgetAction(action), /no longer current/);
  await assert.rejects(live.applyNativeWidgetAction(action, () => false), /no longer current/);
  assert.deepEqual(opened, ['browser-tasks'], 'Retired or unbound requests cannot open widgets');
  assert.equal((await applyLive({ ...mutation, widgetId: 'github' })).status, 'rendered');
  assert.equal(sourceReads[0].url, '/api/frost/widgets/data');
  assert.equal(sourceReads[0].options.credentials, 'same-origin');
  assert.equal(sourceRenders[0].source, 'actual-private-source');
  assert.equal((await applyLive(mutation)).widgetId, 'agent-grid');
  await applyLive({ ...mutation, widgetId: 'github', type: 'widget.clear' });
  assert.equal(dismissed.length, 3);
  assert.equal(sourceReads.length, 1, 'Dismissal never writes or deletes source/board/history data');
  live.fetch = async () => ({ ok: false, status: 503 });
  await assert.rejects(applyLive({ ...mutation, widgetId: 'github' }), /HTTP 503/);
  live.fetch = async () => ({ ok: true, json: async () => { live.restoreGeneration++; return { github: {} }; } });
  await assert.rejects(applyLive({ ...mutation, widgetId: 'github' }), /retired/);
  assert.equal(sourceRenders.length, 1, 'Late account results cannot mutate a widget');
  const brokenSource = frost.slice(mutationStart, start).replace('token === restoreGeneration', 'true');
  assert.notEqual(brokenSource, frost.slice(mutationStart, start), 'Mutation must remove the actual account generation guard');
  vm.runInContext(brokenSource, live);
  await applyLive({ ...mutation, widgetId: 'github' });
  assert.throws(() => assert.equal(sourceRenders.length, 1),
    'CONTROL: removing the account guard must render the rejected stale result');
  vm.runInContext(frost.slice(mutationStart, start), live);
  let current = true;
  live.fetch = async () => ({ ok: true, json: async () => { current = false; return { github: {} }; } });
  await assert.rejects(live.applyNativeWidgetAction({ ...mutation, widgetId: 'github' }, () => current), /retired/);
  await assert.rejects(live.applyNativeWidgetAction({ ...mutation, type: 'widget.clear' }), /no longer current/);
  assert.equal(dismissed.length, 3, 'Unbound dismissal cannot mutate layout');
  {
    const removeStart = frost.indexOf('    function removeWidget(panel, persist = true) {');
    const removeEnd = frost.indexOf('\n    function registerWidget(', removeStart);
    assert(removeStart > 0 && removeEnd > removeStart);
    const original = {
      clock: { rail: 'left', column: 2, order: 3, minimized: false, removed: false },
      github: { rail: 'right', column: 4, order: 8, minimized: true, removed: false },
    };
    async function dismissWith(source, detached = false) {
      let recomputations = 0;
      const saved = [];
      const released = [];
      const node = { dataset: { widgetId: 'clock' }, remove() { this.removed = true; } };
      const context = vm.createContext({
        savedWidgetLayout: structuredClone(original), widgetPreferencesReady: true,
        widgetRegistry: new Map([['clock', node]]), activityWidgetId: id => id,
        nativeActivityEnabled: true, cancelWidgetPresentation() {}, refreshWidgetColumns() {},
        floatingWidgets: {
          contains: panel => detached && panel === node,
          release: panel => { released.push(panel); },
        },
        persistWidgetLayout() { recomputations++; },
        queueWidgetPreferences() {
          saved.push(JSON.parse(JSON.stringify(context.savedWidgetLayout)));
        },
      });
      vm.runInContext(frost.slice(removeStart, removeEnd) + source, context);
      const result = await context.applyNativeWidgetAction({ type: 'widget.clear', widgetId: 'clock' }, () => true);
      assert.equal(result.status, 'dismissed');
      assert.equal(node.removed, true);
      assert.equal(released.length, Number(detached));
      if (detached) assert.equal(released[0], node);
      assert.equal(recomputations, 0, 'Dismiss only must not recompute columns or reorder other widgets');
      assert.deepEqual(saved, [{ ...original, clock: { ...original.clock, removed: true } }]);
    }
    const shippedAction = frost.slice(mutationStart, start);
    await dismissWith(shippedAction);
    await dismissWith(shippedAction, true);
    const legacyDismiss = shippedAction.replace('removeWidget(panel, false);', 'removeWidget(panel);');
    assert.notEqual(legacyDismiss, shippedAction);
    await assert.rejects(dismissWith(legacyDismiss), /must not recompute columns/,
      'Restoring the old global placement rewrite must fail the actual dismiss control');
  }
  class WidgetNode {
    constructor() { this.children = []; this.dataset = {}; this.attributes = {}; }
    append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    setAttribute(key, value) { this.attributes[key] = value; }
    getAttribute(key) { return key === 'src' ? this.src : this.attributes[key]; }
    addEventListener() {}
    contains() { return false; }
    remove() { this.parentElement.children = this.parentElement.children.filter(node => node !== this); }
    replaceWith(node) {
      this.parentElement.children[this.parentElement.children.indexOf(this)] = node;
      node.parentElement = this.parentElement;
    }
  }
  const widgetContext = vm.createContext({
    assistantText: require('../public/js/frost/persona').displayText,
    document: { hidden: false, createElement: () => new WidgetNode(), createElementNS: () => new WidgetNode(),
      createTextNode: text => Object.assign(new WidgetNode(), { textContent: text }) },
    window: { matchMedia: () => ({ matches: true }), SNFXTime: require('../public/utils/siteTime') },
    navigator: { onLine: true },
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {}, AbortController, Date, console,
  });
  const agentSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'agentWidgets.js'), 'utf8');
  for (const file of ['frost/boardProducts.js', 'executive-boards.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', file), 'utf8'), widgetContext);
  }
  vm.runInContext(agentSource.replace(/^import .*;\r?$/gm, '').replace(/^export /gm, ''), widgetContext);
  const widgetReads = [];
  let sourceFails = false;
  let retireRead = false;
  let conversationCurrent = true;
  const widgets = widgetContext.createAgentWidgets({ register() {}, visible: () => true, leave() {},
    fetchImpl: async url => {
      widgetReads.push(url);
      if (retireRead) conversationCurrent = false;
      if (sourceFails) throw new Error('Source unavailable');
      return { ok: true, json: async () => url.includes('/boards') ? { boards: [] }
        : url.includes('/tasks') ? { tasks: [] } : url.includes('/agents') ? { agents: [] }
          : { openclaw: { reachable: true } } };
    } });
  widgets.add(catalog.catalog.find(item => item.id === 'agent-nexus'));
  await assert.rejects(widgets.refreshWidget('agent-nexus'), /unavailable/);
  try {
    widgets.start();
    await new Promise(resolve => setImmediate(resolve));
    widgetReads.length = 0;
    assert.equal((await widgets.refreshWidget('agent-nexus')).status, 'rendered');
    assert.deepEqual(widgetReads.sort(), ['/api/frost/boards', '/api/frost/tasks?limit=100'],
      'NEXUS reads canonical reports and authenticated native task observations once each');
    assert(widgetReads.every(url => /^\/api\//.test(url)));
    await assert.rejects(widgets.refreshWidget('invented'), /unavailable/);
    sourceFails = true;
    await assert.rejects(widgets.refreshWidget('agent-nexus'), /unavailable/);
    sourceFails = false;
    retireRead = true;
    await assert.rejects(widgets.refreshWidget('agent-nexus', () => conversationCurrent), /retired/);
  } finally { widgets.stop(); }
  const transcriptStart = frost.indexOf('    onTranscript: (text, options) => {');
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
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
  });
  onTranscript('show the browser task widget');
  assert.equal(dispatched.length, 0, 'Native voice leaves widget choice to the authoritative model turn');
  voiceWindow.SNFXFrostChatRouteSelection.mode = 'direct';
  onTranscript('show the browser task widget');
  assert.equal(dispatched.length, 1, 'Direct voice preserves contextual widget handling');
  assert.equal(dispatched[0].detail.text, 'show the browser task widget');
  voiceWindow.SNFXFrostChatRouteSelection.mode = 'agent';
  voiceWindow.SNFXNativeAgentModeEnabled = false;
  onTranscript('show the browser task widget');
  assert.equal(dispatched.length, 2, 'Default-off preserves the existing voice path');
  {
    const contextStart = frost.indexOf("    window.addEventListener('frost:widget-context', event => {");
    const contextEnd = frost.indexOf("    window.addEventListener('frost:request-path'", contextStart);
    assert(contextStart > 0 && contextEnd > contextStart);
    const handler = frost.slice(contextStart, contextEnd);
    const intentSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'widgetContext.js'), 'utf8');
    const intents = await import('data:text/javascript;base64,' + Buffer.from(intentSource).toString('base64'));
    const navigatorSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'navigatorWidget.js'), 'utf8');
    const navigatorIntentSource = navigatorSource.match(/^export function navigatorPresentationIntent\([^]*?^}/m);
    assert.ok(navigatorIntentSource, 'Execute the shipped Navigator presentation intent');
    const navigatorPresentationIntent = vm.runInNewContext(
      `${navigatorIntentSource[0].replace(/^export /, '')}; navigatorPresentationIntent`);
    const presentations = [];
    const navigatorCommands = [];
    const navigatorDisplays = [];
    let contextualListener;
    const context = vm.createContext({
      ...intents,
      navigatorPresentationIntent,
      calendarPresentationIntent: () => false,
      calendarWidget: { voice: () => null },
      applyTargetedWidgetCommand: command => navigatorCommands.push(command),
      navigatorWidget: { setDisplay: display => navigatorDisplays.push(display) },
      ...Object.fromEntries([...new Set(handler.match(/\b\w+CoordinatorEnabled\b/g))].map(name => [name, false])),
      clockCoordinatorEnabled: true, weatherCoordinatorEnabled: true,
      modes: { mode: 'command-center' },
      window: { addEventListener: (_name, listener) => { contextualListener = listener; } },
      handleWidgetCommand: () => { throw new Error('Native presentation executed a local command'); },
      module: { exports: {} }, capturePresentation: action => presentations.push(action),
      presentationRequestId: () => 'fixture-widget-presentation',
      shadowPresentation() {}, revealContextWidgets: () => [],
    });
    const presenterStart = frost.indexOf('    function presentClock(reason) {');
    const presenterEnd = frost.indexOf('    function presentHomeAssistant(reason) {', presenterStart);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'widgetCoordinator.js'), 'utf8'), context);
    vm.runInContext(`
      const ids = new Set(['clock', 'weather']);
      const presentationCoordinator = module.exports.createWidgetCoordinator({
        activeWidgetIds: ids,
        policy: { knownWidgetIds: ids, enabledWidgetIds: ids, authorizedWidgetIds: ids },
        presenter: capturePresentation,
      });
      ${frost.slice(presenterStart, presenterEnd)}
      ${handler}
    `, context);
    for (const text of ['What time is it?', "What's the weather today?"]) {
      contextualListener({ detail: { text, presentationOnly: true }, cancelable: false });
    }
    assert.deepEqual(presentations, [], 'Native context cannot infer Clock or Weather presentation');
    contextualListener({ detail: { text: 'Do not open the clock', presentationOnly: true }, cancelable: false });
    assert.equal(presentations.length, 0, 'Native context must not reveal the clock');
    contextualListener({ detail: { text: 'Show me the route', presentationOnly: true }, cancelable: false });
    assert.equal(navigatorCommands.length, 0, 'Native context cannot infer Navigator commands');
    contextualListener({ detail: { text: 'Do not open Navigator', presentationOnly: true }, cancelable: false });
    assert.equal(navigatorCommands.length, 0, 'Native context must not reveal Navigator');
    context.handleWidgetCommand = () => null;
    for (const text of ['What time is it?', "What's the weather today?"]) {
      contextualListener({ detail: { text }, cancelable: false });
    }
    assert.deepEqual(presentations.map(action => action.widgetId), ['clock'],
      'Ordinary weather questions stay on the answer path without opening Weather');
    contextualListener({ detail: { text: 'Show the weather' }, cancelable: false });
    assert.deepEqual(presentations.map(action => action.widgetId), ['clock', 'weather']);
    for (const action of presentations) assert.deepEqual([...action.behavior], ['open', 'expand', 'focus', 'highlight']);
    contextualListener({ detail: { text: 'Do not open the clock' }, cancelable: false });
    assert.equal(presentations.length, 2, 'Negated Direct presentation must not reveal the clock');
    contextualListener({ detail: { text: 'Show me the route' }, cancelable: false });
    assert.equal(navigatorCommands.length, 1);
    assert.deepEqual([...navigatorCommands[0].ids], ['navigator']);
    assert.deepEqual(navigatorDisplays, ['expanded']);
    contextualListener({ detail: { text: 'Do not open Navigator' }, cancelable: false });
    assert.equal(navigatorCommands.length, 1, 'Negated Direct presentation must not reveal Navigator');
    context.handleWidgetCommand = () => { throw new Error('Native presentation executed a local command'); };
    const oldHandler = handler.replace(' || event.detail?.presentationOnly', '');
    assert.notEqual(oldHandler, handler);
    vm.runInContext(oldHandler, context);
    assert.throws(() => contextualListener({ detail: { text: 'What time is it?', presentationOnly: true } }),
      /local command/, 'CONTROL: restoring native command interception must fail');
  }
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
  let repositoryReads = 0;
  let weatherReads = 0;
  let weatherFixture = { enabled: true, location: 'Fixture location', timezone: 'Etc/UTC',
    latitude: 0, longitude: 0, fetchedAt: '2026-12-01T11:30:00Z', stale: false,
    current: { temperatureC: 8, condition: 'Overcast' },
    days: Array.from({ length: 5 }, (_, day) => ({ date: `2026-12-0${day + 1}`, minC: 4, maxC: 9 })),
    hours: [], hourlyError: 'Hourly forecast unavailable' };
  const architectureFixture = {};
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
  const reviewCleanupOwners = [];
  vm.runInNewContext(mounts, {
    process: fixtureProcess, app, createFrostPresentationRouter, createKeeperRouter,
    createEchoReceiptService,
    createNativeTaskRouter, agentFabricService: {}, agentFabricRepository: {}, nativeConversations: {},
    requireFrostActionRuntime: (_req, res) => res.sendStatus(401),
    productModules: { widgetEnabled: () => true },
    createKeeperNativeRouter, createKeeperRepository, createKeeperExtensions,
    createKeeperChatContext, createKeeperGraphSyncService, createKeeperAthenaEnrichment, PRIVATE_KEEPER_OWNER,
    createKeeperContentDiscovery, createKeeperMemoryReview,
    createKeeperTurnProposals: options => ({
      ...createKeeperTurnProposals(options),
      purgeRejected: async owner => { reviewCleanupOwners.push(owner); return 0; },
    }),
    setInterval,
    knowledgeDiscoverySettings, activeFrostRequests: 0,
    architectureConfig: { read: async () => ({ knowledgeDiscovery: { backgroundAI: 'off' } }) },
    requireFrostKnowledgeAccess: readAuth,
    requireFrostToken: requireToken, frostIngestLimiter: (_req, _res, next) => next(),
    frostEnabledWidgetIds: () => { reads++; return ['clock', 'browser-tasks', 'curator-galaxy', 'agent-grid']; },
    dal: { getPool: () => pool }, getKeeperEmbeddingConfig: embeddingConfig,
    keeperDiagnostic: () => {},
    architecture: architectureFixture,
    require: name => {
      if (name === './lib/communicationCorpus') return { OWNER: 'communication:deployment' };
      assert.equal(name, './lib/councilBoardEvidence');
      return { architectureEvidence: async instance => {
        assert.equal(instance, architectureFixture);
        return { sections: [{ id: 'mounted-architecture', state: 'available' }], kpis: [] };
      } };
    },
    readBoardRepositoryEvidence: async () => {
      repositoryReads++;
      return { repository: 'fixture/mounted-repository', sha: 'a'.repeat(40), sections: [], kpis: [] };
    },
    loadWeatherForecast: async (...args) => {
      assert.equal(args.length, 0, 'Native weather reads only the configured location');
      weatherReads++;
      if (weatherFixture instanceof Error) throw weatherFixture;
      return weatherFixture;
    },
    logger: { error() {} },
    requireAuth: (_req, res) => res.status(401).json({ error: 'Session required' }),
    verifyCsrfUnsafe: () => { throw new Error('Unauthenticated Keeper request reached CSRF middleware'); },
  });
  assert.deepEqual(reviewCleanupOwners, [PRIVATE_KEEPER_OWNER]);
  app.use('/api/frost', (_req, res) => res.status(418).json({ error: 'Interactive authentication control' }));
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.type || error.message }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  try {
    const endpoint = `http://127.0.0.1:${server.address().port}/api/frost/presentation/catalog`;
    assert.equal((await fetch(endpoint.replace('/presentation/catalog', '/echo-receipt'))).status, 401,
      'Saved-content evidence remains behind interactive authentication');
    const mountedEvidence = (domain, credential = token) => fetch(
      endpoint.replace('/catalog', `/${domain}`), {
        method: 'POST', headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' },
        body: '{}',
      });
    assert.equal((await mountedEvidence('repository', 'wrong')).status, 401);
    assert.equal(repositoryReads, 0);
    const mountedRepository = await mountedEvidence('repository');
    assert.equal(mountedRepository.status, 200, 'The shipped server mount must wire the repository reader');
    assert.equal((await mountedRepository.json()).repository, 'fixture/mounted-repository');
    assert.equal(repositoryReads, 1);
    assert.equal((await mountedEvidence('weather', 'wrong')).status, 401);
    assert.equal(weatherReads, 0);
    const mountedWeather = await mountedEvidence('weather');
    assert.equal(mountedWeather.status, 200);
    const weatherEvidence = await mountedWeather.json();
    assert.equal(weatherEvidence.current.temperatureC, 8);
    assert.equal(weatherEvidence.fetchedAt, weatherFixture.fetchedAt);
    assert.equal(weatherEvidence.sections[0].state, 'available');
    assert.equal(weatherEvidence.hourlyError, 'Hourly forecast unavailable');
    assert.equal(weatherEvidence.latitude, undefined, 'Exact coordinates are not needed in a weather answer');
    assert.equal(weatherEvidence.longitude, undefined);
    const savedWeatherFixture = weatherFixture;
    weatherFixture = { ...weatherFixture, stale: true };
    const staleWeather = await (await mountedEvidence('weather')).json();
    assert.equal(staleWeather.stale, true);
    assert.equal(staleWeather.sections[0].state, 'stale');
    assert.equal(staleWeather.sections[0].observed_at, savedWeatherFixture.fetchedAt);
    weatherFixture = { enabled: false };
    assert.equal((await mountedEvidence('weather')).status, 503);
    weatherFixture = new Error('Planted upstream weather failure');
    assert.equal((await mountedEvidence('weather')).status, 503);
    weatherFixture = savedWeatherFixture;
    const readsBeforeOverride = weatherReads;
    assert.equal((await fetch(endpoint.replace('/catalog', '/weather'), {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ location: 'Other location' }),
    })).status, 400);
    assert.equal(weatherReads, readsBeforeOverride);
    const mountedInfrastructure = await mountedEvidence('infrastructure');
    assert.equal(mountedInfrastructure.status, 200, 'The shipped server mount must wire the infrastructure reader');
    const mountedObservation = await mountedInfrastructure.json();
    assert.equal(mountedObservation.sections[0].id, 'mounted-architecture');
    assert(Number.isFinite(Date.parse(mountedObservation.checkedAt)));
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
  let evidenceFixture = { schema_version: 1, checkedAt: new Date().toISOString(),
    sections: [{ id: 'configured-inventory', state: 'available' }], kpis: [] };
  let weatherEvidenceFixture = { ...evidenceFixture, ...weatherFixture };
  let queueFixture = { schema_version: 1, checkedAt: new Date().toISOString(),
    drafts: [{ id: '12345678-1234-4234-9234-123456789abc', action_id: '12345678-1234-4234-9234-123456789abd',
      title: 'Actual saved title', status: 'draft', updated_at: new Date().toISOString(), prepared_at: new Date().toISOString() }],
    coverage: { limit: 100, returned: 1, truncated: false, completeQueue: false }, sections: [], kpis: [] };
  const requests = [];
  const actor = { agentId: 'main', sessionId: '12345678-1234-4234-9234-123456789abc',
    sessionKey: 'agent:main:fixture', assertInvocationCurrent() {} };
  function tools(options = {}, context = actor, apiOptions = {}) {
    const registered = {};
    registerPresentationTools({ registerTool: registration => {
      const tool = registration.create ? registration.create(context) : registration;
      registered[tool.name] = tool;
    }, ...apiOptions }, {
      endpoint: 'https://snfx.invalid/api/frost/boards', token, timeoutMs: 1000,
      fetchImpl: async (url, options) => {
        requests.push({ url: String(url), ...options });
        if (url.pathname.endsWith('/catalog')) {
          return { ok: true, json: async () => fixture };
        }
        if (/\/(?:infrastructure|repository|health|brief)$/.test(url.pathname)) {
          return { ok: true, json: async () => evidenceFixture };
        }
        if (url.pathname.endsWith('/weather')) return { ok: true, json: async () => weatherEvidenceFixture };
        if (url.pathname.endsWith('/envoy-drafts')) return { ok: true, json: async () => queueFixture };
        const board = JSON.parse(options.body).boards[0];
        return { ok: true, json: async () => receipt || {
          accepted: 1, rejected: 0, results: [{ slug: board.slug, agent_key: board.agent_key, visibility: 'private', action: 'created' }],
        } };
      }, ...options,
    });
    return registered;
  }
  {
    const savedBoards = new Map();
    let savedReceipt = null, saveCount = 0, failReceiptStore = false;
    const echoReceipts = createEchoReceiptService({
      getBoard: async slug => savedBoards.get(slug) || null,
      repository: { get: async () => savedReceipt, set: async (_scope, _key, value) => {
        if (failReceiptStore) throw new Error('fixture receipt persistence failed');
        savedReceipt = structuredClone(value);
      } },
    });
    const ingestApp = express();
    ingestApp.use(express.json());
    const normaliseBoard = vm.runInNewContext(
      `${serverFunction('frostSlug')}\n${serverFunction('normaliseFrostBoard')}\nnormaliseFrostBoard`, {
        frostMarkdown: require('../lib/frostMarkdown'), frostSynopsis: require('../lib/frostSynopsis'),
        frostActions: require('../lib/frostActions'), frostExecutiveMetadata: require('../lib/frostExecutiveMetadata'),
        frostBoardProducts: require('../public/js/frost/boardProducts'),
        catalogActionItems: require('../lib/frostBoardActionCatalog').catalogActionItems,
      });
    const ingestStart = source.indexOf("app.post(['/api/frost/boards',");
    const ingestEnd = source.indexOf("\napp.post(\n  '/api/frost/knowledge/documents'", ingestStart);
    assert(ingestStart > 0 && ingestEnd > ingestStart);
    vm.runInNewContext(source.slice(ingestStart, ingestEnd), {
      app: ingestApp, echoReceipts, boardContentHash, Date, console,
      frostIngestLimiter: (_req, _res, next) => next(), requireFrostToken: requireToken,
      normaliseFrostBoard: normaliseBoard, FROST_STATIC_TABS: [], COUNCIL_PERSONA_KEYS: ['echo', 'atlas'],
      communicationModule: { requiresModule: () => false }, productModules: { isEnabled: () => true },
      syncFrostBoardEmbedding: async () => {},
      logger: { security() {}, error() {} },
      dal: { audit: { log() {} }, frost: {
        agents: async () => [],
        upsertBoard: async (board, { createOnly = false } = {}) => {
          if (createOnly && savedBoards.has(board.slug)) return null;
          saveCount++;
          const saved = { slug: board.slug, agent_key: board.agentKey, title: board.title,
            summary: board.summary, body_md: board.bodyMd, visibility: board.visibility,
            metadata: structuredClone(board.metadata), updated_at: new Date(), inserted: !savedBoards.has(board.slug) };
          savedBoards.set(board.slug, saved);
          return saved;
        },
      } },
    });
    ingestApp.use('/api/frost/presentation', createFrostPresentationRouter({
      requireToken, readEnabledWidgets: async () => ['agent-echo', 'agent-atlas'],
      readBoards: async () => [...savedBoards.values()],
    }));
    const receiptGetStart = source.indexOf("  app.get('/api/frost/echo-receipt'");
    const receiptGetEnd = source.indexOf('\n  });', receiptGetStart) + '\n  });'.length;
    assert(receiptGetStart > 0 && receiptGetEnd > receiptGetStart);
    vm.runInNewContext(source.slice(receiptGetStart, receiptGetEnd), {
      app: ingestApp, echoReceipts,
      requireAuth: (req, res, next) => req.headers['x-fixture-session'] === 'yes' ? next() : res.sendStatus(401),
    });
    const fixtureServer = await new Promise(resolve => {
      const listening = ingestApp.listen(0, '127.0.0.1', () => resolve(listening));
    });
    try {
      const endpoint = `http://127.0.0.1:${fixtureServer.address().port}`;
      const requestBoard = (path, body) => fetch(endpoint + path, { method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body) });
      assert.equal((await requestBoard('/api/frost/boards', { create_only: true, boards: [{}] })).status, 400);
      assert.equal((await requestBoard('/api/frost/boards/create-only', { boards: [{}] })).status, 503);
      assert.equal((await requestBoard('/api/frost/boards/create-only',
        { create_only: true, validate_only: true, boards: [{}] })).status, 503);
      assert.equal((await requestBoard('/api/frost/boards/create-only',
        { create_only: true, boards: [{}, {}] })).status, 503);
      assert.equal(saveCount, 0);
      const readReceipt = () => fetch(endpoint + '/api/frost/echo-receipt', { headers: { 'x-fixture-session': 'yes' } });
      assert.equal((await fetch(endpoint + '/api/frost/echo-receipt')).status, 401);
      const missing = await readReceipt();
      assert.match(missing.headers.get('cache-control'), /no-store, private/);
      assert.equal((await missing.json()).state, 'missing');
      const currentTools = tools({ fetchImpl: (url, options) => fetch(endpoint + url.pathname, options) },
        { ...actor, sessionKey: 'agent:main:cron:fixture-job:run:fixture-run' });
      const publish = params => currentTools.presentation_publish_board.execute('fixture', params);
      const assessmentTime = Date.now();
      const assessment = {
        schema_version: 1, headline: 'Actual fixture source assessment',
        as_of: new Date(assessmentTime - 1000).toISOString(),
        stale_after: new Date(Date.now() + 86400000).toISOString(),
        source_sections: [{ id: 'fixture', label: 'Fixture source', source: 'Bounded fixture',
          state: 'available', detail: 'Actual offline fixture observation',
          observed_at: new Date(assessmentTime - 2000).toISOString() }],
        items: [], kpis: [],
      };
      const initialEcho = { persona: 'echo', boardId: 'frost-health', title: 'AI Health',
        summary: 'Measured fixture sources', body_md: '# Read fixture sources', executive: assessment };
      const initialAtlas = { ...initialEcho, persona: 'atlas', boardId: 'research-learning', title: 'Research & Learning' };
      const frost = { ...actor, agentId: 'frost', sessionKey: 'agent:frost:fixture' };
      const createTool = tools({ fetchImpl: (url, options) => fetch(endpoint + url.pathname, options) },
        frost).presentation_publish_board;
      const hook = { ...frost, runId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        getPermissionMode: () => 'guarded' };
      const createBoard = { ...initialAtlas, create_only: true };
      const invokeCreate = async value => {
        const prepared = await createTool.prepareBeforeToolCallParams(value, { toolCallId: 'create', hookContext: hook });
        return createTool.execute('create', createTool.finalizeBeforeToolCallParams(prepared, prepared));
      };
      await assert.rejects(invokeCreate(createBoard), /HTTP 503/);
      assert.equal(saveCount, 0);
      assert.equal(savedBoards.size, 0);
      async function prepareReceipt() {
        const first = await publish(initialEcho);
        await publish(initialAtlas);
        assert.match(first.details.content_hash, /^[a-f0-9]{64}$/);
        assert(Number.isFinite(Date.parse(first.details.revision)));
        const readback = (await currentTools.nexus_brief_inspect.execute('fixture', {})).details;
        assert.equal(readback.coverage.possiblyTruncated, false);
        assert.equal(readback.boards.length, 2);
        const transport = { schema_version: 1, readback_at: readback.checkedAt,
          boards: readback.boards.map(({ slug, revision, content_hash }) => ({ slug, revision, content_hash })) };
        return { ...initialEcho, body_md: initialEcho.body_md + MARKER + JSON.stringify(transport) + '\n-->' };
      }
      const finalEcho = await prepareReceipt();
      const final = (await publish(finalEcho)).details;
      assert.equal(final.echo_receipt.status, 'recorded',
        'Unmodified existing native tool/schema transports the receipt through the real ingest handler');
      assert.equal(final.echo_receipt.receipt.verification, 'saved-content-readback');
      assert.equal((await echoReceipts.read()).state, 'current');
      assert.equal((await (await readReceipt()).json()).state, 'current');
      assert.equal(savedReceipt.boards[0].content_hash, boardContentHash(savedBoards.get(TARGETS[0].slug)));
      const rejected = await prepareReceipt();
      const beforeRejected = saveCount;
      const beforeReceipt = structuredClone(savedReceipt);
      for (const body_md of [
        rejected.body_md.replace('athena:echo-receipt:v1', 'athena:echo-receipt:v2'),
        rejected.body_md + '\nextra text',
        rejected.body_md + MARKER + '{}\n-->',
      ]) {
        await assert.rejects(publish({ ...rejected, body_md }),
          /Athena rejected the ECHO receipt before the board upsert: Receipt transport must be one trailing ECHO receipt block/);
        assert.equal(saveCount, beforeRejected, 'Malformed transport is rejected before the board upsert');
        assert.deepEqual(savedReceipt, beforeReceipt, 'Rejected transport cannot replace the durable receipt');
      }
      await assert.rejects(publish({ ...rejected, body_md: rejected.body_md.replace(/"content_hash":"[a-f0-9]+"/,
        `"content_hash":"${'0'.repeat(64)}"`) }), /did not confirm/);
      assert.equal(saveCount, beforeRejected, 'Invalid proof is rejected before touching the board');
      const uncertain = await prepareReceipt();
      failReceiptStore = true;
      await assert.rejects(publish(uncertain), /HTTP 500/,
        'A saved board without its durable receipt must not report a recorded receipt');
      assert.equal((await echoReceipts.read()).state, 'stale');
    } finally { await new Promise(resolve => fixtureServer.close(resolve)); }
  }
  const registered = tools();
  assert.equal(requests.length, 0,
    'Registering canonical presentation targets must not read widget source data or fetch a catalogue');
  const hooks = [];
  for (const policy of [
    { allowConversationAccess: false },
    { allowConversationAccess: true, allowPromptInjection: false },
    { allowConversationAccess: true },
  ]) {
    tools({}, actor, {
      config: { plugins: { entries: { 'snfx-board-publisher': { hooks: policy } } } },
      on: (...registration) => hooks.push(registration),
    });
  }
  assert.equal(hooks.length, 1, 'Generic prompt guidance must respect both existing hook permissions');
  const [hookName, promptHook, hookOptions] = hooks[0];
  assert.equal(hookName, 'before_prompt_build');
  assert.deepEqual(hookOptions, { requiresToolAuthority: true });
  const privateTripwire = new Proxy({}, { get() { throw Error('Private conversation must not be read'); } });
  assert.equal(promptHook(privateTripwire, {}), undefined);
  assert.equal(promptHook(privateTripwire, { toolAuthority: { allows: () => false } }), undefined);
  const guidance = promptHook(privateTripwire, { toolAuthority: {
    allows: name => name === 'presentation_present_widget', assertActive() {},
  } });
  assert.deepEqual(Object.keys(guidance), ['appendContext'],
    'Authorized prompt-build hooks accept turn context, not appendSystemContext');
  assert.match(guidance.appendContext, /presentation_present_widget/);
  assert.match(guidance.appendContext, /'show weather' or 'show the weather'.*open the weather widget/);
  assert.match(guidance.appendContext, /directly available tool.*never through dispatch_action/);
  assert.match(guidance.appendContext, /not an account inventory/);
  assert.match(guidance.appendContext, /single-sentence acknowledgement only when the user asked to show or open a view/);
  assert.match(guidance.appendContext, /weather or calendar \(for example 'wat voor weer is het', 'what is on my calendar tomorrow'\) is never a display request/);
  assert.match(guidance.appendContext, /Opening a view is optional and never the reply/);
  const calendarGuidance = promptHook(privateTripwire, { toolAuthority: {
    allows: name => ['presentation_present_widget', 'outlook_calendar_read'].includes(name), assertActive() {},
  } });
  assert.match(calendarGuidance.appendContext, /outlook_calendar_read to list calendars, following all continuations/);
  assert.match(calendarGuidance.appendContext, /each calendar the tool permits, including the default calendar/);
  assert.match(calendarGuidance.appendContext, /Follow event continuations/);
  assert.match(calendarGuidance.appendContext, /Report denied, failed or incomplete calendar coverage/);
  assert.match(calendarGuidance.appendContext, /no events only when all relevant permitted calendars were read completely/);
  assert.doesNotMatch(guidance.appendContext, /outlook_calendar_read to list calendars/);
  assert.match(registered.presentation_present_widget.description,
    /Never use it as the answer to a question about weather, calendar/);
  assert.match(guidance.appendContext, /briefing, summary or status question asks for source data/);
  assert.doesNotMatch(guidance.appendContext, /read repository_inspect/,
    'Presentation authority alone must not suggest an unavailable repository operation');
  assert.doesNotMatch(guidance.appendContext, /read weather_inspect/,
    'Presentation authority alone must not suggest an unavailable weather operation');
  assert.doesNotMatch(guidance.appendContext, /frost_navigator/,
    'Presentation authority alone must not grant Navigator');
  const navigatorGuidance = promptHook(privateTripwire, { toolAuthority: {
    allows: name => ['presentation_present_widget', 'frost_navigator'].includes(name), assertActive() {},
  } });
  assert.match(navigatorGuidance.appendContext, /presentation_present_widget.*frost_navigator snapshot and calculate-route/);
  assert.match(navigatorGuidance.appendContext, /report missing location, ambiguity or failure/);
  assert(Buffer.byteLength(guidance.appendContext) < 1500);
  const repositoryGuidance = promptHook(privateTripwire, { toolAuthority: {
    allows: name => ['presentation_present_widget', 'repository_inspect'].includes(name), assertActive() {},
  } });
  assert.match(repositoryGuidance.appendContext, /repository_inspect with \{\}/);
  assert.match(repositoryGuidance.appendContext, /returned facts and coverage limits/);
  assert.match(repositoryGuidance.appendContext, /Never substitute opening the GitHub view or a publication tool/);
  assert(Buffer.byteLength(repositoryGuidance.appendContext) < 1500);
  const weatherGuidance = promptHook(privateTripwire, { toolAuthority: {
    allows: name => ['presentation_present_widget', 'weather_inspect'].includes(name), assertActive() {},
  } });
  assert.match(weatherGuidance.appendContext, /weather_inspect with \{\}/);
  assert.match(weatherGuidance.appendContext, /weather questions without a display request/);
  assert.match(weatherGuidance.appendContext, /without opening a view unless explicitly asked/);
  const hearthGuidance = promptHook(privateTripwire, { agentId: 'hearth', toolAuthority: {
    allows: name => ['presentation_present_widget', 'weather_inspect'].includes(name), assertActive() {},
  } });
  assert.match(hearthGuidance.appendContext, /presentation_present_widget/);
  assert.match(hearthGuidance.appendContext, /show weather.*opens the weather view/);
  assert.match(hearthGuidance.appendContext, /weather_inspect \{\}/);
  assert.match(hearthGuidance.appendContext, /briefings or status, read source data/);
  assert.doesNotMatch(hearthGuidance.appendContext, /repository_inspect/);
  assert(Buffer.byteLength(hearthGuidance.appendContext) < Buffer.byteLength(weatherGuidance.appendContext),
    'HEARTH prompt guidance is shorter without changing other agents');
  assert.throws(() => promptHook(privateTripwire, { toolAuthority: {
    allows: () => true, assertActive() { throw Error('revoked'); },
  } }), /revoked/);
  assert.equal(requests.length, 0, 'Prompt guidance must not inspect source data or fetch a catalogue');
  assert.equal(Object.keys(registered).length, 13);
  assert.deepEqual((await registered.weather_inspect.execute('fixture', {})).details, weatherEvidenceFixture);
  assert.equal(requests.at(-1).url, 'https://snfx.invalid/api/frost/presentation/weather');
  assert.equal(registered.weather_inspect.catalogMode, 'direct-only');
  const beforeWeatherRejection = requests.length;
  await assert.rejects(registered.weather_inspect.execute('fixture', { location: 'Other' }), /Invalid presentation/);
  assert.equal(requests.length, beforeWeatherRejection);
  const savedWeatherEvidence = weatherEvidenceFixture;
  for (const invalid of [{ current: {} }, { fetchedAt: 'invalid' }, { stale: undefined },
    { days: [] }, { hours: [{}] }]) {
    weatherEvidenceFixture = { ...savedWeatherEvidence, ...invalid };
    await assert.rejects(registered.weather_inspect.execute('fixture', {}), /invalid weather evidence/);
  }
  weatherEvidenceFixture = { ...savedWeatherEvidence, stale: true };
  assert.equal((await registered.weather_inspect.execute('fixture', {})).details.stale, true);
  weatherEvidenceFixture = savedWeatherEvidence;
  await assert.rejects(tools({ fetchImpl: async () => ({ ok: false, status: 503 }) })
    .weather_inspect.execute('fixture', {}), /HTTP 503/);
  assert.deepEqual((await registered.envoy_queue_inspect.execute('fixture', {})).details, queueFixture);
  assert.equal(requests.at(-1).url, 'https://snfx.invalid/api/frost/presentation/envoy-drafts');
  assert.equal(requests.at(-1).body, '{}');
  const beforeQueueRejection = requests.length;
  await assert.rejects(registered.envoy_queue_inspect.execute('fixture', { owner: 'other' }), /Invalid presentation/);
  await assert.rejects(tools({}, {}).envoy_queue_inspect.execute('fixture', {}), /Current native invocation/);
  assert.equal(requests.length, beforeQueueRejection);
  let queueActive = true;
  await assert.rejects(tools({ fetchImpl: async () => ({ ok: true, json: async () => {
    queueActive = false;
    return queueFixture;
  } }) }, { ...actor, assertInvocationCurrent() { if (!queueActive) throw Error('Queue invocation revoked'); } })
    .envoy_queue_inspect.execute('fixture', {}), /Queue invocation revoked/);
  const savedQueueFixture = queueFixture;
  queueFixture = { ...queueFixture, drafts: [{ ...queueFixture.drafts[0], content: 'PRIVATE BODY' }] };
  await assert.rejects(registered.envoy_queue_inspect.execute('fixture', {}), /invalid private draft evidence/);
  queueFixture = { ...savedQueueFixture, coverage: { ...savedQueueFixture.coverage, completeQueue: true } };
  await assert.rejects(registered.envoy_queue_inspect.execute('fixture', {}), /invalid private draft evidence/);
  queueFixture = savedQueueFixture;
  await assert.rejects(tools({ fetchImpl: async () => ({ ok: false, status: 503 }) })
    .envoy_queue_inspect.execute('fixture', {}), /HTTP 503/);
  for (const name of ['infrastructure_inspect', 'repository_inspect', 'frost_health_inspect', 'nexus_brief_inspect']) {
    assert.deepEqual((await registered[name].execute('fixture', {})).details, evidenceFixture);
    await assert.rejects(registered[name].execute('fixture', { target: 'other' }), /Invalid presentation/);
  }
  assert.equal(registered.repository_inspect.catalogMode, 'direct-only',
    'The existing bounded repository read must expose its exact schema without deferred discovery');
  assert.equal(registered.frost_health_inspect.catalogMode, 'direct-only',
    'ECHO must read telemetry directly without authorizing discovery or a dispatcher');
  for (const name of ['infrastructure_inspect', 'nexus_brief_inspect']) {
    assert.equal(registered[name].catalogMode, undefined,
      'Direct ECHO telemetry must not change unrelated tool discovery');
  }
  evidenceFixture = { schema_version: 1, checkedAt: 'invalid', sections: [], kpis: [] };
  await assert.rejects(registered.infrastructure_inspect.execute('fixture', {}), /invalid infrastructure evidence/);
  const Ajv = require('ajv');
  const validatePublication = new Ajv({
    strict: false, formats: { 'date-time': true, date: true },
  }).compile(registered.presentation_publish_board.parameters);
  const registerBoard = { persona: 'keeper', boardId: 'source-coverage',
    title: 'Boundries and policies', summary: 'Current register',
    body_md: 'Area | Current rule | Everyday impact | Origin | Last checked',
    executive: { schema_version: 1, headline: 'Current register', items: [],
      as_of: '2026-10-23T06:00:00Z', stale_after: '2026-10-24T06:00:00Z',
      source_sections: [{ id: 'runtime', label: 'Runtime', source: 'Live configuration',
        state: 'available', detail: 'Current native settings', observed_at: '2026-10-23T06:00:00Z' }] } };
  assert.equal(validatePublication(registerBoard), true, JSON.stringify(validatePublication.errors));
  for (const mutate of [
    executive => { delete executive.schema_version; executive.version = 1; },
    executive => { delete executive.source_sections[0].label; executive.source_sections[0].title = 'Runtime'; },
    executive => { executive.source_sections[0].state = 'ok'; },
    executive => { executive.items = [{ id: 'x', type: 'issue', title: 'Check', status: 'ok' }]; },
    executive => { executive.items = [{ id: 'x', type: 'issue', title: 'Check', origin: 'operator' }]; },
  ]) {
    const invalid = structuredClone(registerBoard);
    mutate(invalid.executive);
    assert.equal(validatePublication(invalid), false, 'Reject the invalid shape before a model invokes the tool');
  }
  const invoke = (name, params) => registered[name].execute('tool-fixture', params);
  const compactCatalog = (await invoke('presentation_catalog', {})).details;
  assert.deepEqual(compactCatalog, {
    ...catalog,
    catalog: catalog.catalog.map(({ id, title, enabled }) => ({ id, title, enabled })),
    evidence: Object.fromEntries(Object.entries(catalog.evidence).map(([key, value]) =>
      [key, typeof value === 'string' ? value : { tool: value.tool }])),
  });
  assert.deepEqual((await invoke('presentation_catalog', { detail: 'compact' })).details, compactCatalog);
  assert.deepEqual((await invoke('presentation_catalog', { detail: 'full' })).details, catalog,
    'Complete metadata remains available explicitly; the browser catalog is unchanged');
  assert(Buffer.byteLength(JSON.stringify(compactCatalog)) < 4000,
    'The complete current widget identity catalog must fit a small tool response');
  assert(Buffer.byteLength(JSON.stringify(compactCatalog)) < Buffer.byteLength(JSON.stringify(catalog)) / 2,
    'Default model output must omit most unrelated UI metadata, not merely rename it');
  await assert.rejects(invoke('presentation_catalog', { detail: 'invented' }), /Unknown presentation catalog detail/);
  for (const name of ['presentation_catalog', 'presentation_present_widget',
    'presentation_update_widget', 'presentation_clear_widget']) {
    assert.equal(registered[name].catalogMode, 'direct-only',
      'Small presentation controls expose their exact schemas without deferred discovery');
  }
  assert.equal(registered.presentation_publish_board.catalogMode, undefined,
    'The large board publication schema must remain eligible for native deferral');
  const presentSchema = registered.presentation_present_widget.parameters;
  const validatePresentation = new Ajv().compile(presentSchema);
  const hearthPresent = tools({}, { ...actor, agentId: 'hearth', sessionKey: 'agent:hearth:fixture' })
    .presentation_present_widget;
  const hearthSchema = hearthPresent.parameters;
  const validateHearth = new Ajv().compile(hearthSchema);
  assert.equal(hearthPresent.catalogMode, 'direct-only');
  assert.deepEqual(hearthSchema.properties.widgetId.enum, CATALOG.map(({ id }) => id));
  for (const { id, title } of CATALOG) {
    assert.equal(validateHearth({ widgetId: id, behavior: ['open'] }),
      validatePresentation({ widgetId: id, behavior: ['open'] }), id);
    const normalize = value => value.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (normalize(id) !== normalize(title)) {
      assert(hearthSchema.properties.widgetId.description.includes(`${id}=${title}`), id);
    }
  }
  assert.equal(validateHearth({ widgetId: 'invented', behavior: ['open'] }), false);
  assert.equal(validateHearth({ widgetId: 'clock', behavior: ['delete'] }), false);
  assert(Buffer.byteLength(JSON.stringify(hearthSchema)) < Buffer.byteLength(JSON.stringify(presentSchema)),
    'Only HEARTH receives the compact equivalent target schema');
  assert.equal((await hearthPresent.execute('fixture', { widgetId: 'clock', behavior: ['open'] }))
    .details.acknowledgement, 'Opening the Clock view.');
  await assert.rejects(hearthPresent.execute('fixture', { widgetId: 'weather', behavior: ['open'] }), /disabled/);
  const validateCatalogue = new Ajv().compile(registered.presentation_catalog.parameters);
  assert.equal(validateCatalogue({}), true, 'General view discovery needs no caller/user selector');
  assert.equal(validateCatalogue({ persona: 'keeper', detail: 'compact' }), true);
  for (const persona of ['main', 'frost', 'fixture-user', 'invented']) {
    assert.equal(validateCatalogue({ persona }), false,
      'A caller or user identity is not a valid Council board selector');
  }
  for (const [widgetId, title] of [
    ['microsoft-todo', 'To Do'], ['unifi-cameras', 'Cameras'],
    ['section-metrics', 'Social'], ['clock', 'Clock'],
  ]) {
    assert.equal(validatePresentation({ widgetId, behavior: ['open'] }), true);
    assert.equal(presentSchema.properties.widgetId.oneOf.find(target => target.const === widgetId)?.title, title,
      'The native schema must identify the real view, including titles that cannot be inferred from its ID');
  }
  assert.equal(validatePresentation({ widgetId: 'invented', behavior: ['open'] }), false,
    'Unknown targets must fail the native schema before a model dispatches a request');
  assert(Buffer.byteLength(JSON.stringify(presentSchema.properties.widgetId)) < 4000,
    'The direct target schema must remain bounded rather than copying full widget metadata');
  const keeperCatalog = (await invoke('presentation_catalog', { persona: 'keeper' })).details;
  assert.deepEqual(keeperCatalog.boards.personas, ['keeper']);
  assert.deepEqual(keeperCatalog.boards.targets.map(target => target.id), ['source-coverage']);
  assert.deepEqual((await invoke('presentation_catalog', { persona: 'pulse' })).details.boards.targets.map(target => target.id), ['wellbeing-trends']);
  assert.equal(keeperCatalog.catalog, undefined);
  assert(Buffer.byteLength(JSON.stringify(keeperCatalog)) < 1500, 'Scoped catalogue must stay bounded');
  const nexusCatalog = (await invoke('presentation_catalog', { persona: 'nexus' })).details;
  assert.deepEqual(nexusCatalog.boards.targets.map(target => target.id), ['daily-brief']);
  assert.deepEqual((await invoke('presentation_catalog', { persona: 'hearth' })).details.boards.targets.map(target => target.id),
    ['wealth-risk', 'ai-spend', 'wellbeing-trends']);
  await assert.rejects(invoke('presentation_catalog', { persona: 'invented' }), /Unknown Council persona/);
  for (const widgetId of ['clock', 'browser-tasks', 'curator-galaxy', 'agent-grid']) {
    const shown = await invoke('presentation_present_widget', { widgetId, behavior: ['open', 'highlight'] });
    assert.equal(shown.details.status, 'requested', 'Never claim the browser rendered');
    assert.equal(shown.details.presentation.type, 'widget.present');
    assert.equal(shown.details.presentation.version, 1);
    assert.equal(shown.details.presentation.widgetId, widgetId);
    assert.equal(shown.details.acknowledgement, `Opening the ${CATALOG.find(widget => widget.id === widgetId).title} view.`,
      'The final acknowledgement must describe the requested view, not assert source freshness or offer more work');
  }
  await assert.rejects(invoke('presentation_present_widget', { widgetId: 'weather', behavior: ['open'] }), /disabled/);
  assert.match(registered.presentation_present_widget.description, /'Show weather' means open the weather widget/);
  fixture = { ...catalog, catalog: catalog.catalog.map(widget =>
    widget.id === 'weather' ? { ...widget, enabled: true } : widget) };
  const beforeWeatherPresentation = requests.length;
  const shownWeather = await invoke('presentation_present_widget', { widgetId: 'weather', behavior: ['open'] });
  assert.equal(shownWeather.details.presentation.widgetId, 'weather');
  assert.equal(shownWeather.details.status, 'requested');
  assert.equal(shownWeather.details.acknowledgement, 'Opening the Weather view.');
  assert.deepEqual(requests.slice(beforeWeatherPresentation).map(request => new URL(request.url).pathname),
    ['/api/frost/presentation/catalog'], 'Showing weather must not read or invent weather data');
  fixture = catalog;
  await assert.rejects(invoke('presentation_present_widget', { widgetId: 'invented', behavior: ['open'] }), /Unknown/);
  await assert.rejects(invoke('presentation_present_widget', { widgetId: 'clock', behavior: ['delete'] }), /not allowed/);
  await assert.rejects(invoke('presentation_present_widget', { widgetId: 'clock', behavior: ['open'], html: '<b>x</b>' }), /Invalid/);
  await assert.rejects(invoke('presentation_present_widget', { widgetId: 'clock', behavior: ['open'], requestId: 'spoofed' }), /Invalid/);
  for (const name of ['presentation_update_widget', 'presentation_clear_widget']) {
    const schema = new Ajv().compile(registered[name].parameters);
    assert.equal(schema({ widgetId: 'agent-grid' }), true);
    assert.equal(schema({ widgetId: 'agent-grid', data: {} }), false);
    assert.equal(schema({}), false);
    const response = await invoke(name, { widgetId: 'agent-grid' });
    assert.equal(response.details.status, 'requested', 'Tool emission cannot certify browser application');
    assert.equal(response.details.presentation.type, name.includes('update') ? 'widget.update' : 'widget.clear');
    assert.equal(response.details.presentation.behavior, undefined);
    for (const field of ['data', 'html', 'runId', 'sessionKey', 'owner', 'behavior']) {
      await assert.rejects(invoke(name, { widgetId: 'agent-grid', [field]: 'forged' }), /Invalid/);
    }
    for (const context of [{}, { ...actor, agentId: '' }, { ...actor, sessionKey: '' },
      { ...actor, assertInvocationCurrent: undefined }]) {
      await assert.rejects(tools({}, context)[name].execute('x', { widgetId: 'agent-grid' }),
        /native session invocation context/);
    }
    await assert.rejects(tools({}, { ...actor, assertInvocationCurrent() { throw new Error('Retired'); } })[name]
      .execute('x', { widgetId: 'agent-grid' }), /Retired/);
    let checks = 0;
    await assert.rejects(tools({}, { ...actor, assertInvocationCurrent() {
      if (++checks > 1) throw new Error('Retired after catalog');
    } })[name].execute('x', { widgetId: 'agent-grid' }), /Retired after catalog/);
    await assert.rejects(invoke(name, { widgetId: 'weather' }), /unavailable|disabled/);
  }
  await assert.rejects(invoke('presentation_update_widget', { widgetId: 'browser-tasks' }), /unavailable/);
  const board = { persona: 'grid', boardId: 'actions', title: 'Measured health',
    summary: 'One service unavailable', body_md: '# Measured health\nNo external action taken.',
    executive: { schema_version: 1, headline: 'One service unavailable',
      as_of: '2026-10-23T06:00:00Z', stale_after: '2026-10-24T06:00:00Z', source_sections: [],
      kpis: [{ id: 'unavailable', label: 'Unavailable services', value: '1', status: 'bad' }] } };
  assert.equal((await invoke('presentation_publish_board', board)).details.status, 'persisted');
  const payload = JSON.parse(requests.at(-1).body).boards[0];
  assert.equal(payload.slug, 'openclaw-grid-presentation-actions');
  assert.equal(payload.title, 'Actions', 'A producer headline must not rename the catalogue product');
  assert.equal(payload.visibility, 'private');
  assert.equal(payload.metadata.trust_domain, 'private');
  assert.equal(payload.agent_key, 'grid');
  assert.equal(payload.metadata.acting_agent_id, 'main', 'Persona grouping must not impersonate worker execution');
  assert.equal(payload.metadata.agentId, 'main');
  assert.equal(payload.metadata.sessionKey, actor.sessionKey);
  assert.equal(payload.metadata.executive.kpis[0].value, '1');
  {
    let mode = 'guarded', admitted = false, writes = 0, conflict = false;
    const frost = { ...actor, agentId: 'frost', sessionKey: 'agent:frost:fixture' };
    const permission = () => mode;
    permission.withCurrent = async consume => {
      admitted = true;
      try { consume(mode); } finally { admitted = false; }
    };
    const hook = { ...frost, runId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      getPermissionMode: permission };
    const create = { ...board, boardId: 'boundary-watch', create_only: true };
    const createTool = tools({ fetchImpl: async (url, options) => {
      if (url.pathname.endsWith('/catalog')) return { ok: true, json: async () => catalog };
      assert.equal(admitted, true, 'The board write starts inside current native permission');
      assert.equal(url.pathname, '/api/frost/boards/create-only');
      writes++;
      const request = JSON.parse(options.body);
      assert.equal(request.create_only, true);
      assert.equal(request.boards[0].metadata.acting_agent_id, 'frost');
      assert.equal(request.boards[0].metadata.runId, hook.runId);
      const saved = { slug: request.boards[0].slug, agent_key: 'grid', visibility: 'private', action: 'created' };
      return { ok: true, json: async () => conflict
        ? { success: false, create_only: true, accepted: 0, rejected: 1, results: [],
          errors: [{ slug: saved.slug, code: 'board_exists' }] }
        : { success: true, create_only: true, accepted: 1, rejected: 0, results: [saved] } };
    } }, frost).presentation_publish_board;
    const prepare = () => createTool.prepareBeforeToolCallParams(create, { toolCallId: 'call', hookContext: hook });
    const finalize = async () => {
      const input = await prepare();
      return createTool.finalizeBeforeToolCallParams(input, input);
    };
    await assert.rejects(createTool.execute('call', create), /native invocation binding/);
    const modified = await prepare();
    assert.throws(() => createTool.finalizeBeforeToolCallParams({ ...modified, body_md: 'changed' }, modified),
      /input changed/);
    assert.throws(() => createTool.finalizeBeforeToolCallParams(create, board), /native invocation binding/);
    const restricted = await finalize();
    mode = 'read-only';
    await assert.rejects(createTool.execute('call', restricted), /permission denied/);
    assert.equal(writes, 0);
    mode = 'guarded';
    const result = await createTool.execute('call', await finalize());
    assert.equal(result.details.action, 'created');
    assert.equal(writes, 1);
    conflict = true;
    await assert.rejects(createTool.execute('call', await finalize()), /refused without overwriting/);
    assert.equal(writes, 2);
    hook.getPermissionMode = async () => 'guarded';
    await assert.rejects(prepare(), /permission unavailable/);
    const oldServer = tools({ fetchImpl: async url => url.pathname.endsWith('/catalog')
      ? { ok: true, json: async () => catalog } : { ok: false, status: 404 } }, frost).presentation_publish_board;
    hook.getPermissionMode = () => 'guarded';
    const oldPrepared = await oldServer.prepareBeforeToolCallParams(create, { toolCallId: 'old', hookContext: hook });
    await assert.rejects(oldServer.execute('old', oldServer.finalizeBeforeToolCallParams(oldPrepared, oldPrepared)),
      /HTTP 404/, 'An older server must not receive the legacy upsert request');
  }
  await assert.rejects(invoke('presentation_publish_board', { ...board, persona: 'nexus', boardId: 'communication' }),
    /Unknown|not found|unavailable|canonical/i);
  for (const mutate of [
    (executive, future) => { executive.as_of = future; executive.stale_after = new Date(Date.parse(future) + 3600000).toISOString(); },
    (executive, future) => { executive.kpis[0].measured_at = future; },
  ]) {
    const invalid = structuredClone(board);
    mutate(invalid.executive, new Date(Date.now() + 3600000).toISOString());
    const before = requests.filter(request => request.url.endsWith('/boards')).length;
    await assert.rejects(invoke('presentation_publish_board', invalid), /cannot be in the future.*Current UTC/);
    assert.equal(requests.filter(request => request.url.endsWith('/boards')).length, before,
      'A future-dated observation must not be persisted as fresh evidence');
  }
  const offsetBoard = structuredClone(board);
  offsetBoard.executive.as_of = '2026-10-23T08:00:00+02:00';
  await invoke('presentation_publish_board', offsetBoard);
  assert.equal(JSON.parse(requests.at(-1).body).boards[0].metadata.executive.as_of, '2026-10-23T06:00:00.000Z');
  for (const [persona, boardId] of [['sentinel', 'sentinel'],
    ['keeper', 'openclaw-frost-private-source-coverage'], ['grid', 'repository-status'],
    ['grid', 'infrastructure-pulse'], ['grid', 'graphs-insights'],
    ['curator', 'media-pulse'], ['atlas', 'cto-pulse'],
    ['hearth', 'communication'], ['hearth', 'household-pulse']]) {
    const invalid = { ...board, persona, boardId };
    const before = requests.filter(request => request.url.endsWith('/boards')).length;
    await assert.rejects(invoke('presentation_publish_board', invalid), /Canonical|no private board/);
    assert.equal(requests.filter(request => request.url.endsWith('/boards')).length, before,
      'A wrong product must never create another board');
  }
  const withoutExecutive = { ...board };
  delete withoutExecutive.executive;
  assert.equal(validatePublication(withoutExecutive), false);
  await assert.rejects(invoke('presentation_publish_board', withoutExecutive), /Executive headline/);
  // ENVOY was merged into ATLAS: its draft queue is the canonical atlas/draft-queue board.
  const preview = { agent: 'envoy', status: 'preview', title: 'A public-source candidate',
    body: 'A bounded public learning, not protected work context.', sources: ['https://example.org/report'],
    approval_required: true, scheduled_at: null, published: false };
  const candidateBoard = { ...board, persona: 'atlas', boardId: 'draft-queue', draft_previews: [preview] };
  assert.equal(validatePublication(candidateBoard), true);
  await invoke('presentation_publish_board', candidateBoard);
  const candidatePayload = JSON.parse(requests.at(-1).body).boards[0];
  assert.equal(candidatePayload.metadata.action_items.length, 1);
  assert.equal(candidatePayload.metadata.action_items[0].capability, 'linkedin.scheduler.draft');
  assert.equal(candidatePayload.source_path, 'openclaw:presentation:atlas:draft-queue');
  assert.equal(candidatePayload.metadata.action_items[0].immediate, false);
  await assert.rejects(invoke('presentation_publish_board', { ...candidateBoard, persona: 'grid' }), /private ENVOY draft queue/);
  await assert.rejects(invoke('presentation_publish_board', { ...candidateBoard,
    draft_previews: [{ ...preview, published: true }] }), /Invalid or duplicate/);
  await assert.rejects(invoke('presentation_publish_board', { ...candidateBoard,
    draft_previews: [preview, preview] }), /Invalid or duplicate/);
  await assert.rejects(invoke('presentation_publish_board', { ...board, persona: 'scout' }), /Unknown Council/);
  await assert.rejects(invoke('presentation_publish_board', { ...board, visibility: 'public' }), /Invalid/);
  await assert.rejects(invoke('presentation_publish_board', { ...board, executive: {
    schema_version: 1, items: [{ id: 'x', type: 'decision', title: 'Decide', action_id: 'execute' }],
  } }), /cannot create action bindings/);
  await assert.rejects(invoke('presentation_publish_board', { ...board, executive: {
    schema_version: 1, kpis: [{ id: 'x', label: 'Bad link', value: '1', url: 'javascript:alert(1)' }],
  } }), /invalid URL/);
  const echoBoard = { ...board, persona: 'echo', boardId: 'frost-health' };
  const echoSlug = 'openclaw-echo-presentation-frost-health';
  const transportError = 'Receipt transport must be one trailing ECHO receipt block';
  const confirmedRejection = { success: true, accepted: 0, rejected: 1, results: [],
    errors: [{ slug: echoSlug, error: transportError }] };
  receipt = confirmedRejection;
  await assert.rejects(invoke('presentation_publish_board', echoBoard), /rejected the ECHO receipt before the board upsert/);
  for (const ambiguous of [
    { ...confirmedRejection, success: false },
    { ...confirmedRejection, accepted: 1 },
    { ...confirmedRejection, results: [{}] },
    { ...confirmedRejection, errors: [{ slug: 'other', error: transportError }] },
    { ...confirmedRejection, errors: [{ slug: echoSlug, error: 'untrusted error' }] },
    { ...confirmedRejection, errors: [...confirmedRejection.errors, confirmedRejection.errors[0]] },
  ]) {
    receipt = ambiguous;
    await assert.rejects(invoke('presentation_publish_board', echoBoard), /did not confirm.*may already be stored/);
  }
  receipt = confirmedRejection;
  await assert.rejects(invoke('presentation_publish_board', board), /did not confirm.*may already be stored/);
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

  const evidenceApp = express();
  evidenceApp.use(express.json());
  let evidenceReads = 0, failEvidence = false;
  evidenceApp.use(createFrostPresentationRouter({
    requireToken, readEnabledWidgets: () => [],
    readInfrastructure: async () => {
      evidenceReads++;
      if (failEvidence) throw new Error('planted read failure');
      return { checkedAt: new Date().toISOString(), sections: [], kpis: [] };
    },
    readEnvoyDrafts: async () => {
      evidenceReads++;
      if (failEvidence) throw new Error('planted draft read failure');
      return savedQueueFixture;
    },
    logger: { error() {} },
  }));
  const evidenceServer = await new Promise(resolve => {
    const listener = evidenceApp.listen(0, '127.0.0.1', () => resolve(listener));
  });
  try {
    const url = `http://127.0.0.1:${evidenceServer.address().port}/infrastructure`;
    const readEvidence = (body, authorization = `Bearer ${token}`) => fetch(url, {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal((await readEvidence({}, '')).status, 401);
    assert.equal((await readEvidence({ target: 'arbitrary-host' })).status, 400);
    assert.equal(evidenceReads, 0);
    const observed = await readEvidence({});
    assert.equal(observed.status, 200);
    assert.match(observed.headers.get('cache-control'), /no-store/);
    failEvidence = true;
    assert.equal((await readEvidence({})).status, 503);
    const queueUrl = url.replace('/infrastructure', '/envoy-drafts');
    const queueRead = (body, authorization = `Bearer ${token}`) => fetch(queueUrl, {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const beforeQueueRead = evidenceReads;
    assert.equal((await queueRead({}, '')).status, 401);
    assert.equal((await queueRead({ owner: 'other' })).status, 400);
    assert.equal(evidenceReads, beforeQueueRead);
    assert.equal((await queueRead({})).status, 503, 'A failed draft read cannot return an empty queue');
    failEvidence = false;
    assert.deepEqual(await (await queueRead({})).json(), savedQueueFixture);
  } finally { await new Promise(resolve => evidenceServer.close(resolve)); }

  const { repositoryBoardEvidence } = require('../lib/repositoryBoardEvidence');
  const observedPaths = [];
  let githubStatus = 200;
  let headStatus = 200;
  let headRuns = { total_count: 1, workflow_runs: [{
    name: 'Current-head CI', head_sha: 'a'.repeat(40), status: 'completed', conclusion: 'success',
    html_url: 'https://github.com/fixture/repository/actions/runs/12',
  }] };
  const readRepository = () => repositoryBoardEvidence({
    repository: 'fixture/repository', token: 'fixture-not-a-credential',
    fetchImpl: async (url, options) => {
      assert.equal(options.redirect, 'error');
      observedPaths.push(url);
      const status = url.includes('/actions/runs?head_sha=') ? headStatus : githubStatus;
      return { ok: status === 200, status, async json() {
        if (url.endsWith('/repository')) return { full_name: 'fixture/repository',
          default_branch: 'feature/ref', html_url: 'https://github.com/fixture/repository' };
        if (url.includes('/commits/')) return { sha: 'a'.repeat(40) };
        if (url.includes('/issues?')) return [{ number: 1, title: 'Actual issue',
          html_url: 'https://github.com/fixture/repository/issues/1' }];
        if (url.includes('/actions/runs?head_sha=')) return headRuns;
        return { workflow_runs: [] };
      } };
    },
  });
  const repository = await readRepository();
  assert.equal(repository.sha, 'a'.repeat(40));
  assert.equal(repository.ref, 'feature/ref');
  assert.equal(repository.changes[0].number, 1);
  assert.equal(repository.checks.length, 0, 'Recent activity can omit a run for the current head');
  assert.equal(repository.currentHeadChecks.runs[0].conclusion, 'success');
  assert.equal(repository.currentHeadChecks.truncated, false);
  assert.equal(repository.sections.find(section => section.id === 'current-head-workflows').state, 'available');
  assert(observedPaths.some(url => url.endsWith(`/actions/runs?head_sha=${'a'.repeat(40)}&per_page=5`)));
  assert(observedPaths.some(url => url.includes('/commits/feature%2Fref')));
  assert(observedPaths.every(url => url.startsWith('https://api.github.com/repos/fixture/repository')));
  headRuns = { total_count: 0, workflow_runs: [] };
  assert.equal((await readRepository()).currentHeadChecks.total, 0, 'An exact successful empty query is not an unavailable source');
  headRuns = { total_count: 6, workflow_runs: [{
    head_sha: 'a'.repeat(40), name: 'CI', status: 'in_progress', conclusion: null,
  }] };
  assert.equal((await readRepository()).currentHeadChecks.truncated, true);
  headRuns.workflow_runs[0].head_sha = 'b'.repeat(40);
  await assert.rejects(readRepository(), /invalid current-head workflow evidence/);
  headRuns = { workflow_runs: [] };
  await assert.rejects(readRepository(), /invalid current-head workflow evidence/);
  headStatus = 403;
  await assert.rejects(readRepository(), /HTTP 403/, 'Denied current-head evidence must not become an empty successful result');
  githubStatus = 403;
  await assert.rejects(readRepository(), /HTTP 403/);
  await assert.rejects(repositoryBoardEvidence({ repository: '', token: '' }), /Configure the repository/);
  console.log('Frost runtime presentation: authenticated catalog, existing widget events, private typed boards and failing controls passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
