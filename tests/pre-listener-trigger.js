'use strict';

/**
 * The speech-then-confirm trigger: settings, name matching, and the two
 * properties that make it safe to leave a microphone open.
 *
 * WHY THIS SUITE IS SHAPED THIS WAY
 *
 * The change replaces a wake-word model with an energy gate plus a Whisper
 * confirmation. Measured against its own ONNX graphs offline, the retired
 * model scored digital silence at 0.098 but ROOM TONE at 0.878 and hiss at
 * 0.855 -- so in a real room it fired on the room. Live, it fired 8 times in
 * 20 minutes, 6 of them with nobody speaking, and rejected the owner's
 * loudest recorded speech (RMS 0.335) at a score of 0.607. The distribution
 * is inverted, not merely mis-thresholded, so no dial could fix it.
 *
 * That history dictates what is worth asserting. Three failure modes here are
 * invisible to any test that only checks "the resolver returns 600":
 *
 *   1. THE TWO WINDOWS COLLAPSE. A later change notices that 600 and 1500 are
 *      "both the silence window" and shares one constant. Conversation turns
 *      then start truncating mid-sentence -- reopening #180's tuning -- and
 *      every naive test still passes because both values still resolve. So
 *      this suite asserts they are INDEPENDENT, and the mutation suite proves
 *      that assertion is not vacuous.
 *
 *   2. THE FEEDBACK LOOP. Frost's own text-to-speech says the word "Frost". A
 *      transcript matcher pointed at Frost's own output does not misfire
 *      occasionally, it matches correctly and re-triggers every reply. There
 *      are two sites in VoiceController.js that begin speaking, and a change
 *      applied to one and not the other reintroduces it. Both must route
 *      through one helper.
 *
 *   3. NOT-MEASURED PAINTED AS MEASURED. "Nothing was transcribed", "a
 *      transcript came back and did not contain the name", and "the request
 *      failed" are three different facts. The whole value of the surface the
 *      owner asked for -- "display what it hears" -- is that it can tell him
 *      which one happened. Folding them together makes a working listener and
 *      a dead one look identical.
 *
 * Source regions are extracted from the shipped files rather than
 * reimplemented. A copy of the logic always agrees with itself.
 */

const fs = require('fs');
const path = require('path');

const {
  TRIGGER_MODES,
  TRIGGER_MODE_DEFAULT,
  PRELISTENER_SILENCE_DEFAULT_MS,
  PRELISTENER_SILENCE_MIN_MS,
  PRELISTENER_SILENCE_MAX_MS,
  PRELISTENER_MIN_INTERVAL_MS,
  PRELISTENER_MAX_PER_MINUTE,
  PRELISTENER_SERVER_MAX_PER_MINUTE,
  CONVERSATION_TURN_MIN_REQUESTS,
  readTriggerMode,
  resolveTriggerMode,
  readPreListenerSilenceMs,
  resolvePreListenerSilenceMs,
} = require('../lib/preListener');

const {
  SILENCE_AFTER_SPEECH_DEFAULT_MS,
} = require('../lib/voiceTuning');

const matcher = require('../public/js/frost/frostNameMatch.js');

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log('  \u2713 ' + name);
  } else {
    failed += 1;
    console.log('  \u2717 ' + name);
    if (detail) console.log('      ' + detail);
  }
}

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const VC = read('public/js/frost/VoiceController.js');
const PL = read('public/js/frost/PreListener.js');
const FROST = read('public/js/frost/Frost.js');
const CONFIG_JS = read('public/js/frost/config.js');
const SERVER = read('server.js');
const ADMIN_HTML = read('public/admin/index.html');
const ADMIN_JS = read('public/js/admin.js');
const INDEX_HTML = read('public/index.html');
const TURN_ACOUSTICS = read('lib/turnAcoustics.js');

// ---------------------------------------------------------------------------
console.log('\ntwo windows, two jobs: they must not collapse into one');
// ---------------------------------------------------------------------------

// The headline assertion of this file.
//
// A pre-listener waits for two words; a conversation turn waits for a
// sentence. Same mechanism, different jobs. The owner ruled the shortening in
// explicitly as a NEW constant rather than a mutation of #180's tuning, so
// both numbers are pinned and their INDEPENDENCE is pinned separately -- a
// test that would still pass if someone collapsed them is not a test.
check('the conversation window is still 1500 ms -- #180 is not reopened',
  SILENCE_AFTER_SPEECH_DEFAULT_MS === 1500,
  'got ' + SILENCE_AFTER_SPEECH_DEFAULT_MS);

check('the pre-listener window is 600 ms',
  PRELISTENER_SILENCE_DEFAULT_MS === 600,
  'got ' + PRELISTENER_SILENCE_DEFAULT_MS);

check('the two windows are different numbers',
  PRELISTENER_SILENCE_DEFAULT_MS !== SILENCE_AFTER_SPEECH_DEFAULT_MS);

// Different VALUES is not the same claim as different CONSTANTS. Two modules
// could hold one shared number today and diverge tomorrow only by accident.
// Assert the pre-listener default is declared in lib/preListener.js as its own
// literal, and that the module does not import the conversation tuning at all.
//
// Comments are stripped first: lib/preListener.js DISCUSSES the conversation
// window at length, deliberately, and an assertion that fired on prose would
// punish the file for explaining itself.
const PRELISTENER_LIB = read('lib/preListener.js');
const PRELISTENER_CODE = PRELISTENER_LIB
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1');

check('CONTROL: the pre-listener default is declared in lib/preListener.js',
  /PRELISTENER_SILENCE_DEFAULT_MS\s*=\s*600/.test(PRELISTENER_CODE));

check('CONTROL: comment stripping left the code intact',
  /function readPreListenerSilenceMs/.test(PRELISTENER_CODE)
  && !/A pre-listener waits for two words/.test(PRELISTENER_CODE));

