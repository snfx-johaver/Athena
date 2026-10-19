'use strict';

const PROFILES = Object.freeze({
  'conversation-basic': {
    id: 'conversation-basic',
    name: 'Conversation',
    description: 'Model conversation without external capabilities.',
    tools: [],
    sensitivity: 'private',
  },
  'web-research': {
    id: 'web-research',
    name: 'Web research',
    description: 'Bounded search through the configured SearXNG/MCP search capability.',
    tools: ['search'],
    sensitivity: 'private',
  },
  'home-read': {
    id: 'home-read',
    name: 'Home read-only',
    description: 'Read Home Assistant entities and state without changing devices.',
    tools: ['homeassistant'],
    readOnly: true,
    sensitivity: 'private-home',
  },
  'home-control': {
    id: 'home-control',
    name: 'Home control',
    description: 'Explicitly authorized Home Assistant state changes.',
    tools: ['homeassistant'],
    approvalRequired: true,
    sensitivity: 'private-home',
  },
  'media-read': {
    id: 'media-read',
    name: 'Media read-only',
    description: 'Plex, Seerr, Radarr, Sonarr and media status. Requests still enter through Seerr.',
    tools: ['media'],
    readOnly: true,
    sensitivity: 'private-home',
  },
  'infrastructure-read': {
    id: 'infrastructure-read',
    name: 'Infrastructure read-only',
    description: 'Bounded infrastructure and service status.',
    tools: ['postgres', 'ollama'],
    readOnly: true,
    sensitivity: 'private-home',
  },
  'network-read': {
    id: 'network-read',
    name: 'Network read-only',
    description: 'Read-only UniFi Network status.',
    tools: ['network'],
    readOnly: true,
    sensitivity: 'private-home',
  },
  'protect-read': {
    id: 'protect-read',
    name: 'Protect read-only',
    description: 'Read-only UniFi Protect status.',
    tools: ['protect'],
    readOnly: true,
    sensitivity: 'private-home',
  },
  communications: {
    id: 'communications',
    name: 'Communications',
    description: 'Signal and WhatsApp actions with explicit approval.',
    tools: ['signal', 'whatsapp'],
    approvalRequired: true,
    sensitivity: 'private',
  },
  'communications-read': {
    id: 'communications-read',
    name: 'Communications status',
    description: 'Read-only Signal and WhatsApp connector readiness and status.',
    tools: ['signal', 'whatsapp'],
    readOnly: true,
    sensitivity: 'private',
  },
  'whatsapp-message-read': {
    id: 'whatsapp-message-read',
    name: 'WhatsApp messages',
    description: 'Read and summarize existing WhatsApp chats and messages without sending or modifying them.',
    tools: ['whatsapp'],
    readOnly: true,
    sensitivity: 'private',
  },
  coding: {
    id: 'coding',
    name: 'Coding',
    description: 'Repository-scoped GitHub and Copilot work.',
    tools: ['github'],
    sensitivity: 'work',
  },
  'browser-automation': {
    id: 'browser-automation',
    name: 'Browser automation',
    description: 'Isolated browser-worker tasks with approval gates.',
    tools: ['browser'],
    approvalRequired: true,
    sensitivity: 'private',
  },
  'admin-sensitive': {
    id: 'admin-sensitive',
    name: 'Administrative',
    description: 'Sensitive administrative operations. Never granted implicitly.',
    tools: [],
    approvalRequired: true,
    sensitivity: 'restricted',
  },
});

const DIRECT_DEFAULTS = Object.freeze(['conversation-basic']);
const DIRECT_TOOL_DEFAULTS = Object.freeze([
  'web-research',
  'home-read',
  'media-read',
  'infrastructure-read',
  'network-read',
  'protect-read',
]);
const DIRECT_TOOL_SELECTABLE = Object.freeze([
  ...DIRECT_TOOL_DEFAULTS,
  'home-control',
  'communications-read',
  'whatsapp-message-read',
]);
const OPENCLAW_DEFAULTS = Object.freeze(['conversation-basic', 'web-research']);
const COPILOT_DEFAULTS = Object.freeze(['conversation-basic', 'web-research', 'coding']);

