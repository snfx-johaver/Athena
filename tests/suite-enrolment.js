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
// point CI at `npm test` -> `test:unit` -- is correct, and the closing claim
// "Adding a test to test:unit is now enough" is true. But NOTHING VERIFIES
// THAT ANYONE DID IT. A test file that is never wired in never runs, and a
// test that never runs can never fail. It is invisible in exactly the way a
// passing test is invisible.
//
// That is the same failure shape as the outage the asset-versioning guard
// defends: a mechanism that reports success while doing nothing. And it is
// not hypothetical here -- three lines below that comment sat a second live
// instance, claiming test:security and test:site were "covered by the Verify
// server starts step". That step is a single `curl -f localhost:3000`. It has
// never invoked either suite. The claim was false when written.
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
// Deliberately NOT done: this guard does not parse workflow YAML to verify
// coverage claims. That would couple it to CI file structure and rot. It reads
// package.json and the filesystem only; the claims in ci.yml are kept honest
// by review, not by this file.
//
// Run: node tests/suite-enrolment.js

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TESTS_DIR = __dirname;
const PKG_PATH = path.join(ROOT, 'package.json');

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
  'social-no-double-post.mutations.js':
    'A mutation harness, not a suite, excluded for the same reason as the ' +
    'others: it writes defects into social/queue.js and social/db.js and ' +
    'reverts them, which CI must not do to tracked source on every push -- and ' +
    'least of all to the worker that publishes to a real LinkedIn profile. It ' +
    'grades social-no-double-post.js (14/14 killed) and verifies every restore ' +
    'by SHA-256 rather than by length. Two findings earned its keep. Its first ' +
    'run reported M8 -- dropping provider_post_id from the success INSERT -- as ' +
    'CRASH rather than KILLED, because the graded suite indexed [0] into an ' +
    'array the mutation had emptied; a non-zero exit with no red set is ' +
    'indistinguishable from a guard that noticed nothing, so that check now ' +
    'reads defensively and M8 dies by name. The second finding was a live bug. ' +
    'The guard originally required a provider-issued id before it would ' +
    'suppress a re-send, and M3/M13/M14 showed that rule was THREE ' +
    'mutually-masking layers -- the SQL predicate, the JS-side filter and the ' +
    'truthiness test at the use site -- so no single mutation changed ' +
    'behaviour and only a source pin held it. The masking was hiding a real ' +
    'duplicate: LinkedIn returns the id in x-restli-id or location, Headers.get ' +
    'yields null when both are absent, and the post is live anyway, so the ' +
    'strict read discarded our own success row and the retry posted again. A ' +
    'redundancy that nothing can kill is not depth, it is a place for a bug to ' +
    'sit. The rule is now one layer and each of M3/M13/M14 kills on its own. ' +
    'Run it by hand when the guard, the read predicate or the unique index ' +
    'changes: npm run test:no-double-post-mutations',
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
    'XTTS_REGRESSION_URL=http://192.168.1.5:10022 node tests/xtts-concurrency-regression.js',
  'security-check.js':
    'Not run by any workflow. Needs a running server (local, or remote via ' +
    'SNFX_BASE); its authenticated and ingest checks skip silently unless ' +
    'ADMIN_USER/ADMIN_PASS/FROST_INGEST_TOKEN are set, so a green run covers ' +
    'less than the full list. Run manually per SECURITY.md.',
  'site-test.js':
    'Not run by any workflow. Needs a server on localhost:3000 -- BASE is ' +
    'hardcoded with no env override, so unlike security-check.js it cannot be ' +
    'pointed at production. Run manually per SECURITY.md.',
  'kometa-galaxy.mutations.js':
    'A mutation harness, not a suite, excluded for the same reason as the ' +
    'others: it writes defects into lib/kometaLog.js, server.js, ' +
    'public/js/app.js and public/css/style.css and reverts them, which CI must ' +
    'not do to tracked source on every push. It grades kometa-galaxy.js (14/14 ' +
    'killed) and verifies every restore by SHA-256 rather than by length. Its ' +
    'first run earned its keep: one mutant -- dropping the openCollection guard ' +
    'from the error-attribution branch -- did NOT go red, and was right not to. ' +
    'The lookup that follows the guard returns undefined for a null key, so the ' +
    'branch exits either way and the mutation was a no-op dressed as a defect. ' +
    'It was replaced by one that stops the collection block closing at all, ' +
    'which attributes every later error to the last collection that ran. ' +
    'Run it by hand when kometa-galaxy.js changes: npm run test:galaxy-mutations',
  'state-tiers-agree.mutations.js':
    'A mutation harness, not a suite. It deliberately writes defects into ' +
    'FrostState.js, VoiceController.js, the stylesheet and its own target ' +
    'suite, then reverts them. Running it in the test chain would mean CI ' +
    'mutating tracked source on every push, and a crash mid-run would leave ' +
    'the tree corrupted. It measures whether state-tiers-agree.js is worth ' +
    'anything (13/13 killed); run it by hand when that suite changes.',
  'wake-word-secure-context.mutations.js':
    'A mutation harness, not a suite, excluded for the same reason as the one ' +
    'above: it writes defects into WakeWordDetector.js and reverts them, which ' +
    'CI must not do to tracked source on every push. It measures whether ' +
    'wake-word-secure-context.js is worth anything (7/7 killed) and asserts ' +
    'byte-for-byte restoration before exiting. It also carries its own lesson: ' +
    'the working tree is CRLF, so multi-line mutation patterns written with ' +
    '\\n silently match nothing. Its no-op detector reports an unapplied ' +
    'mutation as a SURVIVOR, never as a pass, which is the only reason that ' +
    'was caught rather than mistaken for five killed mutants. Run it by hand ' +
    'when _attachWorklet changes: npm run test:wakeword-mutations',
  'worklet-error-attribution.mutations.js':
    'A mutation harness, not a suite, excluded for the same reason as the two ' +
    'above: it writes defects into WakeWordDetector.js AND VoiceController.js ' +
    'and reverts them, which CI must not do to tracked source on every push. ' +
    'It measures whether worklet-error-attribution.js is worth anything (7/7 ' +
    'killed), including a mutant that restores the exact production defect a ' +
    'peer measured -- rethrowing the raw error so a 404 on a script reports ' +
    'the microphone as unavailable. Its per-edit no-op detector earned its ' +
    'keep on the first run: a multi-edit mutant where one pattern misses still ' +
    'changes the file, so a whole-file byte comparison calls it applied and ' +
    'the verdict is then about a defect nobody chose. Run it by hand when ' +
    '_attachWorklet or micPermissionFromDeviceError changes: ' +
    'npm run test:attribution-mutations',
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
  'release-workflow-guard.mutations.js':
    'A mutation harness, not a suite, excluded for the same reason as the ' +
    'others: it writes defects into .github/workflows/release.yml and reverts ' +
    'them, which CI must not do to tracked source on every push -- and least of ' +
    'all to the workflow that would be interpreting the edit as it ran. It ' +
    'measures whether release-workflow-guard.js is worth anything (6/6 killed). ' +
    'Its first draft carries the lesson: one mutation replaced the workflow\'s ' +
    'own COMMENT rather than its code, because that comment quotes `git push ' +
    '--follow-tags origin main` verbatim while explaining why the guard exists, ' +
    'and a first-match replace found the prose first. It reported MISSED -- a ' +
    'real guard accused by an instrument that had measured documentation. Every ' +
    'anchor here now asserts it matches exactly once before applying, which is ' +
    'the only cheap defence against prose that quotes code. Run it when the ' +
    'concurrency block or the push step changes: ' +
    'npm run test:release-workflow-mutations',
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
  'timeout-error-attribution.mutations.js':
    'A mutation harness, not a suite, excluded for the same reason as the ' +
    'three above: it writes defects into errors.js AND VoiceController.js and ' +
    'reverts them, which CI must not do to tracked source on every push. It ' +
    'measures whether timeout-error-attribution.js is worth anything (12/12 ' +
    'killed). Two of its mutants exist because the design is deliberately ' +
    'REDUNDANT -- abort(reason) and the timedOut flag both produce a ' +
    'FrostTimeoutError, so breaking either one alone leaves the observable ' +
    'behaviour intact and the suite green. Redundancy is what makes a suite ' +
    'lie, so each mechanism is broken separately. Mutant 6 was killed by ' +
    'exactly one check -- the identity assertion that the rejection IS the ' +
    'object handed to abort() -- which did not exist until this harness ' +
    'demanded it, and without which half the design would have shipped ' +
    'untested while looking covered. Run it by hand when errors.js or ' +
    'micPermissionFromDeviceError changes: npm run test:timeout-mutations',
  'wake-word-visibility.mutations.js':
    'A mutation harness, not a suite, excluded for the same reason as the ' +
    'four above: it writes defects into three tracked files -- ' +
    'VoiceController.js, Frost.js and WakeWordDetector.js -- and reverts ' +
    'them, which CI must not do on every push. It measures whether ' +
    'wake-word-visibility.js is worth anything (21/21 killed). It earned its ' +
    'keep immediately: one mutant reordered the `unsupported` and `running` ' +
    'checks in _wakeWordStatus and SURVIVED with all 60 checks green, because ' +
    'the two facts never conflict in a real detector -- _attachWorklet returns ' +
    'before `running` is set. The ordering was therefore correct only by an ' +
    'invariant living in another file, exactly the "safe by call-graph ' +
    'separation, not by design" shape a peer flagged for AbortError. A ' +
    'scenario that cannot occur today was added so the ordering is asserted ' +
    'rather than inherited. Run it by hand when the meter, _wakeWordStatus, ' +
    'or the detector flags change: npm run test:wake-visibility-mutations',
  'turn-acoustics.mutations.js':
    'A mutation harness, not a suite, excluded for the same reason as the ' +
    'five above: it writes defects into VoiceController.js and ' +
    'lib/turnAcoustics.js and reverts them, which CI must not do on every ' +
    'push. It grades voice-far-field-instrumentation.js and turn-acoustics.js ' +
    'together, because the client measures and the server is the only durable ' +
    'corpus, and a field dropped at either end is equally gone (12/12 killed). ' +
    'It earned its keep before it ever ran. The fix it guards gates the ' +
    'acoustic payload on a poll counter, and enumerating mutants surfaced two ' +
    '-- deleting the increment, and letting it drift inside the loudness ' +
    'guard -- that null EVERY payload rather than restoring the old bug, and ' +
    'that every source check would then have passed, because the guard, the ' +
    'peak and the count are each correct at their own site while the defect ' +
    'sits in where the counter is incremented. The ordering check that kills ' +
    'them was written in response and both died on the first run. Stated ' +
    'plainly because the tempting version -- that they survived and the ' +
    'harness caught them -- is a better story and did not happen. Run it by ' +
    'hand when the acoustics payload or the sanitiser changes: ' +
    'npm run test:acoustics-mutations',
  'speech-evidence.mutations.js':
    'A mutation harness, not a suite, excluded for the same reason as the ' +
    'others: it writes defects into lib/speechEvidence.js and reverts them, ' +
    'which CI must not do to tracked source on every push. It grades ' +
    'speech-evidence.js against the decoder-loop rule added in 5.24.9 and the ' +
    'distinct-segment discriminator added in 5.25.2 (10/10 killed). Unlike ' +
    'the harnesses above it reports WHICH checks died, by ' +
    'name: the graded suite fails fast on the first assert to throw, so a ' +
    'plain run attributes every mutant to whichever check sits earliest in the ' +
    'file, which is a kill count wearing the costume of evidence. It therefore ' +
    'rebuilds the suite with a non-fatal check() into a copy in the OS temp ' +
    'directory, and refuses to run at all if that helper no longer matches. ' +
    'Its two most valuable mutants are the ones that do NOT restore the old ' +
    'bug -- firing on text length instead of repetition, and collapsing the ' +
    'new reason code back into filler-weak-speech. Both leave every turn ' +
    'dropped and would pass any check asserting only keep === false, which is ' +
    'why every check in the graded suite asserts the reason code. Run it by ' +
    'hand when the repetition rule or its floor changes: ' +
    'npm run test:speech-evidence-mutations',
  'admin-gallery-editor.mutations.js':
    'A mutation harness, not a suite, excluded for the same reason as the ' +
    'others: it writes defects into public/js/admin.js and reverts them, which ' +
    'CI must not do to tracked source on every push. It grades ' +
    'admin-gallery-editor.js (19/19 killed). Its first run failed usefully in ' +
    'three separate ways, all of them the guard\'s fault rather than the ' +
    'harness\'s. ADD_CLEARS_INPUT passed with the input reset deleted, because ' +
    'the DOM shim starts value at "" and the assertion had never seen it hold ' +
    'anything else -- a vacuous check that looked like coverage. NO_INNERHTML ' +
    'scanned a region regex anchored from postGalleryItems to the first "  }", ' +
    'which is the end of setPostGallery: it stopped short of renderPostGallery, ' +
    'the only place markup could be written, so injecting innerHTML left it ' +
    'green. It now scans the exact text the sandbox executes, which cannot ' +
    'drift from what runs. And the index-versus-item caption binding turned out ' +
    'to be unreachable by any gesture -- every mutation re-renders and hands ' +
    'each new input a correct index -- so it is asserted in the source and ' +
    'labelled structural rather than left looking behavioural. Two mutants also ' +
    'crash the sandbox instead of failing assertions, which is why the guard ' +
    'reports its red set from an uncaughtException handler: a non-zero exit ' +
    'with no red set is indistinguishable from a guard that noticed nothing. ' +
    'Run it by hand when the gallery editor changes: ' +
    'npm run test:gallery-editor-mutations',
};

