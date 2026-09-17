#!/usr/bin/env node
'use strict';

// ---------------------------------------------------------------------------
// Mutation control for tests/frost-search-context-bound.js.
//
// That suite defends three properties that pull against each other -- bounded,
// recent, citable -- and the reason it needs a mutation harness more than most
// is that any ONE of them is trivially satisfiable by breaking the others.
// Delete every block and it is perfectly bounded. Keep every block and it is
// perfectly citable. So the mutants below are deliberately arranged as the
// cheap wins: each is a fix that would look like a fix.
//
// Tracked source is never touched; the copy lives in os.tmpdir() and the suite
// is pointed at it through SEARCH_CONTEXT_SRC. The md5 is checked before and
// after regardless.
//
// A mutation whose anchor does not match is a SURVIVOR, never a pass.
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

const SUITE = path.join(__dirname, 'frost-search-context-bound.js');
const TARGET = path.join(__dirname, '..', 'public', 'js', 'app.js');

let failures = 0;
function ok(cond, label, detail) {
  if (cond) { console.log('  \u2713 ' + label); return; }
  failures++;
  console.log('  \u2717 ' + label);
  if (detail) console.log('      ' + detail);
}

console.log('frost-search-context-bound.mutations');

const ORIGINAL = fs.readFileSync(TARGET, 'utf8');
const BEFORE_MD5 = crypto.createHash('md5').update(fs.readFileSync(TARGET)).digest('hex');

ok(!ORIGINAL.includes('\r\n'),
  'app.js has LF line endings, so the multi-line anchors can match',
  'found CRLF -- check .gitattributes (* text=auto eol=lf) and re-checkout');

const MUTANTS = [
  {
    name: 'THE SHIPPED BUG: never run the bounding pass',
    why: 'every block stays full forever and the whole history is resent on '
       + 'every turn -- measured at ~16,000 tokens after 40 searches',
    from: '        boundSearchContext();',
    to: '',
  },
  {
    name: 'THE CHEAP WIN: delete evicted blocks instead of compacting them',
    why: 'perfectly bounded, and the assistant can no longer name a source it '
       + 'cited three turns ago. Forgetting reads as broken in a way that '
       + 'being slow does not',
    from: '            e.msg.content = e.compact;',
    to: "            e.msg.content = '';",
  },
  {
    name: 'compact to something that is not smaller',
    why: 'compaction that compacts nothing: the pass runs, the bookkeeping is '
       + 'correct, every structural assertion holds, and the cost is unchanged',
    from: '            e.msg.content = e.compact;',
    to: '            e.msg.content = e.msg.content;',
  },
  {
    name: 'evict on the SAME turn the search was injected',
    why: 'the block carries "use these results to answer" -- evicting it '
       + 'immediately tells the model to answer from results it never saw',
    from: '      var SEARCH_CONTEXT_FULL_TURNS = 2;',
    to: '      var SEARCH_CONTEXT_FULL_TURNS = 0;',
  },
  {
    name: 'compact but never CAP the references',
    why: 'slower unbounded growth is still unbounded. This is the mutant that '
       + 'a flatness check at one density would miss',
    from: '      var SEARCH_CONTEXT_MAX_REFS = 3;',
    to: '      var SEARCH_CONTEXT_MAX_REFS = 100000;',
  },
  {
    name: 'keep no references at all',
    why: 'a cap of zero makes eviction indistinguishable from deletion, which '
       + 'is the failure the compact form exists to avoid',
    from: '      var SEARCH_CONTEXT_MAX_REFS = 3;',
    to: '      var SEARCH_CONTEXT_MAX_REFS = 0;',
  },
  {
    name: 'never actually remove the over-cap references from chatHistory',
    why: 'the bookkeeping array shrinks and the history does not -- the pass '
       + 'reports itself as working while the cost keeps accumulating',
    from: '          if (at !== -1) chatHistory.splice(at, 1);',
    to: '',
  },
  {
    name: 'evict by position instead of by identity',
    why: 'other messages are pushed between searches, so a positional guess '
       + 'removes somebody else -- here, the system prompt',
    from: '          var at = chatHistory.indexOf(drop.msg);',
    to: '          var at = 0;',
  },
  {
    name: 'drop the URLs from the compact reference',
    why: 'the titles alone are not citable. The point of keeping a reference '
       + 'is that the model can still say WHERE something came from',
    from: "            + ' (' + String((r && r.url) || '').slice(0, SEARCH_REF_URL_CHARS) + ')\\n';",
    to: "            + '\\n';",
  },
  {
    name: 'bound the conversation instead of the search context',
    why: 'search results are recoverable by searching again; the user\'s own '
       + 'messages are not recoverable at all',
    from: '        boundSearchContext();',
    to: '        boundSearchContext();\n        while (chatHistory.length > 8) chatHistory.splice(1, 1);',
  },
];

// ---------------------------------------------------------------------------
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fscb-mut-'));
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
    env: Object.assign({}, process.env, { SEARCH_CONTEXT_SRC: file }),
    encoding: 'utf8',
  });

  const died = run.status !== 0;
  if (died) killed++;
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

{
  const file = path.join(tmpDir, 'app.js');
  writeMutation(file, ORIGINAL);
  const run = spawnSync(process.execPath, [SUITE], {
    env: Object.assign({}, process.env, { SEARCH_CONTEXT_SRC: file }),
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
console.log('frost-search-context-bound.mutations: all checks passed');
