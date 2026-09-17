// Durable writes for the mutation harnesses in tests/*.mutations.js.
//
// WHY THIS EXISTS
//
// Every mutation harness does the same dangerous thing: it overwrites a real
// engine under scripts/ or public/ with a deliberately broken copy, runs the
// guard, and then writes the original back. The restore is the only thing
// standing between a mutation run and a permanently sabotaged safety
// instrument checked into the repository.
//
// On a Windows checkout inside a OneDrive-synced folder that restore write can
// itself throw `UNKNOWN: unknown error` (errno -4094) because the sync client
// holds a transient lock on the file. It happened three times in one afternoon
// -- to pre-listener-trigger, release-tag-ancestry and asset-version-collision
// -- and each time the mutated source was left on disk. The next run of that
// harness then prints "BASELINE IS NOT GREEN" and exits 2, and `git status`
// shows a one-line source edit that reads like somebody meant it. The
// asset-version-collision case stranded this:
//
//     -  const backward = differing.filter(d => d.claimed <= d.published);
//     +  const backward = [];
//
// That is FLOOR 4 of collisionVerdict(). With it zeroed the guard does not go
// quiet -- it keeps printing "(N forward, 0 backward)" while the backward-bump
// detector is switched off. The output actively asserts there is nothing to
// find. That is the kind of diff a reviewer waves through.
//
// WHY `finally` WAS NOT THE ANSWER
//
// The obvious diagnosis -- "wrap the restore in try/finally" -- was made, and
// is wrong. `finally` was already present in 11 of the 26 harnesses, including
// both asset-version-collision and release-tag-ancestry, and both stranded
// anyway. The restore write is *itself* the statement that throws, so the
// exception propagates straight out of the `finally` block and the process
// dies with the mutation on disk. `finally` guarantees the restore is
// ATTEMPTED. It cannot guarantee the restore SUCCEEDS. Several harnesses even
// carried a comment claiming otherwise ("Unconditional: an aborted run must
// never leave the engine edited"); on this filesystem that comment was a
// confident lie, and a confident lie is what stops the next reader looking.
//
// WHAT THIS DOES INSTEAD
//
//   1. WRITE, THEN READ BACK AND COMPARE. "fs.writeFileSync did not throw" and
//      "the bytes I wanted are on disk" are different claims. Only the second
//      one is worth anything here, so only the second one is accepted.
//   2. RETRY WITH BACKOFF. The lock is transient -- tens to hundreds of
//      milliseconds -- so a bounded retry converts a hard failure into a pause.
//      The sleep is synchronous on purpose: every harness in this directory is
//      straight-line synchronous code, frequently inside a `finally`, where
//      there is no event loop turn left to await.
//   3. FAIL LOUD AND NON-ZERO. If the restore still cannot land, the run names
//      the exact file, tells the operator the exact `git checkout --` command
//      that repairs it, and exits non-zero. A failed restore must never be
//      reported as a pass -- a green run that left the engine mutated is worse
//      than a red one, because nobody goes looking.
//
// The retry budget below (8 attempts, ~25ms doubling to a 400ms cap, ~2.2s of
// total patience) is sized for a sync-client lock, not for a file somebody has
// open in an editor. If it is exhausted, something is genuinely wrong and the
// operator needs to know rather than wait longer.
//
// Every entry point takes an optional `opts` bag so the test that proves this
// module works can inject a failing writer, a fake clock and a fake exit. That
// injection is not a nicety: CI runs on Linux, where the OneDrive lock cannot
// reproduce, so an injected-failure test is the ONLY way this fix is covered by
// the suite that exists to protect it.

'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_ATTEMPTS = 8;
const DEFAULT_DELAY_MS = 25;
const MAX_DELAY_MS = 400;

const ROOT = path.join(__dirname, '..', '..');

