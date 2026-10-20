'use strict';

const crypto = require('crypto');
const { UUID_RE } = require('../migrate/chatHistoryRepository');
const { sessionKeyFor } = require('./openclawAgent');
const { sourceRequestPolicy } = require('../public/js/frost/sourcePolicy');

const ORIGIN = 'openclaw-native-v1';

function nativeAgentModeEnabled(env = process.env) {
  return env.SNFX_NATIVE_AGENT_MODE_ENABLED === 'true';
}

function isNativeAgentTask(task) {
  return task?.repository_context?.nativeAgent?.origin === ORIGIN;
}

async function nativeAgentContext(input, owner, readConversation) {
  if (!UUID_RE.test(input.conversationId || '') || !UUID_RE.test(input.turnId || '')
      || typeof readConversation !== 'function') {
    return { error: 'Native Agent turns require an owned conversation and a unique turn ID', status: 400 };
  }
  const conversation = await readConversation(owner, input.conversationId);
  if (!conversation || conversation.mode !== 'agent') {
    return { error: 'Agent conversation not found', status: 404 };
  }
  if (sourceRequestPolicy(input.objective).publicOnly) {
    return { error: 'Public-only native execution is unavailable until an authoritative public-tool boundary is qualified',
      status: 409 };
  }
  if (input.execution || input.parentTaskId
      || input.constraints !== undefined || input.repositoryContext
      || input.sensitivity && input.sensitivity !== 'private') {
    return { error: 'Restricted or cross-domain native execution is not supported by this migration slice', status: 409 };
  }
  const sessionSeed = JSON.stringify([ORIGIN, owner, input.conversationId, 'openclaw']);
  return {
    context: {
      nativeAgent: {
        origin: ORIGIN,
        conversationId: input.conversationId,
        sessionSeed,
        sessionKey: sessionKeyFor(sessionSeed, 'main'),
        runId: crypto.randomUUID(),
        requestHash: crypto.createHash('sha256')
          .update(JSON.stringify([input.objective, input.model || ''])).digest('hex'),
      },
      ...(input.model ? { chatModel: input.model } : {}),
    },
  };
}

module.exports = { ORIGIN, nativeAgentContext, nativeAgentModeEnabled, isNativeAgentTask };
