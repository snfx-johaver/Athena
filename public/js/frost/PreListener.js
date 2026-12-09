/**
 * The pre-conversation listener: energy notices speech, Whisper confirms the name.
 *
 * WHAT THIS REPLACES AND WHY
 *
 * The openWakeWord ONNX path. It was measured offline in Node -- no browser,
 * no microphone -- scoring narrowband room tone at 0.878 and HF-tilted hiss at
 * 0.855 while digital silence and plain white noise scored correctly at 0.098
 * and 0.114. In the owner's own production corpus a silent room scored 0.9694
 * and opened the panel, while his loudest measured speech in twenty minutes
 * scored 0.6065 and did not. The distribution is inverted, not mis-thresholded,
 * and the cause is that the model's entire negative training set was Gaussian
 * white noise (wakeword/training/generate_synthetic.py) so real room tone was
 * never a negative at all.
 *
 * Energy separates what the model could not:
 *
 *   the six production false fires   maxRms 0.0049 - 0.018
 *   the owner's actual speech        maxRms 0.05   - 0.33
 *
 * ---------------------------------------------------------------------------
 * THIS FILE DELIBERATELY DOES NOT TOUCH THE 16 kHz WORKLET.
 *
 * wake-word-processor.js resamples to 16 kHz for the model, and it has three
 * measured defects: no anti-alias filter (a 9 kHz tone survives decimation at
 * full amplitude), a -0.39% rate error (3.000 s in, 2.988 s out, measured at
 * 48000), and a per-quantum discontinuity from the clamped fraction carry.
 *
 * It is NOT retired by this change, because VoiceController._startSttStream
 * loads it independently for streaming transcription. That is a separate bug
 * with a separate fix.
 *
 * What matters here is that this file never goes near it. An AnalyserNode
 * reads the context at whatever rate the device gave us, and MediaRecorder
 * encodes at the stream's own rate. Both are rate-agnostic, so nothing here
 * assumes the 48000 the owner's browser happens to report today, and nothing
 * here would behave differently at 44100. That is a property worth keeping:
 * 48000 is his rate on this device in this browser, not a property of the
 * system.
 * ---------------------------------------------------------------------------
 */

import { VOICE_CONFIG } from './config.js?v=21';
import { fetchWithDeadline } from './errors.js?v=3';

/**
 * Our AudioHub identity.
 *
 * A distinct id from the wake word's, the recorder's and the STT stream's, so
 * that releasing one cannot release another. AudioHub keys consumers by string
 * id and closes the device only when the last one releases, so sharing an id
 * with another subsystem would mean whichever stopped first took the
 * microphone away from the other.
 */
const AUDIO_CONSUMER_ID = 'frost-pre-listener';

/**
 * The loudness gate, on the Uint8 waveform scale.
 *
 * DELIBERATELY THE SAME CONSTANT AS THE CONVERSATION RECORDER'S, AND NOT A NEW
 * NUMBER DERIVED FROM THE WAKE-WORD CORPUS.
 *
 * getByteTimeDomainData returns `128 + 128*x` for a normalised sample x, so
 * `|byte - 128| = 128*|x|` and this threshold is exactly `10/128 = 0.078125`
 * in normalised PEAK amplitude. That conversion is algebraic, not estimated.
 *
 * The corpus numbers quoted at the top of this file are RMS over an 80 ms
 * chunk -- a different statistic on a different scale, reached through a
 * different processing chain. Converting between them needs a crest factor,
 * which is an assumption, so no threshold here is derived from them. What is
 * used instead is the value the conversation recorder already ships, measured
 * against 20 real turns, reading the same kind of node on the same context for
 * the same purpose. Reusing a measured constant is not the same act as
 * inventing one.
 *
 * If this ever needs its own value it must be measured on this path, in these
 * units, on the owner's hardware. The turn corpus below is what would supply
 * that: every pre-listener capture is logged server-side with its own
 * acoustics, so the data accumulates without anyone guessing.
 */
