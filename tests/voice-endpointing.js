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
const after = src.match(/const SILENCE_AFTER_SPEECH_MS\s*=\s*(\d+)/);

check('there is a pre-speech silence window', Boolean(before));
check('there is a post-speech silence window', Boolean(after));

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
  /maxAmplitude > 25\)\s*\{[\s\S]{0,160}heardSound\s*=\s*true/.test(code),
  'set in the same branch that refreshes lastSoundTime, or the two disagree');
check('the flag chooses which window applies',
  /heardSound\s*\?\s*SILENCE_AFTER_SPEECH_MS\s*:\s*SILENCE_BEFORE_SPEECH_MS/.test(code));
check('the flag is not named as though it detects speech',
  !/heardSpeech/.test(code),
  'amplitude is not speech; a name that claims otherwise makes the endpointing '
  + 'logic read as though the recorder can tell the owner from the room');
check('neither constant is bypassed by a leftover literal',
  !/lastSoundTime\s*>\s*\d{3,}/.test(code),
  'a hard-coded comparison here would silently override both windows');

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
  /this\.maxTimer\s*=\s*setTimeout\(\(\)\s*=>\s*this\._stopRecorder\(\),\s*\d+\)/.test(code));

const ceiling = code.match(/this\.maxTimer\s*=\s*setTimeout\(\(\)\s*=>\s*this\._stopRecorder\(\),\s*(\d+)\)/);
if (ceiling && before) {
  check('the ceiling is longer than the pre-speech window',
    Number(ceiling[1]) > Number(before[1]),
    'otherwise the ceiling fires first and the silence windows never apply');
}

console.log(`passed ${passed}   failed ${failed}`);
process.exit(failed ? 1 : 0);
