// ============================================
// Architecture — self-rendering section (IIFE, same shape as tubeqr.js)
// ============================================
//
// WHAT IS DELIBERATELY NOT IN THIS FILE: addresses.
//
// There is no private address here, no internal port, and no probe. The browser
// never talks to the LAN — it asks snfx.nl for /api/architecture/topology and
// /api/architecture/status, both requireAuth, and renders what comes back. A
// direct browser->LAN fetch would fail CSP connect-src
// (tests/csp-external-origins.js), break as mixed content over HTTPS, and
// publish the internal estate to anyone who opened devtools. This file lives
// under public/, so tests/public-surface-static.js reads it on every run and
// fails the build if an address is ever pasted in — including into a comment
// like this one, which is why this paragraph describes the rule in words
// instead of quoting an example of what it forbids.
//
// THE OTHER RULE: this file decides nothing about health.
//
// live / down / unknown / stale / implemented / standby is computed server-side,
// which is the copy the tests exercise. A second opinion implemented here would
// eventually disagree with the tested one, and the untested copy is the one
// people would be looking at. So the renderer only maps a state it was handed
// onto a class name. If the server sends no state for a node, the dot renders
// `unknown` — never green, never absent, never assumed.

(function () {
  const TOPOLOGY_URL = '/api/architecture/topology';
  const STATUS_URL = '/api/architecture/status';
  const REFRESH_URL = '/api/architecture/status/refresh';
  const POLL_MS = 60 * 60 * 1000;

  const STATE_CLASS = {
    live: 'is-live',
    down: 'is-down',
    unknown: 'is-unknown',
    stale: 'is-stale',
    implemented: 'is-implemented',
    standby: 'is-standby',
    disabled: 'is-disabled',
  };

  // Plain-English readings of the server's machine reasons. An unrecognised
  // reason falls through to the raw string rather than being dropped: a reason
  // nobody has written prose for is still more informative than silence.
  const REASON_TEXT = {
    'served-this-response': 'This page was served by it.',
    'logs-in-window': 'Emitted logs inside the liveness window.',
    'quiet-in-window': 'No logs inside the window. Quiet is not dead, so no claim is made.',
    'log-plane-unreachable': 'Loki did not answer, so container liveness could not be read.',
    'upstream-ready': 'mcp-hub reports this upstream ready.',
    'hub-unreachable': 'mcp-hub has no opinion to report.',
    'not-in-registry': 'mcp-hub answered but does not list this upstream.',
    'not-configured': 'No endpoint configured.',
    'not-checked': 'No probe sweep has completed yet.',
    'no-hub-identified': 'The configured MCP servers answered, but none identified itself as the hub.',
    'no-hub-reachable': 'No configured MCP server answered, and none was ever confirmed to be the hub.',
    'no-verified-health-path': 'No health path was ever verified, so nothing is probed.',
    'outside-measured-network': 'Outside the network this container can measure.',
    'probe-would-cost-money': 'A metered API. Not probed on page load.',
    'configuration-fact': 'Describes configuration, which has no uptime.',
    'implemented-path': 'Implemented and covered as an architecture fact, not a health probe.',
    'transport-not-verified': 'The runtime is represented, but no supported transport has been verified.',
    'stale-reading': 'The last positive reading is older than the status TTL.',
    'not-a-service': 'Not a running service.',
    'not-reachable-from-container': 'Never shown to be reachable from this container.',
    editorial: 'An argument, not a component.',
    timeout: 'The probe passed its deadline with no answer.',
    unreachable: 'The connection failed.',
  };

  let state = initialState();
  let pollTimer = null;

  function initialState() {
    return {
      loaded: false, topology: null, status: null, tab: null, busy: false,
      routing: { mode: '3d', motion: true, angle: 0, selected: null },
    };
  }

  function hosts() {
    return document.querySelectorAll('.custom-body--architecture');
  }

  async function getJSON(url) {
    const r = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  // Same reasoning as tubeqr.js: prefer app.js's live token, fall back to our
  // own fetch, never cache it. A stale token after a re-login fails the POST.
  async function postHeaders() {
    let token = window.snfxCsrfToken ? window.snfxCsrfToken() : '';
    if (!token) {
      try {
        const r = await fetch('/api/csrf', { cache: 'no-store', credentials: 'same-origin' });
        token = (await r.json()).token || '';
      } catch (_) { token = ''; }
    }
    return { 'Content-Type': 'application/json', 'X-CSRF-Token': token };
  }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function ago(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return null;
    const mins = Math.floor(ms / 60000);
    if (mins < 1) return 'less than a minute ago';
    if (mins === 1) return '1 minute ago';
    if (mins < 60) return mins + ' minutes ago';
    const hrs = Math.floor(mins / 60);
    if (hrs === 1) return '1 hour ago';
    if (hrs < 24) return hrs + ' hours ago';
    const days = Math.floor(hrs / 24);
    return days === 1 ? '1 day ago' : days + ' days ago';
  }

  function windowLabel(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return '';
    const mins = Math.round(ms / 60000);
    if (mins < 60) return mins + '-minute';
    const hrs = Math.round(mins / 60);
    return hrs === 1 ? '1-hour' : hrs + '-hour';
  }

  // ---- live figures ---------------------------------------------------------
  //
  // A missing live reading renders as an explicit dash and "not measured".
  // Static historical values are never substituted for current evidence.
  // A ring encodes a PROPORTION, so it may only be drawn where a real
  // denominator exists. `upstreamsReady / upstreamsTotal` is one. `toolsExposed`
  // is not — there is no total, so any fill percentage would be invented, and
  // an invented percentage is exactly the class of thing this page refuses to
  // draw. Bare counts get colour and weight instead.
  //
  // Deliberately absent: a sparkline. The admin dashboard draws one from
  // generateSparkData(), which is Math.random() around the current value with
  // only the final point real. That is decoration there and would be a
  // fabricated trend here. No genuine time series exists for these figures, so
  // nothing is drawn — not a flat line either, because a flat line is itself a
  // claim that the value has not moved.
  function ring(ready, total) {
    if (typeof ready !== 'number' || typeof total !== 'number') return '';
    if (!isFinite(ready) || !isFinite(total) || total <= 0) return '';
    const pct = Math.max(0, Math.min(100, (ready / total) * 100));
    return '<div class="arch-fig-ring" style="--arch-pct:' + pct.toFixed(1) + '"'
      + ' role="img" aria-label="' + esc(ready + ' of ' + total + ' ready') + '"></div>';
  }

  function figure(label, live, note, proportion) {
    const has = live !== null && live !== undefined && live !== '';
    // The ring is a live reading too: without one there is no proportion to
    // draw, and the card falls back to the plain layout rather than showing an
    // empty or full circle.
    const r = has && proportion ? ring(proportion.ready, proportion.total) : '';
    const cls = 'arch-fig'
      + (has ? ' is-measured' : ' is-missing')
      + (r ? ' has-ring' : '');
    return '<div class="' + cls + '">'
      + r
      + '<div class="arch-fig-main">'
      + '<div class="arch-fig-k">' + esc(label) + '</div>'
      + '<div class="arch-fig-v">' + (has ? esc(live) : '—') + '</div>'
      + (has ? '' : '<div class="arch-fig-c"><span class="arch-fig-nores">not measured</span></div>')
      + (note ? '<div class="arch-fig-n">' + esc(note) + '</div>' : '')
      + '</div>'
      + '</div>';
  }

  function paintFigures(host) {
    const el = host.querySelector('.arch-figures');
    if (!el) return;
    const t = state.topology;
    if (!t) { el.innerHTML = ''; return; }
    const s = state.status;
    const live = (s && s.live) || {};
    const runtime = t.runtime || {};

    const upLive = (live.upstreamsReady === null || live.upstreamsReady === undefined)
      ? null : live.upstreamsReady + '/' + live.upstreamsTotal;
    const lokiWin = s && s.loki ? windowLabel(s.loki.windowMs) : '';

    el.innerHTML = ''
      + figure('SNFX version', runtime.appVersion)
      + figure('Node runtime', runtime.nodeVersion)
      + figure('Tools exposed', live.toolsExposed)
      + figure('MCP upstreams ready', upLive,
        '', { ready: live.upstreamsReady, total: live.upstreamsTotal })
      + figure('Registry version', live.registryVersion)
      + figure('Containers logging', live.containers,
        lokiWin ? 'Observed in the current ' + lokiWin + ' log window. Quiet is not down.' : '');
  }

  function pill(text, cls) {
    return '<span class="arch-pill' + (cls ? ' ' + cls : '') + '">' + esc(text) + '</span>';
  }

  function paintLists(host) {
    const el = host.querySelector('.arch-lists');
    if (!el) return;
    const t = state.topology;
    if (!t) { el.innerHTML = ''; return; }
    const live = (state.status && state.status.live) || {};
    let html = '';

    html += '<div class="arch-list"><div class="arch-list-k">XTTS speakers loaded</div>'
      + (Array.isArray(live.speakers)
        ? '<div class="arch-list-v">' + live.speakers.map(v =>
          pill(v, /^frost/.test(v) ? 'is-key' : '')).join('') + '</div>'
        : '<div class="arch-list-v is-missing">— not measured</div>')
      + '</div>';

    html += '<div class="arch-list"><div class="arch-list-k">Ollama models loaded</div>'
      + (Array.isArray(live.models)
        ? '<div class="arch-list-v">' + live.models.map(m => pill(m.name)).join('') + '</div>'
        : '<div class="arch-list-v is-missing">— not measured</div>')
      + '</div>';

    if (Array.isArray(live.upstreams) && live.upstreams.length) {
      html += '<div class="arch-list"><div class="arch-list-k">MCP upstreams, as the hub sees them</div>'
        + '<div class="arch-list-v">' + live.upstreams.map(u =>
          '<span class="arch-pill ' + (u.state === 'ready' ? 'is-live' : 'is-down') + '">'
          + esc(u.name) + '<em>' + esc(u.tools) + '</em></span>').join('')
        + '</div></div>';
    }

    el.innerHTML = html;
  }

  // ---- the dots -------------------------------------------------------------
  function paintDots(host) {
    const nodes = (state.status && state.status.nodes) || {};
    const notes = (state.topology && state.topology.notes) || {};
    host.querySelectorAll('[data-arch-node]').forEach(dot => {
      const id = dot.getAttribute('data-arch-node');
      const n = nodes[id];
      // No entry for this id means the server did not resolve it. That is an
      // unknown, not a pass. The only way to render live is to be told live.
      const st = (n && STATE_CLASS[n.state]) ? n.state : 'unknown';
      dot.classList.remove(
        'is-live', 'is-down', 'is-unknown', 'is-stale',
        'is-implemented', 'is-standby', 'is-disabled', 'is-weak'
      );
      dot.classList.add(STATE_CLASS[st]);
      if (n && n.weak) dot.classList.add('is-weak');

      const bits = [st.toUpperCase()];
      if (n && n.reason) bits.push(REASON_TEXT[n.reason] || n.reason);
      if (n && n.weak) bits.push('Weak signal: a 200 here is not proof of health.');
      if (notes[id]) bits.push(notes[id]);
      if (dot.hasAttribute('data-arch-caveat')) bits.push('Known caveat — see the text.');
      const label = bits.join(' — ');
      dot.setAttribute('title', label);
      dot.setAttribute('aria-label', label);
      dot.setAttribute('role', 'img');
    });
  }

  function paintMeta(host) {
    const el = host.querySelector('.arch-meta-text');
    if (!el) return;
    const s = state.status;
    if (!s) {
      el.innerHTML = '<span class="arch-age is-stale">Status not loaded.</span>';
      return;
    }
    // checkedAt null means no sweep has EVER completed. "checked 0 minutes ago"
    // would put a fresh-looking label on no data at all.
    if (!s.checkedAt) {
      el.innerHTML = '<span class="arch-age is-stale">Never checked.</span> '
        + 'Nothing below has been measured yet.';
      return;
    }
    el.innerHTML = '<span class="arch-age' + (s.stale ? ' is-stale' : '') + '">Checked '
      + esc(ago(s.ageMs)) + (s.stale ? ' — stale' : '') + '.</span>'
      + (s.loki && s.loki.ok
        ? ' Container liveness over a ' + esc(windowLabel(s.loki.windowMs)) + ' log window.'
        : ' <span class="arch-warn">Log plane unreachable — container liveness unknown.</span>');
  }

  function paintCounts(host) {
    const el = host.querySelector('.arch-counts');
    if (!el) return;
    const nodes = (state.status && state.status.nodes) || {};
    const tally = { live: 0, down: 0, unknown: 0, stale: 0, implemented: 0, standby: 0, disabled: 0 };
    Object.keys(nodes).forEach(k => {
      tally[STATE_CLASS[nodes[k].state] ? nodes[k].state : 'unknown']++;
    });
    el.innerHTML = ['live', 'down', 'unknown', 'stale', 'implemented', 'standby', 'disabled'].map(k =>
      '<span class="arch-count"><i class="arch-dot ' + STATE_CLASS[k] + '"></i>'
      + tally[k] + ' ' + k + '</span>').join('');
  }

  function compactArchitecturePanel(panel) {
    panel.querySelectorAll('.bus, .fwtie').forEach(el => el.remove());

    panel.querySelectorAll('.call').forEach(call => {
      if (call.closest('.arch-note')) return;
      const cap = call.querySelector('.cap');
      const details = document.createElement('details');
      details.open = true;
      details.className = 'arch-note';
      const summary = document.createElement('summary');
      summary.textContent = cap ? cap.textContent.trim() : 'Context';
      details.appendChild(summary);
      call.replaceWith(details);
      details.appendChild(call);
    });

    Array.from(panel.querySelectorAll('.zone')).reverse().forEach(zone => {
      const heading = zone.querySelector(':scope > h2');
      if (!heading) return;
      const details = document.createElement('details');
      details.open = true;
      details.className = 'arch-section ' + Array.from(zone.classList)
        .filter(name => name !== 'zone').join(' ');
      const summary = document.createElement('summary');
      summary.textContent = heading.textContent.trim();
      const body = document.createElement('div');
      body.className = 'arch-section-body';
      Array.from(zone.childNodes).forEach(child => {
        if (child !== heading) body.appendChild(child);
      });
      details.append(summary, body);
      zone.replaceWith(details);
    });

    panel.querySelectorAll('.fwrow').forEach(row => {
      const label = row.querySelector(':scope > .fwlbl');
      const body = row.querySelector(':scope > .fwbody');
      if (!label || !body) return;
      const details = document.createElement('details');
      details.open = true;
      details.className = 'arch-section arch-framework-section';
      const summary = document.createElement('summary');
      const title = label.querySelector('b');
      const count = label.querySelector('.cnt');
      summary.textContent = (title ? title.textContent.trim() : 'Framework layer') +
        (count ? ' · ' + count.textContent.trim() : '');
      body.classList.add('arch-section-body');
      details.append(summary, body);
      row.replaceWith(details);
    });
    panel.querySelectorAll('details').forEach(details => { details.open = true; });
  }

  function routingPoint(node) {
    if (state.routing.mode === 'flat') return { x: node.x, y: node.y };
    const angle = state.routing.angle * Math.PI / 180;
    const depth = 100 - node.y * 0.04;
    const x = node.x - 515;
    const y = node.y - 650;
    return {
      x: 515 + x * Math.cos(angle) - y * Math.sin(angle) * 0.3,
      y: 650 + y * 0.88 + x * Math.sin(angle) * 0.3 - depth * 0.6,
    };
  }

  function routingShell() {
    return '<div class="arch-routing-toolbar" role="group" aria-label="Diagram controls">'
      + '<button type="button" data-routing-mode="3d">3D map</button>'
      + '<button type="button" data-routing-mode="flat">Flat diagram</button>'
      + '<button type="button" data-routing-motion>Pause animation</button>'
      + '<button type="button" data-routing-reset>Show all connections</button>'
      + '<label>Rotate <input type="range" min="-18" max="18" value="0" step="1"'
        + ' data-routing-angle aria-label="Rotate 3D map"></label>'
      + '</div>'
      + '<div class="arch-routing-legend">'
        + '<span class="is-stream">Stream / SSE</span><span class="is-audio">Audio</span>'
        + '<span class="is-tool">Tool call</span><span class="is-data">Persistence / boards</span>'
        + '<span class="is-request">Request / result</span>'
      + '</div>'
      + '<div class="arch-routing-viewport" tabindex="0" role="region"'
        + ' aria-label="Scrollable routing map">'
        + '<svg class="arch-routing-svg" viewBox="-50 -50 1130 1400"'
          + ' role="group" aria-label="Interactive routing and tool connections"></svg>'
      + '</div>'
      + '<div class="arch-routing-selection" aria-live="polite"></div>';
  }

  function paintRouting(host) {
    const root = host.querySelector('.arch-routing');
    const graph = state.topology && state.topology.routing;
    if (!root) return;
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
      root.textContent = 'Routing map unavailable. The route tables below remain available.';
      return;
    }
    if (!root.querySelector('.arch-routing-svg')) root.innerHTML = routingShell();
    const view = state.routing;
    const points = new Map(graph.nodes.map(node => [node.id, routingPoint(node)]));
    const related = new Set(view.selected ? [view.selected] : graph.nodes.map(node => node.id));
    const connections = graph.edges.filter(edge => !view.selected
      || edge.from === view.selected || edge.to === view.selected);
    connections.forEach(edge => { related.add(edge.from); related.add(edge.to); });
    root.classList.toggle('is-paused', !view.motion);
    root.classList.toggle('is-flat', view.mode === 'flat');
    root.querySelectorAll('[data-routing-mode]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.routingMode === view.mode));
    });
    const motion = root.querySelector('[data-routing-motion]');
    motion.textContent = view.motion ? 'Pause animation' : 'Resume animation';
    motion.setAttribute('aria-pressed', String(!view.motion));
    const angle = root.querySelector('[data-routing-angle]');
    angle.disabled = view.mode === 'flat';
    angle.value = view.angle;

    const svg = root.querySelector('svg');
    const focused = svg.contains(document.activeElement)
      ? document.activeElement.getAttribute('data-routing-node') : null;
    let markup = '<title>Routing and tool flow</title>'
      + '<desc>Illustrative architecture, not live traffic. Select a component to read its connections below the map.</desc>'
      + '<path class="arch-routing-floor" d="M0 100 L1000 40 L1050 1280 L50 1350 Z"/>';
    graph.edges.forEach(edge => {
      const a = points.get(edge.from);
      const b = points.get(edge.to);
      if (!a || !b) return;
      const active = !view.selected || edge.from === view.selected || edge.to === view.selected;
      const down = b.y >= a.y ? 1 : -1;
      const y1 = a.y + down * 34;
      const y2 = b.y - down * 34;
      const bend = Math.max(65, Math.abs(y2 - y1) * 0.45);
      const d = 'M' + a.x + ' ' + y1 + ' C' + a.x + ' ' + (y1 + down * bend)
        + ' ' + b.x + ' ' + (y2 - down * bend) + ' ' + b.x + ' ' + y2;
      markup += '<g class="arch-routing-edge is-' + esc(edge.kind) + (active ? '' : ' is-muted') + '">'
        + '<title>' + esc(edge.label) + '</title>'
        + '<path class="arch-routing-track" d="' + d + '"/>'
        + '<path class="arch-routing-signal" d="' + d + '"/>'
        + '<path class="arch-routing-arrow" d="M' + (b.x - 4) + ' ' + (y2 - down * 8)
          + ' L' + b.x + ' ' + y2 + ' L' + (b.x + 4) + ' ' + (y2 - down * 8) + '"/>'
        + '</g>';
    });
    graph.nodes.forEach(node => {
      const p = points.get(node.id);
      const lifted = view.mode === '3d';
      const selected = node.id === view.selected;
      markup += '<g class="arch-routing-node is-' + esc(node.kind)
        + (related.has(node.id) ? '' : ' is-muted') + (selected ? ' is-selected' : '')
        + '" transform="translate(' + p.x + ' ' + p.y + ')"'
        + ' role="button" tabindex="0" data-routing-node="' + esc(node.id) + '"'
        + ' aria-pressed="' + selected + '" aria-label="' + esc(node.label + ': ' + node.detail) + '">'
        + '<title>' + esc(node.detail) + '</title>'
        + (lifted ? '<path class="arch-routing-plinth" d="M-106 -26 L-92 -42 H120 V22 L106 36 H-106 Z"/>'
          + '<path class="arch-routing-rim" d="M-106 -26 L-92 -42 H120 L106 -26 M106 -26 L120 -42 V22 L106 36"/>'
          : '')
        + '<rect x="-106" y="-26" width="212" height="62" rx="10"/>'
        + '<text class="arch-routing-name" text-anchor="middle" y="-1">' + esc(node.label) + '</text>'
        + '<text class="arch-routing-detail" text-anchor="middle" y="19">' + esc(node.detail) + '</text>'
        + '</g>';
    });
    svg.innerHTML = markup;
    if (focused) {
      Array.from(svg.querySelectorAll('[data-routing-node]'))
        .find(node => node.dataset.routingNode === focused)?.focus({ preventScroll: true });
    }
    const selected = graph.nodes.find(node => node.id === view.selected);
    const names = new Map(graph.nodes.map(node => [node.id, node.label]));
    root.querySelector('.arch-routing-selection').innerHTML = selected
      ? '<h3>' + esc(selected.label) + '</h3><ul>'
        + connections.map(edge => '<li><b>' + esc(names.get(edge.from)) + ' → '
          + esc(names.get(edge.to)) + '</b>: ' + esc(edge.label) + '</li>').join('') + '</ul>'
      : '<p>Select a component to highlight its paths and read each connection. '
        + 'Animation is illustrative, not measured activity. Reduced-motion settings stop all line animations.</p>';
  }

  function paintTab(host) {
    const t = state.topology;
    if (!t) return;
    const panel = host.querySelector('.arch-panel');
    const tab = t.tabs.filter(x => x.id === state.tab)[0] || t.tabs[0];
    if (!panel || !tab) return;
    panel.innerHTML = tab.html;
    panel.dataset.archTab = tab.id;
    compactArchitecturePanel(panel);
    paintRouting(host);
    panel.setAttribute('aria-labelledby', 'arch-tab-' + tab.id);
    host.querySelectorAll('.arch-tab').forEach(b => {
      const on = b.dataset.archTab === tab.id;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    updateExpandControl(host);
    paintDots(host);
  }

  function updateExpandControl(host) {
    const button = host.querySelector('.arch-expand-all');
    if (!button) return;
    const sections = Array.from(host.querySelectorAll('.arch-panel details, .arch-inventory'));
    const allOpen = sections.length > 0 && sections.every(section => section.open);
    button.textContent = allOpen ? '⤡' : '⤢';
    button.setAttribute('aria-label', allOpen ? 'Collapse all sections' : 'Expand all sections');
    button.title = allOpen ? 'Collapse all sections' : 'Expand all sections';
    button.disabled = sections.length === 0;
  }

  function toggleAllSections(host) {
    const sections = Array.from(host.querySelectorAll('.arch-panel details, .arch-inventory'));
    if (!sections.length) return;
    const open = !sections.every(section => section.open);
    sections.forEach(section => { section.open = open; });
    updateExpandControl(host);
  }

  function paintAll() {
    hosts().forEach(host => {
      paintMeta(host);
      paintCounts(host);
      paintFigures(host);
      paintLists(host);
      const panel = host.querySelector('.arch-panel');
      if (!panel || panel.dataset.archTab !== state.tab) paintTab(host);
      else paintDots(host);
    });
  }

  function shell(t) {
    return '<div class="arch-root">'
      + '<div class="arch-bar">'
        + '<div class="arch-meta"><div class="arch-meta-text"></div>'
        + '<div class="arch-counts"></div></div>'
        + '<button type="button" class="arch-refresh">Refresh now</button>'
      + '</div>'
      + '<div class="arch-figures"></div>'
      + '<nav class="arch-view-menu" aria-label="Architecture views">'
        + '<div class="arch-view-menu-head">'
          + '<div class="arch-view-menu-label"><span aria-hidden="true">⌘</span> Explore views</div>'
          + '<button type="button" class="arch-expand-all" aria-label="Expand all sections"'
            + ' title="Expand all sections">⤢</button>'
        + '</div>'
        + '<div class="arch-tabstrip" role="tablist">'
          + t.tabs.map(x => '<button type="button" class="arch-tab" role="tab"'
            + ' id="arch-tab-' + esc(x.id) + '" aria-selected="false"'
            + ' data-arch-tab="' + esc(x.id) + '">'
            + '<span class="arch-tab-icon" aria-hidden="true">' + esc(x.icon || '•') + '</span>'
            + '<span class="arch-tab-label">' + esc(x.label) + '</span></button>').join('')
        + '</div>'
      + '</nav>'
      + '<div class="arch-panel" role="tabpanel"></div>'
      + '<details class="arch-inventory" open>'
        + '<summary>Runtime inventory'
          + '<span>Speakers, models and MCP upstreams</span></summary>'
        + '<div class="arch-lists"></div>'
      + '</details>'
      + '</div>';
  }

  async function doRefresh(host, btn) {
    state.busy = true;
    btn.disabled = true;
    btn.textContent = 'Checking…';
    try {
      const r = await fetch(REFRESH_URL, {
        method: 'POST',
        headers: await postHeaders(),
        credentials: 'same-origin',
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      state.status = await r.json();
    } catch (err) {
      // A failed refresh must not repaint the page as healthy OR as dead. The
      // previous snapshot stays exactly as it was, still labelled with its own
      // age, and the button says what happened. Rate limiting lands here too,
      // which is why the wording is about the refresh and not about the estate.
      btn.textContent = 'Refresh failed';
      setTimeout(() => {
        btn.textContent = 'Refresh now';
        btn.disabled = false;
        state.busy = false;
      }, 4000);
      return;
    }
    btn.textContent = 'Refresh now';
    btn.disabled = false;
    state.busy = false;
    paintAll();
  }

  function wire(host) {
    host.addEventListener('input', (e) => {
      if (!e.target.matches('[data-routing-angle]')) return;
      state.routing.angle = Number(e.target.value);
      paintRouting(host);
    });
    host.addEventListener('keydown', (e) => {
      const node = e.target.closest('[data-routing-node]');
      if (!node || !['Enter', ' '].includes(e.key)) return;
      e.preventDefault();
      node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    host.addEventListener('click', (e) => {
      const routing = e.target.closest('[data-routing-mode], [data-routing-motion], [data-routing-reset], [data-routing-node]');
      if (routing) {
        if (routing.hasAttribute('data-routing-mode')) state.routing.mode = routing.dataset.routingMode;
        if (routing.hasAttribute('data-routing-motion')) state.routing.motion = !state.routing.motion;
        if (routing.hasAttribute('data-routing-reset')) state.routing.selected = null;
        if (routing.hasAttribute('data-routing-node')) {
          state.routing.selected = state.routing.selected === routing.dataset.routingNode
            ? null : routing.dataset.routingNode;
        }
        paintRouting(host);
        return;
      }
      const tabBtn = e.target.closest('.arch-tab');
      if (tabBtn) {
        state.tab = tabBtn.dataset.archTab;
        paintTab(host);
        return;
      }
      const expandBtn = e.target.closest('.arch-expand-all');
      if (expandBtn) {
        toggleAllSections(host);
        return;
      }
      const btn = e.target.closest('.arch-refresh');
      if (btn && !state.busy) doRefresh(host, btn);
    });
    host.addEventListener('toggle', (e) => {
      if (e.target.matches('.arch-panel details, .arch-inventory')) {
        updateExpandControl(host);
      }
    }, true);
  }

  async function loadArchitecture(force) {
    const list = hosts();
    if (!list.length) return;
    if (state.loaded && !force) return;
    state.loaded = true;

    try {
      state.topology = await getJSON(TOPOLOGY_URL);
    } catch (err) {
      list.forEach(host => {
        host.innerHTML = '<div class="arch-root"><p class="arch-error">'
          + 'Architecture content could not be loaded. It is available to signed-in users only.'
          + '</p></div>';
      });
      state.loaded = false;
      return;
    }

    if (!state.tab) state.tab = state.topology.tabs[0] && state.topology.tabs[0].id;
    list.forEach(host => {
      host.innerHTML = shell(state.topology);
      // The host element survives a re-render, so binding happens once or a
      // forced reload would stack a second set of handlers and fire twice.
      if (!host.dataset.archWired) {
        wire(host);
        host.dataset.archWired = '1';
      }
    });

    // Status is fetched separately and is allowed to fail. Content without
    // status is still worth reading; every dot is then `unknown`, which is
    // exactly what it is.
    try {
      state.status = await getJSON(STATUS_URL);
    } catch (err) {
      state.status = null;
    }
    paintAll();

    // Hourly, matching the server cache. The server decides whether this turns
    // into real probes; here it is only a re-read of whatever it already holds.
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      try {
        state.status = await getJSON(STATUS_URL);
        paintAll();
      } catch (_) { /* keep the previous reading and its own age label */ }
    }, POLL_MS);
  }
  window.loadArchitecture = loadArchitecture;

  // On logout the section may survive in the DOM. Everything it holds — the
  // topology and every status reading — is private, so it all goes.
  //
  // The archWired flag is deliberately left in place. The click handler is
  // delegated and bound to the host element, which survives this teardown, so
  // clearing the flag would not unbind anything — it would only make the next
  // load bind a second handler to the same element and fire every tab click
  // twice.
  function resetArchitecture() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    state = initialState();
    hosts().forEach(h => { h.innerHTML = ''; });
  }
  window.resetArchitecture = resetArchitecture;
})();
