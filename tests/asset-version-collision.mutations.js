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
// Restores the engine unconditionally, including on throw.
//
// Run: node tests/asset-version-collision.mutations.js
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ENGINE = path.join(ROOT, 'scripts', 'asset-version-collision-guard.js');
const GUARD = path.join(__dirname, 'asset-version-collision.js');

const original = fs.readFileSync(ENGINE, 'utf8');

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

  // ---- floor 2: count parity ----------------------------------------------
  ['floor 2 always reports the counts as matching',
    /const countsMatch = published\.length === claimed\.length;/,
    'const countsMatch = true;'],

  ['floor 2 stops naming which sites were added or removed',
    /const added = claimed\.filter\(r => !pubByKey\.has\(r\.key\)\)\.map\(r => r\.key\);/,
    'const added = [];'],

  // ---- floor 3: the difference set ----------------------------------------
  ['floor 3 only counts differences that go UP, hiding backward ones entirely',
    /if \(p\.version !== c\.version\) \{/,
    'if (p.version < c.version) {'],

  ['floor 3 loses the published value, so a difference cannot be inspected',
    /published: p\.version, claimed: c\.version \}\);/,
    'published: c.version, claimed: c.version });'],

  // Identity. If the version becomes part of a reference site's key, every bump
  // presents as one site removed and another added: `differing` collapses to
  // empty and floors 3 and 4 measure nothing at all.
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

  ['floor 5 only looks at versions published for the FIRST asset it sees',
    /const already = pubVersions\.get\(c\.target\);/,
    'const already = pubVersions.get(claimed[0].target);'],

  // ---- the verdict --------------------------------------------------------
  ['the verdict ignores collisions, so a caught collision still reports ok',
    /const ok = countsMatch && backward\.length === 0 && collisions\.length === 0;/,
    'const ok = countsMatch && backward.length === 0;'],

  ['the verdict ignores the count mismatch',
    /const ok = countsMatch && backward\.length === 0 && collisions\.length === 0;/,
    'const ok = backward.length === 0 && collisions.length === 0;'],

  ['the verdict ignores backward bumps',
    /const ok = countsMatch && backward\.length === 0 && collisions\.length === 0;/,
    'const ok = countsMatch && collisions.length === 0;'],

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
    fs.writeFileSync(ENGINE, mutated, 'utf8');
    const rc = runGuard();
    if (rc !== 0) { caught += 1; console.log(`  \u2713 CAUGHT  ${label} (rc=${rc})`); } else {
      console.log(`  \u2717 MISSED  ${label} -- guard stayed green`);
      bad += 1;
    }
    fs.writeFileSync(ENGINE, original, 'utf8');
  }
} finally {
  // Unconditional: an aborted run must never leave the engine edited.
  fs.writeFileSync(ENGINE, original, 'utf8');
}

const clean = fs.readFileSync(ENGINE, 'utf8') === original;
console.log(`\n  restored cleanly : ${clean}`);
console.log(`  ${caught}/${applied} applied mutations caught (${MUTATIONS.length} defined)\n`);
process.exit(clean && bad === 0 && caught === applied && applied === MUTATIONS.length ? 0 : 1);
