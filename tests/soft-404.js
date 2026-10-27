// Regression probe for the soft-404 catch-all.
//
// THE DEFECT. The terminal handler at the bottom of server.js used to read:
//
//     app.use((req, res, next) => {
//       if (path.extname(req.path)) return res.status(404).end();
//       res.sendFile(path.join(__dirname, 'public', 'index.html'));
//     });
//
// `res.sendFile` sends an implicit 200. So every extensionless path that no
// route and no static file claimed answered `200 OK` with the entire homepage.
// Observed against https://www.snfx.nl before the fix: /zzz-no-such-path-9182,
// /admin-does-not-exist, /a/b/c/d/e, /wp-admin and /.env all returned HTTP 200
// with a byte-identical homepage body, and that body pulls a multi-megabyte
// asset payload. A scanner probing /wp-admin got a success and real bandwidth.
//
// PROVENANCE OF THE FIGURES THIS PARAGRAPH USED TO QUOTE. It read "a
// byte-identical 37,696-byte body" pulling "~11.5 MB of resources (a 6.61 MB
// fox.glb and a 3.27 MB texture among them)". Those are now prose, because
// each number needed a different caveat and none of them could be audited as
// written -- a bare integer in a comment can only be believed or re-measured.
//
//   THE BODY SIZE is a historical record, not a current fact. public/index.html
//   at ab7cdd8 (2026-09-04, the commit that added this file) is 37,734 bytes on
//   disk per `git cat-file -s`. 37,696 is that same file's UTF-16 CODE UNIT
//   count -- JS String.prototype.length, .NET String.Length -- which is why it
//   is a units figure wearing the word "byte", not a byte measurement.
//
//   It is NOT a character count, and that distinction is load-bearing rather
//   than pedantic: the file carries astral characters (emoji), each of which is
//   one character but TWO UTF-16 units, so its codepoint count is lower again.
//   Counting characters would not have produced 37,696 either.
//
//   Nor is the shortfall mostly em dashes, which is what an earlier revision of
//   this paragraph asserted. Decomposed per codepoint with Buffer.byteLength
//   measured against String.length, the emoji are the majority of the gap and
//   the em dashes a small minority of it -- and an em dash costs TWO extra
//   units-to-bytes, not one, being three bytes in UTF-8 against one UTF-16
//   unit. That earlier sentence is worth naming because it is this file's own
//   defect one level up: a correct number with a plausible causal story welded
//   on, where the story is what made it feel audited. 37,734 - 37,696 and "em
//   dashes" are both true-adjacent, so it read as derived when it was reasoned.
//   The same units-not-bytes confusion is documented in
//   tests/apps-page-routes.js, there with a CRLF half on top of it.
//
//   It must NOT be updated to today's size -- the pre-fix body never was that
//   size, and "correcting" it would turn an accurate historical observation
//   into a false present-tense claim.
//
//   THE ASSET PAYLOAD is not derivable from any commit. public/js/scene.js
//   takes mainModel and modelTexture from /api/settings/public at run time
//   (:3176 and :3180), and mainModel initialises to '' and is guarded at :3204,
//   so with no settings row no model loads through that path at all. The
//   figures record the production CONFIGURATION on the day of measurement.
//   Note also that a literal grep for 'fox.glb' cannot answer whether the
//   homepage loads it: :672 builds the path from an argument.
//
//   3.27 IS EXACT, AND ITS UNIT IS WRONG. public/images/fox.png is 3,424,858
//   bytes = 3.27 MiB, printed as MB. image/png is not compressible -- per this
//   app's own `compressible`, reached through compression@1.8.1 at server.js:18
//   -- so it is never transfer-compressed, and 3.27 can only be a RAW MiB
//   figure.
//
//   6.61 HAS NO ESTABLISHED PROVENANCE. It is not fox.glb's raw size in MB or
//   MiB (8,914,300 bytes = 8.50 MiB), it matches no file in this repository's
//   history, and no standard compression level in this application's own stack
//   reproduces it. What can be said is that under the raw-MiB reading its
//   sentence-mate forces, it would have to read 8.50 -- which is exactly what
//   public/js/scene.js:683 has said all along. The two figures inside that one
//   parenthesis could not both be right under any single interpretation.
//
// `/.env` is the non-obvious member of that set and is the reason the extension
// test is not sufficient on its own: path.extname('/.env') is '' -- a
// leading-dot name is a dotfile, not an extension -- so dotfile probes take the
// same branch as page routes. `dotfiles: 'deny'` on the static mount does not
// intercept them either; that is asserted live below rather than assumed,
// because it is the kind of thing that reads as if it should be true.
//
// This is the identical defect the /api guard four lines above already fixes,
// and tests/api-404.js already defends that half. This file defends the other
// half, and the two are deliberately separate: the /api guard must answer JSON
// and this catch-all must answer HTML, so a single probe asserting "unmatched
// paths 404" would be satisfied by a change that broke one of them.
//
// WHAT MAKES THIS PROBE NON-VACUOUS. A test that only asserted "unmatched paths
// return 404" is passed by `app.use((req, res) => res.sendStatus(404))` mounted
// at the top of the file, which would 404 the entire site. So the must-pass
// half -- the real routes and real static assets still answering 200 -- carries
// as much weight here as the must-fail half, and the live section derives the
// route list from server.js itself rather than hardcoding it, so a page route
// added later is covered without anyone remembering to update this file.

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { stripComments } = require('./helpers/stripComments');

