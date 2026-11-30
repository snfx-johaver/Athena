'use strict';

const { getTheme } = require('./instanceThemes');

const BUILT_IN_ICON = '/images/favicon.svg';
const SYSTEM_NAME_MAX = 48;
const SUBTITLE_MAX = 120;
const DISPLAY_NAME_MAX = 64;
const MODEL_NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
const ICON_URL = /^\/uploads\/identity\/[a-f0-9-]+\.(?:png|jpe?g|webp)$/i;

const DEFAULT_INSTANCE_SETTINGS = Object.freeze({
  identity: Object.freeze({
    systemName: 'ATHENA OS',
    subtitle: 'AI Tool-enabled Human-centric Network Architecture OS',
    assistantName: 'ATHENA',
    userDisplayName: 'Operator',
    greetings: Object.freeze(['Hello, {name}.']),
    iconUrl: BUILT_IN_ICON,
  }),
  design: Object.freeze({
    themeId: 'frost',
    colorMode: 'dark',
    fontSizePercent: 100,
    modelOverride: '',
    spineModelOverride: '',
    modelTextureOverride: '',
  }),
  music: Object.freeze({
    mode: 'off',
    defaultTrackId: '',
    playWhenLoggedIn: false,
    uploadedTracks: Object.freeze([]),
    removedPlatformTracks: Object.freeze([]),
  }),
});

class SettingsValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SettingsValidationError';
  }
}

function boundedText(value, fallback, maxLength, label) {
  if (value == null) return fallback;
  if (typeof value !== 'string') throw new SettingsValidationError(`${label} must be text`);
  const text = value.trim();
  if (text.length > maxLength || /[\u0000-\u001f\u007f]/.test(text)) {
    throw new SettingsValidationError(`${label} is invalid or too long`);
  }
  return text;
}

function normalizeIdentity(input = {}, base = DEFAULT_INSTANCE_SETTINGS.identity) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SettingsValidationError('Identity must be an object');
  }
  const iconUrl = input.iconUrl == null ? base.iconUrl : String(input.iconUrl);
  if (iconUrl !== BUILT_IN_ICON && !ICON_URL.test(iconUrl)) {
    throw new SettingsValidationError('Icon must be a built-in icon or a stored instance image');
  }
  if (input.userDisplayName === null) throw new SettingsValidationError('User display name is required');
  const userDisplayName = boundedText(input.userDisplayName, base.userDisplayName, DISPLAY_NAME_MAX, 'User display name');
  if (!userDisplayName) throw new SettingsValidationError('User display name is required');
  const sourceGreetings = input.greetings === undefined
    ? base.greetings || DEFAULT_INSTANCE_SETTINGS.identity.greetings : input.greetings;
  if (!Array.isArray(sourceGreetings) || sourceGreetings.length < 1 || sourceGreetings.length > 20) {
    throw new SettingsValidationError('Provide between 1 and 20 greetings');
  }
  const greetings = sourceGreetings.map(value => {
    const greeting = boundedText(value, '', 200, 'Greeting');
    if (!greeting.includes('{name}')) throw new SettingsValidationError('Every greeting must include {name}');
    return greeting;
  });
  return {
    systemName: boundedText(input.systemName, base.systemName, SYSTEM_NAME_MAX, 'System name'),
    subtitle: boundedText(input.subtitle, base.subtitle, SUBTITLE_MAX, 'Subtitle'),
    assistantName: boundedText(input.assistantName, base.assistantName, DISPLAY_NAME_MAX, 'Assistant name'),
    userDisplayName,
    greetings,
    iconUrl,
  };
}

function normalizeDesign(input = {}, base = DEFAULT_INSTANCE_SETTINGS.design) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SettingsValidationError('Design must be an object');
  }
  const themeId = String(input.themeId == null ? base.themeId : input.themeId).toLowerCase();
  const theme = getTheme(themeId);
  if (theme.id !== themeId) throw new SettingsValidationError('Unknown design theme');
  const colorMode = input.colorMode == null ? base.colorMode : String(input.colorMode);
  if (!['dark', 'light', 'auto'].includes(colorMode)) {
    throw new SettingsValidationError('Color mode must be dark, light, or auto');
  }
  const modelOverride = normalizeModelName(input.modelOverride, base.modelOverride, 'Model override');
  const fontSizePercent = input.fontSizePercent === undefined ? base.fontSizePercent ?? 100 : input.fontSizePercent;
  if (!Number.isInteger(fontSizePercent) || fontSizePercent < 75 || fontSizePercent > 150) {
    throw new SettingsValidationError('Font size must be a whole percentage between 75 and 150');
  }
  const spineModelOverride = normalizeModelName(
    input.spineModelOverride,
    base.spineModelOverride,
    'Spine model override',
  );
  const modelTextureOverride = normalizeModelName(
    input.modelTextureOverride,
    base.modelTextureOverride,
    'Model texture override',
  );
  return { themeId, colorMode, fontSizePercent, modelOverride, spineModelOverride, modelTextureOverride };
}

