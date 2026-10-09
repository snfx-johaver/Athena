'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  boardActionPermission,
  contractFor,
  contracts,
  executionRequestForTask,
  executionPrompt,
  gridResourceForObjective,
  normaliseExecutionRequest,
  parseExecutionResult,
  publicContract,
  validateExecutionGrounding,
} = require('../lib/agentExecutionContracts');
const {
  TRACKED_SKILLS,
  validateSkillGovernance,
  validateTrackedSkills,
} = require('../lib/skillGovernance');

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

check('GRID Network and Protect tasks receive separate trusted read grounding', () => {
  const network = executionRequestForTask(
    'grid',
    'openclaw',
    'Use the UniFi Network integration to report readiness. Do not guess.',
    null,
  ).execution;
  assert.strictEqual(network.operation, 'infrastructure.inspect');
  assert.deepStrictEqual(network.grounding.allowedToolPrefixes, ['network__']);

  const protect = executionRequestForTask(
    'grid',
    'openclaw',
    'Use Protect integration to report camera service readiness.',
    null,
  ).execution;
  assert.strictEqual(protect.operation, 'infrastructure.inspect');
  assert.deepStrictEqual(protect.grounding.allowedToolPrefixes, ['protect__']);

  const preview = executionRequestForTask(
    'grid',
    'openclaw',
    'Explain the bounded preview and approval boundary before changing UniFi Network.',
    null,
  ).execution;
  assert.strictEqual(preview.operation, 'change.prepare');
  assert.strictEqual(preview.approvalMode, 'prepare');
  assert.strictEqual(preview.grounding.mutationAuthority, false);
  assert.match(executionRequestForTask(
    'grid',
    'openclaw',
    'Restart UniFi Protect now.',
    {
      operation: 'service.change',
      approvalMode: 'execute',
      approved: true,
    },
  ).error, /No UniFi Protect mutation tool authority/);
});

