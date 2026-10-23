// Presentation only: audio() accepts Frost.js's existing measured microphone
// callback, never the mixed global level (which also carries typing/token pulses).
// No output analyser/frequency bins or success event exist at this UI boundary,
// so output audio, spectral bars and success pulses are deliberately not invented.
const vertexShader = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const fragmentShader = `
precision highp float;
varying vec2 vUv;
uniform vec2 uSize;
uniform float uTime;
uniform float uLevel;
uniform float uProcessing;
uniform float uListening;
uniform float uError;
uniform float uHistory[12];
const float PI = 3.14159265359;

mat2 turn(float a) { return mat2(cos(a), -sin(a), sin(a), cos(a)); }
float segment(vec2 p, vec2 a, vec2 b) {
  vec2 v = b-a;
  return length(p-a-v*clamp(dot(p-a,v)/dot(v,v),0.0,1.0));
}
float light(float distance, float width) {
  return exp(-distance*distance/(width*width));
}
void main() {
  vec2 p = (vUv-.5)*vec2(uSize.x/uSize.y,1.0)*2.0;
  vec3 ice = mix(vec3(.23,.76,1.),vec3(.76,.57,1.),uError);
  vec3 white = vec3(.82,.97,1.);
  float radius = length(p);
  float breath = sin(uTime*.85)*.008;
  vec2 crystal = p/(1.+breath+uLevel*.035);
  float edge = 10.;
  float facet = 0.;
  for (int arm=0; arm<6; arm++) {
    vec2 q = turn(float(arm)*PI/3.)*crystal;
    edge = min(edge,segment(q,vec2(0.),vec2(0.,.52)));
    for (int branch=0; branch<3; branch++) {
      float y = .19+float(branch)*.105;
      float extent = .105-float(branch)*.018;
      edge = min(edge,segment(q,vec2(0.,y),vec2(extent,y+.1)));
      edge = min(edge,segment(q,vec2(0.,y),vec2(-extent,y+.1)));
    }
    float taper = max(0.,1.-abs(q.y-.26)/.26);
    facet += (1.-smoothstep(.0,max(.001,.052*taper),abs(q.x)))*step(.0,q.y)*step(q.y,.52);
  }
  float snow = light(edge,.011);
  float glow = light(edge,.038)*(.12+uLevel*.13);
  vec3 color = white*snow*(.82+uLevel*.18)+ice*glow;
  color += ice*facet*.055;

  float shellRadius = .665+breath+uLevel*.018;
  float rim = light(abs(radius-shellRadius),.009);
  float sphereZ = sqrt(max(0.,shellRadius*shellRadius-radius*radius));
  float refract = sin(atan(p.y,p.x)*12.+sphereZ*27.)*.5+.5;
  float shell = rim*(.13+.14*refract);
  color += ice*shell;
  // Sparse crystalline seams on the transparent shell, not a solid globe.
  float seam = light(abs(sin(atan(p.y,p.x)*3.+sphereZ*9.)),.028);
  color += ice*seam*.045*step(radius,shellRadius)*smoothstep(.3,.65,radius);

  for (int ring=0; ring<3; ring++) {
    float index = float(ring);
    vec2 q = turn(uTime*(.065+index*.028)*(ring==1?-1.:1.))*p;
    q.y /= .86+index*.06;
    float angle = atan(q.y,q.x);
    float r = .75+index*.07;
    float dash = smoothstep(.16,.23,fract(angle*(6.+index)/PI+index*.3));
    float line = light(abs(length(q)-r),.0045)*dash;
    float scan = pow(max(0.,cos(angle-uTime*(.6+uProcessing*.9)-index*2.)),38.);
    color += ice*line*(.15+scan*(.5+uProcessing*.35));
    float ticks = pow(abs(cos(angle*30.)),52.);
    color += ice*ticks*step(r-.015,length(q))*step(length(q),r+.015)*.08;
  }

  float nucleus = light(radius,.052+uLevel*.012);
  color += white*nucleus*(.65+uLevel*.35);
  color += ice*light(radius,.14)*(.12+uLevel*.08);

  for (int particle=0; particle<18; particle++) {
    float index = float(particle);
    float phase = index*2.39996+uTime*(.018+mod(index,3.)*.006);
    float r = .59+fract(index*.618)*.27;
    vec2 point = vec2(cos(phase),sin(phase))*r;
    float glint = .12+.12*pow(sin(index*5.+uTime*.7)*.5+.5,8.);
    color += white*light(length(p-point),.006+mod(index,3.)*.001)*(glint+uLevel*.23);
  }

  // Mirrored recent measured amplitudes; these are not frequency bins.
  for (int bar=0; bar<12; bar++) {
    float x = .98+float(bar)*.095;
    float height = uHistory[bar]*(.10+.10*(1.-float(bar)/12.));
    float line = 1.-smoothstep(.006,.016,abs(abs(p.x)-x));
    float envelope = 1.-smoothstep(height,height+.018,abs(p.y));
    color += ice*line*envelope*step(.004,height)*(.28+uListening*.18);
  }
  float alpha = clamp(max(color.r,max(color.g,color.b)),0.,1.);
  gl_FragColor = vec4(color/max(alpha,.001),alpha);
}`;

