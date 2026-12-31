'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const persona = require('../public/js/frost/persona');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'public', 'js', 'app.js'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const phrases = ['Hoi Frost, hoe gaat het?', 'Who are you?', 'What time is it?', 'What is the weather today?',
  'Why is the sky blue?'];

function extract(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert.ok(first >= 0 && last > first, `Missing shipped block: ${start}`);
  return source.slice(first, last);
}

function client(text) {
  const calls = [];
  const history = [];
  const window = {};
  const context = {
    window, Promise, historyClearing: false, isStreaming: false, chatTurnLookups: new Map(),
    inputEl: { value: text }, experience: 'chat', chatHistory: history,
    handoffSubmissionGeneration: 0, handoffRoutingInFlight: 0,
    nativeComposer: { prepare: () => [], report: error => { throw new Error(error); } },
    appendMessage: (...args) => calls.push(['message', ...args]),
    persistDurableMessage: (...args) => calls.push(['persist', ...args]),
    doOpenclawTurn: (...args) => {
      calls.push(['native', ...args]);
      return Promise.resolve({ status: 'completed', result_summary: 'Fixture answer' });
    },
  };
  const begin = extract(app, '      function beginHandoffChatSubmission() {',
    '      var handoffReportPoller');
  const typed = extract(app, '      function sendMessage() {',
    "      sendBtn.addEventListener('click', sendMessage);");
  const voice = extract(app, '      window._frostTryAgentTask = function(text, options) {',
    '      function openNativeBrowser(');
  vm.runInNewContext(`${begin}\n${typed}\n${voice}\nthis.send = sendMessage;`, context);
  return { context, calls, history };
}

function chatHandler(run, id) {
  let handler;
  const block = extract(server, "app.post('/api/ai/chat',", "\n});") + '\n});';
  const keeperChat = require('../lib/keeperChatContext');
  vm.runInNewContext(block, {
    app: { post(_path, ...handlers) { handler = handlers.at(-1); } },
    aiLimiter() {}, requireAuth() {}, AbortController, AbortSignal,
    crypto: { randomUUID: () => id }, DIRECT_CHAT_TIMEOUT_MS: 1000,
    KEEPER_RECALL_TURN_TIMEOUT_MS: keeperChat.KEEPER_RECALL_TURN_TIMEOUT_MS,
    shouldRecall: keeperChat.shouldRecall,
    safeRecallDiagnostic: keeperChat.safeRecallDiagnostic,
    buildKeeperRecallMessages: keeperChat.buildKeeperRecallMessages,
    buildKeeperRecallWorkContext: keeperChat.buildKeeperRecallWorkContext,
    keeperChatContext: null,
    executionVisibility: () => ({}), setExecutionVisibilityHeaders() {},
    bindClientAbandonment: () => () => {}, getGatewayEnv: () => ({}),
    pkg: { version: 'test' }, console, setInterval, clearInterval,
    startStreamingAiResponse() {},
    mcpContentChunk: text => `data: ${JSON.stringify({ text })}\n\n`,
    runOpenclawConversation: run,
    sessionKeyFor: require('../lib/openclawAgent').sessionKeyFor,
    captureBrowserTurn: () => () => {},
    greetingTemplate: require('../lib/frostGreetingTemplate').greetingTemplate,
    resolveResponseLanguage: require('../lib/responseLanguage').resolveResponseLanguage,
    handoverHoldingAnswer: require('../lib/responseLanguage').handoverHoldingAnswer,
    responseLanguageFailure: require('../lib/responseLanguage').responseLanguageFailure,
    responseLanguageInstruction: require('../lib/responseLanguage').responseLanguageInstruction,
    validateResponseLanguage: require('../lib/responseLanguage').validateResponseLanguage,
    classifyTurn: require('../lib/turnRouter').classifyTurn,
    handleFastPath: async () => null,
    logger: { warn() {}, info() {} },
    process: { env: {} },
  });
  assert.equal(typeof handler, 'function');
  return handler;
}

function response() {
  return {
    frames: [], headers: {}, statusCode: 200,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; this.writableEnded = true; return this; },
    write(frame) { this.frames.push(frame); },
    end() { this.writableEnded = true; },
  };
}

