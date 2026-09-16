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
//   2. The two sides must be COMPARABLE, in three separate senses -- 2A, 2B and
//      2C below. This used to be a single check, "the ref counts must MATCH",
//      and the reason it was replaced is recorded in the next section because
//      the replacement is the delicate part of this file.
//   3. EXACTLY N refs differ, and the classification of those N is exhaustive.
//   4. Every difference is a FORWARD bump.
//   5. NO CLAIMED VALUE EQUALS A PUBLISHED VALUE, for any asset whose content
//      this branch changed.
//
// ---------------------------------------------------------------------------
// WHY FLOOR 2 IS NO LONGER "THE COUNTS MUST MATCH"
// ---------------------------------------------------------------------------
// Count parity refused EVERY branch that added a new versioned asset, which is
// an ordinary and correct thing for a branch to do. A guard that is unavoidably
// red for a routine action trains everyone to ignore it, and an ignored guard
// protects nothing. That is a worse outcome than the defect it was built for.
//
// The justification parity carried for years -- "floors 3 and 4 are arithmetic
// over a pairing of the two sides, and a pairing between sides of different
// sizes is undefined" -- WAS NOT TRUE OF THIS CODE. Floor 3 already skips any
// key missing from the other side (`if (!p) continue;`), so it is computed over
// the INTERSECTION and is well defined at any two sizes. Floor 5 never consults
// the pairing at all: it iterates every claimed ref and looks the published
// versions up by ASSET, not by reference site. Deleting parity outright would
// not have made any of floors 3, 4 or 5 undefined.
//
// What parity actually bought is the OTHER half of its old comment, and that
// half is real:
//
//     it also catches the case where one side's parse partially failed, which
//     floor 1 cannot see because it only asks for "more than zero".
//
// Floor 1 asks `> 0`. A grep that returned 54 of 55 references passes it and
// silently shrinks the published version index -- which is the exact input
// floor 5 convicts on. A partial parse on the published side is therefore a
// FALSE GREEN generator for the catching clause, and parity was the only thing
// standing in front of it. So parity is not relaxed here; it is replaced by two
// checks that discriminate a broken parse from an authored addition, which
// parity only ever did by accident and at the cost of failing every addition.
//
//   2A. KEY DENSITY -- throws. Within each (file, spec) group the occurrence
//       indices must be exactly 0..n-1 and every key must be literally
//       `file|spec#index`. The identity scheme's whole guarantee is that THE
//       VERSION IS NOT PART OF THE KEY: if it ever leaks in, every bump
//       presents as one site removed and a different one added, `differing`
//       collapses to empty, and floors 3 and 4 measure nothing while staying
//       green. Parity used to make that shape visible as a side effect. 2A
//       names it instead, and throws rather than failing, because keys that are
//       not occurrence indices mean the instrument is broken, not the branch.
//   2B. AUTHORSHIP EVIDENCE -- refuses. Every ADDED reference site must be
//       textually introduced by this branch's diff. A branch that really adds
//       `app.js -> /js/galaxy3d.js?v=1` has a `+` line that says so; a grep
//       that dropped a reference manufactures an "added" site that appears in
//       no hunk at all. This is the mechanism the old error text only gestured
//       at: "say so in the pull request" has no reader, "say so in the diff" is
//       checkable.
//   2C. REMOVALS ARE STILL REFUSED. A removal can strand a still-shipped asset
//       and NOTHING in this repository fails that today:
//       tests/dead-asset-removal.js locks a hard-coded list of eight files that
//       were already deleted, plus a public/ui/*.js global-usage rule;
//       tests/static-asset-versioning.js runs a real reachability walk but only
//       PRINTS A NOTE for an asset that has become unreachable, deliberately,
//       because it errs toward demanding a version rather than toward failing
//       an unreferenced file. Until a removal can be validated, refusing it is
//       the honest answer. A narrower fix that is sound beats a complete one
//       that is not.
//
// An added reference is EXEMPT FROM NOTHING. It still faces floors 3, 4 and 5
// unchanged -- and floor 5 already scanned added refs today, it simply never
// got there because parity short-circuited the verdict first.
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

