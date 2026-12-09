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

// Splits a streaming model response into speakable chunks.
//
// WHY THIS EXISTS
//
// The voice loop is fully serial: the entire answer is generated, then sent to
// TTS, then played. So the user waits for
//
//     (whole answer generated) + (whole answer synthesised)
//
// before hearing a single word, and the two longest stages are stacked instead
// of overlapped. On a long answer that is several seconds of silence during
// which Frost appears to have crashed.
//
// Chunking lets the first phrase be synthesised while the rest is still
// being generated, so the wait becomes
//
//     (first phrase generated) + (first phrase synthesised)
//
// and the rest is hidden behind playback. Nothing about the model, the TTS
// engine or the network changes -- only the ordering.
//
// WHY IT IS NOT A ONE-LINER
//
// `text.split('.')` is the obvious implementation and it is wrong in ways that
// are immediately audible:
//
//   "3.14"        -> "3." / "14"      two utterances, a pause mid-number
//   "Dr. Nakamura"-> "Dr." / "Nakamura"
//   "e.g. this"   -> "e.g." / "this"
//   "Wait..."     -> three empty chunks
//
// Every one of those produces an unnatural gap in speech, which is worse than
// the latency this module exists to remove. Hence the guards below, and a test
// file that is mostly examples of things that must NOT be split.
//
// Deliberately dependency-free and DOM-free so it runs under `node tests/`.

// Below this, a chunk is not worth a separate TTS request: the per-request
// overhead dominates and the result sounds clipped. Sentence boundaries found
// before this point are ignored and the text keeps accumulating, so two short
// sentences are spoken as one utterance -- which also reads more naturally than
// two clipped ones. Kept below a typical sentence length so ordinary prose is
// still split at its real boundaries.
const DEFAULT_MIN_CHARS = 16;

// The first chunk is allowed to be much shorter. It is the only one whose
// latency the user actually experiences -- everything after it is hidden behind
// playback of what came before -- so a short opening clause should go out
// immediately at its first comma, or after about ten words if there is none.
const DEFAULT_FIRST_MIN_CHARS = 8;

// Above this, emit at the best boundary available even if no sentence has
// ended. Without a ceiling, a model that answers in one long comma-spliced
// paragraph would buffer the entire thing and reintroduce exactly the delay
// this module removes.
const DEFAULT_MAX_CHARS = 220;

// Abbreviations whose trailing period is not a sentence end. Deliberately
// short: each entry risks the opposite error, failing to split a real sentence
// that happens to end with one of these words. These are the ones that occur in
// ordinary prose often enough to be worth the trade.
const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st',
  'vs', 'etc', 'eg', 'ie', 'approx', 'no', 'fig',
  'inc', 'ltd', 'co', 'dept', 'est',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun',
  'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm',
  'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z',
]);

const SENTENCE_ENDERS = new Set(['.', '!', '?', '\u2026']);

// Fallback boundaries, best first. Used only when maxChars is exceeded with no
// sentence end in sight; breaking at a clause boundary is far less audible than
// breaking mid-word.
const SOFT_BOUNDARIES = [';', ':', ',', '\u2014', ')', ' '];

// Is the character at `index` a real sentence end, or part of something else?
//
// `streaming` is load-bearing. This function decides using the NEXT character,
// and in a token stream that character may simply not have arrived yet. Absent
// this flag, "3." at the end of the current buffer looks exactly like the end of
// a sentence -- and "The result is 3." gets spoken before "14" turns up. The
// caller passes streaming=true while the response is still arriving, so a
// terminator sitting at the very end of the buffer is left undecided until
// there is something after it to judge. flush() then treats the tail as final.
function isSentenceEnd(text, index, streaming) {
  const ch = text[index];
  if (!SENTENCE_ENDERS.has(ch)) return false;

  // Undecidable until the next character arrives. See above.
  if (streaming && index === text.length - 1) return false;

  // '!' and '?' are unambiguous -- no abbreviation or decimal uses them.
  if (ch === '!' || ch === '?') return true;

  // An ellipsis is a pause, not an end. Only the last character of a run of
  // dots can close a sentence, and "Wait... anyway" is one utterance.
  if (ch === '.') {
    if (text[index + 1] === '.') return false;
    if (text[index - 1] === '.') return false;
  }

  // A decimal point: digit, dot, digit. "3.14", "v1.2", "2.4.8".
  const prev = text[index - 1];
  const next = text[index + 1];
  if (ch === '.' && /[0-9]/.test(prev || '') && /[0-9]/.test(next || '')) return false;

  // A known abbreviation. Look back over the word immediately before the dot.
  if (ch === '.') {
    let start = index - 1;
    while (start >= 0 && /[A-Za-z]/.test(text[start])) start -= 1;
    const word = text.slice(start + 1, index).toLowerCase();
    if (word && ABBREVIATIONS.has(word)) return false;
  }

  // A sentence end must be followed by whitespace or nothing. This is what
  // stops "example.com" and "file.txt" being split, without needing a list of
  // domains or extensions.
  if (next !== undefined && !/\s/.test(next)) return false;

  return true;
}

// Find the last usable break point at or before `limit`.
function findSoftBreak(text, limit) {
  for (const boundary of SOFT_BOUNDARIES) {
    let at = text.lastIndexOf(boundary, limit);
    while (at >= 0 && (((boundary === ',' || boundary === ':')
        && /\d/.test(text[at - 1] || '') && /\d/.test(text[at + 1] || ''))
        || (boundary === ':' && text.slice(at + 1, at + 3) === '//'))) {
      at = at > 0 ? text.lastIndexOf(boundary, at - 1) : -1;
    }
    // Require some substance before the break; breaking after two characters
    // produces a chunk not worth speaking.
    if (at > DEFAULT_FIRST_MIN_CHARS) return at + 1;
  }
  return -1;
}

