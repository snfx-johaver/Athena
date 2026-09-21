// Regression probe for unmatched /api routes.
//
// The bug this defends against: an /api path that no route claims used to fall
// through to the SPA fallback at the bottom of server.js and return
// `200 text/html` with index.html as the body. A typo'd, renamed or removed
// endpoint therefore looked like a *success* to any caller that checks
// `res.ok` or `status === 200`, and the JSON parse failure that followed
// surfaced somewhere else entirely -- or not at all, if the caller ignored the
// body. This was found by a probe of mine that POSTed to a
// `/api/admin/posts/:id/toggle` endpoint which does not exist and has never
// existed: it reported 200 and I nearly recorded "publish toggle works" off the
// back of it. A route that silently succeeds is worse than one that fails.
//
// Three things here are easy to "simplify" back into the bug, hence three
// layers of assertions:
//
//   1. The mount must exist and must not be commented out. `indexOf` on the
//      source is satisfied by a commented-out line, so the comment-stripped
//      source is searched instead.
//
//   2. The mount position is the whole mechanism. It must sit *below* every
//      real /api route -- otherwise it swallows them all and the entire API
//      404s -- and *above* the SPA fallback, otherwise the fallback wins and
//      nothing changes. Neither end of that sandwich is observable from
//      behaviour alone if the guard is misplaced in only one direction, so
//      source order is asserted directly.
//
//   3. The mount is a *prefix* (`app.use('/api', ...)`), not a path pattern
//      (`app.all('/api/*', ...)`). This is not stylistic. This repo is on
//      Express 5, whose path-to-regexp rejects a bare trailing wildcard and
//      throws at registration time -- i.e. the server would not boot at all.
//      That failure mode is asserted live below, because "use the prefix form"
//      is exactly the kind of comment a future edit deletes.
//
// The behavioural half builds a miniature app with the same layer order using
// the Express actually installed, so the ordering claim is executed rather
// than merely pattern-matched.

const fs = require('fs');
const path = require('path');
const express = require('express');

let pass = 0;
let fail = 0;

function ok(cond, name) {
  if (cond) {
    pass++;
    console.log(`  \u2713 ${name}`);
  } else {
    fail++;
    console.error(`  \u2717 ${name}`);
  }
}

function eq(actual, expected, name) {
  ok(actual === expected, `${name} (got ${JSON.stringify(actual)})`);
}

const ROOT = path.join(__dirname, '..');
const SERVER_PATH = path.join(ROOT, 'server.js');

// Strip comments with a string-aware scanner (tests/helpers/stripComments.js).
//
// The first draft of this probe used /\/\*[\s\S]*?\*\//g instead. That regex
// has no idea what a string literal is: it false-matched on `/*` inside quoted
// paths and ran non-greedily to the next `*/`, deleting 68% of server.js
// (124,606 chars -> 39,565) and leaving only 3 of the 53 /api route
// registrations standing. Every source-order assertion below was then computed
// over a mangled file and passed vacuously -- the probe reported all green with
// the guard commented out. tests/canonical-host.js had already hit the same
// trap and already carried the fix; the scanner is now shared so the next probe
// does not have to learn it a third time. assertInstrumentIsSane() below is the
// belt to that braces: a probe that silently destroys its own input is the same
// class of bug as the one this file exists to catch.
const { stripComments } = require('./helpers/stripComments');

