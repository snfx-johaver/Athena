'use strict';

/**
 * Closing Frost must end the turn AND release the microphone -- without
 * throwing away the wake word's loaded models.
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
 * The same run proved something larger: `gum_before_any_click: 1`. The
 * microphone was acquired at page load, with no user gesture, and held for the
 * lifetime of the tab.
 *
 * A PREVIOUS VERSION OF THIS FILE ENFORCED THE OPPOSITE, AND WAS WRONG
 *
 * It argued that the microphone staying live was not the defect -- that Frost
 * is a wake-word assistant, the greeting says `Say "Hey Frost" to wake me`,
 * and releasing on close would break that. It made "dismiss() must NOT release
 * the wake-word claim" a prohibition and mutation-tested it.
 *
 * The owner decided the other way and his reason is better: the exposure
 * window was never a voice turn, it was the whole tab. That is how a Google
 * Home three metres away, and a sentence spoken at a browser tab nobody was
 * looking at, both reached the pipeline. The microphone's life is now the
 * command centre's life.
 *
 * This note stays because the inversion is the interesting part. A suite that
 * mutation-tests a prohibition proves the prohibition is enforced; it says
 * nothing about whether the prohibition is right. 15/15 caught, defending a
 * decision that was about to be reversed.
 *
 * WHAT THIS SUITE NOW ENFORCES
 *
 *   1. dismiss() tears down everything belonging to the turn.
 *   2. dismiss() releases the WAKE WORD claim -- the one that actually holds
 *      the device open between turns.
 *   3. dismiss() does NOT stop() the detector or null it. suspend(), not
 *      stop(): stopping discards three loaded ONNX sessions and makes every
 *      re-open pay a model compile on a page already criticised for a visible
 *      pop while assets load.
 *   4. The microphone is acquired when the panel OPENS, not at page load.
 *   5. Re-arming reports whether it actually worked, and nothing fabricates
 *      `running` or `isListening` from the fact that a call was made.
 *
 * Group 3 is the half that will matter in six months. The tempting "fix" for a
 * privacy finding -- stop every track on close -- passes groups 1 and 2 and
 * breaks the product on the next open.
 *
 * WHAT THIS SUITE CANNOT PROVE, AND WHY THAT MATTERS HERE
 *
 * A peer put this precisely while reviewing the verification protocol, not the
 * fix: `pause()` releases nothing, so a dismiss() that reached
 * `wakeWordDetector.pause()` would leave the track live, `gum_calls` at 1, and
 * the mic button inactive -- three green readings over a dead listener holding
 * an open microphone. Both intuitive instruments, track state and hub
 * refcount, are downstream of RESOURCE HOLDING, and that failure is in WORK
 * BEING DONE. Nothing that measures the microphone can measure the listener.
 *
 * The runtime consequence is that after a re-open the only honest proof the
 * wake word is alive is that `_chunkCount` is CLIMBING -- the worklet handler
 * returns early unless `running` is true, so a rising count proves delivery
 * and inference both. `running === true` is a boolean anyone can set. That
 * check belongs in a browser harness; this file asserts the source properties
 * that make it possible, and check 5 exists so the flag cannot be forged.
 *
 * WHY SOURCE READING, AND WHY COMMENTS ARE STRIPPED FIRST
 *
 * There is no DOM here and no MediaStream. Everything below reads source; icon
 * restoration also executes its extracted helper against a bounded SVG-path
 * fixture. That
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
const WWD_PATH = path.join(ROOT, 'public', 'js', 'frost', 'WakeWordDetector.js');

const vcRaw = fs.readFileSync(VC_PATH, 'utf8');
const frostRaw = fs.readFileSync(FROST_PATH, 'utf8');
const wwdRaw = fs.readFileSync(WWD_PATH, 'utf8');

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
const wwd = stripComments(wwdRaw);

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
  // Matches the call, not its argument list. Stop paths carry a reason label
  // now ('dismiss' here) so the turn corpus can say WHY a turn ended; the
  // assertion is that dismiss still stops the recorder, which is unchanged.
  /_stopRecorder\(/.test(dismiss));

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
//
// Compared by SEARCH POSITION, with both positions checked for -1 first.
// This was `dismiss.indexOf('_stopRecorder()') < dismiss.indexOf(...)`, and
// when the stop paths gained a reason label the literal stopped matching:
// indexOf returned -1, `-1 < n` is true, and the check went on passing while
// testing nothing at all. It would have passed with the call deleted outright.
// A position comparison is only meaningful once both positions are known to
// exist, so that is now asserted separately rather than assumed.
const stopAt = dismiss.search(/_stopRecorder\(/);
const endAt = dismiss.search(/_endConversation\(/);

check('CONTROL: both ordered calls were actually found in dismiss()',
  stopAt !== -1 && endAt !== -1,
  `_stopRecorder@${stopAt} _endConversation@${endAt}`);

check('capture is stopped BEFORE the conversation is ended',
  stopAt !== -1 && endAt !== -1 && stopAt < endAt);

// ---------------------------------------------------------------------------
// Group 2 -- the microphone is released BY MUTE, not by the panel.
//
// This group has now been inverted twice. It began as a prohibition, #75
// replaced it with the opposite, and the owner reversed #75 on 2026-09-15.
// The assertion below is deliberately not the one #75 shipped, and that is a
// policy change rather than a test being bent to fit a diff -- see the PR
// body and the reasoning kept in dismiss()'s own doc comment.
//
// Why it moved: #75 released the device on every close, so the wake word
// could never hear a second "Hey Frost" without a reload. The owner reported
// exactly that as "wake word doesnt work". A wake word and a closed
// microphone cannot both exist, so the protection moved to the mute button,
// which is now the ONLY path that closes the device.
// ---------------------------------------------------------------------------

console.log('\nrelease: the microphone ends with MUTE, not with the panel');

// The wake-word claim is the one that holds the device open between turns.
// The hub only stops the stream when the LAST consumer releases, so releasing
// the recorder claim alone leaves the track live -- which is precisely what
// the peer measured three seconds after close.
//
// Located by index rather than asserted by one regex, so that "the guard
// mentions muted" cannot pass on a missing call. An absent match read as a
// pass is the failure family this suite has hit four times.
const suspendAt = dismiss.indexOf('_suspendTriggerSources()');
check('CONTROL: the trigger suspend call was found in dismiss()',
  suspendAt !== -1);

const guardAt = suspendAt === -1 ? -1 : dismiss.lastIndexOf('if (', suspendAt);
check('CONTROL: an enclosing if was found before the suspend call',
  suspendAt !== -1 && guardAt !== -1);

const suspendGuard = (suspendAt === -1 || guardAt === -1)
  ? ''
  : dismiss.slice(guardAt, suspendAt);

// Case 1 -- muted. Mute is the last teardown path in the controller, so this
// is the branch that has to keep working or the device never closes at all.
check('dismiss() releases the wake word claim WHEN MUTED',
  /this\.muted/.test(suspendGuard));

// Case 2 -- unmuted. The claim must survive the close, or the next "Hey
// Frost" has no audio to be heard in. This is the assertion that replaces
// #75's, stated as its own case rather than as the absence of case 1.
check('dismiss() does NOT release it when unmuted -- the guard is conditional',
  suspendGuard.length > 0 && /if\s*\(\s*this\.muted\s*[&)]/.test(suspendGuard));

// The helper the call above delegates to must reach BOTH trigger sources.
//
// Without this, the indirection would be a way to LOSE the property the two
// cases above protect: dismiss() would still look correct while suspending
// only the detector, and in speech-then-confirm mode -- the default -- the
// detector is null, so a muted dismiss would release nothing at all and the
// microphone would stay open for the life of the tab.
const suspendHelper = methodBody(vc, '\n  _suspendTriggerSources()');
check('CONTROL: _suspendTriggerSources() was found and has a body',
  suspendHelper.length > 0);
check('_suspendTriggerSources() suspends the wake word detector',
  /wakeWordDetector\.suspend\(\)/.test(suspendHelper));
check('_suspendTriggerSources() suspends the pre-listener',
  /preListener\.suspend\(\)/.test(suspendHelper));

check('suspend() exists on WakeWordDetector and releases the hub claim',
  methodBody(wwd, '\n  suspend()').includes('release(AUDIO_CONSUMER_ID)'));

const suspendBody = methodBody(wwd, '\n  suspend()');

// A suspend() that keeps the worklet would keep the graph alive on a context
// whose stream has gone.
check('suspend() tears the audio graph down',
  /workletNode\s*=\s*null/.test(suspendBody));

// Without the flag, resume()'s guard never fires and resumeFromSuspend()
// returns early reporting the stale `running` -- the detector would look
// resumable forever and never re-attach.
check('suspend() records that it suspended',
  /this\.suspended\s*=\s*true/.test(suspendBody));

// A full teardown is not a suspension. `stop()` discards the ONNX sessions, so
// after it the detector is empty rather than suspended -- and if `suspended`
// survives, `resume()` refuses at its guard forever. The object would sit
// re-initialised, models loaded, and permanently deaf, with nothing reporting
// an error because `isListening` correctly derives from `running`.
//
// This is the same defect class the guard was added to prevent, wearing the
// guard itself. Not hypothetical: suspend -> stop -> initialize -> resume is a
// reachable order, and it was live until a peer asked why the brace on the
// first line of stop() was formatted oddly.
const stopBody = methodBody(wwd, '\n  stop()');
check('CONTROL: stop() was located and is a real teardown',
  stopBody.length > 200 && /this\.modelsLoaded\s*=\s*false/.test(stopBody));

check('stop() clears suspended -- a teardown leaves the object empty, not suspended',
  /this\.suspended\s*=\s*false/.test(stopBody),
  'without it, resume() refuses forever after a stop()');

// ---------------------------------------------------------------------------
// Group 3 -- the prohibitions that still hold.
//
// The tempting fix for a privacy finding is to stop everything. It passes
// groups 1 and 2 and breaks the product on the next open.
// ---------------------------------------------------------------------------

console.log('\nprohibition: re-opening must not pay a model load');

check('dismiss() does not stop the wake word detector',
  !/wakeWordDetector\s*\.\s*stop\s*\(/.test(dismiss));

check('dismiss() does not null the wake word detector',
  !/wakeWordDetector\s*=\s*null/.test(dismiss));

// The three ONNX sessions are the expensive part. suspend() must keep them or
// every re-open recompiles them on a page already criticised for a visible pop
// while assets load.
check('suspend() keeps the loaded models',
  !/modelsLoaded\s*=\s*false/.test(suspendBody) &&
  !/melspecSession\s*=\s*null/.test(suspendBody) &&
  !/frostSession\s*=\s*null/.test(suspendBody));

// ...and stop() must still discard them, or suspend/stop have collapsed into
// the same method and the distinction this group defends is fictional.
check('CONTROL: stop() DOES discard the models, so the two differ',
  /modelsLoaded\s*=\s*false/.test(methodBody(wwd, '\n  stop()')));

// dismiss() must not reach for the tracks directly. The hub owns the device;
// a caller that stops tracks behind its back leaves the refcount lying.
check('dismiss() does not stop the media tracks directly',
  !/getTracks\s*\(\s*\)/.test(dismiss));

// stop() is the real teardown and must stay reachable and distinct -- muting
// is the honest way to close the microphone, and it goes through stop().
check('the full stop() path still exists and does stop the detector',
  methodBody(vc, '\n  stop()').includes('wakeWordDetector.stop()'));

check('dismiss() and stop() are different methods',
  dismiss !== methodBody(vc, '\n  stop()'));

// ---------------------------------------------------------------------------
// Group 4 -- acquisition follows the panel, and nothing fabricates liveness.
// ---------------------------------------------------------------------------

console.log('\nlifecycle: acquire on open, and no forged flags');

const closeHandler = (() => {
  const marker = frost.indexOf("closeBtn.addEventListener('click'");
  if (marker === -1) return '';
  return frost.slice(marker, marker + 1400);
})();

check('CONTROL: a close handler was found in Frost.js',
  closeHandler.length > 200);

// The finding underneath all of this: `gum_before_any_click: 1`. An unmuted
// preference used to mean startVoice() ran at page load.
//
// It arms at page load again now, by the owner's reversal -- but through
// armVoiceAtLoad(), which resolves the permission first and only proceeds on
// an already-granted device. So the prohibition still holds in the form that
// matters: startVoice() must never be reached unconditionally, because its
// 'prompt' branch deliberately claims the device to raise the dialog.
check('startVoice() is not called unconditionally at module init',
  !/\n\s*await startVoice\(\);/.test(frost));

check('the panel open transition arms the microphone',
  /armVoice\(\)/.test(frost) &&
  /MutationObserver/.test(frost));

const armBody = methodBody(frost, 'async function armVoice()');
check('CONTROL: armVoice() was found',
  armBody.length > 60);

check('arming respects mute',
  /voiceController\.muted/.test(armBody));

// Closing no longer disarms, because closing no longer releases anything for
// an unmuted user. What replaced it re-reads the detector instead of asserting
// an intention: a muted dismiss really does suspend and must leave the flag
// false, while an unmuted one must leave it true or the next open would
// "re-arm" a detector that never stopped.
check('closing re-reads the armed flag from the detector',
  closeHandler.includes('syncVoiceArmed()'));

const syncBody = methodBody(frost, 'function syncVoiceArmed()');
check('CONTROL: syncVoiceArmed() was found',
  syncBody.length > 40);

check('the armed flag is derived from the detector, not assumed',
  /\.suspended/.test(syncBody));

// resumeFromSuspend() must report what happened. Returning `true` because the
// call completed is the boolean-anyone-can-set failure: _attachWorklet returns
// early without arming when the page is not a secure context.
const resumeBody = methodBody(wwd, '\n  async resumeFromSuspend()');
check('CONTROL: resumeFromSuspend() was found',
  resumeBody.length > 200);

check('resumeFromSuspend() reports the real state, not the call',
  /return\s+this\.running\s*===\s*true/.test(resumeBody) &&
  !/this\.running\s*=\s*true/.test(resumeBody));

// resume() must refuse on a suspended detector. Without this, dismiss()'s own
// _endConversation() -> resumeListening() -> resume() sets running = true on a
// detector with no worklet and no claim: listening indicator over a released
// microphone.
check('resume() refuses while suspended',
  /if\s*\(\s*this\.suspended\s*\)\s*return/.test(methodBody(wwd, '\n  resume()')));

check('resumeListening() derives isListening from the detector, not the call',
  /_setState\(\s*'isListening'\s*,\s*this\.wakeWordDetector\.running\s*===\s*true\s*\)/
    .test(methodBody(vc, '\n  async resumeListening()')));

// ---------------------------------------------------------------------------
// Group 5 -- the interface stops disagreeing with the system.
// ---------------------------------------------------------------------------

console.log('\nwiring and appearance');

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

const iconBody = methodBody(frost, 'function setMicIcon(');
check('CONTROL: the microphone icon helper was found', iconBody.length > 100);
const glyph = {
  dataset: {},
  value: 'fixture-microphone',
  getAttribute() { return this.value; },
  setAttribute(name, value) { this.value = value; },
};
const setIcon = new Function('icon', 'recording', iconBody);
const icon = { querySelector: () => glyph };
setIcon(icon, true);
check('CONTROL: active voice changes the SVG glyph', glyph.value !== 'fixture-microphone');
setIcon(icon, false);
check('the mic icon returns to its idle glyph on close',
  closeHandler.includes('setMicIcon(micIcon, false)') && glyph.value === 'fixture-microphone');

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
