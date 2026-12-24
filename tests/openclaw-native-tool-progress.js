'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { PGlite } = require('@electric-sql/pglite');
const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
const { createAgentFabricRepository } = require('../migrate/agentFabricRepository');
const { createAgentFabric } = require('../lib/agentFabric');
const { sessionKeyFor } = require('../lib/openclawAgent');
const { METHODS, runConversation } = require('../lib/openclawConversation');

const PRIVATE = 'INERT_DO_NOT_PROJECT';
const intent = { type: 'widget.clear', version: 1, widgetId: 'clock',
  reason: 'runtime-request', source: 'openclaw', ttlMs: 10000 };
const directResult = { details: { presentation: intent } };
const deferredResult = { details: { tool: { id: 'openclaw:plugin:presentation_clear_widget',
  name: 'presentation_clear_widget' }, result: directResult } };
const tool = (phase, name, callId, extra = {}) => ({ phase, name, toolCallId: callId, ...extra });
const nested = parent => [
  tool('start', 'tool_call', parent),
  tool('start', 'presentation_clear_widget', `${parent}-inner`, { parentToolCallId: parent }),
  tool('result', 'presentation_clear_widget', `${parent}-inner`,
    { parentToolCallId: parent, isError: false, result: directResult }),
  tool('result', 'tool_call', parent, { isError: false, result: deferredResult }),
];
const toolProgressEvents = events => events.filter(event => event.event_type === 'task.progress'
  && event.metadata.stage === 'tool');

function mutateConversation(before, after) {
  const file = require.resolve('../lib/openclawConversation');
  const source = fs.readFileSync(file, 'utf8');
  assert.equal(source.split(before).length, 2, 'Planted callback mutation must match exactly once');
  return vm.compileFunction(source.replace(before, after) + '\nreturn module.exports.runConversation;',
    ['require', 'module', '__dirname'])(createRequire(file), { exports: {} }, path.dirname(file));
}

