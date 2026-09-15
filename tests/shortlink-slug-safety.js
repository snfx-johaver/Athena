'use strict';

/**
 * SHORT LINK SLUG SAFETY.
 *
 * GET /:slug is a root-level catch-all. It sits in front of every other root
 * path and in front of the 404 handler -- and that handler has already carried
 * a soft-404 bug in this repo (see the comment at the final app.use in
 * server.js). If the reserved list is wrong, this route shadows /admin.
 *
 * Three failure modes are guarded here, and the third is the one that actually
 * bites:
 *
 *   1. The charset lets something through that should not be a slug.
 *   2. The reserved list misses a real path.
 *   3. THE REJECTION TESTS PASS BY REJECTING EVERYTHING. A validator that
 *      returned an error unconditionally would satisfy every assertion in
 *      section 3 and be completely useless. Section 4 is the control: known-good
 *      slugs MUST be accepted, and it is not optional.
 *
 * Section 5 is the drift guard. The reserved list is built from the real
 * route table, and this parses server.js to check it stayed that way. That parse
 * ASSERTS IT MATCHED SOMETHING FIRST: a regex that silently stopped matching
 * would find zero routes, conclude that every route is covered, and report
 * green -- which is the exact shape of the bug this whole file exists to stop.
 */

const fs = require('fs');
const path = require('path');

// Sources under test. Overridable so the mutation harness can point this suite
// at mutated COPIES in a temp directory instead of editing tracked source --
// the same discipline search-dispatch-once.mutations.js uses, and the reason
// that harness is safe to run in CI while the older in-place ones are not. A
// harness that rewrites lib/shortLinks.js in place would leave the tree
// corrupted if it crashed between mutate and revert.
const LIB_PATH = process.env.SHORTLINK_LIB_SRC
  || path.join(__dirname, '..', 'lib', 'shortLinks.js');

const shortLinks = require(LIB_PATH);

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

const SERVER_JS = process.env.SHORTLINK_SERVER_SRC
  || path.join(__dirname, '..', 'server.js');
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

