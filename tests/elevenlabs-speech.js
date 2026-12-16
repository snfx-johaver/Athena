'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const speech = require('../lib/elevenlabsSpeech');
const azure = require('../lib/azureSpeech');
const { resolveEffectiveTtsRoute, resolveEffectiveSttRoute, speechLatencyMetadata } = require('../lib/ttsProvider');
const { bindClientAbandonment } = require('../lib/clientAbandonment');
const {
  transcriptionLanguage, allowedTranscriptionLanguages, supportedTranscriptionLanguage,
  detectedSpeechLanguage, ttsLanguage,
} = require('../lib/transcriptionLanguage');
const { assessTranscription } = require('../lib/speechEvidence');
const { sanitiseAcoustics, sanitiseTurnSource } = require('../lib/turnAcoustics');
const root = path.resolve(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const config = speech.configuration({ elevenlabsApiKey: 'offline-key', elevenlabsVoiceId: 'offline-voice' }, {});
const words = [
  { type: 'word', text: 'Hello', start: 0, end: 0.4, logprob: -0.1 },
  { type: 'spacing', text: ' ' },
  { type: 'word', text: 'world!', start: 0.5, end: 1, logprob: -0.2 },
];
const transcript = { text: 'Hello world!', words, language_code: 'eng', language_probability: 0.98 };
const mp3 = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0]);
const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });

function route(method, url, additions = {}) {
  const start = server.indexOf(`app.${method}('${url}',`);
  const end = server.indexOf('\n});', start);
  assert.ok(start > 0 && end > start, 'Execute a nonempty shipped route');
  let handler;
  vm.runInNewContext(server.slice(start, end + 4), {
    app: { [method]: (...args) => { handler = args.at(-1); } },
    requireAuth() {}, verifyCsrf() {}, aiLimiter() {}, transcribeLimiter() {},
    Buffer, AbortController, AbortSignal, performance, speechLatencyMetadata, process: { env: {} },
    elevenlabsSpeech: speech, azureSpeech: azure, bindClientAbandonment,
    STT_TIMEOUT_MS: 30000, transcriptionLanguage, allowedTranscriptionLanguages, supportedTranscriptionLanguage,
    detectedSpeechLanguage, ttsLanguage,
    assessTranscription, sanitiseAcoustics, sanitiseTurnSource,
    previewText: text => text, logger: { info() {}, withoutVoiceText: require('../lib/logger').withoutVoiceText },
    console: { log() {}, error() {}, warn() {} },
    readJSON: () => ({ integrations: { elevenlabsApiKey: config.apiKey, elevenlabsVoiceId: config.voiceId } }),
    getTtsRoute: () => 'elevenlabs', getSttRoute: () => 'elevenlabs',
    ...additions,
  });
  assert.equal(typeof handler, 'function');
  return handler;
}

async function invoke(handler, body, onRequest) {
  const req = Object.assign(new EventEmitter(), { body, id: 'offline-request', query: {} });
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200, headers: {}, payload: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(key, value) { this.headers[key] = value; },
    json(value) { this.payload = value; this.writableEnded = true; return this; },
    send(value) { this.payload = value; this.writableEnded = true; return this; },
  });
  onRequest?.(req, res);
  await handler(req, res);
  assert.equal(req.listenerCount('aborted'), 0, 'Request cancellation listeners are released');
  assert.equal(res.listenerCount('close'), 0, 'Response cancellation listeners are released');
  return res;
}

