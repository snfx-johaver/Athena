'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { createOpenClawRuntimeAdapter, createNativeAgentAdmission } = require('../lib/agentRuntimeAdapters');
const { METHODS, conversationAdmission, runConversation } = require('../lib/openclawConversation');
const { nativeAgentContext, validNativeBinding, matchesNativeAgentRequest } = require('../lib/nativeAgentMode');
const { readConversationOutcome, readSettledConversationOutcome } = require('../lib/nativeAgentProjection');
const { sessionKeyFor } = require('../lib/openclawAgent');
const { createAgentFabric } = require('../lib/agentFabric');
const { cancellationDiagnostic } = require('../lib/nativeCancellationDiagnostic');
const { buildKeeperRecallWorkContext, formatKeeperContext } = require('../lib/keeperChatContext');
const { projectQuestion, listNativeQuestions, answerNativeQuestion } = require('../lib/nativeQuestions');
const { createTurnSynthesizer, finalAnswer } = require('../lib/frostTurnRecovery');

const hello = () => ({ type: 'hello-ok', auth: { role: 'operator',
  scopes: ['operator.read', 'operator.write', 'operator.approvals'] }, features: { methods: [...METHODS] } });
function fixture({ mutateHello, mutateChat, pending = [], replay, resolve, failure, close, signal, describe,
  abortReceipt, failureError, progress = false, deltaEvents = [], acceptance, preference, artifacts,
  terminalOutcome, steerTarget, steerReceipt, agentId = 'frost', providerStart = false, history, status,
  spawnResult, toolResult, mutateDescribe, questionRequest, replyText = 'Runtime-owned reply' } = {}) {
  const calls = [];
  const native = { origin: 'openclaw-native-v1', transport: 'openclaw-chat-v1',
    sessionSeed: 'official-fixture', runId: 'reserved-run', sessionKey: sessionKeyFor('official-fixture', agentId),
    ...(agentId === 'forge' ? { binding: 'forge-delivery-v1', agentId } : {}) };
  const useDefaultSession = describe === undefined;
  let session = useDefaultSession ? undefined : describe?.session;
  const task = { objective: 'Original public-only user intent', repository_context: { nativeAgent: native } };
  class GatewayClient {
    constructor(options) { this.options = options; }
    start() {
      calls.push({ method: 'connect', params: { caps: this.options.caps } });
      const greeting = hello();
      if (artifacts) greeting.features.methods.push('artifacts.list');
      if (questionRequest) greeting.features.methods.push('question.list', 'question.get', 'question.resolve');
      this.options.onHelloOk(mutateHello ? mutateHello(greeting) : greeting);
    }
    stop() { calls.push({ method: 'stop' }); }
    async request(method, params) {
      calls.push({ method, params });
      if (failure === method) throw failureError || new Error('inert transport failure');
      if (method.startsWith('question.') && questionRequest) return questionRequest(method, params);
      if (method === 'sessions.describe') {
        const value = { session: useDefaultSession && session === undefined
          ? { key: native.sessionKey, sessionId: 'physical-session' } : session };
        return mutateDescribe ? mutateDescribe(value) : value;
      }
      if (method === 'sessions.create') {
        session = { key: params.key, sessionId: 'created-session' };
        return { ok: true, key: params.key, sessionId: session.sessionId, runStarted: false };
      }
      if (method === 'chat.history' && history) return history;
      if (method === 'chat.history' && spawnResult?.childSessionKey) return {
        sessionKey: native.sessionKey, sessionId: session?.sessionId || 'physical-session', hasMore: false,
        messages: [
          { role: 'toolResult', toolName: 'sessions_spawn', toolCallId: 'fixture-call',
            details: spawnResult, __openclaw: { runId: native.runId } },
          { role: 'assistant', content: [{ type: 'subagent_completion' }],
            subagentCompletions: [{ runId: spawnResult.runId, sessionKey: spawnResult.childSessionKey }],
            __openclaw: { runId: 'requester-continuation' } },
        ],
      };
      if (method === 'status' && status) return status;
      if (method === 'sessions.steerTarget') return { target: steerTarget === undefined
        ? { sessionId: 'physical-session', runId: native.runId } : steerTarget };
      if (method === 'sessions.steerActive') return steerReceipt || {
        runId: native.runId, inputId: params.idempotencyKey, status: 'accepted', receiptPersisted: true };
      if (method === 'sessions.patch') return preference || { ok: true, key: native.sessionKey,
        entry: { sessionId: session?.sessionId || 'physical-session',
          ...(params.thinkingLevel ? { thinkingLevel: params.thinkingLevel } : {}) } };
      if (method === 'artifacts.list') {
        assert.equal(params.sessionKey, native.sessionKey);
        assert.equal(params.runId, native.runId);
        assert.equal(params.messageRole, 'assistant');
        return { artifacts };
      }
      if (method === 'sessions.messages.subscribe') return { subscribed: true, key: native.sessionKey, agentId,
        approvalReplay: { sessionKey: native.sessionKey, approvals: pending, truncated: false, ...replay } };
      if (method === 'approval.resolve') return resolve || { applied: true, approval: {
        id: params.id, status: params.decision === 'deny' ? 'denied' : 'allowed',
        decision: params.decision, presentation: { kind: params.kind } } };
      if (method === 'chat.abort') {
        this.options.onEvent({ event: 'chat', payload: { runId: native.runId, sessionKey: native.sessionKey,
          seq: 2, state: 'aborted' } });
        return { aborted: true };
      }
      if (method === 'sessions.abort') return abortReceipt
        || { ok: true, status: 'aborted', abortedRunId: native.runId };
      if (method === 'chat.send') {
        if (close) this.options.onClose();
        else if (signal) signal.abort();
        else {
          let chatSequence = 0;
          if (providerStart) {
            this.options.onEvent({ event: 'chat', payload: { runId: 'foreign-run',
              sessionKey: native.sessionKey, seq: 1, state: 'status', phase: 'starting_model' } });
            this.options.onEvent({ event: 'chat', payload: { runId: native.runId, agentId: 'foreign-agent',
              sessionKey: native.sessionKey, seq: ++chatSequence, state: 'status', phase: 'starting_model' } });
            if (providerStart !== 'foreign-only') {
              this.options.onEvent({ event: 'chat', payload: { runId: native.runId,
                sessionKey: native.sessionKey, seq: ++chatSequence, state: 'status', phase: 'starting_model' } });
              this.options.onEvent({ event: 'chat', payload: { runId: native.runId,
                sessionKey: native.sessionKey, seq: ++chatSequence, state: 'status', phase: 'starting_model' } });
            }
          }
          if (progress) {
            this.options.onEvent({ event: 'chat', payload: { runId: native.runId,
              sessionKey: native.sessionKey, seq: ++chatSequence, state: 'status' } });
            this.options.onEvent({ event: 'agent', payload: { runId: native.runId,
              sessionKey: native.sessionKey, agentId, stream: 'tool', seq: 1,
              data: { phase: 'start', name: typeof progress === 'string' ? progress : 'fixture_tool',
                toolCallId: 'fixture-call' } } });
            if (spawnResult) {
              this.options.onEvent({ event: 'agent', payload: { runId: native.runId,
                sessionKey: native.sessionKey, agentId, stream: 'tool', seq: 2,
                data: { phase: 'result', name: 'sessions_spawn', toolCallId: 'fixture-call',
                  result: { details: spawnResult } } } });
            }
            if (toolResult) {
              this.options.onEvent({ event: 'agent', payload: { runId: native.runId,
                sessionKey: native.sessionKey, agentId, stream: 'tool', seq: 2,
                data: { phase: 'result', name: typeof progress === 'string' ? progress : 'fixture_tool',
                  toolCallId: 'fixture-call', result: toolResult } } });
            }
          }
          for (const delta of deltaEvents) {
            this.options.onEvent({ event: 'chat', payload: { runId: native.runId,
              sessionKey: native.sessionKey, seq: ++chatSequence, ...delta } });
          }
          const payload = { runId: native.runId, sessionKey: native.sessionKey, seq: ++chatSequence,
            state: 'final', message: { content: [{ type: 'text', text: replyText }] } };
          this.options.onEvent({ event: 'chat', payload: mutateChat ? mutateChat(payload) : payload });
        }
        return acceptance || { status: 'started', runId: native.runId };
      }
      if (method === 'agent.wait') return typeof terminalOutcome === 'function'
        ? terminalOutcome(params) : terminalOutcome || { runId: native.runId, status: 'timeout' };
      throw new Error(`Unexpected native RPC ${method}`);
    }
  }
  const options = { env: { OPENCLAW_GATEWAY_URL: 'ws://inert-native-fixture',
    OPENCLAW_GATEWAY_PASSWORD: 'fixture', OPENCLAW_AGENT_TIMEOUT_MS: '20' },
  clientPackages: { GatewayClient, PROTOCOL_VERSION: 4 }, deviceStore: { loadOrCreateDeviceIdentity: () => ({}) } };
  options.nativeAgentAdmission = createNativeAgentAdmission(options);
  const adapter = createOpenClawRuntimeAdapter(options);
  return { calls, task, options, adapter, run: onLifecycleEvent =>
    adapter.startNativeTurn(task, { signal: signal?.signal, onLifecycleEvent }) };
}

const approval = { id: 'approval-owned', status: 'pending', expiresAtMs: Date.now() + 60000,
  sourceSessionKey: 'native-child', presentation: { kind: 'plugin', title: 'Prepare test',
    description: 'Inert request only', allowedDecisions: ['allow-once', 'deny'] } };
let count = 0;
async function check(name, fn) { await fn(); count++; console.log(`ok ${name}`); }

