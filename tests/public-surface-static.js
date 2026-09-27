'use strict';

// THE ANONYMOUS *STATIC* SURFACE
//
// tests/public-surface-guard.js proves the JSON surface is clean: the guard is
// mounted above every /api route, keys on auth state, and cannot be fooled by
// how a value arrived. All of that held when it was re-checked.
//
// It is also, by construction, blind to the leak that was actually shipping.
//
// publicPayloadMiddleware patches res.json. express.static and res.sendFile
// exit by neither, so a private address baked into a file under public/ reaches
// an anonymous client with the entire JSON suite green. That is not a guard
// failure; it is a surface the guard was never placed on.
//
// MEASURED, not theorised. Fetched from production with no session:
//
//     GET https://www.snfx.nl/admin    -> 200, 84,234 bytes
//     GET https://www.snfx.nl/myspace  -> 200, 84,234 bytes
//         192.168.1.5 on ports 10000, 10002, 10020, 10024 and 5001
//     GET https://www.snfx.nl/js/frost/VoiceController.js -> 200, 144,297 bytes
//         192.168.1.5:10003
//
// Not a redirect and not a login page -- the full admin page body, 200, to a
// client with no cookie. Three of those ports are byte-identical to the live
// values in settings.json.
//
// SEVERITY, BOUNDED RATHER THAN INFLATED. /api/admin/integrations and
// /social/api/admin/settings both answer 401 anonymously, so this is
// information disclosure and not functional access, over an RFC1918 range that
// is unroutable from outside. Low severity. Real, and worth a guard, because
// the thing that makes it recur is structural: the addresses arrive as ordinary
// HTML authored by hand, and nothing in the request path inspects them.
//
// WHY THE SAME PROPERTY IS ASSERTED TWICE
//
// The property at stake is a COMPOSITION -- express.static is mounted above the
// line that defines requireAuth, and the three SPA routes serving the same file
// carry no guard either. Only a request can prove a composition, so check 1a
// makes one.
//
// But 1a needs express and a listening socket, and an arm that cannot start is
// an arm that proves nothing. So check 1b asserts the same fact directly
// against the bytes on disk, with no network and no server, and runs anywhere
// node runs. 1a is the sharper instrument; 1b is the one that cannot be
// silenced by the environment.
//
// If 1a cannot start it is reported as NOT-RUN and the process exits non-zero.
// It never passes quietly and it is never counted in the pass tally. A suite
// that silently skipped its only real check and printed a green summary is the
// exact "mechanism that reports success while doing nothing" that
// suite-enrolment.js exists to forbid, and it would be worse here than having
// no check at all, because it also removes the reason to look.

const assert = require('assert');
const http = require('http');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..');
const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const PUBLIC_DIR = path.join(root, 'public');
const ADMIN_HTML = path.join(PUBLIC_DIR, 'admin', 'index.html');

// The guard's OWN matcher. A hand-written regex here could drift away from the
// thing that actually decides, and then this file would be asserting something
// nobody ships.
const { containsPrivateHost } = require(path.join(root, 'lib/publicPayloadGuard.js'));

let passed = 0;
let failed = 0;
let notRun = 0;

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

// Deliberately NOT a pass. See the header: an arm that could not run is a hole,
// and it is recorded as one.
function notRunning(name, why) {
  notRun += 1;
  console.error(`  NOT-RUN  ${name}`);
  console.error(`           ${why}`);
}

