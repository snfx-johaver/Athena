// The post editor's gallery controls -- add, caption, reorder, remove -- driven
// through their real event listeners.
//
// WHY THIS FILE EXISTS. The gallery editor shipped in 4.24.0 with unit coverage
// for the DATA (tests/blog-gallery.js proves normalisation, the allow-list, and
// absent-vs-cleared-vs-invalid) and no coverage at all for the WIRING. Those are
// different properties and only the second one is what an author touches. The
// controls were verified once, by hand, in a throwaway browser harness on a
// laptop at 02:00; that verification is not repeatable, ran against a build that
// no longer exists, and protects nothing. This file makes it a standing guard.
//
// The specific defect class it exists to catch is a STALE CLOSURE OVER A
// CAPTURED INDEX. renderPostGallery binds `index` per row and every handler --
// up, down, remove, and the caption's `input` listener -- closes over it. Any
// change that stops re-rendering after a mutation, or that reuses a row across
// renders, leaves those closures pointing at positions that have moved. The
// symptom is not a crash: it is the author reordering two images and a caption
// silently following the wrong one. Nothing in the DAL or the reader can detect
// that, because by then the array is simply wrong and entirely valid.
//
// WHAT IS ACTUALLY EXERCISED. The four functions are lifted out of admin.js and
// run, unmodified, in a vm sandbox over a DOM small enough to read. Every
// control is driven by invoking the listener the production code registered --
// not by calling movePostGalleryItem directly -- because the registration IS the
// thing under test. Driving the functions directly would assert that splice
// works, which nobody doubts.
//
// THE PAYLOAD ASSERTION IS THE LOAD-BEARING ONE. #pe-save builds its body from
// postGalleryItems, so asserting on that expression closes the loop from a click
// to the bytes that leave the browser. DOM assertions alone would prove only
// that the list LOOKS reordered.
//
// innerHTML IS MADE TO THROW rather than checked for by regex. A regex over the
// source proves the string is absent from the text; a throwing setter proves no
// code path reached it while the suite ran. Captions are author text that also
// renders on the public site, so this is the same property tests/blog-gallery.js
// defends on the read side, defended here on the write side.
//
// Coverage honesty, because this suite is easy to over-claim:
//   - The upload endpoint is STUBBED. This proves the editor calls uploadFile
//     once per file, respects MAX_ITEMS BEFORE spending a call, and appends what
//     it got back. It proves nothing about multipart handling or the server's
//     rate limiter, which are server.js's to defend.
//   - There is no layout, no CSS and no real browser, so this cannot see a
//     control that is wired correctly and invisible.
//
// Validated by tests/admin-gallery-editor.mutations.js, which breaks each
// control in turn and requires the matching assertion below to go red. An
// assertion that has never been observed failing is a decoration.
//
// Run: node tests/admin-gallery-editor.js

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'public/js/admin.js'), 'utf8');

let passed = 0;
let failed = 0;
const reds = [];

function ok(id, cond, name, detail) {
  if (cond) {
    passed++;
    console.log(`  \u2713 [${id}] ${name}`);
  } else {
    failed++;
    reds.push(id);
    console.log(`  \u2717 [${id}] ${name}${detail ? `\n      ${detail}` : ''}`);
  }
}

// The summary, and in particular the RED line, must survive a THROW as well as a
// failure. The mutation control reads that line to decide whether the guard
// failed for the right reason, and two sabotages (renaming a lifted function,
// and teaching the editor innerHTML) crash the run rather than failing an
// assertion. Without this the control saw a non-zero exit and an empty red set,
// which is indistinguishable from a guard that noticed nothing.
let summarised = false;
function summarise() {
  if (summarised) return;
  summarised = true;
  console.log(`\n${passed} passed, ${failed} failed`);
  if (reds.length) console.log(`RED: ${reds.join(',')}`);
}
process.on('uncaughtException', (e) => {
  failed++;
  reds.push('THREW');
  console.error(`\n  \u2717 [THREW] the guard could not finish: ${e && e.message ? e.message : e}`);
  summarise();
  process.exit(1);
});

