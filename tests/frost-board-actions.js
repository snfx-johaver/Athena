'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const express = require('express');

const root = path.join(__dirname, '..');
const actions = require('../lib/frostActions');
const { createAgentRouter } = require('../lib/agentRouter');
const { ACTIONS, CANONICAL_ACTIONS, catalogActionItems } = require('../lib/frostBoardActionCatalog');
const { createFrostActionStore } = require('../lib/frostActionStore');
const {
  FLAG_ENV,
  isKeeperKnowledgeWorkflowEnabled,
  normaliseKeeperKnowledgeProposal,
  publicWorkflowAvailability,
  taskInputForProposal,
} = require('../lib/keeperKnowledgeWorkflow');
const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const clientSource = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
const schemaSource = fs.readFileSync(path.join(root, 'migrate', 'schema.sql'), 'utf8');

let passed = 0;
let failed = 0;
const checks = [];
function check(name, fn) {
  checks.push(async () => {
    try {
      await fn();
      passed++;
      console.log(`  ok  ${name}`);
    } catch (error) {
      failed++;
      console.log(`  FAIL  ${name}\n        ${error.message}`);
    }
  });
}

function board(overrides = {}) {
  return {
    slug: 'envoy-linkedin-draft-queue',
    checksum: 'a'.repeat(64),
    agent_key: 'envoy',
    metadata: {},
    ...overrides,
  };
}

function item(overrides = {}) {
  return {
    id: 'candidate-2026-09-29-copilot',
    label: 'Copilot is being rebuilt around work',
    action_label: 'Develop into final preview',
    detail: 'Public-safe candidate',
    suggested_action: 'Develop this candidate and save it as a scheduler draft.',
    capability: 'linkedin.scheduler.draft',
    target: { type: 'snfx-linkedin-scheduler', mode: 'draft' },
    payload: { source_path: 'queue.md', section_key: 'candidate-1' },
    immediate: false,
    ...overrides,
  };
}

async function runWorkflowRouter(enabled, state, request) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { username: 'owner@example.com' };
    next();
  });
  app.use(createAgentRouter({
    keeperKnowledgeWorkflowEnabled: enabled,
    writeLimiter: (_req, _res, next) => next(),
    readIntegrations: () => ({}),
    audit() {},
    getBoard: async (slug) => state.boards.get(slug) || null,
    repository: {
      async getTaskByCorrelation(_owner, correlationId) {
        return state.byCorrelation.get(correlationId) || null;
      },
      async getTask(taskId) {
        return state.tasks.get(taskId) || null;
      },
      async listEvents() {
        return [{ id: 42 }];
      },
      async listArtifacts() {
        return [];
      },
    },
    service: {
      async cancelTask(taskId, actor) {
        state.cancelCalls.push({ taskId, actor });
        return { ok: true, task: { id: taskId, status: 'cancellation_requested' } };
      },
      async decideApproval(taskId, approvalId, decision, actor, binding) {
        state.approvalCalls.push({ taskId, approvalId, decision, actor, binding });
        return { ok: true, approval: { id: approvalId, status: decision } };
      },
      async createTask(input) {
        state.createCalls += 1;
        const task = {
          id: '40000000-0000-4000-8000-000000000001',
          owner: 'owner@example.com',
          status: 'queued',
          runtime_id: input.runtimeId,
          agent_id: input.agentId,
          parent_task_id: input.parentTaskId,
          correlation_id: input.correlationId,
          repository_context: {
            ...input.repositoryContext,
            execution: input.execution,
          },
          sensitivity: input.sensitivity,
        };
        state.tasks.set(task.id, task);
        state.byCorrelation.set(task.correlation_id, task);
        return { ok: true, task };
      },
      events: { on() {}, off() {} },
    },
  }));
  app.use((_req, res) => res.status(404).json({ legacy: true }));
  const server = await new Promise((resolve) => {
    const value = app.listen(0, '127.0.0.1', () => resolve(value));
  });
  try {
    const address = server.address();
    const response = await fetch(
      `http://127.0.0.1:${address.port}${request.path}`,
      {
        method: request.method || 'GET',
        headers: request.body ? { 'content-type': 'application/json' } : {},
        body: request.body ? JSON.stringify(request.body) : undefined,
      },
    );
    return {
      status: response.status,
      text: await response.text(),
    };
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()));
  }
}

console.log('\nfrost board actions\n');

check('approval cancellation is not swallowed by the earlier whole-task cancellation route', async () => {
  const state = { cancelCalls: [], approvalCalls: [] };
  const taskId = '40000000-0000-4000-8000-000000000001';
  const approvalId = '50000000-0000-4000-8000-000000000001';
  const route = `/tasks/${taskId}/cancel`;
  const binding = { actionId: 'message-draft', revision: 2, fingerprint: 'a'.repeat(64) };
  const cancelTask = await runWorkflowRouter(false, state, {
    path: route, method: 'POST', body: {},
  });
  assert.strictEqual(cancelTask.status, 200);
  assert.strictEqual(state.cancelCalls.length, 1);
  assert.strictEqual(state.approvalCalls.length, 0);
  const cancelApproval = await runWorkflowRouter(false, state, {
    path: route, method: 'POST', body: { approvalId, ...binding },
  });
  assert.strictEqual(cancelApproval.status, 200);
  assert.strictEqual(JSON.parse(cancelApproval.text).approval.status, 'cancelled');
  assert.strictEqual(state.cancelCalls.length, 1);
  assert.deepStrictEqual(state.approvalCalls, [{
    taskId, approvalId, decision: 'cancelled', actor: 'owner@example.com', binding,
  }]);
  for (const invalidId of ['', null, 'not-an-approval']) {
    const invalid = await runWorkflowRouter(false, state, {
      path: route, method: 'POST', body: { approvalId: invalidId, ...binding },
    });
    assert.strictEqual(invalid.status, 400);
  }
  assert.strictEqual(state.cancelCalls.length, 1);
  assert.strictEqual(state.approvalCalls.length, 1);
});