// Returns the flagged lines rather than a boolean, so a failure message can
// name the addresses instead of asserting that a number is zero.
//
// WHY THE LINE IS NORMALISED BEFORE THE GUARD SEES IT
//
// PRIVATE_HOST_RE requires the address to sit in a host position: preceded by
// start-of-string, "//", "@" or whitespace. That is exactly right for the job
// the guard actually does, which is inspecting a payload VALUE -- there the
// address IS the whole string, so "^" applies and the rule is tight.
//
// It is exactly wrong for reading SOURCE TEXT. In source an address is almost
// always inside a literal, so the character before it is a quote:
//
//     containsPrivateHost("x || '192.168.1.5';")   -> FALSE
//     containsPrivateHost("192.168.1.5")           -> true
//
// This is not hypothetical and it is not a small miss. The first version of
// this sweep passed the raw line straight to the guard and reported ONE
// offending file. Two further live leaks were sitting in the tree it had just
// declared clean:
//
//     public/js/admin.js:3330            settings.postgres?.host || '192.168.1.5'
//     public/js/frost/speechChunker.js:123   "3.14", "v1.2", "192.168.1.5"
//
// Both served at 200 to anonymous clients. Both invisible to the unnormalised
// scan, for the same reason: a leading quote.
//
// THE GUARD'S REGEX IS NOT CHANGED TO FIX THIS. Loosening the anchors would
// alter what gets blanked across every unauthenticated route at once, and the
// anchors are load-bearing there -- the module's own header explains which
// false positive it accepts and why. The mismatch is in the INPUT, not the
// rule, so the input is adapted: quotes, brackets and operators become
// whitespace, which puts a quoted literal into the host position the rule is
// looking for. Deliberately NOT normalised: ':' '/' '?' '#' '.' '-', because
// the rule reads those to decide where an address ends.
const SOURCE_DELIMITERS = /['"`=(),;[\]{}<>|&+]/g;

function privateHostLines(text) {
  return text.split(/\r?\n/)
    .map((line, i) => ({ line: line.trim(), n: i + 1 }))
    .filter((e) => containsPrivateHost(e.line.replace(SOURCE_DELIMITERS, ' ')));
}

// ---------------------------------------------------------------------------
// EXPOSED AND KNOWN, which is not the same as clean.
//
// An allowlist entry here does NOT mean "this file has no private address in
// it". Every entry below is CONFIRMED to be serving one to anonymous clients
// right now. It means "this leak has a named owner who is fixing it elsewhere".
//
// The distinction is the whole point. An exclusion whose reason implies
// cleanliness is a silent repair wearing a comment, and the next reader trusts
// the list instead of the file. So each entry states what leaks, that it IS
// reachable, and who owns it -- and the staleness check below REQUIRES the file
// to still be leaking. The day the owner lands the fix, this test fails and
// tells you to delete the entry. An allowlist that outlives its defect is how a
// fixed problem stays "known" forever.
// ---------------------------------------------------------------------------
const EXPOSED_AND_OWNED = {
  // EMPTY ON PURPOSE, AND THAT IS THE INTERESTING STATE.
  //
  // This held two entries: js/frost/VoiceController.js (a comment naming the
  // OpenClaw gateway) and js/frost/speechChunker.js (an address used as a
  // decimal-point example). Both were excluded BY OWNERSHIP, not because they
  // were clean -- public/js/frost/ belonged to another session, whose fix was
  // open as PR #200. #200 merged as 418b6085 and both files came back clean,
  // at which point the staleness check below failed and demanded these entries
  // be deleted. That is what it is for: an allowlist entry whose justification
  // has expired teaches the next reader that the line is acceptable, when the
  // truth was only that it was someone else's job.
  //
  // Add an entry here only with a reason that names who is fixing it and how
  // that will be known to be done. It will be deleted for you when they land.
};

// ---------------------------------------------------------------------------
// CHECK 1b -- the same property, on disk, no network, no server.
// ---------------------------------------------------------------------------

check('1b/ON-DISK: the admin page carries no private address', () => {
  const hits = privateHostLines(fs.readFileSync(ADMIN_HTML, 'utf8'));
  assert.deepStrictEqual(hits, [],
    'public/admin/index.html contains ' + hits.length + ' private-network ' +
    'address(es), and express.static serves that file to anyone:\n        ' +
    hits.map((h) => `:${h.n}  ${h.line.slice(0, 96)}`).join('\n        '));
});

check('1b CONTROL: the scan finds a planted address in that same file', () => {
  // Without this, a zero above is equally consistent with a clean file and with
  // a reader that returns nothing. The planted line is spliced into the REAL
  // file contents, so the control exercises the real input shape.
  const planted = fs.readFileSync(ADMIN_HTML, 'utf8') +
    '\n<input placeholder="http://192.168.1.5:10000" />\n';
  const hits = privateHostLines(planted);
  assert.ok(hits.length > 0,
    'a planted LAN address was not detected, so the on-disk arm is not ' +
    'measuring anything and its zero means nothing');
});

check('1b CONTROL: a public URL is not mistaken for a private one', () => {
  // The other direction. A matcher that flagged everything would satisfy the
  // control above while making the main assertion unfixable.
  assert.deepStrictEqual(
    privateHostLines('<a href="https://www.snfx.nl/about">about</a>'), [],
    'a public URL was flagged as a private host -- the main assertion could ' +
    'never go green, and the fix would be to weaken it rather than to fix code');
});

check('CONTROL: a QUOTED address is caught -- the miss that hid two live leaks', () => {
  // Pins the normalisation to the concrete shapes it exists for, both taken
  // verbatim from files that were being served at 200 while the unnormalised
  // scan called the tree clean.
  const shapes = [
    "document.getElementById('db-pg-host').value = settings.postgres?.host || '192.168.1.5';",
    '// A decimal point: digit, dot, digit. "3.14", "v1.2", "192.168.1.5".',
    'const h = "10.0.0.5";',
  ];
  for (const s of shapes) {
    assert.strictEqual(privateHostLines(s).length, 1,
      'a quoted private address was not detected. Without the normalisation ' +
      'this sweep reads a leading quote as "not a host position" and reports a ' +
      `clean tree while serving the address. Missed: ${s}`);
  }
});

check('CONTROL: and the raw guard genuinely DOES miss those, so it is not decoration', () => {
  // The partner to the check above. If containsPrivateHost had flagged these
  // unaided, the normalisation would be dead code dressed up as a fix, and the
  // comment above it would be false. This asserts the gap is real.
  assert.strictEqual(containsPrivateHost("x || '192.168.1.5';"), false,
    'the guard now flags quoted literals unaided. That is a CHANGE TO THE ' +
    'SHARED RULE and it affects what gets blanked on all 56 unauthenticated ' +
    'routes -- check that it was intended, then simplify this sweep.');
  assert.strictEqual(containsPrivateHost('192.168.1.5'), true,
    'the guard no longer flags a bare private address, which is its core job');
});

// ---------------------------------------------------------------------------
// CHECK 5 -- the whole served tree, not just the page we happen to know about.
//
// The admin page is where the addresses are TODAY. Asserting only that file
// would guard the instance and not the class, which is the mistake this
// codebase has already made twice (a test watching one handler body, then a
// guard wired at one call site).
// ---------------------------------------------------------------------------

function walkServed(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    // express.static is mounted with dotfiles:'deny', so a dotfile is not
    // served and is not this test's business.
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walkServed(p, out); continue; }
    // Text formats only. A .png cannot leak a hostname a reader would find,
    // and decoding binaries here would trade real coverage for noise.
    if (!/\.(html|js|mjs|css|json|svg|txt|xml|webmanifest)$/i.test(e.name)) continue;
    out.push(p);
  }
  return out;
}

