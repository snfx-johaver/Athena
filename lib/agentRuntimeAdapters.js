'use strict';

const { randomUUID } = require('node:crypto');
const { connectGateway } = require('./openclawCopilotAuth');
const { approvalEventsEnabled, runOpenclawAgentTurn, runOpenclawConversation, sessionKeyFor } = require('./openclawAgent');
const { conversationAdmission } = require('./openclawConversation');
const { isNativeAgentTask, nativeSessionOptions, validNativeBinding } = require('./nativeAgentMode');
const { resolveCopilotConfig } = require('./copilotIntegrationSettings');
const { taskSupervisor, priorityForTask, validatePersonaResult, isLiveProgress } = require('./taskSupervisor');
const {
  applyTaskResponsePolicy, loadPublisherRegistry, responseConstraints, taskResponsePolicyDetailsMessage,
  taskResponsePolicyMessage,
} = require('./aiResponsePolicy');
const {
  canonicalAgentId, executionPrompt,
  executionReceiptPolicy,
  parseExecutionResult,
  rootExecutionResponseFormat,
  validateExecutionGrounding,
} = require('./agentExecutionContracts');

function unsupported(operation, reason = 'unsupported') {
  return {
    ok: false,
    reason,
    code: reason,
    stage: 'model',
    summary: `The selected runtime cannot perform ${operation}.`,
    operation,
  };
}

function parseTaskOutcome(result) {
  let outcome;
  try {
    outcome = JSON.parse(String(result.text || '').trim()
      .replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  } catch {
    return {
      ...result, ok: false, reason: 'invalid_task_outcome', code: 'invalid_task_outcome',
      stage: 'synthesis', summary: 'Runtime completion did not include a valid fulfillment outcome.',
    };
  }
  if (outcome && typeof outcome === 'object' && Object.hasOwn(outcome, 'answer')) {
    try { validatePersonaResult(outcome); }
    catch (error) {
      return { ...result, ok: false, reason: 'invalid_persona_result', code: 'invalid_persona_result',
        stage: 'synthesis', summary: error.message };
    }
    const fulfilled = ['fulfilled', 'completed'].includes(outcome.status) && !outcome.needs_approval;
    return { ...result, ok: fulfilled, text: outcome.answer, summary: outcome.answer,
      outcome: outcome.status, personaResult: outcome,
      ...(!fulfilled ? { reason: outcome.needs_approval ? 'task_approval_required' : 'task_not_fulfilled',
        code: outcome.needs_approval ? 'task_approval_required' : 'task_not_fulfilled', stage: 'outcome' } : {}) };
  }
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)
      || Object.keys(outcome).some((key) => !['status', 'summary'].includes(key))
      || !['fulfilled', 'blocked', 'unavailable'].includes(outcome.status)
      || typeof outcome.summary !== 'string' || !outcome.summary.trim()) {
    return {
      ...result, ok: false, reason: 'invalid_task_outcome', code: 'invalid_task_outcome',
      stage: 'synthesis', summary: 'Runtime completion did not include a valid fulfillment outcome.',
    };
  }
  const summary = outcome.summary.trim().slice(0, 4000);
  return outcome.status === 'fulfilled'
    ? { ...result, text: summary, outcome: 'fulfilled' }
    : {
      ...result, ok: false, text: summary, summary, outcome: outcome.status,
      reason: `task_${outcome.status}`, code: `task_${outcome.status}`, stage: 'outcome',
    };
}

