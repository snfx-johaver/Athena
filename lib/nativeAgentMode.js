'use strict';

const crypto = require('crypto');
const { UUID_RE } = require('../migrate/chatHistoryRepository');
const { sessionKeyFor } = require('./openclawAgent');
const { normalizeCapabilityScope } = require('./openclawCapabilityScope');
const { normalize: normalizeAttachments } = require('../public/js/frost/nativeAttachments');
const { experienceEnvelope } = require('./frostExperience');
const { canonicalAgentId } = require('./agentExecutionContracts');
const { validTalkTurn } = require('./talkTurnIdentity');

const ORIGIN = 'openclaw-native-v1';
const CHAT_HANDOFF = Symbol('trusted-chat-handoff');
const TRUSTED_TURN_LANGUAGE = Symbol('trusted-turn-language');
const CHAT_HANDOFF_TARGETS = Object.freeze(['frost']);
const CHAT_SOURCE_AGENT_ID = 'frost';
const RETIRED_FROST_AGENT_IDS = new Set(['frost-mind', 'frost-voice']);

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
  if (native.binding === 'native-chat-turn-v1') {
    return native.agentId === CHAT_SOURCE_AGENT_ID
      && native.sessionKey === sessionKeyFor(native.sessionSeed, CHAT_SOURCE_AGENT_ID)
      && native.sessionId === undefined;
  }
  return !native.binding && native.sessionKey === sessionKeyFor(native.sessionSeed, 'frost');
}

function activeFrostAgentId(agentId) {
  return typeof agentId === 'string' && RETIRED_FROST_AGENT_IDS.has(agentId.toLowerCase())
    ? CHAT_SOURCE_AGENT_ID : agentId;
}

function nativeSessionOptions(native) {
  return native?.binding === 'native-session-v1'
    ? { nativeSession: { agentId: native.agentId, sessionKey: native.sessionKey, sessionId: native.sessionId } }
    : native?.binding === 'native-chat-turn-v1'
      ? { conversationDialogue: native.dialogue || [], liveRequestKey: native.liveRequestKey } : {};
}

function nativeAgentModeEnabled(env = process.env) {
  return env.SNFX_NATIVE_AGENT_MODE_ENABLED !== 'false';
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
      || JSON.stringify(stored.widgetSession || null) !== JSON.stringify(requested.widgetSession || null)
      || JSON.stringify(stored.talkRecovery || null) !== JSON.stringify(requested.talkRecovery || null)
      || stored.talkTranscript !== requested.talkTranscript
      || Object.hasOwn(stored, 'capabilityScope') !== Object.hasOwn(requested, 'capabilityScope')) return false;
  if (!Object.hasOwn(requested, 'capabilityScope')) return true;
  try {
    return JSON.stringify(normalizeCapabilityScope(stored.capabilityScope))
      === JSON.stringify(normalizeCapabilityScope(requested.capabilityScope));
  } catch {
    return false;
  }
}

async function nativeConversationBinding(conversationId, owner, readConversation, expectedMode = 'agent') {
  if (!UUID_RE.test(conversationId || '')
      || typeof readConversation !== 'function') {
    return { error: 'An owned native conversation is required', status: 400 };
  }
  const conversation = await readConversation(owner, conversationId);
  if (!conversation || conversation.mode !== expectedMode) {
    return { error: `${expectedMode === 'chat' ? 'Chat' : 'Agent'} conversation not found`, status: 404 };
  }
  const sessionSeed = JSON.stringify([ORIGIN, owner, conversationId, 'openclaw']);
  if (conversation.native_session_key) {
    const binding = { binding: 'native-session-v1', sessionSeed,
      agentId: conversation.native_agent_id, sessionKey: conversation.native_session_key,
      sessionId: conversation.native_session_id };
    if (!validNativeBinding(binding)) return { error: 'Native conversation binding is invalid', status: 409 };
    return { conversation, ...binding };
  }
  return { conversation, sessionSeed, sessionKey: sessionKeyFor(sessionSeed, 'frost') };
}

