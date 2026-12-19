'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { cases, variants, adjustWav } = require('../scripts/voice-acceptance/corpus.cjs');
const { summarize, matchingPaths } = require('../scripts/voice-acceptance/evidence.cjs');
const { createBudget, options, login, logout, synthesize } = require('../scripts/voice-acceptance/run.cjs');
const { extractPcm16Wav } = require('../lib/openclawRealtime');

function wav(samples, rate = 16000) {
  const pcm = Buffer.alloc(samples.length * 2);
  samples.forEach((value, i) => pcm.writeInt16LE(value, i * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

test('English set includes the private Keeper phrase and distinct variants', () => {
  assert.throws(() => cases(''), /Keeper/);
  const items = cases('Private test phrase');
  assert.equal(items.length, 16);
  assert.equal(items[12].phrase, 'Private test phrase');
  assert.deepEqual(variants(items[0].phrase).map(v => v.name),
    ['clean', 'wake', 'polite', 'filler', 'quiet', 'silence']);
  assert.equal(variants('Hello?')[2].text, 'Hello, please');
});

test('WAV variations really change samples and preserve exact 300ms silence', () => {
  const original = wav([1000, -1000, 32767]);
  const quiet = extractPcm16Wav(adjustWav(original, { gain: 0.35 }));
  assert.deepEqual([quiet.pcm.readInt16LE(0), quiet.pcm.readInt16LE(2)], [350, -350]);
  const delayed = extractPcm16Wav(adjustWav(original, { silenceMs: 300 }));
  assert.equal(delayed.sampleRate, 16000);
  assert.equal(delayed.pcm.length, 9600 + 6);
  assert(delayed.pcm.subarray(0, 9600).every(value => value === 0));
  assert.equal(delayed.pcm.readInt16LE(9600), 1000);
  assert.throws(() => adjustWav(Buffer.from('not a wav')));
  assert.throws(() => adjustWav(original, { gain: 2 }));
});

test('missing evidence never becomes a passing result', () => {
  const result = summarize({ timings: [], audio: [], paths: [], frames: [] });
  assert.equal(result.route, null);
  assert.equal(result.firstTokenMs, null);
  assert.equal(result.answerSpeaker, null);
  assert.equal(result.pass, null);
});

test('client milestones use the transcript as baseline and realtime final transcript is retained', () => {
  const result = summarize({
    timings: [{ turn: 't', event: 'transcript_ready', elapsedMs: 50 },
      { turn: 't', event: 'first_model_token', elapsedMs: 150 },
      { turn: 't', event: 'first_audio_played', elapsedMs: 200 }],
    audio: [{ turnId: 't', item: 'ack', event: 'playback-started', elapsedMs: 40 }],
    paths: [{ route: 'direct-chat' }],
    frames: [{ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Hello' }],
  });
  assert.equal(result.transcript, 'Hello');
  assert.equal(result.firstTokenMs, 100);
  assert.equal(result.firstAudioMs, 150);
  assert.equal(result.ackMs, -10);
  assert.equal(result.route, null);
  assert.equal(result.observedPath, 'direct-chat');
  assert.equal(result.pass, null);
});

test('only explicit selections and secure origins are accepted', () => {
  const env = {
    ATHENA_VOICE_TEST_ORIGIN: 'https://test.invalid',
    ATHENA_VOICE_TEST_USER: 'test',
    ATHENA_VOICE_TEST_PASSWORD: 'private',
  };
  assert.equal(options(['--case=1', '--variant=clean'], env).chosen[0].phrase, 'Hello');
  assert.equal(options(['--case=1', '--budget-minutes=120'], env).budgetMinutes, 120);
  assert.throws(() => options([], env), /Specify/);
  assert.throws(() => options(['--all'], env), /Keeper/);
  assert.throws(() => options(['--case=13'], env), /Keeper/);
  assert.throws(() => options(['--case=1'], { ...env, ATHENA_VOICE_TEST_ORIGIN: 'http://test.invalid' }), /HTTPS/);
  assert.throws(() => options(['--case=1'], { ...env, ATHENA_VOICE_TEST_ORIGIN: 'https://user:pass@test.invalid' }), /HTTPS/);
  assert.throws(() => options(['--case=1', '--budget-minutes=0'], env), /budget/);
  assert.throws(() => options(['--case=1', '--budget-minutes=241'], env), /budget/);
});

test('soft budget stops new operations at its exact deadline', () => {
  let time = 1000;
  const check = createBudget(1, () => time);
  time = 60999;
  assert.doesNotThrow(check);
  time = 61000;
  assert.throws(check, /Run budget reached/);
  assert.doesNotThrow(createBudget(null, () => Number.MAX_SAFE_INTEGER));
});

test('session login is verified, logout is confirmed and XTTS must be pinned', async () => {
  const calls = [];
  let authenticated = false;
  const response = (data, headers = {}) => ({
    ok: () => true, json: async () => data, status: () => 200,
    headers: () => headers, body: async () => wav([10]),
  });
  const api = {
    get: async route => {
      calls.push(route);
      return route === '/api/csrf' ? response({ token: 'token' }) : response({ authenticated });
    },
    post: async (route, config) => {
      calls.push(route);
      if (route === '/api/login') {
        assert.equal(config.headers['X-CSRF-Token'], 'token');
        authenticated = true;
        return response({ success: true });
      }
      if (route === '/api/logout') {
        authenticated = false;
        return response({ success: true });
      }
      assert.equal(config.data.providerPin, 'xtts');
      return response({}, { 'x-tts-provider': 'xtts' });
    },
  };
  await login(api, { ATHENA_VOICE_TEST_USER: 'test', ATHENA_VOICE_TEST_PASSWORD: 'private' });
  assert.equal(extractPcm16Wav(await synthesize(api, 'Hello')).pcm.readInt16LE(0), 10);
  await logout(api);
  assert.deepEqual(calls, ['/api/csrf', '/api/login', '/api/auth/check', '/api/ai/tts', '/api/logout', '/api/auth/check']);
  api.post = async () => response({}, { 'x-tts-provider': 'kokoro' });
  await assert.rejects(synthesize(api, 'Hello'), /Pinned XTTS synthesis failed/);
});

test('milestones from different turns are never combined', () => {
  const result = summarize({
    timings: [{ turn: 'one', event: 'transcript_ready', elapsedMs: 1 },
      { turn: 'two', event: 'first_model_token', elapsedMs: 2 }],
    audio: [{ turnId: 'two', item: 'ack', event: 'playback-started', elapsedMs: 5 }],
  });
  assert.equal(result.firstTokenMs, null);
  assert.equal(result.ackMs, null);
});

test('only the current request and surface can supply path completion', () => {
  const paths = [
    { surface: 'text', request: 'unrelated', status: 'completed' },
    { surface: 'voice', request: 'Hello', status: 'completed' },
    { surface: 'text', request: 'Hello', status: 'failed' },
  ];
  assert.deepEqual(matchingPaths(paths, 'typed', ' Hello '), [paths[2]]);
  assert.deepEqual(matchingPaths(paths, 'voice', 'Hello'), [paths[1]]);
  assert.deepEqual(matchingPaths(paths, 'voice', null), []);
});
