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
 *
 * SINCE 5.24.7 there is a second fabrication shape, and it is not quiet: the
 * decoder LOOP. Whisper repeats one sentence for the whole window and is
 * confident about it, so neither the acoustic gate nor the filler gate applies.
 * It is caught structurally, by counting repeated segments, and never by
 * length. See REPETITION_SEGMENT_FLOOR and the third branch of
 * assessTranscription.
 */

// Whisper's own defaults. Named so a reader can check them against upstream
// rather than wondering where they came from.
const NO_SPEECH_THRESHOLD = 0.6;
const LOGPROB_THRESHOLD = -1.0;

/**
 * How many identical segments before a transcript is a decoder loop.
 *
 * THIS IS A FLOOR, NOT A TUNING, AND THE DIFFERENCE MATTERS. It rests on
 * exactly ONE observation -- production 5.24.7, 2026-09-16 19:32, a silent room
 * that produced 13 segments of "I will show you how to make a very simple and
 * easy dessert." There is no corpus of GENUINE repetitive speech in this repo
 * against which a real threshold could be chosen, so a precise-looking number
 * here would be invented, and this file has already been burned three times by
 * exactly that (see the two falsified thresholds documented below).
 *
 * 6 is therefore picked to be obviously safe rather than optimal: under half
 * the one loop actually seen, so that case is caught with margin, and far above
 * anything a genuine turn produces, because six BYTE-IDENTICAL whole segments
 * is not a thing a person says. A human repeating themselves emphatically --
 * "very, very, very good" -- repeats WORDS inside one segment, which this does
 * not look at.
 *
 * What would justify moving it:
 *   DOWN  a corpus of real turns showing 4-5 identical segments never occurs in
 *         genuine speech, plus an observed loop shorter than 6.
 *   UP    a real turn that legitimately repeats a whole segment 6+ times. One
 *         such recording is enough; it has not been seen.
 * Neither exists today, so the number stays a floor and says so.
 */
const REPETITION_SEGMENT_FLOOR = 6;