const SPEECH_LEVEL_THRESHOLD = 10;

/** How often the analyser is read. Matches the conversation recorder's poll. */
const POLL_MS = 50;

/**
 * How long the rolling capture segment runs before it is recycled.
 *
 * WHY THERE IS PRE-ROLL AT ALL. If the recorder started when the energy gate
 * tripped, the clip would begin partway through the first syllable. For "Hey
 * Frost" that is survivable, because the name is the second word. For a bare
 * "Frost" it is not: the clip starts at "ost" and nothing matches. The failure
 * would be intermittent, would look exactly like the detector being deaf, and
 * is the specific complaint this whole change exists to fix.
 *
 * So MediaRecorder runs continuously and is recycled every PREROLL_MS while
 * nothing is happening, with each discarded segment thrown away. When the gate
 * trips mid-segment the recycle is cancelled and that segment becomes the
 * capture -- so it already contains up to PREROLL_MS of audio from BEFORE the
 * trigger, onset included.
 *
 * 2000ms bounds the clip: a captured utterance is at most PREROLL_MS + the
 * speech + the silence window, so roughly 4 s worst case for a two-word
 * phrase. Long enough to guarantee the onset, short enough that Whisper is not
 * being handed minutes of room tone.
 */
const PREROLL_MS = 2000;

/**
 * A hard ceiling on one capture, independent of the silence window.
 *
 * Someone talking continuously never produces a silence gap, so without this
 * the segment would grow without bound and the first transcription would
 * arrive minutes late carrying a monologue. The conversation recorder has the
 * same guard at 10000ms for the same reason; this one is shorter because a
 * name is not a sentence.
 */
const MAX_CAPTURE_MS = 8000;

/**
 * The states this reports, as a closed set.
 *
 * `null` is not in the list and is meaningful: it means the pre-listener has
 * never run, which is NOT the same as `idle`. A surface that painted `idle`
 * over "never started" would be the micMeterValue defect again -- a healthy
 * reading standing in for a measurement that never happened.
 */
export const PRE_LISTENER_STATES = Object.freeze({
  IDLE: 'idle',
  CAPTURING: 'capturing',
  TRANSCRIBING: 'transcribing',
  // Stopped listening, still holding the device. Frost is speaking, or the
  // conversation recorder owns the turn.
  PAUSED: 'paused',
  // Device released. Only mute reaches this.
  SUSPENDED: 'suspended',
  UNAVAILABLE: 'unavailable',
});

export class PreListener {
  /**
   * @param {object} opts
   * @param {Function} opts.getAudioHub   returns the shared AudioHub
   * @param {Function} opts.onTrigger     called with the verdict when the name matched
   * @param {Function} opts.onHeard       called with every completed transcription attempt
   * @param {Function} opts.onState       called with a PRE_LISTENER_STATES value
   * @param {Function} opts.onAudioLevel  called with a 0..1 level for the orb
   */
  constructor({ getAudioHub, onTrigger, onHeard, onState, onAudioLevel } = {}) {
    this._getAudioHub = getAudioHub;
    this.onTrigger = onTrigger || (() => {});
    this.onHeard = onHeard || (() => {});
    this.onState = onState || (() => {});
    this.onAudioLevel = onAudioLevel || (() => {});

    this.running = false;
    this.suspended = false;

    this._hub = null;
    this._claim = null;
    this._analyser = null;
    this._data = null;
    this._pollTimer = null;

    this._recorder = null;
    this._chunks = [];
    this._recycleTimer = null;
    this._capturing = false;
    this._captureStartedAt = 0;
    this._lastLoudAt = 0;
    this._maxCaptureTimer = null;

    // _poll() runs every POLL_MS, so a broken onAudioLevel throws on EVERY
    // tick. Logging each one would replace a swallowed diagnostic with a
    // console flood, which denies diagnostics just as effectively. The first
    // occurrence is reported in full and the rest are silent.
    this._audioLevelWarned = false;

    // Rate limiting. See lib/preListener.js for why both bounds exist: one
    // spaces out a burst, the other bounds the total against aiLimiter's
    // shared 30/minute budget.
    this._lastSendAt = 0;
    this._sendTimes = [];
    this._retryAt = 0;
    this._retryTimer = null;
    this._retryNotice = false;

    // Measured per capture and sent with the transcription, so the corpus can
    // later answer "what level was this room actually at" without anyone
    // guessing. Same shape as the conversation recorder's acoustics.
    this._acoustics = null;

    this._state = null;
    this._generation = 0;
    this._starting = null;
    this._pendingTranscriptions = 0;
  }

