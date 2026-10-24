'use strict';

// Single source of truth for the public feature defaults.
//
// Three separate places used to know this shape independently: the read
// fallback in /api/settings/public, the sanitiser in the settings PUT, and the
// client's own copy in app.js. They drifted, and the drift was silent both
// ways.
//
//   1. The read fallback was `settings.defaults || {…}` — all or nothing. Once
//      a stored settings.defaults existed, a key added to the code later was
//      simply absent from the response. musicLoggedIn behaved exactly like
//      this: correct in code, missing from the live payload, and the client
//      read `undefined`. It failed safe, so nobody noticed.
//   2. The write sanitiser built a fresh object from a hand-written list, so a
//      key not named there was dropped on every save — and the route still
//      answered {success: true}.
//   3. The read fallback declared `music: true` (a boolean) while the write
//      path stores a string; live data is the string "off". Nothing would have
//      reported that mismatch either.
//
// Deriving all three from this object means a new key cannot be half-added.
const FEATURE_DEFAULTS = Object.freeze({
  jellyfish: true,
  bubbles: false,
  snowflakes: false,
  coderain: false,
  theme: 'dark',
  music: 'off',
  musicLoggedIn: false,
  frostMicEnabled: true,
});

const THEMES = Object.freeze(['light', 'dark', 'auto']);

// One coercer per key. Keyed off FEATURE_DEFAULTS, so adding a default without
// adding a coercer is a loud failure (see sanitizeDefaults) rather than a key
// that quietly stops being saved.
const COERCERS = Object.freeze({
  jellyfish: (v) => !!v,
  bubbles: (v) => !!v,
  snowflakes: (v) => !!v,
  coderain: (v) => !!v,
  theme: (v) => (THEMES.includes(v) ? v : FEATURE_DEFAULTS.theme),
  music: (v) => String(v || FEATURE_DEFAULTS.music).slice(0, 100),
  musicLoggedIn: (v) => !!v,
  frostMicEnabled: (v) => !!v,
});

// Merge stored over code. This is what stops a newly added key from being
// absent until someone happens to press Save.
function resolveDefaults(stored) {
  const src = stored && typeof stored === 'object' ? stored : {};
  const out = { ...FEATURE_DEFAULTS };
  for (const key of Object.keys(FEATURE_DEFAULTS)) {
    if (key in src) out[key] = COERCERS[key](src[key]);
  }
  return out;
}

// Returns the sanitised object AND the keys the caller sent that were thrown
// away, so the route can report them instead of answering an unqualified
// success. Booleans are deliberately absent-means-false: an unchecked box
// sends nothing, so inheriting the previous value would make it impossible to
// turn one off.
function sanitizeDefaults(body) {
  const src = body && typeof body === 'object' ? body : {};
  const value = {};
  for (const key of Object.keys(FEATURE_DEFAULTS)) {
    const coerce = COERCERS[key];
    if (typeof coerce !== 'function') {
      throw new Error(`featureDefaults: no coercer for "${key}"`);
    }
    value[key] = coerce(src[key]);
  }
  const ignored = Object.keys(src).filter((k) => !(k in FEATURE_DEFAULTS));
  return { value, ignored };
}

module.exports = { FEATURE_DEFAULTS, THEMES, resolveDefaults, sanitizeDefaults };
