import { assistantText } from './identity.js?v=4';
const SOURCES = {
  boards: '/api/frost/boards',
  tasks: '/api/frost/tasks?limit=100',
  media: '/api/curator/overview',
  architecture: '/api/architecture/status',
  topology: '/api/architecture/topology',
  stack: '/api/frost/widgets/data',
  home: '/api/frost/widgets/home-assistant',
  market: '/api/frost/widgets/market?symbols=MSFT',
  gateway: '/api/frost/gateway/status',
  agents: '/api/frost/agents',
  echoReceipt: '/api/frost/echo-receipt',
};
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const count = (value, label) => number(value) === null ? 'Unavailable' : `${value} ${label}`;
const records = (value, key) => Array.isArray(value)
  && value.every(item => item && typeof item[key] === 'string' && item[key].length > 0);
const boardRecords = value => Array.isArray(value) && value.every(item => item && (
  item.agent_key === null || (typeof item.agent_key === 'string' && item.agent_key.length > 0)));
const AGENT_ALIASES = Object.freeze({
  'nexus-life': 'nexus',
  'sentinel-life': 'sentinel',
  'forge-life': 'forge',
  'keeper-life': 'keeper',
});
const canonicalAgentKey = value => AGENT_ALIASES[value] || value;
const OPENCLAW_AGENTS = new Set([
  'nexus', 'echo', 'atlas', 'sentinel', 'forge', 'keeper', 'curator', 'grid', 'hearth',
  'aureus', 'pulse', 'envoy',
]);
const TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TASK_STATES = new Set(['queued', 'running', 'delegated', 'waiting_for_approval',
  'cancellation_requested', 'cancelled', 'completed', 'failed']);

function nativeTaskRecords(value) {
  return records(value?.tasks, 'agent_id')
    ? value.tasks.filter(task => task.runtime_id === 'openclaw'
      && !globalThis.SNFXBoardProducts.retiredRoles.includes(task.agent_id.replace(/-life$/, ''))) : null;
}

export function echoTaskSample(value) {
  const tasks = nativeTaskRecords(value);
  return tasks && tasks.filter(task => TASK_ID.test(task.id || '')
    && /^[a-z0-9-]{1,40}$/i.test(task.agent_id) && TASK_STATES.has(task.status))
    .slice(0, 5).map(({ id, agent_id, status }) => ({ id, agent: agent_id, status }));
}

export function echoReceiptView(value, now = Date.now()) {
  const unavailable = { state: 'error', label: 'Receipt unavailable', boards: [] };
  if (!value || value.schema_version !== 1) return unavailable;
  if (value.state === 'missing' && value.receipt === null) {
    return { state: 'missing', label: 'Awaiting daily receipt', boards: [] };
  }
  const receipt = value.receipt;
  const expected = ['openclaw-echo-presentation-frost-health', 'openclaw-atlas-presentation-research-learning'];
  const timestamp = Date.parse(receipt?.recorded_at);
  if (!['current', 'partial', 'stale'].includes(value.state)
      || receipt?.verification !== 'saved-content-readback'
      || !Number.isFinite(timestamp) || timestamp > now
      || !Array.isArray(receipt.boards) || receipt.boards.length !== 2
      || expected.some(slug => receipt.boards.filter(board => board?.slug === slug).length !== 1)
      || receipt.boards.some(board => !/^[a-f0-9]{64}$/.test(board.content_hash || '')
        || !Number.isFinite(Date.parse(board.revision)) || !Number.isFinite(Date.parse(board.as_of))
        || !Number.isFinite(Date.parse(board.stale_after))
        || !Number.isSafeInteger(board.sources?.available) || !Number.isSafeInteger(board.sources?.total)
        || board.sources.available < 0 || board.sources.total < board.sources.available
        || !Number.isSafeInteger(board.open_items) || board.open_items < 0
        || !Array.isArray(board.gaps) || board.gaps.length > 30
        || board.gaps.some(gap => typeof gap?.id !== 'string' || gap.id.length > 120
          || typeof gap.state !== 'string' || gap.state.length > 40))) return unavailable;
  const stale = value.state === 'stale' || now - timestamp >= 36 * 60 * 60 * 1000
    || receipt.boards.some(board => Date.parse(board.stale_after) <= now);
  const partial = value.state === 'partial' || receipt.boards.some(board => !board.sources.total
    || board.sources.available !== board.sources.total || board.gaps.length);
  return { state: stale ? 'stale' : partial ? 'partial' : 'current',
    label: stale ? 'Stale daily receipt' : partial ? 'Saved with source gaps' : 'Saved-content receipt',
    date: receipt.recorded_at, boards: receipt.boards };
}

export function agentBoardSummary(key, data, now = Date.now()) {
  const catalogue = globalThis.SNFXBoardProducts;
  const executive = globalThis.SNFXExecutiveBoards;
  if (!catalogue || !executive) throw new Error('Canonical board presentation is unavailable');
  const available = boardRecords(data.boards?.boards);
  const definitions = catalogue.definitions[key] || [];
  const merged = available && key === 'grid' ? executive.mergeGridBoards(data.boards.boards)
    : available && key === 'forge' ? executive.mergeForgeBoards(data.boards.boards) : null;
  const sourcesFor = key === 'forge' ? executive.forgeSources : executive.gridSources;
  const canonical = available ? executive.visibleBoards(merged
    ? [...data.boards.boards.filter(board => !sourcesFor([board]).length), merged] : data.boards.boards)
    .filter(board => canonicalAgentKey(board.agent_key) === key
      && board.metadata?.profile_board !== true && catalogue.find(board)) : [];
  const products = definitions.filter(product => !product.destination).map(product => ({
    id: product.id, title: product.title,
    reports: canonical.filter(board => catalogue.find(board).id === product.id).map(board => {
      const metadata = board.metadata?.executive;
      const structured = metadata?.schema_version === 1 && Array.isArray(metadata.items)
        && Array.isArray(metadata.source_sections) && metadata.source_sections.every(source =>
          source && typeof source === 'object' && !Array.isArray(source));
      const view = structured ? executive.model(metadata, now) : null;
      const sources = view?.sources || [];
      const gaps = sources.filter(source => source.state !== 'available').length;
      const verified = !!sources.length;
      return {
        board, domain: 'Private',
        headline: typeof metadata?.headline === 'string' && metadata.headline.trim()
          ? metadata.headline : typeof board.synopsis?.headline === 'string' && !board.synopsis.derived
            ? board.synopsis.headline : 'Published report; executive assessment unavailable.',
        asOf: structured ? metadata.as_of : null,
        state: !view || !verified ? 'unverified'
          : data.boards.snapshotStale || view.stale ? 'stale' : gaps ? 'partial' : 'current',
        open: view ? view.active.length : null,
        attention: view ? view.active.filter(item => typeof item.id === 'string'
          && typeof item.title === 'string' && item.title.trim()).slice(0, 2) : [],
        sources: sources.length, available: sources.length - gaps, gaps: verified ? gaps : null,
        kpis: structured && Array.isArray(metadata.kpis) ? metadata.kpis.filter(kpi =>
          kpi && typeof kpi.label === 'string'
          && ['string', 'number'].includes(typeof kpi.value)
          && (typeof kpi.value === 'number' ? Number.isFinite(kpi.value) : kpi.value.trim())
          && (kpi.unit === undefined || typeof kpi.unit === 'string')
          && typeof kpi.measured_at === 'string'
          && Number.isFinite(Date.parse(kpi.measured_at)) && Date.parse(kpi.measured_at) <= now).slice(0, 2) : [],
      };
    }).sort((a, b) => a.domain.localeCompare(b.domain)),
  }));
  const reports = products.flatMap(product => product.reports);
  return {
    available, products, reports,
    missing: products.filter(product => !product.reports.length).length,
    open: reports.length && reports.every(report => report.open !== null)
      ? reports.reduce((total, report) => total + report.open, 0) : null,
    gaps: reports.length && reports.every(report => report.gaps !== null)
      ? reports.reduce((total, report) => total + report.gaps, 0) : null,
  };
}

