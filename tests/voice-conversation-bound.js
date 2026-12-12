'use strict';

/**
 * Conversation mode must be bounded.
 *
 * Reported by the owner: a Google Home three metres from the PC microphone
 * announced that the washing machine had finished. It was transcribed -- badly,
 * as "We're watching the team, that's all" -- rendered as his speech, and
 * answered.
 *
 * Two separate defects sit behind that, and this suite is only about the second
 * one. Be precise, because conflating them would let a real gap ship as fixed:
 *
 *   1. NOT THIS SUITE. Far-field speech is real speech. The server-side gate in
 *      lib/speechEvidence.js keys on no_speech_prob, which is correctly LOW when
 *      a speaker across the room is talking, so it admits the audio and should.
 *      Rejecting it needs a confidence threshold, and there is no corpus of this
 *      room and this microphone to justify one. It is instrumented, not gated.
 *
 *   2. THIS SUITE. The microphone should not have been open in the first place.
 *      `conversationActive` was set true on wake word and cleared only by an
 *      explicit session end, a websocket close, or destroy. Every turn re-armed
 *      the recorder after 300-400ms, unconditionally, from five separate call
 *      sites -- so there was no single place that could ever decide to stop. One
 *      wake-word hit put the microphone into an unbounded loop for as long as
 *      the panel stayed open.
 *
 * The bound tested here is deliberately not acoustic. It tests the feature's own
 * premise: conversation mode assumes the owner is still talking. Consecutive
 * turns yielding nothing, or a long stretch with no accepted turn, falsify that.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

let checks = 0;
function check(label, fn) {
  fn();
  checks++;
  console.log('  ok  ' + label);
}

const file = path.resolve(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const src = fs.readFileSync(file, 'utf8');

// Code lines only. Comments in this file quote the very patterns under test --
// the gate's own docblock contains the old `setTimeout(... startRecording ...)`
// line it replaced -- so a source scan that includes comments would find the
// forbidden shape in the explanation of why it is forbidden.
const code = src
  .split('\n')
  .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
  .join('\n');

console.log('\nvoice conversation bound: the microphone must not stay open forever');

// ---------------------------------------------------------------------------
console.log('  --- the comment stripper works (controls) ---');

check('stripper removes a comment line that quotes the forbidden shape', function () {
  assert.ok(
    /setTimeout\(\(\) => this\.startRecording\(\), 300\)/.test(src),
    'the docblock quoting the old pattern is gone; if it was rewritten, the ' +
    'control below no longer proves the stripper is doing anything'
  );
  assert.ok(
    !/\* .*setTimeout\(\(\) => this\.startRecording/.test(code),
    'the stripper left a comment line in the code view'
  );
});

check('stripper keeps real code', function () {
  assert.ok(/_continueConversation/.test(code), 'the stripper ate the code under test');
});

// ---------------------------------------------------------------------------
console.log('  --- there is exactly one place that can decide to stop ---');

check('the gate exists', function () {
  assert.ok(/_continueConversation\s*\(\s*delayMs\s*,\s*usable\s*,\s*followUpSeconds\s*\)/.test(code),
    'no _continueConversation(delayMs, usable) gate found');
});

check('every re-arm goes through the gate', function () {
  // The structural invariant that made the original bug possible. Five sites
  // each re-armed independently, so no single site could end the loop.
  const bare = code.match(/setTimeout\(\(\) =>\s*(?:\{[^}]*?)?this\.startRecording\(/g) || [];
  assert.strictEqual(bare.length, 1,
    'expected exactly one setTimeout(... startRecording ...) -- the one inside ' +
    'the gate. Found ' + bare.length + ':\n' + bare.join('\n') +
    '\nA re-arm outside the gate cannot be bounded.');
});

check('the single re-arm is inside the gate', function () {
  const gateAt = code.indexOf('_continueConversation(delayMs, usable, followUpSeconds)');
  const rearmAt = code.search(/setTimeout\(\(\) =>\s*(?:\{[^}]*?)?this\.startRecording\(/);
  assert.ok(gateAt >= 0 && rearmAt > gateAt,
    'the surviving re-arm is not inside _continueConversation');
  // ...and close to it, rather than in some later method that happens to follow.
  assert.ok(rearmAt - gateAt < 2000,
    'the surviving re-arm is far from the gate; check it is really the gate\'s own');
});

check('conversationActive is no longer read directly to decide a re-arm', function () {
  assert.ok(
    !/if\s*\(\s*this\.conversationActive\s*\)\s*setTimeout/.test(code),
    'a site still re-arms on conversationActive alone, bypassing both bounds'
  );
});

// ---------------------------------------------------------------------------
console.log('  --- the bounds are named constants, and both exist ---');

const maxUnusable = src.match(/const MAX_UNUSABLE_TURNS\s*=\s*(\d+)/);
const idleMs = src.match(/const CONVERSATION_MAX_MS\s*=\s*(\d+)/);

check('MAX_UNUSABLE_TURNS is declared', function () {
  assert.ok(maxUnusable, 'not found');
  const n = Number(maxUnusable[1]);
  assert.ok(n >= 1 && n <= 10, 'implausible value: ' + n);
});

check('CONVERSATION_MAX_MS is declared', function () {
  assert.ok(idleMs, 'not found');
  const n = Number(idleMs[1]);
  assert.ok(n >= 30000, 'a session cap under 30s would cut off real conversation: ' + n);
});

// ---------------------------------------------------------------------------
console.log('  --- the gate actually stops, run against a stub ---');

// Extract the method and run it. A source-shape test can prove the gate is
// wired; only running it can prove it ever returns false. Brace-matched rather
// than regex-sliced, because the body contains braces.
function extractMethod(name) {
  const start = code.indexOf(name + '(delayMs, usable, followUpSeconds) {');
  assert.ok(start >= 0, 'could not locate ' + name);
  let i = code.indexOf('{', start);
  let depth = 0;
  for (; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}') { depth--; if (depth === 0) break; }
  }
  assert.ok(depth === 0, 'unbalanced braces extracting ' + name);
  return code.slice(code.indexOf('{', start), i + 1);
}

const body = extractMethod('_continueConversation');
check('the extractor found a real body (control)', function () {
  assert.ok(body.length > 200, 'suspiciously short body: ' + body.length + ' chars');
  assert.ok(/_unusableTurns/.test(body), 'body does not reference the miss counter');
});

// eslint-disable-next-line no-new-func
const gate = new Function('MAX_UNUSABLE_TURNS', 'CONVERSATION_MAX_MS',
  'return function (delayMs, usable, followUpSeconds) ' + body + ';')(
  Number(maxUnusable[1]), Number(idleMs[1]));

check('a queued re-arm cannot restart a stopped or muted conversation', function () {
  let scheduled;
  let started = 0;
  // eslint-disable-next-line no-new-func
  const controlled = new Function('MAX_UNUSABLE_TURNS', 'CONVERSATION_MAX_MS', 'setTimeout',
    'return function (delayMs, usable, followUpSeconds) ' + body + ';')(
    Number(maxUnusable[1]), Number(idleMs[1]), callback => { scheduled = callback; });
  const stub = makeStub();
  stub.startRecording = () => { started++; };
  controlled.call(stub, 400, true);
  stub.conversationActive = false;
  scheduled();
  assert.equal(started, 0);
  stub.conversationActive = true;
  stub.muted = true;
  scheduled();
  assert.equal(started, 0);
  stub.muted = false;
  scheduled();
  assert.equal(started, 1, 'Positive control must demonstrate the timer can start capture');
  stub._responseStopGeneration = 1;
  scheduled();
  assert.equal(started, 1, 'An earlier timer must not restart a new conversation');
});

function makeStub() {
  return {
    conversationActive: true,
    _unusableTurns: 0,
    _conversationStartedAt: Date.now(),
    ended: 0,
    _endConversation: function () { this.ended++; this.conversationActive = false; },
    startRecording: function () {},
  };
}

check('a productive conversation is never interrupted inside the cap', function () {
  const s = makeStub();
  for (let i = 0; i < 50; i++) {
    assert.strictEqual(gate.call(s, 400, true), true, 'ended on turn ' + i);
  }
  assert.strictEqual(s.ended, 0);
});

check('consecutive unusable turns end conversation mode', function () {
  const s = makeStub();
  const limit = Number(maxUnusable[1]);
  for (let i = 0; i < limit - 1; i++) {
    assert.strictEqual(gate.call(s, 300, false), true,
      'ended too early, on unusable turn ' + (i + 1));
  }
  assert.strictEqual(gate.call(s, 300, false), false,
    'did not end after ' + limit + ' consecutive unusable turns -- this is the ' +
    'silent-room case that ran unbounded');
  assert.strictEqual(s.ended, 1);
});

check('one good turn resets the miss counter', function () {
  const s = makeStub();
  const limit = Number(maxUnusable[1]);
  for (let i = 0; i < limit - 1; i++) gate.call(s, 300, false);
  gate.call(s, 400, true);
  assert.strictEqual(s._unusableTurns, 0, 'counter not reset by a real turn');
  for (let i = 0; i < limit - 1; i++) {
    assert.strictEqual(gate.call(s, 300, false), true, 'reset did not take effect');
  }
});

check('the session cap bounds a room that keeps producing usable-looking turns', function () {
  // The case the miss counter CANNOT catch, and the reason this bound is
  // absolute rather than relative. A television or a smart speaker produces a
  // transcribable turn every few seconds, so it resets any relative clock
  // forever -- including the first version of this bound, which measured time
  // since the last useful turn and was therefore dead code.
  const s = makeStub();
  s._conversationStartedAt = Date.now() - (Number(idleMs[1]) + 1000);
  assert.strictEqual(gate.call(s, 400, true), false,
    'a conversation past the session cap kept the microphone open, and it did ' +
    'so on a turn marked USABLE -- which is exactly how background speech holds ' +
    'the loop alive');
  assert.strictEqual(s.ended, 1);
});

check('the cap is measured from the start, not from the last turn', function () {
  // Guards the specific regression: if the gate ever resets the start time on a
  // usable turn, the cap becomes unreachable in precisely the case it exists for.
  const s = makeStub();
  const started = Date.now() - (Number(idleMs[1]) - 5000);
  s._conversationStartedAt = started;
  gate.call(s, 400, true);
  assert.strictEqual(s._conversationStartedAt, started,
    'a usable turn moved the conversation start time forward, so the absolute ' +
    'cap can be pushed out indefinitely by the noise it is meant to bound');
});

check('the gate is inert once conversation mode is already off', function () {
  const s = makeStub();
  s.conversationActive = false;
  assert.strictEqual(gate.call(s, 400, false), false);
  assert.strictEqual(s.ended, 0, 'ended a conversation that was not running');
});

check('entering conversation mode starts the clock', function () {
  // Frost.js used to assign conversationActive = true directly from two places,
  // which is why nothing recorded when the microphone opened.
  assert.ok(/beginConversation\s*\(\s*\)\s*\{/.test(code), 'no beginConversation()');
  const start = code.indexOf('beginConversation() {');
  const body3 = code.slice(start, start + 400);
  assert.ok(/_conversationStartedAt = Date\.now\(\)/.test(body3),
    'beginConversation does not start the session clock, so the cap never fires');

  const frostSrc = fs.readFileSync(
    path.resolve(__dirname, '..', 'public', 'js', 'frost', 'Frost.js'), 'utf8');
  const frostCode = frostSrc.split('\n')
    .filter(function (l) { return !/^\s*(\/\/|\*|\/\*)/.test(l); }).join('\n');
  assert.ok(!/conversationActive\s*=\s*true/.test(frostCode),
    'Frost.js still sets conversationActive directly, bypassing the clock');
  assert.ok(/beginConversation\(\)/.test(frostCode),
    'Frost.js does not call beginConversation()');
});

// ---------------------------------------------------------------------------
console.log('  --- ending is visible, and the far-field case is instrumented ---');

check('ending conversation mode returns to wake-word listening', function () {
  assert.ok(/_endConversation\s*\(\s*\)\s*\{/.test(code), 'no _endConversation');
  const start = code.indexOf('_endConversation() {');
  const body2 = code.slice(start, start + 500);
  assert.ok(/resumeListening\(\)/.test(body2),
    'the microphone closes without resuming wake-word listening, so the next ' +
    'thing the owner says goes nowhere and reads as the wake word failing');
  assert.ok(/conversationActive = false/.test(body2));
});

check('the amplitude flag is not named as though it detects speech', function () {
  assert.ok(!/let heardSpeech/.test(code),
    'heardSpeech is a peak-amplitude flag, not a speech detector. A television ' +
    'or a smart speaker sets it. The name made the endpointing logic read as ' +
    'though the recorder could tell the owner from the room.');
  assert.ok(/let heardSound/.test(code), 'expected heardSound');
});

check('accepted turns log their acoustic evidence', function () {
  // The far-field case cannot be gated without data from this room. Logging the
  // numbers for every accepted turn is what makes a real threshold possible
  // later; without it, any number chosen would have nothing behind it.
  //
  // Asserted as a LIVE BRANCH, not as the presence of the string. A mutation run
  // proved the difference: replacing `if (data.speech)` with `if (false)` left
  // `data.speech` in the log call inside the dead branch, and a grep for the
  // identifier passed while the code no longer ran. Same class as the blocklist.
  //
  // The guard has since widened to `data.speech || this._turnAcoustics`, because
  // the client now measures level and spectral tilt too and a turn with client
  // acoustics but no server evidence must still be recorded. So this matches the
  // PROPERTY -- data.speech is tested in a live condition and its value reaches
  // the log -- rather than one spelling of it. Pinning the exact expression is
  // what made this check fail on a change that strictly improved the behaviour.
  const guard = /if\s*\(\s*data\.speech\b[^)]*\)\s*\{/;
  assert.ok(guard.test(code),
    'the acoustic evidence is not logged behind a live guard; the server now ' +
    'returns per-turn no_speech_prob and avg_logprob and the client discards ' +
    'them, which is the same discard this release just fixed one layer down');

  const at = code.search(guard);
  const block = code.slice(at, at + 500);
  assert.ok(/console\.log/.test(block), 'the guard is live but logs nothing');
  assert.ok(/JSON\.stringify\([^)]*data\.speech/.test(block),
    'the guard is live but the server numbers themselves are not printed, so ' +
    'the log records that evidence existed without recording what it was');
});

check('the log distinguishes server evidence from client acoustics', function () {
  // They answer different questions -- "was this speech?" versus "how far away
  // was it?" -- and merging them into one flat object makes the far-field
  // corpus unreadable, because a reader cannot tell which source a number came
  // from or whether it was present at all.
  const at = code.search(/if\s*\(\s*data\.speech\b[^)]*\)\s*\{/);
  const block = code.slice(at, at + 500);
  assert.ok(/server\s*:/.test(block) && /client\s*:/.test(block),
    'the two measurements are not labelled by source in the log payload');
});

console.log('\n  ' + checks + ' checks passed\n');
