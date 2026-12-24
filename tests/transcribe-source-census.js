'use strict';

/**
 * Every caller of the transcribe route must name itself.
 *
 * WHY THIS FILE EXISTS
 *
 * `/api/ai/transcribe` has two callers and one route-level log line. Only one of
 * them (Frost's voice loop) has an acoustic analyser, so the other necessarily
 * logs `client: null` -- the exact value that, on a Frost turn, means the
 * analyser is broken. Two causes, one value.
 *
 * The fix was a `source` field set by each caller. That fix has an obvious decay
 * mode: someone adds a third caller, does not know about the field, and the
 * corpus quietly goes back to being unreadable -- with nothing failing, because
 * the server happily records `unidentified` and carries on.
 *
 * So the guard cannot be "the field is handled correctly". It has to be "the set
 * of callers and the set of declared sources are the same set", checked against
 * the tree rather than against my memory of it. That is the only form of this
 * test that survives someone who has never read lib/turnAcoustics.js.
 *
 * WHAT WOULD MAKE THIS TEST USELESS
 *
 * A census that finds nothing passes every check about what it found. Both the
 * caller scan and the source-extractor therefore have positive controls: the
 * scan must find at least the two callers known to exist, and the extractor is
 * run against a synthetic body with no `source` and must report it missing. A
 * detector that cannot fail has not been tested.
 */

const fs = require('node:fs');
const path = require('node:path');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

const repoRoot = path.resolve(__dirname, '..');
const { KNOWN_TURN_SOURCES, sanitiseTurnSource } = require('../lib/turnAcoustics');

