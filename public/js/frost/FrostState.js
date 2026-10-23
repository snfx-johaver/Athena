'use strict';
// Wrapped in an IIFE so this file's top-level declarations are function-scoped.
//
// index.html loads five of these as classic <script> tags. Classic scripts
// share ONE global lexical scope, so a top-level `const` here collides with an
// identically-named `const` in a sibling file -- and that collision is a
// SyntaxError, which kills the ENTIRE script, not just the offending line.
//
// Four files in this directory declared `const api`. The first won; the other
// three never executed a single statement in the browser, so FrostState,
// FrostModes and the speech pipeline were absent from every page view. Node's
// require() gives each file its own scope, so the unit tests could not see it.
// AudioHub.js was wrapped from the start and was the only one that survived.
//
// The body below is deliberately left un-indented so this fix reads as a
// two-line diff rather than a thousand-line reindent.
(function () {

// Frost's state machine.
//
// Today the voice experience has no state model. VoiceController tracks
// `isRecording`, `conversationActive`, `isSpeaking` and `_realtimeActive` as
// four independent booleans, WakeWordDetector tracks `isRunning` and `isPaused`
// as two more, and the UI reads whichever it can reach. Six booleans is 64
// nominal combinations, most of them meaningless, and nothing anywhere says
// which are legal. That is how you end up with the wake word firing while Frost
// is talking, or a microphone left open after a turn ends.
//
// This replaces those with one explicit state and a table of legal transitions.
// If a transition is not in the table it does not happen -- and it is reported,
// not silently ignored, because a rejected transition is a bug somewhere and
// swallowing it is how the current defects survived.
//
// Deliberately DOM-free and dependency-free so it runs under `node tests/`.
// It is loaded both as a CommonJS module (tests) and as a browser global
// (public/js/frost/), hence the export shim at the bottom. It knows nothing
// about microphones, sockets or elements; it decides what is allowed, and the
// controllers do the work.

// ---------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------

const STATES = {
  // Wake word running, nothing else. The resting state of the whole system.
  IDLE: 'idle',
  // Wake word fired; committing to a turn. Distinct from LISTENING because the
  // detector must be stopped and the recorder started, and that gap is exactly
  // where a second microphone stream gets opened by mistake.
  ARMING: 'arming',
  // Capturing the user's speech.
  LISTENING: 'listening',
  // Capture finished, audio in flight to STT.
  TRANSCRIBING: 'transcribing',
  // Transcript in flight to the model.
  THINKING: 'thinking',
  // The model is sending a response stream.
  STREAMING: 'streaming',
  // Text is being converted into audio before playback.
  SYNTHESIZING: 'synthesizing',
  // A tool or command is running on the user's behalf.
  EXECUTING: 'executing',
  // Frost is waiting for the user to approve an action.
  CONFIRMING: 'confirming',
  // Frost is talking.
  SPEAKING: 'speaking',
  // The user cut Frost off. Its own state because it is not an error and not
  // idle: playback must be torn down before the next turn can start.
  INTERRUPTED: 'interrupted',
  // Running with something missing -- no microphone permission, no wake-word
  // model, no TTS. The user can still work; the UI must say so rather than
  // pretending everything is fine.
  DEGRADED: 'degraded',
  // A turn failed. Recoverable: the way out is back to idle.
  ERROR: 'error',
};

const ALL_STATES = Object.values(STATES);

// ---------------------------------------------------------------------------
// Transitions
// ---------------------------------------------------------------------------
//
// Read this table as the specification of the voice loop. It is the only place
// that knows the shape of a turn.

const TRANSITIONS = {
  [STATES.IDLE]: [STATES.ARMING, STATES.LISTENING, STATES.DEGRADED, STATES.ERROR],
  // ARMING can go back to IDLE: a false wake-word trigger must be cheap to
  // abandon. With detection this imperfect, that path is not an edge case.
  [STATES.ARMING]: [STATES.LISTENING, STATES.IDLE, STATES.DEGRADED, STATES.ERROR],
  [STATES.LISTENING]: [STATES.TRANSCRIBING, STATES.IDLE, STATES.DEGRADED, STATES.ERROR],
  // TRANSCRIBING -> IDLE covers empty transcripts: silence, a cough, a false
  // trigger that got as far as the recorder. There is nothing to answer, so the
  // turn ends rather than sending an empty prompt to the model.
  [STATES.TRANSCRIBING]: [STATES.THINKING, STATES.IDLE, STATES.ERROR],
  [STATES.THINKING]: [STATES.STREAMING, STATES.SYNTHESIZING, STATES.SPEAKING, STATES.EXECUTING, STATES.CONFIRMING, STATES.IDLE, STATES.ERROR],
  [STATES.STREAMING]: [STATES.SYNTHESIZING, STATES.SPEAKING, STATES.EXECUTING, STATES.CONFIRMING, STATES.IDLE, STATES.ERROR],
  [STATES.SYNTHESIZING]: [STATES.SPEAKING, STATES.IDLE, STATES.ERROR],
  [STATES.EXECUTING]: [STATES.SPEAKING, STATES.IDLE, STATES.ERROR],
  [STATES.CONFIRMING]: [STATES.IDLE, STATES.LISTENING, STATES.EXECUTING, STATES.ERROR],
  // SPEAKING -> LISTENING is the continuous-conversation path: Frost finishes
  // and listens again without needing the wake word.
  [STATES.SPEAKING]: [STATES.IDLE, STATES.LISTENING, STATES.INTERRUPTED, STATES.ERROR],
  // An interruption is usually the user starting to talk, so LISTENING is the
  // expected exit, not IDLE.
  [STATES.INTERRUPTED]: [STATES.LISTENING, STATES.IDLE, STATES.ERROR],
  // DEGRADED -> IDLE is recovery: permission finally granted, model finally
  // downloaded. Degraded is a condition, not a dead end.
  [STATES.DEGRADED]: [STATES.IDLE, STATES.LISTENING, STATES.ERROR],
  [STATES.ERROR]: [STATES.IDLE, STATES.DEGRADED],
};

// States in which the microphone must be capturing for a turn. Used to assert
// that capture is torn down on the way out -- the fix for the audit's finding
// that pause() stops inference but leaves the stream open.
const CAPTURING_STATES = new Set([STATES.LISTENING]);

// States in which the wake-word detector MAY run. Expressed as the permitted
// set, not the forbidden one, and that direction is the whole point.
//
// This was WAKE_WORD_MUST_BE_OFF: a deny-list naming ten of the twelve states.
// It was correct, and it was correct in the dangerous direction -- a state
// added to STATES but forgotten here defaulted to "detector allowed", i.e. to
// Frost being able to wake itself up on its own voice, which is the exact loop
// this rule exists to prevent. A guard whose failure mode is `proceed` is not a
// guard; it is a comment that happens to execute.
//
// Inverted, a forgotten state defaults to detector-OFF. The cost of that
// mistake is a wake word that does not fire in some new state -- visible,
// annoying, and reported within a turn. The cost of the old default was Frost
// talking to itself, which presents as a haunting rather than a bug.
//
// Only two states qualify, and they are the two that are not a turn:
//   IDLE     -- the resting state; listening for the wake word is its job.
//   DEGRADED -- something is missing, but the user can still work, and the
//               wake word may be the only input route left.
// Mute is deliberately NOT modelled here. Mute is "the user does not want the
// microphone"; this set is "a turn is in flight". They are different questions
// with different owners, and collapsing them would make mute unable to hold the
// detector off while idle.
const WAKE_WORD_MAY_RUN = new Set([
  STATES.IDLE,
  STATES.DEGRADED,
]);

// Derived, never hand-maintained. Exported because callers and tests have asked
// for the forbidden set by name since 5.0, and because deriving it proves the
// inversion is total: every state is in exactly one of the two sets, so there
// is no third category that silently escapes both.
const WAKE_WORD_MUST_BE_OFF = new Set(
  ALL_STATES.filter((s) => !WAKE_WORD_MAY_RUN.has(s))
);

// States a user may interrupt. Interrupting THINKING is as legitimate as
// interrupting SPEAKING -- if the answer is slow, the user gets to give up.
const INTERRUPTIBLE_STATES = new Set([
  STATES.THINKING,
  STATES.STREAMING,
  STATES.SYNTHESIZING,
  STATES.CONFIRMING,
  STATES.EXECUTING,
  STATES.SPEAKING,
]);

function canTransition(from, to) {
  const allowed = TRANSITIONS[from];
  return Array.isArray(allowed) && allowed.includes(to);
}

// ---------------------------------------------------------------------------
// The machine
// ---------------------------------------------------------------------------

class FrostState {
  constructor(options) {
    const opts = options || {};
    this.state = STATES.IDLE;
    this.previousState = null;
    // Why we are in this state. Carried into the UI so a degraded or errored
    // Frost can say what is wrong instead of showing a dead microphone icon.
    this.reason = null;
    this._listeners = new Set();
    // Injectable so tests are not at the mercy of the wall clock.
    this._now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    this.enteredAt = this._now();
    // Bounded: this runs for the lifetime of a browser tab, and an unbounded
    // array of every state change would be a slow leak.
    this._history = [];
    this._historyLimit = Number.isFinite(opts.historyLimit) ? opts.historyLimit : 50;
    // Rejected transitions are counted rather than thrown. A throw here would
    // take down the page over a race between a wake word and a click; a silent
    // ignore is how these bugs hide. Counting makes them visible in diagnostics.
    this.rejectedTransitions = 0;
  }

  is(state) { return this.state === state; }

  isCapturing() { return CAPTURING_STATES.has(this.state); }

  // True when the wake-word detector must be stopped. Callers ask the state
  // machine rather than maintaining a parallel boolean, which is what let the
  // detector stay live during playback.
  //
  // Asks the ALLOW set directly rather than the derived deny set, so an
  // unrecognised state -- one added to STATES and forgotten, or a corrupted
  // value -- answers "stop the detector". Reading the derived set would give
  // the same answer today only because it is derived from ALL_STATES; asking
  // the allow-list makes that safety independent of how the other set is built.
  shouldWakeWordBeStopped() { return !WAKE_WORD_MAY_RUN.has(this.state); }

  canInterrupt() { return INTERRUPTIBLE_STATES.has(this.state); }

  // True when a turn is in flight. The UI uses this for "busy" affordances so
  // it does not have to enumerate states itself and drift out of sync.
  isBusy() {
    return this.state !== STATES.IDLE
      && this.state !== STATES.DEGRADED
      && this.state !== STATES.ERROR;
  }

  msInState() { return this._now() - this.enteredAt; }

  transition(to, reason) {
    if (!ALL_STATES.includes(to)) {
      this.rejectedTransitions += 1;
      return false;
    }
    // A no-op transition is not a failure and must not fire listeners; the UI
    // would flicker and any "on enter" work would run twice. But it does
    // refresh the reason, so a second failure can update the message shown.
    if (to === this.state) {
      if (reason) this.reason = reason;
      return true;
    }
    if (!canTransition(this.state, to)) {
      this.rejectedTransitions += 1;
      return false;
    }

    const from = this.state;
    this.previousState = from;
    this.state = to;
    this.reason = reason || null;
    this.enteredAt = this._now();

    this._history.push({ from, to, reason: this.reason, at: this.enteredAt });
    if (this._history.length > this._historyLimit) this._history.shift();

    this._emit({ from, to, reason: this.reason });
    return true;
  }

  // The escape hatch, and the only way to move without consulting the table.
  //
  // Needed because ERROR and DEGRADED must be reachable from anywhere: if the
  // microphone is revoked mid-turn there is no orderly path back, and refusing
  // the transition would leave Frost stuck in LISTENING with no microphone --
  // exactly the failure the state machine exists to prevent. Restricted to
  // those two states so it cannot become a general-purpose bypass.
  fail(reason, options) {
    const target = options && options.degraded ? STATES.DEGRADED : STATES.ERROR;
    if (this.state === target) {
      this.reason = reason || this.reason;
      return true;
    }
    const from = this.state;
    this.previousState = from;
    this.state = target;
    this.reason = reason || null;
    this.enteredAt = this._now();
    this._history.push({ from, to: target, reason: this.reason, at: this.enteredAt, forced: true });
    if (this._history.length > this._historyLimit) this._history.shift();
    this._emit({ from, to: target, reason: this.reason, forced: true });
    return true;
  }

  // Return to rest. Always legal -- every state has a path to IDLE, directly or
  // via ERROR -- because "stop everything" must never be refused.
  reset(reason) {
    if (this.state === STATES.IDLE) return true;
    if (canTransition(this.state, STATES.IDLE)) return this.transition(STATES.IDLE, reason);
    const from = this.state;
    this.previousState = from;
    this.state = STATES.IDLE;
    this.reason = reason || null;
    this.enteredAt = this._now();
    this._history.push({ from, to: STATES.IDLE, reason: this.reason, at: this.enteredAt, forced: true });
    if (this._history.length > this._historyLimit) this._history.shift();
    this._emit({ from, to: STATES.IDLE, reason: this.reason, forced: true });
    return true;
  }

  onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emit(change) {
    for (const listener of Array.from(this._listeners)) {
      try {
        listener(change, this);
      } catch (err) {
        // One broken listener -- a UI component mid-teardown, say -- must not
        // stop the others from running or abort the transition. The state has
        // already changed by this point; throwing here would desynchronise the
        // machine from the code that depends on it.
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[FrostState] listener failed', err);
        }
      }
    }
  }

  history() { return this._history.slice(); }

  // A snapshot for diagnostics. Contains no audio, no transcripts and no user
  // content by design -- it is intended to be safe to log or display.
  snapshot() {
    return {
      state: this.state,
      previousState: this.previousState,
      reason: this.reason,
      msInState: this.msInState(),
      busy: this.isBusy(),
      capturing: this.isCapturing(),
      rejectedTransitions: this.rejectedTransitions,
    };
  }
}

// ---------------------------------------------------------------------------
// Bridge from the old boolean world
// ---------------------------------------------------------------------------

/**
 * Collapse VoiceController's flags into a single state name.
 *
 * VoiceController still reports `{ isSpeaking, isProcessing, isRecording,
 * conversationActive }` to its host, and rewriting that contract would mean
 * touching every consumer at once -- including the parts of app.js that light
 * up the orb. This release does not need that risk. What it needs is one
 * authoritative name for "what is Frost doing", and this produces it.
 *
 * ORDER IS THE WHOLE POINT. The flags are not mutually exclusive: during a
 * barge-in `isSpeaking` and `isRecording` are both true for a moment, and
 * `conversationActive` is true for the entire turn regardless. Reading them in
 * a different order silently yields a different answer, so the order here is
 * most-specific-first and must stay that way:
 *
 *   recording beats speaking, because if the user is talking that is the more
 *   interesting fact and it is what the interface should reflect;
 *   confirming beats all background work because it needs a user decision;
 *   synthesizing beats streaming and processing because audio preparation is
 *   the current bottleneck;
 *   streaming beats processing because model output has visibly begun;
 *   speaking beats the remaining processing because playback has visibly begun;
 *   processing beats merely being in a conversation;
 *   and conversationActive on its own is the gap between turns.
 *
 * Returns a member of STATES, never undefined. An interface that has to cope
 * with `undefined` grows a default branch, and default branches are where
 * "stuck showing the wrong thing" comes from.
 */
function stateFromFlags(flags) {
  const f = flags || {};
  if (f.isRecording || f.preListenerState === 'capturing') return STATES.LISTENING;
  // BEFORE isProcessing, because the transcribe path sets both. Transcribing is
  // the more specific claim: it says which wait the user is in, where
  // `thinking` only says that some wait is happening.
  if (f.isTranscribing || f.preListenerState === 'transcribing') return STATES.TRANSCRIBING;
  if (f.isConfirming) return STATES.CONFIRMING;
  if (f.isSynthesizing) return STATES.SYNTHESIZING;
  if (f.isStreaming) return STATES.STREAMING;
  if (f.isSpeaking) return STATES.SPEAKING;
  if (f.isProcessing) return STATES.THINKING;
  if (f.conversationActive) return STATES.ARMING;
  if (f.preListenerState === 'unavailable' && !f.muted) return STATES.DEGRADED;
  return STATES.IDLE;
}

const api = {
  STATES,
  ALL_STATES,
  TRANSITIONS,
  CAPTURING_STATES,
  WAKE_WORD_MAY_RUN,
  WAKE_WORD_MUST_BE_OFF,
  INTERRUPTIBLE_STATES,
  canTransition,
  stateFromFlags,
  FrostState,
};

// Dual export: Node for the tests, window for the browser. Written defensively
// because public/js is loaded as classic scripts in some places and as modules
// in others, and this file must not throw in either.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (typeof window !== 'undefined') {
  window.FrostState = FrostState;
  window.FrostStateMachine = api;
}
})();
