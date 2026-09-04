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
 * `run:` block byte-verbatim out of .github/workflows/ci.yml, runs it under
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

const ymlPath = path.join(__dirname, '..', '.github', 'workflows', 'ci.yml');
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
check('the audit step is present in ci.yml', stepAt !== -1,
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

const bash = spawnSync('bash', ['--version'], { stdio: 'ignore' });

// ONE number, used by the skip path and audited by the run path below, for the
// same reason deploy-rollback-scripts.js carries one: a hand-kept count that is
// never compared against reality drifts in the flattering direction.
const BASH_BLOCK_CHECKS = 9;
const beforeBashBlock = passed + failed;

if (bash.status === 0 && block) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snfx-audit-'));

  // Run the shipped block with `npm` and `sleep` replaced. `sleep` is stubbed
  // because the real retry path waits 60s; nothing under test depends on it
  // having elapsed, only on the loop having gone round.
  const run = (stdout, code) => {
    const counter = path.join(dir, 'calls');
    fs.writeFileSync(counter, '');
    const preamble = [
      `CTR=${JSON.stringify(counter)}`,
      `FIX=${JSON.stringify(stdout)}`,
      `FIXCODE=${code}`,
      'npm() { printf x >> "$CTR"; printf \'%s\' "$FIX"; return "$FIXCODE"; }',
      'sleep() { :; }',
      '',
    ].join('\n');
    const r = spawnSync('bash', ['-c', preamble + block],
      { cwd: dir, encoding: 'utf8' });
    return {
      status: r.status,
      out: `${r.stdout || ''}${r.stderr || ''}`,
      calls: fs.readFileSync(counter, 'utf8').length,
      leftovers: fs.readdirSync(dir).filter(f => f !== 'calls'),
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

  // --- the arm this change is about --------------------------------------
  //
  // Exit 0 with nothing behind it. A stub npm on PATH, a wrapper that swallows
  // its child, a future change in exit semantics. Before the discriminator was
  // hoisted above the branch, every one of these printed "audit clean" and let
  // the release through.
  for (const [what, body] of [
    ['emits nothing at all', ''],
    ['emits a non-report object', ENDPOINT_500],
    ['emits unparseable noise', 'command not found: npm'],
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
