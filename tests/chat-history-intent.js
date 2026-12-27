'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const state = require('../public/js/chat-history-state');

const app = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
function extract(source, pattern) {
  const match = source.match(pattern);
  assert.ok(match, 'Actual history source must match');
  return match[0];
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const conversation = id => ({ conversation: {
  id, title: id, mode: 'agent', provider: 'openclaw',
  messages: [{ role: 'assistant', content: id + ' answer' }],
} });
let fixtureNumber = 0;

function fixture(source = app, startup = false) {
  fixtureNumber += 1;
  const requests = [], effects = [], storage = new Map();
  const c = {
    Promise, Error, String, Set, encodeURIComponent, console,
    nativeConversationMode: false, activeClientTurn: null, chatTurnLookups: new Map(),
    visionPreviousModel: null,
    experience: 'chat', experienceStore: { setSession() {} },
    conversationApi: () => '/api/frost/conversations',
    historyClearing: false, historyClearGeneration: 0, browserConversationGeneration: 0,
    conversationListGeneration: 0, pendingConversationCreation: null,
    pendingConversationCreates: new Set(), historyWriteChain: Promise.resolve(), historyReady: Promise.resolve(),
    currentConversationId: 'old', currentConversationTitle: 'Old', conversationCache: [],
    systemPrompt: 'system', chatHistory: [{ role: 'system', content: 'system' }],
    interactionMode: 'agent', currentProvider: 'openclaw',
    historyStatus: {}, historyList: { innerHTML: '', querySelectorAll: () => [] },
    messagesEl: { innerHTML: '', querySelector: () => null, appendChild: node => effects.push(node) },
    newConversationBtn: { addEventListener(_event, callback) { c.newChat = callback; } },
    nativeComposer: { reset() { effects.push({ resetComposer: true }); }, cancelDictation() {} },
    nativeBrowserView: null,
    updateConversationMetadata() { effects.push({ metadata: c.currentConversationId }); },
    inputEl: { focus() {} }, historyHeaders: () => ({}),
    frostWriteStoredMode() {}, frostWriteStoredProvider() {}, renderInteractionMode() {},
    setHistoryDrawer() {}, scrollConversationToLatestAfterLayout() {},
    renderConversationList(rows) { effects.push({ list: rows.map(row => row.id) }); },
    renderEmptyConversation(text) { effects.push({ empty: text || 'greeting' }); },
    appendMessage(role, content) { effects.push({ role, content }); },
    activeConversationStore: state.createActiveThreadStore({
      getItem: key => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
    }),
  };
  function fetch(url, options) {
    return new Promise((resolve, reject) => requests.push({
      url, options, reject, reply(body) { resolve({ ok: true, json: async () => body }); },
    }));
  }
  c.fetch = fetch;
  c.window = { SNFXChatHistoryState: state, snfxCsrfFetch: fetch };
  c.activeConversationStore.write('old');
  const functions = ['rememberExperienceSession', 'refreshConversationList', 'retireChatTurnView', 'openConversation', 'ensureConversation', 'persistDurableMessage']
    .map(name => extract(source, new RegExp('^      function ' + name + '\\([^]*?^      \\}', 'm')));
  functions.push(extract(source, /^      newConversationBtn\.addEventListener\('click', function\(\) \{[^]*?^      \}\);/m));
  if (startup) functions.push(extract(source, /^      var historyRestoreGeneration[^]*?^      \}\);/m));
  vm.runInNewContext(functions.join('\n'), c);
  return { c, requests, effects };
}

