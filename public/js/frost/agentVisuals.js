import { assistantText } from './identity.js?v=4';

const AGENT_VISUALS = Object.freeze({
  main: { image: 'frost.png', get label() { return assistantText('Frost'); } },
  fast: { image: 'frost.png', get label() { return assistantText('Frost Fast'); } },
  nexus: { image: 'nexus.png', label: 'Nexus' },
  hub: { image: 'hub.png', label: 'Hub' },
  atlas: { image: 'atlas.png', label: 'Atlas' },
  sentinel: { image: 'sentinel.png', label: 'Sentinel' },
  forge: { image: 'forge.png', label: 'Forge' },
  keeper: { image: 'keeper.png', label: 'Keeper' },
  curator: { image: 'curator.png', label: 'Curator' },
  grid: { image: 'grid.png', label: 'Grid' },
  hearth: { image: 'hearth.png', label: 'Hearth' },
  aureus: { image: 'aureus.png', label: 'Aureus' },
  pulse: { image: 'pulse.png', label: 'Pulse' },
  envoy: { image: 'envoy.png', label: 'Envoy' },
});

const AGENT_ALIASES = Object.freeze({
  heart: 'hearth',
  'nexus-life': 'nexus',
  'sentinel-life': 'sentinel',
  'forge-life': 'forge',
  'keeper-life': 'keeper',
});

export function agentVisual(agentId, fallbackLabel) {
  const rawId = String(agentId || 'main').trim().toLowerCase();
  const id = AGENT_ALIASES[rawId] || rawId;
  const visual = AGENT_VISUALS[id] || AGENT_VISUALS.main;
  return Object.freeze({
    id,
    imageUrl: `/images/agents/${visual.image}`,
    label: String(fallbackLabel || visual.label),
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
