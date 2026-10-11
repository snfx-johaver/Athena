'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const { normalizeProfileIds } = require('./capabilityProfiles');
const { executionRequestForTask } = require('./agentExecutionContracts');
const { publicApprovalEnvelope } = require('./approvalContracts');
const { boundedExecutionForTask } = require('./agentTaskPolicy');
const {
  detectAgentResponsibilityRequest,
  responsibilitySummary,
} = require('./agentResponsibilityProjection');

const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const TASK_STATUSES = new Set([
  'queued', 'running', 'delegated', 'waiting_for_approval',
  'cancellation_requested', 'cancelled', 'completed', 'failed',
]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AGENT_ID_RE = /^[a-z0-9_-]{1,80}$/i;

function safeText(value, max) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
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
  const events = new EventEmitter();
  events.setMaxListeners(100);
  const activeRuns = new Map();
  let dispatcher = null;

  function setDispatcher(value) {
    dispatcher = value;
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
    return event;
  }

  async function createTask(input, actor) {
    const runtimeId = safeText(input.runtimeId || 'openclaw', 40).toLowerCase();
    const adapter = adapters.get(runtimeId);
    if (!adapter) return { ok: false, status: 400, error: 'Unknown agent runtime' };
    const objective = safeText(input.objective, 8000);
    if (!objective) return { ok: false, status: 400, error: 'A task objective is required' };
    if (detectAgentResponsibilityRequest(objective)?.requestsForbiddenDetails) {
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
    const agentId = safeText(
      input.agentId || (runtimeId === 'openclaw' ? 'main' : 'copilot'),
      80,
    );
    if (!AGENT_ID_RE.test(agentId)) {
      return { ok: false, status: 400, error: 'Invalid agent ID' };
    }
    const boundedExecution = input.execution
      || boundedExecutionForTask(agentId, runtimeId, objective);
    const executionResult = executionRequestForTask(
      agentId,
      runtimeId,
      objective,
      boundedExecution,
    );
    if (executionResult.error) {
      return { ok: false, status: 400, error: executionResult.error };
    }
    if (executionResult.execution
        && executionResult.execution.approvalMode === 'execute'
        && adapter.capabilities.supportsApprovals !== true) {
      return {
        ok: false,
        status: 409,
        error: 'This action is unavailable because its runtime cannot return approvals',
      };
    }
    const profiles = normalizeProfileIds(input.allowedCapabilityProfiles,
      runtimeId === 'copilot' || runtimeId === 'scout'
        ? ['conversation-basic', 'web-research', 'coding']
        : undefined);
    const task = await repository.createTask({
      owner: safeText(actor, 255),
      title: safeText(input.title || objective, 200),
      objective,
      runtimeId: runtimeId === 'scout' ? 'copilot' : runtimeId,
      agentId,
      parentTaskId,
      correlationId: safeText(input.correlationId || crypto.randomUUID(), 100),
      capabilityProfiles: profiles.length ? profiles : ['conversation-basic'],
      repositoryContext: {
        ...(input.repositoryContext && typeof input.repositoryContext === 'object'
          ? input.repositoryContext : {}),
        ...(executionResult.execution ? { execution: executionResult.execution } : {}),
      },
      sensitivity: safeText(input.sensitivity || (runtimeId === 'copilot' ? 'work' : 'private'), 40),
    });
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
    try {
      await dispatcher.enqueue(task.id);
      await emit(task.id, 'task.queued', 'Task queued for dispatch');
      return { ok: true, task: await repository.getTask(task.id, actor) };
    } catch (error) {
      await repository.updateTask(task.id, {
        status: 'failed',
        errorCode: 'queue_unavailable',
        currentActivity: 'Dispatch queue unavailable',
      });
      await emit(task.id, 'task.failed', 'Dispatch queue unavailable', { reason: 'queue_unavailable' });
      logger.error('[Agent Fabric] Queue unavailable:', error.message);
      return {
        ok: false,
        status: 503,
        error: 'Agent dispatch is unavailable',
        task: await repository.getTask(task.id, actor),
      };
    }
  }

  async function executeTask(taskId) {
    const task = await repository.getTask(taskId, null, { includeObjective: true });
    if (!task || TERMINAL.has(task.status)) return;
    if (task.status === 'cancellation_requested') {
      await repository.updateTask(taskId, {
        status: 'cancelled',
        cancellationState: 'confirmed',
        currentActivity: 'Cancelled before runtime start',
      });
      await emit(taskId, 'task.cancelled', 'Task cancelled before runtime start');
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
      return;
    }

    const controller = new AbortController();
    const activeRun = { controller, approvalResolver: null };
    activeRuns.set(taskId, activeRun);
    const run = await repository.createRun(taskId, task.runtime_id);
    await repository.updateTask(taskId, { status: 'running', currentActivity: 'Runtime started' });
    await emit(taskId, 'task.started', 'Runtime started', { runId: run.id });
    let runSettled = false;
    try {
      const result = await adapter.startTask(task, {
        signal: controller.signal,
        clientVersion: options.clientVersion,
        dataDir: options.dataDir,
        env: options.env,
        registerApprovalResolver(resolver) {
          activeRun.approvalResolver = resolver;
        },
        onLifecycleError(error) {
          logger.error('[Agent Fabric] Runtime lifecycle persistence failed:', error.message);
        },
        async onLifecycleEvent(lifecycleEvent) {
          if (runSettled) return;
          if (lifecycleEvent.type === 'runtime.progress') {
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
              ...(lifecycleEvent.model ? { model: lifecycleEvent.model } : {}),
            });
            return;
          }
          if (lifecycleEvent.type === 'approval.requested') {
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
      activeRun.settling = true;
      runSettled = true;
      if (controller.signal.aborted || result.reason === 'client_gone') {
        await repository.finishRun(run.id, 'cancelled', null, 'cancelled');
        await repository.updateTask(taskId, {
          status: 'cancelled',
          cancellationState: 'confirmed',
          currentActivity: 'Cancelled',
        });
        await emit(taskId, 'task.cancelled', 'Task cancellation confirmed', { runId: run.id });
        return;
      }
      if (!result.ok) {
        const code = result.code || result.reason || 'runtime_error';
        const summary = String(
          result.summary || `Agent task failed during ${result.stage || 'runtime'} (${code}).`,
        ).replace(/\r\n?/g, '\n').trim().slice(0, 4000);
        await repository.finishRun(run.id, 'failed', summary, code);
        await repository.updateTask(taskId, {
          status: 'failed',
          errorCode: code,
          currentActivity: safeText(summary, 500),
          resultSummary: summary,
        });
        await emit(taskId, 'task.failed', summary, {
          runId: run.id,
          reason: code,
          stage: result.stage || 'runtime',
          ...(result.outcome ? { outcome: result.outcome } : {}),
          ...(result.timings ? { timings: result.timings } : {}),
        });
        return;
      }
      const execution = task.repository_context && task.repository_context.execution;
      if (execution && execution.requireReceipt === true) {
        if (execution.approvalMode === 'execute'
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
        if (execution.approvalMode === 'execute' && !result.receipt.validation.length) {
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
      const summary = String(result.receipt && result.receipt.summary || result.text || '')
        .replace(/\r\n?/g, '\n').trim().slice(0, 4000);
      if (!summary) {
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
      if (task.runtime_id === 'openclaw' && typeof repository.createArtifact === 'function') {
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
        }
      }
      await repository.finishRun(run.id, 'completed', summary, null);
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
      activeRun.settling = true;
      runSettled = true;
      await repository.finishRun(run.id, 'failed', null, 'runtime_exception');
      await repository.updateTask(taskId, {
        status: 'failed',
        errorCode: 'runtime_exception',
        currentActivity: 'Runtime failed',
      });
      await emit(taskId, 'task.failed', 'Runtime failed', { runId: run.id });
      logger.error('[Agent Fabric] Runtime failure:', error.message);
    } finally {
      activeRuns.delete(taskId);
    }
  }

  async function cancelTask(taskId, actor) {
    const task = await repository.getTask(taskId, actor);
    if (!task) return { ok: false, status: 404, error: 'Task not found' };
    if (TERMINAL.has(task.status)) return { ok: false, status: 409, error: 'Task has already finished' };
    const active = activeRuns.get(taskId);
    if (active && active.settling) {
      return { ok: false, status: 409, error: 'Task result is already being finalized' };
    }
    await repository.updateTask(taskId, {
      status: 'cancellation_requested',
      cancellationState: 'requested',
      currentActivity: 'Cancellation requested',
    });
    await emit(taskId, 'task.cancellation_requested', 'Cancellation requested');
    if (active) {
      active.controller.abort();
      return { ok: true, task: await repository.getTask(taskId, actor) };
    }
    const removed = dispatcher ? await dispatcher.cancel(taskId).catch(() => false) : false;
    if (removed) {
      await repository.updateTask(taskId, {
        status: 'cancelled',
        cancellationState: 'confirmed',
        currentActivity: 'Cancelled before dispatch',
      });
      await emit(taskId, 'task.cancelled', 'Task cancelled before dispatch');
    }
    return { ok: true, task: await repository.getTask(taskId, actor) };
  }

  async function decideApproval(taskId, approvalId, decision, actor, binding = {}) {
    const task = await repository.getTask(taskId, actor);
    if (!task) return { ok: false, status: 404, error: 'Task not found' };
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

  async function messageTask(taskId, message, actor) {
    const task = await repository.getTask(taskId, actor);
    if (!task) return { ok: false, status: 404, error: 'Task not found' };
    const adapter = adapters.get(task.runtime_id);
    if (!adapter || !adapter.capabilities.supportsConversation) {
      return { ok: false, status: 409, error: 'Runtime does not support task messages' };
    }
    const text = safeText(message, 2000);
    if (!text) return { ok: false, status: 400, error: 'A message is required' };
    const result = await adapter.sendMessage(task, text);
    if (!result.ok) return { ok: false, status: 501, error: 'Task messaging is not supported' };
    await emit(taskId, 'task.progress', 'A follow-up message was sent');
    return { ok: true };
  }

  return {
    TASK_STATUSES,
    events,
    setDispatcher,
    emit,
    createTask,
    executeTask,
    cancelTask,
    decideApproval,
    messageTask,
  };
}

module.exports = { TASK_STATUSES, createAgentFabric };
