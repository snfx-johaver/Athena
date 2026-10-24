// Presentation only: readAudio observes existing capture/playback audio.
// No typing/token pulses or fabricated success events feed these effects.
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
uniform float uSpeaking;
uniform float uError;
uniform float uInvite;
uniform float uBars[24];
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
  vec2 viewport = vec2(uSize.x/uSize.y,1.)*1.22;
  float reach = min(1.,max(.1,(viewport.x-.28)/2.5));
  vec2 p = (vUv-.5)*viewport*2.0;
  float invitationPulse = pow(max(0.,sin(uTime*.65)),18.)*uInvite;
  p -= vec2(sin(uTime*.9)*.07,sin(uTime*1.35)*.12)*uInvite;
  p = turn(sin(uTime*.65)*.065*uInvite)*p/(1.+uInvite*.045+invitationPulse*.07);
  vec3 ice = mix(vec3(.035,.55,1.),vec3(.65,.18,1.),uProcessing);
  ice = mix(ice,vec3(1.,.055,.095),uSpeaking);
  ice = mix(ice,vec3(.76,.3,1.),uError);
  vec3 white = mix(ice,vec3(1.),.32);
  float radius = length(p);
  float breath = sin(uTime*1.3)*(.015+uProcessing*.02);
  vec2 crystal = turn(uTime*.12)*p/(1.+breath+uLevel*.07);
  crystal.x /= .94+.06*cos(uTime*.55);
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
  float snow = light(edge,.014);
  float glow = light(edge,.055+uLevel*.025)*(.48+uLevel*.9+uListening*.12+uProcessing*.4+invitationPulse*.65);
  vec3 color = white*snow*(.9+uLevel*.6)+ice*glow;
  color += ice*facet*(.14+uLevel*.25);

  float shellRadius = .665+breath+uLevel*.065;
  float rim = light(abs(radius-shellRadius),.012);
  float sphereZ = sqrt(max(0.,shellRadius*shellRadius-radius*radius));
  float refract = sin(atan(p.y,p.x)*12.+sphereZ*27.-uTime*1.2)*.5+.5;
  float shell = rim*(.4+.35*refract);
  color += ice*shell;
  color += ice*light(abs(radius-shellRadius),.055)*.14;
  // Sparse crystalline seams on the transparent shell, not a solid globe.
  float seam = light(abs(sin(atan(p.y,p.x)*3.+sphereZ*9.-uTime*.35)),.045);
  color += ice*seam*.14*step(radius,shellRadius)*smoothstep(.3,.65,radius);

  for (int ring=0; ring<3; ring++) {
    float index = float(ring);
    vec2 q = turn(uTime*(.25+index*.09)*(ring==1?-1.:1.))*p;
    q.y /= .84+index*.045;
    float angle = atan(q.y,q.x);
    float r = .75+index*.07;
    float dash = smoothstep(.16,.23,fract(angle*(6.+index)/PI-uTime*.22+index*.3));
    float line = light(abs(length(q)-r),.008)*dash;
    float scan = pow(max(0.,cos(angle-uTime*1.1-index*2.)),24.);
    float voicePulse = light(abs(length(q)-(.72+fract(uTime*.9)*.25)),.025)*uLevel;
    color += ice*line*(.48+scan*(.9+uProcessing*.35));
    color += ice*light(abs(length(q)-r),.032)*dash*.12;
    color += ice*voicePulse*.35;
    float workPulse = light(abs(length(q)-(.6+fract(uTime*.6+index*.33)*.34)),.022);
    color += ice*workPulse*uProcessing*.65;
    float ticks = pow(abs(cos(angle*30.)),52.);
    color += white*ticks*step(r-.022,length(q))*step(length(q),r+.022)*.3;
  }

  // Tilted orbital paths and moving glints remain decorative, not audio data.
  for (int orbit=0; orbit<2; orbit++) {
    float index = float(orbit);
    float tilt = -.3+index*.6+sin(uTime*.28+index)*.12;
    vec2 q = turn(tilt)*p;
    q /= vec2(1.72*reach,.38+index*.07);
    float angle = atan(q.y,q.x);
    float trail = .3+.7*pow(.5+.5*cos(angle-uTime*(.65-index*1.1)),3.);
    color += ice*light(abs(length(q)-1.),.009)*trail*.65;
    float phase = uTime*(.65-index*1.1)+index*PI;
    vec2 point = turn(-tilt)*(vec2(cos(phase),sin(phase))*vec2(1.72*reach,.38+index*.07));
    float distance = length(p-point);
    color += white*light(distance,.022)*1.5+ice*light(distance,.07)*.45;
  }

  float nucleus = light(radius,.052+uLevel*.012);
  color += white*nucleus*(.65+uLevel*.8+uListening*.12);
  color += ice*light(radius,.17+uLevel*.05)*(.26+uLevel*.5);
  color += ice*light(abs(radius-(.62+invitationPulse*.27)),.035)*invitationPulse*.55;
  color += white*nucleus*invitationPulse*.5;

  for (int particle=0; particle<42; particle++) {
    float index = float(particle);
    float phase = index*2.39996+uTime*(.13+mod(index,3.)*.045);
    float drift = fract(index*.618+uTime*.045);
    float r = .73+drift*1.45;
    vec2 point = vec2(cos(phase)*reach,sin(phase)*.36)*r;
    float life = smoothstep(0.,.15,drift)*(1.-smoothstep(.75,1.,drift));
    float glint = .55+.75*pow(sin(index*5.+uTime*1.4)*.5+.5,8.);
    float distance = length(p-point);
    float brightness = life*(glint+uLevel*.4+uProcessing*.65);
    color += white*light(distance,.027+mod(index,3.)*.006)*brightness;
    color += ice*light(distance,.08)*brightness*.4;
    vec2 tangent = normalize(vec2(-sin(phase)*reach,cos(phase)*.36));
    float streak = segment(p,point,point-tangent*(.02+uProcessing*.09));
    color += ice*light(streak,.012)*brightness*(.25+uProcessing*.4);
  }

  // Mirrored measured frequency bands; callback-only callers use amplitude history.
  float barEnd = min(2.32,viewport.x-.3);
  for (int bar=0; bar<24; bar++) {
    float t = float(bar)/23.;
    float taper = pow(1.-t,1.6);
    float x = mix(.97,barEnd,t);
    float height = uBars[bar]*.48*taper;
    float dx = abs(abs(p.x)-x);
    float cap = 1.-smoothstep(max(0.,height-.014),height+.01,abs(p.y));
    float body = (1.-smoothstep(.007,.019,dx))*cap;
    float rim = light(abs(dx-.011),.004)*cap;
    float tip = light(abs(abs(p.y)-height),.009)*(1.-smoothstep(.009,.018,dx));
    float sheen = light(p.y-height*.35,.012)*body;
    float visible = smoothstep(.001,.015,height)*sqrt(taper);
    color += (ice*body*.2+white*rim*.45+white*tip*.28+white*sheen*.25)*visible;
  }
  float side = clamp((abs(p.x)-.95)/max(.01,barEnd-.95),0.,1.);
  float baseline = smoothstep(.92,1.,abs(p.x))*pow(1.-side,1.6);
  color += ice*light(p.y,.009)*baseline*uLevel*.3;
  color *= 1.-smoothstep(.96,1.,max(abs(vUv.x*2.-1.),abs(vUv.y*2.-1.)));
  float alpha = clamp(max(color.r,max(color.g,color.b)),0.,1.);
  gl_FragColor = vec4(color/max(alpha,.001),alpha);
}`;

export function normalizeLevel(value) {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

export function interpolateFrequencyBands(bands, output = new Float32Array(24)) {
  for (let bar = 0; bar < 24; bar++) {
    const position = bar*11/23;
    const lower = Math.floor(position);
    const blend = position-lower;
    output[bar] = bands[lower]*(1-blend)+bands[Math.min(11, lower+1)]*blend;
  }
  return output;
}

export function smoothLevel(current, target, seconds) {
  const duration = target > current ? .045 : .24;
  return current + (target-current)*(1-Math.exp(-Math.max(0, seconds)/duration));
}

export function smoothState(current, target, seconds) {
  return current + (target-current)*(1-Math.exp(-Math.max(0, seconds)/.32));
}

export function invitationAvailable(state, level) {
  return !!state.inviting && !state.muted && !state.processing && !state.speaking && level < .08;
}

export function hologramBounds(panelWidth, placement = 'chat') {
  if (placement === 'corner') return { width: 156, height: 156*176/400 };
  return {
    height: 176,
    width: Math.max(0, Math.min(400, panelWidth-32)),
  };
}

export function presentationMode(name) {
  return {
    listening: name === 'listening' ? 1 : 0,
    processing: ['arming', 'thinking', 'transcribing', 'executing', 'synthesizing', 'streaming'].includes(name) ? 1 : 0,
  };
}

export function hasRenderedAvatar(renderer) {
  const gl = renderer.getContext();
  if (gl.isContextLost()) return false;
  const pixel = new Uint8Array(4);
  gl.readPixels(Math.floor(gl.drawingBufferWidth / 2), Math.floor(gl.drawingBufferHeight / 2),
    1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  return gl.getError() === gl.NO_ERROR && pixel[3] > 0;
}

const pendingMounts = new WeakMap();

export function mountFrostHologram({ panel, readState, isIdleStatus, readAudio, disposeAudio, placement = 'chat' }) {
  if (pendingMounts.has(panel)) return pendingMounts.get(panel);
  if (panel.classList.contains('frost-hologram-mounted')) return null;
  const corner = placement === 'corner';
  const orb = panel.querySelector(corner ? '.frost-orb-cloud' : '.frost-panel-orb');
  const icon = panel.querySelector('.frost-avatar-icon') || panel.querySelector('.frost-panel-icon');
  const status = panel.querySelector(corner ? '.frost-orb-label' : '.frost-header-status');
  if (!orb || !icon || !status) return null;
  // The user chose a fixed 128px header; only its available width needs layout.
  if (!panel.clientWidth) {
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
      if (!panel.clientWidth) return;
      stopWaiting();
      mounted = mountFrostHologram({ panel, readState, isIdleStatus, readAudio, disposeAudio, placement });
    };
    const waitingResize = new ResizeObserver(retry);
    waitingResize.observe(panel);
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
        if (!mounted) disposeAudio?.();
      },
    };
    pendingMounts.set(panel, handle);
    return handle;
  }
  const host = document.createElement('span');
  host.className = 'frost-hologram';
  host.style.cssText = 'position:absolute;top:0;left:50%;transform:translateX(-50%);display:block;overflow:hidden;contain:strict;pointer-events:none';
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
  stylesheet.href = '/ui/styles/frost-hologram.css?v=6';
  stylesheet.onerror = () => dispose();
  document.head.appendChild(stylesheet);
  orb.appendChild(host);
  panel.classList.add('frost-hologram-mounted');

  let disposed = false;
  let renderer, geometry, material, scene, camera, canvas;
  let frame = 0, previous = 0, elapsed = 0, level = 0, measured = 0, measuredAt = -Infinity, errorAt = -Infinity;
  let nextHistory = 0, inView = true, initialized = false;
  const history = new Float32Array(12);
  const uniforms = {
    uSize: { value: null }, uTime: { value: 0 }, uLevel: { value: 0 },
    uProcessing: { value: 0 }, uListening: { value: 0 }, uSpeaking: { value: 0 }, uError: { value: 0 },
    uInvite: { value: 0 },
    uBars: { value: new Float32Array(24) },
  };

  function resize() {
    if (disposed) return;
    const bounds = hologramBounds(panel.clientWidth, placement);
    host.style.width = `${bounds.width}px`;
    host.style.height = `${bounds.height}px`;
    if (renderer && bounds.width && bounds.height) {
      host.classList.remove('frost-hologram-ready');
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
    if (disposed || !renderer || document.hidden || !inView || (!corner && !panel.classList.contains('open'))) return;
    const seconds = previous ? Math.min(.1, (now-previous)/1000) : 0;
    previous = now;
    const state = readState();
    const mode = presentationMode(state.name);
    const audio = readAudio?.();
    if (state.muted) {
      measured = 0;
      measuredAt = -Infinity;
    }
    const target = audio ? normalizeLevel(audio.level) : !state.muted && now-measuredAt < 250 ? measured : 0;
    level = smoothLevel(level, target, seconds);
    if (audio?.bands) {
      for (let band = 0; band < 12; band++) history[band] = smoothLevel(history[band], normalizeLevel(audio.bands[band]), seconds);
    } else if (state.muted) history.fill(0);
    else if (now >= nextHistory) {
      history.copyWithin(1, 0, 11);
      history[0] = level;
      nextHistory = now+45;
    }
    interpolateFrequencyBands(history, uniforms.uBars.value);
    const speaking = (audio ? audio.speaking : state.speaking) ? 1 : 0;
    const processing = !speaking && (state.processing || mode.processing) ? 1 : 0;
    const inviting = invitationAvailable(state, target) && !speaking && !processing && now-errorAt > 900;
    status.classList.toggle('frost-hologram-invitation', inviting);
    uniforms.uInvite.value = smoothState(uniforms.uInvite.value, inviting ? 1 : 0, seconds);
    uniforms.uSpeaking.value = smoothState(uniforms.uSpeaking.value, speaking, seconds);
    uniforms.uProcessing.value = smoothState(uniforms.uProcessing.value, processing, seconds);
    uniforms.uListening.value = smoothState(uniforms.uListening.value,
      !state.muted && (state.listening || mode.listening) && !speaking && !processing ? 1 : 0, seconds);
    elapsed += seconds*(1+level*.85+uniforms.uProcessing.value*2.6);
    uniforms.uTime.value = elapsed;
    uniforms.uLevel.value = level;
    uniforms.uError.value = Math.max(0, 1-(now-errorAt)/900);
    status.classList.toggle('frost-hologram-idle-label', isIdleStatus());
    try {
      renderer.render(scene, camera);
      if (!renderer) return;
      if (!host.classList.contains('frost-hologram-ready') && !hasRenderedAvatar(renderer)) {
        console.warn('[Frost] Avatar GPU output is unavailable; showing the SVG fallback.');
        fail();
        return;
      }
      host.classList.add('frost-hologram-ready');
    } catch {
      fail();
      return;
    }
    frame = requestAnimationFrame(draw);
  }

  function wake() {
    if (disposed) return;
    if (!host.isConnected) { dispose(); return; }
    stopFrame();
    status.classList.toggle('frost-hologram-idle-label', isIdleStatus());
    if (renderer && !document.hidden && inView && (corner || panel.classList.contains('open'))) {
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
    disposeAudio?.();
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
    canvas?.removeEventListener('webglcontextlost', contextLost);
    releaseWebGL();
    disposeAudio?.();
    stylesheet.remove();
    host.remove();
    panel.classList.remove('frost-hologram-mounted');
    status.classList.remove('frost-hologram-idle-label');
    status.classList.remove('frost-hologram-invitation');
  }

  return {
    audio(value) {
      if (!disposed && !readState().muted) {
        measured = normalizeLevel(value);
        measuredAt = performance.now();
      }
    },
    error() { if (!disposed) { errorAt = performance.now(); wake(); } },
    dispose,
  };
}
