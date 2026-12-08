const CAPACITY = 1500;
const NODE_CAPACITY = 20;
const TRIANGLE_POINTS = [0, 1, 0, 0, 1, 1];
const TRIANGLE_SIDES = [-1, -1, 1, 1, -1, 1];
export const NAVIGATOR_QUALITY = Object.freeze([
  { name: 'Eco', particles: 0, idleFps: 0, activeFps: 30 },
  { name: 'Balanced', particles: 128, idleFps: 26, activeFps: 60 },
  { name: 'Cinematic', particles: 256, idleFps: 30, activeFps: 60 },
]);

export function navigatorRouteVisual(route, now = Date.now()) {
  if (!route) return null;
  const points = route.geometry;
  if (!Array.isArray(points) || points.length > CAPACITY || points.some(point =>
    !Number.isFinite(point.latitude) || Math.abs(point.latitude) > 90 ||
    !Number.isFinite(point.longitude) || Math.abs(point.longitude) > 180)) {
    throw new Error('Invalid route display geometry.');
  }
  if (points.length < 2) return null;
  const lengths = new Float32Array(points.length);
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1], b = points[index], radians = Math.PI / 180;
    const dLat = (b.latitude - a.latitude) * radians;
    const dLng = (b.longitude - a.longitude) * radians;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * radians) *
      Math.cos(b.latitude * radians) * Math.sin(dLng / 2) ** 2;
    lengths[index] = lengths[index - 1] + 2 * Math.asin(Math.sqrt(Math.min(1, h)));
  }
  const length = lengths[lengths.length - 1];
  if (!length) return null;
  for (let index = 1; index < lengths.length; index++) lengths[index] /= length;
  const checked = Date.parse(route.dataFreshness?.checkedAt);
  const valid = Date.parse(route.dataFreshness?.validUntil);
  return { points, lengths, mode: route.mode, routeId: route.id,
    signature: JSON.stringify([route.id, route.dataFreshness?.checkedAt, points]),
    fresh: Number.isFinite(checked) && Number.isFinite(valid) && checked <= now + 60000 &&
      now < Math.min(valid, checked + 300000),
    expires: Math.min(valid, checked + 300000) };
}

const RIBBON_VERTEX = `
attribute vec4 aPath;
attribute vec2 aNormal;
attribute float aSide;
attribute float aClipW;
uniform vec2 uViewport;
uniform float uWidth;
varying float vSide;
varying float vProgress;
void main() {
  gl_Position = vec4((aPath.xy + aNormal * aSide * uWidth * 2.0 / uViewport) * aClipW, aPath.z * aClipW, aClipW);
  vSide = aSide;
  vProgress = aPath.w;
}`;
const RIBBON_FRAGMENT = `
uniform vec3 uColor;
uniform float uTime;
uniform float uReveal;
uniform float uOpacity;
varying float vSide;
varying float vProgress;
void main() {
  float halo = exp(-vSide * vSide * 4.5);
  float head = 1.0 - smoothstep(uReveal - .025, uReveal + .025, vProgress);
  float pulse = .78 + .22 * cos(vProgress * 40.0 - uTime * 2.0);
  gl_FragColor = vec4(uColor, halo * head * pulse * uOpacity * .6);
}`;
const PARTICLE_VERTEX = `
attribute float aSeed;
uniform sampler2D uPath;
uniform float uCount;
uniform float uTime;
uniform float uReveal;
uniform float uSize;
uniform float uTransit;
varying float vVisible;
vec4 pointAt(float index) {
  return texture2D(uPath, vec2((index + .5) / 1500.0, .25));
}
void main() {
  float seed = mix(aSeed, floor(aSeed * 12.0) / 12.0 + fract(aSeed * 12.0) * .018, uTransit);
  float progress = fract(seed + uTime * .065);
  float low = 0.0;
  float high = uCount - 1.0;
  for (int step = 0; step < 11; step++) {
    float middle = floor((low + high) * .5);
    if (pointAt(middle).w < progress) low = middle + 1.0;
    else high = middle;
  }
  vec4 b = pointAt(high);
  vec4 a = pointAt(max(0.0, high - 1.0));
  float portion = clamp((progress - a.w) / max(.000001, b.w - a.w), 0.0, 1.0);
  gl_Position = vec4(mix(a.xyz, b.xyz, portion), 1.0);
  gl_PointSize = uSize;
  vVisible = 1.0 - smoothstep(uReveal - .02, uReveal + .02, progress);
  float aW = texture2D(uPath, vec2((max(0.0, high - 1.0) + .5) / 1500.0, .75)).r;
  float bW = texture2D(uPath, vec2((high + .5) / 1500.0, .75)).r;
  vVisible *= step(.000001, min(aW, bW));
}`;
const PARTICLE_FRAGMENT = `
uniform vec3 uColor;
varying float vVisible;
void main() {
  float radius = length(gl_PointCoord - .5) * 2.0;
  gl_FragColor = vec4(uColor, exp(-radius * radius * 5.0) * vVisible * .7);
}`;
const NODE_VERTEX = `
attribute vec3 aClip;
uniform vec2 uViewport;
uniform float uSize;
void main() {
  gl_Position = vec4(aClip, 1.0);
  gl_PointSize = uSize;
}`;
const NODE_FRAGMENT = `
uniform vec3 uColor;
uniform float uTime;
uniform float uActivity;
void main() {
  float radius = length(gl_PointCoord - .5) * 2.0;
  float ring = exp(-pow((radius - .57) * 18.0, 2.0));
  float core = exp(-radius * radius * 35.0);
  float activity = 1.0 + uActivity * .2 * sin(uTime * 3.0);
  gl_FragColor = vec4(uColor, (ring * .65 + core * .8) * activity);
}`;

