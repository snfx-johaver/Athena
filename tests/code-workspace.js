'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const crypto = require('node:crypto');
const { createCodeWorkspace, relativePath, editorAssetAllowed, MAX_BYTES } = require('../lib/codeWorkspace');
const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const hash = content => crypto.createHash('sha256').update(content).digest('hex');
function fixture() {
  const state = { calls: [], connections: [], stops: 0, root: '/native/worktrees/owned', sessionId: 'session-1',
    revision: 'r1', files: { 'index.html': '<h1>Game</h1>', 'src/game.js': 'console.log("game");' } };
  const metadata = { id, mode: 'agent', provider: 'openclaw', native_agent_id: 'main',
    native_session_key: 'agent:main:fixture-owned', native_session_id: state.sessionId };
  const gateway = {
    methods: ['sessions.describe', 'sessions.files.list', 'sessions.files.get', 'sessions.files.set', 'sessions.diff'],
    stop() { state.stops++; },
    async request(method, params) {
      state.calls.push({ method, params });
      await state.before?.(method, params);
      assert.equal(params.agentId, 'main');
      if (method !== 'sessions.describe') assert.equal(params.sessionKey, metadata.native_session_key);
      if (method === 'sessions.describe') return { session: state.missing ? null : {
        key: metadata.native_session_key, agentId: 'main', sessionId: state.sessionId,
        workspaceDir: state.root, worktree: state.worktree ?? { id: 'worktree-1', path: state.root, branch: 'frost-fixture' },
        lifecycleRevision: state.revision, hasActiveRun: state.running,
      } };
      if (method === 'sessions.diff') {
        assert.deepEqual(params, { sessionKey: metadata.native_session_key, agentId: 'main',
          scope: 'uncommitted', summaryOnly: false, poll: false });
        return { sessionKey: params.sessionKey, root: state.root, files: [], additions: 0, deletions: 0,
          ...(state.diff || { unavailableReason: 'not_git' }) };
      }
      if (method === 'sessions.files.list') {
        assert.deepEqual(Object.keys(params).sort(), ['agentId', 'path', 'sessionKey']);
        if (state.listing) return state.listing(params);
        const directory = params.path ? params.path + '/' : '';
        const entries = new Map();
        for (const path of Object.keys(state.files)) {
          if (!path.startsWith(directory)) continue;
          const suffix = path.slice(directory.length);
          const name = suffix.split('/')[0];
          entries.set(name, { name, path: directory + name, kind: suffix.includes('/') ? 'directory' : 'file' });
        }
        const rows = [...entries.values()].map(entry => state.symlink === entry.path ? { ...entry, kind: 'symlink' } : entry);
        return { sessionKey: params.sessionKey, root: state.wrongRoot || state.root,
          files: [], browser: { path: params.path, entries: rows.slice(0, 250),
            ...(rows.length > 250 ? { truncated: true } : {}) } };
      }
      if (method === 'sessions.files.set') {
        assert.equal(params.expectedHash, hash(state.files[params.path]));
        assert.deepEqual(params.expectedSource, { workspaceId: 'worktree-1', root: state.root, fileRoot: state.root });
        if (state.conflict) throw Object.assign(new Error('conflict'), { details: { type: 'session_file_conflict' } });
        state.files[params.path] = params.content;
        return { sessionKey: params.sessionKey, root: state.root, source: { workspaceId: 'worktree-1', root: state.root, fileRoot: state.root },
          file: { path: params.path, hash: hash(params.content) } };
      }
      const content = state.files[params.path];
      return { sessionKey: params.sessionKey, root: state.wrongRoot || state.root,
        source: state.source || { workspaceId: 'worktree-1', root: state.root, fileRoot: state.root }, file: {
        path: params.path, contentEncoding: 'utf8', content, hash: hash(content), size: state.badSize ?? Buffer.byteLength(content),
        truncated: state.truncated, ...(state.invalidFile || {}),
      } };
    },
  };
  const workspace = createCodeWorkspace({ connect: async options => { state.connections.push(options); return gateway; },
    readConversation: async owner => owner === 'owner' ? metadata : null });
  const execute = (operation, input = {}) => workspace.execute('owner', operation, { conversationId: id, ...input });
  return { state, metadata, gateway, workspace, execute };
}
test('Code uses the shared widget lifecycle and native view contracts after selecting a file', async t => {
  class Element extends EventTarget {
    constructor(tag) { super(); Object.assign(this, { tag, children: [], dataset: {}, attributes: {}, hidden: false }); }
    setAttribute(key, value) { this.attributes[key] = value; }
    removeAttribute(key) { delete this.attributes[key]; }
    append(...children) { this.children.push(...children); }
    appendChild(child) { this.append(child); }
    replaceChildren(...children) { this.children = children; }
    click() { this.dispatchEvent(new Event('click')); }
  }
  const doc = { createElement: tag => new Element(tag) };
  const calls = [];
  let registered, shown = 0, hidden = 0, text = '';
  const previousWindow = global.window;
  global.window = { ace: {
    config: { set() {}, loadModule() {} },
    edit: () => ({ getValue: () => text, setValue: value => { text = value; },
      setOptions() {}, setTheme() {}, setReadOnly() {}, resize() {},
      session: { on() {}, setMode() {} } }),
  } };
  t.after(() => { global.window = previousWindow; });
  const { mount } = require('../public/js/frost/codeWorkspace');
  assert.throws(() => mount({}, { document: doc }), /widget surface/);
  const workspace = mount({}, {
    document: doc,
    registerWidget: element => {
      registered = element;
      return { show: () => { shown++; registered.isConnected = true; return true; },
        hide: () => { hidden++; registered.isConnected = false; } };
    },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      const operation = url.split('/').at(-1);
      calls.push({ operation, body });
      return { ok: true, json: async () => operation === 'list'
        ? { entries: [{ path: 'index.html', kind: 'file' }] }
        : operation === 'read' ? { path: 'index.html', content: '<h1>Sample</h1>', hash: hash('<h1>Sample</h1>') }
          : { content: operation === 'preview' ? '<h1>Preview</h1>' : 'Actual native record' } };
    },
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const find = (element, predicate) => predicate(element) ? element
    : element.children.map(child => find(child, predicate)).find(Boolean);
  workspace.show(id);
  await settle();
  assert.equal(shown, 1);
  assert.equal(registered.className, 'frost-cc-panel frost-code-workspace');
  find(registered, element => element.tag === 'button' && element.textContent === 'index.html').click();
  await settle();
  assert.equal(workspace.selectedFile(), 'index.html');
  for (const name of ['Preview', 'Changes', 'Output']) {
    find(registered, element => element.tag === 'button' && element.textContent === name).click();
    await settle();
    assert.deepEqual(calls.at(-1).body, { conversationId: id }, 'View requests cannot carry an unsupported file path');
  }
  workspace.hide();
  workspace.clear();
  assert.equal(hidden, 2);
});
test('Code only accepts owner-bound relative non-secret project paths and never browser authorities', async () => {
  for (const path of ['../file', '/file', 'C:\\file', 'a\\b', 'a/../b', '.git/config', 'node_modules/x',
    '.env', 'src/.env.local', 'secrets.json', 'private.key', 'file%2fsecret', 'a//b', 'file\0', 'file.']) {
    assert.throws(() => relativePath(path), /non-secret/);
  }
  assert.equal(relativePath('src/game.js'), 'src/game.js');
  const { workspace, execute, state } = fixture();
  await assert.rejects(execute('read', { path: 'index.html', agentId: 'other' }), /Unsupported/);
  await assert.rejects(execute('exec', { command: 'echo no' }), /Unsupported/);
  await assert.rejects(workspace.execute('other', 'list', { conversationId: id }), /not found/);
  await assert.rejects(workspace.execute('', 'list', { conversationId: id }), /Sign in/);
  await assert.rejects(execute('save', { path: 'index.html', content: 'x' }), /revision/);
  await assert.rejects(execute('save', { path: 'index.html', content: '\u{1f600}'.repeat(MAX_BYTES / 2), hash: hash('x') }), /512 KiB/);
  assert.equal(state.calls.length, 0);
});
test('editor vendor assets expose only closed stock asset kinds, not directories or host paths', () => {
  for (const asset of ['ace.js', 'ext-modelist.js', 'theme-tomorrow.js', 'theme-tomorrow_night.js', 'mode-javascript.js', 'mode-c_cpp.js']) {
    assert.equal(editorAssetAllowed(asset), true, asset);
  }
  for (const asset of ['../package.json', 'mode-../ace.js', 'C:\\ace.js', 'package.json', '.env', 'mode-x.js/other',
    'theme-monokai.js', '../theme-tomorrow.js', 'theme-tomorrow.js/other', 'theme-tomorrow.js?raw',
    'theme-tomorrow.js.map']) {
    assert.equal(editorAssetAllowed(asset), false, asset);
  }
});
test('native worktree lists relative files; reads/saves use exact session authority and optimistic revision', async () => {
  const { execute, state } = fixture();
  state.worktree = { id: 'worktree-1', branch: 'frost-fixture',
    repoRoot: '/native/empty-source/workspace', canonicalWorkspaceDir: '/native/empty-source/workspace' };
  state.files['.env'] = 'private fixture';
  const list = await execute('list');
  assert.deepEqual(list.entries.map(entry => entry.path), ['index.html', 'src']);
  assert.equal(list.projectPath, 'frost-' + id);
  assert(!JSON.stringify(list).includes(state.root), 'Host workspace path is not a browser authority or response field');
  const file = await execute('read', { path: 'src/game.js' });
  assert(state.connections.every(connection => connection.writing === false),
    'Read-only views must not request the native editor grant');
  assert.equal(file.hash, hash(file.content));
  const saved = await execute('save', { path: file.path, hash: file.hash, content: 'const game = "🎮";' });
  assert.equal(state.connections.at(-1).writing, true, 'Only an owned save requests the existing native editor grant');
  assert.equal(saved.content, 'const game = "🎮";');
  assert.equal(saved.hash, hash(saved.content));
  assert.equal(state.stops, 3);
  assert(state.calls.every(call => ['sessions.describe', 'sessions.files.list', 'sessions.files.get', 'sessions.files.set'].includes(call.method)));
});
test('symlinks, outside roots, stale revisions, native races and active runs fail closed', async () => {
  for (const failure of ['leaf-link', 'folder-link', 'root', 'stale', 'race', 'running', 'session', 'workspace']) {
    const { execute, state } = fixture();
    const file = await execute('read', { path: 'src/game.js' });
    if (failure === 'leaf-link') state.symlink = 'src/game.js';
    if (failure === 'folder-link') state.symlink = 'src';
    if (failure === 'root') state.wrongRoot = '/different-workspace';
    if (failure === 'stale') state.files[file.path] = 'changed externally';
    if (failure === 'race') state.conflict = true;
    if (failure === 'running') state.running = true;
    if (['session', 'workspace'].includes(failure)) {
      let count = 0;
      state.before = method => {
        if (method === 'sessions.describe' && ++count === 2) {
          if (failure === 'session') state.sessionId = 'replacement';
          else state.root = '/new-root';
        }
      };
    }
    const before = state.files[file.path];
    await assert.rejects(execute('save', { path: file.path, hash: file.hash, content: 'my edit' }), undefined, failure);
    assert.equal(state.files[file.path], before, failure);
  }
});
test('bounded UTF-8/hash checks and post-write readback reject invalid or changed file evidence', async () => {
  for (const change of [{ size: 999 }, { hash: '0'.repeat(64) }, { contentEncoding: 'base64' }, { truncated: true }]) {
    const { execute, state } = fixture();
    state.invalidFile = change;
    await assert.rejects(execute('read', { path: 'index.html' }), /bounded UTF-8/);
  }
  const { execute, state } = fixture();
  let saved = false;
  state.before = method => {
    if (method === 'sessions.files.set') saved = true;
    else if (method === 'sessions.files.get' && saved) state.files['index.html'] = 'external after save';
  };
  await assert.rejects(execute('save', { path: 'index.html', hash: hash(state.files['index.html']), content: 'edit' }), /after saving/);
});
test('preview bundles actual local HTML/CSS/JS/module/SVG assets into an opaque network-restricted document', async () => {
  const { execute, state } = fixture();
  state.files['index.html'] = '<link rel="stylesheet" href="style.css"><img src="icon.svg"><script type="module" src="src/game.js"></script>';
  state.files['style.css'] = 'body { background: url(icon.svg); color: red; }';
  state.files['icon.svg'] = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
  state.files['src/game.js'] = 'import { score } from "./score.js"; console.log(score);';
  state.files['src/score.js'] = 'export const score = 7;';
  const preview = await execute('preview');
  assert.equal(preview.supported, true);
  assert.equal(preview.sandbox, 'allow-scripts');
  assert.match(preview.content, /Content-Security-Policy/);
  assert.match(preview.content, /connect-src 'none'/);
  assert.match(preview.content, /frame-src 'none'/);
  assert.match(preview.content, /href="data:text\/css;base64,/);
  assert.match(preview.content, /src="data:text\/javascript;base64,/);
  assert.match(preview.content, /src="data:image\/svg\+xml;base64,/);
  const js = /src="data:text\/javascript;base64,([^"]+)"/.exec(preview.content)[1];
  assert.match(Buffer.from(js, 'base64').toString('utf8'), /from "data:text\/javascript;base64,/);
  assert(!JSON.stringify(preview).includes(state.root));
});
test('unsupported external/binary/dynamic preview and output report honest limitations without guessed RPCs', async () => {
  for (const html of ['<script src="http://127.0.0.1/private"></script>',
    '<script src="../outside.js"></script>', '<img src="photo.png">', '<script>import("./game.js")</script>']) {
    const { execute, state } = fixture();
    state.files['index.html'] = html;
    const result = await execute('preview');
    assert.equal(result.unsupported, true);
    assert.equal(result.supported, false);
    assert.equal(Object.hasOwn(result, 'content'), false);
  }
  const { execute, state, gateway } = fixture();
  for (const operation of ['output', 'changes']) {
    const result = await execute(operation);
    assert.equal(result.unsupported, true);
    assert.match(result.message, /not a Git checkout|No safe native project output/);
  }
  assert(state.calls.every(call => ['sessions.describe', 'sessions.files.list', 'sessions.diff'].includes(call.method)));
  gateway.methods = ['sessions.describe'];
  await assert.rejects(execute('list'), /stock workspace API/);
  state.missing = true;
  await assert.rejects(execute('list'), /Send your project task/);
  state.missing = false;
  state.worktree = false;
  await assert.rejects(execute('list'), /Send your project task/);
});
test('output displays only actual bounded native project file evidence and does not imply a live run', async () => {
  const { execute, state } = fixture();
  state.files['.frost/output.txt'] = 'native npm test output\npassed 3';
  const output = await execute('output');
  assert.equal(output.supported, true);
  assert.equal(output.content, state.files['.frost/output.txt']);
  assert.equal(output.hash, hash(output.content));
  assert.match(output.message, /not a live process stream/);
  assert(state.calls.every(call => ['sessions.describe', 'sessions.files.list', 'sessions.files.get'].includes(call.method)));
});
test('retired ownership and cancelled views stop native requests without writes', async () => {
  const { workspace, metadata, state } = fixture();
  const controller = new AbortController();
  state.before = method => {
    if (method === 'sessions.files.get') controller.abort(new Error('caller left'));
  };
  await assert.rejects(workspace.execute('owner', 'read', { conversationId: id, path: 'index.html' }, controller.signal), /caller left/);
  assert.equal(state.stops, 1);
  assert(!state.calls.some(call => call.method === 'sessions.files.set'));
  delete state.before;
  state.before = method => { if (method === 'sessions.files.get') metadata.native_session_id = 'retired'; };
  await assert.rejects(workspace.execute('owner', 'save', { conversationId: id, path: 'index.html',
    hash: hash(state.files['index.html']), content: 'edit' }), /conversation changed/);
  assert(!state.calls.some(call => call.method === 'sessions.files.set'));
});
test('native Git changes use the exposed stock diff scope, remove secret paths and never execute commands', async () => {
  const { execute, state } = fixture();
  const patch = 'diff --git a/index.html b/index.html\n+<h1>game</h1>';
  state.diff = { files: [
    { path: 'index.html', status: 'modified', additions: 1, deletions: 0, patch },
    { path: '.env', status: 'modified', additions: 1, deletions: 0, patch: 'private fixture content' },
  ], additions: 2, deletions: 0 };
  const changes = await execute('changes');
  assert.equal(changes.supported, true);
  assert.equal(changes.content, patch);
  assert.equal(changes.additions, 1);
  assert.deepEqual(changes.files.map(file => file.path), ['index.html']);
  assert(!JSON.stringify(changes).includes('private fixture'));
  assert(!JSON.stringify(changes).includes(state.root));
  assert(state.calls.every(call => ['sessions.describe', 'sessions.diff'].includes(call.method)));
});
test('native computing, wrong-root and malformed Git responses cannot masquerade as empty changes', async () => {
  const { execute, state } = fixture();
  state.diff = { computing: true };
  const computing = await execute('changes');
  assert.equal(computing.supported, false);
  assert.equal(computing.computing, true);
  assert.equal(Object.hasOwn(computing, 'files'), false);
  state.diff = { root: '/other', files: [], additions: 0, deletions: 0 };
  await assert.rejects(execute('changes'), /did not match/);
  state.diff = { files: [{ path: '../outside', status: 'added', additions: 1, deletions: 0 }], additions: 1, deletions: 0 };
  await assert.rejects(execute('changes'), /inside this conversation project/);
});
test('stock truncated directory views are disclosed instead of inventing native pagination', async () => {
  const { execute, state } = fixture();
  for (let i = 0; i < 260; i++) state.files[`file-${i}.txt`] = 'fixture';
  const result = await execute('list');
  assert.equal(result.truncated, true);
  assert.equal(result.nextOffset, null);
  assert.equal(result.entries.length, 250);
  assert.match(result.message, /no unsupported pagination RPC/);
});
test('current native structured worktree authority is required; valid legacy boolean worktrees remain usable', async () => {
  const { execute, state } = fixture();
  state.worktree = { id: 'worktree-1', path: '/outside', branch: 'frost-fixture' };
  await assert.rejects(execute('read', { path: 'index.html' }), /Send your project task/);
  state.worktree = true;
  const file = await execute('read', { path: 'index.html' });
  assert.equal(file.path, 'index.html');
  assert.equal(file.content, state.files['index.html']);
  state.source = { workspaceId: 'different-workspace', root: '/outside', fileRoot: '/outside' };
  await assert.rejects(execute('read', { path: 'index.html' }), /current native file source/);
});
