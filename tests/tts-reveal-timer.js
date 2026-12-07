'use strict';

/**
 * The TTS text reveal must never lose text.
 *
 * THE SYMPTOM. The owner reported that Frost "repeats parts and leaves out
 * others". The leaving-out half is source-provable and lives here, in the
 * word-by-word reveal that paces the transcript against the audio.
 *
 * THE DEFECT, which was two defects wearing one symptom:
 *
 *   1. WRONG UNITS. `syncText.split(/(\s+)/)` uses a capturing group, so the
 *      array is interleaved [word, sep, word, ...] -- 2N-1 entries for N words.
 *      `msPerWord` divided the clip duration by N, the count of non-whitespace
 *      entries, but the interval advanced by one ARRAY ENTRY per tick. Measured
 *      on a real sentence: 13 entries against 7 words, so the reveal needed
 *      1.86x the audio duration. `onended` fires at 1.0x, the `finally` cleared
 *      the timer, and the unrevealed tail was dropped in silence.
 *
 *   2. NO FLUSH. `estimatedDuration` is a guess -- blob bytes over a hardcoded
 *      88000. Repairing the arithmetic alone would leave the system one
 *      overestimate away from the identical symptom, and an intentional stop or
 *      a playback error would still truncate the reply.
 *
 * WHY THIS TEST IS BEHAVIOURAL. Both defects are arithmetic, and a regex
 * asserting "the code divides by words.length" would encode my reading of the
 * expression rather than its behaviour -- the mistake that let a shell
 * pseudo-ternary survive review earlier in this release. So this extracts the
 * real `_playSynthesized` from the shipped file and RUNS it against a fake
 * audio element, asserting the property the owner actually cares about:
 *
 *     everything handed to the reveal comes back out of it.
 *
 * That property is true under a correct estimate, a bad estimate, and a
 * playback error, which is three regressions one assertion cannot be fooled by.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

let passed = 0;
let failed = 0;

// Checks are REGISTERED here and run sequentially at the bottom. Several are
// async and take real wall-clock time (they wait on fake audio), and running
// them concurrently would interleave the output so the failing name and its
// reason could end up in different places.
const checks = [];

function check(name, fn) {
  checks.push([name, fn]);
}

const SRC_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const src = fs.readFileSync(SRC_PATH, 'utf8');

// ---------------------------------------------------------------------------
// Extract the real method
// ---------------------------------------------------------------------------

const SIGNATURE = 'async _playSynthesized(handle, syncText, timing) {';

/**
 * @returns {{ok: true, body: string} | {ok: false, reason: string}}
 *
 * Discriminated deliberately. The first version returned `null` for both "the
 * signature moved" and "the braces did not balance", and the control's message
 * named only the first -- so when the SECOND happened it reported a cause that
 * was demonstrably false (the signature was right there at offset 79323) and
 * sent me looking in the wrong file. One null, two producers, in a harness
 * written to catch exactly that. It cost ten minutes and it is the third
 * sighting this release.
 */
function extractMethodBody() {
  const at = src.indexOf(SIGNATURE);
  if (at === -1) return { ok: false, reason: 'signature not found: ' + SIGNATURE };
  const open = at + SIGNATURE.length - 1;

  // Blank out line comments so a brace inside prose cannot unbalance the count.
  //
  // LENGTH-PRESERVING, and that is the whole point: `open` is an offset into
  // `src`, so the string being scanned must stay in lockstep with it. The first
  // version DELETED the comments and then indexed the shortened copy with an
  // offset from the original -- landing mid-expression, counting garbage, and
  // failing to balance. Replacing with spaces keeps every offset valid.
  const stripped = src
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, (m) => ' '.repeat(m.length)))
    .join('\n');

  if (stripped.length !== src.length) {
    return { ok: false, reason: 'comment blanking changed the length; offsets are invalid' };
  }

  let depth = 0;
  for (let i = open; i < stripped.length; i++) {
    if (stripped[i] === '{') depth++;
    else if (stripped[i] === '}') {
      depth--;
      if (depth === 0) return { ok: true, body: src.slice(open + 1, i) };
    }
  }
  return { ok: false, reason: 'braces never balanced from offset ' + open };
}

const extracted = extractMethodBody();
const body = extracted.ok ? extracted.body : null;

