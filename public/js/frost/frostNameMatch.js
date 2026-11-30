'use strict';
// Wrapped in an IIFE so this file's top-level declarations are function-scoped.
// index.html loads this as a classic <script>, and classic scripts share ONE
// global lexical scope -- a top-level `const` here would collide with an
// identically-named `const` in a sibling file, and that collision is a
// SyntaxError that kills the ENTIRE script rather than the offending line.
// See the same note at the top of speechChunker.js, which was written after
// four files in this directory each declared `const api` and three of them
// never executed a single statement in the browser.
(function () {

/**
 * Does this transcript contain Frost's name?
 *
 * This is the confirmation half of the speech-then-confirm trigger: energy
 * decides that SOMEONE spoke, and this decides whether they were talking to
 * Frost. It replaces an ONNX wake-word classifier that was measured scoring a
 * silent room at 0.9694 while refusing the owner's loudest speech at 0.6065.
 *
 * ---------------------------------------------------------------------------
 * THE TRADE, STATED IN BOTH DIRECTIONS, BECAUSE A RULE PRESENTED WITHOUT ITS
 * FALSE ACCEPTS IS NOT A SPECIFICATION.
 *
 * Too strict and it never fires, which is the defect being fixed. Too loose
 * and the panel flies open at "first", "forest" or ordinary Dutch weather
 * talk, which is the defect that made the owner unable to tell a real trigger
 * from static in the first place.
 *
 * WHAT THIS WRONGLY ACCEPTS (known, accepted, not oversights):
 *
 *   "vorst"   is an ordinary Dutch word meaning both frost (the weather) and
 *             monarch. "Het gaat vannacht vriezen, strenge vorst" opens the
 *             panel. This is not a tuning problem that a better threshold
 *             fixes -- in Dutch the wake word is a homophone of a common noun,
 *             and the owner has been told so directly. It is kept because
 *             Whisper can render an English "frost" as "vorst" when its
 *             language detection swings Dutch on a two-word clip, and losing
 *             real triggers is the worse error here.
 *
 *   any sentence containing the name. "There is frost on the car" fires. The
 *             owner was asked how much non-Frost speech happens near the
 *             screen and answered "sometimes -- it'd be annoying but liveable",
 *             which is what ruled IN this confirmation step and ruled OUT bare
 *             VAD. Matching a name inside a sentence is the intended
 *             behaviour, not a leak.
 *
 * WHAT THIS WRONGLY REJECTS (known, and the reason the display exists):
 *
 *   "frosty"      -- tokens are compared whole, so a suffix does not match.
 *   "heyfrost"    -- if Whisper emits the phrase as a single token there is no
 *                    word boundary to split on and nothing matches.
 *   heavy accent renderings outside the list below: "faust", "frust", "fross".
 *
 * WHY THE LIST IS SHORT AND WHY THAT IS THE RIGHT CALL TODAY.
 *
 * Nobody has ever measured what Whisper actually returns for this owner saying
 * "Hey Frost" in this room on this hardware. No such recording exists. Every
 * additional spelling here would therefore be a guess, and this codebase has
 * now been burned three times by thresholds invented without a corpus -- most
 * expensively by a gate that passed 28 checks and 11 mutations and then fired
 * on none of five real fabrications.
 *
 * So the list ships deliberately narrow, and the surface that shows the owner
 * every non-matching transcript (see PreListener's onHeard) is what supplies
 * the missing column. Within a day of real use we will know what his voice
 * actually renders as, from his room, and the list can be widened from
 * evidence. That sequencing turns a guess into a measurement.
 * ---------------------------------------------------------------------------
 */

/**
 * The accepted spellings, as whole words.
 *
 * `frost` is the name. The rest are renderings Whisper is known to produce for
 * that phoneme sequence when it is uncertain, or when it has decided the clip
 * is Dutch:
 *
 *   vorst   Dutch orthography for the same sound. See the false-accept note
 *           above -- this is the entry with a real cost, and it is deliberate.
 *   forst   the unvoiced initial with the r misplaced; also German-adjacent.
 *   frosst  doubled sibilant, common when the clip is clipped at the end.
 *   vrost   the v/f confusion combined with the correct cluster.
 *
 * Kept as a frozen array rather than a regex alternation so that the test
 * suite can enumerate it, and so that adding an entry cannot accidentally
 * change the anchoring of the others.
 */
const NAME_TOKENS = Object.freeze([
  'frost',
  'vorst',
  'forst',
  'frosst',
  'vrost',
]);

/**
 * Reduce a transcript to comparable word tokens.
 *
 * Deliberately NOT a regex with \b against the raw string. Word-boundary
 * matching on unnormalised text has to get punctuation, case, and combining
 * accents right all at once, and each of those is a separate way to be quietly
 * wrong. Splitting into tokens first makes the comparison exact equality,
 * which has no edge cases left to get wrong.
 *
 *   'Frost,'        -> ['frost']
 *   "Frost's"       -> ['frost', 's']
 *   'Hey, Frost.'   -> ['hey', 'frost']
 *   'Frost'        -> ['frost']      (NFD-decomposed accent stripped)
 */
function tokenise(text) {
  if (typeof text !== 'string') return [];
  return text
    // Decompose, then drop combining marks. An accented character entered as a
    // single precomposed codepoint and as a base-plus-combining pair look
    // identical on screen and compare unequal, and Whisper emits both.
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    // Everything that is not a letter becomes a separator. This covers
    // punctuation, digits, emoji and the non-breaking spaces Whisper
    // occasionally emits, without enumerating any of them.
    .replace(/[^\p{L}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * The decision, with its reason.
 *
 * Returns a verdict object rather than a boolean, because the caller has to
 * display three genuinely different outcomes and a boolean would force it to
 * reconstruct which one it was looking at:
 *
 *   { matched: false, reason: 'not-measured' }  nothing was transcribed --
 *                                               NOT the same as an empty
 *                                               transcript, and the display
 *                                               must not paint it as one
 *   { matched: false, reason: 'no-match', tokens }
 *   { matched: true,  reason: 'name', token }
 *
 * The first is the discipline this codebase applies to micMeterValue and to
 * `maxScore: null` versus `maxScore: 0`: a measurement that did not happen and
 * a measurement that came back empty are different facts, and collapsing them
 * is how a healthy-looking zero gets painted over an absence.
 */
function matchFrostName(text, assistantName = 'Frost') {
  // Absent input. Not a failed match -- no match was ever attempted.
  if (typeof text !== 'string' || text.trim() === '') {
    return { matched: false, reason: 'not-measured', tokens: [] };
  }

  const tokens = tokenise(text);
  if (tokens.length === 0) {
    // Text arrived but contained no letters at all -- '...' or '???'. A real
    // measurement that found nothing nameable, which is a different fact from
    // never having measured.
    return { matched: false, reason: 'no-match', tokens };
  }

  const name = tokenise(assistantName);
  if (name.length === 1 && name[0] === 'frost') {
    for (const token of tokens) {
      if (NAME_TOKENS.includes(token)) {
        return { matched: true, reason: 'name', token, tokens };
      }
    }
  } else if (name.length) {
    for (let index = 0; index <= tokens.length - name.length; index++) {
      if (name.every((token, offset) => tokens[index + offset] === token)) {
        return { matched: true, reason: 'name', token: name.join(' '), tokens };
      }
    }
  }

  return { matched: false, reason: 'no-match', tokens };
}

const api = {
  matchFrostName,
  tokenise,
  NAME_TOKENS,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (typeof window !== 'undefined') {
  window.FrostNameMatch = api;
}
})();
