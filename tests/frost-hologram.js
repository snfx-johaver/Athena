'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../public/js/frost/hologram.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../public/ui/styles/frost-hologram.css'), 'utf8');
const frost = fs.readFileSync(path.join(__dirname, '../public/js/frost/Frost.js'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
let passed = 0;
function check(name, run) {
  run();
  console.log(`ok ${++passed} - ${name}`);
}

check('text submission uses working avatar hooks without mounting a legacy renderer', () => {
  const stateStart = app.indexOf('      var FROST_STATE_HUE =');
  const stateEnd = app.indexOf('      var messagesEl =', stateStart);
  const typingStart = app.indexOf('      function showTyping()');
  const typingEnd = app.indexOf('      // Markdown is substituted', typingStart);
  assert(stateStart >= 0 && stateEnd > stateStart && typingStart >= 0 && typingEnd > typingStart);
  const bridge = app.slice(stateStart, stateEnd);
  const typing = app.slice(typingStart, typingEnd);
  const nodes = [];
  const window = { _frostSetAudioLevel() {} };
  const context = {
    window, performance, setInterval: () => 1, clearInterval() {},
    document: {
      createElement: () => ({ remove() { nodes.splice(nodes.indexOf(this), 1); } }),
      getElementById: id => nodes.find(node => node.id === id),
    },
    messagesEl: { appendChild: node => nodes.push(node), scrollHeight: 100 },
  };
  vm.runInNewContext(bridge + typing, context);
  context.showTyping();
  assert.equal(nodes.length, 1, 'The actual text-dispatch prologue must reach its waiting indicator');
  assert.equal(window._frostGetVisualState(), 'speaking');
  context.hideTyping();
  assert.equal(nodes.length, 0);
  window._frostSetSpeaking(false);
  assert.equal(window._frostGetVisualState(), 'idle');
  window._frostSetListening(true);
  assert.equal(window._frostGetVisualState(), 'listening');
  window._frostSetSpeaking(false);
  assert.equal(window._frostGetVisualState(), 'listening', 'An inactive speaking hook cannot retire listening');
  window._frostSetVisualState('thinking');
  window._frostSetListening(false);
  assert.equal(window._frostGetVisualState(), 'thinking', 'An inactive listening hook cannot retire processing');
  delete window._frostSetSpeaking;
  assert.throws(() => context.showTyping(), /_frostSetSpeaking is not a function/,
    'Removing the real bridge must reproduce the production submission failure');
});

function fixture(threeFactory, presentation) {
  const observers = [];
  const listeners = new Map();
  const frames = new Map();
  let nextFrame = 0;
  let imports = 0;
  function element() {
    const classes = new Set();
    return {
      children: [], attributes: {}, style: {}, isConnected: true, offsetHeight: 32, clientWidth: 800,
      classList: {
        add: value => classes.add(value),
        remove: value => classes.delete(value),
        contains: value => classes.has(value),
        toggle(value, on) { if (on) classes.add(value); else classes.delete(value); },
      },
      setAttribute(key, value) { this.attributes[key] = value; },
      getAttribute(key) { return this.attributes[key] ?? null; },
      addEventListener() {},
      removeEventListener() {},
      appendChild(child) {
        if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1);
        this.children.push(child);
        child.parent = this;
        return child;
      },
      remove() { this.isConnected = false; },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 64 }),
    };
  }
  class Observer {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(target) { (this.targets ||= []).push(target); }
    disconnect() { this.disconnected = true; }
  }
  const orb = element();
  orb.offsetHeight = 64;
  const icon = element();
  const status = element();
  status.offsetHeight = 12;
  const panel = element();
  panel.classList.add('open');
  panel.querySelector = selector => ({
    '.frost-panel-orb': orb, '.frost-panel-icon': icon, '.frost-header-status': status,
    '.frost-orb-cloud': orb, '.frost-orb-label': status,
  })[selector];
  const document = {
    head: element(), body: element(), hidden: false,
    createElement: element, createElementNS: element,
    addEventListener: name => listeners.set(name, true),
    removeEventListener: name => listeners.delete(name),
  };
  const window = {
    matchMedia: () => motion, devicePixelRatio: 2, SNFXInstancePresentation: presentation,
    addEventListener: (name, callback) => listeners.set(`window:${name}`, callback),
    removeEventListener: name => listeners.delete(`window:${name}`),
  };
  const motion = {
    matches: false,
    addEventListener: name => listeners.set(`motion:${name}`, true),
    removeEventListener: name => listeners.delete(`motion:${name}`),
  };
  const context = {
    document, window,
    ResizeObserver: Observer, IntersectionObserver: Observer, MutationObserver: Observer,
    Float32Array, performance: { now: () => 100 },
    requestAnimationFrame: callback => { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame: id => frames.delete(id),
    loadThree: () => ({ then(callback) { callback(threeFactory(element)); return { catch() {} }; } }),
  };
  const script = threeFactory ? source.replace("import('three')", 'loadThree()') : source;
  vm.runInNewContext(script.replace(/^export /gm, '') +
    '\nglobalThis.api = { normalizeLevel, interpolateFrequencyBands, smoothLevel, smoothState, invitationAvailable, hologramBounds, presentationMode, avatarStyle, avatarColor, avatarOutput, hasRenderedAvatar, mountFrostHologram };',
  context, { importModuleDynamically() { imports++; return Promise.reject(new Error('offline fallback')); } });
  return { ...context.api, document, motion, panel, orb, icon, status, observers, listeners, frames,
    window,
    tick(now) { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback(now)); },
    imports: () => imports };
}

