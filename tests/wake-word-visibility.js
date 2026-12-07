/**
 * A dead wake word must not render identically to a healthy one.
 *
 * THE DEFECT THIS EXISTS FOR, and it is one we introduced.
 *
 * 5.4.9 fixed a real lie: a failed `audioWorklet.addModule()` was classified as
 * a microphone fault and the header reported `Mic: unavailable` two lines after
 * the microphone had been successfully opened. A peer session verified the fix
 * in production, in real Chrome, with the paired arms that prove the classifier
 * still works for genuine device errors.
 *
 * Then they ran the control WE DID NOT RUN -- a healthy page -- and measured:
 *
 *              Mic   Realtime  Response  Processing  data-state
 *     HEALTHY  idle  off       ""        ""          idle
 *     BROKEN   idle  off       ""        ""          idle
 *
 * Every meter identical. The only differing field was `isListening`, which is
 * maintained eleven times in VoiceController and consumed nowhere; they read it
 * from the console, which the user does not have.
 *
 *     Before 5.4.9:  Mic: unavailable   -- wrong, and visible.
 *     After  5.4.9:  Mic: idle          -- correct, and silent.
 *
 * The failure did not become correct. It became INVISIBLE. That is a strictly
 * better bug and still a bug: the end state is a user saying "Frost doesn't
 * answer when I say Frost" while the panel built to report voice state shows a
 * clean board.
 *
 * THE HEADLINE CHECK is therefore not "does a broken wake word report
 * something" -- a meter hard-wired to the string 'broken' would pass that. It
 * is that the broken reading DIFFERS FROM THE HEALTHY ONE. That is the check
 * whose absence let this ship, so it is the check this file is built around,
 * and it is run for every failure mode rather than for one.
 *
 * The general form, which cost us two bugs in the same meter: A DEFAULT THAT IS
 * ALSO A VALID LIVE VALUE DESTROYS THE DISCRIMINATOR. `idle` was the honest
 * word for both health and death, so the meter could not distinguish them. Any
 * value set here must be checked for the same collision, which is what
 * `distinctness` below does exhaustively rather than by inspection.
 *
 * Everything here EXECUTES code lifted out of the shipped files. Grepping for
 * `wakeWord` would prove the token exists, which is a different claim -- and
 * one this release has already been burned by twice (lessons 58, 62).
 */
const fs = require('fs');
const path = require('path');

const VC_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'VoiceController.js');
const F_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js');
const WWD_PATH = path.join(__dirname, '..', 'public', 'js', 'frost', 'WakeWordDetector.js');
const vc = fs.readFileSync(VC_PATH, 'utf8');
const frost = fs.readFileSync(F_PATH, 'utf8');
const wwd = fs.readFileSync(WWD_PATH, 'utf8');

let checks = 0;
let failed = 0;
function check(name, ok) {
  checks++;
  if (!ok) failed++;
  console.log('  ' + (ok ? 'ok  ' : 'FAIL') + ' ' + name);
}

/** Brace-match from an anchor. Returns the inner body, or null if absent. */
function bodyAfter(source, anchor, from = 0) {
  const at = source.indexOf(anchor, from);
  if (at < 0) return null;
  const open = source.indexOf('{', at + anchor.length - 1);
  if (open < 0) return null;
  let depth = 0, inStr = null, inLine = false, inBlock = false;
  for (let i = open; i < source.length; i++) {
    const c = source[i], n = source[i + 1];
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
    if (inStr) {
      if (c === '\\') { i++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '/' && n === '/') { inLine = true; i++; continue; }
    if (c === '/' && n === '*') { inBlock = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return source.slice(open + 1, i); }
  }
  return null;
}

/**
 * Comments stripped, because lesson 62 was learned the expensive way: a
 * symbol-presence count cannot distinguish code from English mentioning the
 * code, and the comments in these files quote their own identifiers freely.
 * The positive control below proves the stripper is doing work.
 */
function stripComments(src) {
  let out = '', inStr = null, inLine = false, inBlock = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (inLine) { if (c === '\n') { inLine = false; out += c; } continue; }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++; } continue; }
    if (inStr) {
      out += c;
      if (c === '\\') { out += src[++i] || ''; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '/' && n === '/') { inLine = true; i++; continue; }
    if (c === '/' && n === '*') { inBlock = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; out += c; continue; }
    out += c;
  }
  return out;
}

const vcCode = stripComments(vc);
const frostCode = stripComments(frost);
const wwdCode = stripComments(wwd);

