'use strict';

const { nativeConversationBinding, validNativeBinding } = require('./nativeAgentMode');
const { UUID_RE } = require('../migrate/chatHistoryRepository');

function createWidgetSessionBinding({ repository, readConversation, connect }) {
  async function resolve(source) {
    const unavailable = () => {
      throw Object.assign(new Error('widget-session-unavailable'), { code: 'widget-session-unavailable' });
    };
    if (!source || Object.keys(source).some(key => !['agentId', 'sessionKey', 'sessionId', 'runId'].includes(key))
        || source.agentId !== 'frost' || typeof source.sessionKey !== 'string'
        || !source.sessionKey.startsWith('agent:frost:') || source.sessionKey.length > 1024
        || typeof source.sessionId !== 'string' || !source.sessionId || !UUID_RE.test(source.runId || '')) unavailable();
    const task = await repository.getNativeSourceTask(source.sessionKey, source.runId);
    const native = task?.repository_context?.nativeAgent;
    if (!task || task.parent_task_id || !validNativeBinding(native) || native.agentId !== source.agentId
        || native.executionMode === 'background'
        || !['native-chat-turn-v1', 'native-session-v1'].includes(native.binding)) unavailable();
    const target = native.binding === 'native-chat-turn-v1' ? native.widgetSession
      : { agentId: native.agentId, sessionKey: native.sessionKey, sessionId: native.sessionId };
    if (!target || target.agentId !== 'frost' || typeof target.sessionKey !== 'string'
        || !target.sessionKey.startsWith('agent:frost:') || !target.sessionId) unavailable();

    async function assertOwner() {
      const currentTask = await repository.getNativeSourceTask(source.sessionKey, source.runId);
      const currentNative = currentTask?.repository_context?.nativeAgent;
      if (!currentTask || currentTask.id !== task.id || currentTask.owner !== task.owner
          || currentNative?.conversationId !== native.conversationId || currentNative.binding !== native.binding
          || JSON.stringify(currentNative.widgetSession || null) !== JSON.stringify(native.widgetSession || null)) unavailable();
      const current = await nativeConversationBinding(native.conversationId, task.owner, readConversation);
      if (current.error || current.conversation.provider !== 'openclaw'
          || current.binding !== 'native-session-v1'
          || current.agentId !== target.agentId || current.sessionKey !== target.sessionKey
          || current.sessionId !== target.sessionId) unavailable();
    }

    await assertOwner();
    let gateway;
    try {
      gateway = await connect();
      if (!gateway.methods?.includes('sessions.describe')) unavailable();
      const identities = source.sessionKey === target.sessionKey && source.sessionId === target.sessionId
        ? [source] : [source, target];
      await Promise.all(identities.map(async identity => {
        const row = (await gateway.request('sessions.describe', {
          key: identity.sessionKey, agentId: identity.agentId,
        }))?.session;
        if (row?.key !== identity.sessionKey || row.sessionId !== identity.sessionId || row.archived) unavailable();
      }));
      await assertOwner();
      return { agentId: target.agentId, sessionKey: target.sessionKey, sessionId: target.sessionId };
    } finally {
      await gateway?.stop();
    }
  }
  return { resolve };
}

module.exports = { createWidgetSessionBinding };
