// Mutation control for tests/release-tag-ancestry.js.
//
// That guard asserts the invariant the 2026-09-14 outage violated: the newest
// v* tag is an ancestor of main, and main's package.json equals it. The
// repository satisfies that today, which proves nothing on its own -- a guard
// is only evidence once it has been shown to go RED on each state it exists to
// reject.
//
// WHY THE ENGINE IS MUTATED RATHER THAN THE REPOSITORY. The states this guard
// rejects are corrupt REPOSITORY states: an orphaned tag, a main that has run
// ahead of every tag, an empty tag list. Manufacturing those for real would
// mean pushing and deleting tags on a live remote, which is the one category of
// action a test must never take. So the guard carries its rule as a pure
// function over explicit facts, and the facts for every rejected state are
// already present as synthetic fixtures inside it -- including the exact
// v5.13.2 / 5.13.1 pair from the incident. Mutating the function is therefore a
// complete control: each mutation is a way the rule could be wrong, and each
// must be caught by the fixtures.
//
// Anchor uniqueness and \r?\n tolerance as in the sibling controls: the file
// being mutated is heavily commented and its prose quotes its own comparisons,
// so a first-match replace could silently edit documentation and report a false
// MISSED.
//
// Restores the guard through tests/helpers/restoreFile.js, which retries the
// write and reads it back before believing it. The old claim -- "restores the
// guard unconditionally, including on throw" -- was disproved here: on a
// OneDrive-synced Windows checkout the restore write threw out of the
// `finally` and left the mutated guard in the working tree.
//
// Run: node tests/release-tag-ancestry.mutations.js
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const ROOT = path.join(__dirname, '..');
const GUARD = path.join(__dirname, 'release-tag-ancestry.js');

const original = fs.readFileSync(GUARD, 'utf8');

