'use strict';

/**
 * Mutation control for tests/voice-turn-state-and-chunk-spacing.js.
 *
 * WHY THIS EXISTS. Both fixes under test are small -- one moved statement and
 * one conditional prepend -- and both are the kind of thing a later reader can
 * "tidy up" without realising what they are for. A green test proves nothing
 * unless it has been seen to go red for the right reason.
 *
 * So this reintroduces each defect into a COPY of the shipped file and asserts
 * the suite fails. If a mutant survives, the corresponding check is decorative
 * and the comment above it is a promise the suite cannot keep.
 *
 * Run: node tests/voice-turn-state-and-chunk-spacing.mutations.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');
// The mutant is written to a COPY under a temp dir, never to the tracked
// source, so this uses writeMutation (verify + retry, throw on failure) rather
// than restoreFile (verify + retry, then print `git checkout --` and exit).
const { writeMutation } = require('./helpers/restoreFile');

const SUITE = path.join(__dirname, 'voice-turn-state-and-chunk-spacing.js');
const SRC = path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const original = fs.readFileSync(SRC, 'utf8');

let passed = 0;
let failed = 0;

/**
 * @param {string} name
 * @param {(src: string) => string} mutate
 */
function mutant(name, mutate) {
  let mutated;
  try {
    mutated = mutate(original);
  } catch (err) {
    console.log('  \u2717 ' + name);
    console.log('      mutation could not be applied: ' + err.message);
    failed++;
    return;
  }

  if (mutated === original) {
    // A no-op mutation would "survive" trivially and look like a suite defect
    // when it is really a harness defect. Named separately so the two cannot be
    // confused -- the distinction that cost time elsewhere in this suite.
    console.log('  \u2717 ' + name);
    console.log('      mutation was a no-op; the anchor text has moved and this '
      + 'mutant is not testing anything');
    failed++;
    return;
  }

  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vc-mut-')), 'VoiceController.js');
  writeMutation(tmp, mutated);

  let survived = false;
  try {
    execFileSync(process.execPath, [SUITE], {
      env: Object.assign({}, process.env, { VC_SRC: tmp }),
      stdio: 'pipe',
    });
    survived = true;
  } catch (err) {
    survived = false;
  }

  if (survived) {
    console.log('  \u2717 ' + name);
    console.log('      MUTANT SURVIVED -- the suite passes with this defect '
      + 'reintroduced, so the corresponding check is decorative');
    failed++;
  } else {
    console.log('  \u2713 ' + name + ' (killed)');
    passed++;
  }
}

console.log('voice-turn-state-and-chunk-spacing.mutations');

// --- DEFECT A ---------------------------------------------------------------

mutant('keeping isTranscribing set through transcript delivery and chat is caught', (src) => {
  // Delivery now follows finally, so both independent clears precede chat.
  // Removing only the early clear no longer recreates the stuck-state defect.
  const anchor = "      this._setState('isTranscribing', false);\n\n      transcript = text;";
  const safetyNet = "        this._activeTranscription = null;\n        this._setState('isTranscribing', false);";
  if (!src.includes(anchor) || !src.includes(safetyNet)) throw new Error('anchors not found for the pre-delivery clears');
  return src.replace(anchor, '      transcript = text;')
    .replace(safetyNet, '        this._activeTranscription = null;');
});

mutant('deleting the finally safety net is caught', (src) => {
  // The opposite over-correction: trading the net for the early clear. The net
  // covers the no-speech return, the throw and the catch.
  const at = src.lastIndexOf("    } finally {\n      // A finally, not a line on each exit path.");
  if (at === -1) throw new Error('anchor not found for the finally block');
  const end = "this._setState('isTranscribing', false);\n      }\n    }";
  const close = src.indexOf(end, at);
  if (close === -1) throw new Error('could not find the end of the finally block');
  return src.slice(0, at) + '    } finally {\n      void 0;\n    }'
    + src.slice(close + end.length);
});

// --- DEFECT B ---------------------------------------------------------------

mutant('removing the chunk separator restoration is caught', (src) => {
  const anchor = "      if (this._revealedChunk && words.length > 0) {\n        words[0] = ' ' + words[0];\n      }";
  if (!src.includes(anchor)) throw new Error('anchor not found for the separator restore');
  return src.replace(anchor, '');
});

mutant('prepending unconditionally (leading space) is caught', (src) => {
  // The naive fix. Produces a space before the FIRST chunk of every answer --
  // a new cosmetic defect swapped for the old one.
  const anchor = 'if (this._revealedChunk && words.length > 0) {';
  if (!src.includes(anchor)) throw new Error('anchor not found for the guard');
  return src.replace(anchor, 'if (words.length > 0) {');
});

mutant('never setting _revealedChunk is caught', (src) => {
  const anchor = '      this._revealedChunk = true;';
  if (!src.includes(anchor)) throw new Error('anchor not found for the flag set');
  return src.replace(anchor, '');
});

mutant('using the wrong separator is caught', (src) => {
  // A tab or newline would reconstitute to different bytes. The assertion is on
  // the exact text, so this must not survive.
  const anchor = "        words[0] = ' ' + words[0];";
  if (!src.includes(anchor)) throw new Error('anchor not found for the separator itself');
  return src.replace(anchor, "        words[0] = '\\n' + words[0];");
});

console.log('  ' + passed + ' killed, ' + failed + ' survived');
if (failed > 0) process.exit(1);
