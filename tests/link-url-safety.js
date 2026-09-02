'use strict';

/**
 * The link-URL guard, and specifically its BYPASSES.
 *
 * Contact socials were stored with a length clamp and nothing else, and
 * app.js interpolates the value into `href="..."`. escapeHtml is no defence:
 * `javascript:alert(1)` contains no HTML-special character, so it arrives at
 * the browser intact and becomes a working URL. The contact section is public,
 * so the payload runs for every visitor, not just the admin who planted it.
 *
 * The first fix was a DENY-list of dangerous schemes. That is the wrong shape
 * and this file exists mostly to prove the replacement is not the same mistake
 * with more entries. A test that asserts `javascript:alert(1)` is rejected and
 * stops there is WORSE than no test, because it reads as covered while
 * `java<TAB>script:alert(1)` -- which browsers happily navigate, since they
 * strip control characters before resolving the scheme -- sails through.
 *
 * So section 2 is the bypass corpus: case variation, embedded tabs/newlines/
 * control characters, leading whitespace, and the schemes a deny-list author
 * forgets (`data:`, `vbscript:`, `blob:`, `filesystem:`).
 *
 * Section 3 is the other half, and it is not optional: an allow-list can pass
 * every rejection test by rejecting EVERYTHING. The seed ships
 * `{name:'Twitter', url:'#'}` placeholders and relative links are legitimate,
 * so those must survive. A guard that blanks them has swapped a security hole
 * for silent data loss, which is the failure this whole change is about.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const linkUrl = require('../lib/linkUrl');
const contentSections = require('../lib/contentSections');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

const TAB = '\u0009';
const LF = '\u000a';
const CR = '\u000d';
const NUL = '\u0000';
const SOH = '\u0001';
const DEL = '\u007f';

(function main() {
  console.log('\n=== LINK URL SAFETY ===\n');

  // 1. THE MODULE IS REAL.
  //
  // Every assertion below is `safeLinkUrl(x) === '#'`. A module that exported
  // a function returning '#' unconditionally would pass all of section 2 and
  // none of section 3 -- but if BOTH sections were somehow satisfied by a stub
  // the suite would still be worthless, so pin the shape first.
  console.log('1. the module exports what the rest of this file assumes');
  ok(typeof linkUrl.safeLinkUrl === 'function', 'safeLinkUrl is a function');
  ok(typeof linkUrl.isSafeLinkUrl === 'function', 'isSafeLinkUrl is a function');
  ok(typeof linkUrl.resolveScheme === 'function', 'resolveScheme is a function');
  ok(Array.isArray(linkUrl.SAFE_SCHEMES) && linkUrl.SAFE_SCHEMES.length >= 3,
    'SAFE_SCHEMES is a non-trivial array',
    `got ${JSON.stringify(linkUrl.SAFE_SCHEMES)}`);
  ok(linkUrl.PLACEHOLDER === '#',
    'rejection yields the inert placeholder the seed already uses',
    'blanking would make the row vanish and read as a data-loss bug');

  // The allow-list is exactly three schemes. Stated explicitly so that adding
  // a fourth is a deliberate edit to this line rather than a quiet widening.
  ok(JSON.stringify(linkUrl.SAFE_SCHEMES.slice().sort()) ===
     JSON.stringify(['http:', 'https:', 'mailto:']),
    'the allow-list is http, https and mailto -- and nothing else',
    `got ${JSON.stringify(linkUrl.SAFE_SCHEMES)}`);

  // 2. THE BYPASS CORPUS.
  //
  // Each of these is a real technique, not a theoretical one. The comment on
  // each group says WHY the browser would have navigated it.
  console.log('\n2. dangerous URLs are refused, including the evasions');

  const BLOCKED = [
    // Plain.
    ['javascript:alert(1)', 'the obvious one'],
    ['vbscript:msgbox(1)', 'a second script scheme a deny-list must remember'],
    ['data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'data: renders attacker HTML in the page origin'],
    ['blob:https://evil.example/abc', 'blob: is not a navigable author URL here'],
    ['filesystem:https://evil.example/temporary/x', 'filesystem: likewise'],
    ['file:///etc/passwd', 'file: is not something an author link should reach'],

    // Case. URL schemes are case-insensitive, so a lowercase-only comparison
    // against the raw string misses all of these.
    ['JAVASCRIPT:alert(1)', 'upper case'],
    ['JaVaScRiPt:alert(1)', 'mixed case'],
    ['Data:text/html,<script>alert(1)</script>', 'mixed case data:'],

    // Embedded control characters. Browsers strip these BEFORE resolving the
    // scheme, so the string that reaches the URL parser is `javascript:`.
    [`java${TAB}script:alert(1)`, 'embedded tab'],
    [`java${LF}script:alert(1)`, 'embedded newline'],
    [`java${CR}script:alert(1)`, 'embedded carriage return'],
    [`java${NUL}script:alert(1)`, 'embedded NUL'],
    [`ja${TAB}va${LF}script:alert(1)`, 'several, interleaved'],
    [`data:text/ht${TAB}ml,<script>alert(1)</script>`, 'control char inside data:'],

    // Leading junk. Same reason: stripped before parsing.
    ['   javascript:alert(1)', 'leading spaces'],
    [`${SOH}javascript:alert(1)`, 'leading control character'],
    [`${TAB}javascript:alert(1)`, 'leading tab'],
    [`${LF}${LF}javascript:alert(1)`, 'leading newlines'],
    [`${DEL}javascript:alert(1)`, 'leading DEL'],
    [`  ${TAB}JaVa${LF}ScRiPt:alert(1)`, 'all of the above at once'],
  ];

  BLOCKED.forEach(([input, why]) => {
    const out = linkUrl.safeLinkUrl(input);
    ok(out === '#', `rejected: ${why}`,
      `safeLinkUrl(${JSON.stringify(input)}) returned ${JSON.stringify(out)}`);
    ok(linkUrl.isSafeLinkUrl(input) === false, `  ...and isSafeLinkUrl agrees: ${why}`);
  });

  // 3. THE ANTI-VACUOUS HALF.
  //
  // Without these, "return '#' always" is a passing implementation.
  console.log('\n3. legitimate URLs are untouched');

  const ALLOWED = [
    ['', '', 'empty stays empty rather than becoming a live "#" link'],
    ['#', '#', 'the seed placeholder survives -- this is why not a naive allow-list'],
    ['#contact', '#contact', 'a bare fragment carries no scheme'],
    ['/about', '/about', 'a site-relative path'],
    ['/apps/tubeqr/', '/apps/tubeqr/', 'a site-relative directory'],
    ['about.html', 'about.html', 'a document-relative path'],
    ['https://github.com/snfx', 'https://github.com/snfx', 'ordinary https'],
    ['http://192.168.1.10:8096', 'http://192.168.1.10:8096', 'plain http, with a port'],
    ['mailto:joris@example.com', 'mailto:joris@example.com', 'mailto'],
    ['HTTPS://Example.com/Path', 'HTTPS://Example.com/Path',
      'scheme case does not matter for a SAFE scheme either'],
    ['https://example.com/a?b=c&d=e#f', 'https://example.com/a?b=c&d=e#f',
      'query and fragment are not mangled'],
    ['https://example.com/path with space', 'https://example.com/path with space',
      'whitespace INSIDE a safe URL is left alone -- it is only ignored when '
      + 'deciding what the scheme is'],
    ['  https://example.com  ', 'https://example.com', 'surrounding whitespace is trimmed'],
  ];

  ALLOWED.forEach(([input, expected, why]) => {
    const out = linkUrl.safeLinkUrl(input);
    ok(out === expected, `allowed: ${why}`,
      `safeLinkUrl(${JSON.stringify(input)}) returned ${JSON.stringify(out)}, `
      + `expected ${JSON.stringify(expected)}`);
  });

  // A guard that rejected everything would have failed above; state the
  // aggregate anyway so the count itself is load-bearing.
  const survivors = ALLOWED.filter(([input]) => linkUrl.safeLinkUrl(input) !== '#').length;
  ok(survivors >= ALLOWED.length - 1,
    'all but the literal "#" case pass through unchanged',
    `${survivors}/${ALLOWED.length} survived`);

  // 3b. THE SHAPES THAT ARE ACTUALLY IN PRODUCTION.
  //
  // The corpus above is invented, and an invented corpus can agree with an
  // invented implementation while breaking the live site. These four are the
  // real stored values, read off the running instance: three contact socials
  // and one representative infra link.
  //
  // The infra one is the dangerous case for a scheme allow-list. It is plain
  // `http:`, on a bare LAN IP, on a non-standard port -- so an allow-list that
  // required https, or insisted on a resolvable hostname, or assumed the
  // default port, would blank Joris's infrastructure panel while every test on
  // the shipped seed carried on passing. There is no `#` placeholder anywhere
  // in the live data, so nothing else would have caught it either.
  console.log('\n3b. the values actually stored in production survive');

  const LIVE = [
    ['https://www.linkedin.com/in/jorishaverkort/', 'contact social: LinkedIn'],
    ['https://github.com/snfx-johaver', 'contact social: GitHub'],
    ['http://192.168.1.2:8002', 'infra link: plain http on a LAN IP with a port'],
  ];

  LIVE.forEach(([input, why]) => {
    ok(linkUrl.safeLinkUrl(input) === input, `live value untouched -- ${why}`,
      `safeLinkUrl(${JSON.stringify(input)}) returned `
      + `${JSON.stringify(linkUrl.safeLinkUrl(input))}`);
  });

  // The infra links take a second, stricter route on the way to disk. Prove the
  // live shape survives THAT too, since it is the one the migration rewrites.
  const liveInfra = contentSections.sanitizeInfraLinks(
    [{ name: 'Docs', url: 'http://192.168.1.2:8002', icon: '\u{1F4BE}' }]);
  ok(liveInfra[0].url === 'http://192.168.1.2:8002',
    'and the infra sanitiser keeps it as well',
    `stored ${JSON.stringify(liveInfra[0].url)} -- a blank here empties the Systems panel`);

  // 3c. THE CARVE-OUTS ARE WRITTEN DOWN, EVEN THOUGH THEY ARE REDUNDANT.
  //
  // '#', '#anchor' and '/about' are permitted twice over: once by the explicit
  // fast path, and again by the rule that a value naming no scheme cannot name
  // a dangerous one. Deleting the fast path therefore changes no behaviour, so
  // no behavioural assertion can defend it -- I mutated it away and every test
  // still passed.
  //
  // It is kept anyway, and pinned HERE rather than by behaviour, because it is
  // the stated intent of the guard. Without it the placeholder case rests
  // entirely on resolveScheme continuing to return '' for a leading '#' or '/',
  // which is a property of a regex somebody could reasonably tighten later
  // while believing the carve-out still had their back.
  //
  // Named for what it proves: the source says it, not that removing it breaks.
  const GUARD_SRC = fs.readFileSync(
    path.join(__dirname, '..', 'public', 'utils', 'linkUrl.js'), 'utf8');
  ok(/raw\.charAt\(0\) === '#' \|\| raw\.charAt\(0\) === '\/'/.test(GUARD_SRC),
    'the placeholder and relative carve-outs are still spelled out in the source',
    'redundant with the schemeless rule today -- but it is the stated intent, and '
    + 'removing it leaves the seed placeholders resting on SCHEME_RE never being tightened');
  ok(/if \(scheme === ''\) return true;/.test(GUARD_SRC),
    'and so is the schemeless rule that currently backs them up',
    'if BOTH go, "#" and "/about" start resolving to the reject branch');

  // 4. NON-STRINGS DO NOT THROW.
  //
  // The sanitiser is fed whatever JSON.parse produced. A throw here is a 500
  // on a request that should be a 200 with a cleaned value.
  console.log('\n4. hostile types are coerced, not thrown on');
  [null, undefined, 0, 42, true, false, {}, [], { toString: () => 'javascript:alert(1)' }]
    .forEach(v => {
      let out, threw = false;
      try { out = linkUrl.safeLinkUrl(v); } catch (e) { threw = true; }
      ok(!threw, `no throw for ${Object.prototype.toString.call(v)}`);
      ok(typeof out === 'string', `  ...and returns a string for ${Object.prototype.toString.call(v)}`);
    });
  ok(linkUrl.safeLinkUrl({ toString: () => 'javascript:alert(1)' }) === '#',
    'an object whose toString is a payload is still caught',
    'String(x) runs the payload getter, so the check must happen after coercion');

  // 5. THE SANITISER ACTUALLY USES IT.
  //
  // The module could be perfect and never called. Drive the real socials
  // sanitiser, which is what PUT /api/admin/content reaches.
  console.log('\n5. sanitizeSocials applies the guard');
  const { socials } = contentSections.sanitizeSocials([
    { name: 'Evil', url: 'javascript:alert(1)' },
    { name: 'Sneaky', url: `java${TAB}script:alert(1)` },
    { name: 'Twitter', url: '#' },
    { name: 'GitHub', url: 'https://github.com/snfx' },
    { name: 'Mail', url: 'mailto:a@b.co' },
  ], '');
  ok(socials[0].url === '#', 'a javascript: social is neutralised on write');
  ok(socials[1].url === '#', 'and so is the tab-obfuscated variant');
  ok(socials[2].url === '#', 'the seed placeholder is preserved');
  ok(socials[3].url === 'https://github.com/snfx', 'a real link is untouched');
  ok(socials[4].url === 'mailto:a@b.co', 'and so is mailto');

  // 6. THE RENDERER APPLIES IT TOO.
  //
  // This is the point Joris pushed on and it is the important one: sanitising
  // on write does nothing for rows ALREADY in content.json, and there is no
  // migration for them. A stored-XSS fix whose premise is "the value may
  // already be stored" cannot be write-only.
  console.log('\n6. app.js sanitises at the point of interpolation');
  const APP_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');

  ok(/href="\$\{escapeHtml\(href\)\}"/.test(APP_SRC),
    'the contact social href interpolates a checked value, not s.url',
    'escapeHtml alone cannot make an href safe');
  ok(/const href = window\.snfxLinkUrl\.safeLinkUrl\(s\.url\)/.test(APP_SRC),
    'and that value comes from the shared guard');
  ok(!/href="\$\{escapeHtml\(s\.url\)\}"/.test(APP_SRC),
    'the old unchecked interpolation is gone',
    'if this fires, the fix was added alongside the bug rather than replacing it');
  ok(/escapeHtml\(window\.snfxLinkUrl\.safeLinkUrl\(link\.url\)\)/.test(APP_SRC),
    'the infra card href is guarded as well');

  // 7. ONE IMPLEMENTATION, TWO CONSUMERS.
  //
  // lib/featureDefaults.js exists in this repo because a defaults literal had
  // been copied and the copies drifted. Do not repeat it: the browser file is
  // the implementation and the lib file must be the same object.
  console.log('\n7. client and server share one implementation');
  const BROWSER_PATH = path.join(__dirname, '..', 'public', 'utils', 'linkUrl.js');
  ok(fs.existsSync(BROWSER_PATH), 'public/utils/linkUrl.js exists');
  ok(require.resolve('../lib/linkUrl') !== require.resolve('../public/utils/linkUrl'),
    'they are distinct files');
  ok(require('../lib/linkUrl') === require('../public/utils/linkUrl'),
    'but lib/linkUrl.js re-exports the browser module rather than copying it',
    'two copies is exactly the bug lib/featureDefaults.js was created to fix');

  // And prove the browser build works as a browser global, since that is the
  // form app.js consumes -- a Node-only module would leave window.snfxLinkUrl
  // undefined and every href would throw at render time.
  const sandbox = { window: {}, globalThis: undefined };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(BROWSER_PATH, 'utf8'), sandbox, { filename: 'linkUrl.js' });
  ok(sandbox.snfxLinkUrl && typeof sandbox.snfxLinkUrl.safeLinkUrl === 'function',
    'loaded as a plain <script> it defines snfxLinkUrl on the global',
    'app.js calls window.snfxLinkUrl.safeLinkUrl at render time');
  ok(sandbox.snfxLinkUrl.safeLinkUrl(`java${TAB}script:alert(1)`) === '#',
    'and the browser copy blocks the same bypasses');
  ok(sandbox.snfxLinkUrl.safeLinkUrl('#') === '#'
    && sandbox.snfxLinkUrl.safeLinkUrl('/about') === '/about',
    'and permits the same placeholders');

  // 8. BOTH PAGES LOAD IT BEFORE THE CODE THAT CALLS IT.
  console.log('\n8. the script is on the pages that need it');
  [
    ['public/index.html', '/js/app.js'],
    ['public/admin/index.html', '/js/admin.js'],
  ].forEach(([rel, consumer]) => {
    const html = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    const guardAt = html.indexOf('/utils/linkUrl.js');
    const consumerAt = html.indexOf(consumer);
    ok(guardAt !== -1, `${rel} loads /utils/linkUrl.js`);
    ok(consumerAt !== -1, `${rel} loads ${consumer}`);
    ok(guardAt !== -1 && consumerAt !== -1 && guardAt < consumerAt,
      `${rel} loads the guard BEFORE ${consumer}`,
      'a later tag would leave window.snfxLinkUrl undefined at first render');
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();
