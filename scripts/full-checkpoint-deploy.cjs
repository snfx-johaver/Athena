#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REQUIRED_DESTINATIONS = [
  '/app/data',
  '/app/data/kometa-runner',
  '/app/kometa/separator-posters',
  '/app/kometa/workit',
  '/app/public/uploads',
  '/run/athena/requests',
];
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/;
const CHECKPOINT_FILE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

function die(message) {
  throw new Error(message);
}

function canonicalPotentialPath(input) {
  const target = path.resolve(input);
  let ancestor = target;
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) die(`No existing parent for configured path: ${input}`);
    ancestor = parent;
  }
  const realAncestor = fs.realpathSync(ancestor);
  return path.join(realAncestor, path.relative(ancestor, target));
}

function pathsOverlap(a, b) {
  const left = path.resolve(a), right = path.resolve(b);
  const leftRelative = path.relative(left, right);
  const rightRelative = path.relative(right, left);
  return leftRelative === '' || rightRelative === ''
    || (!leftRelative.startsWith(`..${path.sep}`) && leftRelative !== '..' && !path.isAbsolute(leftRelative))
    || (!rightRelative.startsWith(`..${path.sep}`) && rightRelative !== '..' && !path.isAbsolute(rightRelative));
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
      maxBuffer: options.maxBuffer || 64 * 1024 * 1024,
      env: options.env || process.env,
      stdio: [
        inputFd !== undefined ? inputFd : 'ignore',
        outputFd !== undefined ? outputFd : (options.capture === false ? 'ignore' : 'pipe'),
        'pipe',
      ],
    });
    if (result.error || result.status !== 0) {
      throw new Error(`${program} failed (${result.error?.code || result.status})`);
    }
    return (result.stdout || '').trim();
  } finally {
    if (inputFd !== undefined) fs.closeSync(inputFd);
    if (outputFd !== undefined) fs.closeSync(outputFd);
  }
}

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead;
    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function atomicJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  fs.renameSync(temp, file);
  fs.chmodSync(file, 0o600);
}

