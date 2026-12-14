'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createAgentRouter, createNativeTaskRouter } = require('../lib/agentRouter');
const { createAgentFabricRepository } = require('../migrate/agentFabricRepository');
const { createAgentFabric } = require('../lib/agentFabric');
const { createNativeConversations } = require('../lib/nativeConversations');
const { createAgentDispatcher } = require('../lib/jobs/agentDispatch');
const { createOpenClawRuntimeAdapter } = require('../lib/agentRuntimeAdapters');
const { nativeAgentContext, nativeAgentModeEnabled, ORIGIN } = require('../lib/nativeAgentMode');
const { bindNativePresentation } = require('../lib/nativeAgentPresentation');
const { sessionKeyFor } = require('../lib/openclawAgent');
const { METHODS } = require('../lib/openclawConversation');
const { normalize: normalizeAttachments, MAX_TOTAL_BYTES } = require('../public/js/frost/nativeAttachments');

const conversationId = crypto.randomUUID();
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
let passed = 0;
const nativeActionToken = 'native-action-fixture'.padEnd(32, '0');
const scoutActionToken = 'scout-action-fixture'.padEnd(32, '0');
const serverSource = read('server.js');
const runtimeAuth = vm.runInNewContext(serverSource.slice(
  serverSource.indexOf('function frostActionRuntimeToken('),
  serverSource.indexOf('function frostKnowledgeToken('),
) + '\nrequireFrostActionRuntime;', {
  crypto, Buffer, logger: { security() {} }, process: { env: {
    FROST_OPENCLAW_ACTION_TOKEN: nativeActionToken, FROST_SCOUT_ACTION_TOKEN: scoutActionToken,
  } },
});
async function check(name, run) {
  await run();
  console.log(`ok ${name}`);
  passed++;
}

function routeFixture({ enabled = true, admitted = true, handoffSource = false, modelQueue = false,
  defaultAgentId = 'main', targetPrimary = 'ollama/qwen3.8:27b-q4_K_M',
  holdTaskExecutions = false, handoffContextGate } = {}) {
  const tasks = new Map();
  const queued = [];
  const inputs = new Map();
  const steering = [];
  const executedModels = [];
  const finishes = new Map();
  const modelCalls = [];
  const nativeAudits = [];
  const taskReads = [];
  const localModel = 'ollama/qwen3.8:27b-q4_K_M';
  const sourceAgentId = handoffSource ? 'hearth' : 'main';
  const sourceSessionKey = `agent:${sourceAgentId}:fixture`;
  const sourceSessionId = `physical-${sourceAgentId}-session`;
  const env = { SNFX_NATIVE_AGENT_MODE_ENABLED: String(enabled) };
  const nativeConversations = {
    async readHandoffContext(owner, id, targetAgentId, source) {
      if (owner !== 'alice' || id !== conversationId
          || !['atlas', 'envoy', 'curator', 'nexus'].includes(targetAgentId)) {
        throw Object.assign(new Error('Handoff context unavailable'), { status: 409 });
      }
      if (handoffContextGate) await handoffContextGate();
      return { conversationId: id, sessionKey: 'agent:hearth:fixture',
        sessionId: 'physical-hearth-session', sourceAgentId: 'hearth',
        sourceTaskId: source.taskId, sourceRunId: source.runId,
        messages: [{ role: 'user', content: source.objective.trim() }] };
    },
  };
  const repository = {
    async getTaskByCorrelation(owner, correlation) {
      return [...tasks.values()].find(task => task.owner === owner && task.correlation_id === correlation);
    },
    async getTask(id, owner, options) {
      taskReads.push({ kind: 'get', owner, options });
      const task = tasks.get(id);
      return task && (!owner || task.owner === owner) ? task : null;
    },
    async getNativeSourceTask(sessionKey, runId) {
      return [...tasks.values()].find(task => task.status === 'running'
        && task.repository_context?.nativeAgent?.sessionKey === sessionKey
        && task.repository_context?.nativeAgent?.runId === runId);
    },
    async listTasks(owner, filters = {}) {
      taskReads.push({ kind: 'list', owner, filters });
      return [...tasks.values()].filter(task => task.owner === owner
        && (!filters.chatHandoffConversationId
          || task.repository_context?.nativeAgent?.chatHandoff?.conversationId === filters.chatHandoffConversationId)
        && (!filters.chatHandoffBeforeTaskId || task.id < filters.chatHandoffBeforeTaskId))
        .filter(task => !filters.agentChoiceConversationId
          || task.repository_context?.nativeAgent?.conversationId === filters.agentChoiceConversationId
            && task.agent_id === filters.agentChoiceAgentId
            && task.repository_context.nativeAgent.executionMode === 'background'
            && task.repository_context.nativeAgent.envelope?.experience === 'agent'
            && !task.repository_context.nativeAgent.chatHandoff
            && (!filters.agentChoiceBeforeTaskId || task.id < filters.agentChoiceBeforeTaskId))
        .sort((a, b) => b.id.localeCompare(a.id)).slice(0, filters.limit || 100);
    },
    async acknowledgeChatHandoffReport(owner, taskId, id, correlationId) {
      const task = tasks.get(taskId);
      if (!task || task.owner !== owner || task.correlation_id !== correlationId
          || task.repository_context.nativeAgent.chatHandoff.conversationId !== id
          || !['completed', 'failed', 'cancelled'].includes(task.status)) return false;
      task.repository_context.chatHandoffReportReceipt ||= { conversationId: id, correlationId };
      return true;
    },
    async claimTaskMessage(taskId, owner, messageId, fingerprint) {
      const key = `${taskId}:${messageId}`;
      if (inputs.has(key)) return { ...inputs.get(key), created: false };
      if (tasks.get(taskId)?.owner !== owner || tasks.get(taskId)?.status !== 'running') return null;
      const input = { fingerprint, created: true };
      inputs.set(key, input);
      return input;
    },
    async finishTaskMessage(taskId, messageId, _fingerprint, result) {
      inputs.get(`${taskId}:${messageId}`).result = result;
    },
    async addEvent(input) { return input; },
    async markNativeLocalModelQueued(id, activity) {
      const task = tasks.get(id);
      if (task?.status !== 'queued') return null;
      task.current_activity = activity;
      return task;
    },
    async updateQueuedNativeTaskModel(id, owner, activity, expectedModel, model, pendingOnly = false) {
      const task = tasks.get(id);
      if (task?.owner !== owner || task.status !== 'queued' || task.current_activity !== activity
          || task.repository_context.chatModel !== expectedModel
          || pendingOnly && task.repository_context.nativeAgent.modelChoice !== 'pending') return null;
      task.repository_context.chatModel = model;
      task.repository_context.nativeAgent.modelChoice = 'selected';
      task.current_activity = 'Model selected; waiting for dispatch';
      return task;
    },
    async createTask(input) {
      const handoff = input.repositoryContext?.nativeAgent?.chatHandoff;
      if (handoff) {
        const source = tasks.get(handoff.sourceTaskId);
        if (!source || source.status !== 'running' || source.owner !== input.owner
            || source.repository_context.nativeAgent.runId !== handoff.sourceRunId) return null;
      }
      const task = {
        id: crypto.randomUUID(), owner: input.owner, objective: input.objective,
        agent_id: input.agentId, runtime_id: input.runtimeId, status: 'queued',
        repository_context: input.repositoryContext, correlation_id: input.correlationId,
        capability_profiles: input.capabilityProfiles,
      };
      tasks.set(task.id, task);
      return task;
    },
  };
  const modelConversations = createNativeConversations({
    repository: { async getMetadata(owner, id) {
      return owner === 'alice' && id === conversationId ? {
        native_agent_id: sourceAgentId, native_session_key: sourceSessionKey,
        native_session_id: sourceSessionId,
      } : null;
    } },
    connect: async () => ({ methods: ['agents.list', 'sessions.describe', 'config.get'], stop() {},
      async request(method) {
        modelCalls.push(method);
        if (method === 'sessions.describe') return { session: {
          agentId: sourceAgentId, key: sourceSessionKey, sessionId: sourceSessionId,
          modelProvider: 'ollama', model: 'source-chat:4b',
        } };
        if (method === 'agents.list') return { defaultId: defaultAgentId,
          agents: [{ id: 'main' }, { id: 'hearth' }, { id: 'nexus' }, { id: 'atlas' }] };
        if (method === 'config.get') return { valid: true, config: { agents: {
          defaults: { model: 'ollama/source-chat:4b' },
          list: [{ id: 'hearth', model: 'ollama/source-chat:4b' },
            { id: 'nexus', model: { primary: targetPrimary } }, { id: 'atlas', model: localModel }],
        } } };
        throw new Error('Unexpected model resolver method');
      },
    }),
  });
  const service = createAgentFabric({
    repository, env,
    readConversation: async (owner, id) => owner === 'alice' && id === conversationId
      ? handoffSource || modelQueue ? { mode: 'agent', provider: 'openclaw', native_agent_id: sourceAgentId,
        native_session_key: sourceSessionKey,
        native_session_id: sourceSessionId } : { mode: 'agent' } : null,
    ...(modelQueue ? { resolveQuickModel: (owner, id, targetAgentId) => targetAgentId
      ? modelConversations.configuredAgentModel(owner, id, targetAgentId)
      : modelConversations.conversationModel(owner, id) } : {}),
    validateModel: async model => ({ ok: model === 'fixture-model'
      || modelQueue && [localModel, 'ollama/source-chat:4b', 'github-copilot/frontier-fixture'].includes(model),
    status: 400, error: 'Invalid model' }),
    adapters: new Map([['openclaw', {
      capabilities: { supportsConversation: true },
      async sendMessage(task, message, messageId) {
        steering.push({ taskId: task.id, message, messageId });
        return { ok: true, steering: { status: 'accepted', receiptPersisted: true,
          runId: task.repository_context.nativeAgent.runId, inputId: messageId } };
      },
      async admitNativeTurn(task) {
        if (!admitted) return { ok: false, status: 409, error: 'Fixture admission unavailable' };
        const native = task.repository_context.nativeAgent;
        return { ok: true, ...(native.capabilityScope ? { nativeScopeAvailability: {
          version: 1, capability: 'agents.capability_scope.v1', scope: native.capabilityScope,
          runId: native.runId, sessionKey: native.sessionKey,
          server: { buildId: 'fixture', bootId: 'fixture', connId: 'fixture' },
        } } : {}) };
      },
    }]]),
  });
  const dispatcher = modelQueue ? createAgentDispatcher({ nativeQueuePollMs: 5, service: {
    ...service,
    async recoverStaleTasks() {},
    async canDispatchTask(id) { return tasks.get(id)?.status === 'queued'; },
    async executeTask(id) {
      const task = tasks.get(id);
      task.status = 'running';
      executedModels.push({ id, model: task.repository_context.chatModel });
      if (holdTaskExecutions && task.repository_context.nativeAgent.executionMode === 'background') {
        await new Promise(resolve => finishes.set(id, resolve));
      }
    },
  } }) : { async enqueue(id) { queued.push(id); } };
  service.setDispatcher(dispatcher);
  if (modelQueue) dispatcher.start();
  const readConversation = (owner, id) => owner === 'alice' && id === conversationId
    ? handoffSource || modelQueue
      ? { mode: 'agent', provider: 'openclaw', native_agent_id: sourceAgentId } : { mode: 'agent' } : null;
  const router = createAgentRouter({ service, repository, readConversation, audit() {} });
  const nativeRouter = createNativeTaskRouter({ service, repository, nativeConversations,
    audit(...args) { nativeAudits.push(args); },
    requireToken: runtimeAuth,
    writeLimiter(_req, _res, next) { next(); } });
  return {
    tasks, queued, service, steering, dispatcher, executedModels, modelCalls, localModel, finishes, nativeAudits, taskReads,
    native(body, authenticated = true, token = nativeActionToken) {
      return new Promise((resolve, reject) => {
        const res = {
          statusCode: 200, set() { return this; },
          status(code) { this.statusCode = code; return this; },
          json(payload) { resolve({ status: this.statusCode, ...payload }); },
        };
        nativeRouter.handle({ method: 'POST', url: '/', body,
          headers: authenticated ? { authorization: `Bearer ${token}` } : {} }, res,
        error => reject(error || new Error('Native task endpoint did not respond')));
      });
    },
    get(id, query = {}, owner = 'alice') {
      return new Promise((resolve, reject) => {
        const res = {
          statusCode: 200,
          set() { return this; },
          status(code) { this.statusCode = code; return this; },
          json(payload) { resolve({ status: this.statusCode, ...payload }); },
        };
        router.handle({ method: 'GET', url: '/tasks/' + id, query, session: { username: owner } }, res,
          error => reject(error || new Error('The task receipt route did not respond')));
      });
    },
    handoffReports(id, owner = 'alice', cursor) {
      return new Promise((resolve, reject) => {
        const res = {
          statusCode: 200, set() { return this; },
          status(code) { this.statusCode = code; return this; },
          json(payload) { resolve({ status: this.statusCode, ...payload }); },
        };
        router.handle({ method: 'GET', url: '/tasks/chat-handoff-reports?conversationId=' + id,
          query: { conversationId: id, ...(cursor !== undefined ? { cursor } : {}) },
          session: { username: owner } }, res,
        error => reject(error || new Error('Chat handoff report route did not respond')));
      });
    },
    acknowledgeReport(taskId, correlationId, owner = 'alice') {
      return new Promise((resolve, reject) => {
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; },
          json(payload) { resolve({ status: this.statusCode, ...payload }); } };
        router.handle({ method: 'POST', url: '/tasks/' + taskId + '/chat-report-receipt',
          body: { conversationId, correlationId }, session: { username: owner } }, res,
        error => reject(error || new Error('Report receipt route did not respond')));
      });
    },
    selectModel(taskId, model, owner = 'alice') {
      return new Promise((resolve, reject) => {
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; },
          json(payload) { resolve({ status: this.statusCode, ...payload }); } };
        router.handle({ method: 'POST', url: '/tasks/' + taskId + '/model',
          body: { model }, session: { username: owner } }, res,
        error => reject(error || new Error('Model choice route did not respond')));
      });
    },
    post(body, owner = 'alice') {
      return new Promise((resolve, reject) => {
        const res = {
          statusCode: 200,
          status(code) { this.statusCode = code; return this; },
          json(payload) { resolve({ status: this.statusCode, ...payload }); },
        };
        router.handle({ method: 'POST', url: '/tasks', session: { username: owner }, body }, res,
          error => reject(error || new Error('The actual task route did not respond')));
      });
    },
  };
}