// Structural checks search THIS, not `body`.
//
// The first version searched the raw body for 'if (syncText)' and matched the
// COMMENT above the declarations, which mentions the guard by name to explain
// why the state is hoisted above it. The check then concluded the state was
// scoped inside the branch -- reading documentation as if it were code, and
// reporting a defect that the code did not have. Blanking comments first, and
// length-preserving so offsets stay comparable.
const bodyCode = body === null ? null : body
  .split('\n')
  .map((line) => line.replace(/\/\/.*$/, (m) => ' '.repeat(m.length)))
  .join('\n');

// A void run here would make every behavioural check below vacuous, so it is a
// control rather than a precondition: it fails loudly and by name.
check('CONTROL: the reveal method is found and looks like itself', () => {
  assert.ok(body, 'extraction failed -- ' + (extracted.reason || 'unknown')
    + '. Every check below is measuring nothing.');
  assert.ok(body.length > 400, 'extracted body is implausibly short: ' + body.length + ' chars');
  assert.ok(/setInterval/.test(body), 'no interval in the extracted body');
  assert.ok(/onResponse/.test(body), 'the extracted body never reveals anything');
  assert.ok(/finally/.test(body), 'the extracted body has no cleanup path');
});

// ---------------------------------------------------------------------------
// Run it
// ---------------------------------------------------------------------------

function makeAudioClass(durationMs, opts = {}) {
  return class FakeAudio {
    constructor(url) {
      this.url = url;
      this.volume = 0;
      this.muted = false;
      this.onended = null;
      this.onerror = null;
      this._playListeners = [];
      if (opts.created) opts.created.push(this);
    }

    addEventListener(name, cb) {
      if (name === 'play') this._playListeners.push(cb);
    }

    play() {
      if (opts.failPlay) return Promise.reject(new Error('playback refused'));
      this._playListeners.forEach((cb) => cb());
      setTimeout(() => {
        if (opts.failMidway && this.onerror) this.onerror();
        else if (this.onended) this.onended();
      }, durationMs);
      return Promise.resolve();
    }
  };
}

/**
 * @param {string} syncText
 * @param {number} audioMs   how long the fake clip really lasts
 * @param {number} estimateMs what the byte-size estimate will claim it lasts
 */
async function runReveal(syncText, audioMs, estimateMs, opts = {}) {
  const revealed = [];
  const createdAudio = [];
  const ctx = {
    currentAudio: null,
    outputMuted: opts.outputMuted === true,
    onResponse: (chunk) => revealed.push(chunk),
  };

  // `estimatedDuration = handle.blob.size / 88000` seconds.
  const handle = { url: 'blob:fake', blob: { size: (estimateMs / 1000) * 88000 } };

  const fn = new Function(
    'handle', 'syncText', 'Audio', 'URL', 'setInterval', 'clearInterval',
    'return (async () => {' + body + '})();',
  );

  const revokes = [];
  const fakeURL = { revokeObjectURL: (u) => revokes.push(u) };

  let error = null;
  try {
    await fn.call(
      ctx, handle, syncText,
      makeAudioClass(audioMs, { ...opts, created: createdAudio }), fakeURL, setInterval, clearInterval,
    );
  } catch (err) {
    error = err;
  }

  return { revealed, joined: revealed.join(''), revokes, error, ctx, audio: createdAudio[0] };
}

const SENTENCE = 'The quick brown fox jumps over lazy';   // 7 words, 13 entries

check('a saved speaker mute applies to newly created TTS audio', async () => {
  const r = await runReveal('hello Frost', 10, 10, { outputMuted: true });
  assert.ok(r.audio, 'the real playback method must construct an audio element');
  assert.strictEqual(r.audio.muted, true, 'new TTS audio must honor the output mute state');
});

check('the whole reply is revealed when the estimate is accurate', async () => {
  const r = await runReveal(SENTENCE, 600, 600);
  assert.strictEqual(r.joined, SENTENCE,
    'text was lost: got ' + JSON.stringify(r.joined));
  assert.ok(r.revealed.length >= 3,
    'only ' + r.revealed.length + ' chunk(s) emitted -- the timer is not pacing '
    + 'anything and the flush is doing all the work, which would hide defect 1');
});

// This is the case that killed the original: 13 entries at a 7-word budget
// needs 1.86x the clip. The reveal must still finish the text.
check('the whole reply is revealed when the reveal runs slower than the clip', async () => {
  const r = await runReveal(SENTENCE, 300, 600);
  assert.strictEqual(r.joined, SENTENCE,
    'the tail was dropped when audio ended first: got ' + JSON.stringify(r.joined));
});

