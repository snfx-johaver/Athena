'use strict';

const STEPS = new Set(['effective', 'policy_normalization', 'policy_patch', 'policy_receipt',
  'operation_policy', 'policy_snapshot', 'discovery', 'policy_effective']);
const CAUSES = new Set([
  'Invalid effective tool projection', 'Invalid effective tool access projection',
  'Session tool restriction owner receipt mismatch', 'Invalid session tool policy',
  'Invalid exact session tool cap', 'Invalid session MCP deny policy', 'Invalid session web search policy',
  'Session tool policy receipt mismatch', 'Session tool restriction lifecycle changed',
  'Invalid operation tool restriction', 'Invalid session preparation receipt',
  'Session policy snapshot unavailable', 'No exact runtime tool policy mapping',
  'Invalid discovery-only receipt', 'Effective runtime tool set exceeds the persisted cap',
]);
const GATEWAY_CODES = new Set(['INVALID_REQUEST', 'FORBIDDEN', 'UNAVAILABLE', 'MISSING_SCOPE',
  'TIMEOUT', 'MCP_DISCOVERY_FAILED', 'MCP_DISCOVERY_UNAVAILABLE', 'MCP_DISCOVERY_TIMEOUT']);
const SCOPES = new Set(['operator.read', 'operator.write', 'operator.approvals', 'operator.admin']);

// Only closed protocol values and exact local invariant messages may leave admission.
function preflightDiagnostic(error) {
  const details = error?.details;
  const diagnostic = details?.details || details;
  return {
    ...(CAUSES.has(error?.message) ? { preflightCause: error.message } : {}),
    ...(GATEWAY_CODES.has(details?.code || error?.code)
      ? { gatewayCode: details?.code || error.code } : {}),
    ...(GATEWAY_CODES.has(diagnostic?.code) ? { diagnosticCode: diagnostic.code } : {}),
    ...(diagnostic?.reason === 'session-changed' ? { diagnosticReason: 'session-changed' } : {}),
    ...(SCOPES.has(diagnostic?.missingScope) ? { missingScope: diagnostic.missingScope } : {}),
  };
}

function projectPreflightDiagnostic(result) {
  if (result?.stage !== 'preflight' || !STEPS.has(result.preflightStep)) return {};
  return {
    preflightStep: result.preflightStep,
    ...(CAUSES.has(result.preflightCause) ? { preflightCause: result.preflightCause } : {}),
    ...(GATEWAY_CODES.has(result.gatewayCode) ? { gatewayCode: result.gatewayCode } : {}),
    ...(GATEWAY_CODES.has(result.diagnosticCode) ? { diagnosticCode: result.diagnosticCode } : {}),
    ...(result.diagnosticReason === 'session-changed' ? { diagnosticReason: 'session-changed' } : {}),
    ...(SCOPES.has(result.missingScope) ? { missingScope: result.missingScope } : {}),
  };
}

module.exports = { preflightDiagnostic, projectPreflightDiagnostic };
