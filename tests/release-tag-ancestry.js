// tests/release-tag-ancestry.js
//
// THE INVARIANT
// -------------
//   1. the newest v* tag is an ANCESTOR of main, and
//   2. main's package.json version EQUALS the newest v* tag.
//
// Both halves, or neither is worth much. tests/release-version-monotonic.js
// already asserts that package.json is not BEHIND the newest tag, and that is a
// strictly weaker statement: it is satisfied by a package.json that has run
// AHEAD of every tag, and it says nothing whatsoever about where the tag
// points. The 2026-09-14 outage violated both of the things it does not check.
//
// WHAT HAPPENED (2026-09-14, live outage, repaired the same session)
// ------------------------------------------------------------------
// #166 (docs) and #123 (image weight) were merged in quick succession. The
// release run for #166 built commit b5351c66 "chore(release): 5.13.2" on top of
// 20a9d9a, with package.json at 5.13.2, and PUSHED THE TAG v5.13.2 -- but its
// release commit never reached main, because #123 (87c0c611) won the race for
// the branch ref.
//
// `git push --follow-tags` updates refs independently. The branch update was
// rejected non-fast-forward; the tag update had already succeeded. So the
// newest tag was NOT an ancestor of main, while main's package.json sat at
// 5.13.1. That is the "package.json behind newest tag" class: every subsequent
// release dies on `fatal: tag already exists`, and every PR reds on
// release-version-monotonic, until a human deletes the orphaned tag.
//
// The repair at the time: confirm no GitHub Release object existed for v5.13.2
// (so nothing downstream had consumed it), delete the orphaned tag, record the
// abandoned SHA b5351c66 for recoverability, verify the invariant restored, and
// re-run the failed workflow, which cut v5.13.2 properly from b3cffa90.
//
// .github/workflows/release.yml is now hardened against recreating it -- it
// re-reads origin/main immediately before pushing and pushes --atomic, and
// tests/release-workflow-guard.js pins both. This file is the other end of that
// pair: the workflow guard asserts the MECHANISM is in place, and this asserts
// the RESULTING STATE is actually true. A mechanism can be correct and the
// repository still be corrupt from before it existed, or from a manual tag.
//
// THE SIBLING BEHAVIOUR THIS MUST NOT BREAK
// -----------------------------------------
// A change that cuts NO release is correct and common, and from a run list it
// is indistinguishable from a release that failed -- both show a green workflow
// and no new tag. This invariant is deliberately insensitive to that: when no
// release is cut, main's tip carries the same version as the newest tag and
// that tag is still an ancestor, so the invariant holds unchanged. Nothing here
// requires a tag to be NEW, only that whatever the newest one is, main agrees
// with it. Turning a legitimate no-op into a failure would be a worse defect
// than the one being fixed, so there is a MUST-PASS control for it below.
//
// VACUITY
// -------
// Every signal here is a comparison against the tag list and against a ref.
// An empty tag list, an unresolvable main, or an unreadable package.json are
// all INSTRUMENT failures that would otherwise produce the same green as a
// healthy repository -- which is precisely the shape of defect this file
// exists to catch. They are therefore failures, never skips. ci.yml carries
// fetch-depth: 0, which makes the history and tags available; this asserts it
// rather than trusting it.
//
// Run: node tests/release-tag-ancestry.js
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

function git(args) {
  const run = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (run.error) return { ok: false, status: -1, stdout: '', stderr: run.error.message };
  return { ok: run.status === 0, status: run.status, stdout: run.stdout || '', stderr: run.stderr || '' };
}

// ---------------------------------------------------------------------------
// The rule, as a pure function. Takes the three facts and returns a verdict,
// so the invariant can be exercised against states this repository does not
// have -- including the exact 2026-09-14 corruption, which cannot be recreated
// here and must still be proven to be rejected.
// ---------------------------------------------------------------------------

