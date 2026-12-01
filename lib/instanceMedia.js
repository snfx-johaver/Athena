'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const uploadsMount = require('./uploadsMount');
const { MAX_WAKE_MODEL_BYTES, inspectWakeModel } = require('./wakeModel');

const MAX_ICON_BYTES = 5 * 1024 * 1024;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_MODEL_BYTES = 50 * 1024 * 1024;
const INSTANCE_ASSET_NAME = /^instance-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(?:glb|png|jpg|webp)$/;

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

function validModel(buffer) {
  if (buffer.length < 20 || buffer.toString('ascii', 0, 4) !== 'glTF'
    || buffer.readUInt32LE(4) !== 2 || buffer.readUInt32LE(8) !== buffer.length) return false;
  let offset = 12;
  let document;
  while (offset < buffer.length) {
    if (offset + 8 > buffer.length) return false;
    const length = buffer.readUInt32LE(offset);
    const type = buffer.readUInt32LE(offset + 4);
    if (length % 4 || offset + 8 + length > buffer.length) return false;
    if (offset === 12) {
      if (type !== 0x4e4f534a) return false;
      try { document = JSON.parse(buffer.toString('utf8', offset + 8, offset + 8 + length)); }
      catch { return false; }
    } else if (type !== 0x004e4942) return false;
    offset += 8 + length;
  }
  function embedded(value) {
    const pending = [value];
    while (pending.length) {
      const item = pending.pop();
      if (!item || typeof item !== 'object') continue;
      for (const [key, child] of Object.entries(item)) {
        if (key === 'uri') {
          if (typeof child !== 'string' || !child.startsWith('data:')) return false;
        } else if (child && typeof child === 'object') pending.push(child);
      }
    }
    return true;
  }
  return document?.asset?.version === '2.0'
    && Array.isArray(document.meshes) && document.meshes.length > 0
    && Array.isArray(document.scenes) && document.scenes.length > 0 && embedded(document);
}

function listUploadedAssets(uploadsDir, kind) {
  const directory = path.join(uploadsDir, kind === 'navigation' ? 'agents' : kind === 'model' ? 'models' : 'textures');
  try {
    return fs.readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isFile() && INSTANCE_ASSET_NAME.test(entry.name)
        && (kind === 'model' ? /\.glb$/.test(entry.name) : /\.(png|jpg|webp)$/.test(entry.name)))
      .map(entry => entry.name).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function validateUpload(buffer, kind, mimeType, filename = '') {
  if (!Buffer.isBuffer(buffer)) throw new UploadValidationError('Upload body is required');
  const maxBytes = kind === 'icon' || kind === 'texture' || kind === 'navigation' ? MAX_ICON_BYTES
    : kind === 'music' ? MAX_AUDIO_BYTES : kind === 'model' ? MAX_MODEL_BYTES
      : kind === 'wake' ? MAX_WAKE_MODEL_BYTES : 0;
  if (!maxBytes) throw new UploadValidationError('Unsupported upload category');
  if (buffer.length === 0) throw new UploadValidationError('Upload is empty');
  if (buffer.length > maxBytes) {
    throw new UploadValidationError(`File exceeds the ${Math.floor(maxBytes / 1024 / 1024)} MB limit`, 413);
  }

  if (kind === 'wake') {
    if (path.extname(filename).toLowerCase() !== '.onnx') {
      throw new UploadValidationError('Wake models must be ONNX files');
    }
    try { inspectWakeModel(buffer); } catch (error) {
      if (error.status !== 400) throw error;
      throw new UploadValidationError(error.message);
    }
    return { extension: '.onnx', mimeType: 'application/octet-stream' };
  }
  if (kind === 'model') {
    if (path.extname(filename).toLowerCase() !== '.glb' || !validModel(buffer)) {
      throw new UploadValidationError('Model must be a self-contained GLB 2.0 file with no external resources');
    }
    return { extension: '.glb', mimeType: 'model/gltf-binary' };
  }
  let mime = String(mimeType || '').trim().toLowerCase().split(';')[0];
  if (!mime && kind === 'music') mime = inferAudioMime(filename);
  const isImage = kind === 'icon' || kind === 'texture' || kind === 'navigation';
  if (!mime && kind === 'texture') {
    mime = Object.entries(IMAGE_TYPES).find(([, ext]) =>
      ext === path.extname(filename).toLowerCase().replace('.jpeg', '.jpg'))?.[0] || '';
  }
  const extensions = isImage ? IMAGE_TYPES : AUDIO_TYPES;
  const extension = extensions[mime];
  if (!extension) throw new UploadValidationError(`Unsupported ${kind} media type`);
  const signatureValid = isImage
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
  const subdirectory = { icon: 'identity', music: 'music', model: 'models', texture: 'textures', navigation: 'agents', wake: 'wake' }[kind];
  const targetDirectory = path.join(uploadsDir, subdirectory);
  fs.mkdirSync(targetDirectory, { recursive: true });

  const id = crypto.randomUUID();
  const filename = `${kind === 'model' || kind === 'texture' || kind === 'navigation' ? 'instance-' : ''}${id}${extension}`;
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
    url: kind === 'navigation' ? `/images/agents/${filename}` : `/uploads/${subdirectory}/${filename}`,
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
  MAX_MODEL_BYTES,
  INSTANCE_ASSET_NAME,
  UploadValidationError,
  inferAudioMime,
  persistUpload,
  removePersistedUpload,
  safeDisplayName,
  validateUpload,
  listUploadedAssets,
};