(function main() {
  console.log('\n=== SHORT LINK SLUG SAFETY ===\n');

  // 1. THE MODULE IS REAL.
  //
  // Pin the shape before asserting behaviour, so a missing export cannot make
  // the rest of the file vacuously pass.
  console.log('1. the module exports what the rest of this file assumes');
  ok(typeof shortLinks.validateSlug === 'function', 'validateSlug is a function');
  ok(typeof shortLinks.validateTargetUrl === 'function', 'validateTargetUrl is a function');
  ok(typeof shortLinks.isReservedSlug === 'function', 'isReservedSlug is a function');
  ok(typeof shortLinks.generateSlug === 'function', 'generateSlug is a function');
  ok(shortLinks.SLUG_PATTERN instanceof RegExp, 'SLUG_PATTERN is a RegExp');
  ok(shortLinks.RESERVED_SLUGS instanceof Set, 'RESERVED_SLUGS is a Set');

  // 2. THE DERIVATION FOUND SOMETHING.
  //
  // An empty reserved set built from a wrong path and an empty reserved set
  // built from a clean route table are indistinguishable from the outside, and
  // the first one is a live shadowing hazard. Assert non-vacuity explicitly
  // before trusting any membership assertion below.
  console.log('\n2. the reserved-slug derivation is not vacuous');
  ok(shortLinks.RESERVED_SLUGS.size > 0,
    'reserved set is non-empty',
    'an empty set would let /:slug claim /admin');
  ok(shortLinks.RESERVED_SLUGS.size >= 15,
    `reserved set is substantial (got ${shortLinks.RESERVED_SLUGS.size})`,
    'a set with only the hardcoded routes would mean readdirSync contributed nothing');
  shortLinks.DERIVATION_SENTINELS.forEach((s) => {
    ok(shortLinks.RESERVED_SLUGS.has(s), `sentinel "${s}" survived derivation`);
  });

  // The derivation must actually read public/. Compare against a fresh readdir
  // rather than against a copy of the list: a hardcoded duplicate here would
  // drift in exactly the same way the thing it is checking would.
  const publicEntries = fs.readdirSync(PUBLIC_DIR);
  ok(publicEntries.length > 0,
    `readdirSync(public) returned ${publicEntries.length} entries`,
    'a zero here makes every entry assertion below vacuous');
  publicEntries.forEach((name) => {
    ok(shortLinks.RESERVED_SLUGS.has(name.toLowerCase()),
      `public/${name} is reserved`,
      'a slug spelled like a served path must be refused at creation time');
  });

  // 3. REJECTIONS.
  console.log('\n3. slugs that must be refused');
  const mustReject = [
    ['', 'empty'],
    ['   ', 'whitespace only'],
    ['admin', 'shadows the admin panel'],
    ['ADMIN', 'shadows the admin panel, different case'],
    ['Admin', 'shadows the admin panel, mixed case'],
    ['api', 'shadows the API prefix'],
    ['css', 'shadows the stylesheet tree'],
    ['js', 'shadows the script tree'],
    ['uploads', 'shadows the uploads tree'],
    ['index', 'shadows the homepage document stem'],
    ['my link', 'contains a space'],
    ['my/link', 'contains a slash'],
    ['my.link', 'contains a dot'],
    ['robots.txt', 'contains a dot and shadows a real file'],
    ['-leading', 'starts with a hyphen'],
    ['_leading', 'starts with an underscore'],
    ['слаг', 'non-ascii'],
    ['a'.repeat(65), 'too long'],
    ['my!link', 'punctuation'],
    ['my\u0000link', 'embedded NUL'],
  ];
  mustReject.forEach(([value, why]) => {
    const result = shortLinks.validateSlug(value);
    ok(!!result.error && !result.slug, `rejected: ${JSON.stringify(value)} (${why})`);
  });

  // 4. THE CONTROL. NOT OPTIONAL.
  //
  // Every assertion in section 3 is "this produced an error". A validator that
  // returned an error unconditionally satisfies all of them. These must pass, or
  // the feature rejects everything and section 3 proves nothing.
  console.log('\n4. control: slugs that MUST be accepted');
  const mustAccept = ['a', 'go', 'my-link', 'my_link', 'Link2024', '9lives', 'a'.repeat(64)];
  mustAccept.forEach((value) => {
    const result = shortLinks.validateSlug(value);
    ok(result.slug === value && !result.error,
      `accepted: ${JSON.stringify(value.length > 20 ? value.slice(0, 12) + '…' : value)}`,
      result.error || `returned ${JSON.stringify(result.slug)}`);
  });

  // The validator REJECTS; it must never COERCE. frostSlug() in server.js
  // normalises, and reusing that here would silently hand the admin a different
  // link from the one they asked for.
  const coercionCheck = shortLinks.validateSlug('My-Link');
  ok(coercionCheck.slug === 'My-Link',
    'case is preserved, not lowercased',
    'silent coercion would produce a URL the admin did not ask for');

  // 5. DESTINATION URLS. THE OPEN-REDIRECT SURFACE.
  //
  // This section exists because tests/shortlink-guard.mutations.js caught its
  // absence: disabling the protocol check entirely left the suite GREEN. The
  // reason is worth recording, because it is the subtle kind of gap.
  //
  // validateTargetUrl has two independent rejections -- an http/https protocol
  // check and a non-empty hostname check. The obvious payloads (javascript:,
  // data:) parse to an EMPTY hostname, so they were being caught by the
  // hostname check whether or not the protocol check existed at all. Every
  // payload below that targets the protocol check therefore carries a real
  // hostname, so it can ONLY be rejected by the protocol check. A test that
  // cannot distinguish which guard fired is not testing either of them.
  console.log('\n5. destination URLs that must be refused');
  const badTargets = [
    // --- Isolate the PROTOCOL check: these all parse a hostname. ---
    ['javascript://evil.com/%0aalert(1)', 'javascript: with a hostname -- real XSS payload shape'],
    ['vbscript://evil.com', 'vbscript: with a hostname'],
    ['ftp://evil.com/file', 'ftp: with a hostname'],
    ['ws://evil.com', 'ws: with a hostname'],
    ['file://server/share', 'file: with a hostname'],
    // --- Isolate the HOSTNAME check and the parse failure. ---
    ['javascript:alert(1)', 'javascript:, no hostname'],
    ['data:text/html,<script>alert(1)</script>', 'data:, no hostname'],
    ['mailto:someone@example.com', 'mailto: -- permitted by frostMarkdown safeUrl, not here'],
    // --- Relative and protocol-relative: no base is passed, so these fail to parse. ---
    ['//evil.com', 'protocol-relative'],
    ['/\\evil.com', 'backslash variant of protocol-relative'],
    ['/relative/path', 'site-relative'],
    ['evil.com', 'bare host with no scheme'],
    // --- Response splitting. ---
    ['https://ok.com/\r\nSet-Cookie: x=1', 'embedded CRLF'],
    ['https://ok.com/\nLocation: https://evil.com', 'embedded LF'],
    ['https://ok.com/\u0000', 'embedded NUL'],
    // --- Empty. ---
    ['', 'empty'],
    ['   ', 'whitespace only'],
  ];
  badTargets.forEach(([value, why]) => {
    const result = shortLinks.validateTargetUrl(value);
    ok(!!result.error && !result.url,
      `refused: ${JSON.stringify(value.length > 44 ? value.slice(0, 41) + '…' : value)} (${why})`,
      `returned ${JSON.stringify(result.url)}`);
  });

  // 6. THE CONTROL FOR SECTION 5. NOT OPTIONAL.
  //
  // Same reasoning as section 4: a validator that refused everything would
  // satisfy every assertion above.
  console.log('\n6. control: destination URLs that MUST be accepted');
  const goodTargets = [
    'https://example.com',
    'https://example.com/',
    'https://example.com/deep/path?q=1&r=2#frag',
    'http://example.com/plain-http-is-allowed',
    'https://sub.example.co.uk:8443/with-a-port',
    'https://example.com/path%20with%20encoding',
  ];
  goodTargets.forEach((value) => {
    const result = shortLinks.validateTargetUrl(value);
    ok(!!result.url && !result.error,
      `accepted: ${value}`,
      result.error || 'returned no url');
  });

  // 7. DRIFT GUARD: the reserved list still covers the real route table.
  console.log('\n7. drift guard: every root route in server.js is reserved');
  const src = fs.readFileSync(SERVER_JS, 'utf8');
  const routeRe = /^\s*app\.(?:get|post|put|delete|patch|use)\(\s*'\/([^'/:]*)/gm;
  const found = new Set();
  let m;
  while ((m = routeRe.exec(src)) !== null) {
    if (m[1]) found.add(m[1].toLowerCase());
  }

  // --- THE VACUITY CHECK. ---
  // If this regex stops matching, `found` is empty, the forEach below runs zero
  // times, and this section reports green while checking nothing. That is the
  // same silent-success shape as the soft-404 bug itself. So the parse must
  // prove it worked before its results are trusted.
  ok(found.size > 0,
    `route parse matched ${found.size} distinct root paths`,
    'ZERO means the regex broke, not that there are no routes');
  ok(found.has('api'), 'route parse found the known-present /api mount',
    'a parse that misses /api is not reading server.js correctly');
  ok(found.has('admin'), 'route parse found the known-present /admin route');

  found.forEach((route) => {
    ok(shortLinks.RESERVED_SLUGS.has(route),
      `root route /${route} is reserved`,
      'add it to ROOT_ROUTES in lib/shortLinks.js, or /:slug will shadow it');
  });

  // 6. GENERATED SLUGS GO THROUGH THE SAME GATE.
  //
  // A generator that bypassed validation would be the easiest possible way to
  // reintroduce the shadowing bug.
  console.log('\n8. generated slugs are valid and unreserved');
  const generated = Array.from({ length: 200 }, () => shortLinks.generateSlug());
  ok(generated.length === 200, 'generated a sample to test against');
  const badGenerated = generated.filter((s) => shortLinks.validateSlug(s).error);
  ok(badGenerated.length === 0,
    'every generated slug passes the same validator a typed one does',
    `${badGenerated.length} failed, e.g. ${JSON.stringify(badGenerated[0])}`);
  const ambiguous = generated.filter((s) => /[01lIO]/.test(s));
  ok(ambiguous.length === 0,
    'no ambiguous characters (0/O/1/l/I) in generated slugs',
    `these get read aloud and retyped; e.g. ${JSON.stringify(ambiguous[0])}`);
  ok(new Set(generated).size > 190,
    `generator is not degenerate (${new Set(generated).size}/200 distinct)`,
    'a constant or near-constant generator would collide constantly');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();
