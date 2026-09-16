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
// FLOOR 2 -- the counts must match between the two sides.
// ---------------------------------------------------------------------------
{
  const v = collisionVerdict({
    published: [ref(IDX, APP, 50), ref(IDX, CSS, 25)],
    claimed: [ref(IDX, APP, 51)],
    changed: [],
  });
  ok(v.countsMatch === false && v.ok === false,
    'FLOOR 2: a claimed side with fewer refs than published is refused, not measured');
  ok(v.removed.length === 1 && /style\.css/.test(v.removed[0]),
    'FLOOR 2: the missing reference site is named, not just counted', JSON.stringify(v.removed));

  const w = collisionVerdict({
    published: [ref(IDX, APP, 50)],
    claimed: [ref(IDX, APP, 51), ref(IDX, CSS, 1)],
    changed: [],
  });
  ok(w.countsMatch === false && w.added.length === 1,
    'FLOOR 2: an added reference site is named too', JSON.stringify(w.added));

  // CONTROL. Equal counts must not be reported as a mismatch, or floor 2 would
  // fail every branch and the rest of the engine would never be reached.
  const x = collisionVerdict({
    published: [ref(IDX, APP, 50), ref(IDX, CSS, 25)],
    claimed: [ref(IDX, APP, 51), ref(IDX, CSS, 25)],
    changed: ['public/js/app.js'],
  });
  ok(x.countsMatch === true, 'CONTROL: equal counts are reported as matching');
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

console.log(`\npassed ${pass}   failed ${fail}\n`);
process.exit(fail ? 1 : 0);
