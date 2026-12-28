'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createExperienceStore, mount } = require('../public/js/frost/codeWorkspace');
const { append } = require('../public/js/native-execution-details');
const first = '392d747b-b4b3-4622-97ee-a9e9b86820c1';
const second = '415f3dde-30b2-4e36-bbd6-edc9aec35c94';
const entries = new Map();
const storage = { getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value) };
const alice = createExperienceStore(storage, 'alice');
alice.setSession('chat', first);
alice.setSession('code', second);
alice.setModel('chat', 'local/chat');
alice.setModel('code', 'cloud/code');
assert.equal(alice.model('agent'), 'local/chat');
alice.setModel('agent', 'local/agent');
assert.equal(alice.model('chat'), 'local/agent');
const restored = createExperienceStore(storage, 'alice');
assert.equal(restored.session('chat'), first);
assert.equal(restored.session('code'), second);
assert.equal(restored.model('code'), '');
assert.equal(createExperienceStore(storage, 'bob').session('code'), '');
assert.equal(createExperienceStore(storage, '').session('code'), '');
restored.setSession('code', '../private');
assert.equal(restored.session('code'), '');
class Node {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.listeners = {}; this.attributes = {};
    this.textContent = ''; this.value = ''; this.hidden = false; this.dataset = {};
  }
  append(...nodes) { nodes.forEach(node => this.appendChild(node)); }
  appendChild(node) {
    this.children.push(node);
    if (node.tagName === 'script') queueMicrotask(() => node.onerror());
    return node;
  }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  setAttribute(key, value) { this.attributes[key] = value; }
  removeAttribute(key) { delete this.attributes[key]; }
  addEventListener(key, value) { this.listeners[key] = value; }
  querySelector(selector) { return this.children.find(node => node.className === selector.slice(1)) || null; }
  focus() {}
  before(node) { this.beforeNode = node; }
}
const tick = () => new Promise(resolve => setImmediate(resolve));
async function main() {
  const mid = new Node('div');
  const doc = { createElement: tag => new Node(tag), head: new Node('head') };
  const calls = [];
  global.window = {
    SNFXExecutiveBoards: { icon: name => `<svg data-icon="${name}"></svg>` },
    SNFXForgeBoard: { boardColumn: () => 'Scoped' },
  };
  const panel = { querySelector: () => mid, dataset: {} };
  let section;
  const issue = { number: 1, title: 'Search', createdAt: '2026-01-01T00:00:00Z' };
  const pull = { number: 2, title: 'Search PR', state: 'open', ciState: 'success',
    issueNumbers: [1], checks: [], url: 'https://github.com/owner/repo/pull/2' };
  let boardResponse = { status: 'available', repositories: [{
    repository: 'owner/repo', domain: 'Private', status: 'available', issues: [issue], pullRequests: [pull],
  }] };
  const workspace = mount(panel, {
    document: doc,
    registerWidget: element => {
      section = element;
      return { show: () => { element.isConnected = true; return true; },
        hide: () => { element.isConnected = false; } };
    },
    fetch: async (url, options = {}) => {
      const body = options.body ? JSON.parse(options.body) : {};
      calls.push({ url, body });
      if (url.startsWith('/api/frost/forge/board')) return { ok: true, json: async () => boardResponse };
      return { ok: true, json: async () => ({
        supported: true, files: [{ path: 'index.html' }], additions: 1, deletions: 0, content: '+change',
      }) };
    },
  });
  assert.equal(calls.length, 0, 'mount does not call Code APIs');
  assert.equal(section.className, 'frost-cc-panel frost-code-workspace');
  assert.equal(doc.head.children.length, 0, 'mount does not load Ace');
  assert.deepEqual(section.children[1].children.map(button => button.attributes['aria-label']),
    ['Board', 'PR', 'Changes', 'Health']);
  workspace.setPath('deliver');
  workspace.show('');
  await tick();
  assert.equal(calls.length, 1, 'the board reads only the configured GitHub widget connection');
  const tabs = section.children[1];
  section.children[4].children[0].children[1].children[0].listeners.click();
  const prPanel = section.children[5].children[0];
  assert.match(prPanel.children.find(node => node.tagName === 'article').children[1].textContent, /CI success/);
  boardResponse = { ...boardResponse, repositories: [{
    ...boardResponse.repositories[0], pullRequests: [{ ...pull, ciState: 'failing' }],
  }] };
  workspace.refresh();
  await tick();
  assert.match(prPanel.children.find(node => node.tagName === 'article').children[1].textContent, /CI failing/,
    'refresh replaces selected PR evidence');
  tabs.children[3].listeners.click();
  await tick();
  assert(calls.some(call => call.url.endsWith('/forge/board?health=1')),
    'health is loaded on demand without requiring a conversation');
  boardResponse = { status: 'unavailable', repositories: [] };
  workspace.refresh();
  await tick();
  assert.match(section.children[3].textContent, /unavailable/i, 'missing credentials are not presented as healthy');
  boardResponse = { status: 'not_configured', repositories: [] };
  workspace.refresh();
  await tick();
  assert.equal(section.children[3].textContent, 'No visible repositories. Review GitHub settings.',
    'the empty repository state directs users to GitHub settings');
  workspace.show(second);
  await tick();
  await tick();
  assert.equal(tabs.children[2].disabled, true, 'Changes are Quick-only');
  workspace.setPath('quick');
  tabs.children[2].listeners.click();
  await tick();
  assert(calls.some(call => call.url.endsWith('/code/changes') && call.body.conversationId === second));
  workspace.clear();
  assert.equal(workspace.selectedFile(), '');
  const message = new Node('div');
  const activity = append(message, { taskId: first, runtimeId: 'openclaw', nativeRootResponse: true }, {
    document: doc, live: true,
    fetch: async () => ({ ok: true, json: async () => ({ trace: { steps: [], status: 'available' } }) }),
  });
  assert(!activity.open, 'routine native activity starts collapsed');
  activity.updateLive({ id: 1, metadata: { code: 'tool_started', tool: 'read' } });
  assert(!activity.open, 'routine tools do not expand Chat activity');
  activity.finishLive('completed');
  assert.equal(activity.children[0].textContent, 'OpenClaw activity · completed');
  const failedMessage = new Node('div');
  const failed = append(failedMessage, { taskId: second, runtimeId: 'openclaw', nativeRootResponse: true }, {
    document: doc, live: true,
    fetch: async () => ({ ok: true, json: async () => ({ trace: { steps: [], status: 'available' } }) }),
  });
  failed.updateLive({ id: 2, metadata: { code: 'tool_failed', tool: 'read' } });
  assert.equal(Boolean(failed.open), false, 'tool failures do not expand activity');
  failed.finishLive('failed');
  assert.equal(Boolean(failed.open), false, 'failed outcomes do not expand activity');
  assert.equal(failed.children[0].textContent, 'OpenClaw activity · failed');
  await tick();
  delete global.window;

  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  const ensure = app.match(/^      function ensureConversation\(firstContent\) \{[^]*?^      \}/m);
  assert(ensure, 'Read the actual conversation initialization');
  for (const codePath of ['deliver', 'quick']) {
    const created = [];
    const context = {
      Promise, Error, String, Set,
      historyClearing: false, experience: 'code', forgeCodePath: codePath,
      codeModelsReady: false, nativeProjectsReady: false, nativeConversationMode: true,
      nativeHistoryLoadError: false, currentConversationId: '', browserConversationGeneration: 0,
      pendingConversationCreation: null, pendingConversationCreates: new Set(),
      currentConversationTitle: '', interactionMode: 'agent', currentProvider: 'openclaw',
      selectedOpenclawModel: '', currentNativeAgentId: 'forge',
      nativeProjectSelect: { value: 'stale-quick-project' }, createNativeTurnId: () => first,
      conversationApi: () => '/api/frost/native-conversations', historyHeaders: () => ({}),
      rememberExperienceSession() {}, activeConversationStore: { write() {} },
      refreshConversationList: async () => {},
      window: { snfxCsrfFetch: async (_url, options) => {
        created.push(JSON.parse(options.body));
        return { ok: true, json: async () => ({ conversation: { id: first } }) };
      } },
    };
    vm.runInNewContext(ensure[0], context);
    if (codePath === 'deliver') {
      assert.equal(await context.ensureConversation('First Deliver request'), first);
      assert.equal(created.length, 1, 'Deliver works without ever opening Quick');
      assert.equal(created[0].agentId, 'forge', 'Code Deliver binds to FORGE');
      assert(!Object.hasOwn(created[0], 'projectId'), 'Deliver cannot inherit a hidden Quick project');
    } else {
      await assert.rejects(context.ensureConversation('Quick'), /Code models are unavailable/);
      context.codeModelsReady = true;
      await assert.rejects(context.ensureConversation('Quick'), /Native projects are unavailable/);
      context.nativeProjectsReady = true;
      assert.equal(await context.ensureConversation('Quick'), first);
      assert.equal(created[0].agentId, 'forge', 'Code Quick binds to FORGE');
      assert.equal(created[0].projectId, 'stale-quick-project', 'Quick retains its selected native project');
    }
  }
  assert.match(app, /experience: taskExperience/);
  assert.match(app, /uiContext: uiContext/);
  assert.match(app, /codeContext: \{ projectId: conversationId/);
  assert(!app.includes("contextualObjective += '\\n\\nVisible Navigator context"), 'UI context is not appended to user text');
  assert.match(app, /experience: experience,[\s\S]{0,120}mode: interactionMode/, 'new native session carries experience');
  console.log('Frost experience isolation, Forge board, Quick changes and envelopes passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
