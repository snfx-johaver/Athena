#!/usr/bin/env node
'use strict';

// ---------------------------------------------------------------------------
// Mutation control for the short-link guards:
//   tests/shortlink-slug-safety.js
//   tests/shortlink-redirect-safety.js
//
// A suite that passes proves nothing on its own; it has to be capable of
// failing. This harness writes each defect those suites claim to guard back
// into COPIES of lib/shortLinks.js and server.js, and requires the relevant
// suite to go red against each one.
//
// IT NEVER TOUCHES TRACKED SOURCE. The copies live in os.tmpdir() and the
// suites are pointed at them through SHORTLINK_LIB_SRC / SHORTLINK_SERVER_SRC,
// which is why this harness is safe to enrol in test:unit while the older
// in-place harnesses are not: there is no window in which a crash leaves
// lib/shortLinks.js or server.js mutated. The SHA-256 of both real files is
// taken before and after anyway, because "it should not have been modified"
// and "it was not modified" are different claims -- and the house rule is that
// a copy is verified by hash, never by an exit code and never by a byte count.
//
// The sandbox also mirrors the ENTRY NAMES of public/ into <tmp>/public, so
// buildReservedSlugs() derives its denylist for real rather than against an
// empty directory. A harness that accidentally derived an empty reserved list
// would make the shadowing mutations look killed for the wrong reason.
//
// A mutation whose anchor does not match is reported as a SURVIVOR, never as a
// pass. Silently mutating nothing and then observing the suite go red -- or
// worse, stay green -- is the one failure mode that would make this whole file
// a decoration. Each mutation therefore asserts the substitution CHANGED the
// text before the suite is run at all.
//
// Run: node tests/shortlink-guard.mutations.js
// ---------------------------------------------------------------------------

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
// Every write below lands in the SANDBOX copy, never on tracked source, so it
// uses writeMutation (verify + retry, throw on failure) rather than restoreFile
// (verify + retry, then print `git checkout --` and exit).
const { writeMutation } = require('./helpers/restoreFile');

const ROOT = path.join(__dirname, '..');
const REAL_LIB = path.join(ROOT, 'lib', 'shortLinks.js');
const REAL_SERVER = path.join(ROOT, 'server.js');
const REAL_PUBLIC = path.join(ROOT, 'public');

const SLUG_SUITE = path.join(__dirname, 'shortlink-slug-safety.js');
const REDIRECT_SUITE = path.join(__dirname, 'shortlink-redirect-safety.js');

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const LIB_SHA_BEFORE = sha256(REAL_LIB);
const SERVER_SHA_BEFORE = sha256(REAL_SERVER);
const LIB_ORIGINAL = fs.readFileSync(REAL_LIB, 'utf8');
const SERVER_ORIGINAL = fs.readFileSync(REAL_SERVER, 'utf8');

let failures = 0;
function fail(msg) { failures++; console.log('  \u2717 ' + msg); }
function pass(msg) { console.log('  \u2713 ' + msg); }

// --- Build the sandbox. ---
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-shortlink-mut-'));
const SB_LIB = path.join(SANDBOX, 'lib', 'shortLinks.js');
const SB_SERVER = path.join(SANDBOX, 'server.js');
const SB_PUBLIC = path.join(SANDBOX, 'public');

fs.mkdirSync(path.join(SANDBOX, 'lib'), { recursive: true });
fs.mkdirSync(SB_PUBLIC, { recursive: true });
fs.copyFileSync(REAL_LIB, SB_LIB);
fs.copyFileSync(REAL_SERVER, SB_SERVER);

// Mirror the entry NAMES of public/ so the denylist derivation is real.
const publicEntries = fs.readdirSync(REAL_PUBLIC, { withFileTypes: true });
for (const e of publicEntries) {
  const target = path.join(SB_PUBLIC, e.name);
  if (e.isDirectory()) fs.mkdirSync(target, { recursive: true });
  else writeMutation(target, '');
}

console.log('\nshortlink-guard.mutations');
console.log('\u2500'.repeat(60));
console.log('\n  --- sandbox integrity (copies verified by hash, not exit code) ---');

