'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
function ok(condition, name, detail) {
  if (condition) {
    pass++;
    console.log(`  \u2713 ${name}`);
  } else {
    fail++;
    console.error(`  \u2717 ${name}${detail ? `\n      ${detail}` : ''}`);
  }
}

function rgb(value) {
  if (Array.isArray(value)) return value;
  const hex = value.match(/^#([\da-f]{6})$/i);
  if (hex) {
    return [0, 2, 4].map(offset => parseInt(hex[1].slice(offset, offset + 2), 16));
  }
  const rgba = value.match(/^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/i);
  if (!rgba) throw new Error(`Unsupported colour: ${value}`);
  return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), rgba[4] == null ? 1 : Number(rgba[4])];
}

function composite(foreground, background) {
  const [r, g, b, alpha = 1] = rgb(foreground);
  const [br, bg, bb] = rgb(background);
  return [r * alpha + br * (1 - alpha), g * alpha + bg * (1 - alpha), b * alpha + bb * (1 - alpha)];
}

function luminance(colour) {
  const channels = Array.isArray(colour) ? colour : rgb(colour);
  const linear = channels.slice(0, 3).map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(a, b) {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function declaration(css, selectorNeedle, property) {
  let value = '';
  const selector = selectorNeedle.replace(/\s*\{$/, '').trim();
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g);
  for (const [, selectors, block] of rules) {
    if (!selectors.split(',').some(item => item.trim() === selector)) continue;
    const match = block.match(new RegExp(`${property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*([^;]+)`));
    if (match) value = match[1].trim();
  }
  return value;
}

function themedColour(value, theme) {
  for (let depth = 0; depth < 5; depth++) {
    const reference = value.match(/^var\((--[\w-]+)\)$/);
    if (!reference) return value;
    value = declaration(siteCss, '.kmt-console {', reference[1])
      || declaration(tokens, theme, reference[1]);
  }
  throw new Error('Unresolved themed colour: ' + value);
}

console.log('\ntheme surface contrast\n' + '\u2500'.repeat(52));

const tokens = read('public/ui/styles/tokens.css');
const siteCss = read('public/css/style.css');
const adminCss = read('public/css/admin.css');
const sceneJs = read('public/js/scene.js');
const themeJs = read('public/ui/theme.js');
const appJs = read('public/js/app.js');
const navigationJs = read('public/ui/animations.js');
const indexHtml = read('public/index.html');
const frostHtml = read('public/frost/index.html');

const lightText = declaration(tokens, '[data-theme="light"]', '--text');
const lightMuted = declaration(tokens, '[data-theme="light"]', '--muted');
const lightBackground = declaration(tokens, '[data-theme="light"]', '--bg');
const glass = declaration(tokens, '[data-theme="light"]', '--surface-glass-strong');
const inset = declaration(tokens, '[data-theme="light"]', '--surface-inset');
const darkestCanvas = '#000000';
const lightCanvas = '#dce3ed';
const glassOnCanvas = composite(glass, darkestCanvas);
const insetOnPage = composite(inset, lightBackground);

const oldBrokenRatio = contrast('#1a1a2e', '#050508');
ok(oldBrokenRatio < 1.2,
  'CONTROL: prior dark-canvas/dark-text combination is convicted',
  `ratio ${oldBrokenRatio.toFixed(2)}:1`);

for (const theme of ['[data-theme="light"]', ':root {']) {
  const surface = composite(themedColour(declaration(siteCss, '.social-stat-card {', 'background'), theme), darkestCanvas);
  const number = themedColour(declaration(siteCss, '.social-stat-number {', 'color'), theme);
  const fill = declaration(siteCss, '.social-stat-number {', '-webkit-text-fill-color');
  ok(fill !== 'transparent' && contrast(number, surface) >= 4.5,
    `${theme} Social Scheduler numbers have visible, contrasting text paint`);
  const label = themedColour(declaration(siteCss, '.social-stat-label {', 'color'), theme);
  const opacity = Number(declaration(siteCss, '.social-stat-label {', 'opacity'));
  ok(contrast(composite([...rgb(label).slice(0, 3), opacity], surface), surface) >= 4.5,
    `${theme} Social Scheduler labels remain readable after their actual opacity`);
  for (const ring of ['green', 'amber', 'red']) {
    const colour = themedColour(declaration(siteCss, `.social-stat-ring.ring-${ring} {`, '--ring-color'), theme);
    ok(contrast(colour, surface) >= 3, `${theme} Social Scheduler ${ring} ring contrasts with its card`);
  }
  if (theme === '[data-theme="light"]') {
    ok(contrast('#ffffff', surface) < 1.5,
      'CONTROL: the previous white-gradient numbers disappear on light cards');
  }
}

const publicRatio = contrast(lightText, lightCanvas);
ok(publicRatio >= 4.5,
  'public light text stays readable directly over the light scene',
  `ratio ${publicRatio.toFixed(2)}:1 from ${lightText} over ${lightCanvas}`);

const mutedRatio = contrast(lightMuted, lightBackground);
ok(mutedRatio >= 4.5,
  'light muted text remains readable on the page background',
  `ratio ${mutedRatio.toFixed(2)}:1 from ${lightMuted} over ${lightBackground}`);

const adminRatio = contrast(lightText, glassOnCanvas);
ok(adminRatio >= 4.5,
  'Admin light text stays readable on the shared strong glass surface',
  `ratio ${adminRatio.toFixed(2)}:1 from ${lightText} over ${glass} on ${darkestCanvas}`);

const priorGrayInset = composite('rgba(0, 0, 0, 0.28)', lightBackground);
ok(priorGrayInset.every(channel => channel < 180),
  'CONTROL: prior dark inset fill becomes a gray bar in light mode',
  `composite rgb(${priorGrayInset.map(Math.round).join(', ')})`);
ok(insetOnPage.every(channel => channel >= 240),
  'light inset surfaces remain light instead of compositing to gray',
  `composite rgb(${insetOnPage.map(Math.round).join(', ')})`);

ok(!/#scroll-container\s*\{[^}]*background:\s*var\(--canvas-content-wash\)/s.test(siteCss),
  'public hero is not covered by the canvas contrast wash');
ok(!/\.section:not\(\.section-hero\)\s*\{[^}]*background:\s*var\(--canvas-content-wash\)/s.test(siteCss),
  'public content sections expose the scene without a global white wash');
ok(/#login-screen,?\s*(?:#credential-setup-screen)?\s*\{[^}]*background:\s*var\(--canvas-content-wash\)/s.test(adminCss)
    && /#admin-dashboard\s*\{[^}]*background:\s*var\(--canvas-content-wash\)/s.test(adminCss),
  'Admin login and dashboard use the shared canvas contrast wash');
ok(/\.login-container\s*\{[^}]*background:\s*var\(--surface-glass-strong\)/s.test(adminCss),
  'Admin login card uses the theme-aware shared glass token');
ok(/--fcc-surface:\s*var\(--surface-glass-strong\)/.test(siteCss)
    && /--kmt-surface:\s*var\(--surface-glass-strong\)/.test(siteCss),
  'public command-centre surfaces inherit theme-aware shared glass');
ok(/\.fcc-tabstrip\s*\{[^}]*background:\s*var\(--surface-inset\)/s.test(siteCss)
    && declaration(siteCss, '.kmt-tabstrip', 'background') === 'var(--surface-inset)'
    && declaration(siteCss, '.social-view-nav', 'background') === 'var(--surface-inset)'
    && /\.kmt-workflow\s*\{[^}]*background:\s*var\(--surface-inset\)/s.test(siteCss),
  'public command-centre navigation bars inherit the theme-aware inset surface');

const posterCanvas = composite(glass, darkestCanvas);
const oldPoster = composite('rgba(7, 16, 32, .72)', posterCanvas);
ok(contrast(lightText, oldPoster) < 4.5,
  'CONTROL: hardcoded dark poster cards fail light-mode text contrast');
for (const theme of ['[data-theme="light"]', ':root {']) {
  const surface = property => themedColour(declaration(siteCss, '.kmt-poster-card {', property), theme);
  const canvas = composite(themedColour(declaration(siteCss, '.kmt-console {', 'background'), theme), darkestCanvas);
  const card = composite(surface('background'), canvas);
  const ratio = contrast(surface('color'), card);
  ok(ratio >= 4.5, `${theme} poster titles meet normal-text contrast`,
    `ratio ${ratio.toFixed(2)}:1`);
  if (theme === '[data-theme="light"]') {
    const metadata = themedColour(declaration(siteCss, '.kmt-poster-copy small {', 'color'), theme);
    const label = themedColour(declaration(siteCss, '.kmt-btn {', 'color'), theme);
    const button = composite(themedColour(declaration(siteCss, '.kmt-btn {', 'background'), theme), card);
    ok(contrast(metadata, card) >= 4.5, 'light poster dimensions and file sizes remain readable');
    ok(contrast(label, button) >= 4.5, 'light Replace PNG controls remain readable');
  }
}
ok(/\[data-theme="light"\] \.frost-cc-active \.frost-cc-main > \.frost-panel\s*\{[^}]*background:\s*var\(--card-bg\)[^}]*border:\s*1px solid var\(--border\)/s.test(siteCss),
  'Frost light command centre separates the conversation from the page');
ok(/\[data-theme="light"\] \.frost-msg-user\s*\{[^}]*background:\s*color-mix\([^;]*var\(--accent\)[^;]*var\(--card-bg\)[^}]*color:\s*var\(--text\)/s.test(siteCss)
    && /\[data-theme="light"\] \.frost-msg-assistant\s*\{[^}]*background:\s*var\(--bg2\)[^}]*color:\s*var\(--text\)/s.test(siteCss),
  'Frost light conversation bubbles use readable theme surfaces and text');

