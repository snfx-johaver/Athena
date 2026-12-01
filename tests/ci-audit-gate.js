/**
 * SNFX Online — the CI dependency-audit gate
 *
 * `npm audit` decides whether a release is allowed to proceed on supply-chain
 * grounds. Its exit code is overloaded: 0 means "no advisories at or above the
 * threshold" AND "I did not actually produce a report", and 1 means "advisories
 * found" AND "the registry was unreachable". Two questions, one number.
 *
 * The step already discriminated on the FAILURE arm -- a non-zero exit whose
 * body carries no "metadata" is an instrument failure, not a vulnerability. The
 * PASS arm had no such guard, which is the wrong half to leave open: the arm
 * that lets a release through was decided by the exit code alone.
 *
 * This suite does not read the step and agree with it. It extracts the shipped
 * `run:` block byte-verbatim out of .github/workflows/regression.yml, runs it under
 * bash with `npm` replaced by a stub, and asks what it DOES for each shape --
 * including shapes that only a broken instrument produces.
 *
 * The fixtures are measured, not invented (2025-09-03, this repo):
 *   clean        exit 0, 380 B, auditReportVersion 2, metadata.total 0
 *   endpoint 500 exit 1, 2385 B, a {message,method,uri} object, no "metadata"
 * The second was reproduced live off the corporate registry proxy while writing
 * this, which is why the retry path exists at all.
 *
 * Run: node tests/ci-audit-gate.js
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { EXCEPTIONS, unexcepted } = require('../scripts/audit-exceptions');

let passed = 0, failed = 0, skipped = 0;
function check(name, cond, detail) {
  if (cond) { passed += 1; console.log(`  \u2713 ${name}`); }
  else {
    failed += 1;
    console.log(`  \u2717 ${name}`);
    if (detail) console.log(`      ${detail}`);
  }
}

console.log('\nCI dependency-audit gate\n' + '\u2500'.repeat(52));

const acceptedAt = new Date('2026-12-01T10:28:24Z');
const advisoryId = 'GHSA-ghv9-86vm-4v8m';
const exception = EXCEPTIONS.find(entry => entry.id === advisoryId);
const expiry = new Date(`${exception?.expires}T00:00:00Z`);
const exceptedReport = { vulnerabilities: {
  'cross-spawn': { severity: 'critical', via: [{ url: `https://github.com/advisories/${advisoryId}` }] },
  '@modelcontextprotocol/sdk': { severity: 'critical', via: ['cross-spawn'] },
} };
check('approved exception covers only its advisory and dependent SDK on Linux',
  unexcepted(exceptedReport, acceptedAt, 'linux').length === 0);
check('approved exception never admits Windows or other release platforms',
  ['win32', 'darwin'].every(platform => unexcepted(exceptedReport, acceptedAt, platform).length === 2));
check('approved exception expires within 48 hours and fails closed at the boundary',
  expiry > acceptedAt && expiry - acceptedAt <= 48 * 60 * 60 * 1000
  && unexcepted(exceptedReport, expiry, 'linux').length === 2);
const additionalAdvisory = structuredClone(exceptedReport);
additionalAdvisory.vulnerabilities['cross-spawn'].via.push({ url: 'https://github.com/advisories/GHSA-unapproved' });
check('an additional advisory in the same dependency is not waived',
  unexcepted(additionalAdvisory, acceptedAt, 'linux').length === 2);
check('a missing report remains a failure despite the exception',
  unexcepted(null, acceptedAt, 'linux').length > 0);
check('a cyclic dependency without an approved advisory fails closed',
  unexcepted({ vulnerabilities: { tar: { severity: 'high', via: ['tar'] } } }, acceptedAt, 'linux').length === 1);

const ymlPath = path.join(__dirname, '..', '.github', 'workflows', 'regression.yml');
const yml = fs.readFileSync(ymlPath, 'utf8');

// ---------------------------------------------------------------------------
// Extraction.
//
// Take the step's `run:` block out of the file rather than restating it here. A
// copy in this file would be a second thing to keep in step with the first, and
// the copy is the one that would stay green after the original changed.
// ---------------------------------------------------------------------------
const lines = yml.split('\n');
const stepAt = lines.findIndex(l => /^\s*-\s*name:\s*Audit production dependencies\s*$/.test(l));
check('the audit step is present in regression.yml', stepAt !== -1,
  'no step named "Audit production dependencies" -- every check below would '
  + 'measure an empty string and pass');

let block = '';
if (stepAt !== -1) {
  const runAt = lines.findIndex((l, i) => i > stepAt && /^\s*run:\s*\|\s*$/.test(l));
  const nextStep = lines.findIndex((l, i) => i > stepAt && /^\s*-\s*name:\s/.test(l));
  if (runAt !== -1 && (nextStep === -1 || runAt < nextStep)) {
    const indent = (lines[runAt].match(/^\s*/) || [''])[0].length + 2;
    const body = [];
    for (let i = runAt + 1; i < lines.length; i += 1) {
      const l = lines[i];
      if (l.trim() === '') { body.push(''); continue; }
      if ((l.match(/^\s*/) || [''])[0].length < indent) break;
      body.push(l.slice(indent));
    }
    block = body.join('\n').replace(/\s+$/, '');
  }
}

