import { VOICE_CONFIG } from './config.js?v=3';
import { WakeWordDetector } from './WakeWordDetector.js?v=5';

// Consumer names for the shared AudioHub. Each path must release under the
// same name it acquired under, or the microphone is never handed back.
const RECORDER_CONSUMER_ID = 'recorder';
const REALTIME_CONSUMER_ID = 'realtime';

/**
 * End-of-utterance detection.
 *
 * The old rule was a flat 2000ms of silence, applied identically whether the
 * user had said anything yet or not. That single constant was the largest
 * fixed cost in a voice turn -- larger than transcription, and larger than the
 * ~1.9s of unread reasoning removed elsewhere in this release. It is dead air:
 * the user has finished speaking and is watching nothing happen.
 *
 * Two windows instead of one, because the two situations are not alike:
 *
 * BEFORE any speech, a pause means the user is still gathering their thoughts,
 * and cutting them off produces an empty recording and a wasted turn. That
 * deserves MORE patience than before, not less.
 *
 * AFTER real speech, a pause is a strong end-of-utterance signal. Conversational
 * pauses run to roughly 200ms between words and 500ms between clauses, so 900ms
 * clears normal speech rhythm with margin while removing over a second of
 * waiting from every turn.
 *
 * The remaining risk is the slow, deliberate speaker who pauses longer than
 * 900ms mid-sentence and gets cut off. That is why this is a named constant
 * rather than a literal: it is the one number here likely to need tuning
 * against a real voice, and this cannot be verified without one.
 */
const SILENCE_BEFORE_SPEECH_MS = 2500;
const SILENCE_AFTER_SPEECH_MS = 900;

/**
 * Silence is polled on a timer rather than on animation frames. rAF is
 * throttled hard in background tabs and stops entirely in some browsers, so a
 * recording started before the user switched tabs would never end itself and
 * would run to the 10s ceiling. A timer also decouples the poll rate from the
 * display: on a 144Hz screen rAF was checking nearly three times as often as
 * on a 50Hz one, for no benefit. 50ms is far finer than the windows above.
 */
const SILENCE_POLL_MS = 50;

/**
 * The hub is loaded as a classic script before this module runs. Resolved
 * lazily so script ordering is not load-bearing at import time.
 */
function getAudioHub() {
  const hub = (typeof window !== 'undefined' && window.FrostAudioHub)
    ? window.FrostAudioHub.sharedAudioHub
    : null;
  if (!hub) {
    throw new Error('[Frost] FrostAudioHub is not loaded — check the script order in index.html');
  }
  return hub;
}

export class VoiceController {
  constructor(config = VOICE_CONFIG, callbacks = {}) {
    this.config = config;
    this.onStateChange = callbacks.onStateChange || (() => {});
    this.onTranscript = callbacks.onTranscript || (() => {});
    this.onResponse = callbacks.onResponse || (() => {});
    this.onError = callbacks.onError || (() => {});
    this.onWakeWord = callbacks.onWakeWord || (() => {});
    this.onAudioLevel = callbacks.onAudioLevel || null;

    this.isListening = false;
    this.isRecording = false;
    this.isProcessing = false;
    this.isSpeaking = false;
    this.conversationActive = false;

    this.chatHistory = [];
    this.wakeWordDetector = null;
    this.muted = false; // When true, resumeListening() is suppressed
    this.mediaStream = null;
    this.mediaRecorder = null;
    this.audioContext = null;
    this.ttsAudioContext = null; // Persistent AudioContext for TTS playback
    this.currentAudio = null;
    // The in-flight streaming-speech pipeline, when an answer is being spoken
    // sentence by sentence. Held so an interruption can abandon queued and
    // mid-synthesis chunks, not just the clip currently audible.
    this._activeSpeech = null;
    this.silenceTimer = null;
    this.maxTimer = null;

    // Realtime WebSocket pipeline
    this.realtimeWs = null;
    this.realtimeAudioCtx = null;
    this.realtimeStream = null;
    this.realtimeProcessor = null;
    this.audioQueue = [];
    this.isPlayingAudio = false;
  }

