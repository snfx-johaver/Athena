'use strict';

/**
 * When the microphone is unavailable, the user must be told -- and must stop
 * being instructed to use it.
 *
 * WHY THIS SUITE EXISTS
 *
 * A peer session ran the denied-permission arm against production 5.4.1
 * (labelled simulation: getUserMedia rejecting NotAllowedError plus
 * permissions.query returning 'denied', injected before any page script, with
 * both conditions asserted as live controls). The good news first:
 *
 *     at page load        gumAttempts 0
 *     after opening panel gumAttempts 1   (the only stack was the probe itself)
 *                         det_exists      false
 *                         vc.isListening  false
 *                         data-state      idle
 *
 * Nothing claimed to be listening. The `running = true` over a missing worklet
 * -- fixed in three places earlier in this release -- does not manifest here.
 *
 * Then they clicked the microphone button:
 *
 *     mic button class   unchanged
 *     data-state         idle       unchanged
 *     isRecording        false
 *     message area       unchanged
 *
 * Nothing. No error, no toast, no flicker. Meanwhile the console held three
 * messages, all correct:
 *
 *     [ERROR]   [Frost] Mic error: NotAllowedError Permission denied
 *     [WARNING] [Frost] Mic access denied - check browser permissions.
 *     [WARNING] [Frost] Wake word unavailable: Permission denied
 *
 * The second one is precisely the sentence the user needs. It exists, it is
 * accurate, it is well phrased, and it was routed to console.warn.
 *
 * THE SHAPE, AND WHY IT IS THE WORST ONE
 *
 * Every other defect this release was a surface CLAIMING MORE THAN WAS
 * MEASURED -- `Online - LocalAI` over an unprobed service, `unreachable` on a
 * 401, `running = true` over no worklet. This is the mirror image: measured
 * correctly, diagnosed correctly, worded correctly, and delivered to the one
 * audience that is not the user.
 *
 * It is arguably worse than the fabrications, for a reason specific to this
 * product. A wrong label can be doubted. But here the user is handed an
 * INSTRUCTION -- 'Say "Hey Frost" to wake me' -- for a capability the runtime
 * has already determined is unavailable, in the same tick, in the same
 * component. They will say it, nothing will happen, and they will conclude
 * Frost is unreliable. That is the exact complaint this release cycle exists to
 * remove, and the app was manufacturing it while holding the correct
 * explanation in its hand.
 *
 * The severity rule this release runs on -- a false pass is worse than a false
 * fail, because only one announces itself -- has a sibling, and this is it:
 * A CORRECT DIAGNOSIS DELIVERED TO THE WRONG AUDIENCE IS INDISTINGUISHABLE
 * FROM NO DIAGNOSIS AT ALL.
 *
 * WHY IT RENDERED NOWHERE, MECHANICALLY
 *
 * `onError` was not silent. It wrote to `statusEl`, which is captured once as
 * `panel.querySelector('.frost-header-status')` -- the CLASSIC panel's header
 * line. In command-centre mode the surface renders its own condensed header
 * (`Idle / MIC idle / REALTIME off`) and that node is not visible. The error
 * reached the DOM every time and was seen by nobody.
 *
 * That is its own small lesson: writing to a node is not displaying to a user,
 * and a handler that assigns textContent looks correct in every code review.
 *
 * WHAT IS ENFORCED
 *
 *   1. onError routes to the MESSAGE AREA, the surface with the most evidence
 *      of actually rendering.
 *   2. The greeting's wake-word promise is retractable, and is retracted on a
 *      microphone or permission error.
 *   3. The promise is targeted BY ATTRIBUTE, never by matching its wording.
 *   4. No new data-state was invented for this.
 *
 * WHAT IS DELIBERATELY NOT ENFORCED
 *
 * That the message is worded a particular way. The wording comes from
 * VoiceController and is already good; pinning the string here would make this
 * suite fail on an improvement.
 */

const fs = require('fs');
const path = require('path');

const FROST_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js');
const APP_PATH = path.join(__dirname, '..', 'public', 'js', 'app.js');
const INDEX_PATH = path.join(__dirname, '..', 'public', 'index.html');
const VC_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');

const frostRaw = fs.readFileSync(FROST_PATH, 'utf8');
const appRaw = fs.readFileSync(APP_PATH, 'utf8');
const vcRaw = fs.readFileSync(VC_PATH, 'utf8');

/**
 * Blank out comment bodies while preserving newlines, so line numbers and
 * overall structure survive but prose can no longer satisfy a code check.
 *
 * This is load-bearing here beyond the usual reason: the fix this suite guards
 * is documented in comments that quote the very strings being asserted on.
 * Without stripping, every check below would pass on the explanation alone.
 */
function stripComments(src) {
  let out = '';
  let mode = 'code';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; i += 2; out += '  '; continue; }
      if (c === '/' && n === '*') { mode = 'block'; i += 2; out += '  '; continue; }
      out += c;
      i += 1;
      continue;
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

