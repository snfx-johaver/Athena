// Default config — overridden at runtime by /api/ai/config
export const VOICE_CONFIG = {
  // Realtime pipeline (WebSocket)
  REALTIME_ENDPOINT: '/api/ai/realtime',
  REALTIME_MODEL: 'AIpipeline',
  OPENCLAW_BROWSER_TALK: false,
  BROWSER_WORKER_CUTOVER_ENABLED: false,

  // Fallback individual endpoints (HTTP, proxied through Express)
  CHAT_ENDPOINT: '/api/ai/chat',
  WHISPER_ENDPOINT: '/api/ai/transcribe',
  // Streaming transcription. Additive: WHISPER_ENDPOINT above stays the
  // authoritative source of the FINAL transcript in every case, so the
  // hallucination gate and `source` attribution downstream are unaffected.
  // What this buys is partial text on screen while the user is still talking
  // -- measured ~7.2s earlier -- not a faster answer; the final transcript
  // lands within ~61ms of where it lands today.
  STT_STREAM_ENDPOINT: '/api/ai/transcribe/stream',
  // Off unless the server says otherwise, matching the server-side default.
  STT_STREAMING: false,
  // Wake word telemetry. Not a fallback for anything -- it is the only
  // server-side instrument the wake word has ever had. See lib/wakeWordReport.js.
  WAKE_WORD_REPORT_ENDPOINT: '/api/ai/wake-word-report',
  TTS_ENDPOINT: '/api/ai/tts',

  // Model selection
  CHAT_MODEL: '',
  WHISPER_MODEL: 'Systran/faster-whisper-large-v3',
  WHISPER_LANGUAGE: 'auto',
  TTS_MODEL: 'tts-1',

  // Wake word
  WAKE_WORD_MODEL: 'frost',
  WAKE_WORD_THRESHOLD: 0.85,

  // How Frost decides someone is talking to him.
  //
  // Defaults to the pre-listener, matching the server's resolveTriggerMode.
  // The two defaults MUST agree: the server's value overwrites this one via
  // loadVoiceConfig(), so a disagreement means the shipped behaviour is
  // whichever side answered last. That is not hypothetical -- the comment on
  // wakeWordThreshold in server.js records exactly this bug, where a server
  // fallback of 0.5 silently replaced the client's 0.85 and the wake word
  // fired at random for weeks. A test asserts the pair.
  VOICE_TRIGGER_MODE: 'speech-then-confirm',
  FOLLOW_UP_ENABLED: true,
  FOLLOW_UP_SECONDS: 8,

  // The pre-listener's end-of-utterance window, in ms.
  //
  // A SEPARATE NUMBER FROM SILENCE_AFTER_SPEECH_MS ABOVE, AND THE TWO MUST NOT
  // BE COLLAPSED. That one waits for the end of a SENTENCE and is 1500 because
  // cutting the owner off mid-thought destroys words. This one waits for a
  // NAME -- two words, often one -- and nothing it captures is ever shown as
  // the owner's speech, so truncating it costs one missed trigger rather than
  // lost words. The asymmetry that justifies 1500 there does not exist here,
  // and the latency is paid on every trigger.
  //
  // MUST equal PRELISTENER_SILENCE_DEFAULT_MS in lib/preListener.js, for the
  // same reason and with the same test as the pair above.
  PRE_LISTENER_SILENCE_MS: 600,
  PRE_LISTENER_SILENCE_MIN_MS: 200,
  PRE_LISTENER_SILENCE_MAX_MS: 1500,

  // Rate bounds on pre-listener transcription. Not operator-tunable: these
  // protect a shared transcription resource. The dedicated server pool is
  // 100/minute per IP, separate from the conversation's 30/minute AI budget.
  // Two-second burst spacing still limits a single browser to 30/minute.
  PRE_LISTENER_MIN_INTERVAL_MS: 2000,
  PRE_LISTENER_MAX_PER_MINUTE: 100,

  // Deadline on the pre-listener's transcribe request.
  //
  // A CEILING, NOT A TUNING, and the difference is the same one made for
  // REPETITION_SEGMENT_FLOOR in lib/speechEvidence.js. Measured 2026-09-16:
  // this endpoint answered 200 in 548-694 ms across the whole session. 10000
  // is roughly fourteen times the slowest observation, so nothing resembling a
  // measured request can be cut off by it; it is chosen to be obviously safe
  // rather than tight, because there is no corpus of SLOW-but-healthy
  // transcribes here against which a tight number could be justified.
  //
  // WHY NOT THE 30s HOUSE DEFAULT in VoiceController._fetchWithTimeout. That
  // default is sized for a conversation turn the owner is waiting on. This
  // request repeats every PRE_LISTENER_MIN_INTERVAL_MS while the room is live,
  // and a bare fetch has no deadline at all -- so a hung backend froze the
  // listener with no error and no recovery. Thirty seconds of that is still a
  // frozen listener; the point is to have a bound and to report it.
  PRE_LISTENER_TRANSCRIBE_TIMEOUT_MS: 10000,

  // End-of-utterance window, in ms.
  //
  // MUST equal SILENCE_AFTER_SPEECH_DEFAULT_MS in lib/voiceTuning.js. The two
  // cannot share a module -- one is a browser ESM, the other is CommonJS on
  // the server -- so a test asserts they are equal instead. That test is not
  // ceremony: the comment above wakeWordThreshold in server.js records a real
  // shipped bug caused by exactly this pair of defaults disagreeing, where the
  // server's fallback silently overwrote the client's and the wake word fired
  // at random for weeks.
  SILENCE_AFTER_SPEECH_MS: 1500,
  // The bounds the server enforces, mirrored so the client can refuse a value
  // that arrives out of range. Defence in depth, not distrust of our own
  // server: this number drives a timing loop, and a stale or hand-edited
  // settings.json reaching an old cached client must not be able to make the
  // recorder truncate every sentence or never stop.
  SILENCE_AFTER_SPEECH_MIN_MS: 500,
  SILENCE_AFTER_SPEECH_MAX_MS: 5000,

  // TTS settings (Coqui XTTS — Frost custom voice)
  VOICE_ID: 'frost',
  VOICE_ID_VERIFIED: false,
  SPEECH_SPEED: 1.0,

  SYSTEM_PROMPT: globalThis.FrostPersona?.voice?.() || ''
};