(async () => {
  await check('tool-free recovery uses only retained results and the exact local model', async () => {
    let requestBody;
    const synthesize = createTurnSynthesizer({
      connection: () => ({ baseUrl: 'http://127.0.0.1:8080' }), model: () => 'fixture',
      verifyModel: async (selected, endpoint) => selected === 'llama/fixture' && endpoint === 'http://127.0.0.1:8080',
      fetchInference: async (_base, _route, init) => {
        requestBody = JSON.parse(init.body);
        return new Response(JSON.stringify({ model: 'fixture', choices: [{ finish_reason: 'stop',
          message: { content: 'Let me check. The answer is 42.' } }] }));
      },
    });
    const result = await synthesize({ question: 'What is the answer?',
      results: [{ tool: 'read', result: { value: 42 } }], model: 'llama/fixture' });
    assert.equal(result, 'The answer is 42.');
    assert.equal(finalAnswer('The answer is 42.\nLet me check.'), 'The answer is 42.');
    assert.deepEqual(requestBody.tools, []);
    assert.equal(requestBody.tool_choice, 'none');
    assert.equal(requestBody.model, 'fixture');
    assert.deepEqual(JSON.parse(requestBody.messages[1].content).results,
      [{ tool: 'read', result: { value: 42 } }]);
    await assert.rejects(() => synthesize({ question: 'x', results: [], model: 'other/fixture' }),
      /synthesis_model_unavailable/);
  });
  await check('native tool results recover once without replay and final narration is withheld', async () => {
    const f = fixture({ progress: 'read_fixture', toolResult: { content: [{ type: 'text', text: '42' }] },
      replyText: 'Let me grab that.',
      deltaEvents: [{ state: 'delta', deltaText: 'Let me grab that.' }],
      mutateChat(payload) { payload.message.role = 'assistant'; payload.message.provider = 'llama';
        payload.message.model = 'fixture'; return payload; } });
    let recoveryCalls = 0;
    f.options.synthesizeToolResults = async input => {
      recoveryCalls++;
      assert.equal(input.model, 'llama/fixture');
      assert.deepEqual(input.results, [{ tool: 'read_fixture',
        result: { content: [{ type: 'text', text: '42' }] } }]);
      return 'Let me check. The answer is 42.';
    };
    const events = [];
    const result = await f.run(event => events.push(event));
    assert.equal(result.ok, true);
    assert.equal(result.text, 'The answer is 42.');
    assert.equal(recoveryCalls, 1);
    assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1);
    assert.deepEqual(events.filter(event => event.type === 'runtime.answer_delta' && !event.holding).map(event => event.text),
      ['The answer is 42.']);
  });
  await check('unavailable tool evidence fails synthesis instead of returning an acknowledgement', async () => {
    const f = fixture({ progress: 'read_fixture', replyText: "I'll check." });
    let calls = 0;
    f.options.synthesizeToolResults = async () => { calls++; return 'not reached'; };
    const result = await f.run();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'synthesis_unavailable');
    assert.equal(result.stage, 'synthesis');
    assert.equal(calls, 0);
    assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1);
    const { responseLanguageStageFailure } = require('../lib/responseLanguage');
    assert.match(responseLanguageStageFailure(result.code, 'en'), /synthesize.*results/);
    assert.match(responseLanguageStageFailure(result.code, 'nl'), /resultaten.*antwoord/);
  });
  await check('an empty final with a confirmed receipt can synthesize retained tool results', async () => {
    const f = fixture({ progress: 'read_fixture', toolResult: { content: [{ type: 'text', text: '42' }] },
      replyText: '', terminalOutcome: { runId: 'reserved-run', status: 'ok',
        terminalReceipt: { runId: 'reserved-run', sessionId: 'physical-session' },
        terminalReply: { disposition: 'visible', text: '' } } });
    let attempts = 0;
    f.options.synthesizeToolResults = async () => { attempts++; return 'The answer is 42.'; };
    const result = await f.run();
    assert.equal(result.ok, true);
    assert.equal(result.text, 'The answer is 42.');
    assert.equal(attempts, 1);
    assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1);
  });
  await check('a failed synthesis is not retried or returned as an acknowledgement', async () => {
    const f = fixture({ progress: 'read_fixture', toolResult: { content: [{ type: 'text', text: '42' }] },
      replyText: 'Working on it.' });
    let attempts = 0;
    f.options.synthesizeToolResults = async () => { attempts++; throw new Error('fixture'); };
    const result = await f.run();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'synthesis_failed');
    assert.equal(result.stage, 'synthesis');
    assert.equal(attempts, 1);
    assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1);
  });
  await check('native questions recover only the exact pending Frost run and resolve one offered answer', async () => {
    const binding = { agentId: 'frost', sessionKey: 'agent:frost:fixture', runId: 'run-1' };
    const question = { ...binding, id: 'ask-fixture', status: 'pending', createdAtMs: Date.now() - 10,
      expiresAtMs: Date.now() + 60000,
      questions: [{ questionId: 'choice', header: 'Review', question: 'Choose a synthetic option',
        options: [{ label: 'Allow' }, { label: 'Deny' }] }] };
    let current = structuredClone(question), resolutions = 0;
    const request = async (method, params) => {
      if (method === 'question.list') return { questions: [current,
        { ...question, id: 'foreign', sessionKey: 'agent:frost:foreign' },
        { ...question, id: 'other-run', runId: 'run-2' }] };
      if (method === 'question.get') return { question: params.id === current.id ? current : null };
      if (method === 'question.resolve') {
        resolutions++;
        if (current.status !== 'pending') throw new Error('already answered');
        current = { ...current, status: 'answered', answers: params.answers };
        return { status: 'answered', answers: params.answers };
      }
      throw new Error('Unexpected request');
    };
    const items = await listNativeQuestions(request, binding);
    assert.equal(items.length, 1);
    assert.equal(items[0].id, question.id);
    assert.equal((await listNativeQuestions(request, binding))[0].fingerprint, items[0].fingerprint);
    await assert.rejects(answerNativeQuestion(request, binding, { id: question.id,
      fingerprint: items[0].fingerprint, answers: { choice: 'Other' } }), /offered option/);
    await assert.rejects(answerNativeQuestion(request, { ...binding, runId: 'run-2' }, {
      id: question.id, fingerprint: items[0].fingerprint, answers: { choice: 'Allow' } }), /no longer pending/);
    current.questions[0].question = 'Changed synthetic question';
    await assert.rejects(answerNativeQuestion(request, binding, { id: question.id,
      fingerprint: items[0].fingerprint, answers: { choice: 'Allow' } }), /changed/);
    current = structuredClone(question);
    await assert.rejects(answerNativeQuestion(request, { ...binding, sessionKey: 'agent:frost:wrong' }, {
      id: question.id, fingerprint: items[0].fingerprint, answers: { choice: 'Allow' } }), /no longer pending/);
    assert.deepEqual(await answerNativeQuestion(request, binding, { id: question.id,
      fingerprint: items[0].fingerprint, answers: { choice: 'Deny' } }), { submitted: true });
    assert.deepEqual(current.answers, { answers: { choice: ['Deny'] } });
    await assert.rejects(answerNativeQuestion(request, binding, { id: question.id,
      fingerprint: items[0].fingerprint, answers: { choice: 'Allow' } }), /no longer pending/);
    assert.equal(resolutions, 1);
    assert.equal(projectQuestion({ ...question, expiresAtMs: Date.now() - 1 }, binding), null);
    assert.equal(projectQuestion({ ...question, questions: [{ ...question.questions[0],
      questionId: '__proto__' }] }, binding), null);
    await assert.rejects(listNativeQuestions(async () => ({ questions: 'bad' }), binding), /unavailable/);
  });
  await check('lost question resolve response remains unconfirmed and is never retried by the adapter', async () => {
    const binding = { agentId: 'frost', sessionKey: 'agent:frost:fixture', runId: 'run-1' };
    const question = { ...binding, id: 'ask-fixture', status: 'pending', createdAtMs: Date.now() - 10,
      expiresAtMs: Date.now() + 60000, questions: [{ questionId: 'choice', header: 'Review',
        question: 'Choose', options: [{ label: 'Allow' }, { label: 'Deny' }] }] };
    const projected = projectQuestion(question, binding);
    let resolutions = 0;
    await assert.rejects(answerNativeQuestion(async method => {
      if (method === 'question.get') return { question };
      resolutions++;
      throw new Error('response lost');
    }, binding, { id: question.id, fingerprint: projected.fingerprint, answers: { choice: 'Allow' } }), /response lost/);
    assert.equal(resolutions, 1);
    await assert.rejects(answerNativeQuestion(async method => method === 'question.get'
      ? { question } : { status: 'answered', answers: { answers: { choice: ['Deny'] } } },
    binding, { id: question.id, fingerprint: projected.fingerprint, answers: { choice: 'Allow' } }),
    /decision was not confirmed/);
  });
  await check('conversation adapter projects and answers only the bound native question', async () => {
    let question, calls = 0;
    const f = fixture({ history: { sessionKey: sessionKeyFor('official-fixture', 'frost'),
      sessionId: 'physical-session', hasMore: false, totalMessages: 0, messages: [] },
    questionRequest(method, params) {
      if (method === 'question.list') return { questions: [question] };
      if (method === 'question.get') return { question };
      if (method === 'question.resolve') {
        calls++;
        return { status: 'answered', answers: params.answers };
      }
      throw new Error('unexpected question request');
    } });
    const native = f.task.repository_context.nativeAgent;
    question = { agentId: 'frost', sessionKey: native.sessionKey, runId: native.runId,
      id: 'ask-integration', status: 'pending', createdAtMs: Date.now() - 10, expiresAtMs: Date.now() + 60000,
      questions: [{ questionId: 'choice', header: 'Review', question: 'Choose',
        options: [{ label: 'Allow' }, { label: 'Deny' }] }] };
    const snapshot = await f.adapter.reconcileNativeTurn(f.task);
    assert.ok(snapshot.nativeProjection, JSON.stringify(snapshot));
    assert.equal(snapshot.nativeProjection.questions.status, 'available');
    const projected = snapshot.nativeProjection.questions.items[0];
    const result = await f.adapter.reconcileNativeTurn(f.task, {}, { kind: 'question-answer',
      question: { id: question.id, fingerprint: projected.fingerprint, answers: { choice: 'Deny' } } });
    assert.equal(result.questionSubmitted, true);
    assert.deepEqual(f.calls.find(call => call.method === 'question.resolve').params,
      { id: question.id, answers: { answers: { choice: ['Deny'] } } });
    question.runId = 'unrelated-run';
    const refused = await f.adapter.reconcileNativeTurn(f.task, {}, { kind: 'question-answer',
      question: { id: question.id, fingerprint: projected.fingerprint, answers: { choice: 'Allow' } } });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'native_question_unconfirmed');
    assert.equal(calls, 1);
  });
  await check('question status distinguishes the verified profile requirement without submitting answers', async () => {
    for (const [failureError, reason] of [
      [Object.assign(new Error('Session-scoped access requires a verified user profile.'), { code: 'FORBIDDEN' }),
        'native_question_profile_required'],
      [new Error('private upstream detail'), 'native_question_read_failed'],
    ]) {
      const f = fixture({ failure: 'question.list', failureError, questionRequest() {
        throw new Error('No question action should be invoked');
      }, history: { sessionKey: sessionKeyFor('official-fixture', 'frost'),
        sessionId: 'physical-session', hasMore: false, totalMessages: 0, messages: [] } });
      const snapshot = await f.adapter.reconcileNativeTurn(f.task);
      assert.deepEqual(snapshot.nativeProjection.questions, { status: 'unavailable', reason, items: [] });
      assert.equal(f.calls.filter(call => call.method === 'question.list').length, 1);
      assert.equal(f.calls.some(call => call.method === 'question.resolve'), false);
      assert.doesNotMatch(JSON.stringify(snapshot), /private upstream detail/);
    }
  });
  await check('native request observation is bound to the reserved run and precedes chat.send', async () => {
    const f = fixture();
    const requests = [];
    const result = await f.adapter.startNativeTurn(f.task, {
      onNativeRequest(event) {
        assert.equal(f.calls.some(call => call.method === 'chat.send'), false);
        requests.push(event);
      },
    });
    assert.equal(result.ok, true);
    assert.deepEqual(requests, [{ runtimeRunId: f.task.repository_context.nativeAgent.runId }]);
    const rejected = fixture({ failure: 'sessions.describe' });
    const absent = [];
    assert.equal((await rejected.adapter.startNativeTurn(rejected.task, {
      onNativeRequest: event => absent.push(event),
    })).ok, false);
    assert.deepEqual(absent, []);
  });

  await check('Frost voice turns carry only six plain dialogue messages into the shared Chat agent', async () => {
    const f = fixture({ agentId: 'frost', describe: { session: null } });
    const dialogue = Array.from({ length: 10 }, (_, index) =>
      ({ role: index % 2 ? 'assistant' : 'user', content: `plain-dialogue-${index}` }));
    const result = await runConversation({
      ...f.options, agentId: 'frost', sessionId: 'official-fixture', reservedRunId: 'reserved-run',
      timeoutMs: 20000, experienceEnvelope: { experience: 'chat' },
      conversationDialogue: [...dialogue,
        { role: 'tool', content: 'old-private-tool-evidence' },
        { role: 'assistant', content: 'old-private-tool-evidence', tool_calls: [{}] }],
      messages: [{ role: 'user', content: 'Check the calendar and then ask HEARTH about the lights.' }],
    }, { sessionKeyFor, readAgentConfig: () => ({ configured: true, password: 'fixture' }) });
    assert.equal(result.ok, true, result.summary);
    const submissions = f.calls.filter(call => call.method === 'chat.send');
    assert.equal(submissions.length, 1, 'no application-level replay or duplicate handoff');
    const sent = submissions[0].params;
    assert.ok(sent.message.endsWith('Current user message:\nCheck the calendar and then ask HEARTH about the lights.'));
    assert.deepEqual(JSON.parse(sent.message.split('\n')[1]), dialogue.slice(-6));
    assert.doesNotMatch(sent.message, /old-private-tool-evidence|plain-dialogue-3/);
    assert.equal(sent.agentId, 'frost');
    const patch = f.calls.find(call => call.method === 'sessions.patch').params;
    assert.equal(patch.model, null, 'the configured Frost model stays authoritative');
    assert.equal(patch.expectedSessionId, 'created-session');
    assert.equal(patch.thinkingLevel, undefined, 'voice does not impose a separate agent setting');
    assert.equal(sent.workContext.page, 'frost-chat');
    assert.equal(f.calls.find(call => call.method === 'sessions.create').params.category, 'frost-chat');
  });
  await check('Frost voice continues its owned native session without creating a split-agent session', async () => {
    const agentId = 'frost';
    const sessionKey = sessionKeyFor('official-fixture', agentId);
    const f = fixture({ agentId, describe: { session: {
      key: sessionKey, sessionId: 'physical-session', modelProvider: 'llama', model: 'qwen3.8:27b',
    } } });
    Object.assign(f.task.repository_context.nativeAgent, { binding: 'native-chat-turn-v1', agentId });
    const result = await runConversation({
      ...f.options, agentId, sessionId: 'official-fixture', reservedRunId: 'reserved-run',
      nativeSession: { agentId, sessionKey, sessionId: 'physical-session' },
      messages: [{ role: 'user', content: 'Check the calendar.' }],
    }, { sessionKeyFor, readAgentConfig: () => ({ configured: true, password: 'fixture' }) });
    assert.equal(result.ok, true, result.summary);
    assert.equal(f.calls.find(call => call.method === 'sessions.describe').params.key, sessionKey);
    assert.equal(f.calls.some(call => call.method === 'chat.send'), true);
    assert.equal(f.calls.some(call => call.method === 'sessions.create'), false);
    assert.equal(f.calls.some(call => call.method === 'sessions.patch'), false);
  });
  await check('pure Chat greetings use a local template without submitting a native turn', async () => {
    const f = fixture({ agentId: 'frost' });
    const native = f.task.repository_context.nativeAgent;
    native.binding = 'native-chat-turn-v1';
    native.agentId = 'frost';
    native.envelope = { experience: 'chat' };
    f.task.objective = 'Hallo!';
    const result = await f.run();
    assert.equal(result.text, 'Hallo!', JSON.stringify(result));
    assert.equal(result.protocol, 'athena-template-v1');
    assert.deepEqual(result.nativeSubmission, { runId: native.runId, state: 'not_submitted' });
    assert.equal(f.calls.length, 0);

    for (const [objective, answer] of [['Hoi Frost', 'Hallo!'], ['Good morning', 'Hello!']]) {
      const greeting = fixture({ agentId: 'frost' });
      Object.assign(greeting.task.repository_context.nativeAgent, {
        binding: 'native-chat-turn-v1', agentId: 'frost', envelope: { experience: 'chat' },
      });
      greeting.task.objective = objective;
      assert.equal((await greeting.run()).text, answer);
      assert.equal(greeting.calls.length, 0, objective);
    }

    for (const objective of ['Hallo, wat is de tijd?', 'Hallo frost, hoe gaat het?', 'hello there']) {
      const dutch = /^(?:hallo|Hoi)/i.test(objective);
      const replyText = dutch ? 'Het runtime antwoord is klaar.' : 'This is a runtime-owned English reply.';
      const other = fixture({ agentId: 'frost', replyText });
      Object.assign(other.task.repository_context.nativeAgent, {
        binding: 'native-chat-turn-v1', agentId: 'frost', envelope: { experience: 'chat' },
      });
      other.task.objective = objective;
      assert.equal((await other.run()).text, replyText);
      assert.ok(other.calls.some(call => call.method === 'chat.send'));
    }
    const attached = fixture({ agentId: 'frost' });
    Object.assign(attached.task.repository_context.nativeAgent, {
      binding: 'native-chat-turn-v1', agentId: 'frost', envelope: { experience: 'chat' },
      attachments: [{ type: 'text', content: 'fixture' }],
    });
    attached.task.objective = 'Hallo';
    await attached.run();
    assert.ok(attached.calls.some(call => call.method === 'chat.send'));

    for (const variant of ['background', 'handoff', 'parent', 'model', 'scope', 'other-agent']) {
      const other = fixture({ agentId: 'frost' });
      const binding = other.task.repository_context.nativeAgent;
      Object.assign(binding, { binding: 'native-chat-turn-v1', agentId: 'frost',
        envelope: { experience: 'chat' } });
      other.task.objective = 'Hallo';
      if (variant === 'background') binding.executionMode = 'background';
      if (variant === 'handoff') binding.chatHandoff = { sourceTaskId: 'fixture' };
      if (variant === 'parent') other.task.parent_task_id = 'fixture';
      if (variant === 'model') other.task.repository_context.chatModel = 'local/explicit';
      if (variant === 'scope') binding.capabilityScope = {};
      if (variant === 'other-agent') binding.agentId = 'main';
      assert.notEqual((await other.run()).protocol, 'athena-template-v1', variant);
    }
  });
  await check('Keeper recall reaches the Frost chat.send workContext and unknown states stay explicit', async () => {
    for (const [name, keeperContext, expected] of [
      ['retrieved fact', buildKeeperRecallWorkContext({
        status: 'injected',
        context: 'Private Keeper recall evidence: office temperature preference is 21 C.',
      }), 'office temperature'],
    ]) {
      const f = fixture({ agentId: 'frost' });
      const result = await runConversation({
        ...f.options,
        agentId: 'frost',
        sessionId: 'official-fixture',
        reservedRunId: 'reserved-run',
        timeoutMs: 20_000,
        keeperContext,
        messages: [{ role: 'user', content: 'What temperature do we keep the office at?' }],
      }, {
        sessionKeyFor,
        readAgentConfig: () => ({ configured: true, password: 'fixture', timeoutMs: 20_000 }),
      });
      assert.equal(result.ok, true, name);
      const sent = f.calls.find(call => call.method === 'chat.send')?.params;
      assert.ok(sent, `${name}: chat.send was submitted`);
      assert.match(sent.workContext.selection, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), name);
      assert.match(sent.message, /Answer the current user message using relevant Keeper facts/);
      assert.match(sent.message, /Current user message:\nWhat temperature do we keep the office at\?$/);
      assert.equal(sent.timeoutMs, 20_000, `${name}: native turn budget is 20 seconds`);
    }
  });
  await check('Keeper selection respects stock chat.send admission at the boundary', async () => {
    const make = value => formatKeeperContext({ engine: 'pgvector', retrieval: 'semantic',
      results: [{ predicate: 'preference', value }] });
    const base = make('x').length - 1;
    const selection = make('x'.repeat(640 - base));
    assert.equal(selection.length, 640);
    const f = fixture({ agentId: 'frost' });
    const options = { ...f.options, agentId: 'frost', sessionId: 'official-fixture',
      reservedRunId: 'reserved-run', timeoutMs: 20_000, keeperContext: selection,
      messages: [{ role: 'user', content: 'What did we decide earlier?' }] };
    const dependencies = { sessionKeyFor,
      readAgentConfig: () => ({ configured: true, password: 'fixture', timeoutMs: 20_000 }) };
    assert.equal((await runConversation(options, dependencies)).ok, true);
    const sent = f.calls.find(call => call.method === 'chat.send').params;
    assert.equal(sent.workContext.selection, selection);
    if (process.env.KEEPER_PINNED_SCHEMA) {
      const schema = require(process.env.KEEPER_PINNED_SCHEMA).definitions.ChatSendParams;
      const Ajv = require('ajv');
      const validate = new Ajv({ strict: false }).compile(schema);
      assert.equal(validate(sent), true, JSON.stringify(validate.errors));
      const invalid = { ...sent, workContext: { ...sent.workContext, selection: selection + 'x' } };
      assert.equal(validate(invalid), false, 'stock schema must reject 641 characters');
    }
    const rejected = fixture({ agentId: 'frost' });
    const response = await runConversation({ ...options, ...rejected.options, keeperContext: selection + 'x' }, dependencies);
    assert.equal(response.ok, false);
    assert.equal(rejected.calls.some(call => call.method === 'chat.send'), false);
  });
  await check('new native task sessions retain the selected Frost experience category', async () => {
    const f = fixture({ describe: { session: null } });
    f.task.repository_context.nativeAgent.envelope = { experience: 'agent' };
    const result = await f.run();
    assert.equal(result.ok, true);
    const created = f.calls.find(call => call.method === 'sessions.create');
    assert.deepEqual(created.params, {
      key: f.task.repository_context.nativeAgent.sessionKey,
      agentId: 'frost',
      category: 'frost-agent',
    });
  });
  await check('delegated replies select the bound final receipt instead of interim acknowledgements', async () => {
    const text = 'There are 497 trailing zeros. The completed child result agrees with the independent check.';
    for (const voice of [false, true]) {
      const agentId = 'frost';
      const f = fixture({ agentId, progress: 'sessions_spawn',
        ...(voice ? { describe: { session: null } } : {}),
        spawnResult: { status: 'accepted', runId: 'child-run', childSessionKey: 'native-child' },
        mutateChat(payload) {
          payload.yielded = true;
          payload.message.content = [{ type: 'text', text: "I'll delegate this to the depth model.\n\n" + text }];
          return payload;
        },
        terminalOutcome: ({ runId }) => runId === 'reserved-run'
          ? { runId, status: 'ok', yielded: true }
          : { runId, status: 'ok',
            terminalReceipt: { runId, sessionId: voice ? 'created-session' : 'physical-session',
              terminalDisposition: 'visible' },
            terminalReply: { disposition: 'visible', text } },
      });
      const deltas = [];
      const onLifecycleEvent = event => { if (event.type === 'runtime.answer_delta') deltas.push(event); };
      const timing = [];
      const originalLog = console.log;
      console.log = (prefix, payload) => {
        if (prefix === '[Frost] latency') timing.push(JSON.parse(payload));
      };
      let result;
      try {
        result = voice ? await runConversation({
          ...f.options, agentId, sessionId: 'official-fixture', reservedRunId: 'reserved-run',
          messages: [{ role: 'user', content: 'Check the number of trailing zeros.' }], onLifecycleEvent,
        }, { sessionKeyFor, readAgentConfig: () => ({ configured: true, password: 'fixture' }) })
          : await f.run(onLifecycleEvent);
      } finally {
        console.log = originalLog;
      }
      assert.equal(result.ok, true, agentId);
      assert.equal(result.text, text);
      assert.equal(result.nativeOutcome.evidenceSource, 'stock-requester-completion');
      assert.equal(result.nativeOutcome.status, 'continuation_observed');
      assert.equal(result.nativeOutcome.runId, 'reserved-run');
      assert.equal(result.nativeOutcome.continuationRunId, 'requester-continuation');
      assert.ok(deltas.some(event => event.replace === true && event.text === text));
      assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1);
      const observed = timing.filter(row => row.event === 'delegation_child_completion_observed');
      assert.equal(observed.length, 1);
      assert.equal(observed[0].turn, 'reserved-run');
      assert.equal(observed[0].callId, 'fixture-call');
      assert.equal(observed[0].tool, 'sessions_spawn');
      assert.equal(observed[0].status, 'observed');
      assert.equal(observed[0].boundaryKind, 'native_child_completion_observed_in_settled_continuation');
      assert(Number.isInteger(observed[0].elapsedMs) && observed[0].elapsedMs >= 0);
      assert.doesNotMatch(JSON.stringify(observed), /child-run|native-child|requester-continuation/);
    }
  });
  await check('a deferred continuation acknowledgement fails at synthesis', async () => {
    const text = 'Working on it.';
    const f = fixture({ agentId: 'frost', progress: 'sessions_spawn',
      spawnResult: { status: 'accepted', runId: 'child-run', childSessionKey: 'native-child' },
      mutateChat(payload) { payload.yielded = true; return payload; },
      terminalOutcome: ({ runId }) => runId === 'reserved-run'
        ? { runId, status: 'ok', yielded: true }
        : { runId, status: 'ok', terminalReceipt: { runId, sessionId: 'physical-session',
          terminalDisposition: 'visible' }, terminalReply: { disposition: 'visible', text } },
    });
    const result = await f.run();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'synthesis_unavailable');
    assert.equal(result.stage, 'synthesis');
    assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1);
  });
  await check('delegated reply recovery rejects missing, hidden and foreign terminal receipts', async () => {
    for (const mutation of ['missing', 'hidden', 'foreign-run', 'foreign-session']) {
      const terminalOutcome = { runId: 'requester-continuation', status: 'ok',
        terminalReceipt: { runId: 'requester-continuation', sessionId: 'physical-session',
          terminalDisposition: 'visible' },
        terminalReply: { disposition: 'visible', text: 'Completed answer.' } };
      if (mutation === 'missing') delete terminalOutcome.terminalReceipt;
      if (mutation === 'hidden') terminalOutcome.terminalReply.disposition = 'suppressed';
      if (mutation === 'foreign-run') terminalOutcome.terminalReceipt.runId = 'foreign-run';
      if (mutation === 'foreign-session') terminalOutcome.terminalReceipt.sessionId = 'foreign-session';
      const f = fixture({ progress: 'sessions_spawn',
        terminalOutcome: ({ runId }) => runId === 'reserved-run'
          ? { runId, status: 'ok', yielded: true } : terminalOutcome,
        spawnResult: { status: 'accepted', runId: 'child-run', childSessionKey: 'native-child' } });
      const timing = [];
      const originalLog = console.log;
      console.log = (prefix, payload) => {
        if (prefix === '[Frost] latency') timing.push(JSON.parse(payload));
      };
      let result;
      try { result = await f.run(); }
      finally { console.log = originalLog; }
      assert.equal(result.ok, false, mutation);
      assert.equal(result.code, 'native_continuation_unavailable', mutation);
      assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1, mutation);
      assert(!timing.some(row => row.event === 'delegation_child_completion_observed'),
        'unverified continuation does not report child completion');
    }
  });
  await check('stock dispatch_action spawn history retains exact multi-wave correlation', async () => {
    const root = 'reserved-run';
    const sessionKey = sessionKeyFor('official-fixture', 'frost');
    const sessionId = 'physical-session';
    const child = (runId, childSessionKey, owner) => ({
      role: 'toolResult', toolName: 'dispatch_action', __openclaw: { runId: owner },
      content: [{ type: 'text', text: JSON.stringify({ tool: { name: 'sessions_spawn' },
        result: { content: [{ type: 'text', text: JSON.stringify({
          status: 'accepted', runId, childSessionKey,
        }) }] } }) }],
    });
    const completion = (runId, key, owner) => ({
      role: 'assistant', __openclaw: { runId: owner }, content: [{ type: 'subagent_completion' }],
      subagentCompletions: [{ runId, sessionKey: key }],
    });
    const messages = [child('child-a', 'session-a', root), completion('child-a', 'session-a', 'next-a'),
      child('child-b', 'session-b', 'next-a'), completion('child-b', 'session-b', 'next-b')];
    const history = { sessionKey, sessionId, hasMore: false, messages };
    const reply = { runId: 'next-b', status: 'ok',
      terminalReceipt: { runId: 'next-b', sessionId, terminalDisposition: 'visible' },
      terminalReply: { disposition: 'visible', text: 'Final answer.' } };
    async function read(overrides = {}) {
      return readConversationOutcome(async (method, params) => {
        if (method === 'sessions.describe') return { session: { key: sessionKey, sessionId } };
        if (method === 'chat.history') {
          assert.equal(Object.hasOwn(params, 'sessionId'), false, 'stock rejects sessionId without messageId');
          return overrides.history || history;
        }
        if (method === 'agent.wait') return params.runId === root
          ? { runId: root, status: 'ok', yielded: true } : overrides.reply || reply;
        throw new Error(`Unexpected ${method}`);
      }, { sessionKey, agentId: 'frost', runId: root });
    }
    const outcome = await read();
    assert.equal(outcome.status, 'continuation_observed');
    assert.deepEqual(outcome.delegation.children.map(item => [item.requesterRunId, item.continuationRunId]),
      [[root, 'next-a'], ['next-a', 'next-b']]);
    const broken = structuredClone(history);
    broken.messages[0].content[0].text = '{"tool":{"name":"sessions_spawn"},"result":{}}';
    assert.equal((await read({ history: broken })).status, 'unknown');
    assert.equal((await read({ reply: { runId: 'next-b', status: 'ok', endedAt: 1 } })).status, 'unknown');
    const ambiguous = structuredClone(history);
    delete ambiguous.messages[1].__openclaw.runId;
    assert.equal((await read({ history: ambiguous })).status, 'unknown');
    const toolSearchTruncated = structuredClone(history);
    toolSearchTruncated.messages.unshift({ role: 'toolResult', toolName: 'tool_search',
      __openclaw: { runId: root, truncated: true } });
    assert.equal((await read({ history: toolSearchTruncated })).status, 'continuation_observed');
    const spawnTruncated = structuredClone(history);
    spawnTruncated.messages[0].__openclaw.truncated = true;
    assert.equal((await read({ history: spawnTruncated })).status, 'unknown');
    const branching = structuredClone(history);
    branching.messages.push(child('child-c', 'session-c', root), completion('child-c', 'session-c', 'next-c'));
    assert.equal((await read({ history: branching, reply: { ...reply, runId: 'next-c',
      terminalReceipt: { ...reply.terminalReceipt, runId: 'next-c' } } })).status, 'unknown');
  });
  await check('a spawn start or rejected spawn does not invalidate an ordinary native final reply', async () => {
    for (const spawnResult of [undefined, { status: 'error', error: 'not-accepted' }]) {
      const f = fixture({ progress: 'sessions_spawn', spawnResult });
      const result = await f.run();
      assert.equal(result.ok, true);
      assert.equal(result.text, 'Runtime-owned reply');
      assert.equal(result.nativeOutcome.evidenceSource, 'native-chat-final');
      assert.equal(f.calls.some(call => call.method === 'agent.wait'), false);
    }
  });
  await check('background turns keep native task-session identity and native runtime duration defaults', async () => {
    const f = fixture({ terminalOutcome: { runId: 'reserved-run', status: 'ok',
      terminalReceipt: { runId: 'reserved-run', sessionId: 'physical-session' },
      terminalReply: { disposition: 'visible', text: 'Runtime-owned reply' } } });
    f.task.repository_context.nativeAgent.executionMode = 'background';
    const result = await f.run();
    assert.equal(result.ok, true);
    const dispatched = f.calls.find(call => call.method === 'chat.send').params;
    assert.equal(Object.hasOwn(dispatched, 'timeoutMs'), false,
      'the foreground RPC observation deadline must not become a two-minute task execution limit');
    assert.equal(dispatched.idempotencyKey, f.task.repository_context.nativeAgent.runId);
    assert.equal(dispatched.sessionKey, f.task.repository_context.nativeAgent.sessionKey);
  });
  await check('background reports select the exact final receipt after a failed tool without deduplicating text', async () => {
    for (const text of ['FINISH_DIRECT_DUMMY_OK', 'First part.\n\nSecond part.\n\nFirst part.']) {
      const f = fixture({ progress: 'dispatch_action',
        toolResult: { isError: true, content: [{ type: 'text', text: 'Unknown tool id agent_handoff' }] },
        mutateChat(payload) {
          payload.message.content = [{ type: 'text', text: 'FINISH_DIRECT_DUMMY_OK\n\n' + text }];
          return payload;
        },
        terminalOutcome: { runId: 'reserved-run', status: 'ok',
          terminalReceipt: { runId: 'reserved-run', sessionId: 'physical-session' },
          terminalReply: { disposition: 'visible', text } } });
      f.task.repository_context.nativeAgent.executionMode = 'background';
      const result = await f.run();
      assert.equal(result.ok, true);
      assert.equal(result.text, text, 'the native final is preserved verbatim, including intentional repeated paragraphs');
      assert.equal(result.nativeOutcome.evidenceSource, 'native-terminal-receipt');
      assert.equal(f.calls.filter(call => call.method === 'agent.wait').length, 1);
      assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1);
      assert.equal(f.calls.some(call => call.method === 'chat.history'), false);
    }
  });
  await check('background final publication is re-observed without replaying the admitted turn', async () => {
    let waits = 0;
    const text = 'Bound final reply, not the aggregate chat final.';
    const f = fixture({
      history: { sessionKey: sessionKeyFor('official-fixture', 'frost'),
        sessionId: 'physical-session', hasMore: false, totalMessages: 0, messages: [] },
      terminalOutcome() {
        waits++;
        return waits === 1 ? { runId: 'reserved-run', status: 'timeout' }
          : { runId: 'reserved-run', status: 'ok',
            terminalReceipt: { runId: 'reserved-run', sessionId: 'physical-session' },
            terminalReply: { disposition: 'visible', text } };
      },
    });
    f.task.repository_context.nativeAgent.executionMode = 'background';
    const result = await f.run();
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.text, text);
    assert.equal(waits, 2);
    assert.equal(result.nativeOutcome.observationAttempts, 2);
    assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1);
    assert.equal(f.calls.filter(call => call.method === 'chat.history').length, 1);
  });
  await check('background reports reject unbound or suppressed terminal replies instead of using aggregate text', async () => {
    for (const mutation of ['missing', 'hidden', 'foreign-run', 'foreign-session']) {
      const terminalOutcome = { runId: 'reserved-run', status: 'ok',
        terminalReceipt: { runId: 'reserved-run', sessionId: 'physical-session' },
        terminalReply: { disposition: 'visible', text: 'Final only' } };
      if (mutation === 'missing') delete terminalOutcome.terminalReceipt;
      if (mutation === 'hidden') terminalOutcome.terminalReply.disposition = 'suppressed';
      if (mutation === 'foreign-run') terminalOutcome.terminalReceipt.runId = 'foreign-run';
      if (mutation === 'foreign-session') terminalOutcome.terminalReceipt.sessionId = 'foreign-session';
      const f = fixture({ terminalOutcome });
      f.task.repository_context.nativeAgent.executionMode = 'background';
      const result = await f.run();
      assert.equal(result.ok, false, mutation);
      assert.equal(result.code, 'native_outcome_unavailable', mutation);
      assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1, mutation);
    }
  });
  await check('retained final observations remain bounded and pin every read to the admitted physical session', async () => {
    const unbound = await readSettledConversationOutcome(async () => {
      assert.fail('A missing admitted physical session must not issue even a read RPC');
    }, { sessionKey: 'agent:frost:fixture', agentId: 'frost', runId: 'reserved-run' });
    assert.equal(unbound.reason, 'session_binding_unavailable');
    assert.equal(unbound.observationAttempts, 0);
    for (const transition of ['physical-session', 'lifecycleRevision', 'sessionModelRevision']) {
      for (const boundary of ['during-read', 'between-reads']) {
        let waits = 0, afterWaitDescriptions = 0;
        const f = fixture({
          history: { sessionKey: sessionKeyFor('official-fixture', 'frost'),
            sessionId: 'physical-session', hasMore: false, totalMessages: 0, messages: [] },
          mutateDescribe(value) {
            if (waits) afterWaitDescriptions++;
            const changed = boundary === 'during-read' ? waits > 0 : afterWaitDescriptions >= 2;
            return { session: { ...value.session,
              ...(transition === 'physical-session' ? { sessionId: changed ? 'recreated-session' : 'physical-session' }
                : { [transition]: changed ? 'changed-revision' : 'admitted-revision' }) } };
          },
          terminalOutcome() {
            waits++;
            if (boundary === 'between-reads' && waits === 1) return { runId: 'reserved-run', status: 'timeout' };
            return { runId: 'reserved-run', status: 'ok',
              terminalReceipt: { runId: 'reserved-run', sessionId: 'physical-session' },
              terminalReply: { disposition: 'visible', text: 'Do not accept an unbound reply.' } };
          },
        });
        f.task.repository_context.nativeAgent.executionMode = 'background';
        const result = await f.run();
        assert.equal(result.ok, false, transition);
        assert.equal(result.code, 'native_outcome_unavailable', transition);
        assert.equal(result.nativeOutcome.reason, 'session_binding_changed', transition);
        assert.equal(waits, boundary === 'during-read' ? 1 : 2, transition);
        assert.equal(result.nativeOutcome.observationAttempts, waits, transition);
        assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1, transition);
        assert.equal(f.calls.filter(call => call.method === 'chat.history').length,
          boundary === 'during-read' ? 0 : 1, transition);
      }
    }
  });
  await check('only a bound visible empty receipt is classified empty and unavailable diagnostics retain no reply text', async () => {
    for (const kind of ['empty', 'suppressed', 'missing-receipt']) {
      const terminalOutcome = { runId: 'reserved-run', status: 'ok',
        terminalReceipt: { runId: 'reserved-run', sessionId: 'physical-session' },
        terminalReply: { disposition: kind === 'suppressed' ? 'suppressed' : 'visible',
          text: kind === 'empty' ? '  \n' : 'private-reply-sentinel' } };
      if (kind === 'missing-receipt') delete terminalOutcome.terminalReceipt;
      const f = fixture({ terminalOutcome });
      f.task.repository_context.nativeAgent.executionMode = 'background';
      const result = await f.run();
      assert.equal(result.ok, false, kind);
      assert.equal(result.code, kind === 'empty' ? 'native_empty_reply' : 'native_outcome_unavailable', kind);
      assert.equal(result.nativeOutcome.reason, { empty: 'terminal_reply_empty',
        suppressed: 'terminal_reply_not_visible',
        'missing-receipt': 'terminal_outcome_not_retained_or_pending' }[kind]);
      assert.equal(result.nativeOutcome.observationAttempts, kind === 'missing-receipt' ? 3 : 1, kind);
      assert.equal(JSON.stringify(result.nativeOutcome).includes('private-reply-sentinel'), false, kind);
      assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1, kind);
    }
  });
  await check('a receiptless hook-handled visible reply is accepted only with the live-chat opt-in', async () => {
    const session = { key: 'agent:frost:s', sessionId: 'sid', lifecycleRevision: 'l', sessionModelRevision: 'm' };
    const request = async method => method === 'sessions.describe' ? { session }
      : { runId: 'r1', status: 'ok', terminalReply: { disposition: 'visible', text: 'Het is 8 graden.' } };
    const binding = { sessionKey: session.key, agentId: 'frost', runId: 'r1', sessionId: 'sid' };
    const strict = await readSettledConversationOutcome(request, binding);
    assert.notEqual(strict.status, 'reply_observed');
    const live = await readSettledConversationOutcome(request, { ...binding, allowUnreceipted: true });
    assert.equal(live.status, 'reply_observed');
    assert.equal(live.text, 'Het is 8 graden.');
    const foreign = await readSettledConversationOutcome(
      async m => m === 'sessions.describe' ? { session } : { runId: 'other', status: 'ok',
        terminalReply: { disposition: 'visible', text: 'x' } }, { ...binding, allowUnreceipted: true });
    assert.notEqual(foreign.status, 'reply_observed');
  });
  await check('background turns retain the authenticated source agent without accepting caller identity', async () => {
    const conversationId = '00000000-0000-4000-8000-000000000001';
    const readConversation = async (owner, id) => owner === 'alice' && id === conversationId
      ? { mode: 'agent', native_agent_id: 'atlas', native_session_key: 'agent:atlas:source',
        native_session_id: 'source-physical-session' } : null;
    const input = { turnId: '00000000-0000-4000-8000-000000000002', conversationId,
      objective: 'Inspect the requested code change', mode: 'native-task', experience: 'agent', agentId: 'forge' };
    const admitted = await nativeAgentContext(input, 'alice', readConversation);
    assert(admitted.context);
    const native = admitted.context.nativeAgent;
    assert.equal(native.binding, 'native-task-session-v1');
    assert.equal(native.agentId, 'atlas');
    assert.equal(native.sessionKey, sessionKeyFor(native.sessionSeed, 'atlas'));
    assert.notEqual(native.sessionKey, 'agent:atlas:source',
      'A background task owns a fresh session, not the source conversation session');
    assert.equal(native.sessionId, undefined, 'A newly created task session has no borrowed physical session ID');
    assert.equal(validNativeBinding(native), true);
    const retry = await nativeAgentContext(input, 'alice', readConversation);
    assert.equal(retry.context.nativeAgent.sessionKey, native.sessionKey);
    assert.equal(matchesNativeAgentRequest({ repository_context: { nativeAgent: native } }, retry.context), true);
    assert.equal(matchesNativeAgentRequest({ repository_context: { nativeAgent: native } }, {
      ...retry.context, nativeAgent: { ...retry.context.nativeAgent, agentId: 'main' },
    }), false, 'An idempotent retry cannot cross the authenticated agent binding');
    assert.equal(validNativeBinding({ ...native, agentId: 'main' }), false,
      'Changing the bound agent must invalidate the task session key');
    assert.equal(validNativeBinding({ ...native, sessionKey: 'agent:main:foreign' }), false,
      'A foreign agent session key cannot be attached to the task');
    assert.equal(validNativeBinding({ ...native, sessionId: 'foreign-physical-session' }), false,
      'A task-owned session cannot borrow a physical session ID');
    assert.equal((await nativeAgentContext(input, 'bob', readConversation)).status, 404,
      'Another owner cannot derive a task from this conversation binding');
    assert.equal((await nativeAgentContext({ ...input, experience: 'code',
      codeContext: { projectId: conversationId } }, 'alice', readConversation)).status, 400,
    'A non-FORGE agent binding cannot claim the Code experience');
    assert.equal((await nativeAgentContext({ ...input, repositoryContext: {
      nativeAgent: { ...native, agentId: 'forge' },
    } }, 'alice', readConversation)).status, 409, 'Client-supplied native identity remains rejected');
  });
  await check('retired split sessions stay readable but new turns do not route to them', async () => {
    for (const agentId of ['frost-mind', 'frost-voice']) {
      const conversationId = crypto.randomUUID();
      const readConversation = async (owner, id) => owner === 'alice' && id === conversationId
        ? { mode: 'agent', native_agent_id: agentId, native_session_key: `agent:${agentId}:legacy`,
          native_session_id: `legacy-${agentId}-session` } : null;
      const input = { turnId: crypto.randomUUID(), conversationId, objective: 'Continue this Agent session',
        mode: 'native-agent', experience: 'agent' };
      const resumed = await nativeAgentContext(input, 'alice', readConversation);
      assert.equal(resumed.status, 409, agentId);
      assert.match(resumed.error, /read-only; start a new Frost conversation/i, agentId);

      const background = await nativeAgentContext({ ...input, turnId: crypto.randomUUID(), mode: 'native-task' },
        'alice', readConversation);
      assert.equal(background.context.nativeAgent.agentId, undefined, agentId);
      assert.equal(background.context.nativeAgent.sessionKey,
        sessionKeyFor(background.context.nativeAgent.sessionSeed, 'frost'), agentId);
      assert.equal(background.context.nativeAgent.executionMode, 'background', agentId);
      assert.equal(validNativeBinding(background.context.nativeAgent), true, agentId);
    }
  });
  await check('background selected-agent turns preserve identity for chat and steering', async () => {
    const f = fixture({ agentId: 'atlas',
      terminalOutcome: { runId: 'reserved-run', status: 'ok',
        terminalReceipt: { runId: 'reserved-run', sessionId: 'physical-session' },
        terminalReply: { disposition: 'visible', text: 'Runtime-owned reply' } },
      mutateHello: value => ({ ...value,
      features: { methods: [...METHODS, 'sessions.steerTarget', 'sessions.steerActive'] } }) });
    const native = f.task.repository_context.nativeAgent;
    native.binding = 'native-task-session-v1';
    native.agentId = 'atlas';
    native.sessionSeed = 'owner-bound-task-session';
    native.sessionKey = sessionKeyFor(native.sessionSeed, 'atlas');
    native.executionMode = 'background';
    assert.equal(validNativeBinding(native), true);
    const result = await f.run();
    assert.equal(result.ok, true);
    const sent = f.calls.find(call => call.method === 'chat.send').params;
    assert.equal(sent.agentId, 'atlas');
    assert.equal(sent.sessionKey, native.sessionKey);
    assert.equal(sent.idempotencyKey, native.runId);
    const steering = await f.adapter.sendMessage(f.task, 'Continue with the bounded check.', 'atlas-input');
    assert.equal(steering.ok, true);
    assert.deepEqual(f.calls.find(call => call.method === 'sessions.steerTarget').params,
      { sessionKey: native.sessionKey, agentId: 'atlas' });
    assert.equal(f.calls.find(call => call.method === 'sessions.steerActive').params.runId, native.runId);
    assert.equal(f.calls.find(call => call.method === 'sessions.steerActive').params.sessionKey, native.sessionKey);

    const foreign = fixture({ agentId: 'atlas',
      describe: { session: { key: 'agent:atlas:foreign', sessionId: 'foreign-physical-session' } } });
    Object.assign(foreign.task.repository_context.nativeAgent, native);
    const rejected = await foreign.run();
    assert.equal(rejected.ok, false, 'A foreign session description cannot satisfy the task binding');
    assert.equal(rejected.code, 'native_session_unverified');
    assert.equal(foreign.calls.some(call => call.method === 'chat.send'), false);
  });
  await check('task steering accepts its own run and rejects a different active run with HTTP 409', async () => {
    const { randomUUID } = require('node:crypto');
    const { createAgentRouter } = require('../lib/agentRouter');
    for (const foreignRun of [false, true]) {
      const f = fixture({
        mutateHello: value => ({ ...value,
          features: { methods: [...METHODS, 'sessions.steerTarget', 'sessions.steerActive'] } }),
        ...(foreignRun ? { steerTarget: { sessionId: 'physical-session', runId: 'different-task-run' } } : {}),
      });
      Object.assign(f.task.repository_context.nativeAgent, {
        binding: 'native-task-session-v1', agentId: 'frost', executionMode: 'background',
        sessionSeed: 'collision-control', sessionKey: sessionKeyFor('collision-control', 'frost'),
      });
      Object.assign(f.task, { id: randomUUID(), owner: 'alice', runtime_id: 'openclaw', status: 'running' });
      let stored;
      const repository = {
        async getTask(id, owner) { return id === f.task.id && owner === 'alice' ? f.task : null; },
        async claimTaskMessage(_id, _owner, _messageId, fingerprint) { return { created: true, fingerprint }; },
        async finishTaskMessage(_id, _messageId, _fingerprint, result) { stored = result; },
        async addEvent(event) { return event; },
      };
      const service = createAgentFabric({ repository, adapters: new Map([['openclaw', f.adapter]]) });
      const router = createAgentRouter({ service, repository, audit() {} });
      const result = await new Promise((resolve, reject) => {
        const res = {
          statusCode: 200,
          status(code) { this.statusCode = code; return this; },
          json(payload) { resolve({ status: this.statusCode, payload }); },
        };
        router.handle({ method: 'POST', url: `/tasks/${f.task.id}/message`,
          session: { username: 'alice' }, body: { message: 'Continue', messageId: randomUUID() } },
        res, error => reject(error || new Error('Task message route did not respond')));
      });
      assert.equal(result.status, foreignRun ? 409 : 200);
      assert.equal(stored.ok, !foreignRun);
      assert.equal(f.calls.some(call => call.method === 'sessions.steerActive'), !foreignRun);
      assert.equal(f.calls.some(call => call.method === 'chat.send'), false);
      if (foreignRun) assert.equal(result.payload.code, 'native_steering_target_changed');
    }
  });
  await check('exact task steering preserves the active run and reports native acceptance, never completion', async () => {
    const f = fixture({ mutateHello: value => ({ ...value,
      features: { methods: [...METHODS, 'sessions.steerTarget', 'sessions.steerActive'] } }) });
    const result = await f.adapter.sendMessage(f.task, 'Use the smaller scope.', 'stable-input');
    assert.equal(result.ok, true);
    assert.equal(result.steering.status, 'accepted');
    assert.equal(result.steering.receiptPersisted, true);
    assert.deepEqual(f.calls.find(call => call.method === 'sessions.steerActive').params, {
      sessionKey: f.task.repository_context.nativeAgent.sessionKey, agentId: 'frost',
      sessionId: 'physical-session', runId: 'reserved-run',
      message: 'Use the smaller scope.', idempotencyKey: 'stable-input',
    });
    assert(!f.calls.some(call => ['chat.send', 'sessions.create', 'sessions.patch', 'agent'].includes(call.method)));
    for (const settings of [
      {},
      { steerTarget: null },
      { steerTarget: { sessionId: 'physical-session', runId: 'another-run' } },
      { steerReceipt: { runId: 'another-run', inputId: 'input', status: 'accepted', receiptPersisted: true } },
      { steerReceipt: { runId: 'reserved-run', inputId: 'input', status: 'accepted', receiptPersisted: false } },
      ...['rejected', 'indeterminate', 'in_flight'].map(status => ({
        steerReceipt: { runId: 'reserved-run', inputId: 'input', status, receiptPersisted: true },
      })),
      { failure: 'sessions.steerActive' },
    ]) {
      const g = fixture({ ...settings, ...(Object.keys(settings).length ? {
        mutateHello: value => ({ ...value,
          features: { methods: [...METHODS, 'sessions.steerTarget', 'sessions.steerActive'] } }),
      } : {}) });
      assert.equal((await g.adapter.sendMessage(g.task, 'Bounded update', 'input')).ok, false);
      assert(!g.calls.some(call => ['chat.send', 'sessions.create', 'sessions.patch', 'agent'].includes(call.method)));
      assert(g.calls.filter(call => call.method === 'sessions.steerActive').length <= 1);
    }
  });
  await check('legacy FORGE delivery cannot dispatch a native turn even with an approval', async () => {
    const f = fixture({ agentId: 'forge' });
    f.task.repository_context.forgeApprovalId = 'approval';
    const denied = await f.adapter.startNativeTurn(f.task, {});
    assert.equal(denied.code, 'forge_legacy_dispatch_unavailable');
    assert(!f.calls.some(call => call.method === 'chat.send'));
    const result = await f.adapter.startNativeTurn(f.task, { forgeApprovalId: 'approval' });
    assert.equal(result.code, 'forge_legacy_dispatch_unavailable');
    assert(!f.calls.some(call => call.method === 'chat.send'));
  });
  await check('Code turns use the configured Quick budget without changing chat', async () => {
    const f = fixture({ agentId: 'forge', describe: { session: { key: sessionKeyFor('official-fixture', 'forge'),
      sessionId: 'physical-session', workspaceDir: '/fixture', worktree: true } } });
    Object.assign(f.task.repository_context.nativeAgent, { binding: 'native-session-v1',
      sessionId: 'physical-session', envelope: { experience: 'code',
        codeContext: { projectId: '00000000-0000-4000-8000-000000000001' } } });
    const result = await f.adapter.startNativeTurn(f.task, { env: { ...f.options.env,
      OPENCLAW_FORGE_QUICK_TIMEOUT_MS: '720000' } });
    assert.equal(result.ok, true);
    assert.equal(f.calls.find(call => call.method === 'chat.send').params.timeoutMs, 720000);
    const invalid = await f.adapter.startNativeTurn(f.task, { env: { ...f.options.env,
      OPENCLAW_FORGE_QUICK_TIMEOUT_MS: '900001' } });
    assert.equal(invalid.code, 'forge_quick_timeout_invalid');
    const chat = fixture();
    assert.equal((await chat.run()).ok, true);
    assert.equal(chat.calls.find(call => call.method === 'chat.send').params.timeoutMs, 20);
  });
  await check('model selection verifies canonical effective receipts and preserves Auto and identity controls', async () => {
    const key = sessionKeyFor('official-fixture', 'frost');
    const entry = { sessionId: 'physical-session' };
    const resolved = { modelProvider: 'fixture', model: 'selected' };
    const cases = [
      [{ ok: true, key, entry, resolved }, 'fixture/selected', true],
      [{ ok: true, key, entry: { ...entry, providerOverride: 'fixture', modelOverride: 'selected' } },
        'fixture/selected', true],
      [{ ok: true, key, entry, resolved: { ...resolved, model: 'wrong' } }, 'fixture/selected', false],
      [{ ok: true, key, entry, resolved: { ...resolved, modelProvider: 'wrong' } }, 'fixture/selected', false],
      [{ ok: true, key, entry: { ...entry, providerOverride: 'fixture', modelOverride: 'selected' },
        resolved: { ...resolved, model: 'wrong' } }, 'fixture/selected', false],
      [{ ok: true, key, entry: { sessionId: 'foreign' }, resolved }, 'fixture/selected', false],
      [{ ok: true, key: 'foreign', entry, resolved }, 'fixture/selected', false],
      [{ ok: true, key, entry: { ...entry, modelOverride: 'selected' }, resolved }, null, false],
    ];
    for (const [preference, model, expected] of cases) {
      const f = fixture({ preference });
      const result = await runConversation({ ...f.options, model, sessionId: 'official-fixture',
        reservedRunId: 'reserved-run', messages: [{ role: 'user', content: 'Original user intent' }] },
      { readAgentConfig: () => ({ configured: true, password: 'fixture', timeoutMs: 20 }), sessionKeyFor });
      assert.equal(result.ok, expected);
      assert.equal(f.calls.some(call => call.method === 'chat.send'), expected);
      if (!expected) assert.equal(result.code, 'native_model_setting_unverified');
    }
  });
  await check('conversation device storage defaults match the existing adapter without creating identities', async () => {
    const f = fixture();
    const dependencies = { readAgentConfig: () => ({ configured: true, password: 'fixture', timeoutMs: 20 }),
      sessionKeyFor, createDeviceStore: (dataDir, settings) => {
        assert.equal(dataDir, path.join(__dirname, '..', 'data'));
        assert.deepEqual(settings, { allowCreate: false });
        return f.options.deviceStore;
      } };
    const options = { ...f.options, deviceStore: undefined, sessionId: 'official-fixture',
      reservedRunId: 'reserved-run', messages: [{ role: 'user', content: 'Original user intent' }] };
    assert.equal((await runConversation(options, dependencies)).ok, true);
    const explicitDir = path.join(__dirname, 'fixture-data');
    assert.equal((await runConversation({ ...options, dataDir: explicitDir }, { ...dependencies,
      createDeviceStore: (dataDir, settings) => {
        assert.equal(dataDir, explicitDir);
        assert.deepEqual(settings, { allowCreate: false });
        return f.options.deviceStore;
      } })).ok, true);
    assert.equal((await runConversation({ ...options, deviceStore: f.options.deviceStore }, {
      ...dependencies, createDeviceStore: () => { throw new Error('Injected device store must win'); },
    })).ok, true);
    const before = f.calls.filter(call => call.method === 'chat.send').length;
    assert.equal((await runConversation(options, { ...dependencies,
      createDeviceStore: () => { throw new Error('Device storage unavailable'); },
    })).ok, false);
    assert.equal(f.calls.filter(call => call.method === 'chat.send').length, before,
      'Storage failure must not dispatch inference or return success');
    assert.equal((await runConversation(undefined, dependencies)).reason, 'native_binding_missing');
  });
  await check('official APIs and granted scopes qualify without custom semantic capabilities', async () => {
    assert.equal(conversationAdmission(hello()).ok, true);
    for (const mutate of [value => ({ ...value, auth: { role: 'operator', scopes: [] } }),
      value => ({ ...value, features: { methods: value.features.methods.filter(method => method !== 'chat.abort') } })]) {
      const f = fixture({ mutateHello: mutate });
      assert.equal((await f.run()).ok, false);
      assert.equal(f.calls.some(call => call.method === 'chat.send'), false);
    }
    const f = fixture();
    assert.equal((await f.adapter.admitNativeTurn(f.task)).ok, true);
    assert.equal(f.calls.some(call => call.method === 'chat.send'), false, 'Qualification must not infer');
    assert.deepEqual(f.calls.find(call => call.method === 'connect').params.caps, ['tool-events'],
      'Metadata qualification does not advertise an approval delivery route');
    const result = await f.run();
    assert.equal(result.ok, true);
    assert.equal(result.outcome, 'reply');
    assert.equal(result.effectVerification, 'unavailable');
    const sent = f.calls.find(call => call.method === 'chat.send').params;
    assert.equal(sent.message, f.task.objective);
    assert.equal(sent.idempotencyKey, 'reserved-run');
    assert.equal(f.calls.some(call => call.method === 'agent'), false);
    assert.equal(f.calls.some(call => call.method === 'sessions.patch'), true);
    for (const describe of [{}, { session: {} }, { session: { key: 'foreign', sessionId: 'physical' } }]) {
      const invalid = fixture({ describe });
      assert.equal((await invalid.run()).ok, false);
      assert.equal(invalid.calls.some(call => ['sessions.create', 'chat.send'].includes(call.method)), false,
        'A malformed description is not an absent session and cannot authorize metadata creation');
    }
  });
  await check('confirmed selected models reuse the native session without repetitive preference mutations', async () => {
    const key = sessionKeyFor('official-fixture', 'frost');
    const f = fixture({ describe: { session: { key, sessionId: 'physical-session',
      modelOverrideSource: 'user', modelProvider: 'fixture', model: 'selected' } } });
    Object.assign(f.task.repository_context.nativeAgent, { binding: 'native-session-v1',
      agentId: 'frost', sessionId: 'physical-session' });
    f.task.repository_context.chatModel = 'fixture/selected';
    const result = await f.run();
    assert.equal(result.ok, true);
    assert.equal(f.calls.some(call => call.method === 'sessions.patch'), false);
    assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1);
  });

  await check('first text is delivered without waiting for durable native milestones', async () => {
    const f = fixture({ deltaEvents: [{ state: 'delta', deltaText: 'Hello' }] });
    let release;
    const waiting = new Promise(resolve => { release = resolve; });
    let first = true;
    let delivered = false;
    const running = f.run(event => {
      if (event.type === 'runtime.answer_delta') { delivered = true; return; }
      if (first) { first = false; return waiting; }
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(delivered, true, 'A pending milestone write must not hold back useful text');
    release();
    assert.equal((await running).ok, true);
  });

  await check('owned final reply returns without retained-outcome RPCs or extra inference', async () => {
    const f = fixture({ failure: 'agent.wait' });
    const result = await f.run();
    assert.equal(result.ok, true);
    assert.equal(result.text, 'Runtime-owned reply');
    assert.equal(result.nativeOutcome.evidenceSource, 'native-chat-final');
    assert.equal(result.effectVerification, 'unavailable');
    assert.deepEqual(result.nativeOutcome.delegation, { status: 'unavailable' });
    assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1);
    assert.equal(f.calls.filter(call => call.method === 'sessions.describe').length, 1,
      'Only the existing pre-send session binding is needed');
    assert.equal(f.calls.some(call => call.method === 'agent.wait'), false,
      'CONTROL: an unavailable retained cache must not delay a delivered reply');
    assert.equal(f.calls.some(call => call.method === 'sessions.list'), false);
    const empty = fixture({ mutateChat: value => ({ ...value, message: { content: [] } }) });
    assert.equal((await empty.run()).ok, false, 'A final without reply text is not success');
  });
  await check('explicit native parameter rejection proves no submission; unrelated errors remain uncertain', async () => {
    const rejected = fixture({ failure: 'chat.send', failureError: Object.assign(
      new Error('invalid chat.send params: at /workContext/detail/experience: must not have more than 128 characters'),
      { code: 'INVALID_REQUEST' }) });
    const result = await rejected.run();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'native_request_rejected');
    assert.equal(result.nativeSubmission.state, 'not_submitted');
    const uncertain = fixture({ failure: 'chat.send', failureError: Object.assign(
      new Error('Native execution state could not be read'), { code: 'INVALID_REQUEST' }) });
    assert.equal((await uncertain.run()).nativeSubmission.state, 'submission_unknown');
  });
  await check('missing final bodies recover only exact visible native receipts without replay or history', async () => {
    const terminalOutcome = { runId: 'reserved-run', status: 'ok',
      terminalReceipt: { runId: 'reserved-run', sessionId: 'physical-session' },
      terminalReply: { disposition: 'visible', text: 'Retained native reply' } };
    const missing = value => ({ ...value, message: undefined });
    const events = [];
    const f = fixture({ mutateChat: missing, terminalOutcome });
    const result = await f.run(event => { events.push(event); });
    assert.equal(result.ok, true);
    assert.equal(result.text, terminalOutcome.terminalReply.text);
    assert.equal(result.nativeOutcome.evidenceSource, 'native-terminal-receipt');
    assert.equal(result.effectVerification, 'unavailable');
    const retainedDelta = events.find(event => event.type === 'runtime.answer_delta'
      && event.text === result.text);
    assert(retainedDelta, 'the retained native reply must be delivered after the holding lifecycle');
    assert.equal(retainedDelta.observedModelDelta, false,
      'a recovered terminal reply is not a streamed model delta');
    assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1);
    assert.equal(f.calls.filter(call => call.method === 'agent.wait').length, 1);
    assert.equal(f.calls.some(call => ['chat.history', 'sessions.list', 'agent'].includes(call.method)), false);
    for (const mutate of [
      outcome => { outcome.terminalReceipt.runId = 'foreign-run'; },
      outcome => { outcome.terminalReceipt.sessionId = 'foreign-session'; },
      outcome => { outcome.terminalReply.disposition = 'suppressed'; },
      outcome => { outcome.terminalReply.text = ''; },
      outcome => { outcome.yielded = true; },
    ]) {
      const invalid = structuredClone(terminalOutcome);
      mutate(invalid);
      const rejected = fixture({ mutateChat: missing, terminalOutcome: invalid });
      assert.equal((await rejected.run()).ok, false);
      assert.equal(rejected.calls.filter(call => call.method === 'chat.send').length, 1);
      assert.equal(rejected.calls.some(call => call.method === 'chat.history'), invalid.yielded === true);
    }
  });
  await check('empty native deltas do not claim first text and prompt accounting includes cache writes', async () => {
    const f = fixture({ deltaEvents: [{ state: 'delta', deltaText: '' }],
      mutateChat: value => ({ ...value, usage: {
        input: 3, cacheRead: 13432, cacheWrite: 1172, output: 14,
        contextUsage: { promptTokens: 14607 },
      } }) });
    const result = await f.run();
    assert.equal(result.ok, true);
    assert.equal(result.nativeTimings.timeToFirstTextDeltaMs, undefined);
    assert.equal(result.nativeTimings.inputTokens, 14607);
    assert.equal(result.nativeTimings.cachedTokens, 13432);
    assert.equal(result.nativeTimings.outputTokens, 14);
  });
  await check('native latency logs distinguish acceptance from real answer deltas without content', async () => {
    const previous = console.log, logs = [];
    console.log = (...args) => { if (args[0] === '[Frost] latency') logs.push(JSON.parse(args[1])); };
    try {
      const empty = fixture({ progress: true, deltaEvents: [{ state: 'delta', deltaText: '' }] });
      await empty.run();
      assert(logs.some(row => row.event === 'native_accepted'));
      assert.equal(logs.filter(row => row.event === 'native_first_status').length, 1);
      assert.equal(logs.filter(row => row.event === 'native_first_tool').length, 1);
      assert(!logs.some(row => row.event === 'native_provider_start'));
      assert(!logs.some(row => row.event === 'native_first_text_delta'));
      logs.length = 0;
      await fixture({ providerStart: 'foreign-only' }).run();
      assert(!logs.some(row => row.event === 'native_provider_start'),
        'foreign runs and agents do not claim a provider start');
      logs.length = 0;
      const streamed = fixture({ providerStart: true,
        deltaEvents: [{ state: 'delta', deltaText: 'private-answer-tripwire' }] });
      await streamed.run();
      assert.equal(logs.filter(row => row.event === 'native_provider_start').length, 1,
        'only the first owned provider-start event is logged');
      assert.equal(logs.filter(row => row.event === 'native_first_text_delta').length, 1);
      assert.equal(logs.find(row => row.event === 'native_request_dispatched')?.event,
        'native_request_dispatched');
      const nativeReturned = logs.find(row => row.event === 'native_returned');
      assert.equal(nativeReturned.event, 'native_returned');
      assert.equal(nativeReturned.outcome, 'ok');
      assert.equal(nativeReturned.submission, 'terminal');
      const nativeLogs = logs.filter(row => row.event !== 'turn_metadata'
        && row.event !== 'handover_to_delivery'
        && row.event !== 'holding_to_native_final');
      assert(nativeLogs.every(row => row.clock === 'server' && row.turn === 'reserved-run'
        && row.unit === 'ms' && row.appVersion === require('../package.json').version
        && Number.isFinite(row.elapsedMs) && row.elapsedMs >= 0));
      const provider = logs.find(row => row.event === 'native_provider_metrics');
      assert.equal(provider.status, 'unavailable');
      assert.equal(provider.reason, 'not_reported_by_runtime');
      assert.equal(provider.loadMs, null);
      assert.equal(provider.prefillMs, null);
      assert.equal(provider.firstTokenMs, null);
      assert.equal(provider.model, null, 'An unknown model must not become the requested or default model');
      assert.doesNotMatch(JSON.stringify(logs), /private-answer-tripwire|Original public-only user intent|sessionKey|password/);
      for (const [failure, submission] of [['sessions.describe', 'not_submitted'], ['chat.send', 'submission_unknown']]) {
        logs.length = 0;
        await fixture({ failure }).run();
        const returned = logs.find(row => row.event === 'native_returned');
        assert.equal(returned.outcome, 'failed');
        assert.equal(returned.submission, submission);
        assert(!logs.some(row => row.event === 'native_terminal' || row.event === 'native_completed'));
        assert.equal(logs.find(row => row.event === 'native_provider_metrics').reason,
          submission === 'not_submitted' ? 'native_not_submitted' : 'not_reported_by_runtime');
      }
    } finally { console.log = previous; }
  });
  await check('provider-looking payloads cannot fabricate substages or contaminate model cohorts', async () => {
    const previous = console.log, logs = [];
    console.log = (...args) => { if (args[0] === '[Frost] latency') logs.push(JSON.parse(args[1])); };
    try {
      await fixture({ deltaEvents: [
        { state: 'delta', deltaText: 'answer', message: { role: 'assistant', provider: 'llama', model: 'fixture' },
          usage: { load_duration: 0, prompt_eval_duration: 1000000, firstTokenMs: 1 } },
        { state: 'delta', sessionKey: 'foreign', message: { role: 'assistant', provider: 'foreign', model: 'not-owned' } },
        { state: 'delta', agentId: 'foreign', message: { role: 'assistant', provider: 'foreign', model: 'not-owned' } },
        { state: 'delta', message: { role: 'user', provider: 'foreign', model: 'not-owned' } },
      ], mutateChat: value => ({ ...value, usage: { load_duration: 4, prompt_eval_duration: 5, firstTokenMs: 6 } }) }).run();
      assert.deepEqual(logs.filter(row => row.event === 'native_model_selected').map(row => row.model), ['llama/fixture']);
      assert.equal(logs.find(row => row.event === 'native_returned').model, 'llama/fixture');
      const provider = logs.find(row => row.event === 'native_provider_metrics');
      assert.equal(provider.status, 'unavailable');
      assert.deepEqual([provider.loadMs, provider.prefillMs, provider.firstTokenMs], [null, null, null]);
      assert.doesNotMatch(JSON.stringify(logs), /not-owned|load_duration|prompt_eval_duration/);
    } finally { console.log = previous; }
  });
  await check('only an owned final Llama diagnostic reports combined processing, never invented substages', async () => {
    const previous = console.log, logs = [];
    console.log = (...args) => { if (args[0] === '[Frost] latency') logs.push(JSON.parse(args[1])); };
    const diagnostic = value => ({ type: 'provider_timing', details: { processingMs: value } });
    const message = { role: 'assistant', provider: 'llama', model: 'fixture',
      content: [{ type: 'text', text: 'answer' }] };
    try {
      for (const processingMs of [0, 1234.5]) {
        logs.length = 0;
        const result = await fixture({ mutateChat: value => ({ ...value,
          message: { ...message, diagnostics: [diagnostic(processingMs)] } }) }).run();
        assert.equal(result.nativeTimings.providerProcessingMs, processingMs);
        const provider = logs.find(row => row.event === 'native_provider_metrics');
        assert.equal(provider.status, 'partial');
        assert.equal(provider.processingMs, processingMs);
        assert.equal(provider.unit, 'ms');
        assert.equal(provider.definition, 'prompt_eval_plus_eval');
        assert.equal(provider.scope, 'latest_qualifying_final_generation');
        assert.equal(provider.source, 'assistant.diagnostics.provider_timing');
        assert.deepEqual([provider.loadMs, provider.prefillMs, provider.firstTokenMs], [null, null, null]);
      }
      for (const mutation of [
        { runId: 'foreign-run' }, { sessionKey: 'foreign-session' },
        { sessionId: 'foreign-incarnation' }, { agentId: 'foreign-agent' }, { seq: -1 },
        ...['user', 'tool'].map(role => ({ message: { ...message, role, diagnostics: [diagnostic(1)] } })),
        { message: { ...message, provider: 'other-provider', diagnostics: [diagnostic(1)] } },
        { message: { ...message, model: 'invalid\nmodel', diagnostics: [diagnostic(1)] } },
        ...[-1, NaN, Infinity, '1', null].map(value => ({ message: {
          ...message, diagnostics: [diagnostic(value)] } })),
        { message: { ...message, diagnostics: [diagnostic(1), diagnostic(2)] } },
        { message: { ...message, diagnostics: { processingMs: 1 } } },
        { message: { ...message, diagnostics: [{ type: 'unverified', details: { processingMs: 1 } }] } },
        { message: { ...message, diagnostics: Array.from({ length: 33 }, () => diagnostic(1)) } },
      ]) {
        logs.length = 0;
        const result = await fixture({ mutateChat: value => ({ ...value,
          message: { ...message, diagnostics: [diagnostic(1)] }, ...mutation }) }).run();
        assert.equal(result.nativeTimings.providerProcessingMs, undefined);
        assert.equal(logs.find(row => row.event === 'native_provider_metrics').processingMs, null);
      }
      logs.length = 0;
      const interim = await fixture({ deltaEvents: [{ state: 'delta', deltaText: 'answer',
        message: { ...message, diagnostics: [diagnostic(123)] } }] }).run();
      assert.equal(interim.nativeTimings.providerProcessingMs, undefined,
        'An interim diagnostic is not a completed provider processing receipt');
    } finally { console.log = previous; }
  });
  await check('later qualifying finals replace or clear processing in both logs and persisted timings', async () => {
    const previous = console.log, logs = [];
    console.log = (...args) => { if (args[0] === '[Frost] latency') logs.push(JSON.parse(args[1])); };
    const diagnostic = value => ({ type: 'provider_timing', details: { processingMs: value } });
    const first = { role: 'assistant', provider: 'llama', model: 'first',
      content: [{ type: 'text', text: 'first generation' }], diagnostics: [diagnostic(100)] };
    try {
      for (const item of [
        { message: { ...first, diagnostics: undefined }, expected: null, model: 'llama/first' },
        { message: { ...first, diagnostics: [diagnostic(-1)] }, expected: null, model: 'llama/first' },
        { message: { ...first, diagnostics: [diagnostic(25)] }, expected: 25, model: 'llama/first' },
        { message: { ...first, provider: 'other', model: 'second' }, expected: null, model: 'other/second' },
        { message: { ...first, model: 'second', diagnostics: undefined }, expected: null, model: 'llama/second' },
      ]) {
        logs.length = 0;
        const result = await fixture({ deltaEvents: [{ state: 'final', message: first }],
          mutateChat: value => ({ ...value, message: item.message }) }).run();
        const provider = logs.find(row => row.event === 'native_provider_metrics');
        assert.equal(provider.model, item.model);
        assert.equal(provider.processingMs, item.expected);
        assert.equal(provider.status, item.expected === null ? 'unavailable' : 'partial');
        assert.equal(result.nativeTimings.providerProcessingMs, item.expected === null ? undefined : item.expected);
        assert.equal(Object.hasOwn(result.nativeTimings, 'providerProcessingMs'), item.expected !== null);
      }
    } finally { console.log = previous; }
  });
  await check('native media-only and mixed replies survive final projection without reasoning or tool observations', async () => {
    const png = 'data:image/png;base64,aW1hZ2U=';
    const image = fixture({ mutateChat: value => ({ ...value, message: { content: [
      { type: 'thinking', thinking: 'PRIVATE_REASONING' },
      { type: 'input_image', image_url: png },
    ] } }) });
    const result = await image.run();
    assert.equal(result.ok, true);
    assert.equal(result.text, '');
    assert.equal(result.replyMedia[0].url, png);
    assert(!JSON.stringify(result).includes('PRIVATE_REASONING'));
    const artifacts = [{ id: 'generated-image', type: 'image', title: 'Dinosaur on a bike',
      mimeType: 'image/png', sessionKey: sessionKeyFor('official-fixture', 'frost'), runId: 'reserved-run',
      download: { mode: 'url' } }];
    const mixed = await fixture({ artifacts }).run();
    assert.equal(mixed.text, 'Runtime-owned reply');
    assert.equal(mixed.replyMedia[0].artifactId, 'generated-image');
    const foreign = await fixture({ artifacts: [{ ...artifacts[0], runId: 'foreign' }] }).run();
    assert.equal(foreign.replyMedia[0].status, 'unavailable');
    assert(!JSON.stringify(foreign).includes('generated-image'), 'Foreign artifact identities must not escape');
  });
  await check('local text replies skip optional generation discovery using the confirmed model selection', async () => {
    const key = sessionKeyFor('official-fixture', 'frost');
    for (const provider of ['llama']) {
      for (const model of [`${provider}/local-fixture`, '']) {
        const f = fixture({ artifacts: [], failure: 'artifacts.list',
          preference: { ok: true, key, entry: { sessionId: 'physical-session' },
            resolved: { modelProvider: provider, model: 'local-fixture' } } });
        const result = await runConversation({ ...f.options, model, sessionId: 'official-fixture',
          reservedRunId: 'reserved-run', messages: [{ role: 'user', content: 'Hello' }] },
        { readAgentConfig: () => ({ configured: true, password: 'fixture', timeoutMs: 20 }), sessionKeyFor });
        assert.equal(result.ok, true);
        assert.equal(result.text, 'Runtime-owned reply');
        assert.equal(result.replyMedia, undefined);
        assert.equal(f.calls.some(call => call.method === 'artifacts.list'), false,
          'Local replies must not call an unsupported media API or synthesize attachment errors');
      }
    }
    const cloud = fixture({ artifacts: [],
      describe: { session: { key, sessionId: 'physical-session', modelProvider: 'llama' } },
      preference: { ok: true, key, entry: { sessionId: 'physical-session' },
        resolved: { modelProvider: 'github-copilot', model: 'frontier-fixture' } } });
    const result = await runConversation({ ...cloud.options, model: 'github-copilot/frontier-fixture',
      sessionId: 'official-fixture', reservedRunId: 'reserved-run', messages: [{ role: 'user', content: 'Hello' }] },
    { readAgentConfig: () => ({ configured: true, password: 'fixture', timeoutMs: 20 }), sessionKeyFor });
    assert.equal(result.ok, true);
    assert.equal(cloud.calls.some(call => call.method === 'artifacts.list'), true,
      'Switching from a local model to a frontier model must restore media discovery');
  });
  await check('native setup and dispatch expose coarse prompt-free timing milestones', async () => {
    const f = fixture({ progress: true });
    const events = [];
    const requestText = `${f.task.objective} 🙂`;
    const result = await f.adapter.startNativeTurn({ ...f.task, objective: requestText },
      { onLifecycleEvent: event => events.push(event) });
    assert.equal(result.ok, true);
    for (const field of ['connectMs', 'admissionMs', 'sessionPreparationMs', 'subscriptionMs',
      'dispatchMs', 'dispatchToFirstStatusMs', 'timeToFirstToolMs', 'agentWaitMs',
      'requestMessageBytes', 'totalMs']) {
      assert(Number.isFinite(result.nativeTimings[field]) && result.nativeTimings[field] >= 0, field);
    }
    assert.equal(result.nativeTimings.requestMessageBytes, Buffer.byteLength(requestText, 'utf8'));
    const milestones = events.filter(event => event.code === 'native_milestone').map(event => event.milestone);
    assert.deepEqual(milestones, ['connected', 'admitted', 'session_prepared', 'subscribed',
      'first_status', 'first_tool', 'terminal', 'accepted']);
    assert(events.filter(event => event.code === 'native_milestone')
      .every(event => Number.isFinite(event.milestoneElapsedMs) && event.milestoneElapsedMs >= 0));
    assert.doesNotMatch(JSON.stringify(events), /Original public-only user intent/,
      'Timing events must never include prompt contents');
    assert.doesNotMatch(JSON.stringify(result.nativeTimings), /Original public-only user intent/);
  });
  await check('runtime routing reports resolved Auto models before dispatch and owned assistant model changes', async () => {
    const key = sessionKeyFor('official-fixture', 'frost');
    const f = fixture({
      preference: { ok: true, key, entry: { sessionId: 'physical-session' },
        resolved: { modelProvider: 'vllm', model: 'local-fixture' } },
      deltaEvents: [
        { state: 'delta', message: { role: 'assistant', provider: 'vllm', model: 'local-fixture' } },
        { state: 'delta', sessionKey: 'foreign', message: {
          role: 'assistant', provider: 'foreign', model: 'must-not-appear' } },
        { state: 'delta', agentId: 'foreign', message: {
          role: 'assistant', provider: 'foreign', model: 'must-not-appear' } },
        { state: 'delta', message: { role: 'user', provider: 'foreign', model: 'must-not-appear' } },
        { state: 'delta', message: { role: 'assistant', provider: 'bad/provider', model: 'must-not-appear' } },
        { state: 'delta', message: { role: 'assistant', provider: 'github-copilot', model: 'frontier' } },
        { state: 'delta', message: { role: 'assistant', provider: 'github-copilot', model: 'frontier' } },
      ],
    });
    const events = [];
    assert.equal((await f.run(event => events.push(event))).ok, true);
    const routes = events.filter(event => event.code === 'native_model_selected');
    assert.deepEqual(routes.map(event => [event.model, event.modelSequence]), [
      ['vllm/local-fixture', 0], ['github-copilot/frontier', 1],
    ]);
    assert(routes.every(event => event.runtimeRunId === 'reserved-run'
      && event.correlationId === 'reserved-run' && event.purpose === 'interactive_chat'
      && event.callerComponent === 'openclawConversation'));
    assert(events.indexOf(routes[0]) < events.findIndex(event => event.code === 'native_request_dispatched'),
      'Auto resolution must be observable without waiting for the reply');
    const unknown = [];
    assert.equal((await fixture().run(event => unknown.push(event))).ok, true);
    assert.equal(unknown.some(event => event.code === 'native_model_selected'), false,
      'Missing runtime metadata cannot fabricate a local or frontier receipt');
  });
  await check('browser routing events are bound to the current native turn and conversation', () => {
    const source = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
    const start = source.indexOf('              var nativeBrowserProgress = eventData && eventData.metadata;');
    const end = source.indexOf("              if (nativeTurn && eventType === 'task.progress' && ownsConversation()\n"
      + "                  && nativeBrowserProgress", start);
    assert(start >= 0 && end > start);
    const updates = [];
    const context = vm.createContext({
      nativeTurn: true, eventType: 'task.progress', ownsConversation: () => true,
      backgroundTasksEnabled: true, nativeTaskFinished: false, unconfirmedOutcomePending: false,
      turn: { generation: 7 }, clientTurnGeneration: 7,
      task: { repository_context: { nativeAgent: { runId: 'owned-run' } } },
      eventData: { metadata: { model: 'github-copilot/frontier' } },
      nativeComposer: { applyRuntimeProgress: (metadata, runId) => updates.push([metadata.model, runId]) },
    });
    const run = () => vm.runInContext(source.slice(start, end), context);
    run();
    assert.deepEqual(updates, [['github-copilot/frontier', 'owned-run']]);
    context.turn.generation = 6;
    run();
    context.turn.generation = 7;
    context.ownsConversation = () => false;
    run();
    context.ownsConversation = () => true;
    context.nativeTurn = false;
    run();
    context.nativeTurn = true;
    context.eventType = 'task.completed';
    run();
    assert.equal(updates.length, 1, 'Detached, stale and non-native events cannot change the active composer');
  });
  await check('opening a conversation clears old routing before applying its effective model', () => {
    const source = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
    const start = source.indexOf('          var conversation = payload.conversation;', source.indexOf('      function openConversation(id)'));
    const end = source.indexOf('          currentConversationId = conversation.id;', start);
    assert(start >= 0 && end > start);
    const models = [];
    vm.runInNewContext(source.slice(start, end), {
      payload: { conversation: { native: true, messages: [], agentId: 'frost', effectiveModel: 'vllm/current' } },
      nativeConversationMode: true, nativeAgentSelect: {},
      nativeComposer: { reset: () => { models.length = 0; } },
      renderNativeThinking: conversation => models.push(conversation.effectiveModel),
    });
    assert.deepEqual(models, ['vllm/current'], 'Reset must not erase the newly loaded conversation model');
  });
  await check('only the final native Frost answer is delivered and chunked safely', async () => {
    const longText = 'x'.repeat(4095) + '🙂' + 'y';
    const f = fixture({ replyText: longText, deltaEvents: [
      { state: 'delta', deltaText: 'draft ' },
      { state: 'delta', deltaText: 'foreign', runId: 'foreign-run' },
      { state: 'delta', deltaText: longText },
    ] });
    const events = [];
    const result = await f.adapter.startNativeTurn(f.task, {
      onLifecycleEvent: event => events.push(event),
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(result.ok, true);
    assert.equal(result.text, longText);
    const deltas = events.filter(event => event.type === 'runtime.answer_delta'
      && event.observedModelDelta === true);
    assert.equal(deltas.map(event => event.text).join(''), longText);
    assert(deltas.every(event => event.observedModelDelta === true));
    assert(deltas.every(event => event.purpose === 'interactive_chat'
      && event.callerComponent === 'openclawConversation'
      && event.correlationId === 'reserved-run'
      && event.runtimeRunId === event.correlationId));
    assert(deltas.every(event => event.text.length <= 4096));
    assert.equal(deltas[0].replace, true, 'the first preview identifies a complete starting prefix for speech');
    assert(deltas.every(event => !/[\uD800-\uDBFF]$/.test(event.text)
      && !/^[\uDC00-\uDFFF]/.test(event.text)),
    'Coalescing must not split UTF-16 surrogate pairs');
  });
  await check('native answer previews are owner-bound text-only, bounded, and disabled after reconnect', () => {
    const app = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
    const start = app.indexOf("          var nativeAnswerText = '';");
    const end = app.indexOf('          function renderVisibleApproval(', start);
    assert(start >= 0 && end > start);
    const appended = [];
    const spoken = [];
    let speechStops = 0;
    const context = vm.createContext({
      nativeTurn: true,
      nativeSpeech: { update: text => {
        spoken.push(text);
        context.nativeVoiceSpokenText = text;
        context.nativeVoiceRender();
      }, stop: () => { speechStops++; } },
      surface: 'text', nativeVoiceSpokenText: '', nativeVoiceRender: null,
      ownsConversation: () => true,
      turn: { generation: 7 },
      clientTurnGeneration: 7,
      clearNativeAdmissionTimer: () => {},
      task: { repository_context: { nativeAgent: { runId: 'owned-run' } } },
      taskMessage: {
        appendChild(node) { if (node) appended.push(node); },
        replaceChildren(...nodes) { appended.push(...nodes); },
      },
      nativeActivity: null, cancelControl: null,
      document: { createElement: () => ({ textContent: '', className: '' }) },
    });
    vm.runInContext(app.slice(start, end), context);
    const delta = (sequence, text, overrides = {}) => context.showNativeAnswerDelta({ metadata: {
      purpose: 'interactive_chat',
      callerComponent: 'openclawConversation',
      correlationId: 'owned-run',
      runtimeRunId: 'owned-run',
      sequence,
      text,
      replace: false,
      ...overrides,
    } });
    delta(1, "I'm working on it. ", { replace: true, holding: true });
    assert.equal(appended.at(-1).textContent, "I'm working on it. ", 'holding status remains visible');
    assert.deepEqual(spoken, [], 'holding status must never be treated as the spoken answer');
    appended.length = 0;
    delta(0, 'A missed prefix must not become spoken tail content.');
    assert.equal(spoken.length, 0, 'joining a transient stream late waits for an authoritative starting prefix');
    delta(1, '<img src=x onerror=alert(1)>', { replace: true });
    assert.equal(appended.at(-1).textContent, '<img src=x onerror=alert(1)>');
    assert.deepEqual(spoken, ['<img src=x onerror=alert(1)>'],
      'only the owned, validated preview may reach speech before completion');
    assert.equal(appended[0].innerHTML, undefined, 'untrusted stream text must never be rendered as markup');
    delta(2, 'foreign', { correlationId: 'foreign-run', runtimeRunId: 'foreign-run' });
    delta(2, 'mismatched runtime', { runtimeRunId: 'foreign-run' });
    delta(2, 'x'.repeat(4097));
    assert.equal(appended.length, 1, 'foreign and oversized deltas are rejected');
    assert.equal(spoken.length, 1, 'foreign or malformed deltas cannot be spoken');
    delta(2, 'replacement', { replace: true });
    assert.equal(appended.at(-1).textContent, 'replacement');
    assert.equal(spoken.at(-1), 'replacement', 'native speech reconciles cumulative replacements, not duplicate deltas');
    delta(3, 'x'.repeat(4096));
    for (let sequence = 4; sequence < 12; sequence++) delta(sequence, 'x'.repeat(4096));
    assert(speechStops > 0, 'a truncated preview must stop speech rather than skip words');
    const rendered = appended.length;
    context.clearNativeAnswerPreview(true);
    const spokenCount = spoken.length;
    delta(12, 'must not reappear');
    assert.equal(appended.length, rendered, 'reconnect disables deltas until authoritative reconciliation');
    assert.equal(spoken.length, spokenCount, 'disabled streams cannot restart speech');
    const terminal = app.slice(app.indexOf('            onTerminal: function(latest) {'));
    assert.match(terminal, /clearNativeAnswerPreview\(true\)/);
    assert.match(terminal, /var body = nativeTurn \? latest\.result_summary/);
  });
  await check('unverified native acceptance never emits an acceptance milestone', async () => {
    const f = fixture({ acceptance: { status: 'started', runId: 'foreign-run' } });
    const events = [];
    const result = await f.run(event => events.push(event));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'native_acceptance_unverified');
    assert.equal(events.some(event => event.milestone === 'accepted'), false);
  });
  await check('native conversation preserves live details through thinking and intermediate progress', () => {
    const source = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
    const start = source.indexOf('          var waitingForNativeContinuation = false;');
    const end = source.indexOf('          function renderVisibleApproval(', start);
    assert.ok(start >= 0 && end > start);
    const children = [];
    const activity = { open: true };
    let holdingCleared = 0;
    const message = { innerHTML: '', appendChild(node) { children.push(node); } };
    const context = vm.createContext({ taskMessage: message, cancelControl: {}, nativeActivity: activity,
      turn: { clearHolding() { holdingCleared++; } },
      surface: 'text', nativeSpeech: null, nativeVoiceSpokenText: '', nativeVoiceRender: null,
      assistantText: require('../public/js/frost/persona').displayText,
      formatMarkdown: value => value });
    vm.runInContext(source.slice(start, end), context);
    context.renderNativeProgress({ current_activity: 'Native conversation is working',
      native_projection: { turn: { status: 'unknown' }, delegation: { status: 'unavailable' } } });
    assert.equal(message.innerHTML, 'Thinking...');
    assert(children.includes(activity), 'The same open activity disclosure survives intermediate rendering');
    assert.equal(activity.open, true);
    context.renderNativeProgress(null, { safe_summary: 'Native tool started: session_status',
      metadata: { code: 'tool_started', tool: 'session_status' } });
    assert.equal(message.innerHTML, 'Thinking...');
    context.renderNativeProgress(null, { metadata: { code: 'tool_failed' } });
    assert.match(message.innerHTML, /could not complete/);
    context.renderNativeProgress(null, { metadata: { rootTerminal: true, rootAnswer: '  ' } });
    assert.equal(holdingCleared, 0, 'an empty root response cannot clear the holding status');
    context.renderNativeProgress(null, { metadata: { rootTerminal: true, rootAnswer: 'Root answer' } });
    assert.equal(holdingCleared, 1, 'a substantive root response clears the holding status');
    context.renderNativeProgress({ error_code: 'native_delegation_unreconciled', result_summary: 'Root answer' });
    assert.match(message.innerHTML, /Root answer[\s\S]*Checking unfinished work/);
    assert.doesNotMatch(message.innerHTML, /confirmed complete/);
    context.waitingForNativeContinuation = true;
    context.renderNativeProgress({ error_code: 'native_continuation_unavailable' });
    assert.match(message.innerHTML, /delegated reply has not been verified/);
    assert.match(message.innerHTML, /without resending the request/);
    assert.equal(activity.open, true);
    const callbackStart = source.indexOf('            onSnapshot: function(latest)', source.indexOf('function doOpenclawTurn('));
    const callbackEnd = source.indexOf('            onEvent:', callbackStart);
    const callback = source.slice(callbackStart, callbackEnd);
    assert.doesNotMatch(callback, /var nativeTurn\b/, 'Do not shadow the enclosing native-mode flag');
    const show = callback.indexOf('if (nativeTurn)');
    assert.ok(show > 0 && show < callback.indexOf('var projectedTurn'));
    assert.match(source.slice(source.indexOf('            onTerminal:', callbackEnd)),
      /if \(!nativeTurn\) appendExecutionVisibility/);
    const runtime = fs.readFileSync(path.join(__dirname, '../lib/openclawConversation.js'), 'utf8');
    assert.match(runtime, /code: `tool_\$\{status\}`/, 'Detailed tool progress still feeds Activity');
  });
  await check('foreign run/session, duplicate ordering, unknown submission and reconnect never become success', async () => {
    for (const settings of [{ mutateChat: value => ({ ...value, runId: 'foreign' }) },
      { mutateChat: value => ({ ...value, sessionKey: 'foreign' }) },
      { mutateChat: value => ({ ...value, agentId: 'foreign' }) },
      { mutateChat: value => ({ ...value, seq: -1 }) }, { close: true }, { failure: 'chat.send' }]) {
      const f = fixture(settings);
      const result = await f.run();
      assert.equal(result.ok, false);
      assert.equal(result.nativeSubmission.state, 'submission_unknown');
      assert.equal(f.calls.filter(call => call.method === 'chat.send').length, 1);
    }
    const f = fixture({ mutateChat: value => ({ ...value, yielded: true }) });
    assert.equal((await f.run()).nativeSubmission.state, 'yielded');
    const error = await fixture({ mutateChat: value => ({ ...value, state: 'error', errorMessage: 'Native refusal' }) }).run();
    assert.equal(error.ok, false);
    assert.equal(error.summary, 'Native refusal');
    assert.equal(error.nativeSubmission.state, 'terminal');
  });
  await check('active abort uses exact chat run and distinguishes lifecycle stop from physical effects', async () => {
    const signal = new AbortController();
    const f = fixture({ signal });
    const result = await f.run();
    assert.equal(result.cancellationState, 'lifecycle_confirmed');
    assert.deepEqual(f.calls.find(call => call.method === 'chat.abort').params,
      { sessionKey: f.task.repository_context.nativeAgent.sessionKey, agentId: 'frost', runId: 'reserved-run' });
    assert.match(result.summary, /not verified/);
  });
  await check('Keeper recovery requires an exact retained run error and reads without dispatch', async () => {
    const runId = 'reserved-run';
    const sessionId = `keeper-manual-discovery-${runId}`;
    const key = sessionKeyFor(sessionId, 'keeper');
    const session = { key, agentId: 'keeper', sessionId: 'physical', lifecycleRevision: 'revision',
      status: 'timeout', lastRunId: runId, hasActiveRun: false, activeRunIds: [],
      childOwnerSessionKeys: [], startedAt: 100, endedAt: 200 };
    const history = { sessionKey: key, sessionId: 'physical', hasMore: false, totalMessages: 1,
      messages: [{ role: 'custom', timestamp: 201, openclawRunError: { runId } }] };
    const status = { pid: 7, degradedPlugins: [], shutdownBudget: { writeCustody: [],
      activeWork: { rootRequests: 0, cronRuns: 0, sessionMutations: 0, terminalPersistence: 0, lifecycleWrites: 0 } } };
    for (const [described, retained, runtime, valid] of [
      [session, history, status, true],
      [{ ...session, lastRunId: 'foreign' }, history, status, false],
      [{ ...session, childOwnerSessionKeys: ['child'] }, history, status, false],
      [session, { ...history, messages: [{ role: 'custom', timestamp: 201,
        openclawRunError: { runId: 'foreign' } }] }, status, false],
      [session, { ...history, sessionId: 'foreign' }, status, false],
      [session, history, { ...status, shutdownBudget: { ...status.shutdownBudget, writeCustody: [{}] } }, false],
    ]) {
      const f = fixture({ describe: { session: described }, history: retained, status: runtime });
      const result = await runConversation({ ...f.options, sessionId, reservedRunId: runId,
        agentId: 'keeper',
        nativeAction: { kind: 'keeper-discovery-timeout' } },
      { sessionKeyFor, readAgentConfig: () => ({ configured: true, password: 'fixture', timeoutMs: 20 }) });
      assert.equal(result.ok, valid);
      assert(!f.calls.some(call => ['chat.send', 'chat.abort', 'sessions.create', 'sessions.patch'].includes(call.method)));
      if (valid) assert.equal(result.keeperTimeoutEvidence.endedAt, 200);
    }
  });
  await check('approval resolution replays native owner set and preserves first-answer authority', async () => {
    const action = { kind: 'resolve', binding: { id: approval.id, kind: 'plugin',
      sourceSessionKey: 'native-child' }, decision: 'deny' };
    const f = fixture({ pending: [approval] });
    assert.equal((await f.adapter.reconcileNativeTurn(f.task, {}, action)).ok, true);
    assert.deepEqual(f.calls.find(call => call.method === 'approval.resolve').params,
      { id: approval.id, kind: 'plugin', decision: 'deny' });
    for (const settings of [{ pending: [] }, { pending: [approval], replay: { truncated: true } },
      { pending: [{ ...approval, sourceSessionKey: 'foreign' }] },
      { pending: [{ ...approval, expiresAtMs: 1 }] }]) {
      const f = fixture(settings);
      assert.equal((await f.adapter.reconcileNativeTurn(f.task, {}, action)).ok, false);
      assert.equal(f.calls.some(call => call.method === 'approval.resolve'), false);
    }
    const raced = fixture({ pending: [approval], resolve: { applied: false,
      approval: { id: approval.id, status: 'allowed', decision: 'allow-once', presentation: { kind: 'plugin' } } } });
    assert.equal((await raced.adapter.reconcileNativeTurn(raced.task, {}, action)).reason, 'native_decision_unconfirmed');
  });
  await check('legacy exact agent cancellation uses sessions.abort, not chat-only cancellation', async () => {
    for (const receipt of [undefined, { ok: true, status: 'no-active-run', abortedRunId: null },
      { ok: true, status: 'aborted', abortedRunId: 'other' },
      { ok: true, status: 'aborted', abortedRunId: 'reserved-run', warning: 'history incomplete' }]) {
      const f = fixture({ abortReceipt: receipt, mutateHello: value => ({
        ...value, features: { methods: [...value.features.methods, 'sessions.abort'] },
      }) });
      delete f.task.repository_context.nativeAgent.transport;
      const result = await f.adapter.reconcileNativeTurn(f.task, {}, { kind: 'cancel' });
      assert.equal(result.cancellation.status, receipt ? 'unconfirmed' : 'acknowledged');
      assert.equal(result.cancellation.physicalQuiescence, false);
      assert.equal(f.calls.some(call => call.method === 'chat.abort'), false);
      assert.deepEqual(f.calls.find(call => call.method === 'sessions.abort').params,
        { key: f.task.repository_context.nativeAgent.sessionKey, agentId: 'frost', runId: 'reserved-run' });
    }
  });
  await check('actual adapter cancellation errors retain distinct safe diagnostics through fabric and browser task projection', async () => {
    const cases = [
      { settings: {}, expected: 'native_exact_abort_unavailable' },
      { settings: { mutateHello: value => ({ ...value, auth: { role: 'operator', scopes: [] } }) },
        expected: 'native_cancel_auth_failed' },
      { settings: { mutateHello: value => ({ ...value, features: {
        methods: value.features.methods.filter(method => method !== 'chat.history'),
      } }) }, expected: 'native_cancel_api_unavailable' },
      { settings: { mutateHello: value => ({ ...value, features: {
        methods: [...value.features.methods, 'sessions.abort'],
      } }), failure: 'sessions.abort', failureError: Object.assign(new Error('PRIVATE_TOKEN_SENTINEL'), {
        details: { code: 'AUTH_TOKEN_MISMATCH' },
      }) }, expected: 'native_cancel_auth_failed' },
      { settings: { mutateHello: value => ({ ...value, features: {
        methods: [...value.features.methods, 'sessions.abort'],
      } }), failure: 'sessions.abort' }, expected: 'native_cancel_transport_failed' },
      { settings: { mutateHello: value => ({ ...value, features: {
        methods: [...value.features.methods, 'sessions.abort'],
      } }), abortReceipt: { ok: true, status: 'no-active-run', abortedRunId: null,
        warning: 'PRIVATE_TOKEN_SENTINEL' } }, expected: 'native_cancel_unconfirmed' },
      { settings: { mutateHello: value => ({ ...value, features: {
        methods: [...value.features.methods, 'sessions.abort'],
      } }) }, expected: 'native_cancel_acknowledged' },
    ];
    for (const item of cases) {
      const f = fixture(item.settings);
      delete f.task.repository_context.nativeAgent.transport;
      Object.assign(f.task, { id: 'owned-task', owner: 'alice', runtime_id: 'openclaw', status: 'running' });
      const events = [];
      const repository = {
        async getTask(id, actor) { return id === f.task.id && (!actor || actor === 'alice') ? f.task : null; },
        async updateTask(_id, patch) {
          if (patch.currentActivity) f.task.current_activity = patch.currentActivity;
          if (patch.status) f.task.status = patch.status;
          if (patch.cancellationState) f.task.cancellation_state = patch.cancellationState;
        },
        async addEvent(value) { events.push(value); return value; },
        async listChildren() { return []; },
        async isQueuedUnclaimed() { return false; },
      };
      const service = createAgentFabric({ repository, adapters: new Map([['openclaw', f.adapter]]) });
      const response = await service.cancelTask(f.task.id, 'alice');
      assert.equal(response.ok, true, 'Accepted request is not a confirmed native stop');
      assert.equal(response.task.status, 'cancellation_requested');
      assert.equal(response.task.cancellation_state, 'unconfirmed');
      const event = events.find(value => value.eventType === 'task.cancellation_unconfirmed');
      assert.equal(event.metadata.cancellationDiagnostic.code, item.expected);
      assert.match(response.task.current_activity, new RegExp(item.expected));
      assert.equal(event.metadata.nativeCancellation.physicalQuiescence, false);
      assert.equal(JSON.stringify(events).includes('PRIVATE_TOKEN_SENTINEL'), false);
      assert.equal(f.calls.some(call => call.method === 'chat.send'), false);
      assert.equal(events.some(value => value.eventType === 'task.cancelled'), false);
      assert.equal(await service.readTask(f.task.id, 'bob'), null);
    }
    const poisoned = cancellationDiagnostic({ code: 'PRIVATE_TOKEN_SENTINEL', summary: 'PRIVATE_TOKEN_SENTINEL',
      cancellationError: { code: 'PRIVATE_TOKEN_SENTINEL', stage: 'PRIVATE_TOKEN_SENTINEL',
        summary: 'PRIVATE_TOKEN_SENTINEL' } });
    assert.equal(poisoned.code, 'native_cancel_unavailable');
    assert.equal(JSON.stringify(poisoned).includes('PRIVATE_TOKEN_SENTINEL'), false);
    const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'nativeCancellationDiagnostic.js'), 'utf8');
    const mutation = source.replace('return { code, stage, summary: MESSAGES[code] };',
      "return { code: 'native_cancel_unavailable', stage, summary: MESSAGES.native_cancel_unavailable };");
    assert.notEqual(mutation, source, 'CONTROL must mutate the actual diagnostic return');
    const context = { module: { exports: {} } };
    vm.runInNewContext(mutation, context);
    const collapsed = context.module.exports.cancellationDiagnostic({
      cancellationError: { code: 'native_cancel_auth_failed', stage: 'connect' },
    });
    assert.throws(() => assert.equal(collapsed.code, 'native_cancel_auth_failed'),
      'CONTROL: collapsing distinct auth failure must fail the real diagnostic assertion');
  });
  await check('expired wait cache can recover only exact stable persistent native cancellation', async () => {
    const binding = { sessionKey: 'owned', agentId: 'frost', runId: 'reserved' };
    const session = { key: 'owned', agentId: 'frost', sessionId: 'physical', sessionModelRevision: 'revision',
      status: 'killed', lastRunId: 'reserved', abortedLastRun: true, hasActiveRun: false,
      activeRunIds: [], endedAt: 100 };
    const outcome = await readConversationOutcome(async method => method === 'sessions.describe'
      ? { session } : { status: 'timeout' }, binding);
    assert.equal(outcome.status, 'aborted');
    assert.equal(outcome.evidenceSource, 'native-session-terminal');
    assert.equal(outcome.physicalQuiescence, false);
    for (const delta of [{ lastRunId: 'other' }, { status: 'done' }, { abortedLastRun: false },
      { hasActiveRun: true }, { activeRunIds: ['active'] }, { activeRunIds: undefined },
      { endedAt: undefined }, { agentId: 'other' }, { sessionId: 'recreated' },
      { sessionModelRevision: 'changed' }]) {
      let reads = 0;
      const bad = await readConversationOutcome(async method => method === 'sessions.describe'
        ? { session: ++reads === 1 ? session : { ...session, ...delta } }
        : { status: 'timeout' }, binding);
      assert.equal(bad.status, 'unknown', JSON.stringify(delta));
    }
    for (const delta of [{ sessionModelRevision: undefined }, { endedAt: 0 }]) {
      const bad = await readConversationOutcome(async method => method === 'sessions.describe'
        ? { session: { ...session, ...delta } } : { status: 'timeout' }, binding);
      assert.equal(bad.status, 'unknown');
    }
    for (const wait of [{ runId: 'foreign', status: 'timeout' }, { status: 'ok' }, {}]) {
      const bad = await readConversationOutcome(async method => method === 'sessions.describe'
        ? { session } : wait, binding);
      assert.equal(bad.status, 'unknown');
    }
    const source = readConversationOutcome.toString();
    const mutation = source.replace('session.lastRunId === runId', 'true');
    assert.notEqual(source, mutation, 'CONTROL must remove the actual persistent exact-run guard');
    const broken = vm.runInNewContext(`(${mutation})`, { MAX_GRAPH_NODES: 128 });
    const foreign = await broken(async method => method === 'sessions.describe'
      ? { session: { ...session, lastRunId: 'foreign' } } : { status: 'timeout' }, binding);
    assert.throws(() => assert.equal(foreign.status, 'unknown'),
      'CONTROL: removing the persistent run guard incorrectly confirms another run cancellation');
  });
  await check('durable recovery requires matching native receipt and physical session, not last assistant text', async () => {
    const sessionKey = 'owned';
    const binding = { sessionKey, agentId: 'frost', runId: 'reserved' };
    const session = { key: sessionKey, sessionId: 'physical', lifecycleRevision: 'incarnation',
      childSessions: ['native-child'], hasActiveSubagentRun: true };
    const terminal = { runId: 'reserved', status: 'ok',
      terminalReceipt: { runId: 'reserved', sessionId: 'physical' },
      terminalReply: { disposition: 'visible', text: 'Durable native reply' } };
    const request = async method => method === 'sessions.describe' ? { session } : terminal;
    const reply = await readConversationOutcome(request, binding);
    assert.equal(reply.status, 'reply_observed');
    assert.deepEqual(reply.delegation, { status: 'observed', attribution: 'session-only',
      childSessionKeys: ['native-child'], hasActiveSubagentRun: true },
    'A root reply is not descendant settlement; only observed session facts are projected');
    for (const receipt of [null, { runId: 'foreign', sessionId: 'physical' },
      { runId: 'reserved', sessionId: 'recreated' }]) {
      const outcome = await readConversationOutcome(async method => method === 'sessions.describe'
        ? { session } : { ...terminal, terminalReceipt: receipt }, binding);
      assert.equal(outcome.status, 'unknown');
    }
    const source = readConversationOutcome.toString();
    const mutation = source.replace('outcome.terminalReceipt.sessionId === after.sessionId', 'true');
    assert.notEqual(source, mutation, 'CONTROL mutation must match the real physical-session guard');
    const broken = vm.runInNewContext(`(${mutation})`, { MAX_GRAPH_NODES: 128 });
    const outcome = await broken(async method => method === 'sessions.describe'
      ? { session } : { ...terminal, terminalReceipt: { runId: 'reserved', sessionId: 'foreign' } }, binding);
    assert.throws(() => assert.equal(outcome.status, 'unknown'),
      'CONTROL: removing the session binding admits the foreign receipt rejected by the real consumer');
  });
  console.log(`${count} official conversation checks passed`);
})().catch(error => { console.error(error); process.exitCode = 1; });