// Guard the extraction itself. An empty or truncated block runs, prints
// nothing, exits 0, and would satisfy the pass-arm assertions for entirely the
// wrong reason -- a filter that matched nothing looks exactly like a step that
// found nothing.
check('the run block was extracted with its retry loop intact',
  block.includes('npm audit') && block.includes('for attempt in 1 2 3')
  && block.includes('exit 0') && block.includes('exit 1'),
  `extracted ${block.length} bytes: ${JSON.stringify(block.slice(0, 120))}`);

// ---------------------------------------------------------------------------
// Fixtures, as measured.
// ---------------------------------------------------------------------------
const CLEAN = JSON.stringify({
  auditReportVersion: 2,
  vulnerabilities: {},
  metadata: {
    vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 },
    dependencies: { prod: 1, dev: 0, optional: 0, peer: 0, peerOptional: 0, total: 0 },
  },
});
const ADVISORY = JSON.stringify({
  auditReportVersion: 2,
  vulnerabilities: { tar: { severity: 'high', via: ['tar'] } },
  metadata: {
    vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 },
    dependencies: { prod: 479, dev: 0, optional: 0, peer: 0, peerOptional: 0, total: 479 },
  },
});
// The real body from the proxy, shortened. No "metadata" anywhere in it.
const ENDPOINT_500 = JSON.stringify({
  message: '500 Internal Server Error - POST https://packagefeedproxy.microsoft.io'
    + '/npm/-/npm/v1/security/advisories/bulk - TF400898: An Internal Error Occurred.',
  method: 'POST',
  uri: 'https://packagefeedproxy.microsoft.io/npm/-/npm/v1/security/advisories/bulk',
});

// The floor must be DERIVED, not written down. A literal here would be a number
// people raise until it stops meaning anything; `prod >= declared` is an
// invariant that never needs raising and cannot go stale.
check('the coverage floor is derived from package.json rather than hard-coded',
  /require\("\.\/package\.json"\)/.test(block || '')
  && /dependencies\|\|\{\}/.test((block || '').replace(/\s/g, '')),
  'the audit step does not read package.json, so its floor is a literal');

const bash = spawnSync('bash', ['--version'], { stdio: 'ignore' });

// ONE number, used by the skip path and audited by the run path below, for the
// same reason deploy-rollback-scripts.js carries one: a hand-kept count that is
// never compared against reality drifts in the flattering direction.
const BASH_BLOCK_CHECKS = 27;
const beforeBashBlock = passed + failed;

