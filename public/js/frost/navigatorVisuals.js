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
attribute vec4 aParticle;
uniform float uSize;
varying float vVisible;
void main() {
  gl_Position = vec4(aParticle.xyz, 1.0);
  gl_PointSize = uSize;
  vVisible = aParticle.w;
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

function sharedRenderer(gl, meshes) {
  const webgl2 = typeof gl.createVertexArray === 'function';
  const extension = webgl2 ? null : gl.getExtension('OES_vertex_array_object');
  const vao = webgl2 ? { create: () => gl.createVertexArray(), bind: value => gl.bindVertexArray(value),
    remove: value => gl.deleteVertexArray(value), binding: gl.VERTEX_ARRAY_BINDING } : extension ? {
    create: () => extension.createVertexArrayOES(), bind: value => extension.bindVertexArrayOES(value),
    remove: value => extension.deleteVertexArrayOES(value), binding: extension.VERTEX_ARRAY_BINDING_OES,
  } : null;
  if (!vao) throw new Error('Navigator shared-context vertex arrays are unavailable.');
  const buffers = new Map(), programs = new Map(), shaders = new Set();
  const locations = new Set();
  let vertexArray = null;
  const info = { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } };
  function dispose() {
    for (const buffer of buffers.values()) gl.deleteBuffer(buffer);
    for (const value of programs.values()) gl.deleteProgram(value.program);
    for (const shader of shaders) gl.deleteShader(shader);
    if (vertexArray) vao.remove(vertexArray);
    vertexArray = null; buffers.clear(); programs.clear(); shaders.clear();
  }
  function shader(type, source) {
    const handle = gl.createShader(type);
    if (!handle) throw new Error('Navigator shader allocation failed.');
    shaders.add(handle);
    source = source.replace(/\bvarying\b/g, 'varying mediump');
    if (webgl2) source = '#version 300 es\n' + source.replace(/\battribute\b/g, 'in')
      .replace(/\bvarying\b/g, type === gl.VERTEX_SHADER ? 'out' : 'in')
      .replace(/\bgl_FragColor\b/g, 'fragmentColor');
    const header = (type === gl.VERTEX_SHADER ? 'precision highp float;\n' : 'precision mediump float;\n') +
      (webgl2 && type === gl.FRAGMENT_SHADER ? 'out vec4 fragmentColor;\n' : '');
    source = webgl2 ? source.replace('\n', '\n' + header) : header + source;
    gl.shaderSource(handle, source); gl.compileShader(handle);
    if (!gl.getShaderParameter(handle, gl.COMPILE_STATUS)) throw new Error('Navigator shader compilation failed.');
    return handle;
  }
  try {
    if (vao) {
      vertexArray = vao.create();
      if (!vertexArray) throw new Error('Navigator vertex array allocation failed.');
    }
    for (const mesh of meshes) {
      const { material, geometry } = mesh;
      if (!programs.has(material.vertexShader)) {
        const program = gl.createProgram();
        if (!program) throw new Error('Navigator program allocation failed.');
        const value = { program, attributes: [], uniforms: [] };
        programs.set(material.vertexShader, value);
        gl.attachShader(program, shader(gl.VERTEX_SHADER, material.vertexShader));
        gl.attachShader(program, shader(gl.FRAGMENT_SHADER, material.fragmentShader));
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Navigator shader link failed.');
        for (const name of Object.keys(geometry.attributes)) {
          const location = gl.getAttribLocation(program, name);
          if (location >= 0) { value.attributes.push({ name, location }); locations.add(location); }
        }
        for (const name of Object.keys(material.uniforms)) {
          const location = gl.getUniformLocation(program, name);
          if (location !== null) value.uniforms.push({ name, location });
        }
      }
      for (const attribute of Object.values(geometry.attributes)) {
        const buffer = gl.createBuffer();
        if (!buffer) throw new Error('Navigator buffer allocation failed.');
        buffers.set(attribute, buffer);
      }
    }
    for (const handle of shaders) gl.deleteShader(handle);
    shaders.clear(); info.memory.geometries = meshes.length;
  } catch (error) { dispose(); throw error; }
  function preserve() {
    const read = name => gl.getParameter(gl[name]);
    const program = read('CURRENT_PROGRAM'), arrayBuffer = read('ARRAY_BUFFER_BINDING');
    const viewport = read('VIEWPORT'), depthMask = read('DEPTH_WRITEMASK'), depthFunc = read('DEPTH_FUNC');
    const colorMask = read('COLOR_WRITEMASK');
    const equation = [read('BLEND_EQUATION_RGB'), read('BLEND_EQUATION_ALPHA')];
    const blend = ['BLEND_SRC_RGB', 'BLEND_DST_RGB', 'BLEND_SRC_ALPHA', 'BLEND_DST_ALPHA'].map(read);
    const enabled = ['BLEND', 'DEPTH_TEST', 'CULL_FACE', 'SCISSOR_TEST', 'STENCIL_TEST', 'POLYGON_OFFSET_FILL',
      ...(webgl2 ? ['RASTERIZER_DISCARD'] : [])].map(name => [gl[name], gl.isEnabled(gl[name])]);
    const originalVao = gl.getParameter(vao.binding);
    return () => {
      vao.bind(originalVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, arrayBuffer); gl.useProgram(program);
      gl.viewport(...viewport); gl.depthMask(depthMask); gl.depthFunc(depthFunc); gl.colorMask(...colorMask);
      gl.blendEquationSeparate(...equation); gl.blendFuncSeparate(...blend);
      for (const [capability, value] of enabled) gl[value ? 'enable' : 'disable'](capability);
    };
  }
  return {
    info, dispose,
    render() {
      const restore = preserve();
      try {
        if (vao) vao.bind(vertexArray);
        gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        gl.enable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.depthMask(false);
        gl.depthFunc(gl.LEQUAL); gl.colorMask(true, true, true, true);
        gl.disable(gl.SCISSOR_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.POLYGON_OFFSET_FILL);
        if (webgl2) gl.disable(gl.RASTERIZER_DISCARD);
        gl.blendEquationSeparate(gl.FUNC_ADD, gl.FUNC_ADD);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.SRC_ALPHA, gl.ONE);
        info.render.calls = info.render.triangles = 0;
        for (let index = 0; index < meshes.length; index++) {
          const { material, geometry } = meshes[index], count = geometry.drawRange.count;
          if (!count) continue;
          const program = programs.get(material.vertexShader);
          gl.useProgram(program.program);
          for (const location of locations) gl.disableVertexAttribArray(location);
          for (const { name, location } of program.attributes) {
            const attribute = geometry.attributes[name];
            gl.bindBuffer(gl.ARRAY_BUFFER, buffers.get(attribute));
            gl.bufferData(gl.ARRAY_BUFFER, attribute.array, gl.DYNAMIC_DRAW);
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, attribute.itemSize, gl.FLOAT, false, 0, 0);
          }
          for (const { name, location } of program.uniforms) {
            const value = material.uniforms[name].value;
            if (typeof value === 'number') gl.uniform1f(location, value);
            else if (value.isColor) gl.uniform3f(location, value.r, value.g, value.b);
            else if (value.isVector2) gl.uniform2f(location, value.x, value.y);
          }
          gl.drawArrays(index < 2 ? gl.TRIANGLES : gl.POINTS, 0, count);
          info.render.calls++;
          if (index < 2) info.render.triangles += count / 3;
        }
      } finally { restore(); }
    },
  };
}

