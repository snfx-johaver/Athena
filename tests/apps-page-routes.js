// Regression probe for the static page routes under /apps/.
//
// THE BUG. Observed against production 5.28.0:
//
//     GET /apps/tubeqr/            404   the real 404 page
//     GET /apps/tubeqr             404   the real 404 page
//     GET /apps/tubeqr/index.html  200   the TubeQR page
//
// WHICH document each status carried is the load-bearing part, and it is
// asserted below rather than quoted here. The live arm discriminates on the
// <title> marker, and the size check in section 2 reads all three documents
// with fs.statSync().size and prints the real figures in the run output.
//
// This header used to carry a byte column here, presented as wire bytes from
// an HTTP probe. All three figures were false, and the instrument is known:
// `git show <ref> > file.html` in PowerShell redirects through Out-File, which
// rewrites LF to CRLF, and the result was then re-measured with .NET string
// .Length -- a UTF-16 CODE UNIT count. That is neither a byte count nor a
// character count: it under-counts every character whose UTF-8 encoding is
// wider than its UTF-16 one, and astral characters such as emoji are two
// UTF-16 units apiece, so it does not agree with a codepoint count either.
// The two errors push in opposite directions and very nearly cancel, landing
// ~3% off, which is why they read as plausible for weeks. The suite's own
// correct output disagreed with the header six lines above it the whole time.
// A comment cannot assert, so the numbers now live where they can go red.
//
// The TubeQR page loaded only if you typed "index.html" yourself. Every normal
// link to the directory 404d. It was not a regression from a recent deploy --
// `git diff --numstat v5.26.1 v5.28.0 -- server.js` is 310 additions and 0
// deletions, and none of them touch routing. The page had been unreachable by
// its natural URL for as long as the static mount has carried index:false.
//
// THE CAUSE. express.static is registered with `index: false`, which disables
// directory-index resolution for the WHOLE public/ tree, so /apps/tubeqr/ never
// maps to public/apps/tubeqr/index.html and falls through to the terminal 404.
//
// WHY NOT index:true. Two reasons, both checked below rather than asserted in
// prose. It would change resolution for every directory under public/ instead
// of one page. And tests/soft-404.js builds its fixture with exactly these
// options (dotfiles:'deny', index:false, redirect:false) because it is pinning
// the real shape -- that suite exists because this app once answered unmatched
// paths with the homepage, and desynchronising the fixture from production is
// how that check quietly stops describing what ships. So: index:false is
// asserted to still be false here, and a future "simplification" to true turns
// this file red.
//
// WHY THE LIVE ARM IS DRIVEN BY server.js AND NOT BY A HAND-WRITTEN ROUTE TABLE
//
// A replica that registers its own idea of the route proves only that express
// works. Everything below is parsed out of the real server.js: the route path,
// and the file each route actually sends. Point the registration at
// public/index.html -- the classic soft-404 shape, which a status-code
// assertion cannot see -- and the content assertions here go red, because the
// replica sends what server.js says to send.
//
// WHAT IS NOT COVERED. This is a replica, not the real server: server.js is not
// booted (it wants a database, a Redis and a listening port), so this file
// cannot speak to middleware ordering ahead of the static mount, nor to
// anything that only happens in a browser. It pins the route's existence, its
// target, its reachability in both URL forms, and the absence of a guard.
//
// Run: node tests/apps-page-routes.js

const fs = require('fs');
const path = require('path');
const express = require('express');

const ROOT = path.join(__dirname, '..');
const SERVER_JS = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const PUBLIC_DIR = path.join(ROOT, 'public');
const NOT_FOUND_PAGE = path.join(PUBLIC_DIR, '404.html');
const HOME_PAGE = path.join(PUBLIC_DIR, 'index.html');

let pass = 0;
let fail = 0;