  _setState(key, value) {
    this[key] = value;
    this.onStateChange({
      isListening: this.isListening,
      isRecording: this.isRecording,
      isProcessing: this.isProcessing,
      isSpeaking: this.isSpeaking,
      conversationActive: this.conversationActive,
    });
  }

  _resetState() {
    this.isListening = false;
    this.isRecording = false;
    this.isProcessing = false;
    this.isSpeaking = false;
    this.onStateChange({ isListening: false, isRecording: false, isProcessing: false, isSpeaking: false, conversationActive: false });
  }

  _fetchWithTimeout(url, options, timeoutMs = 30000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
  }

  async _fetchWithRetry(url, options, { timeoutMs = 30000, maxRetries = 2, baseDelayMs = 500 } = {}) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const res = await this._fetchWithTimeout(url, options, timeoutMs);
        if (res.ok) return res;
        if (attempt >= maxRetries) return res;
      } catch (err) {
        if (attempt >= maxRetries) throw err;
      }
      await new Promise(r => setTimeout(r, baseDelayMs * attempt));
    }
  }

  // ---- Wake Word ----

  async initialize() {
    try {
      this.wakeWordDetector = new WakeWordDetector({
        threshold: this.config.WAKE_WORD_THRESHOLD,
        onDetected: (confidence) => {
          console.log('[Frost] Wake word detected, confidence:', confidence);
          this.onWakeWord(confidence);
        },
        onAudioLevel: this.onAudioLevel,
      });
      await this.wakeWordDetector.initialize();
      this._setState('isListening', true);
      console.log('[Frost] Voice ready — listening for wake word');
    } catch (err) {
      console.warn('[Frost] Wake word unavailable:', err.message);
      this._setState('isListening', false);
    }
  }

  async resumeListening() {
    if (this.muted) return; // Respect mute state
    try {
      if (this.wakeWordDetector && this.wakeWordDetector.modelsLoaded) {
        this.wakeWordDetector.resume();
        this._setState('isListening', true);
      } else {
        await this.initialize();
      }
    } catch {
      this._setState('isListening', false);
    }
  }

  // ---- Realtime WebSocket Pipeline ----

  async startRealtimeSession() {
    if (this.realtimeWs) return;

    try {
      if (this.wakeWordDetector) this.wakeWordDetector.pause();

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}${this.config.REALTIME_ENDPOINT}?model=${encodeURIComponent(this.config.REALTIME_MODEL)}`;

      console.log('[Frost] Connecting realtime pipeline...');
      const ws = new WebSocket(wsUrl);
      this.realtimeWs = ws;

      ws.onopen = () => {
        console.log('[Frost] Realtime pipeline connected');

        // Configure the session
        ws.send(JSON.stringify({
          type: 'session.update',
          session: {
            instructions: this.config.SYSTEM_PROMPT,
            voice: this.config.VOICE_ID || 'af_heart',
            input_audio_format: 'pcm16',
            output_audio_format: 'pcm16',
            turn_detection: { type: 'server_vad' },
          },
        }));

        // Start streaming mic audio
        this._startRealtimeMic();
      };

      ws.onmessage = (event) => {
        this._handleRealtimeEvent(event.data);
      };

      ws.onclose = () => {
        console.log('[Frost] Realtime pipeline disconnected');
        this._cleanupRealtime();
        if (this.conversationActive) {
          this._setState('isRecording', false);
          this._setState('isSpeaking', false);
          this.conversationActive = false;
          this.resumeListening();
        }
      };

      ws.onerror = () => {
        console.error('[Frost] Realtime WebSocket error');
        this.onError('Realtime connection failed — falling back to HTTP.');
        this._cleanupRealtime();
        if (this.conversationActive) {
          this.startRecording();
        }
      };
    } catch (err) {
      console.error('[Frost] Failed to start realtime session:', err.message);
      this.onError('Realtime pipeline unavailable.');
      if (this.conversationActive) {
        this.startRecording();
      }
    }
  }

  async _startRealtimeMic() {
    try {
      // Same microphone as everything else; only the context's sample rate
      // differs, because the realtime protocol wants 24kHz PCM.
      const hub = getAudioHub();
      const claim = await hub.acquire(REALTIME_CONSUMER_ID, { sampleRate: 24000 });
      this._realtimeHub = hub;
      this.realtimeStream = claim.stream;
      this.realtimeAudioCtx = claim.context;
      const source = claim.source;

      const processor = this.realtimeAudioCtx.createScriptProcessor(4096, 1, 1);
      this.realtimeProcessor = processor;
      hub.trackNode(REALTIME_CONSUMER_ID, processor);

      processor.onaudioprocess = (e) => {
        if (!this.realtimeWs || this.realtimeWs.readyState !== WebSocket.OPEN) return;
        if (this.isSpeaking) return;

        const pcmFloat = e.inputBuffer.getChannelData(0);
        const pcm16 = new Int16Array(pcmFloat.length);
        for (let i = 0; i < pcmFloat.length; i++) {
          const s = Math.max(-1, Math.min(1, pcmFloat[i]));
          pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
        }

        const b64 = this._arrayBufferToBase64(pcm16.buffer);
        this.realtimeWs.send(JSON.stringify({
          type: 'input_audio_buffer.append',
          audio: b64,
        }));
      };

      source.connect(processor);
      processor.connect(this.realtimeAudioCtx.destination);

      this._setState('isRecording', true);
      console.log('[Frost] Realtime mic streaming started');
    } catch (err) {
      console.error('[Frost] Realtime mic error:', err.message);
      this.onError('Microphone access failed.');
    }
  }

  _handleRealtimeEvent(rawData) {
    let event;
    try {
      event = JSON.parse(rawData);
    } catch {
      return;
    }

    switch (event.type) {
      case 'input_audio_buffer.speech_started':
        this._setState('isRecording', true);
        this._setState('isSpeaking', false);
        this._stopAudioPlayback();
        if (window._frostSetListening) window._frostSetListening(true);
        break;

      case 'input_audio_buffer.speech_stopped':
        this._setState('isProcessing', true);
        if (window._frostSetListening) window._frostSetListening(false);
        break;

      case 'conversation.item.input_audio_transcription.completed':
        if (event.transcript) {
          console.log('[Frost] User said:', event.transcript);
          this.onTranscript(event.transcript);
        }
        break;

      case 'response.audio.delta':
        if (event.delta) {
          this.audioQueue.push(event.delta);
          if (!this.isPlayingAudio) {
            this._setState('isSpeaking', true);
            this._setState('isProcessing', false);
            if (window._frostSetSpeaking) window._frostSetSpeaking(true);
            this._playAudioQueue();
          }
        }
        break;

      case 'response.audio.done':
        this.audioQueue.push(null);
        break;

      case 'response.audio_transcript.delta':
        if (event.delta) {
          this.onResponse(event.delta);
        }
        break;

      case 'response.done':
        this._setState('isProcessing', false);
        break;

      case 'error':
        console.error('[Frost] Realtime error:', event.error);
        this.onError(event.error?.message || 'Pipeline error');
        break;
    }
  }

  async _playAudioQueue() {
    this.isPlayingAudio = true;

    if (!this.realtimeAudioCtx || this.realtimeAudioCtx.state === 'closed') {
      // Playback with no live mic claim -- the hub is not involved, so this
      // context is ours to close. _cleanupRealtime checks the flag, because
      // closing a context the hub still owns would cut off the microphone.
      try {
        this.realtimeAudioCtx = new AudioContext({ sampleRate: 24000 });
      } catch {
        this.realtimeAudioCtx = new AudioContext();
      }
      this._ownsRealtimeCtx = true;
    }
    const ctx = this.realtimeAudioCtx;

    let scheduledTime = ctx.currentTime;

    const processQueue = () => {
      while (this.audioQueue.length > 0) {
        const chunk = this.audioQueue.shift();
        if (chunk === null) {
          const delay = Math.max(0, scheduledTime - ctx.currentTime);
          setTimeout(() => {
            this.isPlayingAudio = false;
            this._setState('isSpeaking', false);
            if (window._frostSetSpeaking) window._frostSetSpeaking(false);
            if (window._frostSetAudioLevel) window._frostSetAudioLevel(0);
          }, delay * 1000 + 200);
          return;
        }

        const pcm16 = new Int16Array(this._base64ToArrayBuffer(chunk));
        const float32 = new Float32Array(pcm16.length);
        for (let i = 0; i < pcm16.length; i++) {
          float32[i] = pcm16[i] / 32768;
        }

        const buffer = ctx.createBuffer(1, float32.length, 24000);
        buffer.getChannelData(0).set(float32);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);

        if (scheduledTime < ctx.currentTime) scheduledTime = ctx.currentTime;
        source.start(scheduledTime);
        scheduledTime += buffer.duration;

        const level = Math.min(1, Math.max(...float32.map(Math.abs)) * 2);
        if (window._frostSetAudioLevel) window._frostSetAudioLevel(level);
      }

      if (this.isPlayingAudio) {
        setTimeout(processQueue, 50);
      }
    };

    processQueue();
  }

  _stopAudioPlayback() {
    this.audioQueue = [];
    this.isPlayingAudio = false;
    if (window._frostSetSpeaking) window._frostSetSpeaking(false);
    if (window._frostSetAudioLevel) window._frostSetAudioLevel(0);
  }

  _cleanupRealtime() {
    if (this.realtimeProcessor) {
      this.realtimeProcessor.disconnect();
      this.realtimeProcessor = null;
    }
    // As in _cleanupRecording: release the claim, do not stop the tracks. The
    // stream belongs to the hub and other consumers may still be using it.
    if (this._realtimeHub) {
      this._realtimeHub.release(REALTIME_CONSUMER_ID);
      this._realtimeHub = null;
    } else if (this._ownsRealtimeCtx && this.realtimeAudioCtx
               && this.realtimeAudioCtx.state !== 'closed') {
      this.realtimeAudioCtx.close().catch(() => {});
    }
    this._ownsRealtimeCtx = false;
    this.realtimeStream = null;
    this.realtimeAudioCtx = null;
    if (this.realtimeWs) {
      this.realtimeWs.close();
      this.realtimeWs = null;
    }
    this.audioQueue = [];
    this.isPlayingAudio = false;
  }

  endRealtimeSession() {
    this._cleanupRealtime();
    this._setState('isRecording', false);
    this._setState('isSpeaking', false);
    this.conversationActive = false;
    this.resumeListening();
  }

  // ---- HTTP Fallback: Record + Transcribe ----

  async startRecording() {
    if (this.isRecording) return;

    try {
      if (this.wakeWordDetector) this.wakeWordDetector.pause();

      this._setState('isListening', false);
      this._setState('isRecording', true);

      // The wake word detector already holds the microphone. Going through the
      // hub reuses that exact stream instead of opening a second one, which is
      // what used to leave the browser's recording indicator lit afterwards.
      const hub = getAudioHub();
      const claim = await hub.acquire(RECORDER_CONSUMER_ID);
      this._audioHub = hub;
      this.mediaStream = claim.stream;
      this.audioContext = claim.context;
      const source = claim.source;
      const analyser = this.audioContext.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      // The context is shared and outlives this recording, so the analyser has
      // to be handed back explicitly or every recording leaves another one
      // connected to the same graph.
      hub.trackNode(RECORDER_CONSUMER_ID, analyser);

      const mediaRecorder = new MediaRecorder(this.mediaStream);
      this.mediaRecorder = mediaRecorder;
      const chunks = [];

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };

      mediaRecorder.onstop = async () => {
        this._cleanupRecording();

        if (chunks.length === 0) {
          this.resumeListening();
          return;
        }

        // Skip recordings shorter than 500ms — too short for real speech
        if (Date.now() - recordingStartTime < 500) {
          console.log('[Frost] Recording too short, skipping');
          this.resumeListening();
          return;
        }

        const audioBlob = new Blob(chunks, { type: mediaRecorder.mimeType || 'audio/webm' });
        const wavBlob = await this._convertToWav(audioBlob);
        await this._transcribeAudio(wavBlob);
      };

      mediaRecorder.start();
      const recordingStartTime = Date.now();

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      let lastSoundTime = Date.now();
      let heardSpeech = false;

      const checkSilence = () => {
        if (!this.isRecording) return;
        analyser.getByteTimeDomainData(dataArray);

        let maxAmplitude = 0;
        for (let i = 0; i < dataArray.length; i++) {
          const amplitude = Math.abs(dataArray[i] - 128);
          if (amplitude > maxAmplitude) maxAmplitude = amplitude;
        }

        if (maxAmplitude > 25) {
          lastSoundTime = Date.now();
          heardSpeech = true;
        }

        const window = heardSpeech ? SILENCE_AFTER_SPEECH_MS : SILENCE_BEFORE_SPEECH_MS;
        if (Date.now() - lastSoundTime > window) {
          this._stopRecorder();
        }
      };
      this.silenceTimer = setInterval(checkSilence, SILENCE_POLL_MS);

      this.maxTimer = setTimeout(() => this._stopRecorder(), 10000);
    } catch (err) {
      console.error('[Frost] Mic error:', err.name, err.message);
      this.onError('Mic access denied — check browser permissions.');
      this._cleanupRecording();
      this.resumeListening();
    }
  }

  stopRecording() {
    this._stopRecorder();
  }

  _stopRecorder() {
    if (this.silenceTimer) { clearInterval(this.silenceTimer); this.silenceTimer = null; }
    if (this.maxTimer) { clearTimeout(this.maxTimer); this.maxTimer = null; }
    if (this.mediaRecorder && this.mediaRecorder.state === 'recording') this.mediaRecorder.stop();
  }

  _cleanupRecording() {
    this._setState('isRecording', false);
    if (this.silenceTimer) { clearInterval(this.silenceTimer); this.silenceTimer = null; }
    if (this.maxTimer) { clearTimeout(this.maxTimer); this.maxTimer = null; }
    // Release the claim rather than stopping the tracks. The stream is shared
    // with the wake word detector now, and stopping its tracks here would
    // silently deafen it -- the detector would keep running against a dead
    // stream and simply never hear the wake word again.
    if (this._audioHub) {
      this._audioHub.release(RECORDER_CONSUMER_ID);
      this._audioHub = null;
    }
    this.mediaStream = null;
    this.audioContext = null;
    this.mediaRecorder = null;
  }

  async _transcribeAudio(audioBlob) {
    if (audioBlob.size < 5000) {
      console.log('[Frost] Audio blob too small (' + audioBlob.size + ' bytes), skipping transcription');
      this.resumeListening();
      return;
    }

    try {
      // Skip tiny audio blobs — not enough data for real speech
      if (audioBlob.size < 5000) {
        console.log('[Frost] Audio blob too small (' + audioBlob.size + ' bytes), skipping');
        if (this.conversationActive) setTimeout(() => this.startRecording(), 300);
        else this.resumeListening();
        return;
      }

      this._setState('isProcessing', true);

      const base64 = await this._blobToBase64(audioBlob);

      const res = await this._fetchWithRetry(this.config.WHISPER_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audio: base64,
          model: this.config.WHISPER_MODEL,
          language: this.config.WHISPER_LANGUAGE || 'en',
        }),
      }, { timeoutMs: 15000, maxRetries: 2 });

      const data = await res.json();
      const text = (data.text || '').trim();

      this._setState('isProcessing', false);

      if (!text || text === '[BLANK_AUDIO]') {
        this.onTranscript('');
        if (this.conversationActive) setTimeout(() => this.startRecording(), 300);
        else this.resumeListening();
        return;
      }

      // Filter known Whisper hallucinations on near-silent audio
      const normalized = text.toLowerCase().replace(/[.!?,;:'"]/g, '').trim();
      const hallucinations = ['thank you', 'thanks for watching', 'thank you for watching', 'bye', 'you', 'the end', 'thanks', 'yeah', 'okay', 'hmm', 'uh', 'um'];
      if (hallucinations.includes(normalized) || normalized.length < 3) {
        console.log('[Frost] Filtered hallucination:', text);
        this.onTranscript('');
        if (this.conversationActive) setTimeout(() => this.startRecording(), 300);
        else this.resumeListening();
        return;
      }

      console.log('[Frost] Transcript:', text);
      this.onTranscript(text);

      // Full pipeline: if conversation is active, run chat → TTS → resume listening
      if (this.conversationActive) {
        await this._doChat(text);
      }
    } catch (err) {
      this.onError('Transcription failed.');
      this._setState('isProcessing', false);
      this.resumeListening();
    }
  }

  // ---- LLM Chat (Dolphin via server proxy) ----

  async _doChat(userText) {
    try {
      this._setState('isProcessing', true);

      this.chatHistory.push({ role: 'user', content: userText });

      // Include system prompt if this is the first message
      const messages = [];
      if (this.config.SYSTEM_PROMPT) {
        messages.push({ role: 'system', content: this.config.SYSTEM_PROMPT });
      }
      messages.push(...this.chatHistory);

      const res = await this._fetchWithRetry(this.config.CHAT_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.config.CHAT_MODEL,
          messages,
        }),
      }, { timeoutMs: 30000, maxRetries: 2 });

      if (!res.ok) {
        throw new Error('Chat returned ' + res.status);
      }

      // Parse SSE streaming response
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let assistantText = '';

      // Speech now starts while the answer is still being generated. Previously
      // the whole response was buffered, then synthesised, then played -- two
      // slow stages stacked instead of overlapped, and several seconds of
      // silence in which Frost looked dead.
      const speech = this._createStreamingSpeech({ syncText: this.conversationActive });

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split('\n');
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed === 'data: [DONE]') continue;
          if (trimmed.startsWith('data: ')) {
            try {
              const json = JSON.parse(trimmed.slice(6));
              const delta = json.choices?.[0]?.delta;
              if (delta?.content) {
                assistantText += delta.content;
                speech.feed(delta.content);
                // In voice conversation mode the text is revealed in sync with
                // the audio instead, so it is not echoed here.
                if (!this.conversationActive) {
                  this.onResponse(delta.content);
                }
              }
            } catch (e) { /* skip malformed chunk */ }
          }
        }
      }

      this.chatHistory.push({ role: 'assistant', content: assistantText });
      this._setState('isProcessing', false);

      // Resolves once everything queued has been spoken, and takes care of
      // returning to listening.
      await speech.finish();
    } catch (err) {
      console.error('[Frost] Chat error:', err.message);
      this.onError('Chat failed — check LocalAI connection.');
      this._setState('isProcessing', false);
      this._setState('isSpeaking', false);
      this._activeSpeech = null;
      this.resumeListening();
    }
  }

  // ---- HTTP TTS (for greeting and fallback) ----

  // Speak an answer as it is still being generated.
  //
  // Returns a handle whose `feed()` takes raw streamed text and `finish()`
  // closes the stream. Falls back to buffering when the chunker/pipeline
  // globals are unavailable -- they are loaded as classic scripts, and if that
  // ever fails, Frost must still talk rather than going silent. Slower is
  // acceptable; mute is not.
  _createStreamingSpeech({ syncText } = {}) {
    const chunkerApi = typeof window !== 'undefined' ? window.FrostSpeechChunker : null;
    const pipelineApi = typeof window !== 'undefined' ? window.FrostSpeechPipeline : null;

    if (!chunkerApi || !pipelineApi) {
      console.warn('[Frost] streaming speech unavailable; falling back to buffered playback');
      let buffered = '';
      return {
        streaming: false,
        feed: (text) => { buffered += text; },
        finish: async () => {
          const clean = this._cleanForSpeech(buffered);
          if (clean) await this.speak(clean, syncText ? { syncText: clean } : {});
          else this._afterSpeaking();
        },
        stop: () => { buffered = ''; },
      };
    }

    const chunker = chunkerApi.createSpeechChunker();
    const pipeline = pipelineApi.createSpeechPipeline({
      synthesize: (text) => this._synthesizeSpeech(text),
      play: (handle, text) => this._playSynthesized(handle, syncText ? text : null),
      onError: (err) => console.error('[Frost] speech chunk failed:', err && err.message),
    });

    if (this.wakeWordDetector) this.wakeWordDetector.pause();
    this._setState('isSpeaking', true);
    this._activeSpeech = pipeline;

    const enqueue = (raw) => {
      const clean = this._cleanForSpeech(raw);
      if (clean) pipeline.enqueue(clean);
    };

    return {
      streaming: true,
      feed: (text) => { for (const chunk of chunker.push(text)) enqueue(chunk); },
      finish: async () => {
        for (const chunk of chunker.flush()) enqueue(chunk);
        pipeline.end();
        await pipeline.done;
        this._activeSpeech = null;
        this._setState('isSpeaking', false);
        this._afterSpeaking();
      },
      stop: () => { chunker.reset(); pipeline.stop(); },
    };
  }

  // Strip markup that should never be read aloud. Was inline in _doChat; shared
  // now that chunks are cleaned individually rather than the whole answer at
  // once.
  _cleanForSpeech(text) {
    if (!text) return '';
    return text
      .replace(/```[\s\S]*?```/g, '')
      .replace(/<[^>]+>/g, '')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/#{1,6}\s*/g, '')
      .trim();
  }

  // Where the voice loop goes once Frost has finished talking. Extracted so the
  // streaming and buffered paths cannot drift apart -- if only one of them
  // resumed listening, that path would end the conversation dead.
  _afterSpeaking() {
    if (this.conversationActive) setTimeout(() => this.startRecording(), 400);
    else this.resumeListening();
  }

  // Synthesis only -- no playback, no state changes, no listening transitions.
  //
  // Split out of speak() so the streaming pipeline can start synthesising the
  // next sentence while the current one is still playing. Kept deliberately
  // small: this is browser I/O that cannot be exercised in CI, so all the
  // ordering and interruption logic lives in speechPipeline.js where it can be
  // tested against fakes.
  async _synthesizeSpeech(text) {
    const res = await this._fetchWithRetry(this.config.TTS_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.TTS_MODEL,
        input: text,
        voice: this.config.VOICE_ID,
        speed: this.config.SPEECH_SPEED,
      }),
    }, { timeoutMs: 30000, maxRetries: 2 });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error('[Frost] TTS failed:', res.status, errText.slice(0, 200));
      throw new Error('TTS returned ' + res.status);
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('audio')) throw new Error('TTS returned non-audio response');

    const blob = await res.blob();
    return { blob, url: URL.createObjectURL(blob) };
  }

  // Playback only. Resolves when the clip finishes.
  async _playSynthesized(handle, syncText) {
    const audio = new Audio(handle.url);
    audio.volume = 1.0;
    this.currentAudio = audio;

    let revealTimer = null;
    if (syncText) {
      const words = syncText.split(/(\s+)/);
      const totalWords = words.filter((w) => w.trim()).length;
      const estimatedDuration = handle.blob.size / 88000;
      const msPerWord = (estimatedDuration * 1000) / Math.max(totalWords, 1);
      let wordIndex = 0;
      audio.addEventListener('play', () => {
        revealTimer = setInterval(() => {
          if (wordIndex < words.length) {
            wordIndex += 1;
            this.onResponse(words[wordIndex - 1]);
          } else {
            clearInterval(revealTimer);
            revealTimer = null;
          }
        }, msPerWord);
      }, { once: true });
    }

    try {
      await new Promise((resolve, reject) => {
        audio.onended = resolve;
        audio.onerror = () => reject(new Error('Audio playback error'));
        audio.play().catch(reject);
      });
    } finally {
      if (revealTimer) clearInterval(revealTimer);
      URL.revokeObjectURL(handle.url);
      if (this.currentAudio === audio) this.currentAudio = null;
    }
  }

  async speak(text, { syncText } = {}) {
    if (!text) return;

    try {
      if (this.wakeWordDetector) this.wakeWordDetector.pause();
      this._setState('isSpeaking', true);
      console.log('[Frost] TTS speaking:', text.slice(0, 80) + (text.length > 80 ? '...' : ''));
      console.log('[Frost] TTS fetch starting →', this.config.TTS_ENDPOINT);

      const res = await this._fetchWithRetry(this.config.TTS_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.config.TTS_MODEL,
          input: text,
          voice: this.config.VOICE_ID,
          speed: this.config.SPEECH_SPEED,
        }),
      }, { timeoutMs: 30000, maxRetries: 2 });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.error('[Frost] TTS failed:', res.status, errText.slice(0, 200));
        throw new Error('TTS returned ' + res.status);
      }

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('audio')) {
        throw new Error('TTS returned non-audio response');
      }

      const audioBlob = await res.blob();
      console.log('[Frost] TTS audio received:', audioBlob.size, 'bytes, type:', audioBlob.type);
      const audioUrl = URL.createObjectURL(audioBlob);
      const audio = new Audio(audioUrl);
      audio.volume = 1.0;
      this.currentAudio = audio;

      // Start word-by-word text reveal synced to audio duration
      let revealTimer = null;
      if (syncText) {
        const words = syncText.split(/(\s+)/); // preserve whitespace
        const totalWords = words.filter(w => w.trim()).length;
        // Estimate audio duration from file size (WAV ~88kB/s at 22050Hz 16bit mono)
        const estimatedDuration = audioBlob.size / 88000;
        const msPerWord = (estimatedDuration * 1000) / Math.max(totalWords, 1);
        let wordIndex = 0;
        let revealed = '';

        audio.addEventListener('play', () => {
          revealTimer = setInterval(() => {
            if (wordIndex < words.length) {
              revealed += words[wordIndex];
              wordIndex++;
              this.onResponse(words[wordIndex - 1]);
            } else {
              clearInterval(revealTimer);
              revealTimer = null;
            }
          }, msPerWord);
        }, { once: true });
      }

      await new Promise((resolve, reject) => {
        audio.onended = () => {
          if (revealTimer) clearInterval(revealTimer);
          resolve();
        };
        audio.onerror = (e) => {
          if (revealTimer) clearInterval(revealTimer);
          console.error('[Frost] Audio error event:', e);
          reject(new Error('Audio playback error'));
        };
        audio.play().then(() => {
          console.log('[Frost] Audio playing successfully');
        }).catch((playErr) => {
          if (revealTimer) clearInterval(revealTimer);
          console.error('[Frost] audio.play() failed:', playErr.message);
          reject(playErr);
        });
      });

      URL.revokeObjectURL(audioUrl);
      this.currentAudio = null;
      this._setState('isSpeaking', false);

      // After speaking, resume listening for next turn
      if (this.conversationActive) {
        // Continue conversation loop: record next user input
        setTimeout(() => this.startRecording(), 400);
      } else {
        this.resumeListening();
      }
    } catch (err) {
      console.error('[Frost] TTS error:', err.message);
      this.currentAudio = null;
      this._setState('isSpeaking', false);
      if (this.conversationActive) {
        setTimeout(() => this.startRecording(), 400);
      } else {
        this.resumeListening();
      }
    }
  }

  // ---- Utility ----

  _arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  _base64ToArrayBuffer(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }

  async _convertToWav(blob) {
    const arrayBuffer = await blob.arrayBuffer();
    let audioBuffer;
    try {
      const audioCtx = new OfflineAudioContext(1, 1, 16000);
      audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    } catch {
      return blob;
    }

    const offlineCtx = new OfflineAudioContext(1, Math.ceil(audioBuffer.duration * 16000), 16000);
    const bufferSource = offlineCtx.createBufferSource();
    bufferSource.buffer = audioBuffer;
    bufferSource.connect(offlineCtx.destination);
    bufferSource.start(0);

    const rendered = await offlineCtx.startRendering();
    const pcmData = rendered.getChannelData(0);
    const wavBuffer = this._encodeWav(pcmData, 16000);
    return new Blob([wavBuffer], { type: 'audio/wav' });
  }

  _encodeWav(samples, sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeString = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeString(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, samples.length * 2, true);

    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    }

    return buffer;
  }

  _blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result.split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  // ---- Stop Everything ----

  stop() {
    this._cleanupRealtime();

    if (this.wakeWordDetector) {
      this.wakeWordDetector.stop();
      this.wakeWordDetector = null;
    }

    this._stopRecorder();
    this._cleanupRecording();

    // Abandon anything queued or mid-synthesis. Pausing the current clip alone
    // is not enough now that a whole answer can be in flight: the next chunk
    // would arrive and start playing after the user asked Frost to stop.
    if (this._activeSpeech) {
      this._activeSpeech.stop();
      this._activeSpeech = null;
    }

    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio = null;
    }

    this._resetState();
    this.conversationActive = false;
    this.chatHistory = [];
    console.log('[Frost] Voice stopped');
  }
}