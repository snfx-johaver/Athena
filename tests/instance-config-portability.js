'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const contentSections = require('../lib/contentSections');
const metadata = require('../lib/siteMetadata');
const { validateHomeAssistantWidgetConfig } = require('../lib/homeAssistantWidgetConfig');
const { homeWidgetUpdate, preserveHomeWidgetSettings } = require('../lib/homeAutomationConfig');
const { controlWidgetSettings } = require('../lib/controlWidgetModels');
const catalog = require('../lib/widgetCatalog');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const server = read('server.js');
const admin = read('public/js/admin.js');
const html = read('public/admin/index.html');
function shippedFunction(source, name, indent = '  ') {
  const match = source.match(new RegExp(`^${indent}(?:async )?function ${name}\\([^]*?^${indent}\\}`, 'm'));
  assert.ok(match, `Execute shipped ${name}`);
  return match[0];
}
function route(source, method, url) {
  const start = source.indexOf(`app.${method}('${url}',`);
  const end = source.indexOf('\n});', start);
  assert.ok(start >= 0 && end > start, `Execute shipped ${url}`);
  return source.slice(start, end + 4);
}
function response() {
  return {
    statusCode: 200, payload: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
    set() { return this; }, send(payload) { this.payload = payload; return this; },
  };
}
const plain = value => JSON.parse(JSON.stringify(value));
function node() {
  return {
    value: '', checked: false, dataset: {}, style: {}, childNodes: [], listeners: {},
    classList: { add() {}, remove() {} },
    addEventListener(name, handler) { this.listeners[name] = handler; },
    setAttribute(name, value) { this[name] = value; },
    removeAttribute(name) { delete this[name]; },
    replaceChildren(...children) { this.childNodes = children; },
    appendChild(child) { this.childNodes.push(child); },
    append(...children) { this.childNodes.push(...children); },
    querySelectorAll() { return []; },
    querySelector() { return node(); },
    cloneNode() { return node(); },
  };
}

function metadataContract(source = metadata) {
  const generic = source.renderSiteIndex(read('public/index.html'), {});
  assert.match(generic, /<title>Athena<\/title>/);
  assert.doesNotMatch(generic, /snfx\.nl|haverkort|licdn\.com|>CTO<|>DAD<|>NERD<|role-company[^>]*>Microsoft/i);
  assert.throws(() => source.renderSiteIndex('<title>No slot</title>', {}), /exactly one/);
  const saved = source.sanitizeSiteMetadata({
    title: 'Local <owner> & "$&"', author: 'Private local profile', siteUrl: 'https://site.example.test/',
    image: '/images/portrait.webp', description: '<script>not markup</script>',
  });
  const rendered = source.renderSiteMetadata({ seo: saved }, { systemName: 'Custom instance' });
  assert.match(rendered, /Local &lt;owner&gt; &amp; &quot;\$&amp;&quot;/);
  assert.match(rendered, /https:\/\/site.example.test\/images\/portrait.webp/);
  assert.match(rendered, /&lt;script&gt;not markup&lt;\/script&gt;/);
  assert.doesNotMatch(rendered, /<script>|Person|snfx\.nl/);
  assert.match(source.renderSiteMetadata({}, { systemName: 'Local name', subtitle: 'Local subtitle' }), /<title>Local name<\/title>/);
  for (const image of ['javascript:alert(1)', '//foreign.example/test', '/\\foreign.example', 'https://a:b@site.example/a', '/white space']) {
    assert.throws(() => source.sanitizeSiteMetadata({ image }));
  }
  for (const siteUrl of ['https://user:pass@site.example', 'https://site.example/path', 'https://site.example?query', 'data:text/html,evil']) {
    assert.throws(() => source.sanitizeSiteMetadata({ siteUrl }));
  }
  assert.equal(metadata.aboutImageSource({}), "'self'");
  const content = { sections: [{ id: 'about', visible: true, photo: 'https://photos.example.test/path.webp' }] };
  assert.equal(metadata.aboutImageSource(content), 'https://photos.example.test');
  content.sections[0].authOnly = true;
  assert.equal(metadata.aboutImageSource(content), "'self'", 'A private photo origin must not leak in an anonymous CSP');
  assert.equal(metadata.aboutImageSource(content, true), 'https://photos.example.test');
  const policy = server.match(/imgSrc: (\[[^]*?\]),\n\s+mediaSrc:/)?.[1];
  assert.ok(policy, 'Configured images must be wired into the actual image policy');
  let current = content;
  const sources = new Function('aboutImageSource', 'readJSON', `return ${policy}`)(metadata.aboutImageSource, () => current);
  const middleware = require('helmet').contentSecurityPolicy({ directives: { imgSrc: sources } });
  const emitted = {};
  middleware({ session: { authenticated: true } }, { setHeader: (name, value) => { emitted[name] = value; } }, () => {});
  assert.match(emitted['Content-Security-Policy'], /img-src [^;]*https:\/\/photos.example.test/);
  assert.doesNotMatch(emitted['Content-Security-Policy'], /photos\.example\.test\.\*|https:;/);
  current = {};
  middleware({ session: {} }, { setHeader: (name, value) => { emitted[name] = value; } }, () => {});
  assert.doesNotMatch(emitted['Content-Security-Policy'], /photos\.example\.test/);
}

