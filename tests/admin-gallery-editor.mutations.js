// Mutation control for tests/admin-gallery-editor.js.
//
// That guard passes today. On its own that is worth nothing: a guard is only
// evidence once it has been shown to go RED on each defect it claims to reject.
// This file breaks one gallery control at a time in public/js/admin.js, runs the
// guard, and requires the matching assertion to fail.
//
// WHY THE EXACT-SET CHECK, rather than just "the guard failed".
//
// The first version of this discipline -- applied by hand in a browser harness
// before either file existed -- sabotaged the reorder control and observed that
// BOTH the reorder and the remove assertions went red. That looked like strong
// evidence and was nearly the opposite: the scenario removed AFTER reordering,
// so the remove assertion failed for reasons that had nothing to do with whether
// remove works. It was never validated at all, and the extra red made it look as
// though it had been. A cascading failure launders an untested assertion.
//
// So every mutation here declares the COMPLETE set of assertion IDs it should
// turn red, and the control fails if the observed set differs in either
// direction:
//
//   MISSED     -- an expected assertion stayed green. The guard cannot see this
//                 defect and the property is unprotected.
//   OVER-BROAD -- an unexpected assertion went red. The sabotage reached further
//                 than intended, so any assertion in the excess was not
//                 validated by this run even though it failed.
//
// Failure breadth is evidence about COUPLING, not about correctness. The guard
// gives every assertion its own fixture precisely so these sets stay small and
// mean something; where a set is legitimately wide it is spelled out and
// explained rather than waved through.
//
// TWO MECHANICAL DISCIPLINES, both learned the hard way in this repository.
//
// 1. ANCHOR UNIQUENESS. Every mutation asserts its anchor matches exactly once
//    before applying it. admin.js contains a SECOND, older gallery editor for
//    content sections around line 1400 whose code reads very similarly, and it
//    contains comments that quote the very expressions being mutated. A
//    first-match replace would silently edit the wrong editor or the prose about
//    it, and the control would then report a real guard, a real property, and a
//    false accusation -- having measured documentation.
//
// 2. LINE ENDINGS. This checkout can be CRLF while the stored blob is LF. An
//    anchor written with a bare \n matches nothing. That surfaces as an ANCHOR
//    error rather than a pass only because uniqueness is checked first; without
//    it the mutation would no-op and the control would report MISSED against a
//    guard that is fine. Every pattern here tolerates \r?\n.
//
// Restores admin.js through tests/helpers/restoreFile.js, which retries the
// write and reads it back to confirm it landed. "Unconditional" was the old
// claim here and it was not true: on a OneDrive-synced Windows checkout the
// restore write itself can throw, straight out of a `finally`, leaving the
// mutant on disk. A restore that cannot land now exits non-zero and names the
// `git checkout --` that repairs it.
//
// Run: node tests/admin-gallery-editor.mutations.js

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const ROOT = path.join(__dirname, '..');
const TARGET = path.join(ROOT, 'public', 'js', 'admin.js');
const GUARD = path.join(__dirname, 'admin-gallery-editor.js');

const original = fs.readFileSync(TARGET, 'utf8');

