'use strict';

const {
  executionPrompt, executionReceiptPolicy, executionRequestForTask, gridOperationForObjective,
  parseExecutionResult, validateExecutionGrounding,
} = require('./agentExecutionContracts');
const { sourceRequestPolicy } = require('../public/js/frost/sourcePolicy');

const UNIFI_TOOLS = Object.freeze({
  network: 'unifi_network__read',
  protect: 'unifi_protect__read',
});

const UNIFI_OPERATIONS = Object.freeze({
  network: Object.freeze(['health', 'devices', 'clients', 'networks']),
  protect: Object.freeze(['health', 'cameras']),
});

function unifiToolContract(toolNames) {
  const lines = toolNames.map(name => {
    const domain = name.replace(/^unifi_/, '').replace(/__read$/, '');
    return `${name}: operation is one of ${UNIFI_OPERATIONS[domain].join(', ')}`;
  });
  return 'UniFi read tool contract. Every call must include arguments {"operation": "<name>"}; '
    + 'a call without arguments is rejected. If invoked through tool_call, pass args {"operation": "<name>"}. '
    + 'Call each needed operation once, then answer only from the returned data. '
    + 'Results from earlier turns are stale: read each needed operation in this turn even if earlier results exist in the conversation. '
    + 'In the final receipt, evidence must list "tool:<exact tool name>" for each tool whose read succeeded; an empty evidence array is rejected. '
    + lines.join('; ') + '.';
}

function unifiRouteDecision(text) {
  const value = sourceRequestPolicy(text).requestText;
  if (/^\s*(?:please\s+)?(?:do not|don't|never|explain|translate|rewrite|quote)\b/i.test(value)) return null;
  const householdNetworkRead = /\b(?:my|our)\s+network\b/i.test(value)
    && /\b(?:status|health|devices|clients|connected|online)\b/i.test(value)
    && !/\b(?:restart|reboot|disconnect|disable|enable|configure|delete|change|set)\b|\bturn\s+off\b/i.test(value)
    && !/\b(?:explain|hypothetical|example|do not|don't|without)\b/i.test(value);
  if (!householdNetworkRead
      && !/\b(?:unifi|unify|dream\s*wall)\b|\b(?:network|protect)__|\bunifi_(?:network|protect)__/i.test(value)) {
    return null;
  }
  const protect = /\bprotect\b|unifi_protect__/i.test(value);
  const network = /\bnetwork\b|unifi_network__/i.test(value) || !protect;
  const domains = [network && 'network', protect && 'protect'].filter(Boolean);
  return {
    route: 'unifi', provider: 'openclaw', agentId: 'grid',
    capabilityProfiles: domains.map(domain => `${domain}-read`),
    toolNames: domains.map(domain => UNIFI_TOOLS[domain]),
  };
}

async function runUnifiTurn({ text, sessionId, run, ...options }) {
  const decision = unifiRouteDecision(text);
  if (!decision) throw new Error('A UniFi objective is required');
  const operation = gridOperationForObjective(text);
  const normalized = executionRequestForTask('grid', 'openclaw', text, {
    operation, approvalMode: operation === 'change.prepare' ? 'prepare' : 'observe',
  });
  if (normalized.error) return { ok: false, reason: 'unifi_execution_invalid' };
  const execution = normalized.execution;
  execution.allowedTools = decision.toolNames.slice();
  const toolPrefixes = decision.toolNames.map(name => name.slice(0, name.indexOf('__') + 2));
  execution.grounding = {
    kind: 'grid-operational', resource: 'unifi', label: 'UniFi Network / Protect',
    allowedToolPrefixes: toolPrefixes, mutationAuthority: false,
  };
  const task = { agent_id: 'grid', runtime_id: 'openclaw', objective: text,
    repository_context: { execution } };
  const result = await run({
    ...options, sessionId, agentId: 'grid', preflightTools: true, collectToolAudit: true,
    allowedTools: decision.toolNames, requiredToolPrefixes: toolPrefixes,
    messages: [
      { role: 'system', content: executionReceiptPolicy(task) },
      { role: 'system', content: unifiToolContract(decision.toolNames) },
      { role: 'user', content: executionPrompt(task) },
    ],
  });
  if (!result?.ok) return result || { ok: false, reason: 'unifi_execution_unavailable' };
  const parsed = validateExecutionGrounding(
    parseExecutionResult(result.text, execution), execution, result.toolEvents,
  );
  if (!parsed.receipt?.valid) {
    const source = String(result.text || '');
    const at = source.lastIndexOf('SNFX_EXECUTION_RECEIPT');
    const code = index => (index >= 0 && index < source.length ? source.charCodeAt(index) : null);
    return {
      ok: false, reason: parsed.receipt?.error || 'unifi_receipt_missing',
      probeStats: result.probeStats,
      diagnostic: {
        reason: parsed.receipt?.error || 'unifi_receipt_missing',
        receiptParsed: Boolean(parsed.receipt), textLength: source.length,
        markerFound: at >= 0, markerIndex: at,
        charBeforeMarker: at >= 0 ? code(at - 1) : null,
        charAfterMarker: at >= 0 ? code(at + 'SNFX_EXECUTION_RECEIPT'.length) : null,
        toolEventCount: Array.isArray(result.toolEvents) ? result.toolEvents.length : 0,
      },
    };
  }
  if (parsed.receipt.changes.length || parsed.receipt.handoffs.length) {
    return { ok: false, reason: 'unifi_unexpected_effect', probeStats: result.probeStats };
  }
  if (parsed.receipt.status === 'completed' && decision.toolNames.some(name =>
    !result.toolEvents?.some(event => event.toolName === name
      && event.action === 'tool.action.finished' && event.status === 'succeeded')
    || !parsed.receipt.evidence.includes(`tool:${name}`))) {
    return { ok: false, reason: 'unifi_read_evidence_missing', probeStats: result.probeStats };
  }
  return { ok: true, text: parsed.text, receipt: parsed.receipt, probeStats: result.probeStats };
}

module.exports = { UNIFI_TOOLS, UNIFI_OPERATIONS, unifiToolContract, unifiRouteDecision, runUnifiTurn };
