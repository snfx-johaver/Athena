'use strict';

const fs = require('fs');
const path = require('path');
const expressDefault = require('express');
const {
  BUILT_IN_ICON,
  DEFAULT_INSTANCE_SETTINGS,
  SettingsValidationError,
  normalizeIdentity,
  normalizeDesign,
  normalizeMusic,
  resolveTheme,
} = require('./instancePresentation');
const { listThemes } = require('./instanceThemes');
const { profiles, switchDesign } = require('./instanceThemeSettings');
const { listMusicTracks, songFilename } = require('./instanceMusic');
const {
  UploadValidationError,
  persistUpload,
  removePersistedUpload,
  safeDisplayName,
  listUploadedAssets,
} = require('./instanceMedia');
const { includeAssetAliases } = require('./builtInAssetAliases');
const { createWakeProfilesRouter } = require('./wakeProfilesRouter');

function createInstancePresentationRouter(options = {}) {
  const express = options.express || expressDefault;
  const repository = options.repository;
  const requireAuth = options.requireAuth;
  const verifyCsrf = options.verifyCsrf;
  const uploadsDir = options.uploadsDir;
  const publicDir = options.publicDir;
  const audioDir = options.audioDir;
  const uploadMountCheck = options.uploadMountCheck;
  if (!repository || typeof repository.get !== 'function' || typeof repository.set !== 'function') {
    throw new TypeError('A PostgreSQL-backed instance settings repository is required');
  }
  if (typeof requireAuth !== 'function' || typeof verifyCsrf !== 'function') {
    throw new TypeError('Authentication and CSRF middleware are required');
  }
  if (!uploadsDir || !publicDir || !audioDir) {
    throw new TypeError('Instance uploads, public assets, and audio directories are required');
  }

  const router = express.Router();
  router.use('/voice', createWakeProfilesRouter({
    repository, requireAuth, verifyCsrf, uploadsDir, uploadMountCheck,
    readGithubCredentials: options.readGithubCredentials,
    readCommunicationBrief: options.readCommunicationBrief,
    saveConfiguration: options.saveWakeConfiguration,
    fetchImpl: options.fetchImpl,
  }));
  let musicMutations = Promise.resolve();
  function serializeMusicMutation(handler) {
    return (req, res, next) => {
      const operation = musicMutations.then(() => handler(req, res));
      musicMutations = operation.then(() => undefined, () => undefined);
      operation.catch(next);
    };
  }
  const rawIconBody = express.raw({
    type: 'application/octet-stream',
    limit: '5mb',
  });
  const rawAudioBody = express.raw({
    type: 'application/octet-stream',
    limit: '25mb',
  });
  const rawModelBody = express.raw({ type: 'application/octet-stream', limit: '50mb' });

  async function readValue(key, normalizer, fallback) {
    const value = await repository.get('system', key);
    return normalizer(value || fallback);
  }

  async function currentConfig() {
    const [identity, design, music] = await Promise.all([
      readValue('identity', normalizeIdentity, DEFAULT_INSTANCE_SETTINGS.identity),
      readValue('design', normalizeDesign, DEFAULT_INSTANCE_SETTINGS.design),
      readValue('music', normalizeMusic, DEFAULT_INSTANCE_SETTINGS.music),
    ]);
    return { identity, design, music };
  }

  async function saveValue(key, value, username, preparedSettings) {
    if (typeof options.saveValue === 'function') {
      await options.saveValue(key, value, username, preparedSettings);
    } else if (preparedSettings && typeof repository.setMany === 'function') {
      await repository.setMany([
        { scope: 'system', key: 'settings', value: preparedSettings },
        { scope: 'system', key, value },
      ], username);
    } else if (preparedSettings) {
      throw new Error('Atomic theme settings persistence is required');
    } else {
      await repository.set('system', key, value, username);
    }
    if (typeof options.onUpdate === 'function') options.onUpdate(key, value);
  }

  function publicIdentity(identity) {
    return {
      systemName: identity.systemName,
      subtitle: identity.subtitle,
      assistantName: identity.assistantName,
      userDisplayName: identity.userDisplayName,
      greetings: identity.greetings,
      iconUrl: identity.iconUrl || BUILT_IN_ICON,
    };
  }

  function handleError(res, error, operation) {
    if (error instanceof SettingsValidationError || error instanceof UploadValidationError) {
      return res.status(error.status || 400).json({ error: error.message });
    }
    console.error(`[INSTANCE] ${operation} failed:`, error && error.message ? error.message : error);
    const status = Number(error && error.status);
    if (status === 503) {
      return res.status(503).json({
        error: 'Persistent uploads are unavailable. The file was not saved.',
      });
    }
    if (status === 413) return res.status(413).json({ error: 'Upload exceeds the configured size limit' });
    return res.status(500).json({ error: `Failed to ${operation}` });
  }

  router.get('/presentation', async (req, res) => {
    try {
      const config = await currentConfig();
      const settings = await repository.get('system', 'settings');
      const configuredAccent = config.design.themeId === 'frost' ? settings?.accentColor
        : settings?.themeProfiles?.[config.design.themeId]?.accentColor;
      const accentColor = typeof configuredAccent === 'string'
        && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(configuredAccent)
        ? configuredAccent
        : null;
      res.json({
        identity: publicIdentity(config.identity),
        design: { themeId: config.design.themeId, colorMode: config.design.colorMode,
          fontSizePercent: config.design.fontSizePercent },
        theme: resolveTheme(config.design.themeId, publicDir),
        accentColor,
      });
    } catch (error) {
      handleError(res, error, 'load public presentation');
    }
  });

  router.get('/themes', (req, res) => {
    res.json(listThemes());
  });

  router.get('/admin/config', requireAuth, async (req, res) => {
    try {
      const config = await currentConfig();
      const settings = await repository.get('system', 'settings') || {};
      res.json({ ...config, themes: listThemes(), themeProfiles: profiles(settings, config.design) });
    } catch (error) {
      handleError(res, error, 'load instance settings');
    }
  });

  router.get('/admin/runtime-identity', requireAuth, async (req, res) => {
    try {
      const identity = await readValue(
        'identity',
        normalizeIdentity,
        DEFAULT_INSTANCE_SETTINGS.identity,
      );
      res.json({
        assistantName: identity.assistantName,
        userDisplayName: identity.userDisplayName,
      });
    } catch (error) {
      handleError(res, error, 'load runtime identity');
    }
  });

  router.put('/admin/identity', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const current = await readValue(
        'identity',
        normalizeIdentity,
        DEFAULT_INSTANCE_SETTINGS.identity,
      );
      const identity = normalizeIdentity(req.body, current);
      await saveValue('identity', identity, req.session && req.session.username);
      res.json({ identity: publicIdentity(identity) });
    } catch (error) {
      handleError(res, error, 'save identity');
    }
  });

  router.put('/admin/design', requireAuth, verifyCsrf, async (req, res) => {
    try {
      const current = await readValue(
        'design',
        normalizeDesign,
        DEFAULT_INSTANCE_SETTINGS.design,
      );
      const settings = await repository.get('system', 'settings') || {};
      const prepared = switchDesign(settings, current, req.body);
      const design = prepared.design;
      await saveValue('design', design, req.session && req.session.username, prepared.settings);
      const stored = await repository.get('system', 'settings') || {};
      res.json({ design, theme: resolveTheme(design.themeId, publicDir),
        accentColor: stored.themeProfiles?.[design.themeId]?.accentColor ?? null });
    } catch (error) {
      handleError(res, error, 'save design');
    }
  });

  router.put('/admin/music', requireAuth, verifyCsrf, serializeMusicMutation(async (req, res) => {
    try {
      const current = await readValue(
        'music',
        normalizeMusic,
        DEFAULT_INSTANCE_SETTINGS.music,
      );
      const music = normalizeMusic({
        ...req.body,
        uploadedTracks: current.uploadedTracks,
        removedPlatformTracks: current.removedPlatformTracks,
      }, current);
      await saveValue('music', music, req.session && req.session.username);
      res.json({ music });
    } catch (error) {
      handleError(res, error, 'save music settings');
    }
  }));

  router.delete('/admin/music/tracks/:trackId', requireAuth, verifyCsrf, serializeMusicMutation(async (req, res) => {
    try {
      const current = await readValue('music', normalizeMusic, DEFAULT_INSTANCE_SETTINGS.music);
      const track = listMusicTracks(audioDir, uploadsDir, current)
        .find(item => item.id === req.params.trackId);
      if (!track) return res.status(404).json({ error: 'Music track not found' });
      const filename = songFilename(track);
      const selected = current.defaultTrackId === track.id || current.defaultTrackId === filename;
      const music = normalizeMusic({
        ...current,
        mode: selected ? 'off' : current.mode,
        defaultTrackId: selected ? '' : current.defaultTrackId,
        removedPlatformTracks: track.source === 'platform'
          ? [...current.removedPlatformTracks, filename] : current.removedPlatformTracks,
        uploadedTracks: track.source === 'instance'
          ? current.uploadedTracks.filter(item => `instance:${item.id}` !== track.id)
          : current.uploadedTracks,
      }, current);
      await saveValue('music', music, req.session && req.session.username);
      if (track.source === 'instance') {
        try {
          removePersistedUpload(path.join(uploadsDir, 'music', track.id.slice('instance:'.length)), uploadsDir);
        } catch (error) {
          if (fs.existsSync(path.join(uploadsDir, 'music', track.id.slice('instance:'.length)))) {
            await saveValue('music', current, req.session && req.session.username);
          }
          throw error;
        }
      }
      res.json({ music });
    } catch (error) {
      handleError(res, error, 'remove music track');
    }
  }));

  router.post('/admin/music/tracks/:trackId', requireAuth, verifyCsrf, serializeMusicMutation(async (req, res) => {
    try {
      const current = await readValue('music', normalizeMusic, DEFAULT_INSTANCE_SETTINGS.music);
      const track = listMusicTracks(audioDir, uploadsDir, { ...current, removedPlatformTracks: [] })
        .find(item => item.source === 'platform' && item.id === req.params.trackId
          && current.removedPlatformTracks.includes(songFilename(item)));
      if (!track) return res.status(404).json({ error: 'Removed built-in music track not found' });
      const music = normalizeMusic({
        ...current,
        removedPlatformTracks: current.removedPlatformTracks.filter(filename => filename !== songFilename(track)),
      }, current);
      await saveValue('music', music, req.session && req.session.username);
      res.json({ music });
    } catch (error) {
      handleError(res, error, 'restore built-in music track');
    }
  }));

  async function handleUpload(req, res, kind) {
    let stored;
    try {
      let uploadName = String(req.headers['x-upload-name'] || '');
      try { uploadName = decodeURIComponent(uploadName); } catch { /* keep the safely cleaned raw label */ }
      stored = persistUpload({
        uploadsDir,
        kind,
        buffer: req.body,
        mimeType: req.headers['x-upload-mime'],
        filename: uploadName,
        mountCheck: uploadMountCheck,
      });
      if (kind === 'model' || kind === 'texture' || kind === 'navigation') {
        return res.status(201).json({ asset: { name: stored.id, url: stored.url, size: stored.size } });
      }
      if (kind === 'icon') {
        const current = await readValue(
          'identity',
          normalizeIdentity,
          DEFAULT_INSTANCE_SETTINGS.identity,
        );
        const identity = normalizeIdentity({ ...current, iconUrl: stored.url }, current);
        await saveValue('identity', identity, req.session && req.session.username);
        return res.json({ identity: publicIdentity(identity) });
      }

      const current = await readValue(
        'music',
        normalizeMusic,
        DEFAULT_INSTANCE_SETTINGS.music,
      );
      const track = {
        id: stored.id,
        title: safeDisplayName(uploadName, stored.title),
        url: stored.url,
      };
      const music = normalizeMusic({
        ...current,
        uploadedTracks: [...current.uploadedTracks, track],
      }, current);
      await saveValue('music', music, req.session && req.session.username);
      return res.status(201).json({ track, music });
    } catch (error) {
      if (stored && stored.path) {
        try { removePersistedUpload(stored.path, uploadsDir); } catch (cleanupError) {
          console.error('[INSTANCE] Failed to clean up an unregistered upload:', cleanupError.message);
        }
      }
      return handleError(res, error, `save ${kind} upload`);
    }
  }

  router.post('/admin/icon', requireAuth, verifyCsrf, rawIconBody, (req, res) => {
    void handleUpload(req, res, 'icon');
  });

  router.post('/admin/music/uploads', requireAuth, verifyCsrf, rawAudioBody,
    serializeMusicMutation((req, res) => handleUpload(req, res, 'music')));

  router.post('/admin/models/uploads', requireAuth, verifyCsrf, rawModelBody, (req, res) => {
    void handleUpload(req, res, 'model');
  });

  router.post('/admin/textures/uploads', requireAuth, verifyCsrf, rawIconBody, (req, res) => {
    void handleUpload(req, res, 'texture');
  });

  router.get('/admin/navigation/images', requireAuth, (req, res) => {
    try {
      const files = fs.readdirSync(path.join(publicDir, 'images', 'agents'), { withFileTypes: true })
        .filter(entry => entry.isFile() && /^[a-z0-9][a-z0-9_-]*\.(?:png|jpe?g|webp)$/i.test(entry.name))
        .map(entry => entry.name);
      const names = [...new Set([
        ...includeAssetAliases(files, 'images/agents'),
        ...listUploadedAssets(uploadsDir, 'navigation'),
      ])].sort();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ images: names.map(name => ({ name, url: '/images/agents/' + name })) });
    } catch (error) {
      handleError(res, error, 'load navigation images');
    }
  });

  router.post('/admin/navigation/images/uploads', requireAuth, verifyCsrf, rawIconBody, (req, res) => {
    void handleUpload(req, res, 'navigation');
  });

  router.get('/music/tracks', async (req, res) => {
    try {
      const music = await readValue(
        'music',
        normalizeMusic,
        DEFAULT_INSTANCE_SETTINGS.music,
      );
      res.json({ tracks: listMusicTracks(audioDir, uploadsDir, music) });
    } catch (error) {
      handleError(res, error, 'load music catalogue');
    }
  });

  return router;
}

module.exports = { createInstancePresentationRouter };
