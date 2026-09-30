'use strict';

const LAYERS = [
  ['clients', 'USER SURFACES', 'Browsers, administration and work-side interaction'],
  ['ingress', 'NETWORK & INGRESS', 'Network control, TLS entry and camera infrastructure'],
  ['applications', 'APPLICATIONS', 'User-facing applications and SNFX modules'],
  ['execution', 'AGENTS & WORKERS', 'Execution ownership and isolated workers'],
  ['inference', 'MODEL, SEARCH & VOICE SERVICES', 'Inference and speech backends'],
  ['transport', 'TOOL TRANSPORT', 'Shared catalogues and protocol bridges'],
  ['tools', 'MCP UPSTREAMS', 'Namespaced adapters; consumer policy still applies'],
  ['media', 'MEDIA SERVICES', 'Requests, libraries, acquisition and curation'],
  ['automation', 'AUTOMATION & MESSAGING', 'Home control and messaging integrations'],
  ['data', 'PERSISTENCE', 'Durable data, ephemeral queues and mounted files'],
  ['observability', 'OBSERVABILITY & PROBES', 'Measurements, collection and operational helpers'],
  ['hosts', 'PHYSICAL INFRASTRUCTURE', 'Compute and storage boundaries'],
];

// Container identities are a component catalogue, never a captured health verdict.
const COMPONENTS = [
  ['frost', 'Browser / Frost', 'clients', null, 'Chat, voice, browser tasks and owner-scoped conversation history.', 'snfx-public-site'],
  ['admin', 'SNFX Admin', 'clients', null, 'Authenticated configuration, content and operations.', 'admin-myspace'],
  ['boards', 'Command Centre', 'clients', null, 'Durable task views, runtime activity and separate work / life boards.', 'frost-command-center'],
  ['unifi', 'UniFi Network', 'ingress', null, 'Network control; readiness evidence is indirect through its MCP adapter.', 'unifi-gateway'],
  ['protect', 'UniFi Protect', 'ingress', null, 'Camera integration; adapter readiness is not camera-by-camera health.'],
  ['reverse-proxy', 'DSM reverse proxy', 'ingress', null, 'HTTPS entry to SNFX. No direct DSM service-health probe.', 'reverse-proxy'],
  ['direct', 'SNFX Node application', 'applications', 'snfx-online', 'Public site, APIs, Frost, task dispatch, configuration and administration.', 'snfx-online'],
  ['webui', 'Open WebUI', 'applications', 'openwebui', 'Independent model frontend with mcpo tools.', 'open-webui'],
  ['portainer', 'Portainer', 'applications', 'portainer', 'Container administration; not used to grant SNFX access to the Docker socket.'],
  ['kometa-web', 'Kometa web', 'applications', 'kometa-web', 'Kometa web-facing service.'],
  ['blog', 'Blog & site content', 'applications', null, 'Published content and permission-aware site knowledge retrieval.', 'direct-runtime-path'],
  ['social', 'Social Scheduler', 'applications', null, 'Owner-scoped content scheduling and platform integrations.', 'direct-runtime-path'],
  ['tubeqr', 'TubeQR', 'applications', null, 'SNFX application routes for TubeQR.', 'direct-runtime-path'],
  ['shortlinks', 'Short links', 'applications', null, 'Validated short-link redirects, separate from API routing.', 'direct-runtime-path'],
  ['talk', 'OpenClaw Talk', 'applications', null, 'Authenticated WS /api/ai/openclaw/realtime. Interruptible half-duplex Whisper / Gateway / XTTS relay.', 'snfx-online'],
  ['gateway', 'OpenClaw Gateway', 'execution', 'openclaw', 'Paired agent protocol, runtime-owned tools, durable task execution and Talk.', 'openclaw-agent-runtime'],
  ['hermes-api', 'Hermes', 'execution', 'hermes', 'Authenticated OpenAI-compatible agent backend.', 'hermes'],
  ['worker', 'Browser worker', 'execution', 'snfx-browser-worker', 'Private isolated browser execution, approval and takeover.'],
  ['kometa-runner', 'Kometa runner', 'execution', 'snfx-kometa-runner', 'Isolated runner consumes fixed job records from the shared queue directory.'],
  ['acp-gateway', 'ACP gateway', 'execution', 'acp-gateway', 'ACP service boundary.'],
  ['acp-curator', 'ACP curator', 'execution', 'acp-curator', 'ACP curation service.'],
  ['scout', 'Scout / Copilot', 'execution', null, 'Independent work-board producer; Agent Fabric task transport is standby.', 'copilot-work-runtime'],
  ['ollama', 'Ollama', 'inference', 'ollama', 'Local model server and model inventory.', 'ollama', 'ollama'],
  ['whisper', 'Whisper', 'inference', 'voice-snfx-whisper', 'Local batch and streaming transcription.', 'whisper', 'whisper'],
  ['xtts', 'XTTS', 'inference', 'voice-coqui-xtts', 'Local speech synthesis; SNFX serializes synthesis requests.', 'xtts', 'xtts'],
  ['kokoro', 'Kokoro', 'inference', 'voice-kokoro-tts', 'Local speech fallback; no verified HTTP health route.', 'kokoro'],
  ['xtts-adapter', 'XTTS adapter', 'inference', 'voice-coqui-xtts-adapter', 'Voice protocol adapter for external consumers.'],
  ['search', 'SearXNG', 'inference', 'searXNG', 'Bounded, opt-in web search and search-tool backend.', null, 'searxng'],
  ['openai-api', 'OpenAI', 'inference', null, 'Metered cloud model service; never health-probed with a paid generation.', 'cloud-inference'],
  ['anthropic-api', 'Anthropic', 'inference', null, 'Metered cloud model service; no website MCP loop.', 'cloud-inference'],
  ['hub', 'MCP hub', 'transport', 'mcp-hub', 'Shared namespaced registry; grants remain consumer-specific.', 'mcp-hub', 'mcpHub'],
  ['mcpo', 'mcpo', 'transport', 'mcpo', 'MCP-to-OpenAPI bridge for Open WebUI.', 'mcpo'],
  ...['searxng', 'postgres', 'ollama', 'homeassistant', 'media', 'signal', 'whatsapp', 'network', 'protect']
    .map(name => [name + '-tool', name + ' tools', 'tools', 'mcp-proxy-' + name,
      'Namespaced ' + name + ' MCP adapter. Readiness and tool counts come from the hub.', null, null, name]),
  ['plex', 'Plex', 'media', 'Plex-Media-Server', 'Media library and playback service.'],
  ['kometa', 'Kometa', 'media', 'kometa', 'Library metadata and collection processing.'],
  ['seerr', 'Seerr', 'media', 'Seerr', 'Media requests and acquisition integration.'],
  ['sonarr', 'Sonarr', 'media', null, 'Configured series acquisition service; host placement is not measured.'],
  ['radarr', 'Radarr', 'media', null, 'Configured movie acquisition service; host placement is not measured.'],
  ['prowlarr', 'Prowlarr', 'media', null, 'Indexer integration; no dedicated probe is configured here.'],
  ['bazarr', 'Bazarr', 'media', null, 'Subtitle integration; no dedicated probe is configured here.'],
  ['profilarr', 'Profilarr', 'media', null, 'Media profile integration; no dedicated probe is configured here.'],
  ['sabnzbd', 'SABnzbd', 'media', null, 'Download integration; host placement is not measured.'],
  ['homeassistant', 'Home Assistant', 'automation', null, 'Home automation and read-only dashboard sensor provider.', 'home-assistant'],
  ['signal', 'Signal REST API', 'automation', 'signal-cli-rest-api', 'Signal messaging integration.'],
  ['whatsapp', 'WhatsApp server', 'automation', 'whatsapp-server', 'WhatsApp messaging integration.'],
  ['seerr-ha-bridge', 'Seerr / HA bridge', 'automation', 'seerr-ha-bridge', 'Bridge between request and home-automation domains.'],
  ['postgres', 'PostgreSQL', 'data', 'snfx-postgres', 'Durable content, tasks, events, conversations, embeddings and audit data.', 'snfx-postgres'],
  ['redis', 'Redis / BullMQ', 'data', 'snfx-redis', 'Ephemeral coordination and dispatch, not durable task truth.', 'snfx-redis'],
  ['settings', 'Runtime settings', 'data', null, 'Mounted runtime configuration; secret values are not projected.', 'direct-runtime-path'],
  ['uploads', 'Uploaded media', 'data', null, 'Persistent bind-mounted user media, outside release payloads.', 'direct-runtime-path'],
  ['rag', 'Site RAG', 'data', null, 'Site-wide retrieval with visibility checks before ranking and bounded citations.', 'direct-runtime-path'],
  ['loki', 'Loki', 'observability', 'loki', 'Container log-window evidence, not a Docker running-state inventory.', null, 'loki'],
  ['grafana', 'Grafana', 'observability', 'grafana', 'Observability interface; HTTP probe reports version and database readiness.', null, 'grafana'],
  ['alloy', 'Alloy', 'observability', 'alloy', 'Telemetry and log collection.', null, 'alloy'],
  ['unraid-metrics', 'Unraid metrics probe', 'observability', 'snfx-unraid-metrics', 'Private authenticated GPU and disk measurements; no Docker socket access.'],
  ['eventlog', 'Frost event log', 'observability', 'frost-eventlog', 'Operational event collector; only log-presence evidence is available here.'],
  ['updatecheck', 'Frost update check', 'observability', 'frost-updatecheck', 'Operational helper; no dedicated service-health probe.'],
  ['linkwatch', 'Frost link watch', 'observability', 'frost-linkwatch', 'Operational helper; no dedicated service-health probe.'],
  ['sabnzbd-eventlog', 'SABnzbd event log', 'observability', 'frost-sabnzbd-eventlog', 'Download-event integration; no dedicated service-health probe.'],
  ['grafana-signal', 'Grafana / Signal bridge', 'observability', 'grafana-signal-bridge', 'Observability-to-messaging bridge.'],
  ['unraid', 'Unraid', 'hosts', null, 'Compute host. CPU, GPU and disk readings retain their individual probe sources.'],
  ['synology', 'Synology', 'hosts', null, 'Storage and DSM ingress. Metrics come from configured endpoints or Home Assistant sensors.'],
].map(([id, label, layer, container, detail, binding, probe, upstream]) => ({
  id, label, layer, container, detail, binding, probe, upstream,
  logNames: ({
    sonarr: ['sonarr', 'Sonarr'], radarr: ['radarr', 'Radarr'], prowlarr: ['prowlarr', 'Prowlarr'],
    bazarr: ['bazarr', 'Bazarr'], profilarr: ['profilarr-v2', 'profilarr'], sabnzbd: ['sabnzbd', 'SABnzbd'],
  })[id],
  kind: layer === 'clients' ? 'surface' : ['talk', 'whisper', 'xtts', 'kokoro', 'xtts-adapter'].includes(id) ? 'voice'
    : ['transport', 'tools'].includes(layer) ? 'tool'
      : ['data', 'observability', 'hosts'].includes(layer) ? 'data' : 'runtime',
}));

