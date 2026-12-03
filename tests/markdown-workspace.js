'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createMarkdownWorkspace, relativePath, MAX_BYTES } = require('../lib/markdownWorkspace');
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
function fixture() {
  const state = { content: '# Existing', calls: [], stops: 0, sessionId: 'native-editor', revision: 'revision-1' };
  const gateway = {
    methods: ['agents.list', 'agents.workspace.list', 'agents.files.list', 'sessions.describe',
      'sessions.create', 'sessions.files.get', 'sessions.files.set'],
    stop() { state.stops++; },
    async request(method, params) {
      state.calls.push({ method, params });
      await state.before?.(method, params);
      if (method === 'agents.list') return { agents: [{ id: 'main', name: 'Main' }] };
      if (method === 'agents.workspace.list') return state.listing || {
        agentId: 'main', path: '', offset: 0, totalEntries: 3,
        entries: [{ name: 'memory', path: 'memory', kind: 'directory' },
          { name: 'SOUL.md', path: 'SOUL.md', kind: 'file' }, { name: 'private.json', path: 'private.json', kind: 'file' }],
      };
      if (method === 'agents.files.list') return { workspace: '/native/main' };
      if (method === 'sessions.describe') return { session: state.sessionId === null ? null : {
        key: params.key, agentId: params.agentId, sessionId: state.sessionId, lifecycleRevision: state.revision,
      } };
      if (method === 'sessions.create') {
        state.sessionId = 'new-editor';
        return { ok: true, key: params.key, sessionId: state.sessionId, runStarted: false };
      }
      if (method === 'sessions.files.set') {
        assert.equal(params.expectedHash, hash(state.content), 'Every native write uses a current revision');
        if (state.conflict) throw Object.assign(new Error('native conflict'), { details: { type: 'session_file_conflict' } });
        state.content = params.content;
        return { sessionKey: params.sessionKey, root: '/native/main', file: {
          path: params.path, hash: hash(state.content), kind: 'modified',
        } };
      }
      return { sessionKey: params.sessionKey, root: state.wrongRoot ? '/other' : '/native/main',
        file: { path: params.path, contentEncoding: 'utf8', content: state.content, hash: hash(state.content),
          size: state.size ?? Buffer.byteLength(state.content) } };
    },
  };
  return { state, gateway, workspace: createMarkdownWorkspace({ connect: async () => gateway }) };
}
test('workspace paths reject traversal, absolute paths and non-Markdown edits before connecting', async () => {
  for (const input of ['../SOUL.md', '/SOUL.md', 'C:\\SOUL.md', 'memory\\notes.md', 'a/../b.md',
    './SOUL.md', 'SOUL.md\0', 'settings.json', 'a//b.md', '']) assert.throws(() => relativePath(input));
  assert.equal(relativePath('skills/research/SKILL.MD'), 'skills/research/SKILL.MD');
  assert.equal(relativePath('', true), '');
  const { state, workspace } = fixture();
  await assert.rejects(workspace.execute('', 'agents', {}), /Sign in/);
  await assert.rejects(workspace.execute('owner', 'save', { agentId: 'main', path: 'SOUL.md', content: 'x' }), /revision/);
  await assert.rejects(workspace.execute('owner', 'read', { agentId: 'main', path: '../secret.md' }), /workspace/);
  await assert.rejects(workspace.execute('owner', 'save', { agentId: 'main', path: 'SOUL.md',
    hash: hash('x'), content: '\u{1f600}'.repeat(MAX_BYTES / 2) }), /512 KiB/);
  assert.equal(state.calls.length, 0);
});
test('native listings include folders and Markdown only, with bounded pagination', async () => {
  const { state, workspace } = fixture();
  const result = await workspace.execute('owner', 'list', { agentId: 'main', path: '' });
  assert.deepEqual(result.entries.map(entry => entry.name), ['memory', 'SOUL.md']);
  assert.equal(result.nextOffset, null);
  state.listing = { agentId: 'main', path: '', offset: 0, totalEntries: 1, entries: [
    { name: '../other.md', path: '../other.md', kind: 'file' },
  ] };
  await assert.rejects(workspace.execute('owner', 'list', { agentId: 'main', path: '' }), /workspace/);
  state.listing = { agentId: 'main', path: '', offset: 0, totalEntries: 10, entries: [] };
  await assert.rejects(workspace.execute('owner', 'list', { agentId: 'main', path: '' }), /no progress/);
});
test('read and save use owner-bound non-running sessions and native expected-hash writes', async () => {
  const { state, workspace } = fixture();
  state.sessionId = null;
  const result = await workspace.execute('owner', 'read', { agentId: 'main', path: 'memory/notes.md' });
  const creation = state.calls.find(call => call.method === 'sessions.create');
  assert.equal(creation.params.displayName, 'Markdown workspace editor');
  assert.match(creation.params.key, /^agent:main:snfx-markdown-[a-f0-9]{64}$/);
  const saved = await workspace.execute('owner', 'save', { agentId: 'main', path: result.path,
    hash: result.hash, content: '# Edited\n' });
  assert.equal(saved.content, '# Edited\n');
  assert.equal(saved.hash, hash(saved.content));
  assert.equal(state.stops, 2);
  assert(!state.calls.some(call => ['agent', 'chat.send', 'tools.invoke'].includes(call.method)));
});
test('stale edits, racing saves, wrong workspaces and retired sessions cannot overwrite documents', async () => {
  for (const failure of ['stale', 'race', 'root', 'session']) {
    const { state, workspace } = fixture();
    const result = await workspace.execute('owner', 'read', { agentId: 'main', path: 'SOUL.md' });
    if (failure === 'stale') state.content = '# External edit';
    if (failure === 'race') state.conflict = true;
    if (failure === 'root') state.wrongRoot = true;
    if (failure === 'session') {
      let describes = 0;
      state.before = method => { if (method === 'sessions.describe' && ++describes === 2) state.revision = 'changed'; };
    }
    const before = state.content;
    await assert.rejects(workspace.execute('owner', 'save', { agentId: 'main', path: result.path,
      hash: result.hash, content: '# My edit' }));
    assert.equal(state.content, before, failure);
    assert.equal(state.stops, 2);
  }
});
test('truncated reads and post-save external changes are explicitly rejected', async () => {
  const { state, workspace } = fixture();
  state.size = MAX_BYTES + 1;
  await assert.rejects(workspace.execute('owner', 'read', { agentId: 'main', path: 'SOUL.md' }), /bounded UTF-8/);
  delete state.size;
  let writes = false;
  state.before = method => {
    if (method === 'sessions.files.set') writes = true;
    else if (method === 'sessions.files.get' && writes) state.content = '# External edit after save';
  };
  await assert.rejects(workspace.execute('owner', 'save', {
    agentId: 'main', path: 'SOUL.md', hash: hash(state.content), content: '# My edit',
  }), error => error.status === 409 && /after saving/.test(error.message));
  assert.equal(state.content, '# External edit after save');
});

