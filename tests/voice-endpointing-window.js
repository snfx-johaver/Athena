'use strict';

/**
 * The end-of-utterance window: default, bounds, validation, and the claim that
 * the setting is actually HONOURED.
 *
 * WHY THIS SUITE IS SHAPED THIS WAY.
 *
 * The defect being fixed is "Frost cuts me off when I am still speaking". The
 * fix is a bigger default plus an admin setting. Both halves have a failure
 * mode that every naive test passes:
 *
 *   - the default is raised in the comment but not in the code, so nothing
 *     changes and the PR ships a documentation edit;
 *   - the setting is plumbed end to end but the recorder reads a module-scope
 *     constant captured before /api/ai/config ever resolved, so the admin row
 *     writes a value that is never used and the operator tunes against
 *     nothing.
 *
 * Neither is visible from "the resolver returns the right number". So this
 * suite asserts the default is NOT the old value, and EXECUTES the recorder's
 * real decision logic -- lifted out of VoiceController.js, not reimplemented
 * here -- against two different configured windows to prove the stop time
 * moves with the setting.
 *
 * Reimplementing the comparison would be the classic tautology: a copy of the
 * logic always agrees with itself. The region is extracted from the shipped
 * file so that deleting the feature breaks this suite.
 */

const fs = require('fs');
const path = require('path');

const {
  SILENCE_AFTER_SPEECH_DEFAULT_MS,
  SILENCE_AFTER_SPEECH_MIN_MS,
  SILENCE_AFTER_SPEECH_MAX_MS,
  RECORDER_MAX_TIMER_MS,
  readSilenceAfterSpeechMs,
  resolveSilenceAfterSpeechMs,
  readFollowUpSeconds,
  resolveFollowUpSeconds,
} = require('../lib/voiceTuning');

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
const CONFIG_JS = read('public/js/frost/config.js');
const SERVER = read('server.js');
const ADMIN_HTML = read('public/admin/index.html')
  .replace(/<span data-assistant-name>([^<]*)<\/span>/g, '$1');
const ADMIN_JS = read('public/js/admin.js');
const TUNING = read('lib/voiceTuning.js');

// ---------------------------------------------------------------------------
console.log('\nthe default moved, and moved to a defensible number');
// ---------------------------------------------------------------------------

// The single most important assertion in this file. A PR that rewrites the
// comment, adds the setting, wires the admin row, and leaves the default at
// 900 satisfies every other check here while shipping none of the fix.
check('the default is no longer the 900ms that cut the owner off',
  SILENCE_AFTER_SPEECH_DEFAULT_MS !== 900,
  'still 900');

check('the default clears the ~500ms clause gap by at least 2x',
  SILENCE_AFTER_SPEECH_DEFAULT_MS >= 1000,
  'default=' + SILENCE_AFTER_SPEECH_DEFAULT_MS);

check('the default is inside its own advertised range',
  SILENCE_AFTER_SPEECH_DEFAULT_MS >= SILENCE_AFTER_SPEECH_MIN_MS
  && SILENCE_AFTER_SPEECH_DEFAULT_MS <= SILENCE_AFTER_SPEECH_MAX_MS);

// The bound is derived from the max timer, so it has to be checked against the
// max timer rather than against a number repeated in a comment.
check('the ceiling leaves the silence path able to fire before the max timer',
  SILENCE_AFTER_SPEECH_MAX_MS < RECORDER_MAX_TIMER_MS,
  'max=' + SILENCE_AFTER_SPEECH_MAX_MS + ' timer=' + RECORDER_MAX_TIMER_MS);

// ...and the max timer this file claims must be the one the recorder actually
// uses, or the bound above is derived from a number that no longer exists.
const maxTimerInSource = /setTimeout\(\s*\(\)\s*=>\s*this\._stopRecorder\('maxTimer'\)\s*,\s*(\d+)\s*\)/.exec(VC);
check('the max timer named here is the max timer VoiceController really sets',
  !!maxTimerInSource && Number(maxTimerInSource[1]) === RECORDER_MAX_TIMER_MS,
  maxTimerInSource ? 'source=' + maxTimerInSource[1] : 'max timer call site not found');

