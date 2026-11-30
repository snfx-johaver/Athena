'use strict';

const API = 'https://api.elevenlabs.io/v1';
const TTS_MODEL = 'eleven_multilingual_v2';
const STT_MODEL = 'scribe_v2';

class ElevenLabsError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function settingsPatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ElevenLabsError('invalid_settings', 'ElevenLabs settings must be a JSON object', 400);
  }
  const patch = {};
  for (const [key, fallback] of [
    ['elevenlabsVoiceId', ''], ['elevenlabsTtsModel', TTS_MODEL], ['elevenlabsSttModel', STT_MODEL],
  ]) {
    if (!Object.hasOwn(body, key)) continue;
    const value = body[key];
    if (typeof value !== 'string' || (value && !/^[a-zA-Z0-9_-]{1,100}$/.test(value))) {
      throw new ElevenLabsError('invalid_settings', `Invalid ${key}`, 400);
    }
    if (key === 'elevenlabsSttModel' && value && !['scribe_v1', 'scribe_v2'].includes(value)) {
      throw new ElevenLabsError('invalid_settings', 'Choose Scribe v1 or v2 for transcription', 400);
    }
    patch[key] = value || fallback;
  }
  if (Object.hasOwn(body, 'elevenlabsApiKey')) {
    const value = body.elevenlabsApiKey;
    if (typeof value !== 'string' || value.length > 500 || /[\r\n\0]/.test(value)) {
      throw new ElevenLabsError('invalid_settings', 'Invalid ElevenLabs API key', 400);
    }
    if (value.trim() && !value.startsWith('••')) patch.elevenlabsApiKey = value.trim();
  }
  if (Object.hasOwn(body, 'elevenlabsApiKeyCleared')) {
    if (typeof body.elevenlabsApiKeyCleared !== 'boolean') {
      throw new ElevenLabsError('invalid_settings', 'Invalid ElevenLabs key removal', 400);
    }
    patch.elevenlabsApiKeyCleared = body.elevenlabsApiKeyCleared;
    if (body.elevenlabsApiKeyCleared) patch.elevenlabsApiKey = '';
  } else if (patch.elevenlabsApiKey) patch.elevenlabsApiKeyCleared = false;
  return patch;
}

function configuration(settings, env = process.env) {
  const saved = settings || {};
  return {
    apiKey: saved.elevenlabsApiKeyCleared ? '' : saved.elevenlabsApiKey || env.ELEVENLABS_API_KEY || '',
    voiceId: saved.elevenlabsVoiceId || '',
    ttsModel: saved.elevenlabsTtsModel || TTS_MODEL,
    sttModel: saved.elevenlabsSttModel || STT_MODEL,
  };
}

async function request(config, path, options, { signal, fetchImpl = fetch, maxBytes = 1024 * 1024, timeoutMs = 30000 } = {}) {
  if (!config.apiKey) {
    throw new ElevenLabsError('not_configured', 'Configure ElevenLabs credentials in Voice & Listening', 424);
  }
  const deadline = AbortSignal.timeout(timeoutMs);
  const transfer = new AbortController();
  const boundedSignal = AbortSignal.any([...(signal ? [signal] : []), deadline, transfer.signal]);
  let reader;
  try {
    boundedSignal.throwIfAborted();
    const response = await fetchImpl(API + path, {
      ...options, headers: { ...options.headers, 'xi-api-key': config.apiKey },
      signal: boundedSignal, redirect: 'error', cache: 'no-store',
    });
    boundedSignal.throwIfAborted();
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new ElevenLabsError('upstream_error',
        `ElevenLabs returned HTTP ${response.status}; check API permissions, quota and selected voice/model`),
      { upstreamStatus: response.status });
    }
    if (!response.body) throw new ElevenLabsError('invalid_response', 'ElevenLabs returned no response body');
    reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      boundedSignal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new ElevenLabsError('response_too_large', 'ElevenLabs response exceeded its size limit');
      chunks.push(Buffer.from(value));
    }
    if (!size) throw new ElevenLabsError('invalid_response', 'ElevenLabs returned an empty response');
    return { bytes: Buffer.concat(chunks), contentType: response.headers.get('content-type') || '' };
  } catch (error) {
    if (error instanceof ElevenLabsError) throw error;
    throw new ElevenLabsError(deadline.aborted ? 'timeout' : boundedSignal.aborted ? 'aborted' : 'transport_error',
      deadline.aborted ? 'ElevenLabs request timed out'
        : boundedSignal.aborted ? 'ElevenLabs request cancelled' : 'ElevenLabs connection failed', deadline.aborted ? 504 : 502);
  } finally {
    transfer.abort();
    if (reader) reader.releaseLock();
  }
}