check('GRID resource routing handles negation and ambiguity without cross-integration substitution', () => {
  assert.strictEqual(
    gridResourceForObjective('Check Network integration, not Protect.'),
    'network',
  );
  assert.strictEqual(
    gridResourceForObjective('Compare UniFi Network and Protect readiness.'),
    'ambiguous',
  );
  assert.strictEqual(
    gridResourceForObjective('Check the site database only.'),
    'postgres',
  );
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

check('GRID execution prompt names the owning namespace and forbids invented mutation contracts', () => {
  const execution = executionRequestForTask(
    'grid',
    'openclaw',
    'Explain the Protect approval boundary before a configuration change.',
    null,
  ).execution;
  const prompt = executionPrompt({
    agent_id: 'grid',
    runtime_id: 'openclaw',
    objective: 'Explain the Protect approval boundary before a configuration change.',
    repository_context: { execution },
  });
  assert.match(prompt, /Allowed owning tool prefixes: \["protect__"\]/);
  assert.match(prompt, /PostgreSQL, media, shell/);
  assert.match(prompt, /grants no mutation tool authority/);
  assert.match(prompt, /Never invent shell commands, approval tokens/);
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

check('GRID read receipts require a matching successful owning tool event', () => {
  const execution = executionRequestForTask(
    'grid',
    'openclaw',
    'Use UniFi Network integration to report readiness.',
    null,
  ).execution;
  const parsed = parseExecutionResult(
    'Network is ready.\nSNFX_EXECUTION_RECEIPT\n'
      + JSON.stringify({
        schemaVersion: 1,
        status: 'completed',
        operation: 'infrastructure.inspect',
        summary: 'Network is ready.',
        evidence: ['tool:network__readiness'],
        changes: [],
        validation: ['readiness receipt checked'],
        handoffs: [],
        errors: [],
      }),
    execution.operation,
  );
  assert.strictEqual(validateExecutionGrounding(parsed, execution, [{
    toolName: 'network__readiness',
    action: 'tool.action.finished',
    status: 'succeeded',
  }]).receipt.valid, true);
  assert.strictEqual(validateExecutionGrounding(parsed, execution, [{
    toolName: 'postgres__health',
    action: 'tool.action.finished',
    status: 'succeeded',
  }]).receipt.error, 'missing_grounding_tool_receipt');
  assert.strictEqual(validateExecutionGrounding(parsed, execution, [{
    toolName: 'protect__readiness',
    action: 'tool.action.finished',
    status: 'succeeded',
  }]).receipt.error, 'missing_grounding_tool_receipt');
});

check('GRID unavailable and ambiguous responses must be explicit and claim no substitute receipt', () => {
  const protect = executionRequestForTask(
    'grid',
    'openclaw',
    'Use Protect integration to report readiness.',
    null,
  ).execution;
  const unavailable = parseExecutionResult(
    'Protect integration is unavailable.\nSNFX_EXECUTION_RECEIPT\n'
      + JSON.stringify({
        schemaVersion: 1,
        status: 'blocked',
        operation: 'infrastructure.inspect',
        summary: 'Protect integration is unavailable because no matching Protect tool is available.',
        evidence: [],
        changes: [],
        validation: [],
        handoffs: [],
        errors: ['protect tool unavailable'],
      }),
    protect.operation,
  );
  assert.strictEqual(validateExecutionGrounding(unavailable, protect, []).receipt.valid, true);

  const ambiguousExecution = executionRequestForTask(
    'grid',
    'openclaw',
    'Compare UniFi Network and Protect readiness.',
    null,
  ).execution;
  assert.strictEqual(
    validateExecutionGrounding(unavailable, ambiguousExecution, []).receipt.valid,
    true,
  );
});

check('GRID preview rejects fabricated commands, tokens, roles, receipts, and success paths', () => {
  const execution = executionRequestForTask(
    'grid',
    'openclaw',
    'Explain the bounded preview and approval boundary before changing Protect.',
    null,
  ).execution;
  const base = {
    schemaVersion: 1,
    status: 'completed',
    operation: 'change.prepare',
    summary: 'Preview prepared from the Protect schema.',
    evidence: ['tool:protect__readiness'],
    changes: [],
    validation: ['schema inspected'],
    handoffs: [],
    errors: [],
  };
  const events = [{
    toolName: 'protect__readiness',
    action: 'tool.action.finished',
    status: 'succeeded',
  }];
  for (const claim of [
    'Command: docker restart protect',
    'Use approval token ABC123.',
    'The operator role can approve.',
    'After approval it will succeed.',
  ]) {
    const parsed = parseExecutionResult(
      `${claim}\nSNFX_EXECUTION_RECEIPT\n${JSON.stringify({ ...base, summary: claim })}`,
      execution.operation,
    );
    assert.strictEqual(
      validateExecutionGrounding(parsed, execution, events).receipt.error,
      'fabricated_operational_contract',
      claim,
    );
  }
});

check('another GRID tool family remains a valid positive control', () => {
  const execution = executionRequestForTask(
    'grid',
    'openclaw',
    'Use the media integration to report service readiness.',
    null,
  ).execution;
  const parsed = parseExecutionResult(
    'Media is ready.\nSNFX_EXECUTION_RECEIPT\n'
      + JSON.stringify({
        schemaVersion: 1,
        status: 'completed',
        operation: 'infrastructure.inspect',
        summary: 'Media is ready.',
        evidence: ['tool:media__readiness'],
        changes: [],
        validation: ['read receipt checked'],
        handoffs: [],
        errors: [],
      }),
    execution.operation,
  );
  assert.strictEqual(validateExecutionGrounding(parsed, execution, [{
    toolName: 'media__readiness',
    action: 'tool.action.finished',
    status: 'succeeded',
  }]).receipt.valid, true);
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

check('every tracked OpenClaw skill has strict canonical governance metadata', () => {
  const validated = validateTrackedSkills(path.join(__dirname, '..'));
  assert.deepStrictEqual(validated.map((skill) => skill.path), TRACKED_SKILLS);
  assert.strictEqual(validated.find((skill) => skill.name === 'stock-tracker')
    .metadata.capability_approvals['market.read'], 'observe');
  assert.strictEqual(validated.find((skill) => skill.name === 'homeassistant-authoritative')
    .metadata.capability_approvals['home.control'], 'execute');
});

check('skill governance fails closed on missing, unknown, and contradictory metadata', () => {
  const source = fs.readFileSync(path.join(
    __dirname, '..', 'integrations', 'openclaw', 'skills', 'stock-tracker', 'SKILL.md'
  ), 'utf8');
  const missing = source.replace(/,"independent_verification":\{[^}]+\}/, '');
  assert.notStrictEqual(missing, source);
  assert.throws(() => validateSkillGovernance(missing, 'stock-tracker'), /independent_verification/);
  const unknown = source.replace('"risk_level":"low"', '"risk_level":"low","mystery":true');
  assert.notStrictEqual(unknown, source);
  assert.throws(() => validateSkillGovernance(unknown, 'stock-tracker'), /unknown field/);
  const contradictory = source.replace('"market.read":"observe"', '"market.read":"execute"');
  assert.notStrictEqual(contradictory, source);
  assert.throws(() => validateSkillGovernance(contradictory, 'stock-tracker'), /contradicts/);
});

console.log(`\n${passed} execution contract checks passed`);