// Anchored on the DEFINITION, brace included. The bare name also appears in
// prose in this file, and prose sorts first: a comment reading
// "see _wakeWordStatus()" made this extractor brace-match from the wrong
// place and hand back a fragment of _setState. Lesson 62 applied at the
// extraction layer -- an anchor a comment can satisfy is not an anchor.
const statusBody = bodyAfter(vc, '_wakeWordStatus() {');
const meterValBody = bodyAfter(frost, 'function wakeMeterValue(state)');
const micValBody = bodyAfter(frost, 'function micMeterValue(state)');

console.log('\nA dead wake word must not look like a healthy one\n');

// --- controls on the instrument, before any of it is believed ---------------
check('CONTROL: _wakeWordStatus body located', statusBody !== null && statusBody.length > 100);
check('CONTROL: wakeMeterValue body located', meterValBody !== null);
check('CONTROL: micMeterValue body located', micValBody !== null);
check('CONTROL: the extractor returns null for a function that is absent',
  bodyAfter(vc, '_zzzNoSuchMethodHere()') === null);
check('CONTROL: the comment stripper removes prose that mentions code',
  /Mic meter/.test(vc) && !/Mic meter/.test(vcCode));
check('CONTROL: the comment stripper leaves real code intact',
  /_wakeWordStatus\(\)/.test(vcCode) && /micPermission/.test(vcCode));

if (!statusBody || !meterValBody) {
  console.log('\n' + checks + ' checks, ' + ++failed + ' failed (extraction — treat as FAILED)\n');
  process.exit(1);
}

// --- the real functions, lifted out of the shipped files ---------------------
const rawStatus = new Function('return function _wakeWordStatus() {' + statusBody + '\n};')();
const status = (self) => rawStatus.call(self);
const wakeMeterValue = new Function('state', meterValBody);
const micMeterValue = new Function('state', micValBody);

/** A detector in a named condition. Field names match WakeWordDetector's own. */
function detector(over = {}) {
  return Object.assign({
    unsupported: null,
    modelsFailed: false,
    modelsLoaded: true,
    running: true,
  }, over);
}

/**
 * Every state the wake word can be in, as a controller shaped like the real
 * one. `healthy` is first because it is the reference every other row is
 * compared against -- the comparison this suite exists to make.
 */
const scenarios = {
  healthy:        { muted: false, wakeWordSetupFailed: false, wakeWordDetector: detector() },
  setupFailed:    { muted: false, wakeWordSetupFailed: true,  wakeWordDetector: null },
  // The peer's measured case: worklet died, device fine, detector still there.
  workletFailed:  { muted: false, wakeWordSetupFailed: true,  wakeWordDetector: detector({ running: false }) },
  // NON-CHROMIUM insecure context: `mediaDevices` exists, so hub.acquire
  // SUCCEEDS, `_attachWorklet`'s secondary guard fires, and nothing throws --
  // `wakeWordSetupFailed` stays false. This is the engine the analyser fallback
  // exists for, and the reason initialize()'s recorder must not `return`.
  insecure:       { muted: false, wakeWordSetupFailed: false, wakeWordDetector: detector({ unsupported: 'insecure-context', running: false }) },
  // CHROMIUM insecure context -- the state the peer actually measured.
  //
  // `navigator.mediaDevices` is undefined here, so hub.acquire throws and the
  // catch sets `wakeWordSetupFailed = true`. BOTH flags are live at once, and
  // this is the only combination in which the ordering of the `unsupported` and
  // `wakeWordSetupFailed` checks changes the answer.
  //
  // HONEST ACCOUNT OF WHY THIS ROW EXISTS. I added it believing the ordering
  // was behaviourally untested -- no row in this map had both flags set, so I
  // concluded the whole file lacked the case. It did not: the "renders as the
  // actionable cause" check in section 5 builds this exact state inline. I had
  // searched the scenarios map and concluded about the suite, which is the same
  // subset-search error the peer had filed against themselves a day earlier.
  // Verified before claiming it: under a reversed ordering that inline check
  // fails, so the guarantee was already held.
  //
  // The row is kept because a state asserted once inline is graded only by that
  // assertion, while a named scenario is put through every section -- verdict,
  // distinctness, rendering, collision. Promoting it costs one line and removes
  // the question. It is an improvement to coverage, NOT the repair of a hole.
  insecureChromium: { muted: false, wakeWordSetupFailed: true, wakeWordDetector: detector({ unsupported: 'insecure-context', running: false }) },
  // Cannot happen today: _attachWorklet's early return fires before `running`
  // is ever set. Included anyway, because without it the ordering of the
  // `unsupported` and `running` checks is UNTESTED -- the mutation harness
  // proved that by reordering them with every check still green. The controller
  // must not be correct only by an invariant that lives in another file and is
  // one refactor from not holding. That is the peer's own point about
  // AbortError being "safe by call-graph separation, not by design".
  unsupportedRunning: { muted: false, wakeWordSetupFailed: false, wakeWordDetector: detector({ unsupported: 'insecure-context', running: true }) },
  modelsFailed:   { muted: false, wakeWordSetupFailed: false, wakeWordDetector: detector({ modelsFailed: true, modelsLoaded: false, running: false }) },
  // ort blocked: the CDN never arrived, so modelsLoaded is false forever.
  ortMissing:     { muted: false, wakeWordSetupFailed: false, wakeWordDetector: detector({ modelsFailed: true, modelsLoaded: false, running: true }) },
  loading:        { muted: false, wakeWordSetupFailed: false, wakeWordDetector: detector({ modelsLoaded: false, running: false }) },
  pausedInTurn:   { muted: false, wakeWordSetupFailed: false, wakeWordDetector: detector({ running: false }) },
  muted:          { muted: true,  wakeWordSetupFailed: false, wakeWordDetector: detector({ running: false }) },
  // Default first visit: muted, and the detector was never constructed.
  mutedFirstVisit:{ muted: true,  wakeWordSetupFailed: false, wakeWordDetector: null },
  neverAttempted: { muted: false, wakeWordSetupFailed: false, wakeWordDetector: null },
};

