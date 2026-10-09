'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createChatHistoryRepository } = require('../migrate/chatHistoryRepository');
const {
  buildAgentTaskObjective,
  chooseActive,
  createActiveThreadStore,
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
    if (normalized.startsWith('INSERT INTO frost_chat_conversations')) {
      const row = {
        id: params[0], owner: params[1], title: params[2], mode: params[3], provider: params[4],
        created_at: ++this.clock, updated_at: this.clock,
      };
      this.conversations.push(row);
      return { rows: [{ ...row }] };
    }
    if (normalized.includes('FROM frost_chat_conversations') && normalized.includes('ORDER BY updated_at DESC')) {
      this.lastListLimit = params[1];
      return {
        rows: this.conversations
          .filter((row) => row.owner === params[0])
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
    if (normalized.startsWith('SELECT id FROM frost_chat_conversations')) {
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
      if (row) row.updated_at = ++this.clock;
      return { rows: [] };
    }
    if (normalized.startsWith('UPDATE frost_chat_conversations SET title')) {
      const row = this.conversations.find((item) => item.id === params[0] && item.owner === params[1]);
      if (!row) return { rows: [] };
      row.title = params[2];
      row.mode = params[3];
      row.provider = params[4];
      row.updated_at = ++this.clock;
      return { rows: [{ ...row }] };
    }
    throw new Error('Unhandled SQL in test: ' + normalized);
  }
}

async function main() {
  const pool = new MemoryPool();
  const firstProcess = createChatHistoryRepository(pool);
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
  assert(app.includes('/js/chat-history-state.js?v=6') === false,
    'the app bundle must not hard-code the history helper asset URL');
  const homeHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const frostHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'frost', 'index.html'), 'utf8');
  assert(homeHtml.includes('/js/chat-history-state.js?v=6'));
  assert(frostHtml.includes('/js/chat-history-state.js?v=6'));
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
