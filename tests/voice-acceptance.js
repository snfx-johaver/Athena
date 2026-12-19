'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { cases, variants, adjustWav } = require('../scripts/voice-acceptance/corpus.cjs');
const { summarize, matchingPaths, matchingTask, scopedVoiceTelemetry, ttsHttpEvidence, taskEvidence } = require('../scripts/voice-acceptance/evidence.cjs');
const { createBudget, browserLaunchOptions, options, login, logout, synthesize, readTaskEvidence } = require('../scripts/voice-acceptance/run.cjs');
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
  const ended = extractPcm16Wav(adjustWav(original, { trailingSilenceMs: 6000 }));
  assert.equal(ended.pcm.length, 6 + 192000);
  assert(ended.pcm.subarray(6).every(value => value === 0));
  assert.throws(() => adjustWav(Buffer.from('not a wav')));
  assert.throws(() => adjustWav(original, { gain: 2 }));
  assert.throws(() => adjustWav(original, { trailingSilenceMs: -1 }));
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
      { turn: 't', event: 'first_answer_text', elapsedMs: 75 },
      { turn: 't', event: 'first_tts_enqueue', elapsedMs: 85 },
      { turn: 't', event: 'tts_requested_1', elapsedMs: 90 },
      { turn: 't', event: 'first_model_token', elapsedMs: 150 },
      { turn: 't', event: 'first_audio_played', elapsedMs: 200 }],
    audio: [{ turnId: 't', item: 'ack', event: 'playback-started', elapsedMs: 40 },
      { turnId: 't', item: 'ack', event: 'playback-ended', elapsedMs: 80 }],
    paths: [{ route: 'direct-chat' }],
    frames: [{ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Hello' }],
  });
  assert.equal(result.transcript, 'Hello');
  assert.equal(result.firstTokenMs, 100);
  assert.equal(result.firstAudioMs, 150);
  assert.equal(result.ackMs, -10);
  assert.equal(result.ackEndedMs, 30);
  assert.equal(result.firstAnswerTextMs, 25);
  assert.equal(result.firstTtsEnqueueMs, 35);
  assert.equal(result.firstTtsRequestMs, 40);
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
  assert.deepEqual(options(['--case=1'], env).modes, ['voice', 'typed']);
  assert.deepEqual(options(['--case=1', '--mode=voice'], env).modes, ['voice']);
  assert.equal(options(['--case=1'], env).browserExecutable, null);
  assert.throws(() => options(['--case=1'], { ...env, ATHENA_VOICE_BROWSER_EXECUTABLE: 'relative-browser' }), /absolute/);
  assert.throws(() => options([], env), /Specify/);
  assert.throws(() => options(['--all'], env), /Keeper/);
  assert.throws(() => options(['--case=13'], env), /Keeper/);
  assert.throws(() => options(['--case=1'], { ...env, ATHENA_VOICE_TEST_ORIGIN: 'http://test.invalid' }), /HTTPS/);
  assert.throws(() => options(['--case=1'], { ...env, ATHENA_VOICE_TEST_ORIGIN: 'https://user:pass@test.invalid' }), /HTTPS/);
  assert.throws(() => options(['--case=1', '--budget-minutes=0'], env), /budget/);
  assert.throws(() => options(['--case=1', '--budget-minutes=241'], env), /budget/);
  assert.throws(() => options(['--case=1', '--mode=voice', '--mode=typed'], env), /mode/);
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

