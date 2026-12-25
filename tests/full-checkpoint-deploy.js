'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { metadata: publisherConfigMetadata, replacePublisherConfig, restorePublisherConfigFromVerifiedFile } =
  require('../scripts/full-checkpoint-publisher-config.cjs');
const {
  REQUIRED_DESTINATIONS, parseArgs, readConfig, sha256File, loadManifest,
  verifySignedRelease, dockerSaveImageId, assertDockerSaveImageIdentity, checkTarEntries, mountsConflict,
  persistActiveImageSelection, archiveDeploymentFiles, restoreDryRun, extractTarSafely,
  assertCheckpointWriterInventory, restoreDatabaseArguments, waitForRestoreDatabase,
  validateTarEntryPaths, captureWriterStates, captureAuxiliaryWriterImages,
  restoreAuxiliaryWriterStates, persistWriterStatesRecovery,
  restoreWriterStates, writerFenceContent,
  assertCheckpointDatabaseIdentity, assertNodeVersion, isPrivateConfigMode,
  assertNoActiveDatabaseTransactions, waitForDatabaseDrain, installDatabaseWriterFence,
  captureDatabaseWriterFence, applyDatabaseWriterFence,
  updateDatabaseWriterFence, restoreDatabaseWriterFence,
  parseLsofPids, lsofArguments, archiveMount, archiveOpenclawConfig, verifyNamedVolumeArchive,
  stopContainerGracefully, cidrContainsAddress, buildDatabaseEnvironmentFile,
  databaseNamespaceRunArguments, runDatabaseNamespace,
  startDeployWriters,
  verifyBoardPublisherReloadReceipt, boardPublisherFullManifest,
  boardPublisherInspectPath, verifyBoardPublisherInstalledFiles, verifyBoardPublisherCliHelp,
  planBoardPublisherConfig, prepareBoardPublisherStage, verifyBoardPublisherPackagingMounts,
  boardPublisherConfigLocation, assertPublisherMountPaths, assertPublisherSymlinkWithinSource,
  stageBoardPublisherSource, validatePublisherJournal,
  boardPublisherAlignmentSummary, waitForGatewayPublisherReady, alignPublisher, publisherAlignmentTransaction,
  publisherInspectionDetails,
} = require('../scripts/full-checkpoint-deploy.cjs');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-checkpoint-test-'));

assert.throws(() => prepareBoardPublisherStage(temp, 'unsigned-image'), /signed app image identity/);
assert.equal(boardPublisherAlignmentSummary(4, 7),
  'Board Publisher release aligned: 4 signed-image-derived source files and 7 total staged entries '
  + '(including lockfile-installed dependencies) match');
verifyBoardPublisherPackagingMounts([{ Destination: '/tmp' }]);
assert.throws(() => verifyBoardPublisherPackagingMounts([{ Destination: '/app/integrations' }]), /shadowing/);
assert.throws(() => verifyBoardPublisherPackagingMounts([{ Destination: '/' }]), /shadowing/);
verifyBoardPublisherCliHelp('reload', 'OpenClaw 2027.1.1\nUsage: openclaw plugins reload [options] <ids...>\n  --json');
verifyBoardPublisherCliHelp('inspect', 'Usage: openclaw plugins inspect|info [options] [id]\n  --json\n  --runtime');
assert.throws(() => verifyBoardPublisherCliHelp('reload',
  'Usage: openclaw plugins reload [options] <ids...>\n  --json-output'), /missing required reload capabilities/);

const expectedPublisherEntry = '/home/node/.openclaw/athena-release/publisher-next/index.mjs';
const publisherReceipt = {
  ok: true, restartRequired: false,
  runtime: {
    generation: 42, pluginIds: ['snfx-board-publisher'],
    selectedEntries: { 'snfx-board-publisher': expectedPublisherEntry },
    sourceDigests: { 'snfx-board-publisher': 'a'.repeat(64) },
  },
};
assert.deepEqual(verifyBoardPublisherReloadReceipt(JSON.stringify(publisherReceipt), expectedPublisherEntry),
  publisherReceipt);
assert.throws(() => verifyBoardPublisherReloadReceipt('{}', expectedPublisherEntry), /error or partial/);
assert.throws(() => verifyBoardPublisherReloadReceipt('null'), /stock runtime object/);
assert.throws(() => verifyBoardPublisherReloadReceipt('{"ok":false,"runtime":{"generation":42}}'), /error or partial/);
assert.throws(() => verifyBoardPublisherReloadReceipt(
  '{"ok":true,"restartRequired":true,"runtime":{"generation":42}}'), /coordinated Gateway restart/);
assert.throws(() => verifyBoardPublisherReloadReceipt(JSON.stringify(publisherReceipt),
  '/home/node/.openclaw/athena-release/publisher/index.mjs'), /expected source/);
const noDigestReceipt = structuredClone(publisherReceipt);
delete noDigestReceipt.runtime.sourceDigests;
assert.deepEqual(verifyBoardPublisherReloadReceipt(JSON.stringify(noDigestReceipt), expectedPublisherEntry),
  noDigestReceipt);

const originalPublisherConfig = {
  agents: { defaults: { model: 'test' } },
  plugins: { load: { paths: ['/other', '/old/publisher', '/another'] } },
};
const nextPublisherConfig = planBoardPublisherConfig(originalPublisherConfig, '/old/publisher', '/new/publisher');
assert.deepEqual(nextPublisherConfig, {
  agents: { defaults: { model: 'test' } },
  plugins: { load: { paths: ['/other', '/new/publisher', '/another'] } },
});
assert.equal(originalPublisherConfig.plugins.load.paths[1], '/old/publisher');
assert.deepEqual(planBoardPublisherConfig(nextPublisherConfig, '/new/publisher', '/old/publisher'),
  originalPublisherConfig);
assert.throws(() => planBoardPublisherConfig(originalPublisherConfig, '/missing', '/new/publisher'), /ambiguous/);
assert.throws(() => planBoardPublisherConfig({
  plugins: { load: { paths: ['/old/publisher', '/old/publisher'] } },
}, '/old/publisher', '/new/publisher'), /ambiguous/);
assert.throws(() => planBoardPublisherConfig({
  plugins: { load: { paths: ['/old/publisher', '/new/../new/publisher'] } },
}, '/old/publisher', '/new/publisher'), /ambiguous/);
assert.throws(() => planBoardPublisherConfig(originalPublisherConfig, '/old/publisher', '/new/../new/publisher'),
  /distinct absolute paths/);
const gatewayConfigMount = { Type: 'bind', RW: true, Source: 'config-root', Destination: '/home/node/.openclaw' };
const configPath = '/home/node/.openclaw/openclaw.json';
const nestedWorkspace = { Type: 'bind', RW: true, Source: 'other', Destination: '/home/node/.openclaw/workspace' };
const safeLocation = boardPublisherConfigLocation('config-root', [gatewayConfigMount, nestedWorkspace], configPath);
assert.deepEqual(safeLocation, { mountPath: '/home/node/.openclaw', relative: 'openclaw.json',
  otherMounts: ['/home/node/.openclaw/workspace'] });
const oldSource = '/home/node/.openclaw/plugins/publisher';
const newSource = '/home/node/.openclaw/.athena-publisher-test/publisher';
assert.doesNotThrow(() => assertPublisherMountPaths(safeLocation, [oldSource, newSource]));
for (const target of [configPath, oldSource, newSource]) {
  for (const destination of [target, path.posix.dirname(target), `${target}/child`]) {
    const mount = { Type: 'bind', RW: true, Source: 'other', Destination: destination };
    if (target === configPath) {
      assert.throws(() => boardPublisherConfigLocation('config-root', [gatewayConfigMount, mount], configPath),
        /shadowed/);
    } else {
      const location = boardPublisherConfigLocation('config-root', [gatewayConfigMount, mount], configPath);
      assert.throws(() => assertPublisherMountPaths(location, [target]), /shadowed/);
    }
  }
}
assert.throws(() => boardPublisherConfigLocation('config-root', [gatewayConfigMount],
  '/other/openclaw.json'), /not inside/);
const gatewayImage = `sha256:${'a'.repeat(64)}`;
const publisherJournal = {
  schemaVersion: 1, relative: 'openclaw.json', previousPath: '/home/node/.openclaw/old/publisher',
  nextPath: '/home/node/.openclaw/new/publisher', originalHash: 'b'.repeat(64),
  candidateHash: 'c'.repeat(64), gatewayImage, appImage: `sha256:${'d'.repeat(64)}`, status: 'prepared',
};
const publisherLocation = safeLocation;
validatePublisherJournal(publisherJournal, publisherLocation, gatewayImage);
assert.throws(() => validatePublisherJournal({ ...publisherJournal, relative: '../outside' },
  publisherLocation, gatewayImage), /does not match/);
assert.throws(() => validatePublisherJournal({ ...publisherJournal, gatewayImage: `sha256:${'e'.repeat(64)}` },
  publisherLocation, gatewayImage), /does not match/);
for (const shadowed of [publisherJournal.previousPath, publisherJournal.nextPath]) {
  assert.throws(() => validatePublisherJournal(publisherJournal,
    { ...publisherLocation, otherMounts: [`${shadowed}/nested`] }, gatewayImage), /shadowed/);
}

if (process.platform === 'linux'
    && ['cp', 'getfacl', 'setfacl', 'getfattr', 'setfattr'].every(command =>
      spawnSync('which', [command], { stdio: 'ignore' }).status === 0)) {
  const root = fs.mkdtempSync(path.join(temp, 'publisher-config-'));
  const config = path.join(root, 'openclaw.json');
  const original = Buffer.from('{"before":true}\n');
  const candidate = Buffer.from('{"after":true}\n');
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  fs.writeFileSync(config, original, { mode: 0o600 });
  execFileSync('setfacl', ['-m', 'u:12345:r--', config]);
  execFileSync('setfattr', ['-n', 'user.publisher_fixture', '-v', 'fixture', config]);
  const originalMetadata = publisherConfigMetadata(config);
  replacePublisherConfig(config, digest(original), candidate,
    file => assert.deepEqual(fs.readFileSync(file), candidate), () => {});
  assert.deepEqual(fs.readFileSync(config), candidate);
  assert.deepEqual(publisherConfigMetadata(config), originalMetadata);
  assert.throws(() => replacePublisherConfig(config, digest(original), original, () => {}, () => {}),
    /changed before preparing/);
  assert.throws(() => replacePublisherConfig(config, digest(candidate), original, file => {
    fs.writeFileSync(file, 'tampered');
  }, () => {}), /changed during validation/);
  assert.throws(() => replacePublisherConfig(config, digest(candidate), original, () => {}, () => {
    throw new Error('writer detected');
  }), /writer detected/);
  assert.deepEqual(fs.readFileSync(config), candidate);
  replacePublisherConfig(config, digest(candidate), original, () => {}, () => {});
  assert.deepEqual(fs.readFileSync(config), original);
  assert.deepEqual(publisherConfigMetadata(config), originalMetadata);
  assert.deepEqual(fs.readdirSync(root), ['openclaw.json']);
  const archive = path.join(temp, 'publisher-checkpoint.tar.gz');
  const recovered = path.join(temp, 'publisher-recovered');
  fs.mkdirSync(recovered);
  execFileSync('tar', ['-czf', archive, '--hard-dereference', '--numeric-owner', '--xattrs', '--acls',
    '-C', root, '.']);
  const child = `
    const fs = require('node:fs');
    const rename = fs.renameSync;
    fs.renameSync = (...args) => { rename(...args); process.kill(process.pid, 'SIGKILL'); };
    const { replacePublisherConfig } = require(process.argv[1]);
    replacePublisherConfig(process.argv[2], process.argv[3], Buffer.from(process.argv[4], 'base64'), () => {}, () => {});
  `;
  const interrupted = spawnSync(process.execPath, ['-e', child,
    path.join(__dirname, '..', 'scripts', 'full-checkpoint-publisher-config.cjs'),
    config, digest(original), candidate.toString('base64')]);
  assert.equal(interrupted.signal, 'SIGKILL');
  assert.deepEqual(fs.readFileSync(config), candidate);
  extractTarSafely(archive, recovered, { preserveMetadata: true });
  const checkpointConfig = path.join(recovered, 'openclaw.json');
  assert.deepEqual(fs.readFileSync(checkpointConfig), original);
  assert.deepEqual(publisherConfigMetadata(checkpointConfig), originalMetadata);
  assert.throws(() => restorePublisherConfigFromVerifiedFile(config, digest(candidate), checkpointConfig,
    digest(candidate), () => {}, () => {}), /checkpoint config content or metadata/);
  restorePublisherConfigFromVerifiedFile(config, digest(candidate), checkpointConfig,
    digest(original), () => {}, () => {});
  assert.deepEqual(fs.readFileSync(config), original);
  assert.deepEqual(publisherConfigMetadata(config), originalMetadata);
  const packageDir = path.join(temp, 'publisher-package');
  fs.mkdirSync(packageDir);
  fs.writeFileSync(path.join(packageDir, 'index.mjs'), 'export default {};');
  fs.symlinkSync('index.mjs', path.join(packageDir, 'entry.mjs'));
  assertPublisherSymlinkWithinSource(path.join(packageDir, 'entry.mjs'), fs.realpathSync(packageDir));
  const prepared = { stage: packageDir, releaseManifest: boardPublisherFullManifest(packageDir) };
  const location = { file: config, configDir: root, mountPath: '/fixture/.openclaw', otherMounts: [] };
  assert.throws(() => stageBoardPublisherSource(prepared,
    { ...location, otherMounts: ['/fixture/.openclaw'] }), /shadowed/);
  const staged = stageBoardPublisherSource(prepared, location);
  verifyBoardPublisherInstalledFiles(prepared.releaseManifest.files, boardPublisherFullManifest(staged.stage).files);
  assert.ok(staged.containerPath.endsWith('/publisher'));
  const outside = path.join(temp, 'outside-publisher');
  fs.writeFileSync(outside, 'outside');
  fs.symlinkSync(outside, path.join(packageDir, 'escape.mjs'));
  assert.throws(() => assertPublisherSymlinkWithinSource(path.join(packageDir, 'escape.mjs'),
    fs.realpathSync(packageDir)), /outside the release source/);
  assert.throws(() => stageBoardPublisherSource({
    stage: packageDir, releaseManifest: boardPublisherFullManifest(packageDir),
  }, location), /outside the release source/);
} else {
  console.log('Publisher Linux metadata controls: skipped (required host tools unavailable)');
}

