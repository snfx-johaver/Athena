'use strict';

const crypto = require('crypto');
const { UUID_RE } = require('../migrate/chatHistoryRepository');
const { sessionKeyFor } = require('./openclawAgent');
const { sourceRequestPolicy } = require('../public/js/frost/sourcePolicy');
const { CAPABILITY, normalizeCapabilityScope } = require('./openclawCapabilityScope');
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

async function nativeAgentContext(input, owner, readConversation, admitPublicScope) {
  if (!UUID_RE.test(input.conversationId || '') || !UUID_RE.test(input.turnId || '')
      || typeof readConversation !== 'function') {
    return { error: 'Native Agent turns require an owned conversation and a unique turn ID', status: 400 };
  }
  const conversation = await readConversation(owner, input.conversationId);
  if (!conversation || conversation.mode !== 'agent') {
    return { error: 'Agent conversation not found', status: 404 };
  }
  const publicOnly = sourceRequestPolicy(input.objective).publicOnly;
  if (publicOnly && typeof admitPublicScope !== 'function') {
    return { error: 'Public-only native execution is unavailable until an authoritative public-tool boundary is qualified',
      status: 409 };
  }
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
  const sessionSeed = JSON.stringify([ORIGIN, owner, input.conversationId, 'openclaw']);
  const context = {
    nativeAgent: {
      origin: ORIGIN,
      conversationId: input.conversationId,
      sessionSeed,
      sessionKey: sessionKeyFor(sessionSeed, 'main'),
      runId: crypto.randomUUID(),
      requestHash: crypto.createHash('sha256')
        .update(JSON.stringify([input.objective, input.model || '',
          ...(attachments.length ? [attachments] : [])])).digest('hex'),
      ...(attachments.length ? { attachments } : {}),
      ...(publicOnly ? { capabilityScope: normalizeCapabilityScope({
        version: 1, allowedTools: ['web_fetch'], network: 'public-only',
      }) } : {}),
    },
    ...(input.model ? { chatModel: input.model } : {}),
  };
  if (!publicOnly) return { context };
  const scopeAdmission = await admitPublicScope(context);
  const availability = scopeAdmission?.nativeScopeAvailability;
  if (scopeAdmission?.ok !== true || availability?.version !== 1 || availability.capability !== CAPABILITY
      || availability.runId !== context.nativeAgent.runId || availability.sessionKey !== context.nativeAgent.sessionKey
      || ['buildId', 'bootId', 'connId'].some(key => typeof availability.server?.[key] !== 'string'
        || !availability.server[key].trim())
      || JSON.stringify(availability.scope) !== JSON.stringify(context.nativeAgent.capabilityScope)) {
    return { error: 'Public-only native execution is unavailable until an authoritative public-tool boundary is qualified',
      status: 409 };
  }
  return { context, scopeAdmission };
}

module.exports = { ORIGIN, nativeAgentContext, nativeAgentModeEnabled, isNativeAgentTask, matchesNativeAgentRequest };
