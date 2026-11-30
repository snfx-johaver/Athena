(function (root) {
  'use strict';
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const palette = ['#60eaff', '#9196ff', '#c294ff', '#f48ad4'];
  const label = layer => layer.label.replace(/^\d+\s*\/\s*/, '');

  // Layout is derived from the authenticated graph, not a second component inventory.
  function layout(graph) {
    const degree = new Map(graph.nodes.map(n => [n.id, 0]));
    graph.edges.filter(e => e.kind !== 'hosting').forEach(e => {
      degree.set(e.from, (degree.get(e.from) || 0) + 1);
      degree.set(e.to, (degree.get(e.to) || 0) + 1);
    });
    const domains = graph.layers.map((layer, index) => {
      const angle = index * Math.PI * 2 / Math.min(12, graph.layers.length) - Math.PI / 2;
      const radius = index < 12 ? 690 + (index % 2) * 140 : 1180 + (index - 12) * 260;
      return { ...layer, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * .65,
        z: Math.sin(angle * 2) * 330, color: palette[index % palette.length] };
    });
    const nodes = domains.flatMap(domain => {
      const members = graph.nodes.filter(n => n.layer === domain.id)
        .sort((a, b) => degree.get(b.id) - degree.get(a.id) || a.id.localeCompare(b.id));
      return members.map((node, i) => {
        const angle = (i - 1) * Math.PI * 2 / Math.max(1, members.length - 1);
        const radius = i ? 110 + (i % 2) * 35 : 0;
        return { ...node, x: domain.x + Math.cos(angle) * radius,
          y: domain.y + Math.sin(angle) * radius * .78,
          z: domain.z + (i ? Math.sin(angle * 2) * 70 : 0),
          hub: i === 0, degree: degree.get(node.id), color: domain.color };
      });
    });
    return { domains, nodes, edges: graph.edges };
  }

  function project(point, camera, width, height) {
    const x = point.x - camera.x, y = point.y - camera.y, z = point.z - camera.z;
    const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw);
    const cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
    const rx = x * cy - z * sy, rz = x * sy + z * cy;
    const ry = y * cp - rz * sp, depth = y * sp + rz * cp;
    const distance = camera.distance + depth;
    const scale = Math.min(width, height) * 1.1 / Math.max(60, distance);
    return { x: width / 2 + rx * scale, y: height / 2 + ry * scale, scale, depth,
      visible: distance > 60 };
  }

  function freshness(evidence) {
    // A log observation or configuration flag must never acquire a health pulse.
    return evidence.state === 'live' && !['loki', 'static', 'configuration', 'none'].includes(evidence.source);
  }

  function activity(evidence, now = Date.now()) {
    const row = key => evidence.rows.find(([name]) => name === key)?.[1];
    const count = row('Queue depth') ?? row('Queue items');
    const timestamp = Date.parse(row('Queue received') || row('Received / checked'));
    return count !== undefined && Number.isFinite(Number(count)) && Number(count) > 0 && Number.isFinite(timestamp)
      && now >= timestamp && now - timestamp < 90000 ? Number(count) : null;
  }

  function mount(host, options) {
    host.innerHTML = '<section class="arch-universe" aria-label="Interactive Grid universe">'
      + '<div class="au-stage">'
      + '<header class="au-header"><div><span class="au-eyebrow">'
      + escape(root.FrostPersona?.systemName() || 'Athena') + ' / SYSTEM NAVIGATION</span>'
      + '<h3>Grid universe</h3></div><div class="au-search"><label>'
      + '<span class="au-sr">Search Grid components</span><input type="search" placeholder="Find a component…" '
      + 'aria-label="Search Grid components" autocomplete="off"></label>'
      + '<div class="au-results" aria-label="Search results" hidden></div></div></header>'
      + '<div class="au-toolbar" role="group" aria-label="Universe navigation">'
      + '<button class="arch-navigation-icon" data-au-action="back" title="Back" disabled>Back</button>'
      + '<button class="arch-navigation-icon" data-au-action="home" title="Home">Home</button>'
      + '<button data-au-action="in" aria-label="Zoom in">+</button><button data-au-action="out" aria-label="Zoom out">−</button>'
      + '<button class="arch-navigation-icon" data-au-action="flat" title="Layer hierarchy">Layer hierarchy</button>'
      + '<details class="au-menu"><summary>Controls</summary><div>'
      + '<button data-au-action="fit">Fit universe</button><button data-au-action="orbit" aria-pressed="true">Orbit</button>'
      + '<button data-au-action="pan" aria-pressed="false">Pan</button>'
      + '<button data-au-action="forward">Fly forward</button><button data-au-action="backward">Fly backward</button>'
      + '<button data-au-action="motion" aria-pressed="false">Pause motion</button>'
      + '<button data-au-action="scope"></button></div></details>'
      + '<details class="au-menu"><summary>Domains</summary><nav class="au-domains" aria-label="Grid domains"></nav></details>'
      + '<details class="au-menu"><summary>Help</summary><footer><button data-au-action="refresh">Refresh readings</button><span class="au-help">Drag: orbit · Shift / right-drag: pan · Scroll / pinch: fly · Arrows: orbit · Esc: back</span>'
      + '<span>Probe snapshots, not a traffic feed. Connection motion traces structure; no packet counters are available. Logs do not prove Docker health. Select a component for timestamped sources.</span></footer></details></div>'
      + '<svg class="au-space" role="group" tabindex="0" '
      + 'aria-label="Grid star map. Drag to orbit, Shift-drag to pan, scroll to fly. Arrow keys orbit; plus and minus zoom." '
      + 'xmlns="http://www.w3.org/2000/svg"></svg>'
      + '<div class="au-metrics arch-routing-metrics"></div>'
      + '<div class="au-location" aria-live="polite"></div>'
      + '<aside class="au-hud" aria-label="Component details" hidden></aside></div></section>';
    const surface = host.querySelector('.arch-universe');
    const svg = surface.querySelector('svg');
    const stage = surface.querySelector('.au-stage');
    const hud = surface.querySelector('.au-hud');
    const search = surface.querySelector('input');
    const results = surface.querySelector('.au-results');
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    let graph, model, evidence = new Map(), selected = null, domain = null, hovered = null;
    let camera = homeCamera(), history = [], raf = 0, destroyed = false, motion = true, panMode = false;
    let points = new Map(), pointers = new Map(), gesture = null, wheelAt = 0;
    let suppressClick = false, resizeObserver, resizeFrame = 0;
    let orbitFrame = 0, orbitAt = null, interactionAt = -Infinity, visible = true;
    const abort = new AbortController();
    const listen = (target, event, fn, extra = {}) => target.addEventListener(event, fn, { signal: abort.signal, ...extra });
    function syncOrbit() {
      if (destroyed || !visible || document.hidden || !motion || media.matches) {
        cancelAnimationFrame(orbitFrame);
        orbitFrame = 0;
        orbitAt = null;
      } else if (!orbitFrame) {
        orbitFrame = requestAnimationFrame(orbit);
      }
    }
    function orbit(now) {
      orbitFrame = 0;
      if (destroyed || !host.isConnected) return;
      if (orbitAt === null) orbitAt = now;
      const elapsed = now - orbitAt;
      if (elapsed >= 33) {
        orbitAt = now;
        if (visible && !document.hidden && motion && !media.matches
            && !pointers.size && !raf && now - interactionAt >= 800) {
          camera.yaw = (camera.yaw + Math.min(elapsed, 100) * .00004) % (Math.PI * 2);
          draw();
        }
      }
      syncOrbit();
    }
    for (const event of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel', 'keydown']) {
      listen(surface, event, () => { interactionAt = performance.now(); }, { capture: true, passive: true });
    }
    listen(document, 'visibilitychange', syncOrbit);
    const visibilityObserver = new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting);
      syncOrbit();
    });
    visibilityObserver.observe(host);
    function homeCamera() { return { x: 0, y: 0, z: 0, yaw: -.12, pitch: .18, distance: 2200 }; }
    function dimensions() {
      return { width: svg.clientWidth || stage.clientWidth || 1000,
        height: svg.clientHeight || stage.clientHeight || 700 };
    }
    function fittedCamera() {
      const result = homeCamera();
      const { width, height } = dimensions();
      const margin = Math.min(width < 600 ? 24 : 65, Math.min(width, height) * .1);
      const top = Math.min(120, height * .2);
      const bottom = Math.min(55, height * .15);
      for (let i = 0; i < 24; i++) {
        const fits = model.nodes.every(node => {
          const p = project(node, result, width, height);
          return p.visible && p.x > margin && p.x < width - margin && p.y > top && p.y < height - bottom;
        });
        if (fits) break;
        result.distance *= 1.08;
      }
      return result;
    }
    function remember() {
      history.push({ camera: { ...camera }, selected, domain });
      if (history.length > 40) history.shift();
    }
    function stopFlight() { cancelAnimationFrame(raf); raf = 0; }
    function fly(target) {
      stopFlight();
      const from = { ...camera }, started = performance.now();
      function frame(now) {
        if (destroyed || !host.isConnected) return;
        const t = media.matches || !motion ? 1 : clamp((now - started) / 650, 0, 1);
        const ease = 1 - Math.pow(1 - t, 3);
        for (const key of Object.keys(target)) camera[key] = from[key] + (target[key] - from[key]) * ease;
        draw();
        if (t < 1) raf = requestAnimationFrame(frame);
        else raf = 0;
      }
      raf = requestAnimationFrame(frame);
    }
    function inspect(id, save = true) {
      const node = model.nodes.find(n => n.id === id);
      if (!node) return;
      if (save) remember();
      selected = id; domain = node.layer; hovered = null;
      results.hidden = true;
      surface.querySelectorAll('.au-menu').forEach(menu => { menu.open = false; });
      hud.scrollTop = 0;
      renderHud();
      fly({ ...camera, x: node.x, y: node.y, z: node.z, distance: 440 });
      options.select(id);
      hud.querySelector('[data-au-action="close"]')?.focus({ preventScroll: true });
    }
    function jump(id) {
      const item = model.domains.find(d => d.id === id);
      if (!item) return;
      surface.querySelectorAll('.au-menu').forEach(menu => { menu.open = false; });
      remember(); domain = id; selected = null; hovered = null; options.select(null);
      renderHud();
      fly({ ...camera, x: item.x, y: item.y, z: item.z, distance: 820 });
    }
    function back() {
      const previous = history.pop();
      if (!previous) return goHome(false);
      selected = previous.selected; domain = previous.domain; hovered = null;
      options.select(selected); renderHud(); fly(previous.camera);
      svg.focus({ preventScroll: true });
    }
    function goHome(save = true) {
      if (save) remember();
      selected = null; domain = null; hovered = null;
      options.select(null); renderHud(); fly(fittedCamera()); svg.focus({ preventScroll: true });
    }
    function dolly(factor) {
      stopFlight();
      camera.distance = clamp(camera.distance * factor, 120, 6500);
      draw();
    }
    function draw() {
      if (!model || destroyed) return;
      const { width, height } = dimensions();
      const screen = point => {
        const p = project(point, camera, width, height);
        if (selected && width < 600) p.y -= height * .17;
        return p;
      };
      svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
      surface.classList.toggle('au-paused', !motion || media.matches);
      const focus = hovered || selected;
      const links = model.edges.filter(e => e.from === focus || e.to === focus);
      const related = new Set(focus ? [focus, ...links.flatMap(e => [e.from, e.to])] : []);
      points = new Map(model.nodes.map(n => [n.id, screen(n)]));
      const focusedNode = svg.contains(document.activeElement) ? document.activeElement.dataset.auNode : null;
      let html = '<title>Athena Grid constellations</title><desc>Real components, configuration and timestamped probe states. Decorative stars are not telemetry.</desc>';
      for (let i = 0; i < 90; i++) {
        const star = screen({ x: Math.sin(i * 127.1) * 2600, y: Math.cos(i * 91.7) * 1900,
          z: 650 + Math.sin(i * 17) * 400 });
        if (star.visible) html += `<circle class="au-star" cx="${star.x}" cy="${star.y}" r="${i % 7 ? .7 : 1.6}"/>`;
      }
      for (const d of model.domains) {
        const p = screen(d);
        if (!p.visible) continue;
        const dim = (focus && d.id !== model.nodes.find(n => n.id === focus)?.layer) || (domain && domain !== d.id);
        html += `<g class="au-constellation${dim ? ' au-dim' : ''}" style="--domain:${d.color}">`;
        const ring = Array.from({ length: 49 }, (_, i) => {
          const angle = i * Math.PI * 2 / 48;
          return screen({ x: d.x + Math.cos(angle) * 190, y: d.y + Math.sin(angle) * 150,
            z: d.z });
        });
        if (ring.every(p => p.visible)) html += '<path class="au-orbit" d="M'
          + ring.map(p => `${p.x},${p.y}`).join(' L') + '"/>';
        if (!selected && (width >= 600 || domain) && (!domain || domain === d.id)) {
          const name = screen({ ...d, y: d.y - 185 });
          html += `<text class="au-domain-name" x="${name.x}" y="${name.y}" text-anchor="middle">${escape(label(d))}</text>`;
        }
        html += '</g>';
      }
      for (const edge of model.edges) {
        const a = points.get(edge.from), b = points.get(edge.to);
        if (!a?.visible || !b?.visible || (edge.kind === 'hosting' && !links.includes(edge))) continue;
        const relevant = links.includes(edge);
        const routeAvailable = !['disabled', 'standby', 'unknown'].includes(edge.state);
        const curve = `M${a.x},${a.y} Q${(a.x + b.x) / 2 + (b.y - a.y) * .09},${(a.y + b.y) / 2 - (b.x - a.x) * .09} ${b.x},${b.y}`;
        html += `<g class="au-link${relevant ? ' au-relevant' : ''}${!routeAvailable || (focus && !relevant) ? ' au-dim' : ''}">`
          + `<path d="${curve}"/><title>${escape(edge.label)} / ${escape(edge.state || 'implemented')}: ${escape(edge.reason || 'Not measured traffic')}</title>`
          + (relevant && routeAvailable ? `<path class="au-route-trace" d="${curve}"/>` : '') + '</g>';
      }
      const occupied = [];
      const nodeMarkup = [];
      for (const node of [...model.nodes].sort((a, b) => Number(b.id === focus) - Number(a.id === focus) || Number(b.hub) - Number(a.hub))) {
        const p = points.get(node.id);
        if (!p.visible || p.x < -80 || p.y < -60 || p.x > width + 80 || p.y > height + 60) continue;
        const ev = evidence.get(node.id);
        const endpoints = (options.endpoints?.(node) || []).join(', ');
        const queued = activity(ev);
        const dim = focus ? !related.has(node.id) : domain && domain !== node.layer;
        const radius = clamp((node.hub ? 13 : 6) * Math.sqrt(p.scale), node.hub ? 9 : 4, 23);
        const showLabel = node.id === focus || (!dim && (node.hub || camera.distance < 1300)
          && !occupied.some(p2 => Math.abs(p2.x - p.x) < 120 && Math.abs(p2.y - p.y) < 34));
        const anchor = p.x < 80 ? 'start' : p.x > width - 80 ? 'end' : 'middle';
        if (showLabel) occupied.push(p);
        nodeMarkup.push({ depth: p.depth, selected: node.id === selected, html: `<g class="au-node au-${escape(ev.state)}${dim ? ' au-dim' : ''}${node.id === selected ? ' au-selected' : ''}`
          + `${freshness(ev) ? ' au-measured' : ''}" transform="translate(${p.x},${p.y})" style="--domain:${node.color}"`
          + ` role="button" tabindex="0" data-au-node="${escape(node.id)}" aria-label="${escape(node.label + ': ' + ev.badge)}" aria-pressed="${node.id === selected}">`
          + `<title>${escape(node.label + ' / ' + ev.badge + ' / ' + ev.source)}</title>`
          + `<circle class="au-hit" r="${Math.max(22, radius + 8)}"/><circle class="au-halo" r="${radius + 7}"/>`
          + `<circle class="au-core" r="${radius}"/>`
          + (queued !== null ? `<circle class="au-workload" r="${radius + 18}"><title>${queued} queued at the last source snapshot; not measured edge traffic</title></circle>` : '')
          + (node.hub ? `<circle class="au-hub-ring" r="${radius + 13}"/>` : '')
          + (showLabel ? `<text y="${radius + 30}" text-anchor="${anchor}">${escape(node.label)}</text>` : '')
          + (showLabel && endpoints ? `<text class="au-node-endpoint" y="${radius + 46}" text-anchor="${anchor}">${escape(endpoints)}</text>` : '')
          + (showLabel && camera.distance < 800 ? `<text class="au-node-state" y="${radius + (endpoints ? 61 : 46)}" text-anchor="middle">${escape(ev.badge)}</text>` : '')
          + '</g>' });
      }
      html += nodeMarkup.sort((a, b) => Number(a.selected) - Number(b.selected) || b.depth - a.depth).map(n => n.html).join('');
      svg.innerHTML = html;
      if (focusedNode) [...svg.querySelectorAll('[data-au-node]')].find(n => n.dataset.auNode === focusedNode)?.focus({ preventScroll: true });
      const here = selected ? model.nodes.find(n => n.id === selected)?.label
        : domain ? label(model.domains.find(d => d.id === domain)) : 'Complete universe';
      surface.querySelector('.au-location').textContent = `${here || 'Component no longer observed'} · ${model.nodes.length} components · ${Math.round(2200 / camera.distance * 100)}%`;
      surface.querySelector('[data-au-action="back"]').disabled = !history.length;
      surface.querySelectorAll('[data-au-domain]').forEach(button =>
        button.setAttribute('aria-pressed', String(button.dataset.auDomain === domain)));
    }
    function renderHud() {
      const node = model?.nodes.find(n => n.id === selected);
      hud.hidden = !selected;
      if (!selected) return;
      if (!node) {
        hud.innerHTML = '<button data-au-action="close">Back</button><p>This component is no longer in the discovery snapshot. That does not prove it is offline.</p>';
        return;
      }
      const active = hud.contains(document.activeElement) ? document.activeElement.dataset.auNode
        || document.activeElement.dataset.auAction || (document.activeElement.tagName === 'SUMMARY' ? 'summary' : null) : null;
      const scroll = hud.scrollTop;
      const ev = evidence.get(node.id);
      const endpoints = (options.endpoints?.(node) || []).join(', ');
      const connections = graph.edges.filter(e => e.from === node.id || e.to === node.id);
      const peers = new Set(connections.map(e => e.from === node.id ? e.to : e.from));
      const priority = ['Latency (ms)', 'Probe latency (ms)', 'Default model', 'Athena default model',
        'Version', 'Service version', 'Queue depth', 'CPU utilization (%)', 'Configured protocol', 'Runtime (catalogue)',
        'Host (catalogue)', 'Received / checked', 'Freshness'];
      const rows = ev.rows.filter(([key]) => !['Purpose', 'Layer', 'Inventory source'].includes(key))
        .sort((a, b) => (priority.includes(a[0]) ? priority.indexOf(a[0]) : 100)
          - (priority.includes(b[0]) ? priority.indexOf(b[0]) : 100));
      const fields = list => list.map(([key, value]) => '<div><dt>' + escape(options.factLabels[key] || key)
        + '</dt><dd>' + escape(value) + '</dd></div>').join('');
      const expanded = hud.querySelector('details')?.open;
      function relations(direction) {
        const edges = connections.filter(e => direction === 'Inbound' ? e.to === node.id : e.from === node.id);
        if (!edges.length) return '';
        return '<h4>' + direction + '</h4><div class="au-peers">' + edges.map(e => {
          const id = direction === 'Inbound' ? e.from : e.to;
          const peer = model.nodes.find(n => n.id === id);
          return `<button data-au-node="${escape(id)}" title="${escape(e.label)}">${escape(peer?.label || id)} <span>${escape(e.kind)}</span></button>`;
        }).join('') + '</div>';
      }
      hud.innerHTML = '<div class="au-hud-actions"><button data-au-action="close" aria-label="Back from component details">Back</button>'
        + '<button data-au-action="refresh">Refresh readings</button></div><span class="au-eyebrow">COMPONENT / '
        + escape(label(model.domains.find(d => d.id === node.layer))) + '</span><h3>' + escape(node.label)
        + '</h3>' + (endpoints ? '<small class="arch-component-endpoint">' + escape(endpoints) + '</small>' : '')
        + '<div class="au-status au-' + escape(ev.state) + '">' + escape(ev.badge.toUpperCase())
        + ' <small>' + escape(ev.source) + '</small></div><p>' + escape(node.detail) + '</p>'
        + '<dl class="au-essential"><div><dt>Connected components</dt><dd>' + peers.size + '</dd></div>' + fields(rows.slice(0, 7)) + '</dl>'
        + relations('Inbound') + relations('Outbound')
        + (rows.length > 7 ? '<details' + (expanded ? ' open' : '') + '><summary>Configuration &amp; source detail</summary><dl>'
          + fields(rows.slice(7)) + '</dl></details>' : '')
        + '<p class="au-caveat">Configuration and catalogue ownership are not live health. Connection traces show direction, not measured packets.</p>';
      hud.scrollTop = scroll;
      if (active === 'summary') hud.querySelector('summary')?.focus({ preventScroll: true });
      else if (active) [...hud.querySelectorAll('button')].find(b => b.dataset.auNode === active || b.dataset.auAction === active)?.focus({ preventScroll: true });
    }
    function update(next) {
      options = next;
      const initial = !model;
      graph = options.graph;
      model = layout(graph);
      if (domain && !model.domains.some(d => d.id === domain)) domain = null;
      if (hovered && !model.nodes.some(n => n.id === hovered)) hovered = null;
      if (initial) camera = fittedCamera();
      surface.querySelector('[data-au-action="scope"]').textContent = options.scopeLabel;
      surface.querySelector('.au-metrics').innerHTML = options.metrics || '';
      evidence = new Map(model.nodes.map(n => [n.id, options.evidence(n)]));
      surface.querySelector('.au-domains').innerHTML = model.domains.map(d =>
        `<button data-au-domain="${escape(d.id)}" style="--domain:${d.color}" aria-pressed="${domain === d.id}">${escape(label(d))}</button>`).join('');
      renderHud(); draw();
    }
    function searchResults() {
      const query = search.value.trim().toLocaleLowerCase();
      results.hidden = !query;
      const matches = query ? model.nodes.filter(n => `${n.label} ${n.id}`.toLocaleLowerCase().includes(query))
        .sort((a, b) => Number(b.label.toLocaleLowerCase() === query) - Number(a.label.toLocaleLowerCase() === query)
          || Number(b.hub) - Number(a.hub) || b.degree - a.degree).slice(0, 12) : [];
      results.innerHTML = matches.length ? matches.map(n => `<button data-au-node="${escape(n.id)}">${escape(n.label)}`
        + `<small>${escape(label(model.domains.find(d => d.id === n.layer)))}</small></button>`).join('')
        : '<p role="status">No matching components</p>';
    }
    listen(search, 'input', searchResults);
    listen(search, 'keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); const first = results.querySelector('button'); if (first) inspect(first.dataset.auNode); }
      if (e.key === 'ArrowDown') { e.preventDefault(); results.querySelector('button')?.focus(); }
      if (e.key === 'Escape') results.hidden = true;
    });
    listen(results, 'keydown', e => {
      const buttons = [...results.querySelectorAll('button')], index = buttons.indexOf(document.activeElement);
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault(); buttons[(index + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
      }
      if (e.key === 'Escape') { results.hidden = true; search.focus(); }
    });
    listen(hud, 'keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); back(); }
    });
    listen(surface, 'toggle', e => {
      if (!e.target.matches('.au-menu') || !e.target.open) return;
      surface.querySelectorAll('.au-menu').forEach(menu => { if (menu !== e.target) menu.open = false; });
    }, { capture: true });
    listen(surface, 'keydown', e => {
      if (e.key !== 'Escape') return;
      const menu = e.target.closest('.au-menu[open]');
      if (menu) { menu.open = false; menu.querySelector('summary').focus(); }
    });
    listen(surface, 'click', e => {
      const button = e.target.closest('[data-au-node], [data-au-domain], [data-au-action]');
      if (!button) return;
      if (suppressClick && svg.contains(button)) { suppressClick = false; return; }
      if (button.dataset.auNode) return inspect(button.dataset.auNode);
      if (button.dataset.auDomain) return jump(button.dataset.auDomain);
      const action = button.dataset.auAction;
      if (action === 'back' || action === 'close') return back();
      if (action === 'home' || action === 'fit') return goHome();
      if (action === 'flat') { options.flat(); return; }
      if (action === 'scope') { options.scope(); return; }
      if (action === 'refresh') { options.refresh(button); return; }
      if (['in', 'out', 'forward', 'backward'].includes(action)) {
        remember(); dolly(['in', 'forward'].includes(action) ? .75 : 1.33); return;
      }
      if (action === 'motion') {
        motion = !motion; button.textContent = motion ? 'Pause motion' : 'Resume motion';
        button.setAttribute('aria-pressed', String(!motion)); draw(); syncOrbit();
      }
      if (action === 'orbit' || action === 'pan') {
        panMode = action === 'pan';
        for (const mode of ['orbit', 'pan']) surface.querySelector(`[data-au-action="${mode}"]`).setAttribute('aria-pressed', String(mode === action));
      }
    });
    function startGesture() {
      const values = [...pointers.values()];
      if (!values.length) { gesture = null; return; }
      const a = values[0], b = values[1] || a;
      gesture = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.hypot(a.x - b.x, a.y - b.y),
        camera: { ...camera }, moved: false, pan: a.pan || values.length > 1, count: values.length };
    }
    listen(svg, 'pointerdown', e => {
      if (![0, 1, 2].includes(e.button)) return;
      stopFlight(); suppressClick = false;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, pan: panMode || e.shiftKey || e.button !== 0 });
      svg.setPointerCapture(e.pointerId); startGesture();
    });
    listen(svg, 'pointermove', e => {
      if (!pointers.has(e.pointerId)) {
        const id = e.target.closest('[data-au-node]')?.dataset.auNode || null;
        if (hovered !== id) { hovered = id; draw(); }
        return;
      }
      pointers.set(e.pointerId, { ...pointers.get(e.pointerId), x: e.clientX, y: e.clientY });
      const values = [...pointers.values()], a = values[0], b = values[1] || a;
      const dx = (a.x + b.x) / 2 - gesture.x, dy = (a.y + b.y) / 2 - gesture.y;
      const span = Math.hypot(a.x - b.x, a.y - b.y);
      if (!gesture.moved && Math.abs(dx) + Math.abs(dy) + Math.abs(span - gesture.span) < 4) return;
      if (!gesture.moved) remember();
      gesture.moved = true; suppressClick = true;
      const start = gesture.camera;
      if (gesture.pan) {
        const amount = start.distance / (Math.min(dimensions().width, dimensions().height) * 1.1);
        camera.x = start.x - (dx * Math.cos(start.yaw) + dy * Math.sin(start.pitch) * Math.sin(start.yaw)) * amount;
        camera.y = start.y - dy * Math.cos(start.pitch) * amount;
        camera.z = start.z + (dx * Math.sin(start.yaw) - dy * Math.sin(start.pitch) * Math.cos(start.yaw)) * amount;
      } else {
        camera.yaw = start.yaw + dx * .005;
        camera.pitch = clamp(start.pitch + dy * .005, -1.35, 1.35);
      }
      if (values.length > 1 && gesture.span > 0 && span > 0) camera.distance = clamp(start.distance * gesture.span / span, 120, 6500);
      draw(); e.preventDefault();
    });
    function release(e) {
      if (!pointers.has(e.pointerId)) return;
      const tap = e.type === 'pointerup' && gesture && !gesture.moved && gesture.count === 1 && !suppressClick;
      pointers.delete(e.pointerId);
      if (svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId);
      startGesture();
      if (tap) {
        const node = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-au-node]');
        if (node && svg.contains(node)) { inspect(node.dataset.auNode); suppressClick = true; }
      }
    }
    listen(svg, 'pointerup', release); listen(svg, 'pointercancel', release);
    listen(svg, 'lostpointercapture', e => {
      if (e.target !== svg) return;
      pointers.delete(e.pointerId); startGesture();
    });
    listen(svg, 'pointerleave', () => { if (!pointers.size && hovered) { hovered = null; draw(); } });
    listen(svg, 'contextmenu', e => e.preventDefault());
    listen(svg, 'wheel', e => {
      e.preventDefault();
      const now = performance.now();
      if (now - wheelAt > 300) remember();
      wheelAt = now;
      dolly(Math.exp(clamp(e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 500 : 1), -150, 150) * .003));
    }, { passive: false });
    listen(svg, 'keydown', e => {
      if (e.target.dataset.auNode && ['Enter', ' '].includes(e.key)) { e.preventDefault(); inspect(e.target.dataset.auNode); return; }
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '=', '-', 'Home', 'Escape', 'f', 'b'].includes(e.key)) return;
      e.preventDefault();
      if (e.key === 'Home') return goHome();
      if (e.key === 'Escape') return back();
      remember(); stopFlight();
      if (['+', '=', '-', 'f', 'b'].includes(e.key)) return dolly(['-', 'b'].includes(e.key) ? 1.2 : .8);
      const direction = ['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : -1;
      if (e.shiftKey) camera[['ArrowLeft', 'ArrowRight'].includes(e.key) ? 'x' : 'y'] += direction * camera.distance * .05;
      else if (['ArrowLeft', 'ArrowRight'].includes(e.key)) camera.yaw += direction * .1;
      else camera.pitch = clamp(camera.pitch + direction * .1, -1.35, 1.35);
      draw();
    });
    listen(media, 'change', () => { draw(); syncOrbit(); });
    resizeObserver = new ResizeObserver(() => {
      if (resizeFrame) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        if (model && !selected && !domain && !history.length) camera = fittedCamera();
        draw();
      });
    });
    resizeObserver.observe(svg);
    update(options);
    syncOrbit();
    return {
      update,
      focusComponent(id) {
        if (destroyed || !model.nodes.some(node => node.id === id)) return false;
        inspect(id);
        return true;
      },
      destroy() {
        destroyed = true; stopFlight(); abort.abort(); resizeObserver.disconnect();
        visibilityObserver.disconnect(); syncOrbit();
        cancelAnimationFrame(resizeFrame); pointers.clear(); host.innerHTML = '';
      },
    };
  }
  root.ArchitectureUniverse = { layout, project, freshness, activity, mount };
})(typeof window === 'undefined' ? module.exports : window);
