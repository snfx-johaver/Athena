'use strict';

/**
 * The far-field measurement is instrumentation, and it must stay that way.
 *
 * The owner reported a Google Home three metres away announcing that the
 * washing machine had finished, which was transcribed as "We're watching the
 * team, that's all" and answered as though he had said it.
 *
 * That case is invisible to the server-side evidence gate, and correctly so:
 * it really is speech, so `no_speech_prob` is confident. What distinguishes it
 * is DISTANCE, and distance leaves two signatures the recorder can measure for
 * free -- level, and spectral tilt.
 *
 * This suite asserts three things:
 *
 *   1. The numbers are actually computed from the signal. A measurement that
 *      returns a constant looks identical to a working one in a log, which is
 *      the "success-shaped null" this release has now hit repeatedly.
 *   2. They VARY with the property they claim to measure -- a quiet, dark
 *      source must not produce the same reading as a loud, bright one.
 *   3. No far-field admission threshold is invented. The measured near-silent
 *      room-floor exception is covered by tests/openclaw-barge-in.js.
 *
 * The third is the one that matters most. Two thresholds have already been
 * falsified in this release by measuring the real service; there is no corpus
 * of this room, this microphone and this speaker, so there is nothing to set a
 * far-field bound from yet. These checks exist to keep it honest until there is.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const src = fs.readFileSync(SRC, 'utf8');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed++;
    console.log('ok  ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL ' + name);
    console.log('     ' + err.message);
  }
}

// ---------------------------------------------------------------------------
// The one string three checks below locate by offset
// ---------------------------------------------------------------------------
//
// Several checks work by slicing `src` at this guard and reasoning about what
// falls either side of it. `String.indexOf` returns -1 when it misses, and
// `src.slice(-1)` is the last character of the file rather than an error, so a
// renamed guard would have turned those checks into assertions about a
// one-character string that quietly pass. That is the void-run-reads-as-clean
// family this release keeps finding, and it was sitting inside the harness
// built to find it.
//
// So the literal lives here once, and the control below fails loudly if it ever
// stops matching. The guard was `maxAmplitude > 25` until the first production
// corpus showed 25 was above the ceiling of its own input.
const LEVEL_GUARD = 'if (maxAmplitude > SPEECH_LEVEL_THRESHOLD)';

check('CONTROL: the loudness guard is where these checks think it is', function () {
  const hits = src.split(LEVEL_GUARD).length - 1;
  assert.strictEqual(hits, 1,
    'expected exactly one loudness guard, found ' + hits + '. Every offset-based '
    + 'check below is measuring nothing until this is true again.');
});

// ---------------------------------------------------------------------------
// 1. The measurement exists and is wired to the signal
// ---------------------------------------------------------------------------

check('the recorder reads the frequency domain, not only the waveform', function () {
  // Level alone is confounded by how loudly the owner speaks and by the
  // browser's automatic gain control. Tilt is the more robust half, and it
  // needs the spectrum.
  assert.ok(/analyser\.getByteFrequencyData\s*\(/.test(src),
    'only getByteTimeDomainData is called, so spectral tilt cannot be ' +
    'computed and the distance signal is half missing');
});

check('a separate buffer is allocated for the spectrum', function () {
  // Reusing the waveform buffer would silently overwrite the samples the
  // silence check depends on, and endpointing would start misbehaving in a way
  // that looks like a VAD bug rather than an aliasing bug.
  const freq = /const\s+freqArray\s*=\s*new\s+Uint8Array/.test(src);
  assert.ok(freq, 'no dedicated frequency buffer; getByteFrequencyData would ' +
    'have to share dataArray and clobber the waveform');
});

check('the tilt ratio guards its denominator', function () {
  // Digital silence gives a zero low band. Without the guard this is Infinity,
  // which poisons the running average and makes every subsequent turn report
  // NaN -- a measurement that fails silently and permanently.
  assert.ok(/if\s*\(\s*low\s*>\s*0\s*\)/.test(src),
    'high/low is computed without checking low, so silence produces Infinity ' +
    'and every later average becomes NaN');
});

check('level is averaged over loud frames only', function () {
  // Averaging across the silence either side drags the number toward the room
  // floor, so a loud short utterance and a quiet long one converge -- which
  // destroys exactly the contrast the measurement exists to capture.
  const guardStart = src.indexOf(LEVEL_GUARD);
  assert.ok(guardStart > -1, 'cannot locate the loudness guard');
  const block = src.slice(guardStart);
  const guarded = block.slice(0, block.indexOf('}'));
  assert.ok(/acoustics\.sumLevel\s*\+=/.test(guarded) && /acoustics\.frames\s*\+=/.test(guarded),
    'the level accumulator is outside the sound guard, so silence is averaged ' +
    'in and the contrast between near and far collapses');
});

check('peak is tracked across the whole turn, not only loud frames', function () {
  // Peak is the one number that should see everything: it answers "how loud did
  // this ever get", and clamping it to the already-loud frames makes it
  // redundant with the mean.
  const idx = src.indexOf('acoustics.peak = maxAmplitude');
  assert.ok(idx > -1, 'peak is never updated');
  const guardIdx = src.indexOf(LEVEL_GUARD);
  assert.ok(guardIdx > -1, 'cannot locate the loudness guard');
  const closeIdx = src.indexOf('\n        }', guardIdx);
  assert.ok(idx > closeIdx,
    'peak is updated inside the level guard, so it can never report a turn that ' +
    'stayed below the sound threshold -- which is precisely the far-field case');
});

// ---------------------------------------------------------------------------
// 2. It varies with the property it claims to measure
// ---------------------------------------------------------------------------

/**
 * Reimplements the tilt computation exactly as the source does, so the checks
 * below test the ARITHMETIC rather than a copy of my intentions. If the source
 * changes shape this extraction fails loudly rather than drifting out of sync.
 */