function createOpenClawRuntimeAdapter(options = {}) {
  const env = options.env || process.env;
  const supervisor = options.taskSupervisor || taskSupervisor;
  async function supervisedTurn(task, context, request, run) {
    const native = task.repository_context?.nativeAgent;
    const priority = priorityForTask(task);
    const runId = request.reservedRunId || randomUUID();
    const registration = await supervisor.registerNativeRun({
      priority, signal: context.signal, runId,
      sessionKey: request.nativeSession?.sessionKey || sessionKeyFor(request.sessionId, request.agentId),
      requestKey: request.liveRequestKey
        || (native?.conversationId ? `${task.owner}:${native.conversationId}` : task.id),
      revision: task.correlation_id || task.id,
    });
    let unknown = false;
    try {
      await context.onModelAdmission?.('registered', priority, registration.id);
      const result = await run({
        ...request, reservedRunId: runId, signal: registration.signal,
        supervisorLease: registration,
        thinking: (native?.agentId || task.agent_id) === 'frost-voice'
          ? 'off' : priority === 'live' ? 'low' : 'xhigh',
        onLifecycleEvent: async event => {
          if (isLiveProgress(event)) await registration.ready();
          return context.onLifecycleEvent?.(event);
        },
      });
      unknown = result?.cancellationState === 'unconfirmed' || result?.nativeOutcome === 'unknown'
        || result?.nativeOutcome?.status === 'unknown';
      return result;
    } catch (error) {
      unknown = true;
      throw error;
    } finally { await registration.end(unknown); }
  }
  const runtimeEnvironment = source => {
    const copy = { ...source };
    delete copy.FORGE_GITHUB_TOKEN;
    return copy;
  };
  const publisherRegistry = loadPublisherRegistry(env);
  const supportsApprovals = approvalEventsEnabled(env);
  return {
    id: 'openclaw',
    capabilities: {
      supportsCancellation: true,
      supportsApprovals,
      supportsBackgroundTasks: true,
      supportsStreaming: false,
      supportsArtifacts: true,
      supportsDelegation: false,
      supportsConversation: true,
      supportsToolEvents: false,
      supportsRepositoryContext: false,
    },
    async admitNativeTurn(task) {
      if (typeof options.nativeAgentAdmission !== 'function') {
        return { ok: false, status: 409, code: 'native_policy_unverified',
          error: 'Native Agent capabilities and effect approvals have not been qualified.',
          summary: 'Native Agent capabilities and effect approvals have not been qualified.' };
      }
      return options.nativeAgentAdmission(task);
    },
    async verifyModelAdmission() {
      const connection = await (options.connectGateway || connectGateway)({
        env: runtimeEnvironment(options.env || process.env), dataDir: options.dataDir,
        clientVersion: options.clientVersion, scopes: ['operator.read'],
        requireExistingScopes: true, clientDisplayName: 'Athena model admission readiness',
      });
      try {
        if (!connection.methods.includes('snfx.modelAdmission.status')) {
          throw new Error('Native before-model admission hook is unavailable');
        }
        const status = await connection.request('snfx.modelAdmission.status', {}, 5000);
        if (status?.version !== 1 || status.enabled !== true || status.hook !== 'before_model_request'
            || status.protocol !== 'native-tasks/model-admissions') {
          throw new Error('Native before-model admission hook is not enabled');
        }
      } finally { await connection.stop(); }
    },
    async cancelNativeModelCall(source) {
      const connection = await (options.connectGateway || connectGateway)({
        env: runtimeEnvironment(options.env || process.env), dataDir: options.dataDir,
        clientVersion: options.clientVersion, scopes: ['operator.read', 'operator.write'],
        requireExistingScopes: true, clientDisplayName: 'Athena model admission cancellation',
      });
      try {
        if (!connection.methods.includes('chat.abort')) {
          const error = new Error('Native model cancellation is unavailable');
          error.code = 'native_model_abort_unavailable';
          throw error;
        }
        return await connection.request('chat.abort', { sessionKey: source.sessionKey, runId: source.runId }, 5000);
      } finally { await connection.stop(); }
    },
    async reconcileNativeTurn(task, context = {}, action = { kind: 'snapshot' }) {
      const native = task.repository_context.nativeAgent;
      if (!validNativeBinding(native)) return unsupported('reconcileNativeTurn', 'native_binding_unavailable');
      const scoped = Object.hasOwn(native, 'capabilityScope');
      // Historical native tasks predate the chat transport discriminator.
      const legacySnapshot = action.kind === 'snapshot' && !Object.hasOwn(native, 'transport');
      if (legacySnapshot && (!isNativeAgentTask(task) || typeof native.sessionSeed !== 'string'
          || !native.sessionSeed || native.sessionKey !== sessionKeyFor(native.sessionSeed, 'main'))) {
        return unsupported('reconcileNativeTurn', 'native_snapshot_binding_unavailable');
      }
      if (action.kind === 'snapshot' && Object.hasOwn(native, 'transport')
          && native.transport !== 'openclaw-chat-v1') {
        return unsupported('reconcileNativeTurn', 'native_snapshot_protocol_unavailable');
      }
      if (scoped && !(action.kind === 'snapshot' && context.nativeScopeEvidence)
          && action.kind !== 'cancel' && action.kind !== 'trace'
          && !(action.kind === 'resolve' && action.decision === 'deny')) {
        return unsupported('reconcileNativeTurn', 'native_scope_recovery_unavailable');
      }
      const requiresAdmission = action.kind === 'resolve' && action.decision !== 'deny'
        || scoped && action.kind === 'snapshot';
      if (requiresAdmission && typeof options.nativeAgentAdmission !== 'function') return this.admitNativeTurn(task);
      const reconcile = legacySnapshot ? runOpenclawAgentTurn : runOpenclawConversation;
      const result = await reconcile({
        env: runtimeEnvironment(context.env || options.env || process.env),
        dataDir: context.dataDir || options.dataDir,
        clientVersion: context.clientVersion || options.clientVersion,
        clientPackages: options.clientPackages, deviceStore: options.deviceStore,
        sessionId: task.repository_context.nativeAgent.sessionSeed,
        ...nativeSessionOptions(native),
        reservedRunId: task.repository_context.nativeAgent.runId,
        agentId: native.binding === 'forge-delivery-v1' ? 'forge' : native.agentId || 'main',
        nativeAction: { ...action,
          ...(action.kind === 'cancel' && native.transport !== 'openclaw-chat-v1'
            ? { transport: 'sessions.abort' } : {}),
          ...(action.kind === 'snapshot' && task.status === 'cancellation_requested'
            ? { cancellationRequested: true } : {}) },
        requireNativeAdmission: requiresAdmission,
        ...(scoped && action.kind === 'snapshot' ? { capabilityScope: native.capabilityScope,
          nativeScopeEvidence: context.nativeScopeEvidence } : {}),
        ...(requiresAdmission ? { checkNativeAdmission: hello => options.nativeAgentAdmission(task, { hello }) } : {}),
      });
      return result;
    },
    async startNativeTurn(task, context = {}) {
      if (typeof options.nativeAgentAdmission !== 'function') return this.admitNativeTurn(task);
      const native = task.repository_context.nativeAgent;
      if (!validNativeBinding(native)) return unsupported('startNativeTurn', 'native_binding_unavailable');
      if (native.binding === 'forge-delivery-v1') {
        return unsupported('startNativeTurn', 'forge_legacy_dispatch_unavailable');
      }
      if (Object.hasOwn(native, 'capabilityScope') && (!isNativeAgentTask(task)
          || typeof native.sessionSeed !== 'string'
          || native.sessionKey !== sessionKeyFor(native.sessionSeed, 'main'))) {
        return unsupported('startNativeTurn', 'native_scope_authority_unavailable');
      }
      const runtimeEnv = runtimeEnvironment(context.env || options.env || process.env);
      const quickTimeout = Number(runtimeEnv.OPENCLAW_FORGE_QUICK_TIMEOUT_MS || 600000);
      if ((native.envelope?.experience === 'code' || native.binding === 'forge-delivery-v1')
          && (!Number.isInteger(quickTimeout) || quickTimeout < 120000 || quickTimeout > 900000)) {
        return unsupported('startNativeTurn', 'forge_quick_timeout_invalid');
      }
      return supervisedTurn(task, context, {
        env: runtimeEnv,
        dataDir: context.dataDir || options.dataDir,
        clientVersion: context.clientVersion || options.clientVersion,
        clientPackages: options.clientPackages,
        deviceStore: options.deviceStore,
        sessionId: native.sessionSeed,
        ...nativeSessionOptions(native),
        reservedRunId: native.runId,
        experienceEnvelope: native.envelope,
        ...(native.executionMode === 'background' ? { backgroundTask: true } : {}),
        ...(native.envelope?.experience === 'code' || native.binding === 'forge-delivery-v1'
          ? { timeoutMs: quickTimeout } : {}),
        ...(Object.hasOwn(native, 'capabilityScope') ? { capabilityScope: native.capabilityScope } : {}),
        nativeToolDiscovery: true,
        requireNativeAdmission: true,
        checkNativeAdmission: hello => options.nativeAgentAdmission(task, { hello }),
        agentId: native.binding === 'forge-delivery-v1' ? 'forge' : native.agentId || 'main',
        model: task.repository_context.chatModel,
        ...(native.attachments?.length ? { attachments: native.attachments } : {}),
        signal: context.signal,
        onLifecycleEvent: context.onLifecycleEvent,
        onLifecycleError: context.onLifecycleError,
        collectToolAudit: true,
        messages: [{ role: 'user', content: task.objective }],
      }, options.runConversation || runOpenclawConversation);
    },
    async startTask(task, context = {}) {
      const execution = task.repository_context && task.repository_context.execution;
      const forge = canonicalAgentId(task.agent_id) === 'forge';
      const forgeWrite = forge && execution?.operation === 'github.write';
      if (forgeWrite) {
        return {
          ok: false, reason: 'forge_legacy_dispatch_unavailable', code: 'forge_legacy_dispatch_unavailable',
          stage: 'preflight', summary: 'Legacy Forge worker dispatch is unavailable. Prepare a new draft.',
        };
      }
      const runtimeEnv = runtimeEnvironment(context.env || options.env || process.env);
      const model = task.repository_context && task.repository_context.chatModel;
      const responseFormat = runtimeEnv.OPENCLAW_ROOT_JSON_SCHEMA_ENABLED === 'true'
        && !model ? rootExecutionResponseFormat(execution) : null;
      const serialization = { jsonReceipt: Boolean(responseFormat) };
      const receiptPolicy = executionReceiptPolicy(task, serialization);
      const responsePolicyDetails = taskResponsePolicyDetailsMessage(task, { publisherRegistry });
      const result = await supervisedTurn(task, context, {
        env: runtimeEnv,
        dataDir: context.dataDir || options.dataDir,
        clientVersion: context.clientVersion || options.clientVersion,
        clientPackages: options.clientPackages,
        deviceStore: options.deviceStore,
        sessionId: task.correlation_id || task.id,
        agentId: task.agent_id,
        model,
        ...(responseFormat ? { responseFormat } : {}),
        signal: context.signal,
        onLifecycleEvent: context.onLifecycleEvent,
        onLifecycleError: context.onLifecycleError,
        registerApprovalResolver: context.registerApprovalResolver,
        collectToolAudit: Boolean(execution)
          || responseConstraints(task.objective).publisherVerification,
        timeoutMs: execution && execution.timeoutMs,
        allowedTools: forge ? ['repository_inspect'] : execution && execution.allowedTools,
        forbiddenTools: execution && execution.forbiddenTools,
        ...((execution && ['task.route', 'turn.resolve'].includes(execution.operation))
          ? { toolPolicy: 'none' } : {}),
        preflightTools: true,
        requiredToolPrefixes: execution && execution.grounding
          && execution.grounding.allowedToolPrefixes,
        messages: [
          taskResponsePolicyMessage(),
          ...(receiptPolicy ? [{ role: 'system', content: receiptPolicy }] : []),
          ...(!execution ? [{
            role: 'system',
            content: 'Return only a JSON object with exactly status, answer, facts, proposed_action, needs_approval. '
              + 'status must be fulfilled, blocked or unavailable. answer contains the complete user-facing result, preserving Markdown line breaks. '
              + 'facts is an array of {fact, source} strings. proposed_action is an object, string or null. '
              + 'needs_approval is a boolean; lasting or security actions require approval before execution. '
              + 'fulfilled means the requested objective was actually achieved with the required evidence, not merely that the runtime finished. '
              + 'Use blocked for authorization, scope or policy denial; unavailable for missing capability or unreachable service. '
              + 'Never label an inability, deferred promise, or unverified live state as fulfilled.',
          }] : []),
          ...(responsePolicyDetails ? [responsePolicyDetails] : []),
          { role: 'user', content: executionPrompt(task, serialization) },
        ],
      }, options.runAgentTurn || runOpenclawAgentTurn);
      if (!result || !result.ok) return result;
      const responseEvidence = {
        publisherRegistry,
        observedToolSources: Array.isArray(result.observedToolSources) ? result.observedToolSources : [],
      };
      if (!execution) {
        const outcome = parseTaskOutcome(result);
        return outcome.ok ? applyTaskResponsePolicy(task, outcome, responseEvidence) : outcome;
      }
      const parsed = validateExecutionGrounding(
        parseExecutionResult(result.text, execution, serialization),
        execution,
        result.toolEvents,
      );
      if (!parsed.receipt || !parsed.receipt.valid) {
        return { ...result, text: parsed.text, receipt: parsed.receipt };
      }
      return applyTaskResponsePolicy(task, { ...result, text: parsed.text, receipt: parsed.receipt }, responseEvidence);
    },
    cancelTask() {
      return unsupported('cancelTask', 'handled_by_active_run_signal');
    },
    async sendMessage(task, message, messageId) {
      if (!isNativeAgentTask(task) || task.repository_context.nativeAgent.transport !== 'openclaw-chat-v1') {
        return unsupported('sendMessage', 'native_steering_unavailable');
      }
      return this.reconcileNativeTurn(task, {}, { kind: 'steer', message, messageId });
    },
    approveTask() {
      return unsupported('approveTask');
    },
    getArtifacts() {
      return [];
    },
  };
}

