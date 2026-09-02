// Regression probe for the "Read it on LinkedIn" embed in the blog reader.
//
// THE BUG THIS CLOSES. openPost() used to build the iframe from the stored
// public post URL directly:
//
//     const embedUrl = post.linkedInUrl.replace(/\/$/, '');
//     ... '<iframe src="' + embedUrl + '&compact=1" ...>'
//
// LinkedIn serves those public URLs with `X-Frame-Options: sameorigin` and
// `frame-ancestors 'self' *.www.linkedin.com:*`, so snfx.nl can never frame
// one -- the reader rendered the browser's "refused to connect" panel every
// time. The only framable form is
//
//     https://www.linkedin.com/embed/feed/update/urn:li:activity:<id>
//
// which was verified against the live site to return HTTP 200 with NO
// X-Frame-Options header and `frame-ancestors *`.
//
// Note the `&compact=1` above is NOT the defect. Every URL actually stored in
// this database already carries a `?utm_source=share&...` query string, so the
// concatenation is syntactically valid on real data. It is dropped because the
// embed URL does not need it, not because it was malformed. No assertion below
// pretends otherwise.
//
// WHAT MAKES THIS EASY TO GET WRONG. Every stored URL is the /posts/ shape and
// carries BOTH a trailing 4-char hash and a query string:
//
//   /posts/<slug>-activity-<19-digit-id>-iM9x?utm_source=share&utm_medium=...
//
// A greedy or unanchored id pattern happily swallows the hash or the query, and
// the resulting embed URL 404s -- which looks exactly like the bug we just
// fixed. The fixtures below are real ids taken from the live site.
//
// Like tests/music-logged-in.js, these assertions execute the SHIPPED source --
// lifted out of public/js/app.js by pattern and evaluated in a vm sandbox --
// rather than a re-implementation, which would pass forever while the real code
// was broken.
//
// Run: node tests/linkedin-embed-url.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`); }
}

console.log('\nLinkedIn embed URL extraction\n' + '\u2500'.repeat(52));

const APP_JS = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');

// ---------------------------------------------------------------------------
// A. The extractor itself
// ---------------------------------------------------------------------------
console.log('\n  linkedInEmbedUrl (app.js)');

// Lifted from the declaration through the `}` that closes it, both at two
// spaces -- the module level of the app.js IIFE.
const EXTRACTOR_SRC = (/^ {2}function linkedInEmbedUrl\([^]*?^ {2}\}$/m.exec(APP_JS) || [null])[0];

// Anti-vacuous: without this a failed lift would leave every assertion below
// exercising an undefined function and the suite would report success while the
// extractor went unchecked.
ok(typeof EXTRACTOR_SRC === 'string' && EXTRACTOR_SRC.includes('embed/feed/update'),
  'linkedInEmbedUrl was lifted out of app.js',
  'the function was reindented, renamed or removed -- assertions below would be vacuous');

let linkedInEmbedUrl = () => undefined;
if (EXTRACTOR_SRC) {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(EXTRACTOR_SRC + '\nthis.linkedInEmbedUrl = linkedInEmbedUrl;', sandbox);
  linkedInEmbedUrl = sandbox.linkedInEmbedUrl;
}

const EMBED = 'https://www.linkedin.com/embed/feed/update/urn:li:';

// --- The shape that 100% of stored URLs actually use -----------------------
// Real ids and real query strings from the live site. The trailing `-iM9x`
// style hash and the `?utm_source=...` tail are the two things a sloppy
// pattern eats.
const REAL_URLS = [
  ['7465353935751401472', 'https://www.linkedin.com/posts/jorishaverkort_aitransformation-aistrategy-ontology-activity-7465353935751401472-iM9x?utm_source=share&utm_medium=member_desktop&rcm=ACoAAAI'],
  ['7463536031582162944', 'https://www.linkedin.com/posts/jorishaverkort_ai-loop-activity-7463536031582162944-Qb2t?utm_source=share&utm_medium=member_desktop'],
  ['7450132608333778946', 'https://www.linkedin.com/posts/jorishaverkort_platform-activity-7450132608333778946-9xLm?utm_source=share'],
  ['7434492960064421889', 'https://www.linkedin.com/posts/jorishaverkort_ontology-activity-7434492960064421889-aB3d'],
  ['7431789847826120705', 'https://www.linkedin.com/posts/jorishaverkort_strategy-activity-7431789847826120705-zZ99?utm_medium=member_desktop'],
];