async function main() {
  const limiter = /const aiLimiter = rateLimit\(\{[\s\S]*?\n\}\);/.exec(server);
  const registration = /app\.post\('\/api\/admin\/integrations\/test-elevenlabs',[\s\S]*?\n\}\);/.exec(server);
  assert.ok(limiter && registration, 'Shipped limiter and ElevenLabs registration must exist');
  const bootstrap = [limiter, registration].sort((a, b) => a.index - b.index).map(match => match[0]).join('\n');
  let registered = false;
  vm.runInNewContext(bootstrap, {
    rateLimit: () => function limiterMiddleware() {},
    requireAuth() {}, verifyCsrf() {},
    app: { post(url, ...handlers) {
      assert.equal(url, '/api/admin/integrations/test-elevenlabs');
      assert.ok(handlers.every(handler => typeof handler === 'function'));
      registered = true;
    } },
  });
  assert.ok(registered, 'ElevenLabs route registers during server startup without a temporal-dead-zone error');
  const current = { cloudProvider: 'openclaw', ttsProvider: 'coqui', sttProvider: 'local' };
  const configured = { ...current, ...speech.settingsPatch({
    elevenlabsApiKey: 'offline-key', elevenlabsVoiceId: 'offline-voice',
    elevenlabsTtsModel: '', elevenlabsSttModel: 'scribe_v2',
  }) };
  assert.equal(configured.ttsProvider, current.ttsProvider);
  assert.equal(configured.sttProvider, current.sttProvider);
  assert.equal(configured.cloudProvider, current.cloudProvider);
  assert.equal(resolveEffectiveTtsRoute(undefined, 'openai'), 'coqui');
  assert.equal(resolveEffectiveSttRoute(undefined, 'openai'), 'local');
  assert.equal(resolveEffectiveTtsRoute('elevenlabs', 'openclaw'), 'elevenlabs');
  assert.equal(resolveEffectiveSttRoute('elevenlabs', 'openclaw'), 'elevenlabs');
  assert.deepEqual(speech.settingsPatch({ elevenlabsApiKey: '' }), {});
  assert.deepEqual(speech.settingsPatch({ elevenlabsApiKey: '••••' }), {});
  assert.equal(speech.configuration({ elevenlabsApiKeyCleared: true }, { ELEVENLABS_API_KEY: 'offline-env' }).apiKey, '');
  for (const body of [null, [], { elevenlabsVoiceId: '../voice' }, { elevenlabsApiKey: 'key\nheader' },
    { elevenlabsSttModel: 'unsupported' }, { elevenlabsApiKeyCleared: 'yes' }]) {
    assert.throws(() => speech.settingsPatch(body), speech.ElevenLabsError);
  }
  let calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return new Response(mp3, { headers: { 'Content-Type': 'audio/mpeg' } });
  };
  assert.deepEqual(await speech.synthesize(config, 'Hello world!', 1, { fetchImpl }), mp3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.elevenlabs.io/v1/text-to-speech/offline-voice?output_format=mp3_44100_128');
  assert.equal(calls[0].options.headers['xi-api-key'], 'offline-key');
  assert.equal(calls[0].options.redirect, 'error');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    text: 'Hello world!', model_id: 'eleven_multilingual_v2', voice_settings: { speed: 1 },
  });
  await assert.rejects(speech.synthesize({ ...config, voiceId: '' }, 'Hello', 1, { fetchImpl }), /voice ID/);
  await assert.rejects(speech.synthesize(config, 'Hello', 2, { fetchImpl }), /speed/);
  assert.equal(calls.length, 1, 'Invalid voice and speed reach no upstream');
  await assert.rejects(speech.synthesize(config, 'Hello', 1, { fetchImpl: async () => json({ text: 'not audio' }) }), /MP3/);
  await assert.rejects(speech.synthesize(config, 'Hello', 1, {
    fetchImpl: async () => new Response(Buffer.alloc(16 * 1024 * 1024 + 1), { headers: { 'Content-Type': 'audio/mpeg' } }),
  }), /size limit/);
  await assert.rejects(speech.synthesize(config, 'Hello', 1, {
    fetchImpl: async () => new Response('private-upstream-detail', { status: 401 }),
  }), error => error.code === 'upstream_error' && !error.message.includes('private-upstream-detail'));
  await assert.rejects(speech.synthesize(config, 'Hello', 1, {
    fetchImpl: async () => { throw new Error('offline-key private transport detail'); },
  }), error => error.code === 'transport_error' && !error.message.includes('offline-key'));

  const normalized = await speech.transcribe(config, Buffer.from('offline audio'), 'en', {
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://api.elevenlabs.io/v1/speech-to-text');
      assert.equal(options.headers['xi-api-key'], 'offline-key');
      assert.equal(options.headers['Content-Type'], undefined, 'FormData owns its multipart boundary');
      assert.equal(options.body.get('model_id'), 'scribe_v2');
      assert.equal(options.body.get('language_code'), 'en');
      assert.equal(options.body.get('webhook'), 'false');
      assert.equal(options.body.get('diarize'), 'false');
      assert.deepEqual(Buffer.from(await options.body.get('file').arrayBuffer()), Buffer.from('offline audio'));
      return json(transcript);
    },
  });
  assert.equal(normalized.text, 'Hello world!');
  assert.equal(normalized.verdict.reason, 'provider-words');
  assert.equal(supportedTranscriptionLanguage(normalized, ['en']), true);
  assert.equal(supportedTranscriptionLanguage(normalized, ['nl']), false);
  assert.equal(normalized.verdict.evidence.no_speech_prob, undefined, 'Never manufacture Whisper acoustic evidence');
  assert.equal(speech.normalizeTranscript({ ...transcript, text: '', words: [] }).verdict.keep, false);
  assert.equal(speech.normalizeTranscript({ ...transcript, text: '(laughing)',
    words: [{ type: 'audio_event', text: '(laughing)' }] }).text, '');
  assert.throws(() => speech.normalizeTranscript({ ...transcript, words: [] }), /word evidence/);
  assert.throws(() => speech.normalizeTranscript({ ...transcript, language_probability: 2 }), /invalid transcript/);
  await assert.rejects(speech.transcribe(config, Buffer.from('audio'), null, {
    fetchImpl: async () => new Response('<html>login</html>', { headers: { 'Content-Type': 'text/html' } }),
  }), /content type/);

  const deadlineHold = setTimeout(() => {}, 200);
  try {
    await assert.rejects(speech.synthesize(config, 'Hello', 1, {
      timeoutMs: 15,
      fetchImpl: async (_url, options) => new Response(new ReadableStream({
        start(controller) {
          options.signal.addEventListener('abort', () => controller.error(options.signal.reason), { once: true });
        },
      }), { headers: { 'Content-Type': 'audio/mpeg' } }),
    }), error => error.code === 'timeout' && error.status === 504);
  } finally { clearTimeout(deadlineHold); }
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(speech.synthesize(config, 'Hello', 1, { signal: cancelled.signal, fetchImpl }), /cancelled/);

  const tts = route('post', '/api/ai/tts', {
    elevenlabsSpeech: { ...speech, synthesize: (conf, text, speed, options) => speech.synthesize(conf, text, speed, { ...options, fetchImpl }) },
  });
  let result = await invoke(tts, { input: 'Hello world!', voice: 'frost', speed: 1, providerPin: 'elevenlabs' });
  assert.deepEqual(result.payload, mp3);
  assert.equal(result.headers['X-TTS-Provider'], 'elevenlabs');
  assert.equal(result.headers['Content-Type'], 'audio/mpeg');
  calls = [];
  result = await invoke(tts, { input: 'Hello', providerPin: 'xtts' });
  assert.equal(result.statusCode, 409);
  assert.equal(calls.length, 0, 'A pinned response never changes engines');
  result = await invoke(tts, { input: 'Hello' }, req => { req.aborted = true; });
  assert.equal(result.payload, null, 'An abandoned client receives no success response');

  const stt = route('post', '/api/ai/transcribe', {
    elevenlabsSpeech: { ...speech, transcribe: (conf, audio, language, options) => speech.transcribe(conf, audio, language,
      { ...options, fetchImpl: async () => json(transcript) }) },
  });
  result = await invoke(stt, { audio: Buffer.from('audio').toString('base64'), language: 'auto' });
  assert.equal(result.statusCode, 200, JSON.stringify(result.payload));
  assert.equal(result.payload.text, 'Hello world!');
  assert.equal(result.payload.speech.provider, 'elevenlabs');
  assert.equal(result.payload.filtered, null);
  const deniedLanguage = route('post', '/api/ai/transcribe', {
    readJSON: () => ({ integrations: { elevenlabsApiKey: config.apiKey, sttAllowedLanguages: ['nl'] } }),
    elevenlabsSpeech: { ...speech, transcribe: async () => speech.normalizeTranscript(transcript) },
  });
  result = await invoke(deniedLanguage, { audio: 'YXVkaW8=', language: 'auto' });
  assert.equal(result.payload.text, '');
  assert.equal(result.payload.filtered, 'unsupported-language');
  const unconfigured = route('post', '/api/ai/transcribe', {
    readJSON: () => ({ integrations: {} }),
    elevenlabsSpeech: { ...speech, configuration: settings => speech.configuration(settings, {}) },
  });
  result = await invoke(unconfigured, { audio: 'YXVkaW8=' });
  assert.equal(result.statusCode, 424);
  assert.equal(result.payload.reason, 'not_configured');

  const azureConfig = azure.configuration({ azureSpeechApiKey: 'offline-azure-key',
    azureSpeechRegion: 'westeurope', azureSpeechLocales: ['en-US', 'nl-NL'] }, {});
  const azureTranscript = { durationMilliseconds: 2000, combinedPhrases: [{ text: 'Hello world!' }],
    phrases: [{ text: 'Hello world!', locale: 'en-US', confidence: 0.94,
      offsetMilliseconds: 40, durationMilliseconds: 1000 }] };
  let azureCalls = 0;
  const azureFetch = async (url, options) => {
    azureCalls++;
    assert.equal(url, 'https://westeurope.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=2024-11-15');
    assert.equal(options.headers['Ocp-Apim-Subscription-Key'], 'offline-azure-key');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body.get('definition')), { locales: ['en-US'], channels: [0] });
    assert.deepEqual(Buffer.from(await options.body.get('audio').arrayBuffer()), Buffer.from('audio'));
    return json(azureTranscript);
  };
  const backupSettings = { sttProvider: 'local', sttFallbackProvider: 'azure',
    azureSpeechApiKey: azureConfig.apiKey, azureSpeechRegion: azureConfig.region,
    azureSpeechLocales: azureConfig.locales, sttAllowedLanguages: ['en', 'nl'] };
  const logs = [];
  const backupAdditions = {
    readJSON: () => ({ integrations: backupSettings }),
    getSttRoute: () => 'local', getSttBase: () => '', getLocalAIKey: () => '',
    logger: { info: (...args) => logs.push(args), withoutVoiceText: row => row },
    azureSpeech: { ...azure, transcribe: (conf, audio, language, options) => azure.transcribe(conf, audio, language,
      { ...options, fetchImpl: azureFetch }) },
  };
  const recording = { audio: 'YXVkaW8=', language: 'en' };
  result = await invoke(route('post', '/api/ai/transcribe', backupAdditions), recording);
  assert.equal(result.statusCode, 200, JSON.stringify(result.payload));
  assert.equal(result.payload.provider, 'azure');
  assert.equal(result.payload.text, 'Hello world!');
  assert.equal(result.payload.fallback.reason, 'not_configured');
  assert.equal(result.payload.speech.no_speech_prob, undefined);
  assert.ok(logs.some(row => row[1] === 'stt-fallback' && row[2].primaryProvider === 'local'));
  assert.equal(azureCalls, 1, 'Backup submits the recording exactly once');
  assert.equal(backupSettings.sttProvider, 'local');
  assert.equal(azure.normalizeTranscript({ durationMilliseconds: 2000, combinedPhrases: [], phrases: [] }).verdict.keep, false);
  assert.throws(() => azure.normalizeTranscript({ ...azureTranscript, phrases: [] }), /evidence/);
  assert.throws(() => azure.normalizeTranscript({ ...azureTranscript,
    phrases: [{ ...azureTranscript.phrases[0], confidence: NaN }] }), /evidence/);
  assert.throws(() => azure.settingsPatch({ azureSpeechRegion: 'host.invalid/path' }), /region/);
  assert.throws(() => azure.settingsPatch({ azureSpeechLocales: ['en'] }), /locales/);
  assert.throws(() => azure.settingsPatch({ sttFallbackProvider: 'openai' }), /backup/);
  assert.deepEqual(azure.settingsPatch({ azureSpeechApiKey: '', sttProvider: 'azure' }), {});
  assert.deepEqual(azure.settingsPatch({ azureSpeechApiKey: '••••' }), {});
  assert.equal(azure.configuration({ azureSpeechApiKeyCleared: true }, { AZURE_SPEECH_KEY: 'offline-env' }).apiKey, '');
  await assert.rejects(azure.transcribe(azureConfig, Buffer.from('audio'), 'fr', { fetchImpl: azureFetch }), /locale/);
  for (const [label, additions, expectedText, expectedStatus] of [
    ['primary success', { getSttBase: () => 'http://offline.invalid', fetch: async () => json({
      text: 'Hello', language: 'en', segments: [{ text: 'Hello', no_speech_prob: 0.01, avg_logprob: -0.1 }] }) }, 'Hello', 200],
    ['valid silence', { getSttBase: () => 'http://offline.invalid', fetch: async () => json({ text: '', segments: [] }) }, '', 200],
    ['unsupported language', { getSttBase: () => 'http://offline.invalid', fetch: async () => json({
      text: 'Bonjour', language: 'fr', segments: [{ text: 'Bonjour', no_speech_prob: 0.01, avg_logprob: -0.1 }] }) }, '', 200],
    ['disabled backup', { readJSON: () => ({ integrations: { ...backupSettings, sttFallbackProvider: '' } }) }, undefined, 424],
    ['invalid audio rejected upstream', { getSttBase: () => 'http://offline.invalid',
      fetch: async () => new Response('invalid', { status: 400 }) }, undefined, 502],
  ]) {
    const before = azureCalls;
    result = await invoke(route('post', '/api/ai/transcribe', { ...backupAdditions, ...additions }), recording);
    assert.equal(result.statusCode, expectedStatus, label + ': ' + JSON.stringify(result.payload));
    assert.equal(result.payload.text, expectedText, label);
    assert.equal(azureCalls, before, label + ' must not replay audio');
  }
  result = await invoke(route('post', '/api/ai/transcribe', { ...backupAdditions,
    azureSpeech: { ...azure, transcribe: async () => { throw new azure.AzureSpeechError('upstream_error', 'Azure Speech unavailable'); } },
  }), recording);
  assert.equal(result.statusCode, 502);
  assert.equal(result.payload.reason, 'upstream_error');
  assert.match(result.payload.error, /Azure Speech/);
  const abortedAzure = new AbortController();
  abortedAzure.abort();
  const beforeAbort = azureCalls;
  await assert.rejects(azure.transcribe(azureConfig, Buffer.from('audio'), 'en',
    { signal: abortedAzure.signal, fetchImpl: azureFetch }), error => error.code === 'aborted');
  assert.equal(azureCalls, beforeAbort);
  const primaryDeadline = new AbortController();
  const totalDeadline = new AbortController();
  result = await invoke(route('post', '/api/ai/transcribe', {
    ...backupAdditions, getSttBase: () => 'http://offline.invalid',
    AbortSignal: { any: AbortSignal.any, timeout(ms) {
      if (ms === 15000) return primaryDeadline.signal;
      assert.equal(ms, 30000);
      return totalDeadline.signal;
    } },
    fetch: async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
      setImmediate(() => primaryDeadline.abort(new DOMException('Primary timed out', 'TimeoutError')));
    }),
  }), recording);
  assert.equal(result.statusCode, 200, JSON.stringify(result.payload));
  assert.equal(result.payload.fallback.reason, 'timeout');
  assert.equal(totalDeadline.signal.aborted, false, 'Backup keeps the unspent overall deadline');
  const beforeDisconnect = azureCalls;
  result = await invoke(route('post', '/api/ai/transcribe', backupAdditions), recording,
    req => { req.aborted = true; });
  assert.equal(result.payload, null);
  assert.equal(azureCalls, beforeDisconnect, 'Disconnect never replays to backup');
  await assert.rejects(azure.transcribe(azureConfig, Buffer.from('audio'), 'en', {
    fetchImpl: async () => new Response('x'.repeat(1024 * 1024 + 1), { headers: { 'Content-Type': 'application/json' } }),
  }), error => error.code === 'response_too_large');
  const azureDeadlineHold = setTimeout(() => {}, 200);
  try {
    await assert.rejects(azure.transcribe(azureConfig, Buffer.from('audio'), 'en', {
      timeoutMs: 15, fetchImpl: async (_url, options) => new Response(new ReadableStream({
        start(controller) {
          options.signal.addEventListener('abort', () => controller.error(options.signal.reason), { once: true });
        },
      }), { headers: { 'Content-Type': 'application/json' } }),
    }), error => error.code === 'timeout' && error.status === 504);
  } finally { clearTimeout(azureDeadlineHold); }

  const voice = await speech.checkVoice(config, {
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://api.elevenlabs.io/v1/voices/offline-voice');
      assert.equal(options.method, 'GET');
      return json({ voice_id: 'offline-voice' });
    },
  });
  assert.deepEqual(voice, { voiceAvailable: true, synthesisVerified: false, transcriptionVerified: false });
  const maskAdditions = {
    normalizeSettingsStore: settings => ({ settings, changed: false }),
    defaultIntegrations: () => ({}),
    getMicrosoftAuthConfig: () => ({}), getSavedRedisConfig: () => ({}),
    resolveRedisHost: () => '', resolveRedisPort: () => 6379, pingRedis: async () => {},
    curatorServices: require('../lib/curatorServices'),
    maskGatewaySecrets: require('../lib/gatewayIntegrationSettings').maskGatewaySecrets,
    maskCopilotSecrets: require('../lib/copilotIntegrationSettings').maskCopilotSecrets,
    architecture: { loadConfiguration: async () => ({ endpoints: {}, instance: {} }), describeEndpoints: () => [] },
    MCP_UNSUPPORTED_PROVIDERS: {}, MCP_PROVIDERS: [], maskMcpServers: () => [],
  };
  const maskedSettings = route('get', '/api/admin/integrations', maskAdditions);
  result = await invoke(maskedSettings, {});
  assert.equal(result.payload.elevenlabsApiKey, '••••');
  assert.ok(!JSON.stringify(result.payload).includes('offline-key'), 'Admin responses never expose the API key');
  result = await invoke(route('get', '/api/admin/integrations', {
    ...maskAdditions,
    readJSON: () => ({ integrations: backupSettings }),
  }), {});
  assert.equal(result.payload.azureSpeechApiKey, '••••');
  assert.ok(!JSON.stringify(result.payload).includes('offline-azure-key'));
  for (const name of ['openTranscribeStreamProxy', 'openOpenclawRealtime']) {
    const start = server.indexOf(`  function ${name}(`);
    const end = server.indexOf('\n  }', start);
    assert.ok(start > 0 && end > start);
    const closed = [];
    const counts = new Map([['offline-client', 1]]);
    const context = vm.createContext({
      wss: { handleUpgrade: (_req, _socket, _head, callback) => callback({ close: (...args) => closed.push(args) }) },
      getSttRoute: () => 'elevenlabs', readJSON: () => ({ integrations: { sttProvider: 'elevenlabs' } }),
      wsConnectionCounts: counts,
      WebSocket: () => assert.fail('ElevenLabs selection must not open local speech transport'),
    });
    vm.runInContext(server.slice(start, end + 4), context);
    context[name]({}, {}, {}, new URL('http://offline.invalid'), 'offline-client');
    assert.equal(closed[0][0], 1008);
    assert.equal(counts.get('offline-client'), 0);
  }

  const admin = fs.readFileSync(path.join(root, 'public', 'js', 'admin.js'), 'utf8');
  const start = admin.indexOf('  function collectElevenlabsSettings()');
  const end = admin.indexOf("\n  document.getElementById('int-elevenlabs-check')", start);
  assert.ok(start > 0 && end > start);
  const fields = new Map([
    ['int-elevenlabs-voice', { value: 'offline-voice' }],
    ['int-elevenlabs-key', { value: '' }],
    ['int-elevenlabs-tts-model', { value: '' }],
    ['int-elevenlabs-stt-model', { value: 'scribe_v2' }],
    ['int-elevenlabs-clear-key', { checked: false }],
  ]);
  const context = vm.createContext({ document: { getElementById: id => fields.get(id) } });
  vm.runInContext(admin.slice(start, end), context);
  let payload = JSON.parse(JSON.stringify(context.collectElevenlabsSettings()));
  assert.equal(Object.hasOwn(payload, 'elevenlabsApiKey'), false);
  assert.equal(Object.hasOwn(payload, 'ttsProvider'), false);
  assert.equal(Object.hasOwn(payload, 'sttProvider'), false);
  fields.get('int-elevenlabs-clear-key').checked = true;
  payload = JSON.parse(JSON.stringify(context.collectElevenlabsSettings()));
  assert.equal(payload.elevenlabsApiKeyCleared, true);
  for (const [id, field] of [
    ['int-stt-fallback', { value: 'azure' }], ['int-azure-speech-region', { value: 'westeurope' }],
    ['int-azure-speech-locales', { value: 'en-US, nl-NL' }], ['int-azure-speech-key', { value: '' }],
    ['int-azure-speech-clear-key', { checked: false }],
  ]) fields.set(id, field);
  payload = JSON.parse(JSON.stringify(context.collectAzureSpeechSettings()));
  assert.deepEqual(payload.azureSpeechLocales, ['en-US', 'nl-NL']);
  assert.equal(Object.hasOwn(payload, 'azureSpeechApiKey'), false);
  assert.equal(Object.hasOwn(payload, 'sttProvider'), false);
  fields.get('int-azure-speech-clear-key').checked = true;
  assert.equal(context.collectAzureSpeechSettings().azureSpeechApiKeyCleared, true);
  console.log('Cloud speech: real route wiring, Azure backup, encrypted/masked settings, provider evidence, errors and cancellation passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
