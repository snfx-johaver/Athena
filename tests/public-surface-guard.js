'use strict';

// THE PUBLIC SURFACE GUARD
//
// The guard used to be wired at one call site. That is the same shape as the
// defect it replaced, one level out: the old test watched one handler body, and
// the fix guarded one handler's payload. It could not be fooled by HOW a value
// arrived -- the point of it -- but it was still bypassed by WHICH route
// answered.
//
// These checks are behavioural. They stand up a real Express app, install the
// REAL middleware from lib/, and drive it over real HTTP, because the property
// under test is "what reaches an anonymous client", and that is a property of
// the response rather than of the source that produced it.
//
// The source-level section at the bottom asserts one thing the HTTP section
// cannot: that no unauthenticated /api route exits by a path the middleware
// cannot see.

const assert = require('assert');
const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');

const root = path.join(__dirname, '..');
const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

const {
  guardPublicPayload,
  scrubPrivateHosts,
  publicPayloadMiddleware,
} = require(path.join(root, 'lib/publicPayloadGuard.js'));

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.message}`);
  }
}

const quiet = () => {};

// ---------------------------------------------------------------------------
// A real app, the real middleware, real HTTP.
// ---------------------------------------------------------------------------

const LAN = 'http://192.168.1.5:10000';

function buildApp() {
  const app = express();
  // `authed` is driven by a header purely so a single app can serve both sides
  // of the comparison. The production predicate is req.session.authenticated;
  // substituting it here keeps EVERY other variable identical between the two
  // requests, which is the whole point of the comparison.
  app.use('/api', publicPayloadMiddleware({
    isAuthenticated: (req) => req.headers['x-test-authed'] === '1',
    warn: quiet,
  }));
  app.get('/api/plain', (req, res) => res.json({ url: LAN, keep: 'ok' }));
  app.get('/api/sent', (req, res) => res.send({ url: LAN, keep: 'ok' }));
  app.get('/api/dated', (req, res) =>
    res.json({ when: new Date('2026-01-02T03:04:05Z'), buf: Buffer.from('hi') }));
  app.get('/api/nested', (req, res) =>
    res.json({ links: [{ url: LAN }, { url: 'https://snfx.nl' }] }));
  app.get('/api/status', (req, res) => res.status(401).json({ error: 'unauthorised' }));
  return app;
}

function get(port, path_, authed) {
  return new Promise((resolve, reject) => {
    const headers = authed ? { 'x-test-authed': '1' } : {};
    const req = http.request({ host: '127.0.0.1', port, path: path_, headers }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  const server = await new Promise((resolve) => {
    const s = buildApp().listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;

  const anonPlain = await get(port, '/api/plain', false);
  const authPlain = await get(port, '/api/plain', true);
  const anonSent = await get(port, '/api/sent', false);
  const anonDated = await get(port, '/api/dated', false);
  const authDated = await get(port, '/api/dated', true);
  const anonNested = await get(port, '/api/nested', false);
  const anonStatus = await get(port, '/api/status', false);

  check('an anonymous response has the private address removed', () => {
    assert.strictEqual(anonPlain.status, 200);
    assert.deepStrictEqual(JSON.parse(anonPlain.body), { url: '', keep: 'ok' });
  });

  // The non-vacuity partner: without this, a middleware that blanked EVERY
  // response would satisfy the check above and look like a working guard.
  check('an authenticated response is untouched -- the guard discriminates', () => {
    assert.deepStrictEqual(JSON.parse(authPlain.body), { url: LAN, keep: 'ok' });
  });

  check('res.send(object) is covered too, because it delegates to res.json', () => {
    assert.deepStrictEqual(JSON.parse(anonSent.body), { url: '', keep: 'ok' });
  });

  // REGRESSION. A Date is typeof 'object' with no own keys, so the recursive
  // walk rebuilt it as {} and every timestamp in every anonymous response would
  // have been silently destroyed. Unreachable while the guard ran on one
  // hand-built payload of literals; reachable the moment it covered every route.
  check('A DATE SURVIVES as the ISO string res.json would have sent', () => {
    const out = JSON.parse(anonDated.body);
    assert.strictEqual(out.when, '2026-01-02T03:04:05.000Z',
      'the guard corrupted a Date -- it must scrub what toJSON() produces, not ' +
      'walk the object that produces it');
  });

  check('a Buffer keeps its shape through the guard', () => {
    const out = JSON.parse(anonDated.body);
    assert.deepStrictEqual(out.buf, { type: 'Buffer', data: [104, 105] });
  });

  // Proves the two paths agree, so the Date check above is a claim about the
  // guard and not about this particular app's serialisation.
  check('the anonymous and authenticated renderings of a Date are identical', () => {
    assert.strictEqual(anonDated.body, authDated.body);
  });

  check('scrubbing reaches inside arrays and leaves clean siblings alone', () => {
    assert.deepStrictEqual(JSON.parse(anonNested.body),
      { links: [{ url: '' }, { url: 'https://snfx.nl' }] });
  });

  check('the status code is preserved -- the guard replaces the body, not the response', () => {
    assert.strictEqual(anonStatus.status, 401);
    assert.deepStrictEqual(JSON.parse(anonStatus.body), { error: 'unauthorised' });
  });

  check('MUST-FAIL CONTROL: an unguarded app of the same shape DOES leak', () => {
    // If this app also came back clean, every check above would be evidence
    // about the fixtures rather than about the middleware.
    const bare = express();
    bare.get('/api/plain', (req, res) => res.json({ url: LAN, keep: 'ok' }));
    return new Promise((resolve, reject) => {
      const s = bare.listen(0, '127.0.0.1', async () => {
        try {
          const r = await get(s.address().port, '/api/plain', false);
          assert.strictEqual(JSON.parse(r.body).url, LAN,
            'the fixture does not leak even without the guard, so the suite proves nothing');
          resolve();
        } catch (e) { reject(e); } finally { s.close(); }
      });
    });
  });

  server.close();
}

// ---------------------------------------------------------------------------
// One mechanism, and it is mounted where it can see everything.
// ---------------------------------------------------------------------------

check('the middleware is mounted on /api', () => {
  assert.ok(/app\.use\('\/api',\s*publicPayloadMiddleware\(\)\)/.test(serverJs),
    'the public payload middleware is no longer mounted, so nothing scrubs ' +
    'anonymous API responses');
});

check('the mount precedes EVERY /api route, or the later ones are unguarded', () => {
  const mount = serverJs.indexOf("app.use('/api', publicPayloadMiddleware())");
  assert.ok(mount > -1, 'mount not found');
  const routes = [...serverJs.matchAll(/app\.(?:get|post|put|patch|delete)\(\s*'\/api/g)];
  assert.ok(routes.length > 40, `expected the full /api surface, found ${routes.length}`);
  const early = routes.filter((m) => m.index < mount);
  assert.strictEqual(early.length, 0,
    `${early.length} /api route(s) are registered above the guard mount and are ` +
    'therefore silently unguarded');
});

check('MUST-FAIL CONTROL: the ordering check can actually see an early route', () => {
  // The check above passes trivially if the route pattern matches nothing. Move
  // the mount to the end and it must report every route as early.
  const mounted = "app.use('/api', publicPayloadMiddleware())";
  const moved = serverJs.replace(mounted, '') + '\n' + mounted + ';\n';
  const mount = moved.indexOf(mounted);
  const routes = [...moved.matchAll(/app\.(?:get|post|put|patch|delete)\(\s*'\/api/g)];
  const early = routes.filter((m) => m.index < mount);
  assert.ok(early.length > 40,
    'with the mount moved to the end, every route should read as early -- it ' +
    'does not, so the ordering check is not measuring what it claims');
});

check('ONE MECHANISM: the per-route wrap is gone', () => {
  assert.ok(!/res\.json\(guardPublicPayload\(/.test(serverJs),
    'a route still wraps its own payload. Two mechanisms guarding the same ' +
    'bytes make the origin of a real warning ambiguous at the one moment it ' +
    'must not be.');
});

// ---------------------------------------------------------------------------
// THE INVARIANT THE HTTP CHECKS CANNOT SEE.
//
// The middleware patches res.json. Ten res.write and two res.sendFile calls
// exit by another path, and they cluster in exactly the two routes that proxy
// LAN-addressed upstreams (/api/ai/chat, /api/ai/tts). Both are behind
// requireAuth today, so the guard's class is intact -- but that is a fact about
// which routes happen to stream, not a property of the design. An anonymous SSE
// route would bypass the guard silently, and the pattern is established twice
// in this file already.
//
// So: assert it. Red on the first unauthenticated streaming route, at which
// point the author scrubs it or records why it is exempt.
// ---------------------------------------------------------------------------

// ATTRIBUTION MUST SEE EVERY REGISTRATION, NOT JUST THE ONES IT CARES ABOUT.
//
// The first version of this scan matched only `app.<method>('/api...` and
// attributed each streaming exit to the nearest preceding match. It reported
// `GET /api/version (res.sendFile)` -- a route whose body is three lines of
// res.json. The real owner was the SPA fallback further down, but that
// registration is not an /api route, so the filtered scan could not see it and
// ownership never reset.
//
// Filtering the population you scan destroys your ability to see where one
// member ends and the next begins. The filter belongs on the RESULT, not on the
// scan: match every registration, attribute, then keep the /api ones.
// The registration's path is optional: `app.use((req, res, next) => {...})` is
// the SPA fallback and it owns everything after it. Requiring a quoted first
// argument was the second version of this bug -- the scan saw the /api 404
// handler at the line above and stopped there, so the fallback's res.sendFile
// was still attributed to an /api mount. Any registration resets ownership,
// whether or not it names a path.
const ANY_ROUTE_RE = /app\.(get|post|put|patch|delete|use)\(\s*(?:'([^']*)')?([^\n]*)/g;

function routeTableFrom(src) {
  return [...src.matchAll(ANY_ROUTE_RE)].map((m) => ({
    method: m[1],
    // A path-less mount applies to every request, so it is never the owner of an
    // /api-specific obligation. Recording it as '/' keeps it in the table as a
    // boundary without letting it be reported as an offender.
    path: m[2] || '/',
    header: m[3] || '',
    index: m.index,
  }));
}

function ownerOf(table, index) {
  let found = null;
  for (const r of table) {
    if (r.index <= index) found = r; else break;
  }
  return found;
}

const routeTable = routeTableFrom(serverJs);

// res.end() with no argument sends no body and cannot leak, so including it
// would make the invariant permanently red against twelve harmless calls -- and
// a permanently-red gate gets relaxed, permanently. res.end(data) is a raw
// write and is included. The lookahead is what separates them.
const STREAMING_EXIT_RE = /\bres\.(write|sendFile)\(|\bres\.(end)\((?=\s*[^)\s])/g;

function unguardedStreamingRoutes(src) {
  const table = routeTableFrom(src);
  const offenders = [];
  for (const m of src.matchAll(STREAMING_EXIT_RE)) {
    const exit = m[1] || m[2];
    const r = ownerOf(table, m.index);
    if (!r) continue;
    if (!r.path.startsWith('/api')) continue;
    if (/requireAuth/.test(r.header)) continue;
    offenders.push(`${r.method.toUpperCase()} ${r.path} (res.${exit})`);
  }
  return [...new Set(offenders)];
}

check('every unauthenticated /api route exits via res.json', () => {
  const offenders = unguardedStreamingRoutes(serverJs);
  assert.deepStrictEqual(offenders, [],
    'These /api routes stream their response and are NOT behind requireAuth, so ' +
    'the public payload guard -- which patches res.json -- never sees their ' +
    'bytes:\n        ' + offenders.join('\n        ') +
    '\n        Either scrub the stream at its source or move the route behind ' +
    'auth. Do not delete this check.');
});

check('...and that check is not vacuous: streaming exits DO exist to be found', () => {
  const exits = [...serverJs.matchAll(STREAMING_EXIT_RE)];
  assert.ok(exits.length >= 5,
    `only ${exits.length} streaming exits found -- if the pattern has stopped ` +
    'matching, the invariant above is green because it inspects nothing');
  const owned = exits
    .map((m) => ownerOf(routeTable, m.index))
    .filter((r) => r && r.path.startsWith('/api'));
  assert.ok(owned.length >= 5,
    `streaming exits were found but only ${owned.length} attributed to an /api ` +
    'route, so the attribution step is broken and the invariant cannot fire');
});

check('the attribution resets at a NON-/api route, or it over-reports', () => {
  // The exact defect the first version of this scan had. The SPA fallback's
  // res.sendFile must belong to the fallback, not to whichever /api route
  // happens to precede it.
  const spa = serverJs.indexOf("res.sendFile(path.join(__dirname, 'public', 'index.html'))");
  assert.ok(spa > -1, 'the SPA fallback has moved -- this check needs re-aiming');
  const owner = ownerOf(routeTable, spa);
  assert.ok(owner && !owner.path.startsWith('/api'),
    `the SPA fallback's res.sendFile is attributed to ${owner && owner.path}, ` +
    'which is an /api route. The scan is skipping non-/api registrations again.');
});

check('MUST-FAIL CONTROL: an anonymous streaming route is detected', () => {
  const mutated = serverJs.replace(
    /app\.post\(\s*'\/api\/ai\/tts',\s*aiLimiter,\s*requireAuth,/,
    "app.post('/api/ai/tts', aiLimiter,"
  );
  assert.notStrictEqual(mutated, serverJs,
    'the mutation did not apply -- the /api/ai/tts signature has changed, so ' +
    'this control is not exercising anything');
  const offenders = unguardedStreamingRoutes(mutated);
  assert.ok(offenders.some((o) => o.includes('/api/ai/tts')),
    'dropping requireAuth from a streaming route was not detected, so the ' +
    'invariant would not fire on the case it exists for. Found: ' +
    JSON.stringify(offenders));
});

// ---------------------------------------------------------------------------
// The corruption class, asserted directly on the scrubber.
// ---------------------------------------------------------------------------

check('MUST-FAIL CONTROL: a bodied res.end on an open route is detected', () => {
  // The lookahead that spares the twelve bodyless res.end() calls must not also
  // spare a real one. Inject a bodied res.end into an unauthenticated route.
  const anchor = "app.get('/api/version', (req, res) => {";
  assert.ok(serverJs.includes(anchor), 'the /api/version signature has changed');
  const mutated = serverJs.replace(anchor, anchor + "\n  res.end('http://192.168.1.5');");
  const offenders = unguardedStreamingRoutes(mutated);
  assert.ok(offenders.some((o) => o.includes('/api/version') && o.includes('res.end')),
    'a bodied res.end on an open route was not detected, so the lookahead that ' +
    'excludes bodyless res.end() is excluding too much. Found: ' +
    JSON.stringify(offenders));
});

check('...and a BODYLESS res.end on the same route is still ignored', () => {
  // The other half. Without it, the check above would pass just as well if the
  // lookahead were deleted and all twelve harmless calls turned the gate red.
  const anchor = "app.get('/api/version', (req, res) => {";
  const mutated = serverJs.replace(anchor, anchor + '\n  res.end();');
  assert.deepStrictEqual(unguardedStreamingRoutes(mutated), [],
    'a bodyless res.end() was reported as a leak vector -- the invariant would ' +
    'be red on arrival against twelve existing harmless calls, and a ' +
    'permanently-red gate gets relaxed permanently');
});

check('the scrubber preserves anything with a toJSON, at depth', () => {
  const out = scrubPrivateHosts({ a: { when: new Date('2026-05-06T07:08:09Z') } }).value;
  assert.strictEqual(out.a.when, '2026-05-06T07:08:09.000Z');
});

check('a toJSON that RETURNS a private host is still scrubbed', () => {
  // This is why the fix delegates to toJSON rather than skipping non-plain
  // objects: skipping would have shipped this.
  class Upstream { toJSON() { return { url: 'http://192.168.1.5:10000' }; } }
  const out = guardPublicPayload({ up: new Upstream() }, 't', quiet);
  assert.deepStrictEqual(out.up, { url: '' });
});

check('a throwing toJSON does not take the guard down', () => {
  const bomb = { toJSON() { throw new Error('boom'); } };
  const out = guardPublicPayload({ bomb, url: 'http://192.168.1.5' }, 't', quiet);
  assert.strictEqual(out.url, '', 'the rest of the payload must still be scrubbed');
  assert.strictEqual(out.bomb, bomb, 'the unserialisable value is passed through untouched');
});

main().then(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}).catch((err) => {
  console.error(err);
  process.exit(1);
});