function eq(id, actual, expected, name) {
  ok(id, JSON.stringify(actual) === JSON.stringify(expected), name,
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

console.log('\npost editor gallery controls: add, caption, reorder, remove\n' + '\u2500'.repeat(58));

// ---------------------------------------------------------------------------
// 1. Lift the implementation out of admin.js.
//
// Each lift is asserted. admin.js is one 4000-line IIFE with no exports, so a
// rename or a reindent would otherwise turn every assertion below into a
// vacuous pass over an empty string -- the failure mode where a suite reports
// green because it measured nothing. This is the same discipline the mutations
// control applies to its anchors.
// ---------------------------------------------------------------------------
function lift(re, label) {
  const hit = re.exec(ADMIN_JS);
  ok('LIFT', hit !== null, `${label} was lifted out of admin.js`,
    'renamed or reindented -- every assertion below would be vacuous');
  return hit ? hit[0] : '';
}

const SRC = [
  lift(/^  var postGalleryItems = \[\];$/m, 'postGalleryItems'),
  lift(/^  function setPostGallery\(items\)[^]*?^  \}$/m, 'setPostGallery'),
  lift(/^  function movePostGalleryItem\(index, delta\)[^]*?^  \}$/m, 'movePostGalleryItem'),
  lift(/^  function renderPostGallery\(\)[^]*?^  \}$/m, 'renderPostGallery'),
  lift(/^  var peGalleryFile = document\.getElementById\('pe-gallery-file'\);[^]*?^  \}$/m, 'the gallery upload handler'),
].join('\n');

// ---------------------------------------------------------------------------
// 2. Source-level properties, asserted FIRST.
//
// These run before any DOM work because two of the defects they guard against
// (a renamed function, an innerHTML assignment) crash the sandbox rather than
// failing an assertion. Checked last, they would never run on exactly the input
// that makes them matter.
// ---------------------------------------------------------------------------
console.log('\n  source');
{
  // Closes the loop from a click to the bytes that leave the browser: #pe-save
  // must build its body from postGalleryItems. Asserted against the source
  // because the save handler reaches far beyond the gallery and lifting it would
  // drag in most of the editor.
  ok('PAYLOAD',
    /gallery: postGalleryItems\.map\(item => \(\{ src: item\.src, caption: item\.caption \}\)\)/.test(ADMIN_JS),
    'the save payload is built from the gallery array the controls mutate',
    'if this moved, every control below could work and still send stale data');

  // Scanned over SRC -- the exact text the sandbox executes -- rather than a
  // hand-drawn region of admin.js. The first version of this used a region regex
  // that stopped at the first `  }` after postGalleryItems, which is the end of
  // setPostGallery: it never covered renderPostGallery, where the markup would
  // actually be written. The mutation control caught it by injecting an
  // innerHTML assignment and watching this assertion stay green. Anchoring to
  // the executed text makes the two impossible to drift apart.
  //
  // A failed lift would shrink SRC and could make this vacuous -- LIFT covers
  // that, and the rename mutation proves LIFT is itself load-bearing.
  ok('NO_INNERHTML', SRC.length > 0 && !/innerHTML/.test(SRC),
    'the gallery editor contains no innerHTML at all');

  // STRUCTURAL, and worth saying why rather than dressing it up as behavioural.
  // The caption listener must write to the ITEM it was drawn for, not to a
  // position. Today the two are behaviourally identical, because every mutation
  // re-renders and hands each new input a fresh index -- so no sequence of user
  // gestures can tell them apart, and a browser test cannot either. The binding
  // still matters: it is what keeps them identical, and the day someone drops
  // the re-render for performance, an index-bound listener starts writing
  // captions onto the wrong image. This assertion is the only thing that would
  // notice, so it is asserted where it is visible -- in the source.
  ok('CAPTION_BINDS_ITEM',
    /caption\.addEventListener\('input', \(\) => \{ item\.caption = caption\.value; \}\);/.test(ADMIN_JS),
    'the caption listener writes to its own item rather than to an index');
}

