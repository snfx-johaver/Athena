#!/usr/bin/env node
'use strict';

// ---------------------------------------------------------------------------
// Mutation control for tests/frost-search-body-deadline.js.
//
// A guard nothing can kill is decoration. This harness writes each defect that
// suite claims to catch back into a COPY of public/js/app.js and requires the
// suite to go red against it.
//
// It matters especially here, because the defect being guarded is a guard that
// LOOKED correct: a real AbortController, a real timer, a real abort, arranged
// so that the deadline ended before the slow part of the request began. Every
// mutant below leaves a file that still reads as bounded.
//
// Tracked source is never touched: the copy lives in os.tmpdir() and the suite
// is pointed at it through SEARCH_BODY_DEADLINE_SRC, so no crash can leave
// public/js/app.js mutated. The md5 is taken before and after anyway --
// "should not have been modified" and "was not modified" are different claims.
//
// A mutation whose anchor does not match is a SURVIVOR, never a pass. Mutating
// nothing and then observing green is the one failure mode that would make
// this file a decoration about decorations.
// ---------------------------------------------------------------------------

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
// The writes below land on a COPY under a temp dir, never on the tracked
// source, so they use writeMutation (verify + retry, throw on failure) rather
// than restoreFile (verify + retry, then print `git checkout --` and exit).
const { writeMutation } = require('./helpers/restoreFile');

const SUITE = path.join(__dirname, 'frost-search-body-deadline.js');
const TARGET = path.join(__dirname, '..', 'public', 'js', 'app.js');

let failures = 0;
function ok(cond, label, detail) {
  if (cond) { console.log('  \u2713 ' + label); return; }
  failures++;
  console.log('  \u2717 ' + label);
  if (detail) console.log('      ' + detail);
}

console.log('frost-search-body-deadline.mutations');

const ORIGINAL = fs.readFileSync(TARGET, 'utf8');
const BEFORE_MD5 = crypto.createHash('md5').update(fs.readFileSync(TARGET)).digest('hex');

ok(!ORIGINAL.includes('\r\n'),
  'app.js has LF line endings, so the multi-line anchors can match',
  'found CRLF -- check .gitattributes (* text=auto eol=lf) and re-checkout');

const MUTANTS = [
  {
    name: 'THE SHIPPED BUG: disarm the deadline when the HEADERS arrive',
    why: 'this is the exact pre-fix shape. A real controller, a real timer and '
       + 'a real abort, all switched off before the body -- the slow half -- '
       + 'is read. The file still reads as bounded and is not',
    from: '        return fetch(url, withSignal).then(function(response) {\n'
        + '          return response.json();',
    to: '        return fetch(url, withSignal).then(function(response) {\n'
      + '          clearTimeout(timer);\n'
      + '          return response.json();',
  },
  {
    name: 'hand the caller a Response instead of the parsed body',
    why: 'a helper that returns a Response invites the body to be read outside '
       + 'the deadline, which is how the defect got in the first time',
    from: '        return fetch(url, withSignal).then(function(response) {\n'
        + '          return response.json();\n'
        + '        }).then(function(data) {',
    to: '        return fetch(url, withSignal).then(function(response) {\n'
      + '          return response;\n'
      + '        }).then(function(data) {',
  },
  {
    name: 'read the body at the call site, outside the helper',
    why: 'the helper stays perfect and the guard is bypassed by the one line '
       + 'that consumes it -- every behavioural arm about the HELPER passes',
    from: '        }, SEARCH_DEADLINE_MS)\n        .then(function(data) {',
    to: '        }, SEARCH_DEADLINE_MS)\n'
      + '        .then(function(r) { return r.json(); })\n'
      + '        .then(function(data) {',
  },
  {
    name: 'never arm the timer',
    why: 'the most comfortable way for this fix to become decorative: the '
       + 'helper is called, the signal is passed, and nothing ever aborts',
    from: '        var timedOut = false;\n        var timer = setTimeout(function() {',
    to: '        var timedOut = false;\n        var timer = null; var unused = (function() {',
  },
  {
    name: 'drop the signal, so the abort cannot reach the body stream',
    why: 'without a signal on the request the deadline can only stop WAITING '
       + 'for the body -- it cannot end the read, and the socket leaks',
    from: '        withSignal.signal = controller.signal;',
    to: '        withSignal.signal = undefined;',
  },
  {
    name: 'tighten the deadline to 1ms',
    why: 'THE TRAP. Every trickle is bounded and every healthy search is cut '
       + 'off, and nothing looks broken because the turn still answers',
    from: 'var SEARCH_DEADLINE_MS = 10000;',
    to: 'var SEARCH_DEADLINE_MS = 1;',
  },
  {
    name: 'drop the timedOut flag and trust abort(reason) alone',
    why: 'the one-argument form of abort() is NEWER than AbortController '
       + 'itself; on an older engine the body read rejects with a generic '
       + 'AbortError and our own expiry stops being identifiable as ours',
    from: "          if (timedOut && err && err.name === 'AbortError') throw searchTimeoutError(url, timeoutMs);",
    to: '',
  },
];

