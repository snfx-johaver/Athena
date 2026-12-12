'use strict';

/**
 * Behavioural tests for VoiceController's realtime audio scheduling.
 *
 * WHY THIS FILE EXISTS
 *
 * PR #130 fixed two defects in _playAudioQueue / _stopAudioPlayback:
 *
 *   1. Chunks were scheduled at ctx.currentTime with zero lead, so any delay
 *      in the 50ms poller clamped silently and discarded the gap -- the
 *      stutter. Fixed with a scheduling lead (AUDIO_SCHEDULE_LEAD_SEC) and a
 *      counted, observable underrun instead of a silent clamp.
 *   2. _stopAudioPlayback cleared the queue and a flag but never stopped
 *      BufferSourceNodes already handed to source.start() -- barge-in could
 *      not cancel audio already committed to play. Fixed by retaining every
 *      scheduled source and stopping each one, individually try/caught.
 *
 * tests/voice-dismiss-teardown.js is 435 lines about teardown and contains
 * ZERO references to _stopAudioPlayback, _scheduledSources, BufferSource, or
 * audioQueue. The suite whose entire subject is teardown cannot see this
 * defect, before or after the fix -- nothing in the repository distinguished
 * the fix from its absence. This file is that missing instrument.
 *
 * WHAT THIS FILE DOES NOT DO: assert that a symbol like `_scheduledSources`
 * appears in the source. A sibling session shipped code that threw on every
 * request while its own unit tests happily asserted the call existed --
 * source-symbol assertions cannot catch that class of bug. Every check below
 * EXECUTES the real method bodies (extracted from the shipped file with a
 * brace-matching parser, the same technique tests/timeout-error-attribution.js
 * uses) against a fake AudioContext and a fake `window`, and asserts on what
 * the code actually DID: which nodes had .stop() called, what time a source
 * was told to start at, whether a counter actually moved.
 *
 * Where a check could pass vacuously (an arm that never exercises the
 * behaviour it claims to), a MUST-FAIL mutation control is included: the same
 * arm is re-run against a deliberately broken copy of the method body, and the
 * assertion must flip. If a MUST-FAIL control does not fail, the arm above it
 * is not measuring what it claims to and must be treated as broken, not green.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const VC_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const src = fs.readFileSync(VC_PATH, 'utf8');

let checks = 0;
let failed = 0;
const pending = [];
// `check` only registers work here; nothing runs until run() awaits each
// entry in order below. This lets the same helper name be used for both sync
// and async checks (several ARMs must await the shipped async
// _playAudioQueue) without the caller having to know which is which.
function check(name, fn) {
  pending.push({ name, fn });
}
async function run() {
  for (const { name, fn } of pending) {
    checks += 1;
    try {
      await fn();
      console.log('  ok  ' + name);
    } catch (err) {
      failed += 1;
      console.error('  FAIL  ' + name);
      console.error('        ' + err.message);
    }
  }
}

console.log('\nvoice audio scheduling: behavioural checks against the shipped code\n');

// ---------------------------------------------------------------------------
// Extraction: brace-matching parser, aware of comments and string literals so
// a `{` or `}` inside a comment/string cannot desynchronise the match. Copied
// in spirit from tests/timeout-error-attribution.js -- the same instrument,
// reused rather than reinvented so a bug in the matcher is one bug, not two.
// ---------------------------------------------------------------------------
function bodyAfter(source, anchor) {
  const at = source.indexOf(anchor);
  if (at < 0) return null;
  const open = source.indexOf('{', at + anchor.length - 1);
  if (open < 0) return null;
  let depth = 0, inStr = null, inLine = false, inBlock = false;
  for (let i = open; i < source.length; i++) {
    const c = source[i], n = source[i + 1];
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
    if (inStr) {
      if (c === '\\') { i++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '/' && n === '/') { inLine = true; i++; continue; }
    if (c === '/' && n === '*') { inBlock = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return source.slice(open + 1, i); }
  }
  return null;
}

const playBody = bodyAfter(src, 'async _playAudioQueue() {');
const stopBody = bodyAfter(src, '_stopAudioPlayback() {');
const b64Body = bodyAfter(src, '_base64ToArrayBuffer(base64) {');
const leadMatch = src.match(/const AUDIO_SCHEDULE_LEAD_SEC = ([\d.]+);/);

// --- controls on the extraction itself, before anything built from it is
// trusted. A null body would make every check below either throw at setup
// (loud) or, worse, build a function from an empty string that silently does
// nothing (quiet) -- these must be caught here, first, and RUN IMMEDIATELY
// (not deferred like the ARMs below) because everything after this gate is
// built from what they validate.
let extractionOk = true;
function extractionCheck(name, fn) {
  checks += 1;
  try {
    fn();
    console.log('  ok  ' + name);
  } catch (err) {
    failed += 1;
    extractionOk = false;
    console.error('  FAIL  ' + name);
    console.error('        ' + err.message);
  }
}
extractionCheck('CONTROL: _playAudioQueue body was located', () => {
  assert.ok(playBody !== null && playBody.length > 500, 'body missing or suspiciously short');
});
extractionCheck('CONTROL: _stopAudioPlayback body was located', () => {
  assert.ok(stopBody !== null && stopBody.length > 200, 'body missing or suspiciously short');
});
extractionCheck('CONTROL: _base64ToArrayBuffer body was located', () => {
  assert.ok(b64Body !== null && b64Body.length > 20, 'body missing or suspiciously short');
});
extractionCheck('CONTROL: AUDIO_SCHEDULE_LEAD_SEC was found as a real, parseable constant', () => {
  assert.ok(leadMatch, 'constant declaration not found');
  assert.ok(Number.isFinite(Number(leadMatch[1])) && Number(leadMatch[1]) > 0);
});
extractionCheck('CONTROL: the extractor returns null for a method that does not exist', () => {
  assert.strictEqual(bodyAfter(src, 'async _thisMethodDoesNotExist() {'), null);
});

if (!extractionOk) {
  console.log('\nExtraction controls failed; every check below would be built on sand. Stopping here.');
  console.log(`\npassed ${checks - failed}   failed ${failed}\n`);
  process.exit(1);
}

const AUDIO_SCHEDULE_LEAD_SEC = Number(leadMatch[1]);

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

/** One fake BufferSourceNode. Records what was done to it; nothing more. */
function makeFakeSource() {
  return {
    buffer: null,
    onended: null,
    _connected: false,
    _startedAt: null,
    _stopped: false,
    _stopCallCount: 0,
    _throwOnStop: false,
    _output: null,
    connect(output) { this._connected = true; this._output = output; },
    start(t) { this._startedAt = t; },
    stop() {
      this._stopCallCount += 1;
      if (this._throwOnStop) throw new Error('DOMException: node already stopped');
      this._stopped = true;
    },
  };
}

