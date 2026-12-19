'use strict';

/**
 * Two defects the owner experienced as one complaint.
 *
 * He said: "some text is not being spoken, while others repeat or seem to
 * stutter, some parts go well", and separately reported a transcription that
 * appeared to hang. Both were measured in production on 15 Sep.
 *
 * DEFECT A -- `transcribing` outlived transcription by the whole turn.
 *
 *   `_transcribeAudio` raised `isTranscribing` before the STT request and
 *   lowered it in the `finally` at the bottom. But `await this._doChat(text)`
 *   sits INSIDE that same `try`, so the flag spanned the chat dispatch and its
 *   TTS too. `stateFromFlags` resolves `isTranscribing` FIRST, ahead of
 *   `isProcessing`, `isStreaming` and `isSpeaking` -- so for the whole turn the
 *   UI said `transcribing` no matter what the rest of the pipeline set.
 *
 *   Measured: STT finished in 779 ms, the gateway took 53 295 ms, and the UI
 *   showed `transcribing` for all 53.3 s. The owner read it as a hung
 *   transcription and asked for a rollback of a release that was not involved.
 *
 *   The cruel part is that the `finally` was added ON PURPOSE to stop a stuck
 *   `transcribing` animation, and `stateFromFlags`'s ordering is documented as
 *   "the more specific claim wins". Each is correct alone. Together they
 *   produced this. So the fix must NOT delete the `finally` -- it still covers
 *   the no-speech return, the throw and the catch -- it must stop the flag
 *   spanning the dispatch.
 *
 * DEFECT B -- the separator between chunks belonged to neither chunk.
 *
 *   `speechChunker.take()` does `buffer.slice(0, upTo).trim()`. Trimming is
 *   CORRECT for a synthesis payload and is deliberately left alone. But the
 *   reveal reassembles those already-trimmed chunks by concatenation, so the
 *   space that separated them is gone. Observed eleven times across two real
 *   answers, always at a sentence boundary:
 *
 *       "...sky, sea, and sadness.It's also the most popular..."
 *       "...has deep survival roots.In physics, blue light..."
 *
 * WHY BEHAVIOURAL. Defect B is arithmetic over an interleaved array, and a
 * regex asserting "the code prepends a space" would encode a reading of the
 * expression rather than its behaviour. So this extracts the real
 * `_playSynthesized` from the shipped file and RUNS it across TWO chunks
 * sharing one context -- which is the only way the boundary exists at all.
 *
 * Run: node tests/voice-turn-state-and-chunk-spacing.js
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const { stateFromFlags, STATES } = require('../public/js/frost/FrostState');

let passed = 0;
let failed = 0;
const checks = [];

function check(name, fn) {
  checks.push([name, fn]);
}

// Overridable so the mutation harness can point this at a deliberately broken
// copy and prove these checks fail against it. A test that has never been seen
// to fail is a test that has not been tested.
const SRC_PATH = process.env.VC_SRC
  || path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const src = fs.readFileSync(SRC_PATH, 'utf8');

// Length-preserving comment blanking. Offsets into `src` must stay valid, so
// comments are replaced with spaces rather than deleted -- deleting them and
// then indexing the shortened copy with an original offset lands mid-expression
// and counts garbage. This exact mistake has been made in this suite before.
function blankComments(text) {
  const out = text
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, (m) => ' '.repeat(m.length)))
    .join('\n');
  if (out.length !== text.length) {
    throw new Error('comment blanking changed the length; offsets are invalid');
  }
  return out;
}

const strippedSrc = blankComments(src);

/**
 * @returns {{ok: true, body: string} | {ok: false, reason: string}}
 *
 * The result is discriminated rather than nullable, because "the signature
 * moved" and "the braces did not balance" are different failures and a single
 * null makes the control report a cause that can be demonstrably false.
 */
function extractMethodBody(signature) {
  const at = src.indexOf(signature);
  if (at === -1) return { ok: false, reason: 'signature not found: ' + signature };
  const open = at + signature.length - 1;

  let depth = 0;
  for (let i = open; i < strippedSrc.length; i++) {
    if (strippedSrc[i] === '{') depth++;
    else if (strippedSrc[i] === '}') {
      depth--;
      if (depth === 0) return { ok: true, body: src.slice(open + 1, i) };
    }
  }
  return { ok: false, reason: 'braces never balanced from offset ' + open };
}

// ---------------------------------------------------------------------------
// DEFECT A -- the flag must not span the dispatch
// ---------------------------------------------------------------------------

