'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const base = read('public/ui/styles/base.css');
const site = read('public/css/style.css');
const authLogin = read('public/css/auth-login.css');
const index = read('public/index.html');
const adminIndex = read('public/admin/index.html');
const admin = read('public/css/admin.css');
const frost = read('public/ui/styles/frost-command-center.css');
const architecture = read('public/apps/architecture/architecture.css');
const tubeqrIndex = read('public/apps/tubeqr/index.html');
const tubeqr = read('public/apps/tubeqr/tubeqr.css');
const scene = read('public/js/scene.js');
const frostJs = read('public/js/frost/Frost.js');

let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

console.log('\nmobile compatibility');

check('the root clips accidental horizontal overflow', () => {
  assert.match(site, /html\s*\{[^}]*overflow-x:\s*clip/);
});

check('all site pages share 80% density at desktop and mobile widths', () => {
  assert.match(base, /html\s*\{[^}]*zoom:\s*0\.8/);
  assert.doesNotMatch(base, /@media [^{]+\{[^]*?zoom:\s*0\.8/);
  const assertDensityVersion = page => {
    const reference = page.match(/\/ui\/styles\/base\.css\?v=(\d+)["']/);
    assert.ok(reference, 'the versioned density stylesheet must be loaded');
    assert.ok(Number(reference[1]) >= 4, 'the density stylesheet must not use a pre-density cache key');
  };
  for (const page of [index, adminIndex, tubeqrIndex]) {
    assertDensityVersion(page);
  }
  assert.throws(() => assertDensityVersion('<link href="/ui/styles/base.css?v=3">'), assert.AssertionError);
  assert.throws(() => assertDensityVersion('<link href="/ui/styles/base.css">'), assert.AssertionError);
  assertDensityVersion('<link href="/ui/styles/base.css?v=5">');
});

check('viewport surfaces and pointer coordinates compensate for global density', () => {
  assert.match(site, /#webgl\s*\{[^}]*width:\s*100vw\s*!important[^}]*height:\s*100vh\s*!important[^}]*transform:\s*scale\(1\.25\)[^}]*transform-origin:\s*0 0/);
  assert.match(admin, /#webgl\s*\{[^}]*width:\s*100vw\s*!important[^}]*height:\s*100vh\s*!important[^}]*transform:\s*scale\(1\.25\)[^}]*transform-origin:\s*0 0/);
  assert.doesNotMatch(site, /#webgl\s*\{[^}]*zoom:/);
  assert.doesNotMatch(admin, /#webgl\s*\{[^}]*zoom:/);
  assert.doesNotMatch(site, /#webgl\s*\{[^}]*contain:\s*strict/);
  assert.match(site, /\.section\s*\{[^}]*min-height:\s*125vh/);
  assert.match(site, /@media \(max-width: 768px\)[^]*?\.section\s*\{[^}]*min-height:\s*125dvh/);
  const app = read('public/js/app.js');
  assert.match(app, /e\.clientX\s*\/\s*pageZoom/);
  assert.match(app, /e\.clientY\s*\/\s*pageZoom/);
  assert.match(scene, /function renderViewportSize\(\)/);
  assert.match(scene, /new DOMMatrixReadOnly\(transform\)/);
  assert.match(scene, /window\.innerWidth\s*\/\s*\(rootScale \* transformScaleX\)/);
  assert.match(scene, /window\.innerHeight\s*\/\s*\(rootScale \* transformScaleY\)/);
  assert.match(scene, /renderer\.setSize\(initialRenderViewport\.width, initialRenderViewport\.height, false\)/);
  assert.match(scene, /renderer\.setSize\(w, h, false\)/);
});

check('scene viewport, October atmosphere, and infrastructure carousel remain mobile-compatible', () => {
  const app = read('public/js/app.js');
  assert.match(scene, /const initialRenderViewport = renderViewportSize\(\)/);
  assert.match(scene, /const \{ width: w, height: h \} = renderViewportSize\(\)/);
  assert.match(scene, /new THREE\.PlaneGeometry\(2\.4, 2\.4, 64, 64\)/);
  assert.match(scene, /gl_Position = vec4\(pos, 0\.0, 1\.0\)/);
  assert.match(scene, /pos \+= displacement \+ uMouse \* 0\.012 \* centerFalloff/);
  assert.match(scene,
    /float vertical = smoothstep\(0\.0, 0\.3, vUv\.y\) \* smoothstep\(1\.0, 0\.25, vUv\.y \+ vertNoise\)/);
  assert.doesNotMatch(scene, /geometryEdgeFade/);
  assert.match(scene, /float intensity = \(core \+ corona \+ flares\)/);
  assert.match(site, /\.section-infra \.section-content\s*\{[^}]*height:\s*125vh/);
  assert.match(site, /\.infra-spine-wrapper\s*\{[^}]*overflow:\s*visible[^}]*height:\s*81\.25vh/);
  assert.match(site, /\.infra-cylinder\s*\{[^}]*left:\s*50%[^}]*width:\s*var\(--infra-card-width/);
  assert.match(site, /\.infra-card-face\s*\{[^}]*width:\s*var\(--infra-card-width/);
  assert.match(site, /\.fcc-cockpit\s*\{[^}]*--fcc-font-step:\s*2pt/);
  assert.match(site, /\.fcc-board-summary,\s*\.fcc-board-body\s*\{\s*font-size:\s*max\(var\(--site-min-font-size\), calc\(0\.85rem \+ var\(--fcc-font-step, 0pt\)\)\)/);
  assert.match(site, /\.kmt-hint,\s*\.kmt-notice,[\s\S]*?font-size:\s*max\(var\(--site-min-font-size\), 0\.82rem\)/);
  assert.match(app, /const layoutWidth = container\.getBoundingClientRect\(\)\.width \/ rootZoom/);
  assert.match(app, /trigger\.pin\.style\.setProperty\('width', layoutWidth \+ 'px', 'important'\)/);
  assert.match(app, /onToggle:\s*keepInfraPinCentered/);
  assert.match(app, /onUpdate:\s*function\(self\)\s*\{\s*keepInfraPinCentered\(self\)/);
  assert.match(app, /if \(!running && frameId\)\s*\{\s*cancelAnimationFrame\(frameId\)/);
  assert.match(app, /if \(!running \|\| document\.hidden\) return/);
  assert.doesNotMatch(app, /if \(!running\) \{ requestAnimationFrame\(draw\); return; \}/);
  assert.match(app, /const idealRadius = cardWidth \/ \(2 \* Math\.tan\(Math\.PI \/ Math\.max\(n, 3\)\)\) \* 1\.08/);
});

check('top navigation and hero scroll hint retain readable type at 80% density', () => {
  const navigation = read('public/ui/styles/navigation.css');
  assert.match(navigation, /\.snfx-nav-links > a\s*\{[^}]*font-size:\s*max\(var\(--site-min-font-size\), calc\(13px \* var\(--site-font-scale, 1\)\)\)/);
  assert.match(navigation, /#nav\.snfx-nav-shell\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(navigation, /#nav \.snfx-nav-links\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(navigation, /#nav \.snfx-nav-controls\s*\{[^}]*flex-wrap:\s*nowrap/);
  assert.match(site, /\.scroll-indicator span\s*\{[^}]*font-size:\s*max\(var\(--site-min-font-size\), calc\(10px \* var\(--site-font-scale, 1\)\)\)/);
});

check('small text across site surfaces cannot fall below the Media detail baseline', () => {
  const tokens = read('public/ui/styles/tokens.css');
  assert.match(tokens, /--site-min-font-size:\s*calc\(\(12px \+ 2pt\) \* var\(--site-font-scale, 1\)\)/);
  const walk = directory => fs.readdirSync(path.join(root, directory), { withFileTypes: true })
    .flatMap(entry => entry.isDirectory() ? walk(path.join(directory, entry.name)) : [path.join(directory, entry.name)]);
  for (const file of walk('public').filter(file => file.endsWith('.css'))) {
    const source = read(file).replace(/\/\*[^]*?\*\//g, '');
    for (const [, value] of source.matchAll(/(?<![-\w])font(?:-size)?:\s*([^;}]+)/g)) {
      if (value.includes('var(--site-min-font-size)')) continue;
      const lengths = [...value.matchAll(/([\d.]+)(px|rem|em)\b/g)];
      for (const [, size, unit] of lengths) {
        assert.ok(unit !== 'em' && Number(size) * (unit === 'rem' ? 16 : 1) >= 44 / 3,
          `${file}: unfloored small or parent-relative text: ${value}`);
      }
    }
  }
  assert.match(base, /small\s*\{\s*font-size:\s*max\(var\(--site-min-font-size\), 0\.833333em\)/);
  assert.match(read('public/ui/styles/frost-widget-controls.css'),
    /button\[data-kmt-galaxy-control\]\s*\{\s*font-size:\s*0/);
});

check('mobile sections use the dynamic viewport and safe areas', () => {
  assert.match(site, /min-height:\s*100dvh/);
  assert.match(site, /env\(safe-area-inset-top/);
  assert.match(site, /env\(safe-area-inset-bottom/);
});

check('public mobile navigation has 44px targets', () => {
  assert.match(site, /\.nav-menu\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/);
  assert.match(site, /\.mobile-menu a\s*\{[^}]*min-height:\s*44px/);
});

check('mobile effects dock uses the viewport bottom and leaves Frost in its corner', () => {
  const navigation = read('public/ui/styles/navigation.css');
  const mobile = navigation.slice(navigation.indexOf('@media (max-width: 768px)'));
  const dock = mobile.match(/\.snfx-nav-controls\s*\{([^}]+)\}/)?.[1];
  assert.ok(dock, 'mobile effects dock exists');
  assert.match(dock, /top:\s*auto/);
  assert.match(dock, /bottom:\s*calc\(12px \+ env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(dock, /right:\s*calc\(12px \+ env\(safe-area-inset-right, 0px\)\)/);
  assert.match(dock, /flex-direction:\s*column/);
  assert.match(dock, /flex-wrap:\s*nowrap/);
  assert.match(mobile, /#nav\.snfx-nav-shell\s*\{[^}]*backdrop-filter:\s*none/);
  assert.match(mobile, /\.snfx-nav-shell::before\s*\{[^}]*backdrop-filter:\s*blur\(12px\)/);
  const publicDock = site.slice(site.indexOf('/* ---- RESPONSIVE ---- */'))
    .match(/#nav \.nav-controls\s*\{([^}]+)\}/)?.[1];
  assert.match(publicDock, /top:\s*auto/);
  assert.match(publicDock, /bottom:\s*calc\(12px \+ env\(safe-area-inset-bottom, 0px\)\)/);
  assert.doesNotMatch(publicDock, /bottom:\s*auto/);
  const hologram = read('public/ui/styles/frost-hologram.css');
  assert.match(hologram, /@media \(max-width: 768px\)[^]*?\.frost-orb\.frost-hologram-mounted\s*\{[^}]*max-width:\s*calc\(100vw - 100px - env\(safe-area-inset-left, 0px\) - env\(safe-area-inset-right, 0px\)\)/);
  assert.match(hologram, /\.frost-orb\.frost-hologram-mounted\s*\{[^}]*bottom:\s*max\(8px, env\(safe-area-inset-bottom, 0px\)\)[^}]*left:\s*max\(8px, env\(safe-area-inset-left, 0px\)\)/);
});

check('shared login and contact controls have 44px mobile targets', () => {
  assert.match(authLogin,
    /@media \(max-width: 768px\)\s*\{\s*\.login-modal-field input,\s*\.login-modal-btn,\s*\.login-modal-ms-btn\s*\{[^}]*min-height:\s*44px/);
  assert.match(site,
    /@media \(max-width: 768px\)[^]*?\.blog-reader-back,\s*\.contact-links a\s*\{[^}]*min-height:\s*44px/);
});

check('shared login inputs and contact links retain the readable font floor', () => {
  assert.match(authLogin,
    /\.login-modal-field input\s*\{[^}]*font-size:\s*max\(var\(--site-min-font-size\),\s*calc\(14px \* var\(--site-font-scale,\s*1\)\)\)/);
  assert.match(site,
    /\.contact-links a\s*\{[^}]*font-size:\s*max\(var\(--site-min-font-size\),\s*calc\(13px \* var\(--site-font-scale,\s*1\)\)\)/);
  assert.match(admin, /\.login-back,[^]*?\.login-card \.btn,[^]*?\{[^}]*min-height:\s*44px/);
});

check('long contact links fit and wrap on narrow phones', () => {
  assert.match(site, /@media \(max-width: 480px\)[^]*?\.contact-links a\s*\{[^}]*max-width:\s*100%[^}]*overflow-wrap:\s*anywhere/);
});

check('the social scheduler releases intrinsic widths on phones', () => {
  assert.match(site, /\.social-main,[^]*?\.social-formatter-preview\s*\{[^}]*min-width:\s*0/);
  assert.match(site, /@media \(max-width: 768px\)[^]*?\.social-stats-grid\s*\{[^}]*grid-template-columns:\s*1fr/);
  assert.match(site, /@media \(max-width: 768px\)[^]*?\.social-picker-row\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(site, /@media \(max-width: 768px\)[^]*?\.social-recent-item \.content\s*\{[^}]*overflow-wrap:\s*anywhere/);
});

check('scheduler icon controls and fields are labelled', () => {
  assert.match(index, /id="socialCalPrev" aria-label="Previous month"/);
  assert.match(index, /id="socialCalNext" aria-label="Next month"/);
  assert.match(index, /id="socialRemoveImg"[^>]*aria-label="Remove uploaded image"/);
  for (const id of ['socialPostTitle', 'socialPostLinkedInUrl', 'socialPickDate', 'socialPickTime', 'socialFileInput']) {
    assert.match(index, new RegExp(`id="${id}"[^>]*aria-label=`), `${id} lacks an accessible name`);
  }
});

check('Frost keeps safe areas and usable controls on phones', () => {
  assert.match(frost, /\.frost-cc-surface\s*\{[^}]*safe-area-inset-top/);
  assert.match(frost, /\.frost-cc-surface\s*\{[^}]*inset:\s*var\(--frost-cc-nav-offset\) 0 0/);
  assert.match(frost, /\.frost-cc-surface\s*\{[^}]*zoom:\s*1\.25/);
  assert.match(frostJs, /--frost-cc-nav-offset/);
  assert.match(frost, /\.frost-cc-widget-control\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/);
  assert.match(frost, /@media \(max-width: 560px\)[^]*?\.frost-cc-widget-heading\s*\{[^}]*padding-right:\s*100px[^}]*margin-bottom:\s*12px/);
  assert.match(frost, /@media \(max-width: 560px\)[^]*?\.frost-cc-widget-controls\s*\{[^}]*top:\s*9px/);
  assert.match(frost, /@media \(max-width: 1120px\)[^]*?grid-template-rows:\s*calc\(var\(--frost-cc-viewport-height, 100dvh\) - var\(--frost-cc-nav-offset, 0px\) - 48px\)\s*max-content\s*max-content/);
  assert.match(frostJs, /usesChatFirstMobileLayout = \(\) => window\.matchMedia\('\(max-width: 1120px\)'\)\.matches/);
  assert.doesNotMatch(frost, /@media \(max-width: 1120px\)[^]*?max-height:\s*34vh/);
  assert.match(frost, /@media \(max-width: 900px\)[^]*?\.frost-cc-widget-control\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/);
  assert.match(frost, /@media \(max-width: 560px\)[^]*?\.frost-cc-main\s*\{[^}]*height:\s*100%[^}]*min-height:\s*0/);
  assert.match(frost, /@media \(max-width: 560px\)[^]*?\.frost-cc-main\s*\{[^}]*scroll-snap-stop:\s*always/);
  assert.match(frost, /\.frost-cc-active \.frost-search-toggle,[^]*?\.frost-cc-active \.frost-panel > \.frost-close-btn\s*\{[^}]*min-height:\s*44px/);
  assert.match(frostJs, /catalogDialog\.className = 'frost-cc-catalog frost-dialog'/);
  assert.match(frostJs, /catalogBody\.className = 'frost-dialog-body'/);
  const dialogs = read('public/ui/styles/frost-dialog.css');
  assert.match(dialogs, /@media \(max-width: 40rem\)[^]*?:is\(dialog, \.frost-dialog\)\s*\{[^}]*width:\s*calc\(100vw - 1rem\)[^}]*max-height:\s*calc\(100dvh - 1rem\)/);
  assert.match(dialogs, /\.frost-dialog-body\s*\{[^}]*min-height:\s*0[^}]*overflow:\s*auto/);
  assert.match(frost, /@media \(max-width: 560px\)[^]*?\.frost-cc-catalog-item\s*\{[^}]*grid-template-columns:\s*1fr/);
  assert.match(frostJs, /aria-keyshortcuts', 'Alt\+ArrowUp Alt\+ArrowDown Alt\+ArrowLeft Alt\+ArrowRight'/);
  assert.match(frostJs, /Use Alt\+arrow keys to move it without a mouse/);
  assert.match(frostJs, /\['toggle', '−', 'Minimize widget'\]/);
  assert.match(frost, /\.frost-cc-active \.frost-cc-main > \.frost-panel\s*\{[^}]*flex:\s*1 1 0[^}]*height:\s*100%[^}]*overflow:\s*hidden/);
  assert.match(frost, /@media \(max-width: 560px\)[^]*?grid-template-rows:\s*calc\(var\(--frost-cc-viewport-height, 100dvh\) - var\(--frost-cc-nav-offset, 0px\)/);
  assert.match(frost, /@media \(max-width: 560px\)[^]*?\.frost-input-row\s*\{[^}]*flex-direction:\s*column/);
  assert.match(frostJs, /window\.visualViewport\.addEventListener\('resize', syncMobileViewport/);
  assert.match(frostJs, /messages\.scrollHeight - messages\.scrollTop - messages\.clientHeight < 48/);
  assert.match(frostJs, /usesChatFirstMobileLayout/);
  assert.match(frostJs, /surface\.scrollTo\(\{ top: 0, left: 0, behavior: 'instant' \}\)/);
  assert.match(frostJs, /restoreMobileChatPosition,\s*agentWidgets/);
  assert.match(frostJs, /surfaceEls\.restoreMobileChatPosition\(\)/);
  assert.doesNotMatch(frostJs, /if \(active\) \{\s*restoreMobileChatPosition\(\)/);
  assert.match(frostJs, /if \(!usesChatFirstMobileLayout\(\)\)\s*\{\s*panel\.scrollIntoView\(/);
});

check('CONTROL: shrinking auto rows cannot replace content-sized stacked widget rails', () => {
  const prior = frost.replace(
    /(- 48px\))\s*max-content\s*max-content/,
    '$1 auto auto',
  );
  assert.notEqual(prior, frost, 'control must mutate the actual stacked layout');
  assert.doesNotMatch(prior, /- 48px\)\s*max-content\s*max-content/);
});

check('embedded apps retain mobile-sized controls', () => {
  assert.match(architecture, /\.arch-expand-all\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/);
  assert.match(architecture, /\.arch-tab\s*\{[^}]*min-height:\s*44px/);
  assert.match(tubeqr, /\.tubeqr-back\s*\{[^}]*min-height:\s*44px/);
});

console.log(`\n  ${checks} checks passed\n`);
