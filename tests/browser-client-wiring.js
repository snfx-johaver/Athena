'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/css/style.css'), 'utf8');
const worker = fs.readFileSync(path.join(root, 'browser-worker/worker.js'), 'utf8');
let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

console.log('\nbrowser task client wiring');

check('browser intent is narrow and leaves ordinary questions and search alone', () => {
  const match = app.match(/function isExplicitBrowserTask\(text\) \{([\s\S]*?)\n      \}/);
  assert.ok(match, 'isExplicitBrowserTask was not found');
  const context = {};
  vm.runInNewContext(`this.detect = function isExplicitBrowserTask(text) {${match[1]}\n}`, context);
  assert.strictEqual(context.detect('Browser: visit https://example.com'), true);
  assert.strictEqual(context.detect('Browse the web and open the example website'), true);
  assert.strictEqual(context.detect('Click submit on the website'), true);
  assert.strictEqual(context.detect('What is the weather tomorrow?'), false);
  assert.strictEqual(context.detect('Search the web for recent AI news'), false);
  assert.strictEqual(context.detect('Use LOCAL and turn on MCP'), false);
});

check('browser dispatch is a separate branch before existing search and chat routes', () => {
  assert.match(app, /if \(isExplicitBrowserTask\(text\)\) \{\s*startBrowserTask\(text\);\s*\} else if \(isSearchEnabled\) \{\s*doSearchThenChat\(text\);\s*\} else \{\s*doChat\(\);/);
  assert.match(app, /body: JSON\.stringify\(\{ model: chatModel, messages: chatHistory, provider: currentProvider, mcp: isMcpEnabled \}\)/);
});

check('floating console provides pause, stop, takeover, minimize and close', () => {
  for (const action of ['pause', 'takeover', 'minimize', 'stop', 'close']) {
    assert.match(app, new RegExp(`control\\('[^']+', '${action}'\\)`), action);
  }
  assert.match(app, /data-browser-approval/);
  assert.match(app, /Approve once/);
  assert.match(app, /browserTaskImage\.addEventListener\('click'/);
  assert.match(app, /header\.addEventListener\('pointerdown'/);
  assert.match(app, /header\.addEventListener\('keydown'/);
  assert.match(app, /window\.confirm\('Stop this browser task\?'\)/);
  assert.match(app, /window\.confirm\('Stop this browser task and close the browser window\?'\)/);
});

check('every browser mutation carries CSRF and task ids are encoded', () => {
  assert.match(app, /'X-CSRF-Token': window\.snfxCsrfToken/);
  assert.match(app, /encodeURIComponent\(activeBrowserTask\.id\)/);
});

check('browser console becomes a full-screen mobile surface', () => {
  assert.match(css, /@media \(max-width: 700px\)[^]*?\.frost-browser-console\s*\{[^}]*inset:\s*0/);
  assert.match(css, /\.frost-browser-console-controls button\s*\{[^}]*min-height:\s*44px/);
});

check('manual takeover invalidates model actions planned from stale snapshots', () => {
  assert.match(worker, /const controlVersion = job\.controlVersion;\s*const action = await plan\(job, current\);\s*await waitIfPaused\(job\);\s*if \(job\.controlVersion !== controlVersion\) continue;/);
  assert.match(worker, /job\.controlVersion \+= 1;\s*addEvent\(job, 'manual-action'/);
});

console.log(`\n  ${checks} checks passed\n`);
