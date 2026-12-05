// Regression probe for the canonical host redirect.
//
// The bug this defends against: serving the site from two hosts at once.
// `snfx.nl` and `www.snfx.nl` were both answered directly, with no redirect
// between them. SESSION_COOKIE_OPTIONS (server.js) sets no `domain`, so
// __snfx_sid is a host-only cookie and the two hosts held two entirely separate
// sessions. The LinkedIn OAuth start writes `req.session.oauthState`
// (social/router.js) and the callback compares it, while the registered
// callback URL is pinned to www -- so a reconnect begun on the apex came back
// to a different session and died with "400 Invalid OAuth state", an error that
// reads as a LinkedIn fault and is not one. Microsoft sign-in failed the same
// way, because MS_REDIRECT_URI is `window.location.origin` and only the www URI
// is registered in Entra.
//
// Three things here are easy to "simplify" back into bugs, hence three layers
// of assertions:
//
//   1. The status code. A 301 lets the client rewrite a POST to a bodyless GET.
//      Only 308 preserves method and body, so the method split is asserted by
//      code, not merely by "something redirected".
//   2. The destination. It is a constant. `trust proxy` is on and Express
//      compiles a *numeric* trust setting to `(addr, i) => i < n`, so
//      `req.host` consults `trust(remoteAddress, 0)` and the address is never
//      actually checked -- X-Forwarded-Host is trusted unconditionally and any
//      caller controls `req.hostname`. Harmless while the target is constant;
//      an open redirect the moment it is not.
//   3. The mount position. It must sit above the session and rate-limit layers,
//      which is only observable as "the redirect response carries no
//      Set-Cookie" plus a source-order check on server.js itself.
//
// Note on the open-redirect case: the obvious single-header version of it
// passes vacuously. Sending `X-Forwarded-Host: evil.example` makes
// `req.hostname` evil.example, which is not the apex, so nothing redirects and
// there is no Location header to be wrong. It is asserted as a matrix instead.
//
// server.js calls server.listen() at module scope and cannot be required, so
// the HTTP layer is exercised against an equivalent app and the real file is
// checked statically.
//
// Run: node tests/canonical-host.js

const fs = require('fs');
const path = require('path');
const {
  skipGlobalRateLimit, isSiteBootstrapRequest, createSiteBootstrapLimiter,
  isCameraMediaRequest, createCameraMediaLimiter,
  isDashboardReadRequest, createDashboardReadLimiter,
  isTaskReadRequest, createTaskReadLimiter,
} = require('../lib/globalRateLimitPolicy');
const http = require('http');
const express = require('express');
const session = require('express-session');
const rateLimit = require('express-rate-limit');

const canonical = require('../lib/canonicalHost');
const fixtureConfig = canonical.resolveCanonicalConfig({
  CANONICAL_ORIGIN: 'https://www.snfx.nl', CANONICAL_REDIRECT_HOSTS: 'snfx.nl',
});
const CANONICAL_HOST = fixtureConfig.host;
const CANONICAL_ORIGIN = fixtureConfig.origin;
const isRedirectableHost = value => canonical.isRedirectableHost(value, fixtureConfig);
const canonicalTargetFor = value => canonical.canonicalTargetFor(value, fixtureConfig);
const canonicalHostRedirect = canonical.createCanonicalHostRedirect(fixtureConfig);
const {
  normalizeHostname,
  redirectStatusFor,
} = canonical;

