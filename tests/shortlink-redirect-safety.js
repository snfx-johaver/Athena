'use strict';

/**
 * SHORT LINK REDIRECT SAFETY.
 *
 * These checks are BEHAVIOURAL. They stand up a real Express app, mount the
 * REAL redirect handler from lib/shortLinks.js against a synthetic store, and
 * drive it over real HTTP -- because the properties under test are "what status
 * does a visitor get" and "where does a miss land", and those are properties of
 * the response, not of the source that produced it.
 *
 * The app is assembled in the same ORDER server.js uses: real routes, then the
 * redirect handler, then a 404 handler that mirrors the real one. Order is the
 * whole point. A `/:slug` catch-all mounted before a real route shadows it, and
 * a miss that does not reach the 404 handler is the soft-404 bug returning.
 *
 * Section 5 is a source-level check of server.js itself, asserting the one thing
 * this harness structurally cannot: that the REAL app mounts the handler last.
 * A perfectly-behaved handler mounted in the wrong place is still a site-wide
 * outage, and no amount of HTTP against a test app would reveal it.
 */

const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');

const root = path.join(__dirname, '..');

// Sources under test. Overridable so the mutation harness can point this suite
// at mutated COPIES in a temp directory instead of editing tracked source --
// the same discipline search-dispatch-once.mutations.js uses, and the reason
// that harness is safe to run in CI while the older in-place ones are not.
const LIB_PATH = process.env.SHORTLINK_LIB_SRC
  || path.join(root, 'lib', 'shortLinks.js');
const SERVER_PATH = process.env.SHORTLINK_SERVER_SRC
  || path.join(root, 'server.js');

const shortLinks = require(LIB_PATH);

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

// --- The synthetic store. ---
// Records what was asked of it so the best-effort hit-count contract can be
// observed rather than assumed.
function makeDal({ pgAvailable = true, links = [], failLookup = false, failHit = false } = {}) {
  const calls = { lookups: [], hits: [] };
  return {
    calls,
    get pgAvailable() { return pgAvailable; },
    shortLinks: {
      async getBySlug(slug) {
        calls.lookups.push(slug);
        if (failLookup) throw new Error('synthetic lookup failure');
        return links.find((l) => l.slug === slug) || null;
      },
      async recordHit(id) {
        calls.hits.push(id);
        if (failHit) throw new Error('synthetic hit-count failure');
      },
    },
  };
}

const quietLogger = { error() {}, warn() {}, info() {} };

// Mirrors server.js's assembly order.
function buildApp(dal, logger = quietLogger) {
  const app = express();

  // A stand-in for the real routes registered above the catch-all.
  app.get('/admin', (req, res) => res.status(200).send('ADMIN PANEL'));
  app.get('/myspace', (req, res) => res.status(200).send('MYSPACE'));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // The real handler, mounted where server.js mounts it.
  app.get('/:slug', shortLinks.createRedirectHandler({ dal, logger }));

  // Mirrors the real 404 handler, including its extname branch.
  app.use((req, res) => {
    if (path.extname(req.path)) return res.status(404).end();
    res.status(404).send('NOT FOUND PAGE');
  });

  return app;
}

