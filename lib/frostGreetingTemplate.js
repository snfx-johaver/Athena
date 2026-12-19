'use strict';

const { normalizeTranscript } = require('../integrations/openclaw/snfx-board-publisher/transcript-normalization.cjs');

function greetingTemplate(text) {
  if (typeof text !== 'string') return null;
  const normalized = normalizeTranscript(text, { removeFillers: true }).replace(/[,]+/g, ' ').replace(/\s+/g, ' ').trim();
  const match = /^(hallo|hoi|hey|hello|hi|goedemorgen|goedemiddag|goedenavond|good morning|good afternoon|good evening)(?:[\s,]+frost)?[.!?\s]*$/i.exec(normalized);
  if (!match) return null;
  return /^(hello|hi|good morning|good afternoon|good evening)$/i.test(match[1]) ? 'Hello!' : 'Hallo!';
}

module.exports = { greetingTemplate };
