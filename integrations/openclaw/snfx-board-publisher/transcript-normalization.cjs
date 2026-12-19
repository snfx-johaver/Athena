'use strict';

// Remove only conversational framing at the edges; never rewrite entity text.
function normalizeTranscript(value) {
  if (typeof value !== 'string') return '';
  let text = value.trim();
  for (;;) {
    const previous = text;
    text = text.replace(/^(?:(?:hey|hi|hello)[\s,]+)?frost(?:\s*[,!:.?]\s*|\s+)(?=\S)/i, '')
      .replace(/^(?:um+|uh+|erm|well|please)\b[\s,!:]*/i, '')
      .replace(/^(?:could|would|can)\s+you\s+please\s+/i, '')
      .replace(/^(?:could|would|can)\s+you\s+(?=(?:turn|switch|put|play|pause|resume|tell)\b)/i, '')
      .trim();
    if (text === previous) break;
  }
  return text.replace(/(?:[\s,]+please)[\s.!?]*$/i, '').trim();
}

module.exports = { normalizeTranscript };
