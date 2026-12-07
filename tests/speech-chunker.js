'use strict';

// Tests for the streaming speech chunker.
//
// Most of this file is cases that must NOT split. That is deliberate: an
// over-eager splitter is worse than no splitter at all, because a pause in the
// middle of "3.14" or "Dr. Nakamura" is immediately audible, whereas the
// latency this module removes is merely annoying. The failure modes are
// asymmetric, so the tests are too.
//
// Run: node tests/speech-chunker.js

const assert = require('assert');
const { createSpeechChunker, isSentenceEnd } = require('../public/js/frost/speechChunker');

function test(name, fn) {
  try { fn(); console.log('  \u2713 ' + name); }
  catch (err) { console.log('  \u2717 ' + name); console.log('      ' + err.message); process.exitCode = 1; }
}

// Feed a string one character at a time, as a token stream would arrive. Any
// chunker that only works on whole strings is not solving the actual problem.
function streamChars(chunker, text) {
  const out = [];
  for (const ch of text) out.push(...chunker.push(ch));
  out.push(...chunker.flush());
  return out;
}

console.log('speech-chunker');

test('the ceiling measures expanded speech, not just raw source characters', () => {
  const { sanitizeForSpeech } = require('../public/js/frost/speechText');
  const measureText = text => sanitizeForSpeech(text, { pronunciation: true }).length;
  const text = ('The API and HTTPS services cost $1,234.56, with a 15% discount. '
    + 'The CPU and GPU are healthy, and 3 < 5 while 8 >= 4. ').repeat(5).trim();
  const options = { firstMinChars: 16, minChars: 120, maxChars: 220 };
  const baseline = streamChars(createSpeechChunker(options), text);
  assert(baseline.some(chunk => measureText(chunk) > 220), 'control must expose unbounded expansion');
  for (const deltaSize of [1, 7, text.length]) {
    const chunker = createSpeechChunker({ ...options, measureText });
    const chunks = [];
    for (let i = 0; i < text.length; i += deltaSize) chunks.push(...chunker.push(text.slice(i, i + deltaSize)));
    chunks.push(...chunker.flush());
    assert.strictEqual(chunks.join(' ').replace(/\s+/g, ' '), text);
    assert(chunks.every(chunk => measureText(chunk) <= 220), 'actual TTS inputs must fit the ceiling');
  }
});

test('a single short sentence comes out whole', () => {
  const c = createSpeechChunker();
  assert.deepStrictEqual(streamChars(c, 'Good morning.'), ['Good morning.']);
});

test('multiple sentences are split', () => {
  const c = createSpeechChunker();
  const out = streamChars(c, 'The deploy finished. Everything is healthy. No errors.');
  assert.strictEqual(out.length, 3);
  assert.strictEqual(out[0], 'The deploy finished.');
});

test('the first chunk is emitted early', () => {
  // The user hears the opening clause without waiting for the whole answer.
  const c = createSpeechChunker();
  const first = c.push('Yes,');
  assert.strictEqual(first.length, 1, 'the opening clause must not wait for the rest');
  assert.strictEqual(first[0], 'Yes,');
});

test('the first chunk ends at its first comma', () => {
  const c = createSpeechChunker();
  const first = c.push('We checked status and activity, then the remaining work continued.');
  assert.deepStrictEqual(first, ['We checked status and activity,']);
  assert.strictEqual(c.pending, ' then the remaining work continued.');
});

test('a split-stream numeric comma is not mistaken for the first speech boundary', () => {
  const c = createSpeechChunker();
  const out = streamChars(c, 'The total is 1,000 dollars, confirmed.');
  assert.deepStrictEqual(out, ['The total is 1,000 dollars,', 'confirmed.']);
});

test('the first chunk falls back to about ten complete words', () => {
  const c = createSpeechChunker();
  const first = c.push('One two three four five six seven eight nine ten eleven twelve.');
  assert.deepStrictEqual(first, ['One two three four five six seven eight nine ten']);
  assert.strictEqual(c.pending, ' eleven twelve.');
});

