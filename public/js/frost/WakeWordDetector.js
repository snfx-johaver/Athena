/**
 * Frost Wake Word — Browser-Side Detector
 *
 * Uses onnxruntime-web to run the full openWakeWord inference pipeline
 * directly in the browser:
 *   1. Captures mic audio via AudioWorklet (16kHz mono)
 *   2. Feeds 80ms chunks → melspectrogram.onnx → mel features
 *   3. Accumulates mel frames → embedding_model.onnx → embeddings
 *   4. Accumulates embeddings → frost.onnx → detection score
 *
 * Requires ONNX models in /models/wakeword/:
 *   melspectrogram.onnx, embedding_model.onnx, frost.onnx
 *
 * Loads onnxruntime-web when detection starts, avoiding the inference runtime
 * cost for visitors who never activate Frost voice.
 */

// openWakeWord inference constants
const CHUNK_SIZE = 1280;         // 80ms at 16kHz
const MEL_BANDS = 32;
const MEL_FRAMES_PER_CHUNK = 5;
const MEL_WINDOW = 76;          // mel frames needed for one embedding
const MEL_HOP = 5;              // slide between embeddings
const N_CONTEXT = 16;           // consecutive embeddings for classification
const MODELS_BASE = '/models/wakeword';
const ORT_SCRIPT_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.0/dist/ort.min.js';
let ortReady = null;

function loadOnnxRuntime() {
  if (globalThis.ort) return Promise.resolve(globalThis.ort);
  if (ortReady) return ortReady;
  ortReady = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = ORT_SCRIPT_URL;
    script.async = true;
    script.dataset.snfxOnnxRuntime = 'true';
    script.addEventListener('load', () => {
      if (globalThis.ort) resolve(globalThis.ort);
      else reject(new Error('onnxruntime-web loaded without exposing globalThis.ort'));
    }, { once: true });
    script.addEventListener('error', () => reject(new Error('onnxruntime-web failed to load')), { once: true });
    document.head.appendChild(script);
  }).catch(error => {
    ortReady = null;
    throw error;
  });
  return ortReady;
}

async function validateClassifierSession(session, ort) {
  if (session.inputNames.length !== 1 || session.outputNames.length !== 1) {
    throw new Error('Wake classifiers require one input and one output');
  }
  const result = await session.run({
    [session.inputNames[0]]: new ort.Tensor('float32', new Float32Array(16 * 96), [1, 16, 96]),
  });
  const score = result[session.outputNames[0]]?.data;
  if (!score || score.length !== 1 || !Number.isFinite(score[0]) || score[0] < 0 || score[0] > 1) {
    throw new Error('Wake classifiers must return one finite probability between 0 and 1');
  }
}

export async function validateCustomWakeModel(buffer) {
  const ort = await loadOnnxRuntime();
  ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.0/dist/';
  ort.env.wasm.numThreads = 1;
  let session;
  try {
    session = await ort.InferenceSession.create(buffer, { executionProviders: ['wasm'] });
    await validateClassifierSession(session, ort);
  } finally {
    if (session) await session.release();
  }
}

// Identifies this consumer to the shared AudioHub. Stable, because releasing
// under a different name than you acquired under leaves the microphone on.
const AUDIO_CONSUMER_ID = 'wake-word';

/**
 * The hub is loaded as a classic script before this module, so it is on the
 * window by the time anything here runs. Resolved lazily rather than at import
 * time so the ordering is not load-bearing.
 */
function getAudioHub() {
  const hub = (typeof window !== 'undefined' && window.FrostAudioHub)
    ? window.FrostAudioHub.sharedAudioHub
    : null;
  if (!hub) {
    throw new Error('[WakeWord] FrostAudioHub is not loaded — check the script order in index.html');
  }
  return hub;
}

/**
 * An error raised while building the audio graph, AFTER the microphone was
 * successfully acquired.
 *
 * It exists to answer one question the raw error cannot: did this come from the
 * device? A peer proved it cannot be answered from `err.name`. Chrome throws
 * `AbortError` when `audioWorklet.addModule()` fails to load its script, and
 * `AbortError` is also a getUserMedia error, so `micPermissionFromDeviceError`
 * classified a 404 on a JavaScript file as `unavailable` -- reporting the user's
 * microphone as broken two lines after that microphone was successfully opened,
 * with `gum: 1` in the same trace.
 *
 * `name` is deliberately outside the getUserMedia family, which is the whole
 * mechanism: the classifier already declines to answer for unrecognised names,
 * so wrapping at the boundary needs no agreement between the two files and no
 * shared marker string. The classifier is unchanged; it is simply no longer
 * shown an error it was never entitled to interpret.
 *
 * `cause` keeps the original for logging, so nothing is lost for a human.
 */
export class WakeWordSetupError extends Error {
  constructor(cause) {
    super(cause && cause.message ? cause.message : String(cause));
    this.name = 'WakeWordSetupError';
    this.cause = cause;
  }
}

