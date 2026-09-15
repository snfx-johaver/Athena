'use strict';
// Wrapped in an IIFE for the same reason speechPipeline.js is: index.html loads
// these as classic <script> tags, which share ONE global lexical scope, and a
// top-level `const` here would collide with an identically-named one in a
// sibling file. That collision is a SyntaxError and kills the whole file
// silently. See the comment at the top of speechPipeline.js for the incident.
(function () {

// Streams microphone audio to the transcription service and emits partial
// transcripts while the user is still speaking.
//
// WHY
//
// Transcription was batch: record the whole utterance, stop, POST it, wait.
// Nothing appeared on screen until the turn was over. Measured against the
// live service with a real 7.4s utterance, paced to wall clock:
//
//   batch      first text at ~10064 ms  (utterance 7373 + silence 900 + POST 1791)
//   streaming  first partial at  2585 ms, final at ~10125 ms
//
// So the first words appear about 7.5 SECONDS earlier -- roughly 4.5s before
// the user has even stopped talking.
//
// WHAT THIS DOES NOT DO, STATED PLAINLY
//
// It does not make Frost answer faster. The final transcript lands within
// ~61 ms of where the batch path lands it, which is inside the noise. The
// answer cannot begin until the final transcript exists, and that moment has
// not moved. The win is that the user can SEE they are being heard. Anyone
// reading this expecting a throughput improvement should stop here: there
// isn't one, and claiming one would be false.
//
// WHY THE ENDPOINT DECISION IS NOT MADE HERE
//
// The service runs its own Silero VAD on the received audio and will close the
// stream after `max_inactivity_seconds` (2.5) of judged silence within
// `inactivity_window_seconds` (5.0), and drops the connection entirely after
// `max_no_data_seconds` (1.0) with no bytes at all.
//
// That is a SECOND endpointer, and if it were allowed to fire it would quietly
// become the authority -- overriding SPEECH_LEVEL_THRESHOLD and
// SILENCE_AFTER_SPEECH_MS in VoiceController.js, which were bought with a
// 20-turn measured corpus and a false-trigger incident in which a washing
// machine was transcribed as speech. Throwing that away for a default shipped
// by an upstream project would be the exact mistake the comment at
// VoiceController.js:710 warns about.
//
// So: this module sends CONTINUOUS audio, including silence, for as long as it
// is running. The server-side VAD therefore never fires, and VoiceController
// remains the only thing that decides when a turn has ended. Silence is not an
// absence of data here; it is data, and sending it is load-bearing.
//
// Those four service-side values are overridable via environment variables --
// the config object uses `SettingsConfigDict(env_nested_delimiter="__")`, so
// e.g. `MAX_INACTIVITY_SECONDS=30` works -- but we deliberately do not depend
// on that. Requiring a specific upstream configuration to stay correct is a
// coupling that breaks silently when a container is recreated. Sending
// continuous audio is correct with the stock defaults and with any other.
//
// WHY IT IS A SEPARATE MODULE
//
// The socket is injected. There is no browser, no microphone and no audio
// device in the environment this was written in, so the parts that cannot be
// verified here are kept trivial and pushed to the caller, and everything with
// real logic -- framing, PCM conversion, ordering, teardown, refusal to send
// after stop -- is tested against fakes. Same reasoning as speechPipeline.js.

// 250 ms rather than the 80 ms the capture worklet emits.
//
// Two independent constraints, and 250 ms is the only value that satisfies
// both comfortably.
//
//   UPPER BOUND. The service drops a connection that receives no bytes for
//   `max_no_data_seconds` = 1.0 s. Frames must be well inside that even if a
//   main-thread stall delays one, so anything approaching 1 s is unsafe.
//
//   LOWER BOUND. The server's per-IP WebSocket message budget. At the capture
//   worklet's native 80 ms a single 10-second turn sends 125 frames, which on
//   its own exceeds the 120-message realtime budget -- one turn would trip a
//   rate limiter built for a different traffic shape.
//
// 250 ms gives 4 frames/second: 40 frames for a full-length 10 s turn, and a
// comfortable 4x margin under max_no_data_seconds.
//
// It costs nothing in latency. The service will not transcribe until it holds
// `min_duration` = 1.0 s of audio, so frame granularity below that is invisible
// to the user. Measured: first partial was 2583-2590 ms across six consecutive
// runs at 250 ms frames, against 2891 ms at 100 ms frames -- i.e. the larger
// frame measured very slightly BETTER, and certainly not worse.
const DEFAULT_FRAME_MS = 250;

// The service's wire format, and it is not negotiable. audio_samples_from_file()
// calls sf.read(format="RAW", channels=1, samplerate=16000, subtype="PCM_16",
// endian="LITTLE"). There is no container and no content negotiation: bytes
// that are not exactly this are decoded as though they were, producing noise
// rather than an error.
const TARGET_SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2;

// Int16 range. Written out rather than inlined because the asymmetry is real
// (-32768 has no positive counterpart) and clamping to +32768 would wrap to
// the largest NEGATIVE value -- a loud sample becoming a loud opposite-phase
// sample, which is audible as a click and is exactly the kind of bug that
// survives review because it only shows up at full scale.
const INT16_MIN = -32768;
const INT16_MAX = 32767;

// Ceiling on audio held while the socket is still connecting. The recorder's
// own hard stop is 10 s (VoiceController's maxTimer), so this cannot silently
// truncate a legitimate turn.
const MAX_PENDING_SECONDS = 10;

/**
 * Convert mono Float32 samples in [-1, 1] to little-endian PCM16 bytes.
 * Exported for tests: it is pure, and the clamping edges matter.
 */
function floatTo16BitPCM(samples) {
  const out = new Uint8Array(samples.length * BYTES_PER_SAMPLE);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    let s = samples[i];
    if (!Number.isFinite(s)) s = 0;
    s = Math.round(s * INT16_MAX);
    if (s > INT16_MAX) s = INT16_MAX;
    else if (s < INT16_MIN) s = INT16_MIN;
    view.setInt16(i * BYTES_PER_SAMPLE, s, true);
  }
  return out;
}

/**
 * Linear-interpolation resample. The capture worklet already delivers 16 kHz,
 * so this is normally a no-op passthrough -- it exists so that attaching this
 * module to a context at some other rate degrades to slightly-worse audio
 * rather than to silently wrong-pitch audio, which transcribes as nonsense and
 * looks like a model failure rather than a plumbing one.
 */
function resampleLinear(samples, fromRate, toRate) {
  if (!fromRate || fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const n = Math.floor(samples.length / ratio);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const src = i * ratio;
    const i0 = Math.floor(src);
    const i1 = Math.min(i0 + 1, samples.length - 1);
    const frac = src - i0;
    out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
  }
  return out;
}

/**
 * @param {object} options
 * @param {function} options.openSocket   () => socket. Injected so tests can
 *   supply a fake. Must expose send/close and the usual on* handlers.
 * @param {function} [options.onPartial]  (text, { isFinal }) => void
 * @param {function} [options.onError]    (err) => void. Reported, never thrown:
 *   a transcription stream that fails must degrade to the batch path, not take
 *   the turn down with it.
 * @param {number}  [options.inputSampleRate=16000]
 * @param {number}  [options.frameMs=250]
 */
function createSttStream(options) {
  const opts = options || {};
  const openSocket = opts.openSocket;
  if (typeof openSocket !== 'function') {
    throw new TypeError('createSttStream requires an openSocket function');
  }
  const onPartial = typeof opts.onPartial === 'function' ? opts.onPartial : () => {};
  const onError = typeof opts.onError === 'function' ? opts.onError : () => {};
  const inputSampleRate = Number.isFinite(opts.inputSampleRate) && opts.inputSampleRate > 0
    ? opts.inputSampleRate
    : TARGET_SAMPLE_RATE;
  const frameMs = Number.isFinite(opts.frameMs) && opts.frameMs > 0
    ? opts.frameMs
    : DEFAULT_FRAME_MS;
  const samplesPerFrame = Math.round((TARGET_SAMPLE_RATE * frameMs) / 1000);

  let socket = null;
  let stopped = false;
  let started = false;
  let pending = new Float32Array(0);
  let framesSent = 0;
  let latest = '';
  let sawFinal = false;

  function report(err) {
    try { onError(err); } catch (_) { /* listener's problem, not ours */ }
  }

  function handleMessage(raw) {
    if (stopped) return;
    let text = null;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      // The service sends bare text for response_format=text and JSON
      // otherwise. Accept both rather than pinning one, so a config change
      // upstream degrades to "still works" instead of "silently empty".
      if (trimmed.startsWith('{')) {
        try {
          const parsed = JSON.parse(trimmed);
          text = typeof parsed.text === 'string' ? parsed.text : null;
        } catch (err) {
          report(err);
          return;
        }
      } else if (trimmed) {
        text = trimmed;
      }
    }
    if (text === null) return;
    // The service re-sends the full accumulated transcript each time, not a
    // delta, so `latest` is a replacement rather than an append. Appending
    // would duplicate every word already spoken -- which is what the batch
    // path's output would look like if this were got wrong, and is easy to
    // miss in a demo of a single short sentence.
    const normalised = text.replace(/\s+/g, ' ').trim();
    if (!normalised || normalised === latest) return;
    latest = normalised;
    try { onPartial(latest, { isFinal: false }); } catch (_) { /* listener's problem */ }
  }

  function flushFrames(force) {
    if (!socket || stopped) return;
    // Do not drain `pending` unless the socket can actually take the bytes.
    //
    // This guard is the whole reason the buffer survives the connect window.
    // Without it, frames captured between start() and onopen were sliced out
    // of `pending`, handed to sendBytes, dropped there for readyState !== 1,
    // and lost -- silently, and specifically the FIRST frames of the
    // utterance, so the transcript would open mid-word. A socket opens in a
    // few milliseconds on a LAN, which is exactly why this would have survived
    // testing and then shown up as "Whisper keeps missing my first word".
    if (socket.readyState !== 1) return;
    while (pending.length >= samplesPerFrame) {
      const frame = pending.subarray(0, samplesPerFrame);
      pending = pending.slice(samplesPerFrame);
      sendBytes(floatTo16BitPCM(frame));
    }
    if (force && pending.length > 0) {
      sendBytes(floatTo16BitPCM(pending));
      pending = new Float32Array(0);
    }
  }

  function sendBytes(bytes) {
    // readyState 1 === OPEN. Compared numerically rather than against
    // WebSocket.OPEN so this module can be tested without a WebSocket global.
    if (!socket || stopped || socket.readyState !== 1) return;
    try {
      socket.send(bytes);
      framesSent += 1;
    } catch (err) {
      report(err);
    }
  }

  return {
    start() {
      if (started || stopped) return false;
      started = true;
      try {
        socket = openSocket();
      } catch (err) {
        report(err);
        stopped = true;
        return false;
      }
      if (!socket) {
        stopped = true;
        return false;
      }
      socket.onmessage = (ev) => handleMessage(ev && ev.data !== undefined ? ev.data : ev);
      socket.onerror = (err) => report(err);
      socket.onopen = () => flushFrames(false);
      return true;
    },

    /**
     * Feed captured audio. Accepts the worklet's Float32Array chunks.
     *
     * Deliberately unconditional: there is no level check and no VAD here.
     * Silence must be transmitted, or the service's own endpointer takes over.
     * See the module header.
     */
    pushSamples(samples) {
      if (stopped || !samples || samples.length === 0) return;
      const converted = resampleLinear(samples, inputSampleRate, TARGET_SAMPLE_RATE);
      const merged = new Float32Array(pending.length + converted.length);
      merged.set(pending, 0);
      merged.set(converted, pending.length);
      pending = merged;
      // Bound the connect-window buffer. A socket that never opens would
      // otherwise grow this for the life of the utterance; capping at a few
      // seconds keeps the memory finite while being far longer than any real
      // LAN connect, so the cap never fires on the happy path.
      const maxPending = TARGET_SAMPLE_RATE * MAX_PENDING_SECONDS;
      if (pending.length > maxPending) {
        // Drop from the FRONT: if we must lose audio, lose the oldest, because
        // the newest is the part still being spoken.
        pending = pending.slice(pending.length - maxPending);
      }
      flushFrames(false);
    },

    /**
     * Stop sending and close. Any buffered remainder is flushed first so the
     * tail of the utterance is not discarded, then the socket is closed, which
     * is what prompts the service to emit its final transcript.
     */
    stop() {
      if (stopped) return;
      flushFrames(true);
      stopped = true;
      if (socket) {
        try { socket.close(); } catch (_) { /* already gone */ }
      }
      if (latest && !sawFinal) {
        sawFinal = true;
        try { onPartial(latest, { isFinal: true }); } catch (_) { /* listener's problem */ }
      }
    },

    get transcript() { return latest; },
    get framesSent() { return framesSent; },
    get isStopped() { return stopped; },
    get bufferedSamples() { return pending.length; },
  };
}

const api = {
  createSttStream,
  floatTo16BitPCM,
  resampleLinear,
  DEFAULT_FRAME_MS,
  TARGET_SAMPLE_RATE,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = api;
}
if (typeof window !== 'undefined') {
  window.FrostSttStream = api;
}
})();
