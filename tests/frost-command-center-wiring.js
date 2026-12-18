'use strict';

// Structural guards for the Frost Command Center server wiring.
//
// server.js cannot be executed in this environment: it requires PostgreSQL by
// design and hard-exits on ECONNREFUSED, and there is no local Docker. So the
// flag's route-level behaviour is asserted by reading the source, in the same
// spirit as tests/uploads-volume.js and tests/dockerfile-prepare-script.js.
//
// The unit behaviour of the flag lives in tests/frost-command-center-flag.js.
// This file exists for a different failure: the flag being CORRECT but no
// longer WIRED, which unit tests cannot see and which would ship the 5.0
// interface to production wide open.
//
// Run: node tests/frost-command-center-wiring.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const serverPath = path.join(__dirname, '..', 'server.js');
const raw = fs.readFileSync(serverPath, 'utf8');
const frost = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
const commandCss = fs.readFileSync(
  path.join(__dirname, '..', 'public', 'ui', 'styles', 'frost-command-center.css'),
  'utf8',
);

// Comments are stripped before asserting. Twice during this release a test was
// tripped by an explanatory comment that mentioned the very token the test was
// checking for the absence of. The assertions are about code.
const src = raw
  .split('\n')
  .filter((line) => !line.trim().startsWith('//'))
  .join('\n');

function test(name, fn) {
  try { fn(); console.log('  \u2713 ' + name); }
  catch (err) { console.log('  \u2717 ' + name); console.log('      ' + err.message); process.exitCode = 1; }
}

function publicSettingsRoute() {
  const start = src.indexOf("app.get('/api/settings/public'");
  assert.ok(start !== -1, 'the public settings route must exist');
  const end = src.indexOf('\n});', start);
  assert.ok(end > start, 'the public settings route must have a closing boundary');
  return src.slice(start, end);
}

console.log('frost-command-center-wiring');

test('the flag module is required', () => {
  assert.match(src, /require\('\.\/lib\/frostCommandCenter'\)/,
    'server.js must use the shared flag module, not its own copy of the logic');
});

test('the flag is exposed to the browser through /api/settings/public', () => {
  const route = publicSettingsRoute();
  assert.match(route, /frostCommandCenter: publicFlagPayload\(settings\)/,
    'the browser must learn the flag from the server, not decide for itself');
});

test('the public route uses the sanitised payload, not the raw setting', () => {
  const route = publicSettingsRoute();
  assert.doesNotMatch(route, /frostCommandCenterEnabled: settings\./,
    'passing the raw setting through would publish an unparsed value and skip the default');
});

test('the admin toggle is authenticated and CSRF-protected', () => {
  // This flag can turn on an unreleased interface for every visitor. It must
  // never become writable by an unauthenticated request.
  const line = src.split('\n').find((l) => l.includes("app.put('/api/admin/settings'"));
  assert.ok(line, 'the admin settings route must exist');
  assert.match(line, /requireAuth/, 'the flag must not be settable without auth');
  assert.match(line, /verifyCsrf/, 'the flag must not be settable by cross-site request');
});

test('the flag is on the settings allowlist', () => {
  // The route uses a mass-assignment allowlist. A key absent from it is
  // silently dropped, so the admin toggle would appear to save and never take.
  assert.match(src, /ALLOWED_SETTINGS_KEYS = \[[^\]]*FROST_CC_SETTING/s,
    'the flag must be on the allowlist or it can never be persisted');
});

test('an unstorable value is dropped and reported, not persisted', () => {
  assert.match(src, /normaliseFlagForStorage\(req\.body\[FROST_CC_SETTING\]\)/,
    'the incoming value must be normalised before storage');
  assert.match(src, /delete updated\[FROST_CC_SETTING\]/,
    'junk must be deleted so the flag falls back to env and then to OFF');
  assert.match(src, /ignoredKeys\.push\(FROST_CC_SETTING\)/,
    'a dropped key must be reported; silently discarding it while answering success is how a setting appears to save and is gone on reload');
});

test('there is no query-parameter or header bypass anywhere near the flag', () => {
  // The single most likely way for this safety mechanism to be quietly
  // defeated: a debug override added during development and never removed.
  const forbidden = [
    /req\.query[^\n]*[Ff]rostCommandCenter/,
    /req\.query\.frost/i,
    /headers\[[^\]]*frost-command/i,
    /x-frost-command/i,
  ];
  for (const pattern of forbidden) {
    assert.doesNotMatch(src, pattern,
      `the flag must be server-side only; found a bypass matching ${pattern}`);
  }
});

