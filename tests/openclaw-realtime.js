'use strict';

const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const {
  createOpenclawRealtimeSession,
  extractPcm16Wav,
  loadTalkAgent,
  parseTranscript,
  resamplePcm16,
} = require('../lib/openclawRealtime');
const { resolveResponseLanguage, responseLanguageInstruction } = require('../lib/responseLanguage');

function wav24k(samples, sampleRate = 24000) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, index) => data.writeInt16LE(sample, index * 2));
  const output = Buffer.alloc(44 + data.length);
  output.write('RIFF', 0);
  output.writeUInt32LE(output.length - 8, 4);
  output.write('WAVEfmt ', 8);
  output.writeUInt32LE(16, 16);
  output.writeUInt16LE(1, 20);
  output.writeUInt16LE(1, 22);
  output.writeUInt32LE(sampleRate, 24);
  output.writeUInt32LE(sampleRate * 2, 28);
  output.writeUInt16LE(2, 32);
  output.writeUInt16LE(16, 34);
  output.write('data', 36);
  output.writeUInt32LE(data.length, 40);
  data.copy(output, 44);
  return output;
}

class FakeSocket extends EventEmitter {
  constructor() {
    super();
    this.readyState = 0;
    this.sent = [];
  }

  open() {
    this.readyState = 1;
    this.emit('open');
  }

  send(value) {
    this.sent.push(value);
  }

  close() {
    this.readyState = 3;
    this.emit('close');
  }
}

async function testTalkTiming() {
  const taskId = '00000000-0000-4000-8000-000000000999';
  const rows = [];
  let outcome = 'pending';
  const client = new FakeSocket();
  client.readyState = 1;
  const session = createOpenclawRealtimeSession({
    clientWs: client, sessionId: 'talk-timing-fixture',
    createWhisperSocket: () => new FakeSocket(),
    runAgentTurn: async request => {
      if (!request.taskId) throw new Error('PRIVATE_INPUT');
      if (outcome === 'pending') return { ok: false, taskId, reason: 'talk_task_running' };
      if (outcome === 'failed') return { ok: false, taskId, reason: 'talk_task_failed' };
      if (outcome === 'abandoned') return new Promise(() => {});
      return { ok: true, taskId, text: 'PRIVATE_ANSWER' };
    },
    synthesize: () => { throw new Error('Unexpected audio'); },
    logger: { warn() {}, error() {} },
    logTiming: row => rows.push(row),
  });
  session.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  for (outcome of ['pending', 'failed', 'completed']) await session.recoverTextTask(taskId);
  outcome = 'abandoned';
  void session.recoverTextTask(taskId);
  await new Promise(resolve => setImmediate(resolve));
  session.close();
  assert.deepStrictEqual(rows.map(row => [row.status, row.boundaryKind, row.censored]), [
    ['pending', 'talk_recovery_pending', false],
    ['failed', 'talk_recovery_error_send', false],
    ['delivered', 'talk_recovery_response_done_send', false],
    ['unknown', 'talk_recovery_abandoned', true],
  ]);
  assert.equal(new Set(rows.map(row => row.attemptId)).size, 4);
  assert.equal(new Set(rows.map(row => row.turn)).size, 4);
  assert(rows.every(row => row.event === 'talk_recovery_terminal'
    && Number.isInteger(row.elapsedMs) && row.elapsedMs >= 0));
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_|00000000-0000-4000-8000-000000000999/);

  const failedRows = [];
  const failedClient = new FakeSocket();
  failedClient.readyState = 1;
  const failedSession = createOpenclawRealtimeSession({
    clientWs: failedClient, createWhisperSocket: () => new FakeSocket(),
    runAgentTurn: async () => { throw new Error('PRIVATE_INPUT'); },
    logger: { warn() {}, error() {} }, logTiming: row => failedRows.push(row),
  });
  failedSession.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  await failedSession.commitTextTurn('Private prompt', 'en');
  assert.equal(failedRows[0].event, 'talk_turn_failed');
  assert.equal(failedRows[0].boundaryKind, 'talk_text_error_send');
  assert.equal(failedRows[0].status, 'failed');
  assert.doesNotMatch(JSON.stringify(failedRows), /PRIVATE_|Private prompt/);

  const audioRows = [];
  const audioClient = new FakeSocket();
  audioClient.readyState = 1;
  const whisper = new FakeSocket();
  const audioSession = createOpenclawRealtimeSession({
    clientWs: audioClient, createWhisperSocket: () => whisper,
    runAgentTurn: async () => ({ ok: true, text: 'Private answer' }),
    synthesize: async () => { throw new Error('PRIVATE_AUDIO_FAILURE'); },
    logger: { warn() {}, error() {} }, logTiming: row => audioRows.push(row),
  });
  audioSession.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  whisper.emit('message', Buffer.from('{"text":"Private audio question","language":"en"}'));
  await audioSession.commitTurn();
  assert.equal(audioRows[0].event, 'talk_turn_failed');
  assert.equal(audioRows[0].boundaryKind, 'talk_audio_error_send');
  assert.equal(audioRows[0].status, 'failed');
  assert.doesNotMatch(JSON.stringify(audioRows), /PRIVATE_|Private/);
  audioSession.close();

  const enqueueRows = [];
  const droppedClient = new FakeSocket();
  droppedClient.readyState = 1;
  droppedClient.send = value => {
    if (JSON.parse(value).type !== 'response.done') droppedClient.sent.push(value);
  };
  const droppedSession = createOpenclawRealtimeSession({
    clientWs: droppedClient, createWhisperSocket: () => new FakeSocket(),
    runAgentTurn: async () => ({ ok: true, text: 'Private answer' }),
    logger: { warn() {}, error() {} }, logTiming: row => enqueueRows.push(row),
  });
  await droppedSession.commitTextTurn('Private prompt', 'en');
  assert.equal(droppedClient.sent.some(value => JSON.parse(value).type === 'response.done'), false);
  assert.equal(enqueueRows.length, 1);
  assert.equal(enqueueRows[0].event, 'talk_response_done_enqueued');
  assert.equal(enqueueRows[0].status, 'enqueued');
  assert.equal(enqueueRows[0].boundaryKind, 'talk_text_response_done_enqueue');
  droppedSession.close();

  const closedRows = [];
  const closedClient = new FakeSocket();
  closedClient.readyState = 1;
  closedClient.send = value => {
    closedClient.sent.push(value);
    if (JSON.parse(value).type === 'response.text.done') closedClient.readyState = 3;
  };
  const closedSession = createOpenclawRealtimeSession({
    clientWs: closedClient, createWhisperSocket: () => new FakeSocket(),
    runAgentTurn: async () => ({ ok: true, text: 'Private answer' }),
    logger: { warn() {}, error() {} }, logTiming: row => closedRows.push(row),
  });
  await closedSession.commitTextTurn('Private prompt', 'en');
  assert.equal(closedRows.some(row => row.event === 'talk_response_done_enqueued'), false);
  assert.equal(closedRows[0].event, 'talk_turn_failed');
  assert.equal(closedRows[0].status, 'unknown');
  assert.equal(closedRows[0].censored, true);
  closedSession.close();
}