const CONNECTIONS = [
  ['frost', 'reverse-proxy', 'request', 'Authenticated HTTPS and WebSocket entry'],
  ['admin', 'reverse-proxy', 'request', 'Authenticated administration'],
  ['boards', 'direct', 'request', 'Task state and work / life board APIs'],
  ['reverse-proxy', 'direct', 'request', 'Reverse proxy to the SNFX application'],
  ['unifi', 'reverse-proxy', 'request', 'Network entry; HTTPS path'],
  ...['blog', 'social', 'tubeqr', 'shortlinks'].map(id => ['direct', id, 'request', 'SNFX application module']),
  ['direct', 'gateway', 'stream', 'Agent tasks, paired chat and interruptible Talk'],
  ['frost', 'talk', 'audio', 'Authenticated browser PCM relay'],
  ['talk', 'gateway', 'request', 'Committed transcript and complete agent response'],
  ['talk', 'whisper', 'audio', 'Local transcription; paused during agent / TTS processing'],
  ['talk', 'xtts', 'audio', 'Local voice output with interruption / cancellation'],
  ['direct', 'hermes-api', 'stream', 'Explicit Hermes provider selection'],
  ...['ollama', 'openai-api', 'anthropic-api'].map(id => ['direct', id, 'stream', 'Explicit model-provider route']),
  ['direct', 'whisper', 'audio', 'Local speech transcription'],
  ['direct', 'xtts', 'audio', 'Serialized local speech synthesis'],
  ['direct', 'kokoro', 'audio', 'Speech fallback when selected by runtime policy'],
  ['direct', 'worker', 'request', 'Private browser task execution'],
  ['direct', 'kometa-runner', 'data', 'Fixed job records on the shared runner queue'],
  ['kometa-runner', 'kometa', 'request', 'Bounded Kometa run'],
  ['direct', 'hub', 'tool', 'Website MCP toggle and capability filter'],
  ['gateway', 'hub', 'tool', 'Gateway-owned tool policy'],
  ['webui', 'mcpo', 'tool', 'OpenAPI bridge'],
  ['webui', 'ollama', 'stream', 'Local inference'],
  ['direct', 'search', 'request', 'Opt-in bounded search'],
  ['direct', 'postgres', 'data', 'Durable state and permission-filtered site knowledge'],
  ['direct', 'rag', 'request', 'Optional permission-aware retrieval'],
  ['rag', 'postgres', 'data', 'Visibility-filtered site knowledge vectors'],
  ['direct', 'redis', 'data', 'Dispatch and coordination'],
  ['direct', 'settings', 'data', 'Effective runtime configuration'],
  ['direct', 'uploads', 'data', 'Persistent user media'],
  ['scout', 'direct', 'data', 'Work-board publication; not Agent task transport'],
  ['gateway', 'direct', 'data', 'Life-board publication and task events'],
  ...['searxng', 'postgres', 'ollama', 'homeassistant', 'media', 'signal', 'whatsapp', 'network', 'protect']
    .map(name => ['hub', name + '-tool', 'tool', 'Namespaced MCP upstream']),
  ...['searxng', 'postgres', 'ollama', 'homeassistant', 'media', 'signal', 'whatsapp']
    .map(name => ['mcpo', name + '-tool', 'tool', 'Open WebUI tool bridge']),
  ...[['searxng', 'search'], ['postgres', 'postgres'], ['ollama', 'ollama'], ['homeassistant', 'homeassistant'],
    ['media', 'plex'], ['signal', 'signal'], ['whatsapp', 'whatsapp'], ['network', 'unifi'], ['protect', 'protect']]
    .map(([tool, target]) => [tool + '-tool', target, 'tool', 'Adapter target; readiness is an indirect measurement']),
  ['seerr', 'radarr', 'request', 'Movie acquisition integration'],
  ['seerr', 'sonarr', 'request', 'Series acquisition integration'],
  ['kometa', 'plex', 'data', 'Library metadata and collections'],
  ['seerr-ha-bridge', 'seerr', 'request', 'Request-system boundary'],
  ['seerr-ha-bridge', 'homeassistant', 'data', 'Home-automation boundary'],
  ['homeassistant', 'xtts-adapter', 'audio', 'External voice consumer'],
  ['xtts-adapter', 'xtts', 'audio', 'Adapted synthesis request'],
  ['alloy', 'loki', 'data', 'Collected logs'],
  ['grafana', 'loki', 'request', 'Log data source'],
  ['grafana-signal', 'signal', 'request', 'Messaging bridge'],
  ['direct', 'unraid-metrics', 'request', 'Authenticated host probe'],
  ['direct', 'homeassistant', 'request', 'Read-only infrastructure sensors through MCP'],
  ['unraid-metrics', 'unraid', 'request', 'GPU and disk measurement boundary'],
  ['synology', 'reverse-proxy', 'hosting', 'DSM ingress ownership'],
  ...COMPONENTS.filter(node => node.container).map(node => ['unraid', node.id, 'hosting', 'Unraid container catalogue; not a live Docker state claim']),
].map(([from, to, kind, label]) => ({ from, to, kind, label }));

