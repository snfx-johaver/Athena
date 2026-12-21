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

async function waitRegistry(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastFailure = 'not attempted';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { redirect: 'error',
        signal: AbortSignal.timeout(Math.max(1, Math.min(2000, deadline - Date.now()))) });
      const body = await response.text();
      if (response.status === 200
          && response.headers.get('docker-distribution-api-version') === 'registry/2.0'
          && body.trim() === '{}') return;
      lastFailure = `unexpected response (${response.status})`;
    } catch {
      lastFailure = 'request failed or timed out';
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(250, Math.max(0, deadline - Date.now()))));
  }
  throw new Error(`Registry readiness deadline exceeded: ${lastFailure}`);
}

function instrumentDriver(driver, stage, failed = value => console.error(`Lifecycle failed stage: ${value}`)) {
  for (const name of ['validateConfig', 'preflight', 'pull', 'stop', 'backup', 'snapshot',
    'migrate', 'start', 'health', 'restore', 'select']) {
    const method = driver[name];
    driver[name] = function (...args) {
      const phase = `driver-${name}`;
      stage(phase);
      try {
        const result = method.apply(this, args);
        if (result && typeof result.then === 'function') {
          return result.catch(error => { failed(phase); throw error; });
        }
        return result;
      } catch (error) {
        failed(phase);
        throw error;
      }
    };
  }
  return driver;
}

// Runs inside the actual image; only a digest, never settings or credentials, leaves the container.
async function settingsProbe(seed) {
  const { Pool } = require('pg');
  const { encrypt, decrypt, isEncrypted } = require('/app/social/crypto');
  const { createHash, createHmac } = require('node:crypto');
  const pool = new Pool({ host: process.env.PG_HOST, port: Number(process.env.PG_PORT),
    database: process.env.PG_DATABASE, user: process.env.PG_USER, password: process.env.PG_PASSWORD });
  const canary = createHmac('sha256', process.env.SESSION_SECRET)
    .update('ATHENA disposable lifecycle credential').digest('hex');
  const query = `SELECT scope, setting_key, value FROM instance_settings
    WHERE (scope='system' AND setting_key IN ('settings','identity','design','music'))
      OR (scope='secrets' AND setting_key='integrations') ORDER BY scope, setting_key`;
  try {
    if (seed) {
      const initial = (await pool.query(query)).rows;
      const identity = initial.find(row => row.scope === 'system' && row.setting_key === 'identity')?.value;
      if (initial.filter(row => row.scope === 'system').length !== 4
          || identity?.systemName !== 'Athena' || identity?.assistantName !== 'Frost'
          || identity?.userDisplayName !== '') throw new Error('Fresh PG settings/identity defaults missing');
      await pool.query(`UPDATE instance_settings SET value=value || $1::jsonb
        WHERE scope='system' AND setting_key='settings'`,
      [JSON.stringify({ siteName: 'Lifecycle PG instance', siteTagline: 'Authoritative database fixture' })]);
      await pool.query(`UPDATE instance_settings SET value=value || $1::jsonb
        WHERE scope='system' AND setting_key='identity'`,
      [JSON.stringify({ systemName: 'Lifecycle PG instance', subtitle: 'Authoritative database fixture',
        assistantName: 'Lifecycle assistant', userDisplayName: 'Lifecycle operator' })]);
      await pool.query(`INSERT INTO instance_settings(scope,setting_key,value) VALUES ('secrets','integrations',$1::jsonb)
        ON CONFLICT(scope,setting_key) DO UPDATE SET value=instance_settings.value || EXCLUDED.value`,
      [JSON.stringify({ openaiApiKey: encrypt(canary) })]);
    }
    const rows = (await pool.query(query)).rows;
    const secret = rows.find(row => row.scope === 'secrets')?.value?.openaiApiKey;
    if (rows.length !== 5 || !isEncrypted(secret) || decrypt(secret) !== canary) {
      throw new Error('Authoritative settings rows or encrypted credential did not survive');
    }
    process.stdout.write(createHash('sha256').update(JSON.stringify(rows)).digest('hex'));
  } finally {
    await pool.end();
  }
}

