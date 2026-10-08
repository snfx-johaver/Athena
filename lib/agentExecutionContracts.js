'use strict';

const crypto = require('crypto');
const contracts = require('../integrations/openclaw/snfx-board-publisher/agent-execution-contracts.json');

const AGENT_ALIASES = Object.freeze({
  main: 'frost',
  fast: 'frost',
  'nexus-life': 'nexus',
  'sentinel-life': 'sentinel',
  'forge-life': 'forge',
  'keeper-life': 'keeper',
});
const APPROVAL_MODES = new Set(['observe', 'prepare', 'execute']);
const RECEIPT_STATUSES = new Set(['completed', 'failed', 'blocked', 'needs_approval']);

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value, max) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function canonicalAgentId(value) {
  const id = boundedText(value, 80).toLowerCase();
  return AGENT_ALIASES[id] || id;
}

function approvedMessageBinding(value) {
  if (!plainObject(value)) return null;
  const target = boundedText(value.target, 500);
  const content = typeof value.content === 'string' ? value.content : '';
  if (!target || !content || content.length > 20000) return null;
  return {
    target,
    content,
    contentSha256: crypto.createHash('sha256').update(content, 'utf8').digest('hex'),
    contentLength: Buffer.byteLength(content, 'utf8'),
  };
}

function contractFor(agentId, runtimeId) {
  const id = canonicalAgentId(agentId);
  const contract = contracts.agents[id];
  const runtime = String(runtimeId || '').trim().toLowerCase() === 'copilot'
    ? 'scout' : String(runtimeId || '').trim().toLowerCase();
  if (!contract || !contract.runtimes.includes(runtime)) return null;
  return { id, runtime, contract };
}

function operationFor(agentId, runtimeId, operation) {
  const resolved = contractFor(agentId, runtimeId);
  if (!resolved) return null;
  const name = boundedText(operation, 100).toLowerCase();
  const policy = resolved.contract.operations[name];
  return policy ? { ...resolved, operation: name, policy } : null;
}

function normaliseExecutionRequest(agentId, runtimeId, value) {
  if (value == null) return { execution: null };
  if (!plainObject(value)) return { error: 'execution must be an object' };
  const operation = boundedText(value.operation, 100).toLowerCase();
  const resolved = operationFor(agentId, runtimeId, operation);
  if (!resolved) return { error: 'Agent operation is not allowed for this runtime' };
  const approvalMode = boundedText(value.approvalMode || value.approval_mode, 20).toLowerCase();
  if (!APPROVAL_MODES.has(approvalMode)) return { error: 'Invalid execution approval mode' };
  const required = resolved.policy.approval;
  const rank = { observe: 0, prepare: 1, execute: 2 };
  if (rank[approvalMode] < rank[required]) {
    return { error: `Operation requires ${required} authorization` };
  }
  if (required === 'execute' && value.approved !== true) {
    return { error: 'Explicit approval is required for execution' };
  }
  const messageApproval = operation === 'message.send'
    ? approvedMessageBinding(value.approval)
    : null;
  if (operation === 'message.send' && !messageApproval) {
    return { error: 'message.send requires exact approved target and content' };
  }
  const contextRefs = Array.isArray(value.contextRefs || value.context_refs)
    ? (value.contextRefs || value.context_refs).map((item) => boundedText(item, 500)).filter(Boolean).slice(0, 20)
    : [];
  const constraints = Array.isArray(value.constraints)
    ? value.constraints.map((item) => boundedText(item, 500)).filter(Boolean).slice(0, 20)
    : [];
  return {
    execution: {
      schemaVersion: contracts.schemaVersion,
      receiptSchemaVersion: contracts.receiptSchemaVersion,
      agentId: resolved.id,
      runtime: resolved.runtime,
      operation,
      capability: resolved.policy.capability,
      approvalMode,
      approved: required === 'execute' ? true : value.approved === true,
      contextRefs,
      constraints,
      deadline: boundedText(value.deadline, 100) || null,
      ...(messageApproval ? { messageApproval } : {}),
      requireReceipt: true,
    },
  };
}

