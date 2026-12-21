#!/usr/bin/env node
'use strict';

// Host/operator only: requests select repository recipes, never commands or images.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { isDeepStrictEqual } = require('node:util');
const { atomicJson, readJson } = require('../lib/updateSpool');
const { MODULES, PROVIDERS, selection, generateModuleCompose, immutableImage, containerArgs, iconBytes } = require('./athena-compose.cjs');
const { createExistingDriver } = require('./athena-existing-driver');

const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const ACTIONS = ['install', 'enable', 'disable', 'uninstall'];

function request(value) {
  if (!value || Object.keys(value).some(key => !['id', 'kind', 'moduleId', 'action'].includes(key))
      || !/^[a-f0-9]{32}$/.test(value.id) || value.kind !== 'module-compose'
      || !MODULES.includes(value.moduleId) || !ACTIONS.includes(value.action)) throw new Error('Invalid bounded module request');
  return value;
}

function candidateSelection(current, intent) {
  const next = selection(current);
  const state = next.modules[intent.moduleId] || { installed: false, enabled: false };
  if (['enable', 'disable'].includes(intent.action) && !state.installed) throw new Error('Install module before enable/disable');
  next.modules[intent.moduleId] = {
    installed: intent.action !== 'uninstall',
    enabled: intent.action === 'enable',
  };
  return next;
}