async function failingMigration() {
  const { Pool } = require('pg');
  const pool = new Pool({ host: process.env.PG_HOST, port: Number(process.env.PG_PORT),
    database: process.env.PG_DATABASE, user: process.env.PG_USER, password: process.env.PG_PASSWORD });
  try {
    const result = await pool.query("UPDATE instance_settings SET value='{}'::jsonb WHERE scope IN ('system','secrets')");
    if (result.rowCount < 5) throw new Error('Failure fixture did not alter the authoritative rows');
  } finally {
    await pool.end();
  }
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
  let phase = 'initializing';
  const stage = value => { phase = value; console.log(`Lifecycle stage: ${value}`); };
  try {
    stage('docker-info');
    command('docker', ['info']);
    stage('registry-start');
    command('docker', ['run', '-d', '--name', registry, '-p', `127.0.0.1:${registryPort}:5000`, 'registry:2.8.3']);
    stage('registry-readiness');
    await waitRegistry(`http://127.0.0.1:${registryPort}/v2/`);
    stage('base-image-build');
    command('docker', ['build', '-t', baseTag, path.join(__dirname, '..')], { timeout: 1200000 });
    async function image(label, imageVersion, broken = false) {
      const context = path.join(work, label); fs.mkdirSync(context);
      if (broken) fs.writeFileSync(path.join(context, 'failing-migration.js'),
        `(${failingMigration.toString()})().then(() => process.exit(41)).catch(() => process.exit(42));\n`);
      const dockerfile = [
        `FROM ${baseTag}`, 'USER root',
        `RUN node -e "const fs=require('fs');const p=require('/app/package.json');p.version='${imageVersion}';fs.writeFileSync('/app/package.json',JSON.stringify(p))"`,
        ...(broken ? ['COPY --chmod=644 failing-migration.js /app/migrate/platform.js'] : []),
        'USER snfx', '',
      ].join('\n');
      fs.writeFileSync(path.join(context, 'Dockerfile'), dockerfile);
      const tag = `${repository}:${label}`;
      tags.push(tag);
      stage(`image-${label}-build`);
      command('docker', ['build', '-t', tag, context], { timeout: 300000 });
      stage(`image-${label}-push`);
      command('docker', ['push', tag], { timeout: 300000 });
      stage(`image-${label}-inspect`);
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
    stage('install-artifacts');
    generateInstall({ root, trust, release: initial, port: appPort });
    const config = readJson(path.join(root, 'host.json'));
    config.project = project;
    compose = (...args) => command('docker', ['compose', '--project-name', project, '--project-directory', root,
      '-f', path.join(root, 'compose.yaml'), '-f', path.join(root, 'active-image.json'), ...args]);
    stage('install-image-user');
    const uid = Number(command('docker', ['run', '--rm', '--entrypoint', 'id', initial.image, '-u']));
    const gid = Number(command('docker', ['run', '--rm', '--entrypoint', 'id', initial.image, '-g']));
    for (const rel of ['state/data', 'state/uploads', 'state/config', 'state/custom', 'requests',
      'state/data/content.json']) fs.chownSync(path.join(root, rel), uid, gid);
    stage('install-database-cache');
    compose('up', '-d', '--wait', 'db', 'redis');
    stage('install-schema-migration');
    compose('run', '--rm', '--no-deps', '--entrypoint', 'node', 'app', 'migrate/platform.js');
    stage('install-app-start');
    compose('up', '-d', '--wait', 'app');
    const driver = instrumentDriver(createDockerDriver(config), stage);
    stage('install-health');
    await driver.health(product.version);
    stage('install-fixtures');
    assert.equal(fs.existsSync(path.join(root, 'state/data/settings.json')), false,
      'Fresh PG-backed startup must not create a legacy settings file');
    assert.equal(compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena', '-Atc', 'SELECT count(*) FROM frost_boards'), '0');
    assert.equal(compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena', '-Atc', 'SELECT count(*) FROM blog_posts'), '0');
    compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena', '-v', 'ON_ERROR_STOP=1', '-c',
      "CREATE TABLE lifecycle_probe (value text PRIMARY KEY); INSERT INTO lifecycle_probe VALUES ('instance-owned');");
    const probe = seed => compose('exec', '-T', 'app', 'node', '-e',
      `(${settingsProbe.toString()})(${seed}).catch(() => { console.error('PG settings probe failed'); process.exitCode=1; });`);
    const settingsBefore = probe(true);
    assert.match(settingsBefore, /^[a-f0-9]{64}$/, 'PG probe must emit an actual row digest');
    // A stale import source must never win over the now-authoritative database after restart.
    fs.writeFileSync(path.join(root, 'state/data/settings.json'),
      JSON.stringify({ siteName: 'Stale JSON must not win', siteTagline: 'Not authoritative' }), { mode: 0o644 });
    fs.chownSync(path.join(root, 'state/data/settings.json'), uid, gid);
    const tracked = ['state/data/content.json', 'state/data/settings.json', 'state/secrets/runtime.env'];
    fs.writeFileSync(path.join(root, 'state/uploads', 'keep.txt'), 'uploaded asset');
    tracked.push('state/uploads/keep.txt');
    const before = tracked.map(f => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex'));
    function persistence() {
      assert.equal(probe(false), settingsBefore,
        'Exact JSON for settings, identity, design, music and encrypted integrations must survive');
      assert.equal(compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena', '-Atc', 'SELECT value FROM lifecycle_probe'), 'instance-owned');
      assert.deepEqual(tracked.map(f => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex')), before);
    }
    const updater = createHostUpdater(config, driver, async () => next);
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(root, 'requests') }, next);
    stage('update');
    await updater.tick();
    assert.equal(readJson(path.join(root, 'status', 'operation.json')).state, 'succeeded');
    stage('update-persistence');
    persistence();
    const checkpoint = readJson(path.join(root, 'status', 'operation.json')).checkpoint;
    compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena', '-v', 'ON_ERROR_STOP=1', '-c',
      `CREATE TABLE lifecycle_newer_only (value text); INSERT INTO lifecycle_newer_only VALUES ('introduced after checkpoint');
       UPDATE instance_settings SET value=value || '{"systemName":"Changed after checkpoint"}'::jsonb
       WHERE scope='system' AND setting_key='identity';`);
    assert.notEqual(probe(false), settingsBefore, 'The PG comparison must detect a real post-checkpoint row change');
    stage('checkpoint-restore');
    await updater.restore(checkpoint);
    stage('restore-health');
    await driver.health(product.version);
    stage('restore-persistence');
    persistence();
    assert.equal(compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena', '-Atc',
      "SELECT (to_regclass('public.lifecycle_newer_only') IS NULL)::text"), 'true',
    'A full checkpoint restore must remove tables introduced after the checkpoint');
    const broken = createHostUpdater(config, driver, async () => failed);
    enqueue({ ATHENA_UPDATE_REQUEST_DIR: path.join(root, 'requests') }, failed);
    stage('failed-migration-preservation');
    await assert.rejects(broken.tick(), /docker failed \(41\)/,
      'Exit 41 proves the failing migration committed its PG mutation before stopping');
    assert.equal(readJson(path.join(root, 'status', 'operation.json')).state, 'recovery_required');
    assert.equal(compose('ps', '--status', 'running', '-q', 'app'), '', 'The app must remain stopped');
    assert.ok(Number(compose('exec', '-T', 'db', 'psql', '-U', 'athena', '-d', 'athena', '-Atc',
      "SELECT count(*) FROM instance_settings WHERE scope IN ('system','secrets') AND value='{}'::jsonb")) >= 5,
    'Failure handling must retain the migration mutation instead of restoring the checkpoint');
    console.log('Verified real Docker: clean install, update, manual named restore, and failed migration preserves database state with the app stopped.');
  } catch (error) {
    console.error(`Lifecycle failed stage: ${phase}`);
    throw error;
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
if (require.main === module) main().catch(e => { console.error(`Lifecycle integration failed: ${e.message}`); process.exitCode = 1; });
module.exports = { settingsProbe, failingMigration, waitRegistry, instrumentDriver };
