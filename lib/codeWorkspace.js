'use strict';

const { displayText: assistantText } = require('../public/js/frost/persona');

const crypto = require('node:crypto');
const { nativeConversationBinding } = require('./nativeAgentMode');
const { selectCodeModel } = require('./codeModelPolicy');
const { managedWorktree } = require('./frostExperience');
const MAX_BYTES = 512 * 1024;
const PAGE_SIZE = 250;
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024;
const MAX_PREVIEW_FILES = 32;
const digest = content => crypto.createHash('sha256').update(content).digest('hex');
const EDITOR_ASSETS = new Set(['ace.js', 'ext-language_tools.js', 'ext-searchbox.js', 'ext-modelist.js',
  ...['textmate', 'github_dark', 'tomorrow', 'tomorrow_night'].map(name => `theme-${name}.js`),
  ...['javascript', 'json', 'html', 'css', 'xml'].map(name => `worker-${name}.js`)]);
function editorAssetAllowed(name) {
  return typeof name === 'string' && (EDITOR_ASSETS.has(name) || /^mode-[a-z0-9_]{1,64}\.js$/.test(name));
}
class CodeWorkspaceError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const fail = (status, code, message) => { throw new CodeWorkspaceError(status, code, message); };
function projectRoot(conversationId) {
  if (typeof conversationId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(conversationId)) {
    fail(400, 'code_conversation_required', 'Choose an owned native conversation.');
  }
  return `frost-${conversationId.toLowerCase()}`;
}
function excluded(part) {
  return /^(?:\.git|node_modules|\.env(?:\..*)?|\.ssh|\.aws|\.azure|\.kube|\.docker|\.git-credentials|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|secrets?(?:\..*)?|credentials?(?:\..*)?|auth(?:\..*)?|service[-_]account(?:\..*)?)$/i.test(part)
    || /\.(?:pem|key|p12|pfx|keystore)$/i.test(part);
}
function relativePath(value, directory = false) {
  if (typeof value !== 'string' || value.length > 1024 || /[\\:%?#\u0000-\u001f\u007f]/.test(value)
      || value.split('/').length > 32
      || value.startsWith('/') || !directory && !value
      || value && value.split('/').some(part => !part || part === '.' || part === '..'
        || /[. ]$/.test(part) || excluded(part))) {
    fail(400, 'code_invalid_path', 'Choose a non-secret file inside this conversation project.');
  }
  return value;
}
function unsafeEntry(entry) {
  return entry?.kind === 'symlink' || entry?.symlink === true || entry?.isSymlink === true
    || entry?.outsideRoot === true || entry?.contained === false;
}
function fileSource(raw, root) {
  if (raw.source === undefined) return undefined;
  const source = raw.source;
  if (!source || typeof source.workspaceId !== 'string' || !source.workspaceId || source.workspaceId.length > 1024
      || source.root !== root && source.root !== null || source.fileRoot !== root && source.fileRoot !== null) {
    fail(502, 'code_invalid_source', 'OpenClaw did not confirm the current native file source.');
  }
  return { workspaceId: source.workspaceId, root: source.root, fileRoot: source.fileRoot };
}
function nativeChanges(raw, root, sessionKey, projectPath) {
  if (raw?.sessionKey !== sessionKey || raw.root !== undefined && raw.root !== root) {
    fail(502, 'code_invalid_changes', 'Native Git changes did not match the current project.');
  }
  if (raw.computing === true) return { projectPath, supported: false, computing: true,
    message: 'Native Git changes are still being computed. Refresh to read the completed result; empty files are not evidence of no changes.' };
  if (raw.unavailableReason !== undefined) {
    if (!['unknown_session', 'not_git', 'unknown_commit', 'workspace_stopped'].includes(raw.unavailableReason)) {
      fail(502, 'code_invalid_changes', 'OpenClaw returned an unknown Git availability state.');
    }
    return { projectPath, supported: false, unsupported: true,
      message: raw.unavailableReason === 'not_git' ? assistantText('The native project is not a Git checkout yet. Ask Frost to initialize Git with its native tools if needed.')
        : 'The native checkout is unavailable. Reopen the project after its native session is ready.' };
  }
  if (raw.root !== root || !Array.isArray(raw.files) || raw.files.length > 1000
      || !Number.isSafeInteger(raw.additions) || raw.additions < 0
      || !Number.isSafeInteger(raw.deletions) || raw.deletions < 0) {
    fail(502, 'code_invalid_changes', 'OpenClaw returned invalid bounded native Git evidence.');
  }
  const paths = new Set();
  let bytes = 0;
  const files = [];
  for (const file of raw.files) {
    if (!file || !['added', 'modified', 'deleted', 'renamed'].includes(file.status)
        || !Number.isSafeInteger(file.additions) || file.additions < 0
        || !Number.isSafeInteger(file.deletions) || file.deletions < 0
        || file.patch !== undefined && (typeof file.patch !== 'string' || Buffer.byteLength(file.patch) > MAX_BYTES
          || Buffer.from(file.patch, 'utf8').toString('utf8') !== file.patch)) {
      fail(502, 'code_invalid_changes', 'OpenClaw returned invalid native file changes.');
    }
    const checked = [file.path, ...(file.oldPath === undefined ? [] : [file.oldPath])];
    if (checked.some(value => typeof value !== 'string')) fail(502, 'code_invalid_changes', 'Native change paths were not confirmed.');
    const secret = checked.some(value => value.split('/').some(excluded));
    for (const value of checked) {
      if (!secret) relativePath(value);
      else if (!value || /^[\\/]/.test(value) || /[\\:%?#\u0000-\u001f]/.test(value)
          || value.split('/').some(part => !part || part === '.' || part === '..')) {
        fail(502, 'code_invalid_changes', 'Native changes referenced a path outside the project.');
      }
    }
    if (paths.has(file.path)) fail(502, 'code_invalid_changes', 'Native changes contained duplicate file paths.');
    paths.add(file.path);
    if (secret) continue;
    bytes += Buffer.byteLength(file.patch || '');
    if (bytes > MAX_PREVIEW_BYTES) fail(413, 'code_changes_limit', 'Native Git patches exceeded the bounded view size.');
    files.push({ path: file.path, status: file.status, additions: file.additions, deletions: file.deletions,
      ...(file.oldPath === undefined ? {} : { oldPath: file.oldPath }),
      ...(file.patch === undefined ? {} : { patch: file.patch }),
      ...(file.binary === true ? { binary: true } : {}),
      ...(file.truncated === true ? { truncated: true } : {}) });
  }
  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);
  if (!Number.isSafeInteger(additions) || !Number.isSafeInteger(deletions)) {
    fail(502, 'code_invalid_changes', 'Native change counts exceeded the bounded representation.');
  }
  return { projectPath, supported: true, kind: 'native-git-diff', scope: 'uncommitted', files,
    content: files.map(file => file.patch || `${file.status} ${file.path} (+${file.additions}/-${file.deletions})`).join('\n'),
    additions, deletions,
    truncated: raw.truncated === true || files.some(file => file.truncated),
    message: 'Actual native uncommitted Git changes. Secret paths are excluded; binary or bounded patches may have metadata only.' };
}
function boundedFile(raw, path, root, sessionKey) {
  const file = raw?.file;
  if (raw?.root !== root || raw.sessionKey !== sessionKey || unsafeEntry(raw) || unsafeEntry(file)
      || !file || file.path !== path || file.missing || file.truncated === true
      || file.contentEncoding !== 'utf8' || typeof file.content !== 'string'
      || Buffer.byteLength(file.content, 'utf8') > MAX_BYTES
      || Buffer.from(file.content, 'utf8').toString('utf8') !== file.content
      || file.size !== Buffer.byteLength(file.content, 'utf8') || file.hash !== digest(file.content)) {
    fail(502, 'code_invalid_file', 'OpenClaw did not confirm a contained, bounded UTF-8 file and revision.');
  }
  return { content: file.content, hash: file.hash };
}
function staticPreview(file, content) {
  const policy = "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'";
  return { supported: true, kind: 'static-html', path: 'index.html', hash: file.hash,
    sandbox: 'allow-scripts',
    content: `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">${content}`,
    message: 'Isolated static preview with bounded project text assets. No server, network access, workers or authenticated app origin.' };
}
async function replaceAsync(text, pattern, transform) {
  const matches = [...text.matchAll(pattern)];
  if (matches.length > 256) fail(409, 'code_preview_unsupported', 'Static preview exceeds its bounded resource-reference count.');
  const replacements = [];
  let bytes = Buffer.byteLength(text);
  for (const match of matches) {
    const replacement = await transform(match);
    bytes += Buffer.byteLength(replacement) - Buffer.byteLength(match[0]);
    if (bytes > MAX_PREVIEW_BYTES) fail(409, 'code_preview_unsupported', 'Bundled static preview exceeds its 4 MiB bound.');
    replacements.push(replacement);
  }
  let result = '';
  let offset = 0;
  for (let i = 0; i < matches.length; i++) {
    result += text.slice(offset, matches[i].index) + replacements[i];
    offset = matches[i].index + matches[i][0].length;
  }
  return result + text.slice(offset);
}
async function bundlePreview(file, readAsset) {
  const unsupported = message => fail(409, 'code_preview_unsupported', message);
  let bytes = Buffer.byteLength(file.content);
  const assets = new Map();
  const active = new Set();
  const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
    '.svg': 'image/svg+xml', '.json': 'application/json', '.txt': 'text/plain' };
  function assetPath(reference, parent) {
    if (/^(?:data:|#)/i.test(reference)) return null;
    if (!reference || /[\\:%?#&\u0000-\u0020]/.test(reference) || reference.startsWith('/')) {
      unsupported('Preview references must be literal relative project paths; external URLs and encoded paths are not supported.');
    }
    const base = parent.split('/').slice(0, -1);
    for (const part of reference.split('/')) {
      if (part === '.') continue;
      if (part === '..') {
        if (!base.length) unsupported('Preview assets cannot leave the conversation project.');
        base.pop();
      } else base.push(part);
    }
    return relativePath(base.join('/'));
  }
  async function script(content, parent) {
    // Literal static module dependencies can be bundled. Dynamic imports and
    // workers require a native artifact/server capability, never an app URL.
    if (/\bimport\s*\(|\b(?:Worker|SharedWorker)\s*\(/.test(content)) {
      unsupported('Dynamic module imports and workers require a native preview artifact; this bridge only supports bounded static files.');
    }
    return replaceAsync(content, /\b(?:import\s*(?:[^'";]*?\s+from\s*)?|export\s+[^'";]*?\s+from\s*)(['"])([^'"]+)\1/g,
      async match => match[0].slice(0, -match[2].length - 1) + await asset(match[2], parent) + match[1]);
  }
  async function css(content, parent) {
    if (/@import\b/i.test(content)) unsupported('CSS imports require a native preview artifact. Use a project stylesheet without imports.');
    return replaceAsync(content, /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi,
      async match => `url("${await asset(match[2].trim(), parent)}")`);
  }
  async function asset(reference, parent) {
    const path = assetPath(reference, parent);
    if (path === null) return reference;
    if (active.has(path)) unsupported('Cyclic static module assets require a native preview artifact.');
    if (assets.has(path)) return assets.get(path);
    if (assets.size + active.size >= MAX_PREVIEW_FILES) unsupported('Static preview exceeds its 32-file bound.');
    const extension = require('node:path').posix.extname(path).toLowerCase();
    if (!mime[extension]) unsupported('The native UTF-8 file bridge cannot bundle binary assets. Use data assets or a native preview artifact.');
    active.add(path);
    try {
      const source = await readAsset(path);
      bytes += Buffer.byteLength(source.content);
      if (bytes > MAX_PREVIEW_BYTES) unsupported('Static preview exceeds its 4 MiB text-asset bound.');
      let content = source.content;
      if (['.js', '.mjs'].includes(extension)) content = await script(content, path);
      if (extension === '.css') content = await css(content, path);
      const url = `data:${mime[extension]};base64,${Buffer.from(content).toString('base64')}`;
      assets.set(path, url);
      return url;
    } finally { active.delete(path); }
  }
  let content = await replaceAsync(file.content, /<(script|link|img|source|audio|video)\b[^>]*>/gi, async match => {
    const tag = match[0];
    const attribute = match[1].toLowerCase() === 'link' ? 'href' : 'src';
    const pattern = new RegExp(`\\b${attribute}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\\x60]+))`, 'i');
    const reference = pattern.exec(tag);
    if (!reference) return tag;
    const url = await asset(reference[1] ?? reference[2] ?? reference[3], 'index.html');
    return tag.slice(0, reference.index) + `${attribute}="${url}"`
      + tag.slice(reference.index + reference[0].length);
  });
  content = await replaceAsync(content, /(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)/gi, async match =>
    match[1] + (/\bsrc\s*=/i.test(match[1]) ? match[2] : await script(match[2], 'index.html')) + match[3]);
  content = await replaceAsync(content, /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi,
    async match => match[1] + await css(match[2], 'index.html') + match[3]);
  if (Buffer.byteLength(content) > MAX_PREVIEW_BYTES) unsupported('Bundled static preview exceeds its 4 MiB bound.');
  return staticPreview(file, content);
}
function createCodeWorkspace({ connect, readConversation, enabled = () => true }) {
  async function execute(owner, operation, input, signal) {
    signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000);
    if (!owner) fail(401, 'code_auth_required', 'Sign in to open project files.');
    if (!enabled()) fail(409, 'code_native_required', 'Native OpenClaw mode is required.');
    const keys = operation === 'save' ? ['conversationId', 'path', 'content', 'hash']
      : operation === 'list' ? ['conversationId', 'path', 'offset']
        : operation === 'read' ? ['conversationId', 'path'] : ['conversationId'];
    if (!['list', 'read', 'save', 'changes', 'output', 'preview'].includes(operation)
        || !input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !keys.includes(key))) {
      fail(400, 'code_invalid_request', assistantText('Unsupported project request. Execution belongs to Frost native chat.'));
    }
    const projectPath = projectRoot(input.conversationId);
    const path = ['list', 'read', 'save'].includes(operation) ? relativePath(input.path ?? '', operation === 'list') : '';
    if (operation === 'list' && (!Number.isSafeInteger(input.offset ?? 0) || (input.offset ?? 0) < 0)) {
      fail(400, 'code_invalid_offset', 'Invalid project page.');
    }
    if (operation === 'save' && (typeof input.content !== 'string' || Buffer.byteLength(input.content) > MAX_BYTES
        || Buffer.from(input.content, 'utf8').toString('utf8') !== input.content || !/^[a-f0-9]{64}$/.test(input.hash || ''))) {
      fail(400, 'code_invalid_save', 'A current revision and at most 512 KiB of valid UTF-8 are required.');
    }
    const initial = await nativeConversationBinding(input.conversationId, owner, readConversation);
    if (initial.error) fail(initial.status, 'code_conversation_unavailable', initial.error);
    const agentId = initial.agentId || 'main';
    if (initial.conversation.provider !== 'openclaw' || agentId !== 'main') {
      fail(409, 'code_main_required', assistantText('Code uses Frost’s main native reasoning identity.'));
    }
    const sessionKey = initial.sessionKey;
    async function assertOwned() {
      signal?.throwIfAborted();
      const current = await nativeConversationBinding(input.conversationId, owner, readConversation);
      if (current.error || current.sessionKey !== sessionKey || current.sessionId !== initial.sessionId
          || (current.agentId || 'main') !== agentId || current.conversation.provider !== 'openclaw') {
        fail(409, 'code_conversation_retired', 'This native conversation changed. Reopen its project.');
      }
    }
    let gateway;
    try {
      await assertOwned();
      gateway = await connect({ writing: operation === 'save' });
      let requestCount = 0;
      async function request(method, params) {
        await assertOwned();
        if (++requestCount > 256) fail(413, 'code_request_limit', 'Project inspection exceeded its bounded native request budget.');
        if (!Array.isArray(gateway.methods) || !gateway.methods.includes(method)) {
          fail(503, 'code_api_unavailable', 'OpenClaw does not expose the required stock workspace API. No host filesystem fallback is used.');
        }
        const raw = await gateway.request(method, params, 20000);
        await assertOwned();
        return raw;
      }
      const describe = async () => (await request('sessions.describe', { key: sessionKey, agentId }))?.session;
      const session = await describe();
      if (!session || session.key !== sessionKey || session.agentId !== agentId || !session.sessionId
          || initial.sessionId && initial.sessionId !== session.sessionId || session.archived || !managedWorktree(session)) {
        fail(409, 'code_session_unavailable', assistantText('Send your project task to Frost first. The web app does not create sessions or projects.'));
      }
      async function assertSession(writing = false) {
        const current = await describe();
        if (current?.key !== sessionKey || current.agentId !== agentId || current.sessionId !== session.sessionId
            || current.lifecycleRevision !== session.lifecycleRevision || current.workspaceDir !== session.workspaceDir
            || current.archived || !managedWorktree(current) || current.worktree?.id !== session.worktree?.id
            || writing && current.hasActiveRun) {
          fail(409, 'code_session_changed', assistantText('The native session changed or is writing. Wait for Frost and reload before saving.'));
        }
      }
      const root = session.workspaceDir;
      if (typeof root !== 'string' || !root || root.length > 4096) fail(502, 'code_invalid_root', 'Native workspace root was not confirmed.');
      if (operation === 'changes') {
        const raw = await request('sessions.diff', { sessionKey, agentId, scope: 'uncommitted', summaryOnly: false, poll: false });
        await assertSession();
        return nativeChanges(raw, root, sessionKey, projectPath);
      }
      async function listing(directory) {
        const raw = await request('sessions.files.list', { sessionKey, agentId, path: directory });
        const browser = raw?.browser;
        if (raw?.root !== root || raw.sessionKey !== sessionKey || browser?.path !== directory
            || unsafeEntry(raw) || !Array.isArray(browser.entries) || browser.entries.length > PAGE_SIZE) {
          fail(502, 'code_invalid_listing', 'Native directory containment or pagination was not confirmed.');
        }
        for (const entry of browser.entries) {
          if (!entry || typeof entry.name !== 'string' || !entry.name || /[\\/\u0000-\u001f]/.test(entry.name)
              || entry.path !== (directory ? directory + '/' : '') + entry.name
              || !['file', 'directory', 'symlink'].includes(entry.kind)) {
            fail(502, 'code_invalid_listing', 'OpenClaw returned an invalid project entry.');
          }
        }
        return browser;
      }
      // Inspect each ancestor using the stock no-follow directory view. Never
      // create missing directories, and never dereference a listed symlink.
      async function assertPath(fullPath, directory) {
        if (!fullPath) return;
        const parts = fullPath.split('/');
        const count = parts.length;
        for (let i = 0; i < count; i++) {
          const parent = parts.slice(0, i).join('/');
          const page = await listing(parent);
          const found = page.entries.find(entry => entry.name === parts[i]);
          if (!found && page.truncated === true) fail(413, 'code_listing_limit', 'The stock directory view is truncated. Choose a smaller native project directory.');
          const expectedKind = !directory && i === parts.length - 1 ? 'file' : 'directory';
          if (!found || found.kind !== expectedKind || unsafeEntry(found)) {
            fail(409, 'code_project_unavailable', assistantText('Frost must create this project with native tools; missing or symlinked folders cannot be opened.'));
          }
        }
      }
      const fullPath = operation === 'preview' ? 'index.html' : operation === 'output' ? '.frost/output.txt' : path;
      try { await assertPath(fullPath, operation === 'list'); }
      catch (error) {
        if (operation === 'output' && error.code === 'code_project_unavailable') {
          return { projectPath, supported: false, unsupported: true,
            message: assistantText('No safe native project output artifact exists. Ask Frost to save build/test results to .frost/output.txt; the web app does not run commands.') };
        }
        throw error;
      }
      if (operation === 'list') {
        const offset = input.offset ?? 0;
        const raw = await listing(fullPath);
        const entries = raw.entries.slice(offset, offset + PAGE_SIZE).filter(entry => !unsafeEntry(entry) && !excluded(entry.name)).map(entry => {
          const relative = entry.path;
          relativePath(relative, entry.kind === 'directory');
          return { path: relative, name: entry.name, kind: entry.kind };
        });
        await assertSession();
        return { projectPath, path, entries, nextOffset: null,
          ...(raw.truncated === true ? { truncated: true, message: 'Stock OpenClaw returned a bounded, truncated directory view; no unsupported pagination RPC is used.' } : {}) };
      }
      const requestedPath = fullPath;
      async function read() {
        const raw = await request('sessions.files.get', { sessionKey, agentId, path: requestedPath });
        return { file: boundedFile(raw, requestedPath, root, sessionKey), source: fileSource(raw, root) };
      }
      const currentFile = await read();
      const file = currentFile.file;
      await assertSession(operation === 'save');
      if (operation === 'output') return { projectPath, supported: true, kind: 'native-project-file',
        path: fullPath, ...file,
        message: assistantText('Saved native project output, not a live process stream. This file may be from an earlier run; ask Frost for current results.') };
      if (operation === 'preview') {
        try {
          const preview = await bundlePreview(file, async assetPath => {
            const nativePath = assetPath;
            await assertPath(nativePath, false);
            const raw = await request('sessions.files.get', { sessionKey, agentId, path: nativePath });
            if (JSON.stringify(fileSource(raw, root)) !== JSON.stringify(currentFile.source)) {
              fail(409, 'code_session_changed', 'Native preview assets changed workspace source. Reopen the project.');
            }
            return boundedFile(raw, nativePath, root, sessionKey);
          });
          await assertSession();
          return { projectPath, ...preview };
        } catch (error) {
          if (error.code === 'code_preview_unsupported') {
            return { supported: false, unsupported: true, projectPath, message: error.message };
          }
          throw error;
        }
      }
      if (operation === 'read') return { projectPath, path, ...file };
      if (file.hash !== input.hash) fail(409, 'code_conflict', 'This file changed. Reload its latest revision before saving.');
      const saved = await request('sessions.files.set', { sessionKey, agentId, path: requestedPath,
        content: input.content, expectedHash: input.hash,
        ...(currentFile.source ? { expectedSource: currentFile.source } : {}) });
      if (saved?.sessionKey !== sessionKey || saved.root !== root || unsafeEntry(saved) || unsafeEntry(saved.file)
          || saved.file?.path !== requestedPath || saved.file.hash !== digest(input.content)
          || saved.source !== undefined && JSON.stringify(fileSource(saved, root)) !== JSON.stringify(currentFile.source)) {
        fail(502, 'code_save_unconfirmed', 'Save was not confirmed. Reload before retrying.');
      }
      const readback = await read();
      await assertSession();
      if (readback.file.content !== input.content || JSON.stringify(readback.source) !== JSON.stringify(currentFile.source)) {
        fail(409, 'code_conflict', 'The file changed after saving. Reload its current revision.');
      }
      return { projectPath, path, ...readback.file };
    } catch (error) {
      if (error?.details?.type === 'session_file_conflict') fail(409, 'code_conflict', 'The file changed while saving. Reload before retrying.');
      if (error?.details?.type === 'session_file_source_changed') fail(409, 'code_session_changed', 'The native file source changed. Reopen the file before saving.');
      throw error;
    } finally { gateway?.stop(); }
  }
  return { execute };
}
function createCodeWorkspaceRouter({ workspace, loadModels, enabled = () => true, onError = () => {} }) {
  const router = require('express').Router();
  const handle = fn => async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(new Error('Code view disconnected')); };
    res.on('close', close);
    try {
      const result = await fn(req, controller.signal);
      if (!controller.signal.aborted) res.json(result);
    } catch (error) {
      const known = error instanceof CodeWorkspaceError;
      onError({ code: known ? error.code : 'code_workspace_failed' });
      if (!controller.signal.aborted) res.status(known ? error.status : 502).json({
        error: known ? error.code : 'code_workspace_failed',
        message: known ? error.message : 'Native Code request failed. Reload before retrying; no host execution fallback is used.',
      });
    } finally { res.off('close', close); }
  };
  router.get('/models', handle(async (_req, signal) => {
    if (!enabled()) fail(409, 'code_native_required', 'Native OpenClaw mode is required.');
    const models = await loadModels(signal);
    signal.throwIfAborted();
    return { models, ...selectCodeModel(models) };
  }));
  router.post('/:operation', handle((req, signal) => workspace.execute(
    String(req.session?.username || ''), req.params.operation, req.body, signal,
  )));
  return router;
}

module.exports = { createCodeWorkspace, createCodeWorkspaceRouter, CodeWorkspaceError,
  projectRoot, relativePath, editorAssetAllowed, MAX_BYTES };