async function main() {
  persona.configure({ assistantName: 'Frost', userDisplayName: 'Joris Haverkort' });
  for (const prompt of [persona.written(), persona.voice()]) {
    assert.match(prompt, /existing delegated authority/);
    assert.match(prompt, /Never invent permissions or bypass native execution controls/);
    assert.match(prompt, /machine-only receipts and closed JSON keep their exact schema/);
  }
  assert.match(persona.simpleReply('Who are you?'), /cognitive partner and virtual Council lead/);
  assert.equal(persona.simpleCommandKind('What is the time and weather?'), null);
  const { greetingTemplate } = require('../lib/frostGreetingTemplate');
  for (const text of ['Hello, uh', 'HEY FROST, erm, HELLO!', 'Ok Frost, um, hello']) {
    assert.equal(greetingTemplate(text), 'Hello!', text);
  }
  for (const text of ['Hello, uh, turn on the light', 'Hello? Turn on the light', 'Hello, not now']) {
    assert.equal(greetingTemplate(text), null, text);
  }

  for (const text of phrases) {
    for (const surface of ['text', 'voice']) {
      const { context, calls, history } = client(text);
      const result = await (surface === 'text' ? context.send() : context.window._frostTryAgentTask(text));
      const native = calls.filter(call => call[0] === 'native');
      assert.equal(native.length, 1, `${surface}: one native handoff for ${text}`);
      assert.equal(native[0][1], text);
      assert.equal(native[0][2], surface);
      assert.equal(native[0][3], 'openclaw');
      assert.equal(native[0][5].attachments.length, 0);
      assert.equal(history.length, 1);
      assert.equal(history[0].channel, 'agent');
      assert.equal(context.handoffRoutingInFlight, 0);
      assert.equal(result.result_summary, 'Fixture answer');
    }

    const runId = crypto.randomUUID();
    const calls = [];
    const answer = text.startsWith('Hoi')
      ? 'Ik begrijp je vraag en help je graag.'
      : 'Your question is ready, please continue.';
    const handler = chatHandler(async input => {
      calls.push(input);
      return { ok: true, text: answer };
    }, runId);
    const res = response();
    await handler({ sessionID: 'fixture-session',
      body: { messages: [{ role: 'user', content: text }] } }, res);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].reservedRunId, runId);
    assert.equal(calls[0].sessionId, `fixture-session:voice:${runId}`);
    assert.equal(calls[0].messages.at(-1).content, text);
    assert.equal(res.frames.filter(frame => frame.includes(answer)).length, 1);
    assert.equal(res.frames.filter(frame => frame.includes('[DONE]')).length, 1);
  }

  const runId = crypto.randomUUID();
  const failure = response();
  await chatHandler(async () => ({ ok: false, reason: 'fixture_failure' }), runId)(
    { sessionID: 'fixture-session', body: { messages: [{ role: 'user', content: 'Hello there' }] } }, failure);
  assert.equal(failure.frames.filter(frame => frame.includes('fixture_failure')).length, 1);
  assert.equal(failure.frames.filter(frame => frame.includes('One native answer')).length, 0);

  const adapter = fs.readFileSync(path.join(root, 'lib', 'agentRuntimeAdapters.js'), 'utf8');
  const context = {};
  vm.runInNewContext(extract(adapter, 'function parseTaskOutcome(result) {',
    '\nfunction createOpenClawRuntimeAdapter') + '\nthis.parse = parseTaskOutcome;', context);
  for (const text of ["I'm here, Joris.", '', '{}', '{"status":"fulfilled","summary":""}']) {
    assert.equal(context.parse({ ok: true, text }).ok, false);
  }
  for (const status of ['fulfilled', 'blocked', 'unavailable']) {
    const result = context.parse({ ok: true, text: JSON.stringify({ status, summary: 'Measured result.' }) });
    assert.equal(result.ok, status === 'fulfilled');
    assert.equal(result.outcome, status);
  }
  console.log('Simple Chat and voice turns: native handoff, run identity, single reply and failure controls passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