// A synchronous sleep. Atomics.wait on a SharedArrayBuffer is the only way to
// block this thread without burning CPU; a busy-wait on Date.now() would keep
// the process hot and, more to the point, would not yield the file handle the
// sync client is waiting to release.
function sleepSync(ms) {
  if (!(ms > 0)) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function backoffFor(attemptIndex, base) {
  return Math.min(base * Math.pow(2, attemptIndex), MAX_DELAY_MS);
}

function describe(file) {
  const rel = path.relative(ROOT, file);
  return rel && !rel.startsWith('..') ? rel.split(path.sep).join('/') : file;
}

// Write `content` to `file`, read it back, and compare. Retries a bounded
// number of times. Returns a result object; never throws for a write failure,
// so callers decide how loud to be.
//
// Result: { ok, attempts, error, mismatch }
//   error    -- the last exception thrown by write or read-back, if any
//   mismatch -- true when a write reported success but the bytes on disk did
//               not match, which is the silent failure mode this exists for
function writeFileVerified(file, content, opts = {}) {
  const io = opts.fs || fs;
  const sleep = opts.sleep || sleepSync;
  const attempts = opts.attempts || DEFAULT_ATTEMPTS;
  const delayMs = opts.delayMs === undefined ? DEFAULT_DELAY_MS : opts.delayMs;
  // Buffer content is compared byte-for-byte rather than through a utf8 round
  // trip. kometa-galaxy holds its original as a Buffer, and a string/Buffer
  // `===` would be false forever -- a verification that can never pass is not
  // a verification, it is a hang with a retry budget.
  const binary = Buffer.isBuffer(content);
  const matches = (readBack) => (binary ? content.equals(readBack) : readBack === content);

  let error = null;
  let mismatch = false;

  for (let i = 0; i < attempts; i += 1) {
    error = null;
    mismatch = false;

    try {
      if (binary) io.writeFileSync(file, content);
      else io.writeFileSync(file, content, 'utf8');
      const readBack = binary ? io.readFileSync(file) : io.readFileSync(file, 'utf8');
      if (matches(readBack)) return { ok: true, attempts: i + 1, error: null, mismatch: false };
      mismatch = true;
    } catch (e) {
      error = e;
    }

    if (i < attempts - 1) sleep(backoffFor(i, delayMs));
  }

  return { ok: false, attempts, error, mismatch };
}

function failureLines(file, result, what) {
  const rel = describe(file);
  const reason = result.error
    ? `${result.error.code ? `${result.error.code}: ` : ''}${result.error.message}`
    : 'the write reported success but the bytes on disk did not match';

  return [
    '',
    '!'.repeat(78),
    `  ${what}`,
    '',
    `  file   : ${file}`,
    `  reason : ${reason}`,
    `  tried  : ${result.attempts} attempt(s) with backoff`,
    '',
    '  THE FILE ON DISK IS STILL MUTATED. Nothing this run printed is a pass.',
    '  Repair it before doing anything else:',
    '',
    `      git checkout -- "${rel}"`,
    '',
    '!'.repeat(78),
    '',
  ];
}

// Restore `file` to `content`, or bring the whole run down.
//
// Used for the restore write at the end of a mutation (and in the `finally`
// backstop). It never throws: an exception here would just propagate out of a
// `finally` exactly the way the original bug did. It either succeeds or it
// terminates the process with a non-zero status after saying precisely what
// broke and how to fix it.
function restoreFile(file, content, opts = {}) {
  const result = writeFileVerified(file, content, opts);
  if (result.ok) return result;

  const log = opts.log || console.error;
  const exit = opts.exit || process.exit;

  for (const line of failureLines(file, result, 'COULD NOT RESTORE A MUTATED SOURCE FILE')) log(line);
  exit(1);
  return result;
}

// Apply a mutation (or any other scratch write) with the same verification.
//
// Throws on final failure rather than exiting, because the caller is inside the
// try half of a try/finally and the restore still has to run. A mutation that
// did not land would otherwise be scored against unmutated source and reported
// as MISSED -- a false accusation rather than a stranded file, but still a lie.
//
// `opts.restoreTo` closes the half-landed case. A failed mutation write is NOT
// reliably a no-op: writeFileSync can truncate the file and then fail, or the
// bytes can fail their read-back, leaving a file that is neither the original
// nor the intended mutant. Only 9 of the 26 harnesses have a `finally`, so for
// most of them this throw is the last code that runs before the process dies.
// Callers that mutate a TRACKED source pass the original here and it is put
// back -- through restoreFile, so a repair that itself cannot land still fails
// loudly and non-zero instead of unwinding quietly over a damaged file.
// Callers that mutate a temp/sandbox copy omit it: nothing tracked is at risk.
function writeMutation(file, content, opts = {}) {
  const result = writeFileVerified(file, content, opts);
  if (result.ok) return result;

  if (opts.restoreTo !== undefined && opts.restoreTo !== null) {
    restoreFile(file, opts.restoreTo, opts);
  }

  const err = new Error(
    `could not write mutation to ${describe(file)} after ${result.attempts} attempt(s): `
    + (result.error ? result.error.message : 'the bytes on disk did not match what was written')
  );
  err.cause = result.error || null;
  err.mutationWriteFailed = true;
  throw err;
}

module.exports = { writeFileVerified, restoreFile, writeMutation, sleepSync, describe };
