'use strict';

/**
 * Emoji must not be SPOKEN. Emoji must still be SEEN.
 *
 * The owner's report was one sentence -- "when using text to speech it should
 * not speak out loud the emoticons" -- and it contains two requirements, only
 * one of which is obvious. Removing emoji from the speech text is easy.
 * Removing them from the speech text WITHOUT removing them from the transcript
 * is the actual job, and the natural implementation (strip them in
 * `_cleanForSpeech`) gets it wrong, because that function's output is what the
 * transcript reveals. So the wiring assertions at the bottom are not
 * decoration; they pin the half of the requirement that a behavioural test of
 * the sanitiser alone cannot see.
 *
 * The other asymmetry this file is built around: OVER-stripping is worse than
 * under-stripping. An emoji read aloud is an annoyance the owner already
 * reported and can hear. A mangled URL, a corrupted code sample or a sentence
 * that lost a `:` is silent, and it damages text that was never the problem.
 * Hence the passthrough cases, which are load-bearing regression guards rather
 * than filler, and hence the deliberate decision -- asserted here so it cannot
 * be quietly reversed -- that ASCII emoticons are OUT OF SCOPE.
 *
 * Run: node tests/speech-emoji.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  sanitizeForSpeech,
  shortenForSpeech,
  hasSpeakableText,
  normalizeSpeechWhitespace,
} = require('../public/js/frost/speechText');

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('  \u2713 ' + name); }
  catch (err) { fail++; console.error('  \u2717 ' + name + '\n      ' + err.message); }
}

console.log('\nspeech emoji sanitisation\n' + '\u2500'.repeat(52));

test('Chat report speech keeps the actual answer, at most two sentences and sixty words, without URLs', () => {
  assert.equal(shortenForSpeech('Energy use fell 12.5 percent. You used 300 kWh less. Extra detail follows.'),
    'Energy use fell 12.5 percent. You used 300 kWh less.');
  assert.equal(shortenForSpeech('Je verbruik daalde met 12 procent. Dat is 300 kWh minder. Meer details.'),
    'Je verbruik daalde met 12 procent. Dat is 300 kWh minder.');
  const long = 'Actual finding ' + Array.from({ length: 100 }, (_, index) => 'word' + index).join(' ');
  const spoken = shortenForSpeech(long);
  assert(spoken.startsWith('Actual finding '));
  assert.equal(spoken.split(/\s+/).length, 60);
  assert(spoken.endsWith('...'));
  assert(!spoken.includes('Activity'));
  assert.equal(shortenForSpeech('Found the answer. https://example.invalid/source\nAnother finding.'),
    'Found the answer. Another finding.');
  assert.equal(shortenForSpeech(''), '');
});

// ---------------------------------------------------------------------------
// Control: the discriminator is real
// ---------------------------------------------------------------------------
// The whole module rests on `Emoji_Presentation` separating colour emoji from
// textual marks. If the engine's Unicode tables did not support that property
// the regex would still COMPILE and would simply never match -- every
// assertion about stripping would fail loudly, but every assertion about
// PASSTHROUGH would pass vacuously, and the passthrough half is the half that
// protects real prose. So the property is checked directly first.
console.log('\n  --- control: the Emoji_Presentation discriminator works ---');

test('Emoji_Presentation is supported and selects colour emoji', () => {
  const re = /\p{Emoji_Presentation}/u;
  for (const ch of ['\u{1F600}', '\u{1F680}', '\u{1F389}', '\u2705', '\u2728']) {
    assert.ok(re.test(ch), `expected ${ch} to be Emoji_Presentation; if this ` +
      'fails the engine lacks the Unicode property and NOTHING below strips');
  }
});

test('Emoji_Presentation excludes textual marks', () => {
  const re = /\p{Emoji_Presentation}/u;
  for (const ch of ['\u00A9', '\u00AE', '\u2122', '\u2139', '\u2194', '\u25B6', '\u2714', '\u26A0']) {
    assert.ok(!re.test(ch), `${ch} is Emoji_Presentation, so the rule would ` +
      'strip it out of ordinary prose');
  }
});

// ---------------------------------------------------------------------------
// Stripping
// ---------------------------------------------------------------------------
console.log('\n  --- Unicode emoji are removed ---');

const STRIP_CASES = [
  ['plain emoji mid-sentence', 'Deploy finished \u{1F389} all green.', 'Deploy finished all green.'],
  ['emoji at the start', '\u{1F680} Shipping now.', 'Shipping now.'],
  ['emoji at the end', 'All done \u{1F44D}', 'All done'],
  ['several emoji in a row', 'Great \u{1F389}\u{1F389}\u{1F389} work', 'Great work'],
  ['ZWJ family sequence', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466} arrived', 'arrived'],
  ['ZWJ profession sequence', 'Ask \u{1F468}\u200D\u2695\uFE0F about it', 'Ask about it'],
  ['ZWJ with skin tone', '\u{1F469}\u{1F3FD}\u200D\u{1F4BB} is coding', 'is coding'],
  ['rainbow flag (VS16 + ZWJ)', '\u{1F3F3}\uFE0F\u200D\u{1F308} today', 'today'],
  ['lone skin-tone modifier base', 'Wave \u{1F44B}\u{1F3FF} back', 'Wave back'],
  ['regional indicator flag', 'Hello from \u{1F1F3}\u{1F1F1}', 'Hello from'],
  ['two adjacent flags', '\u{1F1F3}\u{1F1F1}\u{1F1EC}\u{1F1E7} both', 'both'],
  ['subdivision tag flag', 'From \u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F} today', 'From today'],
  ['keycap sequence', '\u0031\uFE0F\u20E3 first item', 'first item'],
  ['transport and map symbol', 'Take the \u{1F686} there', 'Take the there'],
  ['supplemental pictograph', 'A \u{1F9E0} idea', 'A idea'],
  ['dingbat with emoji presentation', 'Nice \u2728 touch', 'Nice touch'],
  ['misc symbol forced to emoji by VS16', 'Careful \u26A0\uFE0F now', 'Careful now'],
];

for (const [name, input, expected] of STRIP_CASES) {
  test(name, () => assert.strictEqual(sanitizeForSpeech(input), expected));
}

// ---------------------------------------------------------------------------
// No orphans
// ---------------------------------------------------------------------------
// The specific ugly failure of an element-wise stripper: it removes the
// operands of a ZWJ sequence one at a time and leaves the joiner, a selector or
// a bare skin-tone modifier behind. Those are invisible on screen, so the bug
// is undetectable by eye -- and they still travel to the synthesiser. Asserted
// as a PROPERTY over every stripping case above rather than as a handful of
// string comparisons, so a sequence added later is covered too.
console.log('\n  --- composed sequences leave nothing behind ---');

const ORPHANS = [
  ['ZWJ', /\u200D/u],
  ['variation selector', /[\uFE0E\uFE0F]/u],
  ['skin-tone modifier', /\p{Emoji_Modifier}/u],
  ['regional indicator', /\p{Regional_Indicator}/u],
  ['combining enclosing keycap', /\u20E3/u],
  ['tag character', /[\u{E0020}-\u{E007F}]/u],
  ['any emoji-presentation character', /\p{Emoji_Presentation}/u],
];

test('no stripping case leaves an orphaned component', () => {
  for (const [, input] of STRIP_CASES) {
    const out = sanitizeForSpeech(input);
    for (const [label, re] of ORPHANS) {
      assert.ok(!re.test(out), `"${input}" left an orphaned ${label} in ` +
        `${JSON.stringify(out)} -- the sequence was stripped element-wise ` +
        'instead of whole');
    }
  }
});

// ---------------------------------------------------------------------------
// Passthrough: the regression guard that matters most
// ---------------------------------------------------------------------------
console.log('\n  --- text with no emoji is returned BYTE-IDENTICAL ---');

const PASSTHROUGH = [
  'No emoji here at all.',
  'See https://example.com/a:/b for details',
  'Ratio 3:4, time 10:30, and a range 5:9.',
  'const x = { a: 1 }; // :/ ok',
  'Use :D at the end of a line :D',
  'Smile :-) and wink ;) and frown :(',
  'Python: lambda x: x + 1',
  'git log --oneline | head -5',
  '\u00A9 2026 Joris \u2014 all rights reserved; see \u2192 the \u2713 list.',
  'Warning \u26A0 without a selector stays text.',
  'Trademarks \u2122 and \u00AE belong in prose.',
  'Bullet \u2022 point, degree 20\u00B0C, note \u266A, star \u2605.',
  '  irregular   spacing   is   the   input\u2019s   business  ',
  'Line one\n\n\nLine four',
  'Multi\nline\ntext',
  '',
];

for (const input of PASSTHROUGH) {
  test(`passthrough: ${JSON.stringify(input.slice(0, 44))}`, () => {
    assert.strictEqual(
      sanitizeForSpeech(input), input,
      'text containing no emoji must come back unchanged, byte for byte. ' +
      'Anything else means the sanitiser is rewriting ordinary prose -- which ' +
      'is a worse and far quieter defect than the one it was written to fix.',
    );
  });
}

test('ASCII emoticons are deliberately NOT stripped', () => {
  // Pinned as a DECISION, not an oversight. `:/` is in every https:// URL,
  // `:D` ends words in code, `:(` appears in lambda syntax. If someone later
  // decides to handle these, this assertion is where they must argue for it --
  // with a false-positive corpus, because the reasoning is recorded in
  // speechText.js and is not a TODO.
  const s = 'Well :-) then ;) and :D and :/ and :(';
  assert.strictEqual(sanitizeForSpeech(s), s);
});

// ---------------------------------------------------------------------------
// Whitespace and punctuation after a removal
// ---------------------------------------------------------------------------
console.log('\n  --- what is left sounds like prose ---');

const SPACING_CASES = [
  ['no doubled space is left behind', 'Hi \u{1F44B} there', 'Hi there'],
  ['sentences do not run together', 'Done.\u{1F389}Next up.', 'Done. Next up.'],
  ['no orphaned space before "!"', 'Nice \u{1F389}!', 'Nice!'],
  ['no orphaned space before "?"', 'Ready \u{1F914}?', 'Ready?'],
  ['no orphaned space before ","', 'Yes \u{1F44D}, it works', 'Yes, it works'],
  ['a trailing colon is closed up', 'Result \u{1F389}: done', 'Result: done'],
  ['leading and trailing space is trimmed', ' \u{1F389} hello \u{1F389} ', 'hello'],
  ['newlines survive a removal', 'One \u{1F389}\nTwo \u{1F389}', 'One\nTwo'],
];

for (const [name, input, expected] of SPACING_CASES) {
  test(name, () => assert.strictEqual(sanitizeForSpeech(input), expected));
}

test('a colon glued to a letter is not closed up even after a strip', () => {
  // The narrow rule proving itself: the same string contains an emoji (so the
  // whitespace pass DOES run) and an emoticon that must survive it.
  assert.strictEqual(sanitizeForSpeech('Ship it \u{1F680} https://x.co/a:/b'), 'Ship it https://x.co/a:/b');
});

test('normalizeSpeechWhitespace is total on junk input', () => {
  assert.strictEqual(normalizeSpeechWhitespace(null), '');
  assert.strictEqual(normalizeSpeechWhitespace(undefined), '');
  assert.strictEqual(normalizeSpeechWhitespace(42), '');
});

// ---------------------------------------------------------------------------
// The empty-request case
// ---------------------------------------------------------------------------
console.log('\n  --- an emoji-only message never becomes an empty request ---');

const NOT_SPEAKABLE = ['\u{1F389}', '\u{1F389}\u{1F389}\u{1F389}', ' \u{1F44D} ',
  '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}', '\u{1F1F3}\u{1F1F1}',
  '\u{1F389}!', '', '   ', null, undefined];

for (const input of NOT_SPEAKABLE) {
  test(`not speakable: ${JSON.stringify(input)}`, () => {
    assert.strictEqual(
      hasSpeakableText(input), false,
      'this sanitises to nothing a synthesiser can say, so the TTS request ' +
      'must be skipped rather than sent with an empty body',
    );
  });
}

test('a message with any real content IS speakable', () => {
  for (const input of ['Hi \u{1F44B}', 'ok', '\u{1F389} 2026', 'a']) {
    assert.strictEqual(hasSpeakableText(input), true, JSON.stringify(input));
  }
});

test('sanitizeForSpeech is total on junk input', () => {
  assert.strictEqual(sanitizeForSpeech(null), '');
  assert.strictEqual(sanitizeForSpeech(undefined), '');
  assert.strictEqual(sanitizeForSpeech(42), '');
  assert.strictEqual(sanitizeForSpeech({}), '');
});

// ---------------------------------------------------------------------------
// Wiring: speech only, never the transcript
// ---------------------------------------------------------------------------
// Source assertions, because the alternative is a browser. These pin the
// SEPARATION -- the requirement a behavioural test of the sanitiser cannot
// reach, and the one a well-meaning refactor is most likely to undo.
console.log('\n  --- wiring: sanitised for speech, never for the transcript ---');

const VC_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const vcSrc = fs.readFileSync(VC_PATH, 'utf8');

// Comments in this file discuss the sanitiser by name at length, so a raw grep
// would find the prose and report the wiring as present precisely because it
// was documented. Same control the activity-honesty suite needed.
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}
const vcCode = stripComments(vcSrc);

test('Frost pronunciation preserves operators, versions and technical initialisms', () => {
  assert.strictEqual(sanitizeForSpeech(
    'STT and HTTPS: version 5.69.0, issue #42. 3 < 5; 8 >= 4; 2 \u00d7 6 = 12. 24 GB.',
    { pronunciation: true }),
  'speech to text and secure hypertext transfer protocol: version 5 dot 69 dot 0, issue number 42. '
    + '3 less than 5; 8 greater than or equal to 4; 2 times 6 equals 12. 24 gigabytes.');
  assert.strictEqual(sanitizeForSpeech('e.g. API, i.e. CPU, etc. C# code.', { pronunciation: true }),
    'for example application programming interface, that is central processing unit, et cetera. C sharp code.');
  assert.strictEqual(sanitizeForSpeech('Use e.g., details etc. before continuing. That ends etc.', { pronunciation: true }),
    'Use for example, details et cetera before continuing. That ends et cetera.');
  assert.strictEqual(sanitizeForSpeech('USB and HTML; release 1.02.0.', { pronunciation: true }),
    'universal serial bus and hypertext markup language; release 1 dot zero two dot 0.');
  assert.strictEqual(sanitizeForSpeech('$1,234.56, \u20ac12.50; \u00a31.01. Save 40%.', { pronunciation: true }),
    'one thousand two hundred thirty-four dollars and fifty-six cents, twelve euros and fifty cents; one pound and one penny. Save 40 percent.');
  assert.strictEqual(sanitizeForSpeech('\u20ac12,50 and $12.345 remain ambiguous.', { pronunciation: true }),
    '\u20ac12,50 and $12.345 remain ambiguous.');
});

test('pronunciation retains addresses, embedded identifiers and word acronyms', () => {
  const text = 'https://API.example.com/CPU?q=3%20GB CPU@example.com '
    + 'C:\\CPU\\API.txt API.example.com CPU_USAGE STT2 NASA RAM. 12.50, 08:30 and 21\u00b0C.';
  assert.strictEqual(sanitizeForSpeech(text, { pronunciation: true }), text);
  assert.strictEqual(sanitizeForSpeech('3 < 5; HTTPS; version 5.69.0.'), '3 < 5; HTTPS; version 5.69.0.');
});

test('control: comment stripping works and keeps code', () => {
  assert.ok(!/sanitizeForSpeech/.test(stripComments('// sanitizeForSpeech here\nvar x=1;')));
  assert.ok(/sanitizeForSpeech/.test(stripComments('// note\nvar y = sanitizeForSpeech(t);')));
});

/** Body of a method, by brace matching from its signature. */
function methodBody(src, signature) {
  const start = src.indexOf(signature);
  assert.ok(start > -1, `${signature} not found in VoiceController.js; this ` +
    'extractor is broken and the assertions using it prove nothing');
  // Search past the END of the signature, not from its start. `speak`'s
  // parameter list contains `{ syncText } = {}`, so scanning from `start`
  // brace-matches the DESTRUCTURING PATTERN and returns "{ syncText }" as the
  // method body -- whereupon every assertion about the body fails, or worse,
  // every negative assertion passes against three harmless characters. Caught
  // by this suite failing on a correctly-wired implementation.
  let i = src.indexOf('{', start + signature.length);
  let depth = 0;
  const from = i;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(from, i + 1); }
  }
  throw new Error(`unbalanced braces reading ${signature}`);
}