function runGuard() {
  try {
    execFileSync(process.execPath, [GUARD], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' });
    return 0;
  } catch (e) { return typeof e.status === 'number' ? e.status : -1; }
}

const MUTATIONS = [
  // ---- half 1: the orphaned tag -------------------------------------------
  ['the ancestry half is removed, so an orphaned tag reads as healthy',
    /if \(!facts\.isAncestor\) \{/,
    'if (false) {'],

  ['an undetermined ancestry result is treated as a determined yes',
    /ok: false, kind: KIND\.UNDETERMINED/,
    'ok: true, kind: KIND.UNDETERMINED'],

  // ---- half 2: agreement, not merely "not behind" -------------------------
  //
  // This is the one that separates this guard from release-version-monotonic:
  // relaxing equality to ">=" reproduces exactly what that guard already
  // checks, and the whole point of this file is that ">=" is not enough.
  ['equality is relaxed to ">=", which is only what release-version-monotonic already checks',
    /if \(cmpSemver\(declared, newest\) !== 0\) \{/,
    'if (cmpSemver(declared, newest) < 0) {'],

  ['equality is relaxed the other way, so main may sit behind the newest tag',
    /if \(cmpSemver\(declared, newest\) !== 0\) \{/,
    'if (cmpSemver(declared, newest) > 0) {'],

  ['the version comparison is dropped entirely',
    /if \(cmpSemver\(declared, newest\) !== 0\) \{/,
    'if (false) {'],

  // ---- the instrument floors ----------------------------------------------
  ['an empty tag list stops being a failure and becomes a pass',
    /if \(!Array\.isArray\(facts\.tags\) \|\| facts\.tags\.length === 0\) \{/,
    'if (false) {'],

  ['an unreadable main package.json stops being a failure',
    /ok: false, kind: KIND\.BAD_MAIN_VERSION/,
    'ok: true, kind: KIND.BAD_MAIN_VERSION'],

  ['a tag list that parses to nothing stops being a failure',
    /ok: false, kind: KIND\.UNPARSED_TAGS/,
    'ok: true, kind: KIND.UNPARSED_TAGS'],

  // ---- REMEDIATION SAFETY (the #191 regression) ---------------------------
  //
  // #191 failed with "main is AHEAD of the newest tag" and was told to delete
  // the "orphaned" tag. That tag was an ancestor of main and carried a
  // published GitHub Release. Following the advice would have manufactured the
  // 2026-09-14 outage this file exists to prevent. Every mutant below is a way
  // of putting that advice back.
  ['every verdict gets the orphaned-tag deletion runbook again, exactly as in #191',
    /switch \(verdict\.kind\) \{/,
    'switch (KIND.ORPHANED_TAG) {'],

  ['main-ahead is relabelled as needing a destructive repair',
    /(case KIND\.MAIN_AHEAD:\r?\n\s+return \{\r?\n\s+destructive: )false,/,
    '$1true,'],

  ['main-behind is relabelled as needing a destructive repair',
    /(case KIND\.MAIN_BEHIND:\r?\n\s+return \{\r?\n\s+destructive: )false,/,
    '$1true,'],

  ['the main-ahead advice text smuggles the tag-deletion command back in',
    /'from the release commit, never to delete an existing one\.',/,
    "'from the release commit, or `git push origin :refs/tags/` to drop it.',"],

  ['a genuinely orphaned tag stops getting the deletion runbook, so a real outage has no repair',
    /(case KIND\.ORPHANED_TAG:\r?\n\s+return \{\r?\n\s+destructive: )true,/,
    '$1false,'],

  ['the deletion runbook drops the "has anything consumed it" check',
    /check whether a GitHub Release object exists for it ' \+[\s\S]{0,240}?do NOT ` \+/,
    "'' +"],

  ['an instrument failure starts recommending a destructive repair',
    /(default:\r?\n\s+return \{\r?\n\s+destructive: )false,/,
    '$1true,'],

  ['an orphaned tag is reported as being on main, so the safety net cannot fire',
    /kind: KIND\.ORPHANED_TAG, newest: newestStr, tagOnMain: false/,
    'kind: KIND.ORPHANED_TAG, newest: newestStr, tagOnMain: true'],

  ['the two tag-on-main kinds collapse into one, so main-ahead cannot be told apart',
    /kind: behind \? KIND\.MAIN_BEHIND : KIND\.MAIN_AHEAD,/,
    'kind: KIND.MAIN_BEHIND,'],

  // ---- SKEW CLASSIFICATION ------------------------------------------------
  ['monotonicity is ignored, so the real 2026-09-14 outage gets deferred for a re-read',
    /if \(verdict\.monotone\) return false;/,
    ''],

  ['monotone is computed backwards, so a main BELOW the newest tag looks re-readable',
    /const monotone = cmpSemver\(declared, newest\) < 0;/,
    'const monotone = cmpSemver(declared, newest) > 0;'],

  // NOTE: two mutants were written here and then deleted as provably
  // equivalent, not as survivors worth tolerating:
  //   * "main-behind becomes skew-explicable" -- MAIN_BEHIND is defined by
  //     declared < newest, which is exactly the definition of `monotone`, so
  //     the earlier `if (verdict.monotone) return false` always fires first.
  //     Adding MAIN_BEHIND to the allow-list cannot change any output.
  //   * "even a healthy verdict is called skew-explicable" -- HEALTHY is not in
  //     the allow-list, so dropping the `verdict.ok` short-circuit cannot
  //     change any output either. The short-circuit is kept as documentation.
  ['nothing is ever skew-explicable, so the re-read never happens',
    /if \(!verdict \|\| verdict\.ok\) return false;/,
    'if (verdict) return false;'],

  // ---- THE RE-READ --------------------------------------------------------
  //
  // The re-read must rescue a transient skew and must NOT excuse a violation
  // that persists. A mutant for each direction, plus the warn-only mutant --
  // the fix must never downgrade a real failure to a warning.
  ['the re-read reports the FIRST verdict, so a resolved skew still fails',
    /return \{ verdict: second, reads: 2, retried: true, first \};/,
    'return { verdict: first, reads: 2, retried: true, first };'],

  ['the re-read becomes warn-only: having retried is treated as having passed',
    /return \{ verdict: second, reads: 2, retried: true, first \};/,
    'return { verdict: { ...second, ok: true }, reads: 2, retried: true, first };'],

  ['the refetch is skipped, so the second read observes exactly the same stale state',
    /\n  refetch\(\);\r?\n/,
    '\n'],

  ['the re-read fires unconditionally, delaying even a monotone violation',
    /if \(!skewExplicable\(first\)\) \{/,
    'if (false) {'],

  // ---- ordering -----------------------------------------------------------
  ['the newest tag is chosen by position rather than by semver',
    /return parsed\.reduce\(\(a, b\) => \(cmpSemver\(a, b\) >= 0 \? a : b\)\);/,
    'return parsed[0];'],

  ['semver comparison ignores everything after the major version',
    /for \(let i = 0; i < 3; i\+\+\) if \(a\[i\] !== b\[i\]\) return a\[i\] < b\[i\] \? -1 : 1;/,
    'if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;'],

  ['the semver parser accepts anything and reports it as 0.0.0',
    /const m = \/\^v\?\(\\d\+\)\\\.\(\\d\+\)\\\.\(\\d\+\)\$\/\.exec\(String\(v == null \? '' : v\)\.trim\(\)\);/,
    "const m = ['', '0', '0', '0'];"],
];

let applied = 0, caught = 0, bad = 0;

console.log('\nrelease tag ancestry guard -- mutation control\n');

try {
  const base = runGuard();
  console.log(`  baseline (unmutated): rc=${base}`);
  if (base !== 0) {
    console.log('\n  BASELINE IS NOT GREEN -- no result below would mean anything.');
    process.exit(2);
  }

  for (const [label, re, to] of MUTATIONS) {
    const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    const hits = (original.match(global) || []).length;
    if (hits !== 1) {
      console.log(`  \u2717 ANCHOR  ${label} -- matches ${hits}x, mutation not applied`);
      bad += 1;
      continue;
    }
    const mutated = original.replace(re, to);
    if (mutated === original) {
      console.log(`  \u2717 ANCHOR  ${label} -- replacement was a no-op`);
      bad += 1;
      continue;
    }
    applied += 1;
    writeMutation(GUARD, mutated, { restoreTo: original });
    const rc = runGuard();
    if (rc !== 0) { caught += 1; console.log(`  \u2713 CAUGHT  ${label} (rc=${rc})`); } else {
      console.log(`  \u2717 MISSED  ${label} -- guard stayed green`);
      bad += 1;
    }
    restoreFile(GUARD, original);
  }
} finally {
  // Retried and verified, not merely attempted. This harness already had a
  // `finally` on the afternoon it stranded a mutated guard on disk: the
  // restore write is the statement that throws, so the exception walked
  // straight out of this block.
  restoreFile(GUARD, original);
}

const clean = fs.readFileSync(GUARD, 'utf8') === original;
console.log(`\n  restored cleanly : ${clean}`);
console.log(`  ${caught}/${applied} applied mutations caught (${MUTATIONS.length} defined)\n`);
process.exit(clean && bad === 0 && caught === applied && applied === MUTATIONS.length ? 0 : 1);
