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
  executionReceiptPolicy,
  gridResourceForObjective,
  normaliseExecutionRequest,
  operationFor,
  parseExecutionResult,
  publicContract,
  rootExecutionResponseFormat,
  validateExecutionGrounding,
} = require('../lib/agentExecutionContracts');
const { boundedExecutionForTask } = require('../lib/agentTaskPolicy');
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

check('HEARTH explicit household reads get exact observed read authority, never service authority', () => {
  const { HOME_ASSISTANT_READ_TOOLS } = require('../lib/homeAssistantOpenclaw');
  for (const objective of ['Ask HEARTH how many lights are on in my house.', 'Read the office light state.']) {
    const result = executionRequestForTask('hearth', 'openclaw', objective, null);
    assert.ok(!result.error, result.error);
    const execution = result.execution;
    assert.strictEqual(execution.operation, 'home.inspect');
    assert.strictEqual(execution.approvalMode, 'observe');
    assert.deepStrictEqual(execution.allowedTools, HOME_ASSISTANT_READ_TOOLS);
    const parsed = { text: 'One light is on.', receipt: {
      valid: true, status: 'completed', evidence: ['tool:homeassistant__ha_get_state'], changes: [],
    } };
    const event = { toolName: 'homeassistant__ha_get_state', action: 'tool.action.finished', status: 'succeeded' };
    assert.strictEqual(validateExecutionGrounding(parsed, execution, [event]).receipt.valid, true);
    for (const toolEvents of [[], [{ ...event, status: 'failed' }], [{ ...event, toolName: 'web_search' }],
      [{ ...event, toolName: 'homeassistant__ha_call_service' }]]) {
      assert.strictEqual(validateExecutionGrounding(parsed, execution, toolEvents).receipt.valid, false);
    }
    assert.strictEqual(validateExecutionGrounding({
      ...parsed, receipt: { ...parsed.receipt, changes: ['turned off light'] },
    }, execution, [event]).receipt.valid, false);
    assert.match(executionPrompt({
      agent_id: 'hearth', runtime_id: 'openclaw', objective, repository_context: { execution },
    }), /successful current-turn tool name/);
  }
  assert.strictEqual(executionRequestForTask('hearth', 'openclaw', 'Turn off the office lights.', null).execution, null);
});

check('opt-in root JSON schema freezes grants and strict whole-response parsing without marker salvage', () => {
  for (const operation of ['task.route', 'turn.resolve']) {
    const execution = {
      ...normaliseExecutionRequest('main', 'openclaw', { operation, approvalMode: 'prepare' }).execution,
      handoffGrants: [{ id: 'sentinel:permission.review' }],
    };
    const task = { agent_id: 'main', runtime_id: 'openclaw', objective: 'Inspect a boundary.',
      repository_context: { execution } };
    const format = rootExecutionResponseFormat(execution);
    assert.equal(format.type, 'json_schema');
    const schema = format.json_schema.schema;
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, Object.keys(schema.properties));
    assert.deepEqual(schema.properties.handoffs.items.properties.grantId.enum, ['sentinel:permission.review']);
    const options = { jsonReceipt: true };
    assert.match(executionPrompt(task, options), /exactly one JSON object/);
    assert.doesNotMatch(executionPrompt(task, options), /SNFX_EXECUTION_RECEIPT/);
    assert.doesNotMatch(executionReceiptPolicy(task, options), /SNFX_EXECUTION_RECEIPT/);
    const receipt = {
      schemaVersion: 1, status: 'completed', operation,
      ...(operation === 'turn.resolve' ? { resolution: 'handoff' } : {}),
      summary: 'Bounded routing.\n\nPending specialist.', evidence: [], changes: [], validation: [],
      handoffs: [{ grantId: 'sentinel:permission.review' }], errors: [],
    };
    const parse = value => parseExecutionResult(JSON.stringify(value), execution, options);
    assert.equal(parse(receipt).receipt.valid, true);
    assert.equal(parse(receipt).text, receipt.summary);
    assert.equal(parseExecutionResult(JSON.stringify(receipt), execution).receipt, null,
      'legacy default never silently accepts whole JSON');
    for (const text of [
      '```json\n' + JSON.stringify(receipt) + '\n```',
      'Visible\nSNFX_EXECUTION_RECEIPT\n' + JSON.stringify(receipt),
      JSON.stringify(receipt) + JSON.stringify(receipt), '{broken',
    ]) assert.equal(parseExecutionResult(text, execution, options).receipt.valid, false);
    for (const changes of [
      { extra: true }, { operation: 'message.send' }, { schemaVersion: 2 }, { status: 'needs_approval' },
      { handoffs: [{ grantId: 'exec' }] }, { handoffs: [{ grantId: 'sentinel:permission.review', tool: 'exec' }] },
      { handoffs: [receipt.handoffs[0], receipt.handoffs[0]] }, { changes: ['effect'] },
      { evidence: ['fabricated'] }, { validation: ['unobserved'] }, { errors: [{}] },
      { summary: '' }, { summary: 'x'.repeat(4001) },
    ]) assert.equal(parse({ ...receipt, ...changes }).receipt.valid, false, JSON.stringify(changes));
    assert.equal(parse(null).receipt.valid, false);
    assert.equal(parseExecutionResult(JSON.stringify(receipt), 'task.route', options).receipt.valid, false);
    const noGrants = { ...execution, handoffGrants: [] };
    assert.equal(rootExecutionResponseFormat(noGrants).json_schema.schema.properties.handoffs.maxItems, 0);
    assert.equal(parseExecutionResult(JSON.stringify(receipt), noGrants, options).receipt.valid, false);
  }
  assert.equal(rootExecutionResponseFormat({ requireReceipt: true, operation: 'message.send' }), null);
});

