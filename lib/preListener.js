'use strict';

/**
 * How Frost decides someone is talking to him, as configuration.
 *
 * WHY THIS FILE EXISTS
 *
 * The wake-word model does not work, and the failure was measured rather than
 * suspected. Running the shipped ONNX chain offline in Node, with no browser
 * and no microphone, against signals whose correct answer is known:
 *
 *   digital silence                     score 0.0977   correct
 *   white noise 0.005-0.05 RMS          score 0.114    correct
 *   narrowband room tone at 0.012 RMS   score 0.878    FIRES
 *   HF-tilted hiss at 0.15 RMS          score 0.855    FIRES
 *
 * and against the production corpus from the owner's own room:
 *
 *   his voice, loudest window in 20 min   maxRms 0.33479 -> 0.6065 -> no fire
 *   a silent room                         maxRms 0.00487 -> 0.9694 -> fires
 *
 * The model scores near-silence higher than speech. That is not a misplaced
 * threshold -- a threshold separates a distribution, and this distribution is
 * inverted. Six of eight production fires had nobody speaking.
 *
 * The cause is in the training data, not the inference code:
 * wakeword/training/generate_synthetic.py builds its entire negative set from
 * two Gaussian white-noise distributions, and wakeword/frost-train.js never
 * passes --background-dir, so no real room audio was ever a negative. Room
 * tone and microphone hiss are out of distribution, and the classifier is
 * free to say anything about them. It does.
 *
 * WHAT REPLACES IT
 *
 * Energy, then confirmation by transcription:
 *
 *   the existing VAD notices speech-level audio  (already drives the orb)
 *     -> record the utterance
 *     -> transcribe it through /api/ai/transcribe, which every other caller
 *        already uses and which already carries the hallucination gate
 *     -> does the transcript contain the name?  yes -> open the panel
 *                                               no  -> discard silently
 *
 * Energy achieves cleanly the separation the model could not:
 *
 *   the six false fires   maxRms 0.0049 - 0.018
 *   his actual speech     maxRms 0.05   - 0.33
 *
 * ---------------------------------------------------------------------------
 * THE MIGRATION DEFAULT IS DELIBERATELY NOT THE USUAL ONE. READ THIS.
 *
 * Every other setting in this codebase resolves an ABSENT key to the behaviour
 * that deployment already had, so that upgrading changes nothing until someone
 * asks for it. See resolveSilenceAfterSpeechMs in lib/voiceTuning.js, and
 * voiceChatProvider before it.
 *
 * This one does not, and the departure is intentional rather than overlooked.
 * An absent key resolves to 'speech-then-confirm', which means an existing
 * deployment DOES change behaviour on upgrade: it stops using the wake-word
 * model.
 *
 * The usual rule protects a working feature from being silently altered. There
 * is no working feature here to protect. Resolving absent to 'wake-word-model'
 * would ship a fix that nobody receives without also editing settings.json,
 * and the thing it would be preserving is a detector measured firing on a
 * silent room and refusing the owner's loudest speech.
 *
 * The old path is retained and selectable, not deleted, so the change is
 * reversible from the admin panel without a deploy.
 * ---------------------------------------------------------------------------
 */

/**
 * The trigger modes, as a closed set.
 *
 * Closed for the same reason KNOWN_TURN_SOURCES is closed in
 * lib/turnAcoustics.js: this value arrives from an operator-editable JSON file
 * and is sent to a browser, and an unrecognised string must not be echoed
 * back out. Anything not in this list resolves to the default.
 */
const TRIGGER_MODES = Object.freeze([
  // Energy VAD opens the utterance, Whisper confirms the name. The new default.
  'speech-then-confirm',
  // The openWakeWord ONNX path. Retained so the change is reversible without a
  // deploy, and because a model that is switched off is still evidence of what
  // was wrong with it. Known broken; see the measurements above.
  'wake-word-model',
  // Neither. The panel still opens from the orb, and the microphone is never
  // armed at load. This is not the same as mute -- mute is the owner's runtime
  // switch, this is the operator's configuration.
  'off',
]);

const TRIGGER_MODE_DEFAULT = 'speech-then-confirm';

