const SVG_NS = 'http://www.w3.org/2000/svg';

function relativeTime(value) {
  const seconds = (Date.parse(value) - Date.now()) / 1000;
  if (!Number.isFinite(seconds)) return 'Unavailable';
  const [unit, divisor] = Math.abs(seconds) < 60 ? ['second', 1]
    : Math.abs(seconds) < 3600 ? ['minute', 60]
      : Math.abs(seconds) < 86400 ? ['hour', 3600] : ['day', 86400];
  return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(Math.round(seconds / divisor), unit);
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function createHomeAssistantWidget(options = {}) {
  const element = document.createElement('section');
  element.className = 'frost-cc-panel frost-cc-home-assistant';
  const header = document.createElement('div');
  header.className = 'frost-cc-ha-header';
  const title = document.createElement('h2');
  title.className = 'frost-cc-title';
  title.textContent = 'Home';
  const status = document.createElement('span');
  status.className = 'frost-cc-ha-status';
  status.setAttribute('role', 'status');
  header.append(title);
  const greeting = document.createElement('p');
  greeting.className = 'frost-cc-ha-greeting';
  const badges = document.createElement('div');
  badges.className = 'frost-cc-ha-badges';
  badges.setAttribute('aria-label', 'Home Assistant dashboard badges');
  const summary = document.createElement('p');
  summary.className = 'frost-cc-ha-sentence';
  const footer = document.createElement('div');
  footer.className = 'frost-cc-ha-footer';
  const updated = document.createElement('time');
  updated.className = 'frost-cc-data-checked';
  const link = document.createElement('a');
  link.className = 'frost-cc-widget-link';
  link.textContent = 'Open Home Assistant';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.hidden = true;
  footer.append(status, updated, link);
  element.append(header, greeting, badges, summary, footer);
  const badgeNodes = new Map();
  let active = false;
  let generation = 0;
  let timer = null;
  let controller = null;
  let lastSnapshot = {};
  let presentation = { sections: [], density: 'comfortable', layout: 'auto', appearance: 'default', unavailable: 'show' };
  const badgeDefinitions = new Map();
  const detailWidget = item => item.widgetId || ({
    light: 'lights', energy: 'energy', security: 'system-security', vehicle: 'audi',
    camera: 'unifi-cameras',
  })[item.kind?.split('.')[0] || item.id?.split('.')[0]];

  function render(home) {
    lastSnapshot = home || {};
    const live = home && home.connected === true;
    status.textContent = live ? 'Auto-refresh' : 'Unavailable';
    status.dataset.state = live ? 'live' : 'unavailable';
    greeting.textContent = live ? window.FrostPersona.greeting(Math.floor(Date.now() / 60000)) : '';
    greeting.hidden = !greeting.textContent;
    summary.textContent = home.summary || 'Home Assistant data is unavailable.';
    const time = live ? Date.parse(home.checkedAt) : NaN;
    const stale = home.stale === true || home.status === 'Stale' || Number.isFinite(time) && Date.now() - time > 120000;
    if (stale) { status.textContent = 'Stale reading'; status.dataset.state = 'unavailable'; }
    updated.textContent = Number.isFinite(time)
      ? `Updated ${window.SNFXTime.time(time, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
      : 'No current reading';
    if (Number.isFinite(time)) updated.dateTime = new Date(time).toISOString();
    else updated.removeAttribute('datetime');
    const homeUrl = safeUrl(home.url);
    link.hidden = !homeUrl;
    if (homeUrl) link.href = homeUrl;
    else link.removeAttribute('href');
    const rawItems = live && Array.isArray(home.badges) ? home.badges : [];
    for (const item of rawItems) badgeDefinitions.set(item.id, { id: item.id, label: item.name || item.accessibleName || 'Household' });
    const preferences = new Map((presentation.sections || []).map((item, index) => [item.id, { ...item, order: index }]));
    const items = rawItems.filter(item => preferences.get(item.id)?.visible !== false
      && (presentation.unavailable !== 'hide' || !item.unavailable))
      .sort((a, b) => (preferences.get(a.id)?.order ?? 1000) - (preferences.get(b.id)?.order ?? 1000));
    const visible = new Set(items.map(item => item.id));
    for (const [id, node] of badgeNodes) {
      if (!visible.has(id)) { node.remove(); badgeNodes.delete(id); }
    }
    items.forEach((item, index) => {
      let node = badgeNodes.get(item.id);
      if (!node) {
        node = document.createElement('a');
        node.className = 'frost-cc-ha-badge';
        node.target = '_blank';
        node.rel = 'noopener noreferrer';
        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        svg.appendChild(document.createElementNS(SVG_NS, 'path'));
        const text = document.createElement('span');
        text.className = 'frost-cc-ha-badge-text';
        const name = document.createElement('span');
        name.className = 'frost-cc-ha-badge-name';
        const value = document.createElement('span');
        value.className = 'frost-cc-ha-badge-value';
        text.append(name, value);
        node.append(svg, text);
        node.addEventListener('click', event => {
          if (!node.dataset.detailWidget || !options.onNavigate || event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault();
          options.onNavigate(node.dataset.detailWidget);
        });
        badgeNodes.set(item.id, node);
      }
      node.dataset.entity = item.id;
      node.dataset.detailWidget = detailWidget(item) || '';
      node.dataset.color = item.color || 'primary';
      node.classList.toggle('is-unavailable', Boolean(item.unavailable));
      const href = safeUrl(item.href);
      if (node.dataset.detailWidget && options.onNavigate) {
        node.href = '#';
        node.removeAttribute('target');
        node.removeAttribute('aria-disabled');
      } else if (href) { node.href = href; node.target = '_blank'; node.removeAttribute('aria-disabled'); }
      else { node.removeAttribute('href'); node.setAttribute('aria-disabled', 'true'); }
      node.querySelector('path').setAttribute('d', String(item.icon || '').slice(0, 10000));
      const name = node.querySelector('.frost-cc-ha-badge-name');
      name.textContent = preferences.get(item.id)?.label || item.name || '';
      name.hidden = !name.textContent;
      const values = Array.isArray(item.values) ? item.values : [];
      const text = values.map(value => value.time ? relativeTime(value.time) : String(value.text || '')).join(' · ');
      node.querySelector('.frost-cc-ha-badge-value').textContent = text;
      node.setAttribute('aria-label', `${item.accessibleName || item.id}${text ? ': ' + text : ''}${item.reason ? '. ' + item.reason : ''}`);
      node.title = node.getAttribute('aria-label');
      if (badges.children[index] !== node) badges.insertBefore(node, badges.children[index] || null);
    });
  }

  function unavailable(message) {
    const home = { connected: false, url: lastSnapshot.url, summary: message };
    render(home);
    widget.onSnapshot(home);
  }

  const widget = {
    element,
    onSnapshot() {},
    start() {
      if (active || document.hidden) return;
      active = true;
      const current = ++generation;
      unavailable('Refreshing Home Assistant through the MCP hub.');
      async function refresh() {
        const request = new AbortController();
        controller = request;
        const deadline = setTimeout(() => request.abort(), 25000);
        let refreshDelay = 10000;
        try {
          const response = await fetch('/api/frost/widgets/home-assistant', { cache: 'no-store', signal: request.signal });
          if (!response.ok) throw new Error('Home Assistant refresh failed');
          const home = await response.json();
          if (!home || typeof home !== 'object' || typeof home.connected !== 'boolean') throw new Error('Invalid reading');
          if (!active || current !== generation) return;
          render(home);
          widget.onSnapshot(home);
          refreshDelay = 30000;
        } catch (error) {
          if (active && current === generation) unavailable('Home Assistant refresh failed. Retrying.');
        } finally {
          clearTimeout(deadline);
          if (active && current === generation) {
            controller = null;
            timer = setTimeout(refresh, refreshDelay);
          }
        }
      }
      refresh();
    },
    stop() {
      active = false;
      generation++;
      if (controller) controller.abort();
      controller = null;
      clearTimeout(timer);
      timer = null;
      unavailable('Home Assistant updates are paused.');
    },
    render,
    clear() {
      this.stop();
      badgeDefinitions.clear();
      lastSnapshot = {};
      render({ connected: false });
    },
    sections() { return [...badgeDefinitions.values()]; },
    getSnapshot() { return lastSnapshot; },
    preview(target, config) {
      const sample = createHomeAssistantWidget();
      sample.configure(config);
      sample.render(lastSnapshot);
      target.append(sample.element);
    },
    configure(value = {}) {
      presentation = value;
      element.dataset.density = value.density || 'comfortable';
      element.dataset.layout = value.layout || 'auto';
      element.dataset.appearance = value.appearance || 'default';
      render(lastSnapshot);
    },
  };
  render({ connected: false });
  return widget;
}
