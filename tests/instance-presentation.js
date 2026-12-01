'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {
  applyPresentationToLegacySettings,
  DEFAULT_INSTANCE_SETTINGS,
  SettingsValidationError,
  buildLegacyInstanceSettings,
  initializeInstanceSettings,
  normalizeDesign,
  normalizeIdentity,
  normalizeMusic,
  resolveTheme,
} = require('../lib/instancePresentation');
const { createInstancePresentationRouter } = require('../lib/instancePresentationRouter');
const { switchDesign, rememberDesign, effectiveModels } = require('../lib/instanceThemeSettings');

async function testBuiltInAssetAliases() {
  const express = require('express');
  const { createHash } = require('node:crypto');
  const { ASSET_ALIASES, createBuiltInAssetAliases, includeAssetAliases } = require('../lib/builtInAssetAliases');
  const publicDir = path.join(__dirname, '..', 'public');
  const app = express();
  app.use(createBuiltInAssetAliases(publicDir));
  app.use(express.static(publicDir));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const contracts = [
    ['/images/fox-head-3d-2.png', '/images/fox3.png', 3412190, '09bcf8ad6344b67b0897f3802bbd6a7c243d5e725743734fffdabc5cb8ef29ed'],
    ['/images/fox-head-3d-3.png', '/images/fox.png', 3424858, '977953f1b786a64d6fcf8ba41e27c55723bdec08d0bef494b50449df4cf26469'],
    ['/models/fox-white.glb', '/models/fox.glb', 8914300, 'e4278a16af493e049728cfb18f69cc6fa4881718930725e91f2f70db98129ed0'],
  ];
  try {
    for (const [alias, canonical, bytes, digest] of contracts) {
      assert.equal(ASSET_ALIASES[alias], canonical);
      assert.equal(fs.existsSync(path.join(publicDir, alias.slice(1))), false, 'Redundant binary must be absent');
      const expected = fs.readFileSync(path.join(publicDir, canonical.slice(1)));
      assert.equal(expected.length, bytes);
      assert.equal(createHash('sha256').update(expected).digest('hex'), digest, 'Original appearance bytes must be retained');
      const response = await fetch(`${base}${alias}?v=compatibility`);
      assert.equal(response.status, 200);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected);
      const head = await fetch(base + alias, { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(Number(head.headers.get('content-length')), bytes);
      const encoded = await fetch(base + alias.replace('fox', '%66ox'));
      assert.equal(encoded.status, 200, 'Existing URL-encoded asset references must survive');
      assert.deepEqual(Buffer.from(await encoded.arrayBuffer()), expected);
      assert.equal((await fetch(base + alias, { method: 'POST' })).status, 404);
      const directory = alias.startsWith('/models/') ? 'models' : 'images';
      const files = fs.readdirSync(path.join(publicDir, directory));
      assert(includeAssetAliases(files, directory).includes(path.posix.basename(alias)),
        'Saved selections must remain selectable in both Admin catalogues');
      assert.equal(includeAssetAliases([], directory).length, 0, 'No success-shaped alias for an absent target');
    }
    for (const override of [
      { modelOverride: 'fox-white.glb' },
      { spineModelOverride: 'fox-white.glb' },
      { modelTextureOverride: 'fox-head-3d-2.png' },
      { modelTextureOverride: 'fox-head-3d-3.png' },
    ]) {
      const design = normalizeDesign(override);
      const retained = switchDesign({}, design, override);
      for (const [key, value] of Object.entries(override)) assert.equal(retained.design[key], value);
      assert.deepEqual(effectiveModels({}, retained.design, publicDir),
        effectiveModels({}, design, publicDir), 'No preset/filename-dependent behavior changes');
    }
    assert.equal((await fetch(base + '/images/fox-head-3d-4.png')).status, 404);
    assert.equal((await fetch(base + '/images/fox-head-3d-2.png/extra')).status, 404);
    for (const [alias, canonical] of [
      ['/images/agents/curator-tag.png', '/images/agents/curator.png'],
      ['/images/agents/grid-tag.png', '/images/agents/grid.png'],
      ['/images/agents/heart-tag.png', '/images/agents/hearth.png'],
    ]) {
      const response = await fetch(base + alias);
      assert.equal(response.status, 200);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), fs.readFileSync(path.join(publicDir, canonical)));
      const files = fs.readdirSync(path.join(publicDir, 'images', 'agents'));
      assert(includeAssetAliases(files, 'images/agents').includes(path.posix.basename(alias)));
    }
    assert(!includeAssetAliases(['curator.png'], 'images').includes('curator-tag.png'),
      'nested agent aliases must not leak into the root texture catalogue');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

async function testThemeAdmin() {
  const { profiles } = require('../lib/instanceThemeSettings');
  const { listThemes } = require('../lib/instanceThemes');
  const nodes = new Map();
  const events = new Map();
  function element(tagName = 'div') {
    return {
      tagName, value: '', checked: false, children: [], style: {}, listeners: new Map(),
      addEventListener(name, handler) { this.listeners.set(name, handler); },
      setAttribute(name, value) { this[name] = value; },
      replaceChildren() { this.children = []; },
      appendChild(child) { child.parent = this; this.children.push(child); },
      append(...children) { children.forEach(child => this.appendChild(child)); },
      querySelectorAll(tag) { return this.children.flatMap(child => [
        ...(child.tagName === tag ? [child] : []), ...child.querySelectorAll(tag),
      ]); },
      querySelector(tag) { return this.querySelectorAll(tag)[0] || null; },
      focus() {},
      remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); },
    };
  }
  const byId = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  let design = { ...DEFAULT_INSTANCE_SETTINGS.design, modelOverride: 'fox.glb', modelTextureOverride: 'fox.webp' };
  let settings = {
    mainModel: 'fox.glb', modelTexture: 'fox.webp', glowingEyes: true,
    defaults: { music: 'random', frostMicEnabled: false },
  };
  let fail = '';
  let music = { ...DEFAULT_INSTANCE_SETTINGS.music };
  let tracks = [
    { id: 'platform:welcome.mp3', title: 'Welcome', source: 'platform' },
    { id: 'instance:12345678-1234-1234-1234-123456789abc.mp3', title: 'Uploaded track', source: 'instance' },
  ];
  let confirmRemoval = true;
  let musicEvent;
  let writes = 0;
  let preview;
  const uploadedModel = 'instance-12345678-1234-1234-1234-123456789abc.glb';
  const uploadedTexture = 'instance-12345678-1234-1234-1234-123456789abc.png';
  const modelFiles = ['fox.glb', 'robot2.glb', 'scifi_drone2.glb', 'spine.glb'];
  const textureFiles = ['fox.webp', 'theme-space-matcap.png', 'theme-gaia-matcap.png'];
  const context = {
    document: { getElementById: byId, createElement: element },
    window: {
      addEventListener(name, handler) { events.set(name, handler); },
      dispatchEvent(event) { events.get(event.type)?.(event); },
      confirm() { return confirmRemoval; },
      SNFXMusicTracks: require('../public/ui/musicTracks'),
      SNFXThemePreview: { clear() {}, async show(payload, theme) { preview = { payload, theme }; } },
    },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
    fetch: async (url, options = {}) => {
      if (url === fail) return { ok: false, status: 503, json: async () => ({ error: 'planted unavailable' }) };
      let body;
      if (url.endsWith('/config')) body = {
        identity: DEFAULT_INSTANCE_SETTINGS.identity, design, music,
        themes: listThemes(), themeProfiles: profiles(settings, design),
      };
      else if (url.endsWith('/tracks')) body = { tracks };
      else if (url.includes('/music/tracks/')) {
        assert.ok(['DELETE', 'POST'].includes(options.method));
        assert.equal(options.headers['X-CSRF-Token'], 'fixture-csrf');
        const trackId = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));
        if (options.method === 'POST') {
          tracks.push({ id: trackId, title: 'Welcome', source: 'platform' });
          music.removedPlatformTracks = music.removedPlatformTracks.filter(filename => `platform:${filename}` !== trackId);
        } else {
          tracks = tracks.filter(track => track.id !== trackId);
          music = { ...music, mode: 'off', defaultTrackId: '',
            removedPlatformTracks: trackId.startsWith('platform:')
              ? [...music.removedPlatformTracks, trackId.slice('platform:'.length)]
              : music.removedPlatformTracks };
        }
        body = { music };
      }
      else if (url === '/api/models') body = modelFiles;
      else if (url === '/api/textures') body = textureFiles;
      else if (url.endsWith('/uploads')) {
        assert.equal(options.method, 'POST');
        assert.equal(options.headers['X-CSRF-Token'], 'fixture-csrf');
        assert.equal(options.headers['Content-Type'], 'application/octet-stream');
        assert.equal(options.headers['X-Upload-Name'], encodeURIComponent(options.body.name));
        const isModel = url.includes('/models/');
        const name = isModel ? uploadedModel : uploadedTexture;
        (isModel ? modelFiles : textureFiles).push(name);
        body = { asset: { name } };
      }
      else if (url.endsWith('/design')) {
        assert.equal(options.method, 'PUT');
        assert.equal(options.headers['X-CSRF-Token'], 'fixture-csrf');
        const prepared = switchDesign(settings, design, JSON.parse(options.body));
        settings = prepared.settings;
        design = prepared.design;
        body = { design };
        writes++;
      } else throw new Error(`Unexpected Admin request: ${url}`);
      return { ok: true, json: async () => structuredClone(body) };
    },
  };
  context.window.snfxAdminCsrfToken = 'fixture-csrf';
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'instance-admin.js'), 'utf8'), context);
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  const choose = async themeId => {
    byId('instance-theme').value = themeId;
    await byId('instance-theme').listeners.get('change')();
  };
  const save = async () => {
    await byId('instance-design-save').listeners.get('click')();
    await settle();
  };
  await context.window.SNFXInstanceAdmin.load();
  byId('instance-music-mode').value = 'specific';
  byId('instance-music-track').value = 'platform:welcome.mp3';
  byId('instance-music-logged-in').checked = true;
  context.window.dispatchEvent(new context.CustomEvent('snfx:instance-settings-saved', { detail: { source: 'microphone' } }));
  await settle();
  assert.equal(byId('instance-music-mode').value, 'specific',
    'Saving adjacent microphone defaults must not discard unsaved playback selections');
  assert.equal(byId('instance-music-track').value, 'platform:welcome.mp3');
  assert.equal(byId('instance-music-logged-in').checked, true);
  context.window.addEventListener('snfx:music-catalogue', event => { musicEvent = event.detail; });
  const removalButtons = () => byId('instance-music-tracks').children
    .map(item => item.children[2]).filter(Boolean);
  assert.equal(removalButtons().length, 2, 'Both built-in and uploaded tracks need Remove buttons');
  confirmRemoval = false;
  await removalButtons()[0].listeners.get('click')();
  assert.equal(tracks.length, 2, 'Declining removal must not send a write');
  confirmRemoval = true;
  fail = '/api/instance/admin/music/tracks/platform%3Awelcome.mp3';
  await removalButtons()[0].listeners.get('click')();
  assert.equal(tracks.length, 2);
  assert.equal(removalButtons()[0].disabled, false);
  assert.match(byId('instance-music-upload-status').textContent, /planted unavailable/);
  fail = '';
  await removalButtons()[0].listeners.get('click')();
  assert.equal(tracks.length, 1);
  assert.equal(musicEvent.length, 1, 'The active player receives the refreshed catalogue');
  await removalButtons()[0].listeners.get('click')();
  assert.equal(tracks.length, 0);
  assert.equal(musicEvent.length, 0);
  assert.equal(byId('instance-music-tracks').children[0].textContent, 'No music tracks are available.');
  assert.equal(removalButtons()[0].textContent, 'Add');
  await removalButtons()[0].listeners.get('click')();
  assert.equal(tracks.length, 1, 'Removed built-in tracks can be added without another upload');
  assert.equal(music.removedPlatformTracks.length, 0);
  assert.equal(music.mode, 'off', 'Restoring a track must not turn playback on');
  assert.equal(byId('instance-model-override').value, 'fox.glb');
  assert.equal(byId('instance-texture-override').value, 'fox.webp');
  await choose('space');
  assert.equal(byId('instance-model-override').value, '', 'Space must not inherit Frost');
  assert.equal(byId('instance-glowing-eyes').checked, false);
  byId('instance-model-override').value = 'robot2.glb';
  byId('instance-spine-model-override').value = 'custom-satellite.glb';
  byId('instance-texture-override').value = 'theme-space-matcap.png';
  byId('instance-glowing-eyes').checked = true;
  await byId('instance-design-preview').listeners.get('click')();
  assert.equal(preview.payload.themeId, 'space');
  assert.equal(preview.theme.id, 'space');
  assert.equal(preview.payload.spineModelOverride, 'custom-satellite.glb');
  assert.equal(preview.payload.modelTextureOverride, 'theme-space-matcap.png');
  assert.equal(writes, 0, 'Preview must never persist settings');
  await save();
  assert.equal(writes, 1);
  assert.equal(design.themeId, 'space');
  await choose('gaia');
  assert.equal(byId('instance-model-override').value, '');
  assert.equal(byId('instance-texture-override').value, '');
  await save();
  await choose('frost');
  assert.equal(byId('instance-model-override').value, 'fox.glb');
  assert.equal(byId('instance-texture-override').value, 'fox.webp');
  assert.equal(byId('instance-glowing-eyes').checked, true);
  await save();
  await choose('space');
  assert.equal(byId('instance-spine-model-override').value, 'custom-satellite.glb');
  assert.ok(byId('instance-spine-model-override').children.some(option =>
    option.value === 'custom-satellite.glb' && /unavailable/.test(option.textContent)));
  assert.equal(byId('instance-texture-override').value, 'theme-space-matcap.png');
  assert.equal(settings.defaults.music, 'random');
  assert.equal(settings.defaults.frostMicEnabled, false);
  assert.ok(byId('instance-spine-model-override').children.some(option =>
    option.value === 'none' && /None/.test(option.textContent)));
  byId('instance-spine-model-override').value = 'none';
  await save();
  await choose('frost');
  await choose('space');
  assert.equal(byId('instance-spine-model-override').value, 'none');
  assert.ok(!byId('instance-spine-model-override').children.some(option =>
    option.value === 'none' && /unavailable/.test(option.textContent)));
  const writesBeforeUploads = writes;
  for (const [kind, name] of [['model', 'My tree.glb'], ['texture', 'My texture.png']]) {
    await byId(`instance-${kind}-upload`).listeners.get('change')({ target: { files: [{ name }] } });
    assert.equal(byId(`instance-${kind}-upload`).disabled, false);
    assert.match(byId('instance-asset-upload-status').textContent, /Upload saved/);
  }
  assert.equal(writes, writesBeforeUploads, 'Uploading must not save or change selections');
  assert.equal(byId('instance-spine-model-override').value, 'none');
  for (const id of ['instance-model-override', 'instance-spine-model-override']) {
    assert.ok(byId(id).children.some(option => option.value === uploadedModel));
  }
  byId('instance-model-override').value = uploadedModel;
  byId('instance-texture-override').value = uploadedTexture;
  await save();
  assert.equal(byId('instance-model-override').value, uploadedModel);
  assert.equal(byId('instance-texture-override').value, uploadedTexture);
  fail = '/api/instance/admin/models/uploads';
  await byId('instance-model-upload').listeners.get('change')({ target: { files: [{ name: 'rejected.glb' }] } });
  assert.match(byId('instance-asset-upload-status').textContent, /planted unavailable/);
  assert.equal(byId('instance-model-upload').disabled, false);
  fail = '/api/instance/admin/design';
  await choose('frost');
  await save();
  assert.equal(design.themeId, 'space', 'Failed save must not change the active theme');
  assert.match(byId('instance-design-status').textContent, /planted unavailable/);
  fail = '/api/models';
  await context.window.SNFXInstanceAdmin.load();
  assert.equal(byId('instance-design-save').disabled, true);
  assert.equal(byId('instance-design-preview').disabled, true);
  assert.match(byId('instance-design-status').textContent, /Could not load/);
  console.log('Selected-theme Admin saves/previews, overrides, round trips and failure controls passed.');
}

