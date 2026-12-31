'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { cases, variants, adjustWav } = require('../scripts/voice-acceptance/corpus.cjs');
const { summarize, matchingPaths, matchingTask, taskResultEvidence, requestPathTotal,
  scopedVoiceTelemetry, ttsHttpEvidence, taskEvidence } = require('../scripts/voice-acceptance/evidence.cjs');
const { createBudget, installInterruptHandlers, browserLaunchOptions, retainFakeCapture, options, login, logout, synthesize, readTaskEvidence, drainBodies, observe, main } = require('../scripts/voice-acceptance/run.cjs');
const { extractPcm16Wav, loadTalkAgent } = require('../lib/openclawRealtime');

test('Talk uses the single Frost agent and rejects retired split identities', async () => {
  const configure = agentId => loadTalkAgent(async () => ({
    request: async () => ({ valid: true, config: { talk: { agentId } } }),
    stop: async () => {},
  }));
  assert.equal(await configure('frost'), 'frost');
  for (const retired of ['frost-voice', 'frost-mind']) {
    await assert.rejects(configure(retired), /Native Talk agent must be frost/);
  }
  const server = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /const routedAgentId = fastReply\?\.text \? 'fast-path' : 'frost'/);
  assert.doesNotMatch(server, /frost-voice|frost-mind/);
});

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