async function adminContentContract() {
  let stored = contentSections.sanitizeContent({
    hero: { title: 'Existing local hero' },
    seo: { title: 'Existing private installation', author: 'Local author', siteUrl: 'https://site.example.test' },
    sections: [{ id: 'about', label: 'About', template: 'about', title: 'Retained hidden heading',
      body: '<p>Local bio</p>', photo: '/uploads/portrait.webp', photoAlt: 'Local portrait', roles: ['Builder'], company: 'Local company',
      navImage: '/images/agents/envoy.png' }],
  }).content;
  const oldClient = { hero: stored.hero, sections: [{ id: 'about', body: 'Edited bio' }] };
  const preserved = contentSections.sanitizeContent(oldClient, stored);
  assert.deepEqual(preserved.errors, []);
  assert.deepEqual(preserved.content.seo, stored.seo);
  assert.equal(preserved.content.sections[0].photo, stored.sections[0].photo);
  assert.deepEqual(preserved.content.sections[0].roles, ['Builder']);
  const partial = contentSections.mergeSectionPatch(stored.sections[0], { body: 'Partial edit' });
  assert.equal(partial.photo, '/uploads/portrait.webp');

  let handler;
  let writes = 0;
  const context = vm.createContext({
    app: { put: (...args) => { handler = args.at(-1); } },
    requireAuth() {}, verifyCsrf() {}, contentSections, productModules: { compositionError: () => null },
    readJSON: () => stored, writeJSON: (_name, value) => { stored = plain(value); writes++; },
    dal: { audit: { log() {} } }, console: { log() {} },
    syncSiteContentEmbeddings: async () => {}, previewPublicScrub: () => [],
  });
  vm.runInContext(shippedFunction(server, 'contentSanitiseError', '') + '\n'
    + route(server, 'put', '/api/admin/content'), context);
  const nodes = new Map();
  const byId = id => {
    assert.ok(html.includes(`id="${id}"`), 'Control must exist in shipped Admin: ' + id);
    if (!nodes.has(id)) nodes.set(id, node());
    return nodes.get(id);
  };
  let pages;
  const ui = vm.createContext({
    window: { SNFXNavigationImages: require('../public/utils/navigationImages'),
      SNFXCommunication: require('../public/js/communication/config') },
    document: { getElementById: byId }, console,
    sectionTitleFallbacks: {}, sectionVersions: {}, builtinPages: new Set(['about']),
    currentCustomPages: {}, storedSections: {}, customPageEditors: {}, groupedCommunicationSections: [],
    heroMainTitleEditor: null, heroTitleEditor: null, heroSubtitleEditor: null, aboutEditor: null,
    renderPageManager: value => { pages = value; }, getPageData: () => pages,
    renderCustomPageEditors() {}, showPublicScrubWarning() {}, headers: () => ({ 'X-CSRF-Token': 'fixture' }),
    sectionFields: () => ({ title: false, body: true }), pageDisplayLabel: value => value,
    createSectionEditors: (_selector, values) => values.map(value => ({ root: { innerHTML: value.content || '' } })),
    setTimeout() {}, refreshSocialPreviewImage() {},
    fetch: async (url, options) => {
      if (url === '/api/content?editor=1') return { ok: true, json: async () => structuredClone(stored) };
      assert.equal(url, '/api/admin/content');
      assert.equal(options.method, 'PUT');
      assert.equal(options.headers['X-CSRF-Token'], 'fixture');
      const res = response();
      await handler({ body: JSON.parse(options.body), session: { username: 'fixture' } }, res);
      return { ok: res.statusCode === 200, json: async () => res.payload };
    },
  });
  for (const name of ['loadContent', 'buildSectionPayload', 'saveContentAndLayout']) {
    vm.runInContext(shippedFunction(admin, name), ui);
  }
  await ui.loadContent();
  assert.equal(byId('ce-seo-title').value, stored.seo.title);
  assert.equal(byId('ce-about-photo').value, '/uploads/portrait.webp');
  assert.equal(byId('ce-about-roles').value, 'Builder');
  byId('ce-seo-title').value = 'Changed local SEO';
  byId('ce-about-roles').value = 'Builder\nMaker';
  await ui.saveContentAndLayout({ currentTarget: { ...node(), id: 'save-content-btn' } });
  assert.equal(writes, 1);
  assert.equal(stored.seo.title, 'Changed local SEO');
  assert.equal(stored.seo.author, 'Local author');
  assert.equal(stored.sections[0].navImage, '/images/agents/envoy.png');
  assert.deepEqual(stored.sections[0].roles, ['Builder', 'Maker']);
  assert.equal(stored.sections[0].title, 'Retained hidden heading');
  await ui.loadContent();
  assert.equal(byId('ce-about-roles').value, 'Builder\nMaker');
  const before = structuredClone(stored);
  byId('ce-seo-image').value = 'javascript:alert(1)';
  await ui.saveContentAndLayout({ currentTarget: { ...node(), id: 'save-content-btn' } });
  assert.match(byId('content-status').textContent, /Rejected seo: Image URL/);
  assert.deepEqual(stored, before);
  assert.equal(writes, 1);
  const bad = response();
  await handler({ body: { seo: { image: 'javascript:alert(1)' } } }, bad);
  assert.equal(bad.statusCode, 400);
  assert.deepEqual(stored, before);
  assert.equal(writes, 1);
}

