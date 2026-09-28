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
// The diagram is a map of the inside of the house. Across the five tab files
// next to this one there are 21 occurrences of a private dotted quad —
// 192.168.1.5 and friends — plus internal port numbers for every service.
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
// it is preceded by start-of-string, `//`, `@`, or whitespace. The wiring
// diagram in flow.html labels its boxes as SVG text — `>192.168.1.5:10001<` —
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

const architectureStatus = require('../architectureStatus');

const TABS_DIR = path.join(__dirname, 'tabs');

const TABS = [
  { id: 'now', label: 'Current', icon: '◉', file: 'now.html' },
  { id: 'flow', label: 'Routing & tool flow', icon: '⇄', file: 'flow.html' },
  { id: 'agent-fabric', label: 'Agent fabric', icon: '⌘', file: 'agent-fabric.html' },
  { id: 'framework', label: 'Layered framework', icon: '▱', file: 'framework.html' },
  { id: 'proposed', label: 'Active constraints', icon: '!', file: 'proposed.html' },
  { id: 'evidence', label: 'Status sources', icon: '✓', file: 'evidence.html' },
];

// Diagram content stays behind the same authenticated boundary as the tabs.
// Positions are diagram coordinates, not physical distances or health readings.
const ROUTING = {
  nodes: [
    ['frost', 'Frost chat', 'Owner-scoped conversations', 140, 80, 'surface'],
    ['boards', 'Command Centre', 'Tasks and work / life boards', 390, 80, 'surface'],
    ['webui', 'Open WebUI', 'Separate chat frontend', 640, 80, 'surface'],
    ['scout', 'Scout / Copilot', 'Work-side board producer', 890, 80, 'surface'],
    ['direct', 'Direct', 'Streaming model turn', 140, 240, 'runtime'],
    ['agent', 'Agent Fabric', 'Durable tasks + SSE', 390, 240, 'runtime'],
    ['talk', 'OpenClaw Talk', 'Authenticated audio relay', 640, 240, 'voice'],
    ['browser', 'Browser tasks', 'Approval and takeover', 890, 240, 'runtime'],
    ['providers', 'Model providers', 'Local, cloud and Hermes', 140, 400, 'runtime'],
    ['openclaw', 'OpenClaw Gateway', 'Paired agent + runtime tools', 390, 400, 'runtime'],
    ['whisper', 'Whisper', 'Local speech transcription', 640, 400, 'voice'],
    ['worker', 'Browser worker', 'Isolated browser execution', 890, 400, 'runtime'],
    ['policy', 'Capability policy', 'Direct MCP catalogue filter', 140, 560, 'tool'],
    ['postgres', 'PostgreSQL', 'Tasks, events, chats, artifacts', 390, 560, 'data'],
    ['xtts', 'XTTS', 'Local PCM voice output', 640, 560, 'voice'],
    ['mcpo', 'mcpo', 'MCP to OpenAPI bridge', 890, 560, 'tool'],
    ['search', 'SearXNG search', 'Opt-in, deadline-bounded', 140, 720, 'data'],
    ['hub', 'MCP hub', 'Shared namespaced catalogue', 390, 720, 'tool'],
    ['rag', 'Site RAG', 'Permission-filtered blog sources', 640, 720, 'data'],
    ['redis', 'Redis / BullMQ', 'Dispatch, not task truth', 890, 720, 'data'],
    ['searxng-tool', 'searxng', 'Search tools', 140, 900, 'tool'],
    ['postgres-tool', 'postgres', 'Data tools', 390, 900, 'tool'],
    ['ollama-tool', 'ollama', 'Model tools', 640, 900, 'tool'],
    ['homeassistant-tool', 'homeassistant', 'Home state and control', 890, 900, 'tool'],
    ['media-tool', 'media', 'Plex and media services', 140, 1060, 'tool'],
    ['signal-tool', 'signal', 'Messaging tools', 390, 1060, 'tool'],
    ['whatsapp-tool', 'whatsapp', 'Messaging tools', 640, 1060, 'tool'],
    ['network-tool', 'network', 'UniFi Network', 890, 1060, 'tool'],
    ['protect-tool', 'protect', 'UniFi Protect', 890, 1220, 'tool'],
  ].map(([id, label, detail, x, y, kind]) => ({ id, label, detail, x, y, kind })),
  edges: [
    ['frost', 'direct', 'stream', 'Direct request and streamed response'],
    ['frost', 'agent', 'stream', 'Task creation; SSE events and terminal reconciliation'],
    ['frost', 'talk', 'audio', 'WS /api/ai/openclaw/realtime; PCM input and output'],
    ['frost', 'browser', 'request', 'Browser task creation and explicit controls'],
    ['direct', 'providers', 'stream', 'Selected provider; no silent provider fallback'],
    ['direct', 'policy', 'tool', 'MCP-enabled Local, OpenAI and Hermes only'],
    ['direct', 'search', 'request', 'Optional bounded web search'],
    ['direct', 'rag', 'request', 'Optional blog retrieval with visibility checks and citations'],
    ['frost', 'postgres', 'data', 'Owner-scoped saved chat and New chat boundary'],
    ['agent', 'postgres', 'data', 'Durable task, event, approval and artifact records'],
    ['agent', 'redis', 'data', 'Queue dispatch; failure becomes durable failed task'],
    ['redis', 'openclaw', 'request', 'Application dispatch worker runs the paired agent'],
    ['openclaw', 'agent', 'request', 'Result, cancellation and opt-in approval events'],
    ['boards', 'agent', 'request', 'Read persisted task status'],
    ['openclaw', 'boards', 'data', 'Life-board publisher; life keys only'],
    ['scout', 'boards', 'data', 'Independent work-board ingest'],
    ['talk', 'whisper', 'audio', 'PCM to local Whisper; partial transcripts'],
    ['talk', 'openclaw', 'request', 'Committed transcript; whole agent response'],
    ['talk', 'xtts', 'audio', 'Whole reply synthesis; PCM returned to browser'],
    ['browser', 'worker', 'request', 'Private worker API with approval and takeover'],
    ['policy', 'hub', 'tool', 'Granted namespaces; Home Assistant mutations excluded'],
    ['openclaw', 'hub', 'tool', 'Runtime-owned per-agent allow / deny policy'],
    ['webui', 'mcpo', 'tool', 'OpenAPI tool bridge; not Frost capability policy'],
    ['webui', 'providers', 'request', 'Separate frontend uses local Ollama'],
    ...['searxng', 'postgres', 'ollama', 'homeassistant', 'media', 'signal', 'whatsapp', 'network', 'protect']
      .map(name => ['hub', name + '-tool', 'tool', 'Namespaced MCP upstream: ' + name]),
    ...['searxng', 'postgres', 'ollama', 'homeassistant', 'media', 'signal', 'whatsapp']
      .map(name => ['mcpo', name + '-tool', 'tool', 'Open WebUI bridge: ' + name]),
  ].map(([from, to, kind, label]) => ({ from, to, kind, label })),
};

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
// showing grey. Every `none` below is a deliberate refusal to invent a probe:
// guessing a health path for a service whose success response was never
// observed produces a 404, and a 404 renders as `down`. That would be this
// page manufacturing a fault in a machine that is running perfectly.
// ---------------------------------------------------------------------------

