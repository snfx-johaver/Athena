(function (root) {
  'use strict';
  const rows = {
    sentinel: [['risk-assurance', 'Risk & Assurance', 'private'], ['boundary-watch', 'Boundary Watch', 'private']],
    curator: [['media-pulse', 'Media Pulse', 'private']],
    grid: [['actions', 'Infrastructure Actions', 'private']],
    hearth: [['household-pulse', 'Home', 'private']],
    atlas: [['cto-pulse', 'CTO Pulse', 'work', 'atlas-cto-radar'], ['learning-readiness', 'Learning & readiness', 'work', 'atlas-learning-readiness']],
    nexus: [['daily-brief', 'Daily Brief + Open Loops', 'private'], ['communication', 'Communication', 'private']],
    hub: [['team-pulse', 'Team Pulse', 'work', 'hub-one-on-one-prep'], ['hub-progress', 'Hub Progress', 'work', 'hub-progress'], ['personal-goals', 'Personal goals & insights', 'work']],
    forge: [['build-delivery', 'Build & Delivery', 'private'], ['repository-status', 'Repository status', 'private']],
    keeper: [['source-coverage', 'Data, Models & Governance', 'private'], ['knowledge-browser', 'Knowledge Source Browser', 'private']],
    aureus: [['wealth-risk', 'Wealth & Risk', 'private'], ['ai-spend', 'AI Spend', 'private']],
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
  const privateOnlyRoles = Object.freeze(['sentinel', 'forge', 'keeper', 'aureus']);
  const externalRoles = Object.freeze(['curator', 'grid', 'hearth']);
  function retiredWork(board) {
    const role = String(board.agent_key || '').replace(/-life$/, '');
    if (!privateOnlyRoles.includes(role)) return false;
    const metadata = board.metadata || {};
    return metadata.trust_domain === 'work' || metadata.producer === 'scout'
      || metadata.action_runtime === 'scout' || metadata.runtime === 'scout'
      || metadata.publisher === 'frost-snfx-board-publisher' || metadata.generator === 'publish-frost-boards'
      || /^scout-(sentinel|forge|keeper|aureus)-/.test(board.slug || '')
      || ['sentinel-status', 'sentinel-boundary-watch', 'keeper-reflection-digest', 'aureus-ai-spend-work'].includes(board.slug);
  }
  const api = Object.freeze({ definitions, retiredRoles, privateOnlyRoles, externalRoles, retiredWork, slug, find, title, resolveLink });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SNFXBoardProducts = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
