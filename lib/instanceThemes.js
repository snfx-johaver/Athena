'use strict';

const THEMES = [
  {
    id: 'frost',
    name: 'Frost',
    description: 'The existing arctic Frost design and interaction model.',
    colors: {
      dark: {
        accent: '#6c63ff',
        accent2: '#00d4aa',
        accent3: '#ff6b9d',
        bg: '#0a0a12',
        bg2: '#12121c',
        bg3: '#1a1a28',
        text: '#e8e6e3',
        muted: '#666666',
        border: 'rgba(108, 99, 255, 0.15)',
      },
      light: {
        accent: '#5147d9',
        accent2: '#007f6d',
        accent3: '#c43f74',
        bg: '#e7ebf2',
        bg2: '#f4f6fa',
        bg3: '#dde3ec',
        text: '#172033',
        muted: '#566176',
        border: 'rgba(33, 46, 72, 0.22)',
      },
    },
    icons: { site: 'fox', center: 'snowflake' },
    assets: {
      model: { kind: 'gltf', path: '/models/fox.glb', fallback: '/models/fox.glb' },
      texture: { path: '/videos/fow.webm', fallback: null },
    },
    effects: ['helix', 'snow', 'bubbles'],
    animationDefaults: ['snowflakes', 'bubbles', null, null],
    capabilities: {
      sharedComponents: true,
      sharedModelLoader: true,
      desktop: true,
      mobile: true,
      lightMode: true,
      darkMode: true,
      animationSlots: 4,
    },
  },
  {
    id: 'space',
    name: 'Space',
    description: 'An orbital command centre with electric-blue holographic light.',
    colors: {
      dark: {
        accent: '#45b8ff',
        accent2: '#55e7ff',
        accent3: '#83aaff',
        bg: '#050b16',
        bg2: '#0a1628',
        bg3: '#10243b',
        text: '#eaf6ff',
        muted: '#91aabe',
        border: 'rgba(69, 184, 255, 0.25)',
      },
      light: {
        accent: '#126da0',
        accent2: '#007c91',
        accent3: '#375fa8',
        bg: '#e5f0f8',
        bg2: '#f3f8fc',
        bg3: '#d6e7f2',
        text: '#142a3c',
        muted: '#4b6275',
        border: 'rgba(18, 109, 160, 0.24)',
      },
    },
    icons: { site: 'star', center: 'stellar-core' },
    assets: {
      model: { kind: 'gltf', path: '/models/robot2.glb', fallback: '/models/fox.glb' },
      texture: { path: '/images/theme-space-matcap.png', fallback: null },
    },
    effects: ['stars', 'space-particles', 'holographic-panels', 'projection-rings', 'data-light-trails'],
    animationDefaults: ['stars', 'space-particles', null, null],
    capabilities: {
      sharedComponents: true,
      sharedModelLoader: true,
      desktop: true,
      mobile: true,
      lightMode: true,
      darkMode: true,
      animationSlots: 4,
    },
  },
  {
    id: 'gaia',
    name: 'GAIA Nature',
    description: 'An emerald holographic tree with translucent facets, luminous nodes and orbital roots.',
    colors: {
      dark: {
        accent: '#78d99a',
        accent2: '#c3f05a',
        accent3: '#61e2c3',
        bg: '#061713',
        bg2: '#0b211b',
        bg3: '#143127',
        text: '#e9f5e8',
        muted: '#91aa96',
        border: 'rgba(120, 217, 154, 0.24)',
      },
      light: {
        accent: '#2b8551',
        accent2: '#718f25',
        accent3: '#167e70',
        bg: '#e7f1e8',
        bg2: '#f5faf4',
        bg3: '#d7e9da',
        text: '#183426',
        muted: '#536f5b',
        border: 'rgba(43, 133, 81, 0.24)',
      },
    },
    icons: { site: 'leaf', center: 'seed' },
    assets: {
      model: { kind: 'procedural', path: 'procedural-tree', fallback: '/models/fox.glb' },
      texture: { path: '/images/theme-gaia-matcap.png', fallback: null },
    },
    effects: ['broad-luminous-canopy', 'triangulated-facets', 'white-vertex-nodes', 'glowing-base-rings'],
    animationDefaults: ['jellyfish', 'bubbles', null, null],
    capabilities: {
      sharedComponents: true,
      sharedModelLoader: true,
      desktop: true,
      mobile: true,
      lightMode: true,
      darkMode: true,
      animationSlots: 4,
    },
  },
  {
    id: 'technology',
    name: 'Technology',
    description: 'A dark digital intelligence interface with code rain and circuit glow.',
    colors: {
      dark: {
        accent: '#58c8ff',
        accent2: '#55e4c2',
        accent3: '#a88cff',
        bg: '#080d14',
        bg2: '#101923',
        bg3: '#172634',
        text: '#e6f1f8',
        muted: '#7890a3',
        border: 'rgba(88, 200, 255, 0.2)',
      },
      light: {
        accent: '#126f9c',
        accent2: '#087b68',
        accent3: '#6744a8',
        bg: '#e8f0f4',
        bg2: '#f5f9fb',
        bg3: '#dce8ee',
        text: '#172a35',
        muted: '#526a77',
        border: 'rgba(18, 111, 156, 0.22)',
      },
    },
    icons: { site: 'cpu', center: 'digital-brain' },
    assets: {
      model: { kind: 'gltf', path: '/models/scifi_drone2.glb', fallback: '/models/fox.glb' },
      texture: { path: '/images/theme-technology-matcap.png', fallback: null },
    },
    effects: ['code-rain', 'digital-particles', 'circuit-grid', 'data-flow'],
    animationDefaults: ['code-rain', 'digital-particles', null, null],
    capabilities: {
      sharedComponents: true,
      sharedModelLoader: true,
      desktop: true,
      mobile: true,
      lightMode: true,
      darkMode: true,
      animationSlots: 4,
    },
  },
];

const THEME_BY_ID = new Map(THEMES.map((theme) => [theme.id, theme]));

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function getTheme(themeId) {
  return clone(THEME_BY_ID.get(String(themeId || '').toLowerCase()) || THEME_BY_ID.get('frost'));
}

function listThemes() {
  return clone(THEMES);
}

module.exports = { THEMES: listThemes(), getTheme, listThemes };
