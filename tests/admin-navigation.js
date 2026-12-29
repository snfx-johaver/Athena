'use strict';

const assert = require('assert');
const vm = require('node:vm');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'admin', 'index.html'), 'utf8')
  .replace(/<span data-assistant-name>([^<]*)<\/span>/g, '$1');
const publicHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public', 'css', 'admin.css'), 'utf8');
const publicCss = fs.readFileSync(path.join(root, 'public', 'css', 'style.css'), 'utf8');
const architectureCss = fs.readFileSync(path.join(root, 'public', 'apps', 'architecture', 'architecture.css'), 'utf8');
const componentsCss = fs.readFileSync(path.join(root, 'public', 'ui', 'styles', 'components.css'), 'utf8');
const navigationCss = fs.readFileSync(path.join(root, 'public', 'ui', 'styles', 'navigation.css'), 'utf8');
const js = fs.readFileSync(path.join(root, 'public', 'js', 'admin.js'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}`);
    throw error;
  }
}

console.log('Admin navigation');

test('Content, Boards, Widgets and Integrations headings stay plain without changing content cards', () => {
  const assertPlainHeadings = (markup, styles) => {
    for (const id of ['content', 'command', 'widgets', 'integrations']) {
      const classes = markup.match(new RegExp(`id="panel-${id}">\\s*<div class="([^"]+)"`))?.[1].split(/\s+/);
      assert(classes?.includes('panel-header-sticky'), `${id} retains its header behavior`);
      assert(classes.includes('panel-header-plain'), `${id} uses the plain header surface`);
      assert(!classes.includes('content-block'), `${id} must not use a content card`);
    }
    const plainRule = styles.match(/#admin-dashboard \.panel-header-sticky\.panel-header-plain\s*\{([^}]+)\}/)?.[1];
    assert(plainRule, 'plain header styling exists');
    for (const declaration of ['background: transparent', '-webkit-backdrop-filter: none',
      'backdrop-filter: none', 'border: 0', 'border-radius: 0', 'box-shadow: none']) {
      assert(plainRule.includes(declaration), `plain header requires ${declaration}`);
    }
    assert.match(styles, /\[data-theme="light"\] \.content-block\s*\{[^}]*background:\s*var\(--card-bg\)/);
  };
  assertPlainHeadings(html, css);
  const cardHeading = html.replace('panel-header-sticky panel-header-plain', 'panel-header-sticky panel-header-plain content-block');
  assert.notStrictEqual(cardHeading, html);
  assert.throws(() => assertPlainHeadings(cardHeading, css), /must not use a content card/);
  const glassHeading = css.replace(/(\.panel-header-sticky\.panel-header-plain\s*\{\s*)background: transparent/, '$1background: var(--surface-glass-strong)');
  assert.notStrictEqual(glassHeading, css);
  assert.throws(() => assertPlainHeadings(html, glassHeading), /plain header requires background: transparent/);
});