async function testVoiceControllerReconnect() {
  const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/VoiceController.js'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/^export /gm, '');
  const storage = new Map();
  const completed = [];
  const messages = [];
  const frames = [];
  const reads = [];
  const taskId = '00000000-0000-4000-8000-000000000888';
  const nativeConversationId = crypto.randomUUID();
  let admissions = 0;
  let syntheses = 0;
  let microphoneStarts = 0;
  let failNext = false;
  let releaseAdmission;
  const admissionGate = new Promise(resolve => { releaseAdmission = resolve; });
  let reservedIdentity;
  let resolveTask;
  const terminal = new Promise(resolve => { resolveTask = resolve; });
  let status = 'running';
  class ConnectedWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor() {
      this.readyState = 0;
      this.listeners = {};
      this.server = createOpenclawRealtimeSession({
        clientWs: {
          get readyState() { return this.socket.readyState; },
          socket: this,
          send: value => {
            frames.push(JSON.parse(value));
            if (this.readyState === 1 && this.onmessage) this.onmessage({ data: value });
          },
        },
        createWhisperSocket: () => new FakeSocket(),
        runAgentTurn: async request => {
          if (request.recoveringTextTask) {
            reads.push(request.taskId || request.talkRecovery?.turnId);
            assert.deepEqual(request.talkRecovery, reservedIdentity);
            assert.equal(status, 'running', 'reconnect occurs while the task is pending');
          } else {
            admissions++;
            if (failNext) return { ok: false, reason: 'fixture_failure' };
            reservedIdentity = request.talkRecovery;
            await admissionGate;
          }
          return {
            ok: true, text: 'Working on it.', taskId,
            backgroundContinuation: terminal,
          };
        },
        synthesize: () => { syntheses++; throw new Error('Unexpected audio'); },
        logger: { warn() {}, error() {} },
      });
      ConnectedWebSocket.instances.push(this);
    }
    addEventListener(type, handler) { (this.listeners[type] ||= new Set()).add(handler); }
    removeEventListener(type, handler) { this.listeners[type]?.delete(handler); }
    open() {
      this.readyState = 1;
      this.onopen();
      for (const handler of this.listeners.open || []) handler();
    }
    send(value) { this.server.handleMessage(value); }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.server.close();
      if (this.onclose) this.onclose();
      for (const handler of this.listeners.close || []) handler();
    }
  }
  ConnectedWebSocket.instances = [];
  const context = {
    VOICE_CONFIG: {}, WakeWordDetector: class {}, PreListener: class {},
    PRE_LISTENER_STATES: {}, WebSocket: ConnectedWebSocket,
    localStorage: {
      getItem: key => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    fetch: async () => { throw new Error('Unexpected fetch'); },
    window: { location: { protocol: 'https:', host: 'fixture.invalid' }, crypto, dispatchEvent() {} },
    console: { log() {}, error() {} }, performance, setTimeout, clearTimeout,
  };
  context.window._frostTalkConversation = () => nativeConversationId;
  context.window._frostEnsureTalkConversation = async () => nativeConversationId;
  vm.createContext(context);
  vm.runInContext(`${source}\nglobalThis.TestVoiceController = VoiceController;`, context);
  const frost = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
  const helpers = frost.slice(frost.indexOf('let _currentAssistantMsg = null;'),
    frost.indexOf('\nasync function setupVoice()'));
  const callbacks = frost.slice(frost.indexOf('    onResponseStart: (response) => {'),
    frost.indexOf('    onInterrupted: (event) => {'));
  assert(helpers.startsWith('let _currentAssistantMsg') && callbacks.includes('onResponseComplete:'),
    'actual Frost rendering helpers and callbacks are available');
  const makeElement = () => ({
    children: [], textContent: '',
    setAttribute() {},
    addEventListener(type, handler) { this[type] = handler; },
    appendChild(child) { this.children.push(child); },
    querySelector(selector) {
      return selector === '.frost-msg-content'
        ? this.children.find(child => child.className === 'frost-msg-content') || null : null;
    },
    contains(child) { return this.children.includes(child); },
  });
  const messageList = makeElement();
  messageList.children = messages;
  const input = { value: 'A long text turn' };
  const inputBox = makeElement();
  context.document = { createElement: makeElement };
  context.panel = { querySelector: selector => ({
    '.frost-messages': messageList, '.frost-input': input, '.frost-input-box': inputBox,
  })[selector] || null };
  context.window._frostPersistChatMessage = (_role, text) => completed.push(text);
  context.VOICE_CONFIG.OPENCLAW_BROWSER_TALK = true;
  vm.runInContext(`${helpers}\nlet voiceHistoryClearGeneration = 0;\n`
    + `globalThis.frostCallbacks = {${callbacks}};`, context);
  const Controller = context.TestVoiceController;
  Controller.prototype._loadAcknowledgementClips = async () => {};
  const controller = new Controller({ REALTIME_ENDPOINT: '/realtime', REALTIME_MODEL: 'fixture' },
    context.frostCallbacks);
  controller.config.OPENCLAW_BROWSER_TALK = true;
  controller._startRealtimeMic = () => { microphoneStarts++; };
  context.controller = controller;
  vm.runInContext('setupTalkTextInput(panel, controller)', context);
  assert.equal(inputBox.children.length, 1, 'real frontend installs the Talk input button');
  const sending = inputBox.children[0].click();
  await new Promise(resolve => setImmediate(resolve));
  const first = ConnectedWebSocket.instances[0];
  first.open();
  await sending;
  assert.equal(input.value, '', 'the frontend sends and clears the typed input');
  await new Promise(resolve => setImmediate(resolve));
  const pending = JSON.parse(storage.get('snfx-talk-pending-v1'));
  assert.equal(pending.turnId, reservedIdentity.turnId, 'identity is saved before admission returns');
  assert.equal(pending.taskId, undefined, 'the admission acknowledgement has not arrived');
  first.close();
  releaseAdmission();
  messages.length = 0;
  const reloaded = new Controller({ REALTIME_ENDPOINT: '/realtime', REALTIME_MODEL: 'fixture' },
    context.frostCallbacks);
  reloaded.config.OPENCLAW_BROWSER_TALK = true;
  reloaded._startRealtimeMic = () => { microphoneStarts++; };
  const recovering = reloaded.recoverRealtimeText();
  await recovering;
  const second = ConnectedWebSocket.instances[1];
  second.open();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepStrictEqual(reads, [reservedIdentity.turnId], 'recovery reads the pre-reserved turn without resubmitting');
  status = 'completed';
  resolveTask({ ok: true, text: 'The final answer.', taskId });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepStrictEqual(completed, [], 'Talk recovery never writes into the currently selected Chat conversation');
  assert.equal(messages.map(message => message.children.map(child => child.textContent).join('')).join('')
    .split('The final answer.').length - 1, 1, 'Frost renders the final answer once in the original panel');
  assert.equal(messages.filter(message => message.className === 'frost-msg frost-msg-assistant')
    .map(message => message.children.map(child => child.textContent).join('')).join(''),
  'The final answer.', 'the final answer replaces the provisional holding text');
  assert.equal(storage.has('snfx-talk-pending-v1'), false, 'completed turn is cleared after delivery');
  assert.equal(admissions, 1, 'reconnect never starts another run');
  assert.equal(syntheses, 0);
  assert.equal(microphoneStarts, 0, 'text-only input never starts the microphone');
  assert(!frames.some(frame => frame.type.startsWith('response.audio')), 'text-only turn emits no audio');
  const crashTurn = { conversationId: crypto.randomUUID(), turnId: crypto.randomUUID(), nativeConversationId, taskId };
  storage.set('snfx-talk-pending-v1', JSON.stringify(crashTurn));
  const crashed = new Controller({ REALTIME_ENDPOINT: '/realtime', REALTIME_MODEL: 'fixture' },
    { onResponseComplete() { throw new Error('simulated client crash before rendering'); } });
  crashed._activeTalkTurn = crashTurn;
  crashed._handleRealtimeEvent(JSON.stringify({ type: 'response.text.done', text: 'Final', taskId, status: 'completed' }));
  assert.throws(() => crashed._handleRealtimeEvent(JSON.stringify({ type: 'response.done',
    talkRecovery: crashTurn })), /simulated client crash/);
  assert(storage.has('snfx-talk-pending-v1'), 'a crash before rendering retains the exact task reservation');
  let visibleDeltas = 0;
  const away = new Controller({ REALTIME_ENDPOINT: '/realtime', REALTIME_MODEL: 'fixture' },
    { onResponse() { visibleDeltas++; }, onResponseComplete() { throw new Error('wrong conversation'); } });
  away._activeTalkTurn = crashTurn;
  context.window._frostTalkConversation = () => crypto.randomUUID();
  away._handleRealtimeEvent(JSON.stringify({ type: 'response.text.delta', delta: 'Final' }));
  away._handleRealtimeEvent(JSON.stringify({ type: 'response.text.done', text: 'Final', taskId, status: 'completed' }));
  away._handleRealtimeEvent(JSON.stringify({ type: 'response.done', talkRecovery: crashTurn }));
  assert.equal(visibleDeltas, 0, 'a late result cannot render in another conversation');
  context.window._frostTalkConversation = () => nativeConversationId;
  storage.set('snfx-talk-pending-v1', JSON.stringify(crashTurn));
  let recoverCalls = 0;
  away.recoverRealtimeText = async () => { recoverCalls++; };
  await away.reconcileTalkHistory(crypto.randomUUID(), []);
  assert.equal(recoverCalls, 0, 'opening a different conversation cannot start recovery');
  await away.reconcileTalkHistory(nativeConversationId, [{ role: 'assistant', metadata: {
    nativeRootResponse: true, nativeConversationId, turnId: crypto.randomUUID(), taskId,
  } }]);
  assert.equal(recoverCalls, 1, 'a foreign terminal row cannot settle the reserved turn');
  assert(storage.has('snfx-talk-pending-v1'));
  await away.reconcileTalkHistory(nativeConversationId, [{ role: 'assistant', metadata: {
    nativeRootResponse: true, nativeConversationId, turnId: crashTurn.turnId, taskId,
  } }]);
  assert.equal(storage.has('snfx-talk-pending-v1'), false,
    'the exact rendered terminal history row releases the reservation without replay');
  storage.delete('snfx-talk-pending-v1');
  controller.conversationActive = true;
  controller.startRecording = () => { microphoneStarts++; };
  const displayedErrors = [];
  controller.onError = message => displayedErrors.push(message);
  failNext = true;
  input.value = 'Is het licht aan in mijn kantoor?';
  const failingSend = inputBox.children[0].click();
  await new Promise(resolve => setImmediate(resolve));
  ConnectedWebSocket.instances.at(-1).open();
  await failingSend;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(controller.config.OPENCLAW_BROWSER_TALK, true, 'text failures do not disable Talk');
  assert.equal(displayedErrors.at(-1), 'Ik kon deze beurt niet afronden. Probeer het opnieuw.',
    'the controller displays the server-localized error, not a neutral placeholder');
  assert.equal(microphoneStarts, 0, 'text failures never start voice recording');
  assert.equal(syntheses, 0);
  assert(!frames.some(frame => frame.type.startsWith('response.audio')), 'failure emits no audio');
  context.WebSocket = class { constructor() { throw new Error('fixture connection failure'); } };
  await controller.startRealtimeSession({ textOnly: true });
  assert.equal(microphoneStarts, 0, 'a text connection failure never starts voice recording');

  const failedPending = { conversationId: crypto.randomUUID(), turnId: crypto.randomUUID(), nativeConversationId };
  storage.set('snfx-talk-pending-v1', JSON.stringify(failedPending));
  controller._activeTalkTurn = failedPending;
  controller._handleRealtimeEvent(JSON.stringify({ type: 'response.task_terminal', status: 'failed',
    taskId, talkRecovery: { ...failedPending, turnId: crypto.randomUUID() } }));
  assert(storage.has('snfx-talk-pending-v1'), 'a foreign terminal event cannot clear the reservation');
  controller._handleRealtimeEvent(JSON.stringify({ type: 'response.task_terminal', status: 'failed',
    taskId, talkRecovery: failedPending }));
  assert.equal(storage.has('snfx-talk-pending-v1'), false, 'an exact failed task releases the reservation');

  storage.delete('snfx-talk-pending-v1');
  context.WebSocket = ConnectedWebSocket;
  context.VOICE_CONFIG.SILENCE_AFTER_SPEECH_MS = -1;
  let processor;
  context.window.FrostAudioHub = { sharedAudioHub: {
    acquire: async () => ({ stream: {}, source: { connect() {} },
      context: { destination: {}, createScriptProcessor: () => (processor = { connect() {} }) } }),
    trackNode() {}, release() {},
  } };
  const audioFrames = [];
  const audioController = new Controller({ REALTIME_ENDPOINT: '/realtime', REALTIME_MODEL: 'fixture' },
    context.frostCallbacks);
  audioController._realtimeNativeConversationId = nativeConversationId;
  audioController._arrayBufferToBase64 = () => 'AAA=';
  audioController._handleRealtimeEvent = () => {};
  audioController._setState = () => {};
  audioController.realtimeWs = { readyState: 1, send(value) {
    const frame = JSON.parse(value);
    if (frame.type === 'input_audio_buffer.commit') {
      const saved = JSON.parse(storage.get('snfx-talk-pending-v1'));
      assert.equal(saved.turnId, frame.talkRecovery.turnId, 'audio identity is durable before commit');
      assert.deepEqual(Object.keys(saved).sort(), ['conversationId', 'nativeConversationId', 'turnId']);
    }
    audioFrames.push(frame);
  } };
  await audioController._startRealtimeMic();
  processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array([0.5]) } });
  processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array([0]) } });
  assert.equal(audioFrames.filter(frame => frame.type === 'input_audio_buffer.commit').length, 1);
  storage.delete('snfx-talk-pending-v1');
}

