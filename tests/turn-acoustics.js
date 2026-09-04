'use strict';

/**
 * The per-turn acoustic record: it must be safe, it must be partial-tolerant,
 * and it must never become a gate.
 *
 * These numbers exist because of the far-field defect -- a Google Home three
 * metres away transcribed as the owner's own speech. That turn is ACCEPTED by
 * the speech gate, correctly, because it really is speech. The consequence is
 * that the one case most in need of a corpus was the only one leaving no
 * trace: drops were logged, accepts were silent.
 *
 * Three groups of checks:
 *
 *   1. It is safe. The values cross the network, so they are user input on the
 *      way into a log. Strings, objects, NaN and impossible ranges must not
 *      reach it.
 *   2. It is partial-tolerant. One broken field must not discard the others --
 *      a partial measurement is still evidence.
 *   3. It is not a gate, and the route logs EVERY turn rather than only drops.
 *      The third group is the one that matters: the moment a threshold appears
 *      on these values without a corpus behind it, this release has repeated
 *      its own worst mistake for the third time.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const { sanitiseAcoustics, MAX_LEVEL, MAX_TILT } = require(path.join(root, 'lib/turnAcoustics'));

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.message}`);
  }
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
}

const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const serverCode = stripComments(serverSource);
const voiceSource = fs.readFileSync(path.join(root, 'public/js/frost/VoiceController.js'), 'utf8');
const voiceCode = stripComments(voiceSource);

console.log('turn acoustics record');

// ---------------------------------------------------------------------------
// 0. Controls on the instruments this suite uses
// ---------------------------------------------------------------------------

check('the comment stripper is not a no-op', () => {
  // Without this every source assertion below could be passing on prose. That
  // exact failure happened in tests/mic-constraints.js: a check asserting the
  // code referenced a symbol was satisfied by the comment explaining why the
  // reference had to exist.
  const sample = 'var a = 1; // sanitiseAcoustics\n/* sanitiseAcoustics */ var b = 2;';
  const out = stripComments(sample);
  assert.ok(!/sanitiseAcoustics/.test(out), 'stripper left comment text behind');
  assert.ok(/var a = 1;/.test(out) && /var b = 2;/.test(out), 'stripper ate real code');
  assert.strictEqual(out.split('\n').length, sample.split('\n').length, 'line count changed');
  assert.ok(
    serverCode.length === serverSource.length && serverCode !== serverSource,
    'stripper made no change to server.js, so it is not actually running'
  );
});

// ---------------------------------------------------------------------------
// 1. Safety
// ---------------------------------------------------------------------------

check('a well-formed record passes through, rounded', () => {
  assert.deepStrictEqual(
    sanitiseAcoustics({ peak: 200, meanLevel: 40.12345, tilt: 0.5, loudFrames: 12, polls: 40, threshold: 10 }),
    { peak: 200, meanLevel: 40.123, tilt: 0.5, loudFrames: 12, polls: 40, threshold: 10 }
  );
});

check('an older client that sends no counts still produces a record', () => {
  // The browser bundle and the server deploy independently, so a turn from a
  // cached older client must not be discarded for lacking fields it never had.
  const out = sanitiseAcoustics({ peak: 200, meanLevel: 40, tilt: 0.5 });
  assert.strictEqual(out.peak, 200, 'a record without counts was rejected outright');
  assert.strictEqual(out.loudFrames, null);
  assert.strictEqual(out.polls, null);
  assert.strictEqual(out.threshold, null,
    'a client that predates the threshold field must report null, not a server-side guess');
});

// ---------------------------------------------------------------------------
// The censoring point
//
// `meanLevel` and `loudFrames` only accumulate above the client's loudness
// threshold, so `meanLevel` is a truncated mean bounded below by that constant.
// The constant changed this release (25 -> 10) after production measurement, so
// the corpus now spans two different censoring points. Without the value on
// each row, `meanLevel: 12` is unreadable: impossible under a threshold of 25,
// ordinary under a threshold of 10.
// ---------------------------------------------------------------------------