function buildSystem(observedContainers = null) {
  const measured = Array.isArray(observedContainers);
  const observed = measured ? observedContainers : [];
  const nodes = COMPONENTS.map(node => ({ ...node }));
  const containers = new Set(nodes.map(node => node.container).filter(Boolean));
  const known = new Set([...containers, ...nodes.flatMap(node => node.logNames || [])]);
  const discovered = [...new Set(observed)]
    .filter(name => typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(name) && !known.has(name))
    .sort();
  discovered.forEach(name => nodes.push({
    id: 'observed-' + name, label: name, container: name, layer: 'observed',
    kind: 'runtime', detail: 'Seen in the current Loki window. Role, host and dependencies are not inferred.',
    discovered: true,
  }));
  const specs = [...LAYERS, ...(discovered.length ? [['observed', 'OTHER OBSERVED SERVICES', 'Unclassified log sources; not assumed to be running']] : [])];
  let y = 80;
  const layers = specs.map(([id, label, detail], index) => {
    const members = nodes.filter(node => node.layer === id);
    const rows = Math.max(1, Math.ceil(members.length / 9));
    const columns = Math.ceil(members.length / rows);
    const height = 100 + rows * 170;
    const z = 500 - index * 100;
    members.forEach((node, position) => {
      node.x = 160 + (position % columns + .5) * (2880 / columns);
      node.y = y + 85 + Math.floor(position / columns) * 170;
      node.z = z;
      node.width = Math.min(350, 2700 / columns);
      node.binding = node.binding || 'system-' + node.id;
      node.logObserved = measured && (node.container || node.logNames)
        ? [node.container, ...(node.logNames || [])].some(name => observed.includes(name)) : null;
    });
    const layer = { id, label: String(index + 1).padStart(2, '0') + ' / ' + label, detail, y, z, height };
    y += height + 50;
    return layer;
  });
  return {
    width: 3200, height: y + 50, minWidth: 2400,
    layers, nodes, edges: CONNECTIONS,
    coverage: {
      cataloguedContainers: containers.size,
      observedContainers: measured ? new Set(observed).size : null,
      additionalLogSources: measured ? discovered.length : null,
      note: 'Component catalogue plus recent log discovery. Log presence is not Docker running state. Devices and services outside these probes remain unmeasured.',
    },
  };
}

module.exports = { COMPONENTS, buildSystem };
