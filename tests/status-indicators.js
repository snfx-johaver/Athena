'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const shared = read('public', 'ui', 'styles', 'status-indicators.css');
const adminHtml = read('public', 'admin', 'index.html');
const publicHtml = read('public', 'index.html');
const adminJs = read('public', 'js', 'admin.js');
const appJs = read('public', 'js', 'app.js');
const architectureJs = read('public', 'apps', 'architecture', 'architecture.js');
const architectureService = read('lib', 'architectureService.js');
const server = read('server.js');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('  ok  ' + name);
}

function control(name, fn) {
  let failed = false;
  try {
    fn();
  } catch {
    failed = true;
  }
  assert.ok(failed, 'MUST-FAIL CONTROL PASSED: ' + name);
  passed++;
  console.log('  ok  control: ' + name);
}

console.log('status-indicators');

check('public and Admin load the shared status language after surface CSS', () => {
  for (const html of [publicHtml, adminHtml]) {
    const stylesheet = html.match(/<link rel="stylesheet" href="\/ui\/styles\/status-indicators\.css\?v=(\d+)"/);
    assert.ok(Number(stylesheet?.[1]) >= 1, 'shared status stylesheet missing');
    const sharedAt = stylesheet.index;
    assert.ok(sharedAt > 0, 'shared status stylesheet missing');
    assert.ok(sharedAt > html.indexOf('/css/'), 'shared status stylesheet must load after surface CSS');
  }
});

check('the shared state set distinguishes health, configuration and absence', () => {
  for (const state of ['live', 'down', 'degraded', 'stale', 'configured', 'standby', 'disabled', 'unknown']) {
    assert.match(shared, new RegExp(`data-status-state="${state}"`), `missing ${state}`);
  }
  assert.match(shared, /\[data-status-state="configured"\][\s\S]*?content: 'C'/);
  assert.doesNotMatch(shared, /\[data-status-state="configured"\][\s\S]{0,300}?content: '\\2713'/);
});

control('configuration would be able to masquerade as healthy', () => {
  assert.match(shared, /\[data-status-state="configured"\][\s\S]{0,300}?content: '\\2713'/);
});

check('animation is opt-in, live-only and reduced-motion safe', () => {
  assert.match(shared, /data-status-state="live"\]\[data-status-animated="true"\]/);
  assert.doesNotMatch(shared, /\.is-live\s*\{[^}]*animation:/);
  assert.match(shared, /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none !important/);
});

check('Admin process and database indicators start unknown and become evidence-based', () => {
  assert.match(adminHtml, /class="dash-dot" data-status-state="unknown"[^>]*aria-label="App process status unknown"/);
  assert.match(adminJs, /processDot\.dataset\.statusState = 'live'/);
  assert.match(adminJs, /processDot\.dataset\.statusState = 'unknown'/);
  assert.match(adminJs, /setStatusIndicator\(pgDot, 'unknown', 'PostgreSQL status could not be measured'\)/);
  assert.match(adminJs, /setStatusIndicator\(redisDot, 'unknown', 'Redis status could not be measured'\)/);
});

check('configuration counts and links are labelled as configuration, not live systems', () => {
  assert.match(adminHtml, />Configured links</);
  assert.match(adminHtml, /data-goto="integrations" data-integration-group="tools"[\s\S]*?Grid probes/);
  assert.match(shared, /\.dash-recent-dot/);
  assert.match(appJs, /<div class="infra-card-status">Configured link<\/div>/);
  assert.doesNotMatch(appJs, /infra-card-status-dot/);
  assert.doesNotMatch(adminJs, /generateSparkData|drawSparkline|memRss\s*\/\s*512/);
  assert.match(adminJs, /setRing\('ring-published', data\.posts\.published \/ maxPosts/);
  assert.match(adminJs, /setRing\('ring-pages', data\.pages\.visible \/ Math\.max\(data\.pages\.total, 1\)/);
});

check('Grid maps implementation facts to configured visuals and labels', () => {
  assert.match(architectureJs, /implemented: 'is-configured'/);
  assert.match(architectureJs, /evidence\.state === 'implemented' \? 'configured'/);
  assert.doesNotMatch(architectureJs, /implemented: 'is-implemented'/);
});

check('effective Grid endpoints expose only origins and name their authority', () => {
  assert.match(architectureService, /function describeEndpoints\(\)/);
  assert.match(architectureService, /source: int\[key\] \? 'stored setting' : env\[ENV_KEYS\[key\]\] \? 'environment'[^]*?'imported instance default' : 'not configured'/);
  assert.match(server, /masked\.architectureEndpoints = architecture\.describeEndpoints\(\)/);
  assert.match(server, /endpointSources:/);
  assert.match(adminJs, /const evidence = data\.architectureEndpoints \|\| \{\}/);
  assert.match(adminHtml, /id="int-arch-effective"/);
  assert.doesNotMatch(architectureService, /describeEndpoints[\s\S]*?return endpoints/);
});

console.log(`\n${passed} status indicator checks passed.`);
