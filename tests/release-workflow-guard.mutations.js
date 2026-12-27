// Mutation control for tests/release-workflow-guard.js.
//
// The guard it exercises asserts that .github/workflows/release.yml is
// serialised. That assertion passes today, which is worth nothing on its own:
// a guard is only evidence once it has been shown to go RED on each input it
// exists to reject. This file removes the protection, one property at a time,
// and requires the guard to fail every time.
//
// TWO DISCIPLINES, BOTH LEARNED THE HARD WAY IN THIS REPOSITORY.
//
// 1. ANCHOR UNIQUENESS. Every mutation asserts its anchor occurs exactly once
//    before applying it. The first draft of this control did not, and one
//    mutation silently rewrote the WORKFLOW'S OWN COMMENT instead of its code:
//    the comment quotes `git push --follow-tags origin main` while explaining
//    why the guard exists, so a first-match string replace edited the prose and
//    left the step untouched. The control then reported MISSED -- a real guard,
//    a real property, and a false accusation, because the instrument had
//    measured documentation. Prose that quotes code is a decoy for any
//    text-level mutation, and uniqueness is the only cheap defence.
//
// 2. LINE ENDINGS. This checkout has core.autocrlf=true, so the working copy of
//    a workflow file is CRLF while the stored blob is LF. Anchors written with
//    bare \n silently match nothing and report as ANCHOR errors rather than
//    passes -- which is the correct failure, but only because uniqueness is
//    checked. Every pattern here tolerates \r?\n.
//
// Restores the workflow through tests/helpers/restoreFile.js, which retries
// the write and reads it back before believing it. "Unconditionally, including
// on throw" was the old claim and it was not true on a OneDrive-synced Windows
// checkout, where the restore write itself can throw out of the `finally`.
//
// Run: node tests/release-workflow-guard.mutations.js

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const ROOT = path.join(__dirname, '..');
const WF = path.join(ROOT, '.github', 'workflows', 'release.yml');
const GUARD = path.join(__dirname, 'release-workflow-guard.js');

const original = fs.readFileSync(WF, 'utf8');