check('the censoring point survives sanitising', () => {
  const out = sanitiseAcoustics({ peak: 19, meanLevel: 14, tilt: 0.8, loudFrames: 6, polls: 50, threshold: 10 });
  assert.strictEqual(out.threshold, 10,
    'the constant the row was measured under must reach the corpus');
});

check('rows measured under different thresholds are distinguishable', () => {
  // The whole purpose of the field: the same meanLevel means different things
  // under different censoring points, and only the row can say which it was.
  const oldClient = sanitiseAcoustics({ peak: 30, meanLevel: 27, tilt: null, loudFrames: 4, polls: 50, threshold: 25 });
  const newClient = sanitiseAcoustics({ peak: 30, meanLevel: 27, tilt: null, loudFrames: 4, polls: 50, threshold: 10 });
  assert.notStrictEqual(oldClient.threshold, newClient.threshold,
    'two rows with identical readings under different censoring points must not look identical');
});

check('a threshold alone is not evidence of a measurement', () => {
  // `threshold` is an annotation, not a reading. A record whose three level
  // fields are all unusable is a broken instrument, and knowing which constant
  // it would have used does not make it a turn.
  const out = sanitiseAcoustics({ peak: 'x', meanLevel: null, tilt: NaN, threshold: 10 });
  assert.strictEqual(out, null,
    'a shell of nulls carrying only a threshold was logged as though it were a measurement');
});

check('an impossible threshold is rejected, not carried', () => {
  const base = { peak: 19, meanLevel: 14, tilt: 0.8, loudFrames: 6, polls: 50 };
  assert.strictEqual(sanitiseAcoustics({ ...base, threshold: 300 }).threshold, null,
    'a threshold above the Uint8 ceiling is impossible, not extreme');
  assert.strictEqual(sanitiseAcoustics({ ...base, threshold: -1 }).threshold, null);
  assert.strictEqual(sanitiseAcoustics({ ...base, threshold: 'ten\nINJECTED' }).threshold, null,
    'a string threshold must not reach the log');
  assert.strictEqual(sanitiseAcoustics({ ...base, threshold: 300 }).peak, 19,
    'a broken threshold must not discard the readings beside it');
});

check('the client sends the threshold it actually used, not a literal', () => {
  // The field is worthless if it can drift from the constant that gated the
  // accumulation. It must be the same identifier, so the two cannot disagree.
  const idx = voiceCode.indexOf('threshold: SPEECH_LEVEL_THRESHOLD');
  assert.notStrictEqual(idx, -1,
    'the reported threshold must be the gating constant itself, not a copy of its value');
  assert.strictEqual(voiceCode.indexOf('threshold: SPEECH_LEVEL_THRESHOLD', idx + 1), -1,
    'the threshold is reported in more than one place, so the copies can diverge');
});

check('a string never reaches the log', () => {
  const out = sanitiseAcoustics({ peak: '200\n[AI] Whisper turn: {"forged":true}', meanLevel: 40, tilt: 0.5 });
  assert.strictEqual(out.peak, null, 'a string survived; that is a log-injection vector');
});

check('NaN and Infinity are rejected', () => {
  assert.strictEqual(sanitiseAcoustics({ peak: NaN, meanLevel: 1, tilt: 1 }).peak, null);
  assert.strictEqual(sanitiseAcoustics({ peak: Infinity, meanLevel: 1, tilt: 1 }).peak, null);
  assert.strictEqual(sanitiseAcoustics({ peak: -Infinity, meanLevel: 1, tilt: 1 }).peak, null);
});

