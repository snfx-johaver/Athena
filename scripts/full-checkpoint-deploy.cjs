#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { verifyBoardPublisherStage } =
  require('../integrations/openclaw/package-board-publisher');
const {
  metadata: publisherConfigMetadata, replacePublisherConfig, restorePublisherConfigFromVerifiedFile,
} = require('./full-checkpoint-publisher-config.cjs');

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
const CHECKPOINT_MANIFEST_VERSION = 4;
const DATABASE_HBA_SNAPSHOT = 'database-hba.original';
const DATABASE_HBA_RECOVERY_METADATA = 'database-hba-recovery.json';
const WRITER_STATES_RECOVERY_FILE = 'writer-states.original.json';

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
      encoding: options.raw ? null : 'utf8',
      timeout: options.timeout || 120000,
      maxBuffer: options.maxBuffer || 64 * 1024 * 1024,
      env: options.env || process.env,
      stdio: [
        inputFd !== undefined ? inputFd : (options.input !== undefined ? 'pipe' : 'ignore'),
        outputFd !== undefined ? outputFd : (options.capture === false ? 'ignore' : 'pipe'),
        'pipe',
      ],
      input: options.input,
    });
    if (result.error || result.status !== 0) {
      throw new Error(`${program} failed (${result.error?.code || result.status})`);
    }
    return options.raw ? result.stdout : (result.stdout || '').trim();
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

function boardPublisherFullManifest(stage) {
  const files = [];
  function walk(directory, relative = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const nextRelative = relative ? `${relative}/${entry.name}` : entry.name;
      const target = path.join(directory, entry.name);
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) {
        files.push({ path: nextRelative, kind: 'symlink', target: fs.readlinkSync(target) });
      } else if (stat.isDirectory()) {
        walk(target, nextRelative);
      } else if (stat.isFile()) {
        const content = fs.readFileSync(target);
        files.push({ path: nextRelative, kind: 'file', bytes: content.length,
          sha256: crypto.createHash('sha256').update(content).digest('hex') });
      } else {
        die(`Board Publisher stage contains unsupported entry: ${nextRelative}`);
      }
    }
  }
  walk(stage);
  if (!files.length) die('Board Publisher release stage is empty');
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { files };
}

function verifyBoardPublisherPackagingMounts(mounts) {
  if (!Array.isArray(mounts) || mounts.some(mount =>
    !mount || typeof mount.Destination !== 'string'
      || !path.posix.isAbsolute(mount.Destination)
      || pathsOverlap(mount.Destination, '/app'))) {
    die('Signed-image packaging container has an invalid or app-shadowing mount');
  }
}

function prepareBoardPublisherStage(parent, imageId) {
  if (typeof parent !== 'string' || !path.isAbsolute(parent) || !fs.existsSync(parent)) {
    die('Board Publisher staging parent must be an existing absolute directory');
  }
  if (!IMAGE_ID.test(imageId)) die('Board Publisher staging requires the signed app image identity');
  const hostStage = path.join(parent, 'stage');
  const containerStage = `/tmp/snfx-board-publisher-release-${crypto.randomUUID()}`;
  let container;
  try {
    container = docker([
      'create', '--network', 'none', '--entrypoint', 'node', imageId, '-e',
      `const {packageBoardPublisher}=require('/app/integrations/openclaw/package-board-publisher');process.stdout.write(JSON.stringify(packageBoardPublisher(process.argv[1])))`,
      containerStage,
    ], 120000);
    if (!/^[a-f0-9]{12,64}$/.test(container)) die('Unable to identify signed-image packaging container');
    if (docker(['inspect', '--format', '{{.Image}}', container]) !== imageId) {
      die('Board Publisher packaging container does not use the signed app image');
    }
    let mounts;
    try { mounts = JSON.parse(docker(['inspect', '--format', '{{json .Mounts}}', container])); }
    catch { die('Unable to inspect signed-image packaging mounts'); }
    verifyBoardPublisherPackagingMounts(mounts);
    const packageOutput = docker(['start', '--attach', container], 120000);
    if (docker(['inspect', '--format', '{{.State.ExitCode}}', container]) !== '0') {
      die('Signed-image Board Publisher packaging process failed');
    }
    let packaged;
    try { packaged = JSON.parse(packageOutput); }
    catch { die('Signed app image did not return a Board Publisher package manifest'); }
    if (!packaged || !Array.isArray(packaged.files)) {
      die('Signed app image returned an invalid Board Publisher package manifest');
    }
    run('docker', ['cp', `${container}:${containerStage}`, hostStage], { timeout: 120000 });
    const npm = spawnSync('npm', [
      'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund',
    ], {
      cwd: hostStage,
      encoding: 'utf8',
      timeout: 120000,
    });
    if (npm.error || npm.status !== 0) {
      die(`Board Publisher dependency lock install failed: ${npm.error?.message || npm.status}`);
    }
    verifyBoardPublisherStage(hostStage, packaged.files);
    return { stage: hostStage, sourceManifest: packaged.files,
      releaseManifest: boardPublisherFullManifest(hostStage) };
  } finally {
    if (container && /^[a-f0-9]{12,64}$/.test(container)) {
      try { docker(['rm', '-f', container], 30000); }
      catch (error) { console.error(`Unable to remove signed-image packaging container: ${error.message}`); }
    }
  }
}

function planBoardPublisherConfig(config, previousPath, nextPath) {
  if (!isRecord(config) || !Array.isArray(config.plugins?.load?.paths)
      || typeof previousPath !== 'string' || typeof nextPath !== 'string'
      || !path.posix.isAbsolute(previousPath) || !path.posix.isAbsolute(nextPath)
      || path.posix.normalize(previousPath) !== previousPath
      || path.posix.normalize(nextPath) !== nextPath
      || previousPath === nextPath) {
    die('Board Publisher config switch requires distinct absolute paths and an explicit load path array');
  }
  const paths = config.plugins.load.paths;
  if (paths.some(item => typeof item !== 'string')
      || paths.filter(item => item === previousPath).length !== 1
      || paths.some(item => item !== previousPath
        && path.posix.isAbsolute(item)
        && [previousPath, nextPath].includes(path.posix.normalize(item)))) {
    die('Board Publisher config switch has an ambiguous or unexpected source selection');
  }
  const next = structuredClone(config);
  next.plugins.load.paths[paths.indexOf(previousPath)] = nextPath;
  return next;
}

function verifyBoardPublisherReloadReceipt(text, expectedEntry) {
  let receipt;
  try {
    receipt = JSON.parse(text);
  } catch {
    die('Board Publisher reload did not return a JSON receipt');
  }
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    die('Board Publisher reload receipt is not a stock runtime object');
  }
  if (Object.hasOwn(receipt, 'error') || receipt.ok !== true
      || /^(?:error|failed|partial)$/i.test(receipt.status || '')) {
    die('Board Publisher reload returned an error or partial receipt');
  }
  if (receipt.restartRequired !== false) {
    die('Board Publisher reload requires a coordinated Gateway restart or returned partial state');
  }
  if (!receipt.runtime || typeof receipt.runtime !== 'object' || Array.isArray(receipt.runtime)) {
    die('Board Publisher reload receipt did not confirm a runtime generation');
  }
  const generation = receipt.runtime.generation;
  if (!((typeof generation === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(generation))
      || (Number.isSafeInteger(generation) && generation >= 0))) {
    die('Board Publisher reload receipt has no valid runtime generation');
  }
  const id = 'snfx-board-publisher';
  if (typeof expectedEntry !== 'string' || !path.posix.isAbsolute(expectedEntry)
      || !Array.isArray(receipt.runtime.pluginIds) || !receipt.runtime.pluginIds.includes(id)
      || receipt.runtime.selectedEntries?.[id] !== expectedEntry) {
    die('Board Publisher reload did not select the expected source in the runtime generation');
  }
  if (receipt.warnings !== undefined && (!Array.isArray(receipt.warnings)
      || receipt.warnings.some(warning => typeof warning !== 'string'))) {
    die('Board Publisher reload receipt has invalid warnings');
  }
  return receipt;
}

function boardPublisherInspectResult(receiptText, config) {
  let receipt;
  try { receipt = JSON.parse(receiptText); }
  catch { die('Board Publisher runtime inspection did not return JSON'); }
  const plugin = receipt?.plugin;
  const active = receipt?.gatewayRuntime?.state === 'active';
  if (!plugin || typeof plugin !== 'object'
      || plugin.id !== 'snfx-board-publisher'
      || plugin.status !== 'loaded'
      || plugin.enabled !== true
      || plugin.activated !== true
      || plugin.imported !== true) {
    die('Board Publisher runtime inspection is not positively loaded and active');
  }
  if (!active) {
    die('Board Publisher runtime inspection does not report an active Gateway runtime');
  }
  if (plugin.dependencyStatus?.requiredInstalled !== true
      || !Array.isArray(plugin.dependencyStatus?.missing)
      || plugin.dependencyStatus.missing.length !== 0) {
    die('Board Publisher runtime inspection does not confirm required dependencies');
  }
  if (typeof plugin.source !== 'string' || typeof plugin.rootDir !== 'string'
      || !path.posix.isAbsolute(plugin.source) || !path.posix.isAbsolute(plugin.rootDir)
      || !plugin.source.startsWith(`${path.posix.normalize(plugin.rootDir).replace(/\/+$/, '')}/`)
      || !/(?:^|\/)(?:publisher|snfx-board-publisher)$/.test(path.posix.normalize(plugin.rootDir))) {
    die('Board Publisher runtime inspection did not identify a safe installed plugin root');
  }
  const root = path.posix.normalize(plugin.rootDir);
  const entry = `${root}/index.mjs`;
  const paths = config?.plugins?.load?.paths;
  const explicitlySelected = Array.isArray(paths)
    && paths.every(item => typeof item === 'string' && path.posix.isAbsolute(item)
      && path.posix.normalize(item) === item
      && (item === root || (item !== '/' && !root.startsWith(`${item}/`) && !item.startsWith(`${root}/`))))
    && paths.filter(item => item === root).length === 1;
  if ((receipt.diagnostics !== undefined && !Array.isArray(receipt.diagnostics))
      || (Array.isArray(receipt.diagnostics) && receipt.diagnostics.length > 1)
      || (receipt.diagnostics || []).some(diagnostic =>
        !isRecord(diagnostic)
        || diagnostic.level !== 'info'
        || diagnostic.code !== 'explicit-config-plugin-selection'
        || diagnostic.pluginId !== 'snfx-board-publisher'
        || !explicitlySelected
        || plugin.source !== entry
        || typeof diagnostic.source !== 'string'
        || !path.posix.isAbsolute(diagnostic.source)
        || path.posix.normalize(diagnostic.source) !== diagnostic.source
        || diagnostic.source === entry
        || diagnostic.source === root
        || diagnostic.source.startsWith(`${root}/`)
        || root.startsWith(`${diagnostic.source}/`)
        || paths.some(item => item !== root && path.posix.isAbsolute(item)
          && (diagnostic.source === path.posix.normalize(item)
            || diagnostic.source.startsWith(`${path.posix.normalize(item)}/`)))
        || diagnostic.message !== 'duplicate plugin id resolved by explicit config-selected plugin; '
          + `global plugin will be overridden by config plugin (${entry})`)) {
    die('Board Publisher runtime inspection reports an unresolved plugin selection or load error');
  }
  return { root, active };
}

function boardPublisherInspectPath(receiptText, config) {
  return boardPublisherInspectResult(receiptText, config).root;
}