function get(port, path_) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: path_, method: 'GET' },
      (res) => {
        let body = '';
        res.on('data', (d) => { body += d; });
        res.on('end', () => resolve({
          status: res.statusCode,
          location: res.headers.location,
          cacheControl: res.headers['cache-control'],
          body,
        }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function withServer(dal, logger, fn) {
  const server = await new Promise((resolve) => {
    const s = buildApp(dal, logger).listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    return await fn(server.address().port);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

const LINKS = [
  { id: 1, slug: 'go', target_url: 'https://example.com/destination', enabled: true },
  { id: 2, slug: 'off', target_url: 'https://example.com/disabled', enabled: false },
];

async function main() {
  console.log('\n=== SHORT LINK REDIRECT SAFETY ===\n');

  // 1. THE HAPPY PATH -- and it is 302, not 301.
  console.log('1. a live short link redirects');
  await withServer(makeDal({ links: LINKS }), quietLogger, async (port) => {
    const res = await get(port, '/go');

    // --- 302 IS LOAD-BEARING AND MUST NOT BE "OPTIMISED" TO 301. ---
    // A 301 is cached by browsers that cannot be reached to invalidate it, so
    // editing or deleting a link would silently keep working for everyone who
    // had already followed it. The edit and delete features would not actually
    // work. This assertion is the thing standing between that and production.
    ok(res.status === 302, 'status is 302', `got ${res.status}`);
    ok(res.status !== 301, 'status is NOT 301 (a 301 would make edit/delete silently inert)');
    ok(res.location === 'https://example.com/destination',
      'Location is the stored target', `got ${res.location}`);
    ok(/no-store/.test(res.cacheControl || ''),
      'Cache-Control is no-store', `got ${res.cacheControl}`);
  });

  // 2. MISSES. Every one of them must be a 404, and must NOT be a 200.
  //
  // This is the soft-404 regression net. The original bug answered 200 with the
  // full homepage for every unmatched extensionless path.
  console.log('\n2. misses land on the 404 handler, never a 200');
  await withServer(makeDal({ links: LINKS }), quietLogger, async (port) => {
    const cases = [
      ['/nosuchlink', 'unknown slug'],
      ['/off', 'disabled link'],
      ['/my.link', 'dotted slug never matches the charset'],
      ['/-bad', 'leading hyphen'],
      ['/' + 'a'.repeat(65), 'over-length slug'],
    ];
    for (const [p, why] of cases) {
      const res = await get(port, p);
      ok(res.status === 404, `404 for ${p} (${why})`, `got ${res.status}`);
      ok(res.status !== 200, `NOT 200 for ${p}`, 'a 200 here is the soft-404 bug');
    }
  });

  // 3. RESERVED PATHS ARE NOT SHADOWED.
  //
  // The single worst outcome this feature could produce. /admin must still be
  // the admin panel even when a short link claims to be called "admin".
  console.log('\n3. the catch-all does not shadow real routes');
  const shadowDal = makeDal({
    links: [
      ...LINKS,
      // A hostile row. It should never have been creatable -- the create route
      // rejects reserved slugs -- but if one existed the redirect must still
      // refuse to act on it.
      { id: 3, slug: 'admin', target_url: 'https://evil.example/pwn', enabled: true },
    ],
  });
  await withServer(shadowDal, quietLogger, async (port) => {
    const admin = await get(port, '/admin');
    ok(admin.status === 200 && admin.body === 'ADMIN PANEL',
      '/admin still reaches the real admin route',
      `got ${admin.status} ${JSON.stringify(admin.body)}`);
    ok(admin.status !== 302, '/admin is NOT redirected by a short link');

    const myspace = await get(port, '/myspace');
    ok(myspace.status === 200 && myspace.body === 'MYSPACE',
      '/myspace still reaches its real route');

    const api = await get(port, '/api/anything');
    ok(api.status === 404, '/api/* still answered by the API guard, not the slug route');
  });

  // Even reached directly, a reserved slug must fall through rather than
  // redirect. The lookup must not even be attempted.
  const reservedDal = makeDal({ links: [{ id: 9, slug: 'css', target_url: 'https://evil.example', enabled: true }] });
  await withServer(reservedDal, quietLogger, async (port) => {
    const res = await get(port, '/css');
    ok(res.status === 404, 'a reserved slug with a real row still 404s', `got ${res.status}`);
    ok(reservedDal.calls.lookups.length === 0,
      'reserved slugs are rejected before the store is consulted',
      `store saw ${JSON.stringify(reservedDal.calls.lookups)}`);
  });

  // 4. THE STORE FAILING MUST NOT BREAK ANYTHING.
  console.log('\n4. store failures degrade to 404, never 500, never the homepage');

  const downDal = makeDal({ pgAvailable: false, links: LINKS });
  await withServer(downDal, quietLogger, async (port) => {
    const res = await get(port, '/go');
    ok(res.status === 404, 'pg unavailable yields 404', `got ${res.status}`);
    ok(res.status !== 500, 'pg unavailable is NOT a 500');
    ok(downDal.calls.lookups.length === 0, 'no lookup attempted when the store is down');
  });

  const throwDal = makeDal({ links: LINKS, failLookup: true });
  await withServer(throwDal, quietLogger, async (port) => {
    const res = await get(port, '/go');
    ok(res.status === 404, 'a throwing lookup yields 404', `got ${res.status}`);
    ok(res.status !== 500, 'a throwing lookup is NOT a 500');
  });

  // --- THE BEST-EFFORT CONTRACT. ---
  // A failing hit-count write must not reach the visitor. This is the assertion
  // that stops a shortener from becoming a self-inflicted outage because its
  // analytics write broke.
  const hitFailDal = makeDal({ links: LINKS, failHit: true });
  await withServer(hitFailDal, quietLogger, async (port) => {
    const res = await get(port, '/go');
    ok(res.status === 302, 'a FAILING hit-count write still redirects', `got ${res.status}`);
    ok(res.location === 'https://example.com/destination',
      'the failing counter did not corrupt the destination');
    ok(hitFailDal.calls.hits.length === 1, 'the hit write was actually attempted',
      'zero attempts would make the assertion above vacuous');
  });

  // The counter fires on a real redirect and ONLY on a real redirect.
  const countDal = makeDal({ links: LINKS });
  await withServer(countDal, quietLogger, async (port) => {
    await get(port, '/go');
    await get(port, '/nosuchlink');
    await get(port, '/off');
    await get(port, '/admin');
    ok(countDal.calls.hits.length === 1,
      'exactly one hit recorded across one redirect and three misses',
      `recorded ${JSON.stringify(countDal.calls.hits)}`);
    ok(countDal.calls.hits[0] === 1, 'the hit was recorded against the right link id');
  });

  // 5. SOURCE-LEVEL: the REAL app mounts this last.
  //
  // The harness above proves the handler behaves. It cannot prove server.js
  // mounts it in the right place, and a correct handler in the wrong position is
  // still a site-wide outage.
  console.log('\n5. server.js mounts the catch-all last');
  const serverSrc = fs.readFileSync(SERVER_PATH, 'utf8');

  const mountRe = /^\s*app\.get\('\/:slug'/m;
  ok(mountRe.test(serverSrc), 'server.js registers app.get(\'/:slug\')',
    'if this is absent every assertion below is vacuous');

  const lines = serverSrc.split('\n');
  const slugLine = lines.findIndex((l) => /^\s*app\.get\('\/:slug'/.test(l));
  const notFoundLine = lines.findIndex((l) => /^\s*app\.use\(\(req, res\) => \{/.test(l));

  ok(slugLine !== -1, `found the /:slug mount (line ${slugLine + 1})`);
  ok(notFoundLine !== -1, `found the final 404 handler (line ${notFoundLine + 1})`);
  ok(slugLine !== -1 && notFoundLine !== -1 && slugLine < notFoundLine,
    'the /:slug mount is BEFORE the 404 handler',
    'mounted after it, the route would be unreachable and every short link would 404');

  // Nothing that answers a request may be registered between the catch-all and
  // the 404 handler, and nothing routable may follow it.
  const registrationRe = /^\s*app\.(get|post|put|delete|patch|use)\(/;
  const after = [];
  for (let i = slugLine + 1; i < lines.length; i++) {
    if (registrationRe.test(lines[i])) after.push({ n: i + 1, text: lines[i].trim() });
  }
  ok(after.length > 0, `found ${after.length} registration(s) after the catch-all`,
    'zero would make the check below vacuous -- the 404 handler must be among them');

  // The only things permitted after it are the 404 handler and the two error
  // handlers. Anything else is a real route the catch-all is now shadowing.
  const allowedAfter = /app\.use\(\(req, res\) => \{|app\.use\(logger\.expressErrorHandler\(\)\)|app\.use\(\(err, req, res, next\) => \{/;
  const offenders = after.filter((r) => !allowedAfter.test(r.text));
  ok(offenders.length === 0,
    'no real route is registered after the catch-all',
    offenders.map((o) => `line ${o.n}: ${o.text}`).join('\n      '));

  // 6. 302 IS PINNED IN THE SOURCE TOO.
  console.log('\n6. the redirect status is pinned against a well-meaning "fix"');
  const libSrc = fs.readFileSync(LIB_PATH, 'utf8');
  ok(/res\.redirect\(302,/.test(libSrc), 'lib/shortLinks.js redirects with an explicit 302');
  ok(!/res\.redirect\(301,/.test(libSrc), 'lib/shortLinks.js never redirects with 301');
  ok(/canonicalHost/.test(libSrc),
    'the 302 carries a comment naming canonicalHost.js',
    'without it a reviewer sees an inconsistency with the repo convention and "fixes" it');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('HARNESS FAILURE:', err);
  process.exit(1);
});