export function systemMapSummary(snapshot, now = Date.now()) {
  if (!records(snapshot?.system?.nodes, 'id') || !snapshot.system.nodes.length) return null;
  const counts = { healthy: 0, live: 0, degraded: 0, offline: 0, unknown: 0, configured: 0, disabled: 0, pending: 0 };
  const problems = [];
  const fresh = typeof snapshot.checkedAt === 'number' && now - snapshot.checkedAt >= 0
    && now - snapshot.checkedAt < (number(snapshot.ttlMs) || 60000) && !snapshot.stale;
  const nodes = snapshot.system.nodes;
  for (const node of nodes) {
    const probe = node.probe && snapshot.probes?.[node.probe];
    const evidence = ['disabled', 'standby', 'unknown'].includes(node.routeState)
      ? { state: node.routeState } : probe || snapshot.nodes?.[node.binding];
    let bucket = 'unknown';
    if (fresh && evidence?.state === 'disabled') bucket = 'disabled';
    else if (fresh && evidence?.state === 'standby') bucket = 'pending';
    else if (fresh && evidence?.state === 'implemented') bucket = 'configured';
    else if (fresh && evidence?.state === 'down') bucket = 'offline';
    else if (fresh && evidence?.state === 'degraded') bucket = 'degraded';
    else if (fresh && evidence?.state === 'live') {
      bucket = probe && !probe.weak ? 'healthy' : 'live';
    }
    counts[bucket] += 1;
    if (bucket === 'offline' || bucket === 'degraded') problems.push({ id: node.id, label: node.label || node.id, state: bucket });
  }
  return { total: nodes.length, counts, problems, fresh };
}

function mediaReading(service, text) {
  if (!service || !['available', 'degraded'].includes(service.state)) {
    return service?.state === 'unconfigured' ? 'Not configured' : 'Unavailable';
  }
  return text + (service.state === 'degraded' ? ' (partial)' : '');
}

function badge(home, id) {
  const item = home?.connected && Array.isArray(home.badges) && home.badges.find(entry => entry?.id === id);
  return item && !item.unavailable && Array.isArray(item.values)
    && item.values.every(value => value && typeof value.text === 'string')
    ? item.values.map(value => value.text).join(' / ') || 'Unavailable' : 'Unavailable';
}

