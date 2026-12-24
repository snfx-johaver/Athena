'use strict';

const { displayText: assistantText } = require('../public/js/frost/persona');

const crypto = require('node:crypto');
const { UUID_RE } = require('../migrate/chatHistoryRepository');
const {
  ORIGIN, CHAT_HANDOFF_TARGETS, CHAT_SOURCE_AGENT_ID, validNativeBinding,
} = require('./nativeAgentMode');
const { sessionKeyFor } = require('./openclawAgent');
const { messageText, modelPreferenceMatches } = require('./openclawConversation');
const { projectExecutionTrace } = require('./nativeExecutionTrace');
const { modelRoute } = require('./openclawModels');
const { artifactMedia, messageMedia, isLocalProvider } = require('./nativeReplyMedia');
const { normalizeExperience } = require('../public/js/frost/experienceEnvelope');

const AGENT_RE = /^[a-z0-9_-]{1,80}$/i;
const PAGE_SIZE = 100;
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'adaptive', 'max', 'ultra'];
function fail(status, message) { throw Object.assign(new Error(message), { status }); }
function invalid(message) { fail(502, message || 'OpenClaw returned an invalid conversation response.'); }

function identity(row) {
  return row && typeof row.agentId === 'string' && AGENT_RE.test(row.agentId) && typeof row.key === 'string'
    && row.key.startsWith(`agent:${row.agentId}:`) && row.key.length <= 1024
    && !/[\u0000-\u001f]/.test(row.key) && typeof row.sessionId === 'string' && !!row.sessionId;
}

function titleFor(row) {
  return String(row.displayName || row.label || row.derivedTitle
    || (row.channel ? `${row.channel} conversation` : 'New conversation')).slice(0, 120);
}

function projectFor(row, binding) {
  if (!row.worktree) return null;
  const source = row.worktree.repoRoot || row.worktree.canonicalWorkspaceDir;
  const label = typeof source === 'string' && !/[\u0000-\u001f]/.test(source)
    ? source.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) : '';
  return { id: binding.id, isolated: true,
    ...(label ? { sourceId: typeof row.projectId === 'string' && row.projectId
      ? row.projectId : crypto.createHash('sha256').update(source).digest('hex'),
      sourceName: label.slice(0, 120) } : {}) };
}

function projectDirectory(result) {
  if (!Array.isArray(result?.projects) || result.projects.length > 200) invalid('Native project directory is unavailable or too large.');
  return result.projects.map(project => {
    if (!project || typeof project.id !== 'string' || !project.id || project.id.length > 200
        || /[\u0000-\u001f]/.test(project.id) || typeof project.displayName !== 'string' || !project.displayName
        || typeof project.source !== 'string') invalid('Native project identity is unavailable.');
    return { id: project.id, name: project.displayName.slice(0, 120), source: project.source.slice(0, 40) };
  });
}

function present(row, binding) {
  if (row.thinkingLevels !== undefined && (!Array.isArray(row.thinkingLevels)
      || row.thinkingLevels.some(level => !level || typeof level.id !== 'string'))) {
    invalid('Native conversation thinking capabilities are invalid.');
  }
  const effectiveModel = row.modelProvider && row.model
    ? row.model.startsWith(`${row.modelProvider}/`) ? row.model : `${row.modelProvider}/${row.model}` : '';
  return { id: binding.id, title: titleFor(row), mode: 'agent', provider: 'openclaw', native: true,
    experience: row.category === 'frost-code' ? 'code' : row.category === 'frost-agent' ? 'agent' : 'chat',
    project: projectFor(row, binding),
    agentId: row.agentId, classification: row.classification || row.kind || 'conversation',
    channel: row.channel || row.origin?.provider || '',
    updated_at: row.updatedAt, lastInteractionAt: row.lastInteractionAt,
    model: row.modelOverrideSource === 'user' ? effectiveModel : '', effectiveModel,
    thinkingLevel: row.thinkingLevel || '',
    thinkingDefault: row.thinkingDefault || '',
    thinkingLevels: (row.thinkingLevels || []).filter(level => THINKING_LEVELS.includes(level.id))
      .map(level => ({ id: level.id, label: String(level.label || level.id).slice(0, 40) })),
    readOnly: !!row.sendDisabledReason, active: row.hasActiveRun === true, isMain: row.isMain === true,
    readOnlyReason: row.sendDisabledReason ? String(row.sendDisabledReason).slice(0, 500) : '' };
}

