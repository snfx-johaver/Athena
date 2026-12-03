'use strict';

// The Architecture page's content model: what the diagram says, and which node
// on it is allowed to claim a live status from which source.
//
// ---------------------------------------------------------------------------
// WHY THE CONTENT LIVES IN lib/ AND NOT IN public/
//
// This is the constraint that shaped the whole feature, so it is written down
// here rather than discovered again later.
//
// The diagram is a map of the inside of the house. Earlier tab files included
// private dotted quads and internal service ports; effective endpoint origins
// are now projected through the authenticated topology response.
// tests/public-surface-static.js walks every .html/.js/.css/.json/.svg/.txt
// /.xml file under public/ and fails the build if any of them contains a
// private address. Its allowlist (EXPOSED_AND_OWNED) is empty on purpose, and
// the test is written so that an allowlisted file which STOPS leaking also
// fails — you cannot quietly park something in it.
//
// So the content physically cannot ship as a static file. It is served from
// lib/ by an auth-gated route instead, and the browser bundle under public/ is
// a pure renderer that contains no addresses at all.
//
// THE PART THAT MATTERS MORE: we would have passed that test anyway, by
// accident, and it would have meant nothing.
//
// lib/publicPayloadGuard.js's PRIVATE_HOST_RE only matches a dotted quad when
// it is preceded by start-of-string, `//`, `@`, or whitespace. The former wiring
// diagram in flow.html labelled boxes as SVG text — `>192.168.1.5:10001<` —
// where the character before the address is `>`. The guard does not match
// that. Shipping the diagram statically would have produced a green build and
// a page that published the internal topology to anyone who loaded it.
//
// Passing CI because of a gap in a regex is not the same thing as complying
// with what the regex is for. The rule being enforced is "internal addresses
// do not go in files the public can fetch"; the test is one imperfect reading
// of that rule. This module follows the rule.
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');
const { createHash } = require('node:crypto');

const architectureStatus = require('../architectureStatus');
const { COMPONENTS, buildSystem, projectConfiguration, RETIRED_UPSTREAMS } = require('./system');

const TABS_DIR = path.join(__dirname, 'tabs');
// Shipped tab bodies from 39ddfe2a, 1c88fd69 and 52dde399, excluding owned amendments.
const SHIPPED_TAB_REVISIONS = {
  // Exact genericInstance Graph placeholder shipped before the live mount.
  'graph-explorer': ['611ee515f8f620f41f41ecde2b23caa4da9ef96e4d297c23791495e6af9d43da'],
  flow: ['7bebdf9e60512b716d5115ff7061b3ad6dff1abc62fff333e80433e141634724',
    'cac8a4f4882b1427c389bd53156001f199d038f11f1e09c87177f226b8341d01',
    '8cb12ca2523e9b2503b0b73dd007aed93f827568b4f71b3c528b373ab0e0773b'],
  evidence: ['c358daf8a6beb9680032517d6f9fcfe4c58e06ac44e7f270fc8e43cc36b8959a',
    '1b78d279d104f322a0d13cb1732ad19acf0c632cc3f2f0ac02312233819adb2d',
    '876f20ceaa137aad1df572c675a587660a4537d1dd6871e796a38d51e26d880b'],
  now: ['de29d575fc3ffa2a5f3a049d36747d0646494dbcafcdff1027c5ec6d3803df49',
    '85334a02819cc0c2d5e783799a860ed3c00142fd10e54aaf6a0076de2eb9e51b'],
  proposed: ['b95af5d21462eb99f63cae2a63e10ad8bbc0029cf1e31b55f976e8c524bcd3f0',
    '84ba0d621b352d0d5729dacb91b2a1b8b7cdd0e8889388022529a24ae5c8f4e5'],
  'agent-fabric': ['06b720f527dfe4c41b1103528a62ea5bac9d37dbdfe1d0a770a526abc31064f3',
    'b10dae705fa4099b4cfe27979a3d0d4a8b4b6afa2852ceef2d05612b1900aee4',
    '44d688c65b171fb3bb419abcf6df8b4bc2ad360375dfe899b1c25f41ba4b57fe',
    '27bb77a7b260b7187faad93e41a054f57d784d47dd30ce9e34d0cdb16c81f3de'],
};

const TABS = [
  { id: 'now', label: 'Current', icon: '◉', file: 'now.html' },
  { id: 'flow', label: 'Routing & tool flow', icon: '⇄', file: 'flow.html' },
  { id: 'graph-explorer', label: 'Graph Explorer', icon: '◈', file: 'graph-explorer.html' },
  { id: 'actions', label: 'Actions', icon: '↗', file: 'actions.html' },
  { id: 'ollama', label: 'Ollama models', icon: '◎', file: 'ollama.html' },
  { id: 'agent-fabric', label: 'Fabric & Constraints', icon: '⌘', file: 'agent-fabric.html' },
  { id: 'evidence', label: 'Status sources', icon: '✓', file: 'evidence.html' },
];

const ROUTING_LAYERS = [
  { id: 'frost-ui', label: '01 / FROST UI', detail: 'Human interaction and presentation; reasoning and tool execution live elsewhere.' },
  { id: 'athena-backend', label: '02 / ATHENA BACKEND', detail: 'Authenticated experience APIs; lightweight replies, durable tracking when needed, not another execution loop.' },
  { id: 'openclaw-gateway', label: '03 / OPENCLAW GATEWAY', detail: 'Native session boundary, tool transport and policy-enforced admission.' },
  { id: 'frost-core', label: '04 / FROST CORE AGENT', detail: 'One native Frost reasoning identity; context does not create extra agents or grants.' },
  { id: 'personas-workers', label: '05 / PERSONAS & OPTIONAL WORKERS', detail: 'Personas shape context; workers are bounded execution aids.' },
  { id: 'integrations', label: '06 / INTEGRATION & DIGITAL ESTATE', detail: 'Models, voice, tools, data, observability and infrastructure.' },
];

