/**
 * The wake word had no server-side instrument at all.
 *
 * Every other finding in this release came from `docker logs`. The wake word
 * path produced nothing readable outside the owner's own browser console,
 * because `onDetected` fires only on SUCCESS -- so a wake word that fails to
 * fire generates no event, no line, and no evidence. The absence of a detection
 * was represented by the absence of data.
 *
 * That is the failure shape this release exists to remove. Three causes with
 * three different fixes are currently indistinguishable:
 *
 *   maxScore 0.84, consecutiveMax 3   just under the gate
 *   maxScore 0.91, consecutiveMax 1   the consecutive term rejected it
 *   maxScore 0.05, consecutiveMax 0   the model cannot hear it at all
 *
 * These checks defend the properties that keep those three separable.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const {
  sanitiseWakeWordReport,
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

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
}

const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const serverCode = stripComments(serverSource);
const voiceSource = fs.readFileSync(path.join(root, 'public/js/frost/VoiceController.js'), 'utf8');
const voiceCode = stripComments(voiceSource);
const detectorSource = fs.readFileSync(path.join(root, 'public/js/frost/WakeWordDetector.js'), 'utf8');
const detectorCode = stripComments(detectorSource);

console.log('\nwake word report\n');

check('CONTROL: the comment stripper works, tested on known input', () => {
  // Tested against a synthetic sample rather than against the real files.
  //
  // My first version of this control asserted `stripped.length < source.length`
  // -- which is false BY DESIGN here, because the stripper blanks comments to
  // equal-length spaces so that offsets into the stripped copy stay valid in
  // the original. The control encoded my memory of how a stripper usually works
  // instead of how this one does, and failed against correct code. An assertion
  // that encodes a reading cannot check a construct that contradicts it.
  const sample = 'keepA\n// hidden LINE\nkeepB /* hidden BLOCK */ keepC';
  const stripped = stripComments(sample);
  assert.strictEqual(stripped.length, sample.length,
    'blanking must preserve length, or every offset computed here is wrong');
  assert.ok(!stripped.includes('hidden LINE'), 'a line comment survived stripping');
  assert.ok(!stripped.includes('hidden BLOCK'), 'a block comment survived stripping');
  for (const kept of ['keepA', 'keepB', 'keepC']) {
    assert.ok(stripped.includes(kept), `the stripper ate real code: ${kept}`);
  }
  assert.ok(serverCode.length === serverSource.length,
    'the real file was stripped with a different length, invalidating offsets');
});

// ---------------------------------------------------------------------------
// The three cases the corpus has to separate
// ---------------------------------------------------------------------------

check('a near miss is distinguishable from a consecutive-term rejection', () => {
  const nearMiss = sanitiseWakeWordReport({
    chunks: 400, warmupChunks: 45, maxScore: 0.84, meanScore: 0.2,
    consecutiveMax: 3, detections: 0, windowMs: 15000, threshold: 0.85, consecutiveRequired: 3,
  });
  const consecutive = sanitiseWakeWordReport({
    chunks: 400, warmupChunks: 45, maxScore: 0.91, meanScore: 0.2,
    consecutiveMax: 1, detections: 0, windowMs: 15000, threshold: 0.85, consecutiveRequired: 3,
  });
  assert.ok(nearMiss.maxScore < nearMiss.threshold,
    'the near-miss case must show a best score under the gate');
  assert.ok(consecutive.maxScore > consecutive.threshold,
    'the consecutive case must show a best score OVER the gate, which is what acquits the threshold');
  assert.ok(consecutive.consecutiveMax < consecutive.consecutiveRequired,
    'the consecutive case must show the run length falling short of the requirement');
});

check('a model that cannot hear it at all is its own reading', () => {
  const deaf = sanitiseWakeWordReport({
    chunks: 400, warmupChunks: 45, maxScore: 0.05, meanScore: 0.01,
    consecutiveMax: 0, detections: 0, windowMs: 15000, threshold: 0.85, consecutiveRequired: 3,
  });
  assert.strictEqual(deaf.maxScore, 0.05,
    'a tiny score is the most informative row in the set and must survive');
});

