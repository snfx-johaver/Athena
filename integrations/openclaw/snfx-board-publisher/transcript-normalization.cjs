'use strict';

// Entity-bearing callers retain interior text; closed-vocabulary callers may remove fillers.
function normalizeTranscript(value, { removeFillers = false } = {}) {
  if (typeof value !== 'string') return '';
  let text = value.trim();
  for (;;) {
    const previous = text;
    text = text.replace(/^(?:(?:hey|hi|hello|ok|okay)[\s,]+)?frost(?:\s*[,!:.?]\s*|\s+)(?=\S)/i, '')
      .replace(/^(?:um+|uh+|erm|well|please)\b[\s,!:]*/i, '')
      .replace(/^(?:could|would|can)\s+you\s+please\s+/i, '')
      .replace(/^(?:could|would|can)\s+you\s+(?=(?:turn|switch|put|play|pause|resume|tell)\b)/i, '')
      .trim();
    if (text === previous) break;
  }
  text = text.replace(/(?:[\s,]+please)[\s.!?]*$/i, '').trim();
  if (removeFillers) {
    text = text.replace(/,?\s*\b(?:um+|uh+|erm)\b(?:\.{2,})?\s*,?/gi, ' ')
      .replace(/\s+/g, ' ').trim();
  }
  return text;
}

module.exports = { normalizeTranscript };
