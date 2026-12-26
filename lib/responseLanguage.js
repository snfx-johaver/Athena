'use strict';

const CUES = Object.freeze({
  en: new Map([
    ['a', 1], ['an', 2], ['the', 2], ['are', 2], ['and', 1], ['but', 1], ['your', 2],
    ['my', 1], ['our', 2], ['this', 1], ['these', 2], ['those', 2], ['today', 2],
    ['tomorrow', 2], ['yesterday', 2], ['please', 2], ['could', 2], ['would', 2],
    ['should', 2], ['does', 2], ['did', 2], ['what', 1], ['when', 2], ['where', 2],
    ['which', 2], ['who', 2], ['why', 2], ['can', 1], ['tell', 1], ['check', 1],
    ['that', 2], ['took', 1], ['long', 1], ['ended', 1], ['turn', 1], ['try', 1], ['again', 2],
    ['need', 1], ['home', 1], ['office', 2], ['lights', 2], ['switch', 1], ['weather', 2],
    ['something', 2], ['knows', 2], ['remember', 2],
    ['calendar', 2], ['meeting', 2], ['email', 1], ['with', 1], ['from', 1], ['on', 1],
    ['please', 2], ['thanks', 2], ['hello', 2], ['goodbye', 2], ['morning', 1],
    ['evening', 1], ['afternoon', 1], ['good', 1], ['isnt', 1], ['dont', 1], ['whats', 1], ['how', 2],
    ['time', 1], ['hi', 2], ['yes', 2], ['no', 2], ['done', 2],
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
    ['wat', 2], ['dat', 2], ['duurt', 2], ['laat', 1], ['tijd', 2], ['ik', 1], ['doe', 1],
    ['je', 1], ['weet', 2], ['nog', 1],
    ['ja', 2], ['nee', 2], ['klaar', 2],
  ]),
});

function normalize(text) {
  return typeof text === 'string'
    ? text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[’']/g, '').match(/[a-z]+/g) || []
    : [];
}

function languageScores(text) {
  const withoutUrls = typeof text === 'string'
    ? text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ') : '';
  const words = normalize(withoutUrls.replace(/\b(?:De|Van)\s+(?=[A-Z][a-z])/g, ' '));
  const scores = { en: 0, nl: 0 };
  for (const word of words) {
    scores.en += CUES.en.get(word) || 0;
    scores.nl += CUES.nl.get(word) || 0;
  }
  return { words, scores };
}

function detectResponseLanguage(text) {
  const { words, scores } = languageScores(text);
  if (!words.length) return null;
  if (scores.en >= 2 && scores.en - scores.nl >= 2) return 'en';
  if (scores.nl >= 2 && scores.nl - scores.en >= 2) return 'nl';
  return null;
}

function resolveResponseLanguage(currentOwnerTurn, previousOwnerTurn, currentTurnLanguage) {
  return detectResponseLanguage(currentOwnerTurn)
    || (['en', 'nl'].includes(currentTurnLanguage) ? currentTurnLanguage : null)
    || detectResponseLanguage(previousOwnerTurn);
}

function validateResponseLanguage(text, expectedLanguage) {
  if (!['en', 'nl'].includes(expectedLanguage)) return { status: 'unverified', detectedLanguage: null };
  const { words, scores } = languageScores(text);
  if (!words.length) return { status: 'uncertain', detectedLanguage: null };
  if (words.every(word => word === 'ok' || word === 'okay')) {
    return { status: 'neutral', detectedLanguage: null };
  }
  if (scores.en >= 2 && scores.nl >= 2) return { status: 'bilingual', detectedLanguage: null };
  const detectedLanguage = detectResponseLanguage(text);
  if (!detectedLanguage) return { status: 'uncertain', detectedLanguage: null };
  return { status: detectedLanguage === expectedLanguage ? 'match' : 'mismatch', detectedLanguage };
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

function responseLanguageFailure(language) {
  if (language === 'en') {
    return "I couldn't verify that my reply is only in English, so I withheld it. Please try again.";
  }
  if (language === 'nl') {
    return 'Ik kon niet bevestigen dat mijn antwoord uitsluitend in het Nederlands is, dus ik heb het niet getoond. Probeer het opnieuw.';
  }
  return null;
}

function responseLanguageUnavailable(language) {
  if (language === 'en') return "I couldn't complete this turn. Please try again.";
  if (language === 'nl') return 'Ik kon deze beurt niet afronden. Probeer het opnieuw.';
  return '⚠';
}

function handoverHoldingAnswer(language) {
  if (language === 'en') return "I'm working on it. ";
  if (language === 'nl') return 'Ik ben ermee bezig. ';
  return '… ';
}

function localizeKeeperRecall(answer, language) {
  if (typeof answer !== 'string' || !answer.startsWith('Volgens Keeper: ')) return answer;
  const value = answer.slice('Volgens Keeper: '.length);
  if (language === 'en') return `According to Keeper: ${value}`;
  if (language === 'nl') return answer;
  return value;
}

function foregroundCapAnswer(language) {
  if (language === 'nl') return 'Deze beurt duurt te lang. Ik heb de beurt afgesloten; probeer het zo nog eens.';
  if (language === 'en') return 'This is taking too long. I ended the turn; please try again.';
  return '…';
}

async function resolveConversationResponseLanguage(owner, conversationId, readConversation) {
  if (typeof owner !== 'string' || !owner.trim()
      || typeof conversationId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(conversationId)
      || typeof readConversation !== 'function') return null;
  const conversation = await readConversation(owner, conversationId, { offset: 0 });
  const turns = Array.isArray(conversation?.messages)
    ? conversation.messages.filter(message => message?.role === 'user' && typeof message.content === 'string')
    : [];
  return resolveResponseLanguage(turns.at(-1)?.content, turns.at(-2)?.content);
}

module.exports = {
  detectResponseLanguage,
  resolveResponseLanguage,
  resolveConversationResponseLanguage,
  validateResponseLanguage,
  responseLanguageFailure,
  responseLanguageUnavailable,
  handoverHoldingAnswer,
  responseLanguageInstruction,
  localizeKeeperRecall,
  foregroundCapAnswer,
};
