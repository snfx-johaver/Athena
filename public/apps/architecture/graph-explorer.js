(function (root) {
  'use strict';

  const API = '/api/frost/keeper/graph-explorer';
  const VIEWS = [['universe', 'Universe'], ['neighborhood', 'Neighbourhood'], ['paths', 'Paths'],
    ['timeline', 'Timeline'], ['provenance', 'Provenance'], ['health', 'Graph Health']];
  const COLORS = ['#68dcf5', '#9c9bff', '#e49acb', '#8ccfbd', '#8db6ff', '#d2b88a'];
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function seed(value) {
    let hash = 2166136261;
    for (const c of String(value)) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
    hash ^= hash >>> 16; hash = Math.imul(hash, 0x7feb352d);
    hash ^= hash >>> 15; hash = Math.imul(hash, 0x846ca68b);
    hash ^= hash >>> 16;
    return (hash >>> 0) / 4294967296;
  }
  const color = key => COLORS[Math.floor(seed(key) * COLORS.length)];
  const name = node => node.name && !/^[a-f\d-]{24,}$/i.test(node.name)
    ? node.name : `${node.type || 'Unclassified'}${node.source_system ? ` / ${node.source_system}` : ''}`;
  const edgeId = edge => edge.observation_id || edge.id || `${edge.source}|${edge.predicate}|${edge.target}`;
  const sourceOf = node => node.source_system || node.canonical_source || node.source || 'Unknown source';
  const evidenceSources = edge => Array.isArray(edge.evidence_sources) && edge.evidence_sources.length
    ? edge.evidence_sources : [edge.source_system];
  const timeOf = (item, kind) => {
    const time = Date.parse(item[kind] || '');
    return Number.isFinite(time) ? time : null;
  };
  const icon = (action, glyph, label, extra = '') =>
    `<button type="button" class="ge-icon" data-ge-action="${action}" aria-label="${label}" title="${label}" ${extra}>${glyph}</button>`;

  function structure(nodes, edges) {
    const adjacency = new Map(nodes.map(node => [node.id, new Set()]));
    const degree = new Map(nodes.map(node => [node.id, 0]));
    for (const edge of edges) {
      if (!adjacency.has(edge.source) || !adjacency.has(edge.target)) continue;
      adjacency.get(edge.source).add(edge.target);
      adjacency.get(edge.target).add(edge.source);
      degree.set(edge.source, degree.get(edge.source) + 1);
      degree.set(edge.target, degree.get(edge.target) + 1);
    }
    const components = [], component = new Map();
    for (const node of [...nodes].sort((a, b) => a.id.localeCompare(b.id))) {
      if (component.has(node.id)) continue;
      const members = [], pending = [node.id], index = components.length;
      component.set(node.id, index);
      for (let cursor = 0; cursor < pending.length; cursor++) {
        const id = pending[cursor];
        members.push(id);
        for (const peer of adjacency.get(id)) {
          if (!component.has(peer)) { component.set(peer, index); pending.push(peer); }
        }
      }
      components.push(members);
    }
    return { adjacency, degree, components, component };
  }

  // Layouts share IDs. Source anchors are explicitly visual references, never fabricated entities.
  function layout(graph, state) {
    const nodes = graph.nodes, edges = graph.relationships;
    const topology = structure(nodes.filter(node => !node.aggregate), edges);
    const groups = [...new Set(nodes.filter(node => !node.aggregate).map(node => node.type || 'Unclassified'))].sort();
    const domainKeys = [...new Set(nodes.map(node => node.aggregate ? node.name : node.type || 'Unclassified'))].sort();
    const centers = new Map(domainKeys.map(key => {
      const a = seed(key) * Math.PI * 2;
      return [key, { x: Math.cos(a) * (400 + seed(key) * 200), y: Math.sin(a) * 290, z: Math.sin(a * 2) * 230 }];
    }));
    for (let iteration = 0; iteration < 35; iteration++) {
      for (let i = 0; i < domainKeys.length; i++) for (let j = i + 1; j < domainKeys.length; j++) {
        const a = centers.get(domainKeys[i]), b = centers.get(domainKeys[j]);
        const dx = a.x - b.x, dy = a.y - b.y, distance = Math.max(1, Math.hypot(dx, dy));
        if (distance >= 250) continue;
        const force = (250 - distance) * .2;
        a.x += dx / distance * force; a.y += dy / distance * force;
        b.x -= dx / distance * force; b.y -= dy / distance * force;
      }
    }
    const sources = [...new Set([...edges.flatMap(evidenceSources),
      ...nodes.filter(node => !node.aggregate).map(node => node.source_system)].filter(Boolean))].sort();
    const positions = new Map(), references = [], route = state.path?.entities || [];
    const hops = new Map(state.selected ? [[state.selected, 0]] : []);
    let frontier = state.selected ? [state.selected] : [];
    for (let depth = 1; depth <= state.hops; depth++) {
      const next = [];
      for (const id of frontier) for (const edge of edges) {
        if (state.predicate && edge.predicate !== state.predicate) continue;
        if (state.source && edge.source_system !== state.source) continue;
        let peer;
        if (edge.source === id && state.direction !== 'in') peer = edge.target;
        if (edge.target === id && state.direction !== 'out') peer = edge.source;
        if (peer && !hops.has(peer)) { hops.set(peer, depth); next.push(peer); }
      }
      frontier = next;
    }
    const timestamps = nodes.flatMap(node => {
      const own = timeOf(node, state.timeKind);
      const related = edges.filter(edge => edge.source === node.id || edge.target === node.id)
        .map(edge => timeOf(edge, state.timeKind)).filter(time => time !== null);
      return own !== null ? [own] : related;
    });
    const minTime = timestamps.length ? Math.min(...timestamps) : 0;
    const maxTime = timestamps.length ? Math.max(...timestamps) : 0;
    const sourcePosition = (source, index) => {
      const a = index * Math.PI * 2 / Math.max(1, sources.length) - Math.PI / 2;
      return { x: Math.cos(a) * 650, y: Math.sin(a) * 360, z: 180 };
    };
    if (state.view === 'provenance') {
      sources.forEach((source, i) => references.push({ id: `source:${source}`, name: source,
        type: 'Source reference', reference: true, color: color(source), ...sourcePosition(source, i) }));
    }
    for (const node of nodes) {
      const group = node.aggregate ? node.name : node.type || 'Unclassified';
      const incident = topology.degree.get(node.id) || node.degree || 0;
      const spread = node.aggregate ? 0 : (55 + seed(node.id + ':spread') * 175) / (1 + Math.sqrt(incident) * .25);
      const phase = seed(node.id) * Math.PI * 2;
      const center = centers.get(group);
      let x = center.x + Math.cos(phase) * spread;
      let y = center.y + Math.sin(phase) * spread * .68;
      let z = center.z + (seed(node.id + ':depth') - .5) * 240;
      let opacity = (node.stale || node.retracted ? .42 : 1) * (node.aggregate && state.view !== 'universe' ? .06 : 1);
      let radius = node.aggregate ? 15 + Math.log2(1 + node.count) * 3
        : 3.2 + Math.min(7, Math.sqrt(topology.degree.get(node.id) || node.degree || 0) * 1.4);
      let tone = color(group), caption = node.aggregate ? `${node.count} entities · ${node.relationship_count} relationships` : '';
      if (state.view === 'neighborhood' && state.selected) {
        const hop = hops.get(node.id);
        if (hop === 0) { x = -75; y = -20; z = -60; radius = 13; }
        else if (hop !== undefined) {
          const inbound = edges.some(edge => edge.target === state.selected && edge.source === node.id);
          const sector = seed(edges.find(edge => edge.source === node.id || edge.target === node.id)?.predicate || group);
          const a = (inbound ? Math.PI : 0) + (sector - .5) * 2.2 + (seed(node.id) - .5) * .5;
          x = -75 + Math.cos(a) * hop * 270;
          y = Math.sin(a) * hop * 210;
          z = (hop - 1) * 220 + (seed(node.id) - .5) * 100;
          caption = `${hop} hop${hop > 1 ? 's' : ''}`;
        } else { x *= 1.4; y *= 1.4; z += 600; opacity *= .13; }
      } else if (state.view === 'paths' && route.length) {
        const index = route.indexOf(node.id);
        if (index >= 0) {
          const t = route.length > 1 ? index / (route.length - 1) : .5;
          x = (t - .5) * 1060; y = Math.sin(t * Math.PI * 2) * 125;
          z = Math.cos(t * Math.PI * 2) * 150; radius = 10;
          caption = index === 0 ? 'Source' : index === route.length - 1 ? 'Destination' : `Hop ${index}`;
        } else { opacity *= .1; z += 600; }
      } else if (state.view === 'timeline') {
        const related = edges.filter(edge => edge.source === node.id || edge.target === node.id)
          .map(edge => timeOf(edge, state.timeKind)).filter(time => time !== null);
        const own = timeOf(node, state.timeKind);
        const time = own !== null ? own : related.length ? Math.min(...related) : null;
        if (time === null) { x = (seed(node.id) - .5) * 900; y = 410; z = 180; tone = '#83909f'; caption = 'Undated'; }
        else {
          const t = maxTime > minTime ? (time - minTime) / (maxTime - minTime) : .5;
          x = (t - .5) * 1200;
          y = Math.sin(t * Math.PI) * -190 + groups.indexOf(group) * 38 - groups.length * 19;
          z = Math.cos(t * Math.PI) * 240 + (seed(node.id) - .5) * 70;
          if (t > state.timeEnd) opacity *= .08;
          caption = new Date(time).toLocaleDateString();
        }
      } else if (state.view === 'provenance') {
        const support = [...new Set([node.source_system, ...edges.filter(edge => edge.source === node.id || edge.target === node.id)
          .flatMap(evidenceSources)].filter(Boolean))].sort();
        const source = support[0];
        if (source) {
          const anchor = support.map(source => sourcePosition(source, sources.indexOf(source)))
            .reduce((point, next) => ({ x: point.x + next.x / support.length, y: point.y + next.y / support.length }), { x: 0, y: 0 });
          x = anchor.x * .64 + Math.cos(phase) * 125;
          y = anchor.y * .64 + Math.sin(phase) * 100;
          z = -140 + seed(node.id) * 200; tone = support.length === 1 ? color(source) : color(group);
          caption = support.length === 1 ? source : `${support.length} sources`;
          if (state.source && !support.includes(state.source)) opacity *= .12;
        } else { x = (seed(node.id) - .5) * 350; y = 420; z = 250; tone = '#83909f'; caption = 'Source unknown'; }
      } else if (state.view === 'health' && !node.aggregate) {
        const index = topology.component.get(node.id), members = topology.components[index];
        const a = index * 2.39996323;
        const distance = Math.sqrt(index) * 330;
        const orphan = !topology.degree.get(node.id);
        x = Math.cos(a) * distance + Math.cos(phase) * (members.length > 1 ? 80 + Math.sqrt(members.length) * 12 : 0);
        y = Math.sin(a) * distance * .62 + Math.sin(phase) * (members.length > 1 ? 65 + Math.sqrt(members.length) * 10 : 0);
        z = orphan ? 330 : (seed(node.id) - .5) * 160;
        if (!node.type || node.type === 'Unclassified') tone = '#83909f';
        else if (node.stale) tone = '#d2b88a';
        caption = orphan ? 'Isolated in loaded scope' : `${topology.degree.get(node.id)} relationship records`;
        radius += Math.min(10, Math.sqrt(topology.degree.get(node.id)));
        const duplicateGroups = (state.health?.findings || []).find(finding => finding.key === 'duplicate_candidates')?.groups || [];
        for (const [groupIndex, group] of duplicateGroups.entries()) {
          const members = Array.isArray(group.members) ? group.members : Array.isArray(group.nodes) ? group.nodes : [];
          const ids = members.map(member => typeof member === 'string' ? member : member.id);
          const memberIndex = ids.indexOf(node.id);
          if (memberIndex >= 0) {
            x = (groupIndex - duplicateGroups.length / 2) * 260 + memberIndex * 35;
            y = -360; z = 0; tone = '#d2b88a'; caption = 'Duplicate candidate, not confirmed';
          }
        }
        const gaps = (state.health?.findings || []).find(finding => finding.key === 'provenance_gaps')?.relationships || [];
        if (gaps.some(edge => edge.source === node.id || edge.target === node.id)) { tone = '#d2b88a'; caption = 'Provenance incomplete'; }
      }
      if (state.predicate && !edges.some(edge => edge.predicate === state.predicate
        && (edge.source === node.id || edge.target === node.id))) opacity *= .12;
      positions.set(node.id, { x, y, z, opacity, radius, color: tone, caption });
    }
    return { positions, references, topology, minTime, maxTime };
  }

  function project(point, camera, width, height) {
    const x = point.x - camera.x, y = point.y - camera.y, z = point.z - camera.z;
    const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw), cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
    const rx = x * cy - z * sy, rz = x * sy + z * cy;
    const ry = y * cp - rz * sp, depth = y * sp + rz * cp;
    const distance = camera.distance + depth;
    const scale = Math.min(width, height) * 1.28 / Math.max(80, distance);
    return { x: width / 2 + rx * scale, y: height / 2 + ry * scale, scale, depth, visible: distance > 80 };
  }

  function createScene(canvas, onSelect, onError) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas rendering is unavailable.');
    const stage = canvas.parentElement;
    const heading = stage.querySelector('.ge-heading'), controls = stage.querySelector('.ge-context');
    const footer = stage.querySelector('.ge-footer'), caption = stage.querySelector('.ge-scene-caption');
    const media = root.matchMedia('(prefers-reduced-motion: reduce)');
    const abort = new AbortController();
    const listen = (target, event, fn, extra = {}) => target.addEventListener(event, fn, { signal: abort.signal, ...extra });
    const home = () => ({ x: 0, y: 0, z: 0, yaw: -.12, pitch: .12, distance: 1850 });
    let camera = home(), fromCamera = { ...camera }, targetCamera = { ...camera };
    let graph = { nodes: [], relationships: [] }, state = {}, model, sprites = new Map(), screen = [];
    let frame = 0, start = 0, duration = 1450, width = 1, height = 1, disposed = false, paused = false;
    let topInset = 0, bottomInset = 0, labelFont = 16;
    let active = true, last = 0, slow = 0, quality = 1, hovered = null, moved = false;
    const pointers = new Map();
    const interaction = { at: 0 };
    let gesture = null;
    const curve = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - Math.min(55, Math.abs(a.x - b.x) * .12) });
    const pointOn = (a, b, control, t) => ({ x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * control.x + t * t * b.x,
      y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * control.y + t * t * b.y });
    function resize() {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, rect.width); height = Math.max(1, rect.height);
      stage.style.setProperty('--ge-heading-height', `${heading.offsetHeight}px`);
      stage.style.setProperty('--ge-footer-height', `${footer.offsetHeight}px`);
      const zoom = rect.width / Math.max(1, canvas.clientWidth);
      topInset = Math.max(0, controls.getBoundingClientRect().bottom - rect.top) + 12 * zoom;
      bottomInset = footer.getBoundingClientRect().height + caption.getBoundingClientRect().height + 32 * zoom;
      labelFont = Math.max(1, parseFloat(root.getComputedStyle(stage.querySelector('.ge-summary')).fontSize) * zoom);
      const ratio = Math.min(root.devicePixelRatio || 1, quality < .6 ? 1 : 2);
      canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      schedule();
    }
    function schedule() {
      if (!frame && !disposed && active && !document.hidden) frame = requestAnimationFrame(draw);
    }
    function interpolate(now) {
      const t = ease(clamp((now - start) / duration, 0, 1));
      for (const key of Object.keys(camera)) camera[key] = fromCamera[key] + (targetCamera[key] - fromCamera[key]) * t;
      for (const sprite of sprites.values()) {
        for (const key of ['x', 'y', 'z', 'opacity', 'radius']) {
          sprite.current[key] = sprite.from[key] + (sprite.target[key] - sprite.from[key]) * t;
        }
      }
      return t;
    }
    function cameraTo(next, milliseconds = 1450) {
      interpolate(performance.now());
      for (const sprite of sprites.values()) sprite.from = { ...sprite.current };
      fromCamera = { ...camera }; targetCamera = { ...camera, ...next };
      start = performance.now(); duration = media.matches ? 1 : milliseconds;
      schedule();
    }
    function update(nextGraph, nextState, preserveCamera = false) {
      const now = performance.now();
      interpolate(now);
      graph = nextGraph; state = nextState; model = layout(graph, state);
      const present = new Set(graph.nodes.map(node => node.id));
      for (const node of graph.nodes) {
        const target = model.positions.get(node.id);
        const existing = sprites.get(node.id);
        const origin = existing?.current || (state.originId && sprites.get(state.originId)?.current)
          || (state.selected && sprites.get(state.selected)?.current)
          || { ...target, x: target.x * .4, y: target.y * .4, z: target.z + 300, opacity: 0, radius: 0 };
        sprites.set(node.id, { node, from: { ...origin }, current: { ...origin }, target });
      }
      for (const [id, sprite] of sprites) if (!present.has(id)) {
        sprite.from = { ...sprite.current }; sprite.target = { ...sprite.current, opacity: 0, radius: 0 };
      }
      fromCamera = { ...camera };
      const extent = Math.max(850, ...[...model.positions.values()].filter(p => p.opacity > .2)
        .map(p => Math.hypot(p.x, p.y * 1.2, p.z * .5)));
      targetCamera = preserveCamera ? { ...targetCamera } : { ...home(), distance: Math.max(1400, extent * (width < 600 ? 2.6 : 2.05)),
        pitch: state.view === 'timeline' ? -.07 : state.view === 'provenance' ? .06 : .12,
        yaw: state.view === 'paths' || state.view === 'timeline' ? 0 : -.12 };
      start = now; duration = media.matches ? 1 : 1450;
      schedule();
      return model;
    }
    function draw(now) {
      frame = 0;
      if (disposed || !active) return;
      try {
        const t = interpolate(now);
        if (last && now - last > 28) slow++; else slow = Math.max(0, slow - 1);
        if (slow > 30 && quality > .45) { quality -= .2; slow = 0; resize(); }
        last = now;
        context.clearRect(0, 0, width, height);
        const glow = context.createRadialGradient(width * .46, height * .42, 0, width * .5, height * .5, width * .65);
        glow.addColorStop(0, '#112336'); glow.addColorStop(.52, '#0b1325'); glow.addColorStop(1, '#060b15');
        context.fillStyle = glow; context.fillRect(0, 0, width, height);
        const idle = !paused && !media.matches && t === 1;
        const renderCamera = { ...camera, yaw: camera.yaw + (idle && now - interaction.at > 5000 ? Math.sin(now / 22000) * .022 : 0) };
        const viewportWidth = Math.max(120, width - (width < 600 ? 32 : 60));
        const viewportHeight = Math.max(80, height - topInset - bottomInset);
        const renderPoint = point => {
          const p = project(point, renderCamera, viewportWidth, viewportHeight);
          return { ...p, x: p.x + (width - viewportWidth) / 2, y: p.y + topInset };
        };
        for (let i = 0; i < Math.round(115 * quality); i++) {
          const star = project({ x: (seed(`star-x${i}`) - .5) * 5000,
            y: (seed(`star-y${i}`) - .5) * 3300, z: seed(`star-z${i}`) * 2200 }, renderCamera, width, height);
          if (!star.visible) continue;
          context.fillStyle = `rgba(150,180,215,${.12 + seed(i) * .22})`;
          context.fillRect(star.x, star.y, 1, 1);
        }
        const points = new Map();
        screen = [];
        for (const [id, sprite] of sprites) {
          const p = renderPoint(sprite.current);
          points.set(id, { ...p, sprite });
        }
        const pathEdges = new Set(state.path?.relationships || []);
        const route = state.path?.entities || [];
        const drawEdge = (a, b, tone, opacity, pulse, phase = 0, evidence = 'observed', weight = 1) => {
          if (!a?.visible || !b?.visible || opacity < .015) return;
          const control = curve(a, b);
          context.beginPath(); context.moveTo(a.x, a.y); context.quadraticCurveTo(control.x, control.y, b.x, b.y);
          context.globalAlpha = opacity; context.strokeStyle = tone;
          context.lineWidth = pulse ? 1.6 : .7 + Math.min(1.6, Math.log2(Math.max(1, weight)) * .24);
          context.setLineDash(evidence === 'derived' ? [7, 4] : evidence === 'inferred' ? [2, 5] : evidence === 'unknown' ? [1, 8] : []);
          context.stroke(); context.setLineDash([]);
          if (pulse && !media.matches && !paused && quality > .5) {
            const p = pointOn(a, b, control, ((now / 3200 + phase) % 1));
            context.globalAlpha = opacity * .95; context.fillStyle = tone;
            context.beginPath(); context.arc(p.x, p.y, 2.2, 0, Math.PI * 2); context.fill();
          }
          context.globalAlpha = 1;
        };
        if (state.view === 'timeline' && model?.minTime) {
          const lanes = [...new Set(graph.nodes.filter(node => !node.aggregate).map(node => node.type || 'Unclassified'))].sort();
          for (let lane = 0; lane < lanes.length; lane++) {
            context.beginPath();
            for (let step = 0; step <= 40; step++) {
              const t = step / 40, p = renderPoint({ x: (t - .5) * 1200,
                y: Math.sin(t * Math.PI) * -190 + lane * 38 - lanes.length * 19, z: Math.cos(t * Math.PI) * 240 });
              if (!step) context.moveTo(p.x, p.y); else context.lineTo(p.x, p.y);
            }
            context.strokeStyle = color(lanes[lane]); context.globalAlpha = .14 * t; context.lineWidth = 1; context.stroke();
            const label = renderPoint({ x: -660, y: lane * 38 - lanes.length * 19, z: 240 });
            context.textAlign = 'right'; context.fillStyle = color(lanes[lane]); context.font = `${labelFont}px system-ui`; context.globalAlpha = .65 * t;
            context.fillText(lanes[lane], label.x, label.y);
          }
          context.globalAlpha = 1;
        }
        const orderedEdges = [...graph.relationships].sort((a, b) =>
          Number(b.source === state.selected || b.target === state.selected) - Number(a.source === state.selected || a.target === state.selected));
        orderedEdges.forEach((edge, index) => {
          const a = points.get(edge.source), b = points.get(edge.target);
          if (!a || !b) return;
          const focused = edge.source === state.selected || edge.target === state.selected;
          const routeIndex = Math.min(...[route.indexOf(edge.source), route.indexOf(edge.target)].filter(index => index >= 0));
          const onPath = pathEdges.has(edgeId(edge)) || pathEdges.has(edge.observation_id);
          if (quality < .7 && !focused && !onPath && index % 2) return;
          const filtered = (!state.predicate || edge.predicate === state.predicate)
            && (!state.source || edge.source_system === state.source);
          const opacity = Math.min(a.sprite.current.opacity, b.sprite.current.opacity)
            * (onPath ? .9 * clamp((now - start) / 1450 * route.length - Math.max(0, routeIndex), .1, 1) : focused ? .65 : .17)
            * (filtered ? 1 : .08);
          const reverse = onPath && route.indexOf(edge.source) > route.indexOf(edge.target);
          drawEdge(reverse ? b : a, reverse ? a : b, state.view === 'provenance' ? color(edge.source_system || 'unknown') : onPath ? '#a9efff' : '#7499b8',
            opacity, onPath || (focused && state.view === 'neighborhood'), seed(edgeId(edge)),
            edge.predicate === 'aggregate' ? 'aggregate' : edge.evidence_class || edge.derivation_status || 'unknown', edge.count || 1);
        });
        for (const reference of model?.references || []) {
          const p = renderPoint(reference);
          const supported = new Set();
          for (const edge of graph.relationships) if (evidenceSources(edge).includes(reference.name)) {
            supported.add(edge.source); supported.add(edge.target);
          }
          for (const node of graph.nodes) if (!node.aggregate && node.source_system === reference.name) supported.add(node.id);
          for (const id of supported) {
            const target = points.get(id);
            drawEdge(p, target, reference.color, .3 * (target?.sprite.current.opacity || 0), true, seed(id));
          }
          context.strokeStyle = reference.color; context.lineWidth = 1.5;
          context.strokeRect(p.x - 6, p.y - 6, 12, 12);
          context.fillStyle = reference.color; context.font = `${labelFont}px system-ui`; context.textAlign = 'center';
          context.fillText(reference.name, p.x, p.y - 18);
          screen.push({ ...p, id: reference.id, radius: 16, reference: reference.name });
        }
        const visible = [...points.values()].filter(p => p.visible && p.sprite.current.opacity > .02
          && p.x > -80 && p.x < width + 80 && p.y > -80 && p.y < height + 80).sort((a, b) => b.depth - a.depth);
        for (const p of visible) {
          const { node, current, target } = p.sprite;
          const radius = clamp(current.radius * p.scale, node.aggregate ? 9 : 2.5, node.aggregate ? 42 : 20);
          const selected = node.id === state.selected, over = hovered === node.id;
          context.globalAlpha = current.opacity * clamp(1.25 - p.depth / 2200, .28, 1);
          if (node.aggregate) {
            const density = Math.min(64, node.count);
            for (let i = 0; i < density; i++) {
              const phase = seed(`${node.id}:member:${i}`) * Math.PI * 2;
              const spread = 26 + Math.sqrt(seed(`${i}:${node.id}`)) * 95;
              const orbit = idle ? now / 95000 * (i % 2 ? 1 : -1) : 0;
              const member = renderPoint({ x: current.x + Math.cos(phase + orbit) * spread,
                y: current.y + Math.sin(phase + orbit) * spread * .64,
                z: current.z + (seed(`${i}:depth`) - .5) * 90 });
              context.fillStyle = target.color; context.globalAlpha = current.opacity * .38;
              context.beginPath(); context.arc(member.x, member.y, Math.max(.8, 1.7 * member.scale), 0, Math.PI * 2); context.fill();
            }
            context.globalAlpha = current.opacity;
          }
          const halo = context.createRadialGradient(p.x, p.y, 0, p.x, p.y, radius * (selected ? 5 : 3.3));
          halo.addColorStop(0, `${target.color}55`); halo.addColorStop(1, `${target.color}00`);
          context.fillStyle = halo; context.beginPath(); context.arc(p.x, p.y, radius * (selected ? 5 : 3.3), 0, Math.PI * 2); context.fill();
          context.fillStyle = target.color; context.strokeStyle = target.color; context.lineWidth = selected || over ? 2 : 1;
          context.beginPath();
          const evidence = node.evidence_class || node.derivation_status || 'unknown';
          if (['derived', 'inferred'].includes(evidence)) {
            context.moveTo(p.x, p.y - radius); context.lineTo(p.x + radius, p.y);
            context.lineTo(p.x, p.y + radius); context.lineTo(p.x - radius, p.y); context.closePath();
          } else context.arc(p.x, p.y, radius, 0, Math.PI * 2);
          if (node.aggregate) { context.globalAlpha *= .36; context.fill(); context.globalAlpha = current.opacity; context.stroke(); }
          else if (evidence === 'unknown' || evidence === 'inferred') {
            if (evidence === 'inferred') context.setLineDash([2, 3]);
            context.stroke(); context.setLineDash([]);
          }
          else context.fill();
          if (evidence === 'confirmed') {
            context.beginPath(); context.arc(p.x, p.y, radius + 3, 0, Math.PI * 2); context.stroke();
          }
          if (node.retracted || evidence === 'retracted') {
            context.beginPath(); context.moveTo(p.x - radius - 3, p.y + radius); context.lineTo(p.x + radius + 3, p.y - radius); context.stroke();
          }
          if (selected || over || node.stale) {
            context.beginPath(); context.arc(p.x, p.y, radius + 5, 0, Math.PI * 2);
            context.strokeStyle = node.stale ? '#d2b88a' : '#e5faff'; context.stroke();
          }
          screen.push({ ...p, id: node.id, radius: Math.max(radius + 7, 15) });
        }
        const labels = [], selectedPoint = points.get(state.selected);
        const labelOrder = [...visible].sort((a, b) =>
          Number(b.sprite.node.id === state.selected || b.sprite.node.id === hovered) - Number(a.sprite.node.id === state.selected || a.sprite.node.id === hovered)
          || Number(b.sprite.node.aggregate) - Number(a.sprite.node.aggregate)
          || b.sprite.current.radius - a.sprite.current.radius);
        let labelCount = 0;
        for (const p of labelOrder) {
          const { node, current, target } = p.sprite;
          const focus = node.id === state.selected || node.id === hovered;
          if (current.opacity < .3 || (!focus && labelCount >= Math.round((width < 600 ? 12 : 25) * quality))) continue;
          const text = name(node), label = text.length > 32 ? text.slice(0, 30) + '...' : text;
          context.font = `${labelFont}px system-ui`;
          const captionWidth = node.aggregate || focus ? context.measureText(target.caption || node.type || 'Entity').width : 0;
          context.font = `${focus || node.aggregate ? 600 : 400} ${labelFont}px system-ui`;
          const w = Math.max(context.measureText(label).width, captionWidth) + 12;
          const h = (node.aggregate || focus ? 2 : 1) * (labelFont + 6);
          const labelX = clamp(p.x, w / 2 + 12, Math.max(w / 2 + 12, width - w / 2 - 12));
          const box = { x: labelX - w / 2, y: p.y + clamp(current.radius * p.scale, 3, 42) + 9, w, h };
          if (!focus && labels.some(b => box.x < b.x + b.w && box.x + box.w > b.x && box.y < b.y + b.h && box.y + box.h > b.y)) continue;
          if (!focus && selectedPoint && Math.abs(p.x - selectedPoint.x) < 70 && Math.abs(p.y - selectedPoint.y) < 50) continue;
          labels.push(box); labelCount++;
          context.globalAlpha = current.opacity * (focus ? 1 : .78) * clamp(t * 1.4, .15, 1);
          context.textAlign = 'center'; context.fillStyle = '#d5e6f4';
          context.fillText(label, labelX, box.y + labelFont);
          if (node.aggregate || focus) {
            context.font = `${labelFont}px system-ui`; context.fillStyle = '#91abc3';
            context.fillText(target.caption || node.type || 'Entity', labelX, box.y + labelFont * 2 + 6);
          }
        }
        context.globalAlpha = 1;
        if (state.view === 'timeline' && model?.minTime) {
          const axisY = Math.max(topInset + labelFont, height - bottomInset);
          context.textAlign = 'left'; context.font = `${labelFont}px system-ui`; context.fillStyle = '#99b1c8';
          context.fillText(new Date(model.minTime).toLocaleDateString(), 22, axisY);
          context.textAlign = 'right'; context.fillText(new Date(model.maxTime).toLocaleDateString(), width - 22, axisY);
        }
        canvas.dataset.perspective = state.view || 'universe';
        canvas.dataset.morphing = String(t < 1);
        canvas.dataset.rendered = String(visible.length);
        canvas.dataset.selected = state.selected || '';
        if (t === 1) for (const [id, sprite] of sprites) if (sprite.target.opacity === 0) sprites.delete(id);
        if (t < 1 || idle) schedule();
      } catch (error) {
        paused = true; onError(error);
      }
    }
    function hit(event) {
      const rect = canvas.getBoundingClientRect(), x = event.clientX - rect.left, y = event.clientY - rect.top;
      return [...screen].reverse().find(p => Math.hypot(p.x - x, p.y - y) < p.radius);
    }
    function directCamera(next) {
      cameraTo(next, 1);
    }
    listen(canvas, 'pointerdown', event => {
      interaction.at = performance.now();
      canvas.focus({ preventScroll: true }); canvas.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      moved = false; gesture = { x: event.clientX, y: event.clientY, camera: { ...camera } };
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()]; gesture.pinch = Math.hypot(a.x - b.x, a.y - b.y);
      }
    });
    listen(canvas, 'pointermove', event => {
      if (!pointers.has(event.pointerId)) {
        const point = hit(event); hovered = point?.id || null;
        canvas.style.cursor = hovered ? 'pointer' : 'grab'; schedule(); return;
      }
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
      if (Math.hypot(dx, dy) > 5) moved = true;
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (gesture.pinch) directCamera({ distance: clamp(gesture.camera.distance * gesture.pinch / Math.max(1, distance), 350, 8000) });
      } else if (event.shiftKey || event.buttons === 2) {
        directCamera({ x: gesture.camera.x - dx * camera.distance / width, y: gesture.camera.y - dy * camera.distance / width });
      } else directCamera({ yaw: gesture.camera.yaw + dx * .005, pitch: clamp(gesture.camera.pitch + dy * .004, -1.2, 1.2) });
    });
    listen(canvas, 'pointerup', event => {
      const wasMulti = pointers.size > 1;
      pointers.delete(event.pointerId);
      if (!moved && !wasMulti) { const point = hit(event); if (point) onSelect(point.reference ? { source: point.reference } : { id: point.id }); }
      if (pointers.size) { moved = true; const p = [...pointers.values()][0]; gesture = { ...p, camera: { ...camera } }; }
    });
    listen(canvas, 'pointercancel', event => { pointers.delete(event.pointerId); moved = true; });
    listen(canvas, 'contextmenu', event => event.preventDefault());
    listen(canvas, 'wheel', event => {
      event.preventDefault(); interaction.at = performance.now();
      cameraTo({ distance: clamp(targetCamera.distance * Math.exp(event.deltaY * .001), 350, 8000) }, 180);
      const point = hit(event), node = point && sprites.get(point.id)?.node;
      if (targetCamera.distance < 850 && node?.aggregate) onSelect({ id: node.id });
    }, { passive: false });
    listen(canvas, 'keydown', event => {
      const changes = { ArrowLeft: { yaw: targetCamera.yaw - .12 }, ArrowRight: { yaw: targetCamera.yaw + .12 },
        ArrowUp: { pitch: clamp(targetCamera.pitch - .1, -1.2, 1.2) }, ArrowDown: { pitch: clamp(targetCamera.pitch + .1, -1.2, 1.2) },
        '+': { distance: targetCamera.distance * .85 }, '=': { distance: targetCamera.distance * .85 },
        '-': { distance: targetCamera.distance * 1.15 }, Home: home() };
      if (changes[event.key]) { event.preventDefault(); cameraTo(changes[event.key], 240); }
    });
    listen(media, 'change', () => { if (media.matches) duration = 1; schedule(); });
    listen(document, 'visibilitychange', () => { last = 0; schedule(); });
    const resizeObserver = new ResizeObserver(resize);
    [canvas, heading, controls, footer, caption].forEach(element => resizeObserver.observe(element));
    const intersectionObserver = new IntersectionObserver(entries => {
      active = entries[0].isIntersecting; last = 0; if (active) schedule();
    }); intersectionObserver.observe(canvas);
    resize();
    return {
      update, model: () => model,
      focus(id) { const p = model?.positions.get(id); if (p) cameraTo({ x: p.x + 85, y: p.y, z: p.z, distance: 1050 }); },
      camera: () => ({ ...targetCamera }),
      restore: saved => cameraTo(saved),
      fit() { update(graph, state); },
      zoom(factor) { cameraTo({ distance: clamp(targetCamera.distance * factor, 350, 8000) }, 300); },
      pause(value) { paused = value; schedule(); },
      destroy() { disposed = true; cancelAnimationFrame(frame); abort.abort(); resizeObserver.disconnect(); intersectionObserver.disconnect(); },
    };
  }

  function mount(host, options = {}) {
    if (options.signal?.aborted) return () => {};
    const abort = new AbortController(), signal = abort.signal;
    const listen = (target, event, fn) => target.addEventListener(event, fn, { signal });
    let overview, scene, disposed = false, graph = { nodes: [], relationships: [] };
    let selected = null, view = 'universe', level = 'landscape', domain = null, subdomain = null;
    let hops = 2, direction = 'any', predicate = '', source = '', timeKind = 'observed_at', timeEnd = 1;
    let pathStart = null, pathEnd = null, paths = [], pathIndex = 0, searchTarget = 'selection', searchResults = [];
    let searchIndex = -1, searchTimer, searchController, detailController, viewController, refreshController, searchScope = false;
    let paused = false, health = null, history = [], forward = [], recent = [];
    let neighborhoodOffset = null, domainLoading = false, originId = null;
    const nodeCache = new Map(), edgeCache = new Map();
    host.classList.add('arch-graph-explorer');
    host.innerHTML = `<section class="ge-shell${options.compact ? ' ge-shell--widget' : ''}" aria-label="Graph Explorer">`
      + '<div class="ge-stage"><canvas class="ge-canvas" tabindex="0" role="img" aria-label="Interactive knowledge graph. Arrow keys orbit; plus and minus zoom. Use Browse nodes for keyboard entity navigation."></canvas>'
      + '<header class="ge-heading"><div><p class="ge-eyebrow">KEEPER / KNOWLEDGE LANDSCAPE</p><h2>Graph Explorer</h2>'
      + '<p class="ge-summary" data-ge-summary>Loading graph...</p></div>'
      + '<div class="ge-tools" role="toolbar" aria-label="Graph navigation">'
      + icon('search', '&#9906;', 'Search entities /') + icon('back', '&#8592;', 'Back', 'disabled')
      + icon('forward', '&#8594;', 'Forward', 'disabled') + icon('home', '&#8962;', 'Landscape')
      + icon('fit', '&#8982;', 'Fit graph') + '<details class="ge-tools-menu"><summary aria-label="More graph controls" title="More graph controls">&#8943;</summary><div>'
      + icon('zoom-in', '+', 'Zoom in') + icon('zoom-out', '&#8722;', 'Zoom out')
      + icon('pause', '&#8545;', 'Pause motion', 'aria-pressed="false"')
      + icon('refresh', '&#8635;', 'Refresh snapshot') + icon('fullscreen', '&#9974;', 'Fullscreen')
      + '</div></details></div></header>'
      + '<nav class="ge-breadcrumb" aria-label="Graph scope"><button data-ge-action="home" type="button">Landscape</button><span data-ge-location></span></nav>'
      + '<div class="ge-search-overlay" hidden>'
      + '<div class="ge-search-line"><span aria-hidden="true">&#9906;</span><input type="search" data-ge-search aria-label="Search authorized graph entities" role="combobox" aria-expanded="false" aria-autocomplete="list" autocomplete="off" placeholder="Find an entity..." maxlength="120">'
      + icon('close-search', '&#215;', 'Close search') + '</div><div class="ge-results" role="listbox" aria-label="Entity results"></div>'
      + '<label class="ge-search-scope"><input type="checkbox" data-ge-search-scope> Within loaded scope</label>'
      + '<p class="ge-search-hint">Type to search &#183; &#8593;&#8595; navigate &#183; Enter to reveal</p></div>'
      + '<div class="ge-context" data-ge-context></div>'
      + '<aside class="ge-inspector" aria-label="Selected graph evidence" hidden></aside>'
      + '<div class="ge-scene-caption" data-ge-caption></div>'
      + '<footer class="ge-footer"><div class="ge-perspectives" role="tablist" aria-label="Graph perspectives">'
      + VIEWS.map(([key, title]) => `<button type="button" role="tab" data-ge-view="${key}" aria-selected="${key === view}" tabindex="${key === view ? 0 : -1}">${title}</button>`).join('')
      + '</div><div class="ge-footnote"><span data-ge-status role="status" aria-live="polite">Loading authenticated graph...</span>'
      + '<button data-ge-action="browse" type="button">Browse nodes</button><button data-ge-action="help" type="button">Controls</button></div></footer>'
      + '<div class="ge-sheet" data-ge-sheet hidden></div></div></section>';
    const stage = host.querySelector('.ge-stage'), canvas = host.querySelector('canvas');
    const status = host.querySelector('[data-ge-status]'), summary = host.querySelector('[data-ge-summary]');
    const inspector = host.querySelector('.ge-inspector'), context = host.querySelector('[data-ge-context]');
    const searchOverlay = host.querySelector('.ge-search-overlay'), searchInput = host.querySelector('[data-ge-search]');
    const results = host.querySelector('.ge-results'), sheet = host.querySelector('[data-ge-sheet]');
    const uid = `ge-${Math.random().toString(36).slice(2, 9)}`;
    results.id = `${uid}-results`; searchInput.setAttribute('aria-controls', results.id);
    const state = () => ({ view, selected, hops, direction, predicate, source, timeKind, timeEnd, originId, health, path: paths[pathIndex] });
    function message(text, error = false) { status.textContent = text; status.title = text; status.classList.toggle('is-error', error); }
    function rememberGraph(data) {
      for (const node of data.nodes || []) nodeCache.set(node.id, { ...nodeCache.get(node.id), ...node });
      for (const edge of data.relationships || []) edgeCache.set(edgeId(edge), { ...edgeCache.get(edgeId(edge)), ...edge });
    }
    function combine(data) {
      rememberGraph(data);
      const ids = new Set(graph.nodes.map(node => node.id));
      for (const node of data.nodes || []) ids.add(node.id);
      if (ids.size > 420) {
        const required = new Set([selected, ...(paths[pathIndex]?.entities || []), ...(data.nodes || []).map(node => node.id)]);
        const ranked = [...ids].sort((a, b) => Number(required.has(b)) - Number(required.has(a))
          || (nodeCache.get(b)?.degree || 0) - (nodeCache.get(a)?.degree || 0) || a.localeCompare(b));
        ids.clear(); ranked.slice(0, Math.max(420, required.size)).forEach(id => ids.add(id));
      }
      graph = { ...graph, nodes: [...ids].map(id => nodeCache.get(id)).filter(Boolean),
        relationships: [...edgeCache.values()].filter(edge => ids.has(edge.source) && ids.has(edge.target)) };
    }
    function recordsGraph(records) {
      const endpoints = new Map();
      for (const record of records) for (const side of ['source', 'target']) {
        const id = record[side]; if (!id) continue;
        const previous = nodeCache.get(id);
        endpoints.set(id, { ...previous, id, name: record[`${side}_name`] || previous?.name,
          type: record[`${side}_type`] || previous?.type,
          evidence_class: record[`${side}_evidence_class`] || previous?.evidence_class });
      }
      return { nodes: [...endpoints.values()], relationships: records };
    }
    async function request(path, body, requestSignal = signal) {
      const settings = { cache: 'no-store', credentials: 'same-origin', signal: requestSignal };
      let response;
      if (body === undefined) response = await fetch(API + path, settings);
      else {
        settings.method = 'POST'; settings.headers = { 'Content-Type': 'application/json' }; settings.body = JSON.stringify(body);
        if (root.snfxCsrfFetch) response = await root.snfxCsrfFetch(API + path, settings);
        else {
          let token = root.snfxCsrfToken?.();
          if (!token) {
            const csrfResponse = await fetch('/api/csrf', { ...settings, method: 'GET', body: undefined });
            const csrf = await csrfResponse.json();
            if (!csrfResponse.ok || !csrf.token) throw new Error('Could not obtain a CSRF token.');
            token = csrf.token;
          }
          settings.headers['X-CSRF-Token'] = token;
          response = await fetch(API + path, settings);
        }
      }
      let data;
      try { data = await response.json(); } catch { throw new Error('Graph Explorer returned an invalid response.'); }
      if (!response.ok) throw new Error(data.error || `Graph request failed (${response.status}).`);
      return data;
    }
    function checkpoint() {
      history.push({ view, selected, level, domain, subdomain, hops, direction, predicate, source, timeKind, timeEnd,
        graph, pathStart, pathEnd, paths, pathIndex, neighborhoodOffset, camera: scene.camera() });
      if (history.length > 40) history.shift();
      forward = []; updateHistory();
    }
    function updateHistory() {
      host.querySelector('[data-ge-action="back"]').disabled = !history.length;
      host.querySelector('[data-ge-action="forward"]').disabled = !forward.length;
    }
    function travel(from, to) {
      const saved = from.pop(); if (!saved) return;
      to.push({ ...state(), level, domain, subdomain, graph, pathStart, pathEnd, paths, pathIndex, neighborhoodOffset, camera: scene.camera() });
      ({ view, selected, level, domain, subdomain, hops, direction, predicate, source, timeKind, timeEnd,
        graph, pathStart, pathEnd, paths, pathIndex, neighborhoodOffset } = saved);
      detailController?.abort(); viewController?.abort();
      render(); scene.restore(saved.camera); updateHistory();
    }
    function render() {
      if (disposed) return;
      const model = scene.update(graph, state());
      host.querySelectorAll('[data-ge-view]').forEach(button => {
        const active = button.dataset.geView === view;
        button.setAttribute('aria-selected', String(active)); button.tabIndex = active ? 0 : -1;
      });
      host.querySelector('[data-ge-location]').textContent = [domain, subdomain, level === 'neighborhood' ? 'Neighbourhood' : ''].filter(Boolean).join(' / ');
      const aggregateCount = graph.nodes.filter(node => node.aggregate).length;
      const actualCount = graph.nodes.length - aggregateCount;
      const aggregateConnections = graph.relationships.filter(edge => edge.predicate === 'aggregate').length;
      const relationshipRecords = graph.relationships.length - aggregateConnections;
      const representedEntities = graph.nodes.filter(node => node.aggregate).reduce((total, node) => total + node.count, 0);
      const counts = overview?.counts;
      summary.textContent = counts ? `${counts.entities.toLocaleString()} entities · ${counts.relationships.toLocaleString()} Explorer relationship records`
        + ` · ${overview.timestamp_coverage?.timestamped ?? 'Unknown'} timestamped`
        + ` · ${overview.provenance_coverage?.sourced ?? 'Unknown'} sourced`
        + (counts.canonical ? ` · ${counts.canonical.relationships} canonical` : '') : 'Private Keeper graph';
      const caption = host.querySelector('[data-ge-caption]');
      const descriptions = {
        universe: level === 'landscape' ? 'What Athena knows' : domain || 'Connected knowledge',
        neighborhood: selected ? `Around ${name(nodeCache.get(selected) || {})}` : 'Select an entity to explore its neighbours',
        paths: paths.length ? `Route ${pathIndex + 1} of ${paths.length}` : 'Choose two entities. Follow their connection.',
        timeline: model.minTime ? 'Knowledge unfolded in time' : 'Timeline unavailable for this scope',
        provenance: model.references.length ? 'Follow the evidence to its source' : 'Provenance incomplete in this scope',
        health: 'Structure, not a health score',
      };
      caption.innerHTML = `<strong>${escape(descriptions[view])}</strong><span>`
        + (actualCount ? `${actualCount} loaded entities · ${relationshipRecords} visual entity edges${aggregateCount ? ` · ${aggregateCount} context aggregates` : ''}`
          : `${aggregateCount} aggregates · ${representedEntities} represented entities · ${aggregateConnections} bundled connections`)
        + `${graph.truncated ? ' · bounded result' : ''}</span>`;
      renderContext(model); renderInspector();
    }
    function selectOptions(values, selectedValue, first) {
      return `<option value="">${first}</option>` + values.map(value =>
        `<option value="${escape(value)}"${value === selectedValue ? ' selected' : ''}>${escape(value)}</option>`).join('');
    }
    function renderContext(model) {
      const types = [...new Set(graph.relationships.map(edge => edge.predicate).filter(value => value && value !== 'aggregate'))].sort();
      const sources = [...new Set(graph.relationships.map(edge => edge.source_system).filter(Boolean))].sort();
      if (view === 'neighborhood') context.innerHTML = '<div class="ge-chips">'
        + `<button data-ge-action="hops" type="button" aria-pressed="${hops === 2}">${hops === 1 ? 'One hop' : 'Two hops'}</button>`
        + '<label><span class="ge-sr">Relationship direction</span><select data-ge-filter="direction">'
        + [['any', 'Both directions'], ['in', 'Inbound'], ['out', 'Outbound']].map(([value, title]) =>
          `<option value="${value}"${direction === value ? ' selected' : ''}>${title}</option>`).join('') + '</select></label>'
        + `<label><span class="ge-sr">Relationship type</span><select data-ge-filter="predicate">${selectOptions(types, predicate, 'All relationships')}</select></label>`
        + `<label><span class="ge-sr">Evidence source</span><select data-ge-filter="source">${selectOptions(sources, source, 'All sources')}</select></label>`
        + `<button data-ge-action="more" type="button"${neighborhoodOffset === null ? ' disabled' : ''}>Show more</button></div>`;
      else if (view === 'paths') context.innerHTML = '<div class="ge-path-controls">'
        + `<button data-ge-action="path-start" type="button" title="Search path source">From: ${escape(pathStart ? name(pathStart) : 'Choose source')}</button>`
        + (pathStart ? icon('clear-start', '&#215;', 'Clear path source') : '')
        + icon('swap', '&#8644;', 'Swap path endpoints')
        + `<button data-ge-action="path-end" type="button" title="Search path destination">To: ${escape(pathEnd ? name(pathEnd) : 'Choose destination')}</button>`
        + (pathEnd ? icon('clear-end', '&#215;', 'Clear path destination') : '')
        + icon('clear-path', '&#215;', 'Clear path')
        + '<label><span class="ge-sr">Path direction</span><select data-ge-filter="direction">'
        + [['any', 'Any direction'], ['out', 'Source to destination'], ['in', 'Destination to source']].map(([value, title]) =>
          `<option value="${value}"${value === direction ? ' selected' : ''}>${title}</option>`).join('') + '</select></label>'
        + '<button data-ge-action="find-paths" type="button">Trace path</button>'
        + (paths.length > 1 ? `<label>Route <select data-ge-filter="route">${paths.map((path, i) =>
          `<option value="${i}"${i === pathIndex ? ' selected' : ''}>${i + 1} · ${path.relationships.length} hops</option>`).join('')}</select></label>` : '') + '</div>';
      else if (view === 'timeline') context.innerHTML = '<div class="ge-chips"><label>Time '
        + `<select data-ge-filter="timeKind">${['observed_at', 'recorded_at', 'valid_from', 'valid_until', 'created_at', 'updated_at']
          .filter(kind => kind === timeKind || graph.relationships.some(edge => timeOf(edge, kind) !== null) || graph.nodes.some(node => timeOf(node, kind) !== null))
          .map(kind => `<option value="${kind}"${kind === timeKind ? ' selected' : ''}>${kind.replace(/_/g, ' ')}</option>`).join('')}</select></label>`
        + `<label class="ge-time-range">Through <input data-ge-time type="range" min="0" max="100" value="${timeEnd * 100}" aria-label="Timeline cutoff"></label>`
        + `<span>${model.maxTime ? new Date(model.minTime + (model.maxTime - model.minTime) * timeEnd).toLocaleDateString() : 'No dates'}</span>`
        + '<button type="button" data-ge-action="time-details">Dates &amp; evidence</button></div>';
      else if (view === 'provenance') context.innerHTML = '<div class="ge-chips">'
        + `<label>Source <select data-ge-filter="source">${selectOptions(sources, source, 'All sources')}</select></label>`
        + '<span>Travel traces lineage, not live traffic</span></div>';
      else if (view === 'health') {
        const orphans = graph.nodes.filter(node => !model.topology.degree.get(node.id) && !node.aggregate).length;
        const stale = graph.nodes.filter(node => node.stale).length;
        context.innerHTML = '<div class="ge-chips ge-findings"><span>Loaded scope</span>'
          + `<button type="button" data-ge-finding="components">${model.topology.components.length} disconnected regions</button>`
          + `<button type="button" data-ge-finding="orphans">${orphans} isolated entities</button>`
          + `<button type="button" data-ge-finding="stale">${stale} stale entities</button>`
          + (health?.findings || []).map((finding, i) => `<button type="button" data-ge-health="${i}">${escape((finding.key || finding.type || 'Finding').replace(/_/g, ' '))}: ${escape(finding.count ?? finding.nodes?.length ?? finding.groups?.length ?? finding.status ?? 'unknown')}${finding.truncated ? '+' : ''}</button>`).join('')
          + '</div>';
      } else context.innerHTML = level === 'landscape' ? '<div class="ge-chips"><span>Explore a domain to reveal its structure</span>'
        + '<span>Circle: stored · Diamond: derived · Outline: unknown</span></div>'
        : '<div class="ge-chips"><span>Anchors ranked by degree in the selected scope</span></div>';
    }
    function renderInspector() {
      const node = nodeCache.get(selected);
      if (!node || node.aggregate) { inspector.hidden = true; return; }
      const connected = graph.relationships.filter(edge => edge.source === selected || edge.target === selected);
      const sources = [...new Set(connected.map(edge => edge.source_system).filter(Boolean))];
      inspector.hidden = false;
      inspector.innerHTML = '<header><span class="ge-eyebrow">SELECTED KNOWLEDGE</span>'
        + icon('close-inspector', '&#215;', 'Close inspector') + '</header>'
        + `<h3>${escape(name(node))}</h3><p class="ge-node-type">${escape(node.type || 'Unclassified')}</p>`
        + `<p>${escape(node.description || 'Projected knowledge record.')}</p>`
        + `<p>${connected.length} relationship records in loaded scope</p>`
        + '<div class="ge-inspector-actions"><button data-ge-action="neighbors" type="button">Show neighbours</button>'
        + icon('set-start', '&#8614;', 'Use selection as path source')
        + icon('set-end', '&#8612;', 'Use selection as path destination')
        + '<button data-ge-action="ask-frost" type="button">Ask Frost</button></div>'
        + `<dl><dt>Evidence</dt><dd>${escape(node.evidence_class || node.derivation_status || 'Not classified')}</dd>`
        + `<dt>Known from</dt><dd>${escape(sources.join(', ') || sourceOf(node))}</dd>`
        + `<dt>Projection</dt><dd>${node.stale ? 'Stale' : 'Stored'} · Sync ${escape(overview?.sync?.status || 'unknown')}</dd></dl>`
        + '<details><summary>Relationships &amp; evidence</summary>'
        + connected.map(edge => `<button class="ge-evidence" type="button" data-ge-edge="${escape(edgeId(edge))}"><strong>${escape(edge.predicate || 'Unclassified relationship')}</strong>`
          + `<span>${escape(name(nodeCache.get(edge.source === selected ? edge.target : edge.source) || {}))}</span>`
          + `<small>${escape(edge.source_system || 'Source unknown')} · ${escape(edge.observed_at || 'Date unknown')}</small></button>`).join('')
        + '</details><details><summary>Technical details</summary>'
        + `<p>Entity ID: ${escape(node.id)}</p><p>Canonical source: ${escape(node.canonical_source || sourceOf(node))}</p>`
        + `<p>Revision: ${escape(node.revision || overview?.sync?.revision || 'Unknown')}</p></details>`;
    }
    function openSearch(target = 'selection') {
      searchTarget = target; searchOverlay.hidden = false;
      searchInput.placeholder = target === 'selection' ? 'Find an entity...' : `Find path ${target}...`;
      searchInput.focus(); if (!searchInput.value) showSearch(recent);
    }
    function closeSearch() {
      searchController?.abort(); clearTimeout(searchTimer);
      searchOverlay.hidden = true; searchInput.setAttribute('aria-expanded', 'false'); canvas.focus({ preventScroll: true });
    }
    function showSearch(items, text = '') {
      searchResults = items; searchIndex = -1; searchInput.removeAttribute('aria-activedescendant');
      results.innerHTML = items.map((node, i) => `<button type="button" role="option" aria-selected="false" id="${uid}-result-${i}" data-ge-result="${i}">`
        + `<span class="ge-result-dot" style="--ge-source:${color(node.type || '')}" aria-hidden="true"></span><span><strong>${escape(name(node))}</strong>`
        + `<small>${escape(node.type || 'Unclassified')} · ${escape(node.namespace || sourceOf(node))}</small></span><span aria-hidden="true">&#8599;</span></button>`).join('')
        + (text ? `<p role="status">${escape(text)}</p>` : '');
      searchInput.setAttribute('aria-expanded', String(items.length > 0));
    }
    async function search() {
      const query = searchInput.value.trim(); searchController?.abort();
      if (!query) { showSearch(recent); return; }
      const controller = new AbortController(); searchController = controller;
      showSearch([], 'Searching...');
      try {
        const data = await request('/search', { query, limit: 16 }, controller.signal);
        if (searchController === controller && !controller.signal.aborted) {
          const matches = searchScope ? data.results.filter(node => graph.nodes.some(visible => visible.id === node.id)) : data.results;
          showSearch(matches, data.truncated || searchScope ? 'Bounded search' + (searchScope ? ' within loaded entities' : '') + '. Refine your query for more matches.' : matches.length ? '' : 'No matching entities.');
        }
      } catch (error) { if (error.name !== 'AbortError') showSearch([], `Search failed: ${error.message}`); }
    }
    async function chooseResult(index) {
      const node = searchResults[index]; if (!node) return;
      nodeCache.set(node.id, { ...nodeCache.get(node.id), ...node });
      recent = [node, ...recent.filter(item => item.id !== node.id)].slice(0, 8);
      if (searchTarget === 'start') { checkpoint(); pathStart = node; paths = []; closeSearch(); render(); return; }
      if (searchTarget === 'end') { checkpoint(); pathEnd = node; paths = []; closeSearch(); render(); return; }
      closeSearch(); await selectNode(node.id, true);
    }
    async function loadNeighborhood(id, save = true, append = false) {
      if (save) checkpoint();
      detailController?.abort(); const controller = new AbortController(); detailController = controller;
      message('Loading connected evidence...');
      try {
        const data = await request('/neighborhood', { entity_id: id, depth: hops,
          direction: direction === 'in' ? 'incoming' : direction === 'out' ? 'outgoing' : 'any',
          ...(predicate ? { predicate } : {}), ...(source ? { source } : {}),
          limit: 100, offset: append ? neighborhoodOffset || 0 : 0 }, controller.signal);
        if (controller.signal.aborted || selected !== id) return;
        neighborhoodOffset = Number.isSafeInteger(data.next_offset) ? data.next_offset : null;
        combine(data); level = 'neighborhood';
        render(); message(`${data.relationships.length} loaded relationship records · ${data.truncated ? 'bounded neighbourhood; use Show more' : `${hops} hop scope`}`);
      } catch (error) { if (error.name !== 'AbortError') message(`Neighbourhood failed: ${error.message}`, true); }
    }
    async function selectNode(id, fromSearch = false) {
      const node = nodeCache.get(id); if (!node) return;
      if (node.aggregate) { await enterDomain(node); return; }
      checkpoint(); selected = id; neighborhoodOffset = null; originId = null;
      if (view === 'paths') {
        if (!pathStart) pathStart = node; else pathEnd = node;
        paths = [];
        render(); scene.focus(id); return;
      }
      if (fromSearch || view === 'universe') { view = 'neighborhood'; render(); await loadNeighborhood(id, false); }
      else if (view === 'neighborhood') { render(); await loadNeighborhood(id, false); }
      else { render(); scene.focus(id); if (view === 'provenance') void loadPerspective(); }
    }
    function aggregateGraph(data) {
      return { ...data, nodes: data.aggregates.map(node => ({ ...node, aggregate: true })),
        relationships: data.relationships.map(edge => ({ ...edge, predicate: 'aggregate',
          observation_id: `aggregate:${edge.source}:${edge.target}` })) };
    }
    async function enterDomain(node) {
      if (domainLoading) return;
      domainLoading = true;
      checkpoint(); viewController?.abort(); const controller = new AbortController(); viewController = controller;
      message(`Opening ${name(node)}...`);
      try {
        const isDomain = node.dimension === 'type';
        const data = await request(isDomain ? '/landscape' : '/universe', isDomain
          ? { dimension: 'source', type: node.value }
          : { limit: 100, include_stale: false, ...(domain ? { type: domain } : {}), source: node.value }, controller.signal);
        if (controller.signal.aborted) return;
        originId = node.id;
        if (isDomain) { domain = node.value; subdomain = null; level = 'domain'; graph = aggregateGraph(data); }
        else { subdomain = node.value; level = 'entity'; graph = data; }
        view = 'universe'; selected = null;
        rememberGraph(graph); render();
        message(isDomain ? `${data.aggregates.length} source subclusters in ${domain}`
          : `${data.nodes.length} degree-ranked entities${data.truncated ? ' · bounded result' : ''}`);
      } catch (error) { if (error.name !== 'AbortError') message(`Domain failed: ${error.message}`, true); }
      finally { domainLoading = false; }
    }
    async function loadPerspective() {
      viewController?.abort(); const controller = new AbortController(); viewController = controller;
      try {
        if (view === 'neighborhood' && selected) { await loadNeighborhood(selected, false); return; }
        if (view !== 'universe' && !graph.nodes.some(node => !node.aggregate)) {
          const data = await request('/universe', { limit: 100, include_stale: false, ...(domain ? { type: domain } : {}) }, controller.signal);
          if (controller.signal.aborted) return;
          combine(data);
        }
        if (view === 'timeline') {
          if (['created_at', 'updated_at'].includes(timeKind)) {
            render();
            const dated = graph.nodes.filter(node => !node.aggregate && timeOf(node, timeKind) !== null).length;
            message(`${dated} loaded ${dated === 1 ? 'entity' : 'entities'} with ${timeKind.replace(/_/g, ' ')} dates · relationship observation dates were not substituted`);
            return;
          }
          const data = await request('/timeline', { limit: 100, timestamp_kind: timeKind }, controller.signal);
          if (controller.signal.aborted) return;
          if (data.nodes) combine(data);
          combine(recordsGraph(data.events || []));
          render(); message(data.available ? `${data.events.length} ${timeKind.replace(/_/g, ' ')} records${data.truncated ? ' · bounded result' : ''}` : data.reason || 'Timeline unavailable');
        } else if (view === 'provenance') {
          if (!selected) { message('Select an entity to follow its supporting sources.'); return; }
          const data = await request('/provenance', { entity_id: selected }, controller.signal);
          if (controller.signal.aborted) return;
          combine(recordsGraph(data.records || [])); render();
          message(`${data.records.length} evidence records · ${data.available ? 'lineage, not live traffic' : 'provenance incomplete'}`);
        } else if (view === 'health') {
          health = await request('/health', undefined, controller.signal);
          if (controller.signal.aborted) return;
          render(); message(`Sync ${health.sync?.status || 'unknown'} · diagnostics refer to loaded scope unless marked global`);
        }
      } catch (error) { if (error.name !== 'AbortError') message(`${VIEWS.find(([id]) => id === view)?.[1]} failed: ${error.message}`, true); }
    }
    async function changeView(next) {
      if (next === view) return;
      checkpoint(); detailController?.abort(); view = next; render(); await loadPerspective();
    }
    async function findPaths() {
      if (!pathStart || !pathEnd) { message('Choose a source and destination from search or the selected entity.'); return; }
      viewController?.abort(); const controller = new AbortController(); viewController = controller;
      message('Tracing bounded paths...');
      try {
        const data = await request('/paths', { start_id: pathStart.id, end_id: pathEnd.id, depth: 3,
          direction: direction === 'in' ? 'incoming' : direction === 'out' ? 'outgoing' : 'any' }, controller.signal);
        if (controller.signal.aborted) return;
        checkpoint(); paths = data.paths || []; pathIndex = 0;
        if (data.nodes) combine({ nodes: data.nodes, relationships: data.edges || data.relationships || [] });
        const ids = [...new Set(paths.flatMap(path => path.entities))];
        const missing = ids.filter(id => !nodeCache.has(id));
        if (missing.length) {
          const details = await Promise.all(missing.map(entity_id => request('/neighborhood', { entity_id, depth: 1 }, controller.signal)));
          if (controller.signal.aborted) return;
          details.forEach(data => combine(data));
        }
        combine({ nodes: ids.map(id => nodeCache.get(id)).filter(Boolean), relationships: data.edges || data.relationships || [] });
        render(); message(paths.length ? `${paths.length} route${paths.length === 1 ? '' : 's'} · up to three relationships · ${data.truncated ? 'bounded alternatives' : 'current scope'}`
          : 'No path in this direction and scope.');
      } catch (error) { if (error.name !== 'AbortError') message(`Path failed: ${error.message}`, true); }
    }
    async function refresh() {
      if (disposed) return;
      detailController?.abort(); viewController?.abort();
      refreshController?.abort(); const controller = new AbortController(); refreshController = controller;
      const button = host.querySelector('[data-ge-action="refresh"]'); button.disabled = true;
      message('Refreshing private graph...');
      try {
        const next = await request('/overview', undefined, controller.signal);
        const data = level === 'landscape'
          ? aggregateGraph(await request('/landscape', { dimension: 'type' }, controller.signal))
          : level === 'domain'
            ? aggregateGraph(await request('/landscape', { dimension: 'source', type: domain }, controller.signal))
            : await request('/universe', { limit: 100, include_stale: false,
              ...(domain ? { type: domain } : {}), ...(subdomain ? { source: subdomain } : {}) }, controller.signal);
        if (controller.signal.aborted) return;
        overview = next; edgeCache.clear(); rememberGraph(data); graph = data;
        if (selected && nodeCache.has(selected) && !graph.nodes.some(node => node.id === selected)) combine({ nodes: [nodeCache.get(selected)], relationships: [] });
        render(); message(`Sync ${next.sync?.status || 'unknown'}${data.truncated ? ' · bounded snapshot' : ''}`);
        if (view === 'paths' && pathStart && pathEnd) await findPaths();
        else if (view !== 'universe') await loadPerspective();
      } catch (error) { if (error.name !== 'AbortError') message(`Refresh failed; previous scene retained. ${error.message}`, true); }
      finally { if (refreshController === controller) button.disabled = false; }
    }
    function askFrost() {
      const input = [...document.querySelectorAll('.frost-input')].find(element => element.getClientRects().length);
      if (!input?.form) { message('Frost conversation is unavailable; context was not sent.', true); return; }
      if (input.value.trim()) { message('Frost has an existing draft. It was left unchanged.'); return; }
      const node = nodeCache.get(selected);
      if (!node) { message('Select an entity before asking Frost.'); return; }
      const context = { scope: 'private Keeper graph', selected_entity: node, perspective: view, active_path: paths[pathIndex] || null,
        time: { kind: timeKind, through: timeEnd }, relationships: graph.relationships.filter(edge => edge.source === selected || edge.target === selected).slice(0, 20),
        context_limit: 'Selected entity and at most twenty loaded relationship records. Visual proximity is not evidence or authority.' };
      input.value = 'Explain this graph evidence. Separate supported facts from inference; identify missing provenance and timestamps.\n\nAuthorized selected context:\n'
        + JSON.stringify(context, null, 2);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      try { input.form.requestSubmit(); message('Frost submission requested; delivery is not independently confirmed.'); }
      catch (error) { input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); message(`Frost submission failed: ${error.message}`, true); }
    }
    function openSheet(title, content) {
      sheet.hidden = false; sheet.innerHTML = `<header><h3>${escape(title)}</h3>${icon('close-sheet', '&#215;', 'Close details')}</header>${content}`;
      sheet.querySelector('button').focus();
    }
    try { scene = createScene(canvas, item => {
      if (item.source) { checkpoint(); source = item.source; render(); }
      else void selectNode(item.id);
    }, error => message(`Rendering paused: ${error.message}. Browse nodes remains available.`, true)); }
    catch (error) { message(error.message, true); return () => abort.abort(); }

    listen(searchInput, 'input', () => { clearTimeout(searchTimer); searchController?.abort(); searchTimer = setTimeout(search, 180); });
    listen(searchInput, 'keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); closeSearch(); }
      else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault(); if (!searchResults.length) return;
        searchIndex = (searchIndex + (event.key === 'ArrowDown' ? 1 : searchResults.length - 1)) % searchResults.length;
        results.querySelectorAll('[role="option"]').forEach((option, i) => option.setAttribute('aria-selected', String(i === searchIndex)));
        searchInput.setAttribute('aria-activedescendant', `${uid}-result-${searchIndex}`);
        results.children[searchIndex]?.scrollIntoView({ block: 'nearest' });
      } else if (event.key === 'Enter') { event.preventDefault(); void chooseResult(Math.max(0, searchIndex)); }
    });
    listen(host, 'keydown', event => {
      const editing = /INPUT|SELECT|TEXTAREA/.test(event.target.tagName) || event.target.isContentEditable;
      if (event.key === '/' && !editing) { event.preventDefault(); openSearch(); }
      if (event.key === 'Escape' && !editing) {
        if (!sheet.hidden) { sheet.hidden = true; canvas.focus(); }
        else if (!inspector.hidden) { inspector.hidden = true; canvas.focus(); }
        else travel(history, forward);
      }
      if (event.target.matches('[role="tab"]') && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        event.preventDefault(); const tabs = [...host.querySelectorAll('[role="tab"]')], i = tabs.indexOf(event.target);
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (i + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
        tabs[index].focus(); void changeView(tabs[index].dataset.geView);
      }
    });
    listen(host, 'change', event => {
      if (event.target.matches('[data-ge-search-scope]')) { searchScope = event.target.checked; void search(); return; }
      const filter = event.target.dataset.geFilter; if (!filter) return;
      checkpoint();
      if (filter === 'direction') direction = event.target.value;
      if (filter === 'predicate') predicate = event.target.value;
      if (filter === 'source') source = event.target.value;
      if (filter === 'timeKind') timeKind = event.target.value;
      if (filter === 'route') pathIndex = Number(event.target.value);
      if (filter === 'direction' && view === 'paths') paths = [];
      render();
      if (view === 'neighborhood' && selected) { neighborhoodOffset = null; void loadNeighborhood(selected, false); }
      if (view === 'timeline' && filter === 'timeKind') void loadPerspective();
    });
    listen(host, 'input', event => {
      if (!event.target.matches('[data-ge-time]')) return;
      timeEnd = Number(event.target.value) / 100; scene.update(graph, state(), true);
    });
    listen(host, 'click', event => {
      const result = event.target.closest('[data-ge-result]');
      if (result) { void chooseResult(Number(result.dataset.geResult)); return; }
      const node = event.target.closest('[data-ge-node]');
      if (node) { sheet.hidden = true; void selectNode(node.dataset.geNode, !node.hasAttribute('data-ge-stay')); return; }
      const tab = event.target.closest('[data-ge-view]');
      if (tab) { void changeView(tab.dataset.geView); return; }
      const evidence = event.target.closest('[data-ge-edge]');
      if (evidence) {
        const edge = edgeCache.get(evidence.dataset.geEdge);
        if (edge) openSheet(edge.predicate || 'Relationship evidence', `<dl>${Object.entries(edge).map(([key, value]) => `<dt>${escape(key.replace(/_/g, ' '))}</dt><dd>${escape(value)}</dd>`).join('')}</dl>`);
        return;
      }
      const globalFinding = event.target.closest('[data-ge-health]');
      if (globalFinding) {
        const finding = health.findings[Number(globalFinding.dataset.geHealth)];
        const findingNodes = finding.nodes || (finding.groups || []).flatMap(group =>
          Array.isArray(group.members) ? group.members : Array.isArray(group.nodes) ? group.nodes : []);
        for (const node of findingNodes) if (typeof node === 'object' && node.id) nodeCache.set(node.id, { ...nodeCache.get(node.id), ...node });
        const ids = finding.entity_ids || finding.affected_entity_ids || findingNodes.map(node => typeof node === 'string' ? node : node.id);
        combine({ nodes: ids.map(id => nodeCache.get(id)).filter(Boolean), relationships: finding.relationships || [] });
        render();
        openSheet('Graph finding', `<p>${escape((finding.key || finding.type || '').replace(/_/g, ' '))} · ${escape(finding.status || 'Measured')}</p>`
          + (finding.reason ? `<p>${escape(finding.reason)}</p>` : '')
          + ids.map(id => `<button type="button" data-ge-node="${escape(id)}" data-ge-stay>${escape(name(nodeCache.get(id) || { type: 'Entity outside loaded scope' }))}</button>`).join('')
          + (!ids.length && finding.groups?.length ? finding.groups.map(group => `<p>${escape(group.name)} · ${escape(group.type)} · ${Number.isFinite(group.count) ? group.count : Number.isFinite(group.members) ? group.members : 'Unknown'} candidates</p>`).join('') : ''));
        return;
      }
      const finding = event.target.closest('[data-ge-finding]');
      if (finding) {
        const topology = scene.model().topology;
        const nodes = graph.nodes.filter(node => !node.aggregate && (finding.dataset.geFinding === 'orphans' ? !topology.degree.get(node.id)
          : finding.dataset.geFinding === 'stale' ? node.stale : true));
        openSheet('Measured in loaded scope', nodes.map(node => `<button type="button" data-ge-node="${escape(node.id)}" data-ge-stay>${escape(name(node))}</button>`).join('') || '<p>No matching entities in this loaded scope.</p>');
        return;
      }
      const action = event.target.closest('[data-ge-action]')?.dataset.geAction;
      if (action === 'search') openSearch();
      if (action === 'close-search') closeSearch();
      if (action === 'back') travel(history, forward);
      if (action === 'forward') travel(forward, history);
      if (action === 'home') { checkpoint(); level = 'landscape'; domain = null; subdomain = null; selected = null; view = 'universe'; void refresh(); }
      if (action === 'fit') scene.fit();
      if (action === 'zoom-in') scene.zoom(.8);
      if (action === 'zoom-out') scene.zoom(1.25);
      if (action === 'pause') { paused = !paused; scene.pause(paused); const button = event.target.closest('button'); button.setAttribute('aria-pressed', String(paused)); button.setAttribute('aria-label', paused ? 'Resume motion' : 'Pause motion'); button.title = paused ? 'Resume motion' : 'Pause motion'; }
      if (action === 'refresh') void refresh();
      if (action === 'fullscreen') {
        const operation = document.fullscreenElement === stage ? document.exitFullscreen() : stage.requestFullscreen?.();
        if (operation) operation.catch(error => message(`Fullscreen unavailable: ${error.message}`, true));
        else message('Fullscreen is unavailable in this browser.');
      }
      if (action === 'close-inspector') { inspector.hidden = true; canvas.focus(); }
      if (action === 'neighbors') { if (view === 'neighborhood') void loadNeighborhood(selected); else void changeView('neighborhood'); }
      if (action === 'hops' || action === 'more') {
        checkpoint(); if (action === 'hops') { hops = hops === 1 ? 2 : 1; neighborhoodOffset = null; }
        render(); if (selected) void loadNeighborhood(selected, false, action === 'more');
      }
      if (action === 'path-start') openSearch('start');
      if (action === 'path-end') openSearch('end');
      if (action === 'set-start' || action === 'set-end') {
        checkpoint(); if (action === 'set-start') pathStart = nodeCache.get(selected); else pathEnd = nodeCache.get(selected);
        paths = []; view = 'paths'; render();
      }
      if (action === 'swap') { checkpoint(); [pathStart, pathEnd] = [pathEnd, pathStart]; paths = []; render(); }
      if (action === 'clear-path') { checkpoint(); pathStart = null; pathEnd = null; paths = []; render(); }
      if (action === 'clear-start' || action === 'clear-end') {
        checkpoint(); if (action === 'clear-start') pathStart = null; else pathEnd = null;
        paths = []; render();
      }
      if (action === 'find-paths') void findPaths();
      if (action === 'ask-frost') askFrost();
      if (action === 'time-details') openSheet(`${timeKind.replace(/_/g, ' ')} evidence`, '<p>Entity placement uses its own date, or the earliest supporting relationship of the selected date kind. Undated knowledge stays separate.</p>'
        + graph.relationships.filter(edge => timeOf(edge, timeKind) !== null).map(edge =>
          `<button type="button" class="ge-evidence" data-ge-edge="${escape(edgeId(edge))}">${escape(edge[timeKind])} · ${escape(edge.predicate)}</button>`).join(''));
      if (action === 'browse') openSheet('Loaded graph objects', graph.nodes.map(node =>
        `<button type="button" data-ge-node="${escape(node.id)}">${escape(name(node))}${node.aggregate ? ` · ${node.count} entities` : ''}</button>`).join(''));
      if (action === 'help') openSheet('Explore the graph', '<p>Drag to orbit. Shift-drag or right-drag to pan. Scroll or pinch to zoom. Arrow keys orbit; + and - zoom. / opens search. Escape goes back.</p>'
        + '<p>Select a domain to expand it. Search or Browse nodes reveals an entity. Choose a perspective to transform the same graph.</p>'
        + '<p>Circle: observed or stored. Diamond: derived. Dashed diamond: inferred. Double ring: confirmed. Outline: unknown. Strike: retracted. Amber ring: stale.</p>'
        + '<p>Source-coloured travel represents lineage, never live throughput. Proximity does not imply causality or authority.</p>');
      if (action === 'close-sheet') { sheet.hidden = true; canvas.focus(); }
    });
    function cleanup() {
      if (disposed) return; disposed = true;
      options.signal?.removeEventListener('abort', cleanup); clearTimeout(searchTimer);
      searchController?.abort(); detailController?.abort(); viewController?.abort(); refreshController?.abort();
      abort.abort(); scene.destroy();
    }
    options.signal?.addEventListener('abort', cleanup, { once: true });
    cleanup.refresh = refresh;
    void refresh();
    return cleanup;
  }
  root.GraphExplorerVisuals = { layout, project, structure, seed, ease };
  root.mountArchitectureGraphExplorer = mount;
  root.mountFrostGraphExplorerWidget = async function (host, signal) {
    const destroy = mount(host, { compact: true, signal });
    return { destroy };
  };
})(window);
