'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { transcriptionLanguage, allowedTranscriptionLanguages, supportedTranscriptionLanguage, detectedSpeechLanguage } = require('../lib/transcriptionLanguage');
const { parseTranscript } = require('../lib/openclawRealtime');

for (const value of [undefined, null, '', 'auto']) assert.equal(transcriptionLanguage(value), null);
for (const value of ['en', 'nl', 'de', 'eng']) assert.equal(transcriptionLanguage(value), value);
for (const value of ['english', 'EN', 'nl&task=translate', {}, 42]) {
  assert.throws(() => transcriptionLanguage(value), /Transcription language/);
}
assert.deepEqual(allowedTranscriptionLanguages(undefined), []);
assert.deepEqual(allowedTranscriptionLanguages(['en', 'nl', 'en']), ['en', 'nl']);
for (const value of [null, 'en,nl', ['auto'], ['EN'], Array(21).fill('en')]) {
  assert.throws(() => allowedTranscriptionLanguages(value));
}
for (const language of ['en', 'English', 'nl', 'Dutch']) {
  assert.equal(supportedTranscriptionLanguage({ language }, ['en', 'nl']), true);
  assert.equal(parseTranscript(JSON.stringify({ text: 'Actual speech.', language }), ['en', 'nl']), 'Actual speech.');
}
for (const language of ['uk', 'Ukrainian', 'Russian', '', undefined]) {
  assert.equal(supportedTranscriptionLanguage({ language }, ['en', 'nl']), false);
  assert.throws(() => parseTranscript(JSON.stringify({ text: 'Unwanted transcript.', language }), ['en', 'nl']), /language/);
}
assert.equal(supportedTranscriptionLanguage({ language: 'German' }, ['de']), true);
assert.equal(supportedTranscriptionLanguage({}), true, 'generic default must remain unrestricted');
assert.throws(() => parseTranscript('Unverified raw transcript', ['en', 'nl']), /language/);
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
assert.match(read('public/js/frost/config.js'), /WHISPER_LANGUAGE:\s*'auto'/);
assert.equal((read('public/js/frost/VoiceController.js').match(/WHISPER_LANGUAGE \|\| 'auto'/g) || []).length, 3,
  'dictation configuration, voice streaming and batch transcription retain automatic language detection');