check('there is no floor below which a score is discarded', () => {
  // A report that only fires above some level rebuilds the exact blindness it
  // exists to remove: it makes "the model heard nothing" look like "nothing was
  // reported", which is where this investigation started.
  for (const score of [0, 0.0001, 0.01, 0.05]) {
    const out = sanitiseWakeWordReport({ chunks: 10, maxScore: score });
    assert.ok(out, `a window with maxScore ${score} was discarded entirely`);
    assert.strictEqual(out.maxScore, score,
      `maxScore ${score} did not survive; a floor has been introduced`);
  }
});

check('the DETECTOR applies no floor either', () => {
  // The check above tests the sanitiser, which faithfully passes through
  // whatever it is handed -- so it cannot see a floor applied upstream, in the
  // detector, before the number is ever sent. Mutation proved it: wrapping the
  // accumulation in `if (score > 0.1)` passed every other check in this file.
  //
  // That is the property on the wrong side of the boundary. The client is where
  // a floor would actually be introduced, so the client is where it has to be
  // forbidden.
  const lines = detectorCode.split('\n');
  const accumulators = [
    'this._window.chunks += 1;',
    'this._window.sumScore += score;',
  ];
  for (const stmt of accumulators) {
    const hits = lines.filter((l) => l.includes(stmt));
    assert.strictEqual(hits.length, 1,
      `expected exactly one site for "${stmt}", found ${hits.length}`);
    assert.strictEqual(hits[0].trim(), stmt,
      `"${stmt}" shares its line with other code -- a floor or guard has been `
      + 'attached to the accumulation, so quiet windows stop being counted');
  }

  // The maxScore update is legitimately conditional (it is a maximum), so the
  // condition itself is pinned: it must compare against the window, never
  // against a level.
  const maxLine = lines.filter((l) => l.includes('this._window.maxScore = score'));
  assert.strictEqual(maxLine.length, 1, 'expected exactly one maxScore assignment');
  assert.ok(/if \(score > this\._window\.maxScore\)/.test(maxLine[0]),
    'the maxScore update is guarded by something other than the running maximum, '
    + 'which means a floor has been introduced where 0.05 would be dropped');
});

check('a measured zero and an unmeasured window are different values', () => {
  const measured = sanitiseWakeWordReport({ chunks: 400, maxScore: 0, meanScore: 0 });
  const silent = sanitiseWakeWordReport({ chunks: 0, maxScore: null, meanScore: null });
  assert.strictEqual(measured.maxScore, 0, 'a scored zero must reach the corpus as 0');
  assert.strictEqual(silent.maxScore, null, 'an unscored window must reach the corpus as null');
  assert.notStrictEqual(measured.maxScore, silent.maxScore,
    'the model scoring zero and nothing being scored must not share a value');
});

check('a window that processed no audio is a finding, not a rejection', () => {
  // The detector listening while no chunks reach the model is a broken audio
  // path. That is precisely the case that used to be invisible.
  const out = sanitiseWakeWordReport({
    chunks: 0, warmupChunks: 0, maxScore: null, meanScore: null,
    consecutiveMax: 0, detections: 0, windowMs: 15000, threshold: 0.85, consecutiveRequired: 3,
  });
  assert.ok(out, 'a zero-chunk window was discarded, so a dead audio path is still invisible');
  assert.strictEqual(out.chunks, 0);
});

// ---------------------------------------------------------------------------
// The gate values must travel with the data
// ---------------------------------------------------------------------------

check('the gate values are carried on the row', () => {
  const out = sanitiseWakeWordReport({
    chunks: 100, maxScore: 0.84, threshold: 0.85, consecutiveRequired: 3,
  });
  assert.strictEqual(out.threshold, 0.85,
    'a score is meaningless without the gate it was compared against');
  assert.strictEqual(out.consecutiveRequired, 3,
    'the consecutive term is half the gate and has never been observable');
});

