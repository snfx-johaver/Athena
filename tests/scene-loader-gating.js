'use strict';

// Guards the fix for the "fox pops in" defect.
//
// The site has a loader screen -- #loader, the fox glyph, the progress bar --
// and it exists precisely because the 3D assets are large. But it was never
// connected to asset loading. `hideLoader()` ran on a bare `setTimeout(..., 400)`
// while `GLTFLoader.load()` and `TextureLoader.load()` were un-awaited
// callbacks, and the live model (fox.glb) is 8.5 MB. So the loader dismissed
// itself about 400 ms in, on top of a page that was still downloading the thing
// the loader was there to cover, and the fox appeared abruptly afterwards.
// 'MODEL READY' was reported at construction time and was simply false.
//
// scene.js is a browser ES module that imports Three.js from a CDN, so this
// suite cannot execute it. These are structural assertions in the same spirit
// as tests/uploads-volume.js reading docker-compose.yml: blunt, but they fail
// loudly on the exact regression that matters.
//
// Run: node tests/scene-loader-gating.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const scenePath = path.join(__dirname, '..', 'public', 'js', 'scene.js');
const src = fs.readFileSync(scenePath, 'utf8');
const index = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const style = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');

function test(name, fn) {
  try { fn(); console.log('  \u2713 ' + name); }
  catch (err) { console.log('  \u2717 ' + name); console.log('      ' + err.message); process.exitCode = 1; }
}

console.log('scene-loader-gating');

