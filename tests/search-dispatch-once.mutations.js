#!/usr/bin/env node
'use strict';

// ---------------------------------------------------------------------------
// Mutation control for tests/search-dispatch-once.js.
//
// A suite that passes proves nothing on its own; it has to be capable of
// failing. This harness writes each defect the suite claims to guard back into
// a COPY of public/js/app.js and requires the suite to go red against it.
//
// It never touches tracked source. The copy lives in os.tmpdir() and the suite
// is pointed at it through SEARCH_DISPATCH_SRC, which is why this harness is
// safe to enrol in test:unit while the older in-place harnesses are not: there
// is no window in which a crash leaves public/js/app.js mutated. The md5 of
// the real file is taken before and after anyway, because "it should not have
// been modified" and "it was not modified" are different claims.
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

const SUITE = path.join(__dirname, 'search-dispatch-once.js');
const TARGET = path.join(__dirname, '..', 'public', 'js', 'app.js');

let failures = 0;
function ok(cond, label, detail) {
  if (cond) { console.log('  \u2713 ' + label); return; }
  failures++;
  console.log('  \u2717 ' + label);
  if (detail) console.log('      ' + detail);
}

console.log('search-dispatch-once.mutations');

const ORIGINAL = fs.readFileSync(TARGET, 'utf8');
const BEFORE_MD5 = crypto.createHash('md5').update(fs.readFileSync(TARGET)).digest('hex');

// Anchors below are multi-line. Under CRLF every one of them would match
// nothing, every mutation would report SURVIVOR, and the cause would look like
// a code regression rather than a checkout artefact. .gitattributes pins this
// file to LF; assert it rather than debug it later.
ok(!ORIGINAL.includes('\r\n'),
  'app.js has LF line endings, so the multi-line anchors can match',
  'found CRLF -- check .gitattributes (* text=auto eol=lf) and re-checkout');

// ---------------------------------------------------------------------------
// The mutants. Each is a defect the suite exists to catch, phrased as the
// plausible mistake rather than as arbitrary damage.
// ---------------------------------------------------------------------------
const MUTANTS = [
  {
    name: 'restore the original .then().catch() with doChat() in BOTH handlers',
    why: 'the shipped bug: a synchronous throw in doChat escapes the success '
       + 'handler into the failure handler, which dispatches a second time',
    from: [
      '        }, function(err) {',
      '          if (clearGeneration !== historyClearGeneration) return;',
      "          recordActivity('search', 'Search', query, performance.now() - searchStarted, false);",
      '          searchDiv.textContent = searchFailureSurface(err);',
      '        })',
      '        .then(function() { if (clearGeneration === historyClearGeneration) doChat(); });',
    ].join('\n'),
    to: [
      '          doChat();',
      '        })',
      '        .catch(function(err) {',
      "          recordActivity('search', 'Search', query, performance.now() - searchStarted, false);",
      '          searchDiv.textContent = searchFailureSurface(err);',
      '          doChat();',
      '        });',
    ].join('\n'),
  },
  {
    name: 'delete the re-entrancy guard from doChat()',
    why: 'the guard is the part that generalises to every future call site',
    from: [
      '        if (chatInFlight) {',
      "          if (voiceOptions?.voiceInput) return Promise.reject(new Error('A chat turn is already in progress.'));",
      '          return;',
      '        }',
      '',
    ].join('\n'),
    to: '',
  },
  {
    name: 'guard on isStreaming instead of chatInFlight',
    why: 'THE TRAP. isStreaming is already true before the search, so this '
       + 'turns the double dispatch into NO dispatch -- the "too aggressive" arm',
    from: "        if (chatInFlight) {\n          if (voiceOptions?.voiceInput) return Promise.reject(new Error('A chat turn is already in progress.'));",
    to: "        if (isStreaming) {\n          if (voiceOptions?.voiceInput) return Promise.reject(new Error('A chat turn is already in progress.'));",
  },
  {
    name: 'never release the guard in endChatTurn()',
    why: 'a guard that never releases is a wedge, not a fix: the composer '
       + 'would accept exactly one chat turn per page load',
    from: '        chatInFlight = false;\n        isStreaming = false;',
    to: '        isStreaming = false;',
  },
  {
    name: 'drop the try/catch around doChatInner()',
    why: 'closing the double dispatch must not trade it for a stuck guard',
    from: [
      '        try {',
      '          return doChatInner(turn, controller, voiceOptions);',
      '        } catch (err) {',
    ].join('\n'),
    to: [
      '        doChatInner(turn, controller, voiceOptions);',
      '        if (false) {',
    ].join('\n'),
  },
  {
    name: 'report a RENDERING failure as a SEARCH failure',
    why: 'the lie the old .catch told: "the web is unreachable" and "one '
       + 'result was malformed" are different things to tell a user',
    from: "            searchDiv.textContent = '\ud83d\udd0d Couldn\\'t read the web results \u2014 answering without web context.';",
    to: "            searchDiv.textContent = '\ud83d\udd0d Search failed \u2014 answering without web context.';",
  },
  {
    name: 'swallow the search failure instead of reporting it',
    why: 'the fix must not become "dispatch once and say nothing" -- that '
       + 'passes a naive both-arms test while losing the surface entirely',
    from: '          searchDiv.textContent = searchFailureSurface(err);\n',
    to: '',
  },
  {
    name: 'promote third-party search snippets to system role',
    why: 'untrusted search content must not outrank system source policy',
    from: "var msg = { role: 'user', content: fullContent, searchContext: true };",
    to: "var msg = { role: 'system', content: fullContent, searchContext: true };",
  },
  {
    name: 'place search snippets after the current user question',
    why: 'the actual user request must remain the latest user message',
    from: 'chatHistory.splice(latestUserIndex < 0 ? chatHistory.length : latestUserIndex,\n'
        + '                0, contextMessage);',
    to: 'chatHistory.splice(latestUserIndex < 0 ? chatHistory.length : latestUserIndex + 1,\n'
        + '                0, contextMessage);',
  },
];

// ---------------------------------------------------------------------------
// Run the suite against a mutated copy. Killed == non-zero exit.
// ---------------------------------------------------------------------------
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdo-mut-'));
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
    env: Object.assign({}, process.env, { SEARCH_DISPATCH_SRC: file }),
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
    env: Object.assign({}, process.env, { SEARCH_DISPATCH_SRC: file }),
    encoding: 'utf8',
  });
  ok(run.status === 0,
    'control: the suite PASSES against the unmutated copy',
    'every kill above is meaningless if the suite is red on clean source:\n      '
    + String(run.stdout || '').split('\n').filter(l => l.includes('\u2717')).join('\n      '));
}

fs.rmSync(tmpDir, { recursive: true, force: true });

// ---------------------------------------------------------------------------
// Tracked source must be untouched. By construction it is -- nothing here ever
// opens it for writing -- but that is the claim, and the claim is the thing
// worth asserting.
// ---------------------------------------------------------------------------
const AFTER_MD5 = crypto.createHash('md5').update(fs.readFileSync(TARGET)).digest('hex');
ok(AFTER_MD5 === BEFORE_MD5,
  'public/js/app.js is byte-for-byte unchanged by this harness',
  `md5 ${BEFORE_MD5} -> ${AFTER_MD5}`);

console.log(`\nmutants ${killed}/${MUTANTS.length} killed   failed ${failures}`);
if (failures) process.exit(1);
console.log('search-dispatch-once.mutations: all checks passed');
