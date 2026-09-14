'use strict';
// IIFE-wrapped classic script, same loading convention and same reason as
// speechChunker.js / speechPipeline.js / speechText.js.
(function () {

// Which engine actually spoke, and why it was not the one that was asked for.
//
// WHY THIS IS A MODULE AND NOT FOUR LINES IN VoiceController
//
// The same reason speechPipeline.js is a module: in this environment there is
// no browser, no audio and no way to observe a rail being drawn, so the part
// that is pure decision is pulled out to where it can be exercised against
// fakes, and the part that cannot be verified -- the actual `fetch`, the
// actual `dispatchEvent` -- stays trivial in the caller.
//
// That split is not cosmetic here. The requirement is not merely "show a
// warning"; it is "show a warning AND take it down again when the next turn
// recovers". A self-clearing indicator has a state machine, however small, and
// a source-grep assertion cannot tell whether it clears. This module is what
// makes "it clears" a thing a test can actually observe.
//
// THE DEFECT
//
// server.js has set `X-TTS-Fallback` on every degraded TTS response since
// health-first selection landed. Nothing in the browser read it. A Frost
// request that silently came back in Kokoro's `af_heart` -- a different voice,
// a different gender -- arrived as an ordinary 200 with audio in it, and the
// only way to notice was to recognise the voice by ear. That is a mechanism
// reporting success while delivering something else.
//
// This does NOT change the fallback. Degrading to Kokoro is deliberate and
// correct: silence is worse than the wrong voice, which is argued at the top
// of lib/ttsProvider.js. The point is to make the substitution HONEST.

/**
 * Read the engine report off a TTS response.
 *
 * Takes the response rather than a header bag so the caller cannot get the
 * header names subtly wrong in one of the two places it is used.
 *
 * Returns null when there is nothing trustworthy to read. A null must NOT be
 * reported as "healthy": it means "no information", and the whole point of
 * this file is to stop absence of information being rendered as good news.
 */
function describeTtsEngine(res) {
  if (!res || !res.headers || typeof res.headers.get !== 'function') return null;

  const engine = res.headers.get('X-TTS-Provider') || 'unknown';
  // Present ONLY when the server degraded -- see the `if (selection.fellBack)`
  // guard in server.js. So presence is the signal and content is the server's
  // verbatim explanation ("xtts liveness probe failed: probe did not answer
  // within 750ms", "FROST_ENABLED is off").
  //
  // Deliberately NOT re-worded on this side. A client paraphrase drifts from
  // the server's reasoning over time and sends whoever reads it looking in the
  // wrong place -- the exact failure mode of a comment that names the wrong
  // mechanism.
  const reason = res.headers.get('X-TTS-Fallback') || '';

  return { engine: String(engine), degraded: Boolean(reason), reason: String(reason) };
}

/**
 * Turn a report into the two things the interface needs, which are different
 * things and must not be collapsed into one.
 *
 *   `activity` is a LOG entry, and is null unless something degraded. It
 *   carries the verbatim reason and `ok: false`, so the existing activity rail
 *   renders it with the failure styling it already has. History: it SHOULD
 *   survive recovery, because "it degraded twice during that call" is exactly
 *   what is worth knowing afterwards.
 *
 *   `status` is the CURRENT engine and is emitted every time, including on a
 *   perfectly healthy response. That is what makes the indicator
 *   self-clearing: the next turn that genuinely reaches XTTS overwrites the
 *   warning and drops the bad flag, with nothing to dismiss by hand. An
 *   indicator that had to be dismissed, or that lingered after recovery, would
 *   be the same class of lie pointing the other way.
 *
 * The healthy status is emitted rather than suppressed for a second reason:
 * "which voice am I actually hearing" is the question the owner could not
 * answer from the interface at all. Answering it only when it goes wrong
 * leaves the right answer unverifiable.
 */
function ttsEngineEvents(report) {
  if (!report) return { activity: null, status: null };

  const activity = report.degraded
    ? {
        kind: 'tts',
        label: `Voice degraded to ${report.engine}`,
        detail: report.reason,
        // No duration. Nothing here was timed, and the activity rail renders
        // `ms` only when it was actually measured -- an unmeasured field is
        // absent rather than zero.
        ms: null,
        ok: false,
      }
    : null;

  const status = {
    engine: report.engine,
    degraded: report.degraded,
    reason: report.reason,
  };

  return { activity, status };
}

/**
 * The text the status row shows. Kept here, next to the rule, so the rail and
 * any future surface cannot word it differently.
 */
function formatEngineStatus(status) {
  if (!status) return '';
  return status.degraded ? `${status.engine} — ${status.reason}` : String(status.engine);
}

const api = { describeTtsEngine, ttsEngineEvents, formatEngineStatus };

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (typeof window !== 'undefined') {
  window.FrostTtsEngineReport = api;
}
})();
