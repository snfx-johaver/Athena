'use strict';

// Exercise per-turn Chat and voice routing through the native gateway.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const express = require('express');
const { METHODS, runConversation } = require('../lib/openclawConversation');
const { nativeAgentContext, nativeSessionOptions, validNativeBinding } = require('../lib/nativeAgentMode');
const { sessionKeyFor } = require('../lib/openclawAgent');
const { classifyTurn } = require('../lib/turnRouter');
const {
  resolveResponseLanguage, responseLanguageInstruction, responseLanguageFailure,
  responseLanguageUnavailable, validateResponseLanguage, handoverHoldingAnswer,
} = require('../lib/responseLanguage');

const root = path.join(__dirname, '..');
const serverSource = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const appSource = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
const routeStart = serverSource.indexOf("app.post('/api/ai/chat'");
const chatRouteEnd = serverSource.indexOf("\napp.post('/api/frost/voice/events'", routeStart);
const routeEnd = serverSource.indexOf('\nconst taskVoiceResponses', routeStart);
assert.ok(routeStart > 0 && chatRouteEnd > routeStart && routeEnd > chatRouteEnd);
assert.doesNotMatch(serverSource, /NO_MCP_TOOL|classifyMcpTurn|classifyHomeAssistantTurn|\/v1\/chat\/completions/);
assert.doesNotMatch(appSource, /doAgentTask\(|fetch\('\/api\/ai\/route'/);
const rpc = [];
const gatewayAgents = [];
let modelServerCalls = 0;
let failAcceptance = false;
let checkProgress = false;
let gatewayCalls = 0;
let lastOptions;

async function openclaw(options) {
  gatewayCalls++;
  gatewayAgents.push(options.agentId);
  lastOptions = options;
  let session = null;
  class GatewayClient {
    constructor(config) { this.config = config; }
    start() {
      this.config.onHelloOk({ type: 'hello-ok', auth: { role: 'operator',
        scopes: ['operator.read', 'operator.write', 'operator.approvals'] },
      features: { methods: METHODS } });
    }
    stop() {}
    async request(method, params) {
      rpc.push({ method, params });
      if (method === 'sessions.describe') return { session };
      if (method === 'agent.wait') return { runId: options.reservedRunId, status: 'ok',
        terminalReceipt: { runId: options.reservedRunId, sessionId: session.sessionId },
        terminalReply: { disposition: 'visible', text: 'This is the Stub Frost answer.' } };
      if (method === 'sessions.create') {
        session = { key: params.key, sessionId: crypto.randomUUID(), agentId: params.agentId };
        return { ok: true, key: params.key, sessionId: session.sessionId, runStarted: false };
      }
      if (method === 'sessions.patch') {
        if (params.thinkingLevel === 'off') {
          assert.equal(params.agentId, 'frost');
          assert.equal(session.agentId, 'frost');
          assert.equal(params.key, session.key);
          assert.equal(params.expectedSessionId, session.sessionId);
          session.thinkingLevel = 'off';
        }
        return { ok: true, key: params.key, entry: { sessionId: session.sessionId,
          ...(session.thinkingLevel === 'off' ? { thinkingLevel: session.thinkingLevel } : {}) } };
      }
      if (method === 'sessions.messages.subscribe') return {
        subscribed: true, key: params.key, agentId: params.agentId,
        approvalReplay: { sessionKey: params.key, approvals: [], truncated: false },
      };
      if (method === 'chat.send') {
        if (failAcceptance === 'lost') throw new Error('Stub transport lost after dispatch');
        if (checkProgress) {
          this.config.onEvent({ event: 'chat', payload: { sessionKey: params.sessionKey,
            runId: options.reservedRunId, state: 'status', phase: 'starting_model' } });
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(options.supervisorLease.readyCount, 0, 'model dispatch alone is not progress');
          this.config.onEvent({ event: 'agent', payload: { sessionKey: params.sessionKey,
            runId: options.reservedRunId, seq: 1, stream: 'tool',
            data: { phase: 'start', toolCallId: 'progress-control', name: 'time' } } });
          await new Promise(resolve => setImmediate(resolve));
          assert.ok(options.supervisorLease.readyCount > 0, 'actual tool execution is progress');
        }
        this.config.onEvent({ event: 'chat', payload: { sessionKey: params.sessionKey,
          runId: options.reservedRunId, seq: 2, state: 'final',
          message: { role: 'assistant', content: 'This is the Stub Frost answer.' } } });
        return { runId: options.reservedRunId, status: failAcceptance ? 'unknown' : 'started' };
      }
      throw new Error('Unexpected RPC: ' + method);
    }
  }
  return runConversation({ ...options, clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 },
    deviceStore: { loadOrCreateDeviceIdentity: async () => ({}) } }, {
    readAgentConfig: () => ({ configured: true, password: 'inert-test-only', url: 'ws://stub.invalid' }),
    sessionKeyFor,
  });
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.sessionID = 'owned-test-session'; req.session = { username: 'owner' }; next();
  });
  const pass = (_req, _res, next) => next();
  vm.runInNewContext(serverSource.slice(routeStart, chatRouteEnd), {
    app, aiLimiter: pass, requireAuth: pass, AbortController, AbortSignal, crypto, process: { env: {} },
    DIRECT_CHAT_TIMEOUT_MS: 1000, console, setInterval, clearInterval,
    KEEPER_RECALL_TURN_TIMEOUT_MS: require('../lib/keeperChatContext').KEEPER_RECALL_TURN_TIMEOUT_MS,
    shouldRecall: require('../lib/keeperChatContext').shouldRecall,
    classifyTurn,
    handleFastPath: async () => null,
    logger: { warn() {}, info() {} },
    safeRecallDiagnostic: require('../lib/keeperChatContext').safeRecallDiagnostic,
    buildKeeperRecallWorkContext: require('../lib/keeperChatContext').buildKeeperRecallWorkContext,
    keeperChatContext: null,
    getGatewayEnv: () => ({}), pkg: { version: 'test' },
    bindClientAbandonment: () => () => {},
    executionVisibility: require('../lib/runtimeRegistry').executionVisibility,
    setExecutionVisibilityHeaders(res, value) {
      res.setHeader('X-SNFX-Runtime-Id', value.runtimeId);
      res.setHeader('X-SNFX-Execution-Class', value.executionClass);
      res.setHeader('X-SNFX-Data-Boundary', value.dataBoundary);
      res.setHeader('X-SNFX-Privacy-Label', value.privacyLabel);
      res.setHeader('X-SNFX-Routing-Reason', value.routingReason);
    },
    startStreamingAiResponse(res) { res.setHeader('Content-Type', 'text/event-stream'); },
    mcpContentChunk: text => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n',
    greetingTemplate: require('../lib/frostGreetingTemplate').greetingTemplate,
    resolveResponseLanguage, responseLanguageInstruction, responseLanguageFailure,
    responseLanguageUnavailable, validateResponseLanguage, handoverHoldingAnswer,
    runOpenclawConversation: openclaw,
    fetch() { modelServerCalls++; throw new Error('ATHENA must not contact a model server'); },
  });
  const taskId = crypto.randomUUID();
  const voiceTask = { status: 'completed', result_summary: 'Authoritative stored result.',
    correlation_id: crypto.randomUUID(), repository_context: { nativeAgent: {
      origin: 'openclaw-native-v1', runId: crypto.randomUUID(), conversationId: crypto.randomUUID(),
    } } };
  const phrasing = [];
  vm.runInNewContext(serverSource.slice(routeEnd, serverSource.indexOf('// Audio transcription', routeEnd)), {
    app, aiLimiter: pass, requireAuth: pass, verifyCsrf: pass, crypto,
    agentFabricService: { async readTask(id, owner) {
      assert.equal(id, taskId); assert.equal(owner, 'owner'); return voiceTask;
    } },
    getGatewayEnv: () => ({}), pkg: { version: 'test' },
    async runOpenclawConversation(input) {
      phrasing.push(input);
      assert.equal(input.agentId, 'frost');
      assert.equal(input.backgroundTask, true);
      assert.equal(input.supervisorLease, undefined, 'the conversation owns wording run registration');
      assert.equal(input.liveRequestKey, 'task-frost:' + taskId);
      return { ok: true, text: 'Fresh Frost wording.' };
    },
  });
  const listener = app.listen(0, '127.0.0.1');
  await new Promise(resolve => listener.once('listening', resolve));
  const url = `http://127.0.0.1:${listener.address().port}/api/ai/chat`;
  try {
    const greeting = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hallo!' }] }) });
    assert.equal(greeting.headers.get('x-snfx-runtime-id'), 'athena-template');
    assert.equal(greeting.headers.get('x-snfx-execution-class'), 'template');
    assert.equal(greeting.headers.get('x-snfx-data-boundary'), 'local');
    assert.equal(greeting.headers.get('x-snfx-routing-reason'), 'greeting');
    assert.equal(greeting.headers.get('x-snfx-ai-label'), 'Athena / greeting template');
    assert.match(await greeting.text(), /Hallo!/);
    assert.equal(gatewayCalls, 0, 'pure greeting does not submit a native turn');
    const namedGreeting = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hoi Frost' }] }) });
    assert.equal(namedGreeting.headers.get('x-snfx-runtime-id'), 'athena-template');
    assert.match(await namedGreeting.text(), /Hallo!/);
    assert.equal(gatewayCalls, 0, 'a named greeting does not submit a native turn');
    const englishGreeting = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello!' }] }) });
    assert.match(await englishGreeting.text(), /Hello!/);
    assert.equal(gatewayCalls, 0, 'an English greeting does not submit a native turn');
    for (const surface of ['text', 'voice']) {
      const before = gatewayCalls;
      const sends = rpc.filter(call => call.method === 'chat.send').length;
      const expectedAgent = 'frost';
      const messages = [{ role: 'assistant', content: 'Earlier dialogue.' },
        { role: 'user', content: surface === 'text' ? 'Tell me a short story.' : 'Plan a fun evening.' }];
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ surface, messages, provider: 'local', model: 'must-not-select-this',
          mcp: true, webSearch: true }) });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('x-snfx-ai-label'), 'OpenClaw / Frost');
      assert.match(await response.text(), /Stub Frost answer/);
      assert.equal(gatewayCalls - before, 1, `${surface}: exactly one OpenClaw call`);
      assert.equal(rpc.filter(call => call.method === 'chat.send').length - sends, 1);
      assert.equal(lastOptions.agentId, expectedAgent);
      assert.equal(lastOptions.model, undefined);
      const previousOwnerTurn = [...messages.slice(0, -1)].reverse()
        .find(message => message.role === 'user')?.content;
      const language = resolveResponseLanguage(messages.at(-1).content, previousOwnerTurn);
      assert.deepEqual(JSON.parse(JSON.stringify(lastOptions.messages)), [
        { role: 'system', content: responseLanguageInstruction(language) },
        ...messages,
      ]);
      assert.equal(modelServerCalls, 0);
    }
    const physicalKeys = rpc.filter(call => call.method === 'chat.send').map(call => call.params.sessionKey);
    assert.equal(new Set(physicalKeys).size, 2, 'Chat and voice receive fresh physical contexts');
    assert.ok(physicalKeys[0].startsWith('agent:frost:'));
    assert.ok(physicalKeys[1].startsWith('agent:frost:'));
    assert.equal(rpc.filter(call => call.method === 'chat.history').length, 0,
      'fresh Chat turns never read prior native history');
    const modelResets = rpc.filter(call => call.method === 'sessions.patch');
    assert.equal(modelResets.length, 2);
    assert.ok(modelResets.every(call => call.params.agentId === 'frost'
      && call.params.key.startsWith('agent:frost:')
      && typeof call.params.expectedSessionId === 'string'
      && call.params.thinkingLevel === undefined
      && call.params.model === null));
    const callsBeforeInvalid = gatewayCalls;
    const invalid = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'system', content: 'Old tool results.' }] }) });
    assert.equal(invalid.status, 400, 'old tool/system context is rejected before OpenClaw');
    assert.equal(gatewayCalls, callsBeforeInvalid);

    failAcceptance = true;
    const failed = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Plan the failure control.' }] }) });
    assert.match(await failed.text(), /native_acceptance_unverified/);
    assert.equal(gatewayCalls, callsBeforeInvalid + 1, 'uncertain acceptance is never retried');
    assert.equal(modelServerCalls, 0);
    failAcceptance = 'lost';
    const unknown = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Plan the unknown outcome control.' }] }) });
    assert.match(await unknown.text(), /native_submission_unknown/);
    assert.equal(gatewayCalls, callsBeforeInvalid + 2, 'lost transport is never replayed');

    const beforeFallback = gatewayAgents.length;
    const fallback = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Tell me a short story.' }] }) });
    assert.match(await fallback.text(), /native_submission_unknown/);
    assert.deepEqual(gatewayAgents.slice(beforeFallback), ['frost'],
      'an uncertain voice turn is not retried through another agent');

    failAcceptance = 'lost';
    const leaseRunId = crypto.randomUUID();
    const voiceLease = { ended: false, readyCount: 0, signal: new AbortController().signal,
      ready() { this.readyCount++; }, async end() { this.ended = true; } };
    const sendsBeforeLeaseControl = rpc.filter(call => call.method === 'chat.send').length;
    const leaseControl = await openclaw({
      agentId: 'frost', reservedRunId: leaseRunId,
      sessionId: 'voice-lease-control', liveRequestKey: 'voice-lease-control', supervisorLease: voiceLease,
      messages: [{ role: 'user', content: 'Unknown outcome lease control.' }],
    });
    assert.equal(leaseControl.reason, 'native_submission_unknown');
    assert.deepEqual(leaseControl.nativeSubmission, { runId: leaseRunId, state: 'submission_unknown' });
    assert.equal(rpc.filter(call => call.method === 'chat.send').length, sendsBeforeLeaseControl + 1,
      'unknown-submission lease control reaches its injected chat.send delivery error');
    assert.equal(voiceLease.ended, false, 'the caller retains its lease while the outcome requires reconciliation');

    const voiceUrl = url.replace('/api/ai/chat', `/api/frost/tasks/${taskId}/voice-response`);
    const voiceBody = { conversationId: voiceTask.repository_context.nativeAgent.conversationId,
      correlationId: voiceTask.correlation_id, result: 'Untrusted browser replacement.' };
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await fetch(voiceUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(voiceBody) });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { taskId, correlationId: voiceTask.correlation_id,
        runId: voiceTask.repository_context.nativeAgent.runId, agentId: 'frost', text: 'Fresh Frost wording.' });
    }
    assert.equal(phrasing.length, 1, 'duplicate completion polls reuse the same phrasing');
    assert.match(phrasing[0].messages[0].content, /Authoritative stored result/);
    assert.doesNotMatch(phrasing[0].messages[0].content, /Untrusted browser replacement/);
    voiceTask.result_summary = '';
    const emptyResult = await fetch(voiceUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(voiceBody) });
    assert.equal(emptyResult.status, 409, 'an empty completion is not spoken as success');
    assert.equal(phrasing.length, 1);
  } finally { await new Promise(resolve => listener.close(resolve)); }

  const conversationId = crypto.randomUUID();
  const logical = { mode: 'agent', native_agent_id: 'frost',
    native_session_key: sessionKeyFor('logical', 'frost'), native_session_id: 'logical-physical',
    dialogue: Array.from({ length: 16 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `Dialogue ${index}` })) };
  const makeContext = turnId => nativeAgentContext({
    objective: 'Current unchanged request.', mode: 'native-agent', experience: 'chat', conversationId, turnId,
  }, 'owner', async () => logical);
  const first = (await makeContext(crypto.randomUUID())).context.nativeAgent;
  const second = (await makeContext(crypto.randomUUID())).context.nativeAgent;
  assert.ok(validNativeBinding(first));
  assert.equal(first.agentId, 'frost');
  assert.notEqual(first.sessionKey, logical.native_session_key);
  assert.notEqual(first.sessionKey, second.sessionKey);
  assert.equal(first.conversationId, conversationId);
  assert.equal(first.dialogue.length, 12, 'at most six prior dialogue pairs');
  assert.equal(nativeSessionOptions(first).conversationDialogue[0].content, 'Dialogue 4');
  assert.equal(nativeSessionOptions(first).liveRequestKey, nativeSessionOptions(second).liveRequestKey);
  let borrowedReady = 0;
  let borrowedEnded = false;
  failAcceptance = false;
  assert.equal((await openclaw({ reservedRunId: crypto.randomUUID(), sessionId: 'borrowed-lease',
    agentId: 'frost', supervisorLease: {
      ready: () => { borrowedReady++; }, end: () => { borrowedEnded = true; },
    }, messages: [{ role: 'user', content: 'Borrowed lease control.' }] })).ok, true);
  assert.ok(borrowedReady > 0);
  assert.equal(borrowedEnded, false, 'the owner, not the conversation, ends an adapter lease');
  const wordingRunId = crypto.randomUUID();
  const sendsBeforeWording = rpc.filter(call => call.method === 'chat.send').length;
  assert.equal((await openclaw({ reservedRunId: wordingRunId, sessionId: 'wording-registration',
    agentId: 'frost', backgroundTask: true,
    messages: [{ role: 'user', content: 'Phrase the authoritative task result.' }] })).ok, true);
  const wordingSend = rpc.filter(call => call.method === 'chat.send').at(-1);
  assert.equal(rpc.filter(call => call.method === 'chat.send').length, sendsBeforeWording + 1);
  assert.equal(wordingSend.params.idempotencyKey, wordingRunId);
  assert.equal(wordingSend.params.timeoutMs, undefined, 'background task wording uses its caller-owned deadline');
  checkProgress = true;
  const progressLease = { readyCount: 0, signal: new AbortController().signal,
    ready() { this.readyCount++; }, async end() {} };
  assert.equal((await openclaw({ reservedRunId: crypto.randomUUID(), sessionId: 'progress-control',
    agentId: 'frost', supervisorLease: progressLease,
    messages: [{ role: 'user', content: 'Progress control.' }] })).ok, true);
  checkProgress = false;

  const realtimeStart = serverSource.indexOf('        runAgentTurn: async (turn) => {');
  const realtimeEnd = serverSource.indexOf('        synthesize:', realtimeStart);
  assert.ok(realtimeStart > 0 && realtimeEnd > realtimeStart);
  for (const talkAgentId of ['frost']) {
    const realtime = vm.runInNewContext('({' + serverSource.slice(realtimeStart, realtimeEnd) + '})', {
      crypto, performance, dialogue: [], sessionId: 'realtime-logical', talkAgentId, process: { env: {} },
      classifyTurn,
      handleFastPath: async () => null,
      parseIntent: require('../lib/householdFastPath').parseIntent,
      householdFastPath: async () => null,
      logger: { warn() {} }, clientIp: 'offline',
      readTalkAgent: async () => talkAgentId, getGatewayEnv: () => ({}),
      pkg: { version: 'test' }, runOpenclawConversation: openclaw,
      greetingTemplate: require('../lib/frostGreetingTemplate').greetingTemplate,
      resolveResponseLanguage, responseLanguageInstruction, responseLanguageFailure,
      responseLanguageUnavailable, validateResponseLanguage,
    });
    const realtimeKeys = [];
    for (let turn = 0; turn < 2; turn++) {
      const before = gatewayCalls;
      const sends = rpc.filter(call => call.method === 'chat.send').length;
      const text = turn === 0 ? 'Tell me a short story.' : 'Plan a fun evening.';
      const result = await realtime.runAgentTurn({
        agentId: 'forge', messages: [{ role: 'user', content: text }],
      });
      assert.equal(result.ok, true);
      assert.equal(result.text, 'This is the Stub Frost answer.');
      assert.equal(result.responseLanguageValidation, 'match');
      assert.equal(gatewayCalls - before, 1);
      assert.equal(rpc.filter(call => call.method === 'chat.send').length - sends, 1);
      assert.equal(lastOptions.agentId, 'frost');
      assert.equal(lastOptions.messages.length, 2 * turn + 2);
      assert.equal(lastOptions.liveRequestKey, 'realtime-logical');
      realtimeKeys.push(lastOptions.sessionId);
    }
    assert.notEqual(realtimeKeys[0], realtimeKeys[1], 'realtime voice also uses fresh physical turns');
    const beforeGreeting = gatewayCalls;
    assert.equal((await realtime.runAgentTurn({ messages: [{ role: 'user', content: 'Hallo' }] })).text, 'Hallo!');
    assert.equal(gatewayCalls, beforeGreeting, 'realtime greeting does not submit a native turn');
  }

  for (const surface of ['text', 'voice']) {
    const text = surface === 'text' ? 'Plain Chat request.' : 'Plain voice-text request.';
    const window = {};
    let submissions = 0;
    const history = [];
    const context = {
      window, historyClearing: false, isStreaming: false, chatTurnLookups: new Map(), inputEl: { value: text },
      nativeComposer: { prepare: () => [], report: message => { throw new Error(message); } },
      experience: 'chat', chatHistory: history, appendMessage() {}, persistDurableMessage() {},
      beginHandoffChatSubmission: () => () => {},
      doOpenclawTurn: async (objective, actualSurface, runtime, _signal, input) => {
        submissions++;
        assert.equal(objective, text);
        assert.equal(actualSurface, surface);
        assert.equal(runtime, 'openclaw');
        assert.equal(input.attachments.length, 0);
        const native = (await nativeAgentContext({
          objective, surface, conversationId, turnId: crypto.randomUUID(),
          mode: 'native-agent', experience: 'chat',
        }, 'owner', async () => logical)).context.nativeAgent;
        return openclaw({ reservedRunId: native.runId, sessionId: native.sessionSeed,
          agentId: native.agentId, ...nativeSessionOptions(native),
          messages: [{ role: 'user', content: objective }] });
      },
    };
    const start = surface === 'text' ? '      function sendMessage() {'
      : '      window._frostTryAgentTask = function(text, options) {';
    const end = surface === 'text' ? "      sendBtn.addEventListener('click', sendMessage);"
      : '      function openNativeBrowser(';
    const a = appSource.indexOf(start), b = appSource.indexOf(end, a);
    vm.runInNewContext(appSource.slice(a, b)
      + (surface === 'text' ? '\nwindow.sendMessage = sendMessage;' : ''), context);
    const calls = gatewayCalls;
    const sends = rpc.filter(call => call.method === 'chat.send').length;
    const result = await (surface === 'text' ? window.sendMessage() : window._frostTryAgentTask(text, {}));
    assert.equal(result.ok, true);
    assert.equal(submissions, 1, `${surface}: actual app submission dispatches once`);
    assert.equal(gatewayCalls - calls, 1);
    assert.equal(rpc.filter(call => call.method === 'chat.send').length - sends, 1);
    assert.equal(modelServerCalls, 0);
    assert.equal(rpc.at(-1).params.message.endsWith(text), true);
  }

  for (const [start, end] of [
    ['      function sendMessage() {', "      sendBtn.addEventListener('click', sendMessage);"],
    ['      window._frostTryAgentTask = function(text, options) {', '      function openNativeBrowser('],
  ]) {
    const a = appSource.indexOf(start), b = appSource.indexOf(end, a);
    assert.ok(a > 0 && b > a);
    const block = appSource.slice(a, b);
    assert.doesNotMatch(block, /resolveMcpTurnRoute|doChat\(|simpleCommandKind|isExplicitAgentDelegation/);
    assert.match(block, /doOpenclawTurn/);
  }
  console.log('Chat + voice stub smoke: one OpenClaw chat.send each; zero model-server calls; fresh contexts, bounded dialogue and failure controls passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
