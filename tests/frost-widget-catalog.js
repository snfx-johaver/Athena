'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const frost = read('public/js/frost/Frost.js');
const css = read('public/ui/styles/frost-command-center.css');
const adminHtml = read('public/admin/index.html');
const adminJs = read('public/js/admin.js');
const index = read('public/index.html');

let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

console.log('\nfrost widget catalogue');

check('the command-center has one accessible catalogue launcher and dialog', () => {
  assert.match(frost, /className = 'frost-cc-catalog-button'/);
  assert.match(frost, /setAttribute\('aria-haspopup', 'dialog'\)/);
  assert.match(frost, /setAttribute\('aria-modal', 'true'\)/);
  assert.match(frost, /setAttribute\('aria-labelledby', 'frost-widget-catalog-title'\)/);
  assert.match(frost, /event\.key === 'Escape'/);
  assert.match(frost, /event\.key !== 'Tab'/);
});

check('catalogue add and remove persist removed state and refresh columns', () => {
  assert.match(frost, /dataset\.catalogAction = attached \? 'remove' : 'add'/);
  assert.match(frost, /savedWidgetLayout\[id\] = \{ \.\.\.\(savedWidgetLayout\[id\] \|\| \{\}\), removed: true \}/);
  assert.match(frost, /savedWidgetLayout\[id\] = \{ \.\.\.\(savedWidgetLayout\[id\] \|\| \{\}\), removed: false \}/);
  assert.match(frost, /persistWidgetLayout\(\);\s*refreshWidgetColumns\(\);\s*renderCatalog\(\)/);
});

check('server catalogue availability is authoritative', () => {
  assert.match(frost, /fetch\('\/api\/frost\/widgets', \{ cache: 'no-store' \}\)/);
  assert.match(frost, /let enabledWidgetIds = new Set\(\)/);
  assert.match(frost, /enabledWidgetIds = new Set\(Array\.isArray\(data\.enabled\) \? data\.enabled : \[\]\)/);
  assert.match(frost, /catalog\.filter\(item => enabledWidgetIds && enabledWidgetIds\.has\(item\.id\)\)/);
  assert.match(frost, /!enabledWidgetIds\.has\(id\)/);
  assert.match(frost, /panel\.dataset\.defaultRail = item\.defaultRail/);
  assert.match(frost, /registerWidget\(securityPanel, 'system-security', 'right'\);\s*widgetManager\.reconcile\(\)/);
});

check('all existing and new widgets use the shared registry', () => {
  for (const id of [
    'clock', 'weather', 'site', 'service', 'pulse', 'activity',
    'infrastructure', 'github', 'home-assistant', 'section-metrics',
    'browser-tasks', 'system-security',
  ]) {
    assert.match(frost, new RegExp(`registerWidget\\([^,]+, '${id}',`), id);
  }
  assert.doesNotMatch(frost, /data-widget-action="remove"/);
});

check('widgets have pointer, keyboard, and mobile-friendly ordering controls', () => {
  assert.match(frost, /\['move-up', '↑', 'Move widget up'\]/);
  assert.match(frost, /\['move-down', '↓', 'Move widget down'\]/);
  assert.match(frost, /button\.dataset\.widgetAction === 'move-up'/);
  assert.match(frost, /button\.dataset\.widgetAction === 'move-down'/);
  assert.match(frost, /heading\.draggable = true/);
});

check('new widget data uses only the authenticated aggregate endpoint', () => {
  assert.match(frost, /fetch\('\/api\/frost\/widgets\/data', \{ cache: 'no-store' \}\)/);
  assert.match(frost, /data\.infrastructure/);
  assert.match(frost, /data\.github/);
  assert.match(frost, /data\.homeAssistant/);
  assert.match(frost, /data\.sections/);
  assert.match(frost, /valueOrUnavailable/);
  assert.match(frost, /data\.checkedAt/);
  assert.doesNotMatch(frost, /\|\| 0/);
});

check('section metrics are reusable truthful navigation cards', () => {
  assert.match(frost, /function renderSectionMetrics\(sections\)/);
  assert.match(frost, /const list = Array\.isArray\(sections\) \? sections : \[\]/);
  assert.match(frost, /\/\^\\\/\(\?!\\\/\)\/\.test\(href\)/);
  assert.match(frost, /sectionMetricValue\(item && item\.value\)/);
  assert.match(frost, /if \(section\.unavailable\) return 'Unavailable'/);
  assert.match(frost, /'No metrics reported'/);
  assert.match(css, /\.frost-cc-section-card\s*\{[^}]*min-height:\s*44px/);
});

