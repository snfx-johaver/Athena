#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const REQUIRED_DESTINATIONS = [
  '/app/data',
  '/app/data/kometa-runner',
  '/app/kometa/separator-posters',
  '/app/kometa/workit',
  '/app/public/uploads',
  '/run/athena/requests',
];

function die(message) {
  throw new Error(message);
}

function run(program, args, options = {}) {
  let inputFd;
  let outputFd;
  try {
    if (options.inputFile) inputFd = fs.openSync(options.inputFile, 'r');
    if (options.outputFile) outputFd = fs.openSync(options.outputFile, 'wx', 0o600);
    const result = spawnSync(program, args, {
      encoding: 'utf8',
      timeout: options.timeout || 120000,
      maxBuffer: options.maxBuffer || 16 * 1024 * 1024,
      env: options.env || process.env,
      stdio: [
        inputFd !== undefined ? inputFd : 'ignore',
        outputFd !== undefined ? outputFd : 'pipe',
        'pipe',
      ],
    });
    if (result.error || result.status !== 0) {
      throw new Error(`${program} failed (${result.error?.code || result.status})`);
    }
    return (result.stdout || '').trim();
  } finally {
    if (inputFd) fs.closeSync(inputFd);
    if (outputFd) fs.closeSync(outputFd);
  }
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function sha256Tree(file) {
  return fs.existsSync(file) ? sha256File(file) : null;
}

function atomicJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function parseArgs(argv) {
  const command = argv.shift();
  const values = {};
  while (argv.length) {
    const arg = argv.shift();
    if (!arg.startsWith('--')) {
      if (values.positional === undefined) values.positional = arg;
      else values.positional2 = arg;
      continue;
    }
    const key = arg.slice(2);
    if (argv.length === 0 || argv[0].startsWith('--')) values[key] = true;
    else values[key] = argv.shift();
  }
  return { command, values };
}

function config() {
  return {
    deployDir: process.env.DEPLOY_DIR || '/mnt/user/appdata/snfx-online',
    composeFile: process.env.COMPOSE_FILE || '/mnt/user/appdata/snfx-online/docker-compose.legacy.yml',
    projectName: process.env.COMPOSE_PROJECT_NAME || 'snfx-online',
    appContainer: process.env.APP_CONTAINER || 'snfx-online',
    operatorContainer: process.env.OPERATOR_CONTAINER || 'openclaw',
    kometaContainer: process.env.KOMETA_CONTAINER || 'kometa-runner',
    dbContainer: process.env.DB_CONTAINER || 'snfx-postgres',
    openclawConfigDir: process.env.OPENCLAW_CONFIG_DIR,
    cronDb: process.env.CRON_DB,
  };
}

function docker(args, timeout = 120000) {
  return run('docker', args, { timeout });
}

function compose(cfg, args, timeout = 120000) {
  return docker(['compose', '--project-name', cfg.projectName, '-f', cfg.composeFile, ...args], timeout);
}

function inspectMounts(container) {
  const mounts = JSON.parse(docker(['inspect', '--format', '{{json .Mounts}}', container]));
  return Array.from(mounts).filter(mount => mount?.Destination && mount?.Source);
}

function resolveContainer(cfg, containerOrService, kind) {
  if (kind === 'service') {
    const id = compose(cfg, ['ps', '-q', containerOrService]);
    if (!/^[a-f0-9]{12,64}$/.test(id)) die(`Cannot resolve exactly one ${containerOrService} Compose container`);
    return id;
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(containerOrService)) die(`Invalid ${kind} container name`);
  return containerOrService;
}

function stopAndStart(cfg, action) {
  for (const container of [cfg.appContainer, cfg.operatorContainer, cfg.kometaContainer]) {
    if (action === 'stop') docker(['stop', container], 300000);
  }
  if (action === 'start') {
    for (const container of [cfg.appContainer, cfg.operatorContainer, cfg.kometaContainer]) {
      docker(['start', container], 300000);
    }
  }

  function stopStack(cfg) {
    for (const container of [cfg.appContainer, cfg.operatorContainer, cfg.kometaContainer]) {
      docker(['stop', container], 300000);
    }
  }

  function startSupport(cfg) {
    docker(['start', cfg.operatorContainer], 300000);
    docker(['start', cfg.kometaContainer], 300000);
  }

  function startStack(cfg) {
    for (const container of [cfg.appContainer, cfg.operatorContainer, cfg.kometaContainer]) {
      docker(['start', container], 300000);
    }
  }
}

function findFirstExisting(paths) {
  return paths.find(value => fs.existsSync(value));
}

function checkpoint(name, cfg) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name)) die('Invalid checkpoint name');
  if (!fs.existsSync(cfg.deployDir) || !fs.existsSync(cfg.composeFile)) die('Deploy directory or Compose file missing');

  const root = process.env.FULL_CHECKPOINT_DIR
    || path.join(cfg.deployDir, '.full-checkpoints');
  const dir = path.join(root, name);
  if (fs.existsSync(dir)) die(`Checkpoint already exists: ${dir}`);
  fs.mkdirSync(dir, { mode: 0o700, recursive: false });
  fs.chmodSync(dir, 0o700);

  let stopped = false;
  try {
    const appId = resolveContainer(cfg, cfg.appContainer, 'name');
    const mounts = inspectMounts(appId);
    const mountedByDestination = new Map(mounts.map(mount => [mount.Destination, mount]));
    for (const destination of REQUIRED_DESTINATIONS) {
      if (!mountedByDestination.has(destination)) {
        die(`Required writable mount missing from app container: ${destination}`);
      }
    }

    const appImage = docker(['inspect', '--format', '{{.Image}}', appId]);
    if (!/^sha256:[a-f0-9]{64}$/.test(appImage)) die('Cannot identify installed app image');
    const dbId = resolveContainer(cfg, cfg.dbContainer, 'name');
    const dbImage = docker(['inspect', '--format', '{{.Image}}', dbId]);
    if (!/^sha256:[a-f0-9]{64}$/.test(dbImage)) die('Cannot identify database image');

    stopStack(cfg);
    stopped = true;

    docker(['save', appImage, '-o', path.join(dir, 'app-image.tar')], 900000);
    const dump = path.join(dir, 'database.dump');
    run('docker', ['exec', dbId, 'pg_dump', '-U', 'athena', '-d', 'athena', '-Fc'],
      { outputFile: dump, timeout: 900000 });
    run('pg_restore', ['--list', dump], { timeout: 120000 });

    const writable = [];
    for (const destination of REQUIRED_DESTINATIONS) {
      const mount = mountedByDestination.get(destination);
      if (mount.Type !== 'bind' || typeof mount.Source !== 'string'
          || !path.isAbsolute(mount.Source) || mount.Source.includes('\n')) {
        die(`Writable mount must be an absolute host bind: ${destination}`);
      }
      if (!fs.existsSync(mount.Source)) die(`Writable mount source missing: ${mount.Source}`);
      const archiveName = destination.slice(1).replaceAll('/', '__') + '.tar.gz';
      const archive = path.join(dir, archiveName);
      run('tar', ['-czf', archive, '-C', path.dirname(mount.Source), path.basename(mount.Source)], { timeout: 900000 });
      run('tar', ['-tzf', archive], { timeout: 120000 });
      writable.push({
        destination,
        source: mount.Source,
        archive: archiveName,
        sha256: sha256File(archive),
      });
    }

    const openclawDir = cfg.openclawConfigDir || findFirstExisting([
      path.join(cfg.deployDir, 'openclaw'),
      '/mnt/user/appdata/openclaw',
    ]);
    if (!openclawDir || !fs.existsSync(openclawDir)) die('OPENCLAW_CONFIG_DIR is required and must exist');
    const openclawArchive = path.join(dir, 'openclaw-config.tar.gz');
    run('tar', ['-czf', openclawArchive, '-C', path.dirname(openclawDir), path.basename(openclawDir)], { timeout: 900000 });
    run('tar', ['-tzf', openclawArchive], { timeout: 120000 });

    const cronDb = cfg.cronDb || findFirstExisting([
      path.join(openclawDir, 'cron', 'cron.db'),
      path.join(openclawDir, 'cron.db'),
    ]);
    if (!cronDb || !fs.existsSync(cronDb)) die('CRON_DB is required and must exist');
    const cronArchive = path.join(dir, 'cron-sqlite.tar.gz');
    const sqliteBackup = path.join(dir, 'cron.sqlite3.backup');
    const sqliteAvailable = spawnSync('sqlite3', ['--version'], { encoding: 'utf8' }).status === 0;
    if (sqliteAvailable) {
      const result = spawnSync('sqlite3', [cronDb, `.backup '${sqliteBackup}'`],
        { encoding: 'utf8', timeout: 120000 });
      if (result.error || result.status !== 0) die('Unable to create a consistent SQLite cron backup');
      const integrity = spawnSync('sqlite3', [sqliteBackup, 'PRAGMA integrity_check;'],
        { encoding: 'utf8', timeout: 120000 });
      if (integrity.error || integrity.status !== 0
          || (integrity.stdout || '').trim() !== 'ok') {
        die('SQLite cron restore integrity check failed');
      }
      run('tar', ['-czf', cronArchive, '-C', dir, path.basename(sqliteBackup)], { timeout: 900000 });
      fs.unlinkSync(sqliteBackup);
    } else {
      const cronFiles = [path.basename(cronDb)];
      for (const suffix of ['-wal', '-shm']) {
        if (fs.existsSync(`${cronDb}${suffix}`)) cronFiles.push(`${path.basename(cronDb)}${suffix}`);
      }
      run('tar', ['-czf', cronArchive, '-C', path.dirname(cronDb), ...cronFiles],
        { timeout: 900000 });
    }
    run('tar', ['-tzf', cronArchive], { timeout: 120000 });

    const manifest = {
      schemaVersion: 1,
      name,
      createdAt: new Date().toISOString(),
      appImage,
      dbImage,
      appImageArchive: 'app-image.tar',
      databaseDump: 'database.dump',
      openclawConfig: 'openclaw-config.tar.gz',
      cronSqlite: 'cron-sqlite.tar.gz',
      writable,
      sha256: {},
    };
    for (const fileName of ['app-image.tar', 'database.dump', 'openclaw-config.tar.gz', 'cron-sqlite.tar.gz']) {
      manifest.sha256[fileName] = sha256File(path.join(dir, fileName));
    }
    atomicJson(path.join(dir, 'manifest.json'), manifest);
  } finally {
    if (stopped) startStack(cfg);
  }
  console.log(path.join(root, name));
}

