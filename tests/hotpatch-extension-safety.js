'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  ALLOWED_UPLOAD_EXTENSIONS,
  uploadExtension,
  sanitiseUploadFilename,
} = require('../lib/uploadFilename');
const { isHotPatchSignature } = require('../scripts/deploy-drift');

const root = path.resolve(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const drift = fs.readFileSync(path.join(root, 'scripts', 'deploy-drift.js'), 'utf8');

function check(name, fn) {
  try {
    fn();
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    console.error(`  \u2717 ${name}\n      ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('\nhotpatch and upload extension safety\n' + '\u2500'.repeat(52));

check('the upload allow-list is non-empty and explicit', () => {
  assert.ok(ALLOWED_UPLOAD_EXTENSIONS.length >= 5);
  assert.deepEqual([...ALLOWED_UPLOAD_EXTENSIONS].sort(), [
    '.gif', '.jpeg', '.jpg', '.mov', '.mp4', '.ogg', '.png', '.webm', '.webp',
  ]);
});

for (const filename of ['photo.PNG', 'clip.MP4', 'audio.ogg']) {
  check(`${filename} is accepted case-insensitively`, () => {
    assert.equal(uploadExtension(filename), path.extname(filename).toLowerCase());
  });
}

for (const filename of [
  '../payload.png', '..\\payload.png', '/tmp/payload.png', 'C:\\tmp\\payload.png',
  'photo.png/../../server.js', 'photo.png\0', 'photo.png\n', '.env', 'Dockerfile',
  'payload.svg', 'payload.js', 'payload.node', 'payload.wasm', 'payload.exe',
  'payload.dll', 'payload.so', 'payload.bin', 'payload',
]) {
  check(`rejects unsafe filename ${JSON.stringify(filename)}`, () => {
    assert.equal(uploadExtension(filename), null);
  });
}

check('sanitisation cannot change the approved extension', () => {
  assert.equal(sanitiseUploadFilename('holiday photo.png', '.png'), 'holiday_photo.png');
  assert.equal(sanitiseUploadFilename('odd.name.png', '.png'), 'odd.name.png');
  assert.equal(sanitiseUploadFilename('wrong.jpg', '.png'), 'upload.png');
});

for (const filename of [
  'x.wasm', 'x.node', 'x.so', 'x.dll', 'x.exe', 'x.bin', 'x.yml',
  'x.env', 'Dockerfile', 'run',
]) {
  check(`reports hot-patch ${filename}`, () => {
    assert.equal(isHotPatchSignature(filename), true);
  });
}

check('keeps demonstrably inert runtime files quiet', () => {
  for (const filename of ['logo.png', 'font.woff2', 'scene.glb', 'app.js.map', 'x.log']) {
    assert.equal(isHotPatchSignature(filename), false, filename);
  }
});

check('server uses the shared raw filename validator', () => {
  assert.match(server, /uploadExtension\(filename\)/);
  assert.doesNotMatch(server, /const allowed = \[/);
});

check('drift detector uses inert-by-exception without generic binaries', () => {
  assert.match(drift, /const INERT_EXT = new Set/);
  assert.doesNotMatch(drift, /'\.bin'/);
});

if (process.exitCode) process.exit(process.exitCode);