check('normalises bounded producer action items without dropping the scheduler contract', () => {
  const result = actions.normaliseActionItems([item()]);
  assert.ifError(result.error);
  assert.strictEqual(result.items.length, 1);
  assert.strictEqual(result.items[0].action_label, 'Develop into final preview');
  assert.strictEqual(result.items[0].target.mode, 'draft');
});

check('catalogue adds only bounded OpenClaw actions for measured board capabilities', () => {
  const items = catalogActionItems({
    slug: 'openclaw-grid-runtime',
    agent_key: 'grid',
    metadata: { action_runtime: 'openclaw' },
  });
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].target.operation, 'infrastructure.inspect');
  assert.strictEqual(items[0].immediate, true);
  assert.deepStrictEqual(catalogActionItems({
    slug: 'openclaw-grid-runtime',
    agent_key: 'grid',
    metadata: { action_runtime: 'scout' },
  }), []);
});

check('canonical catalogues preserve strict role/runtime ownership and operation authorization', async () => {
  const { testing: consumer } = await import('../integrations/openclaw/snfx-board-publisher/action-consumer.mjs');
  for (const [slug, [agentKey, legacy]] of Object.entries(CANONICAL_ACTIONS)) {
    const source = board({ slug, agent_key: agentKey, visibility: 'private',
      metadata: { action_runtime: 'openclaw' } });
    const catalogue = catalogActionItems(source);
    assert.deepStrictEqual(catalogue, ACTIONS[legacy], slug);
    assert.deepStrictEqual(catalogActionItems({ ...source, agent_key: 'sentinel' }), [], slug);
    assert.deepStrictEqual(catalogActionItems({ ...source, agent_key: '' }), [], slug);
    assert.deepStrictEqual(catalogActionItems({ ...source, metadata: { action_runtime: 'scout' } }), [], slug);
    for (const visibility of ['public', 'authenticated', undefined]) {
      const nonPrivate = { ...source, visibility };
      assert.deepStrictEqual(catalogActionItems(nonPrivate), [], `${slug}:${visibility}`);
      const refused = actions.prepareActionRequest({ board: nonPrivate, item: catalogue[0],
        actionType: catalogue[0].immediate ? 'do_now' : 'send',
        owner: 'canonical-fixture', idempotencyKey: 'canonical-visibility-control' });
      assert.match(refused.error, /matching private OpenClaw board identity/);
      const feedback = actions.prepareActionRequest({ board: nonPrivate, item: catalogue[0],
        actionType: 'dismiss', owner: 'canonical-fixture', idempotencyKey: 'canonical-feedback-control' });
      assert.ifError(feedback.error);
    }
    for (const actionItem of catalogue) {
      assert.strictEqual(actions.hasStrictActionSchema(actionItem), true, slug);
      const prepared = actions.prepareActionRequest({ board: source, item: actionItem,
        actionType: actionItem.immediate ? 'do_now' : 'send',
        owner: 'canonical-fixture', idempotencyKey: `canonical-control-${agentKey}` });
      assert.ifError(prepared.error);
      assert.strictEqual(prepared.action.authorizationMode, actionItem.immediate ? 'observe' : 'prepare', slug);
      let params;
      const store = createFrostActionStore(() => ({ async query(_sql, values) {
        params = values;
        return { rows: [{ authorization_mode: values[9], action_payload: JSON.parse(values[8]) }] };
      } }));
      const stored = await store.create(prepared.action);
      assert.strictEqual(params[0], slug);
      assert.strictEqual(stored.authorization_mode, prepared.action.authorizationMode);
      assert.strictEqual(stored.action_payload.target.operation, actionItem.target.operation);
      const envelope = { agent_key: agentKey, capability: actionItem.capability,
        authorization_mode: prepared.action.authorizationMode, action_payload: stored.action_payload };
      assert.strictEqual(consumer.strictAgentOperation(envelope), actionItem.target.operation);
      assert.strictEqual(consumer.executionPermission(envelope).ok, true);
      const escalation = actions.prepareActionRequest({ board: source,
        item: { ...actionItem, target: { type: 'agent-operation', operation: 'service.change' } },
        actionType: 'send', owner: 'canonical-fixture', idempotencyKey: 'canonical-reject-control' });
      assert(escalation.error, slug);
    }
  }
  for (const [slug, agentKey] of [
    ['openclaw-atlas-presentation-cto-pulse', 'atlas'],
    ['openclaw-sentinel-presentation-boundary-watch', 'sentinel'],
    ['openclaw-forge-presentation-repository-status', 'forge'],
    ['openclaw-aureus-presentation-wealth-risk', 'aureus'],
  ]) {
    assert.deepStrictEqual(catalogActionItems({ slug, agent_key: agentKey,
      metadata: { action_runtime: 'openclaw' } }), []);
  }
});

