'use strict';

// The check that would have caught three dead scripts in production.
//
// index.html loads most of public/js/frost as classic <script> tags. Classic
// scripts do not get their own scope -- they all share ONE global lexical
// environment. So a top-level `const api` in one file collides with a
// top-level `const api` in the next, and that collision is not a warning and
// not a scoped failure: it is a SyntaxError that kills the entire script
// before a single statement of it runs.
//
// Four files here declared `const api`. The first won. The other three never
// executed, so FrostSpeechPipeline, FrostState, FrostStateMachine, FrostModes
// and FrostModesApi were all undefined on every page view of 5.0 -- including
// the mode system the release is named after. The site looked perfect, because
// the feature flag was off and nothing depended on them yet. The flag was
// hiding a broken build rather than a working one.
//
// Nothing in the unit tests could see this. Node's require() gives every file
// its own module scope, so each file passed in isolation and the collision
// only existed when they shared a scope -- which only happened in the browser.
//
// This test recreates that shared scope. It reads the actual <script> tags out
// of index.html in document order, so it tracks what the page really loads
// rather than a list that can drift, and it derives the globals each file is
// supposed to publish from the file's own `window.X =` lines, so a new export
// is covered the day it is added.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  \u2713 ${name}`);
  } else {
    failed += 1;
    console.log(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

console.log('\nfrost classic script scope');

// ---------------------------------------------------------------------------
// Which frost scripts does the page load as CLASSIC scripts, and in what order?
// type="module" files get their own scope and cannot collide, so they are
// excluded here -- but only if the attribute is really present.
// ---------------------------------------------------------------------------

const tags = [...html.matchAll(/<script\b([^>]*)\bsrc="\/js\/frost\/([^"?]+)[^"]*"([^>]*)>/g)];
check('the page loads scripts from /js/frost/', tags.length > 0, 'found none in index.html');

const classic = tags
  .filter(([, before, , after]) => !/type\s*=\s*["']module["']/.test(before + after))
  .map(([, , file]) => file);

const modules = tags
  .filter(([, before, , after]) => /type\s*=\s*["']module["']/.test(before + after))
  .map(([, , file]) => file);

console.log(`    classic: ${classic.join(', ') || '(none)'}`);
console.log(`    module:  ${modules.join(', ') || '(none)'}`);

check('at least two classic frost scripts share a scope',
  classic.length >= 2,
  'if this drops below 2 the collision class is gone, but so is the reason for this test');

// ---------------------------------------------------------------------------
// A browser-shaped global. window, self and globalThis are the SAME object in
// a page, and that matters: AudioHub.js publishes onto `self` while the others
// publish onto `window`. A harness that made them different objects would
// report AudioHub missing and be wrong about it.
// ---------------------------------------------------------------------------

function makeContext() {
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    navigator: { userAgent: 'node-test', mediaDevices: {} },
    document: {
      addEventListener() {},
      removeEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      createElement() { return { style: {}, classList: { add() {}, remove() {} } }; },
      documentElement: { classList: { add() {}, remove() {}, contains() { return false; } } },
      body: null,
    },
  };
  const ctx = vm.createContext(sandbox);
  // Make the browser identity hold: window === self === globalThis.
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  return ctx;
}

// ---------------------------------------------------------------------------
// Load them all into one scope, in page order, and record what breaks.
// ---------------------------------------------------------------------------

const ctx = makeContext();
const errors = [];

for (const file of classic) {
  const full = path.join(root, 'public', 'js', 'frost', file);
  if (!fs.existsSync(full)) {
    errors.push({ file, message: 'file referenced by index.html does not exist' });
    continue;
  }
  try {
    vm.runInContext(fs.readFileSync(full, 'utf8'), ctx, { filename: file });
  } catch (err) {
    errors.push({ file, message: `${err.name}: ${err.message}` });
  }
}

check('every classic frost script executes when loaded together',
  errors.length === 0,
  errors.map((e) => `${e.file} -> ${e.message}`).join(' | '));

// Name the failure mode explicitly, because the generic message above does not
// tell a future reader what to look for.
const collisions = errors.filter((e) => /has already been declared/.test(e.message));
check('no script is killed by a duplicate top-level declaration',
  collisions.length === 0,
  collisions.map((e) => e.file).join(', '));

// ---------------------------------------------------------------------------
// Executing without throwing is not the same as working. Each file declares
// what it publishes; every one of those must actually be there afterwards.
// ---------------------------------------------------------------------------

let expectedCount = 0;
for (const file of classic) {
  const full = path.join(root, 'public', 'js', 'frost', file);
  if (!fs.existsSync(full)) continue;
  const src = fs.readFileSync(full, 'utf8');

  const names = [...src.matchAll(/(?:window|root|self)\.([A-Za-z_$][\w$]*)\s*=/g)]
    .map((m) => m[1])
    // Assignments to things the file did not intend as exports.
    .filter((n) => !['onload', 'onerror', 'location', 'addEventListener'].includes(n));

  const unique = [...new Set(names)];
  expectedCount += unique.length;

  for (const name of unique) {
    check(`${file} publishes ${name}`,
      typeof ctx[name] !== 'undefined',
      'the script ran but its export is missing');
  }
}

check('the export check actually checked something',
  expectedCount >= 4,
  `only found ${expectedCount} intended globals -- the regex may have stopped matching`);

// Deriving the expected globals from the source gives breadth for free: a new
// export is covered the day someone writes it. But it is self-referential, and
// mutation testing found the hole -- delete the `window.FrostModesApi = api`
// line and the expectation disappears with it, so the check passes while the
// global vanishes.
//
// So the derived set is the breadth and this list is the floor. These are the
// globals the command center actually reaches for; removing one has to be a
// deliberate act that updates this line, not a silent side effect of an edit
// somewhere else.
const REQUIRED_GLOBALS = [
  'FrostSpeechChunker',
  'FrostAudioHub',
  'FrostSpeechPipeline',
  'FrostState',
  'FrostStateMachine',
  'FrostModes',
  'FrostModesApi',
];

for (const name of REQUIRED_GLOBALS) {
  check(`${name} is defined after all classic scripts load`,
    typeof ctx[name] !== 'undefined',
    'this global is load-bearing and no longer exists');
}

// ---------------------------------------------------------------------------
// The above proves the files currently coexist. This proves they will keep
// coexisting, which is a different and stronger claim: no file may declare
// anything in the shared scope at all, whether or not a sibling happens to use
// the same name today.
//
// Deliberately NOT done with a regex. `^const ` cannot distinguish a top-level
// declaration from a column-0 line inside a wrapper, so it reports a correctly
// wrapped file as broken and a badly indented one as fine. Both directions of
// that error are worse than no test.
//
// Instead, load each file TWICE into a fresh scope. A file that declares
// nothing at top level is idempotent -- running it again just runs it again.
// A file that declares `const api` at top level collides with ITSELF on the
// second pass and throws. That is an exact test of the property, needs no
// parsing, and catches the very first file to regress rather than waiting for
// a second file to collide with it.
// ---------------------------------------------------------------------------

for (const file of classic) {
  const full = path.join(root, 'public', 'js', 'frost', file);
  if (!fs.existsSync(full)) continue;
  const src = fs.readFileSync(full, 'utf8');
  const solo = makeContext();
  let message = '';
  try {
    vm.runInContext(src, solo, { filename: file });
    vm.runInContext(src, solo, { filename: file });
  } catch (err) {
    message = `${err.name}: ${err.message}`;
  }
  check(`${file} declares nothing in the shared scope`,
    message === '',
    message);
}

// `var` and `function` at top level do not throw -- they silently become
// properties of the global object and quietly overwrite a sibling's. The
// self-collision test above cannot see those, so account for them separately:
// the only names these scripts may add to the shared global are their exports.
const before = new Set(Object.getOwnPropertyNames(makeContext()));
const after = Object.getOwnPropertyNames(ctx);
const intended = new Set();
for (const file of classic) {
  const full = path.join(root, 'public', 'js', 'frost', file);
  if (!fs.existsSync(full)) continue;
  for (const m of fs.readFileSync(full, 'utf8')
    .matchAll(/(?:window|root|self)\.([A-Za-z_$][\w$]*)\s*=/g)) intended.add(m[1]);
}

const leaked = after.filter((n) => !before.has(n) && !intended.has(n));
check('the classic scripts add nothing to the shared global but their exports',
  leaked.length === 0,
  leaked.slice(0, 8).join(', '));

console.log(`\npassed ${passed}   failed ${failed}`);
process.exit(failed ? 1 : 0);