async function controls(source = app) {
  {
    const { c } = fixture(source);
    let detached = 0, stopped = 0;
    c.activeClientTurn = { detachForNavigation() { detached++; } };
    c.chatTurnLookups.set('pending', { stop() { stopped++; } });
    c.newChat();
    assert.equal(detached, 1, 'navigation detaches the existing task without cancelling it');
    assert.equal(stopped, 1, 'old admission polling stops when the conversation changes');
    assert.equal(c.chatTurnLookups.size, 0, 'old lookups cannot block the new conversation');
  }
  for (const failure of [false, true]) {
    const { c, requests, effects } = fixture(source);
    const opening = c.openConversation('old');
    c.newChat();
    assert.equal(effects.filter(effect => effect.resetComposer).length, 1);
    if (failure) requests[0].reject(Error('stale failure'));
    else requests[0].reply(conversation('old'));
    await opening;
    assert.equal(c.currentConversationId, '', 'Stale open must not restore identity');
    assert.equal(c.activeConversationStore.resolve([{ id: 'old' }]), '');
    assert.equal(effects.at(-1).empty, 'greeting', 'Stale failure must not replace greeting');
  }
  {
    const { c, requests } = fixture(source);
    const first = c.openConversation('first'), second = c.openConversation('second');
    requests[1].reply(conversation('second')); await second;
    requests[0].reply(conversation('first')); await first;
    assert.equal(c.currentConversationId, 'second', 'Latest open wins');
    assert.equal(c.chatHistory[1].content, 'second answer');
  }
  for (const selectId of ['old', undefined]) {
    const { c, requests, effects } = fixture(source);
    const listing = c.refreshConversationList(selectId);
    c.newChat();
    requests[0].reply({ conversations: [{ id: 'old' }] }); await listing;
    assert.equal(c.currentConversationId, '', 'Old list cannot replace new-thread sentinel');
    assert.equal(effects.at(-1).empty, 'greeting');
  }
  {
    const { c, requests } = fixture(source);
    const first = c.refreshConversationList('old'), second = c.refreshConversationList('newer');
    requests[1].reply({ conversations: [{ id: 'newer' }] }); await second;
    requests[0].reply({ conversations: [{ id: 'old' }] }); await first;
    assert.equal(c.currentConversationId, 'newer', 'Latest list response wins');
  }
  {
    const { c, requests } = fixture(source);
    const first = c.refreshConversationList();
    const second = c.refreshConversationList();
    requests[1].reply({ conversations: [{ id: 'old' }] }); await second;
    requests[0].reject(Error('stale list failure')); await first;
    assert.notEqual(c.historyStatus.textContent, 'History failed to load. Your current chat is still available.');
  }
  {
    const { c, requests, effects } = fixture(source);
    const listing = c.refreshConversationList('old');
    c.newChat(); requests[0].reject(Error('old list failed')); await listing;
    assert.equal(effects.at(-1).empty, 'greeting');
    assert.notEqual(c.historyStatus.textContent, 'History failed to load. Your current chat is still available.');
  }
  {
    const { c, requests } = fixture(source);
    const opening = c.openConversation('old');
    c.historyClearGeneration += 1; c.historyClearing = true;
    requests[0].reply(conversation('old')); await opening;
    assert.equal(c.activeConversationStore.read(), 'old');
    assert.equal(c.chatHistory.length, 1, 'Clear-history fence must still reject the old open');
  }
  for (const choice of ['new', 'open']) {
    const { c, requests, effects } = fixture(source, true);
    if (choice === 'new') c.newChat();
    else {
      const open = c.openConversation('chosen');
      requests[1].reply(conversation('chosen')); await open;
    }
    requests[0].reply({ conversations: [{ id: 'old' }] }); await settle();
    assert.equal(requests.length, choice === 'new' ? 1 : 2, 'Startup must not issue stale restore');
    await c.historyReady;
    assert.equal(c.currentConversationId, choice === 'new' ? '' : 'chosen');
    if (choice === 'new') assert.equal(effects.at(-1).empty, 'greeting');
  }
  {
    const { c, requests } = fixture(source);
    c.newChat();
    const first = c.ensureConversation('first message'), second = c.ensureConversation('same thread');
    assert.equal(requests.length, 1, 'Concurrent creation must share one request');
    requests[0].reply(conversation('saved')); await settle();
    requests[1].reply({ conversations: [{ id: 'saved' }] });
    assert.equal(await first, 'saved'); assert.equal(await second, 'saved');
    assert.equal(c.currentConversationId, 'saved');
    assert.equal(c.pendingConversationCreates.size, 0);
  }
  {
    const { c, requests } = fixture(source);
    c.newChat();
    const first = c.ensureConversation('abandoned');
    c.newChat();
    const second = c.ensureConversation('current');
    requests[1].reply(conversation('current')); await settle();
    requests[2].reply({ conversations: [{ id: 'current' }] }); await second;
    requests[0].reply(conversation('abandoned')); await first;
    assert.equal(c.currentConversationId, 'current');
    assert.equal(c.activeConversationStore.read(), 'current');
  }
  {
    const { c, requests } = fixture(source);
    c.newChat();
    const creating = c.ensureConversation('old create');
    requests[0].reply(conversation('abandoned')); await settle();
    c.newChat();
    requests[1].reply({ conversations: [{ id: 'abandoned' }] }); await creating;
    assert.equal(c.currentConversationId, '', 'Create-triggered list must respect a later New chat');
    assert.equal(c.activeConversationStore.resolve([{ id: 'abandoned' }]), '');
  }
  {
    const { c, requests } = fixture(source);
    const writing = c.persistDurableMessage('user', 'queued old input', {});
    c.newChat(); await settle();
    assert.equal(requests.length, 0, 'Queued writes must not follow navigation to a different thread');
    await writing;
    const current = c.persistDurableMessage('user', 'new input', {});
    await settle(); requests[0].reply(conversation('fresh')); await settle();
    requests[1].reply({ conversations: [{ id: 'fresh' }] }); await settle();
    assert.equal(requests[2].url, '/api/frost/conversations/fresh/messages');
    requests[2].reply({}); await settle();
    requests[3].reply({ conversations: [{ id: 'fresh' }] }); await current;
    assert.equal(c.currentConversationId, 'fresh');
  }
  {
    const { c, requests } = fixture(source);
    const writing = c.persistDurableMessage('assistant', 'old answer', {});
    await settle();
    assert.equal(requests[0].url, '/api/frost/conversations/old/messages');
    c.newChat(); requests[0].reply({}); await writing;
    assert.equal(requests.length, 1, 'Already dispatched save cannot refresh the new thread');
    assert.equal(c.currentConversationId, '');
  }
  {
    const { c, requests } = fixture(source, true);
    requests[0].reply({ conversations: [{ id: 'old' }] }); await settle();
    requests[1].reply(conversation('old')); await c.historyReady;
    assert.equal(c.currentConversationId, 'old', 'Normal startup restore still works');
  }
}

async function runControls() {
  await controls();
  const mutations = [
    ['conversation callbacks', source => source.replaceAll('conversationGeneration !== browserConversationGeneration', 'false')],
    ['list ordering', source => source.replaceAll('listGeneration !== conversationListGeneration', 'false')],
    ['startup intent', source => source.replace('historyRestoreGeneration !== browserConversationGeneration', 'false')],
    ['create sharing', source => source.replace('pendingConversationCreation && pendingConversationCreation.generation === conversationGeneration', 'false')],
    ['queued write binding', source => source.replace('if (conversationGeneration === undefined) conversationGeneration = browserConversationGeneration;', '')],
  ];
  for (const [name, mutate] of mutations) {
    const changed = mutate(app);
    assert.notEqual(changed, app, 'Mutation must change actual source: ' + name);
    await assert.rejects(controls(changed), undefined, 'Control must detect mutation: ' + name);
  }
  console.log('Chat history intent: async navigation, startup, list/create/write controls and 5 planted regressions passed');
}

async function main() {
  let timer;
  try {
    await Promise.race([runControls(), new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('History control did not settle; fixture ' + fixtureNumber)), 5000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = main;
module.exports.controls = controls;
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
