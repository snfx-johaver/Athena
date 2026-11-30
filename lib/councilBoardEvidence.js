'use strict';

const express = require('express');
const { AUTOMATIONS } = require('../integrations/openclaw/frost-core/automations.cjs');
const { PRIVATE_KEEPER_OWNER } = require('./keeperScope');
const { DEFAULT_TTL_MS } = require('./architectureStatus');

const BOARDS = new Map(AUTOMATIONS.flatMap(job => job.boards.map(board => [
  `openclaw-${job.persona}-presentation-${board.id}`, { persona: job.persona, id: board.id },
])));
for (const [persona, ids] of Object.entries({
  keeper: ['database-health', 'boundaries-policies'], nexus: ['open-loops'],
  envoy: ['events-appearances'], atlas: ['cto-pulse', 'learning-readiness'], curator: ['media-pulse'],
  grid: ['infrastructure-pulse', 'graphs-insights'],
})) {
  for (const id of ids) BOARDS.set(`openclaw-${persona}-presentation-${id}`, { persona, id });
}
const LABELS = Object.freeze({
  'configured-endpoints': 'Configured service probes',
  'mcp-registry': 'MCP capability registry',
  'loki-window': 'Recent log coverage',
  'unifi-network': 'Network device inventory',
  portainer: 'Authorized container inventory',
  'network-health': 'Network health',
  'protect-health': 'Camera system health',
  'home-assistant-health': 'Home Assistant health',
  'unraid-metrics-health': 'NAS resource metrics',
});
const DOMAIN_GAPS = Object.freeze({
  nexus: 'The existing To Do connector supports both personal and organization accounts, but its snapshot does not attest a private/work account boundary. No task, mail or calendar source was queried here; private NEXUS requires current admitted personal-source evidence from its native publisher.',
  aureus: 'A bounded public quote adapter exists, but this board has no application-configured symbol selection or holdings source. No fixed ticker, account balance or portfolio exposure was assumed. Read current native publisher evidence separately.',
  forge: 'The configured repository/ref evidence adapter was not supplied to this router. No filesystem, arbitrary repository or deployment was inspected.',
  atlas: 'No application adapter supplies current source-backed strategy or demonstrated learning records. Work strategy sources remain Scout-owned; no work data was queried to fill this private board.',
  sentinel: 'Infrastructure reachability does not establish access assurance, backup recovery or trust-boundary compliance. No application adapter performed a current security or policy audit for this board.',
  envoy: 'No application adapter read public engagement measurements or verified event/appearance records. Saved drafts, publication success and audience engagement are different states.',
  keeper: 'The complete current policy register requires the native publisher to inspect its authorized maintained policy and runtime sources. A schema check or stored knowledge sample cannot replace that register.',
});