function testTreeOrientationAndSpineVisibility() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'theme-model-assets.js'), 'utf8');
  const helper = source.slice(source.indexOf('export function isTreeModel'),
    source.indexOf('export function applyThemeMatcap')).replaceAll('export ', '');
  const context = {};
  vm.runInNewContext(helper, context);
  const model = { rotation: { x: 0 }, children: [{ rotation: { x: 0 } }],
    updateMatrixWorld(force) { assert.equal(force, true); } };
  context.orientThemeModel(model, 'digital_tree_3d.glb');
  assert.equal(model.children[0].rotation.x, -Math.PI / 2);
  assert.equal(model.rotation.x, 0, 'Keep the animated root Y-up while the spine spins');
  const unrelated = { ...model, children: [{ rotation: { x: 0.25 } }] };
  context.orientThemeModel(unrelated, 'fox.glb');
  assert.equal(unrelated.children[0].rotation.x, 0.25, 'Do not rotate unrelated models');
  const bytes = fs.readFileSync(path.join(__dirname, '..', 'public', 'models', 'digital_tree_3d.glb'));
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength));
  const binOffset = 20 + jsonLength + 8;
  function trunkCenter(name) {
    const node = json.nodes.find(item => item.name === name);
    assert.ok(!node.matrix && !node.rotation && !node.translation, 'Fixture vertices must be in the measured asset frame');
    const accessor = json.accessors[json.meshes[node.mesh].primitives[0].attributes.POSITION];
    assert.equal(accessor.componentType, 5126);
    const view = json.bufferViews[accessor.bufferView];
    const center = [0, 0, 0];
    for (let i = 0; i < accessor.count; i++) for (let axis = 0; axis < 3; axis++) {
      center[axis] += bytes.readFloatLE(binOffset + (view.byteOffset || 0)
        + (accessor.byteOffset || 0) + i * (view.byteStride || 12) + axis * 4) / accessor.count;
    }
    return center;
  }
  const bottom = trunkCenter('Trunk'), top = trunkCenter('Trunk_4');
  const dy = top[1] - bottom[1], dz = top[2] - bottom[2];
  const rotation = model.children[0].rotation.x;
  const uprightY = dy * Math.cos(rotation) - dz * Math.sin(rotation);
  const uprightZ = dy * Math.sin(rotation) + dz * Math.cos(rotation);
  assert.ok(uprightY > 3, 'Actual tree trunk must rise along positive scene Y');
  assert.ok(Math.abs(uprightZ) < 0.1, 'Actual tree trunk must not lie along scene Z');
  for (const filename of ['tree_of_life_deep_roots.glb', 'tree_of_life_golden_roots_textured.glb']) {
  const deepBytes = fs.readFileSync(path.join(__dirname, '..', 'public', 'models', filename));
  const deepJson = JSON.parse(deepBytes.toString('utf8', 20, 20 + deepBytes.readUInt32LE(12)));
  const deep = { ...model, children: [{ rotation: { x: 0 } }] };
  context.orientThemeModel(deep, filename);
  assert.equal(deep.children[0].rotation.x, -Math.PI / 2);
  const world = deepJson.nodes[deepJson.scenes[0].nodes[0]];
  assert.ok(!world.matrix && !world.rotation && !world.translation);
  for (const [name, aboveGround] of [['Leaf ', true], ['Deep primary root ', false]]) {
    const parts = deepJson.nodes.filter(node => node.name?.startsWith(name) && node.mesh != null);
    assert.ok(parts.length > 10, `Measure actual ${name} geometry`);
    const centers = parts.map(node => {
      assert.ok(!node.matrix && !node.rotation && !node.translation);
      const accessor = deepJson.accessors[deepJson.meshes[node.mesh].primitives[0].attributes.POSITION];
      const center = accessor.min.map((value, axis) => (value + accessor.max[axis]) / 2);
      return center[1] * Math.cos(deep.children[0].rotation.x)
        - center[2] * Math.sin(deep.children[0].rotation.x);
    });
    const average = centers.reduce((sum, value) => sum + value, 0) / centers.length;
    assert.ok(aboveGround ? average > 3 : average < 0,
      'The deep-root tree must have its canopy above and roots below the ground');
  }
  assert.equal(context.isTreeModel(filename), true);
  if (filename === 'tree_of_life_golden_roots_textured.glb') {
    const materials = deepJson.materials;
    assert.equal(materials.length, 3);
    assert.ok(materials.some(material => /Emerald foliage/.test(material.name)));
    assert.ok(materials.some(material => /Rich walnut/.test(material.name)));
    const roots = materials.find(material => /bioluminescent amber/.test(material.name));
    assert.deepEqual(roots.emissiveFactor, [1, 0.32, 0.025]);
    assert.ok(deepJson.meshes.some(mesh => mesh.primitives.some(primitive =>
      primitive.attributes.COLOR_0 != null && primitive.material != null)));
  }
  }
  const scene = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'scene.js'), 'utf8');
  const branch = scene.slice(scene.indexOf("    if (spineModel !== 'none' && !natureRootMode && !spaceGalaxyMode)"), scene.indexOf("    updateLoader('NERVOUS SYSTEM')"));
  assert.ok(branch.length > 100);
  for (const [choice, expected] of [['none', []], ['', ['procedural']], ['spine.glb', ['spine.glb']]]) {
    const loaded = [];
    vm.runInNewContext(branch, {
      spineModel: choice,
      natureRootMode: false,
      spaceGalaxyMode: false,
      DigitalSpine: class {
        loadModel(name) { loaded.push(name); }
        buildNervousSystem() { loaded.push('procedural'); }
      },
    });
    assert.deepEqual(loaded, expected);
  }
  vm.runInNewContext(branch, { spineModel: 'spine.glb', natureRootMode: true,
    DigitalSpine: class { constructor() { throw new Error('Nature must not load unrelated spine'); } } });
  vm.runInNewContext(branch, { spineModel: 'spine.glb', natureRootMode: false, spaceGalaxyMode: true,
    DigitalSpine: class { constructor() { throw new Error('Galaxy must not load unrelated spine'); } } });
  assert.match(scene, /orientThemeModel\(obj, filename\)/);
  assert.match(scene, /orientThemeModel\(model, filename\)/);
  const preview = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'theme-model-preview.js'), 'utf8');
  assert.match(preview, /orientThemeModel\(main, filename\)/);
  assert.match(preview, /orientThemeModel\(spine, design\.spineModelOverride\)/);
  assert.match(preview, /design\.spineModelOverride !== 'none'/);
  assert.match(preview, /design\.modelTextureOverride === 'none' \? ''/);
  assert.match(preview, /design\.glowingEyes && !isTreeModel\(filename\)/);
  for (const themeId of ['frost', 'space', 'gaia', 'technology', 'geocities']) {
    assert.equal(effectiveModels({}, { themeId, modelTextureOverride: 'none' }).modelTexture, '');
  }
}

