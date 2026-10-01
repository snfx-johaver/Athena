// Mutation control for tests/api-404.js -- both directions.
//
// Most mutation controls in this repository ask one question: does the guard go
// RED when the property it protects is removed? This one asks two, because the
// defect it was written for was the other kind.
//
// assertInstrumentIsSane() in tests/api-404.js used to read
// `src.length > raw.length * 0.6`. The denominator is the RAW file, comments
// included, and server.js is 39.98% comment by character. So the ratio fell
// when the stripper ate code -- which is the thing it exists to detect -- and
// fell exactly as fast when somebody wrote a comment, which is not a defect at
// all. On 2026-09-21 it stood at 60.0174% against a 60% floor: SEVENTY-FOUR
// characters of added comment away from red, a figure this control re-measures
// on every run rather than trusting. A small comment block turned it red. No
// behaviour had changed; nothing had regressed; the guard had quietly become a
// budget on how much you were allowed to explain yourself. tests/soft-404.js
// carried a byte-identical copy of the same check against the same file.
//
// A guard that fires on a non-event trains people to ignore it, which destroys
// the guard it was supposed to be. So there are two arms here and both are
// load-bearing:
//
//   GREEN ARM -- comments are not a regression. Adds comment volume to
//   server.js and requires both probes to stay green. On its own this proves
//   nothing: a mutation too small to have broken the old check would pass
//   trivially. So every green mutation also RE-COMPUTES THE RETIRED METRIC and
//   must demonstrate the old check would have gone red on it. A control that
//   cannot fail has not passed.
//
//   RED ARM -- the guard still guards. Removes, relocates, neuters and
//   mis-codes the terminal '/api' 404 handler and requires tests/api-404.js to
//   fail on every one. Without this the change above would only prove a test
//   can be made to stop failing, which is a different and much cheaper thing.
//
// ANCHOR UNIQUENESS. Every red mutation asserts its anchor occurs exactly once
// before applying it. server.js mounts '/api' twice -- an early no-cache
// middleware taking (req, res, next) and the terminal guard taking (req, res)
// -- and its own comments quote route registrations verbatim while explaining
// them. A first-match replace here edits the wrong mount or edits prose. Prose
// that quotes code is a decoy for any text-level mutation.
//
// server.js is pure LF in this checkout despite core.autocrlf=true, but the
// anchors tolerate \r?\n anyway: a bare \n that silently matches nothing would
// be reported as ANCHOR rather than as a pass, and that is only true because
// uniqueness is checked.
//
// Restores through tests/helpers/restoreFile.js, which retries the write and
// reads it back before believing it. `finally` guarantees only that a restore
// is ATTEMPTED; on a OneDrive-synced Windows checkout the restore write is
// itself what can throw.
//
// Run: node tests/api-404.mutations.js

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');
const { stripComments } = require('./helpers/stripComments');

const ROOT = path.join(__dirname, '..');
const SERVER = path.join(ROOT, 'server.js');
const API404 = path.join(__dirname, 'api-404.js');
const SOFT404 = path.join(__dirname, 'soft-404.js');

const original = fs.readFileSync(SERVER, 'utf8');

// The check this file exists to retire, kept here and nowhere else: it is the
// evidence that each green mutation is big enough to matter. If it is ever
// deleted, the green arm becomes decorative.
const RETIRED_FLOOR = 0.6;
const retiredRatio = (text) => stripComments(text).length / text.length;

