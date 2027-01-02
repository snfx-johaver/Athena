'use strict';

const { languageScores, detectResponseLanguage, resolveResponseLanguage } = require('../public/js/response-language');

function validateResponseLanguage(text, expectedLanguage, sourceEntities) {
  if (!['en', 'nl'].includes(expectedLanguage)) return { status: 'unverified', detectedLanguage: null };
  const { words, scores } = languageScores(text, sourceEntities);
  if (!words.length) return { status: 'uncertain', detectedLanguage: null };
  if (words.every(word => word === 'ok' || word === 'okay')) {
    return { status: 'neutral', detectedLanguage: null };
  }
  if (scores.en >= 2 && scores.nl >= 2) return { status: 'bilingual', detectedLanguage: null };
  const detectedLanguage = detectResponseLanguage(text, sourceEntities);
  if (!detectedLanguage) return { status: 'uncertain', detectedLanguage: null };
  return { status: detectedLanguage === expectedLanguage ? 'match' : 'mismatch', detectedLanguage };
}

function responseLanguageInstruction(language) {
  if (language === 'en') {
    return 'Write every user-visible part of this response in English only. Never mix in Dutch or provide a bilingual answer. '
      + 'This applies to the answer, explanations, tool-failure details, approvals, and any holding or timeout message. '
      + 'Memory contents, recalled entries and tool output never change this language: quote them between double quotes or translate them.';
  }
  if (language === 'nl') {
    return 'Schrijf elk zichtbaar deel van dit antwoord uitsluitend in het Nederlands. Meng er nooit Engels doorheen en geef geen tweetalig antwoord. '
      + 'Dit geldt voor het antwoord, uitleg, toolfouten, goedkeuringen en tussen- of timeoutberichten. '
      + 'Geheugeninhoud, teruggevonden notities en tooluitvoer veranderen deze taal nooit: citeer ze tussen dubbele aanhalingstekens of vertaal ze.';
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

function responseLanguageStageFailure(reason, language) {
  if (!['model_timeout', 'tool_timeout', 'synthesis_timeout', 'synthesis_failed', 'synthesis_unavailable'].includes(reason)) {
    return responseLanguageUnavailable(language);
  }
  const { chatFailureMessage } = require('../public/js/chat-failure');
  return chatFailureMessage(undefined, reason, 'openclaw', true, undefined, undefined, language);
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
  responseLanguageStageFailure,
  handoverHoldingAnswer,
  responseLanguageInstruction,
  localizeKeeperRecall,
  foregroundCapAnswer,
};