/**
 * How many times, ON AVERAGE, each distinct phrase must recur before a
 * many-segment transcript is a decoder loop.
 *
 * WHY THIS EXISTS. REPETITION_SEGMENT_FLOOR counts the most-repeated SINGLE
 * segment, so a loop that cycles a SMALL VOCABULARY evades it entirely: no one
 * phrase has to reach six. SWEPT -- not derived -- against this module at
 * 5.25.2 by walking N upward for each vocabulary size k and recording the
 * largest N still KEPT:
 *
 *   k   largest N kept BEFORE   largest N kept AFTER
 *   2   10                      5
 *   3   15                      5
 *   4   20                      7
 *   5   25                      9
 *
 * The bound before was 5k: a cycle evades while ceil(N / k) <= 5, and that is
 * N <= 5k. An earlier pass at this recorded 6k-1 from a COARSE sample that
 * skipped N=13..16 and N=21..22, and the arithmetic was wrong as well. The
 * sweep above is exhaustive over N and is the number to trust; the monotonicity
 * of each row was checked too, so "largest kept" is a real boundary and not the
 * top of a ragged set.
 *
 * So the evadable loop LENGTH grew without limit as the vocabulary grew, which
 * is worse than the two-phrase case that prompted this. Meanwhile six slow,
 * deliberate, IDENTICAL "No."s -- ordinary speech -- were dropped. The old rule
 * was therefore strict in the wrong place and blind in the other.
 *
 * WHY DISTINCT-SEGMENT-COUNT IS THE RIGHT DISCRIMINATOR. A decoder loop is a
 * small vocabulary cycled many times; real speech of the same LENGTH has many
 * distinct segments. That difference survives any vocabulary size, where
 * counting one phrase does not.
 *
 * WHAT THIS DOES NOT DO, AND THE DOCSTRING MUST NOT PRETEND OTHERWISE. This is
 * not a total defence and the AFTER column above says so out loud. A pure
 * k-phrase cycle is now kept while N < max(REPETITION_SEGMENT_FLOOR, 2k), so
 * SHORT loops over a LARGE vocabulary still evade:
 *
 *   k=4, N=7   distinct 4, total 7, 4 * 2 = 8 > 7   maxRep 2   STILL KEPT
 *   k=5, N=9                                                   STILL KEPT
 *
 * That residual gap is left open deliberately. Closing it means either raising
 * the ceiling -- which eats genuine speech, and the KEEP controls in
 * tests/speech-evidence.js exist to make that visible -- or inventing a second
 * threshold with no corpus behind it, which is the mistake this file's history
 * is a list of. What the change does is collapse the evadable length from
 * unbounded-in-k to 2k-1, and it is claimed as exactly that and nothing more.
 *
 * THIS IS A CEILING, NOT A TUNING, AND THE DISTINCTION IS THE SAME ONE THE
 * FLOOR ABOVE MAKES. There is still no corpus of genuine repetitive
 * multi-phrase speech in this repo, so a precise-looking value here would be
 * invented, and this file has been burned three times by exactly that. 2 is the
 * WEAKEST NON-TRIVIAL CLAIM available -- "on average, every distinct phrase in
 * this turn occurred at least twice" -- chosen deliberately over a
 * comfortable-looking larger number, because anything larger reopens the hole
 * for longer vocabularies.
 *
 * What margin there is, measured against the fixtures that actually exist:
 *   * every genuine multi-segment fixture in tests/speech-evidence.js sits at
 *     mean cycle 1.0 -- all segments distinct, a full factor of two of headroom;
 *   * the one observed production loop sits at 6.5 (13 segments, 2 distinct);
 *   * the nearest genuine fixture WITH repetition ("Yes." x3, mean 3.0) never
 *     reaches this test, because it is below REPETITION_SEGMENT_FLOOR segments.
 *
 * THE KNOWN COST, STATED RATHER THAN ARGUED AWAY. A genuine turn of six or more
 * segments made of at most half as many distinct phrases is now dropped --
 * "Yes. Okay. Right. Yes. Okay. Right." No such recording has been observed. It
 * is counted as a loss, and it is the cheaper error: measured on the production
 * `logs` table on 2026-09-17, 85 of 89 evidence-less rejections in twelve hours
 * were Whisper hallucination on near-silence.
 *
 * What would justify moving it:
 *   UP    a real turn of 6+ segments whose distinct phrases each recur twice.
 *         One recording is enough; it has not been seen.
 *   DOWN  nothing. 2 is already the weakest value this rule can carry; below it
 *         the condition is "distinct <= total", which is every transcript.
 */
const REPETITION_MEAN_CYCLE_FLOOR = 2;

/**
 * The normal form used for every text comparison in this file.
 *
 * Lowercase, drop the punctuation Whisper sprinkles inconsistently, collapse
 * whitespace. Extracted rather than duplicated because the repetition rule
 * below needs EXACTLY the same normalisation the filler rule already used, and
 * two copies of a punctuation class in one file is a rot waiting to happen.
 */
