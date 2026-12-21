'use strict';

/**
 * The stale-snapshot CLASS in VoiceController, of which the stuck transcribing
 * pill was one instance.
 *
 * WHAT THIS IS A FOLLOW-UP TO
 *
 * PR #210 fixed ONE observed instance: the pre-listener's onState handler wrote
 * `isListening` and then `preListenerState` as two separate `_setState` calls,
 * so the first emission carried the OLD value of the second field and Frost.js
 * repainted "· transcribing…" over a transcript that had already rendered.
 * tests/frost-transcribing-pill.js guards that one site.
 *
 * It did NOT fix the mechanism. `_setState` emits a FULL SNAPSHOT PER FIELD
 * WRITTEN, so any handler that writes two fields in a row emits twice, and the
 * first of those two emissions is not merely redundant -- it is FALSE. It
 * describes a state the controller has already left.
 *
 * Nine such runs remained in VoiceController.js after #210, producing eleven
 * false snapshots (`sum(run - 1)`, counting the run of FOUR in _doChat's catch
 * as three, not two):
 *
 *     isRecording  -> isSpeaking                  (ws.onclose teardown)
 *     isRecording  -> isSpeaking                  (speech_started)
 *     isSpeaking   -> isProcessing                (response.audio.delta)
 *     isRecording  -> isSpeaking                  (endRealtimeSession)
 *     isRecording  -> isProcessing                (_endConversation)
 *     isListening  -> isRecording                 (wake-word record path)
 *     isTranscribing -> isProcessing              (main recorder transcribe)
 *     isProcessing -> isStreaming                 (_doChat entry)
 *     isProcessing -> isStreaming -> isSynthesizing -> isSpeaking   (_doChat catch)
 *
 * None of them had produced a VISIBLE bug, because no consumer currently
 * renders level-triggered on those fields the way Frost.js did on
 * `preListenerState`. That is luck, not design, and luck is not a guard.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS SUITE IS BOTH STRUCTURAL AND BEHAVIOURAL
 * ---------------------------------------------------------------------------
 * The behavioural half drives the REAL shipped VoiceController and counts the
 * emissions one transition actually produces. That is the honest test, and it
 * is the one that fails against the unguarded code. But only four of the nine
 * sites are reachable without a browser, a live WebSocket or a MediaRecorder --
 * the ws.onclose teardown and the _doChat paths are not drivable here.
 *
 * So the structural half asserts the PROPERTY over the whole file: no two
 * consecutive `_setState` calls anywhere in VoiceController.js. That covers the
 * five sites the driver cannot reach, and it is the assertion that makes the
 * NEXT such pair fail on the first run rather than being discovered in
 * production a release later.
 *
 * Neither half is sufficient alone. The structural check cannot prove the
 * emissions are actually correct; the behavioural check cannot reach five of
 * nine sites. Both are required and both are positively controlled below.
 *
 * DELIBERATELY NOT ASSERTED: that `_setState` has an equality guard. It does
 * not, and it must not -- `_emitState` publishes `wakeWord:
 * this._wakeWordStatus()`, which is DERIVED at emit time and can change with no
 * `_setState` call at all, and Frost.js repaints the Realtime meter from the
 * live WebSocket readyState on every emission. A key-level guard would suppress
 * snapshots whose other fields had changed. See the report accompanying this
 * change.
 *
 * Run: node tests/voice-state-emission.js
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    console.log(`  \u2713 ${name}`);
    passed++;
  } else {
    failed++;
    console.error(`  \u2717 ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

const root = path.resolve(__dirname, '..');
const SRC_DIR = path.join(root, 'public', 'js', 'frost');
const VC_PATH = path.join(SRC_DIR, 'VoiceController.js');

// ---------------------------------------------------------------------------
// STRUCTURAL HALF
//
// The rule engine is a pure function over text, exercised against synthetic
// fixtures BEFORE it is pointed at the repo. A predicate that cannot be shown
// to fire on a planted defect proves nothing when it returns zero on the real
// file -- and "found zero adjacent pairs" is the easiest possible assertion to
// satisfy by accident (a typo in the regex returns zero for ever).
// ---------------------------------------------------------------------------

function adjacentSetStateRuns(source) {
  const lines = source.split(/\r?\n/);
  const isSetState = (l) => /^\s*this\._setState\(/.test(l);
  const runs = [];
  let i = 0;
  while (i < lines.length) {
    if (!isSetState(lines[i])) { i++; continue; }
    let j = i;
    while (j + 1 < lines.length && isSetState(lines[j + 1])) j++;
    if (j > i) runs.push({ start: i + 1, end: j + 1, length: j - i + 1 });
    i = j + 1;
  }
  return runs;
}

console.log('\nVoiceController stale-snapshot class\n');
console.log('  -- structural: the property over the whole file --');

const FIXTURE_BROKEN = [
  'foo();',
  '    this._setState(\'isRecording\', false);',
  '    this._setState(\'isSpeaking\', false);',
  'bar();',
  '    this._setState(\'a\', 1);',
  '    this._setState(\'b\', 2);',
  '    this._setState(\'c\', 3);',
  '    this._setState(\'d\', 4);',
].join('\n');

const FIXTURE_CLEAN = [
  'foo();',
  '    this._setStates({ isRecording: false, isSpeaking: false });',
  'bar();',
  '    this._setState(\'a\', 1);',
  '    somethingElse();',
  '    this._setState(\'b\', 2);',
].join('\n');

const fixtureRuns = adjacentSetStateRuns(FIXTURE_BROKEN);

check('POSITIVE CONTROL: the run detector finds a planted pair and a planted run of four',
  fixtureRuns.length === 2 && fixtureRuns[0].length === 2 && fixtureRuns[1].length === 4,
  'got ' + JSON.stringify(fixtureRuns));

check('POSITIVE CONTROL: stale-snapshot arithmetic counts a run of four as THREE',
  fixtureRuns.reduce((n, r) => n + r.length - 1, 0) === 4,
  'one pair (1) + one run of four (3) = 4; an overlapping-pair regex would '
  + 'double-count the run of four and report 5');

check('POSITIVE CONTROL: a converted site and a separated pair are NOT reported',
  adjacentSetStateRuns(FIXTURE_CLEAN).length === 0,
  'the detector flags non-adjacent writes, so its count against the repo would '
  + 'be noise');

const vcSource = fs.readFileSync(VC_PATH, 'utf8');

check('CONTROL: VoiceController.js was read and is the real, substantial file',
  vcSource.length > 100000 && /_setStates\(/.test(vcSource),
  `read ${vcSource.length} bytes`);

const realRuns = adjacentSetStateRuns(vcSource);
const realStale = realRuns.reduce((n, r) => n + r.length - 1, 0);

check('no two consecutive _setState calls remain in VoiceController.js',
  realRuns.length === 0,
  `${realRuns.length} run(s) producing ${realStale} stale snapshot(s), at lines `
  + realRuns.map((r) => `${r.start}-${r.end}(x${r.length})`).join(', ')
  + ' -- each emits a snapshot whose later field is still the OLD value');

check('PreListener._setState keeps its equality guard',
  /_setState\(next\)\s*\{[\s\S]{0,200}?if \(this\._state === next\) return;/
    .test(fs.readFileSync(path.join(SRC_DIR, 'PreListener.js'), 'utf8')),
  'the early return in PreListener._setState is what stops a repeated identical '
  + 'pre-listener state re-announcing itself; removing it reopens the pill defect '
  + 'from the other end');

// ---------------------------------------------------------------------------
// BEHAVIOURAL HALF
//
// Drive the real module. A re-implementation would agree with itself; the
// defect lives in which handler writes which field in which order, so the
// shipped file is copied BYTE-FOR-BYTE into a temp ESM package and executed.
// (The repo's package.json declares CommonJS, so Node refuses to evaluate these
// .js files as the ES modules they are without the temp package.json below.)
// ---------------------------------------------------------------------------

console.log('\n  -- behavioural: emissions per transition, on the real module --');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'frost-emit-'));
fs.writeFileSync(path.join(TMP, 'package.json'), JSON.stringify({ type: 'module' }));
let copied = 0;
for (const f of fs.readdirSync(SRC_DIR)) {
  if (!f.endsWith('.js')) continue;
  fs.copyFileSync(path.join(SRC_DIR, f), path.join(TMP, f));
  copied++;
}
function cleanup() {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* temp dir */ }
}