const NODE_BINDINGS = {
  // --- Browser / frontend --------------------------------------------------
  'snfx-public-site': { kind: 'self' },
  'frost-command-center': {
    kind: 'self',
    note: 'A feature flag inside snfx-online, not a separate service.',
  },
  'agent-fabric-api': {
    kind: 'self',
    note: 'Authenticated task, runtime, capability, event and artifact APIs in snfx-online.',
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
    kind: 'loki',
    container: 'openclaw',
    note: 'Native Talk uses local XTTS. Browser Talk uses the authenticated SNFX WebSocket relay, local Whisper partials, paired OpenClaw agent turns, local XTTS PCM output, and sustained-speech interruption with generation-safe cancellation.',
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
    reason: 'no-verified-health-path',
    note: 'Never answered a probe we have verified, and no container label for it appeared in the log plane. Two absences are not a fault, so it stays unknown.',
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
      'mcp-proxy-searxng', 'mcp-proxy-postgres', 'mcp-proxy-ollama',
      'mcp-proxy-homeassistant', 'mcp-proxy-signal', 'mcp-proxy-whatsapp',
      'mcp-proxy-media', 'mcp-proxy-network', 'mcp-proxy-protect',
    ],
  },
  'mcp-hub': { kind: 'http', probe: 'mcpHub' },
  mcpo: { kind: 'loki', container: 'mcpo' },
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
  'acp-boundary': { kind: 'loki', containers: ['acp-gateway', 'acp-curator'] },

  // --- Data & ingress ------------------------------------------------------
  'unifi-gateway': {
    kind: 'mcpUpstream',
    name: 'network',
    note: 'Indirect but real: the network MCP upstream is ready, which means it is holding a working session against the gateway.',
  },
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
    kind: 'mcpUpstream',
    name: 'homeassistant',
    note: 'Indirect but real: mcp-hub reports the homeassistant upstream ready, which requires the VM to be answering. Worth more than it used to be — Home Assistant is now a voice CONSUMER as well as a tool target, running three Assist pipelines against Whisper, XTTS via the adapter, and Ollama. But it still lives on another host this container has no direct probe for, so the dot leans on the hub\u2019s opinion rather than a reading of its own.',
  },
  'synology-consequence': {
    kind: 'none',
    reason: 'editorial',
    note: 'An argument about blast radius, not a component.',
  },
};