check('impossible values are rejected rather than clamped', () => {
  // Clamping would turn a broken instrument into a plausible number and put it
  // in the corpus. An impossible reading has to look impossible.
  const out = sanitiseAcoustics({ peak: MAX_LEVEL + 1, meanLevel: -1, tilt: MAX_TILT + 1 });
  assert.strictEqual(out, null, 'nothing was valid, so the record should be absent entirely');
  const partial = sanitiseAcoustics({ peak: 9999, meanLevel: 40, tilt: 0.5 });
  assert.strictEqual(partial.peak, null, 'out-of-range peak was not rejected');
  assert.notStrictEqual(partial.peak, MAX_LEVEL, 'out-of-range peak was clamped, not rejected');
});

check('the boundary values themselves are accepted', () => {
  // Off-by-one in the guard would silently discard the loudest real readings,
  // which are exactly the ones a near-field corpus needs.
  const out = sanitiseAcoustics({ peak: MAX_LEVEL, meanLevel: 0, tilt: 0 });
  assert.strictEqual(out.peak, MAX_LEVEL);
  assert.strictEqual(out.meanLevel, 0);
  assert.strictEqual(out.tilt, 0);
});

check('non-objects produce nothing', () => {
  for (const bad of [null, undefined, 'x', 42, true, [1, 2], []]) {
    assert.strictEqual(sanitiseAcoustics(bad), null, `${JSON.stringify(bad)} produced a record`);
  }
});

check('an all-invalid record is absent, not a shell of nulls', () => {
  // `{peak:null,meanLevel:null,tilt:null}` in a corpus reads like a measurement
  // was taken and came back empty. It wasn't taken at all.
  assert.strictEqual(sanitiseAcoustics({ peak: 'a', meanLevel: 'b', tilt: 'c' }), null);
});

// ---------------------------------------------------------------------------
// 2. Partial tolerance
// ---------------------------------------------------------------------------

check('one broken field does not discard the others', () => {
  const out = sanitiseAcoustics({ peak: 'nonsense', meanLevel: 40, tilt: 0.5 });
  assert.strictEqual(out.meanLevel, 40, 'a valid meanLevel was thrown away with the bad peak');
  assert.strictEqual(out.tilt, 0.5, 'a valid tilt was thrown away with the bad peak');
});

check('a record with only one usable field still survives', () => {
  const out = sanitiseAcoustics({ peak: 120, meanLevel: undefined, tilt: null });
  assert.strictEqual(out.peak, 120);
  assert.strictEqual(out.meanLevel, null);
});

// ---------------------------------------------------------------------------
// 2b. A measured zero is not an absence
//
// This is the production defect, not a hypothetical. Seven real turns were
// captured; six were Whisper silence fabrications ("Thank you.", "Thank you
// for watching.") and every one logged `client: null`. The client discarded
// its entire record when no frame crossed the loudness threshold -- destroying
// `peak`, which is measured OUTSIDE that threshold precisely so it survives
// silence. The one field that could have said whether those six were digital
// silence, a quiet room, or a television was the field thrown away.
// ---------------------------------------------------------------------------

check('a silent turn keeps the room floor it measured', () => {
  // The shape the six fabrications would now produce: the analyser polled all
  // the way through, nothing crossed threshold, so the averages are absent but
  // the peak is a real reading of the room.
  const out = sanitiseAcoustics({ peak: 8, meanLevel: null, tilt: null, loudFrames: 0, polls: 200 });
  assert.notStrictEqual(out, null,
    'a silent turn produced no record at all; that is the defect this test exists for');
  assert.strictEqual(out.peak, 8, 'the measured room floor was discarded');
  assert.strictEqual(out.loudFrames, 0, 'a measured zero must reach the corpus as 0');
  assert.strictEqual(out.polls, 200);
});

check('digital silence is a reading, not a failure', () => {
  // peak 0 is the strongest possible statement about the room. `coerce` must
  // not treat it as falsy and drop it, and the all-null rule must not fire.
  const out = sanitiseAcoustics({ peak: 0, meanLevel: null, tilt: null, loudFrames: 0, polls: 200 });
  assert.notStrictEqual(out, null, 'a measured digital silence was reported as no measurement');
  assert.strictEqual(out.peak, 0);
});

