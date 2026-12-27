'use strict';

const { UUID_RE } = require('../migrate/chatHistoryRepository');

function validTalkTurn(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && UUID_RE.test(value.conversationId || '') && UUID_RE.test(value.turnId || '')
    && (value.nativeConversationId === undefined || UUID_RE.test(value.nativeConversationId)));
}

function matchesTalkTurn(task, owner, identity) {
  const native = task?.repository_context?.nativeAgent;
  return validTalkTurn(identity) && task?.owner === owner && task.correlation_id === identity.turnId
    && task.runtime_id === 'openclaw' && task.agent_id === 'frost' && !task.parent_task_id
    && native?.origin === 'openclaw-native-v1' && !Object.hasOwn(native, 'capabilityScope')
    && native.executionMode === 'background' && native.envelope?.experience === 'chat'
    && native.talkRecovery?.conversationId === identity.conversationId
    && native.talkRecovery?.turnId === identity.turnId
    && native.talkRecovery?.nativeConversationId === identity.nativeConversationId
    && (!identity.nativeConversationId || native.conversationId === identity.nativeConversationId);
}

module.exports = { validTalkTurn, matchesTalkTurn };