function loadManifest(dir) {
  const manifestFile = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) die(`Checkpoint manifest missing: ${manifestFile}`);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (manifest.schemaVersion !== 1 || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(manifest.name)
      || !/^sha256:[a-f0-9]{64}$/.test(manifest.appImage)
      || !/^sha256:[a-f0-9]{64}$/.test(manifest.dbImage)
      || !Array.isArray(manifest.writable) || manifest.writable.length !== REQUIRED_DESTINATIONS.length
      || !manifest.sha256) die('Invalid checkpoint manifest');
  for (const [fileName, expected] of Object.entries(manifest.sha256)) {
    if (!/^[a-f0-9]{64}$/.test(expected)) die(`Invalid checkpoint hash: ${fileName}`);
    const file = path.join(dir, fileName);
    if (!fs.existsSync(file) || sha256File(file) !== expected) {
      die(`Checkpoint hash mismatch: ${fileName}`);
    }
  }
  return manifest;
}

function verifySignedRelease(values) {
  const manifestFile = values.manifest;
  const publicKeyFile = values['public-key'];
  const archiveFile = values.archive;
  if (!manifestFile || !publicKeyFile || !archiveFile) {
    die('Deploy requires --manifest, --public-key and --archive');
  }
  if (!fs.existsSync(manifestFile) || !fs.existsSync(publicKeyFile) || !fs.existsSync(archiveFile)) {
    die('Signed manifest, public key or image archive missing');
  }
  const { validateManifest } = require('../lib/platformRelease');
  const envelope = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const trust = {
    url: 'https://api.github.com/repos/snfx-johaver/Athena/releases/latest',
    repository: 'github.com/snfx-johaver/athena',
    publicKey: fs.readFileSync(publicKeyFile, 'utf8'),
  };
  const release = validateManifest(envelope, trust);
  const archive = release.archive;
  if (!archive || sha256File(archiveFile) !== archive.sha256) {
    die('Signed image archive SHA-256 mismatch');
  }
  const stat = fs.statSync(archiveFile);
  if (!Number.isSafeInteger(stat.size) || stat.size !== archive.bytes) {
    die('Signed image archive byte count mismatch');
  }
  return release;
}