async function widgetAdminContract() {
  let settings = {
    frostWidgets: { enabled: ['home-assistant'], homeAssistantUrl: 'https://home.example.test',
      homeAssistantMapping: { shoppingListEntity: 'todo.local' },
      controlWidgets: controlWidgetSettings({ quality: 'eco', currency: 'EUR' }),
      homeAssistantMcpUrlEncrypted: 'stored-url', homeAssistantMcpTokenEncrypted: 'stored-token',
      githubTokenEncrypted: 'stored-github', githubRepository: 'local/project' },
    integrations: { msClientId: 'existing-local-id' },
  };
  const secrets = { 'stored-url': 'https://mcp.example.test', 'stored-token': 'local-token', 'stored-github': 'ghp_fixture' };
  let handler;
  let writes = 0;
  let homeInstalled = true;
  const context = vm.createContext({
    app: { put: (...args) => { handler = args.at(-1); } }, requireAuth() {}, verifyCsrf() {},
    WIDGET_CATALOG: catalog.CATALOG, WIDGET_CATALOG_VERSION: catalog.WIDGET_CATALOG_VERSION,
    normalizeWidgetIds: catalog.normalizeEnabled, normalizeWidgetHttpUrl: catalog.normalizeHttpUrl,
    readJSON: () => structuredClone(settings), normalizeSettingsStore: value => ({ settings: value }),
    process: { env: {} }, validateHomeAssistantWidgetConfig, controlWidgetSettings,
    homeWidgetUpdate, preserveHomeWidgetSettings,
    decrypt: value => secrets[value] || '', encrypt: value => Object.keys(secrets).find(key => secrets[key] === value),
    applyWeatherUpdate: (value, patch) => ({ ...value, ...patch }),
    persistSettingsForRequest: async (_req, _res, value) => { settings = plain(value); writes++; return true; },
    clearMcpCatalogueCache() {}, dal: { audit: { log() {} } },
    productModules: { isEnabled: () => homeInstalled,
      widgetInstalled: id => homeInstalled || !['home-assistant', 'audi', 'unifi-cameras', 'system-security'].includes(id),
      widgetModule: id => ['home-assistant', 'audi', 'unifi-cameras', 'system-security'].includes(id) ? 'home-automation' : null,
      widgetEnabled: () => true },
  });
  vm.runInContext(route(server, 'put', '/api/admin/frost/widgets'), context);
  const nodes = new Map();
  const byId = id => {
    if (id.endsWith('-settings-template')) return null;
    assert.ok(html.includes(`id="${id}"`), 'Widget control must exist: ' + id);
    if (!nodes.has(id)) nodes.set(id, node());
    return nodes.get(id);
  };
  let communicationInstalled = false;
  let dedicatedHomeMcpConfigured = true;
  let responseCatalog = [{ id: 'home-assistant' }];
  const ui = vm.createContext({
    document: { getElementById: byId, createElement: node, querySelectorAll: selector => selector.includes('home-automation')
      ? [{ dataset: { widgetId: 'home-assistant' } }] : [] },
    widgetsLoaded: false, csrfToken: 'fixture', headers: () => ({ 'X-CSRF-Token': ui.csrfToken }), setTimeout() {},
    productModuleDefinitions: require('../lib/productModules').DEFINITIONS,
    moduleInstalled: id => id === 'home-automation' ? homeInstalled : id === 'communication' && communicationInstalled,
    fetchCsrf: async () => { ui.csrfToken = 'refreshed-fixture'; },
    fetch: async (url, options) => {
      if (url === '/api/admin/frost/widgets' && options.method !== 'PUT') return { ok: true, json: async () => ({
        enabled: settings.frostWidgets.enabled, catalog: responseCatalog,
        settings: { ...settings.frostWidgets, homeAssistantMcpUrlConfigured: dedicatedHomeMcpConfigured,
          homeAssistantMcpTokenConfigured: dedicatedHomeMcpConfigured },
      }) };
      assert.equal(url, '/api/admin/frost/widgets');
      assert.equal(options.headers['X-CSRF-Token'], ui.csrfToken);
      const res = response();
      await handler({ body: JSON.parse(options.body), session: { username: 'fixture' } }, res);
      return { ok: res.statusCode === 200, json: async () => res.payload };
    },
  });
  const loadWidgets = shippedFunction(admin, 'loadWidgets');
  const todoImports = loadWidgets.match(/await import\('\/js\/frost\/microsoftTodoAdmin\.js\?v=\d+'\)/g) || [];
  assert.equal(todoImports.length, 1, 'Inject only the versioned browser module-loader boundary');
  const [todoImport] = todoImports;
  const navigatorImports = loadWidgets.match(/await import\('\/js\/frost\/navigatorAdmin\.js\?v=\d+'\)/g) || [];
  assert.equal(navigatorImports.length, 1, 'Inject only the versioned Navigator module-loader boundary');
  const [navigatorImport] = navigatorImports;
  const infrastructureImports = loadWidgets.match(/await import\('\/js\/frost\/infrastructureAdmin\.js\?v=\d+'\)/g) || [];
  assert.equal(infrastructureImports.length, 1, 'Inject only the versioned Infrastructure module-loader boundary');
  const [infrastructureImport] = infrastructureImports;
  let todoMounts = 0;
  let navigatorMounts = 0;
  let todoHeaders;
  let navigatorHeaders;
  ui.todoAdminModule = { mountMicrosoftTodoAdmin(root, headers) {
    assert.equal(root, byId('widgets-list'));
    todoHeaders = headers;
    todoMounts++;
  } };
  ui.navigatorAdminModule = { mountNavigatorAdmin(root, headers) {
    assert.equal(root, byId('widgets-list'));
    navigatorHeaders = headers;
    navigatorMounts++;
  } };
  ui.infrastructureAdminModule = { mountInfrastructureAdmin() {} };
  vm.runInContext(shippedFunction(admin, 'createAdminHelp') + '\n'
    + shippedFunction(admin, 'initAdminHelp') + '\n'
    + loadWidgets.replace(todoImport, 'todoAdminModule').replace(navigatorImport, 'navigatorAdminModule')
      .replace(infrastructureImport, 'infrastructureAdminModule'), ui);
  const start = admin.indexOf("  document.getElementById('save-widgets-btn').addEventListener");
  const end = admin.indexOf("\n  document.querySelectorAll('.sidebar-link", start);
  assert.ok(end > start);
  vm.runInContext(shippedFunction(admin, 'saveWidgets') + '\n' + admin.slice(start, end), ui);
  await ui.loadWidgets();
  assert.equal(ui.widgetsLoaded, true);
  assert.equal(todoMounts, 1, 'Existing widget setup also mounts Microsoft account setup');
  assert.equal(navigatorMounts, 1, 'Existing widget setup also mounts private Navigator setup');
  assert.equal((await todoHeaders())['X-CSRF-Token'], 'fixture');
  assert.equal((await todoHeaders(true))['X-CSRF-Token'], 'refreshed-fixture');
  assert.equal((await navigatorHeaders())['X-CSRF-Token'], 'refreshed-fixture');
  assert.equal(byId('widget-home-assistant-mcp-url').value, '');
  assert.equal(byId('widget-home-assistant-mcp-url').placeholder, 'Dedicated override configured');
  assert.equal(byId('widget-home-assistant-mcp-token').placeholder, 'Dedicated token configured');
  assert.deepEqual(JSON.parse(byId('widget-home-assistant-mapping').value), { shoppingListEntity: 'todo.local' });
  const { vehicleMapping: _mapping, ...sharedSettings } = settings.frostWidgets.controlWidgets;
  assert.deepEqual(JSON.parse(byId('widget-control-settings').value), sharedSettings);
  byId('widget-home-assistant-mapping').value = JSON.stringify({ badges: [{ entity: 'light.local', name: 'Local lights' }] });
  const controlSettings = controlWidgetSettings({ quality: 'cinematic', period: 'month', currency: 'EUR',
    budgets: { month: 100 }, vehicleMapping: { batterySoc: 'sensor.local_battery' } });
  byId('widget-control-settings').value = JSON.stringify(controlSettings);
  byId('widget-vehicle-mapping').value = JSON.stringify(controlSettings.vehicleMapping);
  await byId('save-home-automation-btn').listeners.click({ currentTarget: { id: 'save-home-automation-btn' } });
  assert.equal(writes, 1);
  assert.equal(settings.frostWidgets.homeAssistantMapping.badges[0].entity, 'light.local');
  assert.equal(settings.frostWidgets.controlWidgets.quality, 'eco', 'Home save must not save unrelated widget edits');
  const { vehicleMapping: _vehicleMapping, ...updatedSharedSettings } = controlSettings;
  byId('widget-control-settings').value = JSON.stringify(updatedSharedSettings);
  await byId('save-widgets-btn').listeners.click({ currentTarget: { id: 'save-widgets-btn' } });
  assert.equal(writes, 2);
  assert.equal(settings.frostWidgets.widgetCatalogVersion, catalog.WIDGET_CATALOG_VERSION);
  assert(settings.frostWidgets.enabled.includes('home-assistant'), 'shared widget saves preserve Home availability');
  assert.deepEqual(settings.frostWidgets.controlWidgets, controlSettings);
  assert.equal(settings.frostWidgets.homeAssistantMcpTokenEncrypted, 'stored-token');
  assert.equal(settings.frostWidgets.homeAssistantMcpUrlEncrypted, 'stored-url');
  assert.equal(settings.frostWidgets.githubTokenEncrypted, 'stored-github');
  assert.equal(settings.integrations.msClientId, 'existing-local-id');
  for (const controlWidgets of [[], false, '']) {
    const invalidControl = response();
    await handler({ body: { enabled: [], scope: 'widgets', controlWidgets } }, invalidControl);
    assert.equal(invalidControl.statusCode, 400, 'Partial settings merge must not turn non-objects into valid defaults');
    assert.equal(writes, 2);
  }
  const saved = structuredClone(settings.frostWidgets.homeAssistantMapping);
  const oldClient = response();
  await handler({ body: { enabled: ['home-assistant'] }, session: { username: 'fixture' } }, oldClient);
  assert.equal(oldClient.statusCode, 200);
  assert.deepEqual(settings.frostWidgets.homeAssistantMapping, saved, 'Old clients must retain locally saved mapping');
  assert.deepEqual(settings.frostWidgets.controlWidgets, controlSettings, 'Old clients must retain control widget settings');
  const before = structuredClone(settings);
  const invalid = response();
  await handler({ body: { enabled: ['home-assistant'], homeAssistantMapping: { shoppingListEntity: 'not-an-entity' } } }, invalid);
  assert.equal(invalid.statusCode, 400);
  assert.deepEqual(settings, before);
  const count = writes;
  byId('widget-home-assistant-mapping').value = '{broken';
  await byId('save-home-automation-btn').listeners.click({ currentTarget: { id: 'save-home-automation-btn' } });
  assert.match(byId('home-automation-widgets-status').textContent, /JSON|property name/i);
  assert.equal(writes, count, 'Invalid JSON must visibly fail before a request');
  await byId('save-widgets-btn').listeners.click({ currentTarget: { id: 'save-widgets-btn' } });
  assert.equal(writes, count + 1, 'Broken Home JSON must not block independent widget saves');
  byId('widget-home-assistant-mapping').value = JSON.stringify(saved);
  byId('widget-control-settings').value = JSON.stringify({ quality: 'unsupported' });
  await byId('save-widgets-btn').listeners.click({ currentTarget: { id: 'save-widgets-btn' } });
  assert.match(byId('widgets-status').textContent, /Invalid quality/);
  assert.equal(writes, count + 1, 'Invalid control widget settings must not persist');
  assert.deepEqual(settings.frostWidgets.controlWidgets, controlSettings);
  homeInstalled = false;
  const uninstalledSave = response();
  await handler({ body: { enabled: ['clock'] }, session: { username: 'fixture' } }, uninstalledSave);
  assert.equal(uninstalledSave.statusCode, 200);
  assert(settings.frostWidgets.enabled.includes('home-assistant'), 'Saving visible widgets must retain uninstalled module preferences');
  assert.deepEqual(settings.frostWidgets.homeAssistantMapping, saved);
  communicationInstalled = true;
  dedicatedHomeMcpConfigured = false;
  responseCatalog = ['calendar', 'microsoft-todo', 'calls', 'agent-nexus', 'home-assistant'].map(id => ({ id }));
  await ui.loadWidgets();
  assert.equal(ui.widgetsLoaded, true);
  assert.equal(byId('widget-home-assistant-mcp-url').placeholder, 'No dedicated override');
  assert.equal(byId('widget-home-assistant-mcp-token').placeholder, 'No dedicated token');
  const descendants = element => [element, ...(element.childNodes || []).flatMap(descendants)];
  const links = descendants(byId('widgets-list')).filter(element => element.href === '#integrations/communication');
  assert.equal(links.length, 4, 'All related widgets link to their shared module setup, without moving unrelated setup');
}