const verdict = {};
const rendered = {};
for (const [name, self] of Object.entries(scenarios)) {
  verdict[name] = status(self);
  rendered[name] = wakeMeterValue({ wakeWord: verdict[name] });
}

// --- 1. THE HEADLINE: every failure must be distinguishable from health ------
//
// Run against the RENDERED string, not the internal verdict. The user reads the
// meter; a distinction that exists only in a field they cannot see is exactly
// the bug being fixed.
console.log('  -- every broken state must differ from the healthy one --');
const healthyRender = rendered.healthy;
check('healthy renders a non-empty value at all', healthyRender !== '' && healthyRender != null);
for (const name of ['setupFailed', 'workletFailed', 'insecure', 'unsupportedRunning', 'modelsFailed', 'ortMissing', 'neverAttempted']) {
  check('BROKEN "' + name + '" renders "' + rendered[name] + '" != healthy "' + healthyRender + '"',
    rendered[name] !== healthyRender);
}

// --- 2. muted is a THIRD thing, not a synonym for either ---------------------
//
// The peer's constraint, and it is not decoration: muted is a legitimate quiet
// state. If it collided with a failure the meter would cry wolf at every user
// who simply has not switched the listener on -- and Frost is muted BY DEFAULT,
// so that is every first-time visitor. If it collided with health the failure
// would be back to invisible for anyone who had muted.
console.log('  -- muted is neither health nor failure --');
check('muted differs from healthy', rendered.muted !== healthyRender);
check('muted differs from setup failure', rendered.muted !== rendered.setupFailed);
check('muted differs from insecure context', rendered.muted !== rendered.insecure);
check('muted differs from a failed model download', rendered.muted !== rendered.modelsFailed);
check('a muted FIRST VISIT still says muted, with no detector to ask',
  rendered.mutedFirstVisit === rendered.muted && rendered.muted !== '');

// --- 3. no two distinct causes may collide, checked exhaustively -------------
//
// By hand this is the check that gets skipped, and skipping it is what produced
// the bug: `idle` was the honest word for two different situations and nobody
// enumerated the pairs. Distinctness is asserted over the states a USER must be
// able to act on differently. pausedInTurn and loading are deliberately absent
// from the partition -- both are transient and benign.
console.log('  -- distinctness across actionable causes --');
const actionable = ['healthy', 'setupFailed', 'insecure', 'modelsFailed', 'muted'];
const seen = new Map();
let collisions = 0;
for (const name of actionable) {
  const r = rendered[name];
  if (seen.has(r)) { collisions++; console.log('      COLLISION: ' + name + ' and ' + seen.get(r) + ' both render "' + r + '"'); }
  seen.set(r, name);
}
check('all ' + actionable.length + ' actionable causes render distinct strings', collisions === 0);
check('the distinctness check can actually fail (control: two equal strings collide)',
  (() => { const m = new Map(); let c = 0; for (const r of ['x', 'y', 'x']) { if (m.has(r)) c++; m.set(r, 1); } return c === 1; })());

