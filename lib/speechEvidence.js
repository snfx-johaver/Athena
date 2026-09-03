'use strict';

/**
 * Was there speech in this audio?
 *
 * Whisper fabricates on silence. Given a near-silent recording it does not
 * return nothing -- it returns a confident, well-formed, plausible sentence,
 * most famously "Thank you very much." or "Thanks for watching!", because those
 * are what its training data contains at the quiet end of a clip. On snfx that
 * text was rendered into the transcript as the OWNER'S OWN SPEECH and answered
 * by the model. The system invented the user's half of the conversation.
 *
 * There was already a filter for this and it could not work. Two reasons, and
 * the second is the important one:
 *
 *   1. It compared the normalised transcript against a thirteen-entry array
 *      using exact membership, so "thank you very much" missed the entry
 *      "thank you" by three words. The single most common Whisper artefact was
 *      not caught by a filter written specifically to catch Whisper artefacts.
 *
 *   2. More fundamentally, IT CANNOT WORK EVEN IN PRINCIPLE. A genuine "thank
 *      you very much" from the owner is textually identical to a fabricated
 *      one. Filtering on text discards real speech in order to suppress fake
 *      speech, and the two are indistinguishable in the only signal it reads.
 *      Lengthening the list makes it worse at both jobs simultaneously.
 *
 * The discriminating signal is acoustic, not lexical, and Whisper already
 * computes it. Asking for `response_format: verbose_json` returns per-segment
 * `no_speech_prob` and `avg_logprob`. That answers the question actually being
 * asked -- *was there speech in this audio?* -- which is orthogonal to how
 * polite the output happens to be. Silence stops producing turns no matter what
 * words it produces, and a real "thank you very much" survives because it has
 * speech behind it.
 *
 * The thresholds are Whisper's own published defaults rather than numbers
 * invented here. Upstream treats a segment as silence when
 * `no_speech_prob > 0.6` AND `avg_logprob < -1.0`, and both conditions must
 * hold. Reusing them means this module is not asserting a tuning it has no
 * corpus to justify -- and there is no wake-word-style sample set for silence
 * artefacts in this repo, so inventing thresholds here would be a number with
 * nothing behind it.
 */

// Whisper's own defaults. Named so a reader can check them against upstream
// rather than wondering where they came from.
const NO_SPEECH_THRESHOLD = 0.6;
const LOGPROB_THRESHOLD = -1.0;

function isFiniteNumber(v) {
  return typeof v === 'number' && isFinite(v);
}

/**
 * Reduce Whisper's segment array to the evidence needed for one decision.
 *
 * Returns null when there is no evidence at all, which is a DIFFERENT answer
 * from "there was no speech" and is treated differently by every caller below.
 * A transcription backend that does not honour verbose_json, or an older
 * Faster-Whisper build, produces exactly this -- and reporting it as silence
 * would delete every transcript on the box.
 */
function summariseSegments(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return null;

  let noSpeech = null;
  let logprob = null;
  let counted = 0;

  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;

    // The MINIMUM no_speech_prob across segments, and the MAXIMUM avg_logprob.
    //
    // Both are deliberately the optimistic end. The question is "was there
    // speech anywhere in this clip", so one confident segment of real speech is
    // enough to keep the whole thing -- a long pause after a short sentence
    // must not retroactively delete the sentence. Averaging would let silence
    // outvote speech purely by lasting longer.
    if (isFiniteNumber(seg.no_speech_prob)) {
      noSpeech = noSpeech === null ? seg.no_speech_prob : Math.min(noSpeech, seg.no_speech_prob);
      counted++;
    }
    if (isFiniteNumber(seg.avg_logprob)) {
      logprob = logprob === null ? seg.avg_logprob : Math.max(logprob, seg.avg_logprob);
      counted++;
    }
  }

  if (counted === 0) return null;

  return {
    segments: segments.length,
    noSpeechProb: noSpeech,
    avgLogprob: logprob,
  };
}