check('Social Scheduler uses the section contract without inventing zeroes', () => {
  assert.match(frost, /section\.id === 'social' \? '\/#social' : section\.href/);
  assert.match(frost, /\['Scheduled', 'Published', 'Failed'\]\.map/);
  assert.match(frost, /const value = section\.unavailable \? null : metric && metric\.value/);
  assert.match(frost, /if \(value === null \|\| value === undefined \|\| value === ''\) return 'Unavailable'/);
  assert.doesNotMatch(frost, /item\.value \|\| 0/);
});

check('widget data polling is visible-only and uses a reasonable cadence', () => {
  assert.match(frost, /widgetDataTimer = setInterval\(surfaceEls\.refreshWidgetData, 45000\)/);
  assert.match(frost, /if \(active\) \{[^]*?startWidgetData\(\)[^]*?\} else \{[^]*?stopWidgetData\(\)/);
});

check('Browser Tasks reacts to status and launch events', () => {
  assert.match(frost, /addEventListener\('frost:browser-task'/);
  assert.match(frost, /new CustomEvent\('frost:browser-task-launch'\)/);
  assert.match(frost, /No browser task reported/);
});

check('Browser Tasks stays isolated from provider, model, and MCP controls', () => {
  const start = frost.indexOf("const browserTasksPanel = document.createElement('section')");
  const end = frost.indexOf("const securityPanel = document.createElement('section')", start);
  assert.ok(start > -1 && end > start, 'Browser Tasks implementation block was not found');
  const browserTasks = frost.slice(start, end);
  assert.doesNotMatch(browserTasks, /provider|model-select|mcp-toggle/i);
  assert.match(frost, /document\.querySelector\('\.frost-model-select'\)/);
  assert.match(frost, /panel\.querySelector\('\.frost-mcp-toggle'\)/);
  assert.match(adminHtml, /name="cloudProvider" value="local"/);
  assert.match(adminHtml, /name="cloudProvider" value="openclaw"/);
  assert.match(adminHtml, /data-provider="openclaw"/);
});

check('Home Assistant only exposes a validated HTTP link', () => {
  assert.ok(frost.includes("typeof home.url === 'string' && /^https?:\\/\\//i.test(home.url)"));
  assert.match(frost, /homeAssistantLink\.rel = 'noopener noreferrer'/);
  assert.match(frost, /Open Home Assistant/);
});

check('admin Widgets navigation round-trips the exact backend contract', () => {
  assert.match(adminHtml, /data-panel="widgets"/);
  assert.match(adminHtml, /id="panel-widgets"/);
  assert.match(adminHtml, /id="save-widgets-btn"/);
  assert.match(adminJs, /fetch\('\/api\/frost\/widgets'/);
  assert.match(adminJs, /fetch\('\/api\/admin\/frost\/widgets', \{/);
  assert.match(adminJs, /method: 'PUT'/);
  assert.match(adminJs, /body: JSON\.stringify\(\{ enabled, homeAssistantUrl \}\)/);
  assert.match(adminJs, /headers: headers\(\)/);
  assert.match(adminJs, /typeof data\.settings\.homeAssistantUrl === 'string'/);
  assert.match(adminJs, /homeAssistantUrl\.value = data\.settings/);
  assert.match(adminHtml, /id="widget-home-assistant-url"/);
});

check('catalogue styling supports a mobile sheet and reduced motion', () => {
  assert.match(css, /\.frost-cc-catalog-backdrop/);
  assert.match(css, /@media \(max-width: 560px\)[^]*?\.frost-cc-catalog\s*\{[^}]*max-height:\s*100dvh/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[^]*?\.frost-cc-catalog-backdrop/);
  assert.match(css, /\.frost-cc-home-assistant \.frost-cc-summary\s*\{[^}]*grid-template-columns:\s*repeat\(2/);
});

check('cache-busting versions advance for every changed frontend asset', () => {
  assert.match(index, /frost-command-center\.css\?v=12/);
  assert.match(index, /Frost\.js\?v=67/);
  assert.match(adminHtml, /admin\.js\?v=62/);
});

console.log(`\n  ${checks} checks passed\n`);
