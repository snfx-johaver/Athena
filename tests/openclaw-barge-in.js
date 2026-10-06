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
  `);
  execFileSync(process.execPath, [path.join(tempDir, 'run.mjs')], {
    cwd: tempDir,
    stdio: 'pipe',
  });
  console.log('OpenClaw barge-in: realtime and HTTP interruption checks passed');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
