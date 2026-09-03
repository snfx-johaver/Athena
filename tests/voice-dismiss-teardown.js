'use strict';

/**
 * Closing Frost must end the turn -- and must NOT deafen the wake word.
 *
 * WHY THIS SUITE EXISTS
 *
 * A peer session measured the close button in production 5.3.1 and found it
 * was cosmetic in every way that mattered:
 *
 *     tracks_before_close   ["live"]
 *     close clicked         button.frost-close-btn
 *     tracks_after_close    ["live"]
 *     tracks_3s_later       ["live"]
 *     mic_btn_class         "frost-mic-btn active"   (with no user gesture)
 *
 * The microphone staying live is, on its own, NOT the defect. Frost is a
 * wake-word assistant; the greeting says `Say "Hey Frost" to wake me`, and an
 * open microphone is how that works at all. Releasing the wake-word claim on
 * close would mean the wake word silently stops functioning the first time the
 * panel is dismissed -- a regression wearing a privacy fix as a disguise.
 *
 * The defect is that the interface disagreed with the system. An in-flight
 * answer kept speaking into a closed panel, the recorder kept its claim on the
 * shared stream, and the mic button kept its `active` class. That is the third
 * instance this release of "a control whose appearance disagrees with what it
 * measures", after `Online -- LocalAI` and `401 -> unreachable`, and this one
 * is about a microphone.
 *
 * So this suite enforces BOTH halves, and the second half is the one that will
 * matter in six months:
 *
 *   1. dismiss() tears down everything belonging to the turn.
 *   2. dismiss() does NOT stop the wake word detector or release its claim.
 *
 * Check 2 is a prohibition. It exists because the tempting "fix" for the
 * peer's finding -- stop all tracks on close -- passes every check in group 1
 * and breaks the product. A suite that only tested teardown would wave it
 * through.
 *
 * WHY SOURCE READING, AND WHY COMMENTS ARE STRIPPED FIRST
 *
 * There is no DOM here and no MediaStream. Everything below reads source. That
 * makes this suite vulnerable to the trap found while writing
 * tests/mic-constraints.js: a comment can satisfy the check that enforces the
 * code. This file is dense with prose about `wakeWordDetector` and
 * `getUserMedia`, so an unstripped search for those names would match my own
 * explanation of why they must not appear. The stripper has its own control.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const VC_PATH = path.join(ROOT, 'public', 'js', 'frost', 'VoiceController.js');
const FROST_PATH = path.join(ROOT, 'public', 'js', 'frost', 'Frost.js');

const vcRaw = fs.readFileSync(VC_PATH, 'utf8');
const frostRaw = fs.readFileSync(FROST_PATH, 'utf8');

/**
 * Blank out comment bodies while preserving newlines, so line numbers and
 * overall structure survive but prose can no longer satisfy a code check.
 */
function stripComments(src) {
  let out = '';
  let i = 0;
  let mode = 'code';
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; out += '  '; i += 2; continue; }
      if (c === '/' && n === '*') { mode = 'block'; out += '  '; i += 2; continue; }
      out += c; i += 1; continue;
    }
    if (mode === 'line') {
      if (c === '\n') { mode = 'code'; out += '\n'; i += 1; continue; }
      out += ' '; i += 1; continue;
    }
    if (c === '*' && n === '/') { mode = 'code'; out += '  '; i += 2; continue; }
    out += (c === '\n' ? '\n' : ' ');
    i += 1;
  }
  return out;
}

const vc = stripComments(vcRaw);
const frost = stripComments(frostRaw);

let failed = 0;
let checks = 0;
function check(name, ok) {
  checks += 1;
  if (ok) { console.log('  ok   ' + name); return; }
  failed += 1;
  console.error('  FAIL ' + name);
}

/**
 * Extract a method body by brace matching from its declaration.
 * Returns '' when the method is absent, so callers fail rather than pass on a
 * missing method -- an empty string satisfies no positive check.
 */
function methodBody(src, decl) {
  const start = src.indexOf(decl);
  if (start === -1) return '';
  const open = src.indexOf('{', start);
  if (open === -1) return '';
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return '';
}

console.log('\nvoice-dismiss-teardown\n');

// ---------------------------------------------------------------------------
// Group 0 -- controls. The instruments must be capable of failing.
// ---------------------------------------------------------------------------

console.log('controls');

// If stripComments were a no-op (`return src`) every check below would still
// pass exactly as it does now, reproducing the mic-constraints defect in a new
// file. This control is the only thing that notices.
//
// Note it counts NON-WHITESPACE characters, not length. The stripper blanks
// comment bodies to spaces so that line numbers survive, which means total
// length is unchanged by design. The first version of this control asserted a
// length reduction and failed against a working stripper -- a control written
// against the wrong property, which is the same mistake the peer made reading
// `animationName` to certify a `background-color` transition. It is recorded
// here rather than quietly corrected, because the shape recurs.
const dense = (s) => s.replace(/\s/g, '').length;
check('the comment stripper actually removes prose',
  dense(vcRaw) > dense(vc) + 3000 && dense(frostRaw) > dense(frost) + 2000);

// ...and does not damage code while doing it.
check('the stripper preserves code and line count',
  vc.includes('dismiss()') &&
  vc.split('\n').length === vcRaw.split('\n').length &&
  frost.split('\n').length === frostRaw.split('\n').length);

// A phrase that exists ONLY in prose must not survive. Without this, a
// stripper that removed block comments but not line comments would pass above.
check('CONTROL: a comment-only phrase does not survive stripping',
  vcRaw.includes('wake-word assistant') && !vc.includes('wake-word assistant'));