function testThemeAssets() {
  const { PNG } = require('pngjs');
  const { generate } = require('../scripts/generate-theme-textures');
  const publicDir = path.join(__dirname, '..', 'public');
  for (const theme of require('../lib/instanceThemes').listThemes()) {
    const resolved = effectiveModels({}, { ...DEFAULT_INSTANCE_SETTINGS.design, themeId: theme.id }, publicDir);
    if (theme.id === 'frost') {
      assert.equal(resolved.modelTexture, '', 'Do not inject a video into the Frost image loader');
    } else if (theme.id === 'gaia') {
      assert.equal(resolved.mainModel, 'tree.glb');
      assert.equal(resolved.modelTexture, 'fox-nature.webp');
      const image = fs.readFileSync(path.join(publicDir, 'images', resolved.modelTexture));
      assert.equal(image.toString('ascii', 0, 4), 'RIFF');
      assert.equal(image.toString('ascii', 8, 12), 'WEBP');
      const custom = effectiveModels({}, {
        ...DEFAULT_INSTANCE_SETTINGS.design, themeId: 'gaia',
        modelOverride: 'custom.glb', modelTextureOverride: 'custom.png',
      }, publicDir);
      assert.equal(custom.mainModel, 'custom.glb');
      assert.equal(custom.modelTexture, 'custom.png');
      const foxDesign = { ...DEFAULT_INSTANCE_SETTINGS.design, modelTextureOverride: 'fox.webp' };
      assert.equal(effectiveModels({}, { ...foxDesign, themeId: 'gaia' }, publicDir).modelTexture, 'fox-nature.webp');
      assert.equal(effectiveModels({}, { ...foxDesign, themeId: 'frost' }, publicDir).modelTexture, 'fox.webp');
      assert.equal(effectiveModels({}, { ...foxDesign, themeId: 'space' }, publicDir).modelTexture, 'fox.webp');
      assert.equal(effectiveModels({}, { ...foxDesign, themeId: 'gaia', modelTextureOverride: 'none' }, publicDir).modelTexture, '');
    } else if (theme.id === 'space') {
      assert.equal(resolved.mainModel, 'space.glb');
      assert.equal(resolved.modelTexture, 'galaxy-nebula.png');
      const { generateGalaxyTexture } = require('../scripts/generate-galaxy-texture');
      const bytes = fs.readFileSync(path.join(publicDir, 'images', resolved.modelTexture));
      assert.deepEqual(bytes, generateGalaxyTexture());
      const image = PNG.sync.read(bytes);
      assert.equal(image.width, 1024);
      assert.equal(image.height, 1024);
      assert.ok(image.data.some((value, i) => i % 4 === 3 && value === 0));
      assert.ok(image.data.some((value, i) => i % 4 === 3 && value > 120));
    } else if (theme.id === 'geocities') {
      assert.equal(resolved.mainModel, 'fox.glb');
      assert.equal(resolved.modelTexture, 'fox.webp');
      const design = normalizeDesign({ themeId: theme.id });
      assert.equal(switchDesign({}, DEFAULT_INSTANCE_SETTINGS.design, design).design.themeId, 'geocities');
    } else {
      assert.equal(resolved.modelTexture, `theme-${theme.id}-matcap.png`);
      const bytes = fs.readFileSync(path.join(publicDir, 'images', resolved.modelTexture));
      assert.deepEqual(bytes, generate(theme.id));
      const image = PNG.sync.read(bytes);
      assert.equal(image.width, 256);
      assert.equal(image.height, 256);
      assert.ok(new Set(image.data).size > 128, 'Texture must decode to nontrivial lighting data');
    }
    if (!resolved.mainModel) continue;
    const bytes = fs.readFileSync(path.join(publicDir, 'models', resolved.mainModel));
    assert.equal(bytes.toString('utf8', 0, 4), 'glTF');
    assert.equal(bytes.readUInt32LE(4), 2);
    assert.equal(bytes.readUInt32LE(8), bytes.length);
    const json = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
    assert.ok(json.meshes.length > 0);
    assert.ok(json.accessors.some(accessor => accessor.type === 'VEC3' && accessor.count > 30));
    assert.equal(json.buffers[0].uri, undefined, 'Default GLB geometry must be self-contained');
    if (theme.id === 'gaia') {
      const primitives = json.meshes.flatMap(mesh => mesh.primitives);
      assert.equal(primitives.length, 1460);
      assert.equal(primitives.filter(primitive => primitive.attributes.TEXCOORD_0 !== undefined).length, 1452);
      for (const primitive of primitives.filter(item => item.attributes.TEXCOORD_0 !== undefined)) {
        const uv = json.accessors[primitive.attributes.TEXCOORD_0];
        assert.equal(uv.type, 'VEC2');
        assert.equal(uv.count, json.accessors[primitive.attributes.POSITION].count);
      }
    }
  }
}

function testThemeMatcap() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'theme-model-assets.js'), 'utf8');
  const helper = source.slice(source.indexOf('export function applyThemeMatcap'),
    source.indexOf('export function buildProceduralGaiaTree')).replaceAll('export ', '');
  assert.ok(helper.length > 500);
  let computed = 0;
  const mesh = name => ({
    isMesh: true, name, material: { dispose() {} },
    geometry: {
      getAttribute() { return null; },
      computeVertexNormals() { computed++; },
    },
  });
  const body = mesh('body');
  const eye = mesh('left-eye');
  const leaf = mesh('gaia-leaf');
  const context = {
    THREE: {
      SRGBColorSpace: 'srgb', DoubleSide: 2,
      MeshMatcapMaterial: class { constructor(options) { Object.assign(this, options); } dispose() {} },
    },
  };
  vm.runInNewContext(helper, context);
  const model = { traverse(fn) { [body, eye, leaf].forEach(fn); } };
  const texture = {};
  assert.equal(context.applyThemeMatcap(model, texture), 2);
  assert.equal(computed, 2, 'Unlit GLBs must acquire normals before matcap shading');
  assert.equal(body.material.matcap, texture);
  assert.equal(eye.material.matcap, undefined);
  assert.equal(texture.colorSpace, 'srgb');
  assert.equal(context.applyThemeMatcap(model, texture, { canopyOnly: true }), 1);
  assert.equal(leaf.material.transparent, true);
  assert.equal(leaf.material.depthWrite, false);
  assert.equal(body.material.transparent, false);
  const tree = {
    position: { set(x, y, z) { Object.assign(this, { x, y, z }); } },
    scale: { setScalar(value) { this.value = value; } },
  };
  context.fitGaiaTreeViewport(tree, 390, 844);
  assert.equal(tree.position.x, 4, 'Match the mobile camera target');
  assert.ok(tree.scale.value < 0.46, 'Portrait canopy must fit the narrow horizontal field of view');
  context.fitGaiaTreeViewport(tree, 1280, 900);
  assert.equal(tree.scale.value, 1);
  assert.equal(tree.position.x, 0);
}

function testTreeTexture() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'theme-model-assets.js'), 'utf8');
  const helper = source.slice(source.indexOf('export function applyThemeTexture'),
    source.indexOf('export function applyThemeMatcap')).replace('export ', '');
  assert(helper.includes('texture.flipY = false'));
  const original = { clone() { return { color: { set(value) { this.value = value; } } }; }, dispose() {} };
  const mesh = uv => ({ isMesh: true, name: 'tree', material: original,
    geometry: { getAttribute: name => uv && name === 'uv' ? {} : null } });
  const mapped = mesh(true), unmapped = mesh(false);
  let matcaps = 0;
  const context = { THREE: { SRGBColorSpace: 'srgb' }, applyThemeMatcap() { matcaps++; return 1; } };
  vm.runInNewContext(helper, context);
  const texture = {};
  const model = { getObjectByName() { return null; }, traverse(fn) { [mapped, unmapped].forEach(fn); } };
  assert.equal(context.applyThemeTexture(model, texture, '/images/tree-texture.png'), 1);
  assert.equal(mapped.material.map, texture);
  assert.equal(mapped.material.color.value, 0xffffff);
  assert.equal(texture.flipY, false);
  assert.equal(texture.colorSpace, 'srgb');
  assert.equal(unmapped.material, original, 'Unmapped accent meshes retain original GLB materials');
  assert.equal(matcaps, 0, 'Bark image must use UVs, never view-space matcap');
  context.applyThemeTexture(model, {}, '/images/custom.png');
  assert.equal(matcaps, 1, 'Existing custom texture behavior is preserved');
  const broken = helper.replace("filename.split('/').pop() !== 'tree-texture.png'", 'true');
  assert.notEqual(broken, helper);
  vm.runInNewContext(broken, context);
  const control = mesh(true);
  context.applyThemeTexture({ getObjectByName() { return null; }, traverse(fn) { fn(control); } }, {}, 'tree-texture.png');
  assert.throws(() => assert.notEqual(control.material, original),
    'Planted matcap-only regression must fail actual UV texture assertion');
}

