'use strict';

function transcriptionLanguage(value) {
  if (value === undefined || value === null || value === '' || value === 'auto') return null;
  if (typeof value !== 'string' || !/^[a-z]{2,3}$/.test(value)) {
    throw new Error('Transcription language must be auto or a lowercase language code');
  }
  return value;
}

module.exports = { transcriptionLanguage };