export class WakeWordDetector {
  /**
   * @param {Object} options
   * @param {number} [options.threshold=0.85] - Detection confidence threshold
   * @param {number} [options.cooldownMs=2000] - Min ms between detections
   * @param {Function} [options.onDetected] - Callback(confidence) on detection
   * @param {Function} [options.onAudioLevel] - Callback(rms) on each audio chunk (0-1 range)
   */
  constructor({ threshold = 0.85, cooldownMs = 2000, consecutiveRequired = 3, warmupMs = 1500, onDetected = () => {}, onAudioLevel = null, model = null } = {}) {
    if (model && (typeof model.url !== 'string' || !/^\/uploads\/wake\/[a-f0-9-]{36}\.onnx$/.test(model.url))) {
      throw new Error('Wake model must be a stored same-origin upload');
    }
    this.model = model;
    this.threshold = threshold;
    this.cooldownMs = cooldownMs;
    this.consecutiveRequired = consecutiveRequired;
    // Opening the mic produces a startup transient (AGC settling, a click as the
    // stream connects) that can score high before any real speech. Ignore
    // detections until the input has settled.
    this.warmupMs = warmupMs;
    this.onDetected = onDetected;
    this.onAudioLevel = onAudioLevel;

    // Rolling wake word measurement window. See takeReport().
    this._window = null;
    this._resetWindow();

    // ONNX sessions
    this.melspecSession = null;
    this.embeddingSession = null;
    this.frostSession = null;

    // Audio pipeline
    this.audioContext = null;
    this.stream = null;
    this.workletNode = null;

    // Suspended means: models still loaded, but the audio graph is torn down
    // and the microphone claim released. Distinct from paused (claim held,
    // worklet silent) and from stopped (models discarded). Initialised here so
    // `resume()`'s guard reads a real boolean on a detector that has never
    // been suspended, rather than `undefined`.
    this.suspended = false;

    // Inference state
    this.melBuffer = [];
    this.embeddingBuffer = [];
    this.lastDetection = 0;
    this.consecutiveHits = 0;
    this.running = false;
    this.modelsLoaded = false;
    this.listeningSince = 0;

    // WHY THESE TWO EXIST, when `modelsLoaded` and `running` already do.
    //
    // Both of the paths below leave the detector alive, silent, and NOT
    // throwing -- so `initialize()` resolves, no catch runs, and every existing
    // flag reads exactly as it does on a healthy page. A peer measured the
    // consequence in production: a dead wake word and a command centre showing
    // a clean board, indistinguishable from a working one in every meter.
    //
    // `modelsLoaded === false` cannot tell the difference between "the 2.9 MB
    // of ONNX is still downloading" (~32s cold) and "the download failed and
    // never will". Those are a progress report and a fault. One field cannot
    // be both, so the fault gets its own.
    this.unsupported = null;   // 'insecure-context' when AudioWorklet is unavailable
    this.modelsFailed = false; // the download was attempted and did not succeed
  }

