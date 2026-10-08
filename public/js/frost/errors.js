// Error types this application manufactures itself.
//
// WHY THIS FILE EXISTS
//
// `err.name` is not a source identifier. Two subsystems inside one `try` can
// raise the same name, and a classifier reading only the name attributes the
// error to the subsystem it *expected* rather than the one that raised it.
// That is not hypothetical here: in 5.4.8 a 404 on a JavaScript file reported
// the user's microphone as unavailable, because `audioWorklet.addModule()`
// throws `AbortError` and so does `getUserMedia`. It was measured in a real
// browser with `gum: 1` in the same trace -- the device had been opened
// successfully two lines earlier.
//
// `AbortError` has FOUR producers in this codebase:
//
//   1. getUserMedia            -- genuinely a device error
//   2. audioWorklet.addModule  -- fixed in 5.4.9 by WakeWordSetupError
//   3. VoiceController._fetchWithTimeout   -- manufactured HERE
//   4. Frost.fetchWithDeadline             -- manufactured HERE
//
// 3 and 4 are the interesting ones, because *we* create the AbortController.
// They are currently safe only by call-graph separation: no path carries a
// timeout error to a permission classifier today. That is a property of the
// current call graph, not of the design, and it is one refactor from not
// holding. This file makes it a property of the design.
//
// THE SECOND REASON, WHICH STANDS ALONE
//
// An untagged `controller.abort()` makes the browser reject with
// `DOMException: The user aborted a request.` -- and the user did no such
// thing. A 30-second backend timeout is logged as a user action. That is a
// false statement about causation in the diagnostic record, which is the same
// family of defect as a comment that names the wrong mechanism: it does not
// merely fail to inform, it actively misdirects whoever reads it next.
//
// NOT MOVED HERE (yet): `WakeWordSetupError` still lives in
// WakeWordDetector.js. It belongs here on the merits, but it shipped in 5.4.9
// and is under external behavioural verification right now; moving it would
// invalidate a run that is in flight to settle whether the fix works. It can
// move once that closes.

/**
 * A fetch that exceeded a deadline we set ourselves.
 *
 * `name` is deliberately outside the getUserMedia family, so
 * `micPermissionFromDeviceError` returns `null` for it and records nothing.
 * That is the entire mechanism -- a grep proving this identifier shipped does
 * NOT prove it, because the classifier keys on `name` and nothing else.
 */
export class FrostTimeoutError extends Error {
  constructor(url, timeoutMs) {
    super(`Timed out after ${timeoutMs}ms: ${url}`);
    this.name = 'FrostTimeoutError';
    this.url = url;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Wrap a fetch in a deadline whose expiry is reported as OUR timeout.
 *
 * Two independent mechanisms, on purpose, because they fail in opposite
 * directions:
 *
 *   - `controller.abort(reason)` makes the browser reject with `reason`
 *     verbatim. Correct and precise, but the one-argument form of `abort()`
 *     is newer than `AbortController` itself; an older engine ignores the
 *     argument and rejects with a generic `AbortError` instead.
 *   - The `timedOut` flag is set before the abort and is therefore true on
 *     every engine that can run this file at all.
 *
 * The translation is deliberately narrow: it fires only when the timer
 * actually fired AND the rejection is still a generic `AbortError`. So a
 * `TypeError` from a network failure that lands in the same tick passes
 * through untouched rather than being relabelled a timeout, and on an engine
 * that DOES honour the reason the error is already a `FrostTimeoutError`, the
 * name check is false, and it passes through unchanged. Correct in both
 * worlds, and it never invents a timeout that did not happen.
 */
/**
 * Is this error OUR deadline expiring, as opposed to a real transport failure?
 *
 * The distinction is the whole point, and it is the same one lib/ttsProvider.js
 * had to learn the hard way about the XTTS probe:
 *
 *   A TIMEOUT IS NOT EVIDENCE OF FAILURE. A REFUSED CONNECTION IS.
 *
 * A retry is the correct response to a transport error -- the request provably
 * did not land, so sending it again cannot duplicate anything. A retry is the
 * WRONG response to our own deadline, because the request did land, the far
 * side is still working on it, and the second attempt is a second unit of real
 * work, not another chance at the first one. Where that work has side effects,
 * retrying a timeout executes them twice.
 *
 * Callers use this to retry the first class and never the second.
 */
export function isTimeoutError(err) {
  return Boolean(err) && err.name === 'FrostTimeoutError';
}

export function fetchWithDeadline(fetchImpl, url, options, timeoutMs) {
  if (typeof AbortController === 'undefined') {
    return fetchImpl(url, options);
  }
  const controller = new AbortController();
  const externalSignal = options && options.signal;
  const abortFromExternal = () => controller.abort(externalSignal.reason);
  if (externalSignal) {
    if (externalSignal.aborted) abortFromExternal();
    else externalSignal.addEventListener('abort', abortFromExternal, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new FrostTimeoutError(url, timeoutMs));
  }, timeoutMs);
  return fetchImpl(url, { ...options, signal: controller.signal })
    .catch(err => {
      if (timedOut && err && err.name === 'AbortError') {
        throw new FrostTimeoutError(url, timeoutMs);
      }
      throw err;
    })
    .finally(() => {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', abortFromExternal);
    });
}
