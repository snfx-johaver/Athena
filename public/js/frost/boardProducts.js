(function (root) {
  'use strict';
  const rows = {
    sentinel: [['risk-assurance', 'Security Posture', 'private'], ['boundary-watch', 'Risk Watch', 'private']],
    curator: [['media-pulse', 'Overview', 'private']],
    grid: [['actions', 'Actions', 'private'], ['frost-health', 'AI Health', 'private'],
      ['risk-assurance', 'Security Posture', 'private'], ['boundary-watch', 'Risk Watch', 'private']],
    hearth: [['household-pulse', 'Home', 'private'], ['wealth-risk', 'Wealth & Risk', 'private'],
      ['ai-spend', 'AI Spend', 'private'], ['wellbeing-trends', 'Wellbeing Trends', 'private']],
    atlas: [['research-learning', 'Research & Learning', 'private'], ['draft-queue', 'Draft queue', 'private']],
    nexus: [['daily-brief', 'Daily Brief + Tasks', 'private']],
    echo: [['frost-health', 'AI Health', 'private']],
    forge: [['build-delivery', 'Build & Delivery', 'private']],
    keeper: [['source-coverage', 'Data, Models & Governance', 'private']],
    aureus: [['wealth-risk', 'Wealth & Risk', 'private'], ['ai-spend', 'AI Spend', 'private']],
    pulse: [['wellbeing-trends', 'Wellbeing Trends', 'private']],
    envoy: [['draft-queue', 'Draft queue', 'private']],
  };
  const definitions = Object.freeze(Object.fromEntries(Object.entries(rows).map(([role, entries]) => [
    role, Object.freeze(entries.map(([id, title, scopes, workSlug]) => Object.freeze({
      id, title, domains: Object.freeze(scopes.split(' ')), workSlug,
      destination: role === 'curator' ? 'media' : role === 'hearth' && id === 'household-pulse' ? 'heart' : '',
    }))),
  ])));
  function slug(role, id, domain) {
    const product = (Object.hasOwn(definitions, role) ? definitions[role] : [])
      .find(entry => entry.id === id && entry.domains.includes(domain));
    if (!product || product.destination) return '';
    return `openclaw-${role}-presentation-${id}`;
  }
  function find(board) {
    const role = String(board.agent_key || '').trim().toLowerCase().replace(/-life$/, '');
    const domain = board.metadata?.trust_domain;
    if (retiredWork(board)) return null;
    return (Object.hasOwn(definitions, role) ? definitions[role] : []).find(product => product.domains.includes(domain)
      && !product.destination && board.slug === slug(role, product.id, domain)) || null;
  }
  function title(board) {
    return find(board)?.title || board.title || board.slug;
  }
  function resolveLink(role, boardSlug) {
    return { role, slug: boardSlug };
  }
  const retiredRoles = Object.freeze(['governance', 'mcp', 'hub', 'scout']);
  const privateOnlyRoles = Object.freeze(Object.keys(rows));
  const externalRoles = Object.freeze(['curator', 'grid', 'hearth', 'forge', 'envoy']);
  const destinations = Object.freeze({
    'research-learning': Object.freeze({ surface: 'social', role: 'atlas', slug: 'openclaw-atlas-presentation-research-learning', label: 'Research & Learning' }),
    'ai-spend': Object.freeze({ surface: 'heart', role: 'aureus', slug: 'openclaw-aureus-presentation-ai-spend', label: 'AI Spend' }),
    'wealth-risk': Object.freeze({ surface: 'heart', role: 'aureus', slug: 'openclaw-aureus-presentation-wealth-risk', label: 'Wealth & Risk' }),
    wellbeing: Object.freeze({ surface: 'heart', role: 'pulse', slug: 'openclaw-pulse-presentation-wellbeing-trends', label: 'Wellbeing' }),
    'risk-watch': Object.freeze({ surface: 'architecture', role: 'grid', slug: 'openclaw-grid-presentation-boundary-watch', legacySlug: 'openclaw-sentinel-presentation-boundary-watch', label: 'Risk Watch' }),
    'security-posture': Object.freeze({ surface: 'architecture', role: 'grid', slug: 'openclaw-grid-presentation-risk-assurance', legacySlug: 'openclaw-sentinel-presentation-risk-assurance', label: 'Security Posture' }),
    'ai-health': Object.freeze({ surface: 'architecture', role: 'grid', slug: 'openclaw-grid-presentation-frost-health', legacySlug: 'openclaw-echo-presentation-frost-health', label: 'AI Health' }),
  });
  function destinationBoard(id, boards) {
    const destination = destinations[id];
    if (!destination || !Array.isArray(boards)) return null;
    for (const candidate of [destination.slug, destination.legacySlug].filter(Boolean)) {
      const board = boards.find(entry => entry.slug === candidate && entry.visibility === 'private' && find(entry));
      if (board) return board;
    }
    return null;
  }
  function destinationFor(role, boardSlug) {
    const key = String(role || '').replace(/-life$/, '');
    if (!boardSlug) return {
      atlas: 'research-learning', aureus: 'ai-spend', pulse: 'wellbeing',
      sentinel: 'risk-watch', echo: 'ai-health',
    }[key] || '';
    const suffix = String(boardSlug || '').replace(/^openclaw-[a-z]+-presentation-/, '');
    const aliases = {
      'atlas:research-learning': 'research-learning',
      'aureus:ai-spend': 'ai-spend', 'hearth:ai-spend': 'ai-spend',
      'aureus:wealth-risk': 'wealth-risk', 'hearth:wealth-risk': 'wealth-risk',
      'pulse:wellbeing-trends': 'wellbeing', 'hearth:wellbeing-trends': 'wellbeing',
      'sentinel:boundary-watch': 'risk-watch', 'grid:boundary-watch': 'risk-watch',
      'sentinel:risk-assurance': 'security-posture', 'grid:risk-assurance': 'security-posture',
      'echo:frost-health': 'ai-health', 'grid:frost-health': 'ai-health',
    };
    return aliases[key + ':' + suffix] || '';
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
  const api = Object.freeze({ definitions, retiredRoles, privateOnlyRoles, externalRoles, destinations, destinationBoard, destinationFor, retiredWork, retiredEngagement, publicationError, slug, find, title, resolveLink });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXBoardProducts = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