// ---------------------------------------------------------------------------
// Pure rule engine. No I/O, so it can be exercised against synthetic fixtures.
// ---------------------------------------------------------------------------
function evaluate({ present, chained, excluded }) {
  const presentSet = new Set(present);
  const chainedSet = new Set(chained);
  const excludedSet = new Set(excluded);
  return {
    // In tests/ but neither run by CI nor knowingly excluded. The cold-start case.
    unwired: present.filter(f => !chainedSet.has(f) && !excludedSet.has(f)),
    // Named in the chain but absent from disk. Fails npm test today with an
    // opaque "Cannot find module"; this names it.
    missing: chained.filter(f => !presentSet.has(f)),
    // Both excluded and chained: the allowlist claims it cannot run in CI
    // while CI runs it anyway. One of the two is wrong.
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

// Enumerate .js DIRECTLY in tests/ -- no recursion, so tests/fixtures/ is
// excluded structurally rather than by a pattern that could drift.
const present = fs.readdirSync(TESTS_DIR, { withFileTypes: true })
  .filter(e => e.isFile() && e.name.endsWith('.js'))
  .map(e => e.name)
  .sort();

const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
const scripts = pkg.scripts || {};
const unitScript = scripts['test:unit'] || '';

// Parse `node tests/<file>.js` out of the chain.
const chained = [...unitScript.matchAll(/node\s+tests\/([\w.-]+\.js)/g)].map(m => m[1]);

// ---- ANTI-VACUOUS: non-emptiness BEFORE any judgement about contents ----
// If either set is empty, every containment assertion below is trivially
// satisfiable and the run proves nothing.
ok(present.length >= 15,
  `tests/ enumeration found a meaningful number of files (${present.length})`,
  'too few .js files matched -- the enumeration is probably broken, which would ' +
  'make every enrolment assertion below vacuously true');

ok(unitScript.length > 0, 'package.json defines a test:unit script',
  'test:unit is missing or empty -- the chain cannot be checked');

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

// ---- rule 5: excluded means "deliberately not in CI", not "abandoned" ----
// The strong form. Asserting merely that SOME script exists would still pass
// after someone repointed it at a different file, which is exactly the quiet
// abandonment this is meant to catch -- so the script must reference the file.
for (const [file, reason] of Object.entries(EXCLUDED)) {
  const runners = Object.entries(scripts)
    .filter(([name, cmd]) => name !== 'test' && name !== 'test:unit' && cmd.includes(`tests/${file}`))
    .map(([name]) => name);

  ok(runners.length > 0,
    `excluded ${file} still has an npm script that runs it`,
    `no script in package.json references tests/${file} -- it is excluded from CI ` +
    'AND unrunnable by name, which is abandonment rather than a deliberate exclusion');

  ok(typeof reason === 'string' && reason.trim().length > 0,
    `excluded ${file} carries a reason`);
}

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