function normalizeModelName(value, fallback, label) {
  if (value == null) return fallback;
  const name = String(value).trim();
  if (name && (name !== require('path').basename(name) || !MODEL_NAME.test(name))) {
    throw new SettingsValidationError(`${label} must be a filename`);
  }
  return name;
}

function normalizeMusic(input = {}, base = DEFAULT_INSTANCE_SETTINGS.music) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SettingsValidationError('Music settings must be an object');
  }
  const mode = input.mode == null ? base.mode : String(input.mode);
  if (!['off', 'random', 'specific'].includes(mode)) {
    throw new SettingsValidationError('Music mode must be off, random, or specific');
  }
  const defaultTrackId = boundedText(
    input.defaultTrackId,
    base.defaultTrackId,
    128,
    'Default music track',
  );
  const sourceTracks = input.uploadedTracks == null ? base.uploadedTracks : input.uploadedTracks;
  if (!Array.isArray(sourceTracks) || sourceTracks.length > 500) {
    throw new SettingsValidationError('Uploaded music track list is invalid');
  }
  const uploadedTracks = sourceTracks.map((track) => {
    if (!track || typeof track !== 'object' || Array.isArray(track)) {
      throw new SettingsValidationError('Uploaded music track is invalid');
    }
    const id = boundedText(track.id, '', 64, 'Music track id');
    if (!/^[a-f0-9-]{16,64}\.(?:mp3|wav|ogg|webm|m4a|aac)$/i.test(id)) {
      throw new SettingsValidationError('Music track id is invalid');
    }
    return {
      id,
      title: boundedText(track.title, id, 120, 'Music track title'),
      url: `/uploads/music/${id}`,
    };
  });
  const removedPlatformTracks = input.removedPlatformTracks
    ?? base.removedPlatformTracks ?? [];
  if (!Array.isArray(removedPlatformTracks) || removedPlatformTracks.length > 500
    || removedPlatformTracks.some(filename => typeof filename !== 'string'
      || !filename || filename.length > 128 || /[\\/\u0000-\u001f\u007f]/.test(filename)
      || !/\.mp3$/i.test(filename))) {
    throw new SettingsValidationError('Removed built-in music track list is invalid');
  }
  return {
    mode,
    defaultTrackId,
    playWhenLoggedIn: input.playWhenLoggedIn == null
      ? base.playWhenLoggedIn
      : input.playWhenLoggedIn === true,
    uploadedTracks,
    removedPlatformTracks: [...new Set(removedPlatformTracks)],
  };
}

function applyPresentationToLegacySettings(settings, key, value) {
  const updated = settings && typeof settings === 'object' && !Array.isArray(settings)
    ? { ...settings }
    : {};
  if (key === 'identity') {
    updated.siteName = value.systemName;
    updated.siteTagline = value.subtitle;
    updated.assistantName = value.assistantName;
    updated.userDisplayName = value.userDisplayName;
    updated.greetings = value.greetings;
  } else if (key === 'design') {
    updated.theme = value.colorMode;
    updated.mainModel = value.modelOverride;
    updated.spineModel = value.spineModelOverride;
    updated.modelTexture = value.modelTextureOverride;
  } else if (key === 'music') {
    const defaults = updated.defaults && typeof updated.defaults === 'object'
      && !Array.isArray(updated.defaults)
      ? { ...updated.defaults }
      : {};
    defaults.music = value.mode;
    defaults.defaultMusicSong = value.defaultTrackId.startsWith('instance:')
      ? `instance-${value.defaultTrackId.slice('instance:'.length)}`
      : value.defaultTrackId.startsWith('platform:')
        ? value.defaultTrackId.slice('platform:'.length)
        : value.defaultTrackId;
    defaults.musicLoggedIn = value.playWhenLoggedIn;
    updated.defaults = defaults;
  } else {
    throw new TypeError(`Unsupported presentation setting: ${key}`);
  }
  return updated;
}

