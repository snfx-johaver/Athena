'use strict';

const CATALOG = Object.freeze([
  ...[
    ['frost-awareness', 'Frost Awareness', 'Evidence-backed situational briefing with source coverage and freshness.', 'Essentials', 'left'],
    ['autonomous-actions', 'Autonomous Actions', 'Latest ten meaningful, explicitly autonomous action receipts and outcomes.', 'Automation', 'right'],
    ['ai-cost-usage', 'AI Cost & Usage', 'Native usage, estimated model cost and provider/model/agent drill-down.', 'Operations', 'left'],
    ['network', 'Network', 'Read-only operational UniFi topology and controller health, separate from logical routing.', 'Operations', 'left'],
    ['audi', 'Car', 'Private, explicitly mapped vehicle telemetry with an abstract electric SUV digital twin.', 'Home', 'right'],
  ].map(([id, title, description, category, defaultRail]) => ({
    id, title, description, category, defaultRail, removable: true, defaultEnabled: false,
  })),
  {
    id: 'navigator', title: 'Navigator',
    description: 'Conversation-scoped routes, places and departure planning through native OpenClaw.',
    category: 'Essentials', defaultRail: 'right', removable: true, defaultEnabled: true,
  },
  {
    id: 'calls', title: 'Calls',
    description: 'Reviewed outbound telephone calls, live transcripts and confirmed outcomes through Frost.',
    category: 'Essentials', defaultRail: 'right', removable: true, defaultEnabled: true,
  },
  {
    id: 'unifi-cameras', title: 'Cameras',
    description: 'Live UniFi Protect cameras, single-camera switching or an all-camera grid; floats by default.',
    category: 'Home', defaultRail: 'right', removable: true, defaultEnabled: false,
  },
  {
    id: 'calendar', title: 'Calendar',
    description: 'Shared Communication agenda, columns, time grid and month. Account-backed provider configuration and Frost actions.',
    category: 'Essentials', defaultRail: 'right', removable: true, defaultEnabled: false,
  },
  {
    id: 'microsoft-todo', title: 'To Do',
    description: 'Microsoft tasks, important items and subtasks, shared with native OpenClaw AI controls.',
    category: 'Essentials', defaultRail: 'right', removable: true, defaultEnabled: false,
  },
  {
    id: 'spotify', title: 'Spotify', description: 'Browse your music library; control Spotify Connect and Sonos in one detachable player.',
    category: 'Media', defaultRail: 'right', removable: true, defaultEnabled: true,
  },
  {
    id: 'markdown-workspace',
    title: 'OpenClaw Markdown',
    description: 'Browse agent workspace Markdown, skills and memory; edit files in a floating window.',
    category: 'Development',
    defaultRail: 'right',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'camera-preview', title: 'Camera vision',
    description: 'User-controlled local camera preview. A snapshot accompanies each question; closing stops the camera.',
    category: 'Essentials', defaultRail: 'right', removable: true, defaultEnabled: false,
  },
  {
    id: 'code-project',
    title: 'Code project',
    description: 'Native Code project files, editor, preview, changes and saved output; move and resize like other Frost widgets.',
    category: 'Development',
    defaultRail: 'right',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'routing-flow',
    title: 'System routing map',
    description: 'Interactive system topology and configured AI routing architecture.',
    category: 'Operations',
    defaultRail: 'left',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'graph-explorer',
    title: 'Graph Explorer',
    description: 'Read-only private Keeper graph exploration with the shared Architecture 3D view.',
    category: 'Operations',
    defaultRail: 'left',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'request-flow',
    title: 'AI request flow',
    description: 'Simple live visualization of each request, provider and tool handoff.',
    category: 'Operations',
    defaultRail: 'left',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'curator-galaxy',
    title: 'Curator Galaxy',
    description: 'Plex movie galaxy, independently sized to one or two widget columns.',
    category: 'Media',
    defaultRail: 'right',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'theme-selector',
    title: 'Theme & visuals',
    description: 'Switch installed site themes, color modes and global visual quality.',
    category: 'Appearance',
    defaultRail: 'right',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'clock',
    title: 'Clock',
    description: 'Digital and analogue local time.',
    category: 'Essentials',
    defaultRail: 'left',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'weather',
    title: 'Weather',
    description: 'Current conditions and five-day forecast for the configured location.',
    category: 'Essentials',
    defaultRail: 'left',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'pulse',
    title: 'Stack pulse',
    description: 'Site status, agent services and measured stack vitals in one live operations view.',
    category: 'Operations',
    defaultRail: 'left',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'activity',
    title: 'Activity',
    description: 'Recent Frost actions and model activity.',
    category: 'Essentials',
    defaultRail: 'right',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'section-metrics',
    title: 'Social',
    description: 'Social publishing, scheduled posts and blog statistics.',
    category: 'Website',
    defaultRail: 'right',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'infrastructure',
    title: 'Infrastructure',
    description: 'Measured CPU, GPU, storage and uptime for the configured NAS systems.',
    category: 'Operations',
    defaultRail: 'left',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'github',
    title: 'GitHub',
    description: 'GitHub service health and repository activity when available.',
    category: 'Development',
    defaultRail: 'right',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'lights', title: 'Lights',
    description: 'Exposed areas, light groups, members and scenes with bounded deterministic controls.',
    category: 'Home', defaultRail: 'right', removable: true, defaultEnabled: false,
  },
  {
    id: 'energy', title: 'Energy',
    description: 'Explicitly mapped home, grid, solar, battery and vehicle energy flows.',
    category: 'Home', defaultRail: 'right', removable: true, defaultEnabled: false,
  },
  {
    id: 'home-assistant',
    title: 'Home',
    description: 'Compact household overview with a direct link to Home Assistant.',
    category: 'Home',
    defaultRail: 'right',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'browser-tasks',
    title: 'Browser tasks',
    description: 'Visible progress and controls for isolated browser-agent tasks.',
    category: 'Automation',
    defaultRail: 'right',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'agent-tasks',
    title: 'Agent tasks',
    description: 'Durable OpenClaw and Copilot task state, activity and failures.',
    category: 'Automation',
    defaultRail: 'right',
    removable: true,
    defaultEnabled: true,
  },
  {
    id: 'system-security',
    title: 'Home Security',
    description: 'Alarm, locks, openings and motion with explicit availability and coverage.',
    category: 'Home',
    defaultRail: 'right',
    removable: true,
    defaultEnabled: false,
  },
  ...[
    ['nexus', 'Nexus', 'Frost front door, private brief, running tasks and family Mail, Calendar, OneDrive and To Do.'],
    ['echo', 'Echo', 'Observed voice, performance, task errors, quality and cost; unavailable sources stay explicit.'],
    ['atlas', 'Atlas', 'Source-backed research, learning and personal growth; long research runs in background tasks.'],
    ['sentinel', 'Sentinel', 'Security posture and outside threats; queues suggested fixes for GRID without blocking Frost.'],
    ['forge', 'Forge', 'Repository and service diagnostics, patches and validated engineering changes.'],
    ['keeper', 'Keeper', 'Memory and knowledge provenance: live source, then Keeper fact, then recall.'],
    ['curator', 'Curator', 'Home media, requests, library health, music and playback evidence.'],
    ['grid', 'Grid', 'Measured infrastructure, network, GPU and service operations, including SENTINEL fixes.'],
    ['hearth', 'Hearth', 'Household state, routines and family coordination. Open Home for live readings.'],
    ['aureus', 'Aureus', 'Private wealth, risk and AI spend evidence; no invented holdings or automatic transactions.'],
    ['pulse', 'Pulse', 'Read-only wellbeing signals, sustainable plans and safety escalation.'],
    ['envoy', 'Envoy', 'Private drafts, relationships, follow-ups and public-source engagement evidence.'],
  ].map(([agentKey, title, description]) => ({
    id: `agent-${agentKey}`, agentKey, title, description,
    imageUrl: agentKey === 'echo' ? '/images/frost/frost-logo.png' : `/images/agents/${agentKey}.png`,
    category: 'Agents', defaultRail: 'right', removable: true,
    defaultEnabled: true,
  })),
]);

