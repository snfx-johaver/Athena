'use strict';

// Unit cover for the exclusion-corroboration logic in scripts/deploy-drift.js.
//
// WHY THIS IS A SEPARATE, PURE SUITE. The instrument these functions serve
// needs a docker daemon, and CI has none for the app (.github/workflows/ci.yml
// runs npm test, audit, migrations and the site/security suites -- no app
// container). A test that shelled out to `docker diff` would SKIP in CI, and a
// skipped check is indistinguishable from a passing one to anyone reading the
// summary. So the parsing and the verdict logic are pure functions and are
// tested here with fixed input; only the two lines that actually shell out are
// untested, and those are the lines that fail loudly when docker is absent.
//
// The property under test throughout is NON-VACUITY: that a clean verdict means
// "compared, and they matched" rather than "had nothing to compare".

const assert = require('assert');
const {
  parseDockerDiff,
  diffEntriesUnder,
  corroborateExcluded,
} = require('../scripts/deploy-drift.js');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    console.log(`  ✗ ${name}`);
    console.log(`      ${err && err.message ? err.message : err}`);
  }
}

// --- parseDockerDiff --------------------------------------------------------

check('parses the three docker diff verbs', () => {
  const r = parseDockerDiff('A /app/a\nC /app/b\nD /app/c');
  assert.strictEqual(r.entries.length, 3);
  assert.deepStrictEqual(r.entries.map(e => e.verb), ['A', 'C', 'D']);
  assert.deepStrictEqual(r.entries.map(e => e.path), ['/app/a', '/app/b', '/app/c']);
});

// A parser that drops what it cannot read reports a clean diff for output it
// never understood. Unreadable rows have to survive as their own category.
check('keeps unreadable rows instead of silently discarding them', () => {
  const r = parseDockerDiff('A /app/a\nCannot connect to the Docker daemon\nX /app/weird\nB no-leading-slash');
  assert.strictEqual(r.entries.length, 1, 'only the one well-formed row is an entry');
  assert.strictEqual(r.unparsed.length, 3, 'the other three are retained as unparsed');
  assert.ok(r.unparsed.some(l => /Docker daemon/.test(l)));
});

check('a daemon error message does not read as an empty, healthy diff', () => {
  const r = parseDockerDiff('Cannot connect to the Docker daemon at unix:///var/run/docker.sock.');
  assert.strictEqual(r.entries.length, 0);
  assert.ok(r.unparsed.length > 0, 'the failure is visible as unparsed output, not as silence');
});

check('tolerates empty, null and undefined input without throwing', () => {
  for (const v of ['', null, undefined, '\n\n  \n']) {
    const r = parseDockerDiff(v);
    assert.strictEqual(r.entries.length, 0);
  }
});

// --- diffEntriesUnder -------------------------------------------------------

const SAMPLE = parseDockerDiff([
  'C /app/public',
  'A /app/public/models/wakeword/frost.onnx',
  'A /app/public/models/wakeword/frost.onnx.data',
  'A /app/public/models-alternative/other.onnx',
  'C /app/data/site.db',
  'A /app/tmp/scratch',
].join('\n')).entries;

check('scopes entries to the declared tree', () => {
  const got = diffEntriesUnder(SAMPLE, 'public/models').map(e => e.path);
  assert.deepStrictEqual(got, [
    '/app/public/models/wakeword/frost.onnx',
    '/app/public/models/wakeword/frost.onnx.data',
  ]);
});

// THE PREFIX TRAP. `public/models-alternative` is a different 128M tree with its
// own exclusion row. A startsWith() on the bare tree name swallows it and
// inflates the count for public/models, so the boundary is asserted directly.
check('a sibling sharing the tree name as a prefix is NOT swallowed', () => {
  const got = diffEntriesUnder(SAMPLE, 'public/models').map(e => e.path);
  assert.ok(
    !got.some(p => p.includes('models-alternative')),
    'public/models must not match public/models-alternative',
  );
  const alt = diffEntriesUnder(SAMPLE, 'public/models-alternative').map(e => e.path);
  assert.deepStrictEqual(alt, ['/app/public/models-alternative/other.onnx']);
});

// CONTROL for the check above: prove the matcher is capable of returning the
// sibling at all. If it returned nothing for every input, the assertion that it
// "does not swallow the sibling" would pass for the wrong reason.
check('control: the scoper is sensitive enough to find a tree when asked', () => {
  assert.strictEqual(diffEntriesUnder(SAMPLE, 'data').length, 1);
  assert.strictEqual(diffEntriesUnder(SAMPLE, 'tmp').length, 1);
});

check('matches the tree root itself, not only paths beneath it', () => {
  const entries = parseDockerDiff('C /app/public/models').entries;
  assert.strictEqual(diffEntriesUnder(entries, 'public/models').length, 1);
});

