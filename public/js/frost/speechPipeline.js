'use strict';
// Wrapped in an IIFE so this file's top-level declarations are function-scoped.
//
// index.html loads five of these as classic <script> tags. Classic scripts
// share ONE global lexical scope, so a top-level `const` here collides with an
// identically-named `const` in a sibling file -- and that collision is a
// SyntaxError, which kills the ENTIRE script, not just the offending line.
//
// Four files in this directory declared `const api`. The first won; the other
// three never executed a single statement in the browser, so FrostState,
// FrostModes and the speech pipeline were absent from every page view. Node's
// require() gives each file its own scope, so the unit tests could not see it.
// AudioHub.js was wrapped from the start and was the only one that survived.
//
// The body below is deliberately left un-indented so this fix reads as a
// two-line diff rather than a thousand-line reindent.
(function () {

// Orders and overlaps text-to-speech for a streaming answer.
//
// WHY
//
// The voice loop is serial: generate the whole answer, synthesise the whole
// answer, play it. Two slow stages stacked instead of overlapped, and several
// seconds of silence during which Frost appears to have died.
//
// speechChunker.js cuts the stream into sentences. This module decides what to
// do with them: synthesis for a chunk starts the moment its text exists, while
// earlier chunks are still playing, but PLAYBACK is strictly in order. So the
// user hears the first sentence as soon as it is ready, and every later
// sentence has been synthesised during the playback of the one before it.
//
// WHY IT IS A SEPARATE MODULE
//
// `synthesize` and `play` are injected. In this environment there is no
// browser, no audio output and no way to hear the result, so the parts that
// cannot be verified -- fetch and HTMLAudioElement -- are kept trivial and
// pushed out to the caller, and everything with actual logic (ordering,
// overlap, interruption, error recovery) is tested here against fakes. This is
// the only way any of this behaviour gets verified at all before it ships.
//
// GUARANTEES
//
//   - Playback order matches enqueue order, always.
//   - At most `lookahead` syntheses are in flight, so a long answer cannot open
//     twenty parallel requests against the TTS service.
//   - A failed chunk is skipped, not fatal: losing one sentence beats losing the
//     rest of the answer.
//   - After stop(), nothing further is played -- including work already in
//     flight when stop() was called. An interruption that still lets the old
//     answer finish is not an interruption.

const DEFAULT_LOOKAHEAD = 2;

function createSpeechPipeline(options) {
  const opts = options || {};
  const synthesize = opts.synthesize;
  const play = opts.play;
  if (typeof synthesize !== 'function' || typeof play !== 'function') {
    throw new TypeError('createSpeechPipeline requires synthesize and play functions');
  }
  const lookahead = Number.isFinite(opts.lookahead) && opts.lookahead > 0
    ? opts.lookahead
    : DEFAULT_LOOKAHEAD;
  const onError = typeof opts.onError === 'function' ? opts.onError : () => {};
  const onSkip = typeof opts.onSkip === 'function' ? opts.onSkip : () => {};
  const dispose = (handle) => {
    if (!handle || typeof opts.dispose !== 'function') return;
    try { opts.dispose(handle); } catch (error) {
      try { onError(error); } catch (e) { /* listener's problem */ }
    }
  };

  // Each item: { text, promise } where promise resolves to the synthesised
  // handle, or to null if synthesis failed. It never rejects -- an unhandled
  // rejection sitting in a queue is a hazard, and the failure is already
  // recorded by resolving to null.
  const queue = [];
  let ended = false;
  let stopped = false;
  let running = false;
  let inFlight = 0;

  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  let spoken = 0;
  let failed = 0;

  function startSynthesis(item) {
    inFlight += 1;
    item.promise = Promise.resolve()
      .then(() => synthesize(item.text))
      .then(
        (handle) => {
          inFlight -= 1;
          if (stopped) { dispose(handle); return null; }
          return handle;
        },
        (err) => {
          inFlight -= 1;
          failed += 1;
          // Reported, not thrown. One failed sentence must not abort the answer.
          try { onError(err, item.text); } catch (e) { /* listener's problem */ }
          return null;
        },
      );
    // Kick any waiting chunks now that a slot has freed up.
    item.promise.then(pump, pump);
  }

  // Start synthesis for as many queued chunks as the lookahead allows.
  function pump() {
    if (stopped) return;
    for (const item of queue) {
      if (inFlight >= lookahead) break;
      if (!item.promise) startSynthesis(item);
    }
  }

  async function drain() {
    if (running) return;
    running = true;
    try {
      while (!stopped) {
        if (queue.length === 0) {
          if (ended) break;
          // Nothing to play yet and more may arrive. Yield and re-check; the
          // loop is restarted by enqueue()/end() so this is not a spin.
          break;
        }
        const item = queue.shift();
        pump();
        if (!item.promise) startSynthesis(item);
        const handle = await item.promise;
        // Re-check after every await: stop() may have been called while this
        // chunk was being synthesised, and playing it now would mean an
        // interruption that did not interrupt.
        if (stopped) { dispose(handle); break; }
        if (!handle) {
          onSkip(item.text);
          continue;
        }
        try {
          await play(handle, item.text);
          spoken += 1;
        } catch (err) {
          failed += 1;
          try { onError(err, item.text); } catch (e) { /* listener's problem */ }
        }
        if (stopped) break;
      }
    } finally {
      running = false;
      if (stopped || (ended && queue.length === 0)) resolveDone({ spoken, failed, stopped });
    }
  }

  return {
    // Add a chunk. Synthesis may start immediately; playback is queued.
    enqueue(text) {
      if (stopped || ended) return false;
      if (typeof text !== 'string' || !text.trim()) return false;
      queue.push({ text: text.trim(), promise: null });
      pump();
      drain();
      return true;
    },

    // No more chunks are coming. `done` resolves once the queue has drained.
    end() {
      if (stopped || ended) return;
      ended = true;
      if (!running) drain();
      if (!running && queue.length === 0) resolveDone({ spoken, failed, stopped });
    },

    // Abandon everything, including synthesis already in flight.
    stop() {
      if (stopped) return;
      stopped = true;
      for (const item of queue) {
        if (item.promise) item.promise.then(dispose);
      }
      queue.length = 0;
      if (!running) resolveDone({ spoken, failed, stopped });
    },

    done,
    get isStopped() { return stopped; },
    get queued() { return queue.length; },
    get stats() { return { spoken, failed, inFlight }; },
  };
}

const api = { createSpeechPipeline, DEFAULT_LOOKAHEAD };

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (typeof window !== 'undefined') {
  window.FrostSpeechPipeline = api;
}
})();
