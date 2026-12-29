'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createChatHistoryRepository } = require('../migrate/chatHistoryRepository');
const { autoArchiveEnabled, nativeArchiveCleanupSafe, sessionArchivePolicy } = require('../lib/sessionArchivePolicy');
const { createChatHistoryRouter } = require('../lib/chatHistoryRouter');
const { createAgentRouter } = require('../lib/agentRouter');
const {
  buildAgentTaskObjective,
  chooseActive,
  createActiveThreadStore,
  createAgentGroupStore,
  modeLabel,
  resume,
  scrollLatestAfterLayout,
} = require('../public/js/chat-history-state');

class MemoryPool {
  constructor() {
    this.conversations = [];
    this.messages = [];
    this.clock = 0;
    this.lastListLimit = null;
  }

  connect() {
    return Promise.resolve({
      query: this.query.bind(this),
      release() {},
    });
  }

  async query(sql, params = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
      return { rows: [] };
    }
    if (normalized.includes('FROM frost_agent_tasks')) return { rows: [] };
    if (normalized === 'DELETE FROM frost_chat_conversations WHERE owner = $1') {
      const deleted = this.conversations.filter(row => row.owner === params[0]);
      this.conversations = this.conversations.filter(row => row.owner !== params[0]);
      this.messages = this.messages.filter(row => !deleted.some(conversation => conversation.id === row.conversation_id));
      return { rows: [], rowCount: deleted.length };
    }
    if (normalized.startsWith('INSERT INTO frost_chat_conversations')) {
      const row = {
        id: params[0], owner: params[1], title: params[2], mode: params[3], provider: params[4], model: params[5],
        created_at: ++this.clock, updated_at: this.clock, archived_at: null, native_session_key: null,
      };
      this.conversations.push(row);
      return { rows: [{ ...row }] };
    }
    if (normalized.includes('FROM frost_chat_conversations') && normalized.includes('ORDER BY updated_at DESC')) {
      this.lastListLimit = params[1];
      return {
        rows: this.conversations
          .filter((row) => row.owner === params[0] && !row.archived_at)
          .sort((a, b) => b.updated_at - a.updated_at)
          .slice(0, params[1])
          .map((row) => ({ ...row })),
      };
    }
    if (normalized.startsWith('SELECT id, title, mode, provider')) {
      const row = this.conversations.find((item) => item.id === params[0] && item.owner === params[1]);
      return { rows: row ? [{ ...row }] : [] };
    }
    if (normalized.startsWith('SELECT id, role, content, metadata')) {
      return {
        rows: this.messages
          .filter((row) => row.conversation_id === params[0] && row.owner === params[1])
          .sort((a, b) => a.created_at - b.created_at)
          .map((row) => ({ ...row })),
      };
    }
    if (normalized.startsWith('SELECT id FROM frost_chat_conversations')
        || normalized.startsWith('SELECT id, native_session_key FROM frost_chat_conversations')) {
      const row = this.conversations.find((item) => item.id === params[0] && item.owner === params[1]);
      return { rows: row ? [{ id: row.id }] : [] };
    }
    if (normalized.startsWith('INSERT INTO frost_chat_messages')) {
      const row = {
        id: params[0],
        conversation_id: params[1],
        owner: params[2],
        role: params[3],
        content: params[4],
        metadata: JSON.parse(params[5]),
        created_at: ++this.clock,
      };
      this.messages.push(row);
      return { rows: [{ ...row }] };
    }
    if (normalized.startsWith('UPDATE frost_chat_conversations SET updated_at')) {
      const row = this.conversations.find((item) => item.id === params[0] && item.owner === params[1]);
      if (row) { row.updated_at = ++this.clock; row.archived_at = null; }
      return { rows: [] };
    }
    if (normalized.startsWith('UPDATE frost_chat_conversations SET archived_at = NOW()')) {
      const threshold = this.clock - params[0];
      const rows = this.conversations.filter(row => row.archived_at === null
        && row.native_session_key === null && row.updated_at <= threshold);
      rows.forEach(row => { row.archived_at = ++this.clock; });
      return { rows: rows.map(row => ({ id: row.id })) };
    }
    if (normalized.startsWith('UPDATE frost_chat_conversations SET title')) {
      const row = this.conversations.find((item) => item.id === params[0] && item.owner === params[1]);
      if (!row) return { rows: [] };
      row.title = params[2];
      row.mode = params[3];
      row.provider = params[4];
      row.model = params[5];
      row.updated_at = ++this.clock;
      return { rows: [{ ...row }] };
    }
    throw new Error('Unhandled SQL in test: ' + normalized);
  }
}