/**
 * Did this audio probably contain no speech?
 *
 * Returns false when the evidence is missing or incomplete. That is the
 * conservative direction for THIS decision: a false "silence" verdict deletes
 * something the owner actually said, which is the same class of harm as
 * inventing something he did not. Absent evidence is not evidence of absence,
 * and the caller is expected to notice the null and say so rather than let this
 * function's `false` stand in for a measurement that never happened.
 */
function isProbablySilence(evidence, opts) {
  if (!evidence) return false;

  const noSpeechMax = opts && isFiniteNumber(opts.noSpeechThreshold)
    ? opts.noSpeechThreshold : NO_SPEECH_THRESHOLD;
  const logprobMin = opts && isFiniteNumber(opts.logprobThreshold)
    ? opts.logprobThreshold : LOGPROB_THRESHOLD;

  const { noSpeechProb, avgLogprob } = evidence;

  // BOTH conditions, matching upstream. Either alone is too eager: a quiet but
  // real utterance can carry a high no_speech_prob, and an unusual proper noun
  // can drag avg_logprob down without the clip being silent.
  if (!isFiniteNumber(noSpeechProb) || !isFiniteNumber(avgLogprob)) return false;

  return noSpeechProb > noSpeechMax && avgLogprob < logprobMin;
}

/**
 * The lexical fallback, used ONLY when acoustic evidence is unavailable.
 *
 * This is the old blocklist's job, kept deliberately and narrowed, because
 * deleting it outright would leave a backend that ignores verbose_json with no
 * protection at all -- strictly worse than today rather than better.
 *
 * It is anchored at both ends and matches the SHAPE of the artefact rather than
 * enumerating spellings, which is what fixes the original miss: "thank you very
 * much" is caught, and so is "thanks for watching", without either being listed
 * as a literal. It is still text-based and therefore still incapable of telling
 * a real pleasantry from a fabricated one -- that limitation is inherent and is
 * why this runs only in the degraded path. "Thank you for adding that to the
 * blog" is not matched, because it is not filler.
 */
const FILLER = new RegExp(
  '^(?:'
  + 'thank(?:s| you)(?: (?:very|so) much)?(?: for watching)?'
  + '|thanks for watching'
  + '|bye(?: bye)?'
  + '|the end'
  + '|you'
  + '|yeah|yep|okay|ok|mhm|hmm|uh|um|ah|oh'
  + ')$'
);

function isLexicalFiller(text) {
  if (typeof text !== 'string') return false;
  const normalized = text
    .toLowerCase()
    .replace(/[.!?,;:'"\u2019\u2018\u201c\u201d]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return true;
  if (normalized.length < 3) return true;
  return FILLER.test(normalized);
}

/**
 * The whole decision, in one place, for one transcription response.
 *
 * Returns the verdict AND the reason, because "dropped" without "why" is the
 * error branch that erases what happened -- the defect this release already
 * fixed once in the status rail.
 */
function assessTranscription(data) {
  const text = (data && typeof data.text === 'string' ? data.text : '').trim();
  const evidence = summariseSegments(data && data.segments);

  if (!text) {
    return { text: '', keep: false, reason: 'empty', evidence };
  }

  if (evidence) {
    if (isProbablySilence(evidence)) {
      return { text: '', keep: false, reason: 'no-speech', evidence };
    }
    return { text, keep: true, reason: 'speech', evidence };
  }

  // No acoustic evidence. Say so explicitly rather than silently behaving as
  // though the check had passed.
  if (isLexicalFiller(text)) {
    return { text: '', keep: false, reason: 'filler-unverified', evidence: null };
  }
  return { text, keep: true, reason: 'unverified', evidence: null };
}

module.exports = {
  NO_SPEECH_THRESHOLD,
  LOGPROB_THRESHOLD,
  summariseSegments,
  isProbablySilence,
  isLexicalFiller,
  assessTranscription,
};