function ok(cond, name, detail) {
  if (cond) { pass += 1; console.log(`  \u2713 ${name}`); }
  else { fail += 1; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

function eq(actual, expected, name) {
  ok(actual === expected, name, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// Parses `app.get('<route>', (req, res) => { sendNoStoreHtml(res, path.join(
// __dirname, 'a', 'b')); });` into { route, file, registration }.
//
// `registration` is the span from the path literal to the first '=>' -- the
// only place middleware can sit, which is what makes the no-guard assertion
// below mean something narrower than "the word requireAuth is absent nearby".
function pageRoutesUnderApps(src) {
  const out = [];
  const re = /app\.get\(\s*'(\/apps\/[^']*)'\s*,([^=]*)=>\s*\{\s*sendNoStoreHtml\(\s*res\s*,\s*path\.join\(\s*__dirname\s*,([^)]*)\)\s*\)/g;
  for (const m of src.matchAll(re)) {
    const segments = m[3].split(',').map((s) => s.trim()).filter(Boolean)
      .map((s) => s.replace(/^'|'$/g, ''));
    out.push({ route: m[1], file: path.join(ROOT, ...segments), registration: m[2] });
  }
  return out;
}

// WHICH PAGE WAS SERVED: the marker has to be one the other candidate pages do
// NOT carry, and that is a smaller set than it looks.
//
// The first draft of this file asserted on `tubeqr-app` and on the ABSENCE of
// `fox.glb`, both lifted from tests/soft-404.js. A planted defect caught both:
//
//   - public/index.html ALSO contains "tubeqr-app" -- and "tubeqr-tab",
//     "tubeqr.css" and "/apps/tubeqr/tubeqr.js". The homepage embeds the TubeQR
//     markup. So "serves the TubeQR page" stayed GREEN with the route pointed
//     at the homepage: the assertion passed on the exact soft 404 this file
//     claims to detect.
//   - "fox.glb" is not in public/index.html at all; it lives in
//     public/js/scene.js. The "is not the homepage" assertion could therefore
//     never fail, whatever was served.
//
// A plant that reddened only the source arm is what exposed that. The <title>
// is the one thing the three candidate documents genuinely disagree about:
//
//     public/index.html             <title>SNFX — Home of Joris Haverkort</title>
//     public/apps/tubeqr/index.html <title>TubeQR — SNFX</title>
//     public/404.html               <title>404 — Page not found | SNFX</title>
//
// "TubeQR — SNFX" contains "SNFX", so the homepage marker carries its opening
// tag: "<title>SNFX" matches the homepage and not the TubeQR page.
const TUBEQR_MARKER = '<title>TubeQR';
const HOME_MARKER = '<title>SNFX';

// One server for the whole live arm. An earlier draft opened and closed a
// listener per request; node aborted at exit with a libuv assertion
// (!(handle->flags & UV_HANDLE_CLOSING)) AFTER printing 31 green lines. A
// harness that reports every assertion as passing and then exits nonzero is
// worse than one that fails, because the exit code and the output disagree.
async function withServer(app, fn) {
  const server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(async (url) => {
      const res = await fetch(base + url);
      const body = Buffer.from(await res.arrayBuffer());
      return { status: res.status, body: body.toString('utf8'), bytes: body.length };
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function sendAbsoluteFile(res, file) {
  return res.sendFile(path.basename(file), { root: path.dirname(file) });
}

console.log('\napps/ page routes\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
console.log('\n1. source: the narrow fix is in place, and the wide one is not');

const routes = pageRoutesUnderApps(SERVER_JS);

// ANTI-VACUOUS. If the parser returns nothing, every assertion below would be
// testing a route table this file invented.
ok(routes.length >= 1, `parsed the /apps/ page routes out of server.js (${routes.length})`,
  'the parser found no app.get(\'/apps/...\') registration that sends a file via ' +
  'sendNoStoreHtml. Either the route was removed -- which is the bug this file ' +
  'exists for -- or its shape changed and this parser needs re-aiming.');

const tubeqr = routes.find((r) => r.route === '/apps/tubeqr');
ok(Boolean(tubeqr), "server.js registers app.get('/apps/tubeqr')",
  `parsed routes: ${JSON.stringify(routes.map((r) => r.route))}`);

if (tubeqr) {
  ok(tubeqr.file === path.join(PUBLIC_DIR, 'apps', 'tubeqr', 'index.html'),
    '/apps/tubeqr sends public/apps/tubeqr/index.html',
    `it sends ${tubeqr.file}. Sending the homepage instead is a SOFT 404: the ` +
    'status is 200 and the page is wrong, which no status-code assertion can see.');
  ok(fs.existsSync(tubeqr.file), 'the file /apps/tubeqr points at exists on disk',
    `no file at ${tubeqr.file}`);

  // Pinned in BOTH directions on purpose. A later edit must not quietly add a
  // guard to a page that is public today; equally, nobody may assume this page
  // is guarded, because it is not. If the owner decides it SHOULD be guarded,
  // that is a deliberate change -- update this check with it, do not discover
  // it here.
  ok(!/requireAuth|sessionGuard/.test(tubeqr.registration),
    '/apps/tubeqr carries NO auth guard, matching production today',
    'a guard appeared on the TubeQR page route. The page is anonymously ' +
    'reachable in production and the API at app.use(\'/tubeqr\', requireAuth, ' +
    '...) is a different path. If adding the guard is intended, change this ' +
    `check deliberately. Registration read: ${tubeqr.registration}`);

  // MUST-FAIL CONTROL for the line above. An absence is satisfied just as well
  // by a window that reads nothing.
  const guarded = SERVER_JS.replace(
    "app.get('/apps/tubeqr', (req, res) => {",
    "app.get('/apps/tubeqr', requireAuth, (req, res) => {"
  );
  ok(guarded !== SERVER_JS, 'MUST-FAIL CONTROL: the guard mutation applied',
    'the /apps/tubeqr registration has changed shape, so the control below is ' +
    'not exercising anything');
  const mutated = pageRoutesUnderApps(guarded).find((r) => r.route === '/apps/tubeqr');
  ok(Boolean(mutated) && /requireAuth/.test(mutated.registration),
    'MUST-FAIL CONTROL: a guard added to /apps/tubeqr IS detected',
    'the window is too narrow, so the absence it reports above is meaningless');
}

// The wide fix, refused. See the header.
const staticMount = SERVER_JS.slice(
  SERVER_JS.indexOf("app.use(express.static(path.join(__dirname, 'public')")
).slice(0, 400);
ok(staticMount.length > 100, 'found the express.static registration to inspect',
  'the static mount has moved -- re-aim this check');
ok(/index:\s*false/.test(staticMount),
  "express.static still has index:false (the narrow fix did NOT flip it)",
  'index was flipped to true. That fixes /apps/tubeqr/ by changing directory ' +
  'resolution for EVERY directory under public/, and it desynchronises ' +
  'tests/soft-404.js, whose fixture is built with index:false because it is ' +
  'pinning the real shape. Use an explicit route instead.');
ok(/redirect:\s*false/.test(staticMount) && /dotfiles:\s*'deny'/.test(staticMount),
  "express.static still has dotfiles:'deny' and redirect:false",
  'the soft-404 fixture mirrors these three options together; if they change, ' +
  'that fixture stops describing production');

// ---------------------------------------------------------------------------
console.log('\n2. live: both URL forms serve the TubeQR page, strangers still 404');

async function live() {
  const app = express();
  // Same options as server.js, for the same reason soft-404.js uses them: a
  // fixture that does not match the real mount is testing a different server.
  app.use(express.static(PUBLIC_DIR, { dotfiles: 'deny', index: false, redirect: false }));
  for (const r of routes) app.get(r.route, (req, res) => sendAbsoluteFile(res, r.file));
  // The terminal handler, copied in shape from server.js: extension-bearing
  // paths get an empty 404, everything else gets the real 404 page.
  app.use((req, res) => {
    if (path.extname(req.path)) return res.status(404).end();
    sendAbsoluteFile(res.status(404), NOT_FOUND_PAGE);
  });

  const notFoundBytes = fs.statSync(NOT_FOUND_PAGE).size;
  const homeBytes = fs.statSync(HOME_PAGE).size;
  const pageBytes = fs.statSync(path.join(PUBLIC_DIR, 'apps', 'tubeqr', 'index.html')).size;

  // ANTI-VACUOUS, and the most important check in this file. Every content
  // assertion below is only as good as the markers discriminating, and the
  // first draft's markers did not: one was present in BOTH pages and the other
  // was present in NEITHER. Prove the discrimination against the real files
  // before relying on it.
  const homeSrc = fs.readFileSync(HOME_PAGE, 'utf8');
  const tubeqrSrc = fs.readFileSync(path.join(PUBLIC_DIR, 'apps', 'tubeqr', 'index.html'), 'utf8');
  const notFoundSrc = fs.readFileSync(NOT_FOUND_PAGE, 'utf8');
  ok(tubeqrSrc.includes(TUBEQR_MARKER)
    && !homeSrc.includes(TUBEQR_MARKER) && !notFoundSrc.includes(TUBEQR_MARKER),
    `the TubeQR marker ${JSON.stringify(TUBEQR_MARKER)} is in the TubeQR page and in NEITHER other page`,
    'this marker does not discriminate, so every "serves the TubeQR page" ' +
    'assertion below would pass on the wrong document -- which is exactly the ' +
    'soft 404 this file exists to detect');
  ok(homeSrc.includes(HOME_MARKER)
    && !tubeqrSrc.includes(HOME_MARKER) && !notFoundSrc.includes(HOME_MARKER),
    `the homepage marker ${JSON.stringify(HOME_MARKER)} is in the homepage and in NEITHER other page`,
    'this marker does not discriminate, so every "is not the homepage" ' +
    'assertion below is vacuous');

  ok(pageBytes !== notFoundBytes && pageBytes !== homeBytes,
    `the TubeQR page is distinguishable by size from the 404 page and the homepage ` +
    `(${pageBytes} / ${notFoundBytes} / ${homeBytes} bytes)`);

  await withServer(app, async (get) => {
    // BOTH forms. The no-trailing-slash form was broken in production too, and
    // a fix that leaves it 404ing is half a fix.
    for (const url of ['/apps/tubeqr', '/apps/tubeqr/']) {
      const res = await get(url);
      eq(res.status, 200, `GET ${url} answers 200`);
      ok(res.body.includes(TUBEQR_MARKER), `GET ${url} serves the TubeQR page`,
        'the body is not the TubeQR document. A 200 alone does not tell you ' +
        'WHICH page was served -- that is the soft-404 shape.');
      ok(!res.body.includes(HOME_MARKER), `GET ${url} is not the homepage`,
        'the homepage was served under the TubeQR URL: a soft 404');
    }

    // Do not regress the one path that worked before the fix.
    const explicit = await get('/apps/tubeqr/index.html');
    eq(explicit.status, 200, 'GET /apps/tubeqr/index.html still answers 200');
    ok(explicit.body.includes(TUBEQR_MARKER), 'GET /apps/tubeqr/index.html still serves the TubeQR page');

    // The soft-404 this app already fixed once must not come back under the new
    // prefix: an unknown path below /apps/ is a REAL 404, not a page.
    for (const url of ['/apps/nope/', '/apps/nope', '/apps/', '/apps/tubeqr/nope']) {
      const res = await get(url);
      eq(res.status, 404, `GET ${url} is a real 404`);
      ok(!res.body.includes(TUBEQR_MARKER), `GET ${url} does not serve the TubeQR page`);
      ok(!res.body.includes(HOME_MARKER), `GET ${url} does not serve the homepage`);
    }
  });
}

live().then(() => {
  console.log(`\npassed ${pass}   failed ${fail}\n`);
  process.exitCode = fail === 0 ? 0 : 1;
}).catch((err) => {
  console.error('\nharness error:', err && err.stack || err);
  process.exitCode = 1;
});
