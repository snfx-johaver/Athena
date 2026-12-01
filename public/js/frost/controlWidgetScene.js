const TAU = Math.PI * 2;
export const QUALITY = Object.freeze({
  eco: { fps: 0, particles: 48 }, balanced: { fps: 24, particles: 128 }, cinematic: { fps: 30, particles: 256 },
});

export function sceneNodes(kind, data) {
  if (kind === 'frost-awareness') return (data.contributingDomains || []).map((domain, index, entries) => ({
    id: domain, label: domain, x: .5 + Math.cos(index * TAU / entries.length) * .36,
    y: .5 + Math.sin(index * TAU / entries.length) * .32,
    state: (data.briefingLines || []).some(line => line.domains.includes(domain) && line.importance === 1) ? 'critical'
      : (data.briefingLines || []).some(line => line.domains.includes(domain) && line.importance > 0) ? 'attention' : 'normal',
    shape: 'circle',
  }));
  if (kind === 'autonomous-actions') return (data.actions || []).slice(0, 10).map((action, index) => ({
    id: action.id, label: action.title, x: .5 + Math.cos(index * 2.39996) * (.19 + index * .028),
    y: .5 + Math.sin(index * 2.39996) * (.19 + index * .028) * .85,
    state: action.status === 'failed' ? 'critical' : action.requiresApproval ? 'approval'
      : action.status === 'reverted' ? 'muted' : 'normal',
    shape: action.requiresApproval ? 'diamond' : action.reversible === false ? 'triangle' : 'circle',
    hollow: action.reversible !== false, action,
  }));
  if (kind === 'network') return [
    { id: 'wan', label: 'WAN: ' + (data.wan?.state || 'unknown'), x: .5, y: .12,
      state: data.wan?.state === 'ok' ? 'normal' : data.wan?.state === 'error' ? 'critical' : 'attention', shape: 'circle' },
    ...(data.deviceGroups || []).filter(group => group.count > 0).map((group, index, groups) => ({
      id: group.id, label: `${group.id}: ${group.count}`, x: .5 + Math.cos((index + .2) * TAU / groups.length) * .35,
      y: .58 + Math.sin((index + .2) * TAU / groups.length) * .27, state: 'normal', shape: 'circle', group,
    })),
  ];
  if (kind === 'ai-cost-usage') return (data.providers || []).map((provider, index, providers) => ({
    id: provider.id, label: provider.id, x: .5 + Math.cos(index * TAU / providers.length) * .34,
    y: .5 + Math.sin(index * TAU / providers.length) * .25, state: 'cloud', shape: 'circle', provider,
  }));
  return [];
}

export function shouldAnimate({ quality, paused, reduced, hidden, visible, dirty }) {
  if (hidden || !visible) return false;
  return dirty || (!paused && !reduced && quality !== 'eco');
}

function svgElement(name, attributes, parent) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  parent.append(node);
  return node;
}