let pass = 0;
let fail = 0;

function ok(cond, name, detail) {
  if (cond) {
    pass++;
    console.log(`  \u2713 ${name}`);
  } else {
    fail++;
    console.error(`  \u2717 ${name}`);
    if (detail) console.error(`      ${detail}`);
  }
}

function eq(actual, expected, name) {
  ok(actual === expected, `${name} (got ${JSON.stringify(actual)})`);
}

const ROOT = path.join(__dirname, '..');
const SERVER_PATH = path.join(ROOT, 'server.js');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PAGE_PATH = path.join(PUBLIC_DIR, '404.html');
const INDEX_PATH = path.join(PUBLIC_DIR, 'index.html');
const SCENE_PATH = path.join(PUBLIC_DIR, 'js', 'scene.js');

// Read for comparison, degrading to '' rather than throwing. This mirrors the
// `: 0` fallback on indexBytes below, and it is safe for the same reason: '' is
// a value the assertion underneath REFUSES, because ''.includes(anything) is
// false, so a missing file turns the presence half red. Degrading rather than
// throwing also keeps the assertion count intact -- a throw would abort the run
// and a shrunken count reads as a different kind of failure.
//
// Note carefully that '' makes every ABSENCE assertion pass. That is precisely
// why the presence half below is not optional and has no skip path.
function readOrEmpty(p) {
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
}

// Literal markers for the heavy homepage payload. Cheap second layer behind the
// allow-list further down, and still NOT the load-bearing check.
//
// WHY EACH MARKER NOW CARRIES THE FILE IT CHARACTERISES. This was a flat array,
// and two of its five entries were 'fox.glb' and 'fox.png'. Neither string
// occurs anywhere in the homepage payload: the only 'fox.glb' under public/ is
// a prose comment inside js/scene.js, and 'fox.png' is not referenced at all.
// The assets are real -- public/models/fox.glb is 8,914,300 bytes and
// public/images/fox.png is 3,424,858 bytes -- but nothing links to them, so
// "the 404 page does not mention them" was true of every possible 404 page,
// including the homepage itself. Two green ticks per run that could not go red.
//
// An absence assertion is evidence only if the marker is present in the thing
// the 404 page is supposed to be distinguishable FROM. So each entry names its
// source file, and the loop asserts presence-there before absence-here: a
// marker that stops discriminating fails loudly instead of passing quietly.
//
// The list is written down, not derived from the files it is checked against.
// Deriving it would make the presence half a tautology that no repo state could
// falsify, which is the same "the enumeration returns clean for the form you
// did not think of" failure this file already fixed once, one level up.
const HEAVY_MARKERS = [
  ['/js/app.js', 'public/index.html', INDEX_PATH],
  ['three', 'public/index.html', INDEX_PATH],
  ['scene.js', 'public/index.html', INDEX_PATH],
  // The heavy 3D payload, named the way the homepage actually names it:
  // index.html loads /js/scene.js, and scene.js builds the model URL as
  // `/models/${filename || 'helmet.glb'}`. These two replace fox.glb and
  // fox.png, which name assets that no source file ever emits.
  ['/models/', 'public/js/scene.js', SCENE_PATH],
  ['helmet.glb', 'public/js/scene.js', SCENE_PATH],
];

// Written down, not computed from HEAVY_MARKERS.length alone. If this integer
// and the table ever disagree, a comparison went missing.
const HEAVY_COMPARISONS = 10;

// The marker the live section asserts absent from 404 bodies. Held to the same
// standard as the table above, but measured in-band: see the guard at the call
// site, which requires it in a real 200 homepage body from the same app.
const LIVE_MARKER = '/js/app.js';

