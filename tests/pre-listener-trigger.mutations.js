'use strict';

/**
 * Mutation cover for tests/pre-listener-trigger.js.
 *
 * A green suite proves nothing on its own. Every assertion in the parent file
 * is a claim that some specific regression WOULD be caught, and the only way
 * to know is to introduce that regression and watch it go red. This file does
 * that for the assertions that actually carry weight -- the ones protecting
 * the two windows, the feedback loop, the panel-open count, and the
 * three-state reporting discipline.
 *
 * Mutants are applied to the SHIPPED sources and reverted afterwards, and the
 * revert is asserted byte-for-byte rather than assumed. A mutation that does
 * not apply is counted as a SURVIVOR, not quietly skipped: a pattern that
 * matches nothing and a regression that goes undetected are indistinguishable
 * from the exit code alone, and that exact confusion has cost this project a
 * cycle before.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { restoreFile, writeMutation } = require('./helpers/restoreFile');

const ROOT = path.join(__dirname, '..');
const TEST = path.join(__dirname, 'pre-listener-trigger.js');

const FILES = {
  lib: path.join(ROOT, 'lib', 'preListener.js'),
  vc: path.join(ROOT, 'public', 'js', 'frost', 'VoiceController.js'),
  pl: path.join(ROOT, 'public', 'js', 'frost', 'PreListener.js'),
  match: path.join(ROOT, 'public', 'js', 'frost', 'frostNameMatch.js'),
  frost: path.join(ROOT, 'public', 'js', 'frost', 'Frost.js'),
  adminHtml: path.join(ROOT, 'public', 'admin', 'index.html'),
  adminJs: path.join(ROOT, 'public', 'js', 'admin.js'),
  server: path.join(ROOT, 'server.js'),
};

const ORIGINALS = {};
Object.keys(FILES).forEach((k) => {
  ORIGINALS[k] = fs.readFileSync(FILES[k], 'utf8');
});
const configImport = ORIGINALS.vc.match(/^import \{ VOICE_CONFIG \} from '\.\/config\.js\?v=(\d+)';$/m);
if (!configImport) throw new Error('VoiceController config import not found');

function runSuite() {
  try {
    const out = execFileSync(process.execPath, [TEST], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out };
  } catch (e) {
    return {
      code: e.status === undefined ? 'CRASH' : e.status,
      out: (e.stdout || '') + (e.stderr || ''),
    };
  }
}

function restoreAll() {
  // Each restore is retried and read back. This harness is one of the three
  // that stranded a mutated source on a OneDrive-synced Windows checkout when
  // the restore write itself threw; a failure here now exits non-zero and
  // prints the `git checkout --` that repairs the file.
  Object.keys(FILES).forEach((k) => restoreFile(FILES[k], ORIGINALS[k]));
}

// Each mutant names the file it edits, so a find string that stops matching
// because the file was refactored fails loudly against that file rather than
// searching the whole tree and finding a lookalike somewhere else.
const mutants = [
  // --- the two windows must not collapse -------------------------------
  ['collapse the pre-listener window onto the conversation window',
    'lib',
    'PRELISTENER_SILENCE_DEFAULT_MS = 600',
    'PRELISTENER_SILENCE_DEFAULT_MS = 1500'],

  ['source the pre-listener window from the conversation tuning module',
    'lib',
    'const PRELISTENER_SILENCE_DEFAULT_MS = 600;',
    "const { SILENCE_AFTER_SPEECH_DEFAULT_MS } = require('./voiceTuning');\n"
    + 'const PRELISTENER_SILENCE_DEFAULT_MS = 600;'],

  ['drift the client default away from the server default',
    'lib',
    'PRELISTENER_SILENCE_DEFAULT_MS = 600',
    'PRELISTENER_SILENCE_DEFAULT_MS = 650'],

  // --- reject-never-clamp ------------------------------------------------
  ['clamp an out-of-range window instead of refusing it',
    'lib',
    "    return {\n      state: 'invalid',\n      reason: `must be between ${PRELISTENER_SILENCE_MIN_MS} and ${PRELISTENER_SILENCE_MAX_MS} ms`,\n    };",
    '    return {\n'
    + "      state: 'valid',\n"
    + '      value: Math.min(PRELISTENER_SILENCE_MAX_MS, Math.max(PRELISTENER_SILENCE_MIN_MS, value)),\n'
    + '    };'],

  // --- the trigger mode set ---------------------------------------------
  ['delete the retired wake word model instead of retaining it',
    'lib',
    "'wake-word-model',",
    ''],

  ['default an absent key back to the broken wake word model',
    'lib',
    "const TRIGGER_MODE_DEFAULT = 'speech-then-confirm';",
    "const TRIGGER_MODE_DEFAULT = 'wake-word-model';"],

  // --- the feedback loop -------------------------------------------------
  ['pause only the detector at the chunked speaking site',
    'vc',
    "    if (voiceInput) this._pauseTriggerSources();\n    this._setState('isSpeaking', true);\n    this._activeSpeech = pipeline;",
    "    if (voiceInput && this.wakeWordDetector) this.wakeWordDetector.pause();\n"
    + "    this._setState('isSpeaking', true);\n    this._activeSpeech = pipeline;"],

  ['stop pausing the pre-listener in the shared pause helper',
    'vc',
    '    if (this.preListener) this.preListener.pause();\n  }',
    '  }'],

  ['stop suspending the pre-listener on mute',
    'vc',
    '    if (this.preListener && typeof this.preListener.suspend === \'function\') {\n      this.preListener.suspend();\n    }',
    ''],

  ['make the pre-listener pause() release the device (pause becomes suspend)',
    'pl',
    // Anchored on the state write alone, which is unique in the file. This used
    // to quote the preceding `try { this.onAudioLevel(0); } catch { }` line too,
    // and silently became a NO-OP the moment that bare catch was de-swallowed --
    // the teardown this mutant probes had not changed at all. An anchor should
    // be the narrowest unique thing that still identifies the site.
    '    this._setState(PRE_LISTENER_STATES.PAUSED);',
    '    if (this._hub) this._hub.release(AUDIO_CONSUMER_ID);\n'
    + '    this._setState(PRE_LISTENER_STATES.PAUSED);'],

  ['keep the in-flight capture across a pause, so Frost records himself',
    'pl',
    '    this._chunks = [];\n    this._acoustics = null;',
    '    this._acoustics = null;'],

  // --- the transcription request ----------------------------------------
  ['let Whisper auto-detect the language on a two-word clip',
    'pl',
    "          language: 'en',",
    ''],

  ['stop naming the pre-listener as the transcription source',
    'pl',
    "          source: 'frost-pre-listener',",
    ''],

  ['treat a server-filtered hallucination as an ordinary transcript',
    'pl',
    '      if (data.filtered) {',
    '      if (false) {'],

  ['report a dead backend as an ordinary non-match',
    'pl',
    "        this._report({ ok: false, reason: 'transcribe-failed', status: res.status });",
    "        this._report({ ok: true, filtered: null, text: '', verdict: { matched: false, reason: 'no-match' } });"],

  ['remove the per-minute ceiling, letting a talkative room starve aiLimiter',
    'lib',
    'PRELISTENER_MAX_PER_MINUTE = 10',
    'PRELISTENER_MAX_PER_MINUTE = 60'],

  // --- name matching -----------------------------------------------------
  ['fold "nothing transcribed" into "no match"',
    'match',
    "    return { matched: false, reason: 'not-measured', tokens: [] };",
    "    return { matched: false, reason: 'no-match', tokens: [] };"],

  ['loosen the accept set until `first` triggers the panel',
    'match',
    "const NAME_TOKENS = Object.freeze([",
    "const NAME_TOKENS = Object.freeze([\n  'first',"],

  ['drop the Dutch rendering, silently narrowing the accept set',
    'match',
    "  'vorst',",
    ''],

  // --- exactly two panel-open paths -------------------------------------
  ['add a third path that opens the panel',
    'frost',
    "      voiceController.beginConversation();",
    "      panel.classList.add('open');\n      voiceController.beginConversation();"],

  // --- the surface -------------------------------------------------------
  ['paint a blank transcript over a pending measurement',
    'frost',
    '    if (result.pending) {',
    '    if (false) {'],

  // --- the admin panel ---------------------------------------------------
  ['remove the trigger mode control from the admin panel',
    'adminHtml',
    'id="int-voice-trigger-mode"',
    'id="int-voice-trigger-mode-DISABLED"'],

  ['let the admin control advertise bounds the server would refuse',
    'adminHtml',
    'id="int-prelistener-silence" class="input" placeholder="600" min="200" max="1500"',
    'id="int-prelistener-silence" class="input" placeholder="600" min="0" max="9000"'],

  ['save the pre-listener window under a key nothing reads',
    'adminJs',
    "      voicePreListenerSilenceMs: document.getElementById('int-prelistener-silence')",
    "      preListenerSilence: document.getElementById('int-prelistener-silence')"],

  // --- the module graph --------------------------------------------------
  ['let two importers disagree about the config version',
    'vc',
    configImport[0],
    configImport[0].replace(/\?v=\d+/, `?v=${Number(configImport[1]) + 1}`)],

  // --- the budget invariant ----------------------------------------------
  ['put the speculative consumer back on the committed pool',
    'server',
    "app.post('/api/ai/transcribe', transcribeLimiter, requireAuth",
    "app.post('/api/ai/transcribe', aiLimiter, requireAuth"],

  ['let the dispatcher fail OPEN, so anything can claim the exemption',
    'server',
    '  if (req.body && req.body.source === PRE_LISTENER_SOURCE) {\n    return preListenerLimiter(req, res, next);\n  }\n  return aiLimiter(req, res, next);',
    '  return preListenerLimiter(req, res, next);'],

  ['give the dedicated limiter an unbounded budget',
    'server',
    '  max: PRELISTENER_SERVER_MAX_PER_MINUTE,',
    '  max: 1000,'],

  ['let the server promise a different number than the client',
    'lib',
    'const PRELISTENER_SERVER_MAX_PER_MINUTE = PRELISTENER_MAX_PER_MINUTE;',
    'const PRELISTENER_SERVER_MAX_PER_MINUTE = 25;'],

  ['understate what a conversation turn costs',
    'lib',
    'const CONVERSATION_TURN_MIN_REQUESTS = 3;',
    'const CONVERSATION_TURN_MIN_REQUESTS = 1;'],

  ['silently raise the shared ceiling instead of isolating the consumer',
    'server',
    'const aiLimiter = rateLimit({\n  windowMs: 1 * 60 * 1000,\n  max: 30,',
    'const aiLimiter = rateLimit({\n  windowMs: 1 * 60 * 1000,\n  max: 60,'],

  ['collapse the client interval so a burst is unbounded',
    'lib',
    'const PRELISTENER_MIN_INTERVAL_MS = 2000;',
    'const PRELISTENER_MIN_INTERVAL_MS = 0;'],

  // --- the four silent-failure hazards ---------------------------------
  //
  // These four were documented at length in the source and asserted nowhere,
  // found by auditing the comments rather than by counting mutants. Each was
  // run against the suite as it stood BEFORE its assertion existed and
  // recorded as a SURVIVOR; the comment beside each records that result, so a
  // later reader can tell a guard that was earned from one that was assumed.
  //
  // They share a shape: every one of them leaves the application running,
  // every indicator reading healthy, and the failure arrives later and
  // elsewhere. That is what made them expensive to mutate and is the same
  // reason they were the ones left undefended.

  // Survived the pre-assertion suite: 100 checks, 0 failed.
  // _setState() does `this[key] = value`, so a state key that collides with
  // the instance field replaces the live PreListener with a string. The
  // microphone is disarmed and `isListening` still reports true.
  ['alias the pre-listener instance with its own state key',
    'vc',
    "            preListenerState: state,",
    "            preListener: state,"],

  // Survived the pre-assertion suite: 100 checks, 0 failed.
  // Resuming the pre-listener while the panel is engaged puts two consumers
  // on one utterance and buys a second transcription for every turn, charged
  // to the NAS and to the shared budget.
  ['resume the pre-listener while a conversation is still active',
    'vc',
    'if (this.conversationActive) {\n          this._setState(\'isListening\', false);\n          return;\n        }\n        const ok = this.preListener.resume();',
    'const ok = this.preListener.resume();'],

  // Survived the pre-assertion suite: 100 checks, 0 failed.
  // With no pre-roll the clip begins after the energy gate trips, so a bare
  // "Frost" is captured as "ost" and never matches. Intermittent, and
  // indistinguishable from the detector being deaf.
  ['remove the pre-roll so the capture starts after the onset',
    'pl',
    'const PREROLL_MS = 2000;',
    'const PREROLL_MS = 0;'],

  // Survived the pre-assertion suite: 100 checks, 0 failed.
  // The hub keys claims by consumer id. Reusing another consumer's id evicts
  // that consumer instead of claiming alongside it.
  ['reuse the conversation recorder\'s hub consumer id',
    'pl',
    "const AUDIO_CONSUMER_ID = 'frost-pre-listener';",
    "const AUDIO_CONSUMER_ID = 'recorder';"],

  // --- comment/constant drift on the rate bounds -------------------------
  //
  // The prose in lib/preListener.js states the arithmetic that the interval
  // permits. These mutate the constant WITHOUT touching the prose, which is
  // the drift the tie exists to catch -- and is what actually happens in
  // practice, because a constant is edited by someone fixing a rate and the
  // paragraph above it is not re-read.

  // Changes the rate without changing the sentence that states it.
  ['drift the interval away from the arithmetic its comment states',
    'lib',
    'const PRELISTENER_MIN_INTERVAL_MS = 2000;',
    'const PRELISTENER_MIN_INTERVAL_MS = 3000;'],

  // The subtler one: at 6000 the interval permits exactly 10/minute, so it
  // becomes co-binding with the per-minute cap and the comment's central
  // claim -- "this constant is never the enforced ceiling" -- stops holding,
  // while the number still looks conservative to a reviewer.
  ['make the interval the binding constraint without saying so',
    'lib',
    'const PRELISTENER_MIN_INTERVAL_MS = 2000;',
    'const PRELISTENER_MIN_INTERVAL_MS = 6000;'],

  // The reverse direction: the prose is edited and the constant is not.
  ['restate the arithmetic in the comment without changing the constant',
    'lib',
    '60000/2000 permits 30 sends per',
    '60000/1000 permits 60 sends per'],

  // Inverts the relationship the comment's central claim rests on: at 30 the
  // per-minute cap stops being lower than what the interval permits, so the
  // interval becomes co-binding and "this constant is never the enforced
  // ceiling" is no longer true of either.
  //
  // NOTE this kills JOINTLY -- it trips the absolute-ceiling bound as well.
  // No single-site mutation isolates the binding-constraint assertion, so its
  // independent strength is demonstrated by neither this nor any other mutant
  // here, and it should not be credited with more than it has earned.
  ['invert which bound is binding by raising the per-minute cap',
    'lib',
    'const PRELISTENER_MAX_PER_MINUTE = 10;',
    'const PRELISTENER_MAX_PER_MINUTE = 30;'],

  // Added with the rename of the refusal check. The case-folding half of that
  // assertion had no mutant, so renaming the check to advertise the property
  // would have advertised an unverified one -- a name with a test's authority
  // and nothing measured behind it. Verified by hand first: with this
  // substitution applied to shipped source the suite reports 1 failed, and the
  // failing line is the renamed check.
  ['drop the case-folding in readTriggerMode',
    'lib',
    'const normalized = text.toLowerCase();',
    'const normalized = text;'],

  // --- The four occurrence-count guards -------------------------------------
  //
  // These four assertions were each true only by uniqueness: the covering
  // regex matched a string that happened to appear once, and nothing asserted
  // that it appeared once. The hazard is a SECOND occurrence, not a missing
  // one, so each mutant below PLANTS a duplicate rather than removing the
  // original. The original stays in place throughout -- the presence test still
  // passes -- which is exactly the point: only the count assertion can go red.
  //
  // A mutant that deleted the string would prove nothing new; the old presence
  // test already caught that.

  ['plant a second committed-pool fall-through elsewhere in server.js',
    'server',
    'return aiLimiter(req, res, next);',
    'return aiLimiter(req, res, next);\n      // planted duplicate\n      if (false) return aiLimiter(req, res, next);'],

  ['plant a second trigger-source suspend call in Frost.js',
    'frost',
    'voiceController._suspendTriggerSources();',
    'voiceController._suspendTriggerSources();\n      if (false) voiceController._suspendTriggerSources();'],

  ['plant a second filtered-transcript branch in PreListener.js',
    'pl',
    'if (data.filtered) {',
    'if (false) if (data.filtered) { /* planted */ }\n      if (data.filtered) {'],

  ['plant a second instrument-failure reason literal in PreListener.js',
    'pl',
    "reason: 'transcribe-failed'",
    "reason: 'transcribe-failed' /* planted duplicate: 'transcribe-failed' */"],
];