const ROUTING_LAYER_BY_CATEGORY = {
  'frost-ui': 'frost-ui',
  'athena-backend': 'athena-backend',
  'openclaw-gateway': 'openclaw-gateway',
  'frost-core': 'frost-core',
  'personas-workers': 'personas-workers',
  integrations: 'integrations',
  surfaces: 'frost-ui',
  clients: 'frost-ui',
  dispatch: 'athena-backend',
  applications: 'athena-backend',
  providers: 'athena-backend',
  consumers: 'athena-backend',
  state: 'integrations',
  backends: 'integrations',
  tools: 'integrations',
  inference: 'integrations',
  transport: 'integrations',
  media: 'integrations',
  automation: 'integrations',
  data: 'integrations',
  observability: 'integrations',
  hosts: 'integrations',
  ingress: 'integrations',
};

const ROUTING_LAYER_BY_NODE = {
  frost: 'frost-ui',
  boards: 'frost-ui',
  scout: 'integrations',
  openclaw: 'openclaw-gateway',
  gateway: 'openclaw-gateway',
  'native-state': 'openclaw-gateway',
  'native-main': 'frost-core',
  personas: 'personas-workers',
  'native-forge': 'personas-workers',
  worker: 'personas-workers',
  'browser-planner': 'personas-workers',
  policy: 'athena-backend',
  rag: 'athena-backend',
  hub: 'integrations',
  search: 'integrations',
  postgres: 'integrations',
  redis: 'integrations',
  vault: 'integrations',
  'native-ha': 'integrations',
  'ha-control': 'integrations',
};

function routingLayerForNode(node) {
  return ROUTING_LAYER_BY_NODE[node.id] || ROUTING_LAYER_BY_CATEGORY[node.layer] || 'integrations';
}

function layoutRoutingGraph(graph) {
  graph.layers = ROUTING_LAYERS.map(layer => ({ ...layer }));
  let y = 90;
  graph.layers.forEach((layer, layerIndex) => {
    const members = graph.nodes.filter(node => node.layer === layer.id);
    const columns = Math.min(8, Math.max(1, members.length));
    const rows = Math.max(1, Math.ceil(members.length / columns));
    layer.y = y;
    layer.z = 250 - layerIndex * 80;
    layer.height = 190 + (rows - 1) * 150;
    members.forEach((node, position) => {
      node.x = 160 + ((position % columns) + 0.5) * (2880 / columns);
      node.y = y + 80 + Math.floor(position / columns) * 150;
      node.z = layer.z;
      node.width = node.width || (node.kind === 'tool' ? 224 : 330);
    });
    y += layer.height + 45;
  });
  graph.height = y + 40;
  return graph;
}