function executionPrompt(task) {
  const execution = task && task.repository_context && task.repository_context.execution;
  if (!execution || execution.requireReceipt !== true) return task.objective;
  const resolved = operationFor(task.agent_id, task.runtime_id, execution.operation);
  if (!resolved) throw new Error('Persisted agent operation is no longer allowed');
  return [
    'Execute this bounded SNFX task under the canonical agent contract.',
    `Agent: ${resolved.id}`,
    `Mandate: ${resolved.contract.mandate}`,
    `Decision boundary: ${resolved.contract.decisionBoundary}`,
    `Operation: ${execution.operation}`,
    `Capability: ${execution.capability}`,
    `Authorization: ${execution.approvalMode}`,
    ...(execution.messageApproval ? [
      `Approved message target: ${execution.messageApproval.target}`,
      `Approved message content: ${JSON.stringify(execution.messageApproval.content)}`,
      `Approved message content SHA-256: ${execution.messageApproval.contentSha256}`,
      `Approved message content bytes: ${execution.messageApproval.contentLength}`,
    ] : []),
    `Objective: ${task.objective}`,
    `Context references: ${JSON.stringify(execution.contextRefs || [])}`,
    `Constraints: ${JSON.stringify(execution.constraints || [])}`,
    `Deadline: ${execution.deadline || 'none'}`,
    '',
    'Do not broaden the target or duplicate another agent domain. Use a named handoff when needed.',
    ...(execution.messageApproval ? [
      'For message.send, send only to the approved target and only the exact approved content.',
      'If the available target or content differs from the approval binding, return needs_approval without sending.',
    ] : []),
    'Validate every claimed change by re-reading the affected object or by an independent check.',
    'Retry only transient failures, at most twice. Never retry approval, permission, input, or boundary failures.',
    'Never include credentials, tokens, or unnecessary private content in the receipt.',
    '',
    'Return a concise user-facing result followed by this exact marker and one JSON object:',
    'SNFX_EXECUTION_RECEIPT',
    '{"schemaVersion":1,"status":"completed|failed|blocked|needs_approval","operation":"'
      + execution.operation
      + '","summary":"result","evidence":[],"changes":[],"validation":[],"handoffs":[],"errors":[]}',
  ].join('\n');
}

function parseExecutionResult(text, expectedOperation) {
  const source = String(text || '').trim();
  const marker = '\nSNFX_EXECUTION_RECEIPT\n';
  const index = source.lastIndexOf(marker);
  if (index < 0) return { text: source, receipt: null };
  const visible = source.slice(0, index).trim();
  let receipt;
  try {
    receipt = JSON.parse(source.slice(index + marker.length).trim());
  } catch {
    return { text: visible, receipt: { valid: false, error: 'malformed_execution_receipt' } };
  }
  const status = boundedText(receipt.status, 30).toLowerCase();
  const operation = boundedText(receipt.operation, 100).toLowerCase();
  const arrays = ['evidence', 'changes', 'validation', 'handoffs', 'errors'];
  if (receipt.schemaVersion !== contracts.receiptSchemaVersion
      || !RECEIPT_STATUSES.has(status)
      || operation !== String(expectedOperation || '').toLowerCase()
      || arrays.some((key) => !Array.isArray(receipt[key]) || receipt[key].length > 100)) {
    return { text: visible, receipt: { valid: false, error: 'invalid_execution_receipt' } };
  }
  return {
    text: visible || boundedText(receipt.summary, 4000),
    receipt: {
      valid: true,
      schemaVersion: receipt.schemaVersion,
      status,
      operation,
      summary: boundedText(receipt.summary, 4000),
      evidence: receipt.evidence.slice(0, 100),
      changes: receipt.changes.slice(0, 100),
      validation: receipt.validation.slice(0, 100),
      handoffs: receipt.handoffs.slice(0, 100),
      errors: receipt.errors.slice(0, 100),
    },
  };
}

function boardActionPermission(agentId, runtimeId, capability, authorizationMode, requestedOperation = '') {
  const resolved = contractFor(agentId, runtimeId);
  if (!resolved) return { ok: false, error: 'Agent runtime is not allowed by the execution contract' };
  const requested = boundedText(requestedOperation, 100).toLowerCase();
  const match = requested
    ? Object.entries(resolved.contract.operations)
      .find(([id, operation]) => id === requested && operation.capability === capability)
    : Object.entries(resolved.contract.operations)
      .find(([, operation]) => operation.capability === capability);
  if (!match) return { ok: false, error: 'Capability is not owned by this agent' };
  const expected = match[1].approval === 'execute' ? 'execute'
    : match[1].approval === 'prepare' ? 'prepare' : authorizationMode;
  if (authorizationMode !== expected && authorizationMode !== 'feedback') {
    return { ok: false, error: `Capability requires ${expected} authorization` };
  }
  return { ok: true, operation: match[0], policy: match[1] };
}

function publicContract(agentId, runtimeIds) {
  const id = canonicalAgentId(agentId);
  const contract = contracts.agents[id];
  if (!contract) return null;
  const allowed = new Set((runtimeIds || []).map((runtime) =>
    runtime === 'copilot' ? 'scout' : String(runtime).toLowerCase()));
  return {
    schemaVersion: contracts.schemaVersion,
    mandate: contract.mandate,
    decisionBoundary: contract.decisionBoundary,
    runtimes: contract.runtimes.filter((runtime) => !allowed.size || allowed.has(runtime)),
    operations: Object.entries(contract.operations).map(([id, operation]) => ({
      id,
      capability: operation.capability,
      approval: operation.approval,
    })),
    handoffs: contract.handoffs,
  };
}

module.exports = {
  boardActionPermission,
  approvedMessageBinding,
  canonicalAgentId,
  contractFor,
  contracts,
  executionPrompt,
  normaliseExecutionRequest,
  operationFor,
  parseExecutionResult,
  publicContract,
};
