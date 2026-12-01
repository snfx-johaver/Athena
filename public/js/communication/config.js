(function (root) {
  'use strict';
  const sections = Object.freeze([
    ['communication', 'Communication', 'message'],
    ['communication-calendar', 'Calendar', 'calendar'],
    ['communication-contacts', 'Contacts', 'users'],
    ['communication-todo', 'To Do', 'check'],
    ['communication-calls', 'Calls', 'phone'],
    ['communication-messaging', 'Messaging', 'message'],
    ['communication-email', 'Email', 'mail'],
  ].map(([template, label, icon]) => Object.freeze({ template, label, icon })));
  const templates = Object.freeze(sections.map(section => section.template));
  const personalBoards = Object.freeze([
    'openclaw-nexus-presentation-daily-brief',
    'openclaw-nexus-presentation-communication',
  ]);
  const isNexus = board => ['nexus', 'nexus-life'].includes(board?.agent_key || board?.agentKey);
  const isPersonalBoard = board => isNexus(board) && personalBoards.includes(board.slug)
    && board.metadata?.trust_domain !== 'work' && board.metadata?.producer !== 'scout'
    && board.metadata?.action_runtime !== 'scout';
  const api = Object.freeze({ sections, templates, personalBoards, isNexus, isPersonalBoard });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXCommunication = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