test('chunks after the first remain complete sentences', () => {
  const c = createSpeechChunker();
  assert.deepStrictEqual(
    c.push('Status is good, and the next complete sentence is ready. '),
    ['Status is good,', 'and the next complete sentence is ready.'],
  );
});

test('DECIMALS ARE NOT SPLIT', () => {
  const c = createSpeechChunker();
  const out = streamChars(c, 'The value is 3.14 and the version is 1.2 today.');
  assert.strictEqual(out.length, 1, `split a decimal: ${JSON.stringify(out)}`);
});

test('IP addresses are not split', () => {
  const c = createSpeechChunker();
  const out = streamChars(c, 'The NAS lives at 192.168.1.5 on the local network.');
  assert.strictEqual(out.length, 1, `split an IP: ${JSON.stringify(out)}`);
});

test('abbreviations remain intact after the early comma chunk', () => {
  for (const text of [
    'I spoke to Dr. Nakamura about the results today.',
    'Use a hammer, e.g. the heavy one from the shed.',
    'That is Mr. Fox to you, and he is busy.',
    'Widgets, screws, etc. are in the second drawer.',
  ]) {
    const c = createSpeechChunker();
    const out = streamChars(c, text);
    const comma = text.indexOf(',');
    assert.strictEqual(out[0], comma < 0 ? text : text.slice(0, comma + 1));
    assert.strictEqual(out.join(' '), text);
    assert.ok(!out.some(chunk => /(?:^|\s)(?:Dr|e\.g|Mr|etc)\.$/.test(chunk)),
      `split an abbreviation: ${JSON.stringify(out)}`);
  }
});

test('initials are not split', () => {
  const c = createSpeechChunker();
  const out = streamChars(c, 'The author is J. R. Hartley, apparently.');
  assert.deepStrictEqual(out, ['The author is J. R. Hartley,', 'apparently.']);
});

test('domains and filenames are not split', () => {
  for (const text of [
    'The site is at example.com and it is currently up.',
    'Open the file called content.json in the data directory.',
  ]) {
    const c = createSpeechChunker();
    const out = streamChars(c, text);
    assert.strictEqual(out.length, 1, `split on a dot inside a word: ${JSON.stringify(out)}`);
  }
});

test('ELLIPSES DO NOT PRODUCE EMPTY CHUNKS', () => {
  const c = createSpeechChunker();
  const out = streamChars(c, 'Well... I suppose that could work.');
  assert.ok(out.every((s) => s.trim().length > 0), `empty chunk: ${JSON.stringify(out)}`);
  assert.strictEqual(out.length, 1, `split on an ellipsis: ${JSON.stringify(out)}`);
});

test('question and exclamation marks do end sentences', () => {
  const c = createSpeechChunker();
  const out = streamChars(c, 'Is the deploy done? It certainly is! Good.');
  assert.strictEqual(out.length, 3, JSON.stringify(out));
});

test('a very long unpunctuated answer is still chunked', () => {
  // A model answering in one comma-spliced paragraph must not buffer the whole
  // thing; that would silently reintroduce the delay this module removes.
  const c = createSpeechChunker({ maxChars: 80 });
  const text = 'so then I checked the logs, and the container was fine, and the disk was fine, '
    + 'and the network was fine, and eventually it turned out to be the cache, obviously';
  const out = streamChars(c, text);
  assert.ok(out.length > 1, 'a long answer with no full stop must still be chunked');
  assert.ok(out.every((s) => s.length <= 120), `a chunk ran away: ${JSON.stringify(out.map((s) => s.length))}`);
});

test('a forced break lands on a clause boundary, not mid-word', () => {
  const c = createSpeechChunker({ maxChars: 60 });
  const out = streamChars(c, 'the first part of this runs on, the second part also runs on, and here is a third');
  for (const chunk of out.slice(0, -1)) {
    assert.ok(/[,;:)\s]$|[a-z]$/i.test(chunk), `chunk ends oddly: ${JSON.stringify(chunk)}`);
  }
  // No chunk may end mid-word: the last character before a break must not have
  // a letter on both sides in the original text.
  const rejoined = out.join(' ').replace(/\s+/g, ' ');
  assert.ok(rejoined.includes('runs on'), 'words were broken apart');
});