check('zero and unmeasured are different values in the corpus', () => {
  // The whole point. If these collapse to the same thing, a reader cannot tell
  // "the analyser watched and the room was quiet" from "the analyser never ran".
  const measured = sanitiseAcoustics({ peak: 8, meanLevel: null, tilt: null, loudFrames: 0, polls: 200 });
  const absent = sanitiseAcoustics({ peak: 8, meanLevel: null, tilt: null });
  assert.strictEqual(measured.loudFrames, 0);
  assert.strictEqual(absent.loudFrames, null);
  assert.notStrictEqual(measured.loudFrames, absent.loudFrames,
    'a measured zero and an unmeasured field are indistinguishable in the log');
});

check('a fractional or impossible count is rejected, not rounded', () => {
  // Counts must be whole. Rounding 3.7 frames to 4 puts a broken instrument's
  // output into the corpus wearing a plausible number, which is the failure
  // mode this module was written to prevent.
  const base = { peak: 100, meanLevel: 50, tilt: 0.5 };
  assert.strictEqual(sanitiseAcoustics({ ...base, loudFrames: 3.7 }).loudFrames, null);
  assert.strictEqual(sanitiseAcoustics({ ...base, loudFrames: -1 }).loudFrames, null);
  assert.strictEqual(sanitiseAcoustics({ ...base, polls: 1e9 }).polls, null,
    'an impossible poll count was accepted');
  assert.strictEqual(sanitiseAcoustics({ ...base, polls: '200' }).polls, null,
    'a string count survived; that is a log-injection vector');
  assert.strictEqual(sanitiseAcoustics({ ...base, polls: NaN }).polls, null);
});

check('a broken count does not discard the levels beside it', () => {
  const out = sanitiseAcoustics({ peak: 100, meanLevel: 50, tilt: 0.5, loudFrames: 'lots' });
  assert.strictEqual(out.peak, 100, 'a valid peak was thrown away with a bad count');
  assert.strictEqual(out.loudFrames, null);
});

// ---------------------------------------------------------------------------
// 3. Wiring, and the prohibition
// ---------------------------------------------------------------------------

check('the recorder sends its acoustics with the audio', () => {
  assert.ok(
    /acoustics\s*:\s*this\._turnAcoustics/.test(voiceCode),
    'VoiceController does not attach the measurement to the transcribe request, '
    + 'so it never leaves the browser console and no corpus accumulates'
  );
});

check('the route sanitises what the browser sent', () => {
  assert.ok(
    /sanitiseAcoustics\s*\(\s*req\.body\.acoustics\s*\)/.test(serverCode),
    'the route does not sanitise the client acoustics before use'
  );
});

check('every turn is logged, not only the dropped ones', () => {
  // The far-field case is an ACCEPTED turn. A log that only fires on drops
  // cannot record it, which is how the defect stayed an anecdote.
  const idx = serverCode.indexOf("'[AI] Whisper turn:'");
  assert.ok(idx > 0, 'the per-turn log line is gone');
  const dropGuard = serverCode.indexOf('if (!verdict.keep');
  assert.ok(
    dropGuard === -1 || idx < dropGuard,
    'the per-turn log sits inside or after the drop guard, so accepted turns '
    + 'are still silent'
  );
});

check('the log carries both sources, labelled', () => {
  // Anchored on the ROW, not on the console call. The row is built once and
  // handed to both the console line and the durable corpus, so bounding the
  // console call would inspect a construct that no longer holds the fields --
  // and would report "the log does not label the server-side evidence" about a
  // log that labels it perfectly well.
  const idx = serverCode.indexOf('const turnRow = {');
  assert.ok(idx > 0, 'the per-turn row is gone');
  const end = serverCode.indexOf('};', idx);
  assert.ok(end > idx, 'could not bound the row');
  const row = serverCode.slice(idx, end);
  assert.ok(/server\s*:/.test(row), 'the log does not label the server-side evidence');
  assert.ok(/client\s*:/.test(row), 'the log does not carry the client acoustics');
  assert.ok(/verdict\s*:/.test(row), 'the log does not record what was decided');
});