async function testClearAndCancelControls() {
  const pool = new MemoryPool();
  const repository = createChatHistoryRepository(pool);
  const alice = await repository.create('alice', { title: 'Erase me' });
  const bob = await repository.create('bob', { title: 'Keep me' });
  await repository.append('alice', alice.id, { role: 'user', content: 'Private Alice message' });
  await repository.append('bob', bob.id, { role: 'user', content: 'Private Bob message' });
  const router = createChatHistoryRouter({ repository });
  const clearHandler = router.stack.find(layer => layer.route
    && layer.route.path === '/conversations' && layer.route.methods.delete).route.stack[0].handle;
  function response() {
    return { code: 200, headers: {}, set(name, value) { this.headers[name] = value; },
      status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  }
  const rejected = response();
  await clearHandler({ session: { username: 'alice' }, body: {} }, rejected, error => { throw error; });
  assert.strictEqual(rejected.code, 400);
  assert.strictEqual((await repository.list('alice')).length, 1);
  const unconfirmed = response();
  await clearHandler({ session: { username: 'alice' } }, unconfirmed, error => { throw error; });
  assert.strictEqual(unconfirmed.code, 400);
  const cleared = response();
  await clearHandler({ session: { username: 'alice' }, body: { confirm: true, owner: 'bob' } },
    cleared, error => { throw error; });
  assert.deepStrictEqual(cleared.body, { deleted: 1 });
  assert.strictEqual(cleared.headers.Vary, 'Cookie');
  assert.deepStrictEqual(await repository.list('alice'), []);
  assert.strictEqual(await repository.get('alice', alice.id), null);
  assert.strictEqual(await repository.append('alice', alice.id, { role: 'assistant', content: 'Late answer' }), null);
  assert.strictEqual((await repository.get('bob', bob.id)).messages[0].content, 'Private Bob message');
  assert.deepStrictEqual(await repository.clear('alice'), { deleted: 0 });
  const failureRouter = createChatHistoryRouter({ repository: { clear: async () => { throw new Error('Database unavailable'); } } });
  const failHandler = failureRouter.stack.find(layer => layer.route && layer.route.methods.delete).route.stack[0].handle;
  let forwarded;
  await failHandler({ session: { username: 'alice' }, body: { confirm: true } }, response(), error => { forwarded = error; });
  assert.strictEqual(forwarded.message, 'Database unavailable');

  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const clearSource = app.match(/^      function clearAllConversations\(\) \{[^]*?^      \}/m)[0];
  for (const choice of ['confirm', 'decline', 'failure', 'invalid']) {
    let releaseWrites;
    let releaseCreation;
    const effects = [];
    const context = {
      Promise, JSON, Array,
      nativeConversationMode: false,
      nativeBrowserView: null,
      activeClientTurn: { speech: { stop() { effects.push('stop-speech'); } } },
      historyClearing: false, historyClearGeneration: 0, browserConversationGeneration: 0,
      retireChatTurnView() {},
      historyWriteChain: new Promise(resolve => { releaseWrites = resolve; }),
      pendingConversationCreates: new Set([new Promise(resolve => { releaseCreation = resolve; })]),
      clearConversationsBtn: {}, newConversationBtn: {},
      inputEl: { value: 'Unsent old draft', style: { height: '120px' }, focus() {} }, sendBtn: {},
      historyStatus: {}, currentConversationId: 'old-chat', currentConversationTitle: 'Old title',
      conversationCache: ['old-chat'], chatHistory: ['old message'], systemPrompt: 'system', isStreaming: false,
      activeConversationStore: { clear() { effects.push('clear-local'); } },
      nativeComposer: { reset() { effects.push('reset-composer'); } },
      historyHeaders: () => ({ 'X-CSRF-Token': 'csrf' }),
      renderConversationList: items => effects.push(['list', items]),
      renderEmptyConversation: text => effects.push(['empty', text]),
      setHistoryDrawer() {}, hideTyping() {}, endChatTurn() {},
      selectedOpenclawModel: 'vllm/local-fixture', renderInteractionMode() {},
      window: {
        Frost: { voiceController: { _endConversation() { effects.push('end-voice'); } } },
        confirm(text) { assert.match(text, /will not be cancelled/); return choice !== 'decline'; },
        async snfxCsrfFetch(url, init) {
          effects.push(['delete', url, init]);
          return { ok: choice !== 'failure', json: async () => choice === 'invalid' ? {}
            : { deleted: 2, error: 'Delete unavailable' } };
        },
      },
    };
    vm.runInNewContext(`${clearSource}\nthis.clear = clearAllConversations;`, context);
    const pending = context.clear();
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(effects.includes('stop-speech'), choice !== 'decline',
      'clearing history stops active voice playback immediately');
    assert.strictEqual(effects.includes('end-voice'), choice !== 'decline');
    assert.ok(!effects.some(item => Array.isArray(item) && item[0] === 'delete'), 'DELETE must wait for in-flight writes');
    releaseWrites();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(!effects.some(item => Array.isArray(item) && item[0] === 'delete'), 'DELETE must also wait for in-flight creation');
    releaseCreation();
    const outcome = await pending;
    assert.strictEqual(outcome, choice === 'confirm');
    assert.strictEqual(effects.filter(item => item === 'reset-composer').length, choice === 'confirm' ? 1 : 0);
    assert.strictEqual(context.historyClearing, false);
    if (choice === 'confirm') {
      assert.strictEqual(context.currentConversationId, '');
      assert.strictEqual(context.chatHistory.length, 1);
      assert.strictEqual(context.conversationCache.length, 0);
      assert.strictEqual(context.inputEl.value, '');
      assert.strictEqual(context.inputEl.style.height, 'auto');
      const deletion = effects.find(item => item[0] === 'delete');
      assert.strictEqual(deletion[2].method, 'DELETE');
      assert.strictEqual(deletion[2].headers['X-CSRF-Token'], 'csrf');
    } else {
      assert.strictEqual(context.currentConversationId, 'old-chat');
      assert.deepStrictEqual(context.chatHistory, ['old message']);
      assert.strictEqual(context.inputEl.value, 'Unsent old draft');
    }

    if (choice === 'failure') assert.strictEqual(context.historyStatus.textContent, 'Delete unavailable');
    if (choice === 'invalid') assert.match(context.historyStatus.textContent, /no deletion result/);
  }

  const persist = app.match(/^      function persistDurableMessage\([^]*?^      \}/m)[0];
  let releaseReady;
  let writes = 0;
  const persistContext = {
    Promise, String, encodeURIComponent, console,
    nativeConversationMode: false,
    historyClearing: false, historyClearGeneration: 1, browserConversationGeneration: 1,
    historyWriteChain: Promise.resolve(),
    historyReady: new Promise(resolve => { releaseReady = resolve; }),
    ensureConversation: async () => { writes += 1; return 'resurrected'; },
    currentConversationTitle: 'Old', currentConversationId: '', historyHeaders: () => ({}),
    refreshConversationList: async () => [],
    window: { snfxCsrfFetch: async () => { writes += 1; return { ok: true, json: async () => ({}) }; } },
  };
  vm.runInNewContext(`${persist}\nthis.persist = persistDurableMessage;`, persistContext);
  const lateWrite = persistContext.persist('assistant', 'Old Agent/chat/browser reply', {});
  persistContext.historyClearGeneration = 2;
  releaseReady();
  await lateWrite;
  assert.strictEqual(writes, 0, 'Generic queued writes must not recreate cleared history');
  await persistContext.persist('user', 'New chat after clearing', {});
  assert.strictEqual(writes, 2, 'A genuinely new turn must still create and persist normally');

  await testSaveFailureWarnings(app);
  const misleadingSaveWarning = app.replace(
    "warning.textContent = 'A message could not be saved. Keep a copy before leaving this chat.';",
    "warning.textContent = 'Saved';"
  );
  assert.notStrictEqual(misleadingSaveWarning, app, 'Warning mutation must change the actual source');
  await assert.rejects(testSaveFailureWarnings(misleadingSaveWarning), /could not be saved/);
  const refreshClaimsSaveFailure = app.replace('if (messageSaved || clearGeneration', 'if (clearGeneration');
  assert.notStrictEqual(refreshClaimsSaveFailure, app, 'Save-stage mutation must change the actual source');
  await assert.rejects(testSaveFailureWarnings(refreshClaimsSaveFailure), /Only the affected current chat/);

  async function testSaveFailureWarnings(app) {
    const persist = app.match(/^      function persistDurableMessage\([^]*?^      \}/m)[0];
    for (const outcome of ['401', 'network', 'success', 'refresh-failed', 'new-chat', 'cleared']) {
      const warnings = [];
      const calls = [];
      const logs = [];
      let releaseSave;
      const context = {
        Promise, String, encodeURIComponent,
        nativeConversationMode: false,
        console: { warn: (...args) => logs.push(args) },
        historyClearing: false, historyClearGeneration: 1, browserConversationGeneration: 1,
        historyWriteChain: Promise.resolve(), historyReady: Promise.resolve(),
        currentConversationTitle: 'Synthetic', currentConversationId: 'synthetic',
        ensureConversation: async () => 'synthetic',
        historyHeaders: () => ({}), refreshConversationList: async () => {
          if (outcome === 'refresh-failed') throw new Error('List refresh failed after save');
          return [];
        },
        document: { createElement: () => ({ attributes: {}, setAttribute(key, value) { this.attributes[key] = value; } }) },
        messagesEl: {
          querySelector: () => warnings[0] || null,
          appendChild: node => warnings.push(node),
        },
        window: { snfxCsrfFetch: async (url, options) => {
          calls.push([url, options]);
          if (outcome === 'network') throw new Error('Connection lost');
          if (outcome === 'new-chat' || outcome === 'cleared') {
            await new Promise(resolve => { releaseSave = resolve; });
          }
          const saved = outcome === 'success' || outcome === 'refresh-failed';
          return { ok: saved, status: saved ? 201 : 401, json: async () => ({}) };
        } },
      };
      vm.runInNewContext(`${persist}\nthis.persist = persistDurableMessage;`, context);
      const saving = context.persist('assistant', 'Synthetic answer', {});
      if (outcome === 'new-chat' || outcome === 'cleared') {
        await new Promise(resolve => setImmediate(resolve));
        assert.strictEqual(typeof releaseSave, 'function', 'Control must reach the in-flight save');
        if (outcome === 'new-chat') context.browserConversationGeneration += 1;
        else { context.historyClearGeneration += 1; context.historyClearing = true; }
        releaseSave();
      }
      await saving;
      assert.strictEqual(calls.length, 1, 'Failed saves must not replay automatically');
      assert.strictEqual(logs.length, outcome === 'success' ? 0 : 1);
      assert.strictEqual(warnings.length, outcome === '401' || outcome === 'network' ? 1 : 0,
        'Only the affected current chat should display a failed-save warning');
      if (warnings.length) {
        assert.match(warnings[0].textContent, /could not be saved.*Keep a copy/);
        assert.strictEqual(warnings[0].attributes.role, 'alert');
        assert.strictEqual(warnings[0].attributes['data-frost-history-write-error'], '');
        await context.persist('assistant', 'Another synthetic answer', {});
        assert.strictEqual(warnings.length, 1, 'Repeated failures must not flood the transcript');
      }
    }
  }

  const cancelSource = app.match(/^      function createAgentTaskCancelControl\([^]*?^      \}/m)[0];
  const csrfStart = app.indexOf('  (function initCsrfRuntime() {');
  const csrfEnd = app.indexOf('\n  // ---- LOGIN MODAL', csrfStart);
  assert(csrfStart > 0 && csrfEnd > csrfStart);
  const csrfSource = app.slice(csrfStart, csrfEnd);
  for (const outcome of ['accepted', 'error', 'decline']) {
    const nodes = [];
    const calls = [];
    const context = {
      JSON, Error, encodeURIComponent,
      document: { createElement(tag) {
        const node = { tag, append() {}, addEventListener(_type, handler) { this.click = handler; } };
        nodes.push(node); return node;
      } },
      window: {
        confirm: () => outcome !== 'decline',
        snfxCsrfToken: () => 'csrf',
        async snfxCsrfFetch(url, init) {
          calls.push([url, init]);
          return { ok: outcome !== 'error', json: async () => ({
            task: { id: alice.id, status: 'cancellation_requested' }, error: 'Cancellation denied',
          }) };
        },
      },
    };
    vm.runInNewContext(`${cancelSource}\nthis.create = createAgentTaskCancelControl;`, context);
    const task = { id: alice.id };
    let reconciled = 0;
    context.create(task, () => { reconciled += 1; });
    task.id = bob.id;
    nodes.find(node => node.tag === 'button').click();
    await new Promise(resolve => setImmediate(resolve));
    if (outcome !== 'decline') {
      assert.strictEqual(calls[0][0], '/api/frost/tasks/' + alice.id + '/cancel');
      assert.deepStrictEqual(JSON.parse(calls[0][1].body), {}, 'Task Cancel must not be confused with approval cancellation');
      assert.strictEqual(calls[0][1].headers['X-CSRF-Token'], 'csrf');
      assert.match(nodes.find(node => node.tag === 'span').textContent,
        outcome === 'accepted' ? /cancellation requested/ : /Cancellation denied/);
    } else assert.strictEqual(calls.length, 0);
    assert.strictEqual(reconciled, outcome === 'accepted' ? 1 : 0);
  }

  const approvalSource = app.match(/^          function decideVisibleApproval\([^]*?^          \}/m)[0];
  for (const decision of ['approve', 'cancel']) {
    const calls = [];
    const context = {
      JSON, Error, Headers, encodeURIComponent,
      task: { id: alice.id }, window: {},
      fetch: async (url, options) => {
        calls.push([url, options]);
        return new Response(JSON.stringify(url === '/api/csrf'
          ? { token: 'fresh-csrf' } : { task: { id: alice.id, status: 'queued' } }), { status: 200 });
      },
    };
    const authSessionSource = fs.readFileSync(path.join(__dirname, '../public/js/authSession.js'), 'utf8');
    vm.runInNewContext(`${authSessionSource}\n${csrfSource}\n${approvalSource}\nthis.decide = decideVisibleApproval;`, context);
    await context.decide({
      approvalId: 'approval', actionId: 'action', revision: 2, fingerprint: 'frozen',
    }, decision);
    assert.deepStrictEqual(calls.map(call => call[0]), [
      '/api/csrf', '/api/frost/tasks/' + alice.id + '/' + decision,
    ], 'The actual approval path must initialize CSRF through the shared runtime, not a phantom helper');
    assert.strictEqual(calls[1][1].headers.get('X-CSRF-Token'), 'fresh-csrf');
    assert.deepStrictEqual(JSON.parse(calls[1][1].body), {
      approvalId: 'approval', actionId: 'action', revision: 2, fingerprint: 'frozen',
    });
  }

  const cancellations = [];
  const agentRouter = createAgentRouter({
    repository: {}, readIntegrations: () => ({}), audit() {},
    service: { cancelTask: async (id, owner) => {
      cancellations.push([id, owner]);
      return owner === 'alice' ? { ok: true, task: { id, status: 'cancelled' } }
        : { ok: false, status: 404, error: 'Task not found' };
    } },
  });
  const cancelHandler = agentRouter.stack.find(layer => layer.route && layer.route.path === '/tasks/:taskId/cancel').route.stack[0].handle;
  for (const owner of ['alice', 'bob']) {
    const result = response();
    await cancelHandler({ params: { taskId: alice.id }, session: { username: owner }, body: { owner: 'alice' } },
      result, error => { throw error; });
    assert.strictEqual(result.code, owner === 'alice' ? 200 : 404);
  }
  assert.deepStrictEqual(cancellations, [[alice.id, 'alice'], [alice.id, 'bob']]);
  await testLateDirectResponses(app);
  await testAgentWidgetCancellation();
  await testVoiceAgentLifetime(app);
  const earlyVoiceCompletion = app.replace('? voiceTaskCompletion : taskPromise;', '? Promise.resolve(null) : taskPromise;');
  assert.notStrictEqual(earlyVoiceCompletion, app, 'Early-completion mutation must change the actual source');
  await assert.rejects(testVoiceAgentLifetime(earlyVoiceCompletion),
    /Voice abort owner must remain pending after task acceptance/);
  testLateRouting(app);
  testLateVoiceResponses();
  console.log('  ok  owner-scoped clear, confirmation/error/late-write controls and immutable Agent cancellation');
}

async function testVoiceAgentLifetime(app) {
  const source = app.match(/^      function doOpenclawTurn\([^]*?^      \}/m)[0];
  for (const outcome of ['completed', 'failed', 'cancelled', 'interrupted', 'creation-failed', 'text', 'native', 'reattached', 'unknown-admission']) {
    const calls = [];
    let savedMessages = 0;
    let recovery;
    let interrupted;
    const task = { id: 'owned-task', status: 'queued', agent_id: 'main', runtime_id: 'openclaw',
      repository_context: { nativeAgent: { origin: 'openclaw-native-v1' } } };
    const node = () => ({ appendChild() {}, replaceChildren() {}, append() {}, addEventListener() {},
      updateTask() {},
      innerHTML: '', textContent: '' });
    const context = {
      assistantText: require('../public/js/frost/persona').displayText,
      Promise, JSON, Error, AbortSignal, encodeURIComponent, fetch, EventSource: function() {},
      setTimeout() { return 1; }, clearTimeout() {},
      historyClearGeneration: 0, browserConversationGeneration: 0,
      currentConversationId: 'conversation', currentProvider: 'openclaw',
      selectedOpenclawModel: '', experience: 'chat',
      openclawModelError: '', openclawModelEntries: [],
      codeModelError: '', codeModelEntries: [],
      nativeConversationReadOnly: outcome === 'reattached', nativeModelWriteError: false, currentNativeAgentId: 'main', nativeAgents: [],
      openclawConfigured: outcome !== 'reattached', chatInFlight: false, isStreaming: false,
      historyWriteChain: Promise.resolve(), chatHistory: [], lifecycleProjector: null,
      chatTurnRegistry: { save() {}, remove() {} },
      sendBtn: {}, document: { createElement: node }, appendMessage: node,
      showTyping() {}, hideTyping() {}, appendExecutionVisibility() {},
      agentTaskVisibility: () => ({ agentId: 'main' }), delegatedAgentLabel: () => 'Frost',
      resolveAgentTaskOwner: () => ({ id: 'main' }),
      explicitAgentTaskExecution: () => null,
      publishRequestPath: () => ({ id: 'request' }), updateRequestPath() {},
      formatMarkdown: value => value, createAgentTaskCancelControl: node,
      persistDurableMessage() { savedMessages++; },
      createNativeTurnId: () => 'turn-id', nativeComposer: { commit() {} }, inputEl: { value: '', style: {} },
      beginClientTurn(cancel) {
        const turn = { interrupted: false };
        interrupted = () => { turn.interrupted = true; cancel(); };
        return turn;
      },
      endChatTurn() { context.chatInFlight = false; },
      window: {
        SNFXNativeAgentModeEnabled: true, SNFXNativeReplyMedia: { append() {} },
        SNFXNativeExecutionDetails: { append: () => ({ finishLive() {}, appendChild() {} }) },
        SNFXChatHistoryState: { buildAgentTaskObjective: (_history, objective) => objective },
        snfxCsrfToken: () => 'csrf',
        async snfxCsrfFetch(url, init) {
          calls.push({ url, init });
          if (outcome === 'unknown-admission') throw new Error('Connection lost after submission');
          return { ok: outcome !== 'creation-failed',
            json: async () => ({ task: url.endsWith('/cancel')
              ? { ...task, status: 'cancelled' } : task, error: 'Creation denied' }) };
        },
        SNFXAgentTaskRecovery: { createChatTurnLookup(options) {
          return { start() { options.onFound(task); }, stop() {} };
        }, create(options) {
          recovery = options;
          return { start() { return this; }, reconcile() {} };
        } },
      },
    };
    vm.runInNewContext(`${source}\nthis.run = doOpenclawTurn;`, context);
    let settled = false;
    const pending = context.run('Public read-only fixture', ['text', 'reattached', 'unknown-admission'].includes(outcome) ? 'text' : 'voice',
      'openclaw', undefined, outcome === 'reattached'
        ? { recoveredTask: task, acknowledgementElement: node() } : undefined).then(() => { settled = true; });
    await new Promise(resolve => setImmediate(resolve));
    if (['creation-failed', 'text', 'reattached', 'unknown-admission'].includes(outcome)) {
      assert.strictEqual(settled, true, 'Creation failure and text dispatch must not acquire a voice lifetime');
      if (outcome === 'creation-failed') assert.strictEqual(context.chatInFlight, false);
      else {
        if (outcome === 'reattached') {
          recovery.onSnapshot({ ...task, native_pending_approvals: [{
            nativeOwner: true, summary: 'Owner approval required', actions: ['approve', 'deny'],
          }] });
          assert.equal(calls.length, 0, 'restoring approval controls cannot approve or dispatch an effect');
        }
        recovery.onTerminal({ ...task, status: 'completed' });
        if (outcome === 'reattached') assert.equal(calls.length, 0,
          'reattaching the original task must not submit or cancel an action');
        if (outcome === 'unknown-admission') assert.equal(calls.length, 1,
          'unknown admission must recover the original task without resubmitting');
      }
    } else {
      assert.strictEqual(settled, false, 'Voice abort owner must remain pending after task acceptance');
      if (outcome === 'interrupted') {
        interrupted();
        await pending;
        await new Promise(resolve => setImmediate(resolve));
        assert.strictEqual(calls.filter(call => call.url.endsWith('/cancel')).length, 1);
        assert.strictEqual(calls[1].url, '/api/frost/tasks/owned-task/cancel');
        assert.strictEqual(calls[1].init.method, 'POST');
        recovery.onTerminal({ ...task, status: 'cancelled' });
      } else {
        recovery.onTerminal({ ...task, status: outcome === 'native' ? 'completed' : outcome });
        await pending;
        assert.strictEqual(calls.length, 1, 'Terminal completion must not request cancellation');
        assert.strictEqual(savedMessages, 0, 'native history is server-owned; the browser persists nothing');
      }
      assert.strictEqual(settled, true);
      assert.strictEqual(context.chatInFlight, false);
    }
  }
}

async function testAgentWidgetCancellation() {
  const frost = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js'), 'utf8');
  const activitySource = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'nativeActivity.js'), 'utf8');
  const { nativeApprovalPending, nativeTaskPresentation } = await import(
    `data:text/javascript;base64,${Buffer.from(activitySource).toString('base64')}`);
  const refresh = frost.match(/^    async function refreshAgentTasks\(\) \{[^]*?^    \}/m)[0];
  const render = frost.match(/^    function renderAgentTasks\(allTasks, scope\) \{[^]*?^    \}/m)[0];
  const helpers = ['taskAttentionGroup', 'taskStatusTone', 'limitAgentTaskGroups', 'terminalTaskSignature']
    .map(name => frost.match(new RegExp(`^    function ${name}\\([^]*?^    \\}`, 'm'))[0]).join('\n');
  const taskIds = [];
  function node() { return { append() {}, appendChild() {}, replaceChildren() {},
    setAttribute() {}, addEventListener() {}, dataset: {} }; }
  const context = {
    AGENT_TASK_ENTRY_LIMIT: 12, agentTasksList: node(), agentTasksSummary: node(),
    agentTasksGeneration: 0, agentTasksSnapshot: [], agentTasksAccountScope: 'alice',
    layoutStore: { accountScope: 'alice' }, clearAgentTasksButton: null,
    hiddenAgentTaskSignatures: () => new Set(),
    nativeRequestView: null, nativeActivityEnabled: false,
    nativeApprovalPending, nativeTaskPresentation,
    approvalReceiptView: { refresh() {} },
    agentTaskFlow: { element: node(), update() {}, unavailable() {} },
    document: { createElement: node, createElementNS: node }, statusDot: node,
    fetch: async () => ({ ok: true, json: async () => ({ tasks:
      ['queued', 'running', 'waiting_for_approval', 'cancellation_requested', 'completed', 'failed', 'cancelled']
        .map(status => ({ id: status, status, title: status })) }) }),
    window: { _frostCreateAgentTaskCancelControl(task, reconcile) {
      assert.strictEqual(typeof reconcile, 'function');
      taskIds.push(task.id); return node();
    } },
  };
  vm.runInNewContext(`${helpers}\n${render}\n${refresh}\nthis.refresh = refreshAgentTasks;`, context);
  await context.refresh();
  assert.deepStrictEqual(taskIds.sort(), ['cancellation_requested', 'queued', 'running', 'waiting_for_approval'],
    'Actual Agent widget must offer shared task cancellation for active states, never terminal states');
}

