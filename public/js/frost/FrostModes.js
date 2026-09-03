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

// The three modes of the 5.0 Frost experience.
//
// AMBIENT is the resting state: the orb sits on the page, the wake word is
// listening, nothing is covering the site. This is what 4.24.0 looks like all
// the time, and it is what 5.0 looks like whenever nothing is happening.
//
// CONVERSATION is a turn in progress. The panel is open and the page recedes.
//
// COMMAND_CENTER is the full-screen view -- Frost as the whole surface rather
// than a panel on top of a website.
//
// The point of putting this in its own module is that mode is DERIVED, never
// set. Two things already went wrong in this codebase by tracking overlapping
// booleans independently: the six-boolean voice state that FrostState.js
// replaced, and the duplicated audio level that AudioHub.js turned up. A
// `currentMode` variable assigned from four different event handlers would be
// the same mistake a third time, and it would show up as the interface getting
// stuck in the wrong mode after an interrupted turn -- the exact class of bug
// that is miserable to reproduce.
//
// So: `derive()` is a pure function of the inputs, `apply()` writes the result
// to the DOM, and there is no third path. Everything else is bookkeeping.
//
// Deliberately dependency-free and testable without a browser: `apply()` takes
// anything with a classList-shaped interface, so tests pass a plain object.

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

const MODES = {
  AMBIENT: 'ambient',
  CONVERSATION: 'conversation',
  COMMAND_CENTER: 'command-center',
};

const ALL_MODES = Object.values(MODES);

// Class prefix. NOT `fcc-` -- that is already taken by the unrelated
// frost_agents/frost_boards admin feature in migrate/schema.sql and app.js,
// which has nothing to do with this and must keep working. Two features called
// "Frost Command Center" is confusing enough without them also sharing a CSS
// namespace and silently restyling each other.
const CLASS_PREFIX = 'frost-cc';

const ROOT_CLASS = CLASS_PREFIX + '-active';
const MODE_CLASS = (mode) => CLASS_PREFIX + '-mode-' + mode;
const ALL_MODE_CLASSES = ALL_MODES.map(MODE_CLASS);

// Voice states that mean a turn is genuinely underway. Anything in here pulls
// the interface out of ambient on its own, without waiting for the user to open
// the panel -- because if the wake word fired, the user has already asked for
// Frost's attention and should not have to ask twice.
//
// `idle` and `degraded` are deliberately absent. Degraded means something is
// missing (no mic permission, no model); the user can still type, and taking
// over the screen to announce a failure would be obnoxious.
const ENGAGED_VOICE_STATES = new Set([
  'arming',
  'listening',
  'transcribing',
  'thinking',
  'executing',
  'speaking',
  'interrupted',
]);

// ---------------------------------------------------------------------------
// Derivation
// ---------------------------------------------------------------------------

/**
 * Work out which mode the interface should be in.
 *
 * Pure. No DOM, no side effects, no reading of anything it was not handed.
 * That is what makes the mode logic testable at all, and it is why this is a
 * free function rather than a method.
 *
 * @param {object} input
 * @param {boolean} input.enabled       the server-side feature flag
 * @param {boolean} input.commandCenterRequested  the user asked for full screen
 * @param {boolean} input.panelOpen     the conversation panel is open
 * @param {string}  input.voiceState    current FrostState value
 * @returns {string} one of MODES
 */