  /**
   * Load ONNX models and start listening on the microphone.
   * Throws if models are missing or mic access is denied.
   */
  async initialize() {
    // An insecure context must be detected HERE, before the device is touched.
    //
    // This check used to live only in `_attachWorklet`, which runs after
    // `hub.acquire()`. A peer measured what that actually does in Chrome on a
    // plain-HTTP LAN origin: `navigator.mediaDevices` is `undefined` in an
    // insecure context, so `hub.acquire()` throws
    // `Cannot read properties of undefined (reading 'getUserMedia')` and the
    // secure-context branch is never reached. Their control proves it -- the
    // warning below printed 0 times while `modelsLoaded` read 1, so the path
    // ran in full and simply never got there.
    //
    // The result was that `unsupported` had exactly one writer and that writer
    // sat DOWNSTREAM OF A CALL THE DIAGNOSED CONDITION ALSO BREAKS. The state
    // was unreachable, so `needs https` -- the one message here that names
    // something the user can actually fix -- could never appear. They got
    // `unavailable` and no hint about the scheme.
    //
    // Generalised: a diagnostic state is unreachable if its only writer is
    // downstream of something the condition it diagnoses also breaks. Detect a
    // precondition before consuming the thing it is a precondition for.
    if (!window.isSecureContext) {
      console.warn('[WakeWord] HTTPS required for AudioWorklet — wake word detection unavailable');
      this.unsupported = 'insecure-context';
      // Deliberately NOT a `return`. Recording the fact and acting on it are
      // separate concerns, and returning here would conflate them.
      //
      // On Chromium `hub.acquire()` below throws immediately, so nothing
      // survives anyway -- but on engines that DO expose `mediaDevices`
      // insecurely the acquire succeeds and `_attachWorklet`'s secondary guard
      // still gives the user an analyser-only mic level. An early return would
      // have bought reachability on the engine I can measure at the cost of a
      // working fallback on the ones I cannot.
    }

    let ort = null;
    try {
      ort = await loadOnnxRuntime();
    } catch (error) {
      console.warn('[WakeWord] onnxruntime-web unavailable — wake word disabled, mic level still active:', error.message);
      // A blocked CDN is a fault, not a slow download. Without this the
      // detector sits at modelsLoaded=false forever and the surface would
      // report "loading" for the rest of the session -- a progress bar that
      // never arrives is a worse lie than an error, because it asks the user
      // to keep waiting.
      this.modelsFailed = true;
    }

    // Load all three ONNX models in parallel
    if (ort) {
      // Configure WASM paths for onnxruntime-web
      ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.0/dist/';
      ort.env.wasm.numThreads = 1; // Avoid requiring crossOriginIsolated headers

      console.log('[WakeWord] Loading ONNX models...');
      const loadedSessions = [];
      try {
        // Fetch models as ArrayBuffers
        const [melBuf, embBuf, frostBuf, frostDataBuf] = await Promise.all([
          fetch(`${MODELS_BASE}/melspectrogram.onnx`).then(r => { if (!r.ok) throw new Error(`melspectrogram fetch failed: ${r.status}`); return r.arrayBuffer(); }),
          fetch(`${MODELS_BASE}/embedding_model.onnx`).then(r => { if (!r.ok) throw new Error(`embedding_model fetch failed: ${r.status}`); return r.arrayBuffer(); }),
          fetch(this.model?.url || `${MODELS_BASE}/frost.onnx`).then(r => { if (!r.ok) throw new Error(`wake classifier fetch failed: ${r.status}`); return r.arrayBuffer(); }),
          this.model ? Promise.resolve(null)
            : fetch(`${MODELS_BASE}/frost.onnx.data`).then(r => { if (!r.ok) throw new Error(`frost.onnx.data fetch failed: ${r.status}`); return r.arrayBuffer(); }),
        ]);
        console.log(`[WakeWord] Models fetched: mel=${melBuf.byteLength}B, emb=${embBuf.byteLength}B, classifier=${frostBuf.byteLength}B, externalData=${frostDataBuf?.byteLength || 0}B`);
        const sessionOpts = { executionProviders: ['wasm'] };
        // Load sequentially to reduce peak memory pressure
        const melspec = await ort.InferenceSession.create(melBuf, sessionOpts);
        loadedSessions.push(melspec);
        console.log('[WakeWord] melspectrogram model loaded');
        const embedding = await ort.InferenceSession.create(embBuf, sessionOpts);
        loadedSessions.push(embedding);
        console.log('[WakeWord] embedding model loaded');
        // frost.onnx uses external data file for weights
        const frostOpts = this.model ? sessionOpts : {
          executionProviders: ['wasm'],
          externalData: [{ path: 'frost.onnx.data', data: frostDataBuf }],
        };
        const frost = await ort.InferenceSession.create(frostBuf, frostOpts);
        loadedSessions.push(frost);
        if (this.model) await validateClassifierSession(frost, ort);
        console.log('[WakeWord] frost model loaded');
        this.melspecSession = melspec;
        this.embeddingSession = embedding;
        this.frostSession = frost;
        this.modelsLoaded = true;
        console.log('[WakeWord] All models loaded');
        // Log input/output names for debugging
        console.log('[WakeWord] mel inputs:', this.melspecSession.inputNames, 'outputs:', this.melspecSession.outputNames);
        console.log('[WakeWord] emb inputs:', this.embeddingSession.inputNames, 'outputs:', this.embeddingSession.outputNames);
        console.log('[WakeWord] frost inputs:', this.frostSession.inputNames, 'outputs:', this.frostSession.outputNames);
      } catch (err) {
        for (const session of loadedSessions) {
          if (typeof session.release !== 'function') continue;
          try { await session.release(); } catch (releaseError) {
            console.error('[WakeWord] Model cleanup failed:', releaseError.message);
          }
        }
        console.warn('[WakeWord] Models failed to load — wake word disabled, mic level still active:', err);
        // Recorded, not rethrown. The no-rethrow is deliberate and documented
        // in VoiceController's catch: mic level survives a failed download, so
        // this is not fatal. But it IS a fault, and until 5.4.11 it left no
        // trace any surface could read -- the detector went on to acquire the
        // device and every flag matched a healthy page.
        this.modelsFailed = true;
      }
    }

    // Start microphone capture — use native sample rate, worklet resamples to 16kHz
    //
    // Routed through the shared hub rather than calling getUserMedia directly.
    // The recorder and the realtime path want the microphone too, and three
    // independent streams meant the browser's recording indicator stayed lit
    // after Frost had stopped listening.
    const hub = getAudioHub();
    const claim = await hub.acquire(AUDIO_CONSUMER_ID);
    this._audioHub = hub;
    this.stream = claim.stream;
    this.audioContext = claim.context;
    console.log('[WakeWord] AudioContext sample rate:', this.audioContext.sampleRate);

    await this._attachWorklet(claim);

    console.log('[WakeWord] Listening for "Frost"...');
  }

