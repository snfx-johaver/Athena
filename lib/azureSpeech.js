'use strict';

const API_VERSION = '2024-11-15';
const REGION = /^[a-z][a-z0-9]{1,39}$/;
const LOCALE = /^[a-z]{2,3}-[A-Z]{2}$/;

class AzureSpeechError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function settingsPatch(body) {
  const patch = {};
  if (Object.hasOwn(body, 'sttFallbackProvider')) {
    if (!['', 'azure'].includes(body.sttFallbackProvider)) {
      throw new AzureSpeechError('invalid_settings', 'Choose disabled or Azure for backup transcription', 400);
    }
    patch.sttFallbackProvider = body.sttFallbackProvider;
  }
  if (Object.hasOwn(body, 'azureSpeechRegion')) {
    if (typeof body.azureSpeechRegion !== 'string' || (body.azureSpeechRegion && !REGION.test(body.azureSpeechRegion))) {
      throw new AzureSpeechError('invalid_settings', 'Enter an Azure Speech region identifier', 400);
    }
    patch.azureSpeechRegion = body.azureSpeechRegion;
  }
  if (Object.hasOwn(body, 'azureSpeechLocales')) {
    const locales = body.azureSpeechLocales;
    if (!Array.isArray(locales) || !locales.length || locales.length > 10
        || locales.some(locale => typeof locale !== 'string' || !LOCALE.test(locale))) {
      throw new AzureSpeechError('invalid_settings', 'Enter 1-10 Azure Speech locales, such as en-US or nl-NL', 400);
    }
    patch.azureSpeechLocales = [...new Set(locales)];
  }
  if (Object.hasOwn(body, 'azureSpeechApiKey')) {
    const key = body.azureSpeechApiKey;
    if (typeof key !== 'string' || key.length > 500 || /[\r\n\0]/.test(key)) {
      throw new AzureSpeechError('invalid_settings', 'Invalid Azure Speech API key', 400);
    }
    if (key.trim() && !key.startsWith('••')) patch.azureSpeechApiKey = key.trim();
  }
  if (Object.hasOwn(body, 'azureSpeechApiKeyCleared')) {
    if (typeof body.azureSpeechApiKeyCleared !== 'boolean') {
      throw new AzureSpeechError('invalid_settings', 'Invalid Azure Speech key removal', 400);
    }
    patch.azureSpeechApiKeyCleared = body.azureSpeechApiKeyCleared;
    if (body.azureSpeechApiKeyCleared) patch.azureSpeechApiKey = '';
  } else if (patch.azureSpeechApiKey) patch.azureSpeechApiKeyCleared = false;
  return patch;
}

function configuration(settings = {}, env = process.env) {
  return {
    apiKey: settings.azureSpeechApiKeyCleared ? '' : settings.azureSpeechApiKey || env.AZURE_SPEECH_KEY || '',
    region: settings.azureSpeechRegion || env.AZURE_SPEECH_REGION || '',
    locales: settings.azureSpeechLocales || ['en-US'],
  };
}

function fallbackAllowed(error) {
  if (error?.upstreamStatus && ![401, 403, 404, 408, 429].includes(error.upstreamStatus)
      && error.upstreamStatus < 500) return false;
  return ['not_configured', 'upstream_error', 'transport_error', 'timeout', 'invalid_response',
    'response_too_large'].includes(error?.code);
}

