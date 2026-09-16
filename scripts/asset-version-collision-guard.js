#!/usr/bin/env node
//
// scripts/asset-version-collision-guard.js
//
// PRE-MERGE GUARD. Refuses a branch whose `?v=` cache keys collide with keys
// that the current tip of main ALREADY PUBLISHES.
//
// ---------------------------------------------------------------------------
// THE DEFECT
// ---------------------------------------------------------------------------
// Static assets under public/ are served `Cache-Control: public, max-age=604800,
// immutable`, so the ONLY way to reach a returning visitor is to change the URL,
// and the URL is versioned by hand with `?v=N`.
//
// When two branches independently pick the SAME `?v=` number for the same
// asset, a rebase merges the file WITH NO CONFLICT -- because the incoming hunk
// is already satisfied. `app.js?v=49` is already `app.js?v=49`; there is nothing
// for git to reconcile. The bump silently evaporates. Changed JavaScript then
// ships behind a cache key that has already been served, and every returning
// visitor keeps the old file for up to seven days.
//
// This has now fired three times for real. The tell, found during one live
// rebase, is the part worth keeping: in the SAME rebase, `style.css` survived at
// 25 while `app.js?v=49` evaporated. One commit, two outcomes, and only one of
// them visible. That is not a coincidence to be waited out -- it is the
// deterministic behaviour of rebase whenever two branches choose the same
// number, and it happens per-asset.
//
// ---------------------------------------------------------------------------
// WHY tests/static-asset-versioning.js CANNOT CATCH IT, AND WHY THAT IS NOT A
// FLAW IN THAT TEST
// ---------------------------------------------------------------------------
// That guard enforces the cascade WITHIN a commit: if a versioned file changed,
// its reference must have changed too. That is the correct rule for what it can
// see, and it is not weakened by anything here.
//
// But consider the two states it must distinguish:
//
//   (a) a reference that was NEVER bumped, because it never needed to be; and
//   (b) a reference whose bump EVAPORATED in a same-number rebase.
//
// At the scope of a single commit these produce BYTE-IDENTICAL evidence. The
// file says `?v=49` in both, and the diff is empty in both. No amount of
// additional rigour inside that commit separates them, because the information
// that separates them is not in the commit. It is in what the TIP PUBLISHES.
//
// So this is a different instrument, not a better one, and it needs a fact that
// a unit test does not have: the current published state of main.
//
// ---------------------------------------------------------------------------
// THE CATCHING CLAUSE
// ---------------------------------------------------------------------------
// The clause is:
//
//     NO CLAIMED VALUE EQUALS A PUBLISHED VALUE
//
// and NOT "my reference changed". The difference is the entire point. A dropped
// bump leaves a reference that did not change -- so "my reference changed" is
// FALSE exactly when the defect is present, which is the wrong way round for a
// detector. Whereas "my claimed value is already published" is TRUE exactly
// then: main publishes app.js?v=49, this branch ships DIFFERENT BYTES for
// app.js, and still claims 49.
//
// The trigger is therefore asset CONTENT: for every file under public/ whose
// content differs from the published tip, every version this branch claims for
// it must be one the tip does not already serve. An unchanged asset keeping its
// number is not a collision, it is the normal case.
//
// ---------------------------------------------------------------------------
// WHY THIS IS NOT IN test:unit
// ---------------------------------------------------------------------------
// It needs `origin/main` fetched, and it must read the CURRENT TIP rather than
// the merge base -- the CI merge base is not always the publish point, and a
// branch cut before a colliding merge has a merge base that predates the very
// commit it collides with. That makes it a pre-merge check against remote
// state, closer in shape to tests/release-workflow-guard.js's subject than to a
// unit test. The pure engine below IS exercised by tests/asset-version-collision.js,
// which runs in test:unit against synthetic fixtures and needs no network.
//
// ---------------------------------------------------------------------------
// VACUITY FLOOR -- all five, non-negotiable
// ---------------------------------------------------------------------------
// A guard that silently matches nothing returns the same green as a healthy
// branch, which is the exact failure shape it exists to prevent.
//
//   1. THROW if either side parses zero refs. A wrong pattern and a real
//      absence are indistinguishable, and this check is worthless the moment it
//      silently matches nothing. This is a throw, not a failed assertion,
//      because it means the instrument is broken rather than the branch.
//   2. The ref counts must MATCH between the two sides.
//   3. EXACTLY N refs differ, and the classification of those N is exhaustive.
//   4. Every difference is a FORWARD bump.
//   5. NO CLAIMED VALUE EQUALS A PUBLISHED VALUE, for any asset whose content
//      this branch changed.
//
// Run:  node scripts/asset-version-collision-guard.js
//
// Environment overrides (used by the tests and the mutation matrix):
//   ASSET_COLLISION_PUBLISHED   revision treated as published (default origin/main)
//   ASSET_COLLISION_CLAIMED     revision treated as claimed   (default HEAD)
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