  get state() { return this._state; }

  _syncState() {
    if (!this.running) return;
    this._setState(this._capturing ? PRE_LISTENER_STATES.CAPTURING
      : this._pendingTranscriptions ? PRE_LISTENER_STATES.TRANSCRIBING : PRE_LISTENER_STATES.IDLE);
  }

  _setState(next) {
    if (this._state === next) return;
    this._state = next;
    try { this.onState(next); } catch (err) {
      // Reported, not swallowed -- see _report for why the empty block was a
      // liability rather than caution.
      console.error('[Frost] Pre-listener onState handler failed:', err && err.message);
    }
  }

  /**
   * Arm the pre-listener.
   *
   * Idempotent: calling start() on a running instance is a no-op rather than a
   * second claim. AudioHub would tolerate the repeat acquire -- consumers are a
   * Set -- but it would push a second source node, and the duplicate would
   * survive until release() and keep the graph alive.
   */
  async start() {
    if (this.running) return true;
    const generation = this._generation;
    if (this._starting) {
      const attempt = this._starting;
      const started = await attempt.promise;
      if (attempt.generation === generation) return started;
      if (generation !== this._generation || this.suspended) return false;
      return this.start();
    }
    const attempt = { generation, promise: this._acquire(generation) };
    this._starting = attempt;
    try {
      return await attempt.promise;
    } finally {
      if (this._starting === attempt) this._starting = null;
    }
  }

  async _acquire(generation) {
    const hub = typeof this._getAudioHub === 'function' ? this._getAudioHub() : null;
    if (!hub) return false;

    try {
      // No sampleRate requested, so this joins the shared default context
      // rather than forcing a second one into existence. Everything below
      // reads the context at whatever rate the device supplies.
      const claim = await hub.acquire(AUDIO_CONSUMER_ID);
      // Permission can resolve after mute, pause or stop. Serialize claims so
      // releasing this retired acquisition cannot release a newer recorder.
      if (generation !== this._generation || this.suspended) {
        hub.release(AUDIO_CONSUMER_ID);
        return false;
      }
      this._hub = hub;
      this._claim = claim;

      const analyser = claim.context.createAnalyser();
      analyser.fftSize = 2048;
      claim.source.connect(analyser);
      hub.trackNode(AUDIO_CONSUMER_ID, analyser);

      this._analyser = analyser;
      this._data = new Uint8Array(analyser.fftSize);

      this.running = true;
      this.suspended = false;
      if (!this._startRecorderCycle()) return false;
      this._pollTimer = setInterval(() => this._poll(), POLL_MS);
      this._setState(PRE_LISTENER_STATES.IDLE);
      return true;
    } catch (err) {
      if (generation !== this._generation || this.suspended) return false;
      console.warn('[Frost] Pre-listener could not start:', err && err.message);
      this._teardown();
      this._setState(PRE_LISTENER_STATES.UNAVAILABLE);
      this._report({ ok: false, reason: 'microphone-unavailable', message: err.message });
      return false;
    }
  }