  /**
   * Build the audio graph for a hub claim and arm the detector.
   *
   * Extracted from start() so resumeFromSuspend() cannot drift from it. Two
   * copies of this would be two places to forget the warm-up re-arm, and a
   * detector that fires on buffered audio the instant it re-attaches is
   * indistinguishable from the wake word being unreliable -- which is the
   * defect this release was asked to fix, not to reintroduce.
   *
   * @private
   */
  async _attachWorklet(claim) {
    const source = claim.source;

    // Register the AudioWorklet processor (requires HTTPS)
    //
    // SECONDARY guard. `initialize()` now checks `isSecureContext` before it
    // touches the device, so on Chromium this branch is unreachable via that
    // path. It stays for the engine difference a peer flagged: other engines
    // have historically exposed `navigator.mediaDevices` in insecure contexts,
    // and there `hub.acquire()` succeeds, we hold a real `claim`, and the
    // analyser fallback below is genuinely useful rather than dead. Deleting it
    // would trade an unreachable branch on one engine for a broken one on
    // another.
    if (!window.isSecureContext) {
      console.warn('[WakeWord] HTTPS required for AudioWorklet — wake word detection unavailable');
      // Recorded so a surface can say so. This branch returns normally, so
      // `initialize()` resolves, no catch runs, and `running` stays false --
      // which is correct but INVISIBLE. Every flag on this path reads the same
      // as a healthy detector that happens to be paused.
      this.unsupported = 'insecure-context';
      // Fall back to analyser-only mode for mic level
      this.analyser = this.audioContext.createAnalyser();
      source.connect(this.analyser);
      return;
    }
    // Versioned like every other shipped asset: static files are served
    // `immutable, max-age=7d` in production, so an unversioned worklet cannot be
    // displaced for a week -- the browser will not even revalidate it.
    //
    // Everything below this line runs AFTER the microphone was successfully
    // acquired -- `claim` is proof of that -- and none of it touches the device.
    // So no error it raises is evidence about the microphone, and every one of
    // them leaves here as a WakeWordSetupError rather than with a name a
    // permission classifier will misread. The catch is method-wide on purpose:
    // scoping it to `addModule` alone would cover the one failure a peer
    // demonstrated and leave `new AudioWorkletNode` and `source.connect`
    // unattributed, which is the same defect one line further down.
    try {
      await this.audioContext.audioWorklet.addModule('/js/frost/wake-word-processor.js?v=1');
      this.workletNode = new AudioWorkletNode(this.audioContext, 'frost-wake-word-processor');

      // Handle audio chunks from the worklet
      this.workletNode.port.onmessage = async (e) => {
        if (!this.running || e.data.type !== 'audio-chunk') return;
        const chunk = e.data.data;

        // Always report audio level (even if ONNX inference fails)
        if (this.onAudioLevel) {
          const arr = chunk instanceof Float32Array ? chunk : new Float32Array(chunk);
          const rms = Math.sqrt(arr.reduce((s, v) => s + v * v, 0) / arr.length);
          this.onAudioLevel(isFinite(rms) ? Math.min(rms * 5, 1) : 0);
        }

        if (!this.modelsLoaded) return; // Skip inference if models failed to load

        try {
          await this._processChunk(chunk);
        } catch (err) {
          console.warn('[WakeWord] Inference error:', err.message);
        }
      };

      source.connect(this.workletNode);
      // Don't connect to destination — we don't want to play the mic audio
      this.running = true;
      this._resetState();
      this._chunkCount = 0;
      this.listeningSince = Date.now();
    } catch (err) {
      // Rethrow, do not swallow. The wake word genuinely is unavailable and the
      // caller must still hear about it; the only thing being corrected is what
      // the failure is allowed to imply about the hardware.
      throw new WakeWordSetupError(err);
    }
  }