function parseSemver(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v == null ? '' : v).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function cmpSemver(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

function newestTag(tags) {
  const parsed = (Array.isArray(tags) ? tags : []).map(parseSemver).filter(Boolean);
  if (parsed.length === 0) return null;
  return parsed.reduce((a, b) => (cmpSemver(a, b) >= 0 ? a : b));
}

// Every distinct way the invariant can be unsatisfied, named. The verdict used
// to carry only a prose `why`, which meant the CALL SITE could not tell the
// cases apart and appended one remediation paragraph to all of them. See
// WHICH REPAIRS ARE SAFE below for why that was actively harmful.
const KIND = {
  NO_FACTS: 'no-facts',
  NO_TAGS: 'no-tags',
  UNPARSED_TAGS: 'unparsed-tags',
  BAD_MAIN_VERSION: 'bad-main-version',
  UNDETERMINED: 'undetermined',
  ORPHANED_TAG: 'orphaned-tag',
  MAIN_BEHIND: 'main-behind',
  MAIN_AHEAD: 'main-ahead',
  HEALTHY: 'healthy',
};

// facts = { tags: string[], mainVersion: string, isAncestor: boolean }
//
// The ok/not-ok decision below is UNCHANGED from the original. Everything added
// here is classification -- `kind`, `tagOnMain`, `monotone` -- which downstream
// uses to decide what to TELL a human. Nothing here relaxes the invariant: if a
// state failed before, it fails now, and the MUST-FAIL fixtures pin that.
function ancestryVerdict(facts) {
  if (!facts || typeof facts !== 'object') {
    return { ok: false, kind: KIND.NO_FACTS, why: 'no facts', tagOnMain: null, monotone: false };
  }

  // Instrument floors first. Each of these would otherwise be reported as a
  // healthy repository, which is the failure mode this whole file is about.
  if (!Array.isArray(facts.tags) || facts.tags.length === 0) {
    return {
      ok: false, kind: KIND.NO_TAGS, tagOnMain: null, monotone: false,
      why: 'no v* tags -- a shallow checkout cannot measure this',
    };
  }
  const newest = newestTag(facts.tags);
  if (!newest) {
    return {
      ok: false, kind: KIND.UNPARSED_TAGS, tagOnMain: null, monotone: false,
      why: 'no tag in the list parsed as semver',
    };
  }
  const declared = parseSemver(facts.mainVersion);
  if (!declared) {
    return {
      ok: false, kind: KIND.BAD_MAIN_VERSION, tagOnMain: null, monotone: false,
      why: `main package.json version is not semver: ${JSON.stringify(facts.mainVersion)}`,
    };
  }
  if (typeof facts.isAncestor !== 'boolean') {
    return {
      ok: false, kind: KIND.UNDETERMINED, tagOnMain: null, monotone: false,
      why: 'ancestry was not determined',
    };
  }

  const newestStr = newest.join('.');

  // MONOTONE. True when main's declared version is strictly BELOW the newest
  // tag we can see. Fetching more tags can only ever RAISE the newest, never
  // lower it, so this particular violation survives every possible completion
  // of the tag list -- it is a fact about the repository, not about what this
  // runner happened to have fetched. See the reasoning block below.
  const monotone = cmpSemver(declared, newest) < 0;

  // Half 1. The orphaned-tag half. This is the one release-version-monotonic
  // cannot see at all: it compares two NUMBERS and never asks where the tag is.
  if (!facts.isAncestor) {
    return {
      ok: false, kind: KIND.ORPHANED_TAG, newest: newestStr, tagOnMain: false, monotone,
      why: `the newest tag v${newestStr} is NOT an ancestor of main -- it points at a commit that never reached main`,
    };
  }

  // Half 2. Equality, not ">=". A main that has run ahead of every tag is also
  // broken -- it means a release commit landed whose tag never did, which is
  // the same incident with the two ref updates failing the other way round.
  //
  // NOTE, and this is the whole of the #191 defect: BOTH branches below are
  // reached only after `!facts.isAncestor` returned false above. The newest tag
  // is therefore PROVEN to be on main at this point. `tagOnMain: true` is not a
  // guess, it is the condition that got us here.
  if (cmpSemver(declared, newest) !== 0) {
    const behind = cmpSemver(declared, newest) < 0;
    return {
      ok: false,
      kind: behind ? KIND.MAIN_BEHIND : KIND.MAIN_AHEAD,
      newest: newestStr, tagOnMain: true, monotone,
      why: `main package.json (${declared.join('.')}) is ${behind ? 'BEHIND' : 'AHEAD OF'} the newest tag (v${newestStr})`,
    };
  }
  return { ok: true, kind: KIND.HEALTHY, newest: newestStr, tagOnMain: true, monotone: false };
}

// ---------------------------------------------------------------------------
// OBSERVED ONCE vs CONFIRMED TO PERSIST
//
// 2026-09-16, PR #191: this guard failed CI claiming
//
//     main package.json (5.24.4) is AHEAD OF the newest tag (v5.24.3)
//
// and told the reader to delete the "orphaned tag". The repository was
// perfectly healthy. v5.24.3 was an ancestor of main AND carried a published
// GitHub Release object; anyone who followed the instructions would have
// deleted a real tag and MANUFACTURED the 2026-09-14 outage this file exists to
// prevent -- after which the guard would have been correct about a state it
// caused. A false positive that is destructive when believed is worse than no
// guard, because a guard is believed by design.
//
// Re-running the same job on the same SHA produced a DIFFERENT failure, which
// is the discriminator: between the two runs the runner's tag list gained
// v5.24.4 and this check went green on its own. The cause was never a corrupt
// repository. The runner had fetched an origin/main that already carried the
// 5.24.4 release commit together with a tag list that did not yet contain
// v5.24.4 -- branch and tags read at effectively different instants.
//
// WHICH OBSERVATIONS CAN BE FETCH SKEW
// ------------------------------------
// A fetch can only ever OMIT tags; it cannot invent them. So the observed tag
// set is a subset of the true one, and therefore
//
//     observed_newest <= true_newest        (always)
//
// Feed that single inequality through each failing shape:
//
//   MAIN_AHEAD  (declared > observed_newest)
//       true_newest may equal declared, i.e. the repository may be perfectly
//       healthy and this runner simply had not fetched the newest tag yet.
//       "main is ahead of the newest tag" and "the newest tag has not been
//       fetched" are THE SAME OBSERVATION. This guard used to treat them
//       identically, and that is exactly what happened to #191.
//       -> skew-explicable.
//
//   MAIN_BEHIND (declared < observed_newest)
//       true_newest >= observed_newest > declared, so the violation holds under
//       EVERY completion of the tag list. Fetching more tags can only make it
//       more true. -> NOT skew-explicable. This is the monotone case.
//
//   ORPHANED_TAG (observed_newest is not on main)
//       the tag we are looking at is genuinely off main, but it may not be the
//       real newest: an unfetched newer tag could be the true newest AND be on
//       main, which would make the repository healthy. The FACT is solid; the
//       IDENTIFICATION of which tag to judge is not. -> skew-explicable.
//
// That last one is worth stating plainly because the obvious guess is that
// `isAncestor === false` must be immune to skew -- it is not. What rescues the
// real 2026-09-14 state is not its kind but its MONOTONICITY: tags v5.13.1 and
// v5.13.2 with main at 5.13.1 is ALSO declared < newest, so it is monotone and
// no re-read can talk it out of failing. Monotonicity, not kind, is the durable
// property, which is why it is computed on every verdict above.
//
//   NO_TAGS is skew-explicable too -- an empty tag list is the extreme case of
//   an incomplete fetch -- so it is worth one re-read before failing.
// ---------------------------------------------------------------------------
function skewExplicable(verdict) {
  if (!verdict || verdict.ok) return false;
  // A monotone violation cannot be washed away by fetching more tags, so
  // re-reading is pointless and would only delay a true failure.
  if (verdict.monotone) return false;
  return verdict.kind === KIND.MAIN_AHEAD
      || verdict.kind === KIND.ORPHANED_TAG
      || verdict.kind === KIND.NO_TAGS;
}

// ---------------------------------------------------------------------------
// WHICH REPAIRS ARE SAFE TO RECOMMEND
//
// Deleting a tag is irreversible from the point of view of anything that has
// already consumed it, so the instruction to delete one must be emitted only
// when the named tag is KNOWN to be orphaned. There is exactly one verdict kind
// for which that is established: ORPHANED_TAG, whose defining condition is
// `isAncestor === false`.
//
// For MAIN_AHEAD and MAIN_BEHIND the guard has ALREADY PROVEN the opposite --
// they are unreachable unless `isAncestor === true` -- so naming that tag as
// orphaned is not merely risky, it contradicts a fact the same function just
// established two branches earlier. The old code appended one remediation
// paragraph to every verdict and so said it anyway.
// ---------------------------------------------------------------------------
function remediation(verdict) {
  if (!verdict || verdict.ok) return { destructive: false, text: null };

  const tag = verdict.newest ? `v${verdict.newest}` : 'the newest tag';

  switch (verdict.kind) {
    case KIND.ORPHANED_TAG:
      return {
        destructive: true,
        text:
          `${tag} is not on main. This is the 2026-09-14 outage class: it blocks EVERY ` +
          'subsequent release (`fatal: tag already exists`) and reds EVERY pull request. ' +
          'Before anything else, check whether a GitHub Release object exists for it ' +
          `(\`gh release view ${tag}\`) -- if something downstream has consumed it, do NOT ` +
          'delete it. If nothing has, record the tagged SHA somewhere recoverable, delete ' +
          `the tag (\`git push origin :refs/tags/${tag}\`), confirm this guard goes green, ` +
          'then re-run the failed release workflow so the version is cut from the current ' +
          'tip of main.',
      };

    case KIND.MAIN_AHEAD:
      return {
        destructive: false,
        text:
          `${tag} IS an ancestor of main -- this guard verified that before reaching here, ` +
          'so it is NOT orphaned and must NOT be deleted. main declares a version above it, ' +
          'which means either a release commit landed whose tag did not, or this runner has ' +
          `simply not fetched ${tag}'s successor yet. Those two are the same observation. ` +
          'This verdict was taken after re-fetching tags, so a plain fetch lag has already ' +
          'been ruled out; confirm against the remote with `git ls-remote --tags origin` ' +
          'before treating it as real. If it is real, the repair is to CUT THE MISSING TAG ' +
          'from the release commit, never to delete an existing one.',
      };

    case KIND.MAIN_BEHIND:
      return {
        destructive: false,
        text:
          `${tag} IS an ancestor of main -- this guard verified that before reaching here, ` +
          'so it is NOT orphaned and must NOT be deleted. main is behind it, which is the ' +
          '`fatal: tag already exists` class: the next release would recompute a version ' +
          'that is already tagged. The repair is on the branch, not on the tag -- raise ' +
          "main's package.json to at least the newest tag. No completion of the tag list " +
          'can make this verdict go away, so it is not fetch lag.',
      };

    default:
      return {
        destructive: false,
        text:
          'This is an INSTRUMENT failure, not a diagnosis of the repository: the guard ' +
          'could not measure, and "could not measure" must never be reported as "corrupt". ' +
          'Do not delete or move any ref on the strength of it. ci.yml must keep ' +
          'fetch-depth: 0 so history and tags are present.',
      };
  }
}

// ---------------------------------------------------------------------------
// Read, and if the result could be fetch skew, re-read once after refreshing
// tags. `read` and `refetch` are injected so both outcomes -- skew that closes
// and a violation that persists -- can be exercised without a remote.
//
// A re-read never turns a failure into a pass by itself: it re-derives the
// verdict from freshly observed facts. If the second read still shows the
// violation, the second verdict is the one returned, and it fails.
// ---------------------------------------------------------------------------
function resolveWithRetry({ read, refetch }) {
  const first = ancestryVerdict(read());
  if (!skewExplicable(first)) {
    return { verdict: first, reads: 1, retried: false, first };
  }
  refetch();
  const second = ancestryVerdict(read());
  return { verdict: second, reads: 2, retried: true, first };
}

module.exports = {
  ancestryVerdict, newestTag, parseSemver, cmpSemver,
  KIND, skewExplicable, remediation, resolveWithRetry,
};

if (require.main !== module) return;

console.log('\nnewest tag agrees with main\n' + '\u2500'.repeat(58));

// --- the rule engine, on synthetic input ------------------------------------

ok(ancestryVerdict({ tags: ['v5.13.1', 'v5.13.2'], mainVersion: '5.13.1', isAncestor: false }).ok === false,
  'MUST-FAIL: the exact 2026-09-14 state -- tag v5.13.2 orphaned, main still 5.13.1');
ok(ancestryVerdict({ tags: ['v5.13.1', 'v5.13.2'], mainVersion: '5.13.2', isAncestor: false }).ok === false,
  'MUST-FAIL: matching version numbers do NOT excuse a tag that is not on main');
ok(ancestryVerdict({ tags: ['v5.13.1'], mainVersion: '5.13.0', isAncestor: true }).ok === false,
  'MUST-FAIL: main behind the newest tag -- the "tag already exists" outage class');
ok(ancestryVerdict({ tags: ['v5.13.1'], mainVersion: '5.13.2', isAncestor: true }).ok === false,
  'MUST-FAIL: main AHEAD of the newest tag -- a release commit landed whose tag did not');
// These two are instrument floors, and for them `ok === false` alone is not a
// sufficient assertion: a later floor also returns false, so a guard that
// dropped the floor entirely would still look correct at that resolution while
// reporting the wrong cause. The cause is the actionable part -- "no tags were
// fetched" and "tags were fetched but none parsed" have different remedies, and
// "ancestry was never determined" must never be reported as "the tag is not an
// ancestor", which is a claim the guard did not establish.
{
  const noTags = ancestryVerdict({ tags: [], mainVersion: '5.13.1', isAncestor: true });
  ok(noTags.ok === false && /no v\* tags/.test(noTags.why),
    'MUST-FAIL: an empty tag list is a broken instrument, named as one, never a pass',
    JSON.stringify(noTags));

  const undetermined = ancestryVerdict({ tags: ['v5.13.1'], mainVersion: '5.13.1', isAncestor: null });
  ok(undetermined.ok === false && /not determined/.test(undetermined.why),
    'MUST-FAIL: ancestry never determined is reported as undetermined, not as "not an ancestor"',
    JSON.stringify(undetermined));
}
ok(ancestryVerdict({ tags: ['not-a-tag'], mainVersion: '5.13.1', isAncestor: true }).ok === false,
  'MUST-FAIL: a tag list that parses to nothing is the same broken instrument');
ok(ancestryVerdict({ tags: ['v5.13.1'], mainVersion: undefined, isAncestor: true }).ok === false,
  'MUST-FAIL: an unreadable main package.json is not a healthy repository');
ok(ancestryVerdict(null).ok === false, 'MUST-FAIL: no facts at all is not a pass');

ok(ancestryVerdict({ tags: ['v5.13.1', 'v5.13.2'], mainVersion: '5.13.2', isAncestor: true }).ok === true,
  'CONTROL: newest tag on main and main agreeing with it IS healthy -- the rule can return true');

// THE SIBLING BEHAVIOUR. A test-only or docs-only change that cuts no release
// leaves the tag list untouched and main's version untouched. The invariant is
// about AGREEMENT, not about movement, so it must stay green across any number
// of releaseless commits. If this ever goes red, the guard has started
// demanding a new tag per commit and will fail every correct no-op.
ok(ancestryVerdict({ tags: ['v5.24.0', 'v5.24.1'], mainVersion: '5.24.1', isAncestor: true }).ok === true,
  'MUST-PASS: a change that cuts NO release keeps the invariant -- no-ops are not failures');

// Ordering is by semver, not lexicographic: '9' > '10' as strings.
ok(newestTag(['v5.9.0', 'v5.10.0']).join('.') === '5.10.0',
  'CONTROL: newest tag is chosen by semver ordering, not string ordering');

// --- classification, remediation safety, and the re-read --------------------
//
// These pin the #191 repair. Each has a mutant in
// tests/release-tag-ancestry.mutations.js; none was added without one.

// The exact #191 facts, read out of the attempt-1 log: origin/main's
// package.json was 5.24.4 while the runner's newest tag was v5.24.3, and
// v5.24.3 was an ancestor of main (verified directly: merge-base rc=0, and it
// carries a published GitHub Release object).
const SKEWED_191 = {
  tags: ['v5.24.0', 'v5.24.1', 'v5.24.2', 'v5.24.3'],
  mainVersion: '5.24.4',
  isAncestor: true,
};
const OUTAGE_2026_09_14 = { tags: ['v5.13.1', 'v5.13.2'], mainVersion: '5.13.1', isAncestor: false };

{
  const v191 = ancestryVerdict(SKEWED_191);
  ok(v191.kind === KIND.MAIN_AHEAD, 'the #191 state is classified as main-ahead', v191.kind);
  ok(v191.tagOnMain === true,
    'the #191 state records that the tag IS on main -- the branch is unreachable otherwise',
    JSON.stringify(v191));

  // THE REGRESSION. This is the assertion whose absence let #191 happen.
  const r191 = remediation(v191);
  ok(r191.destructive === false,
    'MUST NOT: a verdict whose tag is confirmed on main does not get destructive advice',
    JSON.stringify(r191));
  ok(!/push origin :refs\/tags/.test(r191.text || ''),
    'MUST NOT: the #191 advice never tells anyone to delete a tag that is on main',
    r191.text);

  // The same requirement for the other tag-on-main branch.
  const rBehind = remediation(ancestryVerdict({ tags: ['v5.13.1'], mainVersion: '5.13.0', isAncestor: true }));
  ok(rBehind.destructive === false && !/push origin :refs\/tags/.test(rBehind.text || ''),
    'MUST NOT: main-behind is a branch-side repair and never recommends deleting the tag',
    JSON.stringify(rBehind));

  // ...and the one case where the destructive advice IS correct, so that the
  // assertions above cannot be satisfied by simply never being destructive.
  const vOrphan = ancestryVerdict(OUTAGE_2026_09_14);
  ok(vOrphan.tagOnMain === false,
    'MUST: an orphaned tag is recorded as NOT on main, which is what arms the safety net',
    JSON.stringify(vOrphan));
  const rOrphan = remediation(vOrphan);
  ok(rOrphan.destructive === true && /push origin :refs\/tags/.test(rOrphan.text || ''),
    'MUST: a genuinely orphaned tag still gets the full deletion runbook',
    JSON.stringify(rOrphan));
  ok(/gh release view|Release object/.test(rOrphan.text || ''),
    'MUST: the deletion runbook still leads with the "has anything consumed it" check',
    rOrphan.text);

  ok(remediation(ancestryVerdict({ tags: ['v5.13.1'], mainVersion: '5.13.1', isAncestor: true })).text === null,
    'CONTROL: a healthy verdict carries no remediation text at all');
  ok(remediation(ancestryVerdict({ tags: [], mainVersion: '5.13.1', isAncestor: true })).destructive === false,
    'MUST NOT: an instrument failure never recommends touching a ref');
}

{
  // Skew classification. The load-bearing asymmetry: a fetch can omit tags but
  // never invent them, so observed_newest <= true_newest.
  ok(skewExplicable(ancestryVerdict(SKEWED_191)) === true,
    'main-ahead is skew-explicable -- it is what an unfetched newer tag looks like');
  ok(skewExplicable(ancestryVerdict({ tags: ['v5.13.1'], mainVersion: '5.13.0', isAncestor: true })) === false,
    'main-behind is NOT skew-explicable -- fetching more tags can only raise the newest');
  ok(ancestryVerdict(OUTAGE_2026_09_14).monotone === true,
    'the 2026-09-14 state is monotone: main 5.13.1 is below the newest tag v5.13.2');
  ok(skewExplicable(ancestryVerdict(OUTAGE_2026_09_14)) === false,
    'MUST: the real 2026-09-14 outage is never deferred for a re-read');
  // NOTE: there is deliberately no "a healthy verdict is not skew-explicable"
  // control here. HEALTHY is not in the allow-list above, so no mutation of the
  // `verdict.ok` short-circuit can make such an assertion red -- it would be an
  // assertion with no killing mutant, which is prose wearing a test's authority.
}

{
  // THE RE-READ, both directions. Without both, the re-read is not shown to do
  // anything: one proves it can rescue, the other proves it cannot excuse.
  const skewedThenClean = [SKEWED_191, { tags: [...SKEWED_191.tags, 'v5.24.4'], mainVersion: '5.24.4', isAncestor: true }];
  let i = 0, refetched = 0;
  const rescued = resolveWithRetry({ read: () => skewedThenClean[Math.min(i++, 1)], refetch: () => { refetched++; } });
  ok(rescued.verdict.ok === true && rescued.retried === true && rescued.reads === 2,
    'RE-READ: a first read that is only fetch skew resolves to a PASS on the second',
    JSON.stringify({ ok: rescued.verdict.ok, reads: rescued.reads, why: rescued.verdict.why }));
  ok(refetched === 1, 'RE-READ: the refetch actually ran exactly once', `refetched=${refetched}`);
  ok(rescued.first.ok === false,
    'RE-READ: the first read really did observe the violation, so the pass is not vacuous');

  let persisted = 0;
  const stuck = resolveWithRetry({ read: () => { persisted++; return SKEWED_191; }, refetch: () => {} });
  ok(stuck.verdict.ok === false && stuck.reads === 2,
    'RE-READ: a violation visible on BOTH reads still fails',
    JSON.stringify(stuck.verdict));
  ok(persisted === 2, 'RE-READ: both reads were actually performed', `reads=${persisted}`);

  let outageReads = 0;
  const outage = resolveWithRetry({ read: () => { outageReads++; return OUTAGE_2026_09_14; }, refetch: () => {} });
  ok(outage.verdict.ok === false && outage.retried === false && outageReads === 1,
    'MUST: a monotone violation fails on the FIRST read, with no re-read at all',
    JSON.stringify({ retried: outage.retried, reads: outageReads }));
}

// --- the repository, and only after proving each read is real ---------------

const tagsRun = git(['tag', '--list', 'v*']);
const tags = tagsRun.ok ? tagsRun.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean) : [];
ok(tagsRun.ok && tags.length > 0,
  'the tag list is readable and non-empty, so every comparison below means something',
  tagsRun.ok
    ? 'no v* tags found -- a shallow checkout cannot measure this. ci.yml must keep fetch-depth: 0. ' +
      'Refusing to report green off an empty list.'
    : `git tag failed: ${tagsRun.stderr.trim()}`);