// Load dynamic config from server (updates VOICE_CONFIG in place)
export async function loadVoiceConfig() {
  VOICE_CONFIG.VOICE_ID_VERIFIED = false;
  try {
    if (!globalThis.FrostWakeProfiles) throw new Error('Wake settings module did not load');
    const wake = await globalThis.FrostWakeProfiles.load();
    VOICE_CONFIG.WAKE_PROFILES = wake.config;
    VOICE_CONFIG.WAKE_MODEL = wake.model;
    VOICE_CONFIG.WAKE_CONFIG_FAILED = false;
  } catch (error) {
    VOICE_CONFIG.WAKE_CONFIG_FAILED = true;
    console.error('[Frost] Wake settings unavailable:', error.message);
  }
  try {
    const res = await fetch('/api/ai/config');
    if (res.ok) {
      const cfg = await res.json();
      VOICE_CONFIG.FOLLOW_UP_ENABLED = cfg.followUpEnabled !== false;
      if (Number.isInteger(cfg.followUpSeconds) && cfg.followUpSeconds >= 1 && cfg.followUpSeconds <= 30) {
        VOICE_CONFIG.FOLLOW_UP_SECONDS = cfg.followUpSeconds;
      }
      if (cfg.pipelineModel) VOICE_CONFIG.REALTIME_MODEL = cfg.pipelineModel;
      if (cfg.chatModel) VOICE_CONFIG.CHAT_MODEL = cfg.chatModel;
      if (cfg.whisperModel) VOICE_CONFIG.WHISPER_MODEL = cfg.whisperModel;
      if (cfg.ttsModel) VOICE_CONFIG.TTS_MODEL = cfg.ttsModel;
      if (typeof cfg.ttsVoice === 'string' && cfg.ttsVoice) {
        VOICE_CONFIG.VOICE_ID = cfg.ttsVoice;
        VOICE_CONFIG.VOICE_ID_VERIFIED = true;
      }
      if (cfg.speechSpeed) VOICE_CONFIG.SPEECH_SPEED = cfg.speechSpeed;
      if (cfg.wakeWordThreshold) VOICE_CONFIG.WAKE_WORD_THRESHOLD = cfg.wakeWordThreshold;

      // Range-checked on arrival, not merely truthy-guarded like the values
      // above. A model name that is wrong produces a visible error; a silence
      // window that is wrong produces an assistant that cuts you off or never
      // answers, with nothing in the console to say why. Out of range is
      // IGNORED in favour of the default rather than clamped, matching the
      // server's reject-never-clamp rule in lib/voiceTuning.js -- a clamped
      // value would be a third number that neither side ever agreed to.
      const silence = Number(cfg.silenceAfterSpeechMs);
      if (Number.isFinite(silence)
        && silence >= VOICE_CONFIG.SILENCE_AFTER_SPEECH_MIN_MS
        && silence <= VOICE_CONFIG.SILENCE_AFTER_SPEECH_MAX_MS) {
        VOICE_CONFIG.SILENCE_AFTER_SPEECH_MS = silence;
      }
      // Assigned unconditionally, unlike the truthy-guarded values above: this
      // is a boolean, so `false` is a meaningful answer that must be able to
      // turn streaming back OFF, not a missing value to be ignored.
      VOICE_CONFIG.STT_STREAMING = cfg.sttStreaming === true;
      VOICE_CONFIG.OPENCLAW_BROWSER_TALK = cfg.openclawBrowserTalk === true;
      VOICE_CONFIG.BROWSER_WORKER_CUTOVER_ENABLED = cfg.browserWorkerCutoverEnabled === true;
      if (typeof cfg.openclawRealtimeEndpoint === 'string'
        && cfg.openclawRealtimeEndpoint.startsWith('/api/ai/')) {
        VOICE_CONFIG.REALTIME_ENDPOINT = cfg.openclawRealtimeEndpoint;
      }

      // Range-checked on arrival, same rule as the silence window above: out
      // of range is IGNORED in favour of the default rather than clamped, so a
      // stored value that lies about itself cannot drive a timing loop.
      const preSilence = Number(cfg.preListenerSilenceMs);
      if (Number.isFinite(preSilence)
        && preSilence >= VOICE_CONFIG.PRE_LISTENER_SILENCE_MIN_MS
        && preSilence <= VOICE_CONFIG.PRE_LISTENER_SILENCE_MAX_MS) {
        VOICE_CONFIG.PRE_LISTENER_SILENCE_MS = preSilence;
      }

      // Membership-checked, not truthy-guarded. An unrecognised mode must fall
      // back to the client default rather than being stored and compared
      // against later -- a typo in settings.json would otherwise disable every
      // trigger path at once while the admin panel showed a plausible value.
      if (cfg.voiceTriggerMode === 'speech-then-confirm'
        || cfg.voiceTriggerMode === 'wake-word-model'
        || cfg.voiceTriggerMode === 'off') {
        VOICE_CONFIG.VOICE_TRIGGER_MODE = cfg.voiceTriggerMode;
      }
    }
  } catch (e) {
    // Use defaults if server unreachable
  }
}