async function testTalkTextUiLanguage(runAgentTurn, adapterInstructions) {
  const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/VoiceController.js'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
  const frost = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
  const setup = frost.slice(frost.indexOf('function setupTalkTextInput('),
    frost.indexOf('\nasync function setupVoice()'));
  const storage = new Map();
  const outgoing = [];
  const incoming = [];
  const completed = [];
  const errors = [];
  const nativeConversationId = crypto.randomUUID();
  class ConnectedWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor() {
      this.readyState = 0;
      this.listeners = {};
      this.server = createOpenclawRealtimeSession({
        clientWs: { get readyState() { return this.socket.readyState; }, socket: this,
          send: value => {
            incoming.push(JSON.parse(value));
            if (this.readyState === 1) this.onmessage?.({ data: value });
          } },
        createWhisperSocket: () => new FakeSocket(),
        runAgentTurn,
        logger: { warn() {}, error() {} },
      });
      ConnectedWebSocket.last = this;
    }
    addEventListener(type, handler) { (this.listeners[type] ||= new Set()).add(handler); }
    removeEventListener(type, handler) { this.listeners[type]?.delete(handler); }
    open() {
      this.readyState = 1;
      this.onopen();
      for (const handler of this.listeners.open || []) handler();
    }
    send(value) {
      outgoing.push(JSON.parse(value));
      this.server.handleMessage(value);
    }
    close() {
      this.readyState = 3;
      this.server.close();
      this.onclose?.();
    }
  }
  const browser = {
    VOICE_CONFIG: {}, WakeWordDetector: class {}, PreListener: class {}, PRE_LISTENER_STATES: {},
    WebSocket: ConnectedWebSocket, performance, setTimeout, clearTimeout,
    localStorage: {
      getItem: key => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    window: {
      location: { protocol: 'https:', host: 'fixture.invalid' }, crypto, dispatchEvent() {},
      _frostEnsureTalkConversation: async () => nativeConversationId,
      _frostTalkConversation: () => nativeConversationId,
    },
    console: { log() {}, error() {} },
    document: { createElement: () => ({
      setAttribute() {},
      addEventListener(_type, handler) { this.click = handler; },
    }) },
  };
  vm.createContext(browser);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/response-language.js'), 'utf8'), browser);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/frost/voiceTranscript.js'), 'utf8')
    .replace(/^export /gm, ''), browser);
  vm.runInContext(`${source}\n${setup}\nglobalThis.TestVoiceController = VoiceController;`, browser);
  browser.TestVoiceController.prototype._loadAcknowledgementClips = async () => {};
  const controller = new browser.TestVoiceController(
    { REALTIME_ENDPOINT: '/realtime', REALTIME_MODEL: 'fixture' },
    { onResponseComplete: text => completed.push(text), onError: message => errors.push(message) },
  );
  const input = { value: '' };
  const box = { appendChild(button) { this.button = button; } };
  browser.panel = { querySelector: selector => selector === '.frost-input' ? input : box };
  browser.controller = controller;
  vm.runInContext('setupTalkTextInput(panel, controller)', browser);

  async function send(text, language, holding, answer) {
    const start = incoming.length;
    const completedBefore = completed.length;
    input.value = text;
    const sending = box.button.click();
    await new Promise(resolve => setImmediate(resolve));
    if (ConnectedWebSocket.last.readyState === 0) ConnectedWebSocket.last.open();
    await sending;
    for (let attempt = 0; attempt < 30 && completed.length === completedBefore; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(completed.length, completedBefore + 1);
    assert.equal(outgoing.filter(frame => frame.type === 'input_text').at(-1).language, language);
    assert(incoming.slice(start).some(frame => frame.type === 'response.text.delta' && frame.delta === holding));
    assert.equal(completed.at(-1), answer);
    assert.equal(adapterInstructions.at(-1), responseLanguageInstruction(language));
  }
  await send('Could you explain this?', 'en', "I'm working on it. ", 'The answer is ready.');
  await send('Kun je dit uitleggen?', 'nl', 'Ik ben ermee bezig. ', 'Het antwoord is klaar.');
  ConnectedWebSocket.last.close();
  await send('Okay.', 'nl', 'Ik ben ermee bezig. ', 'Het antwoord is klaar.');
  await send('Can you explain this?', 'en', "I'm working on it. ", 'The answer is ready.');
  controller._handleRealtimeEvent(JSON.stringify({
    type: 'conversation.item.input_audio_transcription.completed',
    transcript: 'Kun je dit uitleggen?',
  }));
  await send('Okay.', 'nl', 'Ik ben ermee bezig. ', 'Het antwoord is klaar.');
  assert.deepEqual(errors, ['⚠'], 'only the deliberate reconnect reports a connection closure');
  ConnectedWebSocket.last.server.close();
}

