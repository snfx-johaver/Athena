'use strict';

const path = require('node:path');
const { getTheme, listThemes } = require('./instanceThemes');
const { normalizeDesign, DEFAULT_INSTANCE_SETTINGS, SettingsValidationError } = require('./instancePresentation');
const { resolveDefaults } = require('./featureDefaults');

const VISUAL_DEFAULTS = ['jellyfish', 'bubbles', 'snowflakes', 'coderain', 'theme'];

function preset(themeId) {
  const theme = getTheme(themeId);
  return {
    design: { ...DEFAULT_INSTANCE_SETTINGS.design, themeId: theme.id },
    accentColor: null,
    glowingEyes: theme.id === 'frost',
    defaults: {
      jellyfish: theme.animationDefaults.includes('jellyfish'),
      bubbles: theme.animationDefaults.includes('bubbles'),
      snowflakes: theme.animationDefaults.includes('snowflakes'),
      coderain: theme.animationDefaults.includes('code-rain'),
      theme: 'dark',
    },
  };
}

function capture(settings, design) {
  const base = preset(design.themeId);
  return {
    design: normalizeDesign({
      ...design,
      modelOverride: settings.mainModel ?? design.modelOverride,
      spineModelOverride: settings.spineModel ?? design.spineModelOverride,
      modelTextureOverride: settings.modelTexture ?? design.modelTextureOverride,
      colorMode: settings.theme || design.colorMode,
    }),
    accentColor: /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(settings.accentColor || '')
      && (design.themeId === 'frost' || settings.accentColor !== getTheme(design.themeId).colors.dark.accent)
      ? settings.accentColor : null,
    glowingEyes: settings.glowingEyes ?? base.glowingEyes,
    defaults: Object.fromEntries(VISUAL_DEFAULTS.map(key => [
      key, settings.defaults?.[key] ?? base.defaults[key],
    ])),
  };
}

function profiles(settings, current) {
  return Object.fromEntries(listThemes().map(theme => [
    theme.id,
    theme.id === current.themeId
      ? capture(settings, current)
      : settings.themeProfiles?.[theme.id]
        ? { ...settings.themeProfiles[theme.id],
          design: normalizeDesign(settings.themeProfiles[theme.id].design, preset(theme.id).design) }
        : preset(theme.id),
  ]));
}

function switchDesign(settings, current, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SettingsValidationError('Design must be an object');
  }
  const saved = profiles(settings, current);
  const targetId = input.themeId == null ? current.themeId : String(input.themeId).toLowerCase();
  const selected = saved[targetId] || preset(targetId);
  const design = normalizeDesign(input, { ...selected.design, fontSizePercent: current.fontSizePercent ?? 100 });
  const profile = { ...selected, design };
  if (Object.hasOwn(input, 'accentColor')) {
    if (input.accentColor !== null && !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(input.accentColor)) {
      throw new SettingsValidationError('Accent color must be a hex color or null');
    }
    profile.accentColor = input.accentColor;
  }
  if (Object.hasOwn(input, 'glowingEyes')) {
    if (typeof input.glowingEyes !== 'boolean') throw new SettingsValidationError('Glowing eyes must be a boolean');
    profile.glowingEyes = input.glowingEyes;
  }
  if (Object.hasOwn(input, 'visualDefaults')) {
    const defaults = input.visualDefaults;
    if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)
      || Object.keys(defaults).some(key => !VISUAL_DEFAULTS.includes(key))) {
      throw new SettingsValidationError('Visual defaults contain unsupported settings');
    }
    profile.defaults = Object.fromEntries(VISUAL_DEFAULTS.map(key => [
      key, resolveDefaults({ ...profile.defaults, ...defaults })[key],
    ]));
  }
  if (Object.hasOwn(input, 'colorMode')) profile.defaults = { ...profile.defaults, theme: design.colorMode };
  return {
    design,
    settings: {
      ...settings,
      theme: design.colorMode,
      mainModel: design.modelOverride,
      spineModel: design.spineModelOverride,
      modelTexture: design.modelTextureOverride,
      accentColor: profile.accentColor || getTheme(design.themeId).colors.dark.accent,
      glowingEyes: profile.glowingEyes,
      defaults: { ...settings.defaults, ...profile.defaults },
      themeProfiles: { ...saved, [design.themeId]: profile },
    },
  };
}

function rememberDesign(settings, current) {
  const profile = capture(settings, current);
  return {
    design: profile.design,
    settings: {
      ...settings,
      themeProfiles: { ...profiles(settings, current), [current.themeId]: profile },
    },
  };
}

function effectiveModels(settings, design, publicDir) {
  const theme = getTheme(design.themeId);
  const resolved = publicDir ? require('./instancePresentation').resolveTheme(theme.id, publicDir) : null;
  return {
    mainModel: design.modelOverride
      || (theme.assets.model.kind === 'procedural' ? ''
        : path.basename(resolved?.resolvedAssets.modelPath || theme.assets.model.path)),
    spineModel: design.spineModelOverride || '',
    // Frost's video is a separate presentation asset, not an image matcap.
    modelTexture: theme.id === 'gaia' && design.modelTextureOverride === 'fox.webp' ? 'fox-nature.webp'
      : design.modelTextureOverride === 'none' ? '' : design.modelTextureOverride || (theme.id === 'frost' ? ''
      : path.basename(resolved?.resolvedAssets.modelTexture || theme.assets.texture.path || '')),
  };
}

module.exports = { preset, capture, profiles, switchDesign, rememberDesign, effectiveModels };