function boardPublisherInstalledManifest(cfg, installedPath) {
  if (!/^\/[a-zA-Z0-9._/-]+$/.test(installedPath)
      || installedPath.includes('/../') || installedPath.endsWith('/..')
      || !installedPath.includes('/snfx-board-publisher/')
      && !installedPath.endsWith('/snfx-board-publisher')
      && !installedPath.endsWith('/publisher')) {
    die('Board Publisher installed plugin path is unsafe');
  }
  const source = `
const fs=require('fs'),crypto=require('crypto'),path=require('path');
const root=process.argv[1],files=[];
function walk(directory,relative=''){for(const name of fs.readdirSync(directory).sort()){const next=relative?relative+'/'+name:name,target=path.join(directory,name),stat=fs.lstatSync(target);if(stat.isSymbolicLink())files.push({path:next,kind:'symlink',target:fs.readlinkSync(target)});else if(stat.isDirectory())walk(target,next);else if(stat.isFile()){const content=fs.readFileSync(target);files.push({path:next,kind:'file',bytes:content.length,sha256:crypto.createHash('sha256').update(content).digest('hex')});}else throw new Error('unsupported installed entry '+next);}}
walk(root);files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);process.stdout.write(JSON.stringify({files}));
`;
  const text = docker([
    'exec', cfg.containers.gateway, 'node', '-e', source, installedPath,
  ], 120000);
  let receipt;
  try { receipt = JSON.parse(text); }
  catch { die('Board Publisher installed-file inventory did not return JSON'); }
  if (!receipt || !Array.isArray(receipt.files) || !receipt.files.length) {
    die('Board Publisher installed-file inventory is incomplete');
  }
  return receipt.files;
}

function verifyBoardPublisherInstalledFiles(expectedFiles, actualFiles, expectedLabel = 'prepared Publisher stage') {
  const canonical = value => JSON.stringify(value);
  if (canonical(expectedFiles) !== canonical(actualFiles)) {
    die(`Board Publisher installed file set, byte counts or SHA-256 hashes differ from the ${expectedLabel}`);
  }
}

function verifyBoardPublisherCliHelp(command, help) {
  const required = {
    reload: ['--json'],
    inspect: ['--runtime', '--json'],
  }[command];
  if (!required || typeof help !== 'string'
      || !new RegExp(`^Usage: openclaw plugins ${command}(?:\\b|\\|)`, 'm').test(help)
      || required.some(option => !new RegExp(`^\\s+${option}(?:\\s|,|$)`, 'm').test(help))) {
    die(`Board Publisher stock CLI is missing required ${command} capabilities`);
  }
}

function verifyBoardPublisherStockCli(cfg) {
  for (const command of ['reload', 'inspect']) {
    const help = docker([
      'exec', cfg.containers.gateway, 'openclaw', 'plugins', command, '--help',
    ], 30000);
    verifyBoardPublisherCliHelp(command, help);
  }
}

function assertPublisherMountPaths(location, paths) {
  if (!Array.isArray(location.otherMounts) || !Array.isArray(paths)
      || paths.some(item => typeof item !== 'string' || !path.posix.isAbsolute(item)
        || path.posix.normalize(item) !== item || !item.startsWith(`${location.mountPath}/`))) {
    die('Publisher Gateway paths or mount inventory are invalid');
  }
  for (const mount of location.otherMounts) {
    if (paths.some(item => item === mount || item.startsWith(`${mount}/`)
        || mount.startsWith(`${item}/`) || mount === '/')) {
      die('Publisher Gateway path is shadowed by another mount');
    }
  }
}

function boardPublisherConfigLocation(configDir, mounts, configPath) {
  if (!Array.isArray(mounts) || mounts.some(mount =>
    !mount || typeof mount.Destination !== 'string'
      || !path.posix.isAbsolute(mount.Destination)
      || path.posix.normalize(mount.Destination) !== mount.Destination)) {
    die('Publisher Gateway mount inventory is invalid');
  }
  const matching = mounts.filter(mount => mount.Type === 'bind' && mount.RW
    && mount.Source === configDir);
  if (matching.length !== 1 || typeof matching[0].Destination !== 'string'
      || !path.posix.isAbsolute(matching[0].Destination)) {
    die('Publisher requires one exact writable Gateway config bind mount');
  }
  const mountPath = path.posix.normalize(matching[0].Destination);
  if (mountPath === '/') {
    die('Publisher Gateway config mount is shadowed or unsafe');
  }
  if (typeof configPath !== 'string' || path.posix.normalize(configPath) !== configPath
      || !configPath.startsWith(`${mountPath}/`)) {
    die('Publisher Gateway config path is not inside the reviewed config mount');
  }
  const relative = path.posix.relative(mountPath, configPath);
  if (!relative || relative.startsWith('../') || path.posix.isAbsolute(relative)) {
    die('Publisher Gateway config path is unsafe');
  }
  const location = {
    mountPath, relative,
    otherMounts: mounts.filter(mount => mount !== matching[0]).map(mount => mount.Destination),
  };
  assertPublisherMountPaths(location, [configPath]);
  return location;
}

function inspectBoardPublisherMounts(cfg) {
  const mounts = inspectMounts(cfg.containers.gateway);
  return mounts.map(mount => ({
    ...mount,
    Source: mount.Type === 'bind' ? fs.realpathSync(mount.Source) : mount.Source,
  }));
}

function inspectBoardPublisherConfig(cfg, checkpointRelative) {
  const mounts = inspectBoardPublisherMounts(cfg);
  const rawEnv = JSON.parse(docker(['inspect', '--format', '{{json .Config.Env}}', cfg.containers.gateway]));
  if (!Array.isArray(rawEnv)) die('Cannot inspect Gateway configuration environment');
  const env = {};
  for (const entry of rawEnv) {
    if (typeof entry !== 'string') die('Gateway configuration environment is invalid');
    const split = entry.indexOf('=');
    if (split < 1) continue;
    const key = entry.slice(0, split);
    if (!['HOME', 'OPENCLAW_STATE_DIR', 'OPENCLAW_CONFIG_PATH'].includes(key)) continue;
    if (Object.hasOwn(env, key)) die('Gateway configuration environment contains duplicate path keys');
    env[key] = entry.slice(split + 1);
  }
  const configDir = fs.realpathSync(cfg.openclawConfigDir);
  let configPath;
  if (checkpointRelative !== undefined) {
    if (typeof checkpointRelative !== 'string' || !checkpointRelative
        || path.posix.isAbsolute(checkpointRelative)
        || checkpointRelative.split('/').some(part => !part || part === '.' || part === '..')) {
      die('Publisher checkpoint config path is unsafe');
    }
    const matches = mounts.filter(mount => mount.Type === 'bind' && mount.RW && mount.Source === configDir);
    if (matches.length !== 1) die('Publisher requires one exact writable Gateway config bind mount');
    configPath = path.posix.join(matches[0].Destination, checkpointRelative);
    const stateDir = env.OPENCLAW_STATE_DIR
      || (env.HOME && path.posix.join(env.HOME, '.openclaw'));
    const configuredPath = env.OPENCLAW_CONFIG_PATH
      || (stateDir && path.posix.join(stateDir, 'openclaw.json'));
    if (configuredPath && configuredPath !== configPath) die('Publisher Gateway config path changed');
    const running = docker(['inspect', '--format', '{{.State.Running}}', cfg.containers.gateway]);
    if (running !== 'true' && running !== 'false') die('Cannot inspect Gateway running state');
    if (running === 'true'
        && docker(['exec', cfg.containers.gateway, 'openclaw', 'config', 'file'], 30000) !== configPath) {
      die('Publisher Gateway config path changed');
    }
  } else {
    configPath = docker(['exec', cfg.containers.gateway, 'openclaw', 'config', 'file'], 30000);
  }
  const location = boardPublisherConfigLocation(configDir, mounts, configPath);
  const file = path.join(configDir, ...location.relative.split('/'));
  if (fs.realpathSync(file) !== file) die('Publisher config path must not use symbolic links');
  publisherConfigMetadata(file);
  return { ...location, configDir, file };
}

function assertPublisherSymlinkWithinSource(target, root) {
  const resolved = fs.realpathSync(target);
  const relative = path.relative(root, resolved);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    die('Publisher source contains a symbolic link outside the release source');
  }
}

function stageBoardPublisherSource(prepared, location) {
  const owner = fs.statSync(location.file);
  const name = `.athena-publisher-${crypto.randomUUID()}`;
  const parent = path.join(location.configDir, name);
  const stage = path.join(parent, 'publisher');
  const containerPath = path.posix.join(location.mountPath, name, 'publisher');
  assertPublisherMountPaths(location, [containerPath]);
  fs.mkdirSync(parent, { mode: 0o755 });
  let complete = false;
  try {
    fs.chownSync(parent, owner.uid, owner.gid);
    fs.chmodSync(parent, 0o755);
    fs.cpSync(prepared.stage, stage, {
      recursive: true, dereference: false, verbatimSymlinks: true, errorOnExist: true, force: false,
    });
    const stagedManifest = boardPublisherFullManifest(stage);
    verifyBoardPublisherInstalledFiles(prepared.releaseManifest.files, stagedManifest.files);
    const root = fs.realpathSync(stage);
    function secureAndSync(target) {
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) {
        assertPublisherSymlinkWithinSource(target, root);
        fs.lchownSync(target, owner.uid, owner.gid);
      } else if (stat.isDirectory()) {
        fs.chownSync(target, owner.uid, owner.gid);
        fs.chmodSync(target, stat.mode & 0o7777 & ~0o002);
        for (const entry of fs.readdirSync(target)) secureAndSync(path.join(target, entry));
        fsyncDirectory(target);
      } else if (stat.isFile()) {
        fs.chownSync(target, owner.uid, owner.gid);
        const fd = fs.openSync(target, 'r');
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      } else {
        die('Publisher stage contains an unsupported file type');
      }
    }
    secureAndSync(stage);
    fsyncDirectory(parent);
    fsyncDirectory(location.configDir);
    verifyBoardPublisherInstalledFiles(prepared.releaseManifest.files, boardPublisherFullManifest(stage).files);
    complete = true;
    return { parent, stage, containerPath };
  } finally {
    if (!complete) fs.rmSync(parent, { recursive: true, force: true });
  }
}

function checkPublisherWritersStopped(cfg) {
  assertContainersStopped(cfg);
  verifyNoOtherWriters(cfg, [{ Type: 'bind', Source: fs.realpathSync(cfg.openclawConfigDir) }]);
  verifyNoHostOpenFiles([cfg.openclawConfigDir]);
}

function validatePublisherCandidate(candidate, gatewayImage) {
  if (!IMAGE_ID.test(gatewayImage) || !path.isAbsolute(candidate) || /[,\r\n]/.test(candidate)) {
    die('Publisher candidate or Gateway image cannot be validated safely');
  }
  docker(['run', '--rm', '--network', 'none', '--read-only', '--user', '0:0',
    '--tmpfs', '/tmp:rw,nosuid,size=64m',
    '--mount', `type=bind,source=${candidate},target=/candidate.json,readonly`,
    '--env', 'HOME=/tmp', '--env', 'OPENCLAW_CONFIG_PATH=/candidate.json',
    '--entrypoint', 'openclaw', gatewayImage, 'config', 'validate'], 120000);
}