async function main() {
  await testTalkTiming();
  await testVoiceControllerReconnect();
  assert.strictEqual(parseTranscript('{"text":" hello  world "}'), 'hello  world');
  assert.strictEqual(parseTranscript('plain text'), 'plain text');
  assert.strictEqual(parseTranscript('{broken'), '');

  const source = new Int16Array(240);
  source[0] = 32767;
  const resampled = resamplePcm16(source);
  assert.strictEqual(resampled.length, 320);
  const interpolated = resamplePcm16(new Int16Array([0, 1600, 3200, 4800]), 22050, 24000);
  assert.deepStrictEqual(
    [0, 2, 4, 6].map(offset => interpolated.readInt16LE(offset)),
    [0, 1470, 2940, 4410],
    '22050 Hz samples are interpolated rather than relabeled'
  );

  const textClient = new FakeSocket();
  textClient.readyState = 1;
  const textRequests = [];
  const textTimings = [];
  let textSyntheses = 0;
  const textSession = createOpenclawRealtimeSession({
    clientWs: textClient,
    createWhisperSocket() { return new FakeSocket(); },
    runAgentTurn(request) {
      textRequests.push(request);
      if (request.messages[0].content === 'Okay.') throw new Error('private upstream failure');
      return Promise.resolve({ ok: true, text: 'Text Talk answer.', taskId: '00000000-0000-4000-8000-000000000123' });
    },
    synthesize() {
      textSyntheses++;
      throw new Error('Text Talk must not synthesize audio');
    },
    logTiming: row => textTimings.push(row),
    logger: { warn() {}, error() {} },
  });
  textSession.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  textSession.handleMessage(JSON.stringify({
    type: 'conversation.item.create',
    item: {
      role: 'user',
      content: [{ type: 'input_text', text: 'Are the lights on in my office?' }],
    },
  }));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  textSession.handleMessage(JSON.stringify({
    type: 'conversation.item.create',
    item: {
      role: 'user',
      content: [{ type: 'input_text', text: 'What time is it?' }],
    },
  }));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  for (const text of ['Is het licht aan in mijn kantoor?', 'Okay.']) {
    textSession.handleMessage(JSON.stringify({
      type: 'conversation.item.create',
      item: { role: 'user', content: [{ type: 'input_text', text }] },
    }));
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(textRequests.length, 4);
  assert.equal(textRequests[0].messages[0].content, 'Are the lights on in my office?');
  assert.equal(textRequests[1].messages[0].content, 'What time is it?');
  assert.equal(textRequests[0].sessionId, textRequests[1].sessionId);
  assert.equal(textSyntheses, 0);
  assert.equal(textTimings.filter(row => row.event === 'talk_response_done_enqueued'
    && row.status === 'enqueued').length, 3);
  assert.equal(textTimings.filter(row => row.event === 'talk_turn_failed').length, 1);
  assert.equal(new Set(textTimings.map(row => row.turn)).size, 4,
    'each Talk input gets a separate opaque timing turn');
  const textFrames = textClient.sent.map(value => JSON.parse(value));
  assert(textFrames.some(frame => frame.type === 'conversation.item.input_text.completed'));
  assert(textFrames.some(frame => frame.type === 'response.text.done'
    && frame.text === 'Text Talk answer.'
    && frame.taskId === '00000000-0000-4000-8000-000000000123'));
  assert.equal(textFrames.filter(frame => frame.type === 'response.text.delta'
    && frame.delta === 'Ik ben ermee bezig. ').length, 2,
  'an uncertain turn inherits the preceding owner turn language');
  assert.equal(textFrames.find(frame => frame.type === 'error').error.message,
    'Ik kon deze beurt niet afronden. Probeer het opnieuw.');
  assert.equal(textFrames.some(frame => typeof frame.type === 'string'
    && frame.type.startsWith('response.audio')), false);

  const timedOutClient = new FakeSocket();
  timedOutClient.readyState = 1;
  const timedOutSession = createOpenclawRealtimeSession({
    clientWs: timedOutClient,
    createWhisperSocket() { return new FakeSocket(); },
    runAgentTurn: async () => ({ ok: false, reason: 'tool_timeout' }),
    synthesize() { throw new Error('Text Talk must not synthesize audio'); },
    logger: { warn() {}, error() {} },
  });
  timedOutSession.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  for (const text of ['Check the lights in my office.', 'Controleer het licht in mijn kantoor.']) {
    timedOutSession.handleMessage(JSON.stringify({ type: 'input_text', text }));
    await new Promise(resolve => setImmediate(resolve));
  }
  const timeoutErrors = timedOutClient.sent.map(value => JSON.parse(value))
    .filter(frame => frame.type === 'error').map(frame => frame.error.message);
  assert.deepStrictEqual(timeoutErrors, [
    'The tool did not respond in time.', 'Het hulpmiddel heeft niet op tijd geantwoord.',
  ]);
  timedOutSession.close();

  const durableClient = new FakeSocket();
  durableClient.readyState = 1;
  let durableTaskCreates = 0;
  let durableTaskReads = 0;
  let resolveDurable;
  const durableTask = {
    id: '00000000-0000-4000-8000-000000000777',
    status: 'running',
    resultSummary: null,
  };
  const durableSession = createOpenclawRealtimeSession({
    clientWs: durableClient,
    createWhisperSocket() { return new FakeSocket(); },
    runAgentTurn(request) {
      if (request.taskId) {
        durableTaskReads++;
        return Promise.resolve(durableTask.status === 'completed'
          ? { ok: true, text: durableTask.resultSummary, taskId: durableTask.id }
          : { ok: false, reason: 'talk_task_running', taskId: durableTask.id });
      }
      if (!request.textOnly) throw new Error('Durable reconnect fixture requires textOnly');
      durableTaskCreates++;
      const backgroundContinuation = new Promise(resolve => { resolveDurable = resolve; });
      return Promise.resolve({
        ok: true,
        text: 'I am continuing this in the same original task.',
        taskId: durableTask.id,
        backgroundContinuation,
      });
    },
    synthesize() { throw new Error('Durable text Talk must not synthesize audio'); },
    logger: { warn() {}, error() {} },
  });
  durableSession.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  durableSession.handleMessage(JSON.stringify({
    type: 'conversation.item.create',
    item: {
      role: 'user',
      content: [{ type: 'input_text', text: 'Finish this durable text turn.' }],
    },
  }));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  const admittedFrame = durableClient.sent.map(value => JSON.parse(value))
    .find(frame => frame.type === 'response.text.done' && frame.taskId);
  assert(admittedFrame, 'taskId is delivered after admission and before terminal completion');
  assert.equal(admittedFrame.taskId, durableTask.id);
  durableSession.close();

  durableTask.status = 'completed';
  durableTask.resultSummary = 'Durable terminal result after reconnect.';
  resolveDurable({
    ok: true,
    text: durableTask.resultSummary,
    taskId: durableTask.id,
  });
  await new Promise(resolve => setImmediate(resolve));

  const reconnectClient = new FakeSocket();
  reconnectClient.readyState = 1;
  const reconnectSession = createOpenclawRealtimeSession({
    clientWs: reconnectClient,
    createWhisperSocket() { return new FakeSocket(); },
    runAgentTurn(request) {
      if (request.taskId !== durableTask.id) throw new Error('Reconnect changed task identity');
      durableTaskReads++;
      return Promise.resolve({
        ok: true,
        text: durableTask.resultSummary,
        taskId: durableTask.id,
      });
    },
    synthesize() { throw new Error('Reconnect text Talk must not synthesize audio'); },
    logger: { warn() {}, error() {} },
  });
  reconnectSession.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  await reconnectSession.recoverTextTask(durableTask.id);
  const reconnectFrames = reconnectClient.sent.map(value => JSON.parse(value));
  assert(reconnectFrames.some(frame => frame.type === 'response.text.done'
    && frame.text === 'Durable terminal result after reconnect.'
    && frame.taskId === durableTask.id));
  assert.equal(durableTaskCreates, 1, 'disconnect/reconnect does not create a second task');
  assert(durableTaskReads >= 1, 'reconnect polls the same task ID');
  assert.equal(reconnectFrames.some(frame => typeof frame.type === 'string'
    && frame.type.startsWith('response.audio')), false);

  const failedClient = new FakeSocket();
  failedClient.readyState = 1;
  const failedSession = createOpenclawRealtimeSession({
    clientWs: failedClient,
    createWhisperSocket: () => new FakeSocket(),
    runAgentTurn: async request => ({ ok: false, taskId: request.taskId, reason: 'talk_task_failed' }),
    synthesize: () => { throw new Error('Failure must not synthesize audio'); },
    logger: { warn() {}, error() {} },
  });
  failedSession.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  await failedSession.recoverTextTask(durableTask.id);
  const failedFrames = failedClient.sent.map(value => JSON.parse(value));
  assert(failedFrames.some(frame => frame.type === 'error'
    && frame.error.code === 'text_task_recovery_failed'));
  assert(!failedFrames.some(frame => frame.status === 'running'), 'failed tasks are not reported as running');

  const recoveredClient = new FakeSocket();
  recoveredClient.readyState = 1;
  let recoveredTaskReads = 0;
  const recoveredSession = createOpenclawRealtimeSession({
    clientWs: recoveredClient,
    createWhisperSocket() { return new FakeSocket(); },
    runAgentTurn(request) {
      if (request.taskId) {
        recoveredTaskReads++;
        return Promise.resolve({
          ok: true,
          text: 'Recovered terminal text.',
          taskId: request.taskId,
        });
      }
      throw new Error('recovery must use the exact task ID');
    },
    synthesize() { throw new Error('Recovered text must not synthesize audio'); },
    logger: { warn() {}, error() {} },
  });
  recoveredSession.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  await recoveredSession.recoverTextTask('00000000-0000-4000-8000-000000000777');
  assert.equal(recoveredTaskReads, 1);
  const recoveredFrames = recoveredClient.sent.map(value => JSON.parse(value));
  assert(recoveredFrames.some(frame => frame.type === 'response.text.done'
    && frame.text === 'Recovered terminal text.'
    && frame.taskId === '00000000-0000-4000-8000-000000000777'));
  assert.equal(recoveredFrames.some(frame => typeof frame.type === 'string'
    && frame.type.startsWith('response.audio')), false);

  const disconnectClient = new FakeSocket();
  disconnectClient.readyState = 1;
  let disconnectRequests = 0;
  let admitDisconnect;
  const disconnectAdmission = new Promise(resolve => { admitDisconnect = resolve; });
  const disconnectSession = createOpenclawRealtimeSession({
    clientWs: disconnectClient,
    createWhisperSocket() { return new FakeSocket(); },
    runAgentTurn(request) {
      disconnectRequests++;
      return disconnectAdmission.then(() => ({
        ok: true, text: 'Uncertain final result.', taskId: '00000000-0000-4000-8000-000000000777',
      }));
    },
    synthesize() { throw new Error('Text Talk must not synthesize audio'); },
    logger: { warn() {}, error() {} },
  });
  disconnectSession.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  disconnectSession.handleMessage(JSON.stringify({
    type: 'conversation.item.create',
    item: { role: 'user', content: [{ type: 'input_text', text: 'Long background text turn' }] },
  }));
  await new Promise(resolve => setImmediate(resolve));
  disconnectSession.close();
  admitDisconnect();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(disconnectRequests, 1, 'disconnect before admission acknowledgement does not replay the turn');
  assert(disconnectClient.sent.map(value => JSON.parse(value))
    .every(frame => !frame.taskId), 'no taskId is claimed before admission is observable');

  const audioIdentity = { conversationId: crypto.randomUUID(), turnId: crypto.randomUUID() };
  const audioClient = new FakeSocket();
  audioClient.readyState = 1;
  const audioWhisper = new FakeSocket();
  let audioAdmissions = 0, audioReads = 0, audioSyntheses = 0, disconnectCancels = 0, releaseAudioAdmission;
  const audioAdmission = new Promise(resolve => { releaseAudioAdmission = resolve; });
  const audioTaskId = crypto.randomUUID();
  const audioRunner = async request => {
    assert.deepEqual(request.talkRecovery, audioIdentity);
    if (request.recoveringTextTask) {
      audioReads++;
      return { ok: true, taskId: audioTaskId, text: 'Recovered spoken-turn answer.' };
    }
    audioAdmissions++;
    assert.equal(request.textOnly, true, 'identified audio uses the durable task path');
    assert.equal(request.messages[0].content, 'A spoken request');
    await audioAdmission;
    request.onTaskAdmitted(audioTaskId);
    return { ok: true, taskId: audioTaskId, text: 'Pending' };
  };
  const audioTurn = createOpenclawRealtimeSession({ clientWs: audioClient,
    createWhisperSocket: () => audioWhisper, runAgentTurn: audioRunner,
    cancelAgentTurn: async () => { disconnectCancels++; return { ok: true }; },
    synthesize: async () => { audioSyntheses++; return wav24k([1, 2]); },
    logger: { warn() {}, error() {} },
  });
  audioTurn.handleMessage(JSON.stringify({ type: 'session.update' }));
  audioWhisper.open();
  audioWhisper.emit('message', Buffer.from('{"text":"A spoken request","language":"en"}'));
  audioTurn.handleMessage(JSON.stringify({ type: 'input_audio_buffer.commit', talkRecovery: audioIdentity }));
  await new Promise(resolve => setImmediate(resolve));
  audioTurn.close();
  releaseAudioAdmission();
  await new Promise(resolve => setImmediate(resolve));
  const audioReconnected = new FakeSocket();
  audioReconnected.readyState = 1;
  const audioRecovery = createOpenclawRealtimeSession({ clientWs: audioReconnected,
    createWhisperSocket: () => new FakeSocket(), runAgentTurn: audioRunner,
    synthesize: async () => { audioSyntheses++; throw new Error('Recovery must not replay speech'); },
    logger: { warn() {}, error() {} },
  });
  audioRecovery.handleMessage(JSON.stringify({ type: 'session.update' }));
  await audioRecovery.recoverTextTask(undefined, audioIdentity);
  const audioRecoveryFrames = audioReconnected.sent.map(value => JSON.parse(value));
  assert(audioRecoveryFrames.some(frame => frame.type === 'response.text.done'
    && frame.text === 'Recovered spoken-turn answer.' && frame.taskId === audioTaskId));
  assert(audioRecoveryFrames.some(frame => frame.type === 'response.done'
    && frame.talkRecovery.turnId === audioIdentity.turnId));
  assert.equal(audioAdmissions, 1, 'recovery does not resubmit a spoken turn');
  assert.equal(audioReads, 1);
  assert.equal(audioSyntheses, 0, 'a lost or reconnected response never replays audio');
  assert.equal(disconnectCancels, 0, 'disconnect detaches the observer without cancelling the task');
  audioRecovery.close();
  const completedAudioClient = new FakeSocket();
  completedAudioClient.readyState = 1;
  const completedAudioWhisper = new FakeSocket();
  const completedAudio = createOpenclawRealtimeSession({ clientWs: completedAudioClient,
    createWhisperSocket: () => completedAudioWhisper,
    runAgentTurn: async () => ({ ok: true, text: 'Working.', taskId: audioTaskId,
      backgroundContinuation: Promise.resolve({ ok: true, text: 'Final answer.', taskId: audioTaskId }) }),
    synthesize: async () => wav24k([1, 2]), logger: { warn() {}, error() {} },
  });
  completedAudio.handleMessage(JSON.stringify({ type: 'session.update' }));
  completedAudioWhisper.open();
  completedAudioWhisper.emit('message', Buffer.from('{"text":"A spoken request","language":"en"}'));
  await completedAudio.commitTurn(audioIdentity);
  const completedAudioFrames = completedAudioClient.sent.map(value => JSON.parse(value));
  assert(completedAudioFrames.some(frame => frame.type === 'response.audio_transcript.delta'
    && frame.replace === true && frame.delta === 'Final answer.'));
  assert(completedAudioFrames.some(frame => frame.type === 'response.text.done'
    && frame.status === 'completed' && frame.taskId === audioTaskId));
  assert(completedAudioFrames.some(frame => frame.type === 'response.done'
    && frame.talkRecovery.turnId === audioIdentity.turnId));
  completedAudio.close();
  const cancelledClient = new FakeSocket();
  cancelledClient.readyState = 1;
  const cancelWhisper = new FakeSocket();
  let admitCancelled, cancellations = 0;
  const cancelledSession = createOpenclawRealtimeSession({ clientWs: cancelledClient,
    createWhisperSocket: () => cancelWhisper,
    runAgentTurn: request => {
      admitCancelled = request.onTaskAdmitted;
      return new Promise(() => {});
    },
    cancelAgentTurn: async (id, identity) => {
      assert.equal(id, audioTaskId);
      assert.deepEqual(identity, audioIdentity);
      cancellations++;
      return { ok: true };
    },
    synthesize: () => { throw new Error('Cancelled response cannot play audio'); },
    logger: { warn() {}, error() {} },
  });
  cancelledSession.handleMessage(JSON.stringify({ type: 'session.update' }));
  cancelWhisper.open();
  cancelWhisper.emit('message', Buffer.from('{"text":"A spoken request","language":"en"}'));
  cancelledSession.handleMessage(JSON.stringify({ type: 'input_audio_buffer.commit', talkRecovery: audioIdentity }));
  cancelledSession.handleMessage(JSON.stringify({ type: 'response.cancel' }));
  assert.equal(cancellations, 0, 'an unadmitted task cannot yet be cancelled');
  admitCancelled(audioTaskId);
  admitCancelled(audioTaskId);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cancellations, 1, 'explicit cancellation is sent once after exact admission');
  cancelledSession.close();

  const wav = wav24k([1, -2, 3]);
  const extracted = extractPcm16Wav(wav);
  assert.strictEqual(extracted.sampleRate, 24000);
  assert.deepStrictEqual([...new Int16Array(
    extracted.pcm.buffer,
    extracted.pcm.byteOffset,
    extracted.pcm.length / 2
  )], [1, -2, 3]);
  assert.throws(() => extractPcm16Wav(Buffer.from('not wav')), /invalid WAV/);
  assert.throws(() => extractPcm16Wav(wav24k([1], 0)), /sample rate/);
  assert.throws(() => extractPcm16Wav(wav24k([1], 96001)), /sample rate/);
  const incomplete = wav24k([1]);
  incomplete.writeUInt32LE(1, 40);
  assert.throws(() => extractPcm16Wav(incomplete), /incomplete PCM16/);

  const client = new FakeSocket();
  client.readyState = 1;
  const whisperSockets = [];
  let agentRequest;
  const session = createOpenclawRealtimeSession({
    clientWs: client,
    createWhisperSocket() {
      const socket = new FakeSocket();
      whisperSockets.push(socket);
      return socket;
    },
    async runAgentTurn(request) {
      agentRequest = request;
      return { ok: true, text: 'Certainly, Sir.', responseLanguage: 'en' };
    },
    async synthesize() {
      return wav24k(new Array(22050).fill(1000), 22050);
    },
    logger: { warn() {}, error() {} },
    agentId: 'main',
    sessionId: 'browser-talk-test',
  });

  session.handleMessage(JSON.stringify({
    type: 'session.update',
    session: { agentId: 'forge', model: 'client-selected-model' },
  }));
  assert.strictEqual(whisperSockets.length, 1);
  whisperSockets[0].open();
  whisperSockets[0].emit('message', Buffer.from('{"text":"Turn on the lights","language":"English"}'));
  await session.commitTurn();

  assert.strictEqual(agentRequest.agentId, 'main');
  assert.strictEqual(agentRequest.sessionId, 'browser-talk-test');
  assert.strictEqual(agentRequest.model, undefined, 'client session fields cannot select the model');
  assert.strictEqual(agentRequest.messages[0].content, 'Turn on the lights');
  assert.strictEqual(agentRequest.inputLanguage, 'en');
  const events = client.sent.map((value) => JSON.parse(value));
  assert(events.some((event) => event.type === 'session.created'));
  assert(events.some((event) => (
    event.type === 'conversation.item.input_audio_transcription.completed'
    && event.transcript === 'Turn on the lights'
  )));
  assert(events.some((event) => event.type === 'response.audio.delta'));
  const audioOutput = Buffer.from(events.find(event => event.type === 'response.audio.delta').delta, 'base64');
  assert.strictEqual(audioOutput.length, 48000, 'one second at 22050 Hz becomes one second at 24000 Hz');

  const unknownLanguageClient = new FakeSocket();
  unknownLanguageClient.readyState = 1;
  const unknownLanguageWhisper = new FakeSocket();
  const unknownLanguageSession = createOpenclawRealtimeSession({
    clientWs: unknownLanguageClient,
    createWhisperSocket: () => unknownLanguageWhisper,
    async runAgentTurn() {
      return { ok: true, text: 'The status is available.', responseLanguage: null };
    },
    async synthesize() {
      throw new Error('must not synthesize without a verified language');
    },
    logger: { warn() {}, error() {} },
  });
  unknownLanguageSession.handleMessage(JSON.stringify({ type: 'session.update', session: { agentId: 'main' } }));
  unknownLanguageWhisper.open();
  unknownLanguageWhisper.emit('message', Buffer.from('ambiguous turn'));
  await unknownLanguageSession.commitTurn();
  const unknownLanguageEvents = unknownLanguageClient.sent.map(value => JSON.parse(value));
  assert(unknownLanguageEvents.some(event => (
    event.type === 'response.audio_transcript.delta' && event.delta === 'The status is available.'
  )));
  assert(unknownLanguageEvents.some(event => event.type === 'response.audio.done'),
    JSON.stringify(unknownLanguageEvents));
  assert(!unknownLanguageEvents.some(event => event.type === 'response.audio.delta'),
    'unknown response language is not silently synthesized with a default language');

  const failedTalkClient = new FakeSocket();
  failedTalkClient.readyState = 1;
  const failedTalkWhisper = new FakeSocket();
  const failedTalk = createOpenclawRealtimeSession({
    clientWs: failedTalkClient,
    createWhisperSocket: () => failedTalkWhisper,
    async runAgentTurn() {
      throw new Error('internal English error must not reach the Dutch user');
    },
    async synthesize() {
      throw new Error('not reached');
    },
    logger: { warn() {}, error() {} },
  });
  failedTalk.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  failedTalkWhisper.open();
  failedTalkWhisper.emit('message', Buffer.from('{"text":"Is het licht aan?","language":"Dutch"}'));
  await failedTalk.commitTurn();
  const failedTalkError = failedTalkClient.sent.map(value => JSON.parse(value))
    .find(event => event.type === 'error');
  assert.equal(failedTalkError.error.message, 'Ik kon deze beurt niet afronden. Probeer het opnieuw.');

  const resolvedErrorClient = new FakeSocket();
  resolvedErrorClient.readyState = 1;
  const resolvedErrorWhisper = new FakeSocket();
  const resolvedError = createOpenclawRealtimeSession({
    clientWs: resolvedErrorClient,
    createWhisperSocket: () => resolvedErrorWhisper,
    async runAgentTurn() { return { ok: false, responseLanguage: 'nl' }; },
    async synthesize() { throw new Error('not reached'); },
    logger: { warn() {}, error() {} },
  });
  resolvedError.handleMessage(JSON.stringify({ type: 'session.update' }));
  resolvedErrorWhisper.open();
  resolvedErrorWhisper.emit('message', Buffer.from('ambiguous'));
  await resolvedError.commitTurn();
  const resolvedErrorFrame = resolvedErrorClient.sent.map(value => JSON.parse(value))
    .find(event => event.type === 'error');
  assert.equal(resolvedErrorFrame.error.message, 'Ik kon deze beurt niet afronden. Probeer het opnieuw.');

  for (let offset = 0; offset < audioOutput.length; offset += 2) {
    assert.strictEqual(audioOutput.readInt16LE(offset), 1000, 'resampling preserves PCM sample amplitude');
  }
  assert(events.some((event) => event.type === 'response.done'));
  assert(!events.some((event) => event.type === 'error'), 'successful audio completion emits no error');
  assert.strictEqual(whisperSockets.length, 2);
  session.close();

  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  assert.match(server, /turn\.textOnly[\s\S]*nativeConversations\.create[\s\S]*agentFabricService\.createTask[\s\S]*readTask/);
  assert.match(server, /readTask\(taskId, talkOwner\)[\s\S]*terminal\.status/);
  assert.match(server, /req\.session\?\.(?:username)[\s\S]*talkOwner/);
  const realtimeStart = server.indexOf('function openOpenclawRealtime(');
  const realtimeEnd = server.indexOf('\n  server.listen(', realtimeStart);
  assert.ok(realtimeStart >= 0 && realtimeEnd > realtimeStart, 'actual OpenClaw realtime route extracted');
  const realtimeRoute = server.slice(realtimeStart, realtimeEnd);
  async function routeCase(snapshot, expectedAgent) {
    const clientWs = new FakeSocket();
    clientWs.readyState = 1;
    const counts = new Map([['fixture', 1]]);
    let callback;
    let options;
    let requestOptions;
    let stopped = 0;
    let submitted;
    let responseText = 'answer';
    let textTask;
    let textTaskReads = 0;
    let textTaskReadOwner;
    let adapterMode = false;
    let adapterResult;
    const adapterInstructions = [];
    let taskCreations = 0;
    let conversationCreations = 0;
    let taskCancels = 0;
    const householdCalls = [];
    const delivered = [];
    const routeTimings = [];
    const talkTimings = [];
    const turnBindings = require('../lib/frostBrowserTurnBindings').createFrostBrowserTurnBindings();
    const { sessionKeyFor } = require('../lib/openclawAgent');
    let browserSession;
    let resolveSnapshot;
    const snapshotPromise = new Promise(resolve => { resolveSnapshot = resolve; });
    let activeSnapshot = snapshotPromise;
    const context = {
      wss: { handleUpgrade: (_req, _socket, _head, fn) => { callback = fn(clientWs); } },
      wsConnectionCounts: counts,
      readJSON: () => ({ integrations: { openclawEnabled: true } }),
      process: { env: { OPENCLAW_BROWSER_TALK_ENABLED: 'true' } },
      getSttBase: () => 'http://stt.invalid', getCoquiTtsUrl: () => 'http://tts.invalid',
      transcriptionLanguage: () => undefined, allowedTranscriptionLanguages: () => [],
      wsSttRateCheck: () => true, logger: { warn() {}, error() {} },
      loadTalkAgent, connectGateway: async value => {
        requestOptions = value;
        return { request: async method => { assert.equal(method, 'config.get'); return activeSnapshot; },
          stop: async () => { stopped++; } };
      },
      getGatewayEnv: () => ({}), DATA_DIR: 'test', pkg: { version: 'test' }, crypto, Buffer,
      sessionKeyFor,
      captureBrowserTurn: (request, native) => {
        browserSession = structuredClone(request.session);
        const binding = turnBindings.bind({ request, ...native });
        assert.equal(binding.ok, true);
        return binding.release;
      },
      performance,
      console: { log: (prefix, payload) => {
        if (prefix === '[Frost] latency') routeTimings.push(JSON.parse(payload));
      } },
      WebSocket: Object.assign(function FakeWebSocket() {}, { OPEN: 1 }),
      greetingTemplate: () => null,
      resolveResponseLanguage,
      responseLanguageFailure: require('../lib/responseLanguage').responseLanguageFailure,
      responseLanguageInstruction,
      responseLanguageUnavailable: require('../lib/responseLanguage').responseLanguageUnavailable,
      handoverHoldingAnswer: require('../lib/responseLanguage').handoverHoldingAnswer,
      TRUSTED_TURN_LANGUAGE: require('../lib/nativeAgentMode').TRUSTED_TURN_LANGUAGE,
      validateResponseLanguage: require('../lib/responseLanguage').validateResponseLanguage,
      classifyTurn: require('../lib/turnRouter').classifyTurn,
      parseIntent: require('../lib/householdFastPath').parseIntent,
      householdFastPath: require('../lib/householdFastPath').createHouseholdFastPath({
        resolveMcp: () => ({ servers: [{ id: 'ha', url: 'http://example.invalid', enabled: true }] }),
        listTools: async () => ({ ok: true, routes: { ha_search: 'fixture', ha_get_state: 'fixture',
          ha_call_service: 'fixture' } }),
        callTool: async (_route, name, args) => {
          householdCalls.push(name);
          if (name === 'ha_search') return { ok: true, text: JSON.stringify({
            results: [{ entity_id: 'light.office', friendly_name: 'Office Light' }],
          }) };
          if (name === 'ha_get_state') return { ok: true, text: JSON.stringify({
            data: { entity_id: args.entity_id, state: 'on' },
          }) };
          throw new Error('Unexpected household write');
        },
      }),
      handleFastPath: require('../lib/turnRouter').createFastPathHandler({
        calendarFastPath: async () => ({ text: 'Calendar fixture' }),
        weatherFastPath: async () => ({ text: 'Weather fixture' }),
        readOnlyFastPath: async (route, _text, { language }) => {
          if (route.reason === 'household-state') {
            householdCalls.push('state-get');
            return { text: language === 'nl' ? 'Office Light staat aan.' : 'Office Light is on.' };
          }
          return { text: route.reason === 'weather' ? 'Weather fixture' : 'Calendar fixture' };
        },
        clockFastPath: require('../lib/frostClock').createClockFastPath({
          settings: () => ({ siteTimeZone: 'Europe/Amsterdam', siteTimeFormat: '24' }),
          now: () => new Date('2026-09-30T22:00:00Z'),
        }),
      }),
      runOpenclawConversation: async value => {
        assert.equal(turnBindings.confirm({ runId: value.reservedRunId, agentId: value.agentId,
          sessionKey: sessionKeyFor(value.sessionId, value.agentId), sessionId: 'native-session',
          lifecycleRevision: 'native-generation' }), true);
        const associated = await turnBindings.resolve({
          origin: { root: { runId: value.reservedRunId, agentId: value.agentId,
            sessionKey: sessionKeyFor(value.sessionId, value.agentId), sessionId: 'native-session',
            lifecycleRevision: 'native-generation' },
          toolCallId: 'fixture-call' },
          client: { query: async () => ({ rows: [{ sess: browserSession }] }) },
          verifyOwnerAccount: async (_client, input) => {
            assert.equal(input.sessionId, 'persisted-browser-session');
            return { id: input.session.userId, username: input.session.username, credentialVersion: 1 };
          },
        });
        assert.equal(associated.principal.username, 'fixture-owner');
        submitted = value;
        return { ok: true, text: responseText };
      },
      ...require('../lib/talkTurnIdentity'),
      nativeConversations: {
        get: async (owner, id) => ({ id, agentId: 'frost', experience: 'chat', owner }),
        create: async (owner, input) => { conversationCreations++; return ({
          conversationId: '00000000-0000-4000-8000-000000000321',
          owner,
          agentId: input.agentId,
        }); },
      },
      agentFabricRepository: {
        getTaskByCorrelation: async (owner, turnId) => textTask?.owner === owner && textTask.input.turnId === turnId
          ? { id: '00000000-0000-4000-8000-000000000654', owner, correlation_id: turnId,
            runtime_id: 'openclaw', agent_id: 'frost', repository_context: { nativeAgent: {
              origin: 'openclaw-native-v1', executionMode: 'background', envelope: { experience: 'chat' },
              conversationId: textTask.input.conversationId,
              talkRecovery: textTask.input.talkRecovery,
            } } } : null,
      },
      agentFabricService: {
        cancelTask: async (id, owner) => {
          taskCancels++;
          assert.equal(id, '00000000-0000-4000-8000-000000000654');
          assert.equal(owner, 'fixture-owner');
          return { ok: true };
        },
        createTask: async (input, owner) => {
          taskCreations++;
          textTask = { input, owner };
          if (adapterMode) {
            const { createOpenClawRuntimeAdapter } = require('../lib/agentRuntimeAdapters');
            adapterResult = await createOpenClawRuntimeAdapter({
              nativeAgentAdmission: async () => ({ ok: true }),
              runConversation: async request => {
                adapterInstructions.push(request.messages[0].content);
                return { ok: true, text: input[context.TRUSTED_TURN_LANGUAGE] === 'nl'
                  ? 'Het antwoord is klaar.' : 'The answer is ready.' };
              },
            }).startNativeTurn({
              objective: input.objective,
              repository_context: { nativeAgent: {
                origin: 'openclaw-native-v1', binding: 'native-session-v1', agentId: 'frost',
                sessionSeed: 'language-fixture', sessionKey: 'agent:frost:language-fixture',
                sessionId: 'language-session', runId: crypto.randomUUID(),
                envelope: { experience: 'chat' }, executionMode: 'background',
                responseLanguage: input[context.TRUSTED_TURN_LANGUAGE],
              } },
            });
          }
          return { ok: true, task: { id: '00000000-0000-4000-8000-000000000654' } };
        },
        readTask: async (taskId, owner) => {
          textTaskReads++;
          textTaskReadOwner = owner;
          return {
            id: taskId,
            owner,
            status: 'completed',
            result_summary: adapterMode ? adapterResult.text : textTask?.input[context.TRUSTED_TURN_LANGUAGE] === 'nl'
              ? 'Het antwoord is klaar.' : 'Durable text Talk answer.',
            repository_context: { nativeAgent: {
              responseLanguage: textTask?.input[context.TRUSTED_TURN_LANGUAGE],
            } },
          };
        },
      },
      createOpenclawRealtimeSession: value => {
        options = value;
        return { handleMessage: data => delivered.push(data), close() {} };
      },
    };
    vm.runInNewContext(realtimeRoute, context);
    context.openOpenclawRealtime({ sessionID: 'persisted-browser-session', session: {
      authenticated: true, username: 'fixture-owner', userId: 'admin:fixture', createdAt: Date.now(),
    } }, {}, {},
      new URL('http://fixture.invalid/?agentId=forge&model=invalid'), 'fixture');
    const message = Buffer.from('{"type":"session.update","session":{"agentId":"forge","model":"invalid"}}');
    clientWs.emit('message', message);
    assert.equal(options, undefined, 'frames wait for native configuration');
    resolveSnapshot(snapshot);
    await callback;
    if (!expectedAgent) {
      assert.equal(options, undefined, 'unverified or unsupported configuration rejects the socket');
      assert.equal(clientWs.readyState, 3);
      assert.equal(counts.get('fixture'), 0);
      return;
    }
    assert.equal(options.agentId, expectedAgent, 'session uses configured native Talk agent');
    assert.deepEqual(delivered, [message], 'setup preserves the initial client frame');
    await options.runAgentTurn({ agentId: 'forge', messages: [{ role: 'user', content: 'A request' }] });
    assert.equal(submitted.agentId, expectedAgent, 'native turn uses the same server-selected agent');
    assert.equal(submitted.model, undefined);
    assert.equal(submitted.messages[0].content, responseLanguageInstruction(null),
      'Talk uses a neutral system instruction when the turn has no language evidence');
    if (expectedAgent === 'frost') {
      const textAnswer = await options.runAgentTurn({
        textOnly: true,
        inputLanguage: 'en',
        messages: [{ role: 'user', content: 'Explain this in text only' }],
        signal: new AbortController().signal,
      });
      assert.equal(textAnswer.ok, true);
      assert.equal(textAnswer.taskId, '00000000-0000-4000-8000-000000000654');
      assert.equal(textAnswer.text, "I'm working on it. ");
      const textFinal = await textAnswer.backgroundContinuation;
      assert.equal(textFinal.ok, true);
      assert.equal(textFinal.text, 'Durable text Talk answer.');
      assert.equal(textTask.owner, 'fixture-owner');
      assert.equal(textTask.input.mode, 'native-task');
      assert.equal(textTask.input.objective, 'Explain this in text only');
      assert.equal(textTask.input[context.TRUSTED_TURN_LANGUAGE], 'en');
      assert(textTaskReads >= 1, 'text task reads the direct task status, not an {ok,task} wrapper');
      const recovered = await options.runAgentTurn({
        textOnly: true, taskId: textAnswer.taskId, messages: [],
        signal: new AbortController().signal,
      });
      assert.equal(recovered.text, 'Durable text Talk answer.');
      assert.equal(recovered.taskId, textAnswer.taskId);
      assert.equal(textTaskReadOwner, 'fixture-owner');
      const dutchTask = await options.runAgentTurn({
        textOnly: true, messages: [{ role: 'user', content: 'Kun je dit controleren?' }],
        signal: new AbortController().signal,
      });
      await dutchTask.backgroundContinuation;
      assert.equal(textTask.input[context.TRUSTED_TURN_LANGUAGE], 'nl');
      const fallbackTask = await options.runAgentTurn({
        textOnly: true, messages: [{ role: 'user', content: 'Okay.' }],
        signal: new AbortController().signal,
      });
      await fallbackTask.backgroundContinuation;
      assert.equal(textTask.input.objective, 'Okay.');
      assert.equal(textTask.input[context.TRUSTED_TURN_LANGUAGE], 'nl',
        'ambiguous text tasks inherit the previous owner turn language');
      const recoveredDutch = await options.runAgentTurn({
        textOnly: true, taskId: fallbackTask.taskId, messages: [],
        signal: new AbortController().signal,
      });
      assert.equal(recoveredDutch.responseLanguage, 'nl',
        'recovery uses the persisted task language, not an empty reconnect turn');
      const clock = await options.runAgentTurn({
        textOnly: true, messages: [{ role: 'user', content: 'What time is it?' }],
        signal: new AbortController().signal,
      });
      assert.equal(clock.text, 'It is 00:00 (Europe/Amsterdam).');
      assert.equal(clock.taskId, undefined, 'deterministic text reads do not start a task');
      adapterMode = true;
      await testTalkTextUiLanguage(options.runAgentTurn, adapterInstructions);
      adapterMode = false;
      const identity = { conversationId: crypto.randomUUID(), turnId: crypto.randomUUID(),
        nativeConversationId: crypto.randomUUID() };
      const creationsBeforeTalk = conversationCreations;
      const admitted = await options.runAgentTurn({ textOnly: true, talkRecovery: identity,
        messages: [{ role: 'user', content: 'Explain this task' }], signal: new AbortController().signal });
      await admitted.backgroundContinuation;
      assert.equal(textTask.input.turnId, identity.turnId);
      assert.deepEqual(textTask.input.talkRecovery, identity);
      assert.equal(textTask.input.conversationId, identity.nativeConversationId);
      assert.equal(textTask.input.talkTranscript, 'Explain this task');
      assert.equal(conversationCreations, creationsBeforeTalk, 'Talk uses the selected conversation');
      const originalGet = context.nativeConversations.get;
      context.nativeConversations.get = async (_owner, id) => ({ id, agentId: 'frost', experience: 'agent' });
      const beforeForeignCategory = taskCreations;
      const wrongCategory = await options.runAgentTurn({ textOnly: true,
        talkRecovery: { ...identity, turnId: crypto.randomUUID() },
        messages: [{ role: 'user', content: 'Do not submit' }], signal: new AbortController().signal });
      assert.equal(wrongCategory.ok, false);
      assert.equal(taskCreations, beforeForeignCategory, 'non-Chat native sessions cannot admit Talk');
      context.nativeConversations.get = originalGet;
      const beforeRecovery = { taskCreations, conversationCreations };
      const savedFastPath = context.handleFastPath;
      context.handleFastPath = () => { throw new Error('Recovery must not execute a fast path'); };
      const recoveredByTurn = await options.runAgentTurn({ textOnly: true, recoveringTextTask: true,
        talkRecovery: identity, messages: [], signal: new AbortController().signal });
      context.handleFastPath = savedFastPath;
      assert.equal(recoveredByTurn.taskId, admitted.taskId);
      assert.equal(recoveredByTurn.text, 'Durable text Talk answer.');
      for (const wrong of [
        { ...identity, conversationId: crypto.randomUUID() },
        { ...identity, turnId: crypto.randomUUID() },
        { ...identity, nativeConversationId: crypto.randomUUID() },
      ]) {
        const unavailable = await options.runAgentTurn({ textOnly: true, recoveringTextTask: true,
          talkRecovery: wrong, messages: [], signal: new AbortController().signal });
        assert.equal(unavailable.ok, false);
      }
      const wrongTask = await options.runAgentTurn({ textOnly: true, recoveringTextTask: true,
        taskId: crypto.randomUUID(), talkRecovery: identity, messages: [], signal: new AbortController().signal });
      assert.equal(wrongTask.ok, false);
      assert.equal((await options.cancelAgentTurn(admitted.taskId, identity)).ok, true);
      assert.equal((await options.cancelAgentTurn(crypto.randomUUID(), identity)).ok, false);
      assert.equal((await options.cancelAgentTurn(admitted.taskId,
        { ...identity, conversationId: crypto.randomUUID() })).ok, false);
      assert.equal(taskCancels, 1, 'only the exact owned Talk task can be cancelled');
      assert.deepEqual({ taskCreations, conversationCreations }, beforeRecovery,
        'recovery never creates a conversation or resubmits a task');
    }
    for (const [prompt, expected] of [
      ['What time is it?', 'It is 00:00 (Europe/Amsterdam).'],
      ['Welke datum is het vandaag?', 'Het is donderdag 1 oktober 2026 (Europe/Amsterdam).'],
    ]) {
      submitted = undefined;
      const answer = await options.runAgentTurn({ messages: [{ role: 'user', content: prompt }] });
      assert.equal(answer.text, expected);
      assert.equal(submitted, undefined, 'clock responses do not submit a native turn');
      textTask = undefined;
      const textAnswer = await options.runAgentTurn({
        textOnly: true, messages: [{ role: 'user', content: prompt }],
        signal: new AbortController().signal,
      });
      assert.equal(textAnswer.text, expected);
      assert.equal(textTask, undefined, 'deterministic Talk text does not create a native task');
      assert.equal(submitted, undefined, 'deterministic Talk text does not submit a native turn');
    }
    responseText = 'The lights are on.';
    const english = await options.runAgentTurn({
      messages: [{ role: 'user', content: 'Can you check this?' }],
      inputLanguage: 'en',
    });
    assert.equal(english.text, 'The lights are on.');
    assert.equal(english.responseLanguage, 'en');
    const dutch = await options.runAgentTurn({
      messages: [{ role: 'user', content: 'Kun je dit controleren?' }],
      inputLanguage: 'nl',
    });
    assert.equal(dutch.text, require('../lib/responseLanguage').responseLanguageFailure('nl'));
    assert.equal(dutch.responseLanguageValidation, 'mismatch');
    responseText = 'De lichten zijn aan.';
    const previousTurnFallback = await options.runAgentTurn({
      messages: [{ role: 'user', content: 'Okay.' }],
    });
    assert.equal(previousTurnFallback.text, 'De lichten zijn aan.');
    assert.equal(previousTurnFallback.responseLanguage, 'nl',
      'an uncertain current Talk turn uses the prior owner turn');
    for (const [prompt, expected] of [
      ['Are the lights on in my office', /Office Light is on/],
      ['Is het licht aan in mijn kantoor', /Office Light staat aan/],
    ]) {
      submitted = undefined;
      textTask = undefined;
      const answer = await options.runAgentTurn({
        textOnly: true, messages: [{ role: 'user', content: prompt }],
        signal: new AbortController().signal,
      });
      assert.match(answer.text, expected);
      assert.equal(textTask, undefined, 'home-state Talk reads do not create a native task');
      assert.equal(submitted, undefined, 'home-state Talk reads do not submit a native turn');
    }
    const homeReads = householdCalls.length;
    textTask = undefined;
    const write = await options.runAgentTurn({
      textOnly: true, messages: [{ role: 'user', content: 'Turn the office light off' }],
      signal: new AbortController().signal,
    });
    assert.equal(write.taskId, '00000000-0000-4000-8000-000000000654');
    assert.equal(householdCalls.length, homeReads, 'writes do not enter the read-only fast path');
    assert(!householdCalls.includes('ha_call_service'));
    let calendarReady;
    let weatherReady;
    let calendarCalls = 0;
    let weatherCalls = 0;
    const calendarPending = new Promise(resolve => { calendarReady = resolve; });
    const weatherPending = new Promise(resolve => { weatherReady = resolve; });
    const { createCalendarFastPath } = require('../lib/householdFastPath');
    const { createWeatherFastPath, createWeatherSourceCache } = require('../lib/weather');
    const logger = { warn() {} };
    const weatherCache = createWeatherSourceCache({ sourceKey: () => 'fixture',
      load: () => { weatherCalls++; return weatherPending; }, logger });
    const calendarFixture = createCalendarFastPath({ sourceKey: () => 'fixture',
      lookup: () => { calendarCalls++; return calendarPending; }, logger });
    const weatherFixture = createWeatherFastPath({ loadForecast: (signal, { waitForRefresh, onWaiting }) => waitForRefresh
      ? weatherCache.readWhenReady(signal, onWaiting) : weatherCache.read(), logger });
    context.handleFastPath = require('../lib/turnRouter').createFastPathHandler({
      readOnlyFastPath: (route, text, options) => (route.reason === 'calendar-read'
        ? calendarFixture(text, options) : weatherFixture(text, options)),
    });
    const talkClient = new FakeSocket();
    talkClient.readyState = 1;
    const talkSession = createOpenclawRealtimeSession({
      clientWs: talkClient, sessionId: 'cold-read-fixture', createWhisperSocket: () => new FakeSocket(),
      runAgentTurn: options.runAgentTurn, logger: { warn() {}, error() {} },
      logTiming: row => talkTimings.push(row),
    });
    function assertCalendarTiming(frames, expectedStatus, boundaryKind) {
      const done = frames.find(event => event.type === 'response.done');
      assert.match(done.timingTurnId, /^[0-9a-f-]{36}$/i);
      const events = routeTimings.filter(event => event.turn === done.timingTurnId);
      const calendar = events.find(event => event.event === 'calendar_fast_path');
      assert.equal(calendar.cacheStatus, expectedStatus);
      assert.equal(calendar.category, 'calendar');
      assert.equal(calendar.ingress, 'talk');
      assert(Number.isSafeInteger(calendar.elapsedMs) && calendar.elapsedMs >= 0);
      assert.deepEqual(Object.keys(calendar).sort(), [
        'clock', 'unit', 'appVersion', 'turn', 'event', 'category', 'ingress', 'language',
        'elapsedMs', 'cacheStatus',
      ].sort());
      assert(events.some(event => event.event === 'turn_route_stage'));
      assert(talkTimings.some(event => event.turn === done.timingTurnId
        && event.event === 'talk_response_done_enqueued' && event.status === 'enqueued'
        && event.boundaryKind === boundaryKind));
      assert.doesNotMatch(JSON.stringify(calendar), /calendar tomorrow|agenda|Calendar fixture|PRIVATE/i);
      return done.timingTurnId;
    }
    submitted = undefined;
    const coldCalendar = talkSession.commitTextTurn("What's on my calendar tomorrow?", 'en');
    let frames = talkClient.sent.map(JSON.parse);
    assert(frames.some(event => event.type === 'response.text.delta' && event.delta === "I'm working on it. "),
      'Talk emits holding before the calendar source resolves');
    assert(!frames.some(event => event.type === 'response.text.done'));
    calendarReady({ text: 'Calendar fixture' });
    await coldCalendar;
    frames = talkClient.sent.map(JSON.parse);
    assert(frames.some(event => event.type === 'response.text.done' && /Calendar fixture/.test(event.text)));
    const coldId = assertCalendarTiming(frames, 'miss', 'talk_text_response_done_enqueue');
    talkClient.sent.length = 0;
    await talkSession.commitTextTurn("What's on my calendar tomorrow?", 'en');
    frames = talkClient.sent.map(JSON.parse);
    assert.notEqual(assertCalendarTiming(frames, 'hit', 'talk_text_response_done_enqueue'), coldId);
    talkClient.sent.length = 0;
    await talkSession.commitTextTurn('Wat staat er morgen in mijn agenda?', 'nl');
    frames = talkClient.sent.map(JSON.parse);
    const dutchColdId = assertCalendarTiming(frames, 'miss', 'talk_text_response_done_enqueue');
    assert.equal(routeTimings.find(event => event.event === 'calendar_fast_path'
      && event.turn === dutchColdId).language, 'nl');
    talkClient.sent.length = 0;
    await talkSession.commitTextTurn('Wat staat er morgen in mijn agenda?', 'nl');
    frames = talkClient.sent.map(JSON.parse);
    assertCalendarTiming(frames, 'hit', 'talk_text_response_done_enqueue');
    const collector = require('../scripts/aggregate-turn-timing.cjs').createCollector();
    for (const row of [...routeTimings, ...talkTimings]) {
      collector.addLine(`[Frost] latency ${JSON.stringify(row)}`);
    }
    const timingSummary = collector.finish();
    for (const stage of ['calendar_fast_path_cache_miss', 'calendar_fast_path_cache_hit']) {
      for (const language of ['en', 'nl']) {
        assert(timingSummary.groups.some(group => group.stage === stage
          && group.context.ingress === 'talk' && group.context.language === language
          && group.completedN === 1), `${stage} ${language} is aggregated separately`);
      }
    }
    assert.equal(submitted, undefined, 'a cold calendar read must not invoke a model');
    talkClient.sent.length = 0;
    const coldWeather = talkSession.commitTextTurn("What's the weather?", 'en');
    frames = talkClient.sent.map(JSON.parse);
    assert(frames.some(event => event.type === 'response.text.delta' && event.delta === "I'm working on it. "),
      'Talk emits holding before the weather source resolves');
    assert(!frames.some(event => event.type === 'response.text.done'));
    weatherReady({ enabled: true, location: 'Weather fixture', current: { temperatureC: 20,
      condition: 'Clear', apparentC: 20, humidityPercent: 50, windKmh: 5 } });
    await coldWeather;
    frames = talkClient.sent.map(JSON.parse);
    assert(frames.some(event => event.type === 'response.text.done' && /Weather fixture/.test(event.text)));
    assert.equal(submitted, undefined);
    assert.equal(calendarCalls, 2);
    assert.equal(weatherCalls, 1);
    talkSession.close();
    await new Promise(resolve => setImmediate(resolve));
    for (const [prompt, expected] of [["What's on my calendar tomorrow?", /Calendar fixture/],
      ["What's the weather?", /Weather fixture/]]) {
      submitted = undefined;
      const answer = await options.runAgentTurn({ messages: [{ role: 'user', content: prompt }] });
      assert.match(answer.text, expected);
      assert.equal(submitted, undefined, 'a warm cache must not invoke a model');
    }
    weatherCache.close();
    for (const [kind, language] of [['calendar', 'en'], ['calendar', 'nl'], ['weather', 'en']]) {
      let finish;
      let reads = 0;
      const source = new Promise(resolve => { finish = resolve; });
      const audioWeatherCache = createWeatherSourceCache({ sourceKey: () => 'fixture', logger,
        load: () => { reads++; return source; } });
      const calendarAudioFixture = createCalendarFastPath({ sourceKey: () => 'fixture', logger,
        lookup: () => { reads++; return source; } });
      const weatherAudioFixture = createWeatherFastPath({
        loadForecast: (signal, { waitForRefresh, onWaiting }) => waitForRefresh
          ? audioWeatherCache.readWhenReady(signal, onWaiting) : audioWeatherCache.read(), logger,
      });
      context.handleFastPath = require('../lib/turnRouter').createFastPathHandler({
        readOnlyFastPath: (route, text, options) => (route.reason === 'calendar-read'
          ? calendarAudioFixture(text, options) : weatherAudioFixture(text, options)),
      });
      const audioClient = new FakeSocket();
      audioClient.readyState = 1;
      const whisper = new FakeSocket();
      const audioSession = createOpenclawRealtimeSession({
        clientWs: audioClient, sessionId: 'cold-audio-fixture', createWhisperSocket: () => whisper,
        runAgentTurn: options.runAgentTurn, synthesize: async () => wav24k([1, 2, 3]),
        logger: { warn() {}, error() {} },
        logTiming: row => talkTimings.push(row),
      });
      audioSession.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
      const audioPrompt = kind !== 'calendar' ? "What's the weather?"
        : language === 'nl' ? 'Wat staat er morgen in mijn agenda?' : "What's on my calendar tomorrow?";
      whisper.emit('message', JSON.stringify({ text: audioPrompt, language }));
      const turn = audioSession.commitTurn();
      let audioFrames = audioClient.sent.map(JSON.parse);
      assert(audioFrames.some(event => event.type === 'response.audio_transcript.delta'
        && event.delta === require('../lib/responseLanguage').handoverHoldingAnswer(language)),
      `${kind} audio emits holding before its source resolves`);
      assert(!audioFrames.some(event => event.type === 'response.audio.done'));
      finish(kind === 'calendar' ? { text: 'Calendar audio fixture' }
        : { enabled: true, location: 'Weather audio fixture', current: { temperatureC: 20,
          condition: 'Clear', apparentC: 20, humidityPercent: 50, windKmh: 5 } });
      await turn;
      audioFrames = audioClient.sent.map(JSON.parse);
      assert(audioFrames.some(event => event.type === 'response.audio_transcript.delta'
        && event.delta.includes(kind === 'calendar' ? 'Calendar audio fixture' : 'Weather audio fixture')));
      assert(audioFrames.some(event => event.type === 'response.audio.done'));
      assert.equal(reads, 1, 'the original source read is not replayed');
      if (kind === 'calendar') {
        const audioColdId = assertCalendarTiming(audioFrames, 'miss', 'talk_audio_response_done_enqueue');
        assert.equal(routeTimings.find(event => event.event === 'calendar_fast_path'
          && event.turn === audioColdId).language, language);
        audioClient.sent.length = 0;
        whisper.emit('message', JSON.stringify({ text: audioPrompt, language }));
        await audioSession.commitTurn();
        audioFrames = audioClient.sent.map(JSON.parse);
        assert.notEqual(assertCalendarTiming(audioFrames, 'hit', 'talk_audio_response_done_enqueue'), audioColdId);
        assert.equal(reads, 1, 'warm audio does not repeat the source read');
      }
      assert.equal(submitted, undefined);
      audioSession.close();
      audioWeatherCache.close();
    }
    submitted = undefined;
    await options.runAgentTurn({ messages: [{ role: 'user', content: 'Add an event to my calendar tomorrow' }] });
    assert.equal(submitted.agentId, 'frost', 'calendar writes remain model-routed');
    activeSnapshot = { valid: true, config: { talk: {
      agentId: expectedAgent === 'frost' ? 'forge' : 'frost',
    } } };
    submitted = undefined;
    const stale = await options.runAgentTurn({ messages: [{ role: 'user', content: 'Another request' }] });
    assert.equal(stale.ok, false);
    assert.equal(stale.text, "I couldn't complete this turn. Please try again.");
    assert.equal(submitted, undefined, 'a stale socket never dispatches after configuration changes');
    clientWs.close();
    assert.equal(counts.get('fixture'), 0);
  }
  await routeCase({ valid: true, config: { talk: { agentId: 'frost' } } }, 'frost');
  await routeCase({ valid: true, config: { talk: { agentId: 'frost-mind' } } }, null);
  await routeCase({ valid: true, config: { talk: { agentId: 'frost-voice' } } }, null);
  await routeCase({ valid: true, config: { talk: { agentId: 'forge' } } }, null);
  await routeCase({ valid: false, config: { talk: { agentId: 'frost-voice' } } }, null);
  await routeCase({ valid: true, config: {} }, null);
  let closedAfterFailure = false;
  await assert.rejects(loadTalkAgent(async () => ({
    request: async () => { throw new Error('gateway unavailable'); },
    stop: async () => { closedAfterFailure = true; },
  })), /gateway unavailable/);
  assert.equal(closedAfterFailure, true, 'failed configuration reads still close the Gateway connection');

  const interruptClient = new FakeSocket();
  interruptClient.readyState = 1;
  const interruptWhisper = [];
  let firstSignal;
  let resolveFirst;
  let turns = 0;
  const interrupted = createOpenclawRealtimeSession({
    clientWs: interruptClient,
    createWhisperSocket() {
      const socket = new FakeSocket();
      interruptWhisper.push(socket);
      return socket;
    },
    runAgentTurn(request) {
      turns += 1;
      if (turns === 1) {
        firstSignal = request.signal;
        return new Promise((resolve) => { resolveFirst = resolve; });
      }
      return Promise.resolve({ ok: true, text: 'Second answer', responseLanguage: 'en' });
    },
    async synthesize() {
      return wav24k([40, 50, 60]);
    },
    logger: { warn() {}, error() {} },
  });
  interrupted.handleMessage(JSON.stringify({ type: 'session.update', session: {} }));
  interruptWhisper[0].open();
  interruptWhisper[0].emit('message', Buffer.from('first question'));
  const firstTurn = interrupted.commitTurn();
  await new Promise((resolve) => setImmediate(resolve));
  interrupted.handleMessage(JSON.stringify({ type: 'response.cancel' }));
  assert.strictEqual(firstSignal.aborted, true);
  assert.strictEqual(interruptWhisper.length, 2);
  const beforeLateResult = interruptClient.sent.length;
  resolveFirst({ ok: true, text: 'Late first answer' });
  await firstTurn;
  assert.strictEqual(interruptClient.sent.length, beforeLateResult,
    'an interrupted generation must not emit late transcript, audio or errors');
  interruptWhisper[1].open();
  interruptWhisper[1].emit('message', Buffer.from('interrupting question'));
  await interrupted.commitTurn();
  const interruptEvents = interruptClient.sent.map((value) => JSON.parse(value));
  assert(interruptEvents.some((event) => event.type === 'response.cancelled'));
  assert(interruptEvents.some((event) => (
    event.type === 'conversation.item.input_audio_transcription.completed'
    && event.transcript === 'interrupting question'
  )));
  assert(interruptEvents.some((event) => (
    event.type === 'response.audio_transcript.delta'
    && event.delta === 'Second answer'
  )));
  assert.deepStrictEqual(
    Buffer.from(interruptEvents.find(event => event.type === 'response.audio.delta').delta, 'base64'),
    wav24k([40, 50, 60]).subarray(44),
    '24000 Hz output stays byte-identical'
  );
  interrupted.close();

  const voice = fs.readFileSync(
    path.join(__dirname, '../public/js/frost/VoiceController.js'),
    'utf8'
  );
  assert.match(voice, /ws\.onerror = \(\) => \{[\s\S]*?_fallbackFromRealtime\(/);
  assert.match(voice, /case 'error':[\s\S]*?_fallbackFromRealtime\(/);
  assert.match(voice, /_fallbackFromRealtime\(message\)[\s\S]*?OPENCLAW_BROWSER_TALK = false/);
  assert.match(voice, /ws\.onclose = null/);
  assert.match(voice, /if \(shouldContinue\) this\.startRecording\(\)/);
  assert.match(voice, /case 'response\.text\.delta':/);
  assert.match(voice, /case 'response\.text\.done':/);
  assert.match(voice, /snfx-talk-text-task/);
  assert.match(voice, /task\.recover/);
  assert.match(voice, /frost:delivery_timing/);

  console.log('OpenClaw browser realtime checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