// FLOOR 2B's fact. Returns the set of `file|spec` bases for which this diff
// contains an ADDED line carrying a ?v= reference -- direct textual evidence
// that the reference site was authored rather than manufactured by a parse that
// dropped a hit on the other side.
//
// WHAT "ADDED" MEANS HERE, because the word is doing more work than it looks.
// This is a TWO-DOT diff, `git diff PUBLISHED CLAIMED`, so it reports the net
// difference between the two TIPS -- not what this branch committed. If main
// removed a reference that a stale branch still carries, that reference appears
// as a `+` line here and 2B will find "evidence" for a site the branch never
// authored.
//
// That is a definition, not a defect, and the reason is that the verdict is
// computed on exactly the same frame of reference: `added` is "present on the
// claimed side and absent from the published tip", derived from the same two
// revisions. Evidence and verdict therefore agree by construction, which is the
// property that matters -- a mismatch between the two frames is what would
// admit an unexplained site. Read `added` as "present here and not at the tip",
// never as "authored by this branch". And note the admission buys nothing on
// its own: floors 3, 4 and 5 still apply to every added reference, and a stale
// branch of that shape is already convicted by floor 4, which refuses a
// branch that has not been rebased onto the tip it is compared against.
function addedRefEvidence(published, claimed, cwd) {
  const run = git(['diff', '-U0', '--no-color', published, claimed, '--', ...REF_PATHSPEC], cwd);
  if (!run.ok) return { ok: false, error: run.stderr.trim() || `git diff exited ${run.status}` };
  const bases = new Set();
  const scan = new RegExp(REF_PATTERN, 'g');
  let file = null;
  for (const line of run.stdout.split(/\r?\n/)) {
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim();
      file = p === '/dev/null' ? null : p.replace(/^b\//, '');
      continue;
    }
    // `--- ` and `+++ ` are headers, not content. The `+++` case is consumed
    // above; this keeps a `---` header from being read as a removed line and,
    // more importantly, keeps `+++` out of the `+` branch below.
    if (!file || !line.startsWith('+') || line.startsWith('+++')) continue;
    if (!REF_EXTENSIONS.test(file)) continue;
    scan.lastIndex = 0;
    let m;
    while ((m = scan.exec(line)) !== null) {
      const hit = REF_RE.exec(m[0]);
      if (hit) bases.add(`${file}|${hit[1]}`);
    }
  }
  return { ok: true, bases: Array.from(bases) };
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

// FLOOR 2A. Within each (file, spec) group the occurrence indices must be
// exactly 0..n-1, and every key must be literally `file|spec#index`.
//
// This is the invariant the whole identity scheme rests on: THE VERSION IS NOT
// PART OF THE KEY. If it ever leaks in, a bump stops looking like a changed
// site and starts looking like one site removed and a different one added --
// `differing` collapses to empty, and floors 3 and 4 measure nothing at all
// while reporting a clean partition. Count parity used to make that shape
// visible as a side effect of its arithmetic; nothing else did.
//
// It THROWS for floor 1's reason. Keys that are not occurrence indices mean the
// instrument is broken, not that the branch is bad, and those two claims must
// never share an exit path.
function assertKeyDensity(refs, side) {
  const groups = new Map();
  for (const r of refs) {
    const base = `${r.from}|${r.spec}`;
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push(r);
  }
  for (const [base, group] of groups) {
    const indices = [];
    for (const r of group) {
      const prefix = `${base}#`;
      const suffix = typeof r.key === 'string' && r.key.startsWith(prefix)
        ? r.key.slice(prefix.length) : null;
      if (suffix === null || !/^\d+$/.test(suffix)) {
        throw new VacuousGuard(
          `the ${side} side carries a reference key that is not \`file|spec#occurrence\`: ` +
          `${JSON.stringify(r.key)} for ${base}. A reference site's identity MUST survive a ` +
          'version change -- if the version is part of the key, every bump presents as one ' +
          'site removed and a different one added, the difference set collapses to empty, and ' +
          'floors 3 and 4 measure nothing while staying green. Refusing to certify.');
      }
      indices.push(Number(suffix));
    }
    indices.sort((a, b) => a - b);
    if (indices.some((n, i) => n !== i)) {
      throw new VacuousGuard(
        `the ${side} side's occurrence indices for ${base} are ${JSON.stringify(indices)}, ` +
        'which is not a dense 0..n-1 run. The trailing number is an OCCURRENCE INDEX, and a ' +
        'gap in it means the keys are not what this engine pairs on -- so the pairing, and ' +
        'every count derived from it, is meaningless. Refusing to certify.');
    }
  }
}

/**
 * facts = { published: Ref[], claimed: Ref[], changed: string[], addedEvidence: string[] }
 * Throws VacuousGuard when the comparison cannot mean anything (floors 1 and 2A).
 */
function collisionVerdict(facts) {
  const published = (facts && facts.published) || [];
  const claimed = (facts && facts.claimed) || [];
  const changed = new Set((facts && facts.changed) || []);
  const evidence = new Set((facts && facts.addedEvidence) || []);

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

  // FLOOR 2A -- the keys must behave like occurrence indices on BOTH sides,
  // before anything is paired on them.
  assertKeyDensity(published, 'published');
  assertKeyDensity(claimed, 'claimed');

  const pubByKey = new Map(published.map(r => [r.key, r]));
  const clmByKey = new Map(claimed.map(r => [r.key, r]));

  // The two asymmetries between the sides. `added` means "present on the
  // claimed side and absent from the published tip" -- see addedRefEvidence for
  // why that is not the same as "authored by this branch", and why it does not
  // need to be.
  const addedRefs = claimed.filter(r => !pubByKey.has(r.key));
  const removedRefs = published.filter(r => !clmByKey.has(r.key));
  const added = addedRefs.map(r => r.key);
  const removed = removedRefs.map(r => r.key);
  const countsMatch = published.length === claimed.length;

  // FLOOR 2B -- every added reference site must be textually introduced by the
  // diff between the two revisions. This is what replaces count parity as the
  // partial-parse detector: a real addition has a `+` line carrying the
  // reference, while a grep that dropped a hit on the published side
  // manufactures an "added" site that appears in no hunk at all. Floor 1 cannot
  // see that, because it only asks for "more than zero".
  const unexplainedAdded = addedRefs
    .filter(r => !evidence.has(`${r.from}|${r.spec}`))
    .map(r => r.key);
  const addedAdmissible = unexplainedAdded.length === 0;

  // FLOOR 3 -- exactly the refs present on both sides with different versions,
  // enumerated rather than counted. Note this is already scoped to the
  // INTERSECTION and always was: a key missing from the other side is skipped,
  // so this clause is well defined at any two sizes and never depended on count
  // parity. The header explains why that mattered.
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
  //
  // This loop is keyed on the ASSET and iterates EVERY claimed reference,
  // including added ones. It never consults the pairing, which is why an
  // addition is exempt from nothing: an added reference claiming a version the
  // tip already publishes for a changed asset is convicted here, exactly as the
  // old floor-2 message promised and never delivered.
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

  const ok = addedAdmissible && removed.length === 0
    && backward.length === 0 && collisions.length === 0;
  return {
    ok,
    countsMatch, added, removed, unexplainedAdded, addedAdmissible,
    differing, forward, backward, collisions,
    publishedCount: published.length,
    claimedCount: claimed.length,
    changedCount: changed.size,
  };
}

module.exports = {
  collectRefs, changedTargets, addedRefEvidence, collisionVerdict, versionsByTarget,
  resolveRef, assertKeyDensity, VacuousGuard,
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

const evd = addedRefEvidence(PUBLISHED, CLAIMED);
if (!evd.ok) die(`could not read the diff between ${PUBLISHED} and ${CLAIMED}: ${evd.error}`);

let verdict;
try {
  verdict = collisionVerdict({
    published: pub.refs, claimed: clm.refs, changed: chg.targets, addedEvidence: evd.bases,
  });
} catch (e) {
  if (e instanceof VacuousGuard) die(`VACUOUS: ${e.message}`);
  throw e;
}

console.log(`  ${verdict.publishedCount} published refs, ${verdict.claimedCount} claimed refs, ` +
            `${verdict.changedCount} changed files under public/`);
console.log(`  ${verdict.differing.length} refs differ ` +
            `(${verdict.forward.length} forward, ${verdict.backward.length} backward)`);
console.log(`  ${verdict.added.length} added, ${verdict.removed.length} removed ` +
            `(counts ${verdict.countsMatch ? 'match' : 'differ'})\n`);

let failed = false;

for (const key of verdict.unexplainedAdded) {
  failed = true;
  console.error(`  \u2717 ${key} is present here and absent from ${PUBLISHED}, but NO line adding ` +
    'it appears in the diff between the two revisions');
  console.error('      A reference this branch really added has a `+` line that says so. A ' +
    `reference that appears only because the scan of ${PUBLISHED} dropped a hit does not -- and ` +
    'a partial parse silently shrinks the published version index, which is the exact input ' +
    'the collision clause below convicts on. Floor 1 cannot see that, because it only asks for ' +
    '"more than zero". So this is refused as an INSTRUMENT failure, not as a verdict about the ' +
    'branch: re-run with the remote freshly fetched, and check the reference grammar at the ' +
    'top of this file still matches how the reference is written.');
}

for (const key of verdict.removed) {
  failed = true;
  console.error(`  \u2717 ${key} exists at ${PUBLISHED} and is gone here -- removals are refused`);
  console.error('      Not because the pairing breaks -- floors 3 and 4 are scoped to the ' +
    'references present on BOTH sides and are well defined without this one. Because a removal ' +
    'can strand a still-shipped asset and NOTHING in this repository currently goes red for ' +
    'that: tests/dead-asset-removal.js locks a hard-coded list of files already deleted plus a ' +
    'public/ui/*.js rule, and tests/static-asset-versioning.js only PRINTS A NOTE when an asset ' +
    'becomes unreachable. Until a removal can be validated, refusing it is the honest answer. ' +
    'KNOWN FALSE POSITIVE -- a RENAME or a one-for-one REPLACEMENT has exactly this shape: ' +
    'one reference site removed, one added, counts unchanged. Such a change is legitimate and ' +
    'this check refuses it anyway. Be clear about what will and will not clear it: deleting ' +
    'the old asset does NOT, and there is deliberately NO override -- no env var, no trailer, ' +
    'no allowlist -- because an untested escape hatch is the same false-green family this ' +
    'guard exists to prevent. Today the only route is a human waiver. The rule that would ' +
    'admit a rename automatically is target existence, NOT authorship: a removal is admissible ' +
    'if the removed reference\'s target no longer exists in the claimed tree, or if at least ' +
    'one other claimed reference still points at it. Authorship cannot be the test -- the ' +
    'dangerous collapse this floor guards is authored by the branch too.');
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

console.log('  \u2713 every added reference is introduced by the diff, and none was removed');
console.log(`  \u2713 all ${verdict.differing.length} differing refs are forward bumps`);
console.log('  \u2713 no claimed value equals a value the published tip already serves');
console.log('\n  approved\n');
