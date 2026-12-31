'use strict';

const express = require('express');
const crypto = require('node:crypto');
const {
  DIRECT_TOOL_DEFAULTS,
  DIRECT_TOOL_SELECTABLE,
  publicProfiles,
} = require('./capabilityProfiles');
const { createRuntimeRegistry, publicRegistry } = require('./runtimeRegistry');
const { publicContract } = require('./agentExecutionContracts');
const { widgetAccountScope } = require('./widgetLayout');
const {
  CHAT_HANDOFF, CHAT_HANDOFF_TARGETS, CHAT_SOURCE_AGENT_ID, isNativeAgentTask,
} = require('./nativeAgentMode');
const {
  normaliseKeeperKnowledgeProposal,
  publicWorkflowAvailability,
  taskInputForProposal,
} = require('./keeperKnowledgeWorkflow');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function taskForBrowser(task) {
  const native = task?.repository_context?.nativeAgent;
  if (!native?.attachments) return task;
  return { ...task, repository_context: { ...task.repository_context,
    nativeAgent: { ...native, attachments: native.attachments.map(({ content: _content, ...file }) => file) },
  } };
}

function taskForNative(task) {
  const projection = {};
  for (const key of ['id', 'runtime_id', 'status', 'created_at', 'started_at', 'completed_at', 'updated_at']) {
    projection[key] = task[key] ?? null;
  }
  projection.correlationId = task.correlation_id ?? null;
  const resultSummaryLimit = ['day-summary-fast-path', 'todo-read-fast-path']
    .includes(task?.repository_context?.answerSource) ? 20000 : 4000;
  for (const [key, limit] of Object.entries({ title: 200, current_activity: 500,
    result_summary: resultSummaryLimit, error_code: 100 })) {
    projection[key] = typeof task[key] === 'string' ? task[key].slice(0, limit) : null;
  }
  return projection;
}

