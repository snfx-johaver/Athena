'use strict';

/**
 * AES-256-GCM encryption/decryption for sensitive settings.
 * Key is derived from SESSION_SECRET env var (or a static fallback for dev).
 */

const crypto = require('crypto');

const ALGO = 'aes-256-gcm';

// --- SECURITY: This key encrypts provider OAuth tokens at rest. It previously
// fell back to a literal committed to this repository, which meant anyone with
// both a database dump and the public repo could decrypt those tokens. In
// production a real secret is now mandatory. Outside production we derive an
// ephemeral per-process key instead: dev data will not survive a restart, which
// is a far smaller problem than a published encryption key. ---
function resolveKeySource() {
  // Precedence is deliberate and must not be swapped: existing tokens were
  // encrypted under SESSION_SECRET, so it has to keep winning or they stop
  // decrypting the moment someone adds an ENCRYPTION_KEY.
  const configured = process.env.SESSION_SECRET || process.env.ENCRYPTION_KEY;
  if (configured && configured.length >= 32) return configured;

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'ENCRYPTION_KEY (or SESSION_SECRET) must be set to at least 32 characters ' +
      'to encrypt stored provider tokens.'
    );
  }
  if (configured) {
    console.warn('[crypto] ENCRYPTION_KEY/SESSION_SECRET is shorter than 32 chars — using an ephemeral key.');
  } else {
    console.warn('[crypto] No ENCRYPTION_KEY/SESSION_SECRET set — using an ephemeral key. Stored tokens will not decrypt after a restart.');
  }
  return crypto.randomBytes(48).toString('hex');
}

const KEY_SOURCE = resolveKeySource();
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
