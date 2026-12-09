'use strict';

/**
 * End-of-utterance timing, as configuration rather than as a constant.
 *
 * WHY THIS FILE EXISTS.
 *
 * `SILENCE_AFTER_SPEECH_MS` in VoiceController.js is how long the recorder
 * waits, after the last sound above the speech gate, before deciding the user
 * has finished talking. It shipped at 900ms with a comment that named its own
 * failure mode in advance:
 *
 *     "The remaining risk is the slow, deliberate speaker who pauses longer
 *      than 900ms mid-sentence and gets cut off. That is why this is a named
 *      constant rather than a literal: it is the one number here likely to
 *      need tuning against a real voice, and this cannot be verified without
 *      one."
 *
 * That prediction has now been met by a real voice. The owner's report was
 * "it cuts me off when I am still saying something ... take a tiny bit too
 * long of a pauze". This is the predicted case, not a new one.
 *
 * WHY THE DEFAULT MOVES TO 1500, ARGUED FROM THE NUMBERS ALREADY IN THE FILE.
 *
 * The VoiceController comment cites the two gaps this window has to clear:
 *
 *     between words     ~200ms
 *     between clauses   ~500ms
 *
 * 900ms is 1.8x the clause gap. That is enough for a breath at a comma, and
 * the file was right that it clears "normal speech rhythm with margin". But
 * the reported failure is not a clause boundary. It is a mid-sentence
 * THINKING pause -- the speaker composing the rest of the sentence -- which is
 * a different act from breathing between clauses and is categorically longer.
 * A window sized against the clause gap was never sized for it.
 *
 * 1500ms is 3x the clause gap and 7.5x the word gap.
 *
 * THE COST, STATED HONESTLY. This adds 600ms to every turn that ends by
 * silence, which is nearly all of them. That cost used to be invisible: it sat
 * behind a 37 560ms first token on the openclaw voice path. After #179 moved
 * spoken turns to the local route, the owner measured 739ms and then 329ms for
 * the same call. So 600ms is no longer noise against the answer -- it is now
 * comparable to the whole answer, and it is the single largest remaining fixed
 * cost in a spoken turn.
 *
 * That is precisely why this PR carries telemetry as well as a number. Raising
 * the default further should not be done by feel a second time; the turn
 * corpus now records why each turn ended and how much trailing silence was
 * actually observed, so the next move can be measured instead of argued.
 *
 * THE ASYMMETRY THAT DECIDES THE DIRECTION. This is the same argument the file
 * already makes for SPEECH_LEVEL_THRESHOLD, and it applies here unchanged:
 * cutting the owner off mid-sentence DESTROYS WORDS, and the words are gone --
 * the turn is wrong and has to be repeated in full. Waiting too long only
 * COSTS LATENCY, and that cost is bounded above by the max timer. An
 * unrecoverable loss and a bounded delay are not symmetric errors, so when the
 * evidence is thin the window should err long.
 *
 * WHY THE BOUNDS ARE WHAT THEY ARE. Neither is a taste judgement.
 *
 *   MIN 500ms  -- the measured clause gap. A window at or below the clause gap
 *                 truncates ordinary sentences at their commas, which is the
 *                 exact defect being fixed here. Below this the feature is not
 *                 "aggressive", it is broken.
 *
 *   MAX 5000ms -- half of the 10 000ms max timer in VoiceController. If the
 *                 silence window ever reached the max timer, the silence path
 *                 could NEVER fire first and every single turn would run to
 *                 the 10s cap, which reads to a user as a hang. Half leaves
 *                 the silence path unambiguously able to win.
 *
 * An out-of-range value is REJECTED, not clamped. Clamping would accept the
 * operator's input and then silently do something else, and the admin panel
 * would redisplay the stored number as though it were in force. The same
 * reject-never-clamp rule is already applied to the wake word corpus in
 * lib/wakeWordReport.js, for the same reason: a number that lies about itself
 * is worse than a number that was refused.
 *
 * ABSENT IS NOT INVALID. An absent or empty key resolves to the default, so
 * every existing deployment keeps working without a migration and nothing is
 * ever written to settings.json on read. This is the migration-default idiom
 * from #179's voiceChatProvider and from sttStreaming before it.
 */