function testLateRouting(app) {
  const source = app.match(/^      function sendMessage\(\) \{[^]*?^      \}/m)[0];
  for (const mode of ['agent', 'direct']) {
    for (const blocked of ['none', 'clearing', 'streaming', 'unconfirmed']) {
      const dispatches = [];
      const context = {
        historyClearing: blocked === 'clearing', isStreaming: blocked === 'streaming',
        chatTurnLookups: { size: blocked === 'unconfirmed' ? 1 : 0 },
        inputEl: { value: 'Look up information', style: {} }, sendBtn: {},
        interactionMode: mode, chatHistory: [], experience: 'chat',
        nativeComposer: { prepare: () => [] }, beginHandoffChatSubmission: () => () => {},
        appendMessage() {}, persistDurableMessage() {},
        doOpenclawTurn: (...args) => { dispatches.push(args.slice(0, 3)); return Promise.resolve(); },
      };
      vm.runInNewContext(`${source}\nthis.send = sendMessage;`, context);
      context.send();
      assert.deepStrictEqual(dispatches, blocked === 'none' ? [['Look up information', 'text', 'openclaw']] : [],
        'A typed turn is exactly one native dispatch and never starts during a clear or another turn');
    }
  }
}
function testLateVoiceResponses() {
  const frost = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'Frost.js'), 'utf8');
  const start = frost.indexOf('    onTranscript: (text, options) => {');
  const end = frost.indexOf('    onError:', start);
  assert(start >= 0 && end > start, 'Voice callbacks must be available to exercise');
  const source = frost.slice(start, end);
  assert.ok(source.includes('onResponseComplete:'));
  const effects = [];
  let generation = 0;
  const context = {
    voiceHistoryClearGeneration: 0, panel: { querySelector: () => ({ contains: () => true }) }, VOICE_CONFIG: {},
    _currentExecutionMetadata: null,
    _currentAssistantMsg: { querySelector: () => ({ textContent: 'A recovered result' }) },
    parseWidgetCommand: () => true,
    appendMessageToChat: () => effects.push('message'),
    appendDeltaToChat: () => effects.push('delta'),
    window: {
      _frostHistoryClearGeneration: () => generation,
      _frostPersistChatMessage: () => effects.push('persist'),
      SNFXUpdateRequestPath() {}, _frostSetVisualState() {},
    },
  };
  const callbacks = vm.runInNewContext(`({${source}})`, context);
  callbacks.onTranscript('Old voice turn');
  effects.length = 0;
  generation++;
  callbacks.onResponse('Old delta');
  callbacks.onResponseComplete('Old completion');
  callbacks.onInterrupted();
  assert.deepStrictEqual(effects, [], 'Old Talk callbacks must not render or persist after clearing');
  callbacks.onTranscript('New voice turn');
  callbacks.onResponse('New delta');
  callbacks.onResponseComplete('New completion');
  assert.deepStrictEqual(effects, ['message', 'persist', 'delta', 'persist'],
    'A new Talk turn after clearing must retain normal rendering and persistence');
  effects.length = 0;
  callbacks.onTranscript('A durable Talk request', { durableTalk: true });
  callbacks.onResponse('A recovered result');
  callbacks.onResponseComplete('A recovered result', { durableTalk: true });
  assert.deepStrictEqual(effects, ['message', 'delta'],
    'Durable Talk turns must not be written to whichever Chat conversation is selected');
  generation = null;
  callbacks.onTranscript('Voice arrived during deletion');
  effects.length = 0;
  generation = 2;
  callbacks.onResponseComplete('Response from the deletion window');
  assert.deepStrictEqual(effects, [], 'A Talk turn admitted during clearing must not resurrect history afterward');
}