assert.match(read('public/js/app.js'), /audio: base64, language: 'auto', source: 'chat-mic'/);
assert.match(read('public/js/frost/PreListener.js'), /language: 'en'/);
const server = read('server.js');
assert.match(server, /lang = transcriptionLanguage\(language\)/);
assert.match(server, /\.\.\.\(lang \? \[/);
assert.equal((server.match(/transcriptionLanguage\(url\.searchParams\.get\('language'\)\)/g) || []).length, 2);
assert.equal((server.match(/\(language \? `&language=\$\{encodeURIComponent\(language\)\}` : ''\)/g) || []).length, 2);
console.log('Transcription language: automatic speech detection, explicit overrides, invalid-input rejection and all caller wiring passed');

const vm = require('node:vm');
const { assessTranscription } = require('../lib/speechEvidence');
const { sanitiseAcoustics, sanitiseTurnSource } = require('../lib/turnAcoustics');
const { bindClientAbandonment } = require('../lib/clientAbandonment');
const { createVoiceTurnDedup, validVoiceTurnId } = require('../lib/voiceTurnDedup');
const { EventEmitter } = require('node:events');
const sttTimeout = Number(server.match(/^const STT_TIMEOUT_MS = (\d+);/m)?.[1]);
assert.ok(sttTimeout > 0 && sttTimeout <= 30000, 'STT upstream has a finite request/body budget');
const routeStart = server.indexOf("app.post('/api/ai/transcribe',");
const routeEnd = server.indexOf('// Wake word telemetry', routeStart);
assert.ok(routeStart >= 0 && routeEnd > routeStart, 'actual batch handler must be found');
const handlerSource = server.slice(routeStart, routeEnd);

async function requestBatch(source, route, language, filtered = false, failure = null,
  detectedLanguage = undefined, allowedLanguages = [], options = {}) {
  let handler;
  let upstream;
  let response;
  const requestId = 'b4e8a955-a6d3-4df7-ae1a-d2fcbdb87ad3';
  const headers = {};
  const rows = [];
  let status = 200;
  const audio = Buffer.from('offline-audio-fixture');
  const deadline = new AbortController();
  const req = Object.assign(new EventEmitter(), {
    id: requestId,
    sessionID: options.sessionId || 'test-session',
    headers: { 'x-snfx-stt-request-id': 'INVALID\r\nINJECTED' },
    body: { audio: audio.toString('base64'), language, source: 'frost',
      ...(Object.hasOwn(options, 'turnId') ? { turnId: options.turnId } : {}),
      ...(Object.hasOwn(options, 'model') ? { model: options.model } : {}) },
  });
  const res = Object.assign(new EventEmitter(), {
    setHeader(name, value) { headers[name] = value; },
    status(code) { status = code; return this; },
    json(value) { response = value; this.writableEnded = true; },
  });
  vm.runInNewContext(source, {
    app: { post(_path, _limiter, _auth, fn) { handler = fn; } },
    transcribeLimiter: null, requireAuth: null,
    transcriptionLanguage, allowedTranscriptionLanguages, supportedTranscriptionLanguage, detectedSpeechLanguage,
    assessTranscription, sanitiseAcoustics, sanitiseTurnSource,
    voiceTurnDedup: options.guard || createVoiceTurnDedup(), validVoiceTurnId,
    Date: { now: () => options.startedAt ?? Date.now() },
    elevenlabsSpeech: require('../lib/elevenlabsSpeech'),
    azureSpeech: require('../lib/azureSpeech'),
    readJSON: () => ({ integrations: {
      sttAllowedLanguages: allowedLanguages, localaiWhisperModel: options.configuredModel,
    } }),
    getSttRoute: () => route,
    getSttBase: () => 'http://offline.invalid',
    getLocalAIKey: () => '',
    getOpenAIKey: () => 'offline-fixture-key',
    Buffer,
    AbortController, STT_TIMEOUT_MS: sttTimeout, bindClientAbandonment,
    AbortSignal: { any: AbortSignal.any, timeout(ms) {
      assert.equal(ms, sttTimeout);
      return deadline.signal;
    } },
    console: { log() {}, warn() {}, error() {} },
    logger: {
      withoutVoiceText: require('../lib/logger').withoutVoiceText,
      info(category, event, row) { rows.push({ category, event, row }); },
      error(category, event, row) { rows.push({ category, event, row }); },
    },
    fetch: async (_url, fetchOptions) => {
      upstream = fetchOptions;
      if (failure === 'network') throw new Error('offline connection failure');
      if (failure === 'request-timeout') {
        deadline.abort(new DOMException('Deadline expired', 'TimeoutError'));
        fetchOptions.signal.throwIfAborted();
      }
      return { ok: failure !== 'upstream', status: 500, json: async () => {
        if (options.wait) await options.wait;
        if (failure === 'body-timeout') deadline.abort(new DOMException('Deadline expired', 'TimeoutError'));
        if (failure === 'abandoned') res.emit('close');
        fetchOptions.signal.throwIfAborted();
        if (failure === 'malformed') throw new SyntaxError('not JSON');
        if (failure === 'invalid') return {};
        return filtered ? { text: '', segments: [] }
          : { text: options.text || 'Quiet multilingual speech.', language: detectedLanguage, segments: [
          { no_speech_prob: 0.01, avg_logprob: -0.2 },
        ] };
      } };
    },
  });
  await handler(req, res);
  if (options.invalidTurn) {
    assert.equal(status, 400);
    assert.equal(response.error, 'Invalid voice turn ID');
    assert.equal(upstream, undefined, 'invalid turn IDs must not reach STT');
    return { response };
  }
  assert.equal(req.listenerCount('aborted'), 0, 'request-abandonment listener must be released');
  assert.equal(res.listenerCount('close'), 0, 'response-abandonment listener must be released');
  assert.ok(upstream, 'actual handler must reach mock upstream');
  assert.ok(upstream.body.includes(audio), 'audio bytes must remain unchanged');
  assert.match(upstream.body.toString(), /name="response_format"\r\n\r\nverbose_json\r\n/);
  assert.doesNotMatch(upstream.body.toString(), /name="(?:prompt|prefix|hotwords|task)"/);
  assert.equal(upstream.headers['X-SNFX-STT-Request-ID'], requestId, 'forward only middleware-owned ID');
  assert.equal(headers['X-SNFX-STT-Request-ID'], requestId);
  if (options.guardFailure) {
    assert.equal(status, 503);
    assert.equal(response.error, 'Voice duplicate guard unavailable');
    assert.equal(response.text, undefined);
    assert.equal(rows[0].event, 'transcription-duplicate-guard');
    return { response };
  }
  if (failure === 'abandoned') {
    assert.equal(response, undefined, 'never write to a departed caller');
    assert.equal(upstream.signal.aborted, true, 'abandonment must cancel upstream body processing');
  } else {
    assert.equal(response.requestId, requestId);
    assert.equal(status, failure?.endsWith('timeout') ? 504 : failure ? 502 : 200);
  }
  assert.equal(rows.length, 1, 'one terminal correlation row');
  assert.equal(rows[0].row.requestId, requestId);
  if (failure) {
    assert.equal(rows[0].event, 'whisper-request');
    const reason = failure === 'abandoned' ? 'client_gone' : failure.endsWith('timeout') ? 'timeout'
      : ['malformed', 'invalid'].includes(failure) ? 'invalid_response'
        : failure === 'upstream' ? 'upstream_error' : 'transport_error';
    assert.equal(rows[0].row.reason, reason);
    assert.equal(rows[0].row.status, failure === 'abandoned' ? 499 : status);
    assert.equal(rows[0].row.outcome, 'error');
    if (response) {
      assert.equal(response.reason, reason);
      assert.equal(response.text, undefined);
    }
  } else {
    assert.equal(rows[0].event, 'whisper-turn');
  }
  return { body: upstream.body.toString(), response };
}

async function checkBatchVad(source) {
  for (const language of ['auto', 'en', 'nl', 'pt']) {
    const local = await requestBatch(source, 'local', language);
    assert.match(local.body, /name="vad_filter"\r\n\r\ntrue\r\n/, 'local batch must explicitly enable VAD');
    assert.equal((local.body.match(/name="vad_filter"/g) || []).length, 1);
    if (language === 'auto') assert.doesNotMatch(local.body, /name="language"/);
    else assert.ok(local.body.includes('name="language"\r\n\r\n' + language + '\r\n'));
    assert.equal(local.response.text, 'Quiet multilingual speech.');
  }
  const cloud = await requestBatch(source, 'openai', 'auto');
  assert.doesNotMatch(cloud.body, /name="vad_filter"/, 'OpenAI must not receive the local-only field');
  assert.equal(cloud.response.text, 'Quiet multilingual speech.');
  const configured = await requestBatch(source, 'local', 'auto', false, null, 'en', [],
    { configuredModel: 'configured-model' });
  assert.ok(configured.body.includes('name="model"\r\n\r\nconfigured-model\r\n'));
  const explicit = await requestBatch(source, 'local', 'auto', false, null, 'en', [],
    { configuredModel: 'configured-model', model: 'requested-model' });
  assert.ok(explicit.body.includes('name="model"\r\n\r\nrequested-model\r\n'));
  const defaultModel = await requestBatch(source, 'local', 'auto');
  assert.ok(defaultModel.body.includes('name="model"\r\n\r\nSystran/faster-whisper-large-v3\r\n'));
  const silence = await requestBatch(source, 'local', 'auto', true);
  assert.equal(silence.response.text, '');
  assert.equal(silence.response.filtered, 'empty');
  await requestBatch(source, 'local', 'auto', false, 'upstream');
  await requestBatch(source, 'local', 'auto', false, 'network');
}

(async () => {
  await checkBatchVad(handlerSource);
  const turnId = 'a0b13130-1f91-4b89-a51a-11e23a2abcde';
  const otherTurnId = 'b0b13130-1f91-4b89-a51a-11e23a2abcde';
  let now = 10000;
  const guard = createVoiceTurnDedup({ now: () => now });
  await requestBatch(handlerSource, 'local', 'en', false, null, 'en', [],
    { turnId: 'not-a-uuid', invalidTurn: true });
  await requestBatch(handlerSource, 'local', 'en', false, null, 'en', [], {
    turnId, guard: { check() { throw new Error('test guard failure'); } }, guardFailure: true,
  });
  const batch = options => requestBatch(handlerSource, 'local', 'en', false, null, 'en', [],
    { guard, turnId, startedAt: now, ...options });
  const first = await batch({ text: 'one two three four five' });
  assert.equal(first.response.filtered, null);
  now += 4000;
  const duplicate = await batch({ text: 'one two three four six' });
  assert.equal(duplicate.response.filtered, 'duplicate-turn', '80% overlap at 4 seconds is dropped');
  assert.equal(duplicate.response.text, '');
  assert.equal((await batch({ turnId: otherTurnId, text: 'one two three four five' })).response.filtered, null,
    'a deliberate repeated turn with a fresh ID remains accepted');
  assert.equal((await batch({ sessionId: 'other-session', text: 'one two three four five' })).response.filtered, null,
    'another session must not share the duplicate guard');
  assert.equal((await batch({ text: 'one two three six seven' })).response.filtered, null,
    'less than 80% overlap must remain accepted');
  now++;
  assert.equal((await batch({ text: 'one two three four five' })).response.filtered, null,
    'a matching transcript after four seconds is accepted');
  let releaseFirst;
  const wait = new Promise(resolve => { releaseFirst = resolve; });
  const concurrentId = 'c0b13130-1f91-4b89-a51a-11e23a2abcde';
  const slow = batch({ turnId: concurrentId, wait, text: 'concurrent first phrase' });
  const fast = await batch({ turnId: concurrentId, text: 'concurrent first phrase' });
  releaseFirst();
  assert.equal(fast.response.filtered, null);
  assert.equal((await slow).response.filtered, 'duplicate-turn',
    'out-of-order upstream completions still deliver only one transcript');
  for (const failure of ['request-timeout', 'body-timeout', 'abandoned', 'malformed', 'invalid']) {
    await requestBatch(handlerSource, 'local', 'auto', false, failure);
  }
  const app = read('public/js/app.js');
  const micStart = app.indexOf("                fetch('/api/ai/transcribe', {");
  const micEnd = app.indexOf('\n              };', micStart);
  assert.ok(micStart > 0 && micEnd > micStart);
  async function panelMic(status, dispatchThrows = false) {
    const messages = [], activity = [];
    let sent = 0, parsed = 0;
    await vm.runInNewContext(app.slice(micStart, micEnd), {
      window: {}, base64: 'offline', transcribeStarted: 0, performance: { now: () => 1 },
      console: { error() {} }, inputEl: { value: '' },
      fetch: async () => ({ ok: status === 200, status, json: async () => {
        parsed++;
        return { text: 'A real transcript.' };
      } }),
      recordActivity: (...args) => activity.push(args),
      appendMessage: (...args) => messages.push(args),
      sendMessage: () => { sent++; if (dispatchThrows) throw new Error('Chat dispatch failed'); },
    });
    return { messages, activity, sent, parsed };
  }
  const panelFailure = await panelMic(502);
  assert.equal(panelFailure.sent, 0, 'panel must not send a failed transcription to the model');
  assert.equal(panelFailure.parsed, 0, 'HTTP errors must not masquerade as an empty successful transcript');
  assert.deepEqual(panelFailure.messages, [['assistant', 'Transcription failed (HTTP 502).']]);
  assert.equal((await panelMic(200)).sent, 1);
  const dispatchFailure = await panelMic(200, true);
  assert.deepEqual(dispatchFailure.messages, [['assistant', 'Voice response failed. Please try again.']],
    'post-transcription dispatch errors must remain visible without being relabelled STT failures');
  assert.equal(dispatchFailure.activity.filter(row => row[0] === 'transcribe' && row[4] === false).length, 0);
  for (const detected of ['English', 'Dutch']) {
    const kept = await requestBatch(handlerSource, 'local', 'auto', false, null, detected, ['en', 'nl']);
    assert.equal(kept.response.text, 'Quiet multilingual speech.');
  }
  for (const detected of ['Ukrainian', 'Russian', undefined]) {
    const dropped = await requestBatch(handlerSource, 'local', 'auto', false, null, detected, ['en', 'nl']);
    assert.equal(dropped.response.text, '', 'even confident speech must respect the configured language list');
    assert.equal(dropped.response.filtered, detected ? 'unsupported-language' : 'unverified-language');
  }
  const unrestricted = handlerSource.replace('!supportedTranscriptionLanguage(data, allowedLanguages)', 'false');
  assert.notEqual(unrestricted, handlerSource);
  const leaked = await requestBatch(unrestricted, 'local', 'auto', false, null, 'Ukrainian', ['en', 'nl']);
  assert.notEqual(leaked.response.text, '', 'mutation must expose the unwanted transcript');
  const mutation = handlerSource.replace('name="vad_filter"', 'name="disabled_vad_filter"');
  assert.notEqual(mutation, handlerSource, 'mutation must alter the actual field');
  await assert.rejects(checkBatchVad(mutation), /local batch must explicitly enable VAD/);
  const uncorrelated = handlerSource.replace("'X-SNFX-STT-Request-ID': requestId,", '');
  assert.notEqual(uncorrelated, handlerSource);
  await assert.rejects(checkBatchVad(uncorrelated), /forward only middleware-owned ID/);
  console.log('Batch STT: actual local multipart VAD, cloud isolation, language/audio preservation, empty result and must-fail control passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