function normaliseText(text) {
  if (typeof text !== 'string') return '';
  return text
    .toLowerCase()
    .replace(/[.!?,;:'"\u2019\u2018\u201c\u201d]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The largest number of segments sharing one normalised text.
 *
 * WHY SEGMENTS AND NOT THE STRING. Whisper's decoder loop is visible in the
 * STRUCTURE it returns: 13 segments, each with its own timestamps, each
 * carrying the same sentence. Counting substrings in the joined text would need
 * a sentence splitter and would then be reasoning about punctuation; the
 * segment array is the model's own statement of where it thought each utterance
 * began, and it is free.
 *
 * WHY EXACT-AFTER-NORMALISATION AND NOT A SIMILARITY SCORE. The observed loop
 * varied only in leading space, casing and trailing punctuation, which
 * normaliseText erases completely -- so the cheap comparison already catches the
 * shape actually seen. An edit-distance or token-overlap score would introduce a
 * SECOND number with no corpus behind it, on top of the floor, and this file's
 * history is a list of thresholds that looked measured and were not. If a loop
 * is ever observed that this misses because its repeats genuinely differ, that
 * recording is the evidence for adding a distance -- not the anticipation of it.
 *
 * Returns 0 when there is nothing to count, which is the same answer as "no
 * repetition" for the caller and is deliberately NOT distinguished: a backend
 * that omits segment text has not told us anything about repetition, and the
 * conservative direction here is to keep the turn.
 */
function maxSegmentRepetition(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return 0;

  const counts = new Map();
  let max = 0;

  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    const key = normaliseText(seg.text);
    if (!key) continue;
    const n = (counts.get(key) || 0) + 1;
    counts.set(key, n);
    if (n > max) max = n;
  }

  return max;
}

/**
 * How many segments carry any text at all, after normalisation.
 *
 * Separate from `segments.length` on purpose: a backend that emits empty or
 * whitespace-only segments must not inflate the denominator of the cycle
 * measurement below, which would make an ordinary turn look repetitive.
 */
function countTextBearingSegments(segments) {
  if (!Array.isArray(segments)) return 0;

  let n = 0;
  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    if (normaliseText(seg.text)) n++;
  }
  return n;
}

/**
 * How many DIFFERENT things were said, after normalisation.
 *
 * Reuses normaliseText rather than re-deriving a punctuation class, for the
 * same reason maxSegmentRepetition does: two copies of that regex in one file
 * is a rot waiting to happen, and a loop whose repeats differ only in casing
 * must count as one phrase here exactly as it does there.
 *
 * Returns 0 when there is nothing to count, which the caller treats as "no
 * evidence of a loop" rather than as a loop -- the conservative direction.
 */
function countDistinctSegments(segments) {
  if (!Array.isArray(segments)) return 0;

  const seen = new Set();
  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    const key = normaliseText(seg.text);
    if (!key) continue;
    seen.add(key);
  }
  return seen.size;
}

/**
 * Is this a small vocabulary cycled many times?
 *
 * Two conditions, and only one number is new:
 *
 *   1. At least REPETITION_SEGMENT_FLOOR text-bearing segments. The SAME
 *      constant the single-segment rule uses, reused deliberately so that no
 *      second count threshold is invented here. Below it nothing is even
 *      considered, so every short genuine turn is structurally out of reach --
 *      "Yes. Yes. Yes." cannot be touched by this no matter how it normalises.
 *
 *   2. Distinct phrases at most total / REPETITION_MEAN_CYCLE_FLOOR, i.e. the
 *      average phrase recurred at least twice.
 *
 * Written as a multiplication rather than a division so the comparison stays in
 * integers and cannot acquire a rounding argument.
 */
function isSmallVocabularyLoop(segments) {
  const total = countTextBearingSegments(segments);
  const distinct = countDistinctSegments(segments);

  if (distinct === 0) return false;
  if (total < REPETITION_SEGMENT_FLOOR) return false;

  return distinct * REPETITION_MEAN_CYCLE_FLOOR <= total;
}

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
 * The lexical signal. NOT a filter on its own -- see assessTranscription.
 *
 * The old blocklist dropped a turn on text alone, and that can never work: a
 * genuine "thank you very much" from the owner is textually identical to a
 * fabricated one, so filtering by text discards real speech to suppress fake
 * speech. That argument still stands and is why this is not used alone.
 *
 * What changed is that it is now paired with acoustic evidence, which supplies
 * the half the text can never supply. Measured against this deployment, that
 * pairing separates the two cases cleanly where neither signal does alone.
 *
 * It is anchored at both ends and matches the SHAPE of the artefact rather than
 * enumerating spellings, which is what fixes the original miss: "thank you very
 * much" is caught, and so is "thanks for watching", without either being listed
 * as a literal. "Thank you for adding that to the blog" is not matched, because
 * it is not filler. "Oh, oh, oh, oh" is not matched either -- repetition is not
 * the same shape as a single interjection, and a real recording produced it.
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
  const normalized = normaliseText(text);
  if (typeof text !== 'string') return false;
  if (!normalized) return true;
  if (normalized.length < 3) return true;
  return FILLER.test(normalized);
}

/**
 * "The model was not confident there was speech here."
 *
 * Weaker than isProbablySilence, which needs BOTH signals to condemn the clip.
 * This reads only no_speech_prob, and on its own it is NOT sufficient to drop a
 * turn -- measured below, real recordings reach 0.80 and 0.82.
 */
