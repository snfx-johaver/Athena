import { assistantText } from './identity.js?v=4';

const AGENT_VISUALS = Object.freeze({
  main: { image: 'frost.png', get label() { return assistantText('Frost'); } },
  fast: { image: 'frost.png', get label() { return assistantText('Frost Fast'); } },
  nexus: { image: 'nexus.png', label: 'Nexus' },
  hub: { image: 'hub.png', label: 'Hub' },
  atlas: { image: 'atlas.png', label: 'Atlas' },
  forge: { image: 'forge.png', label: 'Forge' },
  keeper: { image: 'keeper.png', label: 'Keeper' },
  grid: { image: 'grid.png', label: 'Grid' },
  hearth: { image: 'hearth.png', label: 'Hearth' },
});

const AGENT_ALIASES = Object.freeze({
  heart: 'hearth',
  'nexus-life': 'nexus',
  'sentinel-life': 'grid',
  'forge-life': 'forge',
  'keeper-life': 'keeper',
  sentinel: 'grid',
  echo: 'grid',
  curator: 'hearth',
  aureus: 'hearth',
  pulse: 'hearth',
  envoy: 'atlas',
  'frost-voice': 'main',
  'frost-mind': 'main',
});

export function agentVisual(agentId, fallbackLabel) {
  const rawId = String(agentId || 'main').trim().toLowerCase();
  const id = AGENT_ALIASES[rawId] || rawId;
  const visual = AGENT_VISUALS[id] || AGENT_VISUALS.main;
  return Object.freeze({
    id,
    imageUrl: `/images/agents/${visual.image}`,
    label: String(AGENT_ALIASES[rawId] ? visual.label : fallbackLabel || visual.label),
  });
}

export function createAgentAvatar(doc, agentId, fallbackLabel, className) {
  const visual = agentVisual(agentId, fallbackLabel);
  const image = doc.createElement('img');
  image.className = className || 'frost-agent-avatar';
  image.src = visual.imageUrl;
  image.alt = '';
  image.setAttribute('aria-hidden', 'true');
  image.loading = 'lazy';
  image.decoding = 'async';
  return image;
}