test('control: methodBody returns real method bodies', () => {
  // Vacuity probe. A body that is short, or that lacks the thing every one of
  // these methods provably does, means the extractor is misaligned and the
  // assertions below are inspecting the wrong text.
  for (const sig of ['async _synthesizeSpeech(text, latency = null, language = this._speechLanguage)', 'async speak(text, { syncText, voiceInput = true, allowBargeIn = true, timing = null, onReveal = null, wakeTrace = null,\n    maxPlaybackMs = 0, followUpSeconds, confirmPlayback = false, isCurrent = () => true,\n    onSpeechOwner = () => {},\n    language = timing ? timing.language : this._speechLanguage } = {})']) {
    const body = methodBody(vcCode, sig);
    assert.ok(body.length > 200, `${sig} body is only ${body.length} chars; ` +
      'the extractor is misaligned');
    assert.ok(/TTS_ENDPOINT/.test(body), `${sig} body does not contain ` +
      'TTS_ENDPOINT, so this is not the method that talks to the TTS service');
  }
});

test('markup cleaning preserves numeric comparisons, numbered issues and C sharp', () => {
  const clean = new Function('text', methodBody(vcCode, '\n  _cleanForSpeech(text)'));
  assert.strictEqual(clean('<strong>Report</strong>\n# Summary\nC# and issue #42: 3 < 5 and 8 > 4.'),
    'Report\nSummary\nC# and issue #42: 3 < 5 and 8 > 4.');
});