let cachedTabs = null;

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
  return {
    runtime: {
      appVersion: runtime.appVersion || null,
      nodeVersion: runtime.nodeVersion || null,
    },
    tabs: readTabs(),
    routing: ROUTING,
    // Sent so the renderer can show a node's "why there is no dot here" note
    // without shipping a second copy of the binding table in browser code.
    notes: Object.fromEntries(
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
  }));
}

function describeSnapshot(snapshot) {
  const now = Date.now();
  const snap = snapshot || null;

  const nodes = {};
  for (const [id, binding] of Object.entries(NODE_BINDINGS)) {
    const resolved = architectureStatus.resolveNodeStatus(binding, snap);
    if (resolved) nodes[id] = resolved;
  }

  // No snapshot means no sweep has ever completed. Everything above is already
  // `unknown` by that path; what matters here is that checkedAt is null rather
  // than `now`, so the page says "never checked" instead of "checked 0 minutes
  // ago", which would be a fresh-looking label on no data at all.
  if (!snap) {
    return {
      checkedAt: null,
      ageMs: null,
      stale: true,
      ttlMs: architectureStatus.DEFAULT_TTL_MS,
      nodes,
      live: null,
      loki: { ok: false, reason: 'never-checked', windowMs: null, containerCount: null },
    };
  }

  const hub = snap.probes && snap.probes.mcpHub;
  const hubDetail = hub && hub.state === 'live' ? hub.detail : null;
  const xtts = snap.probes && snap.probes.xtts;
  const ollama = snap.probes && snap.probes.ollama;

  const ageMs = now - snap.checkedAt;
  if (ageMs >= architectureStatus.DEFAULT_TTL_MS) {
    for (const node of Object.values(nodes)) {
      if (node.state === 'live' && !['self', 'static'].includes(node.source)) {
        node.state = 'stale';
        node.reason = 'stale-reading';
      }
    }
  }

  return {
    checkedAt: snap.checkedAt,
    ageMs,
    stale: ageMs >= architectureStatus.DEFAULT_TTL_MS,
    ttlMs: architectureStatus.DEFAULT_TTL_MS,
    nodes,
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
    },
    probes: Object.fromEntries(
      Object.entries(snap.probes || {}).map(([id, p]) => [id, {
        state: p.state,
        reason: p.reason,
        label: p.label,
        weak: !!p.weak,
        verifiedOn: p.verifiedOn,
      }]),
    ),
  };
}

module.exports = {
  getTopology,
  describeSnapshot,
  NODE_BINDINGS,
  TABS,
};
