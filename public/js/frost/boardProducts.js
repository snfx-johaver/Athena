(function (root) {
  'use strict';
  const rows = {
    sentinel: [['risk-assurance', 'Risk & Assurance', 'private work', 'sentinel-status'], ['boundary-watch', 'Boundary Watch', 'private work', 'sentinel-boundary-watch']],
    curator: [['media-pulse', 'Media Pulse', 'private']],
    grid: [['actions', 'Infrastructure Actions', 'private']],
    hearth: [['household-pulse', 'Home', 'private']],
    atlas: [['cto-pulse', 'CTO Pulse', 'work', 'atlas-cto-radar'], ['learning-readiness', 'Learning & readiness', 'work', 'atlas-learning-readiness']],
    nexus: [['daily-brief', 'Daily Brief + Open Loops', 'private work', 'nexus-daily-brief'], ['communication', 'Communication', 'private']],
    hub: [['team-pulse', 'Team Pulse', 'work', 'hub-one-on-one-prep'], ['hub-progress', 'Hub Progress', 'work', 'hub-progress'], ['personal-goals', 'Personal goals & insights', 'work']],
    forge: [['build-delivery', 'Build & Delivery', 'private'], ['repository-status', 'Repository status', 'private work']],
    keeper: [['source-coverage', 'Data, Models & Governance', 'private work'], ['knowledge-browser', 'Knowledge Source Browser', 'private work', 'keeper-reflection-digest']],
    aureus: [['wealth-risk', 'Wealth & Risk', 'private'], ['ai-spend', 'AI Spend', 'private work', 'aureus-ai-spend-work']],
    pulse: [['wellbeing-trends', 'Wellbeing Trends', 'private'], ['quiet-weekly-review', 'Quiet weekly review', 'private']],
    envoy: [['draft-queue', 'Draft queue', 'private work'], ['social-engagement', 'Social Engagement', 'private work', 'envoy-social-engagement']],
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
    return domain === 'private' ? `openclaw-${role}-presentation-${id}`
      : product.workSlug || `scout-${role}-${id}`;
  }
  function find(board) {
    const role = String(board.agent_key || '').replace(/-life$/, '');
    const domain = board.metadata?.trust_domain;
    return (Object.hasOwn(definitions, role) ? definitions[role] : []).find(product => product.domains.includes(domain)
      && !product.destination && (board.slug === slug(role, product.id, domain)
        || domain === 'work' && role === 'hub' && product.id === 'team-pulse' && board.slug === 'hub-team-pulse')) || null;
  }
  function title(board) {
    return find(board)?.title || board.title || board.slug;
  }
  function resolveLink(role, boardSlug) {
    return ['openclaw-hearth-presentation-communication', 'openclaw-hearth-channels'].includes(boardSlug)
      ? { role: 'nexus', slug: slug('nexus', 'communication', 'private') }
      : { role, slug: boardSlug };
  }
  const retiredRoles = Object.freeze(['governance', 'mcp']);
  const api = Object.freeze({ definitions, retiredRoles, slug, find, title, resolveLink });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXBoardProducts = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
