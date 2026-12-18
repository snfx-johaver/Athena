'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  REQUIRED_DESTINATIONS, parseArgs, readConfig, sha256File, loadManifest,
  verifySignedRelease, dockerSaveImageId, checkTarEntries, mountsConflict,
  createOverride, restoreDryRun, assertCheckpointDatabaseIdentity, assertNodeVersion,
  isPrivateConfigMode, parseLsofPids,
} = require('../scripts/full-checkpoint-deploy.cjs');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-checkpoint-test-'));

function tar(args) {
  execFileSync('tar', args, { stdio: 'pipe', timeout: 30000 });
}

function dockerArchive(root, file, tag, imageBytes) {
  fs.mkdirSync(root, { recursive: true });
  const configDigest = crypto.createHash('sha256').update(imageBytes).digest('hex');
  const configName = `${configDigest}.json`;
  fs.writeFileSync(path.join(root, configName), imageBytes);
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify([{
    Config: configName,
    RepoTags: [tag],
    Layers: [],
  }]));
  tar(['-cf', file, '-C', root, 'manifest.json', configName]);
  return `sha256:${configDigest}`;
}

function signedRelease(archiveFile, operatorArchiveFile, keyPair) {
  const archiveDigest = sha256File(archiveFile);
  const operatorDigest = sha256File(operatorArchiveFile);
  const archiveId = dockerArchiveIdFromFixture(archiveFile);
  const operatorId = dockerArchiveIdFromFixture(operatorArchiveFile);
  const release = {
    schemaVersion: 2,
    version: '5.122.1',
    minimumVersion: '5.122.0',
    migrationRequired: true,
    notes: 'Disposable verification fixture',
    publishedAt: '2025-01-01T00:00:00.000Z',
    warnings: [],
    repository: 'github.com/test/athena',
    image: `sha256:${crypto.createHash('sha256').update('publisher-image-identity').digest('hex')}`,
    archive: {
      name: 'athena-app.tar.gz',
      sha256: archiveDigest,
      bytes: fs.statSync(archiveFile).size,
      image: archiveId,
    },
    operator: {
      image: operatorId,
      archive: {
        name: 'athena-operator.tar.gz',
        sha256: operatorDigest,
        bytes: fs.statSync(operatorArchiveFile).size,
        image: operatorId,
      },
    },
  };
  return {
    release,
    signature: crypto.sign(null, Buffer.from(JSON.stringify(release)), keyPair.privateKey).toString('base64'),
  };
}

function dockerArchiveIdFromFixture(file) {
  return require('../scripts/full-checkpoint-deploy.cjs').dockerSaveImageId(file);
}

function makeConfig(root) {
  fs.mkdirSync(root, { recursive: true });
  const deployDir = path.join(root, 'deploy');
  const openclawConfigDir = path.join(root, 'openclaw');
  fs.mkdirSync(deployDir);
  fs.mkdirSync(openclawConfigDir);
  const composeFile = path.join(deployDir, 'compose.yml');
  const cronDb = path.join(root, 'cron.sqlite');
  fs.writeFileSync(composeFile, 'services: {}\\n');
  fs.writeFileSync(cronDb, 'disposable cron placeholder');
  const keyPair = crypto.generateKeyPairSync('ed25519');
  const publicKeyFile = path.join(root, 'release-public.pem');
  fs.writeFileSync(publicKeyFile, keyPair.publicKey.export({ type: 'spki', format: 'pem' }));
  const config = {
    schemaVersion: 1,
    deployDir,
    composeFile,
    checkpointDir: path.join(root, 'checkpoints'),
    openclawConfigDir,
    cronDb,
    projectName: 'athena-test',
    containers: { app: 'app-test', operator: 'operator-test', kometa: 'kometa-test', database: 'db-test' },
    services: { app: 'app', migration: 'app', operator: 'operator' },
    database: {
      name: 'athena',
      user: 'athena',
      adminUser: 'postgres',
      dataDir: '/var/lib/postgresql/data',
      restoreTmpfsSize: '8g',
      restoreRoles: ['athena'],
    },
    images: {
      appRepository: 'example.test/athena/app',
      operatorRepository: 'example.test/athena/operator',
      archiveHelper: `busybox@sha256:${'a'.repeat(64)}`,
    },
    releaseTrust: {
      manifestUrl: 'https://api.github.com/repos/test/athena/releases/latest',
      repository: 'github.com/test/athena',
      publicKeySha256: sha256File(publicKeyFile),
    },
    migration: { entrypoint: 'node', args: ['migrate/platform.js'] },
    writableDestinations: [...REQUIRED_DESTINATIONS],
    sharedKometaMounts: [{ appDestination: '/app/data', kometaDestination: '/app/data' }],
  };
  const configFile = path.join(root, 'reviewed-config.json');
  fs.writeFileSync(configFile, JSON.stringify(config), { mode: 0o600 });
  fs.chmodSync(configFile, 0o600);
  return { config, configFile, keyPair, publicKeyFile };
}

