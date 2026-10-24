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
  keeper: [['database-health', 'Database Health'], ['source-coverage', 'Missing Connections & Data'], ['knowledge-browser', 'Knowledge Source Browser'], ['boundaries-policies', 'Boundries and policies']],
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
    'Discover presentation_catalog and presentation_publish_board by their exact tool names with tool_search, then read the catalogue and publication schema before collecting evidence. Tool search finds tools, not skills; read a needed skill only at its listed location. Do not invent a healthcheck or diagram tool for this refresh.',
    'When a required tool is deferred, invoke it only through the declared tool_call wrapper using the exact id returned by tool_search; never call a deferred function name directly. Pass args as an object matching the discovered schema, including nested objects such as executive; never encode an object as a JSON string.',
    'If a tool search returns no matches, do not repeat that query. Try one different capability-specific query, then mark that source unavailable and continue with other evidence. Never loop on a missing tool or missing file.',
    `Use ${personaId.toUpperCase()} as context, not a separate authority or mandatory worker.`,
    'Use configured private sources only. Work/Scout systems remain out of scope.',
    'Read evidence and prepare board content; this refresh does not authorize sending messages, publishing externally, transactions or estate changes.',
    'Keep current observations separate from remembered facts. Preserve source and observation time. Show unavailable or stale sources explicitly, never as a healthy empty result.',
    'AUTOMATIONS.json describes intended outputs, not live scheduler state. Native automations list may be restricted to the current job or caller; total and hasMore describe that visible scope, not the whole Gateway. A one-job result does not prove other jobs are disabled or absent. Report estate-wide schedule coverage as unknown unless a current explicitly Gateway-wide read-only inventory is available; do not widen authority or change schedules to obtain it.',
    'Publish each following durable board by calling tool_call with the exact discovered publisher ID and an object-shaped args value matching its schema; do not call presentation_publish_board directly. The persona is its topical grouping; the actual acting agent remains main.',
    ...automation.boards.map(board => `persona=${personaId}; boardId=${board.id}; title=${board.title}`),
    ...(personaId === 'keeper' ? [
      'For Boundries and policies, actively inspect current accessible configuration, native runtime/tool availability, integration permissions and maintained policy sources on every refresh; do not merely repeat yesterday or this prompt.',
      'Cover the whole configured estate: Frost/OpenClaw, SNFX/browser/voice, Keeper/data, models/providers, tools/MCP, workers, schedules, messaging/social, home/network/infrastructure and the Scout/work separation. Use existing read-only inventory; do not access work content to fill a coverage gap.',
      'The main product is a current register of ALL observed boundaries, policies, security restrictions and guidelines, including ordinary, intentional, healthy and unchanged ones. Do not filter the register to problems, changes, risks or items needing attention.',
      'Include authentication and access, read/write limits, approval requirements, disabled capabilities, privacy/data separation, network exposure, retention and recovery/replay constraints. Also include non-security guidance: identity and voice, persona/worker use, model selection, communication, evidence/freshness and automation conventions.',
      'Keep it human, simple and executive: lead with the current rules and what they mean in everyday use. Put a concise grouped inventory in the board overview using source_sections.detail for each area, not just links or issue counts. Put the full item-by-item register in body_md as a compact table: Area | Current rule or guideline | Everyday impact | Why / who set it | Evidence / last checked. Keep unchanged rules visible every day.',
      'Follow the current inventory with separate short sections for changes since the previous board and decisions or simplifications worth considering. These are secondary sections, not a substitute for the register. Executive items can highlight exceptions, but an empty items list never means there are no rules.',
      'Distinguish user decisions, existing platform requirements, assistant-added choices and unknown origins. Flag unnecessary friction as a recommendation, not a new rule. This board reports controls; it does not create, tighten, relax or enforce them.',
      'Always show coverage: what was inspected, what could not be inspected and what remains unknown or stale. Never call the inventory complete across the estate when any area is uninspected. Do not turn missing evidence into no restrictions.',
      'AUTOMATIONS.json is an output catalogue, not live enabled/schedule state. Read the native automations inventory for actual activation and cadence; do not infer disabled jobs from the catalogue defaults. Attribute policy origin only when documented; configuration presence alone does not prove the user requested it.',
      'Use executive metadata v1 with a useful headline, as_of, stale_after at the next daily refresh, concise items and source_sections for each area. Use stable item IDs. Keep technical evidence in body_md; do not publish credentials, tokens, secret references, private account details or raw configuration.',
      'Executive format example (replace all example text/times with observations): {"schema_version":1,"headline":"Current rules at a glance","as_of":"2026-10-23T06:00:00Z","stale_after":"2026-10-24T06:00:00Z","items":[],"source_sections":[{"id":"native-runtime","label":"Frost and OpenClaw","source":"Current native settings and guidance","state":"available","detail":"Plain-English current rules and guidelines, including those working as intended.","observed_at":"2026-10-23T06:00:00Z"}]}. Optional executive items use id,type,title,detail,status,priority, not label or severity. The version field is schema_version, not version.',
    ] : []),
    'Confirm each returned board identity and publication result against the exact persona and boardId listed above. A persisted result for another persona or a job-name board is not completion of any requested board. Report any unconfirmed update, do not claim completion for all boards after only some succeed.',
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
