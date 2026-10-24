'use strict';

const crypto = require('crypto');
const { UUID_RE } = require('../migrate/chatHistoryRepository');
const { sessionKeyFor } = require('./openclawAgent');
const { normalizeCapabilityScope } = require('./openclawCapabilityScope');
const { normalize: normalizeAttachments } = require('../public/js/frost/nativeAttachments');

const ORIGIN = 'openclaw-native-v1';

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
  try {
    attachments = normalizeAttachments(input.attachments);
  } catch (error) {
    return { error: error.message, status: 400 };
  }
  const { sessionSeed, sessionKey } = binding;
  const context = {
    nativeAgent: {
      origin: ORIGIN,
      transport: 'openclaw-chat-v1',
      conversationId: input.conversationId,
      sessionSeed,
      sessionKey,
      runId: crypto.randomUUID(),
      requestHash: crypto.createHash('sha256')
        .update(JSON.stringify([input.objective, input.model || '',
          ...(attachments.length ? [attachments] : [])])).digest('hex'),
      ...(attachments.length ? { attachments } : {}),
    },
    ...(input.model ? { chatModel: input.model } : {}),
  };
  return { context };
}

module.exports = { ORIGIN, nativeAgentContext, nativeConversationBinding, nativeAgentModeEnabled, isNativeAgentTask, matchesNativeAgentRequest };
