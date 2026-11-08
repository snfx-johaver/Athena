'use strict';

// Offline fixture: real layout/settings code and CSS, without backend actions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const frost = read('public/js/frost/Frost.js');
function block(start, end) {
  const from = frost.indexOf(start);
  const to = frost.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Missing fixture boundary: ${start}`);
  return frost.slice(from, to);
}
const layout = block('    function visibleWidgetColumnCount(side)', '    function persistWidgetLayout()');
const settings = block("    const columnSettings = document.createElement('fieldset');",
  "    weatherPanel.dataset.widgetReady = 'false';");
const grid = read('public/js/frost/widgetGrid.js').replace(/^export /gm, '');
const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>Offline widget column controls</title>
<style>${read('public/ui/styles/tokens.css')}
${read('public/ui/styles/base.css')}
${read('public/ui/styles/frost-command-center.css')}</style></head>
<body class="frost-cc-active frost-cc-mode-command-center">
<div class="frost-cc-surface">
  <aside class="frost-cc-rail frost-cc-rail-left"></aside>
  <main class="frost-cc-main">Offline chat fixture</main>
  <aside class="frost-cc-rail frost-cc-rail-right"></aside>
</div>
<script>
${grid}
const surface = document.querySelector('.frost-cc-surface');
const railLeft = document.querySelector('.frost-cc-rail-left');
const railRight = document.querySelector('.frost-cc-rail-right');
const widgetRegistry = new Map(), defaultOrder = {}, savedWidgetLayout = {};
const widgetGrid = createWidgetGrid();
const widgetPreferencesReady = true;
function syncHomeAssistant() {}
function syncMusic() {}
const visualWidgets = { sync() {} };
let writes = 0;
function persistWidgetLayout() {
  localStorage.setItem('frost-command-center-columns-v1', JSON.stringify(columnPreferences));
  writes++;
}
${layout}
${settings}
document.querySelector('.frost-cc-main').appendChild(columnSettings);
for (const [side, rail] of [['left', railLeft], ['right', railRight]]) {
  for (let index = 0; index < 6; index++) {
    const panel = document.createElement('section');
    panel.className = 'frost-cc-panel frost-cc-widget';
    panel.dataset.widgetId = side + index;
    panel.textContent = side + ' widget ' + (index + 1);
    panel.style.height = '80px';
    widgetRegistry.set(panel.dataset.widgetId, panel);
    defaultOrder[panel.dataset.widgetId] = index;
    savedWidgetLayout[panel.dataset.widgetId] = { rail: side, column: index, order: index };
    widgetColumnTarget(side, index).appendChild(panel);
  }
}
reflowWidgetColumns();
window.addEventListener('resize', reflowWidgetColumns);
window.widgetColumnControl = async (left, right, spanning = false) => {
  for (const [side, count] of [['left', left], ['right', right]]) {
    const select = columnSettings.querySelector('[data-widget-columns="' + side + '"]');
    select.value = String(count);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const panel = widgetRegistry.get(side + '0');
    panel.dataset.widgetResizable = 'true';
    savedWidgetLayout[side + '0'].span = spanning ? 2 : 1;
  }
  reflowWidgetColumns();
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const result = { viewport: innerWidth, preferences: { ...columnPreferences }, writes,
    stored: JSON.parse(localStorage.getItem('frost-command-center-columns-v1')),
    surface: surface.getBoundingClientRect().width,
    main: document.querySelector('.frost-cc-main').getBoundingClientRect().width };
  for (const [side, rail] of [['left', railLeft], ['right', railRight]]) {
    result[side] = {
      columns: [...rail.children].filter(column => !column.hidden).length,
      tracks: getComputedStyle(rail).gridTemplateColumns,
      width: rail.getBoundingClientRect().width,
      widgets: [...rail.querySelectorAll('.frost-cc-widget')].map(panel => ({
        width: panel.getBoundingClientRect().width,
        x: panel.getBoundingClientRect().x,
        column: Number(panel.dataset.widgetColumn),
      })),
    };
  }
  return result;
};
window.checkWidgetColumns = async () => {
  const cap = innerWidth >= 4800 ? 6 : innerWidth >= 4200 ? 5 : innerWidth >= 3600 ? 4
    : innerWidth >= 3000 ? 3 : innerWidth >= 1280 ? 2 : 1;
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const results = [];
  for (const [left, right, spanning] of [[1, 1, false], [2, 1, false], [1, 2, false],
    [3, 2, false], [2, 5, false], [6, 6, false], [6, 3, true]]) {
    const result = await window.widgetColumnControl(left, right, spanning);
    check(Math.abs(result.surface - innerWidth) < 2, 'Surface must cover the real viewport');
    check(result.stored.left === left && result.stored.right === right, 'Settings change must persist both maxima');
    for (const [side, count] of [['left', left], ['right', right]]) {
      const visible = Math.min(count, cap), rail = result[side];
      check(rail.columns === visible, side + ': DOM column count disagrees with preference/cap');
      if (innerWidth >= 1280) {
        check(rail.tracks.split(' ').length === visible, side + ': CSS track count disagrees with DOM');
        const positions = new Set(rail.widgets.map(widget => Math.round(widget.x)));
        check(positions.size === visible, side + ': real widgets must occupy each column');
        for (const [index, widget] of rail.widgets.entries()) {
          const span = spanning && index === 0 ? Math.min(2, visible) : 1;
          check(widget.width >= 160, side + ': widget squeezed below usable desktop width');
          check(widget.width <= 360 * span + 12, side + ': widget stretched beyond existing column sizing');
        }
      } else {
        check(new Set(rail.widgets.map(widget => Math.round(widget.x))).size === 1, side + ': narrow widgets must stack');
      }
    }
    if (innerWidth > 1120) check(result.main <= 721 && result.main >= 300, 'Chat reading width must remain usable and capped');
    results.push(result);
  }
  return results;
};
</script></body></html>`;

const server = http.createServer((request, response) => {
  if (request.url !== '/') {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(html);
});
server.listen(0, '127.0.0.1', () => {
  console.log(`Offline widget fixture: http://127.0.0.1:${server.address().port}`);
  console.log('In Browser, resize to 560, 1120, 1280, 1920, 3000, 3600, 4200, 4800 and 5120px, then await checkWidgetColumns().');
});