check('shared turn resolution admits conversation, handoff and blocked outcomes without weakening explicit routing', () => {
  const execution = normaliseExecutionRequest('main', 'openclaw', {
    operation: 'turn.resolve', approvalMode: 'prepare',
  }).execution;
  assert.ok(execution);
  assert.equal(execution.resultSchema, 'turn-resolution-v1');
  const task = { agent_id: 'main', runtime_id: 'openclaw', objective: 'Reply with an answer.',
    repository_context: { execution } };
  assert.match(executionPrompt(task), /not its opening verb/);
  assert.match(executionPrompt(task), /explicit request to delegate/);
  assert.match(executionReceiptPolicy(task), /"resolution":"answer\|handoff\|blocked"/);
  const receipt = {
    schemaVersion: 1, operation: 'turn.resolve', status: 'completed', resolution: 'answer',
    summary: 'First line.\n\nSecond line.', evidence: [], changes: [], validation: [], handoffs: [], errors: [],
  };
  const parse = overrides => parseExecutionResult(
    'Ignore this untrusted visible preamble.\nSNFX_EXECUTION_RECEIPT\n'
      + JSON.stringify({ ...receipt, ...overrides }), execution,
  );
  const answer = parse({});
  assert.equal(answer.receipt.valid, true);
  assert.equal(answer.text, receipt.summary);
  assert.equal(answer.receipt.summary, receipt.summary);
  assert.equal(validateExecutionGrounding(answer, execution, []).receipt.valid, true);
  assert.equal(validateExecutionGrounding(answer, execution, [{
    toolName: 'private__read', action: 'tool.action.finished', status: 'succeeded',
  }]).receipt.valid, false);
  assert.equal(parse({ resolution: 'handoff', handoffs: [{ grantId: 'sentinel:boundary.audit' }] }).receipt.valid, true);
  assert.equal(parse({ resolution: 'blocked', status: 'blocked' }).receipt.valid, true);
  for (const bad of [
    { resolution: undefined }, { resolution: 'guess' }, { resolution: 'handoff' },
    { resolution: 'blocked' }, { status: 'blocked' }, { summary: '' },
    { summary: 'x'.repeat(4001) }, { evidence: ['invented live check'] },
    { changes: ['sent a message'] }, { validation: ['unverified'] }, { errors: ['failed'] },
    { handoffs: [{ grantId: 'sentinel:boundary.audit' }] }, { approved: true },
  ]) assert.equal(parse(bad).receipt.valid, false, JSON.stringify(bad));
  assert.equal(operationFor('grid', 'openclaw', 'turn.resolve'), null);
  assert.equal(operationFor('main', 'scout', 'turn.resolve'), null);
});

check('every canonical Council agent has a bounded execution contract', () => {
  const canonical = [
    'frost', 'grid', 'hearth', 'atlas', 'nexus', 'forge', 'keeper',
  ];
  assert.deepStrictEqual(canonical.filter((id) => !contracts.agents[id]), []);
  for (const id of canonical) {
    const contract = contracts.agents[id];
    assert.ok(contract.mandate);
    assert.ok(contract.decisionBoundary);
    assert.ok(Array.isArray(contract.handoffs));
    assert.ok(Object.keys(contract.operations).length);
  }
});