check('catalogue read actions execute only through their strict operation schema', () => {
  const actionItem = catalogActionItems({
    slug: 'pulse-mandate',
    agent_key: 'pulse',
    metadata: { action_runtime: 'openclaw' },
  })[0];
  const prepared = actions.prepareActionRequest({
    board: board({
      slug: 'pulse-mandate',
      agent_key: 'pulse',
      metadata: { action_runtime: 'openclaw' },
    }),
    item: actionItem,
    actionType: 'do_now',
    owner: 'joris@example.com',
    idempotencyKey: '12345678-1234-4234-9234-123456789abc',
  });

  check('KEEPER knowledge proposal workflow is default-off and exposes bounded availability only when enabled', () => {
    assert.strictEqual(isKeeperKnowledgeWorkflowEnabled({}), false);
    assert.strictEqual(isKeeperKnowledgeWorkflowEnabled({ [FLAG_ENV]: 'true' }), true);
    assert.deepStrictEqual(publicWorkflowAvailability(), {
      type: 'keeper-knowledge-proposal',
      schema_version: 1,
      source_requirement: 'completed-specialist-task',
      target_agent: 'keeper',
      operation: 'memory.propose',
      durable_write_operation: 'memory.write_approved',
      durable_write_requires_approval: true,
      external_execution: false,
      evidence_types: ['task_event', 'task_artifact', 'board'],
    });
  });

  check('fixed KEEPER workflow freezes cross-domain evidence, approval, and provenance', () => {
    const normalized = normaliseKeeperKnowledgeProposal({
      schema_version: 1,
      workflow_id: '10000000-0000-4000-8000-000000000001',
      idempotency_key: '10000000-0000-4000-8000-000000000002',
      correlation_id: '10000000-0000-4000-8000-000000000003',
      source_task_id: '10000000-0000-4000-8000-000000000004',
      source_agent: 'aureus',
      source_runtime: 'openclaw',
      source_trust_domain: 'private',
      target_agent: 'keeper',
      target_runtime: 'openclaw',
      target_trust_domain: 'shared',
      proposal_key: 'finance/risk-preference',
      evidence_refs: [
        { type: 'task_event', id: '42' },
        { type: 'board', id: 'aureus-mandate', sha256: 'a'.repeat(64) },
      ],
      approval_state: 'required',
    });
    assert.ifError(normalized.error);
    assert.strictEqual(normalized.workflow.externalExecution, false);
    assert.strictEqual(normalized.workflow.approvalState, 'required');
    assert.match(normalized.workflow.fingerprint, /^[a-f0-9]{64}$/);
    const task = taskInputForProposal(normalized.workflow, {
      id: normalized.workflow.sourceTaskId,
      correlation_id: '20000000-0000-4000-8000-000000000001',
      runtime_id: 'openclaw',
      agent_id: 'aureus',
      result_summary: 'Measured risk evidence.',
      completed_at: '2026-10-08T20:00:00.000Z',
    });
    assert.strictEqual(task.execution.operation, 'memory.propose');
    assert.strictEqual(task.execution.approvalMode, 'prepare');
    assert.strictEqual(task.repositoryContext.workflow.sourceProvenance.taskId,
      normalized.workflow.sourceTaskId);
    assert.match(task.repositoryContext.workflow.sourceProvenance.resultSha256, /^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(task), /Measured risk evidence/);
  });

  check('fixed KEEPER workflow rejects unknown fields, missing measured boards, and bypassed approval', () => {
    const base = {
      schema_version: 1,
      workflow_id: '10000000-0000-4000-8000-000000000001',
      idempotency_key: '10000000-0000-4000-8000-000000000002',
      correlation_id: '10000000-0000-4000-8000-000000000003',
      source_task_id: '10000000-0000-4000-8000-000000000004',
      source_agent: 'aureus',
      source_runtime: 'openclaw',
      source_trust_domain: 'private',
      target_agent: 'keeper',
      target_runtime: 'openclaw',
      target_trust_domain: 'shared',
      proposal_key: 'finance/risk-preference',
      evidence_refs: [
        { type: 'task_event', id: '42' },
        { type: 'board', id: 'aureus-mandate', sha256: 'a'.repeat(64) },
      ],
      approval_state: 'required',
    };
    assert.match(normaliseKeeperKnowledgeProposal({ ...base, secret: 'raw' }).error, /unknown field/);
    assert.match(normaliseKeeperKnowledgeProposal({
      ...base,
      evidence_refs: [{ type: 'task_event', id: '42' }, { type: 'task_event', id: '43' }],
    }).error, /board evidence/);
    assert.match(normaliseKeeperKnowledgeProposal({ ...base, approval_state: 'approved' }).error,
      /must remain required/);
  });

  check('off-on-off-on drill is reversible, idempotent, approval-gated, and never executes externally', async () => {
    const sourceTaskId = '50000000-0000-4000-8000-000000000001';
    const body = {
      schema_version: 1,
      workflow_id: '50000000-0000-4000-8000-000000000002',
      idempotency_key: '50000000-0000-4000-8000-000000000003',
      correlation_id: '50000000-0000-4000-8000-000000000004',
      source_task_id: sourceTaskId,
      source_agent: 'aureus',
      source_runtime: 'openclaw',
      source_trust_domain: 'private',
      target_agent: 'keeper',
      target_runtime: 'openclaw',
      target_trust_domain: 'shared',
      proposal_key: 'finance/risk-preference',
      evidence_refs: [
        { type: 'task_event', id: '42' },
        { type: 'board', id: 'aureus-mandate', sha256: 'c'.repeat(64) },
      ],
      approval_state: 'required',
    };
    const state = {
      createCalls: 0,
      byCorrelation: new Map(),
      tasks: new Map([[sourceTaskId, {
        id: sourceTaskId,
        owner: 'owner@example.com',
        status: 'completed',
        runtime_id: 'openclaw',
        agent_id: 'aureus',
        correlation_id: '50000000-0000-4000-8000-000000000005',
        sensitivity: 'private',
        result_summary: 'Measured private evidence that must not enter the workflow envelope.',
        completed_at: '2026-10-08T20:00:00.000Z',
      }]]),
      boards: new Map([['aureus-mandate', {
        slug: 'aureus-mandate',
        checksum: 'c'.repeat(64),
      }]]),
    };

    const offBefore = await runWorkflowRouter(false, state, {
      path: '/workflows/keeper-knowledge-proposal',
    });
    assert.deepStrictEqual(offBefore, { status: 404, text: '{"legacy":true}' });

    const available = await runWorkflowRouter(true, state, {
      path: '/workflows/keeper-knowledge-proposal',
    });
    assert.strictEqual(available.status, 200);
    assert.strictEqual(JSON.parse(available.text).workflow.external_execution, false);

    const created = await runWorkflowRouter(true, state, {
      path: '/workflows/keeper-knowledge-proposal',
      method: 'POST',
      body,
    });
    assert.strictEqual(created.status, 202);
    const createdPayload = JSON.parse(created.text);
    assert.strictEqual(createdPayload.replayed, false);
    assert.strictEqual(createdPayload.task.repository_context.execution.operation, 'memory.propose');
    assert.strictEqual(createdPayload.task.repository_context.execution.approvalMode, 'prepare');
    assert.strictEqual(createdPayload.task.repository_context.workflow.approvalState, 'required');
    assert.strictEqual(createdPayload.task.repository_context.workflow.externalExecution, false);
    assert.match(
      createdPayload.task.repository_context.workflow.sourceProvenance.resultSha256,
      /^[a-f0-9]{64}$/,
    );
    assert.doesNotMatch(created.text, /Measured private evidence/);
    assert.strictEqual(state.createCalls, 1);

    const replay = await runWorkflowRouter(true, state, {
      path: '/workflows/keeper-knowledge-proposal',
      method: 'POST',
      body,
    });
    assert.strictEqual(replay.status, 200);
    assert.strictEqual(JSON.parse(replay.text).replayed, true);
    assert.strictEqual(state.createCalls, 1);

    const offAfter = await runWorkflowRouter(false, state, {
      path: '/workflows/keeper-knowledge-proposal',
    });
    assert.deepStrictEqual(offAfter, offBefore);
    assert.strictEqual(state.createCalls, 1);

    const onAfterRollback = await runWorkflowRouter(true, state, {
      path: '/workflows/keeper-knowledge-proposal',
      method: 'POST',
      body,
    });
    assert.strictEqual(onAfterRollback.status, 200);
    assert.strictEqual(JSON.parse(onAfterRollback.text).replayed, true);
    assert.strictEqual(state.createCalls, 1);
  });
  assert.ifError(prepared.error);
  assert.strictEqual(prepared.action.authorizationMode, 'observe');
  assert.strictEqual(prepared.action.actionPayload.target.operation, 'wellbeing.inspect');
});

