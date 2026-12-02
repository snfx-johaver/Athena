// tests/asset-version-collision.js
//
// Unit-exercises the rule engine in scripts/asset-version-collision-guard.js
// against synthetic fixtures, including the exact live failure it exists to
// reject. No network, no remote refs, no repository state -- so this runs in
// test:unit and proves the ENGINE works, while the script itself runs as a
// pre-merge check where it can read the published tip.
//
// WHY THE SPLIT. The catching clause needs one fact a unit test cannot have:
// what main currently PUBLISHES. It cannot come from the merge base -- the
// end-to-end reproduction of this defect has merge-base(tip, branch) resolving
// to a commit BEFORE the colliding merge, which is precisely why
// tests/static-asset-versioning.js passes on a branch that is about to ship a
// dead cache key. So the fact-gathering lives in the script and the judgement
// lives in a pure function, and this file exercises the judgement.
//
// WHAT IS BEING ASSERTED, restated because the wording matters:
//
//     the catching clause is "NO CLAIMED VALUE EQUALS A PUBLISHED VALUE",
//     NOT "my reference changed".
//
// Those differ exactly where it counts. When a bump evaporates in a same-number
// merge, the reference did NOT change -- so a detector keyed on "my reference
// changed" is false precisely when the defect is present. The clause keyed on
// "already published" is true precisely then. There is a MUST-FAIL below for a
// collision in which NOTHING changed between the two sides, which is the case
// the wrong clause cannot see at all.
//
// Run: node tests/asset-version-collision.js
'use strict';

const path = require('path');
const {
  collisionVerdict, versionsByTarget, resolveRef, VacuousGuard,
} = require('../scripts/asset-version-collision-guard.js');