const dismiss = methodBody(vc, 'dismiss()');

// If methodBody silently returned the whole file, every containment check in
// group 1 would pass for the wrong reason.
check('CONTROL: the extracted body is a method, not the whole file',
  dismiss.length > 200 && dismiss.length < vc.length / 4);

// And it must be the right method: something only dismiss() does.
check('CONTROL: the extracted body is dismiss(), not a neighbour',
  dismiss.includes('_endConversation'));

// ---------------------------------------------------------------------------
// Group 1 -- the turn is actually torn down.
// ---------------------------------------------------------------------------

console.log('\nteardown');

check('dismiss() exists on VoiceController',
  /\n  dismiss\(\)\s*\{/.test(vc));

check('an in-flight recording is stopped',
  dismiss.includes('_stopRecorder()'));

// The peer's finding was about the microphone, but this is the one the owner
// would actually notice: closing the panel while Frost is mid-answer used to
// leave it talking to a closed window.
check('queued and in-flight speech is abandoned',
  dismiss.includes('_activeSpeech') && dismiss.includes('.stop()') &&
  dismiss.includes('currentAudio') && dismiss.includes('.pause()'));

check('the speaking state is cleared',
  /_setState\(\s*'isSpeaking'\s*,\s*false\s*\)/.test(dismiss));

check('the realtime session ends with the turn',
  dismiss.includes('endRealtimeSession()'));

check('the recorder claim on the shared stream is released',
  dismiss.includes('_cleanupRecording()'));

// _turnAcoustics is per-turn by definition. Leaving it set would mean the next
// turn could be logged with the previous turn's room measurement attached --
// a fabricated measurement, which is the exact class of defect this release
// exists to remove.
check('the per-turn acoustic record is cleared',
  dismiss.includes('_turnAcoustics = null'));

check('the state machine returns to waiting for the wake word',
  dismiss.includes('_endConversation()'));

// Ordering is load-bearing: the recorder's onstop fires asynchronously and
// re-arms the conversation. Stopping after _endConversation() would let it
// re-open the conversation that was just closed.
check('capture is stopped BEFORE the conversation is ended',
  dismiss.indexOf('_stopRecorder()') < dismiss.indexOf('_endConversation()'));

// ---------------------------------------------------------------------------
// Group 2 -- the prohibition. This is the half that protects the product.
// ---------------------------------------------------------------------------

console.log('\nprohibition: the wake word survives dismissal');

check('dismiss() does not stop the wake word detector',
  !/wakeWordDetector\s*\.\s*stop\s*\(/.test(dismiss));

check('dismiss() does not null the wake word detector',
  !/wakeWordDetector\s*=\s*null/.test(dismiss));

// The blunt "fix" for the peer's measurement. It would satisfy every teardown
// check above and silently break "Hey Frost" until the page is reloaded.
check('dismiss() does not stop the media tracks',
  !/getTracks\s*\(\s*\)/.test(dismiss) && !/\.stop\(\)\s*;\s*\}?\s*\)/.test(
    dismiss.replace(/_activeSpeech[\s\S]{0,80}?\.stop\(\)/g, '')));

check('dismiss() does not release the wake word consumer claim',
  !/release\(\s*WAKE/i.test(dismiss) && !dismiss.includes('wake-word'));

// stop() is the real teardown and must stay reachable and distinct -- muting
// is the honest way to close the microphone, and it goes through stop().
check('the full stop() path still exists and does stop the detector',
  methodBody(vc, '\n  stop()').includes('wakeWordDetector.stop()'));

check('dismiss() and stop() are different methods',
  dismiss !== methodBody(vc, '\n  stop()'));

// ---------------------------------------------------------------------------
// Group 3 -- the interface stops disagreeing with the system.
// ---------------------------------------------------------------------------

console.log('\nwiring and appearance');

const closeHandler = (() => {
  const marker = frost.indexOf("closeBtn.addEventListener('click'");
  if (marker === -1) return '';
  return frost.slice(marker, marker + 1400);
})();

check('CONTROL: a close handler was found in Frost.js',
  closeHandler.length > 200);

check('the close button calls dismiss()',
  closeHandler.includes('voiceController.dismiss()'));

// Capture phase matters: app.js's legacy handler is on the same element and
// this must run first, for the same reason the mic button handler does.
check('the close handler runs in the capture phase',
  /\}\s*,\s*true\s*\)/.test(closeHandler));

// The peer measured `frost-mic-btn active` on a closed panel. A mic button
// claiming to be active inside a dismissed interface is a control disagreeing
// with what it measures.
check('the mic button loses its active class on close',
  /micBtn\.classList\.remove\(\s*'active'\s*\)/.test(closeHandler));

check('the mic icon returns to its idle glyph',
  closeHandler.includes('micIcon.textContent'));

check('the status line returns to the honest idle text',
  closeHandler.includes('IDLE_STATUS_TEXT'));

check('the command centre request flag is dropped',
  closeHandler.includes('modes.setCommandCenterRequested(false)'));

// A throw inside teardown must not leave the user unable to close the panel.
check('teardown failure cannot block the visual close',
  closeHandler.includes('try {') && closeHandler.includes('catch'));

// There must be exactly one close handler in Frost.js. Two would mean the
// consolidation regressed and teardown is split across places that can drift.
check('there is exactly one close handler in Frost.js',
  frost.split("closeBtn.addEventListener('click'").length - 1 === 1);

console.log('\n' + checks + ' checks, ' + failed + ' failed\n');
process.exit(failed === 0 ? 0 : 1);