export async function createNavigatorVisuals(map, maps, {
  document: doc = document, quality = 2, onStatus = () => {}, loadThree = () => import('three'),
  now = () => performance.now(), wallNow = Date.now, shouldMount = () => true,
} = {}) {
  if (!maps.WebGLOverlayView) throw new Error('Vector-map WebGL overlays are unavailable.');
  const THREE = await loadThree();
  if (!shouldMount()) return null;
  const overlay = new maps.WebGLOverlayView();
  const motion = doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)');
  let renderer = null, disposed = false, failed = false, suspended = false, visible = true, timer = null, activity = false;
  let projectionCanvas = null;
  let level = Math.max(0, Math.min(2, quality)), autoLevel = level;
  let cpuSamples = [], cpuWindowAt = null, stableAt = null, sampledAt = null;
  let current = null, previous = null, signature = '', nodes = [], projectionDirty = true;
  const cameraMatrix = new Float64Array(16);
  let cameraWidth = 0, cameraHeight = 0;
  let transitionAt = now(), renderedAt = now(), interactionUntil = 0, highlight = '';
  let lastFrame = 0, frames = 0, ready = false;
  let requestedAt = null, redrawDelay = 0, nextFrameAt = 0;
  const telemetry = { fps: 0, frameMilliseconds: 0, drawCalls: 0, triangles: 0, particles: 0,
    geometries: 0, textures: 0, overlayCpuMilliseconds: 0, overlayCpuP95Milliseconds: null,
    mapCostMilliseconds: null, interactionMilliseconds: null };
  let interactionAt = null;
  const modeColor = mode => mode === 'walking' || mode === 'cycling' ? '#50e5c0' :
    mode === 'transit' ? '#b397ff' : '#50d8ff';
  const common = () => ({ uColor: { value: new THREE.Color('#50d8ff') },
    uViewport: { value: new THREE.Vector2(1, 1) }, uTime: { value: 0 } });
  const resources = new Set();
  const own = resource => { resources.add(resource); return resource; };
  const material = (vertexShader, fragmentShader, uniforms) => own(new THREE.ShaderMaterial({
    vertexShader, fragmentShader, uniforms,
  }));
  function ribbon() {
    const geometry = own(new THREE.BufferGeometry());
    for (const [name, size] of [['aPath', 4], ['aNormal', 2], ['aSide', 1], ['aClipW', 1]]) {
      geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array((CAPACITY - 1) * 6 * size), size));
    }
    geometry.setDrawRange(0, 0);
    const uniforms = { ...common(), uWidth: { value: 8 }, uReveal: { value: 1 }, uOpacity: { value: 1 } };
    const mesh = new THREE.Mesh(geometry, material(RIBBON_VERTEX, RIBBON_FRAGMENT, uniforms));
    return mesh;
  }
  let line, oldLine, particleGeometry, particles, nodeGeometry, nodeMesh;
  let meshes = [];
  const textureData = new Float32Array(CAPACITY * 8);
  const initializeMeshes = () => {
    try {
      meshes.push(line = ribbon()); meshes.push(oldLine = ribbon());
      particleGeometry = own(new THREE.BufferGeometry());
      particleGeometry.setAttribute('aParticle', new THREE.BufferAttribute(new Float32Array(256 * 4), 4));
      particles = new THREE.Points(particleGeometry, material(PARTICLE_VERTEX, PARTICLE_FRAGMENT, {
        ...common(), uSize: { value: 10 },
      }));
      particleGeometry.setDrawRange(0, 0);
      meshes.push(particles);
      nodeGeometry = own(new THREE.BufferGeometry());
      nodeGeometry.setAttribute('aClip', new THREE.BufferAttribute(new Float32Array(NODE_CAPACITY * 3), 3));
      nodeGeometry.setDrawRange(0, 0);
      nodeMesh = new THREE.Points(nodeGeometry, material(NODE_VERTEX, NODE_FRAGMENT, {
        ...common(), uSize: { value: 36 }, uActivity: { value: 0 },
      }));
      meshes.push(nodeMesh);
    } catch (error) { fail(error); }
  };
  overlay.onAdd = () => {};
  const projected = new Float32Array(CAPACITY * 4);
  const clipW = new Float32Array(CAPACITY);
  function disposeRenderer() {
    try { renderer?.dispose(); }
    finally { renderer = null; }
  }
  const coordinate = { lat: 0, lng: 0, altitude: 2 };
  function resetCpuWindow() {
    cpuSamples = []; cpuWindowAt = stableAt = sampledAt = null;
    telemetry.overlayCpuP95Milliseconds = null;
  }
  function govern(started, elapsed) {
    // Pauses and callbacks delayed by other canvases are not evidence of overlay load.
    if (sampledAt !== null && started - sampledAt > 1000) resetCpuWindow();
    sampledAt = started;
    cpuWindowAt ??= started;
    cpuSamples.push({ at: started, elapsed });
    while (cpuSamples[0].at < started - 3000) cpuSamples.shift();
    if (elapsed > 33) stableAt = null;
    else if (autoLevel < level) stableAt ??= started;
    if (started - cpuWindowAt < 3000) return;
    const costs = cpuSamples.map(sample => sample.elapsed).sort((a, b) => a - b);
    const p95 = costs[Math.ceil(costs.length * .95) - 1];
    telemetry.overlayCpuP95Milliseconds = p95;
    const minimum = Math.max(1, level - 1);
    if (p95 > 33) {
      if (autoLevel > minimum) {
        autoLevel = minimum; stableAt = null;
        onStatus('quality:' + NAVIGATOR_QUALITY[autoLevel].name);
      }
    } else if (autoLevel < level) {
      if (stableAt !== null && started - stableAt >= 10000) {
        autoLevel = level; resetCpuWindow();
        onStatus('quality:' + NAVIGATOR_QUALITY[autoLevel].name);
      }
    }
  }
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
    }
  }
  function wake() {
    clearTimeout(timer); timer = null;
    if (!disposed && !suspended && visible && !doc.hidden) {
      nextFrameAt = 0; requestedAt = now();
      try { overlay.requestRedraw(); } catch (error) { fail(error); }
    }
  }
  function fail(error) {
    if (disposed) return;
    clearTimeout(timer); timer = null; suspended = true; ready = false; failed = true;
    resetCpuWindow();
    telemetry.fps = telemetry.particles = telemetry.drawCalls = telemetry.triangles = 0;
    console.warn('[Frost] Navigator shared-map visual layer unavailable.', error?.message || String(error), error?.stack);
    try { overlay.setMap(null); }
    catch (detachError) { console.warn('[Frost] Navigator visual layer detach failed.', detachError?.message || String(detachError), detachError?.stack); }
    finally { dispose(); onStatus('unavailable'); }
  }
  overlay.onContextRestored = ({ gl }) => {
    if (disposed) return;
    let failure;
    try {
      if (renderer) disposeRenderer();
      renderer = sharedRenderer(gl, meshes);
      projectionCanvas = gl.canvas;
      suspended = false; projectionDirty = true;
      resetCpuWindow();
    } catch (error) { failure = error; }
    if (failure) fail(failure);
    else wake();
  };
  overlay.onContextLost = () => {
    if (disposed) return;
    clearTimeout(timer); timer = null; suspended = true; ready = false;
    resetCpuWindow();
    try { disposeRenderer(); onStatus('unavailable'); } catch (error) { fail(error); }
  };
  overlay.onDraw = ({ gl, transformer }) => {
    if (disposed || suspended || !visible || doc.hidden || !renderer) return;
    clearTimeout(timer); timer = null;
    const started = now(), profile = NAVIGATOR_QUALITY[autoLevel];
    if (requestedAt !== null) { redrawDelay = redrawDelay * .65 + (started - requestedAt) * .35; requestedAt = null; }
    const fresh = current?.fresh && wallNow() < current.expires;
    const moving = !motion.matches && (activity || started < interactionUntil || fresh && started - transitionAt < 1100);
    const fps = moving ? profile.activeFps : motion.matches || !fresh ? 0 : profile.idleFps;
    let failure;
    try {
      const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
      const pixelRatio = Math.max(1, Math.min(3, width / (gl.canvas.clientWidth || width)));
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
      particles.material.uniforms.uSize.value = (autoLevel === 2 ? 12 : 9) * pixelRatio;
      const particleCount = fresh && !motion.matches ? profile.particles : 0;
      particleGeometry.setDrawRange(0, particleCount);
      const particlePositions = particleGeometry.getAttribute('aParticle');
      for (let index = 0; index < particleCount; index++) {
        const seed = (index * .61803398875) % 1;
        const grouped = Math.floor(seed * 12) / 12 + (seed * 12 % 1) * .018;
        const progress = ((current.mode === 'transit' ? grouped : seed) + time * .065) % 1;
        let low = 0, high = current.points.length - 1;
        while (low < high) {
          const middle = Math.floor((low + high) / 2);
          if (current.lengths[middle] < progress) low = middle + 1;
          else high = middle;
        }
        const a = Math.max(0, high - 1) * 4, b = high * 4;
        const portion = Math.max(0, Math.min(1, (progress - textureData[a + 3]) /
          Math.max(.000001, textureData[b + 3] - textureData[a + 3])));
        const edge = Math.max(0, Math.min(1, (progress - reveal + .02) / .04));
        const alpha = Math.min(textureData[CAPACITY * 4 + a], textureData[CAPACITY * 4 + b]) >= .000001
          ? 1 - edge * edge * (3 - 2 * edge) : 0;
        particlePositions.setXYZW(index, ...[0, 1, 2].map(axis =>
          textureData[a + axis] + (textureData[b + axis] - textureData[a + axis]) * portion), alpha);
      }
      nodeMesh.material.uniforms.uActivity.value = motion.matches ? 0 : activity ? 1 : 0;
      nodeMesh.material.uniforms.uSize.value = (highlight ? 42 : 36) * pixelRatio;
      renderer.render();
      if (!suspended && !ready) {
        ready = true; onStatus('ready');
        if (autoLevel < level) onStatus('quality:' + NAVIGATOR_QUALITY[autoLevel].name);
      }
      const elapsed = now() - started;
      govern(started, elapsed);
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
          if (!disposed && !suspended && visible && !doc.hidden) {
            requestedAt = now();
            try { overlay.requestRedraw(); } catch (error) { fail(error); }
          }
        }, Math.max(0, nextFrameAt - now() - redrawDelay));
      }
    } catch (error) { failure = error; }
    if (failure) fail(failure);
  };
  const visibility = () => { clearTimeout(timer); timer = null; resetCpuWindow(); if (!doc.hidden) wake(); };
  doc.addEventListener('visibilitychange', visibility);
  motion.addEventListener('change', wake);
  function dispose() {
    if (disposed) return;
    disposed = true; ready = false; suspended = true; clearTimeout(timer); timer = null;
    doc.removeEventListener('visibilitychange', visibility); motion.removeEventListener('change', wake);
    disposeRenderer(); projectionCanvas = null; nodes = []; current = previous = null;
    for (const resource of resources) resource.dispose();
    resources.clear();
    telemetry.fps = telemetry.particles = telemetry.drawCalls = telemetry.triangles = telemetry.geometries = telemetry.textures = 0;
  }
  overlay.onRemove = () => {
    const unexpected = !disposed && !failed;
    dispose();
    if (unexpected) onStatus('unavailable');
  };
  // Google may defer onAdd until after the caller replays the current route.
  initializeMeshes();
  try { if (!disposed) overlay.setMap(map); }
  catch (error) { fail(error); }
  return {
    update(route, places = []) {
      if (disposed) return;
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
      projectionDirty = true; wake();
    },
    activity(value) { activity = ['checking', 'working', 'thinking', 'listening', 'speaking'].includes(value); wake(); },
    visible(value) { visible = value; clearTimeout(timer); timer = null; resetCpuWindow(); if (visible) wake(); },
    interaction() { interactionAt = now(); interactionUntil = interactionAt + 1000; wake(); },
    highlight(id) { highlight = id || ''; wake(); },
    quality(value) {
      const next = Math.max(0, Math.min(2, value));
      if (next === level) {
        if (autoLevel < level) onStatus('quality:' + NAVIGATOR_QUALITY[autoLevel].name);
        return;
      }
      level = next; autoLevel = level; resetCpuWindow(); wake();
    },
    metrics() { return { ...telemetry, quality: NAVIGATOR_QUALITY[autoLevel].name,
      selectedQuality: NAVIGATOR_QUALITY[level].name,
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
