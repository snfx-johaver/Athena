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

function board(agent, slug, headline, items, kpis, measuredAt) {
  const executive = {
    schema_version: 1, headline, items, kpis, source_links: [],
    as_of: measuredAt,
    stale_after: new Date(Date.parse(measuredAt) + 2 * 60 * 60 * 1000).toISOString(),
  };
  const validated = normaliseExecutiveMetadata(executive);
  if (validated.error) throw new Error(validated.error);
  const body = [`# ${headline}`, '', ...items.map(entry =>
    `- **${entry.title}** ${entry.detail}`), '', ...kpis.map(entry =>
    `- ${entry.label}: **${entry.value}**`)].join('\n');
  return {
    slug, agent_key: agent, title: `${agent.toUpperCase()} — ${headline}`,
    summary: headline, body_md: body, visibility: 'private',
    source_path: `openclaw://council/${agent}`, category: 'Reports',
    pinned: true, sort_order: 0,
    synopsis: { status: items.length ? 'amber' : 'blue', headline, items: items.map(entry => entry.title).slice(0, 5) },
    metadata: {
      publisher: 'openclaw-council-publisher', producer: 'openclaw',
      action_runtime: 'openclaw', trust_domain: 'private',
      executive: validated.executive,
    },
    checksum: crypto.createHash('sha256').update(body).digest('hex'),
  };
}