test('nothing is lost across a stream', () => {
  // The strongest invariant available: whatever the split decisions, every word
  // must be spoken exactly once and in order.
  const text = 'First sentence here. Second one, slightly longer, arrives now! '
    + 'Third? Yes. Value 2.5 and Dr. Who and example.org all survive intact.';
  const c = createSpeechChunker();
  const out = streamChars(c, text);
  const normalise = (s) => s.replace(/\s+/g, ' ').trim();
  assert.strictEqual(normalise(out.join(' ')), normalise(text));
});

test('works when the stream splits mid-sentence, mid-word and mid-number', () => {
  // Token streams break in arbitrary places, including inside "3.14".
  const text = 'The result is 3.14 exactly. Nothing else changed.';
  for (const size of [1, 2, 3, 5, 7, 13]) {
    const c = createSpeechChunker();
    const out = [];
    for (let i = 0; i < text.length; i += size) out.push(...c.push(text.slice(i, i + size)));
    out.push(...c.flush());
    const normalise = (s) => s.replace(/\s+/g, ' ').trim();
    assert.strictEqual(normalise(out.join(' ')), normalise(text), `chunk size ${size} lost text`);
    assert.strictEqual(out.length, 2, `chunk size ${size} split wrongly: ${JSON.stringify(out)}`);
  }
});

test('flush emits a trailing fragment with no terminator', () => {
  // Models get truncated. Whatever arrived must still be spoken.
  const c = createSpeechChunker();
  c.push('This answer was cut off mid');
  assert.deepStrictEqual(c.flush(), ['This answer was cut off mid']);
});

test('a final one-shot sentence stays below the provider ceiling', () => {
  // Production received a 297-character final chunk after an 81-character
  // first sentence. XTTS crossed into its optional spaCy splitter and returned
  // HTTP 500 because spaCy is not installed in that image.
  const text = 'The seven sub-agents mentioned in the operating contract are policy descriptions '
    + 'rather than independently provisioned runtime entries, so this final model delta is '
    + 'deliberately long enough to cross the configured speech chunk ceiling while still '
    + 'containing ordinary clause boundaries that should remain audible when it ends.';
  const actual = createSpeechChunker({ maxChars: 120 });
  const chunks = [...actual.push(text), ...actual.flush()];
  assert.ok(chunks.length > 1, `final tail was not bounded: ${JSON.stringify(chunks)}`);
  assert.ok(chunks.every(chunk => chunk.length <= 120),
    `a final chunk exceeded the provider ceiling: ${JSON.stringify(chunks.map(chunk => chunk.length))}`);
  assert.strictEqual(
    chunks.join(' ').replace(/\s+/g, ' ').trim(),
    text.replace(/\s+/g, ' ').trim(),
    'bounding the final tail lost or repeated text',
  );
});

test('flush hard-cuts an oversized final token without losing text', () => {
  const text = 'x'.repeat(297);
  const c = createSpeechChunker({ maxChars: 120 });
  const chunks = [...c.push(text), ...c.flush()];
  assert.deepStrictEqual(chunks.map(chunk => chunk.length), [120, 120, 57]);
  assert.strictEqual(chunks.join(''), text);
});

test('flush on an empty buffer emits nothing', () => {
  const c = createSpeechChunker();
  assert.deepStrictEqual(c.flush(), []);
  c.push('Done.');
  c.flush();
  assert.deepStrictEqual(c.flush(), [], 'flushing twice must not repeat the last chunk');
});

test('whitespace-only input emits nothing', () => {
  const c = createSpeechChunker();
  assert.deepStrictEqual(c.push('   \n  '), []);
  assert.deepStrictEqual(c.flush(), []);
});

test('non-string input is ignored rather than throwing', () => {
  // This sits in the streaming path; a malformed delta must not kill the turn.
  const c = createSpeechChunker();
  for (const bad of [null, undefined, 0, {}, [], NaN]) {
    assert.doesNotThrow(() => c.push(bad));
    assert.deepStrictEqual(c.push(bad), []);
  }
});