  /**
   * Stop listening WITHOUT releasing the device.
   *
   * THIS IS THE FEEDBACK-LOOP GUARD AND IT IS NOT OPTIONAL.
   *
   * Frost's own text-to-speech says the word "Frost". A transcript matcher
   * pointed at Frost's own output does not misfire occasionally -- it matches
   * reliably and correctly, and every reply re-triggers the next one. That is
   * a runaway loop, not an edge case, and it is designed out here rather than
   * discovered in production.
   *
   * It does NOT rely on acoustic echo cancellation. `echoCancellation: true`
   * is set in AudioHub's constraints, but it has never been verified on the
   * owner's hardware, and this is precisely the loop where an unverified
   * assumption would be catastrophic rather than cosmetic. Suspension is the
   * guarantee; AEC is at best a second layer underneath it.
   *
   * Pause is deliberately NOT suspend. The device stays open because the
   * conversation is still going and will hand the microphone straight back;
   * releasing and re-acquiring on every spoken sentence would flicker the
   * browser's recording indicator and re-run permission checks. Only mute
   * releases -- see suspend().
   */
  pause() {
    if (!this.running && !this._starting) return;
    this.running = false;
    this._generation++;
    this._pendingTranscriptions = 0;

    if (this._pollTimer) { clearInterval(this._pollTimer); this._pollTimer = null; }
    if (this._recycleTimer) { clearTimeout(this._recycleTimer); this._recycleTimer = null; }
    if (this._maxCaptureTimer) { clearTimeout(this._maxCaptureTimer); this._maxCaptureTimer = null; }
    if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; }

    // Drop any capture in flight. Audio recorded up to the moment Frost
    // started speaking is not worth the risk of the tail containing his voice.
    const rec = this._recorder;
    this._recorder = null;
    this._capturing = false;
    this._chunks = [];
    this._acoustics = null;
    if (rec && rec.state !== 'inactive') {
      try { rec.ondataavailable = null; rec.onstop = null; rec.stop(); } catch (err) {
        console.warn('[Frost] Pre-listener could not stop the recorder while pausing:', err && err.message);
      }
    }

