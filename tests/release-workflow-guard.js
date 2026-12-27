// Guard: the Release workflow must be serialised.
//
// THE DEFECT. .github/workflows/release.yml triggers on every push to main and
// then does four non-idempotent, non-commutative things: bump package.json,
// rewrite CHANGELOG.md, create an annotated tag, and `git push --follow-tags
// origin main`. Nothing in the file prevented two of those runs overlapping.
//
// The window was measured, not assumed. The last ten runs of that workflow took
// 66, 70, 71, 73, 85, 330, 344 and 347 seconds -- three of them over five
// minutes. A second merge to main inside the window starts a second run against
// a different tree. The loser's branch push is rejected as non-fast-forward,
// but `--follow-tags` creates the tag before the push and the two ref updates
// are not atomic, so a rejected run can still leave a tag pointing at a commit
// that is not on main: a released version whose tree was never released.
//
// This was not a novel discovery. The identical hazard was found, proven and
// fixed in a sibling repository, and the fix never crossed over -- which is the
// repository's own Lesson 176 (a fix lives in an artefact; the defect lives in
// the model) reappearing across repository boundaries instead of across
// instruments.
//
// WHY THIS FILE EXISTS RATHER THAN A REVIEW NOTE. A `concurrency:` block is two
// lines that no test exercises, no runtime imports and no developer ever reads
// again. It is deletable by accident in any workflow edit and its absence is
// completely silent -- the workflow keeps working, right up until two merges
// land close together. That is the exact profile of a guard that must be
// pinned by something that fails loudly.
//
// VACUITY. A guard that reads a file it cannot find, or parses to an empty
// object, would pass every assertion below while proving nothing. So the file
// is required to exist, to parse, and to contain the jobs this workflow is
// known to have, BEFORE any claim about concurrency is judged. And the rule
// itself is exercised against synthetic inputs that do not depend on the repo,
// so a run against a broken read still proves the rule works.
//
// Run: node tests/release-workflow-guard.js

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const vm = require('vm');
const os = require('os');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { selectReleaseRegressionEvidence } = require('../scripts/release-regression-evidence.cjs');

