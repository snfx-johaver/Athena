const OFFICE_JORIS_ALIAS = /\b(office\s+)(?:doris|eurus|yoris)\b/gi;
const OPENCLAW_ALIAS = /\bopenclock\b/gi;

/**
 * Correct narrow, measured speech-recognition aliases for known local names.
 *
 * The batch voice path runs this only after the server has accepted the audio
 * as real speech. It must not become a Whisper prompt: decoder context
 * previously made silence hallucinations deterministic enough to bypass the
 * acoustic evidence gate.
 */
export function normalizeVoiceTranscript(text) {
  return String(text || '')
    .replace(OFFICE_JORIS_ALIAS, '$1Joris')
    .replace(OPENCLAW_ALIAS, 'OpenClaw');
}