/**
 * How long the pre-listener waits, after the last speech-level sound, before
 * deciding the utterance is over and sending it for transcription.
 *
 * THIS IS A NEW CONSTANT, NOT A REUSE OF SILENCE_AFTER_SPEECH_MS, AND THE TWO
 * MUST NOT BE COLLAPSED INTO ONE.
 *
 * SILENCE_AFTER_SPEECH_DEFAULT_MS is 1500 because a conversation turn is a
 * SENTENCE, and a speaker composing the rest of a sentence pauses longer than
 * a clause gap. Cutting him off there destroys words, and the words are gone.
 * That tuning was measured against a real voice and is not reopened here.
 *
 * The pre-listener is waiting for a NAME -- two words, often one. It is not
 * transcribing a sentence and nothing it captures is ever shown as the user's
 * speech, so truncating it does not destroy anything: the worst case is one
 * missed trigger, which the speaker resolves by saying the name again. The
 * asymmetry that justifies 1500 for a conversation turn does not exist here,
 * and the latency it buys is paid on every single trigger.
 *
 * The bounds are measured, not chosen by feel, and both come from the gap
 * analysis already recorded in lib/voiceTuning.js:
 *
 *   MIN 200ms   -- the measured gap BETWEEN WORDS. A window at or below this
 *                  splits "Hey Frost" into two utterances and transcribes the
 *                  name on its own, or loses it entirely. Below this the
 *                  feature is not aggressive, it is broken.
 *
 *   MAX 1500ms  -- the conversation window. A pre-listener window that reached
 *                  it would have no reason to exist as a separate number, and
 *                  an operator who wants that behaviour is really asking for
 *                  the two to be the same, which is the accident this constant
 *                  exists to prevent.
 */
const PRELISTENER_SILENCE_DEFAULT_MS = 600;
const PRELISTENER_SILENCE_MIN_MS = 200;
const PRELISTENER_SILENCE_MAX_MS = 1500;

/**
 * The floor on how often the pre-listener may transcribe.
 *
 * NOT a tuning knob and deliberately not an admin option -- it is a safety
 * bound on a shared resource, and an operator lowering it would break a
 * different feature than the one they were adjusting.
 *
 * WHAT THIS BOUND IS NOT: it is not the rate limit, and reading it as one is a
 * mistake this comment has already caused. 60000/2000 permits 30 sends per
 * minute, and nothing is ever allowed to arrive at that rate, because
 * _maySend() enforces this interval AND PRELISTENER_MAX_PER_MINUTE together
 * and returns false if either refuses. The enforced ceiling is therefore the
 * lower of the two, which is the per-minute cap; this constant is never it.
 *
 * An earlier version of this comment said 2000ms "caps the pre-listener at
 * 30/minute on its own". That sentence is arithmetically true and produced a
 * wrong conclusion in the two people who knew this file best, during an
 * argument about rate limits, because both of them were reasoning from the
 * prose rather than from an assertion -- there was no assertion. The 30 above
 * is now tied to this constant by a test, so the arithmetic cannot quietly
 * stop being true if the interval changes.
 *
 * What the interval DOES do is shape a burst. The per-minute cap alone would
 * permit its whole allowance back-to-back in the first seconds of a noisy
 * minute and then nothing for the rest of it; this spaces those sends out.
 */
const PRELISTENER_MIN_INTERVAL_MS = 2000;

/**
 * The hard cap on pre-listener transcriptions per minute, and the bound that
 * is actually in force -- see the interval above for why that one is not.
 *
 * WHERE 10 CAME FROM, AND WHY THAT DERIVATION NO LONGER HOLDS. It was chosen
 * as a third of aiLimiter's 30, reasoning that a continuously noisy room
 * should still leave two thirds of the shared budget for turns the owner
 * initiated. That reasoning has since been superseded by separation:
 * pre-listener transcriptions draw on their own pool and never decrement
 * aiLimiter, so there is no longer a share for this to be a third of.
 *
 * The number is kept because 10 is a defensible absolute ceiling on
 * speculative work, not because the ratio still means anything. Describing it
 * as "a third of 30" would now be a derivation that nothing derives, and a
 * ratio reads as a reason -- which is precisely how a stale justification
 * survives review that a bare number would not.
 *
 * This is NOT tied to aiLimiter by a test, deliberately. An assertion that
 * 10 === 30/3 would re-create in the test suite the exact coupling the
 * separation was introduced to remove, and would then have to be deleted
 * again the next time either pool moves independently -- which is the point.
 */
const PRELISTENER_MAX_PER_MINUTE = 10;

/**
 * The value the pre-listener puts in `source` on a transcription request.
 *
 * This is load-bearing rather than cosmetic: the server dispatches on it to
 * decide WHICH rate-limit pool the request draws from. Exported so the server
 * and the census in lib/turnAcoustics.js cannot drift apart by one typo.
 */
const PRE_LISTENER_SOURCE = 'frost-pre-listener';

