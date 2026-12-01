'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
const frost = fs.readFileSync(path.join(root, 'public/js/frost/Frost.js'), 'utf8');
const hologram = fs.readFileSync(path.join(root, 'public/js/frost/hologram.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/ui/styles/frost-hologram.css'), 'utf8');
const siteCss = fs.readFileSync(path.join(root, 'public/css/style.css'), 'utf8');
const themeCss = fs.readFileSync(path.join(root, 'public/ui/styles/instance-themes.css'), 'utf8');

const start = app.indexOf('      var FROST_STATE_HUE =');
const end = app.indexOf('      var messagesEl', start);
assert.ok(start > 0 && end > start, 'actual state channel must be extractable');
const context = vm.createContext({ window: {} });
vm.runInContext(app.slice(start, end), context);
assert.equal(context.window._frostGetVisualState(), 'idle');
for (const name of ['idle', 'arming', 'listening', 'transcribing', 'thinking',
  'speaking', 'executing', 'interrupted', 'degraded', 'error']) {
  context.window._frostSetVisualState(name);
  assert.equal(context.window._frostGetVisualState(), name);
}
context.window._frostSetVisualState('not-a-state');
assert.equal(context.window._frostGetVisualState(), 'error', 'invalid input must not become idle');
const setter = app.match(/window\._frostSetVisualState = function[\s\S]*?\n {6}\};/)[0];
assert.doesNotMatch(setter, /frostAudioLevel/);
assert.match(frost, /window\._frostSetVisualState\(name\)/);
assert.match(frost, /name: window\._frostGetVisualState \? window\._frostGetVisualState\(\) : 'idle'/);

assert.doesNotMatch(app, /initWidgetParticles|drawParticles|initPanelParticles/);
assert.ok(Number(frost.match(/import \{ mountFrostHologram \} from '\.\/hologram\.js\?v=(\d+)'/)?.[1]) >= 16);
assert.match(frost, /\[\[panel, 'chat'\], \[orb, 'corner'\]\]/);
assert.match(frost, /panel: surface, placement, readState: readHologramState/);
assert.match(frost, /readAudio: readVisualAudio, isIdleStatus: \(\) => statusIsIdle/);
assert.equal((hologram.match(/new THREE\.ShaderMaterial\(\{ vertexShader, fragmentShader, uniforms,/g) || []).length, 1,
  'placements must share the original chat shader rather than separate renderers');
assert.match(hologram, /displayMaterial = new THREE\.ShaderMaterial\([\s\S]*?gl_FragColor = texture2D\(image, vUv\)/,
  'The second pass only copies the verified avatar texture, not a separate avatar design');
assert.match(hologram, /const bounds = hologramBounds\(corner \? orb\.clientWidth : panel\.clientWidth, placement\)/,
  'Corner artwork must fit its own column while chat retains the panel width');
assert.match(css, /\.frost-orb\.frost-hologram-mounted \.frost-orb-cloud\s*\{[^}]*width: calc\(100% - 72px\);[^}]*height: 176px;/,
  'Reserve both controls inside the launcher without shrinking the visible core');
assert.ok(Number(hologram.match(/stylesheet\.href = '\/ui\/styles\/frost-hologram\.css\?v=(\d+)'/)?.[1]) >= 10);
assert.match(css, /flex: 0 0 128px/);
assert.match(app, /orb\.querySelector\('\.frost-orb-cloud'\)\.appendChild\(speakerBtn\)/);
assert.match(app, /orb\.querySelector\('\.frost-orb-cloud'\)\.appendChild\(muteBtn\)/);
assert.doesNotMatch(app, /document\.body\.appendChild\(muteBtn\)/);
assert.match(app, /frost-speaker-mute/);
assert.match(app, /frost:audio-muted/);
assert.match(siteCss, /\.frost-mute-btn\s*\{[^}]*left:\s*calc\(100%\s*\+\s*50px\);/s);
assert.match(siteCss, /\.frost-mute-btn\.frost-mic-mute\s*\{[^}]*left:\s*calc\(100%\s*\+\s*88px\);/s);
assert.match(siteCss, /\.frost-orb\s*\{[^}]*left:\s*max\(8px,\s*calc\(28px - 1cm\)\)/s);
assert.match(siteCss, /\.frost-orb\s*\{[^}]*bottom:\s*max\(8px,\s*calc\(28px - 0\.5cm\)\)/s);
assert.match(siteCss, /\.frost-orb \.frost-avatar\s*\{[^}]*--frost-avatar-size:\s*76\.8px;/);
assert.match(siteCss, /\.frost-orb \.frost-mute-btn\s*\{[^}]*left:\s*calc\(100% \+ 52%\);/s);
assert.match(siteCss, /\.frost-orb \.frost-mute-btn\.frost-mic-mute\s*\{[^}]*left:\s*calc\(100% \+ 92%\);/s);
assert.doesNotMatch(siteCss.match(/\.frost-orb:hover \.frost-avatar\s*\{([^}]*)\}/)[1], /transform\s*:/);
for (const animation of ['frostOrbPulse', 'frostLabelPulse']) {
  const frames = siteCss.match(new RegExp(`@keyframes ${animation}\\s*\\{([^}]*)\\}`))[1];
  assert.doesNotMatch(frames, /\btransform\b|scale\(/, `${animation} must not move the widget`);
}
for (const { id } of require('../lib/instanceThemes').listThemes()) {
  const selector = new RegExp(
    `html\\[data-instance-theme="${id}"\\]([^{}]*\\.frost-(?:orb|avatar|mute-btn)\\b[^{}]*)\\{([^{}]*)\\}`, 'g');
  for (const [, ruleSelector, declarations] of themeCss.matchAll(selector)) {
    const layoutProperties = /::after\b/.test(ruleSelector)
      ? /\b(?:transform|animation|left|right|top|bottom)\s*:/i
      : /\b(?:position|inset|transform|animation|left|right|top|bottom)\s*:/i;
    assert.doesNotMatch(declarations, layoutProperties, `${id} theme must not alter avatar or microphone layout`);
  }
}

const mutated = frost.replace("[[panel, 'chat'], [orb, 'corner']]", "[[panel, 'chat']]");
assert.notEqual(mutated, frost, 'negative control must change the actual wiring');
assert.doesNotMatch(mutated, /\[\[panel, 'chat'\], \[orb, 'corner'\]\]/);
console.log('Frost avatar: original chat hologram shared by both placements; state channel and negative wiring control passed.');
