'use strict';

function greetingTemplate(text) {
  if (typeof text !== 'string') return null;
  const match = /^(hallo|hoi|hey|hello|hi|goedemorgen|goedemiddag|goedenavond)[.!?\s]*$/i.exec(text.trim());
  if (!match) return null;
  return /^(hello|hi)$/i.test(match[1]) ? 'Hello!' : 'Hallo!';
}

module.exports = { greetingTemplate };
