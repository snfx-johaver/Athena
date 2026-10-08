const MAX_TEXT_LENGTH = 12000;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

function requiredEnv(name) {
  const value = String(process.env[name] || '').trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

async function readInput() {
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > MAX_TEXT_LENGTH * 4) throw new Error('TTS input is too large');
    chunks.push(chunk);
  }
  const value = Buffer.concat(chunks).toString('utf8').trim();
  if (!value) throw new Error('TTS input is empty');
  if ([...value].length > MAX_TEXT_LENGTH) throw new Error('TTS input is too long');
  return value;
}

async function main() {
  const baseUrl = requiredEnv('SNFX_XTTS_URL').replace(/\/+$/, '');
  const text = await readInput();
  const response = await fetch(`${baseUrl}/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: String(process.env.SNFX_XTTS_MODEL || 'tts-1').trim(),
      input: text,
      voice: String(process.env.SNFX_XTTS_VOICE || 'frost').trim(),
      response_format: 'wav',
    }),
    signal: AbortSignal.timeout(120000),
  });

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 512);
    throw new Error(`XTTS returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
  }

  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.startsWith('audio/')) {
    throw new Error(`XTTS returned non-audio content type: ${contentType || 'missing'}`);
  }

  const declaredLength = Number.parseInt(response.headers.get('content-length'), 10);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_AUDIO_BYTES) {
    throw new Error(`XTTS response exceeds ${MAX_AUDIO_BYTES} bytes`);
  }

  const chunks = [];
  let audioLength = 0;
  for await (const chunk of response.body || []) {
    const buffer = Buffer.from(chunk);
    audioLength += buffer.length;
    if (audioLength > MAX_AUDIO_BYTES) {
      throw new Error(`XTTS response exceeds ${MAX_AUDIO_BYTES} bytes`);
    }
    chunks.push(buffer);
  }
  if (!audioLength) throw new Error('XTTS returned empty audio');
  const audio = Buffer.concat(chunks, audioLength);
  process.stdout.write(audio);
}

main().catch((error) => {
  process.stderr.write(`${error && error.message ? error.message : 'XTTS synthesis failed'}\n`);
  process.exitCode = 1;
});
