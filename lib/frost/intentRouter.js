'use strict';

const { parseLightCommand } = require('./lightRouter');

const CLASSIFIER_CATEGORIES = Object.freeze(['general', 'energy', 'weather', 'time', 'current', 'nexus']);
const DEVICE = /\b(?:lights?|lamps?|\w*lamp(?:en)?|\w*verlichting|thermostaat|thermostat|heating|verwarming|fans?|ventilator|blinds?|shutters?|gordijnen?|rolluiken?)\b/i;
const NEGATED = /\b(?:don't|do not|never|niet|nooit|without|zonder|if|als|would|could|zou|explain|uitleg|voorbeeld|example|translate|vertaal|say|zeg|quote)\b/i;
const PROTECTED = /\b(?:unlock|ontgrendel|ontsluit|alarm|sloten?|locks?|scripts?|scenes?)\b/i;
const PROTECTED_NO_SCENE = /\b(?:unlock|ontgrendel|ontsluit|alarm|sloten?|locks?|scripts?)\b/i;

function ruleIntent(text) {
  const value = String(text || '').trim();
  const result = category => ({ category, decidedBy: 'rule', confidence: 1 });
  if (/^(?:please\s+|graag\s+)?(?:ask|use|start|run|launch|open|vraag|gebruik|start|open)\s+(?:the\s+|de\s+)?(?:agent|code|forge)\b/i.test(value)
      || /\b(?:in (?:the )?background|op de achtergrond)\b/i.test(value)) return result('agent');
  if (/\bnexus\b/i.test(value) && /\b(?:brief|briefing|overzicht|samenvatting)\b/i.test(value)) return result('nexus');
  if (/\b(?:energy|energie(?:verbruik)?|electricity|elektriciteit|stroomverbruik|verbruik|kwh)\b/i.test(value)) return result('energy');
  if (/\b(?:weather|forecast|weer|weersverwachting|regen|rain|outside temperature|temperatuur buiten)\b/i.test(value)) return result('weather');
  if (/\b(?:what time|hoe laat|welke dag|which day|today's date|datum vandaag|current time|tijd in|time in)\b/i.test(value)) return result('time');
  if (/\b(?:ajax|president|premier|prime minister|news|nieuws|latest|laatste|uitslag|match|wedstrijd|who is (?:the )?(?:current|king)|wie is (?:de )?(?:huidige|koning))\b/i.test(value)) return result('current');
  const imperative = /^(?:(?:hey\s+)?(?:frost|athena)[,!:]?\s+)?(?:(?:please|graag|wil je)\s+)?(?:turn|switch|set|dim|open|close|raise|lower|zet|doe|schakel|dim|open|sluit|verhoog|verlaag)\b/i.test(value);
  // Registry-driven light control: no device noun is required because targets
  // resolve live from Home Assistant. Locks, alarms and scripts stay protected.
  if (!NEGATED.test(value) && !PROTECTED_NO_SCENE.test(value) && parseLightCommand(value)) {
    return { ...result('device'), lights: true };
  }
  if (imperative && !NEGATED.test(value) && (DEVICE.test(value) || PROTECTED.test(value))) {
    return { ...result('device'), protected: PROTECTED.test(value) };
  }
  // Observations and quoted/hypothetical commands cannot gain an actuating route.
  if (DEVICE.test(value) || NEGATED.test(value)) return result('general');
  if (/^(?:hi|hello|hoi|hallo|thanks|thank you|bedankt|dank je)[.!?]*$/i.test(value)
      || /^(?:explain|tell me|leg uit|vertel|what is|wat is)\b/i.test(value)) return result('general');
  return null;
}

async function decideIntent(text, classify) {
  const rule = ruleIntent(text);
  if (rule) return rule;
  const decision = await classify(text);
  if (!decision || !CLASSIFIER_CATEGORIES.includes(decision.category)
      || !Number.isFinite(decision.confidence) || decision.confidence < 0 || decision.confidence > 1) {
    throw new Error('Intent classifier unavailable');
  }
  return { category: decision.category, confidence: decision.confidence, decidedBy: 'classifier' };
}

function turnMessages(transcript, history, data) {
  // Only prior user questions are retained: old tool results and model claims
  // cannot masquerade as fresh evidence for a new question.
  const questions = (Array.isArray(history) ? history : [])
    .filter(message => message?.role === 'user' && typeof message.content === 'string')
    .slice(-3).map(message => message.content.slice(0, 1000));
  return [
    { role: 'system', content: 'Answer the current question directly in its language, in one or two sentences. '
      + 'No delegation, no background work and no tools. Earlier questions are reference only, not current facts. '
      + 'For current facts use ONLY THIS TURN DATA; do not use remembered officeholders or sports results. '
      + 'Name the supplied source. If the data does not answer the question, say it is unavailable. '
      + 'Never repeat an earlier answer to a different question.' },
    { role: 'user', content: JSON.stringify({ earlierQuestions: questions,
      currentQuestion: transcript, thisTurnData: data ?? null }) },
  ];
}

module.exports = { ruleIntent, decideIntent, turnMessages, CLASSIFIER_CATEGORIES };