const transcribe = extractMethodBody('async _transcribeAudio(audioBlob, timing = this._voiceTiming) {');
const transcribeBody = transcribe.ok ? transcribe.body : null;
const transcribeCode = transcribeBody === null ? null : blankComments(transcribeBody);

check('CONTROL: _transcribeAudio is found and looks like itself', () => {
  assert.ok(transcribeBody, 'extraction failed -- ' + (transcribe.reason || 'unknown')
    + '. Every DEFECT A check below is measuring nothing.');
  assert.ok(/isTranscribing/.test(transcribeCode),
    'the extracted body never touches isTranscribing');
  assert.ok(/_doChat\(/.test(transcribeCode),
    'the extracted body never dispatches a chat turn, so there is no span to test');
});

check('isTranscribing is cleared BEFORE the chat dispatch, not after it', () => {
  const cleared = transcribeCode.indexOf("_setState('isTranscribing', false)");
  const dispatch = transcribeCode.indexOf('_doChat(');

  assert.notStrictEqual(cleared, -1, 'isTranscribing is never cleared at all');
  assert.notStrictEqual(dispatch, -1, 'no _doChat dispatch found');

  // This is the whole defect in one comparison. If the only clear is the one in
  // the `finally`, it sits AFTER the dispatch in source order and the UI shows
  // `transcribing` for the length of the entire turn.
  assert.ok(cleared < dispatch,
    'isTranscribing is only cleared after _doChat, so the flag spans the whole '
    + 'chat turn and its TTS. stateFromFlags resolves isTranscribing first, so '
    + 'the UI will report `transcribing` for the full duration -- 53.3 s on the '
    + 'measured turn, against 779 ms of actual transcription.');
});

check('the finally safety net is KEPT, not replaced', () => {
  // Two clears are expected: the early one added by this fix, and the original
  // `finally`. Dropping to one would mean the fix removed the net that covers
  // the no-speech return, the throw, and the catch -- exit paths that never
  // reach the early clear. That regression would be invisible on a happy path.
  const matches = transcribeCode.match(/_setState\('isTranscribing', false\)/g) || [];
  assert.ok(matches.length >= 2,
    'expected the early clear AND the finally clear, found ' + matches.length
    + '. The finally covers the no-speech return, the throw and the catch; it '
    + 'was added deliberately to stop a stuck `transcribing` animation and must '
    + 'not be traded away for the new one.');
  assert.ok(/finally\s*{/.test(transcribeCode), 'the finally block is gone entirely');
});

// The consequence, not just the arrangement: clearing the flag has to actually
// change what the owner sees. Without this, the check above would still pass if
// `stateFromFlags` were later reordered to make the clear meaningless.
check('clearing the flag mid-turn lets the UI reach `thinking`', () => {
  const during = stateFromFlags({ isTranscribing: true, isProcessing: true });
  assert.strictEqual(during, STATES.TRANSCRIBING,
    'precondition failed: isTranscribing no longer outranks isProcessing, so '
    + 'this test is no longer measuring the reported defect');

  const after = stateFromFlags({ isTranscribing: false, isProcessing: true });
  assert.strictEqual(after, STATES.THINKING,
    'with isTranscribing cleared the UI still does not reach `thinking`, so '
    + 'clearing it early buys the owner nothing');
});

// ---------------------------------------------------------------------------
// DEFECT B -- the boundary between chunks
// ---------------------------------------------------------------------------

const revealSignature = src.match(/^  async _playSynthesized\([\s\S]*?\) \{/m);
const reveal = revealSignature ? extractMethodBody(revealSignature[0])
  : { ok: false, reason: '_playSynthesized signature not found' };
const revealBody = reveal.ok ? reveal.body : null;
const revealChunk = extractMethodBody('_revealSpeechChunk(text, onReveal) {');

check('CONTROL: the reveal method is found and looks like itself', () => {
  assert.ok(revealBody, 'extraction failed -- ' + (reveal.reason || 'unknown')
    + '. Every DEFECT B check below is measuring nothing.');
  assert.ok(revealBody.length > 400,
    'extracted body is implausibly short: ' + revealBody.length + ' chars');
  assert.ok(/_revealSpeechChunk/.test(revealBody) && revealChunk.ok, 'the extracted body never reveals anything');
});

function makeAudioClass(durationMs) {
  return class FakeAudio {
    constructor(url) {
      this.url = url;
      this.volume = 0;
      this.onended = null;
      this.onerror = null;
      this._playListeners = [];
    }

    addEventListener(name, cb) {
      if (name === 'playing') this._playListeners.push(cb);
    }

    play() {
      this._playListeners.forEach((cb) => cb());
      setTimeout(() => { if (this.onended) this.onended(); }, durationMs);
      return Promise.resolve();
    }
  };
}

/**
 * Plays a SEQUENCE of chunks through one shared context, exactly as the
 * pipeline's `play` callback does. The boundary under test does not exist
 * within a single chunk, so a single-chunk harness cannot see this defect --
 * which is why the existing reveal test passes while the bug ships.
 */
async function runRevealSequence(chunks, { audioMs = 120, estimateMs = 120 } = {}) {
  const revealed = [];
  const ctx = {
    currentAudio: null,
    _revealedChunk: false,
    _audioEvent: () => {},
    _gateCaptureForPlayback: () => {},
    onResponse: (piece) => revealed.push(piece),
  };
  ctx._revealSpeechChunk = new Function('text', 'onReveal', revealChunk.body);

  const fakeURL = { revokeObjectURL: () => {} };
  assert(reveal.ok && revealSignature, 'execute the actual playback signature and ownership defaults');
  const fn = new Function('Audio', 'URL', 'setInterval', 'clearInterval',
    'return ({' + revealSignature[0] + revealBody + '\n}})._playSynthesized;'
  )(makeAudioClass(audioMs), fakeURL, setInterval, clearInterval);
  const handle = { url: 'blob:fake', blob: { size: (estimateMs / 1000) * 88000 } };

  for (const text of chunks) {
    await fn.call(ctx, handle, text);
  }

  return { revealed, joined: revealed.join('') };
}

// The owner's actual text, reduced to its boundary. This is the exact shape of
// all eleven observed instances: a chunk ending in '.' followed by a chunk
// starting with a capital.
const CHUNK_1 = 'Blue is the colour of the sky, sea, and sadness.';
const CHUNK_2 = "It's also the most popular colour.";

check('the separator between two chunks survives reassembly', async () => {
  const r = await runRevealSequence([CHUNK_1, CHUNK_2]);
  assert.strictEqual(r.joined, CHUNK_1 + ' ' + CHUNK_2,
    'chunks were rejoined without their separator, which is the owner\'s '
    + '"sadness.It\'s also" defect: got ' + JSON.stringify(r.joined));
});

check('the defect signature specifically does not appear', () => {
  // Named rather than implied. If someone "optimises" the reveal later, this is
  // the string that tells them what they broke and who reported it.
  return runRevealSequence([CHUNK_1, CHUNK_2]).then((r) => {
    assert.ok(!/sadness\.It's/.test(r.joined),
      'the exact reported signature "sadness.It\'s" is back');
  });
});

check('no separator is invented BEFORE the first chunk', () => {
  // The mirror regression: a fix that unconditionally prepends would indent
  // every answer by one space, which is a new cosmetic defect in place of the
  // old one.
  return runRevealSequence([CHUNK_1]).then((r) => {
    assert.strictEqual(r.joined, CHUNK_1,
      'a leading space was invented on the first chunk: '
      + JSON.stringify(r.joined));
  });
});

check('three chunks get exactly two separators', async () => {
  const c = ['One.', 'Two.', 'Three.'];
  const r = await runRevealSequence(c);
  assert.strictEqual(r.joined, 'One. Two. Three.',
    'separator count is wrong across three chunks: ' + JSON.stringify(r.joined));
});

check('whitespace INSIDE a chunk is still preserved exactly', async () => {
  // Guards the DEFECT 1/2 fixes that already shipped: the boundary repair must
  // not be paid for by mangling intra-chunk spacing.
  const text = 'One two three four five six seven';
  const r = await runRevealSequence([text]);
  assert.strictEqual(r.joined, text,
    'intra-chunk whitespace was altered: ' + JSON.stringify(r.joined));
});

check('the whole reply still survives a badly wrong duration estimate', async () => {
  // The DEFECT 2 property, re-asserted across a boundary. The flush path joins
  // from the same array, so the separator must survive it too.
  const r = await runRevealSequence([CHUNK_1, CHUNK_2], { audioMs: 40, estimateMs: 4000 });
  assert.strictEqual(r.joined, CHUNK_1 + ' ' + CHUNK_2,
    'text or separator lost when the estimate overshot: ' + JSON.stringify(r.joined));
});

// ---------------------------------------------------------------------------

(async () => {
  console.log('voice-turn-state-and-chunk-spacing');
  for (const [name, fn] of checks) {
    try {
      await fn();
      console.log('  \u2713 ' + name);
      passed++;
    } catch (err) {
      console.log('  \u2717 ' + name);
      console.log('      ' + err.message);
      failed++;
    }
  }
  console.log('  ' + passed + ' passed, ' + failed + ' failed');
  if (failed > 0) process.exit(1);
})();