function createCopilotRuntimeAdapter(options = {}) {
  return {
    id: 'copilot',
    capabilities: {
      supportsCancellation: false,
      supportsApprovals: false,
      supportsBackgroundTasks: false,
      supportsStreaming: false,
      supportsArtifacts: false,
      supportsDelegation: false,
      supportsConversation: false,
      supportsToolEvents: false,
      supportsRepositoryContext: true,
    },
    health() {
      const config = resolveCopilotConfig(options.integrations || {}, options.env || process.env);
      if (!config.enabled) return { state: 'disabled', reason: 'disabled' };
      if (!config.configured) return { state: 'unknown', reason: 'not_configured' };
      return { state: 'standby', reason: 'transport_not_verified' };
    },
    async startTask() {
      return unsupported('startTask', 'transport_not_verified');
    },
    cancelTask() {
      return unsupported('cancelTask');
    },
    sendMessage() {
      return unsupported('sendMessage');
    },
    approveTask() {
      return unsupported('approveTask');
    },
    getArtifacts() {
      return [];
    },
  };
}

function createNativeAgentAdmission(options = {}) {
  return (task, evidence) => {
    const native = task.repository_context.nativeAgent;
    const scoped = Object.hasOwn(native, 'capabilityScope');
    if (scoped) return { ok: false, status: 409, code: 'native_scope_unavailable',
      summary: 'The official conversation API does not implement the retired capability-scope contract.' };
    if (evidence?.hello) return conversationAdmission(evidence.hello);
    return runOpenclawConversation({
      env: options.env || process.env, dataDir: options.dataDir, clientVersion: options.clientVersion,
      clientPackages: options.clientPackages, deviceStore: options.deviceStore,
      sessionId: native.sessionSeed, reservedRunId: native.runId, agentId: native.agentId || 'main',
      ...nativeSessionOptions(native),
      requireNativeAdmission: true, nativeAction: { kind: 'qualify' },
      ...(scoped ? { capabilityScope: native.capabilityScope } : {}),
    });
  };
}

function createRuntimeAdapters(options = {}) {
  return new Map([
    ['openclaw', createOpenClawRuntimeAdapter(options)],
    ['copilot', createCopilotRuntimeAdapter(options)],
    // Existing records and clients may still say "scout". Both ids resolve to
    // the same adapter; persisted identifiers are not rewritten in place.
    ['scout', createCopilotRuntimeAdapter(options)],
  ]);
}

module.exports = {
  createNativeAgentAdmission,
  createCopilotRuntimeAdapter,
  createOpenClawRuntimeAdapter,
  createRuntimeAdapters,
  parseTaskOutcome,
  unsupported,
};