const ROUTE_RE = /app\.(get|post|put|delete|patch|all)\(\s*['"]\/api\//g;

function countMatches(src, re) {
  return (src.match(new RegExp(re.source, 'g')) || []).length;
}

// The source assertions are only meaningful if the stripped source is still
// substantially the file. Verify that before trusting anything derived from it.
//
// WHY THIS IS MEASURED IN LINES AND ROUTES RATHER THAN CHARACTERS.
//
// This check used to be `src.length > raw.length * 0.6`. The denominator is the
// RAW file, which includes every comment character -- and server.js is 39.98%
// comment by character (99,238 of 248,203). So the ratio fell when the stripper
// ate code (intended) and fell exactly as fast when somebody wrote a comment
// (not intended), and it could not tell the two apart. By 2026-09-21 it stood at
// 60.0174% against a 60% floor: SEVENTY-FOUR characters of added comment away
// from red. That figure is measured, not computed -- the arithmetic answer is
// 72, and it is wrong, because stripComments leaves a line comment's newline
// in place, so an added comment line grows src by one character too. Ten added
// comment lines took it to 59.90%. A guard that fires because you wrote a
// comment teaches people to ignore it, which destroys the guard it was
// supposed to be.
//
// The obvious repair -- "divide by raw minus comments" -- is not available. The
// only thing that can compute "raw minus comments" is the stripper under test,
// so the ratio would be 1.0 by construction: a control that cannot fail. There
// is no comment-independent denominator derivable from raw. So the magnitude
// question is asked in LINES, and the correctness question is asked of src
// ALONE.
//
//   * LINES. stripComments drops a line comment's text but leaves its newline
//     in place, so a commented-out line still occupies a line in src. Measured:
//     healthy 98.96%, and adding 500 comment lines moves it UP, to 99.05%. Only
//     block comments erode it, because they collapse to a single space -- and it
//     takes roughly 482 lines of block comment to reach the floor, against 72
//     characters before.
//
//   * ROUTES, counted in src ALONE. Comments contribute nothing to src, so no
//     volume of commentary can move this number. The arm this replaces compared
//     src against raw, which reads as exact but is one `app.get('/api/x')`
//     inside a comment away from a false red -- and comments in server.js
//     already quote code that way: `app.use(` occurs 22 times in raw and 20 in
//     src, `function` 98 and 93. The /api route pattern is clean today by luck,
//     not by design, and luck is not a property worth asserting on.
//
// Both floors still catch the defect this function exists for. Against the
// historical regex-mangled source: lines 51.81% against a 90% floor, routes 28
// against a floor of 40. tests/api-404.mutations.js re-proves both directions on
// every run -- that added comments stay GREEN and that a gutted guard goes RED.
const ROUTE_FLOOR = 40; // healthy 72, regex-mangled 28
const LINE_FLOOR = 0.9; // healthy 98.96%, regex-mangled 51.81%

function assertInstrumentIsSane(raw, src) {
  const srcRoutes = countMatches(src, ROUTE_RE);
  ok(
    srcRoutes >= ROUTE_FLOOR,
    `the stripped source still holds the API surface (${srcRoutes} /api routes, floor ${ROUTE_FLOOR})`
  );

  const rawLines = raw.split('\n').length;
  const srcLines = src.split('\n').length;
  ok(
    srcLines > rawLines * LINE_FLOOR,
    `comment stripping kept the file's lines (${srcLines}/${rawLines} = ` +
      `${((srcLines / rawLines) * 100).toFixed(2)}%, floor ${LINE_FLOOR * 100}%)`
  );
}

async function request(app, method, urlPath) {
  const http = require('http');
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, { method });
    const body = await res.text();
    return {
      status: res.status,
      type: (res.headers.get('content-type') || '').split(';')[0],
      body,
    };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function main() {
  const raw = fs.readFileSync(SERVER_PATH, 'utf8');
  const src = stripComments(raw);

  console.log('\ninstrument: the probe has not mangled its own input');
  assertInstrumentIsSane(raw, src);

  console.log('\nsource: the guard exists and is live');

  // server.js mounts '/api' twice: an early no-cache middleware that calls
  // next(), and this terminal 404 guard. The guard is the *last* such mount,
  // so match all and take the final one -- taking the first would silently
  // measure the no-cache middleware's position instead.
  const guardRe = /app\.use\(\s*['"]\/api['"]\s*,/g;
  const guardMatches = [...src.matchAll(guardRe)];
  ok(guardMatches.length >= 1, "server.js mounts an '/api' prefix handler");
  const guardIdx = guardMatches.length ? guardMatches[guardMatches.length - 1].index : -1;

  // The Express-4-only form would throw at boot on Express 5. Assert it is
  // absent so nobody "tidies" the prefix mount back into a wildcard.
  ok(
    !/app\.(all|use|get)\(\s*['"]\/api\/\*['"]/.test(src),
    "server.js does not use the Express-4-only '/api/*' wildcard form"
  );

  console.log('\nsource: the guard sits between the API routes and the SPA fallback');

  let lastRouteIdx = -1;
  let m;
  const routeRe = new RegExp(ROUTE_RE.source, 'g');
  while ((m = routeRe.exec(src)) !== null) lastRouteIdx = m.index;
  ok(lastRouteIdx > -1, 'server.js registers at least one real /api route');
  ok(
    guardIdx > lastRouteIdx,
    'the guard is mounted AFTER the last real /api route (otherwise it swallows the API)'
  );

  const spaIdx = src.indexOf("sendFile(path.join(__dirname, 'public', '404.html'))");
  ok(spaIdx > -1, 'server.js still has the terminal catch-all sendFile');
  ok(
    guardIdx > -1 && guardIdx < spaIdx,
    'the guard is mounted BEFORE the catch-all (otherwise the catch-all wins and /api gets HTML)'
  );

  // The guard must be terminal. The other '/api' mount calls next(); if the
  // guard did too, requests would fall through to the SPA fallback anyway and
  // the whole fix would be inert while still looking present.
  const guardBody = src.slice(guardIdx, spaIdx > guardIdx ? spaIdx : guardIdx + 300);
  ok(
    /res\.status\(\s*404\s*\)\s*\.json\(/.test(guardBody),
    'the guard responds 404 as JSON'
  );
  ok(!/\bnext\(\s*\)/.test(guardBody), 'the guard is terminal -- it does not call next()');

  console.log('\nlive: the Express 5 wildcard form really does throw');

  let threw = false;
  try {
    const probe = express();
    probe.all('/api/*', (req, res) => res.end());
  } catch (err) {
    threw = true;
  }
  ok(
    threw,
    "app.all('/api/*') throws on the installed Express -- the prefix form is required, not preferred"
  );

  console.log('\nlive: layer order behaves as claimed');

  // Built by a function so the must-find control below can rebuild it with the
  // guard mis-mounted through the SAME code path, rather than a hand-copied
  // variant that could drift into agreeing by construction.
  function buildApp({ guardMount = '/api' } = {}) {
    const a = express();
    a.get('/api/real', (req, res) => res.json({ ok: true }));
    a.get('/api/guarded', (req, res) => res.status(401).json({ error: 'Unauthorized' }));
    const guard = (req, res) => res.status(404).json({ error: 'Not found' });
    if (guardMount) a.use(guardMount, guard);
    else a.use(guard);
    a.use((req, res) => {
      if (path.extname(req.path)) return res.status(404).end();
      res.status(404).type('html').send('<!DOCTYPE html><html></html>');
    });
    return a;
  }

  const app = buildApp();

  const real = await request(app, 'GET', '/api/real');
  eq(real.status, 200, 'a real /api route still answers');
  eq(real.type, 'application/json', 'a real /api route still answers as JSON');

  const guarded = await request(app, 'GET', '/api/guarded');
  eq(guarded.status, 401, 'an auth-guarded /api route still 401s rather than 404ing');

  for (const p of ['/api/nope', '/api/admin/posts/xyz/toggle', '/api/deep/not/a/route']) {
    const res = await request(app, 'POST', p);
    eq(res.status, 404, `POST ${p} is a 404`);
    eq(res.type, 'application/json', `POST ${p} answers as JSON, not the SPA shell`);
    ok(!res.body.includes('<!DOCTYPE'), `POST ${p} does not return the HTML shell`);
  }

  // WHICH HANDLER ANSWERED -- and why status no longer tells you.
  //
  // Before the soft-404 fix these two handlers disagreed on status: the guard
  // 404'd and the catch-all sent an implicit 200. `status === 200` was itself
  // the witness that the guard had NOT claimed the path. Both now return 404,
  // so status no longer discriminates between them, and asserting it proves
  // only that something answered. Left alone, this arm would have quietly
  // become a line that reads like a check and cannot fail.
  //
  // The discriminator is the body: JSON `{ error }` from the guard, an HTML
  // document from the catch-all. Both the content-type and the body shape are
  // asserted, so the property does not rest on a single observable -- and the
  // control below proves this pair actually deflects.
  const spa = await request(app, 'GET', '/some/deep/spa/route');
  eq(spa.status, 404, 'an unmatched non-API deep link is a 404');
  eq(spa.type, 'text/html', 'and it answers HTML, not JSON -- the /api guard did not claim it');
  ok(spa.body.includes('<!DOCTYPE'), '  ...and the body is an HTML document');
  ok(!spa.body.includes('"error"'), "  ...and not the guard's JSON error payload");

  const asset = await request(app, 'GET', '/missing.png');
  eq(asset.status, 404, 'a missing static asset still 404s');

  console.log('\nMUST-FIND CONTROL: a guard that swallows non-API paths is detected');

  // The realistic mis-edit: the guard mounted without its '/api' prefix. It
  // then claims EVERY request, so the whole site answers JSON 404 -- and every
  // /api assertion above still passes, because 404-as-JSON is exactly what
  // they ask for. This is the case the deep-link arm exists to catch, so it
  // has to be shown failing rather than assumed to.
  const mismounted = buildApp({ guardMount: null });

  const stillJson = await request(mismounted, 'GET', '/api/nope');
  eq(stillJson.status, 404,
    'CONTROL: the mis-mounted guard still 404s /api -- the /api half cannot detect this');
  eq(stillJson.type, 'application/json',
    'CONTROL: ...as JSON, so every assertion above stays green on a broken mount');

  const swallowed = await request(mismounted, 'GET', '/some/deep/spa/route');
  eq(swallowed.status, 404,
    'CONTROL: status alone does NOT detect the mis-mount -- both handlers 404');
  ok(swallowed.type !== 'text/html',
    `CONTROL: the content-type assertion DOES detect it (got ${JSON.stringify(swallowed.type)})`);
  ok(swallowed.body.includes('"error"') && !swallowed.body.includes('<!DOCTYPE'),
    `CONTROL: the body assertions DO detect it (got ${JSON.stringify(swallowed.body.slice(0, 40))})`);

  console.log('\n' + '\u2500'.repeat(52));
  console.log(`passed ${pass}   failed ${fail}`);
  process.exitCode = fail > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error('  \u2717 the probe itself threw');
  console.error(err);
  process.exitCode = 1;
});