export function normalizeLevel(value) {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

export function smoothLevel(current, target, seconds) {
  const duration = target > current ? .045 : .24;
  return current + (target-current)*(1-Math.exp(-Math.max(0, seconds)/duration));
}

export function hologramBounds(iconHeight, labelHeight, orbHeight, panelWidth) {
  return {
    height: Math.max(0, Math.min(64, orbHeight, 2*(iconHeight+labelHeight))),
    width: Math.max(0, Math.min(176, panelWidth-128)),
  };
}

export function presentationMode(name) {
  return {
    listening: name === 'listening' ? 1 : 0,
    processing: ['arming', 'thinking', 'transcribing', 'executing', 'synthesizing', 'streaming'].includes(name) ? 1 : 0,
  };
}

const pendingMounts = new WeakMap();

export function mountFrostHologram({ panel, readState, isIdleStatus }) {
  if (pendingMounts.has(panel)) return pendingMounts.get(panel);
  if (panel.classList.contains('frost-hologram-mounted')) return null;
  const orb = panel.querySelector('.frost-panel-orb');
  const icon = panel.querySelector('.frost-panel-icon');
  const status = panel.querySelector('.frost-header-status');
  if (!orb || !icon || !status) return null;
  const originalIconHeight = icon.offsetHeight;
  const originalLabelHeight = status.offsetHeight;
  // Wait for real layout instead of guessing a baseline or permanently missing
  // headers initially hidden by display:none on the panel or an ancestor.
  if (!originalIconHeight || !orb.offsetHeight) {
    let mounted = null;
    let cancelled = false;
    const stopWaiting = () => {
      waitingResize.disconnect();
      waitingMutation.disconnect();
      pendingMounts.delete(panel);
    };
    const retry = () => {
      if (cancelled || mounted) return;
      if (!panel.isConnected) { handle.dispose(); return; }
      if (!icon.offsetHeight || !orb.offsetHeight) return;
      stopWaiting();
      mounted = mountFrostHologram({ panel, readState, isIdleStatus });
    };
    const waitingResize = new ResizeObserver(retry);
    waitingResize.observe(orb);
    waitingResize.observe(icon);
    const waitingMutation = new MutationObserver(retry);
    waitingMutation.observe(panel, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    waitingMutation.observe(document.body, { childList: true, subtree: true });
    const handle = {
      audio(value) { mounted?.audio(value); },
      error() { mounted?.error(); },
      dispose() {
        if (cancelled) return;
        cancelled = true;
        stopWaiting();
        mounted?.dispose();
      },
    };
    pendingMounts.set(panel, handle);
    return handle;
  }
  const host = document.createElement('span');
  host.className = 'frost-hologram';
  host.style.cssText = 'position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);display:block;overflow:hidden;contain:strict;pointer-events:none';
  host.setAttribute('aria-hidden', 'true');
  const fallback = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  fallback.setAttribute('viewBox', '-100 -40 200 80');
  fallback.setAttribute('width', '100%');
  fallback.setAttribute('height', '100%');
  fallback.classList.add('frost-hologram-fallback');
  for (let arm=0; arm<6; arm++) {
    const branch = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    branch.setAttribute('d', 'M0 0V-24 M0-10L7-17 M0-10L-7-17 M0-17L5-22 M0-17L-5-22');
    branch.setAttribute('transform', `rotate(${arm*60})`);
    fallback.appendChild(branch);
  }
  host.appendChild(fallback);
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = '/ui/styles/frost-hologram.css?v=1';
  stylesheet.onerror = () => dispose();
  document.head.appendChild(stylesheet);
  orb.appendChild(host);
  panel.classList.add('frost-hologram-mounted');

  let disposed = false;
  let renderer, geometry, material, scene, camera, canvas;
  let frame = 0, previous = 0, elapsed = 0, level = 0, measured = 0, measuredAt = -Infinity, errorAt = -Infinity;
  let nextHistory = 0, inView = true, initialized = false;
  const history = new Float32Array(12);
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const uniforms = {
    uSize: { value: null }, uTime: { value: 0 }, uLevel: { value: 0 },
    uProcessing: { value: 0 }, uListening: { value: 0 }, uError: { value: 0 },
    uHistory: { value: history },
  };

  function resize() {
    if (disposed) return;
    const bounds = hologramBounds(originalIconHeight, originalLabelHeight,
      orb.offsetHeight, panel.clientWidth);
    host.style.width = `${bounds.width}px`;
    host.style.height = `${bounds.height}px`;
    if (renderer && bounds.width && bounds.height) {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
      renderer.setSize(bounds.width, bounds.height, false);
      uniforms.uSize.value.set(bounds.width, bounds.height);
    }
  }

  function stopFrame() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    previous = 0;
  }

  function draw(now) {
    frame = 0;
    if (disposed || !renderer || document.hidden || !inView || !panel.classList.contains('open')) return;
    const seconds = previous ? Math.min(.1, (now-previous)/1000) : 0;
    previous = now;
    const state = readState();
    const mode = presentationMode(state.name);
    if (state.muted || motion.matches) {
      measured = 0;
      measuredAt = -Infinity;
    }
    const target = !state.muted && !motion.matches && now-measuredAt < 250 ? measured : 0;
    level = motion.matches || state.muted ? 0 : smoothLevel(level, target, seconds);
    if (motion.matches || state.muted) history.fill(0);
    else if (now >= nextHistory) {
      history.copyWithin(1, 0, 11);
      history[0] = level;
      nextHistory = now+45;
    }
    elapsed += motion.matches ? 0 : seconds*(1+level*.4);
    uniforms.uTime.value = elapsed;
    uniforms.uLevel.value = level;
    uniforms.uListening.value = mode.listening;
    uniforms.uProcessing.value = mode.processing;
    uniforms.uError.value = motion.matches ? 0 : Math.max(0, 1-(now-errorAt)/900);
    status.classList.toggle('frost-hologram-idle-label', isIdleStatus());
    try {
      renderer.render(scene, camera);
      if (!renderer) return;
      host.classList.add('frost-hologram-ready');
    } catch {
      fail();
      return;
    }
    if (!motion.matches) frame = requestAnimationFrame(draw);
  }

  function wake() {
    if (disposed) return;
    if (!host.isConnected) { dispose(); return; }
    stopFrame();
    status.classList.toggle('frost-hologram-idle-label', isIdleStatus());
    if (renderer && !document.hidden && inView && panel.classList.contains('open')) {
      frame = requestAnimationFrame(draw);
    }
  }

  function releaseWebGL() {
    stopFrame();
    geometry?.dispose();
    material?.dispose();
    canvas?.removeEventListener('webglcontextlost', contextLost);
    renderer?.dispose();
    renderer?.forceContextLoss();
    geometry = material = renderer = null;
    canvas?.remove();
    canvas = null;
  }

  function fail() {
    releaseWebGL();
    host.classList.remove('frost-hologram-ready');
  }

  function contextLost(event) {
    event.preventDefault();
    fail();
  }

  const resizeObserver = new ResizeObserver(() => { resize(); wake(); });
  resizeObserver.observe(orb);
  resizeObserver.observe(panel);
  const visibilityObserver = new IntersectionObserver(entries => {
    inView = entries[0].isIntersecting;
    wake();
  });
  visibilityObserver.observe(host);
  const mutations = new MutationObserver(() => {
    if (!host.isConnected) dispose();
    else wake();
  });
  mutations.observe(panel, { attributes: true, attributeFilter: ['class'] });
  mutations.observe(status, { childList: true, characterData: true, subtree: true });
  const removalObserver = new MutationObserver(() => {
    if (!host.isConnected) dispose();
  });
  removalObserver.observe(document.body, { childList: true, subtree: true });
  document.addEventListener('visibilitychange', wake);
  motion.addEventListener('change', wake);
  resize();
  wake();

  // Import failure must not prevent Frost voice/chat setup from completing.
  import('three').then(THREE => {
    if (disposed || initialized) return;
    initialized = true;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
      renderer.setClearColor(0x000000, 0);
      canvas = renderer.domElement;
      canvas.className = 'frost-hologram-canvas';
      canvas.addEventListener('webglcontextlost', contextLost);
      host.appendChild(canvas);
      scene = new THREE.Scene();
      camera = new THREE.Camera();
      geometry = new THREE.PlaneGeometry(2, 2);
      uniforms.uSize.value = new THREE.Vector2(1, 1);
      material = new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms, transparent: true, depthTest: false, depthWrite: false });
      scene.add(new THREE.Mesh(geometry, material));
      renderer.debug.onShaderError = fail;
      resize();
      wake();
    } catch {
      fail();
    }
  }).catch(fail);

  function dispose() {
    if (disposed) return;
    disposed = true;
    resizeObserver.disconnect();
    visibilityObserver.disconnect();
    mutations.disconnect();
    removalObserver.disconnect();
    document.removeEventListener('visibilitychange', wake);
    motion.removeEventListener('change', wake);
    canvas?.removeEventListener('webglcontextlost', contextLost);
    releaseWebGL();
    stylesheet.remove();
    host.remove();
    panel.classList.remove('frost-hologram-mounted');
    status.classList.remove('frost-hologram-idle-label');
  }

  return {
    audio(value) {
      if (!disposed && !readState().muted && !motion.matches) {
        measured = normalizeLevel(value);
        measuredAt = performance.now();
      }
    },
    error() { if (!disposed) { errorAt = performance.now(); wake(); } },
    dispose,
  };
}