test('only English Frost voices opt in at the real request-boundary helper', () => {
  const body = methodBody(vcCode, '\n  _speechText()');
  assert.match(body, /window\.FrostSpeechText/, 'extract the method, not an earlier call with the same name');
  const helper = new Function('window', body);
  const api = require('../public/js/frost/speechText');
  for (const [voice, expected] of [['frost', 'speech to text'], ['frost_clean', 'speech to text'], ['nova', 'STT']]) {
    const speech = helper.call({ config: { VOICE_ID: voice } }, { FrostSpeechText: api });
    assert.strictEqual(speech.sanitizeForSpeech('STT'), expected);
  }
});

test('_cleanForSpeech does NOT strip emoji', () => {
  const body = methodBody(vcCode, '\n  _cleanForSpeech(text)');
  assert.ok(
    !/sanitizeForSpeech|stripEmoji|Emoji_Presentation|Extended_Pictographic/.test(body),
    'Emoji removal belongs at the TTS request boundary.',
  );
});

for (const sig of ['async _synthesizeSpeech(text, latency = null, language = this._speechLanguage)', 'async speak(text, { syncText, voiceInput = true, allowBargeIn = true, timing = null, onReveal = null, wakeTrace = null,\n    maxPlaybackMs = 0, followUpSeconds, confirmPlayback = false, isCurrent = () => true,\n    onSpeechOwner = () => {},\n    language = timing ? timing.language : this._speechLanguage } = {})']) {
  test(`${sig.replace(/async |\(.*/g, '')} sanitises before the TTS request`, () => {
    const body = methodBody(vcCode, sig);
    assert.ok(/sanitizeForSpeech\(/.test(body),
      `${sig} posts to the TTS endpoint without calling sanitizeForSpeech, so ` +
      'emoji reach the synthesiser on this path');
    assert.ok(/hasSpeakableText\(/.test(body),
      `${sig} does not check hasSpeakableText, so an emoji-only message can ` +
      'still send an empty body to Coqui');
    assert.ok(/input:\s*spoken/.test(body),
      `${sig} sanitises but still sends the ORIGINAL text as \`input\`; the ` +
      'sanitised value must be the one that leaves the browser');
  });
}

test('speak() reveals the untouched syncText, not the sanitised copy', () => {
  const body = methodBody(vcCode, 'async speak(text, { syncText, voiceInput = true, allowBargeIn = true, timing = null, onReveal = null, wakeTrace = null,\n    maxPlaybackMs = 0, followUpSeconds, confirmPlayback = false, isCurrent = () => true,\n    onSpeechOwner = () => {},\n    language = timing ? timing.language : this._speechLanguage } = {})');
  assert.ok(/\(onReveal \|\| this\.onResponse\)\(syncText\)/.test(body),
    'the emoji-only skip path must still reveal syncText, or an emoji-only ' +
    'message disappears from the transcript entirely');
  assert.ok(!/onResponse\(spoken\)/.test(body),
    'the transcript is being fed the SANITISED text, which strips emoji from ' +
    'the visible conversation');
});

test('the emoji-only skip path hands the voice loop back', () => {
  const body = methodBody(vcCode, 'async speak(text, { syncText, voiceInput = true, allowBargeIn = true, timing = null, onReveal = null, wakeTrace = null,\n    maxPlaybackMs = 0, followUpSeconds, confirmPlayback = false, isCurrent = () => true,\n    onSpeechOwner = () => {},\n    language = timing ? timing.language : this._speechLanguage } = {})');
  const skip = body.slice(0, body.indexOf('try {'));
  assert.ok(/_endConversation\(\)/.test(skip),
    'a silent response must return to wake mode without opening a follow-up');
});

test('speechText.js is loaded by index.html as a classic script', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(/<script src="\/js\/frost\/speechText\.js\?v=\d+"><\/script>/.test(html),
    'speechText.js is not loaded, so window.FrostSpeechText is undefined and ' +
    'VoiceController silently falls back to the identity sanitiser -- emoji ' +
    'would be spoken again with every test in this file still passing');
});

console.log(`\npassed ${pass}   failed ${fail}\n`);
if (fail > 0) process.exit(1);
