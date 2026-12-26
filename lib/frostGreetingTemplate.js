'use strict';

const { normalizeTranscript } = require('../integrations/openclaw/snfx-board-publisher/transcript-normalization.cjs');
const { detectResponseLanguage } = require('./responseLanguage');

function greetingTemplate(text, language) {
  if (typeof text !== 'string') return null;
  const normalized = normalizeTranscript(text, { removeFillers: true }).replace(/[,]+/g, ' ').replace(/\s+/g, ' ').trim();
  const match = /^(hallo|hoi|hey|hello|hi|goedemorgen|goedemiddag|goedenavond|good morning|good afternoon|good evening)(?:[\s,]+frost)?[.!?\s]*$/i.exec(normalized);
  if (!match) return null;
  const resolvedLanguage = arguments.length > 1 ? language : detectResponseLanguage(text);
  if (resolvedLanguage === 'en') return 'Hello!';
  if (resolvedLanguage === 'nl') return 'Hallo!';
  return arguments.length > 1 ? 'Hi!' : 'Hallo!';
}

module.exports = { greetingTemplate };
