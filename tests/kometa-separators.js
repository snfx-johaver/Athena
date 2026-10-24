'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PNG } = require('pngjs');
const separators = require('../lib/kometaSeparators');

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

function png(width = 200, height = 300, rgba = [40, 100, 180, 255]) {
  const image = new PNG({ width, height });
  for (let i = 0; i < image.data.length; i += 4) {
    image.data[i] = rgba[0];
    image.data[i + 1] = rgba[1];
    image.data[i + 2] = rgba[2];
    image.data[i + 3] = rgba[3];
  }
  return PNG.sync.write(image);
}

async function main() {
  console.log('\nkometa separator posters\n' + '─'.repeat(52));

  await check('PNG validation checks signature, decoding, trailing data, limits, and dimensions', async () => {
    assert.deepStrictEqual(separators.inspectPng(png()), { width: 200, height: 300 });
    assert.throws(() => separators.inspectPng(Buffer.from('not png')), /valid PNG signature/);
    assert.throws(() => separators.inspectPng(Buffer.concat([png(), Buffer.from('polyglot')])), /trailing PNG data/);
    assert.throws(() => separators.inspectPng(png(20, 20)), /dimensions must be/);
    assert.throws(() => separators.inspectPng(Buffer.alloc(separators.MAX_BYTES + 1)), /5 MiB/);
  });

  await check('only existing direct-child PNG basenames resolve', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'snfx-separators-'));
    try {
      await fs.promises.writeFile(path.join(root, 'Action.png'), png());
      await fs.promises.writeFile(path.join(root, 'notes.txt'), 'no');
      assert.strictEqual(path.basename(await separators.resolveExistingAsset(root, 'Action.png')), 'Action.png');
      await assert.rejects(() => separators.resolveExistingAsset(root, '../Action.png'), /Unknown separator/);
      await assert.rejects(() => separators.resolveExistingAsset(root, 'New.png'), /ENOENT|Unknown separator/);
      const listed = await separators.list(root);
      assert.strictEqual(listed.configured, true);
      assert.strictEqual(listed.count, 1);
      assert.strictEqual(listed.assets[0].sha256, separators.sha256(await fs.promises.readFile(path.join(root, 'Action.png'))));
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  await check('replacement rejects stale hashes and dimension changes, snapshots, and leaves no temp file', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'snfx-separators-'));
    const history = path.join(root, 'history');
    try {
      const file = path.join(root, 'Drama.png');
      const before = png(240, 360, [20, 20, 20, 255]);
      const after = png(240, 360, [200, 40, 40, 255]);
      await fs.promises.writeFile(file, before);
      await assert.rejects(
        () => separators.replace(root, history, 'Drama.png', after, '0'.repeat(64)),
        /changed on disk/
      );
      await assert.rejects(
        () => separators.replace(root, history, 'Drama.png', png(241, 360), separators.sha256(before)),
        /must match/
      );
      const result = await separators.replace(
        root, history, 'Drama.png', after, separators.sha256(before)
      );
      assert.strictEqual(result.sha256, separators.sha256(after));
      assert.deepStrictEqual(await fs.promises.readFile(file), after);
      assert.deepStrictEqual(await fs.promises.readFile(result.snapshot), before);
      assert.deepStrictEqual(
        (await fs.promises.readdir(root)).filter((name) => name.endsWith('.tmp')),
        []
      );
    } finally {
      await fs.promises.rm(root, { recursive: true, force: true });
    }
  });

  await check('server and compose preserve auth, CSRF, dedicated rw mount, and no-cache previews', async () => {
    const server = await fs.promises.readFile(path.join(__dirname, '..', 'server.js'), 'utf8');
    const compose = await fs.promises.readFile(path.join(__dirname, '..', 'docker-compose.legacy.yml'), 'utf8');
    assert.match(server, /app\.get\('\/api\/kometa\/separators', requireAuth/);
    assert.match(server, /app\.get\('\/api\/kometa\/separators\/:filename', requireAuth/);
    assert.match(server, /app\.put\(\s*'\/api\/kometa\/separators\/:filename',\s*requireAuth,\s*verifyCsrf/);
    assert.match(server, /Cache-Control', 'no-store/);
    assert.match(compose, /\$\{KOMETA_SEPARATOR_DIR:[^}]+\}:\/app\/kometa\/separator-posters:rw/);
    const webService = compose.split(/^  kometa-runner:/m)[0];
    assert.doesNotMatch(webService, /\/var\/run\/docker\.sock/);
  });

  console.log(`\npassed ${passed}   failed 0\n`);
}

main().catch((error) => {
  console.error(`  ✗ ${error.stack || error.message}`);
  process.exit(1);
});