// Prefer origin/main: on a pull request the local `main` (if any) is whatever
// the runner happened to check out, while origin/main is the branch this PR
// will actually land on and the branch the release workflow pushes to.
let mainRef = null;
for (const cand of ['origin/main', 'refs/heads/main', 'main']) {
  if (git(['rev-parse', '--verify', '--quiet', `${cand}^{commit}`]).ok) { mainRef = cand; break; }
}
ok(mainRef !== null,
  'a main ref resolves, so "ancestor of main" refers to something',
  'neither origin/main nor a local main could be resolved -- the ancestry question ' +
  'cannot be asked, and a green result here would mean "did not look". ' +
  'ci.yml must keep fetch-depth: 0.');

const pkgRun = mainRef ? git(['show', `${mainRef}:package.json`]) : { ok: false, stdout: '', stderr: 'no main ref' };
let mainVersion;
let pkgParseErr = null;
if (pkgRun.ok) {
  try { mainVersion = JSON.parse(pkgRun.stdout).version; } catch (e) { pkgParseErr = e.message; }
}
ok(pkgRun.ok && !pkgParseErr && typeof mainVersion === 'string',
  `main's package.json is readable and declares a version`,
  pkgParseErr || pkgRun.stderr.trim() || `got ${JSON.stringify(mainVersion)}`);

