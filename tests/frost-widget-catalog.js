'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const frost = read('public/js/frost/Frost.js');
const homeWidget = read('public/js/frost/homeAssistantWidget.js');
const visualWidgets = read('public/js/frost/visualWidgets.js');
const requestFlow = read('public/js/frost/requestFlowWidget.js');
const graphExplorer = read('public/apps/architecture/graph-explorer.js');
const widgetContext = read('public/js/frost/widgetContext.js');
const widgetCoordinator = read('public/js/frost/widgetCoordinator.js');
const nativeActivitySource = read('public/js/frost/nativeActivity.js').replace(/^export /gm, '');
const widgetCatalog = read('lib/widgetCatalog.js');
const widgetLayout = read('lib/widgetLayout.js');
const widgetLayoutStore = read('public/js/frost/widgetLayoutStore.js');
const architecture = read('public/apps/architecture/architecture.js');
const app = read('public/js/app.js');
const css = read('public/ui/styles/frost-command-center.css');
const widgetControlsCss = read('public/ui/styles/frost-widget-controls.css');
const adminHtml = read('public/admin/index.html');
const adminJs = read('public/js/admin.js');
const index = read('public/index.html');
const server = read('server.js');
const { CATALOG } = require('../lib/widgetCatalog');

let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

console.log('\nfrost widget catalogue');

check('shared typography is loaded after every component variant on both Frost entry pages', () => {
  for (const entry of ['public/index.html', 'public/frost/index.html']) {
    const sheets = [...read(entry).matchAll(/<link[^>]+href="([^"]+\.css\?v=\d+)"/g)].map(match => match[1]);
    const shared = sheets.findIndex(href => href.startsWith('/ui/styles/frost-widget-controls.css?'));
    assert(shared >= 0);
    for (const file of ['frost-command-center', 'frost-native-widgets', 'frost-media', 'frost-control-widgets', 'frost-navigator']) {
      const component = sheets.findIndex(href => href.includes('/' + file + '.css?'));
      assert(component >= 0 && component < shared, `${entry}: ${file} must not override shared text roles`);
    }
  }
  assert.match(widgetControlsCss, /--widget-text-secondary:\s*var\(--muted\)/,
    'Secondary copy must reuse Clock grey, not introduce a competing palette');
  for (const role of ['heading', 'primary', 'secondary', 'supporting']) {
    assert(widgetControlsCss.includes('.frost-text-' + role), 'New widget copy has a shared ' + role + ' role');
  }
});

