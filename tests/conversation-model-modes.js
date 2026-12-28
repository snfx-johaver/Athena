'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const { createChatHistoryRouter } = require('../lib/chatHistoryRouter');

async function main() {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  function shipped(name) {
    const match = app.match(new RegExp(`^      function ${name}\\([^]*?^      \\}`, 'm'));
    assert.ok(match, `Execute shipped ${name}`);
    return match[0];
  }
  const modelPicker = {
    options: [], value: '', replaceChildren() { this.options = []; },
    appendChild(option) { this.options.push(option); },
    setAttribute(name, value) { this[name] = value; },
  };
  const pickerContext = {
    experience: 'agent', codeModelEntries: [], codeModelError: '', codeModelSelection: '',
    modelSelect: modelPicker, interactionMode: 'agent', currentProvider: 'openclaw', currentModel: '',
    selectedOpenclawModel: '', openclawModelError: '',
    openclawModelEntries: [
      { id: 'github-copilot/gpt-5-mini', name: 'GPT-5 mini', dataBoundary: 'cloud' },
      { id: 'vllm/local-fixture', name: 'Local fixture', dataBoundary: 'runtime' },
      { id: 'vllm/other', name: 'Other', dataBoundary: 'runtime' },
      { id: 'llama/qwen3.8:27b-q4_K_M', name: 'Qwen3.8 27B', dataBoundary: 'runtime' },
      { id: 'custom/model', name: 'Custom', dataBoundary: 'runtime' },
    ],
    window: { SNFXNativeAgentModeEnabled: true }, document: { createElement: () => ({}) },
  };
  vm.runInNewContext(`${shipped('renderChatModelOptions')}; renderChatModelOptions();`, pickerContext);
  assert.deepEqual(modelPicker.options.map(option => option.textContent), [
    'Auto (default)', 'Cloud · GPT-5 mini', 'Runtime · Local fixture', 'Runtime · Other',
    'Local · Qwen3.8 27B', 'Runtime · Custom',
  ]);
  assert.equal(modelPicker.value, '');
  assert.equal(modelPicker['aria-label'], 'Conversation model');
  pickerContext.currentModel = pickerContext.selectedOpenclawModel = 'github-copilot/gpt-5-mini';
  vm.runInNewContext('renderChatModelOptions()', pickerContext);
  assert.equal(modelPicker.value, 'github-copilot/gpt-5-mini');
  pickerContext.openclawModelEntries = [];
  pickerContext.openclawModelError = 'Catalogue is offline';
  vm.runInNewContext('renderChatModelOptions()', pickerContext);
  assert.equal(modelPicker.options[0].textContent, 'Auto (default)');
  assert.equal(modelPicker.options.some(option => option.value === 'vllm/local-fixture'), false,
    'a missing model is not injected into the native catalogue');
  assert.equal(modelPicker.options.find(option => option.value === 'github-copilot/gpt-5-mini').disabled, true);
  assert.equal(modelPicker.value, 'github-copilot/gpt-5-mini', 'Catalogue loss cannot silently replace an override with Auto');
  assert.equal(modelPicker.title, 'Catalogue is offline');

  const runtimeContext = {
    openclawExclusive: false,
    window: { SNFXNativeAgentModeEnabled: true }, interactionMode: 'agent', currentProvider: 'openclaw',
    providerSelect: { appendChild() {} }, modeSelect: {}, modelSelect: {}, agentRuntimesReady: true,
    configuredAgentRuntimes: [{ id: 'copilot', configured: true, enabled: true, canStartTasks: true }],
    document: { createElement: () => ({}) }, PROVIDER_LABELS: { copilot: 'Copilot' },
    reconcileChatModelState() {}, renderChatModelOptions() {}, publishFrostChatRoute() {},
  };
  vm.runInNewContext(`${shipped('renderInteractionMode')}; renderInteractionMode()`, runtimeContext);
  assert.equal(runtimeContext.currentProvider, 'openclaw', 'Native unavailability must not select a different runtime');
  assert.equal(runtimeContext.modelSelect.disabled, true);
  assert.equal(runtimeContext.providerSelect.hidden, true);
  assert.equal(runtimeContext.modeSelect.hidden, true);
  runtimeContext.interactionMode = 'direct';
  runtimeContext.currentProvider = 'local';
  vm.runInNewContext('renderInteractionMode()', runtimeContext);
  assert.equal(runtimeContext.interactionMode, 'agent', 'Stored legacy modes cannot restore a second native route');
  assert.equal(runtimeContext.currentProvider, 'openclaw');

  const changeStart = app.indexOf("      modelSelect.addEventListener('change'");
  const changeEnd = app.indexOf("      capabilitySelect.addEventListener", changeStart);
  assert.ok(changeStart > 0 && changeEnd > changeStart);
  let onChange;
  let saved = 0;
  let published = 0;
  modelPicker.addEventListener = (_name, handler) => { onChange = handler; };
  const changeContext = {
    experience: 'chat', experienceStore: { setModel() {} }, codeModelSelection: '',
    nativeConversationMode: true, selectedNativeThinking: 'low',
    modelSelect: modelPicker, interactionMode: 'agent', currentProvider: 'openclaw',
    updateConversationMetadata: () => { saved++; }, publishFrostChatRoute: () => { published++; },
  };
  vm.runInNewContext(app.slice(changeStart, changeEnd), changeContext);
  for (const model of ['vllm/local-fixture', 'github-copilot/gpt-5-mini', '']) {
    modelPicker.value = model;
    onChange();
    assert.equal(changeContext.selectedOpenclawModel, model);
    assert.equal(changeContext.currentModel, model);
    assert.equal(changeContext.selectedNativeThinking, '', 'Changing model resets thinking to that model default');
  }
  assert.equal(saved, 3);
  assert.equal(published, 3);
  pickerContext.experience = 'code';
  pickerContext.codeModelEntries = [{ id: 'auto/code', name: 'Code default', dataBoundary: 'cloud' }];
  pickerContext.currentModel = pickerContext.selectedOpenclawModel = 'auto/code';
  vm.runInNewContext('renderChatModelOptions()', pickerContext);
  assert.equal(modelPicker.options[0].textContent, 'Runtime default');
  assert.equal(modelPicker.value, '', 'automatic Code choice stays visually distinct from a manual override');
  changeContext.experience = 'code';
  modelPicker.value = '';
  onChange();
  assert.equal(changeContext.selectedOpenclawModel, '', 'Runtime default does not impose a ranked Code model');
  modelPicker.value = 'manual/code';
  onChange();
  assert.equal(changeContext.selectedOpenclawModel, 'manual/code', 'manual Code choice is retained');

  const writes = [];
  const saveContext = {
    nativeConversationMode: false, conversationApi: () => '/api/frost/conversations',
    currentConversationId: 'conversation-a', currentConversationTitle: 'Fixture',
    selectedOpenclawModel: 'vllm/local-fixture', interactionMode: 'agent', currentProvider: 'openclaw',
    historyWriteChain: Promise.resolve(), historyHeaders: () => ({}), historyStatus: {},
    console: { error() {} }, window: { snfxCsrfFetch: async (url, init) => {
      writes.push({ url, body: JSON.parse(init.body) });
      return { ok: true };
    } },
  };
  vm.runInNewContext(shipped('updateConversationMetadata'), saveContext);
  const firstSave = saveContext.updateConversationMetadata();
  saveContext.currentConversationId = 'conversation-b';
  saveContext.selectedOpenclawModel = '';
  await firstSave;
  assert.equal(writes[0].url, '/api/frost/conversations/conversation-a');
  assert.equal(writes[0].body.model, 'vllm/local-fixture', 'A queued save captures its original conversation and model');
  await saveContext.updateConversationMetadata();
  assert.equal(writes[1].url, '/api/frost/conversations/conversation-b');
  assert.equal(writes[1].body.model, '');
  assert.ok(writes.every(write => !write.url.includes('/integrations')), 'No global model configuration writes');
  saveContext.window.snfxCsrfFetch = async () => ({ ok: false });
  await saveContext.updateConversationMetadata();
  assert.equal(saveContext.historyStatus.hidden, false);
  assert.match(saveContext.historyStatus.textContent, /could not be saved/);
  assert.match(app, /selectedOpenclawModel = typeof conversation\.model === 'string' \? conversation\.model : ''/);
  const freshStart = app.indexOf("      newConversationBtn.addEventListener('click'");
  const freshEnd = app.indexOf('      function clearAllConversations()', freshStart);
  assert.ok(freshStart > 0 && freshEnd > freshStart);
  assert.match(app.slice(freshStart, freshEnd), /selectedOpenclawModel = ''/);

  const restoredModels = [];
  const resumeContext = {
    visionPreviousModel: null, activeClientTurn: null,
    retireChatTurnView() {},
    experience: 'chat', rememberExperienceSession() {},
    nativeConversationMode: false, conversationApi: () => '/api/frost/conversations',
    nativeBrowserView: null,
    nativeComposer: { reset() {}, cancelDictation() {} },
    historyClearing: false, historyClearGeneration: 0, browserConversationGeneration: 0,
    currentConversationId: '', currentConversationTitle: '', systemPrompt: 'Fixture',
    historyStatus: {}, activeConversationStore: { write() {} },
    frostWriteStoredMode() {}, frostWriteStoredProvider() {},
    renderInteractionMode() { restoredModels.push(resumeContext.selectedOpenclawModel); },
    messagesEl: {}, appendMessage() {}, renderEmptyConversation() {},
    historyList: { querySelectorAll: () => [] }, scrollConversationToLatestAfterLayout() {},
    window: { SNFXChatHistoryState: require('../public/js/chat-history-state') },
    fetch: async url => ({ ok: true, json: async () => ({
      conversation: {
        id: url.split('/').at(-1), mode: 'agent', provider: 'openclaw', title: 'Fixture', messages: [],
        model: url.endsWith('/local') ? 'vllm/local-fixture' : url.endsWith('/cloud') ? 'github-copilot/gpt-5-mini' : '',
      },
    }) }),
  };
  vm.runInNewContext(shipped('openConversation'), resumeContext);
  for (const id of ['local', 'cloud', 'auto']) await resumeContext.openConversation(id);
  assert.deepEqual(restoredModels, ['vllm/local-fixture', 'github-copilot/gpt-5-mini', '']);
  assert.equal(resumeContext.currentConversationId, 'auto');
  let startFresh;
  Object.assign(resumeContext, {
    newConversationBtn: { addEventListener: (_name, callback) => { startFresh = callback; } },
    selectedOpenclawModel: 'vllm/local-fixture', conversationCache: [],
    renderConversationList() {}, setHistoryDrawer() {}, inputEl: { focus() {} },
    interactionMode: 'direct', currentProvider: 'local',
  });
  resumeContext.window.SNFXNativeAgentModeEnabled = true;
  resumeContext.activeConversationStore.clear = () => {};
  vm.runInNewContext(app.slice(freshStart, freshEnd), resumeContext);
  startFresh();
  assert.equal(resumeContext.currentConversationId, '');
  assert.equal(resumeContext.selectedOpenclawModel, '');
  assert.equal(resumeContext.interactionMode, 'agent', 'A new native chat does not inherit a legacy Direct route');
  assert.equal(resumeContext.currentProvider, 'openclaw');

  const voiceStart = app.slice(app.indexOf('      window._frostStartVoiceConversation ='),
    app.indexOf('      window._frostTryAgentTask ='));
  let voiceCreations = 0;
  let browserClosures = 0;
  const voiceHistory = [{ role: 'user', content: 'Open the browser' }];
  const voiceContext = {
    window: { SNFXNativeAgentModeEnabled: true },
    chatInFlight: false, historyClearing: false, pendingConversationCreation: null, experienceSwitching: false,
    nativeComposer: { cancelDictation() {}, reset() {} },
    browserConversationGeneration: 4, mcpAccountScope: 'fixture',
    historyReady: Promise.resolve(), experience: 'chat', visionPreviousModel: null,
    currentConversationId: 'browser-conversation', nativeConversationReadOnly: false,
    currentNativeAgentId: 'main', nativeFrostAgentId: 'main',
    chatHistory: voiceHistory, systemPrompt: 'Fixture',
    nativeBrowserView: { close() { browserClosures++; } },
    experienceStore: { model: () => 'manual/model' },
    renderNativeThinking() {}, renderInteractionMode() {}, renderEmptyConversation() {},
    nativeConversationLabel: {}, setHistoryDrawer() {}, inputEl: { focus() {} }, historyStatus: {},
    openConversation: async () => true,
    ensureConversation: async () => {
      if (!voiceContext.currentConversationId) {
        voiceCreations++;
        voiceContext.currentConversationId = 'created-conversation';
      }
      return voiceContext.currentConversationId;
    },
  };
  vm.runInNewContext(shipped('startNativeConversation') + '\n' + voiceStart, voiceContext);
  await voiceContext.window._frostStartVoiceConversation();
  assert.equal(voiceContext.currentConversationId, 'browser-conversation', 'Voice keeps the selected native root');
  assert.equal(voiceContext.chatHistory, voiceHistory, 'Voice retains the Browser conversation history');
  assert.equal(browserClosures, 0, 'Starting voice must not close the current Browser dashboard');
  assert.equal(voiceCreations, 0);
  voiceContext.nativeConversationReadOnly = true;
  await assert.rejects(voiceContext.window._frostStartVoiceConversation(), /writable native conversation/);
  assert.equal(voiceCreations, 0, 'A read-only selection is not silently replaced by a new chat');
  voiceContext.nativeConversationReadOnly = false;
  voiceContext.currentConversationId = '';
  await voiceContext.window._frostStartVoiceConversation();
  assert.equal(voiceCreations, 1, 'Voice creates a conversation only when none is selected');
  voiceContext.ensureConversation = async () => {
    voiceContext.browserConversationGeneration++;
    voiceContext.currentConversationId = 'other-conversation';
    return 'created-conversation';
  };
  await assert.rejects(voiceContext.window._frostStartVoiceConversation(), /writable native conversation/,
    'A conversation switch during preparation cannot arm voice on a stale root');

  const wakeBridge = app.match(/^      window\._frostStartWakeConversation = async function\(isCurrent\) \{[\s\S]*?^      \};/m);
  assert.ok(wakeBridge);
  const frost = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
  const wakePanel = frost.match(/^  function openWakePanel\(profileId\) \{[\s\S]*?^  \}/m);
  const wakeHandler = frost.match(/^    onWakeWord: \(verdict\) => \{[\s\S]*?^    \},/m);
  const handoff = frost.match(/^  let wakeHandoffPending = false;[\s\S]*?^  if \(wakeHandoffPending\) \{\s*openWakePanel\(wakeHandoffProfile\);\s*^  \}/m);
  const launcher = app.match(/^      orb\.addEventListener\('click', function\(\) \{[\s\S]*?^      \}\);/m);
  const voiceDispatch = app.match(/^      window\._frostTryAgentTask = function\(text, options\) \{[\s\S]*?^      \};/m);
  assert.ok(wakePanel && wakeHandler && handoff && launcher && voiceDispatch, 'all actual open paths must be extracted');
  let newChat;
  let launch;
  let created = 0;
  let spokenStops = 0;
  let greetingTask;
  const briefings = [];
  const submitted = [];
  const storage = new Map();
  const panelClasses = new Set();
  const panel = { classList: {
    add(name) { panelClasses.add(name); },
    contains(name) { return panelClasses.has(name); },
  } };
  const controller = {
    stopNativeSpeech() { spokenStops++; },
    greet(resolve) {
      greetingTask = resolve().then(text => { if (text) briefings.push(text); });
      return greetingTask;
    },
  };
  const wakeContext = {
    ...resumeContext,
    ...voiceContext,
    nativeConversationMode: true, currentConversationId: 'old', nativeConversationReadOnly: false,
    browserConversationGeneration: 0, historyClearGeneration: 0, pendingConversationCreation: null,
    newConversationBtn: { addEventListener(_name, callback) { newChat = callback; } },
    nativeAgentSelect: { value: 'main' }, nativeAgents: [], nativeBrowserView: null,
    nativeComposer: { cancelDictation() {}, reset() {}, prepare: () => [] },
    beginHandoffChatSubmission: () => () => {},
    isExplicitBrowserTask: () => false, tryNativeBrowserNavigation: () => null,
    doOpenclawTurn(text) { submitted.push({ text, session: wakeContext.currentConversationId }); return Promise.resolve({}); },
    assistantText: name => name,
    panel, voiceController: controller, URLSearchParams,
    orb: { style: {}, addEventListener(_name, callback) { launch = callback; } },
    document: { body: { dataset: { frostStandalone: 'true' } } },
    frostStandalonePage: false, wakeHandoffKey: 'frost:wake-handoff',
    VOICE_CONFIG: { WAKE_PROFILES: { modelProfileId: 'fixture' } },
    setStatus() {}, appendMessageToChat() {}, openFrostPanel() { assert.fail('launcher should navigate'); },
    sharedFetchWithDeadline: async (_fetch, url) => {
      if (url.startsWith('/api/instance/voice/greeting?')) {
        return { ok: true, data: { greeting: 'Hello, Reader.', items: [], warning: null } };
      }
      assert.equal(url, '/api/instance/voice/communication-briefing');
      return { ok: true, data: { source: 'athena-wake-communication', items: [] } };
    },
    window: {
      SNFXNativeAgentModeEnabled: true, SNFXFrostCommandCenterEnabled: true,
      SNFXChatHistoryState: require('../public/js/chat-history-state'),
      Frost: { voiceController: controller },
      FrostWakeProfiles: require('../public/js/frost/wakeProfiles'),
      sessionStorage: {
        getItem: key => storage.get(key) || null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key),
      },
      location: { assign(url) { assert.equal(url, '/frost'); } },
    },
    ensureConversation: async () => {
      if (!wakeContext.currentConversationId) wakeContext.currentConversationId = `session-${++created}`;
      return wakeContext.currentConversationId;
    },
    renderOlderNativeHistory() {},
    fetch: async url => ({ ok: true, json: async () => ({
      conversation: {
        id: url.split('/').at(-1), native: true, agentId: 'main', messages: [],
        mode: 'agent', provider: 'openclaw', title: 'Fixture', model: '',
      },
    }) }),
  };
  vm.runInNewContext(shipped('startNativeConversation') + '\n' + shipped('openConversation') + '\n'
    + wakeBridge[0] + '\n'
    + app.slice(freshStart, freshEnd) + '\n' + voiceStart + '\n' + voiceDispatch[0] + '\n' + wakePanel[0]
    + '\nwindow.__wake = ({' + wakeHandler[0] + '}).onWakeWord;\n' + launcher[0], wakeContext);
  async function assertTurnsStay(trigger) {
    const root = wakeContext.currentConversationId;
    await wakeContext.window._frostStartVoiceConversation();
    await wakeContext.window._frostTryAgentTask(`${trigger} first`, {});
    await wakeContext.window._frostTryAgentTask(`${trigger} second`, {});
    assert.deepEqual(submitted.slice(-2).map(turn => turn.session), [root, root]);
    assert.equal(wakeContext.currentConversationId, root, `${trigger} turns stay in one session`);
    assert.equal(briefings.length, created, 'mid-session turns must not play another briefing');
  }
  wakeContext.window.__wake({ profileId: 'fixture' });
  await greetingTask;
  assert.equal(wakeContext.currentConversationId, 'session-1', 'wake-word open creates a new session');
  assert.deepEqual(briefings, ['Hello, Reader.']);
  await assertTurnsStay('wake word');
  launch();
  assert.equal(storage.get('frost:wake-handoff'), 'pending', 'main-page open requests one handoff');
  vm.runInNewContext(handoff[0], wakeContext);
  await greetingTask;
  assert.equal(wakeContext.currentConversationId, 'session-2', 'main-page handoff creates a different session');
  assert.equal(storage.has('frost:wake-handoff'), false, 'handoff is consumed');
  await assertTurnsStay('main page');
  assert.equal(created, 2, 'wake and main-page opens create separate sessions');
  assert.equal(briefings.length, 2, 'each open plays exactly one briefing');
  assert.equal(wakeContext.browserConversationGeneration, 4,
    'each real native open advances creation and loaded-conversation generations');
  assert.equal(spokenStops, 4, 'each wake and native history open stops previous speech');
  newChat();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(wakeContext.currentConversationId, 'session-3', 'manual new chat creates a third session');
  assert.equal(spokenStops, 6, 'manual new chat and native history open still stop previous speech');
  await wakeContext.window._frostStartVoiceConversation();
  await wakeContext.window._frostTryAgentTask('manual first', {});
  await wakeContext.window._frostTryAgentTask('manual second', {});
  assert.deepEqual(submitted.slice(-2).map(turn => turn.session), ['session-3', 'session-3']);
  assert.equal(wakeContext.currentConversationId, 'session-3', 'manual-session turns stay in that session');
  assert.equal(briefings.length, 2, 'manual new chat and its turns do not play a briefing');
  assert.equal(created, 3);
  assert.equal(await wakeContext.window._frostStartWakeConversation(() => false), false);
  assert.equal(created, 3, 'superseded wake cannot create another session');

  const normalOpenFetch = wakeContext.fetch;
  function holdNextNativeOpen() {
    let release, reached;
    const pending = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { reached = resolve; });
    wakeContext.fetch = async url => {
      wakeContext.fetch = normalOpenFetch;
      reached();
      await pending;
      return normalOpenFetch(url);
    };
    return { started, release };
  }
  const manualRace = holdNextNativeOpen();
  const replacedWake = wakeContext.window._frostStartWakeConversation(() => true);
  await manualRace.started;
  newChat();
  await new Promise(resolve => setImmediate(resolve));
  const manualSession = wakeContext.currentConversationId;
  manualRace.release();
  assert.equal(await replacedWake, false, 'manual new chat invalidates a pending wake open');
  assert.equal(wakeContext.currentConversationId, manualSession, 'stale history cannot replace the manual chat');
  assert.equal(briefings.length, 2, 'a superseded wake never speaks');

  const closeRace = holdNextNativeOpen();
  wakeContext.window.__wake({ profileId: 'fixture' });
  const closedGreeting = assert.rejects(greetingTask, /new wake conversation could not be opened/);
  await closeRace.started;
  panelClasses.delete('open');
  closeRace.release();
  await closedGreeting;
  assert.equal(briefings.length, 2, 'closing the panel during native open cancels its briefing');

  const dispatchStart = app.indexOf('      function doOpenclawTurn(');
  const dispatchEnd = app.indexOf("        if (taskRuntime === 'openclaw' && !openclawConfigured && !recoveredTask)", dispatchStart);
  assert.ok(dispatchStart > 0 && dispatchEnd > dispatchStart);
  const dispatch = app.slice(dispatchStart, dispatchEnd) + 'return taskModel;\n}';
  const refused = [];
  const dispatchContext = {
    experience: 'agent', codeModelEntries: [], codeModelError: '',
    nativeConversationReadOnly: false,
    historyClearGeneration: 0, browserConversationGeneration: 0, currentConversationId: 'conversation-a',
    currentProvider: 'openclaw', interactionMode: 'agent', selectedOpenclawModel: '',
    window: { SNFXNativeAgentModeEnabled: true }, openclawModelError: '',
    openclawModelEntries: [
      { id: 'vllm/local-fixture', dataBoundary: 'runtime' },
      { id: 'github-copilot/gpt-5-mini', dataBoundary: 'cloud' },
      { id: 'llama/qwen3.8:27b-q4_K_M', dataBoundary: 'runtime' },
      { id: 'custom/model', dataBoundary: 'runtime' },
    ],
    appendMessage: (_role, message) => refused.push(message),
  };
  vm.runInNewContext(dispatch, dispatchContext);
  for (const surface of ['text', 'voice']) {
    for (const model of ['', 'vllm/local-fixture', 'llama/qwen3.8:27b-q4_K_M', 'custom/model', 'github-copilot/gpt-5-mini']) {
      dispatchContext.selectedOpenclawModel = model;
      assert.equal(await dispatchContext.doOpenclawTurn('fixture', surface), surface === 'voice' ? '' : model,
        'voice always uses Auto; typed Agent turns keep the manual model');
    }
    dispatchContext.selectedOpenclawModel = 'vllm/missing';
    assert.equal(await dispatchContext.doOpenclawTurn('fixture', surface), surface === 'voice' ? '' : null);
  }
  dispatchContext.experience = 'chat';
  dispatchContext.selectedOpenclawModel = 'vllm/local-fixture';
  assert.equal(await dispatchContext.doOpenclawTurn('fixture', 'text'), '', 'Chat always uses Auto');
  dispatchContext.experience = 'agent';
  assert.equal(refused.length, 1);  assert.ok(refused.every(message => /No task was started/.test(message)));
  dispatchContext.selectedOpenclawModel = 'vllm/local-fixture';
  dispatchContext.openclawModelError = 'Catalogue offline';
  assert.equal(await dispatchContext.doOpenclawTurn('fixture', 'text'), null);
  dispatchContext.selectedOpenclawModel = '';
  assert.equal(await dispatchContext.doOpenclawTurn('fixture', 'text'), '', 'Auto does not need the client catalogue');
  dispatchContext.experience = 'code';
  dispatchContext.codeModelEntries = [{ id: 'manual/code' }];
  dispatchContext.selectedOpenclawModel = 'manual/code';
  assert.equal(await dispatchContext.doOpenclawTurn('fixture', 'text'), 'manual/code',
    'Code validates its own catalogue independently of Chat catalogue failures');

  const web = express();
  web.use(express.json());
  let creates = 0;
  web.use(createChatHistoryRouter({ repository: { async create(_owner, input) {
    creates++;
    return input;
  } } }));
  const server = web.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  try {
    const url = `http://127.0.0.1:${server.address().port}/conversations`;
    for (const model of [null, 12, '../bad', 'vllm/../local-fixture']) {
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'agent', provider: 'openclaw', model }),
      });
      assert.equal(response.status, 400);
    }
    assert.equal(creates, 0, 'Malformed model overrides never reach storage');
    for (const model of ['', 'vllm/local-fixture', 'github-copilot/gpt-5-mini']) {
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'agent', provider: 'openclaw', model }),
      });
      assert.equal(response.status, 201);
      assert.equal((await response.json()).conversation.model, model);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  console.log('Conversation models: native three-mode picker, scoped saves, unavailable controls and HTTP validation passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