// Diagram content stays behind the same authenticated boundary as the tabs.
// Positions are diagram coordinates, not physical distances or health readings.
const ROUTING = {
  width: 3200,
  height: 0,
  layers: ROUTING_LAYERS,
  nodes: [
    ['frost', 'Frost browser', 'Chat, microphone and playback', 'surfaces', 400, 'surface', 'snfx-public-site'],
    ['boards', 'Command Centre', 'Tasks and life / work boards', 'surfaces', 900, 'surface', 'frost-command-center'],
    ['scout', 'Scout / Copilot', 'Work-side producer; task standby', 'surfaces', 2100, 'surface', 'copilot-work-runtime'],
    ['direct', 'Athena chat dispatch', 'POST /api/ai/chat', 'dispatch', 450, 'runtime', 'snfx-online'],
    ['agent', 'Agent Fabric API', 'Replies + SSE; durable tracking when needed', 'dispatch', 1050, 'runtime', 'agent-fabric-api'],
    ['talk', 'OpenClaw browser Talk', 'Optional WS /api/ai/openclaw/realtime relay', 'dispatch', 1650, 'voice', 'openclaw-talk-runtime'],
    ['browser', 'Browser task API', 'Approval, pause and takeover', 'dispatch', 2150, 'runtime', 'snfx-online'],
    ['local', 'LOCAL', 'Frost-owned model streaming', 'providers', 260, 'runtime', 'direct-runtime-path'],
    ['openai', 'OPENAI', 'Frost-owned model streaming', 'providers', 710, 'runtime', 'direct-runtime-path'],
    ['anthropic', 'ANTHROPIC', 'No website MCP tool loop', 'providers', 1160, 'runtime', 'direct-runtime-path'],
    ['hermes', 'HERMES', 'OpenAI-compatible provider', 'providers', 1610, 'runtime', 'direct-runtime-path'],
    ['openclaw', 'OPENCLAW', 'Agent owns orchestration / tools', 'providers', 2110, 'runtime', 'openclaw-agent-runtime'],
    ['ollama', 'Ollama', 'Local model inventory', 'backends', 240, 'runtime', 'ollama', 'ollama'],
    ['openai-api', 'OpenAI API', 'Metered; no automatic health call', 'backends', 560, 'runtime', 'cloud-inference'],
    ['anthropic-api', 'Anthropic API', 'Metered; no automatic health call', 'backends', 880, 'runtime', 'cloud-inference'],
    ['hermes-api', 'Hermes service', 'Authenticated model probe', 'backends', 1200, 'runtime', 'hermes'],
    ['gateway', 'Paired Gateway', 'Protocol handshake, not SPA', 'backends', 1520, 'runtime', 'openclaw-agent-runtime'],
    ['whisper', 'Whisper STT', 'Local transcription / partials', 'backends', 1840, 'voice', 'whisper', 'whisper'],
    ['xtts', 'XTTS voice', 'Local PCM; serialized synthesis', 'backends', 2160, 'voice', 'xtts', 'xtts'],
    ['policy', 'Frost capability filter', 'Granted namespaces; bounded calls', 'consumers', 350, 'tool', 'direct-runtime-path'],
    ['hub', 'MCP hub', 'Identified live registry', 'consumers', 950, 'tool', 'mcp-hub', 'mcpHub'],
    ['search', 'SearXNG search', 'Explicit opt-in; bounded context', 'consumers', 2150, 'data', null, 'searxng'],
    ...['postgres', 'ollama', 'homeassistant', 'media', 'signal', 'whatsapp']
      .map((name, index) => [name + '-tool', name, 'MCP upstream', 'tools', 180 + index * 255, 'tool', null, null, name]),
    ['network-tool', 'UniFi Network', 'GRID direct HTTPS API', 'tools', 1710, 'tool', 'unifi-direct'],
    ['protect-tool', 'UniFi Protect', 'GRID direct HTTPS API', 'tools', 1965, 'tool', 'unifi-direct'],
    ['native-ha', 'Native HA MCP', 'Direct native endpoint; not legacy hub proxy', 'tools', 2850, 'tool'],
    ['postgres', 'PostgreSQL', 'Tasks, events, chat and artifacts', 'state', 300, 'data', 'snfx-postgres'],
    ['rag', 'Site RAG', 'Site-wide, permission-filtered', 'state', 900, 'data', 'direct-runtime-path'],
    ['redis', 'Redis / BullMQ', 'Dispatch; not durable task truth', 'state', 1500, 'data', 'snfx-redis'],
    ['worker', 'Browser worker', 'Isolated execution', 'state', 2100, 'runtime'],
    ['browser-planner', 'Browser planner', 'Worker-owned model; not read by Grid', 'consumers', 2850, 'runtime'],
    ['unraid', 'Unraid compute', 'Host CPU / GPU telemetry', 'observability', 270, 'data'],
    ['synology', 'Synology', 'Storage / ingress telemetry', 'observability', 730, 'data'],
    ['loki', 'Loki', 'Container log-window evidence', 'observability', 1190, 'data', null, 'loki'],
    ['grafana', 'Grafana', 'Version and database health', 'observability', 1650, 'data', null, 'grafana'],
    ['alloy', 'Alloy', 'Log collection readiness', 'observability', 2110, 'data', null, 'alloy'],
    ['portainer', 'Portainer', 'Authorized read-only container inventory; application health measured separately', 'observability', 2430, 'data', 'system-portainer'],
    ['pgvector', 'pgvector', 'PostgreSQL vector extension; read-only Keeper capability evidence', 'state', 2400, 'data', 'system-pgvector'],
    ['apache-age', 'Apache AGE', 'PostgreSQL graph extension; read-only Keeper capability evidence', 'state', 2750, 'data', 'system-apache-age'],
    ['native-main', 'Frost Core / MAIN', 'One native reasoning identity; policy-filtered tools remain under OpenClaw admission', 'providers', 2420, 'runtime'],
    ['personas', 'Council personas', 'Context and expertise only; not separate agents, routes or tool grants', 'consumers', 1750, 'runtime', 'frost-personas'],
    ['native-forge', 'Native FORGE worker', 'Optional scoped execution handoff; full constraint acceptance pending', 'backends', 2500, 'runtime'],
    ['ha-control', 'HA control (pending)', 'Bridge unregistered / not deployed', 'consumers', 2500, 'runtime'],
    ['native-state', 'Native sessions / memory', 'Runtime-owned; not Athena chat storage', 'state', 2500, 'data'],
    ['vault', 'Canonical mirror', 'Read-only role-specific guidance', 'state', 2850, 'data'],
  ].map(([id, label, detail, layer, x, kind, binding, probe, upstream]) =>
    ({ id, label, detail, layer: routingLayerForNode({ id, layer }), x, kind, binding, probe, upstream,
      width: kind === 'tool' ? 224 : 330 })),
  edges: [
    ['frost', 'direct', 'stream', 'Direct request and streamed response'],
    ['frost', 'agent', 'stream', 'Task creation; SSE events and terminal reconciliation'],
    ['frost', 'talk', 'audio', 'WS /api/ai/openclaw/realtime; PCM input and output'],
    ['frost', 'whisper', 'audio', 'Browser voice transcription through Athena; separate from optional Talk relay'],
    ['frost', 'xtts', 'audio', 'Browser reply playback through Athena voice route; not native session storage'],
    ['frost', 'browser', 'request', 'Browser task creation and explicit controls'],
    ...['local', 'openai', 'anthropic', 'hermes', 'openclaw'].map(id =>
      ['direct', id, 'stream', 'Explicit provider dispatch: ' + id + '; no silent fallback']),
    ['local', 'ollama', 'stream', 'Local model stream'],
    ['openai', 'openai-api', 'stream', 'OpenAI model stream'],
    ['anthropic', 'anthropic-api', 'stream', 'Anthropic model stream'],
    ['hermes', 'hermes-api', 'stream', 'Hermes model stream'],
    ['openclaw', 'gateway', 'request', 'Paired Gateway agent protocol'],
    ['gateway', 'native-main', 'request', 'Frost answers directly; native delegation only when useful'],
    ['personas', 'native-main', 'data', 'Council lenses add context within Frost Core; no separate reasoning identity or tool authority'],
    ['native-main', 'native-forge', 'request', 'sessions_spawn(agentId: forge, task); full constraints required; end-to-end acceptance pending'],
    ['native-main', 'ha-control', 'request', 'Pending native admission bridge; no active general HA control path'],
    ['gateway', 'native-state', 'data', 'Native transcripts and workspace memory; separate ownership from Athena chat'],
    ['vault', 'native-main', 'data', 'Read-only canonical sources; role-specific projection'],
    ['vault', 'native-forge', 'data', 'Read-only canonical sources; role-specific projection'],
    ...['local', 'openai', 'hermes'].map(id =>
      [id, 'policy', 'tool', 'Website MCP if enabled for ' + id]),
    ['direct', 'search', 'request', 'Optional bounded web search'],
    ...['local', 'openai', 'anthropic', 'hermes'].map(id =>
      ['search', id, 'data', 'Bounded search context enriches the selected provider turn']),
    ['direct', 'rag', 'request', 'Optional site knowledge retrieval with visibility checks and citations'],
    ['postgres', 'pgvector', 'data', 'PostgreSQL extension and vector storage capability'],
    ['postgres', 'apache-age', 'data', 'PostgreSQL graph extension capability'],
    ['frost', 'postgres', 'data', 'Owner-scoped saved chat and New chat boundary'],
    ['agent', 'postgres', 'data', 'Durable task, event, approval and artifact records'],
    ['agent', 'redis', 'data', 'Queue dispatch; failure becomes durable failed task'],
    ['agent', 'openclaw', 'request', 'Dispatch worker runs the paired agent via BullMQ'],
    ['openclaw', 'agent', 'request', 'Result, cancellation and opt-in approval events'],
    ['agent', 'scout', 'request', 'Dispatch to the configured Copilot work runtime'],
    ['boards', 'agent', 'request', 'Read persisted task status'],
    ['openclaw', 'boards', 'data', 'Life-board publisher; life keys only'],
    ['scout', 'boards', 'data', 'Independent work-board ingest'],
    ['talk', 'whisper', 'audio', 'PCM to local Whisper; partial transcripts'],
    ['talk', 'openclaw', 'request', 'Committed transcript; whole agent response'],
    ['talk', 'xtts', 'audio', 'Whole reply synthesis; PCM returned to browser'],
    ['browser', 'worker', 'request', 'Private worker API with approval and takeover'],
    ['worker', 'browser-planner', 'request', 'Separate worker planner configuration; not inherited from native/Athena default'],
    ['policy', 'hub', 'tool', 'Granted namespaces; Home Assistant mutations excluded'],
    ...['postgres', 'ollama', 'media', 'signal', 'whatsapp'].map(name =>
      ['gateway', name + '-tool', 'tool', 'Native per-server MCP connection; not the aggregate hub; per-agent admission required']),
    ['gateway', 'native-ha', 'tool', 'Native configured direct HA MCP endpoint; not a general control grant'],
    ['gateway', 'ollama', 'stream', 'Native configured model provider; independent of Athena and worker model defaults'],
    ['rag', 'postgres', 'data', 'Visibility-filtered site knowledge vectors'],
    ['alloy', 'loki', 'data', 'Collected logs'],
    ['grafana', 'loki', 'request', 'Log data source'],
    ...['postgres', 'ollama', 'homeassistant', 'media', 'signal', 'whatsapp']
      .map(name => ['hub', name + '-tool', 'tool', 'Namespaced MCP upstream: ' + name]),
    ...['network', 'protect'].map(name => ['gateway', name + '-tool', 'tool', 'GRID direct API; no hub']),
  ].map(([from, to, kind, label]) => ({ from, to, kind, label })),
};
for (const node of ROUTING.nodes) {
  const layer = ROUTING.layers.find(item => item.id === node.layer);
  node.y = layer.y + 65;
  node.z = layer.z;
  node.width = node.layer === 'tools' ? 224 : node.layer === 'backends' ? 284 : 330;
}

