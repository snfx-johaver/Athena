'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { UUID_RE } = require('../migrate/chatHistoryRepository');

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
function extract(name, source = app) {
  const match = source.match(new RegExp('^      function ' + name + '\\([^]*?^      \\}', 'm'));
  assert(match, 'Shipped function must exist: ' + name);
  return match[0];
}
const helper = extract('createNativeTurnId');
// One bounded VM per crypto kind avoids a watchdog thread per sampled UUID.
const sampleIds = secureCrypto => vm.runInNewContext(
  helper + '\nArray.from({ length: 64 }, function() { return createNativeTurnId(); });',
  { window: { crypto: secureCrypto } }, { timeout: 1000 });
const generate = secureCrypto => vm.runInNewContext(helper + '\ncreateNativeTurnId();',
  { window: { crypto: secureCrypto } }, { timeout: 1000 });
const httpCrypto = { getRandomValues: crypto.webcrypto.getRandomValues.bind(crypto.webcrypto) };
for (const secureCrypto of [crypto.webcrypto, httpCrypto]) {
  const ids = new Set();
  const samples = sampleIds(secureCrypto);
  assert.equal(samples.length, 64, 'Each crypto kind must exercise all 64 real generations');
  for (const id of samples) {
    assert(UUID_RE.test(id), 'ID must satisfy native server validator');
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    ids.add(id);
  }
  assert.equal(ids.size, 64, 'Independent turns must not reuse a constant ID');
}
for (const fill of [0, 255]) {
  const id = generate({ getRandomValues(bytes) { bytes.fill(fill); return bytes; } });
  assert(UUID_RE.test(id), 'Version and variant bits must be set, even for boundary bytes');
}

async function dispatch(secureCrypto, surface, native = true, source = app, rejectedHistory = false) {
  const requests = [];
  const messages = [];
  const paths = [];
  let recovery;
  let typing = false;
  let voiceFinished = 0;
  let generated = 0;
  const wrappedCrypto = secureCrypto && {
    ...(typeof secureCrypto.randomUUID === 'function' ? {
      randomUUID() { generated++; return secureCrypto.randomUUID(); },
    } : {}),
    ...(typeof secureCrypto.getRandomValues === 'function' ? {
      getRandomValues(bytes) { generated++; return secureCrypto.getRandomValues(bytes); },
    } : {}),
  };
  const context = {
    setTimeout() { return 1; }, clearTimeout() {},
    assistantText: require('../public/js/frost/persona').displayText,
    historyClearGeneration: 0, browserConversationGeneration: 0, clientTurnGeneration: 0,
    currentConversationId: crypto.randomUUID(), currentProvider: 'openclaw', interactionMode: 'agent',
    selectedOpenclawModel: '', openclawConfigured: true, chatInFlight: false, isStreaming: false,
    experience: 'agent', openclawModelError: '', openclawModelEntries: [],
    codeModelError: '', codeModelEntries: [],
    nativeConversationReadOnly: false, nativeModelWriteError: false, currentNativeAgentId: 'main', nativeAgents: [],
    activeClientTurn: null, sendBtn: { disabled: false }, stopResponseBtn: { hidden: true },
    historyWriteChain: Promise.resolve(), chatHistory: [], lifecycleProjector: null,
    showTyping() { typing = true; }, hideTyping() { typing = false; },
    syncStopResponseControl() { context.stopResponseBtn.hidden = !context.activeClientTurn; },
    resolveAgentTaskOwner: () => ({ id: 'main', name: 'Frost' }),
    agentTaskVisibility: () => ({}), delegatedAgentLabel: () => 'Frost',
    appendMessage(_role, text) {
      const message = { textContent: text, appendChild() {} };
      messages.push(message);
      return message;
    },
    publishRequestPath: () => ({ id: 'fixture-request' }),
    updateRequestPath(status) { paths.push(status); },
    appendExecutionVisibility() {}, formatMarkdown: value => value,
    createAgentTaskCancelControl: () => ({}), explicitAgentTaskExecution: () => null,
    fetch() { throw new Error('Unexpected fetch'); }, EventSource: function() {},
    window: {
      crypto: wrappedCrypto,
      SNFXNativeAgentModeEnabled: native,
      SNFXNativeReplyMedia: require('../public/js/frost/nativeReplyMedia'),
      SNFXChatHistoryState: { buildAgentTaskObjective: (_history, text) => text },
      SNFXNativeExecutionDetails: { append: () => null },
      Frost: { voiceController: { beginPendingModelTurn() {
        return { finish() { voiceFinished++; } };
      } } },
      snfxCsrfFetch(url, init) {
        requests.push({ url, body: JSON.parse(init.body) });
        return Promise.resolve({ ok: true, json: async () => ({
          task: { id: 'fixture-task', status: 'queued', title: 'Fixture' },
        }) });
      },
      SNFXAgentTaskRecovery: { create(options) {
        recovery = options;
        return { start() {} };
      } },
    },
  };
  if (rejectedHistory) context.historyWriteChain = Promise.reject(new Error('Fixture history write failed'));
  const functions = ['createNativeTurnId', 'beginClientTurn', 'endChatTurn', 'doOpenclawTurn']
    .map(name => extract(name, source)).join('\n');
  const run = vm.runInNewContext(functions + '\ndoOpenclawTurn', context);
  const pending = run('Fixture only', surface, 'openclaw');
  assert.equal(typeof pending.then, 'function', 'Creation must return a Promise, never throw synchronously');
  let result;
  if (surface === 'voice' && secureCrypto && !rejectedHistory) {
    await new Promise(resolve => setImmediate(resolve));
    if (recovery) recovery.onTerminal({ id: 'fixture-task', status: 'cancelled' });
  }
  result = await pending;
  return { context, requests, messages, paths, recovery, result,
    typing: () => typing, generated: () => generated, voiceFinished: () => voiceFinished };
}

