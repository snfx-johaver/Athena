/**
 * Frost — AudioHub
 *
 * One microphone. One AudioContext per sample rate. Released when the last
 * consumer lets go.
 *
 * Before this, three parts of Frost each called getUserMedia independently --
 * the wake word detector, the recorder, and the realtime mic -- and each made
 * its own AudioContext. They overlapped: the wake word detector's pause() only
 * stopped inference, so its stream stayed open while the recorder opened a
 * second one. The consequences were not subtle:
 *
 *   - the browser's recording indicator stayed lit after Frost had stopped
 *     listening, which is the kind of thing that makes a person distrust a
 *     microphone permission
 *   - the OS held the capture device open, and on some machines the second
 *     getUserMedia returned a stream with different characteristics or failed
 *     outright
 *   - AudioContexts accumulated. Browsers cap them (Chrome at six), and the
 *     cap is per page, not per feature, so a long session could reach a point
 *     where audio simply stopped working with no error anyone would connect to
 *     the cause
 *
 * Reference counting rather than a single owner because the consumers genuinely
 * overlap: the wake word detector keeps listening while a recording starts, so
 * "whoever stops last turns off the mic" is the only rule that does not either
 * cut someone off or leak.
 *
 * Sample rates are pooled rather than unified. The realtime path needs 24kHz
 * and the wake word path wants the device's native rate; an AudioContext's
 * sample rate is fixed at construction, so pretending one context can serve
 * both would mean resampling in the consumers. In practice this holds one
 * context, occasionally two, and never six.
 *
 * getUserMedia and AudioContext are injectable so the whole thing is testable
 * outside a browser -- there is no microphone in the environment this was
 * written in, and untested reference counting is how you get a mic that never
 * turns off.
 */

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.FrostAudioHub = api;
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Merged from the three original call sites. They asked for compatible
  // things, so one stream satisfies all of them.
  //
  // These constraints are explicit because the shared stream feeds wake-word,
  // recorder and realtime consumers; leaving one browser decision implicit can
  // make those paths behave differently. Echo cancellation is the important
  // barge-in defence because it suppresses Frost's own speaker output before
  // server-side VAD sees the microphone. Noise suppression and automatic gain
  // control (`autoGainControl`) are requested for the same shared capture pipeline rather than
  // relying on browser defaults. This is a requested configuration, not proof
  // of acoustic effectiveness: Joris must verify the result on the real
  // speaker and microphone setup. The shared hub is the only place where the
  // capture stream is opened, so putting the fields here ensures wake-word,
  // recorder and realtime all receive the same request instead of silently
  // diverging when a browser changes its defaults.
  //
  // This declaration is deliberately shared rather than copied into each
  // caller. A copied constraint object can drift: one path may retain browser
  // echo cancellation while another path silently falls back to defaults.
  // That split is especially dangerous during barge-in, because server-side
  // VAD receives the same microphone but only one consumer has requested the
  // browser processing intended to remove Frost's own output. The unit suite
  // checks the requested values and every acquisition path; it cannot prove
  // acoustic cancellation, which remains a real-device verification step.
  //
  // In particular, this is not a claim that a boolean makes speakers and
  // microphones acoustically isolated. The browser may decline a requested
  // processing mode, a device may not support it, or the room may be outside
  // the assumptions of the echo canceller. The value of stating the request
  // is that the browser has a deterministic opportunity to apply its normal
  // voice-processing path, and the request is visible to tests and review.
  // Keeping the fields at the hub boundary also prevents a future consumer
  // from opening a second stream with `{ audio: true }`, which would bypass
  // the same protections while appearing to work in a quiet local test.
  const DEFAULT_CONSTRAINTS = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };

  class AudioHub {
    constructor(options = {}) {
      this._getUserMedia = options.getUserMedia || null;
      this._AudioContextCtor = options.AudioContext || null;
      this._constraints = options.constraints || DEFAULT_CONSTRAINTS;

      this._stream = null;
      this._streamPromise = null;
      this._consumers = new Set();
      // consumerId -> nodes created against the shared context, disconnected
      // on release. The context outlives its consumers now, so nothing else
      // would ever tear them down.
      this._sources = new Map();
      // sampleRate key -> { context, refs:Set<consumerId> }
      this._contexts = new Map();
    }

    get active() {
      return this._consumers.size > 0;
    }

    get consumerCount() {
      return this._consumers.size;
    }

    get contextCount() {
      return this._contexts.size;
    }

    /**
     * Claim the shared microphone.
     *
     * @param {string} consumerId  stable name, e.g. 'wake-word'
     * @param {object} [options]
     * @param {number} [options.sampleRate]  required context sample rate
     * @returns {Promise<{stream, context, source}>}
     */
    async acquire(consumerId, options = {}) {
      if (!consumerId) throw new Error('AudioHub.acquire requires a consumer id');

      this._consumers.add(consumerId);

      let stream;
      try {
        stream = await this._ensureStream();
      } catch (err) {
        // A failed acquire must not leave a phantom consumer behind, or the
        // mic would never be released afterwards.
        this._consumers.delete(consumerId);
        this._releaseStreamIfIdle();
        throw err;
      }

      const entry = this._ensureContext(options.sampleRate, consumerId);
      const source = entry.context.createMediaStreamSource(stream);

      // Track it so release() can disconnect it. This matters more now than it
      // did before: the context is shared and outlives any single consumer, so
      // a source left connected is not cleaned up when the consumer's own
      // context closes -- because there is no longer a context of its own.
      // Every recording would add another live node to the same graph.
      if (!this._sources.has(consumerId)) this._sources.set(consumerId, []);
      this._sources.get(consumerId).push(source);

      return { stream, context: entry.context, source };
    }

    /**
     * Register a node the hub should disconnect when this consumer releases.
     * For analysers and processors hung off the shared context, which have the
     * same lifetime problem as the source node.
     */
    trackNode(consumerId, node) {
      if (!node || typeof node.disconnect !== 'function') return node;
      if (!this._sources.has(consumerId)) this._sources.set(consumerId, []);
      this._sources.get(consumerId).push(node);
      return node;
    }

    /**
     * Let go. The microphone stops only when the last consumer has released it.
     */
    release(consumerId) {
      if (!this._consumers.has(consumerId)) return;
      this._consumers.delete(consumerId);

      const nodes = this._sources.get(consumerId) || [];
      this._sources.delete(consumerId);
      nodes.forEach((node) => {
        try {
          node.disconnect();
        } catch (_) {
          // Already disconnected, or a context that has gone away underneath
          // it. Either way there is nothing left to release.
        }
      });

      for (const [key, entry] of this._contexts) {
        entry.refs.delete(consumerId);
        if (entry.refs.size === 0) {
          this._contexts.delete(key);
          try {
            const closing = entry.context.close();
            if (closing && typeof closing.catch === 'function') closing.catch(() => {});
          } catch (_) {
            // A context that refuses to close is not worth throwing over; the
            // important part is that we have stopped referencing it.
          }
        }
      }

      this._releaseStreamIfIdle();
    }

    /**
     * Stop everything regardless of who still thinks they hold it. For page
     * teardown and for the panic path.
     */
    releaseAll() {
      for (const consumerId of Array.from(this._consumers)) {
        this.release(consumerId);
      }
      // Belt and braces: if a consumer was never registered but a context
      // somehow exists, it still gets closed.
      for (const [key, entry] of this._contexts) {
        this._contexts.delete(key);
        try {
          const closing = entry.context.close();
          if (closing && typeof closing.catch === 'function') closing.catch(() => {});
        } catch (_) { /* see release() */ }
      }
      this._releaseStreamIfIdle();
    }

    _ensureStream() {
      if (this._stream) return Promise.resolve(this._stream);

      // Two consumers starting at once must not race into two getUserMedia
      // calls -- that is the original bug in miniature.
      if (this._streamPromise) return this._streamPromise;

      const getUserMedia = this._getUserMedia
        || ((constraints) => navigator.mediaDevices.getUserMedia(constraints));

      this._streamPromise = Promise.resolve(getUserMedia({ audio: this._constraints }))
        .then((stream) => {
          this._streamPromise = null;
          // Everyone may have given up while permission was pending. Do not
          // hold a mic nobody asked for any more.
          if (this._consumers.size === 0) {
            stopStream(stream);
            throw new Error('AudioHub: all consumers released before the stream arrived');
          }
          this._stream = stream;
          return stream;
        })
        .catch((err) => {
          this._streamPromise = null;
          throw err;
        });

      return this._streamPromise;
    }

    _ensureContext(sampleRate, consumerId) {
      const key = sampleRate ? String(sampleRate) : 'default';
      let entry = this._contexts.get(key);

      if (!entry) {
        const Ctor = this._AudioContextCtor
          || (typeof AudioContext !== 'undefined' ? AudioContext : null)
          || (typeof webkitAudioContext !== 'undefined' ? webkitAudioContext : null);
        if (!Ctor) throw new Error('AudioHub: no AudioContext available');

        let context;
        if (sampleRate) {
          try {
            context = new Ctor({ sampleRate });
          } catch (_) {
            // Safari has historically rejected an explicit sampleRate. A
            // context at the wrong rate that the consumer can resample beats
            // no audio at all.
            context = new Ctor();
          }
        } else {
          context = new Ctor();
        }

        entry = { context, refs: new Set() };
        this._contexts.set(key, entry);
      }

      entry.refs.add(consumerId);
      return entry;
    }

    _releaseStreamIfIdle() {
      if (this._consumers.size > 0) return;
      if (!this._stream) return;
      stopStream(this._stream);
      this._stream = null;
    }
  }

  function stopStream(stream) {
    if (!stream || typeof stream.getTracks !== 'function') return;
    try {
      stream.getTracks().forEach((t) => {
        if (t && typeof t.stop === 'function') t.stop();
      });
    } catch (_) { /* a track that cannot be stopped is already gone */ }
  }

  // One hub per page. Consumers import this rather than constructing their own,
  // which is the entire point.
  const sharedAudioHub = new AudioHub();

  return { AudioHub, sharedAudioHub, DEFAULT_CONSTRAINTS };
}));
