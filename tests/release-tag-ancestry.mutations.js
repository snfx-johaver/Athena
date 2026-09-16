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
// Restores the guard unconditionally, including on throw.
//
// Run: node tests/release-tag-ancestry.mutations.js
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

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
    /if \(typeof facts\.isAncestor !== 'boolean'\) return \{ ok: false, why: 'ancestry was not determined' \};/,
    ''],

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
    /if \(!declared\) return \{ ok: false, why: `main package\.json version is not semver: \$\{JSON\.stringify\(facts\.mainVersion\)\}` \};/,
    'if (!declared) return { ok: true, why: null };'],

  ['a tag list that parses to nothing stops being a failure',
    /if \(!newest\) return \{ ok: false, why: 'no tag in the list parsed as semver' \};/,
    'if (!newest) return { ok: true };'],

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
    fs.writeFileSync(GUARD, mutated, 'utf8');
    const rc = runGuard();
    if (rc !== 0) { caught += 1; console.log(`  \u2713 CAUGHT  ${label} (rc=${rc})`); } else {
      console.log(`  \u2717 MISSED  ${label} -- guard stayed green`);
      bad += 1;
    }
    fs.writeFileSync(GUARD, original, 'utf8');
  }
} finally {
  fs.writeFileSync(GUARD, original, 'utf8');
}

const clean = fs.readFileSync(GUARD, 'utf8') === original;
console.log(`\n  restored cleanly : ${clean}`);
console.log(`  ${caught}/${applied} applied mutations caught (${MUTATIONS.length} defined)\n`);
process.exit(clean && bad === 0 && caught === applied && applied === MUTATIONS.length ? 0 : 1);