/**
 * A fake AudioContext whose `currentTime` is entirely under the test's
 * control -- there is no wall clock here, which is the point: the real bug
 * (a 50ms poller is not a real-time scheduler) is about the RELATIONSHIP
 * between scheduled time and current time, not about any specific duration,
 * so the fake asserts that relationship directly instead of trying to race a
 * real clock in CI.
 */
function makeFakeCtx({ onCreateSource } = {}) {
  const created = [];
  const ctx = {
    _t: 0,
    get currentTime() { return ctx._t; },
    state: 'running',
    destination: {},
    createGain() {
      const gain = {
        context: ctx,
        gain: { value: 1 },
        connectedTo: null,
        connect(destination) { this.connectedTo = destination; },
      };
      return gain;
    },
    createBuffer(channels, length, rate) {
      return {
        duration: length / rate,
        getChannelData: () => ({ set() {} }),
      };
    },
    createBufferSource() {
      if (onCreateSource) onCreateSource(created.length);
      const s = makeFakeSource();
      created.push(s);
      return s;
    },
  };
  return { ctx, created };
}

/** base64 for N int16 samples of silence -- content is irrelevant here; only
 * the sample COUNT (and therefore buffer.duration) matters to scheduling. */
function silentChunk(sampleCount) {
  return Buffer.from(new Int16Array(sampleCount).buffer).toString('base64');
}