// ---------------------------------------------------------------------------
// The binding table: node id -> where its dot's evidence comes from.
//
// Every id here is stamped into now.html as data-arch-node. The renderer draws
// a dot only for ids that appear in BOTH places, so a typo in either direction
// produces a missing dot rather than a silently wrong one.
//
// Four kinds carry evidence:
//   self        - this process answered, therefore this process is up
//   http        - a configured server-side health probe
//   mcpUpstream - mcp-hub's own opinion of one of its nine upstreams
//   loki        - the container emitted logs inside a short window
//
// The fifth, `none`, is the honest answer for a node we cannot measure, and it
// carries the reason so the page can say WHY it does not know rather than just
// showing grey. A `none` binding also records a decommissioned service without
// inventing a health verdict. Other `none` entries refuse to invent a probe:
// guessing a health path for a service whose success response was never
// observed produces a 404, and a 404 renders as `down`. That would be this
// page manufacturing a fault in a machine that is running perfectly.
// ---------------------------------------------------------------------------

const NODE_BINDINGS = {
  // --- Browser / frontend --------------------------------------------------
  'snfx-public-site': { kind: 'self' },
  'frost-command-center': {
    kind: 'self',
    note: 'A feature flag inside Athena, not a separate service.',
  },
  'agent-fabric-api': {
    kind: 'self',
    note: 'Authenticated task, runtime, capability, event and artifact APIs in Athena.',
  },
  'agent-fabric-store': {
    kind: 'loki',
    container: 'snfx-postgres',
    note: 'PostgreSQL is authoritative for tasks, runs, events, artifacts, handoffs and approvals.',
  },
  'agent-dispatch-queue': {
    kind: 'loki',
    container: 'snfx-redis',
    note: 'BullMQ carries dispatch jobs. A queue outage creates a durable failed task rather than a success response.',
  },
  'direct-runtime-path': {
    kind: 'static',
    state: 'implemented',
    reason: 'implemented-path',
    note: 'Local, OpenAI, Anthropic and Hermes stream through Frost. MCP tools are filtered by capability profile. An owner-scoped PostgreSQL thread remains active across reloads until explicit New chat and is resumed from the expandable Chats drawer with its mode/provider state.',
  },
  'openclaw-agent-runtime': {
    kind: 'loki',
    container: 'openclaw',
    note: 'OpenClaw owns orchestration and tools. Frost uses the paired Gateway protocol and propagates cancellation.',
  },
  'openclaw-talk-runtime': {
    kind: 'none',
    reason: 'configuration-fact',
    note: 'Browser relay enablement comes from effective Athena configuration, not Gateway logs or process health. Native Talk configuration and session storage are separate from browser voice.',
  },
  'copilot-work-runtime': {
    kind: 'static',
    state: 'standby',
    reason: 'transport-not-verified',
    note: 'Copilot is the presentation name. Legacy Scout URLs, tokens, keys and board records remain valid compatibility aliases.',
  },
  'agent-approval-gate': {
    kind: 'static',
    state: 'implemented',
    reason: 'implemented-path',
    note: 'Approval decisions are durable and audited. No adapter may claim approval support unless it implements it.',
  },
  'openclaw-board-publisher': {
    kind: 'loki',
    container: 'openclaw',
    note: 'The OpenClaw plugin publishes only the existing *-life tabs. Scout remains the independent producer for work-side board keys.',
  },
  'admin-myspace': { kind: 'self' },
  'open-webui': {
    kind: 'none',
    reason: 'decommissioned',
    note: 'Open WebUI was removed before 2026-10-09. Retained as a historical binding, not a current frontend or health measurement.',
  },
  'openclaw-console': { kind: 'http', probe: 'openclawHttp' },
  'scout-work': {
    kind: 'none',
    reason: 'outside-measured-network',
    note: 'Windows endpoints and Cloud PCs. Not on either NAS, not in the log plane, not reachable from this container.',
  },
  'arr-uis': { kind: 'loki', containers: ['sonarr', 'radarr', 'prowlarr', 'bazarr', 'profilarr-v2'] },

  // --- snfx-online ---------------------------------------------------------
  'snfx-online': { kind: 'self' },
  'snfx-redis': { kind: 'loki', container: 'snfx-redis' },
  'snfx-postgres': { kind: 'loki', container: 'snfx-postgres' },
  'voice-telemetry': {
    kind: 'none',
    reason: 'not-a-service',
    note: 'Rows in the logs table. Its health is snfx-postgres\u2019s health.',
  },

  // --- GPU / inference -----------------------------------------------------
  whisper: { kind: 'http', probe: 'whisper' },
  xtts: { kind: 'http', probe: 'xtts' },
  kokoro: {
    kind: 'loki',
    container: 'voice-kokoro-tts',
    note: 'Log plane only. Kokoro\u2019s health path was never observed returning success, so there is no HTTP probe for it — a guessed path would 404 and report a working fallback as broken. Home Assistant now has it configured as a TTS entity, but no Assist pipeline references it: a real, wired fallback that nothing currently calls. That is neither "active" nor "unused", and the dot deliberately does not claim either.',
  },
  ollama: { kind: 'http', probe: 'ollama' },
  hermes: { kind: 'loki', container: 'hermes' },
  openclaw: { kind: 'loki', container: 'openclaw' },

  // --- MCP & tools ---------------------------------------------------------
  'mcp-proxies': {
    kind: 'loki',
    containers: [
      'mcp-proxy-postgres', 'mcp-proxy-ollama',
      'mcp-proxy-homeassistant', 'mcp-proxy-signal', 'mcp-proxy-whatsapp',
      'mcp-proxy-media',
    ],
  },
  'mcp-hub': { kind: 'http', probe: 'mcpHub' },
  mcpo: {
    kind: 'none',
    reason: 'decommissioned',
    note: 'MCPO was removed on 2026-10-09 after its last external consumer, frost-linkwatch, switched to direct per-service MCP proxy probes. No live health or log probe is assigned.',
  },
  'openclaw-hub': {
    kind: 'none',
    reason: 'configuration-fact',
    note: 'OpenClaw has one Streamable HTTP MCP server named hub. Its per-agent tools.allow and tools.deny policies still apply after transport consolidation.',
  },
  'scout-runtime': { kind: 'none', reason: 'outside-measured-network' },
  'scout-mcp-servers': { kind: 'none', reason: 'outside-measured-network' },

  // --- External / cloud ----------------------------------------------------
  'cloud-inference': {
    kind: 'none',
    reason: 'probe-would-cost-money',
    note: 'Anthropic, OpenAI and Azure Speech bill per call and need live keys. A status dot is not worth a metered request on every page load.',
  },

  // --- Data & ingress ------------------------------------------------------
  'unifi-gateway': {
    kind: 'none',
    reason: 'direct-api-on-demand',
    note: 'GRID reads the console directly on demand. MCP hub readiness does not measure this integration.',
  },
  'unifi-direct': { kind: 'none', reason: 'direct-api-on-demand',
    note: 'Authenticated native GRID read receipts carry current evidence; this page does not poll the console.' },
  wireguard: { kind: 'static', state: 'implemented', reason: 'configuration-fact',
    note: 'Existing VPN confirmed by the owner; no tunnel or peer-health probe is configured.' },
  'reverse-proxy': {
    kind: 'none',
    reason: 'not-reachable-from-container',
    note: 'TLS termination on the Synology. This container has never been shown to reach it, so nothing is claimed.',
  },
  'port80-forward': {
    kind: 'none',
    reason: 'configuration-fact',
    note: 'A known defect in a forwarding rule. It is a standing fact, not a fluctuating state.',
  },
  storage: {
    kind: 'none',
    reason: 'no-verified-health-path',
    note: 'The volumes are real and in constant use, but nothing here has ever probed the DSM API, so there is no reading to report.',
  },
  'arr-stack': { kind: 'loki', containers: ['sonarr', 'radarr', 'prowlarr', 'bazarr', 'profilarr-v2', 'sabnzbd'] },
  'home-assistant': {
    kind: 'none',
    reason: 'native-ha-health-not-observed',
    note: 'The configured read-only Home Assistant telemetry endpoint supplies API health. Hub membership and native per-agent admission are separate facts.',
  },
  'synology-consequence': {
    kind: 'none',
    reason: 'editorial',
    note: 'An argument about blast radius, not a component.',
  },
};

