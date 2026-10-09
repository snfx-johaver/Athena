'use strict';

const { approvalEventsEnabled, runOpenclawAgentTurn } = require('./openclawAgent');
const { resolveCopilotConfig } = require('./copilotIntegrationSettings');
const {
  executionPrompt,
  parseExecutionResult,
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

function createOpenClawRuntimeAdapter(options = {}) {
  const env = options.env || process.env;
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
      supportsConversation: false,
      supportsToolEvents: false,
      supportsRepositoryContext: false,
    },
    async startTask(task, context = {}) {
      const execution = task.repository_context && task.repository_context.execution;
      const result = await runOpenclawAgentTurn({
        env: context.env || options.env || process.env,
        dataDir: context.dataDir || options.dataDir,
        clientVersion: context.clientVersion || options.clientVersion,
        sessionId: task.correlation_id || task.id,
        agentId: task.agent_id,
        signal: context.signal,
        onLifecycleEvent: context.onLifecycleEvent,
        onLifecycleError: context.onLifecycleError,
        registerApprovalResolver: context.registerApprovalResolver,
        collectToolAudit: Boolean(execution && execution.grounding),
        timeoutMs: execution && execution.timeoutMs,
        allowedTools: execution && execution.allowedTools,
        forbiddenTools: execution && execution.forbiddenTools,
        messages: [{ role: 'user', content: executionPrompt(task) }],
      });
      if (!result || !result.ok) return result;
      if (!execution) return result;
      const parsed = validateExecutionGrounding(
        parseExecutionResult(result.text, execution.operation),
        execution,
        result.toolEvents,
      );
      return { ...result, text: parsed.text, receipt: parsed.receipt };
    },
    cancelTask() {
      return unsupported('cancelTask', 'handled_by_active_run_signal');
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
  createCopilotRuntimeAdapter,
  createOpenClawRuntimeAdapter,
  createRuntimeAdapters,
  unsupported,
};
