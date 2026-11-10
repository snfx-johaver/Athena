'use strict';

const LAYERS = [
  ['clients', 'USER SURFACES', 'Browsers, administration and work-side interaction'],
  ['ingress', 'NETWORK & INGRESS', 'Network control, TLS entry and camera infrastructure'],
  ['applications', 'APPLICATIONS', 'User-facing applications and SNFX modules'],
  ['execution', 'AGENTS & WORKERS', 'Execution ownership and isolated workers'],
  ['inference', 'MODEL, SEARCH & VOICE SERVICES', 'Inference and speech backends'],
  ['transport', 'TOOL TRANSPORT', 'Shared catalogues and protocol bridges'],
  ['tools', 'INTEGRATION TOOLS', 'Direct API tools and namespaced adapters; consumer policy still applies'],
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
  ['unifi', 'UniFi Network', 'ingress', null, 'GRID reads the Dream Wall API directly; hub readiness is not evidence for this path.', 'unifi-gateway'],
  ['protect', 'UniFi Protect', 'ingress', null, 'GRID reads recorder and camera status directly; no automatic background camera-health probe.', 'unifi-direct'],
  ['protect-cameras', 'Protect cameras', 'ingress', null, 'Six cameras reported by the read-only Protect facade on October 11; individual connectivity is not continuously measured.'],
  ['protect-chimes', 'Protect chimes', 'ingress', null, 'One chime reported by the read-only Protect facade on October 11; individual connectivity is not continuously measured.'],
  ['reverse-proxy', 'DSM reverse proxy', 'ingress', null, 'HTTPS entry to SNFX. No direct DSM service-health probe.', 'reverse-proxy'],
  ['wireguard', 'WireGuard', 'ingress', null, 'Existing VPN, confirmed by the owner. Tunnel placement, peers and connectivity are not measured.', 'wireguard'],
  ['direct', 'SNFX Node application', 'applications', 'snfx-online', 'Public site, APIs, Frost, task dispatch, configuration and administration.', 'snfx-online'],
  ['portainer', 'Portainer', 'applications', 'portainer', 'Container administration and optional authorized read-only container inventory.'],
  ['blog', 'Blog & site content', 'applications', null, 'Published content and permission-aware site knowledge retrieval.', 'direct-runtime-path'],
  ['social', 'Social Scheduler', 'applications', null, 'Owner-scoped content scheduling and platform integrations.', 'direct-runtime-path'],
  ['tubeqr', 'TubeQR', 'applications', null, 'SNFX application routes for TubeQR.', 'direct-runtime-path'],
  ['shortlinks', 'Short links', 'applications', null, 'Validated short-link redirects, separate from API routing.', 'direct-runtime-path'],
  ['talk', 'OpenClaw Talk', 'applications', null, 'Authenticated WS /api/ai/openclaw/realtime. Interruptible half-duplex Whisper / Gateway / XTTS relay.', 'snfx-online'],
  ['gateway', 'OpenClaw Gateway', 'execution', 'openclaw', 'Paired agent protocol and native orchestration. SNFX task records and native sessions have separate owners.', 'openclaw-agent-runtime'],
  ['native-main', 'Native MAIN', 'execution', null, 'Frost is the primary reasoner: answer directly, compose needed capabilities and delegate when useful. Native tools retain existing authority; specialist acceptance is not implied by tool availability.'],
  ['native-browser', 'Native Browser', 'tools', null, 'Session-owned browser dashboard; live viewer, pause, resume and takeover.'],
  ['native-forge', 'Native FORGE', 'execution', null, 'Scoped MAIN planning / validation handoff, not all-to-all delegation. Spawn uses agentId: forge and a task containing the full constraints; native receipts and completion remain authoritative.'],
  ['ha-control', 'HA control bridge (pending)', 'execution', null, 'General Home Assistant control preparation/admission bridge is not registered or deployed. No SNFX or direct MCP mutation shortcut.'],
  ['hermes-api', 'Hermes', 'execution', 'hermes', 'Authenticated OpenAI-compatible agent backend.', 'hermes'],
  ['worker', 'Browser worker', 'execution', 'snfx-browser-worker', 'Private isolated execution, approval and takeover. Jobs and SNFX ownership tracking are process-local; creation audit is separate from resumable worker state.'],
  ['browser-planner', 'Browser planner', 'inference', null, 'Separate worker-owned model/provider configuration, not read by Grid. Do not infer worker or native model selection from the SNFX default.'],
  ['kometa-runner', 'Kometa runner', 'execution', 'snfx-kometa-runner', 'Isolated runner consumes fixed job records from the shared queue directory.'],
  ['acp-gateway', 'ACP gateway', 'execution', 'acp-gateway', 'ACP service boundary.'],
  ['acp-curator', 'ACP curator', 'execution', 'acp-curator', 'ACP curation service.'],
  ['scout', 'Scout / Copilot', 'execution', null, 'Independent work-board producer; Agent Fabric task transport is standby.', 'copilot-work-runtime'],
  ['ollama', 'Ollama', 'inference', 'ollama', 'Local model server and model inventory.', 'ollama', 'ollama'],
  ['whisper', 'Whisper', 'inference', 'voice-snfx-whisper', 'Local batch and streaming transcription.', 'whisper', 'whisper'],
  ['xtts', 'XTTS', 'inference', 'voice-coqui-xtts', 'Local speech synthesis; SNFX serializes synthesis requests.', 'xtts', 'xtts'],
  ['kokoro', 'Kokoro', 'inference', 'voice-kokoro-tts', 'Separate speech service; not the Frost XTTS voice. No verified HTTP health route.', 'kokoro'],
  ['xtts-adapter', 'XTTS adapter', 'inference', 'voice-coqui-xtts-adapter', 'Voice protocol adapter for external consumers.'],
  ['search', 'SearXNG', 'inference', 'searXNG', 'Bounded, opt-in web search and search-tool backend.', null, 'searxng'],
  ['openai-api', 'OpenAI', 'inference', null, 'Metered cloud model service; never health-probed with a paid generation.', 'cloud-inference'],
  ['anthropic-api', 'Anthropic', 'inference', null, 'Metered cloud model service; no website MCP loop.', 'cloud-inference'],
  ['hub', 'MCP hub', 'transport', 'mcp-hub', 'Shared namespaced registry; grants remain consumer-specific.', 'mcp-hub', 'mcpHub'],
  ...['postgres', 'ollama', 'homeassistant', 'media', 'signal', 'whatsapp']
    .map(name => [name + '-tool', name + ' tools', 'tools', 'mcp-proxy-' + name,
      'Namespaced ' + name + ' MCP adapter. Readiness and tool counts come from the hub.', null, null, name]),
  ['network-tool', 'UniFi Network API', 'tools', null, 'GRID-owned direct HTTPS reads; authenticated tool receipts, not MCP discovery.', 'unifi-direct'],
  ['protect-tool', 'UniFi Protect API', 'tools', null, 'GRID-owned direct recorder and camera-status reads; no image or recording access.', 'unifi-direct'],
  ['native-ha', 'Native HA MCP', 'tools', null, 'Native direct Home Assistant MCP configuration; not the old hub proxy or SNFX read-only widget. Per-agent admission still applies; the general control bridge remains pending.'],
  ['plex', 'Plex', 'media', 'Plex-Media-Server', 'Media library and playback service.'],
  ['kometa', 'Kometa', 'media', 'kometa', 'Library metadata and collection processing.'],
  ['seerr', 'Seerr', 'media', 'Seerr', 'Media requests and acquisition integration.'],
  ['sonarr', 'Sonarr', 'media', 'sonarr', 'Series acquisition on Synology; Curator supplies read-only inventory and queues.'],
  ['radarr', 'Radarr', 'media', 'radarr', 'Movie acquisition on Synology; Curator supplies read-only inventory and queues.'],
  ['prowlarr', 'Prowlarr', 'media', 'prowlarr', 'Indexer integration on Synology; log evidence only.'],
  ['bazarr', 'Bazarr', 'media', 'bazarr', 'Subtitle integration on Synology; log evidence only.'],
  ['profilarr', 'Profilarr', 'media', 'profilarr-v2', 'Media profile integration on Synology; log evidence only.'],
  ['sabnzbd', 'SABnzbd', 'media', 'sabnzbd', 'Download service on Synology; Home Assistant supplies selected sensors.'],
  ['homeassistant', 'Home Assistant', 'automation', null, 'Home automation and read-only dashboard sensor provider.', 'home-assistant'],
  ['signal', 'Signal REST API', 'automation', 'signal-cli-rest-api', 'Signal messaging integration.'],
  ['whatsapp', 'WhatsApp server', 'automation', 'whatsapp-server', 'WhatsApp messaging integration.'],
  ['seerr-ha-bridge', 'Seerr / HA bridge', 'automation', 'seerr-ha-bridge', 'Bridge between request and home-automation domains.'],
  ['postgres', 'PostgreSQL', 'data', 'snfx-postgres', 'Durable content, tasks, events, conversations, embeddings and audit data.', 'snfx-postgres'],
  ['pgvector', 'pgvector', 'data', null, 'PostgreSQL vector extension; Keeper reports extension and storage capability separately from service health.'],
  ['apache-age', 'Apache AGE', 'data', null, 'PostgreSQL graph extension; Keeper reports capability separately from inference or service health.'],
  ['redis', 'Redis / BullMQ', 'data', 'snfx-redis', 'Ephemeral coordination and dispatch, not durable task truth.', 'snfx-redis'],
  ['settings', 'Runtime settings', 'data', null, 'Mounted runtime configuration; secret values are not projected.', 'direct-runtime-path'],
  ['native-state', 'Native sessions & memory', 'data', null, 'OpenClaw owns per-agent SQLite sessions/current-session identity and transcript events, plus role workspace memory. SNFX conversation deletion does not delete native sessions or task audit records.'],
  ['vault', 'Canonical guidance mirror', 'data', null, 'Shared canonical identity/policy sources are mirrored read-only to OpenClaw; role-specific bootstrap projections preserve native authority and private/work memory separation. No shared-vault ingest or dream writes from OpenClaw.'],
  ['uploads', 'Uploaded media', 'data', null, 'Persistent bind-mounted user media, outside release payloads.', 'direct-runtime-path'],
  ['synology-storage', 'Synology storage', 'data', null, 'NAS volumes and media storage. Capacity sensors do not certify disk health, redundancy or backups.', 'storage'],
  ['unraid-storage', 'Unraid storage', 'data', null, 'Application data, models and container volumes. Pool capacity comes from the existing metrics endpoint; backups and array health are unmeasured.'],
  ['rag', 'Site RAG', 'data', null, 'Site-wide retrieval with visibility checks before ranking and bounded citations.', 'direct-runtime-path'],
  ['loki', 'Loki', 'observability', 'loki', 'Container log-window evidence, not a Docker running-state inventory.', null, 'loki'],
  ['grafana', 'Grafana', 'observability', 'grafana', 'Observability interface; HTTP probe reports version and database readiness.', null, 'grafana'],
  ['alloy', 'Alloy', 'observability', 'alloy', 'Telemetry and log collection.', null, 'alloy'],
  ['unraid-metrics', 'Unraid metrics probe', 'observability', 'snfx-unraid-metrics', 'Private authenticated GPU and disk measurements; no Docker socket access.'],
  ['eventlog', 'Frost event log', 'observability', 'frost-eventlog', 'Collectors on Unraid and Synology; only host-labelled log-presence evidence is available here.'],
  ['updatecheck', 'Frost update check', 'observability', 'frost-updatecheck', 'Operational helper; no dedicated service-health probe.'],
  ['linkwatch', 'Frost link watch', 'observability', 'frost-linkwatch', 'Standalone curl-based probes call six MCP proxies directly, without an OpenAPI bridge. This page has no dedicated probe for linkwatch itself.'],
  ['sabnzbd-eventlog', 'SABnzbd event log', 'observability', 'frost-sabnzbd-eventlog', 'Download-event integration; no dedicated service-health probe.'],
  ['grafana-signal', 'Grafana / Signal bridge', 'observability', 'grafana-signal-bridge', 'Observability-to-messaging bridge.'],
  ['unraid', 'Unraid', 'hosts', null, 'Compute host. CPU, GPU and disk readings retain their individual probe sources.'],
  ['synology', 'Synology', 'hosts', null, 'Storage and DSM ingress. Metrics come from configured endpoints or Home Assistant sensors.'],
  ['ha-host', 'Home Assistant host', 'hosts', null, 'Separate configured Home Assistant host; hardware and VM placement are not inventoried.'],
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

const INVENTORY = {
  checkedAt: '2026-10-11',
  source: 'Read-only Unraid SSH / docker ps / host capacity; Synology placement from Loki host-labelled Docker series; Network / Protect schema-verified read-only facades',
  note: 'Dated placement and capacity facts, not current health or a complete device inventory. Quiet services and remote devices may be absent.',
  hosts: {
    unraid: { cpu: 'AMD Ryzen 9 9950X', logicalCpus: 32, memoryBytes: 67067838464,
      gpu: 'NVIDIA RTX PRO 4500 Blackwell', gpuMemoryMiB: 32623,
      storageDevices: ['Samsung SSD 990 PRO 2TB', 'WD_BLACK SN850X 4000GB'] },
    synology: { hardware: null },
    'ha-host': { hardware: null },
  },
  devices: { cameraCount: 6, chimeCount: 1, networkDeviceCount: null, networkClientCount: null },
};
const SYNOLOGY_CONTAINERS = new Set(['sonarr', 'radarr', 'prowlarr', 'bazarr', 'profilarr-v2', 'sabnzbd']);
const RETIRED_UPSTREAMS = new Set(['network', 'protect', 'network_read', 'protect_read']);

const CONNECTIONS = [
  ['frost', 'reverse-proxy', 'request', 'Authenticated HTTPS and WebSocket entry'],
  ['admin', 'reverse-proxy', 'request', 'Authenticated administration'],
  ['boards', 'direct', 'request', 'Task state and work / life board APIs'],
  ['reverse-proxy', 'direct', 'request', 'Reverse proxy to the SNFX application'],
  ['unifi', 'reverse-proxy', 'request', 'Network entry; HTTPS path'],
  ['protect', 'protect-cameras', 'request', 'Registered camera aggregate; dated inventory, not individual health'],
  ['protect', 'protect-chimes', 'request', 'Registered chime aggregate; dated inventory, not individual health'],
  ...['blog', 'social', 'tubeqr', 'shortlinks'].map(id => ['direct', id, 'request', 'SNFX application module']),
  ['direct', 'gateway', 'stream', 'Agent tasks, paired chat and interruptible Talk'],
  ['gateway', 'native-main', 'request', 'Native coordinator; installed tools remain policy-filtered'],
  ['gateway', 'native-browser', 'tool', 'Native Browser discovery / execution; session-owned dashboard'],
  ['native-browser', 'frost', 'stream', 'Owned dashboard identity and live frames to the Frost browser widget'],
  ['native-main', 'native-forge', 'request', 'Scoped sessions_spawn(agentId: forge, task); availability proven, constraint-preserving execution not yet qualified'],
  ['gateway', 'native-state', 'data', 'Native session and workspace ownership; separate from SNFX PostgreSQL'],
  ['vault', 'native-main', 'data', 'Read-only sources to role-specific bootstrap projection'],
  ['vault', 'native-forge', 'data', 'Read-only sources to role-specific bootstrap projection'],
  ['native-main', 'ha-control', 'request', 'Pending native preparation/admission integration; not an active control route'],
  ['frost', 'talk', 'audio', 'Authenticated browser PCM relay'],
  ['talk', 'gateway', 'request', 'Committed transcript and complete agent response'],
  ['talk', 'whisper', 'audio', 'Local transcription; paused during agent / TTS processing'],
  ['talk', 'xtts', 'audio', 'Local voice output with interruption / cancellation'],
  ['direct', 'hermes-api', 'stream', 'Explicit Hermes provider selection'],
  ...['ollama', 'openai-api', 'anthropic-api'].map(id => ['direct', id, 'stream', 'Explicit model-provider route; backend depends on selected model']),
  ['direct', 'whisper', 'audio', 'Local speech transcription'],
  ['direct', 'xtts', 'audio', 'Serialized local speech synthesis'],
  ['direct', 'worker', 'request', 'Private browser task execution'],
  ['worker', 'browser-planner', 'request', 'Worker-owned planner; independent model/service, not inferred from native or SNFX defaults'],
  ['direct', 'kometa-runner', 'data', 'Fixed job records on the shared runner queue'],
  ['kometa-runner', 'kometa', 'request', 'Bounded Kometa run'],
  ['direct', 'hub', 'tool', 'Website MCP toggle and capability filter'],
  ...['postgres', 'ollama', 'media', 'signal', 'whatsapp'].map(name =>
    ['gateway', name + '-tool', 'tool', 'Native per-server MCP connection, not the aggregate hub; per-agent admission still required']),
  ['gateway', 'native-ha', 'tool', 'Native configured direct HA MCP endpoint; not the legacy hub proxy or a general mutation grant'],
  ['native-ha', 'homeassistant', 'tool', 'Native direct MCP service; admission and source binding are separate from connectivity'],
  ['gateway', 'ollama', 'stream', 'Native configured provider; runtime owns model selection, not the SNFX default'],
  ['gateway', 'signal', 'request', 'Native channel transport; separate from Signal MCP and not a caller send grant'],
  ['direct', 'search', 'request', 'Opt-in bounded search'],
  ['direct', 'postgres', 'data', 'Durable state and permission-filtered site knowledge'],
  ['postgres', 'pgvector', 'data', 'PostgreSQL extension; read-only Keeper capability report'],
  ['postgres', 'apache-age', 'data', 'PostgreSQL extension; read-only Keeper capability report'],
  ['direct', 'rag', 'request', 'Optional permission-aware retrieval'],
  ['rag', 'postgres', 'data', 'Visibility-filtered site knowledge vectors'],
  ['direct', 'redis', 'data', 'Dispatch and coordination'],
  ['direct', 'settings', 'data', 'Effective runtime configuration'],
  ['direct', 'uploads', 'data', 'Persistent user media'],
  ['scout', 'direct', 'data', 'Work-board publication; not Agent task transport'],
  ['gateway', 'direct', 'data', 'Life-board publication and task events'],
  ...['postgres', 'ollama', 'homeassistant', 'media', 'signal', 'whatsapp']
    .map(name => ['hub', name + '-tool', 'tool', 'Namespaced MCP upstream']),
  ...['network', 'protect'].map(name => ['gateway', name + '-tool', 'tool', 'GRID-owned direct HTTPS API; no MCP hub']),
  ...['whatsapp', 'signal', 'homeassistant', 'postgres', 'ollama', 'media']
    .map(name => ['linkwatch', name + '-tool', 'request', 'Direct curl probe of the MCP proxy; not a tool grant']),
  ...[['postgres', 'postgres'], ['ollama', 'ollama'], ['homeassistant', 'homeassistant'],
    ['media', 'plex'], ['signal', 'signal'], ['whatsapp', 'whatsapp']]
    .map(([tool, target]) => [tool + '-tool', target, 'tool', 'Adapter target; readiness is an indirect measurement']),
  ['network-tool', 'unifi', 'tool', 'Authenticated direct console API read'],
  ['protect-tool', 'protect', 'tool', 'Authenticated direct console API read'],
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
  ['direct', 'homeassistant', 'request', 'Configured read-only widget / infrastructure adapter; independent of hub membership'],
  ['unraid-metrics', 'unraid', 'request', 'GPU and disk measurement boundary'],
  ['synology', 'reverse-proxy', 'hosting', 'DSM ingress ownership'],
  ['synology', 'eventlog', 'hosting', 'Dated Synology collector placement; shared container label across hosts'],
  ['synology', 'synology-storage', 'hosting', 'NAS storage boundary; capacity and health are separate'],
  ['unraid', 'unraid-storage', 'hosting', 'Application and model storage boundary'],
  ['ha-host', 'homeassistant', 'hosting', 'Configured separate Home Assistant host; hardware unmeasured'],
  ...COMPONENTS.filter(node => node.container).map(node =>
    [SYNOLOGY_CONTAINERS.has(node.container) ? 'synology' : 'unraid', node.id, 'hosting',
      'Dated inventory placement; not a live Docker state claim']),
].map(([from, to, kind, label]) => ({ from, to, kind, label }));

function buildSystem(observedContainers = null, observedHosts = null, upstreams = null, instance = null, inventoryNodes = []) {
  const measured = Array.isArray(observedContainers);
  const observed = measured ? observedContainers : [];
  const nodes = (instance ? [...instance.system.nodes, ...(instance.manualNodes || [])]
    : COMPONENTS).map(node => ({ ...node }));
  const edges = (instance ? [...instance.system.edges, ...(instance.manualEdges || [])]
    : CONNECTIONS).map(edge => ({ ...edge }));
  const hostLabels = instance ? instance.hostLabels || {} : { unraid: 'unraid', synology: 'synology' };
  nodes.push(...inventoryNodes.map(node => ({ ...node, binding: 'inventory-' + node.id })));
  const registry = Array.isArray(upstreams) ? upstreams : [];
  const registered = new Set(registry.filter(Boolean).map(upstream => upstream.name));
  nodes.filter(node => node.upstream).forEach(node => {
    node.registryListed = Array.isArray(upstreams) ? registered.has(node.upstream) : null;
  });
  for (const upstream of registry) {
    if (!upstream || typeof upstream.name !== 'string'
        || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(upstream.name)
        || nodes.some(node => node.upstream === upstream.name)) continue;
    const id = 'registry-' + upstream.name;
    const retired = RETIRED_UPSTREAMS.has(upstream.name);
    nodes.push({ id, label: upstream.name + ' tools', layer: 'tools', kind: 'tool',
      upstream: upstream.name, registryListed: true, registryDiscovered: true,
      ...(retired ? { routeState: 'disabled', routeReason: 'Retired UniFi MCP path; residual registry listing is not an active route' } : {}),
      detail: retired ? 'Retired UniFi MCP reference still reported by the hub; GRID uses the direct API instead.'
        : 'Current MCP registry member. Target, host and permissions are not inferred.' });
    if (nodes.some(node => node.id === 'hub')) {
      edges.push({ from: 'hub', to: id, kind: 'tool', label: 'Currently reported MCP upstream' });
    }
  }

  const containers = new Set(nodes.map(node => node.container).filter(Boolean));
  // Logs can outlive a removal; retired labels must not reappear as discoveries.
  const known = new Set(['openwebui', 'mcpo', 'mcp-proxy-network', 'mcp-proxy-protect',
    'openclaw-capacity-guard-validation-20261018', 'openclaw-quality-validation-016c4d50',
    'snfx-openclaw-runtime-repair-v1', 'seerr-ha-bridge-preCompose-20260916',
    ...containers, ...nodes.flatMap(node => node.logNames || [])]);
  const discovered = [...new Set(observed)]
    .filter(name => typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(name) && !known.has(name))
    .sort();
  discovered.forEach(name => nodes.push({
    id: 'observed-' + name, label: name, container: name, layer: 'observed',
    kind: 'runtime', detail: 'Seen in the current Loki window. Role, host and dependencies are not inferred.',
    discovered: true,
  }));
  for (const node of nodes) {
    const matches = Array.isArray(observedHosts) ? observedHosts.filter(series =>
      series && [node.container, ...(node.logNames || [])].includes(series.container)
      && Object.hasOwn(hostLabels, series.host)) : [];
    const hosts = [...new Set(matches.map(series => hostLabels[series.host]))];
    node.observedHosts = hosts;
    if (!hosts.length) continue;
    hosts.filter(host => nodes.some(item => item.id === host)).forEach(host => edges.push({
      from: host, to: node.id, kind: 'data', observation: true,
      label: 'Host label observed in current log window; not an inventory placement or Docker running state',
    }));
  }
  const customLayers = (instance?.system.layers || [])
    .filter(layer => !LAYERS.some(([id]) => id === layer.id))
    .map(layer => [layer.id, layer.label, layer.detail]);
  const specs = [...LAYERS, ...customLayers,
    ...(nodes.some(node => node.manual) ? [['manual', 'MANUAL OVERLAYS', 'Curated instance facts; not current measurements']] : []),
    ...(inventoryNodes.length ? [['discovered-devices', 'DISCOVERED DEVICES', 'Validated configured-source inventory; reachability not inferred']] : []),
    ...(discovered.length ? [['observed', 'OTHER OBSERVED SERVICES', 'Unclassified log sources; not assumed to be running']] : [])];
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
    layers, nodes, edges, inventory: instance ? instance.system.inventory || null : INVENTORY,
    coverage: {
      cataloguedContainers: containers.size,
      observedContainers: measured ? new Set(observed).size : null,
      additionalLogSources: measured ? discovered.length : null,
      registeredUpstreams: Array.isArray(upstreams) ? registry.length : null,
      hostLabelsMeasured: Array.isArray(observedHosts),
      note: 'Dated component catalogue plus current MCP registry and recent host-labelled log discovery. Log presence is not Docker running state. Neither logs nor adapter readiness certify target-device health. Quiet services, storage redundancy, backups and VPN connectivity remain unmeasured.',
    },
  };
}