function createNativeConversations({ connect, repository, enabled = () => true, validateModel, downloadMedia, readDialogue }) {
  async function using(owner, methods, operation) {
    if (!enabled()) fail(409, 'Native conversations are not enabled.');
    if (!owner) fail(401, 'Sign in to use native conversations.');
    let connection;
    try {
      connection = await connect();
      if (methods.some(method => !connection.methods.includes(method))) {
        fail(503, 'The Gateway does not expose the required native conversation APIs.');
      }
      return await operation(connection.request, connection.methods);
    } finally { connection?.stop(); }
  }

  async function bind(owner, row, candidates = []) {
    if (!identity(row)) invalid('Native conversation identity is unavailable.');
    const old = row.agentId === 'main' ? candidates.find(candidate =>
      sessionKeyFor(JSON.stringify([ORIGIN, owner, candidate.id, 'openclaw']), 'main') === row.key) : null;
    return repository.bindNative(owner, { ...row, title: titleFor(row) }, old?.id);
  }

  async function bound(owner, id, request, allowArchived = false) {
    if (!UUID_RE.test(id || '')) fail(400, 'Invalid conversation ID.');
    const binding = await repository.getMetadata(owner, id);
    if (!binding?.native_session_key) fail(404, 'Native conversation not found for this account.');
    const native = { binding: 'native-session-v1', sessionSeed: 'owned-conversation',
      agentId: binding.native_agent_id, sessionKey: binding.native_session_key, sessionId: binding.native_session_id };
    if (!validNativeBinding(native)) fail(409, 'Native conversation binding is invalid.');
    const row = (await request('sessions.describe', { key: native.sessionKey, agentId: native.agentId }))?.session;
    if (!identity(row) || row.key !== native.sessionKey || row.agentId !== native.agentId
        || row.sessionId !== native.sessionId || row.archived && !allowArchived) {
      fail(409, 'This native conversation was archived, reset or removed. Refresh the conversation list.');
    }
    return { row, binding };
  }

  async function guardCodeWorktree(request, methods, row) {
    if (!row.worktree && row.category !== 'frost-code') return;
    if (!row.worktree) {
      fail(409, 'The Code worktree could not be confirmed; this conversation cannot be archived.');
    }
    if (!methods.includes('sessions.diff')) {
      fail(503, 'Code changes are unavailable; this conversation cannot be safely archived.');
    }
    const diff = await request('sessions.diff', {
      sessionKey: row.key, agentId: row.agentId, scope: 'uncommitted',
      summaryOnly: false, poll: false,
    });
    if (diff?.sessionKey !== row.key || diff.computing === true || diff.unavailableReason !== undefined
        || !Array.isArray(diff.files) || diff.truncated === true) {
      fail(409, 'Uncommitted Code changes could not be confirmed; this conversation cannot be archived.');
    }
    if (diff.files.length) fail(409, 'This Code conversation has uncommitted work and cannot be archived.');
    const current = (await request('sessions.describe', { key: row.key, agentId: row.agentId }))?.session;
    if (!identity(current) || current.sessionId !== row.sessionId
        || !row.lifecycleRevision || current.lifecycleRevision !== row.lifecycleRevision
        || current.workspaceDir !== row.workspaceDir || current.worktree?.id !== row.worktree.id
        || current.hasActiveRun) {
      fail(409, 'The Code worktree changed during the archive check; refresh before archiving.');
    }
  }

  async function list(owner, input = {}) {
    const offset = input.offset === undefined ? 0 : Number(input.offset);
    if (!Number.isSafeInteger(offset) || offset < 0) fail(400, 'Invalid conversation page.');
    const includeBackground = input.includeBackground === true || input.includeBackground === 'true';
    return using(owner, ['agents.list', 'sessions.list'], async (request, methods) => {
      const rawAgents = await request('agents.list', {});
      if (!Array.isArray(rawAgents?.agents) || !AGENT_RE.test(rawAgents.defaultId || '')) invalid();
      const agents = rawAgents.agents.map(agent => {
        if (!AGENT_RE.test(agent.id || '')) invalid();
        return { id: agent.id, name: String(agent.name || agent.identity?.name || agent.id).slice(0, 120) };
      });
      const filter = { archived: false,
        includeDerivedTitles: true, sortBy: 'lastInteractionAt',
        excludeSubagents: !includeBackground, excludeCron: !includeBackground, excludeSystem: !includeBackground };
      let page = await request('sessions.list', { ...filter, limit: PAGE_SIZE, offset });
      let pageOffset = offset;
      while (Array.isArray(page?.sessions) && page.sessions.length
          && page.sessions.every(row => row.category === 'frost-voice-turn') && page.hasMore) {
        if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= pageOffset) invalid();
        pageOffset = page.nextOffset;
        page = await request('sessions.list', { ...filter, limit: PAGE_SIZE, offset: pageOffset });
      }
      if (!Array.isArray(page?.sessions) || page.sessions.length > PAGE_SIZE || typeof page.hasMore !== 'boolean'
          || page.hasMore && (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= pageOffset)) invalid();
      const candidates = await repository.nativeCandidates(owner);
      const conversations = [];
      const idsByKey = new Map();
      for (const row of page.sessions) {
        if (row.category === 'frost-voice-turn') continue;
        const binding = await bind(owner, row, candidates);
        idsByKey.set(row.key, binding.id);
        conversations.push(present(row, binding));
        if (!agents.some(agent => agent.id === row.agentId)) agents.push({ id: row.agentId, name: row.agentId, retired: true });
      }
      page.sessions.filter(row => row.category !== 'frost-voice-turn').forEach((row, index) => {
        if (typeof row.parentSessionKey !== 'string' || !row.parentSessionKey) return;
        const parentId = idsByKey.get(row.parentSessionKey);
        if (parentId && parentId !== conversations[index].id) conversations[index].parentId = parentId;
        else conversations[index].parentOutsidePage = true;
      });
      if (page.sessions.some(row => row.projectId && row.worktree)) {
        if (!methods.includes('projects.list')) fail(503, 'Native project names are unavailable from this Gateway.');
        const sources = new Map(projectDirectory(await request('projects.list', {})).map(project => [project.id, project.name]));
        conversations.forEach(conversation => {
          const name = sources.get(conversation.project?.sourceId);
          if (name) conversation.project.sourceName = name;
        });
      }
      let latestFrost = null;
      if (offset === 0) {
        latestFrost = conversations.find(conversation =>
          conversation.agentId === 'frost' && conversation.experience === 'chat') || null;
      }
      return { conversations, agents, latestFrost, frostAgentId: 'frost',
        hasMore: page.hasMore, nextOffset: page.hasMore ? page.nextOffset : null };
    });
  }

  async function create(owner, input = {}) {
    let experience;
    try { experience = normalizeExperience(input?.experience); }
    catch (error) { fail(400, error.message); }
    if (experience === 'chat') input = { ...input, agentId: 'frost' };
    if (experience === 'code') input = { ...input, agentId: 'forge' };
    if (!input || Array.isArray(input) || typeof input !== 'object'
        || typeof input.agentId !== 'string' || !AGENT_RE.test(input.agentId) || !UUID_RE.test(input.creationId || '')) {
      fail(400, 'Choose an agent and a unique conversation creation ID.');
    }
    const projectId = input.projectId || '';
    if (input.projectId !== undefined && (typeof input.projectId !== 'string'
        || projectId.length > 200 || /[\u0000-\u001f]/.test(projectId) || experience !== 'code')) {
      fail(400, 'Choose a native project for Code.');
    }
    return using(owner, ['agents.list', 'sessions.create', 'sessions.describe',
      ...(projectId ? ['projects.list', 'projects.checkoutOptions'] : [])], async request => {
      const agents = await request('agents.list', {});
      if (!agents?.agents?.some(agent => agent.id === input.agentId)) fail(400, 'Native agent not found.');
      if (experience === 'code' && input.agentId !== 'forge') {
        fail(400, assistantText('Code runs on FORGE.'));
      }
      let project;
      if (projectId) {
        project = projectDirectory(await request('projects.list', {})).find(project => project.id === projectId);
        if (!project) {
          fail(400, 'This native project is no longer available. Refresh the project picker.');
        }
        const checkout = await request('projects.checkoutOptions', { projectId, agentId: input.agentId });
        if (typeof checkout?.worktree !== 'boolean') invalid('Native project checkout availability was not confirmed.');
        if (checkout.refreshing) fail(503, 'Native project checkout is refreshing. Retry Code when it is ready.');
        if (!checkout.worktree) fail(409, 'This source cannot currently provide an isolated native Code worktree. Choose another source or an empty project.');
      }
      // Stable per owner and creation request; creating metadata must never start a model turn.
      const seed = JSON.stringify(['native-conversation-create-v1', owner, input.creationId]);
      const key = sessionKeyFor(seed, input.agentId);
      const created = await request('sessions.create', { key, agentId: input.agentId,
        idempotencyKey: crypto.createHash('sha256').update(seed).digest('hex'),
        ...(input.experience ? { category: `frost-${experience}` } : {}),
        ...(experience === 'code' ? { worktree: true, ...(projectId ? { projectId } : { worktreeSource: 'empty' }) } : {}),
        ...(input.title ? { displayName: String(input.title).trim().slice(0, 120) } : {}) });
      if (created?.ok !== true || created.key !== key || created.runStarted !== false) invalid('Native session creation was not confirmed; refresh before retrying.');
      const row = (await request('sessions.describe', { key, agentId: input.agentId }))?.session;
      if (!identity(row) || row.key !== key || row.sessionId !== created.sessionId) invalid();
      if (projectId && (row.projectId !== projectId || !row.worktree)) invalid('Native project binding was not confirmed; refresh before retrying.');
      const conversation = present(row, await bind(owner, row));
      if (project && conversation.project) conversation.project.sourceName = project.name;
      return conversation;
    });
  }

  async function projects(owner) {
    return using(owner, ['projects.list'], async request => ({ projects: projectDirectory(await request('projects.list', {})) }));
  }

  async function quickEffectiveModel(owner, id) {
    return using(owner, ['agents.list', 'sessions.describe'], async request => {
      const { row, binding } = await bound(owner, id, request);
      const agents = await request('agents.list', {});
      if (!agents?.agents?.some(agent => agent.id === 'forge') || row.agentId !== 'forge') {
        fail(409, 'Quick conversation agent is unavailable.');
      }
      const model = present(row, binding).effectiveModel;
      try { modelRoute(model); }
      catch { fail(503, 'Quick runtime model is unavailable.'); }
      return model;
    });
  }

  async function configuredAgentModel(owner, id, agentId) {
    if (!AGENT_RE.test(agentId || '')) fail(400, 'Choose a valid native task agent.');
    return using(owner, ['agents.list', 'sessions.describe', 'config.get'], async request => {
      await bound(owner, id, request);
      const agents = await request('agents.list', {});
      if (!agents?.agents?.some(agent => agent.id === agentId)) fail(409, 'Native task agent is unavailable.');
      const snapshot = await request('config.get', {});
      if (snapshot?.valid !== true || !snapshot.config) fail(503, 'Native task model configuration is unavailable.');
      const configured = snapshot.config.agents;
      const agent = Array.isArray(configured?.list)
        ? configured.list.find(entry => entry.id === agentId) : configured?.entries?.[agentId];
      const selection = agent?.model ?? configured?.defaults?.model;
      const model = typeof selection === 'string' ? selection : selection?.primary;
      try { modelRoute(model); }
      catch { fail(503, 'Native task model is unavailable.'); }
      return model;
    });
  }

  async function conversationModel(owner, id) {
    return using(owner, ['sessions.describe'], async request => {
      const { row, binding } = await bound(owner, id, request);
      const model = present(row, binding).effectiveModel;
      try { modelRoute(model); }
      catch { fail(503, 'Native conversation model is unavailable.'); }
      return model;
    });
  }

  async function get(owner, id, input = {}) {
    const offset = input.offset === undefined ? 0 : Number(input.offset);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      fail(400, 'Invalid native history position.');
    }

    return using(owner, ['sessions.describe', 'chat.history'], async (request, methods) => {
      const { row, binding } = await bound(owner, id, request);
      if (['frost', 'frost-mind'].includes(row.agentId)
          && !['frost-agent', 'frost-code'].includes(row.category) && readDialogue) {
        return { ...present(row, binding), ...await readDialogue(owner, id, { offset }) };
      }
      const history = await request('chat.history', { sessionKey: row.key, agentId: row.agentId,
        limit: 200, maxBytes: 524288, toolResultMaxChars: 2000,
        offset });
      if (history?.sessionKey !== row.key || history.sessionId !== row.sessionId
          || !Array.isArray(history.messages) || typeof history.hasMore !== 'boolean'
          || history.hasMore && (!Number.isSafeInteger(history.nextOffset) || history.nextOffset <= offset)) invalid();
      let artifacts = [];
      let mediaError;
      if (methods.includes('artifacts.list') && (!isLocalProvider(row.modelProvider)
          || history.messages.some(message => messageMedia(message).length))) {
        try {
          const raw = await request('artifacts.list', { sessionKey: row.key, agentId: row.agentId, messageRole: 'assistant' });
          artifacts = artifactMedia(raw?.artifacts, { sessionKey: row.key });
          if (raw.omittedOversized || raw.nextCursor) mediaError = { kind: 'document',
            label: 'Additional native attachments', status: 'unavailable',
            error: 'OpenClaw did not include all attachments in this artifact listing.' };
        } catch {
          mediaError = { kind: 'document', label: 'Native attachments', status: 'unavailable',
            error: 'OpenClaw attachment discovery failed. Refresh this conversation to check its media.' };
        }
      }
      const visible = history.messages.filter(message => ['user', 'assistant'].includes(message?.role));
      const lastAssistant = visible.findLastIndex(message => message.role === 'assistant');
      const messages = visible.map((message, index) => {
        const runId = message.__openclaw?.runId;
        const lastInRun = runId && !visible.slice(index + 1).some(item =>
          item.role === 'assistant' && item.__openclaw?.runId === runId);
        const matched = message.role === 'assistant' && lastInRun
          ? artifacts.filter(item => item.runId === runId) : [];
        const replyMedia = matched.length ? matched : messageMedia(message);
        if (mediaError && index === lastAssistant) replyMedia.push(mediaError);
        return { role: message.role, content: messageText(message), id: message.id || message.__openclaw?.id,
          metadata: { mode: 'agent', runtimeId: 'openclaw', agentId: row.agentId,
            ...(replyMedia.length ? { replyMedia, nativeConversationId: binding.id } : {}),
            ...(message.role === 'assistant' && UUID_RE.test(message.__openclaw?.runId || '')
              ? { nativeRootResponse: true, nativeConversationId: binding.id, nativeRunId: message.__openclaw.runId } : {}) } };
      }).filter(message => message.content.trim() || message.metadata.replyMedia?.length);
      return { ...present(row, binding), messages, hasMore: history.hasMore,
        nextOffset: history.hasMore ? history.nextOffset : null };
    });
  }

  async function readHandoffContext(owner, id, targetAgentId, source) {
    if (!CHAT_HANDOFF_TARGETS.includes(targetAgentId)) fail(400, 'Chat handoff target is not authorized.');
    if (!UUID_RE.test(source?.taskId || '') || !UUID_RE.test(source?.runId || '')
        || typeof source.objective !== 'string' || !source.objective.trim()) {
      fail(409, 'The original HEARTH source task is required for handoff context.');
    }
    return using(owner, ['agents.list', 'sessions.describe'], async request => {
      const metadata = await repository.getMetadata(owner, id);
      if (!metadata || metadata.mode !== 'agent' || metadata.provider !== 'openclaw'
          || metadata.native_agent_id !== CHAT_SOURCE_AGENT_ID) {
        fail(409, 'An owned HEARTH Chat conversation is required for handoff.');
      }
      const { row, binding } = await bound(owner, id, request);
      if (binding.mode !== 'agent' || row.agentId !== CHAT_SOURCE_AGENT_ID
          || source.sessionKey !== row.key || source.sessionId !== row.sessionId) {
        fail(409, 'The native Chat source binding changed.');
      }
      const agents = await request('agents.list', {});
      if (!Array.isArray(agents?.agents) || !agents.agents.some(agent => agent?.id === targetAgentId)) {
        fail(409, 'The selected specialist is not registered in the current Gateway.');
      }
      const originalRequest = source.objective.trim();
      if (originalRequest.length > 8000) fail(409, 'The complete original request exceeds the handoff input limit.');
      const messages = [{ role: 'user', content: originalRequest }];
      return { conversationId: id, sessionKey: row.key, sessionId: row.sessionId,
        sourceAgentId: CHAT_SOURCE_AGENT_ID, sourceTaskId: source.taskId, sourceRunId: source.runId, messages };
    });
  }

  async function media(owner, id, input = {}) {
    if (typeof input.artifactId !== 'string' || !input.artifactId || input.artifactId.length > 2048
        || input.runId !== undefined && (typeof input.runId !== 'string' || !input.runId
          || input.runId.length > 1024 || /[\u0000-\u001f]/.test(input.runId))
        || input.range !== undefined && (typeof input.range !== 'string'
          || !/^bytes=(?:\d+-\d*|-\d+)$/.test(input.range))) {
      fail(400, 'Choose a native attachment from this conversation.');
    }
    return using(owner, ['sessions.describe', 'artifacts.download'], async request => {
      const { row } = await bound(owner, id, request);
      const query = { sessionKey: row.key, agentId: row.agentId, artifactId: input.artifactId,
        ...(input.runId ? { runId: input.runId } : {}), messageRole: 'assistant', transport: 'http' };
      const raw = await request('artifacts.download', query, 30000);
      artifactMedia([raw?.artifact], { sessionKey: row.key, runId: input.runId });
      if (raw.artifact.id !== input.artifactId || !downloadMedia) invalid('Native attachment download was not confirmed.');
      const downloaded = await downloadMedia(raw, { range: input.range, signal: input.signal });
      input.signal?.throwIfAborted();
      const current = (await request('sessions.describe', { key: row.key, agentId: row.agentId }))?.session;
      if (!identity(current) || current.sessionId !== row.sessionId || current.archived) {
        fail(409, 'The native conversation changed while downloading this attachment.');
      }
      return { ...downloaded, title: raw.artifact.title };
    });
  }

  async function patch(owner, id, input = {}) {
    if (!input || Array.isArray(input) || typeof input !== 'object'
        || Object.keys(input).some(key => !['archived', 'model', 'thinkingLevel'].includes(key))
        || !Object.keys(input).length || input.archived !== undefined && input.archived !== true) {
      fail(400, 'Choose archive, model or thinking settings.');
    }
    if (input.thinkingLevel !== undefined && input.thinkingLevel !== ''
        && !THINKING_LEVELS.includes(input.thinkingLevel)) fail(400, 'Choose a supported thinking level.');
    if (input.model !== undefined && input.model !== '') {
      try { modelRoute(input.model); } catch (error) { fail(400, error.message); }
    }
    return using(owner, ['sessions.describe', 'sessions.patch'], async (request, methods) => {
      const { row, binding } = await bound(owner, id, request);
      if (input.thinkingLevel !== undefined && (row.hasActiveRun || row.sendDisabledReason)) {
        fail(409, 'Wait for this conversation to finish before changing thinking.');
      }
      if (input.thinkingLevel && input.model === undefined
          && !row.thinkingLevels?.some(level => level.id === input.thinkingLevel)) {
        fail(400, 'This model does not support the selected thinking level.');
      }
      if (input.archived && row.hasActiveRun) fail(409, 'This conversation is active. Wait for it to finish before archiving.');
      if (input.archived && row.isMain === true) {
        fail(409, 'OpenClaw protects this main conversation from archiving. Use New chat for an archivable conversation.');
      }
      if (input.archived) await guardCodeWorktree(request, methods, row);
      if (input.model !== undefined && input.model && validateModel) {
        const admission = await validateModel(input.model, row.agentId);
        if (!admission.ok) fail(admission.status || 400, admission.error || 'Model unavailable.');
      }
      const response = await request('sessions.patch', { key: row.key, agentId: row.agentId,
        expectedSessionId: row.sessionId,
        ...(row.lifecycleRevision ? { expectedLifecycleRevision: row.lifecycleRevision } : {}),
        ...(input.archived ? { archived: true } : {}),
        ...(input.model !== undefined ? { model: input.model || null } : {}),
        ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel || null } : {}) });
      if (response?.ok !== true || response.key !== row.key || response.entry?.sessionId !== row.sessionId
          || input.archived && (!Number.isFinite(response.entry.archivedAt) || response.entry.archivedAt <= 0)) {
        invalid('Native conversation change was not confirmed.');
      }
      if (input.model !== undefined) {
        if (!modelPreferenceMatches(response, input.model)) {
          invalid('Native conversation model change was not confirmed.');
        }
      }
      if (input.thinkingLevel !== undefined && (response.entry.thinkingLevel || '') !== input.thinkingLevel) {
        invalid('Native conversation thinking change was not confirmed.');
      }
      if (input.model !== undefined || input.thinkingLevel !== undefined) {
        const updated = (await request('sessions.describe', { key: row.key, agentId: row.agentId }))?.session;
        if (!identity(updated) || updated.sessionId !== row.sessionId || updated.key !== row.key
            || updated.agentId !== row.agentId || updated.archived) invalid();
        if (input.model && !modelPreferenceMatches({ entry: response.entry,
          resolved: { modelProvider: updated.modelProvider, model: updated.model } }, input.model)) {
          invalid('Native conversation model readback did not match the saved setting.');
        }
        if (input.thinkingLevel !== undefined && (updated.thinkingLevel || '') !== input.thinkingLevel) {
          invalid('Native conversation thinking readback did not match the saved setting.');
        }
        return { ok: true, conversation: present(updated, binding) };
      }
      return { ok: true };
    });
  }

  async function trace(owner, id, runId) {
    if (!UUID_RE.test(runId || '')) fail(400, 'Invalid native run ID.');
    return using(owner, ['sessions.describe', 'chat.history'], async request => {
      const { row } = await bound(owner, id, request);
      const history = await request('chat.history', { sessionKey: row.key, agentId: row.agentId,
        limit: 200, maxBytes: 262144, toolResultMaxChars: 6000 });
      if (history?.sessionId !== row.sessionId) invalid('Native conversation changed while reading activity.');
      return projectExecutionTrace(history, runId, row.key);
    });
  }

  async function remove(owner, id, input = {}) {
    if (input?.confirm !== true || Object.keys(input).some(key => key !== 'confirm')) {
      fail(400, 'Confirm removing this native saved chat.');
    }
    return using(owner, ['sessions.describe', 'sessions.patch', 'sessions.delete'], async (request, methods) => {
      const { row } = await bound(owner, id, request, true);
      if (row.isMain === true) fail(409, 'OpenClaw protects this main conversation from deletion.');
      if (row.hasActiveRun === true) fail(409, 'This conversation is active. Wait for it to finish before deleting.');
      await guardCodeWorktree(request, methods, row);
      let archived = row.archived === true;
      let deleted = false;
      try {
        if (!archived) {
          const receipt = await request('sessions.patch', { key: row.key, agentId: row.agentId,
            expectedSessionId: row.sessionId,
            ...(row.lifecycleRevision ? { expectedLifecycleRevision: row.lifecycleRevision } : {}),
            archived: true });
          if (receipt?.ok !== true || receipt.key !== row.key || receipt.entry?.sessionId !== row.sessionId
              || !Number.isFinite(receipt.entry.archivedAt) || receipt.entry.archivedAt <= 0) {
            invalid('Native archive was not confirmed.');
          }
          archived = true;
        }
        const current = (await bound(owner, id, request, true)).row;
        if (current.archived !== true || current.hasActiveRun === true) {
          fail(409, 'The native conversation is no longer safely archived for deletion.');
        }
        // Stock's archived-only envelope uses existing operator.write authority.
        const receipt = await request('sessions.delete', { key: row.key, agentId: row.agentId,
          expectedSessionId: row.sessionId, archivedOnly: true, deleteTranscript: true }, 30000);
        if (receipt?.ok !== true || receipt.key !== row.key || receipt.deleted !== true
            || !Array.isArray(receipt.archived) || receipt.archived.some(value => typeof value !== 'string' || !value)) {
          invalid('Native deletion was not confirmed.');
        }
        deleted = true;
        const readback = await request('sessions.describe', { key: row.key, agentId: row.agentId });
        if (readback?.session !== null) invalid('Native removal from saved-chat history was not confirmed.');
        const reasons = ['owner-mismatch', 'busy', 'foreign-lock', 'snapshot-failed', 'cleanup-failed'];
        if (receipt.worktreePreserved && !reasons.includes(receipt.worktreePreserved.reason)) {
          invalid('Native worktree cleanup result was not understood.');
        }
        return { ok: true, id, deleted: true, state: 'removed',
          transcriptArchives: receipt.archived.length,
          ...(receipt.worktreePreserved ? { worktreePreserved: receipt.worktreePreserved.reason } : {}) };
      } catch (error) {
        throw Object.assign(new Error(deleted
          ? 'OpenClaw reported deletion, but removal or cleanup verification failed. Refresh Chats before any further action.'
          : archived
            ? 'This chat was archived, but deletion was not confirmed. OpenClaw may have refused it or the connection failed. Refresh Chats before deciding whether to retry.'
            : 'Native archive/deletion was not confirmed. Refresh Chats before any further action.'), {
          status: error.status || 502, cause: error,
          deletion: { state: deleted ? 'removal-unconfirmed' : archived ? 'archived' : 'unconfirmed', deleted },
        });
      }
    });
  }
  return { list, projects, create, get, patch, trace, media, remove,
    quickEffectiveModel, configuredAgentModel, conversationModel, readHandoffContext };
}

module.exports = { createNativeConversations };