NODE_BINDINGS['frost-personas'] = {
  kind: 'static',
  state: 'implemented',
  reason: 'implemented-path',
  note: 'Council personas provide expertise and presentation within Frost Core; they do not route tasks or grant tools.',
};

const DIRECT_HEALTH_BINDINGS = {
  protect: 'protect-recorder-health',
  'network-tool': 'network-api-health',
  'protect-tool': 'protect-api-health',
};
for (const binding of Object.values(DIRECT_HEALTH_BINDINGS)) {
  NODE_BINDINGS[binding] = { kind: 'none', reason: 'direct-api-on-demand',
    note: 'Current evidence requires its own authenticated health receipt; sibling API status is not evidence.' };
}
function projectDirectHealthBindings(graph) {
  for (const node of graph.nodes) {
    if (Object.hasOwn(DIRECT_HEALTH_BINDINGS, node.id)) node.binding = DIRECT_HEALTH_BINDINGS[node.id];
  }
  return graph;
}

let cachedTabs = null;

for (const node of ROUTING.nodes) {
  if (!node.probe && !node.upstream) continue;
  node.binding = 'routing-' + node.id;
  NODE_BINDINGS[node.binding] = node.upstream
    ? { kind: 'mcpUpstream', name: node.upstream }
    : { kind: 'http', probe: node.probe };
}
for (const node of COMPONENTS) {
  if (node.binding) continue;
  NODE_BINDINGS['system-' + node.id] = node.upstream
    ? { kind: 'mcpUpstream', name: node.upstream }
    : node.probe ? { kind: 'http', probe: node.probe }
      : node.container || node.logNames ? { kind: 'loki', containers: node.logNames || [node.container] }
        : { kind: 'none', reason: 'no-verified-health-path' };
}

