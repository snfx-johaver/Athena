'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { normaliseExecutiveMetadata } = require('../../lib/frostExecutiveMetadata');

function count(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function item(id, title, detail, { type = 'issue', priority = 'medium', url = '' } = {}) {
  return { id, type, title, detail, status: 'open', priority, url };
}

function metric(id, label, value, measuredAt) {
  return { id, label, value: String(value), status: 'neutral', measured_at: measuredAt };
}

function messagingStatus(text) {
  const connected = String(text || '').match(/\bConnected:\s*(Yes|No)\b/i);
  const approvals = String(text || '').match(/\bPending Approvals:\s*(\d+)\b/i);
  return {
    connected: connected ? connected[1].toLowerCase() === 'yes' : null,
    approvals: approvals ? Number(approvals[1]) : null,
  };
}

function board(agent, slug, headline, items, kpis, measuredAt, sourceSections) {
  const construction = !sourceSections.some(section => ['available', 'stale'].includes(section.state));
  if (construction) headline = `Under construction: ${headline}`;
  const executive = {
    schema_version: 1, headline, items, kpis, source_links: [],
    as_of: measuredAt,
    stale_after: new Date(Date.parse(measuredAt) + 2 * 60 * 60 * 1000).toISOString(),
    source_sections: sourceSections,
  };
  const validated = normaliseExecutiveMetadata(executive);
  if (validated.error) throw new Error(validated.error);
  const body = [`# ${headline}`, '', ...items.map(entry =>
    `- **${entry.title}** ${entry.detail}`), '', ...kpis.map(entry =>
    `- ${entry.label}: **${entry.value}**`), '', '## Source coverage', '',
    ...sourceSections.map(section =>
      `- **${section.label} — ${section.state}:** ${section.detail} Source: ${section.source}.`)].join('\n');
  return {
    slug, agent_key: agent, title: `${agent.toUpperCase()} — ${headline}`,
    summary: headline, body_md: body, visibility: 'private',
    source_path: `openclaw://council/${agent}`, category: 'Reports',
    pinned: true, sort_order: 0,
    synopsis: { status: !sourceSections.some(section => section.state === 'available') ? 'grey'
      : items.length || sourceSections.some(section => section.state !== 'available') ? 'amber' : 'blue',
    headline, items: items.map(entry => entry.title).slice(0, 5) },
    metadata: {
      publisher: 'openclaw-council-publisher', producer: 'openclaw',
      action_runtime: 'openclaw', trust_domain: 'private',
      executive: validated.executive,
    },
    checksum: crypto.createHash('sha256').update(body).digest('hex'),
  };
}

function buildRuntimeBoards(source, measuredAt) {
  const sourceTime = id => source.sourceTimes?.[id] || measuredAt;
  function section(id, label, sourceName, available, detail, missingDetail) {
    const failure = source.sourceStates?.[id];
    const observationId = id.startsWith('binary_sensor.') ? 'home' : id;
    const observedAt = sourceTime(observationId);
    const stale = available && (source[observationId]?.stale === true
      || Date.parse(measuredAt) - Date.parse(observedAt) >= 2 * 60 * 60 * 1000);
    return {
      id, label, source: sourceName,
      state: failure?.state || (available ? stale ? 'stale' : 'available' : 'unavailable'),
      detail: failure?.detail || (available ? detail : missingDetail),
      observed_at: available && !failure ? observedAt : '',
    };
  }
  const mediaSections = [];
  const mediaItems = [];
  const mediaKpis = [];
  const library = source.library;
  if (Array.isArray(library?.sections) && library.sections.every(section => section && count(section.items) !== null)) {
    mediaKpis.push(metric('library-items', 'Library items',
      library.sections.reduce((sum, section) => sum + section.items, 0), sourceTime('library')));
  } else mediaItems.push(item('library-unavailable', 'Library inventory could not be read',
    'Check Plex availability before requesting a library refresh.'));
  mediaSections.push(section('library', 'Library inventory', 'media__get_library',
    mediaKpis.some(entry => entry.id === 'library-items'),
    'The returned Plex library sections were counted; zero items is a measured result, not a quality verdict.',
    'No valid Plex library inventory was returned. Restore the existing read-only source before assessing library coverage.'));
  for (const [kind, result] of [['movies', source.movieSubtitles], ['episodes', source.episodeSubtitles]]) {
    const missing = count(result?.totalMissing);
    if (missing === null) {
      mediaItems.push(item(`subtitles-${kind}-unavailable`, `${kind} subtitle coverage could not be read`,
        'Check Bazarr before starting subtitle repair.'));
    } else {
      mediaKpis.push(metric(`missing-subtitles-${kind}`, `Missing subtitles (${kind})`, missing,
        sourceTime(kind === 'movies' ? 'movieSubtitles' : 'episodeSubtitles')));
      if (missing > 0) mediaItems.push(item(`subtitles-${kind}`, `Find subtitles for ${missing} ${kind}`,
        'Review the missing-language list in Bazarr; no downloads have been started.', { type: 'task' }));
    }
    mediaSections.push(section(kind === 'movies' ? 'movieSubtitles' : 'episodeSubtitles',
      `${kind} subtitles`, 'media__get_subtitle_status', missing !== null,
      `${missing} missing subtitles reported; zero means none reported in this query.`,
      'Subtitle coverage was not returned. Check the existing Bazarr read source before requesting repairs.'));
  }
  let blocked = 0;
  let pending = 0;
  let unknownState = 0;
  // trackedDownloadState is optional upstream: an omitted state is an unknown, not a failed read.
  const omittedState = value => value === undefined || value === null
    || (typeof value === 'string' && !value.trim());
  const queuesAvailable = ['radarr', 'sonarr'].every(key => Array.isArray(source.downloads?.[key])
    && source.downloads[key].every(entry => entry && typeof entry === 'object' && !Array.isArray(entry)
      && (omittedState(entry.trackedDownloadState) || typeof entry.trackedDownloadState === 'string')));
  if (queuesAvailable) {
    const seen = new Set();
    for (const service of ['radarr', 'sonarr']) {
      for (const [index, entry] of source.downloads[service].entries()) {
        const known = !omittedState(entry.trackedDownloadState);
        const state = known ? entry.trackedDownloadState.trim() : '';
        const title = String(entry.title || '').trim().slice(0, 160);
        const key = title ? `${service}:${title}` : `${service}:#${index}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!known) unknownState += 1;
        if (state === 'importPending') pending += 1;
        if (state === 'importBlocked' || entry.errorMessage) {
          blocked += 1;
          const id = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
          mediaItems.push(item(`import-${id}`, `Resolve ${service} import: ${title || 'untitled download'}`,
            'Download is complete but import is blocked. Review the queue error before retrying or removing it.',
            { priority: 'high' }));
        }
      }
    }
    const bound = unknownState > 0 ? 'At least ' : '';
    mediaKpis.push(metric('blocked-imports-sample', `${bound}blocked imports (up to 15 per service)`, blocked, sourceTime('downloads')));
    mediaKpis.push(metric('pending-imports-sample', `${bound}awaiting import (up to 15 per service)`, pending, sourceTime('downloads')));
    if (unknownState > 0) {
      mediaKpis.push(metric('unknown-state-imports-sample', 'Queue entries without a reported state (up to 15 per service)',
        unknownState, sourceTime('downloads')));
      mediaItems.push(item('downloads-unknown-state', `${unknownState} queue ${unknownState === 1 ? 'entry has' : 'entries have'} no reported import state`,
        'Their state is unknown, so they are not counted as pending or blocked unless the queue reported an error. Check Radarr and Sonarr directly.',
        { priority: 'low' }));
    }
  } else mediaItems.push(item('downloads-unavailable', 'Download queues could not be read',
    'Check Radarr and Sonarr before retrying any request.'));
  mediaSections.push(section('downloads', 'Download queues', 'media__get_download_status',
    queuesAvailable,
    unknownState > 0
      ? `Both queue samples were read (up to 15 per service), but ${unknownState} entries reported no import state; pending and blocked counts are lower bounds. An empty sample is not full-library completeness.`
      : 'Both queue samples were read (up to 15 per service); an empty sample means no entries were returned, not full-library completion.',
    'A Radarr or Sonarr queue sample is missing. Restore the existing source; do not retry or remove downloads blindly.'));
  const sessions = count(source.sessions?.activeSessions);
  if (sessions !== null) mediaKpis.push(metric('active-playback', 'Active playback sessions', sessions, sourceTime('sessions')));
  mediaSections.push(section('sessions', 'Playback activity', 'media__get_active_sessions', sessions !== null,
    `${sessions} active playback sessions reported; zero is a valid idle reading.`,
    'Playback session count is unavailable. Check the existing Plex session source.'));
  const boards = [board('curator', 'openclaw-curator-presentation-media-pulse',
    blocked ? `${blocked} blocked imports need review` : 'Media library and download priorities',
    mediaItems, mediaKpis, measuredAt, mediaSections)];

  const gridItems = [];
  const gridKpis = [];
  const hub = source.hub;
  if (hub?.state === 'live' && hub.detail
      && count(hub.detail.upstreamsReady) !== null && count(hub.detail.upstreamsTotal) !== null
      && count(hub.detail.toolsExposed) !== null) {
    gridKpis.push(metric('ready-upstreams', 'Ready MCP upstreams',
      `${hub.detail.upstreamsReady}/${hub.detail.upstreamsTotal}`, sourceTime('hub')));
    gridKpis.push(metric('available-tools', 'Advertised MCP tools', hub.detail.toolsExposed, sourceTime('hub')));
    for (const upstream of Array.isArray(hub.detail.upstreams) ? hub.detail.upstreams : []) {
      if (!upstream || typeof upstream.name !== 'string') continue;
      if (upstream.state !== 'ready') gridItems.push(item(`upstream-${upstream.name}`,
        `Restore ${upstream.name} tool connectivity`, `The hub reports ${upstream.state || 'unknown'}; inspect that upstream before relying on its results.`,
        { priority: 'high' }));
    }
  } else gridItems.push(item('hub-unavailable', 'Tool-hub readiness could not be verified',
    'Check the hub connection before starting tool-dependent work.', { priority: 'high' }));
  const gridSections = [section('hub', 'Tool-hub readiness', 'Configured MCP hub probe',
    gridKpis.some(entry => entry.id === 'ready-upstreams'),
    'The configured hub returned upstream and advertised-tool counts. Advertised tools do not grant permission or prove individual operations work.',
    'A qualified hub readiness response is unavailable. Check the configured hub probe and its receipt.')];
  const gateway = source.gateway;
  if (gateway?.reachable !== true) gridItems.push(item('gateway-unavailable',
    gateway?.reachable === false ? 'OpenClaw Gateway probe failed' : 'OpenClaw Gateway availability is unknown',
    'Inspect the existing Gateway probe result before retrying an agent task; missing evidence does not establish that the service is down.',
    { priority: 'high' }));
  else {
    if (count(gateway.pluginErrors) !== null) gridKpis.push(metric('plugin-errors', 'Gateway plugin errors', gateway.pluginErrors, sourceTime('gateway')));
    if (gateway.pluginErrors > 0) gridItems.push(item('gateway-plugin-errors',
      `Investigate ${gateway.pluginErrors} Gateway plugin errors`,
      'Review the failing plugin diagnostics before restarting the service.', { priority: 'high' }));
  }
  gridSections.push(section('gateway', 'Gateway protocol', 'Configured OpenClaw Gateway probe',
    gateway?.reachable === true,
    'The Gateway protocol responded. Agent execution, tools and publication are separate checks.',
    gateway?.reachable === false ? 'The configured Gateway probe failed; inspect its diagnostics. Do not infer a server outage from a single failed connection.'
      : 'No Gateway probe result was available. Restore the existing read connection before drawing a health conclusion.'));
  for (const failure of source.agentFailures || []) {
    if (failure.error_code !== 'capability_policy_unavailable') continue;
    gridItems.push(item(`tool-admission-${failure.agent_id}`,
      `${failure.agent_id.toUpperCase()}: latest task stopped at tool admission`,
      `Failed at ${failure.updated_at}. Verify the Gateway capability fix before retrying; the model did not receive its required tools.`,
      { priority: 'high' }));
  }
  gridSections.push(section('agentFailures', 'Recent task admission failures', 'Athena private task audit (last 24 hours)',
    Array.isArray(source.agentFailures),
    `${source.agentFailures?.length || 0} matching failed task receipts returned. An empty result is scoped to this query, not all agent work.`,
    'Recent private task failures could not be read. Check the existing Athena audit connection; no absence-of-failure claim is made.'));
  boards.push(board('grid', 'openclaw-grid-runtime',
    gridItems.length ? `${gridItems.length} infrastructure checks need attention` : 'Tool hub and Gateway respond',
    gridItems, gridKpis, measuredAt, gridSections));

  const hearthItems = [];
  const hearthKpis = [];
  const messaging = source.messaging;
  if (messaging?.connected === false) hearthItems.push(item('whatsapp-disconnected',
    'WhatsApp is disconnected', 'Check the existing linked device before sending household messages.', { priority: 'high' }));
  else if (messaging?.connected !== true) hearthItems.push(item('whatsapp-unavailable',
    'WhatsApp connection could not be verified', 'Check channel readiness before retrying a message.'));
  const approvals = count(messaging?.approvals);
  if (approvals !== null) {
    hearthKpis.push(metric('pending-approvals', 'Pending WhatsApp approvals', approvals, sourceTime('messaging')));
    if (approvals > 0) hearthItems.push(item('whatsapp-approvals', `Review ${approvals} pending WhatsApp approvals`,
      'Confirm the intended sender and request before approving.', { type: 'approval', priority: 'high' }));
  }
  const hearthSections = [section('messaging', 'Household channel readiness', 'whatsapp__get_connection_status',
    typeof messaging?.connected === 'boolean',
    messaging?.connected ? 'WhatsApp reports connected; sending still requires the existing owner approval.'
      : 'WhatsApp reports disconnected. Restore the existing linked device before preparing a send.',
    'WhatsApp readiness could not be read. Check the configured channel source; no message has been sent.')];
  const home = source.home;
  if (home?.connected === true) {
    for (const signal of Array.isArray(home.alertSignals) ? home.alertSignals : []) {
      if (!signal || !['binary_sensor.all_smoke_sensors', 'binary_sensor.all_water_sensors',
        'binary_sensor.all_doors', 'binary_sensor.all_windows'].includes(signal.id) || signal.state !== 'on') continue;
      const danger = /smoke|water/.test(signal.id);
      hearthItems.push(item(`home-${signal.id}`, `${signal.label}: ${danger ? 'Detected' : 'Open'}`,
        danger ? 'Check the household alert immediately.' : 'Review the open-entry sensor before leaving home.',
        { priority: danger ? 'critical' : 'medium', url: signal.href || '' }));
    }
    hearthKpis.push(metric('home-assistant', 'Home Assistant', 'Connected', sourceTime('home')));
  } else hearthItems.push(item('home-unavailable', 'Household alerts could not be read',
    'Check Home Assistant before relying on security or safety status.'));
  hearthSections.push(section('home', 'Home Assistant connection', 'Existing Home Assistant read-only snapshot',
    home?.connected === true,
    'The read-only snapshot received entity data. Connection alone is not complete household or alert coverage.',
    'Home Assistant readings could not be obtained. Restore the existing read-only snapshot source.'));
  for (const [id, label] of [['binary_sensor.all_smoke_sensors', 'Smoke alerts'],
    ['binary_sensor.all_water_sensors', 'Water alerts'], ['binary_sensor.all_doors', 'Door alerts'],
    ['binary_sensor.all_windows', 'Window alerts']]) {
    const signal = home?.connected === true && Array.isArray(home.alertSignals)
      && home.alertSignals.find(entry => entry?.id === id);
    const known = signal && ['on', 'off'].includes(signal.state);
    hearthSections.push(section(id, label, `Home Assistant ${id}`, known,
      signal?.state === 'off' ? 'The checked signal is inactive; no alert is reported by this source.'
        : 'The checked signal is active; review the alert before acting.',
      'This alert signal is missing or unknown. Filtered badge absence is not an all-clear; restore this sensor reading.'));
  }
  boards.push(board('hearth', 'openclaw-hearth-channels',
    hearthItems.length ? `${hearthItems.length} household items need attention` : 'Household connections and checked signals',
    hearthItems, hearthKpis, measuredAt, hearthSections));

  const memoryItems = [item('memory-evidence-unavailable',
    'Private-memory hygiene cannot be verified',
    'The Athena database table check does not locate the authoritative OpenClaw SQLite/workspace or Scout knowledge stores. Verify the correct source before approving cleanup; do not recreate or erase memory.')];
  const memorySections = [
    section('memory', 'Athena table inspection', 'Athena PostgreSQL to_regclass(public.frost_memory)',
      typeof source.memoryStorePresent === 'boolean',
      `The Athena frost_memory table is ${source.memoryStorePresent ? 'present' : 'absent'}. This structural check is not a private-memory health verdict.`,
      'The Athena table inspection did not return a result. Check the existing database connection.'),
    section('private-memory', 'Private knowledge and source-file browser', 'Authoritative Scout/OpenClaw knowledge stores',
      false, '', 'The authorized knowledge-store inventory and full source-file browser are not connected to this report. Use the existing approved knowledge interface; no filesystem access or cleanup authority is granted.'),
  ];
  boards.push(board('keeper', 'openclaw-keeper-memory', 'Private-memory inspection needs a verified source',
    memoryItems, [], measuredAt, memorySections));
  return boards;
}

async function settleSources(readers, onError) {
  const ids = Object.keys(readers);
  const settled = await Promise.allSettled(ids.map(id => Promise.resolve().then(readers[id])
    .then(value => ({ value, completedAt: new Date().toISOString() }))));
  const values = {};
  const sourceStates = {};
  const sourceTimes = {};
  settled.forEach((result, index) => {
    const id = ids[index];
    if (result.status === 'fulfilled') {
      values[id] = result.value.value;
      const observedAt = result.value.value?.checkedAt;
      if (observedAt != null && (!Number.isFinite(Date.parse(observedAt))
          || Date.parse(observedAt) > Date.parse(result.value.completedAt))) {
        values[id] = null;
        sourceStates[id] = { state: 'error', detail: 'The source returned an invalid observation timestamp. Its values cannot be qualified as current.' };
        onError(`Board source timestamp invalid: ${id}`);
      } else sourceTimes[id] = observedAt ? new Date(observedAt).toISOString() : result.value.completedAt;
    }
    else {
      values[id] = null;
      sourceStates[id] = { state: 'error', detail: 'The configured source read failed. Inspect its existing connection and diagnostics before relying on this section.' };
      onError(`Board source read failed: ${id}`);
    }
  });
  return { values, sourceStates, sourceTimes };
}

async function collectRuntimeSources(settings, env) {
  const { resolveServers } = require('../../lib/mcpSettings');
  const { listTools, callTool } = require('../../lib/mcpClient');
  const { candidateHubOrigins, probeMcpHub } = require('../../lib/architectureStatus');
  const { applyGatewayRuntimeEnv } = require('../../lib/gatewayIntegrationSettings');
  const { getGatewayStatus } = require('../../lib/openclawGateway');
  const { resolveHomeAssistantTelemetryConfig } = require('../../lib/homeAssistantTelemetryConfig');
  const { loadHomeAssistantSnapshot } = require('../../lib/homeAssistantWidget');
  const { decrypt } = require('../../social/crypto');
  const dal = require('../../migrate/dal');
  const servers = resolveServers(settings.integrations || {});
  const inventory = await settleSources({ catalogue: () => listTools(servers, { timeoutMs: 5000, requireComplete: true }) },
    message => console.error(message));
  const catalogue = inventory.values.catalogue || { tools: [], routes: {}, warnings: [] };
  const sourceStates = {};
  function unavailable(id, state, detail) {
    sourceStates[id] = { state, detail };
    console.error(`Board source ${state}: ${id}`);
    return null;
  }
  async function read(id, name, args = {}) {
    const matches = catalogue.tools.filter(tool => tool.name === name);
    if (inventory.sourceStates.catalogue) {
      return unavailable(id, 'error', 'The configured tool catalogue read failed. Restore that connection before retrying this source.');
    }
    if (catalogue.ok !== true || !Array.isArray(catalogue.errors) || catalogue.errors.length
        || !Array.isArray(catalogue.warnings) || catalogue.warnings.length) {
      return unavailable(id, 'error', 'Tool discovery is failed, incomplete or ambiguous. Restore a complete valid catalogue before automatic collection; no tool has been called.');
    }
    if (!matches.length) {
      return unavailable(id, 'unavailable', 'The required read tool is missing from the configured catalogue. Verify this existing source without adding permissions.');
    }
    if (matches.length !== 1) {
      return unavailable(id, 'error', 'Tool identity is ambiguous or the catalogue reports integrity warnings. Automatic collection is blocked until the existing catalogue is qualified.');
    }
    if (matches[0].annotations?.readOnlyHint !== true) {
      return unavailable(id, 'disabled', 'The advertised operation is not explicitly read-only; automatic board collection will not execute it. No permission has been expanded.');
    }
    const result = await callTool(catalogue.routes[name], name, args, { timeoutMs: 8000 });
    if (!result.ok) {
      return unavailable(id, 'error', 'The configured read tool returned a failure. Inspect its connection and diagnostics; this is not an empty result.');
    }
    return result.text;
  }
  async function jsonRead(id, name, args) {
    const text = await read(id, name, args);
    if (text === null) return null;
    try {
      return JSON.parse(text);
    } catch {
      return unavailable(id, 'error', 'The configured read tool returned invalid JSON. Repair the source response before relying on this section.');
    }
  }
  applyGatewayRuntimeEnv(settings.integrations || {}, env);
  const collected = await settleSources({
    library: () => jsonRead('library', 'media__get_library'),
    downloads: () => jsonRead('downloads', 'media__get_download_status', { limit: 15 }),
    movieSubtitles: () => jsonRead('movieSubtitles', 'media__get_subtitle_status', { kind: 'movies', limit: 1 }),
    episodeSubtitles: () => jsonRead('episodeSubtitles', 'media__get_subtitle_status', { kind: 'episodes', limit: 1 }),
    sessions: () => jsonRead('sessions', 'media__get_active_sessions'),
    messaging: async () => messagingStatus(await read('messaging', 'whatsapp__get_connection_status')),
    hub: () => probeMcpHub({ origins: candidateHubOrigins(servers) }),
    gateway: () => getGatewayStatus(),
    home: () => loadHomeAssistantSnapshot({
      ...resolveHomeAssistantTelemetryConfig({ settings, env, decrypt, resolveMcpServers: resolveServers }),
      listTools, callTool, onError: message => console.error(message),
    }),
    memory: async () => (await dal.getPool().query("SELECT to_regclass('public.frost_memory') IS NOT NULL AS present")).rows[0]?.present,
    agentFailures: async () => (await dal.getPool().query(`SELECT agent_id, error_code, updated_at FROM (
      SELECT DISTINCT ON (agent_id) agent_id, error_code, updated_at, status
      FROM frost_agent_tasks WHERE runtime_id = 'openclaw'
        AND updated_at >= NOW() - INTERVAL '24 hours'
      ORDER BY agent_id, updated_at DESC
    ) latest WHERE status = 'failed'`)).rows.filter(row => ['grid', 'sentinel', 'curator', 'keeper', 'hearth',
      'nexus', 'forge', 'aureus', 'pulse', 'envoy'].includes(row.agent_id)).map(row => ({
      agent_id: row.agent_id, error_code: row.error_code, updated_at: new Date(row.updated_at).toISOString(),
    })),
  }, message => console.error(message));
  return {
    ...collected.values,
    memoryStorePresent: collected.values.memory,
    sourceStates: { ...sourceStates, ...collected.sourceStates },
    sourceTimes: collected.sourceTimes,
  };
}

async function publishBoards(boards, endpoint, token, fetchImpl = fetch) {
  const response = await fetchImpl(endpoint, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ boards }), signal: AbortSignal.timeout(15000), redirect: 'error',
  });
  if (!response.ok) throw new Error(`Board publication returned HTTP ${response.status}`);
  const result = await response.json();
  if (result.accepted !== boards.length || result.rejected !== 0 || result.results?.length !== boards.length) {
    throw new Error('Board publication did not acknowledge every board');
  }
  for (const sent of boards) {
    const receipts = result.results.filter(receipt => receipt.slug === sent.slug);
    if (receipts.length !== 1 || receipts[0].agent_key !== sent.agent_key || receipts[0].visibility !== 'private') {
      throw new Error(`Board publication identity mismatch: ${sent.slug}`);
    }
  }
}

async function main() {
  require('dotenv').config({ quiet: true });
  const dal = require('../../migrate/dal');
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'data', 'settings.json'), 'utf8'));
    const dryRun = process.argv.includes('--dry-run');
    const token = String(process.env.FROST_INGEST_TOKEN || '').trim();
    if (!dryRun && token.length < 32) throw new Error('FROST_INGEST_TOKEN is missing or too short');
    await dal.init();
    const source = await collectRuntimeSources(settings, process.env);
    const boards = buildRuntimeBoards(source, new Date().toISOString());
    if (dryRun) console.log(JSON.stringify(boards, null, 2));
    else {
      await publishBoards(boards, process.env.SNFX_ENDPOINT || `http://127.0.0.1:${process.env.PORT || 3000}/api/frost/boards`, token);
      console.log(`Published ${boards.length} private board snapshots with explicit source coverage`);
    }
  } finally {
    await dal.close();
  }
}

if (require.main === module) main().catch(error => {
  console.error(`OpenClaw board refresh failed: ${error.message}`);
  process.exitCode = 1;
});

module.exports = { buildRuntimeBoards, collectRuntimeSources, messagingStatus, publishBoards, settleSources };