const frost = stripComments(frostRaw);
const app = stripComments(appRaw);
const vc = stripComments(vcRaw);

let failed = 0;
let checks = 0;
function check(name, ok) {
  checks += 1;
  if (ok) { console.log('  ok   ' + name); return; }
  failed += 1;
  console.error('  FAIL ' + name);
}

/**
 * Extract a handler body by brace matching from its declaration.
 * Returns '' when absent, so callers fail rather than pass on a missing
 * handler -- an empty string satisfies no positive check.
 */
function bodyAfter(src, decl) {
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

console.log('\nmic-denied-surfaces\n');

// ---------------------------------------------------------------------------
// CONTROLS
//
// Paired must-exist / must-not-exist. All-zeros across BOTH simultaneously is
// the fingerprint of a dead instrument, not a finding: a real absence moves
// exactly one of them. A must-exist control alone is defeated by a read that
// skims; the pair diagnoses it.
// ---------------------------------------------------------------------------

check('CONTROL: comment stripping is active (prose gone from stripped Frost.js)',
  frostRaw.includes('indistinguishable from no diagnosis') &&
  !frost.includes('indistinguishable from no diagnosis'));

check('CONTROL: stripping preserved structure (line count identical)',
  frostRaw.split('\n').length === frost.split('\n').length);

check('CONTROL: must-exist anchor found in Frost.js',
  frost.includes('onError'));

check('CONTROL: must-NOT-exist anchor absent from Frost.js',
  !frost.includes('onErrrorRoutingNotAThing'));

check('CONTROL: must-exist anchor found in app.js',
  app.includes('frost-messages'));

check('CONTROL: must-NOT-exist anchor absent from app.js',
  !app.includes('frost-messages-not-a-real-class'));

const onError = bodyAfter(frost, 'onError:');
check('CONTROL: onError handler body was located and is non-trivial',
  onError.length > 40);

// ---------------------------------------------------------------------------
// 1. The route
// ---------------------------------------------------------------------------

check('onError appends the diagnosis to the message area',
  /appendMessageToChat\(\s*panel\s*,/.test(onError));

// The header write is not removed -- it is now a CLAIM. This check exists so a
// future edit that "cleans up" the duplicate does not silently reintroduce the
// single-surface failure by deleting the wrong one of the two.
//
// This check previously read `onError.includes('statusEl')` and FAILED when the
// ownership fix landed, because onError no longer names statusEl -- it calls
// setStatus. That is lesson 38 (an expected value is evidence with a shelf
// life) reproduced inside the suite guarding the fix, about one hour after
// writing it down. The expected value is now derived from the mechanism rather
// than from the identifier the old mechanism happened to use.
check('onError still writes the header status as well',
  /setStatus\('⚠️/.test(onError));

check('the append is not conditional on the error kind',
  onError.indexOf('appendMessageToChat') < onError.indexOf('retractWakeWordPromise'));

// ---------------------------------------------------------------------------
// 2. The retraction
// ---------------------------------------------------------------------------

check('retractWakeWordPromise is defined in Frost.js',
  /function\s+retractWakeWordPromise\s*\(/.test(frost));

check('onError retracts the wake-word promise',
  onError.includes('retractWakeWordPromise(panel)'));

check('retraction is gated on a microphone/permission error',
  /\/mic\|microphone\|permission\/i\.test\(msg\)/.test(onError));

const retract = bodyAfter(frost, 'function retractWakeWordPromise');
check('CONTROL: retractWakeWordPromise body was located',
  retract.length > 20);

check('retraction removes the node rather than blanking it',
  retract.includes('.remove()'));

check('retraction is null-safe (mic can be denied before the panel is built)',
  /if\s*\(\s*promise\s*\)/.test(retract));

// ---------------------------------------------------------------------------
// 3. Targeting by attribute, not by wording
//
// A grep for a sentence is a false negative with no symptom the moment anyone
// rewords it: the search looks perfectly healthy and returns nothing. The
// attribute is authored in the same markup as the sentence, so the two move
// together or the miss shows up in a diff.
// ---------------------------------------------------------------------------

check('the greeting markup carries the wake-promise attribute',
  app.includes('data-frost-wake-promise'));

check('the greeting markup carries a greeting attribute',
  app.includes('data-frost-greeting'));

check('retraction targets the attribute',
  retract.includes('[data-frost-wake-promise]'));

check('retraction does NOT match on the sentence wording',
  !retract.includes('Hey Frost'));

// The attribute must actually wrap the wake-word clause. An attribute on the
// wrong node removes the wrong text -- or nothing -- and every check above
// still passes.
//
// The configurable greeting and wake promise now span separate source lines.
const greetingStart = app.indexOf('data-frost-greeting');
const greetingEnd = app.indexOf('<div class="frost-panel-bottom">', greetingStart);
const greetingMarkup = greetingStart !== -1 && greetingEnd > greetingStart
  ? app.slice(greetingStart, greetingEnd) : '';

check('CONTROL: the configurable greeting and wake promise are present',
  greetingMarkup.includes('data-site-greeting') && greetingMarkup.includes('data-frost-wake-promise'));

check('the attribute wraps the wake-word clause specifically',
  /<span data-frost-wake-promise>[^<]*<strong>"' \+ wakePhraseMarkup \+ '"<\/strong>[^<]*<\/span>/.test(greetingMarkup));

check('retraction preserves the separate configurable greeting',
  /<span data-site-greeting>[\s\S]*?<\/span>' \+ \(wakePhraseMarkup\s*\? '<span data-frost-wake-promise>/.test(greetingMarkup));

check('the panel still offers a typed path after retraction',
  /<textarea class="frost-input"[^>]*aria-label="Message to Frost"/.test(app));

// ---------------------------------------------------------------------------
// 4. No new state
//
// Five styled states are already unreachable by any code path. A sixth, added
// for an error surface that has a working home in the message area, would make
// the stylesheet less honest rather than more.
// ---------------------------------------------------------------------------

check('no new data-state was introduced for the denied path',
  !/setAttribute\(\s*'data-state'\s*,\s*'denied'/.test(frost) &&
  !/setAttribute\(\s*'data-state'\s*,\s*'unavailable'/.test(frost));

// ---------------------------------------------------------------------------
// 4b. The status label has an owner
//
// A peer measured the denied click with a MutationObserver reading each
// record's OWN addedNodes/removedNodes, and caught six writes to one element
// inside a single millisecond:
//
//   Local models -> "Listening..." -> "Waiting for Frost..." -> "Listening..."
//   -> "Mic access denied..." -> Local models
//
// The error lived under a millisecond. My stated cause -- "the classic header
// is not shown in command-centre mode" -- was WRONG, and the cause determines
// the fix. They measured offsetParent !== null and display: block. It is a
// LIFETIME problem, not a visibility one, and moving an overwritten message
// only changes which element overwrites it.
//
// Hence ownership: a write may CLAIM the label, and routine status writes
// decline to overwrite an unexpired claim.
// ---------------------------------------------------------------------------

check('setStatus exists',
  /function\s+setStatus\s*\(/.test(frost));

const setStatusBody = bodyAfter(frost, 'function setStatus');
check('CONTROL: setStatus body was located',
  setStatusBody.length > 80);

check('setStatus refuses to overwrite an unexpired claim',
  /Date\.now\(\)\s*<\s*statusClaimUntil\)\s*return/.test(setStatusBody));

check('the error write claims the label',
  /setStatus\('⚠️ ' \+ msg,\s*5000\)/.test(frost));

// The dead 5s timeout the peer found -- it rewrote 'Local models' over
// 'Local models' at +5503ms because the state handler had already reset it.
check('the old unconditional restore timeout is gone',
  !/setTimeout\(\(\) => \{ statusEl\.textContent = IDLE_STATUS_TEXT; \}, 5000\)/.test(frost));

check('the release is conditional on the claim not having been extended',
  /Date\.now\(\)\s*>=\s*statusClaimUntil/.test(setStatusBody));

// Every writer must go through the owner. One direct write is a bypass, and it
// will be the one that destroys an error message.
const rawWrites = (frost.match(/statusEl\.textContent\s*=/g) || []).length;
const insideHelper = (setStatusBody.match(/statusEl\.textContent\s*=/g) || []).length;
check('CONTROL: setStatus does assign the label itself',
  insideHelper >= 2);
check('every statusEl write goes through setStatus',
  rawWrites === insideHelper);

// ---------------------------------------------------------------------------
// 4c. The message-area route does NOT inherit that race
//
// The peer's warning was that any surface written by both the error path and
// onStateChange inherits the clobber. Correct in general -- and it does not
// apply here, for a reason worth stating precisely: the race comes from SHARED
// OWNERSHIP OF ONE MUTABLE ELEMENT, not from being a surface. appendMessageToChat
// creates a new node owned by the message that created it; nothing in the
// codebase removes children from .frost-messages.
//
// Asserted rather than assumed, because "nothing removes it" is exactly the
// kind of claim that silently stops being true.
// ---------------------------------------------------------------------------

const appendBody = bodyAfter(frost, 'function appendMessageToChat');
check('CONTROL: appendMessageToChat body was located',
  appendBody.length > 60);

check('the message route appends a node rather than overwriting one',
  appendBody.includes('createElement') && appendBody.includes('appendChild'));

check('the message route does not assign textContent on a shared element',
  !/messagesEl\.textContent\s*=/.test(appendBody) &&
  !/messagesEl\.innerHTML\s*=/.test(appendBody));

check('nothing clears or replaces the message list wholesale',
  !/messagesEl\.innerHTML\s*=/.test(frost) &&
  !/frost-messages'\)\.innerHTML\s*=/.test(frost));

check('nothing removes children from the message list',
  !/messagesEl\.removeChild/.test(frost) &&
  !/messagesEl\.replaceChildren/.test(frost));

// ---------------------------------------------------------------------------
// 5. The Mic meter -- the primary fix
//
// A peer's first report said the denied path produced no visible change at all
// and recommended routing the console sentence to the message area. They then
// re-measured the WHOLE document instead of three surfaces and corrected
// themselves: text changed with node_delta 0, meaning an existing element
// updated. It was `.frost-cc-meter-v` for Mic, and it read `idle`.
//
// Their correction made the fix SMALLER. The surface already exists, already
// renders, and was observed updating in direct response to this exact click --
// with a control proving it does not merely rotate on a timer (8 samples over
// 14s with no click: "LOCAL MODELS" every time). What was needed was not a new
// surface but the correct value in the one that already reports it.
// ---------------------------------------------------------------------------

check('the Mic meter no longer derives its value inline from isRecording',
  !/micMeter\.set\([^)]*isRecording/.test(frost));

check('the Mic meter value comes from a named function',
  frost.includes('surfaceEls.micMeter.set(micMeterValue(state))'));

const micVal = bodyAfter(frost, 'function micMeterValue');
check('CONTROL: micMeterValue body was located',
  micVal.length > 40);

check('micMeterValue reports denied',
  micVal.includes("=== 'denied'") && micVal.includes("return 'denied'"));

check('micMeterValue distinguishes unavailable from denied',
  micVal.includes("return 'unavailable'"));

// Ordering is the whole defect. Checking isRecording first would let a denied
// microphone report `idle` again, and every other check here would still pass.
const iDenied = micVal.indexOf("'denied'");
const iRecording = micVal.indexOf('isRecording');
check('CONTROL: both availability and activity branches are present',
  iDenied !== -1 && iRecording !== -1);
check('availability is checked BEFORE activity',
  iDenied !== -1 && iRecording !== -1 && iDenied < iRecording);

check('micMeterValue is null-safe',
  /state\s*\|\|\s*\{\}/.test(micVal));

// ---------------------------------------------------------------------------
// 6. The source of truth behind the meter
// ---------------------------------------------------------------------------

check('VoiceController declares micPermission',
  /this\.micPermission\s*=\s*'unknown'/.test(vc));

check('micPermission is NOT optimistically initialised to granted',
  !/this\.micPermission\s*=\s*'granted'\s*;[\s\S]{0,80}constructor/.test(vc) &&
  /this\.micPermission\s*=\s*'unknown'/.test(vc));

// The broadcast literal moved out of `_setState` when the batch writer
// `_setStates` was added: both delegate to one `_emitState`. Anchoring on
// `_setState`'s own body would report that removal, and this file already
// records the rule for that (see the comment above the recorder-catch control):
// A CHECK THAT MATCHES AN IMPLEMENTATION DETAIL CANNOT TELL CONSOLIDATION FROM
// REMOVAL. So follow the delegation to wherever the snapshot is actually built,
// and assert the key is in THAT.
const singleSetBody = bodyAfter(vc, '_setState(key, value)');
const broadcastBody = /this\._emitState\(\)/.test(singleSetBody)
  ? bodyAfter(vc, '_emitState() {')
  : singleSetBody;

check('CONTROL: the single-field setter\'s broadcast body was located',
  broadcastBody.length > 50);
check('CONTROL: the broadcast body is a snapshot literal, not the delegation stub',
  /onStateChange/.test(broadcastBody) || /:\s*this\./.test(broadcastBody));

check('micPermission is broadcast by _setState',
  broadcastBody.includes('micPermission: this.micPermission'));

// Permission is a device fact, not a turn fact. Clearing it at the end of a
// turn would restore the false-healthy `idle` one turn after the meter was
// finally correct.
const resetBody = bodyAfter(vc, '_resetState()');
check('CONTROL: _resetState body was located',
  resetBody.includes('isRecording = false'));
check('_resetState does NOT clear micPermission',
  !/this\.micPermission\s*=/.test(resetBody));
check('_resetState still forwards micPermission in its broadcast',
  resetBody.includes('micPermission: this.micPermission'));

check('a successful acquisition records granted',
  /this\._setState\('micPermission',\s*'granted'\)/.test(vc));

// Only a permission error may be labelled a permission problem. A busy or
// missing device sent to the same label would point the user at a settings
// page that is already correct.
check('denied is gated on NotAllowedError/SecurityError',
  /NotAllowedError'\s*\|\|\s*err\.name === 'SecurityError'/.test(vc));

// ---------------------------------------------------------------------------
// 6. The early-denial record
//
// A peer measured 16.5 seconds with the panel open under denial and gum_calls
// pinned at 0. startVoice() reads permissions.query, matches neither 'granted'
// nor 'prompt', and returns false -- correctly declining to make a call it
// knows will fail. Every writer of micPermission lived inside a catch, so
// successfully AVOIDING the failure also avoided recording it, and the Mic
// meter stayed blank until the user clicked the button that cannot work.
//
// AN ERROR-DERIVED SIGNAL IS UNAVAILABLE PRECISELY WHEN THE ERROR IS
// SUCCESSFULLY AVOIDED.
// ---------------------------------------------------------------------------

const startVoiceBody = bodyAfter(frost, 'async function startVoice');
check('CONTROL: startVoice body was located',
  startVoiceBody.length > 200);

// Both of these slice the BRANCH BODY rather than matching within a character
// window of the condition. The first draft used `{0,400}` and failed against
// correct code: stripComments replaces comments with spaces to preserve
// offsets, so the fifteen lines of prose explaining this fix sat between the
// condition and the call and pushed them apart. A proximity assertion is
// defeated by documenting the thing it asserts -- measure "in the same block",
// never "within N characters".
const deniedBranch = bodyAfter(startVoiceBody, "if (permState === 'denied')");
check('CONTROL: the denied branch was located',
  deniedBranch.length > 20);

check('the denied fall-through records the refusal',
  deniedBranch.includes("noteMicPermission('denied')"));

check('recording the refusal did not change the control flow',
  /return false;\s*\}$/.test(deniedBranch.trim()));

// hub.acquire() can throw before initialize() is reached, and initialize()'s
// own catch was the only thing recording permission on that path.
const probeCatch = bodyAfter(startVoiceBody, 'catch (e)');
check('CONTROL: the probe catch was located',
  probeCatch.length > 20);

check('the permission-probe catch records the failure too',
  probeCatch.includes('noteMicFailure(e)'));

check('the probe catch classifies rather than assuming denial',
  probeCatch.includes('noteMicFailure(e)') &&
  !probeCatch.includes("noteMicPermission('denied')"));

// --- the classifier, executed rather than grepped ---------------------------

const classifierBody = bodyAfter(vc, 'export function micPermissionFromError');
check('CONTROL: the classifier body was located',
  classifierBody.length > 40);

// Compiled defensively. A syntactically invalid body would otherwise throw out
// of the suite and take the twenty checks after it with it -- one broken check
// silently reducing coverage rather than reporting.
//
// The guard used to cover compilation only, which is where it had failed
// before. Splitting the classifier in two relocated the crash to CALL time:
// micPermissionFromError now delegates to micPermissionFromDeviceError, which
// compiles fine in isolation and throws ReferenceError on invocation, taking
// the rest of the suite with it exactly as before. Hardening the step that
// failed last time is not the same as hardening every step that can fail, so
// the dependency is now in scope and the call itself is guarded too.
const deviceClassifierBody = bodyAfter(vc, 'export function micPermissionFromDeviceError');
check('CONTROL: the declining classifier body was located',
  deviceClassifierBody.length > 40);

let classify = null;
try {
  classify = new Function('err',
    'function micPermissionFromDeviceError(err) {' + deviceClassifierBody + '}\n' +
    classifierBody);
} catch {
  classify = null;
}
check('CONTROL: the classifier compiles',
  typeof classify === 'function');

const classifies = (err, expected) => {
  if (classify === null) return false;
  try {
    return classify(err) === expected;
  } catch {
    return false;
  }
};

check('BEHAVIOUR: NotAllowedError is denied',
  classifies({ name: 'NotAllowedError' }, 'denied'));
check('BEHAVIOUR: SecurityError is denied',
  classifies({ name: 'SecurityError' }, 'denied'));
check('BEHAVIOUR: a busy device is unavailable, not denied',
  classifies({ name: 'NotReadableError' }, 'unavailable'));
check('BEHAVIOUR: a missing device is unavailable, not denied',
  classifies({ name: 'NotFoundError' }, 'unavailable'));
check('BEHAVIOUR: a missing error object does not crash or claim denial',
  classifies(undefined, 'unavailable'));

// --- the control the fix has to earn ----------------------------------------
//
// Closing the early-denial blind spot is only worth anything if the path that
// DOES reach the device still reports. Otherwise the blind spot has moved
// rather than closed. This replaces a check that counted
// _setState('micPermission', 'denied') occurrences and went red when the
// classification moved into a shared helper -- it was counting an
// implementation detail, so it could not tell a refactor from a regression.

const recorderCatch = vc.slice(vc.indexOf("console.error('[Frost] Mic error:'"));
check('CONTROL: the recorder catch was located',
  recorderCatch.length > 100 && recorderCatch.length < vc.length);

check('CONTROL: the unguarded path still records permission',
  /_setState\('micPermission',\s*micPermissionFromError\(err\)\)/.test(recorderCatch));

// Asserted as behaviour, not as a literal.
//
// This check used to be /_setState\('micPermission', 'denied'\)/ and it went red
// against correct code the moment the catch started computing the value instead
// of hard-coding it. That is the peer's rule: A CHECK THAT MATCHES AN
// IMPLEMENTATION DETAIL CANNOT TELL CONSOLIDATION FROM REMOVAL. The property
// worth protecting is that a denial on the wake-word path still reaches
// micPermission -- which is the catch recording a classifier result, plus the
// classifier mapping NotAllowedError to 'denied'. Both are asserted below.
check('CONTROL: the wake-word catch still records denial',
  /_setState\('micPermission',\s*permission\)/.test(vc) &&
  /micPermissionFromDeviceError\(err\)/.test(vc));

check('every record of denial resolves to the same three values',
  !/micPermission',\s*'(?!denied|unavailable|granted|unknown)/.test(vc));

// One classifier, one definition. Two callers that disagree about what
// NotAllowedError means is the drift this consolidation exists to prevent.
check('the classifier is defined exactly once',
  (vc.match(/function micPermissionFromError/g) || []).length === 1);

check('the inline classification is gone from the recorder catch',
  !/err\.name === 'NotAllowedError'[\s\S]{0,120}_setState/.test(recorderCatch));

// noteMicPermission must not re-broadcast an unchanged value: the wake-word arm
// and the recorder can both conclude 'denied' in the same turn.
const noteBody = bodyAfter(vc, 'noteMicPermission(value)');
check('CONTROL: noteMicPermission body was located',
  noteBody.length > 30);
check('an unchanged permission does not re-broadcast',
  /this\.micPermission === value\)\s*return/.test(noteBody));

// The dedupe guard above and the eager surface build are coupled, and the
// coupling is invisible from either site.
//
// A derived surface only ever shows what a broadcast tells it. The denial
// broadcast fires once, on panel open; the guard then suppresses every repeat.
// So if the surface were built lazily -- on first open, say -- the broadcast
// could precede its existence, and the guard would make that loss PERMANENT:
// a blank meter under denial, which is the exact defect this section fixes,
// reintroduced by a change that looks like an unrelated performance tweak.
//
// Lazy-building this surface is on my own improvement list, which is precisely
// why this is asserted rather than trusted.
const surfaceBuildLine = frostRaw
  .split('\n')
  .findIndex(l => /const surfaceEls = buildCommandCenterSurface\(\)/.test(l));
check('CONTROL: the surface build site was located',
  surfaceBuildLine > 0);

const buildStmt = frostRaw.split('\n')[surfaceBuildLine] || '';
check('the command-centre surface is built eagerly, not on panel open',
  /^\s{0,4}const surfaceEls = buildCommandCenterSurface\(\);\s*$/.test(buildStmt));

// ---------------------------------------------------------------------------
// 7. The state-machine lookup, and the guarantee that used to live in HTML
//
// A peer traced this class one file further out. reportVoiceState() was gated
// on a `const stateFromFlags` captured on the line after an await on a network
// fetch. If window.FrostStateMachine were absent at that instant it was null
// FOREVER: every broadcast returned silently, no error, no symptom. With the
// dedupe guard above, one dropped denial broadcast is permanent.
//
// It was safe only because index.html loads FrostState.js as a CLASSIC,
// parser-blocking script while Frost.js is a module and therefore deferred.
// The guarantee for a guard in one file was enforced by an attribute in
// another -- and adding type="module" to that tag would read as tidying.
// ---------------------------------------------------------------------------

check('the state-machine lookup is resolved per call, not snapshotted',
  /const resolveStateFromFlags = \(\) =>/.test(frost) &&
  !/const stateFromFlags = \(typeof window/.test(frost));

const reportBody = bodyAfter(frost, 'function reportVoiceState');
check('CONTROL: reportVoiceState body was located',
  reportBody.length > 100);

check('reportVoiceState resolves the lookup at call time',
  reportBody.includes('resolveStateFromFlags()'));

// The guard's scope used to be wider than its reason: a missing state machine
// blanked the Mic meter, which does not use it.
check('a missing state machine no longer aborts the whole report',
  !/if \(!stateFromFlags\) return;/.test(reportBody));

// The whole point of the narrowing: the meter must sit in the surface block but
// OUTSIDE the name block. Asserting only "after `if (surfaceEls)`" is satisfied
// by a meter nested one level deeper, which is the exact regression.
const surfaceBlock = bodyAfter(reportBody, 'if (surfaceEls)');
const nameBlock = bodyAfter(surfaceBlock, 'if (name)');

check('CONTROL: both nested blocks were located',
  surfaceBlock.includes('micMeter') && nameBlock.includes('setAttribute'));

check('the mic meter renders without the state machine',
  surfaceBlock.includes('surfaceEls.micMeter.set(micMeterValue(state))') &&
  !nameBlock.includes('micMeter'));

check('the realtime meter is in the same block, so one broadcast writes both',
  surfaceBlock.includes('surfaceEls.linkMeter.set') && !nameBlock.includes('linkMeter'));

// The cross-file agreement itself. FrostState.js must stay classic, or it stops
// preceding the deferred module that reads it.
const indexHtml = fs.readFileSync(INDEX_PATH, 'utf8');
const stateTag = (indexHtml.match(/<script[^>]*FrostState\.js[^>]*>/) || [''])[0];
const frostTag = (indexHtml.match(/<script[^>]*frost\/Frost\.js[^>]*>/) || [''])[0];

check('CONTROL: both script tags were located',
  stateTag.length > 0 && frostTag.length > 0);

check('FrostState.js is a classic script, so it runs before the module',
  stateTag.length > 0 && !stateTag.includes('type="module"'));

check('CONTROL: Frost.js is the module that depends on that ordering',
  frostTag.includes('type="module"'));

check('FrostState.js is not deferred by any other means',
  stateTag.length > 0 && !/\bdefer\b/.test(stateTag) && !/\basync\b/.test(stateTag));

check('FrostState.js still precedes Frost.js in document order',
  indexHtml.indexOf('FrostState.js') > 0 &&
  indexHtml.indexOf('FrostState.js') < indexHtml.indexOf('frost/Frost.js'));

// ---------------------------------------------------------------------------
// 8. The absence checks above are only sound on comment-stripped source
//
// My post-deploy control for this very fix fired a false positive: the string
// `if (!stateFromFlags) return;` was still in the served bytes -- inside the
// comment explaining why it was removed. A must-not-exist control that misfires
// argues for rolling back a correct release, so the cost is asymmetric.
//
// This suite is immune because `frost` is stripComments(frostRaw). But it is
// immune BY CONSTRUCTION and nothing asserted it, so the next absence check
// written against `frostRaw` would silently inherit the defect. These two make
// the immunity explicit, and they fail if stripComments stops working.
// ---------------------------------------------------------------------------

const removalDoc = 'if (!stateFromFlags) return;';

check('CONTROL: the removed guard IS quoted in a comment (the trap is real)',
  frostRaw.includes(removalDoc));

check('absence checks run on stripped source, where the comment cannot fire',
  !frost.includes(removalDoc));

// And the strip must not pass by deleting the file. Note this stripper pads
// with spaces to PRESERVE OFFSETS, so the length is unchanged -- unlike the
// plain regex strip I used in the post-deploy check, which left 45%. I wrote
// the length assertion for that one and it failed here against correct code:
// two implementations of "strip comments" with opposite length invariants.
check('CONTROL: stripping preserves offsets and removes prose',
  frost.length === frostRaw.length &&
  !frost.includes('sat at the top and skipped EVERYTHING'));

// ---------------------------------------------------------------------------
// 9. Two classifiers, and why consolidating them is the regression
//
// A peer caught me one step from routing armWakeWord's catch through
// noteMicFailure on the grounds that the duplication looked like drift. That
// try wraps wakeWordDetector.initialize(), which downloads three ONNX models
// BEFORE touching the device, so the catch sees two unrelated error
// populations. micPermissionFromError is total -- unknown becomes
// 'unavailable' -- so consolidating would make a failed model download report
// the microphone as unavailable.
//
// These checks EXECUTE both classifiers rather than grepping them, because a
// count of occurrences cannot tell consolidation from removal.
// ---------------------------------------------------------------------------

let deviceCls = null;
let totalCls = null;
try {
  const factory = new Function(
    'function micPermissionFromDeviceError(err) {' + deviceClassifierBody + '}\n' +
    'function micPermissionFromError(err) {' + classifierBody + '}\n' +
    'return { micPermissionFromError, micPermissionFromDeviceError };');
  const m = factory();
  totalCls = m.micPermissionFromError;
  deviceCls = m.micPermissionFromDeviceError;
} catch { /* leaves both null -> the control below fails cleanly */ }
check('CONTROL: both classifiers compiled and are callable',
  typeof totalCls === 'function' && typeof deviceCls === 'function');

if (typeof totalCls === 'function' && typeof deviceCls === 'function') {
  check('both agree that NotAllowedError is a denial',
    deviceCls({ name: 'NotAllowedError' }) === 'denied' &&
    totalCls({ name: 'NotAllowedError' }) === 'denied');

  check('both agree that SecurityError is a denial',
    deviceCls({ name: 'SecurityError' }) === 'denied' &&
    totalCls({ name: 'SecurityError' }) === 'denied');

  // The gap the peer found: a failure that DID reach the device recorded nothing.
  check('NotReadableError is recorded as unavailable, not dropped',
    deviceCls({ name: 'NotReadableError' }) === 'unavailable');

  check('a missing device is recorded as unavailable',
    deviceCls({ name: 'NotFoundError' }) === 'unavailable');

  // The whole point. A failed model download must not touch the mic readout.
  check('a network error is NOT a microphone verdict on the mixed-origin path',
    deviceCls(new TypeError('Failed to fetch')) === null &&
    deviceCls({ name: 'AbortError2' }) === null);

  check('the total classifier still defaults to unavailable for its own callers',
    totalCls(new TypeError('Failed to fetch')) === 'unavailable');

  // The two differ on exactly one thing: the default for an unknown error.
  check('the classifiers differ ONLY on the unknown-error default',
    ['NotAllowedError', 'SecurityError', 'NotReadableError', 'NotFoundError',
      'OverconstrainedError', 'AbortError'].every(
      (n) => deviceCls({ name: n }) === totalCls({ name: n })) &&
    deviceCls({ name: 'ZZZUnknown' }) === null &&
    totalCls({ name: 'ZZZUnknown' }) === 'unavailable');
}

// And the call site must keep using the declining classifier.
//
// The method is `initialize()`, not `armWakeWord` -- I named it from memory
// when writing this and the control caught it. Anchored on `async initialize`
// because the bare identifier is contained in `wakeWordDetector.initialize()`
// three lines above the catch, which is lesson 52's shadowing exactly.
const armBody = bodyAfter(vc, 'async initialize');
check('CONTROL: the arming body was located and downloads models',
  armBody.includes('wakeWordDetector.initialize()') && armBody.includes('catch'));

check('the mixed-origin catch uses the declining classifier',
  armBody.includes('micPermissionFromDeviceError(err)'));

check('the mixed-origin catch does NOT use the total classifier',
  !armBody.includes('micPermissionFromError(err)') &&
  !armBody.includes('noteMicFailure(err)'));

check('the mixed-origin catch records only when the classifier answers',
  /if \(permission\)/.test(armBody));

// ---------------------------------------------------------------------------
// 10. Doc comments asserted by LOCATION, not by wording (lesson 58)
// ---------------------------------------------------------------------------
// Verifying the 5.4.6 deploy I checked that the protective comment had shipped
// by grepping for `Do NOT consolidate`. It read false. The comment was there;
// it says "consolidating it would". I had written that prose hours earlier and
// still misremembered its wording, so the check tested my memory rather than
// the file.
//
// DOMAIN, stated so this is not mistaken for more than it is: these checks
// assert that a doc comment is ATTACHED to each classifier. They cannot and do
// not assert that it says anything useful. An identifier has one spelling and
// can be matched; an idea in English has unbounded surface forms and cannot.
// If you rewrite these comments, that is fine — but keep them, because the
// asymmetry between the two classifiers is deliberate and invisible without an
// explanation (see lesson 56).
function hasDocCommentBefore(src, declaration) {
  const at = src.indexOf(declaration);
  if (at < 0) return null;                 // null = could not measure, not false
  const before = src.slice(0, at).replace(/[ \t\r\n]+$/, '');
  if (!before.endsWith('*/')) return false;
  const open = before.lastIndexOf('/**');
  if (open < 0) return false;
  // The block must terminate exactly at the end of `before`, i.e. its first
  // closing marker is its last one. Otherwise we found an earlier comment with
  // unrelated code in between.
  const block = before.slice(open);
  return block.indexOf('*/') === block.length - 2;
}

function docCommentFor(src, declaration) {
  if (hasDocCommentBefore(src, declaration) !== true) return '';
  const before = src.slice(0, src.indexOf(declaration)).replace(/[ \t\r\n]+$/, '');
  return before.slice(before.lastIndexOf('/**'));
}

// Self-test the locator on synthetic input, so a broken helper cannot report
// success. This is the presence/absence pairing from lesson 57 applied to the
// instrument itself rather than to the subject.
check('CONTROL: the doc-comment locator finds a comment that is present',
  hasDocCommentBefore('/** hi */\nexport function f(a)', 'export function f(a)') === true);

check('CONTROL: the doc-comment locator reports absence when there is none',
  hasDocCommentBefore('const x = 1;\nexport function f(a)', 'export function f(a)') === false);

check('CONTROL: the doc-comment locator reports null when the symbol is missing',
  hasDocCommentBefore('const x = 1;', 'export function f(a)') === null);

// vcRaw, not vc: this is the one section that must see comments.
check('micPermissionFromDeviceError carries a doc comment',
  hasDocCommentBefore(vcRaw, 'export function micPermissionFromDeviceError(err)') === true);

check('micPermissionFromError carries a doc comment',
  hasDocCommentBefore(vcRaw, 'export function micPermissionFromError(err)') === true);

// Each comment must name the OTHER classifier. This is still a wording-free
// assertion — an identifier is canonical — but it is strong enough to catch the
// realistic regression, which is copying one comment over the other and
// leaving both describing the same function.
const dDoc = docCommentFor(vcRaw, 'export function micPermissionFromDeviceError(err)');
const tDoc = docCommentFor(vcRaw, 'export function micPermissionFromError(err)');
check('CONTROL: both doc comments were extracted and are non-trivial',
  dDoc.length > 80 && tDoc.length > 80);

check("the declining classifier's comment names the total one",
  dDoc.includes('micPermissionFromError'));

check("the total classifier's comment names the declining one",
  tDoc.includes('micPermissionFromDeviceError'));

check('the two doc comments are not copies of each other',
  dDoc !== tDoc);

console.log('\n' + checks + ' checks, ' + failed + ' failed\n');
process.exit(failed === 0 ? 0 : 1);
