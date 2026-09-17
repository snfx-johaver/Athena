// Proof that tests/helpers/restoreFile.js actually restores a file when the
// write fails -- and actually fails loudly when it cannot.
//
// WHY THIS FILE HAS TO INJECT FAILURES
//
// The defect this helper exists for is a Windows/OneDrive one: writeFileSync
// throwing `UNKNOWN errno -4094` because the sync client holds a transient
// lock. CI runs on Linux, where that cannot happen. So a test that merely
// restored a file on a healthy filesystem would pass identically against the
// old one-shot `fs.writeFileSync(ENGINE, original, 'utf8')` -- it would prove
// nothing about the fix and would go green forever on the platform that cannot
// reproduce the bug. The only honest instrument is an injected writer that
// fails on demand.
//
// EVERY ASSERTION IS PAIRED WITH A CONTROL THAT MUST FAIL. A retry test that
// only ever sees a writer which eventually succeeds cannot tell "retries
// worked" from "retries were never needed"; a message test that only looks at
// the failure path cannot tell "printed on failure" from "printed always". So
// each capability below is asserted twice, once where it must hold and once
// where it must not.
//
// Run: node tests/mutation-restore-helper.js
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HELPER = path.join(__dirname, 'helpers', 'restoreFile.js');
const { writeFileVerified, restoreFile, writeMutation } = require(HELPER);