// ---------------------------------------------------------------------------
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsbd-mut-'));
let killed = 0;

for (const m of MUTANTS) {
  const idx = ORIGINAL.indexOf(m.from);
  if (idx === -1) {
    ok(false, 'SURVIVOR (anchor did not match): ' + m.name,
      'the mutation was never applied, so the suite passing proves NOTHING. '
      + 'The anchor has drifted from app.js -- update it rather than deleting '
      + 'this mutant.');
    continue;
  }
  if (ORIGINAL.indexOf(m.from, idx + 1) !== -1) {
    ok(false, 'AMBIGUOUS anchor: ' + m.name,
      'matches more than once, so which site was mutated is not knowable');
    continue;
  }

  const mutated = ORIGINAL.slice(0, idx) + m.to + ORIGINAL.slice(idx + m.from.length);
  const file = path.join(tmpDir, 'app.js');
  writeMutation(file, mutated);

  const run = spawnSync(process.execPath, [SUITE], {
    env: Object.assign({}, process.env, { SEARCH_BODY_DEADLINE_SRC: file }),
    encoding: 'utf8',
  });

  const died = run.status !== 0;
  if (died) killed++;
  // Record, BY NAME, which checks died. "the suite went red" is a weaker
  // claim than "these named assertions went red", and only the second one
  // tells the next reader whether the right guard is doing the work.
  const deadChecks = String(run.stdout || '').split('\n')
    .filter((l) => l.includes('\u2717'))
    .map((l) => l.replace(/^\s*\u2717\s*/, '').trim());
  ok(died, 'killed: ' + m.name,
    died ? undefined : 'the suite PASSED against this defect. ' + m.why);
  if (died) {
    for (const c of deadChecks) console.log('        \u2020 ' + c);
  }
}

ok(killed === MUTANTS.length,
  `all ${MUTANTS.length} mutants killed`,
  `${MUTANTS.length - killed} survived`);

// The control. Without it, a suite that is red for an unrelated reason would
// report a perfect kill score.
{
  const file = path.join(tmpDir, 'app.js');
  writeMutation(file, ORIGINAL);
  const run = spawnSync(process.execPath, [SUITE], {
    env: Object.assign({}, process.env, { SEARCH_BODY_DEADLINE_SRC: file }),
    encoding: 'utf8',
  });
  ok(run.status === 0,
    'control: the suite PASSES against the unmutated copy',
    'every kill above is meaningless if the suite is red on clean source:\n      '
    + String(run.stdout || '').split('\n').filter((l) => l.includes('\u2717')).join('\n      '));
}

fs.rmSync(tmpDir, { recursive: true, force: true });

const AFTER_MD5 = crypto.createHash('md5').update(fs.readFileSync(TARGET)).digest('hex');
ok(AFTER_MD5 === BEFORE_MD5,
  'public/js/app.js is byte-for-byte unchanged by this harness',
  `md5 ${BEFORE_MD5} -> ${AFTER_MD5}`);

console.log(`\nmutants ${killed}/${MUTANTS.length} killed   failed ${failures}`);
if (failures) process.exit(1);
console.log('frost-search-body-deadline.mutations: all checks passed');