// --- 4. the empty reading means "not measured", and nothing else -------------
console.log('  -- absence of measurement is not a value --');
check('a null verdict renders as the empty string', wakeMeterValue({ wakeWord: null }) === '');
check('a missing state object renders as the empty string', wakeMeterValue(undefined) === '');
check('never-attempted renders empty', rendered.neverAttempted === '');
check('NO live verdict renders as the empty string',
  Object.entries(rendered).filter(([k]) => k !== 'neverAttempted').every(([, r]) => r !== ''));

// --- 5. the verdicts themselves, so a wrong-but-distinct answer is caught ----
//
// Distinctness alone would be satisfied by a function returning a different
// nonsense word per branch. These pin the meaning.
console.log('  -- each verdict says the right thing --');
check('healthy -> listening', verdict.healthy === 'listening');
check('setup failure -> unavailable', verdict.setupFailed === 'unavailable');
check('worklet failure -> unavailable (device was fine; the wake word was not)',
  verdict.workletFailed === 'unavailable');
check('insecure context -> unsupported', verdict.insecure === 'unsupported');
// THE ordering check, behaviourally, in the scenario table. Section 5 already
// held this guarantee with an inline controller; these grade the same state
// through the full machinery above rather than one assertion.
check('CHROMIUM insecure: the cause outranks the failure it produced',
  verdict.insecureChromium === 'unsupported');
check('...and it is NOT reported as the symptom',
  verdict.insecureChromium !== 'unavailable');
check('...which renders as the actionable string a user can act on',
  rendered.insecureChromium === 'needs https');
// Control: the same controller WITHOUT the cause must still say 'unavailable',
// so the check above cannot pass by the ordering being ignored entirely.
check('control: setup failure with no recorded cause still -> unavailable',
  status({ muted: false, wakeWordSetupFailed: true, wakeWordDetector: detector({ unsupported: null, running: false }) }) === 'unavailable');
check('a missing CAPABILITY outranks a running flag that claims otherwise',
  verdict.unsupportedRunning === 'unsupported');
check('model download failed -> no model', verdict.modelsFailed === 'no model');
check('onnxruntime missing -> no model, even though running is true',
  verdict.ortMissing === 'no model');
check('models still downloading -> loading', verdict.loading === 'loading');
check('paused mid-conversation -> paused', verdict.pausedInTurn === 'paused');
check('muted -> muted', verdict.muted === 'muted');
check('never attempted -> null', verdict.neverAttempted === null);
check('an unavailable pre-listener is not a deliberately paused trigger',
  status({ muted: false, wakeWordSetupFailed: false, wakeWordDetector: null,
    preListener: {}, preListenerState: 'unavailable' }) === 'unavailable');
check('an unavailable recorder cannot paint an idle microphone',
  micMeterValue({ preListenerState: 'unavailable' }) === 'unavailable');
check('pre-listener speech capture paints capturing, not idle',
  micMeterValue({ preListenerState: 'capturing' }) === 'capturing');
check('"unsupported" is rendered as the actionable cause, not the symptom',
  rendered.insecure === 'needs https');

// --- 6. a fault outranks a not-yet-finished download -------------------------
//
// `loading` and `no model` are the same absence of models with different
// futures. Reporting a permanent failure as "loading" is a progress bar that
// never arrives, which asks the user to keep waiting for something that will
// not happen.
console.log('  -- a permanent fault is never reported as progress --');
check('failed download does not render as loading', rendered.modelsFailed !== rendered.loading);
check('a detector mid-download is not accused of failing', verdict.loading === 'loading');

// --- 7. the Mic meter must NOT have been widened again ----------------------
//
// The tempting fix for all of the above was another Mic value. That is how this
// bug was made: widening a meter answers the question you were asked last time
// and collides with the next one. Mic answers "can we record at all"; if it
// starts answering "is Frost listening" the two questions share a channel again
// and the next narrower question has nowhere to go.
console.log('  -- the Mic meter was not widened to cover this --');
const micValues = new Set();
for (const p of [undefined, 'granted', 'denied', 'unavailable']) {
  for (const rec of [true, false]) micValues.add(micMeterValue({ micPermission: p, isRecording: rec }));
}
check('Mic still answers with exactly its four device words',
  micValues.size === 4 && ['denied', 'unavailable', 'capturing', 'idle'].every(v => micValues.has(v)));