/** Builds the real, shipped _playAudioQueue as a standalone async function,
 * bound to whatever `this` the caller supplies via .call(). */
function realPlayFn() {
  return new Function(
    'AUDIO_SCHEDULE_LEAD_SEC', 'window', 'AudioContext',
    'return (async function () {' + playBody + '\n});'
  )(AUDIO_SCHEDULE_LEAD_SEC, fakeWindowFactory(), function Unused() {});
}

/** Builds the real, shipped _stopAudioPlayback the same way. */
function realStopFn(bodyOverride) {
  return new Function(
    'window',
    'return (function () {' + (bodyOverride || stopBody) + '\n});'
  )(fakeWindowFactory());
}

function realB64Fn() {
  return new Function('base64', b64Body);
}

function fakeWindowFactory() {
  return { _frostSetSpeaking: null, _frostSetAudioLevel: null, _frostSetAudioUnderruns: null };
}

function makeFakeThis(ctx) {
  return {
    isPlayingAudio: true,
    realtimeAudioCtx: ctx,
    outputMuted: false,
    _realtimeOutputGain: null,
    audioQueue: [],
    _scheduledSources: [],
    audioUnderrunCount: 0,
    _base64ToArrayBuffer: realB64Fn(),
    _setState() {},
  };
}

check('realtime follow-up waits for the last actual audio end, not the scheduled time', async () => {
  const { ctx, created } = makeFakeCtx();
  const voice = makeFakeThis(ctx);
  let followUps = 0;
  voice._armRealtimeFollowUp = () => { followUps++; };
  voice.audioQueue = [silentChunk(2400), silentChunk(2400), null];
  await realPlayFn().call(voice);
  assert.equal(created.length, 2);
  assert.equal(followUps, 0, 'scheduling does not prove playback ended');
  created[0].onended();
  assert.equal(followUps, 0, 'the first audio buffer is not the final buffer');
  created[1].onended();
  assert.equal(followUps, 1, 'the actual final end opens the follow-up');
});

const muteBody = bodyAfter(src, 'setOutputMuted(muted) {');
const interruptBody = bodyAfter(src, 'interruptBackgroundSpeech() {');
extractionCheck('CONTROL: setOutputMuted body was located', () => {
  assert.ok(muteBody !== null && muteBody.length > 40, 'mute method missing or suspiciously short');
  assert.ok(interruptBody !== null && interruptBody.length > 40, 'actual background interruption dependency missing');
});

check('output mute immediately affects active HTTP audio and realtime gain', () => {
  const setOutputMuted = new Function('return function (muted) {' + muteBody + '\n};')();
  const interruptBackgroundSpeech = new Function('return function () {' + interruptBody + '\n};')();
  const currentAudio = { muted: false };
  const realtimeOutputGain = { gain: { value: 1 } };
  const fakeThis = { currentAudio, _realtimeOutputGain: realtimeOutputGain, outputMuted: false,
    interruptBackgroundSpeech };

  assert.strictEqual(setOutputMuted.call(fakeThis, true), true);
  assert.strictEqual(currentAudio.muted, true, 'active HTML audio must mute immediately');
  assert.strictEqual(realtimeOutputGain.gain.value, 0, 'active realtime output must mute immediately');
  assert.strictEqual(setOutputMuted.call(fakeThis, false), false);
  assert.strictEqual(currentAudio.muted, false, 'active HTML audio must unmute immediately');
  assert.strictEqual(realtimeOutputGain.gain.value, 1, 'active realtime output must unmute immediately');
});