function writeCheckpoint(dir) {
  fs.mkdirSync(dir);
  const files = [
    'app-image.tar', 'operator-image.tar', 'kometa-image.tar', 'database-image.tar',
    'database.dump', 'openclaw-config.tar.gz', 'cron-sqlite.tar.gz',
    ...REQUIRED_DESTINATIONS.map(destination => destination.slice(1).replaceAll('/', '__') + '.tar.gz'),
  ];
  const sha256 = {};
  for (const file of files) {
    fs.writeFileSync(path.join(dir, file), `disposable:${file}`, { mode: 0o600 });
    sha256[file] = sha256File(path.join(dir, file));
  }
  const manifest = {
    schemaVersion: 1,
    name: 'test-checkpoint',
    createdAt: '2025-01-01T00:00:00.000Z',
    images: Object.fromEntries(['app', 'operator', 'kometa'].map(key => [
      key, `sha256:${crypto.createHash('sha256').update(key).digest('hex')}`,
    ])),
    database: { image: `sha256:${'d'.repeat(64)}`, name: 'athena', owner: 'athena', systemIdentifier: '12345' },
    imageArchives: ['app-image.tar', 'operator-image.tar', 'kometa-image.tar', 'database-image.tar'],
    databaseDump: 'database.dump',
    openclawConfig: 'openclaw-config.tar.gz',
    cronSqlite: 'cron-sqlite.tar.gz',
    writable: REQUIRED_DESTINATIONS.map((destination, index) => ({
      destination,
      type: index === 1 ? 'volume' : 'bind',
      source: `source-${index}`,
      archive: destination.slice(1).replaceAll('/', '__') + '.tar.gz',
    })),
    sha256,
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
  return { manifest, files };
}

try {
  const entrypoint = path.join(__dirname, '..', 'scripts', 'full-checkpoint-deploy');
  const implementation = path.join(__dirname, '..', 'scripts', 'full-checkpoint-deploy.cjs');
  assert(fs.existsSync(entrypoint), 'host entrypoint exists');
  assert(fs.existsSync(implementation), 'implementation exists');
  assert(!fs.readFileSync(entrypoint).includes(13), 'wrapper has LF line endings');
  assert(!fs.readFileSync(implementation).includes(13), 'implementation has LF line endings');

  assert.deepEqual(parseArgs(['checkpoint', '--config', '/tmp/reviewed.json', '--yes', 'snapshot']),
    { command: 'checkpoint', values: { config: '/tmp/reviewed.json', yes: true, positional: 'snapshot' } });
  assert.throws(() => parseArgs(['deploy', '--yes', '--yes']), /Duplicate option/);
  assert.throws(() => parseArgs(['checkpoint', 'one', 'ignored']), /Only one checkpoint name/);
  assert.doesNotThrow(() => assertNodeVersion('24.20.0'));
  assert.doesNotThrow(() => assertNodeVersion('25.0.0'));
  assert.throws(() => assertNodeVersion('24.19.9'), /24\.20\.0 or later/);
  assert.equal(isPrivateConfigMode(0o100600), true);
  assert.equal(isPrivateConfigMode(0o100640), false);
  assert.equal(isPrivateConfigMode(0o100700), false);
  assert.deepEqual([...parseLsofPids('p123\nf4\np456\n')], ['123', '456']);
  assert.equal(parseLsofPids('no process fields\n').size, 0);
  const protectedBind = path.join(temp, 'protected-bind');
  const nestedBind = path.join(protectedBind, 'nested');
  const separateBind = path.join(temp, 'separate-bind');
  fs.mkdirSync(nestedBind, { recursive: true });
  fs.mkdirSync(separateBind);
  assert(mountsConflict({ Type: 'bind', Source: protectedBind },
    { Type: 'bind', Source: nestedBind }), 'nested bind mounts are treated as shared writable storage');
  assert(!mountsConflict({ Type: 'bind', Source: protectedBind },
    { Type: 'bind', Source: separateBind }), 'separate bind mounts are independent');
  assert(mountsConflict({ Type: 'volume', Name: 'shared-volume' },
    { Type: 'volume', Name: 'shared-volume' }), 'same named volumes are treated as shared storage');
  assert(!mountsConflict({ Type: 'tmpfs' }, { Type: 'bind', Source: protectedBind }),
    'non-persistent writable mounts do not collide with checkpoint sources');

  const paths = makeConfig(path.join(temp, 'config-test'));
  assert.equal(readConfig(paths.configFile).projectName, 'athena-test');
  const databaseIdentity = { name: 'athena', owner: 'athena', systemIdentifier: '12345' };
  assert.doesNotThrow(() => assertCheckpointDatabaseIdentity(
    { ...databaseIdentity, image: `sha256:${'d'.repeat(64)}` },
    paths.config,
    databaseIdentity,
  ));
  assert.throws(() => assertCheckpointDatabaseIdentity(
    { ...databaseIdentity, systemIdentifier: '54321' },
    paths.config,
    databaseIdentity,
  ), /differs from the reviewed live database/);
  const overrideDir = path.join(temp, 'override');
  fs.mkdirSync(overrideDir);
  const overrideFile = createOverride(overrideDir, paths.config, {
    app: 'example.test/athena/app:v5.122.1',
    operator: 'example.test/athena/operator:v5.122.1',
  });
  const override = JSON.parse(fs.readFileSync(overrideFile, 'utf8'));
  assert.equal(override.services.app.image, 'example.test/athena/app:v5.122.1');
  assert.equal(override.services.operator.image, 'example.test/athena/operator:v5.122.1');
  assert.equal(override.services[paths.config.services.migration].image, override.services.app.image,
    'one-off migrations run from the verified release image');
  const exposedConfig = path.join(temp, 'exposed-config.json');
  fs.copyFileSync(paths.configFile, exposedConfig);
  fs.chmodSync(exposedConfig, 0o644);
  if (process.platform === 'linux') {
    assert.throws(() => readConfig(exposedConfig), /private file/);
  }
  const invalidConfig = path.join(temp, 'invalid-config.json');
  fs.writeFileSync(invalidConfig, JSON.stringify({ schemaVersion: 1 }));
  assert.throws(() => readConfig(invalidConfig), /reviewed v1 schema/);

  const checkpointDir = path.join(paths.config.checkpointDir, 'test-checkpoint');
  fs.mkdirSync(paths.config.checkpointDir, { recursive: true });
  fs.chmodSync(paths.config.checkpointDir, 0o700);
  const { files } = writeCheckpoint(checkpointDir);
  fs.chmodSync(checkpointDir, 0o700);
  assert.equal(loadManifest(checkpointDir).name, 'test-checkpoint');
  fs.appendFileSync(path.join(checkpointDir, files[0]), 'tamper');
  assert.throws(() => loadManifest(checkpointDir), /hash mismatch/);
  const beforeDryRun = files.map(file => sha256File(path.join(checkpointDir, file)));
  assert.throws(() => restoreDryRun({
    config: paths.configFile,
    positional: 'test-checkpoint',
  }), /hash mismatch/);
  assert.deepEqual(files.map(file => sha256File(path.join(checkpointDir, file))), beforeDryRun,
    'a rejected restore dry-run leaves every checkpoint archive unchanged');

  const archiveRoot = path.join(temp, 'archives');
  const appId = dockerArchive(path.join(archiveRoot, 'app'), path.join(archiveRoot, 'app.tar'),
    'example.test/athena/app:v5.122.1', Buffer.from('app-image-config'));
  const operatorId = dockerArchive(path.join(archiveRoot, 'operator'), path.join(archiveRoot, 'operator.tar'),
    'example.test/athena/operator:v5.122.1', Buffer.from('operator-image-config'));
  assert.equal(dockerSaveImageId(path.join(archiveRoot, 'app.tar')), appId);
  const invalidDockerArchive = path.join(archiveRoot, 'invalid.tar');
  fs.writeFileSync(invalidDockerArchive, 'not a Docker-save archive');
  assert.throws(() => dockerSaveImageId(invalidDockerArchive), /Invalid Docker-save archive/);

  const appGzip = path.join(archiveRoot, 'athena-app.tar.gz');
  const operatorGzip = path.join(archiveRoot, 'athena-operator.tar.gz');
  tar(['-czf', appGzip, '-C', path.join(archiveRoot, 'app'), 'manifest.json',
    `${appId.slice(7)}.json`]);
  tar(['-czf', operatorGzip, '-C', path.join(archiveRoot, 'operator'), 'manifest.json',
    `${operatorId.slice(7)}.json`]);
  const envelope = signedRelease(appGzip, operatorGzip, paths.keyPair);
  const manifestFile = path.join(archiveRoot, 'release.json');
  fs.writeFileSync(manifestFile, JSON.stringify(envelope));
  const signedFiles = {
    manifest: manifestFile,
    'public-key': paths.publicKeyFile,
    archive: appGzip,
    'operator-archive': operatorGzip,
  };
  const verified = verifySignedRelease(signedFiles, paths.config);
  assert.equal(verified.release.version, '5.122.1');
  assert.equal(verified.app.imageId, appId);
  assert.equal(verified.operator.imageId, operatorId);
  assert.notEqual(verified.release.image, verified.app.imageId);
  assert.throws(() => verifySignedRelease({ ...signedFiles, 'operator-archive': undefined }, paths.config),
    /--operator-archive is required/);

  const wrongArchiveIdentity = structuredClone(envelope);
  wrongArchiveIdentity.release.archive.image = `sha256:${'f'.repeat(64)}`;
  wrongArchiveIdentity.signature = crypto.sign(null, Buffer.from(JSON.stringify(wrongArchiveIdentity.release)),
    paths.keyPair.privateKey).toString('base64');
  fs.writeFileSync(manifestFile, JSON.stringify(wrongArchiveIdentity));
  assert.throws(() => verifySignedRelease(signedFiles, paths.config), /identity differs/);

  const badSignature = { ...envelope, release: { ...envelope.release, version: '5.122.2' } };
  fs.writeFileSync(manifestFile, JSON.stringify(badSignature));
  assert.throws(() => verifySignedRelease(signedFiles, paths.config), /signature verification failed/);
  fs.writeFileSync(manifestFile, JSON.stringify(envelope));
  fs.appendFileSync(appGzip, 'tamper');
  assert.throws(() => verifySignedRelease(signedFiles, paths.config), /byte-count or SHA-256/);

  const safeRoot = path.join(temp, 'safe-tar');
  fs.mkdirSync(safeRoot);
  fs.writeFileSync(path.join(safeRoot, 'payload.txt'), 'disposable archive content');
  const safeTar = path.join(temp, 'safe.tar.gz');
  tar(['-czf', safeTar, '-C', safeRoot, 'payload.txt']);
  assert.deepEqual(checkTarEntries(safeTar), ['payload.txt']);
  const unsafeTar = path.join(temp, 'unsafe.tar.gz');
  const header = Buffer.alloc(512);
  header.write('../escape', 0, 100, 'ascii');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write('00000000001\0', 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header[156] = 0x30;
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  const tarBytes = Buffer.concat([header, Buffer.from('x'), Buffer.alloc(511), Buffer.alloc(1024)]);
  fs.writeFileSync(unsafeTar, require('node:zlib').gzipSync(tarBytes));
  assert.throws(() => checkTarEntries(unsafeTar), /unsafe or empty paths/);

  console.log('full-checkpoint-deploy: ok');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