// ---------------------------------------------------------------------------
// walk public/ for anything that posts to the route
// ---------------------------------------------------------------------------

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    // public/models* are hundreds of megabytes of ONNX graphs and vendor bundles.
    if (entry.isDirectory()) {
      if (/^models/.test(entry.name) || entry.name === 'audio') continue;
      walk(full, out);
    } else if (entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

const files = walk(path.join(repoRoot, 'public'));
check('CONTROL: the scan actually read the public tree', files.length > 5,
  `found ${files.length} js files -- an empty walk would pass every check below`);

// A call site is a fetch-like call whose target is the route, written either as
// the literal or through config.WHISPER_ENDPOINT. config.js DEFINES the constant
// without calling it, so requiring the call parenthesis is what excludes it.
const CALL_PATTERNS = [
  /(?:fetch|_fetchWithRetry)\(\s*['"`]\/api\/ai\/transcribe['"`]/g,
  /(?:fetch|_fetchWithRetry)\(\s*[\w.]*WHISPER_ENDPOINT/g,
  // The deadline-wrapped form, which takes the fetch implementation as its
  // FIRST argument and so does not match either pattern above. Added when
  // PreListener moved onto fetchWithDeadline; without it the census silently
  // stopped seeing that call site, and the only symptom would have been the
  // "frost-pre-listener source is actually sent" check below going quiet --
  // a census that reports zero callers is indistinguishable from a clean one.
  /fetchWithDeadline\(\s*[\w.]+\s*,\s*['"`]\/api\/ai\/transcribe['"`]/g,
  /fetchWithDeadline\(\s*[\w.]+\s*,\s*[\w.]*WHISPER_ENDPOINT/g,
  // Inline response-decoding adapters precede the endpoint; start at that
  // endpoint so their inner fetch cannot truncate the request-body window.
  /\},\s*[\w.]*WHISPER_ENDPOINT\s*,\s*\{/g,
];

/**
 * Pull the `source:` value out of the request body that follows a call site.
 * Bounded by the next call site so a missing field cannot be satisfied by the
 * next caller's, which is the failure that would make this whole file lie.
 */
function sourceForCallAt(text, index) {
  const rest = text.slice(index + 1);
  const nextCall = rest.search(/(?:fetch|_fetchWithRetry|fetchWithDeadline)\(/);
  const window = nextCall === -1 ? rest : rest.slice(0, nextCall);
  const m = window.match(/\bsource:\s*['"`]([^'"`]*)['"`]/);
  return m ? m[1] : null;
}

const callers = [];
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  for (const pattern of CALL_PATTERNS) {
    pattern.lastIndex = 0;
    let m;
    while ((m = pattern.exec(text)) !== null) {
      callers.push({
        file: path.relative(repoRoot, file).replace(/\\/g, '/'),
        source: sourceForCallAt(text, m.index),
      });
    }
  }
}

// ---------------------------------------------------------------------------
// positive control for the extractor itself
// ---------------------------------------------------------------------------

const synthetic = "fetch('/api/ai/transcribe', { body: JSON.stringify({ audio: a }) })";
check('CONTROL: the extractor reports a missing source as missing',
  sourceForCallAt(synthetic, synthetic.indexOf('fetch(')) === null,
  'if this cannot detect absence, every check below is decorative');

const syntheticOk = "fetch('/api/ai/transcribe', { body: JSON.stringify({ source: 'chat-mic' }) })";
check('CONTROL: the extractor reads a source that is present',
  sourceForCallAt(syntheticOk, syntheticOk.indexOf('fetch(')) === 'chat-mic');

const wrapped = "fetchWithDeadline(async (url, options) => { return fetch(url, options); }, "
  + "VOICE_CONFIG.WHISPER_ENDPOINT, { body: JSON.stringify({ source: 'frost-pre-listener' }) }, 1000)";
const inlinePattern = CALL_PATTERNS[CALL_PATTERNS.length - 1];
const inlineMatch = inlinePattern.exec(wrapped);
check('CONTROL: an inline deadline adapter is counted at its endpoint',
  Boolean(inlineMatch) && sourceForCallAt(wrapped, inlineMatch.index) === 'frost-pre-listener');
check('CONTROL: an inline deadline adapter cannot invent a missing source',
  Boolean(inlineMatch) && sourceForCallAt(wrapped.replace("source: 'frost-pre-listener'", 'audio: a'),
    inlineMatch.index) === null);

// A body with no source must not borrow the next caller's.
const twoCalls = "fetch('/api/ai/transcribe', { body: JSON.stringify({ audio: a }) });"
  + " fetch('/api/ai/transcribe', { body: JSON.stringify({ source: 'frost-voice' }) })";
check('CONTROL: a missing source is not satisfied by the next call site',
  sourceForCallAt(twoCalls, twoCalls.indexOf('fetch(')) === null,
  'the window must stop at the next call');

// ---------------------------------------------------------------------------
// the census
// ---------------------------------------------------------------------------

check('CONTROL: the census found the callers known to exist', callers.length >= 2,
  `found ${callers.length} -- Frost's voice loop and app.js's mic button both post here`);

for (const caller of callers) {
  check(`${caller.file} names itself in its transcribe request`,
    caller.source !== null,
    'add `source:` to the request body, and to KNOWN_TURN_SOURCES if it is new');

  if (caller.source !== null) {
    check(`${caller.file} uses a source the server recognises`,
      KNOWN_TURN_SOURCES.includes(caller.source),
      `"${caller.source}" would be logged as "unrecognised"`);
  }
}

// The reverse direction: a source the server knows about but nothing sends is a
// stale entry, and it makes the corpus look like it has a producer it does not.
const used = new Set(callers.map((c) => c.source).filter(Boolean));
for (const known of KNOWN_TURN_SOURCES) {
  check(`the declared source "${known}" is actually sent by a caller`,
    used.has(known),
    'either a caller was removed, or this entry never had one');
}

// ---------------------------------------------------------------------------
// the sanitiser's two failure words stay distinct
// ---------------------------------------------------------------------------

check('an absent source is unidentified, not guessed',
  sanitiseTurnSource(undefined) === 'unidentified');

check('an empty source is unidentified',
  sanitiseTurnSource('') === 'unidentified');

check('an unknown source is unrecognised, not echoed',
  sanitiseTurnSource('something-else') === 'unrecognised');

check('the two failure words are different values',
  sanitiseTurnSource(undefined) !== sanitiseTurnSource('something-else'),
  'a cached old client and a probe are different events');

check('a known source passes through unchanged',
  sanitiseTurnSource('frost') === 'frost'
  && sanitiseTurnSource('chat-mic') === 'chat-mic');

check('the retired voice identity is not a turn source',
  sanitiseTurnSource('frost-voice') === 'unrecognised');

// The point of the closed set: nothing a browser sends can reach the log.
for (const hostile of ['a\nb', 'x'.repeat(500), '[object Object]', '../../etc']) {
  check(`a hostile source (${JSON.stringify(hostile.slice(0, 12))}) never reaches the log`,
    KNOWN_TURN_SOURCES.concat(['unidentified', 'unrecognised'])
      .includes(sanitiseTurnSource(hostile)));
}

for (const wrongType of [42, null, {}, [], true, () => {}]) {
  check(`a ${typeof wrongType} source is unidentified`,
    sanitiseTurnSource(wrongType) === 'unidentified');
}

console.log(`passed ${passed}   failed ${failed}`);
process.exit(failed ? 1 : 0);