const newest = newestTag(tags);
const newestStr = newest ? `v${newest.join('.')}` : null;
ok(newestStr !== null, 'the newest tag resolves from the tag list',
  `parsed 0 semver tags out of ${tags.length} entries`);

// `git merge-base --is-ancestor` exits 0 for yes and 1 for no. Any other exit
// is the command failing, which must not be read as either answer.
let isAncestor = null;
if (newestStr && mainRef) {
  const anc = git(['merge-base', '--is-ancestor', `${newestStr}^{commit}`, `${mainRef}^{commit}`]);
  if (anc.status === 0) isAncestor = true;
  else if (anc.status === 1) isAncestor = false;
}
ok(typeof isAncestor === 'boolean',
  'the ancestry question returned a real yes or no, not a command failure',
  'git merge-base --is-ancestor did not answer 0 or 1 -- treat as INSTRUMENT failure, not as "not an ancestor"');

// --- the claim ---------------------------------------------------------------
//
// Read the facts through resolveWithRetry so that a runner which fetched
// origin/main and its tag list at effectively different instants -- the #191
// cause -- gets one chance to observe a consistent pair before this reds the
// build. The re-read is NOT leniency: it re-derives the verdict from freshly
// observed facts, and a monotone violation never reaches it at all.

function readFacts() {
  const t = git(['tag', '--list', 'v*']);
  const list = t.ok ? t.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean) : [];

  let version;
  const p = mainRef ? git(['show', `${mainRef}:package.json`]) : { ok: false, stdout: '' };
  if (p.ok) { try { version = JSON.parse(p.stdout).version; } catch { /* reported by the floor above */ } }

  const n = newestTag(list);
  let anc = null;
  if (n && mainRef) {
    const r = git(['merge-base', '--is-ancestor', `v${n.join('.')}^{commit}`, `${mainRef}^{commit}`]);
    if (r.status === 0) anc = true; else if (r.status === 1) anc = false;
  }
  return { tags: list, mainVersion: version, isAncestor: anc };
}

