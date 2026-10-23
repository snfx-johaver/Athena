'use strict';

const { PERSONAS } = require('./personas.cjs');

const definitions = {
  sentinel: [['risk-assurance', 'Risk & Assurance'], ['boundary-watch', 'Boundary Watch']],
  curator: [['media-pulse', 'Media Pulse']],
  grid: [['infrastructure-pulse', 'Infrastructure Pulse'], ['graphs-insights', 'Graphs & Insights']],
  hearth: [['household-pulse', 'Household Pulse'], ['communication', 'Communication']],
  atlas: [['cto-pulse', 'CTO Pulse'], ['learning-readiness', 'Learning & Readiness']],
  nexus: [['daily-brief', 'Daily Brief'], ['open-loops', 'Open Loops']],
  hub: [],
  forge: [['build-delivery', 'Build & Delivery'], ['repository-status', 'Repository Status']],
  aureus: [['wealth-risk', 'Wealth & Risk']],
  pulse: [['wellbeing-trends', 'Wellbeing Trends']],
  envoy: [['draft-queue', 'Draft Queue'], ['social-engagement', 'Social Engagement'], ['events-appearances', 'Events & Public Appearances']],
  keeper: [['database-health', 'Database Health'], ['source-coverage', 'Missing Connections & Data'], ['knowledge-browser', 'Knowledge Source Browser']],
};

const deferredWork = {
  hub: ['Team Pulse & 1:1 Preparation', 'Hub Progress', 'Personal Goals'],
  aureus: ['Work AI Spend'],
};

const AUTOMATIONS = Object.freeze(PERSONAS.map(persona => Object.freeze({
  id: `frost-private-${persona.id}-boards`,
  persona: persona.id,
  actingAgent: 'main',
  enabled: false,
  schedule: null,
  boards: Object.freeze(definitions[persona.id].map(([id, title]) => Object.freeze({ id, title }))),
  deferredWorkBoards: Object.freeze(deferredWork[persona.id] || []),
})));

function buildNativeAutomation(personaId, { cron, timeZone = 'Europe/Amsterdam' } = {}) {
  const automation = AUTOMATIONS.find(entry => entry.persona === personaId);
  if (!automation) throw new Error('Unknown automation persona');
  if (!automation.boards.length) throw new Error('Work-only automation remains deferred');
  if (typeof cron !== 'string' || !cron.trim() || cron.length > 256 || /[\r\n]/.test(cron)) {
    throw new Error('An explicit native cron expression is required');
  }
  new Intl.DateTimeFormat('en', { timeZone }).format();
  const message = [
    'You are Frost, OpenClaw native main, performing a private/home board refresh.',
    'Read current FROST.md, VOICE.md, PERSONAS.json and AUTOMATIONS.json from your workspace.',
    `Use ${personaId.toUpperCase()} as context, not a separate authority or mandatory worker.`,
    'Use configured private sources only. Work/Scout systems remain out of scope.',
    'Read evidence and prepare board content; this refresh does not authorize sending messages, publishing externally, transactions or estate changes.',
    'Keep current observations separate from remembered facts. Preserve source and observation time. Show unavailable or stale sources explicitly, never as a healthy empty result.',
    'Update each following durable board through presentation_publish_board. The persona is its topical grouping; the actual acting agent remains main.',
    ...automation.boards.map(board => `persona=${personaId}; boardId=${board.id}; title=${board.title}`),
    'Confirm each returned board identity and publication result. Report any unconfirmed update, do not claim completion for all boards after only some succeed.',
    'Do not create new schedules or fall back to sending chat/channel announcements.',
  ].join('\n');
  return {
    ...automation,
    schedule: { cron: cron.trim(), timeZone },
    nativeArguments: [
      'cron', 'add', '--agent', 'main', '--session', 'isolated',
      '--declaration-key', automation.id, '--name', automation.id,
      '--cron', cron.trim(), '--tz', timeZone, '--disabled', '--no-deliver',
      '--message', message,
    ],
  };
}

module.exports = { AUTOMATIONS, buildNativeAutomation };
