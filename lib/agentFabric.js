'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const { performance } = require('perf_hooks');
const { normalizeProfileIds } = require('./capabilityProfiles');
const { canonicalAgentId, contractFor, operationFor, executionRequestForTask,
  requiresExecutionApproval, requiresExecutionValidation } = require('./agentExecutionContracts');
const { actionFingerprint, publicApprovalEnvelope } = require('./approvalContracts');
const { boundedExecutionForTask } = require('./agentTaskPolicy');
const { MAX_FORGE_OBJECTIVE, FORGE_DRAFT_APPROVAL, isCompleteForgeDraft, makeForgeDraft,
  createForgeIssue, watchForgeDelivery } = require('./forgeDelivery');
const {
  detectAgentResponsibilityRequest,
  responsibilitySummary,
} = require('./agentResponsibilityProjection');
const { normaliseKeeperKnowledgeProposal, taskInputForProposal, stableJson } = require('./keeperKnowledgeWorkflow');
const { nativeAgentContext, nativeAgentModeEnabled, isNativeAgentTask, matchesNativeAgentRequest,
  activeFrostAgentId, validNativeBinding } = require('./nativeAgentMode');
const { validateCapabilityScopeEvidence } = require('./openclawCapabilityScope');
const { rpcCancellationOutcome } = require('./nativeAgentProjection');
const { bindNativePresentation } = require('./nativeAgentPresentation');
const { cancellationDiagnostic } = require('./nativeCancellationDiagnostic');
const { nativeTaskContinuity } = require('./nativeTaskContinuity');
const { assertOrphanEvidence } = require('./nativeOrphanReconciliation');
const { projectPreflightDiagnostic } = require('./openclawPreflightDiagnostic');
const { modelRoute } = require('./openclawModels');
const { finalAnswer } = require('./frostTurnRecovery');

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const UNRECONCILED_CODES = new Set(['native_submission_unknown', 'native_root_failed_unreconciled',
  'native_continuation_unavailable', 'native_continuation_failed', 'native_continuation_aborted']);
const RELEASE_GRACE_MS = 15000;
const TASK_STATUSES = new Set([
  'queued', 'running', 'delegated', 'waiting_for_approval',
  'cancellation_requested', 'cancelled', 'completed', 'failed',
]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AGENT_ID_RE = /^[a-z0-9_-]{1,80}$/i;
const MAX_HANDOFF_CHILDREN = 3;
const MAX_EXTENDED_READ_RESULT_LENGTH = 20000;
const EXTENDED_READ_ANSWER_SOURCES = new Set(['day-summary-fast-path', 'todo-read-fast-path']);
const LOCAL_MODEL_QUEUE_WAIT = 'Waiting for local model slot';
const NATIVE_TIMING_FIELDS = ['connectMs', 'admissionMs', 'sessionPreparationMs', 'subscriptionMs',
  'dispatchMs', 'dispatchToFirstStatusMs', 'timeToFirstTextDeltaMs', 'timeToFirstToolMs', 'agentWaitMs',
  'requestMessageBytes', 'totalMs', 'providerStartMs', 'providerProcessingMs', 'inputTokens', 'cachedTokens', 'outputTokens'];
const NATIVE_MILESTONES = new Set(['connected', 'admitted', 'session_prepared', 'subscribed', 'first_text_delta',
  'accepted', 'first_status', 'first_tool', 'terminal']);
const TEMPLATE_SOURCES = new Set(['greeting-template-v1', 'household-fast-path', 'weather-fast-path',
  'mail-read-fast-path', 'todo-read-fast-path', 'day-summary-fast-path', 'clock-fast-path', 'keeper-recall-template',
  'keeper-recall-unknown', 'keeper-recall-unavailable', 'widget-open-template']);
const HANDOFF_CAPABILITIES = new Set([
  'draft.create', 'investigation.run', 'home.read', 'media.read',
  'memory.read', 'health.read', 'market.read',
]);

function safeText(value, max) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function nativeTimingSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = NATIVE_TIMING_FIELDS.filter(key => Number.isFinite(value[key]) && value[key] >= 0)
    .map(key => [key, Math.round(value[key])]);
  return entries.length ? Object.fromEntries(entries) : null;
}

function handoffError(message) {
  const error = new Error(message);
  error.code = 'handoff_invalid';
  return error;
}

async function localNativeModel(model, resolveLocalModel) {
  let route;
  try {
    route = modelRoute(model);
  } catch {
    return null;
  }
  if (route.provider !== 'llama') return null;
  if (typeof resolveLocalModel !== 'function') throw new Error('Local model endpoint admission is unavailable');
  return await resolveLocalModel(model);
}

async function nativeLocalModelForTask(task, resolveQuickModel, resolveLocalModel) {
  const native = task?.repository_context?.nativeAgent;
  if (!isNativeAgentTask(task) || native.envelope?.experience !== 'agent') return null;
  const selected = task.repository_context.chatModel
    || (typeof resolveQuickModel === 'function'
      ? await resolveQuickModel(task.owner, native.conversationId,
        native.executionMode === 'background' ? native.agentId || task.agent_id || 'frost' : undefined) : '');
  return localNativeModel(selected, resolveLocalModel);
}