const resolved = resolveWithRetry({
  read: readFacts,
  // --force because the skew case is precisely a tag ref this runner has not
  // seen; --tags alone will not update a tag it already holds differently.
  refetch: () => git(['fetch', '--tags', '--force', '--quiet', 'origin']),
});
const verdict = resolved.verdict;
const advice = remediation(verdict);

if (resolved.retried) {
  console.log(`  \u21bb first read was skew-explicable (${resolved.first.kind}); re-read after fetching tags`);
}

ok(verdict.ok,
  `the newest tag ${verdict.newest ? `v${verdict.newest}` : newestStr || '(unresolved)'} is on ` +
  `${mainRef || 'main'} and ${mainRef || 'main'} agrees with it` +
  (resolved.retried ? ' (confirmed on a second read)' : ''),
  verdict.why && `${verdict.why}\n      [${verdict.kind}]${resolved.retried ? ' confirmed across two reads' : ''}\n      ${advice.text}`);

// The advice that accompanies a real failure must itself be safe. A guard that
// reds correctly and then recommends a destructive repair for a state it has
// proven is NOT orphaned is worse than one that stays quiet: #191 would have
// deleted a live, released tag on this guard's authority.
ok(!(advice.destructive && verdict.tagOnMain === true),
  'the remediation offered never recommends deleting a tag this guard placed on main',
  `kind=${verdict.kind} tagOnMain=${verdict.tagOnMain} destructive=${advice.destructive}`);

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);

