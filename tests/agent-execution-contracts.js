'use strict';

const assert = require('assert');
const {
  boardActionPermission,
  contractFor,
  contracts,
  executionPrompt,
  normaliseExecutionRequest,
  parseExecutionResult,
  publicContract,
} = require('../lib/agentExecutionContracts');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

console.log('\nagent execution contracts\n');

check('every canonical Council agent has a bounded execution contract', () => {
  const canonical = [
    'nexus', 'hub', 'atlas', 'sentinel', 'forge', 'keeper',
    'curator', 'grid', 'hearth', 'aureus', 'pulse', 'envoy',
  ];
  assert.deepStrictEqual(canonical.filter((id) => !contracts.agents[id]), []);
  for (const id of canonical) {
    const contract = contracts.agents[id];
    assert.ok(contract.mandate);
    assert.ok(contract.decisionBoundary);
    assert.ok(Object.keys(contract.operations).length);
    assert.ok(contract.handoffs.length);
  }
});

check('runtime aliases resolve without creating duplicate identities', () => {
  assert.strictEqual(contractFor('keeper-life', 'openclaw').id, 'keeper');
  assert.strictEqual(contractFor('main', 'openclaw').id, 'frost');
  assert.strictEqual(contractFor('nexus', 'copilot').runtime, 'scout');
});

check('structured execution rejects foreign operations and missing approval', () => {
  assert.match(normaliseExecutionRequest('aureus', 'openclaw', {
    operation: 'home.control', approvalMode: 'execute', approved: true,
  }).error, /not allowed/);
  assert.match(normaliseExecutionRequest('envoy', 'openclaw', {
    operation: 'message.send', approvalMode: 'execute',
  }).error, /Explicit approval/);
  assert.match(normaliseExecutionRequest('envoy', 'openclaw', {
    operation: 'message.send', approvalMode: 'execute', approved: true,
  }).error, /exact approved target and content/);
});

check('structured execution freezes bounded context and approval', () => {
  const result = normaliseExecutionRequest('envoy', 'openclaw', {
    operation: 'message.send',
    approvalMode: 'execute',
    approved: true,
    approval: { target: 'signal:recipient', content: 'Reviewed message' },
    contextRefs: ['contact:friend'],
    constraints: ['Send only the reviewed text'],
  });
  assert.ifError(result.error);
  assert.strictEqual(result.execution.capability, 'message.send');
  assert.strictEqual(result.execution.requireReceipt, true);
  assert.strictEqual(result.execution.messageApproval.target, 'signal:recipient');
  assert.strictEqual(result.execution.messageApproval.content, 'Reviewed message');
  assert.strictEqual(result.execution.messageApproval.contentLength, 16);
  assert.match(result.execution.messageApproval.contentSha256, /^[a-f0-9]{64}$/);
  assert.deepStrictEqual(result.execution.contextRefs, ['contact:friend']);
});

check('execution prompt includes mandate, boundary, operation, and receipt schema', () => {
  const task = {
    agent_id: 'pulse',
    runtime_id: 'openclaw',
    objective: 'Review the measured recovery trend',
    repository_context: {
      execution: normaliseExecutionRequest('pulse', 'openclaw', {
        operation: 'trend.analyze',
        approvalMode: 'observe',
      }).execution,
    },
  };
  const prompt = executionPrompt(task);
  assert.match(prompt, /Mandate:/);
  assert.match(prompt, /Decision boundary:/);
  assert.match(prompt, /Operation: trend\.analyze/);
  assert.match(prompt, /SNFX_EXECUTION_RECEIPT/);
});

check('execution receipts fail closed when malformed or mismatched', () => {
  const malformed = parseExecutionResult(
    'Result\nSNFX_EXECUTION_RECEIPT\n{"status":"completed"}',
    'trend.analyze',
  );
  assert.strictEqual(malformed.receipt.valid, false);
  const mismatch = parseExecutionResult(
    'Result\nSNFX_EXECUTION_RECEIPT\n'
      + JSON.stringify({
        schemaVersion: 1,
        status: 'completed',
        operation: 'other.operation',
        summary: 'done',
        evidence: [], changes: [], validation: [], handoffs: [], errors: [],
      }),
    'trend.analyze',
  );
  assert.strictEqual(mismatch.receipt.valid, false);
});

check('valid receipts keep user text and structured validation evidence', () => {
  const parsed = parseExecutionResult(
    'Trend reviewed.\nSNFX_EXECUTION_RECEIPT\n'
      + JSON.stringify({
        schemaVersion: 1,
        status: 'completed',
        operation: 'trend.analyze',
        summary: 'Trend reviewed.',
        evidence: ['sensor history'],
        changes: [],
        validation: ['source timestamp checked'],
        handoffs: [],
        errors: [],
      }),
    'trend.analyze',
  );
  assert.strictEqual(parsed.text, 'Trend reviewed.');
  assert.strictEqual(parsed.receipt.valid, true);
  assert.deepStrictEqual(parsed.receipt.validation, ['source timestamp checked']);
});

check('board actions are constrained by agent ownership and authorization', () => {
  assert.strictEqual(
    boardActionPermission('atlas', 'scout', 'linkedin.scheduler.draft', 'prepare').ok,
    true,
  );
  assert.match(
    boardActionPermission('atlas', 'scout', 'message.send', 'prepare').error,
    /not owned/,
  );
  assert.match(
    boardActionPermission('envoy', 'openclaw', 'message.send', 'prepare').error,
    /requires execute/,
  );
  assert.match(
    boardActionPermission(
      'hearth', 'openclaw', 'investigation.run', 'execute', 'home.control',
    ).error,
    /not owned/,
  );
});

check('public contracts omit tool internals while exposing decisions and handoffs', () => {
  const value = publicContract('keeper', ['scout', 'openclaw']);
  assert.strictEqual(value.mandate.includes('durable memory'), true);
  assert.strictEqual(value.operations.some((item) => item.id === 'memory.write_approved'), true);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(value, 'tools'), false);
});

console.log(`\n${passed} execution contract checks passed`);
