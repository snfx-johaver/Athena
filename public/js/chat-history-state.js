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
          return {
            role: message.role,
            content: message.content,
            metadata: message.metadata || {},
            channel: (message.metadata && message.metadata.mode || conversation && conversation.mode) === 'agent'
              ? 'agent'
              : 'direct',
          };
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
    const needsContext = /\b(it|its|that|this|them|they|those|these|same|previous|earlier|continue|again)\b/i.test(objective)
      || /^(?:and|also|now|then|what about|how about)\b/i.test(objective);
    if (!needsContext) return objective;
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
    return 'CURRENT REQUEST — execute this request, not an earlier one:\nUser: ' + objective
      + '\n\nUse the recent conversation only to resolve pronouns or references in the current request. '
      + 'Do not continue or answer an earlier request.\n\nRecent conversation:\n' + context;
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

  function scrollLatestAfterLayout(viewport, requestFrame) {
    if (!viewport) return false;
    const schedule = typeof requestFrame === 'function'
      ? requestFrame
      : typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : null;
    if (!schedule) return false;
    schedule(function() {
      schedule(function() {
        viewport.scrollTop = viewport.scrollHeight;
      });
    });
    return true;
  }

  return {
    buildAgentTaskObjective,
    chooseActive,
    createActiveThreadStore,
    modeLabel,
    resume,
    scrollLatestAfterLayout,
  };
}));