test('reset discards unspoken text', () => {
  // On interruption, buffered text must not surface at the start of the next
  // turn -- Frost answering the previous question is worse than not answering.
  const c = createSpeechChunker();
  c.push('This should never be spoken');
  c.reset();
  assert.deepStrictEqual(c.flush(), []);
  assert.strictEqual(c.pending, '');
});

test('reset restores the early-first-chunk behaviour', () => {
  const c = createSpeechChunker();
  streamChars(c, 'One sentence here. Two sentences here. Three.');
  c.reset();
  const first = c.push('Ok, doing that now. ');
  assert.deepStrictEqual(first, ['Ok,', 'doing that now.'],
    'the next turn starts with the early comma chunk and keeps its following sentence intact');
});

test('two very short sentences are spoken as one utterance', () => {
  // Documented behaviour, not an accident: a separate TTS request for "Yes."
  // costs a round trip and comes back clipped. Below the minimum, adjacent
  // sentences are merged.
  const c = createSpeechChunker();
  const out = streamChars(c, 'Yes. No. Maybe so, in the end.');
  assert.ok(out.length < 3, `short sentences should merge: ${JSON.stringify(out)}`);
});

test('chunks never have leading or trailing whitespace', () => {
  const c = createSpeechChunker();
  const out = streamChars(c, '  Leading space. Trailing space.   And more.  ');
  for (const chunk of out) assert.strictEqual(chunk, chunk.trim(), JSON.stringify(chunk));
});

test('no chunk is empty', () => {
  const c = createSpeechChunker();
  const out = streamChars(c, '... ! ? Hello there. .. .');
  for (const chunk of out) assert.ok(chunk.length > 0, 'an empty chunk would be a wasted TTS request');
});

test('push always terminates', () => {
  // The emit loop is a while loop over a mutating buffer; a boundary that does
  // not advance the cursor would hang the browser tab.
  const c = createSpeechChunker({ minChars: 0, firstMinChars: 0, maxChars: 1 });
  assert.doesNotThrow(() => c.push('a.b.c.d.e. f. g. '.repeat(20)));
});

test('isSentenceEnd is directly correct on the tricky cases', () => {
  assert.strictEqual(isSentenceEnd('Done. Next', 4), true);
  assert.strictEqual(isSentenceEnd('3.14', 1), false, 'decimal');
  assert.strictEqual(isSentenceEnd('Dr. Fox', 2), false, 'abbreviation');
  assert.strictEqual(isSentenceEnd('a... b', 1), false, 'first dot of an ellipsis');
  assert.strictEqual(isSentenceEnd('file.txt', 4), false, 'no whitespace after');
  assert.strictEqual(isSentenceEnd('Really?', 6), true);
  assert.strictEqual(isSentenceEnd('Stop!', 4), true);
  assert.strictEqual(isSentenceEnd('word', 2), false, 'not a terminator at all');
});

test('A TERMINATOR AT THE END OF THE BUFFER IS UNDECIDED WHILE STREAMING', () => {
  // The bug these tests caught. Deciding on a trailing '.' with no lookahead
  // splits "The result is 3." from "14", which is audible and wrong. While the
  // response is still arriving, the last character is never a boundary.
  assert.strictEqual(isSentenceEnd('The result is 3.', 15, true), false,
    'streaming: must wait for the next character');
  assert.strictEqual(isSentenceEnd('The result is 3.', 15, false), true,
    'final: the same text at end of input really does end a sentence');
  assert.strictEqual(isSentenceEnd('Done. Next', 4, true), true,
    'streaming: a terminator with text after it is still decidable');
});

test('the browser shim does not throw under Node', () => {
  assert.strictEqual(typeof window, 'undefined');
  assert.strictEqual(typeof createSpeechChunker, 'function');
});

if (process.exitCode) console.log('\nspeech-chunker: FAILED');
else console.log('\nspeech-chunker: all checks passed');