function testGalaxyJourney() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'space-galaxy-journey.js'), 'utf8');
  const predicate = source.match(/export function usesSpaceGalaxyJourney[\s\S]*?\n\}/)[0].replace('export ', '');
  const context = {};
  vm.runInNewContext(predicate, context);
  assert.equal(context.usesSpaceGalaxyJourney('space', 'space.glb'), true);
  for (const theme of ['gaia', 'frost', 'technology']) {
    assert.equal(context.usesSpaceGalaxyJourney(theme, 'space.glb'), false);
  }
  assert.equal(context.usesSpaceGalaxyJourney('space', 'custom.glb'), false);
  const mutant = predicate.replace("themeId === 'space' && ", '');
  assert.notEqual(mutant, predicate);
  vm.runInNewContext(mutant, context);
  assert.throws(() => assert.equal(context.usesSpaceGalaxyJourney('frost', 'space.glb'), false));
  const bytes = fs.readFileSync(path.join(__dirname, '..', 'public', 'models', 'space.glb'));
  const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
  assert.equal(gltf.animations?.length || 0, 0, 'Do not mistake layer names for embedded animation clips');
  const speeds = source.match(/const rotationSpeeds = \{[\s\S]*?\n\};/)[0];
  vm.runInNewContext(speeds + '\nthis.speeds = rotationSpeeds;', context);
  assert.equal(Object.keys(context.speeds).length, 7);
  for (const [name, speed] of Object.entries(context.speeds)) {
    const node = gltf.nodes.find(node => node.name === name);
    assert.ok(node && node.children.length > 400 && node.rotation.length === 4);
    assert.ok(speed > 0 && speed < 0.1);
  }
  const vortex = gltf.nodes.filter(node => /^VortexStar_/.test(node.name));
  assert.equal(vortex.length, 1900);
  assert.ok(Math.min(...vortex.map(node => node.translation[1])) < -30);
  assert.equal(gltf.materials.length, 7);
  assert.ok(gltf.materials.every(material => material.emissiveFactor.some(value => value > 0)));
  const assets = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'theme-model-assets.js'), 'utf8');
  const helper = assets.slice(assets.indexOf('export function applyThemeTexture'),
    assets.indexOf('export function applyThemeMatcap')).replace('export ', '');
  let clones = 0, disposed = 0;
  const original = {
    emissive: { r: 0.2, g: 0.5, b: 1 }, color: { r: 0.3, g: 0.7, b: 1 },
    clone() { clones++; return { emissive: { ...this.emissive }, color: { ...this.color } }; },
    dispose() { disposed++; },
  };
  const meshes = Array.from({ length: 400 }, () => ({ isMesh: true, material: original,
    geometry: { getAttribute: name => name === 'uv' ? {} : null } }));
  const model = { getObjectByName() { return {}; }, traverse(fn) { meshes.forEach(fn); } };
  const textureContext = { THREE: { SRGBColorSpace: 'srgb' },
    applyThemeMatcap() { throw new Error('Galaxy must not lose emissive materials'); } };
  vm.runInNewContext(helper, textureContext);
  const texture = {};
  assert.equal(textureContext.applyThemeTexture(model, texture, 'galaxy-nebula.png'), 400);
  assert.equal(clones, 1, 'Shared stellar materials must not become thousands of clones');
  assert.equal(disposed, 1);
  for (const mesh of meshes) {
    assert.equal(mesh.material.map, texture);
    assert.equal(mesh.material.emissiveMap, texture);
    assert.deepEqual(mesh.material.emissive, original.emissive);
    assert.deepEqual(mesh.material.color, original.color);
  }
  const scene = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'scene.js'), 'utf8');
  assert.ok(scene.includes('usesSpaceGalaxyJourney(instanceThemeId, mainModel)'));
  assert.ok(scene.includes('galaxyJourney.follow(camera, scroll01)'));
  assert.ok(scene.includes('this.animationClips = gltf.animations'));
  assert.ok(source.includes('this.reducedMotion ? 0 : time'));
  assert.ok(source.includes('mobile ? 180 : 480'));
  assert.ok(source.includes('new THREE.InstancedMesh'));
  assert.ok(source.includes('!clips.length'), 'Clips that target individual stars must not lose their targets to instancing');
}

function testNatureJourney() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'nature-root-journey.js'), 'utf8');
  const predicate = source.match(/const isCanopyBranch = .*;/)[0];
  const branchContext = {};
  vm.runInNewContext(predicate + '\nthis.matches = isCanopyBranch;', branchContext);
  assert.equal(branchContext.matches('Primary_Upper_Branch_01'), true);
  assert.equal(branchContext.matches('Natural_Branch_001'), true);
  assert.equal(branchContext.matches('Natural_Branch_Trace_001'), true);
  assert.equal(branchContext.matches('Deep_Primary_Root_01'), false);
  const glb = fs.readFileSync(path.join(__dirname, '..', 'public', 'models', 'tree.glb'));
  const model = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
  assert.ok(model.nodes.filter(node => branchContext.matches(node.name)).length >= 600,
    'The installed replacement model must expose its actual canopy to the journey');
  const pure = source.slice(source.indexOf('export function usesNatureRootJourney'),
    source.indexOf('// Follow')).replaceAll('export ', '');
  const context = {};
  vm.runInNewContext(pure, context);
  assert.equal(context.usesNatureRootJourney('gaia', 'tree.glb'), true);
  for (const theme of ['frost', 'space', 'technology']) {
    assert.equal(context.usesNatureRootJourney(theme, 'tree.glb'), false);
  }
  assert.equal(context.usesNatureRootJourney('gaia', 'fox.glb'), false);
  assert.equal(context.natureParticleOpacity(0), 0);
  assert.equal(context.natureParticleOpacity(1), 0);
  assert.ok(context.natureParticleOpacity(0.04) < context.natureParticleOpacity(0.1));
  assert.ok(context.natureParticleOpacity(0.96) < context.natureParticleOpacity(0.8));
  assert.equal(context.natureParticleOpacity(0.5), 1);
  const particleCount = 384, pathCount = 892, visitedPaths = new Set();
  for (let cycle = 0; cycle < Math.ceil(pathCount / particleCount); cycle++) {
    for (let particle = 0; particle < particleCount; particle++) {
      visitedPaths.add(context.naturePathIndex(particle, cycle, particleCount, pathCount));
    }
  }
  assert.equal(visitedPaths.size, pathCount, 'Repeated particle cycles must cover every canopy tip');
  const descending = [{ y: 5 }, { y: 7 }, { y: 3 }, { y: 4 }];
  assert.equal(context.descendNaturePoints(descending), descending);
  assert.deepEqual(descending.map(point => point.y), [5, 5, 3, 3],
    'A particle path must never climb while it flows from the canopy');
  const mutant = pure.replace("themeId === 'gaia' &&", '');
  assert.notEqual(mutant, pure);
  vm.runInNewContext(mutant, context);
  assert.throws(() => assert.equal(context.usesNatureRootJourney('frost', 'tree.glb'), false),
    'Planted cross-theme leak must fail');
  const scene = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'scene.js'), 'utf8');
  assert.ok(scene.includes('usesNatureRootJourney(instanceThemeId, mainModel)'));
  assert.ok(scene.includes("spineModel !== 'none' && !natureRootMode"));
  assert.ok(scene.includes('if (fox && !natureJourney && !galaxyJourney) fox.update(time)'));
  assert.ok(scene.includes('natureJourney.follow(camera, scroll01)'));
  assert.match(source, /return tips\.map\(\(branch, i\) => \{/);
  assert.match(source, /descendNaturePoints\(curve\.getSpacedPoints\(255\)\)/);
  assert.match(source, /this\.model\.rotation\.y = this\.baseRotationY \+ t \* 0\.28/);
  assert.ok(source.includes('this.reducedMotion ? 0 : time'));
  assert.ok(source.includes('mobile ? 160 : 384'));
  assert.ok(source.includes('this.points.geometry.dispose()'));
  const effects = scene.match(/function setThemeEffects\(theme\) \{[\s\S]*?\n\}/)[0];
  const colors = [];
  const glow = { children: [{ material: { uniforms: {
    uColor: { value: { setRGB: (...rgb) => colors.push(rgb) } }, uIntensity: { value: 0 },
  } } }] };
  const globals = {
    instanceThemeId: 'gaia', galaxyJourney: null, modelGlow: glow, modelVapor: {}, ensureModelEffects() {},
    renderer: { setClearColor() {} }, scene: {}, bloom: {}, isMobile: false,
    THREE: { FogExp2: function () {} },
  };
  vm.runInNewContext(effects + "\nsetThemeEffects('dark');setThemeEffects('light');", globals);
  assert.equal(colors.length, 2);
  assert.ok(colors.every(([red, green, blue]) => green > red && green > blue),
    'The actual light and dark Nature effects must both use green');
  assert.match(scene, /^let instanceThemeId = 'frost';/m,
    'Theme effects must share the initialized instance theme outside init()');
}

async function testThemePreviewLoading() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'theme-model-preview.js'), 'utf8');
  const helper = source.match(/  async function loadAsset\([\s\S]*?\n  \}/)?.[0];
  assert.ok(helper, 'Exercise the shipped asset error wrapper');
  const context = {};
  vm.runInNewContext(helper, context);
  const model = { scene: true };
  assert.equal(await context.loadAsset({ loadAsync: async () => model }, '/models/fox.glb', 'main model'), model);
  await assert.rejects(context.loadAsset({
    loadAsync: async () => { throw { type: 'error' }; },
  }, '/images/missing.png', 'texture'), /Could not load texture \(\/images\/missing.png\): error/);
  await assert.rejects(context.loadAsset({
    loadAsync: async () => { throw new Error('404'); },
  }, '/models/missing.glb', 'spine model'), /Could not load spine model.*404/);
}

function memoryRepository(seed = {}) {
  const values = new Map(Object.entries(seed).map(([key, value]) => [`system/${key}`, value]));
  return {
    values,
    async ensureSchema() {},
    async get(scope, key) { return values.get(`${scope}/${key}`) || null; },
    async set(scope, key, value) {
      values.set(`${scope}/${key}`, structuredClone(value));
      return values.get(`${scope}/${key}`);
    },
    async setIfAbsent(scope, key, value) {
      const compound = `${scope}/${key}`;
      if (!values.has(compound)) values.set(compound, structuredClone(value));
      return values.get(compound);
    },
  };
}

function fakeRouterExpress() {
  const routes = new Map();
  return {
    routes,
    express: {
      raw() { return (_req, _res, next) => next(); },
      Router() {
        return {
          use(route, handler) { routes.set(`USE ${route}`, handler); },
          get(route, ...handlers) { routes.set(`GET ${route}`, handlers); },
          put(route, ...handlers) { routes.set(`PUT ${route}`, handlers); },
          post(route, ...handlers) { routes.set(`POST ${route}`, handlers); },
          delete(route, ...handlers) { routes.set(`DELETE ${route}`, handlers); },
        };
      },
    },
  };
}

function atomicMemoryRepository() {
  const values = new Map();
  return {
    async ensureSchema() {},
    async get(scope, key) { return values.get(`${scope}/${key}`) ?? null; },
    async set(scope, key, value) {
      values.set(`${scope}/${key}`, structuredClone(value));
      return structuredClone(value);
    },
    async setIfAbsent(scope, key, value) {
      const compound = `${scope}/${key}`;
      if (!values.has(compound)) values.set(compound, structuredClone(value));
      return structuredClone(values.get(compound));
    },
    async setMany(entries) {
      const result = entries.map(entry => ({
        ...entry,
        value: structuredClone(entry.value),
      }));
      for (const entry of result) values.set(`${entry.scope}/${entry.key}`, entry.value);
      return result;
    },
    async setManyIfAbsent(entries) {
      const result = [];
      for (const entry of entries) {
        const compound = `${entry.scope}/${entry.key}`;
        if (!values.has(compound)) values.set(compound, structuredClone(entry.value));
        result.push({ ...entry, value: structuredClone(values.get(compound)) });
      }
      return result;
    },
    values,
  };
}