const BY_ID = new Map(CATALOG.map((item) => [item.id, item]));
const DEFAULT_ENABLED = Object.freeze(CATALOG.filter((item) => item.defaultEnabled).map((item) => item.id));
const WIDGET_CATALOG_VERSION = 1;
const LEGACY_WIDGET_IDS = Object.freeze({
  site: 'pulse',
  service: 'pulse',
  'agent-nexus-life': 'agent-nexus',
  'agent-sentinel-life': 'agent-sentinel',
  'agent-forge-life': 'agent-forge',
  'agent-keeper-life': 'agent-keeper',
});

function normalizeEnabled(value) {
  if (!Array.isArray(value)) return [...DEFAULT_ENABLED];
  const migrateCanonicalRoster = value.some(id => String(id || '').trim().startsWith('agent-')
    && Object.prototype.hasOwnProperty.call(LEGACY_WIDGET_IDS, String(id || '').trim()));
  const seen = new Set();
  const enabled = [];
  for (const raw of value) {
    const original = String(raw || '').trim();
    const id = LEGACY_WIDGET_IDS[original] || original;
    if (!BY_ID.has(id) || seen.has(id)) continue;
    seen.add(id);
    enabled.push(id);
  }
  if (migrateCanonicalRoster) {
    for (const id of ['agent-aureus', 'agent-pulse', 'agent-envoy']) {
      if (!seen.has(id)) enabled.push(id);
    }
  }
  return enabled;
}

function normalizeEnabledForCatalog(value, version) {
  const enabled = normalizeEnabled(value);
  const savedVersion = Number.isSafeInteger(version) && version >= 0 ? version : 0;
  if (savedVersion < WIDGET_CATALOG_VERSION && !enabled.includes('graph-explorer')) {
    enabled.push('graph-explorer');
  }
  return enabled;
}

function publicCatalog(enabledValue, displayText = value => value) {
  const enabled = new Set(normalizeEnabled(enabledValue));
  return CATALOG.map(({ defaultEnabled, ...item }) => ({
    ...item,
    title: displayText(item.title),
    description: displayText(item.description),
    enabled: enabled.has(item.id),
  }));
}

function normalizeHttpUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
    const normalized = url.toString();
    return normalized.length <= 500 ? normalized : '';
  } catch {
    return '';
  }
}

module.exports = {
  CATALOG,
  DEFAULT_ENABLED,
  WIDGET_CATALOG_VERSION,
  normalizeHttpUrl,
  normalizeEnabled,
  normalizeEnabledForCatalog,
  publicCatalog,
};