export async function createNavigatorVisuals(map, maps, {
  document: doc = document, quality = 2, onStatus = () => {}, loadThree = () => import('three'),
  now = () => performance.now(), wallNow = Date.now,
} = {}) {
  if (!maps.WebGLOverlayView) throw new Error('Vector-map WebGL overlays are unavailable.');
  const THREE = await loadThree();
  const overlay = new maps.WebGLOverlayView();
  const scene = new THREE.Scene(), camera = new THREE.Camera();
  const motion = doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)');
  let renderer = null, disposed = false, suspended = false, timer = null, activity = false;
  let projectionCanvas = null;
  let level = Math.max(0, Math.min(2, quality)), autoLevel = level, expensiveFrames = 0;
  let current = null, previous = null, signature = '', nodes = [], projectionDirty = true;
  const cameraMatrix = new Float64Array(16);
  let cameraWidth = 0, cameraHeight = 0;
  let transitionAt = now(), renderedAt = now(), interactionUntil = 0, highlight = '';
  let lastFrame = 0, frames = 0, ready = false;
  let requestedAt = null, redrawDelay = 0, nextFrameAt = 0;
  const telemetry = { fps: 0, frameMilliseconds: 0, drawCalls: 0, triangles: 0, particles: 0,
    geometries: 0, textures: 0, overlayCpuMilliseconds: 0, mapCostMilliseconds: null, interactionMilliseconds: null };
  let interactionAt = null;
  const modeColor = mode => mode === 'walking' || mode === 'cycling' ? '#50e5c0' :
    mode === 'transit' ? '#b397ff' : '#50d8ff';
  const common = () => ({ uColor: { value: new THREE.Color('#50d8ff') },
    uViewport: { value: new THREE.Vector2(1, 1) }, uTime: { value: 0 } });
  const material = (vertexShader, fragmentShader, uniforms) => new THREE.ShaderMaterial({
    vertexShader, fragmentShader, uniforms, transparent: true,
    depthTest: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  function ribbon() {
    const geometry = new THREE.BufferGeometry();
    for (const [name, size] of [['aPath', 4], ['aNormal', 2], ['aSide', 1], ['aClipW', 1]]) {
      geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array((CAPACITY - 1) * 6 * size), size));
    }
    geometry.setDrawRange(0, 0);
    const uniforms = { ...common(), uWidth: { value: 8 }, uReveal: { value: 1 }, uOpacity: { value: 1 } };
    const mesh = new THREE.Mesh(geometry, material(RIBBON_VERTEX, RIBBON_FRAGMENT, uniforms));
    mesh.frustumCulled = false; scene.add(mesh);
    return mesh;
  }
  const line = ribbon(), oldLine = ribbon();
  const textureData = new Float32Array(CAPACITY * 8);
  const texture = new THREE.DataTexture(textureData, CAPACITY, 2, THREE.RGBAFormat, THREE.FloatType);
  texture.magFilter = texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  const particleGeometry = new THREE.BufferGeometry();
  particleGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(256 * 3), 3));
  particleGeometry.setAttribute('aSeed', new THREE.BufferAttribute(Float32Array.from({ length: 256 }, (_, i) => (i * .61803398875) % 1), 1));
  const particles = new THREE.Points(particleGeometry, material(PARTICLE_VERTEX, PARTICLE_FRAGMENT, {
    ...common(), uPath: { value: texture }, uCount: { value: 0 }, uReveal: { value: 1 },
    uSize: { value: 10 }, uTransit: { value: 0 },
  }));
  particles.frustumCulled = false; particleGeometry.setDrawRange(0, 0); scene.add(particles);
  const nodeGeometry = new THREE.BufferGeometry();
  nodeGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(NODE_CAPACITY * 3), 3));
  nodeGeometry.setAttribute('aClip', new THREE.BufferAttribute(new Float32Array(NODE_CAPACITY * 3), 3));
  nodeGeometry.setDrawRange(0, 0);
  const nodeMesh = new THREE.Points(nodeGeometry, material(NODE_VERTEX, NODE_FRAGMENT, {
    ...common(), uSize: { value: 36 }, uActivity: { value: 0 },
  }));
  nodeMesh.frustumCulled = false; scene.add(nodeMesh);
  const projected = new Float32Array(CAPACITY * 4);
  const clipW = new Float32Array(CAPACITY);
  const meshes = [line, oldLine, particles, nodeMesh];
  let resourcesReleased = false;
  function disposeRenderer() {
    // Three retains geometry dispose listeners after renderer.dispose().
    // Detach them before a lost shared context can enter its next generation.
    if (!resourcesReleased) {
      for (const mesh of meshes) { mesh.geometry.dispose(); mesh.material.dispose(); }
      texture.dispose(); resourcesReleased = true;
    }
    renderer?.dispose(); renderer = null;
  }
  const coordinate = { lat: 0, lng: 0, altitude: 2 };
  function project(model, mesh, transformer, width, height, updateTexture) {
    const count = model?.points.length || 0;
    if (count < 2) { mesh.geometry.setDrawRange(0, 0); return; }
    for (let index = 0; index < count; index++) {
      const point = model.points[index];
      coordinate.lat = point.latitude; coordinate.lng = point.longitude;
      const matrix = transformer.fromLatLngAltitude(coordinate);
      const offset = index * 4, divisor = matrix[15];
      if (!Number.isFinite(divisor) || Math.abs(divisor) < 1e-9) throw new Error('Map projection is unavailable.');
      clipW[index] = divisor;
      projected[offset] = matrix[12] / divisor; projected[offset + 1] = matrix[13] / divisor;
      projected[offset + 2] = matrix[14] / divisor; projected[offset + 3] = model.lengths[index];
    }
    const path = mesh.geometry.getAttribute('aPath'), normal = mesh.geometry.getAttribute('aNormal');
    const side = mesh.geometry.getAttribute('aSide');
    const w = mesh.geometry.getAttribute('aClipW');
    for (let segment = 0; segment < count - 1; segment++) {
      const a = segment * 4, b = (segment + 1) * 4;
      const dx = (projected[b] - projected[a]) * width, dy = (projected[b + 1] - projected[a + 1]) * height;
      const length = Math.hypot(dx, dy) || 1;
      for (let vertex = 0; vertex < 6; vertex++) {
        const index = segment * 6 + vertex, sourceIndex = segment + TRIANGLE_POINTS[vertex], source = sourceIndex * 4;
        path.setXYZW(index, projected[source], projected[source + 1], projected[source + 2], projected[source + 3]);
        normal.setXY(index, -dy / length, dx / length);
        side.setX(index, TRIANGLE_SIDES[vertex]); w.setX(index, clipW[sourceIndex]);
      }
    }
    path.needsUpdate = normal.needsUpdate = side.needsUpdate = w.needsUpdate = true;
    mesh.geometry.setDrawRange(0, (count - 1) * 6);
    if (updateTexture) {
      textureData.set(projected.subarray(0, count * 4));
      for (let index = 0; index < count; index++) textureData[CAPACITY * 4 + index * 4] = clipW[index];
      texture.needsUpdate = true;
    }
  }
  function wake() {
    clearTimeout(timer); timer = null;
    if (!disposed && !suspended && !doc.hidden) {
      nextFrameAt = 0; requestedAt = now(); overlay.requestRedraw();
    }
  }
  function fail(error) {
    clearTimeout(timer); timer = null; suspended = true; ready = false;
    telemetry.fps = telemetry.particles = telemetry.drawCalls = telemetry.triangles = 0;
    console.warn('[Frost] Navigator shared-map visual layer unavailable.', error?.name || 'WebGLContextUnavailable');
    onStatus('unavailable');
  }
  overlay.onContextRestored = ({ gl }) => {
    if (disposed) return;
    try {
      if (renderer) disposeRenderer();
      renderer = new THREE.WebGLRenderer({ canvas: gl.canvas, context: gl, ...gl.getContextAttributes() });
      resourcesReleased = false;
      projectionCanvas = gl.canvas;
      renderer.autoClear = false;
      renderer.debug.onShaderError = () => fail(new Error('Navigator shader compilation failed.'));
      suspended = false; projectionDirty = true; wake();
    } catch (error) { fail(error); }
  };
  overlay.onContextLost = () => {
    if (disposed) return;
    clearTimeout(timer); timer = null; suspended = true; ready = false;
    disposeRenderer(); onStatus('unavailable');
  };
  overlay.onDraw = ({ gl, transformer }) => {
    if (disposed || suspended || doc.hidden || !renderer) return;
    clearTimeout(timer); timer = null;
    const started = now(), profile = NAVIGATOR_QUALITY[autoLevel];
    if (requestedAt !== null) { redrawDelay = redrawDelay * .65 + (started - requestedAt) * .35; requestedAt = null; }
    const fresh = current?.fresh && wallNow() < current.expires;
    const moving = !motion.matches && (activity || started < interactionUntil || fresh && started - transitionAt < 1100);
    const fps = moving ? profile.activeFps : motion.matches || !fresh ? 0 : profile.idleFps;
    try {
      const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
      const pixelRatio = Math.max(1, Math.min(3, width / (gl.canvas.clientWidth || width)));
      renderer.setViewport(0, 0, width, height);
      const anchor = current?.points[0] || nodes[0];
      const matrix = anchor ? transformer.fromLatLngAltitude({ lat: anchor.latitude, lng: anchor.longitude, altitude: 2 }) : [];
      let changed = projectionDirty || width !== cameraWidth || height !== cameraHeight;
      for (let index = 0; index < matrix.length; index++) if (matrix[index] !== cameraMatrix[index]) changed = true;
      if (changed) {
        project(current, line, transformer, width, height, true);
        project(previous, oldLine, transformer, width, height, false);
        const clips = nodeGeometry.getAttribute('aClip');
        for (const [index, point] of nodes.entries()) {
          const nodeMatrix = transformer.fromLatLngAltitude({ lat: point.latitude, lng: point.longitude, altitude: 3 });
          const w = nodeMatrix[15];
          clips.setXYZ(index, w > 0 ? nodeMatrix[12] / w : 10000, w > 0 ? nodeMatrix[13] / w : 10000, w > 0 ? nodeMatrix[14] / w : 0);
        }
        clips.needsUpdate = true; projectionDirty = false;
        cameraMatrix.set(matrix); cameraWidth = width; cameraHeight = height;
      }
      const time = motion.matches || !fresh ? 0 : started / 1000;
      const reveal = motion.matches || !fresh ? 1 : Math.min(1, (started - transitionAt) / 1000);
      for (const mesh of meshes) {
        mesh.material.uniforms.uViewport.value.set(width, height);
        mesh.material.uniforms.uTime.value = time;
      }
      line.material.uniforms.uReveal.value = reveal;
      line.material.uniforms.uWidth.value = (autoLevel ? 8 : 5) * pixelRatio;
      oldLine.material.uniforms.uWidth.value = line.material.uniforms.uWidth.value;
      line.material.uniforms.uOpacity.value = fresh ? 1 : .28;
      oldLine.material.uniforms.uOpacity.value = motion.matches || !fresh || wallNow() >= previous?.expires
        ? 0 : Math.max(0, 1 - (started - transitionAt) / 700);
      if (started - transitionAt >= 700 && previous) { previous = null; oldLine.geometry.setDrawRange(0, 0); }
      particles.material.uniforms.uReveal.value = reveal;
      particles.material.uniforms.uCount.value = current?.points.length || 0;
      particles.material.uniforms.uSize.value = (autoLevel === 2 ? 12 : 9) * pixelRatio;
      const particleCount = fresh && !motion.matches ? profile.particles : 0;
      particleGeometry.setDrawRange(0, particleCount);
      nodeMesh.material.uniforms.uActivity.value = motion.matches ? 0 : activity ? 1 : 0;
      nodeMesh.material.uniforms.uSize.value = (highlight ? 42 : 36) * pixelRatio;
      renderer.render(scene, camera);
      if (suspended) return;
      if (!suspended && !ready) { ready = true; onStatus('ready'); }
      const elapsed = now() - started;
      const delayedFrame = fps && lastFrame && started - lastFrame > 1800 / fps;
      expensiveFrames = elapsed > 25 || delayedFrame ? expensiveFrames + 1 : Math.max(0, expensiveFrames - 1);
      if (expensiveFrames >= 12 && autoLevel > 0) {
        autoLevel--; expensiveFrames = 0; onStatus('quality:' + NAVIGATOR_QUALITY[autoLevel].name);
      }
      frames++;
      if (started - renderedAt >= 1000) { telemetry.fps = frames * 1000 / (started - renderedAt); renderedAt = started; frames = 0; }
      if (!fps) { telemetry.fps = 0; frames = 0; renderedAt = started; }
      Object.assign(telemetry, { frameMilliseconds: lastFrame ? started - lastFrame : 0, overlayCpuMilliseconds: elapsed,
        drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles, particles: particleCount,
        geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures });
      if (interactionAt !== null) { telemetry.interactionMilliseconds = started - interactionAt; interactionAt = null; }
      lastFrame = started;
      if (fps && !suspended) {
        const interval = 1000 / fps;
        nextFrameAt = nextFrameAt ? Math.max(started, nextFrameAt + interval) : started + interval;
        timer = setTimeout(() => {
          timer = null;
          if (!disposed && !suspended && !doc.hidden) { requestedAt = now(); overlay.requestRedraw(); }
        }, Math.max(0, nextFrameAt - now() - redrawDelay));
      }
    } catch (error) { fail(error); }
    finally { renderer?.resetState(); }
  };
  const visibility = () => { clearTimeout(timer); timer = null; if (!doc.hidden) wake(); };
  doc.addEventListener('visibilitychange', visibility);
  motion.addEventListener('change', wake);
  function dispose() {
    if (disposed) return;
    disposed = true; ready = false; suspended = true; clearTimeout(timer); timer = null;
    doc.removeEventListener('visibilitychange', visibility); motion.removeEventListener('change', wake);
    disposeRenderer(); projectionCanvas = null; nodes = []; current = previous = null;
    telemetry.fps = telemetry.particles = telemetry.drawCalls = telemetry.triangles = telemetry.geometries = telemetry.textures = 0;
  }
  overlay.onRemove = () => {
    const unexpected = !disposed;
    dispose();
    if (unexpected) onStatus('unavailable');
  };
  overlay.setMap(map);
  return {
    update(route, places = []) {
      const model = navigatorRouteVisual(route, wallNow());
      if ((model?.signature || '') !== signature) {
        previous = model?.fresh && current?.fresh ? current : null;
        oldLine.material.uniforms.uColor.value.copy(line.material.uniforms.uColor.value);
        current = model; signature = model?.signature || ''; transitionAt = now();
      } else if (current) { current.fresh = model.fresh; current.expires = model.expires; }
      nodes = places.slice(0, NODE_CAPACITY);
      nodeGeometry.setDrawRange(0, nodes.length);
      line.material.uniforms.uColor.value.set(modeColor(model?.mode));
      particles.material.uniforms.uColor.value.set(modeColor(model?.mode));
      particles.material.uniforms.uTransit.value = model?.mode === 'transit' ? 1 : 0;
      projectionDirty = true; wake();
    },
    activity(value) { activity = ['checking', 'working', 'thinking', 'listening', 'speaking'].includes(value); wake(); },
    interaction() { interactionAt = now(); interactionUntil = interactionAt + 1000; wake(); },
    highlight(id) { highlight = id || ''; wake(); },
    quality(value) {
      const next = Math.max(0, Math.min(2, value));
      if (next === level && autoLevel === level) return;
      level = next; autoLevel = level; expensiveFrames = 0; wake();
    },
    metrics() { return { ...telemetry, quality: NAVIGATOR_QUALITY[autoLevel].name,
      reducedMotion: motion.matches, hidden: doc.hidden, ready, sharedContext: true }; },
    screenRoute() {
      if (!ready || suspended || disposed || projectionDirty || !current || !projectionCanvas?.getBoundingClientRect) return null;
      const rect = projectionCanvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const points = [];
      for (let index = 0; index < current.points.length; index++) {
        const offset = index * 4;
        if (!(textureData[CAPACITY * 4 + offset] > 0)) return null;
        points.push({ x: (textureData[offset] + 1) * rect.width / 2,
          y: (1 - textureData[offset + 1]) * rect.height / 2 });
      }
      return { id: current.routeId, fresh: current.fresh && wallNow() < current.expires,
        points, rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } };
    },
    destroy() {
      if (disposed) return;
      dispose();
      overlay.setMap(null);
    },
  };
}