function docker(args) {
  const result = spawnSync('docker', args, { shell: false, encoding: 'utf8', timeout: 120000,
    maxBuffer: 65536, stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.error || result.status !== 0) throw new Error(`Docker module operation failed (${result.error?.code || result.status})`);
  return result.stdout.trim();
}

function readConfig(file) {
  const config = readJson(file);
  if (!config || config.schemaVersion !== 1 || !path.isAbsolute(config.root)
      || !/^athena-[a-z0-9][a-z0-9-]{0,32}$/.test(config.project)
      || Object.keys(config).some(key => !['schemaVersion', 'root', 'project', 'iconPath', 'media', 'operator', 'images', 'database'].includes(key))) {
    throw new Error('Invalid private module deployment configuration');
  }
  if (fs.realpathSync(config.root) !== path.resolve(config.root)) throw new Error('Module root cannot be a symbolic link');
  return config;
}

function reconcileExisting(config, host, intent, run) {
  if (intent.moduleId !== 'media' || !['enable', 'disable'].includes(intent.action)) {
    throw new Error('Existing deployments require an explicit migration for module installation/removal');
  }
  if (host.root !== config.root || host.project !== config.project
      || (config.database && (config.database.user !== host.existing?.database?.user
        || config.database.name !== host.existing?.database?.name))) {
    throw new Error('Module configuration disagrees with the existing deployment review');
  }
  if (config.media?.provision?.length) throw new Error('Existing Media providers require an explicit provisioning migration');
  const driver = createExistingDriver(host, (program, args) => {
    if (program !== 'docker') throw new Error('Unexpected module inspection command');
    return run(args);
  }, digest, {});
  const observed = driver.readModuleSelection();
  const next = candidateSelection(observed.selection, intent);
  const enabled = candidateSelection(next, { ...intent, action: 'enable' });
  const generated = generateModuleCompose({ ...config, modules: enabled });
  if (generated.operatorConfig) {
    const operatorFile = path.join(config.root, 'deployment', 'operator.json');
    if (!isDeepStrictEqual(readJson(operatorFile), generated.operatorConfig)) {
      throw new Error('Existing operator capabilities require an explicit configuration migration');
    }
    const operators = observed.services.map(service => JSON.parse(run(['inspect', service.id]))[0])
      .filter(info => info.Config?.Labels?.['com.docker.compose.project'] === config.project
        && info.Config?.Labels?.['com.docker.compose.service'] === 'operator');
    if (operators.length !== 1 || !operators[0].Mounts?.some(mount =>
      mount.Type === 'bind' && mount.Source === operatorFile
        && mount.Destination === '/config/operator.json' && mount.RW === false)) {
      throw new Error('Existing Media operator configuration mount is not verified');
    }
  }
  return { services: [], removed: [], runtimeOnly: true };
}

function reconcile(config, intent, run = docker) {
  request(intent);
  const root = config.root;
  const composeFile = path.join(root, 'compose.yaml');
  const baseFile = path.join(root, 'compose-base.json');
  const hostFile = path.join(root, 'host.json');
  const host = readJson(hostFile);
  if (host?.driver === 'existing-compose') return reconcileExisting(config, host, intent, run);
  if (host?.project !== config.project || digest(composeFile) !== host.composeSha256
      || digest(baseFile) !== host.moduleBaseSha256) throw new Error('Reviewed deployment hashes changed');
  const previous = readJson(composeFile);
  const base = readJson(baseFile);
  const activeImage = readJson(path.join(root, 'active-image.json'))?.services?.app?.image;
  if (typeof activeImage !== 'string' || !activeImage) throw new Error('Missing host-owned active app image');
  if (!base || base.name !== config.project || Object.keys(base.services || {})
    .some(role => !['app', 'db', 'redis', 'gateway', 'browser-worker'].includes(role))) {
    throw new Error('Module base must contain only reviewed Core/native/browser services');
  }
  const args = ['compose', '--project-name', config.project, '--project-directory', root,
    '-f', composeFile, '-f', path.join(root, 'active-image.json')];
  const database = config.database || { user: 'athena', name: 'athena' };
  if (!database || Object.keys(database).some(key => !['user', 'name'].includes(key))
      || ![database.user, database.name].every(value => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_-]{0,62}$/.test(value))) {
    throw new Error('Invalid trusted database identity');
  }
  const current = selection(JSON.parse(run([...args, 'exec', '-T', 'db', 'psql', '-U', database.user, '-d', database.name,
    '-tAc', "SELECT value::text FROM instance_settings WHERE scope='modules' AND setting_key='selection'"])));
  const next = candidateSelection(current, intent);
  const ensureImage = image => run(image.startsWith('sha256:') ? ['image', 'inspect', image] : ['pull', image]);
  const generated = generateModuleCompose({ ...config, modules: next });
  const composed = { ...base, services: { ...base.services, ...generated.compose.services } };
  const temporary = path.join(root, `module-compose-${intent.id}.json`);
  const operatorFile = path.join(root, 'deployment', 'operator.json');
  const oldOperator = fs.existsSync(operatorFile) ? fs.readFileSync(operatorFile) : null;
  const composeBytes = fs.readFileSync(composeFile);
  const removed = Object.keys(previous.services).filter(role => !Object.hasOwn(composed.services, role));
  if (removed.some(role => ![...Object.keys(PROVIDERS), 'operator'].includes(role))) throw new Error('Cannot remove a Core/native service');
  const changed = Object.keys(generated.compose.services).filter(role =>
    JSON.stringify(previous.services[role]) !== JSON.stringify(composed.services[role])
    || (role === 'operator' && JSON.stringify(readJson(operatorFile)) !== JSON.stringify(generated.operatorConfig)));
  if (intent.moduleId === 'media' && intent.action === 'install') {
    // Disabled installation downloads selected dependencies but launches no work.
    for (const id of config.media?.provision || []) ensureImage(immutableImage(config.images?.[id], PROVIDERS[id]?.repository));
    if (config.media?.processing) ensureImage(immutableImage(config.images?.['media-processor']));
  }
  iconBytes();
  for (const role of Object.keys(generated.compose.services)) {
    if (Object.hasOwn(PROVIDERS, role)) fs.mkdirSync(path.join(root, 'dependencies', role), { recursive: true, mode: 0o700 });
  }
  fs.mkdirSync(path.join(root, 'deployment'), { recursive: true, mode: 0o700 });
  atomicJson(temporary, composed);
  let replaced = false;
  let affected = false;
  try {
    run(['compose', '--project-name', config.project, '--project-directory', root, '-f', temporary,
      '-f', path.join(root, 'active-image.json'), 'config', '--quiet']);
    for (const role of changed) ensureImage(composed.services[role].image);
    if (removed.length) {
      affected = true;
      run([...args, 'stop', '--timeout', '30', ...removed]);
      run([...args, 'rm', '-f', ...removed]); // No volumes/data deletion.
    }
    if (generated.operatorConfig) atomicJson(operatorFile, generated.operatorConfig);
    fs.renameSync(temporary, composeFile);
    replaced = true;
    affected = true;
    if (changed.length) run([...args, 'up', '-d', '--no-build', '--force-recreate', '--wait', ...changed]);
    atomicJson(hostFile, { ...host, composeSha256: digest(composeFile) });
    atomicJson(path.join(root, 'deployment', 'manifest.json'), {
      schemaVersion: 1, project: config.project, modules: next,
      services: Object.fromEntries(Object.entries(composed.services).map(([role, service]) =>
        [role, { image: role === 'app' ? activeImage : service.image, lifecycle: role === 'app' ? 'managed-app' : 'operator-owned' }])),
      ...(config.images?.['media-processor'] && next.modules.media?.installed
        ? { processor: { image: config.images['media-processor'], lifecycle: 'ephemeral' } } : {}),
    });
    return { services: Object.keys(generated.compose.services), removed };
  } catch (error) {
    if (affected || replaced) {
      fs.writeFileSync(composeFile, composeBytes, { mode: 0o600 });
      if (oldOperator) fs.writeFileSync(operatorFile, oldOperator, { mode: 0o600 });
      atomicJson(hostFile, host);
      try {
        const added = Object.keys(composed.services).filter(role => !Object.hasOwn(previous.services, role));
        if (added.length) {
          atomicJson(temporary, composed);
          const candidateArgs = ['compose', '--project-name', config.project, '--project-directory', root, '-f', temporary];
          run([...candidateArgs, 'stop', '--timeout', '30', ...added]);
          run([...candidateArgs, 'rm', '-f', ...added]);
        }
        const previousOptional = Object.keys(previous.services).filter(role => !Object.hasOwn(base.services, role));
        if (previousOptional.length) run([...args, 'up', '-d', '--no-build', ...previousOptional]);
      } catch { throw new Error('Module deployment failed; prior service recovery also failed, inspect host state'); }
    }
    throw error;
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function tick(configFile, run = docker) {
  const config = readConfig(configFile);
  const requests = path.join(config.root, 'requests', 'modules');
  const status = path.join(config.root, 'status', 'modules');
  for (const directory of [requests, status]) {
    fs.mkdirSync(directory, { recursive: true, mode: directory === status ? 0o755 : 0o700 });
    if (!fs.lstatSync(directory).isDirectory() || fs.lstatSync(directory).isSymbolicLink()) throw new Error('Invalid module spool directory');
  }
  if (process.platform !== 'win32') {
    const owner = fs.statSync(path.dirname(requests));
    fs.chownSync(requests, owner.uid, owner.gid);
  }
  fs.chmodSync(status, 0o755);
  const pending = fs.readdirSync(requests).filter(name => /^[a-f0-9]{32}\.json$/.test(name)).sort();
  if (pending.length > 32) throw new Error('Module request inventory exceeds its bounded capacity');
  atomicJson(path.join(status, 'executor.json'), { ready: true, checkedAt: new Date().toISOString() }, 0o644);
  if (!pending.length) return;
  const file = path.join(requests, pending[0]);
  const intent = request(readJson(file));
  if (pending[0] !== `${intent.id}.json` || fs.lstatSync(file).isSymbolicLink()) throw new Error('Module request identity mismatch');
  const receipt = path.join(status, `${intent.id}.json`);
  const previous = readJson(receipt);
  if (previous) {
    if (previous.status === 'running') atomicJson(receipt, {
      ...intent, status: 'failed', error: 'Interrupted module operation; effects UNKNOWN, inspect before a new request',
    }, 0o644);
    fs.unlinkSync(file);
    return;
  }
  const lock = path.join(config.root, 'recovery', 'host.lock');
  let descriptor;
  try { descriptor = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    atomicJson(path.join(status, 'executor.json'), { ready: false, checkedAt: new Date().toISOString() }, 0o644);
    return;
  }
  fs.writeFileSync(descriptor, String(process.pid));
  fs.fsyncSync(descriptor);
  fs.closeSync(descriptor);
  try {
    atomicJson(receipt, { ...intent, status: 'running' }, 0o644);
    const outcome = reconcile(config, intent, run);
    atomicJson(receipt, { ...intent, status: 'succeeded', ...outcome }, 0o644);
  } catch (error) {
    atomicJson(receipt, { ...intent, status: 'failed', error: 'Module provisioning failed; inspect private operator diagnostics before retry' }, 0o644);
    throw error;
  } finally { fs.unlinkSync(file); fs.unlinkSync(lock); }
}

function dispatch(configFile, run = docker) {
  const config = readConfig(configFile);
  const relative = path.relative(config.root, path.resolve(configFile));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Provision configuration must reside under the instance root');
  const image = immutableImage(config.images?.operator);
  const requests = path.join(config.root, 'requests', 'modules');
  const status = path.join(config.root, 'status', 'modules');
  for (const directory of [requests, status]) {
    fs.mkdirSync(directory, { recursive: true, mode: directory === status ? 0o755 : 0o700 });
    if (fs.lstatSync(directory).isSymbolicLink()) throw new Error('Invalid module spool directory');
  }
  if (process.platform !== 'win32') {
    const owner = fs.statSync(path.dirname(requests));
    fs.chownSync(requests, owner.uid, owner.gid);
  }
  fs.chmodSync(status, 0o755);
  atomicJson(path.join(status, 'executor.json'), { ready: false, checkedAt: new Date().toISOString() }, 0o644);
  if (fs.existsSync(path.join(config.root, 'recovery', 'host.lock'))) return;
  const imageId = run(['image', 'inspect', '--format', '{{.Id}}', image]);
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) throw new Error('Cannot identify the qualified provisioner image');
  atomicJson(path.join(status, 'executor.json'), { ready: true, checkedAt: new Date().toISOString() }, 0o644);
  if (!fs.readdirSync(requests).some(name => /^[a-f0-9]{32}\.json$/.test(name))) return;
  const name = `${config.project}-module-deployment-1`;
  const existing = run(['ps', '-a', '--filter', `label=com.docker.compose.project=${config.project}`,
    '--filter', 'label=com.docker.compose.service=module-deployment', '--format', '{{.Names}} {{.State}}']);
  if (existing) {
    const entries = existing.split(/\r?\n/);
    if (entries.length !== 1 || !entries[0].startsWith(`${name} `)) throw new Error('Provisioner identity mismatch');
    if (entries[0] === `${name} running`) return;
    run(['rm', name]);
  }
  const id = run(['run', '-d', '--rm', ...containerArgs(config.project, 'module-deployment', config.iconPath),
    '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--cap-add', 'CHOWN', '--cap-add', 'DAC_OVERRIDE',
    '--security-opt', 'no-new-privileges:true',
    '--pids-limit', '128', '--memory', '512m', '--cpus', '1',
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
    '--mount', `type=bind,src=${config.root},dst=${config.root}`,
    '--mount', 'type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock',
    '--entrypoint', 'node', image, '/opt/athena/scripts/athena-module-deployment.cjs', 'tick', configFile]);
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Cannot identify the started provisioner; inspect effects before retry');
}

if (require.main === module) {
  try {
    if (!['tick', 'dispatch'].includes(process.argv[2]) || process.argv.length !== 4) throw new Error('Usage: athena-module-deployment.cjs tick|dispatch PRIVATE_CONFIG_FILE');
    if (process.argv[2] === 'tick') tick(process.argv[3]);
    else dispatch(process.argv[3]);
  } catch (error) { console.error(`Module deployment failed: ${error.message}`); process.exitCode = 1; }
}

module.exports = { request, candidateSelection, readConfig, reconcile, tick, dispatch };
