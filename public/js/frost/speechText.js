'use strict';
// Wrapped in an IIFE for the same reason speechPipeline.js is: index.html loads
// several of these as classic <script> tags, which share ONE global lexical
// scope, and a top-level `const` here would collide with an identically-named
// one in a sibling file. That collision is a SyntaxError, and a SyntaxError
// kills the whole file rather than the offending line.
(function () {

// Text destined for the SPEECH SYNTHESISER, and nothing else.
//
// WHY
//
// The owner's report: "when using text to speech it should not speak out loud
// the emoticons". A reply containing 🎉 was being vocalised -- the exact
// wording depends on the engine, but Coqui XTTS and Kokoro both make a noise
// where a silent glyph belongs. It became noticeable when chat moved to the
// OpenClaw agents, which use emoji far more liberally than the model before
// them, so the volume of the defect changed rather than the defect itself.
//
// THE CONSTRAINT THAT SHAPES THIS WHOLE FILE
//
// He asked not to HEAR them. He did not ask to lose them. The emoji must stay
// in the visible transcript, so this function is applied at the TTS request
// boundary ONLY -- never to the text handed to the transcript reveal. See
// VoiceController._synthesizeSpeech / speak(), where `input` is sanitised and
// `syncText` deliberately is not. Sanitising in `_cleanForSpeech` instead would
// have been one line shorter and would have silently stripped the emoji out of
// the displayed conversation, which is a different bug wearing this fix's
// clothes.
//
// ---------------------------------------------------------------------------
// WHAT COUNTS AS AN EMOJI HERE, AND WHY NOT SIMPLY Extended_Pictographic
// ---------------------------------------------------------------------------
// The obvious implementation is `/\p{Extended_Pictographic}/gu`. Measured
// against real characters, that property also matches © ® ™ ‼ ℹ ↔ ▪ ▶ ✔ ☀ ☃ ⚠
// -- textual marks that render as text, are not emoticons, and appear in
// ordinary prose. "© 2026" becoming " 2026" is a corruption of the sentence,
// not a fix.
//
// `Emoji_Presentation` is the property that actually answers the question
// asked: it is true for characters that DEFAULT to a colour emoji glyph
// (😀 🚀 🎉 ✅ ✨ ⌚) and false for the textual marks above. So the rule is:
//
//   strip a sequence whose base either defaults to emoji presentation, or is
//   a pictograph explicitly forced to emoji presentation with U+FE0F (VS16).
//
// That keeps bare © and ⚠ as text while stripping ©️ and ⚠️, which is exactly
// the distinction the author of the text made by typing the selector. Both
// halves were verified character-by-character against Node's own Unicode
// tables before this rule was written down; see tests/speech-emoji.js, which
// re-checks the discriminator rather than trusting this comment.
//
// ---------------------------------------------------------------------------
// ASCII EMOTICONS ARE DELIBERATELY OUT OF SCOPE
// ---------------------------------------------------------------------------
// `:-)` `;)` `:D` are NOT handled, on purpose, and this is the most important
// paragraph in the file.
//
// `:/` occurs in every single https:// URL. `:D` is a legal ending for a word
// in a code sample or an identifier. `:(` appears in Python type annotations
// and in lambda syntax. A rule confident enough to catch the emoticons is
// confident enough to corrupt those, and a corrupted URL or a mangled sentence
// is a worse outcome, and a far less obvious one, than a `:)` being read aloud
// as "colon parenthesis" once.
//
// Getting the common case exactly right beats a clever rule that damages
// ordinary text. The common case -- and the entirety of the owner's actual
// report -- is Unicode emoji, which have no such ambiguity: they are a
// disjoint set from the characters that spell words and URLs. If ASCII
// emoticons ever genuinely need handling, they need their own evidence, their
// own false-positive corpus and their own decision. They do not get to ride
// along on this one.

// Skin-tone modifiers, U+1F3FB..U+1F3FF.
const EMOJI_MODIFIER = '\\p{Emoji_Modifier}';

// U+FE0F VARIATION SELECTOR-16 forces emoji presentation; U+200D ZERO WIDTH
// JOINER welds the members of a composed sequence together.
const VS16 = '\\uFE0F';
const ZWJ = '\\u200D';

// A single emoji "element": the atom that a ZWJ sequence is built from.
//
// The `\uFE0F`-suffixed alternative is what admits pictographs that are
// text-presentation by default but have been explicitly marked as emoji --
// ⚕️ inside 👨‍⚕️, and 🏳️ inside 🏳️‍🌈, neither of which is Emoji_Presentation on
// its own. Without that branch those sequences would be stripped only
// partially, leaving an orphaned ⚕ or 🏳 behind, which is the specific ugly
// failure the ZWJ tests below exist to catch.
//
// The trailing group absorbs any further selectors/modifiers, and the tag
// sequence handles subdivision flags (🏴󠁧󠁢󠁳󠁣󠁴󠁿 = base + TAG LATIN letters +
// U+E007F CANCEL TAG), whose payload is otherwise invisible and would survive
// as unspoken junk.
const EMOJI_ELEMENT =
  '(?:\\p{Emoji_Presentation}|\\p{Extended_Pictographic}' + VS16 + ')' +
  '(?:' + VS16 + '|' + EMOJI_MODIFIER + ')*' +
  '(?:[\\u{E0020}-\\u{E007E}]+\\u{E007F})?';

// Whole composed sequences, never their pieces.
//
// The ZWJ repetition is what makes 👨‍👩‍👧‍👦 one match instead of four, and
// 👩🏽‍💻 one match instead of a woman, a skin tone and a laptop. Stripping a
// ZWJ sequence element-wise is the classic mistake: it removes the joiner's
// operands one at a time and can leave a stray component -- or worse, leave
// the ZWJ itself, an invisible character that reaches the synthesiser.
//
// Keycaps and flags are separate alternatives because neither is built from a
// pictographic base at all: a keycap is an ASCII digit, `#` or `*` carrying a
// combining enclosure, and a flag is a PAIR of regional indicators. They are
// listed FIRST so that the pair is consumed together; matching one regional
// indicator at a time would turn 🇳🇱 into two stripped halves and, on a run of
// several flags, could re-pair them across boundaries.
const EMOJI_SEQUENCE_SOURCE =
  '(?:' +
    '[0-9#*]' + VS16 + '?\\u20E3' +          // keycap: 1️⃣ #️⃣
    '|\\p{Regional_Indicator}{2}' +          // flag:   🇳🇱 🇬🇧
    '|' + EMOJI_ELEMENT + '(?:' + ZWJ + EMOJI_ELEMENT + ')*' +
  ')';

function emojiPattern() {
  return new RegExp(EMOJI_SEQUENCE_SOURCE, 'gu');
}

/**
 * Remove Unicode emoji from a string that is about to be spoken.
 *
 * Returns '' for null/undefined/non-strings rather than throwing: this sits in
 * front of a network call on the speech path, and an exception here would cost
 * the user a sentence to protect them from a glyph.
 */
function stripEmoji(text) {
  if (typeof text !== 'string' || text === '') return '';
  // Replaced with a SPACE, not with ''. Deleting outright welds neighbours
  // together -- "Done.🎉Next up." becomes "Done.Next up.", which the
  // synthesiser reads as one run-on word with no sentence boundary. A space
  // keeps the boundary; `normalizeSpeechWhitespace` then removes the surplus,
  // so the padding costs nothing in the common "word emoji word" case.
  return text.replace(emojiPattern(), ' ');
}

/**
 * Tidy the spacing left behind by a removal, so the result sounds like prose.
 *
 * Deliberately conservative about newlines: horizontal runs collapse, but a
 * line break survives as a line break, because the synthesiser treats it as a
 * pause and flattening the text would change the delivery of anything the
 * model deliberately laid out over several lines.
 */
function normalizeSpeechWhitespace(text) {
  if (typeof text !== 'string' || text === '') return '';
  return text
    // Horizontal whitespace runs -> one space. \n is excluded from the class
    // on purpose (see above).
    .replace(/[^\S\n]+/g, ' ')
    // A stripped emoji before punctuation leaves "Nice !" / "Ready ?" -- an
    // audible hitch before the mark. Close it up.
    .replace(/ +([,.!?)\]}])/g, '$1')
    // `:` and `;` get a STRICTER rule than the marks above, and the difference
    // is not cosmetic. An unconditional ` +:` rule turned "for :D and :-)
    // details" into "for:D and:-) details" and "// :/ ok" into "//:/ ok" --
    // corrupting a code comment and an emoticon that this module has
    // explicitly decided not to touch. A colon is a sentence mark only when
    // something separates it from what follows; glued to a letter or a slash
    // it is an emoticon, a URL scheme, a ratio or a label in code. So this
    // fires only when the colon genuinely ends a token, which still closes up
    // the "Result 🎉: done" case it exists for.
    .replace(/ +([:;])(?=\s|$)/g, '$1')
    // The mirror case: "( 🎉hello" -> "( hello".
    .replace(/([(\[{]) +/g, '$1')
    // Trailing space at end of line, again from a removal.
    .replace(/[^\S\n]+\n/g, '\n')
    .replace(/\n[^\S\n]+/g, '\n')
    // Three or more blank lines carry no extra meaning to a synthesiser.
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * THE sanitiser. Every path that sends text to the TTS endpoint uses this one
 * function -- chat replies, greetings, status announcements and error
 * readouts alike -- so that the rule lives in exactly one place and cannot
 * drift between callers. Scattering regexes across call sites is how the
 * greeting path ends up speaking a 🎉 that the chat path strips.
 */
function sanitizeForSpeech(text, { pronunciation = false } = {}) {
  if (typeof text !== 'string' || text === '') return '';
  // IDENTITY GUARD, and it is load-bearing.
  //
  // Without the pronunciation opt-in, text with no emoji is BYTE-IDENTICAL -- not
  // trimmed, not re-spaced, not touched. The whitespace pass below exists
  // solely to clean up after a removal, and letting it run over text that had
  // nothing removed is how a speech sanitiser starts quietly rewriting
  // ordinary prose. That is not hypothetical: the first draft of this file ran
  // the punctuation rule unconditionally and mangled "for :D and :-) details"
  // in a string with no emoji in it whatsoever.
  //
  // Pronunciation expansion is a separate, explicit English Frost opt-in.
  // Neither operation is applied to the visible transcript.
  const clean = emojiPattern().test(text) ? normalizeSpeechWhitespace(stripEmoji(text)) : text;
  return pronunciation ? normalizePronunciation(clean) : clean;
}

// English XTTS lowercases initialisms and does not verbalize comparison
// operators. Expand only speech input, protecting addresses and identifiers.
function normalizePronunciation(text) {
  const small = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven',
    'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen',
    'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  function cardinal(number) {
    if (number < 20) return small[number];
    if (number < 100) return tens[Math.floor(number / 10)] + (number % 10 ? '-' + small[number % 10] : '');
    if (number < 1000) return small[Math.floor(number / 100)] + ' hundred'
      + (number % 100 ? ' ' + cardinal(number % 100) : '');
    const scale = number >= 1000000 ? 1000000 : 1000;
    return cardinal(Math.floor(number / scale)) + (scale === 1000000 ? ' million' : ' thousand')
      + (number % scale ? ' ' + cardinal(number % scale) : '');
  }
  const operators = {
    '<=': 'less than or equal to', '>=': 'greater than or equal to',
    '!=': 'not equal to', '\u2264': 'less than or equal to',
    '\u2265': 'greater than or equal to', '\u2260': 'not equal to',
    '<': 'less than', '>': 'greater than', '=': 'equals',
    '\u2248': 'approximately', '\u00d7': 'times', '\u00f7': 'divided by',
    '\u00b1': 'plus or minus',
  };
  const units = { GB: 'gigabytes', MB: 'megabytes', TB: 'terabytes', KB: 'kilobytes',
    GHz: 'gigahertz', MHz: 'megahertz', kHz: 'kilohertz', km: 'kilometers', kg: 'kilograms' };
  const digits = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  const initialisms = {
    API: 'application programming interface', CPU: 'central processing unit',
    GPU: 'graphics processing unit', STT: 'speech to text', TTS: 'text to speech',
    HTTP: 'hypertext transfer protocol', HTTPS: 'secure hypertext transfer protocol',
    SQL: 'structured query language', URL: 'web address', USB: 'universal serial bus',
    DNS: 'domain name system', UI: 'user interface', UX: 'user experience',
    HTML: 'hypertext markup language', CSS: 'cascading style sheets',
    PDF: 'portable document format', SSH: 'secure shell', KPI: 'key performance indicator',
  };
  const currencies = {
    '$': ['dollar', 'dollars', 'cent', 'cents'],
    '\u20ac': ['euro', 'euros', 'cent', 'cents'],
    '\u00a3': ['pound', 'pounds', 'penny', 'pence'],
  };
  const protectedToken = /(?:https?:\/\/|www\.)[^\s]+|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[A-Za-z]{2,}|(?:[A-Za-z]:\\|\/)[^\s]+|\b(?:[A-Za-z0-9_-]+\.)+[A-Za-z]{2,}\b/giu;
  const normalize = (prose) => prose
    .replace(/([$\u20ac\u00a3])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?(?!\d|[.,]\d)/g,
      (match, symbol, amount, fraction) => {
        const whole = amount.replace(/,/g, '');
        // Larger values and ambiguous formats remain for the provider's own
        // normalization; never round a monetary value through floating point.
        if (whole.length > 9) return match;
        const names = currencies[symbol];
        const cents = Number(fraction || 0);
        return cardinal(Number(whole)) + ' ' + names[Number(whole) === 1 ? 0 : 1]
          + (cents ? ' and ' + cardinal(cents) + ' ' + names[cents === 1 ? 2 : 3] : '');
      })
    .replace(/\b(?:API|CPU|GPU|STT|TTS|HTTP|HTTPS|SQL|URL|USB|DNS|UI|UX|HTML|CSS|PDF|SSH|KPI)\b/g,
      (word) => initialisms[word])
    .replace(/\b(?:e\.g\.|i\.e\.|etc\.)(?=\s|[,;:]|$)/gi,
      (word, offset, source) => {
        const expanded = ({ 'e.g.': 'for example', 'i.e.': 'that is', 'etc.': 'et cetera' })[word.toLowerCase()];
        const tail = source.slice(offset + word.length);
        const sentenceEnd = /^\s*$/.test(tail) || (word.toLowerCase() === 'etc.' && /^\s+[A-Z]/.test(tail));
        return expanded + (sentenceEnd ? '.' : '');
      })
    .replace(/\b(version|release)\s+(\d+(?:\.\d+){2,})\b/gi,
      (_, label, version) => label + ' ' + version.split('.')
        .map(part => /^0\d/.test(part)
          ? part.split('').map(digit => digits[Number(digit)]).join(' ') : part).join(' dot '))
    .replace(/\b(issue|PR|pull request)\s*#(\d+)\b/gi, '$1 number $2')
    .replace(/\bC#(?=\s|[,.;:]|$)/g, 'C sharp')
    .replace(/(\d)\s*(<=|>=|!=|\u2264|\u2265|\u2260|<|>|=|\u2248|\u00d7|\u00f7|\u00b1)\s*(?=[+-]?\d)/g,
      (_, number, operator) => number + ' ' + operators[operator] + ' ')
    .replace(/(\d)[ \t]*%(?=\s|[.,;:!?)]|$)/g, '$1 percent')
    .replace(/(\d)\s*(GB|MB|TB|KB|GHz|MHz|kHz|km|kg)\b/g, (_, number, unit) => number + ' ' + units[unit]);
  let result = '';
  let position = 0;
  for (const match of text.matchAll(protectedToken)) {
    result += normalize(text.slice(position, match.index)) + match[0];
    position = match.index + match[0].length;
  }
  return result + normalize(text.slice(position));
}

function shortenForSpeech(text) {
  const clean = sanitizeForSpeech(text).replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
  const sentences = Array.from(new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(clean),
    entry => entry.segment).slice(0, 2).join('').trim();
  const words = sentences.split(/\s+/);
  return words.length > 60 ? words.slice(0, 60).join(' ').replace(/[,;:]$/, '') + '...' : sentences;
}

function limitSentencesForSpeech(text, maximumSentences) {
  if (!Number.isInteger(maximumSentences) || maximumSentences < 1) {
    throw new RangeError('maximumSentences must be a positive integer');
  }
  const clean = sanitizeForSpeech(text).replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
  const sentences = Array.from(new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(clean),
    entry => entry.segment);
  const shortened = sentences.slice(0, maximumSentences).join('').trim();
  return sentences.length > maximumSentences
    ? shortened.replace(/[.!?…]+$/, '') + '...'
    : shortened;
}

/**
 * Is there anything left worth sending to a synthesiser?
 *
 * An emoji-ONLY message ("🎉🎉🎉") sanitises to the empty string. Posting that
 * to Coqui is a request for the synthesis of nothing: at best it bills a
 * round-trip for a silent clip, at worst XTTS errors on empty input and the
 * turn is reported as a TTS failure that the user cannot act on. So the call
 * is SKIPPED entirely -- the message still appears in the transcript with its
 * emoji intact, and Frost simply does not say it out loud, which is the
 * correct reading of "do not speak the emoticons".
 *
 * Requires a letter or a digit rather than merely a non-empty string, because
 * what survives a strip is often lone punctuation ("!" from "🎉!"), and
 * "speak this exclamation mark on its own" is not a useful request either.
 */
function hasSpeakableText(text) {
  return /[\p{L}\p{N}]/u.test(sanitizeForSpeech(text));
}

const api = {
  sanitizeForSpeech,
  shortenForSpeech,
  limitSentencesForSpeech,
  normalizePronunciation,
  stripEmoji,
  normalizeSpeechWhitespace,
  hasSpeakableText,
  EMOJI_SEQUENCE_SOURCE,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (typeof window !== 'undefined') {
  window.FrostSpeechText = api;
}
})();
