'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { density, adaptDensity } = require('../public/ui/codeRain');
const { resolveDefaults, sanitizeDefaults } = require('../lib/featureDefaults');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const source = read('public/ui/codeRain.js');

function fixture({ stored = null, reduced = false, broken = '', defaultEnabled = false, width = 1920, height = 1080 } = {}) {
  const events = new Map(), motionEvents = new Map(), frames = new Map(), storage = new Map();
  const warnings = [], draws = [], uniforms = new Map(), blending = [];
  const uploads = [], glyphs = [], textures = [];
  let allocations = 0, serial = 0, removals = 0, hidden = false, released = 0;
  if (stored !== null) storage.set('snfx-coderain', stored);
  const target = () => ({
    addEventListener: (name, callback) => events.set(name, callback),
    removeEventListener: name => events.delete(name),
  });
  const classes = new Set(), attributes = new Map();
  const button = {
    ...target(),
    classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name), remove: name => classes.delete(name) },
    setAttribute: (name, value) => attributes.set(name, value),
  };
  const gl = new Proxy({
    getShaderParameter: () => broken !== 'shader',
    getProgramParameter: () => broken !== 'link',
    getShaderInfoLog: () => 'planted compile failure',
    getProgramInfoLog: () => 'planted link failure',
    getParameter: () => [1, 64],
    getAttribLocation: () => 0,
    getUniformLocation: (program, name) => name,
    uniform1f: (name, value) => uniforms.set(name, value),
    uniform2f: (name, x, y) => uniforms.set(name, [x, y]),
    SRC_ALPHA: 770, ONE_MINUS_SRC_ALPHA: 771, ONE: 1,
    blendFuncSeparate: (...args) => blending.push(args),
    bufferData: (target, data) => uploads.push(data.byteLength),
    texImage2D: (...args) => textures.push([args.at(-1).width, args.at(-1).height]),
    drawArrays: (mode, start, count) => draws.push(count),
    deleteBuffer: () => released++,
    deleteTexture: () => released++,
    deleteProgram: () => released++,
  }, { get: (object, key) => key in object ? object[key] : () => ({}) });
  const canvas = {
    ...target(), isConnected: true, hidden: false, setAttribute() {},
    getContext: () => { allocations++; return broken === 'webgl' ? null : gl; },
    remove: () => { removals++; },
  };
  const atlasContext = { fillText: text => glyphs.push(text) };
  const atlas = { getContext: () => broken === 'atlas' ? null : atlasContext };
  let created = 0;
  const motion = {
    matches: reduced,
    addEventListener: (name, callback) => motionEvents.set(name, callback),
    removeEventListener: name => motionEvents.delete(name),
  };
  const document = {
    ...target(), get hidden() { return hidden; },
    createElement: () => ++created === 1 ? canvas : atlas,
    body: { appendChild() {} },
    documentElement: { getAttribute: () => null },
  };
  const window = {
    ...target(), matchMedia: () => motion, innerWidth: width, innerHeight: height, devicePixelRatio: 3,
  };
  const context = {
    window, document, navigator: { deviceMemory: 8, hardwareConcurrency: 8 },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    console: { warn: (...args) => warnings.push(args) },
    requestAnimationFrame: callback => { frames.set(++serial, callback); return serial; },
    cancelAnimationFrame: id => frames.delete(id),
  };
  vm.runInNewContext(source, context);
  const api = window.SNFXCodeRain.init({ button, defaultEnabled });
  return {
    api, button, canvas, events, frames, motion, motionEvents, warnings, draws, uniforms, storage, blending, atlasContext,
    uploads, glyphs, textures,
    get allocations() { return allocations; }, get removals() { return removals; },
    get released() { return released; }, get pressed() { return attributes.get('aria-pressed'); },
    get active() { return classes.has('active'); },
    hide(value) { hidden = value; events.get('visibilitychange')(); },
    step(now) { const work = [...frames.values()]; frames.clear(); work.forEach(callback => callback(now)); },
  };
}