function normalizeTranscript(data) {
  const invalid = () => { throw new AzureSpeechError('invalid_response', 'Azure Speech returned invalid phrase evidence'); };
  if (!data || !Number.isFinite(data.durationMilliseconds) || data.durationMilliseconds < 0
      || !Array.isArray(data.phrases) || data.phrases.length > 10000
      || !Array.isArray(data.combinedPhrases) || data.combinedPhrases.length > 1) invalid();
  for (const phrase of data.phrases) {
    if (!phrase || typeof phrase.text !== 'string' || !LOCALE.test(phrase.locale)
        || !Number.isFinite(phrase.confidence) || phrase.confidence < 0 || phrase.confidence > 1
        || !Number.isFinite(phrase.offsetMilliseconds) || phrase.offsetMilliseconds < 0
        || !Number.isFinite(phrase.durationMilliseconds) || phrase.durationMilliseconds < 0
        || phrase.offsetMilliseconds + phrase.durationMilliseconds > data.durationMilliseconds + 1000) invalid();
  }
  if (data.combinedPhrases.some(phrase => typeof phrase?.text !== 'string')) invalid();
  const compact = text => text.replace(/\s+/g, ' ').trim();
  const text = compact(data.phrases.map(phrase => phrase.text).join(' '));
  if (compact(data.combinedPhrases.map(phrase => phrase.text).join(' ')) !== text) invalid();
  const locales = [...new Set(data.phrases.filter(phrase => phrase.text.trim()).map(phrase => phrase.locale.split('-')[0]))];
  const keep = Boolean(text);
  return { text, language: locales.length === 1 ? locales[0] : '',
    verdict: { text, keep, reason: keep ? 'provider-phrases' : 'empty',
      evidence: { provider: 'azure', phrases: data.phrases.length,
        durationMs: data.durationMilliseconds,
        minConfidence: data.phrases.length ? Math.min(...data.phrases.map(phrase => phrase.confidence)) : null } } };
}

async function transcribe(config, audio, language, { signal, fetchImpl = fetch, timeoutMs = 30000 } = {}) {
  if (!config.apiKey || !REGION.test(config.region)) {
    throw new AzureSpeechError('not_configured', 'Configure the Azure Speech backup key and region in Voice & Listening', 424);
  }
  if (!Buffer.isBuffer(audio) || !audio.length || audio.length > 20 * 1024 * 1024) {
    throw new AzureSpeechError('invalid_input', 'Audio must contain 1 byte to 20 MiB', 400);
  }
  const locales = language ? config.locales.filter(locale => locale.split('-')[0] === language) : config.locales;
  if (!locales.length || locales.length > 10 || locales.some(locale => !LOCALE.test(locale))) {
    throw new AzureSpeechError('invalid_input', 'Configure an Azure Speech locale for the requested language', 400);
  }
  const deadline = AbortSignal.timeout(timeoutMs);
  const transfer = new AbortController();
  const boundedSignal = AbortSignal.any([...(signal ? [signal] : []), deadline, transfer.signal]);
  const form = new FormData();
  form.set('audio', new Blob([audio], { type: 'application/octet-stream' }), 'audio.wav');
  form.set('definition', JSON.stringify({ locales, channels: [0] }));
  let reader;
  try {
    boundedSignal.throwIfAborted();
    const response = await fetchImpl(`https://${config.region}.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=${API_VERSION}`, {
      method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': config.apiKey },
      body: form, signal: boundedSignal, redirect: 'error', cache: 'no-store',
    });
    boundedSignal.throwIfAborted();
    if (!response.ok) {
      await response.body?.cancel();
      throw new AzureSpeechError('upstream_error', `Azure Speech returned HTTP ${response.status}; check region, key, S0 tier and quota`);
    }
    if (!/^application\/json\b/i.test(response.headers.get('content-type') || '') || !response.body) {
      throw new AzureSpeechError('invalid_response', 'Azure Speech returned an unexpected response');
    }
    reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      boundedSignal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 1024 * 1024) throw new AzureSpeechError('response_too_large', 'Azure Speech response exceeded 1 MiB');
      chunks.push(Buffer.from(value));
    }
    let data;
    try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new AzureSpeechError('invalid_response', 'Azure Speech returned invalid JSON'); }
    return normalizeTranscript(data);
  } catch (error) {
    if (error instanceof AzureSpeechError) throw error;
    throw new AzureSpeechError(deadline.aborted ? 'timeout' : boundedSignal.aborted ? 'aborted' : 'transport_error',
      deadline.aborted ? 'Azure Speech timed out' : boundedSignal.aborted ? 'Azure Speech cancelled' : 'Azure Speech connection failed',
      deadline.aborted ? 504 : 502);
  } finally {
    transfer.abort();
    if (reader) reader.releaseLock();
  }
}

module.exports = { AzureSpeechError, settingsPatch, configuration, fallbackAllowed, normalizeTranscript, transcribe };