if (process.platform !== 'win32') {
  const root = fs.mkdtempSync(path.join(temp, 'publisher-permissions-'));
  const config = path.join(root, 'openclaw.json');
  const packageDir = path.join(root, 'package');
  fs.writeFileSync(config, '{}');
  fs.mkdirSync(packageDir);
  fs.mkdirSync(path.join(packageDir, 'nested'));
  fs.chmodSync(packageDir, 0o777);
  fs.chmodSync(path.join(packageDir, 'nested'), 0o777);
  fs.writeFileSync(path.join(packageDir, 'nested', 'fixture'), 'fixture');
  const prepared = { stage: packageDir, releaseManifest: boardPublisherFullManifest(packageDir) };
  const location = { file: config, configDir: root, mountPath: '/fixture/.openclaw', otherMounts: [] };
  const staged = stageBoardPublisherSource(prepared, location);
  assert.equal(fs.statSync(staged.stage).mode & 0o002, 0);
  assert.equal(fs.statSync(path.join(staged.stage, 'nested')).mode & 0o002, 0);
  verifyBoardPublisherInstalledFiles(prepared.releaseManifest.files, boardPublisherFullManifest(staged.stage).files);
}

const boardPublisherManifestStage = fs.mkdtempSync(path.join(temp, 'board-publisher-stage-'));
fs.writeFileSync(path.join(boardPublisherManifestStage, 'index.mjs'), 'source');
const boardPublisherManifest = boardPublisherFullManifest(boardPublisherManifestStage);
const staleManifest = boardPublisherManifest.files.map(file => ({ ...file }));
staleManifest[0].sha256 = 'b'.repeat(64);
assert.throws(() => verifyBoardPublisherInstalledFiles(boardPublisherManifest.files, staleManifest),
  /differ from the prepared Publisher stage/);
const extraManifest = [...boardPublisherManifest.files,
  { path: 'unexpected.mjs', kind: 'file', bytes: 1, sha256: 'c'.repeat(64) }];
assert.throws(() => verifyBoardPublisherInstalledFiles(boardPublisherManifest.files, extraManifest),
  /differ from the prepared Publisher stage/);
const missingManifest = boardPublisherManifest.files.slice(1);
assert.throws(() => verifyBoardPublisherInstalledFiles(boardPublisherManifest.files, missingManifest),
  /differ from the prepared Publisher stage/);
assert.equal(boardPublisherInspectPath(
  '{"plugin":{"id":"snfx-board-publisher","status":"loaded","enabled":true,"activated":true,"imported":true,"source":"/home/node/.openclaw/athena-release/publisher/index.mjs","rootDir":"/home/node/.openclaw/athena-release/publisher","dependencyStatus":{"requiredInstalled":true,"missing":[]}},"gatewayRuntime":{"state":"active"}}'),
  '/home/node/.openclaw/athena-release/publisher');
assert.throws(() => boardPublisherInspectPath(
  '{"plugin":{"id":"snfx-board-publisher","status":"loaded","enabled":true,"activated":false,"imported":true,"source":"/home/node/.openclaw/athena-release/publisher/index.mjs","rootDir":"/home/node/.openclaw/athena-release/publisher","dependencyStatus":{"requiredInstalled":true,"missing":[]}},"gatewayRuntime":{"state":"active"}}'),
  /positively loaded and active/);
assert.throws(() => boardPublisherInspectPath(
  '{"plugin":{"id":"snfx-board-publisher","status":"loaded","enabled":true,"activated":true,"imported":true,"source":"/home/node/.openclaw/athena-release/publisher/index.mjs","rootDir":"/home/node/.openclaw/athena-release/publisher","dependencyStatus":{"requiredInstalled":true,"missing":[]}},"gatewayRuntime":{"state":"inactive"}}'),
  /active Gateway runtime/);
const selectedRoot = '/home/node/.openclaw/athena-release/publisher';
const selectedEntry = `${selectedRoot}/index.mjs`;
const selectedConfig = { plugins: { load: { paths: [selectedRoot] } } };
const suppressedDiagnostic = {
  level: 'info', code: 'explicit-config-plugin-selection', pluginId: 'snfx-board-publisher',
  source: '/home/node/.openclaw/extensions/snfx-board-publisher/index.mjs',
  message: 'duplicate plugin id resolved by explicit config-selected plugin; '
    + `global plugin will be overridden by config plugin (${selectedEntry})`,
};
const selectionReceipt = {
  plugin: { id: 'snfx-board-publisher', status: 'loaded', enabled: true, activated: true,
    imported: true, source: selectedEntry, rootDir: selectedRoot,
    dependencyStatus: { requiredInstalled: true, missing: [] } },
  gatewayRuntime: { state: 'active' }, diagnostics: [suppressedDiagnostic],
};
const inspectSelection = (receipt, config = selectedConfig) => boardPublisherInspectPath(JSON.stringify(receipt), config);
assert.equal(inspectSelection(selectionReceipt), selectedRoot);
for (const diagnostic of [
  { ...suppressedDiagnostic, level: 'error' },
  { ...suppressedDiagnostic, level: 'warn' },
  { ...suppressedDiagnostic, code: 'unexpected' },
  { ...suppressedDiagnostic, pluginId: 'other' },
  { ...suppressedDiagnostic, source: selectedEntry },
  { ...suppressedDiagnostic, source: 'relative/index.mjs' },
  { ...suppressedDiagnostic, message: 'unexpected diagnostic' },
  { ...suppressedDiagnostic, message: suppressedDiagnostic.message.replace(selectedEntry, '/other/index.mjs') },
]) {
  assert.throws(() => inspectSelection({ ...selectionReceipt, diagnostics: [diagnostic] }), /unresolved/);
}
assert.throws(() => inspectSelection({ ...selectionReceipt, diagnostics: [suppressedDiagnostic, suppressedDiagnostic] }),
  /unresolved/);
assert.throws(() => inspectSelection({ ...selectionReceipt, diagnostics: {} }), /unresolved/);
for (const paths of [[], [selectedRoot, selectedRoot], [`${selectedRoot}/..`, selectedRoot],
  [selectedRoot, '/home/node/.openclaw/extensions'], [selectedRoot, '/'],
  [selectedRoot, '/home/node/.openclaw'], [selectedRoot, `${selectedRoot}/child`],
  [selectedRoot, 'relative']]) {
  assert.throws(() => inspectSelection(selectionReceipt, { plugins: { load: { paths } } }), /unresolved/);
}
assert.throws(() => inspectSelection({ ...selectionReceipt,
  plugin: { ...selectionReceipt.plugin, source: `${selectedRoot}/other.mjs` } }), /unresolved/);

function gatewayReadinessControl({ health = ['healthy'], receipts = [selectionReceipt], timeoutMs = 3000 } = {}) {
  let time = 0, healthIndex = 0, receiptIndex = 0;
  const calls = [], inspections = [];
  const cfg = { containers: { gateway: 'gateway' } };
  const options = {
    timeoutMs,
    now: () => time,
    sleep: ms => { time += ms; },
    onInspection: receipt => { if (receipt !== undefined) inspections.push(receipt); },
    dockerCommand: (args, timeout) => {
      assert(timeout > 0 && timeout <= timeoutMs - time);
      if (args[0] === 'inspect') {
        calls.push('health');
        const status = health[Math.min(healthIndex++, health.length - 1)];
        return JSON.stringify(status === null ? { Running: true } :
          { Running: status !== 'stopped', Health: { Status: status } });
      }
      assert.deepEqual(args, ['exec', 'gateway', 'openclaw', 'plugins', 'inspect',
        'snfx-board-publisher', '--runtime', '--json']);
      calls.push('publisher');
      const receipt = receipts[Math.min(receiptIndex++, receipts.length - 1)];
      if (receipt instanceof Error) throw receipt;
      return typeof receipt === 'string' ? receipt : JSON.stringify(receipt);
    },
  };
  return { calls, inspections, run: () => waitForGatewayPublisherReady(cfg, selectedRoot, () => selectedConfig, options) };
}
const inactiveSelection = { ...selectionReceipt, gatewayRuntime: { state: 'inactive' },
  plugin: { ...selectionReceipt.plugin, activated: false } };
{
  const test = gatewayReadinessControl({ health: ['unhealthy', 'starting', 'healthy'],
    receipts: [inactiveSelection, selectionReceipt], timeoutMs: 5000 });
  assert.doesNotThrow(test.run);
  assert.deepEqual(test.calls, ['health', 'health', 'health', 'publisher', 'health', 'publisher']);
}
{
  const test = gatewayReadinessControl({ health: ['unhealthy'] });
  assert.throws(test.run, /readiness timed out/);
  assert.deepEqual(test.calls, ['health', 'health', 'health']);
}
{
  const test = gatewayReadinessControl({ receipts: [inactiveSelection] });
  assert.throws(test.run, /readiness timed out/);
  assert.deepEqual(test.calls, ['health', 'publisher', 'health', 'publisher', 'health', 'publisher']);
}
assert.doesNotThrow(gatewayReadinessControl({ health: [null] }).run);
assert.throws(gatewayReadinessControl({ health: ['stopped'] }).run, /Gateway stopped/);
assert.throws(gatewayReadinessControl({ health: ['unexpected'] }).run, /unexpected status/);
assert.throws(gatewayReadinessControl({ receipts: ['not json'] }).run, /did not return JSON/);
assert.throws(gatewayReadinessControl({ receipts: [new Error('CLI failure')] }).run, /CLI failure/);
for (const gatewayRuntime of [{ state: 'unknown' }, {}, undefined]) {
  const test = gatewayReadinessControl({ receipts: [
    { ...inactiveSelection, gatewayRuntime }, selectionReceipt,
  ] });
  assert.doesNotThrow(test.run);
  assert.deepEqual(test.calls, ['health', 'publisher', 'health', 'publisher']);
  assert.deepEqual(test.inspections[0].gatewayRuntime, gatewayRuntime);
  assert.equal(test.inspections[1].gatewayRuntime.state, 'active');
}
assert.throws(gatewayReadinessControl({ receipts: [
  { ...inactiveSelection, gatewayRuntime: { state: 'unknown' } },
] }).run, /readiness timed out/);
assert.throws(gatewayReadinessControl({ receipts: [{
  ...selectionReceipt, diagnostics: [{ ...suppressedDiagnostic, level: 'error' }],
}] }).run, /unresolved/);
assert.throws(gatewayReadinessControl({ receipts: [{
  ...selectionReceipt, diagnostics: [{ ...suppressedDiagnostic, message: 'unexpected diagnostic' }],
}] }).run, /unresolved/);
assert.throws(gatewayReadinessControl({ receipts: [{
  ...selectionReceipt, plugin: { ...selectionReceipt.plugin,
    dependencyStatus: { requiredInstalled: false, missing: ['dependency'] } },
}] }).run, /required dependencies/);
assert.throws(gatewayReadinessControl({ receipts: [{
  ...selectionReceipt, plugin: { ...selectionReceipt.plugin, activated: false },
}] }).run, /positively loaded and active/);
assert.throws(gatewayReadinessControl({ receipts: [{
  ...selectionReceipt, plugin: { ...selectionReceipt.plugin,
    rootDir: '/different/publisher', source: '/different/publisher/index.mjs' },
  diagnostics: [],
}] }).run, /did not select the staged Publisher source/);
{
  let time = 0;
  assert.throws(() => waitForGatewayPublisherReady({ containers: { gateway: 'gateway' } },
    selectedRoot, () => selectedConfig, {
      timeoutMs: 1000, now: () => time, sleep: ms => { time += ms; },
      dockerCommand: args => {
        if (args[0] === 'inspect') return '{"Running":true,"Health":{"Status":"healthy"}}';
        time = 1001;
        return JSON.stringify(selectionReceipt);
      },
    }), /readiness timed out/, 'an active receipt returned after the deadline is not accepted');
}