function publicProfiles() {
  return Object.values(PROFILES).map((profile) => ({
    id: profile.id,
    name: profile.name,
    description: profile.description,
    readOnly: profile.readOnly === true,
    approvalRequired: profile.approvalRequired === true,
    sensitivity: profile.sensitivity,
  }));
}

function normalizeProfileIds(value, allowed = Object.keys(PROFILES)) {
  const requested = Array.isArray(value) ? value : [];
  const allow = new Set(allowed);
  return [...new Set(requested.map((id) => String(id || '').trim()).filter((id) => allow.has(id)))];
}

function toolNamespace(name) {
  return String(name || '').toLowerCase().split('__')[0].replace(/[^a-z0-9-]/g, '');
}

function isConnectorTelemetryTool(name) {
  const value = String(name || '').toLowerCase();
  const namespace = toolNamespace(value);
  if (namespace !== 'signal' && namespace !== 'whatsapp') return false;
  const operation = value.split('__').slice(1).join('__');
  return /(?:^|_)(?:connection|health|info|readiness|ready|status|version)(?:_|$)/.test(operation);
}

const WHATSAPP_MESSAGE_READ_TOOLS = new Set([
  'whatsapp__list_chats',
  'whatsapp__list_messages',
  'whatsapp__search_messages',
  'whatsapp__search_contacts',
  'whatsapp__get_tool_info',
]);

function filterMcpCatalogue(catalogue, profileIds) {
  const profiles = normalizeProfileIds(profileIds, DIRECT_TOOL_SELECTABLE);
  const grants = new Set(profiles.flatMap((id) => PROFILES[id].tools));
  const connectorTelemetryOnly = profiles.includes('communications-read')
    && !profiles.includes('communications');
  const whatsappMessages = profiles.includes('whatsapp-message-read');
  const tools = [];
  const routes = {};
  for (const tool of catalogue.tools || []) {
    const namespace = toolNamespace(tool.name);
    const capability = namespace === 'searxng' || namespace === 'search' ? 'search'
      : namespace === 'homeassistant' ? 'homeassistant'
        : namespace;
    if (!grants.has(capability)) continue;
    if ((capability === 'signal' || capability === 'whatsapp')
        && connectorTelemetryOnly
        && !isConnectorTelemetryTool(tool.name)
        && !(whatsappMessages && WHATSAPP_MESSAGE_READ_TOOLS.has(tool.name))) continue;
    if (capability === 'whatsapp' && whatsappMessages
        && !WHATSAPP_MESSAGE_READ_TOOLS.has(tool.name)
        && !(connectorTelemetryOnly && isConnectorTelemetryTool(tool.name))) continue;
    // Dedicated owners must not regain a duplicate aggregate-hub path.
    if (capability === 'homeassistant') continue;
    if (capability === 'network' || capability === 'protect') continue;
    tools.push(tool);
    if (catalogue.routes && catalogue.routes[tool.name]) routes[tool.name] = catalogue.routes[tool.name];
  }
  return {
    ...catalogue,
    ok: catalogue.ok && tools.length > 0,
    tools,
    routes,
    grantedProfiles: profiles,
  };
}

module.exports = {
  WHATSAPP_MESSAGE_READ_TOOLS,
  PROFILES,
  DIRECT_DEFAULTS,
  DIRECT_TOOL_DEFAULTS,
  DIRECT_TOOL_SELECTABLE,
  OPENCLAW_DEFAULTS,
  COPILOT_DEFAULTS,
  filterMcpCatalogue,
  isConnectorTelemetryTool,
  normalizeProfileIds,
  publicProfiles,
};