function homeAutomationStatusContract() {
  const nodes = new Map();
  const byId = id => {
    if (!nodes.has(id)) nodes.set(id, node());
    return nodes.get(id);
  };
  const context = vm.createContext({ document: {
    getElementById: byId, createElement: node, createElementNS: node,
  } });
  vm.runInContext(shippedFunction(admin, 'showHomeAutomation'), context);
  const input = {
    provider: 'companion',
    connection: {
      configured: true, connected: true, companionVersion: '1.0',
      lastSuccessfulUpdate: '2026-01-01T12:00:00Z',
      reconfigureUrl: 'https://home.example.test/config',
      groups: { home: 2, lights: 5, vehicles: 1, environment: 3 },
      coverage: {
        home: { configured: true, available: 2, total: 2, complete: true },
        lights: { configured: true, available: 4, total: 5, complete: false },
        vehicles: { configured: true, available: 1, total: 1, complete: true },
        environment: { configured: true, available: 3, total: 3, complete: true },
      },
    },
    cameras: { status: 'unverified', description: 'Refresh to check Protect.' },
    readiness: { home: 'ready', lights: 'partial', energy: 'not-configured',
      car: 'ready', security: 'unavailable', cameras: 'unverified' },
  };
  const descendants = element => [element, ...(element.childNodes || []).flatMap(descendants)];
  context.showHomeAutomation(input);
  const rendered = descendants(byId('home-automation-provider-status'));
  const text = rendered.map(item => item.textContent).filter(Boolean);
  assert(text.includes('4 / 5 sources available'));
  assert(!text.some(value => value.includes('/ true')));
  assert(text.includes('Partial'));
  assert(text.includes('Environment'));
  assert(text.includes('Refresh to check Protect.'));
  assert.equal(byId('home-automation-pair').disabled, true);
  assert.equal(byId('home-automation-disconnect').disabled, false);
  assert.equal(byId('home-automation-reconfigure').href, input.connection.reconfigureUrl);
  input.connection.connected = false;
  input.connection.configured = false;
  input.connection.reconfigureUrl = null;
  input.connection.coverage.lights = { configured: true, complete: false };
  context.showHomeAutomation(input);
  const fallback = descendants(byId('home-automation-provider-status')).map(item => item.textContent).filter(Boolean);
  assert(fallback.includes('Not paired'));
  assert(fallback.includes('5 exposed sources'));
  assert.equal(byId('home-automation-pair').disabled, false);
  assert.equal(byId('home-automation-disconnect').disabled, true);
  assert.equal(byId('home-automation-reconfigure').hidden, true);
}

