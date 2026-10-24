'use strict';

const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const {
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

  const fallback = resolveTheme('space', '/public', file => file.endsWith('\\models\\fox.glb'));
  assert.equal(fallback.resolvedAssets.modelPath, '/models/fox.glb');
  assert.equal(fallback.resolvedAssets.modelAvailable, false);
  const nature = resolveTheme('gaia', '/public', () => false);
  assert.equal(nature.resolvedAssets.modelPath, 'procedural-tree');

  const repository = memoryRepository({
    identity: DEFAULT_INSTANCE_SETTINGS.identity,
    design: DEFAULT_INSTANCE_SETTINGS.design,
    music: DEFAULT_INSTANCE_SETTINGS.music,
  });
  const fake = fakeRouterExpress();
  const router = createInstancePresentationRouter({
    express: fake.express,
    repository,
    requireAuth(_req, _res, next) { next(); },
    verifyCsrf(_req, _res, next) { next(); },
    uploadsDir: path.join(os.tmpdir(), 'instance-uploads-test'),
    publicDir: '/public',
    audioDir: '/audio',
    uploadMountCheck: () => ({ ok: true }),
    onUpdate() {},
  });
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