let pass = 0, fail = 0;
function ok(cond, name, detail) {
  if (cond) { pass++; console.log(`  \u2713 ${name}`); }
  else { fail++; console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`); }
}

function threw(fn) {
  try { fn(); return null; } catch (e) { return e; }
}

// A reference site. `key` is identity that survives a version change -- which is
// the whole point, since the version is the thing being compared.
function ref(from, spec, version, occurrence) {
  const target = resolveRef(from, spec);
  return { key: `${from}|${spec}#${occurrence || 0}`, from, spec, version, target };
}

const IDX = 'public/index.html';
const APP = '/js/app.js';
const CSS = '/css/style.css';

console.log('\n?v= collision against the published tip -- rule engine\n' + '\u2500'.repeat(58));

// ---------------------------------------------------------------------------
// FLOOR 1 -- zero refs on either side is a BROKEN INSTRUMENT, and throws.
//
// It throws rather than returning ok:false because those are different claims.
// "This branch is bad" and "I could not measure this branch" must not share an
// exit path, or a wrong grep pattern reads as a verdict about the code.
// ---------------------------------------------------------------------------
{
  const e1 = threw(() => collisionVerdict({ published: [], claimed: [ref(IDX, APP, 50)], changed: [] }));
  ok(e1 instanceof VacuousGuard, 'FLOOR 1: zero PUBLISHED refs throws rather than returning a verdict',
    e1 ? `threw ${e1.constructor.name}` : 'did not throw');
  ok(e1 && /ZERO/.test(e1.message) && /published/.test(e1.message),
    'FLOOR 1: the throw names which side parsed nothing', e1 && e1.message);

  const e2 = threw(() => collisionVerdict({ published: [ref(IDX, APP, 50)], claimed: [], changed: [] }));
  ok(e2 instanceof VacuousGuard, 'FLOOR 1: zero CLAIMED refs throws rather than returning a verdict',
    e2 ? `threw ${e2.constructor.name}` : 'did not throw');
  ok(e2 && /claimed/.test(e2.message), 'FLOOR 1: the throw names the claimed side too', e2 && e2.message);

  const e3 = threw(() => collisionVerdict({ published: [], claimed: [], changed: [] }));
  ok(e3 instanceof VacuousGuard, 'FLOOR 1: both sides empty throws -- the worst case, not the quietest');

  // CONTROL. A floor that throws on everything would satisfy the three above
  // while making the guard useless. Prove a populated pair does NOT throw.
  const e4 = threw(() => collisionVerdict({
    published: [ref(IDX, APP, 50)], claimed: [ref(IDX, APP, 50)], changed: [],
  }));
  ok(e4 === null, 'CONTROL: a populated pair does NOT throw -- floor 1 is a floor, not a wall',
    e4 && e4.message);
}

// ---------------------------------------------------------------------------
// FLOOR 2 -- the two sides must be COMPARABLE.
//
// This used to be "the ref counts must MATCH", justified by the claim that
// floors 3 and 4 are arithmetic over a pairing and a pairing between sides of
// different sizes is undefined. That claim was never true of this engine --
// floor 3 skips any key missing from the other side, so it is scoped to the
// INTERSECTION, and floor 5 never consults the pairing at all. What parity
// actually bought is the other half of its comment: it caught a PARTIAL PARSE,
// which floor 1 cannot see because floor 1 only asks for "more than zero".
//
// It bought that by accident, and charged for it by refusing every branch that
// added a new versioned asset -- an ordinary thing to do, and permanently red
// through no fault of the branch. A guard that is unavoidably red for a routine
// action gets ignored, and an ignored guard protects nothing.
//
// So parity is replaced by three checks that buy the same guarantee on purpose:
// 2A key density (throws), 2B authorship evidence (refuses), 2C removals need
// target evidence. countsMatch is still REPORTED -- the runner prints both totals -- it
// is simply no longer a term in the verdict.
// ---------------------------------------------------------------------------
{
  // A reference site whose key wrongly carries the version, which is the exact
  // shape that collapses `differing` to empty while the counts still match.
  function versionedKey(from, spec, version) {
    const target = resolveRef(from, spec);
    return { key: `${from}|${spec}#0#${version}`, from, spec, version, target };
  }

  // -- 2A: KEY DENSITY ------------------------------------------------------

  const n1 = threw(() => collisionVerdict({
    published: [versionedKey(IDX, APP, 50)],
    claimed: [versionedKey(IDX, APP, 51)],
    changed: ['public/js/app.js'],
    addedEvidence: [`${IDX}|${APP}`],
  }));
  ok(n1 instanceof VacuousGuard,
    'N1 FLOOR 2A: a key carrying the version THROWS -- the remove-one-add-one collapse ' +
    'cannot be reached',
    n1 ? `threw ${n1.constructor.name}: ${n1.message}` : 'did not throw');
  ok(n1 && /file\|spec#occurrence/.test(n1.message),
    'N1 FLOOR 2A: the throw names the identity the key was supposed to have', n1 && n1.message);

  const n2 = threw(() => collisionVerdict({
    published: [ref(IDX, APP, 50, 0), ref(IDX, APP, 50, 2)],
    claimed: [ref(IDX, APP, 51, 0), ref(IDX, APP, 51, 2)],
    changed: ['public/js/app.js'],
  }));
  ok(n2 instanceof VacuousGuard,
    'N2 FLOOR 2A: occurrence indices with a gap (0, 2) throw rather than being paired on',
    n2 ? n2.message : 'did not throw');

  // CONTROL. A floor that throws on everything satisfies N1 and N2 while making
  // the guard a wall, which looks identical to a working guard from a distance.
  // Unequal counts with DENSE keys is precisely the shape this whole change
  // exists to admit, so it must not throw.
  const n3 = threw(() => collisionVerdict({
    published: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    claimed: [ref(IDX, APP, 52), ref(IDX, CSS, 25), ref('public/js/app.js', '/js/galaxy3d.js', 1)],
    changed: ['public/js/app.js', 'public/js/galaxy3d.js'],
    addedEvidence: ['public/js/app.js|/js/galaxy3d.js'],
  }));
  ok(n3 === null,
    'N3 CONTROL: dense keys with UNEQUAL counts do NOT throw -- 2A is a floor, not a wall',
    n3 && n3.message);

  // -- 2B: AUTHORSHIP EVIDENCE ----------------------------------------------

  const n4 = collisionVerdict({
    published: [ref(IDX, APP, 51)],
    claimed: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    changed: [],
    addedEvidence: [],
  });
  ok(n4.ok === false && n4.unexplainedAdded.length === 1,
    'N4 FLOOR 2B: an added reference with NO line adding it in the diff is refused',
    JSON.stringify(n4.unexplainedAdded));
  ok(/style\.css/.test(n4.unexplainedAdded[0] || ''),
    'N4 FLOOR 2B: the unexplained site is named, not just counted',
    JSON.stringify(n4.unexplainedAdded));

  const n5 = collisionVerdict({
    published: [ref(IDX, APP, 51)],
    claimed: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    changed: [],
    addedEvidence: ['public/js/app.js|/js/galaxy3d.js'],
  });
  ok(n5.ok === false && n5.addedAdmissible === false,
    'N5 FLOOR 2B: evidence for a DIFFERENT reference site does not admit this one -- ' +
    'the evidence is matched per site, not merely counted as non-empty',
    JSON.stringify(n5.unexplainedAdded));

  // -- 2C: REMOVALS ---------------------------------------------------------

  const n6 = collisionVerdict({
    published: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    claimed: [ref(IDX, APP, 51)],
    changed: [],
  });
  ok(n6.ok === false && n6.removed.length === 1 && /style\.css/.test(n6.removed[0]),
    'N6 FLOOR 2C: a removed reference is refused, and the site is named',
    JSON.stringify(n6.removed));
  ok(n6.addedAdmissible === true && n6.backward.length === 0 && n6.collisions.length === 0,
    'N6 FLOOR 2C: ...and the refusal comes from the removal ALONE, with every other ' +
    'clause clean -- so this check cannot be passing for the wrong reason');

  // -- the legitimate addition, which is the whole point ---------------------

  const n7 = collisionVerdict({
    published: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    claimed: [ref(IDX, APP, 52), ref(IDX, CSS, 25), ref('public/js/app.js', '/js/galaxy3d.js', 1)],
    changed: ['public/js/app.js', 'public/js/galaxy3d.js'],
    addedEvidence: ['public/js/app.js|/js/galaxy3d.js'],
  });
  ok(n7.ok === true,
    'N7: a genuinely new asset with a new reference and a diff line introducing it PASSES',
    JSON.stringify({ added: n7.added, unexplained: n7.unexplainedAdded, coll: n7.collisions }));
  ok(n7.countsMatch === false && n7.added.length === 1,
    'N7: ...with the counts still UNEQUAL and still reported -- parity is measured, not obeyed');
  ok(n7.differing.length === 1 && n7.forward.length === 1 && n7.differing[0].target === 'public/js/app.js',
    'N7: ...and floors 3 and 4 were EVALUATED rather than skipped -- the app.js bump is ' +
    'still measured, which is what the old refusal never got to do',
    JSON.stringify(n7.differing));

  // -- an addition is exempt from NOTHING ------------------------------------

  const n8 = collisionVerdict({
    published: [ref(IDX, APP, 51)],
    claimed: [ref(IDX, APP, 51), ref('public/apps/tubeqr/index.html', APP, 51)],
    changed: ['public/js/app.js'],
    addedEvidence: ['public/apps/tubeqr/index.html|/js/app.js'],
  });
  ok(n8.ok === false,
    'N8 MUST-FAIL: an ADDED reference claiming a version the tip already publishes for a ' +
    'changed asset is refused');
  ok(n8.addedAdmissible === true,
    'N8 MUST-FAIL: ...and it was ADMITTED by 2B first, so the refusal is floor 5 convicting ' +
    'an added reference -- exactly what the old floor-2 message promised and never delivered');
  ok(n8.collisions.some(c => c.from === 'public/apps/tubeqr/index.html'),
    'N8 MUST-FAIL: ...and the added reference itself is named in the collision',
    JSON.stringify(n8.collisions));

  // -- the trap: remove one site, add a different one -------------------------
  //
  // Counts match, so parity never saw this either. `differing` collapses to
  // empty, so floors 3 and 4 measure nothing. The only thing standing between
  // this and an unsafe removal is 2C's target evidence.

  const n9 = collisionVerdict({
    published: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    claimed: [ref(IDX, APP, 51), ref('public/apps/tubeqr/index.html', CSS, 25)],
    changed: [],
    addedEvidence: ['public/apps/tubeqr/index.html|/css/style.css'],
  });
  ok(n9.countsMatch === true && n9.differing.length === 0,
    'N9: the remove-one-add-one shape does collapse -- counts match and NOTHING differs, ' +
    'so floors 3 and 4 measure nothing here',
    JSON.stringify({ counts: n9.countsMatch, differing: n9.differing }));
  ok(n9.ok === true && n9.removed.length === 1 && n9.strandedRemovals.length === 0,
    'N9: a moved reference is admitted because the target remains referenced',
    JSON.stringify({ removed: n9.removed, added: n9.added }));

  const removal = {
    published: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    claimed: [ref(IDX, APP, 51)], changed: ['public/css/style.css'],
  };
  const deleted = collisionVerdict({ ...removal, deleted: ['public/css/style.css'] });
  ok(deleted.ok && deleted.removed.length === 1 && deleted.strandedRemovals.length === 0,
    'FLOOR 2C: deleting the exact target admits removal of its final reference');
  const wrongDeletion = collisionVerdict({ ...removal, deleted: ['public/css/other.css'] });
  ok(!wrongDeletion.ok && wrongDeletion.strandedRemovals.length === 1,
    'FLOOR 2C MUST-FAIL: deleting another file cannot authorize a stranded target');
  const changedNotDeleted = collisionVerdict(removal);
  ok(!changedNotDeleted.ok && changedNotDeleted.strandedRemovals.length === 1,
    'FLOOR 2C MUST-FAIL: changing the target without deleting it does not admit removal');
  const movedCollision = collisionVerdict({ published: [
    ref(IDX, APP, 51), ref(IDX, CSS, 25),
  ], claimed: [ref(IDX, APP, 51), ref('public/apps/tubeqr/index.html', CSS, 25)],
  changed: ['public/css/style.css'], addedEvidence: ['public/apps/tubeqr/index.html|/css/style.css'] });
  ok(!movedCollision.ok && movedCollision.collisions.length === 1,
    'FLOOR 2C: a moved reference still faces the cache-key collision check');

  // -- the original defect, unchanged ----------------------------------------

  const n10 = collisionVerdict({
    published: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    claimed: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    changed: ['public/js/app.js'],
  });
  ok(n10.ok === false && n10.collisions.length === 1 && n10.differing.length === 0,
    'N10 CONTROL: the evaporated bump is refused exactly as before -- nothing in floor 2 ' +
    'moved the catching clause',
    JSON.stringify(n10.collisions));

  // CONTROL. Equal counts must still be REPORTED as matching. The field is no
  // longer a verdict term, and a field nobody checks rots.
  const parity = collisionVerdict({
    published: [ref(IDX, APP, 50), ref(IDX, CSS, 25)],
    claimed: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    changed: ['public/js/app.js'],
  });
  ok(parity.countsMatch === true, 'CONTROL: equal counts are still reported as matching');
  ok(parity.ok === true,
    'CONTROL: the ordinary bump -- equal counts, one forward difference, no collision -- ' +
    'is still approved');
}

// ---------------------------------------------------------------------------
// FLOOR 3 -- exactly N refs differ, and the classification of them is
// EXHAUSTIVE. A partition that silently drops a difference would let a
// backward or colliding ref through while the printed count still looked right.
// ---------------------------------------------------------------------------
{
  const v = collisionVerdict({
    published: [ref(IDX, APP, 50), ref(IDX, CSS, 25)],
    claimed: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    changed: ['public/js/app.js'],
  });
  ok(v.differing.length === 1, 'FLOOR 3: exactly one ref differs when exactly one was bumped',
    JSON.stringify(v.differing));
  ok(v.differing[0].target === 'public/js/app.js' && v.differing[0].published === 50 && v.differing[0].claimed === 51,
    'FLOOR 3: the difference carries both values, so "differs" is inspectable rather than asserted');

  const two = collisionVerdict({
    published: [ref(IDX, APP, 50), ref(IDX, CSS, 25)],
    claimed: [ref(IDX, APP, 51), ref(IDX, CSS, 26)],
    changed: ['public/js/app.js', 'public/css/style.css'],
  });
  ok(two.differing.length === 2, 'FLOOR 3: exactly two differ when two were bumped');

  const none = collisionVerdict({
    published: [ref(IDX, APP, 50)], claimed: [ref(IDX, APP, 50)], changed: [],
  });
  ok(none.differing.length === 0, 'FLOOR 3: exactly zero differ when nothing was bumped');

  // Exhaustiveness. Every difference must land in forward or backward, never
  // neither and never both.
  for (const [label, verdict] of [['one bump', v], ['two bumps', two], ['no bumps', none]]) {
    ok(verdict.forward.length + verdict.backward.length === verdict.differing.length,
      `FLOOR 3: the forward/backward partition is exhaustive (${label})`,
      `${verdict.forward.length} + ${verdict.backward.length} != ${verdict.differing.length}`);
  }
}

// ---------------------------------------------------------------------------
// FLOOR 4 -- every difference must be a FORWARD bump.
// ---------------------------------------------------------------------------
{
  const back = collisionVerdict({
    published: [ref(IDX, APP, 51)],
    claimed: [ref(IDX, APP, 50)],
    changed: ['public/js/app.js'],
  });
  ok(back.backward.length === 1 && back.ok === false,
    'FLOOR 4: a version that goes DOWN against the published tip is refused');
  ok(back.forward.length === 0, 'FLOOR 4: a backward difference is not miscounted as forward');

  const fwd = collisionVerdict({
    published: [ref(IDX, APP, 50)],
    claimed: [ref(IDX, APP, 51)],
    changed: ['public/js/app.js'],
  });
  ok(fwd.forward.length === 1 && fwd.backward.length === 0 && fwd.ok === true,
    'CONTROL: a forward bump past the published value IS accepted -- the rule can return ok');
}

// ---------------------------------------------------------------------------
// FLOOR 5 -- THE CATCHING CLAUSE.
//
// No claimed value may equal a value the tip already publishes for an asset
// whose content this branch changed.
// ---------------------------------------------------------------------------
{
  // THE LIVE FAILURE, exactly. Two branches picked 51. The first merged, so the
  // tip publishes app.js?v=51 for ITS bytes. The second branch merges cleanly --
  // the ?v= hunk was already satisfied -- and ships DIFFERENT bytes under 51.
  //
  // Note what the two sides look like: the reference is IDENTICAL on both, so
  // `differing` is EMPTY. A detector keyed on "my reference changed" sees
  // nothing here. This is the assertion that separates the two clauses.
  const evaporated = collisionVerdict({
    published: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    claimed: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    changed: ['public/js/app.js'],
  });
  ok(evaporated.ok === false, 'FLOOR 5: the evaporated bump is REFUSED');
  ok(evaporated.collisions.length === 1 && evaporated.collisions[0].target === 'public/js/app.js',
    'FLOOR 5: the collision names the asset whose cache key is already in service',
    JSON.stringify(evaporated.collisions));
  ok(evaporated.differing.length === 0,
    'FLOOR 5: ...and it is caught even though NOTHING differs between the two sides -- ' +
    'which is why the clause is "already published", not "my reference changed"');

  // THE SIBLING OUTCOME FROM THE SAME REBASE, which must stay clean. style.css
  // survived at 25 in the real incident because nothing changed it. An
  // unchanged asset keeping its number is the normal case, not a collision.
  ok(evaporated.collisions.every(c => c.target !== 'public/css/style.css'),
    'FLOOR 5: the UNCHANGED asset at the same version is NOT flagged -- ' +
    'one commit, two outcomes, and only one of them is a defect');

  // Changed asset, version raised past everything published: clean.
  const clean = collisionVerdict({
    published: [ref(IDX, APP, 51)],
    claimed: [ref(IDX, APP, 52)],
    changed: ['public/js/app.js'],
  });
  ok(clean.ok === true && clean.collisions.length === 0,
    'CONTROL: a changed asset bumped ABOVE every published value is clean');

  // A value the tip publishes ELSEWHERE for the same asset. Two pages can
  // reference one asset, and reusing either of their live numbers is a
  // collision even if the site being edited used a different one.
  const elsewhere = collisionVerdict({
    published: [ref(IDX, APP, 51), ref('public/apps/tubeqr/index.html', APP, 52)],
    claimed: [ref(IDX, APP, 52), ref('public/apps/tubeqr/index.html', APP, 52)],
    changed: ['public/js/app.js'],
  });
  ok(elsewhere.ok === false && elsewhere.collisions.length >= 1,
    'FLOOR 5: reusing a number the tip publishes for the same asset on ANOTHER page is a collision',
    JSON.stringify(elsewhere.collisions));

  // The forward check alone would have approved that: 51 -> 52 goes up.
  ok(elsewhere.backward.length === 0 && elsewhere.forward.length === 1,
    'FLOOR 5: ...and the forward check ALONE would have approved it, so floor 4 does not subsume floor 5');

  // An UNCHANGED asset whose number happens to match is not a collision: that
  // is every unmodified reference in the repository.
  const untouched = collisionVerdict({
    published: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    claimed: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    changed: [],
  });
  ok(untouched.ok === true && untouched.collisions.length === 0,
    'CONTROL: with nothing changed under public/, matching versions are the normal case');

  // POSITION INDEPENDENCE. Every fixture above happens to put the colliding
  // asset FIRST, which lets an engine that looks up the published versions of
  // `claimed[0]` instead of `c.target` pass all of them. The real index.html
  // references style.css at line 49 and app.js at line 694, so the asset that
  // collides is routinely not the first one seen. Same collision, second
  // position, and the first asset deliberately has a DISJOINT version set.
  const secondPosition = collisionVerdict({
    published: [ref(IDX, CSS, 25), ref(IDX, APP, 51)],
    claimed: [ref(IDX, CSS, 25), ref(IDX, APP, 51)],
    changed: ['public/js/app.js'],
  });
  ok(secondPosition.ok === false && secondPosition.collisions.length === 1
     && secondPosition.collisions[0].target === 'public/js/app.js',
    'FLOOR 5: the collision is found when the colliding asset is not the first reference',
    JSON.stringify(secondPosition.collisions));

  // A branch that changes an asset NOBODY references with ?v= has nothing to
  // collide with. Reachability is tests/static-asset-versioning.js's job.
  const unreferenced = collisionVerdict({
    published: [ref(IDX, APP, 51)],
    claimed: [ref(IDX, APP, 51)],
    changed: ['public/robots.txt'],
  });
  ok(unreferenced.ok === true,
    'CONTROL: changing an asset that carries no ?v= reference is not a collision here');
}

// ---------------------------------------------------------------------------
// REFERENCE IDENTITY, against the real tree.
//
// Everything above builds its fixtures by hand, so it never exercises the
// parser that assigns a reference site its identity -- and that identity is
// load-bearing for floors 2, 3 and 4. If the VERSION ever becomes part of the
// key, a bump stops looking like a changed site and starts looking like one
// site removed and a different one added: `differing` collapses to empty, the
// counts still match, and floors 3 and 4 measure nothing while staying green.
//
// This reads HEAD, which is always resolvable with no network and no remote
// ref, so it belongs in test:unit. It is about the SHAPE of the key, not about
// any particular revision's contents.
// ---------------------------------------------------------------------------
{
  const { collectRefs } = require('../scripts/asset-version-collision-guard.js');
  const got = collectRefs('HEAD');
  ok(got.ok === true, 'the reference scan at HEAD completed', got.error);

  const refs = got.ok ? got.refs : [];
  // The same non-vacuity floor the engine enforces: a scan that found nothing
  // would satisfy every `every()` below by having nothing to quantify over.
  ok(refs.length > 10,
    `the scan found a meaningful number of versioned references (${refs.length})`,
    'too few references parsed -- the pattern is probably broken, which would make ' +
    'every assertion below vacuously true');

  ok(new Set(refs.map(r => r.key)).size === refs.length,
    'every reference site has a distinct key, so two sites cannot mask each other',
    `${refs.length} refs, ${new Set(refs.map(r => r.key)).size} distinct keys`);

  ok(refs.every(r => /^[^|]+\|[^#]+#\d+$/.test(r.key)),
    'a key is exactly `file|spec#occurrence` -- the version is NOT part of it',
    JSON.stringify(refs.filter(r => !/^[^|]+\|[^#]+#\d+$/.test(r.key)).slice(0, 3)));

  // The decisive check. The trailing number is an OCCURRENCE INDEX, so within
  // each (file, spec) group it must run 0, 1, 2... If the version leaked into
  // the key, these would be version numbers instead and would not start at 0.
  const groups = new Map();
  for (const r of refs) {
    const base = `${r.from}|${r.spec}`;
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push(Number(r.key.slice(r.key.lastIndexOf('#') + 1)));
  }
  const badGroups = [];
  for (const [base, idxs] of groups) {
    const sorted = idxs.slice().sort((a, b) => a - b);
    if (sorted.some((n, i) => n !== i)) badGroups.push(`${base} -> ${JSON.stringify(sorted)}`);
  }
  ok(badGroups.length === 0,
    'the trailing number is a consecutive occurrence index, not the version',
    badGroups.slice(0, 3).join('; '));

  ok(refs.every(r => Number.isInteger(r.version) && r.version >= 0),
    'every parsed reference carries a numeric version separate from its key');
}

// ---------------------------------------------------------------------------
// supporting machinery
// ---------------------------------------------------------------------------
{
  ok(resolveRef('public/index.html', '/js/app.js') === 'public/js/app.js',
    'a web-root-absolute reference resolves under public/');
  ok(resolveRef('public/js/frost/Frost.js', './VoiceController.js') === 'public/js/frost/VoiceController.js',
    'a relative reference resolves against the file holding it');
  ok(resolveRef('public/apps/tubeqr/index.html', '/css/style.css') === 'public/css/style.css',
    'a nested page still resolves the web root to public/');

  const m = versionsByTarget([ref(IDX, APP, 50), ref('public/apps/tubeqr/index.html', APP, 52)]);
  ok(m.get('public/js/app.js').size === 2,
    'versionsByTarget collects EVERY version in service for an asset, not just the last one');
}

{
  const fs = require('node:fs');
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const { deletedTargets } = require('../scripts/asset-version-collision-guard.js');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-deleted-assets-'));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  try {
    git('init', '--quiet');
    git('config', 'user.name', 'Fixture');
    git('config', 'user.email', 'fixture@example.test');
    fs.mkdirSync(path.join(cwd, 'public'));
    fs.writeFileSync(path.join(cwd, 'public', 'removed.js'), 'retired asset');
    fs.writeFileSync(path.join(cwd, 'public', 'renamed.js'), 'renamed asset');
    fs.writeFileSync(path.join(cwd, 'public', 'retained.js'), 'retained asset');
    git('add', '.');
    git('commit', '--quiet', '-m', 'fixture');
    const published = git('rev-parse', 'HEAD');
    fs.unlinkSync(path.join(cwd, 'public', 'removed.js'));
    fs.renameSync(path.join(cwd, 'public', 'renamed.js'), path.join(cwd, 'public', 'replacement.js'));
    git('add', '-A');
    git('commit', '--quiet', '-m', 'remove and rename assets');
    const result = deletedTargets(published, 'HEAD', cwd);
    ok(result.ok && JSON.stringify(result.targets) === JSON.stringify(['public/removed.js', 'public/renamed.js']),
      'Git deletion evidence includes deleted and renamed-away targets, but not retained files',
      JSON.stringify(result));
    const invalid = deletedTargets('missing-fixture-ref', 'HEAD', cwd);
    ok(!invalid.ok && Boolean(invalid.error),
      'Git deletion evidence fails explicitly for an invalid revision instead of reporting an empty success');
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