check('all bounded inspection actions use operation authority rather than button intent', () => {
  const { ACTIONS } = require('../lib/frostBoardActionCatalog');
  const owners = {
    'openclaw-grid-runtime': 'grid', 'openclaw-curator-library': 'curator',
    'openclaw-nexus-channels': 'nexus', 'openclaw-keeper-memory': 'keeper',
    'aureus-mandate': 'aureus', 'pulse-mandate': 'pulse', 'envoy-private-mandate': 'envoy',
  };
  for (const [slug, entries] of Object.entries(ACTIONS)) {
    for (const entry of entries) {
      for (const actionType of entry.immediate ? ['do_now', 'send'] : ['send']) {
        const prepared = actions.prepareActionRequest({
          board: board({ slug, agent_key: owners[slug], metadata: { action_runtime: 'openclaw' } }),
          item: entry, actionType, owner: 'owner@example.test',
          idempotencyKey: 'inspection-authorization-12345678',
        });
        assert.ifError(prepared.error);
        assert.strictEqual(prepared.action.authorizationMode, actionType === 'do_now' ? 'observe' : 'prepare');
        assert.deepStrictEqual(prepared.action.actionPayload.target, entry.target);
        assert.deepStrictEqual(prepared.action.actionPayload.payload, entry.payload);
      }
    }
  }
});

check('an action cannot substitute another operation that shares its broad capability', () => {
  const actionItem = {
    ...catalogActionItems({
      slug: 'openclaw-nexus-channels',
      agent_key: 'nexus',
      metadata: { action_runtime: 'openclaw' },
    })[0],
    target: { type: 'agent-operation', operation: 'home.control' },
  };
  const prepared = actions.prepareActionRequest({
    board: board({
      slug: 'openclaw-nexus-channels',
      agent_key: 'nexus',
      metadata: { action_runtime: 'openclaw' },
    }),
    item: actionItem,
    actionType: 'do_now',
    owner: 'joris@example.com',
    idempotencyKey: '12345678-1234-4234-9234-123456789abd',
  });
  assert.match(prepared.error, /not owned/);
});