for (const [id, url] of REAL_URLS) {
  const got = linkedInEmbedUrl(url);
  ok(got === EMBED + 'activity:' + id,
    `the live /posts/ shape yields the activity embed for ${id}`,
    `expected ${EMBED}activity:${id}, got ${JSON.stringify(got)}`);
}

// Stated separately because it is the single most likely regression: the id
// must stop before the hash and before the query, not run into either.
const withTail = linkedInEmbedUrl(REAL_URLS[0][1]);
ok(typeof withTail === 'string' && !/[?&]/.test(withTail),
  'the utm query string is not carried into the embed URL',
  `embed URL still contains a query: ${JSON.stringify(withTail)}`);
ok(typeof withTail === 'string' && !/-iM9x/.test(withTail),
  'the trailing post hash is not carried into the embed URL',
  `embed URL still contains the hash: ${JSON.stringify(withTail)}`);
ok(/urn:li:activity:\d{19}$/.test(String(withTail)),
  'the extracted id is exactly the 19 digits and nothing else',
  `got ${JSON.stringify(withTail)}`);

// --- Defensive shapes ------------------------------------------------------
// Zero stored URLs use these today, so they are speculative by design. They are
// asserted cheaply rather than elaborately.
console.log('\n  defensive URN shapes (not present in stored data today)');

ok(linkedInEmbedUrl('https://www.linkedin.com/feed/update/urn:li:activity:7465353935751401472/')
  === EMBED + 'activity:7465353935751401472',
  '/feed/update/urn:li:activity:<id>/ is handled');

ok(linkedInEmbedUrl('urn:li:share:7465353935751401472') === EMBED + 'share:7465353935751401472',
  'a bare urn:li:share:<id> is handled');

ok(linkedInEmbedUrl('urn:li:ugcPost:7465353935751401472') === EMBED + 'ugcPost:7465353935751401472',
  'a bare urn:li:ugcPost:<id> is handled');

// LinkedIn does not resolve a lowercased ugcpost, so the canonical casing has
// to be re-emitted rather than echoed back from the input.
ok(linkedInEmbedUrl('urn:li:ugcpost:7465353935751401472') === EMBED + 'ugcPost:7465353935751401472',
  'ugcPost casing is canonicalised, not echoed',
  'LinkedIn 404s on urn:li:ugcpost -- the type must be re-emitted in canonical form');

// --- The fallback ----------------------------------------------------------
// The whole point of returning '' is that the caller can omit the iframe. If
// this ever returns a truthy non-embed string the reader goes straight back to
// rendering "refused to connect".
console.log('\n  the no-id fallback');

for (const bad of [
  'https://www.linkedin.com/in/jorishaverkort/',
  'https://www.linkedin.com/company/microsoft/',
  'https://www.linkedin.com/posts/no-id-here',
  'https://example.com/posts/x-activity-123',
  'not a url at all',
  '',
  null,
  undefined,
]) {
  ok(linkedInEmbedUrl(bad) === '',
    `no id extractable from ${JSON.stringify(bad)} -> '' (link-only fallback)`,
    `returned ${JSON.stringify(linkedInEmbedUrl(bad))} -- a truthy value here renders a broken iframe`);
}

// A non-linkedin host that happens to match the slug pattern must not be
// promoted into a linkedin.com embed.
ok(linkedInEmbedUrl('https://evil.example/x-activity-7465353935751401472-aaaa') === '',
  'a foreign host matching the slug pattern is rejected',
  'an attacker-controlled URL would otherwise be laundered into a linkedin.com embed');

// The host check is a string pattern, so the classic ways of faking a host
// prefix are asserted explicitly rather than assumed.
for (const spoof of [
  'https://linkedin.com.evil.test/x-activity-7465353935751401472-aaaa',
  'https://www.linkedin.com.evil.test/x-activity-7465353935751401472-aaaa',
  'https://www.linkedin.com@evil.test/x-activity-7465353935751401472-aaaa',
  'https://notlinkedin.com/x-activity-7465353935751401472-aaaa',
  'https://evil.test/?u=https://www.linkedin.com/x-activity-7465353935751401472-aaaa',
]) {
  ok(linkedInEmbedUrl(spoof) === '',
    `host spoof rejected: ${spoof.slice(0, 46)}...`,
    `returned ${JSON.stringify(linkedInEmbedUrl(spoof))}`);
}