console.log('baseline ...');
const base = runSuite();
const bm = base.out.match(/(\d+) checks, (\d+) failed/);
console.log('  exit', base.code, '-', bm ? bm[0] : '(no summary)');
if (base.code !== 0) {
  console.log('BASELINE RED -- fix the suite before reading any mutant result');
  process.exit(1);
}

let survivors = 0;
for (const [name, fileKey, findRaw, replaceRaw] of mutants) {
  const orig = ORIGINALS[fileKey];
  // The working tree is CRLF (core.autocrlf expands on checkout) while these
  // patterns are written with \n. A multi-line find would silently match
  // nothing and be reported as a SURVIVOR -- which is exactly how the
  // wake-word mutation suite was caught lying. Normalise to the file's own
  // line ending before searching.
  const eol = orig.includes('\r\n') ? '\r\n' : '\n';
  const find = findRaw.replace(/\n/g, eol);
  const replace = replaceRaw.replace(/\n/g, eol);

  if (!orig.includes(find)) {
    console.log('  NO-OP (counts as SURVIVOR -- the pattern did not match): ' + name);
    survivors += 1;
    continue;
  }
  // Replace the FIRST occurrence only. A blanket replace would apply a
  // "change one site" mutation to every site and could accidentally produce a
  // consistent, passing state -- killing the mutant for the wrong reason.
  const idx = orig.indexOf(find);
  const mutated = orig.slice(0, idx) + replace + orig.slice(idx + find.length);

  writeMutation(FILES[fileKey], mutated, { restoreTo: ORIGINALS[fileKey] });
  const r = runSuite();
  restoreAll();

  const m = r.out.match(/(\d+) checks, (\d+) failed/);
  const killed = r.code !== 0;
  const how = r.code === 'CRASH'
    ? 'CRASHED (weak kill)'
    : m ? m[2] + ' failed' : 'exit ' + r.code + ', NO SUMMARY';
  console.log('  ' + (killed ? 'KILLED ' : 'SURVIVED') + '  ' + name + '  [' + how + ']');
  if (!killed) survivors += 1;
}

const restored = Object.keys(FILES)
  .every((k) => fs.readFileSync(FILES[k], 'utf8') === ORIGINALS[k]);
console.log('\nall sources restored byte-for-byte:', restored);
console.log(survivors === 0
  ? 'all ' + mutants.length + ' mutants killed'
  : survivors + ' of ' + mutants.length + ' SURVIVED');
process.exit(survivors === 0 && restored ? 0 : 1);