class Element {
  constructor(tag, doc) {
    this.tagName = tag;
    this.doc = doc;
    this.children = [];
    this.listeners = {};
    this.attributes = {};
    this.style = {};
    this.value = '';
    this.hidden = false;
    this.isConnected = true;
  }
  append(...children) { for (const child of children) { this.children.push(child); child.parent = this; } }
  appendChild(child) { this.append(child); return child; }
  prepend(...children) { this.children.unshift(...children); }
  replaceChildren(...children) { this.children = []; this.append(...children); if (this.tagName === 'select') this.value = children[0]?.value || ''; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(type, callback) { (this.listeners[type] ||= []).push(callback); }
  removeEventListener() {}
  focus() { this.doc.activeElement = this; }
  remove() { this.isConnected = false; if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
  setPointerCapture() {}
  getBoundingClientRect() { return { left: parseFloat(this.style.left) || 100, top: parseFloat(this.style.top) || 80,
    width: parseFloat(this.style.width) || 700, height: parseFloat(this.style.height) || 600 }; }
  fire(type, detail = {}) {
    const event = { target: this, key: '', preventDefault() {}, ...detail };
    for (const callback of this.listeners[type] || []) callback(event);
  }
}
async function uiFixture() {
  const doc = { activeElement: null, listeners: {}, createElement(tag) { return new Element(tag, doc); },
    addEventListener(type, fn) { this.listeners[type] = fn; }, removeEventListener() {} };
  doc.body = new Element('body', doc);
  const win = { innerWidth: 1200, innerHeight: 900, listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; }, removeEventListener() {} };
  const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/markdownWorkspaceWidget.js'), 'utf8');
  const { createMarkdownWorkspaceWidget } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const state = { content: '# Original', allowDiscard: false, requests: [] };
  const widget = createMarkdownWorkspaceWidget({ document: doc, window: win, confirm: () => state.allowDiscard,
    fetch: async (url, init) => {
      const operation = url.split('/').at(-1);
      const body = JSON.parse(init.body);
      state.requests.push({ operation, body });
      if (state.pending?.operation === operation) await state.pending.promise;
      if (state.fail === operation) return new Response(JSON.stringify({ message: 'File changed; reload first.' }), { status: 409 });
      const result = operation === 'agents' ? { agents: [{ id: 'main', name: 'Main' }] }
        : operation === 'list' ? { agentId: 'main', path: body.path, entries: [
          { path: 'SOUL.md', name: 'SOUL.md', kind: 'file' }], nextOffset: null }
          : { agentId: body.agentId, path: body.path, content: operation === 'save' ? body.content : state.content,
            hash: hash(operation === 'save' ? body.content : state.content) };
      return new Response(JSON.stringify(result));
    } });
  const editor = doc.body.children[0];
  const body = editor.children[1];
  const textarea = body.children.find(child => child.tagName === 'textarea');
  const buttons = body.children[0].children;
  const fileList = widget.element.children.at(-1);
  await widget.refresh();
  return { doc, win, widget, state, editor, textarea, save: buttons[0], reload: buttons[1], fileList };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 10));