async function invokeRoute(handlers, req) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(name, value) { this.headers[name] = value; },
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; resolve(this); return this; },
    };
    let index = 0;
    function next(error) {
      if (error) return reject(error);
      const handler = handlers[index++];
      if (!handler) return resolve(res);
      try {
        const result = handler(req, res, next);
        if (result && typeof result.then === 'function') result.catch(reject);
      } catch (error) {
        reject(error);
      }
    }
    next();
  });
}

async function testMusicHttp() {
  const express = require('express');
  const { createMusicAdmission } = require('../lib/instanceMusic');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'instance-music-http-'));
  const audioDir = path.join(root, 'audio');
  fs.mkdirSync(audioDir);
  fs.writeFileSync(path.join(audioDir, 'track.mp3'), 'fixture');
  let music = normalizeMusic({ mode: 'specific', defaultTrackId: 'track.mp3' });
  const app = express();
  app.use(express.json());
  app.use(createMusicAdmission(() => music), express.static(root, { maxAge: '7d', immutable: true }));
  app.use('/api/instance', createInstancePresentationRouter({
    repository: {
      async get() { return structuredClone(music); },
      async set(_scope, _key, value) { music = structuredClone(value); },
    },
    requireAuth(req, res, next) {
      if (req.headers['x-fixture-auth'] !== 'yes') return res.status(401).json({ error: 'Sign in required' });
      next();
    },
    verifyCsrf(req, res, next) {
      if (req.headers['x-csrf-token'] !== 'fixture') return res.status(403).json({ error: 'CSRF token required' });
      next();
    },
    audioDir, uploadsDir: root, publicDir: root,
  }));
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const initial = await fetch(`${base}/audio/track.mp3`);
    assert.equal(initial.status, 200);
    assert.equal(await initial.text(), 'fixture');
    assert.equal(initial.headers.get('cache-control'), 'no-store');
    const alias = '/other%2F..%2Faudio%2Ftrack.mp3';
    assert.equal((await fetch(base + alias)).status, 200,
      'The normalized alias must reach the same real audio file before removal');
    const url = `${base}/api/instance/admin/music/tracks/platform%3Atrack.mp3`;
    assert.equal((await fetch(url, { method: 'DELETE' })).status, 401);
    assert.equal((await fetch(url, { method: 'DELETE', headers: { 'x-fixture-auth': 'yes' } })).status, 403);
    assert.equal((await fetch(url, {
      method: 'DELETE', headers: { 'x-fixture-auth': 'yes', 'x-csrf-token': 'fixture' },
    })).status, 200);
    assert.equal(music.mode, 'off');
    assert.deepEqual((await (await fetch(`${base}/api/instance/music/tracks`)).json()).tracks, []);
    assert.equal((await fetch(`${base}/audio/track.mp3`)).status, 404);
    assert.equal((await fetch(base + alias)).status, 404);
    assert.equal((await fetch(`${base}/audio/%74rack.mp3`, { method: 'HEAD' })).status, 404);
    assert.equal(fs.existsSync(path.join(audioDir, 'track.mp3')), true);
    assert.equal((await fetch(url, { method: 'POST', headers: { 'x-fixture-auth': 'yes' } })).status, 403);
    assert.equal((await fetch(url, {
      method: 'POST', headers: { 'x-fixture-auth': 'yes', 'x-csrf-token': 'fixture' },
    })).status, 200);
    assert.equal((await fetch(`${base}/audio/track.mp3`)).status, 200);
    assert.equal(music.mode, 'off');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function testMusicPlayerRefresh() {
  const audioEl = {
    addEventListener() {}, load() {}, pause() {},
    async play() {},
    removeAttribute(name) { delete this[name]; },
  };
  const context = { window: {}, document: {}, console };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'ui', 'audio.js'), 'utf8'), context);
  const player = context.window.SNFXAudio.init({ audioEl });
  player.setSongs(['one.mp3', 'two.mp3']);
  player.setSong('one.mp3');
  player.setSongs(['two.mp3']);
  assert.equal(player.getCurrentSong(), '');
  assert.equal(player.audioEl.src, undefined, 'Removing the playing track must unload its audio source');
  assert.equal(player.getSongs().length, 1);
  player.setSong('two.mp3');
  player.setSongs([]);
  assert.equal(player.getSongs().length, 0);
  assert.equal(player.getCurrentSong(), '');
  assert.throws(() => player.setSongs({ error: 'Unavailable' }), /Music catalogue/);
}

async function testFrostAccentOverride() {
  const events = new Map();
  const properties = new Map();
  const brand = {};
  const login = {};
  const assistantLabel = {};
  const assistantHint = { dataset: { assistantTemplate: 'Loading {assistant}...' } };
  const assistantInput = {
    attributes: { 'data-assistant-placeholder': 'Ask {assistant}...' },
    getAttribute(name) { return this.attributes[name]; },
    setAttribute(name, value) { this.attributes[name] = value; },
  };
  const root = {
    dataset: {},
    style: {
      setProperty(key, value) { properties.set(key, value); },
    },
  };
  const document = {
    documentElement: root,
    body: { dataset: {} },
    title: 'SNFX',
    head: { appendChild() {} },
    querySelectorAll(selector) {
      if (selector === '.snfx-nav-brand-text, [data-instance-name]') return [brand, login];
      if (selector === '[data-assistant-name]') return [assistantLabel];
      if (selector === '[data-assistant-template]') return [assistantHint];
      if (selector === '[data-assistant-placeholder]') return [assistantInput];
      return [];
    },
    getElementById() { return null; },
    querySelector() { return null; },
    createElement() { return { isConnected: false }; },
  };
  const window = {
    FrostPersona: require('../public/js/frost/persona'),
    addEventListener(name, callback) { events.set(name, callback); },
    matchMedia() { return { matches: true }; },
    SNFXTheme: { resolvePreference(_saved, fallback) { return fallback; } },
  };
  const context = {
    document,
    window,
    localStorage: { getItem() { return null; } },
    fetch: async () => ({ ok: false }),
    Node: { TEXT_NODE: 3 },
    console,
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'instance-presentation.js'), 'utf8'),
    context,
  );
  await window.SNFXInstancePresentationReady;
  events.get('snfx:instance-presentation')({
    detail: {
      identity: DEFAULT_INSTANCE_SETTINGS.identity,
      design: { themeId: 'frost', colorMode: 'dark' },
      theme: require('../lib/instanceThemes').getTheme('frost'),
      accentColor: '#123abc',
    },
  });
  assert.equal(properties.get('--accent'), '#123abc');
  assert.equal(properties.get('--site-font-scale'), '1');
  events.get('snfx:instance-presentation')({
    detail: {
      identity: DEFAULT_INSTANCE_SETTINGS.identity,
      design: { themeId: 'frost', colorMode: 'dark', fontSizePercent: 101 },
      theme: require('../lib/instanceThemes').getTheme('frost'),
      accentColor: '#123abc',
    },
  });
  assert.equal(properties.get('--site-font-scale'), '1.01', 'Apply the saved percentage, not a local browser preference');
  events.get('snfx:instance-presentation')({
    detail: {
      identity: DEFAULT_INSTANCE_SETTINGS.identity,
      design: { themeId: 'frost', colorMode: 'dark' },
      theme: require('../lib/instanceThemes').getTheme('frost'),
      accentColor: '#123abc',
    },
  });
  assert.equal(properties.get('--instance-theme-accent'), '#123abc');
  assert.equal(brand.textContent, 'Athena');
  assert.equal(login.textContent, 'Athena', 'Login branding does not depend on an Admin sidebar');
  assert.equal(document.title, 'SNFX', 'Public SEO is instance content, not a product-name replacement target');
  for (const page of ['admin', 'apps/tubeqr']) {
    const template = fs.readFileSync(path.join(__dirname, '..', 'public', page, 'index.html'), 'utf8');
    assert.match(template, /data-instance-name/);
    const title = template.match(/<body data-instance-title="([^"]+)"/)?.[1];
    assert.ok(title, 'Standalone product page must declare its title template');
    document.body.dataset.instanceTitle = title;
    for (const systemName of ['SNFX', 'My <site> $&', 'New local name']) {
      events.get('snfx:instance-identity')({ detail: { ...DEFAULT_INSTANCE_SETTINGS.identity, systemName } });
      assert.equal(document.title, title.replace('{name}', () => systemName));
      assert.equal(brand.textContent, systemName);
      assert.equal(login.textContent, systemName, 'Saved names must be rendered literally after repeated edits');
    }
  }
  const tubeqr = fs.readFileSync(path.join(__dirname, '..', 'public', 'apps', 'tubeqr', 'index.html'), 'utf8');
  assert.match(tubeqr, /data-instance-identity-only="true"/);
  document.body.dataset.instanceIdentityOnly = 'true';
  const beforeColors = new Map(properties);
  const beforeTheme = { ...root.dataset };
  events.get('snfx:instance-presentation')({
    detail: {
      identity: { ...DEFAULT_INSTANCE_SETTINGS.identity, systemName: 'My TubeQR instance' },
      design: { themeId: 'space', colorMode: 'light' },
      theme: require('../lib/instanceThemes').getTheme('space'),
      accentColor: '#ffffff',
    },
  });
  events.get('snfx-theme-change')({ detail: 'light' });
  assert.equal(document.title, 'TinyTubeQR — My TubeQR instance');
  assert.equal(brand.textContent, 'My TubeQR instance');
  assert.deepEqual(properties, beforeColors, 'Adding instance branding must not replace TubeQR colors');
  assert.deepEqual(root.dataset, beforeTheme, 'TubeQR keeps its existing theme controller');
  delete document.body.dataset.instanceIdentityOnly;
  delete document.body.dataset.instanceTitle;
  events.get('snfx:instance-presentation')({
    detail: {
      identity: DEFAULT_INSTANCE_SETTINGS.identity,
      design: { themeId: 'space', colorMode: 'dark' },
      theme: require('../lib/instanceThemes').getTheme('space'),
      accentColor: '#123abc',
    },
  });
  assert.equal(properties.get('--accent'), '#123abc', 'a saved Space accent is applied to Space');
  events.get('snfx:instance-presentation')({
    detail: {
      identity: DEFAULT_INSTANCE_SETTINGS.identity,
      design: { themeId: 'space', colorMode: 'dark' },
      theme: require('../lib/instanceThemes').getTheme('space'),
      accentColor: null,
    },
  });
  assert.equal(properties.get('--accent'), '#8abfff', 'without customization the galaxy preset is used');
  events.get('snfx-theme-change')({ detail: 'light' });
  assert.equal(root.dataset.theme, 'light');
  assert.equal(properties.get('--text'), require('../lib/instanceThemes').getTheme('space').colors.light.text);
  events.get('snfx-theme-change')({ detail: 'dark' });
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(properties.get('--text'), require('../lib/instanceThemes').getTheme('space').colors.dark.text);
  document.body.dataset.frostStandalone = 'true';
  for (const assistantName of ['Nova <img src=x onerror=alert(1)> $&', 'Frost']) {
    events.get('snfx:instance-identity')({
      detail: { ...DEFAULT_INSTANCE_SETTINGS.identity, systemName: 'SNFX', assistantName },
    });
    assert.equal(assistantLabel.textContent, assistantName);
    assert.equal(assistantHint.textContent, `Loading ${assistantName}...`);
    assert.equal(assistantInput.attributes.placeholder, `Ask ${assistantName}...`);
    assert.equal(document.title, `${assistantName} — SNFX — ${DEFAULT_INSTANCE_SETTINGS.identity.subtitle}`);
    assert.equal(window.FrostPersona.assistantName(), assistantName);
  }
  window.FrostPersona.configure(DEFAULT_INSTANCE_SETTINGS.identity);
}