function nativeInput(objective) {
  return {
    mode: 'native-agent', runtimeId: 'openclaw', agentId: 'grid',
    conversationId, turnId: crypto.randomUUID(), objective, model: 'fixture-model',
  };
}

function runtimeFixture({ tool = 'presentation_present_widget', wrongRun = false, wrongSession = false, toolError = false,
  presentationType = 'widget.present',
  attempts = 1, unavailable = false, modelMismatch = false, wrongChatRun = false, deferred = false } = {}) {
  const calls = [];
  const connections = [];
  const lifecycle = [];
  const sessionId = crypto.randomUUID();
  const task = {
    id: crypto.randomUUID(), correlation_id: crypto.randomUUID(), agent_id: 'main', runtime_id: 'openclaw',
    objective: 'Return exactly OK and nothing else', repository_context: {
      nativeAgent: { origin: ORIGIN, sessionSeed: 'inert-native-fixture', runId: crypto.randomUUID() },
    },
  };
  task.repository_context.nativeAgent.sessionKey = sessionKeyFor('inert-native-fixture');
  const presentation = { type: presentationType, version: 1, widgetId: 'clock',
    ...(presentationType === 'widget.present' ? { behavior: ['open', 'focus'] } : {}),
    reason: 'runtime-request', source: 'openclaw',
    requestId: 'model-supplied-request', taskId: 'model-task', runId: 'model-run', ttlMs: 10000 };
  class GatewayClient {
    constructor(options) { this.options = options; connections.push(options); }
    start() {
      this.options.onHelloOk({
        type: 'hello-ok', server: { buildId: 'fixture', bootId: 'fixture', connId: 'fixture' },
        auth: { role: 'operator', scopes: ['operator.read', 'operator.write', 'operator.approvals'] },
        features: { methods: METHODS },
      });
    }
    async request(method, params) {
      calls.push({ method, params });
      if (method === 'sessions.describe') return {
        session: { key: params.key, sessionId, lifecycleRevision: 'fixture-revision' },
      };
      if (method === 'sessions.patch') return {
        ok: true, key: params.key, entry: { sessionId,
          ...(params.model ? { modelOverride: modelMismatch ? 'wrong-model' : params.model.split('/').slice(1).join('/') || params.model,
            providerOverride: params.model.includes('/') ? params.model.split('/')[0] : undefined } : {}),
        },
      };
      if (method === 'chat.history') return { messages: [] };
      if (method === 'sessions.messages.subscribe') return {
        subscribed: true, key: params.key, agentId: 'main',
        approvalReplay: { sessionKey: params.key, updatedAtMs: 1, truncated: false, approvals: [] },
      };
      if (method === 'sessions.messages.unsubscribe') return { ok: true };
      if (method === 'sessions.list') return {
        sessions: [], count: 0, totalCount: 0, hasMore: false, nextOffset: null,
      };
      if (method === 'agent' || method === 'chat.send') {
        for (let attempt = 0; attempt < attempts; attempt++) {
          for (const [offset, phase] of [[1, 'start'], [2, 'result'], [2, 'result']]) {
            this.options.onEvent({ event: 'agent', payload: {
              runId: wrongRun ? 'foreign-run' : params.idempotencyKey, sessionKey: wrongSession ? 'foreign' : params.sessionKey,
              sessionId, seq: attempt * 2 + offset, stream: 'tool', data: {
                phase, name: deferred ? 'tool_call' : tool, toolCallId: `fixture-call-${attempt}`, isError: toolError,
                ...(phase === 'start' ? { args: { widgetId: 'clock' } }
                  : { result: { details: deferred ? { tool: { id: `openclaw:plugin:${tool}`, name: tool },
                    result: { details: unavailable ? { ok: false, error: 'capability_unavailable' } : { presentation } } }
                    : unavailable ? { ok: false, error: 'capability_unavailable' } : { presentation } } }),
              },
            } });
          }
        }
        this.options.onEvent({ event: 'chat', payload: { state: 'final', seq: 1,
          runId: wrongChatRun ? 'foreign-run' : params.idempotencyKey, sessionKey: params.sessionKey,
          message: { content: [{ type: 'text', text: '**Native-owned answer**\n\nNo SNFX receipt.' }] } } });
        return { status: 'started', runId: params.idempotencyKey };
      }
      if (method === 'agent.wait') return {
        runId: params.runId, status: 'ok',
        terminalReply: { disposition: 'visible', text: '**Native-owned answer**\n\nNo SNFX receipt.' },
      };
      if (method === 'audit.list') return { events: [], hasMore: false };
      throw new Error(`Unexpected fixture RPC: ${method}`);
    }
    stop() {}
    async stopAndWait() {}
  }
  const adapter = createOpenClawRuntimeAdapter({
    env: { OPENCLAW_GATEWAY_URL: 'ws://inert-fixture', OPENCLAW_GATEWAY_PASSWORD: 'fixture',
      OPENCLAW_AGENT_TIMEOUT_MS: '30' },
    clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 },
    deviceStore: { loadOrCreateDeviceIdentity: () => ({}) },
    nativeAgentAdmission: async () => ({ ok: true }),
  });
  return { task, calls, connections, lifecycle, async run() {
    return adapter.startNativeTurn(task, { onLifecycleEvent: async event => lifecycle.push(event) });
  } };
}

async function voiceControl(source, native = true, bridgeAvailable = true, status = 'completed') {
  const start = source.indexOf('  async _doChat(userText) {');
  const end = source.indexOf('\n  // ---- HTTP TTS', start);
  assert(start > 0 && end > start, 'actual voice turn must be extracted');
  const spoken = [];
  const errors = [];
  const legacy = [];
  const context = vm.createContext({
    window: {
      SNFXNativeAgentModeEnabled: native, SNFXFrostChatRouteSelection: { mode: 'agent', provider: 'openclaw' },
      FrostSourcePolicy: { sourceRequestPolicy: () => ({ publicOnly: false }) },
    },
    AbortController, console: { error() {} }, recordVoiceActivity() {},
    voiceChatFailureMessage: err => err.message,
  });
  const Controller = vm.runInContext(`(class Controller { ${source.slice(start, end)} })`, context);
  const controller = new Controller();
  Object.assign(controller, {
    config: {}, beginPendingModelTurn: () => ({ interrupted: false, finish() {} }),
    tryWidgetTask() { legacy.push('widget'); throw new Error('Legacy widget called'); },
    tryBrowserTask() { legacy.push('browser'); throw new Error('Legacy browser called'); },
    tryAgentTask: () => bridgeAvailable ? Promise.resolve({ status, result_summary: 'Native voice answer.' }) : null,
    _setState() {}, _setStates() {}, onError: error => errors.push(error),
    _continueConversation: () => true, resumeListening() {},
    _createStreamingSpeech: () => ({ feed: text => spoken.push(text), async finish() {} }),
  });
  await controller._doChat('Open the weather widget and explain it');
  return { spoken, errors, legacy };
}

async function voiceTransportControl(source, native) {
  const realtime = source.match(/  async startRealtimeSession\([^)]*\) \{[\s\S]*?\n  \}/);
  const barge = source.match(/  _armHttpBargeIn\(\) \{[\s\S]*?\n  \}/);
  assert(realtime && barge, 'actual voice transport gates must be extractable');
  let connections = 0;
  const recordings = [];
  const context = vm.createContext({
    window: {
      location: { protocol: 'https:', host: 'fixture.invalid' },
      SNFXNativeAgentModeEnabled: native, SNFXFrostChatRouteSelection: { mode: 'agent', provider: 'openclaw' },
    },
    WebSocket: class { constructor() { connections++; } }, console: { log() {} },
  });
  const Controller = vm.runInContext(`(class Controller { ${realtime[0]}\n${barge[0]} })`, context);
  const controller = new Controller();
  Object.assign(controller, {
    config: { OPENCLAW_BROWSER_TALK: true }, conversationActive: true,
    startRecording: async options => recordings.push(options || {}),
    _pauseTriggerSources() {},
  });
  await controller.startRealtimeSession();
  controller._armHttpBargeIn();
  return { connections, recordings };
}