function projectConfiguration(graph, configuration) {
  const nodes = graph.nodes.map(node => {
    const out = { ...node };
    if (node.id === 'portainer' && [
      'Container administration; Architecture currently observes Loki logs only, not Portainer API or Docker state.',
      'Loki log evidence only; Portainer API is not wired into Architecture',
    ].includes(node.detail)) {
      out.detail = 'Container administration and optional authorized read-only container inventory.';
    }
    const providerId = ({ 'hermes-api': 'hermes', 'openai-api': 'openai', 'anthropic-api': 'anthropic' })[node.id] || node.id;
    const provider = configuration?.providers?.[providerId];
    if (provider && typeof provider.configured === 'boolean') {
      out.routeState = provider.configured ? 'implemented' : 'disabled';
      out.routeReason = provider.configured ? 'Configured provider; health is measured separately' : 'Provider not configured or enabled';
    }
    if (node.id === 'direct' && node.layer === 'athena-backend' && configuration?.openclawExclusive === true) {
      out.label = 'Athena conversation API';
      out.detail = 'Authenticated native chat, streaming and cancellation.';
      out.routeState = 'implemented';
      out.routeReason = 'Native conversation transport; not a second reasoning loop';
    }
    if (node.id === 'talk') {
      const enabled = configuration?.voice?.browserTalkEnabled;
      out.routeState = enabled === true ? 'implemented' : enabled === false ? 'disabled' : 'unknown';
      out.routeReason = enabled === true ? 'Browser relay enabled; not a health or native Talk verdict'
        : enabled === false ? 'Browser relay disabled by effective deployment configuration' : 'Browser relay enablement not read';
    }
    if (node.id === 'ha-control') {
      out.routeState = 'standby';
      out.routeReason = 'Pending native integration; bridge unregistered / not deployed';
    }
    if (node.id === 'browser-planner') {
      out.routeState = 'unknown';
      out.routeReason = 'Worker-owned model binding is not exposed by the existing health API';
    }
    return out;
  });
  const byId = new Map(nodes.map(node => [node.id, node]));
  const edges = graph.edges.map(edge => {
    const endpoints = [byId.get(edge.from), byId.get(edge.to)];
    const blocked = endpoints.find(node => ['disabled', 'standby', 'unknown'].includes(node?.routeState));
    let state = blocked?.routeState || 'implemented';
    let reason = blocked?.routeReason || 'Implemented connection; not measured traffic or a caller grant';
    if (edge.from === 'agent' && edge.to === 'scout') {
      state = 'standby';
      reason = 'SNFX Copilot task transport remains unverified; independent work-board publication is separate';
    }
    if (!blocked && ['direct', 'local'].includes(edge.from) && edge.to === 'ollama') {
      state = !configuration?.localBackend ? 'unknown'
        : configuration.localBackend === edge.to ? 'implemented' : 'standby';
      reason = !configuration?.localBackend ? 'SNFX default local backend not read'
        : configuration.localBackend === edge.to ? 'SNFX configured default; per-request selection may differ; not a health reading'
          : 'Alternate model-dependent backend; not the SNFX configured default';
    }
    return { ...edge, state, reason };
  });
  if (!configuration) return { ...graph, nodes, edges };
  const omitted = new Set();
  if (configuration.openclawExclusive === true) {
    for (const id of ['local', 'openai', 'anthropic', 'hermes', 'openai-api', 'anthropic-api', 'hermes-api', 'policy']) omitted.add(id);
  }
  if (configuration.voice?.browserTalkEnabled === false) omitted.add('talk');
  // An undeployed proposal is not part of the current infrastructure.
  omitted.add('ha-control');
  if (configuration.providers?.openclaw?.configured === true
      && !nodes.some(node => node.id === 'native-browser')) {
    nodes.push({
      id: 'native-browser', label: 'Native Browser', layer: 'integrations', kind: 'tool',
      detail: 'Session-owned browser dashboard; live viewer, pause, resume and takeover.',
      routeState: 'implemented', routeReason: 'Implemented native dashboard path; not a current browser-health probe',
    });
    const owner = nodes.some(node => node.id === 'gateway') ? 'gateway' : 'openclaw';
    if (nodes.some(node => node.id === owner)) edges.push({
      from: owner, to: 'native-browser', kind: 'tool', state: 'implemented',
      label: 'Native Browser discovery / execution; session-owned dashboard shared with the Frost viewer',
      reason: 'Native runtime retains session ownership and admission',
    });
    if (nodes.some(node => node.id === 'frost')) edges.push({
      from: 'native-browser', to: 'frost', kind: 'stream', state: 'implemented',
      label: 'Owned dashboard identity and live frames to the Frost browser widget',
      reason: 'Dashboard receipt selects the existing viewer; no second navigation',
    });
  }
  const currentNodes = nodes.filter(node => !omitted.has(node.id));
  const currentIds = new Set(currentNodes.map(node => node.id));
  return { ...graph, nodes: currentNodes,
    edges: edges.filter(edge => currentIds.has(edge.from) && currentIds.has(edge.to)
      && !(configuration.openclawExclusive === true && edge.from === 'direct' && edge.to === 'kokoro')) };
}

module.exports = { COMPONENTS, buildSystem, projectConfiguration, RETIRED_UPSTREAMS };