assert.equal(publisherInspectionDetails(selectionReceipt),
  'gatewayRuntime={"state":"active"} plugin.status="loaded" plugin.activated=true');
assert.equal(publisherInspectionDetails(undefined),
  'gatewayRuntime=<unavailable> plugin.status=<unavailable> plugin.activated=<unavailable>');
assert.match(publisherInspectionDetails({ plugin: { status: 'loaded', activated: false } }),
  /^gatewayRuntime=<missing> plugin\.status="loaded" plugin\.activated=false$/);
assert.match(publisherInspectionDetails({ gatewayRuntime: null }), /^gatewayRuntime=null /);
assert.doesNotMatch(publisherInspectionDetails({ gatewayRuntime: { state: 'active', token: 'secret' } }), /secret/);
assert.throws(() => alignPublisher({}), /gatewayRuntime=<unavailable> plugin\.status=<unavailable> plugin\.activated=<unavailable>/);

function alignmentControl(...failAt) {
  const calls = [];
  const checkpointState = { directory: '/checkpoint', databaseFence: 'fence',
    writerStates: { app: true }, auxiliaryWriterImages: {} };
  const state = {};
  const operation = name => (...args) => {
    calls.push(name);
    if (failAt.includes(name)) throw new Error(`${name} failed`);
    if (name === 'checkpoint') return checkpointState;
    if (name === 'prepare') return state;
    return undefined;
  };
  const overrides = Object.fromEntries(['checkpoint', 'prepare', 'apply', 'startGateway', 'align',
    'stopGateway', 'restorePublisher', 'restoreFence', 'restoreWriters'].map(name => [name, operation(name)]));
  const run = () => publisherAlignmentTransaction({ containers: { gateway: 'gateway' } },
    { app: { imageId: `sha256:${'a'.repeat(64)}` } }, 'checkpoint', {}, '/old/publisher', () => {}, overrides);
  return { calls, run };
}
{
  const test = alignmentControl();
  assert.doesNotThrow(test.run);
  assert.deepEqual(test.calls, ['checkpoint', 'prepare', 'apply', 'startGateway', 'align',
    'restoreFence', 'restoreWriters']);
}
for (const failed of ['apply', 'startGateway', 'align']) {
  const test = alignmentControl(failed);
  assert.throws(test.run, new RegExp(`${failed} failed`));
  assert.deepEqual(test.calls.slice(-4), ['stopGateway', 'restorePublisher', 'restoreFence', 'restoreWriters']);
}
{
  const test = alignmentControl('prepare');
  assert.throws(test.run, /prepare failed/);
  assert.deepEqual(test.calls, ['checkpoint', 'prepare', 'restoreFence', 'restoreWriters']);
}
{
  const test = alignmentControl('restoreFence');
  assert.throws(test.run, /Database fence recovery failed: restoreFence failed/);
  assert.equal(test.calls.includes('restoreWriters'), false);
}
{
  const test = alignmentControl('align', 'restorePublisher');
  assert.throws(test.run, /align failed; Publisher recovery failed: restorePublisher failed/);
  assert.deepEqual(test.calls.slice(-2), ['restoreFence', 'restoreWriters']);
}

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
  const recoveryDir = path.join(root, 'recovery');
  const openclawConfigDir = path.join(root, 'openclaw');
  fs.mkdirSync(deployDir);
  fs.mkdirSync(recoveryDir);
  fs.mkdirSync(openclawConfigDir);
  const composeFile = path.join(deployDir, 'compose.yml');
  const activeImageFile = path.join(deployDir, 'active-images.yml');
  const cronDb = path.join(root, 'cron.sqlite');
  fs.writeFileSync(composeFile, 'services: {}\\n');
  fs.writeFileSync(activeImageFile, JSON.stringify({
    services: { app: { image: 'example.test/athena/app:v5.122.0' } },
  }));
  fs.writeFileSync(cronDb, 'disposable cron placeholder');
  const keyPair = crypto.generateKeyPairSync('ed25519');
  const publicKeyFile = path.join(root, 'release-public.pem');
  fs.writeFileSync(publicKeyFile, keyPair.publicKey.export({ type: 'spki', format: 'pem' }));
  const config = {
    schemaVersion: 2,
    deployDir,
    composeFiles: [composeFile],
    activeImageFile,
    runtimeMetadataFiles: [],
    extraHostFiles: [],
    recoveryLock: path.join(recoveryDir, 'host.lock'),
    checkpointDir: path.join(root, 'checkpoints'),
    openclawConfigDir,
    cronDb,
    projectName: 'athena-test',
    containers: {
      app: 'app-test', operator: 'operator-test', kometa: 'kometa-test',
      gateway: 'gateway-test', database: 'db-test',
    },
    services: { app: 'app', migration: 'app', operator: 'operator' },
    database: {
      name: 'athena',
      user: 'athena',
      owner: 'postgres',
      adminUser: 'postgres',
      dataDir: '/var/lib/postgresql/data',
      restoreTmpfsSize: '512m',
      restoreMemoryLimit: '1g',
      restoreRoles: ['athena', 'postgres'],
      writerContainers: ['app-test'],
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
    'app-image.tar', 'operator-image.tar', 'kometa-image.tar', 'gateway-image.tar', 'database-image.tar',
    'database-hba.original', 'database-hba-recovery.json', 'writer-states.original.json', 'database.dump',
    'openclaw-config.tar.gz', 'cron-sqlite.tar.gz', 'deployment-files.tar.gz',
    ...REQUIRED_DESTINATIONS.map(destination => destination.slice(1).replaceAll('/', '__') + '.tar.gz'),
  ];
  const sha256 = {};
  for (const file of files) {
    fs.writeFileSync(path.join(dir, file), `disposable:${file}`, { mode: 0o600 });
    sha256[file] = sha256File(path.join(dir, file));
  }
  const hbaSnapshot = 'database-hba.original';
  const hbaMetadata = 'database-hba-recovery.json';
  const hbaBytes = Buffer.from('host all all 127.0.0.1/32 scram-sha-256\n');
  fs.writeFileSync(path.join(dir, hbaSnapshot), hbaBytes, { mode: 0o600 });
  const databaseHbaRecovery = {
    snapshot: hbaSnapshot,
    metadata: hbaMetadata,
    path: '/var/lib/postgresql/data/pg_hba.conf',
    mode: 0o600,
    uid: 999,
    gid: 999,
    sha256: crypto.createHash('sha256').update(hbaBytes).digest('hex'),
  };
  fs.writeFileSync(path.join(dir, hbaMetadata), `${JSON.stringify({
    schemaVersion: 1,
    snapshot: databaseHbaRecovery.snapshot,
    path: databaseHbaRecovery.path,
    mode: databaseHbaRecovery.mode,
    uid: databaseHbaRecovery.uid,
    gid: databaseHbaRecovery.gid,
    sha256: databaseHbaRecovery.sha256,
  }, null, 2)}\n`, { mode: 0o600 });
  sha256[hbaSnapshot] = sha256File(path.join(dir, hbaSnapshot));
  sha256[hbaMetadata] = sha256File(path.join(dir, hbaMetadata));
  const writerStates = {
    'app-test': true,
    'operator-test': false,
    'kometa-test': true,
    'gateway-test': false,
  };
  const auxiliaryWriterImages = {};
  const writerStatesFile = 'writer-states.original.json';
  fs.writeFileSync(path.join(dir, writerStatesFile), `${JSON.stringify({
    schemaVersion: 1, states: writerStates, auxiliaryWriterImages,
  }, null, 2)}\n`, { mode: 0o600 });
  sha256[writerStatesFile] = sha256File(path.join(dir, writerStatesFile));
  const manifest = {
    schemaVersion: 4,
    name: 'test-checkpoint',
    createdAt: '2025-01-01T00:00:00.000Z',
    images: Object.fromEntries(['app', 'operator', 'kometa', 'gateway'].map(key => [
      key, `sha256:${crypto.createHash('sha256').update(key).digest('hex')}`,
    ])),
    database: { image: `sha256:${'d'.repeat(64)}`, name: 'athena', owner: 'postgres', systemIdentifier: '12345' },
    writerStates,
    writerStatesFile,
    auxiliaryWriterImages,
    databaseHbaRecovery,
    imageArchives: ['app-image.tar', 'operator-image.tar', 'kometa-image.tar', 'gateway-image.tar', 'database-image.tar'],
    databaseDump: 'database.dump',
    openclawConfig: 'openclaw-config.tar.gz',
    cronSqlite: 'cron-sqlite.tar.gz',
    deploymentArchive: 'deployment-files.tar.gz',
    deploymentFiles: [{
      kind: 'compose',
      source: path.join(path.dirname(path.dirname(dir)), 'deploy', 'compose.yml'),
      archivePath: 'tmp/athena-test/deploy/compose.yml',
      mode: 0o644,
      uid: process.getuid?.() ?? 0,
      gid: process.getgid?.() ?? 0,
      sha256: 'a'.repeat(64),
    }],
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

function waitForDisposablePsql(args, outcome, description) {
  const deadline = Date.now() + 10000;
  let lastResult;
  while (Date.now() < deadline) {
    lastResult = spawnSync('docker', args, { encoding: 'utf8', timeout: 30000 });
    if (lastResult.error) throw lastResult.error;
    if (outcome(lastResult)) return lastResult;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  throw new Error(`Disposable PostgreSQL control did not reach expected state: ${description}; ` +
    `${(lastResult?.stderr || '').trim()}`);
}

function assertSavedImageInspectable(imageId, runtimeId, taggedId, inspection) {
  const context = `archive=${imageId}, runtime=${runtimeId}, loaded-tag=${taggedId}`;
  assert.equal(inspection.status, 0,
    `saved image inspection failed (${context}): ${inspection.stderr || inspection.error || ''}`);
  assert.equal(inspection.stdout.trim(), runtimeId, `saved image inspection returned another identity (${context})`);
  assert.equal(taggedId, runtimeId, `loaded tag differs from the running container image (${context})`);
}

function runLinuxDockerControls(paths) {
  const image = 'postgres:16';
  execFileSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8' });
  execFileSync('docker', ['image', 'inspect', image], { stdio: 'ignore' });
  verifyNamedVolumeArchive({ images: { archiveHelper: image } });

  const container = `athena-checkpoint-control-${crypto.randomUUID()}`;
  paths.config.containers.database = container;
  const savedConfig = { ...paths.config };
  delete savedConfig.configFile;
  fs.writeFileSync(paths.configFile, JSON.stringify(savedConfig), { mode: 0o600 });
  fs.chmodSync(paths.configFile, 0o600);
  const checkpointName = 'docker-restore-control';
  const checkpointDir = path.join(paths.config.checkpointDir, checkpointName);
  const imageDir = path.join(temp, 'docker-image');
  const cronDir = path.join(temp, 'docker-cron');
  const openclawDir = path.join(temp, 'docker-openclaw');
  const network = `athena-checkpoint-control-net-${crypto.randomUUID()}`;
  const trafficClient = `athena-checkpoint-traffic-${crypto.randomUUID()}`;
  const imageTag = `athena-checkpoint-control:${crypto.randomUUID()}`;
  fs.mkdirSync(paths.config.checkpointDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(paths.config.checkpointDir, 0o700);
  fs.mkdirSync(checkpointDir, { mode: 0o700 });
  fs.chmodSync(checkpointDir, 0o700);
  fs.mkdirSync(imageDir);
  fs.mkdirSync(cronDir);
  fs.mkdirSync(openclawDir);
  let createAttempted = false;
  let trafficClientCreateAttempted = false;
  let networkCreateAttempted = false;
  let imageTagCreated = false;
  try {
    networkCreateAttempted = true;
    const networkId = execFileSync('docker', ['network', 'create', '--internal', network],
      { encoding: 'utf8' }).trim();
    assert.match(networkId, /^[a-f0-9]{64}$/, 'isolated internal Docker network is created');
    assert.equal(execFileSync('docker', ['network', 'inspect', '--format', '{{.Name}}', network],
      { encoding: 'utf8' }).trim(), network, 'isolated internal network has the requested name');
    createAttempted = true;
    execFileSync('docker', ['run', '-d', '--rm', '--network', network, '--name', container,
      '-e', 'POSTGRES_USER=postgres', '-e', 'POSTGRES_DB=athena',
      '-e', 'POSTGRES_PASSWORD=postgres-control-password',
      '-e', 'POSTGRES_HOST_AUTH_METHOD=scram-sha-256', image], { encoding: 'utf8' });
    let ready = false;
    for (let attempt = 0; attempt < 120 && !ready; attempt++) {
      try {
        // The image's transient initialization server accepts only Unix sockets.
        execFileSync('docker', ['exec', '-e', 'PGPASSWORD=postgres-control-password',
          container, 'psql', '-X', '-w', '-h', '127.0.0.1', '-U', 'postgres',
          '-d', 'athena', '-At', '-v', 'ON_ERROR_STOP=1', '-c', 'SELECT 1;'],
          { stdio: 'ignore', timeout: 10000 });
        ready = true;
      } catch {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
      }
    }
    assert(ready, 'final disposable PostgreSQL TCP server became queryable');
    try {
      execFileSync('docker', ['exec', container, 'psql', '-X', '-U', 'postgres', '-d', 'athena',
        '-v', 'ON_ERROR_STOP=1', '-c',
        "CREATE ROLE athena LOGIN PASSWORD 'athena-control-password'; " +
          'CREATE TABLE checkpoint_control (id integer PRIMARY KEY); INSERT INTO checkpoint_control VALUES (1);'],
      { stdio: 'pipe' });
    } catch (error) {
      throw new Error(`Disposable PostgreSQL fixture setup failed: ${error.stderr?.toString('utf8').trim() || error.message}`);
    }
    const hbaPath = execFileSync('docker', ['exec', container, 'psql', '-X', '-U', 'postgres',
      '-d', 'athena', '-At', '-c', 'SHOW hba_file;'], { encoding: 'utf8' }).trim();
    const disposableHba = Buffer.from([
      'local all all trust',
      'host athena all 127.0.0.1/32 scram-sha-256',
      'host athena all 127.0.0.2/32 scram-sha-256',
      'host athena all ::1/128 scram-sha-256',
      '',
    ].join('\n'));
    execFileSync('docker', ['exec', '-u', '0:0', '-i', container, 'sh', '-c',
      'cat > "$1"', 'sh', hbaPath], { input: disposableHba });
    execFileSync('docker', ['exec', '-u', '0:0', container, 'chown', 'postgres:postgres', hbaPath]);
    execFileSync('docker', ['exec', '-u', '0:0', container, 'chmod', '600', hbaPath]);
    assert.equal(execFileSync('docker', ['exec', container, 'psql', '-X', '-U', 'postgres',
      '-d', 'athena', '-At', '-v', 'ON_ERROR_STOP=1', '-c', 'SELECT pg_reload_conf();'],
    { encoding: 'utf8' }).trim(), 't', 'isolated SCRAM HBA policy reloads before testing');
    const systemIdentifier = execFileSync('docker', ['exec', container, 'psql', '-X', '-U', 'postgres',
      '-d', 'athena', '-At', '-c', 'SELECT system_identifier::text FROM pg_control_system();'],
    { encoding: 'utf8' }).trim();
    assert.match(systemIdentifier, /^\d+$/, 'disposable database system identifier is measured');
    const psql = ['psql', '-X', '-h', '127.0.0.1', '-U', 'athena', '-d', 'athena',
      '-At', '-w', '-c', 'SELECT 1;'];
    const originalAuth = spawnSync('docker', ['exec', container, ...psql],
      { encoding: 'utf8', timeout: 30000 });
    assert.notEqual(originalAuth.status, 0, 'disposable original HBA requires authentication');
    assert.match(originalAuth.stderr || '', /no password supplied|password authentication failed/i);
    assert.equal(execFileSync('docker', ['exec', '-e', 'PGPASSWORD=athena-control-password',
      container, ...psql], { encoding: 'utf8' }).trim(),
    '1', 'disposable original HBA accepts its correct SCRAM credential');
    assert.equal(execFileSync('docker', ['exec', '-e', 'PGPASSWORD=athena-control-password',
      container, 'psql', '-X', '-h', '127.0.0.2', '-U', 'athena', '-d', 'athena',
      '-At', '-w', '-c', 'SELECT 1;'], { encoding: 'utf8' }).trim(),
    '1', 'disposable peer address can prove non-allowlisted rejection after reload');

    const fence = captureDatabaseWriterFence(paths.config, checkpointDir);
    const originalDatabaseHba = execFileSync('docker', ['exec', '-u', '0:0', container,
      'cat', fence.hbaPath]);
    assert.deepEqual(fs.readFileSync(path.join(checkpointDir, fence.recovery.snapshot)),
      originalDatabaseHba, 'durable HBA snapshot is complete before the live file is changed');
    const recoveryMetadata = JSON.parse(fs.readFileSync(
      path.join(checkpointDir, fence.recovery.metadata), 'utf8'));
    assert.deepEqual(recoveryMetadata, {
      schemaVersion: 1,
      snapshot: fence.recovery.snapshot,
      path: fence.hbaPath,
      mode: fence.metadata.mode,
      uid: Number(fence.metadata.uid),
      gid: Number(fence.metadata.gid),
      sha256: fence.recovery.sha256,
    }, 'durable pre-mutation metadata records the exact HBA path, mode and ownership');
    assert.equal(fs.statSync(path.join(checkpointDir, fence.recovery.snapshot)).mode & 0o777,
      0o600, 'HBA recovery snapshot is private');
    applyDatabaseWriterFence(paths.config, fence);
    waitForDisposablePsql(['exec', container, ...psql],
      result => result.status !== 0 && /pg_hba\.conf rejects connection/i.test(result.stderr || ''),
      'deny-all fence blocks new TCP clients after reload');
    updateDatabaseWriterFence(paths.config, fence, ['127.0.0.1/32']);
    const allowlistedWithoutPassword = waitForDisposablePsql(['exec', container, ...psql],
      result => result.status !== 0 && /no password supplied|password authentication failed/i.test(result.stderr || ''),
      'allowlisted peer reaches the original authentication rule');
    assert(!/pg_hba\.conf rejects connection/i.test(allowlistedWithoutPassword.stderr || ''),
    'allowlisted peer is not rejected by the fence');
    assert.equal(execFileSync('docker', ['exec', '-e', 'PGPASSWORD=athena-control-password',
      container, ...psql], { encoding: 'utf8' }).trim(),
    '1', 'allowlisted address succeeds with the original valid credential');
    const namespaceEnv = Buffer.from([
      'PGHOST=127.0.0.1',
      'PGPORT=5432',
      'PGDATABASE=athena',
      'PGUSER=athena',
      'PGPASSWORD=athena-control-password',
      '',
    ].join('\n'));
    const namespaceArgs = databaseNamespaceRunArguments(paths.config, 'athena-control-runner',
      image, 'psql', ['-X', '-At', '-w', '-c', 'SELECT 1;']);
    assert.deepEqual(namespaceArgs.slice(0, 9), [
      'run', '--rm', '--name', 'athena-control-runner',
      '--network', `container:${container}`, '--env-file', '/dev/stdin', '--entrypoint',
    ].slice(0, 9), 'disposable database task shares the database namespace and reads env from stdin');
    assert(!namespaceArgs.includes('athena-control-password'),
      'database credentials are not passed in container argv');
    assert.equal(runDatabaseNamespace(paths.config, image, 'psql',
      ['-X', '-At', '-w', '-c', 'SELECT 1;'], namespaceEnv,
      { timeout: 30000, capture: true }).trim(),
    '1', 'loopback database access succeeds from the database network namespace');
    restoreDatabaseWriterFence(paths.config, fence);
    assert.equal(runDatabaseNamespace(paths.config, image, 'psql',
      ['-X', '-At', '-w', '-c', 'SELECT 1;'], namespaceEnv,
      { timeout: 30000, capture: true }).trim(),
    '1', 'original HBA authentication succeeds after byte-verified restoration');

    // Keep the query active until the driver stops it, beyond the workflow's 20-minute ceiling.
    trafficClientCreateAttempted = true;
    execFileSync('docker', ['run', '-d', '--name', trafficClient,
      '--network', `container:${container}`, '-e', 'PGPASSWORD=athena-control-password',
      '--entrypoint', 'bash', image, '-c',
      'trap \'kill -INT "$client"; wait "$client"; exit 0\' TERM; '
      + 'psql -X -h 127.0.0.1 -U athena -d athena -c \'SELECT pg_sleep(3600);\' & '
      + 'client=$!; wait "$client"'], { encoding: 'utf8' });
    const activeQuerySql = "SELECT count(*) FROM pg_stat_activity WHERE datname = 'athena' " +
      "AND query LIKE 'SELECT pg_sleep%' AND state = 'active';";
    let activeQuery = '';
    const activeDeadline = Date.now() + 10000;
    while (Date.now() < activeDeadline && activeQuery !== '1') {
      activeQuery = execFileSync('docker', ['exec', container, 'psql', '-X', '-U', 'postgres',
        '-d', 'athena', '-At', '-c', activeQuerySql], { encoding: 'utf8' }).trim();
      if (activeQuery !== '1') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
    assert.equal(activeQuery, '1', 'in-flight application query is visible before checkpoint fencing');
    assert.throws(() => assertNoActiveDatabaseTransactions(paths.config),
      /active queries or transactions/, 'active client work blocks checkpointing');
    const trafficCheckpointDir = path.join(checkpointDir, 'traffic-race');
    fs.mkdirSync(trafficCheckpointDir, { mode: 0o700 });
    const trafficFence = captureDatabaseWriterFence(paths.config, trafficCheckpointDir);
    applyDatabaseWriterFence(paths.config, trafficFence);
    activeQuery = execFileSync('docker', ['exec', container, 'psql', '-X', '-U', 'postgres',
      '-d', 'athena', '-At', '-c', activeQuerySql], { encoding: 'utf8' }).trim();
    assert.equal(activeQuery, '1', 'applying the reject-only fence leaves the in-flight query untouched');
    stopContainerGracefully(trafficClient);
    assert.equal(execFileSync('docker', ['inspect', '--format', '{{.State.Status}}', trafficClient],
      { encoding: 'utf8' }).trim(), 'exited', 'reviewed writer stops gracefully before database drain');
    waitForDatabaseDrain(paths.config, 10000, 250);
    assertNoActiveDatabaseTransactions(paths.config);
    restoreDatabaseWriterFence(paths.config, trafficFence);
    assert.equal(execFileSync('docker', ['exec', '-e', 'PGPASSWORD=athena-control-password',
      container, ...psql], { encoding: 'utf8' }).trim(),
    '1', 'traffic-race control restores original HBA authentication after drain');
    fs.rmSync(trafficCheckpointDir, { recursive: true });

    const dump = execFileSync('docker', ['exec', container, 'pg_dump', '-U', 'postgres', '-d', 'athena', '-Fc']);
    fs.writeFileSync(path.join(checkpointDir, 'database.dump'), dump, { mode: 0o600 });
    const runtimeId = execFileSync('docker', ['inspect', '--format', '{{.Image}}', container],
      { encoding: 'utf8' }).trim();
    execFileSync('docker', ['tag', image, imageTag], { stdio: 'ignore' });
    imageTagCreated = true;
    execFileSync('docker', ['save', '--output', path.join(imageDir, 'postgres.tar'), runtimeId], { stdio: 'ignore' });
    const archiveConfigId = dockerSaveImageId(path.join(imageDir, 'postgres.tar'));
    const taggedArchive = path.join(imageDir, 'tagged-postgres.tar');
    execFileSync('docker', ['save', '--output', taggedArchive, imageTag], { stdio: 'ignore' });
    execFileSync('docker', ['load', '--input', taggedArchive], { stdio: 'ignore' });
    const taggedId = execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}', imageTag],
      { encoding: 'utf8' }).trim();
    const imageInspection = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', runtimeId],
      { encoding: 'utf8', timeout: 30000 });
    assertSavedImageInspectable(archiveConfigId, runtimeId, taggedId, imageInspection);
    assertDockerSaveImageIdentity(path.join(imageDir, 'postgres.tar'), runtimeId);
    const imageId = runtimeId;
    const imageArchives = ['app-image.tar', 'operator-image.tar', 'kometa-image.tar',
      'gateway-image.tar', 'database-image.tar'];
    for (const archive of imageArchives) {
      fs.linkSync(path.join(imageDir, 'postgres.tar'), path.join(checkpointDir, archive));
    }

    const { DatabaseSync } = require('node:sqlite');
    const cronDatabase = new DatabaseSync(path.join(cronDir, 'cron.sqlite3.backup'));
    try {
      cronDatabase.exec('CREATE TABLE cron_jobs (id INTEGER PRIMARY KEY, name TEXT); ' +
        "INSERT INTO cron_jobs VALUES (1, 'control');");
    } finally {
      cronDatabase.close();
    }
    const cronSqlite = 'cron-sqlite.tar.gz';
    tar(['-czf', path.join(checkpointDir, cronSqlite), '--numeric-owner', '--xattrs', '--acls',
      '-C', cronDir, 'cron.sqlite3.backup']);
    const openclawConfig = 'openclaw-config.tar.gz';
    fs.writeFileSync(path.join(openclawDir, 'config.json'), '{"control":true}\n');
    tar(['-czf', path.join(checkpointDir, openclawConfig), '--numeric-owner', '--xattrs', '--acls',
      '-C', openclawDir, 'config.json']);
    const writable = [];
    for (const [index, destination] of REQUIRED_DESTINATIONS.entries()) {
      const archive = destination.slice(1).replaceAll('/', '__') + '.tar.gz';
      const source = path.join(temp, 'docker-mounts', String(index));
      fs.mkdirSync(source, { recursive: true });
      fs.writeFileSync(path.join(source, 'control.txt'), destination);
      tar(['-czf', path.join(checkpointDir, archive), '--numeric-owner', '--xattrs', '--acls',
        '-C', source, '.']);
      writable.push({
        destination,
        type: index === 1 ? 'volume' : 'bind',
        source: `disposable-${index}`,
        archive,
      });
    }
    const deploymentArchive = 'deployment-files.tar.gz';
    const deploymentFiles = archiveDeploymentFiles(paths.config, path.join(checkpointDir, deploymentArchive));
    const manifest = {
      schemaVersion: 4,
      name: checkpointName,
      createdAt: new Date().toISOString(),
      images: { app: imageId, operator: imageId, kometa: imageId, gateway: imageId },
      database: { image: imageId, name: 'athena', owner: 'postgres', systemIdentifier },
      databaseHbaRecovery: fence.recovery,
      writerStates: Object.fromEntries(
        [paths.config.containers.app, paths.config.containers.operator,
          paths.config.containers.kometa, paths.config.containers.gateway]
          .map(container => [container, true])),
      writerStatesFile: 'writer-states.original.json',
      auxiliaryWriterImages: {},
      imageArchives,
      databaseDump: 'database.dump',
      openclawConfig,
      cronSqlite,
      deploymentArchive,
      deploymentFiles,
      writable,
      sha256: {},
    };
    fs.writeFileSync(path.join(checkpointDir, manifest.writerStatesFile), `${JSON.stringify({
      schemaVersion: 1,
      states: manifest.writerStates,
      auxiliaryWriterImages: manifest.auxiliaryWriterImages,
    }, null, 2)}\n`, { mode: 0o600 });
    const files = [...imageArchives, manifest.databaseHbaRecovery.snapshot,
      manifest.databaseHbaRecovery.metadata, manifest.writerStatesFile, manifest.databaseDump, openclawConfig, cronSqlite,
      deploymentArchive, ...writable.map(mount => mount.archive)];
    for (const file of files) {
      const target = path.join(checkpointDir, file);
      fs.chmodSync(target, 0o600);
      manifest.sha256[file] = sha256File(target);
    }
    fs.writeFileSync(path.join(checkpointDir, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
    fs.chmodSync(path.join(checkpointDir, 'manifest.json'), 0o600);
    restoreDryRun({ config: paths.configFile, positional: checkpointName });
    assert(!fs.existsSync(paths.config.recoveryLock), 'restore dry-run released the host recovery lock');
  } finally {
    if (trafficClientCreateAttempted) {
      const inspection = spawnSync('docker', ['inspect', trafficClient],
        { encoding: 'utf8', timeout: 30000 });
      if (inspection.status === 0) {
        execFileSync('docker', ['rm', '-f', trafficClient], { stdio: 'ignore' });
        const afterRemoval = spawnSync('docker', ['inspect', trafficClient],
          { encoding: 'utf8', timeout: 30000 });
        assert.equal(afterRemoval.status, 1, 'disposable traffic client was removed');
        assert.match(afterRemoval.stderr || '', /No such (?:object|container)/i,
          'disposable traffic client absence is verified');
      } else {
        assert.match(inspection.stderr || '', /No such (?:object|container)/i,
          'disposable traffic client absence is verified');
      }
    }
    if (createAttempted) {
      const inspection = spawnSync('docker', ['inspect', container], { encoding: 'utf8', timeout: 30000 });
      if (inspection.status === 0) {
        execFileSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
        const afterRemoval = spawnSync('docker', ['inspect', container], { encoding: 'utf8', timeout: 30000 });
        assert.equal(afterRemoval.status, 1, 'disposable PostgreSQL container was removed');
        assert.match(afterRemoval.stderr || '', /No such (?:object|container)/i,
          'disposable PostgreSQL absence is verified');
      } else {
        assert.match(inspection.stderr || '', /No such (?:object|container)/i,
          'disposable PostgreSQL container absence is verified');
      }
    }
    if (networkCreateAttempted) {
      const networkInspection = spawnSync('docker', ['network', 'inspect', network],
        { encoding: 'utf8', timeout: 30000 });
      if (networkInspection.status === 0) {
        execFileSync('docker', ['network', 'rm', network], { stdio: 'ignore' });
        const afterRemoval = spawnSync('docker', ['network', 'inspect', network],
          { encoding: 'utf8', timeout: 30000 });
        assert.equal(afterRemoval.status, 1, 'disposable Docker network was removed');
        assert.match(afterRemoval.stderr || '', /No such (?:object|network)|network .+ not found/i,
          'disposable Docker network absence is verified');
      } else {
        assert.match(networkInspection.stderr || '', /No such (?:object|network)|network .+ not found/i,
          'disposable Docker network absence is verified');
      }
    }
    if (imageTagCreated) {
      execFileSync('docker', ['image', 'rm', imageTag], { stdio: 'ignore' });
    }
  }
}

try {
  assertSavedImageInspectable('archive-id', 'runtime-id', 'runtime-id',
    { status: 0, stdout: 'runtime-id\n' });
  assert.throws(() => assertSavedImageInspectable('archive-id', 'runtime-id', 'tag-id',
    { status: 1, stderr: 'image not found' }), /archive=archive-id, runtime=runtime-id, loaded-tag=tag-id.*image not found/);
  assert.throws(() => assertSavedImageInspectable('archive-id', 'runtime-id', 'tag-id',
    { status: 0, stdout: 'runtime-id\n' }), /loaded tag differs from the running container image/);
  const entrypoint = path.join(__dirname, '..', 'scripts', 'full-checkpoint-deploy');
  const implementation = path.join(__dirname, '..', 'scripts', 'full-checkpoint-deploy.cjs');
  assert(fs.existsSync(entrypoint), 'host entrypoint exists');
  assert(fs.existsSync(implementation), 'implementation exists');
  assert(!fs.readFileSync(entrypoint).includes(13), 'wrapper has LF line endings');
  assert(!fs.readFileSync(implementation).includes(13), 'implementation has LF line endings');

  assert.deepEqual(parseArgs(['checkpoint', '--config', '/tmp/reviewed.json', '--yes', 'snapshot']),
    { command: 'checkpoint', values: { config: '/tmp/reviewed.json', yes: true, positional: 'snapshot' } });
  assert.throws(() => parseArgs(['deploy', '--yes', '--yes']), /Duplicate option/);

  const writerConfig = {
    containers: { app: 'app', operator: 'operator', kometa: 'kometa', gateway: 'gateway' },
  };
  const startConfig = {
    ...writerConfig,
    services: { app: 'app-service', operator: 'operator-service' },
  };
  const startControl = (signedOperator, failedContainer) => {
    const states = new Map(Object.values(startConfig.containers).map(container => [container, false]));
    const inspections = [];
    const composeCalls = [];
    const starts = [];
    const healthy = [];
    const dependencies = {
      composeCommand: (config, args, timeout) => {
        assert.equal(config, startConfig);
        assert.deepEqual(args.slice(0, -1), ['up', '-d', '--no-deps', '--no-build', '--force-recreate']);
        assert.equal(timeout, 900000);
        const container = args.at(-1) === 'app-service' ? 'app' : 'operator';
        assert.equal(args.at(-1), `${container}-service`);
        composeCalls.push(container);
        if (container !== failedContainer) states.set(container, true);
      },
      dockerCommand: (args, timeout) => {
        const container = args.at(-1);
        assert(states.has(container), `unexpected container ${container}`);
        if (args[0] === 'inspect') {
          assert.deepEqual(args.slice(0, 3), ['inspect', '--format', '{{.State.Running}}']);
          inspections.push(container);
          return String(states.get(container));
        }
        assert.deepEqual(args, ['start', container]);
        assert.equal(timeout, 300000);
        starts.push(container);
        if (container !== failedContainer) states.set(container, true);
        return container;
      },
      waitHealthyCommand: container => healthy.push(container),
    };
    const invoke = () => startDeployWriters(startConfig, { operator: signedOperator }, dependencies);
    if (failedContainer) {
      assert.throws(invoke, new RegExp(`Required deployment writer did not start: ${failedContainer}`));
      assert.deepEqual(healthy, [], 'app health is not accepted while a required writer is stopped');
    } else {
      assert.doesNotThrow(invoke);
      assert.deepEqual(inspections.slice(-4), ['app', 'operator', 'kometa', 'gateway'],
        'deployment verifies every actual core writer before app health');
      assert.deepEqual(healthy, ['app']);
    }
    assert.deepEqual(composeCalls, signedOperator ? ['app', 'operator'] : ['app']);
    assert.deepEqual(starts, signedOperator ? ['kometa', 'gateway'] : ['operator', 'kometa', 'gateway']);
  };
  startControl(true);
  startControl(false);
  for (const container of Object.values(startConfig.containers)) startControl(true, container);
  const writerStates = new Map([
    ['app', 'running'], ['operator', 'exited'], ['kometa', 'running'], ['gateway', 'exited'],
  ]);
  const writerDocker = args => {
    if (args[0] === 'inspect') return args[1] === '--format'
      && args[2] === '{{.State.Status}}' ? writerStates.get(args[3]) === 'running' ? 'running' : 'exited'
        : String(writerStates.get(args[3]) === 'running');
    if (args[0] === 'stop') { writerStates.set(args[1], 'exited'); return args[1]; }
    if (args[0] === 'kill' && args[1] === '--signal') {
      assert.equal(args[2], 'SIGTERM', 'writer shutdown requests only graceful SIGTERM');
      writerStates.set(args[3], 'exited');
      return args[3];
    }
    if (args[0] === 'start') { writerStates.set(args[1], 'running'); return args[1]; }
    throw new Error(`Unexpected writer control: ${args.join(' ')}`);
  };
  const originalWriterStates = captureWriterStates(writerConfig, writerDocker);
  writerStates.set('app', 'exited');
  writerStates.set('operator', 'running');
  restoreWriterStates(writerConfig, originalWriterStates, writerDocker);
  assert.deepEqual(Object.fromEntries(writerStates), {
    app: 'running', operator: 'exited', kometa: 'running', gateway: 'exited',
  }, 'failure cleanup restores each writer to its exact original running state');
  const auxiliaryConfig = {
    containers: writerConfig.containers,
    auxiliaryWriterContainers: ['bridge-running', 'bridge-stopped'],
  };
  const auxiliaryStates = new Map([
    ...Object.values(writerConfig.containers).map(container => [container, 'exited']),
    ['bridge-running', 'exited'], ['bridge-stopped', 'exited'],
  ]);
  const auxiliaryImages = new Map([
    ['bridge-running', `sha256:${'a'.repeat(64)}`],
    ['bridge-stopped', `sha256:${'b'.repeat(64)}`],
  ]);
  const auxiliaryDocker = args => {
    if (args[0] === 'inspect' && args[2] === '{{.State.Status}}') {
      return auxiliaryStates.get(args[3]);
    }
    if (args[0] === 'inspect' && args[2] === '{{.Image}}') {
      return auxiliaryImages.get(args[3]);
    }
    if (args[0] === 'inspect' && args[2] === '{{.State.Running}}') {
      return String(auxiliaryStates.get(args[3]) === 'running');
    }
    if (args[0] === 'kill') {
      auxiliaryStates.set(args[3], 'exited');
      return args[3];
    }
    if (args[0] === 'start') {
      auxiliaryStates.set(args[1], 'running');
      return args[1];
    }
    throw new Error(`Unexpected auxiliary writer control: ${args.join(' ')}`);
  };
  const capturedAuxiliaryStates = captureWriterStates(auxiliaryConfig, auxiliaryDocker);
  const capturedAuxiliaryImages = captureAuxiliaryWriterImages(auxiliaryConfig, auxiliaryDocker);
  assert.equal(capturedAuxiliaryStates['bridge-running'], false);
  assert.equal(capturedAuxiliaryImages['bridge-running'], auxiliaryImages.get('bridge-running'));
  const recoveryDirectory = path.join(temp, 'durable-writer-state');
  const recoveryFile = path.join(recoveryDirectory, persistWriterStatesRecovery(
    recoveryDirectory, capturedAuxiliaryStates, capturedAuxiliaryImages));
  const durableWriterState = JSON.parse(fs.readFileSync(recoveryFile, 'utf8'));
  assert.deepEqual(durableWriterState.states, capturedAuxiliaryStates);
  assert.deepEqual(durableWriterState.auxiliaryWriterImages, capturedAuxiliaryImages);
  if (process.platform === 'linux') {
    assert.equal(fs.statSync(recoveryFile).mode & 0o777, 0o600,
      'durable writer recovery data is private');
  }
  const originalAuxiliaryStates = {
    ...capturedAuxiliaryStates,
    'bridge-running': true,
    'bridge-stopped': false,
  };
  auxiliaryStates.set('bridge-running', 'exited');
  auxiliaryStates.set('bridge-stopped', 'exited');
  restoreAuxiliaryWriterStates(auxiliaryConfig, originalAuxiliaryStates,
    capturedAuxiliaryImages, auxiliaryDocker);
  assert.equal(auxiliaryStates.get('bridge-running'), 'running');
  assert.equal(auxiliaryStates.get('bridge-stopped'), 'exited',
    'success restores only auxiliaries that were originally running');
  auxiliaryStates.set('bridge-running', 'exited');
  auxiliaryImages.set('bridge-running', `sha256:${'c'.repeat(64)}`);
  assert.throws(() => restoreAuxiliaryWriterStates(auxiliaryConfig, originalAuxiliaryStates,
    capturedAuxiliaryImages, auxiliaryDocker), /image changed/,
  'an auxiliary image change prevents restart');
  assert.equal(auxiliaryStates.get('bridge-running'), 'exited',
    'image mismatch leaves the auxiliary writer stopped');
  const signals = [];
  stopContainerGracefully('signal-control', args => {
    signals.push(args);
    if (args[0] === 'inspect') return signals.length === 1 ? 'running' : 'exited';
    return 'signal-control';
  });
  assert.deepEqual(signals, [
    ['inspect', '--format', '{{.State.Status}}', 'signal-control'],
    ['kill', '--signal', 'SIGTERM', 'signal-control'],
    ['inspect', '--format', '{{.State.Status}}', 'signal-control'],
  ], 'shutdown never uses Docker stop timeout escalation or SIGKILL');
  const unresponsiveSignals = [];
  assert.throws(() => stopContainerGracefully('unresponsive-control', args => {
    unresponsiveSignals.push(args);
    return args[0] === 'inspect' ? 'running' : 'unresponsive-control';
  }, 1), /no forced kill was sent/);
  assert.deepEqual(unresponsiveSignals.map(args => args[0]), ['inspect', 'kill', 'inspect'],
    'a nonresponsive writer remains running rather than receiving forced termination');
  assert.throws(() => parseArgs(['checkpoint', 'one', 'ignored']), /Only one checkpoint name/);
  assert.doesNotThrow(() => assertNodeVersion('26.15.1'));
  assert.doesNotThrow(() => assertNodeVersion('27.0.0'));
  assert.throws(() => assertNodeVersion('26.15.0'), /26\.15\.1 or later/);
  assert.throws(() => assertNodeVersion('25.99.99'), /26\.15\.1 or later/);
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
  const lsofTarget = path.join(separateBind, 'cron.sqlite');
  fs.writeFileSync(lsofTarget, 'test');
  assert(lsofArguments(separateBind).includes('+D'), 'directory scans use recursive lsof mode');
  assert.deepEqual(lsofArguments(lsofTarget).slice(-1), [lsofTarget],
    'regular files use file-aware lsof mode without +D');
  assert(mountsConflict({ Type: 'bind', Source: protectedBind },
    { Type: 'bind', Source: nestedBind }), 'nested bind mounts are treated as shared writable storage');
  assert(!mountsConflict({ Type: 'bind', Source: protectedBind },
    { Type: 'bind', Source: separateBind }), 'separate bind mounts are independent');
  assert(mountsConflict({ Type: 'volume', Name: 'shared-volume' },
    { Type: 'volume', Name: 'shared-volume' }), 'same named volumes are treated as shared storage');
  const volumeMountpoint = path.join(protectedBind, 'volume-data');
  fs.mkdirSync(volumeMountpoint);
  const volumeDocker = args => {
    assert.deepEqual(args.slice(0, 3), ['volume', 'inspect', '--format']);
    return volumeMountpoint;
  };
  assert(mountsConflict({ Type: 'volume', Name: 'shared-volume' },
    { Type: 'bind', Source: protectedBind }, volumeDocker),
  'named volumes are compared against overlapping bind sources');
  assert(!mountsConflict({ Type: 'tmpfs' }, { Type: 'bind', Source: protectedBind }),
    'non-persistent writable mounts do not collide with checkpoint sources');

  const paths = makeConfig(path.join(temp, 'config-test'));
  const restoreArgs = restoreDatabaseArguments(paths.config, 'disposable-db', `sha256:${'d'.repeat(64)}`);
  assert(restoreArgs.includes(`PGDATA=${paths.config.database.dataDir}/restore`),
    'initdb creates a private child rather than chmodding the root-owned tmpfs');
  assert.equal(restoreArgs[restoreArgs.indexOf('--tmpfs') + 1],
    `${paths.config.database.dataDir}:rw,nosuid,nodev,mode=1777,size=512m`);
  assert.equal(restoreArgs[restoreArgs.indexOf('--network') + 1], 'none');
  assert.equal(restoreArgs[restoreArgs.indexOf('--memory') + 1], '1g');
  let restoreReadinessPolls = 0;
  waitForRestoreDatabase(paths.config, 'disposable-db', (program, args) => {
    assert.equal(program, 'docker');
    assert.deepEqual(args, ['exec', 'disposable-db', 'pg_isready', '-h', '127.0.0.1',
      '-U', 'postgres', '-d', 'postgres']);
    return { status: ++restoreReadinessPolls === 1 ? 1 : 0 };
  });
  assert.equal(restoreReadinessPolls, 2,
    'restore waits past socket-only initialization until loopback TCP is ready');
  paths.config = readConfig(paths.configFile);
  assert.equal(paths.config.projectName, 'athena-test');
  assert.throws(() => installDatabaseWriterFence(paths.config),
    /private checkpoint directory is required/,
    'fence installation cannot proceed without durable checkpoint recovery storage');
  const databaseEnvironmentFile = buildDatabaseEnvironmentFile(paths.config, [
    'PG_HOST=host-routed.example',
    'PG_PORT=5432',
    'PG_DATABASE=athena',
    'PG_USER=athena',
    'PG_PASSWORD=private-control-value',
    'UNRELATED=discarded',
  ], '5432');
  assert.equal(databaseEnvironmentFile.toString('utf8'),
    'PG_HOST=127.0.0.1\nPG_PORT=5432\nPG_DATABASE=athena\nPG_USER=athena\nPG_PASSWORD=private-control-value\n',
    'migration env contains only required DB settings with host/port adjusted');
  assert.throws(() => buildDatabaseEnvironmentFile(paths.config, [
    'PG_DATABASE=athena', 'PG_USER=athena', 'PG_PASSWORD=one-line\ninjected',
  ], '5432'), /one line/);
  assert.throws(() => buildDatabaseEnvironmentFile(paths.config, [
    'PG_DATABASE=athena', 'PG_USER=athena', 'PG_PASSWORD=private-control-value',
  ], 'not-a-port'), /credentials do not match/);
  const fenceRules = writerFenceContent(paths.config, ['172.30.0.4/32']);
  assert.doesNotMatch(fenceRules, /\btrust\b/i, 'writer allowlisting never adds trust authentication');
  assert(fenceRules.split(/\r?\n/).filter(Boolean).every(rule => /\breject$/.test(rule)),
    'writer fence only rejects non-allowlisted addresses');
  const rejectCidrs = fenceRules.split(/\r?\n/).filter(Boolean).map(rule => rule.split(/\s+/)[3]);
  assert(!rejectCidrs.some(cidr => cidrContainsAddress('172.30.0.4', cidr)),
    'allowlisted address falls through to the original HBA authentication rules');
  assert(rejectCidrs.some(cidr => cidrContainsAddress('172.30.0.5', cidr)),
    'adjacent non-allowlisted address is rejected');
  const defaultFence = writerFenceContent(paths.config);
  assert.match(defaultFence, /host athena all 0\.0\.0\.0\/0 reject/);
  assert.match(defaultFence, /host athena all 0:0:0:0:0:0:0:0\/0 reject/);
  const dualStackFence = writerFenceContent(paths.config, ['172.30.0.4/32', '2001:db8::1/128']);
  const dualStackCidrs = dualStackFence.split(/\r?\n/).filter(Boolean).map(rule => rule.split(/\s+/)[3]);
  assert(!dualStackCidrs.some(cidr => cidrContainsAddress('2001:db8::1', cidr)));
  assert(dualStackCidrs.some(cidr => cidrContainsAddress('2001:db8::2', cidr)));
  assert.throws(() => writerFenceContent(paths.config, ['172.30.0.0/24']),
    /exact container IP addresses/);
  let activitySql = '';
  const activityConfig = {
    containers: { database: 'db-test' },
    database: { name: 'athena', adminUser: 'postgres' },
  };
  assert.doesNotThrow(() => assertNoActiveDatabaseTransactions(activityConfig, args => {
    activitySql = args.at(-1);
    return '0';
  }));
  assert.match(activitySql, /state IS DISTINCT FROM 'idle'/);
  assert.match(activitySql, /xact_start IS NOT NULL/);
  assert.match(activitySql, /backend_xid IS NOT NULL/);
  assert.match(activitySql, /backend_xmin IS NOT NULL/);
  assert.throws(() => assertNoActiveDatabaseTransactions(activityConfig, () => '1'),
    /active queries or transactions/);
  let drainPolls = 0;
  assert.doesNotThrow(() => waitForDatabaseDrain(activityConfig, 1000, 0, args => {
    assert.equal(args[0], 'exec');
    assert.equal(args[1], 'db-test');
    assert.match(args.at(-1), /backend_type = 'client backend'/);
    drainPolls++;
    return drainPolls === 1 ? '1' : '0';
  }), 'database drain waits for existing sessions to close');
  assert.equal(drainPolls, 2, 'database drain retries while a client session remains');
  assert.throws(() => waitForDatabaseDrain(activityConfig, 0, 0, () => '1'),
    /client sessions did not drain/,
    'database drain fails closed when an unsupported client remains');
  const volumeSeed = path.join(temp, 'volume-seed');
  fs.mkdirSync(volumeSeed);
  fs.writeFileSync(path.join(volumeSeed, 'marker.txt'), 'named-volume archive control');
  const volumeArchive = path.join(temp, 'volume-control.tar.gz');
  let volumeArchiveCommand;
  archiveMount(paths.config, { Type: 'volume', Name: 'test-volume' }, volumeArchive, args => {
    volumeArchiveCommand = args;
    const precreated = fs.lstatSync(volumeArchive);
    assert(precreated.isFile(), 'archive is created by the caller before invoking the helper');
    if (process.platform === 'linux') {
      assert.equal(precreated.mode & 0o777, 0o600);
      assert.equal(precreated.uid, process.getuid());
    }
    const imageIndex = args.indexOf(paths.config.images.archiveHelper);
    assert(imageIndex > 0);
    assert.deepEqual(args.slice(imageIndex + 1, imageIndex + 3),
      ['-czf', `/out/${path.basename(volumeArchive)}`]);
    tar(['-czf', volumeArchive, '-C', volumeSeed, 'marker.txt']);
    if (process.platform === 'linux') fs.chmodSync(volumeArchive, 0o644);
  });
  assert(volumeArchiveCommand, 'named-volume archive uses the pinned helper');
  if (process.platform === 'linux') {
    assert.equal(fs.lstatSync(volumeArchive).mode & 0o777, 0o600,
      'helper-created named-volume archives are private before checkpoint hashing');
  }
  assert.deepEqual(checkTarEntries(volumeArchive), ['marker.txt']);
  assert.throws(() => archiveMount(paths.config, { Type: 'volume', Name: 'test-volume' },
    volumeArchive, () => assert.fail('must not overwrite an existing archive')), /EEXIST/);
  const failedArchive = path.join(temp, 'volume-failed.tar.gz');
  assert.throws(() => archiveMount(paths.config, { Type: 'volume', Name: 'test-volume' },
    failedArchive, () => { throw new Error('helper failed'); }), /helper failed/);
  const invalidArchive = path.join(temp, 'volume-invalid.tar.gz');
  assert.throws(() => archiveMount(paths.config, { Type: 'volume', Name: 'test-volume' },
    invalidArchive, () => fs.writeFileSync(invalidArchive, 'not a tar archive')), /tar failed/);
  const replacedArchive = path.join(temp, 'volume-replaced.tar.gz');
  assert.throws(() => archiveMount(paths.config, { Type: 'volume', Name: 'test-volume' },
    replacedArchive, () => {
      fs.renameSync(replacedArchive, `${replacedArchive}.original`);
      fs.writeFileSync(replacedArchive, 'replacement');
    }), /replaced the private archive file/);
  if (process.platform === 'linux') {
    const deploymentArchive = path.join(temp, 'deployment-files.tar.gz');
    const archivedFiles = archiveDeploymentFiles(paths.config, deploymentArchive);
    assert.equal(archivedFiles.length, 3);
    assert(archivedFiles.some(file => file.kind === 'compose'));
    assert(archivedFiles.some(file => file.kind === 'active-image'));
    assert(archivedFiles.some(file => file.kind === 'reviewed-config'));
    assert.deepEqual(checkTarEntries(deploymentArchive).sort(),
      archivedFiles.map(file => file.archivePath).sort());
  }
  const databaseIdentity = { name: 'athena', owner: 'postgres', systemIdentifier: '12345' };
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
  const selectedImages = {
    app: 'example.test/athena/app:v5.122.1',
    operator: 'example.test/athena/operator:v5.122.1',
  };
  persistActiveImageSelection(paths.config, selectedImages, config => {
    const active = JSON.parse(fs.readFileSync(config.activeImageFile, 'utf8'));
    return JSON.stringify({ services: active.services });
  });
  const activeSelection = JSON.parse(fs.readFileSync(paths.config.activeImageFile, 'utf8'));
  assert.equal(activeSelection.services.app.image, selectedImages.app);
  assert.equal(activeSelection.services.operator.image, selectedImages.operator);
  assert.equal(activeSelection.services[paths.config.services.migration].image, selectedImages.app,
    'one-off migrations and ordinary Compose use the signed app image');
  const exposedConfig = path.join(temp, 'exposed-config.json');
  fs.copyFileSync(paths.configFile, exposedConfig);
  fs.chmodSync(exposedConfig, 0o644);
  if (process.platform === 'linux') {
    assert.throws(() => readConfig(exposedConfig), /private file/);
  }
  const invalidConfig = path.join(temp, 'invalid-config.json');
  fs.writeFileSync(invalidConfig, JSON.stringify({ schemaVersion: 1 }), { mode: 0o600 });
  fs.chmodSync(invalidConfig, 0o600);
  assert.throws(() => readConfig(invalidConfig), /reviewed v2 schema/);
  for (const repositoryKey of ['appRepository', 'operatorRepository']) {
    for (const repository of ['sha256', 'sha384', 'sha512']) {
      const config = structuredClone(paths.config);
      config.images[repositoryKey] = repository;
      fs.writeFileSync(invalidConfig, JSON.stringify(config), { mode: 0o600 });
      assert.throws(() => readConfig(invalidConfig), /reviewed v2 schema/,
        `${repositoryKey} rejects reserved digest algorithm ${repository} before downtime`);
    }
  }
  const auxiliaryConfigFile = path.join(temp, 'auxiliary-config.json');
  const writeAuxiliaryConfig = auxiliaryWriterContainers => {
    const config = JSON.parse(JSON.stringify(paths.config));
    config.auxiliaryWriterContainers = auxiliaryWriterContainers;
    fs.writeFileSync(auxiliaryConfigFile, JSON.stringify(config), { mode: 0o600 });
    fs.chmodSync(auxiliaryConfigFile, 0o600);
  };
  writeAuxiliaryConfig(['bridge-test']);
  assert.deepEqual(readConfig(auxiliaryConfigFile).auxiliaryWriterContainers, ['bridge-test']);
  for (const invalidAuxiliaries of [
    ['bridge-test', 'bridge-test'],
    ['app-test'],
    ['db-test'],
  ]) {
    writeAuxiliaryConfig(invalidAuxiliaries);
    assert.throws(() => readConfig(auxiliaryConfigFile), /reviewed v2 schema/,
      `invalid auxiliary writer inventory is rejected: ${invalidAuxiliaries.join(',')}`);
  }

  const checkpointDir = path.join(paths.config.checkpointDir, 'test-checkpoint');
  fs.mkdirSync(paths.config.checkpointDir, { recursive: true });
  fs.chmodSync(paths.config.checkpointDir, 0o700);
  const { files } = writeCheckpoint(checkpointDir);
  fs.chmodSync(checkpointDir, 0o700);
  assert.equal(loadManifest(checkpointDir).name, 'test-checkpoint');
  const legacyDir = path.join(paths.config.checkpointDir, 'legacy-checkpoint');
  const { manifest: legacyManifest } = writeCheckpoint(legacyDir);
  fs.chmodSync(legacyDir, 0o700);
  legacyManifest.schemaVersion = 3;
  delete legacyManifest.sha256[legacyManifest.writerStatesFile];
  fs.unlinkSync(path.join(legacyDir, legacyManifest.writerStatesFile));
  delete legacyManifest.writerStatesFile;
  delete legacyManifest.writerStates;
  delete legacyManifest.auxiliaryWriterImages;
  fs.writeFileSync(path.join(legacyDir, 'manifest.json'), JSON.stringify(legacyManifest), { mode: 0o600 });
  const loadedLegacy = loadManifest(legacyDir);
  assert.equal(loadedLegacy.schemaVersion, 3, 'existing schema3 checkpoints retain strict read support');
  assert.doesNotThrow(() => assertCheckpointWriterInventory(loadedLegacy, paths.config));
  assert.throws(() => assertCheckpointWriterInventory(loadedLegacy,
    { ...paths.config, auxiliaryWriterContainers: ['bridge-test'] }),
  /Legacy checkpoint has no durable auxiliary writer inventory/);
  legacyManifest.schemaVersion = 4;
  fs.writeFileSync(path.join(legacyDir, 'manifest.json'), JSON.stringify(legacyManifest), { mode: 0o600 });
  assert.throws(() => loadManifest(legacyDir), /Invalid checkpoint manifest/,
    'schema4 cannot omit its mandatory durable writer recovery inventory');
  legacyManifest.schemaVersion = 3;
  fs.writeFileSync(path.join(legacyDir, 'manifest.json'), JSON.stringify(legacyManifest), { mode: 0o600 });
  fs.appendFileSync(path.join(legacyDir, legacyManifest.databaseHbaRecovery.snapshot), 'tamper');
  assert.throws(() => loadManifest(legacyDir), /hash mismatch/,
    'legacy support does not bypass artifact hash or HBA recovery checks');
  fs.appendFileSync(path.join(checkpointDir, files[0]), 'tamper');
  assert.throws(() => loadManifest(checkpointDir), /hash mismatch/);
  const beforeDryRun = files.map(file => sha256File(path.join(checkpointDir, file)));
  assert.throws(() => restoreDryRun({
    config: paths.configFile,
    positional: 'test-checkpoint',
  }), /hash mismatch/);
  assert.deepEqual(files.map(file => sha256File(path.join(checkpointDir, file))), beforeDryRun,
    'a rejected restore dry-run leaves every checkpoint archive unchanged');
  fs.writeFileSync(path.join(checkpointDir, files[0]), `disposable:${files[0]}`);
  const recoveredManifest = loadManifest(checkpointDir);
  const recoveryInfo = recoveredManifest.databaseHbaRecovery;
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(checkpointDir, recoveryInfo.metadata), 'utf8')), {
    schemaVersion: 1,
    snapshot: recoveryInfo.snapshot,
    path: recoveryInfo.path,
    mode: recoveryInfo.mode,
    uid: recoveryInfo.uid,
    gid: recoveryInfo.gid,
    sha256: recoveryInfo.sha256,
  }, 'checkpoint inventory binds durable HBA bytes to exact recovery metadata');
  const writerRecoveryPath = path.join(checkpointDir, recoveredManifest.writerStatesFile);
  const originalWriterRecovery = fs.readFileSync(writerRecoveryPath, 'utf8');
  const mismatchedWriterRecovery = JSON.parse(originalWriterRecovery);
  mismatchedWriterRecovery.states['app-test'] = false;
  fs.writeFileSync(writerRecoveryPath, `${JSON.stringify(mismatchedWriterRecovery)}\n`, { mode: 0o600 });
  recoveredManifest.sha256[recoveredManifest.writerStatesFile] = sha256File(writerRecoveryPath);
  fs.writeFileSync(path.join(checkpointDir, 'manifest.json'), JSON.stringify(recoveredManifest), { mode: 0o600 });
  assert.throws(() => loadManifest(checkpointDir),
    /writer-state recovery metadata does not match its manifest/,
    'restore validation rejects durable writer state that differs from the manifest');
  fs.writeFileSync(writerRecoveryPath, originalWriterRecovery, { mode: 0o600 });
  recoveredManifest.sha256[recoveredManifest.writerStatesFile] = sha256File(writerRecoveryPath);
  fs.writeFileSync(path.join(checkpointDir, 'manifest.json'), JSON.stringify(recoveredManifest), { mode: 0o600 });
  fs.appendFileSync(path.join(checkpointDir, recoveryInfo.snapshot), 'tamper');
  assert.throws(() => loadManifest(checkpointDir),
    /Checkpoint hash mismatch: database-hba\.original/,
    'restore validation rejects a modified original HBA snapshot');

  const archiveRoot = path.join(temp, 'archives');
  const appId = dockerArchive(path.join(archiveRoot, 'app'), path.join(archiveRoot, 'app.tar'),
    'example.test/athena/app:v5.122.1', Buffer.from('app-image-config'));
  const operatorId = dockerArchive(path.join(archiveRoot, 'operator'), path.join(archiveRoot, 'operator.tar'),
    'example.test/athena/operator:v5.122.1', Buffer.from('operator-image-config'));
  assert.equal(dockerSaveImageId(path.join(archiveRoot, 'app.tar')), appId);
  assert.doesNotThrow(() => assertDockerSaveImageIdentity(path.join(archiveRoot, 'app.tar'), appId));
  assert.throws(() => assertDockerSaveImageIdentity(path.join(archiveRoot, 'app.tar'),
    `sha256:${'f'.repeat(64)}`), /identity mismatch/);
  const ociRoot = path.join(archiveRoot, 'oci');
  const ociTar = path.join(archiveRoot, 'oci.tar');
  const ociConfig = Buffer.from(JSON.stringify({ os: 'linux', architecture: 'amd64' }));
  const runtimeInspect = args => {
    assert.deepEqual(args.slice(0, 4), ['image', 'inspect', '--format', '{{json .}}']);
    return JSON.stringify({ Os: 'linux', Architecture: 'amd64' });
  };
  const ociConfigId = dockerArchive(ociRoot, ociTar, 'example.test/oci:test', ociConfig);
  const blobs = path.join(ociRoot, 'blobs', 'sha256');
  fs.mkdirSync(blobs, { recursive: true });
  fs.renameSync(path.join(ociRoot, `${ociConfigId.slice(7)}.json`),
    path.join(blobs, ociConfigId.slice(7)));
  fs.writeFileSync(path.join(ociRoot, 'manifest.json'), JSON.stringify([{
    Config: `blobs/sha256/${ociConfigId.slice(7)}`, RepoTags: ['example.test/oci:test'], Layers: [],
  }]));
  const writeOciBlob = (value, mediaType) => {
    const bytes = Buffer.from(JSON.stringify(value));
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    fs.writeFileSync(path.join(blobs, digest), bytes);
    return { mediaType, digest: `sha256:${digest}`, size: bytes.length };
  };
  const ociManifestType = 'application/vnd.oci.image.manifest.v1+json';
  const ociIndexType = 'application/vnd.oci.image.index.v1+json';
  const manifestDescriptor = writeOciBlob({
    schemaVersion: 2, config: { digest: ociConfigId, size: ociConfig.length }, layers: [],
  }, ociManifestType);
  const indexDescriptor = writeOciBlob({ schemaVersion: 2, manifests: [manifestDescriptor] }, ociIndexType);
  const saveOci = descriptor => {
    fs.writeFileSync(path.join(ociRoot, 'index.json'), JSON.stringify({ schemaVersion: 2, manifests: [descriptor] }));
    tar(['-cf', ociTar, '-C', ociRoot, 'manifest.json', 'index.json', 'blobs']);
  };
  saveOci(indexDescriptor);
  assert.doesNotThrow(() => assertDockerSaveImageIdentity(ociTar, indexDescriptor.digest, runtimeInspect),
    'OCI runtime index is bound through the platform manifest to the archived config');
  assert.throws(() => assertDockerSaveImageIdentity(ociTar, indexDescriptor.digest,
    () => JSON.stringify({ Os: 'linux', Architecture: 'arm64' })), /platform mismatch/);
  assert.throws(() => assertDockerSaveImageIdentity(ociTar, `sha256:${'f'.repeat(64)}`),
    /identity mismatch/, 'a different runtime image is rejected');
  fs.writeFileSync(path.join(blobs, manifestDescriptor.digest.slice(7)), 'tampered');
  saveOci(indexDescriptor);
  assert.throws(() => assertDockerSaveImageIdentity(ociTar, indexDescriptor.digest, runtimeInspect),
    /descriptor digest mismatch/, 'a modified platform manifest is rejected');
  const wrongConfig = writeOciBlob({
    schemaVersion: 2, config: { digest: `sha256:${'f'.repeat(64)}`, size: ociConfig.length }, layers: [],
  }, ociManifestType);
  saveOci(wrongConfig);
  assert.throws(() => assertDockerSaveImageIdentity(ociTar, wrongConfig.digest, runtimeInspect),
    /different image config/, 'an OCI root cannot authorize an unrelated archived config');
  writeOciBlob({
    schemaVersion: 2, config: { digest: ociConfigId, size: ociConfig.length }, layers: [],
  }, ociManifestType);
  const ambiguousIndex = writeOciBlob({
    schemaVersion: 2, manifests: [manifestDescriptor, wrongConfig],
  }, ociIndexType);
  saveOci(ambiguousIndex);
  assert.throws(() => assertDockerSaveImageIdentity(ociTar, ambiguousIndex.digest, runtimeInspect),
    /different image config/, 'an ambiguous matching platform cannot authorize a different config');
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
  const externalLinkTarget = path.join(temp, 'external-link-target.txt');
  fs.writeFileSync(externalLinkTarget, 'must remain untouched');
  if (process.platform === 'linux') {
    const skillFiles = [
      ['agents', 'frost', 'agent', 'workshop-skills', 'route', 'SKILL.md'],
      ['agents', 'frost', 'agent', 'workshop-skills', '.archive', 'route',
        '20261223T120000000Z-patch', 'SKILL.md'],
      ['agents', 'grid', 'agent', 'workshop-skills', 'lookup', 'SKILL.md'],
    ];
    for (const [index, parts] of skillFiles.entries()) {
      const file = path.join(safeRoot, ...parts);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `workshop fixture ${index}`);
    }
    fs.symlinkSync(externalLinkTarget, path.join(safeRoot, 'absolute-link'));
    fs.linkSync(path.join(safeRoot, 'payload.txt'), path.join(safeRoot, 'hardlinked-payload.txt'));
    const linkedTar = path.join(temp, 'hardlinked-source.tar.gz');
    tar(['-czf', linkedTar, '-C', safeRoot, '.']);
    assert.throws(() => checkTarEntries(linkedTar), /unsupported file types/,
      'ordinary tar records a hardlink that the strict restore guard rejects');
    archiveOpenclawConfig(safeRoot, linkedTar);
    tar(['--compare', '-zf', linkedTar, '-C', safeRoot]);
    const linkedExtraction = path.join(temp, 'hardlinked-extraction');
    fs.mkdirSync(linkedExtraction);
    assert.deepEqual(extractTarSafely(linkedTar, linkedExtraction), ['absolute-link']);
    for (const name of ['payload.txt', 'hardlinked-payload.txt']) {
      const restored = path.join(linkedExtraction, name);
      assert.equal(fs.readFileSync(restored, 'utf8'), 'disposable archive content');
      assert(fs.lstatSync(restored).isFile());
    }
    for (const [index, parts] of skillFiles.entries()) {
      assert.equal(fs.readFileSync(path.join(linkedExtraction, ...parts), 'utf8'),
        `workshop fixture ${index}`, 'native checkpoint retains per-agent skills and saved versions');
    }
    assert.notEqual(fs.statSync(path.join(linkedExtraction, 'payload.txt')).ino,
      fs.statSync(path.join(linkedExtraction, 'hardlinked-payload.txt')).ino,
      'each hardlinked source is restored as an independent regular file');
    assert(fs.lstatSync(path.join(linkedExtraction, 'absolute-link')).isSymbolicLink());
    assert.equal(fs.readlinkSync(path.join(linkedExtraction, 'absolute-link')), externalLinkTarget);
    assert.equal(fs.readFileSync(externalLinkTarget, 'utf8'), 'must remain untouched',
      'hard-dereference does not dereference or modify symbolic links');
  }
  const safeTar = path.join(temp, 'safe.tar.gz');
  tar(['-czf', safeTar, '-C', safeRoot, 'payload.txt']);
  if (process.platform === 'linux') {
    tar(['-czf', safeTar, '-C', safeRoot, 'payload.txt', 'absolute-link']);
    assert.deepEqual(checkTarEntries(safeTar).sort(), ['absolute-link', 'payload.txt']);
    assert.throws(() => validateTarEntryPaths(['absolute-link', 'absolute-link/escaped'],
      ['l', '-'], safeTar), /member beneath a symbolic link/,
    'a link can never redirect a later archive member outside the extraction root');
    const extractedRoot = path.join(temp, 'safe-extraction');
    fs.mkdirSync(extractedRoot);
    const links = extractTarSafely(safeTar, extractedRoot);
    const extractedLink = path.join(extractedRoot, 'absolute-link');
    assert.deepEqual(links, ['absolute-link']);
    assert(fs.lstatSync(extractedLink).isSymbolicLink());
    assert.equal(fs.readlinkSync(extractedLink), externalLinkTarget);
    assert.equal(fs.readFileSync(externalLinkTarget, 'utf8'), 'must remain untouched',
      'absolute symlink verification never follows or modifies its host target');
  } else {
    assert.deepEqual(checkTarEntries(safeTar), ['payload.txt']);
  }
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

  if (process.env.ATHENA_RUN_DOCKER_TESTS === '1') {
    runLinuxDockerControls(paths);
    console.log('Linux disposable Docker volume and PostgreSQL restore controls: passed');
  } else {
    console.log('Linux disposable Docker controls: skipped (ATHENA_RUN_DOCKER_TESTS is not set)');
  }
  console.log('full-checkpoint-deploy: ok');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