test('the first loader frame uses the blue SVG instead of an orange emoji', () => {
  assert.match(
    index,
    /<img class="loader-fox" src="\/images\/favicon\.svg\?v=2"[^>]*>/,
    'the loader must source the blue brand mark directly',
  );
  assert.doesNotMatch(
    index,
    /class="loader-fox"[^>]*>[^<]*🦊/,
    'an orange emoji can paint before any animation filter is applied',
  );
  assert.match(
    style,
    /@keyframes foxPulse\s*\{[\s\S]*filter:\s*brightness\(1\)/,
    'the blue SVG must retain its colour through the animation keyframes',
  );
  assert.doesNotMatch(
    style,
    /@keyframes foxPulse\s*\{\s*(?:0%, 100%|50%)[^}]*hue-rotate/,
    'the SVG is already blue and must not be hue-rotated a second time',
  );
});

test('the loader is no longer hidden on a bare timer', () => {
  assert.doesNotMatch(
    src,
    /setTimeout\(\(\)\s*=>\s*\{\s*hideLoader\(\);/,
    'hideLoader() must not be scheduled on a fixed timeout; that was the defect',
  );
});

test('adaptive quality reacts by elapsed time instead of waiting for 60 slow frames', () => {
  assert.match(src, /const FPS_SAMPLE_MS = 1500;/,
    'the FPS sampler needs a short, explicit wall-clock window');
  assert.match(src, /if \(now - fpsLastTime < FPS_SAMPLE_MS\) return;/,
    'quality adaptation must run after elapsed time even when frames barely arrive');
  assert.doesNotMatch(src, /fpsCheckInterval < 60/,
    'waiting for 60 frames can leave a 3 FPS page overloaded for 20 seconds');
});

test('low-power mode bypasses every full-screen post-processing pass', () => {
  assert.match(src, /colorPass\.enabled = SCENE_CONFIG\.postProcessing\.colorCorrection && heavyEffectsEnabled;/);
  assert.match(src, /vignettePass\.enabled = SCENE_CONFIG\.postProcessing\.vignette && heavyEffectsEnabled;/);
  assert.match(src, /renderer\.shadowMap\.enabled = heavyEffectsEnabled;/);
  assert.match(src, /if \(SCENE_CONFIG\.lowPowerMode\) renderer\.render\(scene, camera\);\s*else composer\.render\(\);/,
    'low-power mode still pays for the post-processing composer');
});

test('very low FPS immediately switches to a minimal scene', () => {
  assert.match(src, /qualityLevel = 0;\s*applyQualityPreset\(0\);/,
    'a 4 FPS page must not wait through an intermediate-quality sample');
  assert.match(src, /document\.documentElement\.dataset\.sceneQuality = minimalScene/,
    'the active degradation tier must be measurable in production');
  assert.match(src, /renderer\.setPixelRatio\(Math\.min\(window\.devicePixelRatio, 0\.4\)\)/,
    'DPR 1 devices still need a lower render resolution when already frame-starved');
  assert.match(src, /const MINIMAL_FRAME_MS = 250;/,
    'minimal mode needs deliberate idle time for page interaction');
  assert.match(src, /if \(minimalScene && frameTime - lastMinimalFrameTime < MINIMAL_FRAME_MS\) return;/,
    'the expensive WebGL render must be skipped between capped minimal frames');
  assert.match(src, /dataset\.sceneFrameCap = minimalScene \? '4' : 'none';/,
    'the production surface must expose the intentional ambient frame cap');
});

test('minimal mode hides and stops updating decorative scene systems', () => {
  for (const line of [
    'if (volumetric && volumetric.group) volumetric.group.visible = !minimalScene;',
    'if (spine && spine.group) spine.group.visible = !minimalScene;',
    'if (spineFlow && spineFlow.mesh) spineFlow.mesh.visible = !minimalScene;',
    'if (helixDust && helixDust.points) helixDust.points.visible = !minimalScene;',
    'if (gpuParticles && gpuParticles.points) gpuParticles.points.visible = !minimalScene;',
    'if (bubbles && bubbles.group) bubbles.group.visible = !minimalScene;',
    'if (bgField && bgField.points) bgField.points.visible = !minimalScene;',
  ]) {
    assert.ok(src.includes(line), `${line} must remain in minimal mode`);
  }
  assert.match(src, /if \(gpuParticles && gpuParticles\.points\.visible\) \{/,
    'hidden GPU particles must not continue computing every frame');
  assert.match(src, /if \(bubbles\.group\.visible\) bubbles\.update/,
    'hidden bubbles must not continue rewriting geometry every frame');
  assert.match(src, /abstractBackground\.setEnabled\(isAbstractBackgroundEnabled\(\) && !minimalScene\)/,
    'the full-screen abstract shader must also stop rendering in minimal mode');
  assert.match(src, /if \(modelGlow\) modelGlow\.visible = !minimalScene;/,
    'the transparent hero glow shells must be removed from minimal rendering');
  assert.match(src, /if \(modelVapor\) modelVapor\.visible = !minimalScene/,
    'the transparent vapor planes must be removed from minimal rendering');
  assert.match(src, /child\.material\.side = minimalScene \? THREE\.FrontSide : THREE\.DoubleSide;/,
    'the fox must not pay for back-face rendering in minimal mode');
});

test('model loading reports real readiness', () => {
  assert.match(src, /this\.ready = new Promise\(/,
    'loadModel must expose a promise that resolves when the model has loaded');
  assert.match(src, /loadModel\(filename\)/, 'loadModel must still exist');
});

test('texture loading reports real readiness', () => {
  assert.match(src, /this\.textureReady = new Promise\(/,
    'applyTexture must expose a promise that resolves when the texture is applied');
});

test('asset readiness never rejects', () => {
  // A rejected promise here would strand the loader on screen forever, which is
  // a worse user outcome than the pop this fix removes. Both error paths must
  // resolve, not reject.
  const loadModelStart = src.indexOf('loadModel(filename)');
  const loadModelEnd = src.indexOf('applyLoadedModel(model)', loadModelStart);
  const loadModel = src.slice(loadModelStart, loadModelEnd);
  assert.ok(loadModelStart !== -1 && loadModelEnd > loadModelStart, 'could not delimit loadModel');
  assert.doesNotMatch(loadModel, /reject\(/,
    'a failed model load must resolve, so the loader is still dismissed');

  const texStart = src.indexOf('applyTexture(texturePath)');
  const texEnd = src.indexOf('_setTextureOnModel()', texStart);
  const applyTexture = src.slice(texStart, texEnd);
  assert.ok(texStart !== -1 && texEnd > texStart, 'could not delimit applyTexture');
  assert.doesNotMatch(applyTexture, /reject\(/,
    'a failed texture load must resolve, so the loader is still dismissed');
});

test('the loader waits on the real assets', () => {
  assert.match(src, /function whenCriticalAssetsReady\(/,
    'there must be a single place that decides when the page is presentable');
  assert.match(src, /\[fox\.ready, fox\.textureReady\]/,
    'the gate must wait on the model and its texture');
  assert.match(src, /whenCriticalAssetsReady\(criticalAssets\)\.then\(\(\)\s*=>\s*\{\s*\n\s*hideLoader\(\);/,
    'hideLoader must be called from the asset gate');
});

test('the wait is bounded so the loader can never trap the user', () => {
  assert.match(src, /CRITICAL_ASSET_TIMEOUT_MS/, 'there must be a timeout constant');
  assert.match(src, /Promise\.race\(\[settled, timeout\]\)/,
    'the wait must race the assets against a timeout');

  const m = src.match(/const CRITICAL_ASSET_TIMEOUT_MS = (\d+)/);
  assert.ok(m, 'the timeout must be a plain literal so it is auditable');
  const timeout = Number(m[1]);
  assert.ok(timeout >= 3000, 'too short a timeout reintroduces the pop on slow links');
  assert.ok(timeout <= 15000, 'too long a timeout is indistinguishable from a hang');
});

test('a minimum visible time avoids a flash on a warm cache', () => {
  assert.match(src, /LOADER_MIN_VISIBLE_MS/, 'there must be a floor constant');
  const m = src.match(/const LOADER_MIN_VISIBLE_MS = (\d+)/);
  assert.ok(m, 'the floor must be a plain literal');
  assert.ok(Number(m[1]) > 0, 'the floor must be positive');
});

test('reduced motion renders its one frame after the model arrives', () => {
  // These users get exactly one rendered frame and no animation loop. Rendering
  // it before the model loaded meant the only frame they ever saw had no fox in
  // it -- a worse bug than the pop, and invisible to everyone else.
  const start = src.indexOf('if (prefersReducedMotion)');
  assert.ok(start !== -1, 'the reduced-motion branch must still exist');
  const branch = src.slice(start, start + 500);
  assert.match(branch, /whenCriticalAssetsReady/,
    'the reduced-motion frame must also wait for the assets');
  assert.match(branch, /composer\.render\(\)/,
    'the reduced-motion branch must still render its single frame');
});

test('MODEL READY is reported when the model is ready', () => {
  assert.match(src, /fox\.ready\.then\(\(\)\s*=>\s*updateLoader\('MODEL READY'\)\)/,
    "'MODEL READY' must be tied to the load completing, not to construction");
});

test('the visual scene never creates or starts ambient audio', () => {
  assert.doesNotMatch(src, /\bAmbientWind\b/,
    'scene.js must not ship a separate wind/noise audio subsystem');
  assert.doesNotMatch(src, /new\s+\(window\.AudioContext\s*\|\|\s*window\.webkitAudioContext\)/,
    'scene.js must not create an AudioContext independently of the explicit audio controls');
  assert.doesNotMatch(src, /createBufferSource\(\)|\.loop\s*=\s*true/,
    'scene.js must not synthesize a looping noise source');
});

test('ordinary page interaction cannot unlock hidden scene audio', () => {
  assert.doesNotMatch(src, /addEventListener\(['"](?:click|scroll|touchstart)['"][^]*?startWind/,
    'clicking, scrolling, or touching the page must not start non-music audio');
});

test('the progress bar step count matches the steps actually reported', () => {
  const m = src.match(/const totalSteps = (\d+);/);
  assert.ok(m, 'totalSteps must be declared');
  // Counting is approximate by nature; this only catches the bar being wildly
  // out of step with reality, which is what makes a progress bar dishonest.
  const declared = Number(m[1]);
  const calls = (src.match(/updateLoader\(/g) || []).length - 1; // minus the definition
  assert.ok(declared >= 6 && declared <= calls + 2,
    `totalSteps (${declared}) is not plausible against ${calls} updateLoader calls`);
});

if (process.exitCode) {
  console.log('\nscene-loader-gating: FAILED');
} else {
  console.log('\nscene-loader-gating: all checks passed');
}
