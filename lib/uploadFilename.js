'use strict';

const path = require('path');

const ALLOWED_UPLOAD_EXTENSIONS = Object.freeze([
  '.jpg', '.jpeg', '.png', '.gif', '.webp',
  '.mp4', '.webm', '.ogg', '.mov',
]);

const ALLOWED_UPLOAD_EXTENSION_SET = new Set(ALLOWED_UPLOAD_EXTENSIONS);

function uploadExtension(filename) {
  if (typeof filename !== 'string' || filename.length === 0 || filename.length > 255) {
    return null;
  }
  if (filename === '.' || filename === '..' ||
      filename.includes('\0') || /[\x00-\x1f\x7f]/.test(filename) ||
      filename.includes('/') || filename.includes('\\') ||
      path.basename(filename) !== filename) {
    return null;
  }

  const ext = path.extname(filename).toLowerCase();
  return ALLOWED_UPLOAD_EXTENSION_SET.has(ext) ? ext : null;
}

function sanitiseUploadFilename(filename, ext) {
  const safe = filename.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  return safe.endsWith(ext) ? safe : `upload${ext}`;
}

module.exports = {
  ALLOWED_UPLOAD_EXTENSIONS,
  uploadExtension,
  sanitiseUploadFilename,
};
