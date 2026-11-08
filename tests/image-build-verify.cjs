'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verify } = require('../scripts/image-build-verify.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-verify-'));
const blob = value => ({ blob: crypto.createHash('sha1')
  .update(`blob ${Buffer.byteLength(value)}\0`).update(value).digest('hex') });
try {
  for (const name of ['apps', 'config', 'docs', 'integrations/openclaw', 'lib', 'social', 'migrate', 'public']) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
  }
  const file = path.join(dir, 'public', 'test.js');
  fs.writeFileSync(file, 'original');
  const expected = { 'public/test.js': blob('original') };
  verify(dir, expected);
  fs.writeFileSync(file, 'modified');
  assert.throws(() => verify(dir, expected));
  fs.unlinkSync(file);
  assert.throws(() => verify(dir, expected));
  fs.writeFileSync(file, 'original');
  fs.writeFileSync(path.join(dir, 'integrations/openclaw', 'extra.cjs'), 'extra');
  assert.throws(() => verify(dir, expected));
  console.log('Image source verification positive and negative controls passed');
} finally {
  fs.rmSync(dir, { recursive: true });
}