// ---------------------------------------------------------------------------
// 3. A DOM only as large as the lifted code touches.
//
// Deliberately hand-written rather than jsdom: this repo has no browser-test
// dependency and adding one to run five functions would be a large, permanent
// cost for a small, local need. The shim is ~70 lines and every behaviour it
// implements is one the production code actually uses.
// ---------------------------------------------------------------------------
function makeEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    children: [],
    attrs: {},
    listeners: {},
    className: '',
    value: '',
    src: '',
    alt: '',
    title: '',
    type: '',
    placeholder: '',
    maxLength: 0,
    disabled: false,
    files: [],
    parentNode: null,
    classList: {
      set: new Set(),
      add(...c) { c.forEach((x) => this.set.add(x)); },
      remove(...c) { c.forEach((x) => this.set.delete(x)); },
      contains(c) { return this.set.has(c); },
    },
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
    // Invoking the registered listener is the whole point: it is the wiring,
    // not the function, that this suite doubts.
    fire(type) {
      const fns = this.listeners[type] || [];
      if (!fns.length) throw new Error(`no ${type} listener registered on ${this.tagName}`);
      return Promise.all(fns.map((fn) => fn({ target: this, preventDefault() {} })));
    },
    hasListener(type) { return Boolean((this.listeners[type] || []).length); },
  };
  el.ownText = '';
  Object.defineProperty(el, 'textContent', {
    get() {
      return this.children.length
        ? this.children.map((c) => c.textContent).join('')
        : this.ownText;
    },
    // Assigning textContent clears children -- renderPostGallery relies on this
    // to empty the host before a redraw. A shim that ignored it would let a
    // stale-row bug pass unnoticed, which is the bug this file is about.
    set(v) { this.children = []; this.ownText = String(v); },
  });
  Object.defineProperty(el, 'innerHTML', {
    get() { throw new Error('SECURITY: gallery editor read innerHTML'); },
    set() { throw new Error('SECURITY: gallery editor assigned innerHTML'); },
  });
  return el;
}

function walk(el, out) {
  out = out || [];
  el.children.forEach((c) => { out.push(c); walk(c, out); });
  return out;
}
const byClass = (root, cls) => walk(root).filter((e) => String(e.className).split(/\s+/).includes(cls));
const buttonsWith = (root, text) => walk(root).filter((e) => e.tagName === 'BUTTON' && e.ownText === text);

function boot(opts) {
  const options = opts || {};
  const host = makeEl('div');
  const status = makeEl('div');
  const fileInput = makeEl('input');
  const els = { 'pe-gallery': host, 'post-status': status, 'pe-gallery-file': fileInput };
  const uploads = [];

  const sandbox = {
    console, JSON, Promise, Array, String, Object, Number, Boolean, Error,
    setTimeout, clearTimeout,
    document: {
      getElementById: (id) => (Object.prototype.hasOwnProperty.call(els, id) ? els[id] : null),
      createElement: makeEl,
    },
    // The editor reads MAX_ITEMS from the shared module, exactly as the browser
    // does, rather than from a number duplicated here.
    window: { snfxPostGallery: { MAX_ITEMS: options.maxItems || 24 } },
    uploadFile: async (file) => {
      uploads.push(file.name);
      if (options.uploadFails) throw new Error('upload exploded');
      if (options.uploadReturnsNothing) return '';
      return '/uploads/' + file.name;
    },
  };
  sandbox.window.document = sandbox.document;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox);

  return {
    sandbox,
    host,
    status,
    fileInput,
    uploads,
    items: () => sandbox.postGalleryItems,
    srcs: () => sandbox.postGalleryItems.map((i) => i.src),
    captions: () => sandbox.postGalleryItems.map((i) => i.caption),
    rows: () => byClass(host, 'pe-gallery-item'),
    load: (list) => sandbox.setPostGallery(list),
  };
}