// ---------------------------------------------------------------------------
console.log('\nthe server default and the client default cannot drift apart');
// ---------------------------------------------------------------------------

// This pair has caused a real shipped bug before: the comment above
// wakeWordThreshold in server.js records the server fallback silently
// overwriting the client's default, producing random wake-word fires. The two
// files cannot share a module (ESM in the browser, CommonJS on the server), so
// the only thing standing between them is this assertion.
const clientDefault = /SILENCE_AFTER_SPEECH_MS:\s*(\d+)/.exec(CONFIG_JS);
check('config.js states a client-side default',
  !!clientDefault, 'not found in config.js');
check('the client default equals the server default',
  !!clientDefault && Number(clientDefault[1]) === SILENCE_AFTER_SPEECH_DEFAULT_MS,
  clientDefault ? 'client=' + clientDefault[1] + ' server=' + SILENCE_AFTER_SPEECH_DEFAULT_MS : '');

const clientMin = /SILENCE_AFTER_SPEECH_MIN_MS:\s*(\d+)/.exec(CONFIG_JS);
const clientMax = /SILENCE_AFTER_SPEECH_MAX_MS:\s*(\d+)/.exec(CONFIG_JS);
check('the client mirrors the server bounds exactly',
  !!clientMin && !!clientMax
  && Number(clientMin[1]) === SILENCE_AFTER_SPEECH_MIN_MS
  && Number(clientMax[1]) === SILENCE_AFTER_SPEECH_MAX_MS);

// ---------------------------------------------------------------------------
console.log('\nabsent is not invalid, and nothing is migrated onto disk');
// ---------------------------------------------------------------------------

check('an absent key resolves to the default',
  resolveSilenceAfterSpeechMs({}) === SILENCE_AFTER_SPEECH_DEFAULT_MS);
check('a missing integrations object resolves to the default',
  resolveSilenceAfterSpeechMs(undefined) === SILENCE_AFTER_SPEECH_DEFAULT_MS);
check('an empty string means "use the default", not "broken"',
  readSilenceAfterSpeechMs('').state === 'absent');
check('absent and invalid are different verdicts',
  readSilenceAfterSpeechMs(undefined).state === 'absent'
  && readSilenceAfterSpeechMs('12').state === 'invalid');

