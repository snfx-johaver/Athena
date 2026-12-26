'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const {
  createOpenclawRealtimeSession,
  extractPcm16Wav,
  loadTalkAgent,
  parseTranscript,
  resamplePcm16,
} = require('../lib/openclawRealtime');
const { resolveResponseLanguage, responseLanguageInstruction } = require('../lib/responseLanguage');

function wav24k(samples, sampleRate = 24000) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, index) => data.writeInt16LE(sample, index * 2));
  const output = Buffer.alloc(44 + data.length);
  output.write('RIFF', 0);
  output.writeUInt32LE(output.length - 8, 4);
  output.write('WAVEfmt ', 8);
  output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20);
  output.writeUInt16LE(1, 22);
  output.writeUInt32LE(sampleRate, 24);
  output.writeUInt32LE(sampleRate * 2, 28);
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
  const interpolated = resamplePcm16(new Int16Array([0, 1600, 3200, 4800]), 22050, 24000);
  assert.deepStrictEqual(
    [0, 2, 4, 6].map(offset => interpolated.readInt16LE(offset)),
    [0, 1470, 2940, 4410],
    '22050 Hz samples are interpolated rather than relabeled'
  );

  const textClient = new FakeSocket();
  textClient.readyState = 1;
  const textRequests = [];
  let textSyntheses = 0;
  const textSession = createOpenclawRealtimeSession({
    clientWs: textClient,
    createWhisperSocket() { return new FakeSocket(); },
    runAgentTurn(request) {
      textRequests.push(request);
      if (request.messages[0].content === 'Okay.') throw new Error('private upstream failure');
      return Promise.resolve({ ok: true, text: 'Text Talk answer.' });
    },
    synthesize() {
      textSyntheses++;
      throw new Error('Text Talk must not synthesize audio');
    },
    logger: { warn() {}, error() {} },
  });
  textSession.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  textSession.handleMessage(JSON.stringify({
    type: 'conversation.item.create',
    item: {
      role: 'user',
      content: [{ type: 'input_text', text: 'Are the lights on in my office?' }],
    },
  }));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  textSession.handleMessage(JSON.stringify({
    type: 'conversation.item.create',
    item: {
      role: 'user',
      content: [{ type: 'input_text', text: 'What time is it?' }],
    },
  }));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  for (const text of ['Is het licht aan in mijn kantoor?', 'Okay.']) {
    textSession.handleMessage(JSON.stringify({
      type: 'conversation.item.create',
      item: { role: 'user', content: [{ type: 'input_text', text }] },
    }));
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(textRequests.length, 4);
  assert.equal(textRequests[0].messages[0].content, 'Are the lights on in my office?');
  assert.equal(textRequests[1].messages[0].content, 'What time is it?');
  assert.equal(textRequests[0].sessionId, textRequests[1].sessionId);
  assert.equal(textSyntheses, 0);
  const textFrames = textClient.sent.map(value => JSON.parse(value));
  assert(textFrames.some(frame => frame.type === 'conversation.item.input_text.completed'));
  assert(textFrames.some(frame => frame.type === 'response.text.done'
    && frame.text === 'Text Talk answer.'));
  assert.equal(textFrames.filter(frame => frame.type === 'response.text.delta'
    && frame.delta === 'Ik ben ermee bezig. ').length, 2,
  'an uncertain turn inherits the preceding owner turn language');
  assert.equal(textFrames.find(frame => frame.type === 'error').error.message,
    'Ik kon deze beurt niet afronden. Probeer het opnieuw.');
  assert.equal(textFrames.some(frame => typeof frame.type === 'string'
    && frame.type.startsWith('response.audio')), false);

  const wav = wav24k([1, -2, 3]);
  const extracted = extractPcm16Wav(wav);
  assert.strictEqual(extracted.sampleRate, 24000);
  assert.deepStrictEqual([...new Int16Array(
    extracted.pcm.buffer,
    extracted.pcm.byteOffset,
    extracted.pcm.length / 2
  )], [1, -2, 3]);
  assert.throws(() => extractPcm16Wav(Buffer.from('not wav')), /invalid WAV/);
  assert.throws(() => extractPcm16Wav(wav24k([1], 0)), /sample rate/);
  assert.throws(() => extractPcm16Wav(wav24k([1], 96001)), /sample rate/);
  const incomplete = wav24k([1]);
  incomplete.writeUInt32LE(1, 40);
  assert.throws(() => extractPcm16Wav(incomplete), /incomplete PCM16/);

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
      return { ok: true, text: 'Certainly, Sir.', responseLanguage: 'en' };
    },
    async synthesize() {
      return wav24k(new Array(22050).fill(1000), 22050);
    },
    logger: { warn() {}, error() {} },
    agentId: 'main',
    sessionId: 'browser-talk-test',
  });

  session.handleMessage(JSON.stringify({
    type: 'session.update',
    session: { agentId: 'forge', model: 'client-selected-model' },
  }));
  assert.strictEqual(whisperSockets.length, 1);
  whisperSockets[0].open();
  whisperSockets[0].emit('message', Buffer.from('{"text":"Turn on the lights","language":"English"}'));
  await session.commitTurn();

  assert.strictEqual(agentRequest.agentId, 'main');
  assert.strictEqual(agentRequest.sessionId, 'browser-talk-test');
  assert.strictEqual(agentRequest.model, undefined, 'client session fields cannot select the model');
  assert.strictEqual(agentRequest.messages[0].content, 'Turn on the lights');
  assert.strictEqual(agentRequest.inputLanguage, 'en');
  const events = client.sent.map((value) => JSON.parse(value));
  assert(events.some((event) => event.type === 'session.created'));
  assert(events.some((event) => (
    event.type === 'conversation.item.input_audio_transcription.completed'
    && event.transcript === 'Turn on the lights'
  )));
  assert(events.some((event) => event.type === 'response.audio.delta'));
  const audioOutput = Buffer.from(events.find(event => event.type === 'response.audio.delta').delta, 'base64');
  assert.strictEqual(audioOutput.length, 48000, 'one second at 22050 Hz becomes one second at 24000 Hz');

  const unknownLanguageClient = new FakeSocket();
  unknownLanguageClient.readyState = 1;
  const unknownLanguageWhisper = new FakeSocket();
  const unknownLanguageSession = createOpenclawRealtimeSession({
    clientWs: unknownLanguageClient,
    createWhisperSocket: () => unknownLanguageWhisper,
    async runAgentTurn() {
      return { ok: true, text: 'The status is available.', responseLanguage: null };
    },
    async synthesize() {
      throw new Error('must not synthesize without a verified language');
    },
    logger: { warn() {}, error() {} },
  });
  unknownLanguageSession.handleMessage(JSON.stringify({ type: 'session.update', session: { agentId: 'main' } }));
  unknownLanguageWhisper.open();
  unknownLanguageWhisper.emit('message', Buffer.from('ambiguous turn'));
  await unknownLanguageSession.commitTurn();
  const unknownLanguageEvents = unknownLanguageClient.sent.map(value => JSON.parse(value));
  assert(unknownLanguageEvents.some(event => (
    event.type === 'response.audio_transcript.delta' && event.delta === 'The status is available.'
  )));
  assert(unknownLanguageEvents.some(event => event.type === 'response.audio.done'),
    JSON.stringify(unknownLanguageEvents));
  assert(!unknownLanguageEvents.some(event => event.type === 'response.audio.delta'),
    'unknown response language is not silently synthesized with a default language');

  const failedTalkClient = new FakeSocket();
  failedTalkClient.readyState = 1;
  const failedTalkWhisper = new FakeSocket();
  const failedTalk = createOpenclawRealtimeSession({
    clientWs: failedTalkClient,
    createWhisperSocket: () => failedTalkWhisper,
    async runAgentTurn() {
      throw new Error('internal English error must not reach the Dutch user');
    },
    async synthesize() {
      throw new Error('not reached');
    },
    logger: { warn() {}, error() {} },
  });
  failedTalk.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  failedTalkWhisper.open();
  failedTalkWhisper.emit('message', Buffer.from('{"text":"Is het licht aan?","language":"Dutch"}'));
  await failedTalk.commitTurn();
  const failedTalkError = failedTalkClient.sent.map(value => JSON.parse(value))
    .find(event => event.type === 'error');
  assert.equal(failedTalkError.error.message, 'Ik kon deze beurt niet afronden. Probeer het opnieuw.');

  const resolvedErrorClient = new FakeSocket();
  resolvedErrorClient.readyState = 1;
  const resolvedErrorWhisper = new FakeSocket();
  const resolvedError = createOpenclawRealtimeSession({
    clientWs: resolvedErrorClient,
    createWhisperSocket: () => resolvedErrorWhisper,
    async runAgentTurn() { return { ok: false, responseLanguage: 'nl' }; },
    async synthesize() { throw new Error('not reached'); },
    logger: { warn() {}, error() {} },
  });
  resolvedError.handleMessage(JSON.stringify({ type: 'session.update' }));
  resolvedErrorWhisper.open();
  resolvedErrorWhisper.emit('message', Buffer.from('ambiguous'));
  await resolvedError.commitTurn();
  const resolvedErrorFrame = resolvedErrorClient.sent.map(value => JSON.parse(value))
    .find(event => event.type === 'error');
  assert.equal(resolvedErrorFrame.error.message, 'Ik kon deze beurt niet afronden. Probeer het opnieuw.');

  for (let offset = 0; offset < audioOutput.length; offset += 2) {
    assert.strictEqual(audioOutput.readInt16LE(offset), 1000, 'resampling preserves PCM sample amplitude');
  }
  assert(events.some((event) => event.type === 'response.done'));
  assert.strictEqual(whisperSockets.length, 2);
  session.close();

  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const realtimeStart = server.indexOf('function openOpenclawRealtime(');
  const realtimeEnd = server.indexOf('\n  server.listen(', realtimeStart);
  assert.ok(realtimeStart >= 0 && realtimeEnd > realtimeStart, 'actual OpenClaw realtime route extracted');
  const realtimeRoute = server.slice(realtimeStart, realtimeEnd);
  async function routeCase(snapshot, expectedAgent) {
    const clientWs = new FakeSocket();
    clientWs.readyState = 1;
    const counts = new Map([['fixture', 1]]);
    let callback;
    let options;
    let requestOptions;
    let stopped = 0;
    let submitted;
    let responseText = 'answer';
    const delivered = [];
    let resolveSnapshot;
    const snapshotPromise = new Promise(resolve => { resolveSnapshot = resolve; });
    let activeSnapshot = snapshotPromise;
    const context = {
      wss: { handleUpgrade: (_req, _socket, _head, fn) => { callback = fn(clientWs); } },
      wsConnectionCounts: counts,
      readJSON: () => ({ integrations: { openclawEnabled: true } }),
      process: { env: { OPENCLAW_BROWSER_TALK_ENABLED: 'true' } },
      getSttBase: () => 'http://stt.invalid', getCoquiTtsUrl: () => 'http://tts.invalid',
      transcriptionLanguage: () => undefined, allowedTranscriptionLanguages: () => [],
      wsSttRateCheck: () => true, logger: { warn() {}, error() {} },
      loadTalkAgent, connectGateway: async value => {
        requestOptions = value;
        return { request: async method => { assert.equal(method, 'config.get'); return activeSnapshot; },
          stop: async () => { stopped++; } };
      },
      getGatewayEnv: () => ({}), DATA_DIR: 'test', pkg: { version: 'test' }, crypto, Buffer,
      WebSocket: Object.assign(function FakeWebSocket() {}, { OPEN: 1 }),
      greetingTemplate: () => null,
      resolveResponseLanguage,
      responseLanguageFailure: require('../lib/responseLanguage').responseLanguageFailure,
      responseLanguageInstruction,
      responseLanguageUnavailable: require('../lib/responseLanguage').responseLanguageUnavailable,
      validateResponseLanguage: require('../lib/responseLanguage').validateResponseLanguage,
      classifyTurn: require('../lib/turnRouter').classifyTurn,
      handleFastPath: require('../lib/turnRouter').createFastPathHandler({
        calendarFastPath: async () => ({ text: 'Calendar fixture' }),
        weatherFastPath: async () => ({ text: 'Weather fixture' }),
        clockFastPath: require('../lib/frostClock').createClockFastPath({
          settings: () => ({ siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: '24' }),
          now: () => new Date('2026-09-30T22:00:00Z'),
        }),
      }),
      runOpenclawConversation: async value => {
        submitted = value;
        return { ok: true, text: responseText };
      },
      createOpenclawRealtimeSession: value => {
        options = value;
        return { handleMessage: data => delivered.push(data), close() {} };
      },
    };
    vm.runInNewContext(realtimeRoute, context);
    context.openOpenclawRealtime({}, {}, {}, new URL('http://fixture.invalid/?agentId=forge&model=invalid'), 'fixture');
    const message = Buffer.from('{"type":"session.update","session":{"agentId":"forge","model":"invalid"}}');
    clientWs.emit('message', message);
    assert.equal(options, undefined, 'frames wait for native configuration');
    resolveSnapshot(snapshot);
    await callback;
    if (!expectedAgent) {
      assert.equal(options, undefined, 'unverified or unsupported configuration rejects the socket');
      assert.equal(clientWs.readyState, 3);
      assert.equal(counts.get('fixture'), 0);
      return;
    }
    assert.equal(options.agentId, expectedAgent, 'session uses configured native Talk agent');
    assert.deepEqual(delivered, [message], 'setup preserves the initial client frame');
    await options.runAgentTurn({ agentId: 'forge', messages: [{ role: 'user', content: 'A request' }] });
    assert.equal(submitted.agentId, expectedAgent, 'native turn uses the same server-selected agent');
    assert.equal(submitted.model, undefined);
    assert.equal(submitted.messages[0].content, responseLanguageInstruction(null),
      'Talk uses a neutral system instruction when the turn has no language evidence');
    for (const [prompt, expected] of [
      ['What time is it?', 'It is 00:00 (Europe/Amsterdam).'],
      ['Welke datum is het vandaag?', 'Het is donderdag 1 oktober 2026 (Europe/Amsterdam).'],
    ]) {
      submitted = undefined;
      const answer = await options.runAgentTurn({ messages: [{ role: 'user', content: prompt }] });
      assert.equal(answer.text, expected);
      assert.equal(submitted, undefined, 'clock responses do not submit a native turn');
    }
    responseText = 'The lights are on.';
    const english = await options.runAgentTurn({
      messages: [{ role: 'user', content: 'Are the lights on in my office?' }],
      inputLanguage: 'en',
    });
    assert.equal(english.text, 'The lights are on.');
    assert.equal(english.responseLanguage, 'en');
    const dutch = await options.runAgentTurn({
      messages: [{ role: 'user', content: 'Is het licht aan in mijn kantoor?' }],
      inputLanguage: 'nl',
    });
    assert.equal(dutch.text, require('../lib/responseLanguage').responseLanguageFailure('nl'));
    assert.equal(dutch.responseLanguageValidation, 'mismatch');
    responseText = 'De lichten zijn aan.';
    const previousTurnFallback = await options.runAgentTurn({
      messages: [{ role: 'user', content: 'Okay.' }],
    });
    assert.equal(previousTurnFallback.text, 'De lichten zijn aan.');
    assert.equal(previousTurnFallback.responseLanguage, 'nl',
      'an uncertain current Talk turn uses the prior owner turn');
    let calendarReady;
    let weatherReady;
    const calendarPending = new Promise(resolve => { calendarReady = resolve; });
    const weatherPending = new Promise(resolve => { weatherReady = resolve; });
    const { createCalendarFastPath } = require('../lib/householdFastPath');
    const { createWeatherFastPath, createWeatherSourceCache } = require('../lib/weather');
    const logger = { warn() {} };
    const weatherCache = createWeatherSourceCache({ sourceKey: () => 'fixture', load: () => weatherPending, logger });
    context.handleFastPath = require('../lib/turnRouter').createFastPathHandler({
      calendarFastPath: createCalendarFastPath({ sourceKey: () => 'fixture', lookup: () => calendarPending, logger }),
      weatherFastPath: createWeatherFastPath({ loadForecast: () => weatherCache.read(), logger }),
    });
    for (const prompt of ["What's on my calendar tomorrow?", "What's the weather?"]) {
      submitted = undefined;
      const answer = await options.runAgentTurn({ messages: [{ role: 'user', content: prompt }] });
      assert.match(answer.text, prompt.includes('calendar') ? /still checking/i : /cannot check/i);
      assert.equal(submitted, undefined, 'a cold cache must not invoke a model or wait for its source');
    }
    calendarReady({ text: 'Calendar fixture' });
    weatherReady({ enabled: true, location: 'Weather fixture', current: { temperatureC: 20,
      condition: 'Clear', apparentC: 20, humidityPercent: 50, windKmh: 5 } });
    await new Promise(resolve => setImmediate(resolve));
    for (const [prompt, expected] of [["What's on my calendar tomorrow?", /Calendar fixture/],
      ["What's the weather?", /Weather fixture/]]) {
      submitted = undefined;
      const answer = await options.runAgentTurn({ messages: [{ role: 'user', content: prompt }] });
      assert.match(answer.text, expected);
      assert.equal(submitted, undefined, 'a warm cache must not invoke a model');
    }
    weatherCache.close();
    submitted = undefined;
    await options.runAgentTurn({ messages: [{ role: 'user', content: 'Add an event to my calendar tomorrow' }] });
    assert.equal(submitted.agentId, 'frost', 'calendar writes remain model-routed');
    activeSnapshot = { valid: true, config: { talk: {
      agentId: expectedAgent === 'frost' ? 'forge' : 'frost',
    } } };
    submitted = undefined;
    const stale = await options.runAgentTurn({ messages: [{ role: 'user', content: 'Another request' }] });
    assert.equal(stale.ok, false);
    assert.equal(stale.text, "I couldn't complete this turn. Please try again.");
    assert.equal(submitted, undefined, 'a stale socket never dispatches after configuration changes');
    clientWs.close();
    assert.equal(counts.get('fixture'), 0);
  }
  await routeCase({ valid: true, config: { talk: { agentId: 'frost' } } }, 'frost');
  await routeCase({ valid: true, config: { talk: { agentId: 'frost-mind' } } }, null);
  await routeCase({ valid: true, config: { talk: { agentId: 'frost-voice' } } }, null);
  await routeCase({ valid: true, config: { talk: { agentId: 'forge' } } }, null);
  await routeCase({ valid: false, config: { talk: { agentId: 'frost-voice' } } }, null);
  await routeCase({ valid: true, config: {} }, null);
  let closedAfterFailure = false;
  await assert.rejects(loadTalkAgent(async () => ({
    request: async () => { throw new Error('gateway unavailable'); },
    stop: async () => { closedAfterFailure = true; },
  })), /gateway unavailable/);
  assert.equal(closedAfterFailure, true, 'failed configuration reads still close the Gateway connection');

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
      return Promise.resolve({ ok: true, text: 'Second answer', responseLanguage: 'en' });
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
  assert.deepStrictEqual(
    Buffer.from(interruptEvents.find(event => event.type === 'response.audio.delta').delta, 'base64'),
    wav24k([40, 50, 60]).subarray(44),
    '24000 Hz output stays byte-identical'
  );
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

  console.log('OpenClaw browser realtime checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
