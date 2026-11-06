const OPENCLAW_ALIAS = /\bopenclock\b/gi;

// The Nov 6 silence corpus reached peak 6 with zero loud frames; the fabricated
// Ukrainian turn peaked at 3. The earlier quiet-speech control peaked at 8.
// Keep this below that control, independently of the endpointing threshold.
export function isMeasuredRoomFloor(acoustics) {
  if (!acoustics || typeof acoustics !== 'object') return false;
  const { peak, polls, loudFrames, threshold } = acoustics;
  return Number.isInteger(polls) && polls >= 10 && polls <= 1000
    && loudFrames === 0
    && Number.isFinite(threshold) && threshold > 6 && threshold <= 128
    && Number.isFinite(peak) && peak >= 0 && peak <= 6;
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
