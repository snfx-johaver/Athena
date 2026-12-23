// tests/release-version-monotonic.js
//
// The version in package.json must never be BEHIND the newest release tag.
//
// WHY THIS EXISTS
// ---------------
// release.yml runs commit-and-tag-version on every push to main. That tool
// reads the version out of package.json, bumps it, and tags the result. It has
// no memory of what was released before -- package.json IS the memory. So the
// moment package.json goes backwards, the workflow recomputes a version that
// has already been tagged and dies on `fatal: tag 'vX.Y.Z' already exists`.
// Every subsequent merge fails the same way, because nothing on main moves the
// version forward again. The release pipeline stays down until a human notices.
//
// It went down exactly this way. #136 was branched before the 5.8.4 release
// commit, so its copy of package.json still said 5.8.3. A squash-merge replays
// the branch's file contents, not the author's intent, so merging it reverted
// the bump -- along with the 5.8.4 CHANGELOG section and a lesson written by a
// different PR, neither of which anyone chose to delete. release.yml then
// failed on #136 and on the next merge after it. Nothing in CI objected,
// because no test compared the version to anything.
//
// The defect is invisible in a PR diff. #136's diff never touched the version
// line: relative to ITS base, 5.8.3 was correct and unchanged. Only against the
// tags does the revert appear. That is why this is a test against repository
// state rather than a review rule -- there is nothing in the diff to spot.
//
// WHY IT REFUSES TO PASS WITHOUT TAGS
// -----------------------------------
// This guard's whole signal is a comparison against the tag list, so an empty
// tag list is not a clean result -- it is a broken instrument that returns the
// same green as a healthy repository. A shallow checkout would produce exactly
// that. So a missing or empty tag list is a FAILURE here, never a pass, the
// same stance ci.yml already takes for static-asset-versioning.js: "it fails
// loudly rather than reporting a vacuous green, which would be the worst
// outcome". ci.yml sets fetch-depth: 0, which fetches tags; this asserts that
// rather than trusting it.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

let passed = 0;
let failed = 0;

function ok(cond, name, detail) {
  if (cond) {
    passed++;
    console.log(`  \u2713 ${name}`);
  } else {
    failed++;
    console.log(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`);
  }
}

console.log('\nrelease version never goes backwards\n' + '\u2500'.repeat(58));

// --- the declared version ---------------------------------------------------
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const declared = pkg.version;

ok(typeof declared === 'string' && /^\d+\.\d+\.\d+$/.test(declared),
  'package.json declares a plain semver version',
  `got ${JSON.stringify(declared)}`);

const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
ok(lock.version === declared && lock.packages?.['']?.version === declared,
  'package-lock.json root versions match package.json',
  `package=${declared}, lock=${lock.version}, lock root=${lock.packages?.['']?.version}`);

const releaseConfig = JSON.parse(fs.readFileSync(path.join(ROOT, '.versionrc'), 'utf8'));
ok(releaseConfig.bumpFiles?.some(file => file.filename === 'package-lock.json' && file.type === 'json'),
  'release tooling updates the package lock with the package version');

// --- the tags ---------------------------------------------------------------
function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function cmp(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

let tags = [];
let tagError = null;
try {
  tags = execFileSync('git', ['tag', '--list', 'v*'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(parse)
    .filter(Boolean);
} catch (e) {
  tagError = e && e.message ? e.message : String(e);
}

// The known-positive control, built in. If this fails, every assertion below
// is measuring nothing and must not be read as a pass.
ok(tagError === null && tags.length > 0,
  'the tag list is readable and non-empty, so the comparison below means something',
  tagError
    ? `git tag failed: ${tagError}`
    : 'no v* tags found -- a shallow checkout cannot measure this. ' +
      'ci.yml must keep fetch-depth: 0. Refusing to report green off an empty list.');

// --- the invariant ----------------------------------------------------------
if (tags.length > 0) {
  const highest = tags.reduce((a, b) => (cmp(a, b) >= 0 ? a : b));
  const declaredParts = parse(declared);
  const highestStr = highest.join('.');

  ok(declaredParts !== null && cmp(declaredParts, highest) >= 0,
    `package.json (${declared}) is not behind the newest tag (v${highestStr})`,
    `package.json is BEHIND v${highestStr}. release.yml will recompute a version ` +
    'that is already tagged and fail with "tag already exists", blocking every ' +
    'merge to main until this is corrected. Diagnose it on the branch, not by ' +
    'guessing at the base: run `git diff $(git merge-base origin/main HEAD)..HEAD ' +
    '-- package.json`. In the one real occurrence (PR #136) the base WAS the ' +
    'release commit and the downward edit was explicit and on the pull request ' +
    'diff -- it was not a stale base silently replaying an old file, so do not ' +
    'go looking for one. Fix: set version to at least the newest tag -- and ' +
    'check whether CHANGELOG.md and any docs touched by that release commit ' +
    'were reverted in the same commit, because the blast radius is every path ' +
    'in the diff, not the path in the title. To catch this before merging: ' +
    '`git merge-tree --write-tree origin/main <head>` returns the merged tree ' +
    'without touching anything; read the version out of it and compare.');
}

console.log(`\npassed ${passed}   failed ${failed}\n`);
process.exit(failed ? 1 : 0);
