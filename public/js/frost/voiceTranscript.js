const OPENCLAW_ALIAS = /\bopenclock\b/gi;

// Four false turns on 2026-10-18 had peak 1, zero loud frames and 50+ polls;
// the intended turn had peak 128 and 42 loud frames. Do not use the endpointing
// threshold as an admission gate: quiet speech can remain below it.
export function isMeasuredRoomFloor(acoustics) {
  if (!acoustics || typeof acoustics !== 'object') return false;
  const { peak, polls, loudFrames, threshold } = acoustics;
  return Number.isInteger(polls) && polls >= 10 && polls <= 1000
    && loudFrames === 0
    && Number.isFinite(threshold) && threshold > 1 && threshold <= 128
    && Number.isFinite(peak) && peak >= 0 && peak <= 1;
}

/**
 * Correct the product name without rewriting an installation owner's names.
 *
 * The batch voice path runs this only after the server has accepted the audio
 * as real speech. It must not become a Whisper prompt: decoder context
 * previously made silence hallucinations deterministic enough to bypass the
 * acoustic evidence gate.
 */
export function normalizeVoiceTranscript(text) {
  return String(text || '')
    .replace(OPENCLAW_ALIAS, 'OpenClaw');
}