async function testLateDirectResponses(app) {
  const source = app.match(/^      function doChatInner\(turn, controller, voiceOptions\) \{[^]*?^      \}/m)[0];
  const statusSource = app.match(/^      function stripAssistantStatusBlocks\(text\) \{[^]*?^      \}/m)[0];
  for (const phase of ['before-response', 'during-stream', 'new-turn']) {
    const effects = [];
    let releaseResponse;
    let releaseChunk;
    let reads = 0;
    const reader = { read() {
      reads += 1;
      if (reads === 1 && phase !== 'before-response') {
        return new Promise(resolve => { releaseChunk = resolve; });
      }
      return Promise.resolve({ done: reads > 1, value: 'discard me' });
    } };
    const context = {
      console, Promise, JSON, Number, Math, Date, Intl,
      historyClearGeneration: 0, currentModel: 'local', currentProvider: 'local',
      pendingMcpTurnRoute: null, directCapabilityDefaults: [], isMcpEnabled: false,
      chatHistory: [{ role: 'user', content: 'Old prompt' }], searchContextEntries: [],
      isStreaming: true, performance: { now: () => 0 }, modelSelect: {},
      showTyping() {}, hideTyping() {},
      isExplicitHomeAssistantControlRequest: () => false,
      resolveHomeAssistantControlProvider: () => '',
      fetch: () => new Promise(resolve => { releaseResponse = resolve; }),
      readExecutionVisibility: () => null, readRagSources: () => [],
      lifecycleProjector: null, updateRequestPath() {},
      appendMessage: () => ({ innerHTML: '', textContent: '' }),
      appendExecutionVisibility() {}, appendRagCitations() {},
      persistDurableMessage: () => effects.push('persist'),
      endChatTurn: () => effects.push('end'), recordActivity() {},
      formatMarkdown: text => text, messagesEl: {},
      setInterval: () => 1, clearInterval() {}, setTimeout() {},
      document: { dispatchEvent: () => effects.push('speak') },
      CustomEvent: function() {},
      window: {
        _frostSetSpeaking() {}, _frostSetAudioLevel() {},
        SNFXTime: { preferences: { siteTimeZone: 'UTC' } },
        FrostChatStream: { createChatStreamParser: callbacks => ({
          push: value => callbacks.onDelta(value), finish() {},
        }) },
      },
    };
    vm.runInNewContext(`${statusSource}\n${source}\nthis.run = doChatInner;`, context);
    context.run({ interrupted: false }, { signal: undefined });
    if (phase === 'before-response') context.historyClearGeneration += 1;
    releaseResponse({ ok: true, headers: { get: () => null },
      body: { getReader: () => reader, cancel() { throw new Error('Must not cancel external execution'); } } });
    await new Promise(resolve => setImmediate(resolve));
    if (phase !== 'before-response') {
      if (phase === 'during-stream') context.historyClearGeneration += 1;
      releaseChunk({ done: false, value: 'old reply' });
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.strictEqual(reads, 2, 'Discarded streams must drain to done, not loop forever or abort effects');
    assert.deepStrictEqual(effects, phase === 'new-turn' ? ['persist', 'end', 'speak'] : [],
      'Old Direct responses must neither persist/speak nor release the new turn');
    assert.strictEqual(context.chatHistory.length, phase === 'new-turn' ? 2 : 1);
  }
}

async function testRealOwnerClear() {
  const { PGlite } = require('@electric-sql/pglite');
  const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
  const db = new PGlite({ extensions: { uuid_ossp } });
  try {
    await db.waitReady;
    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8'));
    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', '002_auth_audit.sql'), 'utf8'));
    const query = async (sql, params) => {
      const result = await db.query(sql, params);
      return { ...result, rowCount: result.affectedRows };
    };
    const repository = createChatHistoryRepository({
      query,
      connect: async () => ({ query, release() {} }),
    });
    const alice = await repository.create('alice', { title: 'Erase me' });
    const bob = await repository.create('bob', { title: 'Keep me' });
    const localConversation = await repository.create('alice', {
      title: 'Local only', mode: 'agent', provider: 'openclaw', model: 'vllm/local-fixture',
    });
    assert.strictEqual((await repository.get('alice', localConversation.id)).model, 'vllm/local-fixture');
    assert.strictEqual(await repository.get('bob', localConversation.id), null);
    const cloudConversation = await repository.create('alice', {
      title: 'Cloud only', mode: 'agent', provider: 'openclaw', model: 'github-copilot/gpt-5-mini',
    });
    assert.strictEqual((await repository.get('alice', cloudConversation.id)).model, 'github-copilot/gpt-5-mini');
    assert.strictEqual((await repository.get('alice', alice.id)).model, '', 'Other conversations remain in Auto');
    assert.strictEqual((await repository.get('bob', bob.id)).model, '', 'Other accounts remain in Auto');
    assert.strictEqual(await repository.update('bob', localConversation.id, {
      title: 'Not mine', mode: 'agent', provider: 'openclaw', model: '',
    }), null);
    await repository.update('alice', localConversation.id, {
      title: 'Auto again', mode: 'agent', provider: 'openclaw', model: '',
    });
    assert.strictEqual((await repository.get('alice', localConversation.id)).model, '');
    assert.strictEqual((await repository.get('alice', cloudConversation.id)).model, 'github-copilot/gpt-5-mini');
    for (const model of [null, 12, '../bad', 'vllm/../local-fixture']) {
      await assert.rejects(repository.create('alice', { mode: 'agent', provider: 'openclaw', model }));
    }
    await repository.append('alice', alice.id, { role: 'user', content: 'Old history' });
    await repository.append('bob', bob.id, { role: 'user', content: 'Other user history' });
    await db.query(`INSERT INTO frost_agent_tasks
      (owner, title, objective, runtime_id, agent_id, correlation_id)
      VALUES ('alice', 'Keep task', 'Read-only check', 'openclaw', 'grid', $1)`, [alice.id]);
    await db.query("INSERT INTO audit_log (username, action) VALUES ('alice', 'keep-record')");
    assert.deepStrictEqual(await repository.clear('alice'), { deleted: 3 });
    assert.strictEqual(await repository.get('alice', alice.id), null);
    assert.strictEqual((await repository.get('bob', bob.id)).messages.length, 1);
    const remaining = await db.query('SELECT owner FROM frost_chat_messages');
    assert.deepStrictEqual(remaining.rows, [{ owner: 'bob' }]);
    assert.deepStrictEqual((await db.query('SELECT title FROM frost_agent_tasks')).rows,
      [{ title: 'Keep task' }]);
    assert.deepStrictEqual((await db.query('SELECT action FROM audit_log')).rows,
      [{ action: 'keep-record' }]);
    assert.strictEqual(await repository.append('alice', alice.id,
      { role: 'assistant', content: 'Late result must not resurrect chat' }), null);
    assert.deepStrictEqual(await repository.clear('alice'), { deleted: 0 });
    const fresh = await repository.create('alice', { title: 'Fresh chat' });
    assert.strictEqual((await repository.get('alice', fresh.id)).messages.length, 0);
    console.log('ok  real disposable PostgreSQL owner erase, FK cascade, late-write rejection and fresh-chat controls');
  } finally {
    await db.close();
  }
}

async function testNativeRootRecovery() {
  const crypto = require('crypto');
  const { PGlite } = require('@electric-sql/pglite');
  const { uuid_ossp } = require('@electric-sql/pglite/contrib/uuid_ossp');
  const db = new PGlite({ extensions: { uuid_ossp } });
  let connection = Promise.resolve();
  const pool = {
    query: (sql, params) => db.query(sql, params),
    async connect() {
      const previous = connection;
      let release;
      connection = new Promise(resolve => { release = resolve; });
      await previous;
      return { query: (sql, params) => db.query(sql, params), release };
    },
  };
  const repository = createChatHistoryRepository(pool);
  const answer = 'CEDAR-5821 stored for this conversation.';
  async function fixture(changes = {}) {
    const conversation = await repository.create('alice', { mode: 'agent' });
    const id = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const turnId = crypto.randomUUID();
    await db.query(
      `INSERT INTO frost_agent_tasks
        (id, owner, title, objective, runtime_id, agent_id, correlation_id, repository_context,
         status, result_summary, error_code)
       VALUES ($1, 'alice', 'Native root', 'Private input', 'openclaw', 'main', $2, $3::jsonb,
         'completed', $4, NULL)`,
      [id, turnId, JSON.stringify({ nativeAgent: { origin: 'openclaw-native-v1',
        conversationId: conversation.id, runId,
        ...(changes.background ? { executionMode: 'background' } : {}) } }), changes.answer ?? answer],
    );
    const run = await db.query(
      `INSERT INTO frost_agent_runs (task_id, runtime_id, status, result_summary, completed_at)
       VALUES ($1, 'openclaw', $2, $3, '2026-10-20T10:01:00Z') RETURNING id`,
      [id, changes.status || 'completed', changes.answer ?? answer],
    );
    if (changes.template) {
      const source = changes.template === true ? 'greeting-template-v1' : changes.template;
      await db.query(
        `UPDATE frost_agent_tasks SET repository_context = jsonb_set(repository_context, '{answerSource}',
         $2::jsonb) WHERE id = $1`, [id, JSON.stringify(source)]);
      await db.query(
        `INSERT INTO frost_agent_events (task_id, event_type, safe_summary, metadata)
         VALUES ($1, 'task.template_answer', 'Local greeting template', $2::jsonb)`,
        [id, JSON.stringify({ runId: changes.eventTaskRunId || run.rows[0].id, reservedRunId: changes.eventRunId || runId,
          answerSource: changes.eventSource || source })]);
    } else if (!changes.missingEvent) await db.query(
      `INSERT INTO frost_agent_events (task_id, event_type, safe_summary, metadata)
       VALUES ($1, 'task.native_projection', 'Observed root', $2::jsonb)`,
      [id, JSON.stringify({ nativeSubmission: { state: changes.submission || 'terminal',
        runId: changes.eventRunId || runId } })],
    );
    return { conversation, id, runId, turnId };
  }
  try {
    await db.exec(fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8'));
    {
      const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8')
        .match(/^async function readChatDialogue\([^]*?^\}/m)[0];
      const scope = { dal: { getPool: () => pool } };
      vm.runInNewContext(`${source}\nthis.read = readChatDialogue;`, scope);
      const conversation = await repository.create('alice', { mode: 'agent' });
      const id = crypto.randomUUID(), turnId = crypto.randomUUID(), runId = crypto.randomUUID();
      await db.query(`INSERT INTO frost_agent_tasks
        (id, owner, title, objective, runtime_id, agent_id, correlation_id, repository_context, status)
        VALUES ($1, 'alice', 'Chat', 'Private question', 'openclaw', 'frost', $2, $3::jsonb, 'running')`,
      [id, turnId, JSON.stringify({ nativeAgent: { origin: 'openclaw-native-v1',
        binding: 'native-chat-turn-v1', conversationId: conversation.id, runId } })]);
      await db.query(`INSERT INTO frost_agent_events (task_id, event_type, safe_summary, metadata)
        VALUES ($1, 'task.answer_delta', '', $2::jsonb)`,
      [id, JSON.stringify({ holding: true, text: 'Still working.', runtimeRunId: runId })]);
      const pending = await scope.read('alice', conversation.id);
      assert.equal(pending.messages.length, 2);
      assert.equal(pending.messages[1].content, 'Still working.');
      assert.equal(pending.messages[1].metadata.turnId, turnId);
      assert.equal(pending.messages[1].metadata.nativePendingRoot, true);
      assert.equal((await scope.read('bob', conversation.id)).messages.length, 0);
      const fabricRepo = require('../migrate/agentFabricRepository').createAgentFabricRepository(pool);
      assert.equal((await fabricRepo.getChatTurnByCorrelation('alice', conversation.id, turnId)).objective, 'Private question');
      assert.equal(await fabricRepo.getChatTurnByCorrelation('bob', conversation.id, turnId), null);
      assert.equal(await fabricRepo.getChatTurnByCorrelation('alice', crypto.randomUUID(), turnId), null);
      await db.query("UPDATE frost_agent_tasks SET status='completed', result_summary='Final answer' WHERE id=$1", [id]);
      const done = await scope.read('alice', conversation.id);
      assert.equal(done.messages[1].content, 'Final answer');
      assert.equal(done.messages[1].metadata.turnId, turnId);
      assert.equal(done.messages[1].metadata.nativePendingRoot, undefined);
      const nativeConversation = await repository.bindNative('alice', {
        agentId: 'frost', key: 'agent:frost:fixture-talk', sessionId: crypto.randomUUID(), title: 'Talk',
      });
      assert(nativeConversation.native_session_key, 'the real native-conversation path has a bound session');
      const talkId = crypto.randomUUID(), talkTurn = crypto.randomUUID();
      const talkContext = { nativeAgent: { origin: 'openclaw-native-v1', executionMode: 'background',
        conversationId: nativeConversation.id, runId: crypto.randomUUID(), envelope: { experience: 'chat' },
        talkTranscript: 'My current request',
        talkRecovery: { conversationId: crypto.randomUUID(), nativeConversationId: nativeConversation.id,
          turnId: talkTurn } } };
      await db.query(`INSERT INTO frost_agent_tasks
        (id, owner, title, objective, runtime_id, agent_id, correlation_id, repository_context, status, result_summary)
        VALUES ($1, 'alice', 'Talk', 'Previous owner turn: private history\\nCurrent owner turn: My current request',
          'openclaw', 'frost', $2, $3::jsonb, 'completed', 'Final Talk answer')`,
      [talkId, talkTurn, JSON.stringify(talkContext)]);
      assert.deepEqual(await repository.recoverNativeAnswers('alice', nativeConversation.id), [],
        'bound native conversations do not use the legacy message recovery path');
      const afterCrash = await scope.read('alice', nativeConversation.id);
      assert.equal(afterCrash.messages.length, 2, 'the task ledger restores the turn after a client crash');
      assert.equal(afterCrash.messages[0].content, 'My current request');
      assert.equal(afterCrash.messages[1].content, 'Final Talk answer');
      assert.equal(afterCrash.messages[1].metadata.taskId, talkId);
      assert.equal((await scope.read('bob', nativeConversation.id)).messages.length, 0);
      assert.equal((await scope.read('alice', crypto.randomUUID())).messages.length, 0);
      await db.query("UPDATE frost_agent_tasks SET status='running', result_summary=NULL WHERE id=$1", [talkId]);
      const pendingTalk = await scope.read('alice', nativeConversation.id);
      assert.equal(pendingTalk.messages[1].metadata.talkPending, true);
      assert.equal(pendingTalk.messages[1].metadata.nativePendingRoot, undefined,
        'Talk recovery must not use the foreground-only Chat lookup');
      await db.query(`UPDATE frost_agent_tasks SET repository_context = $2::jsonb WHERE id = $1`,
        [talkId, JSON.stringify({ nativeAgent: { ...talkContext.nativeAgent, talkRecovery: {
          ...talkContext.nativeAgent.talkRecovery, nativeConversationId: crypto.randomUUID(),
        } } })]);
      assert.equal((await scope.read('alice', nativeConversation.id)).messages.length, 0,
        'foreign-conversation task evidence is never projected');
    }
    const template = await fixture({ template: true, answer: 'Hallo!' });
    const recoveredTemplate = await repository.get('alice', template.conversation.id);
    assert.equal(recoveredTemplate.messages[0].content, 'Hallo!');
    assert.equal(recoveredTemplate.messages[0].metadata.answerSource, 'greeting-template-v1');
    assert.equal(recoveredTemplate.messages[0].metadata.runtimeId, 'athena-template');
    assert.equal(recoveredTemplate.messages[0].metadata.nativeRootResponse, undefined);
    assert.equal(recoveredTemplate.messages[0].metadata.nativeRunId, undefined);
    for (const source of ['keeper-recall-template', 'keeper-recall-unknown', 'keeper-recall-unavailable',
      'weather-fast-path', 'household-fast-path', 'clock-fast-path', 'mail-read-fast-path',
      'todo-read-fast-path', 'day-summary-fast-path']) {
      const local = await fixture({ template: source, answer: 'Fixture answer' });
      const recovered = await repository.get('alice', local.conversation.id);
      assert.equal(recovered.messages[0].metadata.answerSource, source);
      assert.equal(recovered.messages[0].metadata.runtimeId, 'athena-template');
      assert.equal(recovered.messages[0].metadata.nativeRunId, undefined);
    }
    const wrongSource = await fixture({ template: 'keeper-recall-template', eventSource: 'weather-fast-path' });
    assert.equal((await repository.get('alice', wrongSource.conversation.id)).messages.length, 0);
    assert.deepEqual(await repository.recoverNativeAnswers('bob', template.conversation.id), []);
    const badTemplate = await fixture({ template: true, eventRunId: crypto.randomUUID(), answer: 'Hallo!' });
    assert.equal((await repository.get('alice', badTemplate.conversation.id)).messages.length, 0);
    const wrongTaskRun = await fixture({ template: true, eventTaskRunId: crypto.randomUUID(), answer: 'Hallo!' });
    assert.equal((await repository.get('alice', wrongTaskRun.conversation.id)).messages.length, 0);
    const conflicting = await fixture({ template: true, answer: 'Hallo!' });
    await db.query(
      `INSERT INTO frost_agent_events (task_id, event_type, safe_summary, metadata)
       VALUES ($1, 'task.native_projection', 'Observed root', $2::jsonb)`,
      [conflicting.id, JSON.stringify({ nativeSubmission: { state: 'terminal', runId: conflicting.runId } })]);
    assert.equal((await repository.get('alice', conflicting.conversation.id)).messages.length, 0,
      'conflicting template and native evidence must not be attributed to either source');
    const background = await fixture({ background: true });
    assert.deepEqual(await repository.recoverNativeAnswers('alice', background.conversation.id), [],
      'background task results stay in their task record, not another native conversation transcript');
    await assert.rejects(repository.append('alice', background.conversation.id, {
      role: 'assistant', content: answer, metadata: { taskId: background.id },
    }), /Authoritative native root answer is unavailable/);
    const original = await fixture();
    await repository.append('alice', original.conversation.id, { role: 'user', content: 'Original request' });
    await db.query("UPDATE frost_chat_messages SET created_at='2026-10-20T10:00:00Z' WHERE conversation_id=$1",
      [original.conversation.id]);
    await repository.append('alice', original.conversation.id, { role: 'user', content: 'Later request' });
    await db.query("UPDATE frost_chat_messages SET created_at='2026-10-20T10:02:00Z' WHERE content='Later request'");
    await db.query("UPDATE frost_agent_tasks SET status='running', error_code='native_delegation_unreconciled' WHERE id=$1",
      [original.id]);
    const reads = await Promise.all([
      repository.get('alice', original.conversation.id),
      repository.recoverNativeAnswers('alice', original.conversation.id),
      repository.append('alice', original.conversation.id, {
        role: 'assistant', content: 'UNTRUSTED cached page text', metadata: { taskId: original.id },
      }),
      repository.get('alice', original.conversation.id),
    ]);
    assert.equal(reads[2].content, answer, 'cached append cannot supply answer authority');
    const restored = await repository.get('alice', original.conversation.id);
    assert.deepStrictEqual(restored.messages.map(message => message.content), ['Original request', answer, 'Later request']);
    const root = restored.messages[1];
    assert.equal(root.id, original.id);
    assert.equal(root.metadata.taskId, original.id);
    assert.equal(root.metadata.turnId, original.turnId);
    assert.equal(root.metadata.nativeRunId, original.runId);
    assert.equal(root.metadata.nativeRootResponse, true);
    assert.equal(new Date(root.created_at).toISOString(), '2026-10-20T10:01:00.000Z');
    assert.equal((await db.query('SELECT status FROM frost_agent_tasks WHERE id=$1', [original.id])).rows[0].status,
      'running', 'persisting a root response never settles the task');
    assert.equal(await repository.get('bob', original.conversation.id), null);
    assert.deepStrictEqual(await repository.recoverNativeAnswers('bob', original.conversation.id), []);
    const other = await repository.create('alice', {});
    await assert.rejects(repository.append('alice', other.id, { role: 'assistant', content: 'Forged',
      metadata: { taskId: original.id } }), /owner or conversation mismatch/);

    const continuationTask = await fixture({ missingEvent: true });
    await db.query("UPDATE frost_agent_tasks SET status='running', error_code='native_continuation_unavailable' WHERE id=$1",
      [continuationTask.id]);
    await db.query("UPDATE frost_agent_runs SET status='running', completed_at=NULL WHERE task_id=$1",
      [continuationTask.id]);
    assert.equal((await repository.get('alice', continuationTask.conversation.id)).messages.length, 0);
    const { createAgentFabricRepository } = require('../migrate/agentFabricRepository');
    const fabricRepository = createAgentFabricRepository(pool);
    await fabricRepository.settleNativeContinuation(continuationTask.id, continuationTask.runId,
      'completed', answer, { status: 'visible', continuationRunId: 'exact-admitted-successor',
        terminalReceipt: { runId: 'exact-admitted-successor' },
        terminalReply: { disposition: 'visible', text: answer } });
    // A fresh reader recovers even if the process stopped before the history callback.
    const recoveredContinuation = await createChatHistoryRepository(pool).get('alice', continuationTask.conversation.id);
    assert.equal(recoveredContinuation.messages.length, 1);
    assert.equal(recoveredContinuation.messages[0].id, continuationTask.id);
    assert.equal(recoveredContinuation.messages[0].content, answer);
    assert.equal(recoveredContinuation.messages[0].metadata.nativeRunId, continuationTask.runId);
    assert.equal(await fabricRepository.settleNativeContinuation(continuationTask.id, continuationTask.runId,
      'completed', answer, { status: 'visible', continuationRunId: 'exact-admitted-successor',
        terminalReceipt: { runId: 'exact-admitted-successor' },
        terminalReply: { disposition: 'visible', text: answer } }), null);
    assert.equal((await repository.get('alice', continuationTask.conversation.id)).messages.length, 1);

    const stockTask = await fixture({ missingEvent: true });
    const stockSession = 'agent:frost:fixture';
    await db.query(`UPDATE frost_agent_tasks SET status='running', error_code='native_continuation_unavailable',
      repository_context = repository_context || $2::jsonb WHERE id=$1`,
    [stockTask.id, JSON.stringify({ nativeAgent: { origin: 'openclaw-native-v1',
      transport: 'openclaw-chat-v1', binding: 'native-chat-turn-v1', conversationId: stockTask.conversation.id,
      runId: stockTask.runId, sessionKey: stockSession } })]);
    await db.query("UPDATE frost_agent_runs SET status='running', completed_at=NULL WHERE task_id=$1", [stockTask.id]);
    const stockProof = {
      status: 'continuation_observed', evidenceSource: 'stock-requester-completion',
      runId: stockTask.runId, sessionKey: stockSession, sessionId: 'physical',
      continuationRunId: 'successor-b', text: answer,
      receipt: { runId: 'successor-b', sessionId: 'physical', terminalDisposition: 'visible' },
      terminalReply: { disposition: 'visible', text: answer },
      delegation: { status: 'settled', attribution: 'native-completion', children: [
        { runId: 'child-a', sessionKey: 'child-session-a', requesterRunId: stockTask.runId,
          continuationRunId: 'successor-a', outcome: 'completed' },
        { runId: 'child-b', sessionKey: 'child-session-b', requesterRunId: 'successor-a',
          continuationRunId: 'successor-b', outcome: 'completed' },
      ] },
    };
    const forged = structuredClone(stockProof);
    forged.delegation.children[1].requesterRunId = 'foreign';
    await assert.rejects(fabricRepository.settleNativeConversation(stockTask.id, stockTask.runId, forged), /exact finalized/);
    const wrongSession = { ...stockProof, sessionKey: 'foreign' };
    assert.equal(await fabricRepository.settleNativeConversation(stockTask.id, stockTask.runId, wrongSession), null);
    await db.query("UPDATE frost_agent_tasks SET status='cancellation_requested' WHERE id=$1", [stockTask.id]);
    assert.equal(await fabricRepository.settleNativeConversation(stockTask.id, stockTask.runId, stockProof), null,
      'a concurrent stop cannot be overwritten by a completed stock answer');
    await db.query("UPDATE frost_agent_tasks SET status='running' WHERE id=$1", [stockTask.id]);
    const captured = await fabricRepository.settleNativeConversation(stockTask.id, stockTask.runId, stockProof);
    assert.equal(captured.status, 'completed');
    assert.equal(captured.result_summary, answer);
    const storedEvidence = await db.query(`SELECT e.metadata->'nativeOutcome' AS outcome, r.status
      FROM frost_agent_events e JOIN frost_agent_runs r ON r.task_id=e.task_id
      WHERE e.task_id=$1 AND e.event_type='task.native_projection'`, [stockTask.id]);
    assert.equal(storedEvidence.rows.length, 1);
    assert.deepEqual(storedEvidence.rows[0].outcome, stockProof);
    assert.equal(storedEvidence.rows[0].status, 'completed');
    const recoveredStock = await createChatHistoryRepository(pool).get('alice', stockTask.conversation.id);
    assert.equal(recoveredStock.messages.length, 1);
    assert.equal(recoveredStock.messages[0].id, stockTask.id);
    assert.equal(recoveredStock.messages[0].content, answer);
    assert.equal(recoveredStock.messages[0].metadata.nativeRunId, stockTask.runId);
    assert.equal(await fabricRepository.settleNativeConversation(stockTask.id, stockTask.runId, stockProof), null);

    const talkTask = await fixture({ background: true });
    const talkIdentity = { conversationId: crypto.randomUUID(), turnId: talkTask.turnId };
    await db.query(`UPDATE frost_agent_tasks SET agent_id = 'frost', repository_context = jsonb_set(repository_context,
      '{nativeAgent}', repository_context->'nativeAgent' || $2::jsonb) WHERE id = $1`,
    [talkTask.id, JSON.stringify({ talkRecovery: talkIdentity, envelope: { experience: 'chat' } })]);
    const restartedFabric = createAgentFabricRepository(pool);
    const { matchesTalkTurn } = require('../lib/talkTurnIdentity');
    const restoredTalk = await restartedFabric.getTaskByCorrelation('alice', talkIdentity.turnId);
    assert.equal(restoredTalk.id, talkTask.id);
    assert.equal(matchesTalkTurn(restoredTalk, 'alice', talkIdentity), true);
    assert.equal(await restartedFabric.getTaskByCorrelation('bob', talkIdentity.turnId), null);
    assert.equal(matchesTalkTurn(restoredTalk, 'alice',
      { ...talkIdentity, conversationId: crypto.randomUUID() }), false);

    for (const changes of [
      { status: 'failed' }, { answer: '' }, { eventRunId: crypto.randomUUID() }, { submission: 'submission_unknown' },
      { duplicateRun: true }, { summaryMismatch: true },
      { missingEvent: true },
      { taskError: 'native_root_failed_unreconciled' }, { taskError: 'native_submission_unknown' },
    ]) {
      const invalid = await fixture(changes);
      if (changes.duplicateRun) await db.query(
        "INSERT INTO frost_agent_runs (task_id,runtime_id,status) VALUES ($1,'openclaw','failed')", [invalid.id]);
      if (changes.summaryMismatch) await db.query(
        "UPDATE frost_agent_tasks SET result_summary='Different root' WHERE id=$1", [invalid.id]);
      if (changes.taskError) await db.query('UPDATE frost_agent_tasks SET error_code=$2 WHERE id=$1',
        [invalid.id, changes.taskError]);
      assert.equal((await repository.get('alice', invalid.conversation.id)).messages.length, 0);
      await assert.rejects(repository.append('alice', invalid.conversation.id, {
        role: 'assistant', content: 'Client must not fill missing authority', metadata: { taskId: invalid.id },
      }), /Authoritative native root answer is unavailable/);
    }
    const legacy = await fixture();
    const legacyMessageId = crypto.randomUUID();
    await db.query(
      `INSERT INTO frost_chat_messages (id,conversation_id,owner,role,content,metadata)
       VALUES ($1,$2,'alice','assistant',$3,$4::jsonb)`,
      [legacyMessageId, legacy.conversation.id, answer, JSON.stringify({
        mode: 'agent', runtimeId: 'openclaw', agentId: 'main', taskId: legacy.id, taskStatus: 'completed',
      })],
    );
    const deduped = await repository.get('alice', legacy.conversation.id);
    assert.equal(deduped.messages.length, 1);
    assert.equal(deduped.messages[0].id, legacyMessageId);
    assert.equal(deduped.messages[0].metadata.nativeRootResponse, true);
    for (const invalidMetadata of [
      { mode: 'direct', runtimeId: 'openclaw' },
      { mode: 'agent', runtimeId: 'openclaw', turnId: crypto.randomUUID() },
    ]) {
      const invalid = await fixture();
      await db.query(
        `INSERT INTO frost_chat_messages (conversation_id,owner,role,content,metadata)
         VALUES ($1,'alice','assistant',$2,$3::jsonb)`,
        [invalid.conversation.id, answer, JSON.stringify({ taskId: invalid.id, ...invalidMetadata })],
      );
      await assert.rejects(repository.get('alice', invalid.conversation.id), /identity conflict/);
    }
    const collision = await fixture();
    await db.query(
      `INSERT INTO frost_chat_messages (id,conversation_id,owner,role,content,metadata)
       VALUES ($1,$2,'alice','user','Unrelated UUID collision','{}')`, [collision.id, other.id]);
    await assert.rejects(repository.get('alice', collision.conversation.id), /identity conflict/);
    const removed = await fixture();
    await db.query('DELETE FROM frost_chat_conversations WHERE id=$1', [removed.conversation.id]);
    assert.equal(await repository.get('alice', removed.conversation.id), null);
    assert.deepStrictEqual(await repository.recoverNativeAnswers('alice', removed.conversation.id), []);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM frost_chat_messages WHERE conversation_id=$1',
      [removed.conversation.id])).rows[0].count, 0);
    const historical = await fixture();
    const duplicateReads = await Promise.all([
      repository.get('alice', historical.conversation.id),
      repository.get('alice', historical.conversation.id),
      repository.get('alice', historical.conversation.id),
    ]);
    assert.ok(duplicateReads.every(value => value.messages.length === 1));
    assert.equal((await db.query('SELECT count(*)::int AS count FROM frost_chat_messages WHERE conversation_id=$1',
      [historical.conversation.id])).rows[0].count, 1, 'duplicate GET snapshots recover one historical answer');
    await db.query("UPDATE frost_agent_tasks SET status='failed', error_code='native_child_failed' WHERE id=$1", [original.id]);
    const failedChild = await repository.get('alice', original.conversation.id);
    assert.equal(failedChild.messages[1].content, answer, 'successful root survives later child failure without claiming task success');

    const router = createChatHistoryRouter({ repository });
    const handler = router.stack.find(layer => layer.route
      && layer.route.path === '/conversations/:id' && layer.route.methods.get).route.stack[0].handle;
    let payload;
    await handler({ session: { username: 'alice' }, params: { id: original.conversation.id } },
      { set() {}, json(value) { payload = value; } }, error => { throw error; });
    const resumed = resume('system', payload.conversation);
    assert.equal(resumed.messages.filter(message => message.metadata.nativeRootResponse).length, 1);
    const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
    const appendSource = app.match(/^      function appendMessage\(role, content, metadata\) \{[^]*?^      \}/m)[0];
    const statusSource = app.match(/^      function stripAssistantStatusBlocks\(text\) \{[^]*?^      \}/m)[0];
    const rendered = [];
    const context = { formatMarkdown: value => value, appendExecutionVisibility() {},
      window: { SNFXNativeReplyMedia: require('../public/js/frost/nativeReplyMedia'),
        SNFXNativeExecutionDetails: { append(node, metadata) {
        node.children.push({ taskId: metadata.taskId });
      } } },
      document: { createElement: () => ({ children: [], appendChild(child) { this.children.push(child); } }) },
      messagesEl: { appendChild(node) { rendered.push(node); } } };
    vm.runInNewContext(`${statusSource}\n${appendSource}\nthis.append = appendMessage;`, context);
    resumed.messages.forEach(message => context.append(message.role, message.content, message.metadata));
    assert.equal(rendered[1].innerHTML, answer);
    assert.equal(rendered[1].children[0].taskId, original.id);
    const snapshotSource = app.match(/onSnapshot: (function\(latest\) \{[^]*?)\n            \},\n            onEvent:/)[1] + '\n}';
    const snapshotContext = { turn: { interrupted: false }, nativeTurn: false, nativeDecisionInFlight: false,
      nativeQuestionInFlight: false,
      nativeDecisionNeedsRefresh: false, visibleNativeApproval: null,
      task: { title: 'Native cancellation' }, taskExecution: {}, cancelControl: { updateTask() {} },
      taskMessage: { innerHTML: '', appendChild() {} }, formatMarkdown: value => value,
      appendExecutionVisibility() {}, renderVisibleApproval() {} };
    vm.runInNewContext(`this.snapshot = ${snapshotSource}`, snapshotContext);
    for (const errorCode of ['cancelled', 'cancellation_unconfirmed', 'native_submission_unknown',
      'native_delegation_unreconciled']) {
      snapshotContext.snapshot({ status: 'cancellation_requested', error_code: errorCode,
        current_activity: 'Stop requested', result_summary: 'Status text', native_projection: {
          graph: { status: 'available', nodes: [{}], activeCount: 0, unknownCount: 0 },
          turn: { status: 'settled', childCount: 0 }, approvals: { status: 'available' },
        } });
      assert.equal(snapshotContext.taskMessage.innerHTML.includes('Root response'),
        errorCode === 'native_delegation_unreconciled', 'cancellation status is not a root answer');
    }
    console.log('ok  native root recovery: real PostgreSQL authority, concurrency, cached append, ordering and actual reload renderer');
  } finally {
    await db.close();
  }
}