function testAssistantLabels() {
  const persona = require('../public/js/frost/persona');
  const { publicCatalog } = require('../lib/widgetCatalog');
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'identity.js'), 'utf8');
  const assistantText = new Function('globalThis', source.replace(/^export /gm, '')
    + '\nreturn assistantText;')({ FrostPersona: persona });
  const initialCatalog = publicCatalog();
  const widgetSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'frost', 'widgetContext.js'), 'utf8');
  const widgetCommands = new Function('globalThis', widgetSource.replace(/^export /gm, '')
    + '\nreturn { parseWidgetCommand, contextualWidgetIds, sitePresentationIntent, activityPresentationIntent };')({ FrostPersona: persona });
  for (const assistantName of ['Nova <name> $&', 'Frost']) {
    persona.configure({ ...DEFAULT_INSTANCE_SETTINGS.identity, systemName: 'SNFX', assistantName });
    assert.equal(assistantText('Ask Frost. Frost is ready.'), `Ask ${assistantName}. ${assistantName} is ready.`);
    assert.equal(persona.systemName(), 'SNFX');
    const catalog = publicCatalog(undefined, persona.displayText);
    assert.equal(catalog.find(item => item.id === 'frost-awareness').title, `${assistantName} Awareness`);
    assert.equal(catalog.find(item => item.id === 'calls').description,
      `Reviewed outbound telephone calls, live transcripts and confirmed outcomes through ${assistantName}.`);
    assert.deepEqual(catalog.map(item => item.id), initialCatalog.map(item => item.id),
      'Display renaming must not change widget IDs or saved layout bindings');
    assert.equal(publicCatalog().find(item => item.id === 'frost-awareness').title, 'Frost Awareness',
      'The standalone native catalog remains canonical without any app/persona dependency');
    assert.deepEqual(widgetCommands.parseWidgetCommand(`Open ${assistantName} Awareness widget`),
      { action: 'open', ids: ['frost-awareness'] });
    assert.ok(widgetCommands.contextualWidgetIds(`Show ${assistantName} activity`).includes('activity'));
    assert.equal(widgetCommands.activityPresentationIntent(`Show ${assistantName} activity`), true);
    assert.match(persona.written(), new RegExp('^I am ' + assistantName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  persona.configure({ ...DEFAULT_INSTANCE_SETTINGS.identity, systemName: 'My $& System' });
  assert.equal(widgetCommands.sitePresentationIntent('Show My $& System status'), true);
  assert.ok(widgetCommands.contextualWidgetIds('Show Athena status').includes('pulse'));
  assert.equal(widgetCommands.parseWidgetCommand('Do not open Frost Awareness widget'), null);
  const { fixtureDom } = require('./helpers/native-widget-dom.cjs');
  const dom = fixtureDom();
  const { createCallsWidget } = dom.load('callsWidget.js', ['createCallsWidget']);
  persona.configure({ ...DEFAULT_INSTANCE_SETTINGS.identity, assistantName: 'Nova <name> $&' });
  const calls = createCallsWidget({ document: dom.document, window: dom.globals.window });
  assert.ok(calls.element.textContent.includes('Ask Nova <name> $& to make a call'),
    'An actual widget must use the current identity even when its module loaded before configuration');
  calls.stop();
  persona.configure(DEFAULT_INSTANCE_SETTINGS.identity);
}

(async () => {
  testAssistantLabels();
  const fresh = memoryRepository();
  const freshSettings = await initializeInstanceSettings(fresh, { legacyInstance: false });
  assert.deepEqual(freshSettings.identity, DEFAULT_INSTANCE_SETTINGS.identity);
  assert.equal(freshSettings.identity.systemName, 'Athena');
  assert.equal(freshSettings.identity.assistantName, 'Frost');
  assert.equal(freshSettings.identity.userDisplayName, 'Operator');

  const upgraded = buildLegacyInstanceSettings({
    siteName: 'Existing instance',
    siteTagline: 'Existing tagline',
    assistantName: 'Frost',
    userDisplayName: 'Previous display',
    theme: 'light',
    mainModel: 'fox.glb',
    defaults: { music: 'specific', defaultMusicSong: 'track.mp3', musicLoggedIn: true },
  });
  assert.deepEqual(upgraded.identity, {
    systemName: 'Existing instance',
    subtitle: 'Existing tagline',
    assistantName: 'Frost',
    userDisplayName: 'Previous display',
    greetings: ['Hello, {name}.'],
    iconUrl: '/images/favicon.svg',
  });
  assert.equal(upgraded.design.colorMode, 'light');
  assert.equal(upgraded.music.mode, 'specific');
  assert.equal(upgraded.music.defaultTrackId, 'track.mp3');
  assert.equal(upgraded.music.playWhenLoggedIn, true);
  const mapped = applyPresentationToLegacySettings({
    unknown: { retained: true },
    defaults: { keep: true },
  }, 'music', {
    ...DEFAULT_INSTANCE_SETTINGS.music,
    mode: 'specific',
    defaultTrackId: 'instance:abc.mp3',
    playWhenLoggedIn: true,
  });
  assert.deepEqual(mapped.unknown, { retained: true });
  assert.deepEqual(mapped.defaults, {
    keep: true,
    music: 'specific',
    defaultMusicSong: 'instance-abc.mp3',
    musicLoggedIn: true,
  });

  const existing = memoryRepository({
    identity: { ...DEFAULT_INSTANCE_SETTINGS.identity, systemName: 'Saved value' },
  });
  const preserved = await initializeInstanceSettings(existing, {
    legacyInstance: true,
    legacySettings: { siteName: 'Should not replace PG' },
  });
  assert.deepEqual(preserved.identity, { ...DEFAULT_INSTANCE_SETTINGS.identity, systemName: 'Saved value' });
  assert.equal(existing.values.has('system/design'), true);
  assert.equal(existing.values.has('system/music'), true);

  assert.throws(() => normalizeIdentity({ systemName: 'x'.repeat(49) }), SettingsValidationError);
  assert.throws(() => normalizeIdentity({ iconUrl: 'https://example.invalid/icon.png' }), SettingsValidationError);
  assert.throws(() => normalizeIdentity({ userDisplayName: '  ' }), /required/);
  assert.throws(() => normalizeIdentity({ userDisplayName: null }), /required/);
  for (const greetings of [[], null, ['Hello.'], ['Hello, {name}.'.repeat(30)], Array(21).fill('Hi {name}')]) {
    assert.throws(() => normalizeIdentity({ greetings }), SettingsValidationError);
  }
  const greetingIdentity = normalizeIdentity({ userDisplayName: 'Example User',
    greetings: ['Hello, {name}.', 'Welcome back, {name}.'] });
  const persona = require('../public/js/frost/persona');
  persona.configure(greetingIdentity);
  assert.equal(persona.greeting(0), 'Hello, Example User.');
  assert.equal(persona.greeting(1), 'Welcome back, Example User.');
  assert.equal(persona.greeting(2), 'Hello, Example User.');
  persona.configure({ ...greetingIdentity, userDisplayName: '$& <name>' });
  assert.equal(persona.greeting(0), 'Hello, $& <name>.', 'Name replacement is literal, not template/HTML evaluation');
  const upgradeRepository = memoryRepository({ identity: {
    systemName: 'Keep name', subtitle: '', assistantName: 'Keep assistant', userDisplayName: '', iconUrl: '/images/favicon.svg',
  } });
  const upgradedGreetings = await initializeInstanceSettings(upgradeRepository);
  assert.equal(upgradedGreetings.identity.userDisplayName, 'Operator');
  assert.deepEqual(upgradedGreetings.identity.greetings, ['Hello, {name}.']);
  assert.deepEqual(await upgradeRepository.get('system', 'identity'), upgradedGreetings.identity);
  await upgradeRepository.set('system', 'identity', greetingIdentity);
  assert.deepEqual((await initializeInstanceSettings(upgradeRepository)).identity, greetingIdentity);
  assert.throws(() => normalizeDesign({ themeId: 'unknown' }), SettingsValidationError);
  for (const fontSizePercent of [74, 151, 100.5, '101', null]) {
    assert.throws(() => normalizeDesign({ fontSizePercent }), SettingsValidationError);
  }
  for (const fontSizePercent of [75, 101, 150]) {
    assert.equal(normalizeDesign({ fontSizePercent }).fontSizePercent, fontSizePercent);
  }
  assert.equal(normalizeDesign({ themeId: 'frost' }, { themeId: 'frost', colorMode: 'dark' }).fontSizePercent, 100);
  const enlarged = switchDesign({}, DEFAULT_INSTANCE_SETTINGS.design, { fontSizePercent: 125 });
  const otherTheme = switchDesign(enlarged.settings, enlarged.design, { themeId: 'geocities' });
  assert.equal(otherTheme.design.fontSizePercent, 125, 'Text size is site-wide, not a theme preset');
  assert.equal(switchDesign(otherTheme.settings, otherTheme.design, { themeId: 'frost' }).design.fontSizePercent, 125);
  assert.throws(() => normalizeDesign({ modelOverride: '../fox.glb' }), SettingsValidationError);
  assert.throws(() => normalizeMusic({ mode: 'loop' }), SettingsValidationError);
  for (const removedPlatformTracks of [['../track.mp3'], ['folder\\track.mp3'], ['track.wav'], 'track.mp3']) {
    assert.throws(() => normalizeMusic({ removedPlatformTracks }), SettingsValidationError);
  }
  const { listMusicTracks, songFilename, isRemovedMusicPath } = require('../lib/instanceMusic');
  const retainedTracks = listMusicTracks(path.join(__dirname, '..', 'public', 'audio'), '', DEFAULT_INSTANCE_SETTINGS.music);
  assert.deepEqual(retainedTracks.map(track => track.title).sort(), [
    'Background', 'Background Human', 'Background Massive', 'Background Shadows',
  ]);
  await testMusicHttp();
  await testBuiltInAssetAliases();
  testMusicPlayerRefresh();
  await testFrostAccentOverride();
  await testThemeAdmin();
  testThemeAssets();
  testThemeMatcap();
  testTreeTexture();
  testGalaxyJourney();
  testNatureJourney();
  await testThemePreviewLoading();
  testTreeOrientationAndSpineVisibility();
  const { getTheme } = require('../lib/instanceThemes');
  const space = getTheme('space');
  assert.equal(space.colors.dark.bg, '#050713');
  assert.equal(space.colors.dark.accent, '#8abfff');
  assert.equal(space.colors.dark.accent2, '#b79cff');
  assert.ok(space.effects.includes('holographic-panels'));
  assert.ok(space.effects.includes('projection-rings'));
  assert.ok(space.effects.includes('data-light-trails'));
  const lightTheme = space.colors.light;
  function luminance(hex) {
    const rgb = hex.match(/[\da-f]{2}/gi).map(value => parseInt(value, 16) / 255);
    const linear = rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  }
  function contrast(foreground, background) {
    const a = luminance(foreground);
    const b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }
  assert.ok(contrast(lightTheme.text, lightTheme.bg) >= 4.5);
  assert.ok(contrast(lightTheme.muted, lightTheme.bg) >= 4.5);
  const themeCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'ui', 'styles', 'instance-themes.css'), 'utf8');
  assert.match(themeCss, /data-instance-theme="space".*?linear-gradient/s);
  assert.match(themeCss, /data-instance-theme="space".*?frost-avatar::after/s);
  assert.doesNotMatch(
    themeCss.slice(themeCss.indexOf('data-instance-theme="space"]'), themeCss.indexOf('data-instance-theme="gaia"]')),
    /\banimation(?:-name)?\s*:/i,
  );
  assert.doesNotMatch(themeCss, /data-instance-theme="frost"/);

  const fallback = resolveTheme('space', '/public', file => /[\\/]models[\\/]fox\.glb$/.test(file));
  assert.equal(fallback.resolvedAssets.modelPath, '/models/fox.glb');
  assert.equal(fallback.resolvedAssets.modelAvailable, false);
  const nature = resolveTheme('gaia', '/public', () => false);
  assert.equal(nature.resolvedAssets.modelPath, null);

  const repository = atomicMemoryRepository();
  const crypto = {
    encrypt(value) { return `enc:${Buffer.from(value).toString('hex')}`; },
    decrypt() { return ''; },
    isEncrypted(value) { return typeof value === 'string' && value.startsWith('enc:'); },
  };
  const { createInstanceSettingsPersistence } = require('../lib/instanceSettingsPersistence');
  const persistence = createInstanceSettingsPersistence({ repository, crypto });
  await persistence.initialize({ legacyPresent: false });
  await repository.set('system', 'identity', DEFAULT_INSTANCE_SETTINGS.identity);
  await repository.set('system', 'design', DEFAULT_INSTANCE_SETTINGS.design);
  await repository.set('system', 'music', DEFAULT_INSTANCE_SETTINGS.music);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'instance-presentation-routes-'));
  const uploadsDir = path.join(tempDir, 'uploads');
  const audioDir = path.join(tempDir, 'audio');
  fs.mkdirSync(audioDir);
  fs.writeFileSync(path.join(audioDir, 'welcome.mp3'), Buffer.from([0x49, 0x44, 0x33]));
  const fake = fakeRouterExpress();
  const router = createInstancePresentationRouter({
    express: fake.express,
    repository,
    requireAuth(_req, _res, next) { next(); },
    verifyCsrf(_req, _res, next) { next(); },
    uploadsDir,
    publicDir: path.join(__dirname, '..', 'public'),
    audioDir,
    uploadMountCheck: () => ({ ok: true }),
    saveValue: async (key, value, username, preparedSettings) => {
      const settings = preparedSettings || applyPresentationToLegacySettings(persistence.read(), key, value);
      await persistence.write(settings, username, [{ scope: 'system', key, value }]);
    },
    onUpdate() {},
  });
  try {
    assert.equal(typeof fake.routes.get('USE /voice'), 'function', 'wake routes stay mounted with presentation routes');
    const identity = await invokeRoute(fake.routes.get('PUT /admin/identity'), {
      body: { ...DEFAULT_INSTANCE_SETTINGS.identity, systemName: 'Renamed Instance' },
      session: { username: 'admin' },
    });
    assert.equal(identity.statusCode, 200);
    assert.equal((await repository.get('system', 'identity')).systemName, 'Renamed Instance');
    assert.equal(persistence.read().siteName, 'Renamed Instance');
    const customGreetings = { userDisplayName: 'Example User', greetings: ['Hello, {name}.', 'Welcome back, {name}.'] };
    const savedGreetings = await invokeRoute(fake.routes.get('PUT /admin/identity'), {
      body: customGreetings, session: { username: 'admin' },
    });
    assert.equal(savedGreetings.statusCode, 200);
    assert.deepEqual(savedGreetings.body.identity.greetings, customGreetings.greetings);
    assert.equal(savedGreetings.body.identity.userDisplayName, customGreetings.userDisplayName);
    const reloadedIdentity = await invokeRoute(fake.routes.get('GET /admin/config'), {});
    assert.deepEqual(reloadedIdentity.body.identity.greetings, customGreetings.greetings);
    assert.deepEqual(persistence.read().greetings, customGreetings.greetings);
    const beforeRejection = await repository.get('system', 'identity');
    for (const body of [{ userDisplayName: '' }, { greetings: ['No placeholder'] }, { greetings: [] }]) {
      const invalidGreetings = await invokeRoute(fake.routes.get('PUT /admin/identity'), {
        body, session: { username: 'admin' },
      });
      assert.equal(invalidGreetings.statusCode, 400);
      assert.deepEqual(await repository.get('system', 'identity'), beforeRejection);
    }

    const design = await invokeRoute(fake.routes.get('PUT /admin/design'), {
      body: { ...DEFAULT_INSTANCE_SETTINGS.design, themeId: 'space', colorMode: 'light' },
      session: { username: 'admin' },
    });
    assert.equal(design.statusCode, 200);
    assert.equal((await repository.get('system', 'design')).themeId, 'space');
    assert.equal(persistence.read().theme, 'light');
    const sized = await invokeRoute(fake.routes.get('PUT /admin/design'), {
      body: { fontSizePercent: 101 }, session: { username: 'admin' },
    });
    assert.equal(sized.statusCode, 200);
    assert.equal((await repository.get('system', 'design')).fontSizePercent, 101);
    const sizedPublic = await invokeRoute(fake.routes.get('GET /presentation'), {});
    assert.equal(sizedPublic.body.design.fontSizePercent, 101);
    const invalidSize = await invokeRoute(fake.routes.get('PUT /admin/design'), {
      body: { fontSizePercent: 151 }, session: { username: 'admin' },
    });
    assert.equal(invalidSize.statusCode, 400);
    assert.equal((await repository.get('system', 'design')).fontSizePercent, 101);

    const music = await invokeRoute(fake.routes.get('PUT /admin/music'), {
      body: { mode: 'specific', defaultTrackId: 'platform:welcome.mp3', playWhenLoggedIn: true },
      session: { username: 'admin' },
    });
    assert.equal(music.statusCode, 200);
    assert.equal((await repository.get('system', 'music')).defaultTrackId, 'platform:welcome.mp3');
    assert.equal(persistence.read().defaults.defaultMusicSong, 'welcome.mp3');

    const uploadedMusic = await invokeRoute(fake.routes.get('POST /admin/music/uploads'), {
      body: Buffer.from([0x49, 0x44, 0x33, 0x04]),
      headers: { 'x-upload-name': 'Station%20theme.mp3', 'x-upload-mime': 'audio/mpeg' },
      session: { username: 'admin' },
    });
    assert.equal(uploadedMusic.statusCode, 201);
    assert.equal((await repository.get('system', 'music')).uploadedTracks.length, 1);
    assert.equal(fs.existsSync(path.join(uploadsDir, 'music', uploadedMusic.body.track.id)), true);

    const removeHandlers = fake.routes.get('DELETE /admin/music/tracks/:trackId');
    const removedBuiltIn = await invokeRoute(removeHandlers, {
      params: { trackId: 'platform:welcome.mp3' }, session: { username: 'admin' },
    });
    assert.equal(removedBuiltIn.statusCode, 200);
    assert.deepEqual(removedBuiltIn.body.music.removedPlatformTracks, ['welcome.mp3']);
    assert.equal(removedBuiltIn.body.music.mode, 'off');
    assert.equal(removedBuiltIn.body.music.defaultTrackId, '');
    assert.equal(persistence.read().defaults.defaultMusicSong, '');
    assert.equal(fs.existsSync(path.join(audioDir, 'welcome.mp3')), true,
      'Built-in removal must not mutate the immutable app image');
    const catalogue = await invokeRoute(fake.routes.get('GET /music/tracks'), {});
    assert.deepEqual(catalogue.body.tracks.map(songFilename), [`instance-${uploadedMusic.body.track.id}`]);
    const savedAfterRemoval = await invokeRoute(fake.routes.get('PUT /admin/music'), {
      body: { mode: 'random', removedPlatformTracks: [], uploadedTracks: [] },
      session: { username: 'admin' },
    });
    assert.equal(savedAfterRemoval.body.music.removedPlatformTracks.length, 1,
      'Playback saves must not restore removed defaults');
    assert.equal(savedAfterRemoval.body.music.uploadedTracks.length, 1,
      'Playback saves must not drop uploads');
    for (const url of ['/audio/welcome.mp3', '/audio/%77elcome.mp3', '//audio//WELCOME.mp3', '/folder/../audio/welcome.mp3']) {
      assert.equal(isRemovedMusicPath(savedAfterRemoval.body.music, url), true);
    }
    assert.equal(isRemovedMusicPath(savedAfterRemoval.body.music, '/audio/other.mp3'), false);
    const missingTrack = await invokeRoute(removeHandlers, {
      params: { trackId: 'platform:../welcome.mp3' }, session: { username: 'admin' },
    });
    assert.equal(missingTrack.statusCode, 404);
    const uploadedId = uploadedMusic.body.track.id;
    await invokeRoute(fake.routes.get('PUT /admin/music'), {
      body: { mode: 'specific', defaultTrackId: `instance:${uploadedId}` },
      session: { username: 'admin' },
    });
    const removedUpload = await invokeRoute(removeHandlers, {
      params: { trackId: `instance:${uploadedId}` }, session: { username: 'admin' },
    });
    assert.equal(removedUpload.statusCode, 200);
    assert.equal(removedUpload.body.music.mode, 'off');
    assert.equal(removedUpload.body.music.uploadedTracks.length, 0);
    assert.equal(fs.existsSync(path.join(uploadsDir, 'music', uploadedId)), false);
    assert.deepEqual(listMusicTracks(audioDir, uploadsDir, removedUpload.body.music), []);

    const uploadedIcon = await invokeRoute(fake.routes.get('POST /admin/icon'), {
      body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      headers: { 'x-upload-name': 'icon.png', 'x-upload-mime': 'image/png' },
      session: { username: 'admin' },
    });
    assert.equal(uploadedIcon.statusCode, 200);
    assert.match((await repository.get('system', 'identity')).iconUrl, /^\/uploads\/identity\//);
    assert.equal(fs.existsSync(path.join(uploadsDir, 'identity', path.basename(uploadedIcon.body.identity.iconUrl))), true);

    const media = require('../lib/instanceMedia');
    const modelBytes = fs.readFileSync(path.join(__dirname, '..', 'public', 'models', 'digital_tree_3d.glb'));
    const textureBytes = fs.readFileSync(path.join(__dirname, '..', 'public', 'images', 'theme-space-matcap.png'));
    const navigationUpload = await invokeRoute(fake.routes.get('POST /admin/navigation/images/uploads'), {
      body: textureBytes, headers: { 'x-upload-name': 'menu.png', 'x-upload-mime': 'image/png' },
      session: { username: 'admin' },
    });
    assert.equal(navigationUpload.statusCode, 201);
    assert.match(navigationUpload.body.asset.url, /^\/images\/agents\/instance-[a-f0-9-]+\.png$/);
    const navName = navigationUpload.body.asset.name;
    assert.deepEqual(fs.readFileSync(path.join(uploadsDir, 'agents', navName)), textureBytes);
    assert(media.listUploadedAssets(uploadsDir, 'navigation').includes(navName));
    const navigationCatalogue = await invokeRoute(fake.routes.get('GET /admin/navigation/images'), {});
    assert.equal(navigationCatalogue.statusCode, 200);
    for (const name of [navName, 'curator-tag.png', 'grid-tag.png', 'heart-tag.png', 'envoy.png']) {
      assert(navigationCatalogue.body.images.some(image => image.url === '/images/agents/' + name));
    }
    assert.throws(() => media.persistUpload({
      uploadsDir, kind: 'navigation', buffer: textureBytes, mimeType: 'image/png',
      mountCheck: () => ({ ok: false }),
    }), /durable storage/);
    assert.throws(() => media.validateUpload(Buffer.from('not an image'), 'navigation', 'image/png'), /content/);
    const previousDesign = structuredClone(await repository.get('system', 'design'));
    for (const [kind, body, filename, mimeType] of [
      ['model', modelBytes, 'custom.glb', ''],
      ['texture', textureBytes, 'custom.png', 'image/png'],
    ]) {
      const uploaded = await invokeRoute(fake.routes.get(`POST /admin/${kind}s/uploads`), {
        body, headers: { 'x-upload-name': filename, 'x-upload-mime': mimeType },
        session: { username: 'admin' },
      });
      assert.equal(uploaded.statusCode, 201);
      const name = uploaded.body.asset.name;
      assert.ok(media.INSTANCE_ASSET_NAME.test(name));
      assert.deepEqual(fs.readFileSync(path.join(uploadsDir, `${kind}s`, name)), body);
      assert.ok(media.listUploadedAssets(uploadsDir, kind).includes(name),
        'Catalogue must reconstruct from durable files, not process state');
      assert.deepEqual(await repository.get('system', 'design'), previousDesign,
        'Uploading must never change the active design');
    }
    assert.throws(() => media.validateUpload(Buffer.from('not a GLB'), 'model', '', 'file.glb'), /self-contained GLB/);
    assert.throws(() => media.validateUpload(modelBytes, 'model', '', '../file.gltf'), /self-contained GLB/);
    const external = Buffer.from(modelBytes);
    const glb = JSON.parse(modelBytes.toString('utf8', 20, 20 + modelBytes.readUInt32LE(12)));
    glb.buffers[0].uri = 'https://example.invalid/geometry.bin';
    const externalJson = Buffer.from(JSON.stringify(glb).padEnd(Math.ceil(JSON.stringify(glb).length / 4) * 4, ' '));
    const externalHeader = Buffer.alloc(20);
    modelBytes.copy(externalHeader, 0, 0, 20);
    externalHeader.writeUInt32LE(20 + externalJson.length, 8);
    externalHeader.writeUInt32LE(externalJson.length, 12);
    assert.throws(() => media.validateUpload(Buffer.concat([externalHeader, externalJson]), 'model', '', 'file.glb'), /self-contained GLB/);
    external.writeUInt32LE(external.length + 1, 8);
    assert.throws(() => media.validateUpload(external, 'model', '', 'file.glb'), /self-contained GLB/);
    assert.throws(() => media.validateUpload(Buffer.from('not png'), 'texture', 'image/png', 'file.png'), /content/);
    assert.throws(() => media.validateUpload(textureBytes, 'texture', 'image/svg+xml', 'file.svg'), /Unsupported/);
    assert.throws(() => media.validateUpload(Buffer.alloc(media.MAX_MODEL_BYTES + 1), 'model', '', 'large.glb'),
      error => error.status === 413);
    assert.throws(() => media.persistUpload({
      uploadsDir, kind: 'model', buffer: modelBytes, filename: 'file.glb', mountCheck: () => ({ ok: false }),
    }), error => error.status === 503);
    const invalidModel = await invokeRoute(fake.routes.get('POST /admin/models/uploads'), {
      body: Buffer.from('invalid'), headers: { 'x-upload-name': 'bad.glb' },
    });
    assert.equal(invalidModel.statusCode, 400);

    await repository.set('system', 'settings', {
      accentColor: '#123abc', themeProfiles: { space: { accentColor: '#123abc' } },
    });
    const presentation = await invokeRoute(fake.routes.get('GET /presentation'), {});
    assert.equal(presentation.body.accentColor, '#123abc');

    const originalSettings = {
      siteName: 'Existing instance', siteTagline: 'Preserve identity', assistantName: 'Frost',
      mainModel: 'fox.glb', spineModel: 'spine.glb', modelTexture: 'fox.webp', glowingEyes: true,
      accentColor: '#abcdef', theme: 'auto', integrations: { preserve: 'integration fixture' },
      defaults: { jellyfish: false, bubbles: true, snowflakes: true, coderain: false, theme: 'auto',
        music: 'off', musicLoggedIn: true, frostMicEnabled: false },
    };
    const originalDesign = normalizeDesign({
      themeId: 'frost', colorMode: 'auto', modelOverride: 'fox.glb',
      spineModelOverride: 'spine.glb', modelTextureOverride: 'fox.webp',
    });
    await persistence.write(originalSettings, 'admin', [{ scope: 'system', key: 'design', value: originalDesign }]);
    const saveTheme = body => invokeRoute(fake.routes.get('PUT /admin/design'), {
      body, session: { username: 'admin' },
    });
    const spaceSwitch = await saveTheme({ themeId: 'space' });
    assert.equal(spaceSwitch.statusCode, 200);
    assert.equal(spaceSwitch.body.design.modelOverride, '');
    assert.equal(persistence.read().defaults.snowflakes, false);
    assert.equal(persistence.read().defaults.jellyfish, false);
    assert.equal(effectiveModels(persistence.read(), spaceSwitch.body.design).mainModel, 'space.glb');
    assert.equal(spaceSwitch.body.accentColor, null, 'Frost accent must not bleed into the Space preset');
    const customSpace = await saveTheme({
      themeId: 'space', modelOverride: 'station.glb', spineModelOverride: 'satellite.glb',
      modelTextureOverride: 'metal.webp', colorMode: 'light', accentColor: '#123abc',
      glowingEyes: false, visualDefaults: { bubbles: true },
    });
    assert.equal(customSpace.statusCode, 200);
    assert.equal(persistence.read().defaults.theme, 'light');
    for (const themeId of ['gaia', 'technology', 'geocities']) {
      const result = await saveTheme({ themeId });
      assert.equal(result.statusCode, 200);
      assert.equal(result.body.design.modelOverride, '');
      assert.equal(persistence.read().defaults.coderain, themeId === 'technology');
      assert.equal(persistence.read().defaults.jellyfish, themeId !== 'technology');
      assert.equal(effectiveModels(persistence.read(), result.body.design).mainModel,
        { gaia: 'tree.glb', technology: 'scifi_drone2.glb', geocities: 'fox.glb' }[themeId]);
      assert.equal(persistence.read().defaults.music, 'off');
      assert.equal(persistence.read().defaults.musicLoggedIn, true);
      assert.equal(persistence.read().defaults.frostMicEnabled, false);
      assert.deepEqual(persistence.read().integrations, originalSettings.integrations);
      assert.equal(persistence.read().siteName, originalSettings.siteName);
    }
    const frostReturn = await saveTheme({ themeId: 'frost' });
    assert.deepEqual(frostReturn.body.design, originalDesign);
    assert.equal(persistence.read().accentColor, '#abcdef');
    for (const key of Object.keys(originalSettings.defaults)) {
      assert.equal(persistence.read().defaults[key], originalSettings.defaults[key], `Frost restores ${key}`);
    }
    const spaceReturn = await saveTheme({ themeId: 'space' });
    assert.deepEqual(spaceReturn.body.design, customSpace.body.design);
    assert.equal(persistence.read().accentColor, '#123abc');
    assert.equal(persistence.read().glowingEyes, false);
    assert.equal(persistence.read().defaults.bubbles, true);
    const config = await invokeRoute(fake.routes.get('GET /admin/config'), {});
    assert.equal(config.body.themeProfiles.space.design.modelOverride, 'station.glb');
    assert.equal(config.body.themeProfiles.frost.design.modelOverride, 'fox.glb');
    const noSpine = await saveTheme({ themeId: 'space', spineModelOverride: 'none' });
    assert.equal(noSpine.statusCode, 200);
    assert.equal(effectiveModels(persistence.read(), noSpine.body.design).spineModel, 'none');
    await saveTheme({ themeId: 'frost' });
    assert.equal((await saveTheme({ themeId: 'space' })).body.design.spineModelOverride, 'none');

    const remembered = rememberDesign({
      ...persistence.read(), mainModel: 'robot.glb', accentColor: '#fedcba',
    }, spaceReturn.body.design);
    assert.equal(remembered.design.modelOverride, 'robot.glb', 'legacy model save updates canonical design');
    assert.equal(remembered.settings.themeProfiles.space.accentColor, '#fedcba');
    assert.throws(() => switchDesign(originalSettings, originalDesign, { themeId: 'missing' }), SettingsValidationError);
    assert.throws(() => switchDesign(originalSettings, originalDesign, { accentColor: 'red' }), SettingsValidationError);
    assert.throws(() => switchDesign(originalSettings, originalDesign, {
      visualDefaults: { frostMicEnabled: true },
    }), SettingsValidationError);

    const beforeFailure = structuredClone(persistence.read());
    const beforeDesign = structuredClone(await repository.get('system', 'design'));
    const realBatch = repository.setMany;
    repository.setMany = async () => { throw new Error('planted atomic write failure'); };
    const failed = await saveTheme({ themeId: 'frost' });
    assert.equal(failed.statusCode, 500);
    assert.deepEqual(persistence.read(), beforeFailure);
    assert.deepEqual(await repository.get('system', 'design'), beforeDesign);
    repository.setMany = realBatch;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
  assert.ok(router);
  assert.ok(fake.routes.has('GET /presentation'));
  assert.ok(fake.routes.has('GET /admin/config'));
  assert.ok(fake.routes.has('PUT /admin/identity'));
  assert.ok(fake.routes.has('PUT /admin/design'));
  assert.ok(fake.routes.has('PUT /admin/music'));
  assert.ok(fake.routes.has('POST /admin/icon'));
  assert.ok(fake.routes.has('POST /admin/music/uploads'));
  console.log('Instance presentation identity, migration, theme fallback, and route contracts passed.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