function fsyncDirectory(dir) {
  if (process.platform === 'win32') return;
  const fd = fs.openSync(dir, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function parseArgs(argv) {
  const command = argv.shift();
  const values = {};
  const booleanFlags = new Set(['yes']);
  while (argv.length) {
    const arg = argv.shift();
    if (!arg.startsWith('--')) {
      if (values.positional === undefined) values.positional = arg;
      else die('Only one checkpoint name may be supplied');
      continue;
    }
    const key = arg.slice(2);
    if (Object.hasOwn(values, key)) die(`Duplicate option: --${key}`);
    if (booleanFlags.has(key)) values[key] = true;
    else if (argv.length === 0 || argv[0].startsWith('--')) values[key] = true;
    else values[key] = argv.shift();
  }
  return { command, values };
}

function assertNodeVersion(version = process.versions.node) {
  const [major, minor, patch] = version.split('.').map(Number);
  if (![major, minor, patch].every(Number.isInteger)
      || major < 24 || (major === 24 && minor < 20)) {
    die('Node.js 24.20.0 or later is required');
  }
}

function isPrivateConfigMode(mode) {
  return (mode & 0o177) === 0 && (mode & 0o400) !== 0;
}

function memoryBytes(value) {
  const match = /^([1-9]\d*)(k|m|g)$/.exec(value || '');
  if (!match) die('Memory size must be a positive integer followed by k, m or g');
  const multiplier = { k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[match[2]];
  const bytes = Number(match[1]) * multiplier;
  if (!Number.isSafeInteger(bytes)) die('Memory size is out of range');
  return bytes;
}

function assertRestoreMemory(tmpfsSize, memoryLimit, availableMemory) {
  const tmpfsBytes = memoryBytes(tmpfsSize), limitBytes = memoryBytes(memoryLimit);
  if (tmpfsBytes > limitBytes || limitBytes > 8 * 1024 ** 3 || limitBytes > availableMemory * 0.5) {
    die('Disposable restore memory exceeds its configured or current host bound');
  }
}

function readConfig(file) {
  if (!file || !path.isAbsolute(file) || !fs.existsSync(file)) die('An absolute --config JSON file is required');
  const configStat = fs.lstatSync(file);
  if (!configStat.isFile() || configStat.isSymbolicLink()
      || (process.platform === 'linux'
        && !isPrivateConfigMode(configStat.mode))) {
    die('Reviewed config must be a regular private file with mode 0600 or stricter');
  }
  if (fs.realpathSync(file) !== path.resolve(file)) {
    die('Reviewed config path must not traverse symlink components');
  }
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  const absolute = item => typeof item === 'string' && path.isAbsolute(item);
  const absoluteFiles = items => Array.isArray(items) && items.length > 0
    && items.every(absolute) && new Set(items).size === items.length;
  const optionalAbsoluteFiles = items => Array.isArray(items)
    && items.every(absolute) && new Set(items).size === items.length;
  const names = items => Array.isArray(items) && items.length > 0
    && items.every(item => typeof item === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(item));
  if (value?.schemaVersion !== 2 || !absolute(value.deployDir) || !absolute(value.activeImageFile)
      || !absolute(value.recoveryLock) || !absolute(value.checkpointDir)
      || !absolute(value.openclawConfigDir) || !absolute(value.cronDb)
      || !absoluteFiles(value.composeFiles) || !optionalAbsoluteFiles(value.runtimeMetadataFiles)
      || !optionalAbsoluteFiles(value.extraHostFiles)
      || !/^[a-z][a-z0-9_-]{0,40}$/.test(value.projectName || '')
      || !value.containers || !['app', 'operator', 'kometa', 'gateway', 'database'].every(key => names([value.containers[key]]))
      || new Set(Object.values(value.containers)).size !== 5
      || !value.services || !['app', 'migration'].every(key => names([value.services[key]]))
      || (value.services.operator !== undefined && !names([value.services.operator]))
      || (value.services.operator !== undefined && value.services.operator === value.services.app)
      || !value.database || !['name', 'user', 'owner', 'adminUser'].every(key =>
        typeof value.database[key] === 'string' && /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(value.database[key]))
      || typeof value.database.dataDir !== 'string'
      || !/^\/[a-zA-Z0-9._/-]+$/.test(value.database.dataDir)
      || value.database.dataDir.split('/').includes('..')
      || !/^[1-9]\d*(?:k|m|g)$/.test(value.database.restoreTmpfsSize || '')
      || !/^[1-9]\d*(?:k|m|g)$/.test(value.database.restoreMemoryLimit || '')
      || !Array.isArray(value.database.restoreRoles)
      || new Set(value.database.restoreRoles).size !== value.database.restoreRoles.length
      || value.database.restoreRoles.some(role => typeof role !== 'string'
        || !/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(role))
      || !value.database.restoreRoles.includes(value.database.user)
      || (value.database.owner !== value.database.adminUser
        && !value.database.restoreRoles.includes(value.database.owner))
      || !value.images || !['appRepository', 'operatorRepository', 'archiveHelper'].every(key =>
        typeof value.images[key] === 'string' && value.images[key].length <= 512)
      || !/^[a-zA-Z0-9][a-zA-Z0-9./:_-]*$/.test(value.images.appRepository)
      || !/^[a-zA-Z0-9][a-zA-Z0-9./:_-]*$/.test(value.images.operatorRepository)
      || !value.images.archiveHelper.includes('@sha256:')
      || !IMAGE_ID.test(value.images.archiveHelper.slice(value.images.archiveHelper.lastIndexOf('@') + 1))
      || !value.releaseTrust || !/^[a-f0-9]{64}$/.test(value.releaseTrust.publicKeySha256 || '')
      || typeof value.releaseTrust.manifestUrl !== 'string'
      || !value.releaseTrust.manifestUrl.startsWith('https://')
      || !/^github\.com\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value.releaseTrust.repository || '')
      || !value.migration || typeof value.migration.entrypoint !== 'string'
      || !/^[a-zA-Z0-9_./-]{1,256}$/.test(value.migration.entrypoint)
      || !Array.isArray(value.migration.args) || !value.migration.args.length
      || value.migration.args.some(arg => typeof arg !== 'string' || arg.length > 512 || /[\u0000\r\n]/.test(arg))
      || !Array.isArray(value.writableDestinations)
      || value.writableDestinations.length !== REQUIRED_DESTINATIONS.length
      || REQUIRED_DESTINATIONS.some(destination => !value.writableDestinations.includes(destination))
      || !Array.isArray(value.sharedKometaMounts) || !value.sharedKometaMounts.length
      || value.sharedKometaMounts.some(pair => !pair || !REQUIRED_DESTINATIONS.includes(pair.appDestination)
        || typeof pair.kometaDestination !== 'string'
        || !/^\/[a-zA-Z0-9._/-]+$/.test(pair.kometaDestination))) {
    die('Deployment config does not match the reviewed v2 schema');
  }
  const expectedTypes = [
    [value.deployDir, 'directory'], [value.activeImageFile, 'file'],
    [value.openclawConfigDir, 'directory'], [value.cronDb, 'file'],
    ...value.composeFiles.map(filePath => [filePath, 'file']),
    ...value.runtimeMetadataFiles.map(filePath => [filePath, 'file']),
    ...value.extraHostFiles.map(filePath => [filePath, 'file']),
    [path.dirname(value.recoveryLock), 'directory'],
  ];
  const configuredFiles = [
    ...value.composeFiles, value.activeImageFile,
    ...value.runtimeMetadataFiles, ...value.extraHostFiles,
  ];
  if (new Set(configuredFiles).size !== configuredFiles.length) {
    die('Compose, runtime metadata, active-image and extra host file paths must be unique');
  }
  for (const [filePath, expectedType] of expectedTypes) {
    if (!fs.existsSync(filePath)) die(`Configured path does not exist: ${filePath}`);
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || (expectedType === 'directory' ? !stat.isDirectory() : !stat.isFile())) {
      die(`Configured ${expectedType} must be a non-symlink path: ${filePath}`);
    }
    if (fs.realpathSync(filePath) !== path.resolve(filePath)) {
      die(`Configured path must not traverse symlink components: ${filePath}`);
    }
  }
  const allDeploymentFiles = [...configuredFiles, file];
  if (new Set(allDeploymentFiles.map(filePath => fs.realpathSync(filePath))).size
      !== allDeploymentFiles.length) {
    die('Reviewed config, Compose, active-image and private host file paths must be unique');
  }
  const activeImage = JSON.parse(fs.readFileSync(value.activeImageFile, 'utf8'));
  if (!activeImage || typeof activeImage !== 'object' || Array.isArray(activeImage)
      || !activeImage.services || typeof activeImage.services !== 'object' || Array.isArray(activeImage.services)) {
    die('Reviewed active image selection must be a Compose services object');
  }
  assertRestoreMemory(value.database.restoreTmpfsSize, value.database.restoreMemoryLimit, os.totalmem());
  value.configFile = file;
  return value;
}

function docker(args, timeout = 120000) {
  return run('docker', args, { timeout });
}

function compose(cfg, args, timeout = 120000) {
  return docker(['compose', '--project-name', cfg.projectName, '--project-directory', cfg.deployDir,
    ...cfg.composeFiles.flatMap(file => ['-f', file]), '-f', cfg.activeImageFile, ...args], timeout);
}

function inspectMounts(container) {
  const mounts = JSON.parse(docker(['inspect', '--format', '{{json .Mounts}}', container]));
  const selected = Array.from(mounts).filter(mount => mount?.Destination && mount?.Source);
  if (new Set(selected.map(mount => mount.Destination)).size !== selected.length) {
    die(`Container has duplicate mount destinations: ${container}`);
  }
  return selected;
}

function stopStack(cfg) {
  for (const container of [cfg.containers.gateway, cfg.containers.app,
    cfg.containers.operator, cfg.containers.kometa]) {
    docker(['stop', container], 300000);
  }
}

function startStack(cfg) {
  startContainers([cfg.containers.app, cfg.containers.operator,
    cfg.containers.kometa, cfg.containers.gateway]);
}

function startContainers(containers) {
  const failures = [];
  for (const container of containers) {
    try { docker(['start', container], 300000); }
    catch (error) { failures.push(`${container}: ${error.message}`); }
  }
  if (failures.length) die(`Unable to start required containers: ${failures.join('; ')}`);
}

function assertContainersStopped(cfg) {
  for (const container of [cfg.containers.app, cfg.containers.operator,
    cfg.containers.kometa, cfg.containers.gateway]) {
    const state = docker(['inspect', '--format', '{{.State.Running}}', container]);
    if (state !== 'false') die(`Writer container did not stop: ${container}`);
  }
}

function assertGatewayConfigMount(cfg) {
  const protectedConfig = { Type: 'bind', Source: fs.realpathSync(cfg.openclawConfigDir) };
  const mounts = inspectMounts(cfg.containers.gateway);
  if (!mounts.some(mount => mount.RW && mountsConflict(mount, protectedConfig))) {
    die('Reviewed Gateway does not have a writable mount overlapping native OpenClaw config');
  }
}

function withHostLock(cfg, action) {
  const lockDirectory = path.dirname(cfg.recoveryLock);
  let fd;
  try {
    fd = fs.openSync(cfg.recoveryLock, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') die('Existing host recovery lock prevents checkpoint/deploy');
    throw error;
  }
  const opened = fs.fstatSync(fd);
  try {
    fs.writeFileSync(fd, String(process.pid));
    fs.fsyncSync(fd);
    fsyncDirectory(lockDirectory);
    return action();
  } finally {
    try {
      const current = fs.lstatSync(cfg.recoveryLock);
      if (!current.isSymbolicLink() && current.dev === opened.dev && current.ino === opened.ino) {
        fs.unlinkSync(cfg.recoveryLock);
        fsyncDirectory(lockDirectory);
      } else {
        die('Host recovery lock changed during checkpoint/deploy; operator inspection required');
      }
    } finally {
      fs.closeSync(fd);
    }
  }
}

function waitHealthy(container, timeoutMs = 240000) {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = 'starting';
  while (Date.now() < deadline) {
    const raw = docker(['inspect', '--format', '{{json .State}}', container]);
    const state = JSON.parse(raw);
    if (!state.Running) die(`App container stopped before becoming healthy: ${container}`);
    if (!state.Health) die(`App container has no Docker healthcheck: ${container}`);
    lastStatus = state.Health.Status;
    if (lastStatus === 'healthy') return;
    if (lastStatus === 'unhealthy') die(`App container reported unhealthy: ${container}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
  }
  die(`App healthcheck did not pass within ${timeoutMs}ms (last status: ${lastStatus})`);
}

function databaseIdentity(cfg) {
  const configuredName = docker(['exec', cfg.containers.database, 'sh', '-c',
    'printf "%s" "$POSTGRES_DB"']);
  if (configuredName !== cfg.database.name) {
    die('Database container name differs from the reviewed database name');
  }
  const sql = `SELECT d.datname || '|' || pg_get_userbyid(d.datdba) || '|' || ` +
    `(SELECT system_identifier::text FROM pg_control_system()) ` +
    `FROM pg_database AS d WHERE d.datname = '${cfg.database.name}';`;
  const identity = docker(['exec', cfg.containers.database, 'psql', '-X', '-U', cfg.database.adminUser,
    '-d', cfg.database.name, '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]);
  const [name, owner, systemIdentifier] = identity.split('|');
  if (name !== cfg.database.name || owner !== cfg.database.owner || !/^\d+$/.test(systemIdentifier || '')) {
    die('Database identity differs from reviewed config');
  }
  return { name, owner, systemIdentifier };
}

function assertCheckpointDatabaseIdentity(checkpointDatabase, cfg, liveIdentity) {
  if (checkpointDatabase.name !== cfg.database.name
      || checkpointDatabase.owner !== cfg.database.owner
      || checkpointDatabase.name !== liveIdentity.name
      || checkpointDatabase.owner !== liveIdentity.owner
      || checkpointDatabase.systemIdentifier !== liveIdentity.systemIdentifier) {
    die('Checkpoint database identity differs from the reviewed live database');
  }
}

function getDatabaseNetworks(cfg, dockerCommand = docker) {
  const mode = dockerCommand(['inspect', '--format', '{{.HostConfig.NetworkMode}}', cfg.containers.database]);
  if (mode === 'host' || mode.startsWith('container:') || mode.startsWith('service:')) {
    die(`Database network mode cannot be isolated safely: ${mode}`);
  }
  const networks = JSON.parse(dockerCommand(['inspect', '--format',
    '{{json .NetworkSettings.Networks}}', cfg.containers.database]));
  if (!networks || typeof networks !== 'object' || Array.isArray(networks)) {
    die('Unable to inventory database network attachments');
  }
  return Object.entries(networks).map(([name, settings]) => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(name) || !settings
        || !Array.isArray(settings.Aliases || []) || !Array.isArray(settings.Links || [])
        || (settings.Links || []).length || (settings.DriverOpts && Object.keys(settings.DriverOpts).length)
        || (settings.GwPriority !== undefined && !Number.isInteger(settings.GwPriority))) {
      die(`Database network cannot be restored exactly: ${name}`);
    }
    const ipam = settings.IPAMConfig || {};
    for (const key of ['IPv4Address', 'IPv6Address']) {
      if (ipam[key] !== undefined && typeof ipam[key] !== 'string') {
        die(`Database network has invalid static address metadata: ${name}`);
      }
    }
    const aliases = [...new Set([...(settings.Aliases || []), ...(settings.DNSNames || [])])];
    return {
      name,
      aliases,
      ipv4: ipam.IPv4Address || settings.IPAddress,
      ipv6: ipam.IPv6Address || settings.GlobalIPv6Address,
      mac: ipam.MacAddress || settings.MacAddress,
      gwPriority: settings.GwPriority || 0,
    };
  });
}

function connectDatabaseNetworks(cfg, networks, dockerCommand = docker) {
  const errors = [];
  for (const network of networks) {
    try {
      const args = ['network', 'connect'];
      for (const alias of network.aliases) args.push('--alias', alias);
      if (network.ipv4) args.push('--ip', network.ipv4);
      if (network.ipv6) args.push('--ip6', network.ipv6);
      if (network.mac) args.push('--mac-address', network.mac);
      if (network.gwPriority) args.push('--gw-priority', String(network.gwPriority));
      args.push(network.name, cfg.containers.database);
      dockerCommand(args);
    } catch (error) {
      errors.push(`${network.name}: ${error.message}`);
    }
  }
  const current = JSON.parse(dockerCommand(['inspect', '--format',
    '{{json .NetworkSettings.Networks}}', cfg.containers.database]));
  const currentNames = Object.keys(current || {});
  const expectedNames = networks.map(network => network.name);
  const mismatched = networks.some(network => {
    const actual = current?.[network.name];
    return !actual || network.aliases.some(alias => !(actual.Aliases || []).includes(alias))
      || (network.ipv4 && actual.IPAddress !== network.ipv4)
      || (network.ipv6 && actual.GlobalIPv6Address !== network.ipv6)
      || (network.mac && actual.MacAddress?.toLowerCase() !== network.mac.toLowerCase());
  });
  if (errors.length || currentNames.length !== expectedNames.length
      || expectedNames.some(name => !currentNames.includes(name)) || mismatched) {
    die(`Unable to restore database network attachments: ${errors.join('; ') || 'verification mismatch'}`);
  }
}

function isolateDatabaseNetworks(cfg, dockerCommand = docker) {
  const networks = getDatabaseNetworks(cfg, dockerCommand);
  if (!networks.length) return networks;
  try {
    for (const { name } of networks) {
      dockerCommand(['network', 'disconnect', '--force', name, cfg.containers.database]);
    }
    const current = JSON.parse(dockerCommand(['inspect', '--format',
      '{{json .NetworkSettings.Networks}}', cfg.containers.database]));
    if (Object.keys(current || {}).length) die('Database remains connected to a network during checkpoint');
  } catch (error) {
    const current = JSON.parse(dockerCommand(['inspect', '--format',
      '{{json .NetworkSettings.Networks}}', cfg.containers.database]));
    const recoveryNetworks = networks.filter(network => !Object.hasOwn(current || {}, network.name));
    if (recoveryNetworks.length) connectDatabaseNetworks(cfg, recoveryNetworks, dockerCommand);
    throw error;
  }
  return networks;
}

function dbQuiescence(cfg) {
  const sql = `SELECT count(*) FROM pg_stat_activity ` +
    `WHERE datname = '${cfg.database.name}' AND pid <> pg_backend_pid() ` +
    `AND backend_type = 'client backend';`;
  const result = docker(['exec', cfg.containers.database, 'psql', '-X', '-U', cfg.database.adminUser,
    '-d', cfg.database.name, '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]);
  if (result !== '0') die('Database still has client connections after network isolation');
}

function terminateDatabaseClients(cfg) {
  const sql = `SELECT pg_terminate_backend(pid) FROM pg_stat_activity ` +
    `WHERE datname = '${cfg.database.name}' AND pid <> pg_backend_pid() ` +
    `AND backend_type = 'client backend';`;
  docker(['exec', cfg.containers.database, 'psql', '-X', '-U', cfg.database.adminUser,
    '-d', cfg.database.name, '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]);
  dbQuiescence(cfg);
}

function assertKometaSharedMounts(cfg, appMounts) {
  const mounts = inspectMounts(cfg.containers.kometa);
  const byDestination = new Map(mounts.map(mount => [mount.Destination, mount]));
  const actual = new Set();
  for (const pair of cfg.sharedKometaMounts) {
    const app = appMounts.get(pair.appDestination), kometa = byDestination.get(pair.kometaDestination);
    if (!app?.RW || !kometa?.RW || !mountsConflict(app, kometa)) {
      die(`Reviewed Kometa shared mount does not match app storage: ${pair.kometaDestination}`);
    }
    actual.add(`${pair.appDestination}\0${pair.kometaDestination}`);
  }
  const observed = new Set();
  for (const kometa of mounts.filter(mount => mount.RW)) {
    for (const [destination, app] of appMounts) {
      if (app.RW && mountsConflict(app, kometa)) {
        observed.add(`${destination}\0${kometa.Destination}`);
      }
    }
  }
  if (observed.size !== actual.size || Array.from(observed).some(pair => !actual.has(pair))) {
    die('Kometa writable storage-sharing inventory differs from the reviewed mapping');
  }
}

function resourceKey(mount) {
  if (mount.Type === 'volume' && typeof mount.Name === 'string') return `volume:${mount.Name}`;
  if (mount.Type === 'bind' && typeof mount.Source === 'string') return `bind:${fs.realpathSync(mount.Source)}`;
  return null;
}

const volumeMountpoints = new Map();

function hostMountSource(mount, dockerCommand = docker) {
  if (mount.Type === 'bind' && typeof mount.Source === 'string') return fs.realpathSync(mount.Source);
  if (mount.Type === 'volume' && typeof mount.Name === 'string') {
    if (!volumeMountpoints.has(mount.Name)) {
      const mountpoint = dockerCommand(['volume', 'inspect', '--format', '{{.Mountpoint}}', mount.Name]);
      if (!path.isAbsolute(mountpoint) || !fs.statSync(mountpoint).isDirectory()
          || fs.lstatSync(mountpoint).isSymbolicLink()) {
        die(`Named volume has no verified host mountpoint: ${mount.Name}`);
      }
      volumeMountpoints.set(mount.Name, fs.realpathSync(mountpoint));
    }
    return volumeMountpoints.get(mount.Name);
  }
  return null;
}

function mountsConflict(left, right, dockerCommand = docker) {
  const leftKey = resourceKey(left), rightKey = resourceKey(right);
  if (!leftKey || !rightKey) return false;
  if (leftKey.startsWith('volume:') && rightKey.startsWith('volume:')) return leftKey === rightKey;
  return pathsOverlap(hostMountSource(left, dockerCommand), hostMountSource(right, dockerCommand));
}

function verifyNoOtherWriters(cfg, protectedResources) {
  const ids = docker(['ps', '-q', '--no-trunc']).split(/\r?\n/).filter(Boolean);
  for (const id of ids) {
    if (!/^[a-f0-9]{12,64}$/.test(id)) die('Unable to inventory running containers');
    const container = JSON.parse(docker(['inspect', id]))[0];
    if (!container || !Array.isArray(container.Mounts)) die('Unable to inspect running container mounts');
    for (const mount of container.Mounts) {
      if (!mount.RW) continue;
      if (protectedResources.some(protectedMount => mountsConflict(mount, protectedMount))) {
        die(`Unexpected running container still writes checkpoint storage: ${container.Name || id}`);
      }
    }
  }
}

function parseLsofPids(output) {
  return new Set(output.split(/\r?\n/).filter(line => /^p\d+$/.test(line)).map(line => line.slice(1)));
}

function lsofArguments(target) {
  return ['-n', '-P', '-F', 'p', ...(fs.statSync(target).isDirectory() ? ['+D', target] : [target])];
}

function lsofPids(target) {
  const result = spawnSync('lsof', lsofArguments(target), {
    encoding: 'utf8',
    timeout: 900000,
    maxBuffer: 128 * 1024 * 1024,
  });
  if (result.error || ![0, 1].includes(result.status)) {
    die(`Unable to inventory host processes for checkpoint source: ${path.basename(target)}`);
  }
  const pids = parseLsofPids(result.stdout || '');
  if ((result.stderr || '').trim() && pids.size === 0) {
    die(`Host process inventory was incomplete for checkpoint source: ${path.basename(target)}`);
  }
  return pids;
}

function verifyLsofControl() {
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-lsof-control-'));
  const probeFile = path.join(probeDir, 'open-file');
  let fd;
  try {
    fs.writeFileSync(probeFile, 'lsof positive control');
    fd = fs.openSync(probeFile, 'r');
    if (!lsofPids(probeDir).has(String(process.pid))
        || !lsofPids(probeFile).has(String(process.pid))) {
      die('Host process inventory failed its open-file positive control');
    }
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(probeDir, { recursive: true, force: true });
  }
}

function verifyNoHostOpenFiles(sources) {
  verifyLsofControl();
  for (const source of new Set(sources.map(item => fs.realpathSync(item)))) {
    const pids = lsofPids(source);
    if (pids.size) {
      die(`Host process has files open under checkpoint source ${path.basename(source)} (PID ${Array.from(pids).join(', ')})`);
    }
  }
}

function archiveMount(cfg, mount, file, dockerCommand = docker) {
  if (mount.Type === 'bind') {
    const source = fs.realpathSync(mount.Source);
    if (!fs.statSync(source).isDirectory()) die(`Writable bind source is not a directory: ${source}`);
    run('tar', ['-czf', file, '--numeric-owner', '--xattrs', '--acls', '-C', source, '.'],
      { timeout: 900000 });
  } else if (mount.Type === 'volume') {
    dockerCommand(['run', '--rm', '--network', 'none', '--user', '0:0',
      '--mount', `type=volume,source=${mount.Name},target=/source,readonly`,
      '--mount', `type=bind,source=${path.dirname(file)},target=/out`,
      '--entrypoint', 'tar',
      cfg.images.archiveHelper,
      '-czf', `/out/${path.basename(file)}`, '--numeric-owner', '--xattrs', '--acls',
      '-C', '/source', '.'], 900000);
  } else {
    die(`Unsupported writable mount type: ${mount.Type}`);
  }
  run('tar', ['-tzf', file], { timeout: 120000, maxBuffer: 128 * 1024 * 1024 });
}

function verifyNamedVolumeArchive(cfg) {
  const volumeName = `athena-checkpoint-control-${crypto.randomUUID()}`;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-volume-control-'));
  const seedDir = path.join(temp, 'seed');
  const restoredDir = path.join(temp, 'restored');
  const seedArchive = path.join(temp, 'seed.tar.gz');
  const testArchive = path.join(temp, 'volume.tar.gz');
  const marker = crypto.randomBytes(32).toString('hex');
  let createAttempted = false;
  try {
    fs.mkdirSync(seedDir);
    fs.mkdirSync(restoredDir);
    fs.writeFileSync(path.join(seedDir, 'positive-control.txt'), marker, { mode: 0o600, flag: 'wx' });
    run('tar', ['-czf', seedArchive, '--numeric-owner', '--xattrs', '--acls',
      '-C', seedDir, 'positive-control.txt']);
    createAttempted = true;
    if (docker(['volume', 'create', volumeName]) !== volumeName) {
      die('Disposable named-volume creation returned an unexpected name');
    }
    run('docker', ['run', '--rm', '--network', 'none', '--interactive', '--user', '0:0',
      '--mount', `type=volume,source=${volumeName},target=/source`,
      '--entrypoint', 'tar', cfg.images.archiveHelper, '-xzf', '-', '--numeric-owner',
      '-C', '/source'], { inputFile: seedArchive, timeout: 120000 });
    archiveMount(cfg, { Type: 'volume', Name: volumeName }, testArchive);
    run('tar', ['-xzf', testArchive, '--no-same-owner', '--no-same-permissions',
      '-C', restoredDir], { timeout: 120000 });
    if (fs.readFileSync(path.join(restoredDir, 'positive-control.txt'), 'utf8') !== marker) {
      die('Disposable named-volume archive failed its content positive control');
    }
  } finally {
    try {
      if (createAttempted) {
        let inspection = spawnSync('docker', ['volume', 'inspect', volumeName],
          { encoding: 'utf8', timeout: 30000 });
        if (inspection.status === 0) {
          docker(['volume', 'rm', '-f', volumeName]);
          inspection = spawnSync('docker', ['volume', 'inspect', volumeName],
            { encoding: 'utf8', timeout: 30000 });
        }
        if (inspection.status !== 1 || !/no such volume/i.test(inspection.stderr || '')) {
          die(`Disposable named-volume cleanup could not be verified: ${volumeName}`);
        }
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
}

function archiveDeploymentFiles(cfg, archiveFile) {
  const definitions = [
    ...cfg.composeFiles.map(source => ({ kind: 'compose', source })),
    { kind: 'active-image', source: cfg.activeImageFile },
    { kind: 'reviewed-config', source: cfg.configFile },
    ...cfg.runtimeMetadataFiles.map(source => ({ kind: 'runtime-metadata', source })),
    ...cfg.extraHostFiles.map(source => ({ kind: 'extra-host', source })),
  ];
  const files = definitions.map(({ kind, source }) => {
    const canonical = fs.realpathSync(source);
    const stat = fs.statSync(canonical);
    const archivePath = path.relative(path.parse(canonical).root, canonical)
      .split(path.sep).join('/');
    if (!archivePath || archivePath.split('/').includes('..') || archivePath.includes('\\')
        || /[\u0000-\u001f\u007f]/.test(archivePath)) {
      die(`Unsafe deployment file path: ${source}`);
    }
    return {
      kind,
      source: canonical,
      archivePath,
      mode: stat.mode & 0o777,
      uid: stat.uid,
      gid: stat.gid,
      size: stat.size,
      sha256: sha256File(canonical),
    };
  });
  if (new Set(files.map(file => file.source)).size !== files.length
      || new Set(files.map(file => file.archivePath)).size !== files.length) {
    die('Deployment file archive contains duplicate paths');
  }
  const archiveRoot = path.parse(files[0].source).root;
  if (files.some(file => path.parse(file.source).root !== archiveRoot)) {
    die('Deployment files must be on a single filesystem root for checkpointing');
  }
  const members = files.map(file => file.archivePath);
  run('tar', ['-czf', archiveFile, '--numeric-owner', '--xattrs', '--acls',
    '-C', archiveRoot, ...members], { timeout: 900000 });
  const archived = checkTarEntries(archiveFile);
  if (archived.length !== members.length || members.some(member => !archived.includes(member))) {
    die('Deployment file archive does not match the reviewed file inventory');
  }
  for (const file of files) {
    const stat = fs.statSync(file.source);
    if (stat.size !== file.size || (stat.mode & 0o777) !== file.mode
        || stat.uid !== file.uid || stat.gid !== file.gid || sha256File(file.source) !== file.sha256) {
      die(`Deployment file changed while checkpointing: ${file.source}`);
    }
    delete file.size;
  }
  return files;
}

function checkpoint(name, cfg, { leaveStopped = false, lockHeld = false } = {}) {
  if (!lockHeld) {
    return withHostLock(cfg, () => checkpoint(name, cfg, { leaveStopped, lockHeld: true }));
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name)) die('Invalid checkpoint name');
  if (!fs.existsSync(cfg.deployDir) || cfg.composeFiles.some(file => !fs.existsSync(file))) {
    die('Deploy directory or Compose file missing');
  }

  const root = cfg.checkpointDir;
  const dir = path.join(root, name);
  if (fs.existsSync(dir)) die(`Checkpoint already exists: ${dir}`);

  let stopped = false, databaseNetworks = null;
  try {
    compose(cfg, ['config', '--quiet']);
    verifyNamedVolumeArchive(cfg);
    const appId = cfg.containers.app;
    const mounts = inspectMounts(appId);
    const mountedByDestination = new Map(mounts.map(mount => [mount.Destination, mount]));
    const writableMounts = cfg.writableDestinations.map(destination => mountedByDestination.get(destination));
    if (writableMounts.some(mount => !mount || !mount.RW)) {
      const missing = cfg.writableDestinations.filter(destination => {
        const mount = mountedByDestination.get(destination);
        return !mount || !mount.RW;
      });
      if (missing.length) {
        die(`Reviewed writable mount inventory mismatch: ${missing.join(', ')}`);
      }
    }
    if (mounts.filter(mount => mount.RW).length !== cfg.writableDestinations.length) {
      die('App has additional or duplicate writable mounts outside the reviewed inventory');
    }
    if (writableMounts.some(mount => !['bind', 'volume'].includes(mount.Type) || !resourceKey(mount))) {
      die('Every reviewed writable app destination must be a bind mount or named volume');
    }
    const hostStorageSources = writableMounts.map(mount => hostMountSource(mount));
    assertKometaSharedMounts(cfg, mountedByDestination);
    assertGatewayConfigMount(cfg);
    const deploymentSources = [
      cfg.configFile, ...cfg.composeFiles, cfg.activeImageFile,
      ...cfg.runtimeMetadataFiles, ...cfg.extraHostFiles,
    ];
    const protectedResources = writableMounts.concat([
      { Type: 'bind', Source: fs.realpathSync(cfg.openclawConfigDir) },
      { Type: 'bind', Source: fs.realpathSync(cfg.cronDb) },
      ...deploymentSources.map(source => ({ Type: 'bind', Source: fs.realpathSync(source) })),
    ]);
    const prospectiveRoot = canonicalPotentialPath(root);
    for (const source of hostStorageSources) {
      if (pathsOverlap(prospectiveRoot, source)) {
        die('Checkpoint directory overlaps a writable mount source');
      }
    }
    if (pathsOverlap(prospectiveRoot, fs.realpathSync(cfg.openclawConfigDir))
        || pathsOverlap(prospectiveRoot, fs.realpathSync(cfg.cronDb))) {
      die('Checkpoint directory overlaps OpenClaw or cron source data');
    }
    if (deploymentSources.some(source => pathsOverlap(prospectiveRoot, fs.realpathSync(source)))
        || pathsOverlap(prospectiveRoot, path.dirname(cfg.recoveryLock))) {
      die('Checkpoint directory overlaps reviewed deployment or recovery-lock inputs');
    }
    fs.mkdirSync(root, { mode: 0o700, recursive: true });
    const rootStat = fs.lstatSync(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) die('Checkpoint root must be a real directory');
    fs.chmodSync(root, 0o700);
    fs.mkdirSync(dir, { mode: 0o700, recursive: false });
    fs.chmodSync(dir, 0o700);
    const appImage = docker(['inspect', '--format', '{{.Image}}', appId]);
    const images = {};
    for (const key of ['app', 'operator', 'kometa', 'gateway']) {
      const image = key === 'app' ? appImage : docker(['inspect', '--format', '{{.Image}}', cfg.containers[key]]);
      if (!IMAGE_ID.test(image)) die(`Cannot identify ${key} image`);
      images[key] = image;
    }
    const dbImage = docker(['inspect', '--format', '{{.Image}}', cfg.containers.database]);
    if (!IMAGE_ID.test(dbImage)) die('Cannot identify database image');
    for (const image of Object.values(images).concat(dbImage, cfg.images.archiveHelper)) {
      docker(['image', 'inspect', '--format', '{{.Id}}', image]);
    }

    stopped = true;
    stopStack(cfg);
    assertContainersStopped(cfg);
    verifyNoOtherWriters(cfg, protectedResources);
    verifyNoHostOpenFiles(hostStorageSources.concat(cfg.openclawConfigDir, cfg.cronDb, deploymentSources));
    databaseNetworks = isolateDatabaseNetworks(cfg);
    terminateDatabaseClients(cfg);
    dbQuiescence(cfg);
    const dbIdentity = databaseIdentity(cfg);

    const hashList = [];
    for (const key of ['app', 'operator', 'kometa', 'gateway', 'database']) {
      const fileName = `${key}-image.tar`;
      run('docker', ['save', '--output', path.join(dir, fileName), key === 'database' ? dbImage : images[key]],
        { timeout: 900000 });
      run('tar', ['-tf', path.join(dir, fileName)], { timeout: 120000, capture: false });
      if (dockerSaveImageId(path.join(dir, fileName)) !== (key === 'database' ? dbImage : images[key])) {
        die(`Checkpoint ${key} Docker-save image identity mismatch`);
      }
      hashList.push(fileName);
    }
    const dump = path.join(dir, 'database.dump');
    run('docker', ['exec', cfg.containers.database, 'pg_dump', '-U', cfg.database.adminUser,
      '-d', cfg.database.name, '-Fc'], { outputFile: dump, timeout: 900000 });
    run('docker', ['exec', '-i', cfg.containers.database, 'pg_restore', '--list'],
      { inputFile: dump, timeout: 120000 });
    dbQuiescence(cfg);
    if (JSON.stringify(databaseIdentity(cfg)) !== JSON.stringify(dbIdentity)) {
      die('Database identity changed while checkpointing');
    }
    hashList.push('database.dump');

    const writable = [];
    for (const destination of cfg.writableDestinations) {
      const mount = mountedByDestination.get(destination);
      if (!mount?.RW) die(`Writable mount changed while checkpointing: ${destination}`);
      const archive = destination.slice(1).replaceAll('/', '__') + '.tar.gz';
      archiveMount(cfg, mount, path.join(dir, archive));
      writable.push({
        destination,
        type: mount.Type,
        source: mount.Type === 'volume' ? mount.Name : fs.realpathSync(mount.Source),
        archive,
      });
      hashList.push(archive);
    }

    const openclawArchive = 'openclaw-config.tar.gz';
    run('tar', ['-czf', path.join(dir, openclawArchive), '--numeric-owner', '--xattrs', '--acls',
      '-C', cfg.openclawConfigDir, '.'], { timeout: 900000 });
    run('tar', ['-tzf', path.join(dir, openclawArchive)], { timeout: 120000 });
    hashList.push(openclawArchive);

    const cronArchive = 'cron-sqlite.tar.gz';
    const sqliteBackup = path.join(dir, 'cron.sqlite3.backup');
    const sqliteAvailable = spawnSync('sqlite3', ['--version'], { encoding: 'utf8' }).status === 0;
    if (!sqliteAvailable) die('sqlite3 is required for a WAL-consistent cron backup; sidecar copying is unsafe');
    if (/['"\r\n]/.test(sqliteBackup)) die('Unsafe characters in temporary SQLite backup path');
    const result = spawnSync('sqlite3', [cfg.cronDb, `.backup '${sqliteBackup}'`],
      { encoding: 'utf8', timeout: 120000 });
    if (result.error || result.status !== 0) die('Unable to create a consistent SQLite cron backup');
    if (!fs.statSync(sqliteBackup).isFile() || fs.statSync(sqliteBackup).size === 0) {
      die('SQLite online backup did not produce a non-empty database');
    }
    fs.chmodSync(sqliteBackup, 0o600);
    const integrity = spawnSync('sqlite3', [sqliteBackup, 'PRAGMA integrity_check;'],
      { encoding: 'utf8', timeout: 120000 });
    if (integrity.error || integrity.status !== 0 || (integrity.stdout || '').trim() !== 'ok') {
      die('SQLite cron backup integrity check failed');
    }
    run('tar', ['-czf', path.join(dir, cronArchive), '-C', dir, path.basename(sqliteBackup)], { timeout: 900000 });
    fs.unlinkSync(sqliteBackup);
    run('tar', ['-tzf', path.join(dir, cronArchive)], { timeout: 120000 });
    hashList.push(cronArchive);

    const deploymentArchive = 'deployment-files.tar.gz';
    const deploymentFiles = archiveDeploymentFiles(cfg, path.join(dir, deploymentArchive));
    hashList.push(deploymentArchive);

    const sha256 = {};
    for (const fileName of hashList) sha256[fileName] = sha256File(path.join(dir, fileName));
    const manifest = {
      schemaVersion: 2,
      name,
      createdAt: new Date().toISOString(),
      images,
      database: { image: dbImage, ...dbIdentity },
      imageArchives: ['app-image.tar', 'operator-image.tar', 'kometa-image.tar',
        'gateway-image.tar', 'database-image.tar'],
      databaseDump: 'database.dump',
      openclawConfig: openclawArchive,
      cronSqlite: cronArchive,
      deploymentArchive,
      deploymentFiles,
      writable,
      sha256,
    };
    atomicJson(path.join(dir, 'manifest.json'), manifest);
    fsyncDirectory(dir);
    if (leaveStopped) stopped = false;
  } finally {
    if (databaseNetworks) connectDatabaseNetworks(cfg, databaseNetworks);
    if (stopped) startStack(cfg);
  }
  console.log(dir);
}

function loadManifest(dir) {
  const dirStat = fs.lstatSync(dir);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()
      || (process.platform === 'linux' && (dirStat.mode & 0o077) !== 0)) {
    die('Checkpoint must be a private real directory');
  }
  const manifestFile = path.join(dir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) die(`Checkpoint manifest missing: ${manifestFile}`);
  const manifestStat = fs.lstatSync(manifestFile);
  if (!manifestStat.isFile() || manifestStat.isSymbolicLink()
      || (process.platform === 'linux' && (manifestStat.mode & 0o077) !== 0)) {
    die('Checkpoint manifest must be a private regular file');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (manifest.schemaVersion !== 2 || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(manifest.name)
      || !manifest.images || !['app', 'operator', 'kometa', 'gateway'].every(key => IMAGE_ID.test(manifest.images[key]))
      || !manifest.database || !IMAGE_ID.test(manifest.database.image)
      || typeof manifest.database.name !== 'string'
      || typeof manifest.database.owner !== 'string'
      || !/^\d+$/.test(manifest.database.systemIdentifier || '')
      || !CHECKPOINT_FILE.test(manifest.databaseDump)
      || !CHECKPOINT_FILE.test(manifest.openclawConfig)
      || !CHECKPOINT_FILE.test(manifest.cronSqlite)
      || !CHECKPOINT_FILE.test(manifest.deploymentArchive)
      || !Array.isArray(manifest.deploymentFiles) || !manifest.deploymentFiles.length
      || manifest.deploymentFiles.some(file => !file || typeof file.source !== 'string'
        || !path.isAbsolute(file.source) || typeof file.archivePath !== 'string'
        || path.posix.isAbsolute(file.archivePath) || file.archivePath.includes('\\')
        || /[\u0000-\u001f\u007f]/.test(file.archivePath)
        || file.archivePath.split('/').some(part => !part || part === '.' || part === '..')
        || !['compose', 'active-image', 'reviewed-config', 'runtime-metadata', 'extra-host'].includes(file.kind)
        || !Number.isInteger(file.mode) || file.mode < 0 || file.mode > 0o777
        || !Number.isSafeInteger(file.uid) || file.uid < 0
        || !Number.isSafeInteger(file.gid) || file.gid < 0
        || !/^[a-f0-9]{64}$/.test(file.sha256))
      || !Array.isArray(manifest.imageArchives)
      || manifest.imageArchives.length !== 5
      || manifest.imageArchives.some(file => !CHECKPOINT_FILE.test(file))
      || !Array.isArray(manifest.writable) || manifest.writable.length !== REQUIRED_DESTINATIONS.length
      || !manifest.sha256 || typeof manifest.sha256 !== 'object' || Array.isArray(manifest.sha256)) {
    die('Invalid checkpoint manifest');
  }
  const destinations = new Set(manifest.writable.map(mount => mount.destination));
  const deploymentMembers = new Set(manifest.deploymentFiles.map(file => file.archivePath));
  const deploymentSources = new Set(manifest.deploymentFiles.map(file => file.source));
  if (deploymentMembers.size !== manifest.deploymentFiles.length
      || deploymentSources.size !== manifest.deploymentFiles.length) {
    die('Checkpoint deployment file inventory contains duplicate archive paths');
  }
  if (destinations.size !== REQUIRED_DESTINATIONS.length
      || REQUIRED_DESTINATIONS.some(destination => !destinations.has(destination))
      || manifest.writable.some(mount => !['bind', 'volume'].includes(mount.type)
        || !CHECKPOINT_FILE.test(mount.archive))) die('Checkpoint writable inventory is invalid');
  const expectedFiles = [...manifest.imageArchives, manifest.databaseDump, manifest.openclawConfig,
    manifest.cronSqlite, manifest.deploymentArchive, ...manifest.writable.map(mount => mount.archive)];
  if (new Set(expectedFiles).size !== expectedFiles.length
      || Object.keys(manifest.sha256).length !== expectedFiles.length
      || expectedFiles.some(file => !Object.hasOwn(manifest.sha256, file))) {
    die('Checkpoint hash inventory is incomplete or contains unreferenced files');
  }
  for (const [fileName, expected] of Object.entries(manifest.sha256)) {
    if (!/^[a-f0-9]{64}$/.test(expected)) die(`Invalid checkpoint hash: ${fileName}`);
    const file = path.join(dir, fileName);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()
        || (process.platform === 'linux' && (stat.mode & 0o077) !== 0)
        || sha256File(file) !== expected) {
      die(`Checkpoint hash mismatch: ${fileName}`);
    }
  }
  return manifest;
}

function archiveMetadata(file) {
  const text = run('tar', ['-xzOf', file, 'manifest.json'], { timeout: 120000 });
  const entries = JSON.parse(text);
  if (!Array.isArray(entries) || entries.length !== 1 || !Array.isArray(entries[0].RepoTags)
      || entries[0].RepoTags.length !== 1) die('Release archive must contain exactly one tagged image');
  const tag = entries[0].RepoTags[0];
  if (typeof tag !== 'string' || !tag.includes(':') || /[\s\r\n]/.test(tag)) {
    die('Release archive has an invalid image tag');
  }
  const { archiveImageId } = require('../lib/platformReleaseArchive');
  const imageId = archiveImageId(file, tag);
  return { tag, imageId };
}

function dockerSaveImageId(file) {
  let entries;
  try {
    entries = JSON.parse(require('node:child_process').execFileSync('tar',
      ['-xOf', file, '--', 'manifest.json'],
      { timeout: 120000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8'));
  } catch {
    die(`Invalid Docker-save archive: ${path.basename(file)}`);
  }
  if (!Array.isArray(entries) || entries.length !== 1
      || !/^(?:blobs\/sha256\/[a-f0-9]{64}|[a-f0-9]{64}\.json)$/.test(entries[0].Config || '')) {
    die(`Docker-save archive must contain exactly one valid image: ${path.basename(file)}`);
  }
  const configName = entries[0].Config;
  const configBytes = require('node:child_process').execFileSync('tar',
    ['-xOf', file, '--', configName], { timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
  const digest = crypto.createHash('sha256').update(configBytes).digest('hex');
  if (!configName.includes(digest)) die('Docker-save config digest mismatch');
  return `sha256:${digest}`;
}

function verifyArchiveFile(file, archive, expectedName) {
  if (!archive || archive.name !== expectedName || !fs.existsSync(file)) die(`Missing signed release asset: ${expectedName}`);
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size !== archive.bytes || sha256File(file) !== archive.sha256) {
    die(`Signed release asset failed byte-count or SHA-256 verification: ${expectedName}`);
  }
  const metadata = archiveMetadata(file);
  if (!IMAGE_ID.test(archive.image || '') || metadata.imageId !== archive.image) {
    die(`Release archive image identity differs from signed manifest: ${expectedName}`);
  }
  return metadata;
}

function verifySignedRelease(values, cfg) {
  const manifestFile = values.manifest, publicKeyFile = values['public-key'], appArchiveFile = values.archive;
  const operatorArchiveFile = values['operator-archive'];
  if (!manifestFile || !publicKeyFile || !appArchiveFile) die('Deploy requires --manifest, --public-key and --archive');
  for (const file of [manifestFile, publicKeyFile, appArchiveFile, ...(operatorArchiveFile ? [operatorArchiveFile] : [])]) {
    if (!path.isAbsolute(file) || !fs.existsSync(file)) die('Signed manifest, pinned public key or image archive missing');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) die('Signed release inputs must be regular files');
  }
  const { validateManifest } = require('../lib/platformRelease');
  const envelope = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const publicKey = fs.readFileSync(publicKeyFile, 'utf8');
  if (sha256File(publicKeyFile) !== cfg.releaseTrust.publicKeySha256) die('Release public key does not match the reviewed pin');
  const trust = { url: cfg.releaseTrust.manifestUrl, repository: cfg.releaseTrust.repository, publicKey };
  const release = validateManifest(envelope, trust);
  const app = verifyArchiveFile(appArchiveFile, release.archive, 'athena-app.tar.gz');
  let operator = null;
  if (release.operator) {
    if (!operatorArchiveFile) die('Signed release includes an operator archive; --operator-archive is required');
    operator = verifyArchiveFile(operatorArchiveFile, release.operator.archive, 'athena-operator.tar.gz');
    if (!cfg.services.operator) die('Reviewed config has no Compose operator service');
  } else if (operatorArchiveFile) {
    die('Operator archive supplied for a release that does not sign one');
  }
  return { release, appArchiveFile, operatorArchiveFile, app, operator };
}

function checkTarEntries(file, gzip = true) {
  const entries = run('tar', [gzip ? '-tzf' : '-tf', file], { timeout: 120000 })
    .split(/\r?\n/).filter(Boolean);
  const details = run('tar', [gzip ? '-tvzf' : '-tvf', file], { timeout: 120000 })
    .split(/\r?\n/).filter(Boolean);
  if (!entries.length || entries.some(entry => path.posix.isAbsolute(entry)
      || entry.split('/').includes('..') || entry.includes('\\') || entry.includes('\0'))) {
    die(`Archive contains unsafe or empty paths: ${path.basename(file)}`);
  }
  if (details.length !== entries.length || details.some(entry => !/^(?:-|d)/.test(entry))) {
    die(`Archive contains unsupported file types: ${path.basename(file)}`);
  }
  return entries;
}

function persistActiveImageSelection(cfg, images, composeCommand = compose) {
  const active = JSON.parse(fs.readFileSync(cfg.activeImageFile, 'utf8'));
  const services = { ...active.services };
  for (const [service, image] of [[cfg.services.app, images.app], [cfg.services.migration, images.app]]) {
    services[service] = { ...(services[service] || {}), image };
  }
  if (images.operator) {
    if (!cfg.services.operator) die('Signed operator image requires an explicitly reviewed Compose operator service');
    services[cfg.services.operator] = { ...(services[cfg.services.operator] || {}), image: images.operator };
  }
  atomicJson(cfg.activeImageFile, { ...active, services });
  const resolved = JSON.parse(composeCommand(cfg, ['config', '--format', 'json']));
  for (const service of [cfg.services.app, cfg.services.migration]) {
    if (resolved.services?.[service]?.image !== images.app) {
      die(`Normal Compose config did not select the signed app image for ${service}`);
    }
  }
  if (images.operator && resolved.services?.[cfg.services.operator]?.image !== images.operator) {
    die('Normal Compose config did not select the signed operator image');
  }
}

function deploy(values, lockHeld = false) {
  if (values.yes !== true) die('Deploy requires --yes; no production action runs by default');
  const cfg = readConfig(values.config);
  if (!lockHeld) return withHostLock(cfg, () => deploy(values, true));
  const signed = verifySignedRelease(values, cfg);
  const { release } = signed;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(release.version)) {
    die('Signed release version cannot be represented as a Docker image tag');
  }
  const checkpointName = values.positional;
  if (!checkpointName) die('Deploy requires an explicit checkpoint name');

  const appRef = `${cfg.images.appRepository}:v${release.version}`;
  const operatorRef = signed.operator ? `${cfg.images.operatorRepository}:v${release.version}` : null;
  const imageRefs = { app: appRef };
  if (signed.operator) {
    imageRefs.operator = operatorRef;
  }

  let checkpointCompleted = false, imageSelectionChangeAttempted = false, migrationStarted = false;
  let composeDeploymentStarted = false, verified = false;
  try {
    checkpoint(checkpointName, cfg, { leaveStopped: true, lockHeld: true });
    checkpointCompleted = true;
    restoreDryRun({ config: values.config, positional: checkpointName }, true);
    docker(['load', '--input', signed.appArchiveFile], 900000);
    if (docker(['image', 'inspect', '--format', '{{.Id}}', signed.app.imageId]) !== signed.app.imageId) {
      die('Loaded app image does not match the signed archive identity');
    }
    docker(['tag', signed.app.imageId, appRef]);
    if (signed.operator) {
      docker(['load', '--input', signed.operatorArchiveFile], 900000);
      if (docker(['image', 'inspect', '--format', '{{.Id}}', signed.operator.imageId]) !== signed.operator.imageId) {
        die('Loaded operator image does not match the signed archive identity');
      }
      docker(['tag', signed.operator.imageId, operatorRef]);
    }
    imageSelectionChangeAttempted = true;
    persistActiveImageSelection(cfg, imageRefs);
    if (release.migrationRequired) {
      migrationStarted = true;
      compose(cfg, ['run', '--rm', '--no-deps', '--name',
        `athena-migrate-${crypto.randomUUID()}`, '--entrypoint', cfg.migration.entrypoint,
        cfg.services.migration, ...cfg.migration.args], 900000);
    }
    const deployServices = [cfg.services.app];
    if (imageRefs.operator) deployServices.push(cfg.services.operator);
    composeDeploymentStarted = true;
    compose(cfg, ['up', '-d', '--no-deps', '--no-build', '--force-recreate', ...deployServices], 900000);

    const runningAppImage = docker(['inspect', '--format', '{{.Image}}', cfg.containers.app]);
    if (runningAppImage !== signed.app.imageId) die('Running app image differs from the signed image identity');
    waitHealthy(cfg.containers.app);
    const runningVersion = docker(['exec', cfg.containers.app, 'node', '-p',
      "require('/app/package.json').version"]);
    if (runningVersion !== release.version) die('Running app package version differs from signed release');
    if (signed.operator) {
      const runningOperatorImage = docker(['inspect', '--format', '{{.Image}}', cfg.containers.operator]);
      if (runningOperatorImage !== signed.operator.imageId) die('Running operator image differs from signed identity');
    }
    startContainers([cfg.containers.operator, cfg.containers.kometa, cfg.containers.gateway]);
    for (const key of ['operator', 'kometa', 'gateway']) {
      if (docker(['inspect', '--format', '{{.State.Running}}', cfg.containers[key]]) !== 'true') {
        die(`${key} container did not start after deployment`);
      }
    }
    verified = true;
    console.log(`Deployment verified at version ${release.version}; checkpoint ${checkpointName}`);
  } finally {
    if (!verified) {
      if (composeDeploymentStarted) {
        try { stopStack(cfg); }
        catch (error) { console.error(`Unable to stop writers after unverified deployment: ${error.message}`); }
      }
      if (checkpointCompleted) {
        if (!imageSelectionChangeAttempted && !migrationStarted && !composeDeploymentStarted) startStack(cfg);
      }
    }
  }
}

function restoreDryRun(values, lockHeld = false) {
  const cfg = readConfig(values.config);
  if (!lockHeld) return withHostLock(cfg, () => restoreDryRun(values, true));
  const name = values.positional;
  if (!name || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name)) {
    die('Usage: full-checkpoint-deploy restore-dry-run --config REVIEWED.json CHECKPOINT');
  }
  const dir = path.join(cfg.checkpointDir, name);
  const manifest = loadManifest(dir);
  if (manifest.name !== name) {
    die('Checkpoint identity does not match requested name');
  }
  assertCheckpointDatabaseIdentity(manifest.database, cfg, databaseIdentity(cfg));

  for (const file of manifest.imageArchives) {
    run('tar', ['-tf', path.join(dir, file)], { timeout: 120000, capture: false });
  }
  checkTarEntries(path.join(dir, manifest.openclawConfig));
  checkTarEntries(path.join(dir, manifest.cronSqlite));
  for (const mount of manifest.writable) checkTarEntries(path.join(dir, mount.archive));
  const deploymentArchive = path.join(dir, manifest.deploymentArchive);
  const deploymentMembers = checkTarEntries(deploymentArchive);
  if (deploymentMembers.length !== manifest.deploymentFiles.length
      || manifest.deploymentFiles.some(file => !deploymentMembers.includes(file.archivePath))) {
    die('Checkpoint deployment file archive differs from its manifest inventory');
  }

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-restore-dry-run-'));
  const dbContainer = `athena-restore-dry-run-${crypto.randomUUID()}`;
  const passwordFile = path.join(temp, 'pg-password');
  let createAttempted = false;
  try {
    fs.writeFileSync(passwordFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
    assertRestoreMemory(cfg.database.restoreTmpfsSize, cfg.database.restoreMemoryLimit, os.freemem());
    const imageArchives = [
      ['app', 'app-image.tar'], ['operator', 'operator-image.tar'],
      ['kometa', 'kometa-image.tar'], ['gateway', 'gateway-image.tar'],
      ['database', 'database-image.tar'],
    ];
    for (const [key, file] of imageArchives) {
      if (!manifest.imageArchives.includes(file)) die(`Checkpoint is missing ${key} image archive`);
      const id = key === 'database' ? manifest.database.image : manifest.images[key];
      if (dockerSaveImageId(path.join(dir, file)) !== id) {
        die(`Checkpoint ${key} archive identity mismatch`);
      }
      if (docker(['image', 'inspect', '--format', '{{.Id}}', id]) !== id) {
        die(`Checkpoint ${key} image is not available for isolated restore validation`);
      }
    }
    for (const mount of manifest.writable) {
      const target = path.join(temp, 'mounts', mount.destination.slice(1).replaceAll('/', '__'));
      fs.mkdirSync(target, { recursive: true });
      run('tar', ['-xzf', path.join(dir, mount.archive), '--no-same-owner', '--no-same-permissions',
        '-C', target], { timeout: 900000 });
    }
    const configTarget = path.join(temp, 'openclaw');
    const cronTarget = path.join(temp, 'cron');
    fs.mkdirSync(configTarget, { recursive: true });
    fs.mkdirSync(cronTarget, { recursive: true });
    run('tar', ['-xzf', path.join(dir, manifest.openclawConfig), '--no-same-owner',
      '--no-same-permissions', '-C', configTarget], { timeout: 900000 });
    run('tar', ['-xzf', path.join(dir, manifest.cronSqlite), '--no-same-owner',
      '--no-same-permissions', '-C', cronTarget], { timeout: 900000 });
    const deploymentTarget = path.join(temp, 'deployment');
    fs.mkdirSync(deploymentTarget, { recursive: true });
    run('tar', ['-xzf', deploymentArchive, '--same-owner', '--same-permissions',
      '-C', deploymentTarget], { timeout: 900000 });
    for (const file of manifest.deploymentFiles) {
      const restored = path.join(deploymentTarget, ...file.archivePath.split('/'));
      const stat = fs.lstatSync(restored);
      if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== file.mode
          || stat.uid !== file.uid || stat.gid !== file.gid || sha256File(restored) !== file.sha256) {
        die(`Deployment file restore validation failed: ${file.source}`);
      }
    }
    const sqliteBackup = path.join(cronTarget, 'cron.sqlite3.backup');
    const sqliteCheck = spawnSync('sqlite3', [sqliteBackup, 'PRAGMA integrity_check;'],
      { encoding: 'utf8', timeout: 120000 });
    if (sqliteCheck.error || sqliteCheck.status !== 0 || (sqliteCheck.stdout || '').trim() !== 'ok') {
      die('Disposable cron SQLite integrity validation failed');
    }

    const dbImage = manifest.database.image;
    createAttempted = true;
    docker(['run', '-d', '--network', 'none', '--name', dbContainer,
      '--rm', '--memory', cfg.database.restoreMemoryLimit,
      '--mount', `type=bind,source=${passwordFile},target=/run/secrets/pg-password,readonly`,
      '-e', 'POSTGRES_PASSWORD_FILE=/run/secrets/pg-password',
      '-e', `POSTGRES_USER=${cfg.database.adminUser}`,
      '-e', 'POSTGRES_DB=postgres',
      '--tmpfs', `${cfg.database.dataDir}:rw,nosuid,nodev,size=${cfg.database.restoreTmpfsSize}`, dbImage], 300000);
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      const probe = spawnSync('docker', ['exec', dbContainer, 'pg_isready',
        '-U', cfg.database.adminUser, '-d', 'postgres'], { encoding: 'utf8', timeout: 10000 });
      if (probe.status === 0) ready = true;
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    }
    if (!ready) die('Disposable PostgreSQL did not become ready');
    for (const role of cfg.database.restoreRoles) {
      if (role === cfg.database.adminUser) continue;
      docker(['exec', dbContainer, 'psql', '-X', '-U', cfg.database.adminUser, '-d', 'postgres',
        '-v', 'ON_ERROR_STOP=1', '-c', `CREATE ROLE "${role}"`]);
    }
    docker(['exec', dbContainer, 'createdb', '-U', cfg.database.adminUser,
      '-O', cfg.database.owner, cfg.database.name]);
    run('docker', ['exec', '-i', dbContainer, 'pg_restore', '-U', cfg.database.adminUser,
      '-d', cfg.database.name, '--exit-on-error', '--single-transaction'],
    { inputFile: path.join(dir, manifest.databaseDump), timeout: 900000 });
    console.log(`Checkpoint ${name} passed isolated restore validation; no live restore performed`);
  } finally {
    try {
      if (createAttempted) {
        let inspection = spawnSync('docker', ['inspect', dbContainer], { encoding: 'utf8', timeout: 30000 });
        if (inspection.status === 0) {
          docker(['rm', '-f', dbContainer]);
          inspection = spawnSync('docker', ['inspect', dbContainer], { encoding: 'utf8', timeout: 30000 });
        }
        if (inspection.status !== 1 || !/No such (?:object|container)/i.test(inspection.stderr || '')) {
          die(`Disposable restore container cleanup could not be verified: ${dbContainer}`);
        }
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
}

function usage() {
  console.log(`Usage:
  full-checkpoint-deploy checkpoint --config REVIEWED.json --yes NAME
  full-checkpoint-deploy deploy --config REVIEWED.json --manifest FILE --public-key FILE --archive FILE [--operator-archive FILE] --yes NAME
  full-checkpoint-deploy restore-dry-run --config REVIEWED.json NAME`);
}

function main() {
  process.umask(0o077);
  const { command, values } = parseArgs(process.argv.slice(2));
  if (!command || command === '--help' || command === 'help') return usage();
  if (process.platform !== 'linux') die('Manual host checkpoint/deploy supports Linux only');
  assertNodeVersion();
  if (command === 'checkpoint') {
    if (values.yes !== true) die('Checkpoint requires --yes because it stops live writers');
    return checkpoint(values.positional, readConfig(values.config));
  }
  if (command === 'deploy') return deploy(values);
  if (command === 'restore-dry-run') return restoreDryRun(values);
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

module.exports = {
  REQUIRED_DESTINATIONS, parseArgs, readConfig, sha256File, loadManifest,
  verifyArchiveFile, verifySignedRelease, dockerSaveImageId, checkTarEntries,
  persistActiveImageSelection, archiveDeploymentFiles, restoreDryRun,
  dbQuiescence, terminateDatabaseClients, getDatabaseNetworks,
  connectDatabaseNetworks, isolateDatabaseNetworks, verifyNoOtherWriters,
  assertCheckpointDatabaseIdentity, assertNodeVersion, isPrivateConfigMode, parseLsofPids,
  lsofPids, verifyNoHostOpenFiles,
  resourceKey, mountsConflict, archiveMount, assertGatewayConfigMount,
  lsofArguments, verifyNamedVolumeArchive,
};