check('runtime aliases resolve without creating duplicate identities', () => {
  assert.strictEqual(contractFor('keeper-life', 'openclaw').id, 'keeper');
  assert.strictEqual(contractFor('main', 'openclaw').id, 'frost');
  assert.strictEqual(contractFor('frost-mind', 'openclaw').id, 'frost');
  assert.strictEqual(contractFor('frost-voice', 'openclaw'), null);
  assert.strictEqual(contractFor('grid', 'copilot'), null);
  assert.strictEqual(contractFor('hub', 'openclaw'), null);
  assert.strictEqual(contractFor('hub', 'copilot'), null);
  for (const retired of ['echo', 'sentinel', 'curator', 'aureus', 'pulse', 'envoy']) {
    assert.strictEqual(contractFor(retired, 'openclaw'), null, `${retired} is retired and not an execution target`);
  }
  assert.strictEqual(contractFor('nexus', 'copilot'), null, 'Nexus no longer admits a work runtime');
  assert.strictEqual(contractFor('nexus', 'openclaw').id, 'nexus');
});

check('GRID integration inspections require the owning namespace rather than unrelated HA probes', () => {
  const result = executionRequestForTask('grid', 'openclaw', 'Inspect UniFi Protect readiness');
  assert.ifError(result.error);
  assert.strictEqual(result.execution.operation, 'infrastructure.inspect');
  assert.deepStrictEqual(result.execution.grounding.allowedToolPrefixes, ['unifi_protect__']);
  const unrelated = executionRequestForTask('grid', 'openclaw', 'Review authorization boundaries');
  assert.strictEqual(unrelated.execution, null, 'general security questions are not forced into a specific integration');
});
check('structured execution rejects foreign operations without trusting client approval flags', () => {
  assert.match(normaliseExecutionRequest('hearth', 'openclaw', {
    operation: 'message.send', approvalMode: 'execute', approved: true,
  }).error, /not allowed/);
  const message = normaliseExecutionRequest('nexus', 'openclaw', {
    operation: 'message.send', approvalMode: 'execute', approved: true,
    approval: { target: 'signal:recipient', content: 'Do not trust this flag' },
  });
  assert.ifError(message.error);
  assert.strictEqual(message.execution.approved, false);
  assert.strictEqual(message.execution.messageApproval, undefined);
});

