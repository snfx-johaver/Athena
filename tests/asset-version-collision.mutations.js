// Mutation control for tests/asset-version-collision.js.
//
// The guard it exercises passes today, which is worth nothing on its own. This
// file removes the protection one property at a time from the engine in
// scripts/asset-version-collision-guard.js and requires the test to go RED
// every time. An assertion with no killed mutant is prose with a test's
// authority.
//
// THE MUTANT THAT MATTERS MOST is "the catching clause becomes 'my reference
// changed'". That is not a strawman -- it is the natural thing to write, it is
// what tests/static-asset-versioning.js correctly does at ITS scope, and it is
// wrong here for a specific reason: when a bump evaporates in a same-number
// merge the reference does NOT change, so the condition is false exactly when
// the defect is present. If that mutant is ever reported MISSED, the engine has
// drifted back to the clause that cannot see this.
//
// DISCIPLINES INHERITED FROM tests/release-workflow-guard.mutations.js, both
// learned the hard way in this repository:
//
//   1. ANCHOR UNIQUENESS. Every mutation asserts its anchor occurs exactly once
//      before applying it. The file being mutated is heavily commented and its
//      prose quotes its own code -- the phrase "no claimed value equals a
//      published value" appears in the header, in a comment, and in the runner's
//      output. A first-match replace would happily edit the documentation and
//      report MISSED: a real guard, a real property, and a false accusation,
//      because the instrument measured prose.
//   2. LINE ENDINGS. This checkout may have core.autocrlf=true, so the working
//      copy can be CRLF while the stored blob is LF. Every pattern here
//      tolerates \r?\n.
//
// Restores the engine through tests/helpers/restoreFile.js: the restore write
// is retried and read back before it is believed. The old claim here --
// "restores the engine unconditionally, including on throw" -- was wrong, and
// this very file proved it. On a OneDrive-synced Windows checkout the restore
// write threw `UNKNOWN errno -4094` out of the `finally` below and stranded
// `const backward = [];` (FLOOR 4) in scripts/asset-version-collision-guard.js.
// The guard did not go quiet: it kept printing "(N forward, 0 backward)" with
// the backward detector switched off.
//
// Run: node tests/asset-version-collision.mutations.js
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const ROOT = path.join(__dirname, '..');
const ENGINE = path.join(ROOT, 'scripts', 'asset-version-collision-guard.js');
const GUARD = path.join(__dirname, 'asset-version-collision.js');

const original = fs.readFileSync(ENGINE, 'utf8');
// Restoration is verified by DIGEST, not by string equality alone. The two
// agree today, but "the file I wrote back" and "the file on disk now" are
// different claims -- a partial write, a crash between write and read, or an
// editor holding the file would separate them, and leaving a mutated safety
// instrument behind is the worst outcome this file can produce.
const ORIGINAL_SHA = crypto.createHash('sha256').update(original).digest('hex');

function engineSha() {
  return crypto.createHash('sha256').update(fs.readFileSync(ENGINE, 'utf8')).digest('hex');
}