  /**
   * Process one 1280-sample audio chunk through the full inference pipeline.
   * @private
   */
  async _processChunk(chunk) {
    const ort = globalThis.ort;

    // Ensure chunk is a Float32Array (transferred buffers may arrive as ArrayBuffer)
    let samples;
    if (chunk instanceof Float32Array) {
      samples = chunk;
    } else if (chunk instanceof ArrayBuffer) {
      samples = new Float32Array(chunk);
    } else if (chunk && chunk.buffer) {
      samples = new Float32Array(chunk);
    } else {
      samples = new Float32Array(Array.from(chunk));
    }

    // Compute RMS and report audio level on every chunk
    this._chunkCount = (this._chunkCount || 0) + 1;
    if (this._chunkCount === 1) {
      console.log('[WakeWord] chunk type:', typeof chunk, chunk?.constructor?.name, 'length:', chunk?.length || chunk?.byteLength, 'samples type:', samples.constructor.name, 'len:', samples.length);
    }
    const rms = Math.sqrt(samples.reduce((s, v) => s + v * v, 0) / samples.length);
    // The level was already reported in the worklet handler above, before the
    // modelsLoaded guard, so it keeps working when ONNX fails to load.
    // Reporting it again here drove the visualiser at twice the rate and made
    // it jitter.
    if (this._chunkCount === 1 || this._chunkCount % 50 === 0) {
      console.log(`[WakeWord] chunk #${this._chunkCount}, RMS=${rms.toFixed(4)}, buffers: mel=${this.melBuffer.length} emb=${this.embeddingBuffer.length}`);
    }

    // 1. Audio → mel spectrogram: (1, 1280) → (1, 32, 8) or similar
    const melInput = new ort.Tensor('float32', samples, [1, CHUNK_SIZE]);
    const melResult = await this.melspecSession.run({
      [this.melspecSession.inputNames[0]]: melInput,
    });
    const melData = melResult[this.melspecSession.outputNames[0]].data;

    // Extract 8 mel frames
    for (let i = 0; i < MEL_FRAMES_PER_CHUNK; i++) {
      const frame = new Float32Array(MEL_BANDS);
      for (let j = 0; j < MEL_BANDS; j++) {
        frame[j] = melData[i * MEL_BANDS + j];
      }
      this.melBuffer.push(frame);
    }

    // 2. Enough mel frames → extract embedding: (1, 76, 32, 1) → (1, D)
    while (this.melBuffer.length >= MEL_WINDOW) {
      const melWindow = new Float32Array(MEL_WINDOW * MEL_BANDS);
      for (let i = 0; i < MEL_WINDOW; i++) {
        melWindow.set(this.melBuffer[i], i * MEL_BANDS);
      }

      const embInput = new ort.Tensor('float32', melWindow, [1, MEL_WINDOW, MEL_BANDS, 1]);
      const embResult = await this.embeddingSession.run({
        [this.embeddingSession.inputNames[0]]: embInput,
      });
      const embData = new Float32Array(embResult[this.embeddingSession.outputNames[0]].data);
      // Debug: check for NaN in embeddings
      if (!this._embLogDone) {
        const hasNaN = embData.some(v => !isFinite(v));
        console.log(`[WakeWord] embedding output: dim=${embData.length}, hasNaN=${hasNaN}, first5=[${embData.slice(0, 5).join(',')}]`);
        this._embLogDone = true;
      }
      this.embeddingBuffer.push(embData);

      // Slide mel window
      this.melBuffer.splice(0, MEL_HOP);
    }

    // 3. Enough embeddings → run frost classifier: (1, 16, D) → (1, 1)
    if (this.embeddingBuffer.length >= N_CONTEXT) {
      const embDim = this.embeddingBuffer[0].length;
      const start = this.embeddingBuffer.length - N_CONTEXT;
      const contextData = new Float32Array(N_CONTEXT * embDim);

      for (let i = 0; i < N_CONTEXT; i++) {
        contextData.set(this.embeddingBuffer[start + i], i * embDim);
      }

      const frostInput = new ort.Tensor('float32', contextData, [1, N_CONTEXT, embDim]);
      // Debug: check frost input for NaN
      if (!this._frostLogDone) {
        const hasNaN = contextData.some(v => !isFinite(v));
        console.log(`[WakeWord] frost input: shape=[1,${N_CONTEXT},${embDim}], hasNaN=${hasNaN}, sample=[${contextData.slice(0, 5).join(',')}]`);
        this._frostLogDone = true;
      }
      const frostResult = await this.frostSession.run({
        [this.frostSession.inputNames[0]]: frostInput,
      });
      const score = frostResult[this.frostSession.outputNames[0]].data[0];
      if (!Number.isFinite(score) || score < 0 || score > 1) {
        this.modelsFailed = true;
        this.modelsLoaded = false;
        throw new Error('Wake classifier returned an invalid probability');
      }

      // Log scores periodically to help debug
      if (score > 0.1 || this._chunkCount % 100 === 0) {
        console.log(`[WakeWord] score=${score.toFixed(4)} (threshold=${this.threshold})`);
      }

      // Trim buffer to prevent unbounded growth
      if (this.embeddingBuffer.length > N_CONTEXT * 2) {
        this.embeddingBuffer.splice(0, this.embeddingBuffer.length - N_CONTEXT);
      }

      // Check detection with consecutive-frame smoothing + cooldown
      if (score >= this.threshold) {
        this.consecutiveHits++;
      } else {
        this.consecutiveHits = 0;
      }

      // --- Rolling window for the server-side wake word corpus ---
      //
      // Accumulated HERE, before the warm-up return and before the detection
      // branch, because the thing that needs measuring is the failures and
      // every failure path below this point exits without an event.
      //
      // `onDetected` fires only on success, so a wake word that does not fire
      // produces no data of any kind. Three quite different causes render
      // identically as silence:
      //
      //   score 0.84 x3      just under the gate      -> lower the threshold
      //   score 0.83/0.91/0.4  the consecutive term    -> threshold is innocent
      //   score 0.05         model cannot hear it      -> no constant fixes it
      //
      // Separating those needs the score even when it is tiny, so there is
      // deliberately NO floor on what gets accumulated. A report that only
      // fires above some level rebuilds exactly the blindness it exists to
      // remove -- 0.05 is the most informative reading in the set, because it
      // is the one that kills the threshold theory outright.
      this._window.chunks += 1;
      this._window.sumScore += score;
      if (score > this._window.maxScore) this._window.maxScore = score;
      if (this.consecutiveHits > this._window.consecutiveMax) {
        this._window.consecutiveMax = this.consecutiveHits;
      }

      // --- Energy, accumulated at the SAME site as the score ---
      //
      // WHY HERE AND NOT WHERE `rms` IS COMPUTED. `rms` is available at the top
      // of this method, for every chunk that arrives. Accumulating it there
      // would give `meanRms` a LARGER population than `meanScore`, because the
      // scoring block above only runs once the embedding buffer has filled.
      // Two means over two different populations cannot be read against each
      // other, and reading them against each other is the entire point:
      //
      //   high rms + low score   the model is deaf to him at a level it should hear
      //   low rms  + low score   the signal never arrived; gain, distance or mute
      //
      // That pairing is only valid if both series describe the same chunks, so
      // the denominator is shared by construction rather than by assumption.
      //
      // WHY A SEPARATE COUNTER ANYWAY. A broken buffer yields a non-finite rms,
      // and one NaN added to `sumRms` destroys the mean for the whole window --
      // a single bad chunk would erase several seconds of good energy data. So
      // non-finite readings are skipped, which makes the rms population
      // possibly smaller than `chunks`, which is why `rmsChunks` exists and is
      // reported. A mean whose denominator is assumed is a mean that lies.
      //
      // This is a skip for BROKENNESS, not a floor on quietness. rms 0 is a
      // reading and is accumulated -- same rule as score 0.05 above, for the
      // same reason.
      if (Number.isFinite(rms)) {
        this._window.rmsChunks += 1;
        this._window.sumRms += rms;
        if (rms > this._window.maxRms) this._window.maxRms = rms;
      }

      const now = Date.now();

      // The classifier scores a sliding window of the last 16 embeddings. Without a
      // warm-up the mic's startup transient can fill that window and fire instantly.
      if (this.listeningSince && (now - this.listeningSince) < this.warmupMs) {
        this.consecutiveHits = 0;
        this._window.warmupChunks += 1;
        return;
      }

      if (this.consecutiveHits >= this.consecutiveRequired && (now - this.lastDetection) >= this.cooldownMs) {
        this.lastDetection = now;
        this._window.detections += 1;
        // The energy the detector actually fired at. Null until something
        // fires: a detection at rms 0 is an alarming measurement (it fired on
        // silence), while no detection at all is an absence, and those two must
        // not share a value -- the same rule `maxScore` follows below.
        //
        // When a window holds more than one detection this keeps the most
        // recent. Detections are cooldown-limited, so a window normally holds
        // at most one; the alternative of a full list is a denial of service on
        // the log for a case that does not arise.
        if (Number.isFinite(rms)) this._window.rmsAtDetection = rms;
        console.log(`[WakeWord] Classifier detected! score=${score.toFixed(3)}`);

        // --- Clear the context window, not just the hit counter. The 16 embeddings
        // that just triggered stay in the buffer otherwise, so the very next chunk
        // re-scores almost the same window, re-reaches the threshold, and fires
        // again every cooldown period. Forcing a fresh window means real new audio
        // is required before another detection is possible. ---
        this._resetState();

        this.onDetected(score);

        // Dispatch browser event for WebGL frontend
        window.dispatchEvent(new CustomEvent('wakeword', { detail: 'Frost' }));
      }
    }
  }

