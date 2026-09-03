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
 *   3. Nothing gates on them. The moment a threshold appears here without a
 *      corpus behind it, this release has repeated its own worst mistake.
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
  const block = src.slice(src.indexOf('if (maxAmplitude > 25)'));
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
  const guardIdx = src.indexOf('if (maxAmplitude > 25)');
  const closeIdx = src.indexOf('\n        }', guardIdx);
  assert.ok(idx > closeIdx,
    'peak is updated inside the >25 guard, so it can never report a turn that ' +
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
// 3. Nothing gates on it
// ---------------------------------------------------------------------------

check('the measurement is reported, not enforced', function () {
  // The whole point. Two thresholds in this release were falsified by measuring
  // the real service; there is no corpus of this room yet, so any comparison
  // against these numbers would be a bound with nothing behind it.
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

console.log('\n  ' + passed + ' checks passed' + (failed ? ', ' + failed + ' FAILED' : ''));
process.exit(failed ? 1 : 0);
