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

  return { resume };
}));