test('SIGINT and SIGTERM request interruption until handlers are removed', () => {
  const { EventEmitter } = require('node:events');
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const target = new EventEmitter();
    const interrupts = installInterruptHandlers(target);
    assert.doesNotThrow(interrupts.check);
    target.emit(signal);
    assert.throws(interrupts.check, { code: 'INTERRUPTED' });
    interrupts.dispose();
    assert.equal(target.listenerCount(signal), 0);
  }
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

test('fake capture survives microphone release without replay and preserves denied permission', async () => {
  const vm = require('node:vm');
  let calls = 0;
  let denied = true;
  let clones = 0;
  const source = { active: true, clone: () => ({ clone: ++clones }) };
  const video = {};
  const devices = { getUserMedia: async constraints => {
    calls++;
    if (constraints.video) return video;
    if (denied) throw new Error('denied');
    return source;
  } };
  vm.runInNewContext(`(${retainFakeCapture.toString()})()`, { navigator: { mediaDevices: devices } });
  await assert.rejects(devices.getUserMedia({ audio: true }), /denied/);
  denied = false;
  const [first, second] = await Promise.all([
    devices.getUserMedia({ audio: true }), devices.getUserMedia({ audio: true }),
  ]);
  assert.notEqual(first.clone, second.clone);
  assert.equal(calls, 2, 'successful acquisitions share the one fake device stream');
  assert.equal(await devices.getUserMedia({ video: true }), video);
  source.active = false;
  await assert.rejects(devices.getUserMedia({ audio: true }), /ended unexpectedly/);
  assert.equal(calls, 3, 'an ended fake stream must not silently restart');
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

test('terminal task snapshots and request timing remain task- and run-bound', () => {
  const ref = { taskId: 'c0b13130-1f91-4b89-a51a-11e23a2abcde', runId: 'b0b13130-1f91-4b89-a51a-11e23a2abcde' };
  const snapshot = { ...ref, status: 'completed', text: 'Task answer' };
  assert.deepEqual(taskResultEvidence(ref, [snapshot]), { status: 'observed', terminal: 'completed', text: 'Task answer' });
  assert.equal(taskResultEvidence(ref, [{ ...snapshot, taskId: 'other' }]).status, 'unavailable');
  assert.equal(taskResultEvidence(ref, [{ ...snapshot, requestedTaskId: ref.taskId, taskId: 'other' }]).status, 'invalid_evidence');
  assert.equal(taskResultEvidence(ref, [{ ...snapshot, runId: 'other' }]).status, 'invalid_evidence');
  assert.equal(taskResultEvidence(ref, [snapshot, { ...snapshot, text: 'Different answer' }]).status, 'conflicting_evidence');
  assert.equal(taskResultEvidence(ref, [{ ...snapshot, status: 'running' }]).terminal, null);
  assert.equal(taskResultEvidence(ref, [{ ...snapshot, status: 'failed' }]).text, null);
  const path = { taskId: ref.taskId, route: 'agent-task', status: 'completed', totalMs: 234 };
  assert.equal(requestPathTotal([path], ref, 'completed'), 234);
  assert.equal(requestPathTotal([path, path], ref, 'completed'), null);
  assert.equal(requestPathTotal([{ ...path, taskId: 'other' }], ref, 'completed'), null);
  assert.equal(requestPathTotal([path], ref, 'failed'), null);
  assert.equal(requestPathTotal([{ ...path, totalMs: -1 }], ref, 'completed'), null);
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

test('transcript completion diagnostics distinguish absent, empty, unique and ambiguous evidence', () => {
  const frame = { type: 'conversation.item.input_audio_transcription.completed', transcript: 'Hello' };
  const empty = { ...frame, transcript: '' };
  for (const [frames, count, nonempty, status, transcript] of [
    [[], 0, 0, 'missing', null],
    [[empty], 1, 0, 'missing', null],
    [[frame], 1, 1, 'unique', 'Hello'],
    [[frame, empty], 2, 1, 'unique', 'Hello'],
    [[frame, frame], 2, 2, 'ambiguous', null],
    [[frame, { ...frame, transcript: 'Different' }], 2, 2, 'ambiguous', null],
  ]) {
    const result = summarize({ frames });
    assert.equal(result.observedTranscriptCompletionCount, count);
    assert.equal(result.observedNonemptyTranscriptCount, nonempty);
    assert.equal(result.transcriptEvidenceStatus, status);
    assert.equal(result.transcript, transcript);
  }
  const secret = 'PRIVATE_TRANSCRIPT_SENTINEL';
  const ambiguous = summarize({ frames: [{ ...frame, transcript: secret }, { ...frame, transcript: secret }] });
  assert.doesNotMatch(JSON.stringify(ambiguous), /PRIVATE_TRANSCRIPT_SENTINEL/);
});

test('body collection has a deadline and drains work added while awaiting', async () => {
  const pending = new Set();
  let release;
  const first = new Promise(resolve => { release = resolve; });
  pending.add(first);
  first.then(() => {
    pending.delete(first);
    const second = new Promise(resolve => setTimeout(resolve, 5));
    pending.add(second);
    second.then(() => pending.delete(second));
  });
  setTimeout(release, 5);
  assert.equal(await drainBodies(pending, 1000), true);
  assert.equal(pending.size, 0);
  pending.add(new Promise(() => {}));
  assert.equal(await drainBodies(pending, 20), false);
});

test('final voice attribution includes late transcripts and task responses before context cleanup', async () => {
  const { EventEmitter } = require('node:events');
  const turnId = 'a0b13130-1f91-4b89-a51a-11e23a2abcde';
  const runId = 'b0b13130-1f91-4b89-a51a-11e23a2abcde';
  const taskId = 'c0b13130-1f91-4b89-a51a-11e23a2abcde';
  const taskBody = { task: { id: taskId, repository_context: { nativeAgent: { runId } } } };
  for (const scenario of ['late-render', 'late-transcript', 'late-empty', 'close-transcript', 'close-snapshot',
    'late-task', 'late-body-failure', 'late-request', 'failed-request', 'close-failure', 'wrong-turn',
    'missing-turn', 'unique']) {
    const page = new EventEmitter();
    const state = { paths: [{ surface: 'voice', request: 'Hello', route: 'direct-chat', status: 'completed' }],
      timings: [{ turn: turnId, event: 'transcript_ready', elapsedMs: 10 },
        { turn: turnId, event: 'first_audio_played', elapsedMs: 20 }],
      audio: [] };
    let releaseLate;
    let closed = false;
    const response = (pathname, body, data, existingRequest) => {
      const request = existingRequest || { method: () => 'POST', postDataJSON: () => body };
      page.emit('response', { url: () => `https://test.invalid${pathname}`, request: () => request,
        ok: () => true, json: () => data });
    };
    page.addInitScript = async () => {};
    page.goto = async () => page.emit('console', { text: () => '[Frost] Not arming at load permission "denied"' });
    page.waitForFunction = async () => {};
    page.evaluate = async () => state;
    page.waitForTimeout = async () => {};
    page.locator = selector => ({
      count: async () => 0,
      getAttribute: async () => 'true',
      allTextContents: async () => ['Unrelated progress'],
      click: async () => {
        response('/api/ai/transcribe', { source: 'frost',
          ...(scenario === 'missing-turn' ? {} : { turnId: scenario === 'wrong-turn'
            ? 'd0b13130-1f91-4b89-a51a-11e23a2abcde' : turnId }) }, Promise.resolve({ text: 'Hello' }));
        response('/api/frost/tasks', { objective: 'Hello', surface: 'voice', turnId }, Promise.resolve(taskBody));
        const read = { method: () => 'GET', url: () => `https://test.invalid/api/frost/tasks/${taskId}?terminal=true` };
        page.emit('request', read);
        page.emit('response', { url: read.url, request: () => read, ok: () => true,
          json: async () => ({ task: { id: taskId, status: 'completed', result_summary: 'Observed answer',
            repository_context: { nativeAgent: { runId } } } }) });
        await new Promise(resolve => setImmediate(resolve));
      },
    });
    const context = {
      grantPermissions: async () => {}, newPage: async () => page,
      request: { get: async () => {
        if (['late-render', 'late-transcript', 'late-empty', 'late-task', 'late-body-failure'].includes(scenario)) {
          const late = new Promise((resolve, reject) => {
            releaseLate = () => scenario === 'late-body-failure' ? reject(new Error('private'))
              : resolve(scenario === 'late-task' ? taskBody : { text: scenario === 'late-empty' ? '' : 'Another phrase' });
          });
          if (scenario === 'late-task') response('/api/frost/tasks', { objective: 'Hello', surface: 'voice', turnId }, late);
          else response('/api/ai/transcribe', { source: 'frost' }, late);
          setImmediate(releaseLate);
        }
        if (['late-request', 'failed-request'].includes(scenario)) {
          const req = { method: () => 'POST', url: () => 'https://test.invalid/api/ai/transcribe',
            postDataJSON: () => ({ source: 'frost' }) };
          page.emit('request', req);
          setImmediate(() => scenario === 'failed-request' ? page.emit('requestfailed', req)
            : response('/api/ai/transcribe', {}, Promise.resolve({ text: 'Another phrase' }), req));
        }
        return { ok: () => true, json: async () => ({ events: [{ task_id: taskId,
          event_type: 'task.template_answer', metadata: { reservedRunId: runId, answerSource: 'clock-fast-path' } }] }) };
      } },
      close: async () => {
        closed = true;
        if (scenario === 'close-transcript') {
          response('/api/ai/transcribe', { source: 'frost' }, Promise.resolve({ text: 'Another phrase' }));
        }
        if (scenario === 'close-snapshot') {
          const read = { method: () => 'GET', url: () => `https://test.invalid/api/frost/tasks/${taskId}?terminal=true` };
          page.emit('response', { url: read.url, request: () => read, ok: () => true,
            json: async () => ({ task: { id: taskId, status: 'completed', result_summary: 'Different answer',
              repository_context: { nativeAgent: { runId } } } }) });
        }
        if (scenario === 'close-failure') throw new Error('private');
      },
    };
    let result;
    try {
      result = await observe({ newContext: async () => context }, 'https://test.invalid', {}, 'voice', 'Hello');
      assert.notEqual(scenario, 'close-failure');
    } catch (error) {
      if (scenario !== 'close-failure') throw error;
      assert.equal(error.contextCloseFailed, true);
      result = error.observation;
    }
    assert.equal(closed, true, scenario);
    assert.equal(result.pass, null, scenario);
    const ambiguous = ['late-render', 'late-transcript', 'close-transcript', 'late-request'].includes(scenario);
    const incomplete = ['late-body-failure', 'failed-request', 'close-failure'].includes(scenario);
    assert.equal(result.observedTranscriptCompletionCount, ambiguous || scenario === 'late-empty' ? 2 : 1, scenario);
    assert.equal(result.observedNonemptyTranscriptCount, ambiguous ? 2 : 1, scenario);
    assert.equal(result.transcriptEvidenceStatus, incomplete ? 'incomplete' : ambiguous ? 'ambiguous' : 'unique', scenario);
    if (scenario === 'unique' || scenario === 'late-empty') {
      assert.equal(result.transcript, 'Hello');
      assert.equal(result.route, 'clock');
      assert.equal(result.terminal, 'completed');
      assert.equal(result.finalText, null);
      assert.equal(result.taskResultText, 'Observed answer');
      assert.equal(result.firstAudioMs, 10);
      assert.equal(result.correlation.taskId, taskId);
    } else if (scenario === 'close-snapshot') {
      assert.equal(result.taskResultStatus, 'conflicting_evidence');
      assert.equal(result.taskResultText, null);
      assert.equal(result.terminal, null);
      assert.equal(result.finalText, null);
    } else {
      assert.equal(result.transcript, ['late-render', 'late-transcript', 'close-transcript', 'late-request']
        .includes(scenario) ? null : 'Hello', scenario);
      for (const key of ['route', 'terminal', 'finalText', 'firstAudioMs', 'observedPath', 'correlation',
        'foregroundCap', 'firstTextDeltaFromDispatchMs', 'taskResultText', 'requestPathTotalMs']) assert.equal(result[key], null, `${scenario}: ${key}`);
      assert.equal(result.ttsHttp.status, 'unavailable', scenario);
      assert.equal(result.bodyReadFailures, scenario === 'late-body-failure' ? 1 : 0, scenario);
      assert.equal(result.evidenceRequestFailures, scenario === 'failed-request' ? 1 : 0, scenario);
    }
    assert.equal(result.evidenceIncomplete, false, scenario);
  }
});

test('typed native clock fast path reads its task result rather than unrelated rendered text', async () => {
  const { EventEmitter } = require('node:events');
  const taskId = 'c0b13130-1f91-4b89-a51a-11e23a2abcde';
  const runId = 'b0b13130-1f91-4b89-a51a-11e23a2abcde';
  for (const scenario of ['native', 'wrong-run', 'wrong-id', 'missing-snapshot',
    'request-failed', 'missing-native', 'direct-chat']) {
    const page = new EventEmitter();
    const state = { timings: [], audio: [], paths: [{ route: scenario === 'direct-chat' ? 'direct-chat' : 'agent-task',
      surface: 'text', request: 'What time is it?', status: 'completed', taskId, totalMs: 234 }] };
    page.addInitScript = async () => {};
    page.goto = async () => {};
    page.waitForFunction = async () => {};
    page.evaluate = async () => state;
    page.locator = () => ({
      count: async () => 0, fill: async () => {}, allTextContents: async () => ['Unrelated progress'],
      click: async () => {
        if (scenario === 'direct-chat') return;
        const request = { method: () => 'POST', url: () => 'https://test.invalid/api/frost/tasks',
          postDataJSON: () => ({ mode: 'native-agent', runtimeId: 'openclaw', experience: 'chat',
            surface: 'text', objective: 'What time is it?', turnId: 'a0b13130-1f91-4b89-a51a-11e23a2abcde' }) };
        page.emit('request', request);
        page.emit('response', { url: request.url, request: () => request, ok: () => true,
          json: async () => ({ task: { id: taskId, repository_context: scenario !== 'missing-native'
            ? { nativeAgent: { runId } } : {} } }) });
        if (scenario !== 'missing-snapshot') {
          const read = { method: () => 'GET', url: () => `https://test.invalid/api/frost/tasks/${taskId}?terminal=true` };
          page.emit('request', read);
          page.emit('response', { url: read.url, request: () => read, ok: () => scenario !== 'request-failed',
            json: async () => ({ task: { id: scenario === 'wrong-id' ? 'other' : taskId,
              status: 'completed', result_summary: 'It is noon.',
              repository_context: { nativeAgent: { runId: scenario === 'wrong-run' ? 'other' : runId } } } }) });
        }
      },
    });
    const context = { newPage: async () => page, close: async () => {},
      request: { get: async () => ({ ok: () => true, json: async () => ({ events: [{
          task_id: taskId, event_type: 'task.template_answer',
          metadata: { reservedRunId: runId, answerSource: 'clock-fast-path' },
        }] }) }) } };
    const result = await observe({ newContext: async () => context }, 'https://test.invalid', {}, 'typed', 'What time is it?');
    assert.equal(result.route, ['native', 'wrong-run', 'wrong-id', 'missing-snapshot'].includes(scenario) ? 'clock' : null, scenario);
    assert.equal(result.terminal, scenario === 'native' ? 'completed' : null, scenario);
    assert.equal(result.finalText, null, scenario);
    assert.equal(result.taskResultText, scenario === 'native' ? 'It is noon.' : null, scenario);
    assert.equal(result.requestPathTotalMs, scenario === 'native' ? 234 : null, scenario);
    assert.equal(result.observedPath, ['native', 'wrong-run', 'wrong-id', 'missing-snapshot'].includes(scenario) ? 'agent-task' : null, scenario);
    assert.doesNotMatch(JSON.stringify(result), /Unrelated progress/);
    assert.equal(result.pass, null, scenario);
    assert.equal(result.transcriptEvidenceStatus, 'not_applicable', scenario);
  }
});

test('response-body rejection is handled immediately even before a browser timeout', () => {
  const source = `
    const { EventEmitter } = require('node:events');
    const { observe } = require('./scripts/voice-acceptance/run.cjs');
    const page = new EventEmitter();
    page.addInitScript = async () => {};
    page.goto = async () => {
      page.emit('console', { text: () => '[Frost] Not arming at load permission "denied"' });
    };
    page.waitForFunction = async () => {};
    page.evaluate = async () => {};
    page.locator = selector => ({
      count: async () => 0,
      fill: async () => {},
      click: async () => {
        const request = { method: () => 'POST', postDataJSON: () => ({ objective: 'private', source: 'frost' }) };
        page.emit('response', { url: () => 'https://test.invalid' + (process.argv[1] === 'voice'
          ? '/api/ai/transcribe' : '/api/frost/tasks'),
          request: () => request, ok: () => true,
          json: () => new Promise((resolve, reject) => setImmediate(() => reject(new Error('page closed')))) });
        await new Promise(resolve => setTimeout(resolve, 30));
        const error = new Error('private selector details');
        error.name = 'TimeoutError';
        throw error;
      },
    });
    let closed = false;
    const context = { grantPermissions: async () => {}, newPage: async () => page, close: async () => { closed = true; } };
    observe({ newContext: async () => context }, 'https://test.invalid', {}, process.argv[1], 'private')
      .then(() => { throw new Error('expected failure'); }, error => {
        if (error.name !== 'TimeoutError' || error.observation.bodyReadFailures !== 1
            || error.observation.pass !== null || !closed
            || error.observation.transcriptEvidenceStatus !== (process.argv[1] === 'voice'
              ? 'incomplete' : 'not_applicable')) process.exitCode = 2;
      });
  `;
  for (const mode of ['voice', 'typed']) {
    const child = spawnSync(process.execPath, ['--unhandled-rejections=strict', '-e', source, mode], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
  }
});

test('failed and interrupted turns persist partial evidence and verified cleanup outcomes', async () => {
  const env = { ATHENA_VOICE_TEST_ORIGIN: 'https://test.invalid', ATHENA_VOICE_TEST_USER: 'test',
    ATHENA_VOICE_TEST_PASSWORD: 'private' };
  for (const scenario of ['timeout', 'interrupt', 'logout-failure', 'logout-post-failure', 'dispose-failure',
    'browser-close-failure', 'context-close-failure', 'later-turn']) {
    let report;
    let logoutCalls = 0;
    let disposed = false;
    const response = data => ({ ok: () => true, json: async () => data, status: () => 200,
      headers: () => ({ 'x-tts-provider': 'xtts' }), body: async () => wav([10]) });
    const api = {
      get: async route => response(route === '/api/csrf' ? { token: 'token' }
        : { authenticated: logoutCalls === 0 || scenario === 'logout-failure' }),
      post: async route => {
        if (route === '/api/logout') {
          logoutCalls++;
          if (scenario === 'logout-post-failure') throw new Error('private');
        }
        return response({ success: true });
      },
      storageState: async () => ({}),
      dispose: async () => { disposed = true; if (scenario === 'dispose-failure') throw new Error('private'); },
    };
    const runtime = {
      fs: { mkdir: async () => {}, mkdtemp: async () => 'private-directory',
        writeFile: async (name, value) => { if (name.endsWith('report.json')) report = JSON.parse(value); } },
      request: { newContext: async () => api },
      chromium: { launch: async () => ({ close: async () => {
        if (scenario === 'browser-close-failure') throw new Error('private');
      } }) },
      observe: async (browser, origin, state, mode, phrase, progress) => {
        progress('click-microphone');
        if (scenario === 'dispose-failure') return { pass: null, terminal: null };
        if (scenario === 'later-turn' && mode === 'voice') return { pass: null, terminal: 'completed' };
        const error = new Error('secret must not appear in report');
        if (scenario !== 'interrupt' && scenario !== 'later-turn') error.name = 'TimeoutError';
        else error.code = 'INTERRUPTED';
        if (scenario === 'context-close-failure') error.contextCloseFailed = true;
        error.observation = { transcript: 'observed phrase', pass: null, terminal: null, bodyReadFailures: 1 };
        throw error;
      },
    };
    const args = ['--case=1', '--variant=clean'];
    if (scenario !== 'later-turn') args.push('--mode=voice');
    await assert.rejects(main(args, env, runtime));
    assert.equal(logoutCalls, 1, scenario);
    assert.equal(disposed, true, scenario);
    assert.equal(report.logoutStatus, scenario.startsWith('logout-') ? 'unconfirmed' : 'confirmed', scenario);
    assert.equal(report.outcome, { timeout: 'failed', interrupt: 'interrupted',
      'logout-failure': 'logout_unconfirmed', 'logout-post-failure': 'logout_unconfirmed',
      'dispose-failure': 'cleanup_failed', 'browser-close-failure': 'failed', 'context-close-failure': 'failed',
      'later-turn': 'interrupted' }[scenario]);
    if (scenario === 'browser-close-failure') assert.deepEqual(report.cleanupFailures, ['browser_close']);
    if (scenario === 'context-close-failure') assert.deepEqual(report.cleanupFailures, ['context_close']);
    if (scenario !== 'dispose-failure') {
      const row = report.rows.at(-1);
      assert.equal(row.browserStep, 'click-microphone');
      assert.equal(row.transcript, 'observed phrase');
      assert.equal(row.pass, null);
      assert.equal(row.terminal, null);
      if (scenario === 'later-turn') {
        assert.equal(report.rows.length, 2);
        assert.equal(report.rows[0].terminal, 'completed');
      }
    }
    assert.doesNotMatch(JSON.stringify(report), /secret must not appear/);
  }
});
