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
// Restores the workflow unconditionally, including on throw.
//
// Run: node tests/release-workflow-guard.mutations.js

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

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
    /\r?\n(\s+)git push --follow-tags origin main/,
    '\n$1git push origin main'],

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
    fs.writeFileSync(WF, mutated, 'utf8');
    const rc = runGuard();
    if (rc !== 0) { caught += 1; console.log(`  \u2713 CAUGHT  ${label} (rc=${rc})`); } else {
      console.log(`  \u2717 MISSED  ${label} -- guard stayed green`);
      bad += 1;
    }
    fs.writeFileSync(WF, original, 'utf8');
  }
} finally {
  // Unconditional: an aborted run must never leave the release workflow edited.
  fs.writeFileSync(WF, original, 'utf8');
}

const clean = fs.readFileSync(WF, 'utf8') === original;
console.log(`\n  restored cleanly : ${clean}`);
console.log(`  ${caught}/${applied} applied mutations caught (${MUTATIONS.length} defined)\n`);
process.exit(clean && bad === 0 && caught === applied && applied === MUTATIONS.length ? 0 : 1);