async function testAutomaticArchive() {
  assert.equal(autoArchiveEnabled({}), false);
  assert.equal(autoArchiveEnabled({ ATHENA_SESSION_AUTO_ARCHIVE_ENABLED: 'false' }), false);
  assert.equal(autoArchiveEnabled({ ATHENA_SESSION_AUTO_ARCHIVE_ENABLED: 'true' }), true);
  assert.equal(autoArchiveEnabled({ ATHENA_SESSION_AUTO_ARCHIVE_ENABLED: 'true' }, false), false);
  assert.equal(autoArchiveEnabled({ ATHENA_SESSION_AUTO_ARCHIVE_ENABLED: 'false' }, true), true);
  const policy = sessionArchivePolicy({
    agents: { defaults: { subagents: { archiveAfterMinutes: 90 } } },
    session: { maintenance: { pruneAfter: '7d', coldStorage: { detachArchivedAfterDays: 30 } } },
  });
  assert.equal(policy.completedTaskAfterMs, 90 * 60 * 1000);
  assert.equal(policy.conversationAfterMs, 7 * 24 * 60 * 60 * 1000);
  assert.equal(policy.archivedRetentionMs, 30 * 24 * 60 * 60 * 1000);
  const safeNativeConfig = {
    cron: { sessionRetention: false },
    session: { maintenance: {
      mode: 'warn', maxDiskBytes: false, resetArchiveRetention: false, archiveDashboardAfter: false,
      pruneAfter: '7d', coldStorage: { enabled: false, detachArchivedAfterDays: 30 },
    } },
  };
  assert.equal(nativeArchiveCleanupSafe(safeNativeConfig), true);
  assert.equal(nativeArchiveCleanupSafe({ ...safeNativeConfig, session: {
    maintenance: { ...safeNativeConfig.session.maintenance, mode: 'enforce' },
  } }), false);
  assert.throws(() => sessionArchivePolicy({ session: { maintenance: { pruneAfter: false } } }),
    error => error.code === 'SESSION_ARCHIVE_POLICY_INVALID');

  const pool = new MemoryPool();
  const repository = createChatHistoryRepository(pool);
  const old = await repository.create('alice', { title: 'Old local conversation' });
  const active = await repository.create('alice', { title: 'Active local conversation' });
  const native = await repository.create('alice', { title: 'Native conversation', mode: 'agent', provider: 'openclaw' });
  pool.conversations.find(row => row.id === old.id).updated_at = 0;
  pool.conversations.find(row => row.id === active.id).updated_at = pool.clock + 10;
  pool.conversations.find(row => row.id === native.id).updated_at = 0;
  pool.conversations.find(row => row.id === native.id).native_session_key = 'agent:main:code';
  assert.equal(await repository.archiveInactiveConversations(1), 1);
  assert.deepStrictEqual((await repository.list('alice')).map(row => row.id), [active.id, native.id]);
  assert.equal((await repository.get('alice', old.id)).title, 'Old local conversation',
    'archiving keeps conversation contents available');
  await repository.append('alice', old.id, { role: 'user', content: 'Continue this conversation' });
  assert((await repository.list('alice')).some(row => row.id === old.id),
    'continuing an archived chat restores it to the active list');
}