if (sha256(SB_LIB) === LIB_SHA_BEFORE) pass('lib/shortLinks.js copied into the sandbox intact (sha256 match)');
else fail(`sandbox lib copy differs from source: ${sha256(SB_LIB)} vs ${LIB_SHA_BEFORE}`);

if (sha256(SB_SERVER) === SERVER_SHA_BEFORE) pass('server.js copied into the sandbox intact (sha256 match)');
else fail(`sandbox server copy differs from source: ${sha256(SB_SERVER)} vs ${SERVER_SHA_BEFORE}`);

// If the mirror is empty the denylist derives to almost nothing and several
// mutations below would appear killed for a reason that has nothing to do with
// the defect under test.
if (publicEntries.length >= 5) pass(`public/ mirror is non-empty (${publicEntries.length} entries)`);
else fail(`public/ mirror has only ${publicEntries.length} entries -- shadowing mutations would be meaningless`);

// The sandbox lib must load and derive a real denylist before anything is
// mutated. Otherwise every "killed" below could be a killed-by-broken-sandbox.
let baselineReserved = 0;
try {
  const sb = require(SB_LIB);
  baselineReserved = sb.RESERVED_SLUGS ? sb.RESERVED_SLUGS.size : 0;
  if (baselineReserved >= 10 && sb.isReservedSlug('admin')) {
    pass(`sandbox lib derives a real denylist (${baselineReserved} reserved, /admin included)`);
  } else {
    fail(`sandbox denylist is degenerate: ${baselineReserved} entries, admin reserved=${sb.isReservedSlug('admin')}`);
  }
} catch (err) {
  fail(`sandbox lib failed to load before any mutation: ${err.message}`);
}

// --- Baseline: both suites must be GREEN against the untouched sandbox. ---
//
// Without this, a mutation that "kills" a suite proves nothing -- the suite
// might have been red against the clean sandbox all along.
function runSuite(suitePath) {
  try {
    execFileSync(process.execPath, [suitePath], {
      env: {
        ...process.env,
        SHORTLINK_LIB_SRC: SB_LIB,
        SHORTLINK_SERVER_SRC: SB_SERVER,
      },
      stdio: 'pipe',
    });
    return { red: false };
  } catch (err) {
    return { red: true, output: `${err.stdout || ''}${err.stderr || ''}` };
  }
}

console.log('\n  --- baseline: the suites are green against a CLEAN sandbox ---');
for (const [name, suite] of [['slug-safety', SLUG_SUITE], ['redirect-safety', REDIRECT_SUITE]]) {
  const r = runSuite(suite);
  if (!r.red) pass(`${name} is green against the unmutated sandbox`);
  else fail(`${name} is ALREADY RED before any mutation -- every kill below would be meaningless\n      ${String(r.output).slice(-600)}`);
}

// --- The mutations. ---
//
// `find` must appear EXACTLY once in the target, so a substitution cannot
// silently hit the wrong occurrence or no occurrence at all.
const MUTATIONS = [
  {
    name: 'reserved-list bypassed: isReservedSlug always returns false',
    target: 'lib',
    why: 'This is the catch-all shadowing /admin. The single worst outcome the feature could produce.',
    suites: ['redirect'],
    find: "  return RESERVED_SLUGS.has(String(slug || '').toLowerCase());",
    replace: '  return false;',
  },
  {
    name: '302 downgraded to 301',
    target: 'lib',
    why: 'A 301 is cached out of reach, so edit and delete silently stop working for anyone who already followed the link.',
    suites: ['redirect'],
    find: 'res.redirect(302, link.target_url);',
    replace: 'res.redirect(301, link.target_url);',
  },
  {
    name: 'Cache-Control: no-store removed',
    target: 'lib',
    why: 'Without it an intermediary may cache the redirect, reproducing the 301 problem by another route.',
    suites: ['redirect'],
    find: "res.set('Cache-Control', 'no-store');",
    replace: '',
  },
  {
    name: 'best-effort hit counting removed: a failed counter write now throws',
    target: 'lib',
    why: 'Turns an analytics failure into a broken redirect -- a self-inflicted outage.',
    suites: ['redirect'],
    find: 'Promise.resolve(dal.shortLinks.recordHit(link.id)).catch((err) => {',
    replace: 'Promise.resolve(dal.shortLinks.recordHit(link.id)).then((err) => {',
  },
  {
    name: 'slug charset loosened to permit dots',
    target: 'lib',
    why: 'A dotted slug can be spelled like a file and changes path.extname() behaviour in the 404 handler.',
    suites: ['slug', 'redirect'],
    find: 'const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;',
    replace: 'const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;',
  },
  {
    name: 'open-redirect guard removed: any protocol accepted',
    target: 'lib',
    why: 'javascript: and data: targets become storable, turning the shortener into an XSS delivery service.',
    suites: ['slug'],
    find: "  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {",
    replace: '  if (false) {',
  },
  {
    name: 'a real route registered AFTER the catch-all',
    target: 'server',
    why: 'The catch-all now shadows that route. This is the mount-order failure, and it is invisible to any test of the handler itself.',
    suites: ['redirect'],
    find: "app.get('/:slug', shortLinks.createRedirectHandler({ dal, logger }));",
    replace: "app.get('/:slug', shortLinks.createRedirectHandler({ dal, logger }));\napp.get('/shadowed-by-the-catch-all', (req, res) => res.send('never reached'));",
  },
];

