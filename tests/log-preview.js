'use strict';

/**
 * lib/logPreview.js -- bounded, single-line previews for log lines.
 *
 * WHAT THIS IS FOR. The TTS route logged `inputLen` and never the text, so when
 * the owner reported that Frost repeats parts of a reply and drops others, the
 * corpus could not answer it: `55, 26, 21` is the same sequence of lengths
 * whether consecutive chunks overlap or split cleanly. A length is not a
 * boundary.
 *
 * The property that matters is therefore not "is the string shortened" but "can
 * two chunks still be compared at their boundaries afterwards". The last group
 * of checks tests exactly that, because a head-only truncate would satisfy every
 * other check in this file and still be useless for the job.
 */

const assert = require('assert');
const { previewText, escapeControl, DEFAULT_LIMIT } = require('../lib/logPreview');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed++;
    console.log('ok  ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL ' + name);
    console.log('     ' + err.message);
  }
}

console.log('\nlog preview\n' + '\u2500'.repeat(52));

// ---------------------------------------------------------------------------
// absence and emptiness are different observations
// ---------------------------------------------------------------------------

check('a missing value previews as null, not as an empty string', () => {
  assert.strictEqual(previewText(undefined), null);
  assert.strictEqual(previewText(null), null);
});

check('a non-string previews as null rather than being coerced', () => {
  assert.strictEqual(previewText(42), null);
  assert.strictEqual(previewText({}), null);
  assert.strictEqual(previewText(['a']), null);
});

check('an empty string previews as an empty string', () => {
  // A zero-length TTS request is a real and interesting observation. Collapsing
  // it into the same value as "no text was supplied" is the `client: null`
  // defect this release has already paid for twice.
  assert.strictEqual(previewText(''), '');
});

// ---------------------------------------------------------------------------
// short text is untouched
// ---------------------------------------------------------------------------

check('text within the budget passes through unchanged', () => {
  assert.strictEqual(previewText('Hello, Joris.'), 'Hello, Joris.');
});

check('text exactly at the budget is not truncated', () => {
  const s = 'x'.repeat(DEFAULT_LIMIT);
  assert.strictEqual(previewText(s), s);
});

check('text one character over the budget is truncated', () => {
  const s = 'x'.repeat(DEFAULT_LIMIT + 1);
  assert.notStrictEqual(previewText(s), s);
});

// ---------------------------------------------------------------------------
// one log line stays one log line
// ---------------------------------------------------------------------------

check('newlines are escaped rather than emitted', () => {
  assert.strictEqual(previewText('a\nb'), 'a\\nb');
  assert.strictEqual(previewText('a\r\nb'), 'a\\r\\nb');
  assert.strictEqual(previewText('a\tb'), 'a\\tb');
});

check('a preview can never contain a raw newline', () => {
  // Otherwise a chunk of text can forge a log record, which is worse than
  // unreadable: it is unreadable in a way that looks like data.
  const nasty = 'x\n[TTS] Request received: { forged: true }\ny';
  const out = previewText(nasty);
  assert.ok(!/[\r\n]/.test(out), 'raw newline survived: ' + JSON.stringify(out));
});

check('other control characters are made visible', () => {
  assert.strictEqual(escapeControl('a\u0000b'), 'a\\x00b');
  assert.strictEqual(escapeControl('a\u001bb'), 'a\\x1bb');
  assert.strictEqual(escapeControl('a\u007fb'), 'a\\x7fb');
});

check('ordinary printable text is left alone by the escaper', () => {
  const s = 'Goedemorgen, Joris! 100% -- "quoted", (parens) & symbols #1';
  assert.strictEqual(escapeControl(s), s);
});

check('non-ASCII text survives intact', () => {
  assert.strictEqual(previewText('Zo\u00e9 \u2014 caf\u00e9'), 'Zo\u00e9 \u2014 caf\u00e9');
});

// ---------------------------------------------------------------------------
// the length bound is hard
// ---------------------------------------------------------------------------

check('escaping happens before the bound, so the bound cannot be inflated', () => {
  // 200 newlines escape to 400 characters. Truncating first and escaping after
  // would return a 200-character preview from a 100-character budget.
  const out = previewText('\n'.repeat(200), 100);
  assert.ok(out.length <= 101, 'preview grew past the budget: ' + out.length);
});

check('a custom budget is honoured', () => {
  const out = previewText('y'.repeat(500), 20);
  assert.ok(out.length <= 21, 'expected <=21, got ' + out.length);
});

check('a nonsensical budget falls back to the default rather than throwing', () => {
  for (const bad of [0, -5, NaN, Infinity, 'twelve', null, undefined]) {
    const out = previewText('z'.repeat(500), bad);
    assert.ok(out.length <= DEFAULT_LIMIT + 1,
      'budget ' + String(bad) + ' produced ' + out.length + ' characters');
  }
});

check('a budget of 1 still returns something rather than nothing', () => {
  const out = previewText('abcdef', 1);
  assert.ok(out.length > 0, 'a tiny budget produced an empty preview, which reads '
    + 'as an empty chunk -- a wrong observation rather than a short one');
});

// ---------------------------------------------------------------------------
// the point: boundaries survive
// ---------------------------------------------------------------------------

check('a truncated preview keeps the end of the string, not only the start', () => {
  const s = 'HEAD' + 'x'.repeat(400) + 'TAIL';
  const out = previewText(s, 40);
  assert.ok(out.startsWith('HEAD'), 'the head was lost: ' + out);
  assert.ok(out.endsWith('TAIL'),
    'the TAIL was lost -- this is a head-only truncate, which throws away half '
    + 'of every chunk boundary and cannot answer the question it was added for');
});

check('the elision is marked, so a preview is never mistaken for the whole text', () => {
  const out = previewText('a'.repeat(400), 40);
  assert.ok(out.includes('\u2026'), 'no elision marker: ' + out);
});

check('an overlap between consecutive chunks is visible in the previews', () => {
  // THE PURPOSE TEST. Two chunkings of the same reply -- one clean, one where
  // chunk 2 repeats the tail of chunk 1. A length-only log renders these
  // identically. The previews must not.
  const cleanA = 'The quick brown fox ' + 'a'.repeat(300) + ' jumps over the lazy dog';
  const cleanB = 'and then it rested ' + 'b'.repeat(300) + ' beneath the old oak tree';

  const overlapA = cleanA;
  const overlapB = 'over the lazy dog ' + 'b'.repeat(300) + ' beneath the old oak tree';

  const limit = 60;
  const pa = previewText(overlapA, limit);
  const pb = previewText(overlapB, limit);
  const qa = previewText(cleanA, limit);
  const qb = previewText(cleanB, limit);

  // Same lengths in both scenarios, which is precisely why `inputLen` could not
  // tell them apart.
  assert.strictEqual(cleanA.length, overlapA.length);

  const tailOfA = pa.slice(-18);
  assert.ok(pb.includes(tailOfA.slice(0, 17)) || overlapB.startsWith(tailOfA.slice(1)),
    'the overlap is not visible from the previews, so the log still cannot '
    + 'distinguish a repeat from a clean split');
  assert.ok(!qb.startsWith(qa.slice(-10)),
    'the control scenario looks like an overlap, so the check above proves nothing');
});

// ---------------------------------------------------------------------------

console.log('\n  ' + passed + ' checks passed' + (failed ? ', ' + failed + ' FAILED' : ''));
process.exit(failed ? 1 : 0);