check('the whole reply is revealed when the estimate is badly wrong', async () => {
  const r = await runReveal(SENTENCE, 120, 5000);
  assert.strictEqual(r.joined, SENTENCE,
    'a bad duration estimate still loses text, so the flush is missing or is on '
    + 'the success path only: got ' + JSON.stringify(r.joined));
});

check('the whole reply is revealed even when playback fails outright', async () => {
  const r = await runReveal(SENTENCE, 200, 600, { failPlay: true });
  assert.ok(r.error, 'a refused play() should still reject');
  assert.strictEqual(r.joined, SENTENCE,
    'playback failed and the user was shown nothing -- the reply exists, it just '
    + 'could not be spoken, and it must still be readable');
});

check('the whole reply is revealed when playback errors midway', async () => {
  const r = await runReveal(SENTENCE, 150, 600, { failMidway: true });
  assert.strictEqual(r.joined, SENTENCE,
    'text lost on a mid-playback error: got ' + JSON.stringify(r.joined));
});

check('no text is duplicated', async () => {
  const r = await runReveal(SENTENCE, 600, 600);
  assert.strictEqual(r.joined, SENTENCE);
  assert.strictEqual(r.joined.length, SENTENCE.length,
    'the flush overlapped the timer, so the tail appears twice -- this is the '
    + 'other half of the owner\'s report and the obvious way to break the fix');
});

check('a single word survives', async () => {
  const r = await runReveal('Yes', 100, 100);
  assert.strictEqual(r.joined, 'Yes');
});

check('leading and trailing whitespace survive intact', async () => {
  const text = '  spaced out  ';
  const r = await runReveal(text, 300, 300);
  assert.strictEqual(r.joined, text,
    'whitespace was invented or dropped; the reveal must reassemble the exact '
    + 'string it was given');
});

check('a reply with no sync text still plays and cleans up', async () => {
  const r = await runReveal('', 100, 100);
  assert.strictEqual(r.joined, '');
  assert.strictEqual(r.revokes.length, 1, 'the object URL was not revoked');
  assert.strictEqual(r.ctx.currentAudio, null, 'currentAudio was not cleared');
});

check('the object URL is revoked even when playback fails', async () => {
  const r = await runReveal(SENTENCE, 100, 100, { failPlay: true });
  assert.strictEqual(r.revokes.length, 1,
    'a failed play leaks the blob URL for the lifetime of the page');
});

// ---------------------------------------------------------------------------
// Structural: the units must match, and the flush must be unconditional
// ---------------------------------------------------------------------------
//
// The behavioural checks above are the real evidence. These two exist because
// a future edit could satisfy them by flushing everything on the first tick --
// technically lossless, visually useless -- and the pacing is the feature.

check('one tick advances past the separator that follows a word', () => {
  assert.ok(/!words\[wordIndex\]\.trim\(\)/.test(bodyCode),
    'the tick advances one array entry at a time again, so a per-word budget is '
    + 'being spent on 2N-1 entries');
});

check('the flush is in the cleanup path, not the success path', () => {
  const finallyAt = bodyCode.indexOf('} finally {');
  assert.ok(finallyAt > -1, 'no finally block');
  const cleanup = bodyCode.slice(finallyAt);
  assert.ok(/words\.slice\(wordIndex\)\.join\(''\)/.test(cleanup),
    'the remainder is not flushed during cleanup, so any early exit -- ended, '
    + 'errored or stopped -- drops whatever the timer had not reached');
});

check('the reveal state outlives the block that creates it', () => {
  // If `words`/`wordIndex` are re-scoped inside `if (syncText)` the flush above
  // cannot see them, and the fix silently reverts to defect 2.
  const guardAt = bodyCode.indexOf('if (syncText)');
  const wordsAt = bodyCode.indexOf('let words');
  const indexAt = bodyCode.indexOf('let wordIndex');
  assert.ok(wordsAt > -1 && indexAt > -1, 'reveal state is not declared with let');
  assert.ok(guardAt > -1, 'cannot locate the syncText guard');
  assert.ok(wordsAt < guardAt && indexAt < guardAt,
    'reveal state is scoped inside the syncText branch, so the cleanup flush '
    + 'cannot reach it');
});

// ---------------------------------------------------------------------------

(async () => {
  for (const [name, fn] of checks) {
    try {
      await fn();
      passed++;
      console.log('ok  ' + name);
    } catch (err) {
      failed++;
      console.log('FAIL ' + name);
      console.log('     ' + err.message);
    }
  }
  console.log('\n  ' + passed + ' checks passed' + (failed ? ', ' + failed + ' FAILED' : ''));
  process.exit(failed ? 1 : 0);
})();