// ---------------------------------------------------------------------------
// ARM 1 -- barge-in stops what is already scheduled
// ---------------------------------------------------------------------------

check('ARM 1: _stopAudioPlayback calls .stop() on every source already scheduled', async () => {
  const { ctx, created } = makeFakeCtx();
  const fakeThis = makeFakeThis(ctx);
  fakeThis.audioQueue = [silentChunk(2400), silentChunk(2400), silentChunk(2400)]; // 0.1s each

  await realPlayFn().call(fakeThis);

  assert.strictEqual(created.length, 3, `expected 3 sources scheduled, got ${created.length}`);
  assert.ok(fakeThis._realtimeOutputGain, 'realtime playback must use a dedicated output gain');
  assert.strictEqual(fakeThis._realtimeOutputGain.connectedTo, ctx.destination);
  assert.ok(created.every((source) => source._output === fakeThis._realtimeOutputGain),
    'every scheduled source must pass through the mute gain');
  assert.strictEqual(fakeThis._scheduledSources.length, 3, 'all 3 should still be tracked before stop');

  realStopFn().call(fakeThis);

  assert.ok(created.every((s) => s._stopped), 'not every scheduled source was stopped');
  assert.strictEqual(fakeThis._scheduledSources.length, 0, 'the tracking list must be cleared after stop');
});

check('MUST-FAIL CONTROL for ARM 1: with the stop loop removed, sources are NOT stopped', () => {
  // Simulates reverting the fix: the retained-sources loop is deleted, exactly
  // reproducing the pre-fix defect where `source` fell out of scope. Anchored
  // on the exact statement boundaries (declaration through the closing brace
  // of the for-loop) rather than a greedy regex, so the mutation cannot eat
  // into or leave behind a dangling brace from a neighbouring statement.
  const loopStart = stopBody.indexOf('const sources = this._scheduledSources');
  const loopEnd = stopBody.indexOf('\n\n', stopBody.indexOf('for (const { source } of sources) {'));
  assert.ok(loopStart >= 0 && loopEnd > loopStart, 'could not locate the retained-sources loop to mutate');
  const mutatedStopBody = stopBody.slice(0, loopStart)
    + 'this._scheduledSources = [];'
    + stopBody.slice(loopEnd);
  assert.notStrictEqual(mutatedStopBody, stopBody, 'mutation did not change anything -- fix the slice points, not the test');

  const { ctx, created } = makeFakeCtx();
  const fakeThis = makeFakeThis(ctx);
  fakeThis.audioQueue = [silentChunk(2400), silentChunk(2400)];

  return realPlayFn().call(fakeThis).then(() => {
    realStopFn(mutatedStopBody).call(fakeThis);
    assert.ok(
      created.some((s) => !s._stopped),
      'MUST-FAIL arm stayed green: it is not sensitive to the loop being removed, ' +
      'so ARM 1 above proves nothing about this code path'
    );
  });
});

// ---------------------------------------------------------------------------
// ARM 2 -- one throwing node cannot block the rest from stopping
// ---------------------------------------------------------------------------

check('ARM 2: a source that throws on stop() does not prevent the others from stopping', async () => {
  const { ctx, created } = makeFakeCtx();
  const fakeThis = makeFakeThis(ctx);
  fakeThis.audioQueue = [silentChunk(2400), silentChunk(2400), silentChunk(2400)];

  await realPlayFn().call(fakeThis);
  assert.strictEqual(created.length, 3);
  created[1]._throwOnStop = true; // the middle node is the hostile one

  assert.doesNotThrow(() => realStopFn().call(fakeThis),
    '_stopAudioPlayback must not propagate a stop() exception from one node');

  assert.ok(created[0]._stopped, 'source #1 (before the throwing node) was not stopped');
  assert.strictEqual(created[1]._stopCallCount, 1, 'the throwing node should still have had stop() attempted');
  assert.ok(created[2]._stopped, 'source #3 (after the throwing node) was not stopped');
});

