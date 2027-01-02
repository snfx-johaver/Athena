'use strict';

const { approvalEventsEnabled, runOpenclawAgentTurn, runOpenclawConversation, sessionKeyFor } = require('./openclawAgent');
const { conversationAdmission, PROTOCOL } = require('./openclawConversation');
const { activeFrostAgentId, isNativeAgentTask, nativeSessionOptions, validNativeBinding } =
  require('./nativeAgentMode');
const { resolveCopilotConfig } = require('./copilotIntegrationSettings');
const { UUID_RE } = require('../migrate/chatHistoryRepository');
const { greetingTemplate } = require('./frostGreetingTemplate');
const { classifyTurn, normalize, readWidgetRequest, READ_REASONS } = require('./turnRouter');
const { followUpQuery } = require('./todoRequest');
const { widgetOpenIntent } = require('./widgetOpenIntent');
const { unavailable: readUnavailable } = require('./frostReadOnly');
const {
  handoverHoldingAnswer,
  localizeKeeperRecall,
  resolveResponseLanguage,
  responseLanguageFailure,
  responseLanguageInstruction,
  validateResponseLanguage,
} = require('./responseLanguage');
const { shouldRecall, buildKeeperRecallWorkContext, KEEPER_RECALL_TURN_TIMEOUT_MS } = require('./keeperChatContext');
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

const FOREGROUND_CAP_MS = 20000;

function timingCategory(objective, routeReason) {
  const text = String(objective || '').toLowerCase();
  if (routeReason === 'calendar-read' || /\b(?:calendar|agenda)\b/i.test(text)) return 'calendar';
  if (routeReason === 'clock' || /\b(?:time|clock|datum|date)\b/i.test(text)) return 'clock';
  if (routeReason === 'weather' || /\b(?:weather|weer|rain|forecast)\b/i.test(text)) return 'weather';
  if (routeReason === 'keeper-recall' || /\b(?:keeper|memory)\b/i.test(text)) return 'keeper';
  if (routeReason === 'household-temperature' || /\b(?:temperature|temperatuur|home state|licht|light|switch|cover|lock|sensor)\b/i.test(text)) return 'home-state';
  if (/\b(?:mail|email|e-mail)\b/i.test(text)) return 'mail';
  if (/\b(?:todo|task|to do)\b/i.test(text)) return 'todo';
  if (/\b(?:onedrive|one drive)\b/i.test(text)) return 'onedrive';
  if (/\b(?:web|search|fetch|research)\b/i.test(text)) return 'web';
  if (/\b(?:call history|calls?|phone)\b/i.test(text)) return 'call-history';
  if (routeReason === 'tool-or-multi-step') return 'delegation';
  return 'chat';
}

// Synthesised terminal result for turns answered without an OpenClaw run.
function directResult(text, runId, source, context, extra = {}) {
  try {
    context?.onLifecycleEvent?.({
      type: 'runtime.answer_delta', purpose: 'interactive_chat', callerComponent: 'openclawConversation',
      correlationId: runId, runtimeRunId: runId, sequence: 1, text: text.slice(0, 4096), replace: true,
      observedModelDelta: false,
    });
  } catch { /* the settled result still carries the text */ }
  if (source === 'foreground-cap' || source === 'foreground-handover') {
    return {
      protocol: PROTOCOL, ok: true, text, model: null, outcome: 'reply',
      nativeSubmission: { runId, state: 'terminal' },
      nativeOutcome: { status: 'reply_observed', runId, evidenceSource: source, delegation: { status: 'unavailable' } },
      effectVerification: 'unavailable', ...extra,
    };
  }
  return {
    protocol: 'athena-template-v1', ok: true, text, model: null, outcome: 'reply',
    answerSource: source, nativeSubmission: { runId, state: 'not_submitted' },
    effectVerification: 'unavailable', ...extra,
  };
}

