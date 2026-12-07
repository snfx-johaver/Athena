(function (root) {
  'use strict';
  const sections = Object.freeze([
    ['communication', 'Communication', 'message'],
    ['communication-calendar', 'Calendar', 'calendar'],
    ['communication-todo', 'To Do', 'check'],
    ['communication-messaging', 'Messaging', 'message'],
    ['communication-calls', 'Calls', 'phone'],
    ['communication-contacts', 'Contacts', 'users'],
    ['communication-email', 'Email', 'mail'],
    ['communication-history', 'Search / History', 'search'],
  ].map(([template, label, icon]) => Object.freeze({ template, label, icon })));
  const templates = Object.freeze(sections.map(section => section.template));
  function groupSections(pages) {
    if (!pages.some(page => page.template === 'communication')) return pages;
    return pages.filter(page => !templates.slice(1).includes(page.template)).map(page =>
      page.template !== 'communication' ? page : { ...page,
        communicationSections: sections.slice(1).map(entry => {
          const saved = pages.find(page => page.template === entry.template);
          return { ...entry, visible: true, ...saved,
            label: typeof saved?.label === 'string' && saved.label.trim() ? saved.label : entry.label };
        })
          .filter(entry => entry.visible),
      });
  }
  const personalBoards = Object.freeze([
    'openclaw-nexus-presentation-daily-brief',
    'openclaw-nexus-presentation-communication',
  ]);
  const isNexus = board => ['nexus', 'nexus-life'].includes(board?.agent_key || board?.agentKey);
  const isPersonalBoard = board => isNexus(board) && personalBoards.includes(board.slug)
    && board.metadata?.trust_domain !== 'work' && board.metadata?.producer !== 'scout'
    && board.metadata?.action_runtime !== 'scout';
  const requiresModule = board => isNexus(board) && board.slug !== 'openclaw-nexus-presentation-daily-brief';
  const api = Object.freeze({ sections, templates, groupSections, personalBoards, isNexus, isPersonalBoard, requiresModule });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXCommunication = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