const ROOT = path.join(__dirname, '..');
const WF = path.join(ROOT, '.github', 'workflows', 'release.yml');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass += 1; console.log(`  \u2713 ${name}`); } else {
    fail += 1;
    console.log(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`);
  }
}

// ---------------------------------------------------------------------------
// The rule, as a pure function. Everything the repo assertions below rely on is
// decided here, so it can be exercised on inputs the repository does not
// contain -- including the broken ones it must reject.
// ---------------------------------------------------------------------------

// A workflow is serialised iff it declares a concurrency group AND that group
// is not cancellable. Both halves matter and they fail differently: a missing
// group means unlimited parallelism, while `cancel-in-progress: true` means a
// release can be killed between its tag push and its branch push.
function serialisationVerdict(doc) {
  if (!doc || typeof doc !== 'object') return { ok: false, why: 'not a mapping' };
  const c = doc.concurrency;
  if (c === undefined) return { ok: false, why: 'no concurrency block' };
  const group = typeof c === 'string' ? c : c && c.group;
  const cancel = typeof c === 'string' ? false : Boolean(c && c['cancel-in-progress']);
  if (!group || !String(group).trim()) return { ok: false, why: 'concurrency block has no group' };
  if (cancel) return { ok: false, why: 'cancel-in-progress is true' };
  return { ok: true, group: String(group), cancel };
}

console.log('\nrelease workflow serialisation\n');

// --- the rule engine, on synthetic input -----------------------------------
ok(serialisationVerdict({ on: {}, jobs: {} }).ok === false,
  'MUST-FAIL: a workflow with no concurrency block is not serialised');
ok(serialisationVerdict({ concurrency: { group: 'release', 'cancel-in-progress': true } }).ok === false,
  'MUST-FAIL: a cancellable group is not serialised');
ok(serialisationVerdict({ concurrency: { 'cancel-in-progress': false } }).ok === false,
  'MUST-FAIL: cancel-in-progress alone, with no group, is not serialised');
ok(serialisationVerdict({ concurrency: { group: '   ' } }).ok === false,
  'MUST-FAIL: a blank group name is not a group');
ok(serialisationVerdict(null).ok === false,
  'MUST-FAIL: an unparsed workflow is not serialised');
ok(serialisationVerdict({ concurrency: { group: 'release-x', 'cancel-in-progress': false } }).ok === true,
  'CONTROL: a named, non-cancelling group IS serialised -- the rule can return true');
ok(serialisationVerdict({ concurrency: 'release-x' }).ok === true,
  'CONTROL: the shorthand string form is accepted, and defaults to not cancelling');

// --- the repository, and only after proving the read is real ---------------
ok(fs.existsSync(WF), 'the release workflow exists at the path this guard reads');
const raw = fs.readFileSync(WF, 'utf8');
ok(raw.length > 200, 'the workflow file is non-trivial', `read ${raw.length} bytes`);

let doc = null;
let parseErr = null;
try { doc = yaml.load(raw); } catch (e) { parseErr = e; }
ok(parseErr === null, 'the workflow is valid YAML', parseErr && parseErr.message);
ok(doc && typeof doc === 'object', 'the workflow parses to a mapping');

// Non-vacuity: if these stop matching, the file has been restructured and every
// assertion below is about something other than the workflow it was written for.
ok(doc && doc.jobs && Object.keys(doc.jobs).length > 0,
  'the workflow declares at least one job -- otherwise the assertions below are vacuous',
  doc && doc.jobs ? `${Object.keys(doc.jobs).length} jobs` : 'no jobs key');
ok(doc && doc.jobs && Object.prototype.hasOwnProperty.call(doc.jobs, 'release'),
  'the release job is still named `release`');

// `on` is parsed by js-yaml 3/4 as the boolean true in YAML 1.1, so read both.
const on = doc && (doc.on !== undefined ? doc.on : doc[true]);
ok(on && on.push && Array.isArray(on.push.branches) && on.push.branches.includes('main'),
  'the workflow still triggers on push to main -- the trigger this guard is about',
  JSON.stringify(on));
ok(on && on.push && on.push.paths === undefined && on.push['paths-ignore'] === undefined,
  'the release trigger has no path filter that could silently skip a required release',
  JSON.stringify(on && on.push));
ok(on && Object.prototype.hasOwnProperty.call(on, 'workflow_dispatch'),
  'an operator can explicitly release deferred source through manual dispatch');

function shouldRelease(message, { ref = 'refs/heads/main', eventName = 'push' } = {}) {
  return vm.runInNewContext(doc.jobs.release.if, {
    github: {
      ref,
      event_name: eventName,
      event: eventName === 'workflow_dispatch' ? {} : { head_commit: { message } },
    },
    startsWith: (text, prefix) => text.toLowerCase().startsWith(prefix.toLowerCase()),
    contains: (text, fragment) => text.toLowerCase().includes(fragment.toLowerCase()),
    always: () => true,
    failure: () => false,
    cancelled: () => false,
  }, { timeout: 1000 });
}
ok(shouldRelease('feat(web): update music catalogue') === true,
  'CONTROL: normal main merges still release');
ok(shouldRelease('chore(release): 5.60.5') === false,
  'release-generated commits do not loop');
ok(shouldRelease('feat(web): update music catalogue\n\n[skip release]') === false,
  'an explicit merge-body marker suppresses the release job');
ok(shouldRelease('feat(web): update music catalogue [SKIP RELEASE]') === false,
  'the marker follows GitHub expression case-insensitive matching');
ok(shouldRelease('feat(web): update music catalogue [skip releases]') === true,
  'similar text is not an explicit skip-release marker');
ok(shouldRelease(undefined, { eventName: 'workflow_dispatch' }) === true,
  'manual main dispatch releases deferred source without requiring a push payload');
ok(shouldRelease('feat: deferred [skip release]', {
  eventName: 'workflow_dispatch', ref: 'refs/heads/recovery',
}) === false, 'manual dispatch cannot publish from a non-main ref');
ok(shouldRelease('feat: recovery', { ref: 'refs/heads/recovery' }) === false,
  'the release job itself refuses non-main push refs');

// --- the claim ---------------------------------------------------------------
const v = serialisationVerdict(doc);
ok(v.ok, 'the release workflow is serialised by a non-cancelling concurrency group', v.why);
ok(v.ok && /github\.ref/.test(v.group),
  'the group is keyed on github.ref, so main serialises without blocking other refs',
  `group = ${v.group}`);
ok(v.ok && v.cancel === false,
  'cancel-in-progress is false -- a release must queue, never be killed mid-push');

// The push step is the thing being protected. If it ever stops using
// --follow-tags the reasoning in the workflow comment needs revisiting, so pin
// it: this guard should go red when its own premise changes.
const steps = (doc && doc.jobs && doc.jobs.release && doc.jobs.release.steps) || [];
ok(doc.jobs.release.needs === 'regression',
  'release requires passing Regression evidence before any write-capable step');
ok(doc.jobs.regression?.['runs-on'] === 'ubuntu-latest'
  && doc.jobs.regression?.steps?.some(step =>
    step.run === 'node scripts/release-regression-evidence.cjs'),
  'the dependency verifies reusable exact-source Regression evidence');
ok(doc.jobs.regression?.if === undefined,
  'the required Regression evidence cannot be conditionally skipped');
ok(typeof doc.jobs.release.if === 'string' && !/\b(?:always|failure|cancelled)\s*\(/i.test(doc.jobs.release.if),
  'release preserves the implicit success gate instead of bypassing missing or failed evidence');
ok(doc.jobs.regression?.permissions?.contents === 'read'
  && doc.jobs.regression?.permissions?.actions === 'read'
  && doc.jobs.regression?.permissions?.['pull-requests'] === 'read',
  'evidence lookup has only read permissions');
ok(steps.find(step => step.uses?.startsWith('actions/checkout@'))?.with?.ref === '${{ github.sha }}',
  'release builds the same immutable event revision whose evidence was verified');
ok(steps.find(step => step.run?.includes('node scripts/package-release.cjs'))?.name
  === 'Smoke-test images and sign registry-free release archives',
  'release performs only the package-level image and manifest smoke checks after evidence reuse');
const pushStep = steps.find(s => s && typeof s.run === 'string' && s.run.includes('git push'));
ok(Boolean(pushStep), 'the release job still pushes with git');
ok(Boolean(pushStep) && /--follow-tags/.test(pushStep.run),
  'the push still uses --follow-tags -- the non-atomic ref update this guard protects',
  pushStep && pushStep.run.trim());

{
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-detached-publish-'));
  const remote = path.join(fixture, 'remote.git');
  const publisher = path.join(fixture, 'publisher');
  fs.mkdirSync(publisher);
  const git = (cwd, args, allowFailure = false) => {
    const result = spawnSync('git', cwd === remote ? ['--git-dir=' + remote, ...args] : args,
      { cwd, encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024 });
    if (result.error || result.status === null || !allowFailure && result.status !== 0) {
      throw new Error(result.error?.message || result.stderr || 'Disposable Git command failed');
    }
    return result;
  };
  const run = args => git(publisher, args).stdout.trim();
  try {
    git(fixture, ['init', '--bare', remote]);
    run(['init', '--initial-branch=seed']);
    run(['config', 'user.name', 'Release fixture']);
    run(['config', 'user.email', 'release-fixture@example.invalid']);
    run(['config', 'commit.gpgsign', 'false']);
    run(['config', 'tag.gpgsign', 'false']);
    fs.writeFileSync(path.join(publisher, 'release.txt'), 'base\n');
    run(['add', 'release.txt']);
    run(['commit', '-m', 'chore: fixture base']);
    run(['remote', 'add', 'origin', remote]);
    run(['push', 'origin', 'HEAD:refs/heads/main']);
    const base = run(['rev-parse', 'HEAD']);
    run(['checkout', '--detach', base]);
    run(['branch', '-D', 'seed']);
    assert.notEqual(git(publisher, ['show-ref', '--verify', 'refs/heads/main'], true).status, 0);
    fs.writeFileSync(path.join(publisher, 'release.txt'), 'release\n');
    run(['commit', '-am', 'chore(release): fixture']);
    run(['tag', '-a', 'v0.0.1', '-m', 'fixture release']);
    const head = run(['rev-parse', 'HEAD']);
    const tag = run(['rev-parse', 'refs/tags/v0.0.1']);
    const original = git(publisher, ['push', '--atomic', '--follow-tags', 'origin', 'main'], true);
    assert.notEqual(original.status, 0);
    assert.match(original.stderr, /src refspec main does not match any/);
    assert.equal(git(remote, ['rev-parse', 'refs/heads/main']).stdout.trim(), base);
    assert.notEqual(git(remote, ['show-ref', '--verify', 'refs/tags/v0.0.1'], true).status, 0);
    const command = pushStep.run.trim().split(/\s+/);
    assert.equal(command.shift(), 'git');
    run(command);
    assert.equal(git(remote, ['rev-parse', 'refs/heads/main']).stdout.trim(), head);
    assert.equal(git(remote, ['rev-parse', 'refs/tags/v0.0.1']).stdout.trim(), tag);
    assert.equal(git(remote, ['rev-parse', 'refs/tags/v0.0.1^{}']).stdout.trim(), head);
    ok(true, 'detached publisher without local main publishes exact HEAD and annotated tag; original command changes neither');
  } catch (error) {
    ok(false, 'detached publisher must update remote main and tag from the tested workflow command', error.message);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}

function immutableActionRefVerdict(uses) {
  const match = /^([^@\s]+)@([0-9a-f]{40})$/.exec(String(uses || ''));
  return match
    ? { ok: true, action: match[1], sha: match[2] }
    : { ok: false, why: 'action reference is not a full 40-character commit SHA' };
}

ok(immutableActionRefVerdict('softprops/action-gh-release@efb35369e0ad2afab669f228072c1b0d510eae64').ok,
  'CONTROL: a third-party action pinned to a full commit SHA is immutable');
ok(!immutableActionRefVerdict('softprops/action-gh-release@v3').ok,
  'MUST-FAIL: a mutable major tag is not an immutable action reference');
ok(!immutableActionRefVerdict('softprops/action-gh-release@efb3536').ok,
  'MUST-FAIL: an abbreviated SHA is not an immutable action reference');

const releaseObjectStep = steps.find(s => s && s.name === 'Create GitHub Release');
const releaseObjectRef = immutableActionRefVerdict(releaseObjectStep && releaseObjectStep.uses);
ok(Boolean(releaseObjectStep),
  'the GitHub Release object is still created by the named step');
ok(releaseObjectRef.ok,
  'the write-capable third-party release action is pinned to a full commit SHA',
  releaseObjectStep && releaseObjectStep.uses);
ok(releaseObjectRef.ok && releaseObjectRef.action === 'softprops/action-gh-release',
  'the pinned action is still softprops/action-gh-release',
  releaseObjectRef.action);
ok(releaseObjectRef.ok && releaseObjectRef.sha === 'efb35369e0ad2afab669f228072c1b0d510eae64',
  'the action stays on the reviewed v3.0.3 commit',
  releaseObjectRef.sha);

// ---------------------------------------------------------------------------
// WHAT `concurrency:` STRUCTURALLY CANNOT DO (2026-09-14 outage).
//
// Everything above this line is about serialising release runs against each
// other. That is a real property and it holds. It is also not the property the
// 2026-09-14 outage violated, and the gap is worth stating precisely because
// the obvious reading of that incident -- "the concurrency guard failed" -- is
// wrong and sends the next reader to edit the wrong two lines.
//
// `concurrency` governs WORKFLOW RUNS. The other writer to `main` is a MERGE,
// which is an event and not a run, so it is not a member of any concurrency
// group and no value of `group:` or `cancel-in-progress:` can serialise against
// it. Run A checks out main at X, spends the measured 66-347 seconds bumping
// and tagging, and during that window a maintainer merges another PR so main
// becomes Y. Run A is correctly serialised and completely stale.
//
// Staleness alone would be survivable -- git would reject the branch update.
// It became CORRUPTION because `git push --follow-tags` updates refs
// INDEPENDENTLY: the branch update was rejected non-fast-forward and the tag
// update had already succeeded. v5.13.2 ended up on b5351c66, a commit that
// never reached main, while main's package.json stayed 5.13.1 -- the exact
// "package.json behind newest tag" state that fails every later release with
// `fatal: tag already exists` and reds every PR via
// tests/release-version-monotonic.js.
//
// So there are two properties here that the serialisation assertions above are
// completely blind to, and both were verified blind: with the freshness step
// deleted and with `--atomic` removed, every assertion above still passed.
//
//   FRESHNESS -- the ref about to be overwritten is re-read immediately before
//   the push, and a move is fatal BY NAME rather than as a bare
//   non-fast-forward that a dozen unrelated mistakes also produce.
//
//   ATOMICITY -- tag and branch land together or not at all, so the freshness
//   check failing open cannot still leave an orphaned tag.
//
// Freshness without atomicity is a smaller window, not a closed one; atomicity
// without freshness is a correct refusal with an unreadable reason. Both, or
// the incident is only less likely.
// ---------------------------------------------------------------------------

// The rule, as a pure function over a step list, so it can be exercised on
// shapes this workflow does not have -- including the ones it must reject.
function publishSafetyVerdict(jobSteps) {
  if (!Array.isArray(jobSteps) || jobSteps.length === 0) return { ok: false, why: 'no steps' };
  const runs = jobSteps.map(s => (s && typeof s.run === 'string' ? s.run : ''));

  const pushIdx = runs.findIndex(r => /git push/.test(r));
  if (pushIdx === -1) return { ok: false, why: 'no push step' };

  // A freshness check is a re-read of origin/main that is FATAL on mismatch.
  // All three clauses matter: a fetch that is never compared proves nothing, a
  // comparison that is never acted on proves less, and an arm that exits 0
  // turns the whole step into a comment.
  const freshIdx = runs.findIndex(r =>
    /git fetch[^\n]*origin[\s\S]*?main/.test(r) &&
    /rev-parse/.test(r) &&
    /REMOTE"?\s*!=\s*"?\$EXPECTED[\s\S]*?exit 1/.test(r));
  if (freshIdx === -1) return { ok: false, why: 'no fatal re-read of origin/main before the push' };
  if (freshIdx > pushIdx) return { ok: false, why: 'the freshness check runs AFTER the push it is supposed to gate' };

  // The comparison needs something to compare TO. If the recorded base SHA is
  // not carried into the step, $EXPECTED expands to empty and the check becomes
  // "" != <sha>, which is always true -- fatal on every run rather than never,
  // but either way not a measurement of freshness.
  if (!/steps\.base\.outputs\.sha/.test(runs[freshIdx])) {
    return { ok: false, why: 'the freshness check does not read the recorded base SHA' };
  }
  const recorder = jobSteps.find(s => s && s.id === 'base' && typeof s.run === 'string' && /GITHUB_OUTPUT/.test(s.run));
  if (!recorder) return { ok: false, why: 'nothing records the base SHA the freshness check reads' };

  if (!/--atomic/.test(runs[pushIdx])) return { ok: false, why: 'the push is not atomic' };
  return { ok: true, pushIdx, freshIdx };
}

// --- the rule engine, on synthetic input -----------------------------------
const RECORDER = { id: 'base', run: 'echo "sha=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"' };
const FRESH = {
  run: 'git fetch --no-tags origin main\nEXPECTED=\'${{ steps.base.outputs.sha }}\'\n' +
       'REMOTE=$(git rev-parse FETCH_HEAD)\nif [ "$REMOTE" != "$EXPECTED" ]; then\n  exit 1\nfi',
};
const PUSH_ATOMIC = { run: 'git push --atomic --follow-tags origin main' };
const PUSH_PLAIN = { run: 'git push --follow-tags origin main' };

ok(publishSafetyVerdict([RECORDER, FRESH, PUSH_ATOMIC]).ok === true,
  'CONTROL: record base, re-read origin/main fatally, push atomically IS safe -- the rule can return true');
ok(publishSafetyVerdict([RECORDER, FRESH, PUSH_PLAIN]).ok === false,
  'MUST-FAIL: a non-atomic push can strand the tag when the branch update is rejected');
ok(publishSafetyVerdict([RECORDER, PUSH_ATOMIC]).ok === false,
  'MUST-FAIL: atomicity without a freshness check refuses correctly but never says why');
ok(publishSafetyVerdict([RECORDER, PUSH_ATOMIC, FRESH]).ok === false,
  'MUST-FAIL: a freshness check placed after the push gates nothing');
ok(publishSafetyVerdict([RECORDER,
  { run: 'git fetch --no-tags origin main\nREMOTE=$(git rev-parse FETCH_HEAD)\n' +
         'EXPECTED=\'${{ steps.base.outputs.sha }}\'\nif [ "$REMOTE" != "$EXPECTED" ]; then\n  echo moved\nfi' },
  PUSH_ATOMIC]).ok === false,
  'MUST-FAIL: a freshness check that notices the move and exits 0 is a comment');
ok(publishSafetyVerdict([RECORDER,
  { run: 'git fetch --no-tags origin main\nREMOTE=$(git rev-parse FETCH_HEAD)' }, PUSH_ATOMIC]).ok === false,
  'MUST-FAIL: fetching the ref without comparing it proves nothing');
ok(publishSafetyVerdict([FRESH, PUSH_ATOMIC]).ok === false,
  'MUST-FAIL: comparing against a base SHA that nothing recorded compares against empty');
ok(publishSafetyVerdict([]).ok === false, 'MUST-FAIL: an empty step list is not safe');
ok(publishSafetyVerdict(null).ok === false, 'MUST-FAIL: an unparsed job is not safe');

// --- the claim, against the real workflow -----------------------------------
const ps = publishSafetyVerdict(steps);
ok(ps.ok, 'the release job re-reads main before pushing and pushes atomically', ps.why);
ok(Boolean(pushStep) && /--atomic/.test(pushStep.run),
  'the push is --atomic -- tag and branch land together or not at all',
  pushStep && pushStep.run.trim());
ok(ps.ok && ps.freshIdx < ps.pushIdx,
  'the freshness re-check is ordered BEFORE the push it gates',
  `fresh=${ps.freshIdx} push=${ps.pushIdx}`);

// CONTROL for the ordering assertion above, which is a comparison between two
// indices and would read as a pass if either were -1 or if the two resolved to
// the same step. Prove both were really found, and separately.
ok(ps.ok && ps.freshIdx >= 0 && ps.pushIdx >= 0 && ps.freshIdx !== ps.pushIdx,
  'CONTROL: the freshness step and the push step are two distinct, located steps',
  `fresh=${ps.freshIdx} push=${ps.pushIdx}`);


// A LATENT COUPLING BETWEEN TWO LINES THAT DO NOT REFERENCE EACH OTHER.
//
// `group: release-${{ github.ref }}` serialises this workflow only because the
// trigger makes github.ref CONSTANT -- `on: push: branches: [main]`, one branch.
// The adequacy is a property of the TRIGGER, not of the group expression. Add a
// second branch to that list and the guard keeps looking correct while silently
// ceasing to serialise anything: each branch would get its own concurrency
// group, two releases could run at once, and every assertion above would still
// pass. The failure is invisible at the site of the change.
//
// This is the rule from Lesson 178 applied to a premise that CAN be tested:
// when a design rests on something being true, do not leave its violation
// silent. The pairing is asserted here so that widening the trigger turns a
// quiet loss of serialisation into a red test naming the reason.
//
// Deliberately NOT a demand that the trigger stay single-branch forever -- if
// someone genuinely wants releases from more than one branch, the answer is to
// re-key the group (github.workflow, or a constant) and update this check. The
// point is that they must do it ON PURPOSE.
const branches = (on && on.push && on.push.branches) || [];
const refKeyed = v.ok && /github\.ref/.test(v.group);
ok(!refKeyed || branches.length === 1,
  'a ref-keyed group only serialises while the trigger names exactly one branch',
  `group = ${v.ok ? v.group : 'n/a'}, branches = ${JSON.stringify(branches)}`);

// MUST-FIND control for the arm above. A conditional assertion whose premise is
// false passes without measuring anything, and `!refKeyed || ...` is exactly
// that shape -- so prove the premise holds on the real workflow, or the check
// above is a statement about nothing.
ok(refKeyed,
  'CONTROL: the real group IS ref-keyed, so the pairing check above is not vacuous');
ok(branches.length === 1 && branches[0] === 'main',
  'CONTROL: the real trigger names exactly one branch, and it is main',
  JSON.stringify(branches));

// And the rule engine itself, on synthetic input, so the pairing is not only
// asserted against the one workflow that happens to satisfy it today.
const pairOk = (grp, brs) => !/github\.ref/.test(grp) || brs.length === 1;
ok(pairOk('release-${{ github.ref }}', ['main']) === true,
  'MUST-PASS: ref-keyed group with a single branch is adequate');
ok(pairOk('release-${{ github.ref }}', ['main', 'release/*']) === false,
  'MUST-FAIL: ref-keyed group with two branches no longer serialises');
ok(pairOk('release-fixed', ['main', 'release/*']) === true,
  'CONTROL: a constant group serialises across branches, so the rule is about the KEY');

const sourceSha = 'a'.repeat(40);
const testedSha = 'b'.repeat(40);
const treeSha = 'c'.repeat(40);
const mergedAt = '2026-12-27T15:05:37Z';
const mergedPr = {
  number: 997,
  merged_at: mergedAt,
  merge_commit_sha: sourceSha,
  base: { ref: 'main' },
  head: { sha: testedSha },
};
const greenPrRun = {
  id: 52125189252,
  workflowFile: 'ci.yml',
  event: 'pull_request',
  head_sha: testedSha,
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-12-27T15:00:00Z',
  updated_at: '2026-12-27T15:04:00Z',
  jobs: [
    { name: 'lint-and-test', status: 'completed', conclusion: 'success' },
    { name: 'hosted-regression / full-regression', status: 'completed', conclusion: 'success' },
  ],
};
const validEvidenceInput = {
  sourceSha,
  sourceTreeSha: treeSha,
  pullRequests: [mergedPr],
  headTreeShas: { [testedSha]: treeSha },
  runs: [greenPrRun],
};
const reusedPrEvidence = selectReleaseRegressionEvidence(validEvidenceInput);
ok(reusedPrEvidence?.kind === 'merged-pr-tree-match'
  && reusedPrEvidence.runId === greenPrRun.id
  && reusedPrEvidence.prNumber === mergedPr.number,
  'CONTROL: green pre-merge checks for an identical merged PR tree are reusable');
ok(selectReleaseRegressionEvidence({
  ...validEvidenceInput,
  headTreeShas: { [testedSha]: 'd'.repeat(40) },
}) === null, 'MUST-FAIL: a changed merged source tree cannot reuse PR Regression');
ok(selectReleaseRegressionEvidence({
  ...validEvidenceInput,
  runs: [{ ...greenPrRun, jobs: [greenPrRun.jobs[1]] }],
}) === null, 'MUST-FAIL: Regression without green lint on the same run is insufficient');
ok(selectReleaseRegressionEvidence({
  ...validEvidenceInput,
  runs: [{ ...greenPrRun, updated_at: '2026-12-27T15:06:00Z' }],
}) === null, 'MUST-FAIL: post-merge checks do not prove pre-merge qualification');
const exactSourceEvidence = selectReleaseRegressionEvidence({
  sourceSha,
  exactSourceRuns: [{
    id: 42,
    workflowFile: 'regression.yml',
    head_sha: sourceSha,
    status: 'completed',
    conclusion: 'success',
    jobs: [{ name: 'full-regression', status: 'completed', conclusion: 'success' }],
  }],
});
ok(exactSourceEvidence?.kind === 'exact-source-regression',
  'CONTROL: a passing Regression on the exact source SHA is reusable');
ok(selectReleaseRegressionEvidence({
  sourceSha,
  exactSourceRuns: [{
    id: 43,
    workflowFile: 'regression.yml',
    head_sha: testedSha,
    status: 'completed',
    conclusion: 'success',
    jobs: [{ name: 'full-regression', status: 'completed', conclusion: 'success' }],
  }],
}) === null, 'MUST-FAIL: a successful run for a different SHA is not evidence');

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