function deploy(values) {
  const cfg = config();
  if (values['yes'] !== true) die('Deploy requires --yes; production deployment is intentionally explicit');
  if (!fs.existsSync(cfg.deployDir) || !fs.existsSync(cfg.composeFile)) die('Deploy directory or Compose file missing');
  const release = verifySignedRelease(values);
  const archiveFile = values.archive;
  const checkpointName = values.positional || `pre-${release.version}-${new Date().toISOString().replaceAll(':', '')}`;
  checkpoint(checkpointName, cfg);

  docker(['load', '--input', archiveFile], 900000);
  for (const image of [release.image, release.archive?.image].filter(Boolean)) {
    if (/^sha256:[a-f0-9]{64}$/.test(image)) {
      const local = docker(['image', 'inspect', '--format', '{{.Id}}', image]);
      if (local !== image) die(`Loaded image identity mismatch: ${image}`);
    }
  }
  const imageTag = `snfx-online:${release.version}`;
  const releaseImage = release.archive?.image || release.image;
  docker(['tag', releaseImage, imageTag], 120000);

  stopStack(cfg);
  try {
    process.env.SNFX_ONLINE_IMAGE = imageTag;
    process.env.ATHENA_APP_IMAGE = imageTag;
    compose(cfg, ['run', '--rm', '--no-deps', '--entrypoint', 'node', 'app', 'migrate/platform.js'], 900000);
    compose(cfg, ['up', '-d', '--no-deps', '--no-build', '--force-recreate', 'app'], 900000);
  } finally {
    startSupport(cfg);
  }

  const appId = resolveContainer(cfg, cfg.appContainer, 'name');
  const runningImage = docker(['inspect', '--format', '{{.Image}}', appId]);
  const runningVersion = docker(['exec', appId, 'node', '-p', "require('/app/package.json').version"]);
  if (runningVersion !== release.version) die(`Running version mismatch: ${runningVersion} != ${release.version}`);
  console.log(`Deployed ${release.version}; checkpoint ${checkpointName}; manual rollback available`);
}