function calendarResult(hit, runId, context, language, startedAt, appVersion) {
  const cacheStatus = ['hit', 'miss', 'unavailable'].includes(hit.cacheStatus) ? hit.cacheStatus : 'unknown';
  const stages = hit.calendarStages;
  console.log('[Frost] latency', JSON.stringify({ clock: 'server', unit: 'ms',
    turn: typeof runId === 'string' && UUID_RE.test(runId) ? runId : null, model: null,
    event: 'calendar_fast_path', category: 'calendar', language, ingress: 'chat',
    appVersion: typeof appVersion === 'string' ? appVersion : 'unavailable',
    elapsedMs: Math.max(0, Math.round(performance.now() - startedAt)), cacheStatus,
    ...(Number.isSafeInteger(stages?.calendarGetMs) && stages.calendarGetMs >= 0
      ? { calendarGetMs: stages.calendarGetMs } : {}),
    ...(Number.isSafeInteger(stages?.calendarRenderMs) && stages.calendarRenderMs >= 0
      ? { calendarRenderMs: stages.calendarRenderMs } : {}) }));
  return directResult(hit.text, runId, 'household-fast-path', context);
}

function logTurnMetadata(runId, telemetry) {
  console.log('[Frost] latency', JSON.stringify({ clock: 'server', unit: 'ms',
    turn: typeof runId === 'string' && UUID_RE.test(runId) ? runId : null, model: null,
    event: 'turn_metadata', ...telemetry }));
}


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
    async reconcileNativeTurn(task, context = {}, action = { kind: 'snapshot' }) {
      const native = task.repository_context.nativeAgent;
      if (!validNativeBinding(native)) return unsupported('reconcileNativeTurn', 'native_binding_unavailable');
      const scoped = Object.hasOwn(native, 'capabilityScope');
      // Historical native tasks predate the chat transport discriminator.
      const legacySnapshot = action.kind === 'snapshot' && !Object.hasOwn(native, 'transport');
      if (legacySnapshot && (!isNativeAgentTask(task) || typeof native.sessionSeed !== 'string'
          || !native.sessionSeed || native.sessionKey !== sessionKeyFor(native.sessionSeed, 'frost'))) {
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
        agentId: native.binding === 'forge-delivery-v1' ? 'forge' : native.agentId || 'frost',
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
      const classifiedTurn = classifyTurn(task.objective).reason;
      const todoFollowUp = classifiedTurn === 'chat' || classifiedTurn === 'tool-or-multi-step'
        ? followUpQuery(task.objective, native.dialogue, normalize) : null;
      const classifiedReason = todoFollowUp ? 'todo-read' : classifiedTurn;
      const remembering = classifiedReason === 'native-memory-remember';
      // Memory turns must not be answered by the widget, weather or clock shortcuts.
      const memoryTurnReason = remembering || classifiedReason === 'keeper-recall';
      const explicitWidget = remembering ? null : widgetOpenIntent(normalize(task.objective));
      const fixedWidgetReasons = {
        weather: 'weather', calendar: 'calendar-read', 'microsoft-todo': 'todo-read', lights: 'household-state',
      };
      const routeReason = READ_REASONS.has(classifiedReason) ? classifiedReason
        : explicitWidget?.kind === 'matched' && fixedWidgetReasons[explicitWidget.widgetId]
          || classifiedReason;
      const category = timingCategory(task.objective, routeReason);
      const previousOwnerTurn = Array.isArray(native.dialogue)
        ? [...native.dialogue].reverse().find(message => message?.role === 'user')?.content : '';
      const responseLanguage = resolveResponseLanguage(
        task.objective,
        previousOwnerTurn,
        context.currentTurnLanguage || native.responseLanguage,
      );
      logTurnMetadata(native.runId, {
        category,
        language: responseLanguage === 'en' || responseLanguage === 'nl' ? responseLanguage : 'unknown',
        ingress: 'unknown',
        version: typeof options.clientVersion === 'string' ? options.clientVersion : 'unavailable',
        status: 'unclassified',
        censored: false,
        requestToRouteMs: Number.isFinite(context.requestStartedAtMs)
          ? Math.max(0, Math.round(performance.now() - context.requestStartedAtMs))
          : null,
      });
      if (native.binding === 'forge-delivery-v1') {
        return unsupported('startNativeTurn', 'forge_legacy_dispatch_unavailable');
      }
      if (Object.hasOwn(native, 'capabilityScope') && (!isNativeAgentTask(task)
          || typeof native.sessionSeed !== 'string'
          || native.sessionKey !== sessionKeyFor(native.sessionSeed, 'frost'))) {
        return unsupported('startNativeTurn', 'native_scope_authority_unavailable');
      }
      const runtimeEnv = runtimeEnvironment(context.env || options.env || process.env);
      const quickTimeout = Number(runtimeEnv.OPENCLAW_FORGE_QUICK_TIMEOUT_MS || 600000);
      if ((native.envelope?.experience === 'code' || native.binding === 'forge-delivery-v1')
          && (!Number.isInteger(quickTimeout) || quickTimeout < 120000 || quickTimeout > 900000)) {
        return unsupported('startNativeTurn', 'forge_quick_timeout_invalid');
      }
      const foreground = native.executionMode !== 'background' && native.envelope?.experience !== 'code'
        && native.binding !== 'forge-delivery-v1';
      const chatRoot = foreground && ['frost', 'frost-mind'].includes(native.agentId)
        && !native.attachments?.length;
      const foregroundChatRoot = foreground && ['frost', 'frost-mind'].includes(native.agentId)
        && (native.binding === 'native-chat-turn-v1' || native.envelope?.experience === 'chat')
        && !native.attachments?.length && !native.chatHandoff && !task.parent_task_id
        && !Object.hasOwn(native, 'capabilityScope') && !task.repository_context.chatModel;
      const frostChatRoot = foregroundChatRoot;
      if (context.signal?.aborted) {
        return { ok: false, reason: 'client_gone', code: 'client_gone', summary: 'Conversation cancelled.' };
      }
      const emitHolding = async () => {
        try {
          await context.onLifecycleEvent?.({
            type: 'runtime.answer_delta', purpose: 'interactive_chat', callerComponent: 'openclawConversation',
            correlationId: native.runId, runtimeRunId: native.runId, sequence: 1,
            text: handoverHoldingAnswer(responseLanguage), replace: true, observedModelDelta: false, holding: true,
          });
        } catch { /* the original lookup remains authoritative */ }
      };
      const readRoot = ['frost', 'frost-mind'].includes(native.agentId);
      async function requestWidget(widgetId, reason) {
        if (typeof context.onLifecycleEvent !== 'function') return null;
        return context.onLifecycleEvent({
          type: 'runtime.progress', stage: 'presentation',
          code: reason === 'read-widget-request' ? 'fixed_read_presentation' : 'widget_open_presentation',
          safeSummary: 'Turn requested widget presentation',
          presentation: { type: 'widget.present', version: 1, widgetId,
            behavior: ['open', 'expand'], reason, ttlMs: 10000 },
        });
      }
      const widgetFailure = (kind, title) => responseLanguage === 'nl'
        ? kind === 'ambiguous' ? 'De widgetnaam is dubbelzinnig.'
          : title ? `De widget ${title} is niet beschikbaar.` : 'De gevraagde widget is niet beschikbaar.'
        : kind === 'ambiguous' ? 'The widget name is ambiguous.'
          : title ? `The ${title} widget is unavailable.` : 'The requested widget is unavailable.';
      if (readRoot && READ_REASONS.has(routeReason)) {
        const startedAt = performance.now();
        const eligibleRead = foreground && !native.attachments?.length && !native.chatHandoff && !task.parent_task_id
          && !Object.hasOwn(native, 'capabilityScope');
        const fixedRequest = eligibleRead && readWidgetRequest(task.objective);
        const widgetRequest = eligibleRead && explicitWidget;
        const fixedWidget = widgetRequest?.kind === 'matched'
          && fixedWidgetReasons[widgetRequest.widgetId] === routeReason;
        const readQuery = fixedRequest || fixedWidget ? ({
          weather: 'weather',
          'calendar-read': 'what is on my calendar',
          'todo-read': 'what is on my to do list',
        }[routeReason] || task.objective) : todoFollowUp || task.objective;
        const hit = eligibleRead && typeof options.readOnlyFastPath === 'function'
          ? await options.readOnlyFastPath({ reason: routeReason }, readQuery, {
            signal: context.signal, language: responseLanguage, waitForRefresh: true, onWaiting: emitHolding,
            voice: Boolean(native.talkRecovery),
          }) : null;
        if (context.signal?.aborted) {
          return { ok: false, reason: 'client_gone', code: 'client_gone', summary: 'Conversation cancelled.' };
        }
        const presentation = widgetRequest?.kind === 'matched'
          ? await requestWidget(widgetRequest.widgetId, 'read-widget-request') : null;
        const source = routeReason.startsWith('household-') || routeReason === 'calendar-read'
          ? 'household-fast-path' : `${routeReason}-fast-path`;
        let result = hit?.text ? hit : { text: readUnavailable(routeReason, responseLanguage) };
        if (widgetRequest && widgetRequest.kind !== 'matched') result = {
          ...result, text: `${result.text} ${widgetFailure(widgetRequest.kind)}`,
        };
        if (widgetRequest?.kind === 'matched' && !presentation?.ok) result = {
          ...result, text: `${result.text} ${widgetFailure('unavailable', widgetRequest.title)}`,
        };
        return routeReason === 'calendar-read'
          ? calendarResult(result, native.runId, context, responseLanguage, startedAt, options.clientVersion)
          : directResult(result.text, native.runId, source, context);
      }
      if (frostChatRoot && explicitWidget && routeReason === 'clock') {
        const hit = typeof options.clockFastPath === 'function'
          ? await options.clockFastPath(task.objective, { language: responseLanguage }) : null;
        if (context.signal?.aborted) {
          return { ok: false, reason: 'client_gone', code: 'client_gone', summary: 'Conversation cancelled.' };
        }
        const text = hit?.text || (responseLanguage === 'nl'
          ? 'Ik kan de tijd niet controleren.' : 'I cannot check the time.');
        const presentation = explicitWidget.kind === 'matched'
          ? await requestWidget(explicitWidget.widgetId, 'read-widget-request') : null;
        const suffix = presentation?.ok
          ? responseLanguage === 'nl' ? `Ik heb gevraagd om de widget ${explicitWidget.title} te openen.`
            : `I requested to open the ${explicitWidget.title} widget.`
          : widgetFailure(explicitWidget.kind, explicitWidget.title);
        return directResult(`${text} ${suffix}`, native.runId, 'clock-fast-path', context);
      }
      if (frostChatRoot && explicitWidget && routeReason !== 'keeper-recall') {
        if (explicitWidget.kind !== 'matched') {
          return directResult(widgetFailure(explicitWidget.kind), native.runId, 'widget-open-template', context);
        }
        const presentation = await requestWidget(explicitWidget.widgetId, 'widget-open-request');
        const text = presentation?.ok
          ? responseLanguage === 'nl' ? `Ik heb gevraagd om de widget ${explicitWidget.title} te openen.`
            : `I requested to open the ${explicitWidget.title} widget.`
          : widgetFailure('unavailable', explicitWidget.title);
        return directResult(text, native.runId, 'widget-open-template', context);
      }
      const greeting = chatRoot && native.binding === 'native-chat-turn-v1'
        && !native.chatHandoff && !Object.hasOwn(native, 'capabilityScope')
        && !task.parent_task_id && !task.repository_context.chatModel
        && greetingTemplate(task.objective, responseLanguage);
      if (greeting) {
        return {
          ok: true, text: greeting, model: null, protocol: 'athena-template-v1',
          answerSource: 'greeting-template-v1',
          nativeSubmission: { runId: native.runId, state: 'not_submitted' },
        };
      }
      if (frostChatRoot && !memoryTurnReason && typeof options.weatherFastPath === 'function') {
        const hit = await options.weatherFastPath(task.objective, {
          signal: context.signal, language: responseLanguage, waitForRefresh: true, onWaiting: emitHolding,
        });
        if (typeof hit?.text === 'string' && hit.text.trim()) {
          return directResult(hit.text, native.runId, 'weather-fast-path', context);
        }
      }
      if (foregroundChatRoot && !memoryTurnReason && typeof options.clockFastPath === 'function') {
        const hit = await options.clockFastPath(task.objective, { language: responseLanguage });
        if (typeof hit?.text === 'string' && hit.text.trim()) {
          return directResult(hit.text, native.runId, 'clock-fast-path', context);
        }
      }
      // "Remember …" is saved to native memory first; recall questions check it before Keeper.
      let memoryNote;
      let memoryRecall = false;
      if (frostChatRoot && options.nativeMemory) {
        const memoryTurn = await options.nativeMemory.turn(task.objective, responseLanguage);
        if (context.signal?.aborted) {
          return { ok: false, reason: 'client_gone', code: 'client_gone', summary: 'Conversation cancelled.' };
        }
        if (memoryTurn?.answer) {
          return directResult(memoryTurn.answer, native.runId, memoryTurn.source, context);
        }
        memoryNote = memoryTurn?.note;
        memoryRecall = Boolean(memoryTurn?.recall);
      }
      let keeperContext;
      let recallRemainingMs;
      if (frostChatRoot && shouldRecall(task.objective)) {
        const startedAt = Date.now();
        const recall = typeof options.keeperChatContext === 'function'
          ? await options.keeperChatContext(task.objective)
          : { status: 'unavailable', context: '' };
        if (context.signal?.aborted) {
          return { ok: false, reason: 'client_gone', code: 'client_gone', summary: 'Conversation cancelled.' };
        }
        recallRemainingMs = KEEPER_RECALL_TURN_TIMEOUT_MS - (Date.now() - startedAt);
        const frostSearchesMemory = memoryRecall && recall.status === 'empty' && recallRemainingMs > 0;
        if ((recall.status !== 'injected' || recallRemainingMs <= 0) && !frostSearchesMemory) {
          const source = recall.status === 'empty' && recallRemainingMs > 0
            ? 'keeper-recall-unknown' : 'keeper-recall-unavailable';
          const text = responseLanguage === 'nl' ? 'Ik weet het niet.'
            : responseLanguage === 'en' ? "I don't know." : '—';
          return directResult(text, native.runId, source, context);
        }
        if (!frostSearchesMemory && recall.answer) return directResult(localizeKeeperRecall(recall.answer, responseLanguage),
          native.runId, 'keeper-recall-template', context);
        if (!frostSearchesMemory) keeperContext = buildKeeperRecallWorkContext(recall);
      }
      const configuredCapMs = Number(options.foregroundCapMs ?? FOREGROUND_CAP_MS);
      const capMs = keeperContext
        ? Math.min(configuredCapMs > 0 ? configuredCapMs : KEEPER_RECALL_TURN_TIMEOUT_MS, recallRemainingMs)
        : configuredCapMs;
      const validateOutput = (chatRoot || native.executionMode === 'background')
        && (responseLanguage === 'en' || responseLanguage === 'nl');
      let pendingAnswerObserved = false;
      let pendingModelDeltaObserved = false;
      const turnResult = (options.runConversation || runOpenclawConversation)({
        env: runtimeEnv,
        dataDir: context.dataDir || options.dataDir,
        clientVersion: context.clientVersion || options.clientVersion,
        clientPackages: options.clientPackages,
        deviceStore: options.deviceStore,
        sessionId: native.sessionSeed,
        ...nativeSessionOptions(native),
        reservedRunId: native.runId,
        experienceEnvelope: native.envelope,
        ...(keeperContext ? { keeperContext } : {}),
        ...(memoryNote ? { memoryNote } : {}),
        ...(native.executionMode === 'background' ? { backgroundTask: true } : {}),
        ...(native.envelope?.experience === 'code' || native.binding === 'forge-delivery-v1'
          ? { timeoutMs: quickTimeout } : {}),
        ...(Object.hasOwn(native, 'capabilityScope') ? { capabilityScope: native.capabilityScope } : {}),
        nativeToolDiscovery: true,
        requireNativeAdmission: true,
        checkNativeAdmission: hello => options.nativeAgentAdmission(task, { hello }),
        agentId: native.binding === 'forge-delivery-v1' ? 'forge' : native.agentId || 'frost',
        model: task.repository_context.chatModel,
        ...(native.attachments?.length ? { attachments: native.attachments } : {}),
        signal: context.signal,
        onLifecycleEvent: event => {
          if (validateOutput && event?.type === 'runtime.answer_delta') {
            if (event.purpose === 'interactive_chat'
                && event.callerComponent === 'openclawConversation'
                && event.correlationId === native.runId && event.runtimeRunId === native.runId
                && Number.isSafeInteger(event.sequence) && typeof event.text === 'string'
                && event.text.length > 0 && event.text.length <= 4096 && typeof event.replace === 'boolean') {
              pendingAnswerObserved = true;
              pendingModelDeltaObserved ||= event.observedModelDelta === true;
            }
            return;
          }
          return context.onLifecycleEvent?.(event);
        },
        onLifecycleError: context.onLifecycleError,
        onNativeRequest: context.onNativeRequest,
        collectToolAudit: true,
        synthesizeToolResults: options.synthesizeToolResults,
        routeCompletedAtMs: Date.now(),
        messages: [
          { role: 'system', content: responseLanguageInstruction(responseLanguage) },
          { role: 'user', content: task.objective },
        ],
      });
      const turn = validateOutput ? Promise.resolve(turnResult).then(async result => {
        if (result?.ok !== true || typeof result.text !== 'string' || !result.text.trim()) return result;
        const validation = validateResponseLanguage(result?.text, responseLanguage);
        if (!['mismatch', 'bilingual'].includes(validation.status)) {
          // Buffered drafts can differ from the cleaned final answer; replaying
          // them as speech would make that correction an audible revision.
          if (pendingAnswerObserved && result.text.length <= 4096) {
            await context.onLifecycleEvent?.({
              type: 'runtime.answer_delta',
              purpose: 'interactive_chat',
              callerComponent: 'openclawConversation',
              correlationId: native.runId,
              runtimeRunId: native.runId,
              sequence: 1,
              text: result.text,
              replace: true,
              observedModelDelta: pendingModelDeltaObserved,
            });
          }
          return { ...result, responseLanguageValidation: validation.status };
        }
        const text = responseLanguageFailure(responseLanguage);
        await context.onLifecycleEvent?.({
          type: 'runtime.answer_delta',
          purpose: 'interactive_chat',
          callerComponent: 'openclawConversation',
          correlationId: native.runId,
          runtimeRunId: native.runId,
          sequence: 1,
          text,
          replace: true,
          observedModelDelta: pendingModelDeltaObserved,
        });
        return {
          ...result,
          ok: false,
          reason: 'response_language_unverified',
          code: 'response_language_unverified',
          stage: 'response_language',
          summary: text,
          text,
          responseLanguageValidation: validation.status,
        };
      }) : turnResult;
      let handoverEmittedAtMs = null;
      if (foreground && capMs > 0) {
        try {
          handoverEmittedAtMs = performance.now();
          await context.onLifecycleEvent?.({
            type: 'runtime.answer_delta',
            purpose: 'interactive_chat',
            callerComponent: 'openclawConversation',
            correlationId: native.runId,
            runtimeRunId: native.runId,
            sequence: 1,
            text: handoverHoldingAnswer(responseLanguage),
            replace: true,
            holding: true,
            observedModelDelta: false,
          });
        } catch { /* the original run remains authoritative */ }
      }
      return Promise.resolve(turn).then(result => {
        if (handoverEmittedAtMs !== null) {
          console.log('[Frost] latency', JSON.stringify({
            clock: 'server', unit: 'ms',
            turn: typeof native.runId === 'string' && UUID_RE.test(native.runId) ? native.runId : null,
            model: null,
            event: 'holding_to_native_final',
            elapsedMs: Math.max(0, Math.round(performance.now() - handoverEmittedAtMs)),
            status: result?.ok === true ? 'resolved' : 'failed',
            boundaryKind: 'native_promise_resolution',
            censored: false,
            ingress: 'unknown',
          }));
        }
        return result;
      });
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
      const result = await (options.runAgentTurn || runOpenclawAgentTurn)({
        env: runtimeEnv,
        dataDir: context.dataDir || options.dataDir,
        clientVersion: context.clientVersion || options.clientVersion,
        clientPackages: options.clientPackages,
        deviceStore: options.deviceStore,
        sessionId: task.correlation_id || task.id,
        agentId: activeFrostAgentId(task.agent_id),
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
            content: 'Return only a JSON object with exactly status and summary. '
              + 'status must be fulfilled, blocked or unavailable. summary contains the complete user-facing result, preserving Markdown line breaks. '
              + 'fulfilled means the requested objective was actually achieved with the required evidence, not merely that the runtime finished. '
              + 'Use blocked for authorization, scope or policy denial; unavailable for missing capability or unreachable service. '
              + 'Never label an inability, deferred promise, or unverified live state as fulfilled.',
          }] : []),
          ...(responsePolicyDetails ? [responsePolicyDetails] : []),
          { role: 'user', content: executionPrompt(task, serialization) },
        ],
      });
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
      sessionId: native.sessionSeed, reservedRunId: native.runId, agentId: native.agentId || 'frost',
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
