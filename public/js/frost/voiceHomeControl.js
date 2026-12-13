(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FrostVoiceHomeControl = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';

  const forbidden = /(?:^|[^\p{L}\p{N}_])(?:lock|locks|locked|unlock|alarm|alarms|door|doors|garage|garages|gate|gates|slot|sloten|vergrendel|ontgrendel|deur|deuren|garagedeur|poort|poorten|alarmcentrale)(?=$|[^\p{L}\p{N}_])/iu;
  const unsafe = /(?:^|[^\p{L}\p{N}_])(?:and|or|then|also|en|of|daarna|ook|not|never|niet|nooit|turn|switch|set|dim|zet|schakel|doe|unlock|open|close|start|stop|what|which|how|are|is|was|were|status|welke|wat|hoe|zijn|staat|staan)(?=$|[^\p{L}\p{N}_])/iu;
  const targetKind = /(?:^|[^\p{L}\p{N}_])(?:lights?|lamps?|lampen|licht(?:en)?|verlichting|switch(?:es)?|schakelaar|schakelaars|plugs?|stopcontact(?:en)?|office|kantoor|kitchen|keuken|bedroom|slaapkamer|living|woonkamer|hallway|hal|bathroom|badkamer)(?=$|[^\p{L}\p{N}_])/iu;
  const pronoun = /^(?:it|them|that|those|het|hem|haar|ze|die)(?:\s+(?:again|weer|opnieuw))?$/i;

  function classify(text) {
    if (typeof text !== 'string' || text.length > 200 || /[\u0000-\u001f\u007f]/.test(text)) return null;
    const original = text.trim();
    if (!original || forbidden.test(original)) return null;
    const input = original.replace(/[.!?]+$/, '').trim().toLowerCase();
    let match = input.match(/^(?:(?:please|can you|could you|would you)\s+)?(?:turn|switch)\s+(on|off)\s+(.+?)(?:\s+again)?$/i);
    let action, target;
    if (match) [, action, target] = match;
    else if ((match = input.match(/^(?:(?:please|can you|could you|would you)\s+)?(?:turn|switch)\s+(.+?)\s+(on|off)(?:\s+again)?$/i))) {
      [, target, action] = match;
    } else if ((match = input.match(/^(?:(?:wil je|kun je|kan je|graag)\s+)?(?:zet|doe|schakel)\s+(.+?)\s+(aan|uit)(?:\s+(?:weer|opnieuw))?$/i))) {
      [, target, action] = match;
    } else if ((match = input.match(/^(.+?)\s+(on|off|aan|uit)$/i))) {
      [, target, action] = match;
    } else if ((match = input.match(/^(?:(?:please|can you|could you|would you)\s+)?dim\s+(.+?)(?:\s+(?:to|naar)\s+(\d{1,3})\s*(?:%|percent|procent))?$/i))) {
      target = match[1]; action = 'dim';
      if (match[2] !== undefined && Number(match[2]) > 100) return null;
    } else if ((match = input.match(/^(?:(?:please|can you|could you|would you)\s+)?set\s+(.+?)\s+to\s+(\d{1,3})\s*(?:%|percent|procent)$/i))) {
      target = match[1]; action = 'set';
      if (Number(match[2]) > 100) return null;
    } else return null;
    if (pronoun.test(target)) return { kind: 'followup', action: action.toLowerCase(), text: original };
    if (!target || target.length > 80 || !/^[\p{L}\p{N}\s'-]+$/u.test(target)
        || unsafe.test(target) || forbidden.test(target) || !targetKind.test(target)) return null;
    return { kind: 'control', action: action.toLowerCase(), target, text: original };
  }

  return { classify };
}));
