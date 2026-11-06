'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { transcriptionLanguage, allowedTranscriptionLanguages, supportedTranscriptionLanguage } = require('../lib/transcriptionLanguage');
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
assert.equal((read('public/js/frost/VoiceController.js').match(/WHISPER_LANGUAGE \|\| 'auto'/g) || []).length, 2);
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
const routeStart = server.indexOf("app.post('/api/ai/transcribe',");
const routeEnd = server.indexOf('// Wake word telemetry', routeStart);
assert.ok(routeStart >= 0 && routeEnd > routeStart, 'actual batch handler must be found');
const handlerSource = server.slice(routeStart, routeEnd);

async function requestBatch(source, route, language, filtered = false, failure = null,
  detectedLanguage = undefined, allowedLanguages = []) {
  let handler;
  let upstream;
  let response;
  const requestId = 'b4e8a955-a6d3-4df7-ae1a-d2fcbdb87ad3';
  const headers = {};
  const rows = [];
  let status = 200;
  const audio = Buffer.from('offline-audio-fixture');
  vm.runInNewContext(source, {
    app: { post(_path, _limiter, _auth, fn) { handler = fn; } },
    transcribeLimiter: null, requireAuth: null,
    transcriptionLanguage, allowedTranscriptionLanguages, supportedTranscriptionLanguage,
    assessTranscription, sanitiseAcoustics, sanitiseTurnSource,
    readJSON: () => ({ integrations: { sttAllowedLanguages: allowedLanguages } }),
    getSttRoute: () => route,
    getSttBase: () => 'http://offline.invalid',
    getLocalAIKey: () => '',
    getOpenAIKey: () => 'offline-fixture-key',
    Buffer,
    console: { log() {}, warn() {}, error() {} },
    logger: { info(category, event, row) { rows.push({ category, event, row }); } },
    fetch: async (_url, options) => {
      upstream = options;
      if (failure === 'network') throw new Error('offline connection failure');
      return { ok: failure !== 'upstream', status: 500, json: async () => filtered
        ? { text: '', segments: [] }
        : { text: 'Quiet multilingual speech.', language: detectedLanguage, segments: [
          { no_speech_prob: 0.01, avg_logprob: -0.2 },
        ] } };
    },
  });
  const res = {
    setHeader(name, value) { headers[name] = value; },
    status(code) { status = code; return this; },
    json(value) { response = value; },
  };
  await handler({
    id: requestId,
    headers: { 'x-snfx-stt-request-id': 'INVALID\r\nINJECTED' },
    body: { audio: audio.toString('base64'), language, source: 'frost-voice' },
  }, res);
  assert.ok(upstream, 'actual handler must reach mock upstream');
  assert.ok(upstream.body.includes(audio), 'audio bytes must remain unchanged');
  assert.match(upstream.body.toString(), /name="response_format"\r\n\r\nverbose_json\r\n/);
  assert.doesNotMatch(upstream.body.toString(), /name="(?:prompt|prefix|hotwords|task)"/);
  assert.equal(upstream.headers['X-SNFX-STT-Request-ID'], requestId, 'forward only middleware-owned ID');
  assert.equal(headers['X-SNFX-STT-Request-ID'], requestId);
  assert.equal(response.requestId, requestId);
  assert.equal(status, failure ? 502 : 200);
  assert.equal(rows.length, 1, 'one terminal correlation row');
  assert.equal(rows[0].row.requestId, requestId);
  if (failure) {
    assert.equal(rows[0].event, 'whisper-request');
    assert.deepEqual(Object.keys(rows[0].row).sort(), ['outcome', 'requestId', 'status']);
    assert.equal(rows[0].row.outcome, 'error');
    assert.equal(response.text, undefined);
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
  const silence = await requestBatch(source, 'local', 'auto', true);
  assert.equal(silence.response.text, '');
  assert.equal(silence.response.filtered, 'empty');
  await requestBatch(source, 'local', 'auto', false, 'upstream');
  await requestBatch(source, 'local', 'auto', false, 'network');
}

(async () => {
  await checkBatchVad(handlerSource);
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
