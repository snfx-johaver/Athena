'use strict';

const fs = require('fs');
const YAML = require('yaml');

const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const MAX_LIBRARIES = 20;
const MAX_REFERENCES = 30;

function sanitizedReference(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      url.username = '';
      url.password = '';
      url.search = '';
      url.hash = '';
      return url.toString().slice(0, 180);
    } catch {
      return '[invalid URL]';
    }
  }
  return text.replace(/[?#].*$/, '').slice(0, 180);
}

function referenceLabel(value) {
  if (typeof value === 'string') return sanitizedReference(value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  for (const key of ['file', 'folder', 'default', 'url', 'git', 'repo']) {
    if (value[key] !== undefined) {
      const reference = sanitizedReference(value[key]);
      return reference ? `${key}: ${reference.slice(0, 160)}` : null;
    }
  }
  return Object.keys(value).slice(0, 4).join(', ') || null;
}

function referenceList(value) {
  if (!Array.isArray(value)) return [];
  return value.map(referenceLabel).filter(Boolean).slice(0, MAX_REFERENCES);
}

function integrationConfigured(value, secretKeys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Boolean(String(value.url || '').trim()) &&
    secretKeys.some((key) => Boolean(String(value[key] || '').trim()));
}

function summarizeConfig(document) {
  const root = document && typeof document === 'object' && !Array.isArray(document)
    ? document : {};
  const rawLibraries = root.libraries && typeof root.libraries === 'object' &&
    !Array.isArray(root.libraries) ? Object.entries(root.libraries) : [];
  const libraries = rawLibraries.slice(0, MAX_LIBRARIES).map(([name, value]) => {
    const library = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    return {
      name: String(name),
      collectionFiles: referenceList(library.collection_files),
      overlayFiles: referenceList(library.overlay_files),
      operations: library.operations && typeof library.operations === 'object' &&
        !Array.isArray(library.operations) ? Object.keys(library.operations).slice(0, 30) : [],
    };
  });
  return {
    libraries,
    libraryCount: rawLibraries.length,
    librariesTruncated: rawLibraries.length > libraries.length,
    playlistFiles: referenceList(root.playlist_files),
    integrations: {
      plex: integrationConfigured(root.plex, ['token']),
      radarr: integrationConfigured(root.radarr, ['token', 'apikey', 'api_key']),
      sonarr: integrationConfigured(root.sonarr, ['token', 'apikey', 'api_key']),
      tmdb: Boolean(root.tmdb && typeof root.tmdb === 'object' &&
        String(root.tmdb.apikey || root.tmdb.api_key || '').trim()),
    },
    settings: root.settings && typeof root.settings === 'object' &&
      !Array.isArray(root.settings) ? Object.keys(root.settings).slice(0, 40) : [],
  };
}

async function inspectConfig(filePath) {
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) {
      return { available: false, error: 'Kometa config path is not a file' };
    }
    if (stat.size > MAX_CONFIG_BYTES) {
      return { available: false, error: 'Kometa config exceeds the 2 MiB inspection limit' };
    }
    const document = YAML.parseDocument(await fs.promises.readFile(filePath, 'utf8'), {
      prettyErrors: false,
      strict: true,
      uniqueKeys: true,
    });
    if (document.errors.length) {
      const parseError = document.errors[0];
      const location = Array.isArray(parseError.linePos) && parseError.linePos[0]
        ? ` at line ${parseError.linePos[0].line}` : '';
      return {
        available: true,
        valid: false,
        modifiedAt: stat.mtime.toISOString(),
        size: stat.size,
        error: `${parseError.code || 'YAML syntax error'}${location}`,
      };
    }
    return {
      available: true,
      valid: true,
      modifiedAt: stat.mtime.toISOString(),
      size: stat.size,
      ...summarizeConfig(document.toJS()),
    };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return { available: false, error: 'Kometa config is not mounted on this host' };
    }
    throw error;
  }
}

module.exports = {
  MAX_CONFIG_BYTES,
  MAX_LIBRARIES,
  inspectConfig,
  sanitizedReference,
  summarizeConfig,
};
