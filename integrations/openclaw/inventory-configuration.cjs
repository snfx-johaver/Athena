'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { isDeepStrictEqual } = require('node:util');

const PLUGIN = 'snfx-portainer';
const TOOL = 'portainer_inventory__read';
const PATHS = Object.freeze(['plugins.allow', 'plugins.load.paths', 'plugins.entries.snfx-portainer', 'tools.alsoAllow']);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const fail = message => { throw new Error('Inventory configuration: ' + message); };

function comparable(config) {
  const value = structuredClone(config);
  if (object(value.meta)) {
    delete value.meta.lastTouchedAt;
    delete value.meta.lastTouchedVersion;
    if (!Object.keys(value.meta).length) delete value.meta;
  }
  return value;
}

function enabledConfiguration(before) {
  const after = structuredClone(before);
  if (Object.hasOwn(before.tools || {}, 'allow')) fail('explicit allow scope requires a separate authority decision');
  if (before?.plugins?.enabled === false || before?.plugins?.entries?.['snfx-unifi']?.enabled !== true
      || !object(before.plugins.entries) || Object.hasOwn(before.plugins.entries, PLUGIN)) {
    fail('enabled existing UniFi and an absent Portainer entry are required');
  }
  const paths = before.plugins.load?.paths;
  if (!Array.isArray(paths) || paths.some(value => typeof value !== 'string')) fail('explicit native plugin paths required');
  const unifiPaths = paths.filter(value => value.endsWith('/extensions/snfx-unifi'));
  if (unifiPaths.length !== 1 || !path.posix.isAbsolute(unifiPaths[0])
      || path.posix.normalize(unifiPaths[0]) !== unifiPaths[0]) fail('one canonical existing UniFi installation required');
  const sibling = path.posix.join(path.posix.dirname(unifiPaths[0]), PLUGIN);
  for (const [values, addition] of [[before.plugins.allow, PLUGIN], [paths, sibling], [before.tools?.alsoAllow, TOOL]]) {
    if (!Array.isArray(values) || values.some(value => typeof value !== 'string')
        || new Set(values).size !== values.length || values.includes(addition)) fail('unambiguous existing arrays required');
  }
  if (before.tools?.deny?.some(value => value === TOOL || value === PLUGIN || value === '*')) {
    fail('existing deny requires a separate authority decision');
  }
  after.plugins.allow.push(PLUGIN);
  after.plugins.load.paths.push(sibling);
  after.plugins.entries[PLUGIN] = { enabled: true };
  after.tools.alsoAllow.push(TOOL);
  return after;
}

function assertExactDelta(before, after) {
  if (!isDeepStrictEqual(comparable(after), comparable(enabledConfiguration(before)))) {
    fail('unrelated or unexpected configuration change');
  }
}

function batchOperations(before, reverse = false) {
  const after = enabledConfiguration(before);
  const desired = reverse ? before : after;
  // Replacement of the entries map on reverse removes only the entry this
  // transaction added; the full semantic and raw-hash guards remain mandatory.
  return [
    { path: 'plugins.allow', value: desired.plugins.allow },
    { path: 'plugins.load.paths', value: desired.plugins.load.paths },
    { path: reverse ? 'plugins.entries' : 'plugins.entries.snfx-portainer',
      value: reverse ? desired.plugins.entries : { enabled: true } },
    { path: 'tools.alsoAllow', value: desired.tools.alsoAllow },
  ];
}

function assertStoppedProof(proof) {
  if (!object(proof) || proof.ownerKind !== 'native-inventory' || proof.ownerCurrent !== true
      || !/^[a-f0-9]{64}$/.test(proof.containerId) || !/^sha256:[a-f0-9]{64}$/.test(proof.image)
      || proof.running !== false || proof.restarting !== false || proof.pid !== 0
      || proof.otherConfigWriters !== 0 || proof.backupVerified !== true || proof.restoreVerified !== true) {
    fail('current reviewed owner, stopped Gateway, exclusive writer and verified restore are required');
  }
}

// This is an internal stopped-owner primitive, not a Gateway method or a CLI
// accepting arbitrary config. The host owner supplies a fresh inspected proof
// before each phase and retains its lock through recreate/readback or recovery.
function runStoppedInventoryBatch({ configPath, baselineBytes, expectedHash, reverse = false,
  assertStoppedOwner, runNative = args => spawnSync(process.execPath,
    ['openclaw.mjs', 'config', 'set', ...args], { encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024 }) }) {
  if (typeof assertStoppedOwner !== 'function' || !Buffer.isBuffer(baselineBytes)
      || !path.isAbsolute(configPath) || !/^[a-f0-9]{64}$/.test(expectedHash)) fail('invalid bounded transaction');
  const baseline = JSON.parse(baselineBytes);
  const target = enabledConfiguration(baseline);
  const expectedSemantic = reverse ? target : baseline;
  const desired = reverse ? baseline : target;
  function current() {
    assertStoppedProof(assertStoppedOwner());
    const stat = fs.lstatSync(configPath);
    if (!stat.isFile() || stat.isSymbolicLink() || fs.realpathSync(configPath) !== configPath
        || stat.nlink !== 1 || process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
      fail('private canonical source config required');
    }
    const raw = fs.readFileSync(configPath);
    if (hash(raw) !== expectedHash) fail('source revision changed');
    if (!isDeepStrictEqual(comparable(JSON.parse(raw)), comparable(expectedSemantic))) fail('unrelated source change');
    return raw;
  }
  current();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-inventory-batch-'));
  fs.chmodSync(directory, 0o700);
  const file = path.join(directory, 'batch.private.json');
  fs.writeFileSync(file, JSON.stringify(batchOperations(baseline, reverse)), { flag: 'wx', mode: 0o600 });
  const args = ['--batch-file', file, ...(reverse ? ['--replace'] : [])];
  try {
    const dry = runNative([...args, '--dry-run']);
    if (dry.status !== 0 || dry.signal) fail('native dry-run failed; no config write requested');
    current();
    // Native does not allow conditional flags with a batch or dry run. Use a
    // conditional no-op on the nonsecret allow array, recheck the complete raw
    // hash, then let the native batch writer enforce its whole-source CAS.
    const expectedAllow = JSON.stringify(expectedSemantic.plugins.allow);
    const guard = runNative(['plugins.allow', expectedAllow, '--strict-json', '--expect-current-json', expectedAllow]);
    if (guard.status !== 0 || guard.signal) fail('native expected-current guard failed; no batch write requested');
    current();
    const result = runNative(args);
    if (result.status !== 0 || result.signal) fail('native publication not confirmed; retain owner and reconcile');
    assertStoppedProof(assertStoppedOwner());
    const raw = fs.readFileSync(configPath);
    if (!isDeepStrictEqual(comparable(JSON.parse(raw)), comparable(desired))) {
      fail('native readback changed unrelated config; retain owner and reconcile');
    }
    return { beforeHash: expectedHash, hash: hash(raw), baselineHash: hash(baselineBytes),
      verified: true, changedPaths: [...PATHS], operation: reverse ? 'conditional-reverse' : 'enable-read-inventory',
      appliedToRunningGateway: false, restartRequired: true };
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmdirSync(directory);
  }
}

module.exports = { PATHS, enabledConfiguration, assertExactDelta, comparable, batchOperations,
  assertStoppedProof, runStoppedInventoryBatch };
