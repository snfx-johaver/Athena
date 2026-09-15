/**
 * The wake word corpus could see the SCORE but never the SIGNAL.
 *
 * tests/wake-word-report.js defends the three cases the score corpus separates:
 *
 *   maxScore 0.84, consecutiveMax 3   just under the gate
 *   maxScore 0.91, consecutiveMax 1   the consecutive term rejected it
 *   maxScore 0.05, consecutiveMax 0   the model cannot hear it at all
 *
 * The third of those is still two findings wearing one face. "The model cannot
 * hear it" and "no usable signal ever reached the model" are different faults
 * with different fixes -- retrain the model, versus move the microphone, raise
 * the gain, or stop the browser muting it -- and `maxScore 0.05` is what BOTH
 * look like. Separating them needs the energy of the audio that produced the
 * score, alongside the score, for the same chunks.
 *
 * THE RISK THIS FILE EXISTS TO CONTAIN
 *
 * This is instrumentation on the wake word's own decision path, which is the
 * single most sensitive path in the voice stack: its thresholds were tuned
 * against a real room and against a false trigger where a washing machine was
 * transcribed, and they are not re-derivable from code. An instrument that
 * changes what it measures is worse than no instrument.
 *
 * So the load-bearing claim here is not "the energy numbers are right", it is
 * "adding them changed no detection". That claim is tested by EXECUTION against
 * a frozen copy of the pre-change decision logic, not by reading the diff.
 *
 * WHY THE BASELINE IS FROZEN IN THIS FILE
 *
 * The obvious baseline is `git show origin/main:...`. It is not used, for two
 * reasons: a checkout need not have that ref, and a test that silently skips
 * when its baseline is unavailable reports "no difference found" for "no
 * comparison made" -- which is the precise absence-of-data failure this whole
 * corpus exists to remove. A frozen copy always runs. Its cost is that a
 * deliberate future change to the detection rule turns this file red, which is
 * the correct outcome: that change should be conscious.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const {
  sanitiseWakeWordReport,
  MAX_RMS,
  MAX_SCORE,
} = require(path.join(root, 'lib/wakeWordReport'));

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`  ok  ${name}`);
    passed += 1;
  } catch (err) {
    console.log(`  ✗ ${name}`);
    console.log(`      ${err.message}`);
    failed += 1;
  }
}

const detectorSource = fs.readFileSync(
  path.join(root, 'public/js/frost/WakeWordDetector.js'), 'utf8');

// ---------------------------------------------------------------------------
// The frozen pre-change decision logic
//
// Verbatim from the detector on origin/main before energy instrumentation, with
// comments and blank lines removed by the same extractor applied to the live
// file. Stored as lines because it contains backticks.
// ---------------------------------------------------------------------------

const BASELINE_DECISION = [
  '      if (score >= this.threshold) {',
  '        this.consecutiveHits++;',
  '      } else {',
  '        this.consecutiveHits = 0;',
  '      }',
  '      this._window.chunks += 1;',
  '      this._window.sumScore += score;',
  '      if (score > this._window.maxScore) this._window.maxScore = score;',
  '      if (this.consecutiveHits > this._window.consecutiveMax) {',
  '        this._window.consecutiveMax = this.consecutiveHits;',
  '      }',
  '      const now = Date.now();',
  '      if (this.listeningSince && (now - this.listeningSince) < this.warmupMs) {',
  '        this.consecutiveHits = 0;',
  '        this._window.warmupChunks += 1;',
  '        return;',
  '      }',
  '      if (this.consecutiveHits >= this.consecutiveRequired && (now - this.lastDetection) >= this.cooldownMs) {',
  '        this.lastDetection = now;',
  '        this._window.detections += 1;',
  '        console.log(`[WakeWord] "Frost" detected! score=${score.toFixed(3)}`);',
  '        this._resetState();',
  '        this.onDetected(score);',
  "        window.dispatchEvent(new CustomEvent('wakeword', { detail: 'Frost' }));",
  '      }',
].join('\n');

const START_ANCHOR = '      if (score >= this.threshold) {';
const DISPATCH_ANCHOR =
  "window.dispatchEvent(new CustomEvent('wakeword', { detail: 'Frost' }));";

/** Pull the decision region out of the live detector, stripped the same way. */
function extractDecisionRegion(source) {
  const a = source.indexOf(START_ANCHOR);
  assert.notStrictEqual(a, -1, 'the decision region start anchor is gone');
  const d = source.indexOf(DISPATCH_ANCHOR, a);
  assert.notStrictEqual(d, -1, 'the wakeword dispatch anchor is gone');
  const end = source.indexOf('\n      }', d);
  assert.notStrictEqual(end, -1, 'could not find the end of the detection block');
  let region = source.slice(a, end + '\n      }'.length);
  region = region.replace(/\/\*[\s\S]*?\*\//g, '');
  region = region
    .split('\n')
    .filter((l) => l.trim() !== '' && !l.trim().startsWith('//'))
    .join('\n');
  return region;
}

function freshWindow() {
  return {
    chunks: 0, warmupChunks: 0, sumScore: 0, maxScore: 0,
    consecutiveMax: 0, detections: 0,
    rmsChunks: 0, sumRms: 0, maxRms: 0, rmsAtDetection: null,
    since: Date.now(),
  };
}

/**
 * Execute one decision region over a fixed [score, rms] sequence.
 *
 * `console.log` is silenced because the detection branch logs, and a suite that
 * prints the thing it is measuring is unreadable. It is restored in a finally,
 * so a throw inside the region cannot leave the rest of the suite mute.
 */
function runSequence(regionSource, sequence, overrides = {}) {
  const fn = new Function('score', 'rms', 'window', 'CustomEvent', regionSource);
  const detections = [];
  const ctx = Object.assign({
    threshold: 0.85,
    consecutiveRequired: 3,
    cooldownMs: 0,
    warmupMs: 1500,
    listeningSince: Date.now() - 600000,
    lastDetection: 0,
    consecutiveHits: 0,
    _window: freshWindow(),
    _resetState() { this.consecutiveHits = 0; },
    onDetected(s) { detections.push(Number(s.toFixed(4))); },
  }, overrides);

  const fakeWindow = { dispatchEvent() {} };
  const FakeCustomEvent = function () {};
  const realLog = console.log;
  console.log = () => {};
  try {
    for (const [score, rms] of sequence) {
      fn.call(ctx, score, rms, fakeWindow, FakeCustomEvent);
    }
  } finally {
    console.log = realLog;
  }
  return { detections, window: ctx._window };
}

// The fixed input sequence. Two clean detections separated by a miss, then a
// quiet tail -- chosen so that a change to either the threshold term or the
// consecutive term moves the RESULT, not just the intermediate counters.
const SEQUENCE = [
  [0.90, 0.30],
  [0.90, 0.31],
  [0.90, 0.32],
  [0.10, 0.05],
  [0.90, 0.40],
  [0.86, 0.41],
  [0.99, 0.42],
  [0.20, 0.02],
  [0.00, 0.00],
];

// Fields the baseline also writes. Energy fields are excluded because the
// baseline cannot write them; everything the baseline DID measure must be
// untouched, which is a stronger claim than "detections are untouched".
const SHARED_WINDOW_FIELDS =
  ['chunks', 'warmupChunks', 'sumScore', 'maxScore', 'consecutiveMax', 'detections'];

function sharedFields(w) {
  const out = {};
  for (const k of SHARED_WINDOW_FIELDS) out[k] = w[k];
  return out;
}

const liveRegion = extractDecisionRegion(detectorSource);

console.log('\nwake word energy corpus\n');

// ---------------------------------------------------------------------------
// The instrument does not move the thing it measures
// ---------------------------------------------------------------------------

check('CONTROL: the harness runs the frozen baseline and detects at all', () => {
  // Without this, "live matches baseline" is satisfied by a harness in which
  // neither arm detects anything -- two empty arrays comparing equal while
  // measuring nothing. Sameness alone is satisfied by a blind comparator.
  const base = runSequence(BASELINE_DECISION, SEQUENCE);
  assert.deepStrictEqual(base.detections, [0.9, 0.99],
    'the baseline harness does not reproduce the expected detections, so every comparison below is vacuous');
  assert.strictEqual(base.window.chunks, SEQUENCE.length);
});

check('the live decision region still parses and runs', () => {
  const live = runSequence(liveRegion, SEQUENCE);
  assert.ok(Array.isArray(live.detections));
  assert.strictEqual(live.window.chunks, SEQUENCE.length,
    'the live region did not accumulate every chunk');
});

check('detection outcomes are IDENTICAL to the pre-change logic', () => {
  const base = runSequence(BASELINE_DECISION, SEQUENCE);
  const live = runSequence(liveRegion, SEQUENCE);
  assert.deepStrictEqual(live.detections, base.detections,
    'adding energy instrumentation changed which chunks fire the wake word');
});

check('every pre-existing measurement is identical too', () => {
  const base = runSequence(BASELINE_DECISION, SEQUENCE);
  const live = runSequence(liveRegion, SEQUENCE);
  assert.deepStrictEqual(sharedFields(live.window), sharedFields(base.window),
    'the energy fields perturbed a measurement that already existed');
});

check('inertness holds during warm-up, where detection is suppressed', () => {
  // A different branch of the same path: warm-up returns early, so any
  // instrumentation placed after it silently stops measuring. Both arms must
  // agree about the suppression AND about the warm-up count.
  const opts = { listeningSince: Date.now(), warmupMs: 1500 };
  const base = runSequence(BASELINE_DECISION, SEQUENCE, opts);
  const live = runSequence(liveRegion, SEQUENCE, opts);
  assert.deepStrictEqual(base.detections, [], 'warm-up did not suppress detection in the baseline');
  assert.deepStrictEqual(live.detections, base.detections,
    'warm-up suppression differs after instrumentation');
  assert.strictEqual(live.window.warmupChunks, base.window.warmupChunks);
});

check('inertness holds when the cooldown is doing the suppressing', () => {
  const opts = { cooldownMs: 60000, lastDetection: Date.now() };
  const base = runSequence(BASELINE_DECISION, SEQUENCE, opts);
  const live = runSequence(liveRegion, SEQUENCE, opts);
  assert.deepStrictEqual(base.detections, [],
    'the cooldown did not suppress detection in the baseline, so this arm tests nothing');
  assert.deepStrictEqual(live.detections, base.detections,
    'cooldown suppression differs after instrumentation');
});

// ---------------------------------------------------------------------------
// The other side: the comparison can SEE a difference
//
// Every check above asserts sameness. Sameness is satisfied by a comparator
// that cannot tell anything apart, so each of these injects a defect that a
// careless instrument would plausibly have and requires the comparison to go
// red. Without these arms, deleting the entire decision region would pass.
// ---------------------------------------------------------------------------

check('MUTATION: instrumentation that resets the hit counter is caught', () => {
  const mutated = liveRegion.replace(
    'this._window.rmsChunks += 1;',
    'this._window.rmsChunks += 1; this.consecutiveHits = 0;');
  assert.notStrictEqual(mutated, liveRegion,
    'the mutation anchor is gone, so this arm silently tested nothing');
  const base = runSequence(BASELINE_DECISION, SEQUENCE);
  const bad = runSequence(mutated, SEQUENCE);
  assert.notDeepStrictEqual(bad.detections, base.detections,
    'an instrument that clears the consecutive counter was not detected');
});

check('MUTATION: instrumentation that returns early is caught', () => {
  const mutated = liveRegion.replace(
    'this._window.sumRms += rms;',
    'this._window.sumRms += rms; if (score > 0.95) return;');
  assert.notStrictEqual(mutated, liveRegion, 'the mutation anchor is gone');
  const base = runSequence(BASELINE_DECISION, SEQUENCE);
  const bad = runSequence(mutated, SEQUENCE);
  assert.notDeepStrictEqual(bad.detections, base.detections,
    'an instrument that swallows a chunk was not detected');
});

check('MUTATION: a shifted threshold is caught by the shared-field arm', () => {
  // This arm needs its OWN sequence. The shared SEQUENCE has no score between
  // 0.35 and 0.85, so halving the gate moves no score across it and the
  // mutation is genuinely invisible -- the arm passed its lexical anchor check
  // while testing nothing behavioural. A mutation arm that cannot observe its
  // own mutation is the same vacuity it exists to rule out, so the scores here
  // sit deliberately in the band the shift crosses.
  const midBand = [[0.50, 0.30], [0.50, 0.31], [0.50, 0.32]];
  const mutated = liveRegion.replace(
    'if (score >= this.threshold) {',
    'if (score >= this.threshold - 0.5) {');
  assert.notStrictEqual(mutated, liveRegion, 'the mutation anchor is gone');

  const base = runSequence(BASELINE_DECISION, midBand);
  assert.deepStrictEqual(base.detections, [],
    'the mid-band sequence already detects at the real gate, so the shift proves nothing');

  const bad = runSequence(mutated, midBand);
  assert.notDeepStrictEqual(sharedFields(bad.window), sharedFields(base.window),
    'a moved gate did not show up in the pre-existing measurements');
  assert.deepStrictEqual(bad.detections, [0.5],
    'the shifted gate did not produce the detection it should have');
});

// ---------------------------------------------------------------------------
// The energy numbers themselves
// ---------------------------------------------------------------------------

check('energy shares the SCORE population, not the chunk population', () => {
  // The whole diagnostic value is reading rms against score for the SAME
  // chunks: high energy with a low score means the model is deaf at a level it
  // should hear; low energy with a low score means the signal never arrived.
  // Two means over two different populations cannot be read against each other.
  const live = runSequence(liveRegion, SEQUENCE);
  assert.strictEqual(live.window.rmsChunks, live.window.chunks,
    'the energy denominator drifted from the score denominator on clean input');
});

check('there is no floor: silence is accumulated, not skipped', () => {
  // Same rule the score corpus already follows. A floor rebuilds the blindness
  // the instrument exists to remove -- rms 0 while he is speaking is the single
  // most informative row available.
  const quiet = [[0.1, 0], [0.1, 0], [0.1, 0]];
  const live = runSequence(liveRegion, quiet);
  assert.strictEqual(live.window.rmsChunks, 3,
    'zero-energy chunks were discarded, so a dead microphone looks like no data');
  assert.strictEqual(live.window.sumRms, 0);
  assert.strictEqual(live.window.maxRms, 0);
});

check('one broken buffer does not destroy the window it lands in', () => {
  // A single NaN added to a running sum poisons the mean for the whole window,
  // so several seconds of good energy data would be erased by one bad chunk.
  // This is a skip for BROKENNESS, which is not the same thing as a floor on
  // quietness -- the check above pins that distinction.
  const withNaN = [[0.1, 0.2], [0.1, NaN], [0.1, 0.4]];
  const live = runSequence(liveRegion, withNaN);
  assert.ok(Number.isFinite(live.window.sumRms),
    'a non-finite reading poisoned the running sum');
  assert.strictEqual(live.window.rmsChunks, 2,
    'the broken chunk was counted in the energy denominator');
  assert.strictEqual(live.window.chunks, 3,
    'the broken chunk must still count as a SCORED chunk');
  assert.notStrictEqual(live.window.rmsChunks, live.window.chunks,
    'rmsChunks < chunks is itself the finding that the audio path is broken, and must be visible');
});

check('the energy at the moment of detection is captured', () => {
  const live = runSequence(liveRegion, SEQUENCE);
  assert.strictEqual(live.window.rmsAtDetection, 0.42,
    'the detection energy is missing or is not the chunk that fired');
});

check('no detection leaves the detection energy NULL, never 0', () => {
  // A detection at rms 0 means it fired on silence, which is alarming and real.
  // No detection at all is an absence. They must not share a value -- the same
  // rule maxScore follows.
  const quiet = [[0.1, 0.3], [0.1, 0.3]];
  const live = runSequence(liveRegion, quiet);
  assert.strictEqual(live.window.rmsAtDetection, null,
    'an absent detection is reported as a measured energy of zero');
});

// ---------------------------------------------------------------------------
// The report shape reaching the server
// ---------------------------------------------------------------------------

check('the gate now travels in all four terms', () => {
  // The detector comment has always argued for four; only two were carried, so
  // a row could not distinguish a detection suppressed by cooldown from one
  // suppressed by warm-up. Both change what an identical set of scores means.
  for (const field of ['threshold', 'consecutiveRequired', 'cooldownMs', 'warmupMs']) {
    assert.ok(
      new RegExp(`${field}:\\s*this\\.${field}`).test(detectorSource),
      `the detector does not report its own ${field}`);
  }
});

check('the same scores under two cooldowns are distinguishable', () => {
  const a = sanitiseWakeWordReport({ chunks: 100, maxScore: 0.9, detections: 0, cooldownMs: 2000 });
  const b = sanitiseWakeWordReport({ chunks: 100, maxScore: 0.9, detections: 0, cooldownMs: 60000 });
  assert.notStrictEqual(a.cooldownMs, b.cooldownMs,
    'two windows suppressed by different cooldowns look identical');
});

check('energy survives the sanitiser', () => {
  const out = sanitiseWakeWordReport({
    chunks: 400, maxScore: 0.05, meanScore: 0.01,
    maxRms: 0.412345, meanRms: 0.001234, rmsChunks: 400, rmsAtDetection: 0.5,
  });
  assert.strictEqual(out.maxRms, 0.412345);
  assert.strictEqual(out.meanRms, 0.001234);
  assert.strictEqual(out.rmsChunks, 400);
  assert.strictEqual(out.rmsAtDetection, 0.5);
});

check('energy keeps six decimals, because five is where the answer is', () => {
  // A quiet room and a muted microphone differ below the fourth decimal.
  // Rounding them together merges the two readings this extension exists to
  // separate, so the loud case and the silent-but-live case must not collide.
  const out = sanitiseWakeWordReport({ chunks: 10, meanRms: 0.000123 });
  assert.strictEqual(out.meanRms, 0.000123, 'a live but very quiet mic rounded away to zero');
  const dead = sanitiseWakeWordReport({ chunks: 10, meanRms: 0 });
  assert.notStrictEqual(out.meanRms, dead.meanRms,
    'a quiet microphone and a dead one became the same number');
});

check('energy is ADDITIVE: a broken energy field cannot reject a window', () => {
  // Instrumentation that can destroy the corpus it is being added to is worse
  // than no instrumentation. Only `chunks` stays fatal.
  const out = sanitiseWakeWordReport({
    chunks: 400, maxScore: 0.84, consecutiveMax: 3, threshold: 0.85,
    maxRms: 'INJECTED', meanRms: NaN, rmsChunks: -1, rmsAtDetection: Infinity,
  });
  assert.ok(out, 'a malformed energy field discarded the whole window');
  assert.strictEqual(out.maxScore, 0.84, 'the score corpus was lost to an energy fault');
  assert.strictEqual(out.consecutiveMax, 3);
  assert.strictEqual(out.maxRms, null);
  assert.strictEqual(out.meanRms, null);
  assert.strictEqual(out.rmsChunks, null);
  assert.strictEqual(out.rmsAtDetection, null);
});

check('CONTROL: rejection still works, so the check above is not vacuous', () => {
  // If nothing could ever be rejected, "energy cannot reject a window" is true
  // by accident rather than by design.
  assert.strictEqual(sanitiseWakeWordReport({ maxRms: 0.5 }), null,
    'a window with no chunk count was accepted, so nothing is fatal any more');
});

check('impossible energy is rejected rather than clamped', () => {
  const base = { chunks: 100 };
  assert.strictEqual(sanitiseWakeWordReport({ ...base, maxRms: 1.5 }).maxRms, null,
    'an RMS above the normalised ceiling is impossible, not extreme');
  assert.strictEqual(sanitiseWakeWordReport({ ...base, maxRms: -0.1 }).maxRms, null);
  assert.strictEqual(sanitiseWakeWordReport({ ...base, meanRms: '0.5\nINJECTED' }).meanRms, null,
    'a string reached the log through the energy field');
  assert.strictEqual(sanitiseWakeWordReport({ ...base, maxRms: MAX_RMS }).maxRms, MAX_RMS,
    'the boundary value itself must be legal');
});

check('the RMS ceiling is its own constant, not the score ceiling reused', () => {
  // They are both 1 today and for unrelated reasons: a confidence is bounded by
  // the sigmoid that produced it, an RMS by the capture path delivering
  // normalised PCM with no gain stage. Collapsing them is the same error as
  // inferring "voice" from an absent `provider` key -- two sets that coincide
  // by coincidence. The moment a gain node appears, one ceiling moves.
  const lib = fs.readFileSync(path.join(root, 'lib/wakeWordReport.js'), 'utf8');
  assert.ok(/const MAX_RMS\s*=/.test(lib), 'MAX_RMS is not defined independently');
  assert.ok(!/MAX_RMS\s*=\s*MAX_SCORE/.test(lib),
    'MAX_RMS is aliased to MAX_SCORE, which couples two unrelated ceilings');
  assert.strictEqual(MAX_RMS, MAX_SCORE,
    'the two ceilings are expected to be equal TODAY; if this changed, the comment above needs revisiting');
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