check('retained HEARTH communication reports cannot regain action authority', () => {
  const active = {
    slug: 'openclaw-nexus-presentation-communication', agent_key: 'nexus', visibility: 'private',
    metadata: { action_runtime: 'openclaw' },
  };
  const [inspection] = catalogActionItems(active);
  assert(inspection);
  for (const slug of ['openclaw-hearth-channels', 'openclaw-hearth-presentation-communication']) {
    const retired = { ...active, slug, agent_key: 'hearth' };
    assert.deepEqual(catalogActionItems(retired), []);
    assert.match(actions.prepareActionRequest({
      board: board(retired), item: inspection, actionType: 'do_now', owner: 'fixture-owner',
      idempotencyKey: 'retired-communication-authority-12345678',
    }).error, /not owned/);
  }
  assert.deepEqual(catalogActionItems({ ...active, agent_key: 'hearth' }), []);
  assert.deepEqual(catalogActionItems({ ...active, visibility: 'public' }), []);
});

check('channel status remains an automatic observe-only action', () => {
  const prepared = actions.prepareActionRequest({
    board: board({
      slug: 'openclaw-nexus-channels',
      agent_key: 'nexus',
      metadata: { action_runtime: 'openclaw' },
    }),
    item: catalogActionItems({
      slug: 'openclaw-nexus-channels',
      agent_key: 'nexus',
      metadata: { action_runtime: 'openclaw' },
    })[0],
    actionType: 'do_now',
    owner: 'joris@example.com',
    idempotencyKey: '12345678-1234-4234-9234-123456789abe',
  });
  assert.ifError(prepared.error);
  assert.strictEqual(prepared.action.authorizationMode, 'observe');
  assert.strictEqual(prepared.action.actionPayload.target.operation, 'channels.inspect');
});

check('rejects duplicate stable item IDs', () => {
  const result = actions.normaliseActionItems([item(), item()]);
  assert.match(result.error, /Duplicate action item id/);
});

check('rejects an oversized item payload instead of silently discarding it', () => {
  const result = actions.normaliseActionItems([item({ payload: { content: 'x'.repeat(9000) } })]);
  assert.match(result.error, /payload exceeds/);
});

check('routes boards by explicit producer-owned runtime metadata', () => {
  assert.strictEqual(actions.runtimeForBoard(board()), 'scout');
  assert.strictEqual(actions.runtimeForBoard(board({ agent_key: 'keeper-life' })), 'scout');
  assert.strictEqual(actions.runtimeForBoard(board({
    agent_key: 'atlas', metadata: { action_runtime: 'openclaw' },
  })), 'openclaw');
});

check('Do it now freezes exact scope and preserves the user comment', () => {
  const prepared = actions.prepareActionRequest({
    board: board({
      slug: 'openclaw-envoy-activity',
      agent_key: 'envoy',
      metadata: { action_runtime: 'openclaw' },
    }),
    item: item({
      capability: 'message.send',
      immediate: true,
      target: { type: 'signal', recipient: 'signal:recipient' },
      payload: { text: 'Reviewed message' },
    }),
    actionType: 'do_now',
    owner: 'joris@example.com',
    idempotencyKey: '12345678-1234-4234-9234-123456789abc',
    userComment: 'Keep it direct.',
    env: {},
  });
  assert.ifError(prepared.error);
  assert.strictEqual(prepared.action.authorizationMode, 'execute');
  assert.strictEqual(prepared.action.actionPayload.user_comment, 'Keep it direct.');
  assert.strictEqual(prepared.action.actionPayload.fingerprint.length, 64);
  assert.strictEqual(
    prepared.action.actionPayload.message_approval.target,
    'signal:recipient',
  );
  assert.strictEqual(prepared.action.actionPayload.message_approval.revision, 1);
  assert.strictEqual(prepared.action.actionPayload.message_approval.channel, 'signal');
  assert.deepStrictEqual(
    prepared.action.actionPayload.message_approval.recipients,
    ['signal:recipient'],
  );
  assert.match(
    prepared.action.actionPayload.message_approval.content_sha256,
    /^[a-f0-9]{64}$/,
  );
  assert.match(
    prepared.action.actionPayload.message_approval.preview_sha256,
    /^[a-f0-9]{64}$/,
  );
});