  // ---------------------------------------------------------------------------
  // The wake word measurement window
  //
  // WHY THIS EXISTS. Every other subsystem in this release reports to the server
  // and is readable in `docker logs`. The wake word reported nothing at all: the
  // server sets `wakeWordThreshold` from settings and then never hears what
  // happened with it. So the one complaint left unexplained -- the wake word
  // being lost entirely at low volume -- sits in the only path that cannot be
  // measured from outside the owner's browser.
  //
  // WHY A WINDOW RATHER THAN AN EVENT. Chunks arrive 30+ times a second, so
  // per-chunk reporting is a denial of service on our own log. A rolling summary
  // answers the same questions at a fraction of the volume.
  //
  // WHY THE GATE VALUES TRAVEL WITH THE DATA. The same argument as `threshold`
  // on the acoustics payload: a score of 0.84 means one thing against a gate of
  // 0.85 and something else against 0.75, and `consecutiveRequired` is a second
  // term of the same gate that nobody has ever been able to see. Three of the
  // four constants are configurable by signature and fixed by omission -- the
  // call site passes only `threshold` -- so a corpus that does not carry them
  // silently changes meaning the moment anyone passes the others.
  // ---------------------------------------------------------------------------

  _resetWindow() {
    this._window = {
      chunks: 0,
      warmupChunks: 0,
      sumScore: 0,
      maxScore: 0,
      consecutiveMax: 0,
      detections: 0,
      // Energy. `rmsChunks` is its own denominator because non-finite readings
      // are skipped; see the accumulation site for why that is not a floor.
      rmsChunks: 0,
      sumRms: 0,
      maxRms: 0,
      rmsAtDetection: null,
      since: Date.now(),
    };
  }

