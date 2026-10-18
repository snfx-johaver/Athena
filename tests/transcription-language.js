'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { transcriptionLanguage } = require('../lib/transcriptionLanguage');

for (const value of [undefined, null, '', 'auto']) assert.equal(transcriptionLanguage(value), null);
for (const value of ['en', 'nl', 'de', 'eng']) assert.equal(transcriptionLanguage(value), value);
for (const value of ['english', 'EN', 'nl&task=translate', {}, 42]) {
  assert.throws(() => transcriptionLanguage(value), /Transcription language/);
}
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

async function requestBatch(source, route, language, filtered = false) {
  let handler;
  let upstream;
  let response;
  const audio = Buffer.from('offline-audio-fixture');
  vm.runInNewContext(source, {
    app: { post(_path, _limiter, _auth, fn) { handler = fn; } },
    transcribeLimiter: null, requireAuth: null,
    transcriptionLanguage, assessTranscription, sanitiseAcoustics, sanitiseTurnSource,
    getSttRoute: () => route,
    getSttBase: () => 'http://offline.invalid',
    getLocalAIKey: () => '',
    getOpenAIKey: () => '',
    Buffer,
    console: { log() {}, warn() {}, error() {} },
    logger: { info() {} },
    fetch: async (_url, options) => {
      upstream = options;
      return { ok: true, json: async () => filtered
        ? { text: '', segments: [] }
        : { text: 'Quiet multilingual speech.', segments: [
          { no_speech_prob: 0.01, avg_logprob: -0.2 },
        ] } };
    },
  });
  const res = {
    status(code) { throw new Error('Unexpected HTTP ' + code); },
    json(value) { response = value; },
  };
  await handler({ body: { audio: audio.toString('base64'), language, source: 'frost-voice' } }, res);
  assert.ok(upstream, 'actual handler must reach mock upstream');
  assert.ok(upstream.body.includes(audio), 'audio bytes must remain unchanged');
  assert.match(upstream.body.toString(), /name="response_format"\r\n\r\nverbose_json\r\n/);
  assert.doesNotMatch(upstream.body.toString(), /name="(?:prompt|prefix|hotwords|task)"/);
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
}

(async () => {
  await checkBatchVad(handlerSource);
  const mutation = handlerSource.replace('name="vad_filter"', 'name="disabled_vad_filter"');
  assert.notEqual(mutation, handlerSource, 'mutation must alter the actual field');
  await assert.rejects(checkBatchVad(mutation), /local batch must explicitly enable VAD/);
  console.log('Batch STT: actual local multipart VAD, cloud isolation, language/audio preservation, empty result and must-fail control passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
