// Regression probe for test-suite enrolment: every test file in tests/ must
// either run in CI or be deliberately, visibly excluded.
//
// The bug this defends against has already happened in this repo, and the
// record of it sits in .github/workflows/ci.yml. That file used to list test
// scripts individually, and the comment left behind when it was fixed reads:
//
//     Listing individual scripts here meant tests added later were never
//     enforced: ws-origin, social-auth-boundary, social-reconcile,
//     redis-defaults and docker-build-context all existed but never ran in
//     CI, so the boundaries they guard were only checked if someone happened
//     to run npm test locally. Adding a test to test:unit is now enough.
//
// Five test files existed, passed locally, and guarded nothing. The fix --
// point main/manual regression at `npm test` -> `test:unit` -- is correct, and the closing claim
// "Adding a test to test:unit is now enough" is true. But NOTHING VERIFIES
// THAT ANYONE DID IT. A test file that is never wired in never runs, and a
// test that never runs can never fail. It is invisible in exactly the way a
// passing test is invisible.
//
// That is the same failure shape as the outage the asset-versioning guard
// defends: a mechanism that reports success while doing nothing. And it is
// not hypothetical here -- three lines below that comment once sat a second
// live instance, claiming test:security and test:site were "covered by the
// Verify server starts step". That step was a single `curl -f localhost:3000`.
// It never invoked either suite. CI now has a real integration step for both,
// and this file verifies that workflow contract below.
//
// So: every .js directly in tests/ must appear in the test:unit chain, or be
// listed in EXCLUDED below with an accurate reason. Adding a test file and
// forgetting to wire it turns this guard RED on the first run.
//
// This guard can itself be born vacuous, which is the trap worth naming. If
// the enumeration matches zero files, or the chain parses to zero entries,
// then "every file is wired" is VACUOUSLY TRUE -- every assertion passes and
// the green means nothing, reproducing precisely the silent success it exists
// to prevent. Non-emptiness is therefore asserted BEFORE anything about
// contents is judged, with a floor and named sentinels.
//
// For the same reason the rule engine is a pure function exercised against
// synthetic fixtures below. Those assertions hold regardless of what the repo
// happens to contain, so a run against a broken enumeration still proves the
// engine works rather than proving nothing.
//
// Run: node tests/suite-enrolment.js

const fs = require('fs');
const path = require('path');
const YAML = require('yaml');

const ROOT = path.join(__dirname, '..');
const TESTS_DIR = __dirname;
const PKG_PATH = path.join(ROOT, 'package.json');
const CI_PATH = path.join(ROOT, '.github', 'workflows', 'regression.yml');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

