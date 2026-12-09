#!/usr/bin/env node
'use strict';

// ---------------------------------------------------------------------------
// Mutation control for tests/frost-search-deadline.js.
//
// A suite that passes proves nothing on its own; it has to be capable of
// failing. This harness writes each defect that suite claims to guard back
// into a COPY of public/js/app.js and requires the suite to go red against it.
//
// It matters more here than usual, because a deadline is the kind of guard
// that is easy to write and easy to write UNINSTALLED. A helper sitting beside
// an unchanged bare fetch(), a timer that is never armed, a constant tightened
// to nothing -- all three leave a codebase that looks bounded and is not, and
// all three are mutants below.
//
// Tracked source is never touched. The copy lives in os.tmpdir() and the suite
// is pointed at it through SEARCH_DEADLINE_SRC, so there is no window in which
// a crash leaves public/js/app.js mutated. The md5 is taken before and after
// anyway: "it should not have been modified" and "it was not modified" are
// different claims.
//
// A mutation whose anchor does not match is reported as a SURVIVOR, never as a
// pass. Silently mutating nothing and then observing the suite pass is the one
// failure mode that would make this whole file a decoration.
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

const SUITE = path.join(__dirname, 'frost-search-deadline.js');
const TARGET = path.join(__dirname, '..', 'public', 'js', 'app.js');

let failures = 0;
function ok(cond, label, detail) {
  if (cond) { console.log('  \u2713 ' + label); return; }
  failures++;
  console.log('  \u2717 ' + label);
  if (detail) console.log('      ' + detail);
}

console.log('frost-search-deadline.mutations');

const ORIGINAL = fs.readFileSync(TARGET, 'utf8');
const BEFORE_MD5 = crypto.createHash('md5').update(fs.readFileSync(TARGET)).digest('hex');

ok(!ORIGINAL.includes('\r\n'),
  'app.js has LF line endings, so the multi-line anchors can match',
  'found CRLF -- check .gitattributes (* text=auto eol=lf) and re-checkout');

// ---------------------------------------------------------------------------
// The mutants. Each is a defect the suite exists to catch, phrased as the
// plausible mistake rather than as arbitrary damage.
// ---------------------------------------------------------------------------
const MUTANTS = [
  {
    name: 'revert the call site to a bare, unbounded fetch()',
    why: 'THE SHIPPED BUG. The hang reaches no handler, so doChat() never '
       + 'runs and the composer stays disabled for the life of the page',
    from: "        searchJsonWithDeadline('/api/ai/search', {",
    to: "        fetch('/api/ai/search', {",
  },
  {
    name: 'leave the helper in place but never arm the timer',
    why: 'the most comfortable way for this fix to become decorative: the '
       + 'helper is called, the signal is passed, and nothing ever aborts',
    from: '        var timedOut = false;\n        var timer = setTimeout(function() {',
    to: '        var timedOut = false;\n        var timer = null; var unused = (function() {',
  },
  {
    name: 'tighten the deadline to 1ms',
    why: 'THE TRAP. Every hang is bounded and every healthy search is cut '
       + 'off, and nothing looks broken because the turn still answers',
    from: 'var SEARCH_DEADLINE_MS = 10000;',
    to: 'var SEARCH_DEADLINE_MS = 1;',
  },
  {
    name: 'report an expired deadline as a search failure',
    why: '"Search failed" sends the owner to debug an unreachable SearXNG. '
       + 'A slow one is a different investigation with a different fix',
    from: "          ? '\ud83d\udd0d Search timed out \u2014 answering without web context.'",
    to: "          ? '\ud83d\udd0d Search failed \u2014 answering without web context.'",
  },
  {
    name: 'relabel every rejection a timeout',
    why: 'the mirror-image lie: inventing a deadline expiry that never '
       + 'happened, which hides a genuinely dead backend',
    from: "        var deadlineExpired = Boolean(err) && err.name === 'FrostTimeoutError';",
    to: '        var deadlineExpired = true;',
  },
  {
    name: 'drop the timedOut flag and trust abort(reason) alone',
    why: 'the one-argument form of abort() is NEWER than AbortController '
       + 'itself; an older engine rejects with a generic AbortError and the '
       + 'expiry stops being identifiable as ours',
    from: "          if (timedOut && err && err.name === 'AbortError') throw searchTimeoutError(url, timeoutMs);",
    to: '',
  },
  {
    name: 'clear the timer on the success arm only',
    why: 'a timer left armed past a settled request keeps the closure alive '
       + 'and fires an abort at a controller whose work is already done',
    from: '        }, function(err) {\n          clearTimeout(timer);',
    to: '        }, function(err) {',
  },
  {
    name: 'push the search context even when the deadline expired',
    why: 'half a result set is worse than none -- the injected block tells '
       + 'the model to answer FROM these results',
    from: '          searchDiv.textContent = searchFailureSurface(err);',
    to: "          searchDiv.textContent = searchFailureSurface(err);\n          chatHistory.push({ role: 'system', content: 'Web search results for \"' + query + '\":\\n' });",
  },
  {
    name: 'write the failure surface through innerHTML again',
    why: 'the sink CI caught. Nothing is injectable while the strings are '
       + 'static literals, which is exactly why it survived review -- the '
       + 'sink decides the exposure, not the string that happens to be in it',
    from: '          searchDiv.textContent = searchFailureSurface(err);',
    to: '          searchDiv.innerHTML = searchFailureSurface(err);',
  },
];

// ---------------------------------------------------------------------------
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsd-mut-'));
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
    env: Object.assign({}, process.env, { SEARCH_DEADLINE_SRC: file }),
    encoding: 'utf8',
  });

  const died = run.status !== 0;
  if (died) killed++;
  ok(died, 'killed: ' + m.name,
    died ? undefined
         : 'the suite PASSED against this defect. ' + m.why);
}

ok(killed === MUTANTS.length,
  `all ${MUTANTS.length} mutants killed`,
  `${MUTANTS.length - killed} survived`);

// ---------------------------------------------------------------------------
// The control: an UNMUTATED copy must pass. Without this, a suite that is red
// for an unrelated reason would report a perfect kill score.
// ---------------------------------------------------------------------------
{
  const file = path.join(tmpDir, 'app.js');
  writeMutation(file, ORIGINAL);
  const run = spawnSync(process.execPath, [SUITE], {
    env: Object.assign({}, process.env, { SEARCH_DEADLINE_SRC: file }),
    encoding: 'utf8',
  });
  ok(run.status === 0,
    'control: the suite PASSES against the unmutated copy',
    'every kill above is meaningless if the suite is red on clean source:\n      '
    + String(run.stdout || '').split('\n').filter(l => l.includes('\u2717')).join('\n      '));
}

fs.rmSync(tmpDir, { recursive: true, force: true });

const AFTER_MD5 = crypto.createHash('md5').update(fs.readFileSync(TARGET)).digest('hex');
ok(AFTER_MD5 === BEFORE_MD5,
  'public/js/app.js is byte-for-byte unchanged by this harness',
  `md5 ${BEFORE_MD5} -> ${AFTER_MD5}`);

console.log(`\nmutants ${killed}/${MUTANTS.length} killed   failed ${failures}`);
if (failures) process.exit(1);
console.log('frost-search-deadline.mutations: all checks passed');