// The guard prints `RED: A,B,C` when it fails. Parsing that is what lets this
// control distinguish "failed for the right reason" from "failed".
function runGuard() {
  let out;
  let status = 0;
  try {
    out = execFileSync(process.execPath, [GUARD], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' });
  } catch (e) {
    status = typeof e.status === 'number' ? e.status : -1;
    out = `${e.stdout || ''}${e.stderr || ''}`;
  }
  const hit = /^RED: (.+)$/m.exec(out);
  return { status, red: hit ? hit[1].split(',').filter(Boolean) : [] };
}

// [label, anchor, replacement, expected red set]
const MUTATIONS = [
  ['the up control is unwired, so reordering forwards silently does nothing',
    /up\.addEventListener\('click', \(\) => movePostGalleryItem\(index, -1\)\);/,
    'up.addEventListener(\'click\', () => {});',
    ['REORDER_UP', 'REORDER_CAPTIONS']],

  ['the down control is unwired',
    /down\.addEventListener\('click', \(\) => movePostGalleryItem\(index, 1\)\);/,
    'down.addEventListener(\'click\', () => {});',
    ['REORDER_DOWN', 'CAPTION_AFTER_REORDER']],

  // The classic off-by-one: reorder reinserts at the wrong end. Every control
  // still "works", the list still has four items, and the order is wrong.
  ['reorder reinserts at the end instead of at the target index',
    /postGalleryItems\.splice\(target, 0, moved\);/,
    'postGalleryItems.push(moved);',
    ['REORDER_UP', 'REORDER_CAPTIONS', 'REORDER_DOWN', 'CAPTION_AFTER_REORDER']],

  ['the bounds check is dropped, so an end control wraps around the list',
    /if \(target < 0 \|\| target >= postGalleryItems\.length\) return;/,
    'if (false) return;',
    ['REORDER_NO_WRAP']],

  ['the end controls are left enabled, inviting a click that cannot work',
    /up\.disabled = index === 0;/,
    'up.disabled = false;',
    ['REORDER_ENDS_DISABLED']],

  ['remove is unwired',
    /postGalleryItems\.splice\(index, 1\);\r?\n(\s+)renderPostGallery\(\);/,
    '$1renderPostGallery();',
    ['REMOVE', 'REMOVE_NO_HOLE', 'REMOVE_ROWS', 'REMOVE_TO_EMPTY', 'EMPTY_HIDDEN',
      'CAPTION_AFTER_REMOVE', 'CAPTION_REBOUND']],

  // The caption listener is the stale-closure surface. Unwiring it must be seen
  // by the plain edit assertion, not only by the ones that reorder afterwards.
  // Two assertions read this one line, so this sabotage legitimately trips both:
  // deleting the listener also deletes the item-binding CAPTION_BINDS_ITEM
  // checks. That is overlap, not coupling -- CAPTION_BINDS_ITEM still has its
  // own single-assertion sabotage above, which is where it earns its keep.
  ['the caption input is unwired, so typing never reaches the model',
    /caption\.addEventListener\('input', \(\) => \{ item\.caption = caption\.value; \}\);/,
    'caption.addEventListener(\'input\', () => {});',
    ['CAPTION_EDIT', 'CAPTION_AFTER_REORDER', 'CAPTION_AFTER_REMOVE', 'CAPTION_REBOUND',
      'CAPTION_BINDS_ITEM']],

  // Closing over the INDEX rather than the ITEM is the specific defect this
  // whole suite exists for: it is invisible until something moves.
  // Behaviourally undetectable today, and the control proved it: driven through
  // the real controls, an index-bound listener passes every assertion, because
  // every mutation re-renders and hands each new input a correct index. The
  // guard therefore asserts the binding structurally, and this mutation checks
  // that structural assertion rather than pretending a gesture can reach it.
  ['the caption listener closes over the index instead of the item',
    /caption\.addEventListener\('input', \(\) => \{ item\.caption = caption\.value; \}\);/,
    'caption.addEventListener(\'input\', () => { postGalleryItems[index].caption = caption.value; });',
    ['CAPTION_BINDS_ITEM']],

  ['existing captions stop being pre-filled into their inputs',
    /caption\.value = item\.caption;/,
    'caption.value = \'\';',
    ['CAPTION_PREFILL']],

  ['the caption cap no longer matches the 200 the server enforces',
    /caption\.maxLength = 200;/,
    'caption.maxLength = 500;',
    ['CAPTION_MAXLENGTH']],

  ['caption inputs lose their per-row accessible label',
    /caption\.setAttribute\('aria-label', 'Caption for image ' \+ \(index \+ 1\)\);/,
    '',
    ['CAPTION_LABELLED']],

  // Not clearing the host is the defect that makes every OTHER control look
  // broken, because stale rows accumulate and the selectors then address rows
  // that are no longer real. Its width is the point.
  // Narrower than it looks, and the reason is worth stating: the array stays
  // correct under this sabotage, because each redraw appends a correct set of
  // rows. Only assertions that count rows, or that re-query an input after a
  // redraw and are handed a stale one, can see it. Everything reading the model
  // is legitimately green -- so the guard's DOM-shaped assertions are the only
  // ones doing work here, and they are exactly the ones that turn red.
  ['the host is not cleared before a redraw, so stale rows accumulate',
    /host\.textContent = '';/,
    'void 0;',
    ['REORDER_ROWS', 'CAPTION_REBOUND', 'REMOVE_ROWS']],

  ['an emptied gallery leaves its host visible',
    /host\.classList\.add\('hidden'\);/,
    'void 0;',
    ['EMPTY_HIDDEN']],

  ['the item cap is checked after the upload instead of before it',
    /if \(postGalleryItems\.length >= limit\) \{/,
    'if (false) {',
    ['ADD_CAP', 'ADD_CAP_NO_SPEND', 'ADD_CAP_TOLD']],

  ['a failed upload no longer stops the run',
    /\} catch \(e\) \{\r?\n(\s+)if \(statusEl\) \{\r?\n\s+statusEl\.textContent = '\\u2715 Inline image upload failed';/,
    '} catch (e) {\n$1if (false) {\n$1  statusEl.textContent = \'x\';',
    ['ADD_FAIL_TOLD']],

  ['the file input is not reset, so re-picking the same file does nothing',
    /peGalleryFile\.value = '';/,
    'void 0;',
    ['ADD_CLEARS_INPUT']],

  ['the save payload stops reading the array the controls mutate',
    /gallery: postGalleryItems\.map\(item => \(\{ src: item\.src, caption: item\.caption \}\)\),/,
    'gallery: [],',
    ['PAYLOAD']],

  // The shim defines innerHTML as a throwing setter, so this sabotage kills the
  // sandbox on the first draw rather than failing assertions one by one. That is
  // the right outcome -- a hard stop, not a quiet pass -- but it means the guard
  // must still report which assertions it managed to reach. NO_INNERHTML runs in
  // the source section before any DOM work precisely so it is one of them.
  ['the editor is taught that captions may be markup',
    /const actions = document\.createElement\('div'\);/,
    'caption.innerHTML = item.caption; const actions = document.createElement(\'div\');',
    ['NO_INNERHTML', 'THREW']],

  // The vacuity guard. If a rename slips past the lift, every assertion in the
  // guard would run against an empty string and pass. This proves the lift
  // itself is load-bearing.
  ['renderPostGallery is renamed, so the guard can no longer find it',
    /^  function renderPostGallery\(\) \{$/m,
    '  function drawPostGallery() {',
    ['LIFT', 'THREW']],
];

const sortSet = (a) => [...a].sort().join(',');

let missed = 0;
let overbroad = 0;
let anchorFail = 0;
let caught = 0;

console.log('\nmutation control: each broken gallery control must turn its own assertion red\n' + '\u2500'.repeat(70));

try {
  for (const [label, anchor, replacement, expected] of MUTATIONS) {
    const global = new RegExp(anchor.source, anchor.flags.includes('g') ? anchor.flags : `${anchor.flags}g`);
    const hits = original.match(global);
    if (!hits || hits.length !== 1) {
      anchorFail++;
      console.log(`  \u2717 ANCHOR  ${label}`);
      console.log(`      matched ${hits ? hits.length : 0} times, need exactly 1 -- the mutation would edit the wrong site or nothing`);
      continue;
    }

    writeMutation(TARGET, original.replace(anchor, replacement), { restoreTo: original });
    const { status, red } = runGuard();
    restoreFile(TARGET, original);

    const got = sortSet(red);
    const want = sortSet(expected);

    if (status === 0) {
      missed++;
      console.log(`  \u2717 MISSED  ${label}`);
      console.log('      the guard passed with the control broken');
      continue;
    }
    if (got !== want) {
      const extra = red.filter((r) => !expected.includes(r));
      const absent = expected.filter((r) => !red.includes(r));
      overbroad++;
      console.log(`  \u2717 SET     ${label}`);
      if (absent.length) console.log(`      MISSED   : ${absent.join(',')} stayed green`);
      if (extra.length) console.log(`      OVER-BROAD: ${extra.join(',')} also failed -- not validated by this run`);
      continue;
    }
    caught++;
    console.log(`  \u2713 ${label}`);
    console.log(`      red: ${red.join(',')}`);
  }
} finally {
  restoreFile(TARGET, original);
}

const restored = fs.readFileSync(TARGET, 'utf8') === original;
console.log(`\n  ${restored ? '\u2713' : '\u2717'} admin.js restored byte-for-byte`);

const bad = missed + overbroad + anchorFail;
console.log(`\n${caught} caught exactly, ${missed} missed, ${overbroad} wrong set, ${anchorFail} anchor failures`);
if (bad || !restored) {
  console.log('\nThe guard is not validated. An assertion that has never been seen failing is a decoration.');
  process.exit(1);
}
console.log('Every gallery control has been observed failing its own assertion.');
process.exit(0);
