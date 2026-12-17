'use strict';

const fs = require('fs');
const path = require('path');
const { title, songFilename } = require('../public/ui/musicTracks');

function listMusicTracks(audioDir, uploadsDir, music) {
  const removed = new Set(music.removedPlatformTracks || []);
  const builtIn = fs.readdirSync(audioDir)
    .filter(filename => /\.mp3$/i.test(filename) && !removed.has(filename)
    && !/^frost-ack-/.test(filename))
    .sort((left, right) => left.localeCompare(right))
    .map(filename => ({
      id: `platform:${filename}`,
      title: title(filename),
      url: `/audio/${encodeURIComponent(filename)}`,
      source: 'platform',
    }));
  const uploaded = music.uploadedTracks
    .filter(track => fs.existsSync(path.join(uploadsDir, 'music', track.id)))
    .map(track => ({
      id: `instance:${track.id}`,
      title: track.title,
      url: track.url,
      source: 'instance',
    }));
  return [...builtIn, ...uploaded];
}

function audioFilename(requestPath) {
  const normalized = path.posix.normalize(decodeURIComponent(requestPath).replace(/\\/g, '/'));
  return /^\/audio\//i.test(normalized) ? normalized.slice('/audio/'.length) : null;
}

function isRemovedMusicPath(music, requestPath) {
  const filename = audioFilename(requestPath);
  return filename !== null && (music?.removedPlatformTracks || [])
    .some(name => name.toLowerCase() === filename.toLowerCase());
}

function createMusicAdmission(readMusic) {
  return (req, res, next) => {
    try {
      if (audioFilename(req.path) === null) return next();
      res.setHeader('Cache-Control', 'no-store');
      if (isRemovedMusicPath(readMusic(), req.path)) {
        return res.status(404).json({ error: 'Music track removed' });
      }
    } catch (error) {
      return next(error);
    }
    next();
  };
}

module.exports = { listMusicTracks, songFilename, isRemovedMusicPath, createMusicAdmission };
