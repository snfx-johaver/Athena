'use strict';

/**
 * Bounded, single-line previews of text destined for a log line.
 *
 * WHY THIS IS NOT `logger.truncate`. There is already a `truncate` in
 * lib/logger.js and it keeps the HEAD of the string. That is the right default
 * for a message, and the wrong one here.
 *
 * The question this helper exists to answer is the peer session's: the TTS
 * route logged `inputLen` and never the text, and the owner reports that Frost
 * "repeats parts and leaves out others". A length cannot distinguish an
 * overlap between two chunks from a clean split -- `55, 26, 21` is the same
 * sequence whether the boundaries are adjacent or duplicated. To tell those
 * apart you need the END of chunk N and the START of chunk N+1.
 *
 * A head-only truncate throws away every tail, which is precisely half of the
 * evidence. It would produce a log that looks like an instrument, reads as
 * complete, and cannot answer the one question it was added for -- another
 * success-shaped null, this time built into the instrument itself. So when the
 * text does not fit, this keeps both ends and marks the elision.
 *
 * Properties, all of them load-bearing:
 *
 *   1. A non-string input returns `null`, not `''`. An empty chunk is a real
 *      and interesting observation (a zero-length TTS request); "no text was
 *      supplied" is a different observation. Collapsing them would repeat the
 *      `client: null` defect this release has already paid for twice.
 *
 *   2. Control characters are escaped before truncation, so one log line is
 *      always one line. A newline inside a preview would let a chunk forge a
 *      new log record.
 *
 *   3. Escaping happens BEFORE the length bound, so the returned string is
 *      hard-bounded by `limit + 1`. Truncating first would let a preview full
 *      of escapes grow to several times the budget.
 */

const DEFAULT_LIMIT = 120;
const ELLIPSIS = '…';

const ESCAPES = Object.freeze({
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
});

function escapeControl(str) {
  let out = '';
  for (const ch of str) {
    if (ESCAPES[ch]) {
      out += ESCAPES[ch];
      continue;
    }
    const code = ch.codePointAt(0);
    // C0 and C1 control ranges. Anything unprintable becomes visible rather
    // than silently vanishing into the log.
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      out += '\\x' + code.toString(16).padStart(2, '0');
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * @param {unknown} value  the text to preview
 * @param {number} [limit] maximum characters of content, split across both ends
 * @returns {string|null}  `null` only when `value` is not a string
 */
function previewText(value, limit = DEFAULT_LIMIT) {
  if (typeof value !== 'string') return null;

  const bound = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : DEFAULT_LIMIT;
  const escaped = escapeControl(value);
  if (escaped.length <= bound) return escaped;

  // Split the budget across both ends. The head is given the odd character so
  // that a bound of 1 still yields a head rather than an empty string.
  const head = Math.ceil(bound / 2);
  const tail = bound - head;
  if (tail === 0) return escaped.slice(0, head) + ELLIPSIS;
  return escaped.slice(0, head) + ELLIPSIS + escaped.slice(escaped.length - tail);
}

module.exports = { previewText, escapeControl, DEFAULT_LIMIT, ELLIPSIS };