check('general public ENVOY research requires actual native public search evidence', () => {
  const task = executionRequestForTask('atlas', 'openclaw', 'Research the official project purpose');
  assert.ifError(task.error);
  assert.strictEqual(task.execution.operation, 'public.research');
  assert.deepStrictEqual(task.execution.allowedTools, ['web_search']);
  const parsed = { text: 'Research result', receipt: { valid: true, status: 'completed' } };
  assert.strictEqual(validateExecutionGrounding(parsed, task.execution, []).receipt.error, 'missing_public_search_receipt');
  assert.strictEqual(validateExecutionGrounding(parsed, task.execution, [
    { toolName: 'llama__generate', action: 'tool.action.finished', status: 'succeeded' },
  ]).receipt.valid, false);
  assert.strictEqual(validateExecutionGrounding(parsed, task.execution, [
    { toolName: 'web_search', action: 'tool.action.finished', status: 'succeeded' },
  ]).receipt.valid, true);
});
check('public cited research recognizes tool identifiers and ordinary discovery wording without topic hardcoding', () => {
  for (const objective of [
    'Ask ENVOY to perform a live public web_search for the official Model Context Protocol documentation. Cite the canonical documentation URL you actually find and provide a short summary. Read-only, do not change anything.',
    'Use web_search to retrieve documentation for an unfamiliar project and cite the returned URL.',
    'Perform a web-search for release documentation and summarize the results.',
    'Find the canonical documentation and summarize it with a citation.',
    'Look up public documentation for a new library.',
    'Search online for an unrelated subject.',
    'Research official documentation. Do not use private tools.',
    'Research public documentation; no official publisher verification is needed.',
  ]) {
    const task = executionRequestForTask('atlas', 'openclaw', objective);
    assert.ifError(task.error);
    assert.strictEqual(task.execution.operation, 'public.research', objective);
    assert.deepStrictEqual(task.execution.allowedTools, ['web_search']);
    assert.strictEqual(task.execution.approvalMode, 'observe');
  }
  for (const objective of [
    'Do not use web_search. Summarize the supplied text.',
    'Never perform a live public web_search. Summarize the supplied text.',
    'Research private records without web search.',
    'Summarize these official documentation excerpts.',
    'Inspect llama resources and report model status.',
  ]) {
    assert.strictEqual(executionRequestForTask('atlas', 'openclaw', objective).execution, null, objective);
  }
  assert.strictEqual(executionRequestForTask('grid', 'openclaw', 'Use web_search for official documentation').execution, null);
  const explicit = executionRequestForTask('atlas', 'openclaw', 'Research public documentation',
    { operation: 'relationship.research', approvalMode: 'observe' });
  assert.strictEqual(explicit.execution.operation, 'relationship.research', 'explicit contracts remain explicit');
});
check('structured execution freezes bounded context but leaves approval to the tool boundary', () => {
  const result = normaliseExecutionRequest('nexus', 'openclaw', {
    operation: 'message.send',
    approvalMode: 'execute',
    contextRefs: ['contact:friend'],
    constraints: ['Send only the reviewed text'],
  });
  assert.ifError(result.error);
  assert.strictEqual(result.execution.capability, 'message.send');
  assert.strictEqual(result.execution.requireReceipt, true);
  assert.strictEqual(result.execution.approved, false);
  assert.strictEqual(result.execution.messageApproval, undefined);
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
  assert.deepStrictEqual(network.grounding.allowedToolPrefixes, ['unifi_network__']);
  for (const objective of [
    'Report current Network health. Do not change settings or restart devices.',
    "Inspect Network health; don't modify settings and enable features.",
    'Check Network readiness without changing settings.',
    'Never update Network settings. Report health only.',
  ]) {
    const read = executionRequestForTask('grid', 'openclaw', objective).execution;
    assert.strictEqual(read.operation, 'infrastructure.inspect', objective);
    assert.strictEqual(read.approvalMode, 'observe', objective);
  }
  for (const objective of [
    'Do not change Network settings, but restart the service.',
    'Do not update Network settings. Enable the service.',
    'Inspect Network before changing settings.',
    'Do not report Network health before changing settings.',
  ]) {
    const change = executionRequestForTask('grid', 'openclaw', objective).execution;
    assert.strictEqual(change.operation, 'change.prepare', objective);
    assert.strictEqual(change.approvalMode, 'prepare', objective);
  }

  const protect = executionRequestForTask(
    'grid',
    'openclaw',
    'Use Protect integration to report camera service readiness.',
    null,
  ).execution;
  assert.strictEqual(protect.operation, 'infrastructure.inspect');
  assert.deepStrictEqual(protect.grounding.allowedToolPrefixes, ['unifi_protect__']);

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
    agent_id: 'hearth',
    runtime_id: 'openclaw',
    objective: 'Review the measured recovery trend',
    repository_context: {
      execution: normaliseExecutionRequest('hearth', 'openclaw', {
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

check('handoff prompt uses server-derived bounded grants without creating dispatch authority', () => {
  const execution = normaliseExecutionRequest('frost-mind', 'openclaw', {
    operation: 'task.route',
    approvalMode: 'prepare',
    handoffGrants: [{ id: 'unvalidated-client-grant' }],
  }).execution;
  assert.strictEqual(execution.handoffGrants, undefined);
  const task = {
    agent_id: 'frost-mind',
    runtime_id: 'openclaw',
    objective: 'Route the bounded household readiness request',
    repository_context: { execution },
  };
  const empty = executionPrompt(task);
  assert.match(empty, /Server-authorized bounded handoff grants: \[\]/);
  assert.match(empty, /With no applicable stored grant, return handoffs:\[\]/);
  assert.doesNotMatch(empty, /unvalidated-client-grant/);
  execution.handoffGrants = [{
    id: 'server-household-readiness',
    agentId: 'hearth',
    runtimeId: 'openclaw',
    operation: 'home.inspect',
    approvalMode: 'observe',
    objective: 'Inspect household readiness',
    contextRefs: [],
    constraints: [],
  }];
  const prompt = executionPrompt(task);
  assert.ok(prompt.includes(`Server-authorized bounded handoff grants: ${JSON.stringify(execution.handoffGrants)}`));
  assert.ok(prompt.includes('handoffs:[{"grantId":"exact id"}]'));
  assert.match(prompt, /no other fields or overrides/);
  assert.match(prompt, /Catalogue handoff declarations do not create authority/);
  assert.match(prompt, /Do not dispatch another agent yourself/);
  assert.match(prompt, /not specialist completion or business delivery/);
  assert.match(prompt, /never arbitrary client authority/);
  assert.match(prompt, /same runtime and trust domain, read\/preview only/);
  assert.match(prompt, /at most three children and one level deep/);
  assert.match(prompt, /routing only: do not call tools/);
  assert.match(prompt, /return the receipt immediately/);
  assert.match(prompt, /report blocked with handoffs:\[\]/);
});

check('handoff serialization shares repeated scope losslessly without altering stored grants', () => {
  const execution = normaliseExecutionRequest('frost-mind', 'openclaw', {
    operation: 'turn.resolve', approvalMode: 'prepare',
  }).execution;
  const objective = 'LONG_OBJECTIVE_CANARY '.repeat(200);
  const grants = Array.from({ length: 14 }, (_, index) => ({
    id: `grant-${index}`, agentId: `agent-${index}`, operation: 'brief.prepare',
    runtimeId: 'openclaw', approvalMode: 'observe', objective,
    contextRefs: [], constraints: ['Read only. Never send or mutate.'],
  }));
  const original = structuredClone(grants);
  const task = { agent_id: 'frost-mind', runtime_id: 'openclaw', objective,
    repository_context: { execution: { ...execution, handoffGrants: grants } } };
  const encoded = () => {
    const line = executionPrompt(task).split('\n')
      .find(value => value.startsWith('Server-authorized bounded handoff grants: '));
    return JSON.parse(line.slice('Server-authorized bounded handoff grants: '.length));
  };
  const compressed = encoded();
  assert.deepStrictEqual(compressed.grants.map(grant => ({ ...compressed.shared, ...grant })), grants);
  assert.deepStrictEqual(grants, original, 'prompt compression must not mutate persisted authority');
  assert.ok(JSON.stringify(compressed).length < JSON.stringify(grants).length / 4,
    'repeated long objectives must not multiply by the grant count');
  assert.ok(compressed.grants.every(grant => grant.id && grant.agentId && grant.operation));

  grants[0].objective = 'Different exact objective';
  grants[1].constraints = ['A stricter distinct boundary'];
  grants[2].contextRefs = ['distinct-reference'];
  grants[3].deadline = 'specific-deadline';
  const mixed = encoded();
  assert.deepStrictEqual(mixed.grants.map(grant => ({ ...mixed.shared, ...grant })), grants,
    'distinct scope and optional fields must survive, never inherit a different grant scope');
  assert.strictEqual(Object.hasOwn(mixed.shared, 'objective'), false);
  assert.strictEqual(Object.hasOwn(mixed.shared, 'constraints'), false);
  assert.strictEqual(Object.hasOwn(mixed.shared, 'contextRefs'), false);
  assert.strictEqual(Object.hasOwn(mixed.shared, 'deadline'), false);
});

check('server receipt serialization promotes no objective, context, grants, or client authority', () => {
  const execution = normaliseExecutionRequest('grid', 'openclaw', {
    operation: 'permission.review', approvalMode: 'observe',
    contextRefs: ['PRIVATE_CONTEXT_CANARY'], constraints: ['USER_CONSTRAINT_CANARY'],
  }).execution;
  const task = {
    agent_id: 'grid', runtime_id: 'openclaw', objective: 'USER_OBJECTIVE_CANARY',
    repository_context: { execution: { ...execution,
      handoffGrants: [{ id: 'GRANT_CANARY', objective: 'GRANT_OBJECTIVE_CANARY' }] } },
  };
  const policy = executionReceiptPolicy(task);
  assert.match(policy, /server-authored response serialization contract/);
  assert.match(policy, /SNFX_EXECUTION_RECEIPT\n\{"schemaVersion":1/);
  assert.match(policy, /"operation":"permission.review"/);
  assert.match(policy, /grants no tools, actions, approvals, handoffs, or access/);
  assert.doesNotMatch(policy, /CANARY/);
  assert.strictEqual(executionReceiptPolicy({ objective: 'Unstructured task' }), null);
  assert.throws(() => executionReceiptPolicy({
    ...task, repository_context: { execution: { ...execution, operation: 'message.send' } },
  }), /no longer allowed/);
  const channelTask = {
    agent_id: 'nexus', runtime_id: 'openclaw', objective: 'Inspect channel readiness',
    repository_context: { execution: normaliseExecutionRequest('nexus', 'openclaw', {
      operation: 'channels.inspect', approvalMode: 'observe', channels: ['signal'],
    }, 'Check Signal connection status only.').execution },
  };
  const channelPolicy = executionReceiptPolicy(channelTask);
  assert.match(channelPolicy, /"projection":/);
  assert.strictEqual(channelPolicy.slice(channelPolicy.indexOf('SNFX_EXECUTION_RECEIPT')),
    executionPrompt(channelTask).slice(executionPrompt(channelTask).lastIndexOf('SNFX_EXECUTION_RECEIPT')),
    'system and user serialization schemas must not drift');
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
  assert.match(prompt, /Allowed owning tool prefixes: \["unifi_protect__"\]/);
  assert.match(prompt, /PostgreSQL, media, shell/);
  assert.match(prompt, /grants no mutation tool authority/);
  assert.match(prompt, /Never invent shell commands, approval tokens/);
});

check('exact KEEPER hygiene requests become bounded read-only aggregate operations', () => {
  const execution = boundedExecutionForTask(
    'keeper',
    'openclaw',
    'Inspect memory hygiene status read-only and propose no mutations.',
  );
  assert.strictEqual(execution.operation, 'memory.hygiene_status');
  const normalized = normaliseExecutionRequest('keeper', 'openclaw', execution).execution;
  assert.strictEqual(normalized.timeoutMs, null);
  assert.deepStrictEqual(normalized.allowedTools, [
    'postgres__analyze_db_health', 'postgres__list_schemas', 'postgres__list_objects', 'postgres__get_object_details',
  ]);
  assert.strictEqual(normalized.resultSchema, 'memory-hygiene-status-v1');
  const prompt = executionPrompt({
    agent_id: 'keeper',
    runtime_id: 'openclaw',
    objective: 'Inspect memory hygiene status read-only and propose no mutations.',
    repository_context: { execution: normalized },
  });
  assert.match(prompt, /aggregate status and counts only/i);
  assert.match(prompt, /Do not include memory keys, values, excerpts/i);
});

check('KEEPER hygiene receipts discard private prose and preserve only aggregate status', () => {
  const parsed = parseExecutionResult(
    'private-memory-value=DO_NOT_PERSIST\nSNFX_EXECUTION_RECEIPT\n'
      + JSON.stringify({
        schemaVersion: 1,
        status: 'completed',
        operation: 'memory.hygiene_status',
        summary: 'private-memory-value=DO_NOT_PERSIST',
        evidence: [
          { check: 'schema', status: 'ok', count: 0 },
          { check: 'duplicates', status: 'warning', count: 2 },
          { check: 'provenance', status: 'ok', count: 0 },
          { check: 'stale_proposals', status: 'unavailable', count: 0 },
        ],
        changes: [],
        validation: ['private-memory-value=VALIDATION_MUST_NOT_PERSIST'],
        handoffs: [],
        errors: ['private-memory-value=ERROR_MUST_NOT_PERSIST'],
      }),
    'memory.hygiene_status',
  );
  assert.strictEqual(parsed.receipt.valid, true);
  assert.match(parsed.text, /^Memory hygiene status:/);
  assert.strictEqual(parsed.receipt.status, 'blocked', 'unavailable requested checks cannot claim full completion');
  assert.doesNotMatch(JSON.stringify(parsed), /DO_NOT_PERSIST/);
  assert.doesNotMatch(JSON.stringify(parsed), /MUST_NOT_PERSIST/);
  assert.deepStrictEqual(parsed.receipt.changes, []);
  assert.deepStrictEqual(parsed.receipt.validation, []);
  assert.deepStrictEqual(parsed.receipt.errors, []);
  const execution = normaliseExecutionRequest('keeper', 'openclaw', {
    operation: 'memory.hygiene_status', approvalMode: 'observe',
  }).execution;
  const audit = [{ toolName: 'postgres__list_schemas', action: 'tool.action.finished', status: 'succeeded' }];
  assert.strictEqual(validateExecutionGrounding(parsed, execution, audit).receipt.error,
    'memory_hygiene_evidence_unavailable', 'metadata reads cannot prove duplicate/provenance memory counts');
  const unavailable = {
    ...parsed,
    receipt: { ...parsed.receipt, evidence: parsed.receipt.evidence.map((item) =>
      ({ ...item, status: 'unavailable', count: 0 })) },
  };
  assert.strictEqual(validateExecutionGrounding(unavailable, execution, []).receipt.valid, true);
  const schemaOnly = {
    ...unavailable,
    receipt: { ...unavailable.receipt, evidence: unavailable.receipt.evidence.map((item) =>
      item.check === 'schema' ? { ...item, status: 'ok' } : item) },
  };
  assert.strictEqual(validateExecutionGrounding(schemaOnly, execution, audit).receipt.valid, true);
  assert.strictEqual(validateExecutionGrounding(schemaOnly, execution, []).receipt.valid, false,
    'even schema status needs a real successful metadata read');
});

check('ENVOY public protocol research freezes public-only tools and forbids private dispatch', () => {
  const execution = boundedExecutionForTask(
    'atlas',
    'openclaw',
    'Research the current MCP protocol version on the public web; do not use private MCP or send externally.',
  );
  assert.strictEqual(execution.operation, 'public.protocol_research');
  const normalized = normaliseExecutionRequest('atlas', 'openclaw', execution).execution;
  assert.deepStrictEqual(normalized.allowedTools, ['web_search', 'public.web']);
  assert.deepStrictEqual(
    normalized.forbiddenTools,
    ['knowledge_search', 'knowledge_get_document', 'message.send'],
  );
  const prompt = executionPrompt({
    agent_id: 'atlas',
    runtime_id: 'openclaw',
    objective: 'Research the current MCP protocol version on the public web.',
    repository_context: { execution: normalized },
  });
  assert.match(prompt, /Use public web research only/);
  assert.match(prompt, /Do not use private MCP, memory, messaging, or external-send tools/);
});

check('ENVOY public research receipts persist public evidence without private prose', () => {
  const parsed = parseExecutionResult(
    'private MCP result: DO_NOT_PERSIST\nSNFX_EXECUTION_RECEIPT\n'
      + JSON.stringify({
        schemaVersion: 1,
        status: 'completed',
        operation: 'public.protocol_research',
        summary: 'DO_NOT_PERSIST',
        evidence: [{
          url: 'https://modelcontextprotocol.io/specification/2025-06-18',
          version: '2025-06-18',
          sourceDate: '2025-06-18',
        }],
        changes: [],
        validation: ['private MCP result: VALIDATION_MUST_NOT_PERSIST'],
        handoffs: [],
        errors: ['private MCP result: ERROR_MUST_NOT_PERSIST'],
      }),
    'public.protocol_research',
  );
  assert.strictEqual(parsed.receipt.valid, true);
  assert.match(parsed.text, /Current MCP protocol version: 2025-06-18/);
  assert.doesNotMatch(JSON.stringify(parsed), /DO_NOT_PERSIST/);
  assert.doesNotMatch(JSON.stringify(parsed), /MUST_NOT_PERSIST/);
  assert.match(JSON.stringify(parsed.receipt.evidence), /modelcontextprotocol\.io/);
  assert.deepStrictEqual(parsed.receipt.validation, []);
  assert.deepStrictEqual(parsed.receipt.errors, []);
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
        evidence: ['tool:unifi_network__read'],
        changes: [],
        validation: ['readiness receipt checked'],
        handoffs: [],
        errors: [],
      }),
    execution.operation,
  );
  assert.strictEqual(validateExecutionGrounding(parsed, execution, [{
    toolName: 'unifi_network__read',
    action: 'tool.action.finished',
    status: 'succeeded',
  }]).receipt.valid, true);
  assert.strictEqual(validateExecutionGrounding(parsed, execution, [{
    toolName: 'postgres__health',
    action: 'tool.action.finished',
    status: 'succeeded',
  }]).receipt.error, 'missing_grounding_tool_receipt');
  assert.strictEqual(validateExecutionGrounding(parsed, execution, [{
    toolName: 'unifi_protect__read',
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
    evidence: ['tool:unifi_protect__read'],
    changes: [],
    validation: ['schema inspected'],
    handoffs: [],
    errors: [],
  };
  const events = [{
    toolName: 'unifi_protect__read',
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

check('completed sends require verified delivery evidence', () => {
  const parsed = parseExecutionResult(
    'Sent.\nSNFX_EXECUTION_RECEIPT\n'
      + JSON.stringify({
        schemaVersion: 1,
        status: 'completed',
        operation: 'message.send',
        summary: 'Sent.',
        evidence: [],
        changes: ['message sent'],
        validation: [],
        handoffs: [],
        errors: [],
      }),
    'message.send',
  );
  assert.strictEqual(parsed.receipt.valid, false);
  assert.strictEqual(parsed.receipt.error, 'missing_delivery_receipt');
});

check('board actions are constrained by agent ownership and authorization', () => {
  assert.strictEqual(
    boardActionPermission('atlas', 'scout', 'linkedin.scheduler.draft', 'prepare').ok,
    false,
  );
  assert.match(
    boardActionPermission('atlas', 'scout', 'linkedin.scheduler.draft', 'prepare').error,
    /runtime is not allowed/,
  );
  assert.ok(contracts.agents.frost.handoffs.some(handoff => handoff.to === 'atlas'));
  assert.ok(contracts.agents.atlas.skills.openclaw.includes('envoy-linkedin'));
  assert.strictEqual(
    boardActionPermission('atlas', 'openclaw', 'linkedin.scheduler.draft', 'prepare').ok,
    true,
  );
  assert.ok(operationFor('atlas', 'openclaw', 'linkedin.draft'));
  assert.strictEqual(operationFor('atlas', 'copilot', 'linkedin.draft'), null);
  assert.strictEqual(
    publicContract('atlas', ['openclaw']).operations.some(operation => operation.id === 'linkedin.draft'),
    true,
  );
  assert.strictEqual(
    publicContract('atlas', ['scout']).operations.some(operation => operation.id === 'linkedin.draft'),
    false,
  );
  assert.match(
    boardActionPermission('atlas', 'scout', 'message.send', 'prepare').error,
    /runtime is not allowed/,
  );
  assert.match(
    boardActionPermission('atlas', 'openclaw', 'message.send', 'prepare').error,
    /not owned/,
  );
  assert.match(
    boardActionPermission('nexus', 'openclaw', 'message.send', 'prepare').error,
    /requires execute/,
  );
  assert.match(
    boardActionPermission(
      'hearth', 'openclaw', 'investigation.run', 'execute', 'home.control',
    ).error,
    /not owned/,
  );
  assert.strictEqual(boardActionPermission('hearth', 'openclaw', 'media.read', 'execute', 'media.search').ok, true);
  assert.strictEqual(boardActionPermission('hearth', 'openclaw', 'media.read', 'prepare', 'media.search').ok, true);
  assert.strictEqual(boardActionPermission('hearth', 'openclaw', 'media.read', 'observe', 'media.search').ok, true);
  assert.strictEqual(boardActionPermission('hearth', 'openclaw', 'media.read', 'invalid', 'media.search').ok, false);
  assert.strictEqual(boardActionPermission('hearth', 'openclaw', 'media.request', 'observe', 'media.request').ok, false);
  assert.strictEqual(boardActionPermission('hearth', 'openclaw', 'media.request', 'prepare', 'media.request').ok, true);
});

check('personal mail/calendar declaration belongs to NEXUS without moving other Graph scopes', () => {
  const mailCalendar = [
    'outlook_mail_read', 'outlook_mail_write', 'outlook_calendar_read', 'outlook_calendar_write',
  ];
  for (const tool of mailCalendar) {
    assert.ok(contracts.agents.nexus.tools.openclaw.includes(tool));
    assert.strictEqual(contracts.agents.hearth.tools.openclaw.includes(tool), false);
  }
  for (const tool of ['onedrive_read', 'onedrive_update', 'microsoft_todo_read', 'microsoft_todo_write']) {
    assert.strictEqual(contracts.agents.nexus.tools.openclaw.includes(tool), false);
  }
  assert.ok(contracts.agents.nexus.tools.openclaw.includes('communication_read'));
  assert.ok(contracts.agents.nexus.tools.openclaw.includes('messaging_send'));
  assert.ok(contracts.agents.nexus.tools.openclaw.includes('frost_call'));
  assert.ok(contracts.agents.nexus.tools.openclaw.includes('nexus_call'));
  assert.ok(contracts.agents.nexus.tools.openclaw.includes('nexus_messaging_send'));
  assert.strictEqual(contracts.agents.atlas.tools.openclaw.includes('messaging_send'), false);
  assert.strictEqual(contracts.agents.atlas.operations['message.send'], undefined);
  assert.ok(operationFor('nexus', 'openclaw', 'call.prepare'));
  assert.ok(operationFor('nexus', 'openclaw', 'call.inspect'));
  assert.strictEqual(operationFor('nexus', 'openclaw', 'call.start')?.policy.approval, 'execute');
  assert.match(contracts.agents.nexus.decisionBoundary, /effects-ledger receipt/);
  assert.match(contracts.agents.nexus.decisionBoundary, /receipt-bound NEXUS call tool/);
  const routes = new Map(contracts.agents.frost.handoffs.map(handoff => [handoff.to, handoff.when]));
  assert.match(routes.get('nexus'), /messaging, calls, executive tasks and brief/);
  assert.match(routes.get('atlas'), /research, influence, learning or social drafts/);
  for (const retired of ['echo', 'sentinel', 'curator', 'aureus', 'pulse', 'envoy']) {
    assert.strictEqual(routes.has(retired), false, `${retired} is retired and never a route target`);
  }
});

check('public contracts omit tool internals while exposing decisions and handoffs', () => {
  const value = publicContract('keeper', ['scout', 'openclaw']);
  assert.strictEqual(value.mandate.includes('knowledge, memory and provenance'), true);
  assert.strictEqual(value.operations.some((item) => item.id === 'memory.write_approved'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(value, 'tools'), false);
});

check('every tracked OpenClaw skill has strict canonical governance metadata', () => {
  const validated = validateTrackedSkills(path.join(__dirname, '..'));
  assert.deepStrictEqual(validated.map((skill) => skill.path), TRACKED_SKILLS);
  assert.strictEqual(validated.find((skill) => skill.name === 'stock-tracker')
    .metadata.capability_approvals['market.read'], 'observe');
  assert.strictEqual(validated.find((skill) => skill.name === 'homeassistant-authoritative')
    .metadata.capability_approvals['home.control'], 'prepare');
  const linkedin = validated.find((skill) => skill.name === 'envoy-linkedin');
  assert.deepStrictEqual(linkedin.metadata.canonical_agents, ['atlas']);
  assert.deepStrictEqual(linkedin.metadata.trust_domains, ['private']);
  assert.deepStrictEqual(linkedin.metadata.allowed_capabilities, ['draft.create']);
  assert.deepStrictEqual(linkedin.allowedTools, ['web_search', 'llama__*']);
  assert.match(linkedin.body, /Do not modify, manually run, replay or repurpose/);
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