const FOUR = [
  { src: '/uploads/a.webp', caption: 'alpha' },
  { src: '/uploads/b.webp', caption: 'bravo' },
  { src: '/uploads/c.webp', caption: 'charlie' },
  { src: '/uploads/d.webp', caption: 'delta' },
];
const names = (arr) => arr.map((s) => s.replace('/uploads/', '').replace('.webp', ''));

// ---------------------------------------------------------------------------
// 3. The harness must be able to see the thing it is looking for.
//
// Before any control is judged, prove the fixture actually rendered rows and
// registered listeners. A suite that silently rendered nothing would report a
// clean sweep of vacuous passes -- an empty DOM satisfies "no innerHTML", "no
// duplicate captions" and "no stale rows" perfectly.
// ---------------------------------------------------------------------------
console.log('\n  harness');
{
  const g = boot();
  g.load(FOUR);
  ok('FIXTURE_ROWS', g.rows().length === 4, 'the fixture renders one row per item',
    `rendered ${g.rows().length} rows for 4 items -- every assertion below would be vacuous`);
  ok('FIXTURE_WIRED', buttonsWith(g.host, 'Remove').every((b) => b.hasListener('click')),
    'each rendered row has live click listeners');
  ok('FIXTURE_HOST', !g.host.classList.contains('hidden'), 'a populated gallery host is visible');
}

// ---------------------------------------------------------------------------
// 4. Reorder.
//
// Every assertion starts from a FRESH fixture. That is deliberate and it is the
// reason the mutations control can say anything useful: when assertions share a
// fixture, breaking one control fails every later assertion that happened to
// depend on it, and a sabotage which fails six assertions looks like six times
// the evidence while actually proving one. Independent fixtures make failure
// BREADTH a signal about coupling rather than noise.
// ---------------------------------------------------------------------------
console.log('\n  reorder');
{
  const g = boot(); g.load(FOUR);
  buttonsWith(g.host, '\u2191')[2].fire('click');
  eq('REORDER_UP', names(g.srcs()), ['a', 'c', 'b', 'd'], 'the up control moves an item towards the front');
}
{
  const g = boot(); g.load(FOUR);
  buttonsWith(g.host, '\u2193')[0].fire('click');
  eq('REORDER_DOWN', names(g.srcs()), ['b', 'a', 'c', 'd'], 'the down control moves an item towards the back');
}
{
  const g = boot(); g.load(FOUR);
  buttonsWith(g.host, '\u2191')[2].fire('click');
  eq('REORDER_CAPTIONS', g.captions(), ['alpha', 'charlie', 'bravo', 'delta'],
    'captions travel with their own image across a reorder');
}
{
  const g = boot(); g.load(FOUR);
  buttonsWith(g.host, '\u2191')[2].fire('click');
  buttonsWith(g.host, '\u2193')[0].fire('click');
  ok('REORDER_ROWS', g.rows().length === 4, 'reordering redraws without leaking or dropping rows',
    `${g.rows().length} rows after two moves`);
}
{
  // The ends must not wrap. A reorder that silently rotated the list would still
  // "work" on every interior element and corrupt only the edges.
  const g = boot(); g.load(FOUR);
  const up = buttonsWith(g.host, '\u2191')[0];
  const down = buttonsWith(g.host, '\u2193')[3];
  ok('REORDER_ENDS_DISABLED', up.disabled === true && down.disabled === true,
    'the first row cannot move up and the last cannot move down');
}
{
  const g = boot(); g.load(FOUR);
  buttonsWith(g.host, '\u2191')[0].fire('click');
  buttonsWith(g.host, '\u2193')[3].fire('click');
  eq('REORDER_NO_WRAP', names(g.srcs()), ['a', 'b', 'c', 'd'],
    'firing a disabled end control is a no-op rather than a wrap');
}