assert.equal(resolveDefaults({}).coderain, false);
assert.equal(resolveDefaults({ coderain: true }).coderain, true);
assert.equal(sanitizeDefaults({ coderain: true }).value.coderain, true);
assert.equal(sanitizeDefaults({ coderain: true }).ignored.length, 0);
assert.equal(sanitizeDefaults({}).value.coderain, false);
assert.equal(density(1920, 1080, 8, 8), 6912);
assert.equal(density(3840, 2160, 8, 8), 7200);
assert.equal(density(1920, 1080, 4, 8), 2200);
assert.equal(density(390, 844, 4, 4), 1097);
assert.equal(density(20, 20, 1, 1), 600);
assert.ok(adaptDensity(4000, 7200, 32) < 4000);
assert.ok(adaptDensity(4000, 7200, 16) > 4000);
assert.equal(adaptDensity(600, 7200, 50), 600);
assert.equal(adaptDensity(7200, 7200, 16), 7200);

const idle = fixture();
assert.equal(idle.allocations, 0, 'disabled-by-default effect must not allocate a GPU context');
assert.equal(idle.frames.size, 0);
assert.equal(idle.pressed, 'false');
assert.equal(idle.canvas.hidden, true);
idle.events.get('click')();
assert.equal(idle.api.enabled, true);
assert.equal(idle.active, true);
assert.equal(idle.storage.get('snfx-coderain'), 'true');
assert.equal(idle.frames.size, 1);
idle.step(16);
assert.equal(idle.draws[0], 6912);
assert.equal(idle.atlasContext.font, '32px monospace', 'glyphs occupy half their atlas cell for readable downsampling');
assert.equal(idle.glyphs.length, 64);
assert.ok(idle.glyphs.includes('A') && idle.glyphs.includes('0') && idle.glyphs.includes('{'));
assert.ok(idle.glyphs.includes('MCP') && idle.glyphs.includes('JSON'));
assert.deepEqual(idle.uploads, [7200*4*4], 'one fixed 115,200-byte seed upload');
assert.deepEqual(idle.textures, [[512, 512]], 'one 1 MiB RGBA glyph atlas');
assert.deepEqual(idle.blending[0], [770, 771, 1, 771], 'transparent pixels must not square their alpha');
assert.equal(idle.uniforms.get('uDpr'), 4/3, 'backing store stays within 2560x1440 even on a native 3x display');
for (let i=1; i<=240; i++) idle.step(16+i*32);
assert.ok(idle.draws.at(-1) < 6912, 'actual frame measurements must reduce GPU work');
assert.ok(idle.draws.at(-1) > adaptDensity(6912, 6912, 32), 'density changes ease rather than pop');
assert.equal(idle.uploads.length, 1, 'animation does not re-upload seeds');
assert.equal(idle.textures.length, 1, 'animation does not redraw or re-upload text');
idle.events.get('pointermove')({ clientX: 960, clientY: 300, pointerType: 'mouse' });
idle.step(8000);
assert.ok(idle.uniforms.get('uPointerActive') > 0);
const time = idle.uniforms.get('uTime');
idle.hide(true);
assert.equal(idle.frames.size, 0);
const drawsBefore = idle.draws.length;
idle.step(900000);
assert.equal(idle.draws.length, drawsBefore, 'inactive tab does no drawing');
idle.hide(false);
idle.step(900001);
assert.ok(idle.uniforms.get('uTime')-time < .05, 'resume must not jump through hidden time');
idle.events.get('snfx-theme-change')({ detail: 'light' });
idle.step(900018);
assert.equal(idle.uniforms.get('uLight'), 1);
idle.motion.matches = true;
idle.motionEvents.get('change')();
assert.equal(idle.frames.size, 0);
assert.equal(idle.api.enabled, true, 'reduced motion keeps a still composition');
const staticDraws = idle.draws.length;
idle.events.get('pointermove')({ clientX: 100, clientY: 100, pointerType: 'mouse' });
idle.step(900100);
assert.equal(idle.draws.length, staticDraws);
idle.motion.matches = false;
idle.motionEvents.get('change')();
assert.equal(idle.frames.size, 1);
idle.events.get('webglcontextlost')({ preventDefault() {} });
assert.equal(idle.frames.size, 0);
assert.equal(idle.canvas.hidden, true);
idle.events.get('webglcontextrestored')();
assert.equal(idle.canvas.hidden, false);
assert.equal(idle.frames.size, 1);
idle.events.get('click')();
assert.equal(idle.frames.size, 0);
assert.equal(idle.canvas.hidden, true);
assert.equal(idle.pressed, 'false');
assert.equal(idle.released, 3, 'turning off immediately frees the buffer, texture and program');
assert.equal(idle.canvas.width*idle.canvas.height, 1, 'turning off shrinks the GPU backing store');
idle.api.dispose();
assert.equal(idle.removals, 1);
assert.equal(idle.events.size, 0);
assert.equal(idle.motionEvents.size, 0);
assert.equal(idle.released, 3);
idle.api.dispose();
assert.equal(idle.removals, 1);

