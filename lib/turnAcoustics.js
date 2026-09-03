'use strict';

/**
 * Sanitise the acoustic measurements a browser reports for one recorded turn.
 *
 * WHAT THESE NUMBERS ARE
 *
 * The recorder measures peak and mean waveform level, and spectral tilt (a
 * high-band / low-band energy ratio), for each turn. They exist because of a
 * defect the server-side speech gate cannot see: a Google Home roughly three
 * metres from the owner's microphone announced that the washing machine had
 * finished, and it was transcribed and answered as his own speech.
 *
 * That turn is ACCEPTED, and correctly so -- it really is speech, so
 * `no_speech_prob` is confident and every signal the gate has says admit it.
 * The property that separates it from the owner's own voice is DISTANCE, and
 * distance leaves two signatures the recorder can measure for free.
 *
 * WHY THIS IS NOT A GATE
 *
 * There is no corpus of that room, that microphone and that speaker. Two
 * thresholds in this release were already falsified by going and measuring the
 * real service, one of them after passing 28 checks and 11 mutations. A
 * far-field bound guessed now would fail in the worst possible direction:
 * silently discarding things the owner actually said. So these values are
 * recorded and never branched on, and there are tests that fail if that
 * changes.
 *
 * WHY THEY NEED SANITISING AT ALL
 *
 * They arrive from the browser. That makes them user input on its way into a
 * log file, and a log is a place where user input has consequences: a string
 * with a newline in it is a log-injection vector, and an object lands in the
 * corpus as `[object Object]` -- which is worse than absent, because it still
 * looks like a reading.
 *
 * TWO DESIGN DECISIONS WORTH THE WORDS
 *
 * 1. Each field is coerced independently. A malformed `tilt` must not discard a
 *    valid `peak`. A partial measurement is still evidence, and this record is
 *    the only proof the turn happened at all.
 *
 * 2. Out-of-range values are REJECTED, not clamped. The bounds here are format
 *    guards rather than judgements about the audio: peak and mean come from a
 *    Uint8 waveform so they cannot exceed 255, and tilt is a ratio of two
 *    energies. A value outside those ranges is impossible, not extreme --
 *    it means the instrument is broken. Clamping would convert a broken
 *    instrument into a plausible number and put it in the corpus, which is
 *    precisely the class of failure this release has spent its time removing.
 */

const MAX_LEVEL = 255;   // Uint8 waveform sample, from getByteTimeDomainData
const MAX_TILT = 1000;   // energy ratio; a real room is nowhere near this

// A recording is capped at 10s and polled every 50ms, so 200 is the ceiling a
// correct client can reach. 1000 leaves 5x headroom for timer drift and a late
// clear while still rejecting an obviously impossible count.
const MAX_POLLS = 1000;

function coerce(value, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || value > max) return null;
  return Math.round(value * 1000) / 1000;
}

// Counts, unlike levels, must be whole. A fractional frame count means the
// instrument is broken, and per the module's second design rule that is
// rejected rather than rounded into something plausible.
function coerceCount(value) {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (value < 0 || value > MAX_POLLS) return null;
  return value;
}

function sanitiseAcoustics(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const out = {
    peak: coerce(raw.peak, MAX_LEVEL),
    meanLevel: coerce(raw.meanLevel, MAX_LEVEL),
    tilt: coerce(raw.tilt, MAX_TILT),
    // Carried so a zero can be told from an absence.
    //
    // The client used to discard its whole record when no frame crossed the
    // loudness threshold, which destroyed `peak` -- the one field measured
    // outside that threshold precisely so it would survive silence. Six
    // production turns proved the cost: every Whisper fabrication logged
    // `client: null`, each throwing away a real measured room floor that would
    // have said whether it was digital silence, a quiet room, or a television.
    //
    // These two counts are what make the restored record self-describing.
    // `loudFrames: 0` is a positive finding -- the analyser watched the whole
    // turn and the room never crossed threshold -- and it is not the same
    // statement as `polls: 0`, which means the analyser never ran at all.
    // Without them a reader of this corpus cannot separate the two, which is
    // the defect one layer up wearing a different coat.
    loudFrames: coerceCount(raw.loudFrames),
    polls: coerceCount(raw.polls),
  };

  // Nothing usable survived. Say so, rather than logging a shell of nulls that
  // reads as though a measurement was taken.
  //
  // Deliberately keyed on the three LEVEL fields only. The counts describe the
  // measurement rather than being it, so a record whose levels are all garbage
  // is a broken instrument no matter how many times it polled. A correct client
  // always sends a numeric `peak` when it polled at all, so this cannot discard
  // a healthy silent turn.
  if (out.peak === null && out.meanLevel === null && out.tilt === null) return null;
  return out;
}

module.exports = { sanitiseAcoustics, MAX_LEVEL, MAX_TILT };