    try { this.onAudioLevel(0); } catch (err) {
      console.warn('[Frost] Pre-listener onAudioLevel failed while pausing:', err && err.message);
    }
    this._setState(PRE_LISTENER_STATES.PAUSED);
  }

  /**
   * Resume after a pause. Refuses on a suspended listener, because the device
   * is gone and only resumeFromSuspend() can get it back -- reporting success
   * here would light a listening indicator over a released microphone, which
   * is the exact defect #182 was written to remove.
   */
  resume() {
    if (this.running) return true;
    if (this.suspended) return false;
    if (!this._claim || !this._analyser) return false;

    this.running = true;
    this._lastLoudAt = 0;
    if (!this._startRecorderCycle()) return false;
    this._pollTimer = setInterval(() => this._poll(), POLL_MS);
    this._setState(PRE_LISTENER_STATES.IDLE);
    return true;
  }

  /**
   * Release the microphone.
   *
   * This is what mute calls, and it must actually release rather than merely
   * stop polling. The #182 policy is that the microphone's life is the mute
   * preference's life: a muted Frost with a lit microphone indicator is the
   * defect that policy exists to prevent, and "we stopped reading the buffer"
   * is not the same statement as "the device is closed".
   */
  suspend() {
    if (!this.running && !this._claim) {
      // Nothing to release. Report SUSPENDED anyway so a caller that muted
      // before the listener ever armed still sees the honest state, rather
      // than the null that means "never ran".
      this.suspended = true;
      this._generation++;
      this._setState(PRE_LISTENER_STATES.SUSPENDED);
      return;
    }
    this._teardown();
    this.suspended = true;
    this._setState(PRE_LISTENER_STATES.SUSPENDED);
  }

  async resumeFromSuspend() {
    if (this.running) return true;
    this.suspended = false;
    return this.start();
  }

  stop() {
    this._teardown();
    this._setState(null);
  }

  _teardown() {
    this.running = false;
    this._generation++;
    this._pendingTranscriptions = 0;

    if (this._pollTimer) { clearInterval(this._pollTimer); this._pollTimer = null; }
    if (this._recycleTimer) { clearTimeout(this._recycleTimer); this._recycleTimer = null; }
    if (this._maxCaptureTimer) { clearTimeout(this._maxCaptureTimer); this._maxCaptureTimer = null; }
    if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null; }

    // Detach the discard handler before stopping, so a recycle in flight does
    // not fire a send after teardown.
    const rec = this._recorder;
    this._recorder = null;
    this._capturing = false;
    this._chunks = [];
    if (rec && rec.state !== 'inactive') {
      try { rec.ondataavailable = null; rec.onstop = null; rec.stop(); } catch (err) {
        console.warn('[Frost] Pre-listener could not stop the recorder while stopping:', err && err.message);
      }
    }

    if (this._hub) {
      try { this._hub.release(AUDIO_CONSUMER_ID); } catch (err) {
        console.warn('[Frost] Pre-listener could not release the audio hub:', err && err.message);
      }
    }
    this._hub = null;
    this._claim = null;
    this._analyser = null;
    this._data = null;

    try { this.onAudioLevel(0); } catch (err) {
      console.warn('[Frost] Pre-listener onAudioLevel failed while stopping:', err && err.message);
    }
  }

  // -------------------------------------------------------------------------
  // The rolling recorder
  // -------------------------------------------------------------------------

  _startRecorderCycle() {
    if (Date.now() < this._retryAt) {
      this._scheduleRetry();
      return true;
    }
    try {
      if (!this._claim?.stream) throw new Error('Microphone stream is unavailable');
      if (typeof MediaRecorder === 'undefined') throw new Error('This browser has no MediaRecorder');
      // Default mimeType, exactly as the conversation recorder does. The
      // server hands the bytes to faster-whisper, which decodes via ffmpeg and
      // does not care which container the browser chose.
      const rec = new MediaRecorder(this._claim.stream);
      this._chunks = [];

      rec.ondataavailable = (e) => {
        if (this._recorder !== rec || !this.running) return;
        if (e.data && e.data.size > 0) this._chunks.push(e.data);
      };

      rec.onstop = () => {
        if (this._recorder !== rec || !this.running) return;
        const chunks = this._chunks;
        this._chunks = [];
        // `_capturing` is read at STOP time, not at start time: a segment that
        // began as a throwaway becomes the capture if the gate tripped while
        // it was running. That is the whole point of the pre-roll.
        if (this._capturing) {
          this._capturing = false;
          this._send(chunks);
        }
        // Re-arm unconditionally while running, including after a send, so the
        // listener is never deaf between utterances.
        if (this.running) this._startRecorderCycle();
      };
      rec.onerror = event => {
        if (this._recorder === rec) this._recorderUnavailable(event.error || new Error('Microphone recorder failed'));
      };

      rec.start();
      this._recorder = rec;
      this._scheduleRecycle();
      if (this._retryNotice) this._report(null);
      return true;
    } catch (err) {
      this._recorderUnavailable(err);
      return false;
    }
  }

  _recorderUnavailable(error) {
    console.warn('[Frost] Pre-listener recorder failed:', error.message);
    this._teardown();
    this._setState(PRE_LISTENER_STATES.UNAVAILABLE);
    this._report({ ok: false, reason: 'recorder-failed', message: error.message });
  }

  _scheduleRetry() {
    if (this._retryTimer) clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      if (this.running && !this._recorder) this._startRecorderCycle();
    }, Math.min(Math.max(0, this._retryAt - Date.now()), 2147483647));
  }

  _throttle(retryAfter) {
    const now = Date.now();
    const value = typeof retryAfter === 'string' ? retryAfter.trim() : '';
    const seconds = /^\d+$/.test(value) ? Number(value) : NaN;
    const date = value && !Number.isFinite(seconds) ? Date.parse(value) : NaN;
    const retryAt = Number.isSafeInteger(seconds) && seconds >= 0
      ? now + seconds * 1000 : Number.isFinite(date) ? Math.max(now, date) : now + 60000;
    this._retryAt = Math.max(this._retryAt, Number.isSafeInteger(retryAt) ? retryAt : now + 60000);
    if (this._recycleTimer) { clearTimeout(this._recycleTimer); this._recycleTimer = null; }
    if (this._maxCaptureTimer) { clearTimeout(this._maxCaptureTimer); this._maxCaptureTimer = null; }
    const rec = this._recorder;
    this._recorder = null;
    this._capturing = false;
    this._chunks = [];
    this._acoustics = null;
    if (rec && rec.state !== 'inactive') {
      try { rec.ondataavailable = null; rec.onstop = null; rec.stop(); } catch (error) {
        this._recorderUnavailable(error);
        return;
      }
    }
    this._scheduleRetry();
    this._report({ ok: false, reason: 'transcribe-throttled',
      message: `Wake listener rate limited; retrying in ${Math.ceil((this._retryAt - now) / 1000)} seconds.` });
  }

  _scheduleRecycle() {
    if (this._recycleTimer) clearTimeout(this._recycleTimer);
    this._recycleTimer = setTimeout(() => {
      if (!this.running || this._capturing) return;
      // Defer the recycle while the room is loud. Stopping and restarting has
      // a short gap, and dropping that gap in the middle of a word would lose
      // the onset the pre-roll exists to protect.
      if (Date.now() - this._lastLoudAt < POLL_MS * 4) {
        this._scheduleRecycle();
        return;
      }
      const rec = this._recorder;
      if (rec && rec.state !== 'inactive') {
        try { rec.stop(); } catch (err) {
          console.warn('[Frost] Pre-listener could not stop the recorder while recycling:', err && err.message);
        }
      }
    }, PREROLL_MS);
  }

  // -------------------------------------------------------------------------
  // The energy gate
  // -------------------------------------------------------------------------

  _poll() {
    if (!this.running || !this._analyser) return;

    this._analyser.getByteTimeDomainData(this._data);

    let maxAmplitude = 0;
    for (let i = 0; i < this._data.length; i++) {
      const amplitude = Math.abs(this._data[i] - 128);
      if (amplitude > maxAmplitude) maxAmplitude = amplitude;
    }

    // Drive the orb. Same normalisation the detector used, so the visual
    // behaviour the owner already reports as working does not change.
    try { this.onAudioLevel(Math.min(1, maxAmplitude / 128)); } catch (err) {
      // Latched: see _audioLevelWarned in the constructor. Every tick would
      // otherwise log, and control flow here must not change -- the energy gate
      // below is the whole point of the poll and a display failure must not
      // stop it.
      if (!this._audioLevelWarned) {
        this._audioLevelWarned = true;
        console.warn('[Frost] Pre-listener onAudioLevel failed while polling (logged once):', err && err.message);
      }
    }

    const now = Date.now();
    const loud = maxAmplitude > SPEECH_LEVEL_THRESHOLD;
    if (loud) this._lastLoudAt = now;

    if (this._acoustics) {
      this._acoustics.polls += 1;
      if (maxAmplitude > this._acoustics.peak) this._acoustics.peak = maxAmplitude;
      if (loud) {
        this._acoustics.sumLevel += maxAmplitude;
        this._acoustics.loudFrames += 1;
      }
    }

    if (!this._capturing) {
      if (loud && this._maySend(now)) this._beginCapture(now);
      return;
    }

    // Read per poll rather than hoisted: VOICE_CONFIG is populated
    // asynchronously by loadVoiceConfig(), so capturing this once at arm time
    // would pin the default and make the admin setting inert. That exact
    // defect is documented on SILENCE_AFTER_SPEECH_MS in VoiceController.
    const silenceMs = VOICE_CONFIG.PRE_LISTENER_SILENCE_MS;
    if (now - this._lastLoudAt > silenceMs) this._endCapture();
  }

  _beginCapture(now) {
    this._capturing = true;
    this._captureStartedAt = now;
    this._lastLoudAt = now;
    if (this._recycleTimer) { clearTimeout(this._recycleTimer); this._recycleTimer = null; }

    this._acoustics = {
      peak: 0, sumLevel: 0, loudFrames: 0, polls: 0,
    };

    this._maxCaptureTimer = setTimeout(() => {
      if (this._capturing) this._endCapture();
    }, MAX_CAPTURE_MS);

    this._setState(PRE_LISTENER_STATES.CAPTURING);
  }

  _endCapture() {
    if (this._maxCaptureTimer) { clearTimeout(this._maxCaptureTimer); this._maxCaptureTimer = null; }
    // The send happens in onstop, where the encoded blob actually exists.
    const rec = this._recorder;
    if (rec && rec.state !== 'inactive') {
      try { rec.stop(); } catch (error) { this._recorderUnavailable(error); }
    } else {
      this._capturing = false;
      this._syncState();
    }
  }

  /**
   * Both rate bounds, checked before a capture is allowed to begin.
   *
   * Checked at BEGIN rather than at send, so a refused capture costs nothing
   * and the microphone is never recording audio that has already been decided
   * against.
   */
  _maySend(now) {
    if (now < this._retryAt || !this._recorder) return false;
    if (now - this._lastSendAt < VOICE_CONFIG.PRE_LISTENER_MIN_INTERVAL_MS) return false;
    const windowStart = now - 60000;
    this._sendTimes = this._sendTimes.filter((t) => t > windowStart);
    return this._sendTimes.length < VOICE_CONFIG.PRE_LISTENER_MAX_PER_MINUTE;
  }

  // -------------------------------------------------------------------------
  // Transcription and the name decision
  // -------------------------------------------------------------------------

  async _send(chunks) {
    if (!this.running || Date.now() < this._retryAt) return;
    if (!chunks || chunks.length === 0) { this._syncState(); return; }
    const generation = this._generation;
    this._pendingTranscriptions++;

    const now = Date.now();
    this._lastSendAt = now;
    this._sendTimes.push(now);

    this._syncState();

    const acoustics = this._acoustics;
    this._acoustics = null;

    try {
      const blob = new Blob(chunks, { type: (chunks[0] && chunks[0].type) || 'audio/webm' });
      const base64 = await this._blobToBase64(blob);
      if (generation !== this._generation || !this.running || Date.now() < this._retryAt) return;

      // BOUNDED. Until 5.24.8 this was a bare `fetch` with no deadline, and it
      // was the only transcribe call site in the codebase without one --
      // VoiceController routes every request it makes through the same helper.
      // A bare fetch has no timeout of its own, so a backend that accepted the
      // connection and never answered left this promise pending forever: the
      // `finally` below never ran, the pre-listener never returned to IDLE,
      // and the listener stopped hearing anything with NO error raised and
      // nothing on screen to say so. That is the worst shape a failure can
      // take here, because it is indistinguishable from a quiet room.
      //
      // The expiry arrives as FrostTimeoutError and is caught below like any
      // other failure, so it reaches the owner as a visible message instead of
      // silence. See errors.js for why the deadline carries our own name.
      const res = await fetchWithDeadline(async (url, options) => {
        const response = await fetch(url, options);
        return { ok: response.ok, status: response.status,
          retryAfter: response.headers?.get('Retry-After'), data: response.ok ? await response.json() : null };
      }, VOICE_CONFIG.WHISPER_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audio: base64,
          model: VOICE_CONFIG.WHISPER_MODEL,
          // Forced, not auto-detected. Whisper's language detection is least
          // reliable on the shortest input it will ever see, and a two-word
          // name is exactly that. The owner confirms he pronounces it the
          // English way, so English is the right forcing -- see the `vorst`
          // note in frostNameMatch.js for what happens when it swings Dutch
          // anyway.
          language: 'en',
          acoustics: acoustics ? {
            peak: acoustics.peak,
            meanLevel: acoustics.loudFrames > 0 ? acoustics.sumLevel / acoustics.loudFrames : 0,
            loudFrames: acoustics.loudFrames,
            polls: acoustics.polls,
            threshold: SPEECH_LEVEL_THRESHOLD,
          } : undefined,
          source: 'frost-pre-listener',
        }),
      }, VOICE_CONFIG.PRE_LISTENER_TRANSCRIBE_TIMEOUT_MS);
      if (generation !== this._generation || !this.running) return;

      if (!res.ok) {
        if (res.status === 429) {
          this._throttle(res.retryAfter);
          return;
        }
        // A failed request is NOT a non-match. Reporting it as one would put a
        // dead backend and a silent room in the same bucket, which is the
        // distinction this whole surface exists to preserve.
        this._report({ ok: false, reason: 'transcribe-failed', status: res.status });
        return;
      }

      const data = res.data;

      // `filtered` is the server's hallucination verdict and is null when the
      // transcript was kept. A dropped transcript must never be treated as a
      // match, and must never be displayed as an empty transcript either --
      // those are different facts. See lib/speechEvidence.js, whose measured
      // table shows every fabrication is polite filler ("Thank you.", "You"),
      // none of which contains a proper noun.
      if (data.filtered) {
        this._report({ ok: true, filtered: data.filtered, text: '', speech: data.speech || null });
        return;
      }

      const matcher = (typeof window !== 'undefined' && window.FrostNameMatch) || null;
      if (!matcher) {
        // The classic script did not load. Say so; do not silently behave as
        // though nothing matched, which would be indistinguishable from a
        // quiet room and would hide a broken deploy.
        this._report({ ok: false, reason: 'matcher-missing', text: data.text || '' });
        return;
      }

      const assistant = window.FrostPersona?.assistantName() || 'Frost';
      let verdict = matcher.matchFrostName(data.text || '', assistant);
      const profiles = VOICE_CONFIG.WAKE_PROFILES?.profiles;
      if (profiles) {
        const configured = window.FrostWakeProfiles;
        if (!configured) {
          this._report({ ok: false, reason: 'matcher-missing', text: data.text || '' });
          return;
        }
        const phrase = configured.matchProfile(data.text || '', profiles, assistant);
        const canonical = profiles.find(profile => profile.phrases.some(value =>
          ['{assistant}', 'hey {assistant}'].includes(value.toLowerCase().trim())));
        verdict = phrase || (verdict.matched && canonical ? { ...verdict, profileId: canonical.id }
          : { matched: false, reason: 'phrase-not-configured' });
      }
      this._report({
        ok: true,
        filtered: null,
        text: data.text || '',
        speech: data.speech || null,
        verdict,
      });

      if (verdict.matched) {
        try { this.onTrigger(verdict); } catch (err) {
          console.error('[Frost] Pre-listener trigger handler failed:', err && err.message);
        }
      }
    } catch (err) {
      if (generation === this._generation && this.running) {
        this._report({ ok: false, reason: 'error', message: err && err.message });
      }
    } finally {
      if (generation === this._generation) {
        this._pendingTranscriptions--;
        this._syncState();
      }
    }
  }

  _report(result) {
    this._retryNotice = result?.reason === 'transcribe-throttled';
    try { this.onHeard(result); } catch (err) {
      // A display must not break the mic -- but it must not be INVISIBLE
      // either, and until 5.24.8 this was a bare `catch {}`. When the
      // "transcribing…" pill stuck permanently in production, this swallow was
      // one of the two live hypotheses and the empty block is precisely why it
      // could not be ruled out from the logs. It was not the cause; the cost of
      // finding that out was an evening. Keeping the mic alive and saying
      // nothing are separable, so they are now separated.
      console.error('[Frost] Pre-listener onHeard handler failed:', err && err.message);
    }
  }

  _blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const s = String(reader.result || '');
        const comma = s.indexOf(',');
        resolve(comma === -1 ? s : s.slice(comma + 1));
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }
}

export { AUDIO_CONSUMER_ID as PRE_LISTENER_CONSUMER_ID, SPEECH_LEVEL_THRESHOLD as PRE_LISTENER_SPEECH_LEVEL_THRESHOLD };