const still = fixture({ reduced: true, defaultEnabled: true });
assert.equal(still.draws.length, 1);
assert.equal(still.frames.size, 0);
still.events.get('snfx-theme-change')({ detail: 'light' });
assert.equal(still.draws.length, 2, 'theme change redraws static composition once');
still.api.dispose();
const localOff = fixture({ stored: 'false', defaultEnabled: true });
assert.equal(localOff.api.enabled, false, 'visitor preference overrides admin default');
localOff.api.dispose();
const large = fixture({ defaultEnabled: true, width: 3840, height: 2160 });
assert.equal(large.canvas.width, 2560);
assert.equal(large.canvas.height, 1440);
large.api.setEnabled(false);
assert.equal(large.released, 3);
large.api.setEnabled(true);
assert.equal(large.api.enabled, true, 'freed resources rebuild on re-enable');
large.step(16);
assert.ok(large.draws.length > 0);
large.api.dispose();
for (const broken of ['webgl', 'shader', 'link', 'atlas']) {
  const control = fixture({ defaultEnabled: true, broken });
  assert.equal(control.api.enabled, false, broken+' failure must not report success');
  assert.equal(control.pressed, 'false');
  assert.equal(control.canvas.hidden, true);
  assert.equal(control.frames.size, 0);
  assert.equal(control.button.disabled, true);
  assert.equal(control.warnings.length, 1);
  control.api.dispose();
}
const detached = fixture({ stored: 'true' });
detached.canvas.isConnected = false;
detached.step(100);
assert.equal(detached.removals, 1);
assert.equal(detached.frames.size, 0);

const sharedControls = read('public/ui/animations.js');
function renderControls(runtime) {
  const host = { innerHTML: '' };
  vm.runInNewContext(runtime, {
    window: {},
    document: {
      currentScript: { closest: () => host },
      body: { insertAdjacentHTML() {} },
    },
  });
  return host.innerHTML;
}
const rainToggle = /id="codeRainToggle"[^>]*aria-pressed="false"/;
assert.match(renderControls(sharedControls), rainToggle);
const missingToggle = sharedControls.replace('id="codeRainToggle"', 'id="removedCodeRainToggle"');
assert.notEqual(missingToggle, sharedControls, 'CONTROL: missing-toggle mutation matches the shared renderer');
const missingControls = renderControls(missingToggle);
assert.throws(() => assert.match(missingControls, rainToggle), { code: 'ERR_ASSERTION' },
  'CONTROL: losing the rendered accessible Code Rain toggle is rejected');
for (const file of ['public/index.html', 'public/admin/index.html']) {
  const html = read(file);
  assert.match(html, /<script src="\/ui\/animations\.js\?v=\d+"/);
  assert.match(html, /\/ui\/codeRain\.js\?v=2/);
  assert.match(html, /\/ui\/styles\/code-rain\.css\?v=1/);
}
const admin = read('public/js/admin.js');
const save = admin.match(/coderain: document\.getElementById\('set-default-coderain'\)\.value === 'on'/)[0];
for (const value of ['on', 'off']) {
  const context = { document: { getElementById: () => ({ value }) } };
  vm.runInNewContext('result = ({'+save+'}).coderain', context);
  assert.equal(context.result, value === 'on');
}
assert.match(read('public/admin/index.html'), /label for="set-default-coderain"/);
assert.match(admin, /getElementById\('set-default-coderain'\)\.value = defaults\.coderain/);
assert.match(sharedControls, /defaultEnabled: featureDefaults\.coderain === true/);
assert.doesNotMatch(source, /setInterval|setTimeout|innerHTML|eval\(/);
assert.match(read('public/ui/styles/code-rain.css'), /zoom: 1\.25/, 'fixed surface cancels the shared shell zoom');
assert.match(read('public/ui/styles/code-rain.css'), /z-index: 0/, 'background stays behind the content stacking context');
console.log('Code Rain: GPU lifecycle, adaptive density, inactive-tab/reduced-motion, theme, persistence, defaults and failing graphics controls passed.');