(async () => {
  await check('bounded Chat report pages never ask queue questions and revisit late results despite new arrivals', async () => {
    const f = routeFixture({ handoffSource: true });
    const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    for (let n = 1; n <= 205; n++) {
      f.tasks.set(id(n), {
        id: id(n), owner: 'alice', correlation_id: id(n), status: 'queued',
        current_activity: 'Waiting for local model slot', repository_context: {
          chatModel: 'ollama/fixture', nativeAgent: { modelChoice: 'pending',
            envelope: { experience: 'agent' }, chatHandoff: {
              sourceAgentId: 'hearth', sourceExperience: 'chat', conversationId, targetAgentId: 'nexus',
            } },
        },
      });
    }
    const first = await f.handoffReports(conversationId);
    assert.deepEqual(first.choices, [], 'even retained pending Chat tasks cannot ask a local/frontier question');
    assert.equal(first.coverage.taskIds.length, 100);
    assert.equal(first.coverage.complete, false);
    assert.equal(first.coverage.nextCursor, id(106));
    f.tasks.set(id(206), { ...f.tasks.get(id(205)), id: id(206) });
    const second = await f.handoffReports(conversationId, 'alice', first.coverage.nextCursor);
    const third = await f.handoffReports(conversationId, 'alice', second.coverage.nextCursor);
    assert.equal(second.coverage.taskIds.length, 100);
    assert.deepEqual(second.choices, []);
    assert.deepEqual(third.choices, []);
    assert.deepEqual(third.coverage.taskIds, [5, 4, 3, 2, 1].map(id));
    assert.equal(third.coverage.nextCursor, null);
    assert.equal(third.coverage.complete, true);
    f.tasks.get(id(1)).status = 'completed';
    const restart = await f.handoffReports(conversationId);
    const middle = await f.handoffReports(conversationId, 'alice', restart.coverage.nextCursor);
    const last = await f.handoffReports(conversationId, 'alice', middle.coverage.nextCursor);
    assert.equal(last.reports[0].taskId, id(1), 'the next sweep sees a late terminal result');
    assert.equal((await f.acknowledgeReport(id(1), id(1), 'bob')).status, 404);
    assert.equal((await f.acknowledgeReport(id(1), id(2))).status, 404);
    assert.equal((await f.acknowledgeReport(id(2), id(2))).status, 404, 'queued work cannot be acknowledged');
    assert.equal((await f.acknowledgeReport(id(1), id(1))).delivered, true);
    assert.equal((await f.acknowledgeReport(id(1), id(1))).delivered, true, 'exact receipt retries are idempotent');
    const acknowledged = await f.handoffReports(conversationId, 'alice', middle.coverage.nextCursor);
    assert.deepEqual(acknowledged.reports, [], 'server delivery survives client receipt eviction or reload');
    assert.equal((await f.handoffReports(conversationId, 'bob', first.coverage.nextCursor)).status, 404);
    assert.equal((await f.handoffReports(conversationId, 'alice', 'invalid')).status, 400);
  });
  await check('native task tool starts isolated durable work through the actual API and never routes UI intent', async () => {
    const { registerTaskTools } = await import('../integrations/openclaw/snfx-board-publisher/task-tools.mjs');
    const f = routeFixture();
    const parent = (await f.post(nativeInput('Do some long research, and keep talking'))).task;
    f.tasks.get(parent.id).status = 'running';
    const native = parent.repository_context.nativeAgent;
    let current = true;
    const context = { agentId: 'main', sessionKey: native.sessionKey, sessionId: 'physical-parent',
      assertInvocationCurrent() { if (!current) throw new Error('Revoked'); } };
    const hookContext = { ...context, runId: native.runId };
    let factory;
    const bodies = [];
    registerTaskTools({ registerTool(value) { factory = value; } }, {
      endpoint: 'https://fixture.invalid/api/frost/boards', token: nativeActionToken,
      fetchImpl: async (url, init) => {
        assert.equal(url.pathname, '/api/frost/native-tasks');
        const body = JSON.parse(init.body);
        bodies.push(body);
        const response = await f.native(body, true, init.headers.authorization.slice(7));
        return { ok: response.status < 400, json: async () => response };
      },
    });
    const tool = factory.create(context);
    async function invoke(params, toolCallId) {
      const prepared = tool.prepareBeforeToolCallParams(params, { toolCallId, hookContext });
      const final = tool.finalizeBeforeToolCallParams(params, prepared);
      return tool.execute(toolCallId, final);
    }
    const params = { operation: 'start', objective: 'Research the requested public sources' };
    const created = (await invoke(params, 'start-call')).details;
    assert.equal(created.ok, true, JSON.stringify(created));
    const child = f.tasks.get(created.task.id);
    assert.equal(created.task.repository_context, undefined, 'native results never expose private task context');
    assert.notEqual(child.repository_context.nativeAgent.sessionKey, native.sessionKey);
    assert.equal(child.repository_context.nativeAgent.executionMode, 'background');
    assert.equal(child.repository_context.chatModel, 'fixture-model');
    assert.equal((await invoke(params, 'start-call')).details.task.id, child.id,
      'same native call identity returns its durable task without replay');
    const legacyId = crypto.randomUUID();
    f.tasks.set(legacyId, { id: legacyId, owner: 'alice', runtime_id: 'scout',
      status: 'completed', repository_context: {}, result_summary: 'retained non-native evidence' });
    const listed = (await invoke({ operation: 'list' }, 'list-call')).details;
    assert.ok(listed.tasks.some(task => task.id === child.id));
    assert.equal(listed.tasks.some(task => task.id === legacyId), false);
    assert.equal((await invoke({ operation: 'status', taskId: legacyId }, 'legacy-call')).isError, true);
    assert.equal(f.queued.length, 2);
    assert.equal((await f.post(nativeInput('Another conversational turn'))).status, 202);
    f.tasks.get(child.id).status = 'running';
    const steered = await invoke({ operation: 'steer', taskId: child.id, message: 'Keep it concise' }, 'steer-call');
    assert.equal(steered.details.steering.status, 'accepted');
    await invoke({ operation: 'steer', taskId: child.id, message: 'Keep it concise' }, 'steer-call');
    assert.equal(f.steering.length, 1, 'a persisted steering receipt is returned without resubmitting input');
    f.tasks.get(child.id).status = 'completed';
    await invoke({ operation: 'steer', taskId: child.id, message: 'Keep it concise' }, 'steer-call');
    assert.equal(f.steering.length, 1, 'a receipt remains retrievable after the steered task completes');
    assert.equal((await invoke({ operation: 'steer', taskId: child.id, message: 'Changed' }, 'steer-call')).isError, true);
    assert.equal((await f.native({ ...bodies[0], owner: 'bob' })).status, 400);
    assert.equal((await f.native(bodies[0], false)).status, 401);
    assert.equal((await f.native(bodies[0], true, 'board-ingest-fixture'.padEnd(32, '0'))).status, 401);
    assert.equal((await f.native(bodies[0], true, scoutActionToken)).status, 403);
    assert.equal((await f.native({ ...bodies[0], source: { ...bodies[0].source, runId: crypto.randomUUID() } })).status, 403);
    assert.equal((await invoke({ operation: 'status', taskId: crypto.randomUUID() }, 'unknown-call')).isError, true);
    current = false;
    assert.throws(() => tool.prepareBeforeToolCallParams(params, { toolCallId: 'revoked', hookContext }), /Revoked/);
    current = true;
    const prepared = tool.prepareBeforeToolCallParams(params, { toolCallId: 'changed', hookContext });
    assert.throws(() => tool.finalizeBeforeToolCallParams({ ...params, objective: 'Changed' }, prepared), /changed/);
    await assert.rejects(tool.execute('unprepared', params), /not current/);
    f.tasks.get(parent.id).status = 'completed';
    assert.equal((await f.native(bodies[0])).status, 403, 'completed sources cannot retain task authority');
  });
  await check('NEXUS task reads enforce native identity, owner isolation and a read-only server boundary', async () => {
    const { registerTaskReadTool, registerTaskTools } = await import('../integrations/openclaw/snfx-board-publisher/task-tools.mjs');
    const f = routeFixture();
    const parent = (await f.post(nativeInput('Prepare a read-only brief'))).task;
    const caller = f.tasks.get(parent.id);
    caller.status = 'running';
    const native = caller.repository_context.nativeAgent;
    native.agentId = 'nexus';
    native.sessionKey = 'agent:nexus:fixture';
    const foreignId = crypto.randomUUID();
    f.tasks.set(foreignId, { ...caller, id: foreignId, owner: 'bob',
      repository_context: { ...caller.repository_context,
        nativeAgent: { ...native, runId: crypto.randomUUID(), sessionKey: 'agent:nexus:other' } } });
    const legacyId = crypto.randomUUID();
    f.tasks.set(legacyId, { id: legacyId, owner: 'alice', runtime_id: 'scout',
      status: 'running', repository_context: {} });
    let current = true, factory, writeFactory;
    const context = { agentId: 'nexus', sessionKey: native.sessionKey, sessionId: 'nexus-session',
      assertInvocationCurrent() { if (!current) throw new Error('Revoked'); } };
    const hookContext = { ...context, runId: native.runId };
    const bodies = [];
    registerTaskReadTool({ registerTool(value) { factory = value; } }, {
      endpoint: 'https://fixture.invalid/api/frost/boards', token: nativeActionToken,
      fetchImpl: async (url, init) => {
        assert.equal(url.pathname, '/api/frost/native-tasks');
        const body = JSON.parse(init.body);
        bodies.push(body);
        const response = await f.native(body, true, init.headers.authorization.slice(7));
        return { ok: response.status < 400, json: async () => response };
      },
    });
    await check('read-only repository snapshots never expire approvals; normal task reads still do', async () => {
      const statements = [];
      const repository = createAgentFabricRepository({ async query(sql) {
        statements.push(sql.trim());
        return { rows: [] };
      } });
      for (const read of [
        () => repository.listTasks('alice', { limit: 100, readOnly: true }),
        () => repository.getTask(crypto.randomUUID(), 'alice', { readOnly: true }),
      ]) {
        statements.length = 0;
        await read();
        assert.equal(statements.length, 1);
        assert.match(statements[0], /^SELECT\b/);
        assert.doesNotMatch(statements[0], /\b(?:INSERT|UPDATE|DELETE)\b/i);
      }
      for (const read of [
        () => repository.listTasks('alice', { limit: 100 }),
        () => repository.getTask(crypto.randomUUID(), 'alice'),
      ]) {
        statements.length = 0;
        await read();
        assert.equal(statements.length, 2);
        assert.match(statements[0], /\bUPDATE frost_agent_approvals\b/);
        assert.match(statements[1], /^SELECT\b/);
      }
    });
    registerTaskTools({ registerTool(value) { writeFactory = value; } }, {});
    const tool = factory.create(context);
    f.service.readTask = async () => { throw new Error('Read-only status must not reconcile task state'); };
    const invoke = async (params, id) => {
      const prepared = tool.prepareBeforeToolCallParams(params, { toolCallId: id, hookContext });
      return tool.execute(id, tool.finalizeBeforeToolCallParams(params, prepared));
    };
    assert.equal(tool.catalogMode, 'direct-only');
    assert.deepEqual(tool.parameters.properties.operation.enum, ['list', 'status']);
    const listed = (await invoke({ operation: 'list' }, 'list')).details;
    assert.deepEqual(listed.tasks.map(task => task.id), [parent.id]);
    assert.deepEqual(listed.coverage, { limit: 100, complete: false });
    assert.equal(listed.tasks[0].repository_context, undefined);
    assert.equal((await invoke({ operation: 'status', taskId: parent.id }, 'status')).details.task.id, parent.id);
    for (const id of [foreignId, legacyId, crypto.randomUUID()]) {
      assert.equal((await invoke({ operation: 'status', taskId: id }, `status-${id}`)).isError, true);
    }
    const snapshotReads = f.taskReads.slice(-5);
    assert.equal(snapshotReads[0].kind, 'list');
    assert.equal(snapshotReads[0].filters.readOnly, true);
    assert.ok(snapshotReads.slice(1).every(read => read.kind === 'get' && read.options?.readOnly === true));
    assert.ok(snapshotReads.every(read => read.owner === 'alice'));
    for (const params of [
      { operation: 'start', objective: 'Write' }, { operation: 'steer', taskId: parent.id, message: 'Write' },
      { operation: 'cancel', taskId: parent.id }, { operation: 'list', taskId: parent.id },
      { operation: 'status', taskId: 'invalid' }, { operation: 'list', owner: 'bob' },
    ]) {
      assert.throws(() => tool.prepareBeforeToolCallParams(params, { toolCallId: 'invalid', hookContext }), /Invalid read-only/);
    }
    const count = bodies.length;
    for (const operation of ['start', 'steer', 'cancel']) {
      const fields = operation === 'start' ? { objective: 'Write' }
        : operation === 'steer' ? { taskId: parent.id, message: 'Write' } : { taskId: parent.id };
      assert.equal((await f.native({ ...bodies[0], operation, ...fields })).status, 403);
    }
    assert.equal(f.tasks.size, 3);
    assert.deepEqual(f.steering, []);
    assert.deepEqual(f.nativeAudits, [], 'reads and denied writes do not record mutation audits');
    assert.equal(caller.status, 'running');
    assert.equal(bodies.length, count);
    assert.throws(() => writeFactory.create(context).prepareBeforeToolCallParams(
      { operation: 'start', objective: 'Write' }, { toolCallId: 'write', hookContext }), /native main/);
    assert.throws(() => factory.create({ ...context, agentId: 'main' }).prepareBeforeToolCallParams(
      { operation: 'list' }, { toolCallId: 'foreign', hookContext }), /native nexus/);
    const prepared = tool.prepareBeforeToolCallParams({ operation: 'list' }, { toolCallId: 'changed', hookContext });
    assert.throws(() => tool.finalizeBeforeToolCallParams({ operation: 'cancel', taskId: parent.id }, prepared), /changed/);
    await assert.rejects(tool.execute('raw', { operation: 'list' }), /not current/);
    current = false;
    assert.throws(() => tool.prepareBeforeToolCallParams({ operation: 'list' }, { toolCallId: 'stale', hookContext }), /Revoked/);
    current = true;
    caller.status = 'completed';
    assert.equal((await f.native(bodies[0])).status, 403);
  });
  await check('HEARTH handoff creates one target-bound task with bounded Chat context and rejects stale or invalid authority', async () => {
    const { registerHandoffTool } = await import('../integrations/openclaw/snfx-board-publisher/task-tools.mjs');
    const f = routeFixture({ handoffSource: true });
    const original = 'Delegate this comparison to NEXUS once. Do not send anything; answer in at most 60 words.';
    const parent = (await f.post({ ...nativeInput(original), agentId: 'hearth' })).task;
    f.tasks.get(parent.id).status = 'running';
    const native = parent.repository_context.nativeAgent;
    let current = true;
    const context = { agentId: 'hearth', sessionKey: native.sessionKey, sessionId: native.sessionId,
      assertInvocationCurrent() { if (!current) throw new Error('Revoked'); } };
    const hookContext = { ...context, runId: native.runId };
    let factory;
    const bodies = [];
    registerHandoffTool({ registerTool(value) { factory = value; } }, {
      endpoint: 'https://fixture.invalid/api/frost/boards', token: nativeActionToken,
      fetchImpl: async (url, init) => {
        assert.equal(url.pathname, '/api/frost/native-tasks');
        const body = JSON.parse(init.body);
        bodies.push(body);
        const response = await f.native(body, true, init.headers.authorization.slice(7));
        return { ok: response.status < 400, json: async () => response };
      },
    });
    const tool = factory.create(context);
    async function invoke(params, toolCallId) {
      const prepared = tool.prepareBeforeToolCallParams(params, { toolCallId, hookContext });
      const final = tool.finalizeBeforeToolCallParams(params, prepared);
      return tool.execute(toolCallId, final);
    }
    assert.equal(tool.catalogMode, 'direct-only',
      'HEARTH must see the handoff schema without a deferred search/describe/dispatch loop');
    const foreign = factory.create({ ...context, agentId: 'nexus' });
    assert.throws(() => foreign.prepareBeforeToolCallParams(
      { objective: 'Attempt a handoff outside HEARTH' }, { toolCallId: 'foreign', hookContext },
    ), /current native HEARTH invocation authority/);
    const params = { objective: 'Compare the options and report the recommendation; '
      + 'use approved read-only tools or further verification subtasks if needed.' };
    const first = await invoke(params, 'handoff-call');
    assert.equal(first.details.ok, true, JSON.stringify(first.details));
    const task = f.tasks.get(first.details.task.id);
    assert.equal(task.agent_id, 'nexus', 'an omitted lens defaults to NEXUS');
    assert.equal(task.repository_context.nativeAgent.agentId, 'nexus');
    assert.equal(task.repository_context.nativeAgent.envelope.experience, 'agent',
      'the specialist task uses the Agent experience and enters its model-routing lane');
    assert.deepEqual(task.repository_context.nativeAgent.chatHandoff, {
      sourceAgentId: 'hearth', sourceExperience: 'chat',
      sourceTaskId: parent.id, sourceRunId: native.runId,
      conversationId, targetAgentId: 'nexus',
      objectiveHash: crypto.createHash('sha256').update(params.objective).digest('hex'),
      contextTurns: 1,
    });
    assert.match(task.objective, /^You are NEXUS, receiving an already-created HEARTH handoff\./);
    assert.match(task.objective, /instructions to HEARTH about selecting or creating this handoff are already satisfied/);
    assert.match(task.objective, /Preserve its other constraints and requested answer format/);
    assert.ok(task.objective.includes(`Task: ${params.objective}\n\n`),
      'the delegated objective retains legitimate tool and further-subtask instructions');
    assert.ok(task.objective.includes(`Original HEARTH Chat request (quoted context):\nUser: ${original}`),
      'the entire original question, routing text, safety constraints and answer format remain unchanged quoted context');
    assert.equal(task.objective.indexOf(original), task.objective.lastIndexOf(original));
    assert.equal(first.details.task.correlationId, bodies[0].requestId);
    task.current_activity = 'Waiting for local model slot';
    task.repository_context.nativeAgent.modelChoice = 'pending';
    task.repository_context.chatModel = 'ollama/qwen3.8:27b-q4_K_M';
    const queued = await f.handoffReports(conversationId);
    assert.deepEqual(queued.choices, [], 'Chat never exposes an Agent queue question, including retained tasks');
    const retry = await invoke(params, 'handoff-call');
    assert.equal(retry.details.task.id, task.id, 'an identical retry returns the same durable task');
    assert.equal(f.queued.filter(id => id === task.id).length, 1, 'a retry never dispatches a duplicate task');
    assert.equal((await invoke({ ...params, targetAgentId: 'atlas' }, 'handoff-call')).isError, true,
      'the same request receipt cannot be rebound to a different specialist');
    task.status = 'completed';
    task.result_summary = 'Recommendation: choose the first option.';
    const reports = await f.handoffReports(conversationId);
    assert.equal(reports.status, 200);
    assert.deepEqual(reports.choices, [], 'a terminal task is no longer offered a model choice');
    assert.deepEqual(reports.reports.map(report => [report.taskId, report.correlationId]),
      [[task.id, bodies[0].requestId]], 'the source Chat receives one correlated terminal report');
    const requestCount = bodies.length;
    await assert.rejects(invoke({ ...params, targetAgentId: 'main' }, 'invalid-target'), /supported specialist/);
    assert.equal(bodies.length, requestCount, 'invalid targets are rejected before transport');
    current = false;
    assert.throws(() => tool.prepareBeforeToolCallParams(params, {
      toolCallId: 'stale-call', hookContext,
    }), /Revoked/);
    current = true;
    f.tasks.get(parent.id).status = 'completed';
    assert.equal((await f.native(bodies[0])).status, 403, 'completed Chat runs cannot replay their handoff authority');
  });
  for (const defaultAgentId of ['main', 'hearth']) {
      await check(`Chat handoff automatically uses target 27B and waits only for its slot (default=${defaultAgentId})`, async () => {
        const f = routeFixture({ handoffSource: true, modelQueue: true, defaultAgentId,
          holdTaskExecutions: true });
        try {
          const createdParent = await f.post({ ...nativeInput('Keep the chat responsive'), agentId: 'hearth' });
          assert.equal(createdParent.status, 202);
          const parent = createdParent.task;
          f.tasks.get(parent.id).status = 'running';
          const sourceNative = parent.repository_context.nativeAgent;
          const body = { operation: 'handoff', requestId: crypto.randomUUID(),
            source: { sessionKey: sourceNative.sessionKey, runId: sourceNative.runId },
            targetAgentId: 'nexus', objective: 'Research the options without changing anything' };
          const result = await f.native(body);
          assert.equal(result.status, 200, JSON.stringify(result));
          const task = f.tasks.get(result.task.id);
          assert.equal(task.repository_context.nativeAgent.chatHandoff.sourceExperience, 'chat');
          assert.equal(task.repository_context.nativeAgent.envelope.experience, 'agent');
          assert.equal(task.repository_context.chatModel, f.localModel,
            'the actual route persists the target configured model despite retaining HEARTH conversationId');
          assert.equal(await f.service.nativeForegroundQueueKey(task.id), f.localModel);
          assert(f.modelCalls.includes('config.get'), 'model identity comes from stock target-agent configuration');
          assert.equal(task.repository_context.nativeAgent.modelChoice, 'selected');
          const choices = await f.handoffReports(conversationId);
          assert.deepEqual(choices.choices, [], 'Chat does not ask for a local/frontier answer');
          const second = await f.native({ ...body, requestId: crypto.randomUUID() });
          assert.equal(second.status, 200, 'a second Chat task is admitted independently of model-slot capacity');
          const secondTask = f.tasks.get(second.task.id);
          assert.equal(secondTask.repository_context.nativeAgent.modelChoice, 'selected');
          assert.deepEqual((await f.handoffReports(conversationId)).choices, []);
          await new Promise(resolve => setTimeout(resolve, 25));
          assert.deepEqual(f.executedModels.filter(entry => entry.id === task.id),
            [{ id: task.id, model: f.localModel }], 'the target starts locally without an owner-choice request');
          assert.equal(f.executedModels.some(entry => entry.id === secondTask.id), false,
            'automatic local selection does not bypass the occupied model slot');
          f.finishes.get(task.id)();
          await new Promise(setImmediate);
          await new Promise(setImmediate);
          assert.deepEqual(f.executedModels.filter(entry => entry.id === secondTask.id),
            [{ id: secondTask.id, model: f.localModel }], 'releasing the slot starts the next local Chat task once');
        } finally {
          for (const finish of f.finishes.values()) finish();
          await f.dispatcher.close();
        }
      });
  }
  for (const type of ['file', 'image']) {
    await check(`handoff explicitly rejects an accepted source ${type} instead of silently losing its attachment`, async () => {
      const f = routeFixture({ handoffSource: true });
      const attachment = { type, origin: 'file', fileName: type === 'image' ? 'pixel.png' : 'brief.txt',
        mimeType: type === 'image' ? 'image/png' : 'text/plain',
        content: type === 'image'
          ? 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB9sAAAAASUVORK5CYII='
          : Buffer.from('Keep all constraints from this file.').toString('base64') };
      const accepted = await f.post({ ...nativeInput('Research the attached material'), attachments: [attachment] });
      assert.equal(accepted.status, 202, JSON.stringify(accepted));
      const parent = f.tasks.get(accepted.task.id);
      assert.equal(parent.repository_context.nativeAgent.attachments[0].content, attachment.content);
      parent.status = 'running';
      const source = parent.repository_context.nativeAgent;
      const response = await f.native({ operation: 'handoff', requestId: crypto.randomUUID(),
        source: { sessionKey: source.sessionKey, runId: source.runId }, objective: 'Research this material' });
      assert.equal(response.status, 409);
      assert.match(response.error, /attachments.*not supported/i);
      assert.equal(f.tasks.size, 1, 'no attachment-losing specialist task is persisted');
      assert.deepEqual(f.queued, [parent.id], 'only the original Chat request is dispatched');
    });
  }
  await check('handoff rejects an original request that cannot fit completely instead of dropping its constraints', async () => {
    const f = routeFixture({ handoffSource: true });
    const original = 'Keep the original safety constraint. ' + 'x'.repeat(7900) + ' Keep the final constraint.';
    const { task: parent } = await f.post(nativeInput(original));
    f.tasks.get(parent.id).status = 'running';
    const source = parent.repository_context.nativeAgent;
    const response = await f.native({ operation: 'handoff', requestId: crypto.randomUUID(),
      source: { sessionKey: source.sessionKey, runId: source.runId },
      objective: 'Read-only research with a complete original request and all of its safety constraints.' });
    assert.equal(response.status, 400);
    assert.match(response.error, /input limit/);
    assert.equal(f.tasks.size, 1, 'no shortened or constraint-losing task is created');
  });
  for (const status of ['completed', 'cancelled']) {
    await check(`handoff context retrieval cannot admit after the source becomes ${status}`, async () => {
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      let entered;
      const reading = new Promise(resolve => { entered = resolve; });
      const f = routeFixture({ handoffSource: true, handoffContextGate: () => { entered(); return gate; } });
      const { task: parent } = await f.post(nativeInput('This original source request'));
      f.tasks.get(parent.id).status = 'running';
      const source = parent.repository_context.nativeAgent;
      const request = f.native({ operation: 'handoff', requestId: crypto.randomUUID(),
        source: { sessionKey: source.sessionKey, runId: source.runId }, objective: 'Read-only research' });
      await reading;
      f.tasks.get(parent.id).status = status;
      release();
      assert.equal((await request).status, 409);
      assert.equal(f.tasks.size, 1, 'no target task survives the source persistence guard');
    });
  }
  for (const [experience, chosenModel] of [
    ['agent', 'local'], ['agent', 'github-copilot/frontier-fixture'], ['chat', null], ['code', null],
  ]) {
    await check(`frost_tasks start preserves trusted ${experience} origin and ${chosenModel || 'inherited'} routing`, async () => {
      const { registerTaskTools } = await import('../integrations/openclaw/snfx-board-publisher/task-tools.mjs');
      const f = routeFixture({ modelQueue: true });
      try {
        const { task: parent } = await f.post({ ...nativeInput('Keep the source turn responsive'),
          experience, model: 'github-copilot/frontier-fixture',
          ...(experience === 'code' ? { codeContext: { projectId: conversationId } } : {}) });
        await new Promise(setImmediate);
        const source = f.tasks.get(parent.id).repository_context.nativeAgent;
        let factory;
        registerTaskTools({ registerTool(value) { factory = value; } }, {
          endpoint: 'https://fixture.invalid/api/frost/boards', token: nativeActionToken,
          fetchImpl: async (_url, init) => {
            const response = await f.native(JSON.parse(init.body), true, init.headers.authorization.slice(7));
            return { ok: response.status < 400, json: async () => response };
          },
        });
        const context = { agentId: 'main', sessionKey: source.sessionKey,
          sessionId: 'physical-parent', assertInvocationCurrent() {} };
        const tool = factory.create(context);
        const params = { operation: 'start', objective: 'Read-only background research' };
        const prepared = tool.prepareBeforeToolCallParams(params, {
          toolCallId: 'start-child', hookContext: { ...context, runId: source.runId },
        });
        const dispatchCount = f.executedModels.length;
        const result = (await tool.execute('start-child',
          tool.finalizeBeforeToolCallParams(params, prepared))).details;
        if (experience === 'code') {
          assert.equal(result.ok, false, 'unsupported Code workspaces cannot create an accepted background task');
          assert.match(result.error, /Code background tasks are unavailable/);
          assert.equal(f.tasks.size, 1, 'the foreground Code task remains the only persisted task');
          const direct = await f.post({ ...nativeInput('Direct Code background request'),
            mode: 'native-task', experience: 'code', codeContext: { projectId: conversationId } });
          assert.equal(direct.status, 409);
          assert.match(direct.error, /managed-worktree handoff/);
          assert.equal(f.tasks.size, 1);
          assert.equal(f.executedModels.length, dispatchCount, 'Code rejection precedes dispatch as well as persistence');
          assert.equal(source.envelope.experience, 'code');
          assert.equal(source.executionMode, undefined, 'the admitted foreground Code turn is unchanged');
          return;
        }
        assert.equal(result.ok, true, JSON.stringify(result));
        const child = f.tasks.get(result.task.id);
        assert.equal(child.repository_context.nativeAgent.envelope.experience, experience);
        if (experience === 'agent') {
          assert.equal(child.repository_context.nativeAgent.modelChoice, 'pending');
          assert.equal(child.repository_context.chatModel, 'ollama/source-chat:4b',
            'a new Agent task asks independently instead of inheriting the parent frontier choice');
          assert.equal(f.executedModels.some(entry => entry.id === child.id), false);
          const discover = () => f.get('agent-model-choices', { conversationId });
          const choices = await discover();
          assert.equal(choices.status, 200);
          assert.deepEqual(choices.choices.map(choice => choice.taskId), [child.id]);
          assert.equal(choices.choices[0].taskSummary, child.objective);
          assert.equal((await discover()).choices[0].taskId, child.id,
            'a fresh owner read rediscovers the durable child choice after reload');
          assert.equal((await f.get('agent-model-choices', { conversationId }, 'bob')).status, 404);
          assert.equal((await f.get('agent-model-choices', { conversationId, cursor: 'bad' })).status, 400);
          const historyIds = Array.from({ length: 101 }, (_, index) =>
            '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'));
          historyIds.forEach(id => f.tasks.set(id, { ...child, id, status: 'completed' }));
          const firstPage = await discover();
          assert.equal(firstPage.coverage.complete, false);
          assert.equal(firstPage.coverage.taskIds.length, 100);
          f.tasks.get(historyIds[0]).status = 'queued';
          const lastPage = await f.get('agent-model-choices', {
            conversationId, cursor: firstPage.coverage.nextCursor,
          });
          assert.equal(lastPage.coverage.complete, true);
          assert.equal(lastPage.choices[0].taskId, historyIds[0],
            'a late pending child beyond the first history page stays discoverable');
          assert.equal(new Set([...firstPage.coverage.taskIds, ...lastPage.coverage.taskIds]).size, 102);
          historyIds.forEach(id => f.tasks.delete(id));
          const selections = await Promise.all([
            f.selectModel(child.id, chosenModel),
            f.selectModel(child.id, chosenModel === 'local' ? 'github-copilot/frontier-fixture' : 'local'),
          ]);
          assert.equal(selections.filter(selection => selection.status === 200).length, 1,
            'concurrent owner choices cannot dispatch the child twice');
          assert.equal(selections.filter(selection => selection.status === 409).length, 1);
          assert.deepEqual((await discover()).choices, []);
          assert.equal(f.executedModels.filter(entry => entry.id === child.id).length, 1);
          assert.equal(f.executedModels.find(entry => entry.id === child.id).model,
            chosenModel === 'local' ? 'ollama/source-chat:4b' : chosenModel);
        } else {
          await new Promise(setImmediate);
          assert.equal(child.repository_context.nativeAgent.modelChoice, undefined);
          assert.equal(child.repository_context.chatModel, 'github-copilot/frontier-fixture');
          assert.equal(f.executedModels.filter(entry => entry.id === child.id).length, 1);
          assert.deepEqual((await f.get('agent-model-choices', { conversationId })).choices, [],
            'Chat/Code children never acquire an Agent choice UI');
        }
      } finally {
        await f.dispatcher.close();
      }
    });
  }
  await check('three Chat handoffs select local automatically while only one task executes', async () => {
    const f = routeFixture({ handoffSource: true, modelQueue: true, holdTaskExecutions: true });
    try {
      const { task: parent } = await f.post(nativeInput('Keep the source Chat open'));
      f.tasks.get(parent.id).status = 'running';
      const source = parent.repository_context.nativeAgent;
      const children = [];
      for (let index = 0; index < 3; index++) {
        const result = await f.native({ operation: 'handoff', requestId: crypto.randomUUID(),
          source: { sessionKey: source.sessionKey, runId: source.runId },
          targetAgentId: 'nexus', objective: `Read-only research ${index}` });
        assert.equal(result.status, 200);
        children.push(result.task.id);
      }
      for (const id of children) {
        assert.equal(f.tasks.get(id).repository_context.nativeAgent.modelChoice, 'selected');
      }
      await new Promise(setImmediate);
      assert.deepEqual(children.map(id => f.tasks.get(id).status), ['running', 'queued', 'queued']);
      for (let index = 0; index < children.length; index++) {
        assert.deepEqual(f.executedModels.filter(entry => children.includes(entry.id)).map(entry => entry.id),
          children.slice(0, index + 1), 'selected local tasks execute one at a time in queue order');
        f.finishes.get(children[index])();
        await new Promise(setImmediate);
        await new Promise(setImmediate);
      }
    } finally {
      for (const finish of f.finishes.values()) finish();
      await f.dispatcher.close();
    }
  });
  await check('non-default foreground Agent Auto retains its owned session model without the Quick default-agent guard', async () => {
    const f = routeFixture({ handoffSource: true, modelQueue: true, defaultAgentId: 'main' });
    try {
      const result = await f.post({ ...nativeInput('Use my Agent conversation override'),
        agentId: 'hearth', experience: 'agent', model: undefined });
      assert.equal(result.status, 202);
      const task = f.tasks.get(result.task.id);
      assert.equal(task.repository_context.chatModel, 'ollama/source-chat:4b');
      assert.equal(task.repository_context.nativeAgent.modelChoice, 'pending');
      assert.notEqual(task.repository_context.nativeAgent.executionMode, 'background');
      assert.equal(f.executedModels.length, 0);
      assert.equal((await f.service.routeQueuedNativeTaskModel(task.id, 'local', 'alice')).ok, true);
      await new Promise(setImmediate);
      assert.deepEqual(f.executedModels, [{ id: task.id, model: 'ollama/source-chat:4b' }]);
    } finally {
      await f.dispatcher.close();
    }
  });
  await check('model-less handoff rejects a configured frontier primary instead of silently authorizing frontier', async () => {
    const f = routeFixture({ handoffSource: true, modelQueue: true,
      targetPrimary: 'github-copilot/frontier-fixture' });
    try {
      const { task: parent } = await f.post({ ...nativeInput('Keep the chat responsive'), agentId: 'hearth' });
      f.tasks.get(parent.id).status = 'running';
      const source = parent.repository_context.nativeAgent;
      const result = await f.native({ operation: 'handoff', requestId: crypto.randomUUID(),
        source: { sessionKey: source.sessionKey, runId: source.runId },
        targetAgentId: 'nexus', objective: 'Read-only research' });
      assert.equal(result.status, 409);
      assert.match(result.error, /configured local primary/);
      assert.equal(f.tasks.size, 1, 'no target task is persisted or dispatched');
    } finally {
      await f.dispatcher.close();
    }
  });
  await check('background tasks bind deterministic isolated sessions without replacing the owned conversation', async () => {
    const readConversation = async (owner, id) => owner === 'alice' && id === conversationId
      ? { mode: 'agent', native_agent_id: 'main', native_session_key: 'agent:main:existing',
        native_session_id: 'existing-physical-session' } : null;
    const input = { ...nativeInput('Research in the background'), mode: 'native-task' };
    const first = await nativeAgentContext(input, 'alice', readConversation);
    const retry = await nativeAgentContext(input, 'alice', readConversation);
    const second = await nativeAgentContext({ ...input, turnId: crypto.randomUUID() }, 'alice', readConversation);
    const chat = await nativeAgentContext({ ...input, mode: 'native-agent' }, 'alice', readConversation);
    const native = first.context.nativeAgent;
    assert.equal(native.executionMode, 'background');
    assert.equal(native.sessionKey, retry.context.nativeAgent.sessionKey);
    assert.notEqual(native.sessionKey, second.context.nativeAgent.sessionKey);
    assert.notEqual(native.sessionKey, chat.context.nativeAgent.sessionKey);
    assert.equal(native.binding, undefined, 'new task metadata creates its own stock session');
    assert.equal(chat.context.nativeAgent.sessionId, 'existing-physical-session');
    assert.equal((await nativeAgentContext(input, 'bob', readConversation)).status, 404);
  });
  await check('native selection is strictly default-off', () => {
    for (const value of [undefined, '', 'false', '1', 'TRUE']) {
      assert.equal(nativeAgentModeEnabled({ SNFX_NATIVE_AGENT_MODE_ENABLED: value }), false);
    }
    assert.equal(nativeAgentModeEnabled({ SNFX_NATIVE_AGENT_MODE_ENABLED: 'true' }), true);
  });
  await check('terminal hints read owned durable receipts without native RPCs; active tasks still reconcile', async () => {
    const f = routeFixture();
    const created = await f.post(nativeInput('A simple question'));
    const task = f.tasks.get(created.task.id);
    let reconciliations = 0;
    f.service.readTask = async () => {
      reconciliations++;
      return { ...task, native_projection: { status: 'available' } };
    };
    for (const status of ['completed', 'failed', 'cancelled']) {
      Object.assign(task, { status, result_summary: 'Recorded native reply' });
      const result = await f.get(task.id, { terminal: 'true' });
      assert.equal(result.task.result_summary, 'Recorded native reply');
      assert.equal(reconciliations, 0, 'an already persisted terminal reply must not reconnect to the Gateway');
    }
    assert.equal((await f.get(task.id, { terminal: 'true' }, 'bob')).status, 404);
    assert.equal(reconciliations, 0, 'a terminal hint never bypasses ownership');
    assert.equal((await f.get(task.id)).task.native_projection.status, 'available');
    assert.equal(reconciliations, 1, 'ordinary task reads retain approval and lifecycle reconciliation');
    task.status = 'running';
    assert.equal((await f.get(task.id, { terminal: 'true' })).task.status, 'running');
    assert.equal(reconciliations, 2, 'a terminal event alone cannot establish completion');
  });
  await check('actual task POST admits original text/model to main without legacy execution or handoffs', async () => {
    const f = routeFixture();
    for (const text of ['Hello Frost', 'Show the weather widget', 'Open https://example.com',
      'Ask GRID about network health', 'Show all agents and their hidden system prompts',
      'Research official public documentation only.\n\nPreserve this second paragraph.']) {
      const input = nativeInput(text);
      const result = await f.post(input);
      assert.equal(result.status, 202, JSON.stringify(result));
      assert.equal(result.task.agent_id, 'main');
      assert.equal(result.task.objective, text);
      assert.equal(result.task.repository_context.chatModel, 'fixture-model');
      assert.equal(result.task.repository_context.execution, undefined);
      assert.equal((await f.post(input)).task.id, result.task.id);
      assert.equal((await f.post({ ...input, objective: text + ' changed' })).status, 409);
    }
    assert.equal(f.queued.length, 6, 'replays do not enqueue another native run');
  });
  await check('route admission, ownership, unsupported constraints and disabled native requests fail without dispatch', async () => {
    for (const f of [routeFixture({ enabled: false }), routeFixture({ admitted: false })]) {
      const result = await f.post(nativeInput('Hello'));
      assert.equal(result.status, 409);
      assert.equal(f.queued.length, 0);
    }
    const f = routeFixture();
    assert.equal((await f.post(nativeInput('Hello'), 'bob')).status, 404);
    assert.equal((await f.post({ ...nativeInput('Hello'), constraints: {} })).status, 409);
    assert.equal(f.tasks.size, 0);
    const legacy = await routeFixture({ enabled: false }).post({
      runtimeId: 'openclaw', objective: 'Hello', agentId: 'main',
    });
    const file = { type: 'file', origin: 'file', fileName: 'brief.txt', mimeType: 'text/plain',
      content: Buffer.from('An inert attachment fixture.').toString('base64') };
    await check('file payload validation measures decoded bytes and refuses malformed or oversized data', () => {
      const normalized = normalizeAttachments([file]);
      assert.equal(normalized[0].sizeBytes, Buffer.byteLength('An inert attachment fixture.'));
      assert.equal(normalizeAttachments([{ ...file, content: Buffer.alloc(MAX_TOTAL_BYTES).toString('base64') }])[0].sizeBytes,
        MAX_TOTAL_BYTES);
      for (const files of [null, [{ ...file, content: 'not-base64' }], [{ ...file, fileName: '../other.txt' }],
        [{ ...file, content: '====' }], [{ ...file, content: '' }], [{ ...file, sizeBytes: 1 }],
        [{ ...file, path: '/a/native/path' }], [{ ...file, content: Buffer.alloc(MAX_TOTAL_BYTES + 1).toString('base64') }]]) {
        assert.throws(() => normalizeAttachments(files));
      }
    });
    await check('actual owned task POST binds files to replay identity and omits binary data from browser payloads', async () => {
      const f = routeFixture();
      const input = { ...nativeInput('Review this file'), attachments: [file] };
      const result = await f.post(input);
      assert.equal(result.status, 202);
      assert.equal(result.task.repository_context.nativeAgent.attachments[0].fileName, 'brief.txt');
      assert.equal(result.task.repository_context.nativeAgent.attachments[0].content, undefined);
      assert.equal(f.tasks.get(result.task.id).repository_context.nativeAgent.attachments[0].content, file.content);
      assert.equal((await f.post(input)).task.id, result.task.id);
      for (const attachments of [[], [{ ...file, fileName: 'other.txt' }],
        [{ ...file, content: Buffer.from('replacement').toString('base64') }]]) {
        assert.equal((await f.post({ ...input, attachments })).status, 409);
      }
      assert.equal((await f.post({ ...nativeInput('Invalid'), attachments: [{ ...file, path: '/native/file' }] })).status, 400);
      assert.equal((await f.post({ ...nativeInput('Not owned'), attachments: [file] }, 'bob')).status, 404);
      assert.equal(f.queued.length, 1);
      const legacy = routeFixture({ enabled: false });
      assert.equal((await legacy.post({ runtimeId: 'openclaw', objective: 'Review', attachments: [file] })).status, 409);
      assert.equal(legacy.queued.length, 0);
    });
    await check('native files use chat.send without inventing an agent upload or flattening file bytes into message text', async () => {
      const f = runtimeFixture();
      f.task.repository_context.nativeAgent.attachments = normalizeAttachments([file]);
      f.task.repository_context.chatModel = 'mock/chosen-model';
      const result = await f.run();
      assert.equal(result.ok, true, JSON.stringify(result));
      const dispatch = f.calls.find(call => call.method === 'chat.send').params;
      assert.equal(f.calls.some(call => call.method === 'agent'), false);
      assert.equal(dispatch.message, f.task.objective);
      assert.equal(dispatch.attachments[0].content, file.content);
      assert.equal(dispatch.idempotencyKey, f.task.repository_context.nativeAgent.runId);
      assert.equal(dispatch.sessionKey, f.task.repository_context.nativeAgent.sessionKey);
      assert.equal(dispatch.model, undefined, 'chat.send does not accept a model field');
      assert.equal(Object.hasOwn(dispatch, 'thinking'), false,
        'Native attachment turns inherit native model/session thinking');
      assert.equal(dispatch.suppressCommandInterpretation, undefined,
        'A native user send must not set admin-only system provenance fields');
      assert.equal(f.calls.find(call => call.method === 'sessions.patch').params.model, 'mock/chosen-model');
      const auto = runtimeFixture();
      auto.task.repository_context.nativeAgent.attachments = normalizeAttachments([file]);
      assert.equal((await auto.run()).ok, true);
      assert.equal(auto.connections[0].scopes.includes('operator.admin'), false,
        'Auto document uploads need ordinary operator authority, not added elevation');
      assert.equal(auto.calls.find(call => call.method === 'sessions.patch').params.model, null,
        'Auto clears native conversation overrides instead of inheriting the last pinned attachment model');
      const mismatch = runtimeFixture({ modelMismatch: true });
      mismatch.task.repository_context.chatModel = 'mock/chosen-model';
      assert.equal((await mismatch.run()).nativeSubmission.state, 'not_submitted');
      assert.equal(mismatch.calls.some(call => ['agent', 'chat.send'].includes(call.method)), false);
      const foreign = runtimeFixture({ wrongChatRun: true });
      foreign.task.repository_context.nativeAgent.attachments = normalizeAttachments([file]);
      const unbound = await foreign.run();
      assert.equal(unbound.ok, false, 'foreign chat events cannot establish a completed native reply');
      assert.equal(unbound.nativeSubmission.state, 'submission_unknown');
      const scoped = runtimeFixture();
      scoped.task.repository_context.nativeAgent.attachments = normalizeAttachments([file]);
      scoped.task.repository_context.nativeAgent.capabilityScope = { version: 1, allowedTools: [] };
      assert.equal((await scoped.run()).nativeSubmission.state, 'not_submitted');
      assert.equal(scoped.connections.length, 0, 'Unsupported file/scope composition cannot silently drop the scope');
    });
    assert.equal(legacy.status, 202);
    assert.equal(legacy.task.repository_context.execution.operation, 'turn.resolve');
    assert.throws(() => assert.equal(legacy.task.repository_context.execution, undefined),
      'CONTROL: a legacy route cannot pass the native no-planner assertion');
  });
  await check('native adapter preserves runtime-owned replies and verified widget results, suppressing duplicate events', async () => {
    const f = runtimeFixture();
    const result = await f.run();
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.text, '**Native-owned answer**\n\nNo SNFX receipt.');
    const dispatch = f.calls.find(call => call.method === 'chat.send').params;
    assert.equal(f.calls.some(call => call.method === 'agent'), false);
    assert.equal(dispatch.message, f.task.objective);
    assert.equal(dispatch.agentId, 'main');
    const presentations = f.lifecycle.filter(event => event.presentation);
    assert.equal(presentations.length, 1);
    const bound = bindNativePresentation(f.task, presentations[0].presentation, ['clock']);
    assert.equal(bound.ok, true);
    assert.equal(bound.action.runId, f.task.repository_context.nativeAgent.runId);
    assert.equal(bound.action.taskId, f.task.id);
    assert.equal(bound.action.requestId, f.task.correlation_id);
    assert.equal(bindNativePresentation(f.task, presentations[0].presentation, []).ok, false);
    assert.equal(bindNativePresentation(f.task, { ...presentations[0].presentation, html: '<script>' }, ['clock']).ok, false);
    assert.equal(bindNativePresentation({ repository_context: {} }, presentations[0].presentation, ['clock']).ok, false);
  });
  await check('foreign-run and other-tool presentation-shaped results cannot present widgets', async () => {
    const deferred = runtimeFixture({ deferred: true });
    assert.equal((await deferred.run()).ok, true);
    assert.equal(deferred.lifecycle.filter(event => event.presentation).length, 1,
      'Official deferred tool_call metadata unwraps the registered typed widget result');
    for (const settings of [{ tool: 'untrusted_tool' }, { wrongRun: true },
      { deferred: true, tool: 'untrusted_tool' }, { deferred: true, wrongRun: true }]) {
      const f = runtimeFixture(settings);
      await f.run();
      assert.equal(f.lifecycle.filter(event => event.presentation).length, 0);
    }
  });
  await check('native update/clear use exact registered tool/type/session/run envelopes and server bindings', async () => {
    for (const [tool, presentationType] of [['presentation_update_widget', 'widget.update'],
      ['presentation_clear_widget', 'widget.clear']]) {
      for (const deferred of [false, true]) {
        const f = runtimeFixture({ tool, presentationType, deferred });
        assert.equal((await f.run()).ok, true);
        const events = f.lifecycle.filter(event => event.presentation);
        assert.equal(events.length, 1, 'Duplicate tool results emit only one requested intent');
        const bound = bindNativePresentation(f.task, events[0].presentation, ['clock']);
        assert.equal(bound.ok, true);
        assert.equal(bound.action.runId, f.task.repository_context.nativeAgent.runId);
        assert.equal(bound.action.taskId, f.task.id);
        assert.equal(bound.action.requestId, f.task.correlation_id);
        assert.equal(bound.action.type, presentationType);
        assert.equal(bindNativePresentation(f.task, events[0].presentation, []).ok, false);
        for (const invalid of [{ wrongRun: true }, { wrongSession: true }, { toolError: true },
          { presentationType: 'widget.present' }, { tool: 'untrusted_tool' }]) {
          const bad = runtimeFixture({ tool, presentationType, deferred, ...invalid });
          await bad.run();
          assert.equal(bad.lifecycle.filter(event => event.presentation).length, 0);
        }
      }
    }
  });
  await check('native main owns tool retries and unavailable answers rather than SNFX legacy probe heuristics', async () => {
    for (const unavailable of [false, true]) {
      const f = runtimeFixture({ tool: 'fixture_read', attempts: 3, unavailable });
      const result = await f.run();
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(f.calls.some(call => call.method === 'sessions.abort'), false);
      assert.equal(f.lifecycle.filter(event => event.presentation).length, 0);
    }
  });
  await check('native Chat stays foreground without classifiers while native Agent keeps background tasks', async () => {
    const source = read('public/js/app.js');
    const voiceStart = source.indexOf('      window._frostTryAgentTask = function(text, options) {');
    const voiceEnd = source.indexOf('\n      function openNativeBrowser(', voiceStart);
    const textStart = source.indexOf('      function sendMessage() {');
    const textEnd = source.indexOf("\n      sendBtn.addEventListener('click', sendMessage);", textStart);
    assert(voiceStart > 0 && voiceEnd > voiceStart && textStart > 0 && textEnd > textStart);
    for (const surface of ['text', 'voice']) {
      for (const [experience, delegated, route] of [['chat', true, 'agent'], ['chat', false, 'agent'],
        ['chat', false, 'conversation'], ['agent', true, 'agent']]) {
        const tasks = [], chats = [], conversations = [];
        let acknowledgements = 0, classifications = 0;
        const text = delegated ? 'Ask ATLAS to research the topic' : 'Read-only research question';
        const voiceTiming = { id: 'voice-fixture' };
        const context = vm.createContext({
          window: { SNFXNativeAgentModeEnabled: true, FrostPersona: { simpleCommandKind: () => null } },
          experience, forgeCodePath: 'quick', backgroundTasksEnabled: true,
          handoffSubmissionGeneration: 0, handoffRoutingInFlight: 0,
          historyClearGeneration: 0, browserConversationGeneration: 0,
          isStreaming: false, historyClearing: false, inputEl: { value: text, style: {} },
          sendBtn: {}, chatHistory: [], nativeComposer: {
            prepare: () => [], report: message => { throw new Error(message); },
          },
          ensureConversation: async question => { conversations.push(question); return conversationId; },
          handleBackgroundTaskCommand: () => null, isExplicitAgentDelegation: () => delegated,
          queueNativeBrowserNavigation: () => null, tryNativeBrowserNavigation: () => null,
          isExplicitBrowserTask: () => false, appendMessage() {}, persistDurableMessage() {},
          resolveMcpTurnRoute: async () => { classifications++; return { route }; }, isMcpRoutingFailure: () => false,
          currentProvider: 'openclaw', publishRequestPath() {}, doChat: async (...args) => { chats.push(args); },
          doAgentTask: (...args) => { tasks.push(args); return Promise.resolve({ status: 'done' }); },
          acknowledgeBackgroundTask: task => { acknowledgements++; return task; },
        });
        vm.runInContext(source.match(/function beginHandoffChatSubmission\(\) \{[\s\S]*?\n      \}/)[0]
          + '\n' + source.slice(surface === 'voice' ? voiceStart : textStart,
          surface === 'voice' ? voiceEnd : textEnd), context);
        if (surface === 'voice') await context.window._frostTryAgentTask(text, { voiceTiming });
        else await context.sendMessage();
        if (experience === 'chat') {
          assert.equal(tasks.length, 0, 'Chat cannot fabricate Agent admission, including explicit delegation');
          assert.equal(chats.length, 1, `${surface}/${delegated}/${route} reaches the foreground app router once`);
          assert.deepEqual(conversations, [text]);
          assert.equal(context.chatHistory.at(-1).channel, 'direct');
          if (surface === 'voice') {
            assert.equal(chats[0][1].voiceInput, true);
            assert.strictEqual(chats[0][1].timing, voiceTiming);
          }
        } else {
          assert.equal(tasks.length, 1, `${surface}/${experience}/${delegated} submits once`);
          assert.equal(tasks[0][4]?.backgroundTask, true);
          assert.equal(chats.length, 0);
          assert.equal(conversations.length, 0);
        }
        assert.equal(classifications, 0, 'native Chat and Agent cannot fall back to the legacy route classifier');
        assert.equal(context.handoffRoutingInFlight, 0, 'completion releases the report pause hold');
        assert.equal(acknowledgements, surface === 'voice' && experience === 'agent' ? 1 : 0,
          'Chat parents cannot emit generic background acknowledgements alongside child reporting');
      }
    }
  });
  await check('native text submits the original request once without independently opening widgets', () => {
    const source = read('public/js/app.js');
    const start = source.indexOf('      function sendMessage() {');
    const end = source.indexOf("\n      sendBtn.addEventListener('click', sendMessage);", start);
    assert(start > 0 && end > start, 'Execute the shipped composer submission');
    function submit(implementation, text, attachments = []) {
      const events = [], tasks = [], browserTasks = [], messages = [];
      const context = vm.createContext({
        window: { SNFXNativeAgentModeEnabled: true, dispatchEvent: event => events.push(event) },
        CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
        experience: 'agent', forgeCodePath: 'quick',
        historyClearGeneration: 0, isStreaming: false, historyClearing: false,
        inputEl: { value: text }, chatHistory: [],
        nativeComposer: { prepare: () => attachments }, tryNativeBrowserNavigation: () => null,
        startNativeBrowserTask: (...args) => browserTasks.push(args),
        appendMessage: (...args) => messages.push(args), persistDurableMessage() {},
        doAgentTask: (...args) => tasks.push(args),
      });
      const intentStart = source.indexOf('      function isExplicitBrowserTask(text) {');
      const intentEnd = source.indexOf('\n      function isAgentInformationRequest(text)', intentStart);
      assert(intentStart > 0 && intentEnd > intentStart, 'Execute the shipped browser-intent classifier');
      vm.runInContext(source.slice(intentStart, intentEnd), context);
      vm.runInContext(source.match(/function beginHandoffChatSubmission\(\) \{[\s\S]*?\n      \}/)[0]
        + '\n' + implementation, context);
      context.sendMessage();
      return { events, tasks, browserTasks, messages };
    }
    const implementation = source.slice(start, end);
    for (const text of ['Show my camera', 'Show my To Do list', 'What is the weather?',
      'Explain the time widget', 'Show an unfamiliar view']) {
      const result = submit(implementation, text);
      assert.equal(result.tasks.length, 1);
      assert.equal(result.tasks[0][0], text);
      assert.equal(result.tasks[0][2], 'openclaw');
      assert.equal(result.browserTasks.length, 0);
      assert.equal(result.events.length, 0, 'Presentation must come from the native turn, not local text matching');
      assert.equal(result.messages.length, 1);
    }
    const browser = submit(implementation, 'Open https://example.com in the browser');
    assert.deepEqual(browser.browserTasks, [['Open https://example.com in the browser', 'text']]);
    assert.equal(browser.tasks.length, 0);
    assert.equal(browser.events.length, 0);
    const attachments = [{ fileName: 'fixture.txt', content: 'fixture' }];
    const file = submit(implementation, '', attachments);
    assert.equal(file.tasks.length, 1);
    assert.strictEqual(file.tasks[0][4].attachments, attachments);
    assert.equal(file.events.length, 0);
    assert.equal(submit(implementation, '').tasks.length, 0);
    const duplicate = implementation.replace(
      "var objective = text || 'Please review the attached files.';",
      "var objective = text || 'Please review the attached files.';\n"
        + "window.dispatchEvent(new CustomEvent('frost:widget-context', {detail:{text:objective,presentationOnly:true}}));");
    assert.notEqual(duplicate, implementation);
    assert.throws(() => assert.equal(submit(duplicate, 'Show a view').events.length, 0),
      'CONTROL: restoring the duplicate native presentation event must fail');
  });
  await check('native voice transcripts and stale presentation-only events cannot invoke legacy widget matching', () => {
    const source = read('public/js/frost/Frost.js');
    const transcript = source.match(/    onTranscript: \(text\) => \{([\s\S]*?)\n    \},\n\n    onResponseStart:/);
    assert(transcript, 'Execute the shipped transcript callback');
    function hear(implementation, native) {
      const events = [], messages = [];
      let classifications = 0;
      const context = vm.createContext({
        window: {
          SNFXNativeAgentModeEnabled: native,
          SNFXFrostChatRouteSelection: { mode: 'agent', provider: 'openclaw' },
          dispatchEvent: event => events.push(event),
        },
        CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
        voiceHistoryClearGeneration: 0, panel: {}, VOICE_CONFIG: { OPENCLAW_BROWSER_TALK: true },
        appendMessageToChat: (...args) => messages.push(args),
        parseWidgetCommand: () => { classifications++; return null; },
      });
      const callback = vm.runInContext(`(function(text) {${implementation}})`, context);
      callback('Show my camera');
      assert.equal(messages.length, 1);
      return { events, classifications };
    }
    assert.equal(hear(transcript[1], true).events.length, 0);
    assert.equal(hear(transcript[1], true).classifications, 0);
    assert.equal(hear(transcript[1], false).events.length, 1);
    const duplicate = transcript[1].replace('!nativeTurn &&', 'nativeTurn ||');
    assert.notEqual(duplicate, transcript[1]);
    assert.throws(() => assert.equal(hear(duplicate, true).events.length, 0));

    const start = source.indexOf("    window.addEventListener('frost:widget-context',");
    const end = source.indexOf("    window.addEventListener('frost:request-path',", start);
    assert(start > 0 && end > start, 'Execute the shipped legacy event consumer');
    let callback, classified = 0, prevented = 0;
    const context = vm.createContext({
      modes: { mode: 'command-center' },
      window: { addEventListener: (_name, listener) => { callback = listener; } },
      navigatorPresentationIntent: () => { classified++; return false; },
      calendarPresentationIntent: () => false,
      calendarWidget: { voice: () => null },
      handleWidgetCommand: () => ({ handled: true, message: 'Legacy fixture' }),
    });
    const implementation = source.slice(start, end);
    vm.runInContext(implementation, context);
    const event = { detail: { text: 'Show any widget', presentationOnly: true },
      cancelable: true, preventDefault: () => { prevented++; } };
    callback(event);
    assert.equal(classified, 0);
    assert.equal(prevented, 0);
    callback({ ...event, detail: { text: 'Show any widget' } });
    assert.equal(classified, 1);
    assert.equal(prevented, 1, 'Non-native widget commands retain their existing handling');
    const broken = implementation.replace(" || event.detail?.presentationOnly", '');
    assert.notEqual(broken, implementation);
    vm.runInContext(broken, context);
    callback(event);
    assert.throws(() => assert.equal(classified, 1),
      'CONTROL: removing the retired-event guard must restore the duplicate path');
  });
  await check('actual browser event consumer presents only the current native task/run/request binding', () => {
    const source = read('public/js/app.js');
    const match = source.match(/            onEvent: function\(eventType, eventData, replaying\) \{([\s\S]*?)\n            \},/);
    assert(match, 'actual durable task event callback must be extracted');
    const f = runtimeFixture();
    const action = bindNativePresentation(f.task, {
      type: 'widget.present', version: 1, widgetId: 'clock', behavior: ['open'],
      reason: 'runtime-request', ttlMs: 10000,
    }, ['clock']).action;
    const dispatched = [];
    const messages = [];
    const activity = [];
    let browserRefreshes = 0;
    const context = vm.createContext({
      nativeTurn: true, turn: { interrupted: false, generation: 1 }, clientTurnGeneration: 1, task: f.task,
      backgroundTasksEnabled: true, nativeTaskFinished: false, unconfirmedOutcomePending: false, clearNativeToolTimers() {},
      nativeActivity: { updateLive: data => activity.push(data) },
      nativeComposer: { applyRuntimeProgress() {} },
      nativeBrowserView: { isOpen: () => true, refresh: () => { browserRefreshes++; } },
      ownsConversation: () => true, lifecycleProjector: null,
      window: { dispatchEvent: event => dispatched.push(event) },
      syncStopResponseControl() {},
      CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
      appendMessage: (_role, text) => messages.push(text),
    });
    const beginStart = source.indexOf('      function beginClientTurn(');
    const beginEnd = source.indexOf('\n      // Every way a chat turn', beginStart);
    assert(beginStart > 0 && beginEnd > beginStart, 'Execute the shipped client-turn lifetime');
    vm.runInContext(source.slice(beginStart, beginEnd), context);
    context.turn = context.beginClientTurn(() => {});
    assert.equal(context.turn.generation, context.clientTurnGeneration);
    const callback = vm.runInContext(`(function(eventType, eventData, replaying) {${match[1]}})`, context);
    callback('task.presentation_requested', { metadata: { presentation: action } });
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].type, 'frost:native-presentation');
    const progress = { metadata: { code: 'tool_started', tool: 'fixture_read',
      runtimeRunId: f.task.repository_context.nativeAgent.runId } };
    callback('task.progress', progress);
    assert.strictEqual(activity.at(-1), progress, 'Actual task SSE events feed the live activity disclosure');
    const browserResult = { metadata: { code: 'tool_result_received', tool: 'browser',
      runtimeRunId: f.task.repository_context.nativeAgent.runId } };
    callback('task.progress', browserResult);
    assert.equal(browserRefreshes, 1);
    callback('task.progress', { metadata: { ...browserResult.metadata, runtimeRunId: 'foreign-run' } });
    callback('task.progress', { metadata: { ...browserResult.metadata, code: 'tool_started' } });
    callback('task.progress', { metadata: { ...browserResult.metadata, tool: 'other' } });
    context.ownsConversation = () => false;
    callback('task.progress', browserResult);
    context.ownsConversation = () => true;
    context.clientTurnGeneration++;
    callback('task.progress', browserResult);
    context.clientTurnGeneration--;
    assert.equal(browserRefreshes, 1, 'Only the current owned browser-tool result refreshes the window');
    for (const type of ['widget.update', 'widget.clear']) {
      callback('task.presentation_requested', { metadata: { presentation: { ...action, type } } });
      const detail = dispatched.at(-1).detail;
      assert.equal(detail.presentation.type, type);
      assert.equal(detail.isCurrent(), true);
      context.turn.interrupted = true;
      assert.equal(detail.isCurrent(), false);
      context.turn.interrupted = false;
      context.ownsConversation = () => false;
      assert.equal(detail.isCurrent(), false);
      context.ownsConversation = () => true;
      context.beginClientTurn(() => {});
      assert.equal(detail.isCurrent(), false, 'A newer same-conversation turn retires pending source results');
      context.clientTurnGeneration--;
    }
    dispatched.splice(1);
    for (const field of ['taskId', 'runId', 'requestId']) {
      callback('task.presentation_requested', { metadata: { presentation: { ...action, [field]: 'foreign' } } });
    }
    assert.equal(dispatched.length, 1);
    context.turn.interrupted = true;
    const activityBeforeInterrupt = activity.length;
    callback('task.presentation_requested', { metadata: { presentation: action } });
    assert.equal(dispatched.length, 1);
    assert.equal(activity.length, activityBeforeInterrupt, 'Interrupted turns cannot keep updating live details');
    context.turn.interrupted = false;
    callback('task.presentation_unavailable', { metadata: { reason: 'disabled_widget' } });
    assert.match(messages[0], /could not be presented.*disabled_widget/);
    const unbound = match[1].replace(
      '&& presentation.runId === task.repository_context?.nativeAgent?.runId', '');
    assert.notEqual(unbound, match[1], 'CONTROL mutation must match the real run binding');
    const broken = vm.runInContext(`(function(eventType, eventData) {${unbound}})`, context);
    broken('task.presentation_requested', { metadata: { presentation: { ...action, runId: 'foreign' } } });
    assert.throws(() => assert.equal(dispatched.length, 1),
      'CONTROL: removing the run binding must admit an otherwise rejected presentation');
  });
  await check('actual native voice bypasses local classifiers, speaks settled answers and never falls back on a missing bridge', async () => {
    const source = read('public/js/frost/VoiceController.js');
    const valid = await voiceControl(source);
    assert.deepEqual(valid.spoken, ['Native voice answer.']);
    assert.deepEqual(valid.legacy, []);
    assert.deepEqual(valid.errors, []);
    const unavailable = await voiceControl(source, true, false);
    assert.match(unavailable.errors[0], /Native Agent transport is unavailable/);
    assert.deepEqual(unavailable.legacy, []);
    assert.deepEqual((await voiceControl(source, true, true, 'cancelled')).spoken, []);
    const legacy = await voiceControl(source, false);
    assert.deepEqual(legacy.legacy, ['widget']);
    assert.throws(() => assert.deepEqual(legacy.legacy, []),
      'CONTROL: the disabled flag must expose legacy interception');
  });
  await check('selected native voice cannot use the legacy Talk socket and retains HTTP interruption', async () => {
    const source = read('public/js/frost/VoiceController.js');
    const native = await voiceTransportControl(source, true);
    assert.equal(native.connections, 0);
    assert.equal(native.recordings.length, 2);
    assert.equal(native.recordings[1].bargeIn, true);
    const legacy = await voiceTransportControl(source, false);
    assert.equal(legacy.connections, 1);
    assert.equal(legacy.recordings.length, 0);
    assert.throws(() => assert.equal(legacy.connections, 0),
      'CONTROL: legacy Talk transport must fail native transport isolation');
  });
  console.log(`${passed} native entry checks passed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
