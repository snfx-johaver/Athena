(function (root) {
  'use strict';
  const rows = {
    grid: [['risk-assurance', 'Security Posture', 'private'], ['boundary-watch', 'Risk Watch', 'private'],
      ['actions', 'Actions', 'private'], ['frost-health', 'AI Health', 'private']],
    hearth: [['household-pulse', 'Home', 'private'], ['media-pulse', 'Media Ops', 'private'],
      ['wealth-risk', 'Wealth & Risk', 'private'], ['ai-spend', 'AI Spend', 'private'],
      ['wellbeing-trends', 'Wellbeing', 'private']],
    atlas: [['research-learning', 'Research & Learning', 'private'], ['draft-queue', 'Draft Queue', 'private']],
    nexus: [['daily-brief', 'Daily Brief + Tasks', 'private']],
    forge: [['build-delivery', 'Build & Delivery', 'private']],
    keeper: [['source-coverage', 'Data, Models & Governance', 'private']],
  };
  const aliases = Object.freeze({ sentinel: 'grid', echo: 'grid', curator: 'hearth',
    aureus: 'hearth', pulse: 'hearth', envoy: 'atlas' });
  const originalOwners = Object.freeze({ 'risk-assurance': 'sentinel', 'boundary-watch': 'sentinel',
    'frost-health': 'echo', 'media-pulse': 'curator', 'wealth-risk': 'aureus',
    'ai-spend': 'aureus', 'wellbeing-trends': 'pulse', 'draft-queue': 'envoy' });
  const canonicalRole = role => {
    const key = String(role || '').trim().toLowerCase().replace(/-life$/, '');
    return aliases[key] || key;
  };
  const definitions = Object.freeze(Object.fromEntries(Object.entries(rows).map(([role, entries]) => [
    role, Object.freeze(entries.map(([id, title, scopes, workSlug]) => Object.freeze({
      id, title, domains: Object.freeze(scopes.split(' ')), workSlug,
      destination: id === 'media-pulse' ? 'media' : id === 'household-pulse' ? 'heart' : '',
    }))),
  ])));
  function slug(role, id, domain) {
    role = canonicalRole(role);
    const product = (Object.hasOwn(definitions, role) ? definitions[role] : [])
      .find(entry => entry.id === id && entry.domains.includes(domain));
    if (!product || product.destination) return '';
    return `openclaw-${originalOwners[id] || role}-presentation-${id}`;
  }
  function find(board) {
    const role = canonicalRole(board.agent_key);
    const domain = board.metadata?.trust_domain;
    if (retiredWork(board)) return null;
    return (Object.hasOwn(definitions, role) ? definitions[role] : []).find(product => product.domains.includes(domain)
      && !product.destination && board.slug === slug(role, product.id, domain)) || null;
  }
  function title(board) {
    return find(board)?.title || board.title || board.slug;
  }
  function resolveLink(role, boardSlug) {
    return { role: canonicalRole(role), slug: boardSlug };
  }
  const retiredRoles = Object.freeze(['governance', 'mcp', 'hub', 'scout']);
  const privateOnlyRoles = Object.freeze(Object.keys(rows));
  const externalRoles = Object.freeze(['forge']);
  function externalBoard(board) {
    return ['openclaw-grid-presentation-actions',
      'openclaw-grid-presentation-infrastructure-pulse',
      'openclaw-grid-presentation-graphs-insights',
      'openclaw-sentinel-presentation-risk-assurance',
      'openclaw-sentinel-presentation-boundary-watch',
      'openclaw-curator-presentation-media-pulse',
      'openclaw-hearth-presentation-household-pulse',
      'openclaw-envoy-presentation-draft-queue'].includes(board?.slug)
      || externalRoles.includes(canonicalRole(board?.agent_key));
  }
  function retiredEngagement(board) {
    return ['openclaw-envoy-presentation-social-engagement', 'envoy-social-engagement']
      .includes(String(board?.slug || '').toLowerCase());
  }
  function retiredWork(board) {
    const role = String(board.agent_key || '').trim().toLowerCase().replace(/-life$/, '');
    if (['hub', 'scout'].includes(role)) return true;
    const metadata = board.metadata || {};
    const declared = key => String(metadata[key] || '').trim().toLowerCase();
    return ['trust_domain', 'trustDomain'].some(key => declared(key) === 'work')
      || ['producer', 'action_runtime', 'runtime'].some(key => declared(key) === 'scout')
      || declared('publisher') === 'frost-snfx-board-publisher' || declared('generator') === 'publish-frost-boards'
      || /^scout-/i.test(board.slug || '')
      || ['sentinel-status', 'sentinel-boundary-watch', 'keeper-reflection-digest', 'aureus-ai-spend-work'].includes(board.slug);
  }
  function publicationError(board) {
    if (board.public === true || board.visibility !== undefined && board.visibility !== 'private') {
      return 'All boards must remain private';
    }
    if (retiredEngagement(board)) return 'Social Engagement is retired; preserve its records without republishing them';
    if (board.slug === 'openclaw-nexus-presentation-communication') {
      return 'The Communication board is retired; use the Communication sections instead';
    }
    return retiredWork(board) ? 'Work boards and HUB products are retired; preserve their records without republishing them' : '';
  }
  const api = Object.freeze({ definitions, canonicalRole, retiredRoles, privateOnlyRoles, externalRoles, externalBoard, retiredWork, retiredEngagement, publicationError, slug, find, title, resolveLink });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXBoardProducts = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