console.log('\ntest suite enrolment\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// The allowlist.
//
// A reason here is PROSE. Nothing in this file verifies it, and it can rot
// exactly the way ci.yml's did -- that is a known limitation, stated rather
// than papered over. What carries the weight is mechanical: the file must
// exist on disk, and it must still have an npm script that actually runs it
// (see "rule 5" below). Those cannot drift silently.
// ---------------------------------------------------------------------------
const EXCLUDED = {
  'frost-option-b-docs.js':
    'Stale source-text gate retained for manual diagnosis only. It is not enrolled ' +
    'in blocking CI or Regression; run test:source-gates explicitly.',
  'frost-rebuild.js':
    'Stale source-text gate retained for manual diagnosis only. It is not enrolled ' +
    'in blocking CI or Regression; run test:source-gates explicitly.',
  'keeper-composed-acceptance.js':
    'Integration fixture requiring explicit KEEPER_TEST_ALLOW_DISPOSABLE=yes, ' +
    'a keeper_test_* PostgreSQL database with AGE/vector, and fixture TLS ' +
    'certificates. Writes synthetic records; run test:keeper:composed explicitly.',
  'keeper-image-compatibility.js':
    'Image upgrade integration fixture requiring an explicitly disposable ' +
    'keeper_test_* PostgreSQL 17.8 database with pinned vector/vchord/AGE ' +
    'extensions. Its --prepare mode writes tables/indexes; run ' +
    'test:keeper:image-compatibility against the isolated image fixture.',
  'keeper-real-gateway-acceptance.js':
    'Integration fixture using a real isolated Gateway, disposable keeper_test_* ' +
    'PostgreSQL database and TLS source fixtures, with explicit environment ' +
    'opt-in. Run test:keeper:real-gateway in its disposable harness, not offline units.',
  'keeper-native-unifi-refresh-postgres.js':
    'Requires explicit disposable PostgreSQL 17.8 with AGE 1.7.0 and pgvector ' +
    '0.8.1 and performs fixture writes. Run test:keeper:refresh:postgres with ' +
    'KEEPER_TEST_ALLOW_DISPOSABLE=yes and a keeper_test_* database URL.',
  'site-rag.js':
    'Runs through npm test as the separate test:rag step. Keeping it outside the ' +
    'single Windows test:unit shell chain prevents that already-near-limit command ' +
    'from exceeding cmd.exe length after the parent theme suite was added.',
  'xtts-concurrency-regression.js':
    'Not a unit test: it fires two real syntheses at a NAS host and needs ' +
    'XTTS_REGRESSION_URL to be set, skipping (exit 0) otherwise. A unit suite ' +
    'that depends on a host being reachable is not a unit suite, and each run ' +
    'costs several seconds of actual TTS. It ALSO fails on purpose against ' +
    'production today: it guards the upstream xtts-api-server concurrency ' +
    'defect (two overlapping syntheses return byte-identical audio, or one ' +
    'returns 500) and will only pass once a serialising mutex ships in the ' +
    'adapter. Wiring a deliberately-red test into CI would train everyone to ' +
    'ignore CI. Run it by hand: ' +
    'Set XTTS_REGRESSION_URL to a reachable disposable endpoint, then run node tests/xtts-concurrency-regression.js.',
  'security-check.js':
    'Runs in CI through the separate Integration suites step, against the server ' +
    'that workflow boots with ADMIN_USER/ADMIN_PASS/FROST_INGEST_TOKEN set. It ' +
    'stays outside test:unit because it needs a running server; a standalone run ' +
    'without those credentials still skips its authenticated and ingest checks.',
  'site-test.js':
    'Runs in CI through the separate Integration suites step, against the server ' +
    'that workflow boots. It stays outside test:unit because it needs a server ' +
    'on localhost:3000 -- BASE is hardcoded with no env override, so unlike ' +
    'security-check.js it cannot be pointed at production.',
  'deploy-script.mutations.js':
    'A mutation harness, not a suite, excluded for the same reason as the ' +
    'others: it writes defects into scripts/deploy-snfx-5.0.sh and reverts ' +
    'them, which CI must not do to tracked source on every push. It exists ' +
    'separately from deploy-drift-rule.mutations.js because that file mutates ' +
    'pure functions, where neutering a function and deleting its call site are ' +
    'the same observable event. The distinction only bites where a caller does ' +
    'WORK between producing a value and handing it over -- which is the shell ' +
    'script, and which is where it bit: the front-door check shipped with a ' +
    'correct classifier and a caller that appended to curl\'s own status, and ' +
    'five classifier fixtures stayed green because none of them ran the ' +
    'caller. M-e is that bug, kept alive. Its first run earned its keep by ' +
    'MISSING M-f -- passing /dev/null instead of the response body left every ' +
    'function correct, every fixture green, and the DSM finding invisible. ' +
    'Run it when the front-door block changes: npm run test:deploy-script-mutations. ' +
    'Until recently it had no try/finally at all, so even a plain throw left a ' +
    'mutant on disk; it now restores on throw and on cancellation alike, and ' +
    'exits 130 when cancelled, and refuses to start (exit 3) if the target ' +
    'is already dirty, so a mutant left by an earlier killed run cannot be ' +
    'adopted as the baseline. Slow: completed runs measured 5519s and ' +
    '6643s, so prefer no timeout over a tuned one, and run it alone.',
  'deploy-drift-rule.mutations.js':
    'A mutation harness, not a suite, excluded for the same reason as the ' +
    'others: it writes defects into scripts/deploy-drift.js and reverts them, ' +
    'which CI must not do to tracked source on every push. It measures whether ' +
    'deploy-drift-rule.js is worth anything (8/8 killed). One mutant is the ' +
    'original prose bug itself -- reinstating package-lock.json in the ' +
    'exclusion list, which is how the rule once answered "drift stands" to an ' +
    'npm audit fix. Its most valuable finding was a MISS: honouring // inside ' +
    'a template literal survived the first run at 24/24 green, because the ' +
    'defect desynchronised the scanner and the lost-sync guard returned the ' +
    'right verdict for an unrelated reason. Two mechanisms could answer and ' +
    'the wrong one did, so the assertion that looked load-bearing was not. ' +
    'Run it by hand when the classifier changes: npm run test:drift-mutations. ' +
    'Cancelling it is now safe: a Ctrl+C is detected through the graded ' +
    'suite\'s own death, the target is restored byte-for-byte and the harness ' +
    'exits 130, so a cancelled run can never be read as a pass. It also ' +
    'refuses to start (exit 3) when the target is already modified, staged ' +
    'or unverifiable: the baseline is read from disk, so a leftover mutant ' +
    'would otherwise be adopted as the original and then certified as a ' +
    'clean revert. Slow: ' +
    'completed runs measured 1700s, 6236s and 7630s -- a 4.5x spread, so ' +
    'prefer no timeout over a tuned one. Run it alone -- it mutates ' +
    'a tracked file, so nothing ' +
    'else may run against the same tree while it does.',
};

// ---------------------------------------------------------------------------
// Pure rule engine. No I/O, so it can be exercised against synthetic fixtures.
// ---------------------------------------------------------------------------
function evaluate({ present, chained, excluded }) {
  const presentSet = new Set(present);
  const chainedSet = new Set(chained);
  const excludedSet = new Set(excluded);
  return {
    // In tests/ but neither in test:unit nor knowingly excluded. The cold-start case.
    unwired: present.filter(f => !chainedSet.has(f) && !excludedSet.has(f)),
    // Named in the chain but absent from disk. Fails npm test today with an
    // opaque "Cannot find module"; this names it.
    missing: chained.filter(f => !presentSet.has(f)),
    // Both excluded and chained: the allowlist claims it belongs outside
    // test:unit while that chain runs it anyway. One of the two is wrong.
    contradictory: chained.filter(f => excludedSet.has(f)),
    // Excluded but no longer on disk: the file went away and the allowlist
    // now describes nothing.
    stale: excluded.filter(f => !presentSet.has(f)),
  };
}

// ---- engine fixtures, before any real data is touched ----
{
  const clean = evaluate({
    present: ['a.js', 'b.js', 'x.js'], chained: ['a.js', 'b.js'], excluded: ['x.js'],
  });
  ok(clean.unwired.length === 0 && clean.missing.length === 0 &&
     clean.contradictory.length === 0 && clean.stale.length === 0,
    'engine: a fully-enrolled tree reports no problems',
    `got ${JSON.stringify(clean)}`);

  const unwired = evaluate({
    present: ['a.js', 'b.js'], chained: ['a.js'], excluded: [],
  });
  ok(unwired.unwired.length === 1 && unwired.unwired[0] === 'b.js',
    'engine: an unwired file is caught',
    `expected [b.js], got ${JSON.stringify(unwired.unwired)}`);

  const missing = evaluate({
    present: ['a.js'], chained: ['a.js', 'ghost.js'], excluded: [],
  });
  ok(missing.missing.length === 1 && missing.missing[0] === 'ghost.js',
    'engine: a chain entry with no file is caught',
    `expected [ghost.js], got ${JSON.stringify(missing.missing)}`);

  const contradictory = evaluate({
    present: ['a.js'], chained: ['a.js'], excluded: ['a.js'],
  });
  ok(contradictory.contradictory.length === 1,
    'engine: a file both excluded and chained is caught',
    `expected [a.js], got ${JSON.stringify(contradictory.contradictory)}`);

  const stale = evaluate({
    present: ['a.js'], chained: ['a.js'], excluded: ['deleted.js'],
  });
  ok(stale.stale.length === 1 && stale.stale[0] === 'deleted.js',
    'engine: an allowlist entry with no file is caught',
    `expected [deleted.js], got ${JSON.stringify(stale.stale)}`);

  // The engine must not be a function that returns "no problems" whatever it
  // is given -- that would pass every fixture above except this one. Each
  // input below is chosen to land in exactly one bucket: x.js is present, so
  // it is contradictory WITHOUT also being stale.
  const everything = evaluate({
    present: ['a.js', 'unwired.js', 'x.js'],
    chained: ['a.js', 'ghost.js', 'x.js'],
    excluded: ['x.js', 'gone.js'],
  });
  ok(everything.unwired.length === 1 && everything.unwired[0] === 'unwired.js' &&
     everything.missing.length === 1 && everything.missing[0] === 'ghost.js' &&
     everything.contradictory.length === 1 && everything.contradictory[0] === 'x.js' &&
     everything.stale.length === 1 && everything.stale[0] === 'gone.js',
    'engine: all four failure classes are detected simultaneously',
    `got ${JSON.stringify(everything)}`);
}

// ---------------------------------------------------------------------------
// Real data.
// ---------------------------------------------------------------------------
ok(fs.existsSync(PKG_PATH), 'package.json exists to be read', `expected a file at ${PKG_PATH}`);
ok(fs.existsSync(TESTS_DIR), 'tests/ exists to be enumerated', `expected a directory at ${TESTS_DIR}`);
ok(fs.existsSync(CI_PATH), 'regression.yml exists to be checked', `expected a file at ${CI_PATH}`);

// The two server-dependent suites deliberately remain outside test:unit, so
// package enrolment alone cannot prove CI runs them. Parse the live workflow
// and pin the executable contract: credentials are supplied, site runs first
// so security can trip the login limiter last, and both exit codes decide the
// step. A prose claim without these checks is exactly the drift this guard
// exists to prevent.
let ci;
try {
  ci = YAML.parse(fs.readFileSync(CI_PATH, 'utf8'));
  ok(ci && typeof ci === 'object', 'regression.yml parses as a workflow object');
} catch (err) {
  ok(false, 'regression.yml parses as a workflow object', err.message);
  ci = {};
}

const ciSteps = ci?.jobs?.['full-regression']?.steps;
ok(Array.isArray(ciSteps) && ciSteps.length > 0,
  'the full-regression job has executable steps',
  'jobs.full-regression.steps is missing or empty');

const integrationStep = Array.isArray(ciSteps)
  ? ciSteps.find(step => step?.name === 'Integration suites (site + security)')
  : null;
ok(Boolean(integrationStep),
  'CI has the named site + security integration step',
  'expected a step named "Integration suites (site + security)"');

const integrationEnv = integrationStep?.env || {};
for (const name of ['ADMIN_USER', 'ADMIN_PASS', 'FROST_INGEST_TOKEN']) {
  ok(typeof integrationEnv[name] === 'string' && integrationEnv[name].length > 0,
    `the integration step supplies ${name}`,
    `${name} is missing or empty, so security-check.js would silently skip coverage`);
}

const integrationRun = typeof integrationStep?.run === 'string' ? integrationStep.run : '';
const siteAt = integrationRun.indexOf('npm run test:site');
const securityAt = integrationRun.indexOf('npm run test:security');
ok(siteAt !== -1 && securityAt !== -1 && siteAt < securityAt,
  'CI invokes test:site before test:security',
  'both commands must be present, with security last because it trips the login limiter');
ok(/npm run test:site;\s+SITE=\$\?/.test(integrationRun)
  && /npm run test:security;\s+SEC=\$\?/.test(integrationRun),
  'CI records both integration-suite exit codes',
  'a failing first command must not prevent the second suite from running');
ok(/\[\s*"\$SITE"\s+-eq\s+0\s*\]\s*&&\s*\[\s*"\$SEC"\s+-eq\s+0\s*\]/.test(integrationRun),
  'CI requires both integration suites to pass',
  'the step must fail unless both captured exit codes are zero');

// Enumerate .js DIRECTLY in tests/ -- no recursion, so tests/fixtures/ is
// excluded structurally rather than by a pattern that could drift.
const present = fs.readdirSync(TESTS_DIR, { withFileTypes: true })
  .filter(e => e.isFile() && e.name.endsWith('.js'))
  .map(e => e.name)
  .sort();

const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
const scripts = pkg.scripts || {};
const unitScript = scripts['test:unit'] || '';

// Follow npm-run subchains before parsing `node tests/<file>.js`. Keeping the
// suite in one shell command exceeds cmd.exe's command-line limit, so the
// package script is deliberately split while this guard still judges the
// complete executable graph.
function collectScriptTests(name, visiting = new Set(), visited = new Set()) {
  if (visited.has(name)) return [];
  if (visiting.has(name)) throw new Error(`cyclic npm script chain at ${name}`);

  const command = scripts[name] || '';
  const nextVisiting = new Set(visiting).add(name);
  const direct = [...command.matchAll(/node\s+tests\/([\w.-]+\.js)/g)].map(m => m[1]);
  const nested = [...command.matchAll(/npm\s+run\s+([\w:-]+)/g)]
    .flatMap(match => collectScriptTests(match[1], nextVisiting, visited));

  visited.add(name);
  return [...direct, ...nested];
}

const chained = collectScriptTests('test:unit');
const unitSubchains = [...unitScript.matchAll(/npm\s+run\s+([\w:-]+)/g)].map(m => m[1]);

// ---- ANTI-VACUOUS: non-emptiness BEFORE any judgement about contents ----
// If either set is empty, every containment assertion below is trivially
// satisfiable and the run proves nothing.
ok(present.length >= 15,
  `tests/ enumeration found a meaningful number of files (${present.length})`,
  'too few .js files matched -- the enumeration is probably broken, which would ' +
  'make every enrolment assertion below vacuously true');

ok(unitScript.length > 0, 'package.json defines a test:unit script',
  'test:unit is missing or empty -- the chain cannot be checked');

ok(unitSubchains.length >= 2,
  `test:unit is split into executable subchains (${unitSubchains.length})`,
  'the full direct chain exceeds cmd.exe length; keep at least two npm-run subchains');

ok(chained.length >= 15,
  `the test:unit chain parsed a meaningful number of entries (${chained.length})`,
  'too few entries parsed out of test:unit -- the parser is probably broken, ' +
  'which would make every enrolment assertion below vacuously true');

// Sentinels, drawn from opposite ends of the chain and from the excluded set,
// so a reader that silently drops entries cannot pass the floor check alone.
for (const sentinel of ['client-js-parse.js', 'kometa-sort.js', 'security-check.js']) {
  ok(present.includes(sentinel), `enumeration saw ${sentinel}`,
    'this file exists in tests/ but the enumeration never reported it');
}
for (const sentinel of ['frost-markdown-dos.js', 'static-asset-versioning.js', 'kometa-sort.js']) {
  ok(chained.includes(sentinel), `chain parse saw ${sentinel}`,
    'this file is named in test:unit but the parser never reported it');
}

// This guard must itself be enrolled. No special case -- if it is not in the
// chain it does not run, and a coverage guard that does not run is the exact
// thing it exists to forbid.
ok(present.includes('suite-enrolment.js'), 'the guard enumerates itself');

// ---- the actual check ----
const result = evaluate({ present, chained, excluded: Object.keys(EXCLUDED) });

ok(result.unwired.length === 0,
  'every test file is either in the test:unit chain or explicitly excluded',
  result.unwired.length
    ? `not run and not excluded: ${result.unwired.join(', ')}\n      ` +
      'add it to test:unit in package.json, or to EXCLUDED in this file with a reason'
    : undefined);

ok(result.missing.length === 0,
  'every test:unit entry exists on disk',
  result.missing.length ? `named in test:unit but not found: ${result.missing.join(', ')}` : undefined);

ok(result.contradictory.length === 0,
  'no file is both excluded and chained',
  result.contradictory.length
    ? `${result.contradictory.join(', ')} is in EXCLUDED but also runs in test:unit -- ` +
      'either the reason is wrong or the chain entry is'
    : undefined);

ok(result.stale.length === 0,
  'every EXCLUDED entry still exists on disk',
  result.stale.length ? `allowlisted but no longer present: ${result.stale.join(', ')}` : undefined);

// ---- rule 5: excluded means "deliberately outside test:unit", not "abandoned" ----
// The strong form. Asserting merely that SOME script exists would still pass
// after someone repointed it at a different file, which is exactly the quiet
// abandonment this is meant to catch -- so the script must reference the file.
for (const [file, reason] of Object.entries(EXCLUDED)) {
  const runners = Object.entries(scripts)
    .filter(([name, cmd]) => name !== 'test' && name !== 'test:unit' && cmd.includes(`tests/${file}`))
    .map(([name]) => name);

  ok(runners.length > 0,
    `excluded ${file} still has an npm script that runs it`,
    `no script in package.json references tests/${file} -- it is outside test:unit ` +
    'AND unrunnable by name, which is abandonment rather than a deliberate exclusion');

  ok(typeof reason === 'string' && reason.trim().length > 0,
    `excluded ${file} carries a reason`);
}

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
