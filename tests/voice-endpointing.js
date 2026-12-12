'use strict';

/**
 * End-of-utterance timing in VoiceController.
 *
 * There is no microphone here, so this cannot measure real speech. What it can
 * do is protect the properties that made the old behaviour wrong: a single
 * window applied to two different situations, and a poller that stops running
 * in a background tab. Both are visible in the source.
 */

const assert = require('node:assert');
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

const file = path.resolve(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const src = fs.readFileSync(file, 'utf8');

// Read code lines only. A naive block-comment stripper cannot tell a real
// comment from a `/*` inside a string or a regex literal, and this file has
// both -- on server.js that exact shortcut silently deleted the region under
// test and produced a confident false failure.
const code = src
  .split('\n')
  .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
  .join('\n');

// ---------------------------------------------------------------------------
// two windows, not one
// ---------------------------------------------------------------------------

const before = src.match(/const SILENCE_BEFORE_SPEECH_MS\s*=\s*(\d+)/);

// The post-speech window stopped being a module constant: it is an admin
// setting now, resolved server-side, so the value lives in lib/voiceTuning.js
// and the recorder reads it from VOICE_CONFIG at the point of use. The checks
// below are unchanged in intent -- they still police the two-window design and
// the size of the post-speech wait -- but they have to read it where it now is.
// Asserting the OLD constant would have quietly become a test that the feature
// had not been built.
const { SILENCE_AFTER_SPEECH_DEFAULT_MS } = require('../lib/voiceTuning');
const after = [null, String(SILENCE_AFTER_SPEECH_DEFAULT_MS)];

check('there is a pre-speech silence window', Boolean(before));
check('there is a post-speech silence window',
  /VOICE_CONFIG\.SILENCE_AFTER_SPEECH_MS/.test(src),
  'the recorder must read the configured window, not a frozen constant');

if (before && after) {
  const b = Number(before[1]);
  const a = Number(after[1]);

  // The whole point of the change: waiting less once the user has actually
  // spoken. If these ever converge the two-window design has been undone.
  check('the post-speech window is shorter than the pre-speech one', a < b,
    `before=${b}ms after=${a}ms`);

  check('the post-speech window improves on the old flat 2000ms', a < 2000,
    `after=${a}ms -- this is the saving, in dead air, on every single turn`);

  // Conversational pauses reach ~500ms between clauses. Anything at or below
  // that will clip people mid-sentence, which is far worse than waiting.
  check('the post-speech window clears normal clause pauses', a >= 700,
    `after=${a}ms -- below ~700ms this starts cutting off ordinary speech`);

  // Someone who has not started talking yet must not be cut off sooner than
  // before; that would turn a slow start into an empty recording.
  check('the pre-speech window is no less patient than the old behaviour', b >= 2000,
    `before=${b}ms`);
}

// ---------------------------------------------------------------------------
// the window is actually selected, not just declared
// ---------------------------------------------------------------------------

// Renamed heardSpeech -> heardSound in 5.1.5. The flag is a PEAK-AMPLITUDE test:
// it goes true for a television, a speaker in the next room, or a door. It never
// distinguished the owner's voice from the room, and the old name asserted a
// capability the code does not have -- the same naming defect this release found
// in the status rail, one layer down. It gates timing only, never admission, so
// the rename is safe; what changed is that the name no longer over-claims.
check('a flag records whether sound was heard', /let heardSound\s*=\s*false/.test(code));
check('the flag is set when sound crosses the threshold',
  /maxAmplitude > SPEECH_LEVEL_THRESHOLD\)\s*\{[\s\S]{0,160}heardSound\s*=\s*true/.test(code),
  'set in the same branch that refreshes lastSoundTime, or the two disagree');
const windowSelection = code.match(/const window\s*=\s*(heardSound[\s\S]*?);/);
check('the silence window selection is extractable', Boolean(windowSelection));
check('follow-up duration falls back to the configured value',
  /const followUpSeconds\s*=\s*options\.followUpSeconds\s*\?\?\s*VOICE_CONFIG\.FOLLOW_UP_SECONDS/.test(code));
if (windowSelection) {
  const selectWindow = new Function('heardSound', 'followUp', 'afterSpeechMs', 'followUpSeconds',
    'SILENCE_BEFORE_SPEECH_MS', `return ${windowSelection[1]};`);
  for (const heardSound of [false, true]) {
    for (const followUp of [false, true]) {
      for (const followUpSeconds of [5, 8]) {
        check(`sound=${heardSound}, follow-up=${followUp}, duration=${followUpSeconds} selects its own silence window`,
          selectWindow(heardSound, followUp, 1200, followUpSeconds, 2500)
            === (heardSound ? 1200 : followUp ? followUpSeconds * 1000 : 2500));
      }
    }
  }
}
check('the flag is not named as though it detects speech',
  !/heardSpeech/.test(code),
  'amplitude is not speech; a name that claims otherwise makes the endpointing '
  + 'logic read as though the recorder can tell the owner from the room');
check('neither constant is bypassed by a leftover literal',
  !/lastSoundTime\s*>\s*\d{3,}/.test(code),
  'a hard-coded comparison here would silently override both windows');

// ---------------------------------------------------------------------------
// the level threshold is inside the range its own input can reach
// ---------------------------------------------------------------------------
//
// This is the regression guard for the worst defect of the release. The guard
// was `maxAmplitude > 25` as a bare literal. The first production corpus -- 20
// turns, two sessions -- measured a room floor of 1, a weak syllable at 8, and
// clearly-transcribed speech at 17-19. Nothing ever reached 25, so:
//
//   * `heardSound` never became true, so endpointing always used the 2500ms
//     pre-speech window;
//   * `lastSoundTime` is refreshed in the SAME branch, so it never refreshed
//     either, and the stop condition degenerated to a fixed 2.5s recording from
//     the moment the microphone opened. Utterances longer than that were cut
//     off mid-sentence and the 10s maxTimer could never fire;
//   * `meanLevel` and `tilt` are gated on `frames > 0`, so the two fields that
//     exist to answer "how far away was it?" were null on 20 of 20 turns.
//
// One constant, three defects, and no working regime at any point. The band
// below is the evidence, not a preference: above the measured floor, below the
// quietest speech that actually transcribed.

const threshold = code.match(/const SPEECH_LEVEL_THRESHOLD\s*=\s*(\d+)/);
check('the level threshold is a named constant', Boolean(threshold),
  'a bare literal here is how it went unexamined long enough to sit above its '
  + 'own signal');
check('no comparison against maxAmplitude uses a bare literal',
  !/maxAmplitude\s*>\s*\d+/.test(code),
  'the named constant is defeated if any comparison keeps its own number');

if (threshold) {
  const t = Number(threshold[1]);

  // Floor measured at 1. A threshold at or below it makes room noise refresh
  // lastSoundTime continuously, so every recording runs to the 10s ceiling.
  check('the level threshold is above the measured room floor', t > 1,
    `threshold=${t} -- the measured floor was 1; at or below it, silence keeps `
    + 'the recorder open until the 10s cap');

  // Quiet-but-intelligible speech measured at 17. Anything at or above that
  // reproduces the original defect: a gate above its own signal.
  check('the level threshold is below the quietest measured speech', t < 17,
    `threshold=${t} -- quiet speech peaked at 17 and normal speech at 19; a `
    + 'threshold at or above 17 has no working regime at all');

  // The two bounds above are the hard evidence. This one is judgement: the
  // failure directions are asymmetric, so the margin above the floor should be
  // the generous one. Too high truncates the owner mid-sentence; too low only
  // costs him latency, bounded by maxTimer.
  check('the level threshold keeps an order of magnitude over the floor', t >= 8,
    `threshold=${t} -- below 8 a quiet room starts holding the recorder open`);
}

// The fixed-window defect in one assertion: if lastSoundTime is ever refreshed
// outside the level guard the endpointing changes meaning, and if it is never
// refreshed at all the recording length becomes a constant.
check('lastSoundTime is refreshed inside the level guard',
  /maxAmplitude > SPEECH_LEVEL_THRESHOLD\)\s*\{\s*lastSoundTime\s*=\s*Date\.now\(\)/.test(code),
  'this is what makes the recording end when the SPEAKER stops rather than at a '
  + 'fixed offset from when the microphone opened');

// ---------------------------------------------------------------------------
// the poller must survive a background tab
// ---------------------------------------------------------------------------

// rAF is throttled or halted in background tabs, so a recording started before
// the user switched away would never end itself and would run to the ceiling.
check('silence is polled on a timer, not on animation frames',
  /this\.silenceTimer\s*=\s*setInterval\(/.test(code));
check('no animation-frame scheduling remains',
  !/requestAnimationFrame/.test(code),
  'a surviving rAF call means one of the two paths still stalls when hidden');

// A timer cancelled with cancelAnimationFrame is not cancelled at all: the
// handle is a number either way, so this fails silently and leaves a live
// poller running against a finished recording.
check('no cancelAnimationFrame remains',
  !/cancelAnimationFrame/.test(code),
  'clearing an interval handle with the wrong canceller leaks the poller');

const clears = code.match(/clearInterval\(this\.silenceTimer\)/g) || [];
check('every teardown path clears the interval', clears.length >= 2,
  `found ${clears.length}; both _stopRecorder and _cleanupRecording must clear it`);

// ---------------------------------------------------------------------------
// the ceiling stays
// ---------------------------------------------------------------------------

// The hard cap is the last line of defence if the level threshold never
// resolves -- e.g. a noisy room that never falls below the amplitude gate.
check('the hard recording ceiling is still armed',
  /this\.maxTimer\s*=\s*setTimeout\(\(\)\s*=>\s*this\._stopRecorder\('maxTimer'\),\s*\d+\)/.test(code));

const ceiling = code.match(/this\.maxTimer\s*=\s*setTimeout\(\(\)\s*=>\s*this\._stopRecorder\('maxTimer'\),\s*(\d+)\)/);
if (ceiling && before) {
  check('the ceiling is longer than the pre-speech window',
    Number(ceiling[1]) > Number(before[1]),
    'otherwise the ceiling fires first and the silence windows never apply');
}

console.log(`passed ${passed}   failed ${failed}`);
process.exit(failed ? 1 : 0);