function buildLegacyInstanceSettings(legacySettings = {}, legacyIdentity = {}) {
  const legacy = legacySettings && typeof legacySettings === 'object' ? legacySettings : {};
  const legacyPersona = legacyIdentity && typeof legacyIdentity === 'object' ? legacyIdentity : {};
  const defaults = legacy.defaults && typeof legacy.defaults === 'object' ? legacy.defaults : {};
  return {
    identity: normalizeIdentity({
      systemName: typeof legacy.siteName === 'string' && legacy.siteName.trim()
        ? legacy.siteName
        : DEFAULT_INSTANCE_SETTINGS.identity.systemName,
      subtitle: typeof legacy.siteTagline === 'string' ? legacy.siteTagline : '',
      assistantName: legacyPersona.assistantName || legacy.assistantName,
      userDisplayName: (legacyPersona.userDisplayName || legacy.userDisplayName || '').trim()
        || DEFAULT_INSTANCE_SETTINGS.identity.userDisplayName,
      iconUrl: BUILT_IN_ICON,
    }, DEFAULT_INSTANCE_SETTINGS.identity),
    design: normalizeDesign({
      themeId: 'frost',
      colorMode: legacy.theme,
      modelOverride: legacy.mainModel,
      spineModelOverride: legacy.spineModel,
      modelTextureOverride: legacy.modelTexture,
    }),
    music: normalizeMusic({
      mode: defaults.music,
      defaultTrackId: defaults.defaultMusicSong || '',
      playWhenLoggedIn: defaults.musicLoggedIn === true,
      uploadedTracks: [],
    }),
  };
}

async function initializeInstanceSettings(repository, options = {}) {
  if (!repository || typeof repository.setIfAbsent !== 'function') {
    throw new TypeError('An instance settings repository is required');
  }
  await repository.ensureSchema();
  const initial = options.legacyInstance
    ? buildLegacyInstanceSettings(options.legacySettings, options.legacyIdentity)
    : DEFAULT_INSTANCE_SETTINGS;
  const [identity, design, music] = await Promise.all([
    repository.setIfAbsent('system', 'identity', initial.identity),
    repository.setIfAbsent('system', 'design', initial.design),
    repository.setIfAbsent('system', 'music', initial.music),
  ]);
  const needsGreetingUpgrade = identity.greetings === undefined
    || typeof identity.userDisplayName !== 'string' || !identity.userDisplayName.trim();
  const normalizedIdentity = normalizeIdentity(needsGreetingUpgrade ? {
    ...identity,
    userDisplayName: typeof identity.userDisplayName === 'string' && identity.userDisplayName.trim()
      ? identity.userDisplayName : DEFAULT_INSTANCE_SETTINGS.identity.userDisplayName,
  } : identity);
  if (needsGreetingUpgrade) {
    await repository.set('system', 'identity', normalizedIdentity);
    console.info('[INSTANCE] Initialized required display name and site greetings for an existing identity.');
  }
  return { identity: normalizedIdentity, design, music };
}

function resolveTheme(themeId, publicDir, exists = require('fs').existsSync) {
  const theme = getTheme(themeId);
  const assetPath = (url) => {
    if (!url || !url.startsWith('/') || url.includes('..')) return null;
    const path = require('path');
    const resolved = path.resolve(publicDir, `.${url}`);
    const relative = path.relative(publicDir, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
    return exists(resolved) ? url : null;
  };
  const preferredModel = theme.assets.model.kind === 'procedural'
    ? theme.assets.model.path
    : assetPath(theme.assets.model.path);
  const fallbackModel = assetPath(theme.assets.model.fallback);
  const modelPath = preferredModel || fallbackModel;
  const modelTexture = assetPath(theme.assets.texture.path) || theme.assets.texture.fallback;
  return {
    ...theme,
    resolvedAssets: {
      modelPath: modelPath || null,
      modelAvailable: Boolean(preferredModel),
      modelTexture,
      textureAvailable: Boolean(modelTexture),
    },
  };
}

module.exports = {
  BUILT_IN_ICON,
  DEFAULT_INSTANCE_SETTINGS,
  SettingsValidationError,
  applyPresentationToLegacySettings,
  buildLegacyInstanceSettings,
  initializeInstanceSettings,
  normalizeIdentity,
  normalizeDesign,
  normalizeMusic,
  resolveTheme,
};
