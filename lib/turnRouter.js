'use strict';

const { normalizeTranscript } = require('../integrations/openclaw/snfx-board-publisher/transcript-normalization.cjs');
const { clockQueryKind } = require('./frostClock');
const { parseIntent } = require('./householdFastPath');
const { weatherLanguage } = require('./weather');
const { memoryRequest } = require('./nativeMemory');
const { isNamedListRequest } = require('./todoRequest');

function normalize(text) {
  return normalizeTranscript(text, { removeFillers: true }).replace(/[’‘]/g, "'")
    .replace(/\b(?:uh|um|erm)\b/g, ' ')
    .replace(/[,.!?]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

function readWidgetRequest(text) {
  const normalized = normalize(text);
  const command = /^(?:show|open|toon)\s+(.+)$/.exec(normalized)
    || /^laat\s+(.+)\s+zien$/.exec(normalized);
  const match = command && /^(?:(?:the|my|het|de|mijn)\s+)?(weather|weer|calendar|agenda|kalender|to do|todo|lights|lampen|lichten)(?:\s+widget)?$/.exec(command[1]);
  if (!match) return null;
  return {
    weather: ['weather', 'weather'], weer: ['weather', 'weather'],
    calendar: ['calendar-read', 'calendar'], agenda: ['calendar-read', 'calendar'],
    kalender: ['calendar-read', 'calendar'],
    'to do': ['todo-read', 'microsoft-todo'], todo: ['todo-read', 'microsoft-todo'],
    lights: ['household-state', 'lights'], lampen: ['household-state', 'lights'],
    lichten: ['household-state', 'lights'],
  }[match[1]];
}

function classifyTurn(text) {
  const normalized = normalize(text);
  if (!normalized) return { agentId: 'frost', route: 'frost', reason: 'empty-normalized-turn' };
  // Before any keyword rule: "remember my tasks are due Friday" is not a To Do read, and
  // "what did I say about the meeting" is not a calendar read.
  const memory = memoryRequest(text);
  if (memory?.kind === 'remember') {
    return { agentId: 'frost', route: 'frost', reason: 'native-memory-remember' };
  }
  if (memory?.kind === 'recall') return { agentId: 'fast-path', route: 'fast-path', reason: 'keeper-recall' };
  const widgetRequest = readWidgetRequest(text);
  if (widgetRequest) return { agentId: 'fast-path', route: 'fast-path', reason: widgetRequest[0] };
  if (/^(?:summari[sz]e my day|vat mijn dag samen)(?: please| alsjeblieft)?$/.test(normalized)) {
    return { agentId: 'fast-path', route: 'fast-path', reason: 'day-summary' };
  }
  const question = /\b(?:what|what's|which|how|any|do i have|have i|is|are|show|check|read|wat|welke|hoe|heb ik|zijn|staat|staan|toon|lees|bekijk)\b/.test(normalized)
    || /^(?:list|lijst)\b/.test(normalized);
  const todoWrite = /\b(?:add|create|complete|delete|remove|update|change|mark|voeg|maak|voltooi|verwijder|wijzig)\b/.test(normalized);
  if ((question || /\b(?:unread|ongelezen)\b/.test(normalized))
      && /\b(?:mails?|e-?mails?|inbox|postvak)\b/.test(normalized)) {
    return { agentId: 'fast-path', route: 'fast-path', reason: 'mail-read' };
  }
  if (!todoWrite && isNamedListRequest(normalized)
      || (question || !todoWrite && /\b(?:my|mijn)\b/.test(normalized))
      && /\b(?:to[ -]?do[ -]?(?:lijst|list)?|tasks?|task list|taken|takenlijst)\b/.test(normalized)) {
    return { agentId: 'fast-path', route: 'fast-path', reason: 'todo-read' };
  }
  if (question && /\b(?:calendar|agenda|kalender|schedule|events?|meetings?|appointments?|afspraken?|vergaderingen?)\b/.test(normalized)) {
    return { agentId: 'fast-path', route: 'fast-path', reason: 'calendar-read' };
  }
  if (question && /\b(?:lights?|lampen?|lichten|switches|schakelaars|sensors?|covers?|locks?|rolgordijnen|deurslot)\b/.test(normalized)) {
    return { agentId: 'fast-path', route: 'fast-path', reason: 'household-state' };
  }
  if (question && /\b(?:weather|forecast|weer|weersverwachting|regen|regenen)\b/.test(normalized)) {
    return { agentId: 'fast-path', route: 'fast-path', reason: 'weather' };
  }
  if (/\b(?:calendar|agenda|schedule|event|meeting|appointment)\b/.test(normalized)
      && /\b(?:add|create|schedule (?:a|an)|delete|cancel|move|reschedule|change|update|remove|book|plan|remind|maak|voeg|verwijder|annuleer|verplaats|wijzig)\b/.test(normalized)) {
    return { agentId: 'frost', route: 'frost', reason: 'tool-or-multi-step' };
  }
  if (/^(hello|hi|hey|hallo|hoi|good morning|good afternoon|good evening|good night|thanks|thank you|how are you|goodbye|see you later|have a nice day)\b/.test(normalized)) {
    return { agentId: 'fast-path', route: 'fast-path', reason: 'greeting' };
  }
  if (clockQueryKind(text)
      || /^(what(?:'s| is) the time|what time is it|tell me the time|current time)\b/.test(normalized)
      || /\b(?:time|clock)\b/.test(normalized) && /\b(?:now|current|is it)\b/.test(normalized)) {
    return { agentId: 'fast-path', route: 'fast-path', reason: 'clock' };
  }
  const calendarIntent = parseIntent(text);
  if (calendarIntent?.kind === 'calendar' && (
    /^(what(?:'s| is) on my calendar|calendar|what(?:'s| is) my schedule|what(?:'s| is) on the schedule)\b/.test(normalized)
      || /\b(?:calendar|agenda|kalender|schedule)\b/.test(normalized)
        && /\b(?:today|tomorrow|this week|next|vandaag|morgen|overmorgen|volgende)\b/.test(normalized)
      || /\bnext (?:event|appointment|meeting)\b/.test(normalized)
      || /^heb ik (?:vandaag|morgen|overmorgen) (?:nog )?(?:een |[a-z]+ )?afspraken?$/.test(normalized)
      || /^do i have (?:any )?(?:events|appointments|meetings) (?:today|tomorrow)$/.test(normalized))) {
    return { agentId: 'fast-path', route: 'fast-path', reason: 'calendar-read' };
  }
  if (question && /\b(?:office|room|inside|kantoor|area)\b/.test(normalized)
      && /\b(?:temperature|warm|cold|degrees|hot)\b/.test(normalized)) {
    return { agentId: 'fast-path', route: 'fast-path', reason: 'household-temperature' };
  }
  const householdIntent = parseIntent(text);
  if (householdIntent?.action === 'state'
      && ['light', 'climate', 'switch', 'cover', 'lock', 'sensor', 'media'].includes(householdIntent.kind)) {
    return { agentId: 'fast-path', route: 'fast-path', reason: 'household-state' };
  }
  if (weatherLanguage(text) || /\b(?:weather|forecast|rain|raining|umbrella|wet|sunny|snow|wind|windy|cold|warm|hot|degrees|temperature outside)\b/.test(normalized)
      && /\b(?:now|today|tonight|tomorrow|this afternoon|this evening)\b/.test(normalized)
      || /^(?:what(?:'s| is) the weather|how(?:'s| is) the weather|weather)\b/.test(normalized)) {
    return { agentId: 'fast-path', route: 'fast-path', reason: 'weather' };
  }
  if (/^(?:remember|keeper|recall|who is|what is the approved fact)\b/.test(normalized)
      || /\b(?:keeper recall|approved fact)\b/.test(normalized)) {
    return { agentId: 'fast-path', route: 'fast-path', reason: 'keeper-recall' };
  }
  if (/\b(?:turn on|turn off|switch|dim|brighten|lock|unlock|open|close|device|light|lamp|thermostat|office|room)\b/.test(normalized)
      || /\b(?:calendar|mail|email|web|search|keep(?:er)?|remember|fact|plan|conflict|compare|create|send|write|delete)\b/.test(normalized)
      || /\b(?:and then|after that|multi|step)\b/.test(normalized)) {
    return { agentId: 'frost', route: 'frost', reason: 'tool-or-multi-step' };
  }
  return { agentId: 'frost', route: 'frost', reason: 'chat' };
}

function householdReadFailure(language) {
  return language === 'nl'
    ? 'Ik kan de status van het huis niet controleren: de uitleesstap is niet beschikbaar.'
    : 'I cannot check the home state: the read stage is unavailable.';
}

const READ_REASONS = new Set(['calendar-read', 'mail-read', 'todo-read', 'day-summary', 'weather',
  'household-state', 'household-temperature']);

function createFastPathHandler({ clockFastPath, readOnlyFastPath }) {
  return async (route, text, options) => {
    if (READ_REASONS.has(route.reason)) {
      const result = typeof readOnlyFastPath === 'function'
        ? await readOnlyFastPath(route, text, options) : null;
      return result?.text ? result : { text: require('./frostReadOnly').unavailable(route.reason, options?.language) };
    }
    if (route.reason === 'clock') return clockFastPath(text, options);
    return null;
  };
}

module.exports = { normalize, readWidgetRequest, classifyTurn, createFastPathHandler, householdReadFailure, READ_REASONS };