test('a version endpoint exists', () => {
  assert.match(src, /app\.get\('\/api\/version'/,
    'post-deploy verification needs to be answerable over HTTP');
});

test('the version endpoint reports the flag state', () => {
  const start = src.indexOf("app.get('/api/version'");
  assert.ok(start !== -1);
  const route = src.slice(start, start + 600);
  assert.match(route, /version: pkg\.version/, 'must report the real package version');
  assert.match(route, /frostCommandCenterEnabled: isCommandCenterEnabled\(settings\)/,
    'shipping 5.0 disabled is the point of the release; it must be verifiable');
});

test('the version endpoint leaks no internal topology', () => {
  // /api/ai/config was found handing an internal LAN address to browsers during
  // this release's audit. A new public endpoint must not repeat it.
  const start = src.indexOf("app.get('/api/version'");
  const route = src.slice(start, src.indexOf('});', start));
  for (const token of ['process.env', 'llama', 'Url', 'host', '192.168', 'path']) {
    assert.strictEqual(route.includes(token), false,
      `the version endpoint must not expose ${token}`);
  }
});

test('the version endpoint is registered before the API 404 catch-all', () => {
  // Express matches in order. Registered after `app.use('/api', ...)` the route
  // would return a JSON 404 and the deploy check would report failure on a
  // perfectly good deployment.
  const version = src.indexOf("app.get('/api/version'");
  const catchAll = src.indexOf("app.use('/api', (req, res)");
  assert.ok(version !== -1 && catchAll !== -1);
  assert.ok(version < catchAll, 'the version route is shadowed by the /api 404 handler');
});

test('the flag defaults to OFF at every layer', () => {
  // Belt and braces: even if server.js were changed to compute the default
  // itself, this catches a hardcoded true.
  assert.doesNotMatch(src, /frostCommandCenterEnabled\s*[:=]\s*true/,
    'nothing in server.js may hardcode the flag on');
});

test('the existing Agent tasks widget is the attention queue', () => {
  assert.match(frost, /function taskAttentionGroup\(task\)/);
  assert.match(frost, /pending_approval_count/);
  assert.match(frost, /pending_approval_id/);
  assert.match(frost, /task\.status === 'waiting_for_approval' \|\| task\.status === 'failed'\) return 'attention'/,
    'failed outcomes belong in the attention queue until explicitly dismissed');
  assert.match(frost, /Needs attention/);
  assert.match(frost, /Recent outcomes/);
  assert.match(frost, /AGENT_TASK_ENTRY_LIMIT\s*=\s*12/);
  assert.match(frost, /\['attention', 'active', 'recent'\]\.forEach/);
  assert.match(frost, /visible\[group\] = groups\[group\]\.slice\(0, remaining\)/);
  assert.match(frost, /const filteredGroups = nativeActivityEnabled && activityFilter !== 'all'/);
  assert.match(frost, /const visibleGroups = limitAgentTaskGroups\(filteredGroups\)/);
  assert.match(frost, /visibleGroups\[group\]\.forEach/);
  assert.match(frost, /\/api\/frost\/tasks\/\$\{encodeURIComponent\(taskId\)\}\/\$\{decision\}/);
  assert.match(frost, /X-CSRF-Token/);
});

test('Frost mutations refresh and retry an explicitly stale CSRF token once', () => {
  assert.match(app, /window\.snfxRefreshCsrfToken = fetchCsrf/);
  assert.match(app, /window\.snfxCsrfFetch = async function/);
  assert.match(app, /response\.status !== 403/);
  assert.match(app, /body\.error !== 'Invalid CSRF token'/);
  assert.match(app, /token = await fetchCsrf\(\)/);
  assert.match(app, /forgeTask\.action === 'draft'\s*\? '\/api\/frost\/forge\/draft' : forgeTask\.action === 'confirm' \? '\/api\/frost\/forge\/confirm' : ''/);
  assert.match(app, /window\.snfxCsrfFetch\(forgeEndpoint \|\| '\/api\/frost\/tasks'/);
  assert.match(app, /window\.snfxCsrfFetch\('\/api\/frost\/forge\/reject'/);
  assert.match(commandCss, /\.frost-cc-task-actions button\s*\{[\s\S]*?min-height:\s*44px/);
});

test('Agent task refresh never references the scoped callback from module scope', () => {
  assert.doesNotMatch(
    frost,
    /window\.addEventListener\(['"]frost:agent-task['"],\s*refreshAgentTasks\)/,
    'refreshAgentTasks is scoped to Command Center setup; a module-level listener aborts Frost and voice initialization',
  );
});

if (process.exitCode) console.log('\nfrost-command-center-wiring: FAILED');
else console.log('\nfrost-command-center-wiring: all checks passed');