function withPublisherCheckpointFile(checkpointDir, relative, action) {
  if (typeof relative !== 'string' || path.posix.isAbsolute(relative)
      || relative.split('/').some(part => !part || part === '.' || part === '..')) {
    die('Publisher checkpoint config path is unsafe');
  }
  const manifest = loadManifest(checkpointDir);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-publisher-restore-'));
  try {
    extractTarSafely(path.join(checkpointDir, manifest.openclawConfig), scratch, { preserveMetadata: true });
    const file = path.join(scratch, ...relative.split('/'));
    if (fs.realpathSync(file) !== file) die('Publisher checkpoint config must not use symbolic links');
    publisherConfigMetadata(file);
    return action(file, scratch);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function prepareBoardPublisherSwitch(cfg, imageId, checkpoint, location, previousPath) {
  checkPublisherWritersStopped(cfg);
  const freshLocation = boardPublisherConfigLocation(location.configDir, inspectBoardPublisherMounts(cfg),
    path.posix.join(location.mountPath, location.relative));
  if (freshLocation.mountPath !== location.mountPath) die('Publisher Gateway config mount changed');
  location = { ...location, ...freshLocation };
  assertPublisherMountPaths(location, [previousPath]);
  const original = fs.readFileSync(location.file);
  const originalHash = crypto.createHash('sha256').update(original).digest('hex');
  let config;
  try { config = JSON.parse(original.toString('utf8')); }
  catch { die('Publisher Gateway config is not supported JSON'); }
  if (!previousPath.startsWith(`${location.mountPath}/`)) {
    die('Current Publisher source is outside the checkpointed Gateway config mount');
  }
  const previousRelative = path.posix.relative(location.mountPath, previousPath);
  const previousHostPath = path.join(location.configDir, ...previousRelative.split('/'));
  if (fs.realpathSync(previousHostPath) !== previousHostPath) {
    die('Current Publisher source must not use symbolic-link directories');
  }
  const previousManifest = boardPublisherFullManifest(previousHostPath);
  for (const entry of previousManifest.files.filter(item => item.kind === 'symlink')) {
    assertPublisherSymlinkWithinSource(path.join(previousHostPath, ...entry.path.split('/')), previousHostPath);
  }
  withPublisherCheckpointFile(checkpoint.directory, location.relative, (file, root) => {
    if (sha256File(file) !== originalHash
        || JSON.stringify(publisherConfigMetadata(file)) !== JSON.stringify(publisherConfigMetadata(location.file))) {
      die('Publisher checkpoint does not match the stopped Gateway config');
    }
    verifyBoardPublisherInstalledFiles(previousManifest.files,
      boardPublisherFullManifest(path.join(root, ...previousRelative.split('/'))).files, 'checkpoint');
  });
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-publisher-package-'));
  let staged;
  try {
    const prepared = prepareBoardPublisherStage(scratch, imageId);
    checkPublisherWritersStopped(cfg);
    staged = stageBoardPublisherSource(prepared, location);
    const nextConfig = planBoardPublisherConfig(config, previousPath, staged.containerPath);
    const candidate = Buffer.from(`${JSON.stringify(nextConfig, null, 2)}\n`);
    const candidateHash = crypto.createHash('sha256').update(candidate).digest('hex');
    const gatewayImage = docker(['inspect', '--format', '{{.Image}}', cfg.containers.gateway]);
    if (!IMAGE_ID.test(gatewayImage)) die('Cannot identify the Gateway image for Publisher validation');
    const journalFile = path.join(checkpoint.directory, 'publisher-transaction.json');
    if (fs.existsSync(journalFile)) die('Publisher transaction journal already exists');
    const journal = {
      schemaVersion: 1, relative: location.relative, previousPath, nextPath: staged.containerPath,
      originalHash, candidateHash, gatewayImage, appImage: imageId, status: 'prepared',
    };
    atomicJson(journalFile, journal);
    fsyncFile(journalFile);
    fsyncDirectory(checkpoint.directory);
    return { journalFile, journal, location, candidate, staged, files: prepared.releaseManifest.files,
      sourceFileCount: prepared.sourceManifest.length,
      originalMetadata: publisherConfigMetadata(location.file) };
  } catch (error) {
    if (staged) fs.rmSync(staged.parent, { recursive: true, force: true });
    throw error;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function applyBoardPublisherSwitch(cfg, state) {
  replacePublisherConfig(state.location.file, state.journal.originalHash, state.candidate,
    file => validatePublisherCandidate(file, state.journal.gatewayImage),
    () => checkPublisherWritersStopped(cfg));
}

function restoreBoardPublisherSwitch(cfg, checkpointDir, state) {
  checkPublisherWritersStopped(cfg);
  const current = sha256File(state.location.file);
  if (current !== state.journal.originalHash && current !== state.journal.candidateHash) {
    die('Publisher config changed after the checkpoint; refusing automatic recovery');
  }
  withPublisherCheckpointFile(checkpointDir, state.location.relative, file => {
    if (sha256File(file) !== state.journal.originalHash
        || JSON.stringify(publisherConfigMetadata(file)) !== JSON.stringify(publisherConfigMetadata(state.location.file))) {
      die('Publisher checkpoint config or metadata differs from the original');
    }
    if (current !== state.journal.originalHash) {
      restorePublisherConfigFromVerifiedFile(state.location.file, current, file, state.journal.originalHash,
        candidate => validatePublisherCandidate(candidate, state.journal.gatewayImage),
        () => checkPublisherWritersStopped(cfg));
    }
  });
  atomicJson(state.journalFile, { ...state.journal, status: 'restored' });
  fsyncFile(state.journalFile);
  fsyncDirectory(checkpointDir);
}

function boardPublisherAlignmentSummary(sourceFileCount, totalEntryCount) {
  return `Board Publisher release aligned: ${sourceFileCount} signed-image-derived source files and `
    + `${totalEntryCount} total staged entries (including lockfile-installed dependencies) match`;
}

function waitForGatewayPublisherReady(cfg, expectedPath, readConfig, {
  timeoutMs = 240000, dockerCommand = docker, now = () => performance.now(),
  sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  onInspection = () => {},
} = {}) {
  const deadline = now() + timeoutMs;
  const remaining = () => {
    const time = Math.floor(deadline - now());
    if (time <= 0) die('Gateway Publisher readiness timed out');
    return time;
  };
  while (true) {
    let gateway;
    try {
      gateway = JSON.parse(dockerCommand(
        ['inspect', '--format', '{{json .State}}', cfg.containers.gateway], remaining()));
    } catch (error) {
      if (error instanceof SyntaxError) die('Gateway state inspection did not return JSON');
      throw error;
    }
    if (gateway?.Running !== true) die('Gateway stopped before Publisher readiness');
    if (gateway.Health && !['starting', 'healthy', 'unhealthy'].includes(gateway.Health.Status)) {
      die('Gateway healthcheck returned an unexpected status');
    }
    if (!gateway.Health || gateway.Health.Status === 'healthy') {
      const config = readConfig();
      onInspection(undefined);
      const receiptText = dockerCommand([
        'exec', cfg.containers.gateway, 'openclaw', 'plugins', 'inspect',
        'snfx-board-publisher', '--runtime', '--json',
      ], remaining());
      let receipt;
      try { receipt = JSON.parse(receiptText); }
      catch { die('Board Publisher runtime inspection did not return JSON'); }
      onInspection(receipt);
      if (receipt?.gatewayRuntime?.state === 'active') {
        const result = boardPublisherInspectResult(receiptText, config);
        if (result.root !== expectedPath) die('Gateway did not select the staged Publisher source');
        remaining();
        return;
      }
    }
    sleep(Math.min(1000, remaining()));
  }
}

function alignBoardPublisherRelease(cfg, state, onInspection = () => {}) {
  const expectedPath = state.staged.containerPath;
  const verifyConfig = () => {
    if (sha256File(state.location.file) !== state.journal.candidateHash
        || JSON.stringify(publisherConfigMetadata(state.location.file)) !== JSON.stringify(state.originalMetadata)) {
      die('Gateway startup or reload changed the Publisher config or its metadata');
    }
  };
  verifyConfig();
  waitForGatewayPublisherReady(cfg, expectedPath, () => {
    verifyConfig();
    return JSON.parse(fs.readFileSync(state.location.file, 'utf8'));
  }, { onInspection });
  verifyConfig();
  onInspection(undefined);
  const beforeText = docker([
    'exec', cfg.containers.gateway, 'openclaw', 'plugins', 'inspect',
    'snfx-board-publisher', '--runtime', '--json',
  ]);
  let beforeReceipt;
  try { beforeReceipt = JSON.parse(beforeText); }
  catch { die('Board Publisher runtime inspection did not return JSON'); }
  onInspection(beforeReceipt);
  const before = boardPublisherInspectPath(beforeText, JSON.parse(fs.readFileSync(state.location.file, 'utf8')));
  if (before !== expectedPath) die('Gateway did not select the staged Publisher source');
  verifyBoardPublisherInstalledFiles(state.files, boardPublisherInstalledManifest(cfg, expectedPath));
  const receipt = docker([
    'exec', cfg.containers.gateway, 'openclaw', 'plugins', 'reload', 'snfx-board-publisher', '--json',
  ], 120000);
  verifyBoardPublisherReloadReceipt(receipt, `${expectedPath}/index.mjs`);
  onInspection(undefined);
  const afterText = docker([
    'exec', cfg.containers.gateway, 'openclaw', 'plugins', 'inspect',
    'snfx-board-publisher', '--runtime', '--json',
  ]);
  let afterReceipt;
  try { afterReceipt = JSON.parse(afterText); }
  catch { die('Board Publisher runtime inspection did not return JSON'); }
  onInspection(afterReceipt);
  const after = boardPublisherInspectPath(afterText, JSON.parse(fs.readFileSync(state.location.file, 'utf8')));
  if (after !== expectedPath) die('Gateway changed the Publisher source after reload');
  verifyBoardPublisherInstalledFiles(state.files, boardPublisherInstalledManifest(cfg, expectedPath));
  verifyConfig();
  atomicJson(state.journalFile, { ...state.journal, status: 'verified' });
  fsyncFile(state.journalFile);
  fsyncDirectory(path.dirname(state.journalFile));
  console.log(boardPublisherAlignmentSummary(state.sourceFileCount, state.files.length));
}

function publisherInspectionDetails(receipt) {
  const runtime = receipt?.gatewayRuntime;
  const runtimeText = runtime === null ? 'null'
    : isRecord(runtime) && Object.keys(runtime).every(key => key === 'state')
      && (runtime.state === undefined || (typeof runtime.state === 'string'
        && /^[a-zA-Z0-9_-]{1,64}$/.test(runtime.state)))
      ? JSON.stringify(runtime) : runtime === undefined
        ? (receipt === undefined ? '<unavailable>' : '<missing>') : '<withheld: unrecognized runtime fields>';
  const status = receipt?.plugin?.status;
  const activated = receipt?.plugin?.activated;
  return `gatewayRuntime=${runtimeText} plugin.status=${typeof status === 'string'
    && /^[a-zA-Z0-9_-]{1,64}$/.test(status) ? JSON.stringify(status) : '<unavailable>'}`
    + ` plugin.activated=${typeof activated === 'boolean' ? activated : '<unavailable>'}`;
}

function publisherAlignmentTransaction(cfg, signed, name, location, previousPath, onInspection, overrides = {}) {
  const ops = {
    checkpoint,
    prepare: prepareBoardPublisherSwitch,
    apply: applyBoardPublisherSwitch,
    startGateway: () => startContainers([cfg.containers.gateway]),
    align: alignBoardPublisherRelease,
    stopGateway: () => stopContainerGracefully(cfg.containers.gateway),
    restorePublisher: restoreBoardPublisherSwitch,
    restoreFence: restoreDatabaseWriterFence,
    restoreWriters: (config, state) => {
      restoreWriterStates(config, state.writerStates, docker, state.auxiliaryWriterImages);
      if (state.writerStates[config.containers.app]) waitHealthy(config.containers.app);
    },
    ...overrides,
  };
  let saved, state, failure;
  const cleanupFailures = [];
  try {
    saved = ops.checkpoint(name, cfg, { leaveStopped: true, lockHeld: true });
    state = ops.prepare(cfg, signed.app.imageId, saved, location, previousPath);
    ops.apply(cfg, state);
    ops.startGateway();
    ops.align(cfg, state, onInspection);
  } catch (error) {
    failure = error;
    if (state) {
      try {
        ops.stopGateway();
        ops.restorePublisher(cfg, saved.directory, state);
      } catch (recoveryError) {
        cleanupFailures.push(`Publisher recovery failed: ${recoveryError.message}`);
      }
    }
  } finally {
    if (saved) {
      let fenceRestored = false;
      try {
        ops.restoreFence(cfg, saved.databaseFence);
        fenceRestored = true;
      } catch (error) {
        cleanupFailures.push(`Database fence recovery failed: ${error.message}`);
      }
      if (fenceRestored) {
        try { ops.restoreWriters(cfg, saved); }
        catch (error) { cleanupFailures.push(`Writer recovery failed: ${error.message}`); }
      }
    }
  }
  if (failure || cleanupFailures.length) {
    die([failure?.message, ...cleanupFailures].filter(Boolean).join('; '));
  }
}

function alignPublisher(values, lockHeld = false) {
  let receipt;
  const noteInspection = value => { receipt = value; };
  try {
    if (values.yes !== true) die('Publisher alignment requires --yes because it stops writers');
    const cfg = readConfig(values.config);
    const execute = () => {
      const signed = verifySignedRelease(values, cfg);
      const name = values.positional;
      if (!name || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name)) {
        die('Publisher alignment requires a new checkpoint name');
      }
      if (docker(['inspect', '--format', '{{.Image}}', cfg.containers.app]) !== signed.app.imageId) {
        die('Running app image differs from the signed Publisher release');
      }
      verifyBoardPublisherStockCli(cfg);
      const location = inspectBoardPublisherConfig(cfg);
      const text = docker(['exec', cfg.containers.gateway, 'openclaw', 'plugins', 'inspect',
        'snfx-board-publisher', '--runtime', '--json']);
      try { receipt = JSON.parse(text); }
      catch { die('Board Publisher runtime inspection did not return JSON'); }
      const previousPath = boardPublisherInspectPath(text, JSON.parse(fs.readFileSync(location.file, 'utf8')));
      assertPublisherMountPaths(location, [previousPath]);
      publisherAlignmentTransaction(cfg, signed, name, location, previousPath, noteInspection);
      console.log(`Publisher alignment complete; checkpoint ${name}`);
    };
    return lockHeld ? execute() : withHostLock(cfg, execute);
  } catch (error) {
    die(`Publisher alignment failed: ${error.message}; ${publisherInspectionDetails(receipt)}`);
  }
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

function fsyncFile(file) {
  const fd = fs.openSync(file, 'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameRecord(left, right) {
  if (!isRecord(left) || !isRecord(right)) return false;
  const leftKeys = Object.keys(left), rightKeys = Object.keys(right);
  return leftKeys.length === rightKeys.length
    && leftKeys.every(key => Object.hasOwn(right, key) && left[key] === right[key]);
}

function validWriterStateRecord(states) {
  return isRecord(states) && Object.keys(states).length > 0
    && Object.entries(states).every(([container, running]) =>
      /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(container) && typeof running === 'boolean');
}

function validAuxiliaryImageRecord(images) {
  return isRecord(images) && Object.entries(images).every(([container, image]) =>
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(container) && IMAGE_ID.test(image));
}

function persistWriterStatesRecovery(checkpointDir, states, auxiliaryWriterImages) {
  const file = path.join(checkpointDir, WRITER_STATES_RECOVERY_FILE);
  if (fs.existsSync(file)) die('Original writer-state recovery file already exists');
  atomicJson(file, { schemaVersion: 1, states, auxiliaryWriterImages });
  fsyncFile(file);
  fsyncDirectory(checkpointDir);
  return WRITER_STATES_RECOVERY_FILE;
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
      || major < 26 || (major === 26 && (minor < 15 || (minor === 15 && patch < 1)))) {
    die('Node.js 26.15.1 or later is required');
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
  const optionalNames = items => Array.isArray(items)
    && items.every(item => typeof item === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(item))
    && new Set(items).size === items.length;
  if (value?.schemaVersion !== 2 || !absolute(value.deployDir) || !absolute(value.activeImageFile)
      || !absolute(value.recoveryLock) || !absolute(value.checkpointDir)
      || !absolute(value.openclawConfigDir) || !absolute(value.cronDb)
      || !absoluteFiles(value.composeFiles) || !optionalAbsoluteFiles(value.runtimeMetadataFiles)
      || !optionalAbsoluteFiles(value.extraHostFiles)
      || !/^[a-z][a-z0-9_-]{0,40}$/.test(value.projectName || '')
      || !value.containers || !['app', 'operator', 'kometa', 'gateway', 'database'].every(key => names([value.containers[key]]))
      || new Set(Object.values(value.containers)).size !== 5
      || (value.auxiliaryWriterContainers !== undefined
        && (!optionalNames(value.auxiliaryWriterContainers)
          || value.auxiliaryWriterContainers.some(container => Object.values(value.containers).includes(container))))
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
      || !Array.isArray(value.database.writerContainers) || !value.database.writerContainers.length
      || value.database.writerContainers.some(container => !coreWriterContainers(value.containers).includes(container))
      || !value.database.writerContainers.includes(value.containers.app)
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
      || ['appRepository', 'operatorRepository']
        .some(key => /^(?:sha256|sha384|sha512)$/i.test(value.images[key]))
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
  value.auxiliaryWriterContainers ??= [];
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

function stopStack(cfg, dockerCommand = docker) {
  for (const container of writerContainers(cfg)) {
    stopContainerGracefully(container, dockerCommand);
  }
}

function stopContainerGracefully(container, dockerCommand = docker, timeoutMs = 300000) {
  const initialStatus = dockerCommand(['inspect', '--format', '{{.State.Status}}', container]);
  if (initialStatus !== 'running') return;
  dockerCommand(['kill', '--signal', 'SIGTERM', container], 30000);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = dockerCommand(['inspect', '--format', '{{.State.Status}}', container]);
    if (status !== 'running') return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  }
  die(`Container did not stop after SIGTERM; no forced kill was sent: ${container}`);
}

function coreWriterContainers(containers) {
  return [containers.app, containers.operator, containers.kometa, containers.gateway];
}

function writerContainers(cfg) {
  return [...coreWriterContainers(cfg.containers), ...(cfg.auxiliaryWriterContainers || [])];
}

function captureWriterStates(cfg, dockerCommand = docker) {
  const states = {};
  for (const container of writerContainers(cfg)) {
    const status = dockerCommand(['inspect', '--format', '{{.State.Status}}', container]);
    if (!['running', 'exited', 'created'].includes(status)) {
      die(`Cannot safely preserve original writer state: ${container} (${status})`);
    }
    states[container] = status === 'running';
  }
  return states;
}

function captureAuxiliaryWriterImages(cfg, dockerCommand = docker) {
  const images = {};
  for (const container of cfg.auxiliaryWriterContainers || []) {
    const image = dockerCommand(['inspect', '--format', '{{.Image}}', container]);
    if (!IMAGE_ID.test(image)) die(`Cannot identify auxiliary writer image: ${container}`);
    images[container] = image;
  }
  return images;
}

function restoreWriterStates(cfg, states, dockerCommand = docker, expectedAuxiliaryImages = {}) {
  const failures = [];
  for (const [container, shouldRun] of Object.entries(states)) {
    try {
      const running = dockerCommand(['inspect', '--format', '{{.State.Running}}', container]) === 'true';
      if (running && !shouldRun) stopContainerGracefully(container, dockerCommand);
      if (!running && shouldRun) {
        const expectedImage = expectedAuxiliaryImages[container];
        if (expectedImage
            && dockerCommand(['inspect', '--format', '{{.Image}}', container]) !== expectedImage) {
          throw new Error('auxiliary writer image changed; refusing to start it');
        }
        dockerCommand(['start', container], 300000);
      }
    } catch (error) {
      failures.push(`${container}: ${error.message}`);
    }
  }
  if (failures.length) die(`Unable to restore original writer states: ${failures.join('; ')}`);
}

function restoreAuxiliaryWriterStates(cfg, writerStates, auxiliaryImages, dockerCommand = docker) {
  const states = {};
  for (const container of cfg.auxiliaryWriterContainers || []) {
    if (typeof writerStates?.[container] !== 'boolean'
        || !IMAGE_ID.test(auxiliaryImages?.[container] || '')) {
      die(`Durable auxiliary writer state is incomplete: ${container}`);
    }
    const currentImage = dockerCommand(['inspect', '--format', '{{.Image}}', container]);
    if (currentImage !== auxiliaryImages[container]) {
      die(`Auxiliary writer image changed; refusing to start it: ${container}`);
    }
    states[container] = writerStates[container];
  }
  restoreWriterStates(cfg, states, dockerCommand, auxiliaryImages);
}

function startContainers(containers) {
  const failures = [];
  for (const container of containers) {
    try { docker(['start', container], 300000); }
    catch (error) { failures.push(`${container}: ${error.message}`); }
  }
  if (failures.length) die(`Unable to start required containers: ${failures.join('; ')}`);
}

function assertContainersStopped(cfg, dockerCommand = docker) {
  for (const container of writerContainers(cfg)) {
    const state = dockerCommand(['inspect', '--format', '{{.State.Running}}', container]);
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

function databaseQuery(cfg, sql, database = cfg.database.name, dockerCommand = docker) {
  return dockerCommand(['exec', cfg.containers.database, 'psql', '-X', '-U', cfg.database.adminUser,
    '-d', database, '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]);
}

function assertNoActiveDatabaseTransactions(cfg, dockerCommand = docker) {
  const sql = `SELECT count(*) FROM pg_stat_activity WHERE datname = '${cfg.database.name}' ` +
    `AND pid <> pg_backend_pid() AND backend_type = 'client backend' AND (` +
    `state IS DISTINCT FROM 'idle' OR xact_start IS NOT NULL ` +
    `OR backend_xid IS NOT NULL OR backend_xmin IS NOT NULL);`;
  if (databaseQuery(cfg, sql, cfg.database.name, dockerCommand) !== '0') {
    die('Database has active queries or transactions; checkpoint cannot proceed');
  }
}

function waitForDatabaseDrain(cfg, timeoutMs = 60000, stableMs = 3000, dockerCommand = docker) {
  const deadline = Date.now() + timeoutMs;
  let drainedSince = null;
  while (Date.now() < deadline) {
    const sql = `SELECT count(*) FROM pg_stat_activity WHERE datname = '${cfg.database.name}' ` +
      `AND pid <> pg_backend_pid() AND backend_type = 'client backend';`;
    const count = databaseQuery(cfg, sql, cfg.database.name, dockerCommand);
    if (count === '0') {
      drainedSince ??= Date.now();
      if (Date.now() - drainedSince >= stableMs) return;
    } else {
      drainedSince = null;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  }
  die('Database client sessions did not drain; no session was terminated or disconnected');
}

function ipAddressValue(address) {
  const version = net.isIP(address);
  if (version === 4) {
    return address.split('.').reduce((value, octet) => (value << 8n) | BigInt(octet), 0n);
  }
  if (version !== 6) die('Writer fence requires valid IPv4 or IPv6 addresses');
  let expanded = address;
  if (expanded.includes('.')) {
    const separator = expanded.lastIndexOf(':');
    const octets = expanded.slice(separator + 1).split('.').map(Number);
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    expanded = `${expanded.slice(0, separator + 1)}${high}:${low}`;
  }
  const halves = expanded.split('::');
  if (halves.length > 2) die('Writer fence received an invalid IPv6 address');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) {
    die('Writer fence received an invalid IPv6 address');
  }
  return [...left, ...Array(missing).fill('0'), ...right]
    .reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n);
}

function ipAddressString(value, version) {
  if (version === 4) {
    return [24n, 16n, 8n, 0n].map(shift => Number((value >> shift) & 255n)).join('.');
  }
  const groups = [];
  for (let shift = 112n; shift >= 0n; shift -= 16n) {
    groups.push(((value >> shift) & 65535n).toString(16));
  }
  return groups.join(':');
}

function cidrContainsAddress(address, cidr) {
  const [network, prefixText] = cidr.split('/');
  const version = net.isIP(address);
  if (!version || net.isIP(network) !== version || !/^\d+$/.test(prefixText || '')) return false;
  const width = version === 4 ? 32 : 128;
  const prefix = Number(prefixText);
  if (prefix < 0 || prefix > width) return false;
  const shift = BigInt(width - prefix);
  return (ipAddressValue(address) >> shift) === (ipAddressValue(network) >> shift);
}

function complementCidrs(addresses, version) {
  const width = version === 4 ? 32 : 128;
  const allowed = [...new Set(addresses.map(address => ipAddressValue(address).toString()))]
    .map(BigInt).sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
  const networks = [];
  function visit(prefix, depth, blocked) {
    if (!blocked.length) {
      const network = prefix << BigInt(width - depth);
      networks.push(`${ipAddressString(network, version)}/${depth}`);
      return;
    }
    if (depth === width) return;
    const bit = 1n << BigInt(width - depth - 1);
    const left = [], right = [];
    for (const value of blocked) ((value & bit) === 0n ? left : right).push(value);
    visit(prefix << 1n, depth + 1, left);
    visit((prefix << 1n) | 1n, depth + 1, right);
  }
  visit(0n, 0, allowed);
  return networks;
}

function writerFenceContent(cfg, addresses = []) {
  const allowed = { 4: [], 6: [] };
  for (const address of [...new Set(addresses)]) {
    const [ip, prefix] = address.split('/');
    const version = net.isIP(ip);
    const width = version === 4 ? 32 : version === 6 ? 128 : 0;
    if (!width || Number(prefix) !== width) die('Writer fence requires exact container IP addresses');
    allowed[version].push(ip);
  }
  const lines = [4, 6].flatMap(version =>
    complementCidrs(allowed[version], version).map(cidr =>
      `host ${cfg.database.name} all ${cidr} reject`));
  return `${lines.join('\n')}\n`;
}

function writeDatabaseFile(cfg, file, bytes, metadata) {
  const tempFile = `${file}.athena-tmp-${crypto.randomUUID()}`;
  const baseArgs = ['exec', '-u', '0:0', cfg.containers.database];
  run('docker', ['exec', '-u', '0:0', '-i', cfg.containers.database,
    'sh', '-c', 'cat > "$1"', 'sh', tempFile],
    { input: bytes, timeout: 30000 });
  run('docker', [...baseArgs, 'chown', `${metadata.uid}:${metadata.gid}`, tempFile]);
  run('docker', [...baseArgs, 'chmod', metadata.mode.toString(8), tempFile]);
  run('docker', [...baseArgs, 'mv', '-f', tempFile, file]);
}

function persistDatabaseHbaRecovery(checkpointDir, fence) {
  const dirStat = fs.lstatSync(checkpointDir);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()
      || (dirStat.mode & 0o077) !== 0) {
    die('Database HBA recovery requires a private checkpoint directory');
  }
  const uid = Number(fence.metadata.uid), gid = Number(fence.metadata.gid);
  if (!Number.isSafeInteger(uid) || uid < 0 || !Number.isSafeInteger(gid) || gid < 0) {
    die('Database HBA recovery ownership metadata is invalid');
  }
  const snapshotPath = path.join(checkpointDir, DATABASE_HBA_SNAPSHOT);
  fs.writeFileSync(snapshotPath, fence.original, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(snapshotPath, 0o600);
  fsyncFile(snapshotPath);
  const recovery = {
    snapshot: DATABASE_HBA_SNAPSHOT,
    metadata: DATABASE_HBA_RECOVERY_METADATA,
    path: fence.hbaPath,
    mode: fence.metadata.mode,
    uid,
    gid,
    sha256: sha256File(snapshotPath),
  };
  const recoveryMetadata = {
    schemaVersion: 1,
    snapshot: recovery.snapshot,
    path: recovery.path,
    mode: recovery.mode,
    uid: recovery.uid,
    gid: recovery.gid,
    sha256: recovery.sha256,
  };
  const metadataPath = path.join(checkpointDir, recovery.metadata);
  fs.writeFileSync(metadataPath, `${JSON.stringify(recoveryMetadata, null, 2)}\n`,
    { mode: 0o600, flag: 'wx' });
  fs.chmodSync(metadataPath, 0o600);
  fsyncFile(metadataPath);
  fsyncDirectory(checkpointDir);
  return recovery;
}

function reloadWriterFence(cfg, fence, expectedRules, allowedAddresses = [], verifyEnforcement = true) {
  if (databaseQuery(cfg, 'SELECT pg_reload_conf();', 'postgres') !== 't') {
    die('PostgreSQL did not confirm writer-fence reload');
  }
  // This view checks the on-disk syntax; a live TCP probe below verifies enforcement.
  const escapedPath = fence.hbaPath.replaceAll("'", "''");
  const deadline = Date.now() + 5000;
  let errors, rules;
  do {
    errors = databaseQuery(cfg,
      `SELECT count(*) FROM pg_hba_file_rules WHERE file_name = '${escapedPath}' ` +
        `AND line_number <= ${expectedRules} AND error IS NOT NULL;`,
      'postgres');
    rules = databaseQuery(cfg,
      `SELECT count(*) FROM pg_hba_file_rules WHERE file_name = '${escapedPath}' ` +
        `AND line_number <= ${expectedRules} AND auth_method = 'reject' AND error IS NULL;`,
      'postgres');
    if (errors !== '0') {
      die(`PostgreSQL writer-fence rules contain parse errors (${errors})`);
    }
    if (rules === String(expectedRules)) break;
    if (Date.now() < deadline) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  } while (Date.now() < deadline);
  if (rules !== String(expectedRules)) {
    die(`PostgreSQL writer-fence rule count mismatch (found ${rules}, expected ${expectedRules})`);
  }
  if (verifyEnforcement) verifyWriterFenceEnforced(cfg, allowedAddresses);
}

function captureDatabaseWriterFence(cfg, checkpointDir) {
  if (!checkpointDir) die('A private checkpoint directory is required before installing the database fence');
  const hbaPath = databaseQuery(cfg, 'SHOW hba_file;', 'postgres');
  if (!/^\/[A-Za-z0-9._/-]+$/.test(hbaPath)) die('PostgreSQL HBA path is not a safe absolute path');
  const metadataText = docker(['exec', '-u', '0:0', cfg.containers.database, 'stat', '-c',
    '%F:%a:%u:%g', hbaPath]);
  const match = metadataText.match(/^regular file:(\d+):(\d+):(\d+)$/);
  if (!match) die('PostgreSQL HBA configuration must be a regular file');
  const fence = {
    hbaPath,
    metadata: { mode: Number.parseInt(match[1], 8), uid: match[2], gid: match[3] },
    original: run('docker', ['exec', '-u', '0:0', cfg.containers.database, 'cat', hbaPath],
      { raw: true }),
  };
  const staleFencePath = `${hbaPath}.athena-deploy-fence`;
  const existingFence = spawnSync('docker',
    ['exec', '-u', '0:0', cfg.containers.database, 'test', '-e', staleFencePath],
    { encoding: 'utf8', timeout: 30000 });
  if (existingFence.error || ![0, 1].includes(existingFence.status)) {
    die('Unable to verify that no stale PostgreSQL writer fence exists');
  }
  if (existingFence.status === 0 || fence.original.includes(staleFencePath)) {
    die('A stale PostgreSQL writer fence requires manual recovery before deployment');
  }
  fence.recovery = persistDatabaseHbaRecovery(checkpointDir, fence);
  return fence;
}

function applyDatabaseWriterFence(cfg, fence, { verifyEnforcement = true } = {}) {
  if (!fence?.recovery) die('A durable HBA recovery snapshot is required before changing PostgreSQL HBA');
  try {
    const contents = writerFenceContent(cfg);
    const updatedHba = Buffer.concat([Buffer.from(contents), fence.original]);
    writeDatabaseFile(cfg, fence.hbaPath, updatedHba, fence.metadata);
    reloadWriterFence(cfg, fence, contents.trimEnd().split('\n').length, [], verifyEnforcement);
    return fence;
  } catch (error) {
    try {
      restoreDatabaseWriterFence(cfg, fence);
    } catch (cleanupError) {
      die(`Writer-fence setup failed and original HBA cleanup could not be verified: ${cleanupError.message}`);
    }
    throw error;
  }
}

function installDatabaseWriterFence(cfg, { verifyEnforcement = true, checkpointDir } = {}) {
  const fence = captureDatabaseWriterFence(cfg, checkpointDir);
  applyDatabaseWriterFence(cfg, fence, { verifyEnforcement });
  return fence;
}

function updateDatabaseWriterFence(cfg, fence, addresses, { verifyEnforcement = true } = {}) {
  if (!fence?.recovery) die('A durable HBA recovery snapshot is required before changing PostgreSQL HBA');
  const contents = writerFenceContent(cfg, addresses);
  const updatedHba = Buffer.concat([Buffer.from(contents), fence.original]);
  writeDatabaseFile(cfg, fence.hbaPath, updatedHba, fence.metadata);
  reloadWriterFence(cfg, fence, contents.trimEnd().split('\n').length, addresses, verifyEnforcement);
}

function inspectContainerNetworks(container) {
  return JSON.parse(docker(['inspect', '--format', '{{json .NetworkSettings.Networks}}', container]));
}

function databaseNetworkAddresses(cfg) {
  const networks = inspectContainerNetworks(cfg.containers.database);
  const addresses = Object.values(networks || {}).flatMap(network =>
    [network.IPAddress, network.GlobalIPv6Address].filter(Boolean));
  return [...new Set(addresses)];
}

function verifyWriterFenceEnforced(cfg, allowedAddresses) {
  const allowed = new Set(allowedAddresses.map(address => address.split('/')[0]));
  const candidates = [...new Set(['127.0.0.1', '127.0.0.2', '::1', ...databaseNetworkAddresses(cfg)])]
    .filter(address => !allowed.has(address));
  if (!candidates.length) die('No unallowlisted database address is available to verify the writer fence');
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    for (const address of candidates) {
      const probe = spawnSync('docker', ['exec', cfg.containers.database, 'psql', '-X',
        '-h', address, '-U', cfg.database.user, '-d', cfg.database.name, '-At', '-w',
        '-c', 'SELECT 1;'], { encoding: 'utf8', timeout: 10000 });
      if (probe.error) die('Unable to verify live PostgreSQL writer-fence behavior');
      if (probe.status !== 0 && /pg_hba\.conf rejects connection/i.test(probe.stderr || '')) return;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  die('PostgreSQL did not enforce the writer fence on a live TCP connection after reload');
}

function buildDatabaseEnvironmentFile(cfg, appEnvironment, databasePort) {
  if (!Array.isArray(appEnvironment)) die('Unable to read the reviewed app database environment');
  const entries = new Map();
  for (const entry of appEnvironment) {
    if (typeof entry !== 'string') die('Reviewed app database environment contains an invalid entry');
    const separator = entry.indexOf('=');
    if (separator <= 0) continue;
    const key = entry.slice(0, separator);
    if (['PG_DATABASE', 'PG_USER', 'PG_PASSWORD'].includes(key)) {
      if (entries.has(key)) die('Reviewed app database environment contains duplicate database keys');
      entries.set(key, entry.slice(separator + 1));
    }
  }
  if (entries.get('PG_DATABASE') !== cfg.database.name
      || entries.get('PG_USER') !== cfg.database.user
      || !entries.has('PG_PASSWORD') || !entries.get('PG_PASSWORD')
      || !/^[1-9]\d{0,4}$/.test(String(databasePort))
      || Number(databasePort) > 65535) {
    die('Reviewed app database credentials do not match the deployment config');
  }
  for (const value of entries.values()) {
    if (/[\u0000\r\n]/.test(value)) {
      die('Reviewed app database environment values must each fit on one line');
    }
  }
  return Buffer.from([
    `PG_HOST=127.0.0.1`,
    `PG_PORT=${databasePort}`,
    `PG_DATABASE=${entries.get('PG_DATABASE')}`,
    `PG_USER=${entries.get('PG_USER')}`,
    `PG_PASSWORD=${entries.get('PG_PASSWORD')}`,
    '',
  ].join('\n'));
}

function databaseNamespaceRunArguments(cfg, container, image, entrypoint, args) {
  return ['run', '--rm', '--name', container,
    '--network', `container:${cfg.containers.database}`,
    '--env-file', '/dev/stdin', '--entrypoint', entrypoint, image, ...args];
}

function verifyDatabaseTaskRemoved(container, removeIfPresent = false) {
  const inspection = spawnSync('docker', ['inspect', container],
    { encoding: 'utf8', timeout: 30000 });
  if (inspection.error) die('Unable to verify disposable database task cleanup');
  if (inspection.status === 0 && removeIfPresent) {
    const removal = spawnSync('docker', ['rm', '--force', container],
      { encoding: 'utf8', timeout: 30000 });
    if (removal.error || (removal.status !== 0
        && !/No such (?:object|container)/i.test(removal.stderr || ''))) {
      die('Unable to stop the disposable database task after a failed command');
    }
    verifyDatabaseTaskRemoved(container);
    return true;
  }
  if (inspection.status === 1 && /No such (?:object|container)/i.test(inspection.stderr || '')) return false;
  if (inspection.status === 0) return true;
  die('Unable to verify disposable database task cleanup');
}

function runDatabaseNamespace(cfg, image, entrypoint, args, environmentFile,
  { timeout = 900000, capture = false } = {}) {
  const container = `athena-db-task-${crypto.randomUUID()}`;
  const dockerArgs = databaseNamespaceRunArguments(cfg, container, image, entrypoint, args);
  const result = spawnSync('bash', ['-o', 'pipefail', '-c', 'cat | docker "$@"',
    'bash', ...dockerArgs], {
    encoding: 'utf8',
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    env: process.env,
    stdio: ['pipe', capture ? 'pipe' : 'ignore', 'pipe'],
    input: environmentFile,
  });
  const failed = result.error || result.status !== 0;
  const taskRemained = verifyDatabaseTaskRemoved(container, true);
  if (taskRemained && !failed) die('Disposable database task did not remove itself');
  if (failed) {
    throw new Error(`docker failed (${result.error?.code || result.status})`);
  }
  return capture ? (result.stdout || '').trim() : '';
}

function reviewedDatabaseEnvironment(cfg) {
  let appEnvironment;
  try {
    appEnvironment = JSON.parse(docker([
      'inspect', '--format', '{{json .Config.Env}}', cfg.containers.app,
    ]));
  } catch {
    die('Unable to read the reviewed app database environment');
  }
  const databasePort = databaseQuery(cfg, 'SHOW port;', 'postgres');
  return buildDatabaseEnvironmentFile(cfg, appEnvironment, databasePort);
}

function verifyRestoredHba(cfg, fence) {
  const restored = run('docker', ['exec', '-u', '0:0', cfg.containers.database,
    'cat', fence.hbaPath], { raw: true });
  if (!restored.equals(fence.original)) {
    die('The original PostgreSQL HBA file was not restored byte-for-byte');
  }
  const escapedPath = fence.hbaPath.replaceAll("'", "''");
  if (databaseQuery(cfg,
    `SELECT count(*) FROM pg_hba_file_rules WHERE file_name = '${escapedPath}' AND error IS NOT NULL;`,
    'postgres') !== '0') {
    die('The restored PostgreSQL HBA file contains parse errors');
  }
}

function restoreDatabaseWriterFence(cfg, fence) {
  if (!fence?.recovery) die('A durable HBA recovery snapshot is required before changing PostgreSQL HBA');
  writeDatabaseFile(cfg, fence.hbaPath, fence.original, fence.metadata);
  if (databaseQuery(cfg, 'SELECT pg_reload_conf();', 'postgres') !== 't') {
    die('PostgreSQL did not confirm restoration of its original HBA file');
  }
  verifyRestoredHba(cfg, fence);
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

function dbQuiescence(cfg) {
  const sql = `SELECT count(*) FROM pg_stat_activity ` +
    `WHERE datname = '${cfg.database.name}' AND pid <> pg_backend_pid() ` +
    `AND backend_type = 'client backend';`;
  const result = docker(['exec', cfg.containers.database, 'psql', '-X', '-U', cfg.database.adminUser,
    '-d', cfg.database.name, '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]);
  if (result !== '0') die('Database client connections reappeared during the active writer fence');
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
    const fd = fs.openSync(file, 'wx', 0o600);
    let created;
    try {
      fs.fchmodSync(fd, 0o600);
      created = fs.fstatSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    dockerCommand(['run', '--rm', '--network', 'none', '--user', '0:0',
      '--mount', `type=volume,source=${mount.Name},target=/source,readonly`,
      '--mount', `type=bind,source=${path.dirname(file)},target=/out`,
      '--entrypoint', 'tar',
      cfg.images.archiveHelper,
      '-czf', `/out/${path.basename(file)}`, '--numeric-owner', '--xattrs', '--acls',
      '-C', '/source', '.'], 900000);
    const archiveStat = fs.lstatSync(file);
    if (!archiveStat.isFile() || archiveStat.isSymbolicLink()
        || archiveStat.dev !== created.dev || archiveStat.ino !== created.ino) {
      die('Named-volume archive helper replaced the private archive file');
    }
    fs.chmodSync(file, 0o600);
  } else {
    die(`Unsupported writable mount type: ${mount.Type}`);
  }
  run('tar', ['-tzf', file], { timeout: 120000, maxBuffer: 128 * 1024 * 1024 });
}

function archiveOpenclawConfig(source, file) {
  run('tar', ['-czf', file, '--hard-dereference', '--numeric-owner', '--xattrs', '--acls',
    '-C', source, '.'], { timeout: 900000 });
  checkTarEntries(file);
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

  const originalWriterStates = captureWriterStates(cfg);
  const auxiliaryWriterImages = captureAuxiliaryWriterImages(cfg);
  let checkpointComplete = false, databaseFence = null;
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
    fsyncDirectory(root);
    const writerStatesFile = persistWriterStatesRecovery(
      dir, originalWriterStates, auxiliaryWriterImages);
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

    databaseFence = installDatabaseWriterFence(cfg, { checkpointDir: dir });
    stopStack(cfg);
    assertContainersStopped(cfg);
    verifyNoOtherWriters(cfg, protectedResources);
    verifyNoHostOpenFiles(hostStorageSources.concat(cfg.openclawConfigDir, cfg.cronDb, deploymentSources));
    waitForDatabaseDrain(cfg);
    assertNoActiveDatabaseTransactions(cfg);
    const dbIdentity = databaseIdentity(cfg);

    const hashList = [writerStatesFile];
    hashList.push(databaseFence.recovery.snapshot, databaseFence.recovery.metadata);
    for (const key of ['app', 'operator', 'kometa', 'gateway', 'database']) {
      const fileName = `${key}-image.tar`;
      run('docker', ['save', '--output', path.join(dir, fileName), key === 'database' ? dbImage : images[key]],
        { timeout: 900000 });
      run('tar', ['-tf', path.join(dir, fileName)], { timeout: 120000, capture: false });
      assertDockerSaveImageIdentity(path.join(dir, fileName), key === 'database' ? dbImage : images[key]);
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
    archiveOpenclawConfig(cfg.openclawConfigDir, path.join(dir, openclawArchive));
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
      schemaVersion: CHECKPOINT_MANIFEST_VERSION,
      name,
      createdAt: new Date().toISOString(),
      images,
      database: { image: dbImage, ...dbIdentity },
      writerStates: originalWriterStates,
      writerStatesFile,
      auxiliaryWriterImages,
      databaseHbaRecovery: databaseFence.recovery,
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
    checkpointComplete = true;
  } finally {
    if ((!leaveStopped || !checkpointComplete) && databaseFence) {
      restoreDatabaseWriterFence(cfg, databaseFence);
      restoreWriterStates(cfg, originalWriterStates, docker, auxiliaryWriterImages);
    }
  }
  console.log(dir);
  return {
    directory: dir,
    writerStates: originalWriterStates,
    auxiliaryWriterImages,
    databaseFence,
  };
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
  const hbaRecovery = manifest.databaseHbaRecovery;
  const legacy = manifest.schemaVersion === 3;
  if ((!legacy && manifest.schemaVersion !== CHECKPOINT_MANIFEST_VERSION)
      || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(manifest.name)
      || (legacy && ['writerStatesFile', 'writerStates', 'auxiliaryWriterImages']
        .some(key => Object.hasOwn(manifest, key)))
      || (!legacy && (manifest.writerStatesFile !== WRITER_STATES_RECOVERY_FILE
      || !validWriterStateRecord(manifest.writerStates)
      || !validAuxiliaryImageRecord(manifest.auxiliaryWriterImages)
      || Object.keys(manifest.auxiliaryWriterImages)
        .some(container => !Object.hasOwn(manifest.writerStates, container))))
      || !manifest.images || !['app', 'operator', 'kometa', 'gateway'].every(key => IMAGE_ID.test(manifest.images[key]))
      || !manifest.database || !IMAGE_ID.test(manifest.database.image)
      || typeof manifest.database.name !== 'string'
      || typeof manifest.database.owner !== 'string'
      || !/^\d+$/.test(manifest.database.systemIdentifier || '')
      || !hbaRecovery || typeof hbaRecovery.snapshot !== 'string'
      || typeof hbaRecovery.metadata !== 'string'
      || !CHECKPOINT_FILE.test(hbaRecovery.snapshot)
      || !CHECKPOINT_FILE.test(hbaRecovery.metadata)
      || hbaRecovery.snapshot === hbaRecovery.metadata
      || typeof hbaRecovery.path !== 'string'
      || !/^\/[A-Za-z0-9._/-]+$/.test(hbaRecovery.path || '')
      || !Number.isInteger(hbaRecovery.mode) || hbaRecovery.mode < 0 || hbaRecovery.mode > 0o777
      || !Number.isSafeInteger(hbaRecovery.uid) || hbaRecovery.uid < 0
      || !Number.isSafeInteger(hbaRecovery.gid) || hbaRecovery.gid < 0
      || !/^[a-f0-9]{64}$/.test(hbaRecovery.sha256 || '')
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
  const expectedFiles = [...manifest.imageArchives, hbaRecovery.snapshot, hbaRecovery.metadata,
    ...(legacy ? [] : [manifest.writerStatesFile]),
    manifest.databaseDump, manifest.openclawConfig,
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
  let recoveryMetadata;
  try {
    recoveryMetadata = JSON.parse(fs.readFileSync(path.join(dir, hbaRecovery.metadata), 'utf8'));
  } catch {
    die('Checkpoint HBA recovery metadata is invalid');
  }
  const expectedRecoveryMetadata = {
    schemaVersion: 1,
    snapshot: hbaRecovery.snapshot,
    path: hbaRecovery.path,
    mode: hbaRecovery.mode,
    uid: hbaRecovery.uid,
    gid: hbaRecovery.gid,
    sha256: hbaRecovery.sha256,
  };
  if (!recoveryMetadata || typeof recoveryMetadata !== 'object' || Array.isArray(recoveryMetadata)
      || Object.keys(recoveryMetadata).length !== Object.keys(expectedRecoveryMetadata).length
      || Object.entries(expectedRecoveryMetadata).some(([key, value]) => recoveryMetadata[key] !== value)
      || sha256File(path.join(dir, hbaRecovery.snapshot)) !== hbaRecovery.sha256) {
    die('Checkpoint HBA recovery metadata does not match its durable snapshot');
  }
  if (legacy) return manifest;
  let writerStateRecovery;
  try {
    writerStateRecovery = JSON.parse(fs.readFileSync(path.join(dir, manifest.writerStatesFile), 'utf8'));
  } catch {
    die('Checkpoint writer-state recovery metadata is invalid');
  }
  if (!writerStateRecovery || typeof writerStateRecovery !== 'object' || Array.isArray(writerStateRecovery)
      || writerStateRecovery.schemaVersion !== 1
      || Object.keys(writerStateRecovery).length !== 3
      || !sameRecord(writerStateRecovery.states, manifest.writerStates)
      || !sameRecord(writerStateRecovery.auxiliaryWriterImages, manifest.auxiliaryWriterImages)) {
    die('Checkpoint writer-state recovery metadata does not match its manifest');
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

function dockerSaveImageMetadata(file) {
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
  return { configId: `sha256:${digest}`, configBytes };
}

function dockerSaveImageId(file) {
  return dockerSaveImageMetadata(file).configId;
}

function assertDockerSaveImageIdentity(file, runtimeId, dockerCommand = docker) {
  if (!IMAGE_ID.test(runtimeId)) die('Invalid Docker runtime image identity');
  const { configId, configBytes } = dockerSaveImageMetadata(file);
  if (configId === runtimeId) return;

  const entries = new Set(run('tar', ['-tf', file], { timeout: 120000, maxBuffer: 128 * 1024 * 1024 })
    .split(/\r?\n/));
  if (!entries.has('index.json')) die('Docker-save image identity mismatch');
  const readJson = name => {
    try {
      return JSON.parse(require('node:child_process').execFileSync('tar', ['-xOf', file, '--', name],
        { timeout: 120000, maxBuffer: 16 * 1024 * 1024 }));
    } catch {
      die('Invalid Docker-save OCI identity metadata');
    }
  };
  const index = readJson('index.json');
  if (index?.schemaVersion !== 2 || !Array.isArray(index.manifests)) {
    die('Invalid Docker-save OCI index');
  }
  const roots = index.manifests.filter(item => item?.digest === runtimeId);
  if (roots.length !== 1) die('Docker-save image identity mismatch');
  let config, runtime;
  try {
    config = JSON.parse(configBytes);
    runtime = JSON.parse(dockerCommand(['image', 'inspect', '--format', '{{json .}}', runtimeId]));
  } catch {
    die('Unable to verify Docker-save image platform');
  }
  if (!config || !runtime || typeof config.os !== 'string' || typeof config.architecture !== 'string'
      || config.os !== runtime.Os || config.architecture !== runtime.Architecture
      || (config.variant || '') !== (runtime.Variant || '')) {
    die('Docker-save image platform mismatch');
  }
  const indexTypes = new Set([
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
  ]);
  const manifestTypes = new Set([
    'application/vnd.oci.image.manifest.v1+json',
    'application/vnd.docker.distribution.manifest.v2+json',
  ]);
  let visited = 0;
  const containsConfig = (descriptor, depth) => {
    if (++visited > 512 || depth > 8 || !IMAGE_ID.test(descriptor?.digest || '')
        || !Number.isSafeInteger(descriptor.size) || descriptor.size < 0
        || descriptor.size > 16 * 1024 * 1024) {
      die('Invalid Docker-save OCI descriptor');
    }
    if (descriptor.platform
        && ((descriptor.platform.os && descriptor.platform.os !== runtime.Os)
          || (descriptor.platform.architecture && descriptor.platform.architecture !== runtime.Architecture)
          || (descriptor.platform.variant && descriptor.platform.variant !== (runtime.Variant || '')))) {
      return false;
    }
    if (!indexTypes.has(descriptor.mediaType) && !manifestTypes.has(descriptor.mediaType)) return false;
    const blob = `blobs/sha256/${descriptor.digest.slice(7)}`;
    if (!entries.has(blob)) die('Docker-save OCI image manifest is missing');
    const bytes = require('node:child_process').execFileSync('tar', ['-xOf', file, '--', blob],
      { timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    if (bytes.length !== descriptor.size
        || `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}` !== descriptor.digest) {
      die('Docker-save OCI descriptor digest mismatch');
    }
    let node;
    try { node = JSON.parse(bytes); } catch { die('Invalid Docker-save OCI identity metadata'); }
    if (node?.schemaVersion !== 2) die('Invalid Docker-save OCI identity metadata');
    if (indexTypes.has(descriptor.mediaType)) {
      if (!Array.isArray(node.manifests)) die('Invalid Docker-save OCI index');
      let found = false;
      for (const item of node.manifests) {
        if (containsConfig(item, depth + 1)) found = true;
      }
      return found;
    }
    if (node.config?.digest !== configId || node.config.size !== configBytes.length) {
      die('Docker-save OCI platform has a different image config');
    }
    return true;
  };
  if (!containsConfig(roots[0], 0)) die('Docker-save image identity mismatch');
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

function validateTarEntryPaths(entries, types, file = 'archive') {
  if (!entries.length || entries.some(entry => path.posix.isAbsolute(entry)
      || entry.split('/').includes('..') || entry.includes('\\') || entry.includes('\0'))) {
    die(`Archive contains unsafe or empty paths: ${path.basename(file)}`);
  }
  if (types.length !== entries.length || types.some(type => !['-', 'd', 'l'].includes(type))) {
    die(`Archive contains unsupported file types: ${path.basename(file)}`);
  }
  const normalize = entry => path.posix.normalize(entry.replace(/^\.\//, '')).replace(/\/$/, '');
  const symlinks = entries.filter((entry, index) => types[index] === 'l')
    .map(normalize).filter(entry => entry && entry !== '.');
  if (entries.some((entry, index) => {
    if (types[index] === 'l') return false;
    const member = normalize(entry);
    return symlinks.some(link => member.startsWith(`${link}/`));
  })) {
    die(`Archive contains a member beneath a symbolic link: ${path.basename(file)}`);
  }
  return symlinks;
}

function inspectTarEntries(file, gzip = true) {
  const entries = run('tar', [gzip ? '-tzf' : '-tf', file], { timeout: 120000 })
    .split(/\r?\n/).filter(Boolean);
  const details = run('tar', [gzip ? '-tvzf' : '-tvf', file], { timeout: 120000 })
    .split(/\r?\n/).filter(Boolean);
  const symlinks = validateTarEntryPaths(entries, details.map(entry => entry[0]), file);
  return { entries, symlinks };
}

function checkTarEntries(file, gzip = true) {
  return inspectTarEntries(file, gzip).entries;
}

function extractTarSafely(file, target, { gzip = true, preserveMetadata = false } = {}) {
  const { symlinks } = inspectTarEntries(file, gzip);
  run('tar', [gzip ? '-xzf' : '-xf', file,
    ...(preserveMetadata ? ['--same-owner', '--same-permissions', '--acls', '--xattrs']
      : ['--no-same-owner', '--no-same-permissions']),
    '-C', target], { timeout: 900000 });
  for (const member of symlinks) {
    const linkPath = path.join(target, ...member.split('/'));
    let stat;
    try { stat = fs.lstatSync(linkPath); }
    catch { die(`Archive symbolic link was not preserved: ${member}`); }
    if (!stat.isSymbolicLink()) die(`Archive symbolic link was not preserved: ${member}`);
    fs.readlinkSync(linkPath);
  }
  return symlinks;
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

function runMigrationUnderWriterFence(cfg, fence, signedImage, environmentFile) {
  updateDatabaseWriterFence(cfg, fence, ['127.0.0.1/32']);
  runDatabaseNamespace(cfg, signedImage, cfg.migration.entrypoint,
    cfg.migration.args, environmentFile);
}

function verifyOriginalDatabaseAccess(cfg, signedImage, environmentFile) {
  const probe = 'const{Client}=require("pg");(async()=>{const c=new Client({host:process.env.PG_HOST,' +
    'port:Number(process.env.PG_PORT),database:process.env.PG_DATABASE,user:process.env.PG_USER,' +
    'password:process.env.PG_PASSWORD,connectionTimeoutMillis:10000});try{await c.connect();' +
    'await c.query("SELECT 1");}finally{await c.end();}})().catch(()=>process.exit(1));';
  runDatabaseNamespace(cfg, signedImage, 'node', ['-e', probe], environmentFile,
    { timeout: 30000 });
}

function startDeployWriters(cfg, signed, {
  composeCommand = compose, dockerCommand = docker, waitHealthyCommand = waitHealthy,
} = {}) {
  composeCommand(cfg, ['up', '-d', '--no-deps', '--no-build', '--force-recreate', cfg.services.app], 900000);

  if (signed.operator) {
    composeCommand(cfg, ['up', '-d', '--no-deps', '--no-build', '--force-recreate',
      cfg.services.operator], 900000);
  } else if (dockerCommand(['inspect', '--format', '{{.State.Running}}', cfg.containers.operator]) !== 'true') {
    dockerCommand(['start', cfg.containers.operator], 300000);
  }

  for (const key of ['kometa', 'gateway']) {
    const container = cfg.containers[key];
    if (dockerCommand(['inspect', '--format', '{{.State.Running}}', container]) !== 'true') {
      dockerCommand(['start', container], 300000);
    }
  }
  for (const container of coreWriterContainers(cfg.containers)) {
    if (dockerCommand(['inspect', '--format', '{{.State.Running}}', container]) !== 'true') {
      die(`Required deployment writer did not start: ${container}`);
    }
  }
  waitHealthyCommand(cfg.containers.app);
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

  let checkpointCompleted = false, checkpointState = null;
  let imageSelectionChangeAttempted = false, migrationStarted = false;
  let composeDeploymentStarted = false, verified = false;
  const databaseEnvironmentFile = reviewedDatabaseEnvironment(cfg);
  try {
    checkpointState = checkpoint(checkpointName, cfg, { leaveStopped: true, lockHeld: true });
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
      runMigrationUnderWriterFence(cfg, checkpointState.databaseFence,
        signed.app.imageId, databaseEnvironmentFile);
    }
    restoreDatabaseWriterFence(cfg, checkpointState.databaseFence);
    verifyOriginalDatabaseAccess(cfg, signed.app.imageId, databaseEnvironmentFile);
    composeDeploymentStarted = true;
    startDeployWriters(cfg, signed);

    const runningAppImage = docker(['inspect', '--format', '{{.Image}}', cfg.containers.app]);
    if (runningAppImage !== signed.app.imageId) die('Running app image differs from the signed image identity');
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
    restoreAuxiliaryWriterStates(
      cfg, checkpointState.writerStates, checkpointState.auxiliaryWriterImages);
    verified = true;
    console.log(`Deployment verified at version ${release.version}; checkpoint ${checkpointName}`);
  } finally {
    if (!verified) {
      if (composeDeploymentStarted) {
        try { stopStack(cfg); }
        catch (error) { console.error(`Unable to stop writers after unverified deployment: ${error.message}`); }
      }
      if (checkpointCompleted) {
        if (!imageSelectionChangeAttempted && !migrationStarted && !composeDeploymentStarted) {
          restoreDatabaseWriterFence(cfg, checkpointState.databaseFence);
          restoreWriterStates(cfg, checkpointState.writerStates,
            docker, checkpointState.auxiliaryWriterImages);
        } else {
          try { updateDatabaseWriterFence(cfg, checkpointState.databaseFence, []); }
          catch (error) {
            console.error(`Unable to re-close the database writer fence: ${error.message}`);
          }
        }
      }
    }
  }
}

function assertCheckpointWriterInventory(manifest, cfg) {
  if (manifest.schemaVersion === 3) {
    if (cfg.auxiliaryWriterContainers?.length) {
      die('Legacy checkpoint has no durable auxiliary writer inventory');
    }
    return;
  }
  const expectedWriters = [...writerContainers(cfg)].sort();
  const recordedWriters = Object.keys(manifest.writerStates).sort();
  const expectedAuxiliaries = [...(cfg.auxiliaryWriterContainers || [])].sort();
  const recordedAuxiliaries = Object.keys(manifest.auxiliaryWriterImages).sort();
  if (JSON.stringify(expectedWriters) !== JSON.stringify(recordedWriters)
      || JSON.stringify(expectedAuxiliaries) !== JSON.stringify(recordedAuxiliaries)) {
    die('Checkpoint writer inventory differs from the reviewed configuration');
  }
}

function restoreDatabaseArguments(cfg, dbContainer, dbImage) {
  return ['run', '-d', '--network', 'none', '--name', dbContainer,
    '--rm', '--memory', cfg.database.restoreMemoryLimit,
    '-e', `POSTGRES_USER=${cfg.database.adminUser}`,
    '-e', 'POSTGRES_DB=postgres',
    '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
    '-e', `PGDATA=${cfg.database.dataDir}/restore`,
    '--tmpfs', `${cfg.database.dataDir}:rw,nosuid,nodev,mode=1777,size=${cfg.database.restoreTmpfsSize}`, dbImage];
}

function waitForRestoreDatabase(cfg, dbContainer, spawnCommand = spawnSync) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const probe = spawnCommand('docker', ['exec', dbContainer, 'pg_isready',
      '-h', '127.0.0.1', '-U', cfg.database.adminUser, '-d', 'postgres'],
    { encoding: 'utf8', timeout: 10000 });
    if (probe.status === 0) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
  die('Disposable PostgreSQL did not become ready');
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
  assertCheckpointWriterInventory(manifest, cfg);
  const expectedAuxiliaries = [...(cfg.auxiliaryWriterContainers || [])].sort();
  for (const container of expectedAuxiliaries) {
    if (docker(['inspect', '--format', '{{.Image}}', container])
        !== manifest.auxiliaryWriterImages[container]) {
      die(`Auxiliary writer image changed; refusing restore readiness: ${container}`);
    }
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
  let createAttempted = false;
  try {
    assertRestoreMemory(cfg.database.restoreTmpfsSize, cfg.database.restoreMemoryLimit, os.freemem());
    const imageArchives = [
      ['app', 'app-image.tar'], ['operator', 'operator-image.tar'],
      ['kometa', 'kometa-image.tar'], ['gateway', 'gateway-image.tar'],
      ['database', 'database-image.tar'],
    ];
    for (const [key, file] of imageArchives) {
      if (!manifest.imageArchives.includes(file)) die(`Checkpoint is missing ${key} image archive`);
      const id = key === 'database' ? manifest.database.image : manifest.images[key];
      assertDockerSaveImageIdentity(path.join(dir, file), id);
      if (docker(['image', 'inspect', '--format', '{{.Id}}', id]) !== id) {
        die(`Checkpoint ${key} image is not available for isolated restore validation`);
      }
    }
    for (const mount of manifest.writable) {
      const target = path.join(temp, 'mounts', mount.destination.slice(1).replaceAll('/', '__'));
      fs.mkdirSync(target, { recursive: true });
      extractTarSafely(path.join(dir, mount.archive), target);
    }
    const configTarget = path.join(temp, 'openclaw');
    const cronTarget = path.join(temp, 'cron');
    fs.mkdirSync(configTarget, { recursive: true });
    fs.mkdirSync(cronTarget, { recursive: true });
    extractTarSafely(path.join(dir, manifest.openclawConfig), configTarget);
    extractTarSafely(path.join(dir, manifest.cronSqlite), cronTarget);
    const deploymentTarget = path.join(temp, 'deployment');
    fs.mkdirSync(deploymentTarget, { recursive: true });
    extractTarSafely(deploymentArchive, deploymentTarget, { preserveMetadata: true });
    for (const file of manifest.deploymentFiles) {
      const restored = path.join(deploymentTarget, ...file.archivePath.split('/'));
      const stat = fs.lstatSync(restored);
      if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== file.mode
          || stat.uid !== file.uid || stat.gid !== file.gid || sha256File(restored) !== file.sha256) {
        die(`Deployment file restore validation failed: ${file.source}`);
      }
    }
    const sqliteBackup = path.join(cronTarget, 'cron.sqlite3.backup');
    const sqliteCheck = spawnSync(process.execPath, ['-e',
      "const { DatabaseSync } = require('node:sqlite'); " +
        `const db = new DatabaseSync(process.argv[1], { readOnly: true }); ` +
        "try { process.stdout.write(db.prepare('PRAGMA integrity_check').all()" +
        ".map(row => row.integrity_check).join('\\n')); } finally { db.close(); }",
      sqliteBackup], { encoding: 'utf8', timeout: 120000 });
    if (sqliteCheck.error || sqliteCheck.status !== 0 || (sqliteCheck.stdout || '').trim() !== 'ok') {
      die('Disposable cron SQLite integrity validation failed');
    }

    const dbImage = manifest.database.image;
    createAttempted = true;
    docker(restoreDatabaseArguments(cfg, dbContainer, dbImage), 300000);
    waitForRestoreDatabase(cfg, dbContainer);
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

function validatePublisherJournal(journal, location, gatewayImage) {
  if (!isRecord(journal) || journal.schemaVersion !== 1 || journal.relative !== location.relative
      || journal.gatewayImage !== gatewayImage || !IMAGE_ID.test(journal.appImage)
      || !/^[a-f0-9]{64}$/.test(journal.originalHash || '')
      || !/^[a-f0-9]{64}$/.test(journal.candidateHash || '')
      || !['prepared', 'verified', 'restored'].includes(journal.status)
      || typeof journal.previousPath !== 'string' || typeof journal.nextPath !== 'string'
      || journal.previousPath === journal.nextPath
      || !journal.previousPath.startsWith(`${location.mountPath}/`)
      || !journal.nextPath.startsWith(`${location.mountPath}/`)
      || path.posix.normalize(journal.previousPath) !== journal.previousPath
      || path.posix.normalize(journal.nextPath) !== journal.nextPath
      || !journal.nextPath.endsWith('/publisher')) {
    die('Publisher transaction journal does not match the reviewed checkpoint and Gateway');
  }
  assertPublisherMountPaths(location, [journal.previousPath, journal.nextPath]);
}

function recoverBoardPublisher(values, lockHeld = false) {
  if (values.yes !== true) die('Publisher recovery requires --yes because it stops writers');
  const cfg = readConfig(values.config);
  if (!lockHeld) return withHostLock(cfg, () => recoverBoardPublisher(values, true));
  const name = values.positional;
  if (!name || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name)) {
    die('Publisher recovery requires an explicit checkpoint name');
  }
  const checkpointDir = path.join(cfg.checkpointDir, name);
  const manifest = loadManifest(checkpointDir);
  if (manifest.name !== name) die('Publisher recovery checkpoint identity differs');
  assertCheckpointWriterInventory(manifest, cfg);
  const journalFile = path.join(checkpointDir, 'publisher-transaction.json');
  const stat = fs.lstatSync(journalFile);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) {
    die('Publisher recovery journal must be a private regular file');
  }
  const journal = JSON.parse(fs.readFileSync(journalFile, 'utf8'));
  if (typeof journal?.relative !== 'string') die('Publisher checkpoint config path is unsafe');
  const location = inspectBoardPublisherConfig(cfg, journal.relative);
  const currentImage = docker(['inspect', '--format', '{{.Image}}', cfg.containers.gateway]);
  if (currentImage !== manifest.images.gateway) die('Publisher recovery Gateway image differs from the checkpoint');
  validatePublisherJournal(journal, location, currentImage);
  stopStack(cfg);
  restoreBoardPublisherSwitch(cfg, checkpointDir, { journalFile, journal, location });
  console.log(`Publisher config restored from checkpoint ${name}; writers remain stopped and full deployment recovery may still be required`);
}

function usage() {
  console.log(`Usage:
  full-checkpoint-deploy checkpoint --config REVIEWED.json --yes NAME
  full-checkpoint-deploy deploy --config REVIEWED.json --manifest FILE --public-key FILE --archive FILE [--operator-archive FILE] --yes NAME
  full-checkpoint-deploy align-publisher --config REVIEWED.json --manifest FILE --public-key FILE --archive FILE [--operator-archive FILE] --yes NAME
  full-checkpoint-deploy restore-dry-run --config REVIEWED.json NAME
  full-checkpoint-deploy recover-publisher --config REVIEWED.json --yes NAME`);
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
  if (command === 'align-publisher') return alignPublisher(values);
  if (command === 'restore-dry-run') return restoreDryRun(values);
  if (command === 'recover-publisher') return recoverBoardPublisher(values);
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
  verifyArchiveFile, verifySignedRelease, dockerSaveImageId, assertDockerSaveImageIdentity, checkTarEntries,
  validateTarEntryPaths, extractTarSafely, persistActiveImageSelection,
  archiveDeploymentFiles, restoreDryRun, dbQuiescence,
  assertCheckpointWriterInventory, restoreDatabaseArguments, waitForRestoreDatabase,
  assertNoActiveDatabaseTransactions, waitForDatabaseDrain, writerFenceContent,
  cidrContainsAddress,
  installDatabaseWriterFence, captureDatabaseWriterFence, applyDatabaseWriterFence,
  updateDatabaseWriterFence, restoreDatabaseWriterFence,
  buildDatabaseEnvironmentFile, databaseNamespaceRunArguments, runDatabaseNamespace,
  verifyNoOtherWriters, persistWriterStatesRecovery,
  writerContainers, startDeployWriters, captureWriterStates, captureAuxiliaryWriterImages,
  restoreAuxiliaryWriterStates, restoreWriterStates, stopContainerGracefully,
  assertCheckpointDatabaseIdentity, assertNodeVersion, isPrivateConfigMode, parseLsofPids,
  lsofPids, verifyNoHostOpenFiles,
  resourceKey, mountsConflict, archiveMount, archiveOpenclawConfig, assertGatewayConfigMount,
  lsofArguments, verifyNamedVolumeArchive,
  prepareBoardPublisherStage, verifyBoardPublisherPackagingMounts,
  verifyBoardPublisherReloadReceipt,
  planBoardPublisherConfig,
  boardPublisherConfigLocation, inspectBoardPublisherConfig, assertPublisherMountPaths,
  assertPublisherSymlinkWithinSource, stageBoardPublisherSource, prepareBoardPublisherSwitch, applyBoardPublisherSwitch,
  restoreBoardPublisherSwitch,
  validatePublisherJournal, recoverBoardPublisher,
  alignBoardPublisherRelease, alignPublisher, publisherAlignmentTransaction,
  publisherInspectionDetails, boardPublisherAlignmentSummary, boardPublisherFullManifest,
  waitForGatewayPublisherReady,
  boardPublisherInspectPath, boardPublisherInstalledManifest, verifyBoardPublisherInstalledFiles,
  verifyBoardPublisherCliHelp,
  verifyBoardPublisherStockCli,
};