async function dalContract(source = read('migrate/dal.js')) {
  const localRequire = createRequire(path.join(root, 'migrate', 'dal.js'));
  const env = {};
  let options;
  let count = '0';
  const context = vm.createContext({
    module: { exports: {} }, process: { env }, console: { log() {} }, Buffer,
    require: name => name === 'pg' ? { Pool: class {
      constructor(value) { options = value; }
      on() {}
      async query() { return { rows: [{ count }] }; }
    } } : localRequire(name),
  });
  vm.runInContext(source, context);
  const dal = context.module.exports;
  dal.getPool();
  assert.equal(options.user, 'snfx', 'Fresh checkout cannot assume the owner database role');
  vm.runInContext('pool = null; process.env.PG_USER = "custom-role";', context);
  dal.getPool();
  assert.equal(options.user, 'custom-role', 'Explicit deployment DB role remains authoritative');
  await assert.rejects(dal.users.ensureAdmin(), /INITIAL_ADMIN_PASSWORD/);
  let created;
  dal.users.createUser = async (...args) => { created = args; };
  env.INITIAL_ADMIN_PASSWORD = 'not-a-real-password';
  await dal.users.ensureAdmin();
  assert.equal(created[0], 'admin');
  env.INITIAL_ADMIN_USERNAME = 'custom-admin';
  await dal.users.ensureAdmin();
  assert.equal(created[0], 'custom-admin');
  created = null;
  count = '1';
  delete env.INITIAL_ADMIN_PASSWORD;
  await dal.users.ensureAdmin();
  assert.equal(created, null, 'Existing users must never be reseeded');
}

