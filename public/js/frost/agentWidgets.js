const SOURCES = {
  boards: '/api/frost/boards',
  tasks: '/api/frost/tasks?limit=100',
  media: '/api/curator/overview',
  architecture: '/api/architecture/status',
  home: '/api/frost/widgets/home-assistant',
};
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const count = (value, label) => number(value) === null ? 'Unavailable' : `${value} ${label}`;
const records = (value, key) => Array.isArray(value)
  && value.every(item => item && typeof item[key] === 'string' && item[key].length > 0);

export function systemMapSummary(snapshot, now = Date.now()) {
  if (!records(snapshot?.system?.nodes, 'id') || !snapshot.system.nodes.length) return null;
  const counts = { healthy: 0, live: 0, degraded: 0, offline: 0, unknown: 0 };
  const problems = [];
  const fresh = typeof snapshot.checkedAt === 'number' && now - snapshot.checkedAt >= 0
    && now - snapshot.checkedAt < (number(snapshot.ttlMs) || 60000) && !snapshot.stale;
  const nodes = snapshot.system.nodes;
  for (const node of nodes) {
    const probe = node.probe && snapshot.probes?.[node.probe];
    const evidence = probe || snapshot.nodes?.[node.binding];
    let bucket = 'unknown';
    if (fresh && evidence?.state === 'down') bucket = 'offline';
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
  if (key === 'curator') {
    const media = data.media || {};
    return [
      ['Plex', mediaReading(media.plex, `${count(media.plex?.movies, 'movies')} / ${count(media.plex?.series, 'series')}`)],
      ['Radarr', mediaReading(media.radarr, `${count(media.radarr?.inventory?.total, 'movies')} / ${count(media.radarr?.queue, 'queued')}`)],
      ['Sonarr', mediaReading(media.sonarr, `${count(media.sonarr?.inventory?.total, 'series')} / ${count(media.sonarr?.queue, 'queued')}`)],
      ['SABnzbd', badge(data.home, 'sensor.sabnzbd_speed')],
      ['Seerr', mediaReading(media.seerr, count(media.seerr?.requestCount, 'recent requests'))],
    ];
  }
  if (key === 'grid') {
    const map = systemMapSummary(data.architecture);
    return map ? [
      ['System map', count(map.total, 'components')],
      ['Healthy (probed)', map.counts.healthy], ['Live evidence only', map.counts.live],
      ['Degraded', map.counts.degraded], ['Offline', map.counts.offline],
      [map.fresh ? 'Unknown / unmeasured' : 'Stale / unmeasured', map.counts.unknown],
    ] : [['System map', 'Unavailable']];
  }
  const boards = records(data.boards?.boards, 'agent_key')
    ? data.boards.boards.filter(board => board.agent_key === key) : null;
  const latest = boards?.slice().sort((a, b) =>
    (Date.parse(b.published_at || b.updated_at) || 0) - (Date.parse(a.published_at || a.updated_at) || 0))[0];
  const tasks = records(data.tasks?.tasks, 'agent_id')
    ? data.tasks.tasks.filter(task => task.agent_id === key) : null;
  const rows = [];
  if (key === 'sentinel-life') {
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
  rows.push(['Briefings', boards ? boards.length : 'Unavailable']);
  rows.push(['Latest report', latest
    ? String(latest.synopsis?.headline || latest.title || 'Untitled').slice(0, 140)
    : boards ? 'None published' : 'Unavailable']);
  if (latest) rows.push(['Report dated', latest.published_at || latest.updated_at || 'Unknown']);
  rows.push(['Recent task', tasks ? tasks.length ? tasks[0].status || 'Unavailable' : 'None in latest 100 tasks' : 'Unavailable']);
  return rows;
}

export function sectionDestination(template, doc = document) {
  const section = doc.querySelector(`.custom-body--${template}`)?.closest('section[id]');
  return section ? { section, href: `/#${encodeURIComponent(section.id)}` } : null;
}

export async function openAgentDestination(template, component, { doc = document, win = window, leave = () => {} } = {}) {
  const destination = sectionDestination(template, doc);
  if (!destination) return { ok: false, error: 'Section is not available.' };
  if (template === 'command' && component && typeof win.openFrostAgentBoard === 'function') {
    const result = await win.openFrostAgentBoard(component);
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
    : 'Architecture opened; component focus is unavailable.';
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
  let generation = 0;
  let active = false;
  let timer = null;

  function render(card) {
    const { key, body, footer, status, problems } = card;
    body.replaceChildren();
    for (const [label, value] of agentRows(key, data)) {
      const row = document.createElement('div');
      row.className = 'frost-cc-summary-row';
      const name = document.createElement('span');
      name.className = 'frost-cc-summary-label';
      name.textContent = label;
      const reading = document.createElement('span');
      reading.className = 'frost-cc-summary-value';
      reading.textContent = String(value);
      row.append(name, reading);
      body.append(row);
    }
    const focusedComponent = problems.contains(document.activeElement)
      ? document.activeElement?.dataset.componentId : null;
    problems.replaceChildren();
    if (key === 'grid') {
      for (const problem of systemMapSummary(data.architecture)?.problems.slice(0, 4) || []) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'frost-cc-widget-link';
        button.dataset.componentId = problem.id;
        button.textContent = `${problem.label}: ${problem.state}`;
        button.addEventListener('click', async () => {
          const result = await openAgentDestination('architecture', problem.id, { leave });
          status.textContent = result.ok ? '' : result.error;
        });
        problems.append(button);
        if (focusedComponent === problem.id) button.focus({ preventScroll: true });
      }
    }
    const failed = sourcesFor(key).filter(source => errors[source]);
    status.textContent = failed.length ? `Unavailable: ${failed.join(', ')}. Retrying automatically.` : '';
    const checked = key === 'curator' ? data.media?.checkedAt : key === 'grid' ? data.architecture?.checkedAt : data.boards?.checkedAt;
    footer.textContent = checked && Number.isFinite(new Date(checked).getTime())
      ? `Snapshot ${new Date(checked).toLocaleTimeString()}` : 'No current snapshot';
  }

  function sourcesFor(key) {
    if (key === 'curator') return ['media', 'home'];
    if (key === 'grid') return ['architecture'];
    return ['boards', 'tasks', ...(['sentinel-life', 'hearth'].includes(key) ? ['home'] : [])];
  }

  function add(item) {
    if (!item.agentKey || cards.has(item.id)) return;
    const element = document.createElement('section');
    element.className = 'frost-cc-panel frost-cc-agent-card';
    const title = document.createElement('h2');
    title.className = 'frost-cc-title';
    title.textContent = item.title;
    const description = document.createElement('p');
    description.className = 'frost-cc-agent-description';
    description.textContent = item.description;
    const body = document.createElement('div');
    body.className = 'frost-cc-summary';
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
    boardLink.title = `Open ${item.title} agent board`;
    boardLink.setAttribute('aria-label', boardLink.title);
    boardLink.addEventListener('click', async event => {
      event.stopPropagation();
      const result = await openAgentDestination('command', item.agentKey, { leave });
      status.textContent = result.ok ? '' : result.error;
    });
    foot.append(footer, boardLink);
    const status = document.createElement('p');
    status.className = 'frost-cc-empty-state';
    status.setAttribute('role', 'status');
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'frost-cc-widget-link';
    const template = item.agentKey === 'grid' ? 'architecture' : item.agentKey === 'curator' ? 'kometa' : 'command';
    link.textContent = `Open ${template === 'architecture' ? 'architecture' : template === 'kometa' ? 'Curator' : 'agent boards'}`;
    link.addEventListener('click', async () => {
      const result = await openAgentDestination(template, null, { leave });
      status.textContent = result.ok ? '' : result.error;
    });
    element.append(title, description, body, problems, foot);
    if (template !== 'command') element.append(link);
    element.append(status);
    const card = { key: item.agentKey, element, body, footer, status, problems };
    cards.set(item.id, card);
    register(element, item.id, item.defaultRail);
    render(card);
  }

  async function read(source) {
    if (pending.has(source)) return;
    const token = generation;
    const controller = new AbortController();
    pending.set(source, controller);
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetchImpl(SOURCES[source], { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const value = await response.json();
      const valid = source === 'boards' ? records(value?.boards, 'agent_key')
        : source === 'tasks' ? records(value?.tasks, 'agent_id')
          : source === 'architecture' ? systemMapSummary(value) !== null
            : source === 'home' ? typeof value?.connected === 'boolean' && (!value.connected || Array.isArray(value.badges))
              : value && typeof value.plex === 'object' && value.plex !== null;
      if (!valid) throw new Error('Invalid snapshot');
      if (token !== generation) return;
      data[source] = source === 'boards' ? { ...value, checkedAt: new Date().toISOString() } : value;
      delete errors[source];
    } catch (error) {
      if (token !== generation) return;
      delete data[source];
      errors[source] = error.message;
    } finally {
      clearTimeout(timeout);
      if (pending.get(source) === controller) pending.delete(source);
      if (token === generation) for (const card of cards.values()) render(card);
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
    const sources = new Set();
    for (const card of cards.values()) {
      if (visible(card.element)) sourcesFor(card.key).forEach(source => sources.add(source));
    }
    return Promise.all([...sources].map(read));
  }

  function stop() {
    active = false;
    generation += 1;
    clearInterval(timer);
    timer = null;
    for (const controller of pending.values()) controller.abort();
    pending.clear();
    for (const key of Object.keys(data)) delete data[key];
    for (const key of Object.keys(errors)) delete errors[key];
    for (const card of cards.values()) render(card);
  }
  return {
    add, refresh, stop,
    start() { if (active) return; active = true; refresh(); timer = setInterval(refresh, 45000); },
    setGithub(value) { if (active) { data.github = value; for (const card of cards.values()) render(card); } },
  };
}