const served = walkServed(PUBLIC_DIR);
const relServed = (p) => path.relative(PUBLIC_DIR, p).split(path.sep).join('/');

check('the served-tree enumeration found a meaningful number of files', () => {
  // Anti-vacuous, and first: every judgement below is trivially satisfied by an
  // empty list, so the list must be shown to be non-empty before it is trusted.
  assert.ok(served.length > 50,
    `only ${served.length} served files enumerated -- the walk is probably ` +
    'broken, which would make the sweep below vacuously green');
});

check('the enumeration reaches the file we already know leaks', () => {
  // A sentinel drawn from the known-bad set. A walk that silently skipped
  // subdirectories would pass the floor check above on top-level files alone.
  assert.ok(served.map(relServed).includes('js/frost/VoiceController.js'),
    'the walk never reported a file that is known to be present and leaking, ' +
    'so its coverage claim is false');
});

check('NO file served under public/ leaks a private address', () => {
  const offenders = served
    .map((p) => ({ rel: relServed(p), hits: privateHostLines(fs.readFileSync(p, 'utf8')) }))
    .filter((f) => f.hits.length > 0)
    .filter((f) => !EXPOSED_AND_OWNED[f.rel]);
  assert.deepStrictEqual(offenders.map((o) => o.rel), [],
    'these files are served to anonymous clients and contain private-network ' +
    'addresses:\n        ' +
    offenders.map((o) => `${o.rel}  ${o.hits.map((h) => ':' + h.n).join(',')}`).join('\n        ') +
    '\n        Remove the address, or add a reasoned EXPOSED_AND_OWNED entry ' +
    'naming who is fixing it.');
});

check('every EXPOSED_AND_OWNED entry still exists and still leaks', () => {
  // Rule 5 of suite-enrolment.js, applied to leaks. An allowlist entry for a
  // file that no longer leaks is worse than no entry: it documents a defect
  // that is gone, and it would suppress a NEW leak in the same file forever.
  for (const [rel, reason] of Object.entries(EXPOSED_AND_OWNED)) {
    const abs = path.join(PUBLIC_DIR, rel);
    assert.ok(fs.existsSync(abs),
      `EXPOSED_AND_OWNED names ${rel}, which no longer exists -- delete the entry`);
    assert.ok(privateHostLines(fs.readFileSync(abs, 'utf8')).length > 0,
      `${rel} is allowlisted as a known leak but no longer contains a private ` +
      'address. The owner has fixed it: DELETE THE ENTRY. Leaving it would ' +
      'silently exempt this file from the sweep forever.');
    assert.ok(typeof reason === 'string' && /OWNERSHIP|owner/i.test(reason),
      `the reason for ${rel} must name an owner -- an exclusion without one is ` +
      'indistinguishable from an oversight');
  }
});

// ---------------------------------------------------------------------------
// CHECKS 5 and 6 (source) -- WHY the bytes above are anonymously reachable.
//
// The on-disk arm proves the addresses are in a file. These prove the file is
// public. Separating them matters: if someone later puts the admin shell behind
// auth, these fail and the sweep can be relaxed on purpose, rather than the
// sweep quietly guarding something that no longer needs guarding.
// ---------------------------------------------------------------------------

check('express.static is mounted ABOVE the definition of requireAuth', () => {
  const mount = serverJs.indexOf('app.use(express.static(');
  const authDef = serverJs.indexOf('const requireAuth = sessionGuard.requireAuth');
  assert.ok(mount > -1, 'the express.static mount has moved -- re-aim this check');
  assert.ok(authDef > -1, 'the requireAuth definition has moved -- re-aim this check');
  assert.ok(mount < authDef,
    'this is WHY every file under public/ is anonymous: the static mount is ' +
    'registered before the identifier requireAuth even exists in this file, so ' +
    'no authentication can have been applied to it. If this ever reverses, the ' +
    'sweep above is guarding a surface that is no longer public.');
});

// The SPA shell is served by three routes as well as by express.static, and
// each is a separate way to the same bytes.
//
// ATTRIBUTION MUST NOT BLEED INTO THE NEXT REGISTRATION. The first version of
// this check read a fixed 200-character window after the route and asked
// whether it contained "requireAuth". For /myspace/:path that window ran past
// the end of the handler and into the line below it --
//
//     app.use('/tubeqr', requireAuth, verifyCsrfUnsafe, tubeqrRouter);
//
// -- so the check reported that /myspace/:path had "acquired an auth guard"
// when it had not. It was reading a NEIGHBOUR's guard and attributing it here.
//
// That is the same defect tests/public-surface-guard.js records in its own
// streaming-exit scan, arrived at independently, which is a fair indication the
// fixed-window shortcut is the trap and not the exception. The window now ends
// at the registration's own argument list: the first '=>' or the first newline,
// whichever comes sooner. Middleware can only sit between the path and the
// handler, so that span is exactly where an auth guard would have to appear.
function registrationArgs(src, routePrefix) {
  const idx = src.indexOf(routePrefix);
  if (idx === -1) return null;
  const arrow = src.indexOf('=>', idx);
  const eol = src.indexOf('\n', idx);
  const candidates = [arrow, eol].filter((n) => n > -1);
  return src.slice(idx, Math.min(...candidates));
}