test('fake capture plays once in a headed browser', () => {
  const defaults = browserLaunchOptions('clip.wav', null);
  assert.equal(defaults.headless, false);
  assert.equal(defaults.channel, 'msedge');
  assert(defaults.args.includes('--use-file-for-fake-audio-capture=clip.wav%noloop'));
  const custom = browserLaunchOptions('clip.wav', 'browser');
  assert.equal(custom.executablePath, 'browser');
  assert.equal(custom.channel, undefined);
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

test('only one matching native task can supply evidence', () => {
  const taskId = 'c0b13130-1f91-4b89-a51a-11e23a2abcde';
  const runId = 'b0b13130-1f91-4b89-a51a-11e23a2abcde';
  const turnId = 'a0b13130-1f91-4b89-a51a-11e23a2abcde';
  const task = { surface: 'voice', objective: 'private phrase', taskId, runId, turnId };
  assert.deepEqual(matchingTask([task], 'voice', 'private phrase'), { taskId, runId, turnId });
  assert.equal(matchingTask([task], 'typed', 'private phrase'), null);
  assert.equal(matchingTask([task, task], 'voice', 'private phrase'), null);
  assert.equal(matchingTask([{ ...task, taskId: '../other' }], 'voice', 'private phrase'), null);
  assert.equal(matchingTask([{ ...task, turnId: undefined }], 'voice', 'private phrase'), null);
});

test('voice timings require the task turn and a matching run for model tokens', () => {
  const turnId = 'a0b13130-1f91-4b89-a51a-11e23a2abcde';
  const runId = 'b0b13130-1f91-4b89-a51a-11e23a2abcde';
  const state = {
    timings: [{ turn: turnId, event: 'transcript_ready', elapsedMs: 20 },
      { turn: turnId, nativeRun: 'other', event: 'first_model_token', elapsedMs: 30 },
      { turn: turnId, nativeRun: 'other', event: 'tts_requested_1', elapsedMs: 35 },
      { turn: 'other', nativeRun: runId, event: 'first_audio_played', elapsedMs: 40 }],
    audio: [{ turnId: 'other', item: 'ack', event: 'playback-started', elapsedMs: 10 }],
  };
  const ref = { turnId, runId };
  assert.equal(summarize(scopedVoiceTelemetry(state, ref)).firstTokenMs, null);
  assert.equal(summarize(scopedVoiceTelemetry(state, ref)).firstTtsRequestMs, null);
  assert.equal(summarize(scopedVoiceTelemetry(state, ref)).firstAudioMs, null);
  assert.equal(summarize(scopedVoiceTelemetry(state, ref)).ackMs, null);
  state.timings.push({ turn: turnId, nativeRun: runId, event: 'first_model_token', elapsedMs: 50 });
  assert.equal(summarize(scopedVoiceTelemetry(state, ref)).firstTokenMs, 30);
  assert.equal(scopedVoiceTelemetry(state, null).timings.length, 0);
});

test('TTS HTTP timing is restricted to the same turn and unambiguous first chunk', () => {
  const ref = { turnId: 'a0b13130-1f91-4b89-a51a-11e23a2abcde', runId: 'b0b13130-1f91-4b89-a51a-11e23a2abcde' };
  const request = { turn: ref.turnId, nativeRun: ref.runId, chunk: 1, responseStart: 100.2, responseEnd: 200.6, httpStatus: 200 };
  assert.deepEqual(ttsHttpEvidence(ref, [request]),
    { status: 'observed', requestToHeadersMs: 100, requestToBodyEndMs: 201 });
  assert.equal(ttsHttpEvidence(ref, [request, request]).status, 'ambiguous');
  assert.equal(ttsHttpEvidence(ref, [{ ...request, nativeRun: 'other' }]).status, 'unavailable');
  assert.equal(ttsHttpEvidence(ref, [{ ...request, turn: 'other' }]).status, 'unavailable');
  assert.equal(ttsHttpEvidence(ref, [{ ...request, responseStart: -1 }]).status, 'unavailable');
  assert.equal(ttsHttpEvidence(ref, [{ ...request, responseEnd: 50 }]).status, 'unavailable');
  assert.equal(ttsHttpEvidence(ref, [{ ...request, failed: true }]).status, 'failed');
  assert.equal(ttsHttpEvidence(ref, [{ ...request, httpStatus: 500 }]).status, 'failed');
  assert.equal(ttsHttpEvidence(ref, [{ ...request, httpStatus: undefined }]).status, 'unavailable');
});

test('run-bound native receipts expose templates, caps, and distinct native delta timing', () => {
  const ref = { taskId: 'c0b13130-1f91-4b89-a51a-11e23a2abcde', runId: 'b0b13130-1f91-4b89-a51a-11e23a2abcde' };
  const template = { task_id: ref.taskId, event_type: 'task.template_answer',
    metadata: { reservedRunId: ref.runId, answerSource: 'weather-fast-path', privateText: 'PRIVATE_SENTINEL' } };
  const cap = { task_id: ref.taskId, event_type: 'task.native_projection', metadata: {
    nativeSubmission: { runId: ref.runId, state: 'terminal' },
    nativeOutcome: { runId: ref.runId, status: 'reply_observed', evidenceSource: 'foreground-cap' },
    nativeTimings: { timeToFirstTextDeltaMs: 42, prompt: 'PRIVATE_SENTINEL' },
  } };
  const local = taskEvidence(ref, [template]);
  assert.deepEqual(local, { status: 'observed', route: 'weather', foregroundCap: false, firstTextDeltaFromDispatchMs: null });
  assert.deepEqual(taskEvidence(ref, [cap]),
    { status: 'observed', route: null, foregroundCap: true, firstTextDeltaFromDispatchMs: 42 });
  assert.equal(taskEvidence(ref, [template, cap]).status, 'conflicting_evidence');
  assert.equal(taskEvidence(ref, [{ ...template, task_id: 'other' }]).status, 'unavailable');
  assert.equal(taskEvidence(ref, [{ ...template, metadata: { ...template.metadata, reservedRunId: 'other' } }]).status, 'unavailable');
  assert.equal(taskEvidence(ref, [{ ...cap, metadata: { ...cap.metadata,
    nativeOutcome: { ...cap.metadata.nativeOutcome, runId: 'other' }, nativeTimings: {} } }]).foregroundCap, null);
  assert.equal(taskEvidence(ref, [{ ...template, metadata: { ...template.metadata, answerSource: 'untrusted' } }]).route, null);
  assert.doesNotMatch(JSON.stringify([local, taskEvidence(ref, [cap])]), /PRIVATE_SENTINEL/);
});

test('native event reads surface HTTP and malformed responses without inventing evidence', async () => {
  const ref = { taskId: 'c0b13130-1f91-4b89-a51a-11e23a2abcde', runId: 'b0b13130-1f91-4b89-a51a-11e23a2abcde' };
  let called = false;
  const api = { get: async (url, opts) => {
    called = true;
    assert.equal(url, `https://test.invalid/api/frost/tasks/${ref.taskId}/events`);
    assert.equal(opts.maxRedirects, 0);
    return { ok: () => false, status: () => 403 };
  } };
  assert.equal((await readTaskEvidence(api, 'https://test.invalid', { ...ref, taskId: '../other' })).status, 'invalid_evidence');
  assert.equal(called, false);
  assert.deepEqual(await readTaskEvidence(api, 'https://test.invalid', ref), {
    status: 'request_failed', httpStatus: 403, route: null, foregroundCap: null, firstTextDeltaFromDispatchMs: null,
  });
  api.get = async () => ({ ok: () => true, json: async () => ({ events: 'bad' }) });
  assert.equal((await readTaskEvidence(api, 'https://test.invalid', ref)).status, 'invalid_evidence');
});

test('anonymous timing events cannot be attributed to a turn', () => {
  const result = summarize({ timings: [{ event: 'transcript_ready', elapsedMs: 1 },
    { event: 'first_model_token', elapsedMs: 2 }],
  audio: [{ item: 'ack', event: 'playback-started', elapsedMs: 1 }] });
  assert.equal(result.firstTokenMs, null);
  assert.equal(result.ackMs, null);
});

test('multiple transcript completions are ambiguous, even when their text matches', () => {
  const frame = { type: 'conversation.item.input_audio_transcription.completed', transcript: 'Hello' };
  assert.equal(summarize({ frames: [frame, frame] }).transcript, null);
});