function isWeakSpeechEvidence(evidence, opts) {
  if (!evidence) return false;
  const noSpeechMax = opts && isFiniteNumber(opts.noSpeechThreshold)
    ? opts.noSpeechThreshold : NO_SPEECH_THRESHOLD;
  return isFiniteNumber(evidence.noSpeechProb) && evidence.noSpeechProb > noSpeechMax;
}

/**
 * The whole decision, in one place, for one transcription response.
 *
 * Returns the verdict AND the reason, because "dropped" without "why" is the
 * error branch that erases what happened -- the defect this release already
 * fixed once in the status rail.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS IS NOT A PURE ACOUSTIC THRESHOLD
 *
 * The first version of this file dropped a turn when BOTH no_speech_prob > 0.6
 * and avg_logprob < -1.0, using upstream's numbers so that nothing was invented.
 * It was tested by 28 checks and 11 mutations, and it did not work. Probing the
 * production Faster-Whisper before deploying, with pink noise at the level of
 * room tone, reproduced the reported defect exactly -- and the gate did not
 * fire:
 *
 *   INPUT                       no_speech_prob   avg_logprob   text
 *   pink noise  a=0.0015        0.8169           -0.9863       "Thank you."
 *   pink noise  a=0.001         0.8296           -0.8991       "Thank you."
 *   pink noise  a=0.02          0.8052           -0.8945       "You"
 *   white noise a=0.002         0.8276           -0.9067       "You"
 *   brown noise a=0.003         0.7915           -0.9009       "You"
 *
 *   real recording, 3s window   0.4792           -0.3803       "I'm feeling..."
 *   real recording, 3s window   0.5596           -0.6298       "Oh jungle, my..."
 *   real recording, 3s window   0.8022           -0.7996       "Oh, jungle, my..."
 *   real recording, 3s window   0.8159           -0.5255       "Oh, oh, oh, oh..."
 *   real recording, 3s window   0.6064           -0.9971       "You"
 *
 * Two things fall out of that table, and both contradict the original design.
 *
 * 1. NO NEGATIVE REACHES -1.0. Every fabrication sits at -0.89 to -0.99, so an
 *    AND gate requiring avg_logprob < -1.0 fires on none of them. The fix would
 *    have shipped, passed every test, and left the reported bug in place.
 *
 * 2. no_speech_prob DOES NOT SEPARATE THE CLASSES. Real recordings reach 0.80
 *    and 0.82, inside the 0.79-0.83 band the noise occupies. A threshold low
 *    enough to catch the fabrications also discards real speech -- silently,
 *    with no error, which the owner would experience as Frost ignoring him.
 *
 * So neither signal is a usable gate alone, and tightening either one trades a
 * fabricated turn for a lost one. What DOES separate them on this data is the
 * conjunction of a weak speech signal with the lexical shape of the artefact:
 * every fabrication is polite filler AND acoustically doubtful, while the real
 * recordings are either acoustically confident or are not filler. The lexical
 * half cannot work alone -- that argument has not changed -- but the acoustic
 * half is exactly what makes it usable, because it distinguishes a "thank you"
 * spoken into the microphone from a "thank you" conjured out of room tone.
 *
 * HONEST LIMITS. 13 clips, 7 synthetic negatives, 6 positives cut from a music
 * track rather than the owner's voice at his own microphone. That is enough to
 * FALSIFY the pure-threshold design, which is what it was gathered for, and it
 * is not enough to call the chosen rule validated. The single positive this
 * rule drops (0.6064 / "You") is a one-word transcript from a quiet passage and
 * is more likely an artefact than speech, but it is counted as a loss here
 * rather than argued away.
 * ---------------------------------------------------------------------------
 */