// ---------------------------------------------------------------------------
// git plumbing
// ---------------------------------------------------------------------------

function git(args, cwd) {
  const run = spawnSync('git', args, {
    cwd: cwd || ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  if (run.error) return { ok: false, status: -1, stdout: '', stderr: run.error.message };
  return { ok: run.status === 0, status: run.status, stdout: run.stdout || '', stderr: run.stderr || '' };
}

// Kept deliberately identical in shape to tests/static-asset-versioning.js: the
// same pathspec, the same extensions, the same reference grammar. Two guards
// that disagree about what a reference IS would each be correct about a
// different repository. -I keeps git from matching stray bytes inside binaries;
// public/models/*.glb contain sequences that look like `?v=3`.
const REF_PATHSPEC = ['public/'];
const REF_EXTENSIONS = /\.(html|js|css)$/;
const REF_PATTERN = '[A-Za-z0-9_./-]+\\?v=[0-9]+';
const REF_RE = /([A-Za-z0-9_./-]+)\?v=(\d+)/;

function resolveRef(fromFile, spec) {
  if (spec.startsWith('/')) return path.posix.normalize('public' + spec);
  return path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
}

// A reference site's identity must survive a version change, so the version is
// NOT part of the key -- that is the whole point. Line numbers are not part of
// it either: an unrelated edit higher up the file shifts every line below and
// would otherwise present as "every ref was removed and re-added". Repeated
// (file, spec) pairs are disambiguated by their order of appearance.
function collectRefs(rev, cwd) {
  const run = git(['grep', '-I', '-n', '-o', '-E', REF_PATTERN, rev, '--', ...REF_PATHSPEC], cwd);
  // git grep exits 1 for "no matches", which is a legitimate empty result here
  // and is caught by floor 1 below. Anything above that is a real failure and
  // must not be allowed to look like "no refs".
  if (!run.ok && run.status !== 1) {
    return { ok: false, error: run.stderr.trim() || `git grep exited ${run.status}` };
  }
  const refs = [];
  const seen = new Map();
  for (const line of run.stdout.split(/\r?\n/)) {
    if (!line.startsWith(rev + ':')) continue;
    const m = /^(.+?):(\d+):(.+)$/.exec(line.slice(rev.length + 1));
    if (!m) continue;
    if (!REF_EXTENSIONS.test(m[1])) continue;
    const hit = REF_RE.exec(m[3]);
    if (!hit) continue;
    const from = m[1];
    const spec = hit[1];
    const base = `${from}|${spec}`;
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    refs.push({
      key: `${base}#${n}`,
      from, spec,
      version: Number(hit[2]),
      target: resolveRef(from, spec),
    });
  }
  return { ok: true, refs };
}

function changedTargets(published, claimed, cwd) {
  const run = git(['diff', '--name-only', published, claimed, '--', ...REF_PATHSPEC], cwd);
  if (!run.ok) return { ok: false, error: run.stderr.trim() || `git diff exited ${run.status}` };
  return {
    ok: true,
    targets: run.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean),
  };
}

// ---------------------------------------------------------------------------
// The rule, as a pure function over facts. Everything the runner reports is
// decided here, so it can be exercised on inputs this repository does not
// contain -- including the exact collision it exists to reject.
// ---------------------------------------------------------------------------

class VacuousGuard extends Error {}

function versionsByTarget(refs) {
  const map = new Map();
  for (const r of refs) {
    if (!map.has(r.target)) map.set(r.target, new Set());
    map.get(r.target).add(r.version);
  }
  return map;
}

/**
 * facts = { published: Ref[], claimed: Ref[], changed: string[] }
 * Throws VacuousGuard when the comparison cannot mean anything (floor 1).
 */
function collisionVerdict(facts) {
  const published = (facts && facts.published) || [];
  const claimed = (facts && facts.claimed) || [];
  const changed = new Set((facts && facts.changed) || []);

  // FLOOR 1 -- throw, do not return a verdict. A side that parsed zero refs is
  // a broken instrument, and every clause below would be trivially satisfied by
  // it. "No references found" and "my pattern is wrong" are the same observation
  // and must never be reported as a clean branch.
  if (published.length === 0) {
    throw new VacuousGuard(
      'the published side parsed ZERO ?v= references. A wrong pattern and a real ' +
      'absence are indistinguishable, so this guard refuses to certify anything. ' +
      'Check that the published revision resolves and that public/ is present in it.');
  }
  if (claimed.length === 0) {
    throw new VacuousGuard(
      'the claimed side parsed ZERO ?v= references. A wrong pattern and a real ' +
      'absence are indistinguishable, so this guard refuses to certify anything. ' +
      'Check that the claimed revision resolves and that public/ is present in it.');
  }

  const pubByKey = new Map(published.map(r => [r.key, r]));
  const clmByKey = new Map(claimed.map(r => [r.key, r]));

  // FLOOR 2 -- the counts must match. This is not cosmetic: floors 3 and 4 are
  // arithmetic over a pairing, and a pairing between sides of different sizes is
  // undefined. It also catches the case where one side's parse partially failed,
  // which floor 1 cannot see because it only asks for "more than zero".
  const added = claimed.filter(r => !pubByKey.has(r.key)).map(r => r.key);
  const removed = published.filter(r => !clmByKey.has(r.key)).map(r => r.key);
  const countsMatch = published.length === claimed.length;

  // FLOOR 3 -- exactly the refs present on both sides with different versions,
  // enumerated rather than counted.
  const differing = [];
  for (const [key, c] of clmByKey) {
    const p = pubByKey.get(key);
    if (!p) continue;
    if (p.version !== c.version) {
      differing.push({ key, from: c.from, spec: c.spec, target: c.target, published: p.version, claimed: c.version });
    }
  }

  // FLOOR 4 -- every difference must go UP. A backward difference is normally a
  // branch that has not been rebased onto the tip it is being compared with,
  // and comparing against a tip the branch has never seen is exactly how the
  // collision arises in the first place.
  const forward = differing.filter(d => d.claimed > d.published);
  const backward = differing.filter(d => d.claimed <= d.published);

  // FLOOR 5 -- THE CATCHING CLAUSE. For every asset whose CONTENT this branch
  // changed, no version it claims may be one the tip already publishes for that
  // same asset. Note what is NOT required: that the reference changed. A
  // dropped bump leaves an unchanged reference, so requiring a change would
  // look straight past the defect.
  const collisions = [];
  const pubVersions = versionsByTarget(published);
  for (const c of claimed) {
    if (!changed.has(c.target)) continue;
    const already = pubVersions.get(c.target);
    if (already && already.has(c.version)) {
      collisions.push({
        key: c.key, from: c.from, spec: c.spec, target: c.target, version: c.version,
        publishedVersions: Array.from(already).sort((a, b) => a - b),
      });
    }
  }

  const ok = countsMatch && backward.length === 0 && collisions.length === 0;
  return {
    ok,
    countsMatch, added, removed,
    differing, forward, backward, collisions,
    publishedCount: published.length,
    claimedCount: claimed.length,
    changedCount: changed.size,
  };
}

module.exports = {
  collectRefs, changedTargets, collisionVerdict, versionsByTarget, resolveRef, VacuousGuard,
  REF_PATHSPEC, REF_EXTENSIONS, REF_PATTERN, REF_RE,
};

// ---------------------------------------------------------------------------
// runner
// ---------------------------------------------------------------------------

if (require.main !== module) return;

const PUBLISHED = process.env.ASSET_COLLISION_PUBLISHED || 'origin/main';
const CLAIMED = process.env.ASSET_COLLISION_CLAIMED || 'HEAD';

function die(msg) {
  console.error(`\n  \u2717 ${msg}\n`);
  process.exit(1);
}

console.log('\n?v= cache-key collision against the published tip\n' + '\u2500'.repeat(58));
console.log(`  published : ${PUBLISHED}`);
console.log(`  claimed   : ${CLAIMED}\n`);

// Both revisions must resolve BEFORE anything is compared. An unresolvable
// revision produces an empty grep, which floor 1 would report as a broken
// pattern -- a true failure with a misleading reason.
for (const rev of [PUBLISHED, CLAIMED]) {
  if (!git(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]).ok) {
    die(`revision ${rev} does not resolve. This guard reads the CURRENT TIP, not the ` +
        'merge base, so the remote ref must be fetched first: `git fetch origin main`. ' +
        'In CI, actions/checkout must run with fetch-depth: 0.');
  }
}

