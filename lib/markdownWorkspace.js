'use strict';

const crypto = require('node:crypto');
const MAX_BYTES = 512 * 1024;
class MarkdownWorkspaceError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
function fail(status, code, message) { throw new MarkdownWorkspaceError(status, code, message); }
function relativePath(value, directory = false) {
  if (typeof value !== 'string' || value.length > 1024 || /[\\:\u0000-\u001f]/.test(value)
      || value.startsWith('/') || value && value.split('/').some(part => !part || part === '.' || part === '..')
      || !directory && !/\.md$/i.test(value)) {
    fail(400, 'invalid_markdown_path', 'Choose a Markdown file inside the agent workspace.');
  }
  return value;
}
function projectFile(raw, requestedPath) {
  const file = raw?.file;
  if (!file || file.path !== requestedPath || file.missing || file.contentEncoding !== 'utf8'
      || typeof file.content !== 'string' || Buffer.byteLength(file.content) > MAX_BYTES
      || file.size !== Buffer.byteLength(file.content) || file.truncated === true
      || file.hash !== crypto.createHash('sha256').update(file.content).digest('hex')) {
    fail(502, 'invalid_markdown_file', 'OpenClaw did not return a bounded UTF-8 Markdown file with a revision.');
  }
  return { path: requestedPath, content: file.content, hash: file.hash };
}
function createMarkdownWorkspace({ connect, enabled = () => true }) {
  async function execute(owner, operation, input, signal) {
    if (!owner) fail(401, 'markdown_auth_required', 'Sign in to browse agent documents.');
    if (!enabled()) fail(409, 'markdown_native_required', 'Native OpenClaw mode is required.');
    const keys = operation === 'save' ? ['agentId', 'path', 'content', 'hash']
      : operation === 'list' ? ['agentId', 'path', 'offset'] : operation === 'read' ? ['agentId', 'path'] : [];
    if (!['agents', 'list', 'read', 'save'].includes(operation) || !input || Array.isArray(input)
        || typeof input !== 'object' || Object.keys(input).some(key => !keys.includes(key))) {
      fail(400, 'invalid_markdown_request', 'Unsupported Markdown workspace request.');
    }
    if (operation !== 'agents' && !/^[a-z0-9_-]{1,64}$/i.test(input.agentId || '')) {
      fail(400, 'invalid_markdown_agent', 'Choose a configured agent.');
    }
    const path = operation === 'agents' ? '' : relativePath(input.path, operation === 'list');
    if (operation === 'list' && (!Number.isSafeInteger(input.offset ?? 0) || (input.offset ?? 0) < 0)) {
      fail(400, 'invalid_markdown_offset', 'Invalid workspace page.');
    }
    if (operation === 'save' && (typeof input.content !== 'string'
        || Buffer.byteLength(input.content) > MAX_BYTES || !/^[a-f0-9]{64}$/i.test(input.hash || ''))) {
      fail(400, 'invalid_markdown_save', 'A file revision and at most 512 KiB of Markdown are required.');
    }
    let gateway;
    try {
      signal?.throwIfAborted();
      gateway = await connect();
      const request = async (method, params) => {
        signal?.throwIfAborted();
        if (!gateway.methods.includes(method)) fail(503, 'markdown_api_unavailable', 'Update OpenClaw to enable its native workspace file APIs.');
        const result = await gateway.request(method, params, 20000);
        signal?.throwIfAborted();
        return result;
      };
      const roster = await request('agents.list', {});
      if (!Array.isArray(roster?.agents) || roster.agents.some(agent => !/^[a-z0-9_-]{1,64}$/i.test(agent?.id || ''))) {
        fail(502, 'invalid_markdown_agents', 'OpenClaw returned an invalid agent catalogue.');
      }
      if (operation === 'agents') return { agents: roster.agents.map(agent => ({
        id: agent.id, name: typeof agent.name === 'string' ? agent.name : agent.id,
      })) };
      if (!roster.agents.some(agent => agent.id === input.agentId)) fail(404, 'markdown_agent_missing', 'This agent is no longer configured.');
      const agentId = input.agentId;
      if (operation === 'list') {
        const offset = input.offset ?? 0;
        const raw = await request('agents.workspace.list', { agentId, path, offset, limit: 250 });
        if (raw?.agentId !== agentId || raw.path !== path || raw.offset !== offset
            || !Array.isArray(raw.entries) || raw.entries.length > 250
            || !Number.isSafeInteger(raw.totalEntries) || raw.totalEntries < offset + raw.entries.length) {
          fail(502, 'invalid_markdown_listing', 'OpenClaw returned an invalid workspace directory.');
        }
        const entries = raw.entries.filter(entry => entry?.kind === 'directory'
          || entry?.kind === 'file' && /\.md$/i.test(entry.name || '')).map(entry => {
          relativePath(entry.path, entry.kind === 'directory');
          if (entry.path !== (path ? path + '/' : '') + entry.name || entry.name.includes('/')) {
            fail(502, 'invalid_markdown_listing', 'OpenClaw returned a file outside the selected directory.');
          }
          return { path: entry.path, name: entry.name, kind: entry.kind };
        });
        const nextOffset = offset + raw.entries.length;
        if (nextOffset < raw.totalEntries && nextOffset === offset) fail(502, 'invalid_markdown_listing', 'Workspace pagination made no progress.');
        return { agentId, path, entries, nextOffset: nextOffset < raw.totalEntries ? nextOffset : null };
      }
      // An owner-bound, non-running native session supplies the agent workspace's file authority.
      const seed = crypto.createHash('sha256').update(JSON.stringify(['markdown-workspace-v1', owner, agentId])).digest('hex');
      const key = `agent:${agentId}:snfx-markdown-${seed}`;
      let session = (await request('sessions.describe', { key, agentId }))?.session;
      if (session === null) {
        const created = await request('sessions.create', { key, agentId, idempotencyKey: seed, displayName: 'Markdown workspace editor' });
        if (created?.ok !== true || created.key !== key || created.runStarted !== false) {
          fail(502, 'markdown_session_unconfirmed', 'OpenClaw did not establish the file editor session.');
        }
        session = (await request('sessions.describe', { key, agentId }))?.session;
        if (session?.sessionId !== created.sessionId) fail(409, 'markdown_session_changed', 'The editor session changed. Reopen the file.');
      }
      if (session?.key !== key || session.agentId !== agentId || !session.sessionId || session.archived || session.hasActiveRun) {
        fail(409, 'markdown_session_unavailable', 'The native editor session is unavailable. Reopen the file.');
      }
      const raw = await request('sessions.files.get', { sessionKey: key, agentId, path });
      const workspace = await request('agents.files.list', { agentId });
      if (raw?.sessionKey !== key || typeof workspace?.workspace !== 'string' || raw.root !== workspace.workspace) {
        fail(502, 'markdown_workspace_changed', 'OpenClaw could not confirm the editor workspace.');
      }
      const file = projectFile(raw, path);
      if (operation === 'read') return { agentId, ...file };
      if (file.hash !== input.hash) fail(409, 'markdown_conflict', 'This file changed in OpenClaw. Your edits are retained; reload the latest file before saving.');
      const current = (await request('sessions.describe', { key, agentId }))?.session;
      if (current?.sessionId !== session.sessionId || current.lifecycleRevision !== session.lifecycleRevision) {
        fail(409, 'markdown_session_changed', 'The editor session changed. Reopen the file.');
      }
      const saved = await request('sessions.files.set', { sessionKey: key, agentId, path,
        content: input.content, expectedHash: input.hash });
      const expectedHash = crypto.createHash('sha256').update(input.content).digest('hex');
      if (saved?.sessionKey !== key || saved.root !== raw.root || saved.file?.path !== path
          || saved.file.hash !== expectedHash) fail(502, 'markdown_save_unconfirmed', 'Save was not confirmed. Reload before retrying.');
      const readback = await request('sessions.files.get', { sessionKey: key, agentId, path });
      if (readback?.sessionKey !== key || readback.root !== raw.root) {
        fail(502, 'markdown_save_unconfirmed', 'Saved workspace did not match. Reload before retrying.');
      }
      const result = projectFile(readback, path);
      if (result.content !== input.content || result.hash !== expectedHash) {
        fail(409, 'markdown_conflict', 'The file changed after saving. Your edits are retained; reload the latest version.');
      }
      return { agentId, ...result };
    } catch (error) {
      if (error?.details?.type === 'session_file_conflict') {
        fail(409, 'markdown_conflict', 'This file changed while saving. Your edits are retained; reload before retrying.');
      }
      throw error;
    } finally { gateway?.stop(); }
  }
  return { execute };
}
function createMarkdownWorkspaceRouter({ workspace, onError }) {
  const router = require('express').Router();
  router.post('/:operation', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store, private', Vary: 'Cookie' });
    const controller = new AbortController();
    const close = () => { if (!res.writableEnded) controller.abort(new Error('Markdown editor disconnected')); };
    res.on('close', close);
    try {
      const result = await workspace.execute(String(req.session?.username || ''), req.params.operation, req.body, controller.signal);
      if (!controller.signal.aborted) res.json(result);
    } catch (error) {
      const known = error instanceof MarkdownWorkspaceError;
      onError({ code: known ? error.code : 'markdown_workspace_failed' });
      if (!controller.signal.aborted) res.status(known ? error.status : 502).json({
        error: known ? error.code : 'markdown_workspace_failed',
        message: known ? error.message : 'OpenClaw file request failed. Your edits are retained; reload before retrying a save.',
      });
    } finally { res.off('close', close); }
  });
  return router;
}
module.exports = { createMarkdownWorkspace, createMarkdownWorkspaceRouter, MarkdownWorkspaceError, relativePath, MAX_BYTES };
