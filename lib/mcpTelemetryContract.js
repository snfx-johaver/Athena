'use strict';

const CONNECTOR_TARGETS = Object.freeze([
  { id: 'whatsapp', label: 'WhatsApp', pattern: /\bwhats\s*app\b|\bwhatsapp\b/i },
  { id: 'signal', label: 'Signal', pattern: /\bsignal\b/i },
]);

const LIVE_STATUS_PATTERN =
  /\b(?:accessible|available|connected|connection|configured|down|enabled|health|healthy|online|operational|ready|readiness|reachable|running|status|up|working)\b/i;
const CURRENT_TIME_PATTERN = /\b(?:at the moment|currently|now|right now)\b/i;
const INSTRUCTIONAL_PATTERN = /\b(?:how|where|when|why)\s+(?:can|could|do|does|should|would)\b/i;

function connectorTelemetryToolRequirement(text) {
  const value = String(text || '');
  const target = CONNECTOR_TARGETS.find(candidate => candidate.pattern.test(value));
  if (!target || INSTRUCTIONAL_PATTERN.test(value)) {
    return { mode: 'optional', namespaces: [], evidence: null };
  }
  const readIntent = value.replace(
    /\b(?:do not|don't)\s+(?:send|change|modify|delete)(?:\s+or\s+(?:send|change|modify|delete))*\s+anything\b/gi,
    '',
  );
  if (target.id === 'whatsapp' && /\b(?:messages?|chats?|conversations?)\b/i.test(value)
      && /\b(?:check|read|summari[sz]e|summary|show|list|latest|last|unread)\b/i.test(value)
      && !/\b(?:send|delete|remove|forward|publish|post|mark|archive|mute|block|disconnect|authenticate)\b/i.test(readIntent)
      && !/\b(?:do not|don't|never)\b|["`]|^\s*(?:explain|describe)\b/i.test(readIntent)
      && !/\b(?:ask|delegate|tell)\s+(?:[a-z]+\s+)?to\b/i.test(value)) {
    return {
      mode: 'required',
      capability: 'message-read',
      connector: target.id,
      label: target.label,
      namespaces: [target.id],
      toolNames: ['whatsapp__list_chats', 'whatsapp__list_messages', 'whatsapp__search_messages'],
      evidenceToolNames: /\bmessages?\b/i.test(value)
        ? ['whatsapp__list_messages', 'whatsapp__search_messages']
        : ['whatsapp__list_chats', 'whatsapp__list_messages', 'whatsapp__search_messages'],
      evidence: 'successful_tool_result',
    };
  }
  const hasLiveStatus = LIVE_STATUS_PATTERN.test(value);
  const asksForCheck = /\b(?:check|confirm|verify)\b/i.test(value);
  const asksCurrentState = /\b(?:is|are)\b/i.test(value) && hasLiveStatus;
  const asksForStatus = /\bwhat(?:'s| is)\b/i.test(value) && hasLiveStatus;
  const asksWhetherUsableNow = /\bcan\s+(?:i|we)\s+use\b/i.test(value)
    && CURRENT_TIME_PATTERN.test(value);
  if ((!asksForCheck || /\b(?:messages?|chats?|conversations?)\b/i.test(value))
      && !asksCurrentState && !asksForStatus && !asksWhetherUsableNow) {
    return { mode: 'optional', namespaces: [], evidence: null };
  }
  return {
    mode: 'required',
    capability: 'connector-telemetry',
    connector: target.id,
    label: target.label,
    namespaces: [target.id],
    evidence: 'successful_tool_result',
  };
}

function catalogueSatisfiesRequirement(catalogue, requirement) {
  if (!requirement || requirement.mode !== 'required') return true;
  const namespaces = new Set(requirement.namespaces || []);
  const evidenceTools = requirement.evidenceToolNames || requirement.toolNames;
  return (catalogue && catalogue.tools || []).some(tool =>
    namespaces.has(String(tool && tool.name || '').split('__')[0].toLowerCase())
      && (!evidenceTools || evidenceTools.includes(tool.name)));
}

function connectorRequirementProfiles(requirement) {
  return requirement.capability === 'message-read' ? ['whatsapp-message-read'] : ['communications-read'];
}

function publicUnavailableReason(catalogue) {
  if (!catalogue || catalogue.reason === 'cancelled') return 'cancelled';
  const reasons = [
    catalogue.reason,
    ...(Array.isArray(catalogue.errors) ? catalogue.errors.map(error => error && error.reason) : []),
  ].filter(Boolean);
  if (reasons.includes('timeout')) return 'timeout';
  if (!catalogue.reason
      && (!catalogue.tools || catalogue.tools.length === 0)
      && (!catalogue.errors || catalogue.errors.length === 0)) return 'no_matching_tools';
  return 'unavailable';
}

function sse(payload) {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function unavailableTelemetryFrames(requirement, catalogue, options = {}) {
  const reason = publicUnavailableReason(catalogue);
  if (!requirement || requirement.mode !== 'required' || reason === 'cancelled') return [];
  const message = requirement.capability === 'message-read'
    ? `The requested ${requirement.label} messages could not be verified from the authorized read tools. `
      + 'No message summary or completed read is being claimed.'
    : `Live ${requirement.label} status is unavailable because the authorized connector `
      + 'telemetry tool could not be reached. No connection status is being asserted.';
  return [
    sse({
      snfx: {
        mcp: {
          type: 'unavailable',
          capability: requirement.capability,
          connector: requirement.connector,
          requiredNamespaces: requirement.namespaces,
          evidence: requirement.evidence,
          reason,
          toolAttempted: options.toolAttempted === true,
          receipt: null,
        },
      },
    }),
    sse({ choices: [{ index: 0, delta: { content: message }, finish_reason: null }] }),
    sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
    'data: [DONE]\n\n',
  ];
}

module.exports = {
  catalogueSatisfiesRequirement,
  connectorTelemetryToolRequirement,
  connectorRequirementProfiles,
  publicUnavailableReason,
  unavailableTelemetryFrames,
};