function runGuard() {
  try {
    execFileSync(process.execPath, [GUARD], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' });
    return 0;
  } catch (e) { return typeof e.status === 'number' ? e.status : -1; }
}

// [label, RegExp anchor, replacement]. The anchor must match exactly once.
const MUTATIONS = [
  ['manual deferred-release recovery is removed',
    /\r?\n  workflow_dispatch:/,
    ''],
  ['manual dispatch can release a non-main ref',
    /github\.ref == 'refs\/heads\/main'/,
    'true'],
  ['manual dispatch no longer recovers deferred source',
    /github\.event_name == 'workflow_dispatch'/,
    'false'],
  ['the required Regression dependency is removed',
    /\r?\n    needs: regression/,
    ''],
  ['full Regression is silently skipped',
    /\r?\n  regression:\r?\n/,
    '\n  regression:\n    if: false\n'],
  ['the passing Regression evidence lookup is removed',
    /node scripts\/release-regression-evidence\.cjs/,
    'node scripts/skip-regression-evidence.cjs'],
  ['the release evidence job gains write access',
    /actions: read/,
    'actions: write'],
  ['release runs even after its required Regression fails',
    /!startsWith\(github\.event\.head_commit\.message, 'chore\(release\):'\)/,
    "always() && !startsWith(github.event.head_commit.message, 'chore(release):')"],
  ['release checks out an unvalidated moving branch',
    /ref: \$\{\{ github\.sha \}\}(?=\r?\n\s+token: \$\{\{ secrets\.GITHUB_TOKEN \}\})/,
    'ref: ${{ github.ref }}'],
  ['the explicit skip-release opt-out is disabled',
    /!contains\(github\.event\.head_commit\.message, '\[skip release\]'\)/,
    'true'],

  ['the skip-release opt-out is inverted and suppresses normal releases',
    /!contains\(github\.event\.head_commit\.message, '\[skip release\]'\)/,
    "contains(github.event.head_commit.message, '[skip release]')"],

  ['the concurrency block is deleted entirely',
    /\r?\nconcurrency:\r?\n  group:[^\r\n]*\r?\n  cancel-in-progress:[^\r\n]*\r?\n/,
    '\n'],

  ['the group is dropped, leaving only cancel-in-progress',
    /\r?\n  group:[^\r\n]*(?=\r?\n)/,
    ''],

  ['cancel-in-progress is flipped to true, so a release can die mid-push',
    /cancel-in-progress: false/,
    'cancel-in-progress: true'],

  ['the group stops being keyed on the ref, serialising every branch together',
    /group: release-\$\{\{ github\.ref \}\}/,
    'group: release'],

  // Anchored on the INDENTED step line, not the bare command, because the
  // comment above the workflow quotes the same command verbatim. See note 1.
  ['the push drops --follow-tags, so the guard\'s stated premise no longer holds',
    /\r?\n(\s+)git push --atomic --follow-tags origin HEAD:refs\/heads\/main/,
    '\n$1git push --atomic origin HEAD:refs/heads/main'],

  // ---- the 2026-09-14 outage: freshness and atomicity --------------------
  //
  // These five are the ones that matter for the tag/main race. Every one of
  // them was confirmed to SURVIVE the guard before the corresponding assertion
  // was written -- the guard was checking serialisation only, and serialisation
  // is not the property that broke. A mutation that was never seen to survive
  // proves nothing about the assertion that catches it.

  ['the push drops --atomic, so a rejected branch update can still strand the tag',
    /\r?\n(\s+)git push --atomic --follow-tags origin HEAD:refs\/heads\/main/,
    '\n$1git push --follow-tags origin HEAD:refs/heads/main'],

  ['the detached publisher names a nonexistent local main instead of its validated HEAD',
    /\r?\n(\s+)git push --atomic --follow-tags origin HEAD:refs\/heads\/main/,
    '\n$1git push --atomic --follow-tags origin main'],

  ['the freshness re-check is deleted, so the run publishes from a stale tree',
    /\r?\n      - name: Refuse to publish if main moved under this run\r?\n        run: \|\r?\n(?:[^\r\n]*\r?\n)*?          echo "main is still at \$EXPECTED -- safe to publish"\r?\n/,
    '\n'],

  // The quiet one. The step is still there, still fetches, still compares, and
  // still prints the diagnosis -- it just stops failing. Reading the workflow
  // it looks completely correct; the release publishes anyway.
  ['the freshness re-check notices main moved and exits 0 anyway',
    /\r?\n(\s+)exit 1\r?\n(\s+)fi\r?\n(\s+)echo "main is still at/,
    '\n$1exit 0\n$2fi\n$3echo "main is still at'],

  ['the base SHA is never recorded, so the freshness check compares against empty',
    /\r?\n      - name: Record the commit this release is computed from\r?\n        id: base\r?\n        run: [^\r\n]*\r?\n/,
    '\n'],

  // Ordering. The freshness check and the push are both present and both
  // correct in isolation; only their sequence is wrong, and a check that runs
  // after the push it is meant to gate gates nothing.
  ['the freshness re-check is moved AFTER the push it is supposed to gate',
    /(      - name: Refuse to publish if main moved under this run\r?\n        run: \|\r?\n(?:[^\r\n]*\r?\n)*?          echo "main is still at \$EXPECTED -- safe to publish"\r?\n)([\s\S]*?)(      - name: Push changes and tag\r?\n        run: \|\r?\n          git push[^\r\n]*\r?\n)/,
    '$3$2$1'],

  ['the push trigger moves off main, so the guard is about a branch nobody releases',
    /branches: \[main\]/,
    'branches: [release-staging]'],

  ['the push trigger adds paths-ignore, so required releases can be silently skipped',
    /branches: \[main\]/,
    'branches: [main]\n    paths-ignore: [docs/**]'],

  // The pairing mutation. This one is the reason the pairing check exists: it
  // leaves the concurrency block untouched and CORRECT -- named group, ref-keyed,
  // cancel-in-progress false -- and every other assertion in the guard still
  // passes. Only the coupling between the trigger and the group key is broken,
  // and with two branches a ref-keyed group stops serialising anything.
  //
  // If this is ever reported MISSED, the guard has gone back to checking the
  // concurrency block in isolation, which is exactly the mistake that produced
  // the "an additive guard cannot change behaviour" claim in the first place.
  ['a second release branch is added, so the ref-keyed group no longer serialises',
    /branches: \[main\]/,
    'branches: [main, release-staging]'],
];

let applied = 0, caught = 0, bad = 0;

console.log('\nrelease workflow guard -- mutation control\n');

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
      // Not counted as caught. An anchor that matched 0 times never tested
      // anything; an anchor that matched 2+ may have edited the wrong copy.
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
    writeMutation(WF, mutated, { restoreTo: original });
    const rc = runGuard();
    if (rc !== 0) { caught += 1; console.log(`  \u2713 CAUGHT  ${label} (rc=${rc})`); } else {
      console.log(`  \u2717 MISSED  ${label} -- guard stayed green`);
      bad += 1;
    }
    restoreFile(WF, original);
  }
} finally {
  // Retried and verified, not merely attempted: `finally` guarantees only that
  // the restore is ATTEMPTED, and on a OneDrive-synced Windows checkout the
  // restore write is itself what throws. A restore that cannot land exits
  // non-zero naming the `git checkout --` that repairs the workflow.
  restoreFile(WF, original);
}

const clean = fs.readFileSync(WF, 'utf8') === original;
console.log(`\n  restored cleanly : ${clean}`);
console.log(`  ${caught}/${applied} applied mutations caught (${MUTATIONS.length} defined)\n`);
process.exit(clean && bad === 0 && caught === applied && applied === MUTATIONS.length ? 0 : 1);