// ---------------------------------------------------------------------------
// ARM 3 -- the scheduling lead is real, not merely non-negative
// ---------------------------------------------------------------------------

check('ARM 3: the first source is scheduled at least AUDIO_SCHEDULE_LEAD_SEC ahead of currentTime', async () => {
  const { ctx, created } = makeFakeCtx();
  ctx._t = 5; // an arbitrary non-zero "now", so passing by coincidence at t=0 is not possible
  const fakeThis = makeFakeThis(ctx);
  fakeThis.audioQueue = [silentChunk(2400)];

  await realPlayFn().call(fakeThis);

  assert.strictEqual(created.length, 1);
  assert.ok(
    created[0]._startedAt >= ctx._t + AUDIO_SCHEDULE_LEAD_SEC - 1e-9,
    `first source started at ${created[0]._startedAt}, expected >= ${ctx._t + AUDIO_SCHEDULE_LEAD_SEC} ` +
    '(currentTime + the scheduling lead, not merely > currentTime)'
  );
});

check('MUST-FAIL CONTROL for ARM 3: a zero-lead mutation starts exactly at currentTime', async () => {
  const mutatedPlayBody = playBody.replace(
    'let scheduledTime = ctx.currentTime + AUDIO_SCHEDULE_LEAD_SEC;',
    'let scheduledTime = ctx.currentTime;'
  );
  assert.notStrictEqual(mutatedPlayBody, playBody, 'mutation did not change anything -- fix the string, not the test');

  const mutatedPlayFn = new Function(
    'AUDIO_SCHEDULE_LEAD_SEC', 'window', 'AudioContext',
    'return (async function () {' + mutatedPlayBody + '\n});'
  )(AUDIO_SCHEDULE_LEAD_SEC, fakeWindowFactory(), function Unused() {});

  const { ctx, created } = makeFakeCtx();
  ctx._t = 5;
  const fakeThis = makeFakeThis(ctx);
  fakeThis.audioQueue = [silentChunk(2400)];

  await mutatedPlayFn.call(fakeThis);
  assert.ok(
    created[0]._startedAt < ctx._t + AUDIO_SCHEDULE_LEAD_SEC,
    'MUST-FAIL arm stayed green against a zero-lead mutation: ARM 3 cannot actually detect a missing lead'
  );
});

// ---------------------------------------------------------------------------
// ARM 4 -- the underrun counter actually counts, and is actually observable
// ---------------------------------------------------------------------------

check('ARM 4: a late-arriving chunk increments audioUnderrunCount and notifies the window hook', async () => {
  const underrunReports = [];
  const { ctx } = makeFakeCtx({
    onCreateSource(index) {
      // Simulate the real defect condition -- the poller was delayed past the
      // second chunk's scheduled start -- by advancing the fake clock past it
      // at the exact moment the second source is being built, mirroring what
      // a slow main thread does to a real AudioContext's real clock.
      if (index === 1) ctx._t = 1000;
    },
  });
  const fakeThis = makeFakeThis(ctx);
  fakeThis.audioQueue = [silentChunk(2400), silentChunk(2400)];

  const win = fakeWindowFactory();
  win._frostSetAudioUnderruns = (n) => underrunReports.push(n);
  const playFn = new Function(
    'AUDIO_SCHEDULE_LEAD_SEC', 'window', 'AudioContext',
    'return (async function () {' + playBody + '\n});'
  )(AUDIO_SCHEDULE_LEAD_SEC, win, function Unused() {});

  assert.strictEqual(fakeThis.audioUnderrunCount, 0, 'sanity: starts at zero');
  await playFn.call(fakeThis);

  assert.strictEqual(fakeThis.audioUnderrunCount, 1,
    `expected exactly one underrun, got ${fakeThis.audioUnderrunCount}`);
  assert.deepStrictEqual(underrunReports, [1],
    'window._frostSetAudioUnderruns must be called with the new count -- a counter nobody is told about is the same failure family as the silent clamp being fixed');
});