// OBSERVATION, NOT AN INVARIANT. Read the distinction before editing.
//
// The three routes below serve the admin SPA shell and carry no requireAuth
// TODAY, 2026-09-16. That is recorded here as PRESENT STATE, with its reason,
// and it is deliberately NOT asserted as a property worth defending.
//
// The earlier draft of this file did assert it, as "a deliberate property". That
// was wrong three times over. It would freeze an arrangement we have just
// proven leaks. It would make a live judgement call permanent by encoding it in
// a test. And whether the admin shell should be public at all is the owner's
// decision, not a test's -- a test that answers it has quietly taken a decision
// that was never delegated to it.
//
// What IS asserted is the CONSEQUENCE: whatever is anonymously reachable must
// carry no private host. That claim survives either answer. If these routes
// later acquire a guard, the checks below fail and the failure says "update
// this observation" -- which is the correct outcome. An invariant would instead
// have reported the new guard as a regression, and someone would have removed
// a guard to make a test green.
//
// The reason for the current absence, recorded so a future reader has it: the
// shell is public because it authenticates client-side against the API, so
// putting requireAuth here would mean the page that collects the credential
// itself requires the credential.
const AUTH_OBSERVED_ABSENT_ON = ["app.get('/myspace'", "app.get('/admin'", "app.get('/myspace/:path'"];

for (const route of AUTH_OBSERVED_ABSENT_ON) {
  check(`OBSERVED 2026-09-16 (not an invariant): ${route}') carries no auth guard`, () => {
    const registration = registrationArgs(serverJs, route);
    assert.ok(registration !== null, `${route} has moved -- re-aim this check`);
    assert.ok(!/requireAuth/.test(registration),
      `${route} now has an auth guard. THIS IS NOT NECESSARILY A REGRESSION -- ` +
      'it may well be the right change, and it is the owner\'s call, not this ' +
      'test\'s. What it means is that the recorded observation is out of date: ' +
      'update it, and re-check whether the anonymous-reachability assertions ' +
      'above still describe this route. Do NOT remove the guard to make this ' +
      `green. Registration read: ${registration}`);
  });
}

check('MUST-FAIL CONTROL: an auth guard added to /admin IS detected', () => {
  // The three checks above assert an ABSENCE, and an absence is satisfied just
  // as well by a window that reads nothing. This proves the window is looking
  // at the right span -- narrow enough not to catch the neighbour, wide enough
  // to catch the route's own middleware.
  const mutated = serverJs.replace(
    "app.get('/admin', (req, res) => {",
    "app.get('/admin', requireAuth, (req, res) => {"
  );
  assert.notStrictEqual(mutated, serverJs,
    'the mutation did not apply -- the /admin registration has changed shape, ' +
    'so this control is not exercising anything');
  assert.ok(/requireAuth/.test(registrationArgs(mutated, "app.get('/admin'")),
    'a guard added directly to the /admin registration was not seen, so the ' +
    'window is too narrow and the absence it reports is meaningless');
});

check('MUST-FAIL CONTROL: the window does NOT reach the following route', () => {
  // The exact bug that was here. /myspace/:path is immediately followed by the
  // /tubeqr mount, which does carry requireAuth. Pinned by name so that
  // reordering server.js cannot quietly restore the false positive.
  const args = registrationArgs(serverJs, "app.get('/myspace/:path'");
  assert.ok(!/tubeqr/.test(args),
    'the attribution window reaches into the /tubeqr mount on the next lines. ' +
    "That is how this check once reported a guard on /myspace/:path that did " +
    `not exist. Window read: ${args}`);
});

