// The shared LinkedIn URL rule: lib/linkedInUrl.js.
//
// WHAT THIS EXISTS TO PREVENT. `validateLinkedInUrl` used to live in server.js
// and guarded exactly one writer -- the admin post editor. Two more writers now
// touch the same `blog_posts.linkedin_url` column: social/router.js, when the
// scheduler cross-posts, and social/queue.js, when the publish worker writes
// the URL back after a successful LinkedIn publish. Three writers sharing one
// column need one rule, and the obvious way to get that wrong is to copy the
// function into each file, where the copies drift and the drift surfaces as
// data one path accepts and another later blanks.
//
// So section C asserts the SINGLE SOURCE structurally: each writer requires the
// shared module and none of them declares a local `validateLinkedInUrl`. That
// assertion is the point of the suite; the behavioural ones would all still
// pass against three drifting copies.
//
// THE SILENT-DROP TRAP, stated once. `validateLinkedInUrl` returns '' rather
// than throwing for anything that is not an https linkedin.com URL. A bare
// `urn:li:share:7501034244648062976` -- which is exactly what LinkedIn's
// `x-restli-id` response header contains -- is therefore discarded without a
// signal. Written into the column raw it would survive until the next admin
// save of that post and then vanish. `linkedInUrlFromUrn` exists to convert
// BEFORE validating, and section D asserts that composition holds.
//
// Round trip (section E): the URL this module emits is parsed back into an
// iframe src by `linkedInEmbedUrl()` in public/js/app.js. That function is
// browser code with no `require`, so it cannot import this module -- the two
// are kept compatible by test rather than by construction, and the assertions
// run the SHIPPED source lifted out of app.js in a vm sandbox, the same way
// tests/linkedin-embed-url.js does. A re-implementation here would pass forever
// while the real reader was broken.
//
// Run: node tests/linkedin-url-shared.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`); }
}
function eq(actual, expected, name) {
  ok(actual === expected, name, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

console.log('\nShared LinkedIn URL rule (lib/linkedInUrl.js)\n' + '\u2500'.repeat(52));

const lib = require('../lib/linkedInUrl');
const { validateLinkedInUrl, linkedInUrlFromUrn, FEED_UPDATE_PREFIX } = lib;

// Anti-vacuous. Every assertion below calls one of these; if the module ever
// stops exporting them the suite must fail loudly rather than exercise
// `undefined` and report success.
ok(typeof validateLinkedInUrl === 'function', 'validateLinkedInUrl is exported');
ok(typeof linkedInUrlFromUrn === 'function', 'linkedInUrlFromUrn is exported');
eq(FEED_UPDATE_PREFIX, 'https://www.linkedin.com/feed/update/', 'the canonical feed-update prefix is exported');

// ---------------------------------------------------------------------------
// A. linkedInUrlFromUrn -- the URN the API hands back becomes a stored URL
// ---------------------------------------------------------------------------
console.log('\n  A. linkedInUrlFromUrn');

// The real value from production, 2026-09-02: blog post bc6636cf ("AI Loop #9")
// published to LinkedIn as this share. It is the fixture precisely because it
// is the row whose linkedin_url stayed empty and had to be pasted by hand.
const PROD_URN = 'urn:li:share:7501034244648062976';
eq(linkedInUrlFromUrn(PROD_URN), FEED_UPDATE_PREFIX + PROD_URN,
  'the production share URN yields its canonical feed URL');

eq(linkedInUrlFromUrn('urn:li:activity:7465353935751401472'),
  FEED_UPDATE_PREFIX + 'urn:li:activity:7465353935751401472',
  'an activity URN is converted');
eq(linkedInUrlFromUrn('urn:li:ugcPost:7465353935751401472'),
  FEED_UPDATE_PREFIX + 'urn:li:ugcPost:7465353935751401472',
  'a ugcPost URN is converted');

// LinkedIn 404s on `urn:li:ugcpost`. Matching case-insensitively is a kindness
// to providers that lower-case their headers; EMITTING the input's casing back
// would produce a dead link, so the type is always re-emitted canonical.
eq(linkedInUrlFromUrn('urn:li:UGCPOST:7465353935751401472'),
  FEED_UPDATE_PREFIX + 'urn:li:ugcPost:7465353935751401472',
  'ugcPost casing is canonicalised on output, not echoed from the input');
eq(linkedInUrlFromUrn('URN:LI:SHARE:7465353935751401472'),
  FEED_UPDATE_PREFIX + 'urn:li:share:7465353935751401472',
  'an upper-cased URN is matched and re-emitted in canonical form');

// Whitespace is the one bit of sloppiness tolerated: a header value can arrive
// padded. Everything else is refused.
eq(linkedInUrlFromUrn('  urn:li:share:123  '), FEED_UPDATE_PREFIX + 'urn:li:share:123',
  'surrounding whitespace is trimmed');

console.log('\n  A2. anything that is not exactly a URN yields \'\'');

// The pattern is ANCHORED on purpose. An unanchored one would pull a URN out of
// an error message, a log line or an attacker-supplied string and launder it
// into a linkedin.com link written straight into the reader's iframe src.
for (const bad of [
  'urn:li:person:7465353935751401472',        // wrong entity type
  'urn:li:share:',                            // no id
  'urn:li:share:abc',                         // non-numeric id
  'urn:li:share:123 extra',                   // trailing junk
  'prefix urn:li:share:123',                  // leading junk
  'https://www.linkedin.com/feed/update/urn:li:share:123', // already a URL
  'urn:li:share:123\nurn:li:share:456',       // two URNs
  '{"error":"urn:li:share:123 not found"}',   // a URN inside an error payload
  'https://evil.test/urn:li:share:123',
  'not a urn',
  '',
  null,
  undefined,
  0,
  {},
  [],
]) {
  eq(linkedInUrlFromUrn(bad), '', `refused: ${JSON.stringify(bad)}`);
}

// A 500-char cap on the input means a pathological value cannot be turned into
// a pathological URL, and the anchor means a truncated one cannot match either.
eq(linkedInUrlFromUrn('urn:li:share:' + '1'.repeat(600)).length > 0, true,
  'a very long but well-formed id is still matched after the 500-char cap');
ok(linkedInUrlFromUrn('urn:li:share:' + '1'.repeat(600)).length <= FEED_UPDATE_PREFIX.length + 500,
  'the emitted URL cannot exceed the capped input length',
  'an uncapped input would write an unbounded value into a VARCHAR(500) column');

// ---------------------------------------------------------------------------
// B. validateLinkedInUrl -- unchanged behaviour, now shared
// ---------------------------------------------------------------------------
console.log('\n  B. validateLinkedInUrl');

for (const good of [
  'https://www.linkedin.com/posts/jorishaverkort_ai-loop-activity-7463536031582162944-Qb2t',
  'https://linkedin.com/in/jorishaverkort/',
  'https://www.linkedin.com/feed/update/urn:li:share:7501034244648062976',
]) {
  eq(validateLinkedInUrl(good), good, `accepted: ${good.slice(0, 52)}`);
}

// Every one of these silently becomes '' -- which is the trap. They are listed
// so the silence is at least documented and pinned.
for (const bad of [
  'http://www.linkedin.com/in/x/',            // not https
  'https://linkedin.com.evil.test/in/x/',     // suffix spoof
  'https://www.linkedin.com@evil.test/in/x/', // userinfo spoof
  'https://notlinkedin.com/in/x/',
  'https://evil.test/?u=https://www.linkedin.com/in/x/',
  'javascript:alert(1)',
  'urn:li:share:7501034244648062976',         // THE trap: meaningful, still dropped
  'www.linkedin.com/in/x/',                   // no scheme
  'not a url',
  '',
  null,
  undefined,
]) {
  eq(validateLinkedInUrl(bad), '', `dropped (silently, by design): ${JSON.stringify(bad)}`);
}

ok(validateLinkedInUrl('https://www.linkedin.com/' + 'a'.repeat(900)).length <= 500,
  'the returned value is capped at 500 chars',
  'blog_posts.linkedin_url is VARCHAR(500); a longer value would error on insert');

// ---------------------------------------------------------------------------
// C. ONE definition -- the assertion this suite exists for
// ---------------------------------------------------------------------------
console.log('\n  C. every writer uses the shared module and defines no copy');

// `blog_posts.linkedin_url` is written from all three of these.
const WRITERS = ['server.js', 'social/router.js', 'social/queue.js'];

for (const rel of WRITERS) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');

  // Depth-agnostic: server.js is at the root, the social/ files are one level
  // down, so only the tail of the specifier is fixed.
  ok(/require\(['"]\.[./]*\/?lib\/linkedInUrl['"]\)/.test(src)
    || /require\(['"](\.\.\/|\.\/)lib\/linkedInUrl['"]\)/.test(src),
    `${rel} requires lib/linkedInUrl`,
    'this writer is not on the shared rule');

  // A local declaration is the drift this suite is here to catch. Matched as a
  // declaration -- `function validateLinkedInUrl(` or an assignment to one --
  // so ordinary CALLS to the imported function do not trip it.
  ok(!/function\s+validateLinkedInUrl\s*\(/.test(src),
    `${rel} declares no local validateLinkedInUrl`,
    'a lifted copy drifts silently; that is the failure mode this replaces');
  ok(!/(const|let|var)\s+validateLinkedInUrl\s*=\s*(function|\()/.test(src),
    `${rel} assigns no local validateLinkedInUrl`,
    'a lifted copy drifts silently; that is the failure mode this replaces');
}

// ...and the definition really does live in the shared module, so the checks
// above are not passing merely because nobody validates anything any more.
const LIB_SRC = fs.readFileSync(path.join(ROOT, 'lib/linkedInUrl.js'), 'utf8');
ok(/function\s+validateLinkedInUrl\s*\(/.test(LIB_SRC),
  'lib/linkedInUrl.js is where validateLinkedInUrl is defined');
ok(LIB_SRC.includes("parsed.protocol !== 'https:'"),
  'the shared validator still enforces https');
ok(LIB_SRC.includes("'www.linkedin.com'") && LIB_SRC.includes("'linkedin.com'"),
  'the shared validator still enforces the linkedin.com host allowlist');

// ---------------------------------------------------------------------------
// D. The composition that defuses the trap
// ---------------------------------------------------------------------------
console.log('\n  D. URN -> URL -> validator');

// This is the order the worker uses. Reversed, the URN is dropped before it can
// ever become a URL and the write-back silently does nothing.
eq(validateLinkedInUrl(linkedInUrlFromUrn(PROD_URN)), FEED_UPDATE_PREFIX + PROD_URN,
  'convert-then-validate keeps the production URN');
eq(linkedInUrlFromUrn(validateLinkedInUrl(PROD_URN)), '',
  'validate-then-convert loses it -- the order is load-bearing');

// The converter emits nothing the validator would reject, so a successful
// conversion always survives the validator. Asserted over all three types
// rather than assumed from the prefix string.
for (const type of ['activity', 'share', 'ugcPost']) {
  const url = linkedInUrlFromUrn(`urn:li:${type}:7501034244648062976`);
  eq(validateLinkedInUrl(url), url, `a ${type} URL emitted here passes the validator unchanged`);
}

// ---------------------------------------------------------------------------
// E. The round trip through the SHIPPED reader
// ---------------------------------------------------------------------------
console.log('\n  E. round trip through linkedInEmbedUrl (public/js/app.js)');

const APP_JS = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');

// Lifted from the declaration through the `}` that closes it at two spaces --
// the module level of the app.js IIFE. Same technique as
// tests/linkedin-embed-url.js.
const EXTRACTOR_SRC = (/^ {2}function linkedInEmbedUrl\([^]*?^ {2}\}$/m.exec(APP_JS) || [null])[0];

ok(typeof EXTRACTOR_SRC === 'string' && EXTRACTOR_SRC.includes('embed/feed/update'),
  'linkedInEmbedUrl was lifted out of app.js',
  'the function was reindented, renamed or removed -- the round trip below would be vacuous');

let linkedInEmbedUrl = () => undefined;
if (EXTRACTOR_SRC) {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(EXTRACTOR_SRC + '\nthis.linkedInEmbedUrl = linkedInEmbedUrl;', sandbox);
  linkedInEmbedUrl = sandbox.linkedInEmbedUrl;
}

const EMBED = 'https://www.linkedin.com/embed/feed/update/urn:li:';

// The whole point: what the worker writes, the reader can render. If either
// side changes shape this fails, which is the only thing keeping two files that
// cannot import each other in agreement.
for (const [type, id] of [['share', '7501034244648062976'], ['activity', '7465353935751401472'], ['ugcPost', '7434492960064421889']]) {
  const stored = linkedInUrlFromUrn(`urn:li:${type}:${id}`);
  eq(linkedInEmbedUrl(stored), `${EMBED}${type}:${id}`,
    `a stored ${type} URL round-trips into an embed src`);
}

// And the lower-cased input still lands on a URL the reader canonicalises the
// same way, so no path can produce the urn:li:ugcpost form LinkedIn 404s on.
const storedLower = linkedInUrlFromUrn('urn:li:ugcpost:7434492960064421889');
eq(linkedInEmbedUrl(storedLower), EMBED + 'ugcPost:7434492960064421889',
  'a lower-cased ugcpost URN survives the whole trip in canonical casing');
ok(!storedLower.includes('ugcpost'),
  'the stored URL itself never contains the non-resolving lower-cased type');

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