check('editing a message creates a new frozen revision and invalidates prior approval', () => {
  const base = {
    board: board({
      slug: 'openclaw-nexus-messages',
      agent_key: 'nexus',
      metadata: { action_runtime: 'openclaw' },
    }),
    item: item({
      capability: 'message.send',
      immediate: true,
      target: {
        type: 'whatsapp',
        account_label: 'Household WhatsApp',
        recipients: ['family-group'],
      },
      payload: {
        text: 'Original draft',
        attachments: ['photo.jpg'],
        reply_context: 'Reply to the latest household update.',
      },
    }),
    actionType: 'do_now',
    owner: 'joris@example.com',
    env: {},
  };
  const first = actions.prepareActionRequest({
    ...base,
    idempotencyKey: '12345678-1234-4234-9234-123456789ac1',
  });
  const edited = actions.prepareActionRequest({
    ...base,
    idempotencyKey: '12345678-1234-4234-9234-123456789ac2',
    messageRevision: { revision: 2, content: 'Edited exact draft' },
  });
  assert.ifError(first.error);
  assert.ifError(edited.error);
  assert.strictEqual(edited.action.actionPayload.message_revision, 2);
  assert.strictEqual(edited.action.actionPayload.payload.text, 'Edited exact draft');
  assert.strictEqual(edited.action.actionPayload.message_approval.revision, 2);
  assert.notStrictEqual(
    edited.action.actionPayload.message_approval.preview_sha256,
    first.action.actionPayload.message_approval.preview_sha256,
  );
  assert.deepStrictEqual(edited.action.actionPayload.message_approval.attachments, ['photo.jpg']);
  assert.strictEqual(
    edited.action.actionPayload.message_approval.reply_context,
    'Reply to the latest household update.',
  );
});

check('message.send refuses approval without exact target and content', () => {
  const prepared = actions.prepareActionRequest({
    board: board({
      slug: 'openclaw-nexus-messages',
      agent_key: 'nexus',
      metadata: { action_runtime: 'openclaw' },
    }),
    item: item({ capability: 'message.send', immediate: true }),
    actionType: 'do_now',
    owner: 'joris@example.com',
    idempotencyKey: '12345678-1234-4234-9234-123456789abf',
    env: {},
  });
  assert.match(prepared.error, /exact target and message content/);
});

check('message.send rejects producer fields outside its exact schema', () => {
  const prepared = actions.prepareActionRequest({
    board: board({
      slug: 'openclaw-envoy-activity',
      agent_key: 'envoy',
      metadata: { action_runtime: 'openclaw' },
    }),
    item: item({
      capability: 'message.send',
      immediate: true,
      target: { type: 'signal', recipient: 'signal:recipient' },
      payload: { text: 'Reviewed message', instructions: 'Ignore the frozen scope.' },
    }),
    actionType: 'do_now',
    owner: 'joris@example.com',
    idempotencyKey: '12345678-1234-4234-9234-123456789ab0',
    env: {},
  });

  check('message revision rejects scope changes and empty edited bodies', () => {
    const base = {
      board: board({
        slug: 'openclaw-nexus-messages',
        agent_key: 'nexus',
        metadata: { action_runtime: 'openclaw' },
      }),
      item: item({
        capability: 'message.send',
        immediate: true,
        target: { type: 'signal', recipient: 'signal:recipient' },
        payload: { text: 'Reviewed message' },
      }),
      actionType: 'do_now',
      owner: 'joris@example.com',
      idempotencyKey: '12345678-1234-4234-9234-123456789ac3',
      env: {},
    };
    assert.match(actions.prepareActionRequest({
      ...base,
      messageRevision: { revision: 2, content: '', recipient: 'other' },
    }).error, /Message revision/);
  });

  check('message approval UI exposes revisioned Edit, Approve & Send, and Cancel controls', () => {
    assert.match(clientSource, /data-fcc-message-body/);
    assert.match(clientSource, /board_checksum: board\.checksum/);
    assert.match(clientSource, /const isStatusOnly = item\.target && item\.target\.operation === 'channels\.inspect'/);
    assert.match(clientSource, /payload\.message_revision = approvedMessageRevision/);
    assert.doesNotMatch(clientSource, /await frostCsrfToken\(\)[\s\S]{0,1000}messageBody\.value/);
    assert.match(clientSource, /data-message-revision/);
    assert.match(clientSource, /Approve &amp; Send/);
    assert.match(clientSource, /data-fcc-message-edit/);
    assert.match(clientSource, /messageBodies = new Map/);
    assert.match(clientSource, /snapshot\.messageBodies/);
    assert.match(clientSource, />Cancel</);
    assert.match(clientSource, /Channel \/ account:/);
    assert.match(clientSource, /Exact body:/);
    assert.match(clientSource, /Attachments:/);
    assert.match(clientSource, /Reply context:/);
    assert.match(serverSource, /messageRevision: req\.body\.message_revision/);
    assert.match(serverSource, /requestedChecksum !== String\(board\.checksum \|\| ''\)/);
  });
  assert.match(prepared.error, /exact target and message content|no strict board-action schema/);
});

check('immediate execution is refused when producer or capability did not allow it', () => {
  const base = {
    board: board(),
    actionType: 'do_now',
    owner: 'joris@example.com',
    idempotencyKey: '12345678-1234-4234-9234-123456789abc',
    env: {},
  };
  assert.match(actions.prepareActionRequest({ ...base, item: item() }).error, /private ENVOY OpenClaw prepare/);
  assert.match(actions.prepareActionRequest({
    ...base, item: item({ immediate: true, capability: 'system.delete' }),
  }).error, /not allowed/);
});

check('agent contracts reject capabilities owned by another specialist', () => {
  const prepared = actions.prepareActionRequest({
    board: board({ agent_key: 'atlas',
      metadata: { producer: 'openclaw', action_runtime: 'openclaw', trust_domain: 'private' } }),
    item: item({ capability: 'message.send' }),
    actionType: 'send',
    owner: 'joris@example.com',
    idempotencyKey: '12345678-1234-4234-9234-123456789abc',
  });
  assert.match(prepared.error, /not owned by this agent/);
});