// The catch-all's whole purpose is to be cheap. PAGE_BYTE_CEILING is generous
// against the size 404.html actually is, so ordinary copy edits do not trip it,
// while still holding the page far below the homepage it replaced.
//
// Deliberately no integers in this sentence. Both live sizes are read with
// fs.statSync()/Buffer.byteLength and printed by the two assertions that
// enforce this -- the ceiling check and the `pageBytes < indexBytes / 4`
// comparison beneath it -- so the run output is the auditable record. Prose
// quoting "~2.3 KB", "8 KB" or "~16x smaller" can drift out of step with the
// constant on the next line and with the ratio actually enforced; a name and
// an assertion cannot.
//
// WHAT KIND OF NUMBER THIS IS, because the distinction is what keeps it from
// rotting: a budget is a DECISION, a size is a MEASUREMENT. A measurement in
// prose goes stale on its own, silently, against a world that moved -- which is
// why the sentence above refuses to quote one. A decision cannot go stale,
// because it never described the world; it changes only when someone
// deliberately changes their mind by editing the line below. That is the whole
// reason 8 KiB may be stated flat here while the page's own size may not be
// stated anywhere.
//
// ITS OWN PROVENANCE, since it is a chosen figure and this file labels chosen
// and measured figures differently. 8 KiB is a round power of two, picked, not
// derived. It is NOT a multiple of the page's size and must not be read as one:
// the ratio between them is an artefact of the page, not the reason for the
// budget, and the assertion prints that ratio live rather than fixing it here.
// The only properties this number has to have are the two named above.
//
// DO NOT TIGHTEN IT TO WHATEVER THE PAGE MEASURES TODAY. An exact-equality
// assertion, or a ceiling shaved to fit, converts the decision back into a
// measurement with CI enforcement attached: the next person to fix a typo on
// the page gets a red whose only available fix is to update the number. That is
// not a check, it is a re-pin on a schedule -- the same defect this file has
// twice had removed from its comments, rebuilt one level up and automated.
//
// WHY IT DOES NOT DUPLICATE THE ALLOW-LIST at the reference check further down.
// That one catches a REFERENCED subresource: a preload, an @import, a url(), a
// srcset. This one catches INLINED growth -- a base64 SVG or a web font pasted
// into the <style> block adds no reference at all, passes the allow-list
// perfectly clean, and destroys the page's purpose just as completely. Two
// attack shapes against one intent, so neither check subsumes the other.
const PAGE_BYTE_CEILING = 8 * 1024;

