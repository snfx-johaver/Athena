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

    const voice = new VoiceController({}, { onStateChange: (state) => states.push(state) });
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
  `);
  execFileSync(process.execPath, [path.join(tempDir, 'run.mjs')], {
    cwd: tempDir,
    stdio: 'pipe',
  });
  console.log('OpenClaw barge-in: 10 behavioral checks passed');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