check('CONTROL: that anchor can actually fail', () => {
  // Without this the check above passes on any file containing the three words
  // anywhere between the anchor and the next '};'.
  const idx = serverCode.indexOf('const turnRow = {');
  const row = serverCode.slice(idx, serverCode.indexOf('};', idx));
  assert.ok(!/noSuchField\s*:/.test(row),
    'the row-bounding is not discriminating between fields');
  assert.ok(row.length < 600,
    'the bounded region is too large to be the row -- the closing brace was ' +
    'not found where expected, so this check is reading the rest of the file');
});

// --- THE CORPUS MUST OUTLIVE THE CONTAINER -------------------------------
// SPEECH_LEVEL_THRESHOLD was chosen from 20 measured turns whose only home was
// `docker logs`. A rebuild destroyed them, so a constant whose docstring calls
// itself "the first evidence this constant has ever had" now has evidence that
// cannot be re-derived.

check('the turn row is also written somewhere a rebuild cannot destroy', () => {
  assert.ok(/logger\.info\(\s*'voice',\s*'whisper-turn',\s*turnRow\s*\)/.test(serverCode),
    'the turn row reaches only the container log, so the next `docker compose ' +
    'up --build` deletes the corpus behind the threshold');
});

check('the durable row and the console row cannot drift apart', () => {
  // Two producers of the same record is the defect that keeps recurring here.
  // Both must read the SAME object, so a field added to one is in the other by
  // construction rather than by remembering.
  assert.ok(/console\.log\('\[AI\] Whisper turn:',\s*JSON\.stringify\(turnRow\)\)/.test(serverCode),
    'the console line builds its own object, so it can gain a field the ' +
    'durable corpus silently lacks');
});

check('the corpus write cannot delay or fail the response', () => {
  const idx = serverCode.indexOf("logger.info('voice', 'whisper-turn'");
  assert.ok(idx > 0, 'the corpus write is gone');
  const before = serverCode.slice(Math.max(0, idx - 12), idx);
  assert.ok(!/await\s*$/.test(before),
    'the corpus write is awaited, so a slow or down database delays a voice ' +
    'turn -- the corpus is diagnostic and must never be on the hot path');
});

check('nothing branches on the acoustics', () => {
  // The prohibition. These values have no corpus behind them; a threshold here
  // would be the third guessed threshold in this release, and it would fail by
  // silently discarding real speech.
  const banned = [
    /if\s*\([^)]*clientAcoustics[^)]*[<>]/,
    /if\s*\([^)]*\.tilt\s*[<>]/,
    /if\s*\([^)]*\.meanLevel\s*[<>]/,
    /if\s*\([^)]*\.peak\s*[<>]/,
    /clientAcoustics[^;\n]*\?\s*[^:\n]*:/,
  ];
  for (const re of banned) {
    assert.ok(
      !re.test(serverCode),
      `server.js appears to branch on the acoustic measurement (${re}). These `
      + 'numbers are a record, not a gate -- there is no corpus to set a bound '
      + 'from, and guessing one discards real speech silently.'
    );
  }
});

check('the sanitiser lives outside the gate module', () => {
  // Putting a deliberate non-gate inside lib/speechEvidence.js would invite
  // exactly the confusion these checks exist to prevent.
  const evidence = fs.readFileSync(path.join(root, 'lib/speechEvidence.js'), 'utf8');
  assert.ok(
    !/sanitiseAcoustics/.test(evidence),
    'the acoustic record has moved into the speech gate module; keep the thing '
    + 'that decides and the thing that merely observes in separate files'
  );
});

console.log('');
console.log(`passed ${passed}   failed ${failed}`);
if (failed > 0) process.exit(1);