function jsonResponse(result) {
  if (!/^application\/json\b/i.test(result.contentType)) {
    throw new ElevenLabsError('invalid_response', 'ElevenLabs returned an unexpected content type');
  }
  try { return JSON.parse(result.bytes.toString('utf8')); }
  catch { throw new ElevenLabsError('invalid_response', 'ElevenLabs returned invalid JSON'); }
}

async function synthesize(config, text, speed, options) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(config.voiceId)) {
    throw new ElevenLabsError('not_configured', 'Set your ElevenLabs voice ID in Voice & Listening', 424);
  }
  if (typeof text !== 'string' || !text.trim() || text.length > 5000) {
    throw new ElevenLabsError('invalid_input', 'Speech text must contain 1-5000 characters', 400);
  }
  const rate = speed === undefined ? 1 : Number(speed);
  if (!Number.isFinite(rate) || rate < 0.7 || rate > 1.2) {
    throw new ElevenLabsError('invalid_input', 'ElevenLabs speech speed must be between 0.7 and 1.2', 400);
  }
  const result = await request(config, `/text-to-speech/${encodeURIComponent(config.voiceId)}?output_format=mp3_44100_128`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, model_id: config.ttsModel, voice_settings: { speed: rate } }),
  }, { ...options, maxBytes: 16 * 1024 * 1024 });
  const mp3 = result.bytes.subarray(0, 3).toString() === 'ID3'
    || (result.bytes[0] === 0xff && (result.bytes[1] & 0xe0) === 0xe0);
  if (!/^audio\/(?:mpeg|mp3)\b/i.test(result.contentType) || !mp3) {
    throw new ElevenLabsError('invalid_response', 'ElevenLabs did not return MP3 audio');
  }
  return result.bytes;
}

function normalizeTranscript(data) {
  if (!data || typeof data.text !== 'string' || !/^[a-z]{2,3}$/.test(data.language_code)
      || !Array.isArray(data.words) || data.words.length > 10000
      || typeof data.language_probability !== 'number' || !Number.isFinite(data.language_probability)
      || data.language_probability < 0 || data.language_probability > 1) {
    throw new ElevenLabsError('invalid_response', 'ElevenLabs returned an invalid transcript');
  }
  for (const word of data.words) {
    if (!word || !['word', 'spacing', 'audio_event'].includes(word.type) || typeof word.text !== 'string'
        || (word.start != null && (!Number.isFinite(word.start) || word.start < 0))
        || (word.end != null && (!Number.isFinite(word.end) || word.end < 0))
        || (word.start != null && word.end != null && word.end < word.start)) {
      throw new ElevenLabsError('invalid_response', 'ElevenLabs returned invalid word evidence');
    }
  }
  const allText = data.words.map(word => word.text).join('').trim();
  if (allText !== data.text.trim()) {
    throw new ElevenLabsError('invalid_response', 'ElevenLabs transcript does not match its word evidence');
  }
  // Audio events are not spoken words; Scribe does not supply Whisper silence probabilities.
  const text = data.words.filter(word => word.type !== 'audio_event').map(word => word.text).join('').trim();
  const spokenWords = data.words.filter(word => word.type === 'word' && word.text.trim());
  const keep = Boolean(text && spokenWords.length);
  return { text: keep ? text : '', language: new Intl.DisplayNames(['en'], { type: 'language' }).of(data.language_code),
    verdict: { text: keep ? text : '', keep, reason: keep ? 'provider-words' : 'empty',
      evidence: { provider: 'elevenlabs', words: spokenWords.length, languageProbability: data.language_probability } } };
}

async function transcribe(config, audio, language, options) {
  if (!Buffer.isBuffer(audio) || !audio.length || audio.length > 20 * 1024 * 1024) {
    throw new ElevenLabsError('invalid_input', 'Audio must contain 1 byte to 20 MiB', 400);
  }
  const form = new FormData();
  form.set('model_id', config.sttModel);
  form.set('file', new Blob([audio], { type: 'application/octet-stream' }), 'audio.wav');
  if (language) form.set('language_code', language);
  form.set('tag_audio_events', 'true');
  form.set('timestamps_granularity', 'word');
  form.set('diarize', 'false');
  form.set('webhook', 'false');
  return normalizeTranscript(jsonResponse(await request(config, '/speech-to-text', { method: 'POST', body: form }, options)));
}

async function checkVoice(config, options) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(config.voiceId)) {
    throw new ElevenLabsError('not_configured', 'Enter an ElevenLabs voice ID before checking access', 424);
  }
  const data = jsonResponse(await request(config, `/voices/${encodeURIComponent(config.voiceId)}`, { method: 'GET' }, options));
  if (data?.voice_id !== config.voiceId) throw new ElevenLabsError('invalid_response', 'ElevenLabs returned a different voice');
  return { voiceAvailable: true, synthesisVerified: false, transcriptionVerified: false };
}

module.exports = { ElevenLabsError, configuration, settingsPatch, synthesize, transcribe, checkVoice, normalizeTranscript };