if (bash.status === 0 && block) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-audit-'));
  // npm's Windows PATH may expose a Node launcher rather than the executable.
  // Pin fixture evaluation to the same real Node binary that runs this test.
  const nodeFunction = `node() { ${JSON.stringify(process.execPath.replace(/\\/g, '/'))} "$@"; }`;

  // Run the shipped block with `npm` and `sleep` replaced. `sleep` is stubbed
  // because the real retry path waits 60s; nothing under test depends on it
  // having elapsed, only on the loop having gone round.
  const run = (stdout, code, declaredProd = 1) => {
    const counter = path.join(dir, 'calls');
    const argv = path.join(dir, 'argv');
    fs.writeFileSync(counter, '');
    fs.writeFileSync(argv, '');
    // The step derives its coverage floor from package.json at runtime, so the
    // harness has to supply one. Making the declared count a parameter is what
    // lets the floor be exercised in both directions rather than asserted.
    const deps = {};
    for (let i = 0; i < declaredProd; i += 1) deps[`dep-${i}`] = '^1.0.0';
    fs.writeFileSync(path.join(dir, 'package.json'),
      JSON.stringify({ name: 'fixture', version: '1.0.0', dependencies: deps }));
    const preamble = [
      nodeFunction,
      `CTR=${JSON.stringify(counter)}`,
      `ARGV=${JSON.stringify(argv)}`,
      `FIX=${JSON.stringify(stdout)}`,
      `FIXCODE=${code}`,
      // The stub RECORDS "$@". A peer proved what the previous one cost: a
      // callee that discards its arguments agrees with every call, so twelve
      // green checks stood over a step whose --audit-level could be changed
      // from `high` to `critical` without a single one going red -- while the
      // failure message still read "advisories at high or above". The gate's
      // threshold, the thing the step is named for, was pinned by nothing.
      // A call site has as many wiring defects as it has arguments.
      'npm() { printf x >> "$CTR"; printf \'%s\\n\' "$*" >> "$ARGV"; '
        + 'printf \'%s\' "$FIX"; return "$FIXCODE"; }',
      'sleep() { :; }',
      '',
    ].join('\n');
    const r = spawnSync('bash', ['-c', preamble + block],
      { cwd: dir, encoding: 'utf8' });
    return {
      status: r.status,
      out: `${r.stdout || ''}${r.stderr || ''}`,
      calls: fs.readFileSync(counter, 'utf8').length,
      argv: fs.readFileSync(argv, 'utf8').trim().split('\n').filter(Boolean),
      leftovers: fs.readdirSync(dir).filter(f => f !== 'calls' && f !== 'argv' && f !== 'package.json'),
    };
  };

  // --- the two arms that must keep working -------------------------------
  const clean = run(CLEAN, 0);
  check('a real clean report passes on the first attempt',
    clean.status === 0 && clean.calls === 1 && /audit clean/.test(clean.out),
    `exit ${clean.status}, ${clean.calls} call(s): ${clean.out.trim().slice(0, 200)}`);

  const advisory = run(ADVISORY, 1);
  check('a real report with a high advisory fails',
    advisory.status === 1 && /found advisories/.test(advisory.out),
    `exit ${advisory.status}: ${advisory.out.trim().slice(0, 200)}`);

  // --- what the step actually invokes ------------------------------------
  // Each of these corresponds to a mutation that the old stub let through.
  // They are separate checks rather than one combined predicate so that a
  // failure names the flag that moved.
  check('the audit runs at the threshold the failure message claims',
    clean.argv.every(a => / --audit-level=high(\s|$)/.test(` ${a} `)),
    `npm was called as [${clean.argv.join(' | ')}] -- the step prints "advisories `
    + 'at high or above" and must not be able to say that while auditing at '
    + 'critical, or none');

  check('the audit is scoped to production dependencies',
    clean.argv.every(a => a.includes('--omit=dev')),
    `npm was called as [${clean.argv.join(' | ')}] -- dropping --omit=dev turns a `
    + 'production gate into a devDependency gate without changing its name');

  check('the audit asks for the machine-readable report the guard parses',
    clean.argv.every(a => a.includes('--json')),
    `npm was called as [${clean.argv.join(' | ')}] -- the "metadata" discriminator `
    + 'is a claim about JSON, and without --json it is a claim about nothing');

  check('the audit is not neutered by a no-op flag',
    clean.argv.every(a => !/--dry-run|--no-audit/.test(a)),
    `npm was called as [${clean.argv.join(' | ')}]`);

  check('the subcommand is audit, and the recorder saw a call at all',
    clean.argv.length === 1 && /^audit(\s|$)/.test(clean.argv[0]),
    `recorded ${clean.argv.length} call(s): [${clean.argv.join(' | ')}] -- an empty `
    + 'recording makes every assertion above vacuously true');

  // --- are the argument assertions load-bearing? -------------------------
  // The assertions above are worth exactly as much as their ability to go red.
  // Rather than trust that, mutate the shipped command IN MEMORY and confirm
  // each predicate rejects the mutant. This is the must-find control for the
  // recorder itself: if the stub silently stopped recording, every assertion
  // above would pass vacuously and this block would fail loudly.
  const mutantArgv = (from, to) => {
    if (!block.includes(from)) return null;
    const counter = path.join(dir, 'calls');
    const argv = path.join(dir, 'argv');
    fs.writeFileSync(counter, '');
    fs.writeFileSync(argv, '');
    const pre = [
      nodeFunction,
      `CTR=${JSON.stringify(counter)}`, `ARGV=${JSON.stringify(argv)}`,
      `FIX=${JSON.stringify(CLEAN)}`, 'FIXCODE=0',
      'npm() { printf x >> "$CTR"; printf \'%s\\n\' "$*" >> "$ARGV"; '
        + 'printf \'%s\' "$FIX"; return "$FIXCODE"; }',
      'sleep() { :; }', '',
    ].join('\n');
    spawnSync('bash', ['-c', pre + block.split(from).join(to)],
      { cwd: dir, encoding: 'utf8' });
    return fs.readFileSync(argv, 'utf8').trim().split('\n').filter(Boolean);
  };

  for (const [label, from, to, pred] of [
    ['the threshold is quietly lowered to critical',
      '--audit-level=high', '--audit-level=critical',
      (a) => a.every(x => / --audit-level=high(\s|$)/.test(` ${x} `))],
    ['the production scope is dropped',
      ' --omit=dev', '', (a) => a.every(x => x.includes('--omit=dev'))],
    ['the report stops being machine-readable',
      ' --json', '', (a) => a.every(x => x.includes('--json'))],
    ['the command is turned into a no-op',
      'npm audit', 'npm audit --dry-run', (a) => a.every(x => !/--dry-run/.test(x))],
  ]) {
    const got = mutantArgv(from, to);
    check(`CONTROL: the argument assertions reject a step where ${label}`,
      got !== null && got.length > 0 && !pred(got),
      got === null
        ? `the anchor ${JSON.stringify(from)} is not in the shipped block, so this `
          + 'control never applied its mutation -- an unapplied mutation reads '
          + 'exactly like a caught one'
        : `the mutated step recorded [${got.join(' | ')}] and the assertion still `
          + 'accepted it');
  }

  // --- the arm this change is about --------------------------------------
  //
  // Exit 0 with nothing behind it. A stub npm on PATH, a wrapper that swallows
  // its child, a future change in exit semantics, or a false/suppressed audit output.
  // Before the discriminator was hoisted above the branch, every one of these
  // printed "audit clean" and let the release through.
  for (const [what, body] of [
    ['emits nothing at all', ''],
    ['emits a non-report object', ENDPOINT_500],
    ['emits unparseable noise', 'command not found: npm'],
    ['emits a report missing auditReportVersion', JSON.stringify({
      metadata: { dependencies: { prod: 97, dev: 0, optional: 0, peer: 0, peerOptional: 0, total: 97 }, vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } },
      vulnerabilities: {},
    })],
    ['emits a report with null vulnerabilities', JSON.stringify({
      auditReportVersion: 2,
      metadata: { dependencies: { prod: 97, dev: 0, optional: 0, peer: 0, peerOptional: 0, total: 97 }, vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } },
      vulnerabilities: null,
    })],
    ['emits a report missing metadata.vulnerabilities', JSON.stringify({
      auditReportVersion: 2,
      metadata: { dependencies: { prod: 97, dev: 0, optional: 0, peer: 0, peerOptional: 0, total: 97 } },
      vulnerabilities: {},
    })],
    ['emits a report showing high advisories despite exit 0', JSON.stringify({
      auditReportVersion: 2,
      metadata: { dependencies: { prod: 97, dev: 0, optional: 0, peer: 0, peerOptional: 0, total: 97 }, vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 } },
      vulnerabilities: { tar: { severity: 'high' } },
    })],
  ]) {
    const r = run(body, 0);
    check(`MUST-FAIL: an npm that exits 0 but ${what} is not a clean audit`,
      r.status === 1 && !/audit clean/.test(r.out),
      `exit ${r.status}: ${r.out.trim().slice(0, 200)}`);
  }

  // --- the failure arm keeps its own guard --------------------------------
  const unreachable = run(ENDPOINT_500, 1);
  check('an endpoint error is an instrument failure, not a vulnerability',
    unreachable.status === 1 && /INSTRUMENT failure/.test(unreachable.out)
    && !/found advisories/.test(unreachable.out),
    `exit ${unreachable.status}: ${unreachable.out.trim().slice(0, 240)}`);

  check('an unreachable registry is retried three times before giving up',
    unreachable.calls === 3, `npm was called ${unreachable.calls} time(s)`);

  // A pass and an instrument failure must be distinguishable in the log, or the
  // operator reading the run cannot tell which one they got.
  check('CONTROL: the clean and unreachable arms print different things',
    clean.out.trim() !== unreachable.out.trim() && clean.out.trim().length > 0,
    'both arms produced the same output -- the messages are not discriminating');

  check('no audit.err is left behind on any arm',
    [clean, advisory, unreachable].every(r => r.leftovers.length === 0),
    `left: ${[clean, advisory, unreachable].map(r => r.leftovers.join('|')).join(' / ')}`);

  // --- COVERAGE: a well-formed report is not a measurement -----------------
  //
  // The "metadata" discriminator above proves npm ANSWERED. Nothing proved it
  // LOOKED. A registry returning 200 with a correct-but-empty report is
  // structurally identical to a real clean audit, so no shape check can tell
  // them apart -- the shape is right; the report is a well-formed lie.
  //
  // The floor is an invariant rather than a threshold: the production closure
  // necessarily contains every dependency package.json declares.
  const reportWithProd = (prod) => JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities: {},
    metadata: {
      vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 },
      dependencies: { prod, dev: 0, optional: 0, peer: 0, peerOptional: 0, total: prod },
    },
  });

  const vacuous = run(reportWithProd(0), 0, 1);
  check('MUST-FAIL: a structurally perfect report that audited nothing is not a clean audit',
    vacuous.status === 1 && /INSTRUMENT failure/.test(vacuous.out)
    && !/audit clean/.test(vacuous.out),
    `exit ${vacuous.status}: ${vacuous.out.trim().slice(0, 240)}`);

  // The permanently reachable form, needing no hostile registry: --omit=dev
  // audits the production closure, so a closure that collapses passes vacuously
  // and keeps passing.
  const wrongProject = run(reportWithProd(3), 0, 14);
  check('MUST-FAIL: a report covering fewer packages than package.json declares is rejected',
    wrongProject.status === 1 && /INSTRUMENT failure/.test(wrongProject.out),
    `exit ${wrongProject.status}: ${wrongProject.out.trim().slice(0, 240)}`);

  // MUST-PASS, and it is the load-bearing half: a floor that rejects everything
  // is not a floor, it is an outage. 97 over 14 declared is this repo's real
  // shape as measured on 2026-09-04.
  const covered = run(reportWithProd(97), 0, 14);
  check('MUST-PASS CONTROL: a report whose closure covers the declared set still passes',
    covered.status === 0 && /audit clean/.test(covered.out)
    && /audit coverage: 97 production dependencies/.test(covered.out),
    `exit ${covered.status}: ${covered.out.trim().slice(0, 240)}`);

  // Anti-vacuity on the control itself: with nothing declared, `prod >= declared`
  // is satisfied by every report including an empty one, so the floor has to
  // refuse rather than wave it through.
  const noDeclared = run(reportWithProd(0), 0, 0);
  check('MUST-FAIL: a floor with nothing to stand on is refused, not satisfied',
    noDeclared.status === 1 && /vacuous/.test(noDeclared.out),
    `exit ${noDeclared.status}: ${noDeclared.out.trim().slice(0, 240)}`);

  check('CONTROL: a coverage failure and a real advisory read differently in the log',
    !/found advisories/.test(wrongProject.out) && /found advisories/.test(advisory.out),
    'a coverage failure and a vulnerability are not distinguishable to the operator');

  fs.rmSync(dir, { recursive: true, force: true });
} else {
  console.log(`  (bash unavailable or block missing -- ${BASH_BLOCK_CHECKS} checks `
    + 'SKIPPED, not passed; CI will run them)');
  skipped += BASH_BLOCK_CHECKS;
}

// Audit the constant against reality, computed before the check so it does not
// count itself.
if (bash.status === 0 && block) {
  const ran = (passed + failed) - beforeBashBlock;
  check('the skip count matches the number of checks it stands in for',
    ran === BASH_BLOCK_CHECKS,
    `the block ran ${ran} checks while the skip path claims ${BASH_BLOCK_CHECKS}`);
}

console.log(`passed ${passed}   failed ${failed}${skipped ? `   SKIPPED ${skipped}` : ''}`);
process.exit(failed ? 1 : 0);