function isDeferredAcknowledgement(value) {
  const text = safeText(value, 500);
  if (!text) return false;
  return /^(?:i(?:'ll| will)|let me|i(?:'m| am) going to)\s+(?:check|look|retrieve|find|investigate|ask|delegate)\b/i.test(text)
    || /^(?:working on it|i'll get back to you|let me get back to you)[.!]?$/i.test(text);
}

function createAgentFabric(options = {}) {
  const repository = options.repository;
  const adapters = options.adapters || new Map();
  const logger = options.logger || console;
  const logChatTiming = options.logChatTiming || ((summary) =>
    console.log('[Frost] native chat timing', JSON.stringify(summary)));
  const events = new EventEmitter();
  events.setMaxListeners(100);
  const activeRuns = new Map();
  const dispatchMutations = new Map();
  const chatMeasurements = new Map();
  const processStartedAt = new Date(Date.now() - process.uptime() * 1000).toISOString();
  let restartReconciliation = null;
  let admittedChatTurns = 0;
  const forgeProcessId = crypto.randomUUID();
  const resolveForgeToken = options.resolveForgeToken
    || (() => String(options.env?.FORGE_GITHUB_TOKEN || '').trim());
  let dispatcher = null;

  function measurementTime(measurement) {
    return Math.max(0, Math.round(performance.now() - measurement.startedAt));
  }

  function finishChatMeasurement(taskId, outcome) {
    const measurement = chatMeasurements.get(taskId);
    if (!measurement) return;
    if (!measurement.finished) {
      measurement.finished = true;
      measurement.outcome = outcome;
      measurement.finishedAtMs = measurementTime(measurement);
    }
    if (!measurement.position) return;
    chatMeasurements.delete(taskId);
    const { startedAt, finished, ...summary } = measurement;
    logChatTiming({
      clock: 'server', unit: 'ms', ...summary,
    });
  }

  function abandonedNativeTurn(task) {
    return task.status === 'running' && UNRECONCILED_CODES.has(task.error_code)
      && !activeRuns.has(task.id)
      && Date.now() - Date.parse(task.updated_at) > RELEASE_GRACE_MS;
  }

  function setDispatcher(value) {
    dispatcher = value;
  }

  async function withDispatchMutation(taskId, operation) {
    const previous = dispatchMutations.get(taskId);
    let release;
    const current = new Promise(resolve => { release = resolve; });
    dispatchMutations.set(taskId, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (dispatchMutations.get(taskId) === current) dispatchMutations.delete(taskId);
    }
  }

  async function emit(taskId, eventType, safeSummary, metadata = {}) {
    const event = await repository.addEvent({
      taskId,
      eventType,
      safeSummary: safeText(safeSummary, 500),
      metadata,
      sensitivity: 'private',
    });
    events.emit(taskId, event);
    events.emit('*', event);
    if (['task.failed', 'task.cancelled', 'task.cancellation_unconfirmed'].includes(eventType)) {
      finishChatMeasurement(taskId, eventType === 'task.failed' ? 'failed'
        : eventType === 'task.cancelled' ? 'cancelled' : 'cancellation_unconfirmed');
    }
    if (eventType === 'task.progress' || eventType === 'task.approval_requested'
        || eventType === 'task.started') {
      const task = await repository.getTask(taskId, null);
      if (task && task.parent_task_id) {
        await emit(task.parent_task_id, 'task.progress',
          `${task.agent_id}: ${safeText(safeSummary, 400)}`, {
            childTaskId: taskId, agentId: task.agent_id, status: task.status,
          });
      }
    }
    return event;
  }

  function handoffGrants(task) {
    const execution = task.repository_context && task.repository_context.execution;
    const source = execution && operationFor(task.agent_id, task.runtime_id, execution.operation);
    if (!source || task.parent_task_id || execution.approvalMode === 'execute'
        || ['channels.inspect', 'memory.hygiene_status', 'public.protocol_research', 'message.prepare']
          .includes(execution.operation)
        || (execution.constraints || []).length > 17) return [];
    const domain = task.runtime_id === 'copilot' || task.runtime_id === 'scout' ? 'work' : 'private';
    if (task.sensitivity !== domain) return [];
    const grants = [];
    for (const edge of source.contract.handoffs || []) {
      const target = contractFor(edge.to, task.runtime_id);
      if (!target || target.id === source.id) continue;
      for (const name of Object.keys(target.contract.operations)) {
        const resolved = operationFor(target.id, task.runtime_id, name);
        if (!resolved || !['observe', 'prepare'].includes(resolved.policy.approval)
            || !HANDOFF_CAPABILITIES.has(resolved.policy.capability)) continue;
        const request = {
          operation: name, approvalMode: resolved.policy.approval,
          contextRefs: [],
          ...(execution.deadline ? { deadline: execution.deadline } : {}),
          constraints: [
            'Read or prepare a local preview only. Do not perform external effects or mutate durable stores.',
            'Stay within the original objective. Do not copy context between trust domains.',
            ...(execution.constraints || []),
          ].slice(0, 20),
        };
        const normalized = executionRequestForTask(target.id, task.runtime_id, task.objective, request);
        if (normalized.error || !normalized.execution) continue;
        grants.push({
          id: `${target.id}:${name}`, agentId: target.id, runtimeId: task.runtime_id,
          ...request, objective: task.objective,
        });
      }
    }
    return grants;
  }

  async function createTask(input, actor, { onNativeTaskAdmitted } = {}) {
    const requestStartedAt = performance.now();
    if (!safeText(actor, 255)) return { ok: false, status: 401, error: 'A task owner is required' };
    const runtimeId = safeText(input.runtimeId || 'openclaw', 40).toLowerCase();
    const adapter = adapters.get(runtimeId);
    if (!adapter) return { ok: false, status: 400, error: 'Unknown agent runtime' };
    if (['copilot', 'scout'].includes(runtimeId)) {
      return { ok: false, status: 410, error: 'Scout task admission is retired; existing task records remain available' };
    }
    const nativeTurn = nativeAgentModeEnabled(options.env)
      && ['agent', 'native-agent', 'native-task'].includes(input.mode) && runtimeId === 'openclaw';
    if (!nativeTurn && ['native-agent', 'native-task'].includes(input.mode)) {
      return { ok: false, status: 409, error: 'Native Agent mode is not enabled' };
    }
    if (input.mode === 'native-task' && options.backgroundTasksEnabled?.() === false) {
      return { ok: false, status: 409, error: 'Background tasks are disabled in Frost settings' };
    }
    if (!nativeTurn && input.attachments !== undefined) {
      return { ok: false, status: 409, error: 'File attachments require the native OpenClaw conversation' };
    }
    const forgeIssueTask = input.agentId === 'forge' && input.repositoryContext?.forge
      && ['implementation.plan', 'github.write'].includes(input.execution?.operation);
    const objective = nativeTurn || forgeIssueTask
      ? String(input.objective || '').trim() : safeText(input.objective, 8000);
    if (!objective) return { ok: false, status: 400, error: 'A task objective is required' };
    if (nativeTurn && objective.length > 8000) {
      return { ok: false, status: 400, error: 'Agent input exceeds the supported turn size' };
    }
    if (forgeIssueTask && objective.length > MAX_FORGE_OBJECTIVE) {
      return { ok: false, status: 400, error: 'Request too long; shorten the issue.' };
    }
    if (forgeIssueTask && input.execution?.operation === 'implementation.plan') {
      const forge = input.repositoryContext.forge;
      if (forge.request !== objective || !UUID_RE.test(forge.conversationId || '')
          || typeof forge.model !== 'string' || forge.model.length > 256
          || /[\u0000-\u001f\u007f]/.test(forge.model)
          || typeof options.readConversation !== 'function') {
        return { ok: false, status: 400, error: 'An owned conversation is required for a Forge draft.' };
      }
      const conversation = await options.readConversation(actor, forge.conversationId);
      if (!conversation || conversation.mode !== 'agent' || conversation.provider !== 'openclaw') {
        return { ok: false, status: 404, error: 'OpenClaw conversation unavailable.' };
      }
      try { makeForgeDraft(objective, forge.repository, forge.issueLabel); }
      catch (error) { return { ok: false, status: 400, error: error.message }; }
    }
    const native = nativeTurn
      ? await nativeAgentContext(input, actor, options.readConversation, context =>
        typeof adapter.admitNativeTurn === 'function'
          ? adapter.admitNativeTurn({ owner: actor, objective, repository_context: context }) : null) : null;
    if (native?.error) return { ok: false, status: native.status, error: native.error };
    const requiresImages = native?.context.nativeAgent.attachments?.some(file =>
      file.type === 'image' || /^image\//i.test(file.mimeType)) === true;
    if (nativeTurn) {
      const existing = await repository.getTaskByCorrelation(actor, input.turnId);
      if (existing) {
        return matchesNativeAgentRequest(existing, native.context)
          ? { ok: true, task: existing }
          : { ok: false, status: 409, error: 'Turn ID is already bound to another request' };
      }
      if (requiresImages) {
        if (!input.model) return { ok: false, status: 422,
          error: 'Select an available image-input OpenClaw model before sending images.',
          reason: 'model_required' };
        if (typeof options.validateModel !== 'function') return { ok: false, status: 503,
          error: 'Image model admission is unavailable', reason: 'model_catalog_unavailable' };
        const admission = await options.validateModel(input.model,
          native.context.nativeAgent.agentId || 'frost', undefined,
          { requiresImages: true, experience: native.context.nativeAgent.envelope.experience });
        if (!admission.ok) return admission;
      }
      const admission = native.scopeAdmission || (typeof adapter.admitNativeTurn === 'function'
        ? await adapter.admitNativeTurn({ owner: actor, objective, repository_context: native.context })
        : null);
      if (admission?.ok !== true) {
        return { ok: false, status: admission?.status || 409,
          error: admission?.error || 'Native Agent capability and approval admission is unavailable' };
      }
    }
    if (!nativeTurn && detectAgentResponsibilityRequest(objective)?.requestsForbiddenDetails) {
      return { ok: false, status: 403, error: responsibilitySummary(objective) };
    }
    const parentTaskId = input.parentTaskId ? String(input.parentTaskId) : null;
    if (parentTaskId && !UUID_RE.test(parentTaskId)) {
      return { ok: false, status: 400, error: 'Invalid parent task ID' };
    }
    const parentTask = parentTaskId
      ? await repository.getTask(parentTaskId, actor)
      : null;
    if (parentTaskId && !parentTask) {
      return { ok: false, status: 404, error: 'Parent task not found' };
    }
    if (isNativeAgentTask(parentTask)) {
      return { ok: false, status: 409, error: 'Native delegation is owned by OpenClaw, not Fabric child dispatch' };
    }
    const workflow = input.repositoryContext && input.repositoryContext.workflow;
    const normalizedProposal = workflow && normaliseKeeperKnowledgeProposal({
      schema_version: workflow.schemaVersion,
      workflow_id: workflow.workflowId,
      idempotency_key: workflow.idempotencyKey,
      correlation_id: workflow.correlationId,
      source_task_id: workflow.sourceTaskId,
      source_agent: workflow.sourceAgent,
      source_runtime: workflow.sourceRuntime,
      source_trust_domain: workflow.sourceTrustDomain,
      target_agent: workflow.targetAgent,
      target_runtime: workflow.targetRuntime,
      target_trust_domain: workflow.targetTrustDomain,
      proposal_key: workflow.proposalKey,
      evidence_refs: workflow.evidenceRefs,
      approval_state: workflow.approvalState,
    });
    const proposalInput = parentTask && normalizedProposal && normalizedProposal.workflow
      ? taskInputForProposal(normalizedProposal.workflow, parentTask) : null;
    const governedProposal = parentTask && workflow
      && parentTask.status === 'completed'
      && workflow.sourceTaskId === parentTask.id
      && workflow.sourceAgent === canonicalAgentId(parentTask.agent_id)
      && workflow.sourceRuntime === parentTask.runtime_id
      && workflow.sourceTrustDomain === parentTask.sensitivity
      && workflow.targetAgent === 'keeper'
      && workflow.externalExecution === false && workflow.approvalState === 'required'
      && proposalInput
      && ['title', 'objective', 'runtimeId', 'agentId', 'parentTaskId', 'correlationId',
        'sensitivity', 'allowedCapabilityProfiles', 'execution', 'repositoryContext']
        .every((key) => stableJson(input[key]) === stableJson(proposalInput[key]));
    if (parentTask && !governedProposal && (parentTask.parent_task_id || TERMINAL.has(parentTask.status)
        || ['delegated', 'cancellation_requested'].includes(parentTask.status)
        || parentTask.runtime_id !== (runtimeId === 'scout' ? 'copilot' : runtimeId)
        || (input.sensitivity && input.sensitivity !== parentTask.sensitivity))) {
      return { ok: false, status: 409, error: 'Parent task handoff boundary does not allow this child' };
    }
    const requestedAgentId = safeText(
      nativeTurn ? native.context.nativeAgent.agentId || 'frost' : input.agentId || (runtimeId === 'openclaw' ? 'frost' : 'copilot'),
      80,
    );
    const agentId = runtimeId === 'openclaw' ? activeFrostAgentId(requestedAgentId) : requestedAgentId;
    if (!AGENT_ID_RE.test(agentId)) {
      return { ok: false, status: 400, error: 'Invalid agent ID' };
    }
    const selectedModel = input.model || '';
    const queuesLocalNativeModel = nativeTurn && !requiresImages
      && native.context.nativeAgent.envelope?.experience === 'agent'
      && await localNativeModel(selectedModel, options.resolveLocalModel);
    if (selectedModel && !requiresImages) {
      if (runtimeId !== 'openclaw' || typeof options.validateModel !== 'function') {
        return { ok: false, status: 400, error: 'Model selection is unavailable for this runtime' };
      }
      const admission = await options.validateModel(selectedModel, agentId);
      if (!admission.ok && !(queuesLocalNativeModel && admission.reason === 'model_unavailable')) return admission;
    }
    const boundedExecution = nativeTurn ? null : input.execution
      || boundedExecutionForTask(agentId, runtimeId, objective)
      || (!parentTaskId && runtimeId === 'openclaw' && canonicalAgentId(agentId) === 'frost'
        ? { operation: 'turn.resolve', approvalMode: 'prepare' } : null);
    const executionResult = nativeTurn ? { execution: null } : executionRequestForTask(
      agentId,
      runtimeId,
      objective,
      boundedExecution,
    );
    if (executionResult.error) {
      return { ok: false, status: 400, error: executionResult.error };
    }
    if (canonicalAgentId(agentId) === 'forge' && executionResult.execution?.operation === 'github.write') {
      return { ok: false, status: 403, error: 'Approval required. Confirm a Forge draft.' };
    }
    if (input.execution && Object.prototype.hasOwnProperty.call(input.execution, 'handoffGrants')) {
      return { ok: false, status: 400, error: 'Handoff grants are derived by the server' };
    }
    if (executionResult.execution
        && requiresExecutionApproval(executionResult.execution)
        && adapter.capabilities.supportsApprovals !== true) {
      return {
        ok: false,
        status: 409,
        error: 'This action is unavailable because its runtime cannot return approvals',
      };
    }
    const profiles = nativeTurn ? [] : normalizeProfileIds(input.allowedCapabilityProfiles,
      runtimeId === 'copilot' || runtimeId === 'scout'
        ? ['conversation-basic', 'web-research', 'coding']
        : undefined);
    if (parentTask && profiles.some((profile) => !parentTask.capability_profiles.includes(profile))) {
      return { ok: false, status: 409, error: 'Child capability profiles exceed the parent task' };
    }
    const context = input.repositoryContext && typeof input.repositoryContext === 'object'
      ? { ...input.repositoryContext } : {};
    delete context.execution;
    delete context.handoffOutcome;
    delete context.handoffChildCount;
    delete context.chatModel;
    delete context.nativeAgent;
    delete context.forgeApprovalId;
    delete context.forgeDelivery;
    delete context.forgeProcessId;
    if (nativeTurn) Object.assign(context, native.context);
    if (selectedModel) context.chatModel = selectedModel;
    if (nativeTurn && context.nativeAgent.envelope?.experience === 'agent') {
      if (!selectedModel && context.nativeAgent.executionMode === 'background'
          && typeof options.resolveQuickModel === 'function') {
        const configuredModel = await options.resolveQuickModel(actor, context.nativeAgent.conversationId,
          context.nativeAgent.agentId || agentId);
        if (!await localNativeModel(configuredModel, options.resolveLocalModel)) {
          return { ok: false, status: 409,
            error: 'The specialist needs a configured local primary model before choosing local or frontier.' };
        }
        context.chatModel = configuredModel;
      }
      const localModel = await nativeLocalModelForTask({
        runtime_id: 'openclaw', owner: actor, repository_context: context,
      }, options.resolveQuickModel, options.resolveLocalModel);
      if (localModel) {
        context.chatModel = localModel;
        context.nativeAgent.modelChoice = context.nativeAgent.chatHandoff ? 'selected' : 'pending';
      }
    }
    const sensitivity = parentTask && !governedProposal ? parentTask.sensitivity
      : safeText(input.sensitivity || (runtimeId === 'copilot' || runtimeId === 'scout' ? 'work' : 'private'), 40);
    if (executionResult.execution) {
      context.execution = {
        ...executionResult.execution,
        handoffGrants: handoffGrants({
          agent_id: agentId, runtime_id: runtimeId === 'scout' ? 'copilot' : runtimeId,
          parent_task_id: parentTaskId, objective, sensitivity,
          repository_context: { execution: executionResult.execution },
        }),
      };
    }
    if (nativeTurn && native.context.nativeAgent.executionMode !== 'background'
        && repository.getActiveNativeConversationTask) {
      const active = await repository.getActiveNativeConversationTask(actor,
        native.context.nativeAgent.conversationId);
      if (active) {
        if (active.correlation_id === input.turnId && matchesNativeAgentRequest(active, native.context)) {
          return { ok: true, task: active };
        }
        let reconciled = await readTask(active.id, actor);
        if (reconciled && abandonedNativeTurn(reconciled)) {
          const released = await repository.updateTask(reconciled.id, {
            status: 'failed', errorCode: 'native_turn_released',
            currentActivity: 'Native turn outcome stayed unknown; input was released for a new turn',
          });
          if (released !== null) {
            await emit(reconciled.id, 'task.failed', 'Native turn outcome stayed unknown; input was released for a new turn', {
              reason: 'native_turn_released', nativeRunMayContinue: true,
            });
            reconciled = await readTask(active.id, actor);
          }
        }
        if (!reconciled || !TERMINAL.has(reconciled.status)) {
          return { ok: false, status: 409, code: 'native_conversation_busy',
            taskId: active.id,
            error: 'This conversation still has an unsettled native turn. Its cancellation or result must be confirmed before another turn can start.' };
        }
      }
    }
    const task = await repository.createTask({
      owner: safeText(actor, 255),
      title: safeText(input.title || objective, 200),
      objective,
      runtimeId: runtimeId === 'scout' ? 'copilot' : runtimeId,
      agentId,
      parentTaskId,
      correlationId: nativeTurn ? input.turnId : safeText(input.correlationId || crypto.randomUUID(), 100),
      capabilityProfiles: profiles.length ? profiles : ['conversation-basic'],
      repositoryContext: context,
      sensitivity,
    });
    if (!task && nativeTurn) {
      const existing = await repository.getTaskByCorrelation(actor, input.turnId);
      if (matchesNativeAgentRequest(existing, native.context)) {
        return { ok: true, task: existing };
      }
    }
    if (!task) return { ok: false, status: 409, error: 'Task capacity or conversation boundary changed' };
    const nativeBinding = task.repository_context?.nativeAgent;
    const measureChat = nativeTurn && nativeBinding?.binding === 'native-chat-turn-v1'
      && nativeBinding.executionMode !== 'background' && !task.parent_task_id && admittedChatTurns < 3;
    if (measureChat) {
      const measurement = { taskId: task.id, reservedRunId: nativeBinding.runId,
        startedAt: requestStartedAt, queuedAtMs: Math.max(0, Math.round(performance.now() - requestStartedAt)),
        executionStartedAtMs: null, adapterStartedAtMs: null, nativeRequestAtMs: null, returnedAtMs: null,
        firstAnswerAtMs: null, firstAnswerSource: null, nativeTimings: null,
        modelMetrics: 'unavailable' };
      chatMeasurements.set(task.id, measurement);
    }
    try {
      await emit(task.id, 'task.created', `Task created for ${task.agent_id}`, {
        runtimeId: task.runtime_id,
        capabilityProfiles: task.capability_profiles,
        ...(executionResult.execution ? {
          operation: executionResult.execution.operation,
          capability: executionResult.execution.capability,
          approvalMode: executionResult.execution.approvalMode,
        } : {}),
      });
      if (parentTask) {
        const handoff = await repository.createHandoff({
          taskId: task.id,
          fromRuntimeId: parentTask.runtime_id,
          toRuntimeId: task.runtime_id,
          safeSummary: safeText(
            `Task delegated from ${parentTask.agent_id} to ${task.agent_id}`,
            500,
          ),
        });
        await emit(task.id, 'task.handoff_received', handoff.safe_summary, {
          handoffId: handoff.id,
          parentTaskId: parentTask.id,
        });
      }
      if (nativeTurn && nativeBinding && !task.parent_task_id
          && nativeBinding.executionMode !== 'background' && typeof onNativeTaskAdmitted === 'function') {
        onNativeTaskAdmitted(nativeBinding);
      }
      const result = await enqueueTask(task, actor);
      const measurement = chatMeasurements.get(task.id);
      if (measurement) {
        if (result.ok && admittedChatTurns < 3) {
          measurement.position = ++admittedChatTurns;
          measurement.admittedAtMs = measurementTime(measurement);
          if (measurement.finished) finishChatMeasurement(task.id, measurement.outcome);
        } else {
          chatMeasurements.delete(task.id);
        }
      }
      return result;
    } catch (error) {
      chatMeasurements.delete(task.id);
      throw error;
    }
  }

  async function markNativeLocalQueueWait(taskId) {
    const queueState = dispatcher?.queueState?.(taskId);
    if (queueState?.kind !== 'native-model' || !repository.markNativeLocalModelQueued) return;
    const waiting = await repository.markNativeLocalModelQueued(taskId, LOCAL_MODEL_QUEUE_WAIT, queueState.model);
    if (waiting) {
      await emit(taskId, 'task.progress', LOCAL_MODEL_QUEUE_WAIT, {
        code: 'native_model_queued', model: queueState.model,
      });
    }
  }

  async function failQueuedNativeLocalTask(taskId, actor) {
    if (typeof repository.failQueuedNativeLocalTask !== 'function') return null;
    return repository.failQueuedNativeLocalTask(taskId, actor,
      'Local model queue is full', 'native_model_queue_full');
  }

  function enqueueTask(task, actor) {
    return withDispatchMutation(task.id, () => admitQueuedTask(task, actor));
  }

  async function admitQueuedTask(task, actor) {
    try {
      const admitted = await dispatcher.enqueue(task.id);
      if (admitted !== false) await markNativeLocalQueueWait(task.id);
      const currentTask = await repository.getTask(task.id, actor);
      if (!currentTask) throw new Error('Task disappeared before dispatch status could be verified');
      if (admitted === false && currentTask.status === 'queued') {
        throw new Error('Queued task was not admitted by the durable dispatcher');
      }
      if (admitted !== false && currentTask.status === 'queued') {
        await emit(task.id, 'task.queued', 'Task queued for dispatch');
      }
      return { ok: true, task: currentTask };
    } catch (error) {
      if (error?.code === 'native_model_queue_full') {
        const failed = await failQueuedNativeLocalTask(task.id, actor);
        if (failed) {
          await emit(task.id, 'task.failed', 'Local model queue is full', {
            reason: 'native_model_queue_full',
          });
        }
        return {
          ok: false,
          status: failed ? 429 : 409,
          error: failed
            ? 'The local model queue already has a waiting task; this request was not dispatched.'
            : 'The task changed before queue capacity could be confirmed.',
          task: await repository.getTask(task.id, actor),
        };
      }
      await repository.updateTask(task.id, {
        status: 'failed',
        errorCode: 'dispatch_unavailable',
        currentActivity: 'Task dispatcher unavailable',
      });
      await emit(task.id, 'task.failed', 'Task dispatcher unavailable', { reason: 'dispatch_unavailable' });
      logger.error('[Agent Fabric] Task dispatcher unavailable:', error.message);
      return {
        ok: false,
        status: 503,
        error: 'Agent dispatch is unavailable',
        task: await repository.getTask(task.id, actor),
      };
    }
  }

  async function routeQueuedNativeTaskModel(taskId, model, actor) {
    if (!UUID_RE.test(taskId || '') || typeof model !== 'string' || model.length > 200) {
      return { ok: false, status: 400, error: 'Choose a valid queued task and OpenClaw model.' };
    }
    const task = await repository.getTask(taskId, actor);
    if (!task) return { ok: false, status: 404, error: 'Task not found' };
    const queuedModel = dispatcher?.queueState?.(taskId);
    const localModel = queuedModel?.kind === 'native-model'
      ? await localNativeModel(queuedModel.model, options.resolveLocalModel)
      : await nativeLocalModelForTask(task, options.resolveQuickModel, options.resolveLocalModel);
    if (task.status !== 'queued' || task.current_activity !== LOCAL_MODEL_QUEUE_WAIT || !localModel) {
      return { ok: false, status: 409, error: 'This task is no longer waiting for its local model.' };
    }
    const keepLocal = model === 'local';
    const selectedModel = keepLocal ? localModel : model;
    if (keepLocal && task.repository_context.nativeAgent.modelChoice !== 'pending') {
      return { ok: false, status: 409, error: 'The local model choice was already saved.' };
    }
    try { modelRoute(selectedModel); }
    catch (error) { return { ok: false, status: 400, error: error.message }; }
    if (!keepLocal && await localNativeModel(selectedModel, options.resolveLocalModel)) {
      return { ok: false, status: 400, error: 'Choose an available frontier model, not a local model.' };
    }
    if (typeof options.validateModel !== 'function') {
      return { ok: false, status: 503, error: 'OpenClaw model admission is unavailable.' };
    }
    if (typeof repository.updateQueuedNativeTaskModel !== 'function') {
      return { ok: false, status: 503, error: 'Queued model selection is unavailable.' };
    }
    const admission = await options.validateModel(selectedModel, task.agent_id || 'frost');
    if (!admission?.ok && !(keepLocal && admission?.reason === 'model_unavailable')) {
      return admission || { ok: false, status: 503, error: 'Model admission was not confirmed.' };
    }
    if (typeof dispatcher?.cancel !== 'function' || typeof dispatcher?.enqueue !== 'function') {
      return { ok: false, status: 503, error: 'Agent dispatch is unavailable.' };
    }
    return withDispatchMutation(taskId, async () => {
      if (!await dispatcher.cancel(taskId)) {
        return { ok: false, status: 409, error: 'This task has already left the local queue; no model change was made.' };
      }
      let updated;
      try {
        updated = await repository.updateQueuedNativeTaskModel(taskId, actor, LOCAL_MODEL_QUEUE_WAIT,
          task.repository_context.chatModel || null, selectedModel,
          task.repository_context.nativeAgent.executionMode === 'background'
            && !task.repository_context.nativeAgent.chatHandoff);
      } catch (error) {
        try { await dispatcher.enqueue(taskId); }
        catch (restoreError) {
          logger.error('[Agent Fabric] Could not restore queued local task after model-choice storage failure:',
            restoreError.message);
        }
        throw error;
      }
      if (!updated) {
        await dispatcher.enqueue(taskId);
        return { ok: false, status: 409, error: 'This task changed before the model choice was saved.' };
      }
      await emit(taskId, 'task.progress', keepLocal
        ? 'Local model selected; waiting for dispatch' : 'Frontier model selected; dispatching this task', {
        code: 'native_model_choice', model: selectedModel,
      });
      return admitQueuedTask(updated, actor);
    });
  }

  async function decideForgeDraft(draftId, decision, actor, integrations) {
    const task = await repository.getTask(draftId, actor);
    const forge = task?.repository_context?.forge;
    if (!task || task.agent_id !== 'forge' || task.runtime_id !== 'openclaw'
        || task.status !== 'completed' || task.repository_context.execution?.operation !== 'implementation.plan'
        || !isCompleteForgeDraft(task.result_summary, forge?.repository, forge?.issueLabel)) {
      return { ok: false, status: 404, error: 'Draft unavailable. Generate a new draft.' };
    }
    const draft = task.result_summary;
    const fingerprint = crypto.createHash('sha256').update(draft).digest('hex');
    const { repository: repo, issueLabel } = forge;
    let write = null;
    if (decision === 'approved') {
      if (issueLabel !== 'forge'
          || !Array.isArray(integrations.forgeRepositories)
          || !integrations.forgeRepositories.some(entry => entry.repository === repo && entry.domain === forge.domain)) {
        return { ok: false, status: 409, error: 'Forge settings changed. Generate a new draft.' };
      }
      if (!nativeAgentModeEnabled(options.env) || typeof options.readConversation !== 'function'
          || !UUID_RE.test(forge.conversationId || '')) {
        return { ok: false, status: 409, error: 'Native Forge conversation unavailable. Prepare a new draft.' };
      }
      const conversation = await options.readConversation(actor, forge.conversationId);
      if (!conversation || conversation.mode !== 'agent' || conversation.provider !== 'openclaw') {
        return { ok: false, status: 404, error: 'OpenClaw conversation unavailable.' };
      }
      if (!resolveForgeToken()) {
        return { ok: false, status: 503, error: 'Forge token unavailable. No issue was created.' };
      }
      write = {
        objective: draft,
        context: {
          forge,
          execution: { operation: 'github.write' },
          forgeDelivery: 'athena-v1',
          forgeProcessId,
        },
      };
    } else if (decision !== 'rejected') {
      return { ok: false, status: 400, error: 'Invalid draft decision. Use Confirm or Reject.' };
    }
    const resolution = await repository.resolveForgeDraft(draftId, actor, decision, draft, fingerprint, write);
    if (!resolution) return { ok: false, status: 409, error: 'Draft already decided or expired. Generate a new draft.' };
    await emit(draftId, decision === 'approved' ? 'task.approved' : 'task.rejected',
      decision === 'approved' ? 'Forge draft confirmed' : 'Forge draft rejected',
      { approvalId: resolution.approval_id, ...(resolution.task_id ? { deliveryTaskId: resolution.task_id } : {}) });
    if (!resolution.task_id) return { ok: true };
    await emit(resolution.task_id, 'task.created', 'Confirmed Forge issue created as a task', {
      runtimeId: 'openclaw', operation: 'github.write', approvalId: resolution.approval_id,
    });
    return enqueueTask({ id: resolution.task_id }, actor);
  }

  async function executeTask(taskId) {
    const task = await repository.getTask(taskId, null, { includeObjective: true });
    if (!task || TERMINAL.has(task.status)) return;
    if (task.status === 'delegated') {
      await reconcileHandoffs(taskId);
      return;
    }
    if (task.status === 'cancellation_requested') {
      if (task.repository_context && task.repository_context.handoffOutcome) {
        for (const child of await repository.listChildren(taskId)) {
          if (!TERMINAL.has(child.status)) await cancelTask(child.id, task.owner);
        }
        await reconcileHandoffs(taskId);
        return;
      }
      const confirmed = await repository.confirmCancellation(taskId, 'Cancelled before runtime start');
      if (confirmed) await emit(taskId, 'task.cancelled', 'Task cancelled before runtime start');
      if (task.parent_task_id) await reconcileHandoffs(task.parent_task_id);
      return;
    }
    if (task.status !== 'queued' || activeRuns.has(taskId)) return;
    const measurement = chatMeasurements.get(taskId);
    if (measurement && measurement.executionStartedAtMs === null) {
      measurement.executionStartedAtMs = measurementTime(measurement);
    }
    if (isNativeAgentTask(task) && task.repository_context.nativeAgent.executionMode === 'background'
        && task.repository_context.nativeAgent.envelope?.experience === 'code') {
      const failed = await repository.failQueuedNativeCodeBackgroundTask(taskId, task.owner);
      if (failed) {
        await emit(taskId, 'task.failed', failed.current_activity, { reason: 'native_code_background_unavailable' });
        if (task.parent_task_id) await reconcileHandoffs(task.parent_task_id);
      }
      return;
    }
    const forgeWrite = canonicalAgentId(task.agent_id) === 'forge'
      && task.repository_context?.execution?.operation === 'github.write';
    if (!forgeWrite && isNativeAgentTask(task) && !nativeAgentModeEnabled(options.env)) {
      await repository.updateTask(taskId, {
        status: 'failed', errorCode: 'native_mode_disabled',
        currentActivity: 'Native Agent mode is disabled; this turn was not replayed through another runtime.',
      });
      await emit(taskId, 'task.failed', 'Native Agent mode is disabled', { reason: 'native_mode_disabled' });
      return;
    }
    const adapter = adapters.get(task.runtime_id);
    if (!adapter) {
      await repository.updateTask(taskId, {
        status: 'failed',
        errorCode: 'runtime_unavailable',
        currentActivity: 'Runtime adapter unavailable',
      });
      await emit(taskId, 'task.failed', 'Runtime adapter unavailable');
      if (task.parent_task_id) await reconcileHandoffs(task.parent_task_id);
      return;
    }

    const controller = new AbortController();
    const activeRun = { controller, approvalResolver: null, forceReleased: false,
      reversibleDecisions: new Map() };
    const run = await repository.claimRun(taskId, task.runtime_id);
    if (!run) return;
    activeRuns.set(taskId, activeRun);
    if (forgeWrite) activeRun.settling = true;
    let runSettled = false;
    try {
      await repository.updateTask(taskId, { status: 'running', currentActivity: 'Runtime started' });
      await emit(taskId, 'task.started', 'Runtime started', { runId: run.id });
      if (forgeWrite) {
        if (task.repository_context?.forgeDelivery !== 'athena-v1'
            || task.repository_context.forgeProcessId !== forgeProcessId) {
          const legacy = task.repository_context?.forgeDelivery !== 'athena-v1';
          const code = legacy ? 'forge_legacy_delivery_disabled' : 'forge_delivery_interrupted';
          const summary = legacy
            ? 'Legacy Forge delivery disabled; verify GitHub before taking further action.'
            : 'Forge delivery interrupted; verify GitHub before taking further action.';
          await repository.finishRun(run.id, 'failed', summary, code);
          await repository.updateTask(taskId, { status: 'failed', errorCode: code,
            resultSummary: summary, currentActivity: summary });
          await emit(taskId, 'task.failed', summary, { runId: run.id, reason: code });
          return;
        }
        const forge = task.repository_context.forge;
        const integrations = typeof options.readForgeIntegrations === 'function'
          ? await options.readForgeIntegrations() : null;
        const scoped = integrations?.forgeRepositories?.some(entry =>
          entry.repository === forge?.repository && entry.domain === forge?.domain);
        const result = run.forge_approval_id && scoped
          ? await createForgeIssue({ draft: task.objective, repository: forge.repository,
            token: resolveForgeToken(), fetchImpl: options.forgeFetch })
          : { ok: false, code: 'forge_delivery_unavailable',
            summary: 'Forge delivery unavailable; no issue was created.' };
        if (result.ok) {
          await emit(taskId, 'task.progress', 'Copilot was assigned to the issue.', {
            runId: run.id, code: 'forge_issue_created',
            issueNumber: result.issueNumber, issueUrl: result.issueUrl,
          });
          let watch = null;
          if (typeof options.watchForgeDelivery === 'function') {
            watch = await options.watchForgeDelivery({
              repository: forge.repository,
              issueNumber: result.issueNumber,
              issueUrl: result.issueUrl,
              token: resolveForgeToken(),
              onStatus: status => emit(taskId, 'task.progress',
                status.stage === 'pr_ready'
                  ? `Copilot opened pull request ${status.prUrl}.`
                  : 'Copilot is working on the assigned issue.', {
                    runId: run.id,
                    code: status.stage === 'pr_ready' ? 'forge_pr_ready' : 'forge_copilot_working',
                    issueUrl: status.issueUrl,
                    prUrl: status.prUrl,
                    prNumber: status.prNumber,
                    state: status.state,
                  }),
            });
          } else if (options.enableForgePrWatch === true) {
            watch = await watchForgeDelivery({
              repository: forge.repository,
              issueNumber: result.issueNumber,
              issueUrl: result.issueUrl,
              token: resolveForgeToken(),
              fetchImpl: options.forgeFetch,
              timeoutMs: Number(options.forgePrWatchTimeoutMs) || 600000,
              pollMs: Number(options.forgePrWatchPollMs) || 10000,
              onStatus: status => emit(taskId, 'task.progress',
                status.stage === 'pr_ready'
                  ? `Copilot opened pull request ${status.prUrl}.`
                  : 'Copilot is working on the assigned issue.', {
                    runId: run.id,
                    code: status.stage === 'pr_ready' ? 'forge_pr_ready' : 'forge_copilot_working',
                    issueUrl: status.issueUrl,
                    prUrl: status.prUrl,
                    prNumber: status.prNumber,
                    state: status.state,
                  }),
            });
          }
          const finalSummary = watch?.ok
            ? `${result.summary}\n\nPull request: ${watch.prUrl}`
            : `${result.summary}\n\nCopilot is working; PR link not available yet. Issue: ${result.issueUrl}`;
          await repository.finishRun(run.id, 'completed', finalSummary, null);
          await repository.updateTask(taskId, { status: 'completed', progress: 100,
            errorCode: null, resultSummary: finalSummary,
            currentActivity: watch?.ok ? `Pull request ready: ${watch.prUrl}` : 'Copilot is working on the issue' });
          await emit(taskId, 'task.completed', finalSummary, {
            runId: run.id,
            issueUrl: result.issueUrl,
            prUrl: watch?.ok ? watch.prUrl : null,
          });
        } else {
          await repository.finishRun(run.id, 'failed', result.summary, result.code || null);
          await repository.updateTask(taskId, { status: 'failed',
            progress: 0, errorCode: result.code || null,
            resultSummary: result.summary, currentActivity: result.summary });
          await emit(taskId, 'task.failed', result.summary, { runId: run.id });
        }
        return;
      }
      const nativeTurn = isNativeAgentTask(task);
      const localForgeDraft = task.agent_id === 'forge' && task.repository_context?.forge
        && task.repository_context.execution?.operation === 'implementation.plan';
      if (localForgeDraft) {
        const forge = task.repository_context.forge;
        const summary = makeForgeDraft(forge.request, forge.repository, forge.issueLabel);
        const approval = await repository.upsertApproval(taskId, {
          sourceKind: FORGE_DRAFT_APPROVAL, sourceId: taskId, actionType: 'github.write',
          safeSummary: 'Create this issue and assign Copilot',
          actionFingerprint: crypto.createHash('sha256').update(summary).digest('hex'),
          metadata: { repository: forge.repository },
          expiresAtMs: Date.now() + 30 * 60 * 1000,
        });
        if (!approval?.created) throw new Error('Forge draft approval could not be recorded');
        await repository.finishRun(run.id, 'completed', summary, null);
        await repository.updateTask(taskId, { status: 'completed', progress: 100,
          resultSummary: summary, currentActivity: 'Draft ready for review' });
        await emit(taskId, 'task.completed', 'Draft ready for review', { runId: run.id });
        return;
      }
      const start = nativeTurn ? adapter.startNativeTurn : adapter.startTask;
      if (typeof start !== 'function') throw new Error('Native Agent adapter is unavailable');
      if (measurement) measurement.adapterStartedAtMs = measurementTime(measurement);
      let result = await start.call(adapter, task, {
        signal: controller.signal,
        clientVersion: options.clientVersion,
        dataDir: options.dataDir,
        env: options.env,
        requestStartedAtMs: measurement?.startedAt,
        onNativeRequest(event) {
          if (measurement && event?.runtimeRunId === measurement.reservedRunId
              && measurement.nativeRequestAtMs === null) {
            measurement.nativeRequestAtMs = measurementTime(measurement);
          }
        },
        ...(forgeWrite && run.forge_approval_id
          ? { forgeApprovalId: run.forge_approval_id } : {}),
        registerApprovalResolver(resolver) {
          activeRun.approvalResolver = resolver;
        },
        onLifecycleError(error) {
          activeRun.projectionUnavailable = true;
          logger.error('[Agent Fabric] Runtime lifecycle persistence failed:', error.message);
        },
        async onLifecycleEvent(lifecycleEvent) {
          if (runSettled) return;
          if (nativeTurn && lifecycleEvent.type.startsWith('approval.')) return;
          if (lifecycleEvent.type === 'runtime.answer_delta') {
            if (!nativeTurn || lifecycleEvent.purpose !== 'interactive_chat'
                || lifecycleEvent.callerComponent !== 'openclawConversation'
                || !UUID_RE.test(lifecycleEvent.correlationId || '')
                || lifecycleEvent.runtimeRunId !== lifecycleEvent.correlationId
                || lifecycleEvent.runtimeRunId !== task.repository_context.nativeAgent.runId
                || !Number.isSafeInteger(lifecycleEvent.sequence)
                || typeof lifecycleEvent.text !== 'string' || !lifecycleEvent.text.length
                || lifecycleEvent.text.length > 4096
                || typeof lifecycleEvent.replace !== 'boolean') return;
            if (measurement && measurement.firstAnswerAtMs === null && lifecycleEvent.holding !== true) {
              measurement.firstAnswerAtMs = measurementTime(measurement);
              measurement.firstAnswerSource = 'answer_delta';
            }
            const metadata = {
              purpose: 'interactive_chat',
              callerComponent: 'openclawConversation',
              correlationId: lifecycleEvent.correlationId,
              runtimeRunId: lifecycleEvent.runtimeRunId,
              sequence: lifecycleEvent.sequence,
              text: lifecycleEvent.text,
              replace: lifecycleEvent.replace,
              observedModelDelta: lifecycleEvent.observedModelDelta === true,
              holding: lifecycleEvent.holding === true,
            };
            if (metadata.holding && task.repository_context.nativeAgent.binding === 'native-chat-turn-v1') {
              let event;
              try {
                event = await repository.addEvent({
                  taskId, eventType: 'task.answer_delta', safeSummary: '',
                  metadata, sensitivity: 'private',
                });
              } catch (error) {
                logger.error('[Agent Fabric] Holding persistence failed:', error.message);
                throw error;
              }
              events.emit(taskId, event);
              return;
            }
            events.emit(taskId, {
              id: `transient:${crypto.randomUUID()}`,
              task_id: taskId,
              event_type: 'task.answer_delta',
              safe_summary: '',
              metadata,
              created_at: new Date().toISOString(),
              transient: true,
            });
            return;
          }
          if (lifecycleEvent.type === 'runtime.progress') {
            const timingSnapshot = nativeTurn ? nativeTimingSnapshot(lifecycleEvent.nativeTimings) : null;
            let presentation;
            if (nativeTurn && lifecycleEvent.presentation !== undefined) {
              presentation = bindNativePresentation(task, lifecycleEvent.presentation,
                typeof options.readEnabledWidgets === 'function' ? options.readEnabledWidgets() : []);
              await emit(taskId, presentation.ok ? 'task.presentation_requested' : 'task.presentation_unavailable',
                presentation.ok ? 'Native runtime requested widget presentation; rendering is client-owned'
                  : 'Native widget presentation was rejected', presentation.ok
                  ? { presentation: presentation.action } : { reason: presentation.error?.code || presentation.code });
            }
            const progressUpdate = {
              currentActivity: lifecycleEvent.safeSummary,
            };
            if (Number.isInteger(lifecycleEvent.progress)) {
              progressUpdate.progress = lifecycleEvent.progress;
            }
            await repository.updateTask(taskId, progressUpdate);
            await emit(taskId, 'task.progress', lifecycleEvent.safeSummary, {
              runId: run.id,
              stage: lifecycleEvent.stage,
              ...(lifecycleEvent.code ? { code: lifecycleEvent.code } : {}),
              ...(lifecycleEvent.tool ? { tool: lifecycleEvent.tool } : {}),
              ...(nativeTurn && typeof lifecycleEvent.toolCallId === 'string'
                && /^[a-zA-Z0-9_.:-]{1,256}$/.test(lifecycleEvent.toolCallId)
                ? { toolCallId: lifecycleEvent.toolCallId } : {}),
              ...(lifecycleEvent.model ? { model: lifecycleEvent.model } : {}),
              ...(nativeTurn && Number.isSafeInteger(lifecycleEvent.modelSequence)
                && lifecycleEvent.modelSequence >= 0 ? { modelSequence: lifecycleEvent.modelSequence } : {}),
              ...(lifecycleEvent.purpose === 'interactive_chat' ? { purpose: 'interactive_chat' } : {}),
              ...(lifecycleEvent.callerComponent === 'openclawConversation'
                ? { callerComponent: 'openclawConversation' } : {}),
              ...(UUID_RE.test(lifecycleEvent.correlationId || '')
                ? { correlationId: lifecycleEvent.correlationId } : {}),
              ...(UUID_RE.test(lifecycleEvent.runtimeRunId || '')
                ? { runtimeRunId: lifecycleEvent.runtimeRunId } : {}),
              ...(nativeTurn && lifecycleEvent.browserDashboard
                ? { browserDashboard: lifecycleEvent.browserDashboard } : {}),
              ...(nativeTurn && NATIVE_MILESTONES.has(lifecycleEvent.milestone) ? {
                milestone: lifecycleEvent.milestone,
                ...(Number.isFinite(lifecycleEvent.milestoneElapsedMs) && lifecycleEvent.milestoneElapsedMs >= 0
                  ? { milestoneElapsedMs: Math.round(lifecycleEvent.milestoneElapsedMs) } : {}),
                ...(timingSnapshot ? { nativeTimings: timingSnapshot } : {}),
              } : {}),
            });
            return presentation;
          }
          if (lifecycleEvent.type === 'approval.requested') {
            if (task.repository_context && task.repository_context.handoffGrantId) {
              if (typeof activeRun.approvalResolver === 'function') {
                await activeRun.approvalResolver({
                  source_kind: lifecycleEvent.sourceKind, source_id: lifecycleEvent.sourceId,
                }, 'rejected');
              }
              activeRun.controller.abort();
              await emit(taskId, 'task.action_unavailable',
                'Specialist handoff is read/preview only; external effects require a separate authorized task');
              return;
            }
            if (lifecycleEvent.approvalPolicy?.classification === 'reversible'
                && lifecycleEvent.approvalPolicy.required === false
                && typeof lifecycleEvent.sourceId === 'string' && lifecycleEvent.sourceId
                && /^[a-f0-9]{64}$/.test(lifecycleEvent.actionFingerprint || '')
                && typeof activeRun.approvalResolver === 'function') {
              const identity = JSON.stringify([lifecycleEvent.sourceKind, lifecycleEvent.sourceId]);
              const previous = activeRun.reversibleDecisions.get(identity);
              if (previous) {
                if (previous !== lifecycleEvent.actionFingerprint) {
                  throw new Error('Reversible native action identity changed before resolution');
                }
                return;
              }
              activeRun.reversibleDecisions.set(identity, lifecycleEvent.actionFingerprint);
              await activeRun.approvalResolver({
                source_kind: lifecycleEvent.sourceKind, source_id: lifecycleEvent.sourceId,
              }, 'approved');
              await emit(taskId, 'task.reversible_action_authorized',
                'Requested reversible action admitted under current native tool authority',
                { sourceKind: lifecycleEvent.sourceKind, sourceId: lifecycleEvent.sourceId,
                  actionFingerprint: lifecycleEvent.actionFingerprint });
              return;
            }
            if (!lifecycleEvent.approvalPolicy || lifecycleEvent.approvalPolicy.required !== true) {
              if (typeof activeRun.approvalResolver === 'function') {
                await activeRun.approvalResolver({
                  source_kind: lifecycleEvent.sourceKind,
                  source_id: lifecycleEvent.sourceId,
                }, 'rejected');
              }
              await emit(taskId, 'task.action_unavailable',
                'This action is unavailable without an applicable approval policy', {
                  sourceKind: lifecycleEvent.sourceKind,
                  classification: lifecycleEvent.approvalPolicy
                    ? lifecycleEvent.approvalPolicy.classification : 'unavailable',
                });
              return;
            }
            const approval = await repository.upsertApproval(taskId, {
              sourceKind: lifecycleEvent.sourceKind,
              sourceId: lifecycleEvent.sourceId,
              actionType: lifecycleEvent.actionType,
              safeSummary: lifecycleEvent.safeSummary,
              status: 'pending',
              actionFingerprint: lifecycleEvent.actionFingerprint,
              metadata: lifecycleEvent.metadata,
              expiresAtMs: lifecycleEvent.expiresAtMs,
            });
            if (!approval || !approval.created || approval.status !== 'pending') return;
            const envelope = publicApprovalEnvelope(approval);
            await repository.updateTask(taskId, {
              status: 'waiting_for_approval',
              currentActivity: 'Waiting for approval',
            });
            await emit(taskId, 'task.approval_requested', lifecycleEvent.safeSummary, {
              approvalId: approval.id,
              sourceKind: lifecycleEvent.sourceKind,
              expiresAtMs: lifecycleEvent.expiresAtMs,
              allowedDecisions: lifecycleEvent.allowedDecisions,
              approvalRequired: envelope,
            });
            return;
          }
          if (lifecycleEvent.type === 'approval.resolved') {
            const approval = await repository.resolveApprovalBySource(
              taskId,
              lifecycleEvent.sourceKind,
              lifecycleEvent.sourceId,
              lifecycleEvent.status,
              lifecycleEvent.decidedBy,
            );
            if (!approval) return;
            if (!await repository.hasPendingApprovals(taskId)) {
              await repository.updateTask(taskId, {
                status: lifecycleEvent.status === 'approved'
                  ? 'running' : 'cancellation_requested',
                currentActivity: lifecycleEvent.status === 'approved'
                  ? 'Runtime resumed' : 'Approval denied with no effect',
              });
            }
            if (lifecycleEvent.status !== 'approved') activeRun.controller.abort();
            await emit(
              taskId,
              lifecycleEvent.status === 'approved' ? 'task.approved' : 'task.rejected',
              lifecycleEvent.status === 'approved' ? 'Approval granted' : 'Approval rejected',
              { approvalId: approval.id, sourceKind: lifecycleEvent.sourceKind },
            );
          }
        },
      });
      if (measurement) {
        measurement.returnedAtMs = measurementTime(measurement);
        const ownedResult = result.nativeSubmission?.runId === measurement.reservedRunId;
        const template = ownedResult && result.protocol === 'athena-template-v1'
          && TEMPLATE_SOURCES.has(result.answerSource)
          && result.nativeSubmission.state === 'not_submitted';
        const nativeResult = ownedResult && result.protocol === 'openclaw-chat-v1';
        measurement.outcome = result.ok !== true ? 'returned_failure'
          : template || nativeResult ? 'returned_success' : 'unverified_result';
        measurement.modelMetrics = template ? 'not_applicable' : 'unavailable';
        if (nativeResult) {
          measurement.nativeTimings = nativeTimingSnapshot(result.nativeTimings);
          if (Number.isFinite(measurement.nativeTimings?.providerProcessingMs)) {
            measurement.modelMetrics = 'partial';
          }
        }
        if ((template || nativeResult) && result.ok === true && typeof result.text === 'string'
            && result.text.trim() && measurement.firstAnswerAtMs === null) {
          measurement.firstAnswerAtMs = measurement.returnedAtMs;
          measurement.firstAnswerSource = 'adapter_result';
        }
      }
      const latestTask = await repository.getTask(taskId, null);
      if (activeRun.forceReleased
          || latestTask?.error_code === 'native_cancellation_force_released') {
        await repository.finishRun(run.id, 'failed', null, 'native_cancellation_force_released');
        return;
      }
      const templateResult = nativeTurn && result.protocol === 'athena-template-v1'
        && TEMPLATE_SOURCES.has(result.answerSource)
        && result.nativeSubmission?.state === 'not_submitted'
        && result.nativeSubmission.runId === task.repository_context.nativeAgent.runId;
      if (nativeTurn) {
        const timingSnapshot = nativeTimingSnapshot(result.nativeTimings);
        if (Object.hasOwn(task.repository_context.nativeAgent, 'capabilityScope') && result.ok === true) {
          try {
            validateCapabilityScopeEvidence(result.nativeScopeEvidence, {
              runId: task.repository_context.nativeAgent.runId,
              sessionKey: task.repository_context.nativeAgent.sessionKey,
              scope: task.repository_context.nativeAgent.capabilityScope,
            });
          } catch (error) {
            if (measurement) measurement.outcome = 'failed';
            result = { ...result, ok: false, code: 'native_scope_receipt_missing', summary: error.message };
          }
        }
        if (templateResult) {
          await emit(taskId, 'task.template_answer', 'Local template answer', {
            runId: run.id, reservedRunId: result.nativeSubmission.runId,
            answerSource: result.answerSource,
          });
        } else await emit(taskId, 'task.native_projection', 'Native root turn evidence', {
          runId: run.id,
          ...(result.model ? { model: result.model } : {}),
          ...(result.toolAudit ? { toolAudit: result.toolAudit } : { toolAudit: { status: 'unavailable' } }),
          ...(result.nativeSubmission ? { nativeSubmission: result.nativeSubmission } : {}),
          ...(result.protocol ? { protocol: result.protocol } : {}),
          ...(timingSnapshot ? { nativeTimings: timingSnapshot } : {}),
          ...(result.nativeOutcome && result.nativeOutcome.evidenceSource !== 'stock-requester-completion'
            ? { nativeOutcome: result.nativeOutcome } : {}),
          ...(result.ok === true && result.nativeScopeEvidence ? {
            nativeScopeEvidence: validateCapabilityScopeEvidence(result.nativeScopeEvidence, {
              runId: task.repository_context.nativeAgent.runId,
              sessionKey: task.repository_context.nativeAgent.sessionKey,
              scope: task.repository_context.nativeAgent.capabilityScope,
            }),
          } : {}),
          ...(result.nativeContinuation ? { continuation: result.nativeContinuation } : {}),
          ...(result.cancellationOutcome ? { cancellationOutcome: result.cancellationOutcome } : {}),
          ...(result.cancellationBinding ? { cancellationBinding: result.cancellationBinding } : {}),
          childProjection: 'unavailable', effectVerification: 'unavailable',
          lifecycleProjection: activeRun.projectionUnavailable ? 'unavailable' : 'observed',
        });
        if (controller.signal.aborted || result.reason === 'client_gone') {
          result = { ...result, cancellationState: templateResult || result.protocol === 'openclaw-chat-v1'
            && (result.cancellationState === 'lifecycle_confirmed'
              || result.nativeSubmission?.state === 'not_submitted') ? 'lifecycle_confirmed' : 'unconfirmed',
            summary: templateResult ? 'Local template cancelled before native submission.'
              : 'Native root stop requested; descendant and physical tool stop could not be verified.' };
        }
      }
      activeRun.settling = true;
      runSettled = true;
      if (nativeTurn && !controller.signal.aborted
          && result.nativeSubmission?.state === 'yielded') {
        const summary = result.nativeContinuation?.status === 'cancelled'
          ? 'Native continuation was cancelled; descendant settlement requires reconciliation.'
          : 'Native root yielded; its correlated continuation requires reconciliation.';
        await repository.updateTask(taskId, {
          status: 'running', errorCode: 'native_continuation_unavailable',
          currentActivity: summary, resultSummary: summary,
        });
        await emit(taskId, 'task.reconciliation_required', summary, {
          runId: run.id, nativeSubmission: result.nativeSubmission,
          reason: result.continuationReason || 'continuation_unavailable',
        });
        return;
      }
      if (nativeTurn && !controller.signal.aborted
          && result.nativeSubmission?.state === 'submission_unknown') {
        const summary = result.code === 'native_timeout'
          ? 'Native response timed out. The outcome is unknown; reconcile the reserved run. This turn will not be replayed.'
          : 'Native submission outcome unknown; reconcile the reserved run. This turn will not be replayed.';
        await repository.finishRun(run.id, 'failed', summary, 'native_submission_unknown');
        await repository.updateTask(taskId, {
          status: 'running', errorCode: 'native_submission_unknown',
          currentActivity: summary, resultSummary: summary,
        });
        await emit(taskId, 'task.reconciliation_required', summary, {
          runId: run.id, nativeSubmission: result.nativeSubmission,
        });
        return;
      }
      if (result.cancellationState === 'unconfirmed') {
        const code = result.code || 'cancellation_unconfirmed';
        const summary = safeText(result.summary || 'Runtime stop could not be confirmed', 4000);
        await repository.finishRun(run.id, 'failed', summary, code);
        await repository.updateTask(taskId, {
          status: nativeTurn ? 'cancellation_requested' : 'failed',
          errorCode: code, cancellationState: 'unconfirmed',
          currentActivity: summary, resultSummary: summary,
        });
        await emit(taskId, nativeTurn ? 'task.cancellation_unconfirmed' : 'task.failed', summary, {
          runId: run.id, reason: code, cancellationState: 'unconfirmed',
          ...(result.cancellationEvidence ? { cancellationEvidence: result.cancellationEvidence } : {}),
          ...(result.timings ? { timings: result.timings } : {}),
        });
        return;
      }
      if (controller.signal.aborted || result.reason === 'client_gone') {
        await repository.finishRun(run.id, 'cancelled', null, 'cancelled');
        await repository.updateTask(taskId, {
          status: 'cancelled',
          cancellationState: result.cancellationState === 'lifecycle_confirmed' ? 'lifecycle_confirmed' : 'confirmed',
          currentActivity: templateResult ? 'Local greeting cancelled'
            : nativeTurn ? 'Native conversation stopped; physical effects unverified' : 'Cancelled',
        });
        await emit(taskId, 'task.cancelled', result.summary || 'Task cancellation confirmed', {
          runId: run.id,
          ...(result.cancellationEvidence ? { cancellationEvidence: result.cancellationEvidence } : {}),
        });
        return;
      }
      if (nativeTurn && result.ok && (!String(result.text || '').trim() && !result.replyMedia?.length
          || result.protocol !== 'openclaw-chat-v1' && isDeferredAcknowledgement(String(result.text || '')))) {
        result = { ...result, ok: false, code: 'native_invalid_root_response',
          summary: 'Native root returned no fulfilled result' };
      }
      if (result.ok === true && EXTENDED_READ_ANSWER_SOURCES.has(result.answerSource)
          && String(result.text || '').replace(/\r\n?/g, '\n').trim().length > MAX_EXTENDED_READ_RESULT_LENGTH) {
        const dutch = task.repository_context?.nativeAgent?.responseLanguage === 'nl';
        const daySummary = result.answerSource === 'day-summary-fast-path';
        result = { ...result, ok: false, code: 'read_result_too_large',
          summary: daySummary
            ? dutch
              ? 'Dagsamenvatting onvolledig: het resultaat overschrijdt de afleverlimiet.'
              : 'Day summary incomplete: the result exceeds the delivery limit.'
            : dutch
              ? 'Takenlijst onvolledig: het resultaat overschrijdt de afleverlimiet.'
              : 'To Do list incomplete: the result exceeds the delivery limit.' };
      }
      if (!result.ok) {
        const code = result.code || result.reason || 'runtime_error';
        const summary = String(
          result.summary || `Agent task failed during ${result.stage || 'runtime'} (${code}).`,
        ).replace(/\r\n?/g, '\n').trim().slice(0, 4000);
        await repository.finishRun(run.id, 'failed', summary, code);
        if (nativeTurn && result.protocol === 'openclaw-chat-v1'
            && result.nativeSubmission?.state === 'terminal') {
          await repository.updateTask(taskId, { status: 'failed', errorCode: code,
            currentActivity: 'Native conversation failed', resultSummary: summary });
          await emit(taskId, 'task.failed', summary, { runId: run.id, protocol: result.protocol,
            effectVerification: 'unavailable' });
          return;
        }
        if (nativeTurn && !(result.nativeSubmission?.state === 'not_submitted'
            && result.nativeSubmission.runId === task.repository_context.nativeAgent.runId)) {
          const observed = result.nativeSubmission?.state === 'terminal'
            && result.nativeSubmission.runId === task.repository_context.nativeAgent.runId;
          await repository.updateTask(taskId, {
            status: 'running',
            errorCode: observed ? 'native_root_failed_unreconciled' : 'native_submission_unknown',
            currentActivity: observed ? 'Native root failed; descendant state requires reconciliation'
              : 'Native root outcome unknown; reconciliation required',
            resultSummary: summary,
          });
          await emit(taskId, 'task.reconciliation_required', summary, {
            runId: run.id, rootTerminal: observed, rootOutcome: observed ? 'failed' : 'unknown',
            rootAnswer: summary, reason: code, childProjection: 'unavailable',
          });
          return;
        }
        await repository.updateTask(taskId, {
          status: 'failed',
          errorCode: code,
          currentActivity: safeText(summary, 500),
          resultSummary: summary,
          ...(templateResult && EXTENDED_READ_ANSWER_SOURCES.has(result.answerSource)
            ? { answerSource: result.answerSource } : {}),
        });
        await emit(taskId, 'task.failed', summary, {
          runId: run.id,
          reason: code,
          stage: result.stage || 'runtime',
          ...projectPreflightDiagnostic(result),
          ...(result.outcome ? { outcome: result.outcome } : {}),
          ...(result.timings ? { timings: result.timings } : {}),
        });
        return;
      }
      const execution = task.repository_context && task.repository_context.execution;
      if (!execution && result.receipt && result.receipt.handoffs && result.receipt.handoffs.length) {
        throw new Error('Uncontracted task returned handoffs');
      }
      if (execution && execution.requireReceipt === true) {
        if (requiresExecutionApproval(execution) && !(forgeWrite && run.forge_approval_id)
            && (!repository.hasApprovedApproval
              || !await repository.hasApprovedApproval(taskId))) {
          await repository.finishRun(run.id, 'failed', null, 'execution_missing_approval');
          await repository.updateTask(taskId, {
            status: 'failed',
            errorCode: 'execution_missing_approval',
            currentActivity: 'Runtime attempted an external effect without durable approval',
          });
          await emit(taskId, 'task.failed',
            'Runtime attempted an external effect without durable approval', {
              runId: run.id,
              operation: execution.operation,
            });
          return;
        }
        if (!result.receipt || result.receipt.valid !== true) {
          const reason = result.receipt && result.receipt.error || 'missing_execution_receipt';
          await repository.finishRun(run.id, 'failed', null, reason);
          await repository.updateTask(taskId, {
            status: 'failed',
            errorCode: reason,
            currentActivity: 'Runtime returned no valid execution receipt',
          });
          await emit(taskId, 'task.failed', 'Runtime returned no valid execution receipt', {
            runId: run.id,
            reason,
            operation: execution.operation,
          });
          return;
        }
        if (task.repository_context.handoffGrantId && result.receipt.changes.length) {
          throw handoffError('Read/preview specialist returned mutation claims');
        }
        if (execution.operation === 'task.route' && result.receipt.status === 'completed'
            && (!result.receipt.handoffs.length || result.receipt.changes.length)) {
          throw handoffError('Routing completion requires a bounded specialist handoff and no mutation claims');
        }
        if (execution.operation === 'turn.resolve'
            && (!['answer', 'handoff', 'blocked'].includes(result.receipt.resolution)
              || (Array.isArray(result.observedToolSources) && result.observedToolSources.length)
              || result.receipt.changes.length
              || (result.receipt.status === 'completed'
                && (result.receipt.resolution === 'blocked'
                  || (result.receipt.resolution === 'handoff') !== Boolean(result.receipt.handoffs.length)))
              || (result.receipt.resolution !== 'handoff' && result.receipt.handoffs.length)
              || (result.receipt.resolution === 'answer'
                && (result.receipt.status !== 'completed' || result.receipt.evidence.length
                  || result.receipt.validation.length || result.receipt.errors.length
                  || typeof result.receipt.summary !== 'string' || !result.receipt.summary.trim())))) {
          throw handoffError('Turn resolution must be a tool-free answer, a bounded handoff, or an explicit failure');
        }
        if (result.receipt.status !== 'completed') {
          const reason = result.receipt.status === 'needs_approval'
            ? 'runtime_requested_approval'
            : `execution_${result.receipt.status}`;
          await repository.finishRun(run.id, 'failed', result.receipt.summary, reason);
          await repository.updateTask(taskId, {
            status: 'failed',
            errorCode: reason,
            currentActivity: result.receipt.summary || 'Execution did not complete',
            resultSummary: result.receipt.summary || result.text || 'Execution did not complete',
          });
          await emit(taskId, 'task.failed', result.receipt.summary || 'Execution did not complete', {
            runId: run.id,
            reason,
            operation: execution.operation,
            errors: result.receipt.errors,
          });
          return;
        }
        if (requiresExecutionValidation(execution) && !result.receipt.validation.length) {
          await repository.finishRun(run.id, 'failed', result.receipt.summary, 'execution_unvalidated');
          await repository.updateTask(taskId, {
            status: 'failed',
            errorCode: 'execution_unvalidated',
            currentActivity: 'Execution completed without validation evidence',
          });
          await emit(taskId, 'task.failed', 'Execution completed without validation evidence', {
            runId: run.id,
            operation: execution.operation,
          });
          return;
        }
      }
      const forgeIssue = task.agent_id === 'forge' && task.repository_context?.forge
        && execution?.operation === 'github.write';
      const visibleResult = forgeIssue && String(result.text || '').trim();
      const resultSummary = String(visibleResult || result.receipt && result.receipt.summary || result.text || '')
        .replace(/\r\n?/g, '\n').trim();
      const summary = EXTENDED_READ_ANSWER_SOURCES.has(result.answerSource)
        ? resultSummary : resultSummary.slice(0, 4000);
      if (!summary && !result.replyMedia?.length) {
        await repository.finishRun(run.id, 'failed', null, 'empty_response');
        await repository.updateTask(taskId, {
          status: 'failed',
          errorCode: 'empty_response',
          currentActivity: 'Runtime returned no result',
        });
        await emit(taskId, 'task.failed', 'Runtime returned no result', {
          runId: run.id,
          reason: 'empty_response',
        });
        return;
      }
      if (isDeferredAcknowledgement(summary)) {
        await repository.finishRun(run.id, 'failed', null, 'non_result_acknowledgement');
        await repository.updateTask(taskId, {
          status: 'failed',
          errorCode: 'non_result_acknowledgement',
          currentActivity: 'Runtime returned an acknowledgement instead of a result',
        });
        await emit(taskId, 'task.failed', 'Runtime returned an acknowledgement instead of a result', {
          runId: run.id,
          reason: 'non_result_acknowledgement',
        });
        return;
      }
      if (nativeTurn && result.protocol === 'openclaw-chat-v1'
          && result.nativeOutcome?.evidenceSource === 'stock-requester-completion') {
        if (result.text !== finalAnswer(result.nativeOutcome.text) || typeof repository.settleNativeConversation !== 'function') {
          throw new Error('Stock native continuation evidence cannot be captured');
        }
        let settled;
        try {
          settled = await repository.settleNativeConversation(taskId,
            task.repository_context.nativeAgent.runId, result.nativeOutcome);
        } catch (error) {
          logger.error('[Agent Fabric] Stock native continuation capture failed:', error.message);
          return;
        }
        if (!settled) {
          logger.error('[Agent Fabric] Stock native continuation was not captured; task state changed');
          return;
        }
        if (typeof options.persistNativeAnswers === 'function') {
          try {
            await options.persistNativeAnswers(task.owner, task.repository_context.nativeAgent.conversationId);
          } catch (error) {
            logger.error('[Agent Fabric] Native conversation history persistence failed:', error.message);
          }
        }
        await emit(taskId, 'task.completed', 'Native reply received', {
          runId: run.id, protocol: result.protocol, outcome: 'reply',
          effectVerification: 'unavailable', childProjection: 'native-owned',
        });
        return;
      }
      if (result.receipt && result.receipt.handoffs.length) {
        const children = selectedHandoffs(task, result.receipt);
        await repository.delegateTask(task, run.id, summary, result.receipt, children);
        await emit(taskId, 'task.delegated', 'Waiting for specialist results', {
          childTaskIds: (await repository.listChildren(taskId)).map((child) => child.id),
        });
        for (const child of await repository.listChildren(taskId)) {
          const handoff = (await repository.listHandoffs(child.id))[0];
          await emit(child.id, 'task.handoff_received', handoff.safe_summary, {
            handoffId: handoff.id, parentTaskId: taskId,
            grantId: child.repository_context.handoffGrantId,
            fromAgentId: task.agent_id, toAgentId: child.agent_id,
            fromRuntimeId: task.runtime_id, toRuntimeId: child.runtime_id,
          });
          try {
            await dispatcher.enqueue(child.id);
            await emit(child.id, 'task.queued', 'Specialist task queued for dispatch');
          } catch (error) {
            await repository.updateTask(child.id, {
              status: 'failed', errorCode: 'dispatch_unavailable',
              currentActivity: 'Specialist task dispatcher unavailable',
              resultSummary: 'Specialist task dispatcher unavailable',
            });
            await emit(child.id, 'task.failed', 'Specialist task dispatcher unavailable');
            logger.error('[Agent Fabric] Specialist task dispatcher unavailable:', error.message);
          }
        }
        await reconcileHandoffs(taskId);
        return;
      }
      if (task.runtime_id === 'openclaw' && !templateResult
          && typeof repository.createArtifact === 'function') {
        try {
          const artifact = await repository.createArtifact({
            taskId,
            artifactType: 'openclaw-result',
            title: safeText(`${task.title} result`, 200),
            uri: null,
            metadata: {
              result: summary,
              runId: run.id,
              runtimeId: task.runtime_id,
              ...(result.replyMedia?.length ? { replyMedia: result.replyMedia } : {}),
              ...(result.receipt ? { executionReceipt: result.receipt } : {}),
            },
            sensitivity: task.sensitivity,
          });
          await emit(taskId, 'task.artifact_created', 'OpenClaw result artifact created', {
            artifactId: artifact.id,
            artifactType: artifact.artifact_type,
          });
        } catch (error) {
          runSettled = true;
          logger.error('[Agent Fabric] Result artifact persistence failed:', error.message);
          if (task.repository_context && task.repository_context.handoffGrantId) throw error;
        }
      }
      await repository.finishRun(run.id, 'completed', summary, null);
      if (templateResult) {
        await repository.updateTask(taskId, { status: 'completed', progress: 100,
          errorCode: null, currentActivity: 'Local template answer', resultSummary: summary,
          answerSource: result.answerSource });
        if (typeof options.persistNativeAnswers === 'function') {
          try {
            await options.persistNativeAnswers(task.owner, task.repository_context.nativeAgent.conversationId);
          } catch (error) {
            logger.error('[Agent Fabric] Template conversation history persistence failed:', error.message);
          }
        }
        await emit(taskId, 'task.completed', 'Local template answer', {
          runId: run.id, answerSource: result.answerSource,
        });
        return;
      }
      if (nativeTurn && result.protocol === 'openclaw-chat-v1') {
        await repository.updateTask(taskId, { status: 'completed', progress: 100,
          errorCode: null, currentActivity: 'Native reply received', resultSummary: summary,
          ...(result.replyMedia?.length ? { replyMedia: result.replyMedia } : {}) });
        if (typeof options.persistNativeAnswers === 'function') {
          try {
            await options.persistNativeAnswers(task.owner, task.repository_context.nativeAgent.conversationId);
          } catch (error) {
            logger.error('[Agent Fabric] Native conversation history persistence failed:', error.message);
          }
        }
        await emit(taskId, 'task.completed', 'Native reply received', {
          runId: run.id, protocol: result.protocol, outcome: 'reply',
          effectVerification: 'unavailable', childProjection: 'native-owned',
        });
        return;
      }
      if (nativeTurn) {
        await repository.updateTask(taskId, {
          status: 'running', errorCode: 'native_delegation_unreconciled',
          currentActivity: 'Native root answered; descendant state requires reconciliation',
          resultSummary: summary,
        });
        if (typeof options.persistNativeAnswers === 'function') {
          try {
            await options.persistNativeAnswers(task.owner, task.repository_context.nativeAgent.conversationId);
          } catch (error) {
            logger.error('[Agent Fabric] Native root history persistence failed:', error.message);
          }
        }
        await emit(taskId, 'task.reconciliation_required',
          'Native root answered; descendant state requires reconciliation', {
            runId: run.id, rootTerminal: true, rootAnswer: summary, childProjection: 'unavailable',
          });
        return;
      }
      await repository.updateTask(taskId, {
        status: 'completed',
        progress: 100,
        currentActivity: 'Completed',
        resultSummary: summary,
      });
      await emit(taskId, 'task.completed', 'Task completed', {
        runId: run.id,
        ...(result.outcome ? { outcome: result.outcome } : {}),
        ...(result.timings ? { timings: result.timings } : {}),
        ...(execution ? {
          operation: execution.operation,
          capability: execution.capability,
          validationCount: result.receipt ? result.receipt.validation.length : 0,
          handoffCount: result.receipt ? result.receipt.handoffs.length : 0,
        } : {}),
      });
    } catch (error) {
      if (measurement) {
        measurement.outcome = 'failed';
        if (measurement.adapterStartedAtMs !== null && measurement.returnedAtMs === null) {
          measurement.returnedAtMs = measurementTime(measurement);
        }
      }
      activeRun.settling = true;
      runSettled = true;
      const nativeUnknown = isNativeAgentTask(task);
      const code = forgeWrite ? 'forge_delivery_unknown' : nativeUnknown ? 'native_submission_unknown'
        : error.code === 'handoff_invalid' ? 'handoff_invalid' : 'runtime_exception';
      const summary = forgeWrite
        ? 'Issue creation outcome unknown. Check GitHub before taking further action; it will not be retried.'
        : nativeUnknown
        ? 'Native outcome unknown; reconcile the reserved run. This turn will not be replayed.'
        : code === 'handoff_invalid' ? safeText(error.message, 500) : 'Runtime failed';
      await repository.finishRun(run.id, 'failed', null, code);
      await repository.updateTask(taskId, {
        status: nativeUnknown ? 'running' : 'failed',
        errorCode: code,
        currentActivity: summary,
        resultSummary: summary,
      });
      await emit(taskId, nativeUnknown ? 'task.reconciliation_required' : 'task.failed',
        summary, { runId: run.id, reason: code });
      if (forgeWrite) logger.error('[Agent Fabric] Forge delivery failed; outcome unconfirmed.');
      else logger.error('[Agent Fabric] Runtime failure:', error.message);
    } finally {
      finishChatMeasurement(taskId, measurement?.outcome || 'failed');
      activeRuns.delete(taskId);
      if (task.parent_task_id) await reconcileHandoffs(task.parent_task_id);
    }
  }

  function selectedHandoffs(task, receipt) {
    if (task.parent_task_id || receipt.status !== 'completed'
        || receipt.handoffs.length > MAX_HANDOFF_CHILDREN) {
      throw handoffError('Handoff depth, fanout or receipt status is not allowed');
    }
    const execution = task.repository_context.execution;
    const allowed = handoffGrants(task);
    const persisted = execution.handoffGrants || [];
    const seen = new Set();
    const targets = new Set();
    return receipt.handoffs.map((selection) => {
      if (!selection || typeof selection !== 'object' || Array.isArray(selection)
          || Object.keys(selection).length !== 1 || typeof selection.grantId !== 'string'
          || seen.has(selection.grantId)) throw handoffError('Invalid or duplicate handoff selection');
      const grant = allowed.find((item) => item.id === selection.grantId
        && persisted.some((stored) => stableJson(stored) === stableJson(item)));
      if (!grant || targets.has(grant.agentId)) throw handoffError('Handoff grant is unavailable or target is duplicated');
      seen.add(grant.id);
      targets.add(grant.agentId);
      const adapter = adapters.get(grant.runtimeId);
      if (!adapter) throw handoffError('Handoff runtime is unavailable');
      const normalized = executionRequestForTask(grant.agentId, grant.runtimeId, grant.objective, grant);
      if (normalized.error) throw handoffError(normalized.error);
      return {
        owner: task.owner, title: safeText(`${grant.agentId}: ${task.title}`, 200),
        objective: grant.objective, runtimeId: grant.runtimeId, agentId: canonicalAgentId(grant.agentId),
        parentTaskId: task.id, correlationId: crypto.randomUUID(),
        capabilityProfiles: [...task.capability_profiles], sensitivity: task.sensitivity,
        repositoryContext: {
          execution: { ...normalized.execution, handoffGrants: [] },
          handoffGrantId: grant.id,
        },
      };
    });
  }

  async function reconcileHandoffs(taskId) {
    const settled = await repository.settleDelegation(taskId);
    if (!settled) return;
    await emit(taskId, `task.${settled.status}`, settled.current_activity, {
      childTaskIds: settled.children.map((child) => child.id),
    });
  }

  async function reconcileRestartedNativeTasks() {
    if (restartReconciliation) return restartReconciliation;
    restartReconciliation = (async () => {
      if (!repository.listRestartedNativeTasks || !repository.settleNativeOrphan
          || typeof dispatcher?.ownsTask !== 'function') {
        throw new Error('Restart reconciliation is unavailable');
      }
      const unresolved = [];
      let closed = 0;
      for (const candidate of await repository.listRestartedNativeTasks(processStartedAt)) {
        await withDispatchMutation(candidate.id, async () => {
          const task = await repository.getTask(candidate.id, null);
          if (!task || TERMINAL.has(task.status)) return;
          const startedAt = Date.parse(task.started_at);
          if (activeRuns.has(task.id) || await dispatcher.ownsTask(task.id)) {
            unresolved.push({ id: task.id, reason: 'application_worker_active' });
            return;
          }
          if (!Number.isFinite(startedAt)) {
            unresolved.push({ id: task.id, reason: 'native_linkage_unknown' });
            return;
          }
          if (startedAt >= Date.parse(processStartedAt)) {
            unresolved.push({ id: task.id, reason: 'native_linkage_unknown' });
            return;
          }
          const native = task.repository_context?.nativeAgent;
          const adapter = adapters.get(task.runtime_id);
          if (task.parent_task_id || !['running', 'cancellation_requested'].includes(task.status)
              || native?.transport !== 'openclaw-chat-v1'
              || typeof adapter?.reconcileNativeTurn !== 'function') {
            unresolved.push({ id: task.id, reason: 'native_linkage_unknown' });
            return;
          }
          let observation;
          try {
            observation = await adapter.reconcileNativeTurn(task, {}, { kind: 'orphan-observation' });
          } catch {
            unresolved.push({ id: task.id, reason: 'native_observation_unavailable' });
            return;
          }
          if (!observation?.ok || observation.orphanObservation?.status !== 'orphaned') {
            unresolved.push({ id: task.id, reason: 'native_linkage_unknown_or_active' });
            return;
          }
          if (activeRuns.has(task.id) || await dispatcher.ownsTask(task.id)) {
            unresolved.push({ id: task.id, reason: 'application_worker_active' });
            return;
          }
          const evidence = { ...observation.orphanObservation, applicationWorkerOwnership: 'unowned' };
          try {
            assertOrphanEvidence(task, evidence);
          } catch {
            unresolved.push({ id: task.id, reason: 'native_evidence_invalid' });
            return;
          }
          const settled = await repository.settleNativeOrphan(task, evidence, 'orphaned-after-restart');
          if (!settled) {
            unresolved.push({ id: task.id, reason: 'task_changed_or_linkage_unknown' });
            return;
          }
          closed++;
          const safe = value => /^[a-z0-9_-]{1,80}$/i.test(value || '') ? value : 'unknown';
          const age = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
          logger.info(`[Agent Fabric] closed id=${task.id} agent=${safe(task.agent_id)} origin=${safe(native.envelope?.experience)} age_seconds=${age}`);
        });
      }
      return { closed, unresolved };
    })().finally(() => { restartReconciliation = null; });
    return restartReconciliation;
  }

  async function recoverStaleTasks() {
    if (repository.listRestartedNativeTasks && typeof dispatcher?.ownsTask === 'function') {
      await reconcileRestartedNativeTasks();
    }
    if (repository.listUnclaimedDispatchTasks && dispatcher) {
      let afterId = null;
      for (;;) {
        const tasks = await repository.listUnclaimedDispatchTasks(afterId);
        for (const task of tasks) {
          await withDispatchMutation(task.id, async () => {
            if (!activeRuns.has(task.id) && await repository.isQueuedUnclaimed(task.id)) {
              try {
                await dispatcher.enqueue(task.id);
                await markNativeLocalQueueWait(task.id);
              } catch (error) {
                if (error?.code !== 'native_model_queue_full') throw error;
                const failed = await failQueuedNativeLocalTask(task.id, task.owner);
                if (failed) {
                  await emit(task.id, 'task.failed', 'Local model queue is full', {
                    reason: 'native_model_queue_full',
                  });
                }
              }
            }
          });
        }
        if (tasks.length < 100) break;
        afterId = tasks.at(-1).id;
      }
    }
    if (repository.recoverNativeTasks) {
      for (const task of await repository.recoverNativeTasks([...activeRuns.keys()])) {
        await emit(task.id, 'task.reconciliation_required',
          'Native outcome unknown; reconcile the reserved run before retrying. No turn was replayed.');
      }
    }
    if (repository.listNativeOrphanCandidates) {
      for (const task of await repository.listNativeOrphanCandidates([...activeRuns.keys()])) {
        await reconcileTask(task.id, null);
      }
    }
    const recovered = await repository.recoverStaleTasks([...activeRuns.keys()]);
    const parents = new Set();
    for (const event of recovered) {
      events.emit(event.task_id, event);
      events.emit('*', event);
      const task = await repository.getTask(event.task_id, null);
      if (task.parent_task_id) parents.add(task.parent_task_id);
    }
    for (const parentId of parents) await reconcileHandoffs(parentId);
    return recovered;
  }

  async function recoverHandoffs() {
    let afterId = null;
    for (;;) {
      const parents = await repository.listDelegations(afterId);
      for (const parent of parents) {
        if (parent.status === 'cancellation_requested') {
          for (const child of await repository.listChildren(parent.id)) {
            if (!TERMINAL.has(child.status)) await cancelTask(child.id, parent.owner);
          }
        } else {
          for (const child of await repository.listChildren(parent.id)) {
            if (child.status === 'queued') await dispatcher.enqueue(child.id);
          }
        }
        await reconcileHandoffs(parent.id);
      }
      if (parents.length < 200) return;
      afterId = parents.at(-1).id;
    }
  }

  async function cancelTask(taskId, actor) {
    const task = await repository.getTask(taskId, actor);
    if (!task) return { ok: false, status: 404, error: 'Task not found' };
    if (TERMINAL.has(task.status)) return { ok: false, status: 409, error: 'Task has already finished' };
    if (canonicalAgentId(task.agent_id) === 'forge'
        && task.repository_context?.execution?.operation === 'github.write') {
      return { ok: false, status: 409,
        error: 'Confirmed Forge delivery cannot be cancelled; check its result before further action.' };
    }
    const active = activeRuns.get(taskId);
    if (active && active.settling) {
      return { ok: false, status: 409, error: 'Task result is already being finalized' };
    }
    const requested = await repository.updateTask(taskId, {
      status: 'cancellation_requested',
      cancellationState: 'requested',
      currentActivity: 'Cancellation requested',
    });
    if (requested === null) return { ok: false, status: 409, error: 'Task has already finished' };
    await emit(taskId, 'task.cancellation_requested', 'Cancellation requested');
    const children = await repository.listChildren(taskId);
    for (const child of children) {
      if (!TERMINAL.has(child.status)) await cancelTask(child.id, actor);
    }
    const current = await repository.getTask(taskId, actor);
    if (current && TERMINAL.has(current.status)) return { ok: true, task: current };
    if (active) {
      active.controller.abort();
      if (isNativeAgentTask(task) && task.repository_context.nativeAgent.transport !== 'openclaw-chat-v1') {
        const adapter = adapters.get(task.runtime_id);
        if (typeof adapter?.reconcileNativeTurn === 'function') {
          const result = await adapter.reconcileNativeTurn(task, {}, { kind: 'cancel' });
          const diagnostic = cancellationDiagnostic(result);
          await emit(taskId, 'task.cancellation_unconfirmed', 'Exact native run stops require reconciliation', {
            nativeCancellation: result?.cancellation || { status: 'unavailable', physicalQuiescence: false },
            cancellationDiagnostic: diagnostic,
          });
        }
      }
      return { ok: true, task: await repository.getTask(taskId, actor) };
    }
    if (isNativeAgentTask(task) && !await repository.isQueuedUnclaimed(taskId)) {
      const adapter = adapters.get(task.runtime_id);
      const result = typeof adapter?.reconcileNativeTurn === 'function'
        ? await adapter.reconcileNativeTurn(task, {}, { kind: 'cancel' }) : null;
      const diagnostic = cancellationDiagnostic(result);
      const updated = await repository.updateTask(taskId, {
        status: 'cancellation_requested', cancellationState: 'unconfirmed',
        currentActivity: `[${diagnostic.code}] ${diagnostic.summary}`,
      });
      if (updated !== null) await emit(taskId, 'task.cancellation_unconfirmed', 'Native session cancellation requires reconciliation', {
        nativeCancellation: result?.cancellation || { status: 'unavailable', physicalQuiescence: false },
        cancellationDiagnostic: diagnostic,
      });
      return { ok: true, task: await repository.getTask(taskId, actor) };
    }
    let removed = false;
    try {
      removed = dispatcher ? await dispatcher.cancel(taskId) : false;
    } catch (error) {
      logger.error('[Agent Fabric] Dispatch cancellation unavailable:', error.message);
      return {
        ok: false, status: 503, error: 'Dispatch cancellation is unavailable; cancellation remains requested',
        task: await repository.getTask(taskId, actor),
      };
    }
    const latestChildren = children.length ? await repository.listChildren(taskId) : [];
    if (latestChildren.length && task.repository_context && task.repository_context.handoffOutcome) {
      await reconcileHandoffs(taskId);
      return { ok: true, task: await repository.getTask(taskId, actor) };
    }
    if ((!children.length && removed) || latestChildren.length
        && latestChildren.every((child) => TERMINAL.has(child.status))) {
      const confirmed = await repository.confirmCancellation(taskId, 'Cancelled before dispatch');
      if (confirmed) await emit(taskId, 'task.cancelled', 'Task cancelled before dispatch');
      if (task.parent_task_id) await reconcileHandoffs(task.parent_task_id);
    }
    return { ok: true, task: await repository.getTask(taskId, actor) };
  }

  async function forceReleaseNativeCancellation(taskId, actor) {
    const task = await repository.getTask(taskId, actor);
    if (!task) return { ok: false, status: 404, error: 'Task not found' };
    if (!isNativeAgentTask(task) || task.parent_task_id
        || task.status !== 'cancellation_requested' || task.cancellation_state !== 'unconfirmed') {
      return { ok: false, status: 409,
        error: 'Only an unconfirmed native conversation cancellation can be force-released' };
    }
    if (typeof repository.forceReleaseNativeCancellation !== 'function') {
      return { ok: false, status: 503, error: 'Native cancellation force-release is unavailable' };
    }
    const active = activeRuns.get(taskId);
    if (active?.settling) {
      return { ok: false, status: 409, error: 'Task result is already being finalized' };
    }
    const released = await repository.forceReleaseNativeCancellation(taskId, actor);
    if (!released) {
      return { ok: false, status: 409,
        error: 'Task changed before it could be force-released; refresh its status before retrying' };
    }
    if (active) active.forceReleased = true;
    await emit(taskId, 'task.failed', released.current_activity, {
      reason: 'native_cancellation_force_released',
      nativeRunMayContinue: true,
    });
    return { ok: true, task: released };
  }

  async function decideApproval(taskId, approvalId, decision, actor, binding = {}) {
    const task = await repository.getTask(taskId, actor);
    if (!task) return { ok: false, status: 404, error: 'Task not found' };
    if (isNativeAgentTask(task)) {
      const native = task.repository_context.nativeAgent;
      const currentConversation = native.transport === 'openclaw-chat-v1'
        && await repository.isLatestNativeConversationTask?.(taskId, task.owner, native.sessionKey);
      if (TERMINAL.has(task.status) && !currentConversation || task.status === 'queued') {
        return { ok: false, status: 409, error: 'Native task is not active' };
      }

      const approval = await repository.getApproval(taskId, approvalId);
      const approvalOwner = approval?.metadata?.nativeApproval;
      if (!approvalOwner || binding.actionId !== approvalId || approvalOwner.sessionKey !== native.sessionKey) {
        return { ok: false, status: 409, error: 'Native approval identity mapping is unavailable' };
      }
      const adapter = adapters.get(task.runtime_id);
      const result = typeof adapter?.reconcileNativeTurn === 'function'
        ? await adapter.reconcileNativeTurn(task, {}, { kind: 'resolve', binding: {
          id: approval.source_id, sourceSessionKey: approvalOwner.sourceSessionKey, kind: approval.source_kind,
        }, decision: decision === 'approved' ? 'allow-once' : 'deny' }) : null;
      if (result?.reason === 'native_decision_unconfirmed') {
        return { ok: false, status: 409, code: 'native_decision_unconfirmed',
          error: 'The native runtime did not confirm this decision; check the approval state before retrying' };
      }
      if (result?.ok !== true) return { ok: false, status: 409, error: 'Native approval is unavailable or no longer pending' };
      await repository.resolveApprovalBySource(taskId, approval.source_kind, approval.source_id,
        decision === 'approved' ? 'approved' : 'rejected', actor);
      await emit(taskId, 'task.progress', 'Decision submitted to the native approval owner; effect outcome is not implied');
      return { ok: true, decisionSubmitted: true };
    }
    const pending = repository.getApproval
      ? await repository.getApproval(taskId, approvalId)
      : null;
    if (!pending) return { ok: false, status: 404, error: 'Approval request not found' };
    if (pending.status !== 'pending') {
      return {
        ok: false,
        status: 409,
        error: pending.status === 'resolving'
          ? 'Approval decision is already in progress'
          : `Approval request is already ${pending.status}`,
      };
    }
    if (pending.expires_at && new Date(pending.expires_at).getTime() <= Date.now()) {
      if (repository.expireApproval) await repository.expireApproval(taskId, approvalId);
      return { ok: false, status: 409, error: 'Approval request has expired' };
    }
    if (binding.actionId !== approvalId
        || Number(binding.revision) !== Number(pending.revision)
        || binding.fingerprint !== pending.action_fingerprint) {
      return { ok: false, status: 409, error: 'Approval action binding does not match' };
    }
    const active = activeRuns.get(taskId);
    if (pending && pending.source_kind) {
      if (!active || typeof active.approvalResolver !== 'function') {
        return { ok: false, status: 409, error: 'Runtime approval is no longer active' };
      }
      const claimed = repository.claimApproval
        ? await repository.claimApproval(
          taskId,
          approvalId,
          Number(binding.revision),
          binding.fingerprint,
        )
        : null;
      if (!claimed) {
        const current = await repository.getApproval(taskId, approvalId);
        return {
          ok: false,
          status: 409,
          error: current && current.status !== 'pending'
            ? `Approval request is already ${current.status}`
            : 'Approval action binding does not match',
        };
      }
      try {
        await active.approvalResolver(claimed, decision);
      } catch (error) {
        if (repository.releaseApproval) await repository.releaseApproval(taskId, approvalId);
        logger.error('[Agent Fabric] Runtime approval resolution failed:', error.message);
        return { ok: false, status: 502, error: 'Runtime approval could not be resolved' };
      }
      if (decision !== 'approved') active.controller.abort();
      const completed = repository.completeApproval
        ? await repository.completeApproval(taskId, approvalId, decision, actor)
        : null;
      const current = completed || await repository.getApproval(taskId, approvalId);
      const equivalent = current && (
        current.status === decision
        || (decision === 'cancelled' && current.status === 'rejected')
      );
      if (!equivalent) {
        return { ok: false, status: 409, error: 'Approval state changed while resolving' };
      }
      if (repository.hasPendingApprovals && !await repository.hasPendingApprovals(taskId)) {
        await repository.updateTask(taskId, {
          status: decision === 'approved' ? 'running' : 'cancelled',
          currentActivity: decision === 'approved' ? 'Runtime resumed' : 'Action cancelled',
          ...(decision === 'approved' ? {} : { cancellationState: 'confirmed' }),
        });
      }
      await emit(taskId, decision === 'approved' ? 'task.approved' : 'task.rejected',
        decision === 'approved' ? 'Approval granted' : 'Approval denied with no effect',
        { approvalId, actionId: approvalId, decision });
      return { ok: true, approval: current };
    }
    return { ok: false, status: 409, error: 'Approval has no trusted runtime source' };
  }

  async function answerNativeQuestion(taskId, actor, question) {
    const task = await repository.getTask(taskId, actor);
    if (!task) return { ok: false, status: 404, error: 'Task not found' };
    const native = task.repository_context?.nativeAgent;
    if (!isNativeAgentTask(task) || native?.transport !== 'openclaw-chat-v1'
        || (native.agentId || 'frost') !== 'frost' || task.status !== 'running'
        || !await repository.isLatestNativeConversationTask?.(taskId, actor, native.sessionKey)) {
      return { ok: false, status: 409, error: 'The Frost question is not in the current active turn' };
    }
    const adapter = adapters.get(task.runtime_id);
    if (typeof adapter?.reconcileNativeTurn !== 'function') {
      return { ok: false, status: 503, error: 'Native question handling is unavailable' };
    }
    const result = await adapter.reconcileNativeTurn(task, {}, { kind: 'question-answer', question });
    if (result?.ok !== true || result.questionSubmitted !== true) {
      return { ok: false, status: 409, code: 'native_question_unconfirmed',
        error: 'The answer was not confirmed. Check the pending question before taking further action.' };
    }
    return { ok: true, questionSubmitted: true };
  }

  async function messageTask(taskId, message, actor, messageId) {
    const task = await repository.getTask(taskId, actor);
    if (!task) return { ok: false, status: 404, error: 'Task not found' };
    const adapter = adapters.get(task.runtime_id);
    if (!adapter || !adapter.capabilities.supportsConversation) {
      return { ok: false, status: 409, error: 'Runtime does not support task messages' };
    }
    const text = typeof message === 'string' ? message.trim() : '';
    if (!text || typeof message !== 'string' || message.length > 2000 || !UUID_RE.test(messageId || '')) {
      return { ok: false, status: 400, error: 'A message of at most 2,000 characters and a unique messageId are required' };
    }
    if (!isNativeAgentTask(task)) {
      return { ok: false, status: 409, error: 'Only an active native task can be steered; no new turn was started' };
    }
    const fingerprint = actionFingerprint({ taskId, messageId, message: text,
      runId: task.repository_context.nativeAgent.runId });
    const claim = await repository.claimTaskMessage(taskId, actor, messageId, fingerprint);
    if (!claim) return { ok: false, status: 409, error: 'The task changed before steering admission' };
    if (claim.fingerprint !== fingerprint) {
      return { ok: false, status: 409, error: 'Message ID is already bound to another steering request' };
    }
    if (!claim.created) return claim.result || { ok: false, status: 409, code: 'native_steering_unconfirmed',
      error: 'The earlier steering request has no confirmed receipt. Inspect the native task; it was not replayed.' };
    const result = await adapter.sendMessage(task, text, messageId);
    const response = result.ok
      ? { ok: true, steering: result.steering }
      : { ok: false, status: result.code === 'native_steering_unavailable' ? 501 : 409,
        code: result.code || 'native_steering_unconfirmed',
        error: result.summary || 'Native steering was not confirmed; no new turn was started',
        ...(result.steering ? { steering: result.steering } : {}) };
    await repository.finishTaskMessage(taskId, messageId, fingerprint, response);
    await emit(taskId, response.ok ? 'task.steering_accepted' : 'task.steering_unconfirmed',
      response.ok ? 'Steering input accepted by the active native run; processing is not yet confirmed'
        : response.error, { messageId, ...(result.steering ? { steering: result.steering } : {}) });
    return response;
  }

  const nativeReconciliations = new Map();
  async function readExecutionTrace(taskId, actor) {
    const task = await repository.getTask(taskId, actor);
    if (!task) return { ok: false, status: 404, error: 'Task not found' };
    const native = task.repository_context?.nativeAgent;
    if (!isNativeAgentTask(task) || task.runtime_id !== 'openclaw' || native.transport !== 'openclaw-chat-v1'
        || !UUID_RE.test(native.runId || '') || !validNativeBinding(native)) {
      return { ok: false, status: 409, error: 'Recorded OpenClaw operations are unavailable for this task' };
    }
    const adapter = adapters.get(task.runtime_id);
    if (typeof adapter?.reconcileNativeTurn !== 'function') {
      return { ok: false, status: 503, error: 'Native runtime connection is unavailable' };
    }
    const result = await adapter.reconcileNativeTurn(task, {}, { kind: 'trace' });
    return result?.ok && result.executionTrace ? { ok: true, trace: result.executionTrace }
      : { ok: false, status: 503, error: result?.summary || 'Native execution history could not be read' };
  }
  async function readTask(taskId, actor) {
    const task = await reconcileTask(taskId, actor);
    if (!isNativeAgentTask(task) || task.repository_context.nativeAgent.transport !== 'openclaw-chat-v1') return task;
    const snapshot = await repository.readNativeContinuity?.(taskId, actor);
    return { ...task, continuity: nativeTaskContinuity(task, snapshot) };
  }

  async function reconcileTask(taskId, actor) {
    const task = await repository.getTask(taskId, actor);
    if (!isNativeAgentTask(task) || task.status === 'queued') return task;
    if (task.status === 'completed'
        && TEMPLATE_SOURCES.has(task.repository_context.answerSource)) return task;
    if (task.status === 'failed'
        && EXTENDED_READ_ANSWER_SOURCES.has(task.repository_context.answerSource)) return task;
    if (task.cancellation_state === 'orphaned') return task;
    if (TERMINAL.has(task.status) && (task.repository_context.nativeAgent.transport !== 'openclaw-chat-v1'
        || !await repository.isLatestNativeConversationTask?.(taskId, task.owner,
          task.repository_context.nativeAgent.sessionKey))) return task;
    const adapter = adapters.get(task.runtime_id);
    if (typeof adapter?.reconcileNativeTurn !== 'function') return {
      ...task, native_projection: { status: 'unavailable', reason: 'adapter_unavailable' },
    };
    let pendingRead = nativeReconciliations.get(taskId);
    if (!pendingRead) {
      pendingRead = (async () => {
        const native = task.repository_context.nativeAgent;
        const stored = await repository.readNativeScopeEvidence?.(taskId, task.owner);
        if (!Object.hasOwn(native, 'capabilityScope')) {
          if (stored?.metadata?.nativeScopeEvidence) return { ok: false,
            reason: 'native_scope_recovery_unavailable', summary: 'Persisted scoped request lost its scope presence' };
          return adapter.reconcileNativeTurn(task);
        }
        let nativeScopeEvidence;
        try {
          if (!stored || stored.metadata?.runId !== stored.run_id
              || stored.metadata?.nativeSubmission?.runId !== native.runId
              || stored.metadata.nativeSubmission.state !== 'terminal') {
            throw new Error('Native scoped terminal run evidence is unavailable');
          }
          nativeScopeEvidence = validateCapabilityScopeEvidence(stored.metadata.nativeScopeEvidence, {
            runId: native.runId, sessionKey: native.sessionKey, scope: native.capabilityScope,
          });
        } catch (error) {
          return { ok: false, reason: 'native_scope_recovery_unavailable', summary: error.message };
        }
        const result = await adapter.reconcileNativeTurn(task, { nativeScopeEvidence });
        if (result?.nativeProjection && JSON.stringify(result.nativeProjection.nativeScopeEvidence)
            !== JSON.stringify(nativeScopeEvidence)) {
          return { ok: false, reason: 'native_scope_recovery_unavailable',
            summary: 'Native projection did not retain its exact scoped admission evidence' };
        }
        return result;
      })().finally(() => nativeReconciliations.delete(taskId));
      nativeReconciliations.set(taskId, pendingRead);
    }
    const result = await pendingRead;
    const projection = result?.nativeProjection;
    let currentTask = task;
    if (task.repository_context.nativeAgent.transport === 'openclaw-chat-v1'
        && ['running', 'cancellation_requested'].includes(task.status)
        && !activeRuns.has(taskId) && projection?.turn?.status === 'unknown'
        && ['native_continuation_unavailable', 'native_submission_unknown', 'cancellation_unconfirmed']
          .includes(task.error_code)
        && typeof dispatcher?.ownsTask === 'function' && !await dispatcher.ownsTask(taskId)
        && repository.settleNativeOrphan) {
      const observed = await adapter.reconcileNativeTurn(task, {}, { kind: 'orphan-observation' });
      if (observed?.ok && observed.orphanObservation?.status === 'orphaned' && !activeRuns.has(taskId)
          && !await dispatcher.ownsTask(taskId)) {
        observed.orphanObservation.applicationWorkerOwnership = 'unowned';
        assertOrphanEvidence(task, observed.orphanObservation);
        const settled = await repository.settleNativeOrphan(task, observed.orphanObservation);
        if (settled) return settled;
      }
    }
    if (projection?.protocol === 'openclaw-chat-v1' && !activeRuns.has(taskId)
        && ['running', 'cancellation_requested'].includes(task.status)
        && ['reply_observed', 'continuation_observed', 'failed', 'aborted'].includes(projection.turn?.status)
        && repository.settleNativeConversation) {
      const settled = await repository.settleNativeConversation(taskId,
        task.repository_context.nativeAgent.runId, projection.turn);
      if (settled) {
        currentTask = settled;
        if (settled.status === 'completed' && typeof options.persistNativeAnswers === 'function') {
          try {
            await options.persistNativeAnswers(task.owner, task.repository_context.nativeAgent.conversationId);
          } catch (error) {
            logger.error('[Agent Fabric] Recovered native reply persistence failed:', error.message);
          }
        }
        await emit(taskId, `task.${settled.status}`, settled.current_activity, {
          protocol: projection.protocol, outcome: 'reply', effectVerification: 'unavailable',
          childProjection: 'native-owned', physicalQuiescence: false,
        });
      } else currentTask = await repository.getTask(taskId, actor);
    }
    if (task.status === 'cancellation_requested' && !activeRuns.has(taskId)
        && projection?.cancellation?.status === 'terminal'
        && projection.cancellation.evidenceSource === 'durable-native-continuation'
        && projection.cancellation.runId === task.repository_context.nativeAgent.runId
        && projection.cancellation.continuation?.status === 'cancelled'
        && projection.cancellation.continuation.originalRunId === task.repository_context.nativeAgent.runId
        && projection.cancellation.sessionKey === task.repository_context.nativeAgent.sessionKey
        && projection.cancellation.sessionId === projection.graph?.nodes?.[0]?.sessionId
        && projection.cancellation.lifecycleRevision === projection.graph.nodes[0].lifecycleRevision
        && projection.graph.status === 'available' && projection.graph.complete === true
        && projection.graph.activeCount === 0 && projection.graph.unknownCount === 0
        && projection.approvals?.status === 'available' && projection.approvals.complete === true
        && projection.approvals.items.length === 0
        && ['settled', 'failed'].includes(projection.turn?.status)
        && repository.settleNativeContinuation) {
      const settled = await repository.settleNativeContinuation(taskId,
        task.repository_context.nativeAgent.runId, 'cancelled', null,
        projection.cancellation.continuation, true);
      if (settled) {
        currentTask = settled;
        await emit(taskId, 'task.cancelled', settled.current_activity, {
          nativeCancellation: projection.cancellation, nativeTurn: projection.turn,
          cancellationState: 'lifecycle_confirmed', physicalQuiescence: false,
        });
      } else currentTask = await repository.getTask(taskId, actor);
    }
    if (task.error_code === 'native_continuation_unavailable' && !activeRuns.has(taskId)
        && projection?.graph?.status === 'available' && projection.graph.complete === true
        && projection.graph.activeCount === 0 && projection.graph.unknownCount === 0
        && projection.approvals?.status === 'available' && projection.approvals.complete === true
        && projection.approvals.items.length === 0
        && ['settled', 'failed'].includes(projection.turn?.status)
        && ['visible', 'failure', 'cancelled'].includes(projection.continuation?.status)
        && repository.settleNativeContinuation) {
      const continuation = projection.continuation;
      const failed = projection.turn.status === 'failed' || continuation.status === 'failure';
      const status = failed ? 'failed' : continuation.status === 'cancelled' ? 'cancelled' : 'completed';
      const answer = status === 'completed' ? continuation.terminalReply?.text : null;
      if (status !== 'completed' || typeof answer === 'string' && answer.trim()
          && !isDeferredAcknowledgement(answer)) {
        const settled = await repository.settleNativeContinuation(taskId,
          task.repository_context.nativeAgent.runId, status, answer, continuation);
        if (settled) {
          currentTask = settled;
          if (status === 'completed' && typeof options.persistNativeAnswers === 'function') {
            try {
              await options.persistNativeAnswers(task.owner, task.repository_context.nativeAgent.conversationId);
            } catch (error) {
              logger.error('[Agent Fabric] Native continuation history persistence failed:', error.message);
            }
          }
          await emit(taskId, `task.${status}`, settled.current_activity, {
            nativeTurn: projection.turn,
            continuationRunId: continuation.continuationRunId,
            physicalQuiescence: false,
          });
        } else currentTask = await repository.getTask(taskId, actor);
      }
    }
    if (task.status === 'cancellation_requested'
        && projection?.cancellation?.reason === 'root_outcome_not_retained'
        && repository.readNativeCancellationEvidence) {
      const evidence = await repository.readNativeCancellationEvidence(taskId, task.owner);
      const metadata = evidence?.metadata;
      const native = task.repository_context.nativeAgent;
      const binding = projection.cancellation.binding;
      const outcome = rpcCancellationOutcome(metadata?.cancellationOutcome, native.runId);
      if (outcome && metadata.runId === evidence.run_id
          && metadata.nativeSubmission?.state === 'terminal' && metadata.nativeSubmission.runId === native.runId
          && binding?.sessionKey === native.sessionKey
          && metadata.cancellationBinding?.sessionId === binding.sessionId
          && metadata.cancellationBinding?.sessionKey === binding.sessionKey
          && metadata.cancellationBinding?.agentId === binding.agentId
          && metadata.cancellationBinding?.lifecycleRevision === binding.lifecycleRevision) {
        projection.cancellation = { status: 'terminal', ...binding, outcome,
          evidenceSource: 'persisted-native-event', eventId: evidence.id, physicalQuiescence: false };
      }
    }
    if (task.status === 'cancellation_requested' && !activeRuns.has(taskId)
        && projection?.cancellation?.status === 'terminal'
        && rpcCancellationOutcome(projection.cancellation.outcome, task.repository_context.nativeAgent.runId)
        && projection.cancellation.sessionKey === task.repository_context.nativeAgent.sessionKey
        && projection.cancellation.sessionId === projection.graph?.nodes?.[0]?.sessionId
        && projection.graph?.status === 'available' && projection.graph.complete === true
        && projection.graph.activeCount === 0 && projection.graph.unknownCount === 0
        && projection.approvals?.status === 'available' && projection.approvals.complete === true
        && projection.approvals.items.length === 0
        && ['settled', 'failed'].includes(projection.turn?.status)
        && repository.settleNativeCancellation) {
      const settled = await repository.settleNativeCancellation(taskId, task.repository_context.nativeAgent.runId);
      if (settled) {
        currentTask = settled;
        await emit(taskId, 'task.cancelled', settled.current_activity, {
          nativeCancellation: projection.cancellation, nativeTurn: projection.turn,
          cancellationState: 'lifecycle_confirmed', physicalQuiescence: false,
        });
      } else currentTask = await repository.getTask(taskId, actor);
    }
    if (['native_delegation_unreconciled', 'native_root_failed_unreconciled'].includes(task.error_code)
        && projection?.approvals.status === 'available' && !projection.approvals.items.length
        && ['settled', 'failed'].includes(projection.turn?.status) && repository.settleNativeTask) {
      const settled = await repository.settleNativeTask(taskId,
        task.repository_context.nativeAgent.runId, projection.turn.status === 'failed'
          || task.error_code === 'native_root_failed_unreconciled', projection.nativeScopeEvidence);
      if (settled) {
        currentTask = settled;
        await emit(taskId, settled.status === 'completed' ? 'task.completed' : 'task.failed',
          settled.current_activity, { nativeTurn: projection.turn });
      } else {
        currentTask = await repository.getTask(taskId, actor);
      }
    }
    const envelopes = [];
    if (projection?.approvals.status === 'available') {
      for (const item of projection.approvals.items) {
        if (item.expiresAtMs <= Date.now()) continue;
        const approval = await repository.upsertApproval(taskId, {
          sourceKind: item.kind, sourceId: item.id, actionType: `openclaw.${item.kind}`,
          safeSummary: item.title, status: 'pending', actionFingerprint: null,
          expiresAtMs: item.expiresAtMs,
          metadata: {
            nativeApproval: { sessionKey: task.repository_context.nativeAgent.sessionKey,
              sourceSessionKey: item.sourceSessionKey },
            owner: { agent: item.agentId, runtime: 'openclaw', tool: item.toolName },
            summary: item.title, preview: { description: item.description, detail: item.detail,
              pluginId: item.pluginId, nativeScope: item.scope, severity: item.severity },
            scope: 'Native session approval; exact turn attribution is unavailable',
            actions: item.allowedDecisions.includes('allow-once') ? ['approve', 'deny'] : ['deny'],
          },
        });
        envelopes.push({ ...publicApprovalEnvelope({ ...approval, status: 'pending' }), nativeOwner: true });
      }
    }
    return {
      ...currentTask,
      native_projection: projection || { status: 'unavailable', reason: 'request_failed' },
      native_pending_approvals: envelopes,
      pending_approval_count: projection?.approvals.status === 'available' ? envelopes.length : null,
    };
  }

  return {
    TASK_STATUSES,
    events,
    setDispatcher,
    emit,
    createTask,
    decideForgeDraft,
    executeTask,
    reconcileHandoffs,
    recoverHandoffs,
    recoverStaleTasks,
    reconcileRestartedNativeTasks,
    canDispatchTask: (taskId) => repository.isQueuedUnclaimed(taskId),
    nativeForegroundQueueKey: async (taskId) => nativeLocalModelForTask(
      await repository.getTask(taskId, null), options.resolveQuickModel, options.resolveLocalModel),
    isNativeForegroundModelAvailable: async (taskId, queuedModel) => {
      const task = await repository.getTask(taskId, null);
      if (task?.repository_context?.nativeAgent?.modelChoice === 'pending') return false;
      const model = await localNativeModel(queuedModel, options.resolveLocalModel)
        || await nativeLocalModelForTask(task, options.resolveQuickModel, options.resolveLocalModel);
      if (!model || typeof options.validateModel !== 'function') return true;
      const result = await options.validateModel(model, task.agent_id || 'frost');
      return result?.ok === true;
    },
    isNativeForegroundTask: async (taskId) => {
      const task = await repository.getTask(taskId, null);
      return isNativeAgentTask(task) && task.repository_context.nativeAgent.executionMode !== 'background';
    },
    routeQueuedNativeTaskModel,
    cancelTask,
    forceReleaseNativeCancellation,
    decideApproval,
    answerNativeQuestion,
    messageTask,
    readTask,
    readExecutionTrace,
  };
}

module.exports = { TASK_STATUSES, createAgentFabric };
