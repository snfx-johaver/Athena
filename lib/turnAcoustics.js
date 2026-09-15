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
    // The censoring point this row was measured under.
    //
    // `meanLevel` and `loudFrames` only accumulate for frames that exceeded the
    // client's loudness threshold, so `meanLevel` is a TRUNCATED mean: it can
    // never report a value below that threshold, and it systematically
    // overstates the level of quiet speech -- which is exactly the case
    // far-field measurement exists to characterise. That is a property of the
    // statistic, not a bug, and it does not go away by choosing a better
    // constant.
    //
    // What it does mean is that two rows measured under different thresholds
    // are NOT COMPARABLE, because they are censored at different points. The
    // client shipped `> 25` for its whole life and now ships `> 10`; a corpus
    // spanning that change silently mixes two different statistics under one
    // field name, and nothing in the data says so.
    //
    // So every row carries the constant it was measured under. This has to come
    // FROM THE CLIENT rather than being stamped here from a server-side copy:
    // the server cannot know which client version a given browser is running,
    // and a cached browser measuring at 25 while the server annotates 10 would
    // produce exactly the confident-and-wrong row this release keeps finding.
    // The field's whole purpose is to record what THAT browser actually did.
    threshold: coerce(raw.threshold, MAX_LEVEL),
  };

  // Nothing usable survived. Say so, rather than logging a shell of nulls that
  // reads as though a measurement was taken.
  //
  // Deliberately keyed on the three LEVEL fields only. The counts describe the
  // measurement rather than being it, so a record whose levels are all garbage
  // is a broken instrument no matter how many times it polled. A correct client
  // always sends a numeric `peak` when it polled at all, so this cannot discard
  // a healthy silent turn. `threshold` is likewise an annotation, not a
  // reading -- a row is not evidence of anything just because it knows what
  // constant it would have used.
  if (out.peak === null && out.meanLevel === null && out.tilt === null) return null;
  return out;
}

// ---------------------------------------------------------------------------
// Which client produced this turn
//
// `/api/ai/transcribe` has TWO callers, and the log line that records a turn is
// route-level, so both land in the same corpus wearing the same shape:
//
//   public/js/frost/VoiceController.js  -- Frost's voice loop, which measures
//                                          acoustics and sends them
//   public/js/app.js:4785               -- the site chat microphone button,
//                                          which has no analyser at all
//
// The second one posts no `acoustics` field, so `sanitiseAcoustics(undefined)`
// returns null and the row reads `client: null` -- identical to the row a broken
// Frost analyser produces. That is the same failure this module was just changed
// to remove, one layer up: two causes, one value, no way to tell them apart.
//
// It also broke a falsification test I had published: "client: null on a dropped
// turn means the acoustics fix did not land." On a chat-mic turn that fires and
// is wrong, and it accuses a file the turn never entered.
//
// WHY NOT `model`. The request already carries one, and today the two callers
// happen to send different values. But `model` is configurable -- config.js
// resolves it from settings -- so the day someone points both at the same
// Whisper model the discriminator silently stops discriminating, with no test
// failing. A field whose job is to identify the caller should be set by the
// caller and mean nothing else.
//
// WHY A CLOSED SET. The value arrives from a browser and goes into a log. Every
// string this returns is one of the literals below, so a newline or an escape
// sequence cannot reach the corpus at all -- injection is impossible by
// construction rather than filtered. The cost is that an unlisted caller logs
// `unrecognised` instead of its own name; tests/transcribe-source-census.js
// fails when a caller exists that the list does not know about, so the two are
// kept in step where that can be checked rather than in a log nobody reads.
//
// The two failure words are deliberately different. `unidentified` means the
// request said nothing -- overwhelmingly a browser running cached JS from before
// this release, which resolves itself. `unrecognised` means it said something
// this server does not know, which is a bug or a probe. Same shape, different
// causes, different responses; collapsing them would repeat the mistake above.
// ---------------------------------------------------------------------------

// `frost-pre-listener` is the third caller, and it is the one that most needs
// to be distinguishable. It posts a clip the user never asked to have
// transcribed -- captured because the room crossed an energy gate -- and the
// overwhelming majority of its rows are DISCARDED after the transcript turns
// out not to contain the name. Without this label those discards would be
// indistinguishable from the owner's own turns being dropped as silence, which
// is the alarming reading of the same row.
//
// It is also the only instrument that can answer the question the name matcher
// cannot answer today: what does Whisper actually return for this owner saying
// "Hey Frost" in this room. Every one of these rows carries that text, so the
// accepted-spellings list in frostNameMatch.js can be widened from evidence
// instead of from guesswork.
const KNOWN_TURN_SOURCES = Object.freeze(['frost-voice', 'chat-mic', 'frost-pre-listener']);

function sanitiseTurnSource(value) {
  if (typeof value !== 'string' || value.length === 0) return 'unidentified';
  return KNOWN_TURN_SOURCES.includes(value) ? value : 'unrecognised';
}

module.exports = {
  sanitiseAcoustics,
  sanitiseTurnSource,
  KNOWN_TURN_SOURCES,
  MAX_LEVEL,
  MAX_TILT,
};