function fallback(host, kind, data, colors) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 400 240');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('frost-control-fallback');
  const group = svgElement('g', { fill: 'none', stroke: colors.blue, 'stroke-width': 1.4 }, svg);
  if (kind === 'audi') {
    svgElement('ellipse', { cx: 200, cy: 199, rx: 143, ry: 15, stroke: colors.muted, opacity: .35 }, group);
    svgElement('path', { d: 'M64 150L100 100L237 86L294 121L333 133L325 175L81 187Z',
      fill: colors.surface, stroke: colors.blue, 'stroke-width': 2 }, group);
    svgElement('path', { d: 'M110 106L148 100L255 115L281 136L102 145Z', fill: colors.blue, opacity: .18 }, group);
    svgElement('path', { d: 'M157 100L153 143M241 115L231 144M86 155L319 145', stroke: colors.blue, opacity: .6 }, group);
    for (const [cx, cy] of [[111, 179], [283, 170]]) {
      svgElement('ellipse', { cx, cy, rx: 21, ry: 23, fill: colors.surface, stroke: colors.muted, 'stroke-width': 5 }, group);
      svgElement('ellipse', { cx, cy, rx: 10, ry: 12, stroke: colors.blue }, group);
    }
    if (typeof data.batterySoc === 'number') {
      svgElement('path', { d: `M144 161h${Math.max(1, data.batterySoc * 1.1)}`, stroke: colors.local, 'stroke-width': 7 }, group);
    }
    if (data.pluggedIn === true) svgElement('path', { d: 'M305 147Q360 148 353 203H376', stroke: colors.local, 'stroke-width': 2 }, group);
    if (data.lockState === 'locked') svgElement('ellipse', { cx: 200, cy: 166, rx: 163, ry: 49, stroke: colors.healthy, 'stroke-dasharray': '4 5' }, group);
    if (data.doors === true || data.windows === true) svgElement('path', { d: 'M153 143L150 169H231L241 115', stroke: colors.attention, 'stroke-width': 3 }, group);
  } else {
    const reactor = kind === 'ai-cost-usage';
    svgElement('ellipse', { cx: 200, cy: 120, rx: reactor ? 85 : 44, ry: reactor ? 37 : 44,
      stroke: reactor ? colors.cloud : colors.blue, 'stroke-width': reactor ? 8 : 2 }, group);
    svgElement('ellipse', { cx: 200, cy: 120, rx: reactor ? 100 : 61, ry: reactor ? 53 : 61, opacity: .25 }, group);
    svgElement('circle', { cx: 200, cy: 120, r: 17, fill: colors.blue, opacity: .18 }, group);
    svgElement('circle', { cx: 200, cy: 120, r: 5, fill: colors.blue }, group);
    for (const node of sceneNodes(kind, data)) {
      const x = node.x * 400, y = node.y * 240, color = colors[node.state] || colors.healthy;
      svgElement('path', { d: `M200 120Q${(x + 200) / 2} ${y} ${x} ${y}`, stroke: color, opacity: .3 }, group);
      if (node.shape === 'triangle') svgElement('path', { d: `M${x} ${y - 7}L${x + 7} ${y + 6}H${x - 7}Z`, stroke: color, fill: color }, group);
      else if (node.shape === 'diamond') svgElement('path', { d: `M${x} ${y - 8}L${x + 8} ${y}L${x} ${y + 8}L${x - 8} ${y}Z`, stroke: color }, group);
      else svgElement('circle', { cx: x, cy: y, r: 6, stroke: color, fill: node.hollow ? 'none' : color }, group);
    }
  }
  host.replaceChildren(svg);
}