function buildRuntimeBoards(source, measuredAt) {
  const mediaItems = [];
  const mediaKpis = [];
  const library = source.library;
  if (Array.isArray(library?.sections) && library.sections.every(section => count(section.items) !== null)) {
    mediaKpis.push(metric('library-items', 'Library items',
      library.sections.reduce((sum, section) => sum + section.items, 0), measuredAt));
  } else mediaItems.push(item('library-unavailable', 'Library inventory could not be read',
    'Check Plex availability before requesting a library refresh.'));
  for (const [kind, result] of [['movies', source.movieSubtitles], ['episodes', source.episodeSubtitles]]) {
    const missing = count(result?.totalMissing);
    if (missing === null) {
      mediaItems.push(item(`subtitles-${kind}-unavailable`, `${kind} subtitle coverage could not be read`,
        'Check Bazarr before starting subtitle repair.'));
    } else {
      mediaKpis.push(metric(`missing-subtitles-${kind}`, `Missing subtitles (${kind})`, missing, measuredAt));
      if (missing > 0) mediaItems.push(item(`subtitles-${kind}`, `Find subtitles for ${missing} ${kind}`,
        'Review the missing-language list in Bazarr; no downloads have been started.', { type: 'task' }));
    }
  }
  let blocked = 0;
  let pending = 0;
  if (['radarr', 'sonarr'].every(key => Array.isArray(source.downloads?.[key]))) {
    const seen = new Set();
    for (const service of ['radarr', 'sonarr']) {
      for (const entry of source.downloads[service]) {
        const state = String(entry.trackedDownloadState || '');
        const title = String(entry.title || '').trim().slice(0, 160);
        const key = `${service}:${title}`;
        if (seen.has(key)) continue;
        seen.add(key);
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
    mediaKpis.push(metric('blocked-imports-sample', 'Blocked imports (up to 15 per service)', blocked, measuredAt));
    mediaKpis.push(metric('pending-imports-sample', 'Awaiting import (up to 15 per service)', pending, measuredAt));
  } else mediaItems.push(item('downloads-unavailable', 'Download queues could not be read',
    'Check Radarr and Sonarr before retrying any request.'));
  const sessions = count(source.sessions?.activeSessions);
  if (sessions !== null) mediaKpis.push(metric('active-playback', 'Active playback sessions', sessions, measuredAt));
  const boards = [board('curator', 'openclaw-curator-library',
    blocked ? `${blocked} blocked imports need review` : 'Media library and download priorities',
    mediaItems, mediaKpis, measuredAt)];

  const gridItems = [];
  const gridKpis = [];
  const hub = source.hub;
  if (hub?.state === 'live' && hub.detail
      && count(hub.detail.upstreamsReady) !== null && count(hub.detail.upstreamsTotal) !== null
      && count(hub.detail.toolsExposed) !== null) {
    gridKpis.push(metric('ready-upstreams', 'Ready MCP upstreams',
      `${hub.detail.upstreamsReady}/${hub.detail.upstreamsTotal}`, measuredAt));
    gridKpis.push(metric('available-tools', 'Advertised MCP tools', hub.detail.toolsExposed, measuredAt));
    for (const upstream of hub.detail.upstreams || []) {
      if (upstream.state !== 'ready') gridItems.push(item(`upstream-${upstream.name}`,
        `Restore ${upstream.name} tool connectivity`, `The hub reports ${upstream.state || 'unknown'}; inspect that upstream before relying on its results.`,
        { priority: 'high' }));
    }
  } else gridItems.push(item('hub-unavailable', 'Tool-hub readiness could not be verified',
    'Check the hub connection before starting tool-dependent work.', { priority: 'high' }));
  const gateway = source.gateway;
  if (!gateway?.reachable) gridItems.push(item('gateway-unavailable', 'OpenClaw is not responding',
    'Inspect the existing Gateway service before retrying an agent task.', { priority: 'high' }));
  else {
    if (count(gateway.pluginErrors) !== null) gridKpis.push(metric('plugin-errors', 'Gateway plugin errors', gateway.pluginErrors, measuredAt));
    if (gateway.pluginErrors > 0) gridItems.push(item('gateway-plugin-errors',
      `Investigate ${gateway.pluginErrors} Gateway plugin errors`,
      'Review the failing plugin diagnostics before restarting the service.', { priority: 'high' }));
  }
  for (const failure of source.agentFailures || []) {
    if (failure.error_code !== 'capability_policy_unavailable') continue;
    gridItems.push(item(`tool-admission-${failure.agent_id}`,
      `${failure.agent_id.toUpperCase()}: latest task stopped at tool admission`,
      `Failed at ${failure.updated_at}. Verify the Gateway capability fix before retrying; the model did not receive its required tools.`,
      { priority: 'high' }));
  }
  boards.push(board('grid', 'openclaw-grid-runtime',
    gridItems.length ? `${gridItems.length} infrastructure checks need attention` : 'Tool hub and Gateway respond',
    gridItems, gridKpis, measuredAt));

  const hearthItems = [];
  const hearthKpis = [];
  const messaging = source.messaging;
  if (messaging?.connected === false) hearthItems.push(item('whatsapp-disconnected',
    'WhatsApp is disconnected', 'Check the existing linked device before sending household messages.', { priority: 'high' }));
  else if (messaging?.connected !== true) hearthItems.push(item('whatsapp-unavailable',
    'WhatsApp connection could not be verified', 'Check channel readiness before retrying a message.'));
  const approvals = count(messaging?.approvals);
  if (approvals !== null) {
    hearthKpis.push(metric('pending-approvals', 'Pending WhatsApp approvals', approvals, measuredAt));
    if (approvals > 0) hearthItems.push(item('whatsapp-approvals', `Review ${approvals} pending WhatsApp approvals`,
      'Confirm the intended sender and request before approving.', { type: 'approval', priority: 'high' }));
  }
  const home = source.home;
  if (home?.connected) {
    for (const badge of home.badges || []) {
      if (badge.unavailable || !['binary_sensor.all_smoke_sensors', 'binary_sensor.all_water_sensors',
        'binary_sensor.all_doors', 'binary_sensor.all_windows'].includes(badge.id)) continue;
      const state = badge.values?.find(value => typeof value.text === 'string')?.text;
      if (!['Detected', 'Open', 'on'].includes(state)) continue;
      const danger = /smoke|water/.test(badge.id);
      hearthItems.push(item(`home-${badge.id}`, `${badge.accessibleName || badge.name}: ${state}`,
        danger ? 'Check the household alert immediately.' : 'Review the open-entry sensor before leaving home.',
        { priority: danger ? 'critical' : 'medium', url: badge.href || '' }));
    }
    hearthKpis.push(metric('home-assistant', 'Home Assistant', 'Connected', measuredAt));
  } else hearthItems.push(item('home-unavailable', 'Household alerts could not be read',
    'Check Home Assistant before relying on security or safety status.'));
  boards.push(board('hearth', 'openclaw-hearth-channels',
    hearthItems.length ? `${hearthItems.length} household items need attention` : 'No alerts in the checked household signals',
    hearthItems, hearthKpis, measuredAt));

  const memoryItems = source.memoryStorePresent === true ? [] : [item('memory-evidence-unavailable',
    'Private-memory hygiene cannot be verified',
    'The connected database has no frost_memory table. Locate the actual private memory store before approving cleanup; do not recreate or erase memory.')];
  boards.push(board('keeper', 'openclaw-keeper-memory', memoryItems.length
    ? 'Private-memory inspection needs a verified source' : 'Private memory store is present',
  memoryItems, [], measuredAt));
  return boards;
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
  const catalogue = await listTools(servers, { timeoutMs: 5000 });
  async function read(name, args = {}) {
    const matches = catalogue.tools.filter(tool => tool.name === name);
    if (matches.length !== 1 || catalogue.warnings.length || matches[0].annotations?.readOnlyHint === false) {
      console.error(`Board source unavailable: ${name} catalogue`);
      return null;
    }
    const result = await callTool(catalogue.routes[name], name, args, { timeoutMs: 8000 });
    if (!result.ok) {
      console.error(`Board source unavailable: ${name} ${result.reason}`);
      return null;
    }
    return result.text;
  }
  async function jsonRead(name, args) {
    const text = await read(name, args);
    if (text === null) return null;
    try {
      return JSON.parse(text);
    } catch {
      console.error(`Board source unavailable: ${name} invalid JSON`);
      return null;
    }
  }
  applyGatewayRuntimeEnv(settings.integrations || {}, env);
  const [library, downloads, movieSubtitles, episodeSubtitles, sessions, whatsapp, hub, gateway, home, memory, tasks] = await Promise.all([
    jsonRead('media__get_library'),
    jsonRead('media__get_download_status', { limit: 15 }),
    jsonRead('media__get_subtitle_status', { kind: 'movies', limit: 1 }),
    jsonRead('media__get_subtitle_status', { kind: 'episodes', limit: 1 }),
    jsonRead('media__get_active_sessions'),
    read('whatsapp__get_connection_status'),
    probeMcpHub({ origins: candidateHubOrigins(servers) }),
    getGatewayStatus(),
    loadHomeAssistantSnapshot({
      ...resolveHomeAssistantTelemetryConfig({ settings, env, decrypt, resolveMcpServers: resolveServers }),
      listTools, callTool, onError: message => console.error(message),
    }),
    dal.getPool().query("SELECT to_regclass('public.frost_memory') IS NOT NULL AS present"),
    dal.getPool().query(`SELECT agent_id, error_code, updated_at FROM (
      SELECT DISTINCT ON (agent_id) agent_id, error_code, updated_at, status
      FROM frost_agent_tasks WHERE runtime_id = 'openclaw'
        AND updated_at >= NOW() - INTERVAL '24 hours'
      ORDER BY agent_id, updated_at DESC
    ) latest WHERE status = 'failed'`),
  ]);
  return {
    library, downloads, movieSubtitles, episodeSubtitles, sessions, hub, gateway, home,
    messaging: messagingStatus(whatsapp),
    memoryStorePresent: memory.rows[0]?.present,
    agentFailures: tasks.rows.filter(row => ['grid', 'sentinel', 'curator', 'keeper', 'hearth',
      'nexus', 'forge', 'aureus', 'pulse', 'envoy'].includes(row.agent_id)).map(row => ({
      agent_id: row.agent_id, error_code: row.error_code, updated_at: new Date(row.updated_at).toISOString(),
    })),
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
      console.log(`Published ${boards.length} private actionable boards`);
    }
  } finally {
    await dal.close();
  }
}

if (require.main === module) main().catch(error => {
  console.error(`OpenClaw board refresh failed: ${error.message}`);
  process.exitCode = 1;
});

module.exports = { buildRuntimeBoards, collectRuntimeSources, messagingStatus, publishBoards };