function restoreDryRun(values) {
  const cfg = config();
  const name = values.positional;
  if (!name) die('Usage: full-checkpoint-deploy restore-dry-run CHECKPOINT');
  const root = process.env.FULL_CHECKPOINT_DIR || path.join(cfg.deployDir, '.full-checkpoints');
  const dir = path.join(root, name);
  const manifest = loadManifest(dir);

  run('tar', ['-tzf', path.join(dir, manifest.appImageArchive)], { timeout: 120000 });
  run('pg_restore', ['--list', path.join(dir, manifest.databaseDump)], { timeout: 120000 });
  run('tar', ['-tzf', path.join(dir, manifest.openclawConfig)], { timeout: 120000 });
  run('tar', ['-tzf', path.join(dir, manifest.cronSqlite)], { timeout: 120000 });

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-restore-dry-run-'));
  const container = `athena-restore-dry-run-${process.pid}-${Date.now()}`;
  try {
    docker(['load', '--input', path.join(dir, manifest.appImageArchive)], 900000);
    docker(['image', 'inspect', '--format', '{{.Id}}', manifest.appImage]);
    for (const mount of manifest.writable) {
      const target = path.join(temp, 'mounts', mount.destination.slice(1).replaceAll('/', '__'));
      fs.mkdirSync(target, { recursive: true });
      run('tar', ['-xzf', path.join(dir, mount.archive), '-C', target], { timeout: 900000 });
    }
    const openclawTarget = path.join(temp, 'openclaw');
    fs.mkdirSync(openclawTarget, { recursive: true });
    run('tar', ['-xzf', path.join(dir, manifest.openclawConfig), '-C', openclawTarget], { timeout: 900000 });
    const cronTarget = path.join(temp, 'cron');
    fs.mkdirSync(cronTarget, { recursive: true });
    run('tar', ['-xzf', path.join(dir, manifest.cronSqlite), '-C', cronTarget], { timeout: 900000 });
    docker(['run', '-d', '--name', container,
      '-e', 'POSTGRES_PASSWORD=restore-dry-run',
      '-e', 'POSTGRES_USER=postgres',
      '-e', 'POSTGRES_DB=postgres',
      '--tmpfs', '/var/lib/postgresql/data',
      manifest.dbImage], 300000);
    let ready = false;
    for (let i = 0; i < 30 && !ready; i++) {
      const result = spawnSync('docker', ['exec', container, 'pg_isready', '-U', 'postgres'],
        { encoding: 'utf8', timeout: 10000 });
      if (result.status === 0) ready = true;
      else spawnSync(process.platform === 'win32' ? 'powershell' : 'sleep',
        process.platform === 'win32' ? ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 500']
          : ['1'], { stdio: 'ignore' });
    }
    if (!ready) die('Disposable PostgreSQL did not become ready');
    docker(['exec', container, 'psql', '-X', '-U', 'postgres', '-d', 'postgres',
      '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE ROLE athena LOGIN']);
    docker(['exec', container, 'createdb', '-U', 'postgres', '-O', 'athena', 'athena']);
    run('docker', ['exec', '-i', container, 'pg_restore', '-X', '-U', 'athena', '-d', 'athena',
      '--exit-on-error', '--single-transaction'], { inputFile: path.join(dir, manifest.databaseDump), timeout: 900000 });
  } finally {
    try { docker(['rm', '-f', container]); } catch {}
    fs.rmSync(temp, { recursive: true, force: true });
  }
  console.log(`Restore dry-run passed without live restore: ${name}`);
}