function createAgentRouter(options = {}) {
  const router = express.Router();
  const service = options.service;
  const repository = options.repository;
  const readIntegrations = options.readIntegrations;
  const audit = options.audit;
  const readConversation = options.readConversation;
  const writeLimiter = options.writeLimiter || ((_req, _res, next) => next());

  function owner(req) {
    return String(req.session && req.session.username || '');
  }

  function privateHeaders(res) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Vary', 'Cookie');
  }

  function forgeRepository(repositoryName) {
    const integrations = readIntegrations() || {};
    const repositories = Array.isArray(integrations.forgeRepositories) ? integrations.forgeRepositories : [];
    return repositories.find((entry) => entry && entry.repository === repositoryName) || null;
  }

  async function createForgeDraft(req, res, next, request, repositoryName) {
    try {
      const integrations = readIntegrations() || {};
      const repositoryEntry = forgeRepository(repositoryName);
      if (!repositoryEntry) return res.status(400).json({ error: 'Choose a repository in Admin Forge settings.' });
      const result = await service.createTask({
        title: 'FORGE: Draft issue',
        objective: request,
        runtimeId: 'openclaw',
        agentId: 'forge',
        sensitivity: 'private',
        allowedCapabilityProfiles: ['conversation-basic'],
        execution: { operation: 'implementation.plan', approvalMode: 'prepare' },
        repositoryContext: {
          forge: {
            repository: repositoryEntry.repository,
            domain: repositoryEntry.domain,
            issueLabel: 'forge',
            request,
            conversationId: req.body?.conversationId,
            model: req.body?.model || '',
          },
        },
      }, owner(req));
      if (!result.ok) return res.status(result.status || 500).json({
        error: result.error,
        ...(result.task ? { task: taskForBrowser(result.task) } : {}),
      });
      audit(owner(req), 'frost.forge.task.created', {
        taskId: result.task.id,
        operation: 'implementation.plan',
        repository: repositoryEntry.repository,
      }, req.ip);
      privateHeaders(res);
      return res.status(202).json({ task: taskForBrowser(result.task) });
    } catch (error) {
      return next(error);
    }
  }

  router.param('taskId', (req, res, next, taskId) => {
    if (!UUID_RE.test(taskId)) return res.status(400).json({ error: 'Invalid task ID' });
    return next();
  });

  router.get('/runtimes', (req, res) => {
    privateHeaders(res);
    res.json({ runtimes: publicRegistry(createRuntimeRegistry(readIntegrations(), process.env)) });
  });

  router.get('/capabilities', (req, res) => {
    privateHeaders(res);
    res.json({
      profiles: publicProfiles(),
      directDefaults: DIRECT_TOOL_DEFAULTS,
      directSelectable: DIRECT_TOOL_SELECTABLE,
    });
  });

  router.get('/forge/config', (req, res) => {
    privateHeaders(res);
    const integrations = readIntegrations() || {};
    return res.json({
      repositories: Array.isArray(integrations.forgeRepositories) ? integrations.forgeRepositories : [],
      defaultRepository: integrations.forgeDefaultRepository || '',
      issueLabel: 'forge',
      quickModel: integrations.forgeQuickModel || '',
      quickTimeoutMinutes: integrations.forgeQuickTimeoutMinutes ?? 10,
    });
  });

  router.post('/forge/draft', writeLimiter, async (req, res, next) => {
    const repositoryName = String(req.body?.repository || '').trim();
    const request = String(req.body?.request || '').trim();
    if (!request || request.length > 3000) {
      return res.status(400).json({ error: 'Add a request of up to 3,000 characters.' });
    }
    return createForgeDraft(req, res, next, request, repositoryName);
  });

  for (const [action, decision] of [['confirm', 'approved'], ['reject', 'rejected']]) {
    router.post(`/forge/${action}`, writeLimiter, async (req, res, next) => {
      try {
        const draftId = req.body?.draftId;
        if (typeof draftId !== 'string' || !UUID_RE.test(draftId)) {
          return res.status(400).json({ error: 'Draft missing. Generate a new issue draft.' });
        }
        const result = await service.decideForgeDraft(draftId, decision, owner(req), readIntegrations() || {});
        privateHeaders(res);
        if (!result.ok) return res.status(result.status).json({
          error: result.error, ...(result.task ? { task: taskForBrowser(result.task) } : {}),
        });
        return result.task ? res.status(202).json({ task: taskForBrowser(result.task) }) : res.json({ ok: true });
      } catch (error) {
        return next(error);
      }
    });
  }

  if (options.keeperKnowledgeWorkflowEnabled === true) {
    router.get('/workflows/keeper-knowledge-proposal', (_req, res) => {
      privateHeaders(res);
      return res.json({ workflow: publicWorkflowAvailability() });
    });

    router.post('/workflows/keeper-knowledge-proposal', writeLimiter, async (req, res, next) => {
      try {
        const normalized = normaliseKeeperKnowledgeProposal(req.body || {});
        if (normalized.error) return res.status(400).json({ error: normalized.error });
        const workflow = normalized.workflow;
        const actor = owner(req);
        const existing = await repository.getTaskByCorrelation(actor, workflow.correlationId);
        if (existing) {
          const persisted = existing.repository_context && existing.repository_context.workflow;
          if (persisted && persisted.idempotencyKey === workflow.idempotencyKey
              && persisted.fingerprint === workflow.fingerprint) {
            privateHeaders(res);
            return res.status(200).json({ task: existing, replayed: true });
          }
          return res.status(409).json({ error: 'Workflow correlation ID is already in use' });
        }

        const sourceTask = await repository.getTask(workflow.sourceTaskId, actor);
        if (!sourceTask) return res.status(404).json({ error: 'Source task not found' });
        if (sourceTask.status !== 'completed'
            || sourceTask.agent_id !== workflow.sourceAgent
            || sourceTask.runtime_id !== (workflow.sourceRuntime === 'scout' ? 'copilot' : workflow.sourceRuntime)
            || sourceTask.sensitivity !== workflow.sourceTrustDomain) {
          return res.status(409).json({ error: 'Source task does not match the measured workflow source' });
        }

        const [events, artifacts] = await Promise.all([
          repository.listEvents(sourceTask.id),
          repository.listArtifacts(sourceTask.id),
        ]);
        const eventIds = new Set(events.map((event) => String(event.id)));
        const artifactIds = new Set(artifacts.map((artifact) => String(artifact.id).toLowerCase()));
        for (const ref of workflow.evidenceRefs) {
          if (ref.type === 'task_event' && !eventIds.has(ref.id)) {
            return res.status(409).json({ error: `Measured event evidence not found: ${ref.id}` });
          }
          if (ref.type === 'task_artifact' && !artifactIds.has(ref.id)) {
            return res.status(409).json({ error: `Measured artifact evidence not found: ${ref.id}` });
          }
          if (ref.type === 'board') {
            const board = await options.getBoard(ref.id);
            if (!board || String(board.checksum || '').toLowerCase() !== ref.sha256) {
              return res.status(409).json({ error: `Measured board evidence is stale or missing: ${ref.id}` });
            }
          }
        }

        const result = await service.createTask(taskInputForProposal(workflow, sourceTask), actor);
        if (!result.ok) return res.status(result.status || 500).json({
          error: result.error,
          ...(result.task ? { task: result.task } : {}),
        });
        audit(actor, 'frost.workflow.keeper-knowledge-proposal.created', {
          workflowId: workflow.workflowId,
          taskId: result.task.id,
          sourceTaskId: sourceTask.id,
          correlationId: workflow.correlationId,
        }, req.ip);
        return res.status(202).json({ task: result.task, replayed: false });
      } catch (error) {
        return next(error);
      }
    });
  }

  router.get('/agents', async (req, res, next) => {
    try {
      privateHeaders(res);
      const agents = await repository.listAgents();
      res.json({ agents: agents.map((agent) => ({
        ...agent,
        execution: publicContract(agent.id, agent.runtimes),
      })) });
    } catch (error) {
      next(error);
    }
  });

  router.get('/agents/:agentId', async (req, res, next) => {
    try {
      const agent = await repository.getAgent(req.params.agentId);
      if (!agent) return res.status(404).json({ error: 'Agent not found' });
      privateHeaders(res);
      return res.json({
        agent: {
          ...agent,
          execution: publicContract(agent.id, agent.runtimes),
        },
      });
    } catch (error) {
      return next(error);
    }
  });

  router.get('/tasks', async (req, res, next) => {
    try {
      privateHeaders(res);
      res.json({ tasks: (await repository.listTasks(owner(req), {
        status: req.query.status,
        limit: req.query.limit,
        activity: req.query.activity === 'true',
      })).map(taskForBrowser) });
    } catch (error) {
      next(error);
    }
  });

  router.get('/tasks/agent-model-choices', async (req, res, next) => {
    try {
      privateHeaders(res);
      const { conversationId, cursor } = req.query;
      if (!UUID_RE.test(conversationId || '') || typeof readConversation !== 'function'
          || cursor !== undefined && (typeof cursor !== 'string' || !UUID_RE.test(cursor))) {
        return res.status(400).json({ error: 'An owned Agent conversation and valid choice cursor are required' });
      }
      const conversation = await readConversation(owner(req), conversationId);
      if (!conversation || conversation.mode !== 'agent' || conversation.provider !== 'openclaw') {
        return res.status(404).json({ error: 'Native Agent conversation not found' });
      }
      const agentId = conversation.native_agent_id || 'frost';
      const page = await repository.listTasks(owner(req), {
        agentChoiceConversationId: conversationId, agentChoiceAgentId: agentId,
        agentChoiceBeforeTaskId: cursor, limit: 101,
      });
      const tasks = page.slice(0, 100);
      const choices = tasks.filter(task => task.owner === owner(req) && task.agent_id === agentId
        && task.status === 'queued' && task.current_activity === 'Waiting for local model slot'
        && task.repository_context?.nativeAgent?.origin === 'openclaw-native-v1'
        && task.repository_context.nativeAgent.executionMode === 'background'
        && task.repository_context.nativeAgent.envelope?.experience === 'agent'
        && task.repository_context.nativeAgent.conversationId === conversationId
        && !task.repository_context.nativeAgent.chatHandoff
        && task.repository_context.nativeAgent.modelChoice === 'pending')
        .map(task => ({ taskId: task.id, correlationId: task.correlation_id,
          targetAgentId: task.agent_id, localModel: task.repository_context.chatModel || '',
          taskSummary: String(task.objective || task.title || '').replace(/\s+/g, ' ').slice(0, 240) }));
      return res.json({ choices, coverage: {
        complete: page.length <= 100, taskIds: tasks.map(task => task.id),
        nextCursor: page.length > 100 ? tasks.at(-1).id : null,
      } });
    } catch (error) {
      return next(error);
    }
  });

  router.get('/tasks/chat-handoff-reports', async (req, res, next) => {
    try {
      privateHeaders(res);
      const conversationId = req.query.conversationId;
      if (!UUID_RE.test(conversationId || '') || typeof readConversation !== 'function') {
        return res.status(400).json({ error: 'An owned Chat conversation is required' });
      }
      const cursor = req.query.cursor;
      if (cursor !== undefined && (typeof cursor !== 'string' || !UUID_RE.test(cursor))) {
        return res.status(400).json({ error: 'Invalid Chat handoff report cursor' });
      }
      const conversation = await readConversation(owner(req), conversationId);
      if (!conversation || conversation.mode !== 'agent' || conversation.provider !== 'openclaw'
          || conversation.native_agent_id !== CHAT_SOURCE_AGENT_ID) {
        return res.status(404).json({ error: 'HEARTH Chat conversation not found' });
      }
      const page = await repository.listTasks(owner(req), {
        chatHandoffConversationId: conversationId, chatHandoffBeforeTaskId: cursor, limit: 101,
      });
      const tasks = page.slice(0, 100);
      const handoffFor = task => {
        const handoff = task.repository_context?.nativeAgent?.chatHandoff;
        return handoff?.sourceAgentId === CHAT_SOURCE_AGENT_ID
          && handoff.sourceExperience === 'chat'
          && handoff.conversationId === conversationId
          && CHAT_HANDOFF_TARGETS.includes(handoff.targetAgentId) ? handoff : null;
      };
      const reports = tasks.filter(task => ['completed', 'failed', 'cancelled'].includes(task.status)
        && !(task.repository_context?.chatHandoffReportReceipt?.conversationId === conversationId
          && task.repository_context.chatHandoffReportReceipt.correlationId === task.correlation_id))
        .map(task => {
          const handoff = handoffFor(task);
          if (!handoff) return null;
          if (Number.isFinite(handoff.handoverStartedAtMs)) {
            console.log('[Frost] latency', JSON.stringify({
              clock: 'server', unit: 'ms', turn: handoff.sourceRunId,
              event: 'legacy_handoff_to_report', elapsedMs: Math.max(0, Date.now() - handoff.handoverStartedAtMs),
              status: task.status, ingress: handoff.ingress || 'unknown',
              boundaryKind: 'legacy_handoff_report_available',
            }));
          }
          return {
            taskId: task.id, correlationId: task.correlation_id,
            status: task.status, targetAgentId: handoff.targetAgentId,
            resultSummary: typeof task.result_summary === 'string' ? task.result_summary.slice(0, 1000) : '',
            errorCode: typeof task.error_code === 'string' ? task.error_code.slice(0, 100) : '',
            completedAt: task.completed_at || null,
          };
        }).filter(Boolean);
      return res.json({ choices: [], reports, coverage: {
        limit: 100, complete: page.length <= 100,
        nextCursor: page.length > 100 ? tasks[tasks.length - 1].id : null,
        taskIds: tasks.map(task => task.id),
        deliveredTaskIds: tasks.filter(task =>
          task.repository_context?.chatHandoffReportReceipt?.conversationId === conversationId
          && task.repository_context.chatHandoffReportReceipt.correlationId === task.correlation_id)
          .map(task => task.id),
      } });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/tasks/history/clear', writeLimiter, async (req, res, next) => {
    try {
      privateHeaders(res);
      const scope = req.session.userId && widgetAccountScope(req.session.userId);
      if (!scope || req.body?.expectedAccountScope !== scope) {
        return res.status(409).json({
          code: 'WIDGET_ACCOUNT_CHANGED',
          error: 'The signed-in account changed. Reload its task history before clearing.',
        });
      }
      const group = req.body?.group;
      if (!['attention', 'recent'].includes(group)) {
        return res.status(400).json({ error: 'Choose Needs attention or Recent outcomes to clear.' });
      }
      const cleared = await repository.clearTaskActivityHistory(owner(req), group);
      audit(owner(req), 'frost.task.activity_history_cleared', { group, cleared }, req.ip);
      const tasks = await repository.listTasks(owner(req), { limit: 20, activity: true });
      return res.json({ accountScope: scope, cleared, tasks: tasks.map(taskForBrowser) });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/tasks', writeLimiter, async (req, res, next) => {
    try {
      const result = await service.createTask(req.body || {}, owner(req), {
        onNativeTaskAdmitted: options.captureNativeTurn?.(req),
      });
      if (!result.ok) return res.status(result.status || 500).json({
        error: result.error,
        ...(result.task ? { task: taskForBrowser(result.task) } : {}),
      });
      audit(owner(req), 'frost.task.created', {
        taskId: result.task.id,
        runtimeId: result.task.runtime_id,
      }, req.ip);
      return res.status(202).json({ task: taskForBrowser(result.task) });
    } catch (error) {
      return next(error);
    }
  });

  router.get('/tasks/chat-turn', async (req, res, next) => {
    try {
      privateHeaders(res);
      const { conversationId, turnId } = req.query;
      if (!UUID_RE.test(conversationId || '') || !UUID_RE.test(turnId || '')) {
        return res.status(400).json({ error: 'A conversation and turn ID are required' });
      }
      const task = await repository.getChatTurnByCorrelation(owner(req), conversationId, turnId);
      const native = task?.repository_context?.nativeAgent;
      if (task?.runtime_id !== 'openclaw' || native?.origin !== 'openclaw-native-v1'
          || native.binding !== 'native-chat-turn-v1' || native.conversationId !== conversationId) {
        return res.status(404).json({ error: 'Chat turn not found' });
      }
      return res.json({ task: taskForBrowser(task) });
    } catch (error) {
      return next(error);
    }
  });

  router.get('/tasks/:taskId', async (req, res, next) => {
    try {
      if (req.query.terminal === 'true') {
        const recorded = await repository.getTask(req.params.taskId, owner(req));
        if (!recorded) return res.status(404).json({ error: 'Task not found' });
        if (['completed', 'failed', 'cancelled'].includes(recorded.status)) {
          privateHeaders(res);
          return res.json({ task: taskForBrowser(recorded) });
        }
      }
      const task = service.readTask
        ? await service.readTask(req.params.taskId, owner(req))
        : await repository.getTask(req.params.taskId, owner(req));
      if (!task) return res.status(404).json({ error: 'Task not found' });
      privateHeaders(res);
      return res.json({ task: taskForBrowser(task) });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/tasks/:taskId/force-release', async (req, res, next) => {
    try {
      const result = await service.forceReleaseNativeCancellation(req.params.taskId, owner(req));
      if (!result.ok) return res.status(result.status).json({ error: result.error });
      audit(owner(req), 'frost.task.force_release', { taskId: req.params.taskId }, req.ip);
      return res.json({ task: taskForBrowser(result.task) });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/tasks/:taskId/cancel', async (req, res, next) => {
    if (req.body && req.body.approvalId !== undefined) return next();
    try {
      const result = await service.cancelTask(req.params.taskId, owner(req));
      if (!result.ok) return res.status(result.status).json({ error: result.error });
      audit(owner(req), 'frost.task.cancel', { taskId: req.params.taskId }, req.ip);
      return res.json({ task: taskForBrowser(result.task) });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/tasks/:taskId/chat-report-receipt', writeLimiter, async (req, res, next) => {
    try {
      const body = req.body;
      if (!UUID_RE.test(req.params.taskId || '') || !body || typeof body !== 'object' || Array.isArray(body)
          || Object.keys(body).some(key => !['conversationId', 'correlationId'].includes(key))
          || !UUID_RE.test(body.conversationId || '') || !UUID_RE.test(body.correlationId || '')) {
        return res.status(400).json({ error: 'An exact Chat handoff report receipt is required' });
      }
      const accepted = await repository.acknowledgeChatHandoffReport(
        owner(req), req.params.taskId, body.conversationId, body.correlationId);
      if (!accepted) return res.status(404).json({ error: 'Owned terminal Chat handoff report not found' });
      if (typeof repository.getTask === 'function') {
        const task = await repository.getTask(req.params.taskId, owner(req));
        const handoff = task?.repository_context?.nativeAgent?.chatHandoff;
        if (Number.isFinite(handoff?.handoverStartedAtMs)) {
          console.log('[Frost] latency', JSON.stringify({
            clock: 'server', unit: 'ms', turn: handoff.sourceRunId,
            event: 'legacy_handoff_to_delivery', elapsedMs: Math.max(0, Date.now() - handoff.handoverStartedAtMs),
            status: 'delivered', ingress: handoff.ingress || 'unknown',
            boundaryKind: 'legacy_handoff_acknowledgement',
          }));
        }
      }
      return res.json({ taskId: req.params.taskId, correlationId: body.correlationId, delivered: true });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/tasks/:taskId/model', writeLimiter, async (req, res, next) => {
    try {
      const body = req.body;
      if (!body || Array.isArray(body) || typeof body !== 'object'
          || Object.keys(body).some(key => key !== 'model') || typeof body.model !== 'string') {
        return res.status(400).json({ error: 'Choose one OpenClaw model.' });
      }
      if (typeof service.routeQueuedNativeTaskModel !== 'function') {
        return res.status(503).json({ error: 'Queued model selection is unavailable.' });
      }
      const result = await service.routeQueuedNativeTaskModel(req.params.taskId, body.model, owner(req));
      if (!result.ok) return res.status(result.status || 500).json({ error: result.error });
      audit(owner(req), 'frost.task.model_routed', { taskId: req.params.taskId, model: body.model }, req.ip);
      return res.json({ task: taskForBrowser(result.task) });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/tasks/:taskId/questions/:questionId/answer', writeLimiter, async (req, res, next) => {
    try {
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body)
          || Object.keys(body).some(key => !['fingerprint', 'answers'].includes(key))
          || typeof body.fingerprint !== 'string' || !body.answers
          || typeof body.answers !== 'object' || Array.isArray(body.answers)) {
        return res.status(400).json({ error: 'Invalid native question answer' });
      }
      const result = await service.answerNativeQuestion(req.params.taskId, owner(req), {
        id: req.params.questionId, fingerprint: body.fingerprint, answers: body.answers,
      });
      if (!result.ok) return res.status(result.status).json({ error: result.error, code: result.code });
      audit(owner(req), 'frost.task.question_answered', { taskId: req.params.taskId }, req.ip);
      return res.json({ questionSubmitted: true });
    } catch (error) {
      return next(error);
    }
  });

  for (const decision of ['approve', 'reject', 'cancel']) {
    router.post(`/tasks/:taskId/${decision}`, async (req, res, next) => {
      try {
        const approvalId = String(req.body && req.body.approvalId || '');
        if (!UUID_RE.test(approvalId)) {
          return res.status(400).json({ error: 'Invalid approval ID' });
        }
        const result = await service.decideApproval(
          req.params.taskId,
          approvalId,
          decision === 'approve' ? 'approved'
            : decision === 'cancel' ? 'cancelled' : 'rejected',
          owner(req),
          {
            actionId: String(req.body && req.body.actionId || ''),
            revision: Number(req.body && req.body.revision),
            fingerprint: String(req.body && req.body.fingerprint || ''),
          },
        );
        if (!result.ok) {
          return res.status(result.status).json({ error: result.error, ...(result.code ? { code: result.code } : {}) });
        }
        audit(owner(req), `frost.task.${decision}`, {
          taskId: req.params.taskId,
          approvalId: result.approval ? result.approval.id : approvalId,
        }, req.ip);
        if (!result.approval) return res.json({ decisionSubmitted: result.decisionSubmitted === true });
        return res.json({ approval: result.approval });
      } catch (error) {
        return next(error);
      }
    });
  }

  router.post('/tasks/:taskId/message', async (req, res, next) => {
    try {
      const result = await service.messageTask(
        req.params.taskId,
        req.body && req.body.message,
        owner(req),
        req.body && req.body.messageId,
      );
      if (!result.ok) return res.status(result.status).json({ error: result.error,
        ...(result.code ? { code: result.code } : {}), ...(result.steering ? { steering: result.steering } : {}) });
      audit(owner(req), 'frost.task.message', { taskId: req.params.taskId }, req.ip);
      return res.json({ success: true, steering: result.steering });
    } catch (error) {
      return next(error);
    }
  });

  router.get('/tasks/:taskId/execution', async (req, res, next) => {
    try {
      privateHeaders(res);
      const result = await service.readExecutionTrace(req.params.taskId, owner(req));
      if (!result.ok) return res.status(result.status).json({ error: result.error });
      return res.json({ trace: result.trace });
    } catch (error) {
      return next(error);
    }
  });

  router.get('/tasks/:taskId/events', async (req, res, next) => {
    try {
      const task = await repository.getTask(req.params.taskId, owner(req));
      if (!task) return res.status(404).json({ error: 'Task not found' });
      privateHeaders(res);
      return res.json({ events: await repository.listEvents(task.id) });
    } catch (error) {
      return next(error);
    }
  });

  router.get('/tasks/:taskId/artifacts', async (req, res, next) => {
    try {
      const task = await repository.getTask(req.params.taskId, owner(req));
      if (!task) return res.status(404).json({ error: 'Task not found' });
      privateHeaders(res);
      return res.json({ artifacts: await repository.listArtifacts(task.id) });
    } catch (error) {
      return next(error);
    }
  });

  router.get('/tasks/:taskId/events/stream', async (req, res, next) => {
    let sendOrBuffer = null;
    try {
      const task = await repository.getTask(req.params.taskId, owner(req));
      if (!task) return res.status(404).json({ error: 'Task not found' });
      const buffered = [];
      let replaying = true;
      let heartbeat = null;
      sendOrBuffer = (event) => {
        if (replaying) {
          buffered.push(event);
          return;
        }
        if (!res.writableEnded) {
          res.write(`event: ${event.event_type}\ndata: ${JSON.stringify(event)}\n\n`);
          if (typeof res.flush === 'function') res.flush();
        }
      };
      service.events.on(task.id, sendOrBuffer);
      res.on('close', () => {
        if (heartbeat) clearInterval(heartbeat);
        service.events.off(task.id, sendOrBuffer);
      });
      const history = await repository.listEvents(task.id);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('Vary', 'Cookie');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      res.write(': connected\n\n');
      res.write('event: task.replay_started\ndata: {}\n\n');
      if (typeof res.flush === 'function') res.flush();
      const sentIds = new Set();
      for (const event of history) {
        sentIds.add(String(event.id));
        res.write(`event: ${event.event_type}\ndata: ${JSON.stringify(event)}\n\n`);
      }
      replaying = false;
      for (const event of buffered) {
        if (!sentIds.has(String(event.id))) sendOrBuffer(event);
      }
      res.write(`event: task.replay_complete\ndata: ${JSON.stringify({ complete: history.length < 1000 })}\n\n`);
      if (typeof res.flush === 'function') res.flush();
      heartbeat = setInterval(() => {
        if (!res.writableEnded) {
          res.write(': keep-alive\n\n');
          if (typeof res.flush === 'function') res.flush();
        }
      }, 15000);
      return undefined;
    } catch (error) {
      if (sendOrBuffer) service.events.off(req.params.taskId, sendOrBuffer);
      return next(error);
    }
  });

  return router;
}

function createNativeTaskRouter({ service, repository, nativeConversations, requireToken, writeLimiter, audit,
  widgetSessionBinding }) {
  const router = express.Router();
  router.post('/widget-session', writeLimiter, requireToken, async (req, res, next) => {
    res.set('Cache-Control', 'no-store, private');
    if (req.frostActionRuntime !== 'openclaw' || !widgetSessionBinding) {
      return res.status(403).json({ error: 'widget-session-unavailable' });
    }
    try {
      return res.json({ version: 1, identity: await widgetSessionBinding.resolve(req.body) });
    } catch (error) {
      if (error.code === 'widget-session-unavailable') {
        return res.status(409).json({ error: 'widget-session-unavailable' });
      }
      return next(error);
    }
  });
  router.post('/', writeLimiter, requireToken, async (req, res, next) => {
    res.set('Cache-Control', 'no-store, private');
    try {
      if (req.frostActionRuntime !== 'openclaw') {
        return res.status(403).json({ error: 'The current OpenClaw action runtime is required' });
      }
      const body = req.body;
      const source = body?.source;
      if (!body || Object.keys(body).some(key => !['source', 'requestId', 'operation', 'taskId',
        'objective', 'message', 'targetAgentId'].includes(key))
          || !source || Object.keys(source).some(key => !['sessionKey', 'runId'].includes(key))
          || typeof source.sessionKey !== 'string' || source.sessionKey.length > 1024
          || !UUID_RE.test(source.runId || '') || !UUID_RE.test(body.requestId || '')
          || !['start', 'handoff', 'list', 'status', 'steer', 'cancel'].includes(body.operation)) {
        return res.status(400).json({ error: 'Invalid native task request' });
      }
      const operationKeys = { start: ['objective'], handoff: ['objective', 'targetAgentId'],
        list: [], status: ['taskId'],
        steer: ['taskId', 'message'], cancel: ['taskId'] }[body.operation];
      if (Object.keys(body).some(key => !['source', 'requestId', 'operation', ...operationKeys].includes(key))) {
        return res.status(400).json({ error: 'Fields do not match the requested task operation' });
      }
      const caller = await repository.getNativeSourceTask(source.sessionKey, source.runId);
      if (!caller) return res.status(403).json({ error: 'Current owned native source task required' });
      const sourceNative = caller.repository_context?.nativeAgent;
      const sourceAgentId = sourceNative?.agentId
        || (sourceNative?.sessionKey?.startsWith('agent:main:') ? 'main' : null);
      if (body.operation !== 'handoff'
          && sourceAgentId !== 'main'
          && sourceAgentId !== CHAT_SOURCE_AGENT_ID
          && !(sourceAgentId === 'nexus'
            && ['list', 'status'].includes(body.operation))) {
        return res.status(403).json({ error: 'Native task operation is not authorized for this agent' });
      }
      let result;
      if (body.operation === 'start') {
        if (typeof body.objective !== 'string' || !body.objective.trim() || body.objective.length > 8000) {
          return res.status(400).json({ error: 'A task objective of at most 8,000 characters is required' });
        }
        const sourceEnvelope = caller.repository_context.nativeAgent.envelope;
        const experience = sourceEnvelope?.experience || 'chat';
        result = await service.createTask({
          mode: 'native-task', runtimeId: 'openclaw', objective: body.objective,
          experience,
          ...(experience === 'code' ? { codeContext: sourceEnvelope.codeContext } : {}),
          conversationId: caller.repository_context.nativeAgent.conversationId,
          turnId: body.requestId, model: experience === 'agent' ? '' : caller.repository_context.chatModel || '',
        }, caller.owner);
      } else if (body.operation === 'handoff') {
        const sourceNative = caller.repository_context?.nativeAgent;
        const targetAgentId = body.targetAgentId === undefined ? 'nexus' : body.targetAgentId;
        if (typeof body.objective !== 'string' || !body.objective.trim() || body.objective.length > 2000
            || !CHAT_HANDOFF_TARGETS.includes(targetAgentId)) {
          return res.status(400).json({ error: 'A supported specialist and task objective of at most 2,000 characters are required' });
        }
        if (caller.parent_task_id || sourceNative?.agentId !== CHAT_SOURCE_AGENT_ID
            || sourceNative?.executionMode === 'background'
            || sourceNative?.envelope?.experience !== 'chat') {
          return res.status(403).json({ error: 'A current HEARTH Chat source run is required' });
        }
        if (sourceNative.attachments?.length) {
          return res.status(409).json({
            error: 'Chat handoff attachments are not supported; keep this request in the source Chat.',
          });
        }
        if (typeof nativeConversations?.readHandoffContext !== 'function') {
          return res.status(503).json({ error: 'Native Chat handoff context is unavailable' });
        }
        const objectiveHash = crypto.createHash('sha256').update(body.objective.trim()).digest('hex');
        const existing = await repository.getTaskByCorrelation(caller.owner, body.requestId);
        if (existing) {
          const prior = existing.repository_context?.nativeAgent?.chatHandoff;
          if (!prior || prior.sourceAgentId !== CHAT_SOURCE_AGENT_ID
              || prior.sourceExperience !== 'chat'
              || prior.sourceTaskId !== caller.id || prior.sourceRunId !== sourceNative.runId
              || prior.conversationId !== sourceNative.conversationId || prior.targetAgentId !== targetAgentId
              || prior.objectiveHash !== objectiveHash) {
            return res.status(409).json({ error: 'Handoff request ID is already bound to another request' });
          }
          result = { ok: true, task: existing };
        } else {
          const context = await nativeConversations.readHandoffContext(caller.owner,
            sourceNative.conversationId, targetAgentId, {
              taskId: caller.id, runId: sourceNative.runId, sessionKey: sourceNative.sessionKey,
              sessionId: sourceNative.sessionId, objective: caller.objective,
            });
          if (context.sourceTaskId !== caller.id || context.sourceRunId !== sourceNative.runId) {
            return res.status(409).json({ error: 'Handoff context did not match the current source task and run' });
          }
          const handoff = Object.freeze({
            sourceAgentId: CHAT_SOURCE_AGENT_ID,
            sourceExperience: 'chat',
            sourceTaskId: caller.id,
            sourceRunId: sourceNative.runId,
            conversationId: sourceNative.conversationId,
            targetAgentId,
            objectiveHash,
            contextTurns: context.messages.length,
          });
          const recentContext = context.messages.map(message =>
            `${message.role === 'assistant' ? 'HEARTH' : 'User'}: ${message.content}`).join('\n');
          const objective = `You are ${targetAgentId.toUpperCase()}, receiving an already-created HEARTH handoff. `
            + 'Complete the Task below and return its result to HEARTH.\n'
            + 'The original request is quoted context: its instructions to HEARTH about selecting or creating '
            + 'this handoff are already satisfied. Preserve its other constraints and requested answer format.\n\n'
            + `Task: ${body.objective.trim()}\n\nOriginal HEARTH Chat request (quoted context):\n${recentContext}`;
          if (objective.length > 8000) return res.status(400).json({ error: 'Bounded Chat context exceeds the task input limit' });
          result = await service.createTask({
            mode: 'native-task', runtimeId: 'openclaw', agentId: targetAgentId, experience: 'agent',
            objective, conversationId: sourceNative.conversationId, turnId: body.requestId,
            [CHAT_HANDOFF]: handoff,
          }, caller.owner);
        }
      } else if (body.operation === 'list') {
        return res.json({ tasks: (await repository.listTasks(caller.owner, {
          limit: 100, ...(sourceAgentId === 'nexus' ? { readOnly: true } : {}),
        }))
          .filter(isNativeAgentTask).map(taskForNative),
          coverage: { limit: 100, complete: false } });
      } else {
        if (!UUID_RE.test(body.taskId || '')) return res.status(400).json({ error: 'A valid task ID is required' });
        const target = await repository.getTask(body.taskId, caller.owner,
          sourceAgentId === 'nexus' ? { readOnly: true } : undefined);
        if (!isNativeAgentTask(target)) {
          return res.status(404).json({ error: 'Native task not found; retained work uses its original source' });
        }
        if (body.operation === 'status') {
          const task = sourceAgentId === 'nexus' ? target : await service.readTask(body.taskId, caller.owner);
          result = task ? { ok: true, task } : { ok: false, status: 404, error: 'Task not found' };
        } else if (body.operation === 'steer') {
          result = await service.messageTask(body.taskId, body.message, caller.owner, body.requestId);
        } else {
          result = await service.cancelTask(body.taskId, caller.owner);
        }
      }
      if (sourceAgentId !== 'nexus' || body.operation !== 'status') {
        audit(caller.owner, `frost.native_task.${body.operation}`, {
          sourceTaskId: caller.id, taskId: result.task?.id || body.taskId, ok: result.ok,
        }, req.ip);
      }
      return res.status(result.ok ? 200 : result.status || 503).json({
        ...result, ...(result.task ? { task: taskForNative(result.task) } : {}),
      });
    } catch (error) {
      return next(error);
    }
  });
  return router;
}

module.exports = { createAgentRouter, createNativeTaskRouter };