const sandbox = {
  window: {
    matchMedia: () => ({ matches: false }),
  },
};
sandbox.window.window = sandbox.window;
vm.runInNewContext(themeJs, sandbox);
const resolver = sandbox.window.SNFXTheme.resolvePreference;
ok(resolver('light', 'dark') === 'light',
  'saved light preference outranks the server dark default');
ok(resolver(null, 'light') === 'light',
  'server light theme remains the fallback when no preference is saved');
ok(resolver('auto', 'dark') === 'light',
  'auto theme follows the system light preference');

const priorResolver = (stored, fallback) => fallback === 'auto' ? 'light' : fallback;
ok(priorResolver('light', 'dark') === 'dark',
  'CONTROL: prior scene resolver ignores a saved light preference');
ok(/resolvePreference\(storedTheme,\s*siteTheme\)/.test(sceneJs),
  'WebGL scene resolves through the same preference authority as the UI');
ok(/localStorage\.setItem\('snfx-theme-default', featureDefaults\.theme\)/.test(appJs),
  'the server theme default is cached for the next prepaint bootstrap');
ok(/window\.SNFXFeatureDefaultsReady = defaultsReady\.then\(\(\) => featureDefaults\)/.test(appJs)
    && /window\.SNFXNavigation\.init\(window\.SNFXFeatureDefaultsReady\)/.test(appJs),
  'public app passes resolved server defaults to the shared navigation initializer');