test('floating editor opens on double-click/Enter and retains failed, concurrent and unsaved edits', async () => {
  const f = await uiFixture();
  const { editor, textarea, state, save, reload } = f;
  assert.equal(editor.hidden, true);
  f.fileList.children[0].fire('dblclick');
  await settle();
  assert.equal(editor.hidden, false);
  assert.equal(textarea.value, '# Original');
  textarea.value = '# My draft'; textarea.fire('input');
  assert.equal(save.disabled, false);
  f.widget.close();
  assert.equal(editor.hidden, false, 'Cancel close preserves draft');
  state.fail = 'save'; save.fire('click'); await settle();
  assert.equal(textarea.value, '# My draft');
  assert.equal(save.disabled, false);
  state.fail = null;
  let release;
  state.pending = { operation: 'save', promise: new Promise(resolve => { release = resolve; }) };
  save.fire('click');
  await settle();
  textarea.value = '# Newer draft'; textarea.fire('input');
  release(); await settle();
  assert.equal(textarea.value, '# Newer draft', 'Editing while saving never loses newer text');
  assert.equal(save.disabled, false);
  state.pending = null;
  state.allowDiscard = true;
  let readRelease;
  state.pending = { operation: 'read', promise: new Promise(resolve => { readRelease = resolve; }) };
  reload.fire('click'); await settle();
  textarea.value = '# Draft typed while loading'; textarea.fire('input');
  readRelease(); await settle();
  assert.equal(textarea.value, '# Draft typed while loading');
  f.doc.listeners['snfx-auth']({ detail: { authenticated: false } });
  assert.equal(editor.hidden, true);
  assert.equal(textarea.value, '', 'Sign-out clears private document text');
  f.widget.destroy();
});
test('editor keyboard positioning, unload warning and microphone SVG alignment are wired', async () => {
  const f = await uiFixture();
  f.fileList.children[0].fire('keydown', { key: 'Enter' });
  await settle();
  const header = f.editor.children[0];
  header.fire('keydown', { key: 'ArrowRight' });
  assert.equal(f.editor.style.left, '120px');
  header.fire('keydown', { key: 'ArrowRight', shiftKey: true });
  assert.equal(f.editor.style.width, '720px');
  f.textarea.value = '# Unsaved'; f.textarea.fire('input');
  let warned = false;
  f.win.listeners.beforeunload({ preventDefault() { warned = true; } });
  assert(warned);
  const css = fs.readFileSync(path.join(__dirname, '../public/ui/styles/frost-markdown-editor.css'), 'utf8');
  assert.match(css, /z-index: 12010/);
  assert.match(css, /\.frost-markdown-files \{[^}]*align-content: start/);
  assert.match(css, /\.frost-markdown-widget\.frost-media-float:not\(\.is-minimized\) \{[^}]*display: flex;[^}]*flex-direction: column;[^}]*overflow: hidden/);
  assert.match(css, /\.frost-markdown-widget\.frost-media-float > \.frost-markdown-files \{[^}]*flex: 1 1 0;[^}]*min-height: 0;[^}]*max-height: none/);
  assert.match(css, /\.frost-markdown-files \{[^}]*max-height: 24rem/, 'docked browsing stays bounded');
  for (const entry of ['public/index.html', 'public/frost/index.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', entry), 'utf8');
    assert.ok(Number(html.match(/<link rel="stylesheet" href="\/ui\/styles\/frost-markdown-editor\.css\?v=(\d+)"/)?.[1]) >= 3);
  }
  const app = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
  assert.match(app, /muteBtn\.innerHTML = voiceMuteBtn\.innerHTML = microphoneIcon/);
  assert.match(app, /<rect x="9" y="3" width="6" height="12" rx="3">/);
  const style = fs.readFileSync(path.join(__dirname, '../public/css/style.css'), 'utf8');
  assert.match(style, /\.frost-mute-btn\.frost-mic-mute svg \{[^}]*display: block;[^}]*width: 17px;[^}]*height: 17px;/);
  f.widget.destroy();
});