let pass = 0, fail = 0;
function eq(actual, expected, name) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${expected}\n      actual   ${actual}`); }
}

const ROOT = path.join(__dirname, '..');
const SERVER_PATH = path.join(ROOT, 'server.js');
const LIB_PATH = path.join(ROOT, 'lib', 'canonicalHost.js');

console.log('\ncanonical host redirect\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// Layer 1 -- the decision, in isolation.
// ---------------------------------------------------------------------------

eq(CANONICAL_HOST, 'www.snfx.nl', 'the canonical host is www.snfx.nl');
eq(CANONICAL_ORIGIN, 'https://www.snfx.nl', 'the canonical origin is https and carries no trailing slash');

// The apex, in the shapes a Host header actually arrives in.
eq(isRedirectableHost('snfx.nl'), true, 'the bare apex is redirected');
eq(isRedirectableHost('SNFX.NL'), true, 'an uppercase apex is redirected');
eq(isRedirectableHost('Snfx.Nl'), true, 'a mixed-case apex is redirected');
eq(isRedirectableHost('  snfx.nl  '), true, 'surrounding whitespace does not defeat the match');
eq(isRedirectableHost('snfx.nl.'), true, 'the fully-qualified trailing-dot form is redirected');
eq(isRedirectableHost('snfx.nl:443'), true, 'an explicit :443 does not defeat the match');
eq(isRedirectableHost('snfx.nl:9900'), true, 'a non-default port does not defeat the match');

// --- SECURITY: exact match only. A prefix or suffix test would hand the
// attacker the other end of the string, exactly as it did for the WebSocket
// origin allowlist (see tests/ws-origin.js). ---
eq(isRedirectableHost('snfx.nl.evil.com'), false, 'a domain that merely starts with the apex is not matched');
eq(isRedirectableHost('evilsnfx.nl'), false, 'a domain that merely ends with the apex is not matched');
eq(isRedirectableHost('snfx.nl.evil.com.'), false, 'the trailing-dot form of an attacker domain is not matched');
eq(isRedirectableHost('snfx.nl..'), false, 'a doubled trailing dot is malformed and is not matched');

// --- The redirect target must never itself be redirected: that is a loop. ---
eq(isRedirectableHost('www.snfx.nl'), false, 'the canonical host is NOT redirected -- that would be a loop');
eq(isRedirectableHost('WWW.SNFX.NL'), false, 'the canonical host is not redirected in uppercase either');
eq(isRedirectableHost(CANONICAL_HOST), false, 'the exported canonical host is not in the redirect set');

// The two deployment paths that must never be touched.
eq(isRedirectableHost('localhost'), false, 'localhost is never redirected -- the Docker healthcheck lives there');
eq(isRedirectableHost('localhost:3000'), false, 'localhost with the app port is never redirected');
eq(isRedirectableHost('192.168.1.5'), false, 'the LAN address is never redirected');
eq(isRedirectableHost('192.168.1.5:9900'), false, 'the LAN address with its port is never redirected');
eq(isRedirectableHost('127.0.0.1'), false, 'the loopback address is never redirected');

// Absent or malformed input must fail closed, not throw and not match.
eq(isRedirectableHost(''), false, 'an empty hostname is not matched');
eq(isRedirectableHost('   '), false, 'a whitespace-only hostname is not matched');
eq(isRedirectableHost(undefined), false, 'a missing hostname is not matched');
eq(isRedirectableHost(null), false, 'a null hostname is not matched');
eq(isRedirectableHost(123), false, 'a non-string hostname is not matched');
eq(isRedirectableHost({}), false, 'an object hostname is not matched');

// Port stripping must not corrupt an IPv6 literal into something else.
eq(normalizeHostname('[::1]:80'), '[::1]', 'a bracketed IPv6 literal keeps its address when the port is stripped');
eq(normalizeHostname('::1'), '::1', 'a bare IPv6 address does not have its last group eaten as a port');
eq(normalizeHostname('snfx.nl:443'), 'snfx.nl', 'a port is stripped from a plain hostname');

// --- SECURITY: 308 for anything that can carry a body. A 301 permits the
// client to rewrite the request to GET and discard the body, which browsers do,
// so a redirected form POST arrives bodyless and the failure is silent. ---
eq(redirectStatusFor('GET'), 301, 'GET redirects with 301');
eq(redirectStatusFor('HEAD'), 301, 'HEAD redirects with 301');
eq(redirectStatusFor('get'), 301, 'a lowercase method name is still recognised');
eq(redirectStatusFor(' Head '), 301, 'a padded method name is still recognised');
eq(redirectStatusFor('POST'), 308, 'POST redirects with 308, preserving method and body');
eq(redirectStatusFor('PUT'), 308, 'PUT redirects with 308');
eq(redirectStatusFor('DELETE'), 308, 'DELETE redirects with 308');
eq(redirectStatusFor('PATCH'), 308, 'PATCH redirects with 308');
eq(redirectStatusFor('OPTIONS'), 308, 'OPTIONS redirects with 308');
eq(redirectStatusFor(''), 308, 'an unknown method falls back to the body-preserving code');
eq(redirectStatusFor(undefined), 308, 'a missing method falls back to the body-preserving code');

// Path and query are carried across untouched.
eq(canonicalTargetFor('/'), 'https://www.snfx.nl/', 'the root path is preserved');
eq(canonicalTargetFor('/admin'), 'https://www.snfx.nl/admin', 'a path is preserved');
eq(canonicalTargetFor('/a/b/c'), 'https://www.snfx.nl/a/b/c', 'a nested path is preserved');
eq(canonicalTargetFor('/a?b=1'), 'https://www.snfx.nl/a?b=1', 'a query string is preserved');
eq(canonicalTargetFor('/a?b=1&c=2'), 'https://www.snfx.nl/a?b=1&c=2', 'a multi-parameter query is preserved');
eq(canonicalTargetFor('/x?q=two%20words'), 'https://www.snfx.nl/x?q=two%20words', 'percent-encoding is not double-encoded');
eq(canonicalTargetFor('/p?r=%2Fhome'), 'https://www.snfx.nl/p?r=%2Fhome', 'an encoded slash in a parameter survives intact');
eq(canonicalTargetFor('/social/api/oauth/linkedin/callback?code=abc&state=def'),
  'https://www.snfx.nl/social/api/oauth/linkedin/callback?code=abc&state=def',
  'the OAuth callback this fix exists for round-trips exactly');

// --- SECURITY: only an origin-form target is carried across. Anything else
// collapses to the root rather than being concatenated onto the origin. ---
eq(canonicalTargetFor('//evil.example'), 'https://www.snfx.nl/',
  'a protocol-relative target does not become a different authority');
eq(canonicalTargetFor('/\\evil.example'), 'https://www.snfx.nl/',
  'a backslash target does not become a different authority');
eq(canonicalTargetFor('http://evil.example/x'), 'https://www.snfx.nl/',
  'an absolute-form request target is not concatenated onto the origin');
eq(canonicalTargetFor('/a\r\nX-Injected: 1'), 'https://www.snfx.nl/',
  'a CRLF response-splitting attempt is discarded');
eq(canonicalTargetFor('/a\nb'), 'https://www.snfx.nl/', 'a bare newline is discarded');
eq(canonicalTargetFor('/a\u0000b'), 'https://www.snfx.nl/', 'a NUL byte is discarded');
eq(canonicalTargetFor(''), 'https://www.snfx.nl/', 'an empty target falls back to the root');
eq(canonicalTargetFor(undefined), 'https://www.snfx.nl/', 'a missing target falls back to the root');
eq(canonicalTargetFor(null), 'https://www.snfx.nl/', 'a null target falls back to the root');
eq(canonicalTargetFor({ toString: () => '//evil.example' }), 'https://www.snfx.nl/',
  'a non-string target is not coerced into the destination');

// Whatever the input, the destination host cannot change.
const HOSTILE_TARGETS = ['//evil.example', '/\\evil.example', 'http://evil.example',
  '\\\\evil.example', '/@evil.example', '///evil.example', 'https://evil.example/x'];
eq(HOSTILE_TARGETS.every((t) => canonicalTargetFor(t).startsWith(CANONICAL_ORIGIN + '/')), true,
  'no request target can move the destination off the canonical origin');

// ---------------------------------------------------------------------------
// Layer 3 -- server.js wiring and ordering.
//
// Anti-vacuous first: everything below is conditional on both files being
// present. A test that reads a missing file passes vacuously, which is worse
// than no test at all.
// ---------------------------------------------------------------------------

eq(fs.existsSync(SERVER_PATH), true, 'server.js is present and readable');
eq(fs.existsSync(LIB_PATH), true, 'lib/canonicalHost.js is present and readable');

const serverSrc = fs.readFileSync(SERVER_PATH, 'utf8');
const libSrc = fs.readFileSync(LIB_PATH, 'utf8');

// --- Comments are stripped before every source assertion below. A raw
// indexOf would be satisfied by a *commented-out* mount, so "temporarily
// disabled" would read as "present and correctly ordered" -- precisely the
// artefact this kind of static check is prone to.
//
// This scans rather than regex-replaces, because string literals must survive
// intact. The regex version this replaces treated the `/*` inside
// "https://*.google-analytics.com" (a CSP wildcard host in the server.js
// helmet block) as a block-comment opener, then ran to the next real `*/`
// ~1700 lines later and deleted `app.use(session(` along with everything else
// in between. The ordering assertions below then failed against a source file
// that was entirely correct. Any string containing `/*` or `//` detonates a
// regex-only stripper; only a scanner that knows where strings begin and end
// The scanner now lives in tests/helpers/stripComments.js, shared with
// tests/api-404.js, which walked into the identical trap from the other
// direction. See that file for both case histories. ---
const { stripComments } = require('./helpers/stripComments');

const serverCode = stripComments(serverSrc);
const libCode = stripComments(libSrc);

const mountCount = (serverCode.match(/app\.use\(canonicalHostRedirect\)/g) || []).length;
eq(serverCode.includes("require('./lib/canonicalHost')"), true,
  'server.js requires the canonical host module');
eq(mountCount, 1, 'the redirect is mounted exactly once, in live code rather than a comment');

const idxRedirect = serverCode.indexOf('app.use(canonicalHostRedirect)');
const idxTrustProxy = serverCode.indexOf("app.set('trust proxy'");
const idxLimiter = serverCode.indexOf('app.use(globalLimiter)');
const idxSession = serverCode.indexOf('app.use(session(');

eq(idxTrustProxy > -1, true, "server.js still sets 'trust proxy' -- the ordering anchor exists");
eq(idxLimiter > -1, true, 'server.js still mounts the global rate limiter');
eq(idxSession > -1, true, 'server.js still mounts the session middleware');

// --- The ordering is the fix, not a detail. Below the session layer, an apex
// request mints a throwaway __snfx_sid before being sent away. Below the rate
// limiters, redirects burn a caller's request budget. ---
eq(idxRedirect > idxTrustProxy, true, "the redirect is mounted after 'trust proxy' is set");
eq(idxRedirect < idxSession, true, 'the redirect is mounted BEFORE the session middleware');
eq(idxRedirect < idxLimiter, true, 'the redirect is mounted BEFORE the rate limiters');

eq(skipGlobalRateLimit({ method: 'GET', path: '/' }), true,
  'document navigation cannot be locked out by API traffic');
eq(skipGlobalRateLimit({ method: 'GET', path: '/css/style.css' }), true,
  'static assets do not consume the API budget');
eq(skipGlobalRateLimit({ method: 'GET', path: '/api/frost/tasks' }), true,
  'task observation uses its independent bounded budget');
eq(skipGlobalRateLimit({ method: 'POST', path: '/api/ai/chat' }), false,
  'API writes remain globally rate limited');
eq(skipGlobalRateLimit({ method: 'GET', path: '/api/kometa/plex/poster' }), true,
  'Plex posters remain delegated to their dedicated limiter');
eq(isTaskReadRequest({ method: 'GET', path: '/API/FROST/TASKS/' }), true,
  'case-insensitive Express task routes receive the task observation guard');
eq(skipGlobalRateLimit({ method: 'PUT', path: '/api/content' }), false,
  'bootstrap read isolation does not exempt content writes');
eq(isSiteBootstrapRequest({ method: 'GET', path: '/api/content/private' }), false,
  'only exact bootstrap routes receive the separate budget');
eq(serverCode.includes('app.use(siteBootstrapLimiter)'), true,
  'the server installs the bounded bootstrap limiter');
eq(serverCode.indexOf('app.use(siteBootstrapLimiter)') < idxLimiter, true,
  'bootstrap requests reach their independent limiter before the general guard');
eq(serverCode.includes('const cameraMediaLimiter = createCameraMediaLimiter(rateLimit);'), true,
  'the server creates the bounded camera video limiter');
eq(serverCode.indexOf('app.use(cameraMediaLimiter)') > idxRedirect
  && serverCode.indexOf('app.use(cameraMediaLimiter)') < idxLimiter, true,
  'camera video reaches its dedicated limiter before the general guard');
const cameraStreamPath = '/api/frost/cameras/live/' + 'a'.repeat(48);
for (const method of ['GET', 'HEAD']) {
  for (const file of ['live.m3u8', 'init.mp4', 'segment-12.m4s']) {
    eq(skipGlobalRateLimit({ method, url: `${cameraStreamPath}/${file}?v=1` }), true,
      `${method} ${file} uses the camera video pool`);
  }
}
for (const [method, url] of [
  ['POST', cameraStreamPath + '/live.m3u8'],
  ['POST', '/api/frost/cameras/live'],
  ['POST', cameraStreamPath + '/stop'],
  ['POST', '/api/frost/widgets/control/unifi-cameras'],
  ['GET', cameraStreamPath + '/stop'],
  ['GET', cameraStreamPath + '/segment-1234567890123.m4s'],
  ['GET', cameraStreamPath + '/segment-1.m4s/extra'],
  ['GET', cameraStreamPath + '/private.json'],
  ['GET', '/api/frost/cameras/live/invalid/live.m3u8'],
  ['GET', '/api/curator/workbench'],
]) {
  eq(isCameraMediaRequest({ method, url }), false, `${method} ${url} is not video delivery`);
  eq(skipGlobalRateLimit({ method, url }), false, `${method} ${url} retains the general API guard`);
}
eq(isCameraMediaRequest({ method: 'GET', path: '/api/curator/overview' }), false,
  'Curator overview is not video delivery');
eq(isDashboardReadRequest({ method: 'GET', path: '/api/curator/overview' }), true,
  'Curator overview uses the bounded dashboard read pool');
const taskReadPath = '/api/frost/tasks/12345678-1234-4123-8123-123456789abc';
for (const method of ['GET', 'HEAD']) {
  for (const url of ['/api/health', '/api/telemetry', '/api/frost/widgets/data',
    '/api/architecture/status', '/API/FROST/WIDGETS/CONTROL/NETWORK/?v=1',
    '/api/frost/widgets/control/audi', '/api/frost/keeper/graph-explorer/overview']) {
    eq(isDashboardReadRequest({ method, url }), true, `${method} ${url} has a dashboard budget`);
    eq(skipGlobalRateLimit({ method, url }), true, `${method} ${url} does not consume the ordinary API pool`);
  }
  for (const url of ['/api/frost/tasks', taskReadPath + '?terminal=true',
    taskReadPath + '/execution', taskReadPath + '/events/stream',
    '/api/frost/browser/tasks/12345678-1234-4123-8123-123456789abc',
    '/api/frost/browser/tasks/worker-job_1']) {
    eq(isTaskReadRequest({ method, url }), true, `${method} ${url} has an observation budget`);
    eq(isDashboardReadRequest({ method, url }), false, `${method} ${url} does not share the dashboard pool`);
  }
}
for (const [method, url] of [
  ['POST', '/api/frost/tasks'], ['POST', taskReadPath + '/cancel'],
  ['POST', '/api/frost/widgets/control/network/refresh'], ['PUT', '/api/frost/widgets'],
  ['POST', '/api/frost/keeper/graph-explorer/universe'], ['GET', '/api/frost/widgets/data/private'],
  ['GET', '/api/frost/widgets/control/network/refresh'], ['GET', taskReadPath + '/cancel'],
  ['GET', taskReadPath + '/events/stream/extra'], ['GET', '/api/frost/tasks/not-a-task'],
  ['GET', '/api/frost/browser/tasks/worker-job_1/approval'],
  ['GET', '/api/admin/settings'],
]) {
  eq(isDashboardReadRequest({ method, url }), false, `${method} ${url} is not a dashboard snapshot`);
  eq(isTaskReadRequest({ method, url }), false, `${method} ${url} is not task observation`);
  eq(skipGlobalRateLimit({ method, url }), false, `${method} ${url} retains the ordinary API guard`);
}
for (const name of ['dashboardReadLimiter', 'taskReadLimiter']) {
  const mount = serverCode.indexOf(`app.use(${name})`);
  eq(mount > idxRedirect && mount < idxLimiter, true,
    `${name} runs before general API limiting and after canonical redirects`);
}
for (const endpoint of ['/api/login', '/api/auth/microsoft']) {
  eq(serverCode.includes(`app.post('${endpoint}', authLimiter, verifyCsrf`), true,
    `${endpoint} retains its authentication limiter and CSRF guard`);
}

// --- SECURITY: the module must not be able to see request input at all when
// building the destination. Comments are stripped here too, so that this scan
// is neither satisfied nor defeated by prose -- the block comments in that file
// discuss X-Forwarded-Host at length, deliberately. ---
eq(/X-Forwarded/i.test(libCode), false, 'no executable code in the module reads X-Forwarded-Host');
eq(/req\.headers/.test(libCode), false, 'no executable code in the module reads req.headers');
eq(/req\.get\s*\(/.test(libCode), false, 'no executable code in the module reads a request header by name');
eq(require('../lib/canonicalHost').resolveCanonicalConfig({}).origin, '',
  'a fresh installation has no personal redirect target');
eq(require('../lib/canonicalHost').canonicalTargetFor('/', require('../lib/canonicalHost').resolveCanonicalConfig({})), null,
  'an unconfigured installation cannot issue a canonical redirect');
for (const env of [
  { CANONICAL_ORIGIN: 'https://user:password@site.example' },
  { CANONICAL_ORIGIN: 'https://site.example/path' },
  { CANONICAL_ORIGIN: 'https://site.example/' },
  { CANONICAL_ORIGIN: 'javascript:alert(1)' },
  { CANONICAL_REDIRECT_HOSTS: 'alias.example' },
  { CANONICAL_ORIGIN: 'https://site.example', CANONICAL_REDIRECT_HOSTS: '*.example' },
  { CANONICAL_ORIGIN: 'https://site.example', CANONICAL_REDIRECT_HOSTS: 'site.example' },
]) {
  let refused = false;
  try { require('../lib/canonicalHost').resolveCanonicalConfig(env); } catch { refused = true; }
  eq(refused, true, 'invalid local canonical configuration is rejected before serving requests');
}

// ---------------------------------------------------------------------------
// Layer 2 -- the real HTTP surface.
//
// An app assembled the same way server.js assembles its front end: trust proxy,
// then the redirect, then a real session layer. `saveUninitialized: true` here
// deliberately differs from production -- it makes cookie minting observable on
// every request, which is the whole point of the ordering assertion below. With
// production's `false`, a passthrough would emit no cookie either and the
// ordering guard would pass no matter where the middleware sat.
// ---------------------------------------------------------------------------

const app = express();
app.set('trust proxy', 1);
app.use(canonicalHostRedirect);
app.use(session({ secret: 'canonical-host-test', resave: false, saveUninitialized: true, name: '__snfx_sid' }));
app.all('/{*any}', (req, res) => res.status(200).send('ok'));

let redirectsObserved = 0;

function request(server, { host, url = '/', method = 'GET', headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: server.address().port,
      path: url,
      method,
      headers: Object.assign({ Host: host }, headers),
    }, (res) => {
      res.resume();
      res.on('end', () => {
        if (res.statusCode >= 300 && res.statusCode < 400) redirectsObserved++;
        resolve({
          status: res.statusCode,
          location: res.headers.location,
          setCookie: res.headers['set-cookie'],
          retryAfter: res.headers['retry-after'],
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function probeRateLimitIsolation() {
  const limitedApp = express();
  limitedApp.use(createSiteBootstrapLimiter(options => rateLimit({ ...options, max: 8 })));
  limitedApp.use(rateLimit({ windowMs: 60000, max: 2, skip: skipGlobalRateLimit }));
  const auth = rateLimit({ windowMs: 60000, max: 2 });
  limitedApp.post(['/api/login', '/api/auth/microsoft', '/api/auth/passkey/options', '/api/auth/passkey/verify'],
    auth, (req, res) => res.status(401).json({ error: 'Invalid credentials' }));
  limitedApp.use((req, res) => res.json({ ok: true }));
  const server = await new Promise(resolve => {
    const listener = limitedApp.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const hit = (url, method = 'GET') => request(server, { host: 'localhost', url, method });
  try {
    eq((await hit('/api/admin/dashboard')).status, 200, 'ordinary API requests initially pass');
    await hit('/api/admin/dashboard');
    eq((await hit('/api/admin/dashboard')).status, 429, 'the general API budget really exhausts');
    for (const url of ['/api/settings/public', '/api/content', '/api/posts',
      '/api/instance/presentation', '/api/csrf', '/api/auth/check', '/API/CONTENT/?editor=1']) {
      eq((await hit(url)).status, 200, `${url} still loads after the general budget exhausts`);
    }
    eq((await hit('/api/content', 'PUT')).status, 429, 'content writes remain blocked by the exhausted general budget');
    eq((await hit('/api/settings/public/private')).status, 429, 'similar API paths do not escape the general guard');
    eq((await hit('/api/login', 'POST')).status, 401, 'sign-in still reaches authentication after general API exhaustion');
    eq((await hit('/api/auth/passkey/options', 'POST')).status, 401, 'passkey sign-in uses the same authentication budget');
    eq((await hit('/api/auth/microsoft', 'POST')).status, 429, 'the independent authentication budget still exhausts');
    eq((await hit('/api/content')).status, 200, 'the bootstrap budget does not count general traffic or sign-in attempts');
    eq((await hit('/api/content')).status, 429, 'bootstrap reads also have a finite enforced budget');
    eq((await hit('/')).status, 200, 'documents remain available after both API budgets exhaust');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

async function probeCameraRateLimitIsolation() {
  for (const exhaustGeneralFirst of [false, true]) {
    const limitedApp = express();
    limitedApp.use(createCameraMediaLimiter(options => rateLimit({ ...options, max: 8 })));
    limitedApp.use(rateLimit({ windowMs: 60000, max: 2, skip: skipGlobalRateLimit }));
    limitedApp.use((req, res) => res.json({ ok: true }));
    const server = await new Promise(resolve => {
      const listener = limitedApp.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const hit = (url, method = 'GET') => request(server, { host: 'localhost', url, method });
    try {
      if (exhaustGeneralFirst) {
        await hit('/api/curator/workbench');
        await hit('/api/curator/workbench');
        eq((await hit('/api/curator/workbench')).status, 429, 'the general budget is exhausted before playback');
      }
      for (let i = 0; i < 8; i++) {
        eq((await hit(`${cameraStreamPath}/${i % 2 ? 'segment-' + i + '.m4s' : 'live.m3u8'}`,
          i === 0 ? 'HEAD' : 'GET')).status, 200,
        `video request ${i + 1} passes with ${exhaustGeneralFirst ? 'exhausted' : 'unused'} general budget`);
      }
      const rejected = await hit(cameraStreamPath + '/init.mp4');
      eq(rejected.status, 429, 'the independent video budget really exhausts');
      eq(Number(rejected.retryAfter) > 0, true, 'video throttling supplies a finite retry delay');
      if (!exhaustGeneralFirst) {
        eq((await hit('/api/curator/workbench')).status, 200, 'exhausting video does not block Curator');
        eq((await hit('/api/frost/cameras/live', 'POST')).status, 200, 'stream creation retains an independent general allowance');
        eq((await hit(cameraStreamPath + '/stop', 'POST')).status, 429, 'stream shutdown still consumes the general budget');
      }
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }
}

async function probeDashboardRateLimitIsolation() {
  for (const exhausted of ['general', 'dashboard', 'tasks']) {
    const limitedApp = express();
    limitedApp.use(createSiteBootstrapLimiter(options => rateLimit({ ...options, max: 8 })));
    limitedApp.use(createDashboardReadLimiter(options => rateLimit({ ...options, max: 4 })));
    limitedApp.use(createTaskReadLimiter(options => rateLimit({ ...options, max: 4 })));
    limitedApp.use(rateLimit({ windowMs: 60000, max: 4, skip: skipGlobalRateLimit }));
    limitedApp.use((req, res) => res.status(req.headers.authorization === 'fixture' ? 200 : 401).json({ ok: true }));
    const server = await new Promise(resolve => {
      const listener = limitedApp.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const urls = { general: '/api/admin/settings', dashboard: '/api/frost/widgets/data', tasks: taskReadPath };
    const hit = (url, method = 'GET', authenticated = true) => request(server, {
      host: 'localhost', url, method, headers: authenticated ? { Authorization: 'fixture' } : {},
    });
    try {
      for (let i = 0; i < 4; i++) {
        eq((await hit(urls[exhausted])).status, 200, `${exhausted} pool permits read ${i + 1}`);
      }
      const rejected = await hit(urls[exhausted]);
      eq(rejected.status, 429, `${exhausted} pool is genuinely bounded`);
      eq(Number(rejected.retryAfter) > 0, true, `${exhausted} exhaustion supplies Retry-After`);
      for (const pool of ['general', 'dashboard', 'tasks'].filter(pool => pool !== exhausted)) {
        eq((await hit(urls[pool])).status, 200, `${exhausted} exhaustion does not block ${pool}`);
      }
      if (exhausted !== 'general') {
        eq((await hit('/api/frost/tasks', 'POST')).status, 200,
          `${exhausted} exhaustion does not prevent a new task`);
        eq((await hit(taskReadPath + '/cancel', 'POST')).status, 200,
          `${exhausted} exhaustion does not prevent task cancellation`);
      }
      if (exhausted === 'general') {
        eq((await hit('/api/health')).status, 200, 'health remains observable after ordinary API exhaustion');
        eq((await hit('/api/frost/tasks', 'POST')).status, 429, 'task creation still consumes the ordinary API pool');
      }
      if (exhausted === 'dashboard') {
        eq((await hit(taskReadPath + '/execution', 'GET', false)).status, 401,
          'isolating task observation does not grant unauthenticated access');
      }
      if (exhausted === 'tasks') {
        eq((await hit('/api/frost/widgets/control/network', 'GET', false)).status, 401,
          'isolating dashboard reads does not grant unauthenticated access');
      }
      eq((await hit('/api/auth/check')).status, 200, `${exhausted} exhaustion does not block session verification`);
      eq((await hit('/')).status, 200, `${exhausted} exhaustion does not block document navigation`);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }
}

async function probeDashboardPollingAllowance() {
  const limitedApp = express();
  limitedApp.use(createDashboardReadLimiter(rateLimit));
  limitedApp.use(createTaskReadLimiter(rateLimit));
  limitedApp.use(rateLimit({ windowMs: 15 * 60000, max: 4, skip: skipGlobalRateLimit }));
  limitedApp.use((req, res) => res.json({ ok: true }));
  const server = await new Promise(resolve => {
    const listener = limitedApp.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const hit = (url, method = 'GET') => request(server, { host: 'localhost', url, method });
  try {
    let accepted = 0;
    for (let i = 0; i < 600; i++) {
      const result = await hit(i % 2 ? '/api/telemetry' : '/api/frost/widgets/control/network');
      if (result.status === 200) accepted++;
    }
    eq(accepted, 600, 'production dashboard pool permits a full polling burst without spending the ordinary API budget');
    eq((await hit('/api/frost/widgets/data')).status, 429, 'production dashboard pool rejects request 601');
    accepted = 0;
    for (let i = 0; i < 240; i++) {
      const result = await hit(taskReadPath + (i % 2 ? '/execution' : '?terminal=true'));
      if (result.status === 200) accepted++;
    }
    eq(accepted, 240, 'production task observation remains available after dashboard exhaustion');
    eq((await hit('/api/frost/tasks')).status, 429, 'production task pool rejects request 241');
    for (const url of ['/api/frost/tasks', taskReadPath + '/cancel',
      '/api/frost/widgets/control/network/refresh', '/api/frost/tasks']) {
      eq((await hit(url, 'POST')).status, 200, 'polling leaves the ordinary action allowance intact');
    }
    eq((await hit('/api/frost/tasks', 'POST')).status, 429, 'ordinary actions still have an enforced independent limit');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

async function main() {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const hit = (opts) => request(server, opts);

    // --- The apex redirects, preserving path and query exactly. ---
    let r = await hit({ host: 'snfx.nl', url: '/' });
    eq(r.status, 301, 'an apex GET answers 301');
    eq(r.location, 'https://www.snfx.nl/', 'an apex GET points at the canonical origin');

    r = await hit({ host: 'snfx.nl', url: '/a/b?x=1&y=2' });
    eq(r.status, 301, 'an apex GET with a path and query answers 301');
    eq(r.location, 'https://www.snfx.nl/a/b?x=1&y=2', 'path AND query are carried across byte for byte');

    r = await hit({ host: 'snfx.nl', url: '/social/api/oauth/linkedin/callback?code=abc&state=def' });
    eq(r.location, 'https://www.snfx.nl/social/api/oauth/linkedin/callback?code=abc&state=def',
      'the OAuth callback path and its state parameter survive the redirect');

    r = await hit({ host: 'snfx.nl', url: '/x?q=two%20words&z=a+b' });
    eq(r.location, 'https://www.snfx.nl/x?q=two%20words&z=a+b',
      'percent-encoded and plus-encoded query values are not re-encoded');

    r = await hit({ host: 'snfx.nl', url: '/', method: 'HEAD' });
    eq(r.status, 301, 'an apex HEAD answers 301');

    // --- SECURITY: the method split is the point. Assert the code, not merely
    // that something redirected. ---
    r = await hit({ host: 'snfx.nl', url: '/api/login', method: 'POST' });
    eq(r.status, 308, 'an apex POST answers 308, not 301 -- the body must survive');
    eq(r.location, 'https://www.snfx.nl/api/login', 'an apex POST keeps its path');

    r = await hit({ host: 'snfx.nl', url: '/api/thing', method: 'PUT' });
    eq(r.status, 308, 'an apex PUT answers 308');

    r = await hit({ host: 'snfx.nl', url: '/api/thing', method: 'DELETE' });
    eq(r.status, 308, 'an apex DELETE answers 308');

    r = await hit({ host: 'snfx.nl', url: '/api/thing', method: 'PATCH' });
    eq(r.status, 308, 'an apex PATCH answers 308');

    r = await hit({ host: 'SNFX.NL', url: '/' });
    eq(r.status, 301, 'an uppercase apex Host header still redirects');
    eq(r.location, 'https://www.snfx.nl/', 'an uppercase apex reaches the lowercase canonical origin');

    r = await hit({ host: 'snfx.nl:443', url: '/' });
    eq(r.status, 301, 'an apex Host header carrying a port still redirects');

    r = await hit({ host: 'snfx.nl:9900', url: '/' });
    eq(r.status, 301, 'an apex Host header carrying a non-default port still redirects');

    // --- Everything else must pass straight through. ---
    r = await hit({ host: 'www.snfx.nl', url: '/' });
    eq(r.status, 200, 'the canonical host is served, not redirected');
    eq(r.location, undefined, 'the canonical host response carries no Location -- no redirect loop');

    // The Docker HEALTHCHECK and the CI "verify server starts" step both arrive
    // with this Host. A redirect here would not trip `curl -f` (a 301 is not an
    // error status), so it would fail silently in CI and surface later as an
    // unhealthy container.
    r = await hit({ host: 'localhost:3000', url: '/api/health' });
    eq(r.status, 200, 'the Docker healthcheck path on localhost:3000 is not redirected');
    eq(r.location, undefined, 'the healthcheck response carries no Location');

    r = await hit({ host: '192.168.1.5:9900', url: '/' });
    eq(r.status, 200, 'LAN access on 192.168.1.5:9900 is not redirected');
    eq(r.location, undefined, 'the LAN response carries no Location');

    // --- SECURITY: open-redirect matrix.
    //
    // A single `X-Forwarded-Host: evil.example` is NOT a sufficient test: it
    // makes req.hostname evil.example, which is not the apex, so nothing
    // redirects and there is no Location to be wrong. The assertion would pass
    // even if the destination were built from that header. So the matrix drives
    // the header from both directions and asserts the invariant that actually
    // matters: every response either has no Location, or has a Location whose
    // *authority* is the canonical host.
    //
    // Note that this is asserted by parsing, not by substring. An attacker host
    // may legitimately appear inside a preserved query string -- see the case
    // below -- and a substring test cannot tell "the destination" from "a query
    // parameter that happens to contain a URL". Parsing also catches a
    // protocol-relative Location, which a `startsWith` check would not. ---
    const HOSTILE = [
      { host: 'snfx.nl', headers: { 'X-Forwarded-Host': 'evil.example' }, name: 'apex Host with a hostile X-Forwarded-Host' },
      { host: 'evil.example', headers: { 'X-Forwarded-Host': 'snfx.nl' }, name: 'hostile Host with an apex X-Forwarded-Host' },
      { host: 'whatever', headers: { 'X-Forwarded-Host': 'snfx.nl, evil.example' }, name: 'a comma-separated X-Forwarded-Host list' },
      { host: 'snfx.nl', headers: { 'X-Forwarded-Host': 'snfx.nl.evil.example' }, name: 'a suffix-extended apex in X-Forwarded-Host' },
      { host: 'snfx.nl', headers: { 'X-Forwarded-Server': 'evil.example', 'X-Host': 'evil.example', 'X-Original-Host': 'evil.example' }, name: 'assorted alternative host-override headers' },
      { host: 'snfx.nl', url: '//evil.example', name: 'an apex request for a protocol-relative target' },
      { host: 'snfx.nl', url: '/\\evil.example', name: 'an apex request for a backslash target' },
      { host: 'snfx.nl', url: '/redirect?next=https://evil.example', name: 'an apex request carrying an attacker URL in the query' },
    ];

    for (const c of HOSTILE) {
      const res = await hit({ host: c.host, url: c.url || '/', headers: c.headers || {} });
      // Resolved against the canonical origin so that a *relative* Location is
      // judged by where it would actually send the browser.
      const parsed = res.location === undefined ? null : new URL(res.location, CANONICAL_ORIGIN);
      eq(parsed === null || parsed.origin === CANONICAL_ORIGIN, true,
        `${c.name} never yields a Location off the canonical origin`);
      eq(parsed === null || parsed.host === CANONICAL_HOST, true,
        `${c.name} never sends the browser to the attacker host`);
    }

    // The distinction the parsed check exists to make: a URL inside the query
    // is data and is preserved verbatim, because discarding it would break any
    // legitimate `?next=` or `?return=` parameter. It is not the destination.
    r = await hit({ host: 'snfx.nl', url: '/redirect?next=https://evil.example' });
    eq(r.location, 'https://www.snfx.nl/redirect?next=https://evil.example',
      'an attacker URL inside the query is preserved verbatim but is not the destination');
    eq(new URL(r.location).host, CANONICAL_HOST,
      'the authority of that Location is still the canonical host');

    // --- The ordering guard, and its anti-vacuous partner.
    //
    // If the middleware were mounted below the session layer, the apex response
    // would carry a freshly minted __snfx_sid. The passthrough case proves the
    // session layer really is emitting cookies, so the absence above is the
    // middleware running first rather than sessions being switched off. ---
    const apex = await hit({ host: 'snfx.nl', url: '/' });
    const canonical = await hit({ host: 'www.snfx.nl', url: '/' });
    eq(apex.setCookie, undefined, 'the apex redirect mints NO session cookie -- it runs before the session layer');
    eq(Array.isArray(canonical.setCookie), true, 'the passthrough DOES mint a session cookie -- the guard above is not vacuous');
    eq(String(canonical.setCookie).includes('__snfx_sid'), true, 'the cookie the passthrough mints is the session cookie');

    // --- Anti-vacuous: if the middleware were removed or neutered, every
    // "no redirect" assertion above would still pass. This one would not. ---
    eq(redirectsObserved > 0, true, 'redirects were actually observed -- the middleware is not a no-op');
    eq(redirectsObserved >= 14, true, 'every apex case above really did redirect, not just one of them');
  } finally {
    server.close();
  }

  await probeRateLimitIsolation();
  await probeCameraRateLimitIsolation();
  await probeDashboardRateLimitIsolation();
  await probeDashboardPollingAllowance();

  console.log('\u2500'.repeat(52));
  console.log(`passed ${pass}   failed ${fail}`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('  \u2717 the probe itself threw');
  console.error(err);
  process.exit(1);
});