// ...while the two legitimate hosts still work.
ok(linkedInEmbedUrl('https://linkedin.com/posts/x-activity-7465353935751401472-aaaa')
  === EMBED + 'activity:7465353935751401472',
  'the apex linkedin.com host is still accepted');

// ---------------------------------------------------------------------------
// B. The call site -- the extractor is useless if openPost ignores it
// ---------------------------------------------------------------------------
console.log('\n  the blog reader call site (app.js)');

const CALLSITE_SRC = (/const embedUrl = linkedInEmbedUrl\(post\.linkedInUrl\);[^]*?readerBody\.after\(liSection\);/m
  .exec(APP_JS) || [null])[0];

ok(typeof CALLSITE_SRC === 'string' && CALLSITE_SRC.includes('<iframe'),
  'the LinkedIn section of openPost was lifted out of app.js',
  'the call site was restructured -- assertions below would be vacuous');

if (CALLSITE_SRC) {
  // The defect in one line: the raw stored URL must never reach an iframe src.
  // Scoped to the iframe expression itself -- a looser pattern would span down
  // to the discussion link, where post.linkedInUrl legitimately appears.
  const IFRAME_EXPR = (/'<iframe[^\n]*/.exec(CALLSITE_SRC) || [''])[0];
  ok(IFRAME_EXPR.length > 20,
    'the iframe expression was located inside the call site',
    'assertions below would be vacuous');
  ok(!IFRAME_EXPR.includes('post.linkedInUrl'),
    'the raw post.linkedInUrl is never used as the iframe src',
    `framing the public post URL is exactly the "refused to connect" bug: ${IFRAME_EXPR}`);
  ok(IFRAME_EXPR.includes('escapeHtml(embedUrl)'),
    'the iframe src is the escaped, extracted embed URL');

  ok(!CALLSITE_SRC.includes('compact=1'),
    'the &compact=1 suffix is gone',
    'the embed endpoint does not take it');

  // The iframe must be conditional on extraction succeeding. A test for the
  // extractor alone would pass while the reader still emitted `src=""`.
  ok(/embedUrl\s*\n?\s*\?/.test(CALLSITE_SRC) || /embedUrl\s*\?/.test(CALLSITE_SRC),
    'the iframe is emitted conditionally on embedUrl',
    'without a conditional an unparseable URL still renders an empty, broken iframe');

  ok(CALLSITE_SRC.includes('escapeHtml(embedUrl)'),
    'the embed URL is escaped before interpolation');

  ok(CALLSITE_SRC.includes('escapeHtml(post.linkedInUrl)'),
    'the discussion link href is escaped before interpolation');

  // The link is the fallback, so it must be outside the conditional.
  ok(/Join the discussion on LinkedIn/.test(CALLSITE_SRC),
    'the "Join the discussion" link is always rendered',
    'it is the entire fallback when no id can be extracted');
}

// ---------------------------------------------------------------------------
// C. CSP -- the embed is pointless if our own headers block the frame
// ---------------------------------------------------------------------------
console.log('\n  content-security-policy (server.js)');

const SERVER_JS = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const FRAME_SRC = (/frameSrc: \[[^\]]*\]/.exec(SERVER_JS) || [null])[0];

ok(typeof FRAME_SRC === 'string',
  'the frameSrc directive was lifted out of server.js',
  'the CSP block was restructured -- the assertion below would be vacuous');
ok(FRAME_SRC && FRAME_SRC.includes('https://www.linkedin.com'),
  'frameSrc still permits https://www.linkedin.com',
  'our own CSP would block the embed regardless of what LinkedIn allows');

// ---------------------------------------------------------------------------
// D. Cache busting -- app.js changed, so returning visitors must refetch it
// ---------------------------------------------------------------------------
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const appRef = /app\.js\?v=(\d+)/.exec(INDEX_HTML);
ok(appRef && Number(appRef[1]) >= 24,
  `index.html requests app.js at v>=24 (found ${appRef ? appRef[1] : 'none'})`,
  'app.js changed; returning visitors would run the cached copy and still see "refused to connect"');

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