check('the same score under two gates does not look the same', () => {
  const tight = sanitiseWakeWordReport({ chunks: 100, maxScore: 0.84, threshold: 0.85 });
  const loose = sanitiseWakeWordReport({ chunks: 100, maxScore: 0.84, threshold: 0.75 });
  assert.notStrictEqual(tight.threshold, loose.threshold,
    'two rows with identical scores under different gates must be distinguishable');
});

check('the client reports the gate it used, not a server-side copy', () => {
  // The server cannot know which build a cached browser is running, and
  // `consecutiveRequired` is configurable by signature but fixed by omission at
  // the call site. A server-stamped annotation would be confidently wrong.
  assert.ok(/threshold:\s*this\.threshold/.test(detectorCode),
    'the detector must report its own threshold');
  assert.ok(/consecutiveRequired:\s*this\.consecutiveRequired/.test(detectorCode),
    'the detector must report its own consecutive requirement');
});

// ---------------------------------------------------------------------------
// It is a log, so it is user input on its way into a log
// ---------------------------------------------------------------------------

check('a string never reaches the log', () => {
  const out = sanitiseWakeWordReport({ chunks: 5, maxScore: '0.9\nINJECTED' });
  assert.strictEqual(out.maxScore, null, 'a string score reached the corpus');
});

check('impossible values are rejected rather than clamped', () => {
  const base = { chunks: 100, maxScore: 0.5 };
  assert.strictEqual(sanitiseWakeWordReport({ ...base, maxScore: 1.5 }).maxScore, null,
    'a confidence above 1 is impossible, not extreme');
  assert.strictEqual(sanitiseWakeWordReport({ ...base, maxScore: -0.1 }).maxScore, null);
  assert.strictEqual(sanitiseWakeWordReport({ ...base, consecutiveMax: 2.5 }).consecutiveMax, null,
    'a fractional run length means the counter is broken');
  assert.strictEqual(sanitiseWakeWordReport({ ...base, maxScore: NaN }).maxScore, null);
  assert.strictEqual(sanitiseWakeWordReport({ ...base, maxScore: Infinity }).maxScore, null);
});

check('the boundary values themselves are accepted', () => {
  const out = sanitiseWakeWordReport({ chunks: 1, maxScore: MAX_SCORE, threshold: 0 });
  assert.strictEqual(out.maxScore, MAX_SCORE, 'a perfect confidence is legal');
  assert.strictEqual(out.threshold, 0, 'a zero gate is legal and worth being able to see');
});

check('one broken field does not discard the others', () => {
  const out = sanitiseWakeWordReport({
    chunks: 400, maxScore: 0.84, meanScore: 'x', consecutiveMax: 3, threshold: 0.85,
  });
  assert.strictEqual(out.maxScore, 0.84, 'a malformed meanScore discarded a valid maxScore');
  assert.strictEqual(out.meanScore, null);
});

check('a report without a chunk count is not a window', () => {
  // Every score in this report is conditional on a chunk, so without the count
  // there is no measurement -- only an assertion that there was one.
  assert.strictEqual(sanitiseWakeWordReport({ maxScore: 0.9 }), null);
  assert.strictEqual(sanitiseWakeWordReport({ chunks: 'x', maxScore: 0.9 }), null);
  assert.strictEqual(sanitiseWakeWordReport(null), null);
  assert.strictEqual(sanitiseWakeWordReport([]), null);
  assert.strictEqual(sanitiseWakeWordReport('chunks'), null);
});

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

