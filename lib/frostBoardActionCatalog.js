'use strict';

const { publicBoardDraftItem } = require('./envoyDraftContract');
const ACTIONS = Object.freeze({
  'openclaw-grid-runtime': Object.freeze([{
    id: 'grid-runtime-inspect',
    label: 'Run a fresh infrastructure inspection',
    action_label: 'Inspect now',
    detail: 'Re-check current services and return measured evidence without changing configuration.',
    suggested_action: 'Run GRID infrastructure inspection and validate each reported state.',
    capability: 'investigation.run',
    target: { type: 'agent-operation', operation: 'infrastructure.inspect' },
    payload: { scope: 'current-home-lab-runtime' },
    immediate: true,
  }]),
  'openclaw-curator-library': Object.freeze([{
    id: 'curator-library-inspect',
    label: 'Inspect library and download state',
    action_label: 'Inspect now',
    detail: 'Refresh the measured media inventory and active download evidence.',
    suggested_action: 'Run a read-only CURATOR media inspection and report unavailable providers explicitly.',
    capability: 'media.read',
    target: { type: 'agent-operation', operation: 'media.search' },
    payload: { scope: 'library-and-downloads' },
    immediate: true,
  }]),
  'openclaw-hearth-channels': Object.freeze([{
    id: 'hearth-channels-inspect',
    label: 'Inspect private channel readiness',
    action_label: 'Inspect now',
    detail: 'Check configured household messaging channels without sending a message.',
    suggested_action: 'Run a read-only HEARTH channel inspection and report pending approvals or failures.',
    capability: 'investigation.run',
    target: { type: 'agent-operation', operation: 'channels.inspect' },
    payload: { scope: 'private-messaging-readiness' },
    immediate: true,
  }]),
  'openclaw-keeper-memory': Object.freeze([{
    id: 'keeper-memory-audit',
    label: 'Audit private memory hygiene',
    action_label: 'Audit now',
    detail: 'Inspect schema, duplicate-key, provenance, and stale proposal evidence without writing memory.',
    suggested_action: 'Run a read-only KEEPER memory audit and return evidence plus proposed corrections.',
    capability: 'memory.read',
    target: { type: 'agent-operation', operation: 'memory.search' },
    payload: { scope: 'private-memory-hygiene' },
    immediate: true,
  }]),
  'aureus-mandate': Object.freeze([{
    id: 'aureus-msft-quote',
    label: 'Refresh the measured MSFT quote',
    action_label: 'Refresh quote',
    detail: 'Retrieve current price, currency, timestamp, change, and ranges from the bounded quote tool.',
    suggested_action: 'Use stock_quote for MSFT and return timestamped measured data only.',
    capability: 'market.read',
    target: { type: 'agent-operation', operation: 'market.quote' },
    payload: { symbol: 'MSFT' },
    immediate: true,
  }]),
  'pulse-mandate': Object.freeze([{
    id: 'pulse-wellbeing-inspect',
    label: 'Inspect available wellbeing signals',
    action_label: 'Inspect now',
    detail: 'Read only configured health and environment signals and identify missing sources.',
    suggested_action: 'Run a bounded PULSE wellbeing inspection without diagnosis or invented wearable data.',
    capability: 'health.read',
    target: { type: 'agent-operation', operation: 'wellbeing.inspect' },
    payload: { scope: 'configured-signals-only' },
    immediate: true,
  }]),
  'envoy-private-mandate': Object.freeze([{
    id: 'envoy-reconnection-research',
    label: 'Prepare a private reconnection research plan',
    action_label: 'Prepare plan',
    detail: 'Prepare research steps without contacting anyone or crossing into work relationship data.',
    suggested_action: 'Prepare a bounded ENVOY private relationship research plan for owner review.',
    capability: 'investigation.run',
    target: { type: 'agent-operation', operation: 'relationship.research' },
    payload: { scope: 'private-context-only' },
    immediate: false,
  }]),
});

const CANONICAL_ACTIONS = Object.freeze({
  'openclaw-grid-presentation-actions': ['grid', 'openclaw-grid-runtime'],
  'openclaw-grid-presentation-infrastructure-pulse': ['grid', 'openclaw-grid-runtime'],
  'openclaw-grid-presentation-graphs-insights': ['grid', 'openclaw-grid-runtime'],
  'openclaw-curator-presentation-media-pulse': ['curator', 'openclaw-curator-library'],
  'openclaw-hearth-presentation-communication': ['hearth', 'openclaw-hearth-channels'],
  'openclaw-keeper-presentation-knowledge-browser': ['keeper', 'openclaw-keeper-memory'],
  'openclaw-pulse-presentation-wellbeing-trends': ['pulse', 'pulse-mandate'],
  'openclaw-envoy-presentation-social-engagement': ['envoy', 'envoy-private-mandate'],
});
const LEGACY_OWNERS = Object.freeze({
  'openclaw-grid-runtime': 'grid',
  'openclaw-curator-library': 'curator',
  'openclaw-hearth-channels': 'hearth',
  'openclaw-keeper-memory': 'keeper',
  'aureus-mandate': 'aureus',
  'pulse-mandate': 'pulse',
  'envoy-private-mandate': 'envoy',
});

function catalogActionItems(board) {
  const draft = publicBoardDraftItem(board);
  if (draft) return [draft];
  let slug = String(board && board.slug || '').trim().toLowerCase();
  const canonical = CANONICAL_ACTIONS[slug];
  if (canonical) {
    if (board.agent_key !== canonical[0] || board.visibility !== 'private') return [];
    slug = canonical[1];
  }
  const runtime = String(board && board.metadata && board.metadata.action_runtime || '').trim().toLowerCase();
  if (runtime !== 'openclaw' || !ACTIONS[slug] || board.agent_key !== LEGACY_OWNERS[slug]) return [];
  return ACTIONS[slug].map((item) => structuredClone(item));
}

module.exports = { ACTIONS, CANONICAL_ACTIONS, catalogActionItems };
