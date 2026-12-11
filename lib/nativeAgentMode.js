'use strict';

const crypto = require('crypto');
const { UUID_RE } = require('../migrate/chatHistoryRepository');
const { sessionKeyFor } = require('./openclawAgent');
const { normalizeCapabilityScope } = require('./openclawCapabilityScope');
const { normalize: normalizeAttachments } = require('../public/js/frost/nativeAttachments');
const { experienceEnvelope } = require('./frostExperience');
const { CHAT_HANDOFF } = require('./frostChatRuntime');

const ORIGIN = 'openclaw-native-v1';

function validNativeBinding(native) {
  if (!native || typeof native.sessionSeed !== 'string' || !native.sessionSeed) return false;
  if (native.binding === 'forge-delivery-v1') {
    return native.agentId === 'forge' && native.sessionKey === sessionKeyFor(native.sessionSeed, 'forge');
  }
  if (native.binding === 'native-session-v1') {
    return typeof native.agentId === 'string' && /^[a-z0-9_-]{1,80}$/i.test(native.agentId)
      && typeof native.sessionId === 'string' && !!native.sessionId
      && typeof native.sessionKey === 'string' && native.sessionKey.length <= 1024
      && native.sessionKey.startsWith(`agent:${native.agentId}:`)
      && !/[\u0000-\u001f]/.test(native.sessionKey);
  }
  if (native.binding === 'native-task-session-v1') {
    return native.executionMode === 'background'
      && typeof native.agentId === 'string' && /^[a-z0-9_-]{1,80}$/i.test(native.agentId)
      && native.sessionKey === sessionKeyFor(native.sessionSeed, native.agentId)
      && native.sessionId === undefined;
  }
  return !native.binding && native.sessionKey === sessionKeyFor(native.sessionSeed, 'main');
}

function nativeSessionOptions(native) {
  return native?.binding === 'native-session-v1'
    ? { nativeSession: { agentId: native.agentId, sessionKey: native.sessionKey, sessionId: native.sessionId } }
    : {};
}

function nativeAgentModeEnabled(env = process.env) {
  return env.SNFX_NATIVE_AGENT_MODE_ENABLED === 'true';
}

function isNativeAgentTask(task) {
  return task?.repository_context?.nativeAgent?.origin === ORIGIN;
}

function matchesNativeAgentRequest(task, context) {
  if (!isNativeAgentTask(task)) return false;
  const stored = task.repository_context.nativeAgent;
  const requested = context.nativeAgent;
  if (stored.requestHash !== requested.requestHash || stored.conversationId !== requested.conversationId
      || ['binding', 'agentId', 'sessionKey', 'sessionId', 'executionMode'].some(key => stored[key] !== requested[key])
      || Object.hasOwn(stored, 'capabilityScope') !== Object.hasOwn(requested, 'capabilityScope')) return false;
  if (!Object.hasOwn(requested, 'capabilityScope')) return true;
  try {
    return JSON.stringify(normalizeCapabilityScope(stored.capabilityScope))
      === JSON.stringify(normalizeCapabilityScope(requested.capabilityScope));
  } catch {
    return false;
  }
}

async function nativeConversationBinding(conversationId, owner, readConversation) {
  if (!UUID_RE.test(conversationId || '')
      || typeof readConversation !== 'function') {
    return { error: 'An owned native conversation is required', status: 400 };
  }
  const conversation = await readConversation(owner, conversationId);
  if (!conversation || conversation.mode !== 'agent') {
    return { error: 'Agent conversation not found', status: 404 };
  }
  const sessionSeed = JSON.stringify([ORIGIN, owner, conversationId, 'openclaw']);
  if (conversation.native_session_key) {
    const binding = { binding: 'native-session-v1', sessionSeed,
      agentId: conversation.native_agent_id, sessionKey: conversation.native_session_key,
      sessionId: conversation.native_session_id };
    if (!validNativeBinding(binding)) return { error: 'Native conversation binding is invalid', status: 409 };
    return { conversation, ...binding };
  }
  return { conversation, sessionSeed, sessionKey: sessionKeyFor(sessionSeed, 'main') };
}

async function nativeAgentContext(input, owner, readConversation) {
  if (!UUID_RE.test(input.turnId || '')) {
    return { error: 'Native Agent turns require an owned conversation and a unique turn ID', status: 400 };
  }
  const binding = await nativeConversationBinding(input.conversationId, owner, readConversation);
  if (binding.error) return binding;
  if (input.execution || input.parentTaskId || Object.hasOwn(input, 'capabilityScope')
      || input.constraints !== undefined || input.repositoryContext
      || input.sensitivity && input.sensitivity !== 'private') {
    return { error: 'Restricted or cross-domain native execution is not supported by this migration slice', status: 409 };
  }
  let attachments;
  let envelope;
  try {
    attachments = normalizeAttachments(input.attachments);
    envelope = experienceEnvelope(input, { agentId: binding.agentId || 'main' });
  } catch (error) {
    return { error: error.message, status: 400 };
  }
  const background = input.mode === 'native-task';
  const sessionSeed = background
    ? JSON.stringify([ORIGIN, owner, input.conversationId, 'task', input.turnId])
    : binding.sessionSeed;
  const handoff = input[CHAT_HANDOFF];
  const taskAgentId = handoff ? 'main' : binding.agentId || 'main';
  const sessionKey = background ? sessionKeyFor(sessionSeed, taskAgentId) : binding.sessionKey;
  const context = {
    nativeAgent: {
      origin: ORIGIN,
      transport: 'openclaw-chat-v1',
      conversationId: input.conversationId,
      sessionSeed,
      sessionKey,
      ...(background ? { executionMode: 'background',
        ...(taskAgentId !== 'main' ? { binding: 'native-task-session-v1', agentId: taskAgentId } : {}) }
        : binding.binding ? { binding: binding.binding, agentId: binding.agentId, sessionId: binding.sessionId } : {}),
      runId: crypto.randomUUID(),
      requestHash: crypto.createHash('sha256')
        .update(JSON.stringify([input.objective, input.model || '',
          envelope,
          ...(handoff ? [handoff] : []),
          ...(attachments.length ? [attachments] : [])])).digest('hex'),
      envelope,
      ...(handoff ? { chatHandoff: handoff } : {}),
      ...(attachments.length ? { attachments } : {}),
    },
    ...(input.model ? { chatModel: input.model } : {}),
  };
  return { context };
}

module.exports = { ORIGIN, nativeAgentContext, nativeConversationBinding, nativeAgentModeEnabled,
  isNativeAgentTask, matchesNativeAgentRequest, validNativeBinding, nativeSessionOptions };
