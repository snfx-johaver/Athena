'use strict';

/**
 * Sanitise one rolling wake word measurement window reported by a browser.
 *
 * WHY THIS CORPUS EXISTS
 *
 * The wake word was the only subsystem in this release with no server-side
 * instrument of any kind. The server sets `wakeWordThreshold` from settings and
 * then never learns what happened with it. `onDetected` fires only on SUCCESS,
 * so a wake word that fails to fire produces no event, no log line, and no
 * evidence -- the absence of a detection is represented by the absence of data.
 *
 * That matters because three quite different failures are currently
 * indistinguishable, and they demand three different fixes:
 *
 *   maxScore 0.84, consecutiveMax 3   just under the gate; lower the threshold
 *   maxScore 0.91, consecutiveMax 1   the CONSECUTIVE term is rejecting it, and
 *                                     the threshold is innocent
 *   maxScore 0.05, consecutiveMax 0   the model genuinely cannot hear it, and no
 *                                     constant anywhere fixes it
 *
 * All three render as silence today. A detector that never fires and a detector
 * that is switched off produce identical evidence, which is the exact failure
 * shape this release has spent its time removing.
 *
 * WHY THE GATE VALUES ARE PART OF THE RECORD
 *
 * `threshold` and `consecutiveRequired` are carried on every row rather than
 * assumed from the server's own settings. Two reasons, and the second is the
 * one that bites:
 *
 *   1. A score is meaningless without the gate it was compared against. 0.84 is
 *      a near miss at 0.85 and a comfortable pass at 0.75.
 *   2. The server cannot know what the client actually used. `consecutiveRequired`
 *      is configurable by signature and fixed by omission -- the call site passes
 *      only `threshold`, so the other three take constructor defaults -- and a
 *      cached browser can be running a different build entirely. A server-side
 *      copy would produce a confidently annotated row that is wrong, which is
 *      worse than an unannotated one.
 *
 * WHY NOTHING IS CLAMPED
 *
 * Same rule as lib/turnAcoustics.js: out-of-range values are rejected, not
 * clamped. A confidence outside 0..1 is impossible rather than extreme, and
 * clamping would turn a broken instrument into a plausible number and file it
 * in the corpus.
 */

// openWakeWord emits a sigmoid confidence, so 1 is the ceiling by construction.
const MAX_SCORE = 1;

// RMS shares the value 1 with MAX_SCORE and shares none of its reasoning, so it
// is a separate constant. A confidence is bounded by the sigmoid that produced
// it; an RMS is bounded because the worklet delivers normalised Float32 PCM
// straight from the mic with no gain stage between, so no sample exceeds 1 and
// therefore no root-mean-square of those samples can either.
//
// Collapsing them into one constant would be the same error as inferring "voice"
// from an absent `provider` key: two sets that coincide today for unrelated
// reasons. The moment a gain node appears in the capture path this ceiling moves
// and the confidence ceiling does not.
const MAX_RMS = 1;

// A window is reported every few seconds and chunks arrive ~30/sec. 100k leaves
// several orders of magnitude of headroom over any honest window while still
// rejecting a value that could only come from a broken counter.
const MAX_COUNT = 100000;

// A client that has been backgrounded can report a long window; a day is far
// beyond anything the reporting interval can produce and well short of the
// values an overflowed or negative clock would give.
const MAX_WINDOW_MS = 24 * 60 * 60 * 1000;

function coerceScore(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || value > MAX_SCORE) return null;
  return Math.round(value * 10000) / 10000;
}

function coerceCount(value, max) {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (value < 0 || value > max) return null;
  return value;
}

// Energy is kept to six decimals rather than four. A quiet room and a muted
// microphone differ in the fifth decimal, and rounding them together would
// merge the two readings this corpus was extended to separate.
function coerceRms(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || value > MAX_RMS) return null;
  return Math.round(value * 1000000) / 1000000;
}

function sanitiseWakeWordReport(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const out = {
    modelId: typeof raw.modelId === 'string' && /^(?:builtin|[a-f0-9-]{36}\.onnx)$/.test(raw.modelId)
      ? raw.modelId : null,
    chunks: coerceCount(raw.chunks, MAX_COUNT),
    warmupChunks: coerceCount(raw.warmupChunks, MAX_COUNT),
    // Null when the window processed nothing. Deliberately NOT defaulted to 0:
    // a mean of 0 says the model scored zero, which is a measurement, while
    // null says nothing was scored at all. Those are the two readings the whole
    // report exists to separate, so they must not share a value.
    maxScore: coerceScore(raw.maxScore),
    meanScore: coerceScore(raw.meanScore),
    consecutiveMax: coerceCount(raw.consecutiveMax, MAX_COUNT),
    detections: coerceCount(raw.detections, MAX_COUNT),
    windowMs: coerceCount(raw.windowMs, MAX_WINDOW_MS),
    threshold: coerceScore(raw.threshold),
    consecutiveRequired: coerceCount(raw.consecutiveRequired, MAX_COUNT),
    // The other two terms of the same gate. A cooldown and a warm-up each
    // suppress detections that the scores above say should have fired, so
    // without them an identical row has two readings.
    cooldownMs: coerceCount(raw.cooldownMs, MAX_WINDOW_MS),
    warmupMs: coerceCount(raw.warmupMs, MAX_WINDOW_MS),
    // Energy. Null rather than 0 when nothing contributed -- see the detector's
    // takeReport(). These are ADDITIVE: none of them can reject a window.
    // Instrumentation that can destroy the corpus it is being added to is worse
    // than no instrumentation, so only `chunks` remains fatal below.
    maxRms: coerceRms(raw.maxRms),
    meanRms: coerceRms(raw.meanRms),
    rmsChunks: coerceCount(raw.rmsChunks, MAX_COUNT),
    rmsAtDetection: coerceRms(raw.rmsAtDetection),
  };

  // `chunks` is the field that says a measurement happened at all. Without it
  // there is no window, only an assertion that there was one -- and unlike the
  // acoustics record there is no second field here that survives a silent
  // window, because every score in this report is conditional on a chunk.
  //
  // Note this rejects a malformed count rather than a zero one: `chunks: 0` is
  // a real and interesting reading (the detector was listening and no audio
  // reached the model), and it passes.
  if (out.chunks === null) return null;
  return out;
}

module.exports = {
  sanitiseWakeWordReport,
  MAX_SCORE,
  MAX_RMS,
  MAX_COUNT,
  MAX_WINDOW_MS,
};