console.log('\n  --- mutations (each must turn a suite RED) ---\n');

let killed = 0;
let survived = 0;

for (const m of MUTATIONS) {
  const file = m.target === 'lib' ? SB_LIB : SB_SERVER;
  const original = m.target === 'lib' ? LIB_ORIGINAL : SERVER_ORIGINAL;

  // Restore the sandbox to pristine before each mutation.
  writeMutation(file, original);

  const occurrences = original.split(m.find).length - 1;
  if (occurrences !== 1) {
    survived++;
    fail(`SURVIVOR (anchor matched ${occurrences} times, expected exactly 1): ${m.name}`);
    console.log('      The mutation was never applied. This is reported as a survivor, not a pass --');
    console.log('      an unapplied mutation that "passes" is exactly how a decorative harness looks.');
    continue;
  }

  const mutated = original.replace(m.find, m.replace);
  if (mutated === original) {
    survived++;
    fail(`SURVIVOR (substitution produced identical text): ${m.name}`);
    continue;
  }
  writeMutation(file, mutated);

  // Confirm on disk that the file actually changed, by hash.
  if (sha256(file) === (m.target === 'lib' ? LIB_SHA_BEFORE : SERVER_SHA_BEFORE)) {
    survived++;
    fail(`SURVIVOR (file on disk is unchanged after write): ${m.name}`);
    continue;
  }

  const suitePaths = m.suites.map((s) => (s === 'slug' ? SLUG_SUITE : REDIRECT_SUITE));
  const results = suitePaths.map((p) => runSuite(p));
  const anyRed = results.some((r) => r.red);

  if (anyRed) {
    killed++;
    pass(`KILLED: ${m.name}`);
  } else {
    survived++;
    fail(`SURVIVED: ${m.name}`);
    console.log(`      ${m.why}`);
    console.log('      The defect was applied and the suite stayed GREEN. The guard does not cover it.');
  }

  writeMutation(file, original);
}

// --- Tracked source must be untouched. Asserted by hash, not by hope. ---
console.log('\n  --- tracked source integrity ---');

const libAfter = sha256(REAL_LIB);
const serverAfter = sha256(REAL_SERVER);

if (libAfter === LIB_SHA_BEFORE) pass(`lib/shortLinks.js is byte-identical (sha256 ${libAfter.slice(0, 16)}\u2026)`);
else fail(`lib/shortLinks.js WAS MODIFIED: ${LIB_SHA_BEFORE} -> ${libAfter}`);

if (serverAfter === SERVER_SHA_BEFORE) pass(`server.js is byte-identical (sha256 ${serverAfter.slice(0, 16)}\u2026)`);
else fail(`server.js WAS MODIFIED: ${SERVER_SHA_BEFORE} -> ${serverAfter}`);

// Clean up the sandbox.
try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (_) { /* best effort */ }

console.log('\n' + '\u2500'.repeat(60));
console.log(`  ${killed}/${MUTATIONS.length} mutants killed, ${survived} survived`);

if (survived > 0 || failures > 0) {
  console.log('  RESULT: FAILED\n');
  process.exit(1);
}
console.log('  RESULT: every defect the short-link guards claim to catch is caught\n');
