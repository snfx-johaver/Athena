'use strict';

function transcriptionLanguage(value) {
  if (value === undefined || value === null || value === '' || value === 'auto') return null;
  if (typeof value !== 'string' || !/^[a-z]{2,3}$/.test(value)) {
    throw new Error('Transcription language must be auto or a lowercase language code');
  }
  return value;
}

function allowedTranscriptionLanguages(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20
      || value.some(code => !transcriptionLanguage(code))) {
    throw new Error('Allowed speech languages must be a list of up to 20 lowercase language codes');
  }
  return [...new Set(value)];
}

function supportedTranscriptionLanguage(data, allowed = []) {
  if (!allowed.length) return true;
  if (typeof data?.language !== 'string' || !data.language.trim()) return false;
  const detected = data.language.trim().toLowerCase();
  const names = new Intl.DisplayNames(['en'], { type: 'language' });
  return allowed.some(code => detected === code || detected === names.of(code).toLowerCase());
}

function detectedSpeechLanguage(value) {
  if (typeof value !== 'string') return null;
  const language = value.trim().toLowerCase();
  if (language === 'dutch' || /^nl(?:[-_][a-z]{2})?$/.test(language)) return 'nl';
  if (language === 'english' || /^en(?:[-_][a-z]{2})?$/.test(language)) return 'en';
  return null;
}

function ttsLanguage(value = 'en') {
  const language = detectedSpeechLanguage(value);
  if (!language) throw new Error('Speech synthesis requires a detected Dutch or English language');
  return language;
}

module.exports = {
  transcriptionLanguage, allowedTranscriptionLanguages, supportedTranscriptionLanguage,
  detectedSpeechLanguage, ttsLanguage,
};
