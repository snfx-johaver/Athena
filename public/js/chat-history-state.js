(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.SNFXChatHistoryState = api;
  }
}(typeof self !== 'undefined' ? self : this, function() {
  'use strict';

  function resume(systemPrompt, conversation) {
    const durable = Array.isArray(conversation && conversation.messages)
      ? conversation.messages.filter(function(message) {
        return message
          && (message.role === 'user' || message.role === 'assistant')
          && typeof message.content === 'string'
          && message.content.trim();
      }).slice(-300)
      : [];
    return {
      chatHistory: [{ role: 'system', content: systemPrompt }].concat(
        durable.map(function(message) {
          return { role: message.role, content: message.content };
        })
      ),
      messages: durable,
      mode: conversation && conversation.mode === 'agent' ? 'agent' : 'direct',
      provider: String(conversation && conversation.provider || ''),
    };
  }

  function chooseActive(conversations, preferredId) {
    const list = Array.isArray(conversations) ? conversations : [];
    const preferred = String(preferredId || '');
    if (preferred && list.some(function(conversation) {
      return conversation && conversation.id === preferred;
    })) {
      return preferred;
    }
    return list.length && list[0] && list[0].id ? list[0].id : '';
  }

  function modeLabel(conversation) {
    if (!conversation) return '';
    const mode = conversation.mode === 'agent' ? 'Agent' : 'Direct';
    const provider = String(conversation.provider || '').trim();
    return provider ? mode + ' · ' + provider : mode;
  }

  function buildAgentTaskObjective(history, currentObjective) {
    const objective = String(currentObjective || '').replace(/\s+/g, ' ').trim();
    if (!objective) return '';
    const messages = Array.isArray(history) ? history : [];
    const turns = messages.filter(function(message) {
      return message
        && (message.role === 'user' || message.role === 'assistant')
        && typeof message.content === 'string'
        && message.content.trim();
    });
    if (turns.length) {
      const last = turns[turns.length - 1];
      if (last.role === 'user'
        && last.content.replace(/\s+/g, ' ').trim() === objective) {
        turns.pop();
      }
    }
    const recent = turns.slice(-8).map(function(message) {
      const label = message.role === 'assistant' ? 'Assistant' : 'User';
      return label + ': ' + message.content.replace(/\s+/g, ' ').trim().slice(0, 1200);
    });
    if (!recent.length) return objective;
    const context = recent.join('\n').slice(-6000);
    return 'Continue the active conversation below. Resolve pronouns and short follow-ups from '
      + 'that context; do not ask the user to repeat information already present.\n\n'
      + 'Recent conversation:\n' + context + '\n\nCurrent request:\nUser: ' + objective;
  }

  function createActiveThreadStore(storage, key) {
    const storageKey = key || 'frost:active-conversation';
    const newThreadValue = '__new_chat__';
    function readStored() {
      try { return storage.getItem(storageKey); } catch (error) { return null; }
    }
    function read() {
      const stored = readStored();
      return stored && stored !== newThreadValue ? stored : '';
    }
    function write(id) {
      const value = String(id || '');
      try {
        if (value) storage.setItem(storageKey, value);
        else storage.removeItem(storageKey);
      } catch (error) { /* storage is optional */ }
      return value;
    }
    function resolve(conversations, preferredId) {
      const stored = readStored();
      if (!preferredId && stored === newThreadValue) return '';
      const chosen = chooseActive(conversations, preferredId || read());
      if (chosen) write(chosen);
      return chosen;
    }
    function clear() {
      try { storage.setItem(storageKey, newThreadValue); } catch (error) { /* storage is optional */ }
      return '';
    }
    return { clear, read, resolve, write };
  }

  return {
    buildAgentTaskObjective,
    chooseActive,
    createActiveThreadStore,
    modeLabel,
    resume,
  };
}));
