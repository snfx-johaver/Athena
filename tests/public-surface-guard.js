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

  // --- HAZARDS THAT ONLY EXIST AT THE WIDENED SCOPE -------------------------
  // One hand-built payload of literals cannot be circular and cannot carry a
  // __proto__ key. Fifty-six arbitrary handlers can. These are the same class
  // as the Date defect above: the guard did not change, its blast radius did.

  check('a circular payload does not make the guard the thing that throws', () => {
    const circ = { a: 1 };
    circ.self = circ;
    // Call the guard ALONE. Composed with a serialiser, the serialiser's own
    // failure on the same input reads as the guard's.
    assert.doesNotThrow(() => scrubPrivateHosts(circ));
    const arr = [];
    arr.push(arr);
    assert.doesNotThrow(() => scrubPrivateHosts(arr));
  });

  check('control: express DOES throw on that input, and still can after the guard', () => {
    const circ = { a: 1 };
    circ.self = circ;
    assert.throws(() => JSON.stringify(circ), /circular/i,
      'if this stops throwing the check above is vacuous');
    // The cycle must survive into the output, or express loses the ability to
    // name the fault and the response 500s with nothing to read.
    assert.throws(() => JSON.stringify(scrubPrivateHosts(circ).value), /circular/i);
  });

  check('a repeated reference is not a cycle and is not dropped', () => {
    // The reason the detector tracks ancestors rather than everything visited.
    // { a: shared, b: shared } serialises twice under express; a visited-set
    // would silently drop the second copy and report success.
    const shared = { n: 1 };
    const out = scrubPrivateHosts({ a: shared, b: shared }).value;
    assert.deepStrictEqual(out, { a: { n: 1 }, b: { n: 1 } });
  });

  check('a leak reached by a repeated reference is scrubbed at every position', () => {
    const bad = { url: LAN };
    const res = scrubPrivateHosts({ p: bad, q: bad });
    assert.deepStrictEqual(res.value, { p: { url: '' }, q: { url: '' } });
    assert.strictEqual(res.removed.length, 2, 'both positions must be reported');
  });

  check('a __proto__ key is dropped AND logged, not silently absorbed', () => {
    const res = scrubPrivateHosts(JSON.parse('{"__proto__":{"polluted":"y"},"ok":1}'));
    assert.deepStrictEqual(res.value, { ok: 1 });
    assert.deepStrictEqual(res.removed, ['__proto__ (key)'],
      'dropping it is the right outcome, but an unlogged drop is the silent ' +
      'repair this module argues against');
    assert.strictEqual({}.polluted, undefined);
    const nested = scrubPrivateHosts({ a: JSON.parse('{"__proto__":{"x":1},"k":2}') });
    assert.deepStrictEqual(nested.removed, ['a.__proto__ (key)']);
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

// THE AUTH ORACLE IS SOURCE TEXT, WHICH IS THE ARTEFACT CLASS THIS WHOLE PR
// REPLACED. The thing that decides whether a route is authenticated is the
// middleware chain; the header text only claims to. Two realistic ways the
// claim and the fact diverge, and both make this check GREEN WHILE WRONG:
//
//   app.get('/api/feed', ...)   // requireAuth intentionally omitted: public
//   app.get('/api/feed', requireAuthOptional, ...)
//
// The first is the dangerous one, because it is what a careful author writes
// when deliberately making an endpoint anonymous -- the comment explaining the
// decision silences the check that exists to catch it, and the more thoughtful
// the author the more likely they defeat it. Comments are stripped and the name
// is matched on word boundaries, so neither survives.
//
// KNOWN CEILING, declared rather than left to be discovered: the real oracle is
// the router stack at runtime (`layer.handle.name`), which no comment can fool.
// The blocker is NOT that server.js calls listen() -- that reads like a one-line
// `if (require.main === module)` fix, and someone will reach for it. The blocker
// is that server.js has NO module.exports at all: after guarding the listen
// there is still no app, no router, nothing to enumerate. The refactor is
// "extract app construction into a module", on a 3,500-line file, to improve a
// test oracle. (The listen is secondary and also real: it sits inside a .then()
// initiated at module scope, so requiring the file starts a listener anyway.)
const stripComments = (s) => s.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

function isAuthGuarded(header) {
  return /\brequireAuth\b/.test(stripComments(header));
}

function unguardedStreamingRoutes(src) {
  const table = routeTableFrom(src);
  const offenders = [];
  for (const m of src.matchAll(STREAMING_EXIT_RE)) {
    const exit = m[1] || m[2];
    const r = ownerOf(table, m.index);
    if (!r) continue;
    if (!r.path.startsWith('/api')) continue;
    // A route whose middleware chain wraps onto later lines is not captured by
    // the single-line header and reads as unauthenticated. That is a FALSE RED,
    // and it is deliberate: it does not occur in this codebase today, and it
    // fails loudly, so someone investigates rather than ships. Do not "fix" it
    // by loosening the predicate -- the asymmetry is the point. Widening the
    // route pattern to span lines was tried and reintroduced the SPA-fallback
    // misattribution that the ANY_ROUTE_RE comment above documents.
    if (isAuthGuarded(r.header)) continue;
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

// The three controls above prove that REMOVING requireAuth is detected. None of
// them proves that FAKING it fails -- and a source-text oracle is fooled by a
// claim, not by an absence. These synthesize the two realistic divergences.

check('MUST-FAIL CONTROL: requireAuth named only in a COMMENT does not count', () => {
  const mutated = serverJs +
    "\napp.get('/api/public-feed', (req, res) => { // requireAuth intentionally " +
    "omitted: public feed\n  res.write('data: x\\n\\n');\n});\n";
  const offenders = unguardedStreamingRoutes(mutated);
  assert.ok(offenders.some((o) => o.includes('/api/public-feed')),
    'a comment explaining why a route is deliberately anonymous silenced the ' +
    'check that exists to catch deliberately anonymous routes. Found: ' +
    JSON.stringify(offenders));
});

check('MUST-FAIL CONTROL: requireAuthOptional is not requireAuth', () => {
  assert.ok(!isAuthGuarded('requireAuthOptional,'),
    'the word boundary is what separates these two; verified on the string ' +
    'rather than assumed from the pattern');
  const mutated = serverJs +
    "\napp.get('/api/soft-feed', requireAuthOptional, (req, res) => {\n" +
    "  res.write('data: x\\n\\n');\n});\n";
  assert.ok(unguardedStreamingRoutes(mutated).some((o) => o.includes('/api/soft-feed')),
    'a middleware whose name merely starts with requireAuth was treated as ' +
    'requiring auth');
});

check('...and neither control moved the real baseline', () => {
  // This is what caught a wider fix that handled every new case and silently
  // reintroduced the SPA-fallback misattribution. A fix is only correct if the
  // unmutated source still reports nothing.
  assert.deepStrictEqual(unguardedStreamingRoutes(serverJs), []);
  assert.ok(isAuthGuarded('aiLimiter, requireAuth,'),
    'and the predicate still recognises a real chain -- otherwise the two ' +
    'controls above pass because NOTHING is ever considered authenticated');
});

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

// ---------------------------------------------------------------------------
// WHICH LAYER PROTECTS WHICH CARRIER
//
// Two reviewers got this wrong in opposite directions within one exchange, so
// it is pinned here rather than described in a report nobody executes.
//
// `content.json` reaches anonymous callers through TWO different filters, and
// each is blind to the other's carrier:
//
//   publicContentView   drops authOnly sections, then strips `links` off every
//                       survivor. It assigns `view.sections` and NOTHING else.
//   the guard           scrubs private hosts out of every string at any depth.
//
// So `links` are protected by the view and free text -- `hero.*`, `section.body`
// -- is protected by the guard ALONE. The first reviewer concluded the guard was
// decorative for this endpoint because the view already handled the links; the
// second concluded the scrub path was structurally unreachable for the same
// reason. Both stopped at the first mechanism that explained the observation.
// `hero` is not a section and `body` is not `links`.
//
// HAZARD, pinned by the last check and deliberately not changed: the guard
// blanks the WHOLE FIELD, not the matched substring. For a url field that keeps
// the label and drops the address. For a blog body it drops the post -- and it
// drops it only for anonymous readers, so an author previewing while logged in
// sees the paragraph they just lost. Currently latent: production has 10 posts,
// 0 with an empty text field, 0 private hosts. It fires the first time anyone
// writes "the NAS is at 192.168.1.5" in prose on a site about a homelab.

const viewSrc = serverJs.match(/function publicContentView\([\s\S]*?\n\}/);

check('publicContentView was located, so the checks below are not vacuous', () => {
  assert.ok(viewSrc !== null, 'the source-level extraction must succeed');
});

check('publicContentView assigns view.sections and nothing else', () => {
  const targets = viewSrc[0].split('\n')
    .map(l => (l.match(/^\s*(view\.[A-Za-z0-9_.]+)\s*=/) || [])[1])
    .filter(Boolean);
  assert.ok(targets.length > 0,
    'no assignment was found at all -- the parser is broken, not the code');
  assert.deepStrictEqual([...new Set(targets)], ['view.sections'],
    'if this grows a target, the carrier analysis above is stale');
});

check('free text survives publicContentView, so the guard is its only filter', () => {
  // eslint-disable-next-line no-new-func
  const publicContentView = new Function(`${viewSrc[0]}; return publicContentView;`)();
  const doc = {
    hero: { title: 'Reach me at http://192.168.1.5:8080 anytime' },
    sections: [
      { id: 'about', authOnly: false, body: 'The NAS lives at http://192.168.1.2:8002 and is fine.' },
      // This one carries BOTH. The strip returns early for a section with no
      // `links`, so a fixture whose prose never meets the destructure cannot
      // detect `body` being added to it -- found by mutation, not by review.
      {
        id: 'infra', authOnly: false,
        body: 'Everything runs on the box in the hallway.',
        links: [{ name: 'Unraid', url: 'http://192.168.1.9' }],
      },
    ],
  };
  const viewed = publicContentView(doc);
  const infraOut = viewed.sections.find(s => s.id === 'infra');

  assert.strictEqual(viewed.hero.title, doc.hero.title,
    'hero is not a section, so no filter in the view touches it');
  assert.strictEqual(viewed.sections.find(s => s.id === 'about').body, doc.sections[0].body,
    'body is not links, so the strip leaves it alone');
  assert.strictEqual(infraOut.body, doc.sections[1].body,
    'and it survives on a section that DOES go through the destructure');
  assert.ok(!('links' in infraOut),
    'links ARE stripped -- otherwise this test proves nothing about the division');
  assert.strictEqual((JSON.stringify(viewed).match(/192\.168\.1\.\d+/g) || []).length, 2,
    'both free-text addresses reach the guard un-filtered');
});

check('the guard scrubs the carriers the view cannot see', () => {
  const viewed = {
    hero: { title: 'Reach me at http://192.168.1.5:8080 anytime' },
    sections: [{ id: 'about', body: 'The NAS lives at http://192.168.1.2:8002 and is fine.' }],
  };
  const out = guardPublicPayload(viewed, 'carriers', quiet);
  assert.strictEqual((JSON.stringify(out).match(/192\.168\.1\.\d+/g) || []).length, 0,
    'the scrub path fires on /api/content -- it is unexercised by the current '
    + 'data, not unreachable by construction');
});

check('MUST-PASS: public hostnames in prose survive the guard byte-identical', () => {
  // Without this the check above passes for a guard that blanks all prose.
  const prose = 'Mirrors live at https://nas.snfx.nl and https://ai.o2cloud.nl today.';
  const out = guardPublicPayload({ hero: { title: prose } }, 'carriers', quiet);
  assert.strictEqual(out.hero.title, prose,
    'a guard that empties every string would pass every other check here');
});

check('the guard blanks the whole field, not the matched address', () => {
  // Pinning the hazard, not endorsing it. Changing this changes scrub semantics
  // on all /api routes at once, so it is a decision for daylight and not a
  // drive-by: the safe direction (drop everything) is also the destructive one.
  const sentence = 'The NAS lives at http://192.168.1.2:8002 and is fine.';
  const out = guardPublicPayload({ hero: { title: sentence } }, 'carriers', quiet);
  assert.strictEqual(out.hero.title, '',
    '51 characters of author prose are discarded to remove 23 of address');
});

check('scrubPrivateHosts returns a wrapper, and its arity is a trap', () => {
  // A shape control that compared Object.keys(...).length against a
  // {hero, sections} document passed here by coincidence: two disjoint key sets
  // with the same arity. Asserting the names makes the next such control fail.
  const wrapped = scrubPrivateHosts({ hero: {}, sections: [] });
  assert.deepStrictEqual(Object.keys(wrapped).sort(), ['removed', 'value'],
    'callers must unwrap .value -- measuring the wrapper measures the wrong object');
  assert.strictEqual(Object.keys(wrapped).length, 2,
    'and its arity equals that of the document, which is why arity proved nothing');
});


main().then(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}).catch((err) => {
  console.error(err);
  process.exit(1);
});