// Mirrors ROUTE_RE in tests/api-404.js. Used to show that the retired
// `srcRoutes === rawRoutes` arm would also have gone red on commented-out code.
const ROUTE_RE = /app\.(get|post|put|delete|patch|all)\(\s*['"]\/api\//g;
const countRoutes = (text) => (text.match(new RegExp(ROUTE_RE.source, 'g')) || []).length;

function run(guard) {
  try {
    execFileSync(process.execPath, [guard], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' });
    return 0;
  } catch (e) {
    return typeof e.status === 'number' ? e.status : -1;
  }
}

// Insert after the first line, which is itself a comment, so the payload lands
// above `require('dotenv')` and cannot change what the file does.
const insert = (text, payload) => text.replace('\n', `\n${payload}\n`);

const lines = (n, tag) =>
  Array.from({ length: n }, (_, i) => `// ${tag} ${i + 1}: explaining something worth explaining.`).join('\n');

const block = (n, tag) =>
  ['/*', ` * ${tag}`, ...Array.from({ length: n }, (_, i) => ` * line ${i + 1}`), ' */'].join('\n');

// Commentary that quotes route registrations. server.js already does this --
// `app.use(` occurs 22 times in raw and 20 in src, `function` 98 and 93 -- so
// this is the shape of the false red the retired equality arm was one comment
// away from at all times.
const quotedRoutes = (n) =>
  Array.from(
    { length: n },
    (_, i) => `// Retired in 5.x: app.get('/api/legacy-${i + 1}', legacyHandler);`
  ).join('\n');

const commentsPastRetiredLedge = (text) => {
  let count = 1;
  while (retiredRatio(insert(text, lines(count, 'measured note'))) > RETIRED_FLOOR) {
    count += 1;
  }
  return lines(count, 'measured note');
};

const GREEN = [
  ['comment lines sized past the currently measured retired ledge', commentsPastRetiredLedge],
  ['a hundred added comment lines', lines(100, 'note')],
  ['five hundred added comment lines', lines(500, 'note')],
  ['a two-hundred-line block comment (collapses to one space, so it is the only shape that erodes a LINE ratio)', block(200, 'design note')],
  ['sixty comment lines that quote /api route registrations', quotedRoutes(60)],
];

// [label, anchor, apply]. The anchor must match exactly once in the original.
const GUARD_BLOCK =
  /app\.use\('\/api', \(req, res\) => \{\r?\n  res\.status\(404\)\.json\(\{ error: 'Not found' \}\);\r?\n\}\);/;
const SPA_LINE =
  /  res\.status\(404\)\.sendFile\(path\.join\(__dirname, 'public', '404\.html'\)\);/;

const RED = [
  ['the guard is deleted outright',
    GUARD_BLOCK,
    (s) => s.replace(GUARD_BLOCK, '')],

  // The decoy. indexOf on the raw file would still find every token of the
  // guard; only a probe reading stripped source notices it stopped executing.
  // This is the exact state in which the pre-scanner version of api-404.js
  // reported all green.
  ['the guard is commented out rather than removed',
    GUARD_BLOCK,
    (s) => s.replace(GUARD_BLOCK, (m) => m.split('\n').map((l) => `// ${l}`).join('\n'))],

  ['the guard calls next() instead of answering, so requests fall through to the SPA',
    GUARD_BLOCK,
    (s) => s.replace(GUARD_BLOCK, "app.use('/api', (req, res, next) => {\n  next();\n});")],

  // Present, terminal, JSON -- and a success. This is precisely the failure the
  // comment above the guard in server.js describes: a removed endpoint looks
  // like a success to any client checking res.ok.
  ['the guard answers 200 instead of 404',
    GUARD_BLOCK,
    (s) => s.replace(GUARD_BLOCK, "app.use('/api', (req, res) => {\n  res.status(200).json({ error: 'Not found' });\n});")],

  ['the guard answers with HTML instead of JSON',
    GUARD_BLOCK,
    (s) => s.replace(GUARD_BLOCK, "app.use('/api', (req, res) => {\n  res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));\n});")],

  ['the prefix mount is "tidied" back into the Express-4-only /api/* wildcard',
    GUARD_BLOCK,
    (s) => s.replace(GUARD_BLOCK, "app.all('/api/*', (req, res) => {\n  res.status(404).json({ error: 'Not found' });\n});")],

  ['the guard is hoisted above the real /api routes, where it swallows the API',
    GUARD_BLOCK,
    (s) => insert(s.replace(GUARD_BLOCK, ''), "app.use('/api', (req, res) => {\n  res.status(404).json({ error: 'Not found' });\n});")],

  ['the guard is pushed below the terminal catch-all, which then wins and serves HTML',
    GUARD_BLOCK,
    (s) =>
      s
        .replace(GUARD_BLOCK, '')
        .replace(SPA_LINE, (m) => `${m}\napp.use('/api', (req, res) => {\n  res.status(404).json({ error: 'Not found' });\n});`)],
];

let bad = 0;
let greenOk = 0;
let caught = 0;

console.log('\napi 404 guard -- mutation control (both directions)\n');

try {
  const baseApi = run(API404);
  const baseSoft = run(SOFT404);
  console.log(`  baseline (unmutated): api-404 rc=${baseApi}, soft-404 rc=${baseSoft}`);
  if (baseApi !== 0 || baseSoft !== 0) {
    console.log('\n  BASELINE IS NOT GREEN -- no result below would mean anything.');
    process.exit(2);
  }

  // THE LEDGE, MEASURED RATHER THAN ASSERTED.
  //
  // "Headroom" is ambiguous here and the ambiguity is worth one paragraph: the
  // stripped file sits N characters above the floor, but adding a comment does
  // not remove stripped characters -- it inflates the denominator. The two
  // numbers are different and only the second one answers "how much comment
  // buys a red?". Binary search for the smallest single comment line that
  // flips the retired check, through the real stripper, and verify BOTH sides:
  // one character shorter must still be green, or the search found nothing.
  const baseRatio = retiredRatio(original);
  const probeAt = (n) => retiredRatio(insert(original, `//${'x'.repeat(n)}`));
  let lo = 0;
  let hi = 4096;
  if (probeAt(hi) > RETIRED_FLOOR) {
    console.log('  LEDGE SEARCH FAILED -- 4096 characters of comment did not flip the retired check.');
    process.exit(2);
  }
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (probeAt(mid) > RETIRED_FLOOR) lo = mid;
    else hi = mid;
  }
  const greenSide = probeAt(lo);
  const redSide = probeAt(hi);
  if (!(greenSide > RETIRED_FLOOR && redSide <= RETIRED_FLOOR)) {
    console.log('  LEDGE SEARCH INCOHERENT -- both sides agreed, so the boundary was never found.');
    process.exit(2);
  }

  console.log(
    `  retired metric on the unmutated file: ${(baseRatio * 100).toFixed(4)}% ` +
      `against a ${RETIRED_FLOOR * 100}% floor`
  );
  console.log(
    `    ${stripComments(original).length - Math.ceil(RETIRED_FLOOR * original.length)} stripped characters above the floor, but that is not the budget;`
  );
  console.log(
    `    the budget is ${hi + 3} characters of added comment: ` +
      `${lo + 3} chars leaves ${(greenSide * 100).toFixed(4)}% (green), ` +
      `${hi + 3} chars gives ${(redSide * 100).toFixed(4)}% (RED)\n`
  );

  console.log('  GREEN ARM -- writing comments is not a regression\n');
  for (const [label, payloadValue] of GREEN) {
    const payload = typeof payloadValue === 'function'
      ? payloadValue(original)
      : payloadValue;
    const mutated = insert(original, payload);
    if (mutated === original) {
      console.log(`  \u2717 ANCHOR  ${label} -- payload did not land`);
      bad += 1;
      continue;
    }

    // Teeth: the retired check must have gone red on this, or "stays green"
    // below is measuring nothing.
    const ratio = retiredRatio(mutated);
    const wouldHaveBeenRed = ratio <= RETIRED_FLOOR;
    const rawRoutes = countRoutes(mutated);
    const srcRoutes = countRoutes(stripComments(mutated));
    const equalityBroken = rawRoutes !== srcRoutes;

    if (!wouldHaveBeenRed && !equalityBroken) {
      console.log(
        `  \u2717 TOOTHLESS ${label} -- retired check would have stayed green ` +
          `(${(ratio * 100).toFixed(4)}%), so this proves nothing`
      );
      bad += 1;
      continue;
    }

    writeMutation(SERVER, mutated, { restoreTo: original });
    const rcApi = run(API404);
    const rcSoft = run(SOFT404);
    restoreFile(SERVER, original);

    const retired = [
      wouldHaveBeenRed ? `char ratio ${(ratio * 100).toFixed(4)}% < ${RETIRED_FLOOR * 100}%` : null,
      equalityBroken ? `srcRoutes ${srcRoutes} !== rawRoutes ${rawRoutes}` : null,
    ]
      .filter(Boolean)
      .join(', ');

    if (rcApi === 0 && rcSoft === 0) {
      greenOk += 1;
      console.log(`  \u2713 GREEN   ${label}`);
      console.log(`            retired check would have gone RED here: ${retired}`);
    } else {
      console.log(
        `  \u2717 RED     ${label} -- api-404 rc=${rcApi}, soft-404 rc=${rcSoft}; ` +
          'a comment is still a regression'
      );
      bad += 1;
    }
  }

  console.log('\n  RED ARM -- the guard still guards\n');
  for (const [label, anchor, apply] of RED) {
    const global = new RegExp(anchor.source, anchor.flags.includes('g') ? anchor.flags : `${anchor.flags}g`);
    const hits = (original.match(global) || []).length;
    if (hits !== 1) {
      // An anchor matching 0 times tested nothing; 2+ may have edited the
      // wrong '/api' mount or a comment quoting it.
      console.log(`  \u2717 ANCHOR  ${label} -- matches ${hits}x, mutation not applied`);
      bad += 1;
      continue;
    }
    const mutated = apply(original);
    if (mutated === original) {
      console.log(`  \u2717 ANCHOR  ${label} -- replacement was a no-op`);
      bad += 1;
      continue;
    }

    writeMutation(SERVER, mutated, { restoreTo: original });
    const rc = run(API404);
    restoreFile(SERVER, original);

    if (rc !== 0) {
      caught += 1;
      console.log(`  \u2713 CAUGHT  ${label} (rc=${rc})`);
    } else {
      console.log(`  \u2717 MISSED  ${label} -- guard stayed green`);
      bad += 1;
    }
  }
} finally {
  // Retried and verified, not merely attempted. A restore that cannot land
  // exits non-zero naming the `git checkout --` that repairs server.js.
  restoreFile(SERVER, original);
}

const clean = fs.readFileSync(SERVER, 'utf8') === original;
console.log(`\n  restored cleanly : ${clean}`);
console.log(`  green arm        : ${greenOk}/${GREEN.length} comment mutations stayed green`);
console.log(`  red arm          : ${caught}/${RED.length} guard mutations caught\n`);

process.exit(clean && bad === 0 && greenOk === GREEN.length && caught === RED.length ? 0 : 1);