// The read path must never write. A resolver that touched settings.json would
// migrate the key onto disk on first read, which is exactly what the last
// deploy gate checked for and forbade.
check('the resolver cannot write to disk (it never loads fs)',
  !/require\(\s*['"]fs['"]\s*\)/.test(TUNING));

// ---------------------------------------------------------------------------
console.log('\nthe range is enforced on BOTH sides, and is not over-strict');
// ---------------------------------------------------------------------------

// Two-sided by construction. The first three arms fail if the clamp is absent;
// the last two fail if the clamp is so aggressive it refuses legal values --
// which would look identical to "working" in a one-sided test.
check('a value below the floor is refused',
  readSilenceAfterSpeechMs(SILENCE_AFTER_SPEECH_MIN_MS - 1).state === 'invalid');
check('a value above the ceiling is refused',
  readSilenceAfterSpeechMs(SILENCE_AFTER_SPEECH_MAX_MS + 1).state === 'invalid');
check('an absurd value (30s hang) is refused',
  readSilenceAfterSpeechMs(30000).state === 'invalid');
check('the floor itself is ACCEPTED',
  readSilenceAfterSpeechMs(SILENCE_AFTER_SPEECH_MIN_MS).state === 'valid');
check('the ceiling itself is ACCEPTED',
  readSilenceAfterSpeechMs(SILENCE_AFTER_SPEECH_MAX_MS).state === 'valid');
check('an ordinary in-range value is accepted and returned unchanged',
  readSilenceAfterSpeechMs('2000').state === 'valid'
  && readSilenceAfterSpeechMs('2000').value === 2000);

// Refused, not silently coerced. parseInt('1500abc') is 1500, which would have
// accepted a typo as if it had been typed deliberately.
check('a trailing-garbage number is refused rather than truncated',
  readSilenceAfterSpeechMs('1500abc').state === 'invalid');
check('a non-number is refused',
  readSilenceAfterSpeechMs('soon').state === 'invalid');
check('a fractional millisecond is refused',
  readSilenceAfterSpeechMs('1500.5').state === 'invalid');

// Reject, never clamp: an out-of-range stored value must not become a third
// number that neither the operator nor the code ever chose.
check('an out-of-range STORED value falls back to the default, not to the bound',
  resolveSilenceAfterSpeechMs({ voiceSilenceAfterSpeechMs: '99999' })
    === SILENCE_AFTER_SPEECH_DEFAULT_MS);
check('a valid stored value is what the client is told to use',
  resolveSilenceAfterSpeechMs({ voiceSilenceAfterSpeechMs: '2400' }) === 2400);
check('follow-up defaults to eight seconds and accepts a configured value',
  resolveFollowUpSeconds({}) === 8 && resolveFollowUpSeconds({ voiceFollowUpSeconds: '12' }) === 12);
check('follow-up rejects malformed and out-of-range values',
  ['0', '31', '1.5', '8x', true].every(value => readFollowUpSeconds(value).state === 'invalid'));

// ---------------------------------------------------------------------------
console.log('\nthe setting is HONOURED: the real decision logic, executed');
// ---------------------------------------------------------------------------

/**
 * Lift the recorder's endpointing decision out of the shipped file.
 *
 * Deliberately extracted rather than reimplemented. A local copy of the
 * comparison would agree with itself forever, including after someone deletes
 * the feature from VoiceController.js.
 */
function extractDecision(source) {
  const lines = source.split('\n');
  const start = lines.findIndex((l) => l.includes('const afterSpeechMs = VOICE_CONFIG.SILENCE_AFTER_SPEECH_MS;'));
  if (start === -1) return null;
  let depth = 0;
  let seenIf = false;
  const out = [];
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    out.push(line);
    if (line.includes('if (silentFor > window)')) seenIf = true;
    if (seenIf) {
      for (const ch of line) {
        if (ch === '{') depth += 1;
        else if (ch === '}') depth -= 1;
      }
      if (depth === 0) break;
    }
  }
  return out.join('\n');
}

const decision = extractDecision(VC);

// CONTROL. Without this, every arm below would "pass" against an empty body:
// no stop would ever be recorded and "the windows differ" would be satisfied
// by two identical nothings.
check('CONTROL: the decision region was actually found in VoiceController.js',
  !!decision && decision.includes('_stopRecorder') && decision.includes('silentFor'),
  decision ? 'region too small' : 'anchor not found');

/**
 * Run the extracted region at a given wall-clock offset and report whether it
 * decided to stop. `Date` is shadowed by a parameter, so the region's own
 * `Date.now()` reads our fake clock without the region being modified.
 */
function ranStop(source, { configuredWindow, heardSound, silentForMs, followUp = false, followUpSeconds = 8 }) {
  const calls = [];
  const fakeThis = { _stopRecorder: (reason, detail) => calls.push({ reason, detail }) };
  const fn = new Function(
    'VOICE_CONFIG', 'SILENCE_BEFORE_SPEECH_MS', 'heardSound', 'lastSoundTime', 'Date', 'followUp', 'followUpSeconds',
    'return (function () {\n' + source + '\n}).call(this);'
  );
  const NOW = 1000000;
  fn.call(
    fakeThis,
    { SILENCE_AFTER_SPEECH_MS: configuredWindow, FOLLOW_UP_SECONDS: 8 },
    2500,
    heardSound,
    NOW - silentForMs,
    { now: () => NOW },
    followUp,
    followUpSeconds
  );
  return calls;
}

if (decision) {
  // The load-bearing pair. 1200ms of silence is PAST a 900ms window and SHORT
  // OF a 1500ms one, so the same input produces opposite decisions purely
  // because the configured value changed. If the recorder ignored the setting,
  // both arms would agree and this pair would fail.
  const atOldWindow = ranStop(decision, { configuredWindow: 900, heardSound: true, silentForMs: 1200 });
  const atNewWindow = ranStop(decision, { configuredWindow: 1500, heardSound: true, silentForMs: 1200 });

  check('a 1200ms pause DOES end the turn under a 900ms window',
    atOldWindow.length === 1, 'calls=' + atOldWindow.length);
  check('the same 1200ms pause does NOT end the turn under a 1500ms window',
    atNewWindow.length === 0, 'calls=' + atNewWindow.length);
  check('the configured value is read from VOICE_CONFIG, not a frozen constant',
    atOldWindow.length !== atNewWindow.length);

  // And the new default really does protect the reported case: the owner's
  // "tiny bit too long of a pauze" mid-sentence.
  const atDefault = ranStop(decision, {
    configuredWindow: SILENCE_AFTER_SPEECH_DEFAULT_MS, heardSound: true, silentForMs: 1200,
  });
  check('a 1200ms mid-sentence pause survives the shipped default',
    atDefault.length === 0);

  // ...without disabling endpointing altogether. A window that never fires
  // would pass the arm above and hang every turn.
  const wayPast = ranStop(decision, {
    configuredWindow: SILENCE_AFTER_SPEECH_DEFAULT_MS, heardSound: true, silentForMs: 4000,
  });
  check('a genuinely finished turn still ends promptly under the default',
    wayPast.length === 1 && wayPast[0].reason === 'silence');

  // The before-speech window is a different number and must not have been
  // collapsed into the configurable one.
  const preSpeech = ranStop(decision, { configuredWindow: 1500, heardSound: false, silentForMs: 2000 });
  check('with no speech yet, the longer 2500ms patience window still applies',
    preSpeech.length === 0);

  const preSpeechExpired = ranStop(decision, { configuredWindow: 1500, heardSound: false, silentForMs: 3000 });
  check('an empty turn is reported as noSpeech, never as a finished sentence',
    preSpeechExpired.length === 1 && preSpeechExpired[0].reason === 'noSpeech',
    JSON.stringify(preSpeechExpired));
  check('a follow-up waits eight seconds without extending ordinary capture',
    ranStop(decision, { configuredWindow: 1500, heardSound: false, silentForMs: 7900, followUp: true }).length === 0
    && ranStop(decision, { configuredWindow: 1500, heardSound: false, silentForMs: 8100, followUp: true })[0]?.reason === 'noSpeech');
  check('a different follow-up duration changes the actual endpoint',
    ranStop(decision, { configuredWindow: 1500, heardSound: false, silentForMs: 4900, followUp: true, followUpSeconds: 5 }).length === 0
    && ranStop(decision, { configuredWindow: 1500, heardSound: false, silentForMs: 5100, followUp: true, followUpSeconds: 5 })[0]?.reason === 'noSpeech'
    && ranStop(decision, { configuredWindow: 1500, heardSound: false, silentForMs: 5100, followUp: true, followUpSeconds: 8 }).length === 0);

  check('a finished turn reports the silence it actually observed',
    wayPast.length === 1 && wayPast[0].detail
    && wayPast[0].detail.trailingSilenceMs === 4000,
    JSON.stringify(wayPast));
}

// ---------------------------------------------------------------------------
console.log('\nturn-end telemetry: why it stopped, and how much silence there was');
// ---------------------------------------------------------------------------

check('every stop path is labelled: silence',   /_stopRecorder\('silence'/.test(VC) || /\? 'silence' :/.test(VC));
check('every stop path is labelled: noSpeech',  /'noSpeech'/.test(VC));
check('every stop path is labelled: maxTimer',  /_stopRecorder\('maxTimer'\)/.test(VC));
check('every stop path is labelled: manual',    /_stopRecorder\('manual'\)/.test(VC));
check('every stop path is labelled: dismiss',   /_stopRecorder\('dismiss'\)/.test(VC));
check('every stop path is labelled: teardown',  /_stopRecorder\('teardown'\)/.test(VC));

// No unlabelled call sites left. A bare _stopRecorder() would silently take
// the 'unknown' default and pollute the corpus with a reason nobody chose.
const bareStops = (VC.match(/this\._stopRecorder\(\)/g) || []).length;
check('no call site stops the recorder without saying why',
  bareStops === 0, 'bare calls=' + bareStops);

// Defaults to visible, not to the common case -- the WAKE_WORD_MAY_RUN rule.
// Defaulting to 'manual' would hide a future unlabelled path inside a
// legitimate bucket instead of surfacing it.
check('an unlabelled stop would report "unknown", not be absorbed into "manual"',
  /reason \|\| 'unknown'/.test(VC));

check('the turn corpus carries the end verdict',
  /endReason/.test(VC) && /trailingSilenceMs/.test(VC));
check('the window in force travels with each row, like `threshold` does',
  /silenceWindowMs: VOICE_CONFIG\.SILENCE_AFTER_SPEECH_MS/.test(VC));

// ---------------------------------------------------------------------------
console.log('\nthe old hard-coded constant is gone, not merely shadowed');
// ---------------------------------------------------------------------------

check('the module-scope SILENCE_AFTER_SPEECH_MS constant no longer exists',
  !/^const SILENCE_AFTER_SPEECH_MS\s*=/m.test(VC));
check('the 900ms literal is no longer the endpointing window',
  !/const SILENCE_AFTER_SPEECH_MS\s*=\s*900/.test(VC));
// The pre-speech window was NOT part of this change and must be untouched.
check('SILENCE_BEFORE_SPEECH_MS is untouched at 2500',
  /const SILENCE_BEFORE_SPEECH_MS\s*=\s*2500;/.test(VC));
// Explicitly out of scope. Named here so a future edit trips this suite.
check('SPEECH_LEVEL_THRESHOLD is untouched at its measured value of 10',
  /const SPEECH_LEVEL_THRESHOLD\s*=\s*10;/.test(VC));

// ---------------------------------------------------------------------------
console.log('\nserved to the client, and surfaced in the admin panel');
// ---------------------------------------------------------------------------

check('/api/ai/config serves the resolved window',
  /silenceAfterSpeechMs: resolveSilenceAfterSpeechMs\(int\)/.test(SERVER));
check('the client applies it from the server response',
  /cfg\.silenceAfterSpeechMs/.test(CONFIG_JS));
// Defence in depth: the client range-checks too, so a hand-edited
// settings.json reaching an old cached build cannot hang the recorder.
check('the client refuses an out-of-range value instead of clamping it',
  /SILENCE_AFTER_SPEECH_MIN_MS[\s\S]{0,200}SILENCE_AFTER_SPEECH_MAX_MS/.test(CONFIG_JS));

check('the admin route REFUSES an out-of-range value rather than storing it',
  /readSilenceAfterSpeechMs\(body\.voiceSilenceAfterSpeechMs\)/.test(SERVER)
  && /res\.status\(400\)/.test(SERVER.slice(SERVER.indexOf('voiceSilenceAfterSpeechMs'))));

// The standing architectural rule: every new option appears in the panel.
check('the option has a row in the admin Integrations panel',
  /id="int-voice-silence-after-speech"/.test(ADMIN_HTML));
check('the row explains in plain language what it does',
  /How long Frost waits after you stop talking/.test(ADMIN_HTML));
check('the row states the default so an empty field is not a mystery',
  /Leave empty for the default of 1500/.test(ADMIN_HTML));
check('the row states the enforced range',
  /500[\u2013-]5000\s*ms/.test(ADMIN_HTML));
check('the admin form loads the current value',
  /int-voice-silence-after-speech'\)\.value = data\.voiceSilenceAfterSpeechMs/.test(ADMIN_JS));
check('the admin form submits the value',
  /voiceSilenceAfterSpeechMs: document\.getElementById\('int-voice-silence-after-speech'\)/.test(ADMIN_JS));

console.log('\npassed ' + passed + '   failed ' + failed + '\n');
process.exit(failed === 0 ? 0 : 1);
