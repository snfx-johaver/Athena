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
uniform float uGeo;
uniform vec3 uIdleColor;
uniform vec3 uWorkingColor;
uniform vec3 uSpeakingColor;
uniform float uIcon;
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
  vec3 ice = mix(uIdleColor,uWorkingColor,uProcessing);
  ice = mix(ice,uSpeakingColor,uSpeaking);
  ice = mix(ice,vec3(.76,.3,1.),uError);
  vec3 white = mix(ice,vec3(1.),.32);
  float radius = length(p);

  vec2 crystal = p;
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
    if (uIcon > .5 && uIcon < 1.5) {
      edge = 10.;
      facet = 0.;
      for (int ray=0; ray<8; ray++) {
        float angle = float(ray)*PI/4.;
        vec2 a = vec2(cos(angle),sin(angle))*(mod(float(ray),2.)<.5?.5:.27);
        float next = angle+PI/4.;
        vec2 b = vec2(cos(next),sin(next))*(mod(float(ray),2.)<.5?.27:.5);
        edge = min(edge,segment(crystal,a,b));
      }
    } else if (uIcon > 1.5 && uIcon < 2.5) {
      vec2 leaf = turn(-.55)*crystal;
      edge = abs(length(leaf/vec2(.27,.46))-1.)*.27;
      edge = min(edge,segment(leaf,vec2(0.,-.43),vec2(0.,.43)));
      facet = 0.;
      for (int vein=0; vein<3; vein++) {
        float y = -.22+float(vein)*.17;
        edge = min(edge,segment(leaf,vec2(0.,y),vec2(.19,y+.13)));
        edge = min(edge,segment(leaf,vec2(0.,y),vec2(-.19,y+.13)));
      }
    } else if (uIcon > 2.5) {
      vec2 q = abs(crystal);
      edge = abs(max(q.x,q.y)-.3);
      edge = min(edge,abs(max(q.x,q.y)-.18));
      facet = 0.;
      for (int pin=0; pin<3; pin++) {
        float x = -.18+float(pin)*.18;
        edge = min(edge,segment(crystal,vec2(x,.3),vec2(x,.48)));
        edge = min(edge,segment(crystal,vec2(x,-.3),vec2(x,-.48)));
        edge = min(edge,segment(crystal,vec2(.3,x),vec2(.48,x)));
        edge = min(edge,segment(crystal,vec2(-.3,x),vec2(-.48,x)));
      }
    }
  float snow = light(edge,.014);
  float glow = light(edge,.055+uLevel*.025)*(.48+uLevel*.9+uListening*.12+uProcessing*.4+invitationPulse*.65);
  vec3 color = (white*snow*(.9+uLevel*.6)+ice*glow)*(1.-uGeo);
  color += ice*facet*(.14+uLevel*.25)*(1.-uGeo);

  float shellRadius = .665;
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
    vec2 q = p;
    q.y /= .84+index*.045;
    q = turn(uTime*(.25+index*.09)*(ring==1?-1.:1.))*q;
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
    float tilt = -.3+index*.6;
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
    vec2 pixelPoint = floor(point*72.)/72.;
    float pixel = step(abs(p.x-pixelPoint.x),.028)*step(abs(p.y-pixelPoint.y),.028);
    color += white*mix(light(distance,.027+mod(index,3.)*.006),pixel,uGeo)*brightness;
    color += ice*light(distance,.08)*brightness*.4*(1.-uGeo);
    vec2 tangent = normalize(vec2(-sin(phase)*reach,cos(phase)*.36));
    float streak = segment(p,point,point-tangent*(.02+uProcessing*.09));
    color += ice*light(streak,.012)*brightness*(.25+uProcessing*.4)*(1.-uGeo);
  }

  // Mirrored measured frequency bands; callback-only callers use amplitude history.
  float barEnd = min(2.32,viewport.x-.3);
  for (int bar=0; bar<24; bar++) {
    float t = float(bar)/23.;
    // GPU reciprocal rounding can put the final band just above one.
    float taper = pow(max(0.,1.-t),1.6);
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
  float baseline = smoothstep(.92,1.,abs(p.x))*pow(max(0.,1.-side),1.6);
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

export function invitationAvailable(state) {
  return !!state.inviting && !state.muted && !state.processing && !state.speaking;
}

export function hologramBounds(panelWidth, placement = 'chat') {
  if (placement === 'corner') return { width: Math.max(0, Math.min(312, panelWidth)), height: 176 };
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

export function avatarOutput(renderer, target) {
  const gl = renderer.getContext();
  if (gl.isContextLost()) return { ready: false, reason: 'context-lost' };
  const width = target ? target.width : gl.drawingBufferWidth;
  const height = target ? target.height : gl.drawingBufferHeight;
  if (!width || !height) return { ready: false, reason: 'empty-buffer' };
  const priorError = gl.getError();
  const pixel = new Uint8Array(4);
  if (target) renderer.readRenderTargetPixels(target, Math.floor(width / 2), Math.floor(height / 2), 1, 1, pixel);
  else gl.readPixels(Math.floor(width / 2), Math.floor(height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  const readError = gl.getError();
  return { ready: readError === gl.NO_ERROR && pixel[3] > 0,
    reason: readError !== gl.NO_ERROR ? 'pixel-read-error' : pixel[3] ? 'visible' : 'transparent-pixel',
    priorError, readError, alpha: pixel[3], width, height, buffer: target ? 'render-target' : 'canvas' };
}

export function hasRenderedAvatar(renderer) {
  return avatarOutput(renderer).ready;
}

export function avatarStyle(presentation) {
  const theme = presentation?.theme;
  const icons = { 'stellar-core': 1, seed: 2, 'digital-brain': 3 };
  const colors = theme?.colors?.dark || {};
  return {
    icon: icons[theme?.icons?.center] || 0,
    geocities: theme?.id === 'geocities',
    idle: theme?.id && theme.id !== 'frost' ? presentation.accentColor || colors.accent || '#098cff' : '#098cff',
    working: theme?.id && theme.id !== 'frost' ? colors.accent2 || '#a62eff' : '#a62eff',
    speaking: theme?.id && theme.id !== 'frost' ? colors.accent3 || '#ff0e18' : '#ff0e18',
  };
}

export function avatarColor(style, key) {
  const original = { '#098cff': [.035, .55, 1], '#a62eff': [.65, .18, 1], '#ff0e18': [1, .055, .095] };
  const hex = style[key];
  if (original[hex]) return original[hex];
  const expanded = hex.length === 4 ? hex.slice(1).split('').map(value => value + value).join('') : hex.slice(1);
  return [0, 2, 4].map(index => parseInt(expanded.slice(index, index + 2), 16) / 255);
}

const pendingMounts = new WeakMap();
let fallbackSequence = 0;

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
  fallback.setAttribute('width', '100%');
  fallback.setAttribute('height', '100%');
  fallback.classList.add('frost-hologram-fallback');
  const svgNode = (name, attributes, parent = fallback) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    parent.appendChild(node);
    return node;
  };
  const prefix = `frost-hologram-${++fallbackSequence}`;
  const defs = svgNode('defs', {});
  const bloom = svgNode('filter', {
    id: `${prefix}-bloom`, filterUnits: 'userSpaceOnUse', x: -3, y: -1.5, width: 6, height: 3,
    'color-interpolation-filters': 'sRGB',
  }, defs);
  svgNode('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: '.018', result: 'near' }, bloom);
  svgNode('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: '.055', result: 'halo' }, bloom);
  const merge = svgNode('feMerge', {}, bloom);
  for (const input of ['halo', 'near', 'SourceGraphic']) svgNode('feMergeNode', { in: input }, merge);
  const gradient = (name, stops) => {
    const node = svgNode('radialGradient', { id: `${prefix}-${name}` }, defs);
    for (const [offset, color, opacity] of stops) {
      svgNode('stop', { offset, 'stop-color': color, 'stop-opacity': opacity }, node);
    }
    return `url(#${prefix}-${name})`;
  };
  const glintFill = gradient('glint', [
    ['0%', '#fff', 1], ['18%', '#fff', .85], ['38%', 'currentColor', .6], ['100%', 'currentColor', 0],
  ]);
  const shellFill = gradient('shell', [
    ['0%', 'currentColor', 0], ['65%', 'currentColor', .015],
    ['92%', 'currentColor', .035], ['98%', 'currentColor', .2], ['100%', 'currentColor', 0],
  ]);
  const stage = svgNode('g', { filter: `url(#${prefix}-bloom)` });
  const shell = svgNode('circle', { r: '.665', fill: shellFill, 'stroke-width': '.008', opacity: '.55' }, stage);
  const seams = svgNode('g', { fill: 'none', 'stroke-width': '.006', opacity: '.13' }, stage);
  for (const angle of [0, 60, 120]) {
    svgNode('ellipse', { rx: '.65', ry: '.16', transform: `rotate(${angle})` }, seams);
  }
  const crystal = svgNode('g', { 'data-hologram-part': 'crystal' }, stage);
  let branchPath = 'M0 0V-.52';
  for (let branch = 0; branch < 3; branch++) {
    const y = .19 + branch * .105;
    const extent = .105 - branch * .018;
    branchPath += `M0 ${-y}L${extent} ${-y - .1}M0 ${-y}L${-extent} ${-y - .1}`;
  }
  for (let arm = 0; arm < 6; arm++) {
    const node = svgNode('g', { transform: `rotate(${arm * 60})` }, crystal);
    svgNode('path', { d: 'M0 0L.052-.26L0-.52L-.052-.26Z', fill: 'currentColor', stroke: 'none', opacity: '.14' }, node);
    svgNode('path', { d: branchPath, 'stroke-width': '.014' }, node);
    svgNode('path', { d: branchPath, stroke: '#fff', 'stroke-width': '.005', opacity: '.65' }, node);
  }
  const themeCenter = svgNode('path', {
    fill: 'none', 'stroke-width': '.65', transform: 'scale(.021666667)',
  }, crystal);
  const rings = [0, 1, 2].map(index => {
    const radius = .75 + index * .07;
    const node = svgNode('g', { 'data-hologram-part': 'ring' }, stage);
    const line = svgNode('circle', {
      r: radius, 'stroke-width': '.008', 'stroke-dasharray': '.12 .025 .03 .025', opacity: '.55',
    }, node);
    let ticks = '';
    for (let tick = 0; tick < 60; tick++) {
      const angle = tick * Math.PI / 30;
      ticks += `M${Math.cos(angle) * (radius - .022)} ${Math.sin(angle) * (radius - .022)}L${Math.cos(angle) * (radius + .022)} ${Math.sin(angle) * (radius + .022)}`;
    }
    svgNode('path', { d: ticks, stroke: '#fff', 'stroke-width': '.005', opacity: '.3' }, node);
    const scan = svgNode('circle', {
      r: radius, 'stroke-width': '.012', 'stroke-dasharray': `.1 ${2 * Math.PI * radius - .1}`,
      stroke: '#fff', opacity: '.8',
    }, node);
    return { node, line, scan };
  });
  const orbits = [0, 1].map(index => {
    const node = svgNode('g', { 'data-hologram-part': 'orbit' }, stage);
    const line = svgNode('ellipse', { rx: '1.72', ry: .38 + index * .07, 'stroke-width': '.007', opacity: '.5' }, node);
    const glint = svgNode('circle', { r: '.07', fill: glintFill, stroke: 'none' }, node);
    return { node, line, glint };
  });
  svgNode('circle', { r: '.12', fill: glintFill, stroke: 'none', opacity: '.8' }, stage);
  const particles = Array.from({ length: 42 }, (_, index) => {
    const node = svgNode('g', { 'data-hologram-part': 'particle' }, stage);
    const circle = svgNode('circle', { r: .08 + index % 3 * .006, fill: glintFill, stroke: 'none' }, node);
    const streak = svgNode('path', { 'stroke-width': '.008', opacity: '.45' }, node);
    const pixel = svgNode('rect', { x: '-.028', y: '-.028', width: '.056', height: '.056',
      fill: 'currentColor', stroke: 'none', visibility: 'hidden' }, node);
    return { node, circle, streak, pixel };
  });
  const spectrum = svgNode('g', { 'data-hologram-part': 'spectrum', 'stroke-width': '.012', stroke: '#fff' }, stage);
  const bars = Array.from({ length: 24 }, () => [-1, 1].map(() => svgNode('path', {}, spectrum)));
  let fallbackReach = 1, fallbackBarEnd = 2.32;
  host.appendChild(fallback);
  const paperclip = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  paperclip.setAttribute('viewBox', '-0.6 -0.58 1.2 1.2');
  paperclip.classList.add('frost-hologram-paperclip');
  paperclip.setAttribute('aria-hidden', 'true');
  const clipNode = (name, attributes, parent = paperclip) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    parent.appendChild(node);
    return node;
  };
  const paperclipRoot = clipNode('g', { 'data-hologram-part': 'paperclip' });
  const paperclipBody = clipNode('path', {
    fill: 'none', stroke: '#778696', 'stroke-width': '.07', 'stroke-linecap': 'round',
    'stroke-linejoin': 'round', 'data-hologram-part': 'paperclip-wire',
  }, paperclipRoot);
  clipNode('path', {
    fill: 'none', stroke: '#e7eef6', 'stroke-width': '.022', 'stroke-linecap': 'round',
    'stroke-linejoin': 'round', opacity: '.95', 'data-hologram-part': 'paperclip-highlight',
  }, paperclipRoot);
  const paperclipHighlight = paperclipRoot.children[1];
  const eyes = [-.12, .12].map(x => {
    clipNode('path', {
      d: `M${x - .09} -.455 Q${x} -.51 ${x + .09} -.455`,
      fill: 'none', stroke: '#283747', 'stroke-width': '.025', 'stroke-linecap': 'round',
    }, paperclipRoot);
    const group = clipNode('g', { transform: `translate(${x} -.36)` }, paperclipRoot);
    const eyeball = clipNode('g', {}, group);
    clipNode('ellipse', { cx: 0, cy: 0, rx: '.09', ry: '.075', fill: '#fff', stroke: '#536477', 'stroke-width': '.018' }, eyeball);
    const pupil = clipNode('circle', { cx: 0, cy: 0, r: '.035', fill: '#101b2c' }, eyeball);
    const highlight = clipNode('circle', { cx: '-.009', cy: '-.012', r: '.01', fill: '#fff' }, eyeball);
    return { eyeball, pupil, highlight };
  });
  host.appendChild(paperclip);
  const stylesheet = document.createElement('link');
  stylesheet.rel = 'stylesheet';
  stylesheet.href = '/ui/styles/frost-hologram.css?v=18';
  stylesheet.onerror = () => dispose();
  document.head.appendChild(stylesheet);
  orb.appendChild(host);
  panel.classList.add('frost-hologram-mounted');

  let disposed = false;
  let renderer, geometry, material, scene, camera, canvas, renderTarget, displayScene, displayMaterial;
  let frame = 0, previous = 0, elapsed = 0, level = 0, measured = 0, measuredAt = -Infinity, errorAt = -Infinity;
  let nextHistory = 0, inView = true, initialized = false;
  let blankFrames = 0;
  const history = new Float32Array(12);
  const uniforms = {
    uSize: { value: null }, uTime: { value: 0 }, uLevel: { value: 0 },
    uProcessing: { value: 0 }, uListening: { value: 0 }, uSpeaking: { value: 0 }, uError: { value: 0 },
    uInvite: { value: 0 },
    uGeo: { value: 0 },
    uBars: { value: new Float32Array(24) },
    uIdleColor: { value: null }, uWorkingColor: { value: null }, uSpeakingColor: { value: null },
    uIcon: { value: 0 },
  };
  let visualStyle;
  let pointer = null;
  const centerPaths = [
    '',
    'M0-24L7-10L24 0L7 10L0 24L-7 10L-24 0L-7-10Z',
    'M-14 17Q-24-15 16-24Q29 12-14 17ZM-14 17L16-24M-8 9L8 8M-2 1L-7-10M5-8L18-9',
    'M-14-14H14V14H-14ZM-8-8H8V8H-8ZM-8-22V-14M0-22V-14M8-22V-14M-8 14V22M0 14V22M8 14V22M-22-8H-14M-22 0H-14M-22 8H-14M14-8H22M14 0H22M14 8H22',
  ];
  function syncAvatarStyle() {
    if (disposed) return;
    visualStyle = avatarStyle(window.SNFXInstancePresentation);
    uniforms.uIcon.value = visualStyle.icon;
    uniforms.uGeo.value = visualStyle.geocities ? 1 : 0;
    host.classList.toggle('frost-hologram-geocities', visualStyle.geocities);
    uniforms.uIdleColor.value?.setRGB(...avatarColor(visualStyle, 'idle'));
    uniforms.uWorkingColor.value?.setRGB(...avatarColor(visualStyle, 'working'));
    uniforms.uSpeakingColor.value?.setRGB(...avatarColor(visualStyle, 'speaking'));
    for (let arm = 0; arm < 6; arm++) crystal.children[arm].style.visibility =
      visualStyle.icon || visualStyle.geocities ? 'hidden' : '';
    themeCenter.setAttribute('d', centerPaths[visualStyle.icon]);
  }
  syncAvatarStyle();
  window.addEventListener?.('snfx:instance-presentation', syncAvatarStyle);
  window.SNFXInstancePresentationReady?.then(syncAvatarStyle);

  function drawFallback() {
    if (host.classList.contains('frost-hologram-ready')) return;
    const time = elapsed;
    const idle = avatarColor(visualStyle, 'idle');
    const working = avatarColor(visualStyle, 'working');
    const speaking = avatarColor(visualStyle, 'speaking');
    const color = `rgb(${idle.map((value, index) => {
      const active = value + (working[index] - value) * uniforms.uProcessing.value;
      const voiced = active + (speaking[index] - active) * uniforms.uSpeaking.value;
      return Math.round((voiced + ([.76, .3, 1][index] - voiced) * uniforms.uError.value) * 255);
    }).join(', ')})`;
    fallback.style.color = color;
    fallback.style.stroke = color;
    shell.setAttribute('r', .665);
    seams.setAttribute('transform', `rotate(${time * .35 * 180 / Math.PI})`);
    rings.forEach(({ node, line, scan }, index) => {
      const rotation = time * (.25 + index * .09) * (index === 1 ? -1 : 1) * 180 / Math.PI;
      node.setAttribute('transform', `scale(1 ${.84 + index * .045})`);
      line.setAttribute('transform', `rotate(${rotation})`);
      scan.setAttribute('transform', `rotate(${(time * 1.1 + index * 2) * 180 / Math.PI})`);
    });
    orbits.forEach(({ node, line, glint }, index) => {
      const tilt = -.3 + index * .6;
      node.setAttribute('transform', `rotate(${tilt * 180 / Math.PI})`);
      line.setAttribute('rx', 1.72 * fallbackReach);
      const angle = time * (index ? -.45 : .65) + index * Math.PI;
      glint.setAttribute('cx', Math.cos(angle) * 1.72 * fallbackReach);
      glint.setAttribute('cy', Math.sin(angle) * (.38 + index * .07));
    });
    particles.forEach(({ node, circle, streak, pixel }, index) => {
      const angle = index * 2.39996 + time * (.13 + index % 3 * .045);
      const drift = (index * .618 + time * .045) % 1;
      const radius = .73 + drift * 1.45;
      const life = Math.min(1, drift / .15) * Math.min(1, (1 - drift) / .25);
      const glint = .55 + .75 * Math.pow(Math.sin(index * 5 + time * 1.4) * .5 + .5, 8);
      const x = Math.cos(angle) * fallbackReach * radius;
      const y = Math.sin(angle) * .36 * radius;
      const px = visualStyle.geocities ? Math.floor(x * 72) / 72 : x;
      const py = visualStyle.geocities ? Math.floor(y * 72) / 72 : y;
      node.setAttribute('transform', `translate(${px} ${py})`);
      const brightness = Math.min(1, life * (glint + level * .4 + uniforms.uProcessing.value * .65));
      node.setAttribute('opacity', brightness);
      circle.setAttribute('visibility', visualStyle.geocities ? 'hidden' : '');
      streak.setAttribute('visibility', visualStyle.geocities ? 'hidden' : '');
      pixel.setAttribute('visibility', visualStyle.geocities ? '' : 'hidden');
      if (visualStyle.geocities) pixel.setAttribute('opacity', brightness);
      const trail = .02 + uniforms.uProcessing.value * .09;
      const tx = -Math.sin(angle) * fallbackReach, ty = Math.cos(angle) * .36;
      const length = Math.hypot(tx, ty);
      streak.setAttribute('d', `M0 0L${-tx / length * trail} ${-ty / length * trail}`);
    });
    bars.forEach((pair, index) => pair.forEach((bar, side) => {
      const t = index / 23;
      const x = (side ? 1 : -1) * (.97 + (fallbackBarEnd - .97) * t);
      const taper = Math.pow(1 - t, 1.6);
      const height = uniforms.uBars.value[index] * .48 * taper;
      bar.setAttribute('d', `M${x} ${-height}V${height}`);
      bar.setAttribute('opacity', Math.min(1, Math.max(0, (height - .001) / .014)) * Math.sqrt(taper));
    }));
  }

  function drawPaperclip() {
    if (!visualStyle.geocities) return;
    const rect = host.getBoundingClientRect();
    const gazeX = pointer ? Math.max(-1, Math.min(1, (pointer.x - rect.left - rect.width / 2) / Math.max(1, rect.height))) : 0;
    const gazeY = pointer ? Math.max(-1, Math.min(1, (pointer.y - rect.top - rect.height / 2) / Math.max(1, rect.height))) : 0;
    const sway = Math.sin(elapsed * 1.4);
    const bend = Math.max(-.07, Math.min(.07, gazeX * .035 + sway * .018 + level * .025));
    const leftTop = -.29 + bend, leftBottom = -.29 - bend;
    const rightTop = .29 + bend, rightBottom = .29 - bend;
    const wirePath = `M -0.16 -0.31 C ${leftTop} -0.36 ${leftTop} -0.26 ${leftTop} -0.17 L ${leftBottom} 0.27 C ${leftBottom} 0.47 ${rightBottom} 0.47 ${rightBottom} 0.27 L ${rightTop} -0.2 C ${rightTop} -0.36 0.12 -0.36 0.12 -0.2 V 0.2 C 0.12 0.32 -0.12 0.32 -0.12 0.2 V -0.12`;
    paperclipBody.setAttribute('d', wirePath);
    paperclipHighlight.setAttribute('d', wirePath);
    paperclipRoot.setAttribute('transform', `rotate(${gazeX * 4 + sway * 2 + level * 2}) scale(.7 1)`);
    const blinkPhase = elapsed % 3.7;
    const blink = blinkPhase < .12 || (blinkPhase > .18 && blinkPhase < .25);
    eyes.forEach(({ eyeball, pupil, highlight }) => {
      eyeball.setAttribute('transform', blink ? 'scale(1 .08)' : '');
      const x = gazeX * .045, y = gazeY * .035;
      pupil.setAttribute('cx', x.toFixed(3));
      pupil.setAttribute('cy', y.toFixed(3));
      highlight.setAttribute('cx', (x - .009).toFixed(3));
      highlight.setAttribute('cy', (y - .012).toFixed(3));
    });
  }

  function resize() {
    if (disposed) return;
    const bounds = hologramBounds(corner ? orb.clientWidth : panel.clientWidth, placement);
    host.style.width = `${bounds.width}px`;
    host.style.height = `${bounds.height}px`;
    const viewport = bounds.width / bounds.height * 1.22;
    fallback.setAttribute('viewBox', `${-viewport} -1.22 ${viewport * 2} 2.44`);
    fallbackReach = Math.min(1, Math.max(.1, (viewport - .28) / 2.5));
    fallbackBarEnd = Math.min(2.32, viewport - .3);
    if (renderer && bounds.width && bounds.height) {
      host.classList.remove('frost-hologram-ready');
      blankFrames = 0;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
      renderer.setSize(bounds.width, bounds.height, false);
      renderTarget.setSize(canvas.width, canvas.height);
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
    if (disposed || document.hidden || !inView || (!corner && !panel.classList.contains('open'))) return;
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
    const inviting = invitationAvailable(state) && !speaking && !processing && now-errorAt > 900;
    const invitation = typeof state.wakePhrase === 'string'
      ? (state.wakePhrase ? `${state.wakePhrase}...` : '') : `Hey ${state.wakeName || 'Frost'}...`;
    if (status.getAttribute('data-wake-invitation') !== invitation) status.setAttribute('data-wake-invitation', invitation);
    status.classList.toggle('frost-hologram-invitation', inviting);
    uniforms.uInvite.value = smoothState(uniforms.uInvite.value, inviting ? 1 : 0, seconds);
    uniforms.uSpeaking.value = smoothState(uniforms.uSpeaking.value, speaking, seconds);
    uniforms.uProcessing.value = smoothState(uniforms.uProcessing.value, processing, seconds);
    uniforms.uListening.value = smoothState(uniforms.uListening.value,
      !state.muted && (state.listening || mode.listening) && !speaking && !processing ? 1 : 0, seconds);
    elapsed += seconds;
    uniforms.uTime.value = elapsed;
    uniforms.uLevel.value = level;
    uniforms.uError.value = Math.max(0, 1-(now-errorAt)/900);
    status.classList.toggle('frost-hologram-idle-label', isIdleStatus());
    drawPaperclip();
    drawFallback();
    if (!renderer) {
      frame = requestAnimationFrame(draw);
      return;
    }
    try {
      renderer.setRenderTarget(renderTarget);
      renderer.render(scene, camera);
      if (!renderer) return;
      renderer.setRenderTarget(null);
      renderer.render(displayScene, camera);
      if (!renderer) return;
      if (!host.classList.contains('frost-hologram-ready')) {
        const output = avatarOutput(renderer, renderTarget);
        if (!output.ready) {
          if (++blankFrames >= 3 || output.reason === 'context-lost') {
            console.warn('[Frost] Avatar GPU output rejected; using animated SVG.', output);
            fail();
            return;
          }
          frame = requestAnimationFrame(draw);
          return;
        }
      }
      host.classList.add('frost-hologram-ready');
    } catch (error) {
      fail(error);
      return;
    }
    frame = requestAnimationFrame(draw);
  }

  function wake() {
    if (disposed) return;
    if (!host.isConnected) { dispose(); return; }
    stopFrame();
    status.classList.toggle('frost-hologram-idle-label', isIdleStatus());
    if (!document.hidden && inView && (corner || panel.classList.contains('open'))) {
      frame = requestAnimationFrame(draw);
    }
  }

  function releaseWebGL() {
    stopFrame();
    geometry?.dispose();
    material?.dispose();
    displayMaterial?.dispose();
    renderTarget?.dispose();
    canvas?.removeEventListener('webglcontextlost', contextLost);
    renderer?.dispose();
    renderer?.forceContextLoss();
    geometry = material = displayMaterial = renderTarget = renderer = null;
    canvas?.remove();
    canvas = null;
  }

  function fail(error) {
    if (error) console.warn('[Frost] Avatar renderer unavailable; using animated SVG.', error);
    releaseWebGL();
    host.classList.remove('frost-hologram-ready');
    wake();
  }

  function contextLost(event) {
    event.preventDefault();
    fail();
  }
  function trackPointer(event) {
    if (!visualStyle.geocities) return;
    pointer = { x: event.clientX, y: event.clientY };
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
  window.addEventListener?.('pointermove', trackPointer, { passive: true });
  resize();
  wake();

  // Import failure must not prevent Frost voice/chat setup from completing.
  import('three').then(THREE => {
    if (disposed || initialized) return;
    initialized = true;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: false, powerPreference: 'low-power' });
      renderer.setClearColor(0x000000, 0);
      canvas = renderer.domElement;
      canvas.className = 'frost-hologram-canvas';
      canvas.addEventListener('webglcontextlost', contextLost);
      host.appendChild(canvas);
      scene = new THREE.Scene();
      camera = new THREE.Camera();
      geometry = new THREE.PlaneGeometry(2, 2);
      uniforms.uSize.value = new THREE.Vector2(1, 1);
      uniforms.uIdleColor.value = new THREE.Color().setRGB(...avatarColor(visualStyle, 'idle'));
      uniforms.uWorkingColor.value = new THREE.Color().setRGB(...avatarColor(visualStyle, 'working'));
      uniforms.uSpeakingColor.value = new THREE.Color().setRGB(...avatarColor(visualStyle, 'speaking'));
      // Keep shader RGBA unblended until the final copy to the transparent canvas.
      renderTarget = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false, stencilBuffer: false });
      material = new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms, depthTest: false, depthWrite: false });
      scene.add(new THREE.Mesh(geometry, material));
      displayMaterial = new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader: 'varying vec2 vUv; uniform sampler2D image; void main() { gl_FragColor = texture2D(image, vUv); }',
        uniforms: { image: { value: renderTarget.texture } },
        transparent: true, depthTest: false, depthWrite: false,
      });
      displayScene = new THREE.Scene();
      displayScene.add(new THREE.Mesh(geometry, displayMaterial));
      renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
        console.warn('[Frost] Avatar shader compilation failed.', {
          program: gl.getProgramInfoLog(program), vertex: gl.getShaderInfoLog(vertex), fragment: gl.getShaderInfoLog(fragment),
        });
        fail();
      };
      resize();
      wake();
    } catch (error) {
      fail(error);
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
    window.removeEventListener?.('pointermove', trackPointer);
    window.removeEventListener?.('snfx:instance-presentation', syncAvatarStyle);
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