function assessTranscription(data) {
  const text = (data && typeof data.text === 'string' ? data.text : '').trim();
  const evidence = summariseSegments(data && data.segments);

  if (!text) {
    return { text: '', keep: false, reason: 'empty', evidence };
  }

  if (evidence) {
    // Both signals condemn it. Kept as the strongest case even though nothing
    // in the measured corpus reaches it -- a clip that trips both is not one
    // this system should be answering.
    if (isProbablySilence(evidence)) {
      return { text: '', keep: false, reason: 'no-speech', evidence };
    }
    // The case that actually occurs: doubtful acoustics plus the shape of the
    // artefact. Neither half would be enough on its own.
    if (isWeakSpeechEvidence(evidence) && isLexicalFiller(text)) {
      return { text: '', keep: false, reason: 'filler-weak-speech', evidence };
    }
    // THE THIRD SHAPE: a decoder loop. Long, CONFIDENT, and repetitive.
    //
    // Measured on production 5.24.7 at 2026-09-16 19:32, in a silent room:
    //
    //   segments 13   no_speech_prob 0.78125   avg_logprob -0.2716
    //   "Hello everyone, welcome to my channel. Today I will show you how to
    //    make a very simple and easy dessert." ... that sentence 13 times.
    //
    // Nothing above catches it, and each miss is correct on its own terms.
    // isProbablySilence needs avg_logprob < -1.0 and the model was CONFIDENT at
    // -0.27. isLexicalFiller matches short polite artefacts, and thirteen
    // sentences is not one. The transcript was accepted, rendered as the
    // owner's speech, and answered -- a dessert tutorial appeared in his chat
    // panel having said nothing at all.
    //
    // WHY THIS DOES NOT ALSO REQUIRE WEAK ACOUSTICS, which was the open
    // question and is the one place the report's own framing does not survive
    // checking. The report argues an AND would have missed this capture because
    // the CLIENT measured peak 60 / loudFrames 29. Those numbers never reach
    // this function -- it sees only Whisper's per-segment evidence -- and on
    // that evidence isWeakSpeechEvidence is 0.78125 > 0.6, i.e. TRUE. An AND
    // would have fired here. The conclusion stands anyway, for better reasons:
    //
    //   1. A loop is a DECODER pathology, not an acoustic one. This clip proves
    //      the model can be confident (-0.27) while emitting nonsense, so
    //      acoustic confidence is not evidence against a loop.
    //   2. ANDing on no_speech_prob > 0.6 would tune to this single capture's
    //      0.78 with no margin. The measured corpus in the tests already has
    //      genuine speech at 0.80-0.82 and spoken audio at 0.02 -- a loop on a
    //      LOUD clip would score near 0.02 and the AND would let it straight
    //      through, which is the failure this rule exists to stop.
    //
    // Dropping on repetition alone is the stronger claim, and its cost is
    // over-blocking genuine repetitive speech. That cost is paid down by the
    // floor being deliberately high rather than by an acoustic conjunction --
    // see REPETITION_SEGMENT_FLOOR. It is LAST of the three so that the two
    // older shapes keep their own reason codes unchanged: a clip that is filler
    // on weak acoustics still reports filler-weak-speech, not this.
    //
    // THE SECOND CONDITION, ADDED IN 5.25.2. The first counts the most-repeated
    // SINGLE segment, which a loop cycling a few phrases walks straight past --
    // swept, the largest evading loop was 5k segments, so alternating
    // "Ja."/"Nee." x10 was kept and a five-phrase cycle evaded to twenty-five.
    // isSmallVocabularyLoop asks the question that survives any vocabulary
    // size: how many DIFFERENT things were said, relative to how many were said
    // at all. It collapses the evadable length to 2k-1 rather than closing it
    // outright -- see REPETITION_MEAN_CYCLE_FLOOR, which states the residual
    // gap instead of claiming a total defence.
    //
    // It is OR'd onto the existing condition rather than replacing it, and the
    // floor is NOT raised. That is deliberate: the decoder-loop defence is
    // load-bearing on real audio every day, so this change can only ever make
    // it stricter. Nothing the old rule dropped can become kept.
    if (maxSegmentRepetition(data.segments) >= REPETITION_SEGMENT_FLOOR
        || isSmallVocabularyLoop(data.segments)) {
      return { text: '', keep: false, reason: 'repetition-loop', evidence };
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
  REPETITION_SEGMENT_FLOOR,
  REPETITION_MEAN_CYCLE_FLOOR,
  summariseSegments,
  maxSegmentRepetition,
  countTextBearingSegments,
  countDistinctSegments,
  isSmallVocabularyLoop,
  isProbablySilence,
  isWeakSpeechEvidence,
  isLexicalFiller,
  assessTranscription,
};
