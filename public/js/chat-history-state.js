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

  function createAgentGroupStore(storage, accountScope) {
    function key() {
      if (typeof accountScope !== 'string' || !/^[a-f0-9]{64}$/.test(accountScope)) {
        throw new Error('Chat group preferences require an authenticated account scope.');
      }
      return 'frost:collapsed-agents:v1:' + accountScope;
    }
    function validate(ids) {
      if (!Array.isArray(ids) || ids.some(function(id) {
        return typeof id !== 'string' || !/^[a-z0-9_-]{1,80}$/i.test(id);
      })) throw new Error('Invalid saved chat group preferences.');
      return ids;
    }
    return {
      read: function() {
        const saved = storage.getItem(key());
        return new Set(validate(saved === null ? [] : JSON.parse(saved)));
      },
      write: function(ids) {
        storage.setItem(key(), JSON.stringify(validate(Array.from(ids)).sort()));
      },
    };
  }

  const activeScrollSettles = typeof WeakMap === 'function' ? new WeakMap() : null;

  function scrollLatestAfterLayout(viewport, scheduling) {
    if (!viewport) return false;
    const options = typeof scheduling === 'function'
      ? { requestFrame: scheduling }
      : scheduling || {};
    const schedule = typeof options.requestFrame === 'function'
      ? options.requestFrame
      : typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : null;
    if (!schedule) return false;
    const setTimer = typeof options.setTimeout === 'function'
      ? options.setTimeout
      : typeof setTimeout === 'function'
        ? setTimeout
        : null;
    const clearTimer = typeof options.clearTimeout === 'function'
      ? options.clearTimeout
      : typeof clearTimeout === 'function'
        ? clearTimeout
        : null;
    const ResizeObserverType = options.ResizeObserver
      || (typeof ResizeObserver === 'function' ? ResizeObserver : null);
    const shouldContinue = typeof options.shouldContinue === 'function'
      ? options.shouldContinue
      : function() { return true; };
    const previous = activeScrollSettles && activeScrollSettles.get(viewport);
    if (previous) previous();

    let cancelled = false;
    let observer = null;
    let expiryTimer = null;
    const intentEvents = ['wheel', 'touchstart', 'pointerdown'];
    const cancelKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

    function removeListeners() {
      if (typeof viewport.removeEventListener !== 'function') return;
      intentEvents.forEach(function(type) {
        viewport.removeEventListener(type, cancel);
      });
      viewport.removeEventListener('keydown', cancelOnKey);
    }

    function cancel() {
      if (cancelled) return;
      cancelled = true;
      removeListeners();
      if (observer) observer.disconnect();
      if (expiryTimer !== null && clearTimer) clearTimer(expiryTimer);
      if (activeScrollSettles && activeScrollSettles.get(viewport) === cancel) {
        activeScrollSettles.delete(viewport);
      }
    }

    function cancelOnKey(event) {
      if (event && cancelKeys.has(event.key)) cancel();
    }

    function moveLatest() {
      if (cancelled) return;
      if (!shouldContinue()) {
        cancel();
        return;
      }
      const style = viewport.style;
      const previousBehavior = style && style.scrollBehavior;
      if (style) style.scrollBehavior = 'auto';
      viewport.scrollTop = viewport.scrollHeight;
      if (style) style.scrollBehavior = previousBehavior;
    }

    if (activeScrollSettles) activeScrollSettles.set(viewport, cancel);
    if (typeof viewport.addEventListener === 'function') {
      intentEvents.forEach(function(type) {
        viewport.addEventListener(type, cancel, { passive: true });
      });
      viewport.addEventListener('keydown', cancelOnKey);
    }
    if (ResizeObserverType) {
      observer = new ResizeObserverType(function() {
        schedule(moveLatest);
      });
      observer.observe(viewport);
      if (viewport.children) {
        Array.prototype.forEach.call(viewport.children, function(child) {
          observer.observe(child);
        });
      }
    }
    schedule(function() {
      schedule(moveLatest);
    });
    if (setTimer) {
      [120, 300, 600, 1000].forEach(function(delay) {
        setTimer(moveLatest, delay);
      });
      expiryTimer = setTimer(cancel, 1200);
    }
    return true;
  }

  return {
    buildAgentTaskObjective,
    chooseActive,
    createAgentGroupStore,
    createActiveThreadStore,
    modeLabel,
    resume,
    scrollLatestAfterLayout,
  };
}));