// ---------------------------------------------------------------------------
// 5. Caption editing, including across a reorder and a removal.
//
// This is the assertion most likely to catch the stale-closure defect: the
// caption listener closes over the ITEM, so it must keep addressing the same
// item after positions change.
// ---------------------------------------------------------------------------
console.log('\n  captions');
{
  const g = boot(); g.load(FOUR);
  eq('CAPTION_PREFILL', byClass(g.host, 'pe-gallery-caption')[0].value, 'alpha',
    'an existing caption is pre-filled into its input');
}
{
  const g = boot(); g.load(FOUR);
  const cap = byClass(g.host, 'pe-gallery-caption')[0];
  cap.value = 'ALPHA-EDITED';
  cap.fire('input');
  eq('CAPTION_EDIT', g.captions()[0], 'ALPHA-EDITED', 'typing in a caption updates the model');
}
{
  const g = boot(); g.load(FOUR);
  const cap = byClass(g.host, 'pe-gallery-caption')[0];
  cap.value = 'ALPHA-EDITED';
  cap.fire('input');
  buttonsWith(g.host, '\u2193')[0].fire('click');
  eq('CAPTION_AFTER_REORDER', g.captions(), ['bravo', 'ALPHA-EDITED', 'charlie', 'delta'],
    'an edited caption follows its image when the image moves');
}
{
  const g = boot(); g.load(FOUR);
  const cap = byClass(g.host, 'pe-gallery-caption')[0];
  cap.value = 'ALPHA-EDITED';
  cap.fire('input');
  buttonsWith(g.host, 'Remove')[1].fire('click');
  eq('CAPTION_AFTER_REMOVE', g.captions(), ['ALPHA-EDITED', 'charlie', 'delta'],
    'an edited caption survives the removal of a different row');
}
{
  // After a redraw the inputs are new objects. They must address the row they
  // are now drawn on, not the one their predecessor occupied.
  const g = boot(); g.load(FOUR);
  buttonsWith(g.host, 'Remove')[0].fire('click');
  const second = byClass(g.host, 'pe-gallery-caption')[1];
  second.value = 'CHARLIE-EDITED';
  second.fire('input');
  eq('CAPTION_REBOUND', g.captions(), ['bravo', 'CHARLIE-EDITED', 'delta'],
    'inputs rebound after a redraw address the row they are drawn on');
}
{
  const g = boot(); g.load(FOUR);
  ok('CAPTION_MAXLENGTH', byClass(g.host, 'pe-gallery-caption').every((c) => c.maxLength === 200),
    'caption inputs carry the 200-character cap the server enforces');
  ok('CAPTION_LABELLED', byClass(g.host, 'pe-gallery-caption').every((c) => /^Caption for image \d+$/.test(c.getAttribute('aria-label') || '')),
    'caption inputs are individually labelled for screen readers');
}

// ---------------------------------------------------------------------------
// 6. Remove.
// ---------------------------------------------------------------------------
console.log('\n  remove');
{
  const g = boot(); g.load(FOUR);
  buttonsWith(g.host, 'Remove')[1].fire('click');
  eq('REMOVE', names(g.srcs()), ['a', 'c', 'd'], 'remove takes out the row it was drawn on');
}
{
  const g = boot(); g.load(FOUR);
  buttonsWith(g.host, 'Remove')[1].fire('click');
  ok('REMOVE_NO_HOLE', g.items().length === 3 && g.items().every((i) => i && typeof i.src === 'string' && i.src),
    'remove splices rather than leaving a hole in the array',
    JSON.stringify(g.items()));
}
{
  const g = boot(); g.load(FOUR);
  buttonsWith(g.host, 'Remove')[1].fire('click');
  ok('REMOVE_ROWS', g.rows().length === 3, 'the removed row is gone from the DOM too',
    `${g.rows().length} rows remain`);
}
{
  const g = boot(); g.load(FOUR);
  for (let i = 0; i < 4; i++) buttonsWith(g.host, 'Remove')[0].fire('click');
  eq('REMOVE_TO_EMPTY', g.srcs(), [], 'removing every row empties the gallery');
}
{
  const g = boot(); g.load(FOUR);
  for (let i = 0; i < 4; i++) buttonsWith(g.host, 'Remove')[0].fire('click');
  ok('EMPTY_HIDDEN', g.host.classList.contains('hidden'),
    'an empty gallery hides its host rather than leaving an empty box');
}