(async () => {
  const db = new PGlite({ extensions: { uuid_ossp } });
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8'));
    const repository = createAgentFabricRepository(db);
    async function execute(data, { mutateFrame, conversation = runConversation } = {}) {
      const lifecycle = [];
      const connections = [];
      const physical = crypto.randomUUID();
      let sent;
      class GatewayClient {
        constructor(options) { this.options = options; connections.push(options); }
        start() {
          this.options.onHelloOk({ type: 'hello-ok', auth: { role: 'operator',
            scopes: ['operator.read', 'operator.write', 'operator.approvals'] }, features: { methods: METHODS } });
        }
        stop() {}
        async request(method, params) {
          if (method === 'sessions.describe') return { session: { key: params.key, sessionId: physical } };
          if (method === 'sessions.patch') return { ok: true, key: params.key, entry: { sessionId: physical } };
          if (method === 'sessions.messages.subscribe') return { subscribed: true, key: params.key,
            agentId: 'frost', approvalReplay: { sessionKey: params.key, approvals: [], truncated: false } };
          if (method === 'agent.wait') return { runId: params.runId, status: 'timeout' };
          assert.equal(method, 'chat.send');
          sent = params;
          data.forEach((item, index) => {
            const frame = { event: 'agent', payload: { runId: params.idempotencyKey,
              sessionKey: params.sessionKey, sessionId: physical, agentId: 'frost',
              seq: index + 1, stream: 'tool', data: item } };
            this.options.onEvent(JSON.parse(JSON.stringify(mutateFrame ? mutateFrame(frame) : frame)));
          });
          this.options.onEvent({ event: 'chat', payload: { runId: params.idempotencyKey,
            sessionKey: params.sessionKey, seq: 1, state: 'final', message: { content: 'Native reply' } } });
          return { status: 'started', runId: params.idempotencyKey };
        }
      }
      const adapter = {
        capabilities: {},
        admitNativeTurn: async () => ({ ok: true }),
        startNativeTurn(task, context) {
          const native = task.repository_context.nativeAgent;
          return conversation({ sessionId: native.sessionSeed, reservedRunId: native.runId,
            messages: [{ role: 'user', content: task.objective }],
            clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 },
            deviceStore: { loadOrCreateDeviceIdentity: () => ({}) },
            onLifecycleEvent: async event => { lifecycle.push(event); await context.onLifecycleEvent(event); },
            onLifecycleError: context.onLifecycleError,
          }, { readAgentConfig: () => ({ configured: true, password: 'fixture', timeoutMs: 2000 }),
            sessionKeyFor });
        },
      };
      const service = createAgentFabric({ repository, env: { SNFX_NATIVE_AGENT_MODE_ENABLED: 'true' },
        adapters: new Map([['openclaw', adapter]]),
        readConversation: async () => ({ mode: 'agent', provider: 'openclaw' }),
        readEnabledWidgets: () => ['clock'],
      });
      service.setDispatcher({ enqueue: async () => {} });
      const created = await service.createTask({ mode: 'native-agent', runtimeId: 'openclaw',
        conversationId: crypto.randomUUID(), turnId: crypto.randomUUID(), objective: 'Inspect native activity' }, 'alice');
      assert.equal(created.ok, true, JSON.stringify(created));
      await service.executeTask(created.task.id);
      const task = await repository.getTask(created.task.id, 'alice');
      assert.equal(task.status, 'completed');
      const events = await repository.listEvents(task.id);
      assert.equal(JSON.stringify({ events, task, lifecycle }).includes(PRIVATE), false,
        'Tool arguments, error text, result bodies and metadata must never reach persisted progress');
      return { events, lifecycle, connection: connections[0], sent, physical };
    }
    const failedFrames = [
      tool('start', 'presentation_catalog', 'catalog-one', { args: { password: PRIVATE } }),
      tool('result', 'presentation_catalog', 'catalog-one', { isError: true,
        toolErrorSummary: PRIVATE, result: { content: [{ type: 'text', text: PRIVATE }] } }),
      tool('result', 'presentation_catalog', 'catalog-one', { isError: true }),
    ];
    const failed = await execute(failedFrames);
    const progress = failed.events.filter(event => event.event_type === 'task.progress');
    const toolProgress = toolProgressEvents(failed.events);
    const dispatches = progress.filter(event => event.metadata.code === 'native_request_dispatched');
    const milestones = progress.filter(event => event.metadata.code === 'native_milestone');
    assert.equal(dispatches.length, 1);
    assert.equal(dispatches[0].metadata.stage, 'model');
    assert.equal(dispatches[0].metadata.purpose, 'interactive_chat');
    assert.equal(dispatches[0].metadata.callerComponent, 'openclawConversation');
    assert.equal(dispatches[0].metadata.runtimeRunId, failed.sent.idempotencyKey);
    assert.deepEqual(toolProgress.map(event => event.metadata.code), ['tool_started', 'tool_failed']);
    assert(toolProgress.every(event => event.metadata.tool === 'presentation_catalog'
      && event.metadata.runtimeRunId === failed.sent.idempotencyKey));
    assert(milestones.some(event => event.metadata.milestone === 'connected'));
    assert(milestones.some(event => event.metadata.milestone === 'first_tool'));
    assert(milestones.every(event => Number.isFinite(event.metadata.milestoneElapsedMs)
      && event.metadata.nativeTimings && !Object.hasOwn(event.metadata.nativeTimings, 'prompt')));
    assert.equal(failed.events.some(event => event.event_type === 'task.presentation_requested'), false);
    assert.equal(failed.events.find(event => event.event_type === 'task.native_projection').metadata.toolAudit.status,
      'unavailable', 'Observed callbacks are not a complete tool audit');
    const before = failed.lifecycle.length;
    failed.connection.onEvent({ event: 'agent', payload: { runId: failed.sent.idempotencyKey,
      sessionKey: failed.sent.sessionKey, sessionId: failed.physical, seq: 100, stream: 'tool',
      data: tool('start', 'presentation_catalog', 'late-call') } });
    await Promise.resolve();
    assert.equal(failed.lifecycle.length, before, 'Callbacks after SDK cleanup cannot project late activity');

    const promotedNames = ['browser', 'web_search', 'web_fetch', 'x_search', 'code_execution',
      'apply_patch', 'edit', 'sessions_spawn'];
    const promoted = await execute(promotedNames.map((name, index) => tool('start', name, `eligible-${index}`)));
    assert.deepEqual(toolProgressEvents(promoted.events).map(event => ({
      tool: event.metadata.tool, toolCallId: event.metadata.toolCallId, runtimeRunId: event.metadata.runtimeRunId,
    })), promotedNames.map((name, index) => ({
      tool: name, toolCallId: `eligible-${index}`, runtimeRunId: promoted.sent.idempotencyKey,
    })), 'eligible tool-start identity must survive native event projection');

    const unavailable = await execute([tool('result', 'presentation_catalog', 'unavailable',
      { result: { details: { ok: false, error: 'capability_unavailable', body: PRIVATE } } })]);
    assert.equal(toolProgressEvents(unavailable.events)[0].metadata.code,
      'tool_unavailable');
    const descriptorFailure = await execute([tool('result', 'exec', 'descriptor-failure', { isError: true,
      result: { details: { code: 'internal_error', failurePhase: 'guest', bridgeDispatchStarted: true,
        telemetry: { callCount: 0 }, error: 'TypeError: nextTool.next is not a function', body: PRIVATE } } })]);
    const diagnostic = descriptorFailure.lifecycle.find(event => event.code === 'tool_failed').toolFailure;
    assert.deepEqual(diagnostic, { code: 'internal_error', phase: 'guest', bridge_dispatch_started: true,
      bridge_call_count: 0, reason: 'descriptor_method_not_available' });
    const renamedDescriptor = await execute([tool('result', 'exec', 'renamed-descriptor', { isError: true,
      result: { details: { error: 'TypeError: descriptor.next is not a function' } } })]);
    assert.equal(renamedDescriptor.lifecycle.find(event => event.code === 'tool_failed').toolFailure.reason,
      'descriptor_method_not_available');
    const privateFailure = await execute([tool('result', 'exec', 'private-failure', { isError: true,
      result: { details: { code: PRIVATE, failurePhase: PRIVATE, error: PRIVATE } } })]);
    assert.deepEqual(privateFailure.lifecycle.find(event => event.code === 'tool_failed').toolFailure, {});
    const completionFailure = await execute([
      tool('start', 'exec', 'call_parent'),
      tool('start', 'keeper_discovery_complete', 'tool_call:call_parent:0123456789abcdef01234567:keeper_discovery_complete:1'),
      tool('result', 'keeper_discovery_complete', 'tool_call:call_parent:0123456789abcdef01234567:keeper_discovery_complete:1',
        { isError: true, result: { details: { error: 'Invalid Keeper write input' } } }),
      tool('result', 'exec', 'call_parent', { isError: true,
        result: { details: { code: 'internal_error', failurePhase: 'bridge',
          error: 'Error: Invalid Keeper write input    at openclaw-code-mode:user.js:2:23' } } }),
    ]);
    const completion = completionFailure.lifecycle.find(event => event.tool === 'keeper_discovery_complete'
      && event.code === 'tool_failed');
    assert.deepEqual(completion.toolFailure, { phase: 'input_validation', reason: 'invalid_keeper_write_input' });
    assert.equal(completion.parentToolCallId, 'call_parent');
    assert.equal(completionFailure.lifecycle.find(event => event.tool === 'exec'
      && event.code === 'tool_failed').toolFailure.reason, 'invalid_keeper_write_input');
    for (const [message, reason, phase] of [
      ['existing_entity_id must be a UUID', 'invalid_existing_entity_id', 'validation'],
      ['Existing entity is not an exact evidenced candidate from this batch', 'existing_entity_not_evidenced', 'validation'],
      ['Selected entity was not offered by this native batch', 'entity_not_offered', 'validation'],
      ['Entity label must be meaningful and literally evidenced or a resolved first-person sender', 'entity_label_not_evidenced', 'validation'],
      ['Candidate requires distinct bounded evidence', 'candidate_requires_distinct_evidence', 'validation'],
      ['Candidate quote is not in current admitted evidence', 'candidate_quote_not_evidenced', 'validation'],
      ['valid_from must be an ISO timestamp with timezone', 'invalid_candidate_valid_from', 'validation'],
      ['Aborted', 'aborted', 'execution'],
    ]) {
      const observed = await execute([
        tool('result', 'keeper_discovery_complete', 'child', { isError: true, result: { details: { error: message } } }),
        tool('result', 'exec', 'parent', { isError: true, result: { details: {
          failurePhase: 'bridge', error: `Error: ${message}    at openclaw-code-mode:user.js:2:23`,
        } } }),
      ]);
      assert.deepEqual(observed.lifecycle.find(event => event.tool === 'keeper_discovery_complete').toolFailure,
        { phase, reason });
      assert.equal(observed.lifecycle.find(event => event.tool === 'exec').toolFailure.reason, reason);
    }
    for (const [message, reason] of [
      ['Existing entity is not an exact evidenced candidate from this batch', 'existing_entity_not_evidenced'],
      ['Candidate requires distinct bounded evidence', 'candidate_requires_distinct_evidence'],
      ['Candidate quote is not in current admitted evidence', 'candidate_quote_not_evidenced'],
      ['valid_from must be an ISO timestamp with timezone', 'invalid_candidate_valid_from'],
    ]) {
      for (const details of [undefined, {}, { ok: false }]) {
        const observed = await execute([
          tool('result', 'keeper_discovery_complete', 'content-error', { isError: true,
            result: { content: [{ type: 'text', text: message }], ...(details ? { details } : {}) } }),
        ]);
        assert.deepEqual(observed.lifecycle.find(event => event.code === 'tool_failed').toolFailure,
          { phase: 'validation', reason });
      }
    }
    const privateCompletion = await execute([tool('result', 'keeper_discovery_complete', 'private-completion',
      { isError: true, result: { details: { error: PRIVATE } } })]);
    assert.deepEqual(privateCompletion.lifecycle.find(event => event.code === 'tool_failed').toolFailure, {});
    const privateContent = await execute([tool('result', 'keeper_discovery_complete', 'private-content',
      { isError: true, result: { content: [{ type: 'text',
        text: `Candidate quote is not in current admitted evidence: ${PRIVATE}` }] } })]);
    assert.deepEqual(privateContent.lifecycle.find(event => event.code === 'tool_failed').toolFailure, {});
    const privateEvidence = await execute([tool('result', 'keeper_discovery_complete', 'private-evidence',
      { isError: true, result: { content: [{ type: 'text',
        text: `Candidate requires distinct bounded evidence: ${PRIVATE}` }] } })]);
    assert.deepEqual(privateEvidence.lifecycle.find(event => event.code === 'tool_failed').toolFailure, {});
    const privateExistingEntity = await execute([tool('result', 'exec', 'private-existing-entity',
      { isError: true, result: { details: { failurePhase: 'bridge',
        error: `Error: Existing entity is not an exact evidenced candidate from this batch: ${PRIVATE}` } } })]);
    assert.deepEqual(privateExistingEntity.lifecycle.find(event => event.code === 'tool_failed').toolFailure,
      { phase: 'bridge' });
    const privateWrapper = await execute([tool('result', 'exec', 'private-wrapper',
      { isError: true, result: { details: { failurePhase: 'bridge',
        error: `Error: Candidate quote is not in current admitted evidence: ${PRIVATE}` } } })]);
    assert.deepEqual(privateWrapper.lifecycle.find(event => event.code === 'tool_failed').toolFailure,
      { phase: 'bridge' });
    const multipleContent = await execute([tool('result', 'keeper_discovery_complete', 'multi-content',
      { isError: true, result: { content: [
        { type: 'text', text: 'Candidate quote is not in current admitted evidence' },
        { type: 'text', text: PRIVATE },
      ] } })]);
    assert.deepEqual(multipleContent.lifecycle.find(event => event.code === 'tool_failed').toolFailure, {});
    const returned = await execute([tool('result', 'session_status', 'returned', { isError: false })]);
    assert.equal(toolProgressEvents(returned.events)[0].metadata.code,
      'tool_result_received', 'A returned result must not become external-effect success');
    const unsafe = await execute([tool('result', PRIVATE + ' invalid tool', 'unsafe', { isError: true })]);
    assert.equal(toolProgressEvents(unsafe.events)[0].metadata.tool, 'native_tool');
    const browserFrames = result => [
      tool('start', 'browser', 'browser-inner', { parentToolCallId: 'browser-outer' }),
      tool('result', 'browser', 'browser-inner', { parentToolCallId: 'browser-outer', result }),
      tool('result', 'tool_call', 'browser-outer', { result: { details: {
        tool: { id: 'openclaw:plugin:browser', name: 'browser' }, result,
      } } }),
    ];
    const browserResult = { details: { browserDashboard: {
      sessionKey: 'replace-at-callback', name: 'snfx-browser', instanceId: 'owned-widget', paused: false,
      browserTab: { targetId: PRIVATE }, url: PRIVATE,
    } } };
    const bindBrowser = frame => {
      const details = frame.payload.data.result?.details;
      const dashboard = details?.browserDashboard || details?.result?.details?.browserDashboard;
      if (dashboard) dashboard.sessionKey = frame.payload.sessionKey;
      return frame;
    };
    const browserReturned = await execute(browserFrames(browserResult), { mutateFrame: bindBrowser });
    const views = browserReturned.events.filter(event => event.metadata.browserDashboard);
    assert(views.length > 0, 'Actual native Browser results must retain the session-owned view handoff');
    assert(views.every(event => event.metadata.runtimeRunId === browserReturned.sent.idempotencyKey
      && event.metadata.tool === 'browser'));
    assert.deepEqual(views[0].metadata.browserDashboard, {
      name: 'snfx-browser', instanceId: 'owned-widget', paused: false,
    });
    for (const change of [
      dashboard => { dashboard.sessionKey = 'foreign'; },
      dashboard => { dashboard.name = '../invalid'; },
      dashboard => { dashboard.instanceId = ''; },
      dashboard => { dashboard.paused = 'false'; },
    ]) {
      const invalid = await execute(browserFrames(browserResult), { mutateFrame: frame => {
        bindBrowser(frame);
        const details = frame.payload.data.result?.details;
        const dashboard = details?.browserDashboard || details?.result?.details?.browserDashboard;
        if (dashboard) change(dashboard);
        return frame;
      } });
      assert.equal(invalid.events.some(event => event.metadata.browserDashboard), false);
    }
    const failedBrowser = await execute([
      tool('result', 'browser', 'failed-browser', { isError: true, result: browserResult }),
    ], { mutateFrame: bindBrowser });
    assert.equal(failedBrowser.events.some(event => event.metadata.browserDashboard), false);
    for (const change of [payload => { payload.runId = 'foreign'; },
      payload => { payload.sessionKey = 'foreign'; }, payload => { payload.sessionId = 'foreign'; },
      payload => { payload.agentId = 'foreign'; }, payload => { payload.seq = null; }]) {
      const foreign = await execute(failedFrames, { mutateFrame: frame => { change(frame.payload); return frame; } });
      assert.equal(foreign.lifecycle.some(event => event.stage === 'tool' || event.presentation !== undefined), false,
        'Foreign or malformed callbacks cannot project tool progress or widgets');
    }

    const presentations = result => result.events.filter(event => event.event_type === 'task.presentation_requested');
    assert.equal(presentations(await execute(nested('outer-one'))).length, 1,
      'Actual native inner result followed by the lossless deferred wrapper represents one widget intent');
    const reordered = nested('outer-one');
    reordered[3].result = { details: { ...deferredResult.details, result: { details: {
      presentation: Object.fromEntries(Object.entries(intent).reverse()) } } } };
    assert.equal(presentations(await execute(reordered)).length, 1,
      'JSON object key order cannot turn a deferred echo into a second widget intent');
    assert.equal(presentations(await execute([...nested('outer-one'), ...nested('outer-two')])).length, 2,
      'Separate deferred calls remain separate even when their widget intents match');
    assert.equal(presentations(await execute([
      tool('result', 'presentation_clear_widget', 'direct-one', { result: directResult }),
      tool('result', 'presentation_clear_widget', 'direct-two', { result: directResult }),
    ])).length, 2);
    const sibling = tool('result', 'presentation_clear_widget', 'second-inner',
      { parentToolCallId: 'outer-one', result: directResult });
    const sameParent = nested('outer-one');
    sameParent.splice(3, 0, sibling);
    assert.equal(presentations(await execute(sameParent)).length, 2,
      'Different concrete call IDs sharing a parent must not be collapsed');
    const duplicate = nested('outer-one');
    duplicate.push(duplicate[2], duplicate[3]);
    assert.equal(presentations(await execute(duplicate)).length, 1, 'Repeated native frames cannot duplicate intents');
    let invalidField = true;
    for (let index = 0; index < 1500; index++) invalidField = { nested: invalidField };
    const malformed = await execute([tool('result', 'presentation_clear_widget', 'malformed',
      { result: { details: { presentation: { ...intent, unexpected: invalidField } } } })]);
    assert.equal(presentations(malformed).length, 0);
    assert.equal(malformed.events.find(event => event.event_type === 'task.presentation_unavailable')
      .metadata.reason, 'unexpected_field', 'Malformed nested intent must reach ordinary validation, not recursive hashing');

    const missingProgress = mutateConversation(
      "if (ownedToolEvent && ['start', 'result'].includes(payload.data.phase))",
      "if (false && ownedToolEvent && ['start', 'result'].includes(payload.data.phase))");
    const hidden = await execute(failedFrames, { conversation: missingProgress });
    assert.throws(() => assert.deepEqual(toolProgressEvents(hidden.events)
      .map(event => event.metadata.code), ['tool_started', 'tool_failed']), assert.AssertionError,
    'Restoring presentation-only callback projection must fail the required activity control');
    const duplicateProjection = mutateConversation(
      "if (toolName !== 'tool_call' || identity === null || !presentedParents.get(callId)?.has(identity))",
      'if (true)');
    const duplicated = await execute(nested('outer-one'), { conversation: duplicateProjection });
    assert.throws(() => assert.equal(presentations(duplicated).length, 1), assert.AssertionError,
      'Removing parent-linked suppression must fail the actual nested-result callback control');
    console.log('Native tool progress: actual callback/PostgreSQL persistence, safe failure/status, exact ownership, cleanup, nested/direct/repeated presentation and planted failing controls passed.');
  } finally {
    await db.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
