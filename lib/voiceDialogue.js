'use strict';

function plainVoiceDialogue(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter(message => message && ['user', 'assistant'].includes(message.role)
      && typeof message.content === 'string' && message.content.trim()
      && Object.keys(message).every(key => ['role', 'content'].includes(key)))
    .slice(-6)
    .map(message => ({ role: message.role, content: message.content.slice(0, 10000) }));
}

module.exports = { plainVoiceDialogue };