function runGuard() {
  try {
    execFileSync(process.execPath, [GUARD], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' });
    return 0;
  } catch (e) { return typeof e.status === 'number' ? e.status : -1; }
}

// [label, RegExp anchor, replacement]. The anchor must match exactly once.
const MUTATIONS = [
  // ---- floor 1: the vacuity throw -----------------------------------------
  ['floor 1 stops throwing when the PUBLISHED side parsed zero refs',
    /if \(published\.length === 0\) \{/,
    'if (false) {'],

  ['floor 1 stops throwing when the CLAIMED side parsed zero refs',
    /if \(claimed\.length === 0\) \{/,
    'if (false) {'],

  // The opposite failure. A floor that throws on everything passes all three
  // MUST-FAILs above while making the guard permanently useless, so the CONTROL
  // that a populated pair does NOT throw has to have teeth too.
  ['floor 1 becomes a wall and throws even on a populated pair',
    /if \(published\.length === 0\) \{/,
    'if (published.length >= 0) {'],

  // ---- floor 2A: key density ----------------------------------------------
  //
  // This floor replaces what count parity used to protect by accident: the
  // shape in which the version leaks into the reference key, every bump
  // presents as one site removed and another added, and `differing` collapses
  // to empty while floors 3 and 4 report a clean partition.
  ['floor 2A stops rejecting a key that is not `file|spec#occurrence`',
    /if \(suffix === null \|\| !\/\^\\d\+\$\/\.test\(suffix\)\) \{/,
    'if (false) {'],

  ['floor 2A stops rejecting a gap in the occurrence indices',
    /if \(indices\.some\(\(n, i\) => n !== i\)\) \{/,
    'if (false) {'],

  ['floor 2A becomes a wall and throws on every comparison',
    /function assertKeyDensity\(refs, side\) \{/,
    "function assertKeyDensity(refs, side) { throw new VacuousGuard('wall');"],

  // ---- floor 2B: authorship evidence --------------------------------------
  ['floor 2B admits every added reference regardless of the diff',
    /const addedAdmissible = unexplainedAdded\.length === 0;/,
    'const addedAdmissible = true;'],

  // The subtler half. Treating the evidence as a mere non-empty set rather than
  // matching it PER SITE would admit an added reference on the strength of a
  // diff line that introduced a completely different one.
  ['floor 2B checks only that some evidence exists, not that it names this site',
    /\.filter\(r => !evidence\.has\(`\$\{r\.from\}\|\$\{r\.spec\}`\)\)/,
    '.filter(() => evidence.size === 0)'],

  ['floor 2B stops identifying which sites were added at all',
    /const addedRefs = claimed\.filter\(r => !pubByKey\.has\(r\.key\)\);/,
    'const addedRefs = [];'],

  // ---- floor 2C: removals --------------------------------------------------
  ['floor 2C stops identifying which sites were removed',
    /const removedRefs = published\.filter\(r => !clmByKey\.has\(r\.key\)\);/,
    'const removedRefs = [];'],

  ['floor 2C admits stranded targets',
    /const strandedRemovals = removedRefs\r?\n\s*\.filter\(r => !deleted\.has\(r\.target\) && !claimedTargets\.has\(r\.target\)\)\r?\n\s*\.map\(r => r\.key\);/,
    'const strandedRemovals = [];'],

  ['floor 2C refuses even deleted targets',
    /!deleted\.has\(r\.target\) && !claimedTargets\.has\(r\.target\)/,
    '!claimedTargets.has(r.target)'],

  ['floor 2C refuses even still-referenced targets',
    /!deleted\.has\(r\.target\) && !claimedTargets\.has\(r\.target\)/,
    '!deleted.has(r.target)'],

  // ---- count parity is still REPORTED, just not obeyed ---------------------
  //
  // It left the verdict; it must not leave the output. A field nobody checks
  // rots, and the runner prints both totals so a human can see 54 vs 55.
  ['countsMatch is hard-wired true, so the reported parity stops describing anything',
    /const countsMatch = published\.length === claimed\.length;/,
    'const countsMatch = true;'],

  // ---- floor 3: the difference set ----------------------------------------
  ['floor 3 only counts differences that go UP, hiding backward ones entirely',
    /if \(p\.version !== c\.version\) \{/,
    'if (p.version < c.version) {'],

  ['floor 3 loses the published value, so a difference cannot be inspected',
    /published: p\.version, claimed: c\.version \}\);/,
    'published: c.version, claimed: c.version });'],

  // Identity, at the parser rather than the engine. Floor 2A now rejects this
  // shape from inside collisionVerdict too, so this mutant is caught twice --
  // deliberately, because the parser and the rule are separately replaceable.
  ['the reference key includes the version, so a bump looks like a different site',
    /key: `\$\{base\}#\$\{n\}`,/,
    'key: `${base}#${n}#${hit[2]}`,'],

  // ---- floor 4: forward-only ----------------------------------------------
  ['floor 4 stops classifying any difference as backward',
    /const backward = differing\.filter\(d => d\.claimed <= d\.published\);/,
    'const backward = [];'],

  ['floor 4 treats an equal-or-lower version as a forward bump',
    /const forward = differing\.filter\(d => d\.claimed > d\.published\);/,
    'const forward = differing.slice();'],

  // ---- floor 5: THE CATCHING CLAUSE ---------------------------------------
  //
  // The headline mutant. It replaces "no claimed value equals a published
  // value" with "my reference changed" -- the clause that reads as obviously
  // correct and is false precisely when the bump evaporated.
  ['floor 5 becomes "my reference changed" instead of "already published"',
    /if \(already && already\.has\(c\.version\)\) \{/,
    'if (already && already.has(c.version) && differing.some(d => d.key === c.key)) {'],

  ['floor 5 stops detecting collisions at all',
    /if \(already && already\.has\(c\.version\)\) \{/,
    'if (false) {'],

  // The scoping half. Dropping the content trigger flags every unchanged
  // reference in the repository -- permanently red, which is just as useless as
  // permanently green and fails the controls rather than the MUST-FAILs.
  ['floor 5 ignores whether the asset actually changed, flagging everything',
    /if \(!changed\.has\(c\.target\)\) continue;/,
    ''],

  // An ADDED reference must be exempt from nothing. Skipping added refs here is
  // the natural mistake to make once additions are admissible at all, and it
  // re-opens the guard's own promise -- "the added reference must still claim a
  // version the tip does not already publish for that asset".
  ['floor 5 skips references the published tip does not already carry',
    /if \(!changed\.has\(c\.target\)\) continue;/,
    'if (!changed.has(c.target) || !pubByKey.has(c.key)) continue;'],

  ['floor 5 only looks at versions published for the FIRST asset it sees',
    /const already = pubVersions\.get\(c\.target\);/,
    'const already = pubVersions.get(claimed[0].target);'],

  // ---- the verdict --------------------------------------------------------
  ['the verdict ignores collisions, so a caught collision still reports ok',
    /const ok = addedAdmissible && strandedRemovals\.length === 0\r?\n\s*&& backward\.length === 0 && collisions\.length === 0;/,
    'const ok = addedAdmissible && strandedRemovals.length === 0 && backward.length === 0;'],

  ['the verdict ignores unexplained additions',
    /const ok = addedAdmissible && strandedRemovals\.length === 0\r?\n\s*&& backward\.length === 0 && collisions\.length === 0;/,
    'const ok = strandedRemovals.length === 0 && backward.length === 0 && collisions.length === 0;'],

  ['the verdict ignores removals',
    /const ok = addedAdmissible && strandedRemovals\.length === 0\r?\n\s*&& backward\.length === 0 && collisions\.length === 0;/,
    'const ok = addedAdmissible && backward.length === 0 && collisions.length === 0;'],

  ['the verdict ignores backward bumps',
    /const ok = addedAdmissible && strandedRemovals\.length === 0\r?\n\s*&& backward\.length === 0 && collisions\.length === 0;/,
    'const ok = addedAdmissible && strandedRemovals.length === 0 && collisions.length === 0;'],

  // ---- supporting machinery ----------------------------------------------
  ['versionsByTarget keeps only the last version seen, losing what else is in service',
    /map\.get\(r\.target\)\.add\(r\.version\);/,
    'map.set(r.target, new Set([r.version]));'],

  ['a web-root-absolute reference stops resolving under public/',
    /if \(spec\.startsWith\('\/'\)\) return path\.posix\.normalize\('public' \+ spec\);/,
    "if (spec.startsWith('/')) return path.posix.normalize(spec);"],
];

let applied = 0, caught = 0, bad = 0;

console.log('\n?v= collision guard -- mutation control\n');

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
      // anything; an anchor that matched 2+ may have edited the wrong copy --
      // and in this file the wrong copy is very likely to be a comment.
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
    writeMutation(ENGINE, mutated, { restoreTo: original });
    const rc = runGuard();
    if (rc !== 0) { caught += 1; console.log(`  \u2713 CAUGHT  ${label} (rc=${rc})`); } else {
      console.log(`  \u2717 MISSED  ${label} -- guard stayed green`);
      bad += 1;
    }
    restoreFile(ENGINE, original);
  }
} finally {
  // Retried and verified, not merely attempted. `finally` was already here the
  // afternoon this file stranded a mutated FLOOR 4 on disk -- because the
  // restore write is the statement that throws, so the exception walked
  // straight out of this block. restoreFile() retries the transient lock and,
  // if it still cannot land, prints the repair command and exits non-zero.
  restoreFile(ENGINE, original);
}

const clean = engineSha() === ORIGINAL_SHA;
console.log(`\n  restored cleanly : ${clean} (sha256 ${ORIGINAL_SHA.slice(0, 16)}...)`);
console.log(`  ${caught}/${applied} applied mutations caught (${MUTATIONS.length} defined)\n`);
process.exit(clean && bad === 0 && caught === applied && applied === MUTATIONS.length ? 0 : 1);