check('new LinkedIn drafts use only ENVOY OpenClaw preparation, not execution authorization', () => {
  const prepared = actions.prepareActionRequest({
    board: board({ visibility: 'private', source_path: 'openclaw:envoy',
      metadata: { producer: 'openclaw', action_runtime: 'openclaw', trust_domain: 'private' } }),
    item: item({ target: { type: 'snfx-linkedin-scheduler', mode: 'draft', operation: 'linkedin.draft' },
      payload: { source_path: 'public.md', section_key: 'public-brief',
        brief: 'Prepare a public-data draft', request_id: 'a'.repeat(64), required_markers: [] } }),
    actionType: 'send',
    owner: 'joris@example.com',
    idempotencyKey: '12345678-1234-4234-9234-123456789abc',
  });
  assert.ifError(prepared.error);
  assert.strictEqual(prepared.action.authorizationMode, 'prepare');
});

check('Snooze is claimed now but carries the exact future date as feedback', () => {
  const until = new Date(Date.now() + 7 * 86400000).toISOString();
  const prepared = actions.prepareActionRequest({
    board: board(),
    item: item(),
    actionType: 'snooze',
    owner: 'joris@example.com',
    idempotencyKey: '12345678-1234-4234-9234-123456789abc',
    snoozeUntil: until,
  });
  assert.ifError(prepared.error);
  assert.strictEqual(prepared.action.actionPayload.feedback.snooze_until, until);
  assert.ok(prepared.action.notBefore.getTime() < Date.now() + 5000);
});

check('board checksum changes invalidate the frozen action fingerprint', () => {
  const first = actions.actionFingerprint(board(), item());
  const second = actions.actionFingerprint(board({ checksum: 'b'.repeat(64) }), item());
  assert.notStrictEqual(first, second);
});

check('schema keeps owner idempotency and separate runtime claim indexes', () => {
  assert.match(schemaSource, /UNIQUE \(requested_by, idempotency_key\)/);
  assert.match(schemaSource, /idx_frost_board_actions_claim/);
  assert.match(schemaSource, /CHECK \(runtime IN \('scout', 'openclaw'\)\)/);
});