function rollback(values) {
  const cfg = config();
  const name = values.positional;
  if (!name) die('Usage: full-checkpoint-deploy rollback CHECKPOINT');
  const root = process.env.FULL_CHECKPOINT_DIR || path.join(cfg.deployDir, '.full-checkpoints');
  const dir = path.join(root, name);
  const manifest = loadManifest(dir);
  if (values['yes'] !== true) die('Rollback requires --yes and is intentionally manual');

  docker(['load', '--input', path.join(dir, manifest.appImageArchive)], 900000);
  docker(['tag', manifest.appImage, `${cfg.appContainer}:rollback`], 120000);
  stopStack(cfg);
  try {
    const dbId = resolveContainer(cfg, cfg.dbContainer, 'name');
    const displaced = path.join(dir, `displaced-${crypto.randomUUID()}.database.dump`);
    run('docker', ['exec', dbId, 'pg_dump', '-U', 'athena', '-d', 'athena', '-Fc'],
      { outputFile: displaced, timeout: 900000 });
    run('pg_restore', ['--list', displaced], { timeout: 120000 });
    run('docker', ['exec', dbId, 'psql', '-X', '-U', 'postgres', '-d', 'postgres',
      '-v', 'ON_ERROR_STOP=1',
      '-c', 'DROP DATABASE IF EXISTS athena WITH (FORCE)',
      '-c', 'CREATE DATABASE athena OWNER athena'], { timeout: 900000 });
    run('docker', ['exec', '-i', dbId, 'pg_restore', '-X', '-U', 'athena', '-d', 'athena',
      '--exit-on-error', '--single-transaction'], {
      inputFile: path.join(dir, manifest.databaseDump),
      timeout: 900000,
    });

    for (const mount of manifest.writable) {
      const source = mount.source;
      if (!path.isAbsolute(source) || source.includes('\n')) die(`Invalid checkpoint mount source: ${source}`);
      fs.mkdirSync(path.dirname(source), { recursive: true });
      if (fs.existsSync(source)) {
        fs.renameSync(source, `${source}.rollback-displaced-${crypto.randomUUID()}`);
      }
      run('tar', ['-xzf', path.join(dir, mount.archive), '-C', path.dirname(source)], { timeout: 900000 });
    }

    const openclawDir = cfg.openclawConfigDir
      || findFirstExisting([path.join(cfg.deployDir, 'openclaw'), '/mnt/user/appdata/openclaw']);
    if (!openclawDir) die('OPENCLAW_CONFIG_DIR is required for rollback');
    fs.mkdirSync(path.dirname(openclawDir), { recursive: true });
    run('tar', ['-xzf', path.join(dir, manifest.openclawConfig),
      '-C', path.dirname(openclawDir)], { timeout: 900000 });

    const cronDb = cfg.cronDb;
    if (cronDb) {
      const tempCron = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-rollback-cron-'));
      try {
        run('tar', ['-xzf', path.join(dir, manifest.cronSqlite), '-C', tempCron], { timeout: 900000 });
        const backup = path.join(tempCron, 'cron.sqlite3.backup');
        if (fs.existsSync(backup)) {
          fs.mkdirSync(path.dirname(cronDb), { recursive: true });
          fs.copyFileSync(backup, cronDb);
          fs.chmodSync(cronDb, 0o600);
          for (const suffix of ['-wal', '-shm']) {
            if (fs.existsSync(`${cronDb}${suffix}`)) fs.unlinkSync(`${cronDb}${suffix}`);
          }
        } else {
          const entries = run('tar', ['-tzf', path.join(dir, manifest.cronSqlite)], { timeout: 120000 }).split(/\r?\n/);
          for (const entry of entries) {
            if (entry && !entry.includes('/') && fs.existsSync(path.join(tempCron, entry))) {
              fs.mkdirSync(path.dirname(cronDb), { recursive: true });
              fs.copyFileSync(path.join(tempCron, entry), `${cronDb}${entry === path.basename(cronDb) ? '' : `-${entry}`}`);
            }
          }
        }
      } finally {
        fs.rmSync(tempCron, { recursive: true, force: true });
      }
    }

    process.env.SNFX_ONLINE_IMAGE = `${cfg.appContainer}:rollback`;
    process.env.ATHENA_APP_IMAGE = `${cfg.appContainer}:rollback`;
    compose(cfg, ['up', '-d', '--no-deps', '--no-build', '--force-recreate', 'app'], 900000);
  } finally {
    startStack(cfg);
  }
}

function usage() {
  console.log(`Usage:
  full-checkpoint-deploy checkpoint NAME
  full-checkpoint-deploy deploy --manifest FILE --public-key FILE --archive FILE [--yes]
  full-checkpoint-deploy restore-dry-run NAME
  full-checkpoint-deploy rollback NAME --yes`);
}

function main() {
  const { command, values } = parseArgs(process.argv.slice(2));
  if (!command || command === '--help' || command === 'help') return usage();
  if (command === 'checkpoint') return checkpoint(values.positional, config());
  if (command === 'deploy') return deploy(values);
  if (command === 'restore-dry-run') return restoreDryRun(values);
  if (command === 'rollback') return rollback(values);
  die(`Unknown command: ${command}`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`STOPPED: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { REQUIRED_DESTINATIONS, parseArgs, sha256File, loadManifest };
