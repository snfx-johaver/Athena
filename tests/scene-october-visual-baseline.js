'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const scene = fs.readFileSync(path.join(root, 'public', 'js', 'scene.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const admin = fs.readFileSync(path.join(root, 'public', 'admin', 'index.html'), 'utf8');

let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`  ok  ${label}`);
}

console.log('\nOctober 1 scene visual baseline');

check('primary and diffuse volumetric rays retain the October vertical falloffs', () => {
  assert.match(
    scene,
    /float vertical = smoothstep\(0\.0, 0\.3, vUv\.y\) \* smoothstep\(1\.0, 0\.25, vUv\.y \+ vertNoise\)/,
  );
  assert.match(
    scene,
    /float vertical = smoothstep\(0\.0, 0\.35, vUv\.y\) \* smoothstep\(1\.0, 0\.3, vUv\.y\)/,
  );
  assert.doesNotMatch(scene, /float verticalEdge = /);
});

check('solar disc intensity is not clipped by a geometry edge fade', () => {
  assert.match(scene, /float intensity = \(core \+ corona \+ flares\);/);
  assert.doesNotMatch(scene, /geometryEdgeFade/);
});

check('abstract background uses the displaced October mesh and vertex noise', () => {
  assert.match(scene, /new THREE\.PlaneGeometry\(2\.4, 2\.4, 64, 64\)/);
  assert.match(scene, /float n1 = noise\(pos \* 2\.0 \+ vec2\(uTime \* 0\.04, -uScroll \* 0\.7\)\)/);
  assert.match(scene, /float n2 = noise\(pos\.yx \* 2\.8 - vec2\(uTime \* 0\.03, uScroll \* 0\.5\)\)/);
  assert.match(scene, /vec2 displacement = vec2\(n1 - 0\.5, n2 - 0\.5\) \* 0\.025/);
  assert.match(scene, /pos \+= displacement \+ uMouse \* 0\.012 \* centerFalloff/);
  assert.match(scene, /gl_Position = vec4\(pos, 0\.0, 1\.0\)/);
});

check('dark scene values match the October lighting composition', () => {
  assert.match(scene, /renderer\.setClearColor\(0x050508\)/);
  assert.match(scene, /scene\.fog = new THREE\.FogExp2\(instanceThemeId === 'space' \? 0x050713 : 0x050508, 0\.003\)/);
  assert.match(scene, /renderer\.toneMappingExposure = 1\.4/);
  assert.match(scene, /bloom\.strength = isMobile \? 0\.2 : 0\.35/);
  assert.match(scene, /\[0\.12, 0\.9, 0\.24\] : \[0\.35, 0\.32, 0\.9\]/);
  assert.match(scene, /m === modelGlow\.children\[0\] \? 0\.08 : 0\.04/);
  assert.match(scene, /new THREE\.AmbientLight\(0x223344, 0\.6\)/);
  assert.match(scene, /new THREE\.DirectionalLight\(0xddeeff, 2\.0\)/);
  assert.match(scene, /new THREE\.PointLight\(0x6c63ff, 1\.5, 200\)/);
  assert.match(scene, /new THREE\.PointLight\(0x00d4aa, 2, 200\)/);
});

check('hero composition matches the October responsive positions', () => {
  assert.match(scene, /function applyResponsiveHeroComposition\(\)/);
  assert.match(scene, /fox\.group\.position\.x = width <= 480 \? 7 : width <= 768 \? 5 : 0/);
  assert.match(scene, /fox\.group\.position\.y = width <= 480 \? -4 : width <= 768 \? 0 : 10/);
  assert.match(scene, /fox = new ArcticFox\(\);\s*applyResponsiveHeroComposition\(\)/);
  assert.match(scene, /if \(abstractBackground\) abstractBackground\.resize\(w, h\);\s*applyResponsiveHeroComposition\(\)/);
});

check('scene cache version advances beyond the merged v37 reference', () => {
  for (const html of [index, admin]) {
    assert.ok(Number(html.match(/\/js\/scene\.js\?v=(\d+)/)?.[1]) >= 40);
  }
});

check('later nonvisual viewport and low-power safeguards remain intact', () => {
  assert.match(scene, /function renderViewportSize\(\)/);
  assert.match(scene, /renderer\.setSize\(initialRenderViewport\.width, initialRenderViewport\.height, false\)/);
  assert.match(scene, /filmPass\.uniforms\.uTime\.value = time;\s*composer\.render\(\);/);
  assert.doesNotMatch(scene, /if \(SCENE_CONFIG\.lowPowerMode\) renderer\.render\(scene, camera\)/);
  assert.match(scene, /whenCriticalAssetsReady\(criticalAssets\)/);
  assert.match(scene, /sceneThemeObserver\.observe/);
  assert.match(scene, /webglcontextlost/);
});

console.log(`\nOctober 1 scene visual baseline: ${checks} checks passed`);