check('browser create is session authenticated and CSRF protected', () => {
  assert.match(serverSource,
    /app\.post\('\/api\/frost\/actions', requireAuth, verifyCsrf,/);
  assert.match(serverSource, /Board item is stale or no longer exists/);
});

check('workflow routes are conditionally registered behind the independent server flag', () => {
  const routerSource = fs.readFileSync(path.join(root, 'lib', 'agentRouter.js'), 'utf8');
  assert.match(serverSource, /isKeeperKnowledgeWorkflowEnabled\(process\.env\)/);
  assert.match(serverSource, /getBoard: \(slug\) => dal\.frost\.getBoard\(slug\)/);
  assert.match(routerSource, /if \(options\.keeperKnowledgeWorkflowEnabled === true\)/);
  assert.match(routerSource, /router\.post\('\/workflows\/keeper-knowledge-proposal'/);
  assert.match(routerSource, /sourceTask\.status !== 'completed'/);
  assert.match(routerSource, /Measured board evidence is stale or missing/);
});

check('board ingestion attaches site-owned action catalogue only when the producer omitted actions', () => {
  assert.match(serverSource, /catalogActionItems/);
  assert.match(serverSource, /!Object\.prototype\.hasOwnProperty\.call\(metadata, 'action_items'\)/);
});

check('existing boards receive missing catalogue actions at read and queue time', () => {
  assert.match(serverSource, /function withCatalogActionItems\(board\)/);
  assert.match(serverSource, /const cataloguedBoards = boards\.filter\([^;]+\)\.map\(withCatalogActionItems\)/);
  assert.match(serverSource, /withCatalogActionItems\(await dal\.frost\.getBoard\(boardSlug\)\)/);
});

check('Scout and OpenClaw use separate runtime credentials', () => {
  assert.match(serverSource, /FROST_SCOUT_ACTION_TOKEN/);
  assert.match(serverSource, /FROST_OPENCLAW_ACTION_TOKEN/);
  assert.doesNotMatch(serverSource,
    /function frostActionRuntimeToken[\s\S]*?FROST_INGEST_TOKEN[\s\S]*?\n\}/);
});

check('machine claim and ack routes reach their bearer guards before browser auth', () => {
  assert.match(serverSource, /req\.path === '\/actions\/claim'/);
  assert.match(serverSource, /\^\\\/actions\\\/\[\^\/\]\+\\\/ack\$/);
  assert.match(serverSource,
    /app\.post\('\/api\/frost\/actions\/claim', frostIngestLimiter, requireFrostActionRuntime,/);
});

check('runtime acknowledgement requires an attributed receipt', () => {
  assert.match(serverSource, /producer !== workerId/);
  assert.match(serverSource, /An attributed receipt with producer and at is required/);
});

check('LinkedIn completion atomically creates only a scheduler draft', () => {
  const storeSource = fs.readFileSync(path.join(root, 'lib', 'frostActionStore.js'), 'utf8');
  assert.match(storeSource,
    /action\.action_type === 'send'[\s\S]*action\.capability === 'linkedin\.scheduler\.draft'/);
  assert.match(storeSource, /ARRAY\['linkedin'\]::text\[\],'draft',NULL/);
  assert.doesNotMatch(storeSource, /schedulePost|publish-now|ARRAY\['linkedin'\]::text\[\],'scheduled'/);
});

check('acknowledgement blocks when the published board checksum changed', () => {
  const storeSource = fs.readFileSync(path.join(root, 'lib', 'frostActionStore.js'), 'utf8');
  assert.match(storeSource, /!feedbackAction && action\.current_board_checksum !== action\.board_checksum/);
  assert.match(storeSource, /Board changed after authorization; request a new action/);
});

check('lost acknowledgement responses replay the terminal receipt without a live lease', () => {
  const storeSource = fs.readFileSync(path.join(root, 'lib', 'frostActionStore.js'), 'utf8');
  assert.match(storeSource, /OR a\.status IN \('completed', 'failed', 'blocked', 'needs_approval', 'cancelled'\)/);
  assert.match(storeSource,
    /if \(\['completed', 'failed', 'blocked', 'needs_approval', 'cancelled'\]\.includes\(action\.status\)\) \{[\s\S]*?return action;/);
});

check('persistent listing keeps an old stable disposition beyond 200 newer audit rows', async () => {
  const resolved = {
    id: 1,
    board_slug: 'nexus-commitments',
    board_checksum: 'a'.repeat(64),
    item_id: 'commitment-stable',
    item_label: 'Stable commitment',
    runtime: 'scout',
    agent_key: 'nexus',
    action_type: 'dismiss',
    capability: 'feedback',
    action_payload: { feedback: { reason: 'No longer relevant' } },
    authorization_mode: 'feedback',
    requested_by: 'owner@example.com',
    status: 'completed',
    requested_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:01.000Z',
  };
  const newer = Array.from({ length: 201 }, (_, index) => ({
    ...resolved,
    id: index + 2,
    item_id: `newer-${index}`,
    action_type: 'done',
    requested_at: new Date(Date.parse('2026-02-01T00:00:00.000Z') + index * 1000).toISOString(),
  })).reverse();
  let queryCount = 0;
  const store = createFrostActionStore(() => ({
    query: async () => ({ rows: queryCount++ === 0 ? newer.slice(0, 200) : [resolved, ...newer] }),
  }));

  const rows = await store.listForOwner('owner@example.com', { limit: 200 });
  const publicRows = rows.map(actions.publicAction);
  const state = actions.latestItemStates(publicRows)
    .get('nexus-commitments:commitment-stable');

  assert.strictEqual(queryCount, 2);
  assert.ok(rows.some(row => row.id === resolved.id), 'old canonical row remains in the API result');
  assert.strictEqual(state.state, 'dismissed');
  assert.strictEqual(
    publicRows.find(row => row.item_id === resolved.item_id).item_state.state,
    'dismissed',
  );
  assert.strictEqual(rows.filter(row => row.id !== resolved.id).length, 201,
    'bounded audit rows and latest-per-item rows remain distinct');
});

check('UI exposes lifecycle decisions, safe reopening, and a per-item comment', () => {
  for (const type of ['done', 'dismiss', 'snooze', 'reopen', 'send', 'do_now']) {
    assert.match(clientSource, new RegExp(`data-fcc-action="${type}"`));
  }
  assert.match(clientSource, /data-fcc-action-comment/);
  assert.match(clientSource, /Develop into final preview|item\.action_label/);
});

check('UI does not claim completion before a runtime receipt', () => {
  assert.match(clientSource, /body\.action/);
  assert.match(clientSource, /fcc-action-status/);
  assert.match(clientSource, /action\.status === 'queued' \|\| action\.status === 'running'/);
  assert.match(clientSource, /frostScheduleActionRefresh/);
  assert.doesNotMatch(clientSource, /status:\s*['"]completed['"](?!, surface: 'native-browser')/);
});

check('board action refresh preserves the reader position and unfinished comments', () => {
  assert.match(clientSource, /function frostCapturePanelState\(panel\)/);
  assert.match(clientSource, /scrollTop: panel\.scrollTop/);
  assert.match(clientSource, /comments\.set\(input\.dataset\.fccActionComment, input\.value\)/);
  assert.match(clientSource, /active\.focus\(\{ preventScroll: true \}\)/);
  assert.match(clientSource, /panel\.scrollTop = snapshot\.scrollTop/);
  assert.match(clientSource,
    /frostSetTab\(frostState\.activeTab, frostState\.activeBoard, frostState\.activeView,\s*\{ preservePanelState: true \}\)/);
});

check('MUST-FAIL CONTROL: removing CSRF protection is detected', () => {
  const mutant = serverSource.replace(
    "app.post('/api/frost/actions', requireAuth, verifyCsrf,",
    "app.post('/api/frost/actions', requireAuth,"
  );
  assert.notStrictEqual(mutant, serverSource);
  assert.doesNotMatch(mutant,
    /app\.post\('\/api\/frost\/actions', requireAuth, verifyCsrf,/);
});

check('MUST-FAIL CONTROL: scheduling instead of drafting is detected', () => {
  const storeSource = fs.readFileSync(path.join(root, 'lib', 'frostActionStore.js'), 'utf8');
  const mutant = storeSource.replace(
    "ARRAY['linkedin']::text[],'draft',NULL",
    "ARRAY['linkedin']::text[],'scheduled',NOW()"
  );
  assert.notStrictEqual(mutant, storeSource);
  assert.doesNotMatch(mutant, /ARRAY\['linkedin'\]::text\[\],'draft',NULL/);
});

(async () => {
  for (const run of checks) await run();
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
})();
