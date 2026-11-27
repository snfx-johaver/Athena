'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createExperienceStore, safePath, previewDocument, mount } = require('../public/js/frost/codeWorkspace');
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
assert.equal(restored.model('code'), 'cloud/code');
assert.equal(createExperienceStore(storage, 'bob').session('code'), '');
assert.equal(createExperienceStore(storage, '').session('code'), '');
restored.setSession('code', '../private');
assert.equal(restored.session('code'), '');
for (const value of ['../secret', '/etc/passwd', 'C:\\secret', 'a/../b', 'a//b', 'a\\b', 'a\u0000b']) {
  assert.equal(safePath(value), false, value);
}
assert.equal(safePath('src/main.js'), true);
const hostile = previewDocument('<script>parent.location="/logout"</script><form action="/api/private"></form>');
assert.match(hostile, /script-src 'unsafe-inline' data:/);
assert.match(hostile, /connect-src 'none'/);
assert.match(hostile, /form-action 'none'/);
const fullPreview = '<!--' + 'x'.repeat(700000) + '--><h1>Untruncated tail</h1>';
assert(previewDocument(fullPreview).endsWith('<h1>Untruncated tail</h1>'), 'preview exceeds the old 512 KiB ceiling without truncation');
assert.throws(() => previewDocument('x'.repeat(4 * 1024 * 1024 + 1)), /No partial preview/);
assert.throws(() => previewDocument('😀'.repeat(1024 * 1024 + 1)), /No partial preview/, 'preview bound counts UTF-8 bytes');

class Node {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.listeners = {}; this.attributes = {};
    this.textContent = ''; this.value = ''; this.hidden = false;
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
  let conflict = false;
  global.window = {};
  const panel = { querySelector: () => mid, dataset: {} };
  const workspace = mount(panel, {
    document: doc,
    fetch: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url, body });
      let data;
      let ok = true;
      if (url.endsWith('/list')) data = { entries: [{ path: 'index.html', name: 'index.html', kind: 'file' }], nextOffset: null };
      else if (url.endsWith('/read')) data = { path: 'index.html', content: 'old', hash: 'hash-old' };
      else if (url.endsWith('/save')) {
        ok = !conflict;
        data = ok ? { path: body.path, content: body.content, hash: 'hash-new' }
          : { error: 'code_file_conflict', message: 'File changed; refresh before saving.' };
      } else if (url.endsWith('/preview')) data = { supported: true, content: '<h1>Preview</h1>' };
      else data = { supported: false, unsupported: true, message: 'Native output is not supported.' };
      return { ok, status: ok ? 200 : 409, json: async () => data };
    },
  });
  assert.equal(calls.length, 0, 'mount does not call Code APIs');
  mid.beforeNode.children[1].listeners.click();
  assert.equal(panel.dataset.codePane, 'workspace', 'narrow screens can switch to the complete workspace');
  assert.equal(doc.head.children.length, 0, 'mount does not load Ace');
  workspace.show('');
  await tick();
  assert.equal(calls.length, 0, 'no project means no filesystem requests');
  assert.equal(doc.head.children[0].src, '/vendor/ace/ace.js');
  workspace.show(second);
  await tick();
  const section = mid.children[0];
  const views = section.children.filter(node => node.className?.startsWith('frost-code-view'));
  const files = views[0];
  const [list, editor] = files.children;
  list.children[0].listeners.click();
  await tick();
  assert.equal(workspace.selectedFile(), 'index.html');
  const save = editor.children[0].children[1];
  const textarea = editor.children[1];
  textarea.value = 'draft';
  textarea.listeners.input();
  workspace.hide();
  workspace.show(first);
  await tick();
  workspace.hide();
  workspace.show(second);
  await tick();
  list.children[0].listeners.click();
  await tick();
  assert.equal(textarea.value, 'draft', 'unsaved edits survive project switching');
  conflict = true;
  await save.listeners.click();
  assert.equal(textarea.value, 'draft', 'save conflict preserves local edits');
  assert.equal(save.disabled, false, 'failed save is retryable');
  assert.equal(section.children[2].textContent, 'File changed; refresh before saving.', 'human explanation takes priority over the error code');
  conflict = false;
  await save.listeners.click();
  assert.equal(save.disabled, true, 'successful save clears dirty state');
  assert.deepEqual(calls.filter(call => call.url.endsWith('/save')).map(call => call.body.hash), ['hash-old', 'hash-old']);
  const tabs = section.children[1];
  tabs.children[1].listeners.click();
  await tick();
  const iframe = views[1].children[0];
  assert.equal(iframe.attributes.sandbox, 'allow-scripts', 'game scripts run without sharing application origin');
  assert(!iframe.attributes.sandbox.includes('allow-same-origin'));
  assert.match(iframe.srcdoc, /<h1>Preview<\/h1>/);
  tabs.children[3].listeners.click();
  await tick();
  assert.match(section.children[2].textContent, /not supported/, 'unsupported output is not invented');
  tabs.children[2].listeners.click();
  await tick();
  for (const operation of ['preview', 'changes', 'output']) {
    const call = calls.find(call => call.url.endsWith('/' + operation));
    assert.deepEqual(call.body, { conversationId: second }, operation + ' uses the project-only server contract');
  }
  workspace.clear();
  assert.equal(textarea.value, '', 'account reset clears private draft');
  assert.equal(workspace.selectedFile(), '');
  assert(calls.every(call => call.body.conversationId === first || call.body.conversationId === second));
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
  assert.equal(failed.open, true, 'tool failures expand activity');
  failed.finishLive('failed');
  assert.equal(failed.children[0].textContent, 'OpenClaw activity · failed');
  await tick();
  delete global.window;

  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  assert.match(app, /experience: taskExperience/);
  assert.match(app, /uiContext: uiContext/);
  assert.match(app, /codeContext: \{ projectId: conversationId/);
  assert(!app.includes("contextualObjective += '\\n\\nVisible Navigator context"), 'UI context is not appended to user text');
  assert.match(app, /experience: experience,[\s\S]{0,120}mode: interactionMode/, 'new native session carries experience');
  console.log('Frost experience isolation, workspace edits, sandbox and envelopes passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