test('database storage names wrap without colliding with fixed row counts', () => {
  const rule = selector => css.match(new RegExp(selector + '\\s*\\{([^}]+)\\}'))?.[1] || '';
  assert.match(rule('\\.dash-storage-details'), /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(rule('\\.dash-storage-chip'), /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+max-content/);
  assert.match(rule('\\.dash-storage-chip-name'), /overflow-wrap:\s*anywhere/);
  assert.match(rule('\\.dash-storage-chip-val'), /white-space:\s*nowrap/);
  assert.match(rule('\\.dash-storage-chip-val'), /font-variant-numeric:\s*tabular-nums/);
});

async function checkAppearanceNavigation() {
  const nodes = new Map();
  function node() {
    const classes = new Set();
    return { dataset: {}, classList: {
      toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
      contains: name => classes.has(name), add() {}, remove() {} },
      setAttribute() {}, removeAttribute() {} };
  }
  for (const id of [...html.matchAll(/id="([^"]+)"/g)].map(match => match[1])) nodes.set(id, node());
  const links = [...html.matchAll(/class="sidebar-link[^"]*" data-panel="([^"]+)"/g)]
    .map(match => ({ ...node(), dataset: { panel: match[1] } }));
  const primaryLinks = [...html.matchAll(/data-admin-group="([^"]+)"/g)]
    .map(match => ({ ...node(), dataset: { adminGroup: match[1] } }));
  const tablists = [...html.matchAll(/data-admin-tabs="([^"]+)"/g)]
    .map(match => ({ ...node(), dataset: { adminTabs: match[1] } }));
  let hash = '#appearance';
  let securityLoads = 0;
  const context = {
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    document: {
      dispatchEvent() {},
      getElementById: id => nodes.get(id),
      querySelectorAll: selector => selector.startsWith('.sidebar-link') ? links
        : selector === '.admin-primary-link' ? primaryLinks
        : selector === '[data-admin-tabs]' ? tablists
        : selector === '.panel' ? [...nodes].filter(([id]) => id.startsWith('panel-')).map(([, value]) => value) : [],
      querySelector: selector => {
        const panel = selector.match(/data-panel="([^"]+)"/)?.[1];
        return panel ? links.find(link => link.dataset.panel === panel) : null;
      },
    },
    window: {
      location: { get hash() { return hash; } },
      history: { replaceState: (_state, _title, value) => { hash = value; } },
      scrollTo() {}, setTimeout: callback => callback(),
      SNFXTime: { ready: Promise.resolve() },
      SNFXAccountSecurity: { load() { securityLoads++; } },
    },
    closeMobileMenu() {},
    loadDashboard() {}, loadContent() {}, loadPosts() {}, loadSettings() {}, loadIntegrations() {}, loadDatabaseSettings() {},
    loadProductModules: async () => {},
    activateIntegrationGroup() {},
    refreshCopilotAccount() {}, loadWidgets() {}, loadUsers() {},
  };
  const activate = js.match(/^  function activateAdminPanel\([^]*?^  \}/m)?.[0];
  const dashboard = js.match(/^  async function showDashboard\([^]*?^  \}/m)?.[0];
  const navigate = js.match(/^  function navigateAdminHash\([^]*?^  \}/m)?.[0];
  assert(activate && dashboard && navigate);
  const groups = js.match(/^  const adminPanelGroups = \{[^]*?^  \};/m)?.[0];
  const labels = js.match(/^  const panelLabels = \{[^]*?^  \};/m)?.[0];
  assert(groups && labels);
  vm.runInNewContext([groups, labels, activate, navigate, dashboard].join('\n'), context);
  for (const link of links) link.click = () => context.activateAdminPanel(link.dataset.panel);
  await context.showDashboard();
  assert.strictEqual(securityLoads, 1);
  assert.strictEqual(hash, '#design');
  assert.strictEqual(nodes.get('admin-current-panel').textContent, 'Layout & Theme');
  hash = '#appearance';
  context.activateAdminPanel('appearance');
  assert.strictEqual(hash, '#design');
  assert.strictEqual(nodes.has('panel-appearance'), false);
  for (const panel of ['content', 'layout', 'blog', 'design', 'appearance']) {
    context.activateAdminPanel(panel);
    assert.deepStrictEqual(primaryLinks.filter(link => link.classList.contains('active'))
      .map(link => link.dataset.adminGroup), ['content']);
    assert.deepStrictEqual(tablists.filter(tablist => !tablist.hidden)
      .map(tablist => tablist.dataset.adminTabs), ['content']);
    assert.strictEqual(nodes.get('admin-dashboard').classList.contains('has-section-tabs'), true);
    const resolvedPanel = panel === 'appearance' ? 'design' : panel;
    assert.strictEqual(hash, '#' + resolvedPanel);
    assert(links.filter(link => link.dataset.panel === resolvedPanel)
      .every(link => link.classList.contains('active')));
  }
  passed++;
  console.log('  ✓ old appearance links activate Theme after module discovery and on direct navigation');
}

test('admin pages are excluded from search indexing without hiding the public site', () => {
  assert.match(html, /<meta name="robots" content="noindex, nofollow, noarchive, nosnippet"\s*\/>/);
  assert.match(publicHtml, /<meta name="robots" content="index, follow"\s*\/>/);
  assert.match(server, /function sendNoIndexHtml\(res, filePath\)[\s\S]*?X-Robots-Tag['"], ['"]noindex, nofollow, noarchive, nosnippet/);
  for (const route of ['/admin', '/myspace', '/myspace/:path']) {
    const escaped = route.replace(/[/:]/g, '\\$&');
    assert.match(
      server,
      new RegExp(`app\\.get\\('${escaped}'[\\s\\S]*?sendNoIndexHtml\\(res,`),
      `${route} must use the noindex response helper`,
    );
  }
});

test('database storage reports exact row counts rather than stale planner estimates', () => {
  const route = server.match(/app\.get\('\/api\/admin\/db-stats'[\s\S]*?\n\}\);/);
  assert(route, 'database stats route is missing');
  assert.match(route[0], /SELECT COUNT\(\*\)::bigint AS row_count FROM/);
  assert.doesNotMatch(route[0], /n_live_tup/);
});

test('public-style primary navigation delegates child pages to tabs', () => {
  const topbar = html.match(/<header class="[^"]*\badmin-topbar\b[^"]*">([\s\S]*?)<\/header>/);
  assert(topbar, 'admin topbar is missing');
  assert.doesNotMatch(topbar[1], /<details|<summary|admin-topnav-menu/);
  for (const group of ['Overview', 'Content &amp; Layout', 'Frost', 'Integrations', 'Operations', 'Administration']) {
    assert(topbar[1].includes(`>${group}</a>`), `missing ${group} primary link`);
  }
  const tabs = html.match(/<nav class="admin-section-tabs"[\s\S]*?<\/nav>/);
  assert(tabs, 'admin section tabs are missing');
  const linkedPanels = Array.from(tabs[0].matchAll(/data-panel="([^"]+)"/g), match => match[1]);
  linkedPanels.push(...Array.from(topbar[1].matchAll(/data-default-panel="([^"]+)"/g), match => match[1]));
  const panelIds = Array.from(html.matchAll(/id="panel-([^"]+)"/g), match => match[1]);
  assert.deepStrictEqual(
    [...new Set(linkedPanels)].sort(),
    [...new Set(panelIds)].sort(),
    'top navigation and tabs must expose every admin panel'
  );
  const operations = tabs[0].match(/data-admin-tabs="operations"[^>]*>([\s\S]*?)<\/div>/)?.[1];
  assert.deepStrictEqual([...operations.matchAll(/data-panel="([^"]+)"/g)].map(match => match[1]),
    ['logs', 'session-archive', 'audit']);
  assert.match(js, /'session-archive': 'operations'/);
  assert.match(js, /'session-archive': 'Session History'/);
  assert(js.includes("tablist.hidden = tablist.dataset.adminTabs !== activeGroup"));
  assert(js.includes("const hasSectionTabs = activeGroup !== 'overview';"));
  assert(js.includes("classList.toggle('has-section-tabs', hasSectionTabs)"));
});

test('Content and Layout includes page order and theme as peer subsections', () => {
  const content = html.match(/data-admin-tabs="content"[\s\S]*?<\/div>/)?.[0];
  assert.deepStrictEqual([...content.matchAll(/data-panel="([^"]+)"/g)].map(match => match[1]),
    ['content', 'layout', 'blog', 'design']);
  assert.match(content, /data-panel="design">Layout &amp; Theme/);
  assert.match(js, /layout: 'content'/);
  assert.match(js, /design: 'content'/);
  assert.doesNotMatch(html, /data-admin-tabs="appearance"/);
  assert.doesNotMatch(html, /data-admin-group="appearance"/);
  const contentMenu = html.slice(html.indexOf('<div class="sidebar-group-label">Content'),
    html.indexOf('<div class="sidebar-group-label">Frost'));
  assert.match(contentMenu, /data-panel="layout"/);
  assert.match(contentMenu, /data-panel="design">Layout &amp; Theme/);
});

test('all Admin submenus use primary menu typography and remain scrollable on phones', () => {
  const primary = navigationCss.match(/\.snfx-nav-links > a\s*\{([^}]+)\}/)?.[1];
  const submenu = css.match(/\.admin-section-tablist \.sidebar-link\s*\{([^}]+)\}/)?.[1];
  assert(primary && submenu, 'actual primary and submenu typography rules exist');
  for (const property of ['font-family', 'font-size', 'font-weight']) {
    const value = body => body.match(new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+);`))?.[1];
    assert(value(primary), `primary menu declares ${property}`);
    assert.strictEqual(value(submenu), value(primary), `submenu matches primary ${property}`);
  }
  assert.match(css, /\.admin-section-tablist\s*\{[^}]*max-width:\s*100%[^}]*overflow-x:\s*auto/);
  assert.match(css, /\.admin-section-tablist \.sidebar-link\s*\{[^}]*flex:\s*0 0 auto[^}]*white-space:\s*nowrap/);
  assert.match(css, /\.admin-section-tablist \.sidebar-link\[hidden\]\s*\{[^}]*display:\s*none/);
  const mobile = css.slice(css.indexOf('@media (max-width: 768px) {', css.indexOf('.admin-section-tabs {')));
  assert.doesNotMatch(mobile, /\.admin-section-tabs\s*\{[^}]*display:\s*none/);
  assert.match(mobile, /\.admin-section-tablist \.sidebar-link\s*\{[^}]*min-height:\s*44px/);
  assert.match(mobile, /#admin-dashboard\.has-section-tabs \.admin-main\s*\{[^}]*padding-top:[^;]*var\(--admin-section-tabs-height\)/);
});

test('Boards, Architecture, Media and Social menus match primary navigation typography at every width', () => {
  const primary = navigationCss.match(/\.snfx-nav-links > a\s*\{([^}]+)\}/)[1];
  const declaration = (body, property) => body.match(new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+);`))?.[1];
  for (const [source, selector] of [[publicCss, 'fcc-tab'], [publicCss, 'kmt-tab'],
    [publicCss, 'social-view-link'], [architectureCss, 'arch-tab']]) {
    const rules = [...source.matchAll(new RegExp(`(?:^|\\n)\\s*\\.${selector}\\s*(?:,\\s*\\.[\\w-]+\\s*)*\\{([^}]+)\\}`, 'g'))];
    assert(rules.length > 0, `${selector} has a typography rule`);
    for (const property of ['font-family', 'font-size', 'font-weight']) {
      assert.strictEqual(declaration(rules[0][1], property), declaration(primary, property),
        `${selector} matches primary navigation ${property}`);
      for (const rule of rules.slice(1)) {
        const override = declaration(rule[1], property);
        if (override !== undefined) assert.strictEqual(override, declaration(primary, property),
          `${selector} keeps primary navigation ${property} on mobile and at different densities`);
      }
    }
  }
});

test('integrations include the unified GitHub category without a redundant Connections layer', () => {
  for (const group of ['assistant', 'github', 'voice', 'communication', 'media', 'home-automation', 'tools', 'social', 'analytics', 'database']) {
    assert(html.includes(`data-integration-group="${group}"`), `missing ${group} integration tab`);
    assert(html.includes(`data-integration-section="${group}"`), `missing ${group} integration content`);
  }
  const integrationPanel = html.match(/id="panel-integrations"([\s\S]*?)<!-- Frost Widgets Panel -->/);
  assert(integrationPanel, 'integration panel is missing');
  const blocks = Array.from(integrationPanel[1].matchAll(/<(?:div|section) class="content-block"([^>]*)>/g));
  assert.strictEqual(blocks.length, 28, 'GitHub and browser Spotify each add one dedicated settings card without duplicates');
  assert(blocks.every(match => /data-integration-section=/.test(match[1])), 'every integration card must be categorized');
  assert.doesNotMatch(html, /id="panel-database"/);
  const tabs = html.match(/<nav class="admin-section-tabs"[\s\S]*?<\/nav>/)?.[0];
  const integrations = tabs?.match(/<div class="admin-section-tablist integration-section-nav"[^>]*data-admin-tabs="connections"[^>]*>([\s\S]*?)<\/div>/)?.[1];
  assert(integrations, 'Integration categories use the shared top submenu bar');
  assert.deepStrictEqual([...integrations.matchAll(/data-integration-group="([^"]+)"/g)].map(match => match[1]),
    ['assistant', 'github', 'voice', 'communication', 'media', 'home-automation', 'tools', 'social', 'analytics', 'database']);
  assert.doesNotMatch(integrationPanel[1], /class="integration-section-nav"/);
  for (const [id, group] of [['int-tts-provider', 'voice'], ['int-elevenlabs-key', 'voice'],
    ['int-elevenlabs-check', 'voice'], ['int-stt-fallback', 'voice'], ['int-azure-speech-key', 'voice'],
    ['int-azure-speech-region', 'voice'], ['int-azure-speech-locales', 'voice'], ['int-writing-url', 'assistant'],
    ['db-emb-enabled', 'assistant'], ['db-li-client-id', 'social'], ['db-ig-client-id', 'social'],
    ['int-ga-id', 'analytics'], ['db-pg-host', 'database'], ['db-redis-host', 'database'],
    ['int-connections-enabled', 'tools'], ['int-sabnzbd-monitoring', 'media'], ['int-spotify-browser-client-id', 'media'],
    ['communication-admin', 'communication']]) {
    const before = html.slice(0, html.indexOf(`id="${id}"`));
    const card = [...before.matchAll(/<(?:div|section) class="content-block"[^>]*data-integration-section="([^"]+)"/g)].at(-1);
    assert.strictEqual(card?.[1], group, id + ' belongs to its functional category');
    assert.strictEqual(html.split(`id="${id}"`).length, 2, 'field stays unique: ' + id);
  }
});

test('Sound & Music owns wake configuration without duplicating integration fields', () => {
  const musicPanel = html.match(/id="panel-music"([\s\S]*?)(?=<div class="panel"|$)/)?.[1];
  assert(musicPanel, 'Sound & Music panel is missing');
  const integrationPanel = html.match(/id="panel-integrations"([\s\S]*?)<!-- Frost Widgets Panel -->/)[1];
  for (const id of ['int-voice-trigger-mode', 'int-prelistener-silence', 'wake-configurator']) {
    assert(musicPanel.includes(`id="${id}"`), `${id} belongs to Sound & Music`);
    assert(!integrationPanel.includes(`id="${id}"`), `${id} must not remain in Integrations`);
    assert.strictEqual(html.split(`id="${id}"`).length, 2, `field stays unique: ${id}`);
  }
  assert(musicPanel.includes('id="int-voice-follow-up-enabled"'), 'follow-up listening belongs to the wake save');
  assert(musicPanel.includes('id="int-voice-follow-up-seconds"'), 'follow-up timing belongs to the wake save');
  assert.doesNotMatch(musicPanel, /id="save-follow-up-btn"|id="follow-up-status"/,
    'follow-up listening must not have a separate save');
});

test('Twilio and the phone widget remain native-owned and do not acquire ATHENA credentials', () => {
  const providers = fs.readFileSync(path.join(root, 'public', 'js', 'communication', 'providersAdmin.js'), 'utf8');
  const callsWidget = fs.readFileSync(path.join(root, 'public', 'js', 'frost', 'callsWidget.js'), 'utf8');
  const router = fs.readFileSync(path.join(root, 'lib', 'turnRouter.js'), 'utf8');
  const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(providers, /Uses existing OpenClaw channels and Voice Call setup/);
  assert.match(providers, /Credentials, webhooks, allowed destinations and retention stay in the existing native configuration/);
  assert.doesNotMatch(providers, /twilioApiKey|accountSid|authToken/i,
    'the Admin provider card must not copy Twilio credentials');
  assert.match(callsWidget, /Initiation was not confirmed\. Do not retry/);
  assert.match(callsWidget, /Provider-wide Twilio logs are unavailable/);
  assert.match(callsWidget, /Local removal never deletes carrier records or native transcripts/);
  assert.match(router, /agentId: 'frost'/);
  assert.doesNotMatch(router, /frost-voice|frost-mind/);
  assert.match(serverSource, /loadTalkAgent/);
  assert.doesNotMatch(serverSource, /frost-voice|frost-mind/);
  assert.doesNotMatch(serverSource, /runtimeMode: settings\.frost\?\.runtimeMode/);
});

test('local speech exposes one action that tests the service and refreshes its models', () => {
  assert.doesNotMatch(html, /id="test-localai-btn"/, 'the duplicate connection action is removed');
  assert.match(html, /id="refresh-models-btn"/, 'the model refresh action remains available');
  const handler = js.match(/document\.getElementById\('refresh-models-btn'\)\.addEventListener\('click', async \(\) => \{[\s\S]*?\n  \}\);/)?.[0];
  assert(handler, 'the remaining action has a handler');
  assert.strictEqual((handler.match(/fetch\('\/api\/admin\/integrations\/test-localai'/g) || []).length, 1,
    'the button makes one connection and model request');
  assert.match(handler, /populateModelDropdowns\(data\.models, currentSelections\)/);
  assert.match(handler, /int-localai-status/);
  assert.match(handler, /integrationBadge\('live'/);
  assert.match(handler, /integrationBadge\('down'/);
  assert.match(handler, /integrationBadge\('unknown'/);
});

test('Architecture owns search and MCP probe controls without duplicating saved fields', () => {
  const start = html.indexOf('<div class="content-block" id="int-architecture-discovery"');
  assert(start >= 0, 'Architecture discovery card must exist');
  const end = html.indexOf('<!-- Google Analytics -->', start);
  assert(end > start);
  const card = html.slice(start, end);
  for (const id of ['int-searxng-url', 'test-searxng-btn', 'int-mcp-servers',
    'int-mcp-add-btn', 'int-arch-loki', 'int-arch-refresh']) {
    assert(card.includes(`id="${id}"`), `${id} must be inside Architecture discovery`);
    assert.strictEqual(html.split(`id="${id}"`).length, 2, `${id} must occur exactly once`);
  }
  assert.strictEqual((card.match(/class="content-block"/g) || []).length, 5,
    'discovery, native setup explanation, provider cards and overlays stay conceptually separate');
  assert.match(card, /Frost web search and its provider are managed in OpenClaw/);
  assert.match(card, /this probe establishes HTTP reachability only/);
  assert.doesNotMatch(html, /<h3>[^<]*(?:SearXNG service endpoint|Grid MCP endpoint inventory)/);
});

test('navigation state is synchronized and reflected in the URL', () => {
  assert(js.includes('function activateAdminPanel(panel, updateLocation = true)'));
  assert(js.includes("link.classList.toggle('active', isActive)"));
  assert(js.includes("link.setAttribute('aria-current', 'page')"));
  assert(js.includes("window.history.replaceState(null, '', integrationGroup ? `#${panel}/${integrationGroup}` : `#${panel}`)"));
  assert(js.includes('function activateIntegrationGroup(group, updateLocation = true)'));
  assert(js.includes('section.hidden = section.dataset.integrationSection !== group'));
});

test('all integration tabs preserve field values and legacy links resolve to the new categories', () => {
  const node = dataset => {
    const classes = new Set();
    return { dataset: dataset || {}, hidden: false, value: '', checked: false,
      classList: { toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
        contains: name => classes.has(name) },
      setAttribute(name, value) { this[name] = value; }, removeAttribute(name) { delete this[name]; } };
  };
  const nodes = new Map([...html.matchAll(/id="([^"]+)"/g)].map(m => [m[1], node()]));
  nodes.get('communication-admin').dataset.mounting = 'true';
  const fields = [...html.slice(html.indexOf('<!-- Integrations Panel -->'),
    html.indexOf('<!-- Frost Widgets Panel -->')).matchAll(/<(?:input|select|textarea)\b[^>]*id="([^"]+)"/g)]
    .map(m => nodes.get(m[1]));
  fields.forEach((field, i) => { field.value = 'saved-or-unsaved-' + i; field.checked = i % 2 === 0; });
  const before = fields.map(field => [field.value, field.checked]);
  const groups = ['assistant', 'voice', 'communication', 'media', 'tools', 'social', 'analytics', 'database'];
  const links = groups.map(group => node({ integrationGroup: group }));
  const cards = groups.map(group => node({ integrationSection: group }));
  const tablists = ['content', 'connections', 'operations'].map(adminTabs => node({ adminTabs }));
  const primaryLinks = ['content', 'connections', 'operations'].map(adminGroup => node({ adminGroup }));
  const panels = [...nodes].filter(([id]) => id.startsWith('panel-')).map(([, value]) => value);
  let hash = '#database';
  const context = {
    assistantText: require('../public/js/frost/persona').displayText,
    document: {
      getElementById: id => nodes.get(id),
      querySelectorAll: selector => selector.includes('[data-integration-group]') ? links
        : selector === '[data-integration-section]' ? cards : selector === '.panel' ? panels
        : selector === '[data-admin-tabs]' ? tablists : selector === '.admin-primary-link' ? primaryLinks : [],
      querySelector: selector => selector === '.integration-section-nav .active'
        ? links.find(link => link.classList.contains('active')) : node(),
    },
    window: { location: { get hash() { return hash; } },
      history: { replaceState(_s, _t, value) { hash = value; } }, scrollTo() {} },
    closeMobileMenu() {},
    moduleInstalled: () => true,
    fetch() { assert.fail('Navigation must never fetch or write settings'); },
  };
  const lift = regex => {
    const match = js.match(regex);
    assert(match, 'actual navigation source is present');
    return match[0];
  };
  vm.createContext(context);
  vm.runInContext([
    lift(/^  const adminPanelGroups = \{[^]*?^  \};/m),
    lift(/^  const panelLabels = \{[^]*?^  \};/m),
    lift(/^  const integrationGroupCopy = \{[^]*?^  \};/m),
    lift(/^  function activateAdminPanel\([^]*?^  \}/m),
    lift(/^  function activateIntegrationGroup\([^]*?^  \}/m),
    lift(/^  function navigateAdminHash\([^]*?^  \}/m),
  ].join('\n'), context);
  for (const group of groups) {
    hash = '#integrations/' + group;
    context.navigateAdminHash();
    assert.strictEqual(hash, '#integrations/' + group);
    assert.strictEqual(nodes.get('panel-integrations').classList.contains('active'), true);
    assert.strictEqual(nodes.get('admin-dashboard').classList.contains('has-section-tabs'), true);
    assert.deepStrictEqual(tablists.filter(tablist => !tablist.hidden).map(tablist => tablist.dataset.adminTabs), ['connections']);
    assert.deepStrictEqual(primaryLinks.filter(link => link.classList.contains('active')).map(link => link.dataset.adminGroup), ['connections']);
    assert.deepStrictEqual(cards.map(card => card.hidden), groups.map(name => name !== group));
    assert.deepStrictEqual(fields.map(field => [field.value, field.checked]), before);
    context.activateAdminPanel('logs');
    assert.deepStrictEqual(tablists.filter(tablist => !tablist.hidden).map(tablist => tablist.dataset.adminTabs), ['operations']);
    context.activateAdminPanel('dashboard');
    assert(tablists.every(tablist => tablist.hidden));
    assert.strictEqual(nodes.get('admin-dashboard').classList.contains('has-section-tabs'), false);
    assert.strictEqual(nodes.get('database-save-actions').hidden, !['assistant', 'social', 'database'].includes(group));
    assert.strictEqual(nodes.get('integration-save-actions').hidden, ['social', 'database', 'communication'].includes(group));
  }
  hash = '#database';
  context.navigateAdminHash();
  assert.strictEqual(hash, '#integrations/database');
  hash = '#integrations/identity';
  context.navigateAdminHash();
  assert.strictEqual(hash, '#integrations/analytics');
  hash = '#integrations/not-a-category"';
  context.navigateAdminHash();
  assert.strictEqual(hash, '#integrations/assistant', 'unknown or malformed categories cannot break navigation');
  assert.deepStrictEqual(fields.map(field => [field.value, field.checked]), before);
  assert.match(js, /addEventListener\('hashchange', navigateAdminHash\)/);
  assert.match(js, /addEventListener\('popstate', navigateAdminHash\)/);
});

test('integration cards are expanded by default with accessible disclosure controls', () => {
  assert(js.includes('function initializeIntegrationCards()'));
  assert(js.includes("toggle.setAttribute('aria-controls', body.id)"));
  assert(js.includes("toggle.setAttribute('aria-expanded', String(expanded))"));
  assert(js.includes('setExpanded(true)'));
  assert(!js.includes('setExpanded(index === 0)'));
  assert(css.includes('.integration-card-body[hidden]'));
  assert(css.includes('.integration-card-toggle:focus-visible'));
});

test('desktop topbar, mobile drawer, focus, and reduced motion remain explicit', () => {
  assert(css.includes('.admin-topbar {\n  position: fixed;'));
  assert(css.includes('.panel-header-sticky {\n  top: calc(var(--admin-topbar-height) + var(--admin-section-tabs-height));'));
  assert(css.includes('.admin-section-tabs {\n  position: fixed;'));
  assert(css.includes('.admin-topbar-brand {\n  position: relative;'));
  assert(css.includes('  display: flex;\n  align-items: center;\n  gap: 10px;'));
  assert(css.includes('@media (min-width: 769px)'));
  assert(css.includes('.sidebar,\n  .admin-menu-backdrop,\n  .admin-menu-toggle {\n    display: none !important;'));
  assert(css.includes('@media (max-width: 768px)'));
  assert(css.includes('.sidebar-link:focus-visible'));
  assert(css.includes('@media (prefers-reduced-motion: reduce)'));
});

test('mobile drawer mirrors the desktop group hierarchy and child order', () => {
  const expected = {
    Overview: ['dashboard'],
    'Content &amp; Layout': ['content', 'layout', 'blog', 'design'],
    Frost: ['command', 'widgets'],
    Integrations: ['integrations'],
    Operations: ['logs', 'session-archive', 'audit'],
    Administration: ['users', 'identity', 'music', 'settings', 'updates', 'modules'],
  };
  const drawer = html.match(/<nav class="sidebar-nav"[^>]*>([\s\S]*?)<\/nav>/);
  assert(drawer, 'mobile sidebar navigation is missing');
  const groups = [...drawer[1].matchAll(/<div class="sidebar-group">\s*<div class="sidebar-group-label">([^<]+)<\/div>([\s\S]*?)<\/div>/g)];
  assert.deepStrictEqual(groups.map(match => match[1]), Object.keys(expected));
  for (const [, label, body] of groups) {
    const panels = [...body.matchAll(/data-panel="([^"]+)"/g)].map(match => match[1]);
    assert.deepStrictEqual(panels, expected[label], `${label} drawer order diverges from desktop`);
  }
  assert.match(html, /id="admin-menu-toggle"[^>]*aria-controls="admin-sidebar"/);
  assert.match(js, /adminMain\.inert = true/);
  assert.match(js, /adminTopbar\.inert = true/);
  assert.match(js, /adminSectionTabs\.inert = true/);
  assert.match(js, /sidebar\.querySelector\('\.sidebar-link\.active'\)/);
  assert.match(js, /matchMedia\('\(min-width: 769px\)'\)/);
  assert.match(js, /event\.matches[^]*?closeMobileMenu\(\{ restoreFocus: false \}\)/);
  assert.match(js, /e\.key === 'Tab'/);
  assert.match(js, /menuReturnFocus/);
});

test('page and visual controls stay in their Content and Layout subsections', () => {
  const panels = Object.fromEntries([...html.matchAll(/<div class="panel" id="panel-([^"]+)">([\s\S]*?)(?=\n      (?:<div class="panel"|<section class="panel"|<!--)|$)/g)]
    .map(match => [match[1], match[2]]));
  for (const id of ['set-accent', 'set-default-jellyfish', 'set-default-bubbles',
    'set-default-snowflakes', 'set-default-coderain']) {
    assert(panels.design.includes(`id="${id}"`), `${id} belongs in Theme`);
    assert(!panels.settings.includes(`id="${id}"`), `${id} must leave general settings`);
    assert.strictEqual(html.split(`id="${id}"`).length - 1, 1, `${id} must not be duplicated`);
  }
  assert(panels.layout.includes('id="page-manager"'));
  assert(!panels.content.includes('id="page-manager"'));
  assert.match(js, /layout: 'content'/);
  assert.match(js, /design: 'content'/);
  assert.doesNotMatch(html, /id="panel-appearance"|data-panel="appearance"|href="#appearance"/);
  assert.match(panels.design, /<h3>Theme &amp; Colors<\/h3>/);
  assert.match(panels.design, /id="instance-color-mode"/);
  assert.strictEqual(html.split('id="instance-color-mode"').length - 1, 1,
    'color mode has one authoritative control');
  assert.doesNotMatch(html, /id="set-default-theme"/, 'visual defaults must not duplicate color mode');
  assert.doesNotMatch(js, /getElementById\('set-default-theme'\)/);
  assert.doesNotMatch(panels.design, /id="set-theme"/,
    'the legacy Colors mode selector is removed');
  assert.match(panels.design, /<h3>Visual Feature Defaults<\/h3>/);
  assert.doesNotMatch(html, /data-panel="models3d"|id="panel-models3d"|id="set-main-model"/);
  for (const id of ['instance-model-override', 'instance-spine-model-override',
    'instance-texture-override', 'instance-glowing-eyes', 'instance-design-preview', 'model-preview-canvas']) {
    assert(panels.design.includes(`id="${id}"`), `${id} belongs to the selected theme`);
    assert.strictEqual(html.split(`id="${id}"`).length - 1, 1);
  }
  assert.match(js, /getElementById\('save-layout-btn'\)\.addEventListener\('click', saveContentAndLayout\)/);
  assert.match(css, /\.admin-topnav\s*\{[^}]*overflow-x: auto/);
  assert.match(css, /\.admin-topnav > a\s*\{[^}]*flex-shrink: 0;[^}]*white-space: nowrap/);
});

test('Admin icons preserve contextual names, async receipts, handlers and hidden controls', () => {
  function node() {
    const attributes = new Map(), classes = new Set();
    return {
      dataset: {}, textContent: '', title: '', children: [], attributes,
      classList: {
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        contains: name => classes.has(name),
      },
      getAttribute: name => attributes.get(name) || null,
      setAttribute: (name, value) => attributes.set(name, value),
      append(child) { this.children.push(child); child.parent = this; },
      remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
      querySelector(selector) {
        return this.children.find(child => child.icon && (selector === 'svg:not(.admin-action-icon)'
          ? !child.classList.contains('admin-action-icon') : child.classList.contains('admin-action-icon'))) || null;
      },
    };
  }
  const context = {
    document: { createElementNS: (_namespace, tag) => {
      const element = node();
      element.icon = tag === 'svg';
      return element;
    } },
  };
  const source = js.match(/^  function decorateAdminAction\([^]*?^  \}/m)?.[0];
  assert(source, 'execute the shipped icon decorator');
  vm.runInNewContext(source, context);
  const button = node();
  const labeled = node();
  labeled.dataset.keepLabel = '';
  labeled.textContent = 'Save follow-up listening';
  context.decorateAdminAction(labeled);
  assert.equal(labeled.classList.contains('admin-icon-action'), false);
  assert.equal(labeled.textContent, 'Save follow-up listening');
  const handler = () => {};
  button.onclick = handler;
  button.textContent = 'Save wake settings';
  context.decorateAdminAction(button);
  assert.strictEqual(button.getAttribute('aria-label'), 'Save wake settings');
  assert.strictEqual(button.dataset.tooltip, 'Save wake settings');
  assert.strictEqual(button.children.length, 1);
  context.decorateAdminAction(button);
  assert.strictEqual(button.children.length, 1, 'redecorating must not add icons or cause observer loops');
  button.textContent = 'Saving...';
  button.children = [];
  context.decorateAdminAction(button);
  assert.strictEqual(button.getAttribute('aria-label'), 'Saving...');
  assert.strictEqual(button.children.length, 1, 'textContent receipts must restore their icon');
  assert.strictEqual(button.onclick, handler);
  const actionPath = (label, name = '') => {
    const action = node();
    action.textContent = label;
    if (name) action.setAttribute('aria-label', name);
    context.decorateAdminAction(action);
    return action.children[0]?.children[0]?.attributes.get('d');
  };
  const editPath = actionPath('Edit');
  const publishPath = actionPath('Publish');
  const unpublishPath = actionPath('Unpublish');
  const moveUpPath = actionPath('Move "A post title" up');
  const moveDownPath = actionPath('Move "A post title" down');
  const installPath = actionPath('Install Social');
  const configurePath = actionPath('Configure Social');
  const detailsPath = actionPath('Details');
  const updatePath = actionPath('Update');
  const enablePath = actionPath('Enable Social');
  const confirmEnablePath = actionPath('Confirm and enable MFA');
  assert.notStrictEqual(editPath, publishPath, 'editing and publishing use distinct icons');
  assert.notStrictEqual(publishPath, unpublishPath, 'publishing and unpublishing use distinct icons');
  assert.notStrictEqual(moveUpPath, moveDownPath, 'reorder directions use distinct icons');
  assert.notStrictEqual(installPath, configurePath, 'installing and configuring use distinct icons');
  assert.notStrictEqual(detailsPath, configurePath, 'details and settings use distinct icons');
  assert.notStrictEqual(updatePath, enablePath, 'updating and enabling use distinct icons');
  assert.notStrictEqual(confirmEnablePath, enablePath, 'confirming an action is distinct from enabling it');
  assert.strictEqual(actionPath('▲', 'Move "New post about downloading" up'), moveUpPath,
    'post titles cannot override the reorder action');
  assert.strictEqual(actionPath('▼', 'Move "New post about downloading" down'), moveDownPath);
  assert.strictEqual(actionPath('Copy LinkedIn text'), actionPath('Copy'),
    'LinkedIn in the object of a copy action must not select a connection icon');
  assert.strictEqual(actionPath('Upload image'), actionPath('Upload'),
    'upload must not be mistaken for download');
  assert.strictEqual(actionPath('Reload settings'), actionPath('Refresh'));
  assert.strictEqual(actionPath('Test saved connection'), actionPath('Check'));
  assert.strictEqual(actionPath('Preview Theme Models'), actionPath('Show'));
  assert.strictEqual(actionPath('Create access token'), actionPath('Add'));
  assert.strictEqual(actionPath('Generate new recovery key'), actionPath('Add'));
  assert.strictEqual(actionPath('Unknown action'), undefined,
    'unmapped actions retain their visible text instead of receiving a misleading icon');
  const owned = node();
  owned.setAttribute('aria-label', 'Configure Social');
  const ownedIcon = context.document.createElementNS('', 'svg');
  owned.append(ownedIcon);
  context.decorateAdminAction(owned);
  assert.deepStrictEqual(owned.children, [ownedIcon], 'owner-supplied SVG icons are preserved');
  assert.strictEqual(owned.classList.contains('admin-icon-action'), false);
  button.textContent = 'Request failed';
  button.children = [];
  context.decorateAdminAction(button);
  assert.strictEqual(button.classList.contains('admin-icon-action'), false,
    'unmapped async receipts must remain visible after replacing a decorated label');
  const remove = node();
  remove.textContent = 'Remove';
  remove.setAttribute('aria-label', 'Remove selected track');
  context.decorateAdminAction(remove);
  assert.strictEqual(remove.getAttribute('aria-label'), 'Remove selected track');
  assert.strictEqual(remove.title, 'Remove selected track');
  assert.match(css, /\.btn\.admin-icon-action\[hidden\]\s*\{\s*display:\s*none/);
  assert.match(css, /\.btn\.admin-icon-action\s*\{[^}]*height:\s*56px/);
});

test('Identity and Sound & Music own their controls without duplicate Settings editors', () => {
  const panels = Object.fromEntries([...html.matchAll(/<div class="panel" id="panel-([^"]+)">([\s\S]*?)(?=\n      (?:<div class="panel"|<section class="panel"|<!--)|$)/g)]
    .map(match => [match[1], match[2]]));
  for (const id of ['instance-system-name', 'instance-subtitle']) {
    assert(panels.identity.includes(`id="${id}"`), `${id} belongs in Identity`);
    assert.strictEqual(html.split(`id="${id}"`).length - 1, 1);
  }
  const identityHeader = panels.identity.split('<div class="settings-sections">')[0];
  assert.match(identityHeader, /class="panel-header-sticky panel-header-plain"/);
  assert.match(identityHeader, /class="panel-header-actions">[\s\S]*id="instance-identity-status"[\s\S]*id="instance-identity-save"/);
  for (const id of ['instance-identity-save', 'instance-identity-status']) {
    assert.strictEqual(html.split(`id="${id}"`).length - 1, 1, `${id} is moved, not duplicated`);
  }
  for (const id of ['instance-music-mode', 'instance-music-track', 'instance-music-logged-in',
    'instance-music-save', 'instance-music-upload', 'set-default-frost-mic', 'save-defaults-btn']) {
    assert(panels.music.includes(`id="${id}"`), `${id} belongs in Sound & Music`);
    assert(!panels.settings.includes(`id="${id}"`), `${id} must leave Settings`);
    assert.strictEqual(html.split(`id="${id}"`).length - 1, 1);
  }
  for (const id of ['set-sitename', 'set-tagline', 'set-default-music',
    'set-default-music-song', 'set-default-music-loggedin', 'music-song-group']) {
    assert(!html.includes(`id="${id}"`), `duplicate ${id} is removed`);
    assert(!js.includes(`'${id}'`), `obsolete ${id} loading/saving is removed`);
  }
  assert.match(panels.music, /<h2>Sound &amp; Music<\/h2>/);
  assert.match(js, /music: 'Sound & Music'/);
  const musicLinks = [...html.matchAll(/<a\b[^>]*data-panel="music"[^>]*>([\s\S]*?)<\/a>/g)];
  assert.strictEqual(musicLinks.length, 2, 'desktop and mobile both link to the stable music panel');
  for (const link of musicLinks) assert(link[1].includes('Sound &amp; Music'));
  for (const id of ['set-timezone', 'set-time-format', 'save-settings-btn']) {
    assert(panels.settings.includes(`id="${id}"`), `${id} remains in Settings`);
  }
});

test('menu images use safe defaults and preserve an explicit removal', () => {
  const images = require('../public/utils/navigationImages');
  for (const [template, name] of [
    ['kometa', 'curator-tag.png'], ['architecture', 'grid-tag.png'],
    ['heart', 'heart-tag.png'], ['social', 'envoy.png'],
    ['forge', 'forge.png'],
  ]) {
    assert.equal(images.imageFor({ id: 'custom-id', template }), '/images/agents/' + name);
    assert.equal(images.imageFor({ id: template, template: 'builtin' }), '/images/agents/' + name);
    assert.equal(images.imageFor({ template, navImage: '' }), '');
    assert.equal(images.imageFor({ template, navImage: '/images/agents/atlas.png' }), '/images/agents/atlas.png');
  }
  assert.equal(images.imageFor({ template: 'constructor', id: '__proto__' }), '');
  assert.equal(images.imageFor({ template: 'social', navImage: 'https://other.invalid/image.png' }), '');
  for (const source of [html, publicHtml]) {
    assert.match(source, /\/utils\/navigationImages\.js\?v=\d+/);
    assert(source.indexOf('/utils/navigationImages.js') < source.indexOf(source === html ? '/js/admin.js?' : '/js/app.js?'));
  }
});

test('menu image buttons precede order and draft images survive row edits and saves', () => {
  const lift = name => {
    const source = js.match(new RegExp('^  function ' + name + '\\([^\\n]*\\) \\{[\\s\\S]*?^  }', 'm'));
    assert(source, 'shipped ' + name + ' function is present');
    return source[0];
  };
  const row = {
    dataset: { pageId: 'example', pageTemplate: 'custom', pageImage: '/images/agents/envoy.png' },
    querySelector(selector) {
      return selector === '.page-label' ? { textContent: 'Example' } : { classList: { contains: () => true } };
    },
  };
  const container = { innerHTML: '', querySelectorAll: () => [] };
  const context = {
    window: { SNFXNavigationImages: require('../public/utils/navigationImages') },
    document: {
      querySelectorAll: () => [row],
      getElementById: id => id === 'page-manager' ? container : null,
    },
    pageDisplayLabel: label => label,
    escapeHtml: text => String(text).replace(/"/g, '&quot;'),
    pageIcons: {}, pageTemplateIcons: {}, pageTemplateName: name => name,
    AUTH_LOCKED_TEMPLATES: new Set(), builtinPages: new Set(),
    initPageDrag() {}, storedSections: {}, customEditors: {}, currentCustomPages: {},
    sectionFields: () => ({ title: true, body: true }),
  };
  vm.createContext(context);
  vm.runInContext(lift('getPageData') + '\n' + lift('renderPageManager') + '\n' + lift('buildSectionPayload')
    + '\nthis.pages = getPageData(); renderPageManager(pages); this.saved = buildSectionPayload(pages[0], 0);', context);
  assert.equal(context.saved.navImage, row.dataset.pageImage);
  assert(container.innerHTML.indexOf('data-image-page="example"') < container.innerHTML.indexOf('title="Move up"'));
  assert(container.innerHTML.includes('data-page-image="/images/agents/envoy.png"'));
  row.dataset.pageImage = '';
  vm.runInContext('this.saved = buildSectionPayload(getPageData()[0], 0)', context);
  assert.equal(context.saved.navImage, '', 'removal reaches the shared per-section and whole-document payload builder');
});

test('desktop and mobile menu images precede labels without exposing private links', () => {
  const app = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
  const helper = app.match(/^  function prependNavigationImage\([^\n]*\) \{[\s\S]*?^  }/m)?.[0];
  const start = app.indexOf('    const navLinks = document.querySelector');
  const end = app.indexOf('    // Hero section', start);
  assert(helper && start !== -1 && end > start, 'exercise actual public renderer and both navigation loops');
  const makeNode = tag => ({
    tag, children: [], dataset: {}, attributes: {}, classes: [],
    classList: { add(...names) { this.owner.classes.push(...names); } },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, callback) { this[name] = callback; },
    prepend(child) { this.children.unshift(child); },
    appendChild(child) { this.children.push(child); },
    querySelectorAll() { return []; },
    remove() { this.removed = true; },
  });
  const desktop = makeNode('nav');
  const mobile = makeNode('div');
  const context = {
    window: { SNFXNavigationImages: require('../public/utils/navigationImages') }, console,
    sections: [
      { id: 'social', label: 'Social', visible: true },
      { id: 'heart', label: 'Home', visible: true, authOnly: true },
      { id: 'hidden', label: 'Hidden', visible: false },
      { id: 'plain', label: 'Plain', visible: true, navImage: '' },
    ],
    document: {
      querySelector: () => desktop, getElementById: () => mobile,
      createElement(tag) { const node = makeNode(tag); node.classList.owner = node; return node; },
    },
  };
  const label = app.match(/^  function sectionDisplayLabel\([^\n]*\) \{[\s\S]*?^  }/m)?.[0];
  assert(label, 'exercise the shipped label helper');
  context.sections.push(
    { id: 'tubeqr', template: 'builtin', label: 'Video <QR> & links', visible: true },
    { id: 'page-boards', template: 'command', label: 'My boards', visible: true },
    { id: 'page-grid', template: 'architecture', label: 'My systems', visible: true },
    { id: 'page-media', template: 'kometa', label: 'My library', visible: true },
    { id: 'page-home', template: 'heart', label: 'My household', visible: true },
  );
  vm.runInNewContext(helper + '\n' + label + '\n' + app.slice(start, end), context);
  for (const [nav, privateClass] of [[desktop, 'nav-admin'], [mobile, 'mobile-admin']]) {
    assert.deepEqual(nav.children.map(link => link.textContent),
      ['Social', 'Home', 'Plain', 'Video <QR> & links', 'My boards', 'My systems', 'My library', 'My household']);
    assert.equal(nav.children[0].children[0].src, '/images/agents/envoy.png');
    assert.equal(nav.children[0].children[0].alt, '');
    assert.equal(nav.children[0].children[0].attributes['aria-hidden'], 'true');
    assert(nav.children[1].classes.includes(privateClass) && nav.children[1].classes.includes('hidden'));
    assert.equal(nav.children[2].children.length, 0);
  }
  assert.match(navigationCss, /a:not\(\.hidden\):has\(\.nav-item-image\)/);
});

test('admin navigation assets are cache-busted together', () => {
  assert(Number(html.match(/\/css\/admin\.css\?v=(\d+)/)?.[1]) >= 40);
  assert(Number(html.match(/\/js\/admin\.js\?v=(\d+)/)?.[1]) >= 92);
  assert(Number(html.match(/<link rel="stylesheet" href="\/ui\/styles\/navigation\.css\?v=(\d+)"/)?.[1]) >= 5);
  assert(Number(html.match(/<link rel="stylesheet" href="\/ui\/styles\/status-indicators\.css\?v=(\d+)"/)?.[1]) >= 1);
  assert(Number(publicHtml.match(/<link rel="stylesheet" href="\/ui\/styles\/navigation\.css\?v=(\d+)"/)?.[1]) >= 5);
  assert(Number(publicHtml.match(/<link rel="stylesheet" href="\/ui\/styles\/components\.css\?v=(\d+)"/)?.[1]) >= 3);
  assert(Number(publicHtml.match(/<link rel="stylesheet" href="\/ui\/styles\/status-indicators\.css\?v=(\d+)"/)?.[1]) >= 1);
});

test('status indicators use icons rather than color-only dots across site surfaces', () => {
  for (const source of [css, publicCss, architectureCss]) {
    assert.match(source, /::before\s*\{\s*content:\s*'\\2713'/, 'missing healthy check icon');
    assert.match(source, /::before\s*\{\s*content:\s*'\\00d7'/, 'missing failure cross icon');
    assert.match(source, /::before\s*\{\s*content:\s*'!'/, 'missing issue icon');
  }
  assert.match(architectureCss, /\.arch-root \.dot::before \{ content: '\?'; \}/);
  assert.match(architectureCss, /\.arch-root \.dot\.is-standby::before \{ content: '\\2013'; \}/);
  assert.match(css, /\.int-status-badge::before/);
  assert.doesNotMatch(js, /int-status-badge[^<]*(?:🟢|🔴|⚪|⏳)/);
  assert.match(publicCss, /\.social-status-dot\.green::before \{ content: '\\2713'; \}/);
  assert.match(publicCss, /\.social-account-item \.account-dot::before \{ content: '\\2713'; \}/);
  assert.match(publicCss, /\.infra-card-status-dot::before \{ content: '\\2713'; \}/);
  assert.match(componentsCss, /\.status-dot\.green::before \{ content: '\\2713'; \}/);
});

test('template defaults and badges do not override saved section names or stored template keys', () => {
  assert.match(html, /data-panel="command">Boards<\/a>/);
  assert.match(html, /data-template="command"[\s\S]*?<span class="template-name">Boards<\/span>/);
  assert.match(html, /data-template="architecture"[\s\S]*?<span class="template-name">Architecture<\/span>/);
  assert.match(js, /command:\s*'Boards'/);
  assert.match(js, /command:\s*\{[\s\S]*?title:\s*'<p>Boards<\/p>'/);
  assert.match(js, /architecture:\s*\{[\s\S]*?title:\s*'<p>Architecture<\/p>'/);
  const publicJs = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
  const publicLabel = publicJs.match(/function sectionDisplayLabel\(section\) \{[\s\S]*?\n  \}/);
  const adminLabel = js.match(/function pageDisplayLabel\(label, template\) \{[\s\S]*?\n  \}/);
  assert(publicLabel && adminLabel, 'real display helpers must be found');
  const communication = require('../public/js/communication/config');
  const context = { window: { SNFXCommunication: communication } };
  vm.runInNewContext(`${publicLabel[0]}\n${adminLabel[0]}`, context);
  for (const [template, oldLabel, expected] of [
    ['command', 'Frost', 'Frost'],
    ['command', 'Command', 'Command'],
    ['architecture', 'Grid', 'Grid'],
    ['architecture', 'Architecture', 'Architecture'],
    ['kometa', 'Kometa', 'Kometa'],
    ['kometa', 'Curator', 'Curator'],
    ['heart', 'Household', 'Household'],
    ['builtin', 'Blog', 'Blog'],
    ...communication.sections.map(section => [section.template, `Saved ${section.label}`, `Saved ${section.label}`]),
  ]) {
    assert.strictEqual(context.sectionDisplayLabel({ template, label: oldLabel }), expected);
    assert.strictEqual(context.pageDisplayLabel(oldLabel, template), expected);
  }
  assert.match(publicJs, /const displayLabel = sectionDisplayLabel\(section\)/);
  assert.match(html, /data-template="kometa"[\s\S]*?<span class="template-name">Media<\/span>/);
  assert.match(publicJs, /a\.textContent = sectionDisplayLabel\(section\)/);
});

test('Frost microphone default has an independent save in Sound & Music', () => {
  assert.match(html, /<label for="set-default-frost-mic">Frost microphone on by default<\/label>/);
  assert.match(html, /<select id="set-default-frost-mic"[\s\S]*?<option value="off">Off<\/option>[\s\S]*?<option value="on">On \(default; requires microphone permission\)<\/option>/);
  assert(js.includes("defaults.frostMicEnabled === true ? 'on' : 'off'"));
  assert(js.includes("frostMicEnabled: document.getElementById('set-default-frost-mic').value === 'on'"));
});

test('Curator services use one compact row per service', () => {
  const block = html.match(/<!-- Curator media services -->([\s\S]*?)<!-- Architecture discovery -->/);
  assert(block, 'Curator media services block is missing');
  for (const service of ['Seerr', 'Radarr', 'Sonarr']) {
    const row = new RegExp(`<div class="curator-service-row">\\s*<h4>${service}</h4>`, 'g');
    assert.strictEqual([...block[1].matchAll(row)].length, 1, `${service} has exactly one compact service row`);
  }
  assert.match(css, /\.curator-service-row\s*\{[^}]*grid-template-columns:\s*72px minmax\(180px, 1fr\) minmax\(180px, 1fr\)/);
});

test('multi-field Media settings do not flow into compact provider-name columns', () => {
  for (const heading of ['On-demand Media processing', 'Media batch policy']) {
    assert.match(html, new RegExp(`<div class="curator-service-row curator-settings-grid">\\s*<h4>${heading}</h4>`));
  }
  assert.match(css, /\.curator-service-row\.curator-settings-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.curator-settings-grid > h4,[^}]*grid-column:\s*1\s*\/\s*-1/);
  assert.match(css, /\.curator-service-row,\s*\.curator-service-row\.curator-settings-grid\s*\{[^}]*grid-template-columns:\s*1fr/);
  for (const period of ['weekday', 'weekend']) {
    assert.match(html, new RegExp(`<fieldset class="curator-schedule-window">[^]*?id="int-media-${period}-start"[^]*?id="int-media-${period}-end"[^]*?<\\/fieldset>`));
  }
});

test('brand button uses the blue asset and owns site and logout actions', () => {
  const brand = html.match(/<button[^>]+class="admin-topbar-brand[^"]*"[^>]*>([\s\S]*?)<\/button>/);
  assert(brand, 'brand menu button exists');
  assert.match(brand[0], /aria-expanded="false"/);
  assert.match(brand[1], /src="\/images\/favicon.svg\?v=2" width="24" height="24" alt=""/);
  assert.doesNotMatch(brand[1], /🦊/);
  assert.match(html, /<div class="admin-brand-menu hidden"[^>]*id="admin-brand-menu">/);
  assert.match(html, /class="admin-brand-menu-item"[^>]*>[\s\S]*?View Site<\/a>/);
  assert.match(html, /class="admin-brand-menu-item admin-brand-menu-logout"[^>]*id="logout-btn"[\s\S]*?Logout<\/button>/);
  assert.strictEqual((html.match(/id="logout-btn"/g) || []).length, 1);
  const favicon = fs.readFileSync(path.join(root, 'public', 'images', 'favicon.svg'), 'utf8');
  assert.match(favicon, /type="hueRotate" values="220"/);
  assert.match(favicon, /filter="url\(#snow\)"/);
  assert.doesNotMatch(css, /\.admin-topbar-brand \.fox-emoji\s*\{/);
});

test('public and Admin headers use one shared navigation contract', () => {
  const navigation = fs.readFileSync(path.join(root, 'public', 'ui', 'animations.js'), 'utf8');
  const rendered = [];
  for (const source of [publicHtml, html]) {
    assert.match(source, /class="[^"]*snfx-nav-shell/);
    assert.match(source, /class="[^"]*snfx-nav-brand/);
    assert.match(source, /class="[^"]*snfx-nav-links/);
    assert.match(source, /class="[^"]*snfx-nav-controls/);
    assert.match(source, /class="nav-controls snfx-nav-controls">\s*<script src="\/ui\/animations\.js\?v=4"><\/script>/);
    assert.match(source, /src="\/js\/frost\/homeThemeSelector\.js\?v=\d+"/);
    const host = {};
    let auxiliary;
    vm.runInNewContext(navigation, {
      document: { currentScript: { closest: () => host },
        body: { insertAdjacentHTML: (_position, value) => { auxiliary = value; } } },
      window: {},
    });
    rendered.push(host.innerHTML);
    assert.match(auxiliary, /id="homeThemeSelector"[^>]+popover/);
    assert.match(auxiliary, /<audio id="bgMusic" preload="none"><\/audio>/);
    assert.doesNotMatch(source, /id="(?:themeToggle|jellyToggle|musicToggle)"/,
      'page templates must not fork the shared controls');
  }
  assert.strictEqual(rendered[0], rendered[1]);
  assert.deepStrictEqual([...rendered[0].matchAll(/<button id="([^"]+)"/g)].map(match => match[1]),
    ['themeSelectorToggle', 'jellyToggle', 'bubbleToggle', 'snowToggle', 'codeRainToggle', 'musicToggle']);
  assert.doesNotMatch(rendered[0], /id="themeToggle"/);
  for (const id of ['themeSelectorToggle', 'jellyToggle', 'bubbleToggle', 'snowToggle', 'codeRainToggle', 'musicToggle']) {
    assert.strictEqual((rendered[0].match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, `${id} must be unique`);
  }
  for (const source of [js, fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8')]) {
    assert.match(source, /window\.SNFXNavigation\.init\(/);
    assert.doesNotMatch(source, /SNFXEffects\.init|SNFXTheme\.init|musicToggle\.addEventListener|toggleBtn\.addEventListener/);
  }
  assert.match(navigationCss, /\.snfx-nav-links\s*\{[^}]*justify-content:\s*flex-start/);
  assert.match(navigationCss, /\.snfx-nav-links > a:hover,\s*\.snfx-nav-links > a\.active/);
  assert.match(navigationCss, /@media \(max-width: 768px\)[^]*?\.snfx-nav-controls\s*\{[^}]*position:\s*fixed/);
});

async function checkSplitDefaults() {
  const nodes = {};
  let current = { jellyfish: true, bubbles: false, snowflakes: true, coderain: false,
    theme: 'auto', music: 'specific', defaultMusicSong: 'instance-track.mp3',
    musicLoggedIn: true, frostMicEnabled: false };
  let failRead = false;
  let failWrite = false;
  let writes = 0;
  let settingsEvent;
  let submitted;
  const settings = { accentColor: '#123456', theme: 'light', siteName: 'Local instance', siteTagline: 'Local subtitle',
    themeProfiles: { frost: { design: { modelOverride: 'local.glb', glowingEyes: true } } } };
  const context = {
    window: { dispatchEvent(event) { settingsEvent = event; }, SNFXTime: {
      ready: Promise.resolve(),
      configure: () => ({ siteTimeZone: 'Etc/UTC', siteTimeFormat: '24h' }),
      resolve: data => data,
    } },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
    document: { createElement: () => ({ value: '', textContent: '' }),
      getElementById: id => nodes[id] ||= {
      value: '', style: {}, addEventListener(name, handler) { this[name] = handler; },
      replaceChildren(...children) { this.children = children; },
    } },
    headers: () => ({}),
    fetch: async (url, options) => {
      if (url === '/api/admin/settings' && !options.method) return {
        ok: true, json: async () => ({ ...settings, defaults: current }),
      };
      if (url === '/api/ai/config' && !options.method) return {
        ok: true, json: async () => ({ backgroundTasksEnabled: true }),
      };
      assert.strictEqual(url, options.method === 'PUT' ? '/api/admin/settings' : '/api/settings/public');
      if (options.method !== 'PUT') return {
        ok: !failRead, status: failRead ? 403 : 200, json: async () => ({ ...settings, defaults: current }),
      };
      writes++;
      if (!failWrite) {
        submitted = JSON.parse(options.body);
        if (submitted.defaults) current = submitted.defaults;
        else Object.assign(settings, submitted);
      }
      return { ok: !failWrite, status: failWrite ? 500 : 200, json: async () => ({ success: !failWrite }) };
    },
  };
  for (const name of ['saveVisualSettings', 'saveDefaultFields']) {
    const body = js.match(new RegExp(`  async function ${name}\\([^]*?\\n  \\}`));
    assert(body, `missing actual ${name} implementation`);
    vm.runInNewContext(body[0], context);
  }
  await context.saveDefaultFields({ jellyfish: false }, 'visual-defaults-status');
  assert.strictEqual(current.jellyfish, false);
  assert.strictEqual(current.music, 'specific');
  assert.strictEqual(current.musicLoggedIn, true);
  assert.strictEqual(current.frostMicEnabled, false);
  const priorWrites = writes;
  failRead = true;
  await context.saveDefaultFields({ snowflakes: false }, 'visual-defaults-status');
  assert.strictEqual(writes, priorWrites, 'failed reads must not overwrite other defaults');
  assert.strictEqual(nodes['visual-defaults-status'].className, 'status-msg error');
  failRead = false;
  failWrite = true;
  await context.saveDefaultFields({ snowflakes: false }, 'visual-defaults-status');
  assert.strictEqual(current.snowflakes, true, 'failed writes must not claim persistence');
  assert.strictEqual(nodes['visual-defaults-status'].className, 'status-msg error');
  failWrite = false;
  const load = js.match(/^  async function loadSettings\([^]*?^  \}/m);
  assert(load);
  vm.runInNewContext(load[0], context);
  for (const id of ['save-appearance-btn', 'save-visual-defaults-btn', 'save-defaults-btn', 'save-settings-btn']) {
    const start = js.indexOf(`  document.getElementById('${id}').addEventListener`);
    const end = js.indexOf('\n  });', start);
    assert(start > 0 && end > start);
    assert(html.includes(`id="${id}"`));
    vm.runInNewContext(js.slice(start, end + '\n  });'.length), context);
  }
  await context.loadSettings();
  assert.strictEqual(nodes['set-accent'].value, '#123456');
  assert.strictEqual(nodes['set-default-snowflakes'].value, 'on');
  assert.strictEqual(nodes['set-default-frost-mic'].value, 'off');
  assert.strictEqual(nodes['set-background-tasks'].checked, true);
  nodes['set-default-frost-mic'].value = 'on';
  failRead = true;
  const beforeMicrophone = writes;
  await nodes['save-defaults-btn'].click();
  assert.strictEqual(writes, beforeMicrophone);
  assert.strictEqual(nodes['defaults-status'].className, 'status-msg error');
  failRead = false;
  failWrite = true;
  await nodes['save-defaults-btn'].click();
  assert.strictEqual(current.frostMicEnabled, false);
  assert.strictEqual(nodes['defaults-status'].className, 'status-msg error');
  failWrite = false;
  const beforeDefaults = { ...current };
  await nodes['save-defaults-btn'].click();
  assert.deepStrictEqual(current, { ...beforeDefaults, frostMicEnabled: true },
    'the actual microphone button must preserve selected track, logged-in playback and all visual defaults');
  assert.strictEqual(settingsEvent.detail.source, 'microphone',
    'microphone saves must not reload the adjacent playback form');
  await context.loadSettings();
  assert.strictEqual(nodes['set-default-frost-mic'].value, 'on');
  await nodes['save-settings-btn'].click();
  assert.deepStrictEqual(submitted, { siteTimeZone: 'Etc/UTC', siteTimeFormat: '24h' },
    'time settings must not submit stale duplicate Identity fields');
  assert.strictEqual(settings.siteName, 'Local instance');
  assert.strictEqual(settings.siteTagline, 'Local subtitle');
  assert.strictEqual(nodes['settings-status'].className, 'status-msg success');
  nodes['set-accent'].value = '#abcdef';
  nodes['save-appearance-btn'].click();
  for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(settings.accentColor, '#abcdef');
  assert.strictEqual(settings.theme, 'light', 'accent save must not overwrite the removed duplicate color-mode setting');
  nodes['set-default-bubbles'].value = 'on';
  nodes['set-default-coderain'].value = 'on';
  nodes['save-visual-defaults-btn'].click();
  for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(current.bubbles, true);
  assert.strictEqual(current.coderain, true);
  assert.strictEqual(current.music, 'specific');
  assert.strictEqual(current.defaultMusicSong, 'instance-track.mp3');
  assert.strictEqual(current.frostMicEnabled, true);
  assert.deepStrictEqual(settings.themeProfiles, { frost: { design: { modelOverride: 'local.glb', glowingEyes: true } } });
  await context.loadSettings();
  assert.strictEqual(nodes['set-accent'].value, '#abcdef');
  assert.strictEqual(nodes['set-default-bubbles'].value, 'on');
  assert.strictEqual(nodes['set-default-coderain'].value, 'on');
  passed++;
  console.log('  ✓ moved Theme controls load/save/reload values, retain profiles and runtime defaults, and surface failures');
}
async function checkDatabaseStorage() {
  const route = server.match(/app\.get\('\/api\/admin\/db-stats', requireAuth, (async \(req, res\) => \{[\s\S]*?\n\})\);/);
  assert(route, 'actual database storage handler must be exercised');
  const tables = [
    { schema: 'public', name: 'Entity', relation_id: '101', total_bytes: '48', table_bytes: '32', index_bytes: '16' },
    { schema: 'knowledge_graph', name: 'Entity', relation_id: '102', total_bytes: '80', table_bytes: '64', index_bytes: '16' },
    { schema: 'odd"schema', name: 'odd"table', relation_id: '103', total_bytes: '0', table_bytes: '0', index_bytes: '0' },
  ];
  const counts = new Map([
    ['SELECT COUNT(*)::bigint AS row_count FROM "public"."Entity"', '0'],
    ['SELECT COUNT(*)::bigint AS row_count FROM "knowledge_graph"."Entity"', '7'],
    ['SELECT COUNT(*)::bigint AS row_count FROM "odd""schema"."odd""table"', '3'],
  ]);
  let fail = false;
  let logged = false;
  const handler = vm.runInNewContext(`(${route[1]})`, {
    dal: { getPool: () => ({ query: async sql => {
      if (sql.includes('pg_database_size')) return { rows: [{ size: '1024' }] };
      if (sql.includes('pg_stat_user_tables')) {
        assert.match(sql, /schemaname as schema/);
        assert.match(sql, /relid::text as relation_id/);
        return { rows: tables };
      }
      if (fail) throw new Error('fixture permission denied');
      assert(counts.has(sql), `Unexpected or unqualified count query: ${sql}`);
      return { rows: [{ row_count: counts.get(sql) }] };
    } }) },
    console: { error: () => { logged = true; } },
  });
  let response;
  const res = { json: value => { response = value; } };
  await handler({}, res);
  assert.strictEqual(response.available, true);
  assert.strictEqual(response.totalSize, 1024);
  assert.strictEqual(response.totalTableBytes, 96);
  assert.strictEqual(response.totalIndexBytes, 32);
  assert.deepStrictEqual(Array.from(response.tables, table => [table.name, table.rows]), [
    ['Entity', 0], ['knowledge_graph.Entity', 7], ['odd"schema.odd"table', 3],
  ]);
  fail = true;
  await handler({}, res);
  assert.strictEqual(response.available, false, 'failed measurements must not become empty successful tables');
  assert.strictEqual(logged, true);
  passed++;
  console.log('  ✓ database storage counts schema-qualified relations, duplicate names and measured zeroes; failures remain explicit');
}
async function checkDatabaseSettingsRetention() {
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, {
      value: '', checked: false, disabled: false, textContent: '',
      listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; },
      classList: { add() {}, remove() {}, contains: () => false },
    });
    return nodes.get(id);
  };
  const stored = {
    postgres: { host: 'fixture-db', port: 5433, database: 'existing-db', user: 'existing-user', password: '••••••••' },
    redis: { host: 'fixture-redis', port: 6380 },
    linkedin: { clientId: 'existing-li', clientSecret: '••••••••', redirectUri: 'https://fixture.invalid/li', analyticsEnabled: true },
    instagram: { clientId: 'existing-ig', clientSecret: '••••••••', redirectUri: 'https://fixture.invalid/ig' },
    embeddings: { enabled: false, model: 'existing-model', dimensions: 1024 },
  };
  let fail = false, malformed = false;
  let duringRead, duringSave;
  const requests = [];
  const context = {
    document: { getElementById: node }, headers: () => ({ 'X-CSRF-Token': 'fixture-csrf' }),
    loadSocialReportAccess() {}, checkDbStatus: async () => {},
    moduleInstalled: () => true,
    console: { error() {} }, setTimeout: fn => fn(),
    fetch: async (url, init) => {
      requests.push({ url, ...init });
      if (init.method === 'PUT') duringSave?.();
      else duringRead?.();
      return { ok: !fail, status: fail ? 503 : 200,
        json: async () => malformed ? {} : init.method === 'PUT' ? {} : stored };
    },
  };
  const load = js.match(/^  async function loadDatabaseSettings\([^]*?^  \}/m)?.[0];
  const begin = js.indexOf('  // Save database settings');
  const end = js.indexOf("  if (document.getElementById('db-emb-rebuild-btn'))", begin);
  assert(load && begin > 0 && end > begin, 'actual database settings read and save handlers');
  vm.createContext(context);
  vm.runInContext('let databaseSettingsLoaded=false,databaseSettingsBusy=false,databaseSettingsDirty=false,databaseSettingsRevision=0;\n'
    + load + '\n' + js.slice(begin, end), context);
  await node('db-save-btn').listeners.click();
  assert.strictEqual(requests.length, 0, 'never save unloaded hidden fields');
  await context.loadDatabaseSettings();
  assert.strictEqual(node('db-pg-host').value, stored.postgres.host);
  assert.strictEqual(node('db-redis-host').value, stored.redis.host);
  assert.strictEqual(node('db-li-client-id').value, '', 'the LinkedIn section owns its own load');
  assert.strictEqual(node('db-ig-client-secret').value, stored.instagram.clientSecret);
  assert.strictEqual(node('db-emb-dimensions').value, 1024);
  node('db-li-client-id').value = 'unsaved-li';
  node('db-ig-client-id').value = 'unsaved-ig';
  vm.runInContext('databaseSettingsDirty=true', context);
  await context.loadDatabaseSettings();
  assert.strictEqual(node('db-ig-client-id').value, 'unsaved-ig', 'automatic refresh must not overwrite dirty fields');
  await node('db-save-btn').listeners.click();
  const payload = JSON.parse(requests.at(-1).body);
  assert.deepStrictEqual(payload.postgres, stored.postgres);
  assert.deepStrictEqual(payload.redis, stored.redis);
  assert.deepStrictEqual(payload.embeddings, stored.embeddings);
  assert.deepStrictEqual(payload.instagram, { ...stored.instagram, clientId: 'unsaved-ig' });
  assert.ok(!('linkedin' in payload), 'database saves cannot overwrite the unified LinkedIn connection');
  assert.ok(!('analytics' in payload), 'database/social saves cannot overwrite Google report credentials');
  assert.strictEqual(requests.at(-1).headers['X-CSRF-Token'], 'fixture-csrf');

  fail = true;
  await context.loadDatabaseSettings();
  assert.strictEqual(node('db-save-btn').disabled, true);
  assert.strictEqual(node('db-ig-client-id').value, 'unsaved-ig', 'failed reads preserve displayed values');
  assert.match(node('db-save-status').textContent, /Nothing was written.*Reload before saving/);
  const count = requests.length;
  await node('db-save-btn').listeners.click();
  assert.strictEqual(requests.length, count, 'a failed read cannot lead to a default-valued write');
  fail = false; malformed = true;
  await context.loadDatabaseSettings();
  assert.strictEqual(node('db-save-btn').disabled, true, 'a successful invalid response is not a usable settings read');
  malformed = false;
  await context.loadDatabaseSettings();
  assert.strictEqual(node('db-save-btn').disabled, false, 'explicit retry recovers after failed reads');
  assert.strictEqual(node('db-ig-client-id').value, stored.instagram.clientId);
  assert.strictEqual(node('db-li-client-id').value, 'unsaved-li', 'database reloads leave the independently edited LinkedIn section untouched');
  duringRead = () => {
    node('db-ig-client-id').value = 'edited-during-read';
    vm.runInContext('databaseSettingsDirty=true;databaseSettingsRevision++', context);
  };
  await context.loadDatabaseSettings();
  assert.strictEqual(node('db-ig-client-id').value, 'edited-during-read', 'an in-flight read must not overwrite newer edits');
  assert.strictEqual(node('db-save-btn').disabled, true, 'an interrupted initial read cannot save unloaded defaults');
  duringRead = undefined;
  vm.runInContext('databaseSettingsDirty=false', context);
  await context.loadDatabaseSettings();
  duringSave = () => {
    node('db-ig-client-id').value = 'edited-during-save';
    vm.runInContext('databaseSettingsDirty=true;databaseSettingsRevision++', context);
  };
  await node('db-save-btn').listeners.click();
  assert.strictEqual(node('db-ig-client-id').value, 'edited-during-save');
  assert.strictEqual(vm.runInContext('databaseSettingsDirty', context), true, 'a completed save cannot mark newer edits as saved');
  assert.match(node('db-save-status').textContent, /newer edits are still unsaved/);
  passed++;
  console.log('  ✓ reorganized settings retain all stored fields, masked secrets, independent report access and unsaved values; failed reads cannot overwrite them');
}
async function checkSharedNavigationRuntime() {
  const source = fs.readFileSync(path.join(root, 'public', 'ui', 'animations.js'), 'utf8');
  const events = {};
  const emitted = [];
  const storage = new Map([['snfx-jelly', 'false']]);
  const canvasContext = new Proxy({}, { get: (_target, key) =>
    key === 'createRadialGradient' || key === 'createLinearGradient'
      ? () => ({ addColorStop() {} }) : () => {} });
  function node() {
    const classes = new Set();
    return {
      listeners: {}, dataset: {}, style: {}, children: [], paused: true,
      classList: {
        add: value => classes.add(value), remove: value => classes.delete(value),
        contains: value => classes.has(value),
        toggle(value, on) { if (on ?? !classes.has(value)) classes.add(value); else classes.delete(value); },
      },
      addEventListener(name, fn) { this.listeners[name] = fn; },
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.children.push(child); },
      replaceChildren(...children) { this.children = children; },
      removeAttribute(name) { delete this[name]; },
      getContext: () => canvasContext,
      load() {}, play() { this.paused = false; return Promise.resolve(); },
      pause() { this.paused = true; },
    };
  }
  const nodes = Object.fromEntries(['jellyToggle', 'bubbleToggle', 'snowToggle',
    'codeRainToggle', 'musicToggle', 'bgMusic', 'songSelector', 'songList'].map(id => [id, node()]));
  const themeOptions = [];
  const rainOptions = [];
  let resolveSongs;
  const songResponse = new Promise(resolve => { resolveSongs = resolve; });
  const window = {
    innerWidth: 390, innerHeight: 844,
    addEventListener(name, fn) { events[name] = fn; },
    dispatchEvent(event) { emitted.push(event); },
    SNFXTheme: { init(options) { themeOptions.push(options); return { get: () => options.defaultTheme }; } },
    SNFXCodeRain: { init: options => rainOptions.push(options) },
  };
  const context = {
    window, performance: { now: () => 0 }, requestAnimationFrame() {},
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
    document: {
      currentScript: { closest: () => null }, createElement: node, body: node(),
      getElementById: id => nodes[id] || null, addEventListener() {},
    },
    fetch: () => songResponse, console,
  };
  vm.runInNewContext(source, context);
  const defaults = Promise.resolve({ theme: 'auto', jellyfish: true, bubbles: true, snowflakes: false, coderain: true, music: 'off' });
  window.SNFXNavigation.init(defaults);
  window.SNFXNavigation.init(defaults);
  await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(themeOptions.length, 1, 'reinitializing must not duplicate listeners or renderers');
  assert.strictEqual(window.snfxTheme.get(), 'auto', 'the widget uses the same theme manager on both pages');
  assert.strictEqual(storage.get('snfx-theme-default'), 'auto');
  assert.strictEqual(themeOptions[0].toggleBtn, undefined, 'no independent color-mode toggle is bound');
  assert.strictEqual(nodes.jellyToggle.classList.contains('active'), false, 'local jellyfish preference wins over site defaults');
  assert.strictEqual(nodes.bubbleToggle.classList.contains('active'), true);
  assert.strictEqual(rainOptions[0].defaultEnabled, true);
  nodes.jellyToggle.listeners.click();
  assert.strictEqual(storage.get('snfx-jelly'), 'true');
  assert.strictEqual(emitted.at(-1).type, 'snfx-jellyfish-toggle');
  assert.strictEqual(emitted.at(-1).detail, true, 'the shared control updates the real scene event');
  nodes.bubbleToggle.listeners.click();
  nodes.snowToggle.listeners.click();
  assert.strictEqual(nodes.bubbleToggle.classList.contains('active'), false);
  assert.strictEqual(nodes.snowToggle.classList.contains('active'), true);
  events['snfx:music-catalogue']({ detail: ['new.mp3'] });
  resolveSongs({ ok: true, json: async () => ['stale.mp3'] });
  await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(nodes.songList.children[0].dataset.song, 'new.mp3', 'an in-flight initial catalogue cannot resurrect a removed track');
  assert.strictEqual(nodes.bgMusic.paused, true, 'catalogue changes never start music');
  events['snfx:music-catalogue']({ detail: [] });
  assert.strictEqual(nodes.songList.children.length, 0);
  assert.strictEqual(nodes.bgMusic.src, undefined, 'removing the final track clears the player');
  nodes.bgMusic.listeners.ended();
  assert.strictEqual(nodes.bgMusic.src, undefined, 'an empty catalogue cannot request an undefined track');
  passed++;
  console.log('  ✓ shared runtime binds theme/effects once, honors preferences and refreshes music without stale tracks or autoplay');
}
checkAppearanceNavigation().then(checkDatabaseStorage).then(checkDatabaseSettingsRetention).then(checkSplitDefaults).then(checkSharedNavigationRuntime)
  .then(() => console.log(`\n${passed} admin navigation checks passed.`))
  .catch(error => { console.error(error); process.exitCode = 1; });
