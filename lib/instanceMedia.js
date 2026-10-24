'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const uploadsMount = require('./uploadsMount');

const MAX_ICON_BYTES = 5 * 1024 * 1024;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

const IMAGE_TYPES = Object.freeze({
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
});

const AUDIO_TYPES = Object.freeze({
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/webm': '.webm',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/aacp': '.aac',
});

const EXTENSION_TYPES = Object.freeze({
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
});

class UploadValidationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'UploadValidationError';
    this.status = status;
  }
}

function matches(buffer, offset, signature) {
  return buffer.length >= offset + signature.length
    && signature.every((byte, index) => buffer[offset + index] === byte);
}

function validImageSignature(ext, buffer) {
  if (ext === '.png') return matches(buffer, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (ext === '.jpg') return matches(buffer, 0, [0xff, 0xd8, 0xff]);
  return ext === '.webp'
    && matches(buffer, 0, [0x52, 0x49, 0x46, 0x46])
    && buffer.length >= 12
    && buffer.toString('ascii', 8, 12) === 'WEBP';
}

function validAudioSignature(ext, buffer) {
  if (ext === '.mp3') {
    return buffer.length >= 4
      && (matches(buffer, 0, [0x49, 0x44, 0x33])
        || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0 && (buffer[1] & 0x06) !== 0));
  }
  if (ext === '.wav') {
    return matches(buffer, 0, [0x52, 0x49, 0x46, 0x46])
      && buffer.length >= 12
      && buffer.toString('ascii', 8, 12) === 'WAVE';
  }
  if (ext === '.ogg') return matches(buffer, 0, [0x4f, 0x67, 0x67, 0x53]);
  if (ext === '.webm') return matches(buffer, 0, [0x1a, 0x45, 0xdf, 0xa3]);
  if (ext === '.m4a') return matches(buffer, 4, [0x66, 0x74, 0x79, 0x70]);
  return ext === '.aac'
    && buffer.length >= 2
    && buffer[0] === 0xff
    && (buffer[1] & 0xf6) === 0xf0;
}

function inferAudioMime(filename) {
  const extension = path.extname(String(filename || '')).toLowerCase();
  return EXTENSION_TYPES[extension] || '';
}

function validateUpload(buffer, kind, mimeType, filename = '') {
  if (!Buffer.isBuffer(buffer)) throw new UploadValidationError('Upload body is required');
  const maxBytes = kind === 'icon' ? MAX_ICON_BYTES : kind === 'music' ? MAX_AUDIO_BYTES : 0;
  if (!maxBytes) throw new UploadValidationError('Unsupported upload category');
  if (buffer.length === 0) throw new UploadValidationError('Upload is empty');
  if (buffer.length > maxBytes) {
    throw new UploadValidationError(`File exceeds the ${Math.floor(maxBytes / 1024 / 1024)} MB limit`, 413);
  }

  let mime = String(mimeType || '').trim().toLowerCase().split(';')[0];
  if (!mime && kind === 'music') mime = inferAudioMime(filename);
  const extensions = kind === 'icon' ? IMAGE_TYPES : AUDIO_TYPES;
  const extension = extensions[mime];
  if (!extension) throw new UploadValidationError(`Unsupported ${kind} media type`);
  const signatureValid = kind === 'icon'
    ? validImageSignature(extension, buffer)
    : validAudioSignature(extension, buffer);
  if (!signatureValid) throw new UploadValidationError('File content does not match its media type');
  return { extension, mimeType: mime };
}

function safeDisplayName(value, fallback) {
  const cleaned = String(value || '')
    .replace(/[\\/\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

function syncDirectory(directory) {
  let fd;
  try {
    fd = fs.openSync(directory, 'r');
    fs.fsyncSync(fd);
  } catch (error) {
    if (!['EPERM', 'EISDIR', 'EACCES', 'EBADF', 'EINVAL'].includes(error.code)) throw error;
  } finally {
    if (fd != null) {
      try { fs.closeSync(fd); } catch { /* close is best-effort after fsync */ }
    }
  }
}

function persistUpload(options = {}) {
  const uploadsDir = path.resolve(options.uploadsDir || '');
  if (!options.uploadsDir) throw new TypeError('An uploads directory is required');
  const mountCheck = options.mountCheck || uploadsMount.check;
  const mount = mountCheck(uploadsDir);
  if (!mount || mount.ok !== true) {
    const error = new Error('Uploads are unavailable because durable storage is not verified');
    error.status = 503;
    error.mount = mount;
    throw error;
  }

  const kind = options.kind;
  const { extension, mimeType } = validateUpload(
    options.buffer,
    kind,
    options.mimeType,
    options.filename,
  );
  const subdirectory = kind === 'icon' ? 'identity' : 'music';
  const targetDirectory = path.join(uploadsDir, subdirectory);
  fs.mkdirSync(targetDirectory, { recursive: true });

  const id = crypto.randomUUID();
  const filename = `${id}${extension}`;
  const filePath = path.join(targetDirectory, filename);
  const relative = path.relative(uploadsDir, filePath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Generated upload path escaped its storage directory');
  }

  let fd = null;
  try {
    fs.writeFileSync(filePath, options.buffer, { flag: 'wx' });
    fd = fs.openSync(filePath, 'r+');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    syncDirectory(targetDirectory);
    const size = fs.statSync(filePath).size;
    if (size !== options.buffer.length) throw new Error(`Short write: ${size} of ${options.buffer.length} bytes`);
  } catch (error) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* close is best-effort after write failure */ }
    }
    try { fs.unlinkSync(filePath); } catch { /* remove partial output if it exists */ }
    throw error;
  }

  return {
    id: filename,
    title: kind === 'music' ? safeDisplayName(options.filename, filename) : '',
    mimeType,
    size: options.buffer.length,
    url: `/uploads/${subdirectory}/${filename}`,
    path: filePath,
  };
}

function removePersistedUpload(filePath, uploadsDir) {
  const root = path.resolve(uploadsDir);
  const resolved = path.resolve(filePath);
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Refusing to remove a file outside instance uploads');
  }
  fs.unlinkSync(resolved);
  syncDirectory(path.dirname(resolved));
}

module.exports = {
  AUDIO_TYPES,
  EXTENSION_TYPES,
  IMAGE_TYPES,
  MAX_AUDIO_BYTES,
  MAX_ICON_BYTES,
  UploadValidationError,
  inferAudioMime,
  persistUpload,
  removePersistedUpload,
  safeDisplayName,
  validateUpload,
};