check('the pre-listener window is NOT derived from the conversation window',
  !/require\(['"]\.\/voiceTuning['"]\)/.test(PRELISTENER_CODE)
  && !/SILENCE_AFTER_SPEECH_DEFAULT_MS/.test(PRELISTENER_CODE));

// The client's copy must agree with the server's, or the admin panel tunes a
// number the browser never uses -- the exact defect #180's suite was written
// to catch on the other window.
check('the client default agrees with the server default',
  new RegExp('PRE_LISTENER_SILENCE_MS:\\s*' + PRELISTENER_SILENCE_DEFAULT_MS + '\\b').test(CONFIG_JS));

check('the client bounds agree with the server bounds',
  new RegExp('PRE_LISTENER_SILENCE_MIN_MS:\\s*' + PRELISTENER_SILENCE_MIN_MS + '\\b').test(CONFIG_JS)
  && new RegExp('PRE_LISTENER_SILENCE_MAX_MS:\\s*' + PRELISTENER_SILENCE_MAX_MS + '\\b').test(CONFIG_JS));

check('the client default trigger mode agrees with the server default',
  new RegExp("VOICE_TRIGGER_MODE:\\s*'" + TRIGGER_MODE_DEFAULT + "'").test(CONFIG_JS));

// ---------------------------------------------------------------------------
console.log('\nthe window: bounds, and reject rather than clamp');
// ---------------------------------------------------------------------------

check('bounds are ordered and the default sits inside them',
  PRELISTENER_SILENCE_MIN_MS < PRELISTENER_SILENCE_DEFAULT_MS
  && PRELISTENER_SILENCE_DEFAULT_MS < PRELISTENER_SILENCE_MAX_MS);

check('an absent value is not an error -- it means "use the default"',
  readPreListenerSilenceMs(undefined).state === 'absent'
  && readPreListenerSilenceMs('').state === 'absent'
  && readPreListenerSilenceMs(null).state === 'absent');

check('a value inside the range is accepted and returned as a number',
  readPreListenerSilenceMs('800').state === 'valid'
  && readPreListenerSilenceMs('800').value === 800);

// Both ends, stated as their own cases. An out-of-band value must FAIL the
// save rather than being stored and quietly resolved to the default at read
// time, which would leave the admin panel redisplaying a number that is not
// in force -- the operator would then tune against a value the system ignores.
check('below the minimum is REFUSED, not clamped',
  readPreListenerSilenceMs(String(PRELISTENER_SILENCE_MIN_MS - 1)).state === 'invalid');

check('above the maximum is REFUSED, not clamped',
  readPreListenerSilenceMs(String(PRELISTENER_SILENCE_MAX_MS + 1)).state === 'invalid');

check('the boundaries themselves are inside the range',
  readPreListenerSilenceMs(String(PRELISTENER_SILENCE_MIN_MS)).state === 'valid'
  && readPreListenerSilenceMs(String(PRELISTENER_SILENCE_MAX_MS)).state === 'valid');

check('non-numeric input is refused',
  readPreListenerSilenceMs('soon').state === 'invalid'
  && readPreListenerSilenceMs('600ms').state === 'invalid');

check('an absent key resolves to the default',
  resolvePreListenerSilenceMs({}) === PRELISTENER_SILENCE_DEFAULT_MS
  && resolvePreListenerSilenceMs(undefined) === PRELISTENER_SILENCE_DEFAULT_MS);

check('a stored key resolves to the stored value',
  resolvePreListenerSilenceMs({ voicePreListenerSilenceMs: '900' }) === 900);

// ---------------------------------------------------------------------------
console.log('\ntrigger mode: a closed set, and a default that switches the model off');
// ---------------------------------------------------------------------------

check('the mode set is exactly the three designed modes',
  Array.isArray(TRIGGER_MODES)
  && TRIGGER_MODES.length === 3
  && TRIGGER_MODES.includes('speech-then-confirm')
  && TRIGGER_MODES.includes('wake-word-model')
  && TRIGGER_MODES.includes('off'),
  JSON.stringify(TRIGGER_MODES));

// The retired model is RETAINED, not deleted. The owner ruled this as a
// setting rather than a removal so the change is reversible from the admin
// panel without a deploy, and so the evidence of how it failed survives.
check('the wake word model is still selectable -- retired, not deleted',
  TRIGGER_MODES.includes('wake-word-model'));

// This default deliberately departs from the house rule that an absent key
// resolves to the pre-upgrade behaviour. That rule protects a working
// feature; there is none here to protect.
check('an absent key defaults to speech-then-confirm, not the model',
  resolveTriggerMode({}) === 'speech-then-confirm'
  && resolveTriggerMode(undefined) === 'speech-then-confirm');

check('a stored mode is honoured',
  resolveTriggerMode({ voiceTriggerMode: 'wake-word-model' }) === 'wake-word-model'
  && resolveTriggerMode({ voiceTriggerMode: 'off' }) === 'off');

// Two properties, deliberately named in one check because one assertion
// covers both: an unrecognised mode is refused outright, and a legal mode in
// the wrong case is accepted and folded rather than refused.
//
// The case half used to be invisible. This check was named only for the
// refusal, so an audit searching for a case-folding guard found none and
// classified the property as undocumented-and-unguarded -- when in fact
// removing `.toLowerCase()` from readTriggerMode turns this very line red.
// A check that enforces more than its name says is not a safe kind of
// surplus: it hides coverage from exactly the review that goes looking for it.
check('an unrecognised mode is REFUSED, and a legal mode in any case is folded',
  readTriggerMode('always').state === 'invalid'
  && readTriggerMode('SPEECH-THEN-CONFIRM').state === 'valid');

check('an empty mode is absent, not invalid',
  readTriggerMode('').state === 'absent'
  && readTriggerMode(undefined).state === 'absent');

// ---------------------------------------------------------------------------
console.log('\nname matching: tolerant, bounded, and honest about both directions');
// ---------------------------------------------------------------------------

const m = (s) => matcher.matchFrostName(s);

check('the bare name matches',
  m('frost').matched === true && m('Frost').matched === true);

check('punctuation and surrounding words do not defeat it',
  m('Hey, Frost.').matched === true
  && m('frost?').matched === true
  && m('Okay Frost can you turn the lights on').matched === true);

// KNOWN, ACCEPTED FALSE ACCEPT. Whisper can render an English "frost" as
// `vorst` when its language detection swings Dutch, so the token stays in the
// accept set. The cost is that a genuine Dutch weather sentence containing
// "vorst" opens the panel. The owner has been told this directly; it is a
// deliberate trade, not an oversight, and it is asserted here so that
// removing it is a decision rather than an accident.
check('KNOWN FALSE ACCEPT: the Dutch rendering `vorst` matches',
  m('vorst').matched === true);

check('...and therefore a real Dutch weather sentence also matches',
  m('het vriest, er is vorst vannacht').matched === true);

// The other direction. These are the near-misses that make a loose rule
// useless, and each is a word that appears in ordinary speech.
check('`first` does not match',
  m('first').matched === false);
check('`forest` does not match',
  m('a walk in the forest').matched === false);
check('`voorst` does not match',
  m('voorst').matched === false);

// A bounded token list matches whole words only, so inflections are missed.
// Asserted rather than left implicit: this is a KNOWN FALSE REJECT and the
// display is what will tell us whether it matters in practice.
check('KNOWN FALSE REJECT: `frosty` does not match',
  m('frosty').matched === false);

// Three states, not two. `not-measured` must never be reported as `no-match`:
// one means the request produced nothing to score, the other means something
// was scored and rejected. The whole attribution surface rests on the
// difference.
check('nothing transcribed reports `not-measured`, NOT `no-match`',
  m('').matched === false && m('').reason === 'not-measured'
  && m('   ').reason === 'not-measured'
  && m(null).reason === 'not-measured');

check('a scored non-match reports `no-match`',
  m('turn the lights on').reason === 'no-match');

check('the two reasons are distinguishable',
  m('').reason !== m('turn the lights on').reason);

check('a match reports which token fired',
  m('Hey Frost').token === 'frost' && m('vorst').token === 'vorst');

// Accent folding. NFD plus combining-mark removal means a model that emits
// `frôst` or a decomposed `fro\u0301st` still matches -- the diacritic is
// noise from the transcriber, not a different word. Asserted as a MATCH,
// which is the designed behaviour: folding exists precisely so these are not
// silent misses.
check('combining marks are folded, so accented renderings still match',
  m('fr\u00f6st').matched === true && m('fro\u0301st').matched === true);

check('custom names match whole sequences, not the retired default or a partial name',
  matcher.matchFrostName('Hey Nova Ray, please open', 'Nova Ray').matched === true
  && matcher.matchFrostName('Hey Nova', 'Nova Ray').matched === false
  && matcher.matchFrostName('Hey Frost', 'Nova Ray').matched === false
  && matcher.matchFrostName('Hey supernova', 'Nova').matched === false);

check('custom names support accents, non-Latin letters and regex punctuation literally',
  matcher.matchFrostName('Hey \u00c9toile', '\u00c9toile').matched === true
  && matcher.matchFrostName('\u4f60\u597d \u5c0f\u96ea', '\u5c0f\u96ea').matched === true
  && matcher.matchFrostName('Hey Nova', 'N.va').matched === false
  && matcher.matchFrostName('anything', '.*').matched === false);

check('CONTROL: the matcher module actually exported something',
  typeof matcher.matchFrostName === 'function'
  && Array.isArray(matcher.NAME_TOKENS)
  && matcher.NAME_TOKENS.length > 0);

// ---------------------------------------------------------------------------
console.log('\nthe feedback loop: both speaking sites must pause both triggers');
// ---------------------------------------------------------------------------

// Locate the speaking transitions by index rather than asserting one regex,
// so that "the helper is mentioned somewhere" cannot pass on a missing call.
const speakingSites = [];
let at = VC.indexOf("_setState('isSpeaking', true)");
while (at !== -1) {
  speakingSites.push(at);
  at = VC.indexOf("_setState('isSpeaking', true)", at + 1);
}

check('CONTROL: the speaking transitions were found in VoiceController.js',
  speakingSites.length >= 2,
  'found ' + speakingSites.length);

// The realtime pipeline's audio-delta handler also flips this flag, but its
// session paused the trigger at connect time, so it is excluded by looking
// only at sites with a pause immediately above them. What must hold is that
// NO site pauses a single trigger source directly.
check('no speaking site pauses the detector directly',
  !/wakeWordDetector\.pause\(\);\s*\n\s*this\._setState\('isSpeaking', true\)/.test(VC));

check('the TTS speaking sites pause BOTH trigger sources',
  (VC.match(/this\._pauseTriggerSources\(\);\s*\n\s*this\._setState\('isSpeaking', true\)/g) || []).length === 2,
  'matched ' + ((VC.match(/this\._pauseTriggerSources\(\);\s*\n\s*this\._setState\('isSpeaking', true\)/g) || []).length));

// The helper itself. Indirection is only safe if the thing it points at does
// the whole job -- otherwise it is a way to LOSE the property, not keep it.
const pauseHelperAt = VC.indexOf('_pauseTriggerSources() {');
check('CONTROL: _pauseTriggerSources() was found',
  pauseHelperAt !== -1);
const pauseHelper = pauseHelperAt === -1 ? '' : VC.slice(pauseHelperAt, pauseHelperAt + 400);
check('_pauseTriggerSources() pauses the wake word detector',
  /wakeWordDetector\.pause\(\)/.test(pauseHelper));
check('_pauseTriggerSources() pauses the pre-listener',
  /preListener\.pause\(\)/.test(pauseHelper));

// Pause is not release. The pre-listener must keep the device across a spoken
// sentence, or every reply would flicker the browser's recording indicator
// and re-run permission checks.
const plPauseAt = PL.indexOf('\n  pause() {');
check('CONTROL: the pre-listener pause() was found',
  plPauseAt !== -1);
const plPause = plPauseAt === -1 ? '' : PL.slice(plPauseAt, plPauseAt + 1400);
check('the pre-listener pause() does NOT release the hub claim',
  plPause.length > 0 && !/release\(/.test(plPause));
check('the pre-listener pause() discards any capture in flight',
  /_chunks\s*=\s*\[\]/.test(plPause),
  'audio recorded up to the moment Frost starts speaking must not be sent');

// Mute is the master switch, and the one path that DOES release.
const suspendHelperAt = VC.indexOf('_suspendTriggerSources() {');
check('CONTROL: _suspendTriggerSources() was found',
  suspendHelperAt !== -1);
const suspendHelper = suspendHelperAt === -1 ? '' : VC.slice(suspendHelperAt, suspendHelperAt + 400);
check('_suspendTriggerSources() reaches the pre-listener',
  /preListener\.suspend\(\)/.test(suspendHelper));

const plSuspendAt = PL.indexOf('\n  suspend() {');
check('CONTROL: the pre-listener suspend() was found',
  plSuspendAt !== -1);
const plSuspend = plSuspendAt === -1 ? '' : PL.slice(plSuspendAt, plSuspendAt + 800);
check('the pre-listener suspend() DOES release the device',
  /_teardown\(|release\(/.test(plSuspend));

// Occurrence-counted. The presence form was true only by uniqueness: it
// asserted the helper is called somewhere in Frost.js and read that as proof
// MUTE calls it. A second call site -- a dismiss path, a shutdown path -- would
// satisfy the regex while mute itself stopped suspending anything.
const suspendCallSites = (FROST.match(/_suspendTriggerSources\(\)/g) || []).length;
check('CONTROL: the trigger-source suspend call was actually found in Frost.js',
  suspendCallSites > 0);
check('exactly one site in Frost.js suspends the trigger sources',
  suspendCallSites === 1,
  'found ' + suspendCallSites + '; with more than one, presence no longer '
  + 'identifies the mute path this check is named for');
check('mute in Frost.js routes through the trigger-source helper',
  /_suspendTriggerSources\(\)/.test(FROST));

// ---------------------------------------------------------------------------
console.log('\nthe four silent-failure hazards');
// ---------------------------------------------------------------------------

/*
 * These four properties were each described at length in a source comment and
 * asserted by nothing, which was established by measurement rather than by
 * reading: a mutant for each was run against this suite before these checks
 * existed, and all four SURVIVED with `0 failed` -- applied, and green.
 *
 * They share a shape. Every one of them leaves the application running with
 * every indicator reporting healthy, and delivers its failure later and
 * somewhere else. That shape is also what made them awkward to mutate, which
 * is why they were the ones left undefended: mutation cost and hazard severity
 * point the same way, so guarding whatever is convenient to guard
 * systematically misses whatever matters most.
 */

// --- 1. a state key must not alias a field that holds a live object --------
//
// _setState() does `this[key] = value`. A key that collides with an instance
// field replaces the object with a string. `this.preListener` becomes 'idle',
// the microphone is disarmed, and `isListening` goes on reporting true.

const setStateAt = VC.indexOf('_setState(key, value) {');
check('CONTROL: _setState() was found',
  setStateAt !== -1);
const setStateBody = setStateAt === -1 ? '' : VC.slice(setStateAt, setStateAt + 120);
check('CONTROL: _setState() really does assign this[key] -- the hazard is real',
  /this\[key\]\s*=\s*value/.test(setStateBody));

// Every literal key broadcast through _setState().
const singleKeys = [...VC.matchAll(/_setState\(\s*'([^']+)'/g)].map((x) => x[1]);

// ...and through _setStates({ ... }), which broadcasts several at once and
// carries EXACTLY the same hazard: the batch is applied with Object.assign, so
// a key naming an object field replaces that object just as destructively as
// `this[key] = value` does. Harvesting only the single form would mean the
// guard silently stopped covering whichever form the code actually uses --
// which is precisely what happened when the pre-listener's handler moved onto
// the batch form to fix the stuck "transcribing…" pill.
const batchKeys = [];
for (const block of VC.matchAll(/_setStates\(\{([\s\S]*?)\}\)/g)) {
  for (const k of block[1].matchAll(/(?:^|[\s{,])(\w+)\s*:/g)) batchKeys.push(k[1]);
}

const stateKeys = singleKeys.concat(batchKeys);
check('CONTROL: _setState() call sites were found',
  singleKeys.length > 10,
  'found ' + singleKeys.length);
check('CONTROL: _setStates() batch call sites were found',
  batchKeys.length > 0,
  'found none -- if the batch form is in use and this harvest sees nothing, '
  + 'every key it broadcasts is outside the collision guard below');
check('CONTROL: the pre-listener does broadcast a state of its own',
  stateKeys.includes('preListenerState'));

// Every instance field that is handed a constructed object.
const objectFields = [...VC.matchAll(/this\.(\w+)\s*=\s*new\s/g)].map((x) => x[1]);
check('CONTROL: the object-holding fields were found',
  objectFields.includes('preListener') && objectFields.includes('wakeWordDetector'),
  'found ' + objectFields.join(', '));

// Instrument sensitivity, not just instrument output. An empty intersection
// means nothing unless the intersection can be shown to fire when a collision
// is present -- a broken comparison and a clean codebase return the same
// answer. This feeds the detector a name that IS an object field.
check('CONTROL: the collision test fires when a collision exists',
  ['preListener'].filter((k) => objectFields.includes(k)).length === 1);

const aliasCollisions = stateKeys.filter((k) => objectFields.includes(k));
check('no broadcast state key aliases a field holding a live object',
  aliasCollisions.length === 0,
  'collides: ' + aliasCollisions.join(', '));

// --- 2. the pre-listener must not be resumed mid-conversation --------------
//
// While the panel is engaged the conversation recorder owns the turn. A
// pre-listener resumed alongside it puts two consumers on one utterance and
// buys a second transcription for every turn, charged to the NAS and to a
// budget the real turn needs.

const resumeAt = VC.indexOf('async resumeListening() {');
check('CONTROL: resumeListening() was found',
  resumeAt !== -1);
// Bounded at the detector branch, so this reads only the pre-listener arm and
// cannot accidentally satisfy itself from code further down the method.
const detectorArmAt = VC.indexOf('if (this.wakeWordDetector && this.wakeWordDetector.modelsLoaded)', resumeAt);
check('CONTROL: the pre-listener arm of resumeListening() was delimited',
  resumeAt !== -1 && detectorArmAt > resumeAt);
const resumeArm = detectorArmAt > resumeAt ? VC.slice(resumeAt, detectorArmAt) : '';
const resumeCallAt = resumeArm.indexOf('this.preListener.resume()');
check('CONTROL: the pre-listener resume call was located inside that arm',
  resumeCallAt !== -1);
const convGuardAt = resumeArm.indexOf('this.conversationActive');
check('the pre-listener is not resumed while a conversation is active',
  convGuardAt !== -1 && convGuardAt < resumeCallAt,
  'guard at ' + convGuardAt + ', resume at ' + resumeCallAt);
check('...and that guard returns rather than falling through to the resume',
  /if \(this\.conversationActive\) \{[\s\S]{0,160}?return;/.test(resumeArm));

// --- 3. the capture must carry pre-roll ------------------------------------
//
// If the recorder started when the energy gate tripped, the clip would begin
// partway through the first syllable. A bare "Frost" arrives as "ost" and
// never matches -- intermittently, and looking exactly like a deaf detector.

const prerollMatch = PL.match(/const PREROLL_MS = (\d+);/);
check('CONTROL: PREROLL_MS was located',
  prerollMatch !== null);
const PREROLL = prerollMatch ? Number(prerollMatch[1]) : NaN;
const maxCaptureMatch = PL.match(/const MAX_CAPTURE_MS = (\d+);/);
check('CONTROL: MAX_CAPTURE_MS was located',
  maxCaptureMatch !== null);
const MAX_CAPTURE = maxCaptureMatch ? Number(maxCaptureMatch[1]) : NaN;

// Only a zero floor is asserted, deliberately. Nobody has measured how much
// pre-roll this owner's onset actually needs, and a fabricated lower bound
// would be the same mistake as the wake-word threshold: a number with the
// authority of a test and no evidence underneath it. Zero is the claim the
// comment actually makes, so zero is what is guarded.
check('the capture carries pre-roll, so the onset is not clipped',
  PREROLL > 0,
  'PREROLL_MS = ' + PREROLL);
check('the pre-roll is bounded by the hard capture ceiling',
  PREROLL < MAX_CAPTURE,
  PREROLL + ' vs ' + MAX_CAPTURE);
check('the recycle timer is actually driven by PREROLL_MS',
  /\},\s*PREROLL_MS\)/.test(PL));

// --- 4. the hub claim must not evict another consumer ----------------------
//
// AudioHub keys claims by consumer id. Reusing another consumer's id does not
// claim alongside it, it replaces it -- so the pre-listener would silently
// take the conversation recorder's device out from under it.

const plConsumerMatch = PL.match(/const AUDIO_CONSUMER_ID = '([^']+)';/);
check('CONTROL: the pre-listener consumer id was located',
  plConsumerMatch !== null);
const PL_CONSUMER_ID = plConsumerMatch ? plConsumerMatch[1] : null;

// Enumerated from the directory rather than from a remembered list, so a new
// consumer added in a future file is compared against without anyone
// remembering to add it here.
const FROST_DIR = path.join(ROOT, 'public', 'js', 'frost');
const otherConsumerIds = fs.readdirSync(FROST_DIR)
  .filter((f) => f.endsWith('.js') && f !== 'PreListener.js')
  .flatMap((f) => [...fs.readFileSync(path.join(FROST_DIR, f), 'utf8')
    .matchAll(/[A-Z_]*CONSUMER_ID\s*=\s*'([^']+)'/g)].map((x) => x[1]));
check('CONTROL: other consumer ids were found to compare against',
  otherConsumerIds.length >= 3,
  'found ' + otherConsumerIds.join(', '));
// Sensitivity again: an id known to be taken must be reported as taken, or
// "not in the list" is indistinguishable from "the list is wrong".
check('CONTROL: the comparison detects an id that IS already taken',
  otherConsumerIds.includes('recorder'));
check('the pre-listener claims the hub under an id no other consumer uses',
  PL_CONSUMER_ID !== null && !otherConsumerIds.includes(PL_CONSUMER_ID),
  PL_CONSUMER_ID + ' vs ' + otherConsumerIds.join(', '));

// ---------------------------------------------------------------------------
console.log('\nno third path opens the panel');
// ---------------------------------------------------------------------------

// The owner verified there are exactly two writers of the panel's `open`
// class, and ruled that this design must not add a third. The pre-listener
// routes into the existing onWakeWord entry instead.
const openWriters = (FROST.match(/classList\.add\('open'\)/g) || []).length
  + (read('public/js/app.js').match(/classList\.add\('open'\)/g) || []).length;
check('CONTROL: the `open` writers were actually found',
  openWriters > 0);
check('there are still exactly two paths that add the `open` class',
  openWriters === 2,
  'found ' + openWriters);
// Stricter than the panel property it was written for: this forbids every
// use of classList in PreListener.js, not merely the `open` class. That is
// the intended rule -- the pre-listener is a headless capture path and owns
// no DOM state -- but the old name claimed only the narrower property, so a
// legitimate future classList use would have failed a check whose message
// pointed at panel-opening and misdirected whoever had to read it.
check('PreListener.js touches no DOM classes at all, not just the `open` class',
  !/classList/.test(PL));
check('the pre-listener trigger routes into the existing onWakeWord entry',
  /this\.onWakeWord\(verdict\)/.test(VC));

// ---------------------------------------------------------------------------
console.log('\nthe transcription request');
// ---------------------------------------------------------------------------

// Forced, not auto-detected. Whisper's language detection is least reliable
// on the shortest input it will ever see, and a two-word name is exactly
// that. The owner confirms he pronounces the name the English way.
check("the pre-listener forces language 'en'",
  /language:\s*'en'/.test(PL));

// tests/transcribe-source-census.js asserts both directions of this
// separately; here it is pinned as a property of the pre-listener itself,
// because a caller that does not name itself makes every row it produces
// indistinguishable from a conversation turn.
check('the pre-listener names itself as the source',
  /source:\s*'frost-pre-listener'/.test(PL));
check('the source is declared server-side too',
  /'frost-pre-listener'/.test(TURN_ACOUSTICS));

// A dropped hallucination is not a match and is not an empty transcript.
//
// Occurrence-counted. The presence form asserted only that the branch exists,
// not that it is the single place a filtered result is handled. A second
// `if (data.filtered)` elsewhere in the file -- one that fell through to the
// matcher instead of returning -- would leave this green.
const filteredBranches = (PL.match(/if \(data\.filtered\)/g) || []).length;
check('CONTROL: the filtered-transcript branch was actually found',
  filteredBranches > 0);
check('exactly one branch in PreListener.js handles a filtered transcript',
  filteredBranches === 1,
  'found ' + filteredBranches + '; a second handler could route past the return');
check('a server-filtered transcript never reaches the matcher',
  /if \(data\.filtered\)/.test(PL));

// A failed request is not a non-match. Reporting it as one would put a dead
// backend and a silent room in the same bucket.
//
// Occurrence-counted. The presence form asserted the literal exists somewhere
// in PreListener.js, not that it is reached on the failure path. A second
// `transcribe-failed` -- in a log line, a comment, an unrelated branch -- would
// satisfy it while the failure path stopped emitting the reason entirely.
const transcribeFailedSites = (PL.match(/transcribe-failed/g) || []).length;
check('CONTROL: the instrument-failure reason literal was actually found',
  transcribeFailedSites > 0);
check('exactly one site emits the instrument-failure reason',
  transcribeFailedSites === 1,
  'found ' + transcribeFailedSites + '; presence alone stops identifying the '
  + 'failure path once the literal appears more than once');
check('a failed request is reported as an instrument failure',
  /transcribe-failed/.test(PL));
check('a missing matcher script is reported, not treated as no-match',
  /matcher-missing/.test(PL));

// Rate bounds, enforced client-side regardless of room behaviour. aiLimiter
// is 30 requests/minute SHARED ACROSS EVERY /api/ai ROUTE, so an unbounded
// pre-listener in a talkative room can starve the conversation turn that
// matters -- Frost going silent while appearing healthy.
check('a minimum interval between transcriptions is enforced',
  PRELISTENER_MIN_INTERVAL_MS > 0 && /_lastSendAt/.test(PL));
check('a per-minute ceiling is enforced',
  PRELISTENER_MAX_PER_MINUTE > 0 && /_sendTimes/.test(PL));
// Named for what it is rather than for a relationship that no longer exists.
// This used to read "leaves headroom under aiLimiter (30/min, shared)", which
// stopped being true when the pre-listener moved to its own pool -- the bound
// is still worth having as an absolute ceiling on speculative work, but it is
// no longer a share of anything. The number is unchanged; only the claim is.
check('the ceiling is a sane absolute bound on speculative work',
  PRELISTENER_MAX_PER_MINUTE <= 15,
  'got ' + PRELISTENER_MAX_PER_MINUTE);

/*
 * The interval is NOT the rate limit, and the comment that says so is tied to
 * the constant here.
 *
 * lib/preListener.js used to state that 2000ms "caps the pre-listener at
 * 30/minute on its own". True arithmetic, wrong conclusion, and it produced
 * that wrong conclusion in the two people most familiar with the file during
 * an argument about rate limits -- because both were reasoning from the prose,
 * and there was no assertion to reason from instead.
 *
 * So the prose now states the arithmetic explicitly and this derives the same
 * arithmetic from the constant. The comment cannot drift away from the code
 * without going red, which is the only thing that distinguishes a guard from
 * a well-written paragraph.
 *
 * Matched against unwrapped prose, not the raw file. A JSDoc line break puts
 * `\n * ` in the middle of any sentence long enough to matter, so a regex run
 * over the raw text would find nothing and -- without the control below --
 * would have reported that as "no claim to check" rather than as a broken
 * instrument. It did exactly that on the first run here.
 */
const PRELISTENER_LIB_PROSE = PRELISTENER_LIB
  .replace(/\r\n/g, '\n')
  .replace(/\n\s*\*\s?/g, ' ')
  .replace(/\s+/g, ' ');
const intervalClaim = PRELISTENER_LIB_PROSE.match(/(\d+)\/(\d+) permits (\d+) sends per minute/);
check('CONTROL: the interval claim was located in the comment',
  intervalClaim !== null);
// Sensitivity: the regex must be shown to reject a WRONG rendering, or a
// pattern that matches anything numeric proves nothing about this one.
check('CONTROL: the claim pattern does not match arbitrary text',
  !/(\d+)\/(\d+) permits (\d+) sends per minute/.test('60000 divided by 2000 is 30 per minute'));
const [, claimWindow, claimInterval, claimRate] = intervalClaim || [, '0', '0', '0'];
check('the comment\'s window is the real one-minute window',
  Number(claimWindow) === 60000,
  'comment says ' + claimWindow);
check('the comment\'s interval is the constant actually shipped',
  Number(claimInterval) === PRELISTENER_MIN_INTERVAL_MS,
  'comment says ' + claimInterval + ', constant is ' + PRELISTENER_MIN_INTERVAL_MS);
check('the comment\'s arithmetic is correct',
  Number(claimRate) === Number(claimWindow) / Number(claimInterval),
  claimWindow + '/' + claimInterval + ' != ' + claimRate);

// The claim the comment actually makes: the interval is never the binding
// bound. If it ever became the lower of the two, the enforced ceiling would
// silently stop being PRELISTENER_MAX_PER_MINUTE and every statement about
// the budget written against that number would be describing nothing.
check('the interval is not the binding constraint -- the per-minute cap is',
  Number(claimRate) > PRELISTENER_MAX_PER_MINUTE,
  'interval permits ' + claimRate + ', cap is ' + PRELISTENER_MAX_PER_MINUTE);
check('the enforced ceiling is therefore the lower of the two',
  Math.min(Number(claimRate), PRELISTENER_MAX_PER_MINUTE) === PRELISTENER_MAX_PER_MINUTE);
// Both bounds, not one: _maySend() has to refuse on either, or the pairing
// the comment describes is not what the code does.
check('CONTROL: _maySend() was found',
  PL.includes('_maySend(now) {'));
const maySendAt = PL.indexOf('_maySend(now) {');
const maySend = maySendAt === -1 ? '' : PL.slice(maySendAt, maySendAt + 400);
check('_maySend() enforces the interval AND the per-minute cap together',
  /PRE_LISTENER_MIN_INTERVAL_MS/.test(maySend)
  && /PRE_LISTENER_MAX_PER_MINUTE/.test(maySend));

// ---------------------------------------------------------------------------
console.log('\na speculative consumer cannot starve a committed one');

// The client bounds above are ADVISORY. Two tabs honour them independently, a
// stale cached bundle honours whatever it shipped with, and any client bug
// removes them. So the budget invariant is expressed against what the SERVER
// can be forced into, not against what a well-behaved client promises.
//
// This is deliberately a property and not a constant comparison. Asserting
// PRELISTENER_MIN_INTERVAL_MS === 2000 would pass forever and defend nothing;
// this goes red if anyone points the pre-listener back at the shared pool,
// lowers the interval, or adds a sixth consumer to aiLimiter.

const AI_LIMITER_MAX = (() => {
  const m = SERVER.match(/const aiLimiter = rateLimit\(\{[\s\S]{0,200}?max:\s*(\d+)/);
  return m ? Number(m[1]) : null;
})();
check('CONTROL: aiLimiter\'s ceiling was actually located in server.js',
  AI_LIMITER_MAX !== null, 'the regex found nothing, so every number below would be a guess');
check('aiLimiter is still the 30/min this invariant was computed against',
  AI_LIMITER_MAX === 30, 'got ' + AI_LIMITER_MAX);

// The turn cost must be TRUE, not merely declared. Derive it from the routes
// one real turn actually touches -- transcribe, chat, tts -- so that a later
// edit understating it is caught here rather than quietly weakening every
// assertion built on it. Asserted present in server.js, because a constant
// describing routes that do not exist describes nothing.
const TURN_ROUTES = ['transcribe', 'chat', 'tts'];
const turnRoutesPresent = TURN_ROUTES
  .filter((r) => new RegExp("app\\.post\\('/api/ai/" + r + "'").test(SERVER));
check('CONTROL: every route a conversation turn uses was located',
  turnRoutesPresent.length === TURN_ROUTES.length,
  'found ' + turnRoutesPresent.join(', '));
check('the declared turn cost matches the routes a turn really touches',
  CONVERSATION_TURN_MIN_REQUESTS === turnRoutesPresent.length,
  'declared ' + CONVERSATION_TURN_MIN_REQUESTS + ', routes ' + turnRoutesPresent.length);

// Enumerate the routes drawing on the shared pool, so adding one is visible.
const SHARED_POOL_ROUTES = (SERVER.match(/app\.post\('\/api\/ai\/[a-z-]+', aiLimiter,/g) || []);
check('CONTROL: the shared-pool route enumeration found routes',
  SHARED_POOL_ROUTES.length > 0);
check('the pre-listener\'s transcription path is NOT on the shared pool',
  !/app\.post\('\/api\/ai\/transcribe', aiLimiter,/.test(SERVER)
  && /app\.post\('\/api\/ai\/transcribe', transcribeLimiter,/.test(SERVER));

check('a dedicated limiter exists with its own bounded budget',
  /const preListenerLimiter = rateLimit\(\{/.test(SERVER)
  && /max:\s*PRELISTENER_SERVER_MAX_PER_MINUTE/.test(SERVER));

check('the server enforces exactly what the client promises',
  PRELISTENER_SERVER_MAX_PER_MINUTE === PRELISTENER_MAX_PER_MINUTE,
  'two different numbers would make one of them a lie');

check('the dispatcher routes ONLY the declared pre-listener source off the shared pool',
  /req\.body\.source === PRE_LISTENER_SOURCE/.test(SERVER)
  && /return preListenerLimiter\(req, res, next\);/.test(SERVER));

// Occurrence-counted, not presence-tested. The old form asserted that the
// string `return aiLimiter(req, res, next);` appeared SOMEWHERE in a 3,300-line
// server.js and read that as proof it was the dispatcher's fall-through. It was
// true only because the string happened to be unique, and nothing asserted the
// uniqueness. A second `return aiLimiter(req, res, next);` added anywhere in
// the file -- a different route, a different guard -- would leave this green
// while the property it names quietly stopped being established.
const committedFallThroughs =
  (SERVER.match(/return aiLimiter\(req, res, next\);/g) || []).length;
check('CONTROL: the committed-pool fall-through was actually found',
  committedFallThroughs > 0,
  'zero would make the count assertion below vacuous rather than failing');
check('exactly one site falls through to the COMMITTED pool',
  committedFallThroughs === 1,
  'found ' + committedFallThroughs + '; more than one and this check no longer '
  + 'identifies the dispatcher branch it is named for');
check('an unknown or absent source falls through to the COMMITTED pool',
  /return aiLimiter\(req, res, next\);/.test(SERVER),
  'failing open the other way would let anything claim the speculative exemption');

// DELETED HERE: two budget-arithmetic checks, `sustained speculative load
// leaves a complete conversation turn affordable` and `a chunked answer is
// still affordable under sustained speculative load`.
//
// They were not wrong; they were unfalsifiable by their own subject. Both
// derived a margin from
//
//   speculativeDrawOnSharedPool = <transcribe on transcribeLimiter> ? 0 : 30
//
// which, once separation landed, is binary. With the dedicated route present
// the draw is 0, the margin is the whole of aiLimiter's 30, and the checks
// reduce to `30 >= 3` and `30 >= 8`. No edit to CONVERSATION_TURN_MIN_REQUESTS
// -- the constant both names -- can redden them; it could be raised to 25 and
// both stay green. The only mutation that reddened them was removing the
// dedicated route, and that is caught, by construction rather than by
// arithmetic, by:
//
//   'the pre-listener's transcription path is NOT on the shared pool'
//
// which is now the sole carrier of that property.
//
// Budget COMPETITION between the speculative and committed consumers ended at
// separation. These checks were the last place still modelling it, and a name
// promising budget arithmetic that no longer happens is worse than no check:
// it reports on a mechanism the architecture removed. Tightening the bound was
// considered and rejected -- an invented threshold with a test's authority and
// nothing measured underneath is the pre-roll `>= 500 ms` mistake.

// ---------------------------------------------------------------------------
console.log('\nboth options surface in the admin panel');
// ---------------------------------------------------------------------------

check('the trigger mode has a control',
  /id="int-voice-trigger-mode"/.test(ADMIN_HTML));
check('the pre-listener window has a control',
  /id="int-prelistener-silence"/.test(ADMIN_HTML));

// The control's bounds must match the server's, or the browser refuses a
// value the server would accept, or worse, accepts one it will reject.
check('the window control advertises the server bounds',
  new RegExp('id="int-prelistener-silence"[^>]*min="' + PRELISTENER_SILENCE_MIN_MS + '"').test(ADMIN_HTML)
  && new RegExp('id="int-prelistener-silence"[^>]*max="' + PRELISTENER_SILENCE_MAX_MS + '"').test(ADMIN_HTML));

check('the window control advertises the default as its placeholder',
  new RegExp('id="int-prelistener-silence"[^>]*placeholder="' + PRELISTENER_SILENCE_DEFAULT_MS + '"').test(ADMIN_HTML));

// Every legal mode must be offered, or a mode becomes unreachable from the
// panel and the retirement stops being reversible without a deploy.
TRIGGER_MODES.forEach((mode) => {
  check('the panel offers the `' + mode + '` mode',
    new RegExp('<option value="' + mode + '"').test(ADMIN_HTML));
});

// An empty option is how "absent" is expressed. Without it the operator
// cannot return a deployment to the migration default once they have saved.
check('the panel offers an empty option meaning "use the default"',
  /id="int-voice-trigger-mode"[\s\S]{0,400}<option value=""/.test(ADMIN_HTML));

check('the panel LOADS both values',
  /int-voice-trigger-mode'\)\.value\s*=\s*data\.voiceTriggerMode/.test(ADMIN_JS)
  && /int-prelistener-silence'\)\.value\s*=\s*data\.voicePreListenerSilenceMs/.test(ADMIN_JS));

check('the panel SAVES both values',
  /voiceTriggerMode:\s*document\.getElementById\('int-voice-trigger-mode'\)/.test(ADMIN_JS)
  && /voicePreListenerSilenceMs:\s*document\.getElementById\('int-prelistener-silence'\)/.test(ADMIN_JS));

// The save key and the read key must be the same string, or the panel writes
// a setting nothing ever reads -- silent, and indistinguishable from the
// feature simply not working.
check('the save key matches the key the resolver reads',
  /voicePreListenerSilenceMs/.test(PRELISTENER_LIB)
  && /'voicePreListenerSilenceMs' in body/.test(SERVER));

check('the server validates both keys on save',
  /'voiceTriggerMode' in body/.test(SERVER)
  && /'voicePreListenerSilenceMs' in body/.test(SERVER));

check('the server publishes both to the client config',
  /voiceTriggerMode:\s*resolveTriggerMode\(int\)/.test(SERVER)
  && /preListenerSilenceMs:\s*resolvePreListenerSilenceMs\(int\)/.test(SERVER));

// ---------------------------------------------------------------------------
console.log('\nthe "what it heard" surface');
// ---------------------------------------------------------------------------

// BLANK MEANS NOT MEASURED. Painting a plausible-looking zero over an absence
// is the discipline failure this whole investigation kept running into.
check('a null result hides the surface rather than showing an empty transcript',
  /if \(!result\) \{[^}]*display\s*=\s*'none'/.test(FROST));

check('a pending transcription is its own state, not an empty transcript',
  /result\.pending/.test(FROST) && /transcribing/.test(FROST));

check('a server-filtered transcript is shown as discarded, not as a non-match',
  /result\.filtered/.test(FROST) && /discarded/.test(FROST));

check('`not-measured` has its own wording',
  /not-measured/.test(FROST) && /nothing transcribed/.test(FROST));

check('an instrument failure is visibly distinct from a non-match',
  /result\.ok === false/.test(FROST));

// ---------------------------------------------------------------------------
console.log('\nassets: the new scripts are actually loaded');
// ---------------------------------------------------------------------------

// The matcher is a classic script and the pre-listener is an ES module
// imported by VoiceController. If the classic script is missing from the page
// the pre-listener reports `matcher-missing` rather than failing silently --
// but it still never triggers, so the load is asserted here.
check('frostNameMatch.js is loaded as a classic script',
  /<script src="\/js\/frost\/frostNameMatch\.js\?v=\d+"><\/script>/.test(INDEX_HTML));

check('it is loaded BEFORE the Frost module',
  INDEX_HTML.indexOf('frostNameMatch.js') !== -1
  && INDEX_HTML.indexOf('frostNameMatch.js') < INDEX_HTML.indexOf('/js/frost/Frost.js'));

check('PreListener.js is imported by VoiceController',
  /import \{ PreListener[^}]*\} from '\.\/PreListener\.js\?v=\d+'/.test(VC));

// A module graph that loads two copies of config.js would give the
// pre-listener and the conversation different settings objects, so every
// importer must agree on the version.
const configVersions = new Set();
[VC, FROST, PL].forEach((src) => {
  const found = src.match(/config\.js\?v=(\d+)/g) || [];
  found.forEach((f) => configVersions.add(f));
});
check('CONTROL: config.js imports were found',
  configVersions.size > 0);
check('every importer of config.js agrees on one version',
  configVersions.size === 1,
  Array.from(configVersions).join(', '));

console.log('\n' + (passed + failed) + ' checks, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