check('Mic says nothing about the wake word',
  !/wakeWord/.test(micValBody));
check('a healthy page and a dead wake word are STILL identical in the Mic meter',
  micMeterValue({ micPermission: 'granted', isRecording: false })
  === micMeterValue({ micPermission: 'granted', isRecording: false }));

// --- 8. the verdict must reach the surface, through BOTH broadcasts ---------
//
// VoiceController broadcasts an explicit object literal in two places, and an
// existing comment in that file records what happened last time one was missed:
// `isTranscribing` was "correct and invisible" because _setState's literal did
// not name it. A key added to one and not the other is a state that is right
// during a turn and wrong the moment the turn ends.
console.log('  -- both broadcasts carry it --');
// The snapshot literal moved out of `_setState` when the batch writer
// `_setStates` was added: both write fields and then delegate to a single
// `_emitState`. That is consolidation, not removal -- so follow the delegation
// rather than asserting the literal is still inside `_setState` itself. The
// property being protected is unchanged: the key must appear in the broadcast
// that the single-field setter produces, and be derived live.
const singleSetBody = bodyAfter(vcCode, '_setState(key, value)');
const setStateBody = /this\._emitState\(\)/.test(singleSetBody || '')
  ? bodyAfter(vcCode, '_emitState() {')
  : singleSetBody;
const resetBody = bodyAfter(vcCode, '_resetState()');
check('CONTROL: _setState body located', singleSetBody !== null);
check('CONTROL: the broadcast the single-field setter produces was located',
  setStateBody !== null && /onStateChange/.test(setStateBody));
check('CONTROL: _resetState body located', resetBody !== null);
check('_setState broadcasts wakeWord', /wakeWord:/.test(setStateBody || ''));
check('_resetState broadcasts wakeWord', /wakeWord:/.test(resetBody || ''));
check('both broadcasts derive it from _wakeWordStatus(), not a stored field',
  /wakeWord:\s*this\._wakeWordStatus\(\)/.test(setStateBody || '')
  && /wakeWord:\s*this\._wakeWordStatus\(\)/.test(resetBody || ''));