// ---------------------------------------------------------------------------
// 7. Add, via the real change listener on the file input.
// ---------------------------------------------------------------------------
async function addSection() {
  console.log('\n  add');
  {
    const g = boot();
    g.load([FOUR[0]]);
    g.fileInput.files = [{ name: 'x.webp' }, { name: 'y.webp' }];
    // A browser puts a path here the moment a file is picked. The shim starts
    // empty, so without this the reset assertion below is vacuous -- it passed
    // with the reset deleted, which is how the mutation control found it.
    g.fileInput.value = 'C:\\fakepath\\x.webp';
    await g.fileInput.fire('change');
    eq('ADD', names(g.srcs()), ['a', 'x', 'y'], 'uploaded files are appended in order');
    eq('ADD_CAPTION_BLANK', g.captions(), ['alpha', '', ''], 'a newly added image starts with an empty caption');
    ok('ADD_CLEARS_INPUT', g.fileInput.value === '', 'the file input is reset so the same file can be picked again');
    eq('ADD_UPLOADS', g.uploads, ['x.webp', 'y.webp'], 'each chosen file is uploaded exactly once');
  }

  {
    // The cap must be enforced BEFORE the upload call, not after. Uploads are
    // rate-limited to 20 per 15 minutes, so a check that ran afterwards would
    // spend the author's budget to learn something it already knew.
    const g = boot({ maxItems: 2 });
    g.load([FOUR[0], FOUR[1]]);
    g.fileInput.files = [{ name: 'over.webp' }];
    await g.fileInput.fire('change');
    eq('ADD_CAP', names(g.srcs()), ['a', 'b'], 'the item cap refuses an add beyond MAX_ITEMS');
    eq('ADD_CAP_NO_SPEND', g.uploads, [], 'refusing on the cap does not spend an upload call');
    ok('ADD_CAP_TOLD', /limit reached/i.test(g.status.textContent),
      'the author is told the gallery is full rather than silently ignored',
      `status read ${JSON.stringify(g.status.textContent)}`);
  }

  {
    // A failing upload must stop the run and say so. The house doctrine is that
    // reporting success while discarding the author's data is the worst outcome.
    const g = boot({ uploadFails: true });
    g.load([FOUR[0]]);
    g.fileInput.files = [{ name: 'boom.webp' }, { name: 'never.webp' }];
    await g.fileInput.fire('change');
    eq('ADD_FAIL_STOPS', names(g.srcs()), ['a'], 'a failed upload adds nothing');
    eq('ADD_FAIL_HALTS', g.uploads, ['boom.webp'], 'the first failure stops the run instead of burning the budget');
    ok('ADD_FAIL_TOLD', /failed/i.test(g.status.textContent),
      'a failed upload is reported rather than silently swallowed',
      `status read ${JSON.stringify(g.status.textContent)}`);
  }
}

// ---------------------------------------------------------------------------
// 8. The wire payload and the security property are asserted in section 2,
// before the sandbox runs. Nothing further is checked here.
// ---------------------------------------------------------------------------

addSection()
  .then(() => {
    summarise();
    process.exit(failed ? 1 : 0);
  })
  .catch((e) => {
    failed++;
    reds.push('THREW');
    console.error('\n  \u2717 [THREW] harness threw:', e && e.stack ? e.stack : e);
    summarise();
    process.exit(1);
  });