for (const [name, html] of [['homepage', indexHtml], ['Frost', frostHtml]]) {
  ok(/localStorage\.getItem\('snfx-theme-default'\)\|\|'dark'/.test(html),
    `${name} prepaint uses the cached server default instead of an unrelated OS preference`);
  const themeIndex = html.indexOf('src="/ui/theme.js?');
  const navigationIndex = html.indexOf('src="/ui/animations.js?');
  const appIndex = html.indexOf('src="/js/app.js?');
  ok(themeIndex >= 0 && navigationIndex >= 0 && themeIndex < appIndex && navigationIndex < appIndex,
    `${name} loads shared theme and navigation before initializing the app`);
}
ok(/function documentSceneTheme\(\)[^]*?getAttribute\('data-theme'\) === 'light'/.test(sceneJs),
  'WebGL scene reads the resolved DOM theme instead of maintaining a second preference');
ok(/function reconcileSceneTheme\(\)[^]*?authoritativeTheme === appliedSceneTheme[^]*?setThemeEffects\(authoritativeTheme\)/.test(sceneJs),
  'WebGL scene centralizes authoritative theme reconciliation');
ok(/function animate\(\)[^]*?reconcileSceneTheme\(\)/.test(sceneJs),
  'every rendered frame repairs a stale WebGL theme before drawing');
ok(/snfx-theme-change[^]*?reconcileSceneTheme\(\)/.test(sceneJs),
  'theme events reconcile from the authoritative DOM state rather than trusting event timing');
ok(/MutationObserver[^]*?attributeFilter:\s*\['data-theme'\][^]*?reconcileSceneTheme\(\)/.test(sceneJs),
  'DOM theme mutations repair the scene even when the theme event is missed');
ok(/function renderReducedMotionThemeFrame\(\)[^]*?prefersReducedMotion[^]*?composer\.render\(\)/.test(sceneJs),
  'reduced-motion mode redraws its static WebGL frame after a theme repair');

async function themeWithoutControls(source) {
  const options = [];
  const storage = new Map();
  const canvasContext = new Proxy({}, { get: (_target, key) =>
    key === 'createRadialGradient' || key === 'createLinearGradient'
      ? () => ({ addColorStop() {} }) : () => {} });
  const window = {
    innerWidth: 390, innerHeight: 844,
    addEventListener() {}, dispatchEvent() {},
    SNFXTheme: { init(value) { options.push(value); return {}; } },
  };
  vm.runInNewContext(source, {
    window, performance: { now: () => 0 }, requestAnimationFrame() {},
    CustomEvent: class { constructor(type, value) { this.type = type; this.detail = value.detail; } },
    document: {
      currentScript: { closest: () => null },
      getElementById: () => null, addEventListener() {},
      createElement: () => ({ style: {}, getContext: () => canvasContext }),
      body: { appendChild() {} },
    },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
    },
  });
  const defaults = Promise.resolve({ theme: 'light', bubbles: false, snowflakes: false });
  window.SNFXNavigation.init(defaults);
  window.SNFXNavigation.init(defaults);
  await new Promise(resolve => setImmediate(resolve));
  return { options, storage };
}

async function checkStandaloneTheme() {
  const { options, storage } = await themeWithoutControls(navigationJs);
  ok(options.length === 1 && options[0].defaultTheme === 'light'
      && options[0].storageKey === 'snfx-theme' && options[0].attribute === 'data-theme',
    'standalone Frost initializes the shared theme exactly once without a host or toggle');
  ok(storage.get('snfx-theme-default') === 'light',
    'shared navigation caches resolved server defaults without controls');
  const gated = navigationJs.replace('window.snfxTheme = window.SNFXTheme.init({',
    'window.snfxTheme = host && window.SNFXTheme.init({');
  ok(gated !== navigationJs, 'CONTROL: no-host theme regression mutation matched actual initialization');
  const broken = await themeWithoutControls(gated);
  ok(broken.options.length === 0,
    'CONTROL: host-gated initialization fails the standalone theme requirement');
}

checkStandaloneTheme().then(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
}).catch(error => { console.error(error); process.exitCode = 1; });