let failures = 0;
let checks = 0;
function ok(cond, label, detail) {
  checks++;
  if (cond) { console.log('  \u2713 ' + label); return; }
  failures++;
  console.log('  \u2717 ' + label);
  if (detail) console.log('      ' + detail);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-helper-'));
const target = path.join(tmpDir, 'engine.js');
const ORIGINAL = 'const backward = differing.filter(d => d.claimed <= d.published);\n';
const MUTANT = 'const backward = [];\n';

// A writer that throws on its first `failures` calls and then behaves. Models
// the OneDrive lock: transient, and gone by the time the retry lands.
function flakyFs(failCount, opts = {}) {
  const state = { writes: 0, reads: 0, sleeps: [] };
  return {
    state,
    io: {
      writeFileSync(file, content, enc) {
        state.writes++;
        if (state.writes <= failCount) {
          const err = new Error(`UNKNOWN: unknown error, open '${file}'`);
          err.code = 'UNKNOWN';
          err.errno = -4094;
          throw err;
        }
        if (opts.silentNoOp) return; // write "succeeds", nothing lands
        return fs.writeFileSync(file, content, enc);
      },
      readFileSync(file, enc) {
        state.reads++;
        return enc ? fs.readFileSync(file, enc) : fs.readFileSync(file);
      },
    },
    sleep(ms) { state.sleeps.push(ms); },
  };
}

console.log('\nmutation-restore-helper');
console.log('\u2500'.repeat(60));

// ---------------------------------------------------------------------------
// 1. A transient failure must still end with the ORIGINAL on disk.
// ---------------------------------------------------------------------------
console.log('\n  --- retry: a transient write failure must not strand the mutant ---');

{
  fs.writeFileSync(target, MUTANT, 'utf8');
  const flaky = flakyFs(3);
  let exited = null;
  const res = restoreFile(target, ORIGINAL, {
    fs: flaky.io,
    sleep: flaky.sleep,
    exit: (code) => { exited = code; },
    log: () => {},
  });

  ok(res.ok && fs.readFileSync(target, 'utf8') === ORIGINAL,
    'restores the file after 3 consecutive write failures',
    `ok=${res.ok}, on disk: ${JSON.stringify(fs.readFileSync(target, 'utf8'))}`);
  ok(exited === null,
    'does not exit when the retry eventually succeeds',
    `exit was called with ${exited}`);
  ok(flaky.state.writes === 4 && res.attempts === 4,
    'retried exactly until it worked -- 4 writes, 4 attempts',
    `writes=${flaky.state.writes} attempts=${res.attempts}`);
  ok(flaky.state.sleeps.length === 3 && flaky.state.sleeps.every((m) => m > 0),
    'backs off between attempts rather than spinning',
    `sleeps=${JSON.stringify(flaky.state.sleeps)}`);

  // THE CONTROL. The same assertions against a writer that never recovers must
  // NOT report a restore. Without this, "ok === true" could just be the
  // helper's default.
  fs.writeFileSync(target, MUTANT, 'utf8');
  const doomed = flakyFs(Infinity);
  let doomedExit = null;
  const bad = restoreFile(target, ORIGINAL, {
    fs: doomed.io,
    sleep: doomed.sleep,
    exit: (code) => { doomedExit = code; },
    log: () => {},
  });

  ok(bad.ok === false,
    'CONTROL: a writer that never recovers is NOT reported as restored',
    'the helper claimed success against a write that always threw');
  ok(doomedExit === 1,
    'CONTROL: a permanent failure exits non-zero',
    `exit was called with ${doomedExit}`);
  ok(fs.readFileSync(target, 'utf8') === MUTANT,
    'CONTROL: the mutant is still on disk, which is exactly why it must exit non-zero',
    'the control did not actually leave the file mutated, so it proves nothing');
  ok(doomed.state.writes === bad.attempts && bad.attempts > 1 && bad.attempts <= 16,
    'the retry budget is bounded, not infinite',
    `writes=${doomed.state.writes} attempts=${bad.attempts}`);
}

// ---------------------------------------------------------------------------
// 2. A write that does not throw but does not land is still a failure.
//    This is the silent half of the bug and the reason for the read-back.
// ---------------------------------------------------------------------------
console.log('\n  --- read-back: a write that silently does not land is a failure ---');

{
  fs.writeFileSync(target, MUTANT, 'utf8');
  const liar = flakyFs(0, { silentNoOp: true });
  const res = writeFileVerified(target, ORIGINAL, {
    fs: liar.io, sleep: liar.sleep, attempts: 3,
  });

  ok(res.ok === false && res.mismatch === true,
    'a writeFileSync that returns cleanly without writing is caught by the read-back',
    `ok=${res.ok} mismatch=${res.mismatch} -- "did not throw" was accepted as "landed"`);
  ok(res.error === null,
    'and it is reported as a mismatch, not as a phantom exception',
    `error=${res.error && res.error.message}`);
  ok(liar.state.reads >= 3,
    'the read-back actually happens on every attempt',
    `reads=${liar.state.reads}`);

  // THE CONTROL. Same code path, a writer that really writes: must pass, and
  // must pass on the FIRST attempt, or "ok" above was decided by the retry
  // budget rather than by the comparison.
  fs.writeFileSync(target, MUTANT, 'utf8');
  const honest = flakyFs(0);
  const good = writeFileVerified(target, ORIGINAL, {
    fs: honest.io, sleep: honest.sleep, attempts: 3,
  });
  ok(good.ok === true && good.attempts === 1 && honest.state.sleeps.length === 0,
    'CONTROL: a writer that really writes passes on the first attempt, no sleeps',
    `ok=${good.ok} attempts=${good.attempts} sleeps=${honest.state.sleeps.length}`);
}

// ---------------------------------------------------------------------------
// 3. The failure message has to be usable by a human at 23:00.
// ---------------------------------------------------------------------------
console.log('\n  --- the message: names the file and the exact repair command ---');

{
  fs.writeFileSync(target, MUTANT, 'utf8');
  const doomed = flakyFs(Infinity);
  const lines = [];
  restoreFile(target, ORIGINAL, {
    fs: doomed.io,
    sleep: doomed.sleep,
    exit: () => {},
    log: (l) => lines.push(String(l)),
    attempts: 2,
  });
  const text = lines.join('\n');

  ok(text.includes(target),
    'the message names the exact file that is still mutated',
    text || '(nothing was printed at all)');
  ok(/git checkout -- /.test(text),
    'the message gives the git checkout command that repairs it',
    text);
  ok(/UNKNOWN/.test(text),
    'the message quotes the underlying error rather than swallowing it',
    text);
  ok(/STILL MUTATED/.test(text),
    'the message says the file is still mutated, so no reader treats the run as clean',
    text);

  // THE CONTROL. A successful restore must print NONE of that. A banner that
  // always fires is noise, and noise is ignored exactly when it matters.
  fs.writeFileSync(target, MUTANT, 'utf8');
  const quiet = [];
  restoreFile(target, ORIGINAL, { log: (l) => quiet.push(String(l)), exit: () => {} });
  ok(quiet.length === 0,
    'CONTROL: a successful restore prints nothing',
    `printed ${quiet.length} line(s): ${quiet.join(' | ')}`);
}

// ---------------------------------------------------------------------------
// 4. writeMutation throws instead of exiting, so the caller's `finally` still
//    gets to restore.
// ---------------------------------------------------------------------------
console.log('\n  --- writeMutation: fails by throwing, so the restore still runs ---');

{
  const doomed = flakyFs(Infinity);
  let threw = null;
  let finallyRan = false;
  try {
    try {
      writeMutation(target, MUTANT, { fs: doomed.io, sleep: doomed.sleep, attempts: 2 });
    } finally {
      finallyRan = true;
    }
  } catch (e) {
    threw = e;
  }

  ok(threw !== null && threw.mutationWriteFailed === true,
    'a mutation write that cannot land throws',
    'it returned normally, so the harness would grade a guard against unmutated source');
  ok(finallyRan === true,
    'the throw leaves the caller\'s finally free to restore',
    'the finally did not run');

  // THE CONTROL: a mutation write that lands must NOT throw.
  let control = null;
  try {
    writeMutation(target, MUTANT);
  } catch (e) { control = e; }
  ok(control === null && fs.readFileSync(target, 'utf8') === MUTANT,
    'CONTROL: a mutation write that lands does not throw',
    control ? control.message : 'the mutation did not reach disk');
}

// ---------------------------------------------------------------------------
// 4b. A mutation write that HALF-LANDS must not strand a damaged file.
//
//     A failed mutation write is not reliably a no-op: writeFileSync can
//     truncate the file and then fail, leaving bytes that are neither the
//     original nor the intended mutant. Only 9 of the 26 harnesses have a
//     `finally`, so for most of them writeMutation's throw is the last code
//     that runs before the process dies. `restoreTo` makes that throw repair
//     the file on its way out.
// ---------------------------------------------------------------------------
console.log('\n  --- writeMutation({ restoreTo }): a half-landed mutation is repaired ---');

// A writer that damages the file and THEN throws, but only for the mutant.
// The repair write is allowed through -- exactly the OneDrive case, where the
// lock has cleared by the time the retry lands.
function halfLandingFs(badContent) {
  const state = { damaged: 0, repaired: 0 };
  return {
    state,
    io: {
      writeFileSync(file, content, enc) {
        if (content === badContent) {
          state.damaged++;
          fs.writeFileSync(file, 'HALF-WRITTEN GARBAGE\n', 'utf8');
          const err = new Error(`UNKNOWN: unknown error, open '${file}'`);
          err.code = 'UNKNOWN';
          err.errno = -4094;
          throw err;
        }
        state.repaired++;
        return fs.writeFileSync(file, content, enc);
      },
      readFileSync(file, enc) { return enc ? fs.readFileSync(file, enc) : fs.readFileSync(file); },
    },
    sleep() {},
  };
}

{
  fs.writeFileSync(target, ORIGINAL, 'utf8');
  const half = halfLandingFs(MUTANT);
  let threw = null;
  let exited = null;
  try {
    writeMutation(target, MUTANT, {
      fs: half.io,
      sleep: half.sleep,
      attempts: 2,
      restoreTo: ORIGINAL,
      exit: (code) => { exited = code; },
      log: () => {},
    });
  } catch (e) { threw = e; }

  ok(half.state.damaged > 0,
    'the injected writer really did damage the file, so this has teeth',
    'nothing was ever half-written, so the repair had nothing to repair');
  ok(fs.readFileSync(target, 'utf8') === ORIGINAL,
    'a half-landed mutation write leaves the ORIGINAL on disk, not the damage',
    'on disk: ' + JSON.stringify(fs.readFileSync(target, 'utf8').slice(0, 40)));
  ok(threw !== null && threw.mutationWriteFailed === true,
    'and it still throws, so the mutant is never graded as applied',
    'it returned normally');
  ok(exited === null,
    'a repair that succeeds does not bring the run down',
    'exit was called with ' + exited);
}

// THE CONTROL: without restoreTo the damage stays on disk. This is the exact
// case the option exists for -- if this control also came back clean, the
// assertion above would be measuring the filesystem, not the helper.
{
  fs.writeFileSync(target, ORIGINAL, 'utf8');
  const half = halfLandingFs(MUTANT);
  try {
    writeMutation(target, MUTANT, { fs: half.io, sleep: half.sleep, attempts: 2 });
  } catch (e) { /* expected */ }

  ok(fs.readFileSync(target, 'utf8') !== ORIGINAL,
    'CONTROL: without restoreTo the damaged file IS left behind',
    'the file came back clean by itself, so restoreTo is not what repaired it');
}

// THE CONTROL: a repair that cannot land must bring the run down rather than
// unwind quietly over a damaged file.
{
  fs.writeFileSync(target, ORIGINAL, 'utf8');
  const doomed = flakyFs(Infinity);
  let exited = null;
  const logged = [];
  try {
    writeMutation(target, MUTANT, {
      fs: doomed.io,
      sleep: doomed.sleep,
      attempts: 2,
      restoreTo: ORIGINAL,
      exit: (code) => { exited = code; },
      log: (l) => logged.push(l),
    });
  } catch (e) { /* expected */ }

  ok(exited === 1,
    'CONTROL: a repair that cannot land exits non-zero',
    'exit was called with ' + exited);
  ok(logged.join('\n').includes('git checkout --'),
    'CONTROL: and still names the repair command',
    'the banner never mentioned git checkout');
}

// ---------------------------------------------------------------------------
// 5. Buffer content is compared byte-for-byte, not through a utf8 round trip.
//    kometa-galaxy holds its original as a Buffer; a string/Buffer `===` would
//    be false forever and the helper would "retry" its way to a false failure.
// ---------------------------------------------------------------------------
console.log('\n  --- Buffer content ---');

{
  const bin = path.join(tmpDir, 'bin.dat');
  const buf = Buffer.from([0x00, 0xff, 0x10, 0x00, 0x7f]);
  const res = writeFileVerified(bin, buf);
  ok(res.ok === true && res.attempts === 1 && fs.readFileSync(bin).equals(buf),
    'a Buffer verifies on the first attempt',
    `ok=${res.ok} attempts=${res.attempts}`);

  // THE CONTROL: a Buffer whose write does not land must still be caught.
  const liar = flakyFs(0, { silentNoOp: true });
  const bad = writeFileVerified(bin, Buffer.from([0x01, 0x02]), {
    fs: liar.io, sleep: liar.sleep, attempts: 2,
  });
  ok(bad.ok === false && bad.mismatch === true,
    'CONTROL: a Buffer write that does not land is caught by the same comparison',
    `ok=${bad.ok} mismatch=${bad.mismatch}`);
}

// ---------------------------------------------------------------------------
// 6. PROCESS LEVEL. Everything above injects `exit`, which means everything
//    above tests a function call, not an exit code. A harness that printed the
//    banner and then exited 0 would pass every check so far -- and would be
//    the exact failure this issue is about: a green run with a mutated engine
//    on disk. So run it for real, in a child, and read the status.
// ---------------------------------------------------------------------------
console.log('\n  --- process level: a failed restore must exit non-zero for real ---');

const CHILD = path.join(tmpDir, 'child.js');
const childSource = (mode) => `
'use strict';
const fs = require('fs');
const target = ${JSON.stringify(target)};
fs.writeFileSync(target, ${JSON.stringify(MUTANT)}, 'utf8');
${mode === 'doomed' ? `
// Break the write the same way OneDrive does, at the module boundary the
// helper actually calls through.
fs.writeFileSync = function () {
  const e = new Error("UNKNOWN: unknown error, open '" + target + "'");
  e.code = 'UNKNOWN'; e.errno = -4094;
  throw e;
};
` : ''}
const { restoreFile } = require(${JSON.stringify(HELPER)});
restoreFile(target, ${JSON.stringify(ORIGINAL)}, { attempts: 2, delayMs: 1 });
console.log('CHILD REACHED THE END');
`;

{
  fs.writeFileSync(CHILD, childSource('doomed'), 'utf8');
  const run = spawnSync(process.execPath, [CHILD], { encoding: 'utf8' });
  const out = String(run.stdout || '') + String(run.stderr || '');

  ok(run.status !== 0,
    'the process exits NON-ZERO when the restore cannot land',
    `exit status was ${run.status} -- a failed restore reported as a pass`);
  ok(!/CHILD REACHED THE END/.test(out),
    'and it stops there rather than carrying on to report results',
    'execution continued past a failed restore');
  ok(/git checkout -- /.test(out) && out.includes('engine.js'),
    'and it says which file to repair and how',
    out);
  ok(fs.readFileSync(target, 'utf8') === MUTANT,
    'the child really did leave the file mutated, so the check above has teeth',
    'the control did not reproduce the stranded-mutant state');

  // THE CONTROL: the same child with a working filesystem must exit 0, reach
  // the end, print none of the banner, and leave the ORIGINAL on disk.
  fs.writeFileSync(CHILD, childSource('healthy'), 'utf8');
  const good = spawnSync(process.execPath, [CHILD], { encoding: 'utf8' });
  const goodOut = String(good.stdout || '') + String(good.stderr || '');

  ok(good.status === 0 && /CHILD REACHED THE END/.test(goodOut),
    'CONTROL: with a working write the same child exits 0 and runs to the end',
    `status=${good.status} out=${goodOut}`);
  ok(!/git checkout -- /.test(goodOut),
    'CONTROL: and prints no repair banner',
    goodOut);
  ok(fs.readFileSync(target, 'utf8') === ORIGINAL,
    'CONTROL: and the original is what is left on disk',
    JSON.stringify(fs.readFileSync(target, 'utf8')));
}

fs.rmSync(tmpDir, { recursive: true, force: true });

console.log(`\n  ${checks - failures}/${checks} checks passed\n`);
process.exit(failures ? 1 : 0);