check('leading ./ and trailing / on the tree name are normalised away', () => {
  for (const form of ['public/models', './public/models', 'public/models/']) {
    assert.strictEqual(diffEntriesUnder(SAMPLE, form).length, 2, `form ${form}`);
  }
});

check('an unrelated tree matches nothing', () => {
  assert.strictEqual(diffEntriesUnder(SAMPLE, 'public/audio').length, 0);
});

// --- corroborateExcluded ----------------------------------------------------

check('a declared-empty tree that is empty on the box agrees', () => {
  const r = corroborateExcluded(
    [{ tree: 'node_modules', entries: 0 }],
    [{ tree: 'node_modules', entries: 0, checked: true }],
  );
  assert.strictEqual(r.contradictions.length, 0);
  assert.strictEqual(r.agree.length, 1);
  assert.strictEqual(r.corroborated, true);
});

// This is the `data/` hole in comparator form -- the exact shape that let
// `#excluded data 0 da39a3ee...` through with exit 0.
check('declared empty but populated on the box is a contradiction', () => {
  const r = corroborateExcluded(
    [{ tree: 'data', entries: 0 }],
    [{ tree: 'data', entries: 412, checked: true }],
  );
  assert.strictEqual(r.contradictions.length, 1);
  assert.strictEqual(r.contradictions[0].tree, 'data');
  assert.strictEqual(r.contradictions[0].actual, 412);
  assert.strictEqual(r.corroborated, false);
});

check('declared populated but absent on the box is also a contradiction', () => {
  const r = corroborateExcluded(
    [{ tree: 'public/models', entries: 91 }],
    [{ tree: 'public/models', entries: 0, checked: true }],
  );
  assert.strictEqual(r.contradictions.length, 1);
  assert.strictEqual(r.corroborated, false);
});

// An uninspectable tree must not be filed under agreement. "Could not look" and
// "looked and it matched" are different facts.
check('an uninspectable tree is unverifiable, never agreement', () => {
  const r = corroborateExcluded(
    [{ tree: 'data', entries: 0 }],
    [{ tree: 'data', entries: 0, checked: false }],
  );
  assert.strictEqual(r.agree.length, 0);
  assert.strictEqual(r.unverifiable.length, 1);
  assert.strictEqual(r.contradictions.length, 0);
});

check('a tree that was never inspected at all is unverifiable', () => {
  const r = corroborateExcluded([{ tree: 'data', entries: 0 }], []);
  assert.strictEqual(r.unverifiable.length, 1);
  assert.strictEqual(r.unverifiable[0].why, 'not inspected');
});

// THE VACUOUS PASS, asserted directly. Nothing contradicted -- but nothing was
// compared either. That must not read as corroboration.
check('NON-VACUITY: nothing checkable does not count as corroborated', () => {
  const r = corroborateExcluded(
    [{ tree: 'data', entries: 0 }, { tree: 'public/models', entries: 0 }],
    [{ tree: 'data', entries: 0, checked: false }],
  );
  assert.strictEqual(r.contradictions.length, 0, 'nothing contradicted');
  assert.strictEqual(r.checkedCount, 0, 'and nothing actually compared');
  assert.strictEqual(r.corroborated, false, 'so the verdict is NOT corroborated');
});

check('NON-VACUITY: an empty declaration list is not corroboration', () => {
  const r = corroborateExcluded([], []);
  assert.strictEqual(r.corroborated, false);
  assert.strictEqual(r.checkedCount, 0);
});

check('checkedCount counts compared trees only, excluding unverifiable ones', () => {
  const r = corroborateExcluded(
    [{ tree: 'a', entries: 0 }, { tree: 'b', entries: 0 }, { tree: 'c', entries: 0 }],
    [
      { tree: 'a', entries: 0, checked: true },
      { tree: 'b', entries: 7, checked: true },
      { tree: 'c', entries: 0, checked: false },
    ],
  );
  assert.strictEqual(r.checkedCount, 2);
  assert.strictEqual(r.agree.length, 1);
  assert.strictEqual(r.contradictions.length, 1);
  assert.strictEqual(r.unverifiable.length, 1);
  assert.strictEqual(r.corroborated, false, 'one contradiction is enough to deny corroboration');
});

check('tolerates missing/NaN entry counts by treating them as zero', () => {
  const r = corroborateExcluded(
    [{ tree: 'data' }],
    [{ tree: 'data', entries: 5, checked: true }],
  );
  assert.strictEqual(r.contradictions.length, 1, 'absent claim reads as 0, so populated contradicts');
});

console.log(`\npassed ${passed}   failed ${failed}`);
process.exit(failed ? 1 : 0);