function aboutContract(source = read('public/js/app.js')) {
  const nodes = new Map(['about-presentation', 'about-photo', 'about-roles'].map(id => [id, node()]));
  for (const item of nodes.values()) item.parentElement = node();
  const context = vm.createContext({
    document: { getElementById: id => nodes.get(id), createElement: node },
    window: { snfxLinkUrl: require('../lib/linkUrl') },
  });
  vm.runInContext(shippedFunction(source, 'renderAboutPresentation'), context);
  context.renderAboutPresentation();
  assert.equal(nodes.get('about-presentation').hidden, true);
  assert.equal(nodes.get('about-presentation').style.display, 'none', 'Responsive flex styles must not reveal an unconfigured photo');
  assert.equal(nodes.get('about-presentation').parentElement.style.gridTemplateColumns, '1fr');
  context.renderAboutPresentation({ photo: '/uploads/local.webp', photoAlt: 'Local', roles: ['<img onerror=bad()>'], company: 'Company' });
  assert.equal(nodes.get('about-photo').src, '/uploads/local.webp');
  assert.equal(nodes.get('about-photo').alt, 'Local');
  assert.equal(nodes.get('about-roles').childNodes[0].textContent, '<img onerror=bad()>');
  assert.equal(nodes.get('about-presentation').hidden, false);
  assert.equal(nodes.get('about-presentation').parentElement.style.gridTemplateColumns, '');
  context.renderAboutPresentation({ photo: 'javascript:alert(1)' });
  assert.equal(nodes.get('about-photo').src, undefined);
  assert.equal(nodes.get('about-photo').parentElement.hidden, true);
  assert.equal(nodes.get('about-roles').childNodes.length, 0);
}