check('widget content reflows by card width, not just screen width', () => {
  assert.match(widgetControlsCss, /container-name:\s*frost-widget/);
  assert.match(widgetControlsCss,
    /\.frost-cc-widget \.frost-cc-kv\s*\{[^}]*grid-template-columns:\s*minmax\(0, auto\) minmax\(0, 1fr\)/);
  assert.match(widgetControlsCss,
    /@container frost-widget \(max-width: 180px\)\s*\{\s*\.frost-cc-widget \.frost-cc-kv\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(widgetControlsCss, /:is\(dt, dd\)\s*\{[^}]*min-width:\s*0;[^}]*white-space:\s*normal/);
  assert.match(widgetControlsCss,
    /\.frost-cc-weather-forecast\s*\{[^}]*grid-template-columns:\s*repeat\(5, minmax\(0, 1fr\)\)/);
  assert.match(widgetControlsCss,
    /\.frost-cc-agent-metrics\s*\{[^}]*repeat\(auto-fit, minmax\(min\(130px, 100%\), 1fr\)\)/);
  assert.match(widgetControlsCss,
    /@container frost-widget \(max-width: 320px\)[^]*?\.frost-media-now\s*\{[^}]*grid-template-columns:\s*56px minmax\(0, 1fr\)/);
  assert.match(widgetControlsCss,
    /\.frost-media-search\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) auto/);
  assert.match(widgetControlsCss,
    /\.frost-cc-widget:not\(\.frost-cc-agent-card\) > \.frost-cc-widget-heading\s*\{[^}]*padding-right:\s*var\(--widget-heading-reserve\);[^}]*padding-top:\s*0/);
  assert.doesNotMatch(widgetControlsCss, /padding-top:\s*calc\(var\(--widget-control-size\)/);
  assert.match(widgetControlsCss, /\.frost-media-result\s*\{\s*flex-wrap:\s*nowrap/);
  assert.match(widgetControlsCss, /\.frost-media-result > div\s*\{\s*flex:\s*1 1 0/);
  assert.match(widgetControlsCss, /frost-request-flow-track\s*\{[^}]*repeat\(auto-fit, minmax\(min\(120px, 100%\), 1fr\)\)/);
  assert.match(widgetControlsCss, /:has\(> \.frost-cc-widget-controls > :nth-child\(3\)\)/);
  const versions = ['public/index.html', 'public/frost/index.html'].map(entry => {
    const reference = read(entry).match(/frost-widget-controls\.css\?v=(\d+)/);
    assert(reference, entry + ': shared widget styles must be cache-versioned');
    const version = Number(reference[1]);
    assert(version >= 14, entry + ': widget refinements must not reuse the old v13 cache key');
    return version;
  });
  assert.equal(versions[0], versions[1], 'Both Frost entry pages load the same shared widget styles');
});

check('visual quality applies to docked and floating widgets without unscoped theme styles', () => {
  for (const widgetClass of ['frost-cc-widget', 'frost-native-widget', 'frost-media-widget']) {
    for (const mode of ['eco', 'balanced']) {
      assert.ok(widgetControlsCss.includes(`html[data-visual-mode="${mode}"] .${widgetClass}`));
    }
    assert.ok(widgetControlsCss.includes(`html[data-visual-mode="eco"] .${widgetClass} *`));
  }
  assert.match(css, /\.frost-cc-panel\.frost-theme-selector\s*\{/);
  assert.match(css, /\.frost-cc-panel \.frost-theme-dial\s*\{/);
});

check('shared card chrome owns button geometry instead of inheriting native content styles', () => {
  const chrome = widgetControlsCss.match(
    /\.frost-cc-widget > \.frost-cc-widget-controls > \.frost-cc-widget-control\s*\{([^}]+)\}/);
  assert.ok(chrome);
  for (const property of ['width', 'height', 'min-width', 'min-height']) {
    assert.match(chrome[1], new RegExp(`(?:^|[;\\s])${property}:\\s*var\\(--widget-control-size\\)`));
  }
  assert.match(chrome[1], /padding:\s*0/);
  assert.match(chrome[1], /font:\s*max\(var\(--site-min-font-size\), calc\(12px \* var\(--site-font-scale, 1\)\)\)\/1 var\(--font-mono/);
  assert.match(chrome[1], /border:\s*1px solid color-mix/);
  assert.match(chrome[1], /background:\s*color-mix/);
  assert.match(chrome[1], /color:\s*var\(--muted\)/);
  const navigatorCss = read('public/ui/styles/frost-navigator.css');
  assert.doesNotMatch(navigatorCss, /button:not\(\.frost-native-icon-button\)(?!:not\(\.frost-cc-widget-control\))/);
});

check('widget headings align grips and titles without dropping agent portraits', () => {
  assert.match(widgetControlsCss, /\.frost-cc-widget\.frost-cc-panel,[^]*?\.frost-cc-agent-card\.is-minimized\s*\{\s*padding:\s*16px/);
  assert.match(widgetControlsCss, /\.frost-cc-widget\.frost-cc-home-assistant\.is-minimized \.frost-cc-ha-header,[^]*?align-items:\s*flex-start;[^]*?justify-content:\s*flex-start;[^]*?gap:\s*6px/);
  assert.match(widgetControlsCss, /frost-cc-widget-grip\s*\{\s*margin-top:\s*2px/);
  assert.match(widgetControlsCss, /frost-cc-agent-portrait\s*\{\s*order:\s*1/);
  assert.match(widgetControlsCss, /\.frost-cc-home-assistant\.is-minimized > \.frost-cc-ha-header\s*\{\s*padding-right:\s*var\(--widget-heading-reserve\)/);
});

check('single-line fields and icon actions share compact desktop and accessible touch sizing', () => {
  assert.match(widgetControlsCss, /--widget-control-size:\s*20px/);
  assert.match(widgetControlsCss, /@media \(pointer: coarse\), \(max-width: 900px\)[^]*?--widget-control-size:\s*44px/);
  assert.match(widgetControlsCss, /select:not\(\[multiple\]\)[^]*?height:\s*var\(--widget-field-size, 28px\)/);
  const fields = widgetControlsCss.match(/:is\(\.frost-cc-widget, \.frost-native-browser\) :is\(\s*(input[^]*?)\)\s*\{/);
  assert.ok(fields);
  for (const type of ['checkbox', 'radio', 'range', 'file', 'hidden', 'color']) {
    assert(fields[1].includes(`:not([type="${type}"])`));
  }
  assert.match(widgetControlsCss, /button:is\(\.frost-native-icon-button, \.frost-media-icon-button\)/);
  assert.doesNotMatch(widgetControlsCss, /\.frost-media-content button\.frost-media-icon-button\s*\{[^}]*height:\s*32px/);
});

check('Navigator registers its whole heading so card controls reserve space beside the orb', () => {
  const { fixtureDom } = require('./helpers/native-widget-dom.cjs');
  const { document } = fixtureDom();
  const panel = document.createElement('section');
  const heading = document.createElement('div');
  heading.className = 'frost-navigator-heading';
  const orb = document.createElement('button');
  const title = document.createElement('h2');
  title.className = 'frost-cc-title';
  heading.append(orb, title); panel.append(heading);
  title.parentElement = heading;
  heading.matches = selectors => selectors.split(',').some(selector =>
    heading.classList.contains(selector.trim().slice(1)));
  const start = frost.indexOf('        const heading = title.parentElement?.matches(');
  const end = frost.indexOf('        heading.draggable = false;', start);
  assert(start > 0 && end > start);
  new Function('title', 'widgetIcon', frost.slice(start, end))(title, () => document.createElement('svg'));
  assert(heading.classList.contains('frost-cc-widget-heading'));
  assert(!title.classList.contains('frost-cc-widget-heading'));
  assert(heading.contains(orb));
});

check('Navigator centers unchanged-size icons inside compact buttons without padding overflow', () => {
  const source = read('public/ui/styles/frost-navigator.css');
  const controls = source.match(
    /\.frost-navigator-widget\.frost-native-widget\.frost-cc-panel \.frost-native-icon-button\s*\{([^}]+)\}/);
  assert.ok(controls);
  assert.match(controls[1], /padding:\s*0\s*;/);
  assert.match(controls[1], /place-items:\s*center\s*;/);
  assert.match(source,
    /\.frost-native-icon-button\.frost-navigator-orb\s*\{[^}]*padding:\s*6px/);
  assert.match(source, /\.frost-navigator-plan\s*\{[^}]*align-items:\s*center/);
  assert.match(source,
    /@media \(pointer: coarse\), \(max-width: 900px\)\s*\{[^]*?--navigator-orb-size:\s*48px/);
  for (const entry of ['public/index.html', 'public/frost/index.html']) {
    assert.match(read(entry), /frost-navigator\.css\?v=11/);
  }
});

check('ordinary expanded Navigator cannot shrink stacked rails into overlapping cards', () => {
  const source = read('public/ui/styles/frost-navigator.css');
  assert.doesNotMatch(source, /\.frost-cc-(?:surface|rail|widget-column)[^{}]*\[data-navigator-display="expanded"\]/);
  assert.doesNotMatch(source, /\.frost-navigator-widget\[data-navigator-display="expanded"\]\s*\{[^}]*max-height/);
  assert.match(source, /@media \(max-width: 1120px\)\s*\{\s*\.frost-cc-surface:has\(\.frost-navigator-focused\)/);
  assert.match(css, /grid-template-rows:\s*calc\([^;]+\)\s*max-content\s*max-content/);
});

check('voice buttons use theme tokens rather than dark-only surfaces', () => {
  const source = read('public/css/style.css');
  const start = source.indexOf('.frost-mute-btn {');
  const end = source.indexOf('.frost-orb-label {', start);
  assert(start > 0 && end > start);
  const buttons = source.slice(start, end);
  assert.match(buttons, /background:\s*var\(--surface-control\)/);
  assert.match(buttons, /color:\s*var\(--text\)/);
  assert.match(buttons, /\.frost-mute-btn\.muted\s*\{[^}]*var\(--danger\)[^}]*color:\s*var\(--danger\)/);
  assert.match(buttons, /\.frost-mute-btn:focus-visible\s*\{[^}]*var\(--focus-ring\)/);
  assert.doesNotMatch(buttons, /rgba\(30,\s*30,\s*50/);
});

check('shared widget registration enables detachable and spanning chrome for every card', () => {
  const start = frost.indexOf('    function registerWidget(panel, id, rail)');
  const end = frost.indexOf('    widgetManager =', start);
  const registration = frost.slice(start, end);
  assert.match(registration, /panel\.dataset\.widgetDetachable = 'true'/);
  assert.match(registration, /panel\.dataset\.widgetResizable = 'true'/);
  assert.match(registration, /\['detach', '\\u2197', 'Detach widget'\]/);
  assert.match(registration, /\['resize', '', 'Resize docked widget\. Drag or use arrow keys\.'\]/);
  assert.match(registration, /if \(action === 'resize'\) button\.appendChild\(resizeIcon\(widgetIcon\)\)/);
  assert.doesNotMatch(frost, /\['sonos', 'spotify'\]\.includes\(id\) && validFloatingWidget/);
  assert.doesNotMatch(frost, /\['routing-flow', 'request-flow', 'curator-galaxy'\]\.includes\(id\) && \[1, 2\]/);
  assert.match(widgetControlsCss, /:has\(> \.frost-cc-widget-controls > :nth-child\(5\)\)/);
});

check('layout menu escapes the clipped panel and stays within the surface', () => {
  const start = frost.indexOf("    layoutButton.addEventListener('click'");
  const end = frost.indexOf("    saveLayoutToggle.addEventListener('click'", start);
  assert(start > 0 && end > start);
  const callbacks = {};
  const layoutButton = {
    addEventListener(name, fn) { callbacks[name] = fn; },
    getBoundingClientRect() { return { left: 270, bottom: 620 }; },
    setAttribute() {},
    focus() { this.focused = true; },
  };
  const layoutPicker = { contains: () => false, addEventListener() {} };
  const layoutMenu = { hidden: true, style: {}, contains: () => false, addEventListener() {} };
  const surface = { getBoundingClientRect: () => ({ left: 0, bottom: 700, width: 320, height: 700 }) };
  const document = { addEventListener(name, fn) { callbacks[name] = fn; } };
  const window = { addEventListener() {} };
  new Function('layoutButton', 'layoutPicker', 'layoutMenu', 'surface', 'document', 'window',
    'widgetPreferencesReady', 'renderLayoutMenu', frost.slice(start, end))(
    layoutButton, layoutPicker, layoutMenu, surface, document, window, true, () => {},
  );
  callbacks.click();
  assert.equal(layoutMenu.hidden, false);
  assert.equal(layoutMenu.style.width, '296px');
  assert.equal(layoutMenu.style.left, '12px');
  assert.equal(layoutMenu.style.top, '12px');
  assert.equal(layoutMenu.style.maxHeight, '676px');
  callbacks.pointerdown({ target: {} });
  assert.equal(layoutMenu.hidden, true);
  assert.match(frost, /surface\.appendChild\(layoutMenu\)/);
});

check('the command-center has one accessible catalogue launcher and dialog', () => {
  assert.match(frost, /className = 'frost-cc-catalog-button'/);
  assert.match(frost, /className = 'frost-cc-catalog-button-icon'/);
  assert.match(frost, /toolbarStart\.appendChild\(catalogButton\)/);
  assert.match(frost, /setCatalogButtonLabel\('Widgets'\)/);
  assert.doesNotMatch(frost, /Widgets - (?:Loading|Saving|Not saved|Sign in)/);
  assert.doesNotMatch(frost, /saved:\s*'Saved'/);
  assert.match(frost, /setAttribute\('aria-haspopup', 'dialog'\)/);
  assert.match(frost, /setAttribute\('aria-modal', 'true'\)/);
  assert.match(frost, /setAttribute\('aria-labelledby', 'frost-widget-catalog-title'\)/);
  assert.match(frost, /event\.key === 'Escape'/);
  assert.match(frost, /event\.key !== 'Tab'/);
});

check('catalogue add and remove persist removed state and refresh columns', () => {
  assert.match(frost, /dataset\.catalogAction = 'add'/);
  assert.match(frost, /savedWidgetLayout\[id\] = \{ \.\.\.\(savedWidgetLayout\[id\] \|\| \{\}\), removed: true \}/);
  assert.match(frost, /savedWidgetLayout\[id\] = \{ \.\.\.\(savedWidgetLayout\[id\] \|\| \{\}\), removed: false \}/);
  assert.match(frost, /persistWidgetLayout\(\);\s*refreshWidgetColumns\(\);\s*renderCatalog\(\)/);
});

check('catalogue search filters real cards locally and keeps permissions, actions and focus intact', () => {
  const document = {
    activeElement: null, body: { children: [] },
    createElement(tag) {
      return {
        tagName: tag, children: [], dataset: {}, attributes: {}, listeners: {}, value: '', textContent: '',
        setAttribute(name, value) { this.attributes[name] = value; },
        append(...nodes) { this.children.push(...nodes); },
        appendChild(node) { this.append(node); return node; },
        replaceChildren(...nodes) { this.children = nodes; },
        addEventListener(name, callback) { this.listeners[name] = callback; },
        focus() { document.activeElement = this; },
        select() { this.selected = true; },
      };
    },
  };
  const catalog = [
    { id: 'clock', title: 'Clock', description: 'Digital local time.', category: 'Essentials' },
    { id: 'weather', title: 'Weather', description: 'Five-day forecast.', category: 'Essentials' },
    { id: 'site-status', title: 'Site status', description: 'Network health and connected services.', category: 'Operations' },
    { id: 'disabled', title: 'Hidden weather', description: 'Forecast.', category: 'Disabled category' },
    { id: 'missing-clock', title: 'Missing clock', description: 'Not mounted.', category: 'Missing category' },
  ];
  const registry = new Map(catalog.filter(item => item.id !== 'missing-clock').map(item =>
    [item.id, { dataset: { widgetReady: 'true' }, attached: item.id === 'clock' }]));
  const enabled = new Set(catalog.filter(item => item.id !== 'disabled').map(item => item.id));
  const controlsStart = frost.indexOf("    const catalogList = document.createElement('div');");
  const controlsEnd = frost.indexOf('    const catalogStatus =', controlsStart);
  const renderStart = frost.indexOf('    function renderCatalog()');
  const renderEnd = frost.indexOf('    function closeCatalog(', renderStart);
  const openStart = frost.indexOf('    function openCatalog()');
  const inputStart = frost.indexOf("    catalogSearch.addEventListener('input'");
  const inputEnd = frost.indexOf("    catalogButton.addEventListener('click'", inputStart);
  assert(controlsStart > 0 && controlsEnd > controlsStart && renderEnd > renderStart
    && openStart > renderEnd && inputStart > openStart && inputEnd > inputStart);
  const api = new Function('document', 'catalog', 'enabledWidgetIds', 'widgetRegistry', `
    const catalogStatus = document.createElement('p');
    const catalogClose = document.createElement('button');
    const catalogButton = document.createElement('button');
    const catalogBackdrop = document.createElement('div');
    const catalogDialog = { open: false, showModal() { this.open = true; } };
    const catalogBody = { scrollTop: 200 };
    const surface = { children: [] };
    let catalogInertElements = [], catalogLoaded = true, catalogError = '', refreshes = 0;
    const nativeActivityEnabled = false, widgetPreferencesReady = true;
    const activityWidgetId = id => id;
    const widgetConnected = panel => panel.attached;
    const widgetPreview = () => document.createElement('div');
    const refreshWidgetCatalog = () => { refreshes++; };
    ${frost.slice(controlsStart, controlsEnd)}
    ${frost.slice(renderStart, renderEnd)}
    ${frost.slice(openStart, inputStart)}
    ${frost.slice(inputStart, inputEnd)}
    return { catalogList, catalogSearch, catalogSearchLabel, catalogStatus, catalogDialog, catalogBody, openCatalog,
      refreshes: () => refreshes, setError: value => { catalogError = value; } };
  `)(document, catalog, enabled, registry);
  const cards = () => api.catalogList.children.flatMap(group =>
    group.children?.filter(child => child.className === 'frost-cc-catalog-item') || []);
  const titles = () => cards().map(card => card.children[1].children[0].textContent);
  const search = value => {
    api.catalogSearch.value = value;
    api.catalogSearch.listeners.input();
    assert.equal(api.catalogBody.scrollTop, 0, 'New results start at the top, even after scrolling');
  };
  assert.equal(api.catalogSearch.type, 'search');
  assert.equal(api.catalogSearchLabel.textContent, 'Search widgets');
  assert.equal(api.catalogSearch.attributes['aria-controls'], api.catalogList.id);
  search('');
  assert.deepEqual(titles(), ['Clock', 'Weather', 'Site status']);
  assert.equal(cards()[0].children[2].textContent, 'Added', 'Filtering does not remove an added widget');
  assert.equal(cards()[1].children[2].textContent, 'Add');
  search('  WEATHER    forecast  ');
  assert.deepEqual(titles(), ['Weather'], 'All query terms match case-insensitively across name and description');
  assert.match(api.catalogStatus.textContent, /^1 of 3 widgets match/);
  assert.equal(api.catalogList.children.length, 1, 'Nonmatching category headings disappear too');
  search('essentials');
  assert.deepEqual(titles(), ['Clock', 'Weather']);
  search('network health');
  assert.deepEqual(titles(), ['Site status']);
  search('site-status');
  assert.deepEqual(titles(), ['Site status'], 'Identifiers are searchable too');
  search('[');
  assert.equal(cards().length, 0, 'Search treats punctuation literally, not as a regular expression');
  assert.match(api.catalogList.children[0].textContent, /No widgets match.*Clear the search/);
  search('   ');
  assert.equal(cards().length, 3, 'Clearing the query restores every available card');
  assert.equal(api.refreshes(), 0, 'Typing filters locally without catalogue requests or layout writes');
  search('weather');
  api.openCatalog();
  assert.equal(api.catalogDialog.open, true, 'The catalogue uses the shared native modal layer');
  assert.strictEqual(document.activeElement, api.catalogSearch, 'Opening the catalogue focuses search');
  assert.equal(api.catalogSearch.selected, true);
  assert.deepEqual(titles(), ['Weather'], 'The query survives closing/reopening and ordinary rerenders');
  search('clock');
  assert.strictEqual(document.activeElement, api.catalogSearch, 'Filtering never steals input focus');
  assert.equal(registry.get('clock').attached, true);
  catalog.push({ id: 'theme-selector', title: 'Theme & Visuals', category: 'Essentials' });
  registry.set('theme-selector', { dataset: { widgetReady: 'true' }, attached: false });
  search('theme');
  assert.deepEqual(titles(), ['Theme & Visuals']);
  assert.equal(cards()[0].children[2].href, '/admin#widgets');
  assert.match(cards()[0].children[1].children[1].textContent, /Disabled in site settings/);
  assert.equal(enabled.has('theme-selector'), false, 'Discovery does not override the administrator setting');
  api.setError('Catalogue unavailable');
  search('no match');
  assert.equal(api.catalogStatus.textContent, 'Catalogue unavailable', 'A match count cannot hide a catalogue error');
  assert.match(frost, /catalogHead\.append\(catalogTitle, catalogClose, catalogSettings, catalogSearchLabel\)/);
  assert.match(frost, /catalogDialog\.append\(catalogHead, catalogBody\)/);
  assert.match(css, /\.frost-cc-catalog-search input\s*\{[^}]*width: 100%/);
});

check('catalogue settings shortcut opens the existing Admin widgets destination before search', () => {
  const { fixtureDom } = require('./helpers/native-widget-dom.cjs');
  const dom = fixtureDom();
  dom.document.createTextNode = text => {
    const node = dom.document.createElement('span'); node.textContent = text; return node;
  };
  const widgetIcon = new Function('document', read('public/js/frost/widgetIcons.js').replace(/^export /gm, '')
    + '\nreturn widgetIcon;')(dom.document);
  const header = dom.document.createElement('header');
  const title = dom.document.createElement('h2'), close = dom.document.createElement('button'), search = dom.document.createElement('label');
  const source = frost.match(/const catalogSettings = document\.createElement\('a'\);[\s\S]+?catalogHead\.append\([^;]+;/);
  assert.ok(source);
  new Function('document', 'widgetIcon', 'catalogHead', 'catalogTitle', 'catalogClose', 'catalogSearchLabel', source[0])(
    dom.document, widgetIcon, header, title, close, search);
  const link = header.querySelector('a');
  assert.equal(link.href, '/admin#widgets');
  assert.equal(link.textContent, 'Widget settings');
  assert.ok(link.querySelector('svg'));
  assert.equal(header.children.indexOf(link) < header.children.indexOf(search), true);
  assert.match(adminHtml, /data-panel="widgets"/);
});

check('security MDI fallbacks distinguish alarm and lock actions and safely handle unknown names', () => {
  const { fixtureDom } = require('./helpers/native-widget-dom.cjs');
  const { document } = fixtureDom();
  const widgetIcon = new Function('document', read('public/js/frost/widgetIcons.js').replace(/^export /gm, '')
    + '\nreturn widgetIcon;')(document);
  const iconPath = name => widgetIcon(name, document).querySelector('path').getAttribute('d');
  const names = ['mdi:shield-home', 'mdi:shield-lock', 'mdi:shield-moon', 'mdi:shield-airplane',
    'mdi:shield-off', 'mdi:lock', 'mdi:lock-open-variant'];
  const icons = names.map(iconPath);
  assert.equal(new Set(icons).size, names.length);
  assert.ok(icons.every(icon => icon && icon !== iconPath('not-an-icon')));
  assert.equal(iconPath('mdi:lock'), iconPath('lock'));
  assert.equal(iconPath('__proto__'), iconPath('not-an-icon'));
});

check('server catalogue availability is authoritative', () => {
  assert.match(frost, /fetch\('\/api\/frost\/widgets', \{ cache: 'no-store' \}\)/);
  assert.match(frost, /let enabledWidgetIds = new Set\(\)/);
  assert.match(frost, /enabledWidgetIds = new Set\(Array\.isArray\(data\.enabled\) \? data\.enabled : \[\]\)/);
  assert.match(frost, /catalog\.filter\(item => enabledWidgetIds && \(enabledWidgetIds\.has\(item\.id\) \|\| item\.id === 'theme-selector'\)\s*&& activityWidgetId\(item\.id, nativeActivityEnabled\) === item\.id\)/);
  assert.match(frost, /!enabledWidgetIds\.has\(id\)/);
  assert.match(frost, /panel\.dataset\.defaultRail = item\.defaultRail/);
  assert.match(frost, /registerWidget\(securityPanel, 'system-security', 'right'\);\s*widgetManager\.reconcile\(\)/);
});

check('all existing and new widgets use the shared registry', () => {
  for (const id of [
    'clock', 'weather', 'pulse', 'activity',
    'infrastructure', 'github', 'home-assistant', 'section-metrics',
    'browser-tasks', 'system-security', 'theme-selector',
  ]) {
    assert.match(frost, new RegExp(`registerWidget\\([^,]+, '${id}',`), id);
  }
  assert.match(frost, /\['remove', '×', 'Remove widget'\]/);
  assert.match(frost, /button\.dataset\.widgetAction === 'remove'[^]*?removeWidget\(panel\)[^]*?catalogButton\.focus/);
});

check('Stack Pulse is the only operations card for site, services and vitals', () => {
  const { normalizeEnabled } = require('../lib/widgetCatalog');
  assert.deepStrictEqual(normalizeEnabled(['site', 'service', 'pulse']), ['pulse']);
  assert.deepStrictEqual(normalizeEnabled(['service']), ['pulse']);
  assert.deepStrictEqual(normalizeEnabled([]), []);
  assert(!CATALOG.some(item => ['site', 'service'].includes(item.id)));
  assert.doesNotMatch(frost, /registerWidget\([^,]+, '(?:site|service)',/);
  assert.match(frost, /pulseBody\.append\(sitePanel, svcPanel, vitalsPanel\)/);
  assert.doesNotMatch(frost, /pulsePanel\.dataset\.widgetReady = 'false'/);
});

check('routing, graph exploration, request flow and Curator are independent visual widgets', () => {
  for (const id of ['routing-flow', 'graph-explorer', 'request-flow', 'curator-galaxy']) {
    assert.match(widgetCatalog, new RegExp(`id: '${id}'[^]*?defaultEnabled: true`));
    assert.match(visualWidgets, new RegExp(`'${id}'`));
  }
  assert.match(graphExplorer, /root\.mountFrostGraphExplorerWidget = async function/);
  assert.match(graphExplorer, /mount\(host, \{ compact: true, signal \}\)/);
  assert.match(graphExplorer, /root\.mountArchitectureGraphExplorer = mount/);
  assert.match(server, /normalizeWidgetIdsForCatalog\(widgetSettings\.enabled, widgetSettings\.widgetCatalogVersion\)/);
  assert.match(server, /widgetCatalogVersion: WIDGET_CATALOG_VERSION/);
  assert.match(widgetContext, /\['graph-explorer', 'Graph Explorer'/);
  assert.match(visualWidgets, /new AbortController\(\)/);
  assert.match(visualWidgets, /setTimeout\(\(\) => controller\.abort/);
  assert.match(visualWidgets, /card\.view\?\.destroy\(\)/);
  assert.doesNotMatch(visualWidgets, /dialog\.showModal\(\)/);
  assert.match(visualWidgets, /mountFrostRequestFlowWidget/);
  assert.match(requestFlow, /className = 'frost-request-flow-track'/);
  assert.match(requestFlow, /window\.addEventListener\('frost:request-path', render, \{ signal \}\)/);
  assert.match(css, /\.frost-request-flow-node\s*\{[^}]*animation:\s*frost-request-node/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[^]*?\.frost-request-flow-node/);
  assert.match(visualWidgets, /dataset\.widgetResizable = 'true'/);
  assert.match(frost, /button\.dataset\.widgetAction === 'resize'/);
  assert.match(frost, /span: persisted\.span === 'full' \? 'full' : persisted\.span \|\| 1/);
  assert.match(widgetLayout, /entry\.span !== undefined && !\[1, 2, 3, 4, 5, 6, 'full'\]\.includes\(entry\.span\)/);
  assert.match(widgetLayoutStore, /entry\.span === undefined \|\| \[1, 2, 3, 4, 5, 6, 'full'\]\.includes\(entry\.span\)/);
  assert.match(architecture, /window\.mountFrostRoutingWidget = async function/);
  assert.match(architecture, /container\.className = 'arch-root frost-cc-routing-view'/);
  assert.doesNotMatch(architecture, /frost:request-path/);
  assert.match(app, /window\.mountFrostGalaxyWidget = async function/);
  assert.match(app, /fetch\('\/api\/kometa\/plex\/library'/);
});

check('chat context reveals relevant widgets without replacing normal chat', () => {
  for (const id of CATALOG.map(item => item.id)) {
    assert.match(widgetContext, new RegExp(`\\['${id}',`));
  }
  assert.match(widgetContext, /system security\|security status/);
  assert.match(widgetContext, /if \(!ids\.length\) return false/);
  assert.match(app, /window\.SNFXHandleWidgetCommand[\s\S]*?widgetHandled = !!\(widgetResult && widgetResult\.handled\)/);
  assert.match(app, /if \(widgetHandled\)[\s\S]*?appendMessage\('assistant', widgetResult\.message\)/);
  assert.match(frost, /const handleWidgetCommand = text =>/);
  assert.match(frost, /if \(isExplicitWidgetCommand\(text\)\) \{[\s\S]*?applyTargetedWidgetCommand\(command, text\)/);
  assert.match(frost, /window\.SNFXHandleWidgetCommand = handleWidgetCommand/);
  assert.match(frost, /const commandResult = handleWidgetCommand\(event\.detail\?\.text\)[\s\S]*?event\.preventDefault\(\)/);
  assert.match(frost, /removeWidget\(panel\)/);
  assert.match(frost, /setWidgetMinimized\(panel, command\.action === 'minimize'\)/);
  assert.match(frost, /if \(command\.all\)/);
  assert.match(frost, /applyWidgetCommandToAll\(command\.action\)/);
  assert.match(frost, /for \(const \[id, panel\] of widgetRegistry\.entries\(\)\)/);
  assert.match(frost, /action === 'minimize' && savedWidgetLayout\[id\]\?\.removed === true/);
  assert.match(frost, /cancelWidgetPresentation\(id\)/);
  assert.match(frost, /removeWidget\(panel, false\)/);
  assert.match(frost, /Closed all widgets\./);
  assert.match(frost, /Minimized all open widgets\./);
  assert.match(frost, /is disabled by the site configuration/);
  assert.match(frost, /if \(!affected\.length\) \{[\s\S]*?handled: true/);
  assert.match(frost, /widgetRegistry\.get\('request-flow'\)/);
  assert.doesNotMatch(frost, /frost-cc-visual-open/);
  assert.match(frost, /tryWidgetTask: \(text\)/);
  assert.match(frost, /appendMessageToChat\(panel, 'user', text\);[\s\S]*?if \(!nativeTurn && !parseWidgetCommand\(text\)\)[\s\S]*?window\.dispatchEvent\(new CustomEvent\('frost:widget-context'/);
  assert.match(frost, /modes\.mode !== 'command-center'/);
  assert.match(frost, /setWidgetMinimized\(panel, false\)/);
  assert.match(frost, /panel\.classList\.add\('is-context-widget'\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[^]*?\.frost-cc-widget\.is-context-widget/);
});

check('the presentation coordinator shadows the compatibility path without DOM authority', () => {
  assert.match(frost, /import '\.\/widgetCoordinator\.js\?v=[1-9]\d*'/);
  assert.match(frost, /createWidgetCoordinator\(\)/);
  assert.match(frost, /shadowEnabled: data\.presentation\?\.shadowEnabled === true/);
  assert.match(frost, /knownWidgetIds: new Set\(catalog\.map\(item => item\.id\)\)/);
  assert.match(frost, /shadowPresentation\(text, command\)/);
  assert.match(frost, /shadowPresentation\(event\.detail\?\.text\)/);
  assert.match(widgetCoordinator, /const DEFAULT_SHADOW_ENABLED = false/);
  assert.match(widgetCoordinator, /function validateWidgetPresentation/);
  assert.match(widgetCoordinator, /function createWidgetCoordinator/);
  assert.doesNotMatch(widgetCoordinator, /querySelector|classList|scrollIntoView|innerHTML|outerHTML/);
});

check('widget presentation stays open while explicit commands remain reversible', () => {
  assert.match(frost, /function placeWidget\(panel, requestedRail\)/);
  assert.match(frost, /savedWidgetLayout\[id\]\?\.removed === true\) return/);
  assert.match(frost, /savedWidgetLayout\[action\.widgetId\][^]*?removed:\s*false/);
  assert.match(frost, /placeWidget\(panel, savedWidgetLayout\[action\.widgetId\]\?\.rail \|\| panel\.dataset\.defaultRail\)/);
  assert.match(frost, /persistWidgetLayout\(\)/);
  assert.match(frost, /function cancelWidgetPresentation\(id\)/);
  assert.match(frost, /clearTimeout\(state\.timer\)/);
  assert.match(frost, /activePresentations\.delete\(id\)/);
  const presenter = frost.slice(
    frost.indexOf('function presentWidgetAction(action)'),
    frost.indexOf('function presentClock(reason)')
  );
  assert.doesNotMatch(presenter, /panel\.remove\(\)|state\.wasMinimized|state\.wasConnected|layoutSnapshot/);
  assert.match(frost, /cancelWidgetPresentation\(id\)[^]*?removeWidget\(panel, false\)/);
  assert.match(frost, /cancelWidgetPresentation\(id\)[^]*?setWidgetMinimized\(panel, command\.action === 'minimize'\)/);
});

function globalWidgetCommandHarness(source = frost, native = false) {
  const start = source.indexOf('    function applyWidgetCommandToAll(action)');
  const end = source.indexOf('    const handleWidgetCommand = text =>', start);
  assert.ok(start > 0 && end > start, 'global widget command extraction failed');
  const ids = CATALOG.map(item => item.id);
  const savedWidgetLayout = Object.fromEntries(ids.map(id => [id, {
    rail: id === 'activity' ? 'right' : 'left',
    column: 0,
    order: ids.indexOf(id),
    minimized: false,
    removed: false,
  }]));
  const connected = new Set(ids.filter(id => id !== 'activity'));
  const minimizedInDom = new Set();
  const removedFromDom = new Set();
  const cancelled = new Set();
  let persisted = 0;
  const widgetRegistry = new Map(ids.map(id => [id, {
    dataset: { widgetId: id },
    getAttribute(name) { return name === 'aria-label' ? id : null; },
  }]));
  const apply = new Function(
    'widgetRegistry', 'savedWidgetLayout', 'cancelWidgetPresentation', 'removeWidget',
    'widgetConnected', 'setWidgetMinimized', 'persistWidgetLayout',
    `const nativeActivityEnabled = ${JSON.stringify(native)};
    ${nativeActivitySource}
    ${source.slice(start, end)}; return applyWidgetCommandToAll;`
  )(
    widgetRegistry,
    savedWidgetLayout,
    id => cancelled.add(id),
    panel => {
      removedFromDom.add(panel.dataset.widgetId);
      savedWidgetLayout[panel.dataset.widgetId].removed = true;
    },
    panel => connected.has(panel.dataset.widgetId),
    (panel, value) => {
      assert.equal(value, true);
      minimizedInDom.add(panel.dataset.widgetId);
    },
    () => { persisted += 1; }
  );
  return {
    apply, ids, savedWidgetLayout, connected, minimizedInDom, removedFromDom, cancelled,
    persisted: () => persisted,
  };
}

check('global minimize persists every widget including a disconnected registered panel', () => {
  const h = globalWidgetCommandHarness();
  const affected = h.apply('minimize');
  assert.equal(affected.length, h.ids.length);
  assert.equal(h.cancelled.size, h.ids.length);
  assert.equal(h.minimizedInDom.size, h.ids.length - 1);
  assert.equal(h.minimizedInDom.has('activity'), false);
  assert.equal(h.savedWidgetLayout.activity.removed, false);
  assert.equal(h.savedWidgetLayout.activity.minimized, true);
  assert.ok(h.ids.every(id => h.savedWidgetLayout[id].minimized === true));
  assert.equal(h.persisted(), 1);
});

check('global minimize skips removed entries without reopening them', () => {
  const h = globalWidgetCommandHarness();
  h.savedWidgetLayout.activity.removed = true;
  const affected = h.apply('minimize');
  assert.equal(affected.length, h.ids.length - 1);
  assert.equal(h.savedWidgetLayout.activity.removed, true);
  assert.equal(h.savedWidgetLayout.activity.minimized, false);
  assert.equal(h.cancelled.has('activity'), false);
});

check('global close still removes the complete registered set', () => {
  const h = globalWidgetCommandHarness();
  const affected = h.apply('close');
  assert.equal(affected.length, h.ids.length);
  assert.equal(h.removedFromDom.size, h.ids.length);
  assert.ok(h.ids.every(id => h.savedWidgetLayout[id].removed === true));
  assert.equal(h.persisted(), 1);
});

check('native global commands affect the merged Activity once and retain rollback aliases', () => {
  const h = globalWidgetCommandHarness(frost, true);
  const affected = h.apply('close');
  assert.equal(affected.length, h.ids.length - 2);
  assert.equal(h.removedFromDom.has('agent-tasks'), true);
  assert.equal(h.removedFromDom.has('activity'), false);
  assert.equal(h.removedFromDom.has('request-flow'), false);
  assert.equal(h.savedWidgetLayout.activity.removed, false);
  assert.equal(h.savedWidgetLayout['request-flow'].removed, false);
});

check('must-fail control rejects the released disconnected-widget continue', () => {
  const mutant = frost.replace(
    "if (action === 'minimize' && savedWidgetLayout[id]?.removed === true) continue;",
    "if (action === 'minimize' && !widgetConnected(panel)) continue;"
  );
  assert.notEqual(mutant, frost, 'mutation must alter the global minimize guard');
  const h = globalWidgetCommandHarness(mutant);
  h.apply('minimize');
  assert.throws(() => assert.equal(h.savedWidgetLayout.activity.minimized, true));
});

check('every catalogue widget has an executable natural-language context', () => {
  const module = { exports: {} };
  new Function('module', 'exports',
    widgetContext.replace(/export function /g, 'exports.').replace(
      /exports\.(\w+)\(([^)]*)\)\s*\{/g,
      'exports.$1 = function($2) {',
    ))(module, module.exports);
  const samples = {
    'frost-awareness': 'show Frost Awareness',
    'autonomous-actions': 'show Autonomous Actions',
    'ai-cost-usage': 'show the AI usage widget',
    network: 'show network health',
    audi: 'show Audi',
    lights: 'show lights',
    energy: 'show energy',
    'microsoft-todo': 'show the To Do widget',
    calendar: 'show my calendar',
    navigator: 'show the Navigator widget',
    calls: 'show the Calls widget',
    'unifi-cameras': 'show cameras',
    'markdown-workspace': 'show the OpenClaw Markdown widget',
    spotify: 'show the Spotify widget',
    'graph-explorer': 'show the Graph Explorer widget',
    'routing-flow': 'show the system routing map',
    'request-flow': 'show the AI request flow',
    'curator-galaxy': 'show the Plex movie galaxy',
    clock: 'show me the time',
    weather: 'show the weather forecast',
    'theme-selector': 'show the theme selector',
    pulse: 'show the stack pulse',
    activity: 'show recent Frost activity',
    'section-metrics': 'show website sections',
    'code-project': 'show the Code project',
    'camera-preview': 'show camera vision',
    infrastructure: 'show infrastructure CPU and storage',
    github: 'show GitHub activity',
    'home-assistant': 'show Home Assistant',
    'browser-tasks': 'show browser tasks',
    'agent-tasks': 'show delegated agent tasks',
    'system-security': 'show home security status',
    'agent-nexus': 'show the Nexus agent',
    'agent-echo': 'show the Echo agent',
    'agent-atlas': 'show the Atlas agent',
    'agent-sentinel': 'show the Sentinel agent',
    'agent-forge': 'show the Forge agent',
    'agent-keeper': 'show the Keeper agent',
    'agent-curator': 'show the Curator agent',
    'agent-grid': 'show the Grid agent',
    'agent-hearth': 'show the Hearth agent',
    'agent-aureus': 'show the Aureus agent',
    'agent-pulse': 'show the Pulse agent',
    'agent-envoy': 'show the Envoy agent',
  };
  assert.deepStrictEqual(Object.keys(samples).sort(), CATALOG.map(item => item.id).sort());
  for (const [id, text] of Object.entries(samples)) {
    assert.ok(module.exports.contextualWidgetIds(text).includes(id), `${id}: ${text}`);
    assert.deepStrictEqual(module.exports.parseWidgetCommand(text), { action: 'open', ids: [id] });
  }
});

check('Code widget references use shared controls without routing ordinary coding requests', () => {
  const module = { exports: {} };
  new Function('module', widgetContext.replace(/export /g, '') +
    ';module.exports = { parseWidgetCommand, contextualWidgetIds };')(module);
  for (const text of ['open the code workspace', 'show the code widget', 'display the code editor']) {
    assert.deepStrictEqual(module.exports.parseWidgetCommand(text), { action: 'open', ids: ['code-project'] }, text);
    assert.deepStrictEqual(module.exports.contextualWidgetIds(text), ['code-project'], text);
  }
  assert.deepStrictEqual(module.exports.parseWidgetCommand('minimize the Code project'),
    { action: 'minimize', ids: ['code-project'] });
  for (const text of ['Write code for this function', 'Explain this code', 'Review my repository']) {
    assert.equal(module.exports.parseWidgetCommand(text), null, text);
    assert.deepStrictEqual(module.exports.contextualWidgetIds(text), [], text);
  }
});

check('former Site and Services commands target the unified card, not the Pulse persona', () => {
  const module = { exports: {} };
  new Function('module', widgetContext.replace(/export /g, '') +
    ';module.exports = { parseWidgetCommand, contextualWidgetIds };')(module);
  for (const text of ['show site status', 'open service status', 'show agent services',
    'open services', 'show website status', 'minimize site', 'remove service']) {
    const command = module.exports.parseWidgetCommand(text);
    assert(command, text);
    assert.deepStrictEqual(command.ids, ['pulse'], text);
  }
  assert.deepStrictEqual(module.exports.contextualWidgetIds('site status and agent services with stack pulse'), ['pulse']);
  assert.deepStrictEqual(module.exports.parseWidgetCommand('show the Pulse agent').ids, ['agent-pulse']);
});

check('catalogue widget syntax resolves locally without broadening task requests', () => {
  const module = { exports: {} };
  new Function('module', 'exports',
    widgetContext.replace(/export function /g, 'exports.').replace(
      /exports\.(\w+)\(([^)]*)\)\s*\{/g,
      'exports.$1 = function($2) {',
    ))(module, module.exports);
  for (const item of CATALOG) {
    const text = `Show the ${item.title} widget and keep it open.`;
    assert.deepStrictEqual(
      module.exports.parseWidgetCommand(text),
      { action: 'open', ids: [item.id] },
      text,
    );
    assert.equal(module.exports.isExplicitWidgetCommand(text, item.id), true, text);
  }
  for (const [text, id] of [
    ['Show the Nexus widget.', 'agent-nexus'],
    ['Show the Social widget.', 'section-metrics'],
    ['Show the Grid widget and keep it open.', 'agent-grid'],
    ['show grid widget!', 'agent-grid'],
    ['OPEN THE AGENT GRID WIDGET.', 'agent-grid'],
    ['Could you display the Grid agent widget and leave it open?', 'agent-grid'],
    ['Show the Browser widget and keep it open.', 'browser-tasks'],
    ['OPEN BROWSER WIDGET!', 'browser-tasks'],
    ['Open the Audi widget.', 'audi'],
    ['Show the vehicle widget.', 'audi'],
    ['Show the car status widget.', 'audi'],
  ]) {
    assert.deepStrictEqual(
      module.exports.parseWidgetCommand(text),
      { action: 'open', ids: [id] },
      text,
    );
    assert.equal(module.exports.isExplicitWidgetCommand(text, id), true, text);
  }
  assert.deepStrictEqual(module.exports.contextualWidgetIds('Show the Communication widget.'), ['agent-nexus']);
  assert.deepStrictEqual(module.exports.contextualWidgetIds('Improve my communication skills.'), []);
  for (const text of ['show Social', 'open the Social widget', 'show website sections', 'show website actions']) {
    assert.deepStrictEqual(module.exports.parseWidgetCommand(text), { action: 'open', ids: ['section-metrics'] }, text);
    assert.equal(module.exports.sectionMetricsPresentationIntent(text), true, text);
  }
  for (const text of ['schedule a Social post', 'do not show the Social widget', 'change Social settings']) {
    assert.equal(module.exports.sectionMetricsPresentationIntent(text), false, text);
  }
  for (const [text, action] of [
    ['Minimize the Grid widget.', 'minimize'],
    ['Close Agent Grid widget!', 'close'],
    ['Restore the Grid widget.', 'expand'],
  ]) {
    assert.deepStrictEqual(module.exports.parseWidgetCommand(text), {
      action,
      ids: ['agent-grid'],
    }, text);
  }
  for (const [text, action] of [
    ['Minimize the Car widget.', 'minimize'],
    ['Close the Car widget.', 'close'],
    ['Restore the Car widget.', 'expand'],
  ]) {
    assert.deepStrictEqual(module.exports.parseWidgetCommand(text), { action, ids: ['audi'] }, text);
    assert.equal(module.exports.isExplicitWidgetCommand(text, 'audi'), true, text);
  }
  for (const text of [
    'Ask the Grid agent to inspect the NAS.',
    'Run the Grid agent.',
    'Build a grid widget for this dashboard.',
    'Explain how the Grid widget works.',
    'Do not show the Grid widget.',
    'The example says "Show the Grid widget".',
    'Ask the browser agent to visit example.com.',
    'Open a browser to example.com.',
    'Build a browser widget for this dashboard.',
    'Explain how the Browser widget works.',
    'Show me the HUB agent widget and summarize its current training and person KPI overview.',
    'Open the Grid agent widget. Then report current service health.',
    'Ask the Grid agent to show the NAS status.',
    'Ask HEARTH to show the home assistant lights.',
    'Open my car.',
    'Show me cars for sale.',
    'Build a Car widget for this dashboard.',
    'Explain how the Car widget works.',
    'Do not show the Car widget.',
    'The example says "Show the Car widget".',
    'Show the Car widget and report battery health.',
  ]) {
    assert.equal(module.exports.parseWidgetCommand(text), null, text);
    assert.equal(module.exports.isExplicitWidgetCommand(text), false, text);
  }
  assert.equal(
    module.exports.explicitWidgetCommandLabel('Show the Browser widget.', 'browser-tasks'),
    'Browser',
  );
});

check('targeted widget commands reuse panels, expand and focus them, and leave peers alone', () => {
  const start = frost.indexOf('    function applyTargetedWidgetCommand(command, text)');
  const end = frost.indexOf('    const handleWidgetCommand = text =>', start);
  assert.ok(start > 0 && end > start, 'targeted widget command extraction failed');
  const heading = { focusCalls: 0, focus() { this.focusCalls += 1; } };
  const grid = {
    dataset: { widgetReady: 'true', defaultRail: 'right' },
    getAttribute: name => name === 'aria-label' ? 'Grid' : null,
    querySelector: selector => selector === '.frost-cc-widget-heading' ? heading : null,
    isConnected: true,
    scrollIntoView() {},
  };
  const clock = {
    dataset: { widgetReady: 'true', defaultRail: 'left' },
  };
  const widgetRegistry = new Map([['agent-grid', grid], ['clock', clock]]);
  const savedWidgetLayout = {
    'agent-grid': { removed: true, minimized: true, rail: 'right' },
    clock: { removed: false, minimized: true, rail: 'left' },
  };
  const placements = [];
  const minimized = [];
  let persisted = 0;
  const apply = new Function(
    'widgetRegistry', 'catalog', 'explicitWidgetCommandLabel', 'enabledWidgetIds',
    'cancelWidgetPresentation', 'removeWidget', 'savedWidgetLayout',
    'setWidgetMinimized', 'placeWidget', 'persistWidgetLayout', 'window',
    `const nativeActivityEnabled = false; ${nativeActivitySource}
    ${frost.slice(start, end)}; return applyTargetedWidgetCommand;`,
  )(
    widgetRegistry, CATALOG, () => '', new Set(['agent-grid', 'clock']),
    () => {}, () => {}, savedWidgetLayout,
    (panel, value) => {
      minimized.push([panel, value]);
      savedWidgetLayout[panel === grid ? 'agent-grid' : 'clock'].minimized = value;
    },
    panel => placements.push(panel),
    () => { persisted += 1; },
    { matchMedia: () => ({ matches: true }) },
  );
  const command = { action: 'open', ids: ['agent-grid'] };
  assert.deepStrictEqual(apply(command, 'Show the Grid widget.'), {
    handled: true,
    status: 'handled',
    message: 'Opened Grid.',
  });
  apply(command, 'Show the Grid widget.');
  assert.equal(widgetRegistry.size, 2);
  assert.strictEqual(widgetRegistry.get('agent-grid'), grid);
  assert.deepStrictEqual(savedWidgetLayout['agent-grid'], {
    removed: false, minimized: false, rail: 'right',
  });
  assert.deepStrictEqual(savedWidgetLayout.clock, {
    removed: false, minimized: true, rail: 'left',
  });
  assert.deepStrictEqual(placements, [grid, grid]);
  assert.deepStrictEqual(minimized, [[grid, false], [grid, false]]);
  assert.equal(heading.focusCalls, 2);
  assert.equal(persisted, 2);
});
check('Cameras shortcut reuses the targeted reopen path and waits for account layout readiness', () => {
  const start = frost.indexOf("    const cameraLauncher = document.createElement('button');");
  const end = frost.indexOf('    registerWidget(agentTasksPanel', start);
  assert(start > 0 && end > start);
  let click, ready = false;
  const button = { setAttribute() {}, addEventListener(_name, handler) { click = handler; } };
  const notice = {}, calls = [];
  new Function('document', 'catalogButton', 'contextNotice', 'isReady', 'applyTargetedWidgetCommand', `
    const widgetPreferencesReady = isReady();
    ${frost.slice(start, end)}
  `)({ createElement: () => button }, { parentElement: { appendChild(element) { assert.equal(element, button); } } },
    notice, () => ready, command => { calls.push(command); return { message: 'Opened Cameras.' }; });
  click();
  assert.equal(calls.length, 0);
  assert.match(notice.textContent, /Wait/);
  ready = true;
  new Function('document', 'catalogButton', 'contextNotice', 'applyTargetedWidgetCommand', `
    const widgetPreferencesReady = true;
    ${frost.slice(start, end)}
  `)({ createElement: () => button }, { parentElement: { appendChild() {} } }, notice,
    command => { calls.push(command); return { message: 'Opened Cameras.' }; });
  click();
  assert.deepEqual(calls, [{ action: 'open', ids: ['unifi-cameras'] }]);
  assert.equal(notice.textContent, 'Opened Cameras.');
  assert.match(frost, /cameraLauncher\.hidden = !enabledWidgetIds\.has\('unifi-cameras'\)/);
});

check('targeted minimize never reopens a removed widget', () => {
  const start = frost.indexOf('    function applyTargetedWidgetCommand(command, text)');
  const end = frost.indexOf('    const handleWidgetCommand = text =>', start);
  const panel = {
    dataset: { widgetReady: 'true', defaultRail: 'right' },
    getAttribute: () => 'Grid',
  };
  const savedWidgetLayout = {
    'agent-grid': { removed: true, minimized: false, rail: 'right' },
  };
  let placed = 0;
  let minimized = 0;
  let persisted = 0;
  const apply = new Function(
    'widgetRegistry', 'catalog', 'explicitWidgetCommandLabel', 'enabledWidgetIds',
    'cancelWidgetPresentation', 'removeWidget', 'savedWidgetLayout',
    'setWidgetMinimized', 'placeWidget', 'persistWidgetLayout', 'window',
    `const nativeActivityEnabled = false; ${nativeActivitySource}
    ${frost.slice(start, end)}; return applyTargetedWidgetCommand;`,
  )(
    new Map([['agent-grid', panel]]), CATALOG, () => '',
    new Set(['agent-grid']), () => {}, () => {}, savedWidgetLayout,
    () => { minimized += 1; }, () => { placed += 1; },
    () => { persisted += 1; }, { matchMedia: () => ({ matches: true }) },
  );
  assert.deepStrictEqual(apply(
    { action: 'minimize', ids: ['agent-grid'] },
    'Minimize the Grid widget.',
  ), {
    handled: true,
    status: 'unavailable',
    message: 'Grid is not open.',
  });
  assert.deepStrictEqual(savedWidgetLayout['agent-grid'], {
    removed: true, minimized: false, rail: 'right',
  });
  assert.equal(placed, 0);
  assert.equal(minimized, 0);
  assert.equal(persisted, 0);
});

check('strict local widget decisions distinguish unavailable from not applicable', () => {
  assert.match(frost, /handled: false, status: 'not_applicable'/);
  assert.match(frost, /handled: true, status: 'unavailable'/);
  assert.match(frost, /handled: true,\s*status: 'handled'/);
  assert.match(frost, /if \(commandResult\?\.handled\)/);
  assert.doesNotMatch(frost, /if \(commandResult\) \{/);

  const start = frost.indexOf('    const handleWidgetCommand = text =>');
  const end = frost.indexOf('    window.SNFXHandleWidgetCommand = handleWidgetCommand;', start);
  assert.ok(start > 0 && end > start, 'widget command handler extraction failed');
  const parseWidgetCommand = text => text === 'Show the Grid widget and keep it open.'
    ? { action: 'open', ids: ['agent-grid'] }
    : null;
  const createHandler = (widgetPreferencesReady, mode = 'command-center') => new Function(
    'parseWidgetCommand', 'modes', 'widgetPreferencesReady',
    `${frost.slice(start, end)}; return handleWidgetCommand;`,
  )(parseWidgetCommand, { mode }, widgetPreferencesReady);
  assert.deepStrictEqual(
    createHandler(false)('Show the Grid widget and keep it open.'),
    {
      handled: true,
      status: 'unavailable',
      message: 'Widget settings are unavailable.',
    },
  );
  assert.deepStrictEqual(
    createHandler(false)('Ask the Grid agent to inspect the NAS.'),
    { handled: false, status: 'not_applicable' },
  );
  assert.deepStrictEqual(
    createHandler(false, 'chat')('Show the Grid widget and keep it open.'),
    { handled: false, status: 'not_applicable' },
  );
});

check('widgets use one pointer drag path plus compact keyboard movement without visible ordering buttons', () => {
  assert.match(frost, /heading\.draggable = false/);
  assert.doesNotMatch(frost, /surface\.addEventListener\('dragstart'/);
  assert.match(frost, /heading\.setAttribute\('aria-keyshortcuts', 'Alt\+ArrowUp Alt\+ArrowDown Alt\+ArrowLeft Alt\+ArrowRight'\)/);
  assert.match(frost, /heading\.addEventListener\('keydown'/);
});

check('widget data uses authenticated aggregate and Home Assistant refresh endpoints', () => {
  assert.match(frost, /fetch\('\/api\/frost\/widgets\/data', \{ cache: 'no-store' \}\)/);
  assert.match(frost, /data\.infrastructure/);
  assert.match(frost, /data\.github/);
  assert.match(frost, /renderGithub\(github\)/);
  assert.match(frost, /frost-cc-github-repos/);
  assert.match(frost, /frost-cc-github-metric/);
  assert.match(frost, /\?tab=followers/);
  assert.match(frost, /\?tab=following/);
  assert.match(frost, /githubMetric\(repoUrl, 'issues'/);
  assert.match(frost, /githubMetric\(repoUrl, 'pulls'/);
  assert.match(frost, /githubMetric\(repoUrl, 'stargazers'/);
  assert.match(homeWidget, /fetch\('\/api\/frost\/widgets\/home-assistant'/);
  assert.match(frost, /data\.sections/);
  assert.match(frost, /valueOrUnavailable/);
  assert.match(frost, /data\.checkedAt/);
  assert.doesNotMatch(frost, /\|\| 0/);
});

check('section metrics are reusable truthful navigation cards', () => {
  assert.match(frost, /function renderSectionMetrics\(sections\)/);
  assert.match(frost, /const list = Array\.isArray\(sections\) \? sections : \[\]/);
  assert.match(frost, /\/\^\\\/\(\?!\\\/\)\/\.test\(href\)/);
  assert.match(frost, /const values = section\.unavailable \? \[\] : rows/);
  assert.match(frost, /metrics\.appendChild\(createMetricRing\('Data', null, null\)\)/);
  assert.match(frost, /item && item\.label \? String\(item\.label\) : 'Metric'/);
  assert.match(css, /\.frost-cc-section-card\s*\{[^}]*min-height:\s*44px/);
});

check('Social Scheduler uses the section contract without inventing zeroes', () => {
  assert.match(frost, /section\.id === 'social' \? '\/#social' : section\.href/);
  assert.match(frost, /const values = section\.unavailable \? \[\] : rows/);
  assert.match(frost, /if \(value === null \|\| value === undefined \|\| value === ''\) return 'Unavailable'/);
  assert.doesNotMatch(frost, /item\.value \|\| 0/);
});

check('widget data polling is visible-only and uses a reasonable cadence', () => {
  assert.match(frost, /widgetDataTimer = setInterval\(surfaceEls\.refreshWidgetData, 45000\)/);
  assert.match(frost, /if \(active\) \{[^]*?startWidgetData\(\)[^]*?\} else \{[^]*?stopWidgetData\(\)/);
});

check('Browser Tasks reacts to status and launch events', () => {
  assert.match(frost, /addEventListener\('frost:browser-task'/);
  assert.match(frost, /new CustomEvent\('frost:browser-task-launch', \{ detail \}\)/);
  assert.match(frost, /No browser task reported/);
});

check('Browser Tasks stays isolated from provider, model, and MCP controls', () => {
  const start = frost.indexOf("const browserTasksPanel = document.createElement('section')");
  const end = frost.indexOf("const sectionMetricsPanel = document.createElement('section')", start);
  assert.ok(start > -1 && end > start, 'Browser Tasks implementation block was not found');
  const browserTasks = frost.slice(start, end);
  assert.doesNotMatch(browserTasks, /provider|model-select|mcp-toggle/i);
  assert.match(frost, /document\.querySelector\('\.frost-model-select'\)/);
  assert.match(frost, /panel\.querySelector\('\.frost-mcp-toggle'\)/);
  assert.doesNotMatch(adminHtml, /name="cloudProvider"/);
  assert.match(adminHtml, /id="int-native-architecture"/);
  assert.match(adminHtml, /id="int-frost-runtime-refresh"/);
  assert.match(adminHtml, /id="int-openclaw-url"/);
});

check('Home Assistant only exposes a validated HTTP link', () => {
  assert.match(homeWidget, /safeUrl\(home\.url\)/);
  assert.match(homeWidget, /link\.rel = 'noopener noreferrer'/);
  assert.match(homeWidget, /Open Home Assistant/);
});

check('admin Widgets navigation round-trips the exact backend contract', () => {
  assert.match(adminHtml, /data-panel="widgets"/);
  assert.match(adminHtml, /id="panel-widgets"/);
  assert.match(adminHtml, /id="save-widgets-btn"/);
  assert.match(adminJs, /fetch\('\/api\/admin\/frost\/widgets'/);
  assert.match(adminJs, /fetch\('\/api\/admin\/frost\/widgets', \{/);
  assert.match(adminJs, /method: 'PUT'/);
  assert.doesNotMatch(adminJs, /clearGithubToken/);
  assert.match(adminJs, /githubAdmin\.js/);
  assert.match(adminJs, /headers: headers\(\)/);
  assert.match(adminJs, /typeof settings\.homeAssistantUrl === 'string'/);
  assert.match(adminJs, /setValue\('widget-home-assistant-url'/);
  assert.match(adminJs, /homeAssistantMcpUrlConfigured/);
  assert.match(adminJs, /clearHomeAssistantMcpUrl/);
  assert.match(adminJs, /homeAssistantMcpTokenConfigured/);
  assert.match(adminJs, /clearHomeAssistantMcpToken/);
  assert.match(adminHtml, /id="widget-home-assistant-url"/);
  assert.match(adminHtml, /id="widget-home-assistant-mcp-url"/);
  assert.match(adminHtml, /id="widget-home-assistant-mcp-token"/);
  assert.match(adminHtml, /id="github-widget-repository"/);
  assert.match(adminHtml, /id="github-token"/);
  assert.doesNotMatch(adminHtml, /id="(?:widget-github-token|int-forge-token)"/);
  assert.match(adminHtml, /id="widget-weather-settings-template"/);
  assert.match(adminHtml, /id="widget-github-settings-template"/);
  assert.match(adminHtml, /id="widget-home-assistant-settings-template"/);
  assert.match(adminJs, /document\.getElementById\(`widget-\$\{item\.id\}-settings-template`\)/);
  assert.match(adminJs, /checkbox\.setAttribute\('aria-labelledby', title\.id\)/);
  assert.match(adminHtml, /github\.com\/settings\/personal-access-tokens/);
  assert.match(adminHtml, /Metadata, Contents, Issues, Pull requests and Actions read access/);
  assert.match(server, /instanceSettingsPersistence\.readGithubCredential\(\)\.token/);
  assert.doesNotMatch(server, /githubTokenEncrypted:\s*githubToken \? encrypt\(githubToken\) : ''/);
  assert.doesNotMatch(server, /settings:\s*\{[^}]*githubTokenEncrypted/);
});

check('catalogue uses the shared responsive popup shell without a separate mobile sheet', () => {
  assert.match(css, /\.frost-cc-catalog-backdrop/);
  assert.match(frost, /catalogDialog\.className = 'frost-cc-catalog frost-dialog'/);
  assert.doesNotMatch(css, /\.frost-cc-catalog\s*\{[^}]*(?:max-height|border-radius|padding):/);
  assert.match(css, /\.frost-cc-ha-badges\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit/);
  assert.match(css, /\.frost-cc-ha-badge\s*\{[^}]*height:\s*36px/);
});

check('Infrastructure uses its measured device renderer and Social retains shared metric rings', () => {
  assert.match(frost, /createInfrastructureRenderer\(infrastructureBody, formatUptime\)/);
  assert.match(frost, /infrastructureHeader\.append\(infrastructureTitle, widgetDataChecked\)/);
  assert.match(frost, /ring\.dataset\.unavailable = 'true'/);
  assert.match(frost, /measured \? `\$\{sectionMetricValue\(value\)\}\$\{suffix \|\| ''\}` : '—'/);
  assert.match(frost, /const progress = value === null \? null : total > 0 \? value \/ total \* 100 : 0/);
  assert.match(css, /\.frost-cc-metric-ring\[data-unavailable='true'\]/);
  assert.match(css, /\.frost-cc-metric-grid\s*\{[^}]*display:\s*grid/);
  assert.match(css, /\.frost-cc-section-rings\s*\{[^}]*grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/);
});

check('cache-busting versions advance for every changed frontend asset', () => {
  assert.match(index, /frost-command-center\.css\?v=[1-9]\d*/);
  assert.match(index, /Frost\.js\?v=[1-9]\d*/);
  assert.match(frost, /widgetContext\.js\?v=[1-9]\d*/);
  assert.match(frost, /widgetGrid\.js\?v=[1-9]\d*/);
  assert.match(index, /style\.css\?v=[1-9]\d*/);
  assert.match(index, /app\.js\?v=[1-9]\d*/);
  assert.match(index, /architecture\.js\?v=[1-9]\d*/);
  assert.match(adminHtml, /admin\.js\?v=[1-9]\d*/);
});

check('Social titles share the Infrastructure subcard type size', () => {
  assert.match(css, /\.frost-cc-system h3,\s*\.frost-cc-section-card > strong\s*\{\s*font-size:\s*max\(var\(--site-min-font-size\), 0\.8rem\);\s*\}/);
});

function layoutHarness(saved = {}, preferences = { left: 1, right: 1 }, source = frost) {
  let width = 3440;
  const makeRail = () => {
    const classes = new Set();
    return {
    children: [], dataset: {}, parentNode: null, hidden: false,
    style: { setProperty() {} },
    get className() { return [...classes].join(' '); },
    set className(value) { classes.clear(); value.split(' ').filter(Boolean).forEach(name => classes.add(name)); },
    classList: {
      contains: name => classes.has(name),
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); },
    },
    capturedPointers: new Set(),
    setPointerCapture(id) { this.capturedPointers.add(id); },
    hasPointerCapture(id) { return this.capturedPointers.has(id); },
    releasePointerCapture(id) { this.capturedPointers.delete(id); },
    setAttribute() {},
    contains(panel) { return panel === this || this.children.some(child => child.contains(panel)); },
    querySelectorAll(selector) {
      return this.children.flatMap(child => [
        ...(child.classList.contains(selector.slice(1)) ? [child] : []), ...child.querySelectorAll(selector),
      ]);
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    closest(selector) {
      return this.classList.contains(selector.slice(1)) ? this : this.parentNode?.closest(selector) || null;
    },
    getBoundingClientRect() { return this.bounds; },
    get firstElementChild() { return this.children[0] || null; },
    get childElementCount() { return this.children.length; },
    insertBefore(panel, before) {
      if (before === panel) return;
      if (panel.parentNode) panel.remove();
      const index = before ? this.children.indexOf(before) : this.children.length;
      assert.ok(index >= 0, 'insertBefore target must belong to this rail');
      this.children.splice(index, 0, panel);
      panel.parentNode = this;
    },
    appendChild(panel) { this.insertBefore(panel, null); },
    prepend(panel) { this.insertBefore(panel, this.firstElementChild); },
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
      this.parentNode = null;
    },
  };
  };
  const railLeft = makeRail();
  const railRight = makeRail();
  railLeft.className = railRight.className = 'frost-cc-rail';
  const surface = makeRail();
  surface.className = 'frost-cc-surface';
  const pointerHandlers = {};
  surface.addEventListener = (name, handler) => { pointerHandlers[name] = handler; };
  surface.appendChild(railLeft);
  surface.appendChild(railRight);
  const documentElement = makeRail();
  let pointTarget = null;
  const widgetRegistry = new Map([...new Set(['clock', 'github', 'infrastructure', ...Object.keys(saved)])].map(id => {
    const panel = makeRail();
    panel.dataset = { widgetId: id, defaultRail: id === 'github' ? 'right' : 'left' };
    panel.className = 'frost-cc-widget';
    return [id, panel];
  }));
  let click;
  let stored;
  const layoutStart = source.indexOf('    function widgetRail(panel)');
  const layoutEnd = source.indexOf('    function setWidgetMinimized(', layoutStart);
  const actionStart = frost.indexOf("    catalogList.addEventListener('click'");
  const actionEnd = frost.indexOf('    async function refreshWidgetCatalog()', actionStart);
  const dropStart = frost.indexOf('    let draggedWidget = null;');
  const dropEnd = frost.indexOf('    surface.appendChild(railLeft)', dropStart);
  assert.ok(layoutStart > 0 && layoutEnd > layoutStart && actionStart > 0 && actionEnd > actionStart);
  const api = new Function('widgetRegistry', 'railLeft', 'railRight', 'surface', 'localStorage', 'catalogList', 'saved', 'columnPreferences', 'document', 'window',
    `let savedWidgetLayout = saved, savedLayouts = [], activeLayoutId = 'preset:balanced';
     let applyingSavedLayout = false;
     ${nativeActivitySource}
     const nativeActivityEnabled = false;
     let widgetPreferencesReady = true;
     function queueWidgetPreferences() { localStorage.setItem('test', JSON.stringify(savedWidgetLayout)); }
     const WIDGET_LAYOUT_KEY = 'test';
     const enabledWidgetIds = new Set(widgetRegistry.keys());
     const activePresentations = new Map();
     const defaultOrder = { clock: 0, weather: 1, github: 0, infrastructure: 1 };
     function renderCatalog() {}
     function syncHomeAssistant() {}
     function syncMusic() {}
     const floatingWidgets = { contains() { return false; }, attach() {}, release() {} };
     const visualWidgets = { sync() {} };
     const widgetGrid = { layout() {} };
     const getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px', borderLeftWidth: '0px', columnGap: '12px' });
     ${source.slice(layoutStart, layoutEnd)}
     ${frost.slice(frost.indexOf('    function removeWidget('), frost.indexOf('    function registerWidget('))}
     ${frost.slice(actionStart, actionEnd)}
     ${frost.slice(dropStart, dropEnd)}
     return { placeWidget, removeWidget, persistWidgetLayout, moveWidget, widgetColumns, reflowWidgetColumns, widgetDropTarget,
       drag(panel) { draggedWidget = panel; } };`
  )(widgetRegistry, railLeft, railRight, surface,
    { setItem(_key, value) { stored = JSON.parse(value); } },
    { addEventListener(name, handler) { if (name === 'click') click = handler; } }, saved, preferences,
    {
      createElement: makeRail,
      documentElement,
      elementFromPoint() { return pointTarget; },
    },
    {
      get innerWidth() { return width; },
      matchMedia: query => ({ matches: width >= Number(query.match(/\d+/)[0]) }),
      addEventListener() {},
    });
  return {
    ...api, railLeft, railRight, widgetRegistry, surface, documentElement,
    element: makeRail,
    pointTo(element) { pointTarget = element; },
    pointer(type, event) {
      assert.ok(pointerHandlers[type], `pointer handler ${type} must be registered`);
      pointerHandlers[type]({ ...event, type });
    },
    saved: () => stored,
    order: rail => rail.querySelectorAll('.frost-cc-widget').map(panel => panel.dataset.widgetId),
    column: (rail, index = 0) => api.widgetColumns(rail)[index],
    resize(value) { width = value; api.reflowWidgetColumns(); },
    action(id, action) {
      if (action === 'remove') { api.removeWidget(widgetRegistry.get(id)); return; }
      const button = { dataset: { catalogWidget: id, catalogAction: action } };
      click({ target: { closest: () => button } });
    },
  };
}

check('actual widget removal/catalogue re-add preserves a dragged rail and order across reload', () => {
  const h = layoutHarness();
  h.resize(1279);
  for (const id of ['github', 'clock', 'infrastructure']) h.column(h.railLeft).appendChild(h.widgetRegistry.get(id));
  h.persistWidgetLayout(); // The drag/drop handler persists this exact DOM ordering.
  h.action('github', 'remove');
  const saved = h.saved();
  assert.strictEqual(saved.github.rail, 'left');
  assert.strictEqual(saved.github.removed, true);
  assert.notStrictEqual(saved.github.order, saved.clock.order, 'removed and attached cards cannot share a slot');
  h.action('github', 'add');
  assert.deepStrictEqual(h.order(h.railLeft), ['github', 'clock', 'infrastructure']);

  const reloaded = layoutHarness(saved);
  reloaded.resize(1279);
  for (const panel of reloaded.widgetRegistry.values()) reloaded.placeWidget(panel);
  assert.deepStrictEqual(reloaded.order(reloaded.railLeft), ['clock', 'infrastructure']);
  reloaded.action('github', 'add');
  assert.deepStrictEqual(reloaded.order(reloaded.railLeft), ['github', 'clock', 'infrastructure']);
  assert.deepStrictEqual(reloaded.order(reloaded.railRight), []);
});

check('multiple removals restored in reverse order do not lose their reserved positions', () => {
  const h = layoutHarness();
  h.resize(1279);
  for (const id of ['github', 'clock', 'infrastructure']) h.column(h.railLeft).appendChild(h.widgetRegistry.get(id));
  h.persistWidgetLayout();
  h.action('github', 'remove');
  h.action('clock', 'remove');
  h.action('clock', 'add');
  h.action('github', 'add');
  assert.deepStrictEqual(h.order(h.railLeft), ['github', 'clock', 'infrastructure']);
});

check('layout regression harness rejects the old detached-slot collision', () => {
  const h = layoutHarness({
    github: { rail: 'left', order: 0, removed: true },
    clock: { rail: 'left', order: 0 },
    infrastructure: { rail: 'left', order: 1 },
  });
  h.resize(1279);
  for (const panel of h.widgetRegistry.values()) h.placeWidget(panel);
  h.action('github', 'add');
  assert.throws(() => assert.deepStrictEqual(h.order(h.railLeft), ['github', 'clock', 'infrastructure']));
});

check('catalogue focus, unavailable states, and safe admin loading are wired', () => {
  assert.match(frost, /\(replacement \|\| catalogClose\)\.focus\(\)/);
  assert.match(frost, /catalogError = 'Unable to refresh the widget catalogue/);
  assert.match(frost, /button\.setAttribute\('aria-expanded'/);
  assert.match(frost, /element\.inert = true/);
  assert.doesNotMatch(frost, /securityPanel\.dataset\.widgetReady = 'false'/);
  assert.match(adminJs, /if \(!widgetsLoaded\) \{/);
  assert.match(adminJs, /button\.disabled = !widgetsLoaded/);
  assert.match(adminHtml, /id="save-widgets-btn" disabled/);
});

check('column controls are removed while docked columns still adapt to available space', () => {
  assert.doesNotMatch(frost, /const columnSettings = document\.createElement\('fieldset'\)/);
  assert.doesNotMatch(frost, /dataset\.widgetColumns/);
  assert.doesNotMatch(css, /\.frost-cc-column-settings/);
  assert.match(frost, /const columnPreferences = \{ left: 6, right: 6 \}/);
});

check('docked columns four through six survive responsive merging without overlap', () => {
  const h = layoutHarness({
    clock: { rail: 'left', order: 0, column: 3 },
    weather: { rail: 'left', order: 1, column: 4 },
    github: { rail: 'right', order: 2, column: 5 },
  }, { left: 6, right: 6 });
  h.resize(4800);
  for (const panel of h.widgetRegistry.values()) h.placeWidget(panel);
  h.persistWidgetLayout();
  const saved = JSON.stringify(h.saved());
  for (const [width, left, right] of [[1279, 1, 1], [1280, 1, 1], [1920, 2, 1],
    [2560, 3, 2], [3000, 4, 3], [3600, 5, 4], [4200, 6, 5], [4800, 6, 6]]) {
    h.resize(width);
    assert.equal(h.widgetColumns(h.railLeft).filter(column => !column.hidden).length, left);
    assert.equal(h.widgetColumns(h.railRight).filter(column => !column.hidden).length, right);
    assert.equal(h.widgetRegistry.get('github').parentNode, h.column(h.railRight, right - 1));
  }
  assert.equal(h.widgetRegistry.get('clock').parentNode, h.column(h.railLeft, 3));
  assert.equal(h.widgetRegistry.get('weather').parentNode, h.column(h.railLeft, 4));
  assert.equal(JSON.stringify(h.saved()), saved);
  h.action('github', 'remove');
  h.action('github', 'add');
  assert.equal(h.widgetRegistry.get('github').parentNode, h.column(h.railRight, 5));
});

check('responsive rails reserve legible cards and chat before adding saved columns', () => {
  assert.doesNotMatch(css, /--frost-cc-auto-columns/);
  assert.match(css, /--frost-cc-left-columns:\s*1/);
  assert.match(css, /--frost-cc-right-columns:\s*1/);
  assert.match(css, /--frost-cc-measure:\s*clamp\(0px, 100%, 720px\)/);
  assert.match(css, /--frost-cc-rail-w:\s*clamp\(250px, 16vw, 360px\)/);
  assert.match(widgetControlsCss, /--frost-cc-left-min:[^;]*\* 280px/);
  assert.match(widgetControlsCss, /--frost-cc-right-min:[^;]*\* 280px/);
  assert.match(widgetControlsCss, /--frost-cc-left-w:[^;]*\* 360px/);
  assert.match(frost, /window\.addEventListener\('resize', reflowWidgetColumns\)/);
  assert.match(frost, /surface\.style\.setProperty\(`--frost-cc-\$\{side\}-columns`, String\(count\)\)/);
  assert.match(frost, /const needsColumnRebalance = visibleColumns > 1 && !hasSecondaryPlacement;/);
  assert.match(frost, /const needsAttachedRebalance = visibleColumns > 1 && panels\.length > 1/);
  const start = frost.indexOf('    function visibleWidgetColumnCount(side)');
  const end = frost.indexOf('    function widgetColumns', start);
  const count = new Function('window', 'columnPreferences', frost.slice(start, end) + ';return visibleWidgetColumnCount;');
  for (let width = 1280; width <= 5200; width += 17) {
    const readCount = count({ innerWidth: width }, { left: 6, right: 6 });
    const columns = readCount('left') + readCount('right');
    assert(columns >= 2 && columns <= 12);
    if (columns > 2) assert(columns * 280 + (columns - 2) * 12 + 720 + 96 + 50 <= width);
    assert.equal(count({ innerWidth: width }, { left: 1, right: 1 })('left'), 1);
  }
  assert.match(css, /grid-auto-rows:\s*max-content;\s*align-content:\s*start;\s*align-items:\s*start/);
  assert.doesNotMatch(css, /grid-auto-flow:\s*dense/);
  assert.match(css, /\.frost-cc-layout-action,\s*\.frost-cc-catalog-item button,\s*\.frost-cc-widget-link\s*\{\s*min-height: 44px/);
});

check('wide screens preserve a one-column preference and rebalance an explicit two-column preference', () => {
  const h = layoutHarness({
    clock: { rail: 'left', order: 0, column: 0 },
    infrastructure: { rail: 'left', order: 1, column: 0 },
    github: { rail: 'right', order: 1, column: 0 },
  });

  check('a saved two-column preference rebalances layouts that never populated column two', () => {
    const h = layoutHarness({
      clock: { rail: 'left', order: 0, column: 0 },
      infrastructure: { rail: 'left', order: 1, column: 0 },
      github: { rail: 'right', order: 1, column: 0 },
      activity: { rail: 'right', order: 0, column: 0 },
    }, { left: 2, right: 2 });
    h.resize(2560);
    for (const panel of h.widgetRegistry.values()) h.placeWidget(panel);
    assert.equal(h.widgetRegistry.get('clock').parentNode, h.column(h.railLeft, 0));
    assert.equal(h.widgetRegistry.get('infrastructure').parentNode, h.column(h.railLeft, 1));
    assert.equal(h.widgetRegistry.get('activity').parentNode, h.column(h.railRight, 0));
    assert.equal(h.widgetRegistry.get('github').parentNode, h.column(h.railRight, 1));
  });

  check('widget chrome relies on direct manipulation instead of redundant movement buttons', () => {
    for (const action of ['move-up', 'move-down', 'move-column-left', 'move-column-right']) {
      assert.doesNotMatch(frost, new RegExp(`\\['${action}'`));
    }
    assert.match(frost, /heading\.draggable = false/);
    assert.doesNotMatch(frost,
      /surface\.addEventListener\('dragstart'|surface\.addEventListener\('dragover'|surface\.addEventListener\('drop'|surface\.addEventListener\('dragend'/);
    assert.match(frost, /surface\.addEventListener\('pointerdown'[^]*heading\.setPointerCapture\(event\.pointerId\)/);
    assert.match(frost, /document\.elementFromPoint\(event\.clientX, event\.clientY\)[^]*moveWidget\(current\.panel/);
    assert.match(css, /\.frost-cc-surface\.is-widget-dragging \.frost-cc-rail:not\(\.is-spanning\) > \.frost-cc-widget-column:not\(\[hidden\]\)/);
    assert.match(css, /\.frost-cc-widget-heading\s*\{[^}]*touch-action:\s*none/);
    assert.match(css, /\.frost-cc-surface\.is-widget-dragging,[^{]*\{[^}]*user-select:\s*none/);
    assert.match(css, /\.frost-cc-widget\.is-dragging\s*\{[^}]*pointer-events:\s*none/);
  });

  check('widget minimize and remove controls stay pinned to the top right at every width', () => {
    assert.match(css, /\.frost-cc-widget-controls\s*\{[^}]*position:\s*absolute;[^}]*top:\s*9px;[^}]*right:\s*9px;/);
    assert.doesNotMatch(css, /\.frost-cc-widget\s*>\s*\.frost-cc-widget-controls\s*\{[^}]*position:\s*static/);
    assert.doesNotMatch(css, /@media \(max-width:\s*560px\)[^]*?\.frost-cc-widget-controls\s*\{[^}]*top:\s*68px/);
  });

  check('narrow agent cards keep titles and inline metrics legible', () => {
    assert.match(css, /\.frost-cc-active \.frost-cc-agent-card\s*\{[^}]*container-type:\s*inline-size/);
    assert.match(css, /\.frost-cc-active \.frost-cc-agent-card \.frost-cc-title span\s*\{[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/);
    assert.match(css, /@container \(max-width: 320px\)[^]*?\.frost-cc-active \.frost-cc-agent-metric\[data-inline="true"\]\s*\{[^}]*grid-column:\s*1 \/ -1/);
  });
  h.resize(1280);
  for (const panel of h.widgetRegistry.values()) h.placeWidget(panel);
  assert.equal(h.widgetColumns(h.railLeft).filter(column => !column.hidden).length, 1);
  assert.equal(h.widgetRegistry.get('clock').parentNode, h.column(h.railLeft, 0));
  assert.equal(h.widgetRegistry.get('infrastructure').parentNode, h.column(h.railLeft, 0));
  assert.equal(h.widgetRegistry.get('github').parentNode, h.column(h.railRight, 0));
});

check('column allocation honors both maxima and the shared width budget', () => {
  for (const width of [1279, 1280, 1600, 2000, 2400, 3000, 3355, 4800]) {
    for (let left = 1; left <= 6; left++) {
      for (let right = 1; right <= 6; right++) {
        const h = layoutHarness({}, { left, right });
        h.resize(width);
        const l = h.widgetColumns(h.railLeft).filter(column => !column.hidden).length;
        const r = h.widgetColumns(h.railRight).filter(column => !column.hidden).length;
        assert.ok(l >= 1 && l <= left && r >= 1 && r <= right);
        if (width < 1280) assert.deepEqual([l, r], [1, 1]);
        else assert.ok(l + r <= Math.max(2, Math.floor((width - 842) / 292)));
        if (width === 4800) assert.deepEqual([l, r], [left, right]);
      }
    }
  }
});

check('wide-screen controls reject a planted three-column maximum', () => {
  const mutant = frost.replace('return counts[side];', 'return Math.min(counts[side], 3);');
  assert.notEqual(mutant, frost, 'Column cap mutation must land');
  const h = layoutHarness({}, { left: 6, right: 6 }, mutant);
  h.resize(4800);
  assert.throws(() => assert.deepEqual([
    h.widgetColumns(h.railLeft).filter(column => !column.hidden).length,
    h.widgetColumns(h.railRight).filter(column => !column.hidden).length,
  ], [6, 6]), assert.AssertionError);
});

check('independent column placement moves Weather below Clock without moving other columns', () => {
  const h = layoutHarness({
    clock: { rail: 'left', order: 0, column: 0 },
    weather: { rail: 'left', order: 1, column: 1 },
    github: { rail: 'left', order: 2, column: 2 },
    infrastructure: { rail: 'left', order: 3, column: 0 },
  }, { left: 3, right: 3 });
  for (const panel of h.widgetRegistry.values()) h.placeWidget(panel);
  const weather = h.widgetRegistry.get('weather');
  const clock = h.widgetRegistry.get('clock');
  const infrastructure = h.widgetRegistry.get('infrastructure');
  const target = h.column(h.railLeft);
  clock.bounds = { left: 0, top: 0, width: 300, height: 80 };
  infrastructure.bounds = { left: 0, top: 92, width: 300, height: 200 };
  h.drag(weather);
  const drop = h.widgetDropTarget({ target: clock, clientX: 10, clientY: 75 });
  assert.equal(drop.column, target);
  assert.equal(drop.before, infrastructure);
  h.moveWidget(weather, drop.column, drop.before);
  assert.deepStrictEqual(h.order(target), ['clock', 'weather', 'infrastructure']);
  assert.deepStrictEqual(h.order(h.column(h.railLeft, 1)), []);
  assert.deepStrictEqual(h.order(h.column(h.railLeft, 2)), ['github']);
  assert.equal(h.saved().weather.column, 0);
  const reloaded = layoutHarness(h.saved(), { left: 3, right: 3 });
  for (const panel of reloaded.widgetRegistry.values()) reloaded.placeWidget(panel);
  assert.deepStrictEqual(reloaded.order(reloaded.column(reloaded.railLeft)), ['clock', 'weather', 'infrastructure']);
  h.action('weather', 'remove');
  h.action('weather', 'add');
  assert.deepStrictEqual(h.order(target), ['clock', 'weather', 'infrastructure']);
});

check('responsive column merging restores assignments and legacy flat layouts migrate deterministically', () => {
  const h = layoutHarness({
    clock: { rail: 'left', order: 0 },
    weather: { rail: 'left', order: 1 },
    github: { rail: 'left', order: 2 },
    infrastructure: { rail: 'left', order: 3 },
  }, { left: 3, right: 3 });
  for (const panel of h.widgetRegistry.values()) h.placeWidget(panel);
  h.persistWidgetLayout();
  const saved = JSON.stringify(h.saved());
  assert.deepStrictEqual(h.order(h.column(h.railLeft)), ['clock', 'infrastructure']);
  assert.deepStrictEqual(h.order(h.column(h.railLeft, 1)), ['weather']);
  assert.deepStrictEqual(h.order(h.column(h.railLeft, 2)), ['github']);
  h.resize(2200);
  assert.deepStrictEqual(h.order(h.column(h.railLeft, 1)), ['weather', 'github']);
  h.resize(390);
  assert.deepStrictEqual(h.order(h.column(h.railLeft)), ['clock', 'infrastructure', 'weather', 'github']);
  h.resize(3440);
  assert.deepStrictEqual(h.order(h.column(h.railLeft, 1)), ['weather']);
  assert.deepStrictEqual(h.order(h.column(h.railLeft, 2)), ['github']);
  assert.equal(JSON.stringify(h.saved()), saved, 'resize must not persist collapsed positions');
});

check('empty column and canvas space append to the intended rail', () => {
  const h = layoutHarness({}, { left: 3, right: 3 });
  h.surface.bounds = { left: 0, width: 1920 };
  const columns = h.widgetColumns(h.railLeft);
  columns.forEach((column, index) => { column.bounds = { left: index * 320, width: 300 }; });
  const drop = h.widgetDropTarget({ target: h.railLeft, clientX: 650, clientY: 500 });
  assert.equal(drop.column, columns[2]);
  assert.equal(drop.before, null);
  const rightColumns = h.widgetColumns(h.railRight);
  rightColumns.forEach((column, index) => { column.bounds = { left: 1000 + index * 300, width: 280 }; });
  const blankCanvasDrop = h.widgetDropTarget({ target: h.surface, clientX: 1700, clientY: 500 });
  assert.equal(blankCanvasDrop.column, rightColumns[2]);
  assert.equal(blankCanvasDrop.before, null);
  assert.doesNotMatch(frost, /data-widget-placement|dataset\.widgetPlacement|Placement for/);
  assert.match(frost, /heading\.addEventListener\('keydown'/);
  assert.match(css, /\.frost-cc-widget-column\s*\{[^}]*flex-direction: column/);
  assert.match(css, /\.frost-cc-widget-column > \.frost-cc-panel\s*\{[^}]*flex-shrink: 0/);
});

check('pointer dragging moves a widget to an exact before-position without native drag or text selection', () => {
  const h = layoutHarness({
    clock: { rail: 'left', order: 0, column: 0 },
    infrastructure: { rail: 'left', order: 1, column: 1 },
  }, { left: 2, right: 2 });
  h.resize(2048);
  for (const panel of h.widgetRegistry.values()) h.placeWidget(panel);

  const clock = h.widgetRegistry.get('clock');
  const infrastructure = h.widgetRegistry.get('infrastructure');
  const heading = h.element();
  heading.className = 'frost-cc-widget-heading';
  clock.appendChild(heading);
  infrastructure.bounds = { top: 100, height: 120, left: 360, width: 300 };
  h.pointTo(infrastructure);

  let prevented = 0;
  const pointer = {
    pointerId: 7,
    button: 0,
    target: heading,
    clientX: 400,
    clientY: 120,
    preventDefault() { prevented += 1; },
  };
  h.pointer('pointerdown', { ...pointer, clientX: 10, clientY: 10 });
  h.pointer('pointermove', pointer);

  assert.equal(h.surface.classList.contains('is-widget-dragging'), true);
  assert.equal(clock.classList.contains('is-dragging'), true);
  h.pointer('pointerup', pointer);

  assert.equal(clock.parentNode, infrastructure.parentNode);
  assert.deepStrictEqual(h.order(infrastructure.parentNode), ['clock', 'infrastructure']);
  assert.equal(h.surface.classList.contains('is-widget-dragging'), false);
  assert.equal(clock.classList.contains('is-dragging'), false);
  assert.equal(prevented, 2, 'pointerdown and pointermove must both suppress browser text selection');
});

check('dragging wide docked widgets clamps placement to leave room for their full span', () => {
  for (const [span, expectedColumn] of [[3, 3], ['full', 0]]) {
    const h = layoutHarness({ clock: { rail: 'left', column: 0, order: 0, span } }, { left: 6, right: 1 });
    h.resize(4800);
    h.railLeft.classList.add('is-spanning');
    h.railLeft.bounds = { left: 0, width: 1200 };
    h.railLeft.clientWidth = 1200;
    h.drag(h.widgetRegistry.get('clock'));
    const drop = h.widgetDropTarget({ target: h.railLeft, clientX: 1199, clientY: 0 });
    assert.equal(drop.column, h.column(h.railLeft, expectedColumn));
  }
});

check('catalogue has inert two-column layout previews and one Add action', () => {
  assert.match(frost, /card\.append\(widgetPreview\(panel\), copy, button\)/);
  assert.match(frost, /preview\.inert = true/);
  assert.match(frost, /node\.removeAttribute\('id'\)/);
  assert.match(frost, /button\.textContent = attached \? 'Added' : 'Add'/);
  assert.match(css, /\.frost-cc-catalog-group \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
});

const gridSource = read('public/js/frost/widgetGrid.js');
const pack = new Function(gridSource.replace(/^export /gm, '') + ';return packWidgetColumns;')();
check('spanning widget rows use layout height so root zoom cannot cause overlap', () => {
  assert.match(gridSource, /height: Math\.ceil\(item\.panel\.offsetHeight\)/);
  assert.doesNotMatch(gridSource, /getBoundingClientRect\(\)\.height/);
});

check('two-column cards pack between ordinary cards without a separate top dock', () => {
  const items = [
    { id: 'clock', column: 0, span: 1, height: 100 },
    { id: 'galaxy', column: 0, span: 2, height: 270 },
    { id: 'site', column: 0, span: 1, height: 60 },
    { id: 'weather', column: 1, span: 1, height: 80 },
    { id: 'service', column: 1, span: 1, height: 50 },
    { id: 'other', column: 2, span: 1, height: 50 },
  ];
  const placed = pack(items, 3);
  const at = id => placed.find(item => item.id === id);
  assert.equal(at('galaxy').top, 154);
  assert.equal(at('site').top, 436);
  assert.equal(at('other').top, 0, 'uncovered columns remain independent');
  assert.ok(at('galaxy').top > at('clock').top);
  assert.throws(() => assert.equal(at('galaxy').top, 0), 'old top docking must fail');
  for (const a of placed) for (const b of placed) {
    if (a === b || a.column + a.span <= b.column || b.column + b.span <= a.column) continue;
    assert.ok(a.top + a.height <= b.top || b.top + b.height <= a.top, `${a.id} overlaps ${b.id}`);
  }
  assert.ok(pack(items, 1).every(item => item.span === 1 && item.column === 0));
  assert.deepEqual(pack(items, 3), placed, 'responsive collapse must not mutate saved inputs');
  const narrow = pack(items.map(item => item.id === 'galaxy' ? { ...item, span: 1 } : item), 3);
  assert.equal(narrow.find(item => item.id === 'galaxy').top, 112);
  assert.equal(pack([{ id: 'wide', column: 5, span: 2, height: 100 }], 6)[0].column, 4);
  const full = pack([
    { id: 'above', column: 0, span: 1, height: 60 },
    { id: 'expand', column: 0, span: 'full', height: 120 },
    { id: 'below', column: 0, span: 1, height: 50 },
  ], 3);
  assert.deepEqual(full.find(item => item.id === 'expand'), {
    id: 'expand', column: 0, span: 3, height: 120, top: 72,
  });
  assert.ok(full.find(item => item.id === 'below').top >= 204,
    'a full-width docked widget reserves every column until its bottom');
  assert.doesNotMatch(frost, /frost-cc-wide-widgets/);
});

(async () => {
  const visualModeSource = read('public/js/frost/visualMode.js').replace(/^export /gm, '');
  const visualEvents = [], storageListeners = [];
  const values = new Map();
  const visualDocument = { documentElement: { dataset: {} } };
  const visualMode = new Function('localStorage', 'document', 'window', 'CustomEvent',
    `${visualModeSource}; return { getVisualMode, initializeVisualMode, setVisualMode };`)({
    getItem: key => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
  }, visualDocument, {
    dispatchEvent: event => visualEvents.push(event),
    addEventListener: (name, listener) => storageListeners.push([name, listener]),
  }, class CustomEvent { constructor(type, options) { this.type = type; this.detail = options.detail; } });
  check('shared visual mode defaults to Cinematic and broadcasts validated saved changes', () => {
    assert.strictEqual(visualMode.getVisualMode(), 'cinematic');
    visualMode.initializeVisualMode();
    assert.strictEqual(visualDocument.documentElement.dataset.visualMode, 'cinematic');
    assert.strictEqual(visualMode.setVisualMode('eco'), 'eco');
    assert.strictEqual(visualMode.getVisualMode(), 'eco');
    assert.strictEqual(visualDocument.documentElement.dataset.visualMode, 'eco');
    assert.strictEqual(visualEvents.at(-1).detail, 'eco');
    assert.throws(() => visualMode.setVisualMode('extreme'), /must be eco, balanced, or cinematic/);
    const listenerCount = storageListeners.length;
    visualMode.initializeVisualMode();
    assert.strictEqual(storageListeners.length, listenerCount, 'initialization must not duplicate storage listeners');
  });
  const start = adminJs.indexOf('  let widgetsLoaded = false;');
  const end = adminJs.indexOf("  document.querySelectorAll('.sidebar-link[data-panel=\"widgets\"]')", start);
  assert.ok(start > 0 && end > start, 'Admin widget implementation extraction failed');
  const requests = [];
  let save;
  const elements = {
    'widgets-list': {},
    'widgets-status': {},
    'home-automation-widgets-list': {},
    'save-home-automation-btn': { addEventListener() {} },
    'save-widgets-btn': { addEventListener(_name, handler) { save = handler; } },
    'widget-home-assistant-url': { value: '' },
  };
  const load = new Function('document', 'fetch', 'headers', `${adminJs.slice(start, end)}; return loadWidgets;`)(
    { getElementById: id => elements[id], querySelectorAll: () => [] },
    async (url, options) => {
      requests.push({ url, options });
      return { ok: false, status: 503, json: async () => ({ error: 'Fixture unavailable' }) };
    },
    () => ({})
  );
  await load();
  await save({ currentTarget: { id: 'save-widgets-btn' } });
  check('actual failed admin load cannot save an empty availability list', () => {
    assert.strictEqual(elements['save-widgets-btn'].disabled, true);
    assert.match(elements['widgets-list'].innerHTML, /Unable to load/);
    assert.match(elements['widgets-status'].textContent, /Load the widget catalogue before saving/);
    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].options.method, undefined);
  });
  console.log(`\n  ${checks} checks passed\n`);
})().catch(error => {
  console.error(error);
  process.exit(1);
});
