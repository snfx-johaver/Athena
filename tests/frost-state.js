'use strict';

// Tests for the Frost state machine.
//
// This is the one part of the 5.0 voice work that can actually be executed in
// this environment -- no microphone, no browser, no audio output -- so it
// carries more of the verification burden than it otherwise would. The rules it
// encodes are the rules the voice loop is meant to obey; if they are wrong here
// they are wrong everywhere.
//
// Run: node tests/frost-state.js

const assert = require('assert');
const {
  STATES,
  ALL_STATES,
  TRANSITIONS,
  canTransition,
  FrostState,
  stateFromFlags,
  WAKE_WORD_MAY_RUN,
  WAKE_WORD_MUST_BE_OFF,
} = require('../public/js/frost/FrostState');

function test(name, fn) {
  try { fn(); console.log('  \u2713 ' + name); }
  catch (err) { console.log('  \u2717 ' + name); console.log('      ' + err.message); process.exitCode = 1; }
}

// A controllable clock, so timing assertions are not flaky on a loaded machine.
function fakeClock(start) {
  let t = start || 0;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

console.log('frost-state');

test('starts idle', () => {
  const s = new FrostState();
  assert.strictEqual(s.state, STATES.IDLE);
  assert.strictEqual(s.isBusy(), false);
  assert.strictEqual(s.isCapturing(), false);
});

test('the transition table covers every state', () => {
  // A state missing from the table is a state nothing can leave. Cheap to
  // introduce by adding a state and forgetting the edges; expensive to debug
  // when Frost silently wedges in it.
  for (const state of ALL_STATES) {
    assert.ok(Array.isArray(TRANSITIONS[state]), `${state} has no transitions defined`);
    assert.ok(TRANSITIONS[state].length > 0, `${state} is a dead end`);
  }
});

test('every state can reach idle, directly or in one hop', () => {
  for (const state of ALL_STATES) {
    if (state === STATES.IDLE) continue;
    const direct = canTransition(state, STATES.IDLE);
    const viaOne = TRANSITIONS[state].some((next) => canTransition(next, STATES.IDLE));
    assert.ok(direct || viaOne, `${state} cannot get back to idle`);
  }
});

test('the transition table references only real states', () => {
  for (const [from, targets] of Object.entries(TRANSITIONS)) {
    assert.ok(ALL_STATES.includes(from), `unknown source state ${from}`);
    for (const to of targets) {
      assert.ok(ALL_STATES.includes(to), `${from} -> unknown state ${to}`);
      assert.notStrictEqual(to, from, `${from} lists itself as a transition`);
    }
  }
});

test('walks a complete happy-path turn', () => {
  const s = new FrostState();
  assert.ok(s.transition(STATES.ARMING), 'wake word fires');
  assert.ok(s.transition(STATES.LISTENING), 'recording starts');
  assert.ok(s.transition(STATES.TRANSCRIBING), 'audio sent to STT');
  assert.ok(s.transition(STATES.THINKING), 'transcript sent to the model');
  assert.ok(s.transition(STATES.SPEAKING), 'answer is spoken');
  assert.ok(s.transition(STATES.IDLE), 'back to rest');
  assert.strictEqual(s.rejectedTransitions, 0);
});

test('maps each busy phase to its distinct visual state', () => {
  assert.strictEqual(stateFromFlags({ isTranscribing: true, isProcessing: true }), STATES.TRANSCRIBING);
  assert.strictEqual(stateFromFlags({ isStreaming: true, isProcessing: true }), STATES.STREAMING);
  assert.strictEqual(stateFromFlags({ isSynthesizing: true, isSpeaking: true }), STATES.SYNTHESIZING);
  assert.strictEqual(stateFromFlags({ isConfirming: true, isProcessing: true }), STATES.CONFIRMING);
  assert.strictEqual(stateFromFlags({ isSpeaking: true }), STATES.SPEAKING);
  assert.strictEqual(stateFromFlags({ isProcessing: true }), STATES.THINKING);
});

test('supports continuous conversation without a second wake word', () => {
  const s = new FrostState();
  s.transition(STATES.ARMING); s.transition(STATES.LISTENING);
  s.transition(STATES.TRANSCRIBING); s.transition(STATES.THINKING);
  s.transition(STATES.SPEAKING);
  assert.ok(s.transition(STATES.LISTENING), 'speaking -> listening must be legal');
});

test('rejects illegal transitions and counts them', () => {
  const s = new FrostState();
  // Speaking before anything has been heard is the shape of a real bug: a
  // stale callback firing after a turn was abandoned.
  assert.strictEqual(s.transition(STATES.SPEAKING), false);
  assert.strictEqual(s.state, STATES.IDLE, 'a rejected transition must not move the machine');
  assert.strictEqual(s.rejectedTransitions, 1, 'rejections must be visible, not swallowed');
});

test('rejects unknown states', () => {
  const s = new FrostState();
  assert.strictEqual(s.transition('teleporting'), false);
  assert.strictEqual(s.state, STATES.IDLE);
  assert.strictEqual(s.rejectedTransitions, 1);
});

test('a transition to the current state is a no-op, not a failure', () => {
  const s = new FrostState();
  let fired = 0;
  s.onChange(() => { fired += 1; });
  assert.strictEqual(s.transition(STATES.IDLE), true);
  assert.strictEqual(fired, 0, 'a no-op must not fire listeners; the UI would flicker');
  assert.strictEqual(s.rejectedTransitions, 0, 'a no-op is not a rejection');
});

test('a no-op still refreshes the reason', () => {
  const s = new FrostState();
  s.fail('microphone blocked', { degraded: true });
  s.transition(STATES.DEGRADED, 'still blocked, retried');
  assert.strictEqual(s.reason, 'still blocked, retried');
});

test('the wake word is off for the whole turn', () => {
  // Frost waking itself up on its own voice is the failure this prevents. The
  // current code stops inference on pause() but has no rule about when.
  const s = new FrostState();
  const turn = [STATES.ARMING, STATES.LISTENING, STATES.TRANSCRIBING, STATES.THINKING, STATES.SPEAKING];
  for (const state of turn) {
    s.transition(state);
    assert.ok(s.shouldWakeWordBeStopped(), `wake word must be stopped during ${state}`);
  }
  s.transition(STATES.IDLE);
  assert.strictEqual(s.shouldWakeWordBeStopped(), false, 'and running again at rest');
});

test('the wake-word rule is an ALLOW list, and it is exactly the two non-turn states', () => {
  // Expressed as the permitted set rather than the forbidden one. The old
  // WAKE_WORD_MUST_BE_OFF named ten of twelve states, which is correct until
  // someone adds the thirteenth -- see the fail-safe test below for why that
  // direction is the entire point.
  assert.deepStrictEqual(
    [...WAKE_WORD_MAY_RUN].sort(),
    [STATES.DEGRADED, STATES.IDLE].sort(),
    'only IDLE and DEGRADED are not a turn in flight'
  );
});

test('a state nobody remembered to classify defaults to detector-OFF', () => {
  // THE REASON THIS INVERSION EXISTS.
  //
  // Under the deny-list, a state added to STATES and forgotten in the set
  // answered "the wake word may run" -- so Frost could hear itself speak and
  // wake itself up, which is the loop the rule was written to prevent. A guard
  // whose failure mode is `proceed` is not a guard.
  //
  // Simulated by assigning a state the rule has never heard of, which is
  // exactly what a future STATES entry looks like to this code today.
  const s = new FrostState();
  s.state = 'some-state-added-in-2027';
  assert.strictEqual(s.shouldWakeWordBeStopped(), true,
    'an unclassified state must stop the detector, not permit it');
});

test('the two wake-word sets partition every state, with no overlap and no gap', () => {
  // Derived rather than hand-maintained, so this asserts the derivation is
  // total. A state in neither set would be a third category that silently
  // escapes both rules; a state in both would mean the sets disagree.
  for (const state of ALL_STATES) {
    const mayRun = WAKE_WORD_MAY_RUN.has(state);
    const mustBeOff = WAKE_WORD_MUST_BE_OFF.has(state);
    assert.ok(mayRun !== mustBeOff,
      `${state} is in ${mayRun && mustBeOff ? 'BOTH sets' : 'NEITHER set'}`);
  }
  assert.strictEqual(
    WAKE_WORD_MAY_RUN.size + WAKE_WORD_MUST_BE_OFF.size, ALL_STATES.length,
    'the two sets together must account for every state exactly once');
});

test('mute is not modelled by the wake-word rule', () => {
  // A peer proposed that one unified mute state might make this rule simpler
  // or remove it. It does not, and the distinction is worth an assertion so it
  // is not re-proposed later: mute is "the user does not want the microphone",
  // this set is "a turn is in flight". A muted Frost sitting IDLE is still
  // IDLE -- the rule permits the detector, and mute has to hold it off itself.
  const s = new FrostState();
  assert.strictEqual(s.shouldWakeWordBeStopped(), false,
    'IDLE permits the detector regardless of mute, which this machine cannot see');
});

test('capture is confined to listening', () => {
  // The audit found three separate places opening a microphone stream. The
  // state machine has to be unambiguous about the one state that owns it.
  const s = new FrostState();
  s.transition(STATES.ARMING);
  assert.strictEqual(s.isCapturing(), false, 'arming must not capture yet');
  s.transition(STATES.LISTENING);
  assert.strictEqual(s.isCapturing(), true);
  s.transition(STATES.TRANSCRIBING);
  assert.strictEqual(s.isCapturing(), false, 'capture must stop when the turn is sent');
});

test('a false wake-word trigger is cheap to abandon', () => {
  // Not an edge case: detection accuracy is a known defect in this release.
  const s = new FrostState();
  s.transition(STATES.ARMING);
  assert.ok(s.transition(STATES.IDLE, 'false trigger'));
  assert.strictEqual(s.reason, 'false trigger');
});

test('an empty transcript ends the turn instead of prompting the model', () => {
  const s = new FrostState();
  s.transition(STATES.ARMING); s.transition(STATES.LISTENING);
  s.transition(STATES.TRANSCRIBING);
  assert.ok(s.transition(STATES.IDLE, 'empty transcript'));
});

test('the user can interrupt thinking, executing and speaking', () => {
  for (const state of [STATES.THINKING, STATES.EXECUTING, STATES.SPEAKING]) {
    const s = new FrostState();
    s.transition(STATES.ARMING); s.transition(STATES.LISTENING);
    s.transition(STATES.TRANSCRIBING); s.transition(STATES.THINKING);
    if (state !== STATES.THINKING) s.transition(state);
    assert.strictEqual(s.canInterrupt(), true, `${state} must be interruptible`);
  }
});

test('idle is not interruptible', () => {
  const s = new FrostState();
  assert.strictEqual(s.canInterrupt(), false);
});

test('an interruption leads back to listening', () => {
  const s = new FrostState();
  s.transition(STATES.ARMING); s.transition(STATES.LISTENING);
  s.transition(STATES.TRANSCRIBING); s.transition(STATES.THINKING);
  s.transition(STATES.SPEAKING);
  assert.ok(s.transition(STATES.INTERRUPTED, 'user spoke over Frost'));
  assert.ok(s.transition(STATES.LISTENING), 'the user interrupted in order to say something');
});

test('fail() reaches error from any state', () => {
  // Mid-turn failures have no orderly path home. Refusing them would leave
  // Frost stuck in LISTENING with a microphone that no longer exists.
  for (const state of ALL_STATES) {
    const s = new FrostState();
    if (state !== STATES.IDLE) {
      s.state = state; // deliberate: reaching every state legally is not the point here
    }
    assert.ok(s.fail('boom'), `fail() must work from ${state}`);
    assert.strictEqual(s.state, STATES.ERROR);
    assert.strictEqual(s.reason, 'boom');
  }
});

test('fail({degraded}) reaches degraded from any state', () => {
  for (const state of ALL_STATES) {
    const s = new FrostState();
    s.state = state;
    assert.ok(s.fail('no microphone', { degraded: true }));
    assert.strictEqual(s.state, STATES.DEGRADED);
  }
});

test('degraded is a condition, not a dead end', () => {
  const s = new FrostState();
  s.fail('permission denied', { degraded: true });
  assert.ok(s.transition(STATES.IDLE, 'permission granted'), 'recovery must be possible');
});

test('errors are recoverable', () => {
  const s = new FrostState();
  s.fail('stt timed out');
  assert.ok(s.transition(STATES.IDLE));
  assert.strictEqual(s.isBusy(), false);
});

test('reset() always works, from every state', () => {
  for (const state of ALL_STATES) {
    const s = new FrostState();
    s.state = state;
    assert.ok(s.reset('stop'), `reset must not be refused from ${state}`);
    assert.strictEqual(s.state, STATES.IDLE, `reset from ${state} must reach idle`);
  }
});

test('busy is true only during a turn', () => {
  const s = new FrostState();
  assert.strictEqual(s.isBusy(), false);
  s.transition(STATES.ARMING);
  assert.strictEqual(s.isBusy(), true);
  s.reset();
  assert.strictEqual(s.isBusy(), false);
  s.fail('x', { degraded: true });
  assert.strictEqual(s.isBusy(), false, 'degraded is not busy; the user can still act');
});

test('listeners receive from, to and reason', () => {
  const s = new FrostState();
  const seen = [];
  s.onChange((change) => seen.push(change));
  s.transition(STATES.ARMING, 'wake word');
  assert.strictEqual(seen.length, 1);
  assert.deepStrictEqual(
    { from: seen[0].from, to: seen[0].to, reason: seen[0].reason },
    { from: STATES.IDLE, to: STATES.ARMING, reason: 'wake word' },
  );
});

test('unsubscribing works', () => {
  const s = new FrostState();
  let count = 0;
  const off = s.onChange(() => { count += 1; });
  s.transition(STATES.ARMING);
  off();
  s.transition(STATES.LISTENING);
  assert.strictEqual(count, 1);
});

test('onChange tolerates a non-function', () => {
  const s = new FrostState();
  assert.doesNotThrow(() => s.onChange(null));
  assert.doesNotThrow(() => s.transition(STATES.ARMING));
});

test('ONE BROKEN LISTENER CANNOT BREAK THE MACHINE', () => {
  // A component tearing down mid-transition must not abort the transition or
  // stop other listeners. The state has already changed by the time listeners
  // run; throwing would desynchronise everything downstream from reality.
  const s = new FrostState();
  let reached = false;
  const warn = console.warn;
  console.warn = () => {};
  try {
    s.onChange(() => { throw new Error('component unmounted'); });
    s.onChange(() => { reached = true; });
    assert.strictEqual(s.transition(STATES.ARMING), true, 'the transition must still succeed');
  } finally {
    console.warn = warn;
  }
  assert.strictEqual(s.state, STATES.ARMING);
  assert.strictEqual(reached, true, 'later listeners must still run');
});

test('history records transitions in order', () => {
  const s = new FrostState();
  s.transition(STATES.ARMING); s.transition(STATES.LISTENING);
  const h = s.history();
  assert.strictEqual(h.length, 2);
  assert.strictEqual(h[0].from, STATES.IDLE);
  assert.strictEqual(h[1].to, STATES.LISTENING);
});

test('history is bounded', () => {
  // This object lives as long as the browser tab. An unbounded array of every
  // state change is a slow leak nobody would ever attribute to the state machine.
  const s = new FrostState({ historyLimit: 4 });
  for (let i = 0; i < 30; i += 1) {
    s.transition(STATES.ARMING); s.transition(STATES.IDLE);
  }
  assert.strictEqual(s.history().length, 4);
});

test('history() returns a copy', () => {
  const s = new FrostState();
  s.transition(STATES.ARMING);
  s.history().push({ bogus: true });
  assert.strictEqual(s.history().length, 1, 'callers must not be able to corrupt history');
});

test('time in state is tracked', () => {
  const clock = fakeClock(1000);
  const s = new FrostState({ now: clock });
  s.transition(STATES.ARMING);
  clock.advance(250);
  assert.strictEqual(s.msInState(), 250);
  s.transition(STATES.LISTENING);
  assert.strictEqual(s.msInState(), 0, 'the timer must reset on entry');
});

test('the snapshot carries no user content', () => {
  // Intended to be safe to log or show on screen. Transcripts and audio must
  // never be reachable through it.
  const s = new FrostState();
  s.transition(STATES.ARMING, 'wake word');
  const snap = s.snapshot();
  assert.deepStrictEqual(
    Object.keys(snap).sort(),
    ['busy', 'capturing', 'msInState', 'previousState', 'reason', 'rejectedTransitions', 'state'],
  );
});

test('the browser global shim does not throw under Node', () => {
  // The file is loaded as a classic script in the browser and required here.
  // It must survive both; `typeof window` guards are easy to get wrong.
  assert.strictEqual(typeof window, 'undefined');
  assert.strictEqual(typeof FrostState, 'function');
});

if (process.exitCode) console.log('\nfrost-state: FAILED');
else console.log('\nfrost-state: all checks passed');