function iso(value) {
  if (value === null || value === undefined || value === '') return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

function gap(label, detail) {
  return { id: 'domain-coverage', label, source: 'Athena read-only board evidence',
    state: 'unavailable', observed_at: '', detail };
}

function sourceSection(source, now) {
  const observed = iso(source.observedAt);
  const stale = observed && (source.stale === true || now - Date.parse(observed) >= DEFAULT_TTL_MS);
  const state = source.state === 'error' ? 'error'
    : source.state === 'not-configured' ? 'disabled'
      : observed && ['complete', 'partial'].includes(source.state) ? stale ? 'stale' : 'available'
        : 'unavailable';
  return { id: source.id, label: LABELS[source.id], source: 'Athena architecture read-only snapshot',
    state, observed_at: observed,
    detail: `${source.reason}. Checked ${iso(source.checkedAt) || 'time unknown'}. `
      + (source.complete === true ? 'Complete only within this source scope.' : 'Partial scope; not an estate-wide inventory.')
      + (stale ? ' Retained observation is stale.' : '') };
}

function kpi(id, label, value, measuredAt, unit = '', status = 'neutral') {
  return { id, label, value: String(value), unit, measured_at: measuredAt, status };
}

async function architectureEvidence(architecture, now) {
  const snapshot = await architecture.getSnapshot(false);
  if (!snapshot?.discovery || !Array.isArray(snapshot.discovery.sources)) {
    throw new Error('Architecture returned no source inventory');
  }
  const selected = snapshot.discovery.sources.filter(source => Object.hasOwn(LABELS, source.id));
  const sections = selected.map(source => sourceSection(source, now));
  const kpis = [];
  for (const id of ['unifi-network', 'portainer']) {
    const source = selected.find(entry => entry.id === id);
    if (source?.state === 'complete' && source.complete === true
        && Number.isInteger(source.count) && source.count >= 0 && iso(source.observedAt)) {
      const stale = sections.find(entry => entry.id === id).state === 'stale';
      kpis.push(kpi(id, LABELS[id], source.count, iso(source.observedAt), 'records', stale ? 'watch' : 'neutral'));
    }
  }
  for (const [sourceId, nodeId] of [['network-health', 'unifi'], ['protect-health', 'protect'],
    ['home-assistant-health', 'homeassistant']]) {
    const section = sections.find(source => source.id === sourceId);
    const node = snapshot.health?.[nodeId];
    if (node && ['available', 'stale'].includes(section?.state)) {
      section.detail = `Reported ${nodeId} state: ${node.state}; ${node.badge}. ${section.detail}`;
    }
  }
  const metricsSource = sections.find(source => source.id === 'unraid-metrics-health');
  const metrics = snapshot.health?.['unraid-metrics']?.metrics;
  if (metrics && ['available', 'stale'].includes(metricsSource?.state)) {
    for (const [id, label] of [['gpuPercent', 'GPU utilization'], ['gpuMemoryPercent', 'GPU memory utilization'],
      ['diskPercent', 'Disk utilization']]) {
      if (Number.isFinite(metrics[id]) && metrics[id] >= 0 && metrics[id] <= 100) {
        kpis.push(kpi(id, label, metrics[id], metricsSource.observed_at, '%',
          metricsSource.state === 'stale' ? 'watch' : 'neutral'));
      }
    }
  }
  sections.push(gap('Measurement limits',
    'This is a current bounded snapshot, not historical performance, backup recovery assurance or a complete estate inventory. No trend is inferred.'));
  return { sections, kpis };
}

async function keeperEvidence(board, keeper, now) {
  const checkedAt = iso(now);
  const status = await keeper.status();
  if (typeof status?.ready !== 'boolean') throw new Error('Keeper returned invalid schema status');
  const sections = [{
    id: 'keeper-schema', label: 'Keeper schema readiness', source: 'Athena private Keeper repository',
    state: status.ready ? 'available' : 'unavailable', observed_at: checkedAt,
    detail: 'Read required Keeper relation presence and current schema version. This is not database performance, backup verification or a memory quality audit.',
  }];
  const kpis = status.schema_version == null ? [] : [
    kpi('keeper-schema-version', 'Keeper schema version', status.schema_version, checkedAt),
  ];
  if (board.id === 'knowledge-browser' || board.id === 'source-coverage') {
    if (status.ready) {
      const records = await keeper.listObservations(PRIVATE_KEEPER_OWNER, { limit: 100 });
      if (!Array.isArray(records) || records.length > 100) throw new Error('Keeper returned an invalid bounded observation list');
      kpis.push(kpi('keeper-records-returned', 'Recent facts returned (maximum 100)', records.length, checkedAt, 'records'));
      const sources = [...new Set(records.map(record => record.source_system).filter(value => typeof value === 'string' && value.trim()))];
      sections.push({
        id: 'keeper-stored-provenance', label: 'Stored knowledge provenance', source: 'Athena private Keeper revisions',
        state: 'available', observed_at: checkedAt,
        detail: `${records.length} latest observation revisions returned, capped at 100; not a total or completeness claim. `
          + (sources.length ? `Stored source labels: ${sources.slice(0, 12).map(value => value.slice(0, 60)).join(', ')}. ` : 'No source labels in the returned records. ')
          + 'Stored provenance is not current connector availability or fresh upstream evidence.',
      });
    }
    sections.push(gap('Live source coverage', 'Private Keeper storage was checked; mail, calendar, work systems and other upstream connectors were not queried. Missing connections cannot be inferred from stored source labels.'));
  } else {
    sections.push(gap('Database health limits', 'Query latency, locks, storage capacity, replicas and restore readiness were not inspected. A readable Keeper schema does not establish overall database health.'));
  }
  return { sections, kpis };
}

async function homeEvidence(persona, readHome, now) {
  const snapshot = await readHome({ environmentOnly: persona === 'pulse' });
  if (typeof snapshot?.connected !== 'boolean') throw new Error('Invalid Home Assistant snapshot');
  const observed = iso(snapshot.checkedAt);
  const stale = observed && now - Date.parse(observed) >= DEFAULT_TTL_MS;
  const available = snapshot.connected && observed;
  const temperature = (snapshot.measurements || []).filter(reading =>
    reading.id === 'configured-room-temperature' && Number.isFinite(reading.value)
      && ['°C', '°F', 'K'].includes(reading.unit) && iso(reading.observed_at));
  const sections = [{
    id: 'mapped-home-observations', label: persona === 'pulse' ? 'Configured environment reading' : 'Configured household readings',
    source: 'Existing Home Assistant widget entity mapping',
    state: available ? stale ? 'stale' : 'available' : 'unavailable', observed_at: observed,
    detail: persona === 'pulse'
      ? 'Only the configured room-temperature sensor was projected from the existing mapped home read. This is environment context, not activity, sleep, recovery, wearable data or diagnosis.'
      : String(snapshot.summary || 'No household summary returned.').slice(0, 700)
        + ' Scope: existing configured widget entities only, not a complete household or safety assessment.',
  }];
  const kpis = available ? temperature.map(reading =>
    kpi(reading.id, reading.label, reading.value, iso(reading.observed_at), reading.unit, stale ? 'watch' : 'neutral')) : [];
  if (persona === 'pulse' && !temperature.length) {
    sections[0].state = 'unavailable';
    sections[0].detail += ' No usable mapped room-temperature reading was returned.';
  }
  for (const reading of temperature) {
    sections[0].detail += ` Source state last updated ${iso(reading.source_updated_at) || 'unknown'}; read ${iso(reading.observed_at)}.`;
  }
  sections.push(gap('Unmeasured domain signals', persona === 'pulse'
    ? 'No health/wearable measurements or historical comparable samples were read; no wellbeing trend or score is inferred.'
    : 'Mail/calendar remain NEXUS-owned; messaging and security-sensitive control are not part of this read.'));
  return { sections, kpis };
}

async function envoyEvidence(actionStore, owner, now) {
  const rows = await actionStore.listPrivateDraftEvidence(owner);
  if (!Array.isArray(rows) || rows.length > 100) throw new Error('Invalid bounded private draft result');
  const checkedAt = iso(now);
  return { sections: [{
    id: 'envoy-saved-private-drafts', label: 'Saved private scheduler drafts',
    source: 'Athena scheduler joined to completed private OpenClaw ENVOY action receipts',
    state: 'available', observed_at: checkedAt,
    detail: `${rows.length} current unscheduled LinkedIn drafts returned (maximum 100), restricted to this authenticated owner and completed private ENVOY actions. Native previews, other draft sources, work posts and deleted/changed source boards are not a complete queue inventory. No post body was returned and nothing was scheduled or published.`,
  }, gap('Draft coverage limits', 'This count is a bounded saved-draft subset, not all native proposals, public engagement, publication success or an events calendar.')],
  kpis: [kpi('saved-private-drafts-returned', 'Private saved drafts returned (maximum 100)', rows.length, checkedAt, 'drafts')] };
}

function createCouncilBoardEvidenceRouter({ store, architecture, keeper, actionStore, readHome, readRepository,
  keeperEnabled = false, requireAuth, logger, now = Date.now }) {
  const router = express.Router();
  router.get('/:slug/evidence', requireAuth, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Cookie');
    try {
      const identity = BOARDS.get(req.params.slug);
      if (!identity || identity.persona === 'curator') return res.status(404).json({ error: 'No Council evidence adapter for this board' });
      const board = await store.getBoard(req.params.slug);
      if (!board) return res.status(404).json({ error: 'Board not found' });
      if (board.agent_key !== identity.persona || board.visibility !== 'private'
          || board.metadata?.action_runtime !== 'openclaw') {
        return res.status(409).json({ error: 'Evidence requires the matching private OpenClaw board identity' });
      }
      const checked = now();
      let evidence;
      if (identity.persona === 'pulse' && readHome) {
        evidence = await homeEvidence(identity.persona, readHome, checked);
      } else if (identity.persona === 'nexus' && identity.id === 'communication') {
        evidence = { sections: [gap('Private channel readiness',
          'Private channel readiness is available only through the strict native NEXUS channels.inspect action. This endpoint did not read messages, contacts, account lists or delivery state.')], kpis: [] };
      } else if (identity.persona === 'grid') {
        evidence = await architectureEvidence(architecture, checked);
      } else if (identity.persona === 'forge' && readRepository) {
        evidence = await readRepository();
      } else if (identity.persona === 'aureus' && identity.id === 'ai-spend') {
        evidence = { sections: [gap('AI spend evidence unavailable',
          'No application adapter for provider billing or native usage was queried. Tokens are not currency spend; unavailable is not zero.')], kpis: [] };
      } else if (identity.persona === 'keeper' && ['database-health', 'source-coverage', 'knowledge-browser'].includes(identity.id)) {
        evidence = keeperEnabled ? await keeperEvidence(identity, keeper, checked)
          : { sections: [{ ...gap('Keeper integration disabled', 'Native Keeper integration is disabled; storage was not queried.'), state: 'disabled' }], kpis: [] };
      } else if (identity.persona === 'envoy' && identity.id === 'draft-queue' && actionStore) {
        if (typeof req.session?.username !== 'string' || !req.session.username.trim()) {
          return res.status(401).json({ error: 'Authenticated draft owner required' });
        }
        evidence = await envoyEvidence(actionStore, req.session.username, checked);
      } else {
        evidence = { sections: [gap('Current domain evidence unavailable',
          DOMAIN_GAPS[identity.persona]
          || `No application read-only adapter for ${identity.persona}/${identity.id}. No upstream source was queried by this endpoint.`)], kpis: [] };
      }
      res.json({ schema_version: 1, checkedAt: iso(checked), boardSlug: board.slug,
        scope: 'Application operational evidence only; separate from publisher findings and upstream source freshness.',
        ...evidence });
    } catch (error) {
      logger.error('app', 'Council board evidence read failed', { message: error.message }, req.ip);
      res.status(503).json({ error: 'Council operational evidence unavailable; no healthy or empty result was inferred' });
    }
  });
  return router;
}

module.exports = { createCouncilBoardEvidenceRouter, architectureEvidence };