function findFirstCommaBoundary(text, limit) {
  for (let index = 0; index <= limit && index < text.length; index += 1) {
    if (text[index] !== ',') continue;
    const previousIsDigit = /\d/.test(text[index - 1] || '');
    const next = text[index + 1];
    if (previousIsDigit && (next === undefined || /\d/.test(next))) continue;
    return index + 1;
  }
  return -1;
}

function findWordCountBoundary(text, limit, wordCount) {
  const words = [...text.matchAll(/\S+/g)];
  if (words.length < wordCount) return -1;
  const match = words[wordCount - 1];
  const boundary = match.index + match[0].length;
  if (boundary > limit || boundary === text.length || !/\s/.test(text[boundary])) return -1;
  return boundary;
}

function createSpeechChunker(options) {
  const opts = options || {};
  const minChars = Number.isFinite(opts.minChars) ? opts.minChars : DEFAULT_MIN_CHARS;
  const firstMinChars = Number.isFinite(opts.firstMinChars) ? opts.firstMinChars : DEFAULT_FIRST_MIN_CHARS;
  const maxChars = Number.isFinite(opts.maxChars) ? opts.maxChars : DEFAULT_MAX_CHARS;
  const measureText = typeof opts.measureText === 'function' ? opts.measureText : text => text.length;

  let buffer = '';
  let emitted = 0;

  function threshold() {
    return emitted === 0 ? firstMinChars : minChars;
  }

  // Pronunciation expansion can turn a short raw phrase into a long TTS
  // request. Measure the actual speech representation before choosing a cut.
  function limitFor(text) {
    let limit = Math.min(maxChars, text.length);
    while (limit > 0 && measureText(text.slice(0, limit)) > maxChars) {
      const soft = findSoftBreak(text, limit - 2);
      limit = soft > 0 ? soft : limit - 1;
    }
    return limit;
  }

  function take(upTo) {
    const chunk = buffer.slice(0, upTo).trim();
    buffer = buffer.slice(upTo);
    if (!chunk) return null;
    emitted += 1;
    return chunk;
  }

  return {
    // Feed newly streamed text. Returns zero or more chunks ready to speak.
    push(text) {
      if (typeof text !== 'string' || !text) return [];
      buffer += text;

      const out = [];
      let guard = 0;
      while (guard < 1000) {
        guard += 1;
        let cut = -1;
        const limit = limitFor(buffer);

        if (emitted === 0 && !opts.sentenceOnly) {
          const firstBoundaries = [
            findFirstCommaBoundary(buffer, limit - 1),
            findWordCountBoundary(buffer, limit, 10),
          ].filter(boundary => boundary > 0
            && measureText(buffer.slice(0, boundary)) <= maxChars);
          for (let i = 0; i < buffer.length; i += 1) {
            if (isSentenceEnd(buffer, i, true) && i + 1 >= threshold() && i + 1 <= limit
                && measureText(buffer.slice(0, i + 1)) <= maxChars) {
              firstBoundaries.push(i + 1);
              break;
            }
          }
          if (firstBoundaries.length) cut = Math.min(...firstBoundaries);
        }

        if (cut === -1) {
          for (let i = 0; i < buffer.length; i += 1) {
            if (isSentenceEnd(buffer, i, true)) {
              // Only consider a later boundary once there is enough text before
              // it to be worth a separate synthesis request.
              if (i + 1 >= threshold()) {
                if (i + 1 <= limit && measureText(buffer.slice(0, i + 1)) <= maxChars) cut = i + 1;
                break;
              }
            }
          }
        }

        if (cut === -1 && measureText(buffer) > maxChars) {
          // No sentence end and the buffer is getting long. Break at the best
          // clause boundary rather than continuing to accumulate.
          cut = findSoftBreak(buffer, limit - 1);
        }

        if (cut === -1) break;
        const chunk = take(cut);
        if (chunk) out.push(chunk);
        else break;
      }
      return out;
    },

    // Emit whatever is left, at end of stream. The final chunk has no length
    // minimum: a trailing "Yes." must still be spoken. It DOES keep the
    // maximum. A provider may deliver the final model delta as one large block;
    // emitting that whole tail bypasses push()'s ceiling and sends XTTS into
    // its optional spaCy sentence splitter. Keep draining at bounded soft
    // boundaries before returning the final remainder.
    flush() {
      const out = [];
      while (measureText(buffer.trim()) > maxChars) {
        const limit = limitFor(buffer);
        const soft = findSoftBreak(buffer, limit - 1);
        const chunk = take(soft > 0 ? soft : limit);
        if (!chunk) break;
        out.push(chunk);
      }
      const tail = take(buffer.length);
      if (tail) out.push(tail);
      return out;
    },

    // Discard everything without speaking it. Used when the user interrupts:
    // queued-but-unspoken text must not surface at the start of the next turn.
    reset() {
      buffer = '';
      emitted = 0;
    },

    get pending() { return buffer; },
    get chunksEmitted() { return emitted; },
  };
}

const api = {
  createSpeechChunker,
  isSentenceEnd,
  ABBREVIATIONS,
  DEFAULT_MIN_CHARS,
  DEFAULT_FIRST_MIN_CHARS,
  DEFAULT_MAX_CHARS,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (typeof window !== 'undefined') {
  window.FrostSpeechChunker = api;
}
})();
