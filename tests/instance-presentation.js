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
          get(route, ...handlers) { routes.set(`GET ${route}`, handlers); },
          put(route, ...handlers) { routes.set(`PUT ${route}`, handlers); },
          post(route, ...handlers) { routes.set(`POST ${route}`, handlers); },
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

async function testFrostAccentOverride() {
  const events = new Map();
  const properties = new Map();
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
    querySelectorAll() { return []; },
    getElementById() { return null; },
    querySelector() { return null; },
    createElement() { return { isConnected: false }; },
  };
  const window = {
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
  assert.equal(properties.get('--instance-theme-accent'), '#123abc');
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
  assert.equal(properties.get('--accent'), '#45b8ff', 'without customization the theme preset is used');
  events.get('snfx-theme-change')({ detail: 'light' });
  assert.equal(root.dataset.theme, 'light');
  assert.equal(properties.get('--text'), require('../lib/instanceThemes').getTheme('space').colors.light.text);
  events.get('snfx-theme-change')({ detail: 'dark' });
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(properties.get('--text'), require('../lib/instanceThemes').getTheme('space').colors.dark.text);
}

(async () => {
  const fresh = memoryRepository();
  const freshSettings = await initializeInstanceSettings(fresh, { legacyInstance: false });
  assert.deepEqual(freshSettings.identity, DEFAULT_INSTANCE_SETTINGS.identity);
  assert.equal(freshSettings.identity.systemName, 'ATHENA OS');
  assert.equal(freshSettings.identity.assistantName, 'ATHENA');
  assert.equal(freshSettings.identity.userDisplayName, '');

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
  assert.throws(() => normalizeDesign({ themeId: 'unknown' }), SettingsValidationError);
  assert.throws(() => normalizeDesign({ modelOverride: '../fox.glb' }), SettingsValidationError);
  assert.throws(() => normalizeMusic({ mode: 'loop' }), SettingsValidationError);
  await testFrostAccentOverride();
  const { getTheme } = require('../lib/instanceThemes');
  const space = getTheme('space');
  assert.equal(space.colors.dark.bg, '#050b16');
  assert.equal(space.colors.dark.accent, '#45b8ff');
  assert.equal(space.colors.dark.accent2, '#55e7ff');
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

  const fallback = resolveTheme('space', '/public', file => file.endsWith('\\models\\fox.glb'));
  assert.equal(fallback.resolvedAssets.modelPath, '/models/fox.glb');
  assert.equal(fallback.resolvedAssets.modelAvailable, false);
  const nature = resolveTheme('gaia', '/public', () => false);
  assert.equal(nature.resolvedAssets.modelPath, 'procedural-tree');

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
    const identity = await invokeRoute(fake.routes.get('PUT /admin/identity'), {
      body: { ...DEFAULT_INSTANCE_SETTINGS.identity, systemName: 'Renamed Instance' },
      session: { username: 'admin' },
    });
    assert.equal(identity.statusCode, 200);
    assert.equal((await repository.get('system', 'identity')).systemName, 'Renamed Instance');
    assert.equal(persistence.read().siteName, 'Renamed Instance');

    const design = await invokeRoute(fake.routes.get('PUT /admin/design'), {
      body: { ...DEFAULT_INSTANCE_SETTINGS.design, themeId: 'space', colorMode: 'light' },
      session: { username: 'admin' },
    });
    assert.equal(design.statusCode, 200);
    assert.equal((await repository.get('system', 'design')).themeId, 'space');
    assert.equal(persistence.read().theme, 'light');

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

    const uploadedIcon = await invokeRoute(fake.routes.get('POST /admin/icon'), {
      body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      headers: { 'x-upload-name': 'icon.png', 'x-upload-mime': 'image/png' },
      session: { username: 'admin' },
    });
    assert.equal(uploadedIcon.statusCode, 200);
    assert.match((await repository.get('system', 'identity')).iconUrl, /^\/uploads\/identity\//);
    assert.equal(fs.existsSync(path.join(uploadsDir, 'identity', path.basename(uploadedIcon.body.identity.iconUrl))), true);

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
    assert.equal(effectiveModels(persistence.read(), spaceSwitch.body.design).mainModel, 'robot2.glb');
    assert.equal(spaceSwitch.body.accentColor, null, 'Frost accent must not bleed into the Space preset');
    const customSpace = await saveTheme({
      themeId: 'space', modelOverride: 'station.glb', spineModelOverride: 'satellite.glb',
      modelTextureOverride: 'metal.webp', colorMode: 'light', accentColor: '#123abc',
      glowingEyes: false, visualDefaults: { bubbles: true },
    });
    assert.equal(customSpace.statusCode, 200);
    assert.equal(persistence.read().defaults.theme, 'light');
    for (const themeId of ['gaia', 'technology']) {
      const result = await saveTheme({ themeId });
      assert.equal(result.statusCode, 200);
      assert.equal(result.body.design.modelOverride, '');
      assert.equal(persistence.read().defaults.coderain, themeId === 'technology');
      assert.equal(persistence.read().defaults.jellyfish, themeId === 'gaia');
      assert.equal(effectiveModels(persistence.read(), result.body.design).mainModel,
        themeId === 'gaia' ? '' : 'scifi_drone2.glb');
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
