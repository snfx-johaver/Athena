'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'admin', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public', 'css', 'admin.css'), 'utf8');
const js = fs.readFileSync(path.join(root, 'public', 'js', 'admin.js'), 'utf8');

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

test('persistent top navigation groups every admin panel', () => {
  const topbar = html.match(/<header class="admin-topbar">([\s\S]*?)<\/header>/);
  assert(topbar, 'admin topbar is missing');
  const linkedPanels = Array.from(topbar[1].matchAll(/data-panel="([^"]+)"/g), match => match[1]);
  const panelIds = Array.from(html.matchAll(/id="panel-([^"]+)"/g), match => match[1]);
  assert.deepStrictEqual(
    [...new Set(linkedPanels)].sort(),
    [...new Set(panelIds)].sort(),
    'top navigation must expose every admin panel'
  );
  for (const group of ['Content', 'Frost', 'Connections', 'Operations', 'Administration']) {
    assert(topbar[1].includes(`<summary>${group}</summary>`), `missing ${group} menu`);
  }
});

test('integrations are divided into four complete categories', () => {
  for (const group of ['assistant', 'media', 'tools', 'identity']) {
    assert(html.includes(`data-integration-group="${group}"`), `missing ${group} integration tab`);
    assert(html.includes(`data-integration-section="${group}"`), `missing ${group} integration content`);
  }
  const integrationPanel = html.match(/id="panel-integrations"([\s\S]*?)<!-- Database Panel -->/);
  assert(integrationPanel, 'integration panel is missing');
  const blocks = Array.from(integrationPanel[1].matchAll(/<div class="content-block"([^>]*)>/g));
  assert.strictEqual(blocks.length, 17, 'unexpected integration card count');
  assert(blocks.every(match => /data-integration-section=/.test(match[1])), 'every integration card must be categorized');
});

test('navigation state is synchronized and reflected in the URL', () => {
  assert(js.includes('function activateAdminPanel(panel, updateLocation = true)'));
  assert(js.includes("link.classList.toggle('active', isActive)"));
  assert(js.includes("link.setAttribute('aria-current', 'page')"));
  assert(js.includes("window.history.replaceState(null, '', integrationGroup ? `#${panel}/${integrationGroup}` : `#${panel}`)"));
  assert(js.includes('function activateIntegrationGroup(group, updateLocation = true)'));
  assert(js.includes('section.hidden = section.dataset.integrationSection !== group'));
});

test('integration cards expose compact accessible disclosure controls', () => {
  assert(js.includes('function initializeIntegrationCards()'));
  assert(js.includes("toggle.setAttribute('aria-controls', body.id)"));
  assert(js.includes("toggle.setAttribute('aria-expanded', String(expanded))"));
  assert(js.includes('setExpanded(index === 0)'));
  assert(css.includes('.integration-card-body[hidden]'));
  assert(css.includes('.integration-card-toggle:focus-visible'));
});

test('desktop topbar, mobile drawer, focus, and reduced motion remain explicit', () => {
  assert(css.includes('.admin-topbar {\n  position: fixed;'));
  assert(css.includes('.panel-header-sticky {\n  top: var(--admin-topbar-height);'));
  assert(css.includes('@media (min-width: 769px)'));
  assert(css.includes('.sidebar,\n  .admin-menu-backdrop,\n  .admin-menu-toggle {\n    display: none !important;'));
  assert(css.includes('@media (max-width: 768px)'));
  assert(css.includes('.sidebar-link:focus-visible'));
  assert(css.includes('@media (prefers-reduced-motion: reduce)'));
});

test('admin navigation assets are cache-busted together', () => {
  assert(html.includes('/css/admin.css?v=24'));
  assert(html.includes('/js/admin.js?v=65'));
});

console.log(`\n${passed} admin navigation checks passed.`);