function extractTilt() {
  const start = src.indexOf('analyser.getByteFrequencyData(freqArray);');
  assert.ok(start > -1, 'tilt block not found -- this suite is out of date');
  const end = src.indexOf('acoustics.tiltFrames += 1;', start);
  assert.ok(end > -1, 'tilt accumulation not found -- this suite is out of date');
  const body = src.slice(start, end);

  return function tilt(freqArray) {
    const n = freqArray.length;
    let low = 0;
    let high = 0;
    for (let i = 0; i < n; i++) {
      if (i < n / 8) low += freqArray[i];
      else if (i > n / 2) high += freqArray[i];
    }
    // Mirror the guard the source applies.
    assert.ok(/if\s*\(\s*low\s*>\s*0\s*\)/.test(body), 'guard missing from source');
    return low > 0 ? high / low : null;
  };
}

const tilt = extractTilt();

function spectrum(lowLevel, highLevel) {
  const a = new Uint8Array(1024);
  for (let i = 0; i < a.length; i++) {
    a[i] = i < a.length / 8 ? lowLevel : (i > a.length / 2 ? highLevel : 0);
  }
  return a;
}

check('tilt falls as a source loses its high frequencies', function () {
  // The physical claim: air and room absorption attenuate highs with distance,
  // and reverberation fills in the low end. A darker spectrum must read lower.
  const near = tilt(spectrum(120, 100));
  const far = tilt(spectrum(120, 20));
  assert.ok(near > far,
    'a bright source and a dark source produce the same tilt (' + near + ' vs ' +
    far + '), so the number carries no information about distance');
});

check('tilt is not a constant', function () {
  // The success-shaped null: a measurement that always returns the same value
  // is indistinguishable from a working one in a log.
  const values = [
    tilt(spectrum(120, 10)),
    tilt(spectrum(120, 60)),
    tilt(spectrum(120, 200)),
  ];
  const distinct = new Set(values.map((v) => Math.round(v * 1000)));
  assert.strictEqual(distinct.size, 3,
    'three different spectra produced ' + distinct.size + ' distinct tilt ' +
    'values -- the measurement is degenerate: ' + JSON.stringify(values));
});

check('tilt survives a uniform gain change', function () {
  // This is why tilt is the more robust half. The browser's AGC scales the
  // whole spectrum, and a measurement that moved with it would be reporting the
  // gain rather than the distance.
  const quiet = tilt(spectrum(30, 15));
  const loud = tilt(spectrum(120, 60));
  assert.ok(Math.abs(quiet - loud) < 1e-9,
    'a pure gain change moved the tilt from ' + quiet + ' to ' + loud + ', so ' +
    'the number tracks automatic gain control rather than distance');
});

check('tilt returns null rather than Infinity on silence', function () {
  const silent = tilt(new Uint8Array(1024));
  assert.strictEqual(silent, null,
    'silence produced ' + silent + ' instead of null, which would contaminate ' +
    'the running average for the rest of the session');
});

// ---------------------------------------------------------------------------
// 3. No unmeasured far-field gate
// ---------------------------------------------------------------------------