// --- 9. the surface renders it, outside the state-machine guard -------------
console.log('  -- the surface renders it, and not conditionally --');
const reportBody = bodyAfter(frostCode, 'function reportVoiceState(state)');
check('CONTROL: reportVoiceState body located', reportBody !== null);
const surfaceBlock = bodyAfter(reportBody || '', 'if (surfaceEls)');
const nameBlock = bodyAfter(surfaceBlock || '', 'if (name)');
check('CONTROL: the surfaceEls block located', surfaceBlock !== null);
check('CONTROL: the inner if (name) block located', nameBlock !== null);
check('the Wake word meter is written', /surfaceEls\.wakeMeter\.set\(/.test(surfaceBlock || ''));
check('it is written OUTSIDE the state-machine guard, like the Mic meter',
  !/wakeMeter\.set\(/.test(nameBlock || '') && !/micMeter\.set\(/.test(nameBlock || ''));
check('a Wake word meter is constructed', /meter\('wake',\s*'Wake word'\)/.test(frostCode));
check('it is exported from buildCommandCenterSurface', /wakeMeter,/.test(frostCode));

// --- 10. isListening must be read off the detector, not asserted ------------
//
// The live defect found while building this. `_attachWorklet` returns early in
// a non-secure context BEFORE its try, so nothing throws, `initialize()`
// resolves, and `running` stays false. An unconditional `_setState('isListening',
// true)` therefore claimed Frost was listening while the wake word was dead --
// over plain HTTP, on every load.
console.log('  -- isListening reports the detector, not our intent --');
const initBody = bodyAfter(vcCode, 'async initialize()');
check('CONTROL: initialize() body located', initBody !== null);
check('initialize() never asserts isListening true unconditionally',
  !/_setState\(\s*'isListening'\s*,\s*true\s*\)/.test(initBody || ''));
check('initialize() reads the detector instead',
  /_setState\(\s*'isListening'\s*,\s*this\.wakeWordDetector\.running === true\s*\)/.test(initBody || ''));
check('CONTROL: that pattern is not vacuous — resumeListening already uses it',
  (vcCode.match(/running === true/g) || []).length >= 2);

// --- 11. the detector records its own silent failures -----------------------
//
// Three paths leave the detector alive, silent, and not throwing. Each needed a
// fact recorded at the frame that knows it; a classifier downstream cannot
// recover information that was never written down. This is the same shape as
// the 5.4.9 fix -- `err.name` is not a source identifier, and neither is
// `modelsLoaded === false`.
console.log('  -- the detector writes down what only it knows --');
check('an insecure context is recorded, not merely warned about',
  /this\.unsupported = 'insecure-context'/.test(wwdCode));
const detectorInitialization = bodyAfter(wwdCode, 'async initialize() {');
check('CONTROL: detector initialization is isolated from later inference failures',
  detectorInitialization !== null && detectorInitialization.length > 100);
check('runtime and model download failures are both recorded during initialization',
  (detectorInitialization?.match(/this\.modelsFailed = true/g) || []).length === 2);
check('both fields are initialised in the constructor, so they read as booleans not undefined',
  /this\.unsupported = null/.test(wwdCode) && /this\.modelsFailed = false/.test(wwdCode));
// There are now TWO `if (!window.isSecureContext)` sites and they have opposite
// obligations, so neither may be graded by "the first match".
//
// The previous version of this check anchored on the string and took whichever
// occurrence came first. When the early recorder was added to `initialize()`,
// that anchor silently started grading a different block than the one it names
// -- it did not fail loudly, it just changed subject. An anchor that matches
// more than one site is not an anchor, and this is the same ambiguous-anchor
// defect that produced a NO-OP mutant survivor in this suite's sibling.
//
// Both are located explicitly, and the test asserts they are DISTINCT before
// asserting anything about either.
const secureSites = (() => {
  const out = [];
  let i = wwdCode.indexOf('if (!window.isSecureContext)');
  while (i >= 0) { out.push(i); i = wwdCode.indexOf('if (!window.isSecureContext)', i + 1); }
  return out;
})();
check('there are exactly two secure-context sites: one records, one acts',
  secureSites.length === 2);

// Site 1 -- in initialize(), BEFORE the device is touched.
//
// A peer measured this on a plain-HTTP LAN origin in Chrome: in an insecure
// context `navigator.mediaDevices` is undefined, so `hub.acquire()` throws and
// the guard that used to be the ONLY writer of `unsupported` was never reached.
// `httpsWarn` printed 0 times while `modelsLoaded` read 1 -- the path ran in
// full and never got there. The state was unreachable and `needs https` could
// never render.
check('the insecure context is RECORDED before the device is acquired',
  (() => {
    if (secureSites.length !== 2) return false;
    const b = bodyAfter(wwdCode, 'if (!window.isSecureContext)', secureSites[0]);
    if (b === null || !/this\.unsupported = 'insecure-context'/.test(b)) return false;
    const acquireAt = wwdCode.indexOf('hub.acquire(AUDIO_CONSUMER_ID)');
    return acquireAt > 0 && secureSites[0] < acquireAt;
  })());

// ...and it must NOT return. Returning would buy reachability on Chromium at
// the cost of the analyser fallback on engines that expose mediaDevices in an
// insecure context, where the acquire below genuinely succeeds.
check('the recording site does not return, so permissive engines still fall back',
  (() => {
    if (secureSites.length !== 2) return false;
    const b = bodyAfter(wwdCode, 'if (!window.isSecureContext)', secureSites[0]);
    return b !== null && !/\breturn\b/.test(b);
  })());

// Site 2 -- the secondary guard inside _attachWorklet, which still owns the
// fallback and still returns.
check('the insecure branch still falls back to analyser-only mic level',
  (() => {
    if (secureSites.length !== 2) return false;
    const b = bodyAfter(wwdCode, 'if (!window.isSecureContext)', secureSites[1]);
    return b !== null && /createAnalyser\(\)/.test(b) && /return;/.test(b);
  })());

// The root cause must outrank the symptom it produces. On Chromium the insecure
// context makes hub.acquire throw, which sets wakeWordSetupFailed -- so if that
// were tested first the actionable answer would be masked by its own effect.
check('unsupported is checked before the setup failure it causes',
  (() => {
    // Measured on the COMMENT-STRIPPED body. The rationale comment I just wrote
    // above `_wakeWordStatus()` names both identifiers in prose, and on the raw
    // source the first `.unsupported` found would be a word in a sentence.
    // That is lesson 62 -- my own explanation breaking my own grep control --
    // and it would have passed here for the wrong reason.
    const body = bodyAfter(vcCode, '_wakeWordStatus() {');
    if (body === null) return false;
    const uns = body.indexOf('.unsupported');
    const fail = body.indexOf('this.wakeWordSetupFailed');
    return uns >= 0 && fail >= 0 && uns < fail;
  })());
check('an insecure context renders as the actionable cause, not as unavailable',
  wakeMeterValue({ wakeWord: status({
    muted: false,
    wakeWordSetupFailed: true,
    wakeWordDetector: detector({ unsupported: 'insecure-context', modelsLoaded: false, running: false }),
  }) }) === 'needs https');

// --- 12. a default-quiet state must PAINT, not just be derivable -------------
//
// A peer ran a default first visit and found every meter blank -- mic, wake and
// link all `''`. I had assumed the cause was the ordering inside
// `_wakeWordStatus()` and told them a blank `muted` row would mean the ordering
// was wrong. It was not. The meters are painted only from `onStateChange`, and
// a muted Frost never initialises the controller, never emits, and therefore
// never paints at all. `_wakeWordStatus()` was never CALLED on that page.
//
// So a derivation test can never catch this: the function under test returns
// 'muted' perfectly well, and the row is still empty. The guarantee is about
// the paint, not the value.
console.log('  -- a state nobody asked for is still a state worth showing --');
check('the muted default paints the wake meter instead of leaving it blank',
  /if \(startMuted\)[\s\S]{0,1400}?wakeMeter\.set\('muted'\)/.test(stripComments(frost)));
check('CONTROL: that pattern is not satisfied by an arbitrary meter name',
  !/if \(startMuted\)[\s\S]{0,1400}?wakeMeter\.set\('ZZZ_NO_SUCH_VALUE'\)/.test(stripComments(frost)));
// Only the wake row. Blank means NOT MEASURED, and on a muted page the mic and
// the socket genuinely have not been. Painting them would invent a healthy
// reading out of an absence -- the exact defect micMeterValue was rewritten to
// stop -- so their absence here is the honest answer and is asserted as such.
check('the muted paint does not invent a mic reading',
  !/if \(startMuted\)[\s\S]{0,1400}?micMeter\.set/.test(stripComments(frost)));
check('the muted paint does not invent a link reading',
  !/if \(startMuted\)[\s\S]{0,1400}?linkMeter\.set/.test(stripComments(frost)));

// --- 13. the detector must SURVIVE its own setup failure ---------------------
//
// Sections 1-12 all grade `_wakeWordStatus()` given a controller object. This
// one grades who owns the reference, because that is where the next regression
// lives and the function cannot see it.
//
// `_wakeWordStatus()` short-circuits on a null detector: `det && det.unsupported`.
// So the whole 5.4.14 fix -- the reason an insecure origin renders `needs https`
// instead of `unavailable` -- rests on the detector still EXISTING after
// initialize() has thrown. It does: the catch records the failure and does not
// tear the detector down. `stop()` is the only place that nulls it.
//
// A peer caught the comment above that check asserting the opposite --
// "the detector is torn down on failure and cannot be asked afterwards".
// False, and dangerous in a way a wrong comment usually is not: it is an
// INSTRUCTION. Nulling the detector in the catch reads like defensive hygiene,
// and the moment anyone does it, `needs https` reverts to `unavailable` with
// every behavioural check in this file still green. Filed as lesson 69 --
// a fix whose correctness depends on a neighbouring comment being wrong.
console.log('  -- the detector outlives the failure that is reported through it --');
const ownInitBody = bodyAfter(vcCode, 'async initialize()');
check('initialize() was found in the shipped source', typeof ownInitBody === 'string' && ownInitBody.length > 400);
const initCatch = ownInitBody ? bodyAfter(ownInitBody, '} catch (') : null;
check('initialize()\'s catch block was found', typeof initCatch === 'string' && initCatch.length > 100);
// The guarantee: the catch may record whatever it likes, but it may not drop
// the reference the recorded cause is read back through.
check('the catch does NOT null the detector it just recorded a cause on',
  initCatch !== null && !/this\.wakeWordDetector\s*=/.test(initCatch));
// Positive control. Without this the check above passes when the extractor
// returns a fragment too small to contain anything -- an absence proved by an
// instrument that cannot find a presence is not evidence.
const stopBody = bodyAfter(vcCode, 'stop() {');
check('control: the same search DOES find the assignment inside stop()',
  stopBody !== null && /this\.wakeWordDetector\s*=\s*null/.test(stopBody));
check('control: the catch body is large enough to have contained one',
  initCatch !== null && stopBody !== null && initCatch.length > stopBody.length / 4);
// `stop()` nulls the detector but leaves `wakeWordSetupFailed` set, so the flag1// is the durable record AFTER a stop -- not after a throw. The comment that1// used to sit here called that survival the REASON the flag exists. The peer1// then measured what it costs: on an insecure origin a stop() turned1// 'needs https' into 'unavailable' while health degraded honestly to blank.1// Right facts, inverted sign. Section 14 grades the repair; this pair still1// holds for a failure that never produced a verdict to preserve.
check('stop() does NOT clear wakeWordSetupFailed, so the flag outlives it',
  stopBody !== null && !/wakeWordSetupFailed\s*=/.test(stopBody));
// The behaviour that combination produces, asserted rather than reasoned about.
check('after a stop following a setup failure, the meter still says unavailable',
  status({ muted: false, wakeWordSetupFailed: true, wakeWordDetector: null }) === 'unavailable');
// --- 14. LIFETIME: what survives stop(), which section 13 could not see ------
//
// Sections 1-13 grade the function GIVEN a controller. This one grades the
// lifetimes of the two fields it reads, because a defect can live entirely in
// which field outlives which and be invisible to every check above.
//
// The peer measured it on 5.4.16 through window.Frost, both arms, same call:
//
//     insecure origin   'needs https' -> 'unavailable'    plausible, and wrong
//     healthy           'paused'      -> ''               blank, and honest
//
// stop() nulls the detector, so `unsupported` -- the specific, actionable
// verdict -- dies with it, while `wakeWordSetupFailed` survives and answers in
// its place. Only the actionable state was destroyed, and it was destroyed
// into something that still reads like a measurement. The healthy control is
// what makes that a defect rather than a shrug.
//
// Repaired by copying the verdict onto the controller, giving it the same
// lifetime as the flag that outranks it -- NOT by making stop() clear the
// flag, which would have matched the arms by discarding the useful answer.
console.log('  -- the actionable verdict outlives the detector that produced it --');
const afterStopInsecure = {
  muted: false, wakeWordSetupFailed: true,
  wakeWordUnsupported: 'insecure-context', wakeWordDetector: null,
};
const afterStopHealthy = {
  muted: false, wakeWordSetupFailed: false,
  wakeWordUnsupported: null, wakeWordDetector: null,
};
check('after stop() an insecure origin still reports the actionable cause',
  status(afterStopInsecure) === 'unsupported');
check('...and specifically does not decay into the vaguer answer',
  status(afterStopInsecure) !== 'unavailable');
check('CONTROL: health after the same call is blank, not a value',
  status(afterStopHealthy) === null);
// This one SURVIVES the mutant that deletes the copy, and that is not a bug in
// it -- the defect turns 'unsupported' into 'unavailable', which still differs
// from blank. It guards a different property (the arms never collapse onto one
// string) and is deliberately kept next to two checks that DO fail there, so
// nobody reads the trio as three witnesses to actionability. It is one.
check('the two post-stop arms stay distinguishable',
  status(afterStopInsecure) !== status(afterStopHealthy));
// Proves the copy is what carries it. Without this, the checks above pass for
// any reason at all and none of them names the mechanism.
check('CONTROL: remove only the copy and the measured defect returns exactly',
  status(Object.assign({}, afterStopInsecure, { wakeWordUnsupported: null })) === 'unavailable');
// 5.4.14 must not have been re-routed: while the detector is alive it decides.
check('a live detector still decides while it is present',
  status({ muted: false, wakeWordSetupFailed: false, wakeWordUnsupported: null,
    wakeWordDetector: detector({ unsupported: 'insecure-context' }) }) === 'unsupported');
// A cleared verdict must not outlive the attempt that produced it, or a
// successful retry renders a stale cause forever.
const retryInit = bodyAfter(vcCode, 'async initialize()');
check('initialize() clears the copy so a retry is not judged by the last attempt',
  retryInit !== null && /this\.wakeWordUnsupported\s*=\s*null/.test(retryInit));
const retryCatch = retryInit ? bodyAfter(retryInit, '} catch (') : null;
check('the catch copies the verdict while the detector is still there to ask',
  retryCatch !== null && /this\.wakeWordUnsupported\s*=/.test(retryCatch));
check('stop() does NOT clear the copy -- that is the entire point of it',
  stopBody !== null && !/this\.wakeWordUnsupported\s*=/.test(stopBody));
check('CONTROL: the same search over stop() DOES find the detector being nulled',
  stopBody !== null && /this\.wakeWordDetector\s*=\s*null/.test(stopBody));
console.log('\n' + checks + ' checks, ' + failed + ' failed\n');
process.exit(failed === 0 ? 0 : 1);
