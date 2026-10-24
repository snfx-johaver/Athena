'use strict';

// --- The SearXNG call, with a deadline that actually covers the operation. ---
//
// THE DEFECT. server.js issued this request as a bare, unbounded fetch:
//
//     const resp = await fetch(url);
//     ...
//     const data = await resp.json();
//
// No AbortController, no timeout, no deadline of any kind. A client-side
// deadline was added to public/js/app.js and it does help the browser -- the
// user gets their turn back. But it helps ONLY the browser. The Node process
// was still holding the socket, the upstream connection and an open Express
// response for as long as SearXNG felt like holding them, with nobody left
// waiting for the answer. A client deadline in front of an unbounded server
// call does not bound the hang; it hides it, and it hides it on the side where
// the resource is actually consumed.
//
// A SECOND, NARROWER DEFECT, worth naming separately because a fix for the
// first does not imply a fix for it: the timeout has to cover `resp.json()`,
// not just `fetch()` settling. An upstream that sends `200 OK` promptly and
// then trickles its body is the *characteristic* shape of an overloaded search
// aggregator -- headers are cheap, results are not. A deadline that stops at
// time-to-first-byte reads as if it bounds the request and does not.
//
// So the deadline here spans both phases. `controller.abort()` errors the
// response body stream, so the abort ends a trickling body rather than merely
// detaching this process from it: the socket is released, not orphaned.
//
// A TIMEOUT IS NOT EVIDENCE OF FAILURE. A REFUSED CONNECTION IS. The two are
// returned as different outcomes for the same reason public/js/frost/errors.js
// separates them: "SearXNG unreachable" sends the owner to debug a dead
// backend, and a slow backend is a different investigation with a different
// fix. Collapsing them is a lie about what was observed.
//
// `fetchImpl` and `setTimeoutImpl` are injectable so the suite can prove the
// body-trickle case in microseconds. A test that genuinely waits out a 15s
// deadline is the first thing someone disables under CI pressure, and a
// disabled suite guards nothing.

// Above the real worst case, not near it. A deadline tightened until it fires
// on healthy searches does not bound a hang -- it removes the feature, and it
// removes it invisibly, because /api/ai/search still answers, just never with
// results. Sits under the client's 10000ms so the server is the side that
// reports the timeout, with the client deadline as the backstop rather than
// the primary.
const SEARXNG_TIMEOUT_MS = 8000;

// The server's own caps on what it will forward to the model. These are the
// numbers the client's context-bounding arithmetic is measured against, so
// they live in one place rather than as literals at the call site.
const MAX_RESULTS = 5;
const MAX_CONTENT_CHARS = 300;

function buildSearchUrl(baseUrl, query) {
  return String(baseUrl).replace(/\/+$/, '')
    + '/search?q=' + encodeURIComponent(query)
    + '&format=json&categories=general&engines=google,duckduckgo,brave&language=en&pageno=1';
}

function searxngTimeoutError(url, timeoutMs) {
  const err = new Error('SearXNG deadline of ' + timeoutMs + 'ms expired: ' + url);
  err.name = 'SearxngTimeoutError';
  err.timeoutMs = timeoutMs;
  return err;
}

function normaliseResults(data) {
  const results = (data && Array.isArray(data.results)) ? data.results : [];
  return results.slice(0, MAX_RESULTS).map((r) => ({
    title: (r && r.title) || '',
    url: (r && r.url) || '',
    content: String((r && r.content) || '').slice(0, MAX_CONTENT_CHARS),
  }));
}

// Resolves { ok: true, results } or { ok: false, reason: 'timeout' | 'unreachable' | 'http', status }.
//
// Deliberately does NOT throw for the expected failures. The caller is an
// Express handler whose only job is to map an outcome to a status code, and a
// try/catch that has to re-inspect err.name to tell a timeout from a dead
// socket is how the two get collapsed back into one message.
async function searchSearxng(options) {
  const opts = options || {};
  if (!String(opts.baseUrl || '').trim()) return { ok: false, reason: 'not_configured' };
  const timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : SEARXNG_TIMEOUT_MS;
  const doFetch = opts.fetchImpl || fetch;
  const setTimer = opts.setTimeoutImpl || setTimeout;
  const clearTimer = opts.clearTimeoutImpl || clearTimeout;
  const url = buildSearchUrl(opts.baseUrl, opts.query);

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimer(() => {
    timedOut = true;
    controller.abort(searxngTimeoutError(url, timeoutMs));
  }, timeoutMs);

  try {
    const resp = await doFetch(url, { signal: controller.signal });
    if (!resp.ok) return { ok: false, reason: 'http', status: resp.status };
    // INSIDE the try and INSIDE the timer's lifetime. The timer is cleared in
    // the finally, not here -- moving the clear to just after the headers is
    // the exact defect this module exists to close, and it would look like a
    // tidy-up.
    const data = await resp.json();
    return { ok: true, results: normaliseResults(data) };
  } catch (e) {
    if (timedOut) return { ok: false, reason: 'timeout', timeoutMs };
    return { ok: false, reason: 'unreachable', message: (e && e.message) || 'fetch failed' };
  } finally {
    clearTimer(timer);
  }
}

module.exports = {
  searchSearxng,
  buildSearchUrl,
  normaliseResults,
  SEARXNG_TIMEOUT_MS,
  MAX_RESULTS,
  MAX_CONTENT_CHARS,
};