async function main() {
  await testNativeRootRecovery();
  await testRealOwnerClear();
  const pool = new MemoryPool();
  const firstProcess = createChatHistoryRepository(pool);
  await testClearAndCancelControls();
  await testAutomaticArchive();
  const direct = await firstProcess.create('alice', {
    title: 'Direct question',
    mode: 'direct',
    provider: 'anthropic',
  });
  await firstProcess.append('alice', direct.id, {
    role: 'user',
    content: 'What changed?',
    metadata: { mode: 'direct', provider: 'anthropic' },
  });
  await firstProcess.append('alice', direct.id, {
    role: 'assistant',
    content: 'The durable answer.',
    metadata: { mode: 'direct', provider: 'anthropic' },
  });

  const afterReload = createChatHistoryRepository(pool);
  const restored = await afterReload.get('alice', direct.id);
  assert.deepStrictEqual(restored.messages.map((message) => message.content), [
    'What changed?',
    'The durable answer.',
  ]);
  assert.strictEqual(restored.mode, 'direct');
  assert.strictEqual(restored.provider, 'anthropic');

  assert.strictEqual(await afterReload.get('bob', direct.id), null);
  assert.deepStrictEqual(await afterReload.list('bob'), []);
  assert.strictEqual(await afterReload.append('bob', direct.id, {
    role: 'assistant',
    content: 'Cross-user write',
  }), null);

  const agent = await afterReload.create('alice', {
    title: 'Agent task',
    mode: 'agent',
    provider: 'openclaw',
  });
  await afterReload.append('alice', agent.id, {
    role: 'assistant',
    content: 'Task completed safely.',
    metadata: { taskId: '05114493-ae15-4b0a-9d88-14211ab1d32a', taskStatus: 'completed' },
  });
  await afterReload.append('alice', agent.id, {
    role: 'user',
    content: 'Interrupting question',
    metadata: { surface: 'talk', provider: 'openclaw' },
  });
  await afterReload.append('alice', agent.id, {
    role: 'assistant',
    content: 'Interrupted answer text remains visible.',
    metadata: { surface: 'talk', provider: 'openclaw' },
  });
  const agentRestored = await afterReload.get('alice', agent.id);
  assert.strictEqual(agentRestored.messages[0].metadata.taskStatus, 'completed');
  assert.strictEqual(agentRestored.messages[1].metadata.surface, 'talk');
  assert.strictEqual(agentRestored.messages[2].metadata.provider, 'openclaw');

  const resumed = resume('system', agentRestored);
  assert.strictEqual(resumed.mode, 'agent');
  assert.strictEqual(resumed.provider, 'openclaw');
  assert.deepStrictEqual(resumed.chatHistory.map((message) => message.role), [
    'system', 'assistant', 'user', 'assistant',
  ]);
  assert.strictEqual(resumed.chatHistory[3].channel, 'agent');
  assert.strictEqual(resumed.messages[2].content, 'Interrupted answer text remains visible.');
  assert.strictEqual(modeLabel(agentRestored), 'Agent · openclaw');

  const contextualObjective = buildAgentTaskObjective([
    { role: 'system', content: 'private system prompt' },
    { role: 'user', content: 'Tell me about my agents in OpenClaw.' },
    { role: 'assistant', content: 'Only main is configured; seven described agents are not provisioned.' },
    { role: 'user', content: 'yes set them up' },
  ], 'yes set them up');
  assert.match(contextualObjective, /Only main is configured/);
  assert.match(contextualObjective, /^CURRENT REQUEST [^]*?User: yes set them up/);
  assert(!contextualObjective.includes('private system prompt'),
    'agent task context must not copy the browser system prompt');
  assert.strictEqual(
    buildAgentTaskObjective([
      { role: 'user', content: 'Turn off the kitchen lights.' },
      { role: 'assistant', content: 'Done.' },
    ], 'Reply with exactly AGENT_OK and nothing else.'),
    'Reply with exactly AGENT_OK and nothing else.',
    'self-contained agent objectives must not inherit an unrelated earlier request',
  );
  assert.strictEqual(
    buildAgentTaskObjective([{ role: 'user', content: 'Inspect deployment' }], 'Inspect deployment'),
    'Inspect deployment',
    'a standalone first task must not invent conversation context',
  );

  const storageValues = new Map();
  const storage = {
    getItem(key) { return storageValues.has(key) ? storageValues.get(key) : null; },
    setItem(key, value) { storageValues.set(key, value); },
    removeItem(key) { storageValues.delete(key); },
  };
  const firstWidget = createActiveThreadStore(storage);
  assert.strictEqual(firstWidget.resolve([direct, agent], agent.id), agent.id);
  assert.strictEqual(firstWidget.read(), agent.id);
  const rebuiltWidget = createActiveThreadStore(storage);
  assert.strictEqual(rebuiltWidget.resolve([direct, agent]), agent.id,
    'rebuilding the Frost panel must resume the same active thread');
  assert.strictEqual(chooseActive([direct], agent.id), direct.id,
    'a stale or differently-owned stored id must not bypass the authenticated list');
  rebuiltWidget.clear();
  assert.strictEqual(rebuiltWidget.read(), '',
    'New chat must be the only action that clears the active thread');
  const rebuiltAfterNewChat = createActiveThreadStore(storage);
  assert.strictEqual(rebuiltAfterNewChat.resolve([direct, agent]), '',
    'an explicit New chat must survive panel reconstruction instead of reopening the latest old chat');

  const account = 'a'.repeat(64);
  const groups = createAgentGroupStore(storage, account);
  assert.deepStrictEqual([...groups.read()], []);
  groups.write(new Set(['sentinel', 'forge']));
  assert.deepStrictEqual([...createAgentGroupStore(storage, account).read()], ['forge', 'sentinel'],
    'Collapsed agents survive a new widget/site visit');
  groups.write(new Set(['sentinel']));
  assert.deepStrictEqual([...createAgentGroupStore(storage, account).read()], ['sentinel'],
    'Expanded agents are removed from the saved collapsed set');
  assert.deepStrictEqual([...createAgentGroupStore(storage, 'b'.repeat(64)).read()], [],
    'Accounts sharing a browser do not share disclosure preferences');
  assert.throws(() => createAgentGroupStore(storage, '').read(), /account scope/);
  assert.throws(() => groups.write(['invalid/agent']), /Invalid saved/);
  const preferenceKey = 'frost:collapsed-agents:v1:' + account;
  for (const invalid of ['{broken', '{}', '["forge",2]', '["bad/agent"]']) {
    storageValues.set(preferenceKey, invalid);
    assert.throws(() => groups.read(), 'Corrupt storage must not masquerade as restored preferences');
  }
  const blocked = createAgentGroupStore({
    getItem() { throw new Error('Storage blocked'); },
    setItem() { throw new Error('Quota exceeded'); },
  }, account);
  assert.throws(() => blocked.read(), /Storage blocked/);
  assert.throws(() => blocked.write(new Set(['forge'])), /Quota exceeded/);

  const viewportListeners = new Map();
  const viewport = {
    _scrollTop: 0,
    scrollHeight: 900,
    clientHeight: 300,
    children: [{ id: 'first' }, { id: 'latest' }],
    style: { scrollBehavior: '' },
    get scrollTop() { return this._scrollTop; },
    set scrollTop(value) {
      this._scrollTop = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight));
    },
    addEventListener(type, callback) { viewportListeners.set(type, callback); },
    removeEventListener(type, callback) {
      if (viewportListeners.get(type) === callback) viewportListeners.delete(type);
    },
  };
  const bottomDelta = () => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
  const frames = [];
  const timers = [];
  let resizeCallback = null;
  const observed = [];
  class TestResizeObserver {
    constructor(callback) { resizeCallback = callback; }
    observe(target) { observed.push(target); }
    disconnect() {}
  }
  assert.strictEqual(scrollLatestAfterLayout(viewport, {
    requestFrame(callback) { frames.push(callback); },
    setTimeout(callback, delay) { timers.push({ callback, delay }); return timers.length; },
    clearTimeout() {},
    ResizeObserver: TestResizeObserver,
  }), true);
  assert.strictEqual(viewport.scrollTop, 0,
    'opening chat must wait for layout instead of measuring the hidden viewport');
  frames.shift()();
  assert.strictEqual(viewport.scrollTop, 0,
    'one animation frame is not enough for restored messages and panel layout');
  frames.shift()();
  assert.strictEqual(bottomDelta(), 0,
    'the second settled frame must initially reveal the newest restored message');
  assert.deepStrictEqual(observed, [viewport].concat(viewport.children),
    'the settling window must observe the viewport and restored message boxes');

  viewport.scrollHeight = 984;
  resizeCallback();
  frames.shift()();
  assert.strictEqual(bottomDelta(), 0,
    'late restored-message layout growth must finish at the actual bottom');

  viewport.scrollHeight = 1030;
  timers.find((timer) => timer.delay === 600).callback();
  assert.strictEqual(bottomDelta(), 0,
    'the bounded settling samples must catch late panel layout changes');

  viewportListeners.get('wheel')();
  viewport.scrollTop = 0;
  viewport.scrollHeight = 1100;
  timers.filter((timer) => timer.delay >= 600).forEach((timer) => timer.callback());
  resizeCallback();
  while (frames.length) frames.shift()();
  assert.strictEqual(viewport.scrollTop, 0,
    'intentional upward user scrolling must cancel all remaining open-time pinning');
  assert.strictEqual(frames.length, 0,
    'open-time settling must not leave a frame loop that fights intentional upward scrolling');

  viewport.scrollTop = 0;
  viewport.scrollHeight = 1200;
  const reopenFrames = [];
  const reopenTimers = [];
  let reopenResizeCallback = null;
  class ReopenResizeObserver {
    constructor(callback) { reopenResizeCallback = callback; }
    observe() {}
    disconnect() {}
  }
  assert.strictEqual(scrollLatestAfterLayout(viewport, {
    requestFrame(callback) { reopenFrames.push(callback); },
    setTimeout(callback, delay) { reopenTimers.push({ callback, delay }); return reopenTimers.length; },
    clearTimeout() {},
    ResizeObserver: ReopenResizeObserver,
  }), true);
  reopenFrames.shift()();
  reopenFrames.shift()();
  assert.strictEqual(bottomDelta(), 0,
    'an actual close and reopen must initially restore the newest persisted message');
  viewport.scrollHeight = 1284;
  reopenResizeCallback();
  reopenFrames.shift()();
  assert.strictEqual(bottomDelta(), 0,
    'reopened chat must also absorb the delayed 84px production layout growth');

  const bounded = await afterReload.create('alice', {
    title: 'x'.repeat(200),
    mode: 'unknown',
    provider: 'p'.repeat(120),
  });
  assert.strictEqual(bounded.title.length, 120);
  assert.strictEqual(bounded.mode, 'direct');
  assert.strictEqual(bounded.provider.length, 80);
  const boundedMessage = await afterReload.append('alice', bounded.id, {
    role: 'user',
    content: 'y'.repeat(25000),
  });
  assert.strictEqual(boundedMessage.content.length, 20000);
  await afterReload.list('alice', 5000);
  assert.strictEqual(pool.lastListLimit, 50);

  const schema = fs.readFileSync(path.join(__dirname, '..', 'migrate', 'schema.sql'), 'utf8');
  const historyBlock = schema.split('-- >>> FROST CHAT HISTORY BEGIN')[1]
    .split('-- <<< FROST CHAT HISTORY END')[0];
  assert(!/settings|integrations|UPDATE\s+(?!frost_chat)/i.test(historyBlock),
    'history migration must not rewrite settings, integrations or existing tables');
  assert(!/INSERT[\s\S]*SELECT[\s\S]*frost_agent_tasks/i.test(historyBlock),
    'existing Agent tasks must not be fabricated into historical chat messages');
  assert(historyBlock.includes('FOREIGN KEY (conversation_id, owner)'),
    'database schema must enforce message ownership against its conversation');
  assert.strictEqual((historyBlock.match(/CREATE (?:TABLE|INDEX) IF NOT EXISTS/g) || []).length, 5,
    'every chat schema object must be created idempotently');
  assert(schema.includes('CREATE TABLE IF NOT EXISTS frost_agent_tasks'),
    'existing completed Agent tasks remain discoverable through Agent Fabric');

  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const bootBlock = server.split('// Apply the owner-scoped chat-history tables.')[1]
    .split('// Apply the short-links table')[0];
  assert(!/\b(?:writeJSON|readJSON)\s*\(/.test(bootBlock),
    'boot migration must not read or rewrite settings or integration configuration');

  const app = fs.readFileSync(path.join(__dirname, '..', 'public/js/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public/css/style.css'), 'utf8');
  assert(app.includes('class="frost-history-drawer"'));
  assert(app.includes('createActiveThreadStore(localStorage)'));
  assert(app.includes("activeConversationStore.clear()"));
  assert(/historyWriteChain = historyWriteChain\.then\(function\(\) \{\s*return historyReady;/.test(app),
    'a first turn must wait for active-thread restoration instead of creating a command-sized row');
  assert(/if \(currentConversationId\) return openConversation\(currentConversationId\)/.test(app),
    'history readiness must include the restored conversation load');
  assert(/if \(open && !frostPanelWasOpen\) scrollConversationToLatestOnOpen\(\)/.test(app),
    'every closed-to-open panel transition must schedule one restored-history scroll');
  assert(/Promise\.resolve\(historyReady\)[\s\S]*?then\(scrollConversationToLatestAfterLayout\)/.test(app),
    'open-time scrolling must wait for persisted history before measuring layout');
  assert(/shouldContinue:\s*function\(\)\s*\{\s*return panel\.classList\.contains\('open'\)/.test(app),
    'closing Frost must stop any remaining open-time layout settling');
  assert(app.includes('/js/chat-history-state.js?') === false,
    'the app bundle must not hard-code the history helper asset URL');
  const homeHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const frostHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'frost', 'index.html'), 'utf8');
  assert(homeHtml.includes('/js/chat-history-state.js?v=7'));
  assert(frostHtml.includes('/js/chat-history-state.js?v=7'));
  assert(/buildAgentTaskObjective\(chatHistory, objective\)/.test(app),
    'Agent tasks must carry the active conversation into pronoun-heavy follow-ups');
  assert(/correlationId:\s*conversationId/.test(app),
    'Agent tasks in one chat must reuse one OpenClaw session key');
  assert(/Promise\.resolve\(historyWriteChain\)[\s\S]*ensureConversation\(objective\)/.test(app),
    'Agent dispatch must wait until the active durable conversation has an ID');
  assert(!app.includes('frost-conversation-select'),
    'history must be a drawer, not a command-sized select control');
  assert(/\.frost-history-drawer\s*\{[\s\S]*?transform:\s*translateX\(-105%\)/.test(css));
  assert(/\.frost-history-drawer\.open\s*\{[\s\S]*?transform:\s*translateX\(0\)/.test(css));

  console.log('Chat history: 39 persistence, isolation, active-thread and drawer checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
