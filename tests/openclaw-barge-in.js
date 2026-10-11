'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const sourceDir = path.join(root, 'public', 'js', 'frost');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openclaw-barge-in-'));

try {
  fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({ type: 'module' }));
  for (const file of fs.readdirSync(sourceDir)) {
    if (file.endsWith('.js')) {
      fs.copyFileSync(path.join(sourceDir, file), path.join(tempDir, file));
    }
  }
  fs.writeFileSync(path.join(tempDir, 'run.mjs'), `
    import assert from 'node:assert';
    import { VoiceController } from './VoiceController.js';

    let processor;
    const sent = [];
    const states = [];
    const interruptions = [];
    const hub = {
      async acquire() {
        return {
          stream: {},
          source: { connect() {} },
          context: {
            destination: {},
            createScriptProcessor() {
              processor = { connect() {}, disconnect() {}, onaudioprocess: null };
              return processor;
            },
          },
        };
      },
      trackNode() {},
      release() {},
    };
    globalThis.window = {
      location: { protocol: 'https:', host: 'example.test' },
      FrostAudioHub: { sharedAudioHub: hub },
      _frostSetListening() {},
      _frostSetSpeaking() {},
      _frostSetAudioLevel() {},
    };
    globalThis.self = globalThis.window;
    globalThis.WebSocket = { OPEN: 1 };

    const voice = new VoiceController({}, {
      onStateChange: (state) => states.push(state),
      onInterrupted: (event) => interruptions.push(event),
    });
    voice.realtimeWs = {
      readyState: 1,
      send(value) { sent.push(JSON.parse(value)); },
    };
    voice.isSpeaking = true;
    let stopped = 0;
    voice._stopAudioPlayback = () => { stopped += 1; };
    await voice._startRealtimeMic();

    function frame(level) {
      const samples = new Float32Array(4096);
      samples.fill(level);
      processor.onaudioprocess({
        inputBuffer: { getChannelData: () => samples },
      });
    }

    frame(0.2);
    frame(0.2);
    assert.strictEqual(sent.length, 0, 'two loud frames are below the bounded onset');
    frame(0.2);
    assert.strictEqual(sent[0].type, 'response.cancel');
    assert.strictEqual(sent.filter((event) => event.type === 'input_audio_buffer.append').length, 3);
    assert.strictEqual(stopped, 1);
    assert.deepStrictEqual(interruptions, [{ transport: 'realtime' }]);
    assert.strictEqual(voice.isSpeaking, false);
    assert.strictEqual(voice.isRecording, true);

    voice.isSpeaking = true;
    sent.length = 0;
    frame(0.2);
    frame(0);
    frame(0.2);
    frame(0.2);
    assert.strictEqual(sent.length, 0, 'a quiet frame resets the onset evidence');
    frame(0.2);
    assert.strictEqual(sent[0].type, 'response.cancel');
    assert(states.some((state) => state.isRecording && !state.isSpeaking));

    const httpVoice = new VoiceController({}, {
      onStateChange() {},
      onInterrupted: (event) => interruptions.push(event),
    });
    let speechStops = 0;
    let audioStops = 0;
    let pauses = 0;
    let aborts = 0;
    httpVoice._httpBargeInDetected = true;
    httpVoice._activeSpeech = { stop() { speechStops += 1; } };
    httpVoice._stopAudioPlayback = () => { audioStops += 1; };
    httpVoice.currentAudio = { currentTime: 8, pause() { pauses += 1; } };
    httpVoice._activeChatAbort = { abort() { aborts += 1; } };
    httpVoice._interruptHttpSpeech();
    assert.strictEqual(speechStops, 1, 'HTTP barge-in abandons queued speech');
    assert.strictEqual(audioStops, 1, 'HTTP barge-in stops scheduled audio');
    assert.strictEqual(pauses, 1, 'HTTP barge-in pauses current audio');
    assert.strictEqual(aborts, 1, 'HTTP barge-in aborts active generation');
    assert.deepStrictEqual(interruptions.at(-1), { transport: 'http' },
      'HTTP barge-in is surfaced to the chat UI');
    assert.strictEqual(httpVoice.isSpeaking, false);

    let armedWith = null;
    httpVoice.startRecording = async (options) => { armedWith = options; };
    httpVoice.conversationActive = true;
    httpVoice.isRecording = false;
    httpVoice.config.OPENCLAW_BROWSER_TALK = false;
    httpVoice._armHttpBargeIn();
    await Promise.resolve();
    assert.deepStrictEqual(armedWith, { bargeIn: true });

    const realNow = Date.now;
    const realInterval = globalThis.setInterval;
    const realClearInterval = globalThis.clearInterval;
    const realTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    let now = 1000;
    let poll;
    let amplitude = 0;
    let stoppedRecording;
    let converted;
    let transcribed;
    const recording = new VoiceController({}, { onStateChange() {} });
    recording.conversationActive = true;
    recording.isSpeaking = true;
    recording._startSttStream = () => {};
    recording._interruptHttpSpeech = () => { recording.isSpeaking = false; };
    recording._convertToWav = async (blob, tailMs) => {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      assert.strictEqual(bytes[0], 0x1a,
        'barge-in must retain the original WebM container header');
      converted = { tailMs, bytes: bytes.length };
      return new Blob([new Uint8Array(6000)], { type: 'audio/wav' });
    };
    recording._transcribeAudio = async (blob) => { transcribed = blob; };
    hub.acquire = async () => ({
      stream: {},
      source: { connect() {} },
      context: {
        createAnalyser() {
          return {
            frequencyBinCount: 8,
            getByteTimeDomainData(data) { data.fill(128 + amplitude); },
            getByteFrequencyData(data) { data.fill(1); },
          };
        },
      },
    });
    globalThis.MediaRecorder = class {
      state = 'inactive';
      mimeType = 'audio/webm';
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        stoppedRecording = this.onstop();
      }
    };
    try {
      Date.now = () => now;
      globalThis.setInterval = (callback) => { poll = callback; return 1; };
      globalThis.clearInterval = () => {};
      globalThis.setTimeout = () => 2;
      globalThis.clearTimeout = () => {};
      await recording.startRecording({ bargeIn: true });
      for (let index = 0; index < 20; index += 1) {
        now += 100;
        recording.mediaRecorder.ondataavailable({
          data: new Blob([new Uint8Array([index === 0 ? 0x1a : index])]),
        });
        poll();
      }
      amplitude = 30;
      for (let index = 0; index < 3; index += 1) { now += 100; poll(); }
      recording.mediaRecorder.ondataavailable({ data: new Blob(['user audio']) });
      now += 800;
      recording.stopRecording();
      await stoppedRecording;
      assert.strictEqual(converted.tailMs, 1000,
        'monitor audio must be trimmed with a bounded speech onset pre-roll');
      assert.strictEqual(converted.bytes, 30, 'no encoded container fragments may be dropped');
      assert.strictEqual(transcribed.type, 'audio/wav');
    } finally {
      Date.now = realNow;
      globalThis.setInterval = realInterval;
      globalThis.clearInterval = realClearInterval;
      globalThis.setTimeout = realTimeout;
      globalThis.clearTimeout = realClearTimeout;
    }

    let playbackAudio;
    globalThis.Audio = class {
      constructor() { playbackAudio = this; }
      addEventListener() {}
      play() { return Promise.resolve(); }
      pause() {}
    };
    const playback = new VoiceController({}, { onStateChange() {} });
    const playing = playback._playSynthesized({
      url: URL.createObjectURL(new Blob(['audio'])),
      blob: new Blob(['audio']),
    }, null);
    assert(playbackAudio, 'the cancellation control must start actual playback');
    playback._interruptHttpSpeech();
    await Promise.race([
      playing,
      new Promise((_, reject) => realTimeout(
        () => reject(new Error('interrupted playback never settled')), 100)),
    ]);
    assert.strictEqual(playback.currentAudio, null);

    const standalone = new VoiceController({}, { onStateChange() {} });
    let standaloneArmed = 0;
    let continued = 0;
    standalone._speechText = () => ({
      sanitizeForSpeech: (text) => text,
      hasSpeakableText: () => true,
    });
    standalone._fetchWithRetry = async () => ({
      ok: true,
      headers: new Headers({ 'Content-Type': 'audio/wav' }),
      blob: async () => new Blob(['audio']),
    });
    standalone._noteTtsEngine = () => {};
    standalone._armHttpBargeIn = () => { standaloneArmed += 1; };
    standalone._continueConversation = () => { continued += 1; return true; };
    const speaking = standalone.speak('A standalone greeting.');
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    assert(standalone.currentAudio, 'standalone speech must reach playback');
    assert.strictEqual(standaloneArmed, 1, 'standalone speech must also support HTTP barge-in');
    standalone._httpBargeInDetected = true;
    standalone._interruptHttpSpeech();
    await Promise.race([
      speaking,
      new Promise((_, reject) => realTimeout(
        () => reject(new Error('standalone interruption never settled')), 100)),
    ]);
    assert.strictEqual(continued, 0, 'interrupted speech must not schedule another recording');
    const standaloneErrors = [];
    standalone.onError = (error) => standaloneErrors.push(error);
    standalone._fetchWithRetry = async () => { throw new Error('synthetic TTS failure'); };
    await standalone.speak('A failed standalone greeting.');
    assert.strictEqual(standaloneErrors.length, 1,
      'standalone synthesis failure must be visible, not console-only success');
    continued = 0;

    await import('./speechChunker.js');
    await import('./speechPipeline.js');
    const streamingErrors = [];
    const streaming = new VoiceController({}, {
      onStateChange() {},
      onError: (error) => streamingErrors.push(error),
    });
    streaming._armHttpBargeIn = () => {};
    streaming._cleanForSpeech = (text) => text;
    streaming._synthesizeSpeech = async () => ({
      blob: new Blob(['audio']),
      url: URL.createObjectURL(new Blob(['audio'])),
    });
    streaming._afterSpeaking = () => { continued += 1; };
    const oldSpeech = streaming._createStreamingSpeech();
    oldSpeech.feed('An old response. ');
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    assert(streaming.currentAudio, 'the old streaming response must reach playback');
    const oldFinish = oldSpeech.finish();
    streaming._interruptHttpSpeech();
    const replacement = streaming._createStreamingSpeech();
    await oldFinish;
    assert.strictEqual(streaming.isSpeaking, true,
      'a cancelled old response must not clear a replacement response state');
    assert.strictEqual(continued, 0, 'a cancelled old response must not rearm listening');
    replacement.stop();
    streaming._synthesizeSpeech = async () => { throw new Error('synthetic TTS failure'); };
    const failedSpeech = streaming._createStreamingSpeech();
    failedSpeech.feed('A failed response.');
    await failedSpeech.finish();
    assert.strictEqual(streamingErrors.length, 1,
      'streamed synthesis failure must be visible, not console-only success');

    let offset;
    let renderedLength;
    globalThis.OfflineAudioContext = class {
      constructor(_channels, length) { renderedLength = length; }
      async decodeAudioData() { return { duration: 3 }; }
      createBufferSource() {
        return { connect() {}, start(_at, start) { offset = start; } };
      }
      async startRendering() {
        return { getChannelData: () => new Float32Array(renderedLength) };
      }
    };
    const convertedWav = await playback._convertToWav(new Blob(['container']), 1100);
    assert.strictEqual(offset, 1.9, 'trim must occur on decoded audio, not encoded fragments');
    assert.strictEqual(convertedWav.size, 44 + Math.ceil(1.1 * 16000) * 2);
    globalThis.OfflineAudioContext = class {
      async decodeAudioData() { throw new Error('synthetic decode failure'); }
    };
    const originalBlob = new Blob(['container']);
    assert.strictEqual(await playback._convertToWav(originalBlob), originalBlob,
      'ordinary recording keeps its existing encoded-upload fallback');
    await assert.rejects(() => playback._convertToWav(originalBlob, 1100),
      /Could not decode interruption audio/,
      'failed interruption decoding must not upload the old assistant audio');
  `);
  const runFile = path.join(tempDir, 'run.mjs');
  execFileSync(process.execPath, [runFile], { cwd: tempDir, stdio: 'inherit' });

  const controllerPath = path.join(tempDir, 'VoiceController.js');
  const source = fs.readFileSync(controllerPath, 'utf8');
  const mutations = [
    ['container header', 'preRoll.push(e.data);',
      'preRoll.push(e.data); if (preRoll.length > 4) preRoll.shift();',
      'barge-in must retain the original WebM container header'],
    ['trimmed onset', 'this._convertToWav(audioBlob, bargeInMode ? speechDurationMs : null)',
      'this._convertToWav(audioBlob)', 'monitor audio must be trimmed'],
    ['playback settlement', 'this._resolveCurrentAudio = resolve;',
      '/* cancellation settlement removed */', 'interrupted playback never settled'],
    ['standalone monitor', 'this._httpBargeInDetected = false;\n      this._armHttpBargeIn();',
      'this._httpBargeInDetected = false;', 'standalone speech must also support HTTP barge-in'],
    ['turn ownership', 'if (this._activeSpeech !== pipeline) return;',
      '/* ownership guard removed */', 'a cancelled old response must not clear'],
    ['visible speech failure',
      "if (result.failed > 0) this.onError('Voice response could not be fully played. Please try again.');",
      '/* visible failure removed */', 'streamed synthesis failure must be visible'],
    ['visible standalone failure', "this.onError('Voice response failed. Please try again.');",
      '/* visible standalone failure removed */', 'standalone synthesis failure must be visible'],
    ['unsafe decode fallback',
      "if (tailMs !== null) throw new Error('Could not decode interruption audio', { cause: err });",
      '/* interruption decode failure hidden */', 'Missing expected rejection'],
  ];
  for (const [name, needle, replacement, expectedFailure] of mutations) {
    assert(source.includes(needle), `mutation did not match: ${name}`);
    fs.writeFileSync(controllerPath, source.replaceAll(needle, replacement));
    let failure;
    try {
      execFileSync(process.execPath, [runFile], { cwd: tempDir, stdio: 'pipe', timeout: 10000 });
    } catch (error) {
      failure = error;
    }
    assert(failure && failure.status === 1, `mutation must fail assertions: ${name}`);
    assert(String(failure.stderr).includes(expectedFailure),
      `mutation failed for the wrong reason: ${name}\n${failure.stderr}`);
    console.log(`  MUST-FAIL caught: ${name}`);
  }
  console.log('OpenClaw barge-in: recorder, playback, ownership and failure controls passed');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