const asUrl = (p) => 'file:///' + p.replace(/\\/g, '/');

const DRIVER = `
globalThis.window = { addEventListener(){}, removeEventListener(){} };
globalThis.document = { addEventListener(){}, removeEventListener(){}, hidden:false, visibilityState:'visible' };
Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: {} }, configurable: true });

const { VoiceController } = await import(${JSON.stringify(asUrl(path.join(TMP, 'VoiceController.js')))});

const runs = [];
let capture = null;

function makeController() {
  const vc = new VoiceController({ WHISPER_ENDPOINT: '/api/ai/transcribe' }, {
    onStateChange: (s) => { if (capture) capture.push(JSON.parse(JSON.stringify(s))); },
  });
  // Neighbouring side effects are not the subject. resumeListening re-arms the
  // trigger sources and emits on its own; letting it run would mix its
  // emissions into the count for the site under test and make the assertion
  // about something other than that site.
  vc.resumeListening = () => {};
  vc._cleanupRealtime = () => {};
  vc._stopAudioPlayback = () => {};
  vc._playAudioQueue = () => {};
  return vc;
}

function drive(name, pre, act) {
  const vc = makeController();
  Object.assign(vc, pre);
  capture = [];
  try { act(vc); } catch (e) { runs.push({ name, error: String(e && e.message) }); capture = null; return; }
  runs.push({ name, emissions: capture });
  capture = null;
}

// 1. _endConversation: isRecording -> isProcessing
drive('_endConversation',
  { isRecording: true, isProcessing: true, conversationActive: true },
  (vc) => vc._endConversation());

// 2. endRealtimeSession: isRecording -> isSpeaking, plus the conversationActive
//    write that used to happen AFTER the emissions.
drive('endRealtimeSession',
  { isRecording: true, isSpeaking: true, conversationActive: true },
  (vc) => vc.endRealtimeSession());

// 3. speech_started: isRecording -> isSpeaking
drive('speech_started',
  { isRecording: false, isSpeaking: false },
  (vc) => vc._handleRealtimeEvent(JSON.stringify({ type: 'input_audio_buffer.speech_started' })));

// 4. response.audio.delta: isSpeaking -> isProcessing
drive('audio_delta',
  { isSpeaking: false, isProcessing: true, isPlayingAudio: false, audioQueue: [] },
  (vc) => vc._handleRealtimeEvent(JSON.stringify({ type: 'response.audio.delta', delta: 'AAAA' })));

console.log('RUNS:' + JSON.stringify(runs));
`;