  /**
   * Take the accumulated window and start a new one.
   *
   * Deliberately returns a report even when `chunks` is 0. A detector that is
   * listening and processing nothing is a broken audio path, and that is a
   * finding rather than an absence -- it is the difference between "the model
   * could not hear him" and "no audio ever reached the model", which are the
   * two readings this whole report exists to separate.
   */
  takeReport() {
    const w = this._window;
    const elapsed = Date.now() - w.since;
    this._resetWindow();
    return {
      modelId: this.model ? this.model.url.split('/').pop() : 'builtin',
      chunks: w.chunks,
      warmupChunks: w.warmupChunks,
      maxScore: w.chunks > 0 ? Number(w.maxScore.toFixed(4)) : null,
      meanScore: w.chunks > 0 ? Number((w.sumScore / w.chunks).toFixed(4)) : null,
      consecutiveMax: w.consecutiveMax,
      detections: w.detections,
      windowMs: elapsed,
      // --- Energy ---
      //
      // Null when nothing contributed, never 0. A mean of 0 says the microphone
      // delivered silence, which is a measurement and the single most useful
      // row in a "he spoke and nothing happened" report; null says nothing was
      // measured at all. Those are the two readings this corpus exists to
      // separate, so they must not share a value -- identical argument to
      // `maxScore` above.
      maxRms: w.rmsChunks > 0 ? Number(w.maxRms.toFixed(6)) : null,
      meanRms: w.rmsChunks > 0 ? Number((w.sumRms / w.rmsChunks).toFixed(6)) : null,
      // Carried because it can differ from `chunks` when a buffer produces
      // non-finite samples. A mean whose denominator is assumed is a mean that
      // lies, and `rmsChunks < chunks` is itself the finding that the audio
      // path is broken rather than quiet.
      rmsChunks: w.rmsChunks,
      // Null until something fires. See the detection branch.
      rmsAtDetection: w.rmsAtDetection === null
        ? null
        : Number(w.rmsAtDetection.toFixed(6)),
      // The gate this window was measured against, so the numbers above stay
      // readable after anyone tunes it.
      threshold: this.threshold,
      consecutiveRequired: this.consecutiveRequired,
      // The remaining two terms of the same gate. The comment above has always
      // argued for all four -- "three of the four constants are configurable by
      // signature and fixed by omission" -- but only two were ever carried, so
      // a corpus row could not distinguish a detection suppressed by cooldown
      // from one suppressed by warm-up. Both change what an identical set of
      // scores means.
      cooldownMs: this.cooldownMs,
      warmupMs: this.warmupMs,
    };
  }

  _resetState() {
    this.melBuffer = [];
    this.embeddingBuffer = [];
    this.consecutiveHits = 0;
  }

  /**
   * Pause wake word detection (keeps mic open).
   */
  pause() {
    this.running = false;
    if (this.workletNode) {
      this.workletNode.port.postMessage('stop');
    }
  }

  /**
   * Resume wake word detection after pause.
   */
  resume() {
    if (!this.modelsLoaded) return;
    // A suspended detector has no worklet and no claim on the microphone. The
    // guard below (`if (this.workletNode)`) would skip the postMessage and
    // this method would still set `running = true` and return -- leaving a
    // detector that reports itself as listening with nothing attached to
    // deliver it audio.
    //
    // That is not hypothetical here: dismiss() suspends, and _endConversation()
    // calls resumeListening(), which calls this. Guarding in the class rather
    // than at the five call sites is deliberate -- a rule enforced in one place
    // cannot be forgotten by the sixth caller. resumeFromSuspend() is the only
    // way back.
    if (this.suspended) return;
    this.running = true;
    this._resetState();
    // Re-arm the warm-up: audio buffered while paused must not fire immediately.
    this.listeningSince = Date.now();
    if (this.workletNode) {
      this.workletNode.port.postMessage('start');
    }
  }

