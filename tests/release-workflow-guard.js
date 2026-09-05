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
const pushStep = steps.find(s => s && typeof s.run === 'string' && s.run.includes('git push'));
ok(Boolean(pushStep), 'the release job still pushes with git');
ok(Boolean(pushStep) && /--follow-tags/.test(pushStep.run),
  'the push still uses --follow-tags -- the non-atomic ref update this guard protects',
  pushStep && pushStep.run.trim());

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

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail === 0 ? 0 : 1);
