'use strict';

const BOUNDED_TASKS = Object.freeze([
  Object.freeze({
    agentId: 'keeper',
    runtimeId: 'openclaw',
    matches(text) {
      return /\bmemory\s+hygiene\b/i.test(text)
        && /\b(?:inspect|status|audit|check)\b/i.test(text)
        && /\b(?:read[- ]only|no\s+mutations?|do\s+not\s+(?:write|mutate|change))\b/i.test(text);
    },
    execution: Object.freeze({
      operation: 'memory.hygiene_status',
      approvalMode: 'observe',
      constraints: Object.freeze([
        'Inspect only schema health, duplicate-key counts, provenance coverage, and stale proposal counts.',
        'Return aggregate status and counts only. Do not return memory values, identifiers, excerpts, or credentials.',
        'Do not write, repair, consolidate, delete, or otherwise mutate memory.',
      ]),
    }),
  }),
  Object.freeze({
    agentId: 'envoy',
    runtimeId: 'openclaw',
    matches(text) {
      return /\b(?:current|latest)\b[\s\S]{0,80}\bMCP\s+protocol\s+version\b/i.test(text)
        && /\b(?:public\s+web|web\s+research|search\s+(?:the\s+)?web|online)\b/i.test(text)
        && /\b(?:no|do\s+not|without)\b[\s\S]{0,80}\bprivate\s+MCP\b/i.test(text)
        && /\b(?:no|do\s+not|without|or)\b[\s\S]{0,80}\b(?:external\s+sends?|send\s+externally)\b/i.test(text);
    },
    execution: Object.freeze({
      operation: 'public.protocol_research',
      approvalMode: 'observe',
      constraints: Object.freeze([
        'Use public web research only.',
        'Do not dispatch private MCP tools, memory tools, messaging tools, or external sends.',
        'Return the protocol version, source URL, and source date; report unavailable evidence explicitly.',
      ]),
    }),
  }),
]);

function boundedExecutionForTask(agentId, runtimeId, objective) {
  const normalizedAgent = String(agentId || '').trim().toLowerCase();
  const normalizedRuntime = String(runtimeId || '').trim().toLowerCase();
  const text = String(objective || '');
  const policy = BOUNDED_TASKS.find((candidate) =>
    candidate.agentId === normalizedAgent
    && candidate.runtimeId === normalizedRuntime
    && candidate.matches(text));
  if (!policy) return null;
  return {
    operation: policy.execution.operation,
    approvalMode: policy.execution.approvalMode,
    constraints: [...policy.execution.constraints],
  };
}

module.exports = {
  BOUNDED_TASKS,
  boundedExecutionForTask,
};