export function agentRows(key, data) {
  const rows = [];
  const nativeTasks = nativeTaskRecords(data.tasks);
  if (key === 'echo') {
    const finished = nativeTasks?.filter(task => {
      const start = Date.parse(task.started_at), end = Date.parse(task.completed_at);
      return ['completed', 'failed', 'cancelled'].includes(task.status)
        && Number.isFinite(start) && Number.isFinite(end) && end >= start && end <= Date.now();
    });
    const gateway = data.gateway?.openclaw;
    rows.push(
      ['Gateway observation', gateway?.reachable === true ? 'Protocol reachable (not voice quality)'
        : gateway?.reachable === false ? gateway.reason || 'Unreachable' : 'Unavailable'],
      ['Native task sample', nativeTasks ? `${nativeTasks.length} in latest 100 visible records` : 'Unavailable'],
      ['Running tasks', nativeTasks ? nativeTasks.filter(task => task.status === 'running').length : 'Unavailable'],
      ['Failed tasks', nativeTasks ? nativeTasks.filter(task => task.status === 'failed').length : 'Unavailable'],
      ['Recorded task duration', finished?.length
        ? `${Math.max(...finished.map(task => Date.parse(task.completed_at) - Date.parse(task.started_at)))} ms maximum / ${finished.length} timed tasks`
        : 'Unavailable'],
      ['First audio / ack / barge-in', 'Unavailable: no measured latency source'],
      ['Nightly evaluations', 'Unavailable: no evaluator result source'],
      ['Task currency cost', 'Unavailable: no billing source'],
    );
  }
  if (key === 'nexus') {
    const canonical = boardRecords(data.boards?.boards)
      ? globalThis.SNFXExecutiveBoards.visibleBoards(data.boards.boards)
        .filter(board => globalThis.SNFXBoardProducts.find(board)) : null;
    rows.push(['Council reports', canonical ? canonical.length : 'Unavailable'],
      ['Running tasks', nativeTasks ? nativeTasks.filter(task =>
        ['queued', 'running', 'waiting_for_approval', 'cancellation_requested'].includes(task.status)).length : 'Unavailable']);
  }
  if (key === 'curator') {
    const media = data.media || {};
    rows.push(
      ['Plex', mediaReading(media.plex, `${count(media.plex?.movies, 'movies')} / ${count(media.plex?.series, 'series')}`)],
      ['Radarr', mediaReading(media.radarr, `${count(media.radarr?.inventory?.total, 'movies')} / ${count(media.radarr?.queue, 'queued')}`)],
      ['Sonarr', mediaReading(media.sonarr, `${count(media.sonarr?.inventory?.total, 'series')} / ${count(media.sonarr?.queue, 'queued')}`)],
      ['SABnzbd', badge(data.home, 'sensor.sabnzbd_speed')],
      ['Seerr', mediaReading(media.seerr, count(media.seerr?.requestCount, 'recent requests'))],
    );
  }
  if (key === 'grid') {
    const map = systemMapSummary(data.architecture);
    rows.push(...(map ? [
        ['System map', count(map.total, 'components')],
        ['Healthy (probed)', map.counts.healthy], ['Live evidence only', map.counts.live],
        ['Degraded', map.counts.degraded], ['Offline', map.counts.offline],
        ['Configured (not health)', map.counts.configured],
        ['Disabled paths', map.counts.disabled], ['Pending / standby', map.counts.pending],
        [map.fresh ? 'Unknown / unmeasured' : 'Stale / unmeasured', map.counts.unknown],
      ] : [['System map', 'Unavailable']]));
    const system = data.architecture?.system || data.topology?.system;
    if (records(system?.layers, 'id') && records(system?.nodes, 'id')) {
      for (const layer of system.layers) {
        const members = system.nodes.filter(node => node.layer === layer.id);
        rows.push([layer.label.replace(/^\d+ \/ /, ''),
          members.map(node => node.label || node.id).join(', ') || 'Unavailable']);
      }
      rows.push(['Placement inventory', system.inventory?.checkedAt
        ? `${globalThis.SNFXTime.date(system.inventory.checkedAt)} (dated; not health)` : 'Unavailable']);
    }
    const live = map?.fresh ? data.architecture?.live : null;
    rows.push(
      ['MCP registry', number(live?.upstreamsReady) !== null && number(live?.upstreamsTotal) !== null
        ? `${live.upstreamsReady}/${live.upstreamsTotal} ready / ${count(live.toolsExposed, 'tools')}` : 'Unavailable'],
      ['Registered adapters', Array.isArray(live?.upstreams)
        ? live.upstreams.map(upstream => `${upstream.name}: ${upstream.retired ? 'retired reference (not an active route)' : upstream.state}`).join(', ') || 'None reported' : 'Unavailable'],
      ['Local models', Array.isArray(live?.models)
        ? live.models.map(model => model.name).join(', ') || 'None reported' : 'Unavailable'],
    );
    const metrics = data.stack?.infrastructure;
    const percent = value => number(value) === null ? 'Unavailable' : `${Number(value.toFixed(1))}%`;
    rows.push(
      ['Unraid resources', `CPU ${percent(metrics?.unraid?.cpuPercent)} / GPU ${percent(metrics?.unraid?.gpuPercent)} / storage ${percent(metrics?.unraid?.diskPercent)}`],
      ['Synology resources', `CPU ${percent(metrics?.synology?.cpuPercent)} / memory ${percent(metrics?.synology?.memoryPercent)} / storage ${percent(metrics?.synology?.diskPercent)}`],
      ['Host readings received', data.stack?.checkedAt ? globalThis.SNFXTime.dateTime(data.stack.checkedAt) : 'Unavailable'],
      ['HA read-only adapter', data.stack?.homeAssistant?.status || 'Unavailable'],
      ['Gateway connection', data.gateway?.openclaw?.reachable === true
        ? `Protocol reachable${data.gateway.openclaw.version ? ' / ' + data.gateway.openclaw.version : ''}${data.gateway.openclaw.cached ? ' (cached)' : ''}`
        : data.gateway?.openclaw?.reachable === false ? data.gateway.openclaw.reason || 'Unreachable' : 'Unavailable'],
      ['Configured connections', Array.isArray(data.topology?.configuration?.links)
        ? data.topology.configuration.links.map(link => link.name
          + (link.state === 'retired-reference' ? ' (retired link)' : '')).join(', ') || 'None configured' : 'Unavailable'],
    );
  }
  const boards = boardRecords(data.boards?.boards)
    ? data.boards.boards.filter(board => !globalThis.SNFXBoardProducts.retiredWork(board)
      && canonicalAgentKey(board.agent_key) === key
      && globalThis.SNFXBoardProducts.resolveLink(key, board.slug).role === key) : null;
  const publishedReports = boards?.filter(board => board.metadata?.profile_board !== true);
  const latest = publishedReports?.slice().sort((a, b) =>
    (Date.parse(b.published_at || b.updated_at) || 0) - (Date.parse(a.published_at || a.updated_at) || 0))[0];
  const tasks = key === 'nexus' ? nativeTasks : records(data.tasks?.tasks, 'agent_id')
    ? data.tasks.tasks.filter(task => canonicalAgentKey(task.agent_id) === key) : null;
  const profile = Array.isArray(data.agents?.agents)
    ? data.agents.agents.find(agent => canonicalAgentKey(agent?.id || agent?.key) === key) : null;
  const execution = profile?.execution
    && Array.isArray(profile.execution.runtimes)
    && Array.isArray(profile.execution.operations)
    && Array.isArray(profile.execution.handoffs)
    ? profile.execution : null;
  const tab = Array.isArray(data.boards?.tabs)
    ? data.boards.tabs.find(item => canonicalAgentKey(item?.key) === key) : null;
  const runtimes = [...new Set([
    ...(Array.isArray(tab?.runtimes) ? tab.runtimes : []),
    ...(execution?.runtimes || []),
  ])];
  const publication = runtime => {
    if (!boards) return 'Unavailable: board read failed or has not completed';
    const reports = publishedReports.filter(board => {
      const producer = board.metadata?.action_runtime || board.metadata?.producer;
      return producer === runtime;
    });
    if (!reports.length) return 'Under construction: no accepted report';
    const now = Date.now();
    const fresh = reports.filter(board => {
      const updated = Date.parse(board.metadata?.executive?.as_of || board.published_at || board.updated_at);
      const expiry = Date.parse(board.metadata?.executive?.stale_after)
        || updated + 7 * 24 * 60 * 60 * 1000;
      return Number.isFinite(updated) && updated <= now && expiry > now;
    });
    return `${reports.length} published / ${fresh.length} current`;
  };
  const coverage = runtime => {
    if (!boards) return 'Unavailable: board read failed or has not completed';
    const reports = publishedReports.filter(board =>
      (board.metadata?.action_runtime || board.metadata?.producer) === runtime);
    if (!reports.length) return 'Under construction: no accepted report';
    const unverified = reports.filter(board => !Array.isArray(board.metadata?.executive?.source_sections)
      || !board.metadata.executive.source_sections.length).length;
    const sections = reports.flatMap(board => {
      const expiry = Date.parse(board.metadata?.executive?.stale_after);
      return Array.isArray(board.metadata?.executive?.source_sections)
        ? board.metadata.executive.source_sections.filter(section => section && typeof section === 'object')
          .map(section => expiry <= Date.now() && section.state === 'available' ? { ...section, state: 'stale' } : section)
        : [];
    });
    if (!sections.length) return 'Unverified: publisher source coverage not supplied';
    const counts = Object.fromEntries(['available', 'unavailable', 'error', 'disabled', 'stale'].map(state =>
      [state, sections.filter(section => section.state === state).length]));
    const missing = [...Object.entries(counts).filter(([state, total]) => state !== 'available' && total)
      .map(([state, total]) => `${total} ${state}`), ...(unverified ? [`${unverified} unverified reports`] : [])].join(' / ');
    return `${counts.available}/${sections.length} sources current${missing ? '; ' + missing : ''}`;
  };
  if (key === 'aureus') {
    const quote = Array.isArray(data.market?.quotes)
      ? data.market.quotes.find(item => item?.symbol === 'MSFT' && !item.error) : null;
    const money = value => number(value) === null ? 'Unavailable'
      : `${quote?.currency === 'USD' ? '$' : ''}${value.toFixed(2)}`;
    rows.push(
      ['MSFT price', quote ? money(quote.price) : 'Unavailable'],
      ['Day change', quote && typeof quote.changePercent === 'number' && Number.isFinite(quote.changePercent)
        ? `${quote.changePercent >= 0 ? '+' : ''}${quote.changePercent.toFixed(2)}%` : 'Unavailable'],
      ['Day range', quote && number(quote.dayLow) !== null && number(quote.dayHigh) !== null
        ? `${money(quote.dayLow)} - ${money(quote.dayHigh)}` : 'Unavailable'],
      ['52-week range', quote && number(quote.fiftyTwoWeekLow) !== null && number(quote.fiftyTwoWeekHigh) !== null
        ? `${money(quote.fiftyTwoWeekLow)} - ${money(quote.fiftyTwoWeekHigh)}` : 'Unavailable'],
      ['Quote time', quote?.asOf ? `${globalThis.SNFXTime.dateTime(quote.asOf)}${quote.stale ? ' (stale)' : ''}` : 'Unavailable'],
    );
  }
  if (key === 'sentinel') {
    rows.push(['Home security', data.home?.security || 'Unavailable'],
      ['Windows open', count(data.home?.windowsOpen, 'open')]);
  }
  if (key === 'hearth') {
    rows.push(['People home', badge(data.home, 'sensor.count_person_home')],
      ['Climate', badge(data.home, 'climate.all_thermostats')]);
  }
  if (key === 'forge') {
    rows.push(['Pull requests', count(data.github?.openPullRequests, 'open')],
      ['Workflow', data.github?.workflowStatus || 'Unavailable']);
  }
  if (execution) {
    const approvals = execution.operations.reduce((counts, operation) => {
      if (Object.prototype.hasOwnProperty.call(counts, operation.approval)) counts[operation.approval] += 1;
      return counts;
    }, { observe: 0, prepare: 0, execute: 0 });
    rows.push(
      ['Runtime', execution.runtimes.includes('openclaw') ? 'Frost / OpenClaw' : 'Unavailable'],
      ['Operations', count(execution.operations.length, 'bounded')],
      ['Approval gate', `${approvals.observe} read / ${approvals.prepare} prepare / ${approvals.execute} execute`],
      ['Handoffs', count(execution.handoffs.length, 'defined')],
    );
  }
  rows.push(['Briefings', publishedReports ? publishedReports.length : 'Unavailable']);
  if (boards && boards.length > publishedReports.length) {
    rows.push(['Role guides', `${boards.length - publishedReports.length} reference only`]);
  }
  rows.push(['Available actions', boards
    ? boards.reduce((total, board) => total + (Array.isArray(board.metadata?.action_items) ? board.metadata.action_items.length : 0), 0)
    : 'Unavailable']);
  rows.push(['Latest report', latest
    ? String(latest.synopsis?.headline || latest.title || 'Untitled').slice(0, 140)
    : boards ? 'Under construction: no accepted report' : 'Unavailable']);
  if (latest) rows.push(['Report dated', latest.published_at || latest.updated_at
    ? globalThis.SNFXTime.dateTime(latest.published_at || latest.updated_at) : 'Unknown']);
  rows.push(['Recent task', tasks ? tasks.length ? tasks[0].status || 'Unavailable' : 'None in latest 100 tasks' : 'Unavailable']);
  if (OPENCLAW_AGENTS.has(key)) {
    const gateway = data.gateway?.openclaw;
    const agent = gateway?.reachable === true && Array.isArray(gateway.agents)
      ? gateway.agents.find(item => canonicalAgentKey(item?.id) === key) : null;
    rows.push(['Sessions', number(agent?.sessionCount) ?? 'Unavailable']);
  }
  for (const runtime of runtimes.filter(runtime => runtime === 'openclaw')) {
    rows.push(['Private boards', publication(runtime)]);
    rows.push(['Private sources', coverage(runtime)]);
  }
  if (!runtimes.length) rows.push(['Board publication', boards
    ? publishedReports.length ? `${publishedReports.length} published; runtime coverage unverified`
      : 'Under construction: no accepted report'
    : 'Unavailable: board read failed or has not completed']);
  return rows;
}