let out;
try {
  out = execFileSync(process.execPath, ['--input-type=module', '--eval', DRIVER], {
    encoding: 'utf8', cwd: TMP, timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'],
  });
} catch (e) {
  console.error('DRIVER CRASHED:\n' + ((e.stdout || '') + (e.stderr || '')));
  cleanup();
  process.exit(1);
}

check('CONTROL: the driver copied the shipped modules rather than a stand-in',
  copied > 5 && fs.existsSync(path.join(TMP, 'VoiceController.js')),
  `copied ${copied} file(s)`);

const runsLine = (out.split(/\r?\n/).find((l) => l.startsWith('RUNS:')) || 'RUNS:[]');
const runs = JSON.parse(runsLine.slice('RUNS:'.length));

check('CONTROL: every site under test was actually driven',
  runs.length === 4 && runs.every((r) => !r.error),
  'got ' + JSON.stringify(runs.map((r) => r.name + (r.error ? ':' + r.error : ''))));

// The expectation per site: ONE emission, and it already carries every field
// the transition writes. Two emissions is the defect; the first of them is the
// false snapshot.
const EXPECTED = {
  _endConversation: { isRecording: false, isProcessing: false },
  endRealtimeSession: { isRecording: false, isSpeaking: false, conversationActive: false },
  speech_started: { isRecording: true, isSpeaking: false },
  audio_delta: { isSpeaking: true, isProcessing: false },
};

for (const r of runs) {
  if (r.error) continue;
  const want = EXPECTED[r.name];
  const n = r.emissions.length;

  check(`${r.name}: one transition emits exactly one snapshot`,
    n === 1,
    `emitted ${n}; with ${n} emissions the first carries the OLD value of a field `
    + 'the transition has already changed');

  const first = r.emissions[0];
  const wrong = first
    ? Object.keys(want).filter((k) => first[k] !== want[k])
    : Object.keys(want);

  check(`${r.name}: the FIRST snapshot already reports every field the transition wrote`,
    Boolean(first) && wrong.length === 0,
    first
      ? 'stale in the first snapshot: '
        + wrong.map((k) => `${k}=${first[k]} (want ${want[k]})`).join(', ')
      : 'no snapshot emitted at all');
}

// ---------------------------------------------------------------------------
// POSITIVE CONTROL for the behavioural predicates.
//
// Both checks above are satisfied by a single correct emission, so they would
// also be satisfied by a driver that silently produced one. These replay the
// PRE-FIX shape -- two emissions, the first stale -- through the identical
// expressions, so the green above is known to be discriminating.
// ---------------------------------------------------------------------------

const BROKEN_EMISSIONS = [
  { isRecording: false, isSpeaking: true },   // isRecording written; isSpeaking STALE
  { isRecording: false, isSpeaking: false },  // isSpeaking now written
];
const brokenWant = { isRecording: false, isSpeaking: false };
const brokenWrong = Object.keys(brokenWant)
  .filter((k) => BROKEN_EMISSIONS[0][k] !== brokenWant[k]);

check('POSITIVE CONTROL: the emission-count predicate fires on the pre-fix shape',
  BROKEN_EMISSIONS.length !== 1);

check('POSITIVE CONTROL: the stale-field predicate fires on the pre-fix shape',
  brokenWrong.length === 1 && brokenWrong[0] === 'isSpeaking',
  'the predicate cannot see the stale field it was written for, so its zero '
  + 'above means nothing');

cleanup();

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