async function main() {
  metadataContract();
  aboutContract();
  await adminContentContract();
  await widgetAdminContract();
  homeAutomationStatusContract();
  await dalContract();
  const mutatedDal = read('migrate/dal.js').replace("user: process.env.PG_USER || 'snfx'", "user: process.env.PG_USER || 'homeadmin'");
  assert.notEqual(mutatedDal, read('migrate/dal.js'));
  await assert.rejects(dalContract(mutatedDal), /Fresh checkout/);
  assert.throws(() => metadataContract({
    ...metadata, renderSiteIndex: (...args) => metadata.renderSiteIndex(...args).replace('Athena', 'www.snfx.nl'),
  }), /Athena/);
  const app = read('public/js/app.js');
  const mutation = app.replace("container.style.display = container.hidden ? 'none' : '';", 'container.style.display = "";');
  assert.notEqual(mutation, app);
  assert.throws(() => aboutContract(mutation), /Responsive flex/);
  for (const url of ['/sitemap.xml', '/robots.txt']) {
    let handler;
    let content = { sections: [] };
    const ctx = vm.createContext({
      app: { get: (...args) => { handler = args.at(-1); } },
      readJSON: () => content, sanitizeSiteMetadata: metadata.sanitizeSiteMetadata, escapeMetadata: metadata.escape,
      require: () => ({ CANONICAL_ORIGIN: '' }),
    });
    vm.runInContext(route(server, 'get', url), ctx);
    const res = { ...response(), type() { return this; } };
    handler({ headers: { host: 'spoofed.example' } }, res);
    if (url === '/sitemap.xml') assert.equal(res.statusCode, 424);
    else assert.doesNotMatch(res.payload, /Sitemap:/);
    content = { seo: { siteUrl: 'https://local.example.test' }, sections: [
      { id: 'public', visible: true }, { id: 'private', visible: true, authOnly: true },
    ] };
    handler({ headers: { host: 'spoofed.example' } }, res);
    assert.match(res.payload, /https:\/\/local.example.test/);
    assert.doesNotMatch(res.payload, /spoofed\.example|snfx\.nl|#private/);
  }
  assert.match(read('lib/keeperOntology.js'), /https:\/\/www\.snfx\.nl\/ontology\/keeper#/,
    'Persisted ontology identifiers are deliberately stable, not network defaults');
  console.log('Instance portability: shipped Admin/content/mapping round trips, saved values/secrets preservation, metadata escaping, About rendering, DAL fail-closed and planted controls passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