async function nativeAgentContext(input, owner, readConversation) {
  if (!UUID_RE.test(input.turnId || '')) {
    return { error: 'Native Agent turns require an owned conversation and a unique turn ID', status: 400 };
  }
  const handoff = input[CHAT_HANDOFF];
  const trustedTurnLanguage = input[TRUSTED_TURN_LANGUAGE];
  if (trustedTurnLanguage !== undefined && !['en', 'nl'].includes(trustedTurnLanguage)) {
    return { error: 'Invalid trusted turn language', status: 400 };
  }
  if (handoff && (input.mode !== 'native-task' || input.experience !== 'agent'
      || input.agentId !== handoff.targetAgentId
      || !CHAT_HANDOFF_TARGETS.includes(handoff.targetAgentId)
      || handoff.sourceAgentId !== CHAT_SOURCE_AGENT_ID
      || handoff.sourceExperience !== 'chat'
      || !UUID_RE.test(handoff.sourceTaskId || '') || !UUID_RE.test(handoff.sourceRunId || '')
      || !UUID_RE.test(handoff.conversationId || '') || handoff.conversationId !== input.conversationId
      || !/^[0-9a-f]{64}$/i.test(handoff.objectiveHash || '')
      || !Number.isInteger(handoff.contextTurns) || handoff.contextTurns < 1 || handoff.contextTurns > 6)) {
    return { error: 'Chat handoff source or target binding is invalid', status: 400 };
  }
  const binding = await nativeConversationBinding(input.conversationId, owner, readConversation);
  if (binding.error) return binding;
  if (handoff && (binding.conversation.native_agent_id !== handoff.sourceAgentId
      || binding.conversation.provider !== 'openclaw' || binding.agentId !== handoff.sourceAgentId)) {
    return { error: 'A current Frost Chat conversation is required for handoff', status: 409 };
  }
  const retiredSplitBinding = RETIRED_FROST_AGENT_IDS.has(binding.agentId);
  const background = input.mode === 'native-task';
  if (input.talkRecovery !== undefined && (!background || input.experience !== 'chat'
      || !validTalkTurn(input.talkRecovery) || input.talkRecovery.turnId !== input.turnId)) {
    return { error: 'Talk recovery requires a matching background turn identity', status: 400 };
  }
  if (input.talkRecovery?.nativeConversationId
      && (input.talkRecovery.nativeConversationId !== input.conversationId
        || binding.agentId !== 'frost' || binding.binding !== 'native-session-v1'
        || typeof input.talkTranscript !== 'string' || !input.talkTranscript.trim()
        || input.talkTranscript.length > 8000)) {
    return { error: 'Talk requires its owned Frost Chat conversation and transcript', status: 400 };
  }
  const resolvedAgentId = retiredSplitBinding && background ? CHAT_SOURCE_AGENT_ID : binding.agentId || 'frost';
  if (input.execution || input.parentTaskId || Object.hasOwn(input, 'capabilityScope')
      || input.constraints !== undefined || input.repositoryContext
      || input.sensitivity && input.sensitivity !== 'private') {
    return { error: 'Restricted or cross-domain native execution is not supported by this migration slice', status: 409 };
  }
  let attachments;
  let envelope;
  try {
    attachments = normalizeAttachments(input.attachments);
    envelope = experienceEnvelope(input, {
      agentId: canonicalAgentId(handoff?.targetAgentId || resolvedAgentId),
    });
  } catch (error) {
    return { error: error.message, status: 400 };
  }
  const liveChat = !handoff && input.mode !== 'native-task'
    && (envelope.experience === 'chat' || input.surface === 'voice');
  if (liveChat && attachments.some(file => file.type === 'image')) {
    return { error: 'Frost Chat does not accept images. Use an image-capable Agent conversation.', status: 422 };
  }
  if (liveChat && binding.agentId && binding.agentId !== CHAT_SOURCE_AGENT_ID) {
    return { error: 'Start a new Frost Chat conversation for the voice binding', status: 409 };
  }
  if (retiredSplitBinding && !background && !liveChat) {
    return { error: 'Retired Frost sessions are read-only; start a new Frost conversation.', status: 409 };
  }
  if (background && envelope.experience === 'code') {
    return { error: 'Code background tasks are unavailable: isolated managed-worktree handoff is not supported. Continue in the owning Code conversation.',
      status: 409 };
  }
  const sessionSeed = liveChat
    ? JSON.stringify([ORIGIN, owner, input.conversationId, 'voice-turn', input.turnId])
    : background
    ? JSON.stringify([ORIGIN, owner, input.conversationId, 'task', input.turnId])
    : binding.sessionSeed;
  const taskAgentId = liveChat ? CHAT_SOURCE_AGENT_ID
    : canonicalAgentId(handoff?.targetAgentId || resolvedAgentId);
  const sessionKey = background || liveChat ? sessionKeyFor(sessionSeed, taskAgentId) : binding.sessionKey;
  const dialogue = liveChat && Array.isArray(binding.conversation.dialogue)
    ? binding.conversation.dialogue.filter(message => message && ['user', 'assistant'].includes(message.role)
      && typeof message.content === 'string').slice(-12)
      .map(message => ({ role: message.role, content: message.content.slice(0, 10000) })) : [];
  const context = {
    nativeAgent: {
      origin: ORIGIN,
      transport: 'openclaw-chat-v1',
      conversationId: input.conversationId,
      sessionSeed,
      sessionKey,
      ...(liveChat ? { binding: 'native-chat-turn-v1', agentId: CHAT_SOURCE_AGENT_ID, dialogue,
        liveRequestKey: binding.sessionSeed,
        ...(binding.binding === 'native-session-v1' ? { widgetSession: {
          agentId: binding.agentId, sessionKey: binding.sessionKey, sessionId: binding.sessionId,
        } } : {}) }
        : background ? { executionMode: 'background',
        ...(taskAgentId !== 'frost' ? { binding: 'native-task-session-v1', agentId: taskAgentId } : {}) }
        : binding.binding ? { binding: binding.binding, agentId: binding.agentId, sessionId: binding.sessionId } : {}),
      runId: crypto.randomUUID(),
      ...(trustedTurnLanguage ? { responseLanguage: trustedTurnLanguage } : {}),
      ...(input.talkRecovery ? { talkRecovery: {
        conversationId: input.talkRecovery.conversationId, turnId: input.talkRecovery.turnId,
        ...(input.talkRecovery.nativeConversationId ? {
          nativeConversationId: input.talkRecovery.nativeConversationId,
        } : {}),
      } } : {}),
      ...(input.talkRecovery?.nativeConversationId ? { talkTranscript: input.talkTranscript } : {}),
      requestHash: crypto.createHash('sha256')
        .update(JSON.stringify([input.objective, input.model || '',
          envelope,
          ...(attachments.length ? [attachments] : []),
          ...(trustedTurnLanguage ? [trustedTurnLanguage] : []),
          ...(handoff ? [handoff] : [])])).digest('hex'),
      envelope,
      ...(handoff ? { chatHandoff: handoff } : {}),
      ...(attachments.length ? { attachments } : {}),
    },
    ...(!liveChat && input.model ? { chatModel: input.model } : {}),
  };
  return { context };
}

module.exports = { ORIGIN, CHAT_HANDOFF, TRUSTED_TURN_LANGUAGE, CHAT_HANDOFF_TARGETS, CHAT_SOURCE_AGENT_ID,
  nativeAgentContext, nativeConversationBinding, nativeAgentModeEnabled,
  activeFrostAgentId, isNativeAgentTask, matchesNativeAgentRequest, validNativeBinding, nativeSessionOptions };