const ICONS = {
  media: 'M4 4h16v16H4z M9 4v16 M15 4v16 M4 9h5 M4 15h5 M15 9h5 M15 15h5',
  screen: 'M3 4h18v13H3z M8 21h8 M12 17v4',
  download: 'M12 3v12 M7 10l5 5 5-5 M4 16v5h16v-5',
  request: 'M4 4h16v13H9l-5 4z M8 8h8 M8 12h5',
  grid: 'M3 3h6v6H3z M15 3h6v6h-6z M3 15h6v6H3z M15 15h6v6h-6z',
  check: 'M4 12l5 5L20 6',
  activity: 'M2 12h5l3-8 4 16 3-8h5',
  warning: 'M12 3L2 21h20z M12 9v5 M12 17v1',
  offline: 'M6 6l12 12 M18 6L6 18',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18 M12 7v5l3 2',
  shield: 'M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6z',
  people: 'M8 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6 M2 21v-5a6 6 0 0 1 12 0v5 M16 4a3 3 0 0 1 0 6 M17 13a5 5 0 0 1 5 5v3',
  climate: 'M10 4a2 2 0 0 1 4 0v10a4 4 0 1 1-4 0z M12 9v8',
  branch: 'M6 3v14 M18 3v5c0 4-12 0-12 6 M3 3h6 M15 3h6 M3 21h6',
  document: 'M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h6',
};
const METRICS = {
  Plex: ['media', 'Plex'], Radarr: ['media', 'Radarr'], Sonarr: ['screen', 'Sonarr'],
  SABnzbd: ['download', 'SABnzbd'], Seerr: ['request', 'Seerr'],
  'System map': ['grid', 'Map nodes'], 'Healthy (probed)': ['check', 'Probed healthy'],
  'Live evidence only': ['activity', 'Live evidence'], Degraded: ['warning', 'Degraded'],
  Offline: ['offline', 'Offline'], 'Unknown / unmeasured': ['request', 'Unknown'],
  'Stale / unmeasured': ['clock', 'Stale'], 'Home security': ['shield', 'Security'],
  'Windows open': ['grid', 'Windows'], 'People home': ['people', 'People home'],
  Climate: ['climate', 'Climate'], 'Pull requests': ['branch', 'Pull requests'],
  Workflow: ['activity', 'Workflow'], Briefings: ['document', 'Briefings'],
  'Latest report': ['document', 'Latest briefing'], 'Recent task': ['activity', 'Task'],
  Sessions: ['people', 'Sessions'],
  'MSFT price': ['activity', 'MSFT'], 'Day change': ['activity', 'Day change'],
  'Day range': ['activity', 'Day range'], '52-week range': ['activity', '52-week range'],
  'Quote time': ['clock', 'Quote time'],
  Runtime: ['activity', 'Runtime'], Operations: ['check', 'Bounded operations'],
  'Approval gate': ['shield', 'Approval gate'], Handoffs: ['branch', 'Handoffs'],
  'Available actions': ['activity', 'Declared actions'],
  Reports: ['document', 'Reports'], 'Open items': ['warning', 'Open items'],
  'Source gaps': ['request', 'Source gaps'],
};

export function metricPresentation(label, value) {
  const text = String(value);
  const unavailable = /^(unavailable(?:\b.*)?|not configured|unknown|under construction:.*)$/i.test(text);
  const sourceCoverage = ['Work sources', 'Private sources'].includes(label);
  const partial = label !== 'Latest report' && (/ \(partial\)$/.test(text)
    || !unavailable && text.includes('Unavailable')
    || sourceCoverage && (/^Unverified:/.test(text) || /; \d+ (?:unavailable|error|disabled|stale|unverified)/.test(text)));
  const compact = label === 'Latest report' && !unavailable ? text : text.replace(/Unavailable/g, '\u2014').replace(/Not configured/g, '\u2014')
    .replace(/None in latest 100 tasks/, 'No recent task').replace(/ \(partial\)/g, ' *')
    .replace(/ components$/, '').replace(/ recent requests$/, ' recent');
  const definition = METRICS[label] || ['document', label];
  let tone = unavailable ? 'unknown' : partial ? 'issue' : null;
  if (!unavailable && !partial && ['Recent task', 'Workflow'].includes(label)) {
    tone = /^(completed|success)$/.test(text) ? 'ok'
      : /^(failed|failure|error)$/.test(text) ? 'critical'
        : text === 'blocked' ? 'issue' : 'neutral';
  } else if (!unavailable && label === 'Day change') {
    const change = Number.parseFloat(text);
    tone = Number.isFinite(change) ? change > 0 ? 'ok' : change < 0 ? 'critical' : 'neutral' : 'unknown';
  } else if (typeof value === 'number' && ['Degraded', 'Offline', 'Healthy (probed)', 'Unknown / unmeasured', 'Stale / unmeasured'].includes(label)) {
    tone = label === 'Degraded' ? value > 0 ? 'issue' : 'ok'
      : label === 'Offline' ? value > 0 ? 'critical' : 'ok'
        : label === 'Healthy (probed)' ? value > 0 ? 'ok' : 'neutral' : 'unknown';
  } else if (typeof value === 'number' && ['Open items', 'Source gaps'].includes(label)) {
    tone = value > 0 ? 'issue' : 'neutral';
  }
  return {
    icon: definition[0], label: definition[1], value: compact,
    tone,
    inline: label !== 'Latest report' && compact.length <= 12,
    detail: `${label}: ${text}${label === 'Recent task' ? ' (latest 100 tasks)' : ''}${label === 'Available actions' ? '; declarations are not runtime readiness or permission' : ''}`,
    state: partial ? 'partial' : unavailable ? 'unavailable' : label === 'Recent task' && text === 'running' ? 'running' : 'measured',
  };
}

export function statusDot(tone, label) {
  const dot = document.createElement('span');
  dot.className = 'frost-status-dot';
  dot.dataset.tone = ['ok', 'issue', 'critical', 'unknown', 'neutral'].includes(tone) ? tone : 'unknown';
  dot.setAttribute('role', 'img');
  dot.setAttribute('aria-label', label);
  dot.title = label;
  return dot;
}

export function statusTone(value) {
  const reading = String(value || '').trim().toLowerCase();
  if (/^(ok|healthy|available|connected|success|completed|operational|all systems operational)$/.test(reading)) return 'ok';
  if (/^(critical|failed|failure|down|error)$/.test(reading)) return 'critical';
  if (/^(degraded|partial|warning|issue)$/.test(reading)) return 'issue';
  if (/^(running|queued|pending|in_progress)$/.test(reading)) return 'neutral';
  return 'unknown';
}

function metricIcon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name] || ICONS.document);
  svg.append(path);
  return svg;
}