// Every construct that can make a browser fetch bytes, matched by the URL-
// bearing attribute or CSS function rather than by tag name. Tag enumeration
// is what missed <link rel=preload>; see the comment at the call site.
function references(html) {
  const refs = [];
  for (const m of html.matchAll(/\b(?:href|src|srcset|poster|data|action|content)\s*=\s*["']([^"']+)["']/gi)) {
    // srcset carries a comma-separated candidate list with descriptors.
    for (const candidate of m[1].split(',')) refs.push(candidate.trim().split(/\s+/)[0]);
  }
  for (const m of html.matchAll(/url\(\s*["']?([^"')]+)/gi)) refs.push(m[1]);
  for (const m of html.matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)/gi)) refs.push(m[1]);
  // Meta values that are prose, not URLs (charset, viewport, the robots
  // directive), are not fetches. Keep only things that look like a reference.
  return [...new Set(refs.map((r) => r.trim()).filter((r) => r && /^[./]|^[a-z][a-z0-9+.-]*:/i.test(r)))];
}

// The forms an enumeration of tag names walks straight past. Each is a real
// way to pull bytes from a same-origin path, which is why none of them would
// have been caught by "no <script>, no stylesheet <link>, no <img>, no https".
const REFERENCE_CONTROLS = [
  ['<link rel="preload" as="style" href="/css/style.css">', '/css/style.css',
    'a same-origin preload (the exact near-miss)'],
  ['<link rel="stylesheet" href="/css/style.css">', '/css/style.css',
    'a same-origin stylesheet'],
  ['<style>@import url("/css/style.css");</style>', '/css/style.css',
    'an @import inside the inline CSS'],
  ['<div style="background:url(/images/fox.png)"></div>', '/images/fox.png',
    'a CSS background image'],
  ['<video poster="/images/fox.png"></video>', '/images/fox.png',
    'a video poster'],
  ['<img srcset="/images/fox.png 2x, /images/fox.png 1x">', '/images/fox.png',
    'a srcset candidate'],
  ['<script src="/js/app.js"></script>', '/js/app.js',
    'a classic script'],
  ['<iframe src="https://example.com/x"></iframe>', 'https://example.com/x',
    'a cross-origin iframe'],
];

async function request(app, method, urlPath) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, { method, redirect: 'manual' });
    const buf = Buffer.from(await res.arrayBuffer());
    return {
      status: res.status,
      type: (res.headers.get('content-type') || '').split(';')[0],
      bytes: buf.length,
      body: buf.toString('utf8'),
    };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

// ---------------------------------------------------------------------------
// 1. THE PAGE ITSELF
// ---------------------------------------------------------------------------
function checkPage() {
  console.log('\n1. the 404 page is small, self-contained, and not the homepage');

  ok(fs.existsSync(PAGE_PATH), 'public/404.html exists',
    'the catch-all sendFiles this path -- without it every 404 becomes a 500');
  if (!fs.existsSync(PAGE_PATH)) return;

  const page = fs.readFileSync(PAGE_PATH, 'utf8');
  const pageBytes = Buffer.byteLength(page);
  const indexBytes = fs.existsSync(INDEX_PATH) ? Buffer.byteLength(fs.readFileSync(INDEX_PATH)) : 0;

  // The headroom is DERIVED in the message rather than asserted, so the output
  // says whether the budget is still a real constraint instead of only whether
  // it was met. A ceiling with 40x headroom is not enforcing anything, and that
  // is visible here without anyone re-measuring the page by hand.
  ok(pageBytes < PAGE_BYTE_CEILING,
    `the page is small: ${pageBytes} bytes of a ${PAGE_BYTE_CEILING}-byte budget` +
    `${pageBytes ? ` (${(PAGE_BYTE_CEILING / pageBytes).toFixed(1)}x headroom)` : ''}` +
    ', the budget being a chosen round figure, not a measurement of the page',
    'this is served to every scanner probe -- keep it cheap. If the page grew on ' +
    'purpose, raise the budget deliberately; never shave the budget to fit the page');

  // ANTI-VACUOUS. "Small" only means something relative to what it replaced.
  ok(indexBytes > 20000,
    `the homepage is genuinely large (${indexBytes} bytes) -- the comparison below has teeth`,
    'if index.html is tiny, "the 404 page is smaller" proves nothing');
  ok(pageBytes < indexBytes / 4,
    `the page is far smaller than the homepage it replaced (${pageBytes} vs ${indexBytes} bytes)`);

  // The specific failure being prevented: serving the homepage, whose weight is
  // the heavy 3D assets, to every bot on the internet. Cheap literal checks,
  // kept as a second layer -- but NOT the load-bearing ones, for the reason
  // spelled out below.
  let comparisons = 0;
  for (const [marker, label, sourcePath] of HEAVY_MARKERS) {
    const source = readOrEmpty(sourcePath);

    // DISCRIMINATION GUARD. Unconditional and first: no continue, no early
    // return, no filter, no skip-when-the-source-is-missing. A marker absent
    // from both files is not a passing test, it is a broken instrument, and it
    // has to say so.
    comparisons++;
    ok(source.includes(marker),
      `${label} still contains ${marker}, so asserting its absence discriminates`,
      `${marker} does not occur in ${label}, so "the 404 page does not reference ` +
      `it" is true of every possible page and proves nothing. Either the homepage ` +
      `payload changed and this marker needs replacing, or ${label} is missing.`);

    comparisons++;
    ok(!page.includes(marker), `the page does not reference ${marker}`,
      'the point of a dedicated 404 page is that it does not drag in the homepage payload');
  }

  // PINNED COUNT. A tautological guard, a marker silently skipped inside the
  // loop, and an unreadable source all change how many real comparisons
  // happened, so one integer catches all three. Both halves carry weight: the
  // product catches a skip, the literal catches an entry being quietly deleted
  // from the table.
  ok(comparisons === HEAVY_MARKERS.length * 2 && comparisons === HEAVY_COMPARISONS,
    `performed all ${HEAVY_COMPARISONS} heavy-marker comparisons (${comparisons})`,
    `expected ${HEAVY_COMPARISONS}, being ${HEAVY_MARKERS.length} markers x 2 -- ` +
    'a marker was dropped from the table, or skipped inside the loop');

  // ZERO SUBRESOURCES -- matched generically, not by enumerating tags.
  //
  // The first version of this check asserted "no <script>", "no <link
  // rel=stylesheet>", "no <img>", and "no https:// href". All four returned
  // clean, and all four would have returned clean on a page carrying
  // `<link rel="preload" href="/css/style.css">` -- a same-origin, non-
  // stylesheet, non-image, non-external reference that pulls a stylesheet two
  // orders of magnitude heavier than the document it hangs off, and so destroys
  // the entire point of a 2,268-byte page. Same for @import inside the inline
  // <style>, a url() background, a poster, or a srcset.
  //
  //   PROVENANCE OF 2,268. It is public/404.html on disk, per
  //   `git cat-file -s`, and it is that at every commit from ab7cdd8 -- the
  //   commit that added the page -- through 5.29.5. Present tense and past
  //   tense agree here, which is why this one may be stated flat.
  //
  //   This line used to read 2,345, which is not a size that file has ever had.
  //   404.html carries 77 LF line endings and no CR, and 2,268 + 77 = 2,345
  //   exactly: the signature of a BYTE-correct counter reading through a path
  //   that rewrote LF to CRLF -- a PowerShell `>` redirect, which goes via
  //   Out-File. The instrument added one byte per line and the total was then
  //   written down as the page size. It measured the read path, not the page.
  //
  //   It is NOT the artefact this file's header documents, and welding the two
  //   together would be exactly the defect that header names: a plausible
  //   causal story attached to a real number. 37,696 up there is a UTF-16 CODE
  //   UNIT count with no CRLF step. A composite instrument -- units AND CRLF --
  //   would have produced 2,343 here, not 2,345, because 404.html is 2,266
  //   UTF-16 units against 2,268 bytes (one three-byte character, costing two
  //   units-to-bytes). The two-count gap is the whole attribution: 2,345 rules
  //   the units half out.
  //
  //   THE STYLESHEET FIGURE IS NOW PROSE for the reason the header gives. This
  //   line used to say 141,606 bytes, which was exact for public/css/style.css
  //   at ab7cdd8 and has since gone stale: the same file is 158,187 bytes at
  //   5.29.5, and will be a third number by the time you read this. The
  //   argument does not rest on the digits and a comment cannot keep them true.
  //
  // An enumeration of the forms you thought of returns zero for the form you
  // did not, and the zeros read exactly like evidence. So the reference
  // extractor is generic and the assertion is an ALLOW-LIST of one: the page
  // may reference '/' and nothing else. Anything added later has to be
  // deliberate enough to edit this line.
  const refs = references(page);
  ok(refs.length === 1 && refs[0] === '/',
    `the page references exactly one URL, the homepage link (${JSON.stringify(refs)})`,
    'any other reference is a second request on every 404, and a possible CSP entry');

  // MUST-FIND CONTROL on the extractor itself. A matcher that silently returned
  // [] would make the allow-list above pass on any page at all -- which is the
  // failure mode the enumeration had, reintroduced one level up.
  console.log('\n  must-find control: the reference extractor actually deflects');
  for (const [snippet, expected, why] of REFERENCE_CONTROLS) {
    const mutated = page.replace('</body>', `${snippet}</body>`);
    ok(mutated !== page, `control injected: ${why}`,
      'the injection did not apply, so this control is not exercising anything');
    ok(references(mutated).includes(expected),
      `CONTROL: ${why} is detected as a reference`,
      `injecting ${JSON.stringify(snippet)} did not surface ${expected} -- ` +
      `the extractor is blind to this form. Found: ${JSON.stringify(references(mutated))}`);
  }

  // A 404 that search engines index is its own problem.
  ok(/name=["']robots["'][^>]*noindex/i.test(page), 'the page is marked noindex');
}

// ---------------------------------------------------------------------------
// 2. THE SOURCE: shape, position, terminality
// ---------------------------------------------------------------------------
const CATCHALL_SEND = "sendFile(path.join(__dirname, 'public', '404.html'))";

function catchAllIndex(src) {
  return src.indexOf(CATCHALL_SEND);
}

// The mutation oracle used by the controls in section 4. Returns the list of
// reasons the source is judged defective; [] means "looks correct".
function defects(src) {
  const found = [];
  const idx = catchAllIndex(src);
  if (idx === -1) {
    found.push('no catch-all sendFile of 404.html');
    return found;
  }
  const before = src.slice(0, idx);
  const region = src.slice(Math.max(0, idx - 400), idx + 200);
  if (!/res\.status\(\s*404\s*\)\s*\.sendFile\(/.test(region)) {
    found.push('the catch-all does not set status 404 before sending');
  }
  if (/res\.sendFile\(path\.join\(__dirname, 'public', 'index\.html'\)\)/.test(src.slice(idx - 400))) {
    found.push('the catch-all still sends index.html');
  }
  // The /api guard must be the LAST '/api' mount above the catch-all AND must
  // be the terminal 404-as-JSON responder. Merely asserting that some '/api'
  // mount exists is not enough: server.js mounts '/api' three times (a no-cache
  // middleware, the public payload guard, then this), so a check for mere
  // presence stays green after the guard is deleted. That is exactly what the
  // first draft of this oracle did, and control C caught it.
  const apiMounts = [...before.matchAll(/app\.use\(\s*['"]\/api['"]\s*,/g)];
  if (apiMounts.length === 0) {
    found.push('no /api guard is mounted above the catch-all');
  } else {
    const last = apiMounts[apiMounts.length - 1].index;
    const guardBody = src.slice(last, last + 200);
    if (!/res\.status\(\s*404\s*\)\s*\.json\(/.test(guardBody)) {
      found.push('the last /api mount above the catch-all is not the terminal 404-as-JSON guard');
    }
  }
  return found;
}

function checkSource() {
  console.log('\n2. server.js: the catch-all answers 404 and sits last');

  const raw = fs.readFileSync(SERVER_PATH, 'utf8');
  const src = stripComments(raw);

  // The instrument check tests/api-404.js learned the hard way: a comment
  // stripper that eats the file makes every assertion below vacuously true.
  //
  // Measured in LINES, not characters, and for the same reason as the twin
  // check in tests/api-404.js -- see the long note above assertInstrumentIsSane
  // there. Short version: `src.length > raw.length * 0.6` divides by the raw
  // file, which includes every comment character, so it fell when somebody
  // wrote a comment just as fast as when the stripper ate code. This file
  // strips the same server.js through the same stripper, so it sat on the same
  // 74-character ledge -- the ticket that found it named only api-404.js.
  //
  // stripComments leaves a line comment's newline in place, so a commented line
  // still occupies a line in src: healthy 98.96%, and 500 added comment lines
  // move it UP to 99.05%. The historical regex-mangled source scores 51.81%.
  const rawLines = raw.split('\n').length;
  const srcLines = src.split('\n').length;
  ok(srcLines > rawLines * 0.9,
    `comment stripping kept the file's lines (${srcLines}/${rawLines} = ` +
      `${((srcLines / rawLines) * 100).toFixed(2)}%, floor 90%)`);

  const idx = catchAllIndex(src);
  ok(idx > -1, 'the catch-all sendFiles public/404.html',
    'either it was reverted to index.html, or it moved and this probe needs re-aiming');
  if (idx === -1) return { src, idx };

  ok(defects(src).length === 0, 'the catch-all passes every source check',
    defects(src).join('; '));

  // The bug in one assertion: the old code called sendFile with no status.
  ok(/res\.status\(\s*404\s*\)\s*\.sendFile\(path\.join\(__dirname, 'public', '404\.html'\)\)/.test(src),
    'the status is set to 404 on the same expression that sends the page',
    'res.sendFile on its own sends an implicit 200 -- that WAS the defect');

  // index.html must no longer be reachable from the terminal handler at all.
  const tail = src.slice(idx - 500);
  ok(!tail.includes("'public', 'index.html'"),
    'the terminal handler no longer references index.html');

  // Position. The /api guard must still run first, or /api/zzz gets the HTML
  // page instead of JSON and tests/api-404.js's contract is broken from below.
  const apiGuard = [...src.matchAll(/app\.use\(\s*['"]\/api['"]\s*,/g)];
  ok(apiGuard.length > 0, 'the /api guard is still mounted');
  ok(apiGuard.length > 0 && apiGuard[apiGuard.length - 1].index < idx,
    'the /api guard is mounted ABOVE the catch-all, so /api keeps answering JSON');

  // Terminal: it must not call next(), or the request falls into the error
  // handler and the fix is inert while still looking present.
  const handler = src.slice(idx - 300, idx + 200);
  ok(!/\bnext\(\s*\)/.test(handler), 'the catch-all is terminal -- it does not call next()');

  // Extension-bearing paths keep the empty-bodied 404. A missing .png answered
  // with an HTML document is a different, smaller wrongness.
  ok(/path\.extname\(req\.path\)/.test(handler) && /res\.status\(404\)\.end\(\)/.test(handler),
    'asset paths still get an empty-bodied 404, not the HTML page');

  return { src, idx };
}

// ---------------------------------------------------------------------------
// 3. LIVE BEHAVIOUR
// ---------------------------------------------------------------------------
// The page routes are read out of server.js rather than hardcoded. The claim
// this fix rests on is "no real page is reached through the catch-all", and
// that claim is only durable if a page route added next month shows up here.
//
// A ROOT-LEVEL PARAMETERISED ROUTE IS NOT A PAGE, AND MUST NOT BE STUBBED AS
// ONE. The short-link redirect (app.get('/:slug')) matches every single-segment
// path. Registering it here as a concrete page stub -- which is what this
// function used to do, because it only filtered /api -- made the replica answer
// 200 for /wp-admin, /.env and every other unmatched single-segment path, and
// turned this suite red against a server.js that was behaving correctly. The
// replica was reproducing a soft-404 that production does not have.
//
// The real route calls next() for anything that is not a live short link, so
// the faithful model is a pass-through mounted LAST, below. That is stricter
// than omitting it: the must-fail paths below now have to survive the catch-all
// actually being in the request path, rather than being tested on a replica
// that pretends it does not exist.
const ROOT_PARAM_ROUTE = /^\/:[A-Za-z_$][\w$]*$/;

function pageRoutesFrom(src) {
  const routes = [];
  for (const m of src.matchAll(/app\.get\(\s*(\[(?:\s*['"][^'"]+['"]\s*,?)+\]|['"][^'"]+['"])/g)) {
    for (const literal of m[1].matchAll(/['"]([^'"]+)['"]/g)) {
      if (!literal[1].startsWith('/api')) routes.push(literal[1]);
    }
  }
  const unique = [...new Set(routes)];
  return {
    pages: unique.filter((r) => !ROOT_PARAM_ROUTE.test(r)),
    catchAlls: unique.filter((r) => ROOT_PARAM_ROUTE.test(r)),
  };
}

async function checkLive(src) {
  console.log('\n3. live: must-pass paths still answer, must-fail paths 404');

  const extractionControl = pageRoutesFrom("app.get(['/', '/index.html'], handler); app.get('/api/private', handler); app.get('/:slug', handler);");
  ok(JSON.stringify(extractionControl.pages) === '["/","/index.html"]'
    && JSON.stringify(extractionControl.catchAlls) === '["/:slug"]',
  'route extraction includes array aliases without admitting API or root catch-all routes as pages');
  const { pages: routes, catchAlls } = pageRoutesFrom(src);

  // ANTI-VACUOUS. If the extraction returns nothing, every must-pass assertion
  // below would be testing routes that were never registered.
  ok(routes.length >= 5, `extracted the non-API page routes from server.js (${routes.length})`,
    `found: ${JSON.stringify(routes)}`);
  for (const expected of ['/', '/sitemap.xml', '/robots.txt', '/myspace', '/admin', '/myspace/:path']) {
    ok(routes.includes(expected), `server.js still registers ${expected}`,
      'a page route disappeared, or the extraction has gone stale');
  }

  // The split must not have swallowed a real page. /myspace/:path is
  // parameterised but NOT root-level, and it is in the must-pass list above --
  // if the filter were loose enough to catch it, it would be missing from
  // `routes` and the loop above would already have failed.
  ok(!catchAlls.includes('/myspace/:path'),
    'the catch-all filter did not swallow the parameterised page route /myspace/:path');
  console.log(`  note: ${catchAlls.length} root-level catch-all route(s) modelled as pass-through: ${JSON.stringify(catchAlls)}`);

  const app = express();
  // Same options as server.js, because dotfiles:'deny' is exactly the setting
  // one would assume already handles /.env. It does not -- asserted below.
  app.use(express.static(PUBLIC_DIR, { dotfiles: 'deny', index: false, redirect: false }));
  // '/' answers with the real homepage body, exactly as server.js does --
  // app.get('/') there is sendNoStoreHtml(.../public/index.html). The other page
  // routes stay stubs because their bodies are irrelevant here, but the
  // homepage's body is the whole point: the must-fail assertions below claim a
  // 404 body is not the homepage, and that claim needs a real homepage body in
  // the same run to be measured against.
  //
  // Sent from memory rather than via res.sendFile purely to avoid adding
  // another file stream to a harness that tears servers down eagerly; the bytes
  // are identical either way.
  const indexHtml = readOrEmpty(INDEX_PATH);
  const notFoundHtml = readOrEmpty(PAGE_PATH);
  for (const route of routes) {
    if (route === '/') app.get(route, (req, res) => res.type('html').send(indexHtml));
    else app.get(route, (req, res) => res.type('html').send('<!DOCTYPE html>page'));
  }
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // The root-level catch-all, in its real position: after every page route and
  // immediately above the terminal 404 handler. It passes through, exactly as
  // the real short-link redirect does for a path that is not a live link, so
  // every must-fail assertion below is made WITH it in the request path.
  for (const route of catchAlls) app.get(route, (req, res, next) => next());

  app.use((req, res) => {
    if (path.extname(req.path)) return res.status(404).end();
    res.status(404).type('html').send(notFoundHtml);
  });

  console.log('\n  must-pass: a fix that 404s these is worse than the bug');
  let homeBody = null;
  for (const p of ['/', '/sitemap.xml', '/robots.txt', '/myspace', '/admin', '/myspace/some-sub-path']) {
    const res = await request(app, 'GET', p);
    eq(res.status, 200, `GET ${p} still answers 200`);
    // Kept for the discrimination guard below, rather than re-requesting '/'.
    if (p === '/') homeBody = res.body;
  }
  for (const p of ['/images/fox.png', '/css/style.css']) {
    const res = await request(app, 'GET', p);
    eq(res.status, 200, `GET ${p} (real static asset) still answers 200`);
    ok(res.bytes > 0, `GET ${p} returned a non-empty body (${res.bytes} bytes)`);
  }
  const api = await request(app, 'GET', '/api/health');
  eq(api.status, 200, 'GET /api/health still answers 200');
  eq(api.type, 'application/json', 'GET /api/health still answers JSON');

  console.log('\n  must-fail: unmatched paths are 404, and cheap');
  const pageBytes = Buffer.byteLength(fs.readFileSync(PAGE_PATH));

  // DISCRIMINATION GUARD for the marker used below. Same principle as the
  // marker table in section 1, but measured in-band: the marker has to be
  // present in a real 200 homepage body served by THIS app, not merely in a
  // file on disk. 'fox.glb' was the marker here, and it occurs in neither the
  // homepage nor the 404 page, so the five assertions it backed were true of
  // any body whatsoever -- including the homepage they were meant to exclude.
  //
  // homeBody is the response from the must-pass GET '/' above, deliberately
  // reused rather than re-requested: `null` if that loop ever stops fetching
  // '/', and null?.includes is not a thing, so this goes red rather than quiet.
  ok(homeBody !== null && homeBody.includes(LIVE_MARKER),
    `the live homepage body really contains ${LIVE_MARKER} ` +
    `(${homeBody === null ? 'not captured' : Buffer.byteLength(homeBody) + ' bytes'}), ` +
    'so asserting its absence from a 404 body discriminates',
    `GET / did not yield a body containing ${LIVE_MARKER}; the must-fail ` +
    'assertions below would then pass against any body at all');

  for (const p of ['/zzz-no-such-path-9182', '/wp-admin', '/.env', '/a/b/c/d/e', '/admin-does-not-exist']) {
    const res = await request(app, 'GET', p);
    eq(res.status, 404, `GET ${p} is a 404`);
    eq(res.type, 'text/html', `GET ${p} answers HTML`);
    eq(res.bytes, pageBytes, `GET ${p} returns the small 404 page, not the homepage`);
    ok(!res.body.includes(LIVE_MARKER), `GET ${p} does not drag in ${LIVE_MARKER}`);
  }

  // Stated separately because it is the assumption most likely to be made and
  // most likely to be wrong: the static mount does NOT claim /.env first.
  const dotfile = await request(app, 'GET', '/.env');
  eq(dotfile.status, 404, "dotfiles:'deny' does not intercept /.env -- the catch-all is what answers it");

  console.log('\n  the /api guard still wins over the catch-all');
  const apiMiss = await request(app, 'GET', '/api/zzz');
  eq(apiMiss.status, 404, 'GET /api/zzz is a 404');
  eq(apiMiss.type, 'application/json', 'GET /api/zzz answers JSON, not the HTML 404 page');
  ok(!apiMiss.body.includes('<!DOCTYPE'), 'GET /api/zzz does not return the HTML 404 page');

  console.log('\n  asset paths keep the empty-bodied 404');
  const asset = await request(app, 'GET', '/missing-asset-9182.png');
  eq(asset.status, 404, 'GET /missing-asset-9182.png is a 404');
  eq(asset.bytes, 0, 'GET /missing-asset-9182.png has an empty body, not an HTML document');

  // KNOWN AND ACCEPTED, pinned so it is not later mistaken for a regression.
  // '/404.html' has an extension, so express.static serves it directly with a
  // 200 before the catch-all is ever reached. The page is therefore reachable
  // at 200 as well as being the body of every 404. That is harmless -- it is a
  // static page with no data on it -- and mildly useful for eyeballing the
  // page. Asserted so that a future decision to hide it is a deliberate edit
  // here rather than a surprise.
  const direct = await request(app, 'GET', '/404.html');
  eq(direct.status, 200, 'GET /404.html is served directly by static at 200 (known, accepted)');
}

// ---------------------------------------------------------------------------
// 4. MUST-FIND CONTROLS
// ---------------------------------------------------------------------------
// Every assertion above is an instrument reading. These prove the instrument
// deflects: each one reintroduces a real variant of the bug and requires the
// oracle to name it. A probe that cannot fail is not evidence.
async function checkControls(src) {
  console.log('\n4. must-find controls: the checks detect the bug being reintroduced');

  ok(defects(src).length === 0, 'the real source is judged clean (baseline for the controls)',
    defects(src).join('; '));

  const original = `res.status(404).sendFile(path.join(__dirname, 'public', '404.html'))`;
  ok(src.includes(original), 'the control can locate the real expression to mutate',
    'the mutations below would otherwise be no-ops and pass vacuously');

  // Control A: the exact original bug -- drop the status, keep the sendFile.
  const noStatus = src.replace(original, `res.sendFile(path.join(__dirname, 'public', '404.html'))`);
  ok(noStatus !== src, 'control A mutation applied');
  ok(defects(noStatus).some((d) => d.includes('status 404')),
    'CONTROL A: dropping res.status(404) is detected',
    `an implicit-200 sendFile went unnoticed. Found: ${JSON.stringify(defects(noStatus))}`);

  // Control B: revert to serving the homepage.
  const homepage = src.replace(original, `res.status(404).sendFile(path.join(__dirname, 'public', 'index.html'))`);
  ok(homepage !== src, 'control B mutation applied');
  ok(defects(homepage).length > 0,
    'CONTROL B: reverting the catch-all to index.html is detected',
    'the probe would accept the homepage being served again');

  // Control C: the ordering half -- move the /api guard below the catch-all.
  const guardRe = /app\.use\(\s*['"]\/api['"]\s*,\s*\(req, res\) => \{[\s\S]{0,120}?\}\);/;
  const guardMatch = src.match(guardRe);
  ok(!!guardMatch, 'control C located the /api guard to remove',
    'the guard signature changed -- this control is not exercising anything');
  if (guardMatch) {
    const noGuard = src.replace(guardRe, '');
    ok(noGuard !== src, 'control C mutation applied');
    ok(defects(noGuard).some((d) => d.includes('/api')),
      'CONTROL C: removing the /api guard above the catch-all is detected',
      'unmatched /api routes would silently start returning the HTML 404 page. ' +
      `Found: ${JSON.stringify(defects(noGuard))}`);
  }

  // Control D: the behavioural half. The live section is only evidence if a
  // broken catch-all makes it go red, so build one that is broken in the
  // original way and confirm the same assertions fail.
  const brokenApp = express();
  brokenApp.get('/', (req, res) => res.send('home'));
  brokenApp.use((req, res) => {
    if (path.extname(req.path)) return res.status(404).end();
    res.type('html').send(readOrEmpty(INDEX_PATH));
  });
  const soft = await request(brokenApp, 'GET', '/zzz-no-such-path-9182');
  eq(soft.status, 200, 'CONTROL D: the pre-fix handler really does soft-404 (reproducing the bug)');
  ok(soft.bytes > 20000,
    `CONTROL D: and really does return the whole homepage (${soft.bytes} bytes)`,
    'if this were small, the "the 404 page is cheaper" claim would be untestable');
}

async function main() {
  checkPage();
  const { src, idx } = checkSource();
  if (idx > -1) {
    await checkLive(src);
    await checkControls(src);
  }

  console.log('\n' + '\u2500'.repeat(52));
  console.log(`passed ${pass}   failed ${fail}`);
  process.exitCode = fail > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error('  \u2717 the probe itself threw');
  console.error(err);
  process.exitCode = 1;
});