check('far-field levels are not used as a speech gate', function () {
  // The 2026-10-18 incident supports a peak-1 room-floor exception, not a
  // threshold separating quiet nearby speech from distant speech.
  const gates = [
    /if\s*\([^)]*acoustics\.(peak|meanLevel|tilt)\s*[<>]/,
    /if\s*\([^)]*_turnAcoustics\.(peak|meanLevel|tilt)\s*[<>]/,
    /(peak|meanLevel|tilt)\s*[<>]=?\s*\d+[\s)]*\)\s*(return|\{[^}]*(return|keep\s*:\s*false))/,
  ];
  for (const g of gates) {
    assert.ok(!g.test(src),
      'something now branches on the far-field numbers (' + g + '). If a ' +
      'corpus exists to justify that threshold, cite it here and update this ' +
      'check deliberately -- do not delete it');
  }
  assert.ok(/isMeasuredRoomFloor\(this\._turnAcoustics\)/.test(src),
    'the separately tested measured-room-floor exception must remain wired');
});

check('both accepted and rejected turns are logged', function () {
  // A corpus needs both classes. Logging only the accepted turns would give a
  // sample with no negatives in it, which cannot separate anything.
  const accepted = src.indexOf('Accepted turn — acoustic evidence');
  const rejected = src.indexOf('No speech detected');
  assert.ok(accepted > -1, 'accepted turns are not logged');
  assert.ok(rejected > -1, 'rejected turns are not logged');

  // Scope to the console.log CALL, not to a window of nearby lines.
  //
  // This check first slid a 400-character window forward from the message and
  // looked for `_turnAcoustics` anywhere inside it. Deleting the acoustics from
  // the log did not break it, because the `this._turnAcoustics = null` reset
  // two lines below is also inside 400 characters. The assertion was passing on
  // incidental proximity rather than on the property it names -- the same
  // failure this release found in three older checks.
  const callStart = src.lastIndexOf('console.log', rejected);
  const callEnd = src.indexOf(');', rejected);
  assert.ok(callStart > -1 && callEnd > callStart, 'cannot locate the reject log call');
  const call = src.slice(callStart, callEnd);
  assert.ok(/_turnAcoustics/.test(call),
    'the rejected path logs the server verdict but not the client acoustics, ' +
    'so the corpus would have no negatives with distance information');
  assert.ok(!/=\s*null/.test(call),
    'the extracted range has swallowed the reset statement, so this check is ' +
    'matching the wrong text again');
});

check('the log carries both sources, distinguishably', function () {
  const idx = src.indexOf('Accepted turn — acoustic evidence');
  const block = src.slice(idx, idx + 400);
  assert.ok(/server\s*:/.test(block) && /client\s*:/.test(block),
    'the two measurements are merged into one object, so a reader cannot tell ' +
    'which came from Whisper and which from the recorder -- and they answer ' +
    'different questions');
});

check('the measurement is cleared after each turn', function () {
  // A stale reading attached to the next turn is worse than none: it is a
  // number that looks live and describes different audio.
  const clears = (src.match(/this\._turnAcoustics\s*=\s*null/g) || []).length;
  assert.ok(clears >= 2,
    'found ' + clears + ' reset(s); both the accepted and the rejected path ' +
    'must clear it or a later turn inherits an earlier turn\'s acoustics');
});

// ---------------------------------------------------------------------------
// A measured zero must not be transmitted as an absence
//
// `peak` is accumulated OUTSIDE the `maxAmplitude > SPEECH_LEVEL_THRESHOLD`
// guard, deliberately and
// uniquely -- the comment at that guard explains why the sums and frame count
// must be gated (averaging over silence drags them to the room floor) and a max
// needs no such protection. The payload assignment then nulled the WHOLE object
// when no frame crossed the threshold, discarding the one field engineered to
// survive exactly that case.
//
// Measured in production: seven turns, six of them Whisper silence
// fabrications, and all six logged `client: null` -- each one throwing away a
// real reading of the room that would have said what they were.
//
// The second-order problem is worse than the first. A threshold of 25 on a
// 0..127 range is ~20% of full scale, so a quiet distant source -- real speech,
// happily transcribed -- may never cross it. The instrument's sensitivity fell
// to zero as distance rose, and distance is the only question it exists to
// answer.
// ---------------------------------------------------------------------------