function endpointOrigin(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
}

function readTabs() {
  if (cachedTabs) return cachedTabs;
  cachedTabs = TABS.map((t) => ({
    id: t.id,
    label: t.label,
    icon: t.icon,
    html: fs.readFileSync(path.join(TABS_DIR, t.file), 'utf8'),
  }));
  return cachedTabs;
}

function getTopology(runtime = {}) {
  const snap = runtime.snapshot;
  const hub = snap?.probes?.mcpHub;
  let instance = runtime.instance;
  if (instance) {
    instance = structuredClone(instance);
    if (runtime.configuration?.providers?.openclaw?.configured === true
        && !instance.system.nodes.some(node => node.id === 'native-browser')) {
      instance.system.nodes.push(structuredClone(COMPONENTS.find(node => node.id === 'native-browser')));
      instance.system.edges.push(
        { from: 'gateway', to: 'native-browser', kind: 'tool', label: 'Native session-owned Browser dashboard' },
        { from: 'native-browser', to: 'frost', kind: 'stream', label: 'Owned dashboard and live viewer frames' },
      );
    }
    if (instance.system.nodes.some(node => node.id === 'postgres')) {
      for (const id of ['pgvector', 'apache-age']) {
        if (!instance.system.nodes.some(node => node.id === id)) {
          instance.system.nodes.push(structuredClone(COMPONENTS.find(node => node.id === id)));
          instance.system.edges.push({ from: 'postgres', to: id, kind: 'data',
            label: 'PostgreSQL extension; read-only Keeper capability report' });
        }
      }
    }
    for (const id of ['pgvector', 'apache-age', 'portainer', 'personas']) {
      const parentPresent = id === 'personas'
        ? instance.routing.nodes.some(node => node.id === 'native-main')
        : instance.system.nodes.some(node => node.id === id);
      if (!parentPresent || instance.routing.nodes.some(node => node.id === id)) continue;
      instance.routing.nodes.push(structuredClone(ROUTING.nodes.find(node => node.id === id)));
    }
    for (const edge of ROUTING.edges.filter(edge =>
      ['pgvector', 'apache-age'].includes(edge.to) || edge.from === 'personas')) {
      if (instance.routing.nodes.some(node => node.id === edge.from)
          && instance.routing.nodes.some(node => node.id === edge.to)
          && !instance.routing.edges.some(item => item.from === edge.from && item.to === edge.to)) {
        instance.routing.edges.push({ ...edge });
      }
    }
    const platformTabs = readTabs();
    instance.tabs = instance.tabs || [];
    if (!instance.tabs.some(tab => tab.id === 'ollama')) {
      instance.tabs.push(structuredClone(platformTabs.find(tab => tab.id === 'ollama')));
    }
    for (const tab of instance.tabs || []) {
      const starts = tab.html.split('<!-- architecture-alignment:start -->').length - 1;
      const ends = tab.html.split('<!-- architecture-alignment:end -->').length - 1;
      if (starts !== ends || starts > 1
          || starts && !/<!-- architecture-alignment:start -->[\s\S]*?<!-- architecture-alignment:end -->/.test(tab.html)) {
        throw new Error('Ambiguous Architecture platform amendment: ' + tab.id);
      }
      const body = tab.html.replace(/\r\n/g, '\n')
        .replace(/<!-- architecture-alignment:start -->[\s\S]*?<!-- architecture-alignment:end -->/g, '').trim();
      const hash = createHash('sha256').update(body).digest('hex');
      if (tab.id === 'proposed') {
        if (SHIPPED_TAB_REVISIONS.proposed.includes(hash)) {
          const limits = platformTabs.find(item => item.id === 'agent-fabric').html.match(
            /<!-- fabric-constraints:start -->[\s\S]*?<!-- fabric-constraints:end -->/);
          if (!limits) throw new Error('Missing Architecture fabric constraints');
          tab.html = limits[0];
        } else {
          tab.html = body;
        }
        continue;
      }
      if (tab.id === 'ollama' || SHIPPED_TAB_REVISIONS[tab.id]?.includes(hash)) {
        tab.html = platformTabs.find(item => item.id === tab.id).html;
      }
      if (!['flow', 'evidence', 'agent-fabric'].includes(tab.id)) continue;
      const block = /<!-- architecture-alignment:start -->[\s\S]*?<!-- architecture-alignment:end -->/g;
      const amendment = platformTabs.find(item => item.id === tab.id)?.html.match(
        /<!-- architecture-alignment:start -->[\s\S]*?<!-- architecture-alignment:end -->/);
      if (!amendment) throw new Error('Missing Architecture platform amendment: ' + tab.id);
      if (tab.html.includes('<!-- architecture-alignment:start -->')) {
        const matches = [...tab.html.matchAll(block)];
        if (matches.length !== 1) throw new Error('Ambiguous Architecture platform amendment: ' + tab.id);
        tab.html = tab.html.replace(block, () => amendment[0]);
      } else {
        tab.html += '\n' + amendment[0];
      }
    }
    const constraints = instance.tabs.filter(tab => tab.id === 'proposed');
    let fabric = instance.tabs.find(tab => tab.id === 'agent-fabric');
    if (constraints.length && !fabric) {
      fabric = structuredClone(platformTabs.find(tab => tab.id === 'agent-fabric'));
      instance.tabs.splice(instance.tabs.indexOf(constraints[0]), 0, fabric);
    }
    if (fabric) {
      fabric.label = 'Fabric & Constraints';
      for (const tab of constraints) {
        if (tab.html && !fabric.html.includes(tab.html)) fabric.html += '\n' + tab.html;
      }
    }
    instance.tabs = instance.tabs.filter(tab => tab.id !== 'proposed');
    instance.tabs = instance.tabs.filter(tab => tab.id !== 'actions');
    instance.tabs.splice(Math.min(2, instance.tabs.length), 0,
      structuredClone(platformTabs.find(tab => tab.id === 'actions')));
    if (!instance.tabs.some(tab => tab.id === 'graph-explorer')) {
      instance.tabs.push(structuredClone(platformTabs.find(tab => tab.id === 'graph-explorer')));
    }
  }
  if (instance?.profile === 'generic') {
    const origins = runtime.configuration?.origins || {};
    const configured = COMPONENTS.filter(node => origins[node.id]
      || node.id === 'hub' && runtime.configuration?.hubCandidates?.length);
    for (const node of configured) {
      if (instance.system.nodes.some(item => item.id === node.id)) continue;
      const configuredNode = { ...node, container: null, logNames: undefined };
      instance.system.nodes.push(configuredNode);
      instance.routing.nodes.push({ ...configuredNode });
    }
  }
  const system = projectConfiguration(buildSystem(
    snap?.loki?.ok ? snap.loki.containers : null, snap?.loki?.hosts || null,
    hub?.state === 'live' ? hub.detail?.upstreams : null, instance || null,
    snap?.discovery?.nodes || [],
  ), runtime.configuration);
  const routing = projectConfiguration(structuredClone(instance?.routing || ROUTING), runtime.configuration);
  routing.nodes = routing.nodes.map(node => {
    const projected = Number.isFinite(node.x) ? node
      : { ...node, ...system.nodes.find(item => item.id === node.id) };
    return { ...projected, layer: routingLayerForNode(projected) };
  });
  routing.layers = ROUTING_LAYERS;
  const dynamic = system.nodes.filter(node => node.discovered || node.registryDiscovered || node.inventoryDiscovered || node.manual);
  for (const node of dynamic) {
    if (routing.nodes.some(item => item.id === node.id)) continue;
    routing.nodes.push({ ...node, layer: 'integrations' });
  }
  const routingIds = new Set(routing.nodes.map(node => node.id));
  const dynamicIds = new Set(dynamic.map(node => node.id));
  for (const edge of system.edges) {
    if (!(dynamicIds.has(edge.from) || dynamicIds.has(edge.to))
        || !routingIds.has(edge.from) || !routingIds.has(edge.to)
        || routing.edges.some(item => item.from === edge.from && item.to === edge.to && item.kind === edge.kind)) continue;
    routing.edges.push({ ...edge });
  }
  // Migrated catalogues share unifi-direct for distinct targets. Separate the
  // live evidence keys without rewriting the instance's stored descriptions.
  for (const graph of [system, routing]) projectDirectHealthBindings(graph);
  layoutRoutingGraph(routing);
  const revision = snap?.revision || null;
  const discovery = snap?.discovery || null;
  return {
    revision,
    discovery,
    runtime: {
      appVersion: runtime.appVersion || null,
      nodeVersion: runtime.nodeVersion || null,
    },
    tabs: (instance?.tabs || readTabs()).map(tab => ({ ...tab, revision })),
    routing,
    system,
    configuration: runtime.configuration || null,
    // Sent so the renderer can show a node's "why there is no dot here" note
    // without shipping a second copy of the binding table in browser code.
    notes: runtime.instance?.notes || Object.fromEntries(
      Object.entries(NODE_BINDINGS)
        .filter(([, b]) => b.note)
        .map(([id, b]) => [id, b.note]),
    ),
  };
}