const SILENCE_AFTER_SPEECH_DEFAULT_MS = 1500;
const SILENCE_AFTER_SPEECH_MIN_MS = 500;
const SILENCE_AFTER_SPEECH_MAX_MS = 5000;

/**
 * The max timer this window must stay clear of, duplicated here ONLY so the
 * bound above can be checked against it by a test rather than asserted in
 * prose. VoiceController owns the real one; if the two ever disagree, the test
 * says so instead of the comment quietly becoming wrong.
 */
const RECORDER_MAX_TIMER_MS = 10000;

/**
 * Validate an operator-supplied value.
 *
 * Returns a verdict rather than a number, because the three outcomes are
 * genuinely different and the caller has to tell them apart:
 *
 *   { state: 'absent'  }            -- nothing set; use the default
 *   { state: 'valid',   value }     -- use this
 *   { state: 'invalid', reason }    -- refuse the write and say why
 *
 * Collapsing 'absent' into 'invalid' would make an untouched deployment look
 * misconfigured. Collapsing 'invalid' into 'absent' would silently discard a
 * deliberate setting and hand the operator the default while the panel showed
 * their number. Both have bitten this codebase before.
 */
function readSilenceAfterSpeechMs(raw) {
  if (raw === undefined || raw === null) return { state: 'absent' };

  // An empty string is how the admin form says "I cleared this field", which
  // is a request for the default, not a malformed number.
  const text = String(raw).trim();
  if (text === '') return { state: 'absent' };

  // Number() rather than parseInt(): parseInt('1500abc') is 1500, which would
  // accept a typo as though it were deliberate.
  const value = Number(text);
  if (!Number.isFinite(value)) {
    return { state: 'invalid', reason: 'not a number' };
  }
  if (!Number.isInteger(value)) {
    return { state: 'invalid', reason: 'must be a whole number of milliseconds' };
  }
  if (value < SILENCE_AFTER_SPEECH_MIN_MS || value > SILENCE_AFTER_SPEECH_MAX_MS) {
    return {
      state: 'invalid',
      reason: `must be between ${SILENCE_AFTER_SPEECH_MIN_MS} and ${SILENCE_AFTER_SPEECH_MAX_MS} ms`,
    };
  }
  return { state: 'valid', value };
}

/**
 * The read path: settings.integrations -> the number the client should use.
 *
 * Anything that is not a valid stored value resolves to the default. A stored
 * value can only be invalid if it was written by something other than the
 * admin route -- by hand, or by an older build -- and in that case the default
 * is the safe answer, because the alternative is serving a timing value that
 * could hang or truncate every turn.
 */
function resolveSilenceAfterSpeechMs(integrations) {
  const int = integrations || {};
  const verdict = readSilenceAfterSpeechMs(int.voiceSilenceAfterSpeechMs);
  return verdict.state === 'valid' ? verdict.value : SILENCE_AFTER_SPEECH_DEFAULT_MS;
}

function readFollowUpSeconds(raw) {
  if (raw === undefined || raw === null) return { state: 'absent' };
  const text = String(raw).trim();
  if (!text) return { state: 'absent' };
  const value = /^\d+$/.test(text) ? Number(text) : NaN;
  if (!Number.isInteger(value) || value < 1 || value > 30) {
    return { state: 'invalid', reason: 'must be a whole number between 1 and 30 seconds' };
  }
  return { state: 'valid', value };
}

function resolveFollowUpSeconds(integrations) {
  const verdict = readFollowUpSeconds(integrations?.voiceFollowUpSeconds);
  return verdict.state === 'valid' ? verdict.value : 8;
}

module.exports = {
  SILENCE_AFTER_SPEECH_DEFAULT_MS,
  SILENCE_AFTER_SPEECH_MIN_MS,
  SILENCE_AFTER_SPEECH_MAX_MS,
  RECORDER_MAX_TIMER_MS,
  readSilenceAfterSpeechMs,
  resolveSilenceAfterSpeechMs,
  readFollowUpSeconds,
  resolveFollowUpSeconds,
};
