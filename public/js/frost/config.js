// Default config — overridden at runtime by /api/ai/config
export const VOICE_CONFIG = {
  // Realtime pipeline (WebSocket)
  REALTIME_ENDPOINT: '/api/ai/realtime',
  REALTIME_MODEL: 'AIpipeline',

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
  CHAT_MODEL: 'qwen3:8b',
  WHISPER_MODEL: 'Systran/faster-whisper-large-v3',
  WHISPER_LANGUAGE: 'en',
  TTS_MODEL: 'tts-1',

  // Wake word
  WAKE_WORD_MODEL: 'frost',
  WAKE_WORD_THRESHOLD: 0.85,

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
  SPEECH_SPEED: 1.0,

  SYSTEM_PROMPT: `You are Frost, an advanced AI assistant. You are sophisticated, precise, and slightly formal in tone. Keep responses concise and spoken-word friendly - no markdown, no bullet points, no lists. Plain natural sentences only.`
};

// Load dynamic config from server (updates VOICE_CONFIG in place)
export async function loadVoiceConfig() {
  try {
    const res = await fetch('/api/ai/config');
    if (res.ok) {
      const cfg = await res.json();
      if (cfg.pipelineModel) VOICE_CONFIG.REALTIME_MODEL = cfg.pipelineModel;
      if (cfg.chatModel) VOICE_CONFIG.CHAT_MODEL = cfg.chatModel;
      if (cfg.whisperModel) VOICE_CONFIG.WHISPER_MODEL = cfg.whisperModel;
      if (cfg.ttsModel) VOICE_CONFIG.TTS_MODEL = cfg.ttsModel;
      if (cfg.ttsVoice) VOICE_CONFIG.VOICE_ID = cfg.ttsVoice;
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
    }
  } catch (e) {
    // Use defaults if server unreachable
  }
}
