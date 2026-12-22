'use strict';

const communication = require('../public/js/communication/config');

const DEFINITIONS = Object.freeze([
  {
    id: 'tubeqr', name: 'TinyTubeQR', version: '1',
    description: 'Video downloads, QR codes, short links and Imgflip memes. No assistant widgets.',
    capabilities: ['video-download', 'qr-code', 'meme-generator'], dependencies: ['yt-dlp', 'ffmpeg', 'ffprobe'],
    configuration: 'tubeqr', prerequisites: ['Video tooling for downloads; Imgflip API key for memes; QR codes need no external credentials.'],
    persistentState: ['downloads'], operatorRequired: false,
    siteTemplates: ['tubeqr'], widgets: [],
  },
  {
    id: 'social', name: 'Social', version: '1',
    description: 'Accounts, publishing, scheduled posts and a feed reader. Includes the Social widget.',
    capabilities: ['social-publishing', 'social-reader'], dependencies: ['postgres', 'redis'],
    configuration: 'social', prerequisites: ['Publishing requires provider OAuth credentials and connected accounts.'],
    persistentState: ['social posts', 'accounts', 'publish logs', 'reader feeds and stories'], operatorRequired: false,
    siteTemplates: ['social'], widgets: ['section-metrics'],
  },
  {
    id: 'media', name: 'Media', version: '1',
    description: 'Movies, downloads, subtitles, processing and Kometa. Widgets: Curator Galaxy and Curator.',
    capabilities: ['media-providers', 'media-monitoring', 'media-processing', 'kometa'],
    dependencies: ['selected media providers', 'operator for processing', 'processor image for processing'],
    configuration: 'media', prerequisites: ['Select and configure providers; processing requires the operator.'],
    persistentState: ['media history', 'processing receipts', 'Kometa configuration'], operatorRequired: 'processing',
    siteTemplates: ['kometa'], widgets: ['curator-galaxy', 'agent-curator'],
  },
  {
    id: 'communication', name: 'Communication', version: '1',
    description: 'Personal boards, Calendar, Contacts, To Do, Calls, Messaging and Email. Shared account connections and linked widgets.',
    capabilities: ['personal-boards', 'calendar', 'contacts', 'todo', 'calls', 'messaging', 'mail'],
    dependencies: ['selected personal provider accounts', 'OpenClaw for Frost actions and widget interaction'],
    configuration: 'communication',
    prerequisites: ['Connect personal accounts in Communication; configure native channels and telephony separately.'],
    persistentState: ['account connections', 'personal boards', 'provider preferences', 'call and message history'],
    operatorRequired: false,
    siteTemplates: communication.templates, widgets: ['calendar', 'microsoft-todo', 'calls'],
  },
  {
    id: 'architecture', name: 'Architecture', version: '1',
    description: 'Topology and host monitoring. Widgets: System routing map, Graph Explorer and Infrastructure.',
    capabilities: ['architecture-presentation'], dependencies: ['configured infrastructure sources'],
    configuration: 'architecture', prerequisites: ['Configure the sources to observe.'],
    persistentState: ['architecture configuration'], operatorRequired: false,
    siteTemplates: ['architecture'], widgets: ['routing-flow', 'graph-explorer', 'infrastructure'],
  },
  {
    id: 'home-automation', name: 'Home Automation', version: '1', defaultEnabled: true,
    description: 'Home, Lights, Energy, Car, Home Security and Cameras. Frost keeps its independent OpenClaw Home Assistant access.',
    capabilities: ['home-telemetry', 'light-controls', 'energy-telemetry', 'vehicle-telemetry', 'home-security', 'camera-viewing'],
    dependencies: ['Home Assistant Companion or retained legacy mappings', 'UniFi Protect for Cameras'],
    configuration: 'home-automation', prerequisites: ['Pair Companion and select exposed capabilities in Home Assistant; Cameras uses the shared native UniFi connection.'],
    persistentState: ['household and vehicle mappings', 'connection settings', 'widget layouts'], operatorRequired: false,
    siteTemplates: ['heart'], widgets: ['audi', 'home-assistant', 'lights', 'energy', 'unifi-cameras', 'system-security'],
  },
].map(definition => Object.freeze(definition)));

const IDS = new Set(DEFINITIONS.map(definition => definition.id));

function normalizeSelection(value) {
  if (!value || value.version !== 1 || !value.modules || typeof value.modules !== 'object'
      || Array.isArray(value.modules)) throw new TypeError('Expected module selection {version:1, modules:{...}}');
  if (Object.keys(value).some(key => !['version', 'modules'].includes(key))) {
    throw new TypeError('Unknown module selection field');
  }
  for (const id of Object.keys(value.modules)) {
    if (!IDS.has(id)) throw new TypeError(`Unknown product module: ${id}`);
  }
  const modules = {};
  for (const { id, defaultEnabled = false } of DEFINITIONS) {
    const state = Object.hasOwn(value.modules, id) ? value.modules[id] : { installed: defaultEnabled, enabled: defaultEnabled };
    if (!state || Array.isArray(state) || typeof state.installed !== 'boolean' || typeof state.enabled !== 'boolean'
        || (state.enabled && !state.installed)) throw new TypeError(`Invalid installation state for ${id}`);
    if (Object.keys(state).some(key => !['installed', 'enabled'].includes(key))) {
      throw new TypeError(`Unknown installation field for ${id}`);
    }
    modules[id] = { installed: state.installed, enabled: state.enabled };
  }
  return { version: 1, modules };
}

function migrateSelection({ settings = {}, content = {}, social = {}, fresh = false } = {}) {
  const selection = normalizeSelection({ version: 1, modules: {} });
  if (fresh) return selection;
  const integrations = settings.integrations || {};
  const sections = Array.isArray(content.sections) ? content.sections : [];
  const activeTemplate = template => sections.some(section =>
    section.enabled !== false && section.visible !== false && (section.template === template || section.id === template));
  const configured = keys => keys.some(key => typeof integrations[key] === 'string' && integrations[key].trim());
  const active = {
    tubeqr: activeTemplate('tubeqr'),
    social: activeTemplate('social') || Boolean(social.linkedin?.clientId || social.instagram?.clientId),
    media: activeTemplate('kometa') || configured(['plexUrl', 'radarrUrl', 'sonarrUrl', 'sabnzbdUrl', 'mediaWorkerUrl', 'kometaUrl']),
    architecture: activeTemplate('architecture'),
    communication: communication.templates.some(activeTemplate)
      || (settings.frostWidgets?.enabled || []).some(id => ['calendar', 'microsoft-todo', 'calls', 'agent-nexus'].includes(id)),
  };
  for (const [id, enabled] of Object.entries(active)) selection.modules[id] = { installed: enabled, enabled };
  return selection;
}

async function seedModuleSelection(repository, value, actor = null) {
  return normalizeSelection(await repository.setIfAbsent('modules', 'selection', normalizeSelection(value), actor));
}

module.exports = { DEFINITIONS, normalizeSelection, migrateSelection, seedModuleSelection };