// Strip mcp-hub's upstream URLs before anything leaves the process.
//
// The route is behind requireAuth, so this is not the only thing standing
// between those addresses and the internet. It is here because the renderer has
// no use for them, and an internal URL that is never sent cannot be leaked by
// the next person who adds a debug panel.
function safeUpstreams(detail) {
  if (!detail || !Array.isArray(detail.upstreams)) return [];
  return detail.upstreams.map((u) => ({
    name: u.name,
    cluster: u.cluster,
    transport: u.transport,
    state: u.state,
    tools: u.tools,
    retired: RETIRED_UPSTREAMS.has(u.name),
  }));
}

function describeSnapshot(snapshot, configuration = null, topology = null) {
  const now = Date.now();
  const snap = snapshot || null;

  const nodes = {};
  for (const [id, binding] of Object.entries(NODE_BINDINGS)) {
    const resolved = architectureStatus.resolveNodeStatus(binding, snap);
    if (resolved) nodes[id] = resolved;
  }
  const relay = configuration?.voice?.browserTalkEnabled;
  nodes['openclaw-talk-runtime'] = {
    state: relay === true ? 'implemented' : relay === false ? 'disabled' : 'unknown',
    source: 'configuration',
    reason: relay === true ? 'browser-relay-enabled' : relay === false ? 'browser-relay-disabled' : 'not-checked',
  };
  const hub = snap?.probes?.mcpHub;
  const hubDetail = hub?.state === 'live' ? hub.detail : null;
  const system = projectDirectHealthBindings(topology?.system || projectConfiguration(buildSystem(
    snap?.loki?.ok ? snap.loki.containers : null, snap?.loki?.hosts || null,
    hubDetail?.upstreams || null), configuration));
  for (const node of system.nodes.filter(node => node.discovered || node.registryDiscovered)) {
    nodes[node.binding] = architectureStatus.resolveNodeStatus(node.upstream
      ? { kind: 'mcpUpstream', name: node.upstream } : { kind: 'loki', container: node.container }, snap);
  }
  for (const node of system.nodes.filter(node => node.inventoryDiscovered || node.manual)) {
    nodes[node.binding] = { state: 'unknown', badge: node.manual ? 'unmeasured' : 'inventoried',
      source: node.manual ? 'instance-overlay' : 'inventory', observedAt: node.observedAt || null,
      reason: node.manual ? 'manual-description-not-health' : 'inventoried-not-health-checked' };
  }
  const inventory = system.nodes.filter(node => node.inventoryDiscovered);
  for (const node of system.nodes) {
    const previous = nodes[node.binding];
    if (!previous || ['loki', 'none', 'inventory'].includes(previous.source)) {
      const container = require('./portainer').containerEvidence(node, inventory);
      if (container) nodes[node.binding] = container;
    }
    if (snap?.health?.[node.id]) nodes[node.binding] = snap.health[node.id];
  }
  for (const node of system.nodes.filter(node => ['disabled', 'standby', 'unknown'].includes(node.routeState))) {
    if (nodes[node.binding]?.state === node.routeState) continue;
    nodes[node.binding] = { state: node.routeState, source: 'configuration', reason: node.routeReason };
  }
  if (topology) {
    const bindings = new Set([...topology.system.nodes, ...topology.routing.nodes].map(node => node.binding));
    for (const id of Object.keys(nodes)) {
      if (!bindings.has(id)) delete nodes[id];
    }
  }

  // No snapshot means no sweep has ever completed. Everything above is already
  // `unknown` by that path; what matters here is that checkedAt is null rather
  // than `now`, so the page says "never checked" instead of "checked 0 minutes
  // ago", which would be a fresh-looking label on no data at all.
  if (!snap) {
    return {
      revision: null,
      discovery: null,
      checkedAt: null,
      ageMs: null,
      stale: true,
      ttlMs: architectureStatus.DEFAULT_TTL_MS,
      nodes,
      system,
      live: null,
      loki: { ok: false, reason: 'never-checked', windowMs: null, containerCount: null },
    };
  }

  const xtts = snap.probes && snap.probes.xtts;
  const ollama = snap.probes && snap.probes.ollama;

  const ageMs = now - snap.checkedAt;
  if (ageMs >= architectureStatus.DEFAULT_TTL_MS) {
    for (const node of Object.values(nodes)) {
      if (['live', 'implemented'].includes(node.state) && !['self', 'static', 'configuration'].includes(node.source)) {
        node.state = 'stale';
        node.badge = 'stale';
        node.reason = 'stale-reading';
      }
    }
  }

  return {
    revision: snap.revision || null,
    hubOrigin: endpointOrigin(snap.hubOrigin),
    discovery: snap.discovery || null,
    checkedAt: snap.checkedAt,
    ageMs,
    stale: ageMs >= architectureStatus.DEFAULT_TTL_MS,
    ttlMs: architectureStatus.DEFAULT_TTL_MS,
    nodes,
    system,
    // Each live figure is null when its source did not answer, never 0 and
    // never a stale static value substituted for a missing measurement.
    live: {
      toolsExposed: hubDetail ? hubDetail.toolsExposed : null,
      upstreamsReady: hubDetail ? hubDetail.upstreamsReady : null,
      upstreamsTotal: hubDetail ? hubDetail.upstreamsTotal : null,
      registryVersion: hubDetail ? hubDetail.registryVersion : null,
      upstreams: safeUpstreams(hubDetail),
      speakers: xtts && xtts.state === 'live' && xtts.detail && Array.isArray(xtts.detail.speakers)
        ? xtts.detail.speakers
        : null,
      models: ollama && ollama.state === 'live' && ollama.detail && Array.isArray(ollama.detail.models)
        ? ollama.detail.models
        : null,
      containers: snap.loki && snap.loki.ok ? snap.loki.containers.length : null,
    },
    loki: {
      ok: !!(snap.loki && snap.loki.ok),
      reason: snap.loki ? snap.loki.reason : 'never-checked',
      windowMs: snap.loki ? snap.loki.windowMs : null,
      containerCount: snap.loki && snap.loki.ok ? snap.loki.containers.length : null,
      hostReason: snap.loki?.hostReason || 'not-measured',
    },
    probes: Object.fromEntries(
      Object.entries(snap.probes || {}).map(([id, p]) => [id, {
        state: p.state,
        reason: p.reason,
        label: p.label,
        weak: !!p.weak,
        verifiedOn: p.verifiedOn,
        status: Number.isFinite(p.status) ? p.status : null,
        latencyMs: Number.isFinite(p.latencyMs) ? p.latencyMs : null,
        ...(id === 'grafana' && p.detail ? {
          detail: { version: p.detail.version, database: p.detail.database },
        } : {}),
      }]),
    ),
  };
}

module.exports = {
  getTopology,
  describeSnapshot,
  NODE_BINDINGS,
  TABS,
  endpointOrigin,
};