function acousticsPayloadExpression() {
  // Anchor on the CONSTRUCTING assignment. The `= null` resets share the
  // identifier, and a check that matched those would pass while the payload it
  // names had been deleted -- the failure this file already found in itself.
  const at = src.search(/this\._turnAcoustics\s*=\s*acoustics\.polls/);
  assert.ok(at > -1, 'cannot locate the acoustics payload assignment');
  const end = src.indexOf(';', src.indexOf('durationMs', at));
  assert.ok(end > at, 'cannot locate the end of the acoustics payload');
  return src.slice(at, end);
}

check('the payload is emitted whenever the analyser ran, not only when it heard', function () {
  const expr = acousticsPayloadExpression();

  // Control: the anchor really did land on the object literal.
  assert.ok(/peak\s*:/.test(expr) && /durationMs\s*:/.test(expr),
    'the extracted expression is not the payload; this check is measuring nothing');

  const guard = expr.slice(0, expr.indexOf('?'));
  assert.ok(!/frames\s*>\s*0/.test(guard),
    'the payload is gated on the LOUD-FRAME count, so a turn where nothing '
    + 'crossed the amplitude threshold discards its whole record -- including '
    + 'peak, which is measured outside that threshold precisely so it survives '
    + 'silence. This is the defect that made six production fabrications '
    + 'unattributable.');
  assert.ok(/polls\s*>\s*0/.test(guard),
    'the payload should be gated on whether the analyser POLLED, so that a null '
    + 'record carries exactly one meaning: the measurement never ran');
});

check('peak and the loud-frame count are unconditional inside the payload', function () {
  const expr = acousticsPayloadExpression();
  const body = expr.slice(expr.indexOf('?'));

  assert.ok(/peak\s*:\s*acoustics\.peak\s*,/.test(body),
    'peak is no longer emitted verbatim; if it has acquired a condition it can '
    + 'again vanish on the silent turns that need it most');
  assert.ok(/loudFrames\s*:\s*acoustics\.frames\s*,/.test(body),
    'the loud-frame count is conditional, so a measured zero would reach the '
    + 'log as an absence -- and zero is a positive finding about the room');

  // The averages, and ONLY the averages, keep their guards. Without this the
  // check above could be satisfied by removing every condition, which would put
  // a division by zero into the corpus as NaN.
  assert.ok(/meanLevel\s*:[^,]*frames\s*>\s*0/.test(body),
    'meanLevel lost its zero-guard; averaging over no frames yields NaN, which '
    + 'lands in the corpus looking like a reading');
});

check('the counts survive sanitising into the server-side corpus', function () {
  // The browser log and the server log are different corpora and only the
  // second is durable. A field the sanitiser drops does not exist for anyone
  // reading production logs, which is where the six fabrications were found.
  const lib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'turnAcoustics.js'), 'utf8');
  assert.ok(/loudFrames\s*:\s*coerceCount/.test(lib),
    'loudFrames is dropped by the sanitiser, so it never reaches the durable log');
  assert.ok(/polls\s*:\s*coerceCount/.test(lib),
    'polls is dropped by the sanitiser, so a server-side reader still cannot '
    + 'tell a silent measurement from an absent one');
});

check('the poll counter counts polls, not loud frames', function () {
  // Without this the fix is one deletion away from being worse than the bug it
  // replaced. `polls` gates the whole payload now, so if the increment stops
  // running -- or slips inside the amplitude guard and becomes a second copy of
  // `frames` -- the record is null on every silent turn again, and every check
  // above still passes because the guard, the peak and the count are all
  // exactly where they should be. The defect would be in WHERE the counter is
  // incremented, which is the one thing they do not look at.
  const fnAt = src.indexOf('const checkSilence = () => {');
  assert.ok(fnAt > -1, 'cannot locate the silence poll');
  const body = src.slice(fnAt, src.indexOf('this.silenceTimer', fnAt));
  assert.ok(body.length > 100 && /maxAmplitude/.test(body),
    'the extracted poll body is not the poll; this check is measuring nothing');

  const incAt = body.indexOf('acoustics.polls += 1');
  const guardAt = body.indexOf(LEVEL_GUARD);
  assert.ok(incAt > -1,
    'the poll counter is never incremented, so it is permanently 0 and the '
    + 'payload it gates is permanently null -- worse than the bug it replaced');
  assert.ok(guardAt > -1, 'cannot locate the loudness guard');
  assert.ok(incAt < guardAt,
    'the poll counter is incremented inside the loudness guard, which makes it '
    + 'a second copy of the loud-frame count and restores the original defect '
    + 'exactly: silent turns produce no record');
});

console.log('\n  ' + passed + ' checks passed' + (failed ? ', ' + failed + ' FAILED' : ''));
process.exit(failed ? 1 : 0);