let engine = null;
function createEngine() {
  const entries = new Set();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let renderer = null, THREE = null, glowTexture = null, timer = null, frame = null, stopped = false, importing = false;
  let lastFrame = 0, slowFrames = 0, degraded = false;
  const metrics = { frames: 0, draws: 0, maxFrameMs: 0, fallback: false };
  function notify(entry) {
    const state = metrics.fallback ? 'fallback' : !entry.scene ? 'loading'
      : reduced.matches ? 'reduced-motion' : entry.paused ? 'paused' : entry.quality === 'eco' ? 'eco'
        : document.hidden || !entry.visible ? 'hidden' : 'animated';
    const key = state + ':' + degraded;
    if (entry.motionState === key) return;
    entry.motionState = key;
    entry.onMotionState?.({ state, degraded });
  }
  function schedule() {
    for (const entry of entries) notify(entry);
    if (stopped || timer !== null || frame !== null || document.hidden) return;
    const active = [...entries].filter(entry => entry.visible && shouldAnimate({
      quality: !entry.scene || metrics.fallback ? 'eco' : entry.quality, paused: entry.paused, reduced: reduced.matches, hidden: document.hidden,
      visible: entry.visible, dirty: entry.dirty,
    }));
    if (!active.length) return;
    const focused = active.some(entry => entry.focused);
    const fps = degraded ? 12 : focused ? 30 : Math.max(1, ...active.map(entry => QUALITY[entry.quality].fps));
    timer = setTimeout(() => {
      timer = null;
      frame = requestAnimationFrame(draw);
    }, Math.max(0, 1000 / fps - (performance.now() - lastFrame)));
  }
  function palette(entry) {
    const style = getComputedStyle(entry.host);
    const value = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
    return { blue: value('--control-blue', '#278bc6'), healthy: value('--control-healthy', '#198c9c'),
      normal: value('--control-healthy', '#198c9c'), local: value('--control-local', '#248878'),
      cloud: value('--control-cloud', '#8b62c9'), approval: value('--control-cloud', '#8b62c9'),
      attention: value('--control-attention', '#b57d26'), critical: value('--control-critical', '#d65365'),
      muted: value('--control-muted', '#718295'), surface: value('--surface-control', '#17222e') };
  }
  function disposeScene(entry) {
    if (entry.scene) entry.scene.traverse(object => {
      object.geometry?.dispose();
      if (Array.isArray(object.material)) object.material.forEach(material => material.dispose());
      else object.material?.dispose();
    });
    entry.scene = null;
    entry.car = null;
    entry.chargeCurve = null;
  }
  function build(entry) {
    disposeScene(entry);
    entry.host.classList.remove('has-control-webgl');
    const colors = palette(entry);
    fallback(entry.host, entry.kind, entry.data, colors);
    entry.canvas = null;
    if (!THREE || !renderer || metrics.fallback) return;
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 1.8));
    const light = new THREE.DirectionalLight(0xcce6ff, 3);
    light.position.set(-2, 4, 5);
    scene.add(light);
    const camera = entry.kind === 'audi' ? new THREE.PerspectiveCamera(36, 400 / 240, .1, 100)
      : new THREE.OrthographicCamera(-2, 2, 1.2, -1.2, .1, 100);
    camera.position.set(0, 0, 6.5);
    const material = (color, opacity = 1) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity });
    const add = (geometry, color, position = [0, 0, 0], opacity = 1) => {
      const mesh = new THREE.Mesh(geometry, material(color, opacity));
      mesh.position.set(...position);
      scene.add(mesh);
      return mesh;
    };
    const glow = (color, size, position = [0, 0, 0], opacity = .6) => {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture, color, opacity,
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      sprite.position.set(...position);
      sprite.scale.set(size, size, 1);
      scene.add(sprite);
      return sprite;
    };
    const ring = (radius, color, position = [0, 0, 0], opacity = .65) => {
      const group = new THREE.Group();
      for (const [tube, alpha] of [[.006, opacity], [.025, opacity * .12]]) {
        const mesh = new THREE.Mesh(new THREE.TorusGeometry(radius, tube, 12, 128), material(color, alpha));
        mesh.material.depthWrite = false;
        group.add(mesh);
      }
      group.position.set(...position);
      scene.add(group);
      return group;
    };
    entry.animated = [];
    entry.rotors = [];
    if (entry.kind === 'audi') {
      const car = new THREE.Group();
      scene.add(car);
      const box = (size, position, color, opacity = 1) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material(color, opacity));
        mesh.position.set(...position);
        car.add(mesh);
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), new THREE.LineBasicMaterial({ color: colors.blue, transparent: true, opacity: .25 }));
        edges.position.copy(mesh.position);
        car.add(edges);
        return mesh;
      };
      const silhouette = new THREE.Shape();
      silhouette.moveTo(-1.4, -.33);
      silhouette.lineTo(-1.4, -.05); silhouette.quadraticCurveTo(-1.35, .09, -1.05, .13);
      silhouette.lineTo(-.75, .5); silhouette.quadraticCurveTo(-.65, .57, -.5, .57);
      silhouette.lineTo(.5, .57); silhouette.quadraticCurveTo(.66, .57, .76, .45);
      silhouette.lineTo(1.02, .15); silhouette.lineTo(1.32, .07);
      silhouette.quadraticCurveTo(1.42, .03, 1.42, -.13); silhouette.lineTo(1.36, -.33);
      silhouette.closePath();
      const body = new THREE.Mesh(new THREE.ExtrudeGeometry(silhouette, { depth: .98, bevelEnabled: true,
        curveSegments: 20, bevelSegments: 5, steps: 1, bevelSize: .055, bevelThickness: .045 }),
      new THREE.MeshPhongMaterial({ color: new THREE.Color(colors.surface).lerp(new THREE.Color(colors.blue), .12),
        specular: colors.blue, shininess: 85 }));
      body.position.z = -.49; car.add(body);
      const outline = new THREE.LineSegments(new THREE.EdgesGeometry(body.geometry, 25),
        new THREE.LineBasicMaterial({ color: colors.blue, transparent: true, opacity: .3 }));
      outline.position.copy(body.position); car.add(outline);
      box([1.28, .28, 1.04], [-.02, .32, 0],
        entry.data.climateState === 'heat' ? colors.attention : colors.blue, .16);
      box([.065, .035, .88], [1.38, -.01, 0], colors.blue, .7);
      box([.03, .035, .86], [-1.41, -.06, 0], colors.muted);
      box([2.2 * Math.max(0, entry.data.batterySoc || 0) / 100, .055, .85],
        [-1.1 + 1.1 * (entry.data.batterySoc || 0) / 100, -.41, 0], colors.local);
      for (const x of [-.85, .85]) for (const z of [-.62, .62]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(.24, .24, .13, 40),
          new THREE.MeshPhongMaterial({ color: colors.surface, shininess: 30 }));
        wheel.rotation.x = Math.PI / 2;
        wheel.position.set(x, -.42, z);
        car.add(wheel);
        const hub = new THREE.Mesh(new THREE.TorusGeometry(.14, .018, 10, 48), material(colors.muted));
        hub.position.set(x, -.42, z + Math.sign(z) * .075);
        car.add(hub);
      }
      car.rotation.set(.25, -.6, .035);
      entry.car = car;
      const platform = ring(1.65, colors.blue, [0, -.77, 0], .3);
      platform.rotation.x = Math.PI / 2;
      glow(colors.blue, 3.5, [0, -.3, -.9], .16);
      if (entry.data.doors === true || entry.data.windows === true) {
        box([.78, .28, .025], [.02, -.01, .57], colors.attention, .5);
      }
      if (entry.data.lockState === 'locked') {
        const protection = ring(1.7, colors.healthy);
        protection.rotation.x = Math.PI / 2;
        protection.position.y = -.65;
      }
      if (entry.data.pluggedIn === true) {
        const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(1.25, -.1, .55), new THREE.Vector3(2, -.1, .55), new THREE.Vector3(1.9, -.9, .55));
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(32)), new THREE.LineBasicMaterial({ color: colors.local }));
        scene.add(line);
        if (entry.data.freshness?.state === 'current' && entry.data.charging === true
            && entry.data.chargingPowerKw > 0) entry.chargeCurve = curve;
      }
    } else {
      glow(entry.kind === 'ai-cost-usage' ? colors.cloud : colors.blue, 1.7, [0, 0, -.4], .45);
      if (entry.kind !== 'autonomous-actions') {
        const core = add(new THREE.IcosahedronGeometry(.13, 3), colors.blue, [0, 0, .1]);
        core.material.dispose();
        core.material = new THREE.MeshPhongMaterial({ color: colors.blue, emissive: colors.blue,
          emissiveIntensity: .35, shininess: 90 });
        glow(colors.blue, .65, [0, 0, .05], .85);
      }
      ring(entry.kind === 'ai-cost-usage' ? .85 : entry.kind === 'network' ? .25 : .42, colors.blue);
      const outer = ring(entry.kind === 'ai-cost-usage' ? 1.2 : .58,
        colors[entry.data.budgetState] || colors.blue, [0, 0, -.1], .25);
      entry.rotors.push({ mesh: outer, tilt: .2, speed: .35 });
      if (entry.kind === 'ai-cost-usage') {
        outer.rotation.set(.55, -.3, .15);
        const torus = ring(.83, colors.cloud, [0, 0, 0], .95);
        torus.rotation.set(.9, .25, -.2);
        const inner = ring(.64, colors.blue, [0, 0, 0], .5);
        inner.rotation.set(-.6, .6, .2);
        entry.rotors.push({ mesh: torus, tilt: .9, speed: .6 }, { mesh: inner, tilt: -.6, speed: -.45 });
        if (entry.data.budget && typeof entry.data.totals?.cost === 'number') {
          const angle = Math.min(1, entry.data.totals.cost / entry.data.budget) * TAU;
          add(new THREE.TorusGeometry(1.2, .018, 12, 128, Math.max(.001, angle)), colors[entry.data.budgetState] || colors.healthy);
        }
      }
      for (const node of sceneNodes(entry.kind, entry.data)) {
        const position = [(node.x - .5) * 4, (.5 - node.y) * 2.4, .1];
        const color = colors[node.state] || colors.healthy;
        const previous = entry.kind === 'autonomous-actions' ? entry.animated.at(-1)?.position : null;
        const origin = previous || [0, 0, 0];
        const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(...origin),
          new THREE.Vector3((position[0] + origin[0]) * .4, position[1], -.2), new THREE.Vector3(...position));
        for (const [radius, opacity] of [[.005, .55], [.027, .08]]) {
          const link = add(new THREE.TubeGeometry(curve, 48, radius, 6, false), color, [0, 0, 0], opacity);
          link.material.depthWrite = false;
        }
        const geometry = node.shape === 'triangle' ? new THREE.ConeGeometry(.085, .17, 3)
          : node.shape === 'diamond' ? new THREE.OctahedronGeometry(.08) : new THREE.TorusGeometry(.045, .009, 12, 48);
        const mesh = add(geometry, color, position);
        glow(color, .36, position, .8);
        if (node.shape === 'circle') add(new THREE.SphereGeometry(.02, 16, 12), color, position);
        entry.animated.push({ mesh, position });
      }
    }
    const particlePositions = new Float32Array(QUALITY.cinematic.particles * 3);
    const particleColors = new Float32Array(particlePositions.length);
    const blue = new THREE.Color(colors.blue), violet = new THREE.Color(colors.cloud);
    for (let i = 0; i < QUALITY.cinematic.particles; i++) {
      const color = blue.clone().lerp(violet, (i % 7) / 6);
      color.toArray(particleColors, i * 3);
    }
    const particleGeometry = new THREE.BufferGeometry();
    particleGeometry.setAttribute('position', new THREE.BufferAttribute(particlePositions, 3));
    particleGeometry.setAttribute('color', new THREE.BufferAttribute(particleColors, 3));
    const prominent = entry.kind === 'network' || entry.kind === 'frost-awareness';
    const particles = new THREE.Points(particleGeometry, new THREE.PointsMaterial({ map: glowTexture, vertexColors: true,
      // Orthographic points use screen pixels, not the scene's world units.
      size: prominent ? 10 : .11, sizeAttenuation: !prominent,
      transparent: true, opacity: prominent ? .95 : .85, blending: THREE.AdditiveBlending, depthWrite: false }));
    particles.frustumCulled = false;
    scene.add(particles);
    entry.particles = particles;
    entry.scene = scene;
    entry.camera = camera;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.className = 'frost-control-canvas';
    entry.host.append(canvas);
    entry.canvas = canvas;
    entry.dirty = true;
  }
  function draw(time) {
    frame = null;
    if (stopped || document.hidden) return;
    const began = performance.now();
    lastFrame = time;
    for (const entry of entries) {
      if (!shouldAnimate({ quality: entry.quality, paused: entry.paused,
        reduced: reduced.matches, hidden: document.hidden, visible: entry.visible, dirty: entry.dirty })) continue;
      if (!entry.scene || !renderer || metrics.fallback || !entry.canvas) { entry.dirty = false; continue; }
      const pixelRatio = degraded ? 1 : Math.min(devicePixelRatio || 1, entry.quality === 'eco' ? 1.5 : 2);
      const width = Math.min(1100, Math.ceil(entry.host.clientWidth * pixelRatio));
      const height = Math.min(700, Math.ceil(entry.host.clientHeight * pixelRatio));
      if (!width || !height) continue;
      const moving = !entry.paused && !reduced.matches && entry.quality !== 'eco';
      if (moving) entry.motionTime += Math.min(.1, Math.max(0, (time - entry.lastDraw) / 1000));
      const motion = entry.motionTime;
      entry.lastDraw = time;
      const count = QUALITY[degraded ? 'eco' : entry.quality].particles;
      // The constellation is decorative, never a packet/action/usage rate.
      entry.particles.geometry.setDrawRange(0, count);
      const positions = entry.particles.geometry.attributes.position;
      const prominent = entry.kind === 'network' || entry.kind === 'frost-awareness';
      for (let i = 0; i < count; i++) {
        const phase = (i / Math.max(1, count) + motion * .07) % 1;
        if (entry.chargeCurve && i < count / 4) {
          const point = entry.chargeCurve.getPoint(1 - phase);
          positions.setXYZ(i, point.x, point.y, point.z);
        } else {
          const speed = prominent ? entry.quality === 'cinematic' ? 1.35 : 1 : entry.quality === 'cinematic' ? .85 : .4;
          const angle = i * 2.39996 + motion * speed;
          const radius = .5 + ((i * .618034) % 1) * 1.28 + Math.sin(motion + i) * (prominent ? .18 : .08);
          const vehicle = entry.kind === 'audi';
          positions.setXYZ(i, Math.cos(angle) * radius, vehicle ? -.8 + Math.sin(motion * speed + i) * .17 : Math.sin(angle) * radius * .58,
            vehicle ? Math.sin(angle) * radius * .5 : -.45 + Math.sin(i * 1.7) * .3);
        }
      }
      positions.needsUpdate = true;
      if (entry.car && moving) entry.car.rotation.y = -.6 + Math.sin(motion * .65) * .16 + entry.parallax * .12;
      for (const rotor of entry.rotors) {
        rotor.mesh.rotation.x = rotor.tilt + Math.sin(motion * rotor.speed) * .22;
        rotor.mesh.rotation.y = Math.cos(motion * rotor.speed) * .28;
      }
      for (const node of entry.animated) {
        node.mesh.position.x = node.position[0] + (entry.kind === 'autonomous-actions' ? Math.sin(motion * .06) * .018 : 0);
      }
      renderer.setSize(width, height, false);
      if (entry.camera.isPerspectiveCamera) entry.camera.aspect = width / height;
      entry.camera.updateProjectionMatrix();
      renderer.render(entry.scene, entry.camera);
      if (entry.canvas.width !== width || entry.canvas.height !== height) { entry.canvas.width = width; entry.canvas.height = height; }
      const context = entry.canvas.getContext('2d');
      if (!context) { metrics.fallback = true; entry.canvas.remove(); continue; }
      context.clearRect(0, 0, width, height);
      context.drawImage(renderer.domElement, 0, 0);
      entry.host.classList.add('has-control-webgl');
      entry.dirty = false;
      metrics.draws++;
    }
    metrics.frames++;
    const duration = performance.now() - began;
    metrics.maxFrameMs = Math.max(metrics.maxFrameMs, duration);
    slowFrames = duration > 40 ? slowFrames + 1 : Math.max(0, slowFrames - 1);
    if (slowFrames >= 10 && !degraded) {
      degraded = true;
      for (const entry of entries) { entry.dirty = true; entry.host.dataset.qualityFallback = 'adaptive'; }
    }
    schedule();
  }
  async function init() {
    if (importing || renderer || stopped) return;
    importing = true;
    try {
      THREE = await import('three');
      if (stopped) return;
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'default' });
      renderer.setPixelRatio(1);
      renderer.setClearColor(0, 0);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Glow texture requires a 2D canvas.');
      const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
      gradient.addColorStop(0, 'rgba(255,255,255,1)');
      gradient.addColorStop(.12, 'rgba(255,255,255,.95)');
      gradient.addColorStop(.35, 'rgba(255,255,255,.28)');
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      context.fillStyle = gradient;
      context.fillRect(0, 0, 64, 64);
      glowTexture = new THREE.CanvasTexture(canvas);
      renderer.domElement.addEventListener('webglcontextlost', lost);
      renderer.domElement.addEventListener('webglcontextrestored', restored);
      for (const entry of entries) build(entry);
      schedule();
    } catch (error) {
      metrics.fallback = true;
      console.warn('[Frost] Visual widgets use the functional SVG fallback:', error);
      schedule();
    }
  }
  function lost(event) {
    event.preventDefault();
    metrics.fallback = true;
    for (const entry of entries) { entry.host.classList.remove('has-control-webgl'); entry.dirty = false; }
    schedule();
  }
  function restored() {
    metrics.fallback = false;
    for (const entry of entries) build(entry);
    schedule();
  }
  function invalidate() {
    for (const entry of entries) { build(entry); entry.dirty = true; }
    schedule();
  }
  const observer = new IntersectionObserver(records => {
    for (const record of records) {
      const entry = [...entries].find(item => item.host === record.target);
      if (entry) { entry.visible = record.isIntersecting; entry.dirty = true; }
    }
    schedule();
  });
  const resize = new ResizeObserver(records => {
    for (const record of records) {
      const entry = [...entries].find(item => item.host === record.target);
      if (entry) entry.dirty = true;
    }
    schedule();
  });
  const theme = new MutationObserver(invalidate);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-instance-theme', 'style'] });
  document.addEventListener('visibilitychange', schedule);
  reduced.addEventListener('change', invalidate);
  return {
    add(host, kind, data, options) {
      const entry = { host, kind, data, quality: options.quality || 'balanced', paused: false,
        dirty: true, visible: true, focused: false, onMotionState: options.onMotionState, parallax: 0,
        motionTime: 0, lastDraw: performance.now() };
      entries.add(entry);
      const interact = event => {
        entry.focused = event.type !== 'pointerleave' && event.type !== 'focusout';
        entry.parallax = event.type === 'pointermove' ? Math.max(-1, Math.min(1, (event.offsetX / Math.max(1, host.clientWidth) - .5) * 2)) : 0;
        entry.dirty = true;
        schedule();
      };
      const interactionHost = host.parentElement;
      for (const event of ['pointermove', 'pointerleave', 'focusin', 'focusout']) interactionHost.addEventListener(event, interact);
      observer.observe(host);
      resize.observe(host);
      build(entry);
      init();
      schedule();
      return {
        update(data) { entry.data = data; entry.chargeCurve = null; entry.car = null; build(entry); schedule(); },
        quality(value) {
          if (!Object.hasOwn(QUALITY, value)) throw new Error('Unsupported visual quality');
          const changed = entry.quality !== value;
          entry.quality = value; entry.dirty = true;
          if (changed) {
            degraded = false; slowFrames = 0;
            for (const item of entries) delete item.host.dataset.qualityFallback;
          }
          schedule();
        },
        pause(value) { entry.paused = value; entry.dirty = true; schedule(); },
        metrics: () => ({ ...metrics, scenes: entries.size, contexts: renderer ? 1 : 0, degraded }),
        destroy() {
          observer.unobserve(host); resize.unobserve(host);
          for (const event of ['pointermove', 'pointerleave', 'focusin', 'focusout']) interactionHost.removeEventListener(event, interact);
          disposeScene(entry); entries.delete(entry); host.replaceChildren(); host.classList.remove('has-control-webgl');
          if (entries.size) return;
          stopped = true;
          clearTimeout(timer);
          if (frame !== null) cancelAnimationFrame(frame);
          observer.disconnect(); resize.disconnect(); theme.disconnect();
          document.removeEventListener('visibilitychange', schedule);
          reduced.removeEventListener('change', invalidate);
          if (renderer) {
            renderer.domElement.removeEventListener('webglcontextlost', lost);
            renderer.domElement.removeEventListener('webglcontextrestored', restored);
            renderer.dispose(); renderer.forceContextLoss();
          }
          glowTexture?.dispose();
          engine = null;
        },
      };
    },
  };
}

export function mountControlScene(host, kind, data, options = {}) {
  if (!engine) engine = createEngine();
  return engine.add(host, kind, data, options);
}
