'use strict';

const CONNECTOR_TARGETS = Object.freeze([
  { id: 'whatsapp', label: 'WhatsApp', pattern: /\bwhats\s*app\b|\bwhatsapp\b/i },
  { id: 'signal', label: 'Signal', pattern: /\bsignal\b/i },
]);

const LIVE_STATUS_PATTERN =
  /\b(?:accessible|available|connected|connection|configured|enabled|health|healthy|online|ready|readiness|reachable|running|status|working)\b/i;

function connectorTelemetryToolRequirement(text) {
  const value = String(text || '');
  if (!LIVE_STATUS_PATTERN.test(value)) {
    return { mode: 'optional', namespaces: [], evidence: null };
  }
  const target = CONNECTOR_TARGETS.find(candidate => candidate.pattern.test(value));
  return target
    ? {
      mode: 'required',
      capability: 'connector-telemetry',
      connector: target.id,
      label: target.label,
      namespaces: [target.id],
      evidence: 'successful_tool_result',
    }
    : { mode: 'optional', namespaces: [], evidence: null };
}

function catalogueSatisfiesRequirement(catalogue, requirement) {
  if (!requirement || requirement.mode !== 'required') return true;
  const namespaces = new Set(requirement.namespaces || []);
  return (catalogue && catalogue.tools || []).some(tool =>
    namespaces.has(String(tool && tool.name || '').split('__')[0].toLowerCase()));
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
  const message = `Live ${requirement.label} status is unavailable because the authorized connector `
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
  publicUnavailableReason,
  unavailableTelemetryFrames,
};