const pub = collectRefs(PUBLISHED);
if (!pub.ok) die(`could not read references at ${PUBLISHED}: ${pub.error}`);
const clm = collectRefs(CLAIMED);
if (!clm.ok) die(`could not read references at ${CLAIMED}: ${clm.error}`);

const chg = changedTargets(PUBLISHED, CLAIMED);
if (!chg.ok) die(`could not diff ${PUBLISHED}..${CLAIMED}: ${chg.error}`);

let verdict;
try {
  verdict = collisionVerdict({ published: pub.refs, claimed: clm.refs, changed: chg.targets });
} catch (e) {
  if (e instanceof VacuousGuard) die(`VACUOUS: ${e.message}`);
  throw e;
}

console.log(`  ${verdict.publishedCount} published refs, ${verdict.claimedCount} claimed refs, ` +
            `${verdict.changedCount} changed files under public/`);
console.log(`  ${verdict.differing.length} refs differ ` +
            `(${verdict.forward.length} forward, ${verdict.backward.length} backward)\n`);

let failed = false;

if (!verdict.countsMatch) {
  failed = true;
  console.error(`  \u2717 the two sides do not carry the same number of ?v= references ` +
    `(${verdict.publishedCount} published, ${verdict.claimedCount} claimed)`);
  if (verdict.added.length) console.error(`      added by this branch   : ${verdict.added.join(', ')}`);
  if (verdict.removed.length) console.error(`      removed by this branch : ${verdict.removed.join(', ')}`);
  console.error('      Floors 3 and 4 are arithmetic over a pairing of the two sides, and a ' +
    'pairing between sides of different sizes is undefined -- so this is refused rather ' +
    'than measured. If a reference was genuinely added or removed on purpose, say so in ' +
    'the pull request; the added reference must still claim a version the tip does not ' +
    'already publish for that asset.');
}

