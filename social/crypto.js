'use strict';

/**
 * AES-256-GCM encryption/decryption for sensitive settings.
 * Key is derived from SESSION_SECRET env var (or a static fallback for dev).
 */

const crypto = require('crypto');

const ALGO = 'aes-256-gcm';
const KEY_SOURCE = process.env.SESSION_SECRET || process.env.ENCRYPTION_KEY || 'snfx-dev-key-change-in-production';
// Derive a stable 32-byte key from the source
const KEY = crypto.createHash('sha256').update(KEY_SOURCE).digest();

function encrypt(plaintext) {
  if (!plaintext) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, KEY, iv);
  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const tag = cipher.getAuthTag().toString('hex');
  // Format: iv:tag:ciphertext
  return `enc:${iv.toString('hex')}:${tag}:${encrypted}`;
}

function decrypt(ciphertext) {
  if (!ciphertext || !ciphertext.startsWith('enc:')) return ciphertext; // Not encrypted (legacy plaintext)
  const parts = ciphertext.split(':');
  if (parts.length !== 4) return ciphertext;
  try {
    const [, ivHex, tagHex, encrypted] = parts;
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const decipher = crypto.createDecipheriv(ALGO, KEY, iv);
    decipher.setAuthTag(tag);
    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch (err) {
    console.warn('[Crypto] Decryption failed (key mismatch?) — returning empty string');
    return '';
  }
}

function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith('enc:');
}

module.exports = { encrypt, decrypt, isEncrypted };