/**
 * Server-side ceiling on speculative transcriptions, per minute, per client.
 *
 * The two bounds above live in the browser, which means they are advisory.
 * Two open tabs each honour them independently and together double the load;
 * a stale cached PreListener.js honours whatever it was built with; and any
 * client-side bug removes them entirely. None of those are exotic.
 *
 * So the invariant is enforced here as well, and enforced by SEPARATION
 * rather than by a smaller share: pre-listener transcriptions draw from this
 * pool and never from aiLimiter. A speculative consumer fires on a guess
 * about a noise; a committed consumer is a person waiting for an answer.
 * Sharing one pool means the speculative one always wins, because it wins on
 * volume -- and the failure it produces is a mid-sentence 429 on a chunked
 * TTS reply, where `chat` succeeded, the first chunk played, and Frost stops
 * talking halfway through with every indicator still green.
 *
 * Kept equal to PRELISTENER_MAX_PER_MINUTE so the server enforces exactly
 * what the client promises, rather than a second, different number that would
 * make one of them a lie.
 */
const PRELISTENER_SERVER_MAX_PER_MINUTE = PRELISTENER_MAX_PER_MINUTE;

/**
 * The minimum number of aiLimiter requests ONE complete conversation turn
 * costs: transcribe + chat + at least one tts.
 *
 * TTS is chunked, so a long answer costs several tts calls rather than one.
 * This is the floor, used to express the budget invariant as a property a
 * test can check, instead of asserting a constant equals a number -- an
 * assertion that would pass forever and defend nothing.
 */
const CONVERSATION_TURN_MIN_REQUESTS = 3;

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Validate an operator-supplied trigger mode.
 *
 * Three outcomes, kept distinct for the reason readSilenceAfterSpeechMs gives:
 * collapsing 'absent' into 'invalid' makes an untouched deployment look
 * misconfigured, and collapsing 'invalid' into 'absent' hands the operator the
 * default while the panel redisplays their value as though it were in force.
 */
function readTriggerMode(raw) {
  if (raw === undefined || raw === null) return { state: 'absent' };

  const text = String(raw).trim();
  if (text === '') return { state: 'absent' };

  // Case-folded before comparison. The admin panel always sends an exact
  // option value, but settings.json is hand-editable and a 'Speech-Then-
  // Confirm' typed by a human is unambiguous about intent -- refusing it
  // would fail a save for a difference that carries no meaning. The stored
  // value is the canonical lowercase form, so the closed set stays closed.
  const normalized = text.toLowerCase();

  if (!TRIGGER_MODES.includes(normalized)) {
    return {
      state: 'invalid',
      reason: `must be one of ${TRIGGER_MODES.join(', ')}`,
    };
  }
  return { state: 'valid', value: normalized };
}

function resolveTriggerMode(integrations) {
  const int = integrations || {};
  const verdict = readTriggerMode(int.voiceTriggerMode);
  return verdict.state === 'valid' ? verdict.value : TRIGGER_MODE_DEFAULT;
}

/**
 * Validate the pre-listener's end-of-utterance window.
 *
 * Same shape and the same reject-never-clamp rule as
 * readSilenceAfterSpeechMs. A number that lies about itself is worse than a
 * number that was refused.
 */
function readPreListenerSilenceMs(raw) {
  if (raw === undefined || raw === null) return { state: 'absent' };

  const text = String(raw).trim();
  if (text === '') return { state: 'absent' };

  // Number() rather than parseInt(), so '600abc' is refused rather than
  // accepted as 600 on the assumption that the typo was deliberate.
  const value = Number(text);
  if (!isFiniteNumber(value)) {
    return { state: 'invalid', reason: 'not a number' };
  }
  if (!Number.isInteger(value)) {
    return { state: 'invalid', reason: 'must be a whole number of milliseconds' };
  }
  if (value < PRELISTENER_SILENCE_MIN_MS || value > PRELISTENER_SILENCE_MAX_MS) {
    return {
      state: 'invalid',
      reason: `must be between ${PRELISTENER_SILENCE_MIN_MS} and ${PRELISTENER_SILENCE_MAX_MS} ms`,
    };
  }
  return { state: 'valid', value };
}

function resolvePreListenerSilenceMs(integrations) {
  const int = integrations || {};
  const verdict = readPreListenerSilenceMs(int.voicePreListenerSilenceMs);
  return verdict.state === 'valid' ? verdict.value : PRELISTENER_SILENCE_DEFAULT_MS;
}

module.exports = {
  TRIGGER_MODES,
  TRIGGER_MODE_DEFAULT,
  PRELISTENER_SILENCE_DEFAULT_MS,
  PRELISTENER_SILENCE_MIN_MS,
  PRELISTENER_SILENCE_MAX_MS,
  PRELISTENER_MIN_INTERVAL_MS,
  PRELISTENER_MAX_PER_MINUTE,
  PRELISTENER_SERVER_MAX_PER_MINUTE,
  PRE_LISTENER_SOURCE,
  CONVERSATION_TURN_MIN_REQUESTS,
  readTriggerMode,
  resolveTriggerMode,
  readPreListenerSilenceMs,
  resolvePreListenerSilenceMs,
};
