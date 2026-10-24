#!/usr/bin/env node
'use strict';

// Explicit opt-in integration: disposable Linux Docker resources only. No live .env or production paths.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { command, createDockerDriver, createHostUpdater } = require('./athena-host');
const { generateInstall } = require('./athena-install');
const { enqueue, readJson } = require('../lib/updateSpool');
const { product, validateManifest } = require('../lib/platformRelease');

async function port() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const value = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return value;
}
async function main() {
  if (process.platform !== 'linux' || process.getuid() !== 0 || process.argv[2] !== '--disposable-docker') {
    throw new Error('Requires Linux root, Docker Compose and explicit --disposable-docker; never run against an existing installation');
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-lifecycle-'));
  const root = path.join(work, 'instance'), id = crypto.randomBytes(6).toString('hex');
  const registryPort = await port(), appPort = await port();
  const registry = `athena-lifecycle-registry-${id}`;
  const project = `athena-test-${id}`;
  const repository = `127.0.0.1:${registryPort}/athena/app`;
  const baseTag = `athena-lifecycle-base:${id}`;
  const version = product.version.split('.').map(Number);
  version[2]++;
  const nextVersion = version.join('.');
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const trust = { url: 'https://release-fixture.example.test/stable.json', repository,
    publicKey: publicKey.export({ format: 'pem', type: 'spki' }) };
  const tags = [];
  let compose;
  try {
    command('docker', ['info']);
    command('docker', ['run', '-d', '--name', registry, '-p', `127.0.0.1:${registryPort}:5000`, 'registry:2.8.3']);
    command('docker', ['build', '-t', baseTag, path.join(__dirname, '..')], { timeout: 1200000 });
    async function image(label, imageVersion, broken = false) {
      const context = path.join(work, label); fs.mkdirSync(context);
      const dockerfile = [
        `FROM ${baseTag}`, 'USER root',
        `RUN node -e "const fs=require('fs');const p=require('/app/package.json');p.version='${imageVersion}';fs.writeFileSync('/app/package.json',JSON.stringify(p))"`,
        ...(broken ? ['RUN printf "process.exit(41);\\n" > /app/migrate/platform.js'] : []),
        'USER snfx', '',
      ].join('\n');
      fs.writeFileSync(path.join(context, 'Dockerfile'), dockerfile);
      const tag = `${repository}:${label}`;
      tags.push(tag);
      command('docker', ['build', '-t', tag, context], { timeout: 300000 });
      command('docker', ['push', tag], { timeout: 300000 });
      const digests = JSON.parse(command('docker', ['image', 'inspect', '--format', '{{json .RepoDigests}}', tag]));
      const pinned = digests.find(d => d.startsWith(`${repository}@sha256:`));
      assert.ok(pinned, 'Registry must return an immutable digest');
      const release = { schemaVersion: 1, version: imageVersion, minimumVersion: product.version,
        image: pinned, migrationRequired: true, notes: 'Disposable integration fixture, never a public release',
        publishedAt: new Date().toISOString(), warnings: [] };
      return validateManifest({ release, signature: crypto.sign(null, Buffer.from(JSON.stringify(release)), privateKey).toString('base64') }, trust);
    }
    const initial = await image('initial', product.version);
    const next = await image('next', nextVersion);
    const failed = await image('failed', nextVersion, true);
    generateInstall({ root, trust, release: initial, port: appPort });
    const config = readJson(path.join(root, 'host.json'));
    config.project = project;
    compose = (...args) => command('docker', ['compose', '--project-name', project, '--project-directory', root,
      '-f', path.join(root, 'compose.yaml'), '-f', path.join(root, 'active-image.json'), ...args]);
    const uid = Number(command('docker', ['run', '--rm', '--entrypoint', 'id', initial.image, '-u']));
    const gid = Number(command('docker', ['run', '--rm', '--entrypoint', 'id', initial.image, '-g']));
    for (const rel of ['state/data', 'state/uploads', 'state/config', 'state/custom', 'requests',
      'state/data/content.json', 'state/data/settings.json']) fs.chownSync(path.join(root, rel), uid, gid);
    compose('up', '-d', '--wait', 'db', 'redis');
    compose('run', '--rm', '--no-deps', '--entrypoint', 'node', 'app', 'migrate/platform.js');
    compose('up', '-d', '--wait', 'app');
    const driver = createDockerDriver(config);
    await driver.health(product.version);
    assert.equal(compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena', '-Atc', 'SELECT count(*) FROM frost_boards'), '0');
    assert.equal(compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena', '-Atc', 'SELECT count(*) FROM blog_posts'), '0');
    compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena', '-v', 'ON_ERROR_STOP=1', '-c',
      "CREATE TABLE lifecycle_probe (value text PRIMARY KEY); INSERT INTO lifecycle_probe VALUES ('instance-owned');");
    const tracked = ['state/data/content.json', 'state/data/settings.json', 'state/secrets/runtime.env'];
    fs.writeFileSync(path.join(root, 'state/uploads', 'keep.txt'), 'uploaded asset');
    tracked.push('state/uploads/keep.txt');
    const before = tracked.map(f => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex'));
    function persistence() {
      assert.equal(compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena', '-Atc', 'SELECT value FROM lifecycle_probe'), 'instance-owned');
      assert.deepEqual(tracked.map(f => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex')), before);
    }
    const updater = createHostUpdater(config, driver, async () => next);
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(root, 'requests') }, next);
    await updater.tick();
    assert.equal(readJson(path.join(root, 'status', 'operation.json')).state, 'succeeded');
    persistence();
    const checkpoint = readJson(path.join(root, 'status', 'operation.json')).checkpoint;
    compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena', '-v', 'ON_ERROR_STOP=1', '-c',
      "CREATE TABLE lifecycle_newer_only (value text); INSERT INTO lifecycle_newer_only VALUES ('introduced after checkpoint');");
    await updater.restore(checkpoint);
    await driver.health(product.version);
    persistence();
    assert.equal(compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena', '-Atc',
      "SELECT (to_regclass('public.lifecycle_newer_only') IS NULL)::text"), 'true',
    'A full checkpoint restore must remove tables introduced after the checkpoint');
    const broken = createHostUpdater(config, driver, async () => failed);
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(root, 'requests') }, failed);
    await assert.rejects(broken.tick(), /docker failed/);
    assert.equal(readJson(path.join(root, 'status', 'operation.json')).state, 'rolled_back');
    await driver.health(product.version);
    persistence();
    console.log('Verified real Docker: clean install (no personal/council content), update, full named restore, failed migration rollback, DB/config/asset/secret persistence.');
  } finally {
    // Only exact unique resources created above; never prune shared Docker resources.
    let cleanupFailed = false;
    if (compose) {
      try { compose('down', '--volumes'); } catch { cleanupFailed = true; }
    }
    try { command('docker', ['rm', '-f', registry]); } catch { cleanupFailed = true; }
    for (const tag of [...tags, baseTag]) {
      try { command('docker', ['image', 'rm', tag]); } catch { cleanupFailed = true; }
    }
    if (cleanupFailed) {
      console.error(`Disposable cleanup incomplete; inspect only ${work} and resources suffixed ${id}`);
      process.exitCode = 1;
    }
    else fs.rmSync(work, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(`Lifecycle integration failed: ${e.message}`); process.exitCode = 1; });