  /**
   * Let go of the microphone without throwing away the loaded models.
   *
   * The owner's decision is that closing Frost must actually release the
   * microphone -- the track has to reach `readyState: "ended"`, not merely be
   * hidden behind a panel with `opacity: 0`. The hub stops the device when the
   * LAST consumer releases, so the wake word's claim has to go too, or the
   * track stays live no matter what the recorder does.
   *
   * `pause()` cannot do it: it silences the worklet but keeps the claim, so
   * the device stays open. `stop()` does release the claim, but it also drops
   * the three ONNX sessions and sets `modelsLoaded = false`, so re-opening
   * would pay the model load again on every single open. On a page that is
   * already criticised for a visible pop while assets load, adding an ONNX
   * compile to the open path would be trading one owner complaint for another.
   *
   * So this is the middle: tear down the audio graph and release the claim --
   * everything that holds the device -- and keep `melspecSession`,
   * `embeddingSession`, `frostSession` and `modelsLoaded` exactly as they are.
   * `resumeFromSuspend()` then re-attaches to a fresh stream cheaply.
   *
   * The honest limit: this only ends the device if nobody else holds a claim.
   * That is the hub's contract and it is the right one, but it means a caller
   * cannot conclude "I suspended, therefore the microphone is off". Only
   * `MediaStreamTrack.readyState` can say that, which is why the test for this
   * asserts on the track and not on the call.
   */
  suspend() {
    this.running = false;
    this._resetState();

    if (this.workletNode) {
      this.workletNode.port.postMessage('stop');
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this._audioHub) {
      this._audioHub.release(AUDIO_CONSUMER_ID);
      this._audioHub = null;
    }
    this.audioContext = null;
    this.stream = null;
    this.suspended = true;
  }

  /**
   * Re-attach to the microphone after suspend(), reusing the loaded models.
   *
   * Returns false when there is nothing to resume, so callers can fall back to
   * a full start() rather than assuming a silent success -- a detector that
   * quietly fails to re-arm is the wake word "being unreliable" again, and
   * this release has spent enough time on instruments that return nothing and
   * are read as fine.
   */
  async resumeFromSuspend() {
    if (!this.modelsLoaded) return false;
    if (!this.suspended) return this.running;

    const hub = (typeof window !== 'undefined' && window.FrostAudioHub)
      ? window.FrostAudioHub.sharedAudioHub
      : null;
    if (!hub) return false;

    const claim = await hub.acquire(AUDIO_CONSUMER_ID);
    this._audioHub = hub;
    this.stream = claim.stream;
    this.audioContext = claim.context;

    // suspended is cleared BEFORE attaching so that a failure below leaves the
    // detector in a state a later resumeFromSuspend() can retry, rather than
    // one that returns this.running forever without ever re-attaching.
    this.suspended = false;
    await this._attachWorklet(claim);

    // Deliberately NOT `this.running = true`. _attachWorklet sets it, and it
    // returns early WITHOUT setting it when the page is not a secure context
    // and no worklet can be created. Forcing it here would produce exactly the
    // failure this release keeps finding: a flag claiming the detector is
    // listening when nothing is attached to deliver it audio. `running` is a
    // boolean anyone can set; the truth is whether the graph exists.
    return this.running === true;
  }

  /**
   * Stop detection completely and release all resources.
   */
  stop() {
    this.running = false;

    // A full teardown is not a suspension, and this line is why.
    //
    // `suspend()` sets `suspended = true` so that `resume()` refuses -- correct,
    // because a suspended detector has no worklet and arming it would produce a
    // flag claiming to listen with nothing attached. But `stop()` discards the
    // ONNX sessions too, so after it the object is not suspended, it is EMPTY.
    //
    // Without this reset the flag outlives the state it describes: suspend()
    // then stop() then a fresh initialize() leaves `suspended` true, `resume()`
    // returns at its guard, and the detector sits fully loaded and permanently
    // deaf. Nothing reports an error -- `resumeListening()` derives `isListening`
    // from `running`, so the UI stays honest and merely never arms.
    //
    // That is this release's own recurring defect wearing the guard I added to
    // prevent it. Found because a peer noticed the brace on the line below was
    // formatted oddly and asked whether an edit had swallowed something. It had
    // not; it had failed to add something.
    this.suspended = false;

    this._resetState();

    if (this.workletNode) {
      this.workletNode.port.postMessage('stop');
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    // The hub owns the stream and the context. Releasing our claim stops the
    // microphone only if nobody else is still holding it -- which is the
    // reason this went through a hub in the first place.
    if (this._audioHub) {
      this._audioHub.release(AUDIO_CONSUMER_ID);
      this._audioHub = null;
    }
    this.audioContext = null;
    this.stream = null;

    this.melspecSession = null;
    this.embeddingSession = null;
    this.frostSession = null;
    this.modelsLoaded = false;
  }
}