const f = fixture();
check('fractional GPU tapers remain finite when reciprocal rounding exceeds the last band', () => {
  const shader = source.match(/const fragmentShader = `([\s\S]*?)`;/)[1];
  const expressions = [...shader.matchAll(/pow\((max\(0\.,1\.-(?:t|side)\)),1\.6\)/g)];
  assert.equal(expressions.length, 2, 'Both fractional spectrum powers must guard their domain');
  for (const [, expression] of expressions) {
    for (const value of [0, .5, 1, Math.fround(1 + 2 ** -23)]) {
      const result = Math.pow(vm.runInNewContext(expression, { max: Math.max, t: value, side: value }), 1.6);
      assert.ok(Number.isFinite(result));
      assert.ok(result >= 0 && result <= 1);
      if (value >= 1) assert.equal(result, 0);
    }
  }
  assert.ok(Number.isNaN(Math.pow(1 - Math.fround(1 + 2 ** -23), 1.6)),
    'The unguarded control must reproduce a non-finite contribution, even with silent audio');
});
check('GPU readiness requires visible avatar pixels, not only a successful render call', () => {
  let alpha = 255, lost = false, error = 0, prior = 0;
  let calls = 0;
  const gl = {
    drawingBufferWidth: 400, drawingBufferHeight: 176,
    RGBA: 6408, UNSIGNED_BYTE: 5121, NO_ERROR: 0,
    isContextLost: () => lost, getError: () => (++calls % 2 ? prior : error),
    readPixels(x, y, width, height, format, type, pixel) {
      assert.deepEqual([x, y, width, height, format, type], [200, 88, 1, 1, 6408, 5121]);
      pixel[3] = alpha;
    },
  };
  const renderer = { getContext: () => gl };
  assert.equal(f.hasRenderedAvatar(renderer), true);
  alpha = 0;
  assert.equal(f.hasRenderedAvatar(renderer), false);
  alpha = 255;
  prior = 1282;
  assert.equal(f.hasRenderedAvatar(renderer), true, 'a stale unrelated error must not reject visible output');
  prior = 0;
  error = 1282;
  assert.equal(f.hasRenderedAvatar(renderer), false);
  assert.equal(f.avatarOutput(renderer).reason, 'pixel-read-error');
  error = 0;
  lost = true;
  assert.equal(f.hasRenderedAvatar(renderer), false);
  assert.equal(f.avatarOutput(renderer).reason, 'context-lost');
  lost = false;
  gl.drawingBufferWidth = 0;
  assert.equal(f.avatarOutput(renderer).reason, 'empty-buffer');
  assert.match(source, /avatarOutput\(renderer, renderTarget\)[\s\S]*?blankFrames >= 3[\s\S]*?fail\(\);[\s\S]*?return;[\s\S]*?host\.classList\.add\('frost-hologram-ready'\)/);
  lost = false;
  const target = { width: 200, height: 88 };
  let targetAlpha = 255;
  renderer.readRenderTargetPixels = (actual, x, y, width, height, pixel) => {
    assert.equal(actual, target);
    assert.deepEqual([x, y, width, height], [100, 44, 1, 1]);
    pixel[3] = targetAlpha;
  };
  assert.equal(f.avatarOutput(renderer, target).ready, true,
    'Explicit target readback must not depend on an empty default canvas buffer');
  assert.equal(f.avatarOutput(renderer, target).buffer, 'render-target');
  targetAlpha = 0;
  assert.equal(f.avatarOutput(renderer, target).ready, false,
    'An explicit framebuffer must still reject truly transparent shader output');
});
check('GPU draws and verifies the same unblended target, copies it once, and releases both passes', () => {
  function gpuFixture(alpha, presentation) {
    const trace = [], disposed = [];
    let currentTarget = null, targetFrame = false;
    const g = fixture(element => ({
      WebGLRenderer: class {
        constructor(options) {
          assert.equal(options.antialias, false, 'The full-screen analytic shader needs no canvas MSAA');
          this.domElement = element();
          this.debug = {};
        }
        setClearColor() {}
        setPixelRatio(ratio) { this.ratio = ratio; }
        setSize(width, height) { this.domElement.width = width * this.ratio; this.domElement.height = height * this.ratio; }
        setRenderTarget(target) { currentTarget = target; }
        getContext() {
          return { isContextLost: () => false, getError: () => 0, NO_ERROR: 0,
            readPixels() { assert.fail('The default framebuffer is not the verification source'); } };
        }
        render(scene) {
          const material = scene.mesh.material;
          if (currentTarget) {
            assert.notEqual(material.transparent, true, 'Avoid premultiplying shader output twice');
            assert.match(material.fragmentShader, /float nucleus/);
            targetFrame = true;
            trace.push('shader');
          } else {
            assert.equal(material.transparent, true);
            assert.equal(material.uniforms.image.value, target.texture);
            assert.match(material.fragmentShader, /gl_FragColor = texture2D\(image, vUv\)/);
            trace.push('copy');
          }
        }
        readRenderTargetPixels(actual, x, y, width, height, pixel) {
          assert.equal(actual, target);
          assert.equal(targetFrame, true);
          assert.deepEqual([x, y], [Math.floor(target.width / 2), Math.floor(target.height / 2)]);
          trace.push('read');
          pixel[3] = alpha;
        }
        dispose() { disposed.push('renderer'); }
        forceContextLoss() { disposed.push('context'); }
      },
      WebGLRenderTarget: class {
        constructor() { target = this; this.texture = {}; }
        setSize(width, height) { this.width = width; this.height = height; }
        dispose() { disposed.push('target'); }
      },
      ShaderMaterial: class {
        constructor(options) { Object.assign(this, options); }
        dispose() { disposed.push(this.uniforms.image ? 'copy' : 'shader'); }
      },
      Scene: class { add(mesh) { this.mesh = mesh; } },
      Camera: class {},
      PlaneGeometry: class { dispose() { disposed.push('geometry'); } },
      Mesh: class { constructor(geometry, material) { Object.assign(this, { geometry, material }); } },
      Vector2: class { set(x, y) { Object.assign(this, { x, y }); } },
      Color: class { setRGB() { return this; } },
    }), presentation);
    let target;
    const handle = g.mountFrostHologram({ panel: g.panel, readState: () => ({ name: 'idle' }), isIdleStatus: () => true });
    return { g, handle, trace, disposed };
  }
  const visible = gpuFixture(255);
  visible.g.tick(100);
  assert.deepEqual(visible.trace, ['shader', 'copy', 'read']);
  assert.equal(visible.g.orb.children[0].classList.contains('frost-hologram-ready'), true);
  visible.handle.dispose();
  assert.deepEqual(visible.disposed.sort(), ['context', 'copy', 'geometry', 'renderer', 'shader', 'target']);
  const geo = gpuFixture(255, { theme: { id: 'geocities' } });
  geo.g.tick(100);
  const root = geo.g.orb.children[0].children[1].children[0];
  const wire = root.children[0], eye = root.children[3].children[0];
  const initialWire = wire.attributes.d;
  assert.equal(geo.g.orb.children[0].classList.contains('frost-hologram-ready'), true);
  geo.g.listeners.get('window:pointermove')({ clientX: 799, clientY: 32 });
  geo.g.tick(200);
  assert.notEqual(wire.attributes.d, initialWire, 'paperclip bends after GPU readiness');
  assert.equal(eye.children[1].attributes.cx, '0.045', 'pupils track after GPU readiness');
  assert.equal(eye.attributes.transform, 'scale(1 .08)');
  geo.g.tick(400);
  geo.g.tick(500);
  assert.equal(eye.attributes.transform, '', 'blink completes after GPU readiness');
  geo.handle.dispose();
  const transparent = gpuFixture(0);
  for (const time of [100, 200, 300]) transparent.g.tick(time);
  assert.equal(transparent.g.orb.children[0].classList.contains('frost-hologram-ready'), false);
  assert.deepEqual(transparent.disposed.sort(), ['context', 'copy', 'geometry', 'renderer', 'shader', 'target']);
  assert.equal(transparent.g.frames.size, 1, 'Rejected GPU output must leave the animated fallback running');
  transparent.handle.dispose();
});
check('audio accepts only finite normalized measured values', () => {
  for (const value of [NaN, Infinity, -Infinity, undefined, '0.5', -4]) {
    assert.equal(f.normalizeLevel(value), 0);
  }
  assert.equal(f.normalizeLevel(.4), .4);
  assert.equal(f.normalizeLevel(4), 1);
});
check('attack is faster than release and smoothing is frame-rate independent', () => {
  assert.ok(f.smoothLevel(0, 1, .05) > 1-f.smoothLevel(1, 0, .05));
  let split = 0;
  for (let i=0; i<10; i++) split = f.smoothLevel(split, .8, .01);
  assert.ok(Math.abs(split-f.smoothLevel(0, .8, .1)) < 1e-10);
  assert.equal(f.smoothLevel(.4, 1, 0), .4);
  assert.equal(f.smoothLevel(.4, 1, -1), .4);
});
check('enlarged overlapping centerpiece remains bounded by available panel width', () => {
  for (const panelWidth of [100, 180, 320, 390, 720]) {
    const size = f.hologramBounds(panelWidth);
    assert.equal(size.height, 176);
    assert.ok(size.width <= 400);
    assert.ok(size.width <= panelWidth-32);
  }
  assert.equal(f.hologramBounds(390).width, 358);
  assert.equal(f.hologramBounds(20).width, 0);
});
check('corner keeps the full-size visible core instead of shrinking the rendered artwork', () => {
  const corner = fixture();
  corner.panel.classList.remove('open');
  corner.orb.clientWidth = 216;
  const bounds = corner.hologramBounds(200, 'corner');
  assert.equal(bounds.width, 200);
  assert.equal(bounds.height, 176);
  const coreDiameter = size => .665 * size.height / 1.22;
  assert.ok(coreDiameter(bounds) >= 95, 'Measure the visible shell, not its CSS wrapper');
  assert.ok(coreDiameter({ height: 68.64 }) < 38, 'The old renderer must fail the visible-size requirement');
  assert.equal(corner.hologramBounds(800, 'corner').width, 312);
  assert.equal(corner.hologramBounds(264, 'corner').width, 264);
  assert.match(css, /\.frost-orb\.frost-hologram-mounted\s*\{[^}]*zoom:\s*1\.25/,
    'The homepage must cancel the site-wide 80% density like the command center');
  assert.match(app, /orb\.querySelector\('\.frost-orb-cloud'\)\.appendChild\(muteBtn\)/,
    'The mute button must anchor beside the visible core, not the wide decorative canvas');
  const handle = corner.mountFrostHologram({
    panel: corner.panel, placement: 'corner',
    readState: () => ({ name: 'idle', muted: true }), isIdleStatus: () => true,
  });
  assert.ok(handle);
  assert.equal(corner.orb.children[0].style.width, '216px',
    'Reserve the rest of the corner widget width for its controls');
  assert.equal(corner.orb.children[0].style.height, '176px');
  corner.orb.clientWidth = 152;
  corner.observers.find(observer => observer.targets?.includes(corner.orb)).callback();
  assert.equal(corner.orb.children[0].style.width, '152px',
    'Resize the artwork to its own column on narrow viewports');
  assert.equal(corner.panel.classList.contains('frost-hologram-mounted'), true);
  handle.dispose();
  assert.equal(corner.panel.classList.contains('frost-hologram-mounted'), false);
  assert.ok(corner.observers.every(observer => observer.disconnected));
});
check('corner bounds include the controls and keep the wake label above the bottom edge', () => {
  const launcher = css.match(/\.frost-orb\.frost-hologram-mounted\s*\{([^}]+)\}/)[1];
  assert.match(launcher, /bottom:\s*max\(8px, env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(launcher, /left:\s*max\(8px, env\(safe-area-inset-left, 0px\)\)/);
  assert.match(launcher, /max-width:\s*calc\(100vw - max\(8px, env\(safe-area-inset-left, 0px\)\) - max\(8px, env\(safe-area-inset-right, 0px\)\)\)/);
  assert.match(css, /\.frost-orb\.frost-hologram-mounted \.frost-orb-cloud\s*\{[^}]*width:\s*calc\(100% - 72px\)/);
  assert.match(css, /\.frost-orb\.frost-hologram-mounted \.frost-mute-btn\.frost-mic-mute\s*\{[^}]*left:\s*calc\(100% \+ 40px\)/);
  const label = css.match(/\.frost-orb\.frost-hologram-mounted \.frost-orb-label\s*\{([^}]+)\}/)[1];
  assert.match(label, /bottom:\s*100%/);
  assert.match(label, /max-width:\s*100%/);
  assert.match(label, /overflow-wrap:\s*anywhere/);
});
check('state colors and intensity ease continuously at any frame rate', () => {
  assert.equal(f.smoothState(0, 1, 0), 0);
  assert.equal(f.smoothState(.3, 1, -1), .3);
  assert.ok(f.smoothState(0, 1, .1) > 0 && f.smoothState(0, 1, .1) < .5);
  let split = 0;
  for (let i=0; i<10; i++) split = f.smoothState(split, 1, .01);
  assert.ok(Math.abs(split-f.smoothState(0, 1, .1)) < 1e-10);
  assert.ok(f.smoothState(0, 1, 2) > .99);
  assert.match(source, /mix\(uIdleColor,uWorkingColor,uProcessing\)/);
  assert.match(source, /mix\(ice,uSpeakingColor,uSpeaking\)/);
});
check('glass bars interpolate measured bands and taper smoothly to a contained endpoint', () => {
  assert.match(source, /bar<24/);
  assert.match(source, /float height = uBars\[bar\]\*\.48\*taper/);
  assert.match(source, /float taper = pow\(max\(0\.,1\.-t\),1\.6\)/);
  assert.match(source, /min\(2\.32,viewport\.x-\.3\)/);
  assert.match(source, /vec2\(uSize\.x\/uSize\.y,1\.\)\*1\.22/);
  assert.match(source, /vec2\(cos\(phase\)\*reach,sin\(phase\)\*\.36\)\*r/);
  assert.match(source, /vec2\(1\.72\*reach,\.38\+index\*\.07\)/);
  assert.match(source, /light\(distance,\.027\+mod\(index,3\.\)\*\.006\)/);
  assert.match(source, /color \*= 1\.-smoothstep\(\.96,1\./);
  assert.match(source, /ice\*body\*\.2\+white\*rim\*\.45/);
  assert.match(source, /particle<42/);
  assert.match(source, /elapsed \+= seconds;/);
});
check('frequency interpolation matches the original shader without repeating it per pixel', () => {
  const output = new Float32Array(24);
  for (const bands of [new Float32Array(12), new Float32Array(12).fill(1),
    Float32Array.from({ length: 12 }, (_, i) => i/11),
    Float32Array.from({ length: 12 }, (_, i) => i%2)]) {
    assert.equal(f.interpolateFrequencyBands(bands, output), output);
    for (let bar = 0; bar < 24; bar++) {
      let value = 0, weight = 0;
      for (let band = 0; band < 12; band++) {
        const blend = Math.max(0, 1-Math.abs(bar*11/23-band));
        value += bands[band]*blend;
        weight += blend;
      }
      assert.ok(Math.abs(output[bar]-value/weight) < 1e-7);
    }
  }
  assert.doesNotMatch(source.slice(source.indexOf('for (int bar'), source.indexOf('float side =')), /for \(int band/);
});
check('idle invitation requires an available microphone and yields to real activity', () => {
  const idle = { inviting: true, muted: false };
  assert.equal(f.invitationAvailable(idle, 0), true);
  for (const flag of ['muted', 'processing', 'speaking']) {
    assert.equal(f.invitationAvailable({ ...idle, [flag]: true }, 0), false);
  }
  assert.equal(f.invitationAvailable({ inviting: false }, 0), false);
  assert.equal(f.invitationAvailable(idle, .2), true, 'Ambient microphone level is not detected speech');
  assert.match(css, /content: attr\(data-wake-invitation\)/);
  assert.match(css, /font-style: italic/);
  const coordinates = source.slice(source.indexOf('  vec2 p = (vUv-.5)'), source.indexOf('  vec3 ice ='));
  assert.match(coordinates, /invitationPulse/);
  assert.doesNotMatch(coordinates.split('\n').slice(1).join('\n'), /\bp\s*[-+*/]?=/,
    'Invitation must not translate, rotate or scale the whole shader avatar');
  assert.match(css, /@keyframes frostInvite/);
  assert.match(css, /animation: frostInvite 2\.4s ease-in-out infinite/);
  const invitationAnimation = css.match(/@keyframes frostInvite\s*\{([\s\S]*?)\n\}/)?.[1] || '';
  assert.match(invitationAnimation, /0%,\s*100%\s*\{\s*opacity:\s*\.2;\s*\}/);
  assert.match(invitationAnimation, /50%\s*\{\s*opacity:\s*1;\s*\}/);
  assert.doesNotMatch(invitationAnimation, /transform|text-shadow/);
  assert.match(css, /prefers-reduced-motion:\s*reduce[\s\S]*?\.frost-hologram-invitation::after\s*\{\s*animation:\s*none;\s*opacity:\s*\.8;/);
  assert.match(css, /vertical-align: top/);
});
check('GPU ring contours stay fixed while angular highlights rotate', () => {
  const shader = source.match(/const fragmentShader = `([\s\S]*?)`;/)[1];
  const ring = shader.slice(shader.indexOf('for (int ring='), shader.indexOf('// Tilted orbital'));
  assert.match(ring, /vec2 q = p;\s*q\.y \/= \.84\+index\*\.045;\s*q = turn\([^;]+\)\*q;/,
    'Flatten world coordinates before rotating highlights, never rotate the ellipse itself');
  function radiusAt(x, y, phase, flattenFirst) {
    if (flattenFirst) y /= .84;
    const qx = Math.cos(phase) * x - Math.sin(phase) * y;
    const qy = Math.sin(phase) * x + Math.cos(phase) * y;
    return Math.hypot(qx, flattenFirst ? qy : qy / .84);
  }
  for (let frame = 0; frame < 120; frame++) {
    const phase = frame / 10;
    assert.ok(Math.abs(radiusAt(.75, 0, phase, true) - .75) < 1e-12);
    assert.ok(Math.abs(radiusAt(0, .75 * .84, phase, true) - .75) < 1e-12);
  }
  assert.ok(Math.abs(radiusAt(.75, 0, Math.PI / 2, false) - .75) > .1,
    'The old rotate-before-flatten path must fail the fixed-contour control');
});
check('idle invitation resumes after conversation activity and uses speech capture rather than ambient level', () => {
  const bridge = frost.match(/const readHologramState = \(\) => \(\{([\s\S]*?)\n  \}\);/);
  assert.ok(bridge, 'Read the actual voice-to-avatar state bridge');
  const voiceController = { isListening: true, conversationActive: true, preListenerState: 'listening' };
  const context = { window: {}, voiceController, visualResponseControl: { hidden: true }, statusClaimUntil: 0, Date,
    VOICE_CONFIG: { VOICE_TRIGGER_MODE: 'name-in-transcript' }, assistantText: () => 'Nova' };
  const readState = vm.runInNewContext('() => ({' + bridge[1] + '})', context);
  assert.equal(readState().wakeName, 'Nova');
  context.VOICE_CONFIG.VOICE_TRIGGER_MODE = 'wake-word-model';
  assert.equal(readState().wakeName, 'Frost', 'Renaming must not claim to retrain the fixed wake model');
  assert.equal(readState().inviting, true, 'A completed conversation must not permanently suppress the prompt');
  voiceController.preListenerState = 'capturing';
  assert.equal(readState().inviting, false);
  voiceController.preListenerState = 'transcribing';
  assert.equal(readState().inviting, false);
  voiceController.preListenerState = 'listening';
  voiceController.isSpeaking = true;
  assert.equal(readState().inviting, false);
});
check('idle invitation keeps the fallback stage anchored while internal rings animate', () => {
  const g = fixture();
  const handle = g.mountFrostHologram({
    panel: g.panel, readState: () => ({ name: 'idle', inviting: true, muted: false }),
    isIdleStatus: () => true,
  });
  const stage = g.orb.children[0].children[0].children[1];
  const ring = stage.children.find(node => node.attributes['data-hologram-part'] === 'ring');
  let priorRing;
  let animated = false;
  for (let frame = 1; frame <= 80; frame++) {
    g.tick(frame * 100);
    assert.equal(stage.attributes.transform, undefined,
      'The full fallback avatar must stay anchored through the invitation cycle');
    const nextRing = ring.children[0].attributes.transform;
    if (priorRing && priorRing !== nextRing) animated = true;
    priorRing = nextRing;
  }
  assert.equal(animated, true, 'Anchoring the avatar must retain internal animation');
  handle.dispose();
});
check('transcription pill clears the corner avatar and stays inside narrow viewports', () => {
  const start = frost.indexOf('  function ensureHeardEl()');
  const end = frost.indexOf('\n  /**', start);
  assert.ok(start >= 0 && end > start);
  const context = {
    document: {
      body: { appendChild() {} },
      createElement: () => ({ style: {}, setAttribute() {} }),
    },
  };
  vm.runInNewContext('let heardEl = null;\n' + frost.slice(start, end)
    + '\nglobalThis.pill = ensureHeardEl();', context);
  const styles = Object.fromEntries(context.pill.style.cssText.split(';')
    .map(rule => rule.split(/:(.*)/s).slice(0, 2)));
  assert.equal(styles.left, '28px');
  assert.equal(styles['box-sizing'], 'border-box');
  assert.equal(styles['max-width'], 'min(420px, calc(100vw - 56px))');
  const left = parseFloat(styles.left);
  assert.ok(parseFloat(styles.bottom) - (28 + f.hologramBounds(800, 'corner').height) >= 16,
    'The pill must have a real vertical gap from the entire corner hologram');
  for (const viewport of [320, 375, 768, 1920]) {
    assert.ok(left + Math.min(420, viewport - 56) <= viewport - 16);
  }
});
check('transcription indicator uses theme-aware surfaces and text for every outcome', () => {
  const start = frost.indexOf('  function ensureHeardEl()');
  const end = frost.indexOf('\n  // The last pre-listener state', start);
  assert.ok(start >= 0 && end > start);
  const context = {
    document: {
      body: { appendChild() {} },
      createElement: () => ({ style: {}, setAttribute() {} }),
    },
  };
  vm.runInNewContext('let heardEl = null;\n' + frost.slice(start, end)
    + '\nglobalThis.render = renderHeard; globalThis.pill = ensureHeardEl();', context);
  assert.match(context.pill.style.cssText, /background:var\(--surface-raised\)/);
  assert.match(context.pill.style.cssText, /border:1px solid var\(--border\)/);
  for (const [result, tone] of [
    [{ pending: true }, '--text'],
    [{ filtered: 'low-peak-speech' }, '--text'],
    [{ verdict: { reason: 'not-measured' } }, '--text'],
    [{ text: 'Unmatched speech', verdict: { matched: false } }, '--text'],
    [{ text: 'Frost', verdict: { matched: true } }, '--success'],
    [{ ok: false, reason: 'transcribe-failed', status: 502 }, '--warning'],
    [{ ok: false, reason: 'matcher-missing' }, '--warning'],
  ]) {
    context.render(result);
    assert.equal(context.pill.style.color, `var(${tone})`);
    assert.equal(context.pill.style.display, 'block');
    assert.ok(context.pill.textContent);
  }
  context.render(null);
  assert.equal(context.pill.style.display, 'none');
  assert.equal(context.pill.textContent, '');
});
check('only existing states map to listening and processing; idle is not success', () => {
  assert.equal(f.presentationMode('listening').listening, 1);
  for (const state of ['arming', 'thinking', 'transcribing', 'executing', 'synthesizing', 'streaming']) {
    assert.equal(f.presentationMode(state).processing, 1);
  }
  for (const state of ['idle', 'speaking', 'unknown', 'success', 'error']) {
    assert.equal(f.presentationMode(state).processing, 0);
    assert.equal(f.presentationMode(state).listening, 0);
  }
});
check('fallback mounts without changing or removing original icon and status', () => {
  const handle = f.mountFrostHologram({ panel: f.panel, readState: () => ({ name: 'idle', muted: true }), isIdleStatus: () => true });
  assert.ok(handle);
  assert.equal(f.orb.children.length, 1);
  const stage = f.orb.children[0].children[0].children[1];
  assert.equal(stage.children.filter(node => node.attributes['data-hologram-part'] === 'particle').length, 42);
  assert.equal(stage.children.find(node => node.attributes['data-hologram-part'] === 'spectrum').children.length, 48);
  assert.equal(f.panel.classList.contains('frost-hologram-mounted'), true);
  assert.equal(f.status.classList.contains('frost-hologram-idle-label'), true);
  assert.equal(f.icon.isConnected, true);
  assert.equal(f.status.isConnected, true);
  assert.equal(f.mountFrostHologram({ panel: f.panel }), null);
  handle.audio(.8);
  handle.error();
  handle.dispose();
  handle.dispose();
  assert.equal(f.orb.children[0].isConnected, false);
  assert.equal(f.document.head.children[0].isConnected, false);
  assert.equal(f.panel.classList.contains('frost-hologram-mounted'), false);
  assert.equal(f.status.classList.contains('frost-hologram-idle-label'), false);
  assert.ok(f.observers.every(observer => observer.disconnected));
  assert.equal(f.listeners.size, 0);
});
check('initially hidden header waits for measured layout and mounts once opened', () => {
  const hidden = fixture();
  hidden.panel.classList.remove('open');
  hidden.panel.clientWidth = 0;
  hidden.icon.offsetHeight = 0;
  hidden.orb.offsetHeight = 0;
  const handle = hidden.mountFrostHologram({
    panel: hidden.panel, readState: () => ({ name: 'idle', muted: true }), isIdleStatus: () => true,
  });
  assert.ok(handle);
  assert.equal(hidden.orb.children.length, 0);
  assert.equal(hidden.document.head.children.length, 0);
  assert.equal(hidden.panel.classList.contains('frost-hologram-mounted'), false);
  assert.equal(hidden.mountFrostHologram({ panel: hidden.panel }), handle);
  handle.audio(.8);
  handle.error();
  hidden.observers[0].callback();
  assert.equal(hidden.orb.children.length, 0);
  hidden.icon.offsetHeight = 32;
  hidden.orb.offsetHeight = 64;
  hidden.panel.clientWidth = 390;
  hidden.panel.classList.add('open');
  hidden.observers[0].callback();
  hidden.observers[1].callback();
  assert.equal(hidden.orb.children.length, 1);
  assert.equal(hidden.orb.children[0].style.height, '176px');
  assert.equal(hidden.panel.classList.contains('frost-hologram-mounted'), true);
  assert.ok(hidden.observers.slice(0, 2).every(observer => observer.disconnected));
  handle.dispose();
  assert.ok(hidden.observers.every(observer => observer.disconnected));
  assert.equal(hidden.listeners.size, 0);
  assert.equal(hidden.panel.classList.contains('frost-hologram-mounted'), false);
});
check('pending hidden mount cleans up on removal or explicit disposal without mounting', () => {
  for (const remove of [true, false]) {
    const hidden = fixture();
    hidden.panel.clientWidth = 0;
    hidden.icon.offsetHeight = 0;
    const handle = hidden.mountFrostHologram({ panel: hidden.panel });
    if (remove) {
      hidden.panel.isConnected = false;
      hidden.observers[1].callback();
    } else {
      handle.dispose();
    }
    hidden.icon.offsetHeight = 32;
    hidden.panel.clientWidth = 390;
    hidden.observers[0].callback();
    assert.equal(hidden.orb.children.length, 0);
    assert.ok(hidden.observers.every(observer => observer.disconnected));
    assert.equal(hidden.listeners.size, 0);
  }
});
check('entrance transforms do not shrink the permanent render footprint', () => {
  const entering = fixture();
  entering.orb.getBoundingClientRect = () => ({ width: 19.2, height: 19.2 });
  const handle = entering.mountFrostHologram({
    panel: entering.panel, readState: () => ({ name: 'idle', muted: true }), isIdleStatus: () => true,
  });
  assert.equal(entering.orb.children[0].style.height, '176px');
  handle.dispose();
});
check('removal observer disposes a detached widget automatically', () => {
  const detached = fixture();
  detached.mountFrostHologram({ panel: detached.panel, readState: () => ({ name: 'idle' }), isIdleStatus: () => true });
  detached.orb.children[0].isConnected = false;
  detached.observers.at(-1).callback();
  assert.ok(detached.observers.every(observer => observer.disconnected));
  assert.equal(detached.listeners.size, 0);
});
check('effects are clipped inside the explicitly enlarged header without a backdrop', () => {
  assert.match(css, /overflow: clip/);
  assert.match(css, /contain: strict/);
  assert.match(css, /pointer-events: none/);
  assert.match(css, /visibility: hidden/);
  assert.doesNotMatch(css, /display: none|box-shadow|filter:|padding:|margin:/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /flex: 0 0 128px/);
  assert.match(css, /height: 128px/);
  assert.match(css, /top: 48px/);
  assert.match(css, /max-height: 176px/);
});
check('WebGL failure, visibility and disposal remain handled; user requested continuous animation', () => {
  for (const fragment of ['webglcontextlost', 'document.hidden', '!inView',
    'cancelAnimationFrame(frame)', 'geometry?.dispose()', 'material?.dispose()',
    'renderer?.dispose()', 'Math.min(window.devicePixelRatio || 1, 1.75)',
    'now-measuredAt < 250', 'level = smoothLevel(level, target, seconds)',
    'elapsed += seconds', 'frame = requestAnimationFrame(draw)']) {
    assert.ok(source.includes(fragment), fragment);
  }
  assert.doesNotMatch(source, /motion\.matches|matchMedia/);
});
check('both placements mount the original chat hologram with shared audio and lifecycle', () => {
  assert.match(frost, /\[\[panel, 'chat'\], \[orb, 'corner'\]\]/);
  assert.match(frost, /for \(const hologram of holograms\) hologram\.audio\(level\)/);
  assert.match(frost, /for \(const hologram of holograms\) hologram\.error\(\)/);
  assert.match(frost, /for \(const hologram of holograms\) hologram\.dispose\(\)/);
  assert.match(frost, /const readVisualAudio = \(\) => visualAudio\.read\(\)/);
  assert.match(frost, /window\._frostReadVisualAudio = readVisualAudio/);
  assert.match(frost, /if \(!panel\.isConnected\) disposeVisualAudio\(\)/);
  assert.match(frost, /if \(!event\.persisted\) disposeVisualAudio\(\)/);
  assert.match(frost, /visualAudioObserver\.disconnect\(\)/);
  assert.doesNotMatch(source, /getUserMedia|AudioContext|createAnalyser|dispatchEvent|fetch\(|setInterval|_frostSetAudioLevel/);
  assert.match(source, /import\('three'\)/);
  assert.match(source, /Mirrored measured frequency bands/);
  assert.match(source, /const audio = readAudio\?\.\(\)/);
  assert.match(source, /const speaking = \(audio \? audio\.speaking : state\.speaking\)/);
  assert.match(source, /uniforms\.uSpeaking\.value = smoothState/);
});
check('themes change only center icon and colors while retaining shared animation and measured audio', () => {
  const { listThemes } = require('../lib/instanceThemes');
  const expectedIcons = { frost: 0, space: 1, gaia: 2, technology: 3, geocities: 0 };
  assert.equal(f.avatarStyle().icon, 0);
  for (const theme of listThemes()) {
    const style = f.avatarStyle({ theme });
    assert.equal(style.icon, expectedIcons[theme.id], theme.id);
    assert.equal(style.geocities, theme.id === 'geocities', `${theme.id} paperclip gating`);
    if (theme.id !== 'frost') assert.equal(style.idle, theme.colors.dark.accent);
  }
  assert.match(source, /uniform float uGeo;/);
  assert.match(source, /pixelPoint = floor\(point\*72\.\)\/72\./);
  assert.match(source, /paperclipRoot\.setAttribute\('transform'/);
  assert.match(source, /window\.addEventListener\?\.\('pointermove', trackPointer/);
  assert.match(css, /\.frost-hologram-geocities \.frost-hologram-paperclip/);
  assert.match(source, /window\.addEventListener\?\.\('snfx:instance-presentation', syncAvatarStyle\)/);
  assert.match(source, /const height = uniforms\.uBars\.value\[index\]/);
  const failure = source.slice(source.indexOf('  function fail(error)'), source.indexOf('  function contextLost'));
  assert.match(failure, /releaseWebGL\(\)/);
  assert.match(failure, /wake\(\)/);
  assert.doesNotMatch(failure, /disposeAudio/);
  assert.equal(f.avatarStyle({ theme: { id: 'space' } }).idle, '#098cff');
  assert.deepEqual(Array.from(f.avatarColor(f.avatarStyle(), 'idle')), [.035, .55, 1]);
  assert.deepEqual(Array.from(f.avatarColor(f.avatarStyle(), 'working')), [.65, .18, 1]);
});
check('GeoCities alone gets the animated paperclip overlay and pointer-tracking eyes', () => {
  const g = fixture(undefined, { theme: { id: 'geocities' } });
  const handle = g.mountFrostHologram({
    panel: g.panel, readState: () => ({ name: 'idle', muted: true }), isIdleStatus: () => true,
  });
  const host = g.orb.children[0];
  const paperclip = host.children.find(node => node.classList.contains('frost-hologram-paperclip'));
  const root = paperclip.children[0];
  const wire = root.children.find(node => node.attributes['data-hologram-part'] === 'paperclip-wire');
  const eyes = root.children.filter(node => node.children.some(child => child.children.some(grandchild => grandchild.attributes.r === '.035')));
  assert.equal(host.classList.contains('frost-hologram-geocities'), true);
  assert.equal(eyes.length, 2);
  g.listeners.get('window:pointermove')({ clientX: 799, clientY: 32 });
  g.tick(100);
  assert.match(wire.attributes.d, /^M -0\.16 -0\.31/);
  assert.equal(eyes[0].children[0].attributes.transform, 'scale(1 .08)', 'the eyes blink while the avatar animates');
  assert.equal(eyes[0].children[0].children[1].attributes.cx, '0.045', 'pupils follow the pointer');
  assert.notEqual(wire.attributes.d, '', 'the paperclip wire remains rendered');
  handle.dispose();

  const other = fixture(undefined, { theme: { id: 'space' } });
  const otherHandle = other.mountFrostHologram({
    panel: other.panel, readState: () => ({ name: 'idle', muted: true }), isIdleStatus: () => true,
  });
  const otherHost = other.orb.children[0];
  assert.equal(otherHost.classList.contains('frost-hologram-geocities'), false);
  assert.equal(otherHost.children[1].classList.contains('frost-hologram-paperclip'), true);
  other.tick(100);
  const otherStage = otherHost.children[0].children.find(node => node.attributes.filter).children;
  const otherParticle = otherStage.find(node => node.attributes['data-hologram-part'] === 'particle');
  assert.equal(otherParticle.children[0].attributes.visibility, '');
  assert.equal(otherParticle.children[2].attributes.visibility, 'hidden');
  otherHandle.dispose();
});
check('software avatar keeps its core geometry steady while following measured bands', () => {
  const g = fixture();
  let disposedAudio = 0;
  const state = { name: 'idle', muted: false };
  const audio = { level: 0, bands: new Float32Array(12), speaking: false };
  const handle = g.mountFrostHologram({
    panel: g.panel, readState: () => state, isIdleStatus: () => true,
    readAudio: () => audio, disposeAudio: () => { disposedAudio++; },
  });
  const svg = g.orb.children[0].children[0];
  const stage = svg.children.find(node => node.attributes.filter);
  const crystal = stage.children.find(node => node.attributes['data-hologram-part'] === 'crystal');
  g.tick(100);
  const firstTransform = crystal.attributes.transform;
  g.tick(200);
  assert.equal(crystal.attributes.transform, firstTransform);
  assert.match(source, /vec2 crystal = p;/);
  assert.match(source, /float shellRadius = \.665;/);
  assert.doesNotMatch(source, /crystal\.setAttribute\('transform'|float breath =|uLevel\*\.065/);
  assert.doesNotMatch(source, /crystal\.x\s*\/=|vec2 crystal = turn/);
  const silentBars = stage.children.find(node => node.attributes['data-hologram-part'] === 'spectrum').children;
  assert.equal(silentBars.length, 48);
  assert(silentBars.every(node => node.attributes.opacity === 0));
  audio.level = .6;
  audio.bands.fill(.6);
  audio.speaking = true;
  for (let frame = 3; frame < 25; frame++) g.tick(frame * 100);
  assert.equal(crystal.attributes.transform, firstTransform, 'Measured voice must not deform the avatar core');
  assert(silentBars.some(node => node.attributes.opacity > .5));
  assert.equal(svg.style.color, 'rgb(255, 14, 24)');
  audio.level = 0;
  audio.bands.fill(0);
  audio.speaking = false;
  state.name = 'thinking';
  for (let frame = 25; frame < 45; frame++) g.tick(frame * 100);
  assert.equal(svg.style.color, 'rgb(166, 46, 255)');
  assert.equal(disposedAudio, 0);
  handle.dispose();
  assert.equal(g.frames.size, 0);
  assert.equal(disposedAudio, 1);
});
check('compatibility renderer retains shader proportions, bright-core bloom, orbital depth and unique definitions', () => {
  const g = fixture();
  const state = { name: 'idle', muted: true };
  const handle = g.mountFrostHologram({ panel: g.panel, readState: () => state, isIdleStatus: () => true });
  const svg = g.orb.children[0].children[0];
  const defs = svg.children[0], stage = svg.children[1];
  assert.deepEqual(Array.from(String(svg.attributes.viewBox).split(' '), Number), [-400 / 176 * 1.22, -1.22, 400 / 176 * 2.44, 2.44]);
  const bloom = defs.children[0];
  assert.equal(bloom.children[0].attributes.stdDeviation, '.018');
  assert.equal(bloom.children[1].attributes.stdDeviation, '.055');
  assert.equal(bloom.children[2].children.length, 3, 'Bloom must retain the sharp original as well as two soft halos');
  const crystal = stage.children.find(node => node.attributes['data-hologram-part'] === 'crystal');
  assert.equal(crystal.children.length, 7);
  assert.match(crystal.children[0].children[1].attributes.d, /^M0 0V-\.52/);
  assert.equal((crystal.children[0].children[1].attributes.d.match(/M0 /g) || []).length, 7);
  assert.equal(crystal.children[0].children[2].attributes.stroke, '#fff');
  const rings = stage.children.filter(node => node.attributes['data-hologram-part'] === 'ring');
  rings.forEach((node, index) => assert(Math.abs(node.children[0].attributes.r - [.75, .82, .89][index]) < 1e-12));
  const particles = stage.children.filter(node => node.attributes['data-hologram-part'] === 'particle');
  assert.equal(particles.length, 42);
  g.tick(100);
  const particlePosition = particles[12].attributes.transform;
  g.tick(200);
  assert.notEqual(particles[12].attributes.transform, particlePosition);
  assert.equal(svg.style.color, 'rgb(9, 140, 255)');
  state.name = 'thinking';
  g.tick(300);
  assert.notEqual(svg.style.color, 'rgb(166, 46, 255)', 'State color must interpolate, not jump abruptly');
  g.panel.querySelector = selector => ({ '.frost-orb-cloud': g.orb, '.frost-orb-label': g.status, '.frost-avatar-icon': g.icon })[selector];
  g.panel.classList.remove('frost-hologram-mounted');
  const corner = g.mountFrostHologram({ panel: g.panel, readState: () => state, isIdleStatus: () => true, placement: 'corner' });
  const otherSvg = g.orb.children[1].children[0];
  const ids = node => node.children.map(child => child.attributes.id).filter(Boolean);
  assert(ids(defs).every(id => !ids(otherSvg.children[0]).includes(id)), 'Chat and corner gradients/filters must not collide');
  corner.dispose();
  handle.dispose();
});
console.log(`\n${passed} Frost hologram checks passed`);