check('the /social mount is guarded, which is the ONLY thing hiding postgres.host', () => {
  // /social/api/* reads like an API path and is not one, as far as the guard is
  // concerned: social/router.js registers 21 routes beginning '/api/', but the
  // router mounts at '/social', so app.use('/api', publicPayloadMiddleware())
  // never sees them. GET /social/api/admin/settings returns the object holding
  // postgres.host and redis.host = 192.168.1.5.
  //
  // Nothing leaks today, because the mount requires auth. But the reason
  // nothing leaks is THIS LINE, not the guard -- so if it is ever relaxed, the
  // scrub is not standing behind it.
  assert.ok(/app\.use\('\/social',\s*sessionGuard\.requireAuthOrRedirect/.test(serverJs),
    'the /social mount no longer requires auth. /social/api/* is OUTSIDE the ' +
    "publicPayloadMiddleware mount ('/api' does not match '/social/api'), so " +
    'mount-level auth is the only thing between an anonymous caller and ' +
    'postgres.host / redis.host. Either restore it, or extend the guard mount.');
});

check('MUST-FAIL CONTROL: a dropped /social guard is detected', () => {
  const mutated = serverJs.replace(
    "app.use('/social', sessionGuard.requireAuthOrRedirect,",
    "app.use('/social',"
  );
  assert.notStrictEqual(mutated, serverJs,
    'the mutation did not apply -- the /social mount signature has changed, so ' +
    'this control is not exercising anything');
  assert.ok(!/app\.use\('\/social',\s*sessionGuard\.requireAuthOrRedirect/.test(mutated),
    'removing the guard left the assertion satisfied, so it is not measuring ' +
    'the guard');
});

// ---------------------------------------------------------------------------
// The /api/architecture/* surface.
// ---------------------------------------------------------------------------
//
// WHY THIS EXISTS. On 2026-09-18, while gating the release that introduced
// these routes, requireAuth was deliberately deleted from
// /api/architecture/topology to find out what would notice. Nothing did. The
// full unit suite passed, and `grep -r 'api/architecture' tests/` returned no
// matches at all: the routes shipped correctly guarded and entirely untested.
// The guard was right by authorship, not by anything that would stay right.
//
// This is an INVARIANT and not an observation, which is the opposite call from
// the one made for the admin SPA shell above, so the distinction is worth
// stating. The shell is unguarded for a reason that is a live judgement --
// it collects the credential, so it cannot require it. These three answer with
// container names, image digests, host addresses and probe results for the
// machine the site runs on. There is no reading under which that is public,
// and no owner decision this test would be pre-empting by saying so.
//
// ENUMERATED, NOT LISTED BY NAME. A pinned list of three route names would go
// stale in the one direction that matters: a fourth route added later without
// a guard is exactly the regression this is for, and a pinned list would pass
// while missing it. So the surface is discovered from the source and every
// member must carry a guard. The floor below is what stops that from degrading
// into a vacuous pass when the regex stops matching.
function architectureRegistrations(src) {
  // Deliberately wide. app.use is included because a mounted router is this
  // repo's own idiom for grouping routes (/tubeqr, /social), and router.* so
  // that a mount declared alongside its sub-routes is still read. All three
  // quote styles are accepted because none of them changes the meaning.
  //
  // Widening a regex is normally how a scan drifts from closed to
  // approximately-right, which is what the coverage check below exists to
  // prevent: anything this does NOT parse is still caught as an unaccounted
  // occurrence. The widening is safe precisely because it is backstopped, and
  // it must not be read as sufficient on its own.
  const re = /(?:app|router)\.(get|post|put|patch|delete|all|use)\(\s*(['"`])(\/api\/architecture[^'"`]*)\2/g;
  const found = [];
  let m;
  while ((m = re.exec(src)) !== null) {
    // Same attribution window as registrationArgs(), and for the same reason:
    // the span ends at this registration's own argument list, so a neighbour's
    // middleware cannot be read as this route's guard.
    const arrow = src.indexOf('=>', m.index);
    const eol = src.indexOf('\n', m.index);
    const candidates = [arrow, eol].filter((n) => n > -1);
    found.push({
      verb: m[1],
      path: m[3],
      // Where the path literal itself starts. The coverage check below uses
      // this to decide which raw occurrences of the prefix this scan has
      // actually accounted for.
      pathIndex: src.indexOf(m[3], m.index),
      args: src.slice(m.index, Math.min(...candidates)),
    });
  }
  return found;
}

// ---------------------------------------------------------------------------
// COVERAGE: no occurrence of the prefix may go unaccounted for.
// ---------------------------------------------------------------------------
//
// WHY BOTH A WIDE ENUMERATOR AND THIS CHECK. The enumerator merged in #238
// understood exactly one registration form, app.VERB('...'), and gating on
// 2026-09-18 measured that its blindness runs in two opposite directions.
//
// ADDING an unguarded route in an unhandled form was a SILENT MISS. Four forms
// were planted -- a mounted router (this repo's own idiom; see the /tubeqr and
// /social mounts), app.all, a double-quoted path and a template-literal path --
// each carrying an anonymous route, and all four shipped green at 28/0 with the
// enumeration still reporting 3. The floor did not catch it and an equality
// would not have either: the case the surface exists for leaves the original
// three registrations in place, so the count stays at three and any comparison
// against three passes. The defect was in what got counted, not in what the
// count was compared to.
//
// REFACTORING an existing, correctly guarded route into one of those same forms
// was a LOUD FALSE ALARM: three reds on code whose guard was present and right.
// That direction matters more than it looks, because a check that reddens when
// someone correctly adopts the repo's own app.use idiom is a check that gets
// deleted rather than re-aimed.
//
// So widening alone is wrong -- it cannot be proven to cover all of Express's
// registration syntax, and the next unhandled form is silent again. And this
// coverage check alone is also wrong -- it would convert every legitimate
// refactor into an even louder false alarm. The two together are what works:
// the enumerator is wide enough to VERIFY the guard on every form actually used
// here, so correct refactors stay green, and this check is the closed backstop
// that catches anything the enumerator does not parse, so nothing is silent.
// Every form still writes the literal '/api/architecture' into server.js, so
// requiring each occurrence to be claimed by a matched registration is closed
// over form without needing to anticipate forms.
//
// CANNOT TELL, and deliberately not papered over: a route reachable under this
// prefix via a parent mount declared elsewhere -- app.use('/api', apiRouter) in
// server.js with router.get('/architecture/x', ...) in another file -- puts no
// such literal in server.js and is invisible to this check. That boundary was
// planted and confirmed missed. This check is closed over registration FORM,
// not over reachability. If the architecture surface is ever moved behind a
// parent mount, this comment is the notice that these checks must be re-aimed.
//
// Comment lines are exempt because a commented-out line cannot register a
// route, so exempting them removes false positives without opening a hole. The
// count is printed rather than pinned, so drift stays visible without turning
// red for prose.
const ARCHITECTURE_PREFIX = '/api/architecture';

function architectureOccurrences(src) {
  const out = [];
  let i = 0;
  while ((i = src.indexOf(ARCHITECTURE_PREFIX, i)) !== -1) {
    const lineStart = src.lastIndexOf('\n', i) + 1;
    const nextEol = src.indexOf('\n', i);
    const lineEnd = nextEol === -1 ? src.length : nextEol;
    const text = src.slice(lineStart, lineEnd).trim();
    out.push({
      index: i,
      line: src.slice(0, i).split('\n').length,
      text,
      isComment: text.startsWith('//') || text.startsWith('*'),
    });
    i += ARCHITECTURE_PREFIX.length;
  }
  return out;
}

// Controls below mutate a real registration rather than a hardcoded snippet of
// one. Anchoring a control on literal source text makes it fail whenever that
// text legitimately changes: gating measured four reds on a correct refactor of
// the topology route, every one of them a control whose anchor string had
// simply stopped existing. A control that cannot survive a rename is a control
// that teaches people to delete it. Deriving the anchor from the enumeration
// means the controls follow the route through any form the enumerator parses,
// and if nothing guarded is left to mutate, that is itself asserted rather than
// silently skipped.
function guardedArchitectureAnchor() {
  const guarded = architectureRegistrations(serverJs).find((r) => /requireAuth/.test(r.args));
  assert.ok(guarded,
    'no guarded /api/architecture registration is available to mutate, so the ' +
    'controls below cannot exercise anything and the checks they stand behind ' +
    'are unproven');
  return guarded;
}

// A floor, not an equality. Adding a guarded route must not turn this red --
// the per-route check below already covers anything new. What this refuses is
// the case where the enumeration silently finds nothing and every assertion
// built on it passes by having no work to do.
const ARCHITECTURE_ROUTE_FLOOR = 3;

check('the /api/architecture surface is discoverable, so the guard checks are not vacuous', () => {
  const regs = architectureRegistrations(serverJs);
  assert.ok(regs.length >= ARCHITECTURE_ROUTE_FLOOR,
    `found ${regs.length} /api/architecture registrations, expected at least ` +
    `${ARCHITECTURE_ROUTE_FLOOR}. Either the routes have been removed -- in ` +
    'which case delete these checks deliberately -- or the surface has been ' +
    'consolidated behind fewer registrations than it used to need, in which ' +
    'case re-aim this floor at the new shape. Do not lower this floor to go ' +
    'green while leaving the checks below pointed at a list they no longer ' +
    'describe.');
  console.log(`    (enumerated ${regs.length}: ${regs.map((r) => r.verb.toUpperCase() + ' ' + r.path).join(', ')})`);
});

check('every /api/architecture occurrence in server.js is a registration this scan understands', () => {
  const claimed = new Set(architectureRegistrations(serverJs).map((r) => r.pathIndex));
  const occurrences = architectureOccurrences(serverJs);
  const unclaimed = occurrences.filter((o) => !o.isComment && !claimed.has(o.index));
  assert.deepStrictEqual(unclaimed.map((o) => `line ${o.line}: ${o.text}`), [],
    'these occurrences of ' + ARCHITECTURE_PREFIX + ' in server.js are not ' +
    'accounted for by any registration the enumerator above matched. Either a ' +
    'route is registered in a form that enumerator does not parse -- in which ' +
    'case the guard checks below are silently passing over it -- or the string ' +
    'appears in code for some other reason and this check needs to learn about ' +
    'it. Do NOT resolve this by deleting the occurrence from the scan.');
  const commented = occurrences.filter((o) => o.isComment).length;
  console.log(`    (${occurrences.length} occurrence(s) of ${ARCHITECTURE_PREFIX}: ` +
    `${claimed.size} claimed by an enumerated registration, ${commented} in comments)`);
});

check('MUST-FAIL CONTROL: an unguarded route in ANY registration form used here IS detected', () => {
  // The four forms that were silent before this work. Each is planted as an
  // ANONYMOUS route and must come back named by the guard check above. This is
  // the add-unguarded direction, which is the only direction where the old
  // blindness was silent rather than merely noisy.
  const anchor = guardedArchitectureAnchor();
  const forms = [
    ['a mounted router', "app.use('/api/architecture/extras', architectureExtras);\n", '/api/architecture/extras'],
    ['app.all', "app.all('/api/architecture/probe', (req, res) => {});\n", '/api/architecture/probe'],
    ['a double-quoted path', 'app.get("/api/architecture/dq-probe", (req, res) => {});\n', '/api/architecture/dq-probe'],
    ['a template-literal path', 'app.get(`/api/architecture/tl-probe`, (req, res) => {});\n', '/api/architecture/tl-probe'],
  ];
  let exercised = 0;
  for (const [label, injected, path] of forms) {
    const mutated = serverJs.replace(anchor.args, injected + anchor.args);
    assert.notStrictEqual(mutated, serverJs,
      `the ${label} mutation did not apply, so this control is not ` +
      'exercising anything');
    exercised += 1;
    const regs = architectureRegistrations(mutated);
    assert.ok(regs.some((r) => r.path === path),
      `a route registered with ${label} was not enumerated at all, so the ` +
      'guard check never sees it');
    assert.deepStrictEqual(regs.filter((r) => !/requireAuth/.test(r.args)).map((r) => r.path), [path],
      `an anonymous route registered with ${label} was not reported as unguarded`);
  }
  assert.strictEqual(exercised, forms.length,
    `only ${exercised} of ${forms.length} registration forms were exercised`);
});

check('MUST-FAIL CONTROL: a registration the enumerator CANNOT parse is still caught as unaccounted', () => {
  // The backstop, and the reason widening the regex above is safe rather than
  // merely optimistic. A path held in a constant is matched by no widening of
  // a registration regex, because there is no path literal in the call at all.
  // The coverage check does not care: the string still appears in the file.
  const anchor = guardedArchitectureAnchor();
  const probePath = '/api/architecture/unparseable-probe';
  const injected = `const PROBE_PATH = '${probePath}';\n` +
    'app.get(PROBE_PATH, (req, res) => {});\n';
  const mutated = serverJs.replace(anchor.args, injected + anchor.args);
  assert.notStrictEqual(mutated, serverJs, 'the mutation did not apply');
  assert.ok(!architectureRegistrations(mutated).some((r) => r.path === probePath),
    'this control assumes the enumerator cannot parse a constant-held path. ' +
    'It now can, so this control is no longer exercising the backstop and a ' +
    'genuinely unparseable form must be found to replace it.');
  const claimed = new Set(architectureRegistrations(mutated).map((r) => r.pathIndex));
  const unclaimed = architectureOccurrences(mutated)
    .filter((o) => !o.isComment && !claimed.has(o.index));
  assert.ok(unclaimed.length > 0,
    'a route whose path is held in a constant was neither enumerated nor ' +
    'reported as unaccounted for, so the backstop is not closed and an ' +
    'unparseable registration form is silent again');
});

check('EVERY /api/architecture route carries requireAuth', () => {
  const regs = architectureRegistrations(serverJs);
  const naked = regs.filter((r) => !/requireAuth/.test(r.args));
  assert.deepStrictEqual(naked.map((r) => r.verb.toUpperCase() + ' ' + r.path), [],
    'these /api/architecture routes have no auth guard in their own argument ' +
    'list. They answer with container names, image digests and host addresses ' +
    'for the machine serving this site. Registrations read:\n      ' +
    naked.map((r) => r.args).join('\n      '));
});

check('MUST-FAIL CONTROL: a guard dropped from a real architecture route IS detected', () => {
  // The check above asserts an ABSENCE of unguarded routes, which an empty
  // list satisfies just as well as a correct one. This reproduces the exact
  // 2026-09-18 plant and requires it to be seen.
  const anchor = guardedArchitectureAnchor();
  const mutated = serverJs.replace(anchor.args, anchor.args.replace(/requireAuth,\s*/, ''));
  assert.notStrictEqual(mutated, serverJs,
    'the mutation did not apply -- the guard is not in the shape this control ' +
    'expects, so it is not exercising anything and the check it stands behind ' +
    'is unproven');
  const naked = architectureRegistrations(mutated).filter((r) => !/requireAuth/.test(r.args));
  assert.deepStrictEqual(naked.map((r) => r.path), [anchor.path],
    `removing requireAuth from ${anchor.path} left the scan reporting no ` +
    'unguarded routes, so the scan is not measuring the guard');
});

check('MUST-FAIL CONTROL: a NEW unguarded /api/architecture route IS detected', () => {
  // The regression the enumeration exists for, as opposed to the one the plant
  // covered. A pinned three-name list would pass this; the enumeration must not.
  const anchor = guardedArchitectureAnchor();
  const mutated = serverJs.replace(anchor.args,
    "app.get('/api/architecture/planted', (req, res) => {});\n" + anchor.args);
  assert.notStrictEqual(mutated, serverJs, 'the mutation did not apply');
  const regs = architectureRegistrations(mutated);
  assert.ok(regs.some((r) => r.path === '/api/architecture/planted'),
    'a newly added architecture route was not enumerated at all, so new ' +
    'routes are outside this check and the surface is not actually covered');
  assert.deepStrictEqual(regs.filter((r) => !/requireAuth/.test(r.args)).map((r) => r.path),
    ['/api/architecture/planted'],
    'a newly added unguarded architecture route was not reported');
});

check('the architecture refresh route keeps its CSRF check and its rate limiter', () => {
  // The only state-changing member of the surface: it re-runs the outbound
  // probes. requireAuth alone leaves it reachable cross-origin with a live
  // session, and unthrottled it is an amplifier pointed at the NAS.
  const refresh = architectureRegistrations(serverJs)
    .find((r) => r.path === '/api/architecture/status/refresh');
  assert.ok(refresh, 'the refresh route has moved or been removed -- re-aim this check');
  assert.ok(/verifyCsrf/.test(refresh.args),
    `the refresh route lost its CSRF check. Registration read: ${refresh.args}`);
  assert.ok(/architectureRefreshLimiter/.test(refresh.args),
    `the refresh route lost its rate limiter. It triggers outbound probes, so ` +
    `unthrottled it amplifies a single session into repeated NAS traffic. ` +
    `Registration read: ${refresh.args}`);
});

check('MUST-FAIL CONTROL: a dropped CSRF check and a dropped limiter are both detected', () => {
  // This control previously mutated the already-extracted args string and
  // re-tested the same inline regex against it, which answers a question about
  // String.prototype.replace rather than about the guard. Gating on 2026-09-18
  // measured it: verifyCsrf and the limiter were each genuinely deleted from
  // server.js, the real check above went red both times, and this control
  // stayed green both times. It is now built the way the topology control
  // above is built -- mutate the source, re-run the real extractor, and
  // require the real predicate to flip.
  const csrfReg = architectureRegistrations(serverJs).find((r) => /verifyCsrf/.test(r.args));
  assert.ok(csrfReg, 'no CSRF-protected architecture registration exists to mutate');
  const noCsrf = serverJs.replace(csrfReg.args, csrfReg.args.replace(/verifyCsrf,\s*/, ''));
  assert.notStrictEqual(noCsrf, serverJs,
    'the CSRF mutation did not apply, so this control is not exercising anything');
  const withoutCsrf = architectureRegistrations(noCsrf).find((r) => r.path === csrfReg.path);
  assert.ok(withoutCsrf, 'the route vanished from the enumeration under mutation');
  assert.ok(!/verifyCsrf/.test(withoutCsrf.args),
    'deleting verifyCsrf from the source left the CSRF assertion still ' +
    'passing, so that assertion is not measuring the token');

  const limiterReg = architectureRegistrations(serverJs)
    .find((r) => /architectureRefreshLimiter/.test(r.args));
  assert.ok(limiterReg, 'no rate-limited architecture registration exists to mutate');
  const noLimiter = serverJs.replace(limiterReg.args,
    limiterReg.args.replace(/architectureRefreshLimiter,\s*/, ''));
  assert.notStrictEqual(noLimiter, serverJs, 'the limiter mutation did not apply');
  const withoutLimiter = architectureRegistrations(noLimiter).find((r) => r.path === limiterReg.path);
  assert.ok(withoutLimiter, 'the route vanished from the enumeration under mutation');
  assert.ok(!/architectureRefreshLimiter/.test(withoutLimiter.args),
    'deleting the rate limiter from the source left the limiter assertion ' +
    'still passing, so that assertion is not measuring the limiter');
});

// ---------------------------------------------------------------------------
// CHECK 1a -- the composition, over real HTTP.
// ---------------------------------------------------------------------------

async function httpArm() {
  let express;
  try {
    express = require('express');
  } catch (err) {
    notRunning('1a/OVER-HTTP: an anonymous GET /admin leaks no private address',
      'express could not be required (' + err.message + '). The on-disk arm ' +
      'still ran, but the COMPOSITION -- static mount order plus three ' +
      'unguarded SPA routes -- is unproven in this run. Install dependencies ' +
      'and re-run; this is a hole, not a pass.');
    return;
  }

  let server;
  try {
    // server.js's options, copied deliberately rather than imported: this arm
    // must fail if the real mount's options drift away from what is asserted
    // here, and an import would silently follow the drift.
    const app = express();
    app.use(express.static(PUBLIC_DIR, {
      dotfiles: 'deny',
      index: false,
      redirect: false,
    }));
    const sendAdmin = (res) => res.sendFile(path.basename(ADMIN_HTML), {
      root: path.dirname(ADMIN_HTML),
    });
    app.get('/admin', (req, res) => sendAdmin(res));
    app.get('/myspace', (req, res) => sendAdmin(res));
    server = await new Promise((resolve, reject) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
      s.on('error', reject);
    });
  } catch (err) {
    notRunning('1a/OVER-HTTP: an anonymous GET /admin leaks no private address',
      'the test server could not listen (' + err.message + '). Unproven, not ' +
      'passed.');
    return;
  }

  const port = server.address().port;
  const get = (p) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });

  try {
    const admin = await get('/admin');
    const direct = await get('/admin/index.html');
    const data = await get('/data/settings.json');

    check('1a/OVER-HTTP: GET /admin answers 200 to a client with no session', () => {
      // The premise of everything else. If this ever became a 302 to a login
      // page, the leak below would stop being a leak.
      assert.strictEqual(admin.status, 200,
        `an anonymous GET /admin returned ${admin.status}. If the shell is now ` +
        'behind auth the sweep can be relaxed deliberately -- but do not ' +
        'relax it by accident.');
    });

    check('1a/OVER-HTTP: that anonymous body carries no private address', () => {
      const hits = privateHostLines(admin.body);
      assert.deepStrictEqual(hits, [],
        `an anonymous client received ${hits.length} private-network ` +
        `address(es) in ${admin.body.length} bytes:\n        ` +
        hits.map((h) => h.line.slice(0, 96)).join('\n        '));
    });

    check('1a/OVER-HTTP: express.static serves the same bytes without the route', () => {
      // Two independent paths to the same file. Removing the /admin route
      // alone would not close the hole, and a reader should not have to
      // discover that during an incident.
      assert.strictEqual(direct.status, 200,
        'express.static no longer serves /admin/index.html directly');
      assert.strictEqual(direct.body.length, admin.body.length,
        'the route and the static mount disagree about the admin shell');
    });

    check('1a CONTROL: the HTTP arm can detect an address it is handed', () => {
      // Same counting routine, a body that must flag. Without it, the two
      // zeroes above are equally consistent with a working guard and with a
      // scanner that never matches.
      assert.ok(privateHostLines(admin.body + '\nhttp://192.168.1.5:10000\n').length > 0,
        'a planted LAN address in the fetched body was not detected, so the ' +
        'HTTP arm proves nothing');
    });

    check('1a: data/ is not served, verified rather than assumed', () => {
      // The JSON files hold the live LAN URLs. The static mount is rooted at
      // public/, so data/ is outside it -- but that is a claim worth a request,
      // since a second static mount would be an easy thing to add.
      assert.strictEqual(data.status, 404,
        `GET /data/settings.json returned ${data.status} -- something is ` +
        'serving the data directory, which holds every live LAN address');
    });
  } finally {
    server.close();
  }
}

httpArm()
  .catch((err) => {
    notRunning('1a/OVER-HTTP arm', `it threw before completing: ${err && err.stack}`);
  })
  .then(() => {
    console.log(`\npassed ${passed}   failed ${failed}   not-run ${notRun}\n`);
    if (notRun) {
      console.error(
        `${notRun} check(s) COULD NOT RUN. This is not a pass. The composition ` +
        'they prove -- that public/ is anonymously reachable -- is unverified ' +
        'in this run, and a green summary here would be the exact ' +
        '"reports success while doing nothing" failure this suite exists to ' +
        'forbid.'
      );
    }
    process.exit(failed || notRun ? 1 : 0);
  });