check('the server has a wake word instrument at all', () => {
  // The literal absence this whole file exists to remove. Before 5.4.24 a grep
  // for a wake word log line in server.js returned nothing.
  assert.ok(serverCode.includes("'[AI] Wake word window:'"),
    'no wake word log line exists, so the corpus is still empty');
  assert.ok(/app\.post\(\s*'\/api\/ai\/wake-word-report'/.test(serverCode),
    'the report route is missing');
});

check('CONTROL: the must-exist grep works on this file', () => {
  assert.ok(serverCode.includes("'[AI] Whisper turn:'"),
    'the control line is missing, so the check above proves nothing about grep');
});

check('the route is authenticated and rate limited like its neighbours', () => {
  const m = serverCode.match(/app\.post\(\s*'\/api\/ai\/wake-word-report',([^)]*)\)/);
  assert.ok(m, 'could not read the route signature');
  assert.ok(m[1].includes('aiLimiter'), 'the report route is not rate limited');
  assert.ok(m[1].includes('requireAuth'), 'the report route is not authenticated');
});

check('the detector accumulates before the warm-up return', () => {
  // Warm-up returns early. If accumulation sat after it, every window during
  // warm-up would report zero chunks and look like a dead audio path.
  const accumulate = detectorCode.indexOf('this._window.chunks += 1');
  const warmupReturn = detectorCode.indexOf('this._window.warmupChunks += 1');
  assert.notStrictEqual(accumulate, -1, 'the detector does not accumulate chunks');
  assert.notStrictEqual(warmupReturn, -1, 'warm-up chunks are not counted');
  assert.ok(accumulate < warmupReturn,
    'accumulation happens after the warm-up return, so warm-up windows report nothing');
});

check('taking a report resets the window', () => {
  // Without the reset every window is cumulative, so `maxScore` becomes a
  // lifetime high-water mark and a single loud moment hides every quiet one
  // after it.
  const body = detectorCode.slice(detectorCode.indexOf('takeReport()'));
  assert.ok(body.slice(0, 800).includes('this._resetWindow()'),
    'takeReport does not reset, so the window is cumulative and quiet turns are masked');
});

check('a detection is counted in the window', () => {
  assert.ok(detectorCode.includes('this._window.detections += 1'),
    'detections are not counted, so a working wake word and a broken one both report 0');
});

check('the reporter cannot break the thing it measures', () => {
  // Anchored on the METHOD DEFINITION, not on the name. `indexOf` on the bare
  // name matches the CALL SITE first -- two producers, one string -- and slicing
  // from there reads unrelated code and reports a false absence. Same shape as
  // the `null` with two producers that this release has now hit three times.
  const start = voiceCode.indexOf('_startWakeWordReporting() {');
  assert.notStrictEqual(start, -1, 'the reporter method is not defined');
  const body = voiceCode.slice(start, start + 1800);
  assert.ok(/\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/.test(body),
    'a failed telemetry POST is not swallowed, so an instrument can kill the wake word');
});

check('CONTROL: the method anchor is not the call site', () => {
  const callSite = voiceCode.indexOf('this._startWakeWordReporting();');
  const definition = voiceCode.indexOf('_startWakeWordReporting() {');
  assert.notStrictEqual(callSite, -1, 'the reporter is never started');
  assert.notStrictEqual(definition, -1, 'the reporter is never defined');
  assert.notStrictEqual(callSite, definition,
    'the anchor used above cannot tell a call from a definition');
});

check('the reporter is torn down with the controller', () => {
  const stopIdx = voiceCode.indexOf('\n  stop() {');
  assert.notStrictEqual(stopIdx, -1, 'could not find stop()');
  const body = voiceCode.slice(stopIdx, stopIdx + 400);
  assert.ok(body.includes('_stopWakeWordReporting()'),
    'the interval outlives stop(), so it keeps posting against a null detector');
});

check('the interval is not per-chunk', () => {
  const m = voiceCode.match(/WAKE_WORD_REPORT_INTERVAL_MS\s*=\s*(\d+)/);
  assert.ok(m, 'the reporting interval is not a named constant');
  const ms = Number(m[1]);
  assert.ok(ms >= 5000,
    `reporting every ${ms}ms is close to per-chunk and floods the log it is meant to make readable`);
  assert.ok(ms <= 60000,
    `reporting every ${ms}ms is too slow to explain an interaction the owner is describing from memory`);
});

console.log(`\npassed ${passed}   failed ${failed}\n`);
process.exit(failed === 0 ? 0 : 1);
