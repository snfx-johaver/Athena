'use strict';

const CUES = Object.freeze({
  en: new Map([
    ['a', 1], ['an', 2], ['the', 2], ['are', 2], ['and', 1], ['but', 1], ['your', 2],
    ['my', 1], ['our', 2], ['this', 1], ['these', 2], ['those', 2], ['today', 2],
    ['tomorrow', 2], ['yesterday', 2], ['please', 2], ['could', 2], ['would', 2],
    ['should', 2], ['does', 2], ['did', 2], ['what', 1], ['when', 2], ['where', 2],
    ['which', 2], ['who', 2], ['why', 2], ['can', 1], ['tell', 1], ['check', 1],
    ['need', 1], ['home', 1], ['office', 2], ['lights', 2], ['switch', 1], ['weather', 2],
    ['calendar', 2], ['meeting', 2], ['email', 1], ['with', 1], ['from', 1], ['on', 1],
    ['please', 2], ['thanks', 2], ['hello', 2], ['goodbye', 2], ['morning', 1],
    ['evening', 1], ['afternoon', 1], ['good', 1], ['isnt', 1], ['dont', 1], ['whats', 1], ['how', 2],
    ['time', 1], ['hi', 2],
  ]),
  nl: new Map([
    ['de', 2], ['het', 2], ['een', 1], ['mijn', 2], ['onze', 2], ['jouw', 2], ['uw', 2],
    ['deze', 2], ['die', 1], ['vandaag', 2], ['morgen', 2], ['gisteren', 2], ['alsjeblieft', 2],
    ['kunt', 2], ['kan', 1], ['kunnen', 2], ['zou', 1], ['moet', 2], ['graag', 2],
    ['wanneer', 2], ['waar', 2], ['welke', 2], ['wie', 2], ['waarom', 2], ['controleer', 1],
    ['controleren', 2], ['thuis', 2], ['kantoor', 2], ['licht', 2], ['lichten', 2], ['lamp', 2],
    ['lampen', 2], ['schakelaar', 2], ['weer', 2], ['agenda', 1], ['afspraak', 2],
    ['afspraken', 2], ['vergadering', 2], ['vergaderingen', 2], ['aan', 2], ['uit', 2],
    ['naar', 1], ['van', 1], ['hallo', 2], ['hoi', 2], ['goedemorgen', 2], ['goedemiddag', 2],
    ['goedenavond', 2], ['bedankt', 2], ['dankjewel', 2], ['niet', 1], ['geen', 1], ['hoe', 2],
    ['wat', 2], ['laat', 1], ['tijd', 2], ['ik', 1], ['doe', 1],
  ]),
});

function normalize(text) {
  return typeof text === 'string'
    ? text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[’']/g, '').match(/[a-z]+/g) || []
    : [];
}

function detectResponseLanguage(text) {
  const words = normalize(text);
  if (!words.length) return null;
  const scores = { en: 0, nl: 0 };
  for (const word of words) {
    scores.en += CUES.en.get(word) || 0;
    scores.nl += CUES.nl.get(word) || 0;
  }
  if (scores.en >= 2 && scores.en - scores.nl >= 2) return 'en';
  if (scores.nl >= 2 && scores.nl - scores.en >= 2) return 'nl';
  return null;
}

function resolveResponseLanguage(currentOwnerTurn, previousOwnerTurn) {
  return detectResponseLanguage(currentOwnerTurn) || detectResponseLanguage(previousOwnerTurn);
}

function responseLanguageInstruction(language) {
  if (language === 'en') {
    return 'Write every user-visible part of this response in English only. Never mix in Dutch or provide a bilingual answer. '
      + 'This applies to the answer, explanations, tool-failure details, approvals, and any holding or timeout message.';
  }
  if (language === 'nl') {
    return 'Schrijf elk zichtbaar deel van dit antwoord uitsluitend in het Nederlands. Meng er nooit Engels doorheen en geef geen tweetalig antwoord. '
      + 'Dit geldt voor het antwoord, uitleg, toolfouten, goedkeuringen en tussen- of timeoutberichten.';
  }
  return 'Use a brief, language-neutral response that works in both English and Dutch. Do not guess a language or provide a bilingual answer.';
}

function foregroundCapAnswer(language) {
  if (language === 'nl') return 'Deze beurt duurt te lang. Ik heb de beurt afgesloten; probeer het zo nog eens.';
  if (language === 'en') return 'This is taking too long. I ended the turn; please try again.';
  return '…';
}

module.exports = { detectResponseLanguage, resolveResponseLanguage, responseLanguageInstruction, foregroundCapAnswer };
