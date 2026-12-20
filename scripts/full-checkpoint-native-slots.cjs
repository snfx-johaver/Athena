#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const host = require('./full-checkpoint-deploy.cjs');

function fail(message) { throw new Error(message); }
function record(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function digest(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }

function syncDirectory(directory) {
  if (process.platform === 'win32') return;
  const fd = fs.openSync(directory, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function syncFile(file) {
  if (process.platform === 'win32') return;
  const fd = fs.openSync(file, 'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function copyMetadata(source, destination) {
  if (process.platform === 'win32') {
    fs.chmodSync(destination, fs.statSync(source).mode & 0o7777);
    return;
  }
  const result = spawnSync('cp', ['--preserve=all', '--attributes-only',
    '--', source, destination], { encoding: 'utf8', timeout: 30000 });
  if (result.error || result.status !== 0) fail('Unable to preserve native config metadata');
}

function sourceStat(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    fail('Native config must be a regular, non-hardlinked file');
  }
  return stat;
}

function sameIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino && right.nlink === 1;
}

function slotCandidate(original, models) {
  let config;
  try { config = JSON.parse(original.toString('utf8')); }
  catch { fail('Native config must be strict JSON for this transaction'); }
  if (!record(config?.agents?.entries) || !record(config.agents.defaults)) {
    fail('Native agent configuration is missing');
  }
  let changed = false;
  for (const [agent, model] of Object.entries(models)) {
    if (!['frost-mind', 'frost-voice'].includes(agent)
        || typeof model !== 'string' || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(model)) {
      fail('Invalid interactive agent or model reference');
    }
    const entry = config.agents.entries[agent];
    if (!record(entry)) fail(`Interactive agent is missing: ${agent}`);
    const primary = value => typeof value === 'string' ? value : value?.primary;
    if ((primary(entry.model) || primary(config.agents.defaults.model)) !== model) {
      fail(`Interactive primary model differs from the reviewed reference: ${agent}`);
    }
    let node = entry;
    for (const key of ['models', model, 'params', 'extraBody']) {
      if (!Object.hasOwn(node, key)) node[key] = {};
      if (!record(node[key])) fail(`Interactive model parameter is not an object: ${agent}`);
      node = node[key];
    }
    if (Object.hasOwn(node, 'id_slot') && node.id_slot !== 0) {
      fail(`Interactive model already has a conflicting slot: ${agent}`);
    }
    if (!Object.hasOwn(node, 'id_slot')) changed = true;
    node.id_slot = 0;
  }
  if (Object.keys(models).sort().join(',') !== 'frost-mind,frost-voice') {
    fail('Both interactive agents must be supplied');
  }
  if (!changed) fail('Both interactive slot settings are already present');
  return Buffer.from(`${JSON.stringify(config, null, 2)}\n`);
}

function prepareEdit(directory, models) {
  const target = path.join(directory, 'openclaw.json');
  if (fs.realpathSync(directory) !== path.resolve(directory)) fail('Native config directory traverses a symlink');
  const stat = sourceStat(target);
  const original = fs.readFileSync(target);
  const candidate = slotCandidate(original, models);
  const suffix = crypto.randomUUID();
  const staged = path.join(directory, `.athena-slot-candidate-${suffix}`);
  const backup = path.join(directory, `.athena-slot-original-${suffix}`);
  const edit = { target, staged, backup, stat, originalHash: digest(original),
    candidateHash: digest(candidate), published: false };
  try {
    fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
    edit.backupStat = sourceStat(backup);
    copyMetadata(target, backup);
    fs.copyFileSync(target, staged, fs.constants.COPYFILE_EXCL);
    edit.stagedStat = sourceStat(staged);
    copyMetadata(target, staged);
    const fd = fs.openSync(staged, 'r+');
    try {
      fs.ftruncateSync(fd, 0);
      fs.writeFileSync(fd, candidate);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    copyMetadata(target, staged);
    syncFile(staged);
    syncFile(backup);
    syncDirectory(directory);
    if (digest(fs.readFileSync(backup)) !== edit.originalHash
        || digest(fs.readFileSync(staged)) !== edit.candidateHash
        || [sourceStat(backup), sourceStat(staged)].some(copy =>
          copy.uid !== stat.uid || copy.gid !== stat.gid || (copy.mode & 0o7777) !== (stat.mode & 0o7777))
        || !sameIdentity(stat, sourceStat(target))
        || digest(fs.readFileSync(target)) !== edit.originalHash) {
      fail('Native config changed while preparing the candidate');
    }
    return edit;
  } catch (error) {
    cleanupEdit(edit);
    throw error;
  }
}

function publishEdit(edit) {
  if (!sameIdentity(edit.stat, sourceStat(edit.target))
      || !sameIdentity(edit.stagedStat, sourceStat(edit.staged))
      || !sameIdentity(edit.backupStat, sourceStat(edit.backup))
      || digest(fs.readFileSync(edit.target)) !== edit.originalHash
      || digest(fs.readFileSync(edit.staged)) !== edit.candidateHash
      || digest(fs.readFileSync(edit.backup)) !== edit.originalHash) {
    fail('Native config revision or prepared file changed before publication');
  }
  fs.renameSync(edit.staged, edit.target);
  edit.published = true;
  syncDirectory(path.dirname(edit.target));
  if (digest(fs.readFileSync(edit.target)) !== edit.candidateHash) fail('Published native config did not match');
}

function rollbackEdit(edit) {
  const identity = edit.published ? edit.stagedStat : edit.stat;
  if (!sameIdentity(identity, sourceStat(edit.target))
      || digest(fs.readFileSync(edit.target)) !== (edit.published ? edit.candidateHash : edit.originalHash)) {
    fail('Native config changed; refusing automatic recovery');
  }
  if (!edit.published) return;
  if (!sameIdentity(edit.backupStat, sourceStat(edit.backup))
      || digest(fs.readFileSync(edit.backup)) !== edit.originalHash) fail('Native config recovery copy changed');
  fs.renameSync(edit.backup, edit.target);
  edit.published = false;
  syncDirectory(path.dirname(edit.target));
  if (digest(fs.readFileSync(edit.target)) !== edit.originalHash) fail('Native config recovery verification failed');
}

function cleanupEdit(edit) {
  for (const [file, stat] of [[edit.staged, edit.stagedStat], [edit.backup, edit.backupStat]]) {
    if (!stat || !fs.existsSync(file)) continue;
    if (!sameIdentity(stat, sourceStat(file))) fail('Temporary native config file changed; refusing cleanup');
    fs.unlinkSync(file);
  }
  syncDirectory(path.dirname(edit.target));
}

function inspectValidator(name) {
  const result = spawnSync('docker', ['inspect', '--format',
    '{{index .Config.Labels "org.athena.slot-validation"}}', name],
  { encoding: 'utf8', timeout: 30000 });
  if (!result.error && result.status === 0) return { exists: true, owner: result.stdout.trim() };
  if (!result.error && result.status === 1 && /No such (?:object|container)/i.test(result.stderr || '')) {
    return { exists: false };
  }
  fail('Unable to verify disposable native validator state');
}

function validateCandidate(cfg, edit, image, { inspect = inspectValidator } = {}) {
  if (edit.staged.includes(',')) fail('Native config path cannot be represented as a Docker bind mount');
  const volumes = JSON.parse(host.docker(['image', 'inspect', '--format', '{{json .Config.Volumes}}', image]));
  if (volumes && Object.keys(volumes).length) fail('Gateway image declares volumes; isolated validation is unavailable');
  const owner = crypto.randomUUID();
  const name = `athena-slot-validator-${owner}`;
  if (inspect(name).exists) fail('Disposable native validator name already exists');
  let validationError;
  try {
    host.docker(['run', '--rm', '--name', name, '--label', `org.athena.slot-validation=${owner}`,
      '--pull', 'never', '--network', 'none', '--read-only',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--tmpfs', '/tmp:rw,nosuid,nodev,size=128m',
      '--user', `${edit.stat.uid}:${edit.stat.gid}`,
      '--env', 'HOME=/tmp', '--env', 'OPENCLAW_STATE_DIR=/tmp',
      '--env', 'OPENCLAW_CONFIG_PATH=/candidate/openclaw.json',
      '--mount', `type=bind,src=${edit.staged},dst=/candidate/openclaw.json,readonly`,
      '--entrypoint', 'node', image, '/app/openclaw.mjs', 'config', 'validate'], 120000);
  } catch (error) {
    validationError = error;
  }
  const container = inspect(name);
  if (container.exists) {
    if (container.owner !== owner) fail('Disposable native validator identity changed; refusing cleanup');
    host.docker(['rm', '-f', name], 30000);
    if (inspect(name).exists) fail('Disposable native validator cleanup was not verified');
  }
  if (validationError) throw validationError;
  if (digest(fs.readFileSync(edit.staged)) !== edit.candidateHash) fail('Candidate changed during validation');
}

function checkpointBaseline(state) {
  const manifest = host.loadManifest(state.directory);
  const result = spawnSync('tar', ['-xOzf', path.join(state.directory, manifest.openclawConfig),
    '--', './openclaw.json'], { timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0 || !result.stdout?.length) {
    fail('Checkpoint does not contain a readable native openclaw.json');
  }
  return { hash: digest(result.stdout), gatewayImage: manifest.images.gateway };
}

function verifyOriginal(cfg, baseline) {
  if (!baseline) fail('Checkpoint native config baseline is unavailable');
  const target = path.join(cfg.openclawConfigDir, 'openclaw.json');
  sourceStat(target);
  if (digest(fs.readFileSync(target)) !== baseline.hash) {
    fail('Native config does not match the checkpoint baseline');
  }
}

function assertStoppedWindow(cfg) {
  host.assertContainersStopped(cfg);
  host.verifyNoOtherWriters(cfg, [{ Type: 'bind', Source: fs.realpathSync(cfg.openclawConfigDir) }]);
  host.verifyNoHostOpenFiles([cfg.openclawConfigDir]);
}

function verifyStarted(cfg, state, edit, gatewayImage) {
  verifyWriterStates(cfg, state);
  const deadline = Date.now() + 20000;
  if (state.writerStates[cfg.containers.app]) host.waitHealthy(cfg.containers.app, Math.max(0, deadline - Date.now()));
  if (host.docker(['inspect', '--format', '{{.Image}}', cfg.containers.gateway]) !== gatewayImage) {
    fail('Gateway image changed during native config transaction');
  }
  if (state.writerStates[cfg.containers.gateway]) {
    host.waitHealthy(cfg.containers.gateway, Math.max(0, deadline - Date.now()));
    host.docker(['exec', cfg.containers.gateway, 'node', '/app/openclaw.mjs', 'config', 'validate'], 120000);
  }
  if (digest(fs.readFileSync(edit.target)) !== edit.candidateHash) {
    fail('Gateway startup changed the authored native config');
  }
}

function verifyWriterStates(cfg, state) {
  for (const [container, running] of Object.entries(state.writerStates)) {
    if (host.docker(['inspect', '--format', '{{.State.Running}}', container]) !== String(running)) {
      fail(`Original writer state was not restored: ${container}`);
    }
  }
}

function transaction(cfg, values, operations) {
  const ops = operations;
  let state, baseline, edit, baselineAttempted = false, restartAttempted = false;
  let fenceRestoreAttempted = false, recoveryRestartAttempted = false, verified = false;
  try {
    state = ops.checkpoint(values.positional, cfg, { leaveStopped: true, lockHeld: true });
    ops.restoreDryRun({ config: values.config, positional: values.positional }, true);
    baselineAttempted = true;
    baseline = ops.checkpointBaseline(state);
    ops.assertStoppedWindow(cfg);
    ops.verifyOriginal(cfg, baseline);
    edit = ops.prepareEdit(cfg.openclawConfigDir, {
      'frost-mind': values['mind-model'], 'frost-voice': values['voice-model'],
    });
    const image = ops.gatewayImage(cfg);
    if (image !== baseline.gatewayImage) fail('Gateway image differs from the checkpoint');
    if (!state.writerStates[cfg.containers.gateway]) fail('Gateway was not running before checkpoint');
    ops.validateCandidate(cfg, edit, image);
    ops.assertStoppedWindow(cfg);
    ops.publishEdit(edit);
    fenceRestoreAttempted = true;
    ops.restoreDatabaseWriterFence(cfg, state.databaseFence);
    restartAttempted = true;
    ops.restoreWriterStates(cfg, state.writerStates, ops.docker, state.auxiliaryWriterImages);
    ops.verifyStarted(cfg, state, edit, image);
    verified = true;
    ops.cleanupEdit(edit);
    return;
  } catch (error) {
    if (!state) throw error;
    if (verified) throw new Error(`Native slot config was published, but temporary-file cleanup failed: ${error.message}`);
    try {
      if (fenceRestoreAttempted || restartAttempted) {
        ops.updateDatabaseWriterFence(cfg, state.databaseFence, []);
        ops.stopStack(cfg);
      }
      ops.assertStoppedWindow(cfg);
      if (edit) ops.rollbackEdit(edit);
      if (!baseline && !baselineAttempted) baseline = ops.checkpointBaseline(state);
      ops.verifyOriginal(cfg, baseline);
      ops.restoreDatabaseWriterFence(cfg, state.databaseFence);
      recoveryRestartAttempted = true;
      ops.restoreWriterStates(cfg, state.writerStates, ops.docker, state.auxiliaryWriterImages);
      ops.verifyWriterStates(cfg, state);
      if (edit) ops.cleanupEdit(edit);
    } catch (recoveryError) {
      if (recoveryRestartAttempted) {
        try {
          ops.updateDatabaseWriterFence(cfg, state.databaseFence, []);
          ops.stopStack(cfg);
        } catch (stopError) {
          throw new Error(`Native slot transaction failed (${error.message}); recovery and writer shutdown were not verified: ${recoveryError.message}; ${stopError.message}`);
        }
      }
      throw new Error(`Native slot transaction failed (${error.message}); automatic recovery was not verified: ${recoveryError.message}`);
    }
    throw new Error(`Native slot transaction failed; original config and writer states restored: ${error.message}`);
  }
}

function main() {
  process.umask(0o077);
  const { command, values } = host.parseArgs(process.argv.slice(2));
  if (command !== 'apply' || values.yes !== true || !values.positional
      || !values['mind-model'] || !values['voice-model']
      || Object.keys(values).some(key => !['yes', 'positional', 'config', 'mind-model', 'voice-model'].includes(key))
      || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(values.positional)
      || ![values['mind-model'], values['voice-model']].every(model =>
        typeof model === 'string' && model.length <= 256
          && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(model))) {
    fail('Usage: full-checkpoint-native-slots.cjs apply --config REVIEWED.json --mind-model PROVIDER/MODEL --voice-model PROVIDER/MODEL --yes CHECKPOINT');
  }
  if (process.platform !== 'linux') fail('Native slot transaction supports Linux only');
  host.assertNodeVersion();
  const cfg = host.readConfig(values.config);
  const ops = {
    ...host, prepareEdit, publishEdit, rollbackEdit, cleanupEdit, validateCandidate,
    assertStoppedWindow, verifyStarted, checkpointBaseline, verifyOriginal, verifyWriterStates,
    gatewayImage: config => {
      const image = host.docker(['inspect', '--format', '{{.Image}}', config.containers.gateway]);
      if (!/^sha256:[a-f0-9]{64}$/.test(image)) fail('Cannot identify the Gateway image');
      return image;
    },
  };
  host.withHostLock(cfg, () => transaction(cfg, values, ops));
  console.log('Interactive slot configuration published and authored config verified; runtime routing requires separate acceptance');
}

if (require.main === module) {
  try { main(); }
  catch (error) { console.error(`STOPPED: ${error.message}`); process.exitCode = 1; }
}

module.exports = {
  slotCandidate, prepareEdit, publishEdit, rollbackEdit, cleanupEdit,
  validateCandidate, checkpointBaseline, transaction,
};