check('ARM 4 control: timely chunks leave audioUnderrunCount at zero', async () => {
  const { ctx } = makeFakeCtx();
  const fakeThis = makeFakeThis(ctx);
  fakeThis.audioQueue = [silentChunk(2400), silentChunk(2400)];

  await realPlayFn().call(fakeThis);

  assert.strictEqual(fakeThis.audioUnderrunCount, 0,
    'a timely stream must not report an underrun');
});

check('MUST-FAIL CONTROL for ARM 4: with the increment removed, a late chunk is silent again', async () => {
  const mutatedPlayBody = playBody.replace('this.audioUnderrunCount += 1;', '/* removed */');
  assert.notStrictEqual(mutatedPlayBody, playBody, 'mutation did not change anything -- fix the string, not the test');

  const mutatedPlayFn = new Function(
    'AUDIO_SCHEDULE_LEAD_SEC', 'window', 'AudioContext',
    'return (async function () {' + mutatedPlayBody + '\n});'
  )(AUDIO_SCHEDULE_LEAD_SEC, fakeWindowFactory(), function Unused() {});

  const { ctx } = makeFakeCtx({ onCreateSource(index) { if (index === 1) ctx._t = 1000; } });
  const fakeThis = makeFakeThis(ctx);
  fakeThis.audioQueue = [silentChunk(2400), silentChunk(2400)];

  await mutatedPlayFn.call(fakeThis);
  assert.strictEqual(
    fakeThis.audioUnderrunCount, 0,
    'MUST-FAIL arm stayed at a non-zero count with the increment removed: ARM 4 cannot actually detect a silent clamp'
  );
});

// ---------------------------------------------------------------------------
// ARM 5 -- onended is neutralised before stop(), so a stale handler cannot
// act on a later playback generation's bookkeeping
// ---------------------------------------------------------------------------

check('ARM 5: onended is nulled before stop(), so it cannot fire into a later generation', async () => {
  const { ctx, created } = makeFakeCtx();
  const fakeThis = makeFakeThis(ctx);
  fakeThis.audioQueue = [silentChunk(2400)];

  await realPlayFn().call(fakeThis);
  assert.strictEqual(created.length, 1);
  const staleHandler = created[0].onended;
  assert.strictEqual(typeof staleHandler, 'function', 'sanity: onended must have been assigned by scheduling');

  realStopFn().call(fakeThis);
  assert.strictEqual(created[0].onended, null, '_stopAudioPlayback must null the handler before stopping');

  // Start a second, unrelated playback generation and prove the stale handler
  // -- if a browser engine fired it anyway after the node was already stopped
  // -- cannot corrupt the NEW generation's bookkeeping.
  const { ctx: ctx2, created: created2 } = makeFakeCtx();
  const fakeThis2 = makeFakeThis(ctx2);
  fakeThis2.audioQueue = [silentChunk(2400), silentChunk(2400)];
  await realPlayFn().call(fakeThis2);
  const before = fakeThis2._scheduledSources.length;
  staleHandler(); // the old, now-orphaned closure, invoked as if the engine still fired it
  assert.strictEqual(fakeThis2._scheduledSources.length, before,
    'a stale onended handler from a previous generation mutated an unrelated generation\'s tracking list');
});

// ---------------------------------------------------------------------------
run().then(() => {
  console.log(`\npassed ${checks - failed}   failed ${failed}\n`);
  // The real _playAudioQueue reschedules itself via setTimeout while
  // isPlayingAudio is true (that is the shipped drain loop, not a test
  // artefact) and the fakes here never flip that flag off, so a pending timer
  // would otherwise keep this process alive indefinitely. Exit explicitly now
  // that every check has run instead of waiting on a fake browser's timers.
  process.exit(failed > 0 ? 1 : 0);
});
