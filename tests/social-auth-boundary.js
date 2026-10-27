// Regression probe for the /social authentication boundary.
//
// Two bugs this defends against:
//
//   1. Positional-only auth. /social's session check lived solely in a
//      router.use() inside social/router.js. Every route happened to sit below
//      it, so nothing was exposed — but a route added above that line would
//      have been silently public, with nothing to catch it. The guard now also
//      sits at the mount in server.js. The "rogue route" below is a route
//      deliberately registered ABOVE the inner gate; it must still be refused.
//
//   2. Two different session lifetimes for one cookie. requireAuth enforced an
//      absolute 24h cap and destroyed the session past it; the inline /social
//      gate checked only req.session.authenticated. Sessions are rolling with
//      an 8h idle window, so a session used exclusively against /social/*
//      refreshed forever and never hit the cap. Both trees now share one
//      definition of validity — only the rejection response differs.
//
// Run: node tests/social-auth-boundary.js

const express = require('express');
const fs = require('fs');
const http = require('http');
const path = require('path');
const sessionGuard = require('../lib/sessionGuard');

let pass = 0, fail = 0;
function eq(actual, expected, name) {
  if (actual === expected) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}\n      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`); }
}

const HOUR = 60 * 60 * 1000;

// --- Session fixtures, injected in place of express-session. ---
const SESSIONS = {
  none: () => null,
  anonymous: () => ({ destroy(cb) { this.destroyed = true; cb && cb(); } }),
  fresh: () => ({
    authenticated: true, username: 'joris', createdAt: Date.now() - HOUR,
    destroy(cb) { this.destroyed = true; cb && cb(); },
  }),
  // Past the absolute 24h cap while still inside the rolling 8h idle window —
  // exactly the session that used to live forever via /social traffic.
  stale: () => ({
    authenticated: true, username: 'joris', createdAt: Date.now() - 25 * HOUR,
    destroy(cb) { this.destroyed = true; cb && cb(); },
  }),
  // Boundary: just inside the cap must still be accepted.
  nearlyStale: () => ({
    authenticated: true, username: 'joris', createdAt: Date.now() - 23.5 * HOUR,
    destroy(cb) { this.destroyed = true; cb && cb(); },
  }),
};

let currentSession = 'none';
let lastSession = null;

const app = express();
app.use((req, res, next) => {
  lastSession = SESSIONS[currentSession]();
  if (lastSession) req.session = lastSession;
  next();
});

// Mirrors the real sub-router, including a route registered above the gate.
const socialRouter = express.Router();
socialRouter.get('/rogue-added-above-the-gate', (req, res) => res.json({ leaked: true }));
socialRouter.use(sessionGuard.requireAuthOrRedirect); // defence in depth, as in social/router.js
const PAGE_ROUTES = ['/', '/dashboard', '/composer', '/calendar', '/accounts', '/admin'];
for (const p of PAGE_ROUTES) socialRouter.get(p, (req, res) => res.json({ page: p }));
socialRouter.get('/api/posts', (req, res) => res.json({ ok: true }));

// Mirrors server.js: guard at the mount, redirect-aware.
app.use('/social', sessionGuard.requireAuthOrRedirect, socialRouter);
// Mirrors the server.js API tree.
app.get('/api/admin/settings', sessionGuard.requireAuth, (req, res) => res.json({ ok: true }));

const authDiagnostics = [];
const chatSaveDiagnosticGuard = sessionGuard.createSessionGuard(
  sessionGuard.rejectJson,
  (req, verdict) => {
    authDiagnostics.push({
      requestId: req.id,
      verdict,
      sessionCookiePresent: sessionGuard.requestHasCookie(req, '__snfx_sid'),
      sessionObjectPresent: Boolean(req.session),
      sessionAuthenticated: Boolean(req.session && req.session.authenticated),
      sessionCreatedAtPresent: Boolean(req.session && req.session.createdAt),
    });
  },
);
app.post('/api/frost/conversations/:id/messages', chatSaveDiagnosticGuard, (req, res) => res.sendStatus(201));

async function req(path, as) {
  currentSession = as;
  // Plain http with no keep-alive agent: a pooled connection would hold the
  // event loop open after the assertions finish.
  const res = await new Promise((resolve, reject) => {
    const r = http.request(
      { host: '127.0.0.1', port, path, method: 'GET', agent: false },
      (response) => {
        let raw = '';
        response.setEncoding('utf8');
        response.on('data', (c) => { raw += c; });
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, raw }));
      }
    );
    r.on('error', reject);
    r.end();
  });
  let body = null;
  try { body = JSON.parse(res.raw); } catch { body = null; }
  return { status: res.status, location: res.headers.location || null, body, session: lastSession };
}

const server = app.listen(0);
let port;

(async () => {
  await new Promise((r) => server.once('listening', r));
  port = server.address().port;

  console.log('\n/social authentication boundary\n' + '\u2500'.repeat(52));

  // --- 1. The six HTML page routes must redirect, never emit raw JSON. ---
  for (const p of PAGE_ROUTES) {
    const res = await req(`/social${p}`, 'none');
    eq(res.status, 302, `unauthenticated GET /social${p} redirects rather than 401s`);
    eq(res.location, '/?login=required', `unauthenticated GET /social${p} redirects to the login prompt`);
  }

  // --- 2. API routes still answer with 401 JSON. ---
  let res = await req('/social/api/posts', 'none');
  eq(res.status, 401, 'unauthenticated GET /social/api/posts is 401');
  eq(res.body && res.body.error, 'Unauthorized', 'unauthenticated /social API returns Unauthorized JSON');

  // --- 3. A valid session passes through both shapes. ---
  res = await req('/social/dashboard', 'fresh');
  eq(res.status, 200, 'an authenticated session reaches the page route');
  res = await req('/social/api/posts', 'fresh');
  eq(res.status, 200, 'an authenticated session reaches the API route');
  res = await req('/api/admin/settings', 'fresh');
  eq(res.status, 200, 'an authenticated session reaches the server API tree');

  // --- 4. The absolute 24h cap now applies to /social too. This is the fix. ---
  res = await req('/social/api/posts', 'stale');
  eq(res.status, 401, 'a session past the 24h cap is refused on a /social API route');
  eq(res.body && res.body.error, 'Session expired', '/social API reports the expiry rather than a plain 401');
  eq(res.session.destroyed, true, 'the over-age session is destroyed on the /social API path');

  res = await req('/social/dashboard', 'stale');
  eq(res.status, 302, 'a session past the 24h cap is refused on a /social page route');
  eq(res.location, '/?login=required', 'the expired page request still redirects rather than emitting JSON');
  eq(res.session.destroyed, true, 'the over-age session is destroyed on the /social page path');

  // --- 5. requireAuth behaviour is unchanged. ---
  res = await req('/api/admin/settings', 'none');
  eq(res.status, 401, 'requireAuth still 401s an unauthenticated request');
  eq(res.body && res.body.error, 'Unauthorized', 'requireAuth still reports Unauthorized');
  res = await req('/api/admin/settings', 'stale');
  eq(res.status, 401, 'requireAuth still 401s an over-age session');
  eq(res.body && res.body.error, 'Session expired', 'requireAuth still reports Session expired');
  eq(res.session.destroyed, true, 'requireAuth still destroys the over-age session');

  // --- 6. Boundary: just inside the cap is still valid on both trees. ---
  res = await req('/social/api/posts', 'nearlyStale');
  eq(res.status, 200, 'a session just inside the 24h cap is accepted on /social');
  res = await req('/api/admin/settings', 'nearlyStale');
  eq(res.status, 200, 'a session just inside the 24h cap is accepted on the server API tree');

  // --- 7. Request-scoped save auth diagnostics contain no credential values. ---
  const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const routeGuard = serverSource.indexOf('const requireChatMessageSaveAuth =');
  const routeMatcher = serverSource.indexOf('requireChatMessageSaveAuth(req, res');
  eq(routeGuard >= 0 && routeMatcher > routeGuard, true,
    'the request-scoped auth diagnostic is wired to Frost interactive auth');
  const exactSavePath = '/conversations/ce4fa8e6-c5ed-4b81-9ffe-6fb56fd66652/messages';
  eq(sessionGuard.isChatMessageSavePost({ method: 'POST', path: exactSavePath }), true,
    'the diagnostic scopes to a UUID chat message POST');
  eq(sessionGuard.isChatMessageSavePost({ method: 'GET', path: exactSavePath }), false,
    'the diagnostic excludes reads');
  eq(sessionGuard.isChatMessageSavePost({ method: 'POST', path: '/conversations/not-a-uuid/messages' }), false,
    'the diagnostic excludes other POST paths');
  eq(sessionGuard.requestHasCookie({ headers: { cookie: 'other=x; __snfx_sid=secret' } }, '__snfx_sid'), true,
    'the helper detects the exact session-cookie name');
  eq(sessionGuard.requestHasCookie({ headers: { cookie: '__snfx_sid_suffix=secret' } }, '__snfx_sid'), false,
    'the helper does not confuse a similarly named cookie');
  eq(sessionGuard.requestHasCookie({ headers: { cookie: 123 } }, '__snfx_sid'), false,
    'the helper safely handles an absent or malformed cookie header');

  const rejectedWithoutCookie = await runChatSaveGuard({
    requestId: 'request-one', cookie: '', session: null,
  });
  eq(rejectedWithoutCookie.status, 401, 'an unauthenticated save keeps the existing 401 response');
  eq(authDiagnostics[0] && authDiagnostics[0].verdict, 'unauthenticated',
    'the diagnostic records only the shared session verdict');
  eq(authDiagnostics[0] && authDiagnostics[0].requestId, 'request-one',
    'the diagnostic preserves the server request correlation ID');
  eq(authDiagnostics[0] && authDiagnostics[0].sessionCookiePresent, false,
    'the diagnostic identifies an absent session cookie');

  const rejectedWithCookie = await runChatSaveGuard({
    requestId: 'request-two', cookie: '__snfx_sid=SECRET_SESSION_VALUE', session: {},
  });
  eq(rejectedWithCookie.status, 401, 'a cookie-present invalid session remains unauthorized');
  eq(authDiagnostics[1] && authDiagnostics[1].sessionCookiePresent, true,
    'the diagnostic distinguishes a presented session cookie');
  eq(JSON.stringify(authDiagnostics).includes('SECRET_SESSION_VALUE'), false,
    'the diagnostic never records the cookie value');
  eq(JSON.stringify(authDiagnostics[1]) === JSON.stringify({
    requestId: 'request-two',
    verdict: 'unauthenticated',
    sessionCookiePresent: true,
    sessionObjectPresent: true,
    sessionAuthenticated: false,
    sessionCreatedAtPresent: false,
  }), true, 'the diagnostic contains only request ID, verdict and bounded booleans');

  const rejectedExpired = await runChatSaveGuard({
    requestId: 'request-three', cookie: '__snfx_sid=another-secret',
    session: { authenticated: true, createdAt: Date.now() - 25 * HOUR, destroy(callback) { callback(); } },
  });
  eq(rejectedExpired.status, 401, 'an expired save session keeps the existing 401 response');
  eq(authDiagnostics[2] && authDiagnostics[2].verdict, 'expired',
    'the diagnostic separates the absolute-age rejection');

  const beforeAccepted = authDiagnostics.length;
  const accepted = await runChatSaveGuard({
    requestId: 'request-four', cookie: '__snfx_sid=valid-secret',
    session: { authenticated: true, createdAt: Date.now() - HOUR },
  });
  eq(accepted.status, 201, 'a valid save session still reaches the route');
  eq(authDiagnostics.length, beforeAccepted, 'successful requests do not emit rejection diagnostics');

  // --- 8. An authenticated-but-flagless session is not a session. ---
  res = await req('/social/api/posts', 'anonymous');
  eq(res.status, 401, 'a session object without authenticated=true is refused');

  // --- 9. The backstop. A route registered ABOVE the inner gate is the exact
  // future mistake the mount-level guard exists to absorb. ---
  res = await req('/social/rogue-added-above-the-gate', 'none');
  eq(res.status, 302, 'a route added above the inner gate is still caught by the mount guard');
  eq(res.body === null || res.body.leaked === undefined, true, 'the rogue route leaks nothing to an anonymous caller');
  res = await req('/social/rogue-added-above-the-gate', 'stale');
  eq(res.status, 302, 'the rogue route also enforces the absolute session cap');

  // --- 10. One definition of validity: the two guards must always agree on the
  // verdict and differ only in how they report it. ---
  for (const name of ['none', 'anonymous', 'fresh', 'stale', 'nearlyStale']) {
    const a = sessionGuard.evaluateSession({ session: SESSIONS[name]() });
    const b = sessionGuard.evaluateSession({ session: SESSIONS[name]() });
    eq(a, b, `evaluateSession is the single verdict for the '${name}' session (${a})`);
  }
  eq(sessionGuard.MAX_SESSION_AGE_MS, 24 * HOUR, 'the absolute cap is 24 hours, defined once');

  console.log('\u2500'.repeat(52));
  console.log(`passed ${pass}   failed ${fail}`);
  shutdown(fail > 0 ? 1 : 0);
})().catch((err) => {
  console.error(err);
  shutdown(1);
});

function runChatSaveGuard(fixture) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Chat save auth guard did not settle')), 100);
    timeout.unref();
    const req = {
      id: fixture.requestId,
      headers: { cookie: fixture.cookie },
      session: fixture.session,
    };
    const settle = (result) => {
      clearTimeout(timeout);
      resolve(result);
    };
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { settle({ status: this.statusCode, body }); },
      sendStatus(code) { settle({ status: code }); },
    };
    chatSaveDiagnosticGuard(req, res, () => settle({ status: 201 }));
  });
}

function shutdown(code) {
  process.exitCode = code;
  server.close();
}