export function agentImage(value) {
  return typeof value === 'string' && /^\/(?:images\/(?:frost|agents)|uploads)\/[^?#\\]+(?:\?[^#\\]*)?$/.test(value)
    && !value.split('/').includes('..') ? value : null;
}

export function sectionDestination(template, doc = document) {
  if (template === 'heart') {
    const sections = [...doc.querySelectorAll('.custom-body--heart')].map(host => host.closest('section[id]'))
      .filter(section => section && !section.hidden && section.style.display !== 'none');
    return sections.length === 1 ? { section: sections[0], href: `/#${encodeURIComponent(sections[0].id)}` } : null;
  }
  const section = doc.querySelector(`.custom-body--${template}`)?.closest('section[id]');
  return section ? { section, href: `/#${encodeURIComponent(section.id)}` } : null;
}

export async function openAgentDestination(template, component, {
  doc = document, win = window, leave = () => {}, boardSlug = null,
  boardView = 'actions',
  fetchImpl = globalThis.fetch,
} = {}) {
  if (template === 'command') {
    const resolved = globalThis.SNFXBoardProducts.resolveLink(component, boardSlug);
    component = resolved.role; boardSlug = resolved.slug;
  }
  const relocated = template === 'command'
    ? globalThis.SNFXBoardProducts.destinationFor(component, boardSlug) : '';
  if (relocated) {
    const destination = globalThis.SNFXBoardProducts.destinations[relocated];
    const view = ['executive', 'markdown', 'history'].includes(boardView) ? boardView : 'executive';
    if (doc.body?.dataset.frostStandalone !== 'true') {
      if (typeof win.openFrostAgentBoard !== 'function') return { ok: false, error: 'Board navigation is unavailable.' };
      const result = await win.openFrostAgentBoard(component, boardSlug, view);
      if (result.ok) leave();
      return result;
    }
    try {
      const response = await fetchImpl('/api/content', { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error(`Section lookup returned HTTP ${response.status}`);
      const content = await response.json();
      const matches = Array.isArray(content.sections) ? content.sections.filter(section =>
        (destination.surface === 'social' ? section?.id === 'social' : section?.template === destination.surface)
        && section.visible !== false && typeof section.id === 'string' && section.id) : [];
      if (content.authenticated !== true || matches.length !== 1) return { ok: false, error: 'Section is unavailable or ambiguous.' };
      const params = new URLSearchParams();
      if (destination.surface === 'heart') {
        params.set('heartView', relocated); params.set('heartBoardView', view);
      } else if (destination.surface === 'architecture') {
        params.set('architectureTab', relocated); params.set('architectureView', view);
      } else {
        params.set('socialView', relocated); params.set('socialDraftView', view);
      }
      win.location.assign(`/?${params}#${encodeURIComponent(matches[0].id)}`);
      return { ok: true, navigating: true };
    } catch (error) {
      return { ok: false, error: `Could not open section: ${error.message}` };
    }
  }
  if (template === 'command' && component === 'envoy'
      && (!boardSlug || boardSlug === 'openclaw-envoy-presentation-draft-queue')) {
    const view = ['executive', 'markdown', 'history'].includes(boardView) ? boardView : 'executive';
    if (doc.body?.dataset.frostStandalone === 'true') {
      win.location.assign(`/?socialView=draft-queue&socialDraftView=${view}#social`);
      return { ok: true, navigating: true };
    }
    if (typeof win.openFrostAgentBoard !== 'function') return { ok: false, error: 'Social navigation is unavailable.' };
    const result = await win.openFrostAgentBoard(component, boardSlug, view);
    if (result.ok) leave();
    return result;
  }
  const gridActions = template === 'command' && component === 'grid';
  if (gridActions) { template = 'architecture'; component = null; }
  const forgeSection = template === 'command' && component === 'forge';
  if (forgeSection) { template = 'forge'; component = null; }
  if (template === 'command' && component === 'hearth'
      && boardSlug === 'openclaw-hearth-presentation-household-pulse') {
    template = 'heart'; component = null;
  }
  const destination = sectionDestination(template, doc);
  if (!destination) {
    if (doc.body?.dataset.frostStandalone !== 'true'
      || !['command', 'architecture', 'kometa', 'heart', 'forge'].includes(template)) {
      return { ok: false, error: 'Section is not available.' };
    }
    try {
      const response = await fetchImpl('/api/content', { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error(`Section lookup returned HTTP ${response.status}`);
      const content = await response.json();
      const matches = Array.isArray(content.sections) ? content.sections.filter(section =>
        section?.template === template && section.visible !== false
        && typeof section.id === 'string' && section.id) : [];
      if (matches.length !== 1) {
        return { ok: false, error: 'Section is unavailable or ambiguous.' };
      }
      const params = new URLSearchParams();
      if (forgeSection) params.set('forgeView', ['executive', 'markdown', 'history'].includes(boardView) ? boardView : 'executive');
      if (gridActions) {
        params.set('architectureTab', 'actions');
        params.set('architectureView', ['executive', 'markdown', 'history'].includes(boardView) ? boardView : 'executive');
      }
      if (template === 'command' && component) {
        params.set('frostTab', component);
        if (boardSlug) {
          params.set('frostBoard', boardSlug);
          params.set('frostView', boardView);
        }
      }
      if (template === 'architecture' && component) params.set('architectureComponent', component);
      const query = params.size ? `?${params}` : '';
      win.location.assign(`/${query}#${encodeURIComponent(matches[0].id)}`);
      return { ok: true, navigating: true };
    } catch (error) {
      return { ok: false, error: `Could not open section: ${error.message}` };
    }
  }
  if (template === 'heart' && typeof win.openHeartSection === 'function') {
    const result = win.openHeartSection();
    if (result.ok) leave();
    return result;
  }
  if (forgeSection) {
    if (typeof win.openForgeSection !== 'function') return { ok: false, error: 'Forge navigation is unavailable.' };
    const result = await win.openForgeSection(boardView);
    if (result.ok) leave();
    return result;
  }
  if (gridActions) {
    if (typeof win.openArchitectureActions !== 'function') {
      return { ok: false, error: 'Architecture Actions navigation is unavailable.' };
    }
    const result = await win.openArchitectureActions(boardView);
    if (!result.ok) return result;
    leave();
    return result;
  }
  if (template === 'command' && component && typeof win.openFrostAgentBoard === 'function') {
    const result = await win.openFrostAgentBoard(component, boardSlug, boardSlug ? boardView : 'executive');
    if (!result.ok) return result;
    leave();
    return result;
  }
  if (template === 'architecture' && component && typeof win.openArchitectureComponent === 'function') {
    const result = await win.openArchitectureComponent(component);
    if (!result.ok) return result;
    leave();
    destination.section.scrollIntoView({ block: 'start' });
    return result;
  }
  leave();
  destination.section.scrollIntoView({ block: 'start' });
  win.location.hash = destination.href.slice(2);
  const error = template === 'command'
    ? 'Agent boards opened; direct agent selection is unavailable.'
    : 'Grid opened; component focus is unavailable.';
  if (component) {
    let notice = destination.section.querySelector('[data-agent-navigation-notice]');
    if (!notice) {
      notice = doc.createElement('p');
      notice.setAttribute('data-agent-navigation-notice', '');
      notice.setAttribute('role', 'status');
      notice.tabIndex = -1;
      destination.section.prepend(notice);
    }
    notice.textContent = error;
    notice.focus({ preventScroll: true });
  }
  return component ? { ok: false, error } : { ok: true };
}

export function createAgentWidgets({ register, visible, leave, fetchImpl = fetch }) {
  const cards = new Map();
  const data = {};
  const errors = {};
  const pending = new Map();
  const received = {};
  let generation = 0;
  let active = false;
  let timer = null;

  function render(card) {
    const { key, body, footer, status, problems, image, metrics, indicator, technical, technicalBody } = card;
    const storedSources = new Set(['boards', 'echoReceipt']);
    const snapshotStale = source => !!errors[source] || Date.now() - received[source] >= 90000;
    const current = Object.fromEntries(Object.entries(data).filter(([source]) =>
      typeof received[source] === 'number'
      && (storedSources.has(source) || !snapshotStale(source))).map(([source, value]) => {
      if (!storedSources.has(source) || !snapshotStale(source)) return [source, value];
      return [source, { ...value, snapshotStale: true,
        ...(source === 'echoReceipt' && value.receipt ? { state: 'stale' } : {}) }];
    }));
    const imageUrl = agentImage(card.defaultImage);
    if (imageUrl && image.getAttribute('src') !== imageUrl) {
      image.hidden = false;
      image.src = imageUrl;
    }
    const summary = agentBoardSummary(key, current);
    const rows = agentRows(key, current);
    const entries = key === 'curator' ? rows.filter(([label]) => ['Plex', 'Sonarr', 'Seerr'].includes(label)) : [
      ['Reports', summary.available ? summary.reports.length : 'Unavailable'],
      ['Open items', summary.open ?? 'Unavailable'],
      ['Source gaps', summary.gaps ?? 'Unavailable'],
    ];
    const labels = new Set(entries.map(([label]) => label));
    for (const [label, metric] of metrics) {
      if (!labels.has(label)) { metric.row.remove(); metrics.delete(label); }
    }
    for (const [label, value] of entries) {
      const presentation = metricPresentation(label, value);
      if (label === 'Open items') presentation.detail += '; published report items, not proof all issues are known';
      if (label === 'Source gaps') presentation.detail += '; reported source sections, not distinct connectors or service health';
      let metric = metrics.get(label);
      if (!metric) {
        const row = document.createElement('div');
        row.className = 'frost-cc-agent-metric';
        row.setAttribute('role', 'group');
        if (label === 'Latest report') row.className += ' frost-cc-agent-briefing';
        const name = document.createElement('span');
        name.className = 'frost-cc-agent-metric-label';
        name.textContent = presentation.label;
        const reading = document.createElement('strong');
        reading.className = 'frost-cc-agent-metric-value';
        const icon = presentation.tone ? statusDot(presentation.tone, presentation.detail) : metricIcon(presentation.icon);
        row.append(icon, name, reading);
        body.append(row);
        metric = { row, reading, icon, tone: presentation.tone };
        metrics.set(label, metric);
      }
      const previous = metric.reading.textContent;
      if (metric.tone !== presentation.tone) {
        const icon = presentation.tone ? statusDot(presentation.tone, presentation.detail) : metricIcon(presentation.icon);
        metric.icon.replaceWith(icon);
        metric.icon = icon;
        metric.tone = presentation.tone;
      } else if (presentation.tone) {
        metric.icon.setAttribute('aria-label', presentation.detail);
        metric.icon.title = presentation.detail;
      }
      metric.row.title = presentation.detail;
      metric.row.setAttribute('aria-label', presentation.detail);
      metric.row.dataset.state = presentation.state;
      metric.row.dataset.inline = String(presentation.inline);
      metric.reading.textContent = presentation.value;
      if (previous && previous !== presentation.value && presentation.state !== 'unavailable'
          && metric.reading.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        metric.reading.animate([{ opacity: 0.4, transform: 'translateY(2px)' },
          { opacity: 1, transform: 'translateY(0)' }], { duration: 450 });
      }
    }
    const focusedLink = problems.contains(document.activeElement)
      ? document.activeElement?.dataset.navigationKey : null;
    const focusedComponent = technical.contains(document.activeElement)
      ? document.activeElement?.dataset.componentId : null;
    const navigationButtons = [];
    const expandedFollowups = new Set();
    let focusedFollowup;
    for (const [id, entry] of card.followups) {
      if (entry.details.open) expandedFollowups.add(id);
      for (const control of ['summary', 'prompt', 'copy']) {
        if (entry[control] === document.activeElement) focusedFollowup = { id, control,
          value: entry.prompt.value, start: entry.prompt.selectionStart, end: entry.prompt.selectionEnd };
      }
    }
    card.followups.clear();
    problems.replaceChildren();
    const text = (tag, className, value) => {
      const element = document.createElement(tag);
      element.className = className;
      element.textContent = value;
      return element;
    };
    function navigation(parent, label, slug, view = 'executive') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'frost-cc-widget-link';
      button.textContent = label;
      button.dataset.navigationKey = `${slug || key}:${view}:${label}`;
      button.addEventListener('click', async () => {
        const result = await openAgentDestination(key === 'curator' ? 'kometa' : 'command',
          key === 'curator' ? null : key, { leave, boardSlug: slug, boardView: view });
        status.textContent = result.ok ? '' : result.error;
      });
      parent.append(button);
      navigationButtons.push(button);
      return button;
    }
    function actionNavigation(parent, item, board) {
      if (!item || typeof (item.action_label || item.label) !== 'string') return;
      const button = navigation(parent, item.action_label || item.label, board.slug, 'actions');
      button.title = `${item.label || item.action_label}. Review the existing action; no execution from the widget.`;
      if (item.capability === 'linkedin.scheduler.draft' && board.draft_transport_ready !== true) {
        button.disabled = true;
        button.title = board.draft_transport_unavailable_reason || 'ENVOY draft transport is unavailable.';
        button.textContent += ' (unavailable)';
      }
    }
    if (key === 'echo') {
      const receipt = echoReceiptView(current.echoReceipt);
      const sample = echoTaskSample(current.tasks);
      const observation = document.createElement('section');
      observation.className = 'frost-cc-agent-product';
      observation.append(text('h3', 'frost-cc-agent-product-title', 'Sampled native tasks'));
      observation.append(text('p', 'frost-cc-agent-note',
        'Latest visible task records, not ECHO executions or voice-quality results.'));
      observation.append(text('p', 'frost-cc-agent-note',
        'Qualifying browser voice observations are sent to GRID for review; no background tasks are dispatched. Native ECHO execution is unverified.'));
      if (sample === null) {
        observation.append(text('p', 'frost-cc-agent-note', 'Task sample unavailable.'));
      } else if (!sample.length) {
        observation.append(text('p', 'frost-cc-agent-note', 'No identifiable native tasks in the sample.'));
      } else {
        for (const task of sample) {
          observation.append(text('p', 'frost-cc-agent-note', `${task.id} / ${task.agent} / ${task.status}`));
        }
      }
      problems.append(observation);
      const section = document.createElement('section');
      section.className = 'frost-cc-agent-product';
      section.dataset.state = receipt.state;
      section.append(text('h3', 'frost-cc-agent-product-title', receipt.label));
      if (receipt.date) section.append(text('p', 'frost-cc-agent-report-date',
        `Read back ${window.SNFXTime.dateTime(receipt.date)}`));
      for (const board of receipt.boards) {
        const row = document.createElement('div');
        row.className = 'frost-cc-agent-report';
        row.dataset.state = receipt.state;
        row.append(text('strong', 'frost-cc-agent-product-title', board.slug),
          text('p', 'frost-cc-agent-note',
            `${board.sources.available}/${board.sources.total} sources; ${board.open_items} open items; ${board.gaps.length} gaps`));
        if (board.gaps.length) row.append(text('p', 'frost-cc-agent-note',
          board.gaps.map(gap => `${gap.id}: ${gap.state}`).join('; ')));
        const proof = document.createElement('details');
        proof.append(text('summary', '', 'Saved revision / SHA-256'),
          text('p', 'frost-cc-agent-note', `${board.revision} / ${board.content_hash}`),
          text('p', 'frost-cc-agent-note', `Source assessment ${board.as_of}; expires ${board.stale_after}`));
        row.append(proof);
        section.append(row);
      }
      section.append(text('p', 'frost-cc-agent-note', receipt.state === 'missing'
        ? 'No self-written saved-content receipt. A cron OK or board summary is not save verification.'
        : receipt.state === 'error' ? 'Receipt could not be read or validated. No successful save inferred.'
          : 'Verified stored content at the recorded time, not source truth, cron health or rendered delivery.'));
      problems.append(section);
    }
    if (key === 'hearth') {
      const button = navigation(problems, 'Open Home', 'openclaw-hearth-presentation-household-pulse');
      button.title = 'Open household readings and alerts in the Home site section.';
    }
    if (key === 'curator') {
      problems.append(text('p', 'frost-cc-agent-note', 'Library, requests and operations live in Media.'));
      navigation(problems, 'Open Media overview', null);
    } else if (!summary.available) {
      problems.append(text('p', 'frost-cc-agent-note', 'Board source unavailable. No issue or health state inferred.'));
    } else for (const product of summary.products) {
      const section = document.createElement('section');
      section.className = 'frost-cc-agent-product';
      section.append(text('h3', 'frost-cc-agent-product-title', product.title));
      if (!product.reports.length) {
        section.append(text('p', 'frost-cc-agent-note', 'Awaiting a canonical report; retained history is not counted.'));
        navigation(section, 'Open boards', null);
      }
      for (const report of product.reports) {
        const { board } = report;
        const preview = document.createElement('div');
        preview.className = 'frost-cc-agent-report';
        preview.dataset.state = report.state;
        const heading = document.createElement('div');
        heading.className = 'frost-cc-agent-report-heading';
        if (key !== 'nexus') heading.append(text('strong', '', report.domain));
        heading.append(text('span', 'frost-cc-agent-report-state',
          { unverified: 'Unverified', stale: 'Stale assessment', partial: 'Source gaps', current: 'Dated assessment' }[report.state]));
        preview.append(heading, text('p', 'frost-cc-agent-headline', report.headline));
        if (report.kpis.length) {
          const readings = document.createElement('dl');
          readings.className = 'frost-cc-agent-kpis';
          for (const kpi of report.kpis) {
            const reading = document.createElement('div');
            reading.title = `Reported observation: ${window.SNFXTime.dateTime(kpi.measured_at)}; not a new source read`;
            reading.append(text('dt', '', kpi.label), text('dd', '', `${kpi.value}${kpi.unit ? ' ' + kpi.unit : ''}`));
            readings.append(reading);
          }
          preview.append(readings);
        }
        if (Number.isFinite(Date.parse(report.asOf))) {
          const date = new Date(report.asOf);
          const time = text('time', 'frost-cc-agent-report-date', `Assessed ${window.SNFXTime.dateTime(date, {
            month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
          })}`);
          time.dateTime = date.toISOString();
          time.title = `Publisher assessment: ${window.SNFXTime.dateTime(date)}; fetching this widget does not refresh its evidence`;
          preview.append(time);
        }
        if (report.sources) {
          const coverage = document.createElement('div');
          coverage.className = 'frost-cc-agent-coverage';
          const meter = document.createElement('meter');
          meter.min = 0;
          meter.max = report.sources;
          meter.value = report.available;
          meter.setAttribute('aria-label', `${report.available} of ${report.sources} reported source sections available; not service health`);
          coverage.append(meter, text('span', '', `${report.available}/${report.sources} sources`));
          preview.append(coverage);
        } else preview.append(text('p', 'frost-cc-agent-note', 'Source coverage unverified'));
        const controls = board.actionControls || (Array.isArray(board.metadata?.action_items)
          ? board.metadata.action_items.map(item => ({ board, item, key: item.id })) : []);
        const shownActions = new Set();
        for (const item of report.attention) {
          const sourceBoard = board.sourceBoards?.includes(item.sourceBoard) ? item.sourceBoard : board;
          const id = `${sourceBoard.slug}:${item.id}`;
          const details = document.createElement('details');
          details.className = 'frost-cc-agent-followup';
          details.open = expandedFollowups.has(id);
          const summary = text('summary', '', `Follow up: ${item.title}`);
          summary.title = item.title;
          const context = document.createElement('div');
          context.className = 'frost-cc-agent-followup-body';
          const source = globalThis.SNFXExecutiveBoards.safeUrl(item.url);
          if (source) {
            const link = text('a', 'frost-cc-widget-link', 'Open source');
            link.href = source;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            context.append(link);
          }
          const bound = typeof item.action_id === 'string' && item.action_id
            ? controls.find(control => control.key === item.action_id) : null;
          if (bound) { shownActions.add(bound.key); actionNavigation(context, bound.item, bound.board); }
          const privateRuntime = sourceBoard.visibility === 'private'
            && sourceBoard.metadata?.action_runtime === 'openclaw' && sourceBoard.metadata?.trust_domain === 'private';
          const prompt = document.createElement('textarea');
          prompt.readOnly = true;
          prompt.rows = 4;
          prompt.value = globalThis.SNFXExecutiveBoards.followupPrompt(sourceBoard, item);
          prompt.setAttribute('aria-label', `Reviewed follow-up prompt for ${item.title}`);
          const copy = text('button', 'frost-cc-widget-link', 'Copy follow-up prompt');
          copy.type = 'button';
          const copyStatus = text('span', 'frost-cc-agent-note', '');
          copyStatus.setAttribute('role', 'status');
          copy.addEventListener('click', () => {
            if (!navigator.clipboard) {
              copyStatus.textContent = 'Clipboard unavailable. Select and copy the reviewed prompt.';
              return;
            }
            navigator.clipboard.writeText(prompt.value).then(() => {
              copyStatus.textContent = 'Prompt copied; not sent.';
            }, () => { copyStatus.textContent = 'Copy failed. Select and copy the reviewed prompt.'; });
          });
          context.append(prompt, copy);
          if (privateRuntime) {
            const review = text('a', 'frost-cc-widget-link', assistantText('Review in Frost'));
            review.href = `/frost?boardFollowup=${encodeURIComponent(sourceBoard.slug)}&boardItem=${encodeURIComponent(item.id)}`;
            review.title = 'Re-read the current private item and prepare a draft. You review and send it; existing approvals still apply.';
            context.append(review);
          }
          context.append(text('p', 'frost-cc-agent-note', privateRuntime ? 'Review before sending. Native action approvals still apply.'
              : 'Verify runtime ownership before sending this prompt.'), copyStatus);
          details.append(summary, context);
          card.followups.set(id, { details, summary, prompt, copy });
          preview.append(details);
        }
        const links = document.createElement('div');
        links.className = 'frost-cc-agent-report-links';
        navigation(links, report.open ? `Review ${report.open} open items` : 'Open report', board.slug);
        for (const control of controls.filter(control => !shownActions.has(control.key)).slice(0, 2)) {
          actionNavigation(links, control.item, control.board);
        }
        preview.append(links);
        section.append(preview);
      }
      problems.append(section);
    }
    navigationButtons.find(button => button.dataset.navigationKey === focusedLink)?.focus({ preventScroll: true });
    if (focusedFollowup) {
      const restored = card.followups.get(focusedFollowup.id)?.[focusedFollowup.control];
      restored?.focus({ preventScroll: true });
      if (focusedFollowup.control === 'prompt' && restored?.value === focusedFollowup.value
        && Number.isInteger(focusedFollowup.start)) {
        restored.setSelectionRange?.(focusedFollowup.start, focusedFollowup.end);
      }
    }
    const boardRows = new Set(['Runtime', 'Operations', 'Approval gate', 'Handoffs', 'Briefings',
      'Role guides', 'Available actions', 'Latest report', 'Report dated', 'Recent task', 'Sessions',
      'Work boards', 'Private boards', 'Work sources', 'Private sources', 'Board publication']);
    const details = key === 'curator' ? [] : rows.filter(([label]) => !boardRows.has(label));
    technical.hidden = !details.length;
    technicalBody.replaceChildren();
    for (const [label, value] of details) {
      const row = document.createElement('div');
      row.className = 'frost-cc-agent-source-row';
      row.append(text('span', '', label), text('strong', '', String(value)));
      technicalBody.append(row);
    }
    if (key === 'grid') {
      for (const problem of systemMapSummary(current.architecture)?.problems.slice(0, 4) || []) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'frost-cc-widget-link';
        button.dataset.componentId = problem.id;
        button.textContent = `${problem.label}: ${problem.state}`;
        button.addEventListener('click', async () => {
          const result = await openAgentDestination('architecture', problem.id, { leave });
          status.textContent = result.ok ? '' : result.error;
        });
        technicalBody.append(button);
        if (focusedComponent === problem.id) button.focus({ preventScroll: true });
      }
    }
    const sources = sourcesFor(key).filter(source => source !== 'boards' || !['curator', 'grid'].includes(key));
    const failed = sources.filter(source => errors[source]);
    const retained = sources.filter(source => current[source]?.snapshotStale);
    const states = [...metrics.values()].map(metric => metric.row.dataset.state);
    const partial = states.includes('partial');
    const hasReading = states.some(state => state !== 'unavailable');
    status.textContent = [
      failed.length ? failed.map(source => `${source}: ${errors[source]}`).join('; ') : '',
      retained.length ? `${retained.join(', ')} snapshot overdue; showing last read, refresh not confirmed.`
        : partial ? '* Partial reading' : '',
    ].filter(Boolean).join(' ');
    const updating = sources.some(source => pending.has(source));
    const hasData = !!current[key === 'curator' ? 'media' : key === 'grid' ? 'architecture' : 'boards'];
    const incomplete = failed.length || retained.length || partial || states.includes('unavailable')
      || key === 'echo' && echoReceiptView(current.echoReceipt).state !== 'current'
      || key !== 'curator' && (summary.missing || summary.reports.some(report => report.state !== 'current'));
    indicator.dataset.state = updating ? 'updating' : !hasData || !hasReading ? 'unavailable' : incomplete ? 'partial' : 'ready';
    const refreshLabel = { updating: 'Updating', partial: 'Partial', ready: 'Updated', unavailable: 'No data' }[indicator.dataset.state];
    indicator.replaceChildren(statusDot(indicator.dataset.state === 'unavailable' ? 'unknown' : incomplete ? 'issue' : 'neutral', refreshLabel + ' snapshot; not service health'),
      document.createTextNode(refreshLabel));
    indicator.title = 'Snapshot refresh status, not agent or service health';
    const checked = key === 'curator' ? current.media?.checkedAt : key === 'grid' ? current.architecture?.checkedAt : current.boards?.checkedAt;
    const validTime = checked && Number.isFinite(new Date(checked).getTime());
    footer.textContent = validTime
      ? window.SNFXTime.time(checked, { hour: '2-digit', minute: '2-digit' }) : '\u2014';
    footer.title = validTime ? `Source read: ${new Date(checked).toISOString()}; not report freshness` : 'No current snapshot';
  }

  function sourcesFor(key) {
    if (key === 'curator') return ['media'];
    if (key === 'echo') return ['boards', 'tasks', 'gateway', 'echoReceipt'];
    if (key === 'nexus') return ['boards', 'tasks'];
    if (key === 'grid') return ['architecture', 'topology', 'stack', 'gateway', 'boards'];
    if (key === 'aureus') return ['market', 'boards'];
    return ['boards', ...(['sentinel', 'hearth'].includes(key) ? ['home'] : [])];
  }

  function add(item) {
    if (!item.agentKey || cards.has(item.id)) return;
    const element = document.createElement('section');
    element.className = 'frost-cc-panel frost-cc-agent-card';
    const title = document.createElement('h2');
    title.className = 'frost-cc-title';
    const image = document.createElement('img');
    image.className = 'frost-cc-agent-portrait';
    image.alt = '';
    image.width = 32;
    image.height = 32;
    image.draggable = false;
    image.loading = 'lazy';
    const name = document.createElement('span');
    name.textContent = item.title;
    title.append(image, name);
    title.title = item.description;
    image.addEventListener('error', () => { image.hidden = true; });
    const indicator = document.createElement('span');
    indicator.className = 'frost-cc-agent-refresh';
    const body = document.createElement('div');
    body.className = 'frost-cc-agent-metrics';
    const problems = document.createElement('div');
    problems.className = 'frost-cc-agent-links';
    const footer = document.createElement('p');
    footer.className = 'frost-cc-data-checked';
    const foot = document.createElement('div');
    foot.className = 'frost-cc-agent-footer';
    const boardLink = document.createElement('button');
    boardLink.type = 'button';
    boardLink.className = 'frost-cc-agent-board';
    boardLink.textContent = '\u2197';
    boardLink.title = item.agentKey === 'curator' ? 'Open Media overview' : `Open ${item.title} boards`;
    boardLink.setAttribute('aria-label', boardLink.title);
    boardLink.addEventListener('click', async event => {
      event.stopPropagation();
      const result = await openAgentDestination(item.agentKey === 'curator' ? 'kometa' : 'command',
        item.agentKey === 'curator' ? null : item.agentKey, { leave });
      status.textContent = result.ok ? '' : result.error;
    });
    foot.append(indicator, footer, boardLink);
    const status = document.createElement('p');
    status.className = 'frost-cc-empty-state';
    status.setAttribute('role', 'status');
    const technical = document.createElement('details');
    technical.className = 'frost-cc-agent-technical';
    const technicalTitle = document.createElement('summary');
    technicalTitle.textContent = 'Live source details';
    const technicalBody = document.createElement('div');
    technical.append(technicalTitle, technicalBody);
    element.append(title, body, problems, foot);
    element.append(status, technical);
    const card = { key: item.agentKey, element, body, footer, status, problems, indicator,
      image, defaultImage: agentImage(item.imageUrl), metrics: new Map(), followups: new Map(), technical, technicalBody };
    cards.set(item.id, card);
    register(element, item.id, item.defaultRail);
    render(card);
  }

  async function read(source, isCurrent = () => true) {
    if (pending.has(source)) return;
    const token = generation;
    const controller = new AbortController();
    pending.set(source, controller);
    for (const card of cards.values()) render(card);
    const timeout = setTimeout(() => controller.abort(), 20000);
    let retainStored = true;
    try {
      const response = await fetchImpl(SOURCES[source], { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
      if ([401, 403].includes(response.status)) retainStored = false;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      retainStored = false;
      const value = await response.json();
      const valid = source === 'echoReceipt' ? echoReceiptView(value).state !== 'error'
        : source === 'boards' ? boardRecords(value?.boards)
        : source === 'tasks' ? records(value?.tasks, 'agent_id')
          : source === 'agents' ? Array.isArray(value?.agents)
            && value.agents.every(agent => agent && typeof (agent.id || agent.key) === 'string')
          : source === 'architecture' ? systemMapSummary(value) !== null
            : source === 'topology' ? records(value?.system?.nodes, 'id')
              : source === 'stack' ? value && typeof value.infrastructure === 'object' && value.infrastructure !== null
            : source === 'gateway' ? value && typeof value.openclaw?.reachable === 'boolean'
              : source === 'home' ? typeof value?.connected === 'boolean' && (!value.connected || Array.isArray(value.badges))
                : source === 'market' ? Array.isArray(value?.quotes)
              : value && typeof value.plex === 'object' && value.plex !== null;
      if (!valid) throw new Error('Invalid snapshot');
      if (token !== generation || !isCurrent()) return;
      data[source] = source === 'boards' ? { ...value, checkedAt: new Date().toISOString() } : value;
      received[source] = Date.now();
      delete errors[source];
    } catch (error) {
      if (token !== generation || !isCurrent()) return;
      if (!retainStored || !['boards', 'echoReceipt'].includes(source)) delete data[source];
      errors[source] = error.name === 'AbortError' ? 'Read timed out after 20 seconds' : error.message;
    } finally {
      clearTimeout(timeout);
      if (pending.get(source) === controller) pending.delete(source);
      if (token === generation && isCurrent()) for (const card of cards.values()) render(card);
    }
  }

  function refresh() {
    if (!active) return Promise.resolve();
    if (navigator.onLine === false) {
      generation += 1;
      for (const controller of pending.values()) controller.abort();
      pending.clear();
      for (const source of Object.keys(data)) delete data[source];
      for (const source of Object.keys(SOURCES)) errors[source] = 'Offline';
      for (const card of cards.values()) render(card);
      return Promise.resolve();
    }
    if (document.hidden) return Promise.resolve();
    for (const card of cards.values()) render(card);
    const sources = new Set();
    for (const card of cards.values()) {
      if (visible(card.element)) sourcesFor(card.key).forEach(source => sources.add(source));
    }
    return Promise.all([...sources].map(source => read(source)));
  }

  function stop() {
    active = false;
    generation += 1;
    clearInterval(timer);
    timer = null;
    for (const controller of pending.values()) controller.abort();
    pending.clear();
    for (const key of Object.keys(data)) delete data[key];
    for (const key of Object.keys(received)) delete received[key];
    for (const key of Object.keys(errors)) delete errors[key];
    for (const card of cards.values()) render(card);
  }
  return {
    add, refresh, stop,
    async refreshWidget(id, isCurrent = () => true) {
      const card = cards.get(id);
      if (!card || !active || !isCurrent() || document.hidden || !visible(card.element) || navigator.onLine === false) {
        throw new Error('Widget source refresh is unavailable');
      }
      const sources = sourcesFor(card.key);
      if (sources.some(source => pending.has(source))) throw new Error('Widget sources are already refreshing');
      const token = generation;
      await Promise.all(sources.map(source => read(source, isCurrent)));
      if (!active || token !== generation || !isCurrent()) throw new Error('Widget source refresh was retired');
      const failed = sources.filter(source => errors[source]);
      if (failed.length) throw new Error(`${failed.join(', ')} unavailable`);
      return { status: 'rendered', mode: 'source-refresh' };
    },
    start() { if (active) return; active = true; refresh(); timer = setInterval(refresh, 45000); },
    setGithub(value) { if (active) { data.github = value; received.github = Date.now(); for (const card of cards.values()) render(card); } },
  };
}