async function main() {
  for (const secureCrypto of [crypto.webcrypto, httpCrypto]) {
    const run = await dispatch(secureCrypto, 'text');
    assert.equal(run.requests.length, 1, 'One native turn submits one durable task');
    assert.equal(run.requests[0].url, '/api/frost/tasks');
    assert(UUID_RE.test(run.requests[0].body.turnId));
    assert.equal(run.requests[0].body.mode, 'native-agent');
    assert.equal(run.generated(), 1, 'Generate once per turn, not per continuation/recovery');
    run.recovery.onReconnecting({ status: 'running' });
    assert.equal(run.requests.length, 1, 'Recovery must not create a duplicate task');
    assert.equal(run.generated(), 1, 'Recovery retains the original idempotency identity');
  }
  for (const secureCrypto of [
    undefined, {},
    { getRandomValues() { throw new Error('Fixture random source failed'); } },
    { randomUUID() { throw new Error('Fixture UUID source failed'); }, ...httpCrypto },
  ]) {
    for (const surface of ['text', 'voice']) {
      const run = await dispatch(secureCrypto, surface);
      assert.equal(run.requests.length, 0, 'Failed randomness must not submit a task');
      assert.equal(run.context.chatInFlight, false);
      assert.equal(run.context.isStreaming, false);
      assert.equal(run.context.sendBtn.disabled, false);
      assert.equal(run.context.stopResponseBtn.hidden, true, 'Stop must not remain stuck');
      assert.equal(run.typing(), false);
      assert.equal(run.voiceFinished(), 1);
      assert.equal(run.paths.at(-1), 'failed');
      assert.match(run.messages.at(-1).textContent, /Secure randomness is unavailable|Fixture .* source failed/);
    }
  }
  const legacy = await dispatch(undefined, 'text', false);
  assert.equal(legacy.requests.length, 1, 'Non-native tasks do not require a native turn ID');
  assert.equal(Object.hasOwn(legacy.requests[0].body, 'turnId'), false);
  const history = await dispatch(httpCrypto, 'text', true, app, true);
  assert.equal(history.requests.length, 0);
  assert.equal(history.context.chatInFlight, false);

  const beforeBoundary = app.replace(
    'var nativeTurnId;',
    'var nativeTurnId = nativeTurn ? createNativeTurnId() : null;');
  assert.notEqual(beforeBoundary, app, 'Control must mutate actual promise boundary');
  await assert.rejects(dispatch(undefined, 'text', true, beforeBoundary),
    /Secure randomness is unavailable/, 'Planted synchronous generation must fail cleanup fixture');
  const noVariant = helper.replace('bytes[8] = (bytes[8] & 63) | 128;', '');
  assert.notEqual(noVariant, helper);
  const invalid = vm.runInNewContext(noVariant + '\ncreateNativeTurnId();',
    { window: { crypto: { getRandomValues(bytes) { bytes.fill(0); return bytes; } } } });
  assert.equal(UUID_RE.test(invalid), false, 'Planted variant-bit defect must fail server contract');
  console.log('Native turn IDs: real crypto, HTTP crypto, single admission, errors/cleanup, legacy and failing controls passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