function deriveMode(input) {
  const state = input || {};

  // The flag is checked first and returns unconditionally. Not "mostly
  // ambient", not "ambient unless the user asked" -- when the flag is off this
  // function has exactly one possible answer, so no combination of the other
  // inputs can produce 5.0 behaviour in production. The whole release ships
  // disabled on the strength of this line, so it is deliberately the first and
  // bluntest thing here.
  if (!state.enabled) return MODES.AMBIENT;

  // An explicit request beats inference. If the user has opened the command
  // centre, a voice turn starting inside it must not throw them back to a
  // panel -- they are in the middle of using it.
  if (state.commandCenterRequested) return MODES.COMMAND_CENTER;

  if (state.panelOpen) return MODES.CONVERSATION;

  if (ENGAGED_VOICE_STATES.has(state.voiceState)) return MODES.CONVERSATION;

  return MODES.AMBIENT;
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

class FrostModes {
  /**
   * @param {object} [options]
   * @param {boolean} [options.enabled=false] the server-side flag. Defaults to
   *   false so that a construction site which forgets to pass it gets the old
   *   behaviour rather than the new one.
   * @param {object} [options.root] element to carry the mode classes
   * @param {function} [options.onChange] called with (mode, previous)
   */
  constructor(options) {
    const opts = options || {};

    this.enabled = opts.enabled === true;
    this.root = opts.root || null;
    this._listeners = [];
    if (typeof opts.onChange === 'function') this._listeners.push(opts.onChange);

    this._panelOpen = false;
    this._commandCenterRequested = false;
    this._voiceState = 'idle';

    this.mode = deriveMode(this._input());
  }

  _input() {
    return {
      enabled: this.enabled,
      commandCenterRequested: this._commandCenterRequested,
      panelOpen: this._panelOpen,
      voiceState: this._voiceState,
    };
  }

  /**
   * Recompute, and only then touch anything.
   *
   * Every setter funnels through here. If the derived mode has not changed
   * this does nothing at all -- no class writes, no listener calls -- because
   * the voice state changes several times per turn and most of those changes
   * do not alter the mode. Re-applying identical classes on each one would
   * restart CSS transitions and make the interface flicker during exactly the
   * moment it should look calm.
   */
  _sync() {
    const next = deriveMode(this._input());
    if (next === this.mode) return this.mode;

    const previous = this.mode;
    this.mode = next;
    this.apply();

    this._listeners.forEach((fn) => {
      try {
        fn(next, previous);
      } catch (err) {
        // A listener that throws must not leave the mode half-applied or stop
        // the other listeners running. The class writes already happened.
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[FrostModes] listener failed:', err);
        }
      }
    });

    return next;
  }

  /** The panel opened or closed. */
  setPanelOpen(open) {
    this._panelOpen = open === true;
    return this._sync();
  }

  /** The user asked for, or dismissed, the full-screen view. */
  setCommandCenterRequested(requested) {
    this._commandCenterRequested = requested === true;
    return this._sync();
  }

  /** Wire straight to FrostState.onChange. */
  setVoiceState(state) {
    this._voiceState = typeof state === 'string' ? state : 'idle';
    return this._sync();
  }

  /**
   * Turn the whole feature on or off at runtime.
   *
   * Exists so the admin toggle takes effect without a reload. Turning it off
   * has to drop the request flag too: otherwise the flag goes off, the mode
   * correctly falls back to ambient, and then the user opens the panel and
   * `commandCenterRequested` -- still true from before -- is waiting to send
   * them straight back to a full-screen interface that is supposed to be
   * disabled. That is precisely the sort of residue that makes a kill switch
   * untrustworthy, and a kill switch you cannot trust is worse than none.
   */
  setEnabled(enabled) {
    this.enabled = enabled === true;
    if (!this.enabled) this._commandCenterRequested = false;
    return this._sync();
  }

  isCommandCenter() { return this.mode === MODES.COMMAND_CENTER; }
  isAmbient() { return this.mode === MODES.AMBIENT; }

  onChange(listener) {
    if (typeof listener === 'function') this._listeners.push(listener);
    return this;
  }

  /**
   * Write the current mode to the DOM.
   *
   * Removes every mode class before adding the right one, rather than removing
   * the previous one, so a root that somehow carries two mode classes -- from a
   * half-finished transition, or a second controller instance -- is repaired
   * rather than made worse.
   *
   * The root also carries ROOT_CLASS only while the feature is enabled, which
   * gives the stylesheet a single ancestor to hang everything off. With the
   * flag off that class is absent, so every 5.0 rule fails to match and the
   * cascade produces 4.24.0's appearance -- not by reverting anything, but
   * because none of the new rules ever apply. That is the CSS half of shipping
   * this disabled, and it is why the stylesheet can load unconditionally.
   */
  apply(root) {
    const target = root || this.root;
    if (!target || !target.classList) return this.mode;

    ALL_MODE_CLASSES.forEach((cls) => target.classList.remove(cls));

    if (this.enabled) {
      target.classList.add(ROOT_CLASS);
      target.classList.add(MODE_CLASS(this.mode));
    } else {
      target.classList.remove(ROOT_CLASS);
    }

    return this.mode;
  }

  /** Everything a diagnostic overlay or a test might want, in one object. */
  snapshot() {
    return {
      mode: this.mode,
      enabled: this.enabled,
      panelOpen: this._panelOpen,
      commandCenterRequested: this._commandCenterRequested,
      voiceState: this._voiceState,
    };
  }
}

const api = {
  FrostModes,
  MODES,
  ALL_MODES,
  CLASS_PREFIX,
  ROOT_CLASS,
  MODE_CLASS,
  ENGAGED_VOICE_STATES,
  deriveMode,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (typeof window !== 'undefined') {
  window.FrostModes = FrostModes;
  window.FrostModesApi = api;
}
})();
