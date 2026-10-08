'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const {
  createOpenclawRealtimeSession,
  extractPcm16Wav,
  parseTranscript,
  resamplePcm16,
} = require('../lib/openclawRealtime');

function wav24k(samples) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, index) => data.writeInt16LE(sample, index * 2));
  const output = Buffer.alloc(44 + data.length);
  output.write('RIFF', 0);
  output.writeUInt32LE(output.length - 8, 4);
  output.write('WAVEfmt ', 8);
  output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20);
  output.writeUInt16LE(1, 22);
  output.writeUInt32LE(24000, 24);
  output.writeUInt32LE(48000, 28);
  output.writeUInt16LE(2, 32);
  output.writeUInt16LE(16, 34);
  output.write('data', 36);
  output.writeUInt32LE(data.length, 40);
  data.copy(output, 44);
  return output;
}

class FakeSocket extends EventEmitter {
  constructor() {
    super();
    this.readyState = 0;
    this.sent = [];
  }

  open() {
    this.readyState = 1;
    this.emit('open');
  }

  send(value) {
    this.sent.push(value);
  }

  close() {
    this.readyState = 3;
    this.emit('close');
  }
}

async function main() {
  assert.strictEqual(parseTranscript('{"text":" hello  world "}'), 'hello  world');
  assert.strictEqual(parseTranscript('plain text'), 'plain text');
  assert.strictEqual(parseTranscript('{broken'), '');

  const source = new Int16Array(240);
  source[0] = 32767;
  const resampled = resamplePcm16(source);
  assert.strictEqual(resampled.length, 320);

  const wav = wav24k([1, -2, 3]);
  const extracted = extractPcm16Wav(wav);
  assert.strictEqual(extracted.sampleRate, 24000);
  assert.deepStrictEqual([...new Int16Array(
    extracted.pcm.buffer,
    extracted.pcm.byteOffset,
    extracted.pcm.length / 2
  )], [1, -2, 3]);
  assert.throws(() => extractPcm16Wav(Buffer.from('not wav')), /invalid WAV/);

  const client = new FakeSocket();
  client.readyState = 1;
  const whisperSockets = [];
  let agentRequest;
  const session = createOpenclawRealtimeSession({
    clientWs: client,
    createWhisperSocket() {
      const socket = new FakeSocket();
      whisperSockets.push(socket);
      return socket;
    },
    async runAgentTurn(request) {
      agentRequest = request;
      return { ok: true, text: 'Certainly, Sir.' };
    },
    async synthesize() {
      return wav24k([10, 20, 30]);
    },
    logger: { warn() {}, error() {} },
    agentId: 'main',
    sessionId: 'browser-talk-test',
  });

  session.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  assert.strictEqual(whisperSockets.length, 1);
  whisperSockets[0].open();
  whisperSockets[0].emit('message', Buffer.from('{"text":"Turn on the lights"}'));
  await session.commitTurn();

  assert.strictEqual(agentRequest.agentId, 'main');
  assert.strictEqual(agentRequest.sessionId, 'browser-talk-test');
  assert.strictEqual(agentRequest.messages[0].content, 'Turn on the lights');
  const events = client.sent.map((value) => JSON.parse(value));
  assert(events.some((event) => event.type === 'session.created'));
  assert(events.some((event) => (
    event.type === 'conversation.item.input_audio_transcription.completed'
    && event.transcript === 'Turn on the lights'
  )));
  assert(events.some((event) => event.type === 'response.audio.delta'));
  assert(events.some((event) => event.type === 'response.done'));
  assert.strictEqual(whisperSockets.length, 2);
  session.close();

  const interruptClient = new FakeSocket();
  interruptClient.readyState = 1;
  const interruptWhisper = [];
  let firstSignal;
  let resolveFirst;
  let turns = 0;
  const interrupted = createOpenclawRealtimeSession({
    clientWs: interruptClient,
    createWhisperSocket() {
      const socket = new FakeSocket();
      interruptWhisper.push(socket);
      return socket;
    },
    runAgentTurn(request) {
      turns += 1;
      if (turns === 1) {
        firstSignal = request.signal;
        return new Promise((resolve) => { resolveFirst = resolve; });
      }
      return Promise.resolve({ ok: true, text: 'Second answer' });
    },
    async synthesize() {
      return wav24k([40, 50, 60]);
    },
    logger: { warn() {}, error() {} },
  });
  interrupted.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  interruptWhisper[0].open();
  interruptWhisper[0].emit('message', Buffer.from('first question'));
  const firstTurn = interrupted.commitTurn();
  await new Promise((resolve) => setImmediate(resolve));
  interrupted.handleMessage(JSON.stringify({ type: 'response.cancel' }));
  assert.strictEqual(firstSignal.aborted, true);
  assert.strictEqual(interruptWhisper.length, 2);
  const beforeLateResult = interruptClient.sent.length;
  resolveFirst({ ok: true, text: 'Late first answer' });
  await firstTurn;
  assert.strictEqual(interruptClient.sent.length, beforeLateResult,
    'an interrupted generation must not emit late transcript, audio or errors');
  interruptWhisper[1].open();
  interruptWhisper[1].emit('message', Buffer.from('interrupting question'));
  await interrupted.commitTurn();
  const interruptEvents = interruptClient.sent.map((value) => JSON.parse(value));
  assert(interruptEvents.some((event) => event.type === 'response.cancelled'));
  assert(interruptEvents.some((event) => (
    event.type === 'conversation.item.input_audio_transcription.completed'
    && event.transcript === 'interrupting question'
  )));
  assert(interruptEvents.some((event) => (
    event.type === 'response.audio_transcript.delta'
    && event.delta === 'Second answer'
  )));
  interrupted.close();

  const voice = fs.readFileSync(
    path.join(__dirname, '../public/js/frost/VoiceController.js'),
    'utf8'
  );
  assert.match(voice, /ws\.onerror = \(\) => \{[\s\S]*?_fallbackFromRealtime\(/);
  assert.match(voice, /case 'error':[\s\S]*?_fallbackFromRealtime\(/);
  assert.match(voice, /_fallbackFromRealtime\(message\)[\s\S]*?OPENCLAW_BROWSER_TALK = false/);
  assert.match(voice, /ws\.onclose = null/);
  assert.match(voice, /if \(shouldContinue\) this\.startRecording\(\)/);

  console.log('OpenClaw browser realtime: 24 checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