for (const d of verdict.backward) {
  failed = true;
  console.error(`  \u2717 ${d.from} -> ${d.spec} moves BACKWARD: published v${d.published}, claimed v${d.claimed}`);
  console.error('      A backward version almost always means this branch has not been rebased ' +
    'onto the current tip. Rebase onto origin/main and re-run: comparing against a tip the ' +
    'branch has never seen is how a same-number collision arises in the first place.');
}

for (const c of verdict.collisions) {
  failed = true;
  console.error(`  \u2717 COLLISION: ${c.target} changed, but ${c.from} claims ?v=${c.version}, ` +
    `which ${PUBLISHED} ALREADY PUBLISHES (published: ${c.publishedVersions.map(v => `v${v}`).join(', ')})`);
  console.error('      Returning visitors hold the OLD bytes under this exact cache key and are ' +
    'served `immutable`, so they will not revalidate for up to seven days. This is the ' +
    'evaporated-bump case: two branches picked the same number, the rebase merged the file ' +
    'with no conflict because the incoming hunk was already satisfied, and the bump ' +
    `disappeared. Fix: raise ?v= above every version ${PUBLISHED} publishes for this asset, ` +
    'and remember the cascade -- whatever file holds this reference is itself referenced ' +
    'with a ?v= and must go up too.');
}

if (failed) {
  console.error('\n  refused\n');
  process.exit(1);
}

console.log('  \u2713 counts match between the two sides');
console.log(`  \u2713 all ${verdict.differing.length} differing refs are forward bumps`);
console.log('  \u2713 no claimed value equals a value the published tip already serves');
console.log('\n  approved\n');
