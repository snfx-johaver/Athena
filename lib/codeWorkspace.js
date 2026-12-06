'use strict';

const { nativeConversationBinding } = require('./nativeAgentMode');
const { managedWorktree } = require('./frostExperience');

class CodeWorkspaceError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const fail = (status, code, message) => { throw new CodeWorkspaceError(status, code, message); };
function projectRoot(conversationId) {
  if (typeof conversationId !== 'string'
      || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(conversationId)) {
    fail(400, 'code_conversation_required', 'Choose an owned native conversation.');
  }
  return `frost-${conversationId.toLowerCase()}`;
}
function excluded(part) {
  return /^(?:\.git|node_modules|\.env(?:\..*)?|\.ssh|\.aws|\.azure|\.kube|\.docker|\.git-credentials|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|secrets?(?:\..*)?|credentials?(?:\..*)?|auth(?:\..*)?|service[-_]account(?:\..*)?)$/i.test(part)
    || /\.(?:pem|key|p12|pfx|keystore)$/i.test(part);
}
function relativePath(value) {
  if (typeof value !== 'string' || !value || value.length > 1024 || value.startsWith('/')
      || /[\\:%?#\u0000-\u001f\u007f]/.test(value)
      || value.split('/').some(part => !part || part === '.' || part === '..' || excluded(part))) {
    fail(502, 'code_invalid_changes', 'Native changes referenced a path outside the project.');
  }
  return value;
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
      message: raw.unavailableReason === 'not_git'
        ? 'The Quick project is not a Git checkout.'
        : 'The native checkout is unavailable. Reopen the project after its session is ready.' };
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
        || file.patch !== undefined && (typeof file.patch !== 'string'
          || Buffer.byteLength(file.patch) > 4 * 1024 * 1024
          || Buffer.from(file.patch, 'utf8').toString('utf8') !== file.patch)) {
      fail(502, 'code_invalid_changes', 'OpenClaw returned invalid native file changes.');
    }
    const checked = [file.path, ...(file.oldPath === undefined ? [] : [file.oldPath])];
    if (checked.some(value => typeof value !== 'string')) {
      fail(502, 'code_invalid_changes', 'Native change paths were not confirmed.');
    }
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
    if (bytes > 4 * 1024 * 1024) fail(413, 'code_changes_limit', 'Native Git patches exceeded the bounded view size.');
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
    message: 'Uncommitted Quick changes. Secret paths are excluded; binary or bounded patches may have metadata only.' };
}
function createCodeWorkspace({ connect, readConversation, enabled = () => true }) {
  async function execute(owner, operation, input, signal) {
    signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000);
    if (!owner) fail(401, 'code_auth_required', 'Sign in to open Quick changes.');
    if (!enabled()) fail(409, 'code_native_required', 'Native OpenClaw mode is required.');
    if (operation !== 'changes' || !input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => key !== 'conversationId')) {
      fail(400, 'code_invalid_request', 'Only the Quick uncommitted diff is available here.');
    }
    const projectPath = projectRoot(input.conversationId);
    const initial = await nativeConversationBinding(input.conversationId, owner, readConversation);
    if (initial.error) fail(initial.status, 'code_conversation_unavailable', initial.error);
    const agentId = initial.agentId || 'main';
    if (initial.conversation.provider !== 'openclaw' || agentId !== 'main') {
      fail(409, 'code_main_required', 'Quick changes use Frost’s main native reasoning identity.');
    }
    const sessionKey = initial.sessionKey;
    async function assertOwned() {
      signal.throwIfAborted();
      const current = await nativeConversationBinding(input.conversationId, owner, readConversation);
      if (current.error || current.sessionKey !== sessionKey || current.sessionId !== initial.sessionId
          || (current.agentId || 'main') !== agentId || current.conversation.provider !== 'openclaw') {
        fail(409, 'code_conversation_retired', 'This native conversation changed. Reopen its Quick project.');
      }
    }
    let gateway;
    try {
      await assertOwned();
      gateway = await connect({ writing: false });
      await assertOwned();
      if (!Array.isArray(gateway.methods) || !gateway.methods.includes('sessions.describe')
          || !gateway.methods.includes('sessions.diff')) {
        fail(503, 'code_api_unavailable', 'OpenClaw does not expose the stock uncommitted diff API.');
      }
      const describe = async () => (await gateway.request('sessions.describe', { key: sessionKey, agentId }, 20000))?.session;
      const session = await describe();
      if (!session || session.key !== sessionKey || session.agentId !== agentId || !session.sessionId
          || initial.sessionId && initial.sessionId !== session.sessionId || session.archived || !managedWorktree(session)) {
        fail(409, 'code_session_unavailable', 'Send a Quick project task first. Athena does not create sessions or projects.');
      }
      const raw = await gateway.request('sessions.diff', {
        sessionKey, agentId, scope: 'uncommitted', summaryOnly: false, poll: false,
      }, 20000);
      await assertOwned();
      const current = await describe();
      if (current?.key !== sessionKey || current.sessionId !== session.sessionId
          || current.lifecycleRevision !== session.lifecycleRevision || current.workspaceDir !== session.workspaceDir
          || current.archived || !managedWorktree(current) || current.worktree?.id !== session.worktree?.id) {
        fail(409, 'code_session_changed', 'The native session changed. Refresh the Quick diff.');
      }
      return nativeChanges(raw, session.workspaceDir, sessionKey, projectPath);
    } finally {
      gateway?.stop();
    }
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
        message: known ? error.message : 'Quick diff failed. Refresh before retrying.',
      });
    } finally { res.off('close', close); }
  };
  router.get('/models', handle(async (_req, signal) => {
    if (!enabled()) fail(409, 'code_native_required', 'Native OpenClaw mode is required.');
    const models = await loadModels(signal);
    signal.throwIfAborted();
    return { models };
  }));
  router.post('/:operation', handle((req, signal) => workspace.execute(
    String(req.session?.username || ''), req.params.operation, req.body, signal,
  )));
  return router;
}

module.exports = { createCodeWorkspace, createCodeWorkspaceRouter, CodeWorkspaceError, projectRoot